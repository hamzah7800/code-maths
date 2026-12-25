// Code Maths Web Proxy backend (Netlify Function v2 compatible, shared with proxy-server.mjs).
//
// Security model (Web Proxy 3.0)
//   - General public websites are allowed by default. An optional restricted allowlist mode is
//     still available (WEB_PROXY_ALLOWED_HOSTS or WEB_PROXY_CONTENT_POLICY=allowlist).
//   - Loopback, private, link-local, metadata, documentation and non-public IP targets are blocked.
//   - DNS is resolved and validated once, then the connection is pinned to the validated address
//     so a second DNS answer cannot redirect the request (DNS rebinding protection).
//   - Redirects are validated hop by hop with the same policy (scheme, port, host, IP).
//   - Incoming cookies / Authorization headers are never forwarded to upstreams.
//   - A configurable content policy blocks adult destinations, known-malicious entries and
//     dangerous executable downloads. The built-in lists are small and heuristic: they can miss
//     content and can over-block. Operators can extend them with environment variables.
//   - HTML/CSS/JS are rewritten to stay inside the proxy; JS is never rewritten blindly (only
//     static import/export/dynamic-import specifiers are changed, using a tokenizer).
//   - A small runtime shim is injected into HTML to route fetch/XHR/dynamic URLs through the
//     proxy, fall back to in-memory storage in the sandboxed iframe, and handle history/forms.
//
// Environment variables:
//   WEB_PROXY_ENABLED=false                 -> disable the endpoint completely
//   WEB_PROXY_USER_AGENT                    -> override the outbound User-Agent
//   WEB_PROXY_ALLOWED_HOSTS                 -> restricted allowlist mode (comma/space separated;
//                                             replaces general public access). "*" is rejected.
//   WEB_PROXY_BLOCKED_HOSTS                 -> extra blocked host suffixes (comma/space separated)
//   WEB_PROXY_CONTENT_POLICY                -> general (default), allowlist or off (no adult /
//                                             malicious / download filtering; SSRF guards stay on)
//   WEB_PROXY_BLOCK_ADULT                   -> true/false (default true in general mode)
//   WEB_PROXY_BLOCK_MALICIOUS               -> true/false (default true)
//   WEB_PROXY_BLOCK_DANGEROUS_DOWNLOADS     -> true/false (default true)
//   WEB_PROXY_TIMEOUT_MS                    -> upstream timeout in milliseconds (default 25000)
//
// No API keys or secrets are needed.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';

const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_BYTES = 5 * 1024 * 1024;
const MAX_JSON_BYTES = 10 * 1024 * 1024;
const MAX_BINARY_BYTES = 20 * 1024 * 1024;
const MAX_POST_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = Math.max(2000, Number(process.env.WEB_PROXY_TIMEOUT_MS) || 25000);
const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 200;
const ALLOWED_PORTS = new Set(['80', '443']);
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36 CodeMathsProxy/3.0';

// DNS cache (validated records only) and response cache bounds.
const DNS_TTL_MS = 30000;
const DNS_NEGATIVE_TTL_MS = 5000;
const DNS_CACHE_MAX = 256;
const RESPONSE_CACHE_MAX_ENTRIES = 64;
const RESPONSE_CACHE_MAX_BYTES = 8 * 1024 * 1024;
const RESPONSE_CACHE_MAX_OBJECT = 2 * 1024 * 1024;
const RESPONSE_CACHE_MAX_TTL_MS = 300000;

// Approved destinations previously used for the strict allowlist. Kept exported because the
// Anix provider checks and the hub tests still rely on this manifest in restricted mode.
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

// Adult-content classifier: a small list plus hostname-label heuristics. It is intentionally
// conservative about substring matching to avoid blocking ordinary education/gaming sites, and
// it cannot be complete. Uncertainty is reported in the health endpoint and error explanations.
const BUILTIN_ADULT_SUFFIXES = Object.freeze([
  'pornhub.com', 'xvideos.com', 'xnxx.com', 'xhamster.com', 'redtube.com', 'youporn.com',
  'onlyfans.com', 'chaturbate.com', 'stripchat.com', 'spankbang.com', 'brazzers.com',
  'rule34.xxx', 'e621.net', 'literotica.com', 'livejasmin.com', 'bongacams.com', 'cam4.com',
  'hqporner.com', 'eporner.com', 'txxx.com', 'motherless.com', 'beeg.com', 'youjizz.com',
  'hclips.com', 'tube8.com', 'redwap.me', 'porn.com', 'sex.com', 'pornhd.com', 'xhamster.desi',
  'xnxx.tv', 'javhd.com', 'javbus.com', 'missav.com', 'jable.tv', 'hanime.tv', 'nhentai.net'
]);
const ADULT_TLDS = new Set(['xxx', 'porn', 'sex', 'adult', 'sexy']);
const ADULT_LABELS = new Set([
  'porn', 'porno', 'xxx', 'xvideo', 'xvideos', 'xnxx', 'xhamster', 'hentai', 'nsfw', 'milf',
  'blowjob', 'escort', 'escorts', 'camgirl', 'camgirls', 'onlyfans', 'chaturbate', 'brazzers',
  'rule34', 'fap', 'jav', 'fetish', 'erotic', 'erotica', 'sexting', 'sexcam', 'nudes',
  'pornography', 'strippers', 'striptease', 'redtube', 'youporn', 'spankbang'
]);

// Known-malicious destinations: only clearly reserved example/test names are built in. Real
// threat intelligence changes daily, so operators should supply WEB_PROXY_BLOCKED_HOSTS from
// their own feed. This is reported honestly instead of pretending the list is complete.
const BUILTIN_MALICIOUS_SUFFIXES = Object.freeze([
  'malware.test', 'phishing.test', 'malware.example', 'phishing.example',
  'malicious.example', 'eicar.example'
]);

// Dangerous download types and extensions (executables and installers).
const DANGEROUS_MIME = new Set([
  'application/x-msdownload', 'application/x-msdos-program', 'application/x-msi',
  'application/vnd.microsoft.portable-executable', 'application/x-executable',
  'application/x-elf', 'application/x-sh', 'application/x-bat', 'application/x-ms-shortcut',
  'application/java-archive', 'application/vnd.android.package-archive', 'application/x-apple-diskimage',
  'application/x-dosexec', 'application/x-com', 'application/x-scr', 'application/vnd.ms-excel.sheet.macroenabled.12'
]);
const DANGEROUS_EXT = /\.(exe|msi|msp|bat|cmd|com|scr|pif|ps1|psm1|vbs|vbe|wsf|wsh|hta|jar|apk|dll|sys|lnk|reg|dmg|pkg|deb|rpm)$/i;
const DANGEROUS_OCTET_EXT = /\.(exe|msi|msp|bat|cmd|com|scr|pif|ps1|psm1|vbs|vbe|wsf|wsh|hta|jar|apk|dll|sys|lnk|reg)$/i;

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

function proxyEnabled() {
  return String(process.env.WEB_PROXY_ENABLED || 'true').toLowerCase() !== 'false';
}

function envBool(name, fallback) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === '') return fallback;
  return !/^(0|false|no|off)$/i.test(String(raw).trim());
}

function contentPolicy() {
  const hasAllowEnv = Boolean(process.env.WEB_PROXY_ALLOWED_HOSTS && process.env.WEB_PROXY_ALLOWED_HOSTS.trim());
  const rawMode = String(process.env.WEB_PROXY_CONTENT_POLICY || '').trim().toLowerCase();
  let mode = rawMode;
  if (!['general', 'allowlist', 'off'].includes(mode)) mode = hasAllowEnv ? 'allowlist' : 'general';
  if (hasAllowEnv && !rawMode) mode = 'allowlist';
  const general = mode === 'general';
  return {
    mode,
    allowlistMode: mode === 'allowlist',
    blockAdult: general && envBool('WEB_PROXY_BLOCK_ADULT', true),
    blockMalicious: mode !== 'off' && envBool('WEB_PROXY_BLOCK_MALICIOUS', true),
    blockDangerousDownloads: mode !== 'off' && envBool('WEB_PROXY_BLOCK_DANGEROUS_DOWNLOADS', true),
    note: 'Content filters use a small built-in list and hostname heuristics. They can miss content and can over-block; add WEB_PROXY_BLOCKED_HOSTS for a local blocklist.'
  };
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
    try { if (host && !host.includes('xn--')) host = domainToASCII(host) || host; } catch {}
    if (!host || host === 'localhost' || host.endsWith('.localhost')) continue;
    if (!/^[a-z0-9.-]+$/.test(host) && !isIP(host)) continue;
    if (!cleaned.includes(host)) cleaned.push(host);
  }
  return cleaned;
}

function blockedHosts() {
  const cleaned = [];
  for (const entry of String(process.env.WEB_PROXY_BLOCKED_HOSTS || '').split(/[\s,]+/)) {
    let host = String(entry || '').trim().toLowerCase().replace(/^\.+/, '').replace(/\.$/, '');
    if (!host || host === '*') continue;
    try { host = domainToASCII(host) || host; } catch {}
    if (!/^[a-z0-9.-]+$/.test(host)) continue;
    if (!cleaned.includes(host)) cleaned.push(host);
  }
  return cleaned;
}

function matchesHostList(host, list) {
  return list.some((allowed) => host === allowed || host.endsWith('.' + allowed));
}

function isAllowedHost(host, approved = approvedHosts()) {
  return matchesHostList(host, approved);
}

function isAdultHost(host) {
  if (matchesHostList(host, BUILTIN_ADULT_SUFFIXES)) return true;
  const labels = host.split('.');
  const tld = labels[labels.length - 1] || '';
  if (ADULT_TLDS.has(tld)) return true;
  for (const label of labels) {
    if (ADULT_LABELS.has(label)) return true;
    for (const token of label.split(/[-_]+/)) {
      if (token && ADULT_LABELS.has(token)) return true;
    }
  }
  return false;
}

function isMaliciousHost(host) {
  return matchesHostList(host, BUILTIN_MALICIOUS_SUFFIXES);
}

function requestOrigin(request) {
  const raw = safeOrigin(request && request.headers ? request.headers.get('origin') : '');
  return raw;
}

function safeOrigin(value) {
  const origin = String(value || '').trim();
  if (!origin || origin === '*' || origin.length > 200 || /[\r\n]/.test(origin)) return '';
  return origin;
}

