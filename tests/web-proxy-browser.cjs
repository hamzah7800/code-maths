'use strict';
// Real-browser smoke test for the Web Proxy 13.5 UI using Playwright.
// - Serves the real site with proxy-server.mjs on a test port.
// - Mocks ONLY /api/web responses (health, page navigations and diagnostics) so the UI can be
//   tested deterministically. Live website tests are run separately and are not mocked.
// Run with: node tests/web-proxy-browser.cjs
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PROXY_TEST_PORT) || 8797;
const BASE = `http://127.0.0.1:${PORT}`;
const PAGE_PATH = '/proxy/';

const MOCK_HEALTH = {
  ok: true,
  service: 'Code Maths Web Proxy',
  version: '13.6',
  enabled: true,
  policy: { mode: 'general', allowlistMode: false, blockAdult: true, blockMalicious: true, blockDangerousDownloads: true, note: 'heuristic' },
  allowlist: { custom: false, hosts: ['archive.org', 'cinesrc.st', 'vidsrc.ir', 'vidsrc2.ru', 'vidsrc.sh'] },
  rateLimit: { limitPerMinute: 600, burst: 180, scope: 'per-client-ip' },
  features: { generalWebsites: true, streamingMedia: true, streamingBinary: true, binaryStreaming: true, inspectionEngine: true, rateLimiting: true, cookieJar: true, loginSessions: true, webSockets: true, websocketRelay: true, webRtcIce: true, webRtcUdpRelay: true, drmEmePassthrough: true, serviceWorkers: false, webRtcProxy: false, redirectValidation: true, redirectLoopDetection: true, crossHostHeaderStripping: true, dnsValidation: true, dnsRecordValidation: true, dnsPinning: true, tlsVerification: true, responseSizeLimits: true, sessionIsolation: true, cookieLimits: true, nativeBrowserMode: true, webAuthn: false },
  limits: { maxHtmlBytes: 8388608, maxTextBytes: 16777216, maxJsonBytes: 16777216, maxBinaryBytes: 20971520, maxPostBytes: 1048576, maxRedirects: 5, maxMediaBytes: 209715200, effectiveBinaryLimitBytes: 19922944, effectiveMediaLimitBytes: 19922944, platformStreamLimitBytes: 19922944, streamLimitScope: 'serverless-19MiB-safety-cap-below-netlify-20MB', cookieLimits: { maxCookies: 120, maxCookiesPerHost: 32, maxCookieValueChars: 4096, maxCookieNameChars: 128, maxCookiePathChars: 512, maxJarValueBytes: 98304, maxCookieAgeMs: 34560000000, maxCookieBytes: 3800 } },
  deployment: { serverless: true, platform: 'netlify-functions', streamedResponseLimitBytes: 19922944, publishedPlatformStreamLimitBytes: 20971520, executionLimitSeconds: 60, note: 'Mock serverless deployment' },
  login: { enabled: true, cookieName: 'cm_proxy_session', cookieAttributes: 'HttpOnly; SameSite=None; Secure; Path=/', encrypted: true, isolatedByHost: true, ttlSeconds: 604800, maxCookieBytes: 3800, limits: { maxCookies: 120, maxCookiesPerHost: 32, maxCookieValues: 4096, maxCookieValueChars: 4096, maxCookieBytes: 3800 }, reason: '' },
  realtime: { gatewayConfigured: true, endpoint: 'wss://proxy.test/api/web/ws', note: 'Mock WebSocket relay' },
  ice: { stunConfigured: true, turnConfigured: true, udpRelay: true, ttlSeconds: 21600, serverCount: 2, error: '', note: 'Mock STUN/TURN' },
  drm: { emePassthrough: true, decryptionOrBypass: false, note: 'EME passthrough only' },
  serviceWorkers: { sandboxedSupported: false, siteOrigins: { enabled: false, note: 'Not configured in this test' }, note: 'Sandboxed iframe is unsupported; site-origin gateway not configured' },
  transports: {
    http: { id: 'http', label: 'Validated HTTP/HTTPS proxy transport', available: true, operational: true, selected: true, serverlessCompatible: true, implementation: 'mock http', note: 'Mock HTTP transport' },
    wisp: { id: 'wisp', label: 'Wisp v2 persistent WebSocket transport', available: false, operational: false, configured: false, state: 'unsupported by deployment', note: 'Netlify Functions cannot accept persistent WebSocket upgrades; mock has no Wisp backend.' },
    epoxy: { id: 'epoxy', label: 'Epoxy WASM TLS transport', available: false, operational: false, configured: false, state: 'unavailable', requires: 'wisp-v2', licence: 'AGPL-3.0-only', note: 'Mock: requires a configured Wisp endpoint; not bundled.' },
    libcurl: { id: 'libcurl', label: 'Libcurl.js WASM transport', available: false, operational: false, configured: false, state: 'unavailable', requires: 'wisp-v2', licence: 'AGPL-3.0-only', note: 'Mock: requires a configured Wisp endpoint; not bundled.' }
  },
  rewriteEngine: {
    production: { id: 'stable-js', version: '13.3', label: 'Stable server-side token-aware JavaScript rewriter', operational: true },
    experimental: { id: 'hz-wasm-root-url-kernel', version: '1.0.0', label: 'Lazy-loaded Rust/WASM URL-absolutization kernel (experimental, diagnostics only)', operational: false, loadedByDefault: false, jsFallback: true },
    scramjet: { id: 'scramjet', versionEvaluated: '2.1.0', adopted: false, operational: false, licence: 'AGPL-3.0-only', note: 'Mock: evaluated, not adopted.' }
  },
  transportResearch: []
};

const MOCK_STATE = {
  cacheSeen: new Set(),
  inspectSeen: new Set(),
  failOnce: new Set(),
  customPages: {}
};

function baseHeaders(target, extra) {
  return Object.assign({
    'Access-Control-Allow-Origin': '*',
    'Content-Type': 'text/html; charset=utf-8',
    'X-Code-Maths-Proxy': '1',
    'X-Upstream-Status': '200',
    'X-Proxy-Cache': 'MISS',
    'X-Proxy-Redirects': '0',
    'X-Proxy-Time-Ms': '12',
    'X-Proxy-Resolved-Ip': '93.184.216.34',
    'X-Proxy-Response-Size': '120',
    'X-Proxy-Final-Url': target,
    'X-Proxy-Policy': 'general;adult-filter=on;malicious-filter=on',
    'Access-Control-Expose-Headers': 'Content-Type, Content-Length, Content-Range, Accept-Ranges, X-Upstream-Status, X-Proxy-Error-Code, X-Proxy-Cache, X-Proxy-Redirects, X-Proxy-Time-Ms, X-Proxy-Resolved-Ip, X-Proxy-Response-Size, X-Proxy-Policy, X-Proxy-Final-Url, X-Proxy-Rewrite, X-Inspect-Cache'
  }, extra || {});
}

function handleWebRoute(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.searchParams.get('health') === '1') {
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': '*' }, body: JSON.stringify(MOCK_HEALTH) });
  }
  if (url.searchParams.get('__proxy_shim') === '1') {
    return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', headers: { 'Access-Control-Allow-Origin': '*', 'X-Proxy-Cache': 'BYPASS' }, body: "(function(){window.__cmProxyShim=true;XMLHttpRequest;SharedWorker;NativeWebSocket;NativeRTCPeerConnection;unwrapCurrentProxyUrl;rewriteSrcsetValue;rewriteCssValueText;var u='?__proxy_cookie=1';window.addEventListener('error',function(){parent.postMessage({source:'cm-proxy',type:'cm-proxy-error',message:'mock'},'*');});window.parent.postMessage({source:'cm-proxy',type:'cm-proxy-rendered',url:location.href,title:'Mock shim',readyState:'complete',bodyTextLength:12,elementCount:3,scripts:1,images:0},'*');})();" });
  }
  if (url.searchParams.get('suggest') === '1') {
    const q = url.searchParams.get('q') || '';
    const fixture = q.toLowerCase().includes('matrix') ? ['matrix movie', 'matrix cast'] : [q + ' tutorial', q + ' guide'];
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*', 'X-Proxy-Cache': 'MISS' }, body: JSON.stringify({ ok: true, query: q, suggestions: fixture, source: 'DuckDuckGo autocomplete' }) });
  }
  const target = url.searchParams.get('url') || '';
  const method = request.method();
  let parsed;
  try { parsed = new URL(target); } catch (error) { return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ ok: false, code: 'INVALID_URL' }) }); }
  const host = parsed.hostname;
  const pathname = parsed.pathname;
  if (parsed.username || parsed.password) {
    return route.fulfill({ status: 400, contentType: 'application/json', headers: baseHeaders(target, { 'X-Proxy-Error-Code': 'CREDENTIALS_IN_URL', 'X-Upstream-Status': '0' }), body: JSON.stringify({ ok: false, code: 'CREDENTIALS_IN_URL', error: 'URLs with usernames or passwords are not allowed.' }) });
  }
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    return route.fulfill({ status: 400, contentType: 'application/json', headers: baseHeaders(target, { 'X-Proxy-Error-Code': 'BAD_PORT', 'X-Upstream-Status': '0' }), body: JSON.stringify({ ok: false, code: 'BAD_PORT', error: 'Only standard web ports are allowed.' }) });
  }
  if (host === '169.254.169.254') {
    return route.fulfill({ status: 403, contentType: 'text/html; charset=utf-8', headers: baseHeaders(target, { 'X-Proxy-Error-Code': 'PRIVATE_IP', 'X-Upstream-Status': '0' }), body: '<!doctype html><html><body>Blocked address</body></html>' });
  }

  if (MOCK_STATE.failOnce.has(target)) {
    MOCK_STATE.failOnce.delete(target);
    return route.fulfill({ status: 502, contentType: 'application/json', headers: baseHeaders(target, { 'X-Proxy-Error-Code': 'TEST_TEMPORARY_FAILURE', 'X-Upstream-Status': '0' }), body: JSON.stringify({ ok: false, code: 'TEST_TEMPORARY_FAILURE', error: 'Temporary mock failure for retest testing.' }) });
  }

  if (url.searchParams.get('inspect') === '1') {
    if (host === 'pornhub.com' || host === '127.0.0.1') {
      return route.fulfill({ status: 403, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*', 'X-Proxy-Error-Code': 'CONTENT_BLOCKED_ADULT' }, body: JSON.stringify({ ok: false, code: 'CONTENT_BLOCKED_ADULT', error: 'Blocked by content policy.' }) });
    }
    let compatibility = { primary: 'standard-html', categories: ['standard-html'], status: 'supported', limitations: [], signals: { requiresJavaScript: true } };
    if (pathname.indexOf('webrtc-app') !== -1) {
      compatibility = { primary: 'webrtc', categories: ['webrtc', 'javascript-application'], status: 'limited', limitations: ['WebRTC media and UDP run in the browser, not through the HTTP proxy. The proxy injects STUN/TURN ICE servers when configured, so direct or TURN-relayed calls can work in a supporting browser; cloud gaming and restrictive networks may still need Open original.'], signals: { webrtc: true } };
    } else if (pathname.indexOf('websocket-app') !== -1) {
      compatibility = { primary: 'websocket', categories: ['websocket', 'javascript-application'], status: 'limited', limitations: ['WebSockets are relayed only when a long-running gateway (proxy-server.mjs, warp-gateway.mjs or WEB_PROXY_WS_GATEWAY_URL) is reachable; Netlify Functions alone cannot accept upgrades. Without the gateway real-time features fail.'], signals: { websocket: true } };
    }
    const hit = MOCK_STATE.inspectSeen.has(target);
    MOCK_STATE.inspectSeen.add(target);
          const upstreamStatus = pathname === '/status/404' ? 404 : 200;
      const payload = {
      ok: true, kind: 'html', requestedUrl: target, finalUrl: target, status: upstreamStatus,
      mime: 'text/html; charset=utf-8', sizeBytes: 1234, cached: false,
      dns: { host, addresses: [{ address: host === 'fonts.gstatic.com' ? '142.250.187.131' : '93.184.216.34', family: 4 }] },
      redirects: [], timing: { totalMs: 6, validateMs: 0, upstreamMs: 5 },
      metadata: { title: 'Mock inspected page', description: 'Mock inspection fixture', language: 'en', canonical: target, openGraph: {}, twitter: {} },
      resources: { links: [{ url: target.replace(/\/$/, '') + '/about', text: 'About', rel: '', internal: true }], images: [], scripts: [], stylesheets: [], media: [], iframes: [], forms: [], jsonEndpoints: [] },
      pagination: { next: null, prev: null, pages: [], detected: false },
      analysis: { scriptCount: 1, externalScriptCount: 1, inlineScriptCount: 0, moduleScripts: 0, stylesheetCount: 1, inlineStyleBlocks: 0, imageCount: 0, linkCount: 1, formCount: 0, jsonEndpointCount: 0, hasCanvas: false, hasWebGL: false, hasWebSocket: compatibility.primary === 'websocket', hasWebRTC: compatibility.primary === 'webrtc', hasServiceWorker: false, hasImportMap: false, hasManifest: false, hasNoscript: false, hasDynamicRoot: false, hasPasswordField: false, hasMedia: false, fetchCalls: 0, xhrCalls: 0, requiresJavaScript: true },
      compatibility
    };
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'X-Inspect-Cache', 'X-Inspect-Cache': hit ? 'HIT' : 'MISS' }, body: JSON.stringify(payload) });
  }

  if (host === 'pornhub.com') {
    return route.fulfill({ status: 403, contentType: 'text/html; charset=utf-8', headers: baseHeaders(target, { 'X-Proxy-Error-Code': 'CONTENT_BLOCKED_ADULT' }), body: '<!doctype html><html><body>Blocked by content policy</body></html>' });
  }
  if (host === '127.0.0.1') {
    return route.fulfill({ status: 403, contentType: 'text/html; charset=utf-8', headers: baseHeaders(target, { 'X-Proxy-Error-Code': 'PRIVATE_IP' }), body: '<!doctype html><html><body>Blocked address</body></html>' });
  }
  if (host === 'example.com' && pathname === '/missing') {
    return route.fulfill({ status: 404, contentType: 'text/html; charset=utf-8', headers: baseHeaders(target, { 'X-Upstream-Status': '404' }), body: '<!doctype html><html><body>Upstream 404</body></html>' });
  }
  if (host === 'example.com' && pathname === '/slow-timeout') {
    return route.abort('timedout');
  }
  // Diagnostics targets: realistic status/content-type/headers.
  const headerMap = {
    'en.wikipedia.org:/wiki/Web_browser': { type: 'text/html; charset=utf-8' },
    'cdn.jsdelivr.net:/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css': { type: 'text/css; charset=utf-8' },
    'cdn.jsdelivr.net:/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js': { type: 'application/javascript; charset=utf-8' },
    'en.wikipedia.org:/static/images/icons/wikipedia.png': { type: 'image/png' },
    'fonts.gstatic.com:/s/roboto/v30/KFOmCnqEu92Fr1Mu4mxK.woff2': { type: 'font/woff2' },
    'httpbin.org:/json': { type: 'application/json; charset=utf-8' },
    'www.w3.org:/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf': { type: 'application/pdf' },
    'httpbin.org:/redirect/2': { type: 'application/json; charset=utf-8', redirects: '2', final: 'https://httpbin.org/get' },
    'httpbin.org:/cookies/set?cm_proxy_test=1': { type: 'application/json; charset=utf-8' },
    'example.com:/': { type: 'text/html; charset=utf-8', rewrite: 'html;rewrites=2' },
    'cdn.jsdelivr.net:/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css?cm-cache-probe=1': { type: 'text/css; charset=utf-8' }
  };
  const key = host + ':' + pathname + parsed.search;
  const diag = headerMap[key];
  if (diag) {
    const isRange = Boolean(request.headers()['range']);
    const status = key.includes('dummy.pdf') && isRange ? 206 : 200;
    let cacheState = 'MISS';
    if (key.includes('cm-cache-probe=1') && method !== 'HEAD') {
      cacheState = MOCK_STATE.cacheSeen.has(key) ? 'HIT' : 'MISS';
      MOCK_STATE.cacheSeen.add(key);
    }
    const headers = baseHeaders(target, {
      'Content-Type': diag.type,
      'X-Proxy-Redirects': diag.redirects || '0',
      'X-Proxy-Final-Url': diag.final || target,
      'X-Proxy-Resolved-Ip': host === 'fonts.gstatic.com' ? '142.250.187.131' : '93.184.216.34',
      'X-Proxy-Cache': cacheState,
      'X-Proxy-Response-Size': '2048',
      ...(diag.rewrite ? { 'X-Proxy-Rewrite': diag.rewrite } : {}),
      ...(status === 206 ? { 'Content-Range': 'bytes 0-99/4721', 'Accept-Ranges': 'bytes' } : {})
    });
    const isHtmlBody = /text\/html/.test(diag.type);
    const htmlBody = '<!doctype html><html><head><title>Mock page</title></head><body><h1>Mock content</h1><script>parent.postMessage({source:\'cm-proxy\',type:\'cm-proxy-rendered\',url:location.href,title:\'Mock page\',readyState:\'complete\',bodyTextLength:12,elementCount:4,scripts:1,images:0},\'*\');</script></body></html>';
    const body = method === 'HEAD' ? '' : (isHtmlBody ? htmlBody : 'x'.repeat(status === 206 ? 100 : 512));
    return route.fulfill({ status, contentType: diag.type, headers, body });
  }
  if (MOCK_STATE.customPages[target]) {
    const custom = MOCK_STATE.customPages[target];
    return route.fulfill({ status: 200, contentType: custom.contentType || 'text/html; charset=utf-8', headers: baseHeaders(target, { 'Cache-Control': 'no-store' }), body: custom.body || '' });
  }
  return route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    headers: baseHeaders(target, { 'Cache-Control': 'no-store', 'X-Proxy-Rewrite': 'html;rewrites=1' }),
    body: '<!doctype html><html><head><meta charset="utf-8"><title>Mock proxied page</title></head><body><h1>Mock page for ' + host + '</h1><script>parent.postMessage({source:\'cm-proxy\',type:\'cm-proxy-rendered\',url:location.href,title:\'Mock proxied page\',readyState:\'complete\',bodyTextLength:20,elementCount:4,scripts:1,images:0},\'*\');</script></body></html>'
  });
}

