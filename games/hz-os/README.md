# HZ OS 0.1 — browser desktop with an optional Linux companion

HZ OS 0.1 is a browser-first, installable desktop PWA. It runs fully in a modern browser with no server or local installer. An optional Rust native Linux companion adds real host integrations (processes, approved folders, Wine, Minecraft launchers and host packages).

**HZ OS is not a bootable Linux distribution, emulator or remote desktop.** The browser part never fakes Linux system info, Wine, Minecraft or package installs. Anything that needs the host computer is clearly marked as native runtime required, and works only after you pair the optional companion.

## Run the browser desktop

From the project root:

```bash
PORT=8831 node proxy-server.mjs
# open http://localhost:8831/games/hz-os/
```

Any static HTTP server works. Serve over `http://localhost`/`http://127.0.0.1` or HTTPS so the service worker, IndexedDB and PWA install are available.

## What works in the browser

- Desktop shell: dark navy/black blue theme, wallpapers, desktop icons, start menu with search, taskbar, tray, clock/date, context menus, keyboard shortcuts, fullscreen toggle.
- Windows: drag, resize (edges and corners stay clickable outside the rounded clipping), minimise, maximise, snap left/right (drag to edge or keyboard), focus switching, restore session on reload (lightweight apps by default, never heavy games/demos), low-memory mode.
- Files: browser virtual filesystem in IndexedDB. Create folders, upload, rename, delete, edit text files, export/download; binary files are stored as base64. Native approved-folder mode needs the paired companion.
- App Store: install/uninstall web apps and web games as shortcuts, favourites, filter/search, "Installed" and updates views. Native Linux packages show explicit native-required state in browser-only mode.
- Web Games: library of custom Code Maths games plus built-in Byte Runner. Search, categories, favourites, recents, custom `http(s)://` URL validation, fullscreen, Gamepad API detection, fallback original-tab link. All game frames are sandboxed with `allow-scripts allow-pointer-lock` only (no `allow-same-origin`, no top navigation, no popups, `referrerpolicy=no-referrer`); fullscreen uses `allowfullscreen` and a restricted `allow` attribute (`gamepad; fullscreen; autoplay`). Native Linux games are listed separately and never launched silently.
- WASM Lab: lazy loads the Rust `hz-core` WASM only when you click run/benchmark (or open the lab action), detects WASM/SIMD/threads honestly, compares scalar WASM, SIMD WASM and a JavaScript fallback on identical inputs (CRC-32, FNV-1a, byte sum), measures timing, supports a Worker (when available) and releases memory. No speed-up is claimed without a measurement.
- WebGL Lab: real WebGL1/2 capability diagnostics (renderer/vendor through the browser's debug extension when available), live 3D test scene with measured FPS, context-loss test and restore handling, stop/dispose.
- Settings: appearance (wallpaper, theme, accent, motion, clock seconds), low-memory mode, session restore, JS heap measurement where the browser exposes `performance.memory`, storage estimate, backup export (JSON download), backup import, full reset. Install PWA button is enabled only when the browser fires `beforeinstallprompt`.
- About, Calculator, Notes: About states the honest scope; Calculator uses a safe arithmetic parser (no `eval`); Notes persists in IndexedDB.

Open apps close and restore through `localStorage`/IndexedDB state. No passwords, Microsoft tokens or native session tokens are written to IndexedDB or backups. The native session token lives only in memory and `sessionStorage` and is removed on unpair/reset.

## Optional native Linux companion

See [`native/README.md`](native/README.md). Short version, on a Linux host with Rust:

```bash
cargo build --release --manifest-path games/hz-os/native/Cargo.toml
./games/hz-os/native/target/release/hz-os-native
```

The companion binds only to `127.0.0.1:47800` (override with `HZ_NATIVE_PORT`), prints a single-use pairing code, and rotates it after pairing. Open **HZ OS → Linux Native**, enter the loopback URL and code to pair. Default allowed browser origins are `http://localhost:8787`, `http://127.0.0.1:8787`, `https://koma-reader-hz.netlify.app` and `https://hamzah7800.github.io`; add local origins with `HZ_NATIVE_ORIGINS` (comma separated).

Browser-only vs native-required:

| Feature | Browser-only | With paired native companion |
| --- | --- | --- |
| Desktop, Files (virtual), Store web apps/games, WASM Lab, WebGL Lab | Works | Works |
| Linux system info, approved apps, process list/logs/terminate | Browser info only, clearly labelled | Real host info via allowlisted APIs |
| Browse/edit host folders | Virtual FS only | Desktop/Documents/Downloads/Pictures under `$HOME` only |
| Store native Linux packages | Not available, labelled native runtime required | Host package manager only (`apt`, `dnf` or `pacman`), explicit approval, root or `pkexec` dialog |
| Minecraft | Detection not faked | Finds Java, launchers (Prism, MultiMC, ATLauncher, GDLauncher, official launcher), instances, missing deps, logs and launches after confirmation |
| Wine / `.exe` / `.bat` | Not faked | Real Wine detection/version/prefixes; inspect BAT source + hash, confirm, run through `wine cmd /c` |

Safety rules enforced in the native companion: loopback binding only, strict `Origin` allowlist (missing and `null` origins rejected), Bearer session token, explicit `approve: true` for every launch/install/Wine run, fixed application and package allowlists, no unrestricted shell, argument arrays with no shell interpreter, path traversal/symlink rejection, approved folders only, no silent administrator rights (`sudo` is never invoked), and Microsoft sign-in only inside the user's own launcher (never asks for passwords or reads launcher tokens).

## Honest limits and environment notes

- HZ OS is not a Linux distribution and cannot boot or replace the host OS.
- `.bat` files run only through Wine's `cmd /c` inside the selected Wine prefix; no `.bat` is ever executed by a Linux shell. Linux shell scripts (`.sh` or `#!/bin/sh`/`bash` detection) are refused and shown as Linux shell scripts. Downloaded `.bat` files are never auto-run; the UI shows source, location and hash and requires confirmation each time.
- Microsoft authentication is not implemented in HZ OS. Use your launcher's own sign-in.
- The native companion was `cargo check`-verified only for `x86_64-unknown-linux-gnu` in this repository's Windows development host. It was **not executed** here, so real Linux/Wine/Minecraft/BAT/package-manager behavior must be verified on a Linux machine. Browser tests can only exercise the UI against a mock native API.
- Tests added: `tests/hz-os-unit.mjs` (Node/static/WASM), `tests/hz-os-browser.mjs` (Playwright browser-only flows), `tests/hz-os-native-mock.mjs` (Playwright + loopback mock native runtime). Run them after serving the project locally as those scripts describe.
- No push or deploy is done for HZ OS from this workspace.
