# Project knowledge

## What this is
Code Maths Arcade: a static browser games hub with two larger apps, Koma (manga and manhwa reader) and Anix (film and TV player), plus a web proxy/omnibox and a self-hosted Eaglercraft Minecraft page. No framework, no dependencies, no bundler. All games are standalone HTML pages.

## Shared design
- `games/_shared/theme.css` holds the shared dark blue liquid-glass tokens: background `#07090f`, blue `#38bdf8`, teal `#2dd4bf`, glass panels, buttons, inputs and spinner.
- `games/_shared/hub.css` holds the hub layout: lightweight static background, glass header/hero, feature cards, shelves and responsive game cards. The hub no longer uses animated orbs or the unused iframe player CSS.
- Koma, Anix, Minecraft and the proxy use the same palette. Koma/Anix keep their light theme support.
- `games/_shared/kit.js` is the small shared game engine (`GameKit`) used by the 41 original games. `games/_shared/LICENSE` is MIT.

## Key locations
- `index.html` — games hub (inline module script, uses `auth.js` and `games/catalogue.js`). Every card opens its game in a new tab via a guarded `window.open` (one tab per click; no iframe player modal). Its search button and hero button open the web proxy. Link to proxy: `proxy/`.
- `games/catalogue.json` and `games/catalogue.js` — game catalogue and categories. `catalogue.js` sets `window.GAME_CATEGORIES` and `window.GAME_CATALOGUE` from the same data; the two files must stay identical (a test checks this). The hub loads `catalogue.js`; it does not fetch the JSON.
- `games/<id>/index.html` — one page per playable game or app. `games/thumbnails/*.svg` holds thumbnails.
- `games/mine/` — Eaglercraft Minecraft client. `index.html` is a launcher/settings wrapper; `classes.js` (15 MB) and `assets.epk` (15 MB) are the client files and must not be changed unless upgrading the client. `sw.js` caches those static files for repeat launches.
- `games/koma/` — Koma app: `index.html` (large inline script), `config.js` (no secrets; local and production API base), `service-worker.js`, `manifest.webmanifest`, `vendor/jszip.min.js`. Local CBZ/ZIP imports are stored in IndexedDB and the reader shell works offline.
- `games/koma/config.js` sets `localApiBase` (`http://localhost:8787/api/proxy`) and `remoteApiBase`. On localhost, Koma uses same-origin `/api/proxy` when the page runs on the same port as the local server. With VS Code Live Server on port 5500, Koma calls the local API on port 8787, so run `npm run dev` too. On `.netlify.app` it uses same-origin `/api/proxy`; other hosts use the public Netlify gateway. Network errors show the configured base and a clear local-server hint.
- `games/anix/index.html` — Anix app, single inline script. TVMaze = metadata only; Internet Archive = real HTML5 video playback.
- `games/anix/drive.js` — optional authorised Google Drive library for Anix (Google Identity Services token client, Drive API v3 read-only scope, `supportsAllDrives` / `includeItemsFromAllDrives`). Needs a public OAuth Web Client ID (no secret). Do not add unlicensed streaming providers.
- `proxy/` — web proxy front-end (`index.html`, `config.js`). `config.js` sets the backend URL, `localBackendUrl` (`http://localhost:8787/api/web`) for static dev servers such as Live Server, default search engine and quick links. The proxy builds its cloaked new tab with DOM calls; never put a body close tag inside inline proxy JavaScript because Live Server injects its reload script before every one.
- `netlify/functions/web.mjs` — web proxy backend (Netlify Function v2). Fetches and rewrites HTML/CSS, follows redirects, passes binaries through, blocks private IPs/localhost/non-http schemes, and adds a sandbox CSP. Env: `WEB_PROXY_ENABLED=false` disables it; `WEB_PROXY_USER_AGENT` overrides the outbound UA.
- `proxy-server.mjs` — local/self-hosted static server + `/api/web` and `/api/proxy` endpoints using the same handlers. Run `node proxy-server.mjs` (set `PORT=8790` if 8787 is busy), then open `http://localhost:8787/`.
- `api/proxy.js` — Koma API (CommonJS-style `(req, res)` handler). Fixed provider routes; no open proxy. Reading sources: MangaFire, 1Manga, Asura Scans, MangaKatana, MangaRead, MangaPill, MangaDex and optional self-hosted Consumet. MangaFire and 1Manga are Cloudflare-challenged from Netlify egress and the hosted UI skips them; MangaKatana, MangaRead and MangaPill are challenge-free live sources for One Piece, Solo Leveling and Boruto. Metadata: AniList + MangaBaka + Kitsu + Tenrai + MyAnimeList + MangaUpdates. Book routes and Comic Vine are removed. Comick is disabled by default (legacy `COMICK_CHAPTERS_ENABLED` is ignored; explicit opt-in is `KOMA_ENABLE_COMICK=true`).
- `netlify/functions/proxy.mjs` — Netlify adapter that wraps `api/proxy.js` for `/api/proxy`.
- `scripts/build-netlify.mjs` — copies static files to `dist/`, skipping server code, tests, config and env files.
- `netlify.toml` — build/publish config; redirects `/` to `/games/koma/`, `/api/proxy` to the Koma function, `/api/web` to the web proxy function.
- `docs/KOMA-UNIVERSAL-LIBRARY.md` — what Koma providers and local formats actually support.
- `NETLIFY-GITHUB-WEB-ONLY.txt` — deploy overlay notes and provider env var names.