function corsHeaders(extra = {}, origin = '') {
  const safe = safeOrigin(origin);
  return {
    // Reflecting the request origin (including the literal "null" of a sandboxed iframe) lets
    // pages use credentialed fetch/XHR. The proxy never forwards cookies or Authorization to
    // upstreams, so this does not expose any user session. Without an Origin header we keep "*".
    'Access-Control-Allow-Origin': safe || '*',
    ...(safe ? { 'Access-Control-Allow-Credentials': 'true' } : {}),
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Range, X-Requested-With',
    'Access-Control-Expose-Headers': 'Content-Type, Content-Length, Content-Range, Accept-Ranges, Content-Disposition, ETag, Last-Modified, X-Code-Maths-Proxy, X-Upstream-Status, X-Proxy-Error-Code, X-Proxy-Cache, X-Proxy-Redirects, X-Proxy-Time-Ms, X-Proxy-Resolved-Ip, X-Proxy-Response-Size, X-Proxy-Policy, X-Proxy-Final-Url',
    'Vary': 'Origin',
    ...extra
  };
}

function json(status, data, extra = {}, origin = '') {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra };
  // Expose the structured error code as a header so HEAD responses (which have
  // no body) can still report why the proxy refused a request.
  if (data && typeof data === 'object' && data.code) headers['X-Proxy-Error-Code'] = String(data.code);
  return new Response(JSON.stringify(data), { status, headers: corsHeaders(headers, origin) });
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/\r|\n/g, '');
}

function decodeEntities(value) {
  return String(value == null ? '' : value).replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (match, name) => {
    const key = name.toLowerCase();
    if (key === 'amp') return '&';
    if (key === 'quot') return '"';
    if (key === 'apos') return "'";
    if (key === 'lt') return '<';
    if (key === 'gt') return '>';
    if (key === 'nbsp') return ' ';
    if (key.startsWith('#x')) { try { return String.fromCodePoint(parseInt(key.slice(2), 16)); } catch { return match; } }
    if (key.startsWith('#')) { try { return String.fromCodePoint(parseInt(key.slice(1), 10)); } catch { return match; } }
    return match;
  });
}

function errorPage(status, title, message, targetUrl = '', code = '', origin = '') {
  const safeTarget = targetUrl ? escapeHtml(targetUrl) : '';
  const badge = `Code Maths Web Proxy · ${Number(status)}${code ? ' · ' + escapeHtml(code) : ''}`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:radial-gradient(ellipse at 70% -10%,rgba(56,189,248,.22),transparent 45%),radial-gradient(ellipse at 0% 100%,rgba(45,212,191,.16),transparent 40%),#07090f;color:#eef6ff;font:14px/1.55 system-ui,"Segoe UI",sans-serif}
.card{max-width:600px;padding:26px;border-radius:22px;background:linear-gradient(160deg,rgba(16,34,62,.82),rgba(8,17,32,.88));border:1px solid rgba(125,190,255,.24);box-shadow:0 24px 60px rgba(0,4,14,.55)}
.badge{display:inline-flex;padding:5px 11px;border-radius:999px;border:1px solid rgba(125,190,255,.3);background:rgba(4,12,26,.45);color:#9db2d0;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;margin-bottom:12px}
h1{margin:0 0 8px;font-size:22px;letter-spacing:-.02em}
p{margin:0;color:#9db2d0}
code{display:block;margin-top:12px;padding:10px 12px;border-radius:12px;background:rgba(4,11,24,.55);border:1px solid rgba(125,190,255,.16);color:#8fdcf5;font-size:12px;overflow-wrap:anywhere}
a{color:#8fdcf5}
</style></head>
<body><div class="card"><div class="badge">${badge}</div>
<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${safeTarget ? `<code>${safeTarget}</code>` : ''}${safeTarget && /^https?:\/\//i.test(targetUrl) ? `<p style="margin-top:12px"><a href="${escapeAttr(targetUrl)}" target="_blank" rel="noopener noreferrer">Open this address directly ↗</a></p>` : ''}</div></body></html>`;
  return new Response(html, {
    status,
    headers: corsHeaders({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Code-Maths-Proxy': '1',
      'Content-Security-Policy': "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-downloads allow-modals allow-pointer-lock allow-orientation-lock",
      ...(code ? { 'X-Proxy-Error-Code': code } : {})
    }, origin)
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

const LOCAL_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.intranet', '.corp'];
const METADATA_HOSTS = ['metadata.google.internal', 'metadata.goog', 'instance-data', 'instance-data.ec2.internal', 'metadata.azure.com', 'metadata.azure.internal'];
const NUMERIC_HOST_RE = /^(0x[0-9a-f]+|[0-9]+)(\.(0x[0-9a-f]+|[0-9]+))*$/i;

function checkHostPolicy(host, policy) {
  if (policy.allowlistMode) {
    if (!isAllowedHost(host)) {
      throw proxyError(403, 'HOST_NOT_ALLOWED', 'This destination is not on the restricted allowlist for this deployment. Remove WEB_PROXY_ALLOWED_HOSTS or use WEB_PROXY_CONTENT_POLICY=general to allow ordinary public websites.');
    }
  }
  if (matchesHostList(host, blockedHosts())) {
    throw proxyError(403, 'BLOCKED_HOST', 'This destination is blocked by the proxy blocklist (WEB_PROXY_BLOCKED_HOSTS).');
  }
  if (policy.blockMalicious && isMaliciousHost(host)) {
    throw proxyError(403, 'CONTENT_BLOCKED_MALICIOUS', 'This destination is on the proxy malicious-website blocklist. The built-in list is small; operators can extend it with WEB_PROXY_BLOCKED_HOSTS.');
  }
  if (policy.blockAdult && isAdultHost(host)) {
    throw proxyError(403, 'CONTENT_BLOCKED_ADULT', 'This destination matches the proxy adult-content filter. The filter uses a small list and hostname heuristics, so it can make mistakes; set WEB_PROXY_BLOCK_ADULT=false on the server to change this policy.');
  }
}

// ---------- DNS cache with safe expiration (validated records only) ----------
const dnsCache = new Map();

async function resolveSafe(host) {
  const now = Date.now();
  const cached = dnsCache.get(host);
  if (cached && cached.expires > now) {
    if (cached.error) throw proxyError(502, 'DNS_FAILED', 'That domain could not be resolved.');
    return cached.records;
  }
  let records;
  try {
    records = dnsLookupOverride ? await dnsLookupOverride(host) : await lookup(host, { all: true, verbatim: true });
  } catch {
    if (dnsCache.size >= DNS_CACHE_MAX) dnsCache.delete(dnsCache.keys().next().value);
    dnsCache.set(host, { expires: now + DNS_NEGATIVE_TTL_MS, error: true });
    throw proxyError(502, 'DNS_FAILED', 'That domain could not be resolved.');
  }
  if (!records || !records.length) {
    if (dnsCache.size >= DNS_CACHE_MAX) dnsCache.delete(dnsCache.keys().next().value);
    dnsCache.set(host, { expires: now + DNS_NEGATIVE_TTL_MS, error: true });
    throw proxyError(502, 'DNS_FAILED', 'That domain could not be resolved.');
  }
  for (const record of records) {
    if (Number(record.family) === 4 && isPrivateIpv4(record.address)) {
      throw proxyError(403, 'PRIVATE_IP', 'That domain points to a private or reserved network address.');
    }
    if (Number(record.family) === 6 && isPrivateIpv6(record.address)) {
      throw proxyError(403, 'PRIVATE_IP', 'That domain points to a private or reserved network address.');
    }
  }
  const safeRecords = records.map((r) => ({ address: r.address, family: Number(r.family) }));
  if (dnsCache.size >= DNS_CACHE_MAX) dnsCache.delete(dnsCache.keys().next().value);
  dnsCache.set(host, { expires: now + DNS_TTL_MS, records: safeRecords });
  return safeRecords;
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
    throw proxyError(400, 'BAD_PORT', 'Only standard web ports (80 and 443) are allowed. Port ' + parsed.port + ' was rejected.');
  }
  const rawHost = parsed.hostname.toLowerCase().replace(/\.$/, '');
  // Node keeps IPv6 brackets in URL.hostname (for example "[::1]"). Strip them
  // before net.isIP and DNS lookup so loopback and private IPv6 targets are blocked.
  let host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  if (!host || host.includes('%')) {
    throw proxyError(400, 'INVALID_HOST', 'That web address is not valid.');
  }
  // International domain names: URL already converts Unicode to punycode; verify it is ASCII
  // and every label is valid so malformed or encoded hostnames are rejected clearly.
  if (/[^\x00-\x7f]/.test(host)) {
    let ascii = '';
    try { ascii = domainToASCII(host); } catch { ascii = ''; }
    if (!ascii) throw proxyError(400, 'INVALID_HOST', 'That international domain name is not valid.');
    host = ascii.toLowerCase();
  }
  const ipVersion = isIP(host);
  if (!ipVersion) {
    if (host.length > 253 || !host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
      throw proxyError(400, 'INVALID_HOST', 'That web address is not valid.');
    }
    if (NUMERIC_HOST_RE.test(host)) {
      throw proxyError(400, 'INVALID_HOST', 'Unusual numeric or encoded IP addresses are not allowed. Use the standard dotted address.');
    }
    if (host === 'localhost' || LOCAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)) || METADATA_HOSTS.includes(host)) {
      throw proxyError(403, 'LOCAL_HOST', 'Local, private-network and cloud-metadata addresses are blocked.');
    }
  }
  if (ipVersion === 4) {
    if (isPrivateIpv4(host)) throw proxyError(403, 'PRIVATE_IP', 'Private, loopback, link-local, metadata and reserved network addresses are blocked.');
  } else if (ipVersion === 6) {
    if (isPrivateIpv6(host)) throw proxyError(403, 'PRIVATE_IP', 'Private, loopback, link-local, metadata and reserved network addresses are blocked.');
  } else if (host === 'localhost') {
    throw proxyError(403, 'LOCAL_HOST', 'Local and private network addresses are blocked.');
  }

  const policy = contentPolicy();
  checkHostPolicy(host, policy);

  let addresses;
  if (ipVersion) {
    addresses = [{ address: host, family: ipVersion }];
  } else {
    addresses = await resolveSafe(host);
  }
  // Pin the canonical hostname (strip a trailing dot) so the transport connects to the pinned IP.
  if (parsed.hostname !== host && !host.startsWith('[')) {
    try { parsed.hostname = host; } catch {}
  }
  parsed.hash = '';
  return { url: parsed, host, addresses, ipVersion, policy };
}

// ---------- Transport: Node http/https with pinned DNS, keep-alive and cancellation ----------
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 32, maxFreeSockets: 8, timeout: 30000 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 32, maxFreeSockets: 8, timeout: 30000, keepAliveMsecs: 1000 });
let transportOverride = null;

// Test hook: replace the network transport with a mock function. Production always uses the
// pinned Node transport below.
export function __setTransportForTests(fn) {
  transportOverride = typeof fn === 'function' ? fn : null;
}
let dnsLookupOverride = null;
export function __setDnsLookupForTests(fn) {
  dnsLookupOverride = typeof fn === 'function' ? fn : null;
}
export function __resetProxyInternalState() {
  dnsCache.clear();
  responseCache.clear();
  cacheBytes = 0;
  inflight.clear();
}

function pinnedLookup(addresses) {
  return (hostname, options, callback) => {
    const opts = typeof options === 'object' && options !== null ? options : { family: options };
    const list = addresses && addresses.length ? addresses : [];
    if (!list.length) {
      callback(Object.assign(new Error('No validated address'), { code: 'ENOTFOUND' }));
      return;
    }
    if (opts.all) {
      callback(null, list.map((a) => ({ address: a.address, family: a.family })));
      return;
    }
    const family = Number(opts.family) || 0;
    const pick = list.find((a) => !family || a.family === family) || list[0];
    callback(null, pick.address, pick.family);
  };
}

function rawHeadersToHeaders(raw) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw || {})) {
    const key = String(name).toLowerCase();
    if (!value || HOP_BY_HOP.has(key) || key === 'set-cookie') continue;
    try {
      if (Array.isArray(value)) for (const item of value) headers.append(key, String(item));
      else headers.set(key, String(value));
    } catch {}
  }
  return headers;
}

