# Web Proxy 13.5 — external services, hosting and deployment

Web Proxy 13.5 keeps the normal Netlify `/api/web` HTTP proxy and adds six features:

1. real WebSocket (`ws://` and `wss://`) relay
2. WebRTC ICE/STUN/TURN support with external coturn UDP relay and browser data channels
3. encrypted, host-isolated login sessions and upstream cookies
4. legitimate browser DRM/EME passthrough (never decrypted or bypassed)
5. real service workers on isolated per-site origins
6. a persistent Cloudflare WARP gateway with health checks, connect/disconnect control and automatic normal-proxy fallback

**Netlify Functions are short-lived and cannot host WebSockets, a persistent WARP tunnel, wildcard service-worker origins or a TURN relay.** Netlify remains the normal HTTP proxy and fallback. The features below need services on a long-lived host that you control. No MDM, school network filter, DNS filter, administrator policy or DRM protection is bypassed.


## Web Proxy 13.5 — WASM, transports and graphics compatibility

Web Proxy 13.5 keeps the validated existing HTTP server architecture, SSRF/DNS-pinning/TLS/redirect/cookie/streaming protections and the stable server-side rewriter as the production path. It adds measured compatibility work without adding hosting requirements, environment variables, secrets, VPS dependencies or fake protocol support:

- **Transport abstraction and status:** `proxy-lib/transport-status.mjs` reports HTTP as the only operational transport. Wisp v2, Epoxy and Libcurl require a persistent Wisp WebSocket backend; Netlify Functions cannot accept persistent upgrades and no Wisp backend is configured, so health/UI report them as `unsupported by deployment` / `unavailable`. No fake Wisp URL or UDP relay is created. Netlify Server with persistent WebSockets is documented only as a possible future route and was not migrated or enabled.
- **Library audit (not production dependencies):** Scramjet `@mercuryworkshop/scramjet` 2.1.0 (AGPL-3.0-only, evaluated, not adopted), proxy-transports 1.0.2 (MIT, abstraction implemented locally), epoxy-transport 3.0.2 (AGPL-3.0-only, requires Wisp; not bundled), libcurl-transport 2.0.6 (AGPL-3.0-only, requires Wisp; not bundled), wisp-protocol v2 (documented, not deployed), Ultraviolet (deprecated/archived; not adopted), lol-html 3.0.3 (BSD-3-Clause; not adopted in the browser), Oxc (MIT; JS AST rewriting not adopted), InvisiProxyLTS v8.5.2.1 (AGPL-3.0; reference only). Full reasons are in the health `transportResearch` field.
- **Measured WebAssembly engine (experimental, diagnostics only):** `proxy/wasm/rewriter` is a small Rust crate compiled to `proxy/rewriter-core.wasm` (scalar) and `proxy/rewriter-core-simd.wasm` (SIMD). It absolutizes root-relative URL attributes in HTML and root-relative `url(...)` values in CSS, with an identical JavaScript fallback in `proxy/rewriter-engine.js`. It is lazy-loaded only when the diagnostics **WASM rewriter test** button is pressed; startup and production proxying never load it. The stable server rewriter remains responsible for all production HTML/CSS/JS/URL/worker rewriting. Build with a local `wasm32-unknown-unknown` Rust target, for example:

```bash
RUSTFLAGS="-C target-feature=+simd128" cargo build --manifest-path proxy/wasm/rewriter/Cargo.toml --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/hz_proxy_rewriter.wasm proxy/rewriter-core-simd.wasm
cargo build --manifest-path proxy/wasm/rewriter/Cargo.toml --release --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/hz_proxy_rewriter.wasm proxy/rewriter-core.wasm
```

  The self-test reports real fetch/init timings, fixture agreement, iterations, bytes processed, WASM-vs-JS timing and SIMD/threads/SharedArrayBuffer feature detection. Threads are only reported available when `SharedArrayBuffer` and cross-origin isolation are present; Netlify Functions do not set cross-origin isolation headers, so the engine does not pretend threaded WASM works. A Worker self-check is attempted where browser policy permits it.
- **Graphics diagnostics:** `proxy/gpu-diagnostics.js` is lazy-loaded by the diagnostics **Graphics diagnostics** button. It probes Canvas 2D, WebGL 1, WebGL 2, shader compile/link, texture upload/readback, short draw timing and real WebGL context-loss/restoration, reporting measured statuses (`available`, `blocked by browser`, `unavailable`, `failed`, `not tested`). Hardware acceleration is inferred from the renderer string (software renderers such as SwiftShader are reported as software); driver strings are never spoofed. WebGL is a graphics API, not a transport.
- **Service worker / worker / modern web boundaries:** Service workers still require the isolated per-site origin gateway; the sandboxed opaque-origin iframe is reported as unsupported. Dedicated Worker capability is tested with a real Blob Worker message. Existing worker/SharedWorker/module/import-map/blob/WebSocket/range/streaming behaviour remains in the stable server engine. No global built-in constructor replacement, `Function.prototype.toString` spoofing or invasive Proxy/Reflect traps are added.
- **Diagnostics honesty:** the Transport and engine status panel and diagnostics rows distinguish available, unavailable, blocked by browser, unsupported by deployment, failed and not tested. Health-derived rows are notes, not green passes; only measured probes mark green.

