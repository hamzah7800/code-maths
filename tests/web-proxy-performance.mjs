import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import handler, {
  __setTransportForTests,
  __setDnsLookupForTests,
  __resetProxyInternalState
} from '../netlify/functions/web.mjs';

// Regression tests for Web Proxy 13.1 runtime performance work. These tests use deterministic
// mocked upstreams and assert behaviour (timing headers, cache keys, rewrite correctness,
// private-data isolation); they do not claim real-world speed numbers.
const BASE = 'https://koma-reader-hz.netlify.app/api/web';
const calls = [];
let dnsCalls = 0;
const DNS = {
  'perf.test': [{ address: '93.184.216.34', family: 4 }],
  'perf2.test': [{ address: '93.184.216.35', family: 4 }],
  'dns-dedupe.test': [{ address: '93.184.216.36', family: 4 }]
};
const dnsHostCalls = Object.create(null);

__setDnsLookupForTests(async (host) => {
  dnsCalls += 1;
  dnsHostCalls[host] = (dnsHostCalls[host] || 0) + 1;
  if (host === 'dns-dedupe.test') await new Promise((resolve) => setTimeout(resolve, 40));
  const records = DNS[host];
  if (!records) throw new Error('ENOTFOUND ' + host);
  return records;
});

const proxied = (target, extra = '') => BASE + '?url=' + encodeURIComponent(target) + extra;
const req = (target, init) => new Request(proxied(target), init);
const plainHeaders = (res) => Object.fromEntries(res.headers.entries());
const jsonMeta = (html) => {
  const match = /<meta name="cm-proxy-perf" content="([^"]*)">/.exec(html);
  if (!match) return null;
  const raw = match[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return JSON.parse(raw);
};
const isNum = (value) => /^\d+(?:\.\d+)?$/.test(value);

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const CSS_BODY = '.hero{background:url("/img/hero.png")} /* url(/no.png) */ @import "/more.css";\n' + '.filler{color:#123456;padding:0}\n'.repeat(70);
const UMD_JS = '(function(root,factory){if(typeof module==="object"){module.exports=factory();}else{root.x=factory();}})(this,function(){return {value:1};});';
const IMPORT_JS = 'export const chunk = () => import("./chunk.js");\nconst worker = new Worker("./worker.js");';

const upstreamWithCookies = (body, init, setCookies) => {
  const response = new Response(body, init);
  Object.defineProperty(response, '__cmSetCookies', { value: setCookies });
  return response;
};