function nodeTransport(spec) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(spec.url); } catch { reject(new Error('Bad upstream URL')); return; }
    const isHttps = u.protocol === 'https:';
    let host = u.hostname;
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
    const headers = { ...(spec.headers || {}) };
    if (spec.body != null && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
      headers['Content-Length'] = String(Buffer.byteLength(spec.body));
    }
    let settled = false;
    let req;
    const finish = (fn, value) => { if (settled) return; settled = true; if (spec.signal) spec.signal.removeEventListener('abort', onAbort); fn(value); };
    const onAbort = () => { try { req && req.destroy(); } catch {} };
    try {
      req = (isHttps ? https : http).request({
        protocol: u.protocol,
        hostname: host,
        port: u.port || (isHttps ? 443 : 80),
        path: u.pathname + u.search,
        method: spec.method,
        headers,
        agent: isHttps ? httpsAgent : httpAgent,
        servername: isHttps && !isIP(host) ? host : undefined,
        lookup: pinnedLookup(spec.addresses)
      }, (res) => {
        const status = Number(res.statusCode) || 502;
        const responseHeaders = rawHeadersToHeaders(res.headers);
        if (spec.method === 'HEAD' || status === 204 || status === 205 || status === 304 || status < 200) {
          res.resume();
          try { finish(resolve, new Response(null, { status: status >= 200 && status <= 599 ? status : 502, headers: responseHeaders })); } catch (e) { finish(reject, e); }
          return;
        }
        let body;
        try { body = Readable.toWeb(res); } catch { res.destroy(); finish(reject, new Error('Could not read upstream response')); return; }
        try {
          finish(resolve, new Response(body, { status: status >= 200 && status <= 599 ? status : 502, headers: responseHeaders }));
        } catch (e) {
          try { res.destroy(); } catch {}
          finish(reject, e);
        }
      });
    } catch (e) {
      finish(reject, e);
      return;
    }
    req.on('error', (err) => finish(reject, err));
    if (spec.signal) {
      if (spec.signal.aborted) { onAbort(); finish(reject, Object.assign(new Error('Aborted'), { name: 'AbortError' })); return; }
      spec.signal.addEventListener('abort', onAbort, { once: true });
    }
    if (spec.body != null) req.end(spec.body); else req.end();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchOnce(spec, externalSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, FETCH_TIMEOUT_MS);
  const onExternalAbort = () => { try { controller.abort(); } catch {} };
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    const fn = transportOverride || nodeTransport;
    return await fn({ ...spec, signal: controller.signal });
  } catch (error) {
    if (externalSignal && externalSignal.aborted) throw proxyError(499, 'CANCELLED', 'The request was cancelled.');
    if (timedOut || (error && error.name === 'AbortError')) throw proxyError(504, 'TIMEOUT', 'The website took too long to respond.');
    throw proxyError(502, 'NETWORK', 'The website could not be reached.');
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

async function fetchWithRedirects(startTarget, options) {
  let current = startTarget && startTarget.addresses ? startTarget : await validateTarget(startTarget && startTarget.href ? startTarget.href : String(startTarget));
  let method = options.method || 'GET';
  let body = options.body;
  const redirects = [];
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const retryable = method === 'GET' || method === 'HEAD';
    let response;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        response = await fetchOnce({
          url: current.url.href,
          method,
          body,
          headers: options.headers,
          addresses: current.addresses
        }, options.signal);
      } catch (error) {
        if (attempt < MAX_ATTEMPTS && retryable && error && error.code === 'NETWORK' && !(options.signal && options.signal.aborted)) {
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
      if (!location) return { response, finalUrl: current.url, redirects, address: current.addresses[0] };
      if (hop === MAX_REDIRECTS) throw proxyError(502, 'TOO_MANY_REDIRECTS', 'Too many redirects.');
      let nextUrl;
      try {
        nextUrl = new URL(location, current.url);
      } catch {
        throw proxyError(502, 'BAD_REDIRECT', 'The website returned an invalid redirect.');
      }
      try { await response.body?.cancel(); } catch {}
      // Validate the redirect target with the full security policy (including DNS pinning)
      // before fetching it. A redirect can never escape the policy.
      const nextTarget = await validateTarget(nextUrl.href);
      redirects.push({ from: current.url.href, to: nextTarget.url.href, status: response.status });
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
        method = 'GET'; body = undefined;
      }
      current = nextTarget;
      continue;
    }
    return { response, finalUrl: current.url, redirects, address: current.addresses[0] };
  }
  throw proxyError(502, 'TOO_MANY_REDIRECTS', 'Too many redirects.');
}

// ---------- Rewriting helpers ----------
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
    if (!shouldSkipUrl(pieces[0])) {
      const abs = absolutize(baseUrl, pieces[0]);
      if (abs) pieces[0] = makeProxyUrl(endpoint, abs);
    }
    return pieces.join(' ');
  }).join(', ');
}

function proxySpecifier(specifier, baseUrl, endpoint) {
  if (!specifier || shouldSkipUrl(specifier)) return specifier;
  const trimmed = specifier.trim();
  // Bare module specifiers ("react", "lodash/fp") are left untouched. Relative, absolute and
  // protocol-relative specifiers are resolved against the upstream module URL and proxied.
  if (!/^(?:\.{1,2}\/|\/|https?:)/i.test(trimmed)) return specifier;
  if (trimmed.startsWith(endpoint + '?')) return specifier;
  const abs = absolutize(baseUrl, trimmed);
  if (!abs) return specifier;
  return makeProxyUrl(endpoint, abs);
}

// Conservative JavaScript tokenizer. Only strings that directly follow `import`, `from` or
// `import(` are rewritten; comments, template literals, regex literals and all other code stay
// byte-for-byte. The scanner understands template `${...}` nesting and regex-vs-division context
// so large minified bundles cannot desynchronise it.
function rewriteJsImports(code, baseUrl, endpoint) {
  const n = code.length;
  const sig = [];
  const out = [];

  function skipString(start) {
    let j = start + 1;
    while (j < n) {
      const c = code[j];
      if (c === '\\') { j += 2; continue; }
      if (c === code[start]) return j + 1;
      if (c === '\n' || c === '\r') return j;
      j += 1;
    }
    return n;
  }
  function skipTemplate(start) {
    let j = start + 1;
    while (j < n) {
      const c = code[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '`') return j + 1;
      if (c === '$' && code[j + 1] === '{') { j = skipTemplateExpression(j + 2); continue; }
      j += 1;
    }
    return n;
  }
  function skipTemplateExpression(start) {
    let depth = 1;
    let j = start;
    while (j < n) {
      const c = code[j];
      const d = code[j + 1];
      if (c === "'" || c === '"') { j = skipString(j); continue; }
      if (c === '`') { j = skipTemplate(j); continue; }
      if (c === '/' && d === '/') { const nl = code.indexOf('\n', j + 2); j = nl === -1 ? n : nl; continue; }
      if (c === '/' && d === '*') { const close = code.indexOf('*/', j + 2); j = close === -1 ? n : close + 2; continue; }
      if (c === '{') depth += 1;
      else if (c === '}') { depth -= 1; if (depth === 0) return j + 1; }
      j += 1;
    }
    return n;
  }
  function skipRegex(start) {
    let j = start + 1;
    let inClass = false;
    while (j < n) {
      const c = code[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '\n' || c === '\r') break;
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) {
        j += 1;
        while (j < n && /[a-z]/i.test(code[j])) j += 1;
        return j;
      }
      j += 1;
    }
    return j;
  }
  function regexAllowed() {
    const prev = sig[sig.length - 1];
    if (!prev) return true;
    if (prev.type === 'word') return /^(return|typeof|case|in|of|delete|void|instanceof|new|do|else|yield|await)$/.test(prev.value);
    if (prev.type === 'punct') return !/^(\)|\]|\}|\+\+|--)$/.test(prev.value);
    return false;
  }
  function escapeForQuote(value, quote) {
    return value.replace(/\\/g, '\\\\').replace(new RegExp(quote, 'g'), '\\' + quote);
  }

  let i = 0;
  while (i < n) {
    const c = code[i];
    const next = code[i + 1];
    if (/\s/.test(c)) { out.push(c); i += 1; continue; }
    if (c === '/' && next === '/') {
      let end = code.indexOf('\n', i + 2);
      if (end === -1) end = n;
      out.push(code.slice(i, end));
      i = end;
      continue;
    }
    if (c === '/' && next === '*') {
      const close = code.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      out.push(code.slice(i, end));
      i = end;
      continue;
    }
    if (c === "'" || c === '"') {
      const end = skipString(i);
      const raw = code.slice(i, end);
      const closed = raw.length >= 2 && raw[raw.length - 1] === c;
      const inner = closed ? raw.slice(1, -1) : raw.slice(1);
      const prev = sig[sig.length - 1];
      const prev2 = sig[sig.length - 2];
      const prev3 = sig[sig.length - 3];
      const staticImport = Boolean(prev && prev.type === 'word' && (prev.value === 'from' || prev.value === 'import'));
      const dynamicImport = Boolean(prev && prev.type === 'punct' && prev.value === '(' && prev2 && prev2.type === 'word' && prev2.value === 'import' && !(prev3 && prev3.type === 'punct' && prev3.value === '.'));
      if (closed && (staticImport || dynamicImport)) {
        const rewritten = proxySpecifier(inner, baseUrl, endpoint);
        if (rewritten !== inner) out.push(c + escapeForQuote(rewritten, c) + c);
        else out.push(raw);
      } else {
        out.push(raw);
      }
      sig.push({ type: 'string' });
      i = end;
      continue;
    }
    if (c === '`') {
      const end = skipTemplate(i);
      out.push(code.slice(i, end));
      sig.push({ type: 'template' });
      i = end;
      continue;
    }
    if (c === '/' && regexAllowed()) {
      const end = skipRegex(i);
      out.push(code.slice(i, end));
      sig.push({ type: 'regex' });
      i = end;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(code[j])) j += 1;
      const word = code.slice(i, j);
      out.push(word);
      sig.push({ type: 'word', value: word });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(next || ''))) {
      let j = i + 1;
      while (j < n && /[\w.]/.test(code[j])) j += 1;
      out.push(code.slice(i, j));
      sig.push({ type: 'number' });
      i = j;
      continue;
    }
    // Multi-character operators that matter for the regex-vs-division decision.
    if ((c === '+' || c === '-') && next === c) {
      out.push(c + next);
      sig.push({ type: 'punct', value: c + next });
      i += 2;
      continue;
    }
    if (c === '=' && next === '>') {
      out.push('=>');
      sig.push({ type: 'punct', value: '=>' });
      i += 2;
      continue;
    }
    out.push(c);
    sig.push({ type: 'punct', value: c });
    i += 1;
  }
  return out.join('');
}

