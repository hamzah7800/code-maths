import assert from 'node:assert/strict';
import handler, {
  validateTarget,
  __setTransportForTests,
  __setDnsLookupForTests,
  __resetProxyInternalState,
  __rawHeadersToHeadersForTests
} from '../netlify/functions/web.mjs';
import {
  SESSION_LIMITS,
  sessionConfig,
  createEmptyJar,
  applySetCookie,
  cookieHeaderFor,
  decryptJar,
  encryptJar
} from '../proxy-lib/sessions.mjs';

// Offline Web Proxy 13.3 security/reliability audit tests. No real DNS or network is used.
const SECRET = 'audit-session-secret-0123456789abcdef';
const BASE = 'https://proxy.test/api/web';
const proxied = (target, extra = '') => `${BASE}?url=${encodeURIComponent(target)}${extra}`;

const DNS = {};
const calls = [];
function setDns(host, records) { DNS[host] = records; }
function upstream(body, { status = 200, headers = {}, setCookies = [] } = {}) {
  const response = new Response(body, { status, headers });
  if (setCookies.length) Object.defineProperty(response, '__cmSetCookies', { value: setCookies });
  return response;
}

__setDnsLookupForTests(async (host) => {
  const records = DNS[host];
  if (!records) throw new Error('ENOTFOUND ' + host);
  return records;
});

let throwingTransport = null;
__setTransportForTests(async (spec) => {
  const url = new URL(spec.url);
  const headers = new Headers(spec.headers || {});
  calls.push({ url: spec.url, method: spec.method, headers, addresses: spec.addresses });
  if (throwingTransport) await throwingTransport(spec, url);
  if (url.hostname === 'redirect.test') {
    if (url.pathname === '/loop-a') return upstream('', { status: 302, headers: { Location: 'https://redirect.test/loop-b' } });
    if (url.pathname === '/loop-b') return upstream('', { status: 302, headers: { Location: '/loop-a' } });
    if (url.pathname === '/cross') return upstream('', { status: 302, headers: { Location: 'https://other.test/landing' } });
    if (url.pathname === '/to-private') return upstream('', { status: 302, headers: { Location: 'http://private.test/secret' } });
    if (url.pathname === '/self') return upstream('', { status: 302, headers: { Location: '/self' } });
  }
  if (url.hostname === 'other.test' && url.pathname === '/landing') {
    return upstream('landed', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  if (url.hostname === 'pinned.test' && url.pathname === '/ok') {
    return upstream('ok', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  if (url.hostname === 'stream.test' && url.pathname === '/range') {
    const bytes = Uint8Array.from({ length: 100 }, (_, i) => i);
    return new Response(bytes, {
      status: 206,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Range': 'bytes 0-99/1000',
        'Accept-Ranges': 'bytes',
        'Content-Length': '100',
        'Cache-Control': 'no-store'
      }
    });
  }
  if (url.hostname === 'stream.test' && url.pathname === '/wasm-nolength') {
    const chunks = [Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0]), Uint8Array.from([1, 7, 1, 96, 2, 127, 127, 1, 127])];
    let index = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (index >= chunks.length) { controller.close(); return; }
        controller.enqueue(chunks[index++]);
      }
    });
    return new Response(body, { headers: { 'Content-Type': 'application/wasm', 'Cache-Control': 'no-store' } });
  }
  if (url.hostname === 'stream.test' && url.pathname === '/big-declared') {
    return upstream('should not be read', { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(999999999) } });
  }
  if (url.hostname === 'stream.test' && url.pathname === '/chunked-over') {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream({ pull(controller) { if (sent >= 20) { controller.close(); return; } sent++; controller.enqueue(chunk); } });
    return new Response(body, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } });
  }
  if (url.hostname === 'stream.test' && url.pathname === '/chunked-small') {
    let sent = 0;
    const body = new ReadableStream({ pull(controller) { if (sent >= 2) { controller.close(); return; } sent++; controller.enqueue(new Uint8Array(1024)); } });
    return new Response(body, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } });
  }
  if (url.hostname === 'stream.test' && url.pathname === '/interrupted') {
    let sent = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (sent === 0) { sent++; controller.enqueue(Uint8Array.from([1, 2, 3, 4])); return; }
        controller.error(new Error('upstream socket reset'));
      }
    });
    return new Response(body, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } });
  }
  if (url.hostname === 'abort.test') {
    return await new Promise((resolve, reject) => {
      spec.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      setTimeout(() => reject(new Error('abort-test-timeout')), 500);
    });
  }
  if (url.hostname === 'timeout.test') throw Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
  if (url.hostname === 'internal.test') throw Object.assign(new Error('raw internal detail 10.9.8.7 socket failure'), { status: 500, code: 'ECONNRESET' });
  if (url.hostname === 'tlsbad.test') throw Object.assign(new Error('certificate has expired'), { code: 'CERT_HAS_EXPIRED' });
  return upstream('not-found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
});

