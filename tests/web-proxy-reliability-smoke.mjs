import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import http from 'node:http';
import net from 'node:net';
import handler, {
  __setTransportForTests,
  __setDnsLookupForTests,
  __setAgentProviderForGateway,
  __resetProxyInternalState
} from '../netlify/functions/web.mjs';

// Regression tests for Web Proxy 12.0 reliability, compatibility, inspection and safety.
// The normal network is replaced with deterministic mocks. One local socket test at the end
// verifies idle-response cancellation through the real Node transport.
const BASE = 'https://koma-reader-hz.netlify.app/api/web';
const ENV_KEYS = [
  'WEB_PROXY_ENABLED', 'WEB_PROXY_ALLOWED_HOSTS', 'WEB_PROXY_BLOCKED_HOSTS',
  'WEB_PROXY_CONTENT_POLICY', 'WEB_PROXY_BLOCK_ADULT', 'WEB_PROXY_BLOCK_MALICIOUS',
  'WEB_PROXY_BLOCK_DANGEROUS_DOWNLOADS', 'WEB_PROXY_TIMEOUT_MS', 'WEB_PROXY_IDLE_TIMEOUT_MS',
  'WEB_PROXY_MAX_MEDIA_BYTES', 'WEB_PROXY_RATE_LIMIT_PER_MINUTE', 'WEB_PROXY_RATE_LIMIT_BURST'
];

const calls = [];
let dnsCalls = 0;
let varyHits = 0;
let langHits = 0;
let varyStarHits = 0;
let inspectHits = 0;
let inspectSlowActive = 0;
let inspectSlowMax = 0;
let bodyCancelCount = 0;
const MAX_TEST_CHUNKS = 40;

const DNS = {
  'example.com': [{ address: '93.184.216.34', family: 4 }],
  'slowstream.test': [{ address: '93.184.216.50', family: 4 }]
};

const mockDns = async (host) => {
  dnsCalls += 1;
  const records = DNS[host];
  if (!records) throw new Error('ENOTFOUND ' + host);
  return records;
};

const proxied = (target, extra = '') => BASE + '?url=' + encodeURIComponent(target) + extra;
const req = (path, init) => new Request(BASE + path, init);
const htmlSimple = '<!doctype html><html><head><title>Simple page</title><meta name="description" content="A simple page"></head><body><p>Hello</p></body></html>';
const htmlGame = '<!doctype html><html><head><title>Canvas game</title></head><body><canvas id="game"></canvas><script>function loop(){requestAnimationFrame(loop)} loop();</script></body></html>';
const htmlWebgl = '<!doctype html><html><head><title>WebGL cube</title></head><body><canvas id="c"></canvas><script>const gl = document.getElementById("c").getContext("webgl");</script></body></html>';
const htmlWebrtc = '<!doctype html><html><head><title>Call app</title></head><body><script>const pc = new RTCPeerConnection(); navigator.mediaDevices.getUserMedia({video:true});</script></body></html>';
const htmlRestricted = '<!doctype html><html><head><title>Just a moment...</title></head><body><div class="cf-challenge">Complete the captcha to continue</div></body></html>';
const htmlLogin = '<!doctype html><html><head><title>Sign in</title></head><body><form action="/login" method="post"><input type="email" name="email"><input type="password" name="password"></form></body></html>';
const htmlMedia = '<!doctype html><html><head><title>Video page</title></head><body><video controls src="/clip.mp4"></video></body></html>';

const complexHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Demo &amp; Test</title>
<meta name="description" content="Demo description">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta property="og:image" content="/og.png">
<meta property="og:title" content="OG Demo">
<link rel="canonical" href="/canonical">
<link rel="stylesheet" href="/css/a.css"><link rel="stylesheet" href="/css/b.css">
<link rel="manifest" href="/manifest.webmanifest">
<script type="module" src="/js/app.js"></script>
<style>.hero{background:url('/img/hero.png')}</style></head>
<body><main>
<a href="/page/2" rel="next">Next</a><a href="/page/1" rel="prev">Prev</a>
<a href="/about">About the site</a><a href="https://external.test/x">External</a><a href="javascript:void(0)">Skip</a>
<img src="/img/a.png" alt="A"><img data-src="/img/lazy.png" alt="Lazy">
<img srcset="/img/s1.png 1x, /img/s2.png 2x" src="/img/a.png" alt="Responsive">
<form action="/login" method="post"><input type="email" name="email"><input type="password" name="password"><button>Sign in</button></form>
<canvas id="c"></canvas><video controls src="/movie.mp4"><source src="/movie-alt.webm" type="video/webm"></video>
<iframe src="/embed/player"></iframe>
</main><script>
const gl = document.getElementById('c').getContext('webgl');
fetch('/api/items?page=1').then(r => r.json());
const xhr = new XMLHttpRequest(); xhr.open('GET', '/api/xhr');
new WebSocket('wss://example.com/socket');
navigator.serviceWorker.register('/sw.js');
</script></body></html>`;

const complexJs = `// import './comment.js'
const plain = \`import('./plain-template.js') \${value}\`;
const nested = \`result \${import('./inside-template.js')} and \${import.meta.url}\`;
import.meta.url;
export default /}/;
const div = 10 / 2;
const after = import('./after-regex.js');
`;

