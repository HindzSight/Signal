# Signal for Android

Shares a folder from your phone the same way the desktop app does: an in-app
HTTP server streams files straight off storage, and a bundled `cloudflared`
opens the Quick Tunnel. Distributed as an APK on GitHub Releases (not the Play
Store), arm64 phones on Android 11+.

## How it fits together

- `ShareServer.kt` / `ShareManager.kt` — Kotlin port of `src/server.js`. Same
  routes, JSON, passcode and session behaviour, so the React dashboard
  (`frontend/dist`) and the recipient page run unchanged. **Change both servers
  together**; `ShareServerTest.kt` mirrors `test/server.test.js`.
- `MainActivity.kt` — WebView showing the dashboard on `127.0.0.1`, the folder
  picker, and the "All files access" prompt. The dashboard and `/api` need a
  per-launch cookie, so other apps on the phone can't drive the server.
- `SignalService.kt` — foreground service (with wake/Wi-Fi locks) that runs
  only while a share is active, so downloads continue with the screen off.
- `cloudflared/android_dns.go` — Cloudflare's own linux-arm64 build can't
  resolve DNS on Android (there's no `/etc/resolv.conf`), so
  `scripts/build-cloudflared-android.sh` builds the pinned release from source
  with this file added. It ships as `lib/arm64-v8a/libcloudflared.so`, because
  the native library dir is the only place Android lets an app run a binary
  from.

## Build locally

Needs Node 20+, Go, JDK 17, Gradle 8.11+ and the Android SDK (platform 35).

```bash
npm ci && npm run build                     # dashboard -> frontend/dist
scripts/build-cloudflared-android.sh        # cloudflared -> app/src/main/jniLibs
cd android && gradle testReleaseUnitTest assembleRelease
# -> app/build/outputs/apk/release/app-release.apk (debug-signed without a keystore)
```

To bump cloudflared, pass a version: `scripts/build-cloudflared-android.sh 2027.1.0`
(and update the default in the script).

## Release signing (one-time)

Every release must be signed with the same key, or phones can't update. Create
it once and **back it up**. If you lose it, users have to uninstall to upgrade.

```bash
keytool -genkeypair -v -keystore signal.keystore -alias signal -keyalg RSA -keysize 4096 -validity 10000
base64 -i signal.keystore | pbcopy          # macOS; paste as the secret below
```

Repository secrets used by `.github/workflows/release.yml`:
`SIGNAL_KEYSTORE_BASE64`, `SIGNAL_KEYSTORE_PASSWORD`, `SIGNAL_KEY_ALIAS`,
`SIGNAL_KEY_PASSWORD`. The Android job fails without them rather than ship an
APK that can't be updated.

## Installing

Download `Signal-x.y.z-arm64.apk` from Releases, allow your browser to
"Install unknown apps", open it. On first launch grant "All files access" and
notifications.

Folders must be on the phone's storage or SD card (not Google Drive or the
Downloads shortcut). Android won't let any app pick the root of `Download`
itself, so choose a subfolder.