function sniffCharset(buffer, contentType, isHtml) {
  const fromHeader = /charset\s*=\s*["']?([^"';\s]+)/i.exec(contentType || '');
  if (fromHeader) return fromHeader[1];
  if (isHtml) {
    const head = buffer.subarray(0, 4096).toString('latin1');
    const meta = /<meta\b[^>]*charset\s*=\s*["']?\s*([a-z0-9_-]+)/i.exec(head) || /<meta\b[^>]*content\s*=\s*["'][^"']*charset\s*=\s*([a-z0-9_-]+)/i.exec(head);
    if (meta) return meta[1];
  }
  return 'utf-8';
}

function decodeBody(buffer, contentType, isHtml) {
  const charset = sniffCharset(buffer, contentType, isHtml);
  try {
    return new TextDecoder(charset, { fatal: false }).decode(buffer);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  }
}

function rewriteMetaRefresh(tag, content, baseHref, endpoint) {
  const match = /^(\s*\d+(?:\.\d+)?\s*;\s*url\s*=\s*)(['"]?)(.*?)\2\s*$/i.exec(content);
  if (!match) return tag;
  const rawTarget = match[3].trim();
  if (shouldSkipUrl(rawTarget)) return tag;
  const abs = absolutize(baseHref, rawTarget);
  if (!abs) return tag;
  // The proxied URL contains no quotes or spaces, so it is safe without inner quotes inside the
  // content attribute and cannot break out of the attribute.
  const newContent = `${match[1].replace(/\s+$/, '')}${makeProxyUrl(endpoint, abs)}`;
  return tag.replace(content, newContent);
}

const URL_ATTRS = 'href|src|action|poster|formaction|data-src|data-href|data-original|data-lazy-src|data-bg|data|cite|xlink:href|background';
const URL_ATTR_RE = new RegExp(`(\\b(?:${URL_ATTRS})\\s*=\\s*)(["'])(.*?)\\2`, 'gi');
const URL_ATTR_UNQUOTED_RE = new RegExp(`(\\b(?:${URL_ATTRS})\\s*=\\s*)([^\\s"'=<>\`]+)`, 'gi');

function rewriteUrlValue(value, baseHref, endpoint) {
  if (shouldSkipUrl(value)) return value;
  const abs = absolutize(baseHref, value.trim());
  if (!abs) return value;
  return makeProxyUrl(endpoint, abs);
}

function rewriteTag(tag, state, endpoint, finalUrl) {
  let out = tag;
  const tagNameMatch = /^<\s*([a-zA-Z0-9:-]+)/.exec(tag);
  const tagName = tagNameMatch ? tagNameMatch[1].toLowerCase() : '';

  // Remove subresource integrity (proxied content is modified) and upstream CSP meta tags
  // (the proxy sets its own sandbox CSP; keeping an origin-locked upstream CSP would break
  // every rewritten resource). Meta refresh is rewritten instead of removed.
  out = out.replace(/\sintegrity\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
  if (tagName === 'meta') {
    if (/\bhttp-equiv\s*=\s*["']?\s*content-security-policy/i.test(out)) return '';
    if (/\bhttp-equiv\s*=\s*["']?\s*refresh/i.test(out)) {
      const contentMatch = /\bcontent\s*=\s*(["'])(.*?)\1/i.exec(out);
      if (contentMatch) out = rewriteMetaRefresh(out, decodeEntities(contentMatch[2]), state.baseHref, endpoint);
      return out;
    }
  }

  if (tagName === 'base') {
    const hrefMatch = /\bhref\s*=\s*(["'])(.*?)\1/i.exec(out);
    if (hrefMatch) {
      const abs = absolutize(finalUrl.href, decodeEntities(hrefMatch[2]));
      if (abs) {
        state.baseHref = abs;
        out = out.replace(hrefMatch[0], `href="${escapeAttr(abs)}"`);
      }
    }
    return out;
  }

  // srcset / imagesrcset parsing needs comma-aware rewriting. Attribute values may contain HTML
  // entities (for example &quot; in inline CSS or &amp; in query strings), so decode first and
  // re-escape when putting the value back into HTML.
  out = out.replace(/(\b(?:srcset|imagesrcset)\s*=\s*)(["'])(.*?)\2/gi, (match, prefix, quote, value) => {
    return `${prefix}${quote}${escapeAttr(rewriteSrcset(decodeEntities(value), state.baseHref, endpoint))}${quote}`;
  });
  out = out.replace(/(\bstyle\s*=\s*)(["'])(.*?)\2/gi, (match, prefix, quote, value) => {
    const decodedStyle = decodeEntities(value);
    if (!/url\(|@import/i.test(decodedStyle)) return match;
    return `${prefix}${quote}${escapeAttr(rewriteCss(decodedStyle, state.baseHref, endpoint))}${quote}`;
  });

  if (tagName === 'form') {
    const actionMatch = /\baction\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(out);
    let target = state.baseHref;
    if (actionMatch) {
      const rawAction = decodeEntities(actionMatch[1] ?? actionMatch[2] ?? actionMatch[3] ?? '');
      try {
        if (rawAction.startsWith(endpoint)) {
          const proxied = new URL(rawAction).searchParams.get('url');
          if (proxied) target = proxied;
        } else {
          const direct = new URL(rawAction, state.baseHref);
          if (direct.protocol === 'http:' || direct.protocol === 'https:') target = direct.href;
        }
      } catch {}
    }
    const methodMatch = /\bmethod\s*=\s*["']?([a-z]+)/i.exec(out);
    const method = methodMatch ? methodMatch[1].toLowerCase() : 'get';
    // Rewrite the remaining attributes (excluding action, handled below).
    out = out.replace(URL_ATTR_RE, (match, prefix, quote, value) => {
      if (/^\s*action\s*=/i.test(prefix)) return match;
      return `${prefix}${quote}${escapeAttr(rewriteUrlValue(value, state.baseHref, endpoint))}${quote}`;
    });
    out = out.replace(URL_ATTR_UNQUOTED_RE, (match, prefix, value) => {
      if (/^\s*action\s*=/i.test(prefix)) return match;
      const rewritten = escapeAttr(rewriteUrlValue(value, state.baseHref, endpoint));
      return `${prefix}${/["']/.test(rewritten) ? `"${rewritten}"` : rewritten}`;
    });
    if (method === 'post') {
      const actionAttr = `action="${escapeAttr(makeProxyUrl(endpoint, target))}"`;
      if (/\baction\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i.test(out)) out = out.replace(/\baction\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, actionAttr);
      else out = out.replace(/^<form\b/i, `<form ${actionAttr}`);
      return out;
    }
    // GET forms replace the action query string, so carry the target + marker as hidden fields.
    const actionAttr = `action="${escapeAttr(endpoint)}"`;
    if (/\baction\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i.test(out)) out = out.replace(/\baction\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, actionAttr);
    else out = out.replace(/^<form\b/i, `<form ${actionAttr}`);
    return out.replace(/>$/, `><input type="hidden" name="url" value="${escapeAttr(target)}"><input type="hidden" name="__proxy_form" value="1">`);
  }

  out = out.replace(URL_ATTR_RE, (match, prefix, quote, value) => {
    return `${prefix}${quote}${escapeAttr(rewriteUrlValue(decodeEntities(value), state.baseHref, endpoint))}${quote}`;
  });
  out = out.replace(URL_ATTR_UNQUOTED_RE, (match, prefix, value) => {
    const decoded = decodeEntities(value);
    const rewritten = escapeAttr(rewriteUrlValue(decoded, state.baseHref, endpoint));
    return `${prefix}${rewritten === value ? value : `"${rewritten}"`}`;
  });
  return out;
}

function findTagEnd(html, start) {
  // Returns the index just after the closing '>' for a tag starting at `start` ('<'), or -1.
  let quote = '';
  for (let i = start + 1; i < html.length; i++) {
    const c = html[i];
    if (quote) {
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '>') return i + 1;
  }
  return -1;
}

function rewriteHtml(html, finalUrl, endpoint) {
  const state = { baseHref: finalUrl.href };
  const baseTag = `<base href="${escapeAttr(finalUrl.href)}">`;
  const metaTag = `<meta name="cm-proxy-final-url" content="${escapeAttr(finalUrl.href)}">`;
  const shimTag = `<script src="${escapeAttr(endpoint)}?__proxy_shim=1" data-cm-proxy-shim="1"></script>`;
  const injection = metaTag + baseTag + shimTag;
  let injected = false;
  const out = [];
  let i = 0;
  const n = html.length;
  const inject = () => { if (!injected) { injected = true; out.push(injection); } };

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) { out.push(html.slice(i)); break; }
    if (lt > i) {
      const text = html.slice(i, lt);
      // If a document has no <head>, make sure the base tag exists before visible content.
      if (!injected && text.trim() && !/^<!doctype/i.test(text.trim()) && !/^<html/i.test(text.trim())) inject();
      out.push(text);
    }
    // Comments, doctype declarations and processing instructions.
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      const stop = end === -1 ? n : end + 3;
      out.push(html.slice(lt, stop));
      i = stop;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = findTagEnd(html, lt);
      const stop = end === -1 ? n : end;
      out.push(html.slice(lt, stop));
      i = stop;
      continue;
    }
    if (html.startsWith('</', lt)) {
      const end = findTagEnd(html, lt);
      const stop = end === -1 ? n : end;
      out.push(html.slice(lt, stop));
      i = stop;
      continue;
    }
    // Raw-text elements: never rewrite their content (this protects inline JavaScript and JSON).
    const rawMatch = /^<(script|style|textarea|title)\b/i.exec(html.slice(lt, lt + 20));
    if (rawMatch) {
      const name = rawMatch[1].toLowerCase();
      const openEnd = findTagEnd(html, lt);
      if (openEnd === -1) { out.push(html.slice(lt)); break; }
      const openTag = rewriteTag(html.slice(lt, openEnd), state, endpoint, finalUrl);
      const closeRe = new RegExp(`</${name}\\s*>`, 'i');
      const rest = html.slice(openEnd);
      const closeMatch = closeRe.exec(rest);
      if (name === 'script' || name === 'textarea' || name === 'title') {
        out.push(openTag);
        if (closeMatch) {
          out.push(rest.slice(0, closeMatch.index), rest.slice(closeMatch.index, closeMatch.index + closeMatch[0].length));
          i = openEnd + closeMatch.index + closeMatch[0].length;
        } else {
          out.push(rest);
          i = n;
        }
      } else {
        // <style>: rewrite CSS references inside the element only.
        out.push(openTag);
        if (closeMatch) {
          out.push(rewriteCss(rest.slice(0, closeMatch.index), state.baseHref, endpoint));
          out.push(rest.slice(closeMatch.index, closeMatch.index + closeMatch[0].length));
          i = openEnd + closeMatch.index + closeMatch[0].length;
        } else {
          out.push(rewriteCss(rest, state.baseHref, endpoint));
          i = n;
        }
      }
      continue;
    }
    const tagEnd = findTagEnd(html, lt);
    if (tagEnd === -1) { out.push(html.slice(lt)); break; }
    let tag = rewriteTag(html.slice(lt, tagEnd), state, endpoint, finalUrl);
    const lowerTag = /^<\s*([a-z0-9:-]+)/i.exec(tag);
    const tagName = lowerTag ? lowerTag[1].toLowerCase() : '';
    if (!injected && tagName === 'head') tag = tag + injection, injected = true;
    else if (!injected && tagName && tagName !== 'html') tag = injection + tag, injected = true;
    out.push(tag);
    i = tagEnd;
  }
  if (!injected) out.push(injection);
  return out.join('');
}

// Runtime compatibility shim served at ?__proxy_shim=1 and injected into rewritten HTML before
// page scripts run. It runs inside the sandboxed iframe (opaque origin), so it provides in-memory
// storage/cookie fallbacks, routes dynamic requests through the proxy, and handles history/forms.
const PROXY_SHIM_SOURCE = `(function(){
'use strict';
try {
  if (window.__cmProxyShim) return;
  window.__cmProxyShim = true;
  var endpoint = location.origin + location.pathname;
  var initialBase = document.baseURI || location.href;
  var realParent = null;
  try { realParent = window.parent; } catch(e){}
  var finalUrlMeta = null;
  try { var metaEl = document.querySelector('meta[name="cm-proxy-final-url"]'); if (metaEl) finalUrlMeta = metaEl.getAttribute('content'); } catch(e){}
  // Sandboxed pages have an opaque origin, so reading window.parent.history throws. Treat
  // the page as its own parent for script compatibility; this grants no access to the real
  // parent page (the proxy host page remains cross-origin and protected).
  try { Object.defineProperty(window, 'parent', { configurable: true, get: function(){ return window; } }); } catch(e){}
  function base(){ return document.baseURI || initialBase; }
  function abs(v){ try { return new URL(String(v), base()).href; } catch(e){ return null; } }
  function notify(message){
    try {
      if (!realParent || realParent === window) return;
      realParent.postMessage(message, '*');
    } catch(e){}
  }
  function pageUrl(){
    if (finalUrlMeta) return finalUrlMeta;
    try { return unproxify(location.href) || base(); } catch(e){ return base(); }
  }
  function notifyUrl(){
    var u = pageUrl();
    if (u && /^https?:/i.test(u)) notify({ source: 'cm-proxy', type: 'cm-proxy-url', url: u });
  }
  function isProxied(u){ return u === endpoint || u.indexOf(endpoint + '?') === 0 || u.indexOf(endpoint + '&') === 0; }
  function unproxify(v){
    try {
      var s = String(v);
      if (isProxied(s)) { var parsed = new URL(s, location.href); var original = parsed.searchParams.get('url'); if (original) return original; }
    } catch(e){}
    return v;
  }
  function proxify(v){
    if (v == null) return v;
    var s = String(v);
    if (!s || /^(#|data:|blob:|javascript:|mailto:|tel:|about:|vbscript:)/i.test(s)) return v;
    var a = abs(s);
    if (!a || !/^https?:/i.test(a)) return v;
    if (isProxied(a)) return v;
    return endpoint + '?url=' + encodeURIComponent(a);
  }
  function makeStore(){
    var m = Object.create(null);
    return {
      getItem: function(k){ k = String(k); return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
      setItem: function(k, v){ m[String(k)] = String(v); },
      removeItem: function(k){ delete m[String(k)]; },
      clear: function(){ m = Object.create(null); },
      key: function(i){ var keys = Object.keys(m); return i >= 0 && i < keys.length ? keys[i] : null; },
      get length(){ return Object.keys(m).length; }
    };
  }
  function installStore(name){
    try { var existing = window[name]; if (existing && typeof existing.getItem === 'function') return; } catch(e){}
    var store = makeStore();
    try { Object.defineProperty(window, name, { configurable: true, enumerable: true, get: function(){ return store; } }); } catch(e){}
  }
  try { installStore('localStorage'); installStore('sessionStorage'); } catch(e){}
  try {
    var swMock = {
      controller: null,
      ready: new Promise(function(){}),
      register: function(){ return Promise.reject(new Error('Service workers are not available through the proxy')); },
      getRegistration: function(){ return Promise.resolve(undefined); },
      getRegistrations: function(){ return Promise.resolve([]); },
      addEventListener: function(){},
      removeEventListener: function(){}
    };
    var hasServiceWorker = false;
    try { hasServiceWorker = !!navigator.serviceWorker; } catch(e){}
    if (!hasServiceWorker) { try { Object.defineProperty(navigator, 'serviceWorker', { configurable: true, get: function(){ return swMock; } }); } catch(e){} }
  } catch(e){}
  try {
    var cacheStore = Object.create(null);
    function makeCache(){
      return {
        match: function(req){ var k = typeof req === 'string' ? req : (req && req.url) || ''; return Promise.resolve(cacheStore[k] ? cacheStore[k].clone() : undefined); },
        matchAll: function(){ return Promise.resolve([]); },
        add: function(req){ return fetch(req).then(function(res){ cacheStore[typeof req === 'string' ? req : req.url] = res.clone(); return undefined; }); },
        addAll: function(reqs){ return Promise.all((reqs || []).map(function(r){ return this.add(r); }, this)).then(function(){ return undefined; }); },
        put: function(req, res){ cacheStore[typeof req === 'string' ? req : req.url] = res; return Promise.resolve(); },
        delete: function(req){ delete cacheStore[typeof req === 'string' ? req : req.url]; return Promise.resolve(true); },
        keys: function(){ return Promise.resolve([]); }
      };
    }
    var cachesMock = {
      open: function(){ return Promise.resolve(makeCache()); },
      has: function(){ return Promise.resolve(false); },
      delete: function(){ return Promise.resolve(true); },
      keys: function(){ return Promise.resolve([]); },
      match: function(){ return Promise.resolve(undefined); }
    };
    var hasCaches = false;
    try { hasCaches = !!window.caches; } catch(e){}
    if (!hasCaches) { try { Object.defineProperty(window, 'caches', { configurable: true, get: function(){ return cachesMock; } }); } catch(e){} }
  } catch(e){}
  try {
    var storageMock = {
      estimate: function(){ return Promise.resolve({ quota: 0, usage: 0 }); },
      persist: function(){ return Promise.resolve(false); },
      persisted: function(){ return Promise.resolve(false); }
    };
    var hasStorage = false;
    try { hasStorage = !!navigator.storage; } catch(e){}
    if (!hasStorage) { try { Object.defineProperty(navigator, 'storage', { configurable: true, get: function(){ return storageMock; } }); } catch(e){} }
    else { try { navigator.storage.estimate = storageMock.estimate; } catch(e){} }
  } catch(e){}
  try {
    var cookies = Object.create(null);
    var proxyCookie = {
      get: function(){ return Object.keys(cookies).map(function(k){ return k + '=' + cookies[k]; }).join('; '); },
      set: function(v){ try { var first = String(v).split(';')[0]; var idx = first.indexOf('='); if (idx > 0) cookies[first.slice(0, idx).trim()] = first.slice(idx + 1).trim(); } catch(e){} },
      configurable: true
    };
    try { void document.cookie; } catch(e){ try { Object.defineProperty(document, 'cookie', proxyCookie); } catch(e2){} }
  } catch(e){}

  // Dynamic network requests: fetch, XMLHttpRequest, sendBeacon.
  if (window.fetch) {
    var nativeFetch = window.fetch;
    window.fetch = function(input, init){
      try {
        if (typeof input === 'string' || (typeof URL !== 'undefined' && input instanceof URL)) input = proxify(input);
        else if (input && typeof input.url === 'string' && typeof Request !== 'undefined') {
          var mapped = proxify(input.url);
          if (mapped !== input.url) input = new Request(mapped, input);
        }
      } catch(e){}
      return nativeFetch.call(this, input, init);
    };
  }
  if (window.XMLHttpRequest && XMLHttpRequest.prototype && XMLHttpRequest.prototype.open) {
    var nativeOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url){
      var args = Array.prototype.slice.call(arguments);
      if (typeof url === 'string') args[1] = proxify(url);
      return nativeOpen.apply(this, args);
    };
  }
  if (navigator.sendBeacon) {
    var nativeBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function(url, data){ try { url = proxify(url); } catch(e){} return nativeBeacon(url, data); };
  }
  if (window.open) {
    var nativeWindowOpen = window.open;
    window.open = function(url){ try { if (typeof url === 'string') url = proxify(url); } catch(e){} return nativeWindowOpen.apply(window, arguments.length ? [url].concat(Array.prototype.slice.call(arguments, 1)) : arguments); };
  }

  // Dynamic DOM URLs (img.src = '/x.png' etc.) resolve against the upstream base, which would
  // bypass the proxy; route property/attribute assignments through it instead.
  function hookProp(ctorName, prop){
    try {
      var C = window[ctorName];
      if (!C || !C.prototype) return;
      var d = Object.getOwnPropertyDescriptor(C.prototype, prop);
      if (!d || !d.set) return;
      Object.defineProperty(C.prototype, prop, {
        configurable: true,
        enumerable: d.enumerable,
        get: function(){ return unproxify(d.get.call(this)); },
        set: function(v){ var mapped = v; try { mapped = proxify(v); } catch(e){} return d.set.call(this, mapped); }
      });
    } catch(e){}
  }
  hookProp('HTMLImageElement', 'src');
  hookProp('HTMLScriptElement', 'src');
  hookProp('HTMLLinkElement', 'href');
  hookProp('HTMLIFrameElement', 'src');
  hookProp('HTMLSourceElement', 'src');
  hookProp('HTMLMediaElement', 'src');
  hookProp('HTMLTrackElement', 'src');
  hookProp('HTMLVideoElement', 'poster');
  try {
    var nativeSetAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function(name, value){
      var key = String(name).toLowerCase();
      if (key === 'src' || key === 'href' || key === 'poster' || key === 'data-src' || key === 'data-href') {
        try { value = proxify(value); } catch(e){}
      }
      return nativeSetAttribute.call(this, name, value);
    };
  } catch(e){}
  try {
    var nativeInsertBefore = Node.prototype.insertBefore;
    // Keep native DOM methods untouched; scripts still create elements with proxied attributes above.
    void nativeInsertBefore;
  } catch(e){}

  // History: in a sandboxed iframe pushState with an upstream URL throws. Reload the target
  // through the proxy instead so SPA route changes still show content.
  function hookHistory(name){
    try {
      var orig = history[name];
      if (!orig) return;
      history[name] = function(state, title, url){
        try {
          if (url != null && url !== '') {
            var a = abs(url);
            if (a && /^https?:/i.test(a) && !isProxied(a)) {
              if (name === 'pushState') { location.assign(endpoint + '?url=' + encodeURIComponent(a)); return; }
              return orig.call(history, state, title);
            }
          }
          return orig.apply(history, arguments);
        } catch(e){
          if (name === 'pushState') { try { var fallback = proxify(url || base()); if (fallback && fallback !== url) location.assign(fallback); } catch(e2){} }
        }
      };
    } catch(e){}
  }
  hookHistory('pushState');
  hookHistory('replaceState');
  try { if (typeof DocumentFragment === 'undefined') {} } catch(e){}

  // Tell the parent proxy UI about navigations so its address bar and history stay in sync.
  document.addEventListener('click', function(e){
    try {
      var el = e.target;
      while (el && el.nodeType === 1 && el.tagName !== 'A') el = el.parentNode;
      if (!el || el.nodeType !== 1 || el.tagName !== 'A') return;
      var raw = el.getAttribute('href');
      if (!raw || /^(#|javascript:|mailto:|tel:|data:|blob:)/i.test(raw)) return;
      var a = abs(raw);
      if (a && /^https?:/i.test(a)) {
        notify({ source: 'cm-proxy', type: 'cm-proxy-nav-start' });
      }
    } catch(err){}
  }, true);
  try { if (typeof DOMContentLoaded !== 'undefined') {} } catch(e){}
  try {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', notifyUrl);
    else notifyUrl();
    window.addEventListener('load', notifyUrl);
  } catch(e){}

  // Forms created dynamically or submitted by script.
  function prepareForm(form){
    try {
      if (!form || String(form.tagName).toUpperCase() !== 'FORM' || form.__cmProxyHandled) return;
      var method = String(form.getAttribute('method') || 'get').toLowerCase();
      var rawAction = form.getAttribute('action') || base();
      if (isProxied(rawAction)) return;
      var a = abs(rawAction);
      if (!a || !/^https?:/i.test(a)) return;
      form.__cmProxyHandled = true;
      if (method === 'post') {
        form.setAttribute('action', endpoint + '?url=' + encodeURIComponent(a));
      } else {
        form.setAttribute('action', endpoint);
        if (!form.querySelector('input[name="url"]')) {
          var h1 = document.createElement('input'); h1.type = 'hidden'; h1.name = 'url'; h1.value = a;
          var h2 = document.createElement('input'); h2.type = 'hidden'; h2.name = '__proxy_form'; h2.value = '1';
          form.appendChild(h1); form.appendChild(h2);
        }
      }
    } catch(e){}
  }
  document.addEventListener('submit', function(e){ try { notify({ source: 'cm-proxy', type: 'cm-proxy-nav-start' }); prepareForm(e.target); } catch(err){} }, true);
  try {
    var nativeFormSubmit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function(){
      try {
        prepareForm(this);
        if (!this.__cmProxyHandled) {
          var a = abs(this.getAttribute('action') || base());
          if (a && /^https?:/i.test(a)) {
            var method = String(this.getAttribute('method') || 'get').toLowerCase();
            if (method !== 'post') {
              var u = new URL(a);
              var fd = new FormData(this);
              fd.forEach(function(v, k){ if (typeof v === 'string') u.searchParams.append(k, v); });
              location.assign(proxify(u.href));
              return;
            }
          }
        }
      } catch(e){}
      return nativeFormSubmit.apply(this, arguments);
    };
  } catch(e){}
} catch(e) {}
})();`;

function shimResponse(origin = '') {
  return new Response(PROXY_SHIM_SOURCE, {
    status: 200,
    headers: corsHeaders({
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'X-Code-Maths-Proxy': '1',
      'X-Proxy-Cache': 'BYPASS'
    }, origin)
  });
}

function safeHeaderValue(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

// ---------- Caching, dedupe and streaming helpers ----------
const responseCache = new Map();
let cacheBytes = 0;
const inflight = new Map();

function cacheGet(key) {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (entry.expires <= Date.now()) {
    responseCache.delete(key);
    cacheBytes -= entry.body ? entry.body.byteLength : 0;
    return null;
  }
  // Refresh recency for simple LRU eviction.
  responseCache.delete(key);
  responseCache.set(key, entry);
  return entry;
}

function cacheSet(key, entry) {
  if (!entry || !entry.body) return;
  if (entry.body.byteLength > RESPONSE_CACHE_MAX_OBJECT) return;
  if (entry.expires <= Date.now()) return;
  const existing = responseCache.get(key);
  if (existing && existing.body) cacheBytes -= existing.body.byteLength;
  if (existing) responseCache.delete(key);
  while (responseCache.size >= RESPONSE_CACHE_MAX_ENTRIES || cacheBytes + entry.body.byteLength > RESPONSE_CACHE_MAX_BYTES) {
    const first = responseCache.keys().next();
    if (first.done) break;
    const old = responseCache.get(first.value);
    if (old && old.body) cacheBytes -= old.body.byteLength;
    responseCache.delete(first.value);
  }
  responseCache.set(key, entry);
  cacheBytes += entry.body.byteLength;
}

function computeCacheTtl(headers, mime, isTextAsset) {
  const cc = safeHeaderValue(headers.get('cache-control') || '').toLowerCase();
  if (cc && (/no-store/.test(cc) || /private/.test(cc) || /no-cache/.test(cc) || /max-age\s*=\s*0\b/.test(cc))) return 0;
  const smax = /s-maxage\s*=\s*(\d+)/.exec(cc);
  const max = /(?:^|[,\s])max-age\s*=\s*(\d+)/.exec(cc);
  const seconds = Number(smax ? smax[1] : max ? max[1] : NaN);
  if (Number.isFinite(seconds)) return Math.min(Math.max(0, seconds), RESPONSE_CACHE_MAX_TTL_MS / 1000) * 1000;
  if (isTextAsset && !/text\/html|application\/json/.test(mime)) return 30000;
  return 0;
}

function decompressBody(buffer, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  if (!enc || enc === 'identity') return buffer;
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buffer);
    if (enc === 'deflate') return zlib.inflateSync(buffer);
    if (enc === 'br') return zlib.brotliDecompressSync(buffer);
  } catch {}
  throw proxyError(502, 'BAD_ENCODING', 'The website sent a compressed response the proxy could not read.');
}

function acceptsGzip(request) {
  const ae = String(request.headers.get('accept-encoding') || '').toLowerCase();
  return /(^|[,\s])gzip(\s*;|\s*,|\s*$)/.test(ae) || /\*/.test(ae);
}

function maybeCompress(buffer, request) {
  if (buffer.byteLength < 1024 || !acceptsGzip(request)) return { body: buffer, encoding: null };
  try {
    return { body: zlib.gzipSync(buffer), encoding: 'gzip' };
  } catch {
    return { body: buffer, encoding: null };
  }
}

function headersToPlain(headers) {
  const obj = {};
  headers.forEach((value, key) => { obj[key] = value; });
  return obj;
}

function plainToHeaders(obj) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(obj || {})) {
    if (value == null) continue;
    try { headers.set(key, String(value)); } catch {}
  }
  return headers;
}

function combineStream(prefixChunks, reader) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of prefixChunks) controller.enqueue(chunk);
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      try { return reader.cancel(reason); } catch {}
    }
  });
}

async function readUpTo(response, limit) {
  if (!response.body) return { buffer: Buffer.alloc(0), overflow: false };
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const buf = Buffer.from(value.buffer ? value : value);
    chunks.push(buf);
    total += buf.byteLength;
    if (total > limit) {
      return { overflow: true, chunks, reader };
    }
  }
  return { buffer: Buffer.concat(chunks, total), overflow: false };
}

function limitedStream(body, maxBytes, label) {
  let seen = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > maxBytes) {
        controller.error(proxyError(502, 'TOO_LARGE', `${label} is larger than the proxy size limit.`));
        return;
      }
      controller.enqueue(chunk);
    }
  }));
}