function withSecret(fn) {
  const previous = process.env.WEB_PROXY_SESSION_SECRET;
  process.env.WEB_PROXY_SESSION_SECRET = SECRET;
  return Promise.resolve().then(fn).finally(() => {
    if (previous === undefined) delete process.env.WEB_PROXY_SESSION_SECRET;
    else process.env.WEB_PROXY_SESSION_SECRET = previous;
  });
}
async function expectCode(promise, code, status) {
  let caught = null;
  try { await promise; } catch (error) { caught = error; }
  assert.ok(caught, 'expected rejection ' + code);
  assert.equal(caught.code, code, 'expected ' + code + ', got ' + caught.code + ': ' + caught.message);
  if (status != null) assert.equal(caught.status, status);
  return caught;
}

try {
  // ---------- Destination validation: reserved/embedded/encoded forms ----------
  for (const url of [
    'http://192.0.2.1/', 'http://192.88.99.1/',
    'http://[3fff::1]/', 'http://[5f00::1]/', 'http://[2001:1::1]/', 'http://[2001:3::1]/', 'http://[2001:4:112::1]/',
    'http://[::ffff:127.0.0.1]/', 'http://[::ffff:5db8:d822]/', 'http://0x7f000001/', 'http://2130706433/'
  ]) {
    await withSecret(async () => {
      await expectCode(validateTarget(url), 'PRIVATE_IP', 403);
    });
  }
  for (const url of ['http://[fe80::1%25eth0]/', 'http://[::1%25lo]/']) {
    let caught = null;
    try { await validateTarget(url); } catch (error) { caught = error; }
    assert.ok(caught && ['INVALID_HOST', 'INVALID_URL'].includes(caught.code), 'IPv6 zone ID is rejected, got ' + (caught && caught.code));
  }
  await expectCode(validateTarget('ftp://example.com/'), 'BAD_SCHEME', 400);
  await expectCode(validateTarget('https://user:pass@example.com/'), 'CREDENTIALS_IN_URL', 400);
  await expectCode(validateTarget('https://example.com:8443/'), 'BAD_PORT', 400);

  // ---------- DNS rebinding / multi-record validation / pinning ----------
  setDns('pinned.test', [
    { address: '93.184.216.88', family: 4 },
    { address: '93.184.216.89', family: 4 }
  ]);
  calls.length = 0;
  const pinnedRes = await handler(new Request(proxied('https://pinned.test/ok', '&format=json')), { ip: '198.51.100.20' });
  assert.equal(pinnedRes.status, 200);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].addresses, [
    { address: '93.184.216.88', family: 4 },
    { address: '93.184.216.89', family: 4 }
  ], 'every validated public address is handed to the pinned transport');

  setDns('mixed.test', [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }]);
  calls.length = 0;
  const mixedRes = await handler(new Request(proxied('https://mixed.test/secret', '&format=json')), { ip: '198.51.100.21' });
  assert.equal(mixedRes.status, 403);
  assert.equal((await mixedRes.json()).code, 'PRIVATE_IP');
  assert.equal(calls.length, 0, 'a mixed public/private DNS answer opens no socket');

  for (const [host, records] of [
    ['flip-a.test', [{ address: '93.184.216.70', family: 4 }]],
    ['badfamily.test', [{ address: '93.184.216.71', family: 6 }]],
    ['badaddr.test', [{ address: 'not-an-ip', family: 4 }]],
    ['emptyrec.test', [null]]
  ]) setDns(host, records);
  __resetProxyInternalState();
  const beforeFlip = await validateTarget('https://flip-a.test/');
  assert.equal(beforeFlip.addresses[0].address, '93.184.216.70');
  __resetProxyInternalState();
  setDns('flip-a.test', [{ address: '127.0.0.1', family: 4 }]);
  await expectCode(validateTarget('https://flip-a.test/'), 'PRIVATE_IP', 403);
  for (const host of ['badfamily.test', 'badaddr.test', 'emptyrec.test']) {
    __resetProxyInternalState();
    await expectCode(validateTarget('https://' + host + '/'), 'DNS_FAILED', 502);
  }
  setDns('private.test', [{ address: '127.0.0.1', family: 4 }]);
  setDns('redirect.test', [{ address: '93.184.216.72', family: 4 }]);
  setDns('other.test', [{ address: '93.184.216.73', family: 4 }]);
  setDns('stream.test', [{ address: '93.184.216.74', family: 4 }]);
  setDns('abort.test', [{ address: '93.184.216.75', family: 4 }]);
  setDns('timeout.test', [{ address: '93.184.216.76', family: 4 }]);
  setDns('tlsbad.test', [{ address: '93.184.216.77', family: 4 }]);
  setDns('internal.test', [{ address: '93.184.216.78', family: 4 }]);

  // ---------- Redirect validation: loops, revalidation, cross-host header stripping ----------
  __resetProxyInternalState();
  const loopRes = await handler(new Request(proxied('https://redirect.test/loop-a', '&format=json')), { ip: '198.51.100.22' });
  assert.equal(loopRes.status, 502);
  assert.equal((await loopRes.json()).code, 'REDIRECT_LOOP');
  const selfRes = await handler(new Request(proxied('https://redirect.test/self', '&format=json')), { ip: '198.51.100.22' });
  assert.equal(selfRes.status, 502);
  assert.equal((await selfRes.json()).code, 'REDIRECT_LOOP');

  const privateRedirect = await handler(new Request(proxied('https://redirect.test/to-private', '&format=json')), { ip: '198.51.100.22' });
  assert.equal(privateRedirect.status, 403);
  assert.equal((await privateRedirect.json()).code, 'PRIVATE_IP', 'a redirect to a private target is revalidated and blocked');
  assert.equal(calls.some((c) => c.url.startsWith('http://private.test/')), false, 'blocked redirect target never opens a socket');

  await withSecret(async () => {
    calls.length = 0;
    const crossRes = await handler(new Request(proxied('https://redirect.test/cross', '&format=json') + '&__ref=' + encodeURIComponent('https://page.test/'), {
      headers: {
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Dest': 'document',
        Authorization: 'Bearer page-secret'
      }
    }), { ip: '198.51.100.23' });
    assert.equal(crossRes.status, 200);
    const firstCall = calls.find((c) => c.url.startsWith('https://redirect.test/cross'));
    const secondCall = calls.find((c) => c.url.startsWith('https://other.test/landing'));
    assert.ok(firstCall && secondCall, 'both redirect hops were fetched');
    assert.equal(firstCall.headers.get('authorization'), 'Bearer page-secret');
    assert.equal(firstCall.headers.get('referer'), 'https://page.test/');
    assert.equal(secondCall.headers.get('authorization'), null, 'Authorization is not forwarded across a host-changing redirect');
    assert.equal(secondCall.headers.get('referer'), null, 'Referer is not forwarded across a host-changing redirect');
  });

  // ---------- TLS and timeout error classification ----------
  const tlsRes = await handler(new Request(proxied('https://tlsbad.test/', '&format=json')), { ip: '198.51.100.24' });
  assert.equal(tlsRes.status, 502);
  assert.equal((await tlsRes.json()).code, 'TLS_FAILED');
  const timeoutRes = await handler(new Request(proxied('https://timeout.test/', '&format=json')), { ip: '198.51.100.24' });
  assert.equal(timeoutRes.status, 504);
  assert.equal((await timeoutRes.json()).code, 'TIMEOUT');
  const internalRes = await handler(new Request(proxied('https://internal.test/', '&format=json')), { ip: '198.51.100.26' });
  assert.equal(internalRes.status, 502, 'unexpected internal errors use the generic 502 error path');
  const internalBody = await internalRes.json();
  assert.equal(internalBody.code, 'PROXY_ERROR');
  assert.equal(internalBody.error, 'The proxy could not complete that request because of an internal error.');
  assert.equal(JSON.stringify(internalBody).includes('10.9.8.7'), false, 'raw internal error details and addresses are not exposed');

  // ---------- Streaming, Range, missing Content-Length, size caps, abort ----------
  calls.length = 0;
  const rangeRes = await handler(new Request(proxied('https://stream.test/range'), { headers: { Range: 'bytes=0-99' } }), { ip: '198.51.100.25' });
  assert.equal(rangeRes.status, 206, '206 Partial Content is preserved');
  assert.equal(rangeRes.headers.get('content-range'), 'bytes 0-99/1000');
  assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
  assert.equal(rangeRes.headers.get('content-type'), 'application/pdf');
  const rangeBytes = new Uint8Array(await rangeRes.arrayBuffer());
  assert.equal(rangeBytes.length, 100);
  assert.equal(rangeBytes[0], 0);
  assert.equal(rangeBytes[99], 99, 'range bytes pass through unmodified');
  assert.equal(calls[0].headers.get('range'), 'bytes=0-99', 'Range header reaches the upstream');

  const wasmRes = await handler(new Request(proxied('https://stream.test/wasm-nolength')), { ip: '198.51.100.25' });
  assert.equal(wasmRes.status, 200);
  assert.equal(wasmRes.headers.get('content-type'), 'application/wasm');
  assert.equal(wasmRes.headers.get('content-length'), null, 'missing upstream Content-Length is not invented');
  const wasmBody = Buffer.from(await wasmRes.arrayBuffer());
  assert.deepEqual(Array.from(wasmBody), [0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127], 'binary body is complete, never an empty binary');

  // An upstream that cuts off mid-body must surface an error instead of a silent 200 success.
  const interruptedRes = await handler(new Request(proxied('https://stream.test/interrupted')), { ip: '198.51.100.25' });
  assert.equal(interruptedRes.status, 200);
  await assert.rejects(() => interruptedRes.arrayBuffer(), 'an interrupted upstream stream errors the client body instead of returning fake success');

  const bigRes = await handler(new Request(proxied('https://stream.test/big-declared', '&format=json')), { ip: '198.51.100.25' });
  assert.equal(bigRes.status, 502);
  const bigBody = await bigRes.json();
  assert.equal(bigBody.code, 'TOO_LARGE');
  assert.equal(bigBody.limitScope, 'proxy', 'a local/node deployment reports the proxy size limit, not a platform limit');

  // ---------- Serverless (Netlify Functions) streamed-response limit guard ----------
  const previousLambdaName = process.env.AWS_LAMBDA_FUNCTION_NAME;
  process.env.AWS_LAMBDA_FUNCTION_NAME = 'test-web-proxy';
  try {
    __resetProxyInternalState();
    const platformHealth = await (await handler(new Request(BASE + '?health=1'), { ip: '198.51.100.30' })).json();
    assert.equal(platformHealth.deployment.serverless, true, 'serverless runtime is detected for stream limits');
    assert.equal(platformHealth.deployment.platform, 'netlify-functions');
    assert.equal(platformHealth.limits.effectiveBinaryLimitBytes, 19 * 1024 * 1024, 'serverless binary streaming is capped below Netlify\'s 20 MB platform limit');
    assert.equal(platformHealth.limits.effectiveMediaLimitBytes, 19 * 1024 * 1024, 'serverless media streaming uses the same safety cap');
    assert.equal(platformHealth.limits.platformStreamLimitBytes, 19 * 1024 * 1024);
    const platformRes = await handler(new Request(proxied('https://stream.test/big-declared', '&format=json')), { ip: '198.51.100.31' });
    assert.equal(platformRes.status, 502, 'an oversized response fails before streaming on a serverless runtime');
    const platformBody = await platformRes.json();
    assert.equal(platformBody.code, 'TOO_LARGE');
    assert.equal(platformBody.limitScope, 'platform');
    assert.equal(platformBody.limitBytes, 19 * 1024 * 1024);
    assert.match(platformBody.error, /Netlify.*20 MB/i, 'the error names the Netlify platform limitation');
    assert.equal(platformRes.headers.get('x-proxy-limit-scope'), 'platform');
    assert.equal(platformRes.headers.get('x-proxy-stream-limit'), String(19 * 1024 * 1024));
    assert.equal(platformRes.headers.get('access-control-expose-headers').includes('X-Proxy-Limit-Scope'), true, 'diagnostics can read the limit scope header');
    const chunkedOverRes = await handler(new Request(proxied('https://stream.test/chunked-over', '&format=json')), { ip: '198.51.100.32' });
    assert.equal(chunkedOverRes.status, 502, 'an oversized chunked non-media download fails before the 200 status is sent on serverless');
    const chunkedOverBody = await chunkedOverRes.json();
    assert.equal(chunkedOverBody.code, 'TOO_LARGE');
    assert.equal(chunkedOverBody.limitScope, 'platform');
    assert.equal(chunkedOverRes.headers.get('x-proxy-limit-scope'), 'platform');
    const chunkedSmallRes = await handler(new Request(proxied('https://stream.test/chunked-small')), { ip: '198.51.100.33' });
    assert.equal(chunkedSmallRes.status, 200);
    assert.equal(chunkedSmallRes.headers.get('content-length'), '2048', 'buffered chunked responses get an explicit Content-Length');
    assert.equal((await chunkedSmallRes.arrayBuffer()).byteLength, 2048);
  } finally {
    if (previousLambdaName === undefined) delete process.env.AWS_LAMBDA_FUNCTION_NAME;
    else process.env.AWS_LAMBDA_FUNCTION_NAME = previousLambdaName;
  }
  __resetProxyInternalState();

  const controller = new AbortController();
  const abortPromise = handler(new Request(proxied('https://abort.test/', '&format=json'), { signal: controller.signal }), { ip: '198.51.100.26' });
  setTimeout(() => controller.abort(), 25);
  const abortRes = await abortPromise;
  assert.equal(abortRes.status, 499);
  assert.equal((await abortRes.json()).code, 'CANCELLED');

  // ---------- Hop-by-hop headers, including Connection-nominated headers ----------
  const cleaned = __rawHeadersToHeadersForTests({
    'connection': 'keep-alive, X-Internal, X-Secret-Hop',
    'keep-alive': 'timeout=5',
    'x-internal': 'drop-me',
    'x-secret-hop': 'drop-me-too',
    'x-keep': 'keep-me',
    'transfer-encoding': 'chunked',
    'set-cookie': 'hidden=1'
  });
  assert.equal(cleaned.get('x-internal'), null, 'Connection-nominated header is stripped');
  assert.equal(cleaned.get('x-secret-hop'), null, 'every Connection-nominated header is stripped');
  assert.equal(cleaned.get('keep-alive'), null);
  assert.equal(cleaned.get('transfer-encoding'), null);
  assert.equal(cleaned.get('set-cookie'), null);
  assert.equal(cleaned.get('x-keep'), 'keep-me');

  // ---------- Cookie/session hardening: caps, prefixes, public suffixes, expiry ----------
  const limits = SESSION_LIMITS;
  assert.equal(limits.maxCookiesPerHost, 32);
  const hostJar = createEmptyJar(1000);
  for (let i = 0; i < 40; i++) applySetCookie(hostJar, `c${i}=v${i}; Path=/`, 'https://many.test/', 1000 + i);
  assert.equal(hostJar.cookies.filter((c) => c.domain === 'many.test').length, limits.maxCookiesPerHost, 'per-host cookie count is capped');
  assert.equal(hostJar.cookies.some((c) => c.name === 'c0'), false, 'oldest host cookies are evicted');
  assert.equal(hostJar.cookies.some((c) => c.name === 'c39'), true);

  const byteJar = createEmptyJar(1000);
  for (let i = 0; i < 30; i++) applySetCookie(byteJar, `big${i}=${'x'.repeat(4000)}; Path=/`, `https://host${i}.test/`, 1000 + i);
  const valueBytes = byteJar.cookies.reduce((sum, c) => sum + Buffer.byteLength(c.value, 'utf8'), 0);
  assert.ok(valueBytes <= limits.maxJarValueBytes, 'total cookie value bytes stay under the jar cap');
  assert.ok(byteJar.cookies.length < 30, 'oldest cookies are evicted to satisfy the byte cap');

  const prefixJar = createEmptyJar(1000);
  assert.equal(applySetCookie(prefixJar, '__Secure-a=1; Path=/; Secure', 'https://prefix.test/', 1000), true);
  assert.equal(applySetCookie(prefixJar, '__Secure-b=1; Path=/', 'https://prefix.test/', 1001), false, '__Secure- requires Secure');
  assert.equal(applySetCookie(prefixJar, '__Secure-c=1; Path=/; Secure', 'http://prefix.test/', 1002), false, '__Secure- requires HTTPS');
  assert.equal(applySetCookie(prefixJar, '__Host-a=1; Path=/; Secure', 'https://prefix.test/', 1003), true);
  assert.equal(applySetCookie(prefixJar, '__Host-b=1; Path=/; Secure; Domain=prefix.test', 'https://prefix.test/', 1004), false, '__Host- rejects Domain');
  assert.equal(applySetCookie(prefixJar, '__Host-c=1; Path=/app; Secure', 'https://prefix.test/', 1005), false, '__Host- requires Path=/');
  assert.equal(applySetCookie(prefixJar, '__Host-d=1; Path=/; Secure', 'http://prefix.test/', 1006), false, '__Host- requires HTTPS');

  const domainJar = createEmptyJar(1000);
  assert.equal(applySetCookie(domainJar, 'x=1; Domain=co.uk; Path=/', 'https://foo.co.uk/', 1000), false, 'public suffix co.uk rejected');
  assert.equal(applySetCookie(domainJar, 'x=1; Domain=github.io; Path=/', 'https://foo.github.io/', 1000), false, 'shared hosting suffix rejected');
  assert.equal(applySetCookie(domainJar, 'x=1; Domain=example.co.uk; Path=/', 'https://foo.example.co.uk/', 1000), true, 'legitimate parent domain allowed');
  assert.equal(applySetCookie(domainJar, 'y=1; Domain=evil.test; Path=/', 'https://foo.example.co.uk/', 1000), false, 'sibling domain rejected');

  const badJar = createEmptyJar(1000);
  assert.equal(applySetCookie(badJar, `bad=${'y'.repeat(4097)}; Path=/`, 'https://a.test/', 1000), false, 'oversized value rejected');
  assert.equal(applySetCookie(badJar, 'bad=a\nb; Path=/', 'https://a.test/', 1000), false, 'control characters rejected');
  assert.equal(applySetCookie(badJar, `${'n'.repeat(129)}=1; Path=/`, 'https://a.test/', 1000), false, 'oversized name rejected');
  assert.equal(applySetCookie(badJar, `long=1; Path=/${'a'.repeat(600)}`, 'https://a.test/', 1000), true);
  assert.ok(badJar.cookies[0].path.length <= limits.maxCookiePathChars, 'cookie path length is bounded');
  applySetCookie(badJar, 'huge=1; Path=/; Max-Age=999999999', 'https://a.test/', 1000);
  const huge = badJar.cookies.find((c) => c.name === 'huge');
  assert.ok(huge.expires <= 1000 + limits.maxCookieAgeMs + 1, 'cookie expiry is capped to a bounded lifetime');
  applySetCookie(badJar, 'none=1; Path=/; SameSite=None', 'https://a.test/', 1000);
  const noneCookie = badJar.cookies.find((c) => c.name === 'none');
  assert.equal(noneCookie.sameSite, 'Lax', 'SameSite=None without Secure is downgraded to Lax');
  assert.equal(cookieHeaderFor(badJar, 'https://b.test/', 2000), '', 'cookies never cross hosts');

  // Tampered/oversized raw jars are bounded by normalizeJar during decryption.
  const rawCookies = [];
  for (let hostIndex = 0; hostIndex < 45; hostIndex++) {
    for (let i = 0; i < 6; i++) rawCookies.push({ name: `n${i}`, value: 'v'.repeat(100), domain: `h${hostIndex}.test`, hostOnly: true, path: '/', secure: true, httpOnly: false, sameSite: 'Lax', expires: 0, createdAt: hostIndex * 10 + i });
  }
  const rawJar = { v: 1, sid: 'abcdefghijklmnopqrstuv', iat: 1000, cookies: rawCookies };
  const normalized = decryptJar(encryptJar(rawJar, SECRET), SECRET);
  assert.ok(normalized, 'valid encrypted jar decrypts');
  assert.ok(normalized.cookies.length <= limits.maxCookies, 'normalized jar enforces total cookie cap');
  for (const host of new Set(normalized.cookies.map((c) => c.domain))) {
    assert.ok(normalized.cookies.filter((c) => c.domain === host).length <= limits.maxCookiesPerHost, 'normalized jar enforces per-host cap');
  }
  assert.equal(sessionConfig({ WEB_PROXY_SESSION_SECRET: SECRET }).limits.maxCookiesPerHost, limits.maxCookiesPerHost, 'health config exposes cookie limits');

  console.log('Web Proxy 13.3 audit tests passed: SSRF reserved ranges/IPv6/encoded IPs, multi-record/changing/invalid DNS with pinning, redirect loops/private targets/cross-host header stripping, TLS/timeout classification, Range/206 and missing-Content-Length streams, serverless/Netlify stream-limit enforcement, abort cancellation, Connection-nominated hop header stripping, and bounded/tamper-resistant cookie jar limits.');
} finally {
  __setTransportForTests(null);
  __setDnsLookupForTests(null);
  __resetProxyInternalState();
}
