// Host-isolated login sessions for the Code Maths Web Proxy.
//
// The browser keeps one encrypted, authenticated session cookie on the proxy origin. Inside it
// is a cookie jar keyed by upstream host. Only cookies that match the requested upstream host,
// path and scheme are sent to that upstream. A page receives a short-lived HMAC site token for
// its own host; subresource/API requests need that token before the server sends jar cookies.
// The token is checked against the session id, so a proxied page cannot read another host's
// login cookies through an ordinary cross-site fetch.
//
// This module is shared by netlify/functions/web.mjs, proxy-server.mjs, warp-gateway.mjs and the
// isolated service-worker origin server. It has no external dependencies.

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

export const SESSION_COOKIE = 'cm_proxy_session';
const SESSION_AAD = Buffer.from('cm-proxy-session-v1');
const MAX_COOKIE_VALUE_BYTES = 3800;
const MAX_COOKIES = 120;
const MAX_COOKIES_PER_HOST = 32;
const MAX_COOKIE_VALUE_CHARS = 4096;
const MAX_COOKIE_NAME_CHARS = 128;
const MAX_COOKIE_PATH_CHARS = 512;
const MAX_JAR_VALUE_BYTES = 96 * 1024;
const MAX_COOKIE_AGE_MS = 400 * 24 * 60 * 60 * 1000;
const DEFAULT_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

// Common multi-label public suffixes. This is intentionally a small, maintained guard rather
// than a network-fetched Public Suffix List: the proxy must not let a site set a parent-domain
// cookie for shared hosting or country-code registries.
const PUBLIC_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk', 'ltd.uk', 'plc.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'co.nz', 'org.nz', 'net.nz',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp', 'com.br', 'net.br', 'org.br',
  'co.in', 'net.in', 'org.in', 'ac.in', 'gov.in', 'com.cn', 'net.cn', 'org.cn',
  'com.mx', 'com.ar', 'co.za', 'co.kr', 'com.tr', 'com.sg', 'com.hk', 'com.tw',
  'github.io', 'gitlab.io', 'netlify.app', 'netlify.com', 'pages.dev', 'workers.dev',
  'vercel.app', 'appspot.com', 'blogspot.com', 'cloudfront.net', 'herokuapp.com',
  'firebaseapp.com', 'web.app', 'azurewebsites.net', 'onrender.com'
]);

export const SESSION_LIMITS = Object.freeze({
  maxCookies: MAX_COOKIES,
  maxCookiesPerHost: MAX_COOKIES_PER_HOST,
  maxCookieValueChars: MAX_COOKIE_VALUE_CHARS,
  maxCookieNameChars: MAX_COOKIE_NAME_CHARS,
  maxCookiePathChars: MAX_COOKIE_PATH_CHARS,
  maxJarValueBytes: MAX_JAR_VALUE_BYTES,
  maxCookieAgeMs: MAX_COOKIE_AGE_MS,
  maxCookieBytes: MAX_COOKIE_VALUE_BYTES
});

function validateCookieText(name, value) {
  if (!name || name.length > MAX_COOKIE_NAME_CHARS || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) return false;
  if (typeof value !== 'string' || value.length > MAX_COOKIE_VALUE_CHARS) return false;
  return !/[\x00-\x1f\x7f]/.test(value);
}

function isPublicSuffix(domain) {
  return PUBLIC_SUFFIXES.has(domain) || !domain.includes('.');
}

function jarValueBytes(cookies) {
  let total = 0;
  for (const cookie of cookies || []) total += Buffer.byteLength(String(cookie.value || ''), 'utf8');
  return total;
}