function classifyMime(mime) {
  return {
    isHtml: mime === 'text/html' || mime === 'application/xhtml+xml',
    isCss: mime === 'text/css',
    isJs: mime === 'application/javascript' || mime === 'text/javascript' || mime === 'application/x-javascript' || mime === 'application/ecmascript' || mime === 'text/ecmascript',
    isJson: mime === 'application/json' || mime.endsWith('+json'),
    isMedia: mime.startsWith('video/') || mime.startsWith('audio/'),
    isImage: mime.startsWith('image/'),
    isFont: mime.startsWith('font/') || mime.includes('font'),
    isWasm: mime === 'application/wasm'
  };
}

function isDangerousDownload(mime, pathname) {
  if (DANGEROUS_MIME.has(mime)) return true;
  if (DANGEROUS_EXT.test(pathname || '')) return true;
  return false;
}

// Fetch upstream and return either a buffered result (rewritable/cacheable text and JSON) or a
// streaming pass-through response (media, images, fonts, wasm, other binaries, HEAD, ranges).
async function acquireUpstream(key, tryFetch, options, allowJoin = true) {
  if (options.method === 'GET' && !options.range) {
    const cached = cacheGet(key);
    if (cached) {
      return {
        buffered: true,
        status: cached.status,
        headers: plainToHeaders(cached.headers),
        body: cached.body,
        finalUrl: new URL(cached.finalUrl),
        redirects: cached.redirects,
        address: cached.address,
        cache: 'HIT'
      };
    }
  }
  if (allowJoin && options.method !== 'POST' && inflight.has(key)) {
    let shared;
    try { shared = await inflight.get(key); } catch (error) { throw error; }
    if (shared && shared.buffered) return { ...shared, headers: plainToHeaders(headersToPlain(shared.headers)), cache: 'DEDUPED' };
    if (options.signal && options.signal.aborted) throw proxyError(499, 'CANCELLED', 'The request was cancelled.');
    return acquireUpstream(key, tryFetch, options, false);
  }
  const task = (async () => {
    const { response, finalUrl, redirects, address } = await tryFetch();
    const status = response.status;
    const mime = (response.headers.get('content-type') || 'application/octet-stream').split(';')[0].toLowerCase().trim() || 'application/octet-stream';
    const types = classifyMime(mime);
    const noBody = status === 204 || status === 205 || status === 304 || options.method === 'HEAD';
    if (noBody) {
      try { await response.body?.cancel(); } catch {}
      return {
        buffered: true,
        noBody: true,
        status,
        headers: new Headers(response.headers),
        body: null,
        finalUrl,
        redirects,
        address,
        cache: 'BYPASS'
      };
    }
    // Text-like responses are buffered (bounded) so they can be rewritten and cached.
    if (types.isHtml || types.isCss || types.isJs || types.isJson) {
      const limit = types.isJson ? MAX_JSON_BYTES : (types.isHtml ? MAX_HTML_BYTES : MAX_TEXT_BYTES);
      const length = Number(response.headers.get('content-length'));
      if (Number.isFinite(length) && length > limit) {
        try { await response.body?.cancel(); } catch {}
        throw proxyError(502, 'TOO_LARGE', 'The response is larger than the proxy size limit for this content type.');
      }
      const read = await readUpTo(response, limit);
      if (read.overflow) {
        try { await read.reader.cancel(); } catch {}
        throw proxyError(502, 'TOO_LARGE', 'The response is larger than the proxy size limit for this content type.');
      }
      const headers = new Headers(response.headers);
      const encoding = headers.get('content-encoding');
      let body = read.buffer;
      if (encoding) {
        body = decompressBody(body, encoding);
        headers.delete('content-encoding');
      }
      headers.delete('content-length');
      try { headers.delete('transfer-encoding'); } catch {}
      const entry = {
        buffered: true,
        status,
        headers,
        body,
        mime,
        finalUrl,
        redirects,
        address,
        cache: 'MISS'
      };
      if (options.method === 'GET' && status === 200) {
        const ttl = computeCacheTtl(headers, mime, true);
        if (ttl > 0 && body.byteLength <= RESPONSE_CACHE_MAX_OBJECT) {
          const plain = headersToPlain(headers);
          cacheSet(key, {
            status,
            headers: plain,
            body,
            finalUrl: finalUrl.href,
            redirects,
            address,
            expires: Date.now() + ttl
          });
        }
      }
      return entry;
    }
    // Everything else streams through without buffering.
    return {
      buffered: false,
      stream: true,
      response,
      status,
      headers: new Headers(response.headers),
      mime,
      finalUrl,
      redirects,
      address,
      cache: 'BYPASS'
    };
  })();
  if (options.method !== 'POST' && allowJoin) inflight.set(key, task);
  try {
    return await task;
  } finally {
    if (allowJoin && inflight.get(key) === task) inflight.delete(key);
  }
}

