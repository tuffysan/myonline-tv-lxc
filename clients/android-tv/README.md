# MyOnline TV for Android TV / Google TV

Native Android TV APK **20.2.0**, independently versioned from the server. Recommended server: MyOnline TV v41.3.4 or newer.

## What's new
- Programme guide displays every visible channel in channel-number order, even without XMLTV data. Now, Tonight and Tomorrow use the TV's local timezone. Filter by source, group or search; play any row.
- Load the channel list before the EPG, keep it available on feed failure; refresh independently. Respect server-side hidden groups, hidden channels and aliases.
- Searchable source/group and visible movie/series category selection with a single scrolling list and D-pad focus styling.
- Media3 player with searchable live channel selection, previous/next, Play/Pause, Stop, buffer status, bounded automatic live recovery, VOD position/seek controls, and safe session cancellation/release.
- Share origin-scoped in-memory authentication across screens and playback. No password is persisted. Remote servers require HTTPS; explicit local LAN HTTP is supported for LXC.

## Build and verification
The Android TV APK workflow runs `gradle --no-daemon :app:testDebugUnitTest :app:assembleDebug` and verifies the APK package and signature. The direct download is a debug-signed test build, not a Google Play production build. Previous debug signers can differ between CI runners; Android may require uninstalling an older APK before sideloading (local app settings are removed on uninstall).

Physical TV validation: connect to your LXC, verify login and each screen, Guide early channels and no-EPG channels, D-pad focus, Stop, quick channel changes, video buffering and return navigation. Validate actual IPTV playback on the target TV; JVM tests do not replace device tests.
