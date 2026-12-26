import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import handler, {
  __setTransportForTests,
  __setDnsLookupForTests,
  __resetProxyInternalState
} from '../netlify/functions/web.mjs';
import {
  SESSION_COOKIE,
  sessionConfig,
  createEmptyJar,
  encryptJar,
  decryptJar,
  applySetCookie,
  cookieHeaderFor,
  cookiesForClient,
  sealJar,
  sessionCookieHeader,
  createSiteToken,
  verifySiteToken,
  isNavigationRequest,
  summaryForHealth
} from '../proxy-lib/sessions.mjs';

// Offline tests for Web Proxy 12.0 login sessions / upstream cookies.
const SECRET = '0123456789abcdef0123456789abcdef';
function withSecret(fn) {
  const previous = process.env.WEB_PROXY_SESSION_SECRET;
  process.env.WEB_PROXY_SESSION_SECRET = SECRET;
  return Promise.resolve().then(fn).finally(() => {
    if (previous === undefined) delete process.env.WEB_PROXY_SESSION_SECRET;
    else process.env.WEB_PROXY_SESSION_SECRET = previous;
  });
}

// ---------- Configuration failures ----------
{
  assert.equal(sessionConfig({}).enabled, false, 'no secret disables login sessions');
  assert.match(sessionConfig({}).reason, /WEB_PROXY_SESSION_SECRET/);
  assert.equal(sessionConfig({ WEB_PROXY_SESSION_SECRET: 'too-short' }).enabled, false, 'short secret is rejected');
  assert.match(sessionConfig({ WEB_PROXY_SESSION_SECRET: 'too-short' }).reason, /16 characters/);
  assert.equal(sessionConfig({ WEB_PROXY_SESSION_SECRET: SECRET }).enabled, true);
  assert.equal(sessionConfig({ WEB_PROXY_SESSION_SECRET: SECRET, WEB_PROXY_LOGIN_SESSIONS: 'false' }).enabled, false, 'feature flag can disable sessions');
  assert.equal(sessionConfig({ WEB_PROXY_SESSION_SECRET: SECRET, WEB_PROXY_SESSION_TTL_SECONDS: '120' }).ttlSeconds, 120);
  assert.equal(sessionConfig({ WEB_PROXY_SESSION_SECRET: SECRET, WEB_PROXY_SESSION_TTL_SECONDS: '5' }).ttlSeconds, 7 * 24 * 60 * 60, 'too-small TTL falls back to default');
  assert.equal(summaryForHealth(sessionConfig({ WEB_PROXY_SESSION_SECRET: SECRET })).enabled, true);
}