const WARP_ORIGIN = 'https://warp.test';
const WARP_GATEWAY_TOKEN = 'browser-test-gateway-token-98765';

function createWarpMock() {
  const state = {
    mode: 'confirmed', // confirmed | unavailable | warp-off | error
    expectedToken: WARP_GATEWAY_TOKEN,
    healthChecks: 0,
    statusChecks: 0,
    sessionRequests: 0,
    controlRequests: 0,
    controlActions: [],
    controlHeaders: [],
    controlDelayMs: 0,
    controlFail: false,
    controlNotConfirmed: false,
    offline: false,
    proxyRequests: [],
    sessionPath: '/api/web/s/mock-session-token'
  };
  function cors(origin) {
    return {
      'Access-Control-Allow-Origin': origin || '*',
      'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Warp-Gateway-Token, X-Warp-Control, X-Requested-With',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Max-Age': '600',
      'Access-Control-Expose-Headers': 'Content-Type, X-Upstream-Status, X-Proxy-Error-Code, X-Proxy-Cache, X-Proxy-Redirects, X-Proxy-Final-Url',
      'Cache-Control': 'no-store'
    };
  }
  function controlBlock(connected) {
    return {
      supported: true,
      configured: true,
      authRequired: Boolean(state.expectedToken),
      connected,
      busy: false,
      inFlight: null,
      lastOperation: null,
      actions: ['connect', 'disconnect'],
      csrfHeader: 'X-Warp-Control',
      statusEndpoint: '/api/warp/status'
    };
  }
  function warpBlock(mode) {
    const confirmed = mode === 'confirmed';
    const available = mode !== 'unavailable';
    const warpOff = mode === 'warp-off';
    const warp = {
      configured: true,
      available,
      connected: confirmed,
      confirmed,
      warpState: confirmed ? 'on' : (warpOff ? 'off' : ''),
      colo: confirmed ? 'SJC' : '',
      egressIp: confirmed ? '203.0.113.9' : '',
      latencyMs: confirmed ? 52 : (available ? 35 : 8),
      lastCheckedAt: new Date().toISOString(),
      error: mode === 'unavailable'
        ? 'WARP local proxy is not reachable at 127.0.0.1:40000.'
        : (warpOff ? 'Cloudflare reports warp=off through the local proxy. WARP is not confirmed as connected.' : ''),
      checks: {
        proxy: { ok: available, latencyMs: available ? 2 : 8, error: available ? '' : 'WARP local proxy is not reachable at 127.0.0.1:40000.' },
        trace: { ok: confirmed || warpOff, latencyMs: confirmed || warpOff ? 50 : null, error: mode === 'unavailable' ? 'WARP local proxy is not reachable.' : '' },
        routing: { ok: confirmed, egressIp: confirmed ? '203.0.113.9' : '', warpState: confirmed ? 'on' : (warpOff ? 'off' : ''), error: confirmed ? '' : (mode === 'unavailable' ? 'Routing check did not run.' : 'WARP is not confirmed as connected.') }
      }
    };
    return warp;
  }
  async function handle(route) {
    const req = route.request();
    const url = new URL(req.url());
    const origin = req.headers()['origin'] || '*';
    if (state.offline) return route.abort('failed');
    if (url.pathname.startsWith('/api/web')) {
      if (url.pathname.startsWith('/api/web/s/')) {
        state.proxyRequests.push({ url: req.url(), method: req.method(), headers: req.headers() });
      }
      return handleWebRoute(route);
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(origin) });
    if (url.pathname === '/api/warp/health' || url.pathname === '/api/warp/status') {
      state.healthChecks += 1;
      if (url.pathname === '/api/warp/status') state.statusChecks += 1;
      if (state.expectedToken && req.headers()['x-warp-gateway-token'] !== state.expectedToken) {
        return route.fulfill({ status: 401, contentType: 'application/json', headers: cors(origin), body: JSON.stringify({ ok: false, code: 'WARP_GATEWAY_UNAUTHORIZED', error: 'Gateway access token is required.' }) });
      }
      if (state.mode === 'error') {
        return route.fulfill({ status: 500, contentType: 'application/json', headers: cors(origin), body: JSON.stringify({ ok: false, code: 'GATEWAY_ERROR', error: 'WARP gateway error.' }) });
      }
      const confirmed = state.mode === 'confirmed';
      const available = state.mode !== 'unavailable';
      const warp = warpBlock(state.mode);
      const payload = {
        ok: true,
        service: 'Code Maths WARP Gateway',
        version: '2.0',
        gateway: { ok: true, uptimeMs: 12345, authRequired: Boolean(state.expectedToken), allowedOriginsConfigured: true, proxyProtocol: 'http', warpControlEnabled: true, warpControlReady: true },
        warp,
        auth: { required: Boolean(state.expectedToken), header: 'X-Warp-Gateway-Token', sessionPath: '/api/warp/session' },
        proxyPath: state.expectedToken ? null : '/api/web',
        features: { httpProxy: true, httpsProxy: true, webSockets: true, webSocketTls: true, webRtc: true, webRtcIce: true, udp: true, webRtcUdpRelay: true, turnConfigured: true, warpControl: true, privateTargets: false, dnsPinning: true, warpConfirmed: confirmed },
        websocket: { path: '/api/web/s/<session-token>/ws', protocols: ['ws:', 'wss:'] },
        ice: { stunConfigured: true, turnConfigured: true, udpRelay: true, endpoint: '/api/rtc/ice' },
        serviceWorkers: { sandboxedSupported: false, siteOrigins: { enabled: false } },
        control: controlBlock(confirmed)
      };
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors(origin), body: JSON.stringify(payload) });
    }
    if (url.pathname === '/api/warp/connect' || url.pathname === '/api/warp/disconnect') {
      if (req.method() !== 'POST') return route.fulfill({ status: 405, contentType: 'application/json', headers: cors(origin), body: JSON.stringify({ ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' }) });
      if (state.expectedToken && req.headers()['x-warp-gateway-token'] !== state.expectedToken) {
        return route.fulfill({ status: 401, contentType: 'application/json', headers: cors(origin), body: JSON.stringify({ ok: false, code: 'WARP_GATEWAY_UNAUTHORIZED', error: 'Gateway access token is required.' }) });
      }
      if (req.headers()['x-warp-control'] !== '1' || !/application\/json/i.test(req.headers()['content-type'] || '')) {
        return route.fulfill({ status: 403, contentType: 'application/json', headers: cors(origin), body: JSON.stringify({ ok: false, code: 'WARP_CONTROL_FORBIDDEN', error: 'WARP control requests require X-Warp-Control: 1 and Content-Type: application/json.' }) });
      }
      const action = url.pathname.endsWith('disconnect') ? 'disconnect' : 'connect';
      state.controlRequests += 1;
      state.controlActions.push(action);
      state.controlHeaders.push({ ...req.headers() });
      if (state.controlDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, state.controlDelayMs));
      if (state.controlFail) {
        return route.fulfill({ status: 502, contentType: 'application/json', headers: cors(origin), body: JSON.stringify({ ok: false, code: action === 'connect' ? 'WARP_CONNECT_FAILED' : 'WARP_DISCONNECT_FAILED', error: 'warp-cli ' + action + ' failed: permission denied.' }) });
      }
      if (state.controlNotConfirmed && action === 'connect') {
        return route.fulfill({ status: 502, contentType: 'application/json', headers: cors(origin), body: JSON.stringify({ ok: false, code: 'WARP_CONNECT_NOT_CONFIRMED', error: 'warp-cli connect exited successfully, but Cloudflare trace and external IP/routing checks did not confirm WARP as connected.', warp: warpBlock('warp-off') }) });
      }
      state.mode = action === 'connect' ? 'confirmed' : 'warp-off';
      const connected = action === 'connect';
      const payload = {
        ok: true,
        gateway: { ok: true, uptimeMs: 12345, authRequired: Boolean(state.expectedToken), allowedOriginsConfigured: true, proxyProtocol: 'http', warpControlEnabled: true, warpControlReady: true },
        warp: warpBlock(state.mode),
        auth: { required: Boolean(state.expectedToken), header: 'X-Warp-Gateway-Token', sessionPath: '/api/warp/session' },
        features: { webSockets: true, webRtc: true, udp: true, warpControl: true, warpConfirmed: connected },
        serviceWorkers: { sandboxedSupported: false, siteOrigins: { enabled: false } },
        control: controlBlock(connected),
        controlResult: { action, commandOk: true, exitCode: 0, connected, alreadyConnected: false, normalConnectivity: action === 'disconnect' ? { ok: true, status: 200, latencyMs: 12, error: '' } : null }
      };
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors(origin), body: JSON.stringify(payload) });
    }
    if (url.pathname === '/api/warp/logout') {
      if (req.method() !== 'POST') return route.fulfill({ status: 405, contentType: 'application/json', headers: cors(origin), body: JSON.stringify({ ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' }) });
      state.logoutRequests = (state.logoutRequests || 0) + 1;
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { ...cors(origin), 'Set-Cookie': 'cm_proxy_session=; Path=/; HttpOnly; SameSite=None; Secure; Max-Age=0' }, body: JSON.stringify({ ok: true, cleared: true }) });
    }
    if (url.pathname === '/api/warp/session') {
      if (req.method() !== 'POST') {
        return route.fulfill({ status: 405, contentType: 'application/json', headers: cors(origin), body: JSON.stringify({ ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' }) });
      }
      state.sessionRequests += 1;
      if (state.expectedToken && req.headers()['x-warp-gateway-token'] !== state.expectedToken) {
        return route.fulfill({ status: 401, contentType: 'application/json', headers: cors(origin), body: JSON.stringify({ ok: false, code: 'WARP_GATEWAY_UNAUTHORIZED', error: 'Gateway access token is required.' }) });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: cors(origin),
        body: JSON.stringify({
          ok: true,
          tokenRequired: Boolean(state.expectedToken),
          proxyPath: state.expectedToken ? state.sessionPath : '/api/web',
          expiresAt: Date.now() + 3600000
        })
      });
    }
    return route.fulfill({ status: 404, contentType: 'application/json', headers: cors(origin), body: JSON.stringify({ ok: false, code: 'NOT_FOUND' }) });
  }
  return { state, handle };
}

async function waitForServer() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(BASE + PAGE_PATH);
      if (response.ok) return;
    } catch (error) {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Local test server did not start on ' + BASE);
}

async function newPage(browser, options = {}) {
  if (!options.keepMockState) {
    MOCK_STATE.cacheSeen.clear();
    MOCK_STATE.inspectSeen.clear();
    MOCK_STATE.failOnce.clear();
    MOCK_STATE.customPages = {};
  }
  const context = await browser.newContext({
    viewport: options.viewport || { width: 1440, height: 900 },
    hasTouch: Boolean(options.hasTouch),
    userAgent: options.userAgent
  });
  if (options.clipboard) await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await context.route('**/api/web**', handleWebRoute);
  if (options.warpMock) await context.route(WARP_ORIGIN + '/**', (route) => options.warpMock.handle(route));
  const page = await context.newPage();
  const pageErrors = [];
  if (options.onRequest) page.on('request', options.onRequest);
  page.on('pageerror', (error) => pageErrors.push(String((error && error.message) || error)));
  await page.goto(BASE + PAGE_PATH, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('statusText').textContent === 'Proxy online', null, { timeout: 8000 });
  return { context, page, pageErrors };
}

async function loadByOmnibox(page, value) {
  await page.fill('#addressInput', value);
  await page.press('#addressInput', 'Enter');
}

async function openMenuItem(page, id) {
  await page.click('#menuBtn');
  await page.waitForSelector('#moreMenu:not([hidden])');
  await page.click('#' + id);
  await page.waitForFunction(() => document.getElementById('moreMenu').hidden === true);
}

async function openDiagnostics(page) {
  await openMenuItem(page, 'diagnosticsBtn');
  await page.waitForSelector('#diagnosticsPanel:not(.hidden)');
}

async function openSettings(page) {
  if (await page.locator('#settingsBack').evaluate((el) => el.classList.contains('show'))) return;
  await openMenuItem(page, 'settingsBtn');
  await page.waitForSelector('#settingsBack.show');
}

async function openWarpSettings(page) {
  await openSettings(page);
  if (!(await page.locator('#warpSection').evaluate((el) => el.classList.contains('open')))) {
    await page.click('#warpSectionToggle');
  }
  await page.waitForFunction(() => document.getElementById('warpSection').classList.contains('open'));
  if (!(await page.locator('#warpAdvanced').evaluate((el) => el.open))) {
    await page.click('#warpAdvanced summary');
  }
  await page.waitForFunction(() => document.getElementById('warpAdvanced').open);
}

async function scenarioControls(browser) {
  const { context, page, pageErrors } = await newPage(browser, { clipboard: true });

  assert.equal(await page.title(), 'Web Proxy — Code Maths Arcade');
  for (const id of ['backBtn', 'forwardBtn', 'reloadBtn', 'duplicateBtn', 'newBtn', 'openOriginalBtn', 'menuBtn', 'moreMenu', 'addressInput', 'goBtn', 'copyUrlBtn', 'fullscreenBtn', 'newTabBtn', 'cloakBtn', 'bookmarkBtn', 'diagnosticsBtn', 'clearSessionBtn', 'settingsBtn', 'securePill', 'progressBar', 'frame', 'pageTabs', 'pageTabList', 'restorePageTabBtn', 'warpPrimaryBtn', 'runGroupBtn', 'compatLabBtn', 'compareDiagBtn', 'diagCompareBox', 'compatLabBox', 'homeRecent']) {
    assert.equal(await page.locator('#' + id).count(), 1, 'control #' + id + ' exists');
  }
  const primaryControls = await page.locator('.topbar .primary-controls button').evaluateAll((btns) => btns.map((b) => b.id));
  assert.deepEqual(primaryControls, ['backBtn', 'forwardBtn', 'reloadBtn', 'duplicateBtn', 'newBtn', 'openOriginalBtn'], 'main toolbar has exactly the six required primary controls');
  assert.equal(await page.locator('#homeBtn').count(), 0, 'removed home shortcut is not in the toolbar');
  assert.equal(await page.locator('#quickRow').count(), 0, 'quick links strip is removed');
  assert.equal(await page.getAttribute('#menuBtn', 'aria-expanded'), 'false');
  await page.click('#menuBtn');
  await page.waitForSelector('#moreMenu:not([hidden])');
  assert.equal(await page.getAttribute('#menuBtn', 'aria-expanded'), 'true');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('moreMenu').hidden === true);
  assert.equal(await page.getAttribute('#menuBtn', 'aria-expanded'), 'false');
  const sandbox = await page.locator('#frame').getAttribute('sandbox');
  assert.ok(sandbox.includes('allow-scripts') && sandbox.includes('allow-forms') && sandbox.includes('allow-popups'), 'iframe keeps the sandbox permissions');
  assert.ok(!sandbox.includes('allow-same-origin'), 'iframe never grants allow-same-origin');
  assert.match(await page.locator('#homeNote').textContent(), /General public websites are allowed/);

  // Load a page through the omnibox.
  await loadByOmnibox(page, 'https://example.com/page');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  await page.waitForFunction(() => document.getElementById('loader').classList.contains('hidden'));
  assert.ok((await page.locator('#frame').getAttribute('src')).includes('url=' + encodeURIComponent('https://example.com/page')));
  assert.equal(await page.inputValue('#addressInput'), 'https://example.com/page');
  assert.ok(await page.locator('#securePill').evaluate((el) => el.classList.contains('secure')), 'HTTPS shows a secure indicator');
  assert.equal(await page.locator('#secureText').textContent(), 'HTTPS');
  assert.equal(await page.locator('#backBtn').isDisabled(), true, 'back is disabled with one history entry');
  assert.equal(await page.locator('#progressBar').evaluate((el) => el.classList.contains('hidden')), true, 'progress indicator hides after load');
  await page.waitForFunction(() => !document.getElementById('diagnosticsBody').textContent.includes('No requests recorded yet.'), null, { timeout: 8000 });
  // Probe navigation row is recorded for diagnostics.
  const diagRowsAfterNav = await page.locator('#diagnosticsBody tr').count();
  assert.ok(diagRowsAfterNav >= 1, 'navigation probe records a diagnostics row');

  // HTTP indicator and second history entry.
  await loadByOmnibox(page, 'http://example.com/plain');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  assert.ok(await page.locator('#securePill').evaluate((el) => el.classList.contains('insecure')), 'HTTP shows a warning indicator');
  assert.equal(await page.locator('#secureText').textContent(), 'HTTP');
  assert.equal(await page.locator('#backBtn').isDisabled(), false, 'back is enabled with two entries');

  // Back and forward navigation.
  await page.click('#backBtn');
  await page.waitForFunction(() => document.getElementById('addressInput').value === 'https://example.com/page');
  assert.equal(await page.locator('#forwardBtn').isDisabled(), false, 'forward enabled after going back');
  await page.click('#forwardBtn');
  await page.waitForFunction(() => document.getElementById('addressInput').value === 'http://example.com/plain');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show') && document.getElementById('loader').classList.contains('hidden'));

  // Refresh reloads the current destination once and settles the loading indicator.
  const refreshRequests = [];
  const onRefreshRequest = (req) => { if (req.method() === 'GET' && req.url().includes('/api/web?url=' + encodeURIComponent('http://example.com/plain'))) refreshRequests.push(req.url()); };
  page.on('request', onRefreshRequest);
  await page.click('#reloadBtn');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show') && document.getElementById('loader').classList.contains('hidden'));
  await page.waitForTimeout(150);
  page.off('request', onRefreshRequest);
  assert.equal(refreshRequests.length, 1, 'Refresh requests the current destination once');
  assert.equal(await page.locator('#loadSpinner').isVisible(), false, 'loading indicator settles after Refresh');

  // Copy URL from the More menu.
  await openMenuItem(page, 'copyUrlBtn');
  await page.waitForFunction(() => document.getElementById('toast').textContent === 'URL copied');
  const clipboard = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
  if (clipboard) assert.equal(clipboard, 'http://example.com/plain');

  // Open original website opens the upstream URL directly.
  const popupPromise = context.waitForEvent('page');
  await page.click('#openOriginalBtn');
  const originalPage = await popupPromise;
  await originalPage.waitForLoadState('domcontentloaded').catch(() => {});
  assert.ok(originalPage.url().startsWith('http://example.com/plain'), 'Open original opens the upstream URL, got ' + originalPage.url());
  assert.match(await page.locator('#toast').textContent(), /Opened the original website/i);
  await originalPage.close();
  await page.evaluate(() => { window.__realOpen = window.open; window.open = () => null; });
  await page.click('#openOriginalBtn');
  await page.waitForFunction(() => /blocked the new tab/i.test(document.getElementById('toast').textContent));
  await page.evaluate(() => { window.open = window.__realOpen; });

  // Open in browser tab (More menu) opens the proxied URL in a new browser tab.
  const proxiedPopupPromise = context.waitForEvent('page');
  await openMenuItem(page, 'newTabBtn');
  const proxiedPopup = await proxiedPopupPromise;
  await proxiedPopup.waitForLoadState('domcontentloaded').catch(() => {});
  assert.ok(proxiedPopup.url().includes('/api/web?url=' + encodeURIComponent('http://example.com/plain')), 'new tab opens the proxied URL');
  await proxiedPopup.close();

  // Cloaked tab (More menu) uses about:blank with a nested iframe only after a user action.
  const cloakPopupPromise = context.waitForEvent('page');
  await openMenuItem(page, 'cloakBtn');
  const cloakPopup = await cloakPopupPromise;
  await cloakPopup.waitForLoadState('domcontentloaded').catch(() => {});
  assert.equal(cloakPopup.url(), 'about:blank');
  const cloakFrameSrc = await cloakPopup.locator('iframe').getAttribute('src');
  assert.ok(cloakFrameSrc.includes('/api/web?url=' + encodeURIComponent('http://example.com/plain')));
  await cloakPopup.close();

  // Blocked destination shows a clear error card with the backend code.
  await loadByOmnibox(page, 'https://pornhub.com/');
  await page.waitForSelector('#proxyErrorCard');
  assert.match(await page.locator('#proxyErrorCard h2').textContent(), /Blocked by policy/);
  assert.match(await page.locator('#proxyErrorCard code').textContent(), /CONTENT_BLOCKED_ADULT/);
  assert.match(await page.locator('#proxyErrorCard p').textContent(), /adult-content filter/i);
  assert.equal(await page.locator('#frame').evaluate((el) => el.classList.contains('show')), false, 'iframe is hidden behind the error screen');

  // Private target is blocked (local check plus proxy error code).
  await loadByOmnibox(page, 'http://127.0.0.1/');
  await page.waitForSelector('#proxyErrorCard');
  assert.match(await page.locator('#proxyErrorCard code').textContent(), /PRIVATE_IP/);
  assert.ok(await page.locator('#securePill').evaluate((el) => el.classList.contains('blocked')), 'private address is marked as blocked locally');

  // Retry and Start page actions on the error card.
  await page.click('#proxyHomeBtn');
  await page.waitForFunction(() => !document.getElementById('proxyErrorCard') && !document.getElementById('stage').classList.contains('hidden'));
  assert.equal(await page.inputValue('#addressInput'), '');

  // Upstream 404 is shown as an upstream restriction, not a proxy failure.
  await loadByOmnibox(page, 'https://example.com/missing');
  await page.waitForFunction(() => document.getElementById('secureText').textContent === 'HTTP 404');
  assert.equal(await page.locator('#proxyErrorCard').count(), 0, 'upstream 404 does not show the proxy error card');

  // Settings dialog.
  await openSettings(page);
  assert.equal(await page.locator('#backendInput').count(), 1);
  assert.equal(await page.locator('#engineSelect option').count(), 3);
  await page.click('#closeSettingsBtn');
  await page.waitForFunction(() => !document.getElementById('settingsBack').classList.contains('show'));

  // Clear browsing session resets history, frame and session storage.
  await openMenuItem(page, 'clearSessionBtn');
  await page.waitForFunction(() => !document.getElementById('stage').classList.contains('hidden') && document.getElementById('addressInput').value === '');
  assert.equal(await page.locator('#backBtn').isDisabled(), true);
  assert.equal(await page.locator('#forwardBtn').isDisabled(), true);
  assert.equal(await page.locator('#frame').evaluate((el) => el.classList.contains('show')), false);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('cm.proxy.session.v1')), null);
  assert.equal(await page.locator('#toast').textContent(), 'Browsing session cleared');

  assert.deepEqual(pageErrors, [], 'no uncaught page errors in controls scenario');
  await context.close();
}

