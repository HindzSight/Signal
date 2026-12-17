# Signal - Folder Share Dashboard

[![Latest release](https://img.shields.io/github/v/release/HindzSight/Signal?label=latest%20release)](https://github.com/HindzSight/Signal/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Beam a folder straight from your computer to anyone, through a temporary,
passcode-protected Cloudflare Quick Tunnel - and watch their downloads in real
time. Files are never uploaded to this app or any storage provider; they stream
directly off your disk while the tunnel is open.

Signal is free and open source. **[hindzsight.github.io/Signal](https://hindzsight.github.io/Signal/)**
has the full pitch and always links the latest build for your platform, or grab
it straight from **[the releases page](https://github.com/HindzSight/Signal/releases/latest)**.
Mac, Windows, Linux and Android, no separate `cloudflared` install needed, it's bundled in.

> 📖 **Just want to run it?** See **[RUNNING.md](RUNNING.md)** for a step-by-step
> local setup guide.

## Screenshots

| Sender dashboard | Recipient page |
|---|---|
| ![Signal homepage](docs/screenshots/homepage.png) | ![Recipient file browser](docs/screenshots/receiver.png) |

Recipients can also select multiple files (or a whole folder) and download them all at once:

![Multi-select download on the recipient page](docs/screenshots/receiver-select.png)

Both screens are built with [Liquid Glass UI](https://liquidglass.onemorethink.dev),
and you can click through live demos of each on
[the landing page](https://hindzsight.github.io/Signal/) (nothing is shared; the
network is faked in your browser).

## Releases

Every release ships installers for macOS (Apple Silicon and Intel), Windows,
Linux and Android, built by [`release.yml`](.github/workflows/release.yml). The
full list with notes is on **[the releases page](https://github.com/HindzSight/Signal/releases)**.

| Version | Highlights |
|---|---|
| [v0.5.2](https://github.com/HindzSight/Signal/releases/tag/v0.5.2) | Links are handed out only once they really open (new tunnels can take about a minute), so recipients no longer hit errors on fresh links. |
| [v0.5.1](https://github.com/HindzSight/Signal/releases/tag/v0.5.1) | Android: shares open (cloudflared now trusts Android's certificate store), shorter tunnel errors, asks once to skip battery optimisation. |
| [v0.5.0](https://github.com/HindzSight/Signal/releases/tag/v0.5.0) | Recipient page rebuilt with Liquid Glass (glass checkboxes, cleaner toolbar). Android: in-app folder browser that can share any folder, `Download` included. |
| [v0.4.0](https://github.com/HindzSight/Signal/releases/tag/v0.4.0) | Liquid Glass dashboard on desktop and Android. |
| [v0.3.0](https://github.com/HindzSight/Signal/releases/tag/v0.3.0) | First Android APK; dashboard locked to a per-launch token; zip, range and passcode hardening; pinned, checksummed cloudflared. |
| [v0.2.1](https://github.com/HindzSight/Signal/releases/tag/v0.2.1) | Desktop builds for Mac, Windows and Linux. |

## How it works

- A local **Node HTTP server** (`src/`) spawns `cloudflared`, opens the native OS
  folder picker, streams files with HTTP range/resume support, and pushes live
  transfer telemetry over Server-Sent Events.
- The **dashboard UI** (`frontend/`) is a Vite + React + TypeScript app using
  [Liquid Glass UI](https://liquidglass.onemorethink.dev) controls (vendored in
  `frontend/src/components/liquid-glass/`, MIT) with a custom "SIGNAL" theme. The Node server serves the built app to you locally; your recipients
  only ever see the `/s/<id>` recipient page (`frontend/src/recipient/`) through the tunnel.

## Android app

An arm64 APK (Android 11+) is attached to each release as
`Signal-x.y.z-arm64.apk`. It runs the same dashboard and recipient page, with a
bundled `cloudflared`, and keeps sharing with the screen off while a share is
active. Install it from the file, since it's not on the Play Store. Build and
signing details are in [android/README.md](android/README.md).

## Desktop app (Mac / Windows / Linux)

Signal also ships as a native Electron app with `cloudflared` bundled inside,
so there's nothing separate to install - download, open, choose a folder.

- **Download**: grab the latest installer from the
  [Releases page](https://github.com/HindzSight/Signal/releases):
  - **Mac, Apple Silicon (M1/M2/M3/M4/M5)**: `Signal-x.y.z-arm64.dmg`
  - **Mac, Intel**: `Signal-x.y.z.dmg` (no `arm64` in the name)
  - **Windows**: `Signal Setup x.y.z.exe`
  - **Linux**: `Signal-x.y.z.AppImage` - `chmod +x` it, then run it directly;
    no installation step needed.

  Picking the wrong Mac build still works via Rosetta 2 translation, just
  slower - use the `arm64` one if you're on an M-series chip.
- **Unsigned builds**: these aren't code-signed (no Apple/Windows developer
  certificate), so the OS will warn on first launch.
  - **Windows**: SmartScreen shows "unknown publisher" - click **More info** >
    **Run anyway**.
  - **Mac**: right-click the app > **Open** > **Open** again. If macOS instead
    says *"Signal" is damaged and can't be opened* - this is Gatekeeper being
    stricter about unsigned Apple Silicon builds than the older "unidentified
    developer" prompt, not an actually corrupted download. Open Terminal and run:
    ```bash
    xattr -cr /Applications/Signal.app
    ```
    (or wherever you moved the app), then open it again. This strips the
    quarantine flag the browser attached to the download.

  This is a one-time step per machine.
- **Build it yourself** instead of downloading:
  ```bash
  npm ci
  npm run icons                                       # only needed once, or after changing build/icon.png
  node scripts/fetch-cloudflared.mjs win32-x64         # or: darwin-x64 darwin-arm64 / linux-x64
  npm run electron:build:win                           # or: electron:build:mac / electron:build:linux
  ```
  Installers land in `release/`.
- **Cutting a release**: push a version tag and GitHub Actions builds all
  three platforms and attaches them to a new Release automatically -
  see [`.github/workflows/release.yml`](.github/workflows/release.yml).
  ```bash
  git tag v0.2.0 && git push origin v0.2.0
  ```

## Requirements

- Node.js 20+
- [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
  installed and available on `PATH` (not needed for the desktop app above, which bundles it)

## Run

Build the dashboard once, then start the server:

```powershell
# Windows (PowerShell)
npm.cmd run build   # installs frontend deps + builds frontend/dist
npm.cmd start       # prints the dashboard link (http://127.0.0.1:8787/?token=...)
```

```bash
# macOS / Linux
npm run build   # installs frontend deps + builds frontend/dist
npm start       # prints the dashboard link (http://127.0.0.1:8787/?token=...)
```

Open the link it prints (the token in it locks the dashboard to you, so other
local programs can't create shares), choose a folder, open a secure channel, and send
the public link and passcode **separately**. Closing the service stops every share.

> If `frontend/dist` is missing (you skipped the build), the server automatically
> falls back to the lightweight inline dashboard - nothing breaks.

## Develop the UI

Run the backend and the Vite dev server (with hot reload) side by side:

```powershell
# Windows (PowerShell)
npm.cmd start          # terminal 1 - backend on :8787
npm.cmd run dev:ui     # terminal 2 - Vite on http://127.0.0.1:5173
```

```bash
# macOS / Linux
npm start          # terminal 1 - backend on :8787
npm run dev:ui     # terminal 2 - Vite on http://127.0.0.1:5173
```

Open the backend's printed link once (it sets the access cookie, which the
Vite page then shares), then use http://127.0.0.1:5173. Vite proxies `/api`, `/s/`, and the recipient stylesheet to the backend, so the
dev server behaves exactly like production.

The landing page (hindzsight.github.io/Signal) lives in `frontend/site/` and
shares the dashboard's theme and [Liquid Glass](https://liquidglass.onemorethink.dev)
components. Preview it with `npm --prefix frontend run dev:site`; pushing to
`main` deploys it through `.github/workflows/pages.yml`.

## Security notes

- The dashboard binds only to loopback. Public file pages are reachable only
  through the Cloudflare tunnel, and only after the recipient enters the passcode.
- Passcodes are stored as a salted scrypt hash; sessions are HMAC-signed cookies.
- File requests are path-contained and reject symlinks that escape the shared folder.

## Test

```powershell
npm.cmd test    # Windows (PowerShell)
```

```bash
npm test        # macOS / Linux
```

## Contributing

Bug reports, feature ideas, and PRs are welcome - see
[CONTRIBUTING.md](CONTRIBUTING.md) for how the project is laid out, coding
conventions, and what to check before opening a PR.

## License

[MIT](LICENSE) - © 2026 Manan Jain