## What runs where

| Component | Host | Why |
| --- | --- | --- |
| `netlify/functions/web.mjs` at `/api/web` | Netlify | Normal HTTP proxy, rewriting, diagnostics, encrypted login cookie jar, shim injection. Serverless fallback. |
| `warp-gateway.mjs` at `https://gateway.example.com` | Long-lived VPS/container/home server | Persistent Cloudflare WARP tunnel, WebSocket relay, WARP health/control, ICE endpoint. |
| `site-origin-gateway.mjs` (or the listener embedded in `warp-gateway.mjs`) at `https://*.site.example.com` | Long-lived host behind wildcard DNS/TLS | Real service-worker origins and native per-site cookies. |
| coturn | Long-lived host with a public IP | TURN UDP relay for WebRTC media/data channels. |
| Cloudflare WARP client | Same host as `warp-gateway.mjs` | Provides the local WARP proxy (`http://127.0.0.1:40000` or `socks5://127.0.0.1:40000`). |
| `proxy-server.mjs` | Local development / self-hosting | Local static site + `/api/web` + WebSocket relay. |

Useful local equivalents:

- `npm run dev` — normal proxy on `http://localhost:8787/` with a real WebSocket relay at `ws://localhost:8787/api/web/ws` and an ephemeral login-session secret.
- `npm run dev:warp` — WARP gateway on `http://127.0.0.1:8788` (requires a separate WARP local proxy).
- `npm run dev:site` — isolated site-origin gateway on `http://127.0.0.1:8790`; local URLs use `http://s-<base32-host>.localhost:8790/`.

## 1. Normal backend and Netlify environment

Set these in Netlify → Site configuration → Environment variables (never commit secrets):

| Variable | Default | Purpose |
| --- | --- | --- |
| `WEB_PROXY_ENABLED` | `true` | Set `false` to disable `/api/web`. |
| `WEB_PROXY_SESSION_SECRET` | unset | **Required for login sessions in production.** At least 16 characters; strong random value. Without it the hosted backend reports login sessions unsupported. `proxy-server.mjs` and the gateway generate an ephemeral secret locally and warn that logins last only until restart. |
| `WEB_PROXY_LOGIN_SESSIONS` | `true` | Set `false` to turn the cookie jar off while keeping the secret. |
| `WEB_PROXY_SESSION_TTL_SECONDS` | `604800` | Login session cookie lifetime (60 s to 30 days). |
| `WEB_PROXY_WS_GATEWAY_URL` | unset | Public `ws://` or `wss://` WebSocket relay endpoint advertised to proxied pages, e.g. `wss://gateway.example.com/api/web/ws`. Netlify cannot host the relay itself. |
| `WEB_PROXY_STUN_URLS` | `stun:stun.cloudflare.com:3478` | Comma-separated STUN URLs injected into proxied pages. |
| `WEB_PROXY_TURN_URLS` | unset | Comma-separated TURN URLs, e.g. `turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp`. |
| `WEB_PROXY_TURN_SECRET` | unset | coturn `static-auth-secret`; used for time-limited HMAC-SHA1 TURN REST credentials. Never expose it to the browser. |
| `PROXY_SITE_DOMAIN` | unset | Wildcard domain for isolated service-worker origins, e.g. `site.example.com`. Show the same value to the UI via the gateway health report or `proxy/config.js` (`siteOrigin`). |
| `PROXY_SITE_SCHEME` | `https` (`http` for `localhost`) | Public scheme for isolated site origins. |
| `PROXY_SITE_PUBLIC_PORT` | `PROXY_SITE_PORT` | Public port when not 80/443. Usually leave empty for HTTPS 443 behind a reverse proxy. |
| `WEB_PROXY_ALLOWED_HOSTS` / `WEB_PROXY_CONTENT_POLICY` | general | Existing allowlist policy controls. |
| `WEB_PROXY_RATE_LIMIT_PER_MINUTE`, `WEB_PROXY_RATE_LIMIT_BURST` | `600`, `180` | Existing rate limits. |

Audit and reliability variables (all optional, defaults preserve previous behavior):