async function scenarioDiagnostics(browser) {
  const { context, page, pageErrors } = await newPage(browser, { clipboard: true });
  await openDiagnostics(page);
  assert.equal(await page.locator('#frame').evaluate((el) => el.classList.contains('show')), false);
  await page.click('#runDiagBtn');
  await page.waitForFunction(() => document.getElementById('diagStatus').textContent.startsWith('Completed '), null, { timeout: 15000 });
  const status = await page.locator('#diagStatus').textContent();
  assert.match(status, /Completed 64 checks/);
  assert.match(status, /live HTTP requests through the selected proxy route/);
  assert.match(status, /browser capability checks/);
  assert.match(status, /WARP gateway health check/);
  const rows = await page.locator('#diagnosticsBody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
  assert.ok(rows.length >= 63, 'diagnostics table has a row per check');
  const headerRow = await page.locator('#diagTable thead th').allTextContents();
  for (const expected of ['Requested website', 'Resolved destination', 'Status', 'Time', 'MIME type', 'Size', 'Cache', 'Redirects', 'Error details', 'Proof', 'Group', 'Suggested fix']) {
    assert.ok(headerRow.includes(expected), 'diagnostics header has ' + expected);
  }
  const findRow = (prefix) => rows.find((row) => row[0].startsWith(prefix));
  assert.equal(rows.every((row) => row.length === 13), true, 'every diagnostics row has 13 columns including proof, group and fix');
  for (const label of ['Application shell', 'Browser storage', 'Navigation state', 'Search suggestions', 'IndexedDB', 'Safari/iPad compatibility']) {
    assert.ok(findRow(label), 'diagnostics includes ' + label + ' row');
  }
  assert.equal(findRow('Safari/iPad compatibility')[10], 'capability', 'browser feature detection is labelled capability');
  assert.equal(findRow('Safari/iPad compatibility')[11], 'browser', 'Safari/iPad row is in the browser group');
  assert.equal(findRow('Browser storage')[10], 'live', 'storage write/read test is labelled live');
  assert.equal(findRow('Browser storage')[11], 'storage', 'browser storage row is in the storage group');
  assert.equal(findRow('Application shell')[11], 'application', 'application group is labelled');
  assert.equal(findRow('Backend health')[11], 'backend', 'backend group is labelled');
  assert.equal(findRow('WARP gateway')[11], 'warp', 'WARP row is reported in the WARP group');
  assert.equal(findRow('WebGL')[10], 'capability', 'WebGL capability detection is labelled capability');
  assert.equal(findRow('App Service Workers')[10], 'capability', 'Service Worker check is labelled capability');
  const storageQuotaRow = findRow('Storage quota');
  assert.ok(storageQuotaRow, 'Storage quota row exists');
  assert.equal(storageQuotaRow[10], 'capability');
  assert.equal(storageQuotaRow[11], 'storage');
  const policyRow = findRow('Proxy policy headers');
  assert.ok(policyRow && policyRow[0].includes('✓'), 'Proxy policy header row passes');
  assert.equal(policyRow[10], 'live'); assert.equal(policyRow[11], 'proxy');
  assert.match(policyRow[3], /policy general/);
  const shimRow = findRow('Compatibility shim');
  assert.ok(shimRow && shimRow[0].includes('✓'), 'Compatibility shim row passes');
  assert.equal(shimRow[10], 'live'); assert.equal(shimRow[11], 'proxy');
  assert.match(shimRow[3], /v13\.6 hooks Supported/);
  const rewriteRow = findRow('HTML rewrite header');
  assert.ok(rewriteRow && rewriteRow[0].includes('✓'), 'HTML rewrite header row passes');
  assert.equal(rewriteRow[10], 'live'); assert.equal(rewriteRow[11], 'proxy');
  assert.match(rewriteRow[3], /rewrites=2/);
  const compatRows = rows.filter((row) => row[11] === 'compatibility');
  assert.equal(compatRows.length, 8, 'eight website compatibility checks are present');
  const compatStatic = findRow('Compatibility: Static HTML');
  assert.ok(compatStatic && compatStatic[0].includes('✓'), 'Static HTML compatibility check passes');
  assert.equal(compatStatic[10], 'live');
  assert.equal(compatStatic[1], 'https://example.com/');
  assert.match(compatStatic[3], /compat passed/);
  const compatError = findRow('Compatibility: Upstream HTTP error');
  assert.ok(compatError, 'Upstream HTTP error compatibility check exists');
  assert.match(compatError[3], /compat blocked_upstream/);
  assert.equal(compatError[10], 'live');
  const securityRows = rows.filter((row) => row[11] === 'security');
  assert.equal(securityRows.length, 8, 'destination, redirect, TLS, session and cookie security checks are present');
  for (const [label, expected] of [['Destination validation: private address blocked', 'PRIVATE_IP'], ['Destination validation: metadata address blocked', 'PRIVATE_IP'], ['Destination validation: non-standard port blocked', 'BAD_PORT'], ['Destination validation: credentials rejected', 'CREDENTIALS_IN_URL']]) {
    const secRow = findRow(label);
    assert.ok(secRow && secRow[0].includes('✓'), label + ' passes');
    assert.equal(secRow[10], 'live');
    assert.match(secRow[3], new RegExp(expected));
  }
  const htmlRow = rows.find((row) => row[1] === 'https://en.wikipedia.org/wiki/Web_browser' && row[11] === 'network');
  assert.ok(htmlRow, 'HTML row exists');
  assert.equal(htmlRow[10], 'live', 'HTML check is labelled live');
  assert.equal(htmlRow[11], 'network');
  assert.ok(htmlRow[12].length > 0, 'HTML row has a suggested fix');
  assert.ok(htmlRow[0].includes('✓'), 'HTML test passes');
  assert.equal(htmlRow[1], 'https://en.wikipedia.org/wiki/Web_browser');
  assert.match(htmlRow[2], /^en\.wikipedia\.org$/);
  assert.equal(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(htmlRow[2]), false, 'diagnostics UI omits resolved IP addresses');
  assert.match(htmlRow[3], /proxy 200 · upstream 200/);
  assert.match(htmlRow[4], /ms/);
  assert.match(htmlRow[5], /text\/html/);
  assert.match(htmlRow[6], /B$/);
  assert.ok(htmlRow[7].length > 0, 'cache status is shown');
  assert.equal(htmlRow[8], '0');

  const rangeRow = findRow('Range request');
  assert.ok(rangeRow && rangeRow[0].includes('✓'), 'range test returns 206');
  assert.match(rangeRow[3], /proxy 206/);
  assert.match(rangeRow[5], /application\/pdf/);

  const redirectRow = rows.find((row) => row[0] === 'Redirect ✓');
  assert.ok(redirectRow && redirectRow[0].includes('✓'));
  assert.equal(redirectRow[8], '2', 'redirect count is displayed');
  assert.match(redirectRow[2], /httpbin\.org/);

  const cookieRow = findRow('Cookies');
  assert.ok(cookieRow, 'cookies row exists');
  assert.match(cookieRow[0], /Supported/, 'cookie session row reports Supported when login sessions are enabled');
  assert.match(cookieRow[12], /Cookie jar is enabled/);

  const fontRow = findRow('Font');
  assert.ok(fontRow && fontRow[0].includes('✓'));
  assert.match(fontRow[2], /^fonts\.gstatic\.com$/);

  const webglRow = findRow('WebGL');
  assert.ok(webglRow, 'WebGL capability row exists');
  const webrtcRow = findRow('WebRTC (browser)');
  assert.ok(webrtcRow, 'WebRTC capability row exists');
  assert.match(webrtcRow[0], /Supported/, 'WebRTC reports Supported when an offer can be created');
  assert.match(webrtcRow[3], /STUN configured · TURN UDP relay supported/);
  const iceRow = findRow('WebRTC ICE/TURN');
  assert.ok(iceRow && iceRow[0].includes('Supported'), 'ICE/TURN row reports Supported when STUN and TURN are configured');
  assert.match(iceRow[3], /STUN \+ TURN UDP relay configured/);
  const loginRow = findRow('Login sessions');
  assert.ok(loginRow && loginRow[0].includes('Supported'), 'login session row reports Supported');
  assert.match(loginRow[3], /Supported — AES-256-GCM host-isolated jar/);
  const drmRow = findRow('DRM / EME passthrough');
  assert.ok(drmRow, 'DRM/EME row exists');
  assert.match(drmRow[0], /Supported|Unsupported/);
  assert.match(drmRow[3], /passthrough only|no supported CDM/);

  const warpRow = findRow('WARP gateway');
  assert.ok(warpRow, 'WARP gateway row exists');
  assert.match(warpRow[0], /not configured/);
  assert.match(warpRow[9], /WARP integration is disabled/);
  assert.equal(warpRow[10], 'live', 'unconfigured WARP check is still a live local configuration check');
  assert.equal(warpRow[11], 'warp');

  const httpRow = findRow('HTTP request');
  assert.ok(httpRow && httpRow[0].includes('✓'), 'HTTP request row passes');
  assert.equal(httpRow[1], 'http://example.com/');
  const backendRow = findRow('Backend health');
  assert.ok(backendRow && backendRow[0].includes('✓'), 'backend health row passes');
  assert.match(backendRow[2], /Code Maths Web Proxy v13.6/);
  const dnsRow = findRow('DNS resolution');
  assert.ok(dnsRow && dnsRow[0].includes('✓'), 'DNS inspection row passes');
  assert.match(dnsRow[2], /example\.com → validated \(\d+ records?\)/);
  assert.equal(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(dnsRow[2]), false, 'DNS diagnostics omit addresses');
  const cacheRow = findRow('Cache reuse');
  assert.ok(cacheRow && cacheRow[0].includes('✓'), 'cache reuse row passes');
  assert.match(cacheRow[3], /first .* → second HIT/);
  const wsRow = findRow('WebSocket relay');
  assert.ok(wsRow, 'WebSocket relay row exists');
  assert.match(wsRow[0], /Supported/, 'WebSocket reports Supported when a relay endpoint is configured');
  assert.match(wsRow[3], /Supported — WebSocket relay configured/);
  assert.equal(wsRow[10], 'inferred');
  for (const label of ['Redirect validation', 'TLS verification', 'Binary streaming', 'Response size limit', 'Session isolation', 'Cookie limits']) {
    const auditRow = findRow(label);
    assert.ok(auditRow && auditRow[0].includes('configured (not live-verified)'), label + ' audit row reports configuration as a non-green note with mock health');
    assert.equal(auditRow[0].includes('✓'), false, label + ' audit row is not shown as a green pass without a live check');
  }
  assert.match(findRow('Response size limit')[3], /Netlify stream cap/, 'serverless response-size row reports the Netlify stream cap');
  const nativeAuditRow = findRow('Native Browser Mode');
  assert.ok(nativeAuditRow && nativeAuditRow[0].includes('configured (not live-verified)'), 'Native Browser Mode is reported honestly as configured, not live-verified');
  assert.equal(nativeAuditRow[0].includes('✓'), false, 'Native Browser Mode is not claimed as a live pass');
  const inferredTone = await page.locator('#diagnosticsBody tr', { hasText: 'TLS verification' }).first().locator('td').first().getAttribute('class');
  assert.equal(inferredTone, 'note', 'inferred configuration rows use note styling, never green');
  const webAuthnRow = findRow('WebAuthn / Passkeys');
  assert.ok(webAuthnRow, 'WebAuthn row exists');
  assert.equal(webAuthnRow[0].includes('✓'), false, 'WebAuthn is never green in Proxy Mode');
  assert.match(webAuthnRow[3], /Unsupported in Proxy Mode/);
  assert.match(webAuthnRow[12], /Native Browser Mode/);
  assert.match(findRow('Binary streaming')[3], /206\/Range headers/);
  assert.match(findRow('Cookie limits')[3], /per-host 32/);
  for (const id of ['inspectPageBtn', 'retestFailedBtn', 'copyDiagBtn', 'clearDiagBtn', 'exportDiagBtn', 'runGroupBtn', 'compatLabBtn', 'compareDiagBtn']) {
    assert.equal(await page.locator('#' + id).count(), 1, 'diagnostics control #' + id + ' exists');
  }

  // Copy logs, export diagnostics, then clear the log.
  await page.click('#copyDiagBtn');
  await page.waitForFunction(() => document.getElementById('toast').textContent === 'Diagnostics logs copied');
  const logClipboard = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
  assert.match(logClipboard, /Code Maths Web Proxy diagnostics/);
  assert.match(logClipboard, /HTML/);
  assert.equal(/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(logClipboard), false, 'copied diagnostics redact resolved IP addresses');
  assert.equal(/cm_proxy_session=[A-Za-z0-9._-]{10,}/.test(logClipboard), false, 'copied diagnostics never contain a session cookie value');

  // School allowlist report: copyable, downloadable, honest about MDM/LGfL/Securly limits.
  await page.click('#allowlistBtn');
  await page.waitForSelector('#allowlistBox:not(.hidden)');
  const reportText = await page.locator('#allowlistOutput').textContent();
  for (const expected of ['SCHOOL / MANAGED-NETWORK ALLOWLIST REPORT', 'koma-reader-hz.netlify.app', 'duckduckgo.com', 'cinesrc.st', 'does not bypass Apple MDM', 'Securly', 'LGfL']) {
    assert.ok(reportText.includes(expected), 'allowlist report includes ' + expected);
  }
  await page.click('#copyAllowlistReportBtn');
  await page.waitForFunction(() => document.getElementById('toast').textContent === 'Allowlist report copied');
  const allowClipboard = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
  assert.match(allowClipboard, /CODE MATHS — WEB PROXY 13\.6 SCHOOL \/ MANAGED-NETWORK ALLOWLIST REPORT/);
  const allowDownloadPromise = page.waitForEvent('download');
  await page.click('#downloadAllowlistBtn');
  const allowDownload = await allowDownloadPromise;
  assert.match(allowDownload.suggestedFilename(), /^code-maths-school-allowlist-.*\.txt$/);

  // Web Proxy 13.5: transport status, lazy WASM rewriter self-test, lazy graphics diagnostics.
  await page.click('#transportDiagBtn');
  await page.waitForSelector('#techDiagBox:not(.hidden)');
  const transportText = await page.locator('#techDiagOutput').textContent();
  assert.match(transportText, /Validated HTTP\/HTTPS proxy transport: Available/);
  assert.match(transportText, /Wisp v2 persistent WebSocket transport: Unsupported by deployment/);
  assert.match(transportText, /Epoxy WASM TLS transport: Unavailable/);
  assert.match(transportText, /Libcurl\.js WASM transport: Unavailable/);
  assert.match(transportText, /No fake Wisp endpoint or UDP relay is present/);
  assert.match(await page.locator('#techTransports').textContent(), /wisp Unsupported by deployment/i);
  await page.click('#wasmDiagBtn');
  await page.waitForFunction(() => document.getElementById('diagStatus').textContent.startsWith('WASM rewriter self-test finished'), null, { timeout: 20000 });
  const wasmText = await page.locator('#techDiagOutput').textContent();
  assert.match(wasmText, /Fixture agreement: HTML match/);
  assert.match(wasmText, /CSS match/);
  assert.match(wasmText, /Measured benchmark/);
  assert.match(wasmText, /Production path: diagnostics-only/);
  assert.notEqual(await page.locator('#techWasm').textContent(), 'Not tested');
  await page.click('#gpuDiagBtn');
  await page.waitForFunction(() => document.getElementById('diagStatus').textContent.startsWith('Graphics diagnostics finished'), null, { timeout: 20000 });
  const gpuText = await page.locator('#techDiagOutput').textContent();
  assert.match(gpuText, /Graphics diagnostics/);
  assert.match(gpuText, /Summary: Canvas 2D/);
  assert.match(gpuText, /WebGL 1/);
  assert.match(gpuText, /WebGL 2/);
  assert.notEqual(await page.locator('#techWebgl').textContent(), 'Not tested');
  if (/\[WebGL 1\] available/.test(gpuText)) {
    assert.match(gpuText, /rendering: available/);
    assert.equal(/null ms\/frame/.test(gpuText), false, 'rendering timing is measured when WebGL is available');
  }

  // Group filter hides non-matching rows, then All restores every row.
  await page.click('#diagGroups [data-diag-group="browser"]');
  const browserOnly = await page.locator('#diagnosticsBody tr').evaluateAll((trs) => trs.map((tr) => tr.getAttribute('data-group')));
  assert.ok(browserOnly.length >= 1 && browserOnly.every((group) => group === 'browser'), 'Browser group filter only shows browser rows');
  await page.click('#diagGroups [data-diag-group="all"]');
  const allRowsAgain = await page.locator('#diagnosticsBody tr').count();
  assert.ok(allRowsAgain >= 63, 'All group restores every diagnostics row');

  // Run a single group, compare runs, then run all again and compare again.
  await page.click('#diagGroups [data-diag-group="security"]');
  assert.equal(await page.locator('#runGroupBtn').textContent(), 'Run security group');
  await page.click('#runGroupBtn');
  await page.waitForFunction(() => document.getElementById('diagStatus').textContent.startsWith('Completed 8 checks in the security group'), null, { timeout: 15000 });
  const securityOnly = await page.locator('#diagnosticsBody tr').evaluateAll((trs) => trs.map((tr) => tr.getAttribute('data-group')));
  assert.ok(securityOnly.length >= 8 && securityOnly.every((group) => group === 'security'), 'security group run shows only security rows');
  await page.click('#compareDiagBtn');
  await page.waitForSelector('#diagCompareBox:not(.hidden)');
  let compareText = await page.locator('#diagCompareOutput').textContent();
  assert.match(compareText, /Comparing latest run/);
  assert.match(compareText, /security, 8 checks/);
  assert.match(compareText, /0 status changes, 0 new, 56 removed/);
  await page.click('#diagGroups [data-diag-group="all"]');
  assert.equal(await page.locator('#runGroupBtn').textContent(), 'Run all tests');
  await page.click('#runDiagBtn');
  await page.waitForFunction(() => document.getElementById('diagStatus').textContent.startsWith('Completed 64 checks'), null, { timeout: 15000 });
  await page.click('#runDiagBtn');
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('cm.proxy.diagSnapshots.v1') || '[]').length >= 4, null, { timeout: 15000 });
  await page.click('#compareDiagBtn');
  compareText = await page.locator('#diagCompareOutput').textContent();
  assert.match(compareText, /No pass\/fail changes between these runs/);

  const downloadPromise = page.waitForEvent('download');
  await page.click('#exportDiagBtn');
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /^code-maths-proxy-diagnostics-.*\.json$/);
  const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
  assert.equal(exported.health.version, '13.6');
  assert.ok(exported.rows.length >= 63, 'exported diagnostics include every row');
  assert.ok(exported.rows.some((row) => String(row.test).startsWith('HTML')));
  assert.equal(/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(JSON.stringify(exported)), false, 'exported diagnostics redact resolved IP addresses');
  assert.equal(/cm_proxy_session=[A-Za-z0-9._-]{10,}/.test(JSON.stringify(exported)), false, 'exported diagnostics never contain a session cookie value');
  await page.click('#clearDiagBtn');
  await page.waitForFunction(() => document.getElementById('diagnosticsBody').textContent.includes('No requests recorded yet.'));
  assert.equal(await page.locator('#diagStatus').textContent(), 'Diagnostics logs cleared.');

  // Website compatibility lab: inspect + sandboxed render + JS error measurement per destination.
  await page.click('#compatLabBtn');
  await page.waitForFunction(() => document.getElementById('diagStatus').textContent.startsWith('Compatibility lab completed'), null, { timeout: 30000 });
  const labText = await page.locator('#compatLabOutput').textContent();
  for (const field of ['Destination:', 'Requested route:', 'Actual final URL:', 'Proxy status:', 'Upstream status:', 'MIME type:', 'Response time:', 'Cache status:', 'Rendered:', 'JavaScript errors:', 'Failure reason:', 'Compatibility:', 'Summary:', 'HTTP 200 alone never counts as passed']) {
    assert.ok(labText.includes(field), 'compatibility lab output includes ' + field);
  }
  const labRows = await page.locator('#diagnosticsBody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
  assert.ok(labRows.length >= 8, 'compatibility lab adds a row per destination');
  assert.equal(labRows.every((row) => row[11] === 'compatibility'), true, 'lab rows are in the compatibility group');
  const labStatic = labRows.find((row) => row[0].startsWith('Lab: Static HTML'));
  assert.ok(labStatic, 'lab Static HTML row exists');
  assert.match(labStatic[3], /rendered: yes \(/);
  assert.match(labStatic[3], /JS errors: 0/);
  const labError = labRows.find((row) => row[0].startsWith('Lab: Upstream HTTP error'));
  assert.ok(labError, 'lab upstream error row exists');
  assert.match(labError[3], /lab blocked_upstream/);

  // Probe and inspect the current page from diagnostics.
  await page.click('#closeDiagBtn');
  await loadByOmnibox(page, 'https://example.com/probe-me');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  await openDiagnostics(page);
  await page.click('#inspectPageBtn');
  await page.waitForFunction(() => !document.getElementById('inspectBox').classList.contains('hidden') && document.getElementById('inspectOutput').textContent.includes('Final URL:'), null, { timeout: 8000 });
  const inspectText = await page.locator('#inspectOutput').textContent();
  assert.match(inspectText, /Compatibility: standard-html · supported/);
  assert.match(inspectText, /Resources: 1 links/);
  assert.equal(/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(inspectText), false, 'inspection output omits resolved IP addresses');
  await page.click('#probePageBtn');
  await page.waitForFunction(() => document.getElementById('diagStatus').textContent.startsWith('Probed '));
  const probeText = await page.locator('#diagnosticsBody').textContent();
  assert.match(probeText, /Probe current page/);
  assert.match(probeText, /https:\/\/example\.com\/probe-me/);
  assert.deepEqual(pageErrors, [], 'no uncaught page errors in diagnostics scenario');
  await context.close();
}

async function scenarioWarp(browser) {
  const warp = createWarpMock();
  warp.state.mode = 'warp-off';
  const requestLog = [];
  const { context, page, pageErrors } = await newPage(browser, {
    warpMock: warp,
    onRequest: (req) => requestLog.push({ url: req.url(), method: req.method(), headers: req.headers() })
  });

  // Default: one primary WARP button, advanced settings collapsed, no gateway calls.
  assert.equal(await page.locator('#warpPrimaryBtn').count(), 1, 'exactly one primary WARP button exists');
  for (const removed of ['warpCheckBtn', 'warpTestBtn', 'warpConnectBtn', 'warpDisconnectBtn', 'warpNormalBtn', 'warpNotice', 'warpConnection', 'warpRoutingMode', 'warpAvailability']) {
    assert.equal(await page.locator('#' + removed).count(), 0, 'extra WARP control #' + removed + ' is removed');
  }
  assert.equal(await page.locator('#warpPrimaryBtn').textContent(), 'Connect');
  assert.equal(await page.locator('#warpPrimaryBtn').isDisabled(), true, 'WARP button is disabled until WARP is enabled and configured');
  assert.match(await page.locator('#warpStatusLine').textContent(), /WARP is off\. Normal HTTP proxy is used/);
  assert.equal(await page.locator('#warpAdvanced').evaluate((el) => el.tagName), 'DETAILS');
  assert.equal(await page.locator('#warpAdvanced').evaluate((el) => el.open), false, 'advanced gateway settings are collapsed');
  assert.equal(warp.state.healthChecks, 0, 'disabled WARP does not call a gateway');
  assert.equal(warp.state.statusChecks, 0);

  // Transitions remain lightweight and reduced-motion support is present.
  const motion = await page.evaluate(() => {
    const read = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const style = getComputedStyle(el);
      return { property: style.transitionProperty, duration: style.transitionDuration };
    };
    return {
      warpBody: read('.warp-body'),
      thumb: read('.segmented-thumb'),
      diag: read('.diag-panel'),
      dialog: read('.dialog-back'),
      reducedMotion: [...document.querySelectorAll('style')].some((style) => style.textContent.includes('prefers-reduced-motion'))
    };
  });
  assert.match(motion.warpBody.property, /grid-template-rows/);
  assert.match(motion.thumb.property, /transform/);
  assert.match(motion.diag.property, /opacity/);
  assert.match(motion.dialog.property, /opacity|visibility/);
  assert.equal(motion.reducedMotion, true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reducedDuration = await page.evaluate(() => {
    const value = getComputedStyle(document.getElementById('warpBody')).transitionDuration.split(',')[0].trim();
    const number = parseFloat(value);
    return /ms$/.test(value) ? number / 1000 : number;
  });
  assert.ok(reducedDuration <= 0.01, 'reduced-motion preference shortens WARP transitions (got ' + reducedDuration + 's)');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // Open settings: WARP section stays collapsed until opened, and advanced config stays in a details section.
  await openSettings(page);
  assert.equal(await page.getAttribute('#warpSectionToggle', 'aria-expanded'), 'false');
  await page.click('#warpSectionToggle');
  await page.waitForFunction(() => document.getElementById('warpSection').classList.contains('open'));
  assert.equal(await page.getAttribute('#warpSectionToggle', 'aria-expanded'), 'true');
  assert.equal(await page.locator('#warpAdvanced').evaluate((el) => el.open), false, 'advanced settings stay hidden until opened');
  await page.click('#warpAdvanced summary');
  await page.waitForFunction(() => document.getElementById('warpAdvanced').open);
  assert.equal(await page.locator('#warpTokenInput').getAttribute('type'), 'password');
  assert.equal(await page.locator('#warpModeControl').getAttribute('data-mode'), 'auto', 'automatic routing with normal-proxy fallback is the default');

  // Configure and enable WARP. A configured URL alone must not show Connected; status comes from GET /api/warp/status.
  await page.fill('#warpGatewayInput', WARP_ORIGIN);
  assert.equal(await page.locator('#warpPrimaryBtn').isDisabled(), true);
  assert.equal(warp.state.healthChecks, 0, 'typing a gateway URL alone does not call the gateway');
  await page.fill('#warpTokenInput', WARP_GATEWAY_TOKEN);
  await page.check('#warpEnabledInput');
  await page.waitForFunction(() => document.getElementById('warpStatusLine').textContent.includes('Disconnected — using the normal HTTP proxy') && document.getElementById('warpPrimaryBtn').textContent === 'Connect' && !document.getElementById('warpPrimaryBtn').disabled, null, { timeout: 10000 });
  assert.ok(warp.state.statusChecks >= 1, 'enabling WARP checks GET /api/warp/status');
  assert.ok(warp.state.healthChecks >= 1, 'gateway was checked automatically');
  assert.equal(warp.state.sessionRequests, 0, 'no gateway session is requested while WARP is disconnected');
  assert.equal(await page.locator('#warpPrimaryBtn').getAttribute('data-phase'), 'disconnected');
  assert.match(await page.locator('#warpStatusLine').textContent(), /Disconnected — using the normal HTTP proxy/);
  assert.equal((await page.locator('#warpStatusLine').textContent()).includes('Connected'), false);

  // One click connects. Duplicate clicks are prevented while Connecting... is shown.
  warp.state.controlDelayMs = 250;
  await page.evaluate(() => { const btn = document.getElementById('warpPrimaryBtn'); btn.click(); btn.click(); });
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Connecting...', null, { timeout: 3000 });
  assert.equal(await page.locator('#warpPrimaryBtn').getAttribute('data-phase'), 'connecting');
  assert.equal(await page.locator('#warpPrimaryBtn').isDisabled(), true, 'button is disabled while connecting');
  assert.match(await page.locator('#warpStatusLine').textContent(), /^Connecting —/);
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Disconnect', null, { timeout: 10000 });
  await page.waitForFunction(() => document.getElementById('warpStatusLine').textContent.startsWith('Connected —'), null, { timeout: 10000 });
  assert.equal(warp.state.mode, 'confirmed');
  assert.equal(warp.state.controlRequests, 1, 'duplicate click sends only one control request');
  assert.deepEqual(warp.state.controlActions, ['connect']);
  assert.ok(warp.state.sessionRequests >= 1, 'signed gateway session is requested after confirmation');
  const connectHeaders = warp.state.controlHeaders[0];
  assert.equal(connectHeaders['x-warp-control'], '1', 'control request sends the CSRF guard header');
  assert.match(connectHeaders['content-type'], /application\/json/, 'control request uses JSON content type');
  assert.equal(connectHeaders['x-warp-gateway-token'], WARP_GATEWAY_TOKEN, 'control request sends the gateway token server-side header');
  assert.match(await page.locator('#warpStatusLine').textContent(), /Connected — WARP confirmed by Cloudflare \(colo SJC, egress 203\.0\.113\.9\)/);
  assert.equal(await page.locator('#warpPrimaryBtn').getAttribute('data-phase'), 'connected');
  warp.state.controlDelayMs = 0;

  // Refresh keeps the real connected state: it asks the gateway instead of resetting to Disconnected.
  const statusBeforeReload = warp.state.statusChecks;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('statusText').textContent === 'Proxy online', null, { timeout: 8000 });
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Disconnect' && document.getElementById('warpStatusLine').textContent.startsWith('Connected —'), null, { timeout: 10000 });
  assert.ok(warp.state.statusChecks > statusBeforeReload, 'reload calls GET /api/warp/status to recover the real state');
  assert.equal(warp.state.mode, 'confirmed');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('cm.proxy.warp.token.v1')), WARP_GATEWAY_TOKEN);

  // Automatic routing uses the confirmed WARP gateway; private targets never use the WARP gateway.
  await openWarpSettings(page);
  assert.equal(await page.locator('#warpModeControl').getAttribute('data-mode'), 'auto');
  await page.click('#closeSettingsBtn');
  await page.waitForFunction(() => !document.getElementById('settingsBack').classList.contains('show'));
  await loadByOmnibox(page, 'https://example.com/warp-mode-page');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  const warpSrc = await page.locator('#frame').getAttribute('src');
  assert.ok(warpSrc.startsWith(WARP_ORIGIN + '/api/web/s/mock-session-token?url='), 'WARP routing uses the signed gateway route, got ' + warpSrc);
  assert.ok(warp.state.proxyRequests.some((entry) => entry.url.includes(encodeURIComponent('https://example.com/warp-mode-page'))), 'page was requested through the WARP gateway');
  assert.equal(await page.inputValue('#addressInput'), 'https://example.com/warp-mode-page');

  await openWarpSettings(page);
  await page.click('#warpModeControl [data-warp-mode="warp"]');
  await page.waitForFunction(() => document.getElementById('warpModeControl').dataset.mode === 'warp');
  await page.click('#closeSettingsBtn');
  await page.waitForFunction(() => !document.getElementById('settingsBack').classList.contains('show'));
  const beforePrivate = warp.state.proxyRequests.length;
  await loadByOmnibox(page, 'http://127.0.0.1/secret-warp-test');
  await page.waitForSelector('#proxyErrorCard');
  assert.match(await page.locator('#proxyErrorCard h2').textContent(), /Blocked address/);
  assert.match(await page.locator('#proxyErrorCard code').textContent(), /PRIVATE_IP/);
  assert.match(await page.locator('#proxyErrorCard p').textContent(), /never routed through the WARP gateway/);
  assert.equal(await page.locator('#frame').evaluate((el) => el.classList.contains('show')), false);
  await page.waitForTimeout(150);
  assert.equal(warp.state.proxyRequests.slice(beforePrivate).some((entry) => entry.url.includes(encodeURIComponent('http://127.0.0.1'))), false, 'private targets never go to the WARP gateway');
  await page.click('#proxyHomeBtn');
  await page.waitForFunction(() => !document.getElementById('proxyErrorCard') && !document.getElementById('stage').classList.contains('hidden'));

  // Return to automatic mode for fallback checks.
  await openWarpSettings(page);
  await page.click('#warpModeControl [data-warp-mode="auto"]');
  await page.waitForFunction(() => document.getElementById('warpModeControl').dataset.mode === 'auto');

  // One click disconnects. Disconnecting... is shown, and normal proxy routing returns.
  warp.state.controlDelayMs = 200;
  await page.click('#warpPrimaryBtn');
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Disconnecting...', null, { timeout: 3000 });
  assert.equal(await page.locator('#warpPrimaryBtn').getAttribute('data-phase'), 'disconnecting');
  assert.equal(await page.locator('#warpPrimaryBtn').isDisabled(), true, 'button is disabled while disconnecting');
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Connect' && document.getElementById('warpPrimaryBtn').getAttribute('data-phase') === 'disconnected', null, { timeout: 10000 });
  assert.equal(warp.state.mode, 'warp-off');
  assert.match(await page.locator('#warpStatusLine').textContent(), /Disconnected — using the normal HTTP proxy/);
  assert.deepEqual(warp.state.controlActions, ['connect', 'disconnect']);
  const disconnectHeaders = warp.state.controlHeaders[warp.state.controlHeaders.length - 1];
  assert.equal(disconnectHeaders['x-warp-control'], '1');
  warp.state.controlDelayMs = 0;

  await page.click('#closeSettingsBtn');
  await page.waitForFunction(() => !document.getElementById('settingsBack').classList.contains('show'));
  await loadByOmnibox(page, 'https://example.com/auto-fallback-page');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  const fallbackSrc = await page.locator('#frame').getAttribute('src');
  assert.ok(fallbackSrc.startsWith(BASE + '/api/web?url='), 'Automatic mode falls back to normal proxy when WARP is disconnected, got ' + fallbackSrc);
  assert.equal(warp.state.proxyRequests.some((entry) => entry.url.includes(encodeURIComponent('https://example.com/auto-fallback-page'))), false);

  // Failed connect shows Failed/Retry and never Connected.
  await openWarpSettings(page);
  warp.state.controlFail = true;
  await page.click('#warpPrimaryBtn');
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Retry', null, { timeout: 10000 });
  assert.equal(await page.locator('#warpPrimaryBtn').getAttribute('data-phase'), 'failed');
  assert.match(await page.locator('#warpStatusLine').textContent(), /^Failed — warp-cli connect failed: permission denied\./);
  assert.equal((await page.locator('#warpStatusLine').textContent()).includes('Connected'), false, 'failed connect never displays Connected');
  assert.equal(warp.state.mode, 'warp-off', 'failed connect does not mark the gateway connected');

  // A successful exit code without trace/routing confirmation also stays Failed and never Connected.
  warp.state.controlFail = false;
  warp.state.controlNotConfirmed = true;
  await page.click('#warpPrimaryBtn');
  await page.waitForFunction(() => document.getElementById('warpStatusLine').textContent.includes('did not confirm WARP as connected'), null, { timeout: 10000 });
  assert.equal(await page.locator('#warpPrimaryBtn').textContent(), 'Retry');
  assert.equal((await page.locator('#warpStatusLine').textContent()).startsWith('Connected'), false);
  assert.equal(warp.state.mode, 'warp-off');
  warp.state.controlNotConfirmed = false;

  // Retry repeats the failed action (connect) and succeeds.
  await page.click('#warpPrimaryBtn');
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Disconnect', null, { timeout: 10000 });
  assert.equal(warp.state.mode, 'confirmed');
  assert.match(await page.locator('#warpStatusLine').textContent(), /^Connected —/);

  // Failed disconnect shows Failed/Retry; Retry repeats disconnect and returns to Disconnected.
  warp.state.controlFail = true;
  await page.click('#warpPrimaryBtn');
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Retry', null, { timeout: 10000 });
  assert.equal(await page.locator('#warpPrimaryBtn').getAttribute('data-phase'), 'failed');
  assert.match(await page.locator('#warpStatusLine').textContent(), /^Failed — warp-cli disconnect failed/);
  warp.state.controlFail = false;
  await page.click('#warpPrimaryBtn');
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Connect' && document.getElementById('warpPrimaryBtn').getAttribute('data-phase') === 'disconnected', null, { timeout: 10000 });
  assert.equal(warp.state.mode, 'warp-off');

  // Wrong gateway token fails closed (Failed/Retry) and never shows Connected.
  await page.fill('#warpTokenInput', 'wrong-gateway-token');
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Retry' && document.getElementById('warpStatusLine').textContent.startsWith('Failed — '), null, { timeout: 10000 });
  assert.match(await page.locator('#warpStatusLine').textContent(), /access token/i);
  assert.equal((await page.locator('#warpStatusLine').textContent()).includes('Connected'), false);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('cm.proxy.warp.token.v1')), 'wrong-gateway-token');
  await page.fill('#warpTokenInput', WARP_GATEWAY_TOKEN);
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Connect' && document.getElementById('warpPrimaryBtn').getAttribute('data-phase') === 'disconnected', null, { timeout: 10000 });

  // Gateway offline: status check times out/fails, button shows Retry, never Connected, auto mode falls back.
  warp.state.offline = true;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('statusText').textContent === 'Proxy online', null, { timeout: 8000 });
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Retry' && document.getElementById('warpStatusLine').textContent.startsWith('Failed — '), null, { timeout: 10000 });
  assert.equal(await page.locator('#warpPrimaryBtn').getAttribute('data-phase'), 'failed');
  assert.equal((await page.locator('#warpStatusLine').textContent()).includes('Connected'), false, 'offline gateway never displays Connected');
  await openWarpSettings(page);
  await page.click('#closeSettingsBtn');
  await page.waitForFunction(() => !document.getElementById('settingsBack').classList.contains('show'));
  await loadByOmnibox(page, 'https://example.com/offline-fallback-page');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  const offlineFallbackSrc = await page.locator('#frame').getAttribute('src');
  assert.ok(offlineFallbackSrc.startsWith(BASE + '/api/web?url='), 'Automatic mode falls back to normal proxy when the gateway is offline, got ' + offlineFallbackSrc);
  warp.state.offline = false;
  warp.state.mode = 'warp-off';
  await openWarpSettings(page);
  await page.click('#warpPrimaryBtn');
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Disconnect', null, { timeout: 10000 });
  assert.equal(warp.state.mode, 'confirmed');

  // WARP-only mode never silently falls back when WARP is unavailable.
  await page.click('#warpModeControl [data-warp-mode="warp"]');
  await page.waitForFunction(() => document.getElementById('warpModeControl').dataset.mode === 'warp');
  warp.state.mode = 'unavailable';
  await page.click('#closeSettingsBtn');
  await page.waitForFunction(() => !document.getElementById('settingsBack').classList.contains('show'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('statusText').textContent === 'Proxy online', null, { timeout: 8000 });
  await page.waitForFunction(() => document.getElementById('warpPrimaryBtn').textContent === 'Connect' && document.getElementById('warpStatusLine').textContent.startsWith('Disconnected'), null, { timeout: 10000 });
  const beforeNoFallback = warp.state.proxyRequests.length;
  await loadByOmnibox(page, 'https://example.com/no-fallback-page');
  await page.waitForSelector('#proxyErrorCard');
  assert.match(await page.locator('#proxyErrorCard h2').textContent(), /WARP gateway unavailable/);
  assert.match(await page.locator('#proxyErrorCard p').textContent(), /No page was loaded through the normal proxy/);
  assert.match(await page.locator('#proxyErrorCard code').textContent(), /WARP_UNAVAILABLE/);
  assert.equal(await page.locator('#frame').evaluate((el) => el.classList.contains('show')), false);
  assert.equal(await page.locator('#frame').getAttribute('src'), 'about:blank');
  await page.waitForTimeout(150);
  assert.equal(warp.state.proxyRequests.slice(beforeNoFallback).some((entry) => entry.url.includes(encodeURIComponent('https://example.com/no-fallback-page'))), false, 'no WARP page request is made when WARP is unconfirmed');
  await page.click('#proxyHomeBtn');
  await page.waitForFunction(() => !document.getElementById('proxyErrorCard') && !document.getElementById('stage').classList.contains('hidden'));

  // Restore automatic connected state and verify the diagnostics WARP row.
  warp.state.mode = 'confirmed';
  await openWarpSettings(page);
  await page.click('#warpModeControl [data-warp-mode="auto"]');
  await page.waitForFunction(() => document.getElementById('warpModeControl').dataset.mode === 'auto');
  await page.click('#closeSettingsBtn');
  await page.waitForFunction(() => !document.getElementById('settingsBack').classList.contains('show'));
  await openDiagnostics(page);
  await page.click('#runDiagBtn');
  await page.waitForFunction(() => document.getElementById('diagStatus').textContent.startsWith('Completed '), null, { timeout: 20000 });
  const status = await page.locator('#diagStatus').textContent();
  assert.match(status, /Completed 64 checks/);
  const rows = await page.locator('#diagnosticsBody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
  const warpRow = rows.find((row) => row[0].startsWith('WARP gateway'));
  assert.ok(warpRow, 'diagnostics includes a WARP row');
  assert.match(warpRow[0], /Connected/);
  assert.match(warpRow[2], /WARP Connected/);
  assert.match(warpRow[2], /warp=on/);
  assert.match(warpRow[2], /colo SJC/);
  assert.match(warpRow[2], /egress 203\.0\.113\.9/);
  assert.match(warpRow[2], /external IP routing confirmed/);
  assert.match(warpRow[3], /Connected — gateway online · WARP connected \(confirmed\)/);
  assert.ok(rows.some((row) => row[1].includes('https://example.com')), 'live diagnostic requests still run through the selected route');

  // No credential or token ever appeared in a URL, and page/proxy routes never carry the gateway token.
  const leakedUrls = requestLog.filter((entry) => entry.url.includes(WARP_GATEWAY_TOKEN));
  assert.equal(leakedUrls.length, 0, 'gateway token never appears in any request URL: ' + leakedUrls.map((entry) => entry.url).join(', '));
  for (const entry of requestLog) {
    if (entry.url.startsWith(BASE + '/api/web')) {
      assert.equal(entry.headers['x-warp-gateway-token'], undefined, 'gateway token is never sent to the normal proxy backend');
    }
    if (entry.url.startsWith(WARP_ORIGIN + '/api/web')) {
      assert.equal(entry.headers['x-warp-gateway-token'], undefined, 'signed page route requests never carry the gateway token header');
    }
  }
  const rawLeak = await page.evaluate((token) => ({
    localStorageHasToken: Object.values(localStorage).some((value) => String(value).includes(token)),
    sessionHasToken: Object.values(sessionStorage).some((value) => String(value).includes(token)),
    settingsTextHasToken: document.querySelector('.dialog').innerText.includes(token)
  }), WARP_GATEWAY_TOKEN);
  assert.equal(rawLeak.localStorageHasToken, false);
  assert.equal(rawLeak.sessionHasToken, true);
  assert.equal(rawLeak.settingsTextHasToken, false, 'gateway token is never shown in the settings UI');

  assert.deepEqual(pageErrors, [], 'no uncaught page errors in WARP scenario');
  await context.close();
}

async function scenarioCompatibility(browser) {
  const { context, page, pageErrors } = await newPage(browser);
  await loadByOmnibox(page, 'https://example.com/webrtc-app');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  await page.waitForSelector('#compatBanner.show', { timeout: 8000 });
  const bannerText = await page.locator('#compatBannerText').textContent();
  assert.match(bannerText, /Limited compatibility: WebRTC application/);
  assert.match(bannerText, /WebRTC media and UDP run in the browser/);
  assert.equal(await page.locator('#compatBanner').getAttribute('data-compat-primary'), 'webrtc');
  assert.equal(await page.locator('#compatBanner').getAttribute('data-compat-status'), 'limited');
  assert.ok(await page.locator('#compatBanner').evaluate((el) => el.classList.contains('limited')));
  const transition = await page.locator('#compatBanner').evaluate((el) => getComputedStyle(el).transitionProperty);
  assert.match(transition, /opacity/);
  await page.click('#compatDismissBtn');
  await page.waitForFunction(() => !document.getElementById('compatBanner').classList.contains('show'));

  await loadByOmnibox(page, 'https://example.com/websocket-app');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  await page.waitForSelector('#compatBanner.show', { timeout: 8000 });
  assert.match(await page.locator('#compatBannerText').textContent(), /Limited compatibility: WebSocket application/);
  assert.equal(await page.locator('#compatBanner').getAttribute('data-compat-primary'), 'websocket');
  assert.equal(await page.locator('#compatBanner').getAttribute('data-compat-status'), 'limited');
  const popupPromise = context.waitForEvent('page');
  await page.click('#compatOpenBtn');
  const popup = await popupPromise;
  await popup.waitForLoadState('domcontentloaded').catch(() => {});
  assert.ok(popup.url().startsWith('https://example.com/websocket-app'), 'compatibility banner Open original opens the upstream URL, got ' + popup.url());
  await popup.close();
  assert.deepEqual(pageErrors, [], 'no uncaught page errors in compatibility scenario');
  await context.close();
}

async function scenarioRetest(browser) {
  const { context, page, pageErrors } = await newPage(browser);
  await openDiagnostics(page);
  MOCK_STATE.failOnce.add('https://httpbin.org/json');
  await page.click('#runDiagBtn');
  await page.waitForFunction(() => document.getElementById('diagStatus').textContent.startsWith('Completed '), null, { timeout: 15000 });
  let rows = await page.locator('#diagnosticsBody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
  const failedRow = rows.find((row) => row[0].startsWith('JSON'));
  assert.ok(failedRow && failedRow[0].includes('✗'), 'temporary mock failure produces a failed JSON row');
  await page.click('#retestFailedBtn');
  await page.waitForFunction(() => document.getElementById('diagStatus').textContent.startsWith('Retested '), null, { timeout: 10000 });
  const status = await page.locator('#diagStatus').textContent();
  assert.match(status, /Retested 1 failed component \(1 now passed, 0 still failing\)/);
  rows = await page.locator('#diagnosticsBody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
  const jsonRows = rows.filter((row) => row[0].startsWith('JSON'));
  assert.equal(jsonRows.length, 1, 'the retested row replaces the failed row instead of duplicating it');
  assert.ok(jsonRows[0][0].includes('✓'), 'retested component now passes');
  assert.equal(await page.locator('#retestFailedBtn').isDisabled(), false);
  assert.equal(await page.locator('#runDiagBtn').isDisabled(), false);
  assert.deepEqual(pageErrors, [], 'no uncaught page errors in retest scenario');
  await context.close();
}

async function scenarioShim(browser) {
  const shimSource = await fetch(BASE + '/api/web?__proxy_shim=1').then((res) => res.text());
  assert.ok(shimSource.includes('setVirtualUrl'), 'shim source is served by the local proxy server');
  const { context, page, pageErrors } = await newPage(browser);
  const requests = [];
  page.on('request', (req) => requests.push({ url: req.url(), method: req.method() }));
  const fixture = `<!doctype html><html><head><base href="https://example.test/shim-page"><meta name="cm-proxy-final-url" content="https://example.test/shim-page"><script>${shimSource.replace(/<\/script/gi, '<\\/script')}</script></head><body><p>Shim fixture</p><script>
(function(){
  var a = document.createElement('a');
  a.href = '/dynamic-link';
  var anchorAttr = a.getAttribute('href');
  var anchorProp = a.href;
  var holder = document.createElement('div');
  holder.innerHTML = '<a id="inner-link" href="/inner-page">Inner link</a>';
  document.body.appendChild(holder);
  history.pushState({ step: 1 }, '', '/shim-route/');
  var afterPush = {
    marker: true,
    meta: document.querySelector('meta[name="cm-proxy-final-url"]').content,
    base: document.querySelector('base').href,
    location: location.href
  };
  var results = { anchorAttr: anchorAttr, anchorProp: anchorProp };
  fetch('api/after-push').then(function(r){ results.fetchAfterPush = r.status; }).catch(function(e){ results.fetchAfterPush = 'ERR:' + e.message; });
  fetch(new Request('https://example.test/api/request-object', { headers: { Accept: 'application/json' } })).then(function(r){ results.requestObject = r.status; }).catch(function(e){ results.requestObject = 'ERR:' + e.message; });
  fetch(location.origin + '/location-origin-fetch').then(function(r){ results.fetchLocationOrigin = r.status; }).catch(function(e){ results.fetchLocationOrigin = 'ERR:' + e.message; });
  setTimeout(function(){
    results.marker = afterPush.marker;
    results.meta = afterPush.meta;
    results.base = afterPush.base;
    results.location = afterPush.location;
    try { window.top.postMessage({ source: 'test-shim', results: results }, '*'); } catch (e) {}
  }, 900);
})();
</script></body></html>`;
  MOCK_STATE.customPages['https://example.test/shim-page'] = { body: fixture };
  await page.evaluate(() => {
    window.__shimTest = null;
    window.addEventListener('message', (event) => {
      if (event.data && event.data.source === 'test-shim') window.__shimTest = event.data.results;
    });
  });
  await loadByOmnibox(page, 'https://example.test/shim-page');
  await page.waitForFunction(() => Boolean(window.__shimTest), null, { timeout: 8000 });
  await page.waitForFunction(() => document.getElementById('addressInput').value === 'https://example.test/shim-route/', null, { timeout: 8000 });
  const result = await page.evaluate(() => ({ shim: window.__shimTest, address: document.getElementById('addressInput').value }));
  assert.match(result.shim.anchorAttr, /\/api\/web\?url=.*example\.test%2Fdynamic-link/, 'anchor href setter is proxied');
  assert.match(result.shim.anchorProp, /\/api\/web\?url=.*example\.test%2Fdynamic-link/, 'anchor href getter keeps the proxied URL so site routers cannot navigate to the upstream origin');
  assert.equal(result.shim.meta, 'https://example.test/shim-route/', 'pushState updates the virtual URL without reloading');
  assert.ok(result.shim.base.endsWith('/shim-route/'), 'base href follows the virtual SPA URL');
  assert.ok(result.shim.location.includes(encodeURIComponent('https://example.test/shim-page')), 'iframe document URL stays on the proxy document');
  assert.equal(result.shim.fetchAfterPush, 200, 'fetch after pushState succeeds');
  assert.equal(result.shim.requestObject, 200, 'fetch with a Request object succeeds');
  assert.equal(result.shim.fetchLocationOrigin, 200, 'fetch built from location.origin succeeds');
  assert.equal(result.address, 'https://example.test/shim-route/', 'parent address bar follows SPA pushState');
  await page.waitForTimeout(200);
  const shimDocumentGets = requests.filter((r) => r.method === 'GET' && r.url.includes('/api/web?url=' + encodeURIComponent('https://example.test/shim-page')) && !r.url.includes('&inspect=1'));
  assert.equal(shimDocumentGets.length, 1, 'pushState must not reload the page through the proxy (saw ' + shimDocumentGets.length + ' document GETs)');
  assert.ok(requests.some((r) => r.method === 'GET' && r.url.includes('/api/web?url=' + encodeURIComponent('https://example.test/shim-route/api/after-push'))), 'relative fetch resolves against the virtual SPA URL');
  assert.ok(requests.some((r) => r.method === 'GET' && r.url.includes('/api/web?url=' + encodeURIComponent('https://example.test/api/request-object'))), 'Request objects are routed through the proxy');
  assert.ok(requests.some((r) => r.method === 'GET' && r.url.includes('/api/web?url=' + encodeURIComponent('https://example.test/location-origin-fetch'))), 'URLs built from location.origin are remapped to the upstream origin');

  const shimFrame = page.frames().find((frame) => frame.url().includes(encodeURIComponent('https://example.test/shim-page')));
  assert.ok(shimFrame, 'shim iframe frame exists');
  const navPromise = page.waitForRequest((req) => req.method() === 'GET' && req.url().includes('/api/web?url=' + encodeURIComponent('https://example.test/inner-page')), { timeout: 6000 });
  await shimFrame.evaluate(() => { document.getElementById('inner-link').click(); });
  await navPromise;
  assert.deepEqual(pageErrors, [], 'no uncaught page errors in shim scenario');
  await context.close();
}

async function scenarioVitePreload(browser) {
  const shimSource = await fetch(BASE + '/api/web?__proxy_shim=1').then((res) => res.text());
  const { context, page, pageErrors } = await newPage(browser);
  const requests = [];
  page.on('request', (req) => requests.push(req.url()));
  const fixture = `<!doctype html><html><head><base href="https://example.test/vite-page"><meta name="cm-proxy-final-url" content="https://example.test/vite-page"><script>${shimSource.replace(/<\/script/gi, '<\\/script')}</script></head><body><p>Vite preload fixture</p><script>
(function(){
  var scriptLink = document.createElement('link');
  scriptLink.rel = 'modulepreload'; scriptLink.as = 'script';
  scriptLink.href = '/offshoot_assets/chunk-a.js';
  document.head.appendChild(scriptLink);
  var cssLink = document.createElement('link');
  cssLink.rel = 'stylesheet';
  cssLink.href = '/offshoot_assets/style-a.css';
  document.head.appendChild(cssLink);
  var result = { scriptAttr: scriptLink.getAttribute('href'), cssAttr: cssLink.getAttribute('href') };
  setTimeout(function(){ try { window.top.postMessage({ source: 'test-vite', result: result }, '*'); } catch (e) {} }, 500);
})();
</script></body></html>`;
  MOCK_STATE.customPages['https://example.test/vite-page'] = { body: fixture };
  await page.evaluate(() => {
    window.__viteTest = null;
    window.addEventListener('message', (event) => {
      if (event.data && event.data.source === 'test-vite') window.__viteTest = event.data.result;
    });
  });
  await loadByOmnibox(page, 'https://example.test/vite-page');
  await page.waitForFunction(() => Boolean(window.__viteTest), null, { timeout: 8000 });
  const result = await page.evaluate(() => window.__viteTest);
  assert.ok(result.scriptAttr.includes('/api/web?url=' + encodeURIComponent('https://example.test/offshoot_assets/chunk-a.js')), 'Vite preload script link is routed through the proxy');
  assert.ok(result.cssAttr.includes('/api/web?url=' + encodeURIComponent('https://example.test/offshoot_assets/style-a.css')), 'Vite preload stylesheet link is routed through the proxy');
  await page.waitForTimeout(200);
  assert.ok(requests.some((url) => url.includes('/api/web?url=' + encodeURIComponent('https://example.test/offshoot_assets/chunk-a.js'))), 'Vite preload script requested through the proxy');
  assert.ok(requests.some((url) => url.includes('/api/web?url=' + encodeURIComponent('https://example.test/offshoot_assets/style-a.css'))), 'Vite preload stylesheet requested through the proxy');
  assert.equal(requests.some((url) => new URL(url).pathname === '/offshoot_assets/chunk-a.js' || new URL(url).pathname === '/offshoot_assets/style-a.css'), false, 'Vite preload never resolves against the proxy host root');
  assert.deepEqual(pageErrors, [], 'no uncaught page errors in Vite preload scenario');
  await context.close();
}

async function scenarioCanvasFixture(browser) {
  const shimSource = await fetch(BASE + '/api/web?__proxy_shim=1').then((res) => res.text());
  const { context, page, pageErrors } = await newPage(browser);
  const fixture = `<!doctype html><html><head><base href="https://example.test/canvas-game"><meta name="cm-proxy-final-url" content="https://example.test/canvas-game"><script>${shimSource.replace(/<\/script/gi, '<\\/script')}</script></head><body><canvas id="game" width="64" height="64"></canvas><script>
(function(){
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var ticks = 0;
  function draw(){ ticks++; if (ctx) { ctx.fillStyle = '#00aa66'; ctx.fillRect(0, 0, 16, 16); } if (ticks < 6) window.requestAnimationFrame(draw); }
  window.requestAnimationFrame(draw);
  var glCanvas = document.createElement('canvas');
  var gl = null;
  try { gl = glCanvas.getContext('webgl') || glCanvas.getContext('experimental-webgl'); } catch (e) {}
  setTimeout(function(){
    try {
      window.top.postMessage({ source: 'test-canvas', result: {
        canvas2d: Boolean(ctx), ticks: ticks, webgl: Boolean(gl),
        shim: Boolean(window.__cmProxyShim), pixel: ctx ? ctx.getImageData(4, 4, 1, 1).data[1] : 0
      } }, '*');
    } catch (e) {}
  }, 500);
})();
</script></body></html>`;
  MOCK_STATE.customPages['https://example.test/canvas-game'] = { body: fixture };
  await page.evaluate(() => {
    window.__canvasTest = null;
    window.addEventListener('message', (event) => {
      if (event.data && event.data.source === 'test-canvas') window.__canvasTest = event.data.result;
    });
  });
  await loadByOmnibox(page, 'https://example.test/canvas-game');
  await page.waitForFunction(() => Boolean(window.__canvasTest), null, { timeout: 8000 });
  const result = await page.evaluate(() => window.__canvasTest);
  assert.equal(result.shim, true, 'shim runs in the canvas fixture');
  assert.equal(result.canvas2d, true, '2D canvas is available inside the proxied iframe');
  assert.ok(result.ticks >= 2, 'the HTML5 game animation loop runs (' + result.ticks + ' ticks)');
  assert.equal(result.pixel, 170, 'the canvas draw operation updated pixels');
  assert.equal(result.webgl, true, 'WebGL context creation works inside the proxied iframe');
  assert.deepEqual(pageErrors, [], 'no uncaught page errors in the canvas/WebGL fixture');
  await context.close();
}

async function scenarioAppsPlayerAndSearch(browser) {
  const requests = [];
  const { context, page, pageErrors } = await newPage(browser, { onRequest: (req) => requests.push({ url: req.url(), method: req.method() }) });
  await context.route('**/api/proxy**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': '*' }, body: JSON.stringify({ ok: true, configured: { tenraiServerKeys: 0, myAnimeListClientIds: 0, consumetServer: false, comickChapterAccessEnabled: false }, providers: [] }) }));
  await context.route('**/api/anix**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': '*' }, body: JSON.stringify({ ok: true, service: 'Anix TMDB API', configured: true }) }));

  // Built-in application tabs are always present, but app iframes are created lazily.
  assert.equal(await page.locator('#appTabs [data-app-tab]').count(), 5, 'five built-in app tabs exist');
  assert.equal(await page.locator('#appTabs [data-app-tab][aria-selected="true"]').getAttribute('data-app-tab'), 'browse');
  assert.equal(await page.locator('#appPanel .app-frame').count(), 0, 'no app iframe is created before a tab is selected');

  // DuckDuckGo suggestions + local search history + clear history.
  await page.fill('#addressInput', 'matrix');
  await page.waitForFunction(() => { const panel = document.getElementById('suggestPanel'); return panel && panel.textContent.includes('DuckDuckGo suggestions') && panel.textContent.includes('matrix movie'); }, null, { timeout: 6000 });
  const suggestText = await page.locator('#suggestPanel').textContent();
  assert.ok(suggestText.includes('DuckDuckGo suggestions') && suggestText.includes('matrix movie'), 'DuckDuckGo suggestions render in the omnibox panel');
  assert.ok(requests.some((r) => r.url.includes('/api/web?suggest=1&q=matrix')), 'suggestion request uses the fixed suggest endpoint');
  await page.press('#addressInput', 'Enter');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  assert.ok((await page.locator('#frame').getAttribute('src')).includes('duckduckgo.com'), 'non-URL text searches through DuckDuckGo');
  const storedHistory = await page.evaluate(() => localStorage.getItem('cm.proxy.searchHistory.v1'));
  assert.ok(storedHistory && storedHistory.includes('matrix'), 'search query is saved in local search history');
  await page.click('#newBtn');
  await page.waitForFunction(() => document.getElementById('addressInput').value === '' && !document.getElementById('homeHistory').hidden);
  assert.ok((await page.locator('#homeHistory').textContent()).includes('matrix'), 'home page shows search history chips');
  await page.click('#clearHomeHistoryBtn');
  await page.waitForFunction(() => document.getElementById('homeHistory').hidden);
  assert.equal(await page.evaluate(() => localStorage.getItem('cm.proxy.searchHistory.v1')), null, 'clear history removes stored search history');

  // Koma tab creates one lazy same-origin iframe; switching apps keeps a single active frame.
  await page.click('#appTabs [data-app-tab="koma"]');
  await page.waitForFunction(() => document.querySelectorAll('#appPanel .app-frame').length === 1 && document.getElementById('appPanel').classList.contains('show'));
  assert.ok((await page.locator('#appPanel .app-frame').getAttribute('src')).endsWith('/games/koma/index.html'), 'Koma opens in a built-in proxy tab iframe');
  assert.equal(await page.locator('#appTabs [data-app-tab="koma"]').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#appPanelBar').isVisible(), true, 'built-in app tab bar is visible');
  assert.match(await page.locator('#appPanelTitle').textContent(), /Koma/);
  const appBarVisible = await Promise.all(['appReloadBtn', 'appDuplicateBtn', 'appCloseBtn'].map((id) => page.locator('#' + id).isVisible()));
  assert.ok(appBarVisible.every(Boolean), 'app tab Reload, Duplicate and Close controls are visible');
  await page.click('#appReloadBtn');
  await page.waitForFunction(() => { const f = document.querySelector('#appPanel .app-frame'); return f && f.getAttribute('src').endsWith('/games/koma/index.html'); });
  assert.match(await page.locator('#toast').textContent(), /App tab reloaded/);
  assert.equal(await page.locator('#appPanel .app-frame').count(), 1, 'Reload keeps one active app frame');
  await page.click('#appTabs [data-app-tab="anix"]');
  await page.waitForFunction(() => { const f = document.querySelector('#appPanel .app-frame'); return f && f.getAttribute('src').endsWith('/games/anix/index.html'); });
  assert.equal(await page.locator('#appPanel .app-frame').count(), 1, 'only the active app frame is attached');
  await page.click('#appTabs [data-app-tab="games"]');
  await page.waitForFunction(() => { const f = document.querySelector('#appPanel .app-frame'); return f && f.getAttribute('src').includes('../index.html?embedded=1'); });
  assert.equal(await page.locator('#appPanel .app-frame').count(), 1, 'games hub opens as a built-in tab');

  // Xbox tab: honest, non-embedded panel with local capability detection.
  await page.click('#appTabs [data-app-tab="xbox"]');
  await page.waitForFunction(() => document.querySelector('#appPanel .xbox-panel'));
  const xboxText = await page.locator('#appPanel .xbox-panel').textContent();
  assert.ok(xboxText.includes('https://www.xbox.com/play') && /not embedded/i.test(xboxText) && /WebRTC/.test(xboxText) && /not proof/i.test(xboxText), 'Xbox panel states the real embedding/streaming limitation');
  const xboxLink = page.locator('#appPanel .xbox-panel a.cm-btn');
  assert.equal(await xboxLink.getAttribute('href'), 'https://www.xbox.com/play');
  assert.equal(await xboxLink.getAttribute('target'), '_blank');
  assert.ok((await xboxLink.getAttribute('rel') || '').includes('noopener'));
  await page.click('#xboxCheckBtn');
  const capsText = await page.locator('#xboxCapsOut').textContent();
  assert.ok(capsText.includes('WebRTC (RTCPeerConnection)') && capsText.includes('do not prove'), 'Xbox capability check reports real local detection and its limits');
  await page.click('#appCloseBtn');
  await page.waitForFunction(() => !document.getElementById('appPanel').classList.contains('show'));
  assert.equal(await page.locator('#appTabs [data-app-tab="browse"]').getAttribute('aria-selected'), 'true', 'Close on the app bar returns to Browse');

  // Back to browsing keeps the tab UI responsive.
  await page.click('#appTabs [data-app-tab="browse"]');
  await page.waitForFunction(() => !document.getElementById('appPanel').classList.contains('show'));
  assert.equal(await page.locator('#appTabs [data-app-tab="browse"]').getAttribute('aria-selected'), 'true');
  assert.deepEqual(pageErrors, [], 'no uncaught page errors in app tabs/search scenario');
  await context.close();

  // Proxy player mode: minimal full-viewport player chrome with honest route + controls.
  const playerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await playerContext.route('**/api/web**', handleWebRoute);
  const playerPage = await playerContext.newPage();
  const playerErrors = [];
  playerPage.on('pageerror', (err) => playerErrors.push(String((err && err.message) || err)));
  const gameUrl = 'https://example.com/page';
  await playerPage.goto(BASE + PAGE_PATH + '?player=1&url=' + encodeURIComponent(gameUrl) + '&title=' + encodeURIComponent('Example External Game'), { waitUntil: 'domcontentloaded' });
  await playerPage.waitForFunction(() => document.body.classList.contains('player-mode') && document.getElementById('frame').classList.contains('show'), null, { timeout: 10000 });
  assert.equal(await playerPage.locator('#playerTitle').textContent(), 'Example External Game');
  assert.ok((await playerPage.locator('#playerBar').textContent()).includes('Routed through Web Proxy'));
  assert.equal(await playerPage.locator('#playerBar').isVisible(), true, 'player bar is visible');
  assert.equal(await playerPage.locator('.topbar').isVisible(), false, 'normal toolbar is hidden in player mode');
  assert.ok((await playerPage.locator('#frame').getAttribute('src')).includes('/api/web?url=' + encodeURIComponent(gameUrl)), 'external game loads through /api/web inside the player');
  for (const id of ['playerBackBtn', 'playerReloadBtn', 'playerFullscreenBtn', 'playerExitBtn']) assert.equal(await playerPage.locator('#' + id).count(), 1, 'player control #' + id + ' exists');
  const beforeReloadSrc = await playerPage.locator('#frame').getAttribute('src');
  await playerPage.click('#playerReloadBtn');
  await playerPage.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  assert.equal(await playerPage.locator('#frame').getAttribute('src'), beforeReloadSrc, 'Reload keeps the same proxied game destination');
  assert.deepEqual(playerErrors, [], 'no uncaught page errors in player mode');
  await playerContext.close();
}

