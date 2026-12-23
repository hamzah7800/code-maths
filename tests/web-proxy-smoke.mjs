import assert from 'node:assert/strict';
import handler from '../netlify/functions/web.mjs';

// Offline tests for the web proxy backend. No real network requests are made.
const BASE = 'https://koma-reader-hz.netlify.app/api/web';
const realFetch = globalThis.fetch;
let fetchCalls = [];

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
    return new Response(JSON.stringify({ method: init.method, body: init.body ? Buffer.from(init.body).toString('utf8') : '' }), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    });
  }
  throw new Error('Unexpected fetch in test: ' + url);
};

try {
  // Health check
  const health = await handler(new Request(BASE + '?health=1'), { ip: '127.0.0.50' });
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  // HTML rewrite + redirect following
  const htmlRes = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://93.184.216.34/start')), { ip: '127.0.0.50' });
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('x-frame-options'), null);
  assert.match(htmlRes.headers.get('content-security-policy') || '', /sandbox/);
  assert.equal(htmlRes.headers.get('access-control-allow-origin'), '*');
  const html = await htmlRes.text();
  assert.ok(html.includes('<base href="https://93.184.216.35/final/page">'), 'adds base href for final URL');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/next?a=1')}`), 'rewrites relative links');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/final/pic.png')}`), 'rewrites image src');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/style.css')}`), 'rewrites stylesheet link');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/search')}`), 'rewrites form action');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/bg.png')}`), 'rewrites inline style url');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/final/img/x.png')}`), 'rewrites style block url');
  assert.ok(html.includes(`/api/web?url=${encodeURIComponent('https://93.184.216.35/final/app.js')}`), 'rewrites script src');
  assert.ok(html.includes('href="#top"'), 'keeps hash links');
  assert.ok(!html.includes('/api/web?url=javascript'), 'does not proxy javascript links');
  assert.ok(!html.includes('integrity='), 'removes SRI attributes');
  assert.ok(!/http-equiv="Content-Security-Policy"/i.test(html), 'removes upstream CSP meta');
  assert.equal(fetchCalls[0].url, 'https://93.184.216.34/start');
  assert.equal(fetchCalls[1].url, 'https://93.184.216.35/final/page');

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
  assert.deepEqual([...new Uint8Array(await imgRes.arrayBuffer())], [255, 216, 255, 217]);

  // POST forwarding
  const postRes = await handler(new Request(BASE + '?url=' + encodeURIComponent('https://93.184.216.34/echo') + '&format=json', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'q=hello'
  }), { ip: '127.0.0.50' });
  assert.equal(postRes.status, 200);
  const postData = await postRes.json();
  assert.equal(postData.method, 'POST');
  assert.equal(postData.body, 'q=hello');

  // Blocked targets and schemes
  for (const bad of ['http://127.0.0.1/', 'http://192.168.1.5/', 'http://169.254.169.254/latest/meta-data/', 'http://localhost/', 'http://[::1]/', 'file:///etc/passwd']) {
    const res = await handler(new Request(BASE + '?url=' + encodeURIComponent(bad) + '&format=json'), { ip: '127.0.0.50' });
    assert.ok(res.status === 400 || res.status === 403, `${bad} should be blocked, got ${res.status}`);
  }
  const js = await handler(new Request(BASE + '?url=' + encodeURIComponent('javascript:alert(1)') + '&format=json'), { ip: '127.0.0.50' });
  assert.equal(js.status, 400);

  // Missing url
  const missing = await handler(new Request(BASE + '?format=json'), { ip: '127.0.0.50' });
  assert.equal(missing.status, 400);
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

  console.log('Web proxy smoke tests passed: health, redirects, HTML/CSS rewriting, binary passthrough, POST, SSRF blocking and disabled mode.');
} finally {
  globalThis.fetch = realFetch;
}
