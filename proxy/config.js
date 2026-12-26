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
  quickLinks: [
    { id: 'wikipedia', name: 'Wikipedia', url: 'https://en.wikipedia.org/', note: 'Articles, images and styles work through the proxy' },
    { id: 'google', name: 'Google', url: 'https://www.google.com/', note: 'Search works partially; some scripts and sign-in stay limited' },
    { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/', note: 'Video playback is not reliable in the proxy — use Open original for videos' },
    { id: 'crazygames', name: 'CrazyGames', url: 'https://www.crazygames.com/', note: 'HTML5 games can load; login and some embeds need Open original' },
    { id: 'game2048', name: '2048 game', url: 'https://2048game.com/', note: 'Simple HTML5 game — keyboard and New Game work through the proxy' },
    { id: 'webgl', name: 'WebGL demo', url: 'https://get.webgl.org/', note: 'Checks WebGL rendering inside the proxy' },
    { id: 'xbox', name: 'Xbox Cloud Gaming', url: 'https://www.xbox.com/play', note: 'Not embeddable; sign-in, WebRTC and controller streaming need the official site — use the Xbox tab for capability checks' },
    { id: 'geforce', name: 'GeForce NOW', url: 'https://play.geforcenow.com/', note: 'Login and low-latency WebRTC streaming need the official site — Open original' },
    { id: 'archive', name: 'Internet Archive', url: 'https://archive.org/', note: 'Public catalogue and media (large media may be limited on Netlify)' },
    { id: 'koma', name: 'Koma Reader', url: '../games/koma/index.html', internal: true, tab: 'koma' },
    { id: 'anix', name: 'Anix Player', url: '../games/anix/index.html', internal: true, tab: 'anix' },
    { id: 'hub', name: 'Games Hub', url: '../index.html', internal: true, tab: 'games' }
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
    { id: 'cookies', label: 'Cookies (not forwarded)', url: 'https://httpbin.org/cookies/set?cm_proxy_test=1', expect: 'not forwarded' }
  ]
};