async function scenarioV9Features(browser) {
  const { context, page, pageErrors } = await newPage(browser, { clipboard: true });
  for (const id of ['stopBtn', 'bookmarkBtn', 'homeDiagnosticsBtn', 'homeAllowlistBtn', 'themeSelect', 'clearBookmarksSettings', 'storageNote', 'diagGroups', 'diagSummary']) {
    assert.equal(await page.locator('#' + id).count(), 1, 'v9 control #' + id + ' exists');
  }

  // Appearance setting persists and applies the explicit theme.
  await openSettings(page);
  assert.ok((await page.locator('#storageNote').textContent()).length > 10, 'storage note explains browser storage state');
  await page.selectOption('#themeSelect', 'dark');
  await page.click('#saveSettingsBtn');
  await page.waitForFunction(() => !document.getElementById('settingsBack').classList.contains('show'));
  assert.equal(await page.getAttribute('html', 'data-theme'), 'dark', 'dark theme is applied');
  assert.match(await page.evaluate(() => localStorage.getItem('cm.proxy.settings.v1')), /"theme":"dark"/);
  const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.equal(darkBg, 'rgb(13, 17, 23)', 'dark theme uses the flat dark surface');

  // Bookmarks: add, persist, show on home, and appear in address-bar suggestions.
  await loadByOmnibox(page, 'https://example.com/bookmarked');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show') && document.getElementById('loader').classList.contains('hidden'));
  await openMenuItem(page, 'bookmarkBtn');
  await page.waitForFunction(() => document.getElementById('toast').textContent === 'Bookmark added');
  assert.equal(await page.getAttribute('#bookmarkBtn', 'aria-pressed'), 'true');
  assert.equal(await page.locator('#bookmarkBtn').textContent(), 'Remove bookmark');
  assert.match(await page.evaluate(() => localStorage.getItem('cm.proxy.bookmarks.v1')), /example\.com\/bookmarked/);
  await page.click('#newBtn');
  await page.waitForFunction(() => document.getElementById('addressInput').value === '' && !document.getElementById('homeBookmarks').hidden);
  assert.ok((await page.locator('#homeBookmarks .home-history-chip').getAttribute('title') || '').includes('https://example.com/bookmarked'), 'home bookmark chip points at the bookmarked URL');
  await page.waitForFunction(() => !document.getElementById('homeRecent').hidden);
  assert.ok((await page.locator('#homeRecentChips .home-history-chip').first().getAttribute('title') || '').includes('https://example.com/bookmarked'), 'home recent chips list recently visited sites');
  assert.ok((await page.locator('#homeRecentChips .home-history-chip').first().textContent()).includes('example.com'), 'home recent chip shows the host label');
  await page.fill('#addressInput', 'example.com/bookmarked');
  await page.waitForSelector('#suggestPanel.show');
  assert.match(await page.locator('#suggestPanel').textContent(), /Bookmarks/);
  await page.press('#addressInput', 'Escape');
  assert.equal(await page.locator('#suggestPanel').evaluate((el) => el.classList.contains('show')), false);

  // Stop loading cancels a slow proxied navigation cleanly and restores Go.
  await context.route('**/api/web**', async (route) => {
    const u = new URL(route.request().url());
    const target = u.searchParams.get('url') || '';
    if (!target.startsWith('https://slow.test/')) return handleWebRoute(route);
    await new Promise((resolve) => setTimeout(resolve, 1600));
    try {
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', headers: baseHeaders(target), body: '<!doctype html><html><body>slow</body></html>' });
    } catch (error) {}
  });
  await loadByOmnibox(page, 'https://slow.test/');
  await page.waitForSelector('#stopBtn:not([hidden])');
  assert.equal(await page.locator('#goBtn').isVisible(), false, 'Go is replaced by Stop while loading');
  assert.equal(await page.locator('#loadSpinner').isVisible(), true, 'address bar shows a loading indicator while loading');
  await page.click('#stopBtn');
  await page.waitForSelector('#proxyErrorCard');
  assert.match(await page.locator('#proxyErrorCard h2').textContent(), /Loading stopped/);
  assert.match(await page.locator('#proxyErrorCard code').textContent(), /LOAD_STOPPED/);
  assert.equal(await page.locator('#stopBtn').isVisible(), false, 'Stop hides after cancellation');
  assert.equal(await page.locator('#goBtn').isVisible(), true, 'Go returns after cancellation');
  assert.equal(await page.locator('#loadSpinner').isVisible(), false, 'address bar loading indicator hides after Stop');
  assert.ok(await page.locator('#progressBar').evaluate((el) => el.classList.contains('hidden')), 'progress hides after Stop');
  assert.deepEqual(pageErrors, [], 'no uncaught page errors in v9 features scenario');
  await context.close();
}