const mockTransport = async (spec) => {
  const url = new URL(spec.url);
  const headers = new Headers(spec.headers || {});
  calls.push({ url: spec.url, method: spec.method, headers });
  const key = url.pathname + url.search;

  if (key === '/timing.html') {
    return new Response('<!doctype html><html><head><title>Perf Test</title></head><body><a href="/next">Next</a><style>.a{background:url("/bg.png")}</style><link rel="stylesheet" href="/app.css"><script src="/app.js"></script><script>fetch("/api/data")</script></body></html>', {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
  if (key === '/app.css' || key === '/app.css?v=2') {
    return new Response(CSS_BODY, {
      status: 200,
      headers: {
        'Content-Type': 'text/css; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
        'Vary': 'Accept-Encoding',
        'ETag': '"css-etag-1"'
      }
    });
  }
  if (key === '/app.js') {
    return new Response(UMD_JS, {
      status: 200, headers: { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' }
    });
  }
  if (key === '/importy.js') {
    return new Response(IMPORT_JS, {
      status: 200, headers: { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' }
    });
  }
  if (key === '/plain.css') {
    return new Response('.plain{color:red}', {
      status: 200, headers: { 'Content-Type': 'text/css', 'Cache-Control': 'no-store' }
    });
  }
  if (key === '/vary.css') {
    return new Response('.v{color:blue}', {
      status: 200, headers: { 'Content-Type': 'text/css', 'Cache-Control': 'public, max-age=3600', 'Vary': 'X-Custom' }
    });
  }
  if (key === '/private-upstream.css') {
    return new Response('.p{color:red}', {
      status: 200, headers: { 'Content-Type': 'text/css', 'Cache-Control': 'private, max-age=3600' }
    });
  }
  if (key === '/failed.css') {
    return new Response('nope', {
      status: 500, headers: { 'Content-Type': 'text/css', 'Cache-Control': 'public, max-age=3600' }
    });
  }
  if (key === '/image.png') {
    return upstreamWithCookies(PNG_BYTES, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Content-Length': String(PNG_BYTES.byteLength),
        'Cache-Control': 'public, max-age=3600'
      }
    }, ['cdn_geo=eu; Path=/']);
  }
  if (key === '/large.js') {
    return new Response('/* large fast path */\nvar payload = "' + 'x'.repeat(1200000) + '";\nvar tail = 1;', {
      status: 200, headers: { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' }
    });
  }
  if (key === '/session-page') {
    return upstreamWithCookies('<!doctype html><html><head></head><body>account page</body></html>', {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      }
    }, ['logged=in; Path=/']);
  }
  if (key === '/anon-session.css') {
    return new Response('.anon{color:green}', {
      status: 200, headers: { 'Content-Type': 'text/css', 'Cache-Control': 'public, max-age=3600' }
    });
  }
  if (key === '/private-session.css') {
    return new Response('.private{color:red}', {
      status: 200, headers: { 'Content-Type': 'text/css', 'Cache-Control': 'public, max-age=3600' }
    });
  }
  if (key === '/plain-gzip.js' || key === '/plain-gzip.js?br=1') {
    return new Response(PLAIN_JS_GZIP, {
      status: 200,
      headers: { 'Content-Type': 'application/javascript', 'Content-Encoding': 'gzip', 'Cache-Control': 'public, max-age=3600' }
    });
  }
  if (key === '/plain-gzip.css') {
    return new Response(PLAIN_CSS_GZIP, {
      status: 200,
      headers: { 'Content-Type': 'text/css', 'Content-Encoding': 'gzip', 'Cache-Control': 'public, max-age=3600' }
    });
  }
  if (key === '/plain-gzip.json') {
    return new Response(PLAIN_JSON_GZIP, {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'public, max-age=3600' }
    });
  }
  return new Response('not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
};

const PLAIN_JS_TEXT = 'function hello(name){return "hi " + name;}\n'.repeat(80);
const PLAIN_CSS_TEXT = '.plain{color:#123456;margin:0 auto;padding:8px}\n'.repeat(80);
const PLAIN_JSON_TEXT = JSON.stringify({ items: Array.from({ length: 80 }, (_, i) => ({ id: i, label: 'item ' + i })) });
const PLAIN_JS_GZIP = Buffer.from(zlib.gzipSync(Buffer.from(PLAIN_JS_TEXT)));
const PLAIN_CSS_GZIP = Buffer.from(zlib.gzipSync(Buffer.from(PLAIN_CSS_TEXT)));
const PLAIN_JSON_GZIP = Buffer.from(zlib.gzipSync(Buffer.from(PLAIN_JSON_TEXT)));
__setTransportForTests(mockTransport);

try {
  // 1. Per-request timing headers: numeric/counters only, exposed to browser JS, and no URL,
  // cookie or token content leaks into the timing headers.
  {
    calls.length = 0;
    const res = await handler(req('https://perf.test/timing.html', { headers: { 'Accept-Encoding': 'gzip' } }), { ip: '198.51.100.20' });
    assert.equal(res.status, 200);
    const h = plainHeaders(res);
    const timingNames = [
      'x-proxy-time-ms', 'x-proxy-dns-ms', 'x-proxy-connect-ms', 'x-proxy-tls-ms', 'x-proxy-ttfb-ms',
      'x-proxy-download-ms', 'x-proxy-decompress-ms', 'x-proxy-parse-ms', 'x-proxy-rewrite-ms',
      'x-proxy-js-rewrite-ms', 'x-proxy-css-rewrite-ms', 'x-proxy-compress-ms'
    ];
    for (const name of timingNames) {
      assert.ok(isNum(h[name]), `${name} is a numeric duration header (got ${h[name]})`);
    }
    for (const name of ['x-proxy-upstream-requests', 'x-proxy-retries', 'x-proxy-upstream-failed', 'x-proxy-rewritten-resources']) {
      assert.match(h[name], /^\d+$/, `${name} is a counter`);
    }
    assert.equal(h['x-proxy-connection-reused'], '0');
    assert.ok(Number(h['x-proxy-upstream-requests']) >= 1);
    assert.ok(Number(h['x-proxy-rewritten-resources']) >= 2, 'HTML resource URLs were rewritten');
    assert.ok(dnsCalls >= 1, 'DNS lookup path was exercised');
    const expose = h['access-control-expose-headers'] || '';
    for (const name of ['X-Proxy-Time-Ms', 'X-Proxy-Ttfb-Ms', 'X-Proxy-Rewrite-Ms', 'X-Proxy-Cache', 'Server-Timing']) {
      assert.ok(expose.includes(name), `browser can read ${name}`);
    }
    assert.match(h['server-timing'] || '', /proxy;dur=/);
    assert.match(h['server-timing'] || '', /ttfb;dur=/);
    assert.match(h['server-timing'] || '', /rewrite;dur=/);
    assert.match(h['server-timing'] || '', /compress;dur=/);
    for (const name of timingNames.concat(['x-proxy-upstream-requests', 'x-proxy-retries', 'x-proxy-upstream-failed', 'x-proxy-rewritten-resources', 'x-proxy-connection-reused', 'server-timing'])) {
      assert.doesNotMatch(String(h[name]), /perf\.test|secret|token|cookie|cm_proxy_session/i, `${name} does not expose private request data`);
    }

    assert.equal(h['content-encoding'], 'gzip');
    const html = zlib.gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8');
    assert.ok(html.includes('?__proxy_shim=1'));
    const perf = jsonMeta(html);
    assert.ok(perf, 'HTML includes the diagnostics performance snapshot meta tag');
    assert.equal(perf.upstreamRequests, 1);
    assert.equal(perf.retries, 0);
    assert.equal(perf.failed, 0);
    assert.ok(perf.rewrites >= 2);
    assert.ok(perf.size > 0);
    assert.ok(perf.parseMs >= 0 && perf.rewriteMs >= 0 && perf.ttfbMs >= 0 && perf.dnsMs >= 0);
    assert.doesNotMatch(JSON.stringify(perf), /perf\.test|secret|token|cookie|cm_proxy_session/i);

    const shim = await (await handler(new Request(`${BASE}?__proxy_shim=1`), { ip: '198.51.100.20' })).text();
    assert.ok(shim.includes('cm-proxy-perf'));
    assert.ok(shim.includes('proxyPerf'));
    assert.ok(shim.includes('renderMs: firstRenderMs'));
    assert.ok(shim.includes('type: \'cm-proxy-rendered\''));
  }

  // 2. JavaScript/CSS rewrite fast paths and correctness. A plain UMD bundle with no import or
  // importScripts must pass through untouched; real dynamic import and worker URLs still rewrite.
  {
    const resJs = await handler(req('https://perf.test/app.js'), { ip: '198.51.100.21' });
    assert.equal(resJs.status, 200);
    const jsBody = await resJs.text();
    assert.equal(jsBody, UMD_JS, 'plain classic JS is byte-for-byte unchanged');
    assert.equal(resJs.headers.get('x-proxy-rewrite'), 'js;rewrites=0');

    const resImport = await handler(req('https://perf.test/importy.js'), { ip: '198.51.100.21' });
    const importBody = await resImport.text();
    assert.ok(importBody.includes('?url='), 'dynamic import still rewrites through the proxy');
    assert.ok(importBody.includes('chunk.js'));
    assert.notEqual(importBody, IMPORT_JS);

    const resCss = await handler(req('https://perf.test/plain.css'), { ip: '198.51.100.21' });
    assert.equal(await resCss.text(), '.plain{color:red}', 'CSS without url()/@import is unchanged');
    assert.equal(resCss.headers.get('x-proxy-rewrite'), 'css;rewrites=0');

    const resLarge = await handler(req('https://perf.test/large.js'), { ip: '198.51.100.21' });
    const largeBody = await resLarge.text();
    assert.ok(largeBody.includes('var tail = 1;'));
    assert.ok(largeBody.startsWith('/* large fast path */'));
    assert.ok(Number(resLarge.headers.get('x-proxy-js-rewrite-ms')) < 5000, 'large plain JS fast path does not do expensive rewriting work');
  }

  // 2b. Resources that need no rewriting: the proxy returns the upstream compressed bytes
  // unchanged (no second compression pass) when the client accepts that encoding, and still
  // re-encodes correctly when the client does not accept the upstream encoding.
  {
    calls.length = 0;
    const plainJs = await handler(req('https://perf.test/plain-gzip.js', { headers: { 'Accept-Encoding': 'gzip' } }), { ip: '198.51.100.31' });
    assert.equal(plainJs.status, 200);
    assert.equal(plainJs.headers.get('content-encoding'), 'gzip');
    assert.equal(plainJs.headers.get('x-proxy-compress-ms'), '0', 'unchanged compressed JS is passed through without recompression');
    assert.equal(plainJs.headers.get('x-proxy-rewrite'), 'js;rewrites=0');
    assert.deepEqual(Buffer.from(await plainJs.arrayBuffer()), PLAIN_JS_GZIP, 'upstream gzip bytes are reused exactly');

    const plainCss = await handler(req('https://perf.test/plain-gzip.css', { headers: { 'Accept-Encoding': 'gzip' } }), { ip: '198.51.100.31' });
    assert.equal(plainCss.headers.get('content-encoding'), 'gzip');
    assert.equal(plainCss.headers.get('x-proxy-compress-ms'), '0');
    assert.deepEqual(Buffer.from(await plainCss.arrayBuffer()), PLAIN_CSS_GZIP);

    const plainJson = await handler(req('https://perf.test/plain-gzip.json', { headers: { 'Accept-Encoding': 'gzip' } }), { ip: '198.51.100.31' });
    assert.equal(plainJson.headers.get('content-encoding'), 'gzip');
    assert.equal(plainJson.headers.get('x-proxy-compress-ms'), '0');
    assert.deepEqual(Buffer.from(await plainJson.arrayBuffer()), PLAIN_JSON_GZIP);

    const needsBrotli = await handler(req('https://perf.test/plain-gzip.js?br=1', { headers: { 'Accept-Encoding': 'br' } }), { ip: '198.51.100.31' });
    assert.equal(needsBrotli.headers.get('content-encoding'), 'br', 'client encoding is honored when upstream gzip is not accepted');
    const brDecoded = zlib.brotliDecompressSync(Buffer.from(await needsBrotli.arrayBuffer())).toString('utf8');
    assert.equal(brDecoded, PLAIN_JS_TEXT);
  }

  // 2c. Parallel requests for the same new hostname share one DNS lookup.
  {
    const before = dnsHostCalls['dns-dedupe.test'] || 0;
    const [a, b, c] = await Promise.all([
      handler(req('https://dns-dedupe.test/one.css'), { ip: '198.51.100.32' }),
      handler(req('https://dns-dedupe.test/two.css'), { ip: '198.51.100.32' }),
      handler(req('https://dns-dedupe.test/three.css'), { ip: '198.51.100.32' })
    ]);
    for (const res of [a, b, c]) assert.ok(res.status === 200 || res.status === 404);
    assert.equal((dnsHostCalls['dns-dedupe.test'] || 0) - before, 1, 'concurrent requests share one in-flight DNS lookup');
  }

  // 3. Rewritten CSS cache: cold MISS rewrites and compresses; warm HIT does neither and sends
  // the exact cached body; ETag conditional requests return 304 from the final cache.
  {
    calls.length = 0;
    const first = await handler(req('https://perf.test/app.css', { headers: { 'Accept-Encoding': 'gzip' } }), { ip: '198.51.100.22' });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-encoding'), 'gzip');
    assert.equal(first.headers.get('x-proxy-cache'), 'MISS');
    assert.match(first.headers.get('cache-control') || '', /public/);
    assert.match(first.headers.get('vary') || '', /Accept-Encoding/i);
    assert.ok(Number(first.headers.get('x-proxy-rewrite-ms')) >= 0);
    assert.ok(Number(first.headers.get('x-proxy-upstream-requests')) >= 1);
    const body1 = zlib.gunzipSync(Buffer.from(await first.arrayBuffer())).toString('utf8');
    assert.ok(body1.includes('?url='), 'CSS url() is proxied');
    assert.ok(body1.includes('/* url(/no.png) */'), 'CSS comments remain untouched');
    assert.ok(body1.includes('@import'), 'CSS @import remains valid');
    assert.equal(first.headers.get('x-upstream-status'), '200');

    const second = await handler(req('https://perf.test/app.css', { headers: { 'Accept-Encoding': 'gzip' } }), { ip: '198.51.100.22' });
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-proxy-cache'), 'HIT', 'warm rewritten CSS comes from cache');
    assert.equal(second.headers.get('x-proxy-upstream-requests'), '0', 'cache hit makes no upstream request');
    assert.equal(second.headers.get('x-proxy-rewrite-ms'), '0', 'cache hit does not rewrite');
    assert.equal(second.headers.get('x-proxy-compress-ms'), '0', 'cache hit does not recompress');
    assert.equal(second.headers.get('x-proxy-rewritten-resources'), first.headers.get('x-proxy-rewritten-resources'));
    const body2 = zlib.gunzipSync(Buffer.from(await second.arrayBuffer())).toString('utf8');
    assert.equal(body2, body1);

    const conditional = await handler(req('https://perf.test/app.css', {
      headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': '"css-etag-1"' }
    }), { ip: '198.51.100.22' });
    assert.equal(conditional.status, 304, 'matching client ETag gets a cached 304');
    assert.equal(conditional.headers.get('x-proxy-cache'), 'HIT');
    assert.equal(conditional.headers.get('x-proxy-upstream-requests'), '0');
    assert.equal(await conditional.text(), '');

    // A different request encoding must not receive the gzip variant.
    const identity = await handler(req('https://perf.test/app.css', { headers: { 'Accept-Encoding': 'identity' } }), { ip: '198.51.100.22' });
    assert.equal(identity.status, 200);
    assert.equal(identity.headers.get('content-encoding'), null);
    assert.ok((await identity.text()).includes('?url='));
  }

  // 4. Brotli negotiation: br preferred when accepted, gzip when br is refused by q=0.
  {
    const brRes = await handler(req('https://perf.test/app.css?v=2', { headers: { 'Accept-Encoding': 'br, gzip' } }), { ip: '198.51.100.23' });
    assert.equal(brRes.headers.get('content-encoding'), 'br', 'brotli is preferred on an equal-quality tie');
    const brBody = zlib.brotliDecompressSync(Buffer.from(await brRes.arrayBuffer())).toString('utf8');
    assert.ok(brBody.includes('?url='));

    const gzRes = await handler(req('https://perf.test/app.css?v=2', { headers: { 'Accept-Encoding': 'br;q=0, gzip' } }), { ip: '198.51.100.23' });
    assert.equal(gzRes.headers.get('content-encoding'), 'gzip', 'br;q=0 is respected');
    await gzRes.arrayBuffer();
  }

  // 5. Vary/private/failed responses are not stored or shared.
  {
    calls.length = 0;
    const v1 = await handler(req('https://perf.test/vary.css'), { ip: '198.51.100.24' });
    const v2 = await handler(req('https://perf.test/vary.css'), { ip: '198.51.100.24' });
    assert.notEqual(v1.headers.get('x-proxy-cache'), 'HIT');
    assert.notEqual(v2.headers.get('x-proxy-cache'), 'HIT', 'unknown Vary header prevents storage');
    assert.equal(calls.filter((c) => c.url === 'https://perf.test/vary.css').length, 2);

    const p1 = await handler(req('https://perf.test/private-upstream.css'), { ip: '198.51.100.24' });
    const p2 = await handler(req('https://perf.test/private-upstream.css'), { ip: '198.51.100.24' });
    assert.notEqual(p1.headers.get('x-proxy-cache'), 'HIT');
    assert.notEqual(p2.headers.get('x-proxy-cache'), 'HIT', 'upstream private response is never cached');
    assert.match(p2.headers.get('cache-control') || '', /private|no-store/);

    const f1 = await handler(req('https://perf.test/failed.css'), { ip: '198.51.100.24' });
    const f2 = await handler(req('https://perf.test/failed.css'), { ip: '198.51.100.24' });
    assert.equal(f1.status, 500);
    assert.equal(f2.status, 500);
    assert.notEqual(f2.headers.get('x-proxy-cache'), 'HIT', 'failed upstream responses are not cached');
  }

  // 6. Binary image caching with an upstream Set-Cookie: body is public and cached, but the
  // upstream Set-Cookie is never replayed to later clients.
  {
    calls.length = 0;
    const i1 = await handler(req('https://perf.test/image.png'), { ip: '198.51.100.25' });
    assert.equal(i1.status, 200);
    assert.deepEqual(Buffer.from(await i1.arrayBuffer()), PNG_BYTES);
    assert.equal(i1.headers.get('x-proxy-cache'), 'MISS');
    assert.match(i1.headers.get('cache-control') || '', /max-age=600/);
    const i2 = await handler(req('https://perf.test/image.png'), { ip: '198.51.100.26' });
    assert.equal(i2.headers.get('x-proxy-cache'), 'HIT', 'public image is served from cache');
    assert.equal(i2.headers.get('x-proxy-upstream-requests'), '0');
    assert.equal(i2.headers.get('set-cookie'), null, 'upstream Set-Cookie is not cached or replayed');
    assert.deepEqual(Buffer.from(await i2.arrayBuffer()), PNG_BYTES);
    assert.equal(calls.filter((c) => c.url === 'https://perf.test/image.png').length, 1);
  }

  // 7. Session-enabled mode: anonymous static assets still cache, while cookies/credentials
  // bypass the shared cache and receive private/no-store output.
  {
    const secret = 'performance-session-secret-0123456789abcdef';
    process.env.WEB_PROXY_SESSION_SECRET = secret;
    try {
      calls.length = 0;
      const page = await handler(req('https://perf.test/session-page', {
        headers: { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
      }), { ip: '198.51.100.27' });
      assert.equal(page.status, 200);
      const cookieHeader = page.headers.get('set-cookie') || '';
      assert.match(cookieHeader, /cm_proxy_session=/);
      const sessionCookie = cookieHeader.split(';')[0];

      const anon1 = await handler(req('https://perf.test/anon-session.css'), { ip: '198.51.100.28' });
      assert.equal(anon1.status, 200);
      assert.notEqual(anon1.headers.get('x-proxy-cache'), 'HIT');
      const anon2 = await handler(req('https://perf.test/anon-session.css'), { ip: '198.51.100.29' });
      assert.equal(anon2.headers.get('x-proxy-cache'), 'HIT', 'anonymous CSS still uses the shared cache when login sessions are enabled');
      assert.equal(anon2.headers.get('x-proxy-upstream-requests'), '0');

      calls.length = 0;
      const cred1 = await handler(req('https://perf.test/private-session.css', {
        headers: { Cookie: sessionCookie, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
      }), { ip: '198.51.100.30' });
      const cred2 = await handler(req('https://perf.test/private-session.css', {
        headers: { Cookie: sessionCookie, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
      }), { ip: '198.51.100.30' });
      assert.notEqual(cred1.headers.get('x-proxy-cache'), 'HIT');
      assert.notEqual(cred2.headers.get('x-proxy-cache'), 'HIT', 'credentialed requests bypass the shared cache');
      assert.match(cred2.headers.get('cache-control') || '', /private|no-store/);
      assert.equal(calls.filter((c) => c.url === 'https://perf.test/private-session.css').length, 2);
      assert.ok(calls.filter((c) => c.url === 'https://perf.test/private-session.css').every((c) => /logged=in/.test(c.headers.get('cookie') || '')), 'session jar cookie is sent upstream only for the matching host');
    } finally {
      delete process.env.WEB_PROXY_SESSION_SECRET;
    }
  }
} finally {
  __setTransportForTests(null);
  __setDnsLookupForTests(null);
  __resetProxyInternalState();
}

console.log('Web proxy performance regression tests passed: timing headers, perf meta/shim, rewrite fast paths and correctness, raw compressed passthrough without recompression, concurrent DNS lookup deduplication, brotli/gzip negotiation, rewritten CSS cache hits, ETag 304, Vary/private/failure cache protection, streamed binary image caching without Set-Cookie replay, and session-enabled anonymous/credentialed cache separation.');
