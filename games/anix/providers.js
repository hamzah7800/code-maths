/* Anix modular provider registry.
 *
 * Each source is an isolated adapter so one source can fail or be unconfigured
 * without breaking the rest of Anix:
 *   - archive  : Internet Archive public-domain playback (native HTML5 video)
 *   - tvmaze   : TV show metadata / episode guides (no video)
 *   - drive    : the user's own authorised Google Drive library (read-only)
 *   - embed-*  : optional licensed embed providers configured by the site owner
 *                in providers-config.js. Nothing is enabled unless configured.
 *
 * Security rules enforced here:
 *   - Playback/embed URLs must be https://.
 *   - URLs with embedded usernames/passwords are rejected.
 *   - localhost, private/link-local/metadata IPs and non-approved hosts are rejected.
 *   - Embeds are created with a sandboxed iframe element (never innerHTML) and
 *     only after the URL passes validation.
 *   - No scraping, DRM workarounds, paywall bypasses, geo-unblocking or proxy
 *     of unauthorised streams exists in this module.
 */
(function (global) {
  'use strict';

  var ID_RE = /^[a-z0-9][a-z0-9._-]{1,47}$/;
  var HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  var registry = new Map();
  var invalidConfigs = [];

  function fail(message) {
    throw new Error(message);
  }

  function normalizeHost(value) {
    var host = String(value || '').trim().toLowerCase().replace(/\.$/, '');
    if (!host || host === '*' || host.indexOf('*') !== -1) return '';
    if (host.indexOf('://') !== -1 || host.indexOf('/') !== -1) return '';
    if (host === 'localhost' || host.slice(-10) === '.localhost' || host.slice(-6) === '.local' || host.slice(-9) === '.internal') return '';
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return '';
    if (host.charAt(0) === '[' || host.indexOf(':') !== -1) return '';
    return HOST_RE.test(host) ? host : '';
  }

  function isApprovedHost(host, approved) {
    var target = String(host || '').toLowerCase().replace(/\.$/, '');
    if (!target) return false;
    for (var i = 0; i < approved.length; i++) {
      var entry = approved[i];
      if (target === entry || target.slice(-(entry.length + 1)) === '.' + entry) return true;
    }
    return false;
  }

  function validateUrl(rawUrl, approvedHosts, label) {
    var parsed;
    try { parsed = new URL(String(rawUrl || '')); }
    catch (e) { fail((label || 'Source') + ' returned an invalid URL.'); }
    if (parsed.protocol !== 'https:') fail((label || 'Source') + ' must use HTTPS.');
    if (parsed.username || parsed.password) fail((label || 'Source') + ' URL must not contain credentials.');
    var host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || host === 'localhost' || host.slice(-10) === '.localhost' || host.slice(-6) === '.local' || host.slice(-9) === '.internal' || host.slice(-11) === '.home.arpa') {
      fail((label || 'Source') + ' URL points to a local address.');
    }
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.charAt(0) === '[' || host.indexOf(':') !== -1) {
      fail((label || 'Source') + ' URL points to a bare IP address, which is not allowed.');
    }
    if (!isApprovedHost(host, approvedHosts || [])) fail((label || 'Source') + ' URL host is not on its approved host list.');
    return parsed.href;
  }

  function register(adapter) {
    if (!adapter || typeof adapter !== 'object') fail('Invalid provider adapter.');
    if (!ID_RE.test(String(adapter.id || ''))) fail('Provider id is invalid.');
    if (!adapter.name) fail('Provider name is required.');
    registry.set(adapter.id, adapter);
    return adapter;
  }

  function get(id) {
    return registry.get(id) || null;
  }

  function all() {
    return Array.from(registry.values());
  }

  function configuredEmbedProviders() {
    var cfg = global.ANIX_PROVIDER_CONFIG || {};
    var list = Array.isArray(cfg.embedProviders) ? cfg.embedProviders : [];
    invalidConfigs = [];
    var out = [];
    list.forEach(function (raw, index) {
      var id = raw && String(raw.id || '').toLowerCase();
      if (!raw || raw.enabled !== true) return;
      if (!ID_RE.test(id)) { invalidConfigs.push({ index: index, reason: 'invalid id' }); return; }
      if (registry.has('embed-' + id)) { invalidConfigs.push({ index: index, reason: 'duplicate id ' + id }); return; }
      var hosts = [];
      (Array.isArray(raw.hosts) ? raw.hosts : []).forEach(function (h) {
        var normalized = normalizeHost(h);
        if (normalized) hosts.push(normalized);
      });
      if (!hosts.length) { invalidConfigs.push({ index: index, reason: 'no valid https host for ' + id }); return; }
      var hasResolver = typeof raw.resolve === 'function' || typeof raw.buildUrl === 'function' || typeof raw.urlTemplate === 'string';
      if (!hasResolver) { invalidConfigs.push({ index: index, reason: 'missing resolve/buildUrl/urlTemplate for ' + id }); return; }
      var adapter = {
        id: 'embed-' + id,
        name: String(raw.name || id),
        kind: 'embed',
        configured: true,
        hosts: hosts,
        licenceNote: String(raw.licenceNote || '').slice(0, 240),
        _raw: raw
      };
      register(adapter);
      out.push(adapter);
    });
    return out;
  }

  function resolveEmbed(providerOrId, film) {
    var provider = typeof providerOrId === 'string' ? get(providerOrId) : providerOrId;
    if (!provider || provider.kind !== 'embed' || !film) return null;
    if (!isEmbedProvider(provider)) return null;
    var raw = provider._raw || {};
    var context = { film: film, id: String(film.id || ''), title: String(film.title || '') };
    var candidate = null;
    try {
      if (typeof raw.resolve === 'function') candidate = raw.resolve(context);
      else if (typeof raw.buildUrl === 'function') candidate = raw.buildUrl(context);
      else if (typeof raw.urlTemplate === 'string') {
        candidate = raw.urlTemplate
          .replace(/\{id\}/g, encodeURIComponent(context.id))
          .replace(/\{title\}/g, encodeURIComponent(context.title));
      }
    } catch (e) {
      return null;
    }
    if (!candidate) return null;
    try {
      return validateUrl(candidate, provider.hosts, provider.name);
    } catch (e) {
      return null;
    }
  }

  // Registry ids for configured embeds are generated when the config is loaded.
  var embedCache = null;
  function isEmbedProvider(provider) {
    return Boolean(provider && provider.kind === 'embed' && provider.configured && provider._raw);
  }
  function embedProviders() {
    if (!embedCache) embedCache = configuredEmbedProviders();
    return embedCache;
  }

  function createEmbedFrame(providerOrId, film, options) {
    var provider = typeof providerOrId === 'string' ? get(providerOrId) : providerOrId;
    if (!provider || provider.kind !== 'embed') fail('Unknown embed provider.');
    var url = resolveEmbed(provider, film);
    if (!url) fail(provider.name + ' has no valid playback URL for this title.');
    var frame = document.createElement('iframe');
    frame.className = 'player-embed-frame';
    frame.title = (options && options.title) || (provider.name + ' player');
    frame.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
    frame.setAttribute('allowfullscreen', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-presentation allow-popups allow-popups-to-escape-sandbox');
    if (options && typeof options.referrerPolicy === 'string' && options.referrerPolicy) frame.setAttribute('referrerpolicy', options.referrerPolicy);
    frame.src = url;
    return frame;
  }

  // ----- Built-in adapters -------------------------------------------------
  register({
    id: 'archive',
    name: 'Internet Archive',
    kind: 'playback',
    capabilities: ['search', 'metadata', 'direct-html5-video'],
    hosts: ['archive.org'],
    validateFileUrl: function (url) {
      var href = validateUrl(url, ['archive.org'], 'Internet Archive');
      var parsed = new URL(href);
      if (parsed.pathname.indexOf('/download/') !== 0) fail('Internet Archive playback URL must be a /download/ file URL.');
      return href;
    },
    buildFileUrl: function (id, fileName) {
      var safeId = encodeURIComponent(String(id || ''));
      var safePath = String(fileName || '').split('/').map(encodeURIComponent).join('/');
      return this.validateFileUrl('https://archive.org/download/' + safeId + '/' + safePath);
    }
  });

  register({
    id: 'tvmaze',
    name: 'TVMaze',
    kind: 'metadata',
    capabilities: ['search', 'show-details', 'episode-guide'],
    hosts: ['api.tvmaze.com'],
    validateApiUrl: function (url) {
      var href = validateUrl(url, ['api.tvmaze.com'], 'TVMaze');
      var parsed = new URL(href);
      if (parsed.hostname !== 'api.tvmaze.com') fail('TVMaze URL must use api.tvmaze.com.');
      return href;
    }
  });

  register({
    id: 'drive',
    name: 'Google Drive',
    kind: 'personal-library',
    capabilities: ['oauth-readonly', 'direct-html5-video', 'official-preview-fallback'],
    hosts: ['googleapis.com', 'drive.google.com'],
    validateStreamUrl: function (url) {
      var href = validateUrl(url, ['googleapis.com'], 'Google Drive');
      var parsed = new URL(href);
      if (parsed.hostname !== 'www.googleapis.com' || parsed.pathname.indexOf('/drive/v3/files/') !== 0) {
        fail('Google Drive stream URL must use the official Drive API v3 files endpoint.');
      }
      return href;
    },
    validatePreviewUrl: function (url) {
      var href = validateUrl(url, ['drive.google.com'], 'Google Drive preview');
      var parsed = new URL(href);
      if (parsed.hostname !== 'drive.google.com' || !/^\/(file\/d\/[^/]+\/preview|drive\/folders\/)/.test(parsed.pathname)) {
        fail('Google Drive preview URL must use drive.google.com.');
      }
      return href;
    }
  });

  global.AnixProviders = Object.freeze({
    register: register,
    get: get,
    all: all,
    embedProviders: embedProviders,
    resolveEmbed: resolveEmbed,
    createEmbedFrame: createEmbedFrame,
    validateUrl: validateUrl,
    validateArchiveFileUrl: function (url) { return get('archive').validateFileUrl(url); },
    buildArchiveFileUrl: function (id, name) { return get('archive').buildFileUrl(id, name); },
    validateDriveStreamUrl: function (url) { return get('drive').validateStreamUrl(url); },
    validateDrivePreviewUrl: function (url) { return get('drive').validatePreviewUrl(url); },
    getInvalidConfigs: function () { embedProviders(); return invalidConfigs.slice(); },
    resetConfigCache: function () { embedCache = null; registry.forEach(function (value, key) { if (key.indexOf('embed-') === 0) registry.delete(key); }); }
  });
})(window);