async function scenarioResponsive(browser) {
  const cases = [
    { viewport: { width: 390, height: 844 }, hasTouch: true, name: 'mobile touch' },
    { viewport: { width: 820, height: 1180 }, hasTouch: true, name: 'iPad portrait' },
    { viewport: { width: 800, height: 1280 }, hasTouch: true, name: 'iPad 800x1280' },
    { viewport: { width: 1180, height: 820 }, hasTouch: true, name: 'iPad landscape' }
  ];
  for (const cfg of cases) {
    const viewport = cfg.viewport;
    const { context, page, pageErrors } = await newPage(browser, { viewport, hasTouch: cfg.hasTouch });
    assert.ok(await page.locator('#addressInput').isVisible(), 'address bar is visible at ' + viewport.width + 'px');
    assert.ok(await page.locator('#homeForm').isVisible(), 'home search is visible at ' + viewport.width + 'px');
    assert.ok(await page.locator('#menuBtn').isVisible(), 'More menu button is visible at ' + viewport.width + 'px');
    assert.equal(await page.locator('.topbar .primary-controls button').count(), 6, 'six primary controls exist at ' + viewport.width + 'px');
    await page.click('#menuBtn');
    await page.waitForSelector('#moreMenu:not([hidden])');
    assert.ok(await page.locator('#diagnosticsBtn').isVisible(), 'diagnostics controls are reachable from the More menu at ' + viewport.width + 'px');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('moreMenu').hidden === true);
    assert.ok(await page.locator('#stopBtn').count() === 1 && await page.locator('#bookmarkBtn').count() === 1, 'Stop and bookmark controls exist on ' + cfg.name);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 2, 'no horizontal overflow at ' + viewport.width + 'px (overflow ' + overflow + 'px)');
    await page.click('#newBtn');
    await page.waitForFunction(() => document.querySelectorAll('#pageTabList .page-tab').length === 2);
    const tabsOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(tabsOverflow <= 2, 'new page tab strip does not overflow at ' + viewport.width + 'px (overflow ' + tabsOverflow + 'px)');
    assert.ok(await page.locator('#pageTabList .page-tab').nth(1).isVisible(), 'new page tab is visible at ' + viewport.width + 'px');
    const layout = await page.evaluate(() => {
      const icon = document.querySelector('.primary-controls .icon-btn');
      const input = document.querySelector('#addressInput');
      const styles = Array.from(document.querySelectorAll('style')).map((s) => s.textContent).join('\n');
      return {
        safeAreaCss: styles.includes('env(safe-area-inset-top)') && styles.includes('env(safe-area-inset-bottom)'),
        reducedMotion: styles.includes('prefers-reduced-motion'),
        iconSize: Math.round(icon.getBoundingClientRect().width),
        inputFont: parseFloat(getComputedStyle(input).fontSize),
        appHeightVar: getComputedStyle(document.documentElement).getPropertyValue('--cm-app-height').trim(),
        appRectHeight: Math.round(document.getElementById('appShell').getBoundingClientRect().height),
        viewportHeight: Math.round(window.visualViewport ? window.visualViewport.height : window.innerHeight),
        hasHomeAllowlist: Boolean(document.getElementById('homeAllowlistBtn'))
      };
    });
    assert.equal(layout.safeAreaCss, true, 'safe-area inset CSS is present for ' + cfg.name);
    assert.equal(layout.reducedMotion, true, 'reduced motion support is present');
    assert.ok(layout.iconSize >= 38, 'touch toolbar button is at least 38px at ' + cfg.name + ' (got ' + layout.iconSize + ')');
    if (viewport.width <= 900) assert.ok(layout.inputFont >= 16, 'address input is at least 16px to prevent iOS zoom at ' + cfg.name + ' (got ' + layout.inputFont + ')');
    assert.ok(layout.appHeightVar.length > 0, 'visualViewport height variable is set for ' + cfg.name);
    assert.ok(Math.abs(layout.appRectHeight - layout.viewportHeight) <= 2, 'app shell matches the visual viewport height for ' + cfg.name);
    assert.equal(layout.hasHomeAllowlist, true, 'allowlist action is available on ' + cfg.name);
    // Touch input path: focus the address field, type a URL and submit with Go.
    await page.tap('#addressInput');
    await page.fill('#addressInput', 'https://example.com/touch-' + viewport.width);
    await page.tap('#goBtn');
    await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
    assert.ok((await page.locator('#frame').getAttribute('src')).includes('touch-' + viewport.width), 'touch Go loads the page at ' + cfg.name);
    assert.deepEqual(pageErrors, [], 'no page errors at ' + viewport.width + 'px');
    await context.close();
  }
}

