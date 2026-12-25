// Code Maths web proxy backend (Netlify Function v2 compatible, shared with proxy-server.mjs).
//
// Security model
//   - Only public http(s) URLs on the approved provider allowlist are fetched.
//   - Loopback, private, link-local, metadata and non-public IP targets are blocked.
//   - Redirects are validated hop by hop (a redirect cannot escape the allowlist).
//   - Incoming cookies / Authorization headers are never forwarded to upstreams.
//   - HTML/CSS are rewritten to stay inside the proxy and served under a sandbox CSP.
//
// Environment variables:
//   WEB_PROXY_ENABLED=false          -> disable the endpoint completely
//   WEB_PROXY_USER_AGENT             -> override the outbound User-Agent
//   WEB_PROXY_ALLOWED_HOSTS          -> comma/space separated allowlist (replaces the built-in
//                                       approved-provider list). Each entry also permits its
//                                       subdomains; a bare "*" / open proxy is not allowed.
//
// No API keys or secrets are needed.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_BINARY_BYTES = 20 * 1024 * 1024;
const MAX_JSON_BYTES = 10 * 1024 * 1024;
const MAX_POST_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 25000;
const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 200;
const ALLOWED_PORTS = new Set(['80', '443']);
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36 CodeMathsProxy/1.0';

// Approved destinations used by the hub's web proxy, the Anix player and Koma's metadata links.
// Subdomains of every entry are permitted (for example ia800.us.archive.org).
export const DEFAULT_ALLOWED_HOSTS = Object.freeze([
  'archive.org',
  'tvmaze.com',
  'youtube.com',
  'youtu.be',
  'ytimg.com',
  'googlevideo.com',
  'tiktok.com',
  'discord.com',
  'wikipedia.org',
  'google.com',
  'gstatic.com',
  'googleapis.com',
  'duckduckgo.com',
  'bing.com',
  // Anix approved embed providers. Used for endpoint availability checks
  // (HEAD requests); video playback stays in the provider's own iframe.
  'cinesrc.st',
  'vidsrc.ir',
  'vidsrc2.ru',
  'vidsrc.sh'
]);

function proxyEnabled() {
  return String(process.env.WEB_PROXY_ENABLED || 'true').toLowerCase() !== 'false';
}

function approvedHosts() {
  const raw = process.env.WEB_PROXY_ALLOWED_HOSTS;
  const entries = raw && raw.trim() ? raw.split(/[\s,]+/) : [...DEFAULT_ALLOWED_HOSTS];
  const cleaned = [];
  for (const entry of entries) {
    let host = String(entry || '').trim().toLowerCase();
    if (!host) continue;
    if (host === '*' || host.includes('*')) continue; // an open wildcard is never allowed
    host = host.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\.+/, '').replace(/\.$/, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost')) continue;
    if (!/^[a-z0-9.-]+$/.test(host) && !isIP(host)) continue;
    if (!cleaned.includes(host)) cleaned.push(host);
  }
  return cleaned;
}

function isAllowedHost(host, approved = approvedHosts()) {
  const target = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!target) return false;
  return approved.some((allowed) => target === allowed || target.endsWith('.' + allowed));
}

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Range',
    'Access-Control-Expose-Headers': 'Content-Type, Content-Length, Content-Range, Accept-Ranges, X-Code-Maths-Proxy, X-Upstream-Status, X-Proxy-Error-Code',
    'Vary': 'Origin',
    ...extra
  };
}

function json(status, data, extra = {}) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra };
  // Expose the structured error code as a header so HEAD responses (which have
  // no body) can still report why the proxy refused a request.
  if (data && typeof data === 'object' && data.code) headers['X-Proxy-Error-Code'] = String(data.code);
  return new Response(JSON.stringify(data), { status, headers: corsHeaders(headers) });
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/\r|\n/g, '');
}

