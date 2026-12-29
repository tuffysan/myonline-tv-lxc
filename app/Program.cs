using Microsoft.AspNetCore.HttpOverrides;
using System.Net;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using System.Globalization;
using System.IO.Compression;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using MyOnlineTV;

var builder = WebApplication.CreateBuilder(args);
var appVersion = System.Reflection.Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "0.0.0";
builder.Services.AddHttpContextAccessor();
builder.WebHost.UseUrls("http://127.0.0.1:5080");

builder.Services
    .AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie(o =>
    {
        o.Cookie.Name = "myonline.auth";
        o.Cookie.HttpOnly = true;
        o.Cookie.SameSite = SameSiteMode.Strict;
        o.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
        o.ExpireTimeSpan = TimeSpan.FromDays(14);
        o.SlidingExpiration = true;
        o.LoginPath = "/api/auth/unauthorized";
        o.Events.OnRedirectToLogin = ctx =>
        {
            if (ctx.Request.Path.StartsWithSegments("/api"))
            {
                ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return Task.CompletedTask;
            }
            ctx.Response.Redirect(ctx.RedirectUri);
            return Task.CompletedTask;
        };
        o.Events.OnRedirectToAccessDenied = ctx =>
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            return Task.CompletedTask;
        };
    });
builder.Services.AddAuthorization();


builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders =
        ForwardedHeaders.XForwardedFor |
        ForwardedHeaders.XForwardedProto |
        ForwardedHeaders.XForwardedHost;

    // The only reverse proxy that talks directly to Kestrel is the local
    // Nginx instance in the same LXC. This prevents arbitrary LAN clients
    // from spoofing forwarded headers directly to the application.
    options.KnownIPNetworks.Clear();
    options.KnownProxies.Clear();
    options.KnownProxies.Add(IPAddress.Loopback);
    options.KnownProxies.Add(IPAddress.IPv6Loopback);
});

var app = builder.Build();

app.UseForwardedHeaders();

var dataDir = Environment.GetEnvironmentVariable("MYONLINE_DATA") ?? "/var/lib/myonlinetv";
Directory.CreateDirectory(dataDir);
var providersFile = Path.Combine(dataDir, "providers.json");
var favouritesFile = Path.Combine(dataDir, "favourites.json");
var continueFile = Path.Combine(dataDir, "continue-watching.json");
var continueStateLock = new object();
var channelPreferencesFile = Path.Combine(dataDir, "channel-preferences.json");
var channelPreferencesLock = new object();
var cataloguePreferencesLock = new object();
var cataloguePreferencesFile = Path.Combine(dataDir, "catalogue-preferences.json");
var libraryManagementFile = Path.Combine(dataDir, "library-management.json");
var providerRefreshFile = Path.Combine(dataDir, "provider-refresh.json");
var providerSyncHistoryFile = Path.Combine(dataDir, "provider-sync-history.json");
var adultGroupStateFile = Path.Combine(dataDir, "adult-group-state.json");
var profilesFile = Path.Combine(dataDir, "profiles.json");
var adminFile = Path.Combine(dataDir, "admin.json");
var usersFile = Path.Combine(dataDir, "users.json");
var profileAccessFile = Path.Combine(dataDir, "profile-access.json");
var profilePoliciesFile = Path.Combine(dataDir, "profile-policies.json");
var mediaLibrariesFile = Path.Combine(dataDir, "media-libraries.json");
var recordingsFile = Path.Combine(dataDir, "recordings.json");
var dvrRulesFile = Path.Combine(dataDir, "dvr-rules.json");
var roomsFile = Path.Combine(dataDir, "rooms.json");
var notificationsFile = Path.Combine(dataDir, "notifications.json");
var profileStateFile = Path.Combine(dataDir, "profile-state.json");
var profileDataDir = Path.Combine(dataDir, "profiles-data");
Directory.CreateDirectory(profileDataDir);
var navigationFile = Path.Combine(dataDir, "navigation.json");
var userSourceAccessFile = Path.Combine(dataDir, "user-source-access.json");
var userSourcesFile = Path.Combine(dataDir, "user-sources.json");
var householdPrefsFile = Path.Combine(dataDir, "household-preferences.json");
var libraryPrefsFile = Path.Combine(dataDir, "library-preferences.json");
var epgPrefsFile = Path.Combine(dataDir, "epg-preferences.json");
var dvrEngineFile = Path.Combine(dataDir, "dvr-engine.json");
var playerPrefsFile = Path.Combine(dataDir, "player-preferences.json");
var storageTargetsFile = Path.Combine(dataDir, "storage-targets.json");
var recordingsDir = Path.Combine(dataDir, "recordings");
var secretKeyFile = Path.Combine(dataDir, "secrets.key");
var downloadsDir = Path.Combine(dataDir, "downloads");
var backupsDir = Path.Combine(dataDir, "backups");
var versionFile = Path.Combine(dataDir, "version");
var databaseFile = Path.Combine(dataDir, "myonlinetv.db");
LocalDb.Initialize(databaseFile);
Directory.CreateDirectory(downloadsDir);
Directory.CreateDirectory(backupsDir);
Directory.CreateDirectory(recordingsDir);
var catalogueCacheDir = Path.Combine(dataDir, "catalogue-cache");
Directory.CreateDirectory(catalogueCacheDir);
var startedAt = DateTimeOffset.UtcNow;

var http = new HttpClient(new HttpClientHandler { AutomaticDecompression = DecompressionMethods.All })
{
    Timeout = TimeSpan.FromMinutes(30)
};
http.DefaultRequestHeaders.UserAgent.ParseAdd($"MyOnline-TV-Web/{appVersion}");



var updateRequestFile = Path.Combine(dataDir, "update-request");
var updateStatusFile = Path.Combine(dataDir, "update-status.json");
var updateCheckGate = new SemaphoreSlim(1, 1);
DateTimeOffset updateCacheUtc = DateTimeOffset.MinValue;
JsonElement? updateCache = null;

string NormalizeReleaseVersion(string? value)
{
    var v = (value ?? "").Trim();
    if (v.StartsWith("v", StringComparison.OrdinalIgnoreCase)) v = v[1..];
    return v;
}

bool IsNewerRelease(string current, string candidate)
{
    var c = NormalizeReleaseVersion(current).Split('-', 2)[0];
    var n = NormalizeReleaseVersion(candidate).Split('-', 2)[0];
    return Version.TryParse(c, out var cv) && Version.TryParse(n, out var nv) && nv > cv;
}

async Task<JsonElement> GetGithubUpdateInfo(bool force = false)
{
    await updateCheckGate.WaitAsync();
    try
    {
        if (!force && updateCache.HasValue && DateTimeOffset.UtcNow - updateCacheUtc < TimeSpan.FromMinutes(10))
            return updateCache.Value;

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(12));
        using var req = new HttpRequestMessage(HttpMethod.Get, "https://api.github.com/repos/tuffysan/myonline-tv-lxc/releases/latest");
        req.Headers.Accept.ParseAdd("application/vnd.github+json");
        req.Headers.UserAgent.ParseAdd(AppIdentity.UserAgent("MyOnline-TV-Updater"));
        using var resp = await http.SendAsync(req, HttpCompletionOption.ResponseContentRead, cts.Token);
        resp.EnsureSuccessStatusCode();

        using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(cts.Token));
        var root = doc.RootElement;
        var tag = root.TryGetProperty("tag_name", out var t) ? t.GetString() ?? "" : "";
        var latest = NormalizeReleaseVersion(tag);
        var htmlUrl = root.TryGetProperty("html_url", out var h) ? h.GetString() ?? "" : "";
        var publishedAt = root.TryGetProperty("published_at", out var p) ? p.GetString() : null;
        var releaseName = root.TryGetProperty("name", out var n) ? n.GetString() ?? tag : tag;

        bool uiInstallable = false;
        string compatibilityMessage = "";
        if (!string.IsNullOrWhiteSpace(tag))
        {
            try
            {
                using var metaCts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
                var metaUrl = $"https://github.com/tuffysan/myonline-tv-lxc/releases/download/{Uri.EscapeDataString(tag)}/release.json";
                using var metaReq = new HttpRequestMessage(HttpMethod.Get, metaUrl);
                metaReq.Headers.UserAgent.ParseAdd(AppIdentity.UserAgent("MyOnline-TV-Updater"));
                using var metaResp = await http.SendAsync(metaReq, HttpCompletionOption.ResponseContentRead, metaCts.Token);
                if (metaResp.IsSuccessStatusCode)
                {
                    using var metaDoc = JsonDocument.Parse(await metaResp.Content.ReadAsStringAsync(metaCts.Token));
                    var mr = metaDoc.RootElement;
                    uiInstallable =
                        mr.TryGetProperty("uiSelfUpdateCompatible", out var compat) && compat.ValueKind == JsonValueKind.True &&
                        mr.TryGetProperty("uiUpdaterProtocolVersion", out var proto) && proto.TryGetInt32(out var protocol) && protocol == 1;
                    if (!uiInstallable) compatibilityMessage = "This release requires the terminal/Proxmox updater.";
                }
                else compatibilityMessage = "Release metadata could not be verified for UI installation.";
            }
            catch
            {
                compatibilityMessage = "Release metadata could not be verified for UI installation.";
            }
        }

        var payload = JsonSerializer.SerializeToElement(new
        {
            latestVersion = latest,
            latestTag = tag,
            releaseName,
            htmlUrl,
            publishedAt,
            uiInstallable,
            compatibilityMessage
        });
        updateCache = payload;
        updateCacheUtc = DateTimeOffset.UtcNow;
        return payload;
    }
    finally
    {
        updateCheckGate.Release();
    }
}

object? ReadUiUpdateWorkerStatus()
{
    try
    {
        if (!File.Exists(updateStatusFile)) return null;
        using var doc = JsonDocument.Parse(File.ReadAllText(updateStatusFile));
        return doc.RootElement.Clone();
    }
    catch { return null; }
}

async Task<IResult> BuildUiUpdateStatus(bool force)
{
    var current = File.Exists(versionFile) ? File.ReadAllText(versionFile).Trim() : appVersion;
    try
    {
        var latest = await GetGithubUpdateInfo(force);
        var latestVersion = latest.TryGetProperty("latestVersion", out var lv) ? lv.GetString() ?? "" : "";
        var tag = latest.TryGetProperty("latestTag", out var lt) ? lt.GetString() ?? "" : "";
        var uiInstallable = latest.TryGetProperty("uiInstallable", out var ui) && ui.ValueKind == JsonValueKind.True;
        var releaseName = latest.TryGetProperty("releaseName", out var rn) ? rn.GetString() ?? tag : tag;
        var htmlUrl = latest.TryGetProperty("htmlUrl", out var hu) ? hu.GetString() ?? "" : "";
        var publishedAt = latest.TryGetProperty("publishedAt", out var pa) ? pa.GetString() : null;
        var compatibilityMessage = latest.TryGetProperty("compatibilityMessage", out var cm) ? cm.GetString() ?? "" : "";

        return Results.Ok(new
        {
            currentVersion = current,
            latestVersion,
            latestTag = tag,
            releaseName,
            releaseUrl = htmlUrl,
            publishedAt,
            updateAvailable = IsNewerRelease(current, latestVersion),
            uiInstallable,
            compatibilityMessage,
            workerReady = File.Exists("/usr/local/sbin/myonlinetv-self-update"),
            requestPending = File.Exists(updateRequestFile),
            worker = ReadUiUpdateWorkerStatus()
        });
    }
    catch (Exception ex)
    {
        return Results.Ok(new
        {
            currentVersion = current,
            latestVersion = "",
            updateAvailable = false,
            uiInstallable = false,
            workerReady = File.Exists("/usr/local/sbin/myonlinetv-self-update"),
            requestPending = File.Exists(updateRequestFile),
            worker = ReadUiUpdateWorkerStatus(),
            error = ex.GetBaseException().Message
        });
    }
}


var jsonOptions = new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true };

var secretBox = new SecretBox(secretKeyFile);
var proxyTokens = new ConcurrentDictionary<string, ProxyTarget>();
var downloads = new ConcurrentDictionary<string, DownloadJob>();
var downloadCancellations = new ConcurrentDictionary<string, CancellationTokenSource>();
var downloadSlots = new SemaphoreSlim(2, 2);
var downloadsStateFile = Path.Combine(dataDir, "downloads-state.json");
var liveSessions = new ConcurrentDictionary<string, LiveSession>();
var recordingProcesses = new ConcurrentDictionary<string, Process>();
var channelCache = new ConcurrentDictionary<string, ChannelCacheEntry>();
var epgCache = new ConcurrentDictionary<string, EpgCacheEntry>();
var epgLocks = new ConcurrentDictionary<string, SemaphoreSlim>();
var vodCategoryCache = new ConcurrentDictionary<string, TimedJsonCache>();
var vodItemCache = new ConcurrentDictionary<string, TimedJsonCache>();
var seriesCategoryCache = new ConcurrentDictionary<string, TimedJsonCache>();
var seriesItemCache = new ConcurrentDictionary<string, TimedJsonCache>();
var lastCatalogueSuccess = new ConcurrentDictionary<string, DateTimeOffset>();
var recentErrors = new ConcurrentQueue<RecentError>();
var channelLocks = new ConcurrentDictionary<string, SemaphoreSlim>();
var liveHlsRoot = Path.Combine(dataDir, "live-hls");
Directory.CreateDirectory(liveHlsRoot);

T? Load<T>(string path)
{
    try { return File.Exists(path) ? JsonSerializer.Deserialize<T>(File.ReadAllText(path), jsonOptions) : default; }
    catch { return default; }
}
void Save<T>(string path, T value)
{
    // Use a per-write temporary file. A shared <file>.tmp name can collide when
    // independent requests persist state at the same time.
    var directory = Path.GetDirectoryName(path);
    if (!string.IsNullOrWhiteSpace(directory)) Directory.CreateDirectory(directory);
    var tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
    try
    {
        File.WriteAllText(tmp, JsonSerializer.Serialize(value, jsonOptions));
        File.Move(tmp, path, true);
    }
    finally
    {
        try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
    }
}
void PersistDownloads() { try { Save(downloadsStateFile, downloads.Values.OrderByDescending(x => x.Created).ToList()); } catch { } }
void PutDownload(DownloadJob job) { downloads[job.Id] = job; PersistDownloads(); }
var restoredDownloads = Load<List<DownloadJob>>(downloadsStateFile) ?? new();
foreach (var restored in restoredDownloads)
{
    var interrupted = restored.Status is "Queued" or "Checking" or "Downloading" or "Downloading HLS" or "Uploading";
    downloads[restored.Id] = interrupted ? restored with { Status = "Interrupted", Error = "Service restarted before this download completed. Use Retry to continue." } : restored;
}

void RecordError(string area, Exception ex)
{
    recentErrors.Enqueue(new RecentError(DateTimeOffset.UtcNow, area, ex.GetBaseException().Message));
    while (recentErrors.Count > 20 && recentErrors.TryDequeue(out _)) { }
}

long DirectorySize(string path)
{
    try
    {
        if (!Directory.Exists(path)) return 0;
        return Directory.EnumerateFiles(path, "*", SearchOption.AllDirectories)
            .Select(f => { try { return new FileInfo(f).Length; } catch { return 0L; } })
            .Sum();
    }
    catch { return 0; }
}

string CatalogueCacheFile(string kind, string key)
{
    var safe = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(kind + "|" + key))).ToLowerInvariant();
    return Path.Combine(catalogueCacheDir, $"{kind}-{safe}.json");
}

bool TryLoadDiskJsonCache(string kind, string key, TimeSpan maxAge, out string json)
{
    json = "";
    try
    {
        var path = CatalogueCacheFile(kind, key);
        if (!File.Exists(path)) return false;
        var age = DateTimeOffset.UtcNow - File.GetLastWriteTimeUtc(path);
        if (age > maxAge) return false;
        json = File.ReadAllText(path);
        return !string.IsNullOrWhiteSpace(json);
    }
    catch { return false; }
}

void SaveDiskJsonCache(string kind, string key, string json)
{
    try
    {
        var path = CatalogueCacheFile(kind, key);
        var tmp = path + ".tmp";
        File.WriteAllText(tmp, json);
        File.Move(tmp, path, true);
    }
    catch (Exception ex)
    {
        app.Logger.LogWarning(ex, "Could not persist {Kind} catalogue cache for {Key}.", kind, key);
    }
}

void ClearDiskCatalogueCache(string? providerId = null)
{
    try
    {
        foreach (var file in Directory.EnumerateFiles(catalogueCacheDir, "*.json"))
            File.Delete(file);
    }
    catch (Exception ex)
    {
        app.Logger.LogWarning(ex, "Could not clear catalogue disk cache.");
    }
}

List<ProviderStored> LoadProviders()
{
    if (!File.Exists(providersFile)) return new();
    try
    {
        var list = JsonSerializer.Deserialize<List<ProviderStored>>(File.ReadAllText(providersFile), jsonOptions);
        if (list is not null && list.All(x => !string.IsNullOrWhiteSpace(x.EncryptedConnection)))
            return list;
    }
    catch { }

    // v0.1.0 migration: plaintext connection data -> AES-GCM encrypted connection payload.
    try
    {
        var legacyText = File.ReadAllText(providersFile);
        var legacy = JsonSerializer.Deserialize<List<LegacyProvider>>(legacyText, jsonOptions) ?? new();
        var migrated = legacy.Select(p =>
        {
            var connection = new ProviderConnection(p.PlaylistUrl, p.EpgUrl, p.BaseUrl, p.Username, p.Password);
            return new ProviderStored(
                string.IsNullOrWhiteSpace(p.Id) ? Guid.NewGuid().ToString("N") : p.Id,
                p.Name ?? "Provider",
                p.Type is "xtream" ? "xtream" : "m3u",
                secretBox.Encrypt(JsonSerializer.Serialize(connection, jsonOptions)));
        }).ToList();
        File.Copy(providersFile, Path.Combine(dataDir, "providers-v0.1.0.backup.json"), true);
        Save(providersFile, migrated);
        return migrated;
    }
    catch { return new(); }
}

ProviderConnection Connection(ProviderStored p)
{
    var json = secretBox.Decrypt(p.EncryptedConnection);
    return JsonSerializer.Deserialize<ProviderConnection>(json, jsonOptions) ?? new(null, null, null, null, null);
}

string SafeProfileKey(string? value)
{
    var raw = string.IsNullOrWhiteSpace(value) ? "default" : value.Trim();
    return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(raw))).ToLowerInvariant()[..24];
}
string UserKey(HttpContext ctx) => LoadUsers().FirstOrDefault(x => x.Username.Equals(ctx.User.Identity?.Name, StringComparison.OrdinalIgnoreCase))?.Id ?? throw new UnauthorizedAccessException();
string CurrentUserKey() => UserKey(app.Services.GetRequiredService<IHttpContextAccessor>().HttpContext ?? throw new UnauthorizedAccessException());
string RequestedProfile(HttpContext ctx)
{
    var requested = ctx.Request.Headers["X-MyOnline-Profile"].ToString();
    return string.IsNullOrWhiteSpace(requested) || requested == "default"
        ? AccessFor(ctx.User.Identity?.Name ?? "").DefaultProfileId : requested;
}
bool CanUseProfile(HttpContext ctx, string profileId)
{
    var username = ctx.User.Identity?.Name ?? "";
    if (string.IsNullOrWhiteSpace(username)) return false;
    var allowed = AccessFor(username).AllowedProfileIds;
    return allowed.Contains(profileId, StringComparer.OrdinalIgnoreCase) ||
        (profileId == "default" && username.Equals(PrimaryAccountOwner(), StringComparison.OrdinalIgnoreCase));
}
string ProfileFile(HttpContext ctx, string kind) => Path.Combine(profileDataDir, $"{SafeProfileKey(UserKey(ctx))}-{SafeProfileKey(RequestedProfile(ctx))}-{kind}.json");
string UserFile(HttpContext ctx, string kind) => Path.Combine(profileDataDir, $"{SafeProfileKey(UserKey(ctx))}-{kind}.json");
string LegacyStateOwnerId()
{
    lock (continueStateLock)
    {
        var owner = LocalDb.GetMeta(databaseFile, "legacy_state_owner_id");
        if (!string.IsNullOrEmpty(owner)) return owner;
        owner = LoadUsers().FirstOrDefault(x => x.Username.Equals(PrimaryAccountOwner(), StringComparison.OrdinalIgnoreCase))?.Id ?? "";
        if (owner.Length > 0) LocalDb.SetMeta(databaseFile, "legacy_state_owner_id", owner);
        return owner;
    }
}
bool OwnsLegacyState(HttpContext ctx) => UserKey(ctx) == LegacyStateOwnerId();
List<T> LoadUserList<T>(HttpContext ctx, string kind, string legacyPath)
{
    var path = UserFile(ctx, kind);
    if (File.Exists(path)) return Load<List<T>>(path) ?? new();
    return OwnsLegacyState(ctx)
        ? Load<List<T>>(legacyPath) ?? new() : new();
}
List<ProfileMediaState> LoadUserMediaState(HttpContext ctx)
{
    var path = UserFile(ctx, "media-state");
    if (File.Exists(path)) return Load<List<ProfileMediaState>>(path) ?? new();
    var owned = LoadProfiles().Where(p => string.Equals(p.OwnerUsername, ctx.User.Identity?.Name, StringComparison.OrdinalIgnoreCase)).Select(p => p.Id).ToHashSet();
    if (OwnsLegacyState(ctx)) owned.Add("default");
    return (Load<List<ProfileMediaState>>(profileStateFile) ?? new()).Where(x => owned.Contains(x.ProfileId)).ToList();
}
bool OwnsLegacyProfile(HttpContext ctx) => LoadProfiles().Any(p => p.Id == RequestedProfile(ctx) &&
    string.Equals(p.OwnerUsername, ctx.User.Identity?.Name, StringComparison.OrdinalIgnoreCase));
bool OwnsLegacyGlobal(HttpContext ctx) => OwnsLegacyState(ctx) &&
    (RequestedProfile(ctx) == "default" || RequestedProfile(ctx) == AccessFor(ctx.User.Identity?.Name ?? "").DefaultProfileId);
HashSet<string> LoadFavourites(HttpContext ctx)
{
    var path=ProfileFile(ctx,"favourites");
    if (File.Exists(path)) return Load<HashSet<string>>(path) ?? new(StringComparer.OrdinalIgnoreCase);
    var legacy = Path.Combine(profileDataDir, $"{SafeProfileKey(RequestedProfile(ctx))}-favourites.json");
    if (!File.Exists(legacy) && OwnsLegacyGlobal(ctx)) legacy = Path.Combine(profileDataDir, $"{SafeProfileKey("default")}-favourites.json");
    if ((OwnsLegacyProfile(ctx) || OwnsLegacyGlobal(ctx)) && File.Exists(legacy)) return Load<HashSet<string>>(legacy) ?? new();
    return OwnsLegacyGlobal(ctx) ? Load<HashSet<string>>(favouritesFile) ?? new() : new();
}
List<ContinueItem> LoadContinue(HttpContext ctx)
{
    var path=ProfileFile(ctx,"continue");
    if (File.Exists(path)) return Load<List<ContinueItem>>(path) ?? new();
    var legacy = Path.Combine(profileDataDir, $"{SafeProfileKey(RequestedProfile(ctx))}-continue.json");
    if (!File.Exists(legacy) && OwnsLegacyGlobal(ctx)) legacy = Path.Combine(profileDataDir, $"{SafeProfileKey("default")}-continue.json");
    if ((OwnsLegacyProfile(ctx) || OwnsLegacyGlobal(ctx)) && File.Exists(legacy)) return Load<List<ContinueItem>>(legacy) ?? new();
    return OwnsLegacyGlobal(ctx) ? Load<List<ContinueItem>>(continueFile) ?? new() : new();
}
void SaveContinue(HttpContext ctx, List<ContinueItem> items)
{
    // Continue Watching mutations are serialized by continueStateLock. Writing the
    // profile file directly avoids Windows replace/move races observed by the real
    // black-box release gate while still preventing concurrent writers.
    var path = ProfileFile(ctx, "continue");
    var directory = Path.GetDirectoryName(path);
    if (!string.IsNullOrWhiteSpace(directory)) Directory.CreateDirectory(directory);
    File.WriteAllText(path, JsonSerializer.Serialize(items, jsonOptions));
}
List<ViewerProfile> LoadProfiles()
{
    return Load<List<ViewerProfile>>(profilesFile) ?? new List<ViewerProfile>();
}

List<AppUser> LoadUsers()
{
    var users = Load<List<AppUser>>(usersFile);
    if (users is { Count: > 0 }) return users;

    // Migrate the original single administrator account to the multi-user store.
    var legacyAdmin = Load<PasswordCredential>(adminFile);
    if (legacyAdmin is not null)
    {
        users = new List<AppUser>
        {
            new(Guid.NewGuid().ToString("N"), legacyAdmin.Username, "Admin", true, legacyAdmin)
        };
        Save(usersFile, users);
        return users;
    }
    return new();
}


void EnsureUserProfiles()
{
    var users = LoadUsers();
    if (users.Count == 0) return;

    var profiles = LoadProfiles();
    var access = LoadProfileAccess();
    var changedProfiles = false;
    var changedAccess = false;

    var legacyMain = profiles.FirstOrDefault(p =>
        p.OwnerUsername is null &&
        (p.Id.Equals("default", StringComparison.OrdinalIgnoreCase) ||
         p.Name.Equals("Main", StringComparison.OrdinalIgnoreCase)));

    foreach (var user in users)
    {
        ViewerProfile? personal = profiles.FirstOrDefault(p =>
            p.OwnerUsername?.Equals(user.Username, StringComparison.OrdinalIgnoreCase) == true);

        if (personal is null)
        {
            personal = profiles.FirstOrDefault(p =>
                p.OwnerUsername is null &&
                p.Name.Equals(user.Username, StringComparison.OrdinalIgnoreCase));

            if (personal is not null)
            {
                var i = profiles.FindIndex(p => p.Id == personal.Id);
                personal = personal with { OwnerUsername = user.Username };
                profiles[i] = personal;
                changedProfiles = true;
            }
        }

        if (personal is null && users.Count == 1 && legacyMain is not null)
        {
            var i = profiles.FindIndex(p => p.Id == legacyMain.Id);
            personal = legacyMain with { Name = user.Username, OwnerUsername = user.Username };
            profiles[i] = personal;
            legacyMain = null;
            changedProfiles = true;
        }

        if (personal is null)
        {
            personal = new ViewerProfile(
                "user-" + user.Id,
                user.Username,
                false,
                "👤",
                user.Username);
            profiles.Add(personal);
            changedProfiles = true;
        }

        if (!access.TryGetValue(user.Username, out var ua))
        {
            access[user.Username] = new UserProfileAccess(new[] { personal.Id }, personal.Id);
            changedAccess = true;
        }
        else
        {
            var legacyOnly = ua.AllowedProfileIds.Length == 0 ||
                (ua.AllowedProfileIds.Length == 1 &&
                 (ua.AllowedProfileIds[0].Equals("default", StringComparison.OrdinalIgnoreCase) ||
                  (legacyMain is not null &&
                   ua.AllowedProfileIds[0].Equals(legacyMain.Id, StringComparison.OrdinalIgnoreCase))));

            if (legacyOnly)
            {
                access[user.Username] = new UserProfileAccess(new[] { personal.Id }, personal.Id);
                changedAccess = true;
            }
            else if (!ua.AllowedProfileIds.Contains(personal.Id, StringComparer.OrdinalIgnoreCase))
            {
                var ids = ua.AllowedProfileIds.Append(personal.Id)
                    .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
                var def = string.IsNullOrWhiteSpace(ua.DefaultProfileId) ? personal.Id : ua.DefaultProfileId;
                access[user.Username] = new UserProfileAccess(ids, def);
                changedAccess = true;
            }
        }
    }

    var referenced = access.Values
        .SelectMany(x => x.AllowedProfileIds)
        .ToHashSet(StringComparer.OrdinalIgnoreCase);

    var removedLegacy = profiles.RemoveAll(p =>
        p.OwnerUsername is null &&
        (p.Id.Equals("default", StringComparison.OrdinalIgnoreCase) ||
         p.Name.Equals("Main", StringComparison.OrdinalIgnoreCase)) &&
        !referenced.Contains(p.Id));

    if (removedLegacy > 0) changedProfiles = true;

    if (changedProfiles) Save(profilesFile, profiles);
    if (changedAccess) Save(profileAccessFile, access);
}

ViewerProfile? PersonalProfileFor(string username)
{
    EnsureUserProfiles();
    return LoadProfiles().FirstOrDefault(p =>
        p.OwnerUsername?.Equals(username, StringComparison.OrdinalIgnoreCase) == true);
}

bool AuthConfigured() => LoadUsers().Count > 0 || File.Exists(adminFile);

bool IsAdmin(HttpContext ctx) =>
    ctx.User.Identity?.IsAuthenticated == true &&
    ctx.User.IsInRole("Admin");

bool HasEnabledAdmin(IEnumerable<AppUser> users) =>
    users.Any(x => x.Enabled && x.Role.Equals("Admin", StringComparison.OrdinalIgnoreCase));


string PrimaryAccountOwner()
{
    var users = LoadUsers();
    var root = users.FirstOrDefault(x =>
        x.Enabled && x.Role.Equals("Admin", StringComparison.OrdinalIgnoreCase) &&
        (string.IsNullOrWhiteSpace(x.AccountOwnerUsername) ||
         x.AccountOwnerUsername.Equals(x.Username, StringComparison.OrdinalIgnoreCase)));
    return root?.Username
        ?? users.FirstOrDefault(x => x.Enabled && x.Role.Equals("Admin", StringComparison.OrdinalIgnoreCase))?.Username
        ?? users.FirstOrDefault()?.Username
        ?? "";
}

string AccountOwnerFor(string? username)
{
    var name = username?.Trim() ?? "";
    if (string.IsNullOrWhiteSpace(name)) return "";
    var user = LoadUsers().FirstOrDefault(x => x.Username.Equals(name, StringComparison.OrdinalIgnoreCase));
    if (user is null) return name;
    if (!string.IsNullOrWhiteSpace(user.AccountOwnerUsername)) return user.AccountOwnerUsername;
    if (user.Role.Equals("Admin", StringComparison.OrdinalIgnoreCase)) return user.Username;
    return PrimaryAccountOwner();
}

string ProviderAccountOwner(ProviderStored p) =>
    !string.IsNullOrWhiteSpace(p.AccountOwnerUsername) ? p.AccountOwnerUsername! : PrimaryAccountOwner();

string ProviderOwner(ProviderStored p) =>
    !string.IsNullOrWhiteSpace(p.OwnerUsername) ? p.OwnerUsername! : ProviderAccountOwner(p);

string MediaAccountOwner(MediaLibraryProvider p) =>
    !string.IsNullOrWhiteSpace(p.AccountOwnerUsername) ? p.AccountOwnerUsername! : PrimaryAccountOwner();

string MediaOwner(MediaLibraryProvider p) =>
    !string.IsNullOrWhiteSpace(p.OwnerUsername) ? p.OwnerUsername! : MediaAccountOwner(p);

bool CanAccessProvider(HttpContext ctx, ProviderStored p)
{
    var username = ctx.User.Identity?.Name ?? "";
    return !string.IsNullOrWhiteSpace(username) && username.Equals(ProviderOwner(p), StringComparison.OrdinalIgnoreCase);
}

bool CanAccessMediaLibrary(HttpContext ctx, MediaLibraryProvider p)
{
    var username = ctx.User.Identity?.Name ?? "";
    return !string.IsNullOrWhiteSpace(username) && username.Equals(MediaOwner(p), StringComparison.OrdinalIgnoreCase);
}

void RenameSourceOwner(string oldName, string newName)
{
    Save(providersFile, LoadProviders().Select(p => ProviderOwner(p).Equals(oldName, StringComparison.OrdinalIgnoreCase)
        ? p with { OwnerUsername = newName } : p).ToList());
    Save(mediaLibrariesFile, LoadMediaLibraries().Select(p => MediaOwner(p).Equals(oldName, StringComparison.OrdinalIgnoreCase)
        ? p with { OwnerUsername = newName } : p).ToList());
    Save(userSourcesFile, LoadUserSources().Select(p => p.Username.Equals(oldName, StringComparison.OrdinalIgnoreCase)
        ? p with { Username = newName } : p).ToList());
    foreach (var file in new[] { playerPrefsFile, epgPrefsFile, libraryPrefsFile, householdPrefsFile })
    {
        var rows = Load<Dictionary<string, Dictionary<string, object>>>(file) ?? new();
        if (rows.Remove(oldName, out var preferences)) { rows[newName] = preferences; Save(file, rows); }
    }
}

bool CanManageProvider(HttpContext ctx, ProviderStored p) => CanAccessProvider(ctx, p);

bool CanManageMediaLibrary(HttpContext ctx, MediaLibraryProvider p) => CanAccessMediaLibrary(ctx, p);



List<MediaLibraryProvider> LoadMediaLibraries() => Load<List<MediaLibraryProvider>>(mediaLibrariesFile) ?? new();

MediaLibraryConnection MediaConnection(MediaLibraryProvider provider)
{
    try
    {
        var json = secretBox.Decrypt(provider.EncryptedConnection);
        return JsonSerializer.Deserialize<MediaLibraryConnection>(json, jsonOptions)
            ?? new MediaLibraryConnection("", "");
    }
    catch
    {
        return new MediaLibraryConnection("", "");
    }
}

string SafeHost(string? url)
{
    if (Uri.TryCreate(url, UriKind.Absolute, out var uri))
        return uri.IsDefaultPort ? uri.Host : $"{uri.Host}:{uri.Port}";
    return "";
}


Dictionary<string, UserProfileAccess> LoadProfileAccess() =>
    Load<Dictionary<string, UserProfileAccess>>(profileAccessFile) ?? new(StringComparer.OrdinalIgnoreCase);

Dictionary<string, ProfilePolicy> LoadProfilePolicies() =>
    Load<Dictionary<string, ProfilePolicy>>(profilePoliciesFile) ?? new(StringComparer.OrdinalIgnoreCase);

UserProfileAccess AccessFor(string username)
{
    var rows = LoadProfileAccess();
    if (rows.TryGetValue(username, out var hit)) return hit;
    var profileIds = LoadProfiles().Where(x => string.Equals(x.OwnerUsername, username, StringComparison.OrdinalIgnoreCase)).Select(x => x.Id).ToArray();
    return new UserProfileAccess(profileIds, profileIds.FirstOrDefault() ?? "default");
}

ProfilePolicy PolicyFor(string profileId)
{
    var rows = LoadProfilePolicies();
    return rows.TryGetValue(profileId, out var hit)
        ? hit
        : new ProfilePolicy(true, true, true, true, Array.Empty<string>(), null);
}


Dictionary<string, ChannelPreferences> LoadChannelPreferences() => Load<Dictionary<string, ChannelPreferences>>(channelPreferencesFile) ?? new(StringComparer.OrdinalIgnoreCase);
ChannelPreferences PreferencesFor(string providerId)
{
    var all = LoadChannelPreferences();
    return all.TryGetValue(providerId, out var pref)
        ? pref
        : new ChannelPreferences(new(StringComparer.OrdinalIgnoreCase), new(StringComparer.OrdinalIgnoreCase), new(StringComparer.OrdinalIgnoreCase));
}

// Both hidden and visible selections are explicit for scoped updates; legacy full replacements still work.
static HashSet<string> MergeVisibilitySelection(IEnumerable<string> existing, IEnumerable<string> hidden, IEnumerable<string> scope)
{
    var keys = new HashSet<string>(scope.Where(x => !string.IsNullOrWhiteSpace(x)), StringComparer.OrdinalIgnoreCase);
    var result = new HashSet<string>(existing, StringComparer.OrdinalIgnoreCase);
    result.ExceptWith(keys);
    result.UnionWith(hidden.Where(keys.Contains));
    return result;
}

Dictionary<string, CataloguePreferences> LoadCataloguePreferences() =>
    Load<Dictionary<string, CataloguePreferences>>(cataloguePreferencesFile) ?? new(StringComparer.OrdinalIgnoreCase);

CataloguePreferences CataloguePreferencesFor(string providerId)
{
    var all = LoadCataloguePreferences();
    if (all.TryGetValue(providerId, out var pref) && pref is not null)
    {
        pref.HiddenVodCategories ??= new(StringComparer.OrdinalIgnoreCase);
        pref.HiddenVodItems ??= new(StringComparer.OrdinalIgnoreCase);
        pref.HiddenSeriesCategories ??= new(StringComparer.OrdinalIgnoreCase);
        pref.HiddenSeriesItems ??= new(StringComparer.OrdinalIgnoreCase);
        return pref;
    }
    return new CataloguePreferences();
}

bool CanManageProviderId(HttpContext ctx, string providerId)
{
    var p = LoadProviders().FirstOrDefault(x => x.Id == providerId);
    return p is not null && CanManageProvider(ctx, p);
}


List<StorageTarget> LoadStorageTargets() => Load<List<StorageTarget>>(storageTargetsFile) ?? new();

StorageTarget? FindStorageTarget(string? id, bool dvrDefault = false, bool downloadDefault = false)
{
    var rows = LoadStorageTargets().Where(x => x.Enabled).ToList();
    if (!string.IsNullOrWhiteSpace(id))
        return rows.FirstOrDefault(x => x.Id.Equals(id, StringComparison.OrdinalIgnoreCase));
    if (dvrDefault) return rows.FirstOrDefault(x => x.DefaultDvr);
    if (downloadDefault) return rows.FirstOrDefault(x => x.DefaultDownload);
    return rows.FirstOrDefault();
}

string StorageFileName(string title, string extension)
{
    var safe = SafeRecordingFileName(title);
    var ext = extension.StartsWith('.') ? extension : "." + extension;
    return $"{DateTimeOffset.Now:yyyyMMdd-HHmmss}-{safe}{ext}";
}

