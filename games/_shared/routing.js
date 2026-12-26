/* Code Maths central routing policy (Overhaul 8.0).
 *
 * One small, dependency-free source of truth for:
 *   - local games/apps (load directly from this site)
 *   - external games (open in proxy player mode, routed through /api/web)
 *   - Street Fighter (the one explicit direct external exception)
 *   - Koma providers (server-side fixed routes in /api/proxy)
 *   - Anix providers (metadata /api/anix; availability checks /api/web; playback direct)
 *
 * The policy never changes a route silently. Unsupported or unsafe destinations are
 * reported as such so callers can show the real reason.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.CMRouting = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STREET_FIGHTER_ID = 'street-fighter';
  // Exact destination already used by the games hub before the 8.0 overhaul.
  var STREET_FIGHTER_URL = 'https://gorgeous-brigadeiros-e5e250.netlify.app/';
  var XBOX_PLAY_URL = 'https://www.xbox.com/play';

  var scriptBase = '';
  try {
    if (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) {
      scriptBase = new URL('../../', document.currentScript.src).href;
    }
  } catch (e) { scriptBase = ''; }

  function siteBase(options) {
    if (options && options.baseUrl) {
      try { return new URL(options.baseUrl, locationHref()).href; } catch (e) {}
    }
    if (scriptBase) return scriptBase;
    try { return new URL('./', locationHref()).href; } catch (e) {}
    return 'http://localhost/';
  }

  function locationHref() {
    try {
      if (typeof location !== 'undefined' && location.href) return location.href;
    } catch (e) {}
    return 'http://localhost/';
  }

  function absoluteUrl(value, base) {
    if (!value) return '';
    try { return new URL(String(value), base || locationHref()).href; } catch (e) { return ''; }
  }

  var PLAYER_PATH = 'proxy/index.html';

  var PROVIDER_POLICIES = Object.freeze({
    koma: Object.freeze({
      app: 'Koma',
      transport: 'server-fixed-route',
      endpointPath: '/api/proxy',
      webProxyPath: '/api/web',
      usesWebProxyForProviders: false,
      arbitraryProxy: false,
      note: 'Every Koma provider call runs inside the dedicated fixed-route /api/proxy backend. The backend only permits its own source functions and image host allowlists, so Koma does not recursively proxy /api/proxy and never accepts arbitrary URLs.',
      providers: Object.freeze({
        mangadex: { name: 'MangaDex', route: '/api/proxy?type=source-* / chapter / image', method: 'server-fixed-route', hosts: ['api.mangadex.org', 'uploads.mangadex.org', 'api.mangadex.network'] },
        mangafire: { name: 'MangaFire', route: '/api/proxy?type=source-*', method: 'server-fixed-route', hosts: ['mangafire.to', 's.mfcdn.nl'] },
        onemanga: { name: '1Manga', route: '/api/proxy?type=source-*', method: 'server-fixed-route', hosts: ['1manga.co'] },
        asura: { name: 'Asura Scans', route: '/api/proxy?type=source-*', method: 'server-fixed-route', hosts: ['api.asurascans.com', 'asurascans.com', 'cdn.asurascans.com'] },
        mangakatana: { name: 'MangaKatana', route: '/api/proxy?type=source-*', method: 'server-fixed-route', hosts: ['mangakatana.com'] },
        mangaread: { name: 'MangaRead', route: '/api/proxy?type=source-*', method: 'server-fixed-route', hosts: ['www.mangaread.org'] },
        mangapill: { name: 'MangaPill', route: '/api/proxy?type=source-*', method: 'server-fixed-route', hosts: ['mangapill.com'] },
        anilist: { name: 'AniList', route: '/api/proxy?type=anilist-search / catalogue', method: 'server-fixed-route', hosts: ['graphql.anilist.co', 's4.anilist.co'] },
        kitsu: { name: 'Kitsu', route: '/api/proxy?type=kitsu-search', method: 'server-fixed-route', hosts: ['kitsu.io', 'media.kitsu.io', 'media.kitsu.app'] },
        tenrai: { name: 'Tenrai', route: '/api/proxy?type=tenrai-search', method: 'server-fixed-route', hosts: ['api.tenrai.org'] },
        mangabaka: { name: 'MangaBaka', route: '/api/proxy?type=mangabaka-search', method: 'server-fixed-route', hosts: ['api.mangabaka.org', 'cdn.mangabaka.dev', 'cdn.mangabaka.org'] },
        mangaupdates: { name: 'MangaUpdates', route: '/api/proxy?type=mangaupdates-search', method: 'server-fixed-route', hosts: ['api.mangaupdates.com', 'cdn.mangaupdates.com'] },
        mal: { name: 'MyAnimeList', route: '/api/proxy?type=mal-search', method: 'server-fixed-route', hosts: ['api.myanimelist.net', 'cdn.myanimelist.net'] },
        comick: { name: 'Comick', route: 'disabled by default (/api/proxy?type=comick-* when approved)', method: 'server-fixed-route', hosts: ['api.comick.dev', 'meo.comick.pictures'], disabled: true },
        consumet: { name: 'Consumet', route: '/api/proxy?type=consumet-* (self-hosted CONSUMET_BASE_URL)', method: 'server-fixed-route', hosts: ['self-hosted HTTPS service'], optional: true }
      })
    }),
    anix: Object.freeze({
      app: 'Anix',
      transport: 'hybrid',
      metadataPath: '/api/anix',
      availabilityProxyPath: '/api/web',
      playbackMode: 'direct-browser',
      usesWebProxyForPlayback: false,
      usesWebProxyForAvailability: true,
      note: 'TMDB metadata and credentials stay on /api/anix. Provider availability checks use /api/web HEAD requests. The embed document and video playback load directly in the sandboxed provider iframe because cookies, DRM/EME, CineSrc postMessage origin checks and WebRTC media are not supported through the HTTP proxy. No silent fallback to a different route is performed.',
      providers: Object.freeze({
        cinesrc: { name: 'CineSrc', embedHost: 'cinesrc.st', probeRoute: '/api/web (HEAD /embed/movie/603)', playbackMode: 'direct-browser', protocol: 'cinesrc postMessage' },
        'vidsrc-ir': { name: 'VidSrc (ir)', embedHost: 'vidsrc.ir', probeRoute: '/api/web (HEAD /embed/movie/603)', playbackMode: 'direct-browser', protocol: 'manual episode controls' },
        'vidsrc2-ru': { name: 'VidSrc (ru)', embedHost: 'vidsrc2.ru', probeRoute: '/api/web (HEAD /embed/movie/603)', playbackMode: 'direct-browser', protocol: 'manual episode controls' },
        'vidsrc-sh': { name: 'VidSrc (sh)', embedHost: 'vidsrc.sh', probeRoute: '/api/web (HEAD /embed/movie/603)', playbackMode: 'direct-browser', protocol: 'manual episode controls' }
      })
    }),
    xbox: Object.freeze({
      app: 'Xbox Cloud Gaming',
      url: XBOX_PLAY_URL,
      embedded: false,
      playbackMode: 'top-level-browser',
      reason: 'Xbox Cloud Gaming blocks embedding and requires account sign-in plus low-latency WebRTC/UDP media and controller access. The HTTP proxy does not tunnel WebRTC/UDP and does not bypass frame, DRM, account or network restrictions. Use the official site in a supported top-level browser.'
    })
  });

  var KOMA_NAME_TO_ID = Object.freeze({
    'MangaDex': 'mangadex', 'MangaFire': 'mangafire', '1Manga': 'onemanga', 'Asura Scans': 'asura',
    'MangaKatana': 'mangakatana', 'MangaRead': 'mangaread', 'MangaPill': 'mangapill',
    'AniList': 'anilist', 'Kitsu': 'kitsu', 'Tenrai': 'tenrai', 'MangaBaka': 'mangabaka',
    'MangaUpdates': 'mangaupdates', 'MyAnimeList': 'mal', 'Comick': 'comick', 'Consumet': 'consumet'
  });

  function isStreetFighterGame(entry, base) {
    if (typeof entry === 'string') {
      var raw = entry.trim();
      if (/^street-fighter$/i.test(raw)) return true;
      return absoluteUrl(raw, base) === absoluteUrl(STREET_FIGHTER_URL, base);
    }
    if (!entry || typeof entry !== 'object') return false;
    if (String(entry.id || '').toLowerCase() === STREET_FIGHTER_ID) return true;
    return absoluteUrl(entry.url, base) === absoluteUrl(STREET_FIGHTER_URL, base);
  }

  function playerUrlFor(target, title, options) {
    var base = siteBase(options);
    var url = new URL(PLAYER_PATH, base);
    url.searchParams.set('player', '1');
    url.searchParams.set('url', target);
    if (title) url.searchParams.set('title', title);
    return url.href;
  }

  /**
   * Decide how a catalogue entry should launch.
   * Returns { mode, target, destination, playerUrl, usesProxy, directException, reason }.
   * mode: local | proxy-player | direct-exception | unavailable | blocked
   */
  function decideGameRoute(entry, options) {
    var opts = options || {};
    var base = siteBase(opts);
    if (!entry || typeof entry !== 'object' || !entry.url) {
      return { mode: 'blocked', target: '', destination: '', playerUrl: '', usesProxy: false, directException: false, reason: 'This catalogue entry has no launch URL.' };
    }
    if (entry.status === 'unavailable') {
      return { mode: 'unavailable', target: '', destination: '', playerUrl: '', usesProxy: false, directException: false, reason: entry.name + ' is marked unavailable.' };
    }
    var target = absoluteUrl(entry.url, base);
    if (!target || !/^https?:\/\//i.test(target)) {
      return { mode: 'blocked', target: target, destination: '', playerUrl: '', usesProxy: false, directException: false, reason: 'Only http:// and https:// destinations are allowed.' };
    }
    var external = entry.kind === 'external' || entry.external === true || opts.external === true;
    if (external) {
      if (isStreetFighterGame(entry, base)) {
        return {
          mode: 'direct-exception', target: target, destination: target, playerUrl: '', usesProxy: false, directException: true,
          reason: 'Street Fighter is the single explicit direct external game exception and never uses /api/web.'
        };
      }
      return {
        mode: 'proxy-player', target: target, destination: playerUrlFor(target, entry.name || entry.id || '', opts), playerUrl: playerUrlFor(target, entry.name || entry.id || '', opts), usesProxy: true, directException: false,
        reason: 'External games open in the proxy player and route through /api/web.'
      };
    }
    return {
      mode: 'local', target: target, destination: target, playerUrl: '', usesProxy: false, directException: false,
      reason: 'Locally hosted games and apps load directly from this site.'
    };
  }

  function providerPolicy(app) {
    var key = String(app || '').toLowerCase();
    return PROVIDER_POLICIES[key] || null;
  }

  function komaProviderId(nameOrId) {
    var raw = String(nameOrId || '').trim();
    if (KOMA_NAME_TO_ID[raw]) return KOMA_NAME_TO_ID[raw];
    var lower = raw.toLowerCase();
    var ids = Object.keys(PROVIDER_POLICIES.koma.providers);
    return ids.indexOf(lower) !== -1 ? lower : '';
  }

  function komaProvider(providerIdOrName) {
    var id = komaProviderId(providerIdOrName);
    return id ? { id: id, policy: PROVIDER_POLICIES.koma, provider: PROVIDER_POLICIES.koma.providers[id] } : null;
  }

  function anixProvider(providerIdOrName) {
    var key = String(providerIdOrName || '').trim().toLowerCase();
    var providers = PROVIDER_POLICIES.anix.providers;
    if (providers[key]) return { id: key, policy: PROVIDER_POLICIES.anix, provider: providers[key] };
    var found = Object.keys(providers).find(function (id) {
      return providers[id].name.toLowerCase() === key || providers[id].embedHost === key;
    });
    return found ? { id: found, policy: PROVIDER_POLICIES.anix, provider: providers[found] } : null;
  }

  function providerRoute(app, providerIdOrName) {
    var lower = String(app || '').toLowerCase();
    if (lower === 'koma') { var k = komaProvider(providerIdOrName); return k ? { app: 'koma', id: k.id, route: k.provider.route, method: k.provider.method, hosts: k.provider.hosts.slice(), note: k.policy.note } : null; }
    if (lower === 'anix') { var a = anixProvider(providerIdOrName); return a ? { app: 'anix', id: a.id, route: a.policy.availabilityProxyPath + ' (HEAD ' + a.provider.embedHost + '/embed/movie/603)', playbackRoute: 'direct-browser', metadataRoute: a.policy.metadataPath, hosts: [a.provider.embedHost], note: a.policy.note } : null; }
    return null;
  }

  return Object.freeze({
    STREET_FIGHTER_ID: STREET_FIGHTER_ID,
    STREET_FIGHTER_URL: STREET_FIGHTER_URL,
    XBOX_PLAY_URL: XBOX_PLAY_URL,
    PROVIDER_POLICIES: PROVIDER_POLICIES,
    siteBase: siteBase,
    absoluteUrl: absoluteUrl,
    isStreetFighterGame: isStreetFighterGame,
    playerUrlFor: playerUrlFor,
    decideGameRoute: decideGameRoute,
    providerPolicy: providerPolicy,
    komaProviderId: komaProviderId,
    komaProvider: komaProvider,
    anixProvider: anixProvider,
    providerRoute: providerRoute
  });
});