function errorPage(status, title, message, targetUrl = '') {
  const safeTarget = targetUrl ? escapeHtml(targetUrl) : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:radial-gradient(ellipse at 70% -10%,rgba(56,189,248,.22),transparent 45%),radial-gradient(ellipse at 0% 100%,rgba(45,212,191,.16),transparent 40%),#07090f;color:#eef6ff;font:14px/1.55 system-ui,"Segoe UI",sans-serif}
.card{max-width:560px;padding:26px;border-radius:22px;background:linear-gradient(160deg,rgba(16,34,62,.82),rgba(8,17,32,.88));border:1px solid rgba(125,190,255,.24);box-shadow:0 24px 60px rgba(0,4,14,.55)}
.badge{display:inline-flex;padding:5px 11px;border-radius:999px;border:1px solid rgba(125,190,255,.3);background:rgba(4,12,26,.45);color:#9db2d0;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;margin-bottom:12px}
h1{margin:0 0 8px;font-size:22px;letter-spacing:-.02em}
p{margin:0;color:#9db2d0}
code{display:block;margin-top:12px;padding:10px 12px;border-radius:12px;background:rgba(4,11,24,.55);border:1px solid rgba(125,190,255,.16);color:#8fdcf5;font-size:12px;overflow-wrap:anywhere}
</style></head>
<body><div class="card"><div class="badge">Code Maths Web Proxy · ${Number(status)}</div>
<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${safeTarget ? `<code>${safeTarget}</code>` : ''}</div></body></html>`;
  return new Response(html, {
    status,
    headers: corsHeaders({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox allow-scripts allow-forms allow-popups allow-downloads"
    })
  });
}

function proxyError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function isPrivateIpv4(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (p[2] === 0 || p[2] === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && p[2] === 100) return true;
  if (a === 203 && b === 0 && p[2] === 113) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIpv6(ip) {
  const clean = ip.toLowerCase().split('%')[0];
  if (!clean) return true;
  // Expand the address into eight 16-bit groups so embedded IPv4 forms
  // (::127.0.0.1, ::7f00:1, ::ffff:7f00:1) cannot slip past prefix checks.
  let normalized = clean;
  const dotted = normalized.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) {
    const p = dotted[1].split('.').map(Number);
    if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    normalized = normalized.slice(0, -dotted[1].length) + (((p[0] << 8) | p[1]).toString(16)) + ':' + (((p[2] << 8) | p[3]).toString(16));
  }
  let groups;
  if (normalized.includes('::')) {
    const halves = normalized.split('::');
    if (halves.length > 2) return true;
    const head = halves[0] ? halves[0].split(':') : [];
    const tail = halves[1] ? halves[1].split(':') : [];
    if (head.length + tail.length > 7) return true;
    groups = [...head, ...new Array(8 - head.length - tail.length).fill('0'), ...tail];
  } else {
    groups = normalized.split(':');
  }
  if (groups.length !== 8) return true;
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  if (nums.some((n) => !Number.isInteger(n))) return true;
  // ::/64 covers unspecified, loopback, IPv4-compatible and IPv4-mapped forms.
  if (nums[0] === 0 && nums[1] === 0 && nums[2] === 0 && nums[3] === 0) return true;
  // Unique-local fc00::/7, link-local fe80::/10, site-local fec0::/10, multicast ff00::/8.
  if ((nums[0] & 0xfe00) === 0xfc00) return true;
  if ((nums[0] & 0xffc0) === 0xfe80 || (nums[0] & 0xffc0) === 0xfec0) return true;
  if ((nums[0] & 0xff00) === 0xff00) return true;
  // NAT64 64:ff9b::/96 and 64:ff9b:1::/48.
  if (nums[0] === 0x0064 && nums[1] === 0xff9b) return true;
  // Discard-only 100::/64.
  if (nums[0] === 0x0100 && nums[1] === 0 && nums[2] === 0 && nums[3] === 0) return true;
  // 6to4 2002::/16 and Teredo 2001::/32 can embed private IPv4 addresses.
  if (nums[0] === 0x2002) return true;
  if (nums[0] === 0x2001 && nums[1] === 0x0000) return true;
  // Documentation 2001:db8::/32, benchmarking 2001:2::/48, ORCHID 2001:10::/28 and 2001:20::/28.
  if (nums[0] === 0x2001 && (nums[1] === 0x0db8 || (nums[1] === 0x0002 && nums[2] === 0) || (nums[1] & 0xfff0) === 0x0010 || (nums[1] & 0xfff0) === 0x0020)) return true;
  return false;
}

async function validateTarget(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw proxyError(400, 'INVALID_URL', 'That is not a valid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw proxyError(400, 'BAD_SCHEME', 'Only http:// and https:// URLs are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw proxyError(400, 'CREDENTIALS_IN_URL', 'URLs with usernames or passwords are not allowed.');
  }
  if (parsed.port && !ALLOWED_PORTS.has(parsed.port)) {
    throw proxyError(400, 'BAD_PORT', 'Only standard web ports (80 and 443) are allowed.');
  }
  const rawHost = parsed.hostname.toLowerCase().replace(/\.$/, '');
  // Node keeps IPv6 brackets in URL.hostname (for example "[::1]"). Strip them
  // before net.isIP and DNS lookup so loopback and private IPv6 targets are blocked.
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    throw proxyError(403, 'LOCAL_HOST', 'Local and private network addresses are blocked.');
  }
  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    if (isPrivateIpv4(host)) throw proxyError(403, 'PRIVATE_IP', 'Private network addresses are blocked.');
  } else if (ipVersion === 6) {
    if (isPrivateIpv6(host)) throw proxyError(403, 'PRIVATE_IP', 'Private network addresses are blocked.');
  }
  if (!isAllowedHost(host)) {
    throw proxyError(403, 'HOST_NOT_ALLOWED', 'This destination is not on the approved provider allowlist. Only approved domains are permitted through this proxy.');
  }
  if (!ipVersion) {
    let records;
    try {
      records = await lookup(host, { all: true, verbatim: true });
    } catch {
      throw proxyError(502, 'DNS_FAILED', 'That domain could not be resolved.');
    }
    if (!records.length) throw proxyError(502, 'DNS_FAILED', 'That domain could not be resolved.');
    for (const record of records) {
      if (record.family === 4 && isPrivateIpv4(record.address)) throw proxyError(403, 'PRIVATE_IP', 'That domain points to a private network address.');
      if (record.family === 6 && isPrivateIpv6(record.address)) throw proxyError(403, 'PRIVATE_IP', 'That domain points to a private network address.');
    }
  }
  parsed.hash = '';
  return parsed;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchOnce(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: options.method,
      body: options.body,
      redirect: 'manual',
      signal: controller.signal,
      headers: options.headers
    });
  } catch (error) {
    if (error && error.name === 'AbortError') throw proxyError(504, 'TIMEOUT', 'The website took too long to respond.');
    throw proxyError(502, 'NETWORK', 'The website could not be reached.');
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithRedirects(startUrl, options) {
  let current = startUrl;
  let method = options.method || 'GET';
  let body = options.body;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await validateTarget(current.href);
    const retryable = method === 'GET' || method === 'HEAD';
    let response;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        response = await fetchOnce(current.href, { method, body, headers: options.headers });
      } catch (error) {
        // Retry a transient network failure once for safe methods. Never retry timeouts
        // (they already waited the full timeout) or non-idempotent POST requests.
        if (attempt < MAX_ATTEMPTS && retryable && error && error.code === 'NETWORK') {
          await sleep(RETRY_DELAY_MS);
          continue;
        }
        throw error;
      }
      if (attempt < MAX_ATTEMPTS && retryable && [429, 502, 503, 504].includes(response.status)) {
        const retryAfter = Number(response.headers.get('retry-after'));
        try { await response.body?.cancel(); } catch {}
        await sleep(Math.min(1000, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : RETRY_DELAY_MS));
        continue;
      }
      break;
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) return { response, finalUrl: current };
      if (hop === MAX_REDIRECTS) throw proxyError(502, 'TOO_MANY_REDIRECTS', 'Too many redirects.');
      let next;
      try {
        next = new URL(location, current);
      } catch {
        throw proxyError(502, 'BAD_REDIRECT', 'The website returned an invalid redirect.');
      }
      if (response.status === 303 || response.status === 301 || response.status === 302) { method = 'GET'; body = undefined; }
      try { await response.body?.cancel(); } catch {}
      current = next;
      continue;
    }
    return { response, finalUrl: current };
  }
  throw proxyError(502, 'TOO_MANY_REDIRECTS', 'Too many redirects.');
}

function makeProxyUrl(endpoint, absoluteUrl) {
  return `${endpoint}?url=${encodeURIComponent(absoluteUrl)}`;
}

function shouldSkipUrl(value) {
  const v = String(value || '').trim();
  if (!v) return true;
  return /^(#|data:|javascript:|vbscript:|mailto:|tel:|blob:|about:)/i.test(v);
}

function absolutize(baseUrl, value) {
  try {
    const resolved = new URL(value, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    return resolved.href;
  } catch {
    return null;
  }
}

function rewriteCss(css, baseUrl, endpoint) {
  let out = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (match, quote, value) => {
    if (shouldSkipUrl(value)) return match;
    const abs = absolutize(baseUrl, value.trim());
    if (!abs) return match;
    return `url("${makeProxyUrl(endpoint, abs)}")`;
  });
  out = out.replace(/@import\s+(['"])([^'"]+)\1/gi, (match, quote, value) => {
    if (shouldSkipUrl(value)) return match;
    const abs = absolutize(baseUrl, value.trim());
    if (!abs) return match;
    return `@import "${makeProxyUrl(endpoint, abs)}"`;
  });
  return out;
}

function rewriteSrcset(value, baseUrl, endpoint) {
  return value.split(',').map((part) => {
    const trimmed = part.trim();
    if (!trimmed) return part;
    const pieces = trimmed.split(/\s+/);
    const abs = absolutize(baseUrl, pieces[0]);
    if (abs && !shouldSkipUrl(pieces[0])) pieces[0] = makeProxyUrl(endpoint, abs);
    return pieces.join(' ');
  }).join(', ');
}

function rewriteHtml(html, finalUrl, endpoint) {
  const base = finalUrl.href;
  let out = html;

  // Remove tags that can break embedding or inject policies we do not control.
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?(?:content-security-policy|refresh)["']?[^>]*>/gi, '');
  out = out.replace(/\sintegrity\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');

  // Rewrite attributes that load or navigate to resources.
  out = out.replace(/(\b(?:href|src|action|poster|data-src|data-href)\s*=\s*)(["'])(.*?)\2/gi, (match, prefix, quote, value) => {
    if (shouldSkipUrl(value)) return match;
    if (value.trim().startsWith('//')) {
      const abs = absolutize(base, value.trim());
      return abs ? `${prefix}${quote}${escapeAttr(makeProxyUrl(endpoint, abs))}${quote}` : match;
    }
    if (value.trim().startsWith('data:')) return match;
    const abs = absolutize(base, value.trim());
    if (!abs) return match;
    return `${prefix}${quote}${escapeAttr(makeProxyUrl(endpoint, abs))}${quote}`;
  });

  // GET form submission replaces the action URL's query string with the form
  // fields, which would drop the proxy's ?url= parameter. Replace GET form
  // actions with the proxy endpoint and carry the upstream target in hidden
  // inputs; handleWebProxy merges the remaining fields into the upstream query.
  out = out.replace(/<form\b[^>]*>/gi, (tag) => {
    if (/\bmethod\s*=\s*(?:"post"|'post'|post\b)/i.test(tag)) return tag;
    let target = base;
    const actionMatch = tag.match(/\baction\s*=\s*(["'])(.*?)\1/i);
    if (actionMatch) {
      try {
        const action = actionMatch[2];
        if (action.startsWith(endpoint)) {
          const proxied = new URL(action).searchParams.get('url');
          if (proxied) target = proxied;
        } else {
          const direct = new URL(action, base);
          if (direct.protocol === 'http:' || direct.protocol === 'https:') target = direct.href;
        }
      } catch {}
      tag = tag.replace(actionMatch[0], `action="${escapeAttr(endpoint)}"`);
    } else {
      tag = tag.replace(/^<form\b/i, `<form action="${escapeAttr(endpoint)}"`);
    }
    return tag.replace(/>$/, `><input type="hidden" name="url" value="${escapeAttr(target)}"><input type="hidden" name="__proxy_form" value="1">`);
  });

  out = out.replace(/(\bsrcset\s*=\s*)(["'])(.*?)\2/gi, (match, prefix, quote, value) => {
    return `${prefix}${quote}${escapeAttr(rewriteSrcset(value, base, endpoint))}${quote}`;
  });

  // Rewrite inline style="" URLs.
  out = out.replace(/(\bstyle\s*=\s*)(["'])(.*?)\2/gi, (match, prefix, quote, value) => {
    if (!/url\(|@import/i.test(value)) return match;
    return `${prefix}${quote}${escapeAttr(rewriteCss(value, base, endpoint))}${quote}`;
  });

  // Rewrite URLs inside <style> blocks.
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (match, open, css, close) => {
    return open + rewriteCss(css, base, endpoint) + close;
  });

  // Help unrewritten relative requests and make relative links resolve correctly.
  const baseTag = `<base href="${escapeAttr(base)}">`;
  if (/<head\b[^>]*>/i.test(out)) {
    out = out.replace(/<head\b[^>]*>/i, (match) => `${match}${baseTag}`);
  } else {
    out = `${baseTag}${out}`;
  }
  return out;
}

function safeHeaderValue(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

async function handleProxyFetch(request, targetUrl, context) {
  const reqUrl = new URL(request.url);
  const endpoint = `${reqUrl.origin}${reqUrl.pathname}`;
  const method = request.method.toUpperCase();
  const forwardMethod = ['GET', 'HEAD', 'POST'].includes(method) ? method : 'GET';
  const wantsJson = (request.headers.get('accept') || '').includes('application/json') || reqUrl.searchParams.get('format') === 'json';

  let body;
  if (forwardMethod === 'POST') {
    const raw = await request.arrayBuffer();
    if (raw.byteLength > MAX_POST_BYTES) return errorPage(413, 'Request too large', 'Form and POST bodies are limited to 1 MB through the proxy.', targetUrl);
    body = raw;
  }

  // Build outbound headers from an explicit allowlist. Cookies, Authorization,
  // Proxy-Authorization and other private client headers are never forwarded.
  const headers = {
    'User-Agent': process.env.WEB_PROXY_USER_AGENT || DEFAULT_UA,
    'Accept': forwardMethod === 'POST' ? (request.headers.get('accept') || '*/*') : (request.headers.get('accept') || 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8'),
    'Accept-Language': 'en-US,en;q=0.9'
  };
  if (forwardMethod === 'POST') {
    const ct = request.headers.get('content-type');
    if (ct) headers['Content-Type'] = ct;
  }
  const range = request.headers.get('range');
  if (range && forwardMethod === 'GET') headers['Range'] = range;

  const { response, finalUrl } = await fetchWithRedirects(new URL(targetUrl), { method: forwardMethod, body, headers });
  const upstreamType = safeHeaderValue(response.headers.get('content-type') || 'application/octet-stream');
  const mime = upstreamType.split(';')[0].toLowerCase().trim() || 'application/octet-stream';
  const status = response.status;
  const isHtml = mime === 'text/html' || mime === 'application/xhtml+xml';
  const isCss = mime === 'text/css';
  const isJsonMime = mime === 'application/json' || mime.endsWith('+json');
  const isMedia = mime.startsWith('video/') || mime.startsWith('audio/');
  const isImage = mime.startsWith('image/');
  const isFont = mime.startsWith('font/') || mime.includes('font');
  const encoding = response.headers.get('content-encoding');

  // JSON error responses from upstream websites are reported consistently for API-style calls.
  if (status >= 400 && wantsJson && !isJsonMime) {
    try { await response.body?.cancel(); } catch {}
    return json(status, { ok: false, error: `The website responded with HTTP ${status}.`, upstreamStatus: status, url: finalUrl.href }, { 'X-Upstream-Status': String(status) });
  }

  const outHeaders = corsHeaders({
    'Content-Type': upstreamType,
    'Cache-Control': isHtml || isCss || isJsonMime ? 'no-store' : isMedia ? 'public, max-age=300, no-transform' : isImage || isFont ? 'public, max-age=600' : 'private, max-age=60',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-popups allow-downloads allow-presentation',
    'X-Code-Maths-Proxy': '1',
    'X-Upstream-Status': String(status)
  });

  // Preserve range/validator metadata for media seeking and conditional requests.
  const forwardNames = { 'accept-ranges': 'Accept-Ranges', 'content-range': 'Content-Range', 'etag': 'ETag', 'last-modified': 'Last-Modified' };
  for (const [name, header] of Object.entries(forwardNames)) {
    const value = response.headers.get(name);
    if (value) outHeaders[header] = safeHeaderValue(value);
  }
  const upstreamLength = Number(response.headers.get('content-length'));
  const hasLength = Number.isFinite(upstreamLength) && upstreamLength >= 0;

  // Rewrite HTML/CSS. These are bounded to keep memory and CPU predictable.
  if (isHtml || isCss) {
    if (hasLength && upstreamLength > MAX_HTML_BYTES) {
      try { await response.body?.cancel(); } catch {}
      return errorPage(502, 'Page too large', 'The page is larger than the proxy size limit.', finalUrl.href);
    }
    if (forwardMethod === 'HEAD') {
      try { await response.body?.cancel(); } catch {}
      if (hasLength && !encoding) outHeaders['Content-Length'] = String(upstreamLength);
      outHeaders['Content-Type'] = `${mime}; charset=utf-8`;
      return new Response(null, { status, headers: outHeaders });
    }
    const rawBuffer = Buffer.from(await response.arrayBuffer());
    if (rawBuffer.byteLength > MAX_HTML_BYTES) return errorPage(502, 'Page too large', 'The page is larger than the proxy size limit.', finalUrl.href);
    const text = rawBuffer.toString('utf8');
    const rewritten = isHtml ? rewriteHtml(text, finalUrl, endpoint) : rewriteCss(text, finalUrl, endpoint);
    outHeaders['Content-Type'] = `${mime}; charset=utf-8`;
    outHeaders['Content-Length'] = String(Buffer.byteLength(rewritten, 'utf8'));
    return new Response(rewritten, { status, headers: outHeaders });
  }

  if (isJsonMime) {
    if (hasLength && upstreamLength > MAX_JSON_BYTES) {
      try { await response.body?.cancel(); } catch {}
      return json(502, { ok: false, error: 'The JSON response is larger than the proxy size limit.', code: 'TOO_LARGE' });
    }
    if (forwardMethod === 'HEAD') {
      try { await response.body?.cancel(); } catch {}
      if (hasLength && !encoding) outHeaders['Content-Length'] = String(upstreamLength);
      return new Response(null, { status, headers: outHeaders });
    }
    const rawBuffer = Buffer.from(await response.arrayBuffer());
    if (rawBuffer.byteLength > MAX_JSON_BYTES) return json(502, { ok: false, error: 'The JSON response is larger than the proxy size limit.', code: 'TOO_LARGE' });
    outHeaders['Content-Length'] = String(rawBuffer.byteLength);
    return new Response(rawBuffer, { status, headers: outHeaders });
  }

  // Media (video/audio) and Range requests are streamed so large, authorised files
  // work without buffering them in memory. Seekable responses keep their 206 status.
  const streamMedia = isMedia || (range && forwardMethod === 'GET');
  if (streamMedia) {
    if (forwardMethod === 'HEAD' || status === 204 || status === 304 || !response.body) {
      try { await response.body?.cancel(); } catch {}
      if (hasLength && !encoding) outHeaders['Content-Length'] = String(upstreamLength);
      return new Response(null, { status, headers: outHeaders });
    }
    if (hasLength && !encoding) outHeaders['Content-Length'] = String(upstreamLength);
    return new Response(response.body, { status, headers: outHeaders });
  }

  if (hasLength && upstreamLength > MAX_BINARY_BYTES) {
    try { await response.body?.cancel(); } catch {}
    return errorPage(502, 'Response too large', 'The file is larger than the proxy size limit for non-media downloads.', finalUrl.href);
  }
  if (forwardMethod === 'HEAD' || status === 204 || status === 304) {
    try { await response.body?.cancel(); } catch {}
    if (hasLength && !encoding) outHeaders['Content-Length'] = String(upstreamLength);
    return new Response(null, { status, headers: outHeaders });
  }
  const rawBuffer = Buffer.from(await response.arrayBuffer());
  if (rawBuffer.byteLength > MAX_BINARY_BYTES) return errorPage(502, 'Response too large', 'The file is larger than the proxy size limit for non-media downloads.', finalUrl.href);
  outHeaders['Content-Length'] = String(rawBuffer.byteLength);
  return new Response(rawBuffer, { status, headers: outHeaders });
}

export async function handleWebProxy(request, context = {}) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }
  if (!proxyEnabled()) {
    return json(503, { ok: false, error: 'The web proxy is disabled on this deployment (WEB_PROXY_ENABLED=false).', code: 'DISABLED' });
  }
  if (url.searchParams.get('health') === '1') {
    const approved = approvedHosts();
    return json(200, {
      ok: true,
      service: 'Code Maths Web Proxy',
      enabled: true,
      allowlist: { custom: Boolean(process.env.WEB_PROXY_ALLOWED_HOSTS), hosts: approved },
      maxHtmlBytes: MAX_HTML_BYTES,
      maxBinaryBytes: MAX_BINARY_BYTES,
      features: { streamingMedia: true, retries: true, rangeRequests: true, redirectValidation: true }
    });
  }

  let targetUrl = url.searchParams.get('url');
  const wantsJson = (request.headers.get('accept') || '').includes('application/json') || url.searchParams.get('format') === 'json';
  if (!targetUrl) {
    if (wantsJson) {
      return json(400, { ok: false, error: 'Missing ?url=https://... parameter.', code: 'MISSING_URL' });
    }
    return errorPage(400, 'Missing address', 'Add a full URL in the address bar, for example https://example.com/');
  }
  targetUrl = String(targetUrl).trim();
  if (/^(javascript|data|vbscript|file):/i.test(targetUrl)) {
    return json(400, { ok: false, error: 'That URL scheme is not allowed.', code: 'BAD_SCHEME' });
  }
  if (!/^https?:\/\//i.test(targetUrl)) targetUrl = 'https://' + targetUrl;
  if (url.searchParams.get('__proxy_form') === '1') {
    try {
      const merged = new URL(targetUrl);
      for (const [key, value] of url.searchParams) {
        if (key === 'url' || key === '__proxy_form') continue;
        merged.searchParams.append(key, value);
      }
      targetUrl = merged.href;
    } catch {}
  }

  try {
    return await handleProxyFetch(request, targetUrl, context);
  } catch (error) {
    const status = Number(error && error.status) || 502;
    const code = (error && error.code) || 'PROXY_ERROR';
    const message = error && error.message ? error.message : 'The proxy could not load that page.';
    let safeTarget = targetUrl;
    try { const parsed = new URL(targetUrl); safeTarget = `${parsed.origin}${parsed.pathname}`; } catch {}
    console.error('Web proxy error:', status, code, safeTarget, message);
    if (wantsJson) return json(status, { ok: false, error: message, code });
    const titles = {
      400: 'Invalid address',
      403: 'Blocked address',
      413: 'Request too large',
      429: 'Too many requests',
      502: 'Could not load page',
      504: 'Website timed out'
    };
    return errorPage(status, titles[status] || 'Could not load page', message, targetUrl);
  }
}

export default async function handler(request, context) {
  return handleWebProxy(request, context);
}