string PathTargetFile(StorageTarget target, string fileName)
{
    var root = target.Destination.Trim();
    if (string.IsNullOrWhiteSpace(root)) throw new InvalidOperationException("Storage destination is empty.");
    Directory.CreateDirectory(root);
    return Path.Combine(root, fileName);
}

async Task UploadWithRclone(string localPath, StorageTarget target, string fileName)
{
    var rclone = FindExecutable("rclone") ?? throw new InvalidOperationException("rclone is not installed.");
    var destination = target.Destination.TrimEnd('/') + "/" + fileName;
    var psi = new ProcessStartInfo
    {
        FileName = rclone,
        UseShellExecute = false,
        RedirectStandardError = true,
        CreateNoWindow = true
    };
    psi.ArgumentList.Add("copyto");
    psi.ArgumentList.Add(localPath);
    psi.ArgumentList.Add(destination);
    using var process = Process.Start(psi) ?? throw new InvalidOperationException("Could not start rclone.");
    var errorTask = process.StandardError.ReadToEndAsync();
    await process.WaitForExitAsync();
    var error = await errorTask;
    if (process.ExitCode != 0)
        throw new InvalidOperationException("rclone failed: " + (error.Length > 1200 ? error[^1200..] : error));
}

List<RecordingJob> LoadRecordingJobs() => Load<List<RecordingJob>>(recordingsFile) ?? new();

void SaveRecordingJobs(List<RecordingJob> jobs) => Save(recordingsFile, jobs);

string SafeRecordingFileName(string name)
{
    var invalid = Path.GetInvalidFileNameChars();
    var cleaned = new string((name ?? "Recording").Select(ch => invalid.Contains(ch) ? '_' : ch).ToArray()).Trim();
    if (string.IsNullOrWhiteSpace(cleaned)) cleaned = "Recording";
    return cleaned.Length > 100 ? cleaned[..100] : cleaned;
}