| Variable | Default | Purpose |
| --- | --- | --- |
| `WEB_PROXY_MAX_HTML_BYTES` | `8388608` | Rewritten HTML size cap (1 KB–64 MB). |
| `WEB_PROXY_MAX_TEXT_BYTES` | `16777216` | Rewritten JS/CSS text cap (1 KB–64 MB). |
| `WEB_PROXY_MAX_JSON_BYTES` | `16777216` | JSON/API response cap (1 KB–64 MB). |
| `WEB_PROXY_MAX_BINARY_BYTES` | `20971520` | Non-media binary/download stream cap (1 KB–256 MB). |
| `WEB_PROXY_MAX_POST_BYTES` | `1048576` | Request body cap (1 KB–16 MB). |
| `WEB_PROXY_MAX_REDIRECTS` | `5` | Redirect hop cap (0–20); redirect loops are always rejected. |
| `WEB_PROXY_MAX_MEDIA_BYTES` | `209715200` | Media stream cap. |

`WEB_PROXY_SESSION_SECRET` stays server-only. Without it, login sessions stay disabled with a clear health/diagnostics reason; cookie protections (host isolation, `__Secure-`/`__Host-` prefix checks, bounded per-host/total caps, public-suffix guard and AES-256-GCM authentication) remain active when sessions are enabled. On Netlify set it under Site configuration → Environment variables (16+ random characters) and redeploy; never put it in `proxy/config.js`, frontend code or commits.

## WebSocket relay boundaries

`/api/web/ws` is implemented only by long-running gateways: `proxy-server.mjs` (local/self-hosted) or `warp-gateway.mjs`. Netlify Functions are short-lived and cannot accept WebSocket upgrades; live health reports `webSockets: false` unless `WEB_PROXY_WS_GATEWAY_URL` points at a gateway you run.

Optional relay requirements and safe defaults:

- Use `wss://` in production; target URLs are restricted to `ws://`/`wss://` on standard ports (80/443) and go through the same SSRF/DNS-pinning policy as HTTP.
- Put the relay behind TLS and your own authentication/origin checks; do not expose raw gateway tokens to page JavaScript or URLs. The relay only restores a signed page origin and host-scoped cookies through server hooks.
- Enforce per-client/IP connection limits, message size limits, idle timeouts and cleanup on close/error; gateway configuration exposes these controls. Non-101 upstream handshakes are rejected without relaying upstream headers/cookies.
- When no relay endpoint is configured, the client leaves WebSockets unsupported with an honest diagnostic and no retry loop; Native Browser Mode (unproxied) is available for sites that require WebSockets.

## Security, streaming and reliability notes (13.5)

- **SSRF / DNS pinning:** only `http:`/`https:`, no embedded credentials, standard ports only; IPv4/IPv6 private, reserved, documentation, multicast, NAT64, IPv4-mapped and Teredo/6to4 ranges are blocked; IPv6 zone IDs and unusual numeric IP encodings are rejected. DNS is resolved once, every answer is validated (family + address; invalid answers fail closed), and the validated addresses are pinned into the Node socket lookup while keeping the original `Host`, TLS SNI and certificate hostname verification.
- **Redirects:** every hop is revalidated and re-pinned; loops and excess hops are rejected; `Authorization`, `Referer` and conditional headers are stripped once a redirect crosses to another host.
- **Streaming and platform limits:** images, fonts, audio, video, PDF, ZIP/CBZ, WASM and large downloads stream without text buffering; `206`, `Range`, `Content-Range`, `Accept-Ranges`, `Content-Type` and compressed bytes are preserved; hop-by-hop headers and headers nominated by `Connection` are stripped; missing `Content-Length` never produces an empty binary. Netlify Functions publish a 20 MB streamed-response limit and a 60-second synchronous execution limit. On a serverless runtime the proxy caps streamed responses at 19 MiB and rejects larger declared responses with an explicit HTTP 502 `TOO_LARGE` (`X-Proxy-Limit-Scope: platform`, `X-Proxy-Stream-Limit`) before sending the 200 status. Chunked non-media responses are buffered up to the cap so an oversized download also returns an explicit `TOO_LARGE` error instead of a truncated file. Media streams keep immediate streaming for low time-to-first-byte and rely on Range requests; a chunked media response that exceeds the cap is stopped by the stream guard. Use `proxy-server.mjs` for larger downloads on a long-lived host. Rewritten HTML/JS/JSON is bounded and buffered by design.
- **Rewriting/shims:** JS import rewriting stays token-aware and idempotent; the shim marker prevents duplicate injection/global wrapping; `postMessage` handlers validate origin, source and message schema; no global `toString` spoofing and descriptors remain configurable.
- **Cookies/sessions:** encrypted authenticated jar with per-host 32 / total 120 cookie caps, 4096-char value cap, 96 KB total value cap, bounded paths/names, expiry cap (400 days), `__Secure-`/`__Host-` rules, common public-suffix guard, host/path/Secure matching and bounded eviction. `SameSite=None` without `Secure` is downgraded.
- **Diagnostics:** UI, copied text and JSON export omit resolved IPs, DNS internals, cookies, tokens, secrets and long opaque query values; health-derived audit rows (Redirect validation, TLS verification, Binary streaming, Response size limit, Session isolation, Cookie limits and Native Browser Mode) are shown as non-green configured notes unless a live check verifies them. WebAuthn/Passkeys stays Unsupported in Proxy Mode with Native Browser Mode as the honest fallback.
- **Error classification:** proxy failures carry an explicit category in diagnostics (DNS validation, upstream connectivity, TLS, redirect validation, response size, timeout, destination/content policy, proxy rewriting, rate limit, optional gateway, upstream anti-bot/access restriction, Netlify platform limitation, proxy failure or browser sandbox/network). Unexpected internal errors return a generic message instead of raw server error text.
- **Netlify HUD injection (`/.netlify/scripts/hud`):** Netlify's edge injects the free-plan badge/HUD script (`?variant=public`) after `</html>` on HTML responses, including `/api/web` responses. The proxy does not add it. Inside the sandboxed proxy iframe the proxy's `<base href="https://upstream/">` makes the injected relative script URL resolve to `https://upstream/.netlify/scripts/hud?variant=public`; that upstream 404 HTML is blocked by Chromium ORB and appears as one console/subresource error per proxied HTML page. The badge/HUD script is Netlify platform injection; the proxy cannot remove it after the function response is returned, and suppressing it would hide the platform's free-plan badge. The error does not change the proxied page content or break interactive pages, but it does add one failed request and a console message. It is documented as a harmless platform-injection limitation; check the browser console if the badge request needs to be verified on a deployment.