async function scenarioPageTabs(browser) {
  const { context, page, pageErrors } = await newPage(browser);
  const tabCount = () => page.locator('#pageTabList .page-tab').count();
  const frameShown = () => page.waitForFunction(() => document.getElementById('frame').classList.contains('show') && document.getElementById('loader').classList.contains('hidden'));

  await loadByOmnibox(page, 'https://example.com/tab-a');
  await page.waitForFunction(() => document.getElementById('addressInput').value.endsWith('/tab-a'));
  await frameShown();
  await loadByOmnibox(page, 'https://example.com/tab-b');
  await page.waitForFunction(() => document.getElementById('addressInput').value.endsWith('/tab-b'));
  await frameShown();
  assert.equal(await tabCount(), 1, 'first page tab holds the browsing session');

  // New tab starts blank and hides the previous page without leaving a stale frame.
  await page.click('#newBtn');
  await page.waitForFunction(() => document.querySelectorAll('#pageTabList .page-tab').length === 2 && document.getElementById('addressInput').value === '');
  assert.equal(await tabCount(), 2);
  assert.equal(await page.locator('#frame').evaluate((el) => el.classList.contains('show')), false, 'new blank tab hides the page frame');
  assert.equal(await page.locator('#frame').getAttribute('src'), 'about:blank', 'inactive tab frame is released to about:blank');
  assert.equal(await page.locator('#backBtn').isDisabled(), true);
  assert.equal(await page.locator('#forwardBtn').isDisabled(), true);
  assert.ok(await page.locator('#stage').isVisible(), 'new tab shows the home screen');

  // Loading in the new tab keeps the first tab's URL and history intact.
  await loadByOmnibox(page, 'https://example.com/tab-c');
  await page.waitForFunction(() => document.getElementById('addressInput').value.endsWith('/tab-c'));
  await frameShown();
  assert.equal(await tabCount(), 2);
  assert.equal(await page.locator('#pageTabList .page-tab').nth(1).getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#pageTabList .page-tab').nth(0).getAttribute('aria-selected'), 'false');

  // Switch back to the first tab: its own history and current page are restored.
  await page.locator('#pageTabList .page-tab').nth(0).click();
  await page.waitForFunction(() => document.getElementById('addressInput').value.endsWith('/tab-b'));
  await frameShown();
  assert.ok((await page.locator('#frame').getAttribute('src')).includes(encodeURIComponent('https://example.com/tab-b')));
  assert.equal(await page.locator('#backBtn').isDisabled(), false);
  await page.click('#backBtn');
  await page.waitForFunction(() => document.getElementById('addressInput').value.endsWith('/tab-a'));
  await frameShown();
  assert.equal(await page.locator('#forwardBtn').isDisabled(), false);

  // The second tab still has its independent single-entry history.
  await page.locator('#pageTabList .page-tab').nth(1).click();
  await page.waitForFunction(() => document.getElementById('addressInput').value.endsWith('/tab-c'));
  await frameShown();
  assert.equal(await page.locator('#backBtn').isDisabled(), true, 'tab-c keeps its own history');
  assert.equal(await page.locator('#forwardBtn').isDisabled(), true);

  // Duplicate the active tab, then close and restore it.
  await page.click('#duplicateBtn');
  await page.waitForFunction(() => document.querySelectorAll('#pageTabList .page-tab').length === 3 && document.getElementById('addressInput').value.endsWith('/tab-c'));
  assert.equal(await page.locator('#toast').textContent(), 'Tab duplicated');
  await frameShown();
  await page.locator('#pageTabList .page-tab[aria-selected="true"] .page-tab-close').click();
  await page.waitForFunction(() => document.querySelectorAll('#pageTabList .page-tab').length === 2);
  assert.equal(await page.locator('#toast').textContent(), 'Tab closed');
  assert.equal(await page.locator('#restorePageTabBtn').isDisabled(), false, 'closed tab can be restored');
  await openMenuItem(page, 'restorePageTabBtn');
  await page.waitForFunction(() => document.querySelectorAll('#pageTabList .page-tab').length === 3 && document.getElementById('addressInput').value.endsWith('/tab-c'));
  assert.equal(await page.locator('#toast').textContent(), 'Tab restored');
  await frameShown();

  // Per-tab state is bounded and persisted in session storage, and survives a UI reload.
  const stored = JSON.parse(await page.evaluate(() => sessionStorage.getItem('cm.proxy.tabs.v1')));
  assert.equal(stored.tabs.length, 3, 'three tabs persisted');
  assert.ok(stored.tabs.some((tab) => tab.history.some((item) => item.url.endsWith('/tab-a')) && tab.history.some((item) => item.url.endsWith('/tab-b'))), 'first tab history is persisted');
  assert.ok(stored.tabs.some((tab) => tab.history.some((item) => item.url.endsWith('/tab-c'))), 'later tab history is persisted');
  assert.equal(stored.active, stored.tabs[stored.tabs.length - 1].id, 'active tab id is persisted');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#pageTabList .page-tab').length === 3 && document.getElementById('addressInput').value.endsWith('/tab-c'), null, { timeout: 10000 });
  await frameShown();
  assert.equal(await page.locator('#backBtn').isDisabled(), true, 'restored active tab has its saved history index');

  // Keyboard arrow navigation switches tabs without activating the close button.
  await page.locator('#pageTabList .page-tab[aria-selected="true"]').focus();
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.getElementById('addressInput').value.endsWith('/tab-c'));
  assert.equal(await page.locator('#pageTabList .page-tab').nth(1).getAttribute('aria-selected'), 'true', 'ArrowLeft selects the previous page tab');

  assert.deepEqual(pageErrors, [], 'no uncaught page errors in page tabs scenario');
  await context.close();
}