## Commands
Node >= 22, ESM (`"type": "module"`). No install step is needed.

- `npm run dev` — starts `proxy-server.mjs` with the real site, Koma API (`/api/proxy`) and web proxy (`/api/web`) on `http://localhost:8787/`. Open `http://localhost:8787/games/koma/` (or keep it running while using VS Code Live Server).
- `npm run dev:netlify` — optional `netlify dev` after `npm run build` if Netlify CLI is installed (`[dev] publish = "dist"` is set in `netlify.toml`).
- `npm test` — runs all three smoke suites (`test:netlify`, `test:hub`, `test:proxy`).
- `npm run test:netlify` — Koma API routes, provider mocks, binary responses, key rotation, Koma inline script syntax.
- `npm run test:hub` — catalogue, hub markup, auth contract, game kit checks, Anix checks.
- `npm run test:proxy` — web proxy health, redirects, HTML/CSS rewriting, binary passthrough, POST, SSRF blocking, disabled mode.
- `npm run build` — runs `test:netlify` then builds `dist/`.
- CI: `.github/workflows/koma-smoke.yml` runs `npm test` and the build on relevant changes.
- Real-browser check scripts in `scripts/`: `browser-probe.mjs`, `hub-newtab-check.mjs`, `koma-download-check.mjs`, `koma-import-check.mjs`, `koma-api-provider-check.mjs`, `proxy-controls-check.mjs`, `minecraft-step.mjs`, `ui-screenshots.mjs`.

## Conventions and gotchas
- Keep it dependency-free and static. Original games must load `../_shared/kit.js` and call `GameKit.game(...)`.
- Never put API keys or secrets in HTML, JS, or the repo. Koma metadata keys are server-side env vars only (see `NETLIFY-GITHUB-WEB-ONLY.txt`). The web proxy needs no keys.
- Any edit to `games/catalogue.json` must be copied to `games/catalogue.js` (or the reverse), or `npm run test:hub` fails. Tests assert exact counts (59 playable games, 2 apps, 25 external entries; broken entries are marked `status: "unavailable"` honestly) and that every entry has a local SVG thumbnail. Update the expected counts in `tests/games-hub-smoke.mjs` when the catalogue changes.
- Popular third-party games (Subway Surfers, Moto X3M, etc.) are listed as `kind: "external"` with clear External badges and open in a new tab. Do not label them as in-site games or embed full third-party sites.
- Koma tests assert many exact strings and IDs inside `games/koma/index.html` (e.g. `MAX_READER_IMAGE_LOADS=3`, `readerWidth:760`, `readerSeek`, cache name `koma-shell-v23` in the service worker). Change those only with care and update tests together.
- Kitsu's API no longer allows `filter[nsfw]` or `filter[ageRating]`; the Kitsu route fetches without those filters and filters ratings/origin (`manga` = JP, `manhwa` = KR) locally. Koma only displays verified AniList titles in the grid; Kitsu enriches matching titles.
- Koma service worker cache version must change when shell assets change. The Books & novels page is removed, so the service worker no longer caches `vendor/epub.min.js`.
- Anix must stay iframe-free with no unlicensed stream embeds; tests ban known embed hosts.
- Koma is in-app only: its reader and cards must never use `window.open`, `target="_blank"` or external publisher links. Optional providers only enrich or fall back inside Koma.
- Koma provider adapters need explicit approval switches and image-host allowlists (Comick, Consumet). Comick is off in the default frontend and server flow because its upstream blocks automated requests; optional Comick routes keep the cooldown guard if an owner explicitly enables them.
- Koma catalogue merge: AniList is preferred for metadata, but MangaFire, 1Manga and Asura Scans results are always added and their `sourceIds` are merged into matching titles. Reading tries MangaKatana, MangaRead, MangaPill, Asura Scans, then MangaFire/1Manga on local/home connections, then MangaDex and optional Consumet. Chapter lists from all working direct sources are merged by chapter number (MangaKatana has priority; gaps filled by the next source; duplicate-number rows are kept as hidden fallbacks for retry). Chapters are fetched through `source-chapters`/`source-chapter` and pages through `source-page`; the first page is verified before showing the reader.
- The web proxy front-end on GitHub Pages has no server. Point `proxy/config.js` `backendUrl` (or the Settings panel) at a deployed Netlify `/api/web` endpoint or run `node proxy-server.mjs`. Simple rewriting cannot make login sessions, cookies or heavy JS apps work; the UI labels these limits and offers Open original.
- Minecraft: do not load `classes.js` at page open (it is loaded on Start to keep the page light). Keep `worldsDB: "worlds"` and `localStorageNamespace: "_eaglymc"` so saved worlds/settings stay compatible. Do not add infinite rAF loops; the old 120 Hz wrapper loop was removed because `window.EaglercraftX` is not exposed by this client build.
- Do not bypass or delete existing files: the repo root files (`index.html`, `auth.js`, `favicon.png`, other games) are part of the live site.
- On Windows, use Git Bash syntax. Tests run with plain `node`.
