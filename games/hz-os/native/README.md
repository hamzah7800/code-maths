# HZ OS 0.1 native companion (optional, Linux)

A small Rust HTTP/1.1 runtime for HZ OS 0.1. It binds to loopback only and exposes a narrow, allowlisted API for real host integrations. It is **not** a shell, a remote access server or a replacement for a Linux distribution.

## Build and run (Linux)

Requirements: Rust stable (edition 2021, std only — there are no external crates), a Linux linker/toolchain, and whichever host tools you want to integrate (`wine`, `java`, package manager, etc.).

```bash
cargo build --release --manifest-path games/hz-os/native/Cargo.toml
./games/hz-os/native/target/release/hz-os-native
```

The process prints:

- the loopback URL (default `http://127.0.0.1:47800`),
- the allowed browser origins,
- a single-use pairing code in the form `XXXX-XXXX-XXXX`.

Open HZ OS → **Linux Native**, enter the URL and pairing code. After successful pairing the code rotates; tokens are random and invalidated on unpair or restart.

Environment variables:

- `HZ_NATIVE_PORT` — loopback port, integer >= 1024, default `47800`.
- `HZ_NATIVE_ORIGINS` — comma-separated extra browser origins (`http://` or `https://`), added to the defaults `http://localhost:8787`, `http://127.0.0.1:8787`, `https://koma-reader-hz.netlify.app`, `https://hamzah7800.github.io`.

## Security model

- **Loopback only**: binds `127.0.0.1:<port>`; no `0.0.0.0`, no remote access, no TLS termination.
- **Origin allowlist**: every `/api/*` request must carry an allowed `Origin`. Missing origin and `Origin: null` (sandboxed iframes) are rejected with `403 ORIGIN_NOT_ALLOWED`. CORS methods are fixed to `GET, POST, OPTIONS` and headers to `Authorization, Content-Type, Accept`.
- **Pairing**: `POST /api/pair` needs an allowed origin and the current code. Five failed attempts lock pairing for 30 seconds (`PAIRING_LOCKED`). Codes and tokens are generated from OS randomness, codes are single-use and rotate.
- **Session auth**: all other endpoints require `Authorization: Bearer <token>` and return `401 NATIVE_UNAUTHORISED` otherwise.
- **Explicit approval**: app launch, Minecraft launch, Wine run, package install and package uninstall all require `approve: true` in the JSON body; missing approval returns `400 APPROVAL_REQUIRED`.
- **No shell**: no `sh`, `bash`, `zsh`, `sudo` or unrestricted command endpoint exists. Programs run with argument arrays; Wine uses `wine cmd /c <bat>` with `WINEPREFIX` set from an approved prefix; package actions use detected `apt-get`/`dnf`/`pacman` (with `pkexec` only when not root, so polkit shows its own dialog). The runtime never invokes `sudo` and never asks for passwords.
- **Approved applications only**: fixed allowlist in `src/apps.rs` (`APPROVED_APPS`: Firefox, GIMP, VLC, htop, VS Code, LibreOffice and SuperTuxKart). Arbitrary executables, terminals and shell commands are deliberately excluded and rejected (`APP_NOT_APPROVED`).
- **Process tracking**: only processes started by the runtime are tracked; terminate sends SIGTERM then SIGKILL to a tracked pid only. stdout/stderr are captured with a bounded buffer.
- **Files**: roots are canonical directories under `$HOME` (`Desktop`, `Documents`, `Downloads`, `Pictures`). Paths must be relative, contain no `..`, no NUL, and resolve (after canonicalisation) inside the selected root. Symlinks are skipped in listings and refused for reads/writes/renames; writes go to a temp file then rename; file sizes are bounded; rename rejects separators and existing targets.
- **Minecraft**: detection and launch only. Auth is entirely inside the user's launcher; the runtime never reads accounts/tokens files, never asks for Microsoft passwords and never bypasses ownership checks. Launch uses fixed `--launch <instance>` arguments with the detected launcher binary.
- **Wine/`.bat`**: detects real `wine`/`wine64`, version, architecture and prefixes (`~/.wine`, `WINEPREFIX`, common compat locations under `$HOME`). `bat-source` classifies input: Windows batch (`windows-batch`) vs Linux shell script (`.sh`/shebang, `linux-shell-script`) vs other. Run requires `approve: true`, a reviewed FNV-1a 64 source hash matching the current file, a file inside approved roots, an approved prefix and an approved working directory. The UI requires a confirmation dialog per run and shows the source; `.bat` files are never auto-run by HZ OS.
- **Packages**: fixed allowlist (`firefox`, `gimp`, `vlc`, `htop`, `code`, `libreoffice`, `supertuxkart`), detected host package manager only, explicit approval, no silent elevation (`ELEVATION_REQUIRED` when neither root nor `pkexec` is available).
- **HTTP limits**: headers capped, body capped (1 MiB), chunked request bodies rejected, JSON parser has a depth limit and rejects trailing characters, request path must start with `/`.

## API summary

All endpoints are under `/api/`. Responses are JSON; errors are `{ "ok": false, "error": "...", "code": "..." }`.

- `POST /api/pair` `{ code }` → `{ ok, sessionToken, runtimeVersion, loopback: { address, port }, note }` (single-use code; code rotates after success; token lives until unpair/restart)
- `GET /api/status` → `{ ok, runtime, system, loopback, capabilities, allowedOrigins? }`
- `POST /api/unpair`
- `GET /api/apps`; `POST /api/apps/launch` `{ appId, approve: true }`
- `GET /api/processes`; `GET /api/processes/logs?id=...`; `POST /api/processes/terminate` `{ id }`
- `GET /api/fs/roots`; `GET /api/fs/list?root=&path=`; `GET /api/fs/read?root=&path=&encoding=utf8|base64`; `POST /api/fs/write` `{ root, path, content, encoding }`; `POST /api/fs/mkdir`; `POST /api/fs/rename` `{ root, path, newName }`; `POST /api/fs/delete`
- `GET /api/minecraft/status`; `GET /api/minecraft/logs?id=...`; `POST /api/minecraft/launch` `{ instanceId, approve: true }`
- `GET /api/wine/status`; `GET /api/wine/bat-source?path=...`; `POST /api/wine/run` `{ kind: 'bat'|'exe', path, prefixId, workDir, approve: true, sourceHash? }`
- `GET /api/packages`; `POST /api/packages/install` `{ packageId, approve: true }`; `POST /api/packages/uninstall` `{ packageId, approve: true }`

## Development status and limits

- Built with zero external crates (std only) so it can be checked without network access or host build-script linking: `cargo check --manifest-path games/hz-os/native/Cargo.toml --target x86_64-unknown-linux-gnu`.
- Verified in this workspace only with `cargo check` on a Linux target from a Windows development host. The binary could not be linked or executed here (no Linux linker/WSL/Wine on the dev machine), so real Linux execution, Wine prefixes, Minecraft launchers, BAT execution and package-manager actions are **unverified** and must be tested on a Linux host.
- The native companion serves only loopback HTTP for local HZ OS use. Do not expose the port through a proxy or bind it to another interface.
- Front-end UI tests against a mock native server check interaction and payloads; they do not replace real Linux verification.