async function main() {
  console.log('Starting local proxy UI test server on ' + BASE + ' …');
  const server = spawn(process.execPath, ['proxy-server.mjs'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1' }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  server.stdout.on('data', (chunk) => { serverLog += String(chunk); });
  server.stderr.on('data', (chunk) => { serverLog += String(chunk); });
  const browser = await chromium.launch();
  try {
    await waitForServer();
    await scenarioControls(browser);
    await scenarioDiagnostics(browser);
    await scenarioCompatibility(browser);
    await scenarioRetest(browser);
    await scenarioShim(browser);
    await scenarioVitePreload(browser);
    await scenarioCanvasFixture(browser);
    await scenarioWarp(browser);
    await scenarioAppsPlayerAndSearch(browser);
    await scenarioV9Features(browser);
    await scenarioPageTabs(browser);
    await scenarioResponsive(browser);
    console.log('Web proxy browser smoke tests passed: minimalist six-control toolbar, More menu, security indicator, history, Refresh single request, copy URL, open original, duplicate/new page tabs, error screens, upstream-vs-proxy errors, clear session, settings, diagnostics table and new component tools, compatibility banner, retest/export/copy/clear/inspect, shim SPA history/anchors/fetch, Vite preload asset routing, HTML5 canvas/WebGL fixture, WebGL/WebRTC/WebSocket capability checks, WARP settings/routing/health/credential isolation, built-in app tabs, proxy player mode, DuckDuckGo suggestions/history, Xbox capability panel and responsive layouts (mocked backend/gateway; live edge checks are separate).');
  } catch (error) {
    console.error('\nWeb proxy browser smoke test failed:', (error && error.stack) || error);
    if (serverLog) console.error('\n--- server log ---\n' + serverLog.slice(-3000));
    process.exitCode = 1;
  } finally {
    try { await browser.close(); } catch (error) {}
    try { server.kill(); } catch (error) {}
  }
}

main();