__setDnsLookupForTests(mockDns);

const mockTransport = async (spec) => {
  const headers = new Headers(spec.headers || {});
  calls.push({ url: spec.url, method: spec.method, headers, body: spec.body, addresses: spec.addresses });
  const url = new URL(spec.url);
  const host = url.hostname;
  const path = url.pathname;

  if (host === 'example.com' && path === '/complex.js') {
    return new Response(complexJs, { status: 200, headers: { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' } });
  }
  if (host === 'example.com' && path === '/inline.html') {
    return new Response(`<!doctype html><html><head>
<style>/* url(/comment.png) */ .a{background:url('/a.png')} .b::after{content:"url(/text.png)"}</style>
<link rel="stylesheet" href="/octet.css"></head><body>
<script type="application/json">{"import":"./data.js"}</script>
<script type="module">'use strict'; import x from './m.js'; const p = import('./lazy-'+id+'.js');</script>
<script>const s = "from './fake.js'"; const y = import('./dyn.js');</script>
</body></html>`, {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'example.com' && path === '/octet.css') {
    return new Response('.x{background:url(\'/img.png\')}\n@import "more.css";', {
      status: 200, headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'example.com' && path === '/font.woff2') {
    return new Response(new Uint8Array([119, 79, 70, 50]), { status: 200, headers: { 'Cache-Control': 'no-store' } });
  }
  if (host === 'example.com' && path === '/worker.js') {
    return new Response("importScripts('./w1.js', './w2.js');\nfetch('./data.json');", {
      status: 200, headers: { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'example.com' && path === '/importmap.html') {
    const map = '{"imports":{"app":"./app.js","vue":"https://cdn.test/vue.js","/lib.js":"/lib.js"},"scopes":{"https://example.com/scope/":{"./x.js":"/y.js"}}}';
    return new Response(`<!doctype html><html><head><script type="importmap">${map}</script><script type="module" src="./app.js"></script></head><body>Map</body></html>`, {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'example.com' && path === '/srcset.html') {
    return new Response('<!doctype html><html><head></head><body><img srcset="https://cdn.test/a,b.png 1x, /c.png 2x, https://cdn.test/d,e.png?x=1,2 400w" src="/plain.png"></body></html>', {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'example.com' && path === '/vary-cache') {
    varyHits += 1;
    const accept = String(headers.get('accept') || '').toLowerCase();
    if (accept.includes('application/json')) {
      return new Response(JSON.stringify({ kind: 'json', hit: varyHits }), {
        status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60', 'Vary': 'Accept' }
      });
    }
    return new Response(`<!doctype html><html><head></head><body>HTML variant ${varyHits}</body></html>`, {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60', 'Vary': 'Accept' }
    });
  }
  if (host === 'example.com' && path === '/lang-cache') {
    langHits += 1;
    const lang = String(headers.get('accept-language') || '').toLowerCase();
    return new Response(`<!doctype html><html lang="${lang.startsWith('fr') ? 'fr' : 'en'}"><head></head><body>Language ${lang.startsWith('fr') ? 'fr' : 'en'} hit ${langHits}</body></html>`, {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60', 'Vary': 'Accept-Language' }
    });
  }
  if (host === 'example.com' && path === '/vary-star') {
    varyStarHits += 1;
    return new Response(`<!doctype html><html><head></head><body>Star ${varyStarHits}</body></html>`, {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60', 'Vary': '*' }
    });
  }
  if (host === 'example.com' && path === '/echo-put') {
    await new Promise((resolve) => setTimeout(resolve, 30));
    return new Response(JSON.stringify({ method: spec.method, body: spec.body ? Buffer.from(spec.body).toString('utf8') : '' }), {
      status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'example.com' && path === '/raw-deflate.html') {
    const body = zlib.deflateRawSync(Buffer.from('<!doctype html><html><head></head><body>Raw deflate <a href="/next">Next</a></body></html>'));
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'deflate', 'Cache-Control': 'no-store' } });
  }
  if (host === 'example.com' && path === '/bad-encoding.html') {
    return new Response(Buffer.from('not really zstd'), { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'zstd' } });
  }
  if (host === 'example.com' && path === '/head-redirect') {
    return new Response(null, { status: 303, headers: { Location: '/head-target' } });
  }
  if (host === 'example.com' && path === '/head-target') {
    return new Response(null, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': '42' } });
  }
  if (host === 'example.com' && path === '/gzip.html') {
    const body = zlib.gzipSync(Buffer.from('<!doctype html><html><head></head><body>Gzip ' + 'x'.repeat(1500) + ' <a href="/next">Next</a></body></html>'));
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store' } });
  }
  if (host === 'example.com' && path === '/huge.png') {
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/png', 'Content-Length': '999999999' } });
  }
  if (host === 'example.com' && path === '/huge.mp4') {
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'video/mp4', 'Content-Length': '2000' } });
  }
  if (host === 'example.com' && path === '/general') {
    return new Response('<!doctype html><html><head><title>General</title></head><body>General site</body></html>', {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'example.com' && path === '/inspect-page.html') {
    inspectHits += 1;
    return new Response(complexHtml, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  if (host === 'example.com' && path === '/simple.html') {
    return new Response(htmlSimple, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (host === 'example.com' && path === '/game.html') {
    return new Response(htmlGame, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (host === 'example.com' && path === '/webgl.html') {
    return new Response(htmlWebgl, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (host === 'example.com' && path === '/webrtc.html') {
    return new Response(htmlWebrtc, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (host === 'example.com' && path === '/restricted.html') {
    return new Response(htmlRestricted, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (host === 'example.com' && path === '/login.html') {
    return new Response(htmlLogin, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (host === 'example.com' && path === '/media.html') {
    return new Response(htmlMedia, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (host === 'example.com' && path === '/data.json') {
    return new Response(JSON.stringify({ title: 'Demo API', items: [{ id: 1 }, { id: 2 }], nested: { ok: true } }), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    });
  }
  if (host === 'example.com' && path === '/inspect-redirect-local') {
    return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/secret' } });
  }
  if (host === 'example.com' && path.startsWith('/inspect-slow-')) {
    inspectSlowActive += 1;
    inspectSlowMax = Math.max(inspectSlowMax, inspectSlowActive);
    await new Promise((resolve) => setTimeout(resolve, 60));
    inspectSlowActive -= 1;
    return new Response(htmlSimple, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (host === 'example.com' && path === '/inspect.png') {
    return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } });
  }
  throw new Error('Unexpected mock transport request: ' + spec.url);
};

function resetAll() {
  for (const key of ENV_KEYS) delete process.env[key];
  __resetProxyInternalState();
  __setTransportForTests(mockTransport);
  __setDnsLookupForTests(mockDns);
  __setAgentProviderForGateway(null);
  calls.length = 0;
  dnsCalls = 0;
}

async function inspect(target) {
  return handler(req('?inspect=1&url=' + encodeURIComponent(target), { headers: { Accept: 'application/json' } }), { ip: '127.0.0.60' });
}

try {
  resetAll();

  // ---------- Health/version and new capability metadata ----------
  const healthRes = await handler(req('?health=1'), { ip: '127.0.0.60' });
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.version, '13.5');
  assert.equal(health.features.inspectionEngine, true);
  assert.equal(health.features.rateLimiting, true);
  assert.equal(health.features.contentNegotiationCache, true);
  assert.equal(health.features.importMapRewrite, true);
  assert.equal(health.features.inlineScriptImportRewrite, true);
  assert.equal(health.features.cssCommentSafeRewrite, true);
  assert.equal(health.features.mimeInference, true);
  assert.equal(health.features.sharedWorkerRewrite, true);
  assert.equal(health.features.shimErrorReporting, true);
  assert.equal(health.features.shimRenderReporting, true);
  assert.equal(health.features.idleTimeout, true);
  assert.equal(health.features.duckDuckGoSuggestions, true);
  assert.ok(health.rateLimit.limitPerMinute > 0);
  assert.equal(health.features.workerWrapper, true, 'the worker wrapper is reported in health');
  assert.ok(health.limitations.some((item) => item.feature === 'workerSubresources' && item.supported === true), 'tested worker wrapper support is reported honestly');
  assert.ok(health.limitations.some((item) => item.feature === 'sharedWorkers' && item.supported === false), 'SharedWorker sandbox limitation is reported honestly');
  assert.ok(health.limitations.some((item) => item.feature === 'geforceNow' && item.supported === false), 'GeForce NOW sandbox limitation is reported honestly');
  assert.ok(health.warp.states.includes('gateway-offline') && health.warp.states.includes('unsupported'), 'WARP states are listed in health');

  // ---------- Web Proxy 12.0 reliability regressions ----------
  const enc = (u) => encodeURIComponent(u);
  resetAll();
  const inlineRes = await handler(req('?url=' + encodeURIComponent('https://example.com/inline.html')), { ip: '127.0.0.60' });
  assert.equal(inlineRes.status, 200);
  const inlineHtml = await inlineRes.text();
  assert.ok(inlineHtml.includes(`import x from '${BASE}?url=${enc('https://example.com/m.js')}'`), 'inline module static import is rewritten through the proxy');
  assert.ok(inlineHtml.includes("'use strict';") && inlineHtml.includes('__cmProxyResolveDynamicImport_12_0'), 'inline module dynamic import gets the v12 resolver helper');
  assert.ok(inlineHtml.includes("'use strict';\nvar __cmProxyResolveDynamicImport_12_0") || inlineHtml.indexOf("'use strict'") < inlineHtml.indexOf('__cmProxyResolveDynamicImport_12_0'), 'helper is inserted after the use strict directive so strict mode stays active');
  assert.ok(inlineHtml.includes(`const y = import('${BASE}?url=${enc('https://example.com/dyn.js')}');`), 'inline classic dynamic import is rewritten');
  assert.ok(inlineHtml.includes("const s = \"from './fake.js'\";"), 'unrelated strings inside inline scripts are not rewritten');
  assert.ok(inlineHtml.includes('{"import":"./data.js"}'), 'application/json script data is not rewritten as JavaScript');
  assert.ok(inlineHtml.includes('/* url(/comment.png) */'), 'CSS comments are not rewritten');
  assert.ok(inlineHtml.includes('content:"url(/text.png)"'), 'CSS string literals are not rewritten');
  assert.ok(inlineHtml.includes(`.a{background:url("${BASE}?url=${enc('https://example.com/a.png')}")}`), 'CSS url() in a style block is rewritten');
  assert.ok(!inlineHtml.includes('cmProxy') || !inlineHtml.includes('comment.png%29'), 'commented CSS URL never becomes a proxy URL');

  const octetRes = await handler(req('?url=' + encodeURIComponent('https://example.com/octet.css')), { ip: '127.0.0.60' });
  assert.equal(octetRes.status, 200);
  assert.match(octetRes.headers.get('content-type') || '', /^text\/css/, 'octet-stream CSS is served as text/css using path inference');
  assert.equal(octetRes.headers.get('x-proxy-mime-source'), 'inferred');
  assert.match(octetRes.headers.get('x-proxy-rewrite') || '', /^css;rewrites=/);
  const octetCss = await octetRes.text();
  assert.ok(octetCss.includes(`url("${BASE}?url=${enc('https://example.com/img.png')}")`), 'inferred CSS rewrites url()');
  assert.ok(octetCss.includes(`@import "${BASE}?url=${enc('https://example.com/more.css')}"`), 'inferred CSS rewrites @import');

  const fontRes = await handler(req('?url=' + encodeURIComponent('https://example.com/font.woff2')), { ip: '127.0.0.60' });
  assert.equal(fontRes.status, 200);
  assert.equal(fontRes.headers.get('content-type'), 'font/woff2', 'missing MIME type is inferred for fonts');
  assert.equal(fontRes.headers.get('x-proxy-mime-source'), 'inferred');

  const workerRes = await handler(req('?url=' + encodeURIComponent('https://example.com/worker.js')), { ip: '127.0.0.60' });
  assert.equal(workerRes.status, 200);
  const workerJs = await workerRes.text();
  assert.ok(workerJs.includes(`importScripts('${BASE}?url=${enc('https://example.com/w1.js')}', '${BASE}?url=${enc('https://example.com/w2.js')}')`), 'every literal importScripts() argument is routed through the proxy');
  assert.ok(workerJs.includes("fetch('./data.json')"), 'worker runtime fetch is left intact (documented worker limitation)');

  const shimRes = await handler(req('?__proxy_shim=1'), { ip: '127.0.0.60' });
  assert.equal(shimRes.status, 200);
  const shimText = await shimRes.text();
  for (const marker of ['ProxiedSharedWorker', 'cm-proxy-error', 'cm-proxy-rendered', 'unhandledrejection']) {
    assert.ok(shimText.includes(marker), 'v11 shim includes ' + marker);
  }

  // ---------- JavaScript template expressions, import.meta.url, regex context ----------
  const complexRes = await handler(req('?url=' + encodeURIComponent('https://example.com/complex.js')), { ip: '127.0.0.60' });
  assert.equal(complexRes.status, 200);
  const complexRewritten = await complexRes.text();
  assert.ok(complexRewritten.includes(`import('${BASE}?url=${enc('https://example.com/inside-template.js')}')`), 'dynamic import inside a template expression is rewritten');
  assert.ok(complexRewritten.includes('import.meta.url') === false, 'import.meta.url is replaced with the upstream module URL');
  assert.ok(complexRewritten.includes('"https://example.com/complex.js"'), 'import.meta.url becomes the final upstream URL');
  assert.ok(complexRewritten.includes("import('./plain-template.js')"), 'static text inside a template literal is not rewritten');
  assert.ok(complexRewritten.includes('export default /}/;'), 'regex literal after export default stays intact');
  assert.ok(complexRewritten.includes(`import('${BASE}?url=${enc('https://example.com/after-regex.js')}')`), 'tokenizer stays aligned after regex literal');
  assert.ok(complexRewritten.includes(`import('${BASE}?url=${enc('https://example.com/inside-template.js')}')`) , 'template expression import rewritten');
  assert.ok(complexRes.headers.get('x-proxy-rewrite') === null || /js/.test(complexRes.headers.get('x-proxy-rewrite') || ''));

  // ---------- Import maps ----------
  const mapRes = await handler(req('?url=' + encodeURIComponent('https://example.com/importmap.html')), { ip: '127.0.0.60' });
  assert.equal(mapRes.status, 200);
  const mapHtml = await mapRes.text();
  const mapMatch = /<script type="importmap">([\s\S]*?)<\/script>/.exec(mapHtml);
  assert.ok(mapMatch, 'import map element remains present');
  const rewrittenMap = JSON.parse(mapMatch[1]);
  assert.equal(rewrittenMap.imports.app, `${BASE}?url=${enc('https://example.com/app.js')}`);
  assert.equal(rewrittenMap.imports.vue, `${BASE}?url=${enc('https://cdn.test/vue.js')}`);
  assert.ok(rewrittenMap.imports[`${BASE}?url=${enc('https://example.com/lib.js')}`], 'URL-like import map key is rewritten to match rewritten import specifiers');
  assert.equal(rewrittenMap.scopes[`${BASE}?url=${enc('https://example.com/scope/')}`][`${BASE}?url=${enc('https://example.com/x.js')}`], `${BASE}?url=${enc('https://example.com/y.js')}`);
  assert.ok(mapHtml.includes(`src="${BASE}?url=${enc('https://example.com/app.js')}"`), 'module script tag is still rewritten');

  // ---------- Srcset with commas inside URLs ----------
  const srcsetRes = await handler(req('?url=' + encodeURIComponent('https://example.com/srcset.html')), { ip: '127.0.0.60' });
  assert.equal(srcsetRes.status, 200);
  const srcsetHtml = await srcsetRes.text();
  assert.ok(srcsetHtml.includes(`srcset="${BASE}?url=${enc('https://cdn.test/a,b.png')} 1x, ${BASE}?url=${enc('https://example.com/c.png')} 2x, ${BASE}?url=${enc('https://cdn.test/d,e.png?x=1,2')} 400w"`), 'comma-containing srcset URLs stay intact');

  // ---------- Cache varies by Accept and Accept-Language; Vary: * is not cached ----------
  resetAll();
  const jsonReq = await handler(req('?url=' + encodeURIComponent('https://example.com/vary-cache') + '&format=json', { headers: { Accept: 'application/json' } }), { ip: '127.0.0.60' });
  assert.equal(jsonReq.status, 200);
  assert.match(jsonReq.headers.get('content-type') || '', /application\/json/);
  assert.deepEqual(await jsonReq.json(), { kind: 'json', hit: 1 });
  const htmlReq = await handler(req('?url=' + encodeURIComponent('https://example.com/vary-cache'), { headers: { Accept: 'text/html' } }), { ip: '127.0.0.60' });
  assert.equal(htmlReq.status, 200);
  assert.match(htmlReq.headers.get('content-type') || '', /text\/html/);
  assert.match(await htmlReq.text(), /HTML variant 2/);
  assert.equal(varyHits, 2, 'different Accept values do not share a cache entry');
  const jsonReqAgain = await handler(req('?url=' + encodeURIComponent('https://example.com/vary-cache') + '&format=json', { headers: { Accept: 'application/json' } }), { ip: '127.0.0.60' });
  assert.equal(jsonReqAgain.headers.get('x-proxy-cache'), 'HIT');
  assert.deepEqual(await jsonReqAgain.json(), { kind: 'json', hit: 1 });

  const frRes = await handler(req('?url=' + encodeURIComponent('https://example.com/lang-cache'), { headers: { 'Accept-Language': 'fr-FR,fr;q=0.9' } }), { ip: '127.0.0.60' });
  assert.equal(frRes.status, 200);
  assert.match(await frRes.text(), /Language fr hit 1/);
  const enRes = await handler(req('?url=' + encodeURIComponent('https://example.com/lang-cache'), { headers: { 'Accept-Language': 'en-US,en;q=0.9' } }), { ip: '127.0.0.60' });
  assert.equal(enRes.status, 200);
  assert.match(await enRes.text(), /Language en hit 2/);
  assert.equal(langHits, 2, 'different Accept-Language values do not share a cache entry');

  const starA = await handler(req('?url=' + encodeURIComponent('https://example.com/vary-star')), { ip: '127.0.0.60' });
  assert.equal(starA.status, 200);
  assert.match(await starA.text(), /Star 1/);
  const starB = await handler(req('?url=' + encodeURIComponent('https://example.com/vary-star')), { ip: '127.0.0.60' });
  assert.equal(starB.status, 200);
  assert.match(await starB.text(), /Star 2/);
  assert.equal(varyStarHits, 2, 'Vary: * responses are never reused from cache');

  // ---------- Only safe GET/HEAD requests are deduplicated ----------
  resetAll();
  const [putA, putB] = await Promise.all([
    handler(new Request(proxied('https://example.com/echo-put') + '&format=json', { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'put-one' }), { ip: '127.0.0.60' }),
    handler(new Request(proxied('https://example.com/echo-put') + '&format=json', { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'put-two' }), { ip: '127.0.0.60' })
  ]);
  assert.equal(putA.status, 200);
  assert.equal(putB.status, 200);
  assert.deepEqual(await putA.json(), { method: 'PUT', body: 'put-one' });
  assert.deepEqual(await putB.json(), { method: 'PUT', body: 'put-two' }, 'concurrent PUT requests with different bodies must not share a response');

  // ---------- Raw deflate and unsupported encoding ----------
  resetAll();
  const deflateRes = await handler(req('?url=' + encodeURIComponent('https://example.com/raw-deflate.html')), { ip: '127.0.0.60' });
  assert.equal(deflateRes.status, 200);
  const deflateHtml = await deflateRes.text();
  assert.ok(deflateHtml.includes('Raw deflate'));
  assert.ok(deflateHtml.includes(`/api/web?url=${enc('https://example.com/next')}`));
  const badEncodingRes = await handler(req('?url=' + encodeURIComponent('https://example.com/bad-encoding.html') + '&format=json'), { ip: '127.0.0.60' });
  assert.equal(badEncodingRes.status, 502);
  assert.equal((await badEncodingRes.json()).code, 'BAD_ENCODING');

  // ---------- HEAD 303 redirects stay HEAD ----------
  resetAll();
  const headRedirect = await handler(new Request(proxied('https://example.com/head-redirect'), { method: 'HEAD' }), { ip: '127.0.0.60' });
  assert.equal(headRedirect.status, 200);
  assert.equal(await headRedirect.text(), '');
  assert.equal(calls[0].method, 'HEAD');
  assert.equal(calls[1].url, 'https://example.com/head-target');
  assert.equal(calls[1].method, 'HEAD', 'HEAD must not be converted to GET by a 303 redirect');

  // ---------- Compression negotiation honours q=0 ----------
  resetAll();
  const qZero = await handler(req('?url=' + encodeURIComponent('https://example.com/gzip.html'), { headers: { 'Accept-Encoding': 'gzip;q=0, identity' } }), { ip: '127.0.0.60' });
  assert.equal(qZero.status, 200);
  assert.equal(qZero.headers.get('content-encoding'), null, 'gzip;q=0 must disable gzip output');

  // ---------- Streaming request and response size limits ----------
  resetAll();
  let streamCancelled = false;
  let sent = 0;
  const bodyStream = new ReadableStream({
    pull(controller) {
      if (sent >= MAX_TEST_CHUNKS) { controller.close(); return; }
      sent += 1;
      controller.enqueue(new Uint8Array(64 * 1024));
    },
    cancel() { streamCancelled = true; bodyCancelCount += 1; }
  });
  const tooLargeReq = await handler(new Request(proxied('https://example.com/echo-put') + '&format=json', {
    method: 'POST', body: bodyStream, duplex: 'half', headers: { 'Content-Type': 'application/octet-stream' }
  }), { ip: '127.0.0.60' });
  assert.equal(tooLargeReq.status, 413);
  assert.equal((await tooLargeReq.json()).code, 'REQUEST_TOO_LARGE');
  assert.ok(sent <= 24, 'the proxy stops reading shortly after the 1 MB body limit (read ' + sent + ' chunks)');
  assert.equal(streamCancelled, true, 'large request streams are cancelled instead of buffered to completion');
  assert.equal(calls.length, 0, 'oversized request bodies are rejected before contacting upstream');

  const hugeImage = await handler(req('?url=' + encodeURIComponent('https://example.com/huge.png') + '&format=json'), { ip: '127.0.0.60' });
  assert.equal(hugeImage.status, 502);
  assert.equal((await hugeImage.json()).code, 'TOO_LARGE', 'declared oversized image responses are rejected before streaming');

  process.env.WEB_PROXY_MAX_MEDIA_BYTES = '1000';
  const hugeMedia = await handler(req('?url=' + encodeURIComponent('https://example.com/huge.mp4') + '&format=json'), { ip: '127.0.0.60' });
  assert.equal(hugeMedia.status, 502);
  assert.equal((await hugeMedia.json()).code, 'TOO_LARGE', 'media responses also honour a configured size limit');
  delete process.env.WEB_PROXY_MAX_MEDIA_BYTES;

  // ---------- Scraping/inspection engine ----------
  resetAll();
  const inspectRes = await inspect('https://example.com/inspect-page.html');
  assert.equal(inspectRes.status, 200);
  assert.equal(inspectRes.headers.get('x-inspect-cache'), 'MISS');
  const page = await inspectRes.json();
  assert.equal(page.ok, true);
  assert.equal(page.kind, 'html');
  assert.equal(page.status, 200);
  assert.equal(page.cached, false);
  assert.equal(page.metadata.title, 'Demo & Test');
  assert.equal(page.metadata.description, 'Demo description');
  assert.equal(page.metadata.language, 'en');
  assert.equal(page.metadata.canonical, 'https://example.com/canonical');
  assert.equal(page.metadata.openGraph.image, 'https://example.com/og.png');
  assert.equal(page.metadata.openGraph.title, 'OG Demo');
  assert.equal(page.metadata.manifest, 'https://example.com/manifest.webmanifest');
  assert.equal(page.metadata.charset, 'utf-8');
  assert.equal(page.resources.images.length >= 4, true);
  const imageUrls = page.resources.images.map((i) => i.url);
  for (const expectedUrl of ['https://example.com/img/a.png', 'https://example.com/img/lazy.png', 'https://example.com/img/s1.png', 'https://example.com/img/s2.png']) {
    assert.ok(imageUrls.includes(expectedUrl), 'inspection discovers image ' + expectedUrl);
  }
  assert.ok(page.resources.stylesheets.some((s) => s.url === 'https://example.com/css/a.css'));
  assert.ok(page.resources.stylesheets.some((s) => s.url === 'https://example.com/css/b.css'));
  assert.ok(page.resources.scripts.some((s) => s.url === 'https://example.com/js/app.js' && s.module === true));
  assert.ok(page.resources.links.some((l) => l.url === 'https://example.com/about' && l.internal === true));
  assert.ok(page.resources.links.some((l) => l.url === 'https://external.test/x' && l.internal === false));
  assert.ok(!page.resources.links.some((l) => /^javascript:/i.test(l.url)));
  assert.equal(page.pagination.next, 'https://example.com/page/2');
  assert.equal(page.pagination.prev, 'https://example.com/page/1');
  assert.equal(page.resources.media.some((m) => m.url === 'https://example.com/movie.mp4'), true);
  assert.equal(page.resources.media.some((m) => m.url === 'https://example.com/movie-alt.webm'), true);
  assert.equal(page.resources.iframes.some((i) => i.url === 'https://example.com/embed/player'), true);
  assert.equal(page.resources.forms.some((f) => f.action === 'https://example.com/login' && f.login === true && f.passwordFields === 1), true);
  assert.ok(page.resources.jsonEndpoints.includes('https://example.com/api/items?page=1'));
  assert.equal(page.analysis.hasWebGL, true);
  assert.equal(page.analysis.hasWebSocket, true);
  assert.equal(page.analysis.hasServiceWorker, true);
  assert.equal(page.analysis.hasCanvas, true);
  assert.equal(page.analysis.hasPasswordField, true);
  assert.equal(page.analysis.moduleScripts >= 1, true);
  assert.equal(page.compatibility.primary, 'websocket');
  assert.equal(page.compatibility.status, 'limited');
  for (const cat of ['websocket', 'webgl-game', 'html5-game', 'api-driven', 'auth-dependent']) {
    assert.ok(page.compatibility.categories.includes(cat), 'complex page classified as ' + cat);
  }
  assert.ok(page.compatibility.limitations.some((line) => /WebSocket/i.test(line)));
  assert.ok(page.timing && typeof page.timing.totalMs === 'number');
  assert.ok(Array.isArray(page.dns.addresses) && page.dns.addresses[0].address === '93.184.216.34');
  assert.equal(calls.filter((c) => c.url === 'https://example.com/inspect-page.html').length, 1);

  const inspectCached = await inspect('https://example.com/inspect-page.html');
  assert.equal(inspectCached.status, 200);
  assert.equal(inspectCached.headers.get('x-inspect-cache'), 'HIT');
  const cachedPage = await inspectCached.json();
  assert.equal(cachedPage.cached, true);
  assert.equal(calls.filter((c) => c.url === 'https://example.com/inspect-page.html').length, 1, 'inspection cache avoids a second upstream request');

  // Categories
  const simple = await (await inspect('https://example.com/simple.html')).json();
  assert.equal(simple.compatibility.primary, 'standard-html');
  assert.equal(simple.compatibility.status, 'supported');
  assert.equal(simple.compatibility.limitations.length, 0);
  const game = await (await inspect('https://example.com/game.html')).json();
  assert.equal(game.compatibility.primary, 'html5-game');
  assert.ok(game.compatibility.categories.includes('html5-game'));
  assert.notEqual(game.compatibility.primary, 'webgl-game');
  const webgl = await (await inspect('https://example.com/webgl.html')).json();
  assert.equal(webgl.compatibility.primary, 'webgl-game');
  assert.ok(webgl.compatibility.categories.includes('webgl-game'));
  const webrtc = await (await inspect('https://example.com/webrtc.html')).json();
  assert.equal(webrtc.compatibility.primary, 'webrtc');
  assert.equal(webrtc.compatibility.status, 'limited');
  assert.ok(webrtc.compatibility.limitations.some((line) => /WebRTC/i.test(line)));
  const restricted = await (await inspect('https://example.com/restricted.html')).json();
  assert.equal(restricted.compatibility.primary, 'restricted');
  assert.equal(restricted.compatibility.status, 'unsupported');
  assert.ok(restricted.compatibility.limitations.some((line) => /does not bypass/i.test(line)));
  const loginPage = await (await inspect('https://example.com/login.html')).json();
  assert.equal(loginPage.compatibility.primary, 'auth-dependent');
  assert.equal(loginPage.compatibility.status, 'limited');
  const mediaPage = await (await inspect('https://example.com/media.html')).json();
  assert.equal(mediaPage.compatibility.primary, 'media');
  assert.ok(mediaPage.compatibility.categories.includes('media'));

  const jsonInspect = await inspect('https://example.com/data.json');
  assert.equal(jsonInspect.status, 200);
  const jsonPage = await jsonInspect.json();
  assert.equal(jsonPage.kind, 'json');
  assert.equal(jsonPage.compatibility.primary, 'api-driven');
  assert.equal(jsonPage.json.type, 'object');
  assert.ok(jsonPage.json.keys.includes('title'));
  assert.ok(jsonPage.json.sample.title === 'Demo API');
  assert.ok(Array.isArray(jsonPage.json.sample.items));

  const imageInspect = await inspect('https://example.com/inspect.png');
  assert.equal(imageInspect.status, 200);
  const imagePage = await imageInspect.json();
  assert.equal(imagePage.kind, 'resource');
  assert.equal(imagePage.mime, 'image/png');
  assert.equal(imagePage.compatibility, null);

  // SSRF / policy checks apply before inspection fetch.
  const beforeBlocked = calls.length;
  const blockedInspect = await inspect('http://127.0.0.1/');
  assert.equal(blockedInspect.status, 403);
  assert.equal((await blockedInspect.json()).code, 'PRIVATE_IP');
  const blockedRedirectInspect = await inspect('https://example.com/inspect-redirect-local');
  assert.equal(blockedRedirectInspect.status, 403);
  assert.equal((await blockedRedirectInspect.json()).code, 'PRIVATE_IP');
  assert.equal(calls.length, beforeBlocked + 1, 'the blocked redirect target is never fetched');
  const missingInspect = await handler(req('?inspect=1', { headers: { Accept: 'application/json' } }), { ip: '127.0.0.60' });
  assert.equal(missingInspect.status, 400);
  assert.equal((await missingInspect.json()).code, 'MISSING_URL');
  const badMethodInspect = await handler(new Request(BASE + '?inspect=1&url=https%3A%2F%2Fexample.com%2Fsimple.html', { method: 'POST' }), { ip: '127.0.0.60' });
  assert.equal(badMethodInspect.status, 405);

  // Bounded concurrency: no more than 3 inspection fetches at once.
  resetAll();
  inspectSlowActive = 0;
  inspectSlowMax = 0;
  const slowResults = await Promise.all([1, 2, 3, 4].map((n) => inspect(`https://example.com/inspect-slow-${n}`)));
  for (const res of slowResults) assert.equal(res.status, 200);
  assert.ok(inspectSlowMax <= 3, 'inspection concurrency is capped at 3, saw ' + inspectSlowMax);
  assert.ok(inspectSlowMax >= 2, 'inspection requests run concurrently up to the cap');

  // ---------- Rate limiting ----------
  resetAll();
  process.env.WEB_PROXY_RATE_LIMIT_PER_MINUTE = '6';
  process.env.WEB_PROXY_RATE_LIMIT_BURST = '2';
  __resetProxyInternalState();
  const limitedHealth = await (await handler(req('?health=1'), { ip: '127.0.0.77' })).json();
  assert.equal(limitedHealth.rateLimit.limitPerMinute, 6);
  const r1 = await handler(req('?url=' + encodeURIComponent('https://example.com/general')), { ip: '127.0.0.77' });
  const r2 = await handler(req('?url=' + encodeURIComponent('https://example.com/general')), { ip: '127.0.0.77' });
  const callsBeforeLimit = calls.length;
  const r3 = await handler(req('?url=' + encodeURIComponent('https://example.com/general') + '&format=json'), { ip: '127.0.0.77' });
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r3.status, 429);
  assert.equal(r3.headers.get('x-proxy-error-code'), 'RATE_LIMITED');
  assert.ok(Number(r3.headers.get('retry-after')) >= 1);
  assert.equal((await r3.json()).code, 'RATE_LIMITED');
  assert.equal(calls.length, callsBeforeLimit, 'rate-limited requests do not contact upstream');
  const otherIp = await handler(req('?url=' + encodeURIComponent('https://example.com/general')), { ip: '127.0.0.78' });
  assert.equal(otherIp.status, 200, 'rate limiting is per client IP');

  console.log('Web proxy reliability tests passed: health metadata, inline module/classic import rewrite, importScripts, CSS comment/string safety, MIME inference, JS templates/import.meta/import maps, srcset commas, cache variation, safe dedupe, raw deflate, HEAD 303, q=0 compression, body/stream limits, inspection/scraping engine, compatibility classification, concurrency and rate limiting.');
} finally {
  __setTransportForTests(null);
  __setAgentProviderForGateway(null);
  __setDnsLookupForTests(null);
  for (const key of ENV_KEYS) delete process.env[key];
}

// ---------- Real Node transport: stalled response body timeout ----------
async function testIdleBodyTimeout() {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': '1000' });
    response.write('<!doctype html><html><head></head><body>partial');
    // Intentionally never end the response.
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const localAgent = new http.Agent({ keepAlive: false });
  localAgent.createConnection = function createConnection() {
    return net.connect(port, '127.0.0.1');
  };
  __resetProxyInternalState();
  __setTransportForTests(null);
  __setDnsLookupForTests(async (host) => {
    if (host === 'slowstream.test') return [{ address: '93.184.216.50', family: 4 }];
    throw new Error('ENOTFOUND ' + host);
  });
  __setAgentProviderForGateway((kind) => (kind === 'http' ? localAgent : null));
  process.env.WEB_PROXY_IDLE_TIMEOUT_MS = '250';
  let result;
  try {
    result = await Promise.race([
      handler(req('?url=' + encodeURIComponent('http://slowstream.test/stall') + '&format=json'), { ip: '127.0.0.61' }),
      new Promise((resolve) => setTimeout(() => resolve({ status: 599, code: 'TEST_HANG' }), 2200))
    ]);
  } finally {
    delete process.env.WEB_PROXY_IDLE_TIMEOUT_MS;
    try { server.closeAllConnections(); } catch {}
    await new Promise((resolve) => server.close(resolve));
    localAgent.destroy();
    __setAgentProviderForGateway(null);
    __setDnsLookupForTests(null);
    __resetProxyInternalState();
  }
  assert.equal(result.status, 504, 'a stalled upstream response body must time out with 504');
  assert.equal((await result.json()).code, 'TIMEOUT');
}

await testIdleBodyTimeout();
console.log('Web proxy idle-body timeout test passed.');
