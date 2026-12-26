/* Anix backend configuration and HTTP client.
 *
 * This is the single source of truth for every backend address Anix uses:
 *   - Netlify backend: https://koma-reader-hz.netlify.app
 *   - Anix metadata API: /api/anix
 *   - Web proxy: /api/web
 *
 * Rules:
 *   - No TMDB key, token or other secret ever lives in this file.
 *   - Deployed Netlify builds call same-origin /api/anix and /api/web.
 *   - Local development on port 8787 calls same-origin endpoints; other local
 *     ports call the local dev server on http://localhost:8787.
 *   - GitHub Pages and other static hosts call the deployed Netlify backend.
 *   - Requests never silently fall back to a different host when the proxy or
 *     API fails. Errors are returned with their real HTTP status and message.
 *   - Timeouts, bounded retries and in-flight deduplication are handled here.
 */
(function (global) {
  'use strict';

  var REMOTE_BACKEND_ORIGIN = 'https://koma-reader-hz.netlify.app';
  var LOCAL_BACKEND_ORIGIN = 'http://localhost:8787';
  var API_ANIX_PATH = '/api/anix';
  var API_WEB_PATH = '/api/web';
  var DEFAULT_TIMEOUT_MS = 15000;
  var DEFAULT_ATTEMPTS = 2;
  var RETRY_DELAY_MS = 250;
  var RETRYABLE_STATUS = { 429: true, 502: true, 503: true, 504: true };

  var inflight = new Map();

  function appConfig() {
    return global.ANIX_APP_CONFIG || {};
  }

  function trimSlash(value) {
    return String(value || '').replace(/\/+$/, '');
  }

  function absoluteUrl(value) {
    if (!value) return '';
    try {
      var url = new URL(String(value), (global.location && global.location.href) || undefined);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
    } catch (e) {}
    return '';
  }

  function currentLocation() {
    var loc = global.location || {};
    var host = String(loc.hostname || '').toLowerCase();
    var port = String(loc.port || '');
    var origin = String(loc.origin || '');
    return { host: host, port: port, origin: trimSlash(origin) };
  }

  function isLocalHost(host) {
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  }

  function isNetlifyHost(host) {
    return host === 'netlify.app' || host.slice(-12) === '.netlify.app';
  }

  // Backend origin used for API and proxy requests on this host.
  function resolveBackendOrigin() {
    var cfg = appConfig();
    var explicit = absoluteUrl(cfg.backendOrigin);
    if (explicit) return new URL(explicit).origin;
    var apiBase = absoluteUrl(cfg.apiBase);
    if (apiBase) return new URL(apiBase).origin;
    var loc = currentLocation();
    if (isNetlifyHost(loc.host)) return loc.origin || REMOTE_BACKEND_ORIGIN;
    if (isLocalHost(loc.host)) return loc.port === '8787' ? (loc.origin || LOCAL_BACKEND_ORIGIN) : LOCAL_BACKEND_ORIGIN;
    return REMOTE_BACKEND_ORIGIN;
  }

  function resolveApiBase() {
    var cfg = appConfig();
    if (cfg.apiBase) {
      var base = absoluteUrl(cfg.apiBase);
      if (base) return trimSlash(base);
      return trimSlash(cfg.apiBase);
    }
    return resolveBackendOrigin() + API_ANIX_PATH;
  }

  function resolveWebProxyBase() {
    var cfg = appConfig();
    if (cfg.webProxyBase) {
      var base = absoluteUrl(cfg.webProxyBase);
      if (base) return trimSlash(base);
      return trimSlash(cfg.webProxyBase);
    }
    return resolveBackendOrigin() + API_WEB_PATH;
  }

  function resolveBackendHealthUrl() {
    return resolveApiBase() + '?type=health';
  }

  function resolveWebProxyHealthUrl() {
    return resolveWebProxyBase() + '?health=1';
  }

  function makeError(message, code, status) {
    var error = new Error(message || 'Request failed.');
    error.code = code || 'REQUEST_FAILED';
    if (status != null) error.status = status;
    return error;
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function buildUrl(base, params) {
    var url = new URL(base, (global.location && global.location.href) || undefined);
    if (params && typeof params === 'object') {
      Object.keys(params).forEach(function (key) {
        var value = params[key];
        if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
      });
    }
    return url.href;
  }

  function supportsAbort() {
    return typeof AbortController === 'function';
  }

  /* Low-level single HTTP attempt. Never throws for HTTP error statuses. */
  function fetchRaw(url, options) {
    var opts = options || {};
    var timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
    var controller = supportsAbort() ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, timeoutMs) : 0;
    var started = Date.now();
    var init = {
      method: opts.method || 'GET',
      headers: Object.assign({ Accept: opts.accept || 'application/json' }, opts.headers || {}),
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'follow'
    };
    if (opts.body != null) init.body = opts.body;
    if (controller) init.signal = controller.signal;
    return fetch(url, init).then(function (response) {
      return response.text().then(function (text) { return { text: text, response: response }; });
    }).then(function (result) {
      var response = result.response;
      var text = result.text;
      var data = null;
      var jsonOk = false;
      if (text) {
        try { data = JSON.parse(text); jsonOk = true; } catch (e) { data = null; }
      }
      return {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText || '',
        headers: response.headers,
        data: data,
        jsonOk: jsonOk,
        text: text,
        url: url,
        latencyMs: Date.now() - started,
        error: '',
        code: ''
      };
    }).catch(function (error) {
      if (timer) clearTimeout(timer);
      var timedOut = error && (error.name === 'AbortError' || error.name === 'TimeoutError');
      return {
        ok: false,
        status: 0,
        statusText: '',
        headers: null,
        data: null,
        jsonOk: false,
        text: '',
        url: url,
        latencyMs: Date.now() - started,
        error: timedOut ? 'The request took too long.' : 'Could not reach the server. Check your connection and try again.',
        code: timedOut ? 'TIMEOUT' : 'NETWORK_ERROR',
        timedOut: Boolean(timedOut),
        networkError: !timedOut
      };
    }).then(function (result) {
      if (timer) clearTimeout(timer);
      return result;
    });
  }

  function shouldRetry(result) {
    if (!result) return false;
    if (result.code === 'TIMEOUT') return false;
    if (result.networkError) return true;
    if (result.status === 429 || result.status === 502 || result.status === 504) return true;
    if (result.status === 503 && !(result.data && result.data.code === 'TMDB_NOT_CONFIGURED')) return true;
    return false;
  }

  /*
   * JSON request with timeout, bounded retries and optional in-flight dedupe.
   * Throws an Error with .status, .code and .data on any failure. Errors are
   * never cached or treated as successful responses.
   */
  function requestJson(params, options) {
    var opts = options || {};
    var base = opts.base || resolveApiBase();
    var url = buildUrl(base, params);
    var attempts = Math.max(1, Number(opts.attempts != null ? opts.attempts : DEFAULT_ATTEMPTS));
    var dedupe = opts.dedupe !== false;
    var run = function () {
      var attempt = 0;
      function next() {
        attempt += 1;
        return fetchRaw(url, { timeoutMs: opts.timeoutMs, headers: opts.headers, method: 'GET' }).then(function (result) {
          if ((result.ok || (result.status >= 200 && result.status < 300)) && result.jsonOk && result.data && typeof result.data === 'object') {
            return result;
          }
          if (attempt < attempts && shouldRetry(result)) {
            return sleep(Number(opts.retryDelayMs) >= 0 ? Number(opts.retryDelayMs) : RETRY_DELAY_MS).then(next);
          }
          if (result.ok && !result.jsonOk) {
            var invalid = makeError('The server returned an invalid response.', 'INVALID_RESPONSE', result.status);
            invalid.data = result.data;
            throw invalid;
          }
          if (!result.ok) {
            var info = result.data && typeof result.data === 'object' ? result.data : null;
            var message = (info && info.error) || (result.error || ('Request failed (HTTP ' + result.status + ').'));
            var code = (info && info.code) || result.code || (result.status >= 500 ? 'SERVER_ERROR' : 'REQUEST_FAILED');
            var httpError = makeError(message, code, result.status);
            httpError.data = result.data;
            httpError.latencyMs = result.latencyMs;
            throw httpError;
          }
          var empty = makeError('The server returned an invalid response.', 'INVALID_RESPONSE', result.status || 0);
          empty.data = result.data;
          throw empty;
        });
      }
      return next();
    };
    if (!dedupe) return run();
    if (inflight.has(url)) return inflight.get(url);
    var task = run().finally(function () { inflight.delete(url); });
    inflight.set(url, task);
    return task;
  }

  function fetchJson(url, options) {
    var opts = Object.assign({}, options || {});
    var attempts = opts.attempts != null ? opts.attempts : (opts.retries != null ? Number(opts.retries) + 1 : DEFAULT_ATTEMPTS);
    // requestJson is built around fixed query params; for a full URL use fetchRaw
    // with the same retry and JSON rules.
    var targetUrl = url;
    var count = 0;
    function run() {
      count += 1;
      return fetchRaw(targetUrl, { timeoutMs: opts.timeoutMs, headers: opts.headers, method: opts.method || 'GET', body: opts.body, accept: opts.accept }).then(function (result) {
        if ((result.ok || (result.status >= 200 && result.status < 300)) && result.jsonOk && result.data && typeof result.data === 'object') return result;
        if (count < Math.max(1, attempts) && opts.retries !== 0 && shouldRetry(result)) {
          return sleep(RETRY_DELAY_MS).then(run);
        }
        if (result.ok && !result.jsonOk) throw makeError('The server returned an invalid response.', 'INVALID_RESPONSE', result.status);
        if (!result.ok) {
          var info = result.data && typeof result.data === 'object' ? result.data : null;
          var error = makeError((info && info.error) || result.error || ('Request failed (HTTP ' + result.status + ').'), (info && info.code) || result.code || 'REQUEST_FAILED', result.status);
          error.data = result.data;
          throw error;
        }
        throw makeError('The server returned an invalid response.', 'INVALID_RESPONSE', result.status || 0);
      });
    }
    return run();
  }

  // Parse a JSON endpoint (for diagnostics) without throwing on HTTP failure.
  function probeJson(url, options) {
    var opts = options || {};
    return fetchRaw(url, { timeoutMs: opts.timeoutMs || 8000, headers: opts.headers, method: opts.method || 'GET', accept: opts.accept }).then(function (result) {
      return {
        ok: Boolean(result.ok && result.jsonOk && result.data && typeof result.data === 'object'),
        httpOk: Boolean(result.ok),
        status: result.status,
        latencyMs: result.latencyMs,
        data: result.data,
        jsonOk: result.jsonOk,
        error: result.error || (result.ok && !result.jsonOk ? 'The server returned invalid JSON.' : ''),
        code: result.code || ''
      };
    });
  }

  // HEAD check of an external URL through the backend web proxy (host allowlist enforced server-side).
  function proxyHead(targetUrl, options) {
    var opts = options || {};
    var proxyUrl = buildUrl(resolveWebProxyBase(), { url: targetUrl, format: 'json' });
    return fetchRaw(proxyUrl, { method: 'HEAD', timeoutMs: opts.timeoutMs || 10000, accept: 'application/json' }).then(function (result) {
      var headerStatus = result.headers ? Number(result.headers.get('x-upstream-status')) : NaN;
      var hasUpstreamStatus = Number.isFinite(headerStatus) && headerStatus > 0;
      var proxyCode = (result.headers && result.headers.get('x-proxy-error-code')) || (result.data && result.data.code) || result.code || '';
      return {
        ok: Boolean(hasUpstreamStatus && headerStatus < 500),
        status: result.status,
        proxyStatus: result.status || 0,
        upstreamStatus: hasUpstreamStatus ? headerStatus : 0,
        hasUpstreamStatus: hasUpstreamStatus,
        latencyMs: result.latencyMs,
        route: proxyUrl,
        requestedUrl: targetUrl,
        requestedRoute: '/api/web (HEAD ' + targetUrl + ')',
        method: 'HEAD',
        mime: (result.headers && result.headers.get('content-type')) || '',
        cache: (result.headers && result.headers.get('x-proxy-cache')) || '',
        proxyTimeMs: (result.headers && result.headers.get('x-proxy-time-ms')) || '',
        data: result.data,
        error: result.error || (result.data && result.data.error) || '',
        code: proxyCode
      };
    });
  }

  function configure(options) {
    var opts = options || {};
    if (!global.ANIX_APP_CONFIG) global.ANIX_APP_CONFIG = {};
    ['apiBase', 'webProxyBase', 'backendOrigin'].forEach(function (key) {
      if (opts[key] !== undefined) global.ANIX_APP_CONFIG[key] = opts[key];
    });
  }

  var backend = {
    REMOTE_BACKEND_ORIGIN: REMOTE_BACKEND_ORIGIN,
    LOCAL_BACKEND_ORIGIN: LOCAL_BACKEND_ORIGIN,
    API_ANIX_PATH: API_ANIX_PATH,
    API_WEB_PATH: API_WEB_PATH,
    resolveBackendOrigin: resolveBackendOrigin,
    resolveApiBase: resolveApiBase,
    resolveWebProxyBase: resolveWebProxyBase,
    resolveWebProxyHealthUrl: resolveWebProxyHealthUrl,
    resolveBackendHealthUrl: resolveBackendHealthUrl,
    configure: configure,
    buildUrl: buildUrl,
    fetchRaw: fetchRaw,
    fetchJson: fetchJson,
    requestJson: requestJson,
    probeJson: probeJson,
    proxyHead: proxyHead,
    inflightCount: function () { return inflight.size; }
  };

  global.AnixBackend = backend;
})(typeof window !== 'undefined' ? window : globalThis);