function pruneJarToLimits(jar) {
  if (!jar || !Array.isArray(jar.cookies)) return;
  // Per-host cap: drop the oldest cookies for each host beyond the bound.
  const byHost = new Map();
  for (const cookie of jar.cookies) {
    const key = String(cookie.domain || '').toLowerCase();
    if (!byHost.has(key)) byHost.set(key, []);
    byHost.get(key).push(cookie);
  }
  const keep = new Set();
  for (const list of byHost.values()) {
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    for (const cookie of list.slice(0, MAX_COOKIES_PER_HOST)) keep.add(cookie);
  }
  jar.cookies = jar.cookies.filter((cookie) => keep.has(cookie));
  // Total cookie count and plaintext value byte caps bound decompression/memory work.
  if (jar.cookies.length > MAX_COOKIES) {
    jar.cookies.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    jar.cookies = jar.cookies.slice(0, MAX_COOKIES);
  }
  while (jar.cookies.length > 1 && jarValueBytes(jar.cookies) > MAX_JAR_VALUE_BYTES) {
    let oldest = 0;
    for (let i = 1; i < jar.cookies.length; i++) {
      if ((jar.cookies[i].createdAt || 0) < (jar.cookies[oldest].createdAt || 0)) oldest = i;
    }
    jar.cookies.splice(oldest, 1);
  }
}

function envFlag(value, fallback) {
  if (value == null || String(value).trim() === '') return fallback;
  return !/^(0|false|no|off)$/i.test(String(value).trim());
}

export function sessionConfig(env = process.env) {
  const secret = String(env.WEB_PROXY_SESSION_SECRET || '');
  const enabled = secret.length >= 16 && envFlag(env.WEB_PROXY_LOGIN_SESSIONS, true);
  const rawTtl = Number(env.WEB_PROXY_SESSION_TTL_SECONDS);
  const ttlSeconds = Number.isFinite(rawTtl) && rawTtl >= 60 ? Math.min(rawTtl, 30 * 24 * 60 * 60) : DEFAULT_SESSION_TTL_SECONDS;
  return {
    enabled,
    secret: enabled ? secret : '',
    ttlSeconds,
    maxCookieBytes: MAX_COOKIE_VALUE_BYTES,
    limits: SESSION_LIMITS,
    reason: enabled ? '' : (secret && secret.length < 16
      ? 'WEB_PROXY_SESSION_SECRET must be at least 16 characters.'
      : 'Login sessions are disabled until WEB_PROXY_SESSION_SECRET is configured on the server.')
  };
}

function keyFor(secret) {
  return createHash('sha256').update('cm-proxy-session-key:' + secret).digest();
}

function b64url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

export function createEmptyJar(now = Date.now()) {
  return { v: 1, sid: b64url(randomBytes(18)), iat: now, cookies: [] };
}

function normalizeJar(value) {
  if (!value || typeof value !== 'object' || value.v !== 1) return null;
  if (typeof value.sid !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(value.sid)) return null;
  if (!Array.isArray(value.cookies)) return null;
  const cookies = [];
  for (const raw of value.cookies.slice(0, MAX_COOKIES)) {
    if (!raw || typeof raw !== 'object') continue;
    const name = String(raw.name || '');
    const val = String(raw.value == null ? '' : raw.value);
    const domain = String(raw.domain || '').toLowerCase();
    const cookiePath = String(raw.path || '/');
    if (!validateCookieText(name, val)) continue;
    if (!domain || domain.length > 253 || !/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(domain) || domain.includes('..')) continue;
    if (!cookiePath.startsWith('/') || /\.\./.test(cookiePath)) continue;
    const expires = Number(raw.expires);
    cookies.push({
      name,
      value: val,
      domain,
      hostOnly: raw.hostOnly !== false,
      path: cookiePath.slice(0, MAX_COOKIE_PATH_CHARS),
      secure: raw.secure === true,
      httpOnly: raw.httpOnly === true,
      sameSite: ['Lax', 'Strict', 'None'].includes(raw.sameSite) ? raw.sameSite : 'Lax',
      expires: Number.isFinite(expires) && expires > 0 ? Math.min(expires, Date.now() + MAX_COOKIE_AGE_MS) : 0,
      createdAt: Number(raw.createdAt) || 0
    });
  }
  const jar = { v: 1, sid: value.sid, iat: Number(value.iat) || Date.now(), cookies };
  pruneJarToLimits(jar);
  return jar;
}