// ---------- Encrypted jar: authenticity, tampering and wrong secret ----------
{
  const cfg = sessionConfig({ WEB_PROXY_SESSION_SECRET: SECRET });
  const jar = createEmptyJar();
  applySetCookie(jar, 'sid=abc; Path=/; HttpOnly; SameSite=Lax', 'https://a.test/login', 1000);
  const sealed = encryptJar(jar, SECRET);
  assert.equal(sealed.includes('sid=abc'), false, 'plaintext cookies are never visible in the browser token');
  const opened = decryptJar(sealed, SECRET);
  assert.equal(opened.cookies.length, 1);
  assert.equal(opened.cookies[0].value, 'abc');
  const parts = sealed.split('.');
  const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}${parts[2].endsWith('AA') ? 'BB' : 'AA'}`;
  assert.equal(decryptJar(tampered, SECRET), null, 'tampered ciphertext fails authentication');
  assert.equal(decryptJar(sealed, 'another-secret-0123456789abcdef'), null, 'wrong secret cannot decrypt');
  assert.equal(decryptJar('not-a-token', SECRET), null, 'malformed token is rejected');
  assert.match(sessionCookieHeader(sealed, cfg), new RegExp('^' + SESSION_COOKIE + '=.*; Path=/; HttpOnly; SameSite=None; Secure; Max-Age='));
  assert.match(sessionCookieHeader('', cfg, { clear: true }), /Max-Age=0; Expires=Thu, 01 Jan 1970/);
}

// ---------- Cookie matching: host, parent domain, path, secure, expiry ----------
{
  const jar = createEmptyJar();
  applySetCookie(jar, 'hostonly=1; Path=/', 'https://a.test/', 1000);
  applySetCookie(jar, 'parent=2; Domain=.a.test; Path=/', 'https://sub.a.test/', 1001);
  applySetCookie(jar, 'deep=3; Path=/account', 'https://a.test/account/login', 1002);
  applySetCookie(jar, 'secure=4; Path=/; Secure', 'https://a.test/', 1003);
  applySetCookie(jar, 'lang=5; Path=/; Max-Age=60', 'https://a.test/', 1004);
  assert.equal(applySetCookie(jar, 'evil=1; Domain=b.test', 'https://a.test/', 1005), false, 'a response cannot set another registrable host cookie');
  assert.equal(applySetCookie(jar, 'tld=1; Domain=test', 'https://a.test/', 1005), false, 'bare TLD cookies are rejected');
  applySetCookie(jar, 'parent=2; Domain=.a.test; Path=/; Max-Age=0', 'https://sub.a.test/', 2000);
  assert.equal(cookieHeaderFor(jar, 'https://a.test/', 3000), 'lang=5; secure=4; hostonly=1');
  assert.equal(cookieHeaderFor(jar, 'https://a.test/account/x', 3000), 'deep=3; lang=5; secure=4; hostonly=1');
  assert.equal(cookieHeaderFor(jar, 'https://sub.a.test/', 3000), '', 'host-only cookies are not sent to subdomains');
  assert.equal(cookieHeaderFor(jar, 'http://a.test/', 3000), 'lang=5; hostonly=1', 'secure cookie is not sent over HTTP');
  assert.equal(cookieHeaderFor(jar, 'https://b.test/', 3000), '', 'cookies never cross upstream hosts');
  assert.equal(cookieHeaderFor(jar, 'https://a.test/', 1004 + 60 * 1000 + 1), 'secure=4; hostonly=1', 'expired cookie is not sent');
  const httpOnlyJar = createEmptyJar();
  applySetCookie(httpOnlyJar, 'secret=1; Path=/; HttpOnly', 'https://a.test/', 1000);
  assert.equal(cookieHeaderFor(httpOnlyJar, 'https://a.test/', 2000), 'secret=1', 'HttpOnly cookies are sent upstream');
  assert.deepEqual(cookiesForClient(httpOnlyJar, 'https://a.test/', 2000), [], 'HttpOnly cookies are hidden from page JavaScript');
  assert.ok(cookiesForClient(jar, 'https://a.test/', 3000).some((c) => c.name === 'hostonly'));
}

// ---------- Site token binding ----------
{
  const cfg = sessionConfig({ WEB_PROXY_SESSION_SECRET: SECRET });
  const jar = createEmptyJar();
  const token = createSiteToken(cfg, jar, 'a.test', 1000);
  assert.equal(verifySiteToken(cfg, jar, 'a.test', token, 2000), true);
  assert.equal(verifySiteToken(cfg, jar, 'b.test', token, 2000), false, 'token for host A cannot authorize host B');
  assert.equal(verifySiteToken(cfg, { ...jar, sid: 'different-session-id-123456' }, 'a.test', token, 2000), false, 'token is bound to the session id');
  assert.equal(verifySiteToken(cfg, jar, 'a.test', token, 1000 + cfg.ttlSeconds * 1000 + 1), false, 'expired token is rejected');
  assert.equal(verifySiteToken(sessionConfig({}), jar, 'a.test', token, 2000), false, 'tokens are rejected when sessions are disabled');
  assert.equal(isNavigationRequest(new Request('https://proxy.test/api/web', { headers: { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } })), true);
  assert.equal(isNavigationRequest(new Request('https://proxy.test/api/web', { headers: { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } })), false);
  assert.equal(isNavigationRequest(new Request('https://proxy.test/api/web')), true, 'non-browser clients without Fetch Metadata are treated as navigations');
}

// ---------- Size eviction keeps the browser cookie below 4 KB ----------
{
  const cfg = sessionConfig({ WEB_PROXY_SESSION_SECRET: SECRET });
  const jar = createEmptyJar();
  for (let i = 0; i < 40; i++) {
    applySetCookie(jar, `c${i}=${randomBytes(180).toString('base64')}; Path=/`, 'https://a.test/', 1000 + i);
  }
  const sealed = sealJar(jar, cfg);
  assert.ok(sealed && sealed.length <= 3800, 'sealed jar fits the browser cookie limit');
  assert.ok(jar.cookies.length < 40, 'oldest cookies are evicted when the jar exceeds the cookie limit');
  assert.ok(jar.cookies.some((c) => c.name === 'c39'), 'newest cookies are kept');
  const opened = decryptJar(sealed, SECRET);
  assert.equal(opened.cookies.length, jar.cookies.length, 'what was sealed is what the browser gets back');
}

// ---------- Backend integration: redirects, login, isolation, JS sync, logout ----------
const DNS = {
  'a.test': [{ address: '93.184.216.34', family: 4 }],
  'b.test': [{ address: '93.184.216.35', family: 4 }],
  'accounts.a.test': [{ address: '93.184.216.36', family: 4 }]
};
__setDnsLookupForTests(async (host) => {
  if (!DNS[host]) throw new Error('ENOTFOUND ' + host);
  return DNS[host];
});
const calls = [];
function upstreamResponse(body, { status = 200, headers = {}, setCookies = [] } = {}) {
  const response = new Response(body, { status, headers });
  Object.defineProperty(response, '__cmSetCookies', { value: setCookies });
  return response;
}
__setTransportForTests(async (spec) => {
  const url = new URL(spec.url);
  const headers = new Headers(spec.headers || {});
  calls.push({ url: spec.url, method: spec.method, headers: Object.fromEntries(headers.entries()) });
  if (url.hostname === 'a.test' && url.pathname === '/login-start') {
    return upstreamResponse('', { status: 302, headers: { Location: 'https://accounts.a.test/auth?next=%2Faccount' } });
  }
  if (url.hostname === 'a.test' && url.pathname === '/login-form') {
    return upstreamResponse('<!doctype html><html><head></head><body>login form</body></html>', { headers: { 'Content-Type': 'text/html' } });
  }
  if (url.hostname === 'accounts.a.test' && url.pathname === '/auth') {
    return upstreamResponse('', { status: 302, headers: { Location: 'https://a.test/welcome' }, setCookies: [
      'sid=secret-session; Domain=.a.test; Path=/; HttpOnly; Secure; SameSite=Lax',
      'csrf=xyz; Domain=.a.test; Path=/; Secure; SameSite=Lax'
    ] });
  }
  if (url.hostname === 'a.test' && url.pathname === '/welcome') {
    return upstreamResponse('<!doctype html><html><head></head><body>login form welcome page</body></html>', { headers: { 'Content-Type': 'text/html' } });
  }
  if (url.hostname === 'a.test' && url.pathname === '/account') {
    return upstreamResponse(JSON.stringify({ cookie: headers.get('cookie') || '', auth: headers.get('authorization') || '' }), { headers: { 'Content-Type': 'application/json' } });
  }
  if (url.hostname === 'b.test' && url.pathname === '/account') {
    return upstreamResponse(JSON.stringify({ cookie: headers.get('cookie') || '' }), { headers: { 'Content-Type': 'application/json' } });
  }
  if (url.hostname === 'a.test' && url.pathname === '/set-more') {
    return upstreamResponse('<p>set</p>', { headers: { 'Content-Type': 'text/html' }, setCookies: ['extra=1; Path=/; Secure'] });
  }
  return upstreamResponse('ok', { headers: { 'Content-Type': 'text/plain' } });
});
const BASE = 'https://proxy.test/api/web';
const proxyUrl = (target, extra = '') => `${BASE}?url=${encodeURIComponent(target)}${extra}`;
function sessionPair(response, fallback = '') {
  const raw = response.headers.get('set-cookie') || '';
  return raw ? raw.split(';')[0] : fallback;
}

try {
  __resetProxyInternalState();
  await withSecret(async () => {
    // Login flow: redirects follow, cookies from a redirect hop are stored and sent to the same host.
    const login = await handler(new Request(proxyUrl('https://a.test/login-start')), { ip: '198.51.100.1' });
    assert.equal(login.status, 200);
    const loginHtml = await login.text();
    assert.match(loginHtml, /login form/);
    assert.equal(login.headers.get('x-proxy-final-url'), 'https://a.test/welcome');
    assert.match(login.headers.get('cache-control') || '', /private/, 'session responses are private and not cached');
    let sessionCookie = sessionPair(login);
    assert.match(sessionCookie, /^cm_proxy_session=/);
    assert.equal(calls.some((c) => c.url.startsWith('https://a.test/login-start')), true);
    assert.equal(calls.some((c) => c.url.startsWith('https://accounts.a.test/auth')), true);

    const tokenA = /name="cm-proxy-site" content="([^"]+)"/.exec(loginHtml)[1];
    assert.equal(loginHtml.includes('cm-proxy-session'), true, 'page receives session-enabled meta tag');
    const jarAfterLogin = decryptJar(sessionCookie.slice('cm_proxy_session='.length), SECRET);
    assert.ok(jarAfterLogin.cookies.some((c) => c.domain === 'a.test' && c.name === 'sid'), 'cookie from login redirect is stored for a.test');

    // Credentialed same-host subresource with valid token gets the jar cookie and page Authorization.
    calls.length = 0;
    const account = await handler(new Request(proxyUrl('https://a.test/account', '&__ps=' + encodeURIComponent(tokenA) + '&format=json'), {
      headers: { Cookie: sessionCookie, 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Authorization: 'Bearer page-token' }
    }), { ip: '198.51.100.1' });
    assert.equal(account.status, 200);
    const accountJson = await account.json();
    assert.match(accountJson.cookie, /sid=secret-session/);
    assert.match(accountJson.cookie, /csrf=xyz/);
    assert.equal(accountJson.auth, 'Bearer page-token');
    assert.equal(account.headers.get('x-proxy-cache'), 'BYPASS', 'login sessions bypass shared response cache');

    // Cross-host subresource with host A's token must NOT receive host A or host B cookies.
    calls.length = 0;
    const cross = await handler(new Request(proxyUrl('https://b.test/account', '&__ps=' + encodeURIComponent(tokenA) + '&format=json'), {
      headers: { Cookie: sessionCookie, 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }
    }), { ip: '198.51.100.1' });
    assert.equal(cross.status, 200);
    assert.equal((await cross.json()).cookie, '', 'host A login cookies never leak to host B through a cross-host fetch');
    assert.equal(calls.find((c) => c.url === 'https://b.test/account').headers.cookie, undefined);

    // Arbitrary JSON fetch without token (browser subresource) gets no cookies and no Authorization.
    calls.length = 0;
    const untokened = await handler(new Request(proxyUrl('https://a.test/account', '&format=json'), {
      headers: { Cookie: sessionCookie, 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Authorization: 'Bearer should-not-pass' }
    }), { ip: '198.51.100.1' });
    const untokenedJson = await untokened.json();
    assert.equal(untokenedJson.cookie, '', 'without a site token a subresource fetch receives no cookies');
    assert.equal(untokenedJson.auth, '', 'without navigation/token Authorization is stripped');

    // A normal page navigation DOES get same-host login cookies (login redirects / HTML pages).
    calls.length = 0;
    const nav = await handler(new Request(proxyUrl('https://a.test/login-form'), {
      headers: { Cookie: sessionCookie, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
    }), { ip: '198.51.100.1' });
    assert.equal(nav.status, 200);
    assert.match(calls.find((c) => c.url === 'https://a.test/login-form').headers.cookie, /sid=secret-session/);

    // Set-Cookie on a response updates the jar cookie.
    sessionCookie = sessionPair(nav, sessionCookie);
    const setMore = await handler(new Request(proxyUrl('https://a.test/set-more'), {
      headers: { Cookie: sessionCookie, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
    }), { ip: '198.51.100.1' });
    assert.equal(setMore.status, 200);
    sessionCookie = sessionPair(setMore, sessionCookie);
    const jarAfterMore = decryptJar(sessionCookie.slice('cm_proxy_session='.length), SECRET);
    assert.ok(jarAfterMore.cookies.some((c) => c.name === 'extra'), 'new Set-Cookie is added to the encrypted jar');

    // JavaScript document.cookie sync requires a site token bound to that host.
    const syncBob = await handler(new Request(`${BASE}?__proxy_cookie=1`, {
      method: 'POST',
      headers: { Cookie: sessionCookie, 'Content-Type': 'application/json', 'X-CM-Proxy-Site': tokenA },
      body: JSON.stringify({ url: 'https://b.test/', cookie: 'stolen=1' })
    }), { ip: '198.51.100.1' });
    assert.equal(syncBob.status, 403);
    assert.equal((await syncBob.json()).code, 'SITE_TOKEN_INVALID', 'host A token cannot sync a cookie for host B');

    const sync = await handler(new Request(`${BASE}?__proxy_cookie=1`, {
      method: 'POST',
      headers: { Cookie: sessionCookie, 'Content-Type': 'application/json', 'X-CM-Proxy-Site': tokenA },
      body: JSON.stringify({ url: 'https://a.test/account', cookie: 'jsck=from-js; Path=/' })
    }), { ip: '198.51.100.1' });
    assert.equal(sync.status, 200);
    sessionCookie = sessionPair(sync, sessionCookie);
    const jarAfterSync = decryptJar(sessionCookie.slice('cm_proxy_session='.length), SECRET);
    assert.ok(jarAfterSync.cookies.some((c) => c.name === 'jsck' && c.value === 'from-js'), 'JS cookie is stored in the isolated jar');
    assert.equal(jarAfterSync.cookies.some((c) => c.domain === 'b.test'), false, 'rejected JS sync did not add host B cookie');

    // Cookie sync without session / wrong method / invalid JSON fails honestly.
    assert.equal((await handler(new Request(`${BASE}?__proxy_cookie=1`, { method: 'GET' }), { ip: '198.51.100.1' })).status, 405);
    const badSync = await handler(new Request(`${BASE}?__proxy_cookie=1`, { method: 'POST', headers: { Cookie: sessionCookie, 'Content-Type': 'application/json', 'X-CM-Proxy-Site': tokenA }, body: '{bad' }), { ip: '198.51.100.1' });
    assert.equal(badSync.status, 400);

    // Logout clears the browser cookie with Max-Age=0.
    const logout = await handler(new Request(`${BASE}?__proxy_logout=1`, { method: 'POST', headers: { Cookie: sessionCookie } }), { ip: '198.51.100.1' });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie') || '', /Max-Age=0/);
    assert.equal((await handler(new Request(`${BASE}?__proxy_logout=1`, { method: 'GET' }), { ip: '198.51.100.1' })).status, 405);

    // Tampered session cookie is rejected silently and starts a fresh empty jar.
    calls.length = 0;
    const tampered = sessionCookie.slice(0, -2) + (sessionCookie.endsWith('AA') ? 'BB' : 'AA');
    const tamperedRes = await handler(new Request(proxyUrl('https://a.test/login-form'), {
      headers: { Cookie: tampered, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
    }), { ip: '198.51.100.1' });
    assert.equal(tamperedRes.status, 200);
    assert.equal(calls.find((c) => c.url === 'https://a.test/login-form').headers.cookie, undefined, 'tampered cookie jar is not trusted or forwarded');

    // Health reports supported login sessions and private cache headers.
    calls.length = 0;
    const health = await (await handler(new Request(`${BASE}?health=1`), { ip: '198.51.100.1' })).json();
    assert.equal(health.features.loginSessions, true);
    assert.equal(health.features.cookieJar, true);
    assert.equal(health.login.enabled, true);
    assert.equal(health.login.cookieAttributes, 'HttpOnly; SameSite=None; Secure; Path=/');

    // Oversized JS cookie sync is bounded by the 8 KB sync limit.
    const hugeSync = await handler(new Request(`${BASE}?__proxy_cookie=1`, {
      method: 'POST',
      headers: { Cookie: sessionCookie, 'Content-Type': 'application/json', 'X-CM-Proxy-Site': tokenA },
      body: JSON.stringify({ url: 'https://a.test/', cookie: 'big=' + 'y'.repeat(5000) })
    }), { ip: '198.51.100.1' });
    assert.equal(hugeSync.status, 200, 'cookie value up to the sync limit is accepted and evicted if needed');
    const hugePair = sessionPair(hugeSync);
    if (hugePair) assert.ok(decryptJar(hugePair.slice('cm_proxy_session='.length), SECRET) !== null, 'sealed jar stays valid under the cookie limit');
  });

  // Sessions disabled: health says so and cookie sync/logout are honest failures.
  delete process.env.WEB_PROXY_SESSION_SECRET;
  const healthOff = await (await handler(new Request(`${BASE}?health=1`), { ip: '198.51.100.1' })).json();
  assert.equal(healthOff.features.loginSessions, false);
  assert.equal(healthOff.login.enabled, false);
  const syncOff = await handler(new Request(`${BASE}?__proxy_cookie=1`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), { ip: '198.51.100.1' });
  assert.equal(syncOff.status, 503);
  assert.equal((await syncOff.json()).code, 'LOGIN_SESSIONS_DISABLED');
  calls.length = 0;
  const pageWithCookie = await handler(new Request(proxyUrl('https://a.test/login-form'), {
    headers: { Cookie: 'cm_proxy_session=anything', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
  }), { ip: '198.51.100.1' });
  assert.equal(pageWithCookie.status, 200);
  assert.equal((await pageWithCookie.text()).includes('cm-proxy-session'), false, 'disabled sessions do not inject session meta');
  assert.equal(calls.find((c) => c.url === 'https://a.test/login-form').headers.cookie, undefined, 'disabled sessions never forward browser cookies');
} finally {
  __setTransportForTests(null);
  __setDnsLookupForTests(null);
  __resetProxyInternalState();
}

console.log('Web Proxy 12.0 login session tests passed: encryption/authentication, tamper and wrong-secret rejection, host/path/secure/expiry matching, domain protections, site-token host/session binding, redirect login flow, cross-host isolation, JS cookie sync, logout, cache bypass and disabled-session failures.');
