import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import handler, {
  __setTransportForTests,
  __setDnsLookupForTests,
  __resetProxyInternalState
} from '../netlify/functions/web.mjs';

// Offline tests for the Web Proxy 12.0 backend. No real network or DNS requests are made:
// the network transport and DNS lookup are replaced with deterministic mocks.
const REAL_FETCH = globalThis.fetch.bind(globalThis);
const suggestFetchLog = [];
globalThis.fetch = async (url, init) => {
  const target = String(url);
  if (target.startsWith('https://duckduckgo.com/ac/')) {
    suggestFetchLog.push({ url: target, method: (init && init.method) || 'GET', headers: init && init.headers });
    return new Response(JSON.stringify([
      { phrase: 'web dev' }, { phrase: 'web development' }, { phrase: 'web dev' }, { phrase: 'x'.repeat(150) }
    ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  throw new Error('Unexpected global fetch in offline test: ' + target);
};
const BASE = 'https://koma-reader-hz.netlify.app/api/web';
const ENV_KEYS = ['WEB_PROXY_ENABLED', 'WEB_PROXY_ALLOWED_HOSTS', 'WEB_PROXY_BLOCKED_HOSTS', 'WEB_PROXY_CONTENT_POLICY', 'WEB_PROXY_BLOCK_ADULT', 'WEB_PROXY_BLOCK_MALICIOUS', 'WEB_PROXY_BLOCK_DANGEROUS_DOWNLOADS'];

const calls = [];
let dnsCalls = 0;
let flakyHits = 0;
let cacheableHits = 0;
let dedupeHits = 0;

const DNS = {
  'example.com': [{ address: '93.184.216.34', family: 4 }],
  'www.example.org': [{ address: '93.184.216.35', family: 4 }],
  'archive.org': [{ address: '93.184.216.36', family: 4 }],
  'cinesrc.st': [{ address: '93.184.216.37', family: 4 }],
  'vidsrc.ir': [{ address: '93.184.216.38', family: 4 }],
  'evil.example': [{ address: '93.184.216.39', family: 4 }],
  'tls.example': [{ address: '93.184.216.43', family: 4 }],
  'xn--bcher-kva.example': [{ address: '93.184.216.40', family: 4 }],
  'onlyfans.com': [{ address: '93.184.216.41', family: 4 }],
  'blocked.example': [{ address: '93.184.216.42', family: 4 }],
  'rebind.test': [{ address: '127.0.0.1', family: 4 }],
  'mixed.test': [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }]
};

__setDnsLookupForTests(async (host) => {
  dnsCalls += 1;
  const records = DNS[host];
  if (!records) throw new Error('ENOTFOUND ' + host);
  return records;
});

const htmlFixture = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="frame-ancestors 'none'"><meta http-equiv="refresh" content="0; url=/next"><link rel="stylesheet" href="/style.css" integrity="sha256-abc"><style>.x{background:url(img/x.png)}</style></head>
<body><a href="/next?a=1&amp;b=2">Next</a><img src="pic.png" srcset="a.png 1x, b.png 2x"><img data-srcset="lazy-a.png 1x, lazy-b.png 2x" data-src="lazy.png"><a href="#top">Top</a><a href="javascript:alert(1)">Bad</a>
<div style="mask-image:url(&quot;/bg.png&quot;)"></div>
<form action="/search" method="get"><input name="q"></form>
<form action="/post" method="post"><input name="q"></form>
<script src="app.js"></script><script>var fake = '<a href="/inside-script">x</a>'; var s = "from './not-js.js'";</script></body></html>`;

const jsFixture = `// import './comment.js'
const s = "from './string.js'";
const re = /from '.\\/regex.js'/g;
const t = \`import("./template.js")\`;
import { a } from './mod.js';
export * from "./other.js";
const lazy = import('../dyn.js');
import './side.js';
`;

__setTransportForTests(async (spec) => {
  const headers = new Headers(spec.headers || {});
  calls.push({ url: spec.url, method: spec.method, headers, body: spec.body, addresses: spec.addresses });
  const url = new URL(spec.url);
  const host = url.hostname;
  const path = url.pathname;

  if (host === 'example.com' && path === '/start') {
    return new Response(null, { status: 302, headers: { Location: 'https://www.example.org/final/page' } });
  }
  if (host === 'example.com' && path === '/redirect-ok') {
    return new Response(null, { status: 301, headers: { Location: '/general' } });
  }
  if (host === 'example.com' && path === '/redirect-evil') {
    return new Response(null, { status: 302, headers: { Location: 'https://evil.example/secret' } });
  }
  if (host === 'example.com' && path === '/redirect-local') {
    return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/secret' } });
  }
  if (host === 'example.com' && path === '/redirect-adult') {
    return new Response(null, { status: 302, headers: { Location: 'https://pornhub.com/' } });
  }
  if (host === 'www.example.org' && path === '/final/page') {
    return new Response(htmlFixture, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'www.example.org' && path === '/search') {
    return new Response(JSON.stringify({ path, params: Object.fromEntries(url.searchParams.entries()) }), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    });
  }
  if (host === 'example.com' && path === '/general') {
    return new Response('<!doctype html><html><head><title>General</title></head><body><h1>General site works</h1></body></html>', {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'xn--bcher-kva.example' && path === '/') {
    return new Response('<!doctype html><html><head></head><body>IDN site</body></html>', {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'onlyfans.com' && path === '/') {
    return new Response('<!doctype html><html><head></head><body>Policy off test</body></html>', {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'example.com' && path === '/style.css') {
    return new Response('.a{background:url("img/a.png")} @import "/more.css"; .b{mask:url(&quot;x.svg&quot;)}', {
      status: 200, headers: { 'Content-Type': 'text/css' }
    });
  }
  if (host === 'example.com' && path === '/app.js') {
    return new Response(jsFixture, { status: 200, headers: { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' } });
  }
  if (host === 'example.com' && path === '/dynamic.js') {
    return new Response("const a = import('./lazy-' + name + '.js');\nconst b = import(`./tpl-${id}.js`, { with: { type: 'javascript' } });\nconst c = import('./plain.js');\n", { status: 200, headers: { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' } });
  }
  if (host === 'tls.example' && path === '/') {
    throw Object.assign(new Error('certificate has expired'), { code: 'CERT_HAS_EXPIRED' });
  }
  if (host === 'example.com' && path === '/photo.jpg') {
    return new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200, headers: { 'Content-Type': 'image/jpeg' }
    });
  }
  if (host === 'example.com' && path === '/echo') {
    return new Response(JSON.stringify({
      method: spec.method,
      body: spec.body ? Buffer.from(spec.body).toString('utf8') : '',
      headers: Object.fromEntries(headers.entries())
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (host === 'example.com' && path === '/api.json') {
    return new Response(JSON.stringify({ ok: true, items: [1, 2, 3] }), {
      status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }
  if (host === 'example.com' && path === '/cacheable.html') {
    cacheableHits += 1;
    return new Response(`<!doctype html><html><head></head><body>cache hit ${cacheableHits} <a href="/next">Next</a></body></html>`, {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=60' }
    });
  }
  if (host === 'example.com' && path === '/slow.json') {
    dedupeHits += 1;
    await new Promise((resolve) => setTimeout(resolve, 30));
    return new Response(JSON.stringify({ dedupe: dedupeHits }), {
      status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'example.com' && path === '/gzip.html') {
    const body = zlib.gzipSync(Buffer.from('<!doctype html><html><head></head><body>Compressed ' + 'x'.repeat(1500) + ' <a href="/next">Next</a></body></html>'));
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store' } });
  }
  if (host === 'example.com' && path === '/latin.html') {
    return new Response(Buffer.from('<html><head></head><body>caf\xe9 <a href="/x">x</a></body></html>', 'latin1'), {
      status: 200, headers: { 'Content-Type': 'text/html; charset=iso-8859-1', 'Cache-Control': 'no-store' }
    });
  }
  if (host === 'example.com' && path === '/head') {
    return new Response(null, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': '1234' } });
  }
  if (host === 'example.com' && path === '/notfound') {
    return new Response('<!doctype html><html><head></head><body>Upstream missing page</body></html>', {
      status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });
  }
  if (host === 'example.com' && path === '/setup.exe') {
    return new Response(new Uint8Array([77, 90]), { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
  }
  if (host === 'example.com' && path === '/danger') {
    return new Response(new Uint8Array([77, 90]), { status: 200, headers: { 'Content-Type': 'application/x-msdownload' } });
  }
  if (host === 'example.com' && path === '/clip.mp4') {
    const range = headers.get('range');
    if (range) {
      return new Response(new Uint8Array([0, 1, 2, 3]), {
        status: 206,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Range': 'bytes 0-3/40000000',
          'Accept-Ranges': 'bytes',
          'Content-Length': '4'
        }
      });
    }
    return new Response(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]), {
      status: 200,
      headers: { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': '40000000' }
    });
  }
  if (host === 'example.com' && path === '/flaky') {
    flakyHits += 1;
    if (flakyHits === 1) return new Response('busy', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    return new Response(JSON.stringify({ recovered: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (host === 'example.com' && path === '/timeout') {
    throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  }
  if (host === 'archive.org' && path === '/probe') {
    return new Response(JSON.stringify({ response: { numFound: 1, docs: [{ identifier: 'demo' }] } }), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    });
  }
  if (host === 'cinesrc.st' && path === '/embed/movie/603') {
    return new Response(null, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (host === 'vidsrc.ir' && path === '/embed/movie/603') {
    return new Response('upstream blocked', { status: 403, headers: { 'Content-Type': 'text/plain' } });
  }
  throw new Error('Unexpected transport request in test: ' + spec.url);
});

function resetEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}
function resetAll() {
  resetEnv();
  __resetProxyInternalState();
  __setDnsLookupForTests(async (host) => {
    dnsCalls += 1;
    const records = DNS[host];
    if (!records) throw new Error('ENOTFOUND ' + host);
    return records;
  });
}
const req = (path, init) => new Request(BASE + path, init);
const proxy = (target, extra = '') => BASE + '?url=' + encodeURIComponent(target) + extra;

try {
  resetAll();

  // ---------- Health ----------
  const health = await handler(req('?health=1'), { ip: '127.0.0.50' });
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.version, '13.6');
  assert.equal(healthBody.policy.mode, 'general');
  assert.equal(healthBody.policy.blockAdult, true);
  assert.equal(healthBody.policy.blockMalicious, true);
  assert.equal(healthBody.policy.blockDangerousDownloads, true);
  assert.equal(healthBody.allowlist.custom, false);
  assert.ok(healthBody.allowlist.hosts.includes('archive.org'));
  for (const host of ['cinesrc.st', 'vidsrc.ir', 'vidsrc2.ru', 'vidsrc.sh']) {
    assert.ok(healthBody.allowlist.hosts.includes(host), `built-in allowlist includes ${host} for provider availability checks`);
  }
  assert.equal(healthBody.features.generalWebsites, true);
  assert.equal(healthBody.features.streamingMedia, true);
  assert.equal(healthBody.features.streamingBinary, true);
  assert.equal(healthBody.features.dnsPinning, true);
  assert.equal(healthBody.features.responseCache, true);
  assert.equal(healthBody.features.requestDeduplication, true);
  assert.equal(healthBody.features.gzipCompression, true);
  assert.equal(healthBody.features.cookieJar, false);
  assert.ok(healthBody.deployment.note.includes('Netlify'));
  assert.ok(healthBody.limits.responseCacheMaxBytes > 0);
  assert.equal(healthBody.features.duckDuckGoSuggestions, true);
  assert.equal(healthBody.features.tlsErrorClassification, true);
  assert.equal(healthBody.features.dynamicImportRewrite, true);
  assert.equal(healthBody.features.workerRewrite, true);
  assert.equal(healthBody.features.eventSourceRewrite, true);
  assert.equal(healthBody.features.lazySrcsetRewrite, true);
  assert.ok(Array.isArray(healthBody.limitations) && healthBody.limitations.some((item) => item.feature === 'schoolNetworkBypass' && item.supported === false), 'health honestly reports that school network controls are not bypassed');
  assert.ok(healthBody.limits.suggestCacheEntries > 0);

  // ---------- DuckDuckGo autocomplete endpoint (fixed host, cached, bounded) ----------
  const suggestBefore = suggestFetchLog.length;
  const sug = await handler(req('?suggest=1&q=web%20dev'), { ip: '127.0.0.50' });
  assert.equal(sug.status, 200);
  assert.equal(sug.headers.get('x-proxy-cache'), 'MISS');
  const sugBody = await sug.json();
  assert.equal(sugBody.ok, true);
  assert.equal(sugBody.query, 'web dev');
  assert.deepEqual(sugBody.suggestions, ['web dev', 'web development']);
  assert.equal(sug.fetchSequence, undefined);
  assert.equal(suggestFetchLog.length - suggestBefore, 1, 'first suggestion request calls DuckDuckGo once');
  assert.ok(suggestFetchLog[suggestFetchLog.length - 1].url.startsWith('https://duckduckgo.com/ac/?q=web%20dev'), 'fixed DuckDuckGo autocomplete host and encoded query');
  const sugCached = await handler(req('?suggest=1&q=web%20dev'), { ip: '127.0.0.50' });
  assert.equal(sugCached.headers.get('x-proxy-cache'), 'HIT');
  assert.equal(suggestFetchLog.length - suggestBefore, 1, 'cached suggestion response avoids a second upstream request');
  const sugMissing = await handler(req('?suggest=1'), { ip: '127.0.0.50' });
  assert.equal(sugMissing.status, 400);
  assert.equal((await sugMissing.json()).code, 'MISSING_QUERY');
  const sugPost = await handler(req('?suggest=1&q=test', { method: 'POST' }), { ip: '127.0.0.50' });
  assert.equal(sugPost.status, 405);
  const longQuery = 'a'.repeat(200);
  const sugLong = await handler(req('?suggest=1&q=' + longQuery), { ip: '127.0.0.50' });
  assert.equal(sugLong.status, 200);
  assert.equal((await sugLong.json()).query.length, 80, 'suggestion query is capped at 80 characters');

  // ---------- CORS preflight reflects origins/headers safely ----------
  const optPlain = await handler(req('', { method: 'OPTIONS' }), { ip: '127.0.0.50' });
  assert.equal(optPlain.status, 204);
  assert.equal(optPlain.headers.get('access-control-allow-origin'), '*');
  assert.equal(optPlain.headers.get('access-control-allow-credentials'), null);
  const optCred = await handler(req('', { method: 'OPTIONS', headers: { Origin: 'null', 'Access-Control-Request-Headers': 'x-custom-header' } }), { ip: '127.0.0.50' });
  assert.equal(optCred.status, 204);
  assert.equal(optCred.headers.get('access-control-allow-origin'), 'null');
  assert.equal(optCred.headers.get('access-control-allow-credentials'), 'true');
  assert.match(optCred.headers.get('access-control-allow-headers') || '', /x-custom-header/i);

  // ---------- Missing URL / schemes ----------
  const missing = await handler(req('?format=json'), { ip: '127.0.0.50' });
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).code, 'MISSING_URL');
  const missingHtml = await handler(req(''), { ip: '127.0.0.50' });
  assert.equal(missingHtml.status, 400);
  assert.match(await missingHtml.text(), /Missing address/);
  for (const badScheme of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi', 'ftp://example.com/']) {
    const res = await handler(req('?url=' + encodeURIComponent(badScheme) + '&format=json'), { ip: '127.0.0.50' });
    assert.equal(res.status, 400, badScheme + ' must be rejected');
  }

  // ---------- SSRF / private networks / dangerous formats (no transport call) ----------
  const beforeBlocked = calls.length;
  const badTargets = [
    'http://127.0.0.1/',
    'http://192.168.1.5/',
    'http://169.254.169.254/latest/meta-data/',
    'http://localhost/',
    'http://foo.localhost/',
    'http://metadata.google.internal/',
    'http://[::1]/',
    'http://93.184.216.34:8080/',
    'http://user:pass@example.com/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://[::7f00:1]/',
    'http://[::127.0.0.1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:93.184.216.34]/',
    'http://[0:0:0:0:0:ffff:7f00:1]/',
    'http://0.0.0.0/',
    'http://198.18.0.1/',
    'http://203.0.113.9/',
    'http://foo..bar/'
  ];
  for (const bad of badTargets) {
    const res = await handler(req('?url=' + encodeURIComponent(bad) + '&format=json'), { ip: '127.0.0.50' });
    assert.ok(res.status === 400 || res.status === 403, `${bad} should be blocked, got ${res.status}`);
    const body = await res.json();
    assert.ok(['BAD_PORT', 'PRIVATE_IP', 'LOCAL_HOST', 'INVALID_HOST', 'CREDENTIALS_IN_URL'].includes(body.code), `${bad} code ${body.code}`);
  }
  assert.equal(calls.length, beforeBlocked, 'blocked private targets must not trigger a transport request');

  // DNS rebinding and mixed private/public DNS answers are blocked before connecting.
  for (const host of ['rebind.test', 'mixed.test']) {
    const res = await handler(req('?url=' + encodeURIComponent('https://' + host + '/') + '&format=json'), { ip: '127.0.0.50' });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'PRIVATE_IP');
  }
  assert.equal(calls.length, beforeBlocked, 'DNS rebinding targets must not trigger a transport request');

  // ---------- Content policy: adult, malicious, custom blocklist, policy off ----------
  const adult = await handler(req('?url=' + encodeURIComponent('https://pornhub.com/') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(adult.status, 403);
  assert.equal(adult.headers.get('x-proxy-error-code'), 'CONTENT_BLOCKED_ADULT');
  assert.equal((await adult.json()).code, 'CONTENT_BLOCKED_ADULT');
  const adultHtml = await handler(req('?url=' + encodeURIComponent('https://pornhub.com/')), { ip: '127.0.0.50' });
  assert.equal(adultHtml.status, 403);
  assert.match(adultHtml.headers.get('x-proxy-error-code') || '', /CONTENT_BLOCKED_ADULT/);
  assert.match(await adultHtml.text(), /Blocked by content policy/);
  const malicious = await handler(req('?url=' + encodeURIComponent('https://malware.test/') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(malicious.status, 403);
  assert.equal((await malicious.json()).code, 'CONTENT_BLOCKED_MALICIOUS');
  assert.equal(calls.length, beforeBlocked, 'content-blocked hosts must not trigger a transport request');

  process.env.WEB_PROXY_BLOCKED_HOSTS = 'blocked.example';
  const customBlocked = await handler(req('?url=' + encodeURIComponent('https://blocked.example/') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(customBlocked.status, 403);
  assert.equal((await customBlocked.json()).code, 'BLOCKED_HOST');
  delete process.env.WEB_PROXY_BLOCKED_HOSTS;

  process.env.WEB_PROXY_CONTENT_POLICY = 'off';
  const policyOff = await handler(req('?url=' + encodeURIComponent('https://onlyfans.com/')), { ip: '127.0.0.50' });
  assert.equal(policyOff.status, 200, 'policy off must skip adult/malicious/download filtering while keeping SSRF checks');
  assert.match(await policyOff.text(), /Policy off test/);
  delete process.env.WEB_PROXY_CONTENT_POLICY;

  // ---------- General public websites are allowed by default ----------
  resetAll();
  const dnsBeforeGeneral = dnsCalls;
  const general = await handler(req('?url=' + encodeURIComponent('https://example.com/general')), { ip: '127.0.0.50' });
  assert.equal(general.status, 200);
  assert.equal(general.headers.get('x-upstream-status'), '200');
  assert.equal(general.headers.get('x-proxy-resolved-ip'), '93.184.216.34');
  assert.equal(general.headers.get('x-proxy-cache'), 'MISS');
  assert.equal(general.headers.get('x-proxy-policy'), 'general;adult-filter=on;malicious-filter=on');
  assert.match(general.headers.get('x-proxy-final-url') || '', /example\.com\/general$/);
  assert.ok(Number(general.headers.get('x-proxy-time-ms')) >= 0);
  assert.ok(Number(general.headers.get('x-proxy-response-size')) > 0);
  assert.match(await general.text(), /General site works/);
  const generalCall = calls[calls.length - 1];
  assert.equal(generalCall.url, 'https://example.com/general');
  assert.deepEqual(generalCall.addresses, [{ address: '93.184.216.34', family: 4 }], 'transport receives the pinned validated address');
  assert.equal(dnsCalls - dnsBeforeGeneral, 1, 'DNS answer is cached for the second validation pass');
  const generalAgain = await handler(req('?url=' + encodeURIComponent('https://example.com/general')), { ip: '127.0.0.50' });
  assert.equal(generalAgain.status, 200);
  assert.equal(dnsCalls - dnsBeforeGeneral, 1, 'DNS cache is reused across requests');

  // International domain names are converted to safe punycode.
  const idn = await handler(req('?url=' + encodeURIComponent('https://bücher.example/')), { ip: '127.0.0.50' });
  assert.equal(idn.status, 200);
  assert.equal(calls[calls.length - 1].url, 'https://xn--bcher-kva.example/');
  assert.equal(idn.headers.get('x-proxy-resolved-ip'), '93.184.216.40');

  // Restricted allowlist mode is still configurable for deployments that want it.
  process.env.WEB_PROXY_ALLOWED_HOSTS = 'example.com';
  const allowHealth = await (await handler(req('?health=1'), { ip: '127.0.0.50' })).json();
  assert.equal(allowHealth.policy.mode, 'allowlist');
  assert.equal(allowHealth.policy.allowlistMode, true);
  assert.equal(allowHealth.allowlist.custom, true);
  const allowBlocked = await handler(req('?url=' + encodeURIComponent('https://www.example.org/final/page') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(allowBlocked.status, 403);
  assert.equal((await allowBlocked.json()).code, 'HOST_NOT_ALLOWED');
  const allowOk = await handler(req('?url=' + encodeURIComponent('https://example.com/general')), { ip: '127.0.0.50' });
  assert.equal(allowOk.status, 200, 'allowlisted host still works in restricted mode');
  delete process.env.WEB_PROXY_ALLOWED_HOSTS;

  // Anix provider HEAD availability probes work through the general policy.
  resetAll();
  const beforeHead = calls.length;
  const headRes = await handler(new Request(proxy('https://cinesrc.st/embed/movie/603'), { method: 'HEAD' }), { ip: '127.0.0.50' });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('x-upstream-status'), '200');
  assert.equal(calls[beforeHead].method, 'HEAD');
  assert.equal(calls[beforeHead].url, 'https://cinesrc.st/embed/movie/603');
  const headBlocked = await handler(new Request(proxy('https://vidsrc.ir/embed/movie/603'), { method: 'HEAD' }), { ip: '127.0.0.50' });
  assert.equal(headBlocked.headers.get('x-upstream-status'), '403');
  assert.equal(headBlocked.status, 403);

  // ---------- HTML rewriting ----------
  resetAll();
  const callStart = calls.length;
  const htmlRes = await handler(req('?url=' + encodeURIComponent('https://example.com/start')), { ip: '127.0.0.50' });
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('x-frame-options'), null);
  assert.match(htmlRes.headers.get('content-security-policy') || '', /sandbox/);
  assert.match(htmlRes.headers.get('content-security-policy') || '', /allow-pointer-lock/);
  assert.equal(htmlRes.headers.get('access-control-allow-origin'), '*');
  assert.match(htmlRes.headers.get('access-control-expose-headers') || '', /Content-Range/);
  assert.match(htmlRes.headers.get('access-control-expose-headers') || '', /X-Proxy-Cache/);
  assert.equal(htmlRes.headers.get('x-proxy-redirects'), '1');
  assert.equal(htmlRes.headers.get('x-proxy-resolved-ip'), '93.184.216.35');
  assert.equal(htmlRes.headers.get('cache-control'), 'no-store');
  const html = await htmlRes.text();
  assert.ok(html.includes('<base href="https://www.example.org/final/page">'), 'adds base href for final URL');
  assert.ok(html.includes(`<script src="${BASE}?__proxy_shim=1"`), 'injects the compatibility shim');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://www.example.org/next?a=1&b=2')}`), 'decodes entities and rewrites relative links');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://www.example.org/final/pic.png')}`), 'rewrites image src');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://www.example.org/final/a.png')}`), 'rewrites srcset first entry');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://www.example.org/final/b.png')}`), 'rewrites srcset second entry');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://www.example.org/final/lazy-a.png')}`), 'rewrites data-srcset first entry');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://www.example.org/final/lazy-b.png')}`), 'rewrites data-srcset second entry');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://www.example.org/final/lazy.png')}`), 'rewrites lazy image data-src');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://www.example.org/style.css')}`), 'rewrites stylesheet link');
  assert.ok(html.includes('<form action="' + BASE + '" method="get">'), 'GET form action points at the proxy endpoint');
  assert.ok(html.includes('<input type="hidden" name="url" value="https://www.example.org/search">'), 'GET form keeps the upstream target in a hidden input');
  assert.ok(html.includes('<input type="hidden" name="__proxy_form" value="1">'), 'GET form marks itself as a proxy form submission');
  assert.ok(html.includes('action="' + BASE + '?url=' + encodeURIComponent('https://www.example.org/post') + '"'), 'POST form action points at the proxied target');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://www.example.org/bg.png')}`), 'decodes &quot; and rewrites inline style url');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://www.example.org/final/img/x.png')}`), 'rewrites style block url');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://www.example.org/final/app.js')}`), 'rewrites script src');
  assert.ok(html.includes('content="0; url=' + BASE + '?url=' + encodeURIComponent('https://www.example.org/next')), 'rewrites meta refresh instead of dropping it');
  assert.ok(html.includes('href="#top"'), 'keeps hash links');
  assert.ok(!html.includes('/api/web?url=javascript'), 'does not proxy javascript links');
  assert.ok(!html.includes('integrity='), 'removes SRI attributes');
  assert.ok(!/http-equiv="Content-Security-Policy"/i.test(html), 'removes upstream CSP meta');
  assert.ok(html.includes(`var fake = '<a href="/inside-script">x</a>'; var s = "from './not-js.js'";`), 'inline JavaScript is not rewritten');
  assert.ok(!html.includes(encodeURIComponent('https://www.example.org/inside-script')), 'URLs inside scripts are left alone');
  assert.equal(calls[callStart].url, 'https://example.com/start');
  assert.equal(calls[callStart + 1].url, 'https://www.example.org/final/page');

  // Proxied GET form submission preserves target query and appends form fields.
  const formSubmit = await handler(req('?url=' + encodeURIComponent('https://www.example.org/search?ref=home') + '&__proxy_form=1&q=hello+world&format=json'), { ip: '127.0.0.50' });
  assert.equal(formSubmit.status, 200);
  const formData = await formSubmit.json();
  assert.equal(formData.path, '/search');
  assert.equal(formData.params.ref, 'home');
  assert.equal(formData.params.q, 'hello world');
  assert.equal(formData.params.format, 'json');
  assert.ok(!('__proxy_form' in formData.params));

  // Redirects are followed and validated.
  const redirectOk = await handler(req('?url=' + encodeURIComponent('https://example.com/redirect-ok')), { ip: '127.0.0.50' });
  assert.equal(redirectOk.status, 200);
  assert.equal(redirectOk.headers.get('x-proxy-redirects'), '1');
  assert.match(await redirectOk.text(), /General site works/);

  for (const [path, expectedCode] of [['/redirect-local', 'PRIVATE_IP'], ['/redirect-adult', 'CONTENT_BLOCKED_ADULT']]) {
    const before = calls.length;
    const res = await handler(req('?url=' + encodeURIComponent('https://example.com' + path) + '&format=json'), { ip: '127.0.0.50' });
    assert.equal(res.status, 403, path + ' redirect must be blocked');
    assert.equal((await res.json()).code, expectedCode);
    assert.equal(calls.length, before + 1, 'the blocked redirect target must never be fetched');
  }
  process.env.WEB_PROXY_ALLOWED_HOSTS = 'example.com';
  const beforeEvil = calls.length;
  const redirectEvil = await handler(req('?url=' + encodeURIComponent('https://example.com/redirect-evil') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(redirectEvil.status, 403);
  assert.equal((await redirectEvil.json()).code, 'HOST_NOT_ALLOWED');
  assert.equal(calls.length, beforeEvil + 1, 'redirect to a non-allowlisted host must not be fetched');
  delete process.env.WEB_PROXY_ALLOWED_HOSTS;

  // ---------- CSS rewriting ----------
  resetAll();
  const cssRes = await handler(req('?url=' + encodeURIComponent('https://example.com/style.css')), { ip: '127.0.0.50' });
  assert.equal(cssRes.status, 200);
  const css = await cssRes.text();
  assert.ok(css.includes(`/api/web?url=${encodeURIComponent('https://example.com/img/a.png')}`));
  assert.ok(css.includes(`/api/web?url=${encodeURIComponent('https://example.com/more.css')}`));

  // ---------- JavaScript import rewriting without corrupting code ----------
  const jsRes = await handler(req('?url=' + encodeURIComponent('https://example.com/app.js')), { ip: '127.0.0.50' });
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('content-type') || '', /javascript/);
  const js = await jsRes.text();
  assert.ok(js.includes(`from '${BASE}?url=${encodeURIComponent('https://example.com/mod.js')}'`), 'rewrites static import');
  assert.ok(js.includes(`from "${BASE}?url=${encodeURIComponent('https://example.com/other.js')}"`), 'rewrites export-from');
  assert.ok(js.includes(`import('${BASE}?url=${encodeURIComponent('https://example.com/dyn.js')}')`), 'rewrites dynamic import');
  assert.ok(js.includes(`import '${BASE}?url=${encodeURIComponent('https://example.com/side.js')}'`), 'rewrites side-effect import');
  assert.ok(js.includes(`// import './comment.js'`), 'does not rewrite comments');
  assert.ok(js.includes(`const s = "from './string.js'";`), 'does not rewrite ordinary strings');
  assert.ok(js.includes(`const re = /from '.\\/regex.js'/g;`), 'does not corrupt regex literals');
  assert.ok(js.includes('const t = `import("./template.js")`;'), 'does not rewrite template literals');

  // Computed and template dynamic imports are wrapped with the runtime resolver; literal
  // dynamic imports keep the direct proxy rewrite.
  const dynamicRes = await handler(req('?url=' + encodeURIComponent('https://example.com/dynamic.js')), { ip: '127.0.0.50' });
  assert.equal(dynamicRes.status, 200);
  const dynamicJs = await dynamicRes.text();
  assert.ok(dynamicJs.includes('__cmProxyResolveDynamicImport_12_0'), 'computed dynamic import gets the resolver helper');
  assert.ok(dynamicJs.includes('"https://example.com/dynamic.js"'), 'helper base URL is the upstream module URL');
  assert.ok(dynamicJs.includes("import('" + BASE + '?url=' + encodeURIComponent('https://example.com/plain.js') + "')"), 'literal dynamic import stays directly rewritten');
  assert.ok(dynamicJs.includes('import(__cmProxyResolveDynamicImport_12_0((`./tpl-${id}.js`), "https://example.com/dynamic.js"), { with: { type: \'javascript\' } })'), 'template dynamic import is resolved at runtime with options preserved');
  assert.match(dynamicRes.headers.get('x-proxy-rewrite') || '', /^js;rewrites=/);

  // TLS failures are reported separately, and certificate checks are never bypassed.
  const tlsRes = await handler(req('?url=' + encodeURIComponent('https://tls.example/') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(tlsRes.status, 502);
  assert.equal((await tlsRes.json()).code, 'TLS_FAILED');

  // ---------- Binary / JSON / HEAD / ranges / streaming ----------
  const imgRes = await handler(req('?url=' + encodeURIComponent('https://example.com/photo.jpg')), { ip: '127.0.0.50' });
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get('content-type'), 'image/jpeg');
  assert.match(imgRes.headers.get('cache-control') || '', /max-age=600/);
  assert.equal(imgRes.headers.get('x-proxy-cache'), 'BYPASS');
  assert.deepEqual([...new Uint8Array(await imgRes.arrayBuffer())], [255, 216, 255, 217]);

  const jsonRes = await handler(req('?url=' + encodeURIComponent('https://example.com/api.json') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(jsonRes.status, 200);
  assert.match(jsonRes.headers.get('content-type') || '', /application\/json/);
  assert.equal(jsonRes.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await jsonRes.json(), { ok: true, items: [1, 2, 3] });

  const head = await handler(new Request(proxy('https://example.com/head'), { method: 'HEAD' }), { ip: '127.0.0.50' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '1234');
  assert.equal(head.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(await head.text(), '');

  const rangeRes = await handler(new Request(proxy('https://example.com/clip.mp4'), { headers: { Range: 'bytes=0-3' } }), { ip: '127.0.0.50' });
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('content-type'), 'video/mp4');
  assert.equal(rangeRes.headers.get('content-range'), 'bytes 0-3/40000000');
  assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
  assert.match(rangeRes.headers.get('cache-control') || '', /max-age=300/);
  assert.deepEqual([...new Uint8Array(await rangeRes.arrayBuffer())], [0, 1, 2, 3]);

  const videoRes = await handler(req('?url=' + encodeURIComponent('https://example.com/clip.mp4')), { ip: '127.0.0.50' });
  assert.equal(videoRes.status, 200);
  assert.equal(videoRes.headers.get('content-type'), 'video/mp4');
  assert.deepEqual([...new Uint8Array(await videoRes.arrayBuffer())], [0, 1, 2, 3, 4, 5, 6, 7]);

  // ---------- Upstream gzip, charset, client compression ----------
  const gzipHtml = await handler(req('?url=' + encodeURIComponent('https://example.com/gzip.html')), { ip: '127.0.0.50' });
  assert.equal(gzipHtml.status, 200);
  assert.equal(gzipHtml.headers.get('content-encoding'), null, 'rewritten HTML is decoded and sent uncompressed unless the client accepts gzip');
  const gzipText = await gzipHtml.text();
  assert.ok(gzipText.includes('Compressed'));
  assert.ok(gzipText.includes('/api/web?url=https%3A%2F%2Fexample.com%2Fnext'));

  const compressed = await handler(req('?url=' + encodeURIComponent('https://example.com/gzip.html'), { headers: { 'Accept-Encoding': 'gzip' } }), { ip: '127.0.0.50' });
  assert.equal(compressed.status, 200);
  assert.equal(compressed.headers.get('content-encoding'), 'gzip');
  assert.match(compressed.headers.get('vary') || '', /Accept-Encoding/);
  const inflated = zlib.gunzipSync(Buffer.from(await compressed.arrayBuffer())).toString('utf8');
  assert.ok(inflated.includes('Compressed'));
  assert.ok(calls[calls.length - 1].headers.get('accept-encoding').includes('gzip'), 'upstream request asks for compressed content');

  const latin = await handler(req('?url=' + encodeURIComponent('https://example.com/latin.html')), { ip: '127.0.0.50' });
  assert.equal(latin.status, 200);
  assert.match(latin.headers.get('content-type') || '', /charset=utf-8/);
  const latinText = await latin.text();
  assert.ok(latinText.includes('café'), 'non-UTF-8 HTML is decoded and re-encoded as UTF-8');
  assert.ok(latinText.includes('/api/web?url=https%3A%2F%2Fexample.com%2Fx'));

  // ---------- Bounded response cache and request deduplication ----------
  resetAll();
  cacheableHits = 0;
  const cache1 = await handler(req('?url=' + encodeURIComponent('https://example.com/cacheable.html')), { ip: '127.0.0.50' });
  assert.equal(cache1.headers.get('x-proxy-cache'), 'MISS');
  assert.match(await cache1.text(), /cache hit 1/);
  const afterFirst = calls.length;
  const cache2 = await handler(req('?url=' + encodeURIComponent('https://example.com/cacheable.html')), { ip: '127.0.0.50' });
  assert.equal(cache2.headers.get('x-proxy-cache'), 'HIT');
  assert.equal(cacheableHits, 1, 'second request is served from the bounded response cache');
  assert.equal(calls.length, afterFirst, 'cache hit makes no upstream request');
  const cacheHtml = await cache2.text();
  assert.match(cacheHtml, /cache hit 1/);
  assert.ok(cacheHtml.includes('/api/web?url=https%3A%2F%2Fexample.com%2Fnext'), 'cached raw HTML is still rewritten per request');

  dedupeHits = 0;
  const [dedupeA, dedupeB] = await Promise.all([
    handler(req('?url=' + encodeURIComponent('https://example.com/slow.json') + '&format=json'), { ip: '127.0.0.50' }),
    handler(req('?url=' + encodeURIComponent('https://example.com/slow.json') + '&format=json'), { ip: '127.0.0.50' })
  ]);
  assert.equal(dedupeA.status, 200);
  assert.equal(dedupeB.status, 200);
  assert.equal(dedupeHits, 1, 'concurrent identical requests share one upstream fetch');
  assert.deepEqual(await dedupeA.json(), { dedupe: 1 });
  assert.deepEqual(await dedupeB.json(), { dedupe: 1 });
  assert.ok(['MISS', 'DEDUPED'].includes(dedupeA.headers.get('x-proxy-cache')));

  // ---------- Retries, timeouts, upstream errors, dangerous downloads ----------
  resetAll();
  flakyHits = 0;
  const flakyRes = await handler(req('?url=' + encodeURIComponent('https://example.com/flaky') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(flakyRes.status, 200);
  assert.equal(flakyHits, 2, 'a transient 503 is retried once');
  assert.deepEqual(await flakyRes.json(), { recovered: true });

  const timeoutRes = await handler(req('?url=' + encodeURIComponent('https://example.com/timeout') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(timeoutRes.status, 504);
  assert.equal((await timeoutRes.json()).code, 'TIMEOUT');

  const notFoundHtml = await handler(req('?url=' + encodeURIComponent('https://example.com/notfound')), { ip: '127.0.0.50' });
  assert.equal(notFoundHtml.status, 404);
  assert.equal(notFoundHtml.headers.get('x-upstream-status'), '404');
  assert.equal(notFoundHtml.headers.get('x-proxy-error-code'), null);
  assert.match(await notFoundHtml.text(), /Upstream missing page/);
  const notFoundJson = await handler(req('?url=' + encodeURIComponent('https://example.com/notfound') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(notFoundJson.status, 404);
  assert.equal((await notFoundJson.json()).code, 'UPSTREAM_ERROR');

  const dangerousExt = await handler(req('?url=' + encodeURIComponent('https://example.com/setup.exe') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(dangerousExt.status, 403);
  assert.equal((await dangerousExt.json()).code, 'DANGEROUS_DOWNLOAD');
  const dangerousMime = await handler(req('?url=' + encodeURIComponent('https://example.com/danger')), { ip: '127.0.0.50' });
  assert.equal(dangerousMime.status, 403);
  assert.match(await dangerousMime.text(), /Download blocked/);
  process.env.WEB_PROXY_BLOCK_DANGEROUS_DOWNLOADS = 'false';
  const downloadAllowed = await handler(req('?url=' + encodeURIComponent('https://example.com/setup.exe')), { ip: '127.0.0.50' });
  assert.equal(downloadAllowed.status, 200, 'download filter can be disabled by configuration');
  delete process.env.WEB_PROXY_BLOCK_DANGEROUS_DOWNLOADS;

  // ---------- POST/PUT forwarding and credential stripping ----------
  const postRes = await handler(new Request(proxy('https://example.com/echo') + '&format=json', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cookie': 'session=secret',
      'Authorization': 'Bearer private-token',
      'Proxy-Authorization': 'Basic abc',
      'X-Custom-Client': 'secret'
    },
    body: 'q=hello'
  }), { ip: '127.0.0.50' });
  assert.equal(postRes.status, 200);
  const postData = await postRes.json();
  assert.equal(postData.method, 'POST');
  assert.equal(postData.body, 'q=hello');
  assert.equal(postData.headers.cookie, undefined, 'cookies must never be forwarded');
  assert.equal(postData.headers.authorization, undefined, 'authorization must never be forwarded');
  assert.equal(postData.headers['proxy-authorization'], undefined, 'proxy credentials must never be forwarded');
  assert.equal(postData.headers['x-custom-client'], undefined, 'arbitrary client headers are not forwarded');

  const putRes = await handler(new Request(proxy('https://example.com/echo') + '&format=json', { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'put-body' }), { ip: '127.0.0.50' });
  assert.equal(putRes.status, 200);
  const putData = await putRes.json();
  assert.equal(putData.method, 'PUT');
  assert.equal(putData.body, 'put-body');

  const tooLargeBody = await handler(new Request(proxy('https://example.com/echo') + '&format=json', { method: 'POST', body: 'x'.repeat(1024 * 1024 + 10) }), { ip: '127.0.0.50' });
  assert.equal(tooLargeBody.status, 413);

  // ---------- Compatibility shim endpoint ----------
  const shim = await handler(req('?__proxy_shim=1', { headers: { Origin: 'null' } }), { ip: '127.0.0.50' });
  assert.equal(shim.status, 200);
  assert.match(shim.headers.get('content-type') || '', /javascript/);
  assert.equal(shim.headers.get('access-control-allow-origin'), 'null');
  const shimJs = await shim.text();
  for (const expected of ['__cmProxyShim', 'localStorage', 'serviceWorker', 'XMLHttpRequest', 'history', 'pushState', 'cm-proxy-url', 'realParent', 'caches']) {
    assert.ok(shimJs.includes(expected), 'shim includes ' + expected);
  }
  for (const expected of ['ProxiedWorker', 'NativeWorker', 'ProxiedEventSource', 'window.Worker']) {
    assert.ok(shimJs.includes(expected), 'shim routes dynamic workers/events through the proxy: ' + expected);
  }

  // ---------- Disabled switch and unsupported methods ----------
  process.env.WEB_PROXY_ENABLED = 'false';
  const disabled = await handler(req('?health=1'), { ip: '127.0.0.50' });
  assert.equal(disabled.status, 503);
  delete process.env.WEB_PROXY_ENABLED;
  const unsupported = await handler(req('?url=' + encodeURIComponent('https://example.com/general'), { method: 'PROPFIND' }), { ip: '127.0.0.50' });
  assert.equal(unsupported.status, 405);

  console.log('Web proxy smoke tests passed: general public policy, adult/malicious/download filters, SSRF + DNS pinning/rebinding, IDN, redirects, HTML/CSS/JS-safe rewriting, shim, ranges, HEAD, gzip, charset, cache, dedupe, retries, timeouts, credential stripping, CORS credentials and disabled mode.');
} finally {
  resetEnv();
      __setTransportForTests(null);
    __setDnsLookupForTests(null);
    __resetProxyInternalState();
    globalThis.fetch = REAL_FETCH;
}