export function encryptJar(jar, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(secret), iv);
  cipher.setAAD(SESSION_AAD);
  const plain = gzipSync(Buffer.from(JSON.stringify(jar), 'utf8'), { level: 9 });
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${b64url(iv)}.${b64url(tag)}.${b64url(encrypted)}`;
}

export function decryptJar(token, secret) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const encrypted = Buffer.from(parts[2], 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || !encrypted.length) return null;
    const decipher = createDecipheriv('aes-256-gcm', keyFor(secret), iv);
    decipher.setAAD(SESSION_AAD);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return normalizeJar(JSON.parse(gunzipSync(plain).toString('utf8')));
  } catch {
    return null;
  }
}

function readCookieValues(header) {
  const values = [];
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    if (part.slice(0, index).trim() === SESSION_COOKIE) values.push(part.slice(index + 1).trim());
  }
  return values;
}

export function sessionFromCookieHeader(cookieHeader, config) {
  const jar = createEmptyJar();
  if (!config.enabled) return { jar, hadSession: false, valid: false };
  const token = readCookieValues(cookieHeader)[0];
  if (!token) return { jar, hadSession: false, valid: false };
  const decoded = decryptJar(token, config.secret);
  if (!decoded) return { jar, hadSession: true, valid: false };
  return { jar: decoded, hadSession: true, valid: true };
}

export function sessionFromRequest(request, config) {
  const header = request && request.headers
    ? (typeof request.headers.get === 'function' ? request.headers.get('cookie') : request.headers.cookie)
    : '';
  return sessionFromCookieHeader(header, config);
}

export function pruneJar(jar, now = Date.now()) {
  if (!jar || !Array.isArray(jar.cookies)) return false;
  const before = jar.cookies.length;
  jar.cookies = jar.cookies.filter((cookie) => !cookie.expires || cookie.expires > now);
  return jar.cookies.length !== before;
}

export function sealJar(jar, config) {
  if (!config.enabled) return null;
  pruneJar(jar);
  let working = { v: 1, sid: jar.sid, iat: jar.iat, cookies: jar.cookies.slice() };
  let encoded = encryptJar(working, config.secret);
  while (encoded.length > config.maxCookieBytes && working.cookies.length) {
    // Evict the oldest session cookie first. Login cookies usually have no expiry; long-lived
    // preferences are the better thing to lose when the 4 KB browser cookie limit is reached.
    let oldest = 0;
    for (let i = 1; i < working.cookies.length; i++) {
      if ((working.cookies[i].createdAt || 0) < (working.cookies[oldest].createdAt || 0)) oldest = i;
    }
    working.cookies.splice(oldest, 1);
    encoded = encryptJar(working, config.secret);
  }
  if (encoded.length > config.maxCookieBytes) return null;
  jar.cookies = working.cookies;
  return encoded;
}

export function sessionCookieHeader(value, config, { clear = false } = {}) {
  const base = `${SESSION_COOKIE}=${clear ? '' : value}; Path=/; HttpOnly; SameSite=None; Secure`;
  return clear ? `${base}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT` : `${base}; Max-Age=${config.ttlSeconds}`;
}

function hostnameOf(url) {
  try { return new URL(String(url)).hostname.toLowerCase().replace(/\.$/, ''); } catch { return ''; }
}

function pathOf(url) {
  try { return new URL(String(url)).pathname || '/'; } catch { return '/'; }
}

function hostMatches(cookieHost, host) {
  return host === cookieHost || host.endsWith('.' + cookieHost);
}

function pathMatches(cookiePath, requestPath) {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  if (cookiePath.endsWith('/')) return true;
  return requestPath.charAt(cookiePath.length) === '/';
}

export function cookieHeaderFor(jar, targetUrl, now = Date.now()) {
  if (!jar || !Array.isArray(jar.cookies) || !jar.cookies.length) return '';
  const url = new URL(String(targetUrl));
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const requestPath = url.pathname || '/';
  const isSecure = url.protocol === 'https:';
  const matched = [];
  for (const cookie of jar.cookies) {
    if (!cookie || !cookie.name) continue;
    if (cookie.expires && cookie.expires <= now) continue;
    if (cookie.secure && !isSecure) continue;
    if (cookie.hostOnly ? host !== cookie.domain : !hostMatches(cookie.domain, host)) continue;
    if (!pathMatches(cookie.path || '/', requestPath)) continue;
    matched.push(cookie);
  }
  matched.sort((a, b) => (b.path.length - a.path.length) || ((b.createdAt || 0) - (a.createdAt || 0)));
  return matched.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

export function cookiesForClient(jar, targetUrl, now = Date.now()) {
  if (!jar || !Array.isArray(jar.cookies)) return [];
  const url = new URL(String(targetUrl));
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const requestPath = url.pathname || '/';
  const isSecure = url.protocol === 'https:';
  return jar.cookies.filter((cookie) => {
    if (cookie.httpOnly) return false;
    if (cookie.expires && cookie.expires <= now) return false;
    if (cookie.secure && !isSecure) return false;
    return (cookie.hostOnly ? host === cookie.domain : hostMatches(cookie.domain, host)) && pathMatches(cookie.path || '/', requestPath);
  }).map((cookie) => ({ name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path }));
}

function parseSetCookie(line) {
  const parts = String(line || '').split(';');
  const first = parts.shift() || '';
  const index = first.indexOf('=');
  if (index <= 0) return null;
  const name = first.slice(0, index).trim();
  const value = first.slice(index + 1).trim();
  if (!validateCookieText(name, value)) return null;
  const out = { name, value, path: '/', domain: '', hostOnly: true, secure: false, httpOnly: false, sameSite: 'Lax', expires: 0, maxAge: null };
  for (const part of parts) {
    const eq = part.indexOf('=');
    const key = (eq >= 0 ? part.slice(0, eq) : part).trim().toLowerCase();
    const val = eq >= 0 ? part.slice(eq + 1).trim() : '';
    if (key === 'path' && val.startsWith('/')) out.path = val.slice(0, 512);
    else if (key === 'domain' && val) out.domain = val.replace(/^\.+/, '').toLowerCase().replace(/\.$/, '');
    else if (key === 'secure') out.secure = true;
    else if (key === 'httponly') out.httpOnly = true;
    else if (key === 'samesite') {
      const lower = val.toLowerCase();
      if (lower === 'strict') out.sameSite = 'Strict';
      else if (lower === 'none') out.sameSite = 'None';
      else out.sameSite = 'Lax';
    } else if (key === 'max-age') {
      const n = Number(val);
      if (Number.isFinite(n)) out.maxAge = n;
    } else if (key === 'expires') {
      const ts = Date.parse(val);
      if (Number.isFinite(ts)) out.expires = ts;
    }
  }
  return out;
}

function defaultCookiePath(pathname) {
  const path = String(pathname || '/');
  if (!path.startsWith('/') || path === '/') return '/';
  const last = path.lastIndexOf('/');
  return last <= 0 ? '/' : path.slice(0, last);
}

export function applySetCookie(jar, setCookieLine, requestUrl, now = Date.now()) {
  if (!jar || !Array.isArray(jar.cookies)) return false;
  let url;
  try { url = new URL(String(requestUrl)); } catch { return false; }
  const parsed = parseSetCookie(setCookieLine);
  if (!parsed) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const isSecureOrigin = url.protocol === 'https:';
  // Cookie name prefixes have strict browser-enforced requirements; enforce the same here so
  // a tampered or insecure response cannot downgrade a __Secure-/__Host- cookie.
  if (parsed.name.startsWith('__Secure-') && (!parsed.secure || !isSecureOrigin)) return false;
  if (parsed.name.startsWith('__Host-')) {
    if (!parsed.secure || !isSecureOrigin || parsed.domain || parsed.path !== '/') return false;
  }
  if (parsed.sameSite === 'None' && !parsed.secure) parsed.sameSite = 'Lax';
  let domain = host;
  let hostOnly = true;
  if (parsed.domain) {
    // A response can only set a cookie for its own host or a parent domain, and never for a
    // bare TLD or a known shared/public suffix.
    if (!hostMatches(parsed.domain, host)) return false;
    if (!parsed.domain.includes('.') || isPublicSuffix(parsed.domain)) return false;
    domain = parsed.domain;
    hostOnly = false;
  }
  const cookiePath = parsed.path && parsed.path.startsWith('/') && !/\.\./.test(parsed.path)
    ? parsed.path.slice(0, MAX_COOKIE_PATH_CHARS)
    : defaultCookiePath(url.pathname);
  let expires = parsed.expires || 0;
  if (parsed.maxAge != null) expires = now + parsed.maxAge * 1000;
  if (expires > now + MAX_COOKIE_AGE_MS) expires = now + MAX_COOKIE_AGE_MS;
  const remove = (parsed.maxAge != null && parsed.maxAge <= 0) || (expires > 0 && expires <= now);
  const existingIndex = jar.cookies.findIndex((cookie) => cookie.name === parsed.name && cookie.domain === domain && cookie.path === cookiePath);
  if (remove) {
    if (existingIndex >= 0) { jar.cookies.splice(existingIndex, 1); return true; }
    return false;
  }
  const cookie = {
    name: parsed.name,
    value: parsed.value,
    domain,
    hostOnly,
    path: cookiePath,
    secure: parsed.secure,
    httpOnly: parsed.httpOnly,
    sameSite: parsed.sameSite,
    expires,
    createdAt: existingIndex >= 0 ? (jar.cookies[existingIndex].createdAt || now) : now
  };
  if (existingIndex >= 0) jar.cookies[existingIndex] = cookie;
  else jar.cookies.push(cookie);
  pruneJarToLimits(jar);
  return true;
}

function secretBytes(config) {
  return Buffer.from(config.secret, 'utf8');
}

export function createSiteToken(config, jar, host, now = Date.now()) {
  if (!config.enabled || !jar || !jar.sid) return '';
  const expires = now + config.ttlSeconds * 1000;
  const normalizedHost = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!normalizedHost) return '';
  const data = `cm-site-v1|${jar.sid}|${normalizedHost}|${expires}`;
  const signature = createHmac('sha256', secretBytes(config)).update(data).digest('base64url');
  return `${expires}.${signature}`;
}

export function verifySiteToken(config, jar, host, token, now = Date.now()) {
  if (!config.enabled || !jar || !jar.sid) return false;
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return false;
  const expires = Number(parts[0]);
  if (!Number.isFinite(expires) || expires <= now) return false;
  const normalizedHost = String(host || '').toLowerCase().replace(/\.$/, '');
  const data = `cm-site-v1|${jar.sid}|${normalizedHost}|${expires}`;
  const expected = Buffer.from(createHmac('sha256', secretBytes(config)).update(data).digest('base64url'));
  const actual = Buffer.from(parts[1]);
  if (expected.length !== actual.length) return false;
  try { return timingSafeEqual(expected, actual); } catch { return false; }
}

export function siteTokenHost(token) {
  return '';
}

export function isNavigationRequest(request) {
  if (!request || !request.headers) return true;
  const mode = String(request.headers.get('sec-fetch-mode') || '').toLowerCase();
  const dest = String(request.headers.get('sec-fetch-dest') || '').toLowerCase();
  // Non-browser clients (tests, curl, server-side checks) do not send Fetch Metadata. Treat
  // them as trusted top-level clients; browser subresource fetches always send sec-fetch-mode.
  if (!mode) return true;
  return mode === 'navigate' && (!dest || ['document', 'iframe', 'frame', 'embed', 'object'].includes(dest));
}

export function summaryForHealth(config) {
  return {
    enabled: config.enabled,
    cookieName: SESSION_COOKIE,
    cookieAttributes: 'HttpOnly; SameSite=None; Secure; Path=/',
    encrypted: true,
    isolatedByHost: true,
    ttlSeconds: config.ttlSeconds,
    maxCookieBytes: config.maxCookieBytes,
    limits: config.limits || SESSION_LIMITS,
    reason: config.reason,
    note: 'The server stores an encrypted, authenticated, host-isolated upstream cookie jar inside one browser session cookie. Pages need a signed per-host token before jar cookies are attached. HTTPS or localhost is required because the session cookie is Secure and SameSite=None.'
  };
}