After deploying Netlify, verify:

```text
GET https://koma-reader-hz.netlify.app/api/web?health=1
```

The JSON must report `"version": "13.5"`, login session state, ICE state, realtime endpoint state, service-worker site-origin state, DRM/EME passthrough state, `deployment.serverless`, `limits.effectiveBinaryLimitBytes` / `limits.effectiveMediaLimitBytes` and `schoolNetworkBypass: false`.

## 2. Long-running WARP + WebSocket gateway

Deploy `warp-gateway.mjs` on a host you control (VPS, container, or home server). Do **not** try to deploy it as a Netlify Function.

### Cloudflare WARP client setup

1. Install the official Cloudflare WARP / Cloudflare One client on the gateway host using Cloudflare's official instructions for your OS.
2. Put it in local proxy mode and confirm the local proxy port (defaults in this project to `127.0.0.1:40000`):
   - `warp-cli mode proxy` (the exact CLI spelling varies by WARP client version; follow Cloudflare's official documentation)
   - `warp-cli proxy port 40000`
   - `warp-cli connect`
3. Verify the local proxy and tunnel before exposing the gateway:

```bash
curl --proxy http://127.0.0.1:40000 https://www.cloudflare.com/cdn-cgi/trace
```

The trace must include `warp=on` or `warp=plus`. A reachable local proxy without that trace is not reported as connected.

Use WARP only where you are authorized to use it. It does not bypass school MDM, filtering or administrator controls.

### Gateway configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `WARP_PROXY_URL` | `http://127.0.0.1:40000` | Local WARP proxy (`http://` or `socks5://`, loopback only unless `WARP_PROXY_ALLOW_REMOTE=true`). |
| `WARP_TRACE_URL` | `https://www.cloudflare.com/cdn-cgi/trace` | Fixed verification target. |
| `WARP_GATEWAY_HOST` | `127.0.0.1` | Bind address. Keep loopback behind a TLS reverse proxy. |
| `WARP_GATEWAY_PORT` | `8788` | Gateway listener port. |
| `WARP_GATEWAY_TOKEN` | unset | Strong shared token required for `/api/warp/health`, `/api/warp/status`, `/api/warp/session`, `/api/warp/connect`, `/api/warp/disconnect`, `/api/warp/logout` and `/api/rtc/ice`. Control endpoints stay disabled without it. Set this before exposing the gateway. |
| `WARP_GATEWAY_ALLOWED_ORIGINS` | unset | Comma-separated browser origins allowed to call the gateway, e.g. `https://koma-reader-hz.netlify.app,https://hamzah7800.github.io,http://localhost:8787`. |
| `WARP_SESSION_TTL_SECONDS` | `3600` | Signed page-session lifetime. Page navigation uses short-lived HMAC paths `/api/web/s/<token>`; the token never appears in page URLs. |
| `WARP_TRACE_TIMEOUT_MS` | `6000` | Verification timeout. |
| `WARP_PROXY_ALLOW_REMOTE` | `false` | Allow non-loopback WARP proxy (not recommended). |
| `WARP_TRACE_ALLOW_HTTP` | `false` | Test-only: allow an `http://` trace target. |
| `WARP_GATEWAY_TRUST_PROXY` | `true` | Trust reverse-proxy scheme/host headers; disable only when not behind a proxy. |
| `WEB_PROXY_TIMEOUT_MS` | `9000` | Shared HTTP timeout. |
| `WEB_PROXY_WS_GATEWAY_URL` | unset | Optional public `wss://` relay endpoint advertised to proxied pages. You can also leave it empty on the gateway host because the gateway derives its own `/api/web/ws` or signed session `/api/web/s/<token>/ws` endpoint. |
| `WARP_GATEWAY_WS_MAX_CONNECTIONS` | `256` | Concurrent gateway WebSocket relay limit. |
| `WEB_PROXY_WS_MAX_CONNECTIONS` | `128` | `proxy-server.mjs` WebSocket relay limit. |
| `WEB_PROXY_SESSION_SECRET` | unset | Same login-session secret as the normal backend (>=16 chars). Required for gateway login sessions in production; otherwise the gateway creates an ephemeral one and warns. |
| `WARP_CONTROL_ENABLED` | `false` | Enables the allowlisted `warp-cli status` / `warp-cli connect` / `warp-cli disconnect` control endpoints (also requires `WARP_GATEWAY_TOKEN`). |
| `WARP_CLI_PATH` | `warp-cli` | Path to the Cloudflare WARP CLI binary. |
| `WARP_CONTROL_SETTLE_MS` | `0` | Wait after the command before polling confirmation. |
| `WARP_CONTROL_POLL_ATTEMPTS` | `12` | Confirmation polls after the command before reporting failure. |
| `WARP_CONTROL_POLL_INTERVAL_MS` | `1000` | Delay between confirmation polls. |
| `WARP_CONTROL_TIMEOUT_MS` | `12000` | Per-command timeout for `warp-cli`. |

Control endpoints:

- `GET /api/warp/status` (also `/api/warp/health`) reports the real runtime state. It runs a fresh probe: TCP to the local WARP proxy, Cloudflare `/cdn-cgi/trace` through the tunnel (`warp=on|plus`), and an external IP/routing check (valid public egress IP from the trace).
- `POST /api/warp/connect` and `POST /api/warp/disconnect` accept no command from the browser. They run only fixed, allowlisted `warp-cli status`, `warp-cli connect` and `warp-cli disconnect` arguments with `shell: false`.
- Control requests require the configured `WARP_GATEWAY_TOKEN`, an allowed `Origin`, `Content-Type: application/json` and `X-Warp-Control: 1` (CSRF guard that forces a CORS preflight). Missing/wrong token -> 401; missing CSRF headers -> 403; control without a configured gateway token -> 503 `WARP_CONTROL_AUTH_REQUIRED`.
- One control operation runs at a time. Duplicate or conflicting requests while one is in flight get 409 `WARP_BUSY`; the lock lives only in process memory and is released in `finally` and on timeout/restart.
- Connect verifies `warp-cli status` succeeds, runs `warp-cli connect`, waits/polls until Cloudflare trace reports `warp=on|plus` with a public egress IP, and only then returns success. If WARP is already confirmed connected it skips a duplicate `warp-cli connect` (`alreadyConnected: true`).
- Disconnect runs `warp-cli disconnect`, verifies WARP is off, then performs a direct non-WARP trace request to confirm normal connectivity is restored before returning success.
- Error messages are sanitized (fixed permission/registration/missing-client messages and exit codes); raw command output is never sent to the browser. A successful command exit code alone never reports Connected.
- Error responses: 503 `WARP_CLIENT_MISSING` / `WARP_CONTROL_AUTH_REQUIRED`, 504 `WARP_CONNECT_TIMEOUT` / `WARP_DISCONNECT_TIMEOUT`, 502 `WARP_CONNECT_FAILED` / `WARP_DISCONNECT_FAILED` / `WARP_CONNECT_NOT_CONFIRMED` / `WARP_DISCONNECT_NOT_CONFIRMED` / `WARP_NORMAL_ROUTE_UNCONFIRMED`, 409 `WARP_BUSY`.

The UI has exactly one primary WARP button with honest states: **Connect** (disconnected), **Connecting...**, **Disconnect** (connected), **Disconnecting...**, **Retry** (failed), plus one small status line. Advanced gateway URL/token/enable/routing settings are collapsed under **Advanced gateway settings**. Page load and refresh call `GET /api/warp/status` to recover the real tunnel state. Automatic routing (default) uses WARP only when confirmed and falls back to the normal HTTP proxy when WARP is unavailable; WARP-only mode errors instead of silently falling back. The service user must be allowed to run `warp-cli` (for example with Cloudflare's documented group/permission setup).

### Reverse proxy and TLS

Put the Node listener behind HTTPS (`wss://` for WebSockets and `https://` for the API). Example Caddyfile:

```caddyfile
gateway.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:8788
}
```

The reverse proxy must forward WebSocket upgrades (`Upgrade` and `Connection: upgrade`) and preserve the `Host` header. Never expose the Node listener directly on the public internet without TLS and `WARP_GATEWAY_TOKEN`.

### WARP gateway deployment steps

1. Copy the repository files (or bake them into a container image) on the long-lived host. Node 22+ is required.
2. Install and configure the Cloudflare WARP client as above.
3. Set the environment variables from the table. At minimum: `WARP_GATEWAY_TOKEN`, `WARP_GATEWAY_ALLOWED_ORIGINS`, `WEB_PROXY_SESSION_SECRET`, `WARP_CONTROL_ENABLED=true`, `WARP_CLI_PATH`, `PROXY_SITE_DOMAIN` if you host service-worker origins on this host.
4. Start the gateway with `node warp-gateway.mjs` under a process supervisor (systemd, Docker restart policy, etc.). Example systemd unit:

```ini
[Unit]
Description=Code Maths Web Proxy 12 WARP gateway
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/code-maths
EnvironmentFile=/etc/code-maths/warp-gateway.env
ExecStart=/usr/bin/node warp-gateway.mjs
Restart=on-failure
User=codemaths

[Install]
WantedBy=multi-user.target
```

5. Confirm health/status from the public URL:

```bash
curl -H "X-Warp-Gateway-Token: $WARP_GATEWAY_TOKEN" https://gateway.example.com/api/warp/status
```

The response must show `warp.confirmed: true`, `warp.warpState: "on"` or `"plus"`, `warp.checks.routing.ok: true` with a public `egressIp`, `gateway.warpControlEnabled` and `gateway.warpControlReady` matching your settings, and the WebSocket/ICE/service-worker capabilities you configured.
6. In the proxy UI Settings → Cloudflare WARP, open **Advanced gateway settings**, enter `https://gateway.example.com` and the gateway token (stored only in this tab's `sessionStorage`), enable WARP, choose Automatic (default), WARP gateway or Normal proxy, and use the single **Connect/Disconnect/Retry** button. Page refresh re-reads `/api/warp/status` and shows the actual gateway state. Automatic mode falls back to the normal Netlify proxy whenever the gateway is unavailable or unconfirmed; WARP-only mode never silently falls back and shows an error instead.
7. For WebSockets on pages served by Netlify, set `WEB_PROXY_WS_GATEWAY_URL=wss://gateway.example.com/api/web/ws`. The gateway also advertises its own endpoint in page metadata when pages are served through it.

## 3. WebSockets

- `proxy-lib/ws-relay.mjs` validates every target with the shared SSRF/DNS-pinning policy, accepts only `ws://` port 80 and `wss://` port 443, opens a real TCP or TLS connection (certificate verification and SNI stay enabled), and pipes bytes end-to-end. Frames are never decoded, faked or replaced.
- The proxy shim maps `ws://`/`wss://` URLs from proxied pages to the configured gateway endpoint and preserves protocols (`Sec-WebSocket-Protocol`).
- Tests: `tests/web-proxy-realtime.mjs` (real sockets, TLS verification, SNI, failures) and `tests/web-proxy-features-browser.mjs` (real browser WebSocket through the sandboxed shim to a `wss://` upstream).

## 4. WebRTC / UDP and coturn

The HTTP proxy does not carry UDP. WebRTC media and data channels stay in the browser, and the proxy injects STUN/TURN ICE servers into proxied pages (the shim merges them with page-provided ICE servers).

1. Deploy coturn on a host with a public IP and configure `use-auth-secret` + `static-auth-secret` to match `WEB_PROXY_TURN_SECRET`. See `gateway/turnserver.conf.example`.
2. Open the TURN listening port (for example `3478/udp` and `3478/tcp`) and the relay UDP port range (for example `49160–49200/udp`) in the host firewall/security group. TLS TURN on `5349` is optional.
3. Set on the backend/gateway host (and Netlify for the normal route):
   - `WEB_PROXY_TURN_URLS=turn:turn.example.com:3478?transport=udp`
   - `WEB_PROXY_TURN_SECRET=<same static-auth-secret>`
   - `WEB_PROXY_STUN_URLS=stun:stun.cloudflare.com:3478`
4. Verify `/api/web?health=1` or the gateway `/api/warp/health` reports `ice.turnConfigured: true`, `ice.udpRelay: true`, and `/api/rtc/ice` returns time-limited TURN credentials. Credentials are short-lived HMAC-SHA1 TURN REST credentials; the secret itself never reaches the browser.
5. Tests: `tests/web-proxy-features.mjs` verifies ICE/TURN payload/HMAC and injection; `tests/warp-gateway-smoke.mjs` verifies `/api/rtc/ice`; `tests/web-proxy-features-browser.mjs` opens a real WebRTC data channel and checks that injected STUN/TURN servers are merged into `RTCPeerConnection.getConfiguration()`. A public TURN relay and cloud-gaming media streams cannot be verified in this offline environment; test them on your deployed network.

## 5. Login sessions and upstream cookies

- One browser cookie `cm_proxy_session` holds an AES-256-GCM authenticated, compressed cookie jar keyed by upstream host. It is `HttpOnly; Secure; SameSite=None; Path=/` (or the local non-Secure form when needed), bounded to 3800 bytes and 120 cookies.
- Cookies are matched by host (host-only cookies never go to subdomains), path, scheme and expiry. Redirects update the jar. Pages receive only their own host's cookies via a short-lived HMAC site token for that host; cross-host requests never receive another host's cookie.
- `Clear website logins` in Settings clears the jar. The gateway also exposes `/api/warp/logout` for this.
- Failure behavior: if `WEB_PROXY_SESSION_SECRET` is missing or shorter than 16 characters, health/diagnostics report login sessions unsupported and the jar is not used. Session tampering/wrong secret is rejected.
- Tests: `tests/web-proxy-sessions.mjs` and `tests/web-proxy-features-browser.mjs` (native cookies on isolated site origins).
- Limits: third-party OAuth popups, sites requiring device-bound credentials, cross-origin iframes with strict cookie policies, or anti-bot challenges may still fail. The proxy does not bypass logins, paywalls or access restrictions.

## 6. DRM / EME passthrough

- The iframe permissions include `encrypted-media`; the shim does not wrap, intercept, decrypt or remove EME. `navigator.requestMediaKeySystemAccess`, `MediaKeys` and license requests go directly to the browser and the site's licence server.
- The proxy never decrypts, removes or bypasses DRM, and never spoofs DRM support.
- Playback works only when the browser has a supported CDM (for example Widevine/PlayReady on supported desktop browsers) and the site allows playback under its licence/device rules. Headless Chromium in tests supports ClearKey only; it does not prove Widevine, YouTube, Netflix, TikTok or cloud-gaming playback. Check the DRM/EME diagnostics row: it reports Supported only when the browser exposes a usable key system, otherwise Unsupported honestly.
- Tests: `tests/web-proxy-features.mjs` verifies the EME meta/iframe policy; `tests/web-proxy-features-browser.mjs` verifies ClearKey `requestMediaKeySystemAccess` in the sandboxed iframe and reports Widevine availability honestly.

## 7. Service workers and isolated site origins

Service workers cannot register in the sandboxed `/api/web` iframe because it has an opaque origin. Real service workers run on isolated per-site origins:

`https://s-<base32(host)>.site.example.com/` (and `h-...` for `http://` upstreams).

Requirements:

1. A wildcard DNS record `*.site.example.com` pointing at your reverse proxy.
2. A wildcard TLS certificate for `*.site.example.com` at the reverse proxy. Service workers require a secure context; localhost is the only HTTP exception.
3. Run `site-origin-gateway.mjs` (or let `warp-gateway.mjs` start the embedded listener by setting `PROXY_SITE_DOMAIN`). Variables: `PROXY_SITE_DOMAIN`, `PROXY_SITE_PORT=8790`, `PROXY_SITE_BIND=127.0.0.1`, `PROXY_SITE_SCHEME=https`, `PROXY_SITE_PUBLIC_PORT=` (empty for 443).
4. Reverse proxy example:

```caddyfile
*.site.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:8790
}
```

The site-origin listener decodes the host label with the shared target validation and SSRF/DNS-pinning rules, rewrites same-origin HTML/CSS/JS URLs to root-relative paths, strips upstream `<base>` and SRI `integrity`, maps redirects, removes `Domain` from upstream `Set-Cookie` so cookies stay host-only on the isolated origin, and serves service-worker scripts untouched with a JavaScript MIME type. Cookies for different sites are isolated by browser origin naturally. Private/internal targets are blocked. A script cannot use another host's isolated origin to reach private targets.

- In the UI, `Open in service-worker tab` (More menu and Settings) opens a target on its isolated origin when configured (backend health or `proxy/config.js` `siteOrigin`).
- Failure behavior: unknown/invalid labels return 404 `NOT_A_SITE_ORIGIN`; blocked/private targets return 403; unsupported methods return 405; bad DNS returns 502; a missing service-worker script makes browser registration fail and the UI/page reports the error rather than faking support.
- Tests: `tests/web-proxy-features.mjs` and `tests/web-proxy-features-browser.mjs` (real registration, control, fetch interception after reload, cookie persistence/isolation and 404 failure on `*.localhost` origins).

## 8. Diagnostics: Supported / Unsupported / Connected / Failed

The UI Diagnostics panel includes new rows:

- **Login sessions** — Supported (AES-256-GCM host-isolated jar) / Unsupported (secret not configured)
- **WebSocket relay** — Supported (relay endpoint configured) / Unsupported (no gateway; Netlify alone cannot upgrade)
- **WebRTC ICE/TURN** — Supported (STUN configured, TURN UDP relay configured) / partial or Unsupported
- **DRM / EME passthrough** — Supported (ClearKey/browser key system available) or Unsupported honestly; passthrough policy always reported
- **Service Workers** — capability/unsupported in sandbox; Supported only when isolated site origins are configured
- **WARP gateway** — Connected (confirmed by Cloudflare trace), Unsupported (not configured/control disabled), Failed (gateway unreachable/unconfirmed)

The panel also shows `Connected`, `Disconnected`, `Failed`, `Unsupported` for WARP control and gateway state. Statuses come from real health/config/browser checks, not hard-coded claims.

## 9. Hosting and network policy limits

- This project does not bypass Apple MDM, global HTTP proxy, Securly, LGfL, DNS filtering, DPI, TLS inspection, administrator restrictions or provider paywalls/DRM/anti-bot checks. Deploying services does not grant permission to bypass a managed network.
- YouTube, TikTok, Xbox Cloud Gaming, GeForce NOW and similar sites may still require official clients/apps, direct network paths, Widevine/PlayReady CDMs, device integrity, account/region rules and anti-bot challenges. The proxy can relay HTTP assets, WebSockets when a relay is deployed, inject STUN/TURN for browser WebRTC and pass EME through, but no claim is made that those sites' playback or sign-in will work inside the sandbox. Use **Open original** where the official site/client is required.
- Tests in this repository run locally/offline with real sockets and headless Chromium. Public gateway, coturn, real Cloudflare WARP account/client and real DRM/Widevine services are external and must be verified after deployment.

## 10. Test and deployment checklist

```bash
npm test                         # offline suites, including sessions, realtime, features and gateway
npm run test:browser             # Playwright: UI smoke, Anix smoke and real feature browser test
npm run build                    # Netlify build (runs test:netlify then writes dist/)
LIVE_TESTS=1 npm run test:proxy:live  # opt-in live public-site checks
node tests/web-proxy-compat-browser.mjs                         # local real-browser compatibility suite
node tests/web-proxy-compat-browser.mjs --base https://koma-reader-hz.netlify.app  # live compatibility suite
npm run test:compat              # optional live compatibility lab after deploy
```

Before claiming the external features work on a deployment, verify each one in the real deployed browser:

1. UI health reports version 13.5 and login sessions supported; health reports transports/rewriteEngine and `experimentalWasmRewriter: true`, with Wisp/Epoxy/Libcurl/Scramjet operational flags false.
2. Diagnostics WebSocket row reports the gateway endpoint; a real WebSocket page connects and receives frames.
3. Browser WebRTC page creates an `RTCPeerConnection`, reports the injected STUN/TURN servers and completes a data-channel/ICE test on your network.
4. A supported login site keeps its session across navigation and reload; clearing logins removes it.
5. EME site reports the browser's real key-system support; DRM-protected playback is tested only on a supported browser/site where you are authorized.
6. Isolated site origin (`https://s-....site.example.com`) registers a service worker, intercepts a fetch after reload, and cookies remain isolated per subdomain.
7. WARP shows Connected only with trace `warp=on|plus` and a valid public egress IP; the single one-button control shows Connecting.../Disconnecting.../Retry honestly and rejects duplicate requests; page refresh restores the real state from `GET /api/warp/status`; Automatic mode falls back to the normal proxy when the gateway is stopped/unavailable; WARP-only mode shows an explicit error and does not fall back. Gateway tests cover connect/disconnect, routing verification, missing client, timeout, auth/CSRF failure, duplicate requests, refresh/status, restart recovery and normal-route confirmation.
8. Existing games, Koma, Anix, APIs and normal proxy pages still load after deployment.