async function handleProxyFetch(request, targetUrl, context) {
  const startedAt = Date.now();
  const reqUrl = new URL(request.url);
  const endpoint = `${reqUrl.origin}${reqUrl.pathname}`;
  const origin = requestOrigin(request);
  const method = request.method.toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return json(405, { ok: false, error: 'Method not allowed by the proxy.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS' }, origin);
  }
  const forwardMethod = method;
  const wantsJson = (request.headers.get('accept') || '').includes('application/json') || reqUrl.searchParams.get('format') === 'json' || reqUrl.searchParams.get('format') === 'json';
  const policy = contentPolicy();

  let body;
  if (!['GET', 'HEAD'].includes(forwardMethod)) {
    const raw = await request.arrayBuffer();
    if (raw.byteLength > MAX_POST_BYTES) return errorPage(413, 'Request too large', 'Form and POST bodies are limited to 1 MB through the proxy.', targetUrl, 'REQUEST_TOO_LARGE', origin);
    body = Buffer.from(raw);
  }

  const range = forwardMethod === 'GET' ? safeHeaderValue(request.headers.get('range') || '') : '';
  const headers = {
    'User-Agent': process.env.WEB_PROXY_USER_AGENT || DEFAULT_UA,
    'Accept': forwardMethod === 'POST' || forwardMethod === 'PUT' || forwardMethod === 'PATCH'
      ? (request.headers.get('accept') || '*/*')
      : (request.headers.get('accept') || 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8'),
    'Accept-Language': safeHeaderValue(request.headers.get('accept-language') || 'en-US,en;q=0.9').slice(0, 200),
    // Ask the origin for compressed data where possible. Rewritten text is decoded and
    // re-compressed for the client; pass-through types keep their original encoding.
    'Accept-Encoding': 'gzip, deflate, br'
  };
  if (!['GET', 'HEAD'].includes(forwardMethod)) {
    const ct = request.headers.get('content-type');
    if (ct) headers['Content-Type'] = safeHeaderValue(ct);
  }
  if (range) headers['Range'] = range;
  const clientSignal = request.signal || (context && context.signal) || undefined;

  const tryFetch = () => fetchWithRedirects(new URL(targetUrl), { method: forwardMethod, body, headers, signal: clientSignal });
  const keyBase = `${forwardMethod} ${new URL(targetUrl).href}`;
  const rangeMode = Boolean(range);

  let result;
  if (rangeMode) {
    // Range requests are passed through directly to keep 206 responses and media seeking sane.
    const fetched = await tryFetch();
    result = {
      buffered: false,
      stream: true,
      response: fetched.response,
      status: fetched.response.status,
      headers: new Headers(fetched.response.headers),
      mime: (fetched.response.headers.get('content-type') || 'application/octet-stream').split(';')[0].toLowerCase().trim() || 'application/octet-stream',
      finalUrl: fetched.finalUrl,
      redirects: fetched.redirects,
      address: fetched.address,
      cache: 'BYPASS'
    };
  } else {
    result = await acquireUpstream(keyBase, tryFetch, { method: forwardMethod, signal: clientSignal, range: '' });
  }

  const upstreamStatus = result.status;
  const upstreamHeaders = result.headers;
  const upstreamType = safeHeaderValue(upstreamHeaders.get('content-type') || 'application/octet-stream');
  const mime = result.mime || upstreamType.split(';')[0].toLowerCase().trim() || 'application/octet-stream';
  const types = classifyMime(mime);
  const finalUrl = result.finalUrl;
  const version = context && context.version;
  const elapsed = Date.now() - startedAt;
  const baseDiag = {
    'X-Code-Maths-Proxy': '1',
    'X-Upstream-Status': String(upstreamStatus),
    'X-Proxy-Cache': result.cache || 'BYPASS',
    'X-Proxy-Redirects': String(result.redirects ? result.redirects.length : 0),
    'X-Proxy-Time-Ms': String(elapsed),
    'X-Proxy-Resolved-Ip': result.address && result.address.address ? safeHeaderValue(result.address.address) : '',
    'X-Proxy-Policy': `${policy.mode}${policy.blockAdult ? ';adult-filter=on' : ''}${policy.blockMalicious ? ';malicious-filter=on' : ''}`,
    'X-Proxy-Final-Url': safeHeaderValue(finalUrl.href).slice(0, 2048)
  };

  // Dangerous executable downloads are blocked by policy unless disabled.
  if (policy.blockDangerousDownloads && isDangerousDownload(mime, new URL(finalUrl).pathname)) {
    if (!result.buffered && result.response && result.response.body) { try { await result.response.body.cancel(); } catch {} }
    const message = 'This download looks like an executable or installer file and is blocked by the proxy content policy. Disable WEB_PROXY_BLOCK_DANGEROUS_DOWNLOADS on the server to change this policy.';
    if (wantsJson) return json(403, { ok: false, error: message, code: 'DANGEROUS_DOWNLOAD' }, baseDiag, origin);
    return errorPage(403, 'Download blocked', message, finalUrl.href, 'DANGEROUS_DOWNLOAD', origin);
  }

  // JSON error responses from upstream websites are reported consistently for API-style calls.
  if (upstreamStatus >= 400 && wantsJson && !types.isJson) {
    if (!result.buffered && result.response && result.response.body) { try { await result.response.body.cancel(); } catch {} }
    return json(upstreamStatus, { ok: false, error: `The website responded with HTTP ${upstreamStatus}.`, upstreamStatus, url: finalUrl.href, code: 'UPSTREAM_ERROR' }, baseDiag, origin);
  }

  const outHeaders = corsHeaders({
    ...baseDiag,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-popups allow-downloads allow-presentation allow-modals allow-pointer-lock allow-orientation-lock'
  }, origin);
  for (const key of Object.keys(outHeaders)) if (outHeaders[key] === '') delete outHeaders[key];

  const forwardNames = { 'accept-ranges': 'Accept-Ranges', 'content-range': 'Content-Range', 'etag': 'ETag', 'last-modified': 'Last-Modified', 'content-disposition': 'Content-Disposition' };
  for (const [name, header] of Object.entries(forwardNames)) {
    const value = upstreamHeaders.get(name);
    if (value) outHeaders[header] = safeHeaderValue(value);
  }

  const setBodyHeaders = (bodyBuffer, contentType, compressible) => {
    outHeaders['Content-Type'] = contentType;
    let finalBody = bodyBuffer;
    if (compressible) {
      const compressed = maybeCompress(bodyBuffer, request);
      finalBody = compressed.body;
      if (compressed.encoding) {
        outHeaders['Content-Encoding'] = compressed.encoding;
        outHeaders['Vary'] = 'Origin, Accept-Encoding';
      }
    }
    outHeaders['Content-Length'] = String(finalBody.byteLength);
    outHeaders['X-Proxy-Response-Size'] = String(finalBody.byteLength);
    return finalBody;
  };

  if (forwardMethod === 'HEAD' || result.noBody || upstreamStatus === 204 || upstreamStatus === 304) {
    try { if (result.response && result.response.body) await result.response.body.cancel(); } catch {}
    const upstreamLength = upstreamHeaders.get('content-length');
    if (upstreamLength && !upstreamHeaders.get('content-encoding')) outHeaders['Content-Length'] = safeHeaderValue(upstreamLength);
    outHeaders['Content-Type'] = upstreamType;
    return new Response(null, { status: upstreamStatus, headers: outHeaders });
  }

  if (result.buffered) {
    let outputBuffer = result.body;
    let contentType = upstreamType;
    if (types.isHtml || types.isCss || types.isJs) {
      const text = decodeBody(outputBuffer, upstreamType, types.isHtml);
      let rewritten;
      if (types.isHtml) rewritten = rewriteHtml(text, finalUrl, endpoint);
      else if (types.isCss) rewritten = rewriteCss(text, finalUrl.href, endpoint);
      else rewritten = rewriteJsImports(text, finalUrl.href, endpoint);
      outputBuffer = Buffer.from(rewritten, 'utf8');
      contentType = `${mime}; charset=utf-8`;
      outHeaders['Cache-Control'] = types.isHtml ? 'no-store' : (upstreamHeaders.get('cache-control') && !/no-store|private/i.test(upstreamHeaders.get('cache-control')) ? 'public, max-age=300' : 'no-store');
    } else if (types.isJson) {
      outHeaders['Cache-Control'] = upstreamHeaders.get('cache-control') && !/no-store|private/i.test(upstreamHeaders.get('cache-control')) ? 'public, max-age=60' : 'no-store';
    } else {
      outHeaders['Cache-Control'] = types.isImage || types.isFont ? 'public, max-age=600' : 'private, max-age=60';
    }
    const finalBody = setBodyHeaders(outputBuffer, contentType, types.isHtml || types.isCss || types.isJs || types.isJson);
    return new Response(finalBody, { status: upstreamStatus, headers: outHeaders });
  }

  // Streaming pass-through for media, images, fonts, wasm and other binaries.
  const streamResponse = result.response;
  const upstreamLength = Number(upstreamHeaders.get('content-length'));
  const hasLength = Number.isFinite(upstreamLength) && upstreamLength >= 0;
  const encoding = upstreamHeaders.get('content-encoding');
  if (!types.isMedia && !types.isImage && !types.isFont && hasLength && upstreamLength > (types.isJson ? MAX_JSON_BYTES : MAX_BINARY_BYTES)) {
    try { await streamResponse.body?.cancel(); } catch {}
    const message = 'The file is larger than the proxy size limit for non-media downloads.';
    if (wantsJson) return json(502, { ok: false, error: message, code: 'TOO_LARGE' }, baseDiag, origin);
    return errorPage(502, 'Response too large', message, finalUrl.href, 'TOO_LARGE', origin);
  }
  outHeaders['Content-Type'] = upstreamType;
  if (types.isMedia) outHeaders['Cache-Control'] = 'public, max-age=300, no-transform';
  else if (types.isImage || types.isFont) outHeaders['Cache-Control'] = 'public, max-age=600';
  else outHeaders['Cache-Control'] = 'private, max-age=60';
  if (encoding) outHeaders['Content-Encoding'] = safeHeaderValue(encoding);
  if (hasLength) {
    outHeaders['Content-Length'] = String(upstreamLength);
    outHeaders['X-Proxy-Response-Size'] = String(upstreamLength);
  }
  if (!streamResponse.body) return new Response(Buffer.alloc(0), { status: upstreamStatus, headers: outHeaders });
  let bodyStream = streamResponse.body;
  if (!types.isMedia) bodyStream = limitedStream(bodyStream, types.isJson ? MAX_JSON_BYTES : MAX_BINARY_BYTES, 'This response');
  return new Response(bodyStream, { status: upstreamStatus, headers: outHeaders });
}

