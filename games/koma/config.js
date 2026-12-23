/* Koma API configuration. Do not put provider secrets here.
 *
 * Production: Netlify serves /api/proxy from this site. Other static hosts
 * use the public Koma gateway in remoteApiBase.
 *
 * Local development: run `npm run dev` (proxy-server.mjs). It serves the site
 * and the real Koma API on http://localhost:8787. If you open the page with
 * VS Code Live Server (for example port 5500), Live Server cannot run
 * /api/proxy, so Koma calls localApiBase instead. Keep `npm run dev` running.
 * If you change the dev PORT, update localApiBase to the same port.
 */
window.CM_KOMA_CONFIG = {
  localApiBase: 'http://localhost:8787/api/proxy',
  remoteApiBase: 'https://koma-reader-hz.netlify.app/api/proxy'
};
