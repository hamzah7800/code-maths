/* Code Maths Web Proxy front-end configuration.
 *
 * The static site (GitHub Pages) has no server, so the web proxy needs a
 * backend endpoint. Leave backendUrl empty to use the same-origin /api/web
 * route. That route works on Netlify (netlify/functions/web.mjs) and with the
 * local helper (node proxy-server.mjs).
 *
 * Static hosts such as GitHub Pages automatically fall back to remoteBackendUrl
 * (the deployed Netlify function) after the same-origin health check fails; known
 * GitHub Pages hosts use it immediately. Set backendUrl to override both. You can
 * also change the endpoint at runtime in the proxy Settings panel.
 */
window.CM_WEB_PROXY_CONFIG = {
  backendUrl: '',
  // Public Netlify backend used by the GitHub Pages front-end (and other static hosts).
  remoteBackendUrl: 'https://koma-reader-hz.netlify.app/api/web',
  // When the page is opened with a static dev server (for example VS Code Live
  // Server on port 5500), that server cannot run /api/web. The proxy then uses
  // this local endpoint. Keep `npm run dev` running on port 8787. Same-origin
  // /api/web is still used on Netlify and when opened from npm run dev.
  localBackendUrl: 'http://localhost:8787/api/web',
  defaultSearchEngine: 'duckduckgo',
  searchEngines: {
    duckduckgo: { name: 'DuckDuckGo', url: 'https://html.duckduckgo.com/html/?q=' },
    google: { name: 'Google', url: 'https://www.google.com/search?q=' },
    bing: { name: 'Bing', url: 'https://www.bing.com/search?q=' }
  },
  // Optional isolated per-site origin gateway used for real service workers. Leave domain empty and
  // let the backend health report it, or set it here when the gateway runs on another host:
  // { scheme: 'https', domain: 'proxy.example.com', port: '' }.
  siteOrigin: { scheme: 'https', domain: '', port: '' },
  quickLinks: [
    { id: 'wikipedia', name: 'Wikipedia', url: 'https://en.wikipedia.org/', note: 'Articles, images and styles work through the proxy' },
    { id: 'google', name: 'Google', url: 'https://www.google.com/', note: 'Search works partially; some scripts and sign-in stay limited' },
    { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/', note: 'Site scripts load through the proxy; protected video needs a browser CDM and official playback — use Open original for video' },
    { id: 'crazygames', name: 'CrazyGames', url: 'https://www.crazygames.com/', note: 'HTML5 games can load; login and some embeds need Open original' },
    { id: 'game2048', name: '2048 game', url: 'https://2048game.com/', note: 'Simple HTML5 game — keyboard and New Game work through the proxy' },
    { id: 'webgl', name: 'WebGL demo', url: 'https://get.webgl.org/', note: 'Checks WebGL rendering inside the proxy' },
    { id: 'xbox', name: 'Xbox Cloud Gaming', url: 'https://www.xbox.com/play', note: 'Not embeddable; sign-in, WebRTC and controller streaming need the official site and a real device network — use the Xbox tab for capability checks' },
    { id: 'geforce', name: 'GeForce NOW', url: 'https://play.geforcenow.com/', note: 'Login and low-latency WebRTC streaming need the official site; the proxy gateway can relay WebSockets and supply ICE/TURN, but does not tunnel media through the HTTP proxy — Open original for cloud gaming' },
    { id: 'archive', name: 'Internet Archive', url: 'https://archive.org/', note: 'Public catalogue and media (large media may be limited on Netlify)' },
    { id: 'koma', name: 'Koma Reader', url: '../games/koma/index.html', internal: true, tab: 'koma' },
    { id: 'anix', name: 'Anix Player', url: '../games/anix/index.html', internal: true, tab: 'anix' },
    { id: 'hub', name: 'Games Hub', url: '../index.html', internal: true, tab: 'games' }
  ],
  // School/managed-network allowlist manifest. The Allowlist Report in Diagnostics uses this
  // list to show administrators which legitimate hosts Code Maths needs. It never attempts to
  // bypass MDM, Securly, LGfL, DPI, DNS filtering or any other network control.
  allowlistServices: [
    { service: 'Code Maths site and Web Proxy 13.2 backend', hosts: ['koma-reader-hz.netlify.app'], reason: 'Hosts the static Code Maths site and the /api/web, /api/proxy and /api/anix backend functions (HTTPS 443).', required: true },
    { service: 'Optional Web Proxy 13.2 realtime gateways (self-hosted)', hosts: [], reason: 'Optional long-running hosts you deploy: WARP/WebSocket gateway (warp-gateway.mjs or proxy-server.mjs), isolated site-origin gateway (site-origin-gateway.mjs with wildcard DNS/TLS) and coturn TURN relay. Netlify Functions cannot host these persistent services.', required: false },
    { service: 'DuckDuckGo search and suggestions', hosts: ['duckduckgo.com', 'html.duckduckgo.com'], reason: 'Search results and the fixed-host autocomplete endpoint used by the address bar.', required: false },
    { service: 'Public diagnostic targets', hosts: ['en.wikipedia.org', 'example.com', 'cdn.jsdelivr.net', 'fonts.gstatic.com', 'httpbin.org', 'www.w3.org'], reason: 'Live HTML, HTTP, CSS, JavaScript, image, font, JSON, PDF/download, Range and redirect checks in Diagnostics.', required: false },
    { service: 'Koma reader provider relay', hosts: ['api.mangadex.org', 'uploads.mangadex.org', 'mangafire.to', '1manga.co', 'api.asurascans.com', 'mangakatana.com', 'mangaread.org', 'mangapill.com', 'graphql.anilist.co', 'kitsu.io', 'api.tenrai.org', 'api.mangabaka.org', 'api.mangaupdates.com', 'api.myanimelist.net'], reason: 'Server-side fixed-route providers used by the Koma tab. Traffic goes from the backend, not the iPad.', required: false },
    { service: 'Anix metadata and video providers', hosts: ['api.themoviedb.org', 'image.tmdb.org', 'cinesrc.st', 'vidsrc.ir', 'vidsrc2.ru', 'vidsrc.sh'], reason: 'TMDB metadata is fetched by /api/anix. Provider availability checks use /api/web. Playback opens directly in the provider iframe, so these hosts must be allowed on the device for video.', required: false },
    { service: 'Xbox Cloud Gaming (official site only)', hosts: ['www.xbox.com', 'xbox.com'], reason: 'Xbox Cloud Gaming is not embedded. The official site needs direct device access and is not tunnelled by the proxy.', required: false }
  ],
  // Live targets for the Diagnostics page. Replace with other permitted public URLs if needed.
  diagnosticsTargets: [
    { id: 'html', label: 'HTML', url: 'https://en.wikipedia.org/wiki/Web_browser', expect: 'text/html' },
    { id: 'http', label: 'HTTP request', url: 'http://example.com/', expect: 'text/html' },
    { id: 'css', label: 'CSS', url: 'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css', expect: 'text/css' },
    { id: 'js', label: 'JavaScript', url: 'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js', expect: 'javascript' },
    { id: 'image', label: 'Image', url: 'https://en.wikipedia.org/static/images/icons/wikipedia.png', expect: 'image/' },
    { id: 'font', label: 'Font', url: 'https://fonts.gstatic.com/s/roboto/v30/KFOmCnqEu92Fr1Mu4mxK.woff2', expect: 'font' },
    { id: 'json', label: 'JSON', url: 'https://httpbin.org/json', expect: 'json' },
    { id: 'binary', label: 'Binary download', url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf', expect: 'pdf' },
    { id: 'range', label: 'Range request', url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf', range: 'bytes=0-99', expect: '206' },
    { id: 'redirect', label: 'Redirect', url: 'https://httpbin.org/redirect/2', expect: 'json' },
    { id: 'cookies', label: 'Cookies (host-isolated session jar)', url: 'https://httpbin.org/cookies/set?cm_proxy_test=1', expect: 'session jar' }
  ],
  // Controlled destinations for the Website compatibility lab. Each one gets an inspection
  // (status, MIME, classification) and HTML pages are also loaded in a sandboxed frame to
  // check whether content rendered and whether page JavaScript reported errors. HTTP 200 alone
  // is never treated as passed.
  compatibilityTargets: [
    { id: 'static-html', label: 'Static HTML', url: 'https://example.com/' },
    { id: 'rich-html', label: 'HTML + CSS + images (Wikipedia)', url: 'https://en.wikipedia.org/wiki/Web_browser' },
    { id: 'stylesheet', label: 'Stylesheet (CSS)', url: 'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css' },
    { id: 'script', label: 'JavaScript bundle', url: 'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js' },
    { id: 'json-api', label: 'JSON API', url: 'https://httpbin.org/json' },
    { id: 'redirect', label: 'Redirect chain', url: 'https://httpbin.org/redirect/2' },
    { id: 'form-html', label: 'HTML form page', url: 'https://httpbin.org/forms/post' },
    { id: 'error-http', label: 'Upstream HTTP error', url: 'https://httpbin.org/status/404' }
  ]
};
