/* Anix configuration. Loaded before the Anix application scripts.
 *
 * No secrets belong in this file. TMDB credentials live only on the server
 * (TMDB_API_KEY / TMDB_ACCESS_TOKEN for the /api/anix function).
 *
 * Embed security:
 *   - allowedEmbedHosts is the complete allowlist for every enabled embed provider.
 *   - A provider whose hosts are not listed in the allowlist is rejected by providers.js.
 *   - Wildcards, localhost, bare IPs and non-HTTPS URLs are rejected.
 *   - Extra provider kinds (official trailer embeds, self-hosted direct media) must also
 *     list their hosts in allowedExtraHosts and stay disabled until an owner enables them.
 */
window.ANIX_APP_CONFIG = Object.assign({
  // Deployed backend used by static hosts (for example GitHub Pages).
  // AnixBackend (anix-backend.js) centralises all URL resolution: Netlify
  // deployments call same-origin /api/anix and /api/web, localhost calls the
  // local dev server, and other hosts call this Netlify backend. Set
  // window.ANIX_APP_CONFIG.backendOrigin / apiBase / webProxyBase before the
  // scripts load to override the resolved addresses.
  remoteApiBase: 'https://koma-reader-hz.netlify.app/api/anix',
  remoteWebProxyBase: 'https://koma-reader-hz.netlify.app/api/web',
  imageBase: 'https://image.tmdb.org/t/p',
  readyTimeoutMs: 15000,
  fallbackTimeoutMs: 20000,
  searchDebounceMs: 280
}, window.ANIX_APP_CONFIG || {});

window.ANIX_PROVIDER_CONFIG = {
  // The single source of truth for hosts that may ever be loaded in the player iframe.
  allowedEmbedHosts: ['cinesrc.st', 'vidsrc.ir', 'vidsrc2.ru', 'vidsrc.sh'],
  // Hosts for optional future providers (trailer / direct stream). Empty by default.
  allowedExtraHosts: [],

  embedProviders: [
    {
      id: 'cinesrc',
      name: 'CineSrc',
      role: 'Primary',
      kind: 'embed',
      enabled: true,
      priority: 1,
      hosts: ['cinesrc.st'],
      origin: 'https://cinesrc.st',
      embedBase: 'https://cinesrc.st/embed',
      urlPattern: 'cinesrc',
      protocol: 'cinesrc',
      supports: { movie: true, tv: true, postMessage: true, internalNavigation: true },
      note: 'Primary player with postMessage controls, resume time, server memory and internal next-episode navigation.'
    },
    {
      id: 'vidsrc-ir',
      name: 'VidSrc (ir)',
      role: 'Fallback',
      kind: 'embed',
      enabled: true,
      priority: 2,
      hosts: ['vidsrc.ir'],
      origin: 'https://vidsrc.ir',
      embedBase: 'https://vidsrc.ir/embed',
      urlPattern: 'vidsrc',
      protocol: 'none',
      supports: { movie: true, tv: true, postMessage: false, internalNavigation: false },
      note: 'Fallback embed. No CineSrc postMessage protocol; use the manual episode controls.'
    },
    {
      id: 'vidsrc2-ru',
      name: 'VidSrc (ru)',
      role: 'Fallback',
      kind: 'embed',
      enabled: true,
      priority: 3,
      hosts: ['vidsrc2.ru'],
      origin: 'https://vidsrc2.ru',
      embedBase: 'https://vidsrc2.ru/embed',
      urlPattern: 'vidsrc',
      protocol: 'none',
      supports: { movie: true, tv: true, postMessage: false, internalNavigation: false },
      note: 'Fallback embed. No CineSrc postMessage protocol; use the manual episode controls.'
    },
    {
      id: 'vidsrc-sh',
      name: 'VidSrc (sh)',
      role: 'Fallback',
      kind: 'embed',
      enabled: true,
      priority: 4,
      hosts: ['vidsrc.sh'],
      origin: 'https://vidsrc.sh',
      embedBase: 'https://vidsrc.sh/embed',
      urlPattern: 'vidsrc',
      protocol: 'none',
      supports: { movie: true, tv: true, postMessage: false, internalNavigation: false },
      note: 'Fallback embed. No CineSrc postMessage protocol; use the manual episode controls.'
    }
  ],

  // Optional providers for later. Disabled by default and never loaded unless enabled here.
  // Examples (also add the exact host to allowedExtraHosts above):
  // {
  //   id: 'official-trailer', name: 'Official trailer', kind: 'trailer', enabled: true, priority: 20,
  //   hosts: ['www.youtube-nocookie.com'],
  //   urlTemplate: 'https://www.youtube-nocookie.com/embed/{key}?rel=0'
  // },
  // {
  //   id: 'self-hosted', name: 'Self-hosted media', kind: 'direct', enabled: true, priority: 30,
  //   hosts: ['media.example.com'],
  //   urlTemplate: 'https://media.example.com/{type}/{tmdbId}.mp4'
  // }
  futureProviders: []
};
