/* Code Maths Web Proxy front-end configuration.
 *
 * The static site (GitHub Pages) has no server, so the web proxy needs a
 * backend endpoint. Leave backendUrl empty to use the same-origin /api/web
 * route. That route works on Netlify (netlify/functions/web.mjs) and with the
 * local helper (node proxy-server.mjs).
 *
 * For GitHub Pages or another static host, deploy this repository to Netlify
 * (or run proxy-server.mjs on a server) and set backendUrl to the full endpoint,
 * for example: "https://your-site.netlify.app/api/web".
 * You can also change the endpoint at runtime in the proxy Settings panel.
 */
window.CM_WEB_PROXY_CONFIG = {
  backendUrl: '',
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
    { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/', note: 'Video site — heavy scripts may need Open original' },
    { id: 'tiktok', name: 'TikTok', url: 'https://www.tiktok.com/', note: 'Short video site — login may not work in proxy' },
    { id: 'discord', name: 'Discord', url: 'https://discord.com/channels/@me', note: 'Login and voice need Open original' },
    { id: 'wikipedia', name: 'Wikipedia', url: 'https://en.wikipedia.org/', note: 'Mostly plain pages, works well through the proxy' },
    { id: 'google', name: 'Google', url: 'https://www.google.com/', note: 'Search page may challenge proxied requests' },
    { id: 'archive', name: 'Internet Archive', url: 'https://archive.org/', note: 'Public catalogue and media' },
    { id: 'koma', name: 'Koma Reader', url: '../games/koma/index.html', internal: true },
    { id: 'anix', name: 'Anix Player', url: '../games/anix/index.html', internal: true },
    { id: 'hub', name: 'Games Hub', url: '../index.html', internal: true }
  ]
};
