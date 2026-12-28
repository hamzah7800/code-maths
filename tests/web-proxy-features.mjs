import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { createHmac } from 'node:crypto';
import handler, {
  __setTransportForTests,
  __setDnsLookupForTests,
  __resetProxyInternalState
} from '../netlify/functions/web.mjs';
import {
  base32Encode,
  base32Decode,
  encodeSiteLabel,
  decodeSiteLabel,
  siteOriginForTarget,
  siteOriginConfigFromEnv,
  siteOriginSummary,
  rewriteSameOriginText,
  rewriteSetCookie,
  createSiteOriginServer
} from '../proxy-lib/site-origin.mjs';
import { buildIcePayload } from '../warp-gateway.mjs';

// Offline tests for Web Proxy 12.0 isolated service-worker origins, WebRTC ICE/TURN config and EME passthrough policy.

// ---------- Site-origin encoding ----------
{
  const bytes = Buffer.from('hello.example');
  assert.deepEqual(base32Decode(base32Encode(bytes)), bytes, 'base32 round-trips');
  assert.equal(base32Decode('invalid0'), null);
  const label = encodeSiteLabel('https://example.com/path');
  assert.match(label, /^s-[a-z2-7]+$/);
  assert.deepEqual(decodeSiteLabel(label), { scheme: 'https', host: 'example.com' });
  assert.match(encodeSiteLabel('http://example.com/'), /^h-/);
  assert.equal(encodeSiteLabel('ftp://example.com/'), '');
  assert.equal(encodeSiteLabel('https://user:pass@example.com/'), '');
  assert.equal(encodeSiteLabel('https://' + 'a'.repeat(38) + '.com/'), '', 'hostnames too long for one DNS label are refused honestly');
  assert.equal(decodeSiteLabel('bad-label'), null);
  const cfg = { enabled: true, domain: 'localhost', scheme: 'http', port: 8790, publicPort: 8790, note: '' };
  assert.equal(siteOriginForTarget('https://example.com/a?b=1#c', cfg), `http://s-${base32Encode(Buffer.from('example.com'))}.localhost:8790/a?b=1#c`);
  assert.equal(siteOriginForTarget('https://example.com/', { ...cfg, enabled: false }), '');
  assert.equal(siteOriginForTarget('https://example.com/', { ...cfg, scheme: 'https', publicPort: 443 }), `https://s-${base32Encode(Buffer.from('example.com'))}.localhost/`);
  assert.equal(siteOriginConfigFromEnv({}).enabled, false);
  const envCfg = siteOriginConfigFromEnv({ PROXY_SITE_DOMAIN: 'proxy.example.com', PROXY_SITE_SCHEME: 'https', PROXY_SITE_PORT: '8790' });
  assert.equal(envCfg.domain, 'proxy.example.com');
  assert.equal(envCfg.scheme, 'https');
  assert.equal(siteOriginSummary(envCfg).enabled, true);
}

// ---------- Same-origin rewriting and cookie attributes ----------
{
  const target = new URL('https://example.com/app/page');
  const html = '<!doctype html><html><head><base href="https://example.com/app/"><link rel="stylesheet" href="https://example.com/style.css" integrity="sha384-abc"></head><body>' +
    '<a href="https://example.com/next">Next</a><img src="//example.com/img.png"><a href="https://other.example/x">Other</a>' +
    '<script>fetch("https://example.com/api/data"); const u = "https://example.com.evil.test/";</script></body></html>';
  const rewritten = rewriteSameOriginText(html, target, { html: true });
  assert.equal(rewritten.includes('<base'), false, 'upstream <base> is removed so absolute URLs cannot escape the isolated origin');
  assert.equal(rewritten.includes('integrity='), false, 'SRI integrity is removed when URLs are rewritten');
  assert.ok(rewritten.includes('href="/style.css"'));
  assert.ok(rewritten.includes('href="/next"'));
  assert.ok(rewritten.includes('src="/img.png"'));
  assert.ok(rewritten.includes('fetch("/api/data")'));
  assert.ok(rewritten.includes('https://other.example/x'), 'third-party origins are left alone');
  assert.ok(rewritten.includes('https://example.com.evil.test/'), 'only exact upstream-host URLs are rewritten');
  const css = rewriteSameOriginText('.a{background:url("https://example.com/bg.png")} @import "https://other.example/a.css";', target);
  assert.ok(css.includes('url("/bg.png")'));
  assert.ok(css.includes('https://other.example/a.css'));
  assert.equal(rewriteSetCookie('sid=1; Domain=.example.com; Path=/; HttpOnly; Secure'), 'sid=1; Path=/; HttpOnly; Secure', 'Domain is stripped so the browser stores the cookie only on the isolated site origin');
}