function policySummary(policy) {
  return {
    mode: policy.mode,
    allowlistMode: policy.allowlistMode,
    blockAdult: policy.blockAdult,
    blockMalicious: policy.blockMalicious,
    blockDangerousDownloads: policy.blockDangerousDownloads,
    note: policy.note
  };
}

export async function handleWebProxy(request, context = {}) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const origin = requestOrigin(request);

  if (method === 'OPTIONS') {
    const requestedHeaders = safeHeaderValue(request.headers.get('access-control-request-headers') || '');
    const allowHeaders = requestedHeaders
      ? `Content-Type, Accept, Range, X-Requested-With, ${requestedHeaders}`
      : 'Content-Type, Accept, Range, X-Requested-With';
    return new Response(null, { status: 204, headers: corsHeaders({ 'Access-Control-Allow-Headers': allowHeaders, 'Access-Control-Max-Age': '600' }, origin) });
  }
  if (!proxyEnabled()) {
    return json(503, { ok: false, error: 'The web proxy is disabled on this deployment (WEB_PROXY_ENABLED=false).', code: 'DISABLED' }, {}, origin);
  }
  if (url.searchParams.get('__proxy_shim') === '1') {
    return shimResponse(origin);
  }
  const policy = contentPolicy();
  if (url.searchParams.get('health') === '1') {
    const approved = approvedHosts();
    return json(200, {
      ok: true,
      service: 'Code Maths Web Proxy',
      version: '3.0',
      enabled: true,
      policy: policySummary(policy),
      allowlist: { custom: Boolean(process.env.WEB_PROXY_ALLOWED_HOSTS), hosts: approved },
      blockedHosts: blockedHosts(),
      limits: {
        maxHtmlBytes: MAX_HTML_BYTES,
        maxTextBytes: MAX_TEXT_BYTES,
        maxJsonBytes: MAX_JSON_BYTES,
        maxBinaryBytes: MAX_BINARY_BYTES,
        maxPostBytes: MAX_POST_BYTES,
        maxRedirects: MAX_REDIRECTS,
        timeoutMs: FETCH_TIMEOUT_MS,
        responseCacheMaxEntries: RESPONSE_CACHE_MAX_ENTRIES,
        responseCacheMaxBytes: RESPONSE_CACHE_MAX_BYTES,
        responseCacheMaxObject: RESPONSE_CACHE_MAX_OBJECT,
        dnsCacheTtlMs: DNS_TTL_MS
      },
      features: {
        generalWebsites: policy.mode === 'general',
        streamingMedia: true,
        streamingBinary: true,
        retries: true,
        rangeRequests: true,
        redirectValidation: true,
        dnsPinning: true,
        dnsCache: true,
        responseCache: true,
        requestDeduplication: true,
        gzipCompression: true,
        htmlStreaming: false,
        jsImportRewrite: true,
        storageShim: true,
        cookieJar: false,
        loginSessions: false,
        webRtcProxy: false
      },
      deployment: {
        note: 'Netlify Functions are short-lived: connections, DNS cache and response cache are per-instance. Netlify response size/time limits also cap very large streamed media. Run proxy-server.mjs for persistent keep-alive and unlimited streaming.'
      }
    }, {}, origin);
  }

  let targetUrl = url.searchParams.get('url');
  const wantsJson = (request.headers.get('accept') || '').includes('application/json') || url.searchParams.get('format') === 'json';
  if (!targetUrl) {
    if (wantsJson) {
      return json(400, { ok: false, error: 'Missing ?url=https://... parameter.', code: 'MISSING_URL' }, {}, origin);
    }
    return errorPage(400, 'Missing address', 'Add a full URL in the address bar, for example https://example.com/', '', 'MISSING_URL', origin);
  }
  targetUrl = String(targetUrl).trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(targetUrl) && !/^https?:\/\//i.test(targetUrl)) {
    return json(400, { ok: false, error: 'Only http:// and https:// URLs are allowed. That URL scheme is blocked.', code: 'BAD_SCHEME' }, {}, origin);
  }
  if (/^\/\//.test(targetUrl)) targetUrl = 'https:' + targetUrl;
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
    // Validate the first hop before doing any work so blocked destinations never open sockets.
    await validateTarget(targetUrl);
    return await handleProxyFetch(request, targetUrl, context);
  } catch (error) {
    const status = Number(error && error.status) || 502;
    const code = (error && error.code) || 'PROXY_ERROR';
    const message = error && error.message ? error.message : 'The proxy could not load that page.';
    let safeTarget = targetUrl;
    try { const parsed = new URL(targetUrl); safeTarget = `${parsed.origin}${parsed.pathname}`; } catch {}
    if (code !== 'CANCELLED') console.error('Web proxy error:', status, code, safeTarget, message);
    if (wantsJson) return json(status, { ok: false, error: message, code }, {}, origin);
    const titles = {
      400: 'Invalid address',
      403: code === 'CONTENT_BLOCKED_ADULT' || code === 'CONTENT_BLOCKED_MALICIOUS' ? 'Blocked by content policy' : code === 'DANGEROUS_DOWNLOAD' ? 'Download blocked' : code === 'HOST_NOT_ALLOWED' ? 'Destination not allowed' : 'Blocked address',
      405: 'Method not allowed',
      413: 'Request too large',
      429: 'Too many requests',
      502: 'Could not load page',
      504: 'Website timed out'
    };
    return errorPage(status, titles[status] || 'Could not load page', message, targetUrl, code, origin);
  }
}

export default async function handler(request, context) {
  return handleWebProxy(request, context);
}
