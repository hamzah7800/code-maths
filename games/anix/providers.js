/* Anix modular playback provider registry.
 *
 * Metadata (TMDB, see anix-metadata.js) is completely separate from playback
 * sources (this file). Providers are adapters that can be switched, prioritised
 * or extended through providers-config.js:
 *   - kind: 'embed'   -> iframe player (CineSrc, VidSrc mirrors)
 *   - kind: 'trailer' -> official trailer embed (optional, disabled by default)
 *   - kind: 'direct'  -> self-hosted media URL (optional, disabled by default)
 *
 * Security rules enforced here:
 *   - Every enabled provider host must be listed in the explicit allowlist in
 *     providers-config.js (allowedEmbedHosts / allowedExtraHosts).
 *   - Only https:// URLs without credentials are accepted.
 *   - Wildcards, localhost, private names, bare IPs and non-443 ports are rejected.
 *   - Embed URLs must stay on the provider's approved host and /embed/ path.
 *   - CineSrc postMessage events and commands are validated here (strict origin
 *     https://cinesrc.st plus message structure checks).
 *   - VidSrc mirrors do not get CineSrc postMessage calls; their URLs use only
 *     the documented /embed/movie/{id} and /embed/tv/{id}/{season}/{episode} paths.
 */
(function (global) {
  'use strict';

  var ID_RE = /^[a-z0-9][a-z0-9._-]{1,47}$/;
  var HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  var TMDB_ID_RE = /^\d{1,10}$/;
  var KIND_LIST = ['embed', 'trailer', 'direct'];
  var CINESRC_ORIGIN = 'https://cinesrc.st';
  var DEFAULT_COLOR = '#e50914';
  var QUALITY_LIST = ['auto', '1080', '720', '480'];

  var registry = new Map();
  var configuredCache = null;
  var invalidConfigs = [];

  function fail(message) {
    throw new Error(message);
  }

  function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function normalizeHost(value) {
    var host = String(value || '').trim().toLowerCase().replace(/\.$/, '');
    if (!host || host === '*' || host.indexOf('*') !== -1) return '';
    if (host.indexOf('://') !== -1 || host.indexOf('/') !== -1 || host.indexOf(':') !== -1) return '';
    if (host === 'localhost' || host.slice(-10) === '.localhost' || host.slice(-6) === '.local' || host.slice(-9) === '.internal') return '';
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return '';
    if (host.charAt(0) === '[') return '';
    return HOST_RE.test(host) ? host : '';
  }

  function normalizedHostList(list) {
    var out = [];
    var raw = Array.isArray(list) ? list : [];
    raw.forEach(function (entry) {
      var host = normalizeHost(entry);
      if (host && out.indexOf(host) === -1) out.push(host);
    });
    return out;
  }

  function isApprovedHost(host, approved) {
    var target = String(host || '').toLowerCase().replace(/\.$/, '');
    if (!target) return false;
    var list = Array.isArray(approved) ? approved : [];
    for (var i = 0; i < list.length; i++) {
      if (target === String(list[i]).toLowerCase().replace(/\.$/, '')) return true;
    }
    return false;
  }

  function validateUrl(rawUrl, approvedHosts, label) {
    var name = label || 'Source';
    var parsed;
    try { parsed = new URL(String(rawUrl || '')); }
    catch (e) { fail(name + ' returned an invalid URL.'); }
    if (parsed.protocol !== 'https:') fail(name + ' must use HTTPS.');
    if (parsed.username || parsed.password) fail(name + ' URL must not contain credentials.');
    if (parsed.port && parsed.port !== '443') fail(name + ' URL port is not allowed.');
    var host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || host === 'localhost' || host.slice(-10) === '.localhost' || host.slice(-6) === '.local' || host.slice(-9) === '.internal' || host.slice(-11) === '.home.arpa') {
      fail(name + ' URL points to a local address.');
    }
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.charAt(0) === '[' || host.indexOf(':') !== -1) {
      fail(name + ' URL points to a bare IP address, which is not allowed.');
    }
    if (!isApprovedHost(host, approvedHosts || [])) fail(name + ' URL host is not on its approved host list.');
    return parsed.href;
  }

  function allowedHostsForKind(kind) {
    var cfg = global.ANIX_PROVIDER_CONFIG || {};
    if (kind === 'embed') return normalizedHostList(cfg.allowedEmbedHosts);
    return normalizedHostList(cfg.allowedExtraHosts);
  }

  function allAllowedHosts() {
    var cfg = global.ANIX_PROVIDER_CONFIG || {};
    return normalizedHostList(cfg.allowedEmbedHosts).concat(
      normalizedHostList(cfg.allowedExtraHosts).filter(function (h) {
        return normalizedHostList(cfg.allowedEmbedHosts).indexOf(h) === -1;
      })
    );
  }

  function toBool(value, fallback) {
    if (value === true || value === 'true' || value === 1 || value === '1') return true;
    if (value === false || value === 'false' || value === 0 || value === '0') return false;
    return fallback;
  }

  function clampNumber(value, min, max, fallback) {
    var num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, num));
  }

  function sanitizeColor(value) {
    var raw = String(value || '').trim();
    if (/^#?[0-9a-fA-F]{6}$/.test(raw)) return '#' + raw.replace('#', '').toLowerCase();
    return DEFAULT_COLOR;
  }

  function sanitizeBack(value) {
    var raw = String(value == null ? 'close' : value).trim();
    if (!raw || raw === 'close') return 'close';
    try {
      return validateUrl(raw, [new URL(raw).hostname], 'Return URL');
    } catch (e) {
      return 'close';
    }
  }

  var CINESRC_DEFAULTS = Object.freeze({
    seek: 10,
    autoplay: true,
    muted: false,
    color: DEFAULT_COLOR,
    controls: true,
    back: 'close',
    autonext: true,
    autoskip: false,
    prioritize: false,
    continueprompt: true,
    quality: '1080',
    febbox: ''
  });

  function sanitizeCineSrcParams(prefs, media) {
    var input = isPlainObject(prefs) ? prefs : {};
    var out = {};
    out.seek = Math.round(clampNumber(input.seek, 1, 99, CINESRC_DEFAULTS.seek));
    out.autoplay = toBool(input.autoplay, CINESRC_DEFAULTS.autoplay);
    out.muted = toBool(input.muted, CINESRC_DEFAULTS.muted);
    out.color = sanitizeColor(input.color);
    out.controls = toBool(input.controls, CINESRC_DEFAULTS.controls);
    out.back = sanitizeBack(input.back);
    out.autonext = toBool(input.autonext, CINESRC_DEFAULTS.autonext);
    out.autoskip = toBool(input.autoskip, CINESRC_DEFAULTS.autoskip);
    out.prioritize = toBool(input.prioritize, CINESRC_DEFAULTS.prioritize);
    var lastserver = String(input.lastserver || '').trim();
    if (/^[A-Za-z0-9._:-]{1,80}$/.test(lastserver)) out.lastserver = lastserver;
    var resumeAt = media && media.resumeAt != null ? Number(media.resumeAt) : NaN;
    if (!Number.isFinite(resumeAt)) resumeAt = Number(input.t);
    if (Number.isFinite(resumeAt) && resumeAt > 0) {
      out.t = Math.min(31536000, Math.round(resumeAt * 100) / 100);
      out.continueprompt = toBool(input.continueprompt, CINESRC_DEFAULTS.continueprompt);
    }
    out.quality = QUALITY_LIST.indexOf(String(input.quality)) !== -1 ? String(input.quality) : CINESRC_DEFAULTS.quality;
    var febbox = String(input.febbox || '').trim();
    if (febbox && febbox.length <= 512) out.febbox = febbox;
    return out;
  }

  function normalizeMedia(media) {
    if (!media || typeof media !== 'object') fail('Media details are required.');
    var type = String(media.type || media.mediaType || '').toLowerCase();
    if (type !== 'movie' && type !== 'tv') fail('Media type must be "movie" or "tv".');
    var id = String(media.tmdbId != null ? media.tmdbId : media.id != null ? media.id : '');
    if (!TMDB_ID_RE.test(id)) fail('A numeric TMDB id is required.');
    var out = { type: type, tmdbId: id };
    if (type === 'tv') {
      var season = Number(media.season);
      var episode = Number(media.episode);
      if (!Number.isInteger(season) || season < 0 || season > 100) fail('A valid season number is required for TV.');
      if (!Number.isInteger(episode) || episode < 1 || episode > 10000) fail('A valid episode number is required for TV.');
      out.season = season;
      out.episode = episode;
    }
    if (media.resumeAt != null) out.resumeAt = Number(media.resumeAt) || 0;
    return out;
  }

  function buildCineSrcUrl(provider, media, prefs) {
    var info = normalizeMedia(media);
    var base = validateUrl(provider.embedBase, provider.hosts, provider.name).replace(/\/+$/, '');
    var url = base + '/' + info.type + '/' + info.tmdbId;
    var params = new URLSearchParams();
    if (info.type === 'tv') {
      params.set('s', String(info.season));
      params.set('e', String(info.episode));
    }
    var custom = sanitizeCineSrcParams(prefs, info);
    Object.keys(custom).forEach(function (key) {
      var value = custom[key];
      if (typeof value === 'boolean') params.set(key, value ? 'true' : 'false');
      else params.set(key, String(value));
    });
    if (info.type === 'tv') {
      // Keep s/e first and let URLSearchParams encode # as %23 (for color) and URLs.
      var rest = params.toString();
      url += '?' + rest;
    } else {
      url += '?' + params.toString();
    }
    return validateEmbedUrl(url, provider);
  }

  function buildVidSrcUrl(provider, media) {
    var info = normalizeMedia(media);
    var base = validateUrl(provider.embedBase, provider.hosts, provider.name).replace(/\/+$/, '');
    var url = base + '/' + info.type + '/' + info.tmdbId;
    if (info.type === 'tv') url += '/' + info.season + '/' + info.episode;
    return validateEmbedUrl(url, provider);
  }

  function applyTemplate(template, context) {
    return String(template || '').replace(/\{(\w+)\}/g, function (match, key) {
      if (!Object.prototype.hasOwnProperty.call(context, key)) return '';
      return encodeURIComponent(String(context[key] == null ? '' : context[key]));
    });
  }

  function buildFutureProviderUrl(provider, media, prefs) {
    if (!media || typeof media !== 'object') fail('Media details are required.');
    var raw = provider._raw || {};
    var context = {
      type: String(media.type || media.mediaType || ''),
      tmdbId: String(media.tmdbId != null ? media.tmdbId : media.id != null ? media.id : ''),
      id: String(media.tmdbId != null ? media.tmdbId : media.id != null ? media.id : ''),
      season: media.season,
      episode: media.episode,
      key: String(media.key || '').trim(),
      title: String(media.title || '')
    };
    var candidate = null;
    try {
      if (typeof raw.resolve === 'function') candidate = raw.resolve({ media: media, prefs: prefs || {} });
      else if (typeof raw.buildUrl === 'function') candidate = raw.buildUrl(context);
      else if (typeof raw.urlTemplate === 'string') candidate = applyTemplate(raw.urlTemplate, context);
    } catch (e) {
      fail(provider.name + ' could not build a playback URL.');
    }
    if (!candidate) fail(provider.name + ' has no playback URL for this title.');
    return validateUrl(candidate, provider.hosts, provider.name);
  }

  function validateEmbedUrl(rawUrl, providerOrId) {
    var provider = typeof providerOrId === 'string' ? get(providerOrId) : providerOrId;
    if (!provider || provider.kind !== 'embed') fail('Unknown embed provider.');
    var href = validateUrl(rawUrl, provider.hosts, provider.name);
    if (!isApprovedHost(new URL(href).hostname, allowedHostsForKind('embed'))) fail(provider.name + ' host is not on the global embed allowlist.');
    if (provider.embedBase) {
      var expectedPath = new URL(provider.embedBase).pathname.replace(/\/+$/, '');
      var actualPath = new URL(href).pathname;
      if (actualPath.indexOf(expectedPath + '/') !== 0) fail(provider.name + ' embed URL must stay under ' + expectedPath + '/.');
    }
    return href;
  }

  function adapterLooksLike(resolveCapable) {
    return Boolean(resolveCapable && (
      typeof resolveCapable.resolve === 'function' ||
      typeof resolveCapable.buildUrl === 'function' ||
      typeof resolveCapable.urlTemplate === 'string'
    ));
  }

  function buildConfiguredAdapter(raw, index) {
    if (!raw || typeof raw !== 'object') return { error: 'entry is not an object' };
    if (raw.enabled !== true) return { skipped: true };
    var id = String(raw.id || '').toLowerCase();
    if (!ID_RE.test(id)) return { error: 'invalid id', id: id || ('#' + index) };
    if (registry.has(id)) return { error: 'duplicate id ' + id, id: id };
    var kind = String(raw.kind || 'embed').toLowerCase();
    if (KIND_LIST.indexOf(kind) === -1) return { error: 'unknown kind for ' + id, id: id };
    if (raw.hosts == null || !Array.isArray(raw.hosts) || raw.hosts.length === 0) return { error: 'no valid https host for ' + id, id: id };
    var hosts = [];
    var badHost = '';
    raw.hosts.forEach(function (entry) {
      var host = normalizeHost(entry);
      if (!host) badHost = String(entry);
      else if (hosts.indexOf(host) === -1) hosts.push(host);
    });
    if (!hosts.length || badHost) return { error: 'no valid https host for ' + id, id: id };
    var allowed = allowedHostsForKind(kind);
    for (var i = 0; i < hosts.length; i++) {
      if (!isApprovedHost(hosts[i], allowed)) {
        return { error: 'host not in ' + (kind === 'embed' ? 'allowedEmbedHosts' : 'allowedExtraHosts') + ' for ' + id + ': ' + hosts[i], id: id };
      }
    }
    var adapter = {
      id: id,
      name: String(raw.name || id),
      role: String(raw.role || ''),
      kind: kind,
      enabled: true,
      priority: Number.isFinite(Number(raw.priority)) ? Number(raw.priority) : 100,
      hosts: hosts,
      origin: '',
      embedBase: '',
      urlPattern: '',
      protocol: 'none',
      supports: isPlainObject(raw.supports) ? raw.supports : { movie: true, tv: true, postMessage: false, internalNavigation: false },
      note: String(raw.note || ''),
      configured: true,
      _raw: raw
    };
    if (kind === 'embed') {
      var pattern = String(raw.urlPattern || '').toLowerCase();
      var hasCustom = adapterLooksLike(raw);
      if (pattern === 'cinesrc' || pattern === 'vidsrc') {
        var base;
        try {
          base = validateUrl(raw.embedBase, hosts, adapter.name);
        } catch (e) {
          return { error: 'invalid embedBase for ' + id, id: id };
        }
        var baseUrl = new URL(base);
        if (baseUrl.pathname.replace(/\/+$/, '').indexOf('/embed') !== 0) return { error: 'embedBase path must start with /embed for ' + id, id: id };
        adapter.embedBase = baseUrl.origin + baseUrl.pathname.replace(/\/+$/, '');
        adapter.urlPattern = pattern;
        adapter.origin = baseUrl.origin;
        if (pattern === 'cinesrc') {
          if (raw.protocol === 'cinesrc' && adapter.origin !== CINESRC_ORIGIN) {
            return { error: 'cinesrc protocol requires https://cinesrc.st for ' + id, id: id };
          }
          adapter.protocol = raw.protocol === 'cinesrc' ? 'cinesrc' : 'none';
        }
      } else if (!hasCustom) {
        return { error: 'missing embedBase/urlPattern/resolve for ' + id, id: id };
      }
    } else if (!adapterLooksLike(raw)) {
      return { error: 'missing urlTemplate/resolve for ' + id, id: id };
    }
    return { adapter: adapter };
  }

  function configList() {
    var cfg = global.ANIX_PROVIDER_CONFIG || {};
    var list = [];
    if (Array.isArray(cfg.embedProviders)) list = list.concat(cfg.embedProviders);
    if (Array.isArray(cfg.futureProviders)) list = list.concat(cfg.futureProviders);
    if (Array.isArray(cfg.providers)) list = list.concat(cfg.providers);
    return list;
  }

  function loadConfigured() {
    if (configuredCache) return configuredCache;
    invalidConfigs = [];
    var map = new Map();
    configList().forEach(function (raw, index) {
      var rawId = raw && typeof raw === 'object' ? String(raw.id || '').toLowerCase() : '';
      if (rawId && raw.enabled === true && ID_RE.test(rawId) && map.has(rawId)) {
        invalidConfigs.push({ index: index, id: rawId, reason: 'duplicate id ' + rawId });
        return;
      }
      var result = buildConfiguredAdapter(raw, index);
      if (!result || result.skipped) return;
      if (result.error) {
        invalidConfigs.push({ index: index, id: result.id || '', reason: result.error });
        return;
      }
      map.set(result.adapter.id, result.adapter);
    });
    configuredCache = map;
    return configuredCache;
  }

  function register(adapter) {
    if (!adapter || typeof adapter !== 'object') fail('Invalid provider adapter.');
    if (!ID_RE.test(String(adapter.id || ''))) fail('Provider id is invalid.');
    if (!adapter.name) fail('Provider name is required.');
    var kind = String(adapter.kind || 'embed');
    if (KIND_LIST.indexOf(kind) === -1) fail('Provider kind is invalid.');
    registry.set(String(adapter.id).toLowerCase(), adapter);
    return adapter;
  }

  function get(id) {
    var key = String(id || '').toLowerCase();
    if (registry.has(key)) return registry.get(key);
    return loadConfigured().get(key) || null;
  }

  function all() {
    var out = [];
    registry.forEach(function (adapter) { out.push(adapter); });
    loadConfigured().forEach(function (adapter) {
      if (!registry.has(adapter.id)) out.push(adapter);
    });
    return out.filter(function (p) { return p.enabled !== false; });
  }

  function providers() {
    return all().slice().sort(function (a, b) { return (Number(a.priority) || 100) - (Number(b.priority) || 100); });
  }

  function embedProviders() {
    return providers().filter(function (p) { return p.kind === 'embed'; });
  }

  function providersFor(mediaType) {
    return embedProviders().filter(function (p) {
      return !p.supports || p.supports[mediaType] !== false;
    });
  }

  function resolveCineSrcUrl(provider, media, prefs) {
    return buildCineSrcUrl(provider, media, prefs);
  }

  function buildPlaybackUrl(providerOrId, media, prefs) {
    var provider = typeof providerOrId === 'string' ? get(providerOrId) : providerOrId;
    if (!provider || provider.enabled === false) fail('Unknown or disabled provider.');
    if (provider.kind === 'embed') {
      if (!provider.configured && !provider._raw) {
        return buildFutureProviderUrl(provider, media, prefs);
      }
      if (provider.urlPattern === 'cinesrc') return resolveCineSrcUrl(provider, media, prefs);
      if (provider.urlPattern === 'vidsrc') return buildVidSrcUrl(provider, media);
      return buildFutureProviderUrl(provider, media, prefs);
    }
    return buildFutureProviderUrl(provider, media, prefs);
  }

  function getInvalidConfigs() {
    loadConfigured();
    return invalidConfigs.slice();
  }

  function resetConfigCache() {
    configuredCache = null;
    invalidConfigs = [];
  }

  function getAllowedHosts() {
    return allAllowedHosts();
  }

  /* ---------------- CineSrc postMessage protocol ----------------
   * Events: { type: 'cinesrc:<event>', ...data } from https://cinesrc.st only.
   * Commands: { type: 'cinesrc:command', command, args } -> iframe.contentWindow
   *           with targetOrigin 'https://cinesrc.st'.
   */
  var CINESRC_EVENTS = [
    'cinesrc:ready', 'cinesrc:play', 'cinesrc:pause', 'cinesrc:loadedmetadata',
    'cinesrc:timeupdate', 'cinesrc:seeking', 'cinesrc:seeked', 'cinesrc:ended',
    'cinesrc:volumechange', 'cinesrc:ratechange', 'cinesrc:nextepisode',
    'cinesrc:skipintro', 'cinesrc:sourceused', 'cinesrc:close', 'cinesrc:error',
    'cinesrc:response'
  ];
  var CINESRC_EVENT_SET = new Set(CINESRC_EVENTS);
  var CINESRC_GETTERS = ['getCurrentTime', 'getDuration', 'getVolume', 'getMuted', 'getPaused', 'getPlaybackRate'];
  var CINESRC_COMMANDS = ['play', 'pause', 'seek', 'setVolume', 'setMuted', 'setPlaybackRate'].concat(CINESRC_GETTERS);

  function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function isFiniteNonNegative(value) {
    return isFiniteNumber(value) && value >= 0;
  }

  function buildCineSrcCommand(command, args) {
    if (typeof command !== 'string' || CINESRC_COMMANDS.indexOf(command) === -1) fail('Unsupported CineSrc command.');
    var input = args == null ? [] : (Array.isArray(args) ? args.slice() : [args]);
    var out = [];
    if (command === 'seek') {
      if (!CINESRC_GETTERS.includes(command) && input.length !== 1) fail('seek requires one time argument.');
      if (!isFiniteNonNegative(input[0])) fail('seek requires a non-negative number.');
      out = [Math.round(input[0] * 100) / 100];
    } else if (command === 'setVolume') {
      if (input.length !== 1 || !isFiniteNumber(input[0])) fail('setVolume requires a number between 0 and 1.');
      out = [Math.min(1, Math.max(0, input[0]))];
    } else if (command === 'setMuted') {
      if (input.length !== 1 || typeof input[0] !== 'boolean') fail('setMuted requires a boolean.');
      out = [input[0]];
    } else if (command === 'setPlaybackRate') {
      if (input.length !== 1 || !isFiniteNumber(input[0]) || input[0] <= 0) fail('setPlaybackRate requires a positive number.');
      out = [Math.min(2, Math.max(0.25, input[0]))];
    } else if (input.length > 0) {
      fail(command + ' does not take arguments.');
    }
    return { type: 'cinesrc:command', command: command, args: out };
  }

  function stringifyError(value) {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') {
      if (typeof value.message === 'string') return value.message;
      try { return JSON.stringify(value); } catch (e) { return 'Player error'; }
    }
    return String(value == null ? 'Player error' : value);
  }

  function parseCineSrcEvent(origin, data, opts) {
    var options = opts || {};
    var expectedOrigin = options.expectedOrigin || CINESRC_ORIGIN;
    if (expectedOrigin !== CINESRC_ORIGIN) return { valid: false, reason: 'expected-origin' };
    if (origin !== CINESRC_ORIGIN) return { valid: false, reason: 'origin' };
    if (options.source !== undefined && options.expectedSource !== undefined && options.source !== options.expectedSource) {
      return { valid: false, reason: 'source' };
    }
    if (!isPlainObject(data)) return { valid: false, reason: 'data' };
    if (typeof data.type !== 'string' || data.type.indexOf('cinesrc:') !== 0) return { valid: false, reason: 'type' };
    if (!CINESRC_EVENT_SET.has(data.type)) return { valid: false, reason: 'unknown-event' };

    var payload = {};
    Object.keys(data).forEach(function (key) {
      if (key !== 'type') payload[key] = data[key];
    });
    var type = data.type;

    if (type === 'cinesrc:timeupdate' || type === 'cinesrc:seeking' || type === 'cinesrc:seeked') {
      if (!isFiniteNonNegative(payload.currentTime) || !isFiniteNonNegative(payload.duration)) return { valid: false, reason: 'payload' };
    } else if (type === 'cinesrc:loadedmetadata') {
      if (!isFiniteNonNegative(payload.duration)) return { valid: false, reason: 'payload' };
    } else if (type === 'cinesrc:volumechange') {
      if (!isFiniteNumber(payload.volume) || payload.volume < 0 || payload.volume > 1 || typeof payload.muted !== 'boolean') return { valid: false, reason: 'payload' };
    } else if (type === 'cinesrc:ratechange') {
      if (!isFiniteNumber(payload.playbackRate) || payload.playbackRate <= 0) return { valid: false, reason: 'payload' };
    } else if (type === 'cinesrc:nextepisode') {
      if (!Number.isInteger(payload.season) || payload.season < 0 || !Number.isInteger(payload.episode) || payload.episode < 1 || typeof payload.internalNavigation !== 'boolean') {
        return { valid: false, reason: 'payload' };
      }
      payload.source = typeof payload.source === 'string' ? payload.source : '';
    } else if (type === 'cinesrc:skipintro') {
      if (!isFiniteNonNegative(payload.time)) return { valid: false, reason: 'payload' };
    } else if (type === 'cinesrc:sourceused') {
      if (typeof payload.sourceId !== 'string' && !isFiniteNumber(payload.sourceId)) return { valid: false, reason: 'payload' };
      payload.sourceId = String(payload.sourceId);
      if (!payload.sourceId.trim()) return { valid: false, reason: 'payload' };
    } else if (type === 'cinesrc:error') {
      if (payload.error == null) return { valid: false, reason: 'payload' };
      payload.error = stringifyError(payload.error);
    } else if (type === 'cinesrc:response') {
      if (typeof payload.command !== 'string' || !payload.command) return { valid: false, reason: 'payload' };
    }
    return { valid: true, type: type, payload: payload };
  }

  global.AnixProviders = {
    register: register,
    get: get,
    all: all,
    providers: providers,
    embedProviders: embedProviders,
    providersFor: providersFor,
    getInvalidConfigs: getInvalidConfigs,
    resetConfigCache: resetConfigCache,
    validateUrl: validateUrl,
    validateEmbedUrl: validateEmbedUrl,
    buildPlaybackUrl: buildPlaybackUrl,
    buildEmbedUrl: buildPlaybackUrl,
    getAllowedHosts: getAllowedHosts,
    normalizeHost: normalizeHost,
    sanitizeCineSrcParams: sanitizeCineSrcParams,
    CINESRC_DEFAULTS: CINESRC_DEFAULTS,
    cinesrcProtocol: {
      EXPECTED_ORIGIN: CINESRC_ORIGIN,
      EVENTS: CINESRC_EVENTS.slice(),
      COMMANDS: CINESRC_COMMANDS.slice(),
      GETTERS: CINESRC_GETTERS.slice(),
      buildCommand: buildCineSrcCommand,
      parseEvent: parseCineSrcEvent
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