// ---------- Isolated site-origin server ----------
const DNS = {
  'site.test': [{ address: '93.184.216.34', family: 4 }],
  'other.test': [{ address: '93.184.216.35', family: 4 }],
  'private.test': [{ address: '127.0.0.1', family: 4 }]
};
__setDnsLookupForTests(async (host) => {
  if (!DNS[host]) throw new Error('ENOTFOUND ' + host);
  return DNS[host];
});
const upstreamSeen = [];
function upstreamResponse(body, { status = 200, headers = {}, setCookies = [] } = {}) {
  const response = new Response(body, { status, headers });
  Object.defineProperty(response, '__cmSetCookies', { value: setCookies });
  return response;
}
__setTransportForTests(async (spec) => {
  const url = new URL(spec.url);
  const headers = new Headers(spec.headers || {});
  upstreamSeen.push({ url: spec.url, method: spec.method, headers: Object.fromEntries(headers.entries()) });
  if (url.hostname === 'site.test' && url.pathname === '/') {
    return upstreamResponse('<!doctype html><html><head><base href="https://site.test/app/"></head><body><h1>Site</h1><a href="https://site.test/page">Page</a><script>fetch("https://site.test/api")</script></body></html>', {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
      setCookies: ['sid=upstream-login; Domain=site.test; Path=/; HttpOnly; SameSite=Lax', 'theme=dark; Path=/; SameSite=Lax']
    });
  }
  if (url.hostname === 'site.test' && url.pathname === '/sw.js') {
    return upstreamResponse("self.addEventListener('fetch', () => {});", { headers: { 'Content-Type': 'application/javascript; charset=utf-8' } });
  }
  if (url.hostname === 'site.test' && url.pathname === '/redirect-same') {
    return upstreamResponse('', { status: 302, headers: { Location: 'https://site.test/target?q=1' } });
  }
  if (url.hostname === 'site.test' && url.pathname === '/redirect-other') {
    return upstreamResponse('', { status: 302, headers: { Location: 'https://other.test/login' } });
  }
  if (url.hostname === 'site.test' && url.pathname === '/redirect-local') {
    return upstreamResponse('', { status: 302, headers: { Location: 'http://private.test/secret' } });
  }
  if (url.hostname === 'site.test' && url.pathname === '/account') {
    return upstreamResponse(JSON.stringify({ cookie: headers.get('cookie') || '', origin: headers.get('origin') || '', method: spec.method, body: spec.body ? spec.body.toString() : '' }), { headers: { 'Content-Type': 'application/json' } });
  }
  if (url.hostname === 'other.test' && url.pathname === '/login') {
    return upstreamResponse('other', { headers: { 'Content-Type': 'text/plain' } });
  }
  return upstreamResponse('ok', { headers: { 'Content-Type': 'text/plain' } });
});
const siteConfig = { enabled: true, domain: 'localhost', scheme: 'http', port: 0, publicPort: '', note: '', bind: '127.0.0.1' };
const siteGateway = createSiteOriginServer({ config: siteConfig });
await new Promise((resolve) => siteGateway.server.listen(0, '127.0.0.1', resolve));
const sitePort = siteGateway.server.address().port;
siteConfig.publicPort = sitePort;
const siteLabel = encodeSiteLabel('https://site.test/');
const otherLabel = encodeSiteLabel('https://other.test/');
function siteRequest(pathname, { method = 'GET', host = `${siteLabel}.localhost:${sitePort}`, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: sitePort, path: pathname, method, headers: { Host: host, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body != null) req.end(body); else req.end();
  });
}
try {
  const page = await siteRequest('/', { headers: { Cookie: 'browser_cookie=1' } });
  assert.equal(page.status, 200);
  assert.match(page.text, /<h1>Site<\/h1>/);
  assert.ok(page.text.includes('href="/page"'));
  assert.ok(page.text.includes('fetch("/api")'));
  assert.equal(page.text.includes('<base'), false);
  const cookies = page.headers['set-cookie'] || [];
  assert.ok(cookies.some((c) => c.startsWith('sid=upstream-login;') && !/Domain=/i.test(c)), 'upstream Set-Cookie is forwarded without Domain');
  assert.ok(cookies.some((c) => c.startsWith('theme=dark;')));
  const pageUpstream = upstreamSeen.find((r) => r.url === 'https://site.test/');
  assert.equal(pageUpstream.headers.cookie, 'browser_cookie=1', 'native browser cookies for the isolated site origin are forwarded upstream');
  assert.equal(pageUpstream.headers['accept-encoding'], 'identity');

  // Service worker script body must stay untouched and use a JS MIME type so registration works.
  const sw = await siteRequest('/sw.js');
  assert.equal(sw.status, 200);
  assert.match(sw.headers['content-type'], /javascript/);
  assert.equal(sw.text, "self.addEventListener('fetch', () => {});", 'service-worker script is served unmodified');

  // Same-host redirect becomes path-relative; cross-host redirect maps to that host's isolated origin.
  const sameRedirect = await siteRequest('/redirect-same');
  assert.equal(sameRedirect.status, 302);
  assert.equal(sameRedirect.headers.location, '/target?q=1');
  const otherRedirect = await siteRequest('/redirect-other');
  assert.equal(otherRedirect.status, 302);
  assert.equal(otherRedirect.headers.location, `http://${otherLabel}.localhost:${sitePort}/login`);

  // A redirect to a private host is mapped to that host's isolated origin, not fetched by the gateway; requesting that origin is blocked by SSRF validation.
  const privateRedirect = await siteRequest('/redirect-local');
  assert.equal(privateRedirect.status, 302);
  const privateTargetLabel = encodeSiteLabel('http://private.test/');
  assert.equal(privateRedirect.headers.location, `http://${privateTargetLabel}.localhost:${sitePort}/secret`);
  const blocked = await siteRequest('/', { host: `${privateTargetLabel}.localhost:${sitePort}` });
  assert.equal(blocked.status, 403);
  assert.match(blocked.text, /PRIVATE_IP|private|loopback/i);
  assert.equal(upstreamSeen.some((r) => r.url.startsWith('http://private.test/')), false, 'private target is never fetched');

  // POST body, method and Origin rewrite (site origin -> upstream origin).
  const post = await siteRequest('/account', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: `http://${siteLabel}.localhost:${sitePort}`, Cookie: 'sid=abc' },
    body: 'user=test&pass=1'
  });
  assert.equal(post.status, 200);
  const postJson = JSON.parse(post.text);
  assert.equal(postJson.method, 'POST');
  assert.equal(postJson.body, 'user=test&pass=1');
  assert.equal(postJson.cookie, 'sid=abc');
  assert.equal(postJson.origin, 'https://site.test', 'browser Origin from the isolated site is rewritten to the upstream origin');

  // Cookies are isolated per subdomain in the browser: host B does not receive host A cookies, and Host A's Set-Cookie was written without Domain.
  const other = await siteRequest('/', { host: `${otherLabel}.localhost:${sitePort}`, headers: { Cookie: '' } });
  assert.equal(other.status, 200);
  assert.equal(upstreamSeen[upstreamSeen.length - 1].url.startsWith('https://other.test/'), true);

  // Failure handling: invalid host label, unsupported method, malformed request.
  const notSite = await siteRequest('/', { host: `localhost:${sitePort}` });
  assert.equal(notSite.status, 404);
  assert.match(notSite.text, /NOT_A_SITE_ORIGIN/);
  const badMethod = await siteRequest('/', { method: 'TRACE' });
  assert.equal(badMethod.status, 405);
  assert.match(badMethod.text, /METHOD_NOT_ALLOWED/);

  // Fake response with a blocked/nonexistent DNS host fails cleanly.
  const noDnsLabel = encodeSiteLabel('https://missing.test/');
  const noDns = await siteRequest('/', { host: `${noDnsLabel}.localhost:${sitePort}` });
  assert.equal(noDns.status, 502);
  assert.match(noDns.text, /DNS_FAILED|UPSTREAM_FAILED|ENOTFOUND/i);
} finally {
  await new Promise((resolve) => siteGateway.server.close(resolve));
  __setTransportForTests(null);
  __setDnsLookupForTests(null);
  __resetProxyInternalState();
}

