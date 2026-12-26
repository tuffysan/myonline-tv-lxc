param(
  [string]$RepoPath = (Join-Path $PSScriptRoot '..')
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = (Resolve-Path -LiteralPath $RepoPath).Path
Write-Host 'Scanning build/test/release/deployment/update scripts for forbidden runtime dependencies...'

# Preserve the original release policy; include common package-install commands.
$forbiddenRuntimeTokens = @(
  ('py' + 'thon3'),
  ('py' + 'thon.exe'),
  ('py' + 'thon3.exe'),
  ('p' + 'y.exe'),
  ('p' + 'ip3'),
  ('p' + 'ip.exe'),
  ('p' + 'ip install'),
  ('py' + 'thon -m'),
  ('yt' + '-dlp')
)
$extensions = @('.ps1','.cmd','.sh','.yml','.yaml')
$scriptFiles = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force |
  Where-Object { $extensions -contains $_.Extension -and $_.FullName -notmatch '[\\/](?:\.git|bin|obj|node_modules)[\\/]' })
$dependencyHits = @(
  foreach ($file in $scriptFiles) {
    foreach ($token in $forbiddenRuntimeTokens) {
      foreach ($match in @(Select-String -LiteralPath $file.FullName -SimpleMatch $token)) {
        [PSCustomObject]@{ File=$file.FullName.Substring($root.Length).TrimStart('\','/'); Line=$match.LineNumber; Text=$match.Line.Trim() }
      }
    }
  }
)
if ($dependencyHits.Count -gt 0) {
  $dependencyHits | Sort-Object File,Line -Unique | Format-Table -AutoSize | Out-Host
  throw 'Forbidden runtime dependency detected. MyOnlineTV distribution tooling must remain .NET/PowerShell/POSIX-shell only.'
}

# The independently managed bridge must never be bundled or launched by the product installer.
if (Test-Path -LiteralPath (Join-Path $root 'scripts/youtube-bridge')) {
  throw 'Experimental YouTube bridge must remain outside the product distribution.'
}
$installers = @('install-lxc.sh','update-from-github.sh','scripts/install-local.sh','scripts/update-local.sh')
foreach ($relativePath in $installers) {
  $file = Join-Path $root $relativePath
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required installer missing: $relativePath" }
  if (Select-String -LiteralPath $file -SimpleMatch -Pattern @('scripts/youtube-bridge','MYONLINE_YOUTUBE_BRIDGE','myonlinetv-youtube-bridge')) {
    throw "Installer must not manage the independent YouTube bridge: $relativePath"
  }
}
Write-Host 'PASS: distribution tooling has no forbidden runtime dependency and does not manage the experimental bridge.'
