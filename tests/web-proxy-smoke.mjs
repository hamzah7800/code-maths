import assert from 'node:assert/strict';
import handler from '../netlify/functions/web.mjs';

// Offline tests for the web proxy backend. No real network requests are made.
const BASE = 'https://koma-reader-hz.netlify.app/api/web';
const realFetch = globalThis.fetch;
let fetchCalls = [];
let flakyHits = 0;

globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  fetchCalls.push({ url, init });
  if (url === 'https://93.184.216.34/start') {
    return new Response(null, { status: 302, headers: { Location: 'https://93.184.216.35/final/page' } });
  }
  if (url === 'https://93.184.216.35/final/page') {
    return new Response(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="frame-ancestors 'none'"><link rel="stylesheet" href="/style.css" integrity="sha256-abc"></head>
      <body><a href="/next?a=1">Next</a><img src="pic.png"><a href="#top">Top</a><a href="javascript:alert(1)">Bad</a>
      <form action="/search" method="get"><input name="q"></form><div style="background:url('/bg.png')"></div>
      <style>.x{background:url(img/x.png)}</style><script src="app.js"></script></body></html>`, {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY' }
    });
  }
  if (url.startsWith('https://93.184.216.35/search')) {
    const parsed = new URL(url);
    return new Response(JSON.stringify({ path: parsed.pathname, params: Object.fromEntries(parsed.searchParams.entries()) }), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    });
  }
  if (url === 'https://93.184.216.34/style.css') {
    return new Response('.a{background:url("img/a.png")} @import "/more.css";', {
      status: 200, headers: { 'Content-Type': 'text/css' }
    });
  }
  if (url === 'https://93.184.216.34/photo.jpg') {
    return new Response(new Uint8Array([255, 216, 255, 217]), {
      status: 200, headers: { 'Content-Type': 'image/jpeg' }
    });
  }
  if (url === 'https://93.184.216.34/echo') {
    return new Response(JSON.stringify({
      method: init.method,
      body: init.body ? Buffer.from(init.body).toString('utf8') : '',
      headers: Object.fromEntries(new Headers(init.headers || {}).entries())
    }), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    });
  }
  if (url === 'https://93.184.216.34/api.json') {
    return new Response(JSON.stringify({ ok: true, items: [1, 2, 3] }), {
      status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }
  if (url === 'https://93.184.216.34/clip.mp4') {
    const range = new Headers(init.headers || {}).get('range');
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
  if (url === 'https://93.184.216.34/flaky') {
    flakyHits += 1;
    if (flakyHits === 1) return new Response('busy', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    return new Response(JSON.stringify({ recovered: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (url === 'https://93.184.216.34/redirect-evil') {
    return new Response(null, { status: 302, headers: { Location: 'https://evil.example/secret' } });
  }
  if (url === 'https://93.184.216.34/redirect-local') {
    return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/secret' } });
  }
  if (url === 'https://archive.org/probe') {
    return new Response(JSON.stringify({ response: { numFound: 1, docs: [{ identifier: 'demo' }] } }), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    });
  }
  if (url === 'https://archive.org/timeout') {
    throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  }
  if (url === 'https://cinesrc.st/embed/movie/603') {
    return new Response(null, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (url === 'https://vidsrc.ir/embed/movie/603') {
    return new Response('upstream blocked', { status: 403, headers: { 'Content-Type': 'text/plain' } });
  }
  throw new Error('Unexpected fetch in test: ' + url);
};

try {
  // Health check (strict default allowlist).
  const health = await handler(new Request(BASE + '?health=1'), { ip: '127.0.0.50' });
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.allowlist.custom, false);
  assert.ok(healthBody.allowlist.hosts.includes('archive.org'), 'built-in allowlist includes approved providers');
  for (const host of ['cinesrc.st', 'vidsrc.ir', 'vidsrc2.ru', 'vidsrc.sh']) {
    assert.ok(healthBody.allowlist.hosts.includes(host), `built-in allowlist includes ${host} for provider availability checks`);
  }
  assert.equal(healthBody.features.streamingMedia, true);

  // Default strict allowlist blocks arbitrary public destinations without fetching them.
  const disallowed = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://evil.example/page') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(disallowed.status, 403);
  assert.equal(disallowed.headers.get('x-proxy-error-code'), 'HOST_NOT_ALLOWED');
  assert.equal((await disallowed.json()).code, 'HOST_NOT_ALLOWED');
  assert.equal(fetchCalls.length, 0, 'disallowed hosts must not trigger a network request');

  // Configured allowlist for the offline mock targets.
  process.env.WEB_PROXY_ALLOWED_HOSTS = '93.184.216.34, 93.184.216.35, archive.org';

  // HTML rewrite + redirect following
  const htmlRes = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://93.184.216.34/start')), { ip: '127.0.0.50' });
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('x-frame-options'), null);
  assert.match(htmlRes.headers.get('content-security-policy') || '', /sandbox/);
  assert.equal(htmlRes.headers.get('access-control-allow-origin'), '*');
  assert.match(htmlRes.headers.get('access-control-expose-headers') || '', /Content-Range/);
  const html = await htmlRes.text();
  assert.ok(html.includes('<base href="https://93.184.216.35/final/page">'), 'adds base href for final URL');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/next?a=1')}`), 'rewrites relative links');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/final/pic.png')}`), 'rewrites image src');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/style.css')}`), 'rewrites stylesheet link');
  assert.ok(html.includes('<form action="https://koma-reader-hz.netlify.app/api/web" method="get">'), 'GET form action points at the proxy endpoint');
  assert.ok(html.includes('<input type="hidden" name="url" value="https://93.184.216.35/search">'), 'GET form keeps the upstream target in a hidden input');
  assert.ok(html.includes('<input type="hidden" name="__proxy_form" value="1">'), 'GET form marks itself as a proxy form submission');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/bg.png')}`), 'rewrites inline style url');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/final/img/x.png')}`), 'rewrites style block url');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/final/app.js')}`), 'rewrites script src');
  assert.ok(html.includes('href="#top"'), 'keeps hash links');
  assert.ok(!html.includes('/api/web?url=javascript'), 'does not proxy javascript links');
  assert.ok(!html.includes('integrity='), 'removes SRI attributes');
  assert.ok(!/http-equiv="Content-Security-Policy"/i.test(html), 'removes upstream CSP meta');
  assert.equal(htmlRes.headers.get('cache-control'), 'no-store');
  assert.equal(fetchCalls[0].url, 'https://93.184.216.34/start');
  assert.equal(fetchCalls[1].url, 'https://93.184.216.35/final/page');

  // Proxied GET form submission preserves the target URL and appends form fields to its query.
  const formSubmit = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://93.184.216.35/search?ref=home') + '&__proxy_form=1&q=hello+world&format=json'), { ip: '127.0.0.50' });
  assert.equal(formSubmit.status, 200);
  const formData = await formSubmit.json();
  assert.equal(formData.path, '/search');
  assert.equal(formData.params.ref, 'home', 'existing target query is kept');
  assert.equal(formData.params.q, 'hello world', 'submitted form field reaches the upstream URL');
  assert.equal(formData.params.format, 'json', 'form fields that look like proxy options are still forwarded');
  assert.ok(!('__proxy_form' in formData.params), 'proxy marker is not sent upstream');

  // CSS rewrite
  const cssRes = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://93.184.216.34/style.css')), { ip: '127.0.0.50' });
  assert.equal(cssRes.status, 200);
  const css = await cssRes.text();
  assert.ok(css.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.34/img/a.png')}`));
  assert.ok(css.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.34/more.css')}`));

  // Binary passthrough
  const imgRes = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://93.184.216.34/photo.jpg')), { ip: '127.0.0.50' });
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get('content-type'), 'image/jpeg');
  assert.match(imgRes.headers.get('cache-control') || '', /max-age=600/);
  assert.deepEqual([...new Uint8Array(await imgRes.arrayBuffer())], [255, 216, 255, 217]);

  // JSON passthrough
  const jsonRes = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://93.184.216.34/api.json') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(jsonRes.status, 200);
  assert.match(jsonRes.headers.get('content-type') || '', /application\/json/);
  assert.equal(jsonRes.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await jsonRes.json(), { ok: true, items: [1, 2, 3] });

  // POST forwarding and credential stripping
  const postRes = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://93.184.216.34/echo') + '&format=json', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cookie': 'session=secret',
      'Authorization': 'Bearer private-token',
      'Proxy-Authorization': 'Basic abc'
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

  // Range requests and video streaming (large media must not be buffered or rejected)
  const rangeRes = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://93.184.216.34/clip.mp4'), {
    headers: { Range: 'bytes=0-3' }
  }), { ip: '127.0.0.50' });
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('content-type'), 'video/mp4');
  assert.equal(rangeRes.headers.get('content-range'), 'bytes 0-3/40000000');
  assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
  assert.match(rangeRes.headers.get('cache-control') || '', /max-age=300/);
  assert.deepEqual([...new Uint8Array(await rangeRes.arrayBuffer())], [0, 1, 2, 3]);

  const videoRes = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://93.184.216.34/clip.mp4')), { ip: '127.0.0.50' });
  assert.equal(videoRes.status, 200);
  assert.equal(videoRes.headers.get('content-type'), 'video/mp4');
  assert.deepEqual([...new Uint8Array(await videoRes.arrayBuffer())], [0, 1, 2, 3, 4, 5, 6, 7]);

  // Transient 503 is retried once for GET
  const flakyRes = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://93.184.216.34/flaky') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(flakyRes.status, 200);
  assert.equal(flakyHits, 2, 'a transient 503 should be retried once');
  assert.deepEqual(await flakyRes.json(), { recovered: true });

  // Timeouts return a structured 504 without retrying
  const timeoutRes = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://archive.org/timeout') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(timeoutRes.status, 504);
  assert.equal((await timeoutRes.json()).code, 'TIMEOUT');

  // Redirects cannot escape the allowlist or reach private networks
  for (const path of ['redirect-evil', 'redirect-local']) {
    const res = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://93.184.216.34/' + path) + '&format=json'), { ip: '127.0.0.50' });
    assert.equal(res.status, 403, path + ' redirect must be blocked');
    const body = await res.json();
    assert.ok(['HOST_NOT_ALLOWED', 'LOCAL_HOST', 'PRIVATE_IP'].includes(body.code), 'blocked redirect carries a security error code');
  }
  assert.ok(!fetchCalls.some((call) => /evil\.example|127\.0\.0\.1/.test(call.url)), 'blocked redirects must not be fetched');

  // Disallowed public destinations are rejected; approved provider domains work by default.
  process.env.WEB_PROXY_ALLOWED_HOSTS = '93.184.216.34';
  const notAllowed = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://archive.org/probe') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(notAllowed.status, 403, 'custom allowlist replaces defaults');
  delete process.env.WEB_PROXY_ALLOWED_HOSTS;
  const archiveOk = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://archive.org/probe') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(archiveOk.status, 200, 'approved provider is allowed by the default allowlist');
  assert.equal((await archiveOk.json()).response.numFound, 1);

  // Anix provider availability uses HEAD through the proxy with an approved host.
  const beforeHead = fetchCalls.length;
  const headRes = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://cinesrc.st/embed/movie/603'), { method: 'HEAD' }), { ip: '127.0.0.50' });
  assert.equal(headRes.status, 200, 'approved Anix embed host is allowed for availability checks');
  assert.equal(headRes.headers.get('x-upstream-status'), '200');
  assert.equal(fetchCalls[beforeHead].init.method, 'HEAD');
  assert.equal(fetchCalls[beforeHead].url, 'https://cinesrc.st/embed/movie/603');

  // An upstream non-2xx response still reports its real status to HEAD probes.
  const headBlocked = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://vidsrc.ir/embed/movie/603'), { method: 'HEAD' }), { ip: '127.0.0.50' });
  assert.equal(headBlocked.headers.get('x-upstream-status'), '403');
  assert.equal(headBlocked.status, 403);

  // Blocked targets and schemes
  process.env.WEB_PROXY_ALLOWED_HOSTS = '93.184.216.34';
  for (const bad of ['http://127.0.0.1/', 'http://192.168.1.5/', 'http://169.254.169.254/latest/meta-data/', 'http://localhost/', 'http://[::1]/', 'file:///etc/passwd', 'http://93.184.216.34:8080/']) {
    const res = await handler(new Request(BASE + '?url=' + encodeURIComponent(bad) + '&format=json'), { ip: '127.0.0.50' });
    assert.ok(res.status === 400 || res.status === 403, `${bad} should be blocked, got ${res.status}`);
  }
  // IPv4-compatible / IPv4-mapped IPv6 literals are rejected even when allowlisted.
  process.env.WEB_PROXY_ALLOWED_HOSTS = '93.184.216.34, ::7f00:1, ::ffff:93.184.216.34';
  const beforeV6 = fetchCalls.length;
  for (const bad of ['http://[::7f00:1]/', 'http://[::127.0.0.1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:93.184.216.34]/', 'http://[0:0:0:0:0:ffff:7f00:1]/']) {
    const res = await handler(new Request(BASE + '?url=' + encodeURIComponent(bad) + '&format=json'), { ip: '127.0.0.50' });
    assert.equal(res.status, 403, `${bad} should be blocked`);
    assert.equal((await res.json()).code, 'PRIVATE_IP', `${bad} should be treated as a private address`);
  }
  assert.equal(fetchCalls.length, beforeV6, 'blocked IPv6 literals must not trigger a fetch');
  process.env.WEB_PROXY_ALLOWED_HOSTS = '93.184.216.34';
  const js = await handler(new Request(BASE + '?url=' + encodeURIComponent('javascript:alert(1)') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(js.status, 400);

  // Missing url
  const missing = await handler(new Request(BASE + '?format=json'), { ip: '127.0.0.50' });
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).code, 'MISSING_URL');
  const missingHtml = await handler(new Request(BASE), { ip: '127.0.0.50' });
  assert.equal(missingHtml.status, 400);
  assert.match(await missingHtml.text(), /Missing address/);

  // OPTIONS
  const options = await handler(new Request(BASE, { method: 'OPTIONS' }), { ip: '127.0.0.50' });
  assert.equal(options.status, 204);
  assert.equal(options.headers.get('access-control-allow-origin'), '*');

  // Disabled switch
  process.env.WEB_PROXY_ENABLED = 'false';
  const disabled = await handler(new Request(BASE + '?health=1'), { ip: '127.0.0.50' });
  assert.equal(disabled.status, 503);
  delete process.env.WEB_PROXY_ENABLED;
  delete process.env.WEB_PROXY_ALLOWED_HOSTS;

  console.log('Web proxy smoke tests passed: allowlist, redirects, HTML/CSS rewriting, JSON/images/media streaming, ranges, retries, timeouts, credential stripping, SSRF blocking and disabled mode.');
} finally {
  globalThis.fetch = realFetch;
  delete process.env.WEB_PROXY_ENABLED;
  delete process.env.WEB_PROXY_ALLOWED_HOSTS;
}