// ---------- WebRTC ICE / TURN configuration ----------
{
  const stunOnly = buildIcePayload({ WEB_PROXY_STUN_URLS: 'stun:stun.cloudflare.com:3478,stun:stun.example.net:3478' });
  assert.equal(stunOnly.stunConfigured, true);
  assert.equal(stunOnly.turnConfigured, false);
  assert.equal(stunOnly.udpRelay, false);
  assert.deepEqual(stunOnly.iceServers, [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.example.net:3478'] }]);
  assert.equal(stunOnly.error, '');

  const secret = 'turn-shared-secret-0123456789';
  const withTurn = buildIcePayload({
    WEB_PROXY_STUN_URLS: 'stun:stun.cloudflare.com:3478',
    WEB_PROXY_TURN_URLS: 'turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp,http://ignored.example/',
    WEB_PROXY_TURN_SECRET: secret
  });
  assert.equal(withTurn.turnConfigured, true);
  assert.equal(withTurn.udpRelay, true);
  assert.equal(withTurn.iceServers.length, 2);
  const turn = withTurn.iceServers[1].urls;
  assert.deepEqual(turn, ['turn:turn.example.com:3478?transport=udp', 'turns:turn.example.com:5349?transport=tcp']);
  const turnServer = withTurn.iceServers[1];
  assert.match(turnServer.username, /^\d+:cmgw[0-9a-f]{16}$/);
  const expected = createHmac('sha1', secret).update(turnServer.username).digest('base64');
  assert.equal(turnServer.credential, expected, 'TURN credential follows the coturn REST HMAC-SHA1 formula');
  const expires = Number(turnServer.username.split(':')[0]);
  assert.ok(expires > Math.floor(Date.now() / 1000) && expires <= Math.floor(Date.now() / 1000) + withTurn.ttlSeconds + 5);

  const missingSecret = buildIcePayload({ WEB_PROXY_STUN_URLS: 'stun:stun.cloudflare.com:3478', WEB_PROXY_TURN_URLS: 'turn:turn.example.com:3478' });
  assert.equal(missingSecret.turnConfigured, false);
  assert.equal(missingSecret.udpRelay, false);
  assert.match(missingSecret.error, /WEB_PROXY_TURN_SECRET/);
  const shortSecret = buildIcePayload({ WEB_PROXY_TURN_URLS: 'turn:turn.example.com:3478', WEB_PROXY_TURN_SECRET: 'short' });
  assert.equal(shortSecret.turnConfigured, false);
  assert.match(shortSecret.error, /16\+ characters/);
}

// ---------- ICE config is injected into proxied HTML; EME stays intact ----------
{
  const envKeys = ['WEB_PROXY_SESSION_SECRET', 'WEB_PROXY_STUN_URLS', 'WEB_PROXY_TURN_URLS', 'WEB_PROXY_TURN_SECRET'];
  const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
  process.env.WEB_PROXY_SESSION_SECRET = '0123456789abcdef0123456789abcdef';
  process.env.WEB_PROXY_STUN_URLS = 'stun:stun.example.net:3478';
  process.env.WEB_PROXY_TURN_URLS = 'turn:turn.example.com:3478?transport=udp';
  process.env.WEB_PROXY_TURN_SECRET = 'turn-shared-secret-0123456789';
  const previousDns = async () => [{ address: '93.184.216.34', family: 4 }];
  __setDnsLookupForTests(previousDns);
  __setTransportForTests(async (spec) => {
    const url = new URL(spec.url);
    if (url.pathname === '/page') {
      return new Response('<!doctype html><html><head></head><body><video></video></body></html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    return new Response('ok', { headers: { 'Content-Type': 'text/plain' } });
  });
  try {
    const res = await handler(new Request('https://proxy.test/api/web?url=' + encodeURIComponent('https://media.test/page')), { ip: '203.0.113.5', realtimeEndpoint: 'wss://proxy.test/api/web/ws', siteOrigins: { enabled: true, scheme: 'https', domain: 'sites.example.test', port: '443' } });
    assert.equal(res.status, 200);
    const html = await res.text();
    const iceMeta = /<meta name="cm-proxy-ice" content="([^"]+)"/.exec(html);
    assert.ok(iceMeta, 'ICE server list meta tag is injected');
    const decoded = JSON.parse(iceMeta[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(decoded.length, 2, 'STUN + TURN servers are injected together');
    assert.equal(decoded[0].urls[0], 'stun:stun.example.net:3478');
    assert.match(decoded[1].urls[0], /^turn:/);
    assert.ok(html.includes('cm-proxy-realtime'), 'WebSocket relay endpoint meta tag is injected');
    assert.ok(html.includes('cm-proxy-eme'), 'EME passthrough meta is present');
    const uiHtml = fs.readFileSync(new URL('../proxy/index.html', import.meta.url), 'utf8');
    const iframeTag = /<iframe id="frame"[^>]*>/.exec(uiHtml);
    assert.ok(iframeTag, 'proxy iframe exists');
    for (const permission of ['encrypted-media', 'camera', 'microphone', 'display-capture', 'fullscreen', 'autoplay']) {
      assert.ok(iframeTag[0].includes(permission), 'iframe Permissions Policy includes ' + permission);
    }
    assert.equal(iframeTag[0].includes('allow-same-origin'), false, 'proxy iframe stays sandboxed without allow-same-origin');
    assert.equal(/requestMediaKeySystemAccess|MediaKeys/.test(html), false, 'proxy does not replace or wrap EME APIs');

    const health = await (await handler(new Request('https://proxy.test/api/web?health=1'), { ip: '203.0.113.5', realtimeEndpoint: 'wss://proxy.test/api/web/ws', siteOrigins: { enabled: true, scheme: 'https', domain: 'sites.example.test', port: '443' } })).json();
    assert.equal(health.version, '13.6');
    assert.equal(health.features.udp, undefined);
    assert.equal(health.features.webRtcUdpRelay, true);
    assert.equal(health.features.drmEmePassthrough, true);
    assert.equal(health.features.serviceWorkers, true, 'context site-origin config is reported');
    assert.equal(health.ice.turnConfigured, true);
    assert.equal(health.ice.udpRelay, true);
    assert.equal(health.drm.decryptionOrBypass, false, 'DRM is passthrough only and never decrypted or bypassed');
    assert.equal(health.serviceWorkers.sandboxedSupported, false);
  } finally {
    for (const k of envKeys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    __setTransportForTests(null);
    __setDnsLookupForTests(null);
    __resetProxyInternalState();
  }
}

console.log('Web Proxy 12.0 feature tests passed: site-origin encoding, isolated service-worker origin HTTP/cookies/rewrites/redirects, SSRF and failure handling, STUN/TURN ICE credentials (coturn REST HMAC), injected ICE config and DRM/EME passthrough policy.');