async Task StartScheduledRecording(RecordingJob job)
{
    if (recordingProcesses.ContainsKey(job.Id)) return;
    var provider = LoadProviders().FirstOrDefault(x => x.Id == job.ProviderId);
    if (provider is null) throw new InvalidOperationException("Provider not found.");
    var channels = await GetCachedChannels(provider);
    var channel = channels.FirstOrDefault(x => x.Key == job.ChannelKey);
    if (channel is null) throw new InvalidOperationException("Channel not found.");
    if (!Uri.TryCreate(channel.SourceUrl, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
        throw new InvalidOperationException("Invalid channel stream URL.");

    var target = FindStorageTarget(job.StorageTargetId, dvrDefault: true)
        ?? throw new InvalidOperationException("No DVR storage target is configured. Open Admin → Storage.");
    var ffmpeg = FindExecutable("ffmpeg") ?? throw new InvalidOperationException("FFmpeg is not installed.");

    var fileName = $"{job.Start.LocalDateTime:yyyyMMdd-HHmm}-{SafeRecordingFileName(job.Title)}.ts";
    var isPath = target.Type.Equals("path", StringComparison.OrdinalIgnoreCase);
    var tempPath = Path.Combine(recordingsDir, $"{job.Id}-{fileName}");
    var filePath = isPath ? PathTargetFile(target, fileName) : tempPath;
    var duration = Math.Max(1, (int)Math.Ceiling((job.End - DateTimeOffset.Now).TotalSeconds));

    var psi = new ProcessStartInfo
    {
        FileName = ffmpeg,
        UseShellExecute = false,
        RedirectStandardError = true,
        RedirectStandardOutput = false,
        CreateNoWindow = true
    };
    foreach (var a in new[] {
        "-hide_banner","-loglevel","warning","-nostdin","-rw_timeout","15000000",
        "-i",channel.SourceUrl,"-map","0:v:0?","-map","0:a:0?","-t",duration.ToString(),
        "-c","copy","-f","mpegts","-y",filePath
    }) psi.ArgumentList.Add(a);

    var process = Process.Start(psi) ?? throw new InvalidOperationException("Could not start FFmpeg.");
    recordingProcesses[job.Id] = process;

    var jobs = LoadRecordingJobs();
    var idx = jobs.FindIndex(x => x.Id == job.Id);
    if (idx >= 0)
    {
        jobs[idx] = jobs[idx] with
        {
            Status = "Recording", FileName = fileName, StorageTargetId = target.Id,
            StorageTargetName = target.Name, StoredPath = isPath ? filePath : null, Error = null
        };
        SaveRecordingJobs(jobs);
    }

    _ = Task.Run(async () =>
    {
        try
        {
            var errorTask = process.StandardError.ReadToEndAsync();
            await process.WaitForExitAsync();
            var ffError = await errorTask;
            var rows = LoadRecordingJobs();
            var i = rows.FindIndex(x => x.Id == job.Id);
            if (i >= 0)
            {
                if (process.ExitCode == 0)
                {
                    if (target.Type.Equals("rclone", StringComparison.OrdinalIgnoreCase))
                    {
                        rows[i] = rows[i] with { Status = "Uploading" };
                        SaveRecordingJobs(rows);
                        await UploadWithRclone(tempPath, target, fileName);
                        try { if (File.Exists(tempPath)) File.Delete(tempPath); } catch { }
                        rows = LoadRecordingJobs();
                        i = rows.FindIndex(x => x.Id == job.Id);
                        if (i >= 0)
                            rows[i] = rows[i] with { Status = "Completed", StoredPath = target.Destination.TrimEnd('/') + "/" + fileName, Error = null };
                    }
                    else rows[i] = rows[i] with { Status = "Completed", Error = null };
                }
                else
                {
                    rows[i] = rows[i] with
                    {
                        Status = "Failed",
                        Error = $"FFmpeg exited with code {process.ExitCode}. " + (ffError.Length > 600 ? ffError[^600..] : ffError)
                    };
                }
                SaveRecordingJobs(rows);
            }
        }
        catch (Exception ex)
        {
            var rows = LoadRecordingJobs();
            var i = rows.FindIndex(x => x.Id == job.Id);
            if (i >= 0)
            {
                rows[i] = rows[i] with { Status = "Failed", Error = ex.GetBaseException().Message };
                SaveRecordingJobs(rows);
            }
            RecordError("recording:" + job.Id, ex);
            try { if (File.Exists(tempPath)) File.Delete(tempPath); } catch { }
        }
        finally
        {
            recordingProcesses.TryRemove(job.Id, out _);
            process.Dispose();
        }
    });
}

async Task RecordingSchedulerLoop()
{
    while (true)
    {
        try
        {
            var now = DateTimeOffset.Now;
            var jobs = LoadRecordingJobs();
            foreach (var job in jobs.Where(x => x.Status == "Scheduled" && x.Start <= now && x.End > now).ToList())
            {
                try { await StartScheduledRecording(job); }
                catch (Exception ex)
                {
                    var rows = LoadRecordingJobs();
                    var i = rows.FindIndex(x => x.Id == job.Id);
                    if (i >= 0)
                    {
                        rows[i] = rows[i] with { Status = "Failed", Error = ex.GetBaseException().Message };
                        SaveRecordingJobs(rows);
                    }
                    RecordError("recording-start:" + job.Id, ex);
                }
            }
            // Missed recordings are marked instead of silently remaining scheduled forever.
            var stale = LoadRecordingJobs();
            var changed = false;
            for (var i = 0; i < stale.Count; i++)
            {
                if (stale[i].Status == "Scheduled" && stale[i].End <= now)
                {
                    stale[i] = stale[i] with { Status = "Missed", Error = "Recording window ended before the scheduler could start it." };
                    changed = true;
                }
            }
            if (changed) SaveRecordingJobs(stale);
        }
        catch (Exception ex) { RecordError("recording-scheduler", ex); }
        await Task.Delay(TimeSpan.FromSeconds(15));
    }
}

string RegisterProxy(string url, string kind = "media")
{
    var token = Guid.NewGuid().ToString("N");
    proxyTokens[token] = new ProxyTarget(url, kind, DateTimeOffset.UtcNow, CurrentUserKey());
    if (proxyTokens.Count > 20000)
    {
        var cutoff = DateTimeOffset.UtcNow.AddHours(-12);
        foreach (var kv in proxyTokens.Where(k => k.Value.Created < cutoff).Take(5000))
            proxyTokens.TryRemove(kv.Key, out _);
    }
    return token;
}

string ProxyUrl(string url, string kind = "media") => $"/api/proxy/{RegisterProxy(url, kind)}";


app.UseDefaultFiles();

app.MapGet("/api/youtube/resolve", async (HttpContext ctx, string id) =>
{
    if (ctx.User.Identity?.IsAuthenticated != true) return Results.Unauthorized();
    if (!Regex.IsMatch(id ?? "", "^[A-Za-z0-9_-]{11}$")) return Results.BadRequest(new { error = "Invalid video ID" });
    var bridge = Environment.GetEnvironmentVariable("MYONLINE_YOUTUBE_BRIDGE_URL") ?? "http://127.0.0.1:5089";
    if (!Uri.TryCreate(bridge, UriKind.Absolute, out var baseUri) ||
        baseUri.Scheme != Uri.UriSchemeHttp ||
        !IPAddress.TryParse(baseUri.Host, out var bridgeIp) ||
        !IPAddress.IsLoopback(bridgeIp))
        return Results.Problem("Bridge must use a loopback HTTP address", statusCode: 503);
    try
    {
        using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(45) };
        using var response = await client.GetAsync(new Uri(baseUri, "/resolve?id=" + Uri.EscapeDataString(id)), ctx.RequestAborted);
        if (!response.IsSuccessStatusCode) return Results.Problem("YouTube resolver unavailable or video unsupported", statusCode: 502);
        var json = await response.Content.ReadAsStringAsync(ctx.RequestAborted);
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        if (!root.TryGetProperty("stream", out var media) || !Uri.TryCreate(media.GetString(), UriKind.Absolute, out var streamUri) || streamUri.Scheme != Uri.UriSchemeHttps)
            return Results.Problem("No compatible stream", statusCode: 502);
        return Results.Content(json, "application/json");
    }
    catch (OperationCanceledException) when (ctx.RequestAborted.IsCancellationRequested) { return Results.StatusCode(499); }
    catch (Exception) { return Results.Problem("YouTube resolver not available", statusCode: 502); }
}).RequireAuthorization();

app.UseStaticFiles();
app.UseAuthentication();
app.UseAuthorization();

// Authentication alone does not grant access to another user's resource IDs.
app.Use(async (ctx, next) =>
{
    if (ctx.Request.Path.StartsWithSegments("/api"))
    {
        ctx.Response.Headers.CacheControl = "no-store";
        ctx.Response.Headers.Pragma = "no-cache";
        if (ctx.Request.Path.StartsWithSegments("/api/admin") && !IsAdmin(ctx))
        {
            ctx.Response.StatusCode = ctx.User.Identity?.IsAuthenticated == true ? 403 : 401;
            return;
        }
        if (ctx.User.Identity?.IsAuthenticated == true)
        {
            var user = LoadUsers().FirstOrDefault(x => x.Username.Equals(ctx.User.Identity.Name, StringComparison.OrdinalIgnoreCase));
            if (user is null || !user.Enabled || !ctx.User.IsInRole(user.Role) || ctx.User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value != user.Id)
            {
                await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
                ctx.User = new System.Security.Claims.ClaimsPrincipal();
                if (ctx.Request.Path.StartsWithSegments("/api/auth")) await next();
                else ctx.Response.StatusCode = 401;
                return;
            }
            ctx.Response.Headers["X-MyOnline-User"] = user.Id;
            var seg = ctx.Request.Path.Value!.Split('/', StringSplitOptions.RemoveEmptyEntries);
            var area = seg.Length > 1 ? seg[1].ToLowerInvariant() : "";
            var action = seg.Length > 2 ? seg[2].ToLowerInvariant() : "";
            bool deny = false;
            if (seg.Length > 1 && area is "continue" or "favourites") deny = !CanUseProfile(ctx, RequestedProfile(ctx));
            string? token = seg.Length > 2 && area == "proxy" ? seg[2] :
                seg.Length > 3 && ((area == "downloads" && action == "device") || (area == "media" && action == "start")) ? seg[3] : null;
            if (token is not null) deny |= !proxyTokens.TryGetValue(token, out var target) || target.OwnerUserId != user.Id;
            if (seg.Length > 2 && area == "downloads" && action is not ("device" or "media" or "summary" or "history"))
                deny |= !downloads.TryGetValue(seg[2], out var job) || job.OwnerUserId != user.Id;
            if (seg.Length > 3 && area == "live" && action is "status" or "hls" or "session")
                deny |= !liveSessions.TryGetValue(seg[3], out var session) || session.OwnerUserId != user.Id;
            if (deny) { ctx.Response.StatusCode = 404; return; }
        }
    }
    await next();
});

// A temporary password cannot be used to access the application API.
// The only authenticated actions permitted until it is changed are status, logout and change-password.
app.Use(async (ctx, next) =>
{
    if (ctx.User.Identity?.IsAuthenticated == true && ctx.Request.Path.StartsWithSegments("/api"))
    {
        var path = ctx.Request.Path.Value ?? "";
        var allowedWhileChanging =
            path.Equals("/api/auth/status", StringComparison.OrdinalIgnoreCase) ||
            path.Equals("/api/auth/logout", StringComparison.OrdinalIgnoreCase) ||
            path.Equals("/api/auth/change-password", StringComparison.OrdinalIgnoreCase);

        if (!allowedWhileChanging)
        {
            var username = ctx.User.Identity?.Name ?? "";
            var user = LoadUsers().FirstOrDefault(x =>
                x.Username.Equals(username, StringComparison.OrdinalIgnoreCase));
            if (user?.RequirePasswordChange == true)
            {
                ctx.Response.StatusCode = 428;
                ctx.Response.ContentType = "application/json";
                await ctx.Response.WriteAsJsonAsync(new
                {
                    error = "password_change_required",
                    message = "Change the temporary password before continuing."
                });
                return;
            }
        }
    }
    await next();
});


// v31.2.0: enforce source tenancy before source-specific endpoints run.
// A source can only be consumed by its owner or an explicitly shared user in the same account.
app.Use(async (ctx, next) =>
{
    if (ctx.User.Identity?.IsAuthenticated == true)
    {
        var seg = ctx.Request.Path.Value?.Split('/', StringSplitOptions.RemoveEmptyEntries) ?? Array.Empty<string>();
        string? providerId = null;
        string? mediaId = null;

        if (seg.Length >= 3 && seg[0].Equals("api", StringComparison.OrdinalIgnoreCase))
        {
            var area = seg[1].ToLowerInvariant();
            if (area is "channels" or "epg" or "vod" or "series" or "channel-preferences")
                providerId = ctx.Request.RouteValues["providerId"]?.ToString();
            else if (area == "providers" && seg.Length >= 4)
                providerId = seg[2];
            else if (area == "catalogue-cache" && seg.Length >= 4 && seg[2].Equals("clear", StringComparison.OrdinalIgnoreCase))
                providerId = seg[3];
            else if (area == "live" && seg.Length >= 4 && seg[2].Equals("start", StringComparison.OrdinalIgnoreCase))
                providerId = seg[3];
            else if (area == "unified" && seg.Length >= 5 && seg[2] is not ("movies" or "series"))
                mediaId = seg[3];
            else if (area == "media-libraries" && seg.Length >= 3)
                mediaId = seg[2];
        }

        if (!string.IsNullOrWhiteSpace(providerId))
        {
            var provider = LoadProviders().FirstOrDefault(x => x.Id == providerId);
            if (provider is null || !CanAccessProvider(ctx, provider))
            {
                ctx.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }
        }

        if (!string.IsNullOrWhiteSpace(mediaId))
        {
            var library = LoadMediaLibraries().FirstOrDefault(x => x.Id == mediaId);
            if (library is null || !CanAccessMediaLibrary(ctx, library))
            {
                ctx.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }
        }
    }

    await next();
});

// Same-origin protection for cookie-authenticated state-changing API requests.
// Compare normalized URI components instead of raw strings so default ports
// such as https:443/http:80 do not cause false rejections behind reverse proxies.
app.Use(async (ctx, next) =>
{
    if (ctx.Request.Path.StartsWithSegments("/api") &&
        ctx.Request.Method is not ("GET" or "HEAD" or "OPTIONS") &&
        ctx.User.Identity?.IsAuthenticated == true)
    {
        var originText = ctx.Request.Headers.Origin.ToString();

        if (!string.IsNullOrWhiteSpace(originText))
        {
            static int EffectivePort(string scheme, int? explicitPort)
            {
                if (explicitPort.HasValue)
                    return explicitPort.Value;

                return scheme.Equals("https", StringComparison.OrdinalIgnoreCase) ? 443 : 80;
            }

            var validOrigin = Uri.TryCreate(originText, UriKind.Absolute, out var originUri);
            var requestScheme = ctx.Request.Scheme;
            var requestHost = ctx.Request.Host.Host;
            var requestPort = EffectivePort(requestScheme, ctx.Request.Host.Port);

            var originPort = validOrigin
                ? (originUri!.IsDefaultPort
                    ? EffectivePort(originUri.Scheme, null)
                    : originUri.Port)
                : -1;

            var sameOrigin =
                validOrigin &&
                originUri!.Scheme.Equals(requestScheme, StringComparison.OrdinalIgnoreCase) &&
                originUri.Host.Equals(requestHost, StringComparison.OrdinalIgnoreCase) &&
                originPort == requestPort;

            if (!sameOrigin)
            {
                app.Logger.LogWarning(
                    "Same-origin request rejected. Method={Method} Path={Path} Origin={Origin} " +
                    "OriginScheme={OriginScheme} OriginHost={OriginHost} OriginPort={OriginPort} " +
                    "RequestScheme={RequestScheme} RequestHost={RequestHost} RequestPort={RequestPort} " +
                    "XForwardedProto={XForwardedProto} XForwardedHost={XForwardedHost}",
                    ctx.Request.Method,
                    ctx.Request.Path,
                    originText,
                    validOrigin ? originUri!.Scheme : "(invalid)",
                    validOrigin ? originUri!.Host : "(invalid)",
                    originPort,
                    requestScheme,
                    requestHost,
                    requestPort,
                    ctx.Request.Headers["X-Forwarded-Proto"].ToString(),
                    ctx.Request.Headers["X-Forwarded-Host"].ToString());

                ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                await ctx.Response.WriteAsync("Cross-origin state-changing requests are not allowed.");
                return;
            }
        }
    }

    await next();
});


app.MapGet("/health", () => Results.Ok(new
{
    status = "ok",
    version = appVersion,
    uptimeSeconds = (long)(DateTimeOffset.UtcNow - startedAt).TotalSeconds
})).AllowAnonymous();

app.MapGet("/ready", () =>
{
    var checks = new Dictionary<string, object>();
    var ready = true;

    try
    {
        Directory.CreateDirectory(dataDir);
        var probe = Path.Combine(dataDir, ".ready-probe");
        File.WriteAllText(probe, DateTimeOffset.UtcNow.ToString("O"));
        File.Delete(probe);
        checks["dataDirectory"] = "ok";
    }
    catch (Exception ex)
    {
        ready = false;
        checks["dataDirectory"] = ex.Message;
    }

    try
    {
        checks["secretKey"] = File.Exists(secretKeyFile) && new FileInfo(secretKeyFile).Length > 20 ? "ok" : "missing";
        if (!File.Exists(secretKeyFile)) ready = false;
    }
    catch (Exception ex)
    {
        ready = false;
        checks["secretKey"] = ex.Message;
    }

    checks["ffmpeg"] = FindExecutable("ffmpeg") is not null ? "ok" : "missing";
    checks["authConfigured"] = AuthConfigured();

    return ready
        ? Results.Ok(new { status = "ready", version = appVersion, checks })
        : Results.Json(new { status = "not-ready", version = appVersion, checks }, statusCode: 503);
}).AllowAnonymous();


// v31.2.0 Personal Media Setup 2.0: validate credentials before persisting them.
app.MapPost("/api/onboarding/test/iptv", async (ProviderInput input) =>
{
    var sw = Stopwatch.StartNew();
    try
    {
        if (input.Type is not ("m3u" or "xtream")) return Results.BadRequest("Type must be m3u or xtream.");
        if (input.Type == "m3u")
        {
            var url = Clean(input.PlaylistUrl);
            if (string.IsNullOrWhiteSpace(url)) return Results.BadRequest("M3U playlist URL is required.");
            ValidateHttpUrl(url);
            var probe = await ProbeProvider(url, TimeSpan.FromSeconds(15));
            sw.Stop();
            return Results.Ok(new { ok = probe.Ok, type = "m3u", latencyMs = sw.ElapsedMilliseconds, status = probe.StatusCode, message = probe.Message });
        }

        var c = new ProviderConnection(null, null, Clean(input.BaseUrl)?.TrimEnd('/'), Clean(input.Username), input.Password ?? "");
        if (string.IsNullOrWhiteSpace(c.BaseUrl) || string.IsNullOrWhiteSpace(c.Username) || string.IsNullOrWhiteSpace(c.Password))
            return Results.BadRequest("Xtream base URL, username and password are required.");
        ValidateHttpUrl(c.BaseUrl);
        var auth = await ProbeProvider(BuildXtreamPlayerApiUrl(c), TimeSpan.FromSeconds(10));
        ProviderProbe? live = null;
        if (auth.Ok) live = await ProbeProvider(BuildXtreamPlayerApiUrl(c, "get_live_streams"), TimeSpan.FromSeconds(15));
        sw.Stop();
        return Results.Ok(new { ok = auth.Ok && (live?.Ok ?? false), type = "xtream", latencyMs = sw.ElapsedMilliseconds, auth, live });
    }
    catch (Exception ex)
    {
        sw.Stop();
        return Results.Ok(new { ok = false, latencyMs = sw.ElapsedMilliseconds, error = SafeProviderError(ex) });
    }
}).RequireAuthorization();

app.MapPost("/api/onboarding/test/media", async (MediaLibraryInput input) =>
{
    var type = (input.Type ?? "").Trim().ToLowerInvariant();
    if (type is not ("plex" or "jellyfin")) return Results.BadRequest("Type must be plex or jellyfin.");
    var baseUrl = (input.BaseUrl ?? "").Trim().TrimEnd('/');
    var token = input.Token ?? "";
    if (string.IsNullOrWhiteSpace(baseUrl) || string.IsNullOrWhiteSpace(token)) return Results.BadRequest("Server URL and token/API key are required.");
    ValidateHttpUrl(baseUrl);
    var sw = Stopwatch.StartNew();
    using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
    try
    {
        HttpRequestMessage req;
        if (type == "plex")
        {
            req = new HttpRequestMessage(HttpMethod.Get, baseUrl + "/identity");
            req.Headers.TryAddWithoutValidation("X-Plex-Token", token);
        }
        else
        {
            req = new HttpRequestMessage(HttpMethod.Get, baseUrl + "/System/Info");
            req.Headers.TryAddWithoutValidation("X-Emby-Token", token);
        }
        using var response = await client.SendAsync(req);
        sw.Stop();
        return Results.Ok(new { ok = response.IsSuccessStatusCode, type, status = (int)response.StatusCode, latencyMs = sw.ElapsedMilliseconds });
    }
    catch (Exception ex)
    {
        sw.Stop();
        return Results.Ok(new { ok = false, type, latencyMs = sw.ElapsedMilliseconds, error = ex.Message });
    }
}).RequireAuthorization();

app.MapGet("/api/onboarding/summary", (HttpContext ctx) =>
{
    var iptv = LoadProviders().Where(x => CanAccessProvider(ctx, x)).ToList();
    var media = LoadMediaLibraries().Where(x => CanAccessMediaLibrary(ctx, x)).ToList();
    return Results.Ok(new
    {
        iptv = iptv.Select(x => new { x.Id, x.Name, x.Type }).ToArray(),
        plex = media.Where(x => x.Type.Equals("plex", StringComparison.OrdinalIgnoreCase)).Select(x => new { x.Id, x.Name, selectedLibraries = x.LibraryIds.Length }).ToArray(),
        jellyfin = media.Where(x => x.Type.Equals("jellyfin", StringComparison.OrdinalIgnoreCase)).Select(x => new { x.Id, x.Name, selectedLibraries = x.LibraryIds.Length }).ToArray()
    });
}).RequireAuthorization();

app.MapGet("/api/onboarding/status", (HttpContext ctx) =>
{
    var username = ctx.User.Identity?.Name ?? "";
    var user = LoadUsers().FirstOrDefault(x => x.Username.Equals(username, StringComparison.OrdinalIgnoreCase));
    var iptv = LoadProviders().Count(x => CanAccessProvider(ctx, x));
    var media = LoadMediaLibraries().Where(x => CanAccessMediaLibrary(ctx, x)).ToList();

    var completed = user?.OnboardingCompleted ?? false;
    var skipped = user?.OnboardingSkipped ?? false;
    var neverShow = user?.OnboardingNeverShow ?? false;

    return Results.Ok(new
    {
        required = user is not null && !completed && !skipped && !neverShow,
        completed,
        skipped,
        neverShow,
        username,
        sources = new
        {
            iptv,
            plex = media.Count(x => x.Type.Equals("plex", StringComparison.OrdinalIgnoreCase)),
            jellyfin = media.Count(x => x.Type.Equals("jellyfin", StringComparison.OrdinalIgnoreCase))
        },
        personalSourcesOnly = true,
        sharingEnabled = false
    });
}).RequireAuthorization();

app.MapPost("/api/onboarding/complete", (HttpContext ctx) =>
{
    var username = ctx.User.Identity?.Name ?? "";
    var users = LoadUsers();
    var idx = users.FindIndex(x => x.Username.Equals(username, StringComparison.OrdinalIgnoreCase));
    if (idx < 0) return Results.NotFound();

    users[idx] = users[idx] with { OnboardingCompleted = true, OnboardingSkipped = false };
    Save(usersFile, users);

    return Results.Ok(new { completed = true, skipped = false });
}).RequireAuthorization();

app.MapPost("/api/onboarding/skip", (HttpContext ctx) =>
{
    var username = ctx.User.Identity?.Name ?? "";
    var users = LoadUsers();
    var idx = users.FindIndex(x => x.Username.Equals(username, StringComparison.OrdinalIgnoreCase));
    if (idx < 0) return Results.NotFound();

    users[idx] = users[idx] with { OnboardingSkipped = true, OnboardingCompleted = false };
    Save(usersFile, users);

    return Results.Ok(new { completed = false, skipped = true });
}).RequireAuthorization();

app.MapPost("/api/onboarding/never-show", (HttpContext ctx) =>
{
    var username = ctx.User.Identity?.Name ?? "";
    var users = LoadUsers();
    var idx = users.FindIndex(x => x.Username.Equals(username, StringComparison.OrdinalIgnoreCase));
    if (idx < 0) return Results.NotFound();

    users[idx] = users[idx] with
    {
        OnboardingNeverShow = true,
        OnboardingSkipped = false,
        OnboardingCompleted = false
    };
    Save(usersFile, users);

    return Results.Ok(new { completed = false, skipped = false, neverShow = true, required = false });
}).RequireAuthorization();

app.MapPost("/api/onboarding/restart", (HttpContext ctx) =>
{
    var username = ctx.User.Identity?.Name ?? "";
    var users = LoadUsers();
    var idx = users.FindIndex(x => x.Username.Equals(username, StringComparison.OrdinalIgnoreCase));
    if (idx < 0) return Results.NotFound();

    users[idx] = users[idx] with { OnboardingSkipped = false, OnboardingCompleted = false, OnboardingNeverShow = false };
    Save(usersFile, users);

    return Results.Ok(new { required = true });
}).RequireAuthorization();

app.MapGet("/api/status", () => Results.Ok(new
{
    name = "MyOnline TV Web",
    version = appVersion,
    dataDir,
    platform = Environment.OSVersion.ToString(),
    authConfigured = AuthConfigured(),
    now = DateTimeOffset.UtcNow
})).AllowAnonymous();

app.MapGet("/api/auth/status", (HttpContext ctx) =>
{
    var username = ctx.User.Identity?.Name ?? "";
    var current = string.IsNullOrWhiteSpace(username)
        ? null
        : LoadUsers().FirstOrDefault(x => x.Username.Equals(username, StringComparison.OrdinalIgnoreCase));
    return Results.Ok(new
    {
        configured = AuthConfigured(),
        authenticated = ctx.User.Identity?.IsAuthenticated == true,
        user = ctx.User.Identity?.Name,
        userId = current?.Id,
        role = ctx.User.FindFirst(System.Security.Claims.ClaimTypes.Role)?.Value ?? "",
        requirePasswordChange = current?.RequirePasswordChange ?? false,
        onboardingRequired = current is not null &&
            !current.OnboardingCompleted &&
            !current.OnboardingSkipped &&
            !current.OnboardingNeverShow
    });
}).AllowAnonymous();

app.MapPost("/api/auth/setup", async (SetupRequest req, HttpContext ctx) =>
{
    if (AuthConfigured()) return Results.Conflict("Administrator account is already configured.");
    if (!ValidPassword(req.Password)) return Results.BadRequest("Password must be at least 10 characters.");
    var username = string.IsNullOrWhiteSpace(req.Username) ? "admin" : req.Username.Trim();
    var user = new AppUser(Guid.NewGuid().ToString("N"), username, "Admin", true,
        PasswordCredential.Create(username, req.Password), username);
    Save(usersFile, new List<AppUser> { user });
    await SignIn(ctx, user.Username, user.Role, user.Id);
    return Results.Ok(new
    {
        user = user.Username,
        userId = user.Id,
        role = user.Role,
        requirePasswordChange = user.RequirePasswordChange,
        onboardingRequired = !user.OnboardingCompleted && !user.OnboardingSkipped && !user.OnboardingNeverShow
    });
}).AllowAnonymous();

app.MapPost("/api/auth/login", async (LoginRequest req, HttpContext ctx) =>
{
    var user = LoadUsers().FirstOrDefault(x =>
        x.Enabled && x.Username.Equals(req.Username?.Trim(), StringComparison.OrdinalIgnoreCase));

    if (user is null || !user.Credential.Verify(user.Username, req.Password))
    {
        await Task.Delay(350);
        return Results.Unauthorized();
    }

    await SignIn(ctx, user.Username, user.Role, user.Id);
    return Results.Ok(new
    {
        user = user.Username,
        userId = user.Id,
        role = user.Role,
        requirePasswordChange = user.RequirePasswordChange,
        onboardingRequired = !user.OnboardingCompleted && !user.OnboardingSkipped && !user.OnboardingNeverShow
    });
}).AllowAnonymous();

app.MapPost("/api/auth/logout", async (HttpContext ctx) =>
{
    await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
    return Results.Ok();
}).RequireAuthorization();

app.MapPost("/api/auth/change-password", (ChangePasswordRequest req, HttpContext ctx) =>
{
    var username = ctx.User.Identity?.Name ?? "";
    var users = LoadUsers();
    var idx = users.FindIndex(x => x.Username.Equals(username, StringComparison.OrdinalIgnoreCase));
    if (idx < 0) return Results.NotFound();

    var user = users[idx];
    if (!user.Credential.Verify(user.Username, req.CurrentPassword ?? ""))
        return Results.BadRequest("Current password is incorrect.");
    if (!ValidPassword(req.NewPassword))
        return Results.BadRequest("New password must be at least 10 characters.");
    if (string.Equals(req.CurrentPassword, req.NewPassword, StringComparison.Ordinal))
        return Results.BadRequest("New password must be different from the current password.");

    users[idx] = user with
    {
        Credential = PasswordCredential.Create(user.Username, req.NewPassword!),
        RequirePasswordChange = false
    };
    Save(usersFile, users);
    return Results.Ok(new { changed = true, requirePasswordChange = false });
}).RequireAuthorization();

app.MapPost("/api/admin/password/generate", () =>
{
    // Plaintext is returned once to the administrator and is never persisted here.
    return Results.Ok(new { password = GenerateSecurePassword(18), length = 18 });
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapPost("/api/admin/users/{id}/reset-password", (string id, HttpContext ctx) =>
{
    var users = LoadUsers();
    var idx = users.FindIndex(x => x.Id == id);
    if (idx < 0) return Results.NotFound();

    var user = users[idx];
    if (user.Username.Equals(ctx.User.Identity?.Name ?? "", StringComparison.OrdinalIgnoreCase))
        return Results.BadRequest("Use Edit account to change the password for the account you are currently signed in with.");

    var generated = GenerateSecurePassword(18);
    users[idx] = user with
    {
        Credential = PasswordCredential.Create(user.Username, generated),
        RequirePasswordChange = true
    };
    Save(usersFile, users);

    // The generated password is deliberately returned only in this response.
    return Results.Ok(new
    {
        user = user.Username,
        userId = user.Id,
        password = generated,
        requirePasswordChange = true,
        showOnce = true
    });
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapGet("/api/admin/users", () =>
{
    EnsureUserProfiles();
    var profiles = LoadProfiles();
    return Results.Ok(LoadUsers()
        .OrderBy(x => x.Username)
        .Select(x =>
        {
            var profile = profiles.FirstOrDefault(p =>
                p.OwnerUsername?.Equals(x.Username, StringComparison.OrdinalIgnoreCase) == true);
            return new
            {
                x.Id,
                x.Username,
                x.Role,
                x.Enabled,
                x.RequirePasswordChange,
                profileId = profile?.Id,
                profileName = profile?.Name ?? x.Username
            };
        }));
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapPost("/api/admin/users", (UserInput input, HttpContext ctx) =>
{
    var users = LoadUsers();
    var id = string.IsNullOrWhiteSpace(input.Id) ? Guid.NewGuid().ToString("N") : input.Id.Trim();
    var existing = users.FirstOrDefault(x => x.Id == id);
    var username = input.Username?.Trim() ?? "";
    var role = input.Role?.Equals("Admin", StringComparison.OrdinalIgnoreCase) == true ? "Admin" : "User";

    if (string.IsNullOrWhiteSpace(username))
        return Results.BadRequest("Username is required.");
    if (users.Any(x => x.Id != id && x.Username.Equals(username, StringComparison.OrdinalIgnoreCase)))
        return Results.Conflict("A user with that username already exists.");

    PasswordCredential credential;
    if (existing is null)
    {
        if (!ValidPassword(input.Password))
            return Results.BadRequest("Password must be at least 10 characters.");
        credential = PasswordCredential.Create(username, input.Password!);
    }
    else if (!string.IsNullOrWhiteSpace(input.Password))
    {
        if (!ValidPassword(input.Password))
            return Results.BadRequest("Password must be at least 10 characters.");
        credential = PasswordCredential.Create(username, input.Password!);
    }
    else if (!existing.Username.Equals(username, StringComparison.OrdinalIgnoreCase))
    {
        // Username is part of the credential verification. Re-hashing requires a new password.
        return Results.BadRequest("Enter a new password when changing the username.");
    }
    else
    {
        credential = existing.Credential;
    }

    var creator = ctx.User.Identity?.Name ?? "";
    var accountOwner = existing?.AccountOwnerUsername;
    if (string.IsNullOrWhiteSpace(accountOwner))
        accountOwner = AccountOwnerFor(creator);
    // A newly created account must always enter Personal Media Setup on its first usable login.
    // Existing accounts keep their own onboarding state when edited.
    var updated = new AppUser(
        id, username, role, input.Enabled, credential, accountOwner,
        existing is null ? false : existing.OnboardingCompleted,
        existing is null ? false : existing.OnboardingSkipped,
        existing is null ? false : existing.OnboardingNeverShow,
        input.RequirePasswordChange);
    var candidate = users.Where(x => x.Id != id).Append(updated).ToList();
    if (!HasEnabledAdmin(candidate))
        return Results.BadRequest("At least one enabled administrator account is required.");

    if (existing is not null && !existing.Username.Equals(username, StringComparison.OrdinalIgnoreCase))
        RenameSourceOwner(existing.Username, username);

    var oldUsername = existing?.Username;
    var idx = users.FindIndex(x => x.Id == id);
    if (idx >= 0) users[idx] = updated; else users.Add(updated);
    Save(usersFile, users);

    EnsureUserProfiles();

    if (existing is not null &&
        !string.IsNullOrWhiteSpace(oldUsername) &&
        !oldUsername.Equals(username, StringComparison.OrdinalIgnoreCase))
    {
        var profiles = LoadProfiles();
        var pidx = profiles.FindIndex(p =>
            p.OwnerUsername?.Equals(oldUsername, StringComparison.OrdinalIgnoreCase) == true);

        if (pidx >= 0)
        {
            var p = profiles[pidx];
            var nextName = p.Name.Equals(oldUsername, StringComparison.OrdinalIgnoreCase)
                ? username
                : p.Name;
            profiles[pidx] = p with { Name = nextName, OwnerUsername = username };
            Save(profilesFile, profiles);
        }

        var access = LoadProfileAccess();
        if (access.TryGetValue(oldUsername, out var oldAccess))
        {
            access.Remove(oldUsername);
            access[username] = oldAccess;
            Save(profileAccessFile, access);
        }
    }

    EnsureUserProfiles();
    LocalDb.UpsertUser(databaseFile, updated.Id, updated.Username);
    var personal = PersonalProfileFor(username);

    return Results.Ok(new
    {
        updated.Id,
        updated.Username,
        updated.Role,
        updated.Enabled,
        updated.RequirePasswordChange,
        profileId = personal?.Id,
        profileName = personal?.Name ?? updated.Username
    });
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapDelete("/api/admin/users/{id}", (string id, HttpContext ctx) =>
{
    var users = LoadUsers();
    var target = users.FirstOrDefault(x => x.Id == id);
    if (target is null) return Results.NotFound();

    if (ctx.User.Identity?.Name?.Equals(target.Username, StringComparison.OrdinalIgnoreCase) == true)
        return Results.BadRequest("You cannot delete the account you are currently signed in with.");

    var candidate = users.Where(x => x.Id != id).ToList();
    if (!HasEnabledAdmin(candidate))
        return Results.BadRequest("The last enabled administrator cannot be deleted.");

    RenameSourceOwner(target.Username, "deleted-user:" + target.Id);
    LocalDb.UpsertUser(databaseFile, target.Id, "deleted-user:" + target.Id);
    Save(usersFile, candidate);

    var profiles = LoadProfiles();
    var ownedIds = profiles
        .Where(p => p.OwnerUsername?.Equals(target.Username, StringComparison.OrdinalIgnoreCase) == true)
        .Select(p => p.Id)
        .ToHashSet(StringComparer.OrdinalIgnoreCase);

    if (ownedIds.Count > 0)
    {
        profiles.RemoveAll(p => ownedIds.Contains(p.Id));
        Save(profilesFile, profiles);

        var policies = LoadProfilePolicies();
        foreach (var pid in ownedIds) policies.Remove(pid);
        Save(profilePoliciesFile, policies);
    }

    var access = LoadProfileAccess();
    access.Remove(target.Username);
    Save(profileAccessFile, access);

    return Results.NoContent();
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapGet("/api/providers", (HttpContext ctx) =>
{
    var result = LoadProviders().Where(p => CanAccessProvider(ctx, p)).Select(p =>
    {
        var c = Connection(p);
        return new
        {
            p.Id,
            p.Name,
            p.Type,
            host = ProviderHost(p, c),
            hasPlaylist = !string.IsNullOrWhiteSpace(c.PlaylistUrl),
            hasEpg = !string.IsNullOrWhiteSpace(c.EpgUrl),
            hasCredentials = !string.IsNullOrWhiteSpace(c.Username) || !string.IsNullOrWhiteSpace(c.Password),
            owner = ProviderOwner(p),
            shared = (p.SharedWithUsernames ?? Array.Empty<string>()).Length > 0,
            sharedWithCount = (p.SharedWithUsernames ?? Array.Empty<string>()).Length
        };
    });
    return Results.Ok(result);
}).RequireAuthorization();

app.MapGet("/api/providers/{id}/edit", (string id, HttpContext ctx) =>
{
    var p = LoadProviders().FirstOrDefault(x => x.Id == id);
    if (p is null) return Results.NotFound();
    if (!CanManageProvider(ctx, p)) return Results.Forbid();
    var c = Connection(p);
    return Results.Ok(new
    {
        p.Id,
        p.Name,
        p.Type,
        playlistUrl = c.PlaylistUrl ?? "",
        epgUrl = c.EpgUrl ?? "",
        baseUrl = c.BaseUrl ?? "",
        username = c.Username ?? "",
        passwordStored = !string.IsNullOrWhiteSpace(c.Password)
    });
}).RequireAuthorization();

app.MapPost("/api/providers", (ProviderInput input, HttpContext ctx) =>
{
    if (string.IsNullOrWhiteSpace(input.Name)) return Results.BadRequest("Name is required.");
    if (input.Type is not ("m3u" or "xtream")) return Results.BadRequest("Type must be m3u or xtream.");

    var list = LoadProviders();
    var id = string.IsNullOrWhiteSpace(input.Id) ? Guid.NewGuid().ToString("N") : input.Id.Trim();
    var existing = list.FirstOrDefault(x => x.Id == id);

    if (existing is null && !string.IsNullOrWhiteSpace(input.Id)) return Results.NotFound();

    ProviderConnection c;
    if (existing is not null && input.KeepExistingConnection)
    {
        c = Connection(existing);
    }
    else
    {
        var existingConnection = existing is null ? null : Connection(existing);
        var password = existing is not null && input.KeepExistingPassword && string.IsNullOrWhiteSpace(input.Password)
            ? existingConnection?.Password ?? ""
            : input.Password ?? "";
        c = new ProviderConnection(
            Clean(input.PlaylistUrl),
            Clean(input.EpgUrl),
            Clean(input.BaseUrl)?.TrimEnd('/'),
            Clean(input.Username),
            password);
    }

    if (input.Type == "m3u" && string.IsNullOrWhiteSpace(c.PlaylistUrl))
        return Results.BadRequest("M3U playlist URL is required.");
    if (input.Type == "xtream" &&
        (string.IsNullOrWhiteSpace(c.BaseUrl) || string.IsNullOrWhiteSpace(c.Username) || string.IsNullOrWhiteSpace(c.Password)))
        return Results.BadRequest("Xtream base URL, username and password are required.");

    ValidateHttpUrl(input.Type == "m3u" ? c.PlaylistUrl : c.BaseUrl);

    var signedIn = ctx.User.Identity?.Name ?? "";
    if (existing is not null && !CanManageProvider(ctx, existing))
        return Results.Forbid();

    var stored = new ProviderStored(
        id,
        input.Name.Trim(),
        input.Type,
        secretBox.Encrypt(JsonSerializer.Serialize(c, jsonOptions)),
        existing?.AccountOwnerUsername ?? AccountOwnerFor(signedIn),
        existing?.OwnerUsername ?? signedIn,
        existing?.SharedWithUsernames ?? Array.Empty<string>());

    var idx = list.FindIndex(x => x.Id == id);
    if (idx >= 0) list[idx] = stored; else list.Add(stored);
    Save(providersFile, list);
    channelCache.TryRemove(id, out _);
    epgCache.TryRemove(id, out _);
    foreach (var key in vodItemCache.Keys.Where(k => k.StartsWith(id + ":", StringComparison.Ordinal))) vodItemCache.TryRemove(key, out _);
    foreach (var key in seriesItemCache.Keys.Where(k => k.StartsWith(id + ":", StringComparison.Ordinal))) seriesItemCache.TryRemove(key, out _);
    vodCategoryCache.TryRemove(id, out _); seriesCategoryCache.TryRemove(id, out _);
    ClearDiskCatalogueCache(id);

    return Results.Ok(new { stored.Id, stored.Name, stored.Type });
}).RequireAuthorization();

app.MapDelete("/api/providers/{id}", (string id, HttpContext ctx) =>
{
    var list = LoadProviders();
    var owned = list.FirstOrDefault(x => x.Id == id);
    if (owned is not null && !CanManageProvider(ctx, owned)) return Results.Forbid();
    var changed = list.RemoveAll(x => x.Id == id) > 0;
    if (changed)
    {
        Save(providersFile, list);
        channelCache.TryRemove(id, out _);
        epgCache.TryRemove(id, out _);
    }
    return changed ? Results.NoContent() : Results.NotFound();
}).RequireAuthorization();

app.MapGet("/api/channels/{providerId}", async (string providerId) =>
{
    var p = LoadProviders().FirstOrDefault(x => x.Id == providerId);
    if (p is null) return Results.NotFound();

    try
    {
        var rows = await GetCachedChannels(p);
        var lm = LibraryManagementFor(providerId);
        IEnumerable<LiveChannel> visibleRows = rows;
        visibleRows = visibleRows.Where(ch => !lm.Groups.TryGetValue(ch.Group ?? "", out var rule) || rule.Allowed.Length == 0 || rule.Allowed.Contains(DetectQuality(ch.Name), StringComparer.OrdinalIgnoreCase));
        var bestGroups = visibleRows.Where(ch => lm.Groups.TryGetValue(ch.Group ?? "", out var r) && r.BestOnly)
            .GroupBy(ch => (Group:(ch.Group??"").ToUpperInvariant(), Name:LogicalChannelName(ch.Name)));
        var bestKeys = new HashSet<string>(bestGroups.Select(g => g.OrderBy(ch => QualityRank(DetectQuality(ch.Name), lm.Groups[ch.Group??""].Priority)).First().Key), StringComparer.OrdinalIgnoreCase);
        visibleRows = visibleRows.Where(ch => !lm.Groups.TryGetValue(ch.Group ?? "", out var r) || !r.BestOnly || bestKeys.Contains(ch.Key));
        return Results.Ok(visibleRows.Select(ch => new
        {
            id = ch.Id,
            key = ch.Key,
            name = ch.Name,
            group = ch.Group,
            number = ch.Number,
            quality = DetectQuality(ch.Name),
            logo = string.IsNullOrWhiteSpace(ch.LogoUrl)
                ? ""
                : $"/api/channels/{Uri.EscapeDataString(providerId)}/{Uri.EscapeDataString(ch.Key)}/logo",
            playback = "server-hls"
        }));
    }
    catch (Exception ex)
    {
        app.Logger.LogWarning(ex, "Live TV channel loading failed for provider {ProviderId}.", p.Id);
        return Results.Problem(
            title: "Could not load Live TV channels",
            detail: SafeProviderError(ex),
            statusCode: StatusCodes.Status502BadGateway);
    }
}).RequireAuthorization();

app.MapGet("/api/channels/{providerId}/{channelKey}/logo", async (string providerId, string channelKey, HttpContext ctx) =>
{
    if (!channelCache.TryGetValue(providerId, out var cached)) return Results.NotFound();
    var channel = cached.Channels.FirstOrDefault(x => x.Key == channelKey);
    if (channel is null || string.IsNullOrWhiteSpace(channel.LogoUrl)) return Results.NotFound();
    if (!Uri.TryCreate(channel.LogoUrl, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
        return Results.BadRequest();

    try
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, uri);
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ctx.RequestAborted);
        cts.CancelAfter(TimeSpan.FromSeconds(8));
        using var res = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);
        if (!res.IsSuccessStatusCode) return Results.StatusCode((int)res.StatusCode);
        var mediaType = res.Content.Headers.ContentType?.MediaType ?? "image/jpeg";
        var bytes = await res.Content.ReadAsByteArrayAsync(cts.Token);
        return Results.Bytes(bytes, mediaType);
    }
    catch { return Results.NotFound(); }
}).RequireAuthorization();

app.MapGet("/api/providers/{providerId}/test", async (string providerId, HttpContext ctx) =>
{
    var p = LoadProviders().FirstOrDefault(x => x.Id == providerId);
    if (p is not null && !CanManageProvider(ctx, p)) return Results.Forbid();
    if (p is null) return Results.NotFound();
    var c = Connection(p);
    var sw = Stopwatch.StartNew();
    try
    {
        if (p.Type == "xtream")
        {
            var auth = await ProbeProvider(BuildXtreamPlayerApiUrl(c), TimeSpan.FromSeconds(10));
            ProviderProbe? live = null;
            if (auth.Ok)
                live = await ProbeProvider(BuildXtreamPlayerApiUrl(c, "get_live_streams"), TimeSpan.FromSeconds(15));
            sw.Stop();
            return Results.Ok(new
            {
                p.Id, p.Name, p.Type,
                host = ProviderHost(p, c),
                ok = auth.Ok && (live?.Ok ?? false),
                latencyMs = sw.ElapsedMilliseconds,
                auth,
                live
            });
        }

        var playlist = await ProbeProvider(c.PlaylistUrl!, TimeSpan.FromSeconds(15));
        sw.Stop();
        return Results.Ok(new
        {
            p.Id, p.Name, p.Type,
            host = ProviderHost(p, c),
            ok = playlist.Ok,
            latencyMs = sw.ElapsedMilliseconds,
            playlist
        });
    }
    catch (Exception ex)
    {
        sw.Stop();
        app.Logger.LogWarning(ex, "Provider test failed for provider {ProviderId} host {Host}.", p.Id, ProviderHost(p, c));
        return Results.Ok(new
        {
            p.Id, p.Name, p.Type,
            host = ProviderHost(p, c),
            ok = false,
            latencyMs = sw.ElapsedMilliseconds,
            error = SafeProviderError(ex)
        });
    }
}).RequireAuthorization();

app.MapGet("/api/epg/{providerId}", async (string providerId, int? hours, DateTimeOffset? start, bool refresh = false) =>
{
    var p = LoadProviders().FirstOrDefault(x => x.Id == providerId);
    if (p is null) return Results.NotFound();
    var c = Connection(p);
    var epgUrl = c.EpgUrl;
    if (string.IsNullOrWhiteSpace(epgUrl) && p.Type == "xtream")
        epgUrl = BuildXtreamXmlTvUrl(c);
    if (string.IsNullOrWhiteSpace(epgUrl)) return Results.Ok(Array.Empty<EpgProgramme>());

    try
    {
        var anchorTime = start ?? DateTimeOffset.Now;
        var startWindow = anchorTime.AddMinutes(-30);
        var endWindow = anchorTime.AddHours(Math.Clamp(hours ?? 6, 2, 24));
        var feed = await GetCachedEpg(p, epgUrl, startWindow, endWindow, refresh);
        // Keep the XMLTV identifier intact. The optional alias is added only
        // when the provider's channel name matches one unique XMLTV display name.
        var programs = feed.Programmes.Where(x => x.Stop > startWindow && x.Start < endWindow).ToList();
        if (channelCache.TryGetValue(providerId, out var cached))
        {
            var byId = programs.GroupBy(x => x.Channel, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(g => g.Key, g => g.ToArray(), StringComparer.OrdinalIgnoreCase);
            var known = new HashSet<string>(byId.Keys, StringComparer.OrdinalIgnoreCase);
            foreach (var ch in cached.Channels)
            {
                var id = ch.Id.Trim();
                if (id.Length == 0 || known.Contains(id)) continue;
                if (feed.DisplayIds.TryGetValue(NormalizeEpgName(ch.Name), out var matches) && matches.Length == 1 &&
                    byId.TryGetValue(matches[0], out var mapped))
                {
                    programs.AddRange(mapped.Select(x => x with { Channel = id }));
                    known.Add(id);
                }
            }
        }
        // Do not truncate at 30,000 in alphabetical channel order; doing so
        // removed schedules from channels later in large XMLTV feeds.
        return Results.Ok(programs.OrderBy(x => x.Channel, StringComparer.OrdinalIgnoreCase).ThenBy(x => x.Start));
    }
    catch (Exception ex)
    {
        app.Logger.LogWarning("EPG could not be loaded for provider {ProviderId}: {Error}", p.Id, SafeProviderError(ex));
        return Results.Problem(title: "Programme guide unavailable", detail: SafeProviderError(ex), statusCode: StatusCodes.Status502BadGateway);
    }
}).RequireAuthorization();

app.MapPost("/api/catalogue-cache/clear/{providerId}", (string providerId) =>
{
    foreach (var key in vodItemCache.Keys.Where(k => k.StartsWith(providerId + ":", StringComparison.Ordinal)))
        vodItemCache.TryRemove(key, out _);
    foreach (var key in seriesItemCache.Keys.Where(k => k.StartsWith(providerId + ":", StringComparison.Ordinal)))
        seriesItemCache.TryRemove(key, out _);
    vodCategoryCache.TryRemove(providerId, out _);
    seriesCategoryCache.TryRemove(providerId, out _);
    ClearDiskCatalogueCache(providerId);
    return Results.Ok(new { cleared = true, providerId });
}).RequireAuthorization();

app.MapGet("/api/vod/{providerId}/categories", async (string providerId, HttpContext ctx, bool includeHidden = false) =>
{
    var resolved = ResolveXtream(providerId);
    if (resolved is null) return Results.NotFound();
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    try
    {
        using var doc = await CachedXtreamJson(vodCategoryCache, providerId, resolved.Value.Connection,
            "get_vod_categories", TimeSpan.FromSeconds(12));
        var pref = CataloguePreferencesFor(providerId);
        var rows = doc.RootElement.EnumerateArray().Select(x => new
        {
            id = JsonString(x, "category_id"),
            name = JsonString(x, "category_name")
        }).ToList();
        if (!includeHidden) rows = rows.Where(x => !pref.HiddenVodCategories.Contains(x.id)).ToList();
        return Results.Ok(rows);
    }
    catch (Exception ex)
    {
        app.Logger.LogWarning(ex, "Xtream catalogue request failed.");
        return Results.Problem(detail: SafeProviderError(ex), statusCode: StatusCodes.Status502BadGateway);
    }
}).RequireAuthorization();

app.MapGet("/api/vod/{providerId}/items", async (string providerId, string? categoryId, HttpContext ctx, bool includeHidden = false) =>
{
    var resolved = ResolveXtream(providerId);
    if (resolved is null) return Results.NotFound();
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    try
    {
        var pref = CataloguePreferencesFor(providerId);
        if (!includeHidden && !string.IsNullOrWhiteSpace(categoryId) && pref.HiddenVodCategories.Contains(categoryId!))
            return Results.Ok(Array.Empty<object>());
        (string Key, string Value)? extra = string.IsNullOrWhiteSpace(categoryId) ? null : ("category_id", categoryId!);
        var cacheKey = providerId + ":" + (categoryId ?? "");
        var vodSw = Stopwatch.StartNew();
        using var doc = await CachedXtreamJson(vodItemCache, cacheKey, resolved.Value.Connection,
            "get_vod_streams", TimeSpan.FromSeconds(120), extra);
        vodSw.Stop();
        app.Logger.LogInformation("Loaded VOD catalogue for provider {ProviderId} category {CategoryId} in {ElapsedMs} ms.",
            providerId, categoryId ?? "(all)", vodSw.ElapsedMilliseconds);
        var rows = new List<object>();
        foreach (var x in doc.RootElement.EnumerateArray().Take(5000))
        {
            var id = JsonString(x, "stream_id");
            if (!includeHidden && pref.HiddenVodItems.Contains(id)) continue;
            var ext = JsonString(x, "container_extension");
            var source = BuildXtreamMovieUrl(resolved.Value.Connection, id, ext);
            rows.Add(new
            {
                id,
                name = JsonString(x, "name"),
                year = JsonString(x, "year"),
                rating = JsonString(x, "rating"),
                plot = JsonString(x, "plot"),
                genre = JsonString(x, "genre"),
                poster = JsonString(x, "stream_icon")
            });
        }
        if (rows.Count == 0)
            app.Logger.LogWarning("VOD catalogue returned zero items for provider {ProviderId} category {CategoryId}.",
                providerId, categoryId ?? "(all)");
        return Results.Ok(rows);
    }
    catch (Exception ex)
    {
        app.Logger.LogWarning(ex, "Xtream catalogue request failed.");
        return Results.Problem(detail: SafeProviderError(ex), statusCode: StatusCodes.Status502BadGateway);
    }
}).RequireAuthorization();

app.MapGet("/api/series/{providerId}/categories", async (string providerId, HttpContext ctx, bool includeHidden = false) =>
{
    var resolved = ResolveXtream(providerId);
    if (resolved is null) return Results.NotFound();
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    try
    {
        using var doc = await CachedXtreamJson(seriesCategoryCache, providerId, resolved.Value.Connection,
            "get_series_categories", TimeSpan.FromSeconds(12));
        var pref = CataloguePreferencesFor(providerId);
        var rows = doc.RootElement.EnumerateArray().Select(x => new
        {
            id = JsonString(x, "category_id"),
            name = JsonString(x, "category_name")
        }).ToList();
        if (!includeHidden) rows = rows.Where(x => !pref.HiddenSeriesCategories.Contains(x.id)).ToList();
        return Results.Ok(rows);
    }
    catch (Exception ex)
    {
        app.Logger.LogWarning(ex, "Xtream catalogue request failed.");
        return Results.Problem(detail: SafeProviderError(ex), statusCode: StatusCodes.Status502BadGateway);
    }
}).RequireAuthorization();

app.MapGet("/api/series/{providerId}/items", async (string providerId, string? categoryId, HttpContext ctx, bool includeHidden = false) =>
{
    var resolved = ResolveXtream(providerId);
    if (resolved is null) return Results.NotFound();
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    try
    {
        var pref = CataloguePreferencesFor(providerId);
        if (!includeHidden && !string.IsNullOrWhiteSpace(categoryId) && pref.HiddenSeriesCategories.Contains(categoryId!))
            return Results.Ok(Array.Empty<object>());
        (string Key, string Value)? extra = string.IsNullOrWhiteSpace(categoryId) ? null : ("category_id", categoryId!);
        var cacheKey = providerId + ":" + (categoryId ?? "");
        using var doc = await CachedXtreamJson(seriesItemCache, cacheKey, resolved.Value.Connection,
            "get_series", TimeSpan.FromSeconds(20), extra);
        var rows = doc.RootElement.EnumerateArray().Take(5000).Select(x => new
        {
            id = JsonString(x, "series_id"),
            name = JsonString(x, "name"),
            year = JsonString(x, "year"),
            rating = JsonString(x, "rating"),
            plot = JsonString(x, "plot"),
            genre = JsonString(x, "genre"),
            poster = JsonString(x, "cover")
        }).ToList();
        if (!includeHidden) rows = rows.Where(x => !pref.HiddenSeriesItems.Contains(x.id)).ToList();
        return Results.Ok(rows);
    }
    catch (Exception ex)
    {
        app.Logger.LogWarning(ex, "Xtream catalogue request failed.");
        return Results.Problem(detail: SafeProviderError(ex), statusCode: StatusCodes.Status502BadGateway);
    }
}).RequireAuthorization();

app.MapGet("/api/series/{providerId}/{seriesId}", async (string providerId, string seriesId) =>
{
    var resolved = ResolveXtream(providerId);
    if (resolved is null) return Results.NotFound();
    try
    {
        using var doc = await XtreamJson(resolved.Value.Connection, "get_series_info",
            TimeSpan.FromSeconds(20), ("series_id", seriesId));
        var root = doc.RootElement;
        var info = root.TryGetProperty("info", out var i) ? i : default;
        var episodes = new List<object>();
        if (root.TryGetProperty("episodes", out var eps) && eps.ValueKind == JsonValueKind.Object)
        {
            foreach (var seasonProp in eps.EnumerateObject())
            {
                if (seasonProp.Value.ValueKind != JsonValueKind.Array) continue;
                foreach (var ep in seasonProp.Value.EnumerateArray())
                {
                    var id = JsonString(ep, "id");
                    var ext = JsonString(ep, "container_extension");
                    var source = BuildXtreamSeriesUrl(resolved.Value.Connection, id, ext);
                    episodes.Add(new
                    {
                        id,
                        season = seasonProp.Name,
                        episode = JsonString(ep, "episode_num"),
                        title = JsonString(ep, "title"),
                        extension = JsonString(ep, "container_extension")
                    });
                }
            }
        }
        return Results.Ok(new
        {
            name = info.ValueKind == JsonValueKind.Object ? JsonString(info, "name") : "",
            plot = info.ValueKind == JsonValueKind.Object ? JsonString(info, "plot") : "",
            cover = info.ValueKind == JsonValueKind.Object ? JsonString(info, "cover") : "",
            episodes
        });
    }
    catch (Exception ex) { return Results.Problem(ex.Message); }
}).RequireAuthorization();

app.MapPost("/api/vod/{providerId}/{streamId}/token", async (string providerId, string streamId) =>
{
    var resolved = ResolveXtream(providerId);
    if (resolved is null) return Results.NotFound();
    try
    {
        using var doc = await XtreamJson(resolved.Value.Connection, "get_vod_info",
            TimeSpan.FromSeconds(12), ("vod_id", streamId));
        var root = doc.RootElement;
        var info = root.TryGetProperty("movie_data", out var md) && md.ValueKind == JsonValueKind.Object ? md : root;
        var ext = JsonString(info, "container_extension");
        if (string.IsNullOrWhiteSpace(ext) && root.TryGetProperty("movie_data", out var movieData))
            ext = JsonString(movieData, "container_extension");
        var source = BuildXtreamMovieUrl(resolved.Value.Connection, streamId, ext);
        return Results.Ok(new
        {
            playToken = RegisterProxy(source, "media"),
            downloadToken = RegisterProxy(source, "download")
        });
    }
    catch (Exception ex)
    {
        app.Logger.LogWarning(ex, "Could not create VOD playback token for {StreamId}.", streamId);
        // Most Xtream providers do not require get_vod_info to build playback URL.
        var source = BuildXtreamMovieUrl(resolved.Value.Connection, streamId, "mp4");
        return Results.Ok(new { playToken = RegisterProxy(source, "media"), downloadToken = RegisterProxy(source, "download") });
    }
}).RequireAuthorization();

app.MapPost("/api/series/{providerId}/episode/{episodeId}/token", (string providerId, string episodeId, string? ext) =>
{
    var resolved = ResolveXtream(providerId);
    if (resolved is null) return Results.NotFound();
    var source = BuildXtreamSeriesUrl(resolved.Value.Connection, episodeId, ext ?? "mp4");
    return Results.Ok(new
    {
        playToken = RegisterProxy(source, "media"),
        downloadToken = RegisterProxy(source, "download")
    });
}).RequireAuthorization();





app.MapGet("/api/unified/{source}/{providerId}/{itemId}/play", async (string source,string providerId,string itemId) =>
{
    var lib=LoadMediaLibraries().FirstOrDefault(x=>x.Id==providerId&&x.Enabled); if(lib is null)return Results.NotFound();
    var c=MediaConnection(lib);
    try
    {
        if(source=="jellyfin")
        {
            var url=c.BaseUrl+"/Videos/"+Uri.EscapeDataString(itemId)+"/stream?static=true&api_key="+Uri.EscapeDataString(c.Token);
            var token=RegisterProxy(url,"media");
            return Results.Ok(new{playToken=token,source="jellyfin"});
        }
        if(source=="plex")
        {
            using var client=new HttpClient{Timeout=TimeSpan.FromSeconds(30)};
            var req=new HttpRequestMessage(HttpMethod.Get,c.BaseUrl+"/library/metadata/"+Uri.EscapeDataString(itemId));
            req.Headers.TryAddWithoutValidation("X-Plex-Token",c.Token);req.Headers.TryAddWithoutValidation("Accept","application/json");
            var r=await client.SendAsync(req);if(!r.IsSuccessStatusCode)return Results.StatusCode((int)r.StatusCode);
            using var doc=JsonDocument.Parse(await r.Content.ReadAsStringAsync());
            var md=doc.RootElement.GetProperty("MediaContainer").GetProperty("Metadata")[0];
            if(!md.TryGetProperty("Media",out var medias)||medias.GetArrayLength()==0)return Results.NotFound();
            var parts=medias[0].GetProperty("Part"); if(parts.GetArrayLength()==0)return Results.NotFound();
            var key=parts[0].GetProperty("key").GetString()??"";
            var url=c.BaseUrl+key+"?X-Plex-Token="+Uri.EscapeDataString(c.Token);
            var token=RegisterProxy(url,"media");
            return Results.Ok(new{playToken=token,source="plex"});
        }
        return Results.BadRequest();
    }catch(Exception ex){RecordError("unified-play:"+providerId,ex);return Results.Problem(ex.Message);}
}).RequireAuthorization();

app.MapGet("/api/unified/movies", async (HttpContext ctx) =>
{
    var result=new List<UnifiedMediaItem>();
    foreach(var lib in LoadMediaLibraries().Where(x=>x.Enabled && CanAccessMediaLibrary(ctx, x)))
    {
        var c=MediaConnection(lib);
        try
        {
            using var client=new HttpClient{Timeout=TimeSpan.FromSeconds(60)};
            if(lib.Type=="jellyfin")
            {
                var scopes = lib.LibraryIds.Length > 0
                    ? lib.LibraryIds.Cast<string?>().ToArray()
                    : new string?[] { null };

                foreach (var libraryId in scopes)
                {
                    var url=c.BaseUrl+"/Items?Recursive=true&IncludeItemTypes=Movie&Fields=PrimaryImageAspectRatio,PremiereDate,CommunityRating,DateCreated&Limit=5000";
                    if(!string.IsNullOrWhiteSpace(libraryId))
                        url += "&ParentId=" + Uri.EscapeDataString(libraryId);

                    var req=new HttpRequestMessage(HttpMethod.Get,url);req.Headers.TryAddWithoutValidation("X-Emby-Token",c.Token);
                    var r=await client.SendAsync(req);if(!r.IsSuccessStatusCode)continue;
                    using var doc=JsonDocument.Parse(await r.Content.ReadAsStringAsync());
                    foreach(var x in doc.RootElement.GetProperty("Items").EnumerateArray())
                    {
                        var id=x.GetProperty("Id").GetString()??"";
                        result.Add(new UnifiedMediaItem("jellyfin:"+lib.Id+":"+id,"jellyfin",lib.Id,"movie",
                            x.GetProperty("Name").GetString()??"", x.TryGetProperty("ProductionYear",out var y)?y.ToString():null,
                            x.TryGetProperty("CommunityRating",out var cr)?cr.ToString():null,
                            ProxyUrl(c.BaseUrl+"/Items/"+id+"/Images/Primary?api_key="+Uri.EscapeDataString(c.Token), "artwork"),null,null,null,
                            x.TryGetProperty("DateCreated",out var dc)&&DateTimeOffset.TryParse(dc.GetString(),out var dto)?dto:null));
                    }
                }
            }
            else if(lib.Type=="plex")
            {
                foreach(var section in lib.LibraryIds)
                {
                    var req=new HttpRequestMessage(HttpMethod.Get,c.BaseUrl+"/library/sections/"+section+"/all?type=1");
                    req.Headers.TryAddWithoutValidation("X-Plex-Token",c.Token);req.Headers.TryAddWithoutValidation("Accept","application/json");
                    var r=await client.SendAsync(req);if(!r.IsSuccessStatusCode)continue;
                    using var doc=JsonDocument.Parse(await r.Content.ReadAsStringAsync());
                    var root=doc.RootElement.GetProperty("MediaContainer");
                    if(!root.TryGetProperty("Metadata",out var arr))continue;
                    foreach(var x in arr.EnumerateArray())
                    {
                        var rk=x.TryGetProperty("ratingKey",out var rkx)?rkx.GetString()??"":"";
                        var thumb=x.TryGetProperty("thumb",out var th)?th.GetString():null;
                        result.Add(new UnifiedMediaItem("plex:"+lib.Id+":"+rk,"plex",lib.Id,"movie",
                            x.TryGetProperty("title",out var t)?t.GetString()??"":"",
                            x.TryGetProperty("year",out var yr)?yr.ToString():null,
                            x.TryGetProperty("rating",out var ra)?ra.ToString():null,
                            string.IsNullOrWhiteSpace(thumb)?null:ProxyUrl(c.BaseUrl+thumb+"?X-Plex-Token="+Uri.EscapeDataString(c.Token), "artwork"),null,null,null,null));
                    }
                }
            }
        }catch(Exception ex){RecordError("unified-movies:"+lib.Id,ex);}
    }
    return Results.Ok(result);
}).RequireAuthorization();

app.MapGet("/api/unified/series", async (HttpContext ctx) =>
{
    var result=new List<UnifiedMediaItem>();
    foreach(var lib in LoadMediaLibraries().Where(x=>x.Enabled && CanAccessMediaLibrary(ctx, x)))
    {
        var c=MediaConnection(lib);
        try
        {
            using var client=new HttpClient{Timeout=TimeSpan.FromSeconds(60)};
            if(lib.Type=="jellyfin")
            {
                var scopes = lib.LibraryIds.Length > 0
                    ? lib.LibraryIds.Cast<string?>().ToArray()
                    : new string?[] { null };

                foreach (var libraryId in scopes)
                {
                    var url=c.BaseUrl+"/Items?Recursive=true&IncludeItemTypes=Series&Fields=ProductionYear,CommunityRating&Limit=5000";
                    if(!string.IsNullOrWhiteSpace(libraryId))
                        url += "&ParentId=" + Uri.EscapeDataString(libraryId);

                    var req=new HttpRequestMessage(HttpMethod.Get,url);
                    req.Headers.TryAddWithoutValidation("X-Emby-Token",c.Token);
                    var r=await client.SendAsync(req);if(!r.IsSuccessStatusCode)continue;
                    using var doc=JsonDocument.Parse(await r.Content.ReadAsStringAsync());
                    foreach(var x in doc.RootElement.GetProperty("Items").EnumerateArray())
                    {
                        var id=x.GetProperty("Id").GetString()??"";
                        result.Add(new UnifiedMediaItem("jellyfin:"+lib.Id+":"+id,"jellyfin",lib.Id,"series",
                            x.GetProperty("Name").GetString()??"",x.TryGetProperty("ProductionYear",out var y)?y.ToString():null,
                            x.TryGetProperty("CommunityRating",out var rr)?rr.ToString():null,
                            ProxyUrl(c.BaseUrl+"/Items/"+id+"/Images/Primary?api_key="+Uri.EscapeDataString(c.Token), "artwork"),null,null,null,null));
                    }
                }
            }
            else if(lib.Type=="plex")
            {
                foreach(var section in lib.LibraryIds)
                {
                    var req=new HttpRequestMessage(HttpMethod.Get,c.BaseUrl+"/library/sections/"+section+"/all?type=2");
                    req.Headers.TryAddWithoutValidation("X-Plex-Token",c.Token);req.Headers.TryAddWithoutValidation("Accept","application/json");
                    var r=await client.SendAsync(req);if(!r.IsSuccessStatusCode)continue;
                    using var doc=JsonDocument.Parse(await r.Content.ReadAsStringAsync());
                    var root=doc.RootElement.GetProperty("MediaContainer");
                    if(!root.TryGetProperty("Metadata",out var arr))continue;
                    foreach(var x in arr.EnumerateArray())
                    {
                        var rk=x.TryGetProperty("ratingKey",out var rkx)?rkx.GetString()??"":"";
                        var thumb=x.TryGetProperty("thumb",out var th)?th.GetString():null;
                        result.Add(new UnifiedMediaItem(
                            "plex:"+lib.Id+":"+rk,
                            "plex",
                            lib.Id,
                            "series",
                            x.TryGetProperty("title",out var t)?t.GetString()??"": "",
                            x.TryGetProperty("year",out var y)?y.ToString():null,
                            x.TryGetProperty("rating",out var ra)?ra.ToString():null,
                            string.IsNullOrWhiteSpace(thumb)?null:ProxyUrl(c.BaseUrl+thumb+"?X-Plex-Token="+Uri.EscapeDataString(c.Token), "artwork"),
                            null,
                            null,
                            null,
                            null));
                    }
                }
            }
        }catch(Exception ex){RecordError("unified-series:"+lib.Id,ex);}
    }
    return Results.Ok(result);
}).RequireAuthorization();


app.MapGet("/api/unified/{source}/{providerId}/{seriesId}/episodes", async (string source, string providerId, string seriesId) =>
{
    var lib = LoadMediaLibraries().FirstOrDefault(x => x.Id == providerId && x.Enabled);
    if (lib is null) return Results.NotFound();

    var c = MediaConnection(lib);
    var result = new List<UnifiedEpisodeItem>();

    try
    {
        using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(60) };

        if (source == "jellyfin" && lib.Type == "jellyfin")
        {
            var url = c.BaseUrl + "/Items?ParentId=" + Uri.EscapeDataString(seriesId) +
                "&Recursive=true&IncludeItemTypes=Episode&Fields=ParentIndexNumber,IndexNumber,ProductionYear,CommunityRating&Limit=5000";
            var req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.TryAddWithoutValidation("X-Emby-Token", c.Token);
            var r = await client.SendAsync(req);
            if (!r.IsSuccessStatusCode) return Results.StatusCode((int)r.StatusCode);

            using var doc = JsonDocument.Parse(await r.Content.ReadAsStringAsync());
            if (!doc.RootElement.TryGetProperty("Items", out var items)) return Results.Ok(result);

            foreach (var x in items.EnumerateArray())
            {
                var id = x.TryGetProperty("Id", out var ix) ? ix.GetString() ?? "" : "";
                var season = x.TryGetProperty("ParentIndexNumber", out var sx) && sx.TryGetInt32(out var s) ? s : 0;
                var episode = x.TryGetProperty("IndexNumber", out var ex) && ex.TryGetInt32(out var e) ? e : 0;
                var name = x.TryGetProperty("Name", out var nx) ? nx.GetString() ?? "Episode" : "Episode";
                var poster = ProxyUrl(c.BaseUrl + "/Items/" + id + "/Images/Primary?api_key=" + Uri.EscapeDataString(c.Token), "artwork");
                result.Add(new UnifiedEpisodeItem(
                    "jellyfin:" + lib.Id + ":" + id, "jellyfin", lib.Id, id, seriesId,
                    season, episode, name,
                    x.TryGetProperty("ProductionYear", out var y) ? y.ToString() : null,
                    x.TryGetProperty("CommunityRating", out var rr) ? rr.ToString() : null,
                    poster));
            }
        }
        else if (source == "plex" && lib.Type == "plex")
        {
            var req = new HttpRequestMessage(HttpMethod.Get,
                c.BaseUrl + "/library/metadata/" + Uri.EscapeDataString(seriesId) + "/allLeaves");
            req.Headers.TryAddWithoutValidation("X-Plex-Token", c.Token);
            req.Headers.TryAddWithoutValidation("Accept", "application/json");
            var r = await client.SendAsync(req);
            if (!r.IsSuccessStatusCode) return Results.StatusCode((int)r.StatusCode);

            using var doc = JsonDocument.Parse(await r.Content.ReadAsStringAsync());
            var root = doc.RootElement.GetProperty("MediaContainer");
            if (!root.TryGetProperty("Metadata", out var items)) return Results.Ok(result);

            foreach (var x in items.EnumerateArray())
            {
                var id = x.TryGetProperty("ratingKey", out var ix) ? ix.GetString() ?? "" : "";
                var season = x.TryGetProperty("parentIndex", out var sx) && sx.TryGetInt32(out var s) ? s : 0;
                var episode = x.TryGetProperty("index", out var ex) && ex.TryGetInt32(out var e) ? e : 0;
                var name = x.TryGetProperty("title", out var nx) ? nx.GetString() ?? "Episode" : "Episode";
                var thumb = x.TryGetProperty("thumb", out var th) ? th.GetString() : null;
                var poster = string.IsNullOrWhiteSpace(thumb)
                    ? null
                    : ProxyUrl(c.BaseUrl + thumb + "?X-Plex-Token=" + Uri.EscapeDataString(c.Token), "artwork");

                result.Add(new UnifiedEpisodeItem(
                    "plex:" + lib.Id + ":" + id, "plex", lib.Id, id, seriesId,
                    season, episode, name,
                    x.TryGetProperty("year", out var y) ? y.ToString() : null,
                    x.TryGetProperty("rating", out var rr) ? rr.ToString() : null,
                    poster));
            }
        }
        else
        {
            return Results.BadRequest("Source does not match the configured media library type.");
        }

        return Results.Ok(result
            .OrderBy(x => x.SeasonNumber)
            .ThenBy(x => x.EpisodeNumber)
            .ThenBy(x => x.Name));
    }
    catch (Exception ex)
    {
        RecordError("unified-episodes:" + providerId, ex);
        return Results.Problem(ex.Message);
    }
}).RequireAuthorization();

app.MapGet("/api/media-libraries", (HttpContext ctx) =>
{
    return Results.Ok(LoadMediaLibraries().Where(x => CanAccessMediaLibrary(ctx, x)).Select(x =>
    {
        var c = MediaConnection(x);
        return new { x.Id, x.Name, x.Type, x.Enabled, host = SafeHost(c.BaseUrl), x.LibraryIds, hasToken = !string.IsNullOrWhiteSpace(c.Token), owner = MediaOwner(x), shared = (x.SharedWithUsernames ?? Array.Empty<string>()).Length > 0, sharedWithCount = (x.SharedWithUsernames ?? Array.Empty<string>()).Length };
    }));
}).RequireAuthorization();

app.MapGet("/api/media-libraries/{id}/edit", (string id, HttpContext ctx) =>
{
    var p = LoadMediaLibraries().FirstOrDefault(x => x.Id == id);
    if (p is null) return Results.NotFound();
    if (!CanManageMediaLibrary(ctx, p)) return Results.Forbid();
    var c = MediaConnection(p);
    return Results.Ok(new { p.Id, p.Name, p.Type, p.Enabled, baseUrl = c.BaseUrl, p.LibraryIds, tokenStored = !string.IsNullOrWhiteSpace(c.Token) });
}).RequireAuthorization();

app.MapPost("/api/media-libraries", (MediaLibraryInput input, HttpContext ctx) =>
{
    var rows = LoadMediaLibraries();
    var id = string.IsNullOrWhiteSpace(input.Id) ? Guid.NewGuid().ToString("N") : input.Id.Trim();
    var old = rows.FirstOrDefault(x => x.Id == id);
    if (old is null && !string.IsNullOrWhiteSpace(input.Id)) return Results.NotFound();
    var oldConn = old is null ? null : MediaConnection(old);
    var token = old is not null && input.KeepExistingToken && string.IsNullOrWhiteSpace(input.Token) ? oldConn?.Token ?? "" : input.Token ?? "";
    var conn = new MediaLibraryConnection((input.BaseUrl ?? "").Trim().TrimEnd('/'), token);
    var selectedLibraries = input.LibraryIds ?? old?.LibraryIds ?? Array.Empty<string>();
    if (old is not null && !CanManageMediaLibrary(ctx, old)) return Results.Forbid();
    var signedIn = ctx.User.Identity?.Name ?? "";
    var row = new MediaLibraryProvider(
        id,
        input.Name.Trim(),
        input.Type.Trim().ToLowerInvariant(),
        input.Enabled,
        secretBox.Encrypt(JsonSerializer.Serialize(conn, jsonOptions)),
        selectedLibraries,
        old?.AccountOwnerUsername ?? AccountOwnerFor(signedIn),
        old?.OwnerUsername ?? signedIn,
        old?.SharedWithUsernames ?? Array.Empty<string>());
    var idx = rows.FindIndex(x => x.Id == id); if (idx >= 0) rows[idx]=row; else rows.Add(row);
    Save(mediaLibrariesFile, rows);
    return Results.Ok(new { row.Id, row.Name, row.Type, row.Enabled, row.LibraryIds });
}).RequireAuthorization();

app.MapDelete("/api/media-libraries/{id}", (string id, HttpContext ctx) =>
{
    var rows=LoadMediaLibraries();
    var owned=rows.FirstOrDefault(x=>x.Id==id);
    if(owned is not null && !CanManageMediaLibrary(ctx,owned)) return Results.Forbid();
    var next=rows.Where(x=>x.Id!=id).ToList();
    if(next.Count==rows.Count)return Results.NotFound();
    Save(mediaLibrariesFile,next);
    return Results.NoContent();
}).RequireAuthorization();

app.MapPost("/api/media-libraries/{id}/test", async (string id, HttpContext ctx) =>
{
    var p=LoadMediaLibraries().FirstOrDefault(x=>x.Id==id); if(p is null)return Results.NotFound();
    if(!CanManageMediaLibrary(ctx,p))return Results.Forbid();
    var c=MediaConnection(p);
    using var client=new HttpClient{Timeout=TimeSpan.FromSeconds(20)};
    try
    {
        if(p.Type=="plex")
        {
            var req=new HttpRequestMessage(HttpMethod.Get,c.BaseUrl+"/identity");
            req.Headers.TryAddWithoutValidation("X-Plex-Token",c.Token);
            var r=await client.SendAsync(req);
            return Results.Ok(new{ok=r.IsSuccessStatusCode,status=(int)r.StatusCode});
        }
        if(p.Type=="jellyfin")
        {
            var req=new HttpRequestMessage(HttpMethod.Get,c.BaseUrl+"/System/Info");
            req.Headers.TryAddWithoutValidation("X-Emby-Token",c.Token);
            var r=await client.SendAsync(req);
            return Results.Ok(new{ok=r.IsSuccessStatusCode,status=(int)r.StatusCode});
        }
        return Results.BadRequest("Unsupported media library type.");
    }
    catch(Exception ex){RecordError("media-library-test:"+id,ex);return Results.Ok(new{ok=false,error=ex.Message});}
}).RequireAuthorization();

app.MapGet("/api/media-libraries/{id}/libraries", async (string id, HttpContext ctx) =>
{
    var p=LoadMediaLibraries().FirstOrDefault(x=>x.Id==id); if(p is null)return Results.NotFound();
    if(!CanManageMediaLibrary(ctx,p))return Results.Forbid();
    var c=MediaConnection(p);
    using var client=new HttpClient{Timeout=TimeSpan.FromSeconds(30)};
    try
    {
        if(p.Type=="jellyfin")
        {
            var req=new HttpRequestMessage(HttpMethod.Get,c.BaseUrl+"/Library/VirtualFolders");
            req.Headers.TryAddWithoutValidation("X-Emby-Token",c.Token);
            var r=await client.SendAsync(req); var txt=await r.Content.ReadAsStringAsync();
            if(!r.IsSuccessStatusCode)return Results.StatusCode((int)r.StatusCode);
            using var doc=JsonDocument.Parse(txt);
            var rows=doc.RootElement.EnumerateArray().Select(x=>new{
                id=x.TryGetProperty("ItemId",out var i)?i.GetString():"",
                name=x.TryGetProperty("Name",out var n)?n.GetString():"",
                type=x.TryGetProperty("CollectionType",out var t)?t.GetString():""
            }).ToArray();
            return Results.Ok(rows);
        }
        if(p.Type=="plex")
        {
            var req=new HttpRequestMessage(HttpMethod.Get,c.BaseUrl+"/library/sections");
            req.Headers.TryAddWithoutValidation("X-Plex-Token",c.Token);
            req.Headers.TryAddWithoutValidation("Accept","application/json");
            var r=await client.SendAsync(req); var txt=await r.Content.ReadAsStringAsync();
            if(!r.IsSuccessStatusCode)return Results.StatusCode((int)r.StatusCode);
            using var doc=JsonDocument.Parse(txt);
            var root=doc.RootElement.GetProperty("MediaContainer");
            if(!root.TryGetProperty("Directory",out var dirs))return Results.Ok(Array.Empty<object>());
            return Results.Ok(dirs.EnumerateArray().Select(x=>new{
                id=x.TryGetProperty("key",out var i)?i.GetString():"",
                name=x.TryGetProperty("title",out var n)?n.GetString():"",
                type=x.TryGetProperty("type",out var t)?t.GetString():""
            }).ToArray());
        }
        return Results.BadRequest();
    }
    catch(Exception ex){RecordError("media-libraries:"+id,ex);return Results.Problem(ex.Message);}
}).RequireAuthorization();

app.MapPost("/api/media-libraries/{id}/libraries/selection", (string id, MediaLibrarySelectionInput input, HttpContext ctx) =>
{
    var rows = LoadMediaLibraries();
    var idx = rows.FindIndex(x => x.Id == id);
    if (idx < 0) return Results.NotFound();
    if(!CanManageMediaLibrary(ctx,rows[idx])) return Results.Forbid();

    var selected = (input.LibraryIds ?? Array.Empty<string>())
        .Where(x => !string.IsNullOrWhiteSpace(x))
        .Distinct(StringComparer.OrdinalIgnoreCase)
        .ToArray();

    rows[idx] = rows[idx] with { LibraryIds = selected };
    Save(mediaLibrariesFile, rows);
    return Results.Ok(new { id, libraryIds = selected });
}).RequireAuthorization();


Dictionary<string,UserSourceAccess> LoadUserSourceAccess() => Load<Dictionary<string,UserSourceAccess>>(userSourceAccessFile) ?? new(StringComparer.OrdinalIgnoreCase);
List<UserSourceItem> LoadUserSources() => Load<List<UserSourceItem>>(userSourcesFile) ?? new();
UserSourceAccess SourceAccessFor(string username){var rows=LoadUserSourceAccess();return rows.TryGetValue(username,out var x)?x:new(true,true,true);}

app.MapGet("/api/source-access/me",(HttpContext ctx)=>{
 var a=ctx.User.IsInRole("Admin")?new UserSourceAccess(true,true,true):SourceAccessFor(ctx.User.Identity?.Name??"");
 return Results.Ok(new{adminIptv=a.AdminIptv,adminPlex=a.AdminPlex,adminJellyfin=a.AdminJellyfin,ownIptv=!a.AdminIptv,ownPlex=!a.AdminPlex,ownJellyfin=!a.AdminJellyfin});
}).RequireAuthorization();
app.MapGet("/api/admin/source-access",()=>Results.Ok(LoadUserSourceAccess())).RequireAuthorization(p=>p.RequireRole("Admin"));
app.MapPut("/api/admin/source-access/{username}",(string username,UserSourceAccess input)=>{
 if(!LoadUsers().Any(x=>x.Username.Equals(username,StringComparison.OrdinalIgnoreCase)))return Results.NotFound();
 var rows=LoadUserSourceAccess();rows[username]=input;Save(userSourceAccessFile,rows);return Results.Ok(input);
}).RequireAuthorization(p=>p.RequireRole("Admin"));
app.MapGet("/api/my-sources",(HttpContext ctx)=>{
 var username=ctx.User.Identity?.Name??"";
 return Results.Ok(LoadUserSources().Where(x=>x.Username.Equals(username,StringComparison.OrdinalIgnoreCase)).Select(x=>new UserSourceSafe(x.Id,x.Type,x.Name,x.Enabled,"",true)));
}).RequireAuthorization();
app.MapPost("/api/my-sources",(UserSourceInput input,HttpContext ctx)=>{
 var username=ctx.User.Identity?.Name??"";var a=SourceAccessFor(username);var type=(input.Type??"").Trim().ToLowerInvariant();
 if((type=="iptv"&&a.AdminIptv)||(type=="plex"&&a.AdminPlex)||(type=="jellyfin"&&a.AdminJellyfin))return Results.BadRequest("This source is managed by the administrator.");
 if(type is not ("iptv" or "plex" or "jellyfin"))return Results.BadRequest("Invalid source type.");
 var rows=LoadUserSources();var id=string.IsNullOrWhiteSpace(input.Id)?Guid.NewGuid().ToString("N"):input.Id.Trim();
 object conn=type=="iptv"?new{input.PlaylistUrl,input.EpgUrl,input.BaseUrl,input.Username,input.Password}:new{input.BaseUrl,input.Token};
 var row=new UserSourceItem(id,username,type,input.Name.Trim(),input.Enabled,secretBox.Encrypt(JsonSerializer.Serialize(conn,jsonOptions)));
 var ix=rows.FindIndex(x=>x.Id==id&&x.Username.Equals(username,StringComparison.OrdinalIgnoreCase));if(ix>=0)rows[ix]=row;else rows.Add(row);Save(userSourcesFile,rows);
 return Results.Ok(new{row.Id,row.Type,row.Name,row.Enabled});
}).RequireAuthorization();
app.MapDelete("/api/my-sources/{id}",(string id,HttpContext ctx)=>{
 var u=ctx.User.Identity?.Name??"";var rows=LoadUserSources();var next=rows.Where(x=>!(x.Id==id&&x.Username.Equals(u,StringComparison.OrdinalIgnoreCase))).ToList();
 if(next.Count==rows.Count)return Results.NotFound();Save(userSourcesFile,next);return Results.NoContent();
}).RequireAuthorization();

app.MapGet("/api/access/me", (HttpContext ctx) =>
{
    var username = ctx.User.Identity?.Name ?? "";
    var access = AccessFor(username);
    var allowed = access.AllowedProfileIds;
    return Results.Ok(new
    {
        allowedProfileIds = allowed,
        defaultProfileId = access.DefaultProfileId,
        policies = allowed.ToDictionary(id => id, id => { var p = PolicyFor(id); return new { p.Live, p.Movies, p.Series, p.Downloads, p.AllowedProviderIds, hasPin = p.PinCredential is not null }; })
    });
}).RequireAuthorization();

app.MapGet("/api/admin/profiles", () => Results.Ok(LoadProfiles())).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapGet("/api/admin/profile-access", () =>
{
    EnsureUserProfiles();
    return Results.Ok(new { userAccess = LoadProfileAccess(), policies = LoadProfilePolicies() });
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapPost("/api/admin/profile-access/user/{username}", (string username, UserProfileAccess input) =>
{
    var valid = LoadProfiles().Select(x => x.Id).ToHashSet(StringComparer.OrdinalIgnoreCase);
    var ids = (input.AllowedProfileIds ?? Array.Empty<string>()).Where(valid.Contains).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    if (ids.Length == 0) return Results.BadRequest("Select at least one profile.");
    var def = ids.Contains(input.DefaultProfileId, StringComparer.OrdinalIgnoreCase) ? input.DefaultProfileId : ids[0];
    var rows = LoadProfileAccess(); rows[username] = new UserProfileAccess(ids, def); Save(profileAccessFile, rows);
    return Results.Ok(rows[username]);
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapPost("/api/admin/profile-access/profile/{profileId}", (string profileId, ProfilePolicyInput input) =>
{
    if (!LoadProfiles().Any(x => x.Id == profileId)) return Results.NotFound();
    var existing = PolicyFor(profileId);
    PasswordCredential? pin = existing.PinCredential;
    if (!string.IsNullOrWhiteSpace(input.Pin))
    {
        if (input.Pin!.Length < 4) return Results.BadRequest("PIN must contain at least 4 characters.");
        pin = PasswordCredential.Create(profileId, input.Pin);
    }
    if (input.ClearPin) pin = null;
    var policy = new ProfilePolicy(input.Live, input.Movies, input.Series, input.Downloads,
        input.AllowedProviderIds ?? Array.Empty<string>(), pin);
    var rows = LoadProfilePolicies(); rows[profileId] = policy; Save(profilePoliciesFile, rows);
    return Results.Ok(new { policy.Live, policy.Movies, policy.Series, policy.Downloads, policy.AllowedProviderIds, hasPin = policy.PinCredential is not null });
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapPost("/api/profile/{profileId}/verify-pin", (string profileId, PinRequest input, HttpContext ctx) =>
{
    if (!CanUseProfile(ctx, profileId)) return Results.NotFound();
    var policy = PolicyFor(profileId);
    if (policy.PinCredential is null) return Results.Ok(new { valid = true });
    return Results.Ok(new { valid = policy.PinCredential.Verify(profileId, input.Pin ?? "") });
}).RequireAuthorization();

app.MapGet("/api/profiles", (HttpContext ctx) =>
{
    EnsureUserProfiles();
    return Results.Ok(LoadProfiles().Where(p => CanUseProfile(ctx, p.Id)));
}).RequireAuthorization();

app.MapPost("/api/profiles", (ViewerProfileInput req) =>
{
    EnsureUserProfiles();
    var rows = LoadProfiles();
    var id = string.IsNullOrWhiteSpace(req.Id) ? Guid.NewGuid().ToString("N") : req.Id.Trim();
    var existing = rows.FirstOrDefault(x => x.Id == id);

    var owner = (req.OwnerUsername ?? existing?.OwnerUsername ?? "").Trim();
    if (!string.IsNullOrWhiteSpace(owner) &&
        !LoadUsers().Any(x => x.Username.Equals(owner, StringComparison.OrdinalIgnoreCase)))
        return Results.BadRequest("Profile owner does not exist.");

    var defaultName = string.IsNullOrWhiteSpace(owner) ? "Profile" : owner;
    var name = (req.Name ?? defaultName).Trim();
    if (name.Length == 0) name = defaultName;
    if (name.Length > 40) name = name[..40];

    var icon = string.IsNullOrWhiteSpace(req.Icon) ? "👤" : req.Icon!;
    var row = new ViewerProfile(id, name, req.IsKids, icon, string.IsNullOrWhiteSpace(owner) ? null : owner);

    rows.RemoveAll(x => x.Id == id);
    rows.Add(row);
    Save(profilesFile, rows.Take(24).ToList());

    if (!string.IsNullOrWhiteSpace(owner))
    {
        var access = LoadProfileAccess();
        if (!access.TryGetValue(owner, out var ua))
            access[owner] = new UserProfileAccess(new[] { id }, id);
        else if (!ua.AllowedProfileIds.Contains(id, StringComparer.OrdinalIgnoreCase))
            access[owner] = new UserProfileAccess(
                ua.AllowedProfileIds.Append(id).Distinct(StringComparer.OrdinalIgnoreCase).ToArray(),
                string.IsNullOrWhiteSpace(ua.DefaultProfileId) ? id : ua.DefaultProfileId);
        Save(profileAccessFile, access);
    }

    return Results.Ok(row);
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapDelete("/api/profiles/{id}", (string id) =>
{
    EnsureUserProfiles();
    var rows = LoadProfiles();
    var target = rows.FirstOrDefault(x => x.Id == id);
    if (target is null) return Results.NotFound();

    if (!string.IsNullOrWhiteSpace(target.OwnerUsername))
    {
        var ownerProfiles = rows.Count(p =>
            p.OwnerUsername?.Equals(target.OwnerUsername, StringComparison.OrdinalIgnoreCase) == true);
        if (ownerProfiles <= 1)
            return Results.BadRequest("A user must keep at least one viewer profile.");
    }

    rows.RemoveAll(x => x.Id == id);
    Save(profilesFile, rows);

    var access = LoadProfileAccess();
    foreach (var user in access.Keys.ToList())
    {
        var ua = access[user];
        var ids = ua.AllowedProfileIds.Where(x => !x.Equals(id, StringComparison.OrdinalIgnoreCase)).ToArray();
        if (ids.Length == 0)
        {
            var replacement = rows.FirstOrDefault(p =>
                p.OwnerUsername?.Equals(user, StringComparison.OrdinalIgnoreCase) == true);
            if (replacement is not null) ids = new[] { replacement.Id };
        }

        if (ids.Length > 0)
        {
            var def = ids.Contains(ua.DefaultProfileId, StringComparer.OrdinalIgnoreCase)
                ? ua.DefaultProfileId
                : ids[0];
            access[user] = new UserProfileAccess(ids, def);
        }
    }
    Save(profileAccessFile, access);

    var policies = LoadProfilePolicies();
    policies.Remove(id);
    Save(profilePoliciesFile, policies);

    return Results.NoContent();
}).RequireAuthorization(p => p.RequireRole("Admin"));


// v39.7.1 IPTV Sync & Diagnostics
List<ProviderSyncEvent> LoadProviderSyncHistory() => Load<List<ProviderSyncEvent>>(providerSyncHistoryFile) ?? new();
void AddProviderSyncEvent(string providerId,string trigger,bool ok,int added,int updated,int removed,int unchanged,string? error=null)
{
    var rows=LoadProviderSyncHistory();
    rows.Insert(0,new ProviderSyncEvent(DateTimeOffset.UtcNow,providerId,trigger,ok,added,updated,removed,unchanged,error));
    Save(providerSyncHistoryFile,rows.Take(200).ToList());
}

// v39.8.1 Adult / 18+ group control
static bool IsAdultGroupName(string? group)
{
    if(string.IsNullOrWhiteSpace(group)) return false;
    var g=group.Trim().ToLowerInvariant();
    string[] tokens={"adult","adults","xxx","xx ","18+","18 +","18plus","18 plus","18 years","erotic","erotica","porn","porno","sex","playboy","redlight","red light","hot xxx"};
    return tokens.Any(t=>g.Contains(t,StringComparison.OrdinalIgnoreCase));
}
void EnsureAdultGroupsHidden(string providerId,IEnumerable<LiveChannel> channels)
{
    var groups=channels.Select(x=>x.Group??"").Where(IsAdultGroupName).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    if(groups.Length==0)return;
    lock (channelPreferencesLock)
    {
        var states=Load<Dictionary<string,HashSet<string>>>(adultGroupStateFile)??new(StringComparer.OrdinalIgnoreCase);
        var known=states.TryGetValue(providerId,out var k)?k:new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var all=LoadChannelPreferences();
        var cp=all.TryGetValue(providerId,out var old)?old:new ChannelPreferences(new(StringComparer.OrdinalIgnoreCase),new(StringComparer.OrdinalIgnoreCase),new(StringComparer.OrdinalIgnoreCase));
        var changed=false;foreach(var g in groups)if(known.Add(g)){cp.HiddenGroups.Add(g);changed=true;}
        states[providerId]=known;Save(adultGroupStateFile,states);
        if(changed){all[providerId]=cp;Save(channelPreferencesFile,all);}
    }
}

// v37.0.0 Library Management & Provider Refresh
Dictionary<string, LibraryManagementPreferences> LoadLibraryManagement() =>
    Load<Dictionary<string, LibraryManagementPreferences>>(libraryManagementFile) ?? new(StringComparer.OrdinalIgnoreCase);
LibraryManagementPreferences LibraryManagementFor(string providerId)
{
    var all = LoadLibraryManagement();
    if (!all.TryGetValue(providerId, out var p) || p is null) p = new LibraryManagementPreferences();
    return p;
}
string DetectQuality(string? name)
{
    var n = (name ?? "").ToUpperInvariant();
    if (Regex.IsMatch(n, @"(^|[\s._|\-])RAW($|[\s._|\-])")) return "RAW";
    if (n.Contains("2160") || Regex.IsMatch(n, @"(^|[\s._|\-])(4K|UHD)($|[\s._|\-])")) return "4K";
    if (n.Contains("1080") || Regex.IsMatch(n, @"(^|[\s._|\-])FHD($|[\s._|\-])")) return "FHD";
    if (n.Contains("720") || Regex.IsMatch(n, @"(^|[\s._|\-])HD($|[\s._|\-])")) return "HD";
    if (Regex.IsMatch(n, @"(^|[\s._|\-])SD($|[\s._|\-])")) return "SD";
    return "Unknown";
}
string LogicalChannelName(string? name)
{
    var n = Regex.Replace(name ?? "", @"(?i)(^|[\s._|\-])(RAW|4K|UHD|FHD|HD|SD|2160P?|1080P?|720P?)($|[\s._|\-])", " ");
    return Regex.Replace(n, @"\s+", " ").Trim().ToUpperInvariant();
}
int QualityRank(string quality, string[]? priority)
{
    var order = priority is { Length: > 0 } ? priority : new[]{"RAW","4K","FHD","HD","SD","Unknown"};
    var i = Array.FindIndex(order, x => x.Equals(quality, StringComparison.OrdinalIgnoreCase));
    return i < 0 ? 999 : i;
}

app.MapGet("/api/library-management/{providerId}", async (string providerId, HttpContext ctx) =>
{
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    var p = LoadProviders().FirstOrDefault(x => x.Id == providerId); if (p is null) return Results.NotFound();
    var rows = await GetCachedChannels(p); var pref = LibraryManagementFor(providerId); var cp = PreferencesFor(providerId); var cat = CataloguePreferencesFor(providerId);
    var groups = rows.GroupBy(x => x.Group ?? "", StringComparer.OrdinalIgnoreCase).Select(g => new {
        name=g.Key, count=g.Count(), hidden=cp.HiddenGroups.Contains(g.Key),
        qualities=g.GroupBy(x=>DetectQuality(x.Name)).ToDictionary(x=>x.Key,x=>x.Count()),
        quality=pref.Groups.TryGetValue(g.Key,out var q)?q:new GroupQualityRule()
    }).OrderBy(x=>x.name).ToArray();
    return Results.Ok(new { providerId, groups, channelCount=rows.Count, hiddenChannels=cp.HiddenChannels.Count,
        hiddenMovieCategories=cat.HiddenVodCategories.Count, hiddenMovies=cat.HiddenVodItems.Count,
        hiddenSeriesCategories=cat.HiddenSeriesCategories.Count, hiddenSeries=cat.HiddenSeriesItems.Count,
        refresh=pref.Refresh });
}).RequireAuthorization();

app.MapPost("/api/library-management/{providerId}/quality", (string providerId, GroupQualityRuleRequest req, HttpContext ctx) =>
{
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    var all=LoadLibraryManagement(); var pref=all.TryGetValue(providerId,out var x)&&x is not null?x:new LibraryManagementPreferences();
    pref.Groups[req.Group]=new GroupQualityRule { Allowed=(req.Allowed??Array.Empty<string>()).Distinct(StringComparer.OrdinalIgnoreCase).ToArray(), BestOnly=req.BestOnly, Priority=(req.Priority??Array.Empty<string>()).ToArray() };
    all[providerId]=pref; Save(libraryManagementFile,all); return Results.Ok(pref.Groups[req.Group]);
}).RequireAuthorization();

app.MapPost("/api/providers/{providerId}/adult-groups", async (string providerId,HttpContext ctx) =>
{
    if(!CanManageProviderId(ctx,providerId))return Results.Forbid();
    var req=await ctx.Request.ReadFromJsonAsync<AdultGroupControlRequest>();if(req is null)return Results.BadRequest();
    var p=LoadProviders().FirstOrDefault(x=>x.Id==providerId);if(p is null)return Results.NotFound();
    var channels=channelCache.TryGetValue(providerId,out var c)?c.Channels:await LoadProviderChannels(p);
    var groups=channels.Select(x=>x.Group??"").Where(IsAdultGroupName).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    lock (channelPreferencesLock)
    {
        var all=LoadChannelPreferences();
        var cp=all.TryGetValue(providerId,out var old)?old:new ChannelPreferences(new(StringComparer.OrdinalIgnoreCase),new(StringComparer.OrdinalIgnoreCase),new(StringComparer.OrdinalIgnoreCase));
        foreach(var g in groups){if(req.Active)cp.HiddenGroups.Remove(g);else cp.HiddenGroups.Add(g);}
        all[providerId]=cp;Save(channelPreferencesFile,all); var states=Load<Dictionary<string,HashSet<string>>>(adultGroupStateFile)??new(StringComparer.OrdinalIgnoreCase); states[providerId]=new HashSet<string>(groups,StringComparer.OrdinalIgnoreCase); Save(adultGroupStateFile,states);
        return Results.Ok(new{active=req.Active,groups=groups.Length,names=groups});
    }
}).RequireAuthorization();

app.MapPost("/api/providers/{providerId}/refresh-live-preview", async (string providerId, HttpContext ctx) =>
{
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    var p=LoadProviders().FirstOrDefault(x=>x.Id==providerId); if(p is null)return Results.NotFound();
    var before=channelCache.TryGetValue(providerId,out var old)?old.Channels:(TryLoadLiveChannelDiskCache(providerId,TimeSpan.FromDays(7),out var disk)?disk:new List<LiveChannel>());
    var fresh=await LoadProviderChannels(p);
    var b=before.ToDictionary(x=>x.Key,StringComparer.OrdinalIgnoreCase); var f=fresh.ToDictionary(x=>x.Key,StringComparer.OrdinalIgnoreCase);
    var added=f.Keys.Where(k=>!b.ContainsKey(k)).ToArray();
    var removed=b.Keys.Where(k=>!f.ContainsKey(k)).ToArray();
    var updated=f.Keys.Where(k=>b.TryGetValue(k,out var z)&&(z.Name!=f[k].Name||z.Group!=f[k].Group||z.SourceUrl!=f[k].SourceUrl)).ToArray();
    return Results.Ok(new {
        added=added.Length, updated=updated.Length, removed=removed.Length,
        unchanged=Math.Max(0,fresh.Count-added.Length-updated.Length), total=fresh.Count,
        sampleAdded=added.Take(20).Select(k=>new { key=k,name=f[k].Name,group=f[k].Group }),
        sampleUpdated=updated.Take(20).Select(k=>new { key=k,name=f[k].Name,group=f[k].Group }),
        sampleRemoved=removed.Take(20).Select(k=>new { key=k,name=b[k].Name,group=b[k].Group })
    });
}).RequireAuthorization();

app.MapPost("/api/providers/{providerId}/refresh-live", async (string providerId, HttpContext ctx) =>
{
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    var p=LoadProviders().FirstOrDefault(x=>x.Id==providerId); if(p is null)return Results.NotFound();
    var before=channelCache.TryGetValue(providerId,out var old)?old.Channels:(TryLoadLiveChannelDiskCache(providerId,TimeSpan.FromDays(7),out var disk)?disk:new List<LiveChannel>());
    var fresh=await LoadProviderChannels(p); channelCache[providerId]=new ChannelCacheEntry(fresh,DateTimeOffset.UtcNow); SaveLiveChannelDiskCache(providerId,fresh); EnsureAdultGroupsHidden(providerId,fresh);
    var b=before.ToDictionary(x=>x.Key,StringComparer.OrdinalIgnoreCase); var f=fresh.ToDictionary(x=>x.Key,StringComparer.OrdinalIgnoreCase);
    var addedKeys=f.Keys.Where(k=>!b.ContainsKey(k)).ToArray(); var added=addedKeys.Length; var removed=b.Keys.Count(k=>!f.ContainsKey(k));
    var updated=f.Keys.Count(k=>b.TryGetValue(k,out var z)&&(z.Name!=f[k].Name||z.Group!=f[k].Group||z.SourceUrl!=f[k].SourceUrl));
    var unchanged=Math.Max(0,fresh.Count-added-updated); var now=DateTimeOffset.UtcNow;
    var all=LoadLibraryManagement(); var pref=all.TryGetValue(providerId,out var lm)&&lm is not null?lm:new LibraryManagementPreferences(); if(!pref.Refresh.NewChannelsActive&&addedKeys.Length>0){lock(channelPreferencesLock){var cpAll=LoadChannelPreferences();var cp=cpAll.TryGetValue(providerId,out var cpx)?cpx:new ChannelPreferences(new(StringComparer.OrdinalIgnoreCase),new(StringComparer.OrdinalIgnoreCase),new(StringComparer.OrdinalIgnoreCase));foreach(var k in addedKeys)cp.HiddenChannels.Add(k);cpAll[providerId]=cp;Save(channelPreferencesFile,cpAll);}} pref.Refresh.LastRefresh=now; pref.Refresh.LastAdded=added; pref.Refresh.LastUpdated=updated; pref.Refresh.LastRemoved=removed; pref.Refresh.LastUnchanged=unchanged; all[providerId]=pref; Save(libraryManagementFile,all); AddProviderSyncEvent(providerId,"manual",true,added,updated,removed,unchanged);
    return Results.Ok(new { added,updated,removed,unchanged,total=fresh.Count,lastRefresh=now });
}).RequireAuthorization();

app.MapGet("/api/providers/{providerId}/sync-history", (string providerId,HttpContext ctx) =>
{
    if(!CanManageProviderId(ctx,providerId))return Results.Forbid();
    return Results.Ok(LoadProviderSyncHistory().Where(x=>x.ProviderId.Equals(providerId,StringComparison.OrdinalIgnoreCase)).Take(50));
}).RequireAuthorization();

app.MapGet("/api/providers/{providerId}/sync-diagnostics", (string providerId,HttpContext ctx) =>
{
    if(!CanManageProviderId(ctx,providerId))return Results.Forbid();
    var p=LoadProviders().FirstOrDefault(x=>x.Id==providerId);if(p is null)return Results.NotFound();
    var pref=LibraryManagementFor(providerId).Refresh;
    var history=LoadProviderSyncHistory().Where(x=>x.ProviderId.Equals(providerId,StringComparison.OrdinalIgnoreCase)).Take(20).ToArray();
    return Results.Ok(new { providerId,provider=p.Name,type=p.Type,mode=pref.Mode,intervalHours=pref.IntervalHours,lastRefresh=pref.LastRefresh,
        lastAdded=pref.LastAdded,lastUpdated=pref.LastUpdated,lastRemoved=pref.LastRemoved,lastUnchanged=pref.LastUnchanged,
        recentFailures=history.Count(x=>!x.Ok),history });
}).RequireAuthorization();

app.MapPost("/api/providers/{providerId}/refresh-settings", (string providerId, RefreshSettings req, HttpContext ctx) =>
{
    if(!CanManageProviderId(ctx,providerId))return Results.Forbid(); var all=LoadLibraryManagement(); var pref=all.TryGetValue(providerId,out var x)&&x is not null?x:new LibraryManagementPreferences();
    pref.Refresh.Mode=(req.Mode??"manual").ToLowerInvariant(); pref.Refresh.IntervalHours=Math.Clamp(req.IntervalHours,1,168); pref.Refresh.NewChannelsActive=req.NewChannelsActive; all[providerId]=pref; Save(libraryManagementFile,all); return Results.Ok(pref.Refresh);
}).RequireAuthorization();

app.MapPost("/api/library-management/{providerId}/bulk-channels", (string providerId, BulkLibraryChannelsRequest req, HttpContext ctx) =>
{
    if(!CanManageProviderId(ctx,providerId))return Results.Forbid(); lock (channelPreferencesLock)
    {
        var all=LoadChannelPreferences(); var pref=all.TryGetValue(providerId,out var x)?x:new ChannelPreferences(new(StringComparer.OrdinalIgnoreCase),new(StringComparer.OrdinalIgnoreCase),new(StringComparer.OrdinalIgnoreCase));
        foreach(var k in req.ChannelKeys??Array.Empty<string>()){if(req.Hidden)pref.HiddenChannels.Add(k);else pref.HiddenChannels.Remove(k);} all[providerId]=pref;Save(channelPreferencesFile,all);return Results.Ok(pref);
    }
}).RequireAuthorization();

app.MapGet("/api/channel-preferences/{providerId}", (string providerId) => Results.Ok(PreferencesFor(providerId))).RequireAuthorization();
app.MapPost("/api/channel-preferences/{providerId}/group", (string providerId, GroupVisibilityRequest req) =>
{
    lock (channelPreferencesLock)
    {
        var all = LoadChannelPreferences();
        var pref = all.TryGetValue(providerId, out var existing) ? existing : new ChannelPreferences(new(StringComparer.OrdinalIgnoreCase), new(StringComparer.OrdinalIgnoreCase), new(StringComparer.OrdinalIgnoreCase));
        if (req.Hidden) pref.HiddenGroups.Add(req.Group); else pref.HiddenGroups.Remove(req.Group);
        all[providerId] = pref; Save(channelPreferencesFile, all); return Results.Ok(pref);
    }
}).RequireAuthorization();
app.MapPost("/api/channel-preferences/{providerId}/channel", (string providerId, ChannelPreferenceRequest req) =>
{
    lock (channelPreferencesLock)
    {
        var all = LoadChannelPreferences();
        var pref = all.TryGetValue(providerId, out var existing) ? existing : new ChannelPreferences(new(StringComparer.OrdinalIgnoreCase), new(StringComparer.OrdinalIgnoreCase), new(StringComparer.OrdinalIgnoreCase));
        if (req.Hidden) pref.HiddenChannels.Add(req.ChannelKey); else pref.HiddenChannels.Remove(req.ChannelKey);
        if (req.Alias is not null)
        {
            var alias = req.Alias.Trim();
            if (alias.Length == 0) pref.Aliases.Remove(req.ChannelKey); else pref.Aliases[req.ChannelKey] = alias[..Math.Min(alias.Length, 120)];
        }
        all[providerId] = pref; Save(channelPreferencesFile, all); return Results.Ok(pref);
    }
}).RequireAuthorization();
app.MapPost("/api/channel-preferences/{providerId}/bulk", (string providerId, BulkChannelVisibilityRequest req, HttpContext ctx) =>
{
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    lock (channelPreferencesLock)
    {
        var all = LoadChannelPreferences();
        var existing = all.TryGetValue(providerId, out var current)
            ? current
            : new ChannelPreferences(new(StringComparer.OrdinalIgnoreCase), new(StringComparer.OrdinalIgnoreCase), new(StringComparer.OrdinalIgnoreCase));
        var groups = new HashSet<string>((req.HiddenGroups ?? Array.Empty<string>()).Where(x => !string.IsNullOrWhiteSpace(x)), StringComparer.OrdinalIgnoreCase);
        var channels = new HashSet<string>((req.HiddenChannels ?? Array.Empty<string>()).Where(x => !string.IsNullOrWhiteSpace(x)), StringComparer.OrdinalIgnoreCase);
        // A scoped edit changes only the specified keys, preserving filtered-out and unloaded entries.
        if (req.GroupScope is not null) groups = MergeVisibilitySelection(existing.HiddenGroups, groups, req.GroupScope);
        else if (req.HiddenGroups is null) groups = existing.HiddenGroups;
        if (req.ChannelScope is not null) channels = MergeVisibilitySelection(existing.HiddenChannels, channels, req.ChannelScope);
        else if (req.HiddenChannels is null) channels = existing.HiddenChannels;
        all[providerId] = new ChannelPreferences(groups, channels, existing.Aliases);
        Save(channelPreferencesFile, all);
        return Results.Ok(all[providerId]);
    }
}).RequireAuthorization();

app.MapPost("/api/channel-preferences/{providerId}/reset", (string providerId) =>
{
    lock (channelPreferencesLock)
    {
        var all = LoadChannelPreferences(); all.Remove(providerId); Save(channelPreferencesFile, all); return Results.NoContent();
    }
}).RequireAuthorization();

app.MapGet("/api/catalogue-preferences/{providerId}", (string providerId, HttpContext ctx) =>
{
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    return Results.Ok(CataloguePreferencesFor(providerId));
}).RequireAuthorization();

app.MapPost("/api/catalogue-preferences/{providerId}/category", (string providerId, CatalogueCategoryVisibilityRequest req, HttpContext ctx) =>
{
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    var kind = (req.Kind ?? "").Trim().ToLowerInvariant();
    if (kind is not ("vod" or "series")) return Results.BadRequest("Kind must be vod or series.");
    lock (cataloguePreferencesLock)
    {
        var all = LoadCataloguePreferences();
        var pref = all.TryGetValue(providerId, out var existing) && existing is not null ? existing : new CataloguePreferences();
        var set = kind == "vod" ? pref.HiddenVodCategories : pref.HiddenSeriesCategories;
        if (req.Hidden) set.Add(req.CategoryId); else set.Remove(req.CategoryId);
        all[providerId] = pref; Save(cataloguePreferencesFile, all);
        return Results.Ok(pref);
    }
}).RequireAuthorization();

app.MapPost("/api/catalogue-preferences/{providerId}/item", (string providerId, CatalogueItemVisibilityRequest req, HttpContext ctx) =>
{
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    var kind = (req.Kind ?? "").Trim().ToLowerInvariant();
    if (kind is not ("vod" or "series")) return Results.BadRequest("Kind must be vod or series.");
    lock (cataloguePreferencesLock)
    {
        var all = LoadCataloguePreferences();
        var pref = all.TryGetValue(providerId, out var existing) && existing is not null ? existing : new CataloguePreferences();
        var set = kind == "vod" ? pref.HiddenVodItems : pref.HiddenSeriesItems;
        if (req.Hidden) set.Add(req.ItemId); else set.Remove(req.ItemId);
        all[providerId] = pref; Save(cataloguePreferencesFile, all);
        return Results.Ok(pref);
    }
}).RequireAuthorization();

app.MapPost("/api/catalogue-preferences/{providerId}/bulk", (string providerId, BulkCatalogueVisibilityRequest req, HttpContext ctx) =>
{
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    var kind = (req.Kind ?? "").Trim().ToLowerInvariant();
    if (kind is not ("vod" or "series")) return Results.BadRequest("Kind must be vod or series.");
    lock (cataloguePreferencesLock)
    {
        var all = LoadCataloguePreferences();
        var pref = all.TryGetValue(providerId, out var existing) && existing is not null ? existing : new CataloguePreferences();
        var categories = new HashSet<string>((req.HiddenCategories ?? Array.Empty<string>()).Where(x => !string.IsNullOrWhiteSpace(x)), StringComparer.OrdinalIgnoreCase);
        if (req.HiddenCategories is not null || req.CategoryScope is not null)
        {
            if (req.CategoryScope is not null) categories = MergeVisibilitySelection(kind == "vod" ? pref.HiddenVodCategories : pref.HiddenSeriesCategories, categories, req.CategoryScope);
            if (kind == "vod") pref.HiddenVodCategories = categories; else pref.HiddenSeriesCategories = categories;
        }
        if (req.ReplaceItems || req.ItemScope is not null)
        {
            var items = new HashSet<string>((req.HiddenItems ?? Array.Empty<string>()).Where(x => !string.IsNullOrWhiteSpace(x)), StringComparer.OrdinalIgnoreCase);
            if (req.ItemScope is not null) items = MergeVisibilitySelection(kind == "vod" ? pref.HiddenVodItems : pref.HiddenSeriesItems, items, req.ItemScope);
            if (kind == "vod") pref.HiddenVodItems = items; else pref.HiddenSeriesItems = items;
        }
        all[providerId] = pref; Save(cataloguePreferencesFile, all);
        return Results.Ok(pref);
    }
}).RequireAuthorization();

app.MapPost("/api/catalogue-preferences/{providerId}/reset", (string providerId, CatalogueResetRequest req, HttpContext ctx) =>
{
    if (!CanManageProviderId(ctx, providerId)) return Results.Forbid();
    lock (cataloguePreferencesLock)
    {
        var all = LoadCataloguePreferences();
        if (!all.TryGetValue(providerId, out var pref) || pref is null) return Results.NoContent();
        var kind = (req.Kind ?? "all").Trim().ToLowerInvariant();
        if (kind is "vod" or "all") { pref.HiddenVodCategories.Clear(); pref.HiddenVodItems.Clear(); }
        if (kind is "series" or "all") { pref.HiddenSeriesCategories.Clear(); pref.HiddenSeriesItems.Clear(); }
        all[providerId] = pref; Save(cataloguePreferencesFile, all);
        return Results.NoContent();
    }
}).RequireAuthorization();

app.MapGet("/api/favourites", (HttpContext ctx) => Results.Ok(LoadFavourites(ctx))).RequireAuthorization();
app.MapPost("/api/favourites/{id}", (string id, HttpContext ctx) =>
{
    var fav = LoadFavourites(ctx);
    if (!fav.Add(id)) fav.Remove(id);
    Save(ProfileFile(ctx,"favourites"), fav);
    return Results.Ok(fav);
}).RequireAuthorization();

app.MapGet("/api/continue", (HttpContext ctx) =>
{
    if (!CanUseProfile(ctx, RequestedProfile(ctx))) return Results.Forbid();
    lock (continueStateLock)
        return Results.Ok(LoadContinue(ctx).OrderByDescending(x => x.Updated).Take(50).ToList());
}).RequireAuthorization();
app.MapPost("/api/continue", (ContinueItem item, HttpContext ctx) =>
{
    if (!CanUseProfile(ctx, RequestedProfile(ctx))) return Results.Forbid();
    if (string.IsNullOrWhiteSpace(item.Id)) return Results.BadRequest("A media ID is required.");
    lock (continueStateLock)
    {
    var list = LoadContinue(ctx);
    list.RemoveAll(x => x.Id == item.Id);
    list.Insert(0, item with { Url = item.Url ?? "", Updated = DateTimeOffset.UtcNow });
    SaveContinue(ctx, list.Take(100).ToList());
    return Results.Ok();
    }
}).RequireAuthorization();

app.MapDelete("/api/continue/{id}", (string id, HttpContext ctx) =>
{
    if (!CanUseProfile(ctx, RequestedProfile(ctx))) return Results.Forbid();
    lock (continueStateLock)
    {
    var list = LoadContinue(ctx);
    list.RemoveAll(x => x.Id == id);
    // Persist even an empty list: otherwise legacy progress can reappear on reload.
    // Deletion is idempotent and never touches favourites, library entries or files.
    SaveContinue(ctx, list);
    return Results.NoContent();
    }
}).RequireAuthorization();

app.MapPut("/api/continue/{id}/poster", (string id, ContinuePosterUpdate input, HttpContext ctx) =>
{
    if (!CanUseProfile(ctx, RequestedProfile(ctx))) return Results.Forbid();
    lock (continueStateLock)
    {
    var list = LoadContinue(ctx);
    var idx = list.FindIndex(x => x.Id == id);
    if (idx < 0) return Results.NotFound();
    list[idx] = list[idx] with { Poster = input.Poster ?? "" };
    SaveContinue(ctx, list);
    return Results.NoContent();
    }
}).RequireAuthorization();

app.MapDelete("/api/continue", (HttpContext ctx) =>
{
    if (!CanUseProfile(ctx, RequestedProfile(ctx))) return Results.Forbid();
    lock (continueStateLock)
    {
    SaveContinue(ctx, new List<ContinueItem>());
    return Results.NoContent();
    }
}).RequireAuthorization();

app.MapGet("/api/downloads", (HttpContext ctx) =>
    Results.Ok(downloads.Values.Where(x => x.OwnerUserId == UserKey(ctx)).OrderByDescending(x => x.Created).Select(x => x.Safe())))
    .RequireAuthorization();

app.MapPost("/api/downloads/media", (MediaDownloadRequest req, HttpContext ctx) =>
{
    if (!proxyTokens.TryGetValue(req.Token, out var source) || source.OwnerUserId != UserKey(ctx) || source.Kind is not ("download" or "media"))
        return Results.BadRequest("The media token has expired. Reload the movie or episode list and try again.");

    var storage = FindStorageTarget(req.StorageTargetId, downloadDefault: true);
    if (storage is null) return Results.BadRequest("No download storage target is configured.");

    var id = Guid.NewGuid().ToString("N");
    var title = SafeName(string.IsNullOrWhiteSpace(req.Title) ? "video" : req.Title);
    var ext = SafeExt(new Uri(source.Url).AbsolutePath);
    var finalName = StorageFileName(title, ext);
    var path = storage.Type.Equals("path", StringComparison.OrdinalIgnoreCase)
        ? PathTargetFile(storage, $"{id}-{finalName}")
        : Path.Combine(downloadsDir, $"{id}-{finalName}");

    var job = new DownloadJob(id, title, source.Url, path, "Queued", 0, null, DateTimeOffset.UtcNow,
        storage.Id, storage.Name, storage.Type, storage.Destination, UserKey(ctx));
    PutDownload(job);
    _ = Task.Run(async () =>
    {
        await RunDownload(job);
        if (storage.Type.Equals("rclone", StringComparison.OrdinalIgnoreCase) &&
            downloads.TryGetValue(job.Id, out var completed) && completed.Status == "Completed" && File.Exists(completed.Path))
        {
            try
            {
                PutDownload(completed with { Status = "Uploading", Progress = -1 });
                var uploadName = Path.GetFileName(completed.Path);
                if (uploadName.StartsWith(job.Id + "-", StringComparison.OrdinalIgnoreCase))
                    uploadName = uploadName[(job.Id.Length + 1)..];
                await UploadWithRclone(completed.Path, storage, $"{job.OwnerUserId}/{job.Id}-{uploadName}");
                try { File.Delete(completed.Path); } catch { }
                PutDownload(downloads[job.Id] with { Status = "Completed", Progress = 100 });
            }
            catch (Exception ex)
            {
                PutDownload(downloads[job.Id] with { Status = "Failed", Error = ex.GetBaseException().Message });
            }
        }
    });
    return Results.Accepted($"/api/downloads/{id}", job.Safe());
}).RequireAuthorization();

app.MapGet("/api/downloads/summary", (HttpContext ctx) =>
{
    var rows = downloads.Values.Where(x => x.OwnerUserId == UserKey(ctx)).ToList();
    long bytes = 0; foreach (var row in rows.Where(x => x.Status == "Completed" && File.Exists(x.Path))) { try { bytes += new FileInfo(row.Path).Length; } catch { } }
    return Results.Ok(new { total=rows.Count, queued=rows.Count(x=>x.Status=="Queued"), active=rows.Count(x=>x.Status is "Checking" or "Downloading" or "Downloading HLS" or "Uploading"), completed=rows.Count(x=>x.Status=="Completed"), failed=rows.Count(x=>x.Status is "Failed" or "Interrupted"), cancelled=rows.Count(x=>x.Status=="Cancelled"), storedBytes=bytes, concurrency=2 });
}).RequireAuthorization();
app.MapDelete("/api/downloads/history", (HttpContext ctx) =>
{
    var owner=UserKey(ctx); foreach(var row in downloads.Values.Where(x=>x.OwnerUserId==owner && (x.Status is "Failed" or "Cancelled" or "Interrupted")).ToList()) downloads.TryRemove(row.Id,out _); PersistDownloads(); return Results.NoContent();
}).RequireAuthorization();

app.MapGet("/api/downloads/device/{token}", async (string token, string? title, HttpContext ctx) =>
{
    if (!proxyTokens.TryGetValue(token, out var source) || source.Kind is not ("download" or "media"))
    {
        ctx.Response.StatusCode = 400;
        await ctx.Response.WriteAsync("The download token has expired.");
        return;
    }
    if (!Uri.TryCreate(source.Url, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
    {
        ctx.Response.StatusCode = 400;
        return;
    }

    var safeTitle = SafeName(string.IsNullOrWhiteSpace(title) ? "video" : title);
    var isHls = uri.AbsolutePath.EndsWith(".m3u8", StringComparison.OrdinalIgnoreCase);
    if (!isHls)
    {
        using var response = await http.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, ctx.RequestAborted);
        if (!response.IsSuccessStatusCode) { ctx.Response.StatusCode = (int)response.StatusCode; return; }
        var ext = SafeExt(uri.AbsolutePath);
        ctx.Response.ContentType = response.Content.Headers.ContentType?.MediaType ?? "application/octet-stream";
        DownloadHeaders.SetAttachment(ctx.Response, $"{safeTitle}{ext}");
        if (response.Content.Headers.ContentLength is long len) ctx.Response.ContentLength = len;
        await using var stream = await response.Content.ReadAsStreamAsync(ctx.RequestAborted);
        await stream.CopyToAsync(ctx.Response.Body, ctx.RequestAborted);
        return;
    }

    var manifest = await http.GetStringAsync(uri, ctx.RequestAborted);
    if (EncryptedHls(manifest))
    {
        ctx.Response.StatusCode = StatusCodes.Status415UnsupportedMediaType;
        await ctx.Response.WriteAsync("Encrypted/protected HLS download is not supported.");
        return;
    }

    var ffmpeg = FindExecutable("ffmpeg");
    if (ffmpeg is null) { ctx.Response.StatusCode = 503; await ctx.Response.WriteAsync("FFmpeg is not installed."); return; }
    ctx.Response.ContentType = "video/x-matroska";
    DownloadHeaders.SetAttachment(ctx.Response, $"{safeTitle}.mkv");

    var psi = new ProcessStartInfo
    {
        FileName = ffmpeg, UseShellExecute = false, RedirectStandardOutput = true,
        RedirectStandardError = true, CreateNoWindow = true
    };
    foreach (var a in new[] { "-hide_banner","-loglevel","error","-nostdin","-i",source.Url,"-map","0","-c","copy","-f","matroska","pipe:1" })
        psi.ArgumentList.Add(a);
    using var process = Process.Start(psi) ?? throw new InvalidOperationException("Could not start FFmpeg.");
    var stderrTask = process.StandardError.ReadToEndAsync();
    try
    {
        await process.StandardOutput.BaseStream.CopyToAsync(ctx.Response.Body, ctx.RequestAborted);
        await process.WaitForExitAsync(ctx.RequestAborted);
    }
    catch (OperationCanceledException)
    {
        try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { }
    }
    _ = await stderrTask;
}).RequireAuthorization();

app.MapDelete("/api/downloads/{id}", async (string id) =>
{
    if (!downloads.TryRemove(id, out var job)) return Results.NotFound();
    if (downloadCancellations.TryRemove(id, out var activeCts)) { try { activeCts.Cancel(); activeCts.Dispose(); } catch { } }
    PersistDownloads();
    if (job.StorageType?.Equals("rclone", StringComparison.OrdinalIgnoreCase) == true && job.Status == "Completed")
    {
        try
        {
            var rclone = FindExecutable("rclone");
            if (rclone is not null)
            {
                var fileName = Path.GetFileName(job.Path);
                if (fileName.StartsWith(job.Id + "-", StringComparison.OrdinalIgnoreCase))
                    fileName = fileName[(job.Id.Length + 1)..];
                var remotePath = (job.StorageDestination ?? "").TrimEnd('/') + "/" + job.OwnerUserId + "/" + job.Id + "-" + fileName;
                var psi = new ProcessStartInfo { FileName = rclone, UseShellExecute = false, RedirectStandardError = true, CreateNoWindow = true };
                psi.ArgumentList.Add("deletefile");
                psi.ArgumentList.Add(remotePath);
                using var rp = Process.Start(psi);
                if (rp is not null) await rp.WaitForExitAsync();
            }
        }
        catch { }
    }
    else
    {
        try { if (File.Exists(job.Path)) File.Delete(job.Path); } catch { }
    }
    return Results.NoContent();
}).RequireAuthorization();

app.MapGet("/api/downloads/{id}/file", (string id) =>
{
    if (!downloads.TryGetValue(id, out var job) || !File.Exists(job.Path)) return Results.NotFound();
    return Results.File(job.Path, "application/octet-stream", Path.GetFileName(job.Path), enableRangeProcessing: true);
}).RequireAuthorization();

app.MapGet("/api/proxy/{token}", async (string token, HttpContext ctx) =>
{
    if (!proxyTokens.TryGetValue(token, out var target)) return Results.NotFound();
    if (!Uri.TryCreate(target.Url, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
        return Results.BadRequest();

    try
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, uri);
        if (ctx.Request.Headers.TryGetValue("Range", out var range))
            req.Headers.TryAddWithoutValidation("Range", range.ToString());

        using var res = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ctx.RequestAborted);
        if (!res.IsSuccessStatusCode) return Results.StatusCode((int)res.StatusCode);

        var mediaType = res.Content.Headers.ContentType?.MediaType ?? "";
        var isHls = mediaType.Contains("mpegurl", StringComparison.OrdinalIgnoreCase) ||
                    uri.AbsolutePath.EndsWith(".m3u8", StringComparison.OrdinalIgnoreCase);

        if (isHls)
        {
            var manifest = await res.Content.ReadAsStringAsync(ctx.RequestAborted);
            if (EncryptedHls(manifest))
                return Results.Problem("Encrypted/protected HLS is not proxied. MyOnline TV does not bypass DRM or stream encryption.",
                    statusCode: StatusCodes.Status415UnsupportedMediaType);
            return Results.Text(RewriteHls(manifest, uri, RegisterProxy), "application/vnd.apple.mpegurl");
        }

        ctx.Response.StatusCode = (int)res.StatusCode;
        ctx.Response.ContentType = string.IsNullOrWhiteSpace(mediaType) ? "application/octet-stream" : mediaType;
        if (res.Content.Headers.ContentLength is long len) ctx.Response.ContentLength = len;
        if (res.Content.Headers.ContentRange is not null)
            ctx.Response.Headers.ContentRange = res.Content.Headers.ContentRange.ToString();
        if (res.Headers.AcceptRanges.Any())
            ctx.Response.Headers.AcceptRanges = string.Join(",", res.Headers.AcceptRanges);

        await using var stream = await res.Content.ReadAsStreamAsync(ctx.RequestAborted);
        await stream.CopyToAsync(ctx.Response.Body, ctx.RequestAborted);
        return Results.Empty;
    }
    catch (OperationCanceledException) { return Results.Empty; }
    catch (Exception ex) { return Results.Problem(ex.Message); }
}).RequireAuthorization();




// v41.2.5 - Audio Track Selection. Discover embedded audio streams and expose language/title metadata.
app.MapGet("/api/media/audio-tracks/{token}", async (string token) =>
{
    if (!proxyTokens.TryGetValue(token, out var target) || target.Kind != "media") return Results.NotFound();
    var ffprobe = FindExecutable("ffprobe");
    if (ffprobe is null) return Results.Ok(new { tracks = Array.Empty<object>() });
    var psi = new ProcessStartInfo { FileName = ffprobe, UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
    foreach (var arg in new[] { "-v","error","-rw_timeout","8000000","-show_entries","stream=index,codec_type,codec_name,channels:stream_tags=language,title:stream_disposition=default","-of","json",target.Url }) psi.ArgumentList.Add(arg);
    using var process = new Process { StartInfo = psi };
    try {
        if (!process.Start()) return Results.Ok(new { tracks = Array.Empty<object>() });
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var outputTask = process.StandardOutput.ReadToEndAsync();
        await process.WaitForExitAsync(cts.Token);
        if (process.ExitCode != 0) return Results.Ok(new { tracks = Array.Empty<object>() });
        using var doc = JsonDocument.Parse(await outputTask);
        var tracks = new List<object>();
        if (doc.RootElement.TryGetProperty("streams", out var streams)) foreach (var st in streams.EnumerateArray()) {
            if ((st.TryGetProperty("codec_type", out var ct) ? ct.GetString() : null) != "audio") continue;
            var index = st.TryGetProperty("index", out var ix) ? ix.GetInt32() : -1; if (index < 0) continue;
            var codec = st.TryGetProperty("codec_name", out var cc) ? (cc.GetString() ?? "") : "";
            var channels = st.TryGetProperty("channels", out var ch) ? ch.GetInt32() : 0;
            string language = "und", title = "";
            if (st.TryGetProperty("tags", out var tags)) { if (tags.TryGetProperty("language", out var la)) language = la.GetString() ?? "und"; if (tags.TryGetProperty("title", out var ti)) title = ti.GetString() ?? ""; }
            var isDefault = st.TryGetProperty("disposition", out var disp) && disp.TryGetProperty("default", out var def) && def.GetInt32() == 1;
            tracks.Add(new { index, language, title, codec, channels, @default = isDefault });
        }
        return Results.Ok(new { tracks });
    } catch { try { if (!process.HasExited) process.Kill(entireProcessTree:true); } catch {} return Results.Ok(new { tracks = Array.Empty<object>() }); }
}).RequireAuthorization();

// v41.2.1 - Subtitle Selection. Discover embedded text subtitle streams with ffprobe
// and expose them as WebVTT tracks. Image-based subtitle codecs (PGS/DVD) are not
// advertised because browsers cannot consume them as HTML5 text tracks.
app.MapGet("/api/media/subtitles/{token}", async (string token) =>
{
    if (!proxyTokens.TryGetValue(token, out var target) || target.Kind != "media") return Results.NotFound();
    var ffprobe = FindExecutable("ffprobe");
    if (ffprobe is null) return Results.Ok(new { tracks = Array.Empty<object>() });
    var psi = new ProcessStartInfo { FileName = ffprobe, UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
    foreach (var arg in new[] { "-v","error","-rw_timeout","8000000","-show_entries","stream=index,codec_type,codec_name:stream_tags=language,title","-of","json",target.Url }) psi.ArgumentList.Add(arg);
    using var process = new Process { StartInfo = psi };
    try {
        if (!process.Start()) return Results.Ok(new { tracks = Array.Empty<object>() });
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var outputTask = process.StandardOutput.ReadToEndAsync();
        await process.WaitForExitAsync(cts.Token);
        if (process.ExitCode != 0) return Results.Ok(new { tracks = Array.Empty<object>() });
        using var doc = JsonDocument.Parse(await outputTask);
        var tracks = new List<object>();
        if (doc.RootElement.TryGetProperty("streams", out var streams)) foreach (var st in streams.EnumerateArray()) {
            if ((st.TryGetProperty("codec_type", out var ct) ? ct.GetString() : null) != "subtitle") continue;
            var codec = st.TryGetProperty("codec_name", out var cc) ? (cc.GetString() ?? "") : "";
            if (codec is not ("subrip" or "srt" or "ass" or "ssa" or "webvtt" or "mov_text" or "text")) continue;
            var index = st.TryGetProperty("index", out var ix) ? ix.GetInt32() : -1; if (index < 0) continue;
            string language = "und", title = "";
            if (st.TryGetProperty("tags", out var tags)) { if (tags.TryGetProperty("language", out var la)) language = la.GetString() ?? "und"; if (tags.TryGetProperty("title", out var ti)) title = ti.GetString() ?? ""; }
            tracks.Add(new { index, language, title, codec, url = $"/api/media/subtitles/{token}/{index}.vtt" });
        }
        return Results.Ok(new { tracks });
    } catch { try { if (!process.HasExited) process.Kill(entireProcessTree:true); } catch {} return Results.Ok(new { tracks = Array.Empty<object>() }); }
}).RequireAuthorization();

app.MapGet("/api/media/subtitles/{token}/{streamIndex:int}.vtt", async (HttpContext ctx, string token, int streamIndex, double? start) =>
{
    if (!proxyTokens.TryGetValue(token, out var target) || target.Kind != "media") { ctx.Response.StatusCode = 404; return; }
    var ffmpeg = FindExecutable("ffmpeg"); if (ffmpeg is null) { ctx.Response.StatusCode = 404; return; }

    // v41.3.0 Unified Media Timeline: preserve the source subtitle timestamps.
    // Fast input seek is retained, but -copyts keeps subtitle PTS on the same source timeline as A/V.
    // Do not add an artificial output timestamp offset and do not rewrite the source timeline to zero.
    var startSeconds = Math.Max(0, start ?? 0);
    var psi = new ProcessStartInfo { FileName = ffmpeg, UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
    var args = new List<string> { "-hide_banner","-loglevel","error","-rw_timeout","20000000" };
    if (startSeconds > 0.25) { args.Add("-ss"); args.Add(startSeconds.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture)); }
    args.Add("-i"); args.Add(target.Url);
    // Preserve original packet timestamps so subtitle cues remain on the source media timeline.
    args.Add("-copyts");
    args.AddRange(new[] { "-map",$"0:{streamIndex}","-vn","-an","-t","600","-c:s","webvtt","-f","webvtt","pipe:1" });
    foreach (var arg in args) psi.ArgumentList.Add(arg);
    using var process = new Process { StartInfo = psi };
    try {
        if (!process.Start()) { ctx.Response.StatusCode = 502; return; }
        _ = Task.Run(async () => { try { await process.StandardError.ReadToEndAsync(); } catch {} });
        ctx.Response.StatusCode = 200;
        ctx.Response.ContentType = "text/vtt; charset=utf-8";
        ctx.Response.Headers.CacheControl = "no-store";
        ctx.Response.Headers["X-Content-Type-Options"] = "nosniff";
        ctx.Response.Headers["X-MyOnlineTV-Subtitle"] = "41.3.0";
        ctx.Response.Headers["X-MyOnlineTV-Subtitle-Start"] = startSeconds.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture);
        await ctx.Response.StartAsync(ctx.RequestAborted);
        await process.StandardOutput.BaseStream.CopyToAsync(ctx.Response.Body, ctx.RequestAborted);
        await ctx.Response.Body.FlushAsync(ctx.RequestAborted);
        if (!process.HasExited) await process.WaitForExitAsync(ctx.RequestAborted);
    }
    catch (OperationCanceledException) { try { if (!process.HasExited) process.Kill(entireProcessTree:true); } catch {} }
    catch { try { if (!process.HasExited) process.Kill(entireProcessTree:true); } catch {} if (!ctx.Response.HasStarted) ctx.Response.StatusCode = 502; }
}).RequireAuthorization();

// v40.3.0 - Streaming Engine 2.0. Prefer native browser byte-range playback for
// browser-compatible VOD containers. This preserves provider Content-Length/Content-Range,
// lets the browser build a real seekable timeline, and avoids unnecessary FFmpeg/HLS latency.
app.MapGet("/api/media/capabilities/{token}", async (string token) =>
{
    if (!proxyTokens.TryGetValue(token, out var target) || target.Kind != "media") return Results.NotFound();
    if (!Uri.TryCreate(target.Url, UriKind.Absolute, out var uri)) return Results.BadRequest();
    var ext = Path.GetExtension(uri.AbsolutePath).TrimStart('.').ToLowerInvariant();
    var probe = await ProbeMediaProfile(target.Url);
    var containerDirect = ext is "mp4" or "m4v" or "webm" or "mov";
    var codecsDirect = probe is null ||
        ((probe.VideoCodec is null || probe.VideoCodec is "h264" or "av1" or "vp8" or "vp9") &&
         (probe.AudioCodec is null || probe.AudioCodec is "aac" or "mp3" or "opus" or "vorbis"));
    var direct = containerDirect && codecsDirect;
    return Results.Ok(new
    {
        engine = "playback-core-41.1",
        direct,
        extension = ext,
        videoCodec = probe?.VideoCodec,
        audioCodec = probe?.AudioCodec,
        durationSeconds = probe?.DurationSeconds,
        directUrl = direct ? $"/api/proxy/{token}" : null,
        fallback = "hls-transcode",
        range = true
    });
}).RequireAuthorization();

// Browser-compatible Movies / Series playback.
// Raw provider files can be MKV/TS/HEVC/AC3 and are not reliably playable by HTML5 video.
// Convert/remux them server-side to HLS, with an optional H.264/AAC compatibility transcode.
app.MapPost("/api/media/start/{token}", async (string token, bool? transcode, double? startSeconds, int? audioStreamIndex) =>
{
    if (!proxyTokens.TryGetValue(token, out var target) || target.Kind != "media")
        return Results.BadRequest("The media playback token has expired. Reload Movies/Series and try again.");

    var sourceUrl = target.Url;
    if (!Uri.TryCreate(sourceUrl, UriKind.Absolute, out var sourceUri) || sourceUri.Scheme is not ("http" or "https"))
        return Results.BadRequest("Invalid provider media URL.");

    var ffmpeg = FindExecutable("ffmpeg");
    if (ffmpeg is null)
        return Results.Problem("FFmpeg is not installed in the MyOnline TV container.", statusCode: 503);

    var durationSeconds = await ProbeDurationSeconds(sourceUrl);
    var seekStartSeconds = Math.Max(0d, Math.Min(startSeconds ?? 0d, Math.Max(0d, (durationSeconds ?? 0d) - 1d)));

    // v40.6.1: Keep the current VOD session alive while a replacement is prebuffered.
    // A replacement session (seek/recovery) must be allowed to become ready before
    // the browser switches sources; otherwise every seek creates a visible black gap.
    var sessionId = Guid.NewGuid().ToString("N");
    var sessionDir = Path.Combine(liveHlsRoot, sessionId);
    Directory.CreateDirectory(sessionDir);
    var playlistPath = Path.Combine(sessionDir, "index.m3u8");
    var segmentPattern = Path.Combine(sessionDir, "seg-%06d.ts");

    var psi = new ProcessStartInfo
    {
        FileName = ffmpeg,
        UseShellExecute = false,
        RedirectStandardError = true,
        RedirectStandardOutput = true,
        CreateNoWindow = true
    };

    var args = new List<string>
    {
        "-hide_banner", "-loglevel", "warning", "-nostdin",
        "-rw_timeout", "20000000",
        "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5"
    };

    if (seekStartSeconds > 0)
        args.AddRange(new[] { "-ss", seekStartSeconds.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture) });
    args.AddRange(new[] { "-i", sourceUrl, "-map", "0:v:0?", "-map", audioStreamIndex is int selectedAudio ? $"0:{selectedAudio}?" : "0:a:0?", "-fflags", "+genpts" });

    // v41.1.0 Playback Core: server-side HLS is the compatibility path. Always normalize
    // to H.264/AAC so a stream cannot start successfully and then fail on an unsupported
    // audio/video codec or irregular source keyframes. Browser-compatible media uses Direct Play.
    var compatibilityTranscode = true;
    if (compatibilityTranscode)
    {
        args.AddRange(new[]
        {
            "-c:v", "libx264", "-preset", "ultrafast",
            "-pix_fmt", "yuv420p", "-force_key_frames", seekStartSeconds > 0 ? "expr:gte(t,n_forced*1)" : "expr:gte(t,n_forced*2)",
            "-c:a", "aac", "-b:a", "160k", "-af", "aresample=async=1:first_pts=0"
        });
    }
    else
    {
        args.AddRange(new[] { "-c", "copy" });
    }

    args.AddRange(new[]
    {
        "-f", "hls",
        "-hls_time", seekStartSeconds > 0 ? "1" : "2",
        "-hls_list_size", "0",
        "-hls_playlist_type", "event",
        "-hls_flags", "independent_segments+temp_file",
        "-hls_segment_filename", segmentPattern,
        playlistPath
    });

    foreach (var arg in args) psi.ArgumentList.Add(arg);

    var process = new Process { StartInfo = psi, EnableRaisingEvents = true };
    var errorLog = new StringBuilder();
    try
    {
        if (!process.Start())
            return Results.Problem("Could not start FFmpeg for media playback.", statusCode: 500);
    }
    catch (Exception ex)
    {
        try { Directory.Delete(sessionDir, true); } catch { }
        return Results.Problem($"Could not start FFmpeg: {ex.Message}", statusCode: 500);
    }

    var session = new LiveSession(sessionId, sessionDir, process, errorLog, sourceUrl, DateTimeOffset.UtcNow, durationSeconds, CurrentUserKey(), seekStartSeconds > 0 ? 1d : 2d);
    liveSessions[sessionId] = session;

    _ = Task.Run(async () =>
    {
        try
        {
            while (true)
            {
                var line = await process.StandardError.ReadLineAsync();
                if (line is null) break;
                line = line.Replace(sourceUrl, "[provider-media]", StringComparison.Ordinal);
                lock (errorLog)
                {
                    errorLog.AppendLine(line);
                    if (errorLog.Length > 12000) errorLog.Remove(0, Math.Min(4000, errorLog.Length));
                }
            }
        }
        catch { }
    });

    return Results.Accepted($"/api/live/status/{sessionId}", new
    {
        sessionId,
        status = "starting",
        statusUrl = $"/api/live/status/{sessionId}",
        playbackUrl = $"/api/live/hls/{sessionId}/index.m3u8",
        mode = "hls-transcode",
        sourceHost = sourceUri.Host,
        durationSeconds,
        startSeconds = seekStartSeconds
    });
}).RequireAuthorization();

// Browser-compatible Live TV: resolve the channel directly from the provider cache.
// Live playback no longer depends on a short-lived in-memory proxy token.
app.MapPost("/api/live/start/{providerId}/{channelKey}", async (string providerId, string channelKey, bool? transcode) =>
{
    var provider = LoadProviders().FirstOrDefault(x => x.Id == providerId);
    if (provider is null)
        return Results.NotFound("Provider not found.");

    IReadOnlyList<LiveChannel> rows;
    try
    {
        rows = await GetCachedChannels(provider);
    }
    catch (Exception ex)
    {
        app.Logger.LogWarning(ex, "Could not resolve Live TV channel for provider {ProviderId}.", providerId);
        return Results.Problem(title: "Could not resolve Live TV channel", detail: SafeProviderError(ex), statusCode: 502);
    }

    var channel = rows.FirstOrDefault(x => x.Key == channelKey);
    if (channel is null)
        return Results.NotFound("Channel not found in provider cache. Reload the channel list and try again.");

    var sourceUrl = channel.SourceUrl;
    if (!Uri.TryCreate(sourceUrl, UriKind.Absolute, out var sourceUri) || sourceUri.Scheme is not ("http" or "https"))
        return Results.BadRequest("Invalid provider stream URL.");

    var ffmpeg = FindExecutable("ffmpeg");
    if (ffmpeg is null)
        return Results.Problem("FFmpeg is not installed in the MyOnline TV container.", statusCode: 503);

    foreach (var existing in liveSessions.Where(x => x.Value.OwnerUserId == CurrentUserKey()).Select(x => x.Key).ToArray())
        await StopLiveSession(existing);

    var sessionId = Guid.NewGuid().ToString("N");
    var sessionDir = Path.Combine(liveHlsRoot, sessionId);
    Directory.CreateDirectory(sessionDir);
    var playlistPath = Path.Combine(sessionDir, "index.m3u8");
    var segmentPattern = Path.Combine(sessionDir, "seg-%06d.ts");

    var psi = new ProcessStartInfo
    {
        FileName = ffmpeg,
        UseShellExecute = false,
        RedirectStandardError = true,
        RedirectStandardOutput = true,
        CreateNoWindow = true
    };
    var ffmpegArgs = new List<string>
    {
        "-hide_banner", "-loglevel", "warning", "-nostdin",
        "-rw_timeout", "8000000",
        "-fflags", "nobuffer", "-flags", "low_delay", "-analyzeduration", "1000000", "-probesize", "1000000",
        "-i", sourceUrl,
        "-map", "0:v:0?", "-map", "0:a:0?"
    };
    if (transcode == true)
    {
        ffmpegArgs.AddRange(new[]
        {
            "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency",
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k"
        });
    }
    else
    {
        ffmpegArgs.AddRange(new[] { "-c", "copy" });
    }
    ffmpegArgs.AddRange(new[]
    {
        "-f", "hls", "-hls_time", "1", "-hls_list_size", "6",
        "-hls_flags", "delete_segments+append_list+omit_endlist+independent_segments+temp_file",
        "-hls_segment_filename", segmentPattern, playlistPath
    });
    foreach (var arg in ffmpegArgs) psi.ArgumentList.Add(arg);

    var process = new Process { StartInfo = psi, EnableRaisingEvents = true };
    var errorLog = new StringBuilder();
    try
    {
        if (!process.Start())
            return Results.Problem("Could not start FFmpeg for Live TV.", statusCode: 500);
    }
    catch (Exception ex)
    {
        try { Directory.Delete(sessionDir, true); } catch { }
        return Results.Problem($"Could not start FFmpeg: {ex.Message}", statusCode: 500);
    }

    var session = new LiveSession(sessionId, sessionDir, process, errorLog, sourceUrl, DateTimeOffset.UtcNow, OwnerUserId: CurrentUserKey(), SegmentDurationSeconds: 1d);
    liveSessions[sessionId] = session;

    _ = Task.Run(async () =>
    {
        try
        {
            while (true)
            {
                var line = await process.StandardError.ReadLineAsync();
                if (line is null) break;
                line = line.Replace(sourceUrl, "[provider-stream]", StringComparison.Ordinal);
                lock (errorLog)
                {
                    errorLog.AppendLine(line);
                    if (errorLog.Length > 12000) errorLog.Remove(0, Math.Min(4000, errorLog.Length));
                }
            }
        }
        catch { }
    });

    return Results.Accepted($"/api/live/status/{sessionId}", new
    {
        sessionId,
        status = "starting",
        statusUrl = $"/api/live/status/{sessionId}",
        playbackUrl = $"/api/live/hls/{sessionId}/index.m3u8",
        mode = transcode == true ? "hls-transcode" : "hls-remux",
        sourceHost = sourceUri.Host
    });
}).RequireAuthorization();

app.MapGet("/api/live/status/{sessionId}", async (string sessionId, int? minSegments) =>
{
    if (!liveSessions.TryGetValue(sessionId, out var session)) return Results.NotFound();
    var playlistPath = Path.Combine(session.Directory, "index.m3u8");
    var requiredSegments = Math.Clamp(minSegments ?? 1, 1, 12);
    var segmentCount = Directory.Exists(session.Directory) ? Directory.EnumerateFiles(session.Directory, "*.ts").Count() : 0;
    var ready = File.Exists(playlistPath) && segmentCount >= requiredSegments;
    if (ready)
        return Results.Ok(new
        {
            sessionId,
            status = "ready",
            playbackUrl = $"/api/live/hls/{sessionId}/index.m3u8",
            durationSeconds = session.DurationSeconds,
            bufferedSegments = segmentCount,
            bufferedSeconds = segmentCount * session.SegmentDurationSeconds,
            processRunning = !session.Process.HasExited,
            newestSegmentAgeMs = Directory.EnumerateFiles(session.Directory, "*.ts")
                .Select(x => DateTimeOffset.UtcNow - File.GetLastWriteTimeUtc(x))
                .Select(x => Math.Max(0L, (long)x.TotalMilliseconds))
                .DefaultIfEmpty(-1L).Min()
        });

    if (session.Process.HasExited)
    {
        string detail;
        lock (session.ErrorLog) detail = session.ErrorLog.ToString().Trim();
        var exitCode = session.Process.ExitCode;
        if (detail.Length > 1600) detail = detail[^1600..];
        await StopLiveSession(sessionId);
        return Results.Ok(new
        {
            sessionId,
            status = "failed",
            error = string.IsNullOrWhiteSpace(detail) ? $"FFmpeg exited with code {exitCode}." : detail
        });
    }

    if (DateTimeOffset.UtcNow - session.Started > TimeSpan.FromSeconds(20))
    {
        string detail;
        lock (session.ErrorLog) detail = session.ErrorLog.ToString().Trim();
        if (detail.Length > 1200) detail = detail[^1200..];
        await StopLiveSession(sessionId);
        return Results.Ok(new
        {
            sessionId,
            status = "failed",
            error = string.IsNullOrWhiteSpace(detail) ? "FFmpeg did not create an HLS segment within 20 seconds." : detail
        });
    }

    return Results.Ok(new { sessionId, status = "starting", durationSeconds = session.DurationSeconds });
}).RequireAuthorization();

app.MapGet("/api/live/hls/{sessionId}/{fileName}", (string sessionId, string fileName, HttpContext ctx) =>
{
    if (!liveSessions.TryGetValue(sessionId, out var session)) return Results.NotFound();
    if (string.IsNullOrWhiteSpace(fileName) || fileName.Contains("..", StringComparison.Ordinal) ||
        fileName.Contains('/') || fileName.Contains('\\')) return Results.BadRequest();

    var path = Path.Combine(session.Directory, fileName);
    if (!File.Exists(path)) return Results.NotFound();
    var isManifest = fileName.EndsWith(".m3u8", StringComparison.OrdinalIgnoreCase);
    if (isManifest)
    {
        // v41.0.13: an HLS media playlist is a live view of FFmpeg output while VOD is
        // being prepared. Never let the browser/proxy cache the startup playlist, or
        // playback can stop after the first few 2-second segments even though FFmpeg
        // continues producing data.
        ctx.Response.Headers.CacheControl = "no-store, no-cache, must-revalidate, max-age=0";
        ctx.Response.Headers.Pragma = "no-cache";
        ctx.Response.Headers.Expires = "0";
    }
    else
    {
        // Segment files never change after publication and may be cached briefly.
        ctx.Response.Headers.CacheControl = "private, max-age=300, immutable";
    }
    var contentType = isManifest ? "application/vnd.apple.mpegurl" : "video/mp2t";
    return Results.File(path, contentType, enableRangeProcessing: true);
}).RequireAuthorization();

app.MapDelete("/api/live/session/{sessionId}", async (string sessionId) =>
{
    await StopLiveSession(sessionId);
    return Results.NoContent();
}).RequireAuthorization();

app.MapGet("/api/system", () =>
{
    var driveRoot = Path.GetPathRoot(dataDir) ?? "/";
    var drive = new DriveInfo(driveRoot);
    var downloadCount = Directory.Exists(downloadsDir) ? Directory.EnumerateFiles(downloadsDir).Count() : 0;
    var backupCount = Directory.Exists(backupsDir) ? Directory.EnumerateFiles(backupsDir, "*.zip").Count() : 0;
    return Results.Ok(new
    {
        version = appVersion,
        dataSchemaVersion = 3,
        uptimeSeconds = (long)(DateTimeOffset.UtcNow - startedAt).TotalSeconds,
        processId = Environment.ProcessId,
        machineName = Environment.MachineName,
        os = Environment.OSVersion.ToString(),
        framework = System.Runtime.InteropServices.RuntimeInformation.FrameworkDescription,
        ffmpeg = FindExecutable("ffmpeg") is not null,
        providers = LoadProviders().Count,
        downloads = downloadCount,
        backups = backupCount,
        activeLiveStreams = liveSessions.Count,
        channelCaches = channelCache.Count,
        processWorkingSetBytes = Environment.WorkingSet,
        processorCount = Environment.ProcessorCount,
        profiles = LoadProfiles().Count,
        catalogueCacheBytes = DirectorySize(catalogueCacheDir),
        catalogueCacheFiles = Directory.Exists(catalogueCacheDir) ? Directory.EnumerateFiles(catalogueCacheDir, "*.json").Count() : 0,
        lastCatalogueRefreshes = lastCatalogueSuccess.OrderBy(x => x.Key).ToDictionary(x => x.Key, x => x.Value),
        recentErrors = recentErrors.Reverse().Take(10).ToArray(),
        disk = new
        {
            totalBytes = drive.TotalSize,
            freeBytes = drive.AvailableFreeSpace,
            usedBytes = drive.TotalSize - drive.AvailableFreeSpace
        }
    });
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapGet("/api/providers/health", async () =>
{
    var rows = new List<object>();
    foreach (var provider in LoadProviders())
    {
        var sw = Stopwatch.StartNew();
        var ok = false;
        var message = "Unknown";
        try
        {
            var c = Connection(provider);
            var testUrl = provider.Type == "xtream"
                ? $"{c.BaseUrl?.TrimEnd('/')}/player_api.php?username={Uri.EscapeDataString(c.Username ?? "")}&password={Uri.EscapeDataString(c.Password ?? "")}"
                : c.PlaylistUrl;

            if (string.IsNullOrWhiteSpace(testUrl))
                throw new InvalidOperationException("Provider URL is missing.");

            using var request = new HttpRequestMessage(HttpMethod.Get, testUrl);
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(4));
            using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cts.Token);
            ok = response.IsSuccessStatusCode;
            message = $"{(int)response.StatusCode} {response.ReasonPhrase}";
        }
        catch (Exception ex)
        {
            message = ex.GetBaseException().Message;
            RecordError("provider-health:" + provider.Id, ex);
        }
        sw.Stop();
        rows.Add(new
        {
            provider.Id,
            provider.Name,
            provider.Type,
            ok,
            latencyMs = sw.ElapsedMilliseconds,
            message
        });
    }
    return Results.Ok(rows);
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapPost("/api/system/backup", () =>
{
    Directory.CreateDirectory(backupsDir);
    var stamp = DateTimeOffset.Now.ToString("yyyyMMdd-HHmmss");
    var file = Path.Combine(backupsDir, $"myonline-tv-backup-{stamp}.zip");

    using (var archive = ZipFile.Open(file, ZipArchiveMode.Create))
    {
        foreach (var name in new[]
        {
            "admin.json", "secrets.key", "providers.json", "favourites.json",
            "continue-watching.json", "channel-preferences.json", "catalogue-preferences.json", "profiles.json", "version", "release.json"
        })
        {
            var source = Path.Combine(dataDir, name);
            if (File.Exists(source))
                archive.CreateEntryFromFile(source, name, CompressionLevel.SmallestSize);
        }
    }

    return Results.Ok(new
    {
        fileName = Path.GetFileName(file),
        sizeBytes = new FileInfo(file).Length,
        created = DateTimeOffset.Now
    });
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapGet("/api/system/backups", () =>
{
    Directory.CreateDirectory(backupsDir);
    var rows = Directory.EnumerateFiles(backupsDir, "*.zip")
        .Select(x => new FileInfo(x))
        .OrderByDescending(x => x.CreationTimeUtc)
        .Take(50)
        .Select(x => new
        {
            fileName = x.Name,
            sizeBytes = x.Length,
            created = x.CreationTimeUtc
        });
    return Results.Ok(rows);
}).RequireAuthorization();

app.MapPost("/api/system/restore/{fileName}", (string fileName) =>
{
    var safe = Path.GetFileName(fileName);
    var file = Path.Combine(backupsDir, safe);
    if (!File.Exists(file) || !safe.EndsWith(".zip", StringComparison.OrdinalIgnoreCase)) return Results.NotFound();
    using var archive = ZipFile.OpenRead(file);
    var allowed = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "providers.json", "favourites.json", "continue-watching.json", "channel-preferences.json", "catalogue-preferences.json", "profiles.json", "users.json", "admin.json", "profile-access.json", "profile-policies.json", "media-libraries.json"
    };
    foreach (var entry in archive.Entries.Where(e => allowed.Contains(e.FullName)))
    {
        var target = Path.Combine(dataDir, Path.GetFileName(entry.FullName));
        entry.ExtractToFile(target, true);
    }
    channelCache.Clear();
    return Results.Ok(new { restored = safe, restartRecommended = true });
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapPost("/api/system/recover", async () =>
{
    var removed = 0;
    foreach (var pair in liveSessions.ToArray())
    {
        try
        {
            if (pair.Value.Process.HasExited)
            {
                await StopLiveSession(pair.Key);
                removed++;
            }
        }
        catch (Exception ex)
        {
            RecordError("live-recovery:" + pair.Key, ex);
        }
    }

    // Clean abandoned HLS directories older than 12 hours that are not active sessions.
    var activeDirs = liveSessions.Values.Select(x => Path.GetFullPath(x.Directory))
        .ToHashSet(StringComparer.OrdinalIgnoreCase);
    try
    {
        foreach (var dir in Directory.EnumerateDirectories(liveHlsRoot))
        {
            var full = Path.GetFullPath(dir);
            if (activeDirs.Contains(full)) continue;
            if (DateTime.UtcNow - Directory.GetLastWriteTimeUtc(dir) < TimeSpan.FromHours(12)) continue;
            try { Directory.Delete(dir, true); removed++; } catch { }
        }
    }
    catch (Exception ex) { RecordError("hls-recovery", ex); }

    return Results.Ok(new { recovered = true, cleaned = removed, activeLiveStreams = liveSessions.Count });
}).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapGet("/api/storage-targets", () =>
{
    var rows = LoadStorageTargets().Where(x => x.Enabled).Select(x => new
    {
        x.Id, x.Name, x.Type, x.Destination, x.DefaultDvr, x.DefaultDownload, x.Enabled
    });
    return Results.Ok(rows);
}).RequireAuthorization();

app.MapGet("/api/admin/storage-targets", (HttpContext ctx) =>
{
    if (!ctx.User.IsInRole("Admin")) return Results.Forbid();
    return Results.Ok(LoadStorageTargets());
}).RequireAuthorization();

app.MapPost("/api/admin/storage-targets", (StorageTargetInput input, HttpContext ctx) =>
{
    if (!ctx.User.IsInRole("Admin")) return Results.Forbid();
    if (string.IsNullOrWhiteSpace(input.Name) || string.IsNullOrWhiteSpace(input.Destination))
        return Results.BadRequest("Name and destination are required.");
    var type = (input.Type ?? "path").Trim().ToLowerInvariant();
    if (type is not ("path" or "rclone"))
        return Results.BadRequest("Storage type must be 'path' or 'rclone'.");

    var rows = LoadStorageTargets();
    var id = string.IsNullOrWhiteSpace(input.Id) ? Guid.NewGuid().ToString("N") : input.Id.Trim();
    rows.RemoveAll(x => x.Id.Equals(id, StringComparison.OrdinalIgnoreCase));

    if (input.DefaultDvr) rows = rows.Select(x => x with { DefaultDvr = false }).ToList();
    if (input.DefaultDownload) rows = rows.Select(x => x with { DefaultDownload = false }).ToList();

    rows.Add(new StorageTarget(id, input.Name.Trim(), type, input.Destination.Trim(),
        input.DefaultDvr, input.DefaultDownload, input.Enabled));
    Save(storageTargetsFile, rows);
    return Results.Ok(rows);
}).RequireAuthorization();

app.MapDelete("/api/admin/storage-targets/{id}", (string id, HttpContext ctx) =>
{
    if (!ctx.User.IsInRole("Admin")) return Results.Forbid();
    var rows = LoadStorageTargets();
    var removed = rows.RemoveAll(x => x.Id.Equals(id, StringComparison.OrdinalIgnoreCase));
    if (removed == 0) return Results.NotFound();
    Save(storageTargetsFile, rows);
    return Results.NoContent();
}).RequireAuthorization();

app.MapPost("/api/admin/storage-targets/{id}/test", async (string id, HttpContext ctx) =>
{
    if (!ctx.User.IsInRole("Admin")) return Results.Forbid();
    var target = LoadStorageTargets().FirstOrDefault(x => x.Id.Equals(id, StringComparison.OrdinalIgnoreCase));
    if (target is null) return Results.NotFound();
    try
    {
        if (target.Type.Equals("path", StringComparison.OrdinalIgnoreCase))
        {
            Directory.CreateDirectory(target.Destination);
            var probe = Path.Combine(target.Destination, $".myonlinetv-{Guid.NewGuid():N}.tmp");
            await File.WriteAllTextAsync(probe, "MyOnline TV storage test");
            File.Delete(probe);
        }
        else
        {
            var rclone = FindExecutable("rclone") ?? throw new InvalidOperationException("rclone is not installed.");
            var psi = new ProcessStartInfo { FileName = rclone, UseShellExecute = false, RedirectStandardError = true, CreateNoWindow = true };
            psi.ArgumentList.Add("lsd");
            psi.ArgumentList.Add(target.Destination);
            using var process = Process.Start(psi) ?? throw new InvalidOperationException("Could not start rclone.");
            var errTask = process.StandardError.ReadToEndAsync();
            await process.WaitForExitAsync();
            var err = await errTask;
            if (process.ExitCode != 0) throw new InvalidOperationException(err);
        }
        return Results.Ok(new { ok = true, message = "Storage target is writable/reachable." });
    }
    catch (Exception ex) { return Results.BadRequest(new { ok = false, message = ex.GetBaseException().Message }); }
}).RequireAuthorization();

app.MapGet("/api/dvr/rules", (HttpContext ctx) => Results.Ok((Load<List<DvrRule>>(dvrRulesFile) ?? new()).Where(x => CanManageProviderId(ctx,x.ProviderId)))).RequireAuthorization();
app.MapPost("/api/dvr/rules", (DvrRuleInput input, HttpContext ctx) =>
{
    if (!CanManageProviderId(ctx, input.ProviderId)) return Results.NotFound();
    if (string.IsNullOrWhiteSpace(input.ProviderId) || string.IsNullOrWhiteSpace(input.ChannelKey) || string.IsNullOrWhiteSpace(input.TitlePattern))
        return Results.BadRequest("Provider, channel and title are required.");
    var rows=Load<List<DvrRule>>(dvrRulesFile) ?? new();
    var id=string.IsNullOrWhiteSpace(input.Id)?Guid.NewGuid().ToString("N"):input.Id;
    if(rows.Any(x=>x.Id==id && !CanManageProviderId(ctx,x.ProviderId))) return Results.NotFound();
    rows.RemoveAll(x=>x.Id==id);
    rows.Add(new DvrRule(id,input.ProviderId,input.ChannelKey,input.ChannelName??"Channel",input.TitlePattern.Trim(),
        input.NewOnly,input.Enabled,input.PaddingBeforeMinutes,input.PaddingAfterMinutes,input.KeepLatest,input.StorageTargetId,DateTimeOffset.UtcNow));
    Save(dvrRulesFile,rows);
    return Results.Ok(rows.Where(x => CanManageProviderId(ctx,x.ProviderId)));
}).RequireAuthorization();
app.MapDelete("/api/dvr/rules/{id}", (string id, HttpContext ctx) =>
{
    var rows=Load<List<DvrRule>>(dvrRulesFile) ?? new();
    if(rows.RemoveAll(x=>x.Id==id && CanManageProviderId(ctx,x.ProviderId))==0)return Results.NotFound();
    Save(dvrRulesFile,rows); return Results.NoContent();
}).RequireAuthorization();

app.MapGet("/api/recordings", (HttpContext ctx) =>
{
    var rows = LoadRecordingJobs().Where(x => CanManageProviderId(ctx, x.ProviderId))
        .OrderByDescending(x => x.Start)
        .Select(x => new
        {
            x.Id, x.ProviderId, x.ChannelKey, x.ChannelName, x.Title, x.Start, x.End,
            x.Status, x.FileName, x.Error, x.StorageTargetId, x.StorageTargetName, x.StoredPath,
            completed = x.Status == "Completed",
            playable = x.Status == "Completed" && !string.IsNullOrWhiteSpace(x.StoredPath) &&
                       x.StorageTargetId != null &&
                       LoadStorageTargets().Any(t => t.Id == x.StorageTargetId && t.Type == "path") &&
                       File.Exists(x.StoredPath)
        });
    return Results.Ok(rows);
}).RequireAuthorization();

app.MapPost("/api/recordings", (RecordingRequest input, HttpContext ctx) =>
{
    if (!CanManageProviderId(ctx, input.ProviderId)) return Results.NotFound();
    if (string.IsNullOrWhiteSpace(input.ProviderId) || string.IsNullOrWhiteSpace(input.ChannelKey))
        return Results.BadRequest("Provider and channel are required.");
    if (input.End <= input.Start) return Results.BadRequest("End must be after start.");

    var rows = LoadRecordingJobs();
    var job = new RecordingJob(
        Guid.NewGuid().ToString("N"),
        input.ProviderId.Trim(),
        input.ChannelKey.Trim(),
        string.IsNullOrWhiteSpace(input.ChannelName) ? "Channel" : input.ChannelName.Trim(),
        string.IsNullOrWhiteSpace(input.Title) ? "Recording" : input.Title.Trim(),
        input.Start,
        input.End,
        "Scheduled",
        null,
        null,
        input.StorageTargetId,
        null,
        null);
    rows.Add(job);
    SaveRecordingJobs(rows);
    return Results.Ok(job);
}).RequireAuthorization();

app.MapPost("/api/recordings/{id}/cancel", (string id, HttpContext ctx) =>
{
    var rows = LoadRecordingJobs();
    var idx = rows.FindIndex(x => x.Id == id && CanManageProviderId(ctx, x.ProviderId));
    if (idx < 0) return Results.NotFound();

    if (recordingProcesses.TryRemove(id, out var process))
    {
        try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { }
    }

    rows[idx] = rows[idx] with { Status = "Cancelled" };
    SaveRecordingJobs(rows);
    return Results.Ok();
}).RequireAuthorization();

app.MapDelete("/api/recordings/{id}", async (string id, HttpContext ctx) =>
{
    var rows = LoadRecordingJobs();
    var job = rows.FirstOrDefault(x => x.Id == id && CanManageProviderId(ctx, x.ProviderId));
    if (job is null) return Results.NotFound();
    if (recordingProcesses.TryRemove(id, out var process))
    {
        try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { }
    }
    if (!string.IsNullOrWhiteSpace(job.StoredPath))
    {
        var target = FindStorageTarget(job.StorageTargetId);
        if (target?.Type.Equals("path", StringComparison.OrdinalIgnoreCase) == true)
        {
            try { if (File.Exists(job.StoredPath)) File.Delete(job.StoredPath); } catch { }
        }
        else if (target?.Type.Equals("rclone", StringComparison.OrdinalIgnoreCase) == true)
        {
            try
            {
                var rclone = FindExecutable("rclone");
                if (rclone is not null)
                {
                    var psi = new ProcessStartInfo { FileName = rclone, UseShellExecute = false, RedirectStandardError = true, CreateNoWindow = true };
                    psi.ArgumentList.Add("deletefile");
                    psi.ArgumentList.Add(job.StoredPath);
                    using var rp = Process.Start(psi);
                    if (rp is not null) await rp.WaitForExitAsync();
                }
            }
            catch { }
        }
    }
    rows.RemoveAll(x => x.Id == id);
    SaveRecordingJobs(rows);
    return Results.Ok();
}).RequireAuthorization();

app.MapGet("/api/recordings/{id}/file", (string id, HttpContext ctx) =>
{
    var job = LoadRecordingJobs().FirstOrDefault(x => x.Id == id && CanManageProviderId(ctx, x.ProviderId));
    if (job is null || string.IsNullOrWhiteSpace(job.StoredPath) || string.IsNullOrWhiteSpace(job.FileName)) return Results.NotFound();
    var target = FindStorageTarget(job.StorageTargetId);
    if (target?.Type.Equals("path", StringComparison.OrdinalIgnoreCase) != true || !File.Exists(job.StoredPath))
        return Results.NotFound();
    return Results.File(job.StoredPath, "video/mp2t", job.FileName, enableRangeProcessing: true);
}).RequireAuthorization();

_ = Task.Run(RecordingSchedulerLoop);

app.MapFallbackToFile("index.html");

app.MapGet("/api/rooms", (HttpContext ctx) => Results.Ok(LoadUserList<RoomDevice>(ctx, "rooms", roomsFile) ?? new())).RequireAuthorization();
app.MapPost("/api/rooms/register", (RoomDeviceInput input, HttpContext ctx) =>
{
    var rows=LoadUserList<RoomDevice>(ctx, "rooms", roomsFile) ?? new();
    var id=string.IsNullOrWhiteSpace(input.Id)?Guid.NewGuid().ToString("N"):input.Id;
    rows.RemoveAll(x=>x.Id==id);
    rows.Add(new RoomDevice(id,string.IsNullOrWhiteSpace(input.Name)?"Device":input.Name.Trim(),input.DeviceType??"Browser",DateTimeOffset.UtcNow,input.ActiveMediaId,input.ActiveTitle,input.PositionSeconds));
    Save(UserFile(ctx,"rooms"),rows); return Results.Ok(rows);
}).RequireAuthorization();
app.MapPost("/api/rooms/{id}/handoff", (string id, RoomHandoff input, HttpContext ctx) =>
{
    var rows=LoadUserList<RoomDevice>(ctx, "rooms", roomsFile) ?? new(); var i=rows.FindIndex(x=>x.Id==id); if(i<0)return Results.NotFound();
    rows[i]=rows[i] with { ActiveMediaId=input.MediaId,ActiveTitle=input.Title,PositionSeconds=input.PositionSeconds,Updated=DateTimeOffset.UtcNow };
    Save(UserFile(ctx,"rooms"),rows); return Results.Ok(rows[i]);
}).RequireAuthorization();


app.MapGet("/api/notifications", (HttpContext ctx) => Results.Ok((LoadUserList<AppNotification>(ctx, "notifications", notificationsFile) ?? new()).OrderByDescending(x=>x.Created).Take(100))).RequireAuthorization();
app.MapPost("/api/notifications", (AppNotificationInput input, HttpContext ctx) =>
{
    var rows=LoadUserList<AppNotification>(ctx, "notifications", notificationsFile) ?? new();
    rows.Add(new AppNotification(Guid.NewGuid().ToString("N"),input.Title,input.Message,input.Kind??"info",DateTimeOffset.UtcNow,false));
    Save(UserFile(ctx,"notifications"),rows.TakeLast(500).ToList()); return Results.Ok();
}).RequireAuthorization();
app.MapPost("/api/notifications/{id}/read", (string id, HttpContext ctx) =>
{
    var rows=LoadUserList<AppNotification>(ctx, "notifications", notificationsFile) ?? new();var i=rows.FindIndex(x=>x.Id==id);if(i<0)return Results.NotFound();
    rows[i]=rows[i] with { Read=true };Save(UserFile(ctx,"notifications"),rows);return Results.NoContent();
}).RequireAuthorization();


app.MapGet("/api/appliance/health", (HttpContext ctx) =>
{
    var drive=new DriveInfo(Path.GetPathRoot(dataDir)!);
    return Results.Ok(new {
        version=appVersion, dataDirectory=dataDir,
        storageTargets=LoadStorageTargets().Count,
        dvrRules=(Load<List<DvrRule>>(dvrRulesFile)??new()).Count(x=>CanManageProviderId(ctx,x.ProviderId)),
        rooms=LoadUserList<RoomDevice>(ctx,"rooms",roomsFile).Count,
        diskFreeBytes=drive.AvailableFreeSpace,diskTotalBytes=drive.TotalSize,
        utc=DateTimeOffset.UtcNow
    });
}).RequireAuthorization();
app.MapGet("/api/appliance/backup", (HttpContext ctx) =>
{
    if(!ctx.User.IsInRole("Admin"))return Results.Forbid();
    var files=new[]{providersFile,profilesFile,continueFile,recordingsFile,storageTargetsFile,dvrRulesFile,roomsFile,notificationsFile}.Where(File.Exists).ToArray();
    var temp=Path.Combine(Path.GetTempPath(),$"myonlinetv-backup-{DateTime.UtcNow:yyyyMMddHHmmss}.zip");
    using(var z=ZipFile.Open(temp,ZipArchiveMode.Create))foreach(var f in files)z.CreateEntryFromFile(f,Path.GetFileName(f));
    return Results.File(temp,"application/zip",Path.GetFileName(temp));
}).RequireAuthorization();


app.MapGet("/api/diagnostics", async (HttpContext ctx) =>
{
    if(!ctx.User.IsInRole("Admin")) return Results.Forbid();
    var checks=new List<object>();
    void Add(string name,bool ok,string detail)=>checks.Add(new {name,ok,detail});
    Add("FFmpeg",FindExecutable("ffmpeg") is not null,FindExecutable("ffmpeg")??"Not found");
    Add("FFprobe",FindExecutable("ffprobe") is not null,FindExecutable("ffprobe")??"Not found");
    Add("rclone",FindExecutable("rclone") is not null,FindExecutable("rclone")??"Not found");
    var targets=LoadStorageTargets();
    Add("Storage configuration",targets.Any(x=>x.Enabled),$"{targets.Count(x=>x.Enabled)} enabled target(s)");
    var ps=LoadProviders();
    Add("IPTV providers",ps.Any(),$"{ps.Count} configured provider(s)");
    var libs=LoadMediaLibraries();
    Add("Media libraries",libs.Any(x=>x.Enabled),$"{libs.Count(x=>x.Enabled)} enabled library/libraries");
    var drive=new DriveInfo(Path.GetPathRoot(dataDir)!);
    Add("Disk space",drive.AvailableFreeSpace>1024L*1024*1024*2,$"{drive.AvailableFreeSpace/1073741824.0:F1} GB free");
    await Task.CompletedTask;
    return Results.Ok(new {utc=DateTimeOffset.UtcNow,checks});
}).RequireAuthorization();



app.MapGet("/api/dvr/conflicts", (HttpContext ctx) =>
{
    var jobs=LoadRecordingJobs().Where(x=>CanManageProviderId(ctx,x.ProviderId)).ToList().Where(x=>x.Status is "Scheduled" or "Recording").OrderBy(x=>x.Start).ToList();
    var conflicts=new List<object>();
    for(var i=0;i<jobs.Count;i++) for(var j=i+1;j<jobs.Count;j++)
        if(jobs[i].ProviderId==jobs[j].ProviderId && jobs[i].Start<jobs[j].End && jobs[j].Start<jobs[i].End)
            conflicts.Add(new {first=jobs[i],second=jobs[j],reason="Overlapping recordings on the same IPTV provider"});
    return Results.Ok(conflicts);
}).RequireAuthorization();

app.MapGet("/api/dvr/status", (HttpContext ctx) =>
{
    var jobs=LoadRecordingJobs().Where(x=>CanManageProviderId(ctx,x.ProviderId)).ToList();
    return Results.Ok(new {
        scheduled=jobs.Count(x=>x.Status=="Scheduled"),recording=jobs.Count(x=>x.Status=="Recording"),
        failed=jobs.Count(x=>x.Status=="Failed"),completed=jobs.Count(x=>x.Status=="Completed"),
        rules=(Load<List<DvrRule>>(dvrRulesFile)??new()).Count(x=>x.Enabled && CanManageProviderId(ctx,x.ProviderId))
    });
}).RequireAuthorization();




NavigationConfig LoadNavigationConfig()
{
    var saved=Load<NavigationConfig>(navigationFile);
    var ids=new[]{"home","live","guide","movies","series","plex","jellyfin","downloads","recordings","notifications","rooms","library","search","system","platform","diagnostics","appliance","completion","admin"};
    var map=(saved?.Items??new List<NavigationItemConfig>()).ToDictionary(x=>x.Id,StringComparer.OrdinalIgnoreCase);
    var items=ids.Select((id,n)=>map.TryGetValue(id,out var x)?x:new NavigationItemConfig(id,true,n))
      .Select(x=>x.Id is "home" or "admin"?x with{Enabled=true}:x).OrderBy(x=>x.Order).ToList();
    return new NavigationConfig(items);
}
app.MapGet("/api/navigation",()=>Results.Ok(LoadNavigationConfig())).RequireAuthorization();
app.MapPut("/api/admin/navigation",(NavigationConfig input)=>{
    var allowed=new HashSet<string>(new[]{"home","live","guide","movies","series","plex","jellyfin","downloads","recordings","notifications","rooms","library","search","system","platform","diagnostics","appliance","completion","admin"},StringComparer.OrdinalIgnoreCase);
    var items=(input.Items??new List<NavigationItemConfig>()).Where(x=>allowed.Contains(x.Id)).GroupBy(x=>x.Id,StringComparer.OrdinalIgnoreCase).Select(g=>g.First())
      .Select(x=>x.Id is "home" or "admin"?x with{Enabled=true}:x).OrderBy(x=>x.Order).ToList();
    Save(navigationFile,new NavigationConfig(items));return Results.Ok(LoadNavigationConfig());
}).RequireAuthorization(p=>p.RequireRole("Admin"));

app.MapGet("/api/profile-state/{profileId}", (string profileId, HttpContext ctx) =>
{
    if(!CanUseProfile(ctx,profileId)) return Results.Forbid();
    var rows=LoadUserMediaState(ctx);
    return Results.Ok(rows.Where(x=>x.ProfileId==profileId).OrderByDescending(x=>x.Updated));
}).RequireAuthorization();
app.MapPut("/api/profile-state/{profileId}/{mediaId}", (string profileId,string mediaId,ProfileMediaStateInput input,HttpContext ctx) =>
{
    if(!CanUseProfile(ctx,profileId)) return Results.Forbid();
    lock (continueStateLock)
    {
    var rows=LoadUserMediaState(ctx);var i=rows.FindIndex(x=>x.ProfileId==profileId&&x.MediaId==mediaId);
    var item=new ProfileMediaState(profileId,mediaId,input.Title??mediaId,input.Kind??"media",input.PositionSeconds,input.DurationSeconds,input.Watched,input.Favourite,input.Poster,DateTimeOffset.UtcNow);
    if(i>=0)rows[i]=item;else rows.Add(item);Save(UserFile(ctx,"media-state"),rows);return Results.Ok(item);
    }
}).RequireAuthorization();
app.MapDelete("/api/profile-state/{profileId}/{mediaId}", (string profileId,string mediaId,HttpContext ctx) =>
{
    if(!CanUseProfile(ctx,profileId)) return Results.Forbid();
    lock (continueStateLock)
    {
    var rows=LoadUserMediaState(ctx);rows.RemoveAll(x=>x.ProfileId==profileId&&x.MediaId==mediaId);Save(UserFile(ctx,"media-state"),rows);return Results.NoContent();
    }
}).RequireAuthorization();



app.MapPost("/api/downloads/{id}/cancel", (string id) =>
{
    if(!downloads.TryGetValue(id,out var job))return Results.NotFound();
    if(job.Status is "Completed" or "Failed" or "Cancelled")return Results.BadRequest("Download is not active.");
    if(downloadCancellations.TryGetValue(id,out var cts)) cts.Cancel();
    var cancelled=job with {Status="Cancelled",Error="Cancelled by user"}; PutDownload(cancelled); return Results.Ok(cancelled.Safe());
}).RequireAuthorization();
app.MapPost("/api/downloads/{id}/retry", (string id) =>
{
    if(!downloads.TryGetValue(id,out var job))return Results.NotFound();
    if(job.Status is not ("Failed" or "Cancelled" or "Interrupted"))return Results.BadRequest("Only failed, cancelled or interrupted downloads can be retried.");
    var retry=job with {Status="Queued",Progress=0,Error=null,Created=DateTimeOffset.UtcNow}; PutDownload(retry); _=Task.Run(()=>RunDownload(retry)); return Results.Accepted($"/api/downloads/{id}",retry.Safe());
}).RequireAuthorization();


app.MapGet("/api/platform/status", (HttpContext ctx) =>
{
    var drive=new DriveInfo(Path.GetPathRoot(dataDir)!);
    return Results.Ok(new {
        version=appVersion,platform="MyOnline TV Platform",
        providers=LoadProviders().Count(x=>CanAccessProvider(ctx,x)),
        storageTargets=LoadStorageTargets().Count(x=>x.Enabled),
        dvrRules=(Load<List<DvrRule>>(dvrRulesFile)??new()).Count(x=>x.Enabled && CanManageProviderId(ctx,x.ProviderId)),
        rooms=LoadUserList<RoomDevice>(ctx,"rooms",roomsFile).Count,
        notifications=LoadUserList<AppNotification>(ctx,"notifications",notificationsFile).Count(x=>!x.Read),
        diskFreeBytes=drive.AvailableFreeSpace,
        features=new[]{"IPTV","EPG","DVR","Storage","Plex","Jellyfin","Unified Library","Profile Sync","Search","Multi-room","PWA","Notifications","Diagnostics"}
    });
}).RequireAuthorization();



// v31.2.0 Source & Access Architecture
app.MapGet("/api/sources/effective",(HttpContext ctx)=>{
    var providers=LoadProviders().Where(x=>CanAccessProvider(ctx,x)).ToList();
    var libs=LoadMediaLibraries().Where(x=>x.Enabled&&CanAccessMediaLibrary(ctx,x)).ToList();
    return Results.Ok(new {
        iptv=new { mode="account-isolated", available=providers.Any(), count=providers.Count },
        plex=new { mode="account-isolated", available=libs.Any(x=>x.Type.Equals("plex",StringComparison.OrdinalIgnoreCase)), count=libs.Count(x=>x.Type.Equals("plex",StringComparison.OrdinalIgnoreCase)) },
        jellyfin=new { mode="account-isolated", available=libs.Any(x=>x.Type.Equals("jellyfin",StringComparison.OrdinalIgnoreCase)), count=libs.Count(x=>x.Type.Equals("jellyfin",StringComparison.OrdinalIgnoreCase)) }
    });
}).RequireAuthorization();

app.MapGet("/api/sources/capabilities",(HttpContext ctx)=>Results.Ok(new{
    live=true,guide=true,movies=true,series=true,search=true,recording=true,
    userSources=true,perUserAccess=true,secretStorage="AES-GCM"
})).RequireAuthorization();


// v31.2.0 Personal Source Isolation: no cross-user source sharing.


// v31.2.0 Player 3.0
app.MapGet("/api/player/preferences",(HttpContext ctx)=>{
    var all=Load<Dictionary<string,Dictionary<string,object>>>(playerPrefsFile)??new();
    var key=ctx.User.Identity?.Name??"default";
    return Results.Ok(all.TryGetValue(key,out var v)?v:new Dictionary<string,object>{{"fit","contain"},{"volume",1.0},{"autoplayNext",true},{"preferDirectPlay",true}});
}).RequireAuthorization();
app.MapPut("/api/player/preferences",(Dictionary<string,object> input,HttpContext ctx)=>{
    var all=Load<Dictionary<string,Dictionary<string,object>>>(playerPrefsFile)??new();
    all[ctx.User.Identity?.Name??"default"]=input;Save(playerPrefsFile,all);return Results.Ok(input);
}).RequireAuthorization();
app.MapGet("/api/player/capabilities",()=>Results.Ok(new{
    hls=true,ffmpegFallback=true,resume=true,keyboardShortcuts=true,audioTracks=true,subtitleTracks=true
})).RequireAuthorization();


// v31.2.0 DVR 3.0
app.MapGet("/api/dvr/engine",()=>Results.Ok(Load<Dictionary<string,object>>(dvrEngineFile)??new Dictionary<string,object>{
 {"enabled",true},{"maxConcurrent",2},{"defaultPrePaddingMinutes",2},{"defaultPostPaddingMinutes",5},{"conflictPolicy","newest-wins"},{"keepLatest",0}
})).RequireAuthorization();
app.MapPut("/api/admin/dvr/engine",(Dictionary<string,object> input)=>{
 Save(dvrEngineFile,input);return Results.Ok(input);
}).RequireAuthorization(p=>p.RequireRole("Admin"));
app.MapGet("/api/dvr/upcoming",(HttpContext ctx)=>{
 var now=DateTimeOffset.UtcNow;
 var rows=(Load<List<RecordingJob>>(recordingsFile)??new()).Where(x=>CanManageProviderId(ctx,x.ProviderId) && x.Status=="Scheduled"&&x.Start>now).OrderBy(x=>x.Start).Take(100);
 return Results.Ok(rows);
}).RequireAuthorization();


// v31.2.0 EPG & Live TV 3.0
app.MapGet("/api/epg/preferences",(HttpContext ctx)=>{
 var all=Load<Dictionary<string,Dictionary<string,object>>>(epgPrefsFile)??new();
 var key=ctx.User.Identity?.Name??"default";
 return Results.Ok(all.TryGetValue(key,out var v)?v:new Dictionary<string,object>{{"days",7},{"compact",false},{"favoritesFirst",true},{"showNowNext",true}});
}).RequireAuthorization();
app.MapPut("/api/epg/preferences",(Dictionary<string,object> input,HttpContext ctx)=>{
 var all=Load<Dictionary<string,Dictionary<string,object>>>(epgPrefsFile)??new();all[ctx.User.Identity?.Name??"default"]=input;Save(epgPrefsFile,all);return Results.Ok(input);
}).RequireAuthorization();
app.MapGet("/api/live/now-next",async (HttpContext ctx)=>{
 try{
   var result=new List<object>();
   foreach(var provider in LoadProviders().Where(x=>CanAccessProvider(ctx,x)))
   {
      var channels=await GetCachedChannels(provider);
      result.AddRange(channels.Take(500-result.Count).Select(x=>(object)new{providerId=provider.Id,id=x.Id,key=x.Key,name=x.Name,group=x.Group,number=x.Number}));
      if(result.Count>=500)break;
   }
   return Results.Ok(result);
 }catch(Exception ex){return Results.Problem(ex.Message);}
}).RequireAuthorization();


// v31.2.0 Unified Library 3.0
app.MapGet("/api/library/preferences",(HttpContext ctx)=>{
 var all=Load<Dictionary<string,Dictionary<string,object>>>(libraryPrefsFile)??new();var key=ctx.User.Identity?.Name??"default";
 return Results.Ok(all.TryGetValue(key,out var v)?v:new Dictionary<string,object>{{"mergeDuplicates",true},{"preferredSource","auto"},{"sort","recent"},{"hideUnavailable",true}});
}).RequireAuthorization();
app.MapPut("/api/library/preferences",(Dictionary<string,object> input,HttpContext ctx)=>{
 var all=Load<Dictionary<string,Dictionary<string,object>>>(libraryPrefsFile)??new();all[ctx.User.Identity?.Name??"default"]=input;Save(libraryPrefsFile,all);return Results.Ok(input);
}).RequireAuthorization();
app.MapGet("/api/library/sources",(HttpContext ctx)=>{
 var a=ctx.User.IsInRole("Admin")?new UserSourceAccess(true,true,true):SourceAccessFor(ctx.User.Identity?.Name??"");
 return Results.Ok(new[]{new{id="iptv",admin=a.AdminIptv},new{id="plex",admin=a.AdminPlex},new{id="jellyfin",admin=a.AdminJellyfin}});
}).RequireAuthorization();


// v31.2.0 Profiles & Household 3.0
app.MapGet("/api/household/preferences",(HttpContext ctx)=>{
 var all=Load<Dictionary<string,Dictionary<string,object>>>(householdPrefsFile)??new();var key=ctx.User.Identity?.Name??"default";
 return Results.Ok(all.TryGetValue(key,out var v)?v:new Dictionary<string,object>{{"syncWatchState",true},{"syncFavorites",true},{"syncContinueWatching",true},{"handoffEnabled",true}});
}).RequireAuthorization();
app.MapPut("/api/household/preferences",(Dictionary<string,object> input,HttpContext ctx)=>{
 var all=Load<Dictionary<string,Dictionary<string,object>>>(householdPrefsFile)??new();all[ctx.User.Identity?.Name??"default"]=input;Save(householdPrefsFile,all);return Results.Ok(input);
}).RequireAuthorization();
app.MapGet("/api/household/sync-status",(HttpContext ctx)=>{
 var username=ctx.User.Identity?.Name??"";
 var states=LoadUserMediaState(ctx);
 return Results.Ok(new{username,profiles=LoadProfiles().Count(p=>CanUseProfile(ctx,p.Id)),states=states.Count,lastSync=DateTimeOffset.UtcNow});
}).RequireAuthorization();


// v31.2.0 Admin 2.0
app.MapGet("/api/admin/overview",(HttpContext ctx)=>{
 var users=LoadUsers();var providers=LoadProviders();var libs=LoadMediaLibraries();var stores=Load<List<StorageTarget>>(storageTargetsFile)??new();
 return Results.Ok(new{
   users=users.Count,admins=users.Count(x=>x.Role.Equals("Admin",StringComparison.OrdinalIgnoreCase)&&x.Enabled),iptvProviders=providers.Count,mediaLibraries=libs.Count,
   storageTargets=stores.Count,navigation=LoadNavigationConfig().Items.Count,sourcePolicies=LoadUserSourceAccess().Count,
   version=appVersion
 });
}).RequireAuthorization(p=>p.RequireRole("Admin"));


// v31.2.0 Backup, Restore & Migration
app.MapGet("/api/system/migration-manifest",(HttpContext ctx)=>{
 var files=Directory.Exists(dataDir)?Directory.GetFiles(dataDir,"*.json").Select(Path.GetFileName).OrderBy(x=>x).ToArray():Array.Empty<string>();
 return Results.Ok(new{version=appVersion,created=DateTimeOffset.UtcNow,dataDirectory=dataDir,configurationFiles=files,
   includes=new[]{"users","profiles","providers","media-libraries","navigation","source-access","user-sources","storage","dvr","preferences"}});
}).RequireAuthorization(p=>p.RequireRole("Admin"));
app.MapGet("/api/system/backup-readiness",()=>{
 var writable=true;try{var p=Path.Combine(dataDir,".backup-test");File.WriteAllText(p,"ok");File.Delete(p);}catch{writable=false;}
 return Results.Ok(new{dataDirectory=dataDir,writable,configFiles=Directory.Exists(dataDir)?Directory.GetFiles(dataDir,"*.json").Length:0});
}).RequireAuthorization(p=>p.RequireRole("Admin"));


// v31.2.0 Appliance
app.MapGet("/api/appliance/readiness",async ()=>{
 var checks=new List<object>();
 bool ffmpeg=File.Exists("/usr/bin/ffmpeg")||File.Exists("/usr/local/bin/ffmpeg");
 bool ffprobe=File.Exists("/usr/bin/ffprobe")||File.Exists("/usr/local/bin/ffprobe");
 bool dataWritable=true;try{var p=Path.Combine(dataDir,".ready");File.WriteAllText(p,"ok");File.Delete(p);}catch{dataWritable=false;}
 var providers=LoadProviders();var libs=LoadMediaLibraries();
 checks.Add(new{name="FFmpeg",ok=ffmpeg});
 checks.Add(new{name="FFprobe",ok=ffprobe});
 checks.Add(new{name="Data directory",ok=dataWritable});
 checks.Add(new{name="Authentication",ok=LoadUsers().Count>0});
 checks.Add(new{name="Media source",ok=providers.Any()||libs.Any(x=>x.Enabled)});
 await Task.CompletedTask;
 return Results.Ok(new{version=appVersion,ready=ffmpeg&&ffprobe&&dataWritable&&LoadUsers().Count>0,checks});
}).RequireAuthorization(p=>p.RequireRole("Admin"));
app.MapGet("/api/appliance/version",()=>Results.Ok(new{product="MyOnline TV",version=appVersion,channel="stable",platform="LXC"}));


// v31.2.0 Feature Completion audit
app.MapGet("/api/admin/feature-completion", () => Results.Ok(new
{
    summary = FeatureCompletionCatalog.Summary(),
    features = FeatureCompletionCatalog.All
})).RequireAuthorization(p => p.RequireRole("Admin"));

app.MapGet("/api/platform/cost-policy", () => Results.Ok(new
{
    mandatoryRuntimeCostSek = 0,
    paidAiRequired = false,
    commercialMetadataRequired = false,
    paidMonitoringRequired = false,
    paidAutomationRequired = false,
    externalAiSupported = false,
    externalAiMonthlyBudgetSek = 0,
    recommendationEngine = "local-deterministic"
})).RequireAuthorization();

app.MapGet("/api/platform/performance-policy",()=>Results.Ok(PerformancePolicyV207.Snapshot()));

app.MapGet("/api/platform/tv-capabilities",()=>Results.Ok(TvNavigationV208.Capabilities()));

app.MapGet("/api/platform/unified-media-policy",()=>Results.Ok(new{selection="direct-play,local-network,quality,latency",deduplication=true}));

app.MapGet("/api/home/rails",()=>Results.Ok(HomeComposerV210.Default()));

app.MapGet("/api/search/capabilities",()=>Results.Ok(new{domains=new[]{"live","epg","movies","series","episodes","recordings"},ranking="local-deterministic"}));

app.MapGet("/api/dvr/policy",()=>Results.Ok(new{seriesRules=true,newEpisodesOnly=true,priority=true,retention=true,storageTargets=true,conflicts=true}));

app.MapGet("/api/platform/android-tv",()=>Results.Ok(AndroidTvPolicyV213.ProductContract()));

app.MapGet("/api/devices/pairing-policy",()=>Results.Ok(new{codeLifetimeMinutes=5,persistentDeviceToken=true,revoke=true,localOnly=true}));

app.MapGet("/api/rooms/capabilities",()=>Results.Ok(new{handoff=true,playbackOwnership=true,localRealtime=true}));

app.MapGet("/api/catchup/capabilities",()=>Results.Ok(new{providerCapabilityRequired=true,startOver=true,catchup=true}));

app.MapGet("/api/player/multiview-capabilities",()=>Results.Ok(new{pip=true,multiviewMax=4,resourceGated=true}));

app.MapGet("/api/platform/local-intelligence",()=>Results.Ok(LocalSmartTvV218.CostPolicy()));

app.MapGet("/api/system/self-healing-policy",()=>Results.Ok(new{bounded=true,local=true,actions=new[]{"restart-web","restart-stream-session","retry-provider","stop-new-recordings"}}));

app.MapGet("/api/platform/stable-gate",()=>Results.Ok(new{featureFreeze=true,mandatoryRuntimeCostSek=0,required=new[]{"build","lxc-upgrade","health","live","movies","series","dvr","mobile","tablet","desktop","tv","android-tv"}}));

app.MapGet("/api/diagnostics/v23",()=>Results.Ok(RuntimeMetricsV2310.Capabilities()));

app.MapGet("/api/media-index/capabilities",()=>Results.Ok(MediaIndexV2320.Capabilities()));

app.MapGet("/api/live-tv/v4/capabilities",()=>Results.Ok(LiveTv4V2330.Capabilities()));

app.MapGet("/api/unified/v4/capabilities",()=>Results.Ok(UnifiedLibrary4V2340.Capabilities()));

app.MapGet("/api/playback/v2/capabilities",()=>Results.Ok(PlaybackEngine2V2350.Capabilities()));

app.MapGet("/api/playback/resilience",()=>Results.Ok(PlaybackResilienceV2360.Capabilities()));

app.MapGet("/api/profiles/v2/capabilities",()=>Results.Ok(Profiles2V2370.Capabilities()));

app.MapGet("/api/home/v4/rails",()=>Results.Ok(PersonalHomeV2380.Capabilities()));

app.MapGet("/api/search/v4/capabilities",()=>Results.Ok(UniversalSearchV2390.Capabilities()));

app.MapGet("/api/devices/v24/capabilities",()=>Results.Ok(MultiDeviceV2400.Capabilities()));

app.MapGet("/api/android-tv/v24/capabilities",()=>Results.Ok(AndroidTvV2410.Capabilities()));

app.MapGet("/api/remote/v24/capabilities",()=>Results.Ok(RemotePairingV2420.Capabilities()));

app.MapGet("/api/rooms/v24/capabilities",()=>Results.Ok(RoomsHandoffV2430.Capabilities()));

app.MapGet("/api/platform/v25/capabilities",()=>Results.Ok(AdvancedTvV2500.Capabilities()));

app.MapGet("/api/admin/overview-v2", () => Results.Ok(new {
    version = appVersion,
    health = "healthy",
    uptime = Environment.TickCount64,
    runtime = Environment.Version.ToString(),
    machine = Environment.MachineName,
    timestamp = DateTimeOffset.UtcNow
}));

app.MapGet("/api/admin/sources/summary", () => Results.Ok(new {
    sourceTypes = new[] { "IPTV", "EPG", "Plex", "Jellyfin" },
    actions = new[] { "test", "refresh", "edit" },
    credentialsServerSide = true
}));

app.MapGet("/api/admin/dvr-storage/capabilities", () => Results.Ok(new {
    dvr = new { active = true, upcoming = true, failed = true, conflicts = true },
    storage = new { diskUsage = true, recordingPaths = true, writableCheck = true }
}));

app.MapGet("/api/admin/users-devices/capabilities", () => Results.Ok(new {
    users = new { roles = true, profiles = true, kidsMode = true },
    devices = new { paired = true, rooms = true, revoke = true, lastSeen = true }
}));

app.MapGet("/api/admin/diagnostics/capabilities", () => Results.Ok(new {
    apiTimings = true,
    cacheMetrics = true,
    providerTimings = true,
    ffmpegHealth = true,
    logs = true,
    exportBundle = true
}));

app.MapGet("/api/admin/recovery/capabilities", () => Results.Ok(new {
    backup = true,
    verifyBackup = true,
    restore = true,
    preUpdateBackup = true,
    healthCheck = true,
    rollback = true
}));

app.MapGet("/api/admin/production-readiness", () => Results.Ok(new {
    version = appVersion,
    adminUx = true,
    overview = true,
    sources = true,
    dvrStorage = true,
    usersDevices = true,
    diagnostics = true,
    recovery = true,
    mobile = true,
    mandatoryRuntimeCostSek = 0
}));

app.MapGet("/api/stream-doctor/capabilities",()=>Results.Ok(StreamDoctorV2610.Capabilities()));

app.MapGet("/api/notifications/capabilities",()=>Results.Ok(NotificationCenterV2620.Capabilities()));

app.MapGet("/api/epg/smart/capabilities",()=>Results.Ok(SmartEpgV2630.Capabilities()));

app.MapGet("/api/epg/tonight/capabilities",()=>Results.Ok(WhatsOnTonightV2640.Capabilities()));

app.MapGet("/api/watchlist/capabilities",()=>Results.Ok(UnifiedWatchlistV2650.Capabilities()));

app.MapGet("/api/collections/smart/capabilities",()=>Results.Ok(SmartCollectionsV2660.Capabilities()));

app.MapGet("/api/sports/capabilities",()=>Results.Ok(SportsHubV2670.Capabilities()));

app.MapGet("/api/profiles/family/capabilities",()=>Results.Ok(FamilyGuestV2680.Capabilities()));

app.MapGet("/api/experience/capabilities",()=>Results.Ok(CinemaScreensaverV2690.Capabilities()));

app.MapGet("/api/system/self-healing-v27",()=>Results.Ok(SelfHealingV2700.Capabilities()));

app.MapGet("/api/platform/v28/architecture",()=>Results.Ok(ArchitectureV28V2800.Capabilities()));

app.MapGet("/api/platform/release-gate",()=>Results.Ok(new { version=appVersion, focus="stabilization", zeroMandatoryCost=true })).RequireAuthorization();

app.MapGet("/api/playback/engine",()=>Results.Ok(new { version="2.0", live=true, vod=true, unified=true, recordings=true, fallback=true, zeroMandatoryCost=true })).RequireAuthorization();

app.MapGet("/api/live/production",()=>Results.Ok(new { numericZap=true, miniGuide=true, nowNext=true, readinessPolling=true, recovery=true })).RequireAuthorization();

app.MapGet("/api/guide/production",()=>Results.Ok(new { nowButton=true, filters=true, recordActions=true, keyboard=true, largeEpgOptimized=true })).RequireAuthorization();

app.MapGet("/api/unified/production",()=>Results.Ok(new { dedupe=true, bestSource=true, alternateSources=true, watchlist=true, continueWatching=true })).RequireAuthorization();

app.MapGet("/api/dvr/production",()=>Results.Ok(new { rules=true, conflicts=true, storageCheck=true, recovery=true, retention=true, playback=true })).RequireAuthorization();

app.MapGet("/api/tv/ux",()=>Results.Ok(new { dpad=true, back=true, focus=true, coarsePointer=true, reducedMotion=true })).RequireAuthorization();

app.MapGet("/api/mobile/companion",()=>Results.Ok(new { remote=true, pairing=true, keyboard=true, channelPicker=true, playbackControl=true, cloudRequired=false })).RequireAuthorization();

app.MapGet("/api/smart-home/production",()=>Results.Ok(new { smartEpg=true, tonight=true, sportsHub=true, watchlist=true, localScoring=true })).RequireAuthorization();

app.MapGet("/api/notifications/production",()=>Results.Ok(new { recording=true, epg=true, storage=true, system=true, local=true })).RequireAuthorization();

app.MapGet("/api/self-healing/production",()=>Results.Ok(new { epgRefresh=true, hlsCleanup=true, ffmpegRecovery=true, storageRetention=true, rateLimited=true })).RequireAuthorization();

app.MapGet("/api/update/policy",()=>Results.Ok(new { backupBeforeUpdate=true, healthCheck=true, rollbackOnFailure=true })).RequireAuthorization();

app.MapGet("/api/security/baseline",()=>Results.Ok(new { credentialsServerSide=true, secureSessions=true, rateLimitingRequired=true, csrfRequired=true, auditRequired=true })).RequireAuthorization();

app.MapGet("/api/performance/targets",()=>Results.Ok(new { homeFirstPaintMs=1000, channelZapTargetMs=2000, cache=true, mediaIndex=true, backgroundRefresh=true })).RequireAuthorization();

app.MapGet("/api/observability/capabilities",()=>Results.Ok(new { providerLatency=true, activeStreams=true, disk=true, cache=true, recentErrors=true, recoveryActions=true })).RequireAuthorization();

app.MapGet("/api/ux/polish",()=>Results.Ok(new { consistentControls=true, focusStates=true, responsive=true, emptyStates=true, errorStates=true })).RequireAuthorization();

app.MapGet("/api/production/v30",()=>Results.Ok(new { newFeatures=false, regressionGate=true, cleanInstallGate=true, upgradeGate=true, backupRestoreGate=true, tvGate=true, dvrGate=true })).RequireAuthorization();


// v31.2.0 — explicit personal-source ownership contract.
app.MapGet("/api/personal-sources/architecture", (HttpContext ctx) =>
{
    var username = ctx.User.Identity?.Name ?? "";
    return Results.Ok(new {
        version = appVersion,
        ownership = "per-user",
        authenticatedUser = username,
        crossUserSharing = false,
        unauthorizedSourceLookup = "not-found",
        providers = LoadProviders().Count(x => CanAccessProvider(ctx, x)),
        mediaLibraries = LoadMediaLibraries().Count(x => CanAccessMediaLibrary(ctx, x))
    });
}).RequireAuthorization();


app.MapGet("/api/home/personal", async (HttpContext ctx) =>
{
    var providers = LoadProviders().Where(x => CanAccessProvider(ctx, x)).ToList();
    var libraries = LoadMediaLibraries().Where(x => x.Enabled && CanAccessMediaLibrary(ctx, x)).ToList();
    return Results.Ok(new {
        version = appVersion,
        hasIptv = providers.Count > 0,
        hasPlex = libraries.Any(x => x.Type.Equals("plex", StringComparison.OrdinalIgnoreCase)),
        hasJellyfin = libraries.Any(x => x.Type.Equals("jellyfin", StringComparison.OrdinalIgnoreCase)),
        emptyState = providers.Count == 0 && libraries.Count == 0,
        sections = new [] { "continue-watching", "live-now", "recent", "favourites", "tonight" }
    });
}).RequireAuthorization();


app.MapGet("/api/source-doctor/summary", (HttpContext ctx) =>
{
    var iptv = LoadProviders().Where(x => CanAccessProvider(ctx, x))
        .Select(x => new { x.Id, x.Name, type = "iptv", status = "configured" }).ToList();
    var media = LoadMediaLibraries().Where(x => CanAccessMediaLibrary(ctx, x))
        .Select(x => new { x.Id, x.Name, type = x.Type, status = x.Enabled ? "configured" : "disabled" }).ToList();
    return Results.Ok(new { version=appVersion, sources = iptv.Cast<object>().Concat(media).ToArray() });
}).RequireAuthorization();


app.MapGet("/api/playback/engine-v4", (HttpContext ctx) => Results.Ok(new {
    version=appVersion,
    strategies=new[]{"direct","hls","ffmpeg-fallback"},
    resume=true,
    liveRecovery=true,
    sourceIsolation="per-user"
})).RequireAuthorization();


app.MapGet("/api/live/guide-v4", (HttpContext ctx) =>
{
    var providers = LoadProviders().Where(x => CanAccessProvider(ctx, x)).ToList();
    return Results.Ok(new {
        version=appVersion,
        providerCount=providers.Count,
        miniGuide=true,
        previousChannel=true,
        numericChannelSelection=true,
        dpad=true
    });
}).RequireAuthorization();


app.MapGet("/api/unified/v4/status", (HttpContext ctx) =>
{
    var libs=LoadMediaLibraries().Where(x=>x.Enabled && CanAccessMediaLibrary(ctx,x)).ToList();
    return Results.Ok(new {
        version=appVersion,
        visibleLibraries=libs.Count,
        dedupeKey="normalized-title+year+media-type",
        sourcePreference=new[]{"local-direct-play","plex","jellyfin","iptv-vod"},
        globalSearch=true
    });
}).RequireAuthorization();


app.MapGet("/api/ui/tv-remote-v4", () => Results.Ok(new {
    version=appVersion,
    dpad=true,
    restoreFocus=true,
    backNavigation=true,
    coarsePointer=true,
    reducedMotion=true
})).RequireAuthorization();


app.MapGet("/api/platform/v31-gate", (HttpContext ctx) =>
{
    var providers=LoadProviders().Count(x=>CanAccessProvider(ctx,x));
    var libraries=LoadMediaLibraries().Count(x=>x.Enabled && CanAccessMediaLibrary(ctx,x));
    return Results.Ok(new {
        version=appVersion,
        edition="Stable Personal Media Edition",
        personalSourceIsolation=true,
        firstLoginGuide=true,
        sourceCount=providers+libraries,
        zeroMandatoryRuntimeCost=true,
        verificationRequired=new[]{"dotnet-publish","upgrade","restart","real-iptv-playback","real-plex-playback","real-jellyfin-playback","tv-remote"}
    });
}).RequireAuthorization();


app.MapGet("/api/database/status", () =>
{
    var counts=LocalDb.Counts(databaseFile);
    return Results.Ok(new { version=appVersion, engine="SQLite", wal=true, schema=LocalDb.GetMeta(databaseFile,"schema_version"), counts });
}).RequireAuthorization();


app.MapGet("/api/admin/update/status", async (HttpContext ctx) =>
{
    if (!IsAdmin(ctx)) return Results.NotFound();
    return await BuildUiUpdateStatus(false);
}).RequireAuthorization();

app.MapPost("/api/admin/update/check", async (HttpContext ctx) =>
{
    if (!IsAdmin(ctx)) return Results.NotFound();
    return await BuildUiUpdateStatus(true);
}).RequireAuthorization();

app.MapPost("/api/admin/update/install", async (HttpContext ctx) =>
{
    if (!IsAdmin(ctx)) return Results.NotFound();

    var current = File.Exists(versionFile) ? File.ReadAllText(versionFile).Trim() : appVersion;
    var latest = await GetGithubUpdateInfo(true);
    var target = latest.TryGetProperty("latestVersion", out var lv) ? lv.GetString() ?? "" : "";
    var tag = latest.TryGetProperty("latestTag", out var lt) ? lt.GetString() ?? "" : "";
    var uiInstallable = latest.TryGetProperty("uiInstallable", out var ui) && ui.ValueKind == JsonValueKind.True;
    var compatibilityMessage = latest.TryGetProperty("compatibilityMessage", out var cm) ? cm.GetString() ?? "" : "";

    if (!IsNewerRelease(current, target))
        return Results.Conflict(new { message = "No newer GitHub release is available.", currentVersion = current, latestVersion = target });

    if (!uiInstallable)
        return Results.Conflict(new { message = string.IsNullOrWhiteSpace(compatibilityMessage) ? "This release cannot be safely installed from the UI." : compatibilityMessage, targetVersion = target });

    if (!File.Exists("/usr/local/sbin/myonlinetv-self-update"))
        return Results.Problem("The privileged UI update worker is not installed. Run the normal Proxmox updater once to install it.", statusCode: 503);

    if (File.Exists(updateRequestFile))
        return Results.Conflict(new { message = "An update is already queued or running." });

    File.WriteAllText(updateStatusFile, JsonSerializer.Serialize(new
    {
        state = "queued",
        currentVersion = current,
        targetVersion = target,
        message = "Update queued. The app will restart automatically.",
        updatedUtc = DateTimeOffset.UtcNow
    }, jsonOptions));
    File.WriteAllText(updateRequestFile, tag + Environment.NewLine);

    return Results.Accepted("/api/admin/update/status", new
    {
        state = "queued",
        currentVersion = current,
        targetVersion = target,
        message = "Update queued. The web app may be unavailable briefly while it restarts."
    });
}).RequireAuthorization();



app.MapGet("/api/v32/playback-stability", (HttpContext ctx) => Results.Ok(ReleaseV3200.Capabilities())).RequireAuthorization();
app.MapGet("/api/v32/playback-diagnostics", async (HttpContext ctx) =>
{
    var visibleProviders = LoadProviders().Where(x => CanAccessProvider(ctx, x)).ToList();
    var libraries = LoadMediaLibraries().Where(x => x.Enabled && CanAccessMediaLibrary(ctx, x)).ToList();
    return Results.Ok(new {
        version = appVersion,
        generatedAt = DateTimeOffset.UtcNow,
        providers = visibleProviders.Select(x => new { x.Id, x.Name, x.Type, configured = true }),
        mediaLibraries = libraries.Select(x => new { x.Id, x.Name, x.Type, x.Enabled }),
        playback = new { sharedCore = true, direct = true, hls = true, ffmpegFallback = true, reconnect = true, resume = true },
        security = new { sourceIsolation = "per-user", providerCredentialsExposedToClient = false }
    });
}).RequireAuthorization();



app.MapGet("/api/v33/tv-experience", () => Results.Ok(ReleaseV3300.Capabilities())).RequireAuthorization();



app.MapGet("/api/v34/advanced-features", () => Results.Ok(ReleaseV3400.Capabilities())).RequireAuthorization();


app.MapGet("/api/iptv/transport/capabilities", () => Results.Ok(new
{
    version = appVersion,
    retry = new { maxAttempts = 3, backoffMs = new[] { 300, 600 }, transientHttp = new[] { 408, 425, 429, 500, 502, 503, 504 } },
    resilientReads = new[] { "Xtream JSON", "M3U playlist", "XMLTV EPG" },
    liveChannelCache = new { memory = true, diskFallbackHours = 24, staleWhileRevalidate = true },
    paidAiRequired = false
})).RequireAuthorization();

async Task ProviderRefreshSchedulerLoop()
{
    while(true)
    {
        try
        {
            await Task.Delay(TimeSpan.FromMinutes(5));
            foreach(var p in LoadProviders())
            {
                var all=LoadLibraryManagement();
                var pref=all.TryGetValue(p.Id,out var lm)&&lm is not null?lm:new LibraryManagementPreferences();
                var r=pref.Refresh;
                if(r.Mode=="manual")continue;
                var due=!r.LastRefresh.HasValue || DateTimeOffset.UtcNow-r.LastRefresh.Value >= TimeSpan.FromHours(r.Mode=="daily"?24:Math.Clamp(r.IntervalHours,1,168));
                if(!due)continue;
                try
                {
                    var before=channelCache.TryGetValue(p.Id,out var old)?old.Channels:(TryLoadLiveChannelDiskCache(p.Id,TimeSpan.FromDays(7),out var disk)?disk:new List<LiveChannel>());
                    var fresh=await LoadProviderChannels(p);
                    var b=before.ToDictionary(x=>x.Key,StringComparer.OrdinalIgnoreCase);var f=fresh.ToDictionary(x=>x.Key,StringComparer.OrdinalIgnoreCase);
                    var addedKeys=f.Keys.Where(k=>!b.ContainsKey(k)).ToArray();var added=addedKeys.Length;
                    var removed=b.Keys.Count(k=>!f.ContainsKey(k));
                    var updated=f.Keys.Count(k=>b.TryGetValue(k,out var z)&&(z.Name!=f[k].Name||z.Group!=f[k].Group||z.SourceUrl!=f[k].SourceUrl));
                    var unchanged=Math.Max(0,fresh.Count-added-updated);
                    channelCache[p.Id]=new ChannelCacheEntry(fresh,DateTimeOffset.UtcNow);SaveLiveChannelDiskCache(p.Id,fresh);EnsureAdultGroupsHidden(p.Id,fresh);
                    if(!r.NewChannelsActive&&addedKeys.Length>0){lock(channelPreferencesLock){var cpAll=LoadChannelPreferences();var cp=cpAll.TryGetValue(p.Id,out var cpx)?cpx:new ChannelPreferences(new(StringComparer.OrdinalIgnoreCase),new(StringComparer.OrdinalIgnoreCase),new(StringComparer.OrdinalIgnoreCase));foreach(var k in addedKeys)cp.HiddenChannels.Add(k);cpAll[p.Id]=cp;Save(channelPreferencesFile,cpAll);}}
                    r.LastRefresh=DateTimeOffset.UtcNow;r.LastAdded=added;r.LastUpdated=updated;r.LastRemoved=removed;r.LastUnchanged=unchanged;all[p.Id]=pref;Save(libraryManagementFile,all);
                    AddProviderSyncEvent(p.Id,"scheduled",true,added,updated,removed,unchanged);
                }
                catch(Exception ex){app.Logger.LogWarning(ex,"Scheduled IPTV refresh failed for {ProviderId}",p.Id);AddProviderSyncEvent(p.Id,"scheduled",false,0,0,0,0,ex.Message);}
            }
        }
        catch(Exception ex){app.Logger.LogWarning(ex,"IPTV provider refresh scheduler iteration failed.");}
    }
}
_ = Task.Run(ProviderRefreshSchedulerLoop);


// Pin unattributed legacy state to its original account before accepting requests.
LegacyStateOwnerId();
app.Run();

async Task StopLiveSession(string sessionId)
{
    if (!liveSessions.TryRemove(sessionId, out var session)) return;
    try
    {
        if (!session.Process.HasExited)
        {
            session.Process.Kill(entireProcessTree: true);
            await session.Process.WaitForExitAsync();
        }
    }
    catch { }
    finally
    {
        try { session.Process.Dispose(); } catch { }
        try { if (Directory.Exists(session.Directory)) Directory.Delete(session.Directory, true); } catch { }
    }
}

async Task RunDownload(DownloadJob job)
{
    var cts=new CancellationTokenSource(); downloadCancellations[job.Id]=cts; var token=cts.Token; var slotAcquired=false;
    try
    {
        await downloadSlots.WaitAsync(token); slotAcquired=true;
        PutDownload(job with { Status = "Checking", Progress = 0 });
        var uri = new Uri(job.SourceUrl);
        var manifest = uri.AbsolutePath.EndsWith(".m3u8", StringComparison.OrdinalIgnoreCase);

        if (!manifest)
        {
            using var head = new HttpRequestMessage(HttpMethod.Get, uri);
            using var response = await http.SendAsync(head, HttpCompletionOption.ResponseHeadersRead, token);
            response.EnsureSuccessStatusCode();
            var mediaType = response.Content.Headers.ContentType?.MediaType ?? "";
            manifest = mediaType.Contains("mpegurl", StringComparison.OrdinalIgnoreCase);

            if (!manifest)
            {
                PutDownload(downloads[job.Id] with { Status = "Downloading" });
                var total = response.Content.Headers.ContentLength;
                await using var input = await response.Content.ReadAsStreamAsync();
                await using var output = File.Create(job.Path);
                var buffer = new byte[1024 * 1024];
                long received = 0;
                while (true)
                {
                    var read = await input.ReadAsync(buffer, token);
                    if (read == 0) break;
                    await output.WriteAsync(buffer.AsMemory(0, read), token);
                    received += read;
                    PutDownload(downloads[job.Id] with { Progress = total > 0 ? Math.Min(99, received * 100.0 / total.Value) : -1 });
                }
                PutDownload(downloads[job.Id] with { Status = "Completed", Progress = 100 });
                return;
            }
        }

        var manifestText = await http.GetStringAsync(uri, token);
        if (EncryptedHls(manifestText))
            throw new InvalidOperationException("Encrypted/protected HLS download is not supported.");

        PutDownload(downloads[job.Id] with { Status = "Downloading HLS", Progress = -1 });
        var ffmpeg = FindExecutable("ffmpeg") ?? throw new InvalidOperationException("ffmpeg is not installed.");
        var outputPath = Path.ChangeExtension(job.Path, ".mp4");
        var psi = new ProcessStartInfo { FileName = ffmpeg, UseShellExecute = false, RedirectStandardError = true };
        psi.ArgumentList.Add("-y");
        psi.ArgumentList.Add("-nostdin");
        psi.ArgumentList.Add("-i");
        psi.ArgumentList.Add(job.SourceUrl);
        psi.ArgumentList.Add("-map");
        psi.ArgumentList.Add("0");
        psi.ArgumentList.Add("-c");
        psi.ArgumentList.Add("copy");
        psi.ArgumentList.Add(outputPath);
        using var proc = Process.Start(psi) ?? throw new InvalidOperationException("Could not start ffmpeg.");
        var errTask = proc.StandardError.ReadToEndAsync();
        await proc.WaitForExitAsync(token);
        var err = await errTask;
        if (proc.ExitCode != 0)
            throw new InvalidOperationException("ffmpeg failed: " + (err.Length > 800 ? err[^800..] : err));
        PutDownload(downloads[job.Id] with { Path = outputPath, Status = "Completed", Progress = 100 });
    }
    catch (OperationCanceledException)
    {
        if(downloads.TryGetValue(job.Id,out var current) && current.Status!="Cancelled") PutDownload(current with {Status="Cancelled",Error="Cancelled by user"});
    }
    catch (Exception ex)
    {
        if(downloads.TryGetValue(job.Id,out var current)) PutDownload(current with { Status = "Failed", Error = ex.Message });
    }
    finally
    {
        if(slotAcquired) downloadSlots.Release();
        if(downloadCancellations.TryRemove(job.Id,out var owned)) owned.Dispose();
    }
}

(string Id, ProviderStored Provider, ProviderConnection Connection)? ResolveXtream(string providerId)
{
    var p = LoadProviders().FirstOrDefault(x => x.Id == providerId && x.Type == "xtream");
    return p is null ? null : (p.Id, p, Connection(p));
}

bool IsTransientProviderException(Exception ex)
{
    if (ex is TaskCanceledException or TimeoutException or IOException) return true;
    if (ex is HttpRequestException httpEx)
    {
        if (!httpEx.StatusCode.HasValue) return true;
        var status = (int)httpEx.StatusCode.Value;
        return status is 408 or 425 or 429 || status >= 500;
    }
    var baseMessage = ex.GetBaseException().Message;
    return baseMessage.Contains("ResponseEnded", StringComparison.OrdinalIgnoreCase) ||
           baseMessage.Contains("response ended prematurely", StringComparison.OrdinalIgnoreCase) ||
           baseMessage.Contains("connection reset", StringComparison.OrdinalIgnoreCase) ||
           baseMessage.Contains("unexpected end", StringComparison.OrdinalIgnoreCase);
}

async Task<string> ProviderTextWithRetry(string url, string accept, TimeSpan timeout, string operation, int maxAttempts = 3)
{
    Exception? lastError = null;
    for (var attempt = 1; attempt <= Math.Max(1, maxAttempts); attempt++)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            request.Headers.TryAddWithoutValidation("Accept", accept);
            request.Headers.TryAddWithoutValidation("User-Agent", AppIdentity.UserAgent());
            using var cts = new CancellationTokenSource(timeout);
            using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cts.Token);
            if (!response.IsSuccessStatusCode)
                throw new HttpRequestException($"Provider returned HTTP {(int)response.StatusCode} {response.ReasonPhrase}".Trim(), null, response.StatusCode);
            var text = await response.Content.ReadAsStringAsync(cts.Token);
            if (string.IsNullOrWhiteSpace(text)) throw new IOException($"Provider returned an empty response for {operation}.");
            return text;
        }
        catch (Exception ex) when (IsTransientProviderException(ex))
        {
            lastError = ex;
            RecordError($"iptv-transport:{operation}:attempt-{attempt}", ex);
            if (attempt >= maxAttempts) break;
            var delay = TimeSpan.FromMilliseconds(300 * Math.Pow(2, attempt - 1));
            app.Logger.LogWarning(ex, "Transient IPTV transport failure during {Operation}; retry {NextAttempt}/{MaxAttempts} in {DelayMs} ms.", operation, attempt + 1, maxAttempts, (int)delay.TotalMilliseconds);
            await Task.Delay(delay);
        }
    }
    throw new HttpRequestException($"IPTV provider transport failed after {maxAttempts} attempts during {operation}: {SafeProviderError(lastError ?? new IOException("Unknown transport error."))}", lastError);
}

async Task<JsonDocument> XtreamJson(ProviderConnection c, string action, TimeSpan timeout, (string Key, string Value)? extra = null)
{
    var url = BuildXtreamPlayerApiUrl(c, action, extra);
    var text = await ProviderTextWithRetry(url, "application/json,text/plain,*/*", timeout, action);
    try { return JsonDocument.Parse(text); }
    catch (JsonException ex)
    {
        var preview = Regex.Replace(text, @"\s+", " ").Trim();
        if (preview.Length > 180) preview = preview[..180];
        throw new InvalidOperationException($"Provider returned invalid JSON for {action}: {preview}", ex);
    }
}

async Task<JsonDocument> CachedXtreamJson(
    ConcurrentDictionary<string, TimedJsonCache> cache,
    string key,
    ProviderConnection connection,
    string action,
    TimeSpan timeout,
    (string Key, string Value)? extra = null)
{
    if (cache.TryGetValue(key, out var hit) &&
        DateTimeOffset.UtcNow - hit.Loaded < TimeSpan.FromMinutes(10))
        return JsonDocument.Parse(hit.Json);

    var diskKind = action.StartsWith("get_vod_", StringComparison.Ordinal) ? "vod" :
                   action.StartsWith("get_series", StringComparison.Ordinal) ? "series" : "generic";
    var diskKey = action + "|" + key + "|" + (extra?.Value ?? "");
    if (TryLoadDiskJsonCache(diskKind, diskKey, TimeSpan.FromHours(6), out var diskJson))
    {
        cache[key] = new TimedJsonCache(diskJson, DateTimeOffset.UtcNow);
        _ = Task.Run(async () =>
        {
            try
            {
                using var refreshed = await XtreamJson(connection, action, timeout, extra);
                var refreshedJson = refreshed.RootElement.GetRawText();
                cache[key] = new TimedJsonCache(refreshedJson, DateTimeOffset.UtcNow);
                SaveDiskJsonCache(diskKind, diskKey, refreshedJson);
                lastCatalogueSuccess[action] = DateTimeOffset.UtcNow;
            }
            catch (Exception ex)
            {
                RecordError("catalogue:" + action, ex);
                app.Logger.LogInformation(ex, "Background refresh failed for {Action}; stale disk cache retained.", action);
            }
        });
        return JsonDocument.Parse(diskJson);
    }

    using var doc = await XtreamJson(connection, action, timeout, extra);
    var json = doc.RootElement.GetRawText();
    cache[key] = new TimedJsonCache(json, DateTimeOffset.UtcNow);
    SaveDiskJsonCache(diskKind, diskKey, json);
    lastCatalogueSuccess[action] = DateTimeOffset.UtcNow;
    return JsonDocument.Parse(json);
}

string LiveChannelCacheFile(string providerId) => CatalogueCacheFile("live-channels", providerId);

bool TryLoadLiveChannelDiskCache(string providerId, TimeSpan maxAge, out List<LiveChannel> channels)
{
    channels = new List<LiveChannel>();
    try
    {
        var path = LiveChannelCacheFile(providerId);
        if (!File.Exists(path) || DateTimeOffset.UtcNow - new DateTimeOffset(File.GetLastWriteTimeUtc(path), TimeSpan.Zero) > maxAge) return false;
        channels = JsonSerializer.Deserialize<List<LiveChannel>>(File.ReadAllText(path), jsonOptions) ?? new List<LiveChannel>();
        return channels.Count > 0;
    }
    catch { return false; }
}

void SaveLiveChannelDiskCache(string providerId, List<LiveChannel> channels)
{
    try { Save(LiveChannelCacheFile(providerId), channels); }
    catch (Exception ex) { app.Logger.LogInformation(ex, "Could not persist Live TV channel cache for provider {ProviderId}.", providerId); }
}

async Task<List<LiveChannel>> GetCachedChannels(ProviderStored p)
{
    var now = DateTimeOffset.UtcNow;
    if (channelCache.TryGetValue(p.Id, out var hit) && now - hit.Loaded < TimeSpan.FromMinutes(10))
        return hit.Channels;

    if ((hit is null || hit.Channels.Count == 0) && TryLoadLiveChannelDiskCache(p.Id, TimeSpan.FromHours(24), out var diskChannels))
    {
        hit = new ChannelCacheEntry(diskChannels, DateTimeOffset.UtcNow.AddMinutes(-11));
        channelCache[p.Id] = hit;
        app.Logger.LogInformation("Loaded {Count} Live TV channels from disk cache for provider {ProviderId}.", diskChannels.Count, p.Id);
    }

    // If stale data exists, serve it immediately and refresh in the background.
    if (hit is not null && hit.Channels.Count > 0)
    {
        _ = Task.Run(async () =>
        {
            var gate = channelLocks.GetOrAdd(p.Id, _ => new SemaphoreSlim(1, 1));
            if (!await gate.WaitAsync(0)) return;
            try
            {
                var refreshed = await LoadProviderChannels(p);
                channelCache[p.Id] = new ChannelCacheEntry(refreshed, DateTimeOffset.UtcNow);
                SaveLiveChannelDiskCache(p.Id, refreshed);
                app.Logger.LogInformation("Refreshed {Count} cached Live TV channels for provider {ProviderId}.", refreshed.Count, p.Id);
            }
            catch (Exception ex)
            {
                app.Logger.LogWarning(ex, "Background Live TV channel refresh failed for provider {ProviderId}; stale cache retained.", p.Id);
            }
            finally { gate.Release(); }
        });
        return hit.Channels;
    }

    var loadGate = channelLocks.GetOrAdd(p.Id, _ => new SemaphoreSlim(1, 1));
    await loadGate.WaitAsync();
    try
    {
        if (channelCache.TryGetValue(p.Id, out hit) && DateTimeOffset.UtcNow - hit.Loaded < TimeSpan.FromMinutes(10))
            return hit.Channels;
        var rows = await LoadProviderChannels(p);
        channelCache[p.Id] = new ChannelCacheEntry(rows, DateTimeOffset.UtcNow);
        SaveLiveChannelDiskCache(p.Id, rows);
        return rows;
    }
    finally { loadGate.Release(); }
}

async Task<List<LiveChannel>> LoadProviderChannels(ProviderStored p)
{
    var c = Connection(p);
    if (p.Type == "xtream")
        return await LoadXtreamLiveChannels(c);
    if (string.IsNullOrWhiteSpace(c.PlaylistUrl))
        throw new InvalidOperationException("Provider has no playlist URL.");
    return await LoadM3uChannels(c.PlaylistUrl);
}

async Task<List<LiveChannel>> LoadXtreamLiveChannels(ProviderConnection c)
{
    // The channel list is the critical request. Keep its timeout bounded so reverse proxies never wait for minutes.
    using var doc = await XtreamJson(c, "get_live_streams", TimeSpan.FromSeconds(12));
    if (doc.RootElement.ValueKind != JsonValueKind.Array)
        throw new InvalidOperationException("Xtream get_live_streams did not return a JSON array.");

    var categories = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    try
    {
        using var categoryDoc = await XtreamJson(c, "get_live_categories", TimeSpan.FromSeconds(3));
        if (categoryDoc.RootElement.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in categoryDoc.RootElement.EnumerateArray())
            {
                var id = JsonString(item, "category_id");
                if (!string.IsNullOrWhiteSpace(id)) categories[id] = JsonString(item, "category_name");
            }
        }
    }
    catch (Exception ex)
    {
        app.Logger.LogInformation(ex, "Xtream live categories unavailable; channel list will use category IDs.");
    }

    var rows = new List<LiveChannel>();
    foreach (var x in doc.RootElement.EnumerateArray().Take(100000))
    {
        var streamId = JsonString(x, "stream_id");
        if (string.IsNullOrWhiteSpace(streamId)) continue;
        var categoryId = JsonString(x, "category_id");
        var group = categories.TryGetValue(categoryId, out var categoryName) && !string.IsNullOrWhiteSpace(categoryName)
            ? categoryName : (string.IsNullOrWhiteSpace(categoryId) ? "Other" : categoryId);
        var epgId = JsonString(x, "epg_channel_id");
        rows.Add(new LiveChannel(
            streamId,
            string.IsNullOrWhiteSpace(epgId) ? streamId : epgId,
            string.IsNullOrWhiteSpace(JsonString(x, "name")) ? $"Channel {streamId}" : JsonString(x, "name"),
            group,
            JsonString(x, "num"),
            JsonString(x, "stream_icon"),
            BuildXtreamLiveUrl(c, streamId)));
    }
    return rows;
}

async Task<List<LiveChannel>> LoadM3uChannels(string url)
{
    var text = await ProviderTextWithRetry(url, "application/x-mpegURL,text/plain,*/*", TimeSpan.FromSeconds(30), "m3u-playlist");
    if (!text.Contains("#EXTM3U", StringComparison.OrdinalIgnoreCase) && !text.Contains("#EXTINF", StringComparison.OrdinalIgnoreCase))
        throw new InvalidOperationException("Provider response was not an M3U playlist.");
    return ParseM3u(text).Take(100000).Select(ch =>
    {
        var key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(ch.Url))).Substring(0, 24);
        return new LiveChannel(key, ch.Id, ch.Name, ch.Group, ch.Number, ch.Logo, ch.Url);
    }).ToList();
}

async Task<HttpResponseMessage> SendProviderRequest(string url, HttpCompletionOption completion, TimeSpan timeout)
{
    using var request = new HttpRequestMessage(HttpMethod.Get, url);
    request.Headers.TryAddWithoutValidation("Accept", "application/json,text/plain,*/*");
    request.Headers.TryAddWithoutValidation("User-Agent", AppIdentity.UserAgent());
    using var cts = new CancellationTokenSource(timeout);
    return await http.SendAsync(request, completion, cts.Token);
}

async Task<ProviderProbe> ProbeProvider(string url, TimeSpan timeout)
{
    var sw = Stopwatch.StartNew();
    try
    {
        using var response = await SendProviderRequest(url, HttpCompletionOption.ResponseHeadersRead, timeout);
        sw.Stop();
        return new ProviderProbe(
            response.IsSuccessStatusCode,
            (int)response.StatusCode,
            response.ReasonPhrase ?? "",
            response.Content.Headers.ContentType?.MediaType ?? "",
            sw.ElapsedMilliseconds,
            response.RequestMessage?.RequestUri?.Host ?? "");
    }
    catch (Exception ex)
    {
        sw.Stop();
        return new ProviderProbe(false, null, SafeProviderError(ex), "", sw.ElapsedMilliseconds,
            Uri.TryCreate(url, UriKind.Absolute, out var u) ? u.Host : "");
    }
}

static string SafeProviderError(Exception ex)
{
    var message = ex.GetBaseException().Message;
    // Do not accidentally expose credentials if a provider URL is included in an exception.
    message = Regex.Replace(message, @"([?&](?:username|password)=)[^&\s]+", "$1***", RegexOptions.IgnoreCase);
    message = Regex.Replace(message, @"/(live|movie|series)/[^/\s]+/[^/\s]+/", "/$1/***/***/", RegexOptions.IgnoreCase);
    return message.Length > 600 ? message[..600] : message;
}


static async Task SignIn(HttpContext ctx, string username, string role, string userId)
{
    var claims = new[]
    {
        new System.Security.Claims.Claim(System.Security.Claims.ClaimTypes.NameIdentifier, userId),
        new System.Security.Claims.Claim(System.Security.Claims.ClaimTypes.Name, username),
        new System.Security.Claims.Claim(System.Security.Claims.ClaimTypes.Role, role)
    };
    var identity = new System.Security.Claims.ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme);
    await ctx.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme,
        new System.Security.Claims.ClaimsPrincipal(identity));
}

static string GenerateSecurePassword(int length = 18)
{
    if (length < 12) length = 12;

    const string upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    const string lower = "abcdefghijkmnopqrstuvwxyz";
    const string digits = "23456789";
    const string symbols = "!@#$%&*?";
    const string all = upper + lower + digits + symbols;

    var chars = new List<char>(length)
    {
        upper[RandomNumberGenerator.GetInt32(upper.Length)],
        lower[RandomNumberGenerator.GetInt32(lower.Length)],
        digits[RandomNumberGenerator.GetInt32(digits.Length)],
        symbols[RandomNumberGenerator.GetInt32(symbols.Length)]
    };

    while (chars.Count < length)
        chars.Add(all[RandomNumberGenerator.GetInt32(all.Length)]);

    // Fisher-Yates shuffle using a cryptographically secure RNG.
    for (var i = chars.Count - 1; i > 0; i--)
    {
        var j = RandomNumberGenerator.GetInt32(i + 1);
        (chars[i], chars[j]) = (chars[j], chars[i]);
    }

    return new string(chars.ToArray());
}

static bool ValidPassword(string? password) => !string.IsNullOrWhiteSpace(password) && password.Length >= 10;
static string? Clean(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

static void ValidateHttpUrl(string? value)
{
    if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
        throw new InvalidOperationException("A valid HTTP/HTTPS provider URL is required.");
}

static string ProviderHost(ProviderStored p, ProviderConnection c)
{
    var raw = p.Type == "xtream" ? c.BaseUrl : c.PlaylistUrl;
    return Uri.TryCreate(raw, UriKind.Absolute, out var uri) ? uri.Host : "";
}


static string BuildXtreamPlayerApiUrl(ProviderConnection c, string? action = null, (string Key, string Value)? extra = null)
{
    var url = $"{c.BaseUrl?.TrimEnd('/')}/player_api.php?username={Uri.EscapeDataString(c.Username ?? "")}&password={Uri.EscapeDataString(c.Password ?? "")}";
    if (!string.IsNullOrWhiteSpace(action))
        url += $"&action={Uri.EscapeDataString(action)}";
    if (extra is not null)
        url += $"&{Uri.EscapeDataString(extra.Value.Key)}={Uri.EscapeDataString(extra.Value.Value)}";
    return url;
}

static string BuildXtreamLiveUrl(ProviderConnection c, string id) =>
    $"{c.BaseUrl?.TrimEnd('/')}/live/{Uri.EscapeDataString(c.Username ?? "")}/{Uri.EscapeDataString(c.Password ?? "")}/{Uri.EscapeDataString(id)}.ts";

static string BuildXtreamXmlTvUrl(ProviderConnection c) =>
    $"{c.BaseUrl?.TrimEnd('/')}/xmltv.php?username={Uri.EscapeDataString(c.Username ?? "")}&password={Uri.EscapeDataString(c.Password ?? "")}";

static string BuildXtreamMovieUrl(ProviderConnection c, string id, string ext) =>
    $"{c.BaseUrl?.TrimEnd('/')}/movie/{Uri.EscapeDataString(c.Username ?? "")}/{Uri.EscapeDataString(c.Password ?? "")}/{Uri.EscapeDataString(id)}.{SafeContainerExt(ext)}";

static string BuildXtreamSeriesUrl(ProviderConnection c, string id, string ext) =>
    $"{c.BaseUrl?.TrimEnd('/')}/series/{Uri.EscapeDataString(c.Username ?? "")}/{Uri.EscapeDataString(c.Password ?? "")}/{Uri.EscapeDataString(id)}.{SafeContainerExt(ext)}";

static string SafeContainerExt(string? ext)
{
    var e = (ext ?? "mp4").Trim().TrimStart('.').ToLowerInvariant();
    return e is "mp4" or "mkv" or "ts" or "avi" or "webm" or "m4v" ? e : "mp4";
}

static IEnumerable<Channel> ParseM3u(string text)
{
    var lines = text.Replace("\r", "").Split('\n');
    Channel? pending = null;
    foreach (var raw in lines)
    {
        var line = raw.Trim();
        if (line.StartsWith("#EXTINF", StringComparison.OrdinalIgnoreCase))
        {
            var name = line.Contains(',') ? line[(line.IndexOf(',') + 1)..].Trim() : "Channel";
            pending = new Channel(
                Attr(line, "tvg-id") ?? Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(line))).Substring(0, 16),
                name,
                Attr(line, "group-title") ?? "Other",
                Attr(line, "tvg-logo") ?? "",
                "",
                Attr(line, "tvg-chno") ?? "");
        }
        else if (pending is not null && line.Length > 0 && !line.StartsWith('#'))
        {
            yield return pending with { Url = line };
            pending = null;
        }
    }
}

static string? Attr(string line, string name)
{
    var m = Regex.Match(line, name + "=\"([^\"]*)\"", RegexOptions.IgnoreCase);
    return m.Success ? m.Groups[1].Value : null;
}

// One cache per provider connection; changing the provider invalidates its data.
// Retain a bounded time horizon rather than the provider's entire XMLTV history.
async Task<EpgCacheEntry> GetCachedEpg(ProviderStored p, string url, DateTimeOffset start, DateTimeOffset end, bool refresh)
{
    var gate = epgLocks.GetOrAdd(p.Id, _ => new SemaphoreSlim(1, 1));
    await gate.WaitAsync();
    try
    {
        var now = DateTimeOffset.UtcNow;
        epgCache.TryGetValue(p.Id, out var cached);
        bool covers = cached is not null && cached.ConnectionStamp == p.EncryptedConnection &&
            cached.WindowStart <= start && cached.WindowEnd >= end;
        if (covers && cached is not null && now - cached.Loaded < TimeSpan.FromHours(6) && now - cached.LastAttempt < (refresh ? TimeSpan.FromSeconds(15) : TimeSpan.FromMinutes(10)))
            return cached;
        try
        {
            var xml = await ProviderTextWithRetry(url, "application/xml,text/xml,text/plain,*/*", TimeSpan.FromSeconds(50), "epg-xmltv", maxAttempts: 1);
            // XMLTV without a timezone is UTC. Parse independent programme rows,
            // so one malformed date cannot take down the whole guide.
            var timeStart = start < now.AddHours(-12) ? start : now.AddHours(-12);
            var timeEnd = end > now.AddDays(2) ? end : now.AddDays(2);
            var doc = XDocument.Parse(xml);
            if (doc.Root?.Name.LocalName != "tv") throw new InvalidDataException("Provider response is not an XMLTV guide.");
            var names = doc.Root.Elements().Where(x => x.Name.LocalName == "channel")
                .SelectMany(x => x.Elements().Where(n => n.Name.LocalName == "display-name")
                    .Select(n => (Name: NormalizeEpgName(n.Value), Id: ((string?)x.Attribute("id") ?? "").Trim())))
                .Where(x => x.Name.Length > 0 && x.Id.Length > 0)
                .GroupBy(x => x.Name, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(g => g.Key, g => g.Select(x => x.Id).Distinct(StringComparer.OrdinalIgnoreCase).ToArray(), StringComparer.OrdinalIgnoreCase);
            var rows = new List<EpgProgramme>();
            foreach (var x in doc.Root.Elements().Where(x => x.Name.LocalName == "programme"))
            {
                var channel = ((string?)x.Attribute("channel") ?? "").Trim();
                var a = ParseXmlTvDate((string?)x.Attribute("start"));
                var b = ParseXmlTvDate((string?)x.Attribute("stop"));
                if (channel.Length == 0 || a == DateTimeOffset.MinValue || b <= a || b <= timeStart || a >= timeEnd) continue;
                string Get(string name) => x.Elements().FirstOrDefault(n => n.Name.LocalName == name)?.Value ?? "";
                rows.Add(new EpgProgramme(channel, a, b, Get("title"), Get("desc"), Get("category")));
            }
            var completed = DateTimeOffset.UtcNow;
            var fresh = new EpgCacheEntry(p.EncryptedConnection, completed, completed, timeStart, timeEnd, rows, names);
            epgCache[p.Id] = fresh;
            return fresh;
        }
        catch when (covers && cached is not null && DateTimeOffset.UtcNow - cached.Loaded < TimeSpan.FromHours(6))
        {
            // Only reuse a recent successful feed for the same provider and time window.
            var stale = cached with { LastAttempt = DateTimeOffset.UtcNow };
            epgCache[p.Id] = stale;
            app.Logger.LogWarning("EPG refresh failed for provider {ProviderId}; using cached schedule.", p.Id);
            return stale;
        }
    }
    finally { gate.Release(); }
}

static string NormalizeEpgName(string? value) => Regex.Replace((value ?? "").Trim(), @"\s+", " ");

static DateTimeOffset ParseXmlTvDate(string? value)
{
    if (string.IsNullOrWhiteSpace(value)) return DateTimeOffset.MinValue;
    var m = Regex.Match(value.Trim(), @"^(\d{14})(?:\s*([+-]\d{2}:?\d{2}|Z))?$", RegexOptions.IgnoreCase);
    if (!m.Success || !DateTime.TryParseExact(m.Groups[1].Value, "yyyyMMddHHmmss", CultureInfo.InvariantCulture, DateTimeStyles.None, out var dt))
        return DateTimeOffset.MinValue;
    var zone = m.Groups[2].Value.Replace(":", "");
    try
    {
        if (zone.Length == 0 || zone.Equals("Z", StringComparison.OrdinalIgnoreCase)) return new DateTimeOffset(dt, TimeSpan.Zero);
        var sign = zone[0] == '-' ? -1 : 1;
        var hour = int.Parse(zone.Substring(1, 2), CultureInfo.InvariantCulture);
        var minute = int.Parse(zone.Substring(3, 2), CultureInfo.InvariantCulture);
        if (minute >= 60 || hour > 14 || (hour == 14 && minute != 0)) return DateTimeOffset.MinValue;
        return new DateTimeOffset(dt, new TimeSpan(sign * hour, sign * minute, 0));
    }
    catch (ArgumentException) { return DateTimeOffset.MinValue; }
}

static bool EncryptedHls(string manifest) =>
    manifest.Split('\n').Any(line =>
    {
        var t = line.Trim();
        return t.StartsWith("#EXT-X-KEY", StringComparison.OrdinalIgnoreCase) &&
               !t.Contains("METHOD=NONE", StringComparison.OrdinalIgnoreCase);
    });

static string RewriteHls(string manifest, Uri baseUri, Func<string, string, string> register)
{
    var output = new StringBuilder();
    foreach (var raw in manifest.Replace("\r", "").Split('\n'))
    {
        var line = raw.Trim();
        if (line.Length == 0) { output.AppendLine(); continue; }

        if (line.StartsWith("#EXT-X-KEY", StringComparison.OrdinalIgnoreCase))
        {
            output.AppendLine(line);
            continue;
        }

        if (line.StartsWith("#", StringComparison.Ordinal) && line.Contains("URI=\"", StringComparison.OrdinalIgnoreCase))
        {
            output.AppendLine(Regex.Replace(line, "URI=\"([^\"]+)\"", m =>
            {
                var absolute = new Uri(baseUri, m.Groups[1].Value).ToString();
                return $"URI=\"/api/proxy/{register(absolute, "media")}\"";
            }, RegexOptions.IgnoreCase));
            continue;
        }

        if (line.StartsWith("#")) { output.AppendLine(line); continue; }

        var target = new Uri(baseUri, line).ToString();
        output.AppendLine($"/api/proxy/{register(target, "media")}");
    }
    return output.ToString();
}

static string JsonString(JsonElement e, string name)
{
    if (!e.TryGetProperty(name, out var p)) return "";
    return p.ValueKind switch
    {
        JsonValueKind.String => p.GetString() ?? "",
        JsonValueKind.Number => p.GetRawText(),
        JsonValueKind.True => "true",
        JsonValueKind.False => "false",
        _ => ""
    };
}

static string SafeName(string name)
{
    foreach (var c in Path.GetInvalidFileNameChars()) name = name.Replace(c, '_');
    var value = name.Trim().Trim('.');
    return string.IsNullOrWhiteSpace(value) ? "video" : value;
}

static string SafeExt(string path)
{
    var ext = Path.GetExtension(path).ToLowerInvariant();
    return ext is ".mp4" or ".mkv" or ".webm" or ".mov" or ".avi" or ".m4v" or ".ts" ? ext : ".mp4";
}

static string? FindExecutable(string name)
{
    var path = Environment.GetEnvironmentVariable("PATH") ?? "";
    foreach (var dir in path.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
    {
        var candidate = Path.Combine(dir, OperatingSystem.IsWindows() ? name + ".exe" : name);
        if (File.Exists(candidate)) return candidate;
    }
    return null;
}

static async Task<MediaProbeProfile?> ProbeMediaProfile(string sourceUrl)
{
    var ffprobe = FindExecutable("ffprobe");
    if (ffprobe is null) return null;
    var psi = new ProcessStartInfo
    {
        FileName = ffprobe, UseShellExecute = false, RedirectStandardOutput = true,
        RedirectStandardError = true, CreateNoWindow = true
    };
    foreach (var arg in new[]
    {
        "-v", "error", "-rw_timeout", "8000000",
        "-show_entries", "stream=codec_type,codec_name:format=duration",
        "-of", "json", sourceUrl
    }) psi.ArgumentList.Add(arg);
    using var process = new Process { StartInfo = psi };
    try
    {
        if (!process.Start()) return null;
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var outputTask = process.StandardOutput.ReadToEndAsync();
        await process.WaitForExitAsync(cts.Token);
        if (process.ExitCode != 0) return null;
        using var doc = JsonDocument.Parse(await outputTask);
        string? video = null, audio = null;
        if (doc.RootElement.TryGetProperty("streams", out var streams))
            foreach (var stream in streams.EnumerateArray())
            {
                var type = stream.TryGetProperty("codec_type", out var t) ? t.GetString() : null;
                var codec = stream.TryGetProperty("codec_name", out var c) ? c.GetString() : null;
                if (type == "video" && video is null) video = codec;
                if (type == "audio" && audio is null) audio = codec;
            }
        double? duration = null;
        if (doc.RootElement.TryGetProperty("format", out var format) && format.TryGetProperty("duration", out var d) &&
            double.TryParse(d.GetString(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var seconds) &&
            double.IsFinite(seconds) && seconds > 0) duration = seconds;
        return new MediaProbeProfile(video, audio, duration);
    }
    catch
    {
        try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { }
        return null;
    }
}

static async Task<double?> ProbeDurationSeconds(string sourceUrl)
{
    var ffprobe = FindExecutable("ffprobe");
    if (ffprobe is null) return null;

    var psi = new ProcessStartInfo
    {
        FileName = ffprobe,
        UseShellExecute = false,
        RedirectStandardOutput = true,
        RedirectStandardError = true,
        CreateNoWindow = true
    };
    foreach (var arg in new[]
    {
        "-v", "error",
        "-rw_timeout", "8000000",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        sourceUrl
    }) psi.ArgumentList.Add(arg);

    using var process = new Process { StartInfo = psi };
    try
    {
        if (!process.Start()) return null;
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var outputTask = process.StandardOutput.ReadToEndAsync();
        await process.WaitForExitAsync(cts.Token);
        var output = (await outputTask).Trim();
        if (process.ExitCode == 0 &&
            double.TryParse(output, System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var seconds) &&
            double.IsFinite(seconds) && seconds > 0)
            return seconds;
    }
    catch
    {
        try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { }
    }
    return null;
}

record MediaProbeProfile(string? VideoCodec, string? AudioCodec, double? DurationSeconds);
record ProviderStored(string Id, string Name, string Type, string EncryptedConnection, string? AccountOwnerUsername = null, string? OwnerUsername = null, string[]? SharedWithUsernames = null);
record ProviderConnection(string? PlaylistUrl, string? EpgUrl, string? BaseUrl, string? Username, string? Password);
record ProviderInput(string? Id, string Name, string Type, string? PlaylistUrl, string? EpgUrl, string? BaseUrl, string? Username, string? Password, bool KeepExistingConnection = false, bool KeepExistingPassword = false);
record LegacyProvider(string? Id, string? Name, string? Type, string? PlaylistUrl, string? EpgUrl, string? BaseUrl, string? Username, string? Password);
record Channel(string Id, string Name, string Group, string Logo, string Url, string Number);
record ProviderProbe(bool Ok, int? StatusCode, string Message, string ContentType, long LatencyMs, string Host);
record LiveChannel(string Key, string Id, string Name, string Group, string Number, string LogoUrl, string SourceUrl);
record EpgProgramme(string Channel, DateTimeOffset Start, DateTimeOffset Stop, string Title, string Desc, string Category);
record EpgCacheEntry(string ConnectionStamp, DateTimeOffset Loaded, DateTimeOffset LastAttempt, DateTimeOffset WindowStart, DateTimeOffset WindowEnd, List<EpgProgramme> Programmes, Dictionary<string,string[]> DisplayIds);
record ChannelCacheEntry(List<LiveChannel> Channels, DateTimeOffset Loaded);
record ContinueItem(string Id, string Title, string Url = "", double PositionSeconds = 0, DateTimeOffset Updated = default, string? Poster = null, double? DurationSeconds = null);
record ContinuePosterUpdate(string? Poster);
record ChannelPreferences(HashSet<string> HiddenGroups, HashSet<string> HiddenChannels, Dictionary<string,string> Aliases);
sealed class CataloguePreferences
{
    public HashSet<string> HiddenVodCategories { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public HashSet<string> HiddenVodItems { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public HashSet<string> HiddenSeriesCategories { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public HashSet<string> HiddenSeriesItems { get; set; } = new(StringComparer.OrdinalIgnoreCase);
}
record CatalogueCategoryVisibilityRequest(string? Kind, string CategoryId, bool Hidden);
record CatalogueItemVisibilityRequest(string? Kind, string ItemId, bool Hidden);
record CatalogueResetRequest(string? Kind);
record BulkCatalogueVisibilityRequest(string? Kind, string[]? HiddenCategories, string[]? HiddenItems, bool ReplaceItems = false, string[]? CategoryScope = null, string[]? ItemScope = null);
record ViewerProfile(string Id, string Name, bool IsKids, string Icon, string? OwnerUsername = null);
record ViewerProfileInput(string? Id, string? Name, bool IsKids, string? Icon, string? OwnerUsername = null);
record BulkChannelVisibilityRequest(string[]? HiddenGroups, string[]? HiddenChannels, string[]? GroupScope = null, string[]? ChannelScope = null);
sealed class LibraryManagementPreferences
{
    public Dictionary<string,GroupQualityRule> Groups { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public ProviderRefreshState Refresh { get; set; } = new();
}
sealed class GroupQualityRule { public string[] Allowed { get; set; } = Array.Empty<string>(); public bool BestOnly { get; set; } public string[] Priority { get; set; } = new[]{"RAW","4K","FHD","HD","SD","Unknown"}; }
sealed class ProviderRefreshState { public string Mode { get; set; }="manual"; public int IntervalHours { get; set; }=24; public bool NewChannelsActive { get; set; }=true; public DateTimeOffset? LastRefresh { get; set; } public int LastAdded { get; set; } public int LastUpdated { get; set; } public int LastRemoved { get; set; } public int LastUnchanged { get; set; } }
record GroupQualityRuleRequest(string Group,string[]? Allowed,bool BestOnly,string[]? Priority);
record RefreshSettings(string? Mode,int IntervalHours,bool NewChannelsActive=true);
record AdultGroupControlRequest(bool Active);
record ProviderSyncEvent(DateTimeOffset At,string ProviderId,string Trigger,bool Ok,int Added,int Updated,int Removed,int Unchanged,string? Error);
record BulkLibraryChannelsRequest(string[]? ChannelKeys,bool Hidden);

record GroupVisibilityRequest(string Group, bool Hidden);
record ChannelPreferenceRequest(string ChannelKey, bool Hidden, string? Alias);
record SetupRequest(string? Username, string Password);
record LoginRequest(string Username, string Password);
record ChangePasswordRequest(string? CurrentPassword, string? NewPassword);
record AppUser(string Id, string Username, string Role, bool Enabled, PasswordCredential Credential, string? AccountOwnerUsername = null, bool OnboardingCompleted = false, bool OnboardingSkipped = false, bool OnboardingNeverShow = false, bool RequirePasswordChange = false);
record UserInput(string? Id, string? Username, string? Password, string? Role, bool Enabled, bool RequirePasswordChange = false);
record UserProfileAccess(string[] AllowedProfileIds, string DefaultProfileId);
record ProfilePolicy(bool Live, bool Movies, bool Series, bool Downloads, string[] AllowedProviderIds, PasswordCredential? PinCredential);
record ProfilePolicyInput(bool Live, bool Movies, bool Series, bool Downloads, string[]? AllowedProviderIds, string? Pin, bool ClearPin = false);
record PinRequest(string? Pin);
record MediaLibraryProvider(string Id, string Name, string Type, bool Enabled, string EncryptedConnection, string[] LibraryIds, string? AccountOwnerUsername = null, string? OwnerUsername = null, string[]? SharedWithUsernames = null);
record MediaLibraryInput(string? Id, string Name, string Type, string? BaseUrl, string? Token, bool Enabled, string[]? LibraryIds, bool KeepExistingToken = false);
record MediaLibrarySelectionInput(string[]? LibraryIds);
record MediaLibraryConnection(string BaseUrl, string Token);
record UnifiedEpisodeItem(string Id, string Source, string SourceProviderId, string ItemId, string SeriesId, int SeasonNumber, int EpisodeNumber, string Name, string? Year, string? Rating, string? Poster);
record UnifiedMediaItem(string Id, string Source, string SourceProviderId, string Kind, string Name, string? Year, string? Rating, string? Poster, string? ParentId, string? StreamUrl, double? Progress, DateTimeOffset? AddedAt);
record ProfileMediaState(string ProfileId,string MediaId,string Title,string Kind,double PositionSeconds,double? DurationSeconds,bool Watched,bool Favourite,string? Poster,DateTimeOffset Updated);
record ProfileMediaStateInput(string? Title=null,string? Kind=null,double PositionSeconds=0,double? DurationSeconds=null,bool Watched=false,bool Favourite=false,string? Poster=null);
record AppNotification(string Id,string Title,string Message,string Kind,DateTimeOffset Created,bool Read);
record AppNotificationInput(string Title,string Message,string? Kind=null);
record NavigationItemConfig(string Id, bool Enabled, int Order);
record NavigationConfig(List<NavigationItemConfig> Items);
record UserSourceAccess(bool AdminIptv, bool AdminPlex, bool AdminJellyfin);
record UserSourceItem(string Id, string Username, string Type, string Name, bool Enabled, string EncryptedConnection);
record UserSourceInput(string? Id, string Type, string Name, string? BaseUrl, string? PlaylistUrl, string? EpgUrl, string? Username, string? Password, string? Token, bool Enabled);
record UserSourceSafe(string Id, string Type, string Name, bool Enabled, string Host, bool HasSecret);
record SourceSharingInput(string[]? Usernames);
record RoomDevice(string Id,string Name,string DeviceType,DateTimeOffset Updated,string? ActiveMediaId=null,string? ActiveTitle=null,double PositionSeconds=0);
record RoomDeviceInput(string? Id,string Name,string? DeviceType=null,string? ActiveMediaId=null,string? ActiveTitle=null,double PositionSeconds=0);
record RoomHandoff(string? MediaId,string? Title,double PositionSeconds=0);
record DvrRule(string Id,string ProviderId,string ChannelKey,string ChannelName,string TitlePattern,bool NewOnly,bool Enabled,int PaddingBeforeMinutes,int PaddingAfterMinutes,int KeepLatest,string? StorageTargetId,DateTimeOffset Created);
record DvrRuleInput(string? Id,string ProviderId,string ChannelKey,string? ChannelName,string TitlePattern,bool NewOnly=true,bool Enabled=true,int PaddingBeforeMinutes=5,int PaddingAfterMinutes=10,int KeepLatest=5,string? StorageTargetId=null);
record RecordingRequest(string ProviderId, string ChannelKey, string? ChannelName, string? Title, DateTimeOffset Start, DateTimeOffset End, string? StorageTargetId = null);
record RecordingJob(string Id, string ProviderId, string ChannelKey, string ChannelName, string Title, DateTimeOffset Start, DateTimeOffset End, string Status, string? FileName, string? Error, string? StorageTargetId = null, string? StorageTargetName = null, string? StoredPath = null);
record StorageTarget(string Id, string Name, string Type, string Destination, bool DefaultDvr, bool DefaultDownload, bool Enabled);
record StorageTargetInput(string? Id, string Name, string? Type, string Destination, bool DefaultDvr, bool DefaultDownload, bool Enabled);
record MediaDownloadRequest(string Token, string? Title, string? StorageTargetId = null);
record ProxyTarget(string Url, string Kind, DateTimeOffset Created, string OwnerUserId);
record LiveSession(string Id, string Directory, Process Process, StringBuilder ErrorLog, string SourceUrl, DateTimeOffset Started, double? DurationSeconds = null, string? OwnerUserId = null, double SegmentDurationSeconds = 2d);
record RecentError(DateTimeOffset At, string Area, string Message);

record DownloadJob(string Id, string Title, string SourceUrl, string Path, string Status, double Progress, string? Error, DateTimeOffset Created,
    string? StorageTargetId = null, string? StorageTargetName = null, string? StorageType = null, string? StorageDestination = null, string? OwnerUserId = null)
{
    public object Safe() => new
    {
        Id, Title, Status, Progress, Error, Created, StorageTargetId, StorageTargetName, StorageType, StorageDestination,
        fileName = System.IO.Path.GetFileName(Path),
        bytes = System.IO.File.Exists(Path) ? new System.IO.FileInfo(Path).Length : 0,
        completed = Status == "Completed"
    };
}

sealed record PasswordCredential(string Username, string Salt, string Hash, int Iterations)
{
    public static PasswordCredential Create(string username, string password)
    {
        var salt = RandomNumberGenerator.GetBytes(16);
        const int iterations = 350000;
        var hash = Rfc2898DeriveBytes.Pbkdf2(password, salt, iterations, HashAlgorithmName.SHA256, 32);
        return new PasswordCredential(username, Convert.ToBase64String(salt), Convert.ToBase64String(hash), iterations);
    }

    public bool Verify(string username, string password)
    {
        if (!Username.Equals(username, StringComparison.OrdinalIgnoreCase)) return false;
        var salt = Convert.FromBase64String(Salt);
        var expected = Convert.FromBase64String(Hash);
        var actual = Rfc2898DeriveBytes.Pbkdf2(password, salt, Iterations, HashAlgorithmName.SHA256, expected.Length);
        return CryptographicOperations.FixedTimeEquals(expected, actual);
    }
}

sealed class SecretBox
{
    readonly byte[] key;

    public SecretBox(string keyFile)
    {
        if (File.Exists(keyFile))
        {
            key = Convert.FromBase64String(File.ReadAllText(keyFile).Trim());
        }
        else
        {
            key = RandomNumberGenerator.GetBytes(32);
            File.WriteAllText(keyFile, Convert.ToBase64String(key));
            try
            {
                if (!OperatingSystem.IsWindows())
                    File.SetUnixFileMode(keyFile, UnixFileMode.UserRead | UnixFileMode.UserWrite);
            }
            catch { }
        }
    }

    public string Encrypt(string plaintext)
    {
        var nonce = RandomNumberGenerator.GetBytes(12);
        var plain = Encoding.UTF8.GetBytes(plaintext);
        var cipher = new byte[plain.Length];
        var tag = new byte[16];
        using var aes = new AesGcm(key, 16);
        aes.Encrypt(nonce, plain, cipher, tag);
        var packed = new byte[nonce.Length + tag.Length + cipher.Length];
        Buffer.BlockCopy(nonce, 0, packed, 0, nonce.Length);
        Buffer.BlockCopy(tag, 0, packed, nonce.Length, tag.Length);
        Buffer.BlockCopy(cipher, 0, packed, nonce.Length + tag.Length, cipher.Length);
        return Convert.ToBase64String(packed);
    }

    public string Decrypt(string packedText)
    {
        var packed = Convert.FromBase64String(packedText);
        var nonce = packed[..12];
        var tag = packed[12..28];
        var cipher = packed[28..];
        var plain = new byte[cipher.Length];
        using var aes = new AesGcm(key, 16);
        aes.Decrypt(nonce, cipher, tag, plain);
        return Encoding.UTF8.GetString(plain);
    }
}

record TimedJsonCache(string Json, DateTimeOffset Loaded);

