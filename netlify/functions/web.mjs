// Code Maths Web Proxy backend (Netlify Function v2 compatible, shared with proxy-server.mjs).
//
// Security model (Web Proxy 5.0)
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
//   WEB_PROXY_IDLE_TIMEOUT_MS               -> stalled response-body timeout in milliseconds
//                                             (default: WEB_PROXY_TIMEOUT_MS)
//   WEB_PROXY_MAX_MEDIA_BYTES               -> media response size cap in bytes (default 200 MB)
//   WEB_PROXY_RATE_LIMIT_PER_MINUTE         -> per-client request budget (default 2400)
//   WEB_PROXY_RATE_LIMIT_BURST              -> per-client burst bucket size (default 600)
//
// No API keys or secrets are needed.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { buildTransportStatus } from '../../proxy-lib/transport-status.mjs';
import { promisify } from 'node:util';
import {
  sessionConfig,
  sessionFromRequest,
  sealJar,
  sessionCookieHeader,
  cookieHeaderFor,
  cookiesForClient,
  applySetCookie,
  createSiteToken,
  verifySiteToken,
  isNavigationRequest,
  summaryForHealth,
  SESSION_COOKIE
} from '../../proxy-lib/sessions.mjs';

function envLimit(name, fallback, min, max) {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw) || raw < min) return fallback;
  return Math.min(Math.floor(raw), max);
}

const MAX_HTML_BYTES = envLimit('WEB_PROXY_MAX_HTML_BYTES', 8 * 1024 * 1024, 1024, 64 * 1024 * 1024);
// Modern app bundles can be large (for example YouTube's base module set is ~8.8 MB
// uncompressed). Text is compressed before it leaves the proxy, so keep a bounded but
// realistic cap instead of rejecting legitimate first-party scripts.
const MAX_TEXT_BYTES = envLimit('WEB_PROXY_MAX_TEXT_BYTES', 16 * 1024 * 1024, 1024, 64 * 1024 * 1024);
const MAX_JSON_BYTES = envLimit('WEB_PROXY_MAX_JSON_BYTES', 16 * 1024 * 1024, 1024, 64 * 1024 * 1024);
const MAX_BINARY_BYTES = envLimit('WEB_PROXY_MAX_BINARY_BYTES', 20 * 1024 * 1024, 1024, 256 * 1024 * 1024);
const MAX_POST_BYTES = envLimit('WEB_PROXY_MAX_POST_BYTES', 1024 * 1024, 1024, 16 * 1024 * 1024);
const MAX_REDIRECTS = envLimit('WEB_PROXY_MAX_REDIRECTS', 5, 0, 20);
const FETCH_TIMEOUT_MS = Math.max(2000, Number(process.env.WEB_PROXY_TIMEOUT_MS) || 25000);
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 200;
const RETRY_DELAY_MAX_MS = 1500;
const ALLOWED_PORTS = new Set(['80', '443']);
const PROXY_VERSION = '13.6';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36 CodeMathsProxy/13.6';
// Netlify Functions publish a 20 MB streamed-response limit. Keep a small safety margin so a
// large response is rejected by the proxy before Netlify can cut it off mid-stream.
const SERVERLESS_STREAM_LIMIT_BYTES = 19 * 1024 * 1024;
const SERVERLESS_EXECUTION_LIMIT_SECONDS = 60;
const DYNAMIC_IMPORT_HELPER = '__cmProxyResolveDynamicImport_12_0';
const ICE_TTL_SECONDS = 6 * 60 * 60;
const SUGGEST_ENDPOINT = 'https://duckduckgo.com/ac/';
const SUGGEST_TIMEOUT_MS = 5000;
const SUGGEST_MAX_RESPONSE_BYTES = 200000;
const SUGGEST_CACHE_MAX_ENTRIES = 64;
const SUGGEST_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MEDIA_MAX_BYTES = 200 * 1024 * 1024;
const DEFAULT_RATE_LIMIT_PER_MINUTE = 2400;
const DEFAULT_RATE_LIMIT_BURST = 600;
const RATE_LIMIT_MAX_CLIENTS = 2048;
const MAX_INSPECT_CACHE_ENTRIES = 32;
const MAX_INSPECT_CACHE_BYTES = 4 * 1024 * 1024;
const INSPECT_CACHE_TTL_MS = 60000;
const INSPECT_CONCURRENCY = 3;
const MAX_INSPECT_HTML_BYTES = 2 * 1024 * 1024;
const MAX_INSPECT_TEXT_BYTES = 512 * 1024;
const MAX_INSPECT_JSON_BYTES = 2 * 1024 * 1024;
const MAX_INSPECT_LINKS = 80;
const MAX_INSPECT_IMAGES = 60;
const MAX_INSPECT_SCRIPTS = 40;
const MAX_INSPECT_STYLES = 40;
const MAX_INSPECT_MEDIA = 30;
const MAX_INSPECT_IFRAMES = 20;
const MAX_INSPECT_FORMS = 20;
const MAX_INSPECT_ENDPOINTS = 30;

function idleTimeoutMs() {
  const configured = Number(process.env.WEB_PROXY_IDLE_TIMEOUT_MS);
  return Math.max(100, Number.isFinite(configured) && configured > 0 ? configured : FETCH_TIMEOUT_MS);
}

function mediaMaxBytes() {
  const configured = Number(process.env.WEB_PROXY_MAX_MEDIA_BYTES);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_MEDIA_MAX_BYTES;
}

function isServerlessRuntime() {
  return Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT || process.env.NETLIFY || process.env.NETLIFY_DEV);
}

function effectiveStreamLimit(configuredLimit) {
  return isServerlessRuntime() ? Math.min(configuredLimit, SERVERLESS_STREAM_LIMIT_BYTES) : configuredLimit;
}

function rateLimitConfig() {
  const rawLimit = Number(process.env.WEB_PROXY_RATE_LIMIT_PER_MINUTE);
  const rawBurst = Number(process.env.WEB_PROXY_RATE_LIMIT_BURST);
  const limitPerMinute = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : DEFAULT_RATE_LIMIT_PER_MINUTE;
  const burst = Number.isFinite(rawBurst) && rawBurst > 0 ? Math.floor(rawBurst) : Math.min(limitPerMinute, DEFAULT_RATE_LIMIT_BURST);
  return { limitPerMinute, burst };
}

// DNS cache (validated records only) and response cache bounds.
const DNS_TTL_MS = 30000;
const DNS_NEGATIVE_TTL_MS = 5000;
const DNS_CACHE_MAX = 256;
const RESPONSE_CACHE_MAX_ENTRIES = 256;
const RESPONSE_CACHE_MAX_BYTES = 24 * 1024 * 1024;
const RESPONSE_CACHE_MAX_OBJECT = 4 * 1024 * 1024;
const RESPONSE_CACHE_MAX_TTL_MS = 300000;

// Approved destinations previously used for the strict allowlist. Kept exported because the
// Anix provider checks and the hub tests still rely on this manifest in restricted mode.
export const DEFAULT_ALLOWED_HOSTS = Object.freeze([
  'archive.org',
  'tvmaze.com',
  'youtube.com',
  'youtube-nocookie.com',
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

// Reconstruct the upstream page origin from a same-origin proxy Referer. Upstreams such as
// CrazyGames' game host reject iframe navigations that arrive without a Referer. Only the
// origin is sent, matching the browser's default strict-origin-when-cross-origin policy.
function upstreamRefererForRequest(request, endpoint) {
  try {
    const requestUrl = new URL(request.url);
    const explicit = new URL(requestUrl.searchParams.get('__ref') || '');
    if (explicit.protocol === 'http:' || explicit.protocol === 'https:') return explicit.origin + '/';
  } catch {}
  const raw = safeHeaderValue(request && request.headers ? request.headers.get('referer') || '' : '');
  if (!raw) return '';
  try {
    const ref = new URL(raw);
    const ep = new URL(endpoint);
    if (ref.origin !== ep.origin) return '';
    const target = ref.searchParams.get('url');
    if (!target) return '';
    const parsed = new URL(target);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin + '/';
  } catch { return ''; }
}

const TIMING_EXPOSE_HEADERS = 'X-Proxy-Time-Ms, X-Proxy-Dns-Ms, X-Proxy-Connect-Ms, X-Proxy-Tls-Ms, X-Proxy-Ttfb-Ms, X-Proxy-Download-Ms, X-Proxy-Decompress-Ms, X-Proxy-Parse-Ms, X-Proxy-Rewrite-Ms, X-Proxy-Js-Rewrite-Ms, X-Proxy-Css-Rewrite-Ms, X-Proxy-Compress-Ms, X-Proxy-Upstream-Requests, X-Proxy-Retries, X-Proxy-Upstream-Failed, X-Proxy-Rewritten-Resources, X-Proxy-Connection-Reused, Server-Timing';

function corsHeaders(extra = {}, origin = '') {
  const safe = safeOrigin(origin);
  return {
    // Reflecting the request origin (including the literal "null" of a sandboxed iframe) lets
    // pages use credentialed fetch/XHR. The proxy never forwards cookies or Authorization to
    // upstreams, so this does not expose any user session. Without an Origin header we keep "*".
    'Access-Control-Allow-Origin': safe || '*',
    ...(safe ? { 'Access-Control-Allow-Credentials': 'true' } : {}),
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Range, X-Requested-With, Authorization, X-CM-Proxy-Site',
    'Access-Control-Expose-Headers': `Content-Type, Content-Length, Content-Range, Accept-Ranges, Content-Disposition, ETag, Last-Modified, X-Code-Maths-Proxy, X-Upstream-Status, X-Proxy-Error-Code, X-Proxy-Limit-Scope, X-Proxy-Stream-Limit, X-Proxy-Cache, X-Proxy-Redirects, X-Proxy-Resolved-Ip, X-Proxy-Response-Size, X-Proxy-Policy, X-Proxy-Final-Url, X-Proxy-Rewrite, X-Proxy-Rewrite-Error, X-Proxy-Compatibility, X-Proxy-Mime-Source, X-Proxy-Session, X-Inspect-Cache, ${TIMING_EXPOSE_HEADERS}`,
    'Vary': 'Origin',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    ...extra
  };
}

// Per-request timing collector. Only durations and counters are added to response headers;
// no URLs, cookies, tokens or upstream credentials are ever exposed.
function createTiming() {
  return {
    start: performance.now(),
    dnsMs: 0,
    dnsCacheHits: 0,
    validateMs: 0,
    connectMs: 0,
    tlsMs: 0,
    ttfbMs: 0,
    downloadMs: 0,
    decompressMs: 0,
    htmlParseMs: 0,
    rewriteMs: 0,
    jsRewriteMs: 0,
    cssRewriteMs: 0,
    compressMs: 0,
    upstreamRequests: 0,
    upstreamRetries: 0,
    upstreamFailed: 0,
    upstreamConnectionReused: false,
    rewrites: 0,
    streaming: false
  };
}

function timingMs(value) {
  const n = Number(value) || 0;
  if (n <= 0) return '0';
  if (n < 10) return n.toFixed(1);
  return String(Math.round(n));
}

function timingHeaders(timing, cacheLabel = '') {
  const totalMs = Math.max(0, performance.now() - timing.start);
  const headers = {
    'X-Proxy-Time-Ms': String(Math.round(totalMs)),
    'X-Proxy-Dns-Ms': timingMs(timing.dnsMs),
    'X-Proxy-Connect-Ms': timingMs(timing.connectMs),
    'X-Proxy-Tls-Ms': timingMs(timing.tlsMs),
    'X-Proxy-Ttfb-Ms': timingMs(timing.ttfbMs),
    'X-Proxy-Download-Ms': timingMs(timing.downloadMs),
    'X-Proxy-Decompress-Ms': timingMs(timing.decompressMs),
    'X-Proxy-Parse-Ms': timingMs(timing.htmlParseMs),
    'X-Proxy-Rewrite-Ms': timingMs(timing.rewriteMs),
    'X-Proxy-Js-Rewrite-Ms': timingMs(timing.jsRewriteMs),
    'X-Proxy-Css-Rewrite-Ms': timingMs(timing.cssRewriteMs),
    'X-Proxy-Compress-Ms': timingMs(timing.compressMs),
    'X-Proxy-Upstream-Requests': String(timing.upstreamRequests || 0),
    'X-Proxy-Retries': String(timing.upstreamRetries || 0),
    'X-Proxy-Upstream-Failed': String(timing.upstreamFailed || 0),
    'X-Proxy-Rewritten-Resources': String(timing.rewrites || 0),
    'X-Proxy-Connection-Reused': timing.upstreamConnectionReused ? '1' : '0'
  };
  if (cacheLabel) headers['X-Proxy-Cache'] = cacheLabel;
  const serverTiming = [
    ['proxy', totalMs],
    ['dns', timing.dnsMs],
    ['connect', timing.connectMs],
    ['tls', timing.tlsMs],
    ['ttfb', timing.ttfbMs],
    ['download', timing.downloadMs],
    ['decompress', timing.decompressMs],
    ['parse', timing.htmlParseMs],
    ['rewrite', timing.rewriteMs],
    ['compress', timing.compressMs]
  ].map(([name, ms]) => `${name};dur=${timingMs(ms)}`).join(', ');
  headers['Server-Timing'] = serverTiming;
  return headers;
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
  const text = String(value == null ? '' : value);
  if (text.indexOf('&') === -1) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (match, name) => {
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
  const error = Object.assign(new Error(message), { status, code });
  try { Object.defineProperty(error, 'isProxyError', { value: true, enumerable: false }); } catch {}
  return error;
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
  if (a === 192 && b === 88 && p[2] === 99) return true;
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
  // Additional IANA special-purpose ranges: 2001:1::/32, 2001:3::/32 (AMT),
  // 2001:4:112::/48 (AS112), 3fff::/20 (documentation) and 5f00::/16 (SRv6 SIDs).
  if (nums[0] === 0x2001 && (nums[1] === 0x0001 || nums[1] === 0x0003)) return true;
  if (nums[0] === 0x2001 && nums[1] === 0x0004 && nums[2] === 0x0112) return true;
  if (nums[0] === 0x3fff && (nums[1] & 0xf000) === 0) return true;
  if (nums[0] === 0x5f00) return true;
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
// Parallel requests for the same new hostname share one DNS lookup. The lookup result is still
// validated and cached exactly once, so every request receives the same pinned, checked records.
const dnsInflight = new Map();

async function resolveSafe(host, timing = null) {
  const now = Date.now();
  const cached = dnsCache.get(host);
  if (cached && cached.expires > now) {
    if (timing) timing.dnsCacheHits += 1;
    if (cached.error) throw proxyError(502, 'DNS_FAILED', 'That domain could not be resolved.');
    return cached.records;
  }
  const pending = dnsInflight.get(host);
  if (pending) {
    const waitStarted = performance.now();
    try {
      const records = await pending;
      if (timing) timing.dnsMs += performance.now() - waitStarted;
      return records;
    } catch (error) {
      if (timing) timing.dnsMs += performance.now() - waitStarted;
      throw error;
    }
  }
  const lookupStarted = performance.now();
  const task = (async () => {
    let records;
    try {
      records = dnsLookupOverride ? await dnsLookupOverride(host) : await lookup(host, { all: true, verbatim: true });
    } catch {
      if (timing) timing.dnsMs += performance.now() - lookupStarted;
      if (dnsCache.size >= DNS_CACHE_MAX) dnsCache.delete(dnsCache.keys().next().value);
      dnsCache.set(host, { expires: now + DNS_NEGATIVE_TTL_MS, error: true });
      throw proxyError(502, 'DNS_FAILED', 'That domain could not be resolved.');
    }
    if (timing) timing.dnsMs += performance.now() - lookupStarted;
    if (!records || !records.length) {
      if (dnsCache.size >= DNS_CACHE_MAX) dnsCache.delete(dnsCache.keys().next().value);
      dnsCache.set(host, { expires: now + DNS_NEGATIVE_TTL_MS, error: true });
      throw proxyError(502, 'DNS_FAILED', 'That domain could not be resolved.');
    }
    const safeRecords = [];
    for (const record of records) {
      const address = record && typeof record === 'object' ? String(record.address || '') : '';
      const family = Number(record && record.family);
      const detected = isIP(address);
      // Reject invalid or family-mismatched records instead of silently skipping them. Every
      // answer the resolver returned must be independently valid before any address is pinned.
      if (!address || (family !== 4 && family !== 6) || detected !== family) {
        throw proxyError(502, 'DNS_FAILED', 'The DNS resolver returned an invalid or mismatched address record.');
      }
      if ((family === 4 && isPrivateIpv4(address)) || (family === 6 && isPrivateIpv6(address))) {
        throw proxyError(403, 'PRIVATE_IP', 'That domain points to a private or reserved network address.');
      }
      safeRecords.push({ address, family });
    }
    if (!safeRecords.length) throw proxyError(502, 'DNS_FAILED', 'That domain could not be resolved.');
    if (dnsCache.size >= DNS_CACHE_MAX) dnsCache.delete(dnsCache.keys().next().value);
    dnsCache.set(host, { expires: now + DNS_TTL_MS, records: safeRecords });
    return safeRecords;
  })();
  dnsInflight.set(host, task);
  try {
    return await task;
  } finally {
    if (dnsInflight.get(host) === task) dnsInflight.delete(host);
  }
}

export async function validateTarget(rawUrl, timing = null) {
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
    addresses = await resolveSafe(host, timing);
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
let agentProvider = null;

// Test hook: replace the network transport with a mock function. Production always uses the
// pinned Node transport below.
export function __setTransportForTests(fn) {
  transportOverride = typeof fn === 'function' ? fn : null;
}
// Gateway hook: the separate warp-gateway.mjs process supplies HTTP/HTTPS agents that tunnel to
// the already validated, pinned address through the local Cloudflare WARP proxy. Pass null to
// restore the normal keep-alive agents.
export function __setAgentProviderForGateway(fn) {
  agentProvider = typeof fn === 'function' ? fn : null;
}
let dnsLookupOverride = null;
export function __setDnsLookupForTests(fn) {
  dnsLookupOverride = typeof fn === 'function' ? fn : null;
}
export function __resetProxyInternalState() {
  dnsCache.clear();
  dnsInflight.clear();
  responseCache.clear();
  suggestCache.clear();
  cacheBytes = 0;
  inflight.clear();
  inspectCache.clear();
  inspectCacheBytes = 0;
  inspectActive = 0;
  inspectWaiters.length = 0;
  rateBuckets.clear();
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

export function __rawHeadersToHeadersForTests(raw) { return rawHeadersToHeaders(raw); }

function rawHeadersToHeaders(raw) {
  const headers = new Headers();
  const nominated = new Set();
  for (const [name, value] of Object.entries(raw || {})) {
    const key = String(name).toLowerCase();
    if (key === 'connection' || key === 'proxy-connection') {
      for (const token of String(Array.isArray(value) ? value.join(',') : (value || '')).split(',')) {
        const trimmed = token.trim().toLowerCase();
        if (trimmed) nominated.add(trimmed);
      }
    }
  }
  for (const [name, value] of Object.entries(raw || {})) {
    const key = String(name).toLowerCase();
    if (!value || HOP_BY_HOP.has(key) || nominated.has(key) || key === 'set-cookie') continue;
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
    const requestStarted = performance.now();
    let connectMs = 0;
    let tlsMs = 0;
    let connectAt = 0;
    let connectionReused = true;
    const finish = (fn, value) => { if (settled) return; settled = true; if (spec.signal) spec.signal.removeEventListener('abort', onAbort); fn(value); };
    const onAbort = () => { try { req && req.destroy(); } catch {} };
    try {
      const customAgent = agentProvider ? agentProvider(isHttps ? 'https' : 'http') : null;
      const agent = customAgent || (isHttps ? httpsAgent : httpAgent);
      req = (isHttps ? https : http).request({
        protocol: u.protocol,
        hostname: host,
        port: u.port || (isHttps ? 443 : 80),
        path: u.pathname + u.search,
        method: spec.method,
        headers,
        agent,
        servername: isHttps && !isIP(host) ? host : undefined,
        // The normal agent uses this lookup to pin the validated address. The WARP agent calls
        // the same lookup and tunnels CONNECT to that pinned address, so DNS is not re-resolved.
        lookup: pinnedLookup(spec.addresses)
      }, (res) => {
        const responseAt = performance.now();
        const status = Number(res.statusCode) || 502;
        const responseHeaders = rawHeadersToHeaders(res.headers);
        const rawSetCookies = Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'].slice() : [];
        const withCookies = (response) => {
          if (rawSetCookies.length) { try { Object.defineProperty(response, '__cmSetCookies', { value: rawSetCookies, enumerable: false }); } catch {} }
          try {
            Object.defineProperty(response, '__cmTiming', {
              value: { connectMs, tlsMs, ttfbMs: responseAt - requestStarted, connectionReused },
              enumerable: false
            });
          } catch {}
          return response;
        };
        if (spec.method === 'HEAD' || status === 204 || status === 205 || status === 304 || status < 200) {
          res.resume();
          try { finish(resolve, withCookies(new Response(null, { status: status >= 200 && status <= 599 ? status : 502, headers: responseHeaders }))); } catch (e) { finish(reject, e); }
          return;
        }
        // Cancel a response body that stops sending data after the headers arrived. Without
        // this timer a slow or malicious origin can hold a proxy worker open indefinitely.
        const idleMs = idleTimeoutMs();
        try {
          res.setTimeout(idleMs, () => {
            if (res.complete || res.destroyed || res.writableEnded) return;
            const idleError = proxyError(504, 'TIMEOUT', 'The website stopped sending data before the response finished.');
            try { res.destroy(idleError); } catch {}
          });
          res.once('end', () => { try { res.setTimeout(0); } catch {} });
          res.once('close', () => { try { res.setTimeout(0); } catch {} });
        } catch {}
        let body;
        try { body = Readable.toWeb(res); } catch { res.destroy(); finish(reject, new Error('Could not read upstream response')); return; }
        try {
          finish(resolve, withCookies(new Response(body, { status: status >= 200 && status <= 599 ? status : 502, headers: responseHeaders })));
        } catch (e) {
          try { res.destroy(); } catch {}
          finish(reject, e);
        }
      });
    } catch (e) {
      finish(reject, e);
      return;
    }
    req.on('socket', (socket) => {
      try {
        if (socket.connecting) {
          connectionReused = false;
          const socketAt = performance.now();
          socket.once('connect', () => {
            connectAt = performance.now();
            connectMs = connectAt - socketAt;
          });
          if (isHttps) {
            socket.once('secureConnect', () => {
              const doneAt = performance.now();
              tlsMs = doneAt - (connectAt || socketAt);
            });
          }
        } else {
          connectionReused = true;
        }
      } catch {}
    });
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
  const headerTimeoutMs = Math.min(FETCH_TIMEOUT_MS, idleTimeoutMs());
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, headerTimeoutMs);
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
    if (error && Number(error.status) && typeof error.code === 'string' && error.code !== 'NETWORK') throw error;
    if (timedOut || (error && error.name === 'AbortError')) throw proxyError(504, 'TIMEOUT', 'The website took too long to respond.');
    const upstreamCode = error && typeof error.code === 'string' ? error.code : '';
    if (upstreamCode.startsWith('WARP_')) {
      throw proxyError(502, 'WARP_UNAVAILABLE', 'The WARP gateway could not establish a connection through Cloudflare WARP.');
    }
    // Classify observable upstream TLS failures separately from a generic network error.
    // This does not bypass certificate checks; it reports the real failure to diagnostics.
    if (/^(ERR_TLS_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|HOSTNAME_MISMATCH|ERR_SSL_)/.test(upstreamCode)) {
      throw proxyError(502, 'TLS_FAILED', 'The upstream website presented an invalid or untrusted TLS certificate. The proxy did not bypass certificate verification.');
    }
    if (/^E(AI_|CONNREFUSED|HOSTUNREACH|NETUNREACH|ADDRNOTAVAIL)/.test(upstreamCode)) {
      throw proxyError(502, 'NETWORK', 'The website could not be reached (connection refused or network unreachable).');
    }
    if (/^ETIMEDOUT/.test(upstreamCode)) throw proxyError(504, 'TIMEOUT', 'The website took too long to respond.');
    if (/^ENOTFOUND|^EAI_/.test(upstreamCode)) throw proxyError(502, 'DNS_FAILED', 'That domain could not be resolved from the proxy server.');
    throw proxyError(502, 'NETWORK', 'The website could not be reached.');
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

function parseRetryAfterMs(value) {
  const raw = String(value || '').trim();
  if (!raw) return 0;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw) * 1000;
  const when = Date.parse(raw);
  return Number.isFinite(when) ? Math.max(0, when - Date.now()) : 0;
}

function retryDelayMs(attempt, retryAfterHeader) {
  const hinted = parseRetryAfterMs(retryAfterHeader);
  if (hinted > 0) return Math.min(RETRY_DELAY_MAX_MS, Math.max(50, hinted));
  return Math.min(RETRY_DELAY_MAX_MS, RETRY_DELAY_MS * Math.pow(2, Math.max(0, attempt - 1)));
}

async function fetchWithRedirects(startTarget, options) {
  const timing = options.timing || null;
  let current = startTarget && startTarget.addresses ? startTarget : await validateTarget(startTarget && startTarget.href ? startTarget.href : String(startTarget), timing);
  let method = options.method || 'GET';
  let body = options.body;
  const redirects = [];
  const seenUrls = new Set([current.url.href]);
  const cookieHost = String(options.cookieHost || current.host || '').toLowerCase();
  let previousHost = String(current.host || '').toLowerCase();
  let sensitiveHeadersAllowed = true;
  let cookieUpdates = 0;
  let hadSetCookie = false;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const retryable = method === 'GET' || method === 'HEAD';
    let response;
    if (String(current.host || '').toLowerCase() !== previousHost) {
      // Once a redirect crosses to another host, never forward page credentials, referrer or
      // conditional validators to the new origin (even if a later hop returns to the first host).
      sensitiveHeadersAllowed = false;
      previousHost = String(current.host || '').toLowerCase();
    }
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const hopHeaders = { ...(options.headers || {}) };
      if (!sensitiveHeadersAllowed) {
        for (const key of Object.keys(hopHeaders)) {
          const lower = key.toLowerCase();
          if (lower === 'authorization' || lower === 'referer' || lower === 'if-none-match' || lower === 'if-modified-since') delete hopHeaders[key];
        }
      }
      delete hopHeaders.Cookie;
      delete hopHeaders.cookie;
      const host = String(current.host || '').toLowerCase();
      const sendCookies = Boolean(options.cookieJar && options.cookieConfig && options.credentialed
        && (host === cookieHost || options.navigationRequest));
      if (sendCookies) {
        const cookieLine = cookieHeaderFor(options.cookieJar, current.url.href);
        if (cookieLine) hopHeaders.Cookie = cookieLine;
      }
      if (timing) timing.upstreamRequests += 1;
      try {
        response = await fetchOnce({
          url: current.url.href,
          method,
          body,
          headers: hopHeaders,
          addresses: current.addresses
        }, options.signal);
      } catch (error) {
        if (attempt < MAX_ATTEMPTS && retryable && error && error.code === 'NETWORK' && !(options.signal && options.signal.aborted)) {
          if (timing) { timing.upstreamRetries += 1; timing.upstreamFailed += 1; }
          await sleep(retryDelayMs(attempt));
          continue;
        }
        throw error;
      }
      if (timing && response && response.__cmTiming) {
        const probe = response.__cmTiming;
        timing.connectMs = probe.connectionReused ? 0 : probe.connectMs;
        timing.tlsMs = probe.connectionReused ? 0 : probe.tlsMs;
        timing.ttfbMs = probe.ttfbMs;
        timing.upstreamConnectionReused = Boolean(probe.connectionReused);
      }
      const rawSetCookies = Array.isArray(response.__cmSetCookies) ? response.__cmSetCookies : [];
      if (rawSetCookies.length) {
        hadSetCookie = true;
        if (options.cookieJar && options.cookieConfig && options.credentialed
          && (host === cookieHost || options.navigationRequest)) {
          for (const line of rawSetCookies) {
            try { if (applySetCookie(options.cookieJar, line, current.url.href)) cookieUpdates += 1; } catch {}
          }
        }
      }
      if (attempt < MAX_ATTEMPTS && retryable && [429, 502, 503, 504].includes(response.status)) {
        const retryAfter = response.headers.get('retry-after');
        try { await response.body?.cancel(); } catch {}
        if (timing) { timing.upstreamRetries += 1; timing.upstreamFailed += 1; }
        await sleep(retryDelayMs(attempt, retryAfter));
        continue;
      }
      break;
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) return { response, finalUrl: current.url, redirects, address: current.addresses[0], cookieUpdates, hadSetCookie };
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
      const nextTarget = await validateTarget(nextUrl.href, timing);
      if (seenUrls.has(nextTarget.url.href)) {
        throw proxyError(502, 'REDIRECT_LOOP', 'The website entered a redirect loop, so the proxy stopped following it.');
      }
      seenUrls.add(nextTarget.url.href);
      redirects.push({ from: current.url.href, to: nextTarget.url.href, status: response.status });
      // 303 changes POST/PUT/PATCH/DELETE to GET, but a HEAD request must stay HEAD.
      if ((response.status === 303 && method !== 'GET' && method !== 'HEAD') || ((response.status === 301 || response.status === 302) && method === 'POST')) {
        method = 'GET'; body = undefined;
      }
      current = nextTarget;
      continue;
    }
    return { response, finalUrl: current.url, redirects, address: current.addresses[0], cookieUpdates, hadSetCookie };
  }
  throw proxyError(502, 'TOO_MANY_REDIRECTS', 'Too many redirects.');
}

// ---------- Rewriting helpers ----------
// Keep the upstream query parameters visible through location.search on proxied pages.
// Only short, non-reserved parameters are mirrored; the authoritative target stays in url=.
function mirroredQuerySuffix(absoluteUrl) {
  let parsed;
  try { parsed = new URL(absoluteUrl); } catch { return ''; }
  if (!parsed.search || parsed.search === '?') return '';
  let suffix = '';
  for (const [key, value] of parsed.searchParams) {
    const lower = String(key).toLowerCase();
    if (!key || lower === 'url' || lower === 'health' || lower === '__ps' || lower === '__ws' || lower === '__ref' || lower.startsWith('__proxy') || lower.startsWith('__pw_')) continue;
    const piece = `&${encodeURIComponent(key)}${value === '' ? '' : `=${encodeURIComponent(value)}`}`;
    if (suffix.length + piece.length > 4096) break;
    suffix += piece;
  }
  return suffix;
}
function hostOfUrl(value) {
  try { return new URL(value && value.href ? value.href : value).hostname.toLowerCase().replace(/\.$/, ''); } catch { return ''; }
}
function makeProxyUrl(endpoint, absoluteUrl, siteToken = '', tokenHost = '', mirrorQuery = false) {
  let token = siteToken;
  // A site token is signed for one upstream host. Never put it on URLs for another host:
  // the server would ignore it there, which would give the same resource two different URLs
  // (for example an ES module imported once with and once without __ps).
  if (token && tokenHost && hostOfUrl(absoluteUrl) !== String(tokenHost).toLowerCase().replace(/\.$/, '')) token = '';
  return `${endpoint}?url=${encodeURIComponent(absoluteUrl)}${token ? `&__ps=${encodeURIComponent(token)}` : ''}${mirrorQuery ? mirroredQuerySuffix(absoluteUrl) : ''}`;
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

const CSS_IMPORT_RE = /@import\b/iy;
const CSS_URL_RE = /url\(/iy;

// Scan CSS without corrupting comments, quoted strings or unrelated text. Only url(...)
// functions, @import string targets and their URLs are changed. Comments and string literals
// outside those positions stay byte-for-byte so content: "url(x)" and /* url(x) */ never change.
function rewriteCss(css, baseUrl, endpoint, siteToken = '', tokenHost = hostOfUrl(baseUrl)) {
  const text = String(css || '');
  // Safe fast path: stylesheets without url() or @import need no token scan at all.
  if (!/url\(|@import/i.test(text)) return text;
  const n = text.length;
  let out = '';
  let i = 0;
  const readString = (start) => {
    const quote = text[start];
    let j = start + 1;
    while (j < n) {
      const ch = text[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === quote) return j + 1;
      if (ch === '\n' || ch === '\r') return j;
      j += 1;
    }
    return n;
  };
  const rewriteTarget = (raw) => {
    const value = String(raw || '').trim();
    if (shouldSkipUrl(value)) return null;
    const abs = absolutize(baseUrl, value);
    if (!abs) return null;
    return makeProxyUrl(endpoint, abs, siteToken, tokenHost);
  };
  while (i < n) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      out += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      const stop = readString(i);
      out += text.slice(i, stop);
      i = stop;
      continue;
    }
    CSS_IMPORT_RE.lastIndex = i;
    if (c === '@' && CSS_IMPORT_RE.test(text)) {
      const keywordEnd = i + 7;
      out += text.slice(i, keywordEnd);
      let j = keywordEnd;
      const wsStart = j;
      while (j < n && /\s/.test(text[j])) j += 1;
      if (j > wsStart) out += text.slice(wsStart, j);
      if (text[j] === '"' || text[j] === "'") {
        const stop = readString(j);
        const closed = stop > j + 1 && text[stop - 1] === text[j];
        const raw = closed ? text.slice(j + 1, stop - 1) : '';
        const mapped = closed ? rewriteTarget(raw) : null;
        out += mapped ? '"' + mapped + '"' : text.slice(j, stop);
        i = stop;
        continue;
      }
      i = j;
      continue;
    }
    CSS_URL_RE.lastIndex = i;
    if ((c === 'u' || c === 'U') && CSS_URL_RE.test(text) && !/[A-Za-z0-9_-]/.test(text[i - 1] || '')) {
      let j = i + 4;
      const preStart = j;
      while (j < n && /\s/.test(text[j])) j += 1;
      const pre = text.slice(preStart, j);
      let raw = '';
      let post = '';
      let stop;
      if (text[j] === '"' || text[j] === "'") {
        const quote = text[j];
        const strEnd = readString(j);
        const closed = strEnd > j + 1 && text[strEnd - 1] === quote;
        raw = closed ? text.slice(j + 1, strEnd - 1) : text.slice(j + 1, strEnd);
        j = strEnd;
        const postStart = j;
        while (j < n && /\s/.test(text[j])) j += 1;
        post = text.slice(postStart, j);
        stop = text[j] === ')' ? j + 1 : j;
      } else {
        const start = j;
        while (j < n && text[j] !== ')' && !/\s/.test(text[j])) j += 1;
        raw = text.slice(start, j);
        const postStart = j;
        while (j < n && /\s/.test(text[j])) j += 1;
        post = text.slice(postStart, j);
        stop = text[j] === ')' ? j + 1 : j;
      }
      const mapped = rewriteTarget(raw);
      if (mapped) out += 'url("' + mapped + '")';
      else out += text.slice(i, stop);
      i = stop;
      continue;
    }
    // Copy the whole run of ordinary text up to the next character that could start a
    // comment, string, @import or url() token. This avoids per-character concatenation.
    let runEnd = i + 1;
    while (runEnd < n) {
      const ch = text.charCodeAt(runEnd);
      if (ch === 47 || ch === 34 || ch === 39 || ch === 64 || ch === 117 || ch === 85) break;
      runEnd += 1;
    }
    out += text.slice(i, runEnd);
    i = runEnd;
  }
  return out;
}

// Parse srcset candidates according to the HTML algorithm: the URL ends at whitespace, so a
// comma inside a URL (for example https://cdn.test/a,b.png 1x) is preserved. A URL ending in a
// comma is a descriptor-less candidate, which also keeps comma-separated lists without spaces working.
function rewriteSrcset(value, baseUrl, endpoint, siteToken = '', tokenHost = hostOfUrl(baseUrl)) {
  const text = String(value || '');
  const candidates = [];
  const len = text.length;
  let i = 0;
  while (i < len) {
    while (i < len && /[\s,]/.test(text[i])) i += 1;
    if (i >= len) break;
    const urlStart = i;
    while (i < len && !/\s/.test(text[i])) i += 1;
    let url = text.slice(urlStart, i);
    let descriptor = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      while (i < len && /\s/.test(text[i])) i += 1;
      const descStart = i;
      let parenDepth = 0;
      while (i < len) {
        const ch = text[i];
        if (ch === '(') parenDepth += 1;
        else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
        else if (ch === ',' && parenDepth === 0) break;
        i += 1;
      }
      descriptor = text.slice(descStart, i).trim().replace(/\s+/g, ' ');
      if (i < len && text[i] === ',') i += 1;
    }
    if (!url) continue;
    let finalUrl = url;
    if (!shouldSkipUrl(url)) {
      const abs = absolutize(baseUrl, url);
      if (abs) finalUrl = makeProxyUrl(endpoint, abs, siteToken, tokenHost);
    }
    candidates.push(finalUrl + (descriptor ? ' ' + descriptor : ''));
  }
  return candidates.join(', ');
}

// ES import maps require a prefix mapping value (key ending in "/") to be a URL that ends
// in "/". A normal ?url=... proxy URL cannot satisfy that, so prefix mappings use this
// path-based form: <endpoint>/p/<token>/<base64url(upstream prefix)>/ and the suffix is
// appended by the browser. The backend decodes the validated prefix and remaining path back
// into one upstream URL, so the resulting request keeps the normal SSRF/token checks.
function proxyPrefixUrl(endpoint, absolutePrefixUrl, siteToken = '') {
  const ep = String(endpoint || '').split('?')[0].replace(/\/+$/, '');
  if (!ep || !absolutePrefixUrl) return '';
  const tokenPart = siteToken ? encodeURIComponent(siteToken) : '~';
  let encoded = '';
  try { encoded = Buffer.from(String(absolutePrefixUrl), 'utf8').toString('base64url'); } catch { return ''; }
  return `${ep}/p/${tokenPart}/${encoded}/`;
}
function rewriteImportMap(map, finalUrl, endpoint, siteToken = '', tokenHost = hostOfUrl(finalUrl)) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return map;
  const rewriteMapValue = (value) => {
    if (typeof value !== 'string') return value;
    if (shouldSkipUrl(value)) return value;
    const trimmed = value.trim();
    if (trimmed && /^(?:\.{1,2}\/|\/|https?:)/i.test(trimmed)) {
      const abs = absolutize(finalUrl.href, trimmed);
      if (abs) {
        const hostToken = siteToken && hostOfUrl(abs) === String(tokenHost || '').toLowerCase().replace(/\.$/, '') ? siteToken : '';
        return makeProxyUrl(endpoint, abs, hostToken, tokenHost);
      }
    }
    return value;
  };
  const rewriteSpecifierMap = (entries) => {
    if (!entries || typeof entries !== 'object') return;
    const keys = Object.keys(entries);
    for (const key of keys) {
      const rawValue = entries[key];
      if (key.endsWith('/') && typeof rawValue === 'string') {
        const trimmed = rawValue.trim();
        if (trimmed && /^(?:\.{1,2}\/|\/|https?:)/i.test(trimmed)) {
          const abs = absolutize(finalUrl.href, trimmed);
          if (abs) {
            const withSlash = abs.endsWith('/') ? abs : abs + '/';
            const hostToken = siteToken && hostOfUrl(withSlash) === String(tokenHost || '').toLowerCase().replace(/\.$/, '') ? siteToken : '';
            const prefixUrl = proxyPrefixUrl(endpoint, withSlash, hostToken);
            if (prefixUrl) {
              const newKey = /^(?:\.{1,2}\/|\/|https?:)/i.test(key) ? (proxyPrefixUrl(endpoint, absolutize(finalUrl.href, key) || withSlash, hostToken) || key) : key;
              if (newKey !== key) delete entries[key];
              entries[newKey] = prefixUrl;
              continue;
            }
          }
        }
        entries[key] = rawValue;
        continue;
      }
      const mapped = rewriteMapValue(rawValue);
      // URL-like keys resolve against the document URL too. Rewriting them keeps direct URL
      // imports matching after rewriteJsImports changes those imports to proxy URLs.
      if (/^(?:\.{1,2}\/|\/|https?:)/i.test(key)) {
        const abs = absolutize(finalUrl.href, key);
        if (abs) {
          delete entries[key];
          entries[makeProxyUrl(endpoint, abs, siteToken, tokenHost)] = mapped;
          continue;
        }
      }
      entries[key] = mapped;
    }
  };
  if (map.imports) rewriteSpecifierMap(map.imports);
  if (map.scopes && typeof map.scopes === 'object') {
    const scopes = map.scopes;
    for (const scopeKey of Object.keys(scopes)) {
      const scopeMap = scopes[scopeKey];
      let newKey = scopeKey;
      if (/^(?:\.{1,2}\/|\/|https?:)/i.test(scopeKey)) {
        const abs = absolutize(finalUrl.href, scopeKey);
        if (abs) newKey = makeProxyUrl(endpoint, abs, siteToken, tokenHost);
      }
      rewriteSpecifierMap(scopeMap);
      if (newKey !== scopeKey) {
        delete scopes[scopeKey];
        scopes[newKey] = scopeMap;
      }
    }
  }
  return map;
}

function rewriteImportMapScript(content, finalUrl, endpoint, siteToken = '', tokenHost = hostOfUrl(finalUrl)) {
  try {
    const parsed = JSON.parse(content);
    const rewritten = rewriteImportMap(parsed, finalUrl, endpoint, siteToken, tokenHost);
    return JSON.stringify(rewritten);
  } catch {
    return content;
  }
}

function isAlreadyProxiedUrl(value, endpoint) {
  const v = String(value || '').trim();
  if (!v) return false;
  if (v === endpoint || v.startsWith(endpoint + '?') || v.startsWith(endpoint + '#')) return true;
  try {
    const parsed = new URL(v);
    // A URL that already points at a Code Maths proxy route with a target is never wrapped again.
    if (parsed.searchParams.has('url') && /\/(?:api\/web|api\/proxy)(?:\/|$)/.test(parsed.pathname)) return true;
  } catch {}
  return false;
}

function proxySpecifier(specifier, baseUrl, endpoint, siteToken = '') {
  if (!specifier || shouldSkipUrl(specifier)) return specifier;
  const trimmed = specifier.trim();
  // Bare module specifiers ("react", "lodash/fp") are left untouched. Relative, absolute and
  // protocol-relative specifiers are resolved against the upstream module URL and proxied.
  if (!/^(?:\.{1,2}\/|\/|https?:)/i.test(trimmed)) return specifier;
  if (isAlreadyProxiedUrl(trimmed, endpoint)) return specifier;
  const abs = absolutize(baseUrl, trimmed);
  if (!abs) return specifier;
  return makeProxyUrl(endpoint, abs, siteToken, hostOfUrl(baseUrl));
}

// Conservative JavaScript tokenizer. Only strings that directly follow `import`, `from` or
// `import(` and `import.meta.url` are rewritten; comments, plain template text, regex literals
// and all other code stay byte-for-byte. Expressions inside template `${...}` are scanned
// recursively. The scanner understands template nesting and regex-vs-division context so large
// minified bundles cannot desynchronise it.
const IMPORT_META_URL_RE = /import\s*\.\s*meta\s*\.\s*url\b/iy;
const EXPORT_FROM_RE = /export\b[^;]*?\bfrom\s*["'`]/;
// Cheap candidate test before the full tokenizer. It matches the syntax that can actually need
// rewriting (static/dynamic import, import.meta, importScripts) and ignores occurrences such as
// "@import" in a CSS string or "pkg.import.helper" in data tables, which are common in bundles.
// False positives only cost time; false negatives would be a correctness bug, so every real
// import form (including comments between tokens) is included.
const IMPORT_CANDIDATE_RE = /(?:^|[^A-Za-z0-9_$.@'"`])import(?:\s*\(|\s*Scripts\b|\s*\.\s*meta\b|\s*(?:\{|\*|["'`])|\s+[A-Za-z0-9_$]|\s*\/)/;
const JS_REGEX_PRECEDING_WORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'instanceof', 'new', 'do', 'else', 'yield', 'await', 'throw', 'default']);
const JS_TOKEN_STRING = Object.freeze({ type: 'string' });
const JS_TOKEN_NUMBER = Object.freeze({ type: 'number' });
const JS_TOKEN_TEMPLATE = Object.freeze({ type: 'template' });
const JS_TOKEN_REGEX = Object.freeze({ type: 'regex' });
const JS_TOKEN_OTHER_WORD = Object.freeze({ type: 'word', value: '' });
const JS_WORD_TOKENS = Object.create(null);
for (const word of ['from', 'import', 'importScripts', ...JS_REGEX_PRECEDING_WORDS]) {
  JS_WORD_TOKENS[word] = Object.freeze({ type: 'word', value: word });
}
function jsWordToken(word, keepValue) {
  if (keepValue) return { type: 'word', value: word };
  return JS_WORD_TOKENS[word] || JS_TOKEN_OTHER_WORD;
}
const JS_PUNCT_TOKENS = Object.create(null);
function jsPunctToken(value) {
  let token = JS_PUNCT_TOKENS[value];
  if (!token) {
    token = Object.freeze({ type: 'punct', value });
    JS_PUNCT_TOKENS[value] = token;
  }
  return token;
}
function isJsWhitespaceChar(ch) {
  const c = ch.charCodeAt(0);
  return c === 32 || (c >= 9 && c <= 13) || c === 0xa0 || c === 0xfeff || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;
}
function isJsIdentStartChar(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}
function isJsIdentPartChar(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 36;
}
function isJsDigitChar(ch) {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

function rewriteJsImports(code, baseUrl, endpoint, state, siteToken = '') {
  code = String(code || '');
  // Safe fast path: classic scripts with no import keyword and no export-from declaration
  // cannot contain module specifiers, import.meta, dynamic imports or importScripts. Bundles
  // that merely contain "exports"/"module.exports" (UMD) must not pay for a full token scan.
  const hasImportWord = code.indexOf('import') !== -1 && IMPORT_CANDIDATE_RE.test(code);
  const hasExportFrom = !hasImportWord && code.indexOf('export') !== -1 && EXPORT_FROM_RE.test(code);
  if (!hasImportWord && !hasExportFrom) return code;
  const n = code.length;
  const hasImportScripts = code.indexOf('importScripts') !== -1;
  // Without importScripts only the last three tokens are ever inspected, so keep a tiny
  // fixed-size window instead of retaining a token object for every character in a bundle.
  const sig = hasImportScripts ? [] : [undefined, undefined, undefined];
  const pushSig = hasImportScripts
    ? (token) => { sig.push(token); }
    : (token) => { sig[0] = sig[1]; sig[1] = sig[2]; sig[2] = token; };
  const out = [];
  const importState = state || {};
  const dynamicHelperName = DYNAMIC_IMPORT_HELPER;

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
  function regexAllowedAt(pos) {
    let k = pos - 1;
    while (k >= 0 && isJsWhitespaceChar(code[k])) k -= 1;
    if (k < 0) return true;
    const ch = code[k];
    if (isJsIdentPartChar(ch)) {
      let s = k;
      while (s >= 0 && isJsIdentPartChar(code[s])) s -= 1;
      const word = code.slice(s + 1, k + 1);
      return JS_REGEX_PRECEDING_WORDS.has(word);
    }
    if (ch === ')' || ch === ']' || ch === '}') return false;
    return true;
  }
  function skipTemplateRaw(start) {
    let j = start + 1;
    while (j < n) {
      const c = code[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '`') return j + 1;
      if (c === '$' && code[j + 1] === '{') { j = findTemplateExpressionEnd(j + 2); continue; }
      j += 1;
    }
    return n;
  }
  function findTemplateExpressionEnd(start) {
    let depth = 1;
    let j = start;
    while (j < n) {
      const c = code[j];
      const d = code[j + 1];
      if (c === "'" || c === '"') { j = skipString(j); continue; }
      if (c === '`') { j = skipTemplateRaw(j); continue; }
      if (c === '/' && d === '/') { const nl = code.indexOf('\n', j + 2); j = nl === -1 ? n : nl; continue; }
      if (c === '/' && d === '*') { const close = code.indexOf('*/', j + 2); j = close === -1 ? n : close + 2; continue; }
      if (c === '/' && regexAllowedAt(j)) { j = skipRegex(j); continue; }
      if (c === '{') depth += 1;
      else if (c === '}') { depth -= 1; if (depth === 0) return j + 1; }
      j += 1;
    }
    return n;
  }
  function transformTemplate(start) {
    let j = start + 1;
    let result = '`';
    while (j < n) {
      const c = code[j];
      if (c === '\\') { result += code.slice(j, Math.min(n, j + 2)); j += 2; continue; }
      if (c === '`') { result += '`'; return { end: j + 1, text: result }; }
      if (c === '$' && code[j + 1] === '{') {
        const exprStart = j + 2;
        const exprEnd = findTemplateExpressionEnd(exprStart);
        const closed = exprEnd > exprStart && code[exprEnd - 1] === '}';
        const expr = closed ? code.slice(exprStart, exprEnd - 1) : code.slice(exprStart);
        result += '${' + rewriteJsImports(expr, baseUrl, endpoint, importState, siteToken) + (closed ? '}' : '');
        j = exprEnd;
        continue;
      }
      result += c;
      j += 1;
    }
    return { end: n, text: result };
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
        while (j < n) {
          const codePoint = code.charCodeAt(j);
          if (!((codePoint >= 65 && codePoint <= 90) || (codePoint >= 97 && codePoint <= 122))) break;
          j += 1;
        }
        return j;
      }
      j += 1;
    }
    return j;
  }
  function regexAllowed() {
    const prev = sig[sig.length - 1];
    if (!prev) return true;
    if (prev.type === 'word') return JS_REGEX_PRECEDING_WORDS.has(prev.value);
    if (prev.type === 'punct') return !(prev.value === ')' || prev.value === ']' || prev.value === '}' || prev.value === '++' || prev.value === '--');
    return false;
  }
  function escapeForQuote(value, quote) {
    return value.replace(/\\/g, '\\\\').replace(new RegExp(quote, 'g'), '\\' + quote);
  }
  // Find the end of the first argument of a dynamic import() call. This is used only for
  // non-literal specifiers: the expression is evaluated by the browser and then resolved
  // against the upstream module URL at runtime. Literal specifiers keep the existing direct
  // rewrite so import maps, comments and plain template text stay unchanged.
  // True when the current string literal is an argument of importScripts(...). Token history is
  // used so every literal argument is rewritten, while unrelated strings stay untouched.
  function inImportScriptsCall() {
    let depth = 0;
    for (let k = sig.length - 1; k >= 0; k--) {
      const tok = sig[k];
      if (tok.type !== 'punct') continue;
      if (tok.value === ')' || tok.value === ']' || tok.value === '}') { depth += 1; continue; }
      if (tok.value === '(' || tok.value === '[' || tok.value === '{') {
        if (depth === 0) {
          if (tok.value !== '(') return false;
          const before = sig[k - 1];
          return Boolean(before && before.type === 'word' && before.value === 'importScripts');
        }
        depth -= 1;
      }
    }
    return false;
  }
  function findDynamicImportArgEnd(start) {
    let depth = 0;
    let j = start;
    while (j < n) {
      const c = code[j];
      const d = code[j + 1];
      if (c === "'" || c === '"') { j = skipString(j); continue; }
      if (c === '`') { j = skipTemplateRaw(j); continue; }
      if (c === '/' && d === '/') { const nl = code.indexOf('\n', j + 2); j = nl === -1 ? n : nl; continue; }
      if (c === '/' && d === '*') { const close = code.indexOf('*/', j + 2); j = close === -1 ? n : close + 2; continue; }
      if (c === '/' && regexAllowedAt(j)) { j = skipRegex(j); continue; }
      if (c === '(' || c === '[' || c === '{') depth += 1;
      else if (c === ')' || c === ']' || c === '}') {
        if (depth === 0 && c === ')') return { index: j, delimiter: ')' };
        depth = Math.max(0, depth - 1);
      } else if (c === ',' && depth === 0) return { index: j, delimiter: ',' };
      j += 1;
    }
    return null;
  }
  function nextSignificantIndex(pos) {
    let j = pos;
    while (j < n) {
      const c = code[j];
      if (isJsWhitespaceChar(c)) { j += 1; continue; }
      if (c === '/' && code[j + 1] === '/') { const nl = code.indexOf('\n', j + 2); j = nl === -1 ? n : nl + 1; continue; }
      if (c === '/' && code[j + 1] === '*') { const close = code.indexOf('*/', j + 2); j = close === -1 ? n : close + 2; continue; }
      break;
    }
    return j;
  }
  // import(...) can also be a class or object literal method definition, for example
  // class Foo { import(e) { ... } static import(a, b) { ... } }. That is not a dynamic import
  // call and must stay byte-for-byte. A method definition's closing parameter parenthesis is
  // followed by the method body brace, while a dynamic import call is an expression.
  function isMethodDefinitionAt(openIndex) {
    let depth = 0;
    let j = openIndex;
    while (j < n) {
      const c = code[j];
      const d = code[j + 1];
      if (c === "'" || c === '"') { j = skipString(j); continue; }
      if (c === '`') { j = skipTemplateRaw(j); continue; }
      if (c === '/' && d === '/') { const nl = code.indexOf('\n', j + 2); j = nl === -1 ? n : nl; continue; }
      if (c === '/' && d === '*') { const close = code.indexOf('*/', j + 2); j = close === -1 ? n : close + 2; continue; }
      if (c === '/' && regexAllowedAt(j)) { j = skipRegex(j); continue; }
      if (c === '(') depth += 1;
      else if (c === ')') {
        depth -= 1;
        if (depth === 0) return code[nextSignificantIndex(j + 1)] === '{';
      }
      j += 1;
    }
    return false;
  }
  function rewriteDynamicImportExpression(expr) {
    importState.dynamicImport = true;
    return `${dynamicHelperName}((${rewriteJsImports(expr, baseUrl, endpoint, importState, siteToken)}), ${JSON.stringify(baseUrl)})`;
  }
  // A template literal with no expressions or escapes has a fixed string value, so it can use
  // the same direct proxy rewrite as a quoted specifier. Returns the index after the closing
  // backtick, or -1 when the template contains an expression or escape sequence.
  function scanPlainTemplate(start) {
    let j = start + 1;
    while (j < n) {
      const ch = code[j];
      if (ch === '\\') return -1;
      if (ch === '$' && code[j + 1] === '{') return -1;
      if (ch === '`') return j + 1;
      j += 1;
    }
    return -1;
  }

  const flush = (from, to) => { if (to > from) out.push(code.slice(from, to)); };
  let copyFrom = 0;
  let i = 0;
  while (i < n) {
    const c = code[i];
    const next = code[i + 1];
    if (isJsWhitespaceChar(c)) {
      let j = i + 1;
      while (j < n && isJsWhitespaceChar(code[j])) j += 1;
      i = j;
      continue;
    }
    if (c === '/' && next === '/') {
      let end = code.indexOf('\n', i + 2);
      if (end === -1) end = n;
      i = end;
      continue;
    }
    if (c === '/' && next === '*') {
      const close = code.indexOf('*/', i + 2);
      i = close === -1 ? n : close + 2;
      continue;
    }
    if (c === "'" || c === '"') {
      const end = skipString(i);
      const closed = end > i + 1 && code[end - 1] === c;
      const prev = sig[sig.length - 1];
      const prev2 = sig[sig.length - 2];
      const prev3 = sig[sig.length - 3];
      const staticImport = Boolean(prev && prev.type === 'word' && (prev.value === 'from' || prev.value === 'import')) || (hasImportScripts && inImportScriptsCall());
      const dynamicImport = Boolean(prev && prev.type === 'punct' && prev.value === '(' && prev2 && prev2.type === 'word' && prev2.value === 'import' && !(prev3 && prev3.type === 'punct' && prev3.value === '.'));
      if (closed && (staticImport || dynamicImport)) {
        const inner = code.slice(i + 1, end - 1);
        const rewritten = proxySpecifier(inner, baseUrl, endpoint, siteToken);
        if (rewritten !== inner) {
          flush(copyFrom, i);
          out.push(c + escapeForQuote(rewritten, c) + c);
          copyFrom = end;
        }
      }
      pushSig(JS_TOKEN_STRING);
      i = end;
      continue;
    }
    if (c === '`') {
      const plainEnd = scanPlainTemplate(i);
      if (plainEnd > 0) {
        const prev = sig[sig.length - 1];
        const prev2 = sig[sig.length - 2];
        const prev3 = sig[sig.length - 3];
        const dynamicImport = Boolean(prev && prev.type === 'punct' && prev.value === '(' && prev2 && prev2.type === 'word' && prev2.value === 'import' && !(prev3 && prev3.type === 'punct' && prev3.value === '.'));
        if (dynamicImport || (hasImportScripts && inImportScriptsCall())) {
          const inner = code.slice(i + 1, plainEnd - 1);
          const rewritten = proxySpecifier(inner, baseUrl, endpoint, siteToken);
          if (rewritten !== inner) {
            flush(copyFrom, i);
            out.push(JSON.stringify(rewritten));
            copyFrom = plainEnd;
            pushSig(JS_TOKEN_STRING);
            i = plainEnd;
            continue;
          }
        }
      }
      const tpl = transformTemplate(i);
      flush(copyFrom, i);
      out.push(tpl.text);
      copyFrom = tpl.end;
      pushSig(JS_TOKEN_TEMPLATE);
      i = tpl.end;
      continue;
    }
    if (c === '/' && regexAllowed()) {
      const end = skipRegex(i);
      pushSig(JS_TOKEN_REGEX);
      i = end;
      continue;
    }
    if (isJsIdentStartChar(c)) {
      let j = i + 1;
      while (j < n && isJsIdentPartChar(code[j])) j += 1;
      const word = code.slice(i, j);
      if (word === 'import') {
        const prevTok = sig[sig.length - 1];
        const isMember = Boolean(prevTok && prevTok.type === 'punct' && prevTok.value === '.');
        if (!isMember) {
          IMPORT_META_URL_RE.lastIndex = i;
          const metaMatch = IMPORT_META_URL_RE.exec(code);
          if (metaMatch) {
            flush(copyFrom, i);
            out.push(JSON.stringify(baseUrl));
            copyFrom = i + metaMatch[0].length;
            pushSig(JS_TOKEN_STRING);
            i = copyFrom;
            continue;
          }
        }
        // Dynamic import with a computed/non-literal specifier: route the evaluated value
        // through a tiny runtime helper because the final URL is not known while rewriting.
        if (!isMember) {
          let p = j;
          while (p < n && isJsWhitespaceChar(code[p])) p += 1;
          if (code[p] === '(') {
            let argStart = p + 1;
            while (argStart < n && isJsWhitespaceChar(code[argStart])) argStart += 1;
            const first = code[argStart];
            let simpleLiteral = false;
            if (first === "'" || first === '"') {
              const strEnd = skipString(argStart);
              const closed = strEnd > argStart + 1 && code[strEnd - 1] === first;
              let after = strEnd;
              while (after < n && isJsWhitespaceChar(code[after])) after += 1;
              simpleLiteral = closed && (code[after] === ')' || code[after] === ',');
            } else if (first === '`') {
              const tplEnd = scanPlainTemplate(argStart);
              if (tplEnd > 0) {
                let after = tplEnd;
                while (after < n && isJsWhitespaceChar(code[after])) after += 1;
                simpleLiteral = code[after] === ')' || code[after] === ',';
              }
            }
            if (!simpleLiteral && !isMethodDefinitionAt(p)) {
              const boundary = findDynamicImportArgEnd(argStart);
              if (boundary) {
                const expr = code.slice(argStart, boundary.index);
                flush(copyFrom, i);
                out.push('import(' + rewriteDynamicImportExpression(expr));
                // close the helper call; the import( call still needs exactly one ')'.
                pushSig(jsPunctToken(')'));
                if (boundary.delimiter === ')') {
                  out.push(')');
                  pushSig(jsPunctToken(')'));
                  i = boundary.index + 1;
                } else {
                  i = boundary.index;
                }
                copyFrom = i;
                continue;
              }
            }
          }
        }
      }
      pushSig(jsWordToken(word, hasImportScripts));
      i = j;
      continue;
    }
    if (isJsDigitChar(c) || (c === '.' && isJsDigitChar(next || ''))) {
      let j = i + 1;
      while (j < n) {
        const ch = code.charCodeAt(j);
        if (!((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 95 || ch === 46)) break;
        j += 1;
      }
      pushSig(JS_TOKEN_NUMBER);
      i = j;
      continue;
    }
    // Multi-character operators that matter for the regex-vs-division decision.
    if ((c === '+' || c === '-') && next === c) {
      pushSig(jsPunctToken(c + next));
      i += 2;
      continue;
    }
    if (c === '=' && next === '>') {
      pushSig(jsPunctToken('=>'));
      i += 2;
      continue;
    }
    pushSig(jsPunctToken(c));
    i += 1;
  }
  if (copyFrom < n) out.push(code.slice(copyFrom));
  return out.join('');
}

function dynamicImportHelper(endpoint, siteToken = '', tokenHost = '') {
  // Prepended only to JavaScript that actually contains a computed dynamic import.
  // Bare specifiers are left for the page's import map; relative/absolute URLs are resolved
  // against the upstream module URL and sent back through the proxy.
  const suffix = !siteToken ? "''" : (tokenHost
    ? `(String(u.hostname).replace(/[.]$/,'').toLowerCase()===${JSON.stringify(tokenHost)}?'&__ps='+${JSON.stringify(siteToken)}:'')`
    : `'&__ps='+${JSON.stringify(siteToken)}`);
  return `var ${DYNAMIC_IMPORT_HELPER}=function(s,b){try{if(s==null)return s;var v=String(s);if(!v||/^(?:#|data:|blob:|javascript:|about:|mailto:|tel:)/i.test(v))return v;if(v===${JSON.stringify(endpoint)}||v.indexOf(${JSON.stringify(endpoint)}+'?')===0)return v;try{var q=new URL(v);if(q.searchParams.get('url')&&/\\/(?:api\\/web|api\\/proxy)(?:\\/|$)/.test(q.pathname))return v;}catch(e2){}if(!/^(?:\\.{1,2}\\/|\\/|https?:)/i.test(v))return v;var u=new URL(v,b||self.location.href).href;return ${JSON.stringify(endpoint)}+'?url='+encodeURIComponent(u)+${suffix};}catch(e){return s;}};\n`;
}

// Insert a helper without breaking a leading "use strict" / "use asm" directive prologue.
function prependHelper(code, helper) {
  const text = String(code || '');
  const prologue = /^(\s*(?:(?:'use strict'|"use strict"|'use asm'|"use asm")\s*;?\s*)*)/.exec(text);
  const head = prologue ? prologue[1] : '';
  const rest = text.slice(head.length);
  return head + helper + rest;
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

function rewriteMetaRefresh(tag, content, baseHref, endpoint, siteToken = '', tokenHost = hostOfUrl(baseHref)) {
  const match = /^(\s*\d+(?:\.\d+)?\s*;\s*url\s*=\s*)(['"]?)(.*?)\2\s*$/i.exec(content);
  if (!match) return tag;
  const rawTarget = match[3].trim();
  if (shouldSkipUrl(rawTarget)) return tag;
  const abs = absolutize(baseHref, rawTarget);
  if (!abs) return tag;
  // The proxied URL contains no quotes or spaces, so it is safe without inner quotes inside the
  // content attribute and cannot break out of the attribute.
  const newContent = `${match[1].replace(/\s+$/, '')}${makeProxyUrl(endpoint, abs, siteToken, tokenHost, true)}`;
  return tag.replace(content, newContent);
}

const URL_ATTRS = 'href|src|action|poster|formaction|data-src|data-href|data-original|data-lazy-src|data-bg|data|cite|xlink:href|background|longdesc';
// One attribute regex handles quoted and unquoted values in a single pass instead of scanning
// every tag twice. Group 2/3 are quoted values (quote type preserved); group 4 is unquoted.
const URL_ATTR_RE = new RegExp(`(\\b(?:${URL_ATTRS})\\s*=\\s*)(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, 'gi');
const SRC_SET_RE = /(\b(?:srcset|imagesrcset|data-srcset|data-lazy-srcset)\s*=\s*)(["'])(.*?)\2/gi;
const STYLE_ATTR_RE = /(\bstyle\s*=\s*)(["'])(.*?)\2/gi;
// Cheap single-pass guard used before running the individual attribute regexes. Most HTML
// tags have no URL, srcset, style or integrity attributes at all.
const TAG_REWRITE_CHECK = new RegExp(`\\b(?:integrity|srcset|imagesrcset|data-srcset|data-lazy-srcset|style|${URL_ATTRS})\\s*=`, 'i');
const RAW_OPEN_TAG_RE = /<(script|style|textarea|title)\b/iy;
const RAW_CLOSE_RE_CACHE = Object.create(null);
function rawCloseRe(name) {
  return RAW_CLOSE_RE_CACHE[name] || (RAW_CLOSE_RE_CACHE[name] = new RegExp(`</${name}\\s*>`, 'i'));
}

function rewriteUrlValue(value, baseHref, endpoint, siteToken = '', tokenHost = hostOfUrl(baseHref), mirrorQuery = false) {
  if (shouldSkipUrl(value)) return value;
  const abs = absolutize(baseHref, value.trim());
  if (!abs) return value;
  return makeProxyUrl(endpoint, abs, siteToken, tokenHost, mirrorQuery);
}

function rewriteTag(tag, state, endpoint, finalUrl) {
  let out = tag;
  const tagNameMatch = /^<\s*([a-zA-Z0-9:-]+)/.exec(tag);
  const tagName = tagNameMatch ? tagNameMatch[1].toLowerCase() : '';

  // Tags with no attributes need no work, except forms (which always get action/hidden fields).
  if (tagName !== 'form' && tag.indexOf('=') === -1) return out;
  if (tagName === 'meta') {
    if (/\bhttp-equiv\s*=\s*["']?\s*content-security-policy/i.test(out)) return '';
    if (/\bhttp-equiv\s*=\s*["']?\s*refresh/i.test(out)) {
      const contentMatch = /\bcontent\s*=\s*(["'])(.*?)\1/i.exec(out);
      if (contentMatch) out = rewriteMetaRefresh(out, decodeEntities(contentMatch[2]), state.baseHref, endpoint, state.siteToken, state.tokenHost);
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
  if (tagName !== 'form' && !TAG_REWRITE_CHECK.test(out)) return out;

  // Remove subresource integrity (proxied content is modified). Upstream CSP meta tags were
  // handled above; keeping an origin-locked CSP would break every rewritten resource.
  if (out.indexOf('integrity') !== -1 || out.indexOf('INTEGRITY') !== -1) {
    out = out.replace(/\sintegrity\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
  }

  // srcset / imagesrcset parsing needs comma-aware rewriting. Attribute values may contain HTML
  // entities (for example &quot; in inline CSS or &amp; in query strings), so decode first and
  // re-escape when putting the value back into HTML.
  if (/srcset/i.test(out)) {
    out = out.replace(SRC_SET_RE, (match, prefix, quote, value) => {
      return `${prefix}${quote}${escapeAttr(rewriteSrcset(decodeEntities(value), state.baseHref, endpoint, state.siteToken, state.tokenHost))}${quote}`;
    });
  }
  if (/style\s*=/i.test(out)) {
    out = out.replace(STYLE_ATTR_RE, (match, prefix, quote, value) => {
      const decodedStyle = decodeEntities(value);
      if (!/url\(|@import/i.test(decodedStyle)) return match;
      return `${prefix}${quote}${escapeAttr(rewriteCss(decodedStyle, state.baseHref, endpoint, state.siteToken, state.tokenHost))}${quote}`;
    });
  }
  const rewriteUrlAttr = (match, prefix, dq, sq, uq) => {
    const value = dq !== undefined ? dq : sq !== undefined ? sq : uq;
    const decoded = decodeEntities(value);
    const attrMatch = /([a-zA-Z0-9:_-]+)/.exec(prefix);
    const attrName = attrMatch ? attrMatch[1].toLowerCase() : '';
    const mirrorQuery = tagName === 'iframe' || tagName === 'frame' || tagName === 'form' || (attrName === 'href' && (tagName === 'a' || tagName === 'area'));
    const rewritten = escapeAttr(rewriteUrlValue(decoded, state.baseHref, endpoint, state.siteToken, state.tokenHost, mirrorQuery));
    if (dq !== undefined) return `${prefix}"${rewritten}"`;
    if (sq !== undefined) return `${prefix}'${rewritten}'`;
    return `${prefix}${rewritten === value ? value : `"${rewritten}"`}`;
  };

  if (tagName === 'img' && !/\bcrossorigin\s*=/i.test(out)) {
    // Load proxied images in CORS mode so canvas/WebGL texture uploads are not tainted in the
    // sandboxed opaque-origin iframe. The proxy answers image requests with ACAO: *.
    out = out.replace(/^<\s*img/i, (m) => `${m} crossorigin="anonymous"`);
  }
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
    out = out.replace(URL_ATTR_RE, (match, prefix, dq, sq, uq) => {
      if (/^\s*action\s*=/i.test(prefix)) return match;
      return rewriteUrlAttr(match, prefix, dq, sq, uq);
    });
    if (method === 'post') {
      const actionAttr = `action="${escapeAttr(makeProxyUrl(endpoint, target, state.siteToken, state.tokenHost, true))}"`;
      if (/\baction\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i.test(out)) out = out.replace(/\baction\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, actionAttr);
      else out = out.replace(/^<form\b/i, `<form ${actionAttr}`);
      return out;
    }
    // GET forms replace the action query string, so carry the target + marker as hidden fields.
    const actionAttr = `action="${escapeAttr(endpoint)}"`;
    if (/\baction\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i.test(out)) out = out.replace(/\baction\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, actionAttr);
    else out = out.replace(/^<form\b/i, `<form ${actionAttr}`);
    return out.replace(/>$/, `><input type="hidden" name="url" value="${escapeAttr(target)}"><input type="hidden" name="__proxy_form" value="1">${state.siteToken ? `<input type="hidden" name="__ps" value="${escapeAttr(state.siteToken)}">` : ''}`);
  }

  out = out.replace(URL_ATTR_RE, rewriteUrlAttr);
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

function injectPerfMeta(html, metaTag) {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + metaTag + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return doctype[0] + metaTag + html.slice(doctype[0].length);
  return metaTag + html;
}

function rewriteHtml(html, finalUrl, endpoint, runtime = {}) {
  const timing = runtime.timing || null;
  const htmlStarted = performance.now();
  let nestedRewriteMs = 0;
  const state = { baseHref: finalUrl.href, siteToken: runtime.siteToken || '', tokenHost: hostOfUrl(finalUrl.href) };
  const baseTag = `<base href="${escapeAttr(finalUrl.href)}">`;
  const metaTags = [`<meta name="cm-proxy-final-url" content="${escapeAttr(finalUrl.href)}">`];
  if (state.siteToken) metaTags.push(`<meta name="cm-proxy-site" content="${escapeAttr(state.siteToken)}">`);
  if (runtime.sessions) metaTags.push('<meta name="cm-proxy-session" content="1">');
  if (Array.isArray(runtime.clientCookies) && runtime.clientCookies.length) metaTags.push(`<meta name="cm-proxy-cookies" content="${escapeAttr(JSON.stringify(runtime.clientCookies))}">`);
  if (runtime.realtimeEndpoint) metaTags.push(`<meta name="cm-proxy-realtime" content="${escapeAttr(runtime.realtimeEndpoint)}">`);
  if (runtime.realtimeAuthToken) metaTags.push(`<meta name="cm-proxy-realtime-auth" content="${escapeAttr(runtime.realtimeAuthToken)}">`);
  if (runtime.referrer) metaTags.push(`<meta name="cm-proxy-referrer" content="${escapeAttr(runtime.referrer)}">`);
  if (Array.isArray(runtime.iceServers) && runtime.iceServers.length) metaTags.push(`<meta name="cm-proxy-ice" content="${escapeAttr(JSON.stringify(runtime.iceServers))}">`);
  if (runtime.eme) metaTags.push('<meta name="cm-proxy-eme" content="1">');
  const shimTag = `<script src="${escapeAttr(endpoint)}?__proxy_shim=1" data-cm-proxy-shim="1"></script>`;
  // Idempotence: if a document already carries the proxy marker meta tag and shim script
  // (for example an already-proxied page fetched through the proxy again), do not inject a
  // duplicate shim. Other upstream pages that merely mention the attribute still get one shim.
  const alreadyShimmed = /<meta[^>]+name=["']cm-proxy-final-url["']/i.test(html) && /data-cm-proxy-shim/i.test(html);
  const injection = metaTags.join('') + baseTag + (alreadyShimmed ? '' : shimTag);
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
    RAW_OPEN_TAG_RE.lastIndex = lt;
    const rawMatch = RAW_OPEN_TAG_RE.exec(html);
    if (rawMatch) {
      const name = rawMatch[1].toLowerCase();
      const openEnd = findTagEnd(html, lt);
      if (openEnd === -1) { out.push(html.slice(lt)); break; }
      const rawOpenTag = html.slice(lt, openEnd);
      const openTag = rewriteTag(rawOpenTag, state, endpoint, finalUrl);
      const closeRe = rawCloseRe(name);
      const rest = html.slice(openEnd);
      const closeMatch = closeRe.exec(rest);
      const isImportMap = name === 'script' && /^<script\b[^>]*\btype\s*=\s*["']?importmap\b/i.test(rawOpenTag);
      if (isImportMap) {
        const mapContent = closeMatch ? rest.slice(0, closeMatch.index) : rest;
        out.push(openTag, rewriteImportMapScript(mapContent, { href: state.baseHref }, endpoint, state.siteToken, state.tokenHost));
        if (closeMatch) {
          out.push(rest.slice(closeMatch.index, closeMatch.index + closeMatch[0].length));
          i = openEnd + closeMatch.index + closeMatch[0].length;
        } else {
          i = n;
        }
        continue;
      }
      if (name === 'script') {
        // Inline JavaScript: rewrite import specifiers only (tokenizer-based, never blind text
        // replacement). Inline classic and module scripts both support dynamic import(), and
        // inline module scripts contain static imports that would otherwise resolve against the
        // upstream origin and bypass the proxy. Non-JavaScript script data (JSON, templates) is
        // left byte-for-byte.
        const typeMatch = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(rawOpenTag);
        const scriptType = String(typeMatch ? (typeMatch[1] ?? typeMatch[2] ?? typeMatch[3]) : '').trim().toLowerCase();
        const isJs = !scriptType || scriptType === 'module' || /^(?:text|application)\/(?:x-)?(?:java|ecma)script$/.test(scriptType);
        if (isJs) {
          const content = closeMatch ? rest.slice(0, closeMatch.index) : rest;
          const importState = { dynamicImport: false };
          const inlineJsStarted = performance.now();
          let rewritten = rewriteJsImports(content, state.baseHref, endpoint, importState, state.siteToken);
          if (importState.dynamicImport) rewritten = prependHelper(rewritten, dynamicImportHelper(endpoint, state.siteToken, state.tokenHost));
          if (timing) { const dur = performance.now() - inlineJsStarted; timing.jsRewriteMs += dur; nestedRewriteMs += dur; }
          out.push(openTag, rewritten);
          if (closeMatch) {
            out.push(rest.slice(closeMatch.index, closeMatch.index + closeMatch[0].length));
            i = openEnd + closeMatch.index + closeMatch[0].length;
          } else {
            i = n;
          }
          continue;
        }
      }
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
        const inlineCssStarted = performance.now();
        if (closeMatch) {
          out.push(rewriteCss(rest.slice(0, closeMatch.index), state.baseHref, endpoint, state.siteToken, state.tokenHost));
          out.push(rest.slice(closeMatch.index, closeMatch.index + closeMatch[0].length));
          i = openEnd + closeMatch.index + closeMatch[0].length;
        } else {
          out.push(rewriteCss(rest, state.baseHref, endpoint, state.siteToken, state.tokenHost));
          i = n;
        }
        if (timing) { const dur = performance.now() - inlineCssStarted; timing.cssRewriteMs += dur; nestedRewriteMs += dur; }
      }
      continue;
    }
    const tagEnd = findTagEnd(html, lt);
    if (tagEnd === -1) { out.push(html.slice(lt)); break; }
    let tag = rewriteTag(html.slice(lt, tagEnd), state, endpoint, finalUrl);
    if (!injected) {
      const lowerTag = /^<\s*([a-z0-9:-]+)/i.exec(tag);
      const tagName = lowerTag ? lowerTag[1].toLowerCase() : '';
      if (tagName === 'head') tag = tag + injection, injected = true;
      else if (tagName && tagName !== 'html') tag = injection + tag, injected = true;
    }
    out.push(tag);
    i = tagEnd;
  }
  if (!injected) out.push(injection);
  if (timing) timing.htmlParseMs += Math.max(0, performance.now() - htmlStarted - nestedRewriteMs);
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
  function metaContent(name){
    try { var el = document.querySelector('meta[name="' + name + '"]'); return el ? el.getAttribute('content') : ''; } catch(e){ return ''; }
  }
  var siteToken = metaContent('cm-proxy-site');
  var sessionEnabled = metaContent('cm-proxy-session') === '1';
  var realtimeEndpoint = metaContent('cm-proxy-realtime');
  var realtimeAuthToken = metaContent('cm-proxy-realtime-auth');
  var iceServers = [];
  try { var rawIce = metaContent('cm-proxy-ice'); if (rawIce) { var parsedIce = JSON.parse(rawIce); if (Array.isArray(parsedIce)) iceServers = parsedIce; } } catch(e){}
  var clientCookieState = Object.create(null);
  try { var rawCookies = metaContent('cm-proxy-cookies'); if (rawCookies) { var parsedCookies = JSON.parse(rawCookies); if (Array.isArray(parsedCookies)) parsedCookies.forEach(function(c){ if (c && c.name) clientCookieState[String(c.name)] = String(c.value == null ? '' : c.value); }); } } catch(e){}
  var proxyPerf = null;
  try { var rawPerf = metaContent('cm-proxy-perf'); if (rawPerf) { var parsedPerf = JSON.parse(rawPerf); if (parsedPerf && typeof parsedPerf === 'object') proxyPerf = parsedPerf; } } catch(e){}
  try {
    var proxyReferrer = metaContent('cm-proxy-referrer');
    if (proxyReferrer) {
      try {
        Object.defineProperty(document, 'referrer', { configurable: true, get: function(){ return proxyReferrer; } });
      } catch(e){}
    }
  } catch(e){}
  var firstRenderMs = null;
  var virtualUrl = finalUrlMeta || initialBase;
  // Sandboxed pages have an opaque origin, so reading window.parent.history throws. Expose
  // a narrow parent facade that delegates to this page while its own .parent chain ends at
  // the real top window. This keeps history access working and lets parent-walking scripts
  // (consent-management locators, widgets) terminate. The real proxy host page stays
  // cross-origin and protected.
  function makeParentFacade(){
    var target = {};
    var realTop = null;
    try { realTop = window.top; } catch(e){}
    function getProp(prop){
      if (prop === 'parent' || prop === 'top') return realTop || window;
      if (prop === 'self' || prop === 'window' || prop === 'frames' || prop === 'globalThis') return window;
      if (prop === 'history') return window.history;
      if (prop === 'location') return window.location;
      if (prop === 'document') return window.document;
      if (prop === 'postMessage') return function(){
        try {
          var targetParent = (realParent && realParent !== window) ? realParent : window;
          return targetParent.postMessage.apply(targetParent, arguments);
        } catch(e){}
      };
      if (prop === Symbol.toStringTag) return 'Window';
      var value;
      try { value = window[prop]; } catch(e) { return undefined; }
      if (typeof value === 'function') { try { return value.bind(window); } catch(e) { return value; } }
      return value;
    }
    if (typeof Proxy !== 'undefined') {
      return new Proxy(target, {
        get: function(t, prop){ return getProp(prop); },
        set: function(t, prop, value){ try { window[prop] = value; } catch(e){} return true; },
        has: function(t, prop){ try { return prop in window; } catch(e){ return false; } },
        ownKeys: function(){ try { return Reflect.ownKeys(window); } catch(e){ return []; } },
        getOwnPropertyDescriptor: function(t, prop){
          try {
            var d = Object.getOwnPropertyDescriptor(window, prop);
            if (d) { d.configurable = true; }
            return d;
          } catch(e){ return undefined; }
        }
      });
    }
    var fallback = { history: window.history, location: window.location, document: window.document, parent: realTop || window, top: realTop || window };
    try { fallback.postMessage = function(){ return window.postMessage.apply(window, arguments); }; } catch(e){}
    return fallback;
  }
  try { Object.defineProperty(window, 'parent', { configurable: true, get: function(){ return (window.__cmProxyParentFacade || (window.__cmProxyParentFacade = makeParentFacade())); } }); } catch(e){}
  function base(){ return document.baseURI || initialBase; }
  function abs(v){ try { return new URL(String(v), base()).href; } catch(e){ return null; } }
  function absPage(v){ try { return new URL(String(v), pageUrl() || base()).href; } catch(e){ return null; } }
  function syncBase(url){
    try {
      if (!url) return;
      var baseEl = document.querySelector('base');
      if (baseEl) baseEl.setAttribute('href', url);
    } catch(e){}
  }
  function notify(message){
    try {
      if (!realParent || realParent === window) return;
      realParent.postMessage(message, '*');
    } catch(e){}
  }
  var reportedErrors = 0;
  function reportProxyError(message, source, line){
    if (reportedErrors >= 12) return;
    reportedErrors += 1;
    notify({ source: 'cm-proxy', type: 'cm-proxy-error', message: String(message || 'Script error').slice(0, 500), source: String(source || '').slice(0, 300), line: Number(line) || 0 });
  }
  function pageUrl(){
    var current = virtualUrl || finalUrlMeta;
    if (current) return current;
    try { return unproxify(location.href) || base(); } catch(e){ return base(); }
  }
  function setVirtualUrl(url, replace){
    virtualUrl = url;
    syncBase(url);
    try { if (metaEl) metaEl.setAttribute('content', url); } catch(e){}
    notify({ source: 'cm-proxy', type: 'cm-proxy-url', url: url, replace: Boolean(replace) });
  }
  function notifyUrl(){
    var u = pageUrl();
    if (u && /^https?:/i.test(u)) notify({ source: 'cm-proxy', type: 'cm-proxy-url', url: u });
  }
  function isProxied(u){ return u === endpoint || u.indexOf(endpoint + '?') === 0 || u.indexOf(endpoint + '&') === 0; }
  // Some scripts build URLs from location.pathname + location.search or pass location.href back
  // into history/fetch. In the opaque sandbox those read the proxy endpoint (/api/web?url=...),
  // so recognize proxy-shaped values and recover the real upstream URL before rewriting again.
  function unwrapCurrentProxyUrl(v){
    try {
      if (v == null) return '';
      var s = String(v);
      if (!s) return '';
      var locPath = '';
      try { locPath = location.pathname || ''; } catch(e){}
      if (!locPath) return '';
      var locOrigin = '';
      try { locOrigin = location.origin || ''; } catch(e){}
      var locHref = '';
      try { locHref = location.href || ''; } catch(e){}
      var candidate = null;
      if (s === locHref || s.indexOf(locPath + '?') === 0 || s.indexOf(locPath + '&') === 0) {
        candidate = new URL(s, locOrigin || location.href);
      } else if (s.slice(0, 7) === 'http://' || s.slice(0, 8) === 'https://' || s.slice(0, 2) === '//') {
        candidate = new URL(s.slice(0, 2) === '//' ? 'http:' + s : s);
      }
      if (!candidate || candidate.pathname !== locPath) return '';
      var original = candidate.searchParams ? candidate.searchParams.get('url') : '';
      if (!original || (original.slice(0, 7) !== 'http://' && original.slice(0, 8) !== 'https://')) return '';
      var upOrigin = '';
      try { upOrigin = new URL(pageUrl() || base()).origin; } catch(e){}
      if (candidate.origin !== location.origin && candidate.origin !== upOrigin) return '';
      return original;
    } catch(e){ return ''; }
  }
  function unproxify(v){
    try {
      var s = String(v);
      if (isProxied(s)) { var parsed = new URL(s, location.href); var original = parsed.searchParams.get('url'); if (original) return original; }
      var unwrapped = unwrapCurrentProxyUrl(s);
      if (unwrapped) return unwrapped;
    } catch(e){}
    return v;
  }
  function upstreamOrigin(){
    try {
      var p = pageUrl();
      if (p) return new URL(p).origin;
    } catch(e){}
    return null;
  }
  // Some scripts build URLs with new URL('/path', location.origin || location.href). Inside the
  // proxy iframe location points at the proxy host, so remap absolute proxy-origin URLs to the
  // upstream origin before proxying them.
  function remapProxyOrigin(s){
    try {
      var t = s.trim ? s.trim() : s;
      if (!(t.indexOf('http://') === 0 || t.indexOf('https://') === 0 || t.indexOf('//') === 0)) return s;
      var u = new URL(s, location.href);
      if (u.origin === location.origin && !isProxied(u.href) && u.pathname !== location.pathname) {
        var up = upstreamOrigin();
        if (up) return up + u.pathname + u.search + u.hash;
      }
    } catch(e){}
    return s;
  }
  function mirroredSearchParams(absUrl){
    try {
      var q = new URL(absUrl).searchParams;
      if (!q || typeof q.forEach !== 'function') return '';
      var out = '';
      q.forEach(function(value, key){
        var lk = String(key).toLowerCase();
        if (!key || lk === 'url' || lk === 'health' || lk === '__ps' || lk === '__ws' || lk === '__ref' || lk.indexOf('__proxy') === 0 || lk.indexOf('__pw_') === 0) return;
        var piece = '&' + encodeURIComponent(key) + (value === '' ? '' : '=' + encodeURIComponent(value));
        if (out.length + piece.length <= 4096) out += piece;
      });
      return out;
    } catch(e){ return ''; }
  }
  function proxify(v, withRef){
    if (v == null) return v;
    var s = String(v);
    if (!s || /^(#|data:|blob:|javascript:|mailto:|tel:|about:|vbscript:)/i.test(s)) return v;
    var proxyShaped = unwrapCurrentProxyUrl(s);
    if (proxyShaped) {
      var locPath0 = '';
      try { locPath0 = location.pathname || ''; } catch(e){}
      if (s === location.href || isProxied(s)) return s;
      if (locPath0 && s.indexOf(locPath0 + '?') === 0) return (location.origin || '') + s;
      return endpoint + '?url=' + encodeURIComponent(proxyShaped);
    }
    s = remapProxyOrigin(s);
    var a = abs(s);
    if (!a || !/^https?:/i.test(a)) return v;
    if (isProxied(a)) return v;
    var tokenSuffix = '';
    if (siteToken) {
      try {
        var targetHost = new URL(a).hostname.replace(/[.]$/, '').toLowerCase();
        var pageHost = new URL(pageUrl() || location.href).hostname.replace(/[.]$/, '').toLowerCase();
        if (targetHost && targetHost === pageHost) tokenSuffix = '&__ps=' + encodeURIComponent(siteToken);
      } catch(e){}
    }
    var refSuffix = '';
    if (withRef) {
      try {
        var pageOrigin = new URL(pageUrl() || location.href).origin;
        var targetOrigin = new URL(a).origin;
        if (pageOrigin && targetOrigin && pageOrigin !== targetOrigin) refSuffix = '&__ref=' + encodeURIComponent(pageOrigin + '/');
      } catch(e){}
    }
    return endpoint + '?url=' + encodeURIComponent(a) + tokenSuffix + refSuffix + mirroredSearchParams(a);
  }
  function rewriteSrcsetValue(value, withRef){
    var text = String(value == null ? '' : value);
    var candidates = [];
    var len = text.length;
    var i = 0;
    function isSpaceChar(ch){ var c = ch.charCodeAt(0); return c === 32 || c === 9 || c === 13 || c === 10 || c === 12; }
    while (i < len) {
      while (i < len && (isSpaceChar(text.charAt(i)) || text.charAt(i) === ',')) i++;
      if (i >= len) break;
      var start = i;
      while (i < len && !isSpaceChar(text.charAt(i))) i++;
      var url = text.slice(start, i);
      var descriptor = '';
      if (url.charAt(url.length - 1) === ',') {
        while (url.charAt(url.length - 1) === ',') url = url.slice(0, -1);
      } else {
        while (i < len && isSpaceChar(text.charAt(i))) i++;
        var descStart = i;
        var depth = 0;
        while (i < len) {
          var ch = text.charAt(i);
          if (ch === '(') depth++;
          else if (ch === ')' && depth > 0) depth--;
          else if (ch === ',' && depth === 0) break;
          i++;
        }
        descriptor = text.slice(descStart, i).replace(/ +/g, ' ').trim();
        if (i < len && text.charAt(i) === ',') i++;
      }
      if (!url) continue;
      var finalUrl = url;
      try { if (!/^(#|data:|blob:|javascript:|mailto:|tel:|about:|vbscript:)/i.test(url)) finalUrl = proxify(url, withRef); } catch(e){}
      candidates.push(finalUrl + (descriptor ? ' ' + descriptor : ''));
    }
    return candidates.join(', ');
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
  // Web Locks are denied in opaque origins. A same-page queue keeps lock-based player code
  // working while still serialising callbacks; it is not shared across tabs.
  try {
    if (String(window.origin) === 'null') {
      var lockTails = Object.create(null);
      var locksMock = {
        request: function(name, options, callback){
          if (typeof options === 'function') { callback = options; options = {}; }
          var opts = options || {};
          var key = String(name);
          if (opts.ifAvailable && lockTails[key]) {
            return Promise.resolve(callback ? callback(null) : undefined);
          }
          var prev = lockTails[key] || Promise.resolve();
          var run = prev.catch(function(){}).then(function(){
            if (opts.signal && opts.signal.aborted) throw new DOMException('The lock request was aborted.', 'AbortError');
            var lock = { name: key, mode: opts.mode || 'exclusive' };
            return callback ? callback(lock) : undefined;
          });
          lockTails[key] = run.catch(function(){});
          return run;
        },
        query: function(){ return Promise.resolve({ held: [], pending: [] }); }
      };
      try { Object.defineProperty(navigator, 'locks', { configurable: true, get: function(){ return locksMock; } }); } catch(e){}
    }
  } catch(e){}
  function syncClientCookie(raw){
    if (!sessionEnabled || !siteToken) return;
    try {
      var syncUrl = endpoint + '?__proxy_cookie=1';
      var init = { method: 'POST', credentials: 'include', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-CM-Proxy-Site': siteToken, 'Accept': 'application/json' }, body: JSON.stringify({ url: pageUrl(), cookie: String(raw) }) };
      var fn = nativeFetchForShim || window.fetch;
      if (typeof fn === 'function') fn.call(window, syncUrl, init);
    } catch(e){}
  }
  var nativeFetchForShim = window.fetch ? window.fetch.bind(window) : null;
  try {
    var proxyCookie = {
      get: function(){ return Object.keys(clientCookieState).map(function(k){ return k + '=' + clientCookieState[k]; }).join('; '); },
      set: function(v){ try { var first = String(v).split(';')[0]; var idx = first.indexOf('='); if (idx > 0) { var cname = first.slice(0, idx).trim(); var cval = first.slice(idx + 1).trim(); if (cval === '' || /;\s*max-age\s*=\s*0/i.test(String(v))) delete clientCookieState[cname]; else clientCookieState[cname] = cval; } syncClientCookie(v); } catch(e){} },
      configurable: true
    };
    try { void document.cookie; } catch(e){ try { Object.defineProperty(document, 'cookie', proxyCookie); } catch(e2){} }
  } catch(e){}

  // Sandboxed opaque-origin documents cannot read a nested about:blank iframe's history
  // (every nested frame gets its own opaque origin). Some real sites (for example YouTube)
  // create a hidden about:blank iframe only to find a working history.pushState/replaceState
  // object. For that narrow case return the page's own history; real navigations and iframes
  // keep their native contentWindow.
  try {
    if (window.HTMLIFrameElement && HTMLIFrameElement.prototype) {
      var iframeWinDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
      if (iframeWinDesc && typeof iframeWinDesc.get === 'function') {
        Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
          configurable: true,
          enumerable: iframeWinDesc.enumerable,
          get: function(){
            var nativeWin = iframeWinDesc.get.call(this);
            if (!nativeWin) return nativeWin;
            var blank = false;
            try {
              var src = this.getAttribute && (this.getAttribute('src') || '');
              blank = !src || src === 'about:blank' || (this.hasAttribute && this.hasAttribute('srcdoc'));
            } catch(e){}
            if (!blank) return nativeWin;
            try { void nativeWin.history; return nativeWin; } catch(e){}
            try {
              if (!this.__cmProxyBlankWindow) {
                this.__cmProxyBlankWindow = {
                  history: window.history, location: window.location, self: window, window: window,
                  parent: window, top: window, opener: null, closed: false, name: '',
                  postMessage: function(){ try { return window.postMessage.apply(window, arguments); } catch(e){} },
                  addEventListener: function(){ try { return window.addEventListener.apply(window, arguments); } catch(e){} },
                  removeEventListener: function(){ try { return window.removeEventListener.apply(window, arguments); } catch(e){} }
                };
              }
              return this.__cmProxyBlankWindow;
            } catch(e2){ return nativeWin; }
          }
        });
      }
    }
  } catch(e){}

  // Site code often reads its own query string through new URLSearchParams(location.search).
  // The proxy URL also carries url= and __ps=, so give that constructor the upstream search.
  try {
    var NativeURLSearchParams = window.URLSearchParams;
    if (typeof NativeURLSearchParams === 'function') {
      var WrappedURLSearchParams = function URLSearchParams(init){
        try {
          if (typeof init === 'string' && init && init === location.search) {
            var upstream = pageUrl();
            if (upstream) {
              var upstreamSearch = new URL(upstream).search;
              if (upstreamSearch.charAt(0) === '?') upstreamSearch = upstreamSearch.slice(1);
              init = upstreamSearch;
            }
          }
        } catch(e){}
        return new NativeURLSearchParams(init);
      };
      WrappedURLSearchParams.prototype = NativeURLSearchParams.prototype;
      try { Object.defineProperty(WrappedURLSearchParams, 'name', { value: 'URLSearchParams' }); } catch(e){}
      window.URLSearchParams = WrappedURLSearchParams;
    }
  } catch(e){}

  // Dynamic network requests: fetch, XMLHttpRequest, sendBeacon, Worker and EventSource.
  // Workers load through a tiny same-origin wrapper worker that patches relative fetch,
  // XMLHttpRequest, importScripts, nested Worker and WebSocket calls before importing the real
  // worker script. This keeps worker-relative URLs working inside the opaque-origin sandbox.
  function toUpstreamAbsolute(value){
    try {
      if (typeof URL !== 'undefined' && value instanceof URL) value = value.href;
      var s = String(value == null ? '' : value);
      if (!s || /^(#|data:|blob:|javascript:|about:|mailto:|tel:)/i.test(s)) return '';
      if (isProxied(s)) { var p = new URL(s, location.href); var original = p.searchParams.get('url'); if (original) s = original; }
      var u = new URL(s, pageUrl() || base());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.href;
    } catch(e){ return ''; }
  }
  function workerProxyUrl(url, options){
    try {
      var abs = toUpstreamAbsolute(url);
      if (!abs) return url;
      var extra = '';
      if (siteToken) {
        try {
          var wTargetHost = new URL(abs).hostname.replace(/[.]$/, '').toLowerCase();
          var wPageHost = new URL(pageUrl() || base()).hostname.replace(/[.]$/, '').toLowerCase();
          if (wTargetHost && wTargetHost === wPageHost) extra = '&__ps=' + encodeURIComponent(siteToken);
        } catch(e2){}
      }
      if (realtimeEndpoint) extra += '&__ws=' + encodeURIComponent(realtimeEndpoint);
      if (options && options.type === 'module') extra += '&__pw_module=1';
      return endpoint + '?__proxy_worker=1&url=' + encodeURIComponent(abs) + extra;
    } catch(e){ return url; }
  }
  function workerBootstrapUrl(mappedUrl, options){
    try {
      if (typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return mappedUrl;
      var moduleMode = Boolean(options && options.type === 'module');
      var bootstrap = moduleMode ? 'import ' + JSON.stringify(mappedUrl) + ';' : 'importScripts(' + JSON.stringify(mappedUrl) + ');';
      return URL.createObjectURL(new Blob([bootstrap], { type: 'text/javascript' }));
    } catch(e){ return mappedUrl; }
  }
  if (window.Worker) {
    var NativeWorker = window.Worker;
    try {
      var ProxiedWorker = function Worker(url, options){
        var mappedWorkerUrl = url;
        try { mappedWorkerUrl = workerProxyUrl(url, options); } catch(e){}
        // A sandboxed page has an opaque origin, so it cannot load a Worker script directly
        // from the proxy HTTP origin. A blob bootstrap keeps the worker same-origin and
        // importScripts()/import() loads the wrapped script with the proxy CORS headers.
        var targetUrl = mappedWorkerUrl;
        var blobUrl = '';
        if (mappedWorkerUrl !== url) {
          try {
            var candidate = workerBootstrapUrl(mappedWorkerUrl, options);
            if (candidate !== mappedWorkerUrl) { targetUrl = candidate; blobUrl = candidate; }
          } catch(e){}
        }
        var worker;
        try { worker = new NativeWorker(targetUrl, options); }
        finally { if (blobUrl) setTimeout(function(){ try { URL.revokeObjectURL(blobUrl); } catch(e){} }, 60000); }
        return worker;
      };
      ProxiedWorker.prototype = NativeWorker.prototype;
      try { ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function(k){ if (k in NativeWorker) try { Object.defineProperty(ProxiedWorker, k, { value: NativeWorker[k] }); } catch(e){} }); } catch(e){}
      window.Worker = ProxiedWorker;
    } catch(e){}
  }
  if (window.SharedWorker) {
    var NativeSharedWorker = window.SharedWorker;
    try {
      var ProxiedSharedWorker = function SharedWorker(url, options){
        var mappedSharedUrl = url;
        try { mappedSharedUrl = workerProxyUrl(url, options); } catch(e){}
        return new NativeSharedWorker(mappedSharedUrl, options);
      };
      ProxiedSharedWorker.prototype = NativeSharedWorker.prototype;
      window.SharedWorker = ProxiedSharedWorker;
    } catch(e){}
  }
  if (window.EventSource) {
    var NativeEventSource = window.EventSource;
    try {
      var ProxiedEventSource = function EventSource(url, config){
        var mappedEventUrl = url;
        try { if (typeof url === 'string' || (typeof URL !== 'undefined' && url instanceof URL)) mappedEventUrl = proxify(url); } catch(e){}
        return new NativeEventSource(mappedEventUrl, config);
      };
      ProxiedEventSource.prototype = NativeEventSource.prototype;
      window.EventSource = ProxiedEventSource;
    } catch(e){}
  }
  // WebSockets are relayed by a long-running gateway (never by short-lived serverless functions).
  // ws:// and wss:// upstream URLs are mapped to the configured gateway endpoint; frames remain
  // end-to-end WebSocket frames and are not inspected or simulated.
  if (window.WebSocket && realtimeEndpoint) {
    var NativeWebSocket = window.WebSocket;
    try {
      var ProxiedWebSocket = function WebSocket(url, protocols){
        var target = url;
        try {
          var wsUrl = new URL(String(url), pageUrl() || base());
          if (wsUrl.protocol === 'ws:' || wsUrl.protocol === 'wss:') {
            var pageHost = '';
            try { pageHost = new URL(pageUrl()).hostname; } catch(e2){}
            target = realtimeEndpoint + (realtimeEndpoint.indexOf('?') === -1 ? '?' : '&') + 'url=' + encodeURIComponent(wsUrl.href) + '&__ph=' + encodeURIComponent(pageHost) + (realtimeAuthToken ? '&__auth=' + encodeURIComponent(realtimeAuthToken) : '') + (siteToken ? '&__ps=' + encodeURIComponent(siteToken) : '');
          }
        } catch(e){}
        if (protocols !== undefined) return new NativeWebSocket(target, protocols);
        return new NativeWebSocket(target);
      };
      ProxiedWebSocket.prototype = NativeWebSocket.prototype;
      ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function(k){ try { Object.defineProperty(ProxiedWebSocket, k, { value: NativeWebSocket[k] }); } catch(e){} });
      window.WebSocket = ProxiedWebSocket;
    } catch(e){}
  }
  // WebRTC media and data channels run in the browser. The proxy supplies ICE servers (STUN and,
  // when configured on the gateway, TURN relay credentials). It never inspects or carries media.
  if (window.RTCPeerConnection && iceServers.length) {
    var NativeRTCPeerConnection = window.RTCPeerConnection;
    try {
      var ProxiedRTCPeerConnection = function RTCPeerConnection(config){
        var next = config && typeof config === 'object' ? Object.assign({}, config) : {};
        var existing = Array.isArray(next.iceServers) ? next.iceServers.slice() : [];
        var seen = Object.create(null);
        var merged = [];
        existing.concat(iceServers).forEach(function(server){
          var key = JSON.stringify(server);
          if (!seen[key]) { seen[key] = true; merged.push(server); }
        });
        if (merged.length) next.iceServers = merged;
        return new NativeRTCPeerConnection(next);
      };
      ProxiedRTCPeerConnection.prototype = NativeRTCPeerConnection.prototype;
      try { Object.setPrototypeOf(ProxiedRTCPeerConnection, NativeRTCPeerConnection); } catch(e){}
      window.RTCPeerConnection = ProxiedRTCPeerConnection;
    } catch(e){}
  }
  if (window.fetch) {
    var nativeFetch = window.fetch;
    function mapRequestInput(input, init){
      try {
        if (typeof input === 'string' || (typeof URL !== 'undefined' && input instanceof URL)) {
          var mappedString = input instanceof URL ? proxify(input.href) : proxify(String(input));
          return { input: mappedString, init: init };
        }
        if (input && typeof input.url === 'string' && typeof Request !== 'undefined') {
          var mapped = proxify(input.url);
          if (mapped !== input.url) {
            var opts = {};
            var keys = ['method','headers','mode','credentials','cache','redirect','referrer','referrerPolicy','integrity','keepalive','signal'];
            for (var k = 0; k < keys.length; k++) {
              try { var val = input[keys[k]]; if (val !== undefined) opts[keys[k]] = val; } catch(e){}
            }
            try { if (input.body !== null && input.body !== undefined) { opts.body = input.body; try { opts.duplex = 'half'; } catch(e){} } } catch(e){}
            if (init && typeof init === 'object') { for (var key in init) { if (Object.prototype.hasOwnProperty.call(init, key)) opts[key] = init[key]; } }
            // In the sandboxed page the proxy URL is cross-origin, so a same-origin request
            // mode would be rejected before it reaches the proxy.
            if (opts.mode === 'same-origin') opts.mode = 'cors';
            try { return { input: new Request(mapped, opts), init: undefined }; } catch(e) { return { input: mapped, init: init }; }
          }
        }
      } catch(e){}
      return { input: input, init: init };
    }
    function isStreamBody(body){
      return Boolean(body && typeof ReadableStream !== 'undefined' && body instanceof ReadableStream);
    }
    function bufferedFetch(self, input, init){
      var mappedUrl = typeof input === 'string' ? input : (input && input.url) || '';
      var withCreds = sessionEnabled && isProxied(mappedUrl);
      if (input && typeof input !== 'string' && typeof Request !== 'undefined') {
        var needsBuffer = false;
        try { needsBuffer = Boolean(input.body && !input.bodyUsed); } catch(e){}
        var fixSameOriginMode = false;
        try { fixSameOriginMode = input.mode === 'same-origin'; } catch(e){}
        if (needsBuffer || fixSameOriginMode) {
          var finishRequest = function(buf){
            var reqInit = {};
            if (needsBuffer) { try { if (input.body !== null && input.body !== undefined) reqInit.body = buf; } catch(e){} }
            if (withCreds) reqInit.credentials = 'include';
            if (fixSameOriginMode) reqInit.mode = 'cors';
            return nativeFetch.call(self, new Request(input, reqInit));
          };
          // Streaming uploads from an opaque-origin page hit a Chromium HTTP/1.1 stream-upload
          // quirk on the local proxy connection. Buffer the (usually small) request body first.
          if (needsBuffer) return input.clone().arrayBuffer().then(finishRequest);
          return finishRequest();
        }
        if (withCreds) {
          try { return nativeFetch.call(self, new Request(input, { credentials: 'include' })); } catch(e){}
        }
      }
      if (init && typeof init === 'object' && isStreamBody(init.body)) {
        var copy = {};
        for (var key in init) { if (Object.prototype.hasOwnProperty.call(init, key)) copy[key] = init[key]; }
        delete copy.duplex;
        var stream = init.body;
        return new Response(stream).arrayBuffer().then(function(buffer){
          copy.body = buffer;
          if (withCreds) copy.credentials = 'include';
          if (copy.mode === 'same-origin') copy.mode = 'cors';
          return nativeFetch.call(self, input, copy);
        });
      }
      var nextInit = init;
      if (init && (withCreds || init.mode === 'same-origin')) {
        nextInit = {};
        for (var ik in init) { if (Object.prototype.hasOwnProperty.call(init, ik)) nextInit[ik] = init[ik]; }
        if (withCreds) nextInit.credentials = 'include';
        if (nextInit.mode === 'same-origin') nextInit.mode = 'cors';
      } else if (withCreds) {
        nextInit = { credentials: 'include' };
      }
      return nextInit === undefined ? nativeFetch.call(self, input) : nativeFetch.call(self, input, nextInit);
    }
    window.fetch = function(input, init){
      var mapped = mapRequestInput(input, init);
      return bufferedFetch(this, mapped.input, mapped.init);
    };
  }
  if (window.XMLHttpRequest && XMLHttpRequest.prototype && XMLHttpRequest.prototype.open) {
    var nativeOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url){
      var args = Array.prototype.slice.call(arguments);
      if (typeof url === 'string') args[1] = proxify(url);
      try { if (sessionEnabled && isProxied(args[1])) this.withCredentials = true; } catch(e){}
      return nativeOpen.apply(this, args);
    };
  }
  if (navigator.sendBeacon) {
    var nativeBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function(url, data){ try { url = proxify(url); } catch(e){} return nativeBeacon(url, data); };
  }
  if (window.open) {
    var nativeWindowOpen = window.open;
    window.open = function(url){ try { if (typeof url === 'string') url = proxify(url, true); } catch(e){} return nativeWindowOpen.apply(window, arguments.length ? [url].concat(Array.prototype.slice.call(arguments, 1)) : arguments); };
  }

  // Dynamic DOM URLs (img.src = '/x.png' etc.) resolve against the upstream base, which would
  // bypass the proxy; route property/attribute assignments through it instead.
  function hookProp(ctorName, prop, withRef, transform, keepProxiedGetter){
    try {
      var C = window[ctorName];
      if (!C || !C.prototype) return;
      var d = Object.getOwnPropertyDescriptor(C.prototype, prop);
      if (!d || !d.set) return;
      Object.defineProperty(C.prototype, prop, {
        configurable: true,
        enumerable: d.enumerable,
        get: function(){ var v = d.get.call(this); try { return keepProxiedGetter ? v : unproxify(v); } catch(e){ return v; } },
        set: function(v){ var mapped = v; try { mapped = transform ? transform.call(this, v) : proxify(v, withRef); } catch(e){} return d.set.call(this, mapped); }
      });
    } catch(e){}
  }
  // Proxied images are served with Access-Control-Allow-Origin: *, so load them in CORS mode.
  // An opaque-origin sandbox frame otherwise marks canvas/WebGL textures as cross-origin tainted
  // (texSubImage2D SecurityError in Three.js games).
  function prepareCorsImage(el){
    try {
      if (el && el.crossOrigin !== 'anonymous') { el.crossOrigin = 'anonymous'; }
    } catch(e){}
  }
  hookProp('HTMLImageElement', 'src', false, function(v){ prepareCorsImage(this); return proxify(v, false); });
  hookProp('HTMLImageElement', 'srcset', false, function(v){ prepareCorsImage(this); return rewriteSrcsetValue(v); });
  hookProp('HTMLScriptElement', 'src');
  hookProp('HTMLLinkElement', 'href');
  hookProp('HTMLLinkElement', 'imageSrcset', false, function(v){ return rewriteSrcsetValue(v); });
  hookProp('HTMLIFrameElement', 'src', true);
  hookProp('HTMLSourceElement', 'src');
  hookProp('HTMLSourceElement', 'srcset', false, function(v){ return rewriteSrcsetValue(v); });
  hookProp('HTMLMediaElement', 'src');
  hookProp('HTMLTrackElement', 'src');
  hookProp('HTMLVideoElement', 'poster');
  // Anchor/area .href getters keep the proxied URL. Site routers often read a link's .href
  // and assign it to location; an unproxified getter would send the sandbox frame straight to
  // the upstream origin (which then refuses to connect because of X-Frame-Options/CSP).
  hookProp('HTMLAnchorElement', 'href', false, null, true);
  hookProp('HTMLAreaElement', 'href', false, null, true);
  function rewriteCssValueText(css, withRef){
    try {
      return String(css == null ? '' : css).replace(/url\\(([^)]*)\\)/gi, function(m, inner){
        var raw = String(inner).trim();
        var quote = '';
        if (raw.length > 1 && (raw.charAt(0) === '"' || raw.charAt(0) === "'") && raw.charAt(raw.length - 1) === raw.charAt(0)) { quote = raw.charAt(0); raw = raw.slice(1, -1); }
        if (!raw || raw.charAt(0) === '#' || /^(data:|blob:|about:|javascript:|vbscript:)/i.test(raw)) return m;
        var mapped = proxify(raw, withRef);
        if (mapped === raw) return m;
        return 'url(' + quote + mapped + quote + ')';
      });
    } catch(e){ return css; }
  }
  function rewriteElementAttrValue(tagName, key, value){
    try {
      if (key === 'srcset' || key === 'imagesrcset' || key === 'data-srcset' || key === 'data-lazy-srcset') return rewriteSrcsetValue(value, tagName === 'IFRAME');
      if (tagName === 'BASE') return value;
      if (key === 'style') return rewriteCssValueText(value, false);
      if (key === 'data') return (tagName === 'OBJECT' || tagName === 'EMBED') ? proxify(value) : value;
      if (key === 'xlink:href' || key === 'xlink:src' || key === 'src' || key === 'href' || key === 'poster' || key === 'data-src' || key === 'data-href' || key === 'data-original' || key === 'data-lazy-src' || key === 'formaction' || key === 'background') {
        return proxify(value, tagName === 'IFRAME' && key === 'src');
      }
    } catch(e){}
    return value;
  }
  try {
    if (window.CSSStyleDeclaration && CSSStyleDeclaration.prototype) {
      var nativeSetProperty = CSSStyleDeclaration.prototype.setProperty;
      if (typeof nativeSetProperty === 'function') {
        CSSStyleDeclaration.prototype.setProperty = function(prop, value, priority){
          try { if (typeof value === 'string' && value.indexOf('url(') !== -1) value = rewriteCssValueText(value, false); } catch(e){}
          return nativeSetProperty.call(this, prop, value, priority);
        };
      }
      var cssProps = ['background','backgroundImage','borderImage','borderImageSource','borderImageSource','listStyleImage','mask','maskImage','webkitMaskImage','WebkitMask','WebkitMaskImage','WebkitMaskBoxImageSource','content','cursor'];
      for (var ci = 0; ci < cssProps.length; ci++) {
        (function(prop){
          try {
            var desc = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, prop);
            if (desc && desc.set) {
              Object.defineProperty(CSSStyleDeclaration.prototype, prop, {
                configurable: true,
                enumerable: desc.enumerable,
                get: function(){ return desc.get.call(this); },
                set: function(v){ try { if (typeof v === 'string' && v.indexOf('url(') !== -1) v = rewriteCssValueText(v, false); } catch(e){} return desc.set.call(this, v); }
              });
              return;
            }
            if (desc) return;
            var cssName = prop.replace(/([A-Z])/g, '-$1').toLowerCase();
            if (cssName.indexOf('webkit-') === 0) cssName = '-' + cssName;
            Object.defineProperty(CSSStyleDeclaration.prototype, prop, {
              configurable: true,
              enumerable: true,
              get: function(){ try { return this.getPropertyValue(cssName); } catch(e){ return ''; } },
              set: function(v){ try { if (typeof v === 'string' && v.indexOf('url(') !== -1) v = rewriteCssValueText(v, false); this.setProperty(cssName, v); } catch(e){} }
            });
          } catch(e){}
        })(cssProps[ci]);
      }
      try {
        var cssTextDesc = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'cssText');
        if (cssTextDesc && cssTextDesc.set) {
          Object.defineProperty(CSSStyleDeclaration.prototype, 'cssText', {
            configurable: true,
            enumerable: cssTextDesc.enumerable,
            get: function(){ return cssTextDesc.get.call(this); },
            set: function(v){ try { if (typeof v === 'string' && v.indexOf('url(') !== -1) v = rewriteCssValueText(v, false); } catch(e){} return cssTextDesc.set.call(this, v); }
          });
        }
      } catch(e){}
    }
  } catch(e){}
  var nativeSetAttribute = Element.prototype.setAttribute;
  try {
    Element.prototype.setAttribute = function(name, value){
      var key = String(name).toLowerCase();
      var tagName = this && this.tagName ? String(this.tagName).toUpperCase() : '';
      value = rewriteElementAttrValue(tagName, key, value);
      return nativeSetAttribute.call(this, name, value);
    };
  } catch(e){}
  try {
    var nativeSetAttributeNS = Element.prototype.setAttributeNS;
    if (typeof nativeSetAttributeNS === 'function') {
      Element.prototype.setAttributeNS = function(ns, name, value){
        var key = String(name).toLowerCase();
        var tagName = this && this.tagName ? String(this.tagName).toUpperCase() : '';
        if (key === 'xlink:href' || key === 'xlink:src' || key.slice(-5) === ':href') { try { value = proxify(value); } catch(e){} }
        else value = rewriteElementAttrValue(tagName, key, value);
        return nativeSetAttributeNS.call(this, ns, name, value);
      };
    }
  } catch(e){}
  function rewriteTreeUrls(root){
    try {
      if (!root || (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11)) return;
      var attrNames = ['src','href','xlink:href','xlink:src','poster','srcset','imagesrcset','data-srcset','data-lazy-srcset','data-src','data-href','data-original','data-lazy-src','formaction','background','style','data'];
      var nodes = [];
      if (root.nodeType === 1) nodes.push(root);
      if (root.querySelectorAll) {
        var list = root.querySelectorAll('[src],[href],[xlink\\:href],[poster],[srcset],[imagesrcset],[data-srcset],[data-src],[data-href],[data-original],[formaction],[background],[style],[data]');
        for (var qi = 0; qi < list.length && qi < 1500; qi++) nodes.push(list[qi]);
      }
      for (var ni = 0; ni < nodes.length; ni++) {
        var el = nodes[ni];
        if (!el || el.nodeType !== 1) continue;
        var tag = String(el.tagName || '').toUpperCase();
        if (tag === 'BASE') continue;
        if (tag === 'TEMPLATE' && el.content) { rewriteTreeUrls(el.content); continue; }
        if (tag === 'IMG') {
          try { if (!el.hasAttribute('crossorigin')) nativeSetAttribute.call(el, 'crossorigin', 'anonymous'); } catch(e){}
        }
        if (tag === 'STYLE') {
          var cssTextNow = el.textContent || '';
          if (cssTextNow.indexOf('url(') !== -1) {
            var cssTextNew = rewriteCssValueText(cssTextNow, false);
            if (cssTextNew !== cssTextNow) el.textContent = cssTextNew;
          }
          continue;
        }
        for (var ai = 0; ai < attrNames.length; ai++) {
          var key = attrNames[ai];
          if (!el.hasAttribute || !el.hasAttribute(key)) continue;
          var old = el.getAttribute(key);
          var nv = rewriteElementAttrValue(tag, key, old);
          if (nv !== old) { try { nativeSetAttribute.call(el, key, nv); } catch(e){} }
        }
      }
    } catch(e){}
  }
  // Rewrite HTML strings before the browser parses them. Setting innerHTML with raw upstream
  // URLs lets the parser start image/SVG requests (and apply CSS urls) before a
  // MutationObserver callback could rewrite the inserted nodes, leaking direct requests.
  var nativeInnerHtmlDesc = null;
  try { nativeInnerHtmlDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML'); } catch(e){}
  function rewriteHtmlFragmentString(html){
    try {
      if (!nativeInnerHtmlDesc || !nativeInnerHtmlDesc.set || !nativeInnerHtmlDesc.get) return html;
      if (!window.HTMLTemplateElement) return html;
      var source = String(html);
      if (source.length > 500000 || source.indexOf('<') === -1) return html;
      var tpl = document.createElement('template');
      nativeInnerHtmlDesc.set.call(tpl, source);
      rewriteTreeUrls(tpl.content);
      return nativeInnerHtmlDesc.get.call(tpl);
    } catch(e){ return html; }
  }
  try {
    if (nativeInnerHtmlDesc && nativeInnerHtmlDesc.set && nativeInnerHtmlDesc.get) {
      Object.defineProperty(Element.prototype, 'innerHTML', {
        configurable: true,
        enumerable: nativeInnerHtmlDesc.enumerable,
        get: nativeInnerHtmlDesc.get,
        set: function(v){
          var next = v;
          try { next = rewriteHtmlFragmentString(v); } catch(e){}
          return nativeInnerHtmlDesc.set.call(this, next);
        }
      });
    }
  } catch(e){}
  try {
    var outerHtmlDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'outerHTML');
    if (outerHtmlDesc && outerHtmlDesc.set) {
      Object.defineProperty(Element.prototype, 'outerHTML', {
        configurable: true,
        enumerable: outerHtmlDesc.enumerable,
        get: outerHtmlDesc.get,
        set: function(v){ try { v = rewriteHtmlFragmentString(v); } catch(e){} return outerHtmlDesc.set.call(this, v); }
      });
    }
  } catch(e){}
  try {
    var nativeInsertAdjacentHTML = Element.prototype.insertAdjacentHTML;
    if (typeof nativeInsertAdjacentHTML === 'function') {
      Element.prototype.insertAdjacentHTML = function(position, html){
        try { html = rewriteHtmlFragmentString(html); } catch(e){}
        return nativeInsertAdjacentHTML.call(this, position, html);
      };
    }
  } catch(e){}
  try {
    if (window.HTMLTemplateElement && HTMLTemplateElement.prototype) {
      var templateInner = Object.getOwnPropertyDescriptor(HTMLTemplateElement.prototype, 'innerHTML');
      if (templateInner && templateInner.set && templateInner.get) {
        Object.defineProperty(HTMLTemplateElement.prototype, 'innerHTML', {
          configurable: true,
          enumerable: templateInner.enumerable,
          get: templateInner.get,
          set: function(v){ try { v = rewriteHtmlFragmentString(v); } catch(e){} return templateInner.set.call(this, v); }
        });
      }
    }
  } catch(e){}
  try {
    if (window.Range && Range.prototype && typeof Range.prototype.createContextualFragment === 'function') {
      var nativeCreateContextualFragment = Range.prototype.createContextualFragment;
      Range.prototype.createContextualFragment = function(html){
        try { html = rewriteHtmlFragmentString(html); } catch(e){}
        return nativeCreateContextualFragment.call(this, html);
      };
    }
  } catch(e){}
  try {
    if (window.MutationObserver && document.documentElement) {
      var pendingRoots = [];
      var pendingScheduled = false;
      var observer = new MutationObserver(function(mutations){
        try {
          for (var mi = 0; mi < mutations.length; mi++) {
            var m = mutations[mi];
            if (m.type === 'childList') {
              for (var ai = 0; ai < m.addedNodes.length; ai++) { var an = m.addedNodes[ai]; if (an && an.nodeType === 1) pendingRoots.push(an); }
            } else if (m.type === 'attributes' && m.target && m.target.nodeType === 1) {
              pendingRoots.push(m.target);
            }
          }
          if (!pendingRoots.length || pendingScheduled) return;
          pendingScheduled = true;
          var flush = function(){
            var roots = pendingRoots; pendingRoots = []; pendingScheduled = false;
            for (var ri = 0; ri < roots.length && ri < 250; ri++) rewriteTreeUrls(roots[ri]);
          };
          if (typeof queueMicrotask === 'function') queueMicrotask(flush); else Promise.resolve().then(flush);
        } catch(e){}
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src','href','srcset','imagesrcset','poster','data-src','data-href','data-original','data-srcset','formaction','background','style'] });
    }
  } catch(e){}

  // History: maintain a virtual upstream URL inside the sandboxed iframe. Push/replace never
  // reload the page; SPA state is preserved and the parent UI is kept in sync.
  var hmEntries = [{ state: null, title: '', url: pageUrl() }];
  var hmIndex = 0;
  function hmFindState(state){
    var idx;
    for (idx = hmIndex; idx >= 0; idx--) { if (hmEntries[idx] && hmEntries[idx].state === state) return idx; }
    for (idx = hmEntries.length - 1; idx > hmIndex; idx--) { if (hmEntries[idx] && hmEntries[idx].state === state) return idx; }
    return -1;
  }
  function hookHistory(name){
    try {
      var orig = history[name];
      if (!orig) return;
      var wrapper = function(state, title, url){
        var target = null;
        if (url != null && url !== '') {
          var logical = unwrapCurrentProxyUrl(url);
          if (logical) target = logical;
          else {
            var a = absPage(url);
            if (a && /^https?:/i.test(a) && !isProxied(a) && !unwrapCurrentProxyUrl(a)) target = a;
          }
        }
        if (target) {
          if (name === 'pushState') {
            hmEntries = hmEntries.slice(0, hmIndex + 1);
            hmEntries.push({ state: state, title: title || '', url: target });
            hmIndex = hmEntries.length - 1;
          } else {
            if (hmIndex < 0) { hmEntries = [{ state: state, title: title || '', url: target }]; hmIndex = 0; }
            else hmEntries[hmIndex] = { state: state, title: title || '', url: target };
          }
          try { orig.call(history, state, title); } catch(e) {}
          setVirtualUrl(target, name === 'replaceState');
          return undefined;
        }
        try {
          var res = orig.apply(history, arguments);
          if (name === 'pushState') {
            hmEntries = hmEntries.slice(0, hmIndex + 1);
            hmEntries.push({ state: state, title: title || '', url: pageUrl() });
            hmIndex = hmEntries.length - 1;
          } else if (hmIndex >= 0) {
            hmEntries[hmIndex] = { state: state, title: title || '', url: pageUrl() };
          }
          return res;
        } catch(e) {
          if (name === 'pushState' || name === 'replaceState') {
            if (name === 'pushState') {
              hmEntries = hmEntries.slice(0, hmIndex + 1);
              hmEntries.push({ state: state, title: title || '', url: pageUrl() });
              hmIndex = hmEntries.length - 1;
            }
            notifyUrl();
            return undefined;
          }
        }
      };
      try { history[name] = wrapper; } catch(e) {
        try { Object.defineProperty(History.prototype, name, { configurable: true, writable: true, value: wrapper }); } catch(e2){}
      }
    } catch(e){}
  }
  hookHistory('pushState');
  hookHistory('replaceState');
  try {
    window.addEventListener('popstate', function(e){
      var idx = hmFindState(e.state);
      if (idx >= 0) {
        hmIndex = idx;
        setVirtualUrl(hmEntries[idx].url || pageUrl(), true);
      }
    });
    window.addEventListener('hashchange', function(){
      try {
        var h = String(location.hash || '');
        var u = String(pageUrl() || '').replace(/#.*$/, '') + h;
        if (u && u !== pageUrl()) setVirtualUrl(u, true);
      } catch(e){}
    });
  } catch(e){}
  try { if (typeof DocumentFragment === 'undefined') {} } catch(e){}

  // Route script-driven location.assign/replace calls through the proxy where the browser
  // exposes writable Location methods. Direct location.href assignment is not interceptable in
  // every browser and is reported as a remaining sandbox limitation.
  try {
    if (typeof Location !== 'undefined' && Location.prototype) {
      var locMethods = ['assign', 'replace'];
      for (var li = 0; li < locMethods.length; li++) {
        (function(methodName){
          var nativeLoc = Location.prototype[methodName];
          if (typeof nativeLoc !== 'function') return;
          try {
            Location.prototype[methodName] = function(url){
              try {
                var mappedLoc = proxify(url);
                if (mappedLoc !== url) notify({ source: 'cm-proxy', type: 'cm-proxy-nav-start' });
                return nativeLoc.call(window.location, mappedLoc);
              } catch(e) { return nativeLoc.call(window.location, url); }
            };
          } catch(e){}
        })(locMethods[li]);
      }
    }
  } catch(e){}

  // Find the anchor even when it lives inside an open shadow root (for example YouTube's
  // web components). Retargeted event.target stops at the shadow host, composedPath() does not.
  function anchorFromEvent(e){
    try {
      if (e && typeof e.composedPath === 'function') {
        var path = e.composedPath();
        for (var i = 0; i < path.length; i++) {
          var n = path[i];
          if (n && n.nodeType === 1 && (n.tagName === 'A' || n.tagName === 'AREA')) return n;
        }
      }
    } catch(err){}
    var el = e && e.target;
    while (el && el.nodeType === 1 && el.tagName !== 'A' && el.tagName !== 'AREA') el = el.parentNode;
    return el && el.nodeType === 1 ? el : null;
  }
  function normalizeAnchorInEvent(e){
    try {
      if (!e) return;
      var el = anchorFromEvent(e);
      if (!el) return;
      var raw = el.getAttribute('href');
      if (raw == null || raw === '' || raw.charAt(0) === '#' || /^(javascript:|mailto:|tel:|data:|blob:|about:)/i.test(raw)) return;
      if (isProxied(raw)) return;
      var mapped = proxify(raw);
      if (mapped !== raw) nativeSetAttribute.call(el, 'href', mapped);
    } catch(err){}
  }
  // Capture-phase navigation for anchors. Page routers (for example Next.js on CrazyGames)
  // often call preventDefault and then assign an upstream URL to location, which cannot be
  // intercepted in an opaque sandbox and ends in a refused-to-connect error. Navigating the
  // proxied href ourselves keeps every link click inside the proxy. Programmatic history/SPA
  // navigation is still handled by hookHistory; only plain anchor activation uses this path.
  document.addEventListener('auxclick', normalizeAnchorInEvent, true);
  document.addEventListener('pointerdown', normalizeAnchorInEvent, true);
  document.addEventListener('click', function(e){
    try {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var el = anchorFromEvent(e);
      if (!el || el.nodeType !== 1) return;
      var raw = el.getAttribute('href');
      if (raw == null || raw === '' || /^(#|javascript:|mailto:|tel:|data:|blob:|about:)/i.test(raw)) return;
      var mapped = isProxied(raw) ? raw : proxify(raw);
      if (!mapped || !/^https?:/i.test(mapped)) return;
      if (el.hasAttribute('download')) { if (mapped !== raw) { try { nativeSetAttribute.call(el, 'href', mapped); } catch(err){} } return; }
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      if (el.target && el.target !== '_self') {
        try { window.open(mapped, el.target || '_blank', 'noopener'); } catch(err) { location.assign(mapped); }
      } else {
        notify({ source: 'cm-proxy', type: 'cm-proxy-nav-start' });
        location.assign(mapped);
      }
    } catch(err){}
  }, true);
  try { if (typeof DOMContentLoaded !== 'undefined') {} } catch(e){}
  function notifyRendered(){
    try {
      var bodyEl = document.body;
      var textLength = 0;
      if (bodyEl) textLength = String(bodyEl.innerText || bodyEl.textContent || '').length;
      if (firstRenderMs == null) { try { firstRenderMs = Math.round(performance.now()); } catch(e){ firstRenderMs = 0; } }
      notify({ source: 'cm-proxy', type: 'cm-proxy-rendered', url: pageUrl(), title: String(document.title || '').slice(0, 200), readyState: String(document.readyState || ''), bodyTextLength: textLength, elementCount: document.getElementsByTagName('*').length, scripts: document.scripts ? document.scripts.length : 0, images: document.images ? document.images.length : 0, renderMs: firstRenderMs, perf: proxyPerf || null });
    } catch(e){}
  }
  try {
    window.addEventListener('error', function(e){ try { reportProxyError((e && e.message) || 'Script error', (e && e.filename) || '', (e && e.lineno) || 0); } catch(err){} });
    window.addEventListener('unhandledrejection', function(e){ try { var r = e && e.reason; reportProxyError('Unhandled rejection: ' + ((r && (r.message || r)) || 'unknown'), '', 0); } catch(err){} });
  } catch(e){}
  try {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function(){ notifyUrl(); notifyRendered(); });
    else { notifyUrl(); notifyRendered(); }
    window.addEventListener('load', function(){ notifyUrl(); notifyRendered(); setTimeout(notifyRendered, 250); });
    setTimeout(notifyRendered, 600);
  } catch(e){}

  // Forms created dynamically or submitted by script.
  function prepareForm(form){
    try {
      if (!form || String(form.tagName).toUpperCase() !== 'FORM' || form.__cmProxyHandled) return;
      var method = String(form.getAttribute('method') || 'get').toLowerCase();
      var rawAction = form.getAttribute('action') || base();
      var existingUrl = form.querySelector('input[name="url"]');
      var logicalAction = unwrapCurrentProxyUrl(rawAction);
      var a = logicalAction || abs(rawAction);
      if (!logicalAction && isProxied(rawAction)) {
        var unwrapped = unproxify(rawAction);
        if (unwrapped !== rawAction) a = unwrapped;
        else if (existingUrl && existingUrl.value) a = existingUrl.value;
        else a = null;
      }
      if (!a || !/^https?:/i.test(a)) return;
      form.__cmProxyHandled = true;
      if (method === 'post') {
        form.setAttribute('action', endpoint + '?url=' + encodeURIComponent(a));
      } else {
        form.setAttribute('action', endpoint);
        if (!existingUrl) {
          existingUrl = document.createElement('input'); existingUrl.type = 'hidden'; existingUrl.name = 'url';
          form.appendChild(existingUrl);
        }
        existingUrl.value = a;
        if (!form.querySelector('input[name="__proxy_form"]')) {
          var h2 = document.createElement('input'); h2.type = 'hidden'; h2.name = '__proxy_form'; h2.value = '1';
          form.appendChild(h2);
        }
      }
    } catch(e){}
  }
  document.addEventListener('submit', function(e){ try { prepareForm(e.target); } catch(err){} }, true);
  document.addEventListener('submit', function(e){ try { if (!e.defaultPrevented) notify({ source: 'cm-proxy', type: 'cm-proxy-nav-start' }); } catch(err){} }, false);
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

// Wrapper for classic and module workers. It runs before the real (rewritten) worker script and
// keeps relative network calls, importScripts(), nested workers and WebSocket URLs pointed at
// the proxy. Worker code itself is never simulated: the browser still executes the real script.
function proxyWorkerSource({ endpoint, targetUrl, siteToken = '', realtimeEndpoint = '', realtimeAuthToken = '', moduleMode = false }) {
  const cfg = JSON.stringify({ endpoint, target: targetUrl, token: siteToken, realtime: realtimeEndpoint, realtimeAuthToken, moduleMode: Boolean(moduleMode) });
  const tail = moduleMode
    ? "self.__cmProxyWorkerScript = proxyScript;\n})();\nawait import(self.__cmProxyWorkerScript);\n"
    : "self.importScripts(proxyScript);\n})();";
  return `(function(){
'use strict';
var __cmWorker = ${cfg};
var endpoint = __cmWorker.endpoint;
var loadedUrl = __cmWorker.target;
var siteToken = __cmWorker.token;
var realtimeEndpoint = __cmWorker.realtime;
var realtimeAuthToken = __cmWorker.realtimeAuthToken;
function unwrap(value){
  try {
    var s = String(value);
    if (s.indexOf(endpoint + '?') === 0) {
      var u = new URL(s, endpoint);
      var original = u.searchParams.get('url');
      if (original) return original;
    }
  } catch(e){}
  return String(value);
}
function upstreamUrl(value){
  try {
    var s = String(value == null ? '' : value);
    if (!s || /^(#|data:|blob:|javascript:|about:|mailto:|tel:)/i.test(s)) return '';
    if (s.indexOf(endpoint + '?') === 0) s = unwrap(s);
    var u = new URL(s, loadedUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.href;
  } catch(e){ return ''; }
}
function workerTokenSuffix(abs){
  if (!siteToken) return '';
  try {
    var targetHost = new URL(abs).hostname.replace(/[.]$/, '').toLowerCase();
    var pageHost = new URL(loadedUrl).hostname.replace(/[.]$/, '').toLowerCase();
    return targetHost && targetHost === pageHost ? '&__ps=' + encodeURIComponent(siteToken) : '';
  } catch(e){ return ''; }
}
function proxify(value){
  var abs = upstreamUrl(value);
  if (!abs) return value;
  if (abs === endpoint || abs.indexOf(endpoint + '?') === 0) return abs;
  return endpoint + '?url=' + encodeURIComponent(abs) + workerTokenSuffix(abs);
}
var nativeFetch = typeof self.fetch === 'function' ? self.fetch.bind(self) : null;
if (nativeFetch) {
  self.fetch = function(input, init){
    try {
      if (typeof input === 'string' || (typeof URL !== 'undefined' && input instanceof URL)) {
        input = proxify(input instanceof URL ? input.href : input);
      } else if (input && typeof input.url === 'string' && typeof Request !== 'undefined') {
        var mapped = proxify(input.url);
        if (mapped !== input.url) {
          var opts = {};
          var keys = ['method','headers','mode','cache','redirect','referrer','referrerPolicy','integrity','keepalive','signal'];
          for (var i = 0; i < keys.length; i++) { try { if (input[keys[i]] !== undefined) opts[keys[i]] = input[keys[i]]; } catch(e){} }
          opts.credentials = 'include';
          try { if (input.body !== null && input.body !== undefined) { opts.body = input.body; try { opts.duplex = 'half'; } catch(e){} } } catch(e){}
          if (init && typeof init === 'object') { for (var k in init) { if (Object.prototype.hasOwnProperty.call(init, k)) opts[k] = init[k]; } }
          try { input = new Request(mapped, opts); init = undefined; } catch(e) { input = mapped; }
        }
      } else if (input && typeof input.url === 'string') {
        var directUrl = proxify(input.url);
        if (directUrl !== input.url) input = directUrl;
      }
    } catch(e){}
    return init === undefined ? nativeFetch(input) : nativeFetch(input, init);
  };
}
if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype && XMLHttpRequest.prototype.open) {
  var nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url){
    var args = Array.prototype.slice.call(arguments);
    if (typeof url === 'string') args[1] = proxify(url);
    return nativeOpen.apply(this, args);
  };
}
if (typeof self.importScripts === 'function') {
  var nativeImportScripts = self.importScripts.bind(self);
  self.importScripts = function(){
    var args = [];
    for (var i = 0; i < arguments.length; i++) args.push(proxify(arguments[i]));
    return nativeImportScripts.apply(self, args);
  };
}
function workerProxyUrl(input, options){
  var abs = upstreamUrl(input);
  if (!abs) return input;
  var type = options && options.type === 'module' ? '&__pw_module=1' : '';
  var ws = realtimeEndpoint ? '&__ws=' + encodeURIComponent(realtimeEndpoint) : '';
  return endpoint + '?__proxy_worker=1&url=' + encodeURIComponent(abs) + workerTokenSuffix(abs) + ws + type;
}
if (typeof self.Worker === 'function') {
  var NativeWorker = self.Worker;
  var WrappedWorker = function Worker(url, options){
    var mapped = workerProxyUrl(url, options);
    var target = mapped;
    var blobUrl = '';
    try {
      if (mapped !== url && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
        var moduleMode = Boolean(options && options.type === 'module');
        var bootstrap = moduleMode ? 'import ' + JSON.stringify(mapped) + ';' : 'importScripts(' + JSON.stringify(mapped) + ');';
        blobUrl = URL.createObjectURL(new Blob([bootstrap], { type: 'text/javascript' }));
        target = blobUrl;
      }
    } catch(e){ target = mapped; blobUrl = ''; }
    var worker;
    try { worker = new NativeWorker(target, options); }
    finally { if (blobUrl) setTimeout(function(){ try { URL.revokeObjectURL(blobUrl); } catch(e){} }, 60000); }
    return worker;
  };
  WrappedWorker.prototype = NativeWorker.prototype;
  self.Worker = WrappedWorker;
}
if (typeof self.WebSocket === 'function' && realtimeEndpoint) {
  var NativeWS = self.WebSocket;
  var WrappedWS = function WebSocket(url, protocols){
    var target = url;
    try {
      var wsUrl = new URL(String(url), loadedUrl);
      if (wsUrl.protocol === 'ws:' || wsUrl.protocol === 'wss:') {
        var pageHost = '';
        try { pageHost = new URL(loadedUrl).hostname; } catch(e){}
        target = realtimeEndpoint + (realtimeEndpoint.indexOf('?') === -1 ? '?' : '&') + 'url=' + encodeURIComponent(wsUrl.href) + '&__ph=' + encodeURIComponent(pageHost) + (realtimeAuthToken ? '&__auth=' + encodeURIComponent(realtimeAuthToken) : '') + (siteToken ? '&__ps=' + encodeURIComponent(siteToken) : '');
      }
    } catch(e){}
    return protocols === undefined ? new NativeWS(target) : new NativeWS(target, protocols);
  };
  WrappedWS.prototype = NativeWS.prototype;
  ['CONNECTING','OPEN','CLOSING','CLOSED'].forEach(function(k){ try { Object.defineProperty(WrappedWS, k, { value: NativeWS[k] }); } catch(e){} });
  self.WebSocket = WrappedWS;
}
if (typeof self.EventSource === 'function') {
  var NativeES = self.EventSource;
  var WrappedES = function EventSource(url, config){ return new NativeES(proxify(url), config); };
  WrappedES.prototype = NativeES.prototype;
  self.EventSource = WrappedES;
}
try {
  var realLocation = self.location;
  var locUrl = new URL(loadedUrl);
  var fakeLocation = {
    href: locUrl.href, origin: locUrl.origin, protocol: locUrl.protocol, host: locUrl.host,
    hostname: locUrl.hostname, port: locUrl.port, pathname: locUrl.pathname,
    search: locUrl.search, hash: locUrl.hash, ancestorOrigins: realLocation.ancestorOrigins || [],
    toString: function(){ return locUrl.href; }
  };
  Object.defineProperty(self, 'location', { configurable: true, enumerable: true, get: function(){ return fakeLocation; } });
} catch(e){}
var proxyScript = endpoint + '?url=' + encodeURIComponent(loadedUrl) + workerTokenSuffix(loadedUrl);
${tail}`;
}

async function proxyWorkerResponse(url, request, context, origin) {
  const headers = {
    'Content-Type': 'text/javascript; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Code-Maths-Proxy': '1',
    'X-Proxy-Cache': 'BYPASS',
    ...corsHeaders({}, origin)
  };
  const raw = String(url.searchParams.get('url') || '').trim();
  if (!raw) return new Response('throw new Error("Missing worker URL.");', { status: 400, headers });
  let target;
  try {
    target = await validateTarget(raw);
  } catch (error) {
    const message = JSON.stringify((error && error.message) || 'The worker target is blocked.');
    return new Response(`throw new Error(${message});`, { status: Number(error && error.status) || 403, headers });
  }
  const requestUrl = new URL(request.url);
  let realtime = '';
  try { realtime = realtimeEndpointFor(request, context) || ''; } catch {}
  const source = proxyWorkerSource({
    endpoint: requestUrl.origin + requestUrl.pathname,
    targetUrl: target.url.href,
    siteToken: url.searchParams.get('__ps') || '',
    realtimeEndpoint: realtime,
    realtimeAuthToken: sessionConfig().enabled ? createWebSocketRelayToken(sessionConfig(), target.url.hostname) : '',
    moduleMode: url.searchParams.get('__pw_module') === '1'
  });
  return new Response(source, { status: 200, headers });
}

function parseContentLength(value) {
  if (value == null) return NaN;
  const text = String(value).trim();
  if (!text) return NaN;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}
function safeHeaderValue(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

// ---------- Caching, dedupe and streaming helpers ----------
const responseCache = new Map();
let cacheBytes = 0;
const inflight = new Map();
const inspectCache = new Map();
let inspectCacheBytes = 0;
const suggestCache = new Map();

function suggestCacheGet(key) {
  const entry = suggestCache.get(key);
  if (!entry) return null;
  if (entry.expires <= Date.now()) { suggestCache.delete(key); return null; }
  suggestCache.delete(key);
  suggestCache.set(key, entry);
  return entry.value;
}
function suggestCacheSet(key, value) {
  suggestCache.delete(key);
  suggestCache.set(key, { expires: Date.now() + SUGGEST_CACHE_TTL_MS, value });
  while (suggestCache.size > SUGGEST_CACHE_MAX_ENTRIES) suggestCache.delete(suggestCache.keys().next().value);
}

// Fixed-host DuckDuckGo autocomplete helper. It never accepts an arbitrary URL,
// never forwards cookies or credentials, and returns a small bounded list.
async function handleSuggest(request, url, origin, context) {
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return json(405, { ok: false, error: 'Suggestions only support GET and HEAD.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD' }, origin);
  }
  const rawQuery = String(url.searchParams.get('q') || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!rawQuery) return json(400, { ok: false, error: 'Add ?q= to request DuckDuckGo suggestions.', code: 'MISSING_QUERY' }, {}, origin);
  const query = rawQuery.slice(0, 80);
  const limited = checkRateLimit(request, context);
  if (limited) return json(429, { ok: false, error: 'Too many requests from this client. Try again later.', code: 'RATE_LIMITED', retryAfterSeconds: limited.retryAfterSeconds }, { 'Retry-After': String(limited.retryAfterSeconds) }, origin);
  const cached = suggestCacheGet(query.toLowerCase());
  if (cached) return json(200, { ok: true, query, suggestions: cached.slice(), source: 'DuckDuckGo autocomplete', cached: true }, { 'X-Proxy-Cache': 'HIT' }, origin);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUGGEST_TIMEOUT_MS);
  try {
    const upstreamUrl = SUGGEST_ENDPOINT + '?q=' + encodeURIComponent(query) + '&type=list&kl=wt-wt';
    const response = await fetch(upstreamUrl, {
      method: 'GET',
      headers: { 'User-Agent': process.env.WEB_PROXY_USER_AGENT || DEFAULT_UA, 'Accept': 'application/json' },
      redirect: 'error',
      signal: controller.signal
    });
    if (!response.ok) throw Object.assign(new Error('DuckDuckGo autocomplete responded HTTP ' + response.status + '.'), { status: response.status });
    const text = await response.text();
    if (text.length > SUGGEST_MAX_RESPONSE_BYTES) throw new Error('DuckDuckGo autocomplete response was too large.');
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new Error('DuckDuckGo autocomplete returned invalid JSON.'); }
    const raw = Array.isArray(parsed) ? parsed : Array.isArray(parsed && parsed.suggestions) ? parsed.suggestions : Array.isArray(parsed && parsed.data) ? parsed.data : [];
    const seen = new Set();
    const suggestions = [];
    for (const item of raw) {
      const phrase = (typeof item === 'string' ? item : item && typeof item.phrase === 'string' ? item.phrase : item && typeof item.suggestion === 'string' ? item.suggestion : '').trim();
      if (!phrase || phrase.length > 100) continue;
      const key = phrase.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      suggestions.push(phrase);
      if (suggestions.length >= 8) break;
    }
    suggestCacheSet(query.toLowerCase(), suggestions);
    return json(200, { ok: true, query, suggestions, source: 'DuckDuckGo autocomplete', cached: false }, { 'X-Proxy-Cache': 'MISS' }, origin);
  } catch (error) {
    const message = error && error.name === 'AbortError' ? 'DuckDuckGo suggestions timed out.' : (error && error.message) || 'DuckDuckGo suggestions are unavailable.';
    return json(502, { ok: false, error: message, code: 'SUGGEST_UNAVAILABLE' }, { 'X-Proxy-Cache': 'BYPASS' }, origin);
  } finally {
    clearTimeout(timer);
  }
}
let inspectActive = 0;
const inspectWaiters = [];
const rateBuckets = new Map();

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

function varyAllowsStorage(headers) {
  const vary = safeHeaderValue(headers.get('vary') || '').toLowerCase();
  if (!vary) return true;
  for (const token of vary.split(',').map((part) => part.trim()).filter(Boolean)) {
    if (token === '*') return false;
    // Accept and Accept-Language are part of cacheVariantKey; Origin, Cookie and Authorization
    // are fixed empty for anonymous cacheable requests (credentialed requests bypass cache).
    // User-Agent is the fixed outbound UA of this proxy instance, so it is constant per process.
    if (!['accept', 'accept-language', 'accept-encoding', 'origin', 'cookie', 'authorization', 'user-agent'].includes(token)) return false;
  }
  return true;
}

function hasCacheRestriction(headers) {
  const cc = safeHeaderValue(headers.get('cache-control') || '').toLowerCase();
  return Boolean(cc && (/no-store/.test(cc) || /private/.test(cc) || /no-cache/.test(cc) || /max-age\s*=\s*0\b/.test(cc)));
}

// Explicit permission from the upstream for shared caching. Used to decide whether a response
// that carries Set-Cookie may still be stored (the cookie itself is never cached or replayed).
function explicitSharedCache(headers) {
  const cc = safeHeaderValue(headers.get('cache-control') || '').toLowerCase();
  if (!cc || hasCacheRestriction(headers)) return false;
  const sMaxAge = /(?:^|[,\s])s-maxage\s*=\s*(\d+)/.exec(cc);
  const isPublic = /(?:^|[,\s])public(?:[,\s]|$)/.test(cc);
  if (!isPublic && !(sMaxAge && Number(sMaxAge[1]) > 0)) return false;
  if (!varyAllowsStorage(headers)) return false;
  const vary = safeHeaderValue(headers.get('vary') || '').toLowerCase();
  if (/(?:^|[,\s])(?:cookie|authorization)(?:[,\s]|$)/.test(vary)) return false;
  return true;
}

function upstreamMaxAgeSeconds(headers) {
  const cc = safeHeaderValue(headers.get('cache-control') || '').toLowerCase();
  if (!cc) return null;
  if (hasCacheRestriction(headers)) return 0;
  if (/(?:^|[,\s])(?:s-maxage|max-age)\s*=\s*(\d+)/.test(cc)) {
    const smax = /s-maxage\s*=\s*(\d+)/.exec(cc);
    const max = /(?:^|[,\s])max-age\s*=\s*(\d+)/.exec(cc);
    const seconds = Number(smax ? smax[1] : max ? max[1] : NaN);
    if (Number.isFinite(seconds)) return Math.min(Math.max(0, seconds), RESPONSE_CACHE_MAX_TTL_MS / 1000);
  }
  return null;
}

function responseCacheControl(upstreamHeaders, kind, loginPrivate) {
  if (loginPrivate) return 'private, no-store';
  if (!varyAllowsStorage(upstreamHeaders)) return 'no-store';
  const explicit = upstreamMaxAgeSeconds(upstreamHeaders);
  if (explicit === 0) return 'no-store';
  if (explicit != null) return `public, max-age=${explicit}`;
  if (kind === 'html') return 'public, max-age=10';
  if (kind === 'css' || kind === 'js') return 'public, max-age=30';
  return 'no-store';
}

function binaryResponseCacheControl(upstreamHeaders, types, loginPrivate) {
  if (loginPrivate) return 'private, no-store';
  if (!varyAllowsStorage(upstreamHeaders) || hasCacheRestriction(upstreamHeaders)) return 'no-store';
  if (types.isMedia) return 'public, max-age=300, no-transform';
  if (types.isImage || types.isFont) return 'public, max-age=600';
  return 'private, max-age=60';
}

function mergedVary(upstreamHeaders, includeAcceptEncoding) {
  const upstreamVary = safeHeaderValue(upstreamHeaders.get('vary') || '');
  if (/^\s*\*\s*$/.test(upstreamVary) || /(^|,)\s*\*\s*($|,)/.test(upstreamVary)) return '*';
  const tokens = new Set(['Origin']);
  for (const part of upstreamVary.split(',')) {
    const token = part.trim();
    if (token) tokens.add(token);
  }
  if (includeAcceptEncoding) tokens.add('Accept-Encoding');
  return [...tokens].join(', ');
}

function shortCacheHash(value) {
  return value ? createHash('sha256').update(String(value)).digest('base64url').slice(0, 16) : '';
}

function etagMatches(header, etag) {
  if (!header || !etag) return false;
  const normalized = String(etag).trim().replace(/^W\//i, '');
  for (const part of String(header).split(',')) {
    const candidate = part.trim();
    if (candidate === '*') return true;
    if (candidate.replace(/^W\//i, '') === normalized) return true;
  }
  return false;
}

function computeCacheTtl(headers, mime, isTextAsset, allowHeuristic = true) {
  if (!varyAllowsStorage(headers)) return 0;
  const cc = safeHeaderValue(headers.get('cache-control') || '').toLowerCase();
  if (cc && (/no-store/.test(cc) || /private/.test(cc) || /no-cache/.test(cc) || /max-age\s*=\s*0\b/.test(cc))) return 0;
  const smax = /s-maxage\s*=\s*(\d+)/.exec(cc);
  const max = /(?:^|[,\s])max-age\s*=\s*(\d+)/.exec(cc);
  const seconds = Number(smax ? smax[1] : max ? max[1] : NaN);
  if (Number.isFinite(seconds)) return Math.min(Math.max(0, seconds), RESPONSE_CACHE_MAX_TTL_MS / 1000) * 1000;
  if (isTextAsset && allowHeuristic) {
    // Short heuristic caching for anonymous 200 HTML/asset responses without explicit headers.
    // JSON and explicitly restricted responses are never cached by heuristic.
    if (/text\/html|application\/xhtml/.test(mime)) return 10000;
    if (/application\/json/.test(mime)) return 0;
    return 30000;
  }
  return 0;
}

const gunzipAsync = promisify(zlib.gunzip);
const inflateAsync = promisify(zlib.inflate);
const inflateRawAsync = promisify(zlib.inflateRaw);
const brotliDecompressAsync = promisify(zlib.brotliDecompress);
const gzipAsync = promisify(zlib.gzip);
const deflateAsync = promisify(zlib.deflate);
const brotliCompressAsync = promisify(zlib.brotliCompress);

async function decompressBody(buffer, encoding, maxOutputLength) {
  const encodings = String(encoding || '').toLowerCase().split(',').map((part) => part.trim()).filter(Boolean);
  if (!encodings.length) return buffer;
  const opts = Number.isFinite(maxOutputLength) && maxOutputLength > 0 ? { maxOutputLength } : undefined;
  let out = buffer;
  for (const enc of encodings.reverse()) {
    if (enc === 'identity') continue;
    try {
      if (enc === 'gzip' || enc === 'x-gzip') out = await gunzipAsync(out, opts);
      else if (enc === 'deflate') {
        // Some servers send zlib-wrapped deflate and some send a raw deflate stream.
        try { out = await inflateAsync(out, opts); } catch { out = await inflateRawAsync(out, opts); }
      } else if (enc === 'br') out = await brotliDecompressAsync(out, opts);
      else throw new Error('Unsupported encoding');
    } catch (error) {
      if (error && (error.code === 'ERR_BUFFER_TOO_LARGE' || error instanceof RangeError)) {
        throw proxyError(502, 'TOO_LARGE', 'The compressed response expands beyond the proxy size limit.');
      }
      throw proxyError(502, 'BAD_ENCODING', 'The website sent a compressed response the proxy could not read.');
    }
  }
  return out;
}

// Parse Accept-Encoding once into an ordered list of supported encodings (highest q first,
// preferring brotli then gzip then deflate on ties). Honour q=0 and wildcards exactly.
function acceptedEncodings(request) {
  const header = String(request.headers.get('accept-encoding') || '').toLowerCase();
  if (!header.trim()) return [];
  const explicit = new Map();
  let wildcard = null;
  for (const part of header.split(',')) {
    const pieces = part.trim().split(';');
    const token = (pieces.shift() || '').trim();
    if (!token) continue;
    let q = 1;
    for (const param of pieces) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(param);
      if (match) {
        q = Number(match[1]);
        if (!Number.isFinite(q)) q = 0;
      }
    }
    if (token === '*') wildcard = q;
    else explicit.set(token, q);
  }
  const priority = ['br', 'gzip', 'deflate'];
  const list = [];
  for (const name of priority) {
    let q;
    if (explicit.has(name)) q = explicit.get(name);
    else if (explicit.has('x-gzip') && name === 'gzip') q = explicit.get('x-gzip');
    else if (wildcard !== null) q = wildcard;
    else q = 0;
    if (q > 0) list.push({ name, q: Math.min(1, q) });
  }
  list.sort((a, b) => (b.q - a.q) || (priority.indexOf(a.name) - priority.indexOf(b.name)));
  return list.map((item) => item.name);
}

function preferredEncoding(request) {
  return acceptedEncodings(request)[0] || null;
}

async function maybeCompress(buffer, request) {
  if (buffer.byteLength < 1024) return { body: buffer, encoding: null };
  const candidates = acceptedEncodings(request);
  for (const name of candidates) {
    try {
      if (name === 'br') {
        const body = await brotliCompressAsync(buffer, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buffer.byteLength }
        });
        return { body, encoding: 'br' };
      }
      if (name === 'gzip') return { body: await gzipAsync(buffer, { level: 6 }), encoding: 'gzip' };
      if (name === 'deflate') return { body: await deflateAsync(buffer, { level: 6 }), encoding: 'deflate' };
    } catch {}
  }
  return { body: buffer, encoding: null };
}

function cacheVariantKey(request, targetUrl, method) {
  const accept = safeHeaderValue(request.headers.get('accept') || '').toLowerCase().replace(/\s+/g, ' ').slice(0, 200);
  const language = safeHeaderValue(request.headers.get('accept-language') || '').toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
  return `${method} ${new URL(targetUrl).href} accept=${accept} lang=${language}`;
}

async function readRequestBodyLimited(request, limit) {
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const buf = Buffer.from(value);
      total += buf.byteLength;
      if (total > limit) {
        try { await reader.cancel(); } catch {}
        throw proxyError(413, 'REQUEST_TOO_LARGE', 'Form and POST bodies are limited to 1 MB through the proxy.');
      }
      chunks.push(buf);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  return Buffer.concat(chunks, total);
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

function streamTooLargeError(label, maxBytes, platformCapped) {
  const message = platformCapped
    ? `${label} exceeds the ${maxBytes}-byte streamed-response cap used on this deployment to stay below Netlify's 20 MB streamed-response limit. Open the original address or run proxy-server.mjs for larger downloads.`
    : `${label} is larger than the proxy size limit.`;
  const error = proxyError(502, 'TOO_LARGE', message);
  error.limitScope = platformCapped ? 'platform' : 'proxy';
  error.limitBytes = maxBytes;
  return error;
}

function limitedStream(body, maxBytes, label, platformCapped = false) {
  let seen = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > maxBytes) {
        controller.error(streamTooLargeError(label, maxBytes, platformCapped));
        return;
      }
      controller.enqueue(chunk);
    }
  }));
}

// Stream a pass-through response immediately with backpressure, while collecting a bounded copy
// for the cache. The cache is written only after the upstream body completes cleanly; cancelled,
// failed or oversized responses are never cached.
function streamWithCache(body, maxBytes, label, cacheMeta, platformCapped = false) {
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  let collect = Boolean(cacheMeta && cacheMeta.maxBytes > 0);
  return new ReadableStream({
    async pull(controller) {
      let step;
      try {
        step = await reader.read();
      } catch (error) {
        controller.error(error);
        return;
      }
      if (step.done) {
        if (collect && total > 0 && total <= cacheMeta.maxBytes && cacheMeta.expires > Date.now()) {
          try { cacheMeta.store(Buffer.concat(chunks, total)); } catch {}
        }
        controller.close();
        return;
      }
      const chunk = step.value;
      const size = chunk && chunk.byteLength ? chunk.byteLength : 0;
      total += size;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        controller.error(streamTooLargeError(label, maxBytes, platformCapped));
        return;
      }
      if (collect) {
        if (total <= cacheMeta.maxBytes) chunks.push(Buffer.from(chunk));
        else { collect = false; chunks.length = 0; }
      }
      controller.enqueue(chunk);
    },
    cancel(reason) {
      chunks.length = 0;
      try { return reader.cancel(reason); } catch {}
    }
  });
}

const MIME_BY_EXT = Object.freeze({
  html: 'text/html', htm: 'text/html', xhtml: 'application/xhtml+xml',
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript',
  json: 'application/json', map: 'application/json', webmanifest: 'application/manifest+json',
  wasm: 'application/wasm', xml: 'application/xml', txt: 'text/plain', csv: 'text/csv',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac',
  pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip',
  vtt: 'text/vtt', srt: 'text/plain', m3u8: 'application/vnd.apple.mpegurl', mpd: 'application/dash+xml'
});

function inferMimeFromPath(pathname) {
  try {
    const ext = /\.([a-z0-9]+)$/i.exec(String(pathname || '').split('?')[0].split('#')[0]);
    return ext ? (MIME_BY_EXT[ext[1].toLowerCase()] || '') : '';
  } catch { return ''; }
}

// Pick the effective MIME type. A real declared type wins; a missing or generic octet-stream
// type is inferred from the URL path extension so rewritten text and media still work.
function effectiveMime(declared, pathname) {
  const raw = String(declared || '').split(';')[0].toLowerCase().trim();
  if (raw && raw !== 'application/octet-stream' && raw !== 'binary/octet-stream') return { mime: raw, source: 'header' };
  const inferred = inferMimeFromPath(pathname);
  if (inferred) return { mime: inferred, source: 'inferred' };
  return { mime: raw || 'application/octet-stream', source: raw ? 'header' : 'default' };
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
  const noCache = options.noCache === true;
  const timing = options.timing || null;
  if (!noCache && options.method === 'GET' && !options.range) {
    const cacheLookupStarted = performance.now();
    const cached = cacheGet(key);
    if (timing) timing.cacheLookupMs = (timing.cacheLookupMs || 0) + (performance.now() - cacheLookupStarted);
    if (cached) {
      return {
        buffered: true,
        status: cached.status,
        headers: plainToHeaders(cached.headers),
        body: cached.body,
        finalUrl: new URL(cached.finalUrl),
        redirects: cached.redirects,
        address: cached.address,
        hadSetCookie: false,
        cache: 'HIT'
      };
    }
  }
  const joinable = options.method === 'GET' || options.method === 'HEAD';
  if (!noCache && allowJoin && joinable && inflight.has(key)) {
    let shared;
    try { shared = await inflight.get(key); } catch (error) { throw error; }
    if (shared && shared.buffered) return { ...shared, headers: plainToHeaders(headersToPlain(shared.headers)), cache: 'DEDUPED' };
    if (options.signal && options.signal.aborted) throw proxyError(499, 'CANCELLED', 'The request was cancelled.');
    return acquireUpstream(key, tryFetch, options, false);
  }
  const task = (async () => {
    const { response, finalUrl, redirects, address, cookieUpdates, hadSetCookie } = await tryFetch();
    const status = response.status;
    const responseSetCookie = Boolean(hadSetCookie || Number(cookieUpdates) > 0);
    const mimeInfo = effectiveMime(response.headers.get('content-type') || 'application/octet-stream', finalUrl.pathname);
    const mime = mimeInfo.mime;
    const mimeSource = mimeInfo.source;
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
        cookieUpdates: Number(cookieUpdates) || 0,
        hadSetCookie: responseSetCookie,
        cache: 'BYPASS'
      };
    }
    // Text-like responses are buffered (bounded) so they can be rewritten and cached.
    if (types.isHtml || types.isCss || types.isJs || types.isJson) {
      const limit = types.isJson ? MAX_JSON_BYTES : (types.isHtml ? MAX_HTML_BYTES : MAX_TEXT_BYTES);
      const length = parseContentLength(response.headers.get('content-length'));
      if (Number.isFinite(length) && length > limit) {
        try { await response.body?.cancel(); } catch {}
        throw proxyError(502, 'TOO_LARGE', 'The response is larger than the proxy size limit for this content type.');
      }
      const downloadStarted = performance.now();
      const read = await readUpTo(response, limit);
      if (timing) timing.downloadMs = performance.now() - downloadStarted;
      if (read.overflow) {
        try { await read.reader.cancel(); } catch {}
        throw proxyError(502, 'TOO_LARGE', 'The response is larger than the proxy size limit for this content type.');
      }
      const headers = new Headers(response.headers);
      const encoding = headers.get('content-encoding');
      const rawBody = read.buffer;
      let body = rawBody;
      let rawEncoding = '';
      if (encoding) {
        const decompressStarted = performance.now();
        body = await decompressBody(body, encoding, limit);
        if (timing) timing.decompressMs += performance.now() - decompressStarted;
        const encodings = String(encoding).toLowerCase().split(',').map((part) => part.trim()).filter(Boolean);
        if (encodings.length === 1) rawEncoding = encodings[0] === 'x-gzip' ? 'gzip' : encodings[0];
        headers.delete('content-encoding');
      }
      headers.delete('content-length');
      try { headers.delete('transfer-encoding'); } catch {}
      const entry = {
        buffered: true,
        status,
        headers,
        body,
        rawBody: rawEncoding ? rawBody : null,
        rawEncoding,
        mime,
        mimeSource,
        finalUrl,
        redirects,
        address,
        cookieUpdates: Number(cookieUpdates) || 0,
        hadSetCookie: responseSetCookie,
        cache: noCache ? 'BYPASS' : 'MISS'
      };
      // A public asset that also sets an analytics/geolocation cookie can still be cached when
      // the upstream explicitly allows shared caching; the Set-Cookie is never stored or replayed.
      const setCookieBlocksCache = responseSetCookie && !explicitSharedCache(headers);
      if (!noCache && !setCookieBlocksCache && options.method === 'GET' && status === 200) {
        const ttl = computeCacheTtl(headers, mime, true, !options.noHeuristicCache);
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
    // Small, explicitly cacheable binaries (images, fonts, documents) stream to the browser
    // immediately while a copy is collected for the bounded cache. This removes the full
    // upstream-download delay before first byte and still caches complete responses only.
    if (!noCache && !types.isMedia && options.method === 'GET' && status === 200) {
      const binaryTtl = computeCacheTtl(response.headers, mime, false);
      const declaredLength = parseContentLength(response.headers.get('content-length'));
      if (binaryTtl > 0 && Number.isFinite(declaredLength) && declaredLength >= 0 && declaredLength <= RESPONSE_CACHE_MAX_OBJECT) {
        const cacheHeaders = new Headers(response.headers);
        cacheHeaders.delete('content-length');
        try { cacheHeaders.delete('set-cookie'); } catch {}
        try { cacheHeaders.delete('transfer-encoding'); } catch {}
        // Anonymous public images/fonts may legitimately carry Set-Cookie (for example CDN
        // geolocation). The cached body is public and the upstream Set-Cookie is not replayed.
        const expires = Date.now() + binaryTtl;
        return {
          buffered: false,
          stream: true,
          response,
          status,
          headers: new Headers(response.headers),
          mime,
          mimeSource,
          finalUrl,
          redirects,
          address,
          cookieUpdates: Number(cookieUpdates) || 0,
          hadSetCookie: responseSetCookie,
          cache: 'MISS',
          streamCache: {
            maxBytes: RESPONSE_CACHE_MAX_OBJECT,
            expires,
            store: (buffer) => {
              if (!buffer || buffer.byteLength > RESPONSE_CACHE_MAX_OBJECT || expires <= Date.now()) return;
              cacheSet(key, {
                status,
                headers: headersToPlain(cacheHeaders),
                body: buffer,
                finalUrl: finalUrl.href,
                redirects,
                address,
                expires
              });
            }
          }
        };
      }
    }
    // Everything else streams through without buffering.
    return {
      buffered: false,
      stream: true,
      response,
      status,
      headers: new Headers(response.headers),
      mime,
      mimeSource,
      finalUrl,
      redirects,
      address,
      cookieUpdates: Number(cookieUpdates) || 0,
      hadSetCookie: responseSetCookie,
      cache: 'BYPASS'
    };
  })();
  if (!noCache && allowJoin && joinable) inflight.set(key, task);
  try {
    return await task;
  } finally {
    if (!noCache && allowJoin && inflight.get(key) === task) inflight.delete(key);
  }
}

// ---------- Public inspection / scraping engine ----------
function stripHtmlTags(value) {
  return decodeEntities(String(value || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function parseHtmlAttrs(tag) {
  const attrs = {};
  const inner = String(tag || '').replace(/^<\s*[^\s/>]+/, '').replace(/\/?\s*>$/, '');
  const re = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  let guard = 0;
  while ((match = re.exec(inner)) && guard < 120) {
    guard += 1;
    const key = match[1].toLowerCase();
    if (Object.prototype.hasOwnProperty.call(attrs, key)) continue;
    attrs[key] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

function extractSrcsetUrls(value) {
  const text = String(value || '');
  const urls = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /[\s,]/.test(text[i])) i += 1;
    if (i >= text.length) break;
    const start = i;
    while (i < text.length && !/\s/.test(text[i])) i += 1;
    let url = text.slice(start, i);
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      while (i < text.length && /\s/.test(text[i])) i += 1;
      while (i < text.length && text[i] !== ',') i += 1;
      if (i < text.length) i += 1;
    }
    if (url) urls.push(url);
  }
  return urls;
}

function summarizeJson(value, depth = 0) {
  if (value === null) return null;
  if (Array.isArray(value)) {
    if (depth >= 3) return `[Array(${value.length})]`;
    return value.slice(0, 5).map((item) => summarizeJson(item, depth + 1));
  }
  if (typeof value === 'object') {
    if (depth >= 3) return '[Object]';
    const out = {};
    for (const key of Object.keys(value).slice(0, 20)) out[key] = summarizeJson(value[key], depth + 1);
    return out;
  }
  if (typeof value === 'string') return value.length > 500 ? value.slice(0, 500) + '…' : value;
  return value;
}

function summarizeJsonDocument(parsed) {
  const isArray = Array.isArray(parsed);
  const type = parsed === null ? 'null' : isArray ? 'array' : typeof parsed;
  const keys = parsed && typeof parsed === 'object' && !isArray ? Object.keys(parsed) : [];
  return {
    type,
    keyCount: keys.length,
    keys: keys.slice(0, 40),
    truncated: keys.length > 40,
    length: isArray ? parsed.length : undefined,
    sample: summarizeJson(parsed, 0)
  };
}

function classifyCompatibility(kind, signals) {
  if (kind === 'json') {
    return {
      primary: 'api-driven',
      categories: ['api-driven'],
      status: 'supported',
      limitations: [],
      signals: { isJson: true }
    };
  }
  const categories = [];
  const limitations = [];
  let status = 'supported';
  const add = (cat) => { if (!categories.includes(cat)) categories.push(cat); };
  const soften = () => { if (status === 'supported') status = 'limited'; };
  if (signals.restricted) {
    add('restricted');
    status = 'unsupported';
    limitations.push('This page shows signs of a CAPTCHA, anti-bot challenge, access restriction or paywall. The proxy does not bypass these protections; use Open original.');
  }
  if (signals.hasWebRTC) {
    add('webrtc');
    soften();
    limitations.push('WebRTC media and UDP run in the browser, not through the HTTP proxy. The proxy injects STUN/TURN ICE servers when configured, so direct or TURN-relayed calls can work in a supporting browser; cloud gaming and restrictive networks may still need Open original.');
  }
  if (signals.hasWebSocket) {
    add('websocket');
    soften();
    limitations.push('WebSockets are relayed only when a long-running gateway (proxy-server.mjs, warp-gateway.mjs or WEB_PROXY_WS_GATEWAY_URL) is reachable; Netlify Functions alone cannot accept upgrades. Without the gateway real-time features fail.');
  }
  if (signals.hasWebGL) {
    add('webgl-game');
    add('html5-game');
  } else if (signals.hasCanvas && signals.hasGameLoop) {
    add('html5-game');
  }
  if (signals.hasMedia) {
    add('media');
    soften();
    limitations.push('HTTP video/audio and Range requests are relayed. EME/DRM is passed through untouched and never decrypted or bypassed; protected playback still needs a browser CDM, the site licence server and official site playback. Use Open original for protected video.');
  }
  if (signals.isApiDriven) add('api-driven');
  if (signals.requiresJavaScript) add('javascript-application');
  if (signals.hasPasswordField || signals.hasLoginForm) {
    add('auth-dependent');
    soften();
    limitations.push('Login cookies are kept in a host-isolated encrypted jar when WEB_PROXY_SESSION_SECRET is configured; without it, or across hosts, sign-in may fail. Some sites still need Open original for logged-in workflows.');
  }
  if (signals.hasServiceWorker) {
    soften();
    limitations.push('Service workers cannot register in the sandboxed /api/web iframe; they work only through the isolated site-origin gateway (PROXY_SITE_DOMAIN). Offline caching and background sync in the normal iframe remain unsupported.');
  }
  if (!categories.length) add('standard-html');
  const priority = ['restricted', 'webrtc', 'websocket', 'webgl-game', 'html5-game', 'media', 'api-driven', 'javascript-application', 'auth-dependent', 'standard-html'];
  const ordered = priority.filter((cat) => categories.includes(cat));
  return {
    primary: ordered[0] || categories[0],
    categories: ordered,
    status,
    limitations,
    signals: {
      webgl: Boolean(signals.hasWebGL),
      websocket: Boolean(signals.hasWebSocket),
      webrtc: Boolean(signals.hasWebRTC),
      serviceWorker: Boolean(signals.hasServiceWorker),
      auth: Boolean(signals.hasPasswordField || signals.hasLoginForm),
      media: Boolean(signals.hasMedia),
      apiDriven: Boolean(signals.isApiDriven),
      restricted: Boolean(signals.restricted),
      requiresJavaScript: Boolean(signals.requiresJavaScript)
    }
  };
}

function analyzeHtmlDocument(html, finalUrl) {
  const documentBase = finalUrl.href;
  let resourceBase = documentBase;
  const baseTag = /<base\b[^>]*>/i.exec(html);
  if (baseTag) {
    const baseAttrs = parseHtmlAttrs(baseTag[0]);
    if (baseAttrs.href) {
      const resolvedBase = absolutize(documentBase, baseAttrs.href);
      if (resolvedBase) resourceBase = resolvedBase;
    }
  }
  const resolve = (raw) => {
    if (!raw || shouldSkipUrl(raw)) return null;
    return absolutize(resourceBase, String(raw).trim());
  };
  const metadata = {
    title: '',
    description: '',
    language: '',
    canonical: '',
    robots: '',
    charset: '',
    viewport: '',
    themeColor: '',
    manifest: '',
    openGraph: { title: '', description: '', image: '', url: '', type: '', siteName: '' },
    twitter: { card: '', title: '', description: '', image: '' }
  };
  const resources = { links: [], images: [], scripts: [], stylesheets: [], media: [], iframes: [], forms: [], jsonEndpoints: [] };
  const seen = {
    links: new Set(), images: new Set(), scripts: new Set(), stylesheets: new Set(),
    media: new Set(), iframes: new Set(), endpoints: new Set()
  };
  const stats = {
    externalScriptCount: 0, inlineScriptCount: 0, moduleScripts: 0, stylesheetCount: 0,
    inlineStyleBlocks: 0, imageCount: 0, linkCount: 0, formCount: 0, scriptTags: 0
  };

  const htmlTag = /<html\b[^>]*>/i.exec(html);
  if (htmlTag) {
    const attrs = parseHtmlAttrs(htmlTag[0]);
    if (attrs.lang) metadata.language = attrs.lang.slice(0, 40);
  }
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  if (titleTag) metadata.title = stripHtmlTags(titleTag[1]).slice(0, 300);

  let metaCount = 0;
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (++metaCount > 250) break;
    const attrs = parseHtmlAttrs(match[0]);
    if (attrs.charset) metadata.charset = attrs.charset.slice(0, 40);
    if (attrs['http-equiv'] && /content-type/i.test(attrs['http-equiv']) && attrs.content) {
      const cs = /charset\s*=\s*([^;\s"']+)/i.exec(attrs.content);
      if (cs && !metadata.charset) metadata.charset = cs[1].slice(0, 40);
    }
    const content = attrs.content || '';
    const name = String(attrs.name || '').toLowerCase();
    const property = String(attrs.property || '').toLowerCase();
    if (name === 'description' && !metadata.description) metadata.description = content.slice(0, 500);
    else if (name === 'robots') metadata.robots = content.slice(0, 120);
    else if (name === 'viewport') metadata.viewport = content.slice(0, 200);
    else if (name === 'theme-color') metadata.themeColor = content.slice(0, 40);
    else if (name === 'twitter:card') metadata.twitter.card = content.slice(0, 80);
    else if (name === 'twitter:title') metadata.twitter.title = content.slice(0, 300);
    else if (name === 'twitter:description') metadata.twitter.description = content.slice(0, 500);
    else if (name === 'twitter:image' || property === 'twitter:image') metadata.twitter.image = resolve(content) || content.slice(0, 500);
    if (property === 'og:title') metadata.openGraph.title = content.slice(0, 300);
    else if (property === 'og:description') metadata.openGraph.description = content.slice(0, 500);
    else if (property === 'og:image') metadata.openGraph.image = resolve(content) || content.slice(0, 500);
    else if (property === 'og:url') metadata.openGraph.url = resolve(content) || content.slice(0, 500);
    else if (property === 'og:type') metadata.openGraph.type = content.slice(0, 80);
    else if (property === 'og:site_name') metadata.openGraph.siteName = content.slice(0, 120);
  }
  if (!metadata.title && metadata.openGraph.title) metadata.title = metadata.openGraph.title;
  if (!metadata.description && metadata.openGraph.description) metadata.description = metadata.openGraph.description;

  const pagination = { next: null, prev: null, pages: [], detected: false };
  const pageUrls = new Set();
  let linkTags = 0;
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    if (++linkTags > 250) break;
    const attrs = parseHtmlAttrs(match[0]);
    const rel = String(attrs.rel || '').toLowerCase().split(/\s+/).filter(Boolean);
    const url = resolve(attrs.href);
    if (!url) continue;
    if (rel.includes('stylesheet')) {
      stats.stylesheetCount += 1;
      if (!seen.stylesheets.has(url) && resources.stylesheets.length < MAX_INSPECT_STYLES) {
        seen.stylesheets.add(url);
        resources.stylesheets.push({ url, media: attrs.media || '', title: attrs.title || '' });
      }
    }
    if (rel.includes('canonical') && !metadata.canonical) metadata.canonical = url;
    if (rel.includes('manifest') && !metadata.manifest) metadata.manifest = url;
    if (rel.includes('next') && !pagination.next) pagination.next = url;
    if (rel.includes('prev') && !pagination.prev) pagination.prev = url;
    if (rel.includes('preload') && /fetch|json/i.test(attrs.as || '')) {
      if (!seen.endpoints.has(url) && resources.jsonEndpoints.length < MAX_INSPECT_ENDPOINTS) {
        seen.endpoints.add(url);
        resources.jsonEndpoints.push(url);
      }
    }
  }
  if (metadata.canonical && /(?:\/page\/|[?&](?:page|p|offset)=\d+)/i.test(metadata.canonical)) pageUrls.add(metadata.canonical);

  const inlineSamples = [];
  let inlineSampleBytes = 0;
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = parseHtmlAttrs('<script ' + match[1] + '>');
    const content = match[2] || '';
    const src = resolve(attrs.src);
    const isModule = String(attrs.type || '').toLowerCase() === 'module';
    const hasSrc = Boolean(attrs.src);
    stats.scriptTags += 1;
    if (hasSrc) {
      stats.externalScriptCount += 1;
      if (isModule) stats.moduleScripts += 1;
      if (src && !seen.scripts.has(src) && resources.scripts.length < MAX_INSPECT_SCRIPTS) {
        seen.scripts.add(src);
        resources.scripts.push({ url: src, type: attrs.type || 'text/javascript', module: isModule, async: Object.prototype.hasOwnProperty.call(attrs, 'async'), defer: Object.prototype.hasOwnProperty.call(attrs, 'defer'), inline: false, bytes: 0 });
      }
    }
    const inlineText = content.trim();
    if (inlineText) {
      stats.inlineScriptCount += 1;
      if (isModule) stats.moduleScripts += 1;
      if (resources.scripts.length < MAX_INSPECT_SCRIPTS) {
        resources.scripts.push({ url: null, type: attrs.type || 'text/javascript', module: isModule, async: false, defer: false, inline: true, bytes: Buffer.byteLength(content) });
      }
      if (inlineSampleBytes < 600 * 1024) {
        const sample = content.slice(0, 200 * 1024);
        inlineSamples.push(sample);
        inlineSampleBytes += sample.length;
      }
    }
  }
  for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
    if (match[1] && match[1].trim()) stats.inlineStyleBlocks += 1;
  }

  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    stats.imageCount += 1;
    const attrs = parseHtmlAttrs(match[0]);
    const addImage = (raw, source) => {
      const url = resolve(raw);
      if (!url || seen.images.has(url) || resources.images.length >= MAX_INSPECT_IMAGES) return;
      seen.images.add(url);
      resources.images.push({ url, alt: attrs.alt || '', source });
    };
    addImage(attrs.src, 'src');
    addImage(attrs['data-src'], 'lazy');
    addImage(attrs['data-original'], 'lazy');
    addImage(attrs['data-lazy-src'], 'lazy');
    for (const srcsetValue of [attrs.srcset, attrs['data-srcset']]) {
      if (!srcsetValue) continue;
      for (const candidate of extractSrcsetUrls(srcsetValue)) addImage(candidate, 'srcset');
    }
  }

  let mediaTags = 0;
  for (const match of html.matchAll(/<(video|audio)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)) {
    mediaTags += 1;
    const tag = parseHtmlAttrs('<' + match[1] + ' ' + match[2] + '>');
    const addMedia = (raw, type) => {
      const url = resolve(raw);
      if (!url || seen.media.has(url) || resources.media.length >= MAX_INSPECT_MEDIA) return;
      seen.media.add(url);
      resources.media.push({ url, tag: match[1].toLowerCase(), type: type || '' });
    };
    addMedia(tag.src, tag.type || '');
    for (const inner of match[3].matchAll(/<source\b[^>]*>/gi)) {
      const sourceAttrs = parseHtmlAttrs(inner[0]);
      addMedia(sourceAttrs.src, sourceAttrs.type || '');
    }
  }

  for (const match of html.matchAll(/<(?:iframe|embed)\b[^>]*>/gi)) {
    const attrs = parseHtmlAttrs(match[0]);
    const url = resolve(attrs.src);
    if (url && !seen.iframes.has(url) && resources.iframes.length < MAX_INSPECT_IFRAMES) {
      seen.iframes.add(url);
      resources.iframes.push({ url, title: attrs.title || '', tag: /^<embed/i.test(match[0]) ? 'embed' : 'iframe' });
    }
  }

  const formsSeen = [];
  for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form\s*>/gi)) {
    if (resources.forms.length >= MAX_INSPECT_FORMS) break;
    const attrs = parseHtmlAttrs('<form ' + match[1] + '>');
    const inner = match[2] || '';
    const action = resolve(attrs.action || '') || documentBase;
    let passwordFields = 0;
    let inputCount = 0;
    for (const input of inner.matchAll(/<input\b[^>]*>/gi)) {
      inputCount += 1;
      const ia = parseHtmlAttrs(input[0]);
      if (String(ia.type || '').toLowerCase() === 'password') passwordFields += 1;
    }
    const method = String(attrs.method || 'get').toUpperCase();
    const login = passwordFields > 0 || /(?:login|log-in|signin|sign-in|\/auth|oauth|session)/i.test(action);
    stats.formCount += 1;
    formsSeen.push({ action, method, passwordFields, inputs: inputCount, login, id: attrs.id || '', name: attrs.name || '' });
    resources.forms.push({ action, method, passwordFields, inputs: inputCount, login });
  }

  let anchorsSeen = 0;
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    if (anchorsSeen > 700) break;
    anchorsSeen += 1;
    const attrs = parseHtmlAttrs('<a ' + match[1] + '>');
    const href = attrs.href;
    if (!href || shouldSkipUrl(href)) continue;
    const url = resolve(href);
    if (!url) continue;
    let parsed;
    try { parsed = new URL(url); } catch { continue; }
    stats.linkCount += 1;
    const text = stripHtmlTags(match[2]).slice(0, 120);
    const rel = String(attrs.rel || '').toLowerCase();
    const nextByRel = /\bnext\b/.test(rel);
    const prevByRel = /\bprev\b/.test(rel);
    const looksNext = nextByRel || (/^(?:next|next page|older|»|›|→)$/i.test(text) && /page|p=|offset|\d/i.test(parsed.pathname + parsed.search));
    const looksPrev = prevByRel || (/^(?:prev|previous|newer|«|‹|←)$/i.test(text) && /page|p=|offset|\d/i.test(parsed.pathname + parsed.search));
    if (looksNext && !pagination.next) pagination.next = url;
    if (looksPrev && !pagination.prev) pagination.prev = url;
    if (/(?:\/page\/|[?&](?:page|p|offset)=\d+)/i.test(parsed.pathname + parsed.search)) pageUrls.add(url);
    if (!seen.links.has(url) && resources.links.length < MAX_INSPECT_LINKS) {
      seen.links.add(url);
      resources.links.push({ url, text, rel, internal: parsed.host === finalUrl.host });
    }
  }
  pagination.pages = [...pageUrls].slice(0, 20);
  pagination.detected = Boolean(pagination.next || pagination.prev || pagination.pages.length);

  const inlineCode = inlineSamples.join('\n');
  let fetchCalls = 0;
  let xhrCalls = 0;
  const endpointPatterns = [
    /\bfetch\s*\(\s*["'`]([^"'`)]+)["'`]/g,
    /\.open\s*\(\s*["'][A-Za-z]+["']\s*,\s*["']([^"']+)["']/g,
    /\baxios(?:\.[a-z]+)?\s*\(\s*\{[^}]*\burl\s*:\s*["']([^"']+)["']/gi,
    /\baxios(?:\.[a-z]+)?\s*\(\s*["']([^"']+)["']/gi
  ];
  fetchCalls = (inlineCode.match(/\bfetch\s*\(/g) || []).length;
  xhrCalls = (inlineCode.match(/\bnew\s+XMLHttpRequest\b|\.open\s*\(\s*["'][A-Za-z]+["']\s*,/g) || []).length;
  for (const pattern of endpointPatterns) {
    for (const match of inlineCode.matchAll(pattern)) {
      if (resources.jsonEndpoints.length >= MAX_INSPECT_ENDPOINTS) break;
      const raw = match[1];
      if (!raw || raw.includes('${')) continue;
      const url = resolve(raw);
      if (!url || seen.endpoints.has(url)) continue;
      seen.endpoints.add(url);
      resources.jsonEndpoints.push(url);
    }
  }

  const hasWebGL = /getContext\s*\(\s*["'`](?:webgl2?|experimental-webgl)["'`]/i.test(inlineCode);
  const hasWebSocket = /\bnew\s+WebSocket\b|\bWebSocket\s*\(/.test(inlineCode);
  const hasWebRTC = /\bRTCPeerConnection\b|\bgetUserMedia\b|webkitGetUserMedia/.test(inlineCode);
  const hasServiceWorker = /serviceWorker\s*\.\s*register|navigator\s*\.\s*serviceWorker/.test(inlineCode);
  const hasGameLoop = /\brequestAnimationFrame\b/.test(inlineCode);
  const hasCanvas = /<canvas\b/i.test(html);
  const hasPasswordField = formsSeen.some((form) => form.passwordFields > 0) || /<input\b[^>]*type\s*=\s*["']?password/i.test(html);
  const hasLoginForm = formsSeen.some((form) => form.login);
  const hasMedia = mediaTags > 0;
  const hasImportMap = /<script\b[^>]*\btype\s*=\s*["']?importmap\b/i.test(html);
  const hasNoscript = /<noscript\b/i.test(html);
  const hasDynamicRoot = /\bid\s*=\s*["'](?:app|root|__next|__nuxt|svelte|main)["']/i.test(html);
  const isApiDriven = resources.jsonEndpoints.length > 0 || fetchCalls > 0 || xhrCalls > 0;
  const bodyTextSample = stripHtmlTags(html.slice(0, 24000)).slice(0, 600);
  const titleLower = metadata.title.trim().toLowerCase();
  const restricted = /\bcf-chl(?:-|\b)|cf-turnstile|g-recaptcha|h-captcha/i.test(html)
    || /^just a moment\.{0,3}$/i.test(titleLower)
    || /checking your browser before accessing|verify you are human|enable javascript and cookies to continue|attention required!\s*\|\s*cloudflare/i.test(titleLower + ' ' + bodyTextSample.toLowerCase());
  const requiresJavaScript = hasDynamicRoot || stats.moduleScripts > 0 || (stats.externalScriptCount + stats.inlineScriptCount >= 3)
    || hasWebGL || hasWebSocket || hasWebRTC || hasGameLoop || isApiDriven;
  const signals = {
    restricted,
    hasWebGL,
    hasWebSocket,
    hasWebRTC,
    hasServiceWorker,
    hasGameLoop,
    hasCanvas,
    hasPasswordField,
    hasLoginForm,
    hasMedia,
    isApiDriven,
    requiresJavaScript
  };
  const compatibility = classifyCompatibility('html', signals);
  const analysis = {
    scriptCount: stats.externalScriptCount + stats.inlineScriptCount,
    externalScriptCount: stats.externalScriptCount,
    inlineScriptCount: stats.inlineScriptCount,
    moduleScripts: stats.moduleScripts,
    stylesheetCount: stats.stylesheetCount,
    inlineStyleBlocks: stats.inlineStyleBlocks,
    imageCount: stats.imageCount,
    linkCount: stats.linkCount,
    formCount: stats.formCount,
    jsonEndpointCount: resources.jsonEndpoints.length,
    hasCanvas,
    hasWebGL,
    hasWebSocket,
    hasWebRTC,
    hasServiceWorker,
    hasImportMap,
    hasManifest: Boolean(metadata.manifest),
    hasNoscript,
    hasDynamicRoot,
    hasPasswordField,
    hasMedia,
    fetchCalls,
    xhrCalls,
    requiresJavaScript
  };
  return { metadata, resources, pagination, analysis, compatibility };
}

// ---------- Cache, concurrency and rate limiting helpers ----------
function inspectCacheGet(key) {
  const entry = inspectCache.get(key);
  if (!entry) return null;
  if (entry.expires <= Date.now()) {
    inspectCache.delete(key);
    inspectCacheBytes -= entry.size || 0;
    return null;
  }
  inspectCache.delete(key);
  inspectCache.set(key, entry);
  return JSON.parse(JSON.stringify(entry.value));
}

function inspectCacheSet(key, value) {
  let serialized;
  try { serialized = JSON.stringify(value); } catch { return; }
  const size = Buffer.byteLength(serialized);
  if (size > 512 * 1024) return;
  const existing = inspectCache.get(key);
  if (existing) {
    inspectCache.delete(key);
    inspectCacheBytes -= existing.size || 0;
  }
  while (inspectCache.size >= MAX_INSPECT_CACHE_ENTRIES || inspectCacheBytes + size > MAX_INSPECT_CACHE_BYTES) {
    const first = inspectCache.keys().next();
    if (first.done) break;
    const old = inspectCache.get(first.value);
    if (old) inspectCacheBytes -= old.size || 0;
    inspectCache.delete(first.value);
  }
  inspectCache.set(key, { expires: Date.now() + INSPECT_CACHE_TTL_MS, size, value: JSON.parse(serialized) });
  inspectCacheBytes += size;
}

function acquireInspectSlot() {
  if (inspectActive < INSPECT_CONCURRENCY) {
    inspectActive += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => inspectWaiters.push(resolve));
}

function releaseInspectSlot() {
  const next = inspectWaiters.shift();
  if (next) {
    next();
  } else {
    inspectActive = Math.max(0, inspectActive - 1);
  }
}

async function withInspectSlot(fn) {
  await acquireInspectSlot();
  try {
    return await fn();
  } finally {
    releaseInspectSlot();
  }
}

function clientIpFrom(context, request) {
  const raw = (context && (context.ip || context.clientIp))
    || (request && request.headers ? request.headers.get('x-nf-client-connection-ip') : '')
    || 'unknown';
  return safeHeaderValue(String(raw)).slice(0, 80) || 'unknown';
}

function checkRateLimit(request, context) {
  const cfg = rateLimitConfig();
  const ip = clientIpFrom(context, request);
  const now = Date.now();
  const ratePerMs = cfg.limitPerMinute / 60000;
  let bucket = rateBuckets.get(ip);
  if (!bucket) {
    while (rateBuckets.size >= RATE_LIMIT_MAX_CLIENTS) {
      const oldest = rateBuckets.keys().next().value;
      if (oldest === undefined) break;
      rateBuckets.delete(oldest);
    }
    bucket = { tokens: cfg.burst, updated: now };
    rateBuckets.set(ip, bucket);
  } else {
    const elapsed = Math.max(0, now - bucket.updated);
    bucket.tokens = Math.min(cfg.burst, bucket.tokens + elapsed * ratePerMs);
    bucket.updated = now;
  }
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return null;
  }
  return { retryAfterSeconds: Math.max(1, Math.ceil((1 - bucket.tokens) / ratePerMs / 1000)), config: cfg };
}

async function inspectPublicTarget(targetUrl, clientSignal) {
  const startedAt = Date.now();
  const target = await validateTarget(targetUrl);
  const validateMs = Date.now() - startedAt;
  const key = target.url.href;
  const cached = inspectCacheGet(key);
  if (cached) {
    cached.cached = true;
    cached.timing = { ...(cached.timing || {}), totalMs: Date.now() - startedAt, validateMs };
    return { result: cached, cache: 'HIT' };
  }
  const upstreamStarted = Date.now();
  const built = await withInspectSlot(async () => {
    const fetched = await fetchWithRedirects(target, {
      method: 'GET',
      headers: {
        'User-Agent': process.env.WEB_PROXY_USER_AGENT || DEFAULT_UA,
        'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept-Encoding': 'gzip, deflate, br'
      },
      signal: clientSignal
    });
    const response = fetched.response;
    const status = response.status;
    const contentType = safeHeaderValue(response.headers.get('content-type') || 'application/octet-stream');
    const mimeInfo = effectiveMime(contentType, fetched.finalUrl.pathname);
    const mime = mimeInfo.mime || contentType.split(';')[0].toLowerCase().trim() || 'application/octet-stream';
    const types = classifyMime(mime);
    const declaredLength = parseContentLength(response.headers.get('content-length'));
    const declaredSize = Number.isFinite(declaredLength) && declaredLength >= 0 ? declaredLength : null;
    const common = {
      finalUrl: fetched.finalUrl.href,
      status,
      mime,
      redirects: fetched.redirects,
      dns: { host: target.host, addresses: target.addresses }
    };
    if (types.isHtml || types.isJson) {
      const limit = types.isJson ? MAX_INSPECT_JSON_BYTES : MAX_INSPECT_HTML_BYTES;
      if (declaredSize != null && declaredSize > limit) {
        try { await response.body?.cancel(); } catch {}
        throw proxyError(502, 'TOO_LARGE', 'The page is larger than the inspection size limit.');
      }
      const read = await readUpTo(response, limit);
      if (read.overflow) {
        try { await read.reader.cancel(); } catch {}
        throw proxyError(502, 'TOO_LARGE', 'The page is larger than the inspection size limit.');
      }
      let buffer = read.buffer;
      const encoding = response.headers.get('content-encoding');
      if (encoding) buffer = await decompressBody(buffer, encoding, limit);
      if (buffer.byteLength > limit) throw proxyError(502, 'TOO_LARGE', 'The page is larger than the inspection size limit.');
      if (types.isJson) {
        let parsed;
        try { parsed = JSON.parse(buffer.toString('utf8')); } catch { throw proxyError(502, 'INVALID_JSON', 'The website returned invalid JSON.'); }
        return {
          ...common,
          kind: 'json',
          sizeBytes: buffer.byteLength,
          json: summarizeJsonDocument(parsed),
          compatibility: classifyCompatibility('json', {})
        };
      }
      const html = decodeBody(buffer, contentType, true);
      const parsedHtml = analyzeHtmlDocument(html, fetched.finalUrl);
      return { ...common, kind: 'html', sizeBytes: buffer.byteLength, ...parsedHtml };
    }
    try { await response.body?.cancel(); } catch {}
    return { ...common, kind: 'resource', sizeBytes: declaredSize, compatibility: null };
  });
  const upstreamMs = Date.now() - upstreamStarted;
  const result = {
    ok: true,
    kind: built.kind,
    requestedUrl: target.url.href,
    finalUrl: built.finalUrl || target.url.href,
    status: built.status,
    mime: built.mime,
    sizeBytes: built.sizeBytes,
    cached: false,
    dns: built.dns,
    redirects: built.redirects,
    timing: { totalMs: Date.now() - startedAt, validateMs, upstreamMs },
    ...(built.kind === 'html' || built.kind === 'json' || built.kind === 'resource' ? {} : {})
  };
  if (built.kind === 'html') Object.assign(result, { metadata: built.metadata, resources: built.resources, pagination: built.pagination, analysis: built.analysis, compatibility: built.compatibility });
  else if (built.kind === 'json') Object.assign(result, { json: built.json, compatibility: built.compatibility });
  else result.compatibility = null;
  if (built.status === 200) inspectCacheSet(key, result);
  return { result, cache: 'MISS' };
}

function realtimeEndpointFor(request, context) {
  const raw = (context && context.realtimeEndpoint) || process.env.WEB_PROXY_WS_GATEWAY_URL || '';
  const value = String(raw || '').trim();
  if (!value) return '';
  try {
    const u = new URL(value);
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return '';
    if (u.username || u.password) return '';
    return u.href;
  } catch {
    return '';
  }
}

// Five-minute HMAC ticket: authorises WSS only to the exact upstream page hostname.
// The Cloudflare Worker verifies this with the shared WEB_PROXY_SESSION_SECRET.
export function createWebSocketRelayToken(config, pageHost, now = Date.now()) {
  const secret = String(config && config.secret || '');
  const host = String(pageHost || '').toLowerCase().replace(/\.$/, '');
  if (secret.length < 16 || !host || host.length > 253 || isIP(host)
    || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)
    || host === 'localhost' || host.endsWith('.localhost')) return '';
  const expires = Math.floor(now / 1000) + 300;
  const payload = 'cm-ws-v1|' + host + '|' + expires;
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return expires + '.' + signature;
}

function buildIceConfig() {
  const stunUrls = String(process.env.WEB_PROXY_STUN_URLS || 'stun:stun.cloudflare.com:3478').split(/[\s,]+/).map((v) => v.trim()).filter((v) => /^stuns?:/i.test(v));
  const turnUrls = String(process.env.WEB_PROXY_TURN_URLS || '').split(/[\s,]+/).map((v) => v.trim()).filter((v) => /^turns?:/i.test(v));
  const turnSecret = String(process.env.WEB_PROXY_TURN_SECRET || '');
  const iceServers = [];
  if (stunUrls.length) iceServers.push({ urls: stunUrls.slice(0, 4) });
  let turnConfigured = false;
  let turnError = '';
  if (turnUrls.length && turnSecret.length >= 16) {
    const expires = Math.floor(Date.now() / 1000) + ICE_TTL_SECONDS;
    const username = `${expires}:${randomBytes(8).toString('hex')}`;
    const credential = createHmac('sha1', turnSecret).update(username).digest('base64');
    iceServers.push({ urls: turnUrls.slice(0, 4), username, credential });
    turnConfigured = true;
  } else if (turnUrls.length) {
    turnError = 'WEB_PROXY_TURN_SECRET (16+ characters) is required to issue TURN credentials.';
  }
  return {
    iceServers,
    stunConfigured: stunUrls.length > 0,
    turnConfigured,
    turnError,
    udpRelay: turnConfigured,
    ttlSeconds: ICE_TTL_SECONDS
  };
}

function sanitizeAuthHeader(value) {
  const v = safeHeaderValue(value);
  if (!v || v.length > 4096) return '';
  return v;
}

// One validated, pinned upstream request for the isolated site-origin gateway. It never follows
// redirects on the server, so native browser cookies stay on the originating site subdomain.
export async function siteOriginRequest(rawUrl, options = {}) {
  const target = await validateTarget(rawUrl);
  const plain = {};
  if (options.headers instanceof Headers) {
    for (const [key, value] of options.headers.entries()) plain[key] = value;
  } else if (options.headers && typeof options.headers === 'object') {
    for (const [key, value] of Object.entries(options.headers)) {
      if (value != null) plain[String(key).toLowerCase()] = String(value);
    }
  }
  const response = await fetchOnce({
    url: target.url.href,
    method: options.method || 'GET',
    body: options.body,
    headers: plain,
    addresses: target.addresses
  }, options.signal);
  return { response, target, finalUrl: target.url };
}

async function handleCookieSync(request, origin) {
  const config = sessionConfig();
  if (!config.enabled) {
    return json(503, { ok: false, error: sessionConfig().reason, code: 'LOGIN_SESSIONS_DISABLED' }, {}, origin);
  }
  if (request.method.toUpperCase() !== 'POST') {
    return json(405, { ok: false, error: 'Cookie sync only supports POST.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'POST, OPTIONS' }, origin);
  }
  const state = sessionFromRequest(request, config);
  const siteToken = safeHeaderValue(request.headers.get('x-cm-proxy-site') || '');
  let body;
  try {
    const raw = await readRequestBodyLimited(request, 16384);
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return json(400, { ok: false, error: 'Invalid cookie sync request.', code: 'INVALID_COOKIE_SYNC' }, {}, origin);
  }
  let targetUrl;
  try { targetUrl = new URL(String(body && body.url || '')); } catch { return json(400, { ok: false, error: 'Invalid page URL.', code: 'INVALID_URL' }, {}, origin); }
  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    return json(400, { ok: false, error: 'Only http:// and https:// pages can sync cookies.', code: 'BAD_SCHEME' }, {}, origin);
  }
  if (!siteToken || !verifySiteToken(config, state.jar, targetUrl.hostname, siteToken)) {
    return json(403, { ok: false, error: 'The page site token is missing or does not match this host.', code: 'SITE_TOKEN_INVALID' }, {}, origin);
  }
  const rawCookie = String(body && body.cookie || '').slice(0, 8192);
  if (!rawCookie || /[\r\n]/.test(rawCookie)) {
    return json(400, { ok: false, error: 'Invalid cookie value.', code: 'INVALID_COOKIE' }, {}, origin);
  }
  applySetCookie(state.jar, rawCookie, targetUrl.href);
  const sealed = sealJar(state.jar, config);
  if (!sealed) return json(507, { ok: false, error: 'The website cookie jar is too large for the browser cookie limit.', code: 'SESSION_TOO_LARGE' }, {}, origin);
  return json(200, { ok: true }, { 'Set-Cookie': sessionCookieHeader(sealed, config) }, origin);
}

function handleLogout(request, origin) {
  const config = sessionConfig();
  if (request.method.toUpperCase() !== 'POST') {
    return json(405, { ok: false, error: 'Logout only supports POST.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'POST, OPTIONS' }, origin);
  }
  return json(200, { ok: true, cleared: true }, { 'Set-Cookie': sessionCookieHeader('', config, { clear: true }) }, origin);
}

async function handleProxyFetch(request, targetUrl, context, initialTarget = null, timing = null) {
  const startedAt = Date.now();
  if (!timing) timing = createTiming();
  const reqUrl = new URL(request.url);
  const endpoint = `${reqUrl.origin}${reqUrl.pathname}`;
  const origin = requestOrigin(request);
  const method = request.method.toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return json(405, { ok: false, error: 'Method not allowed by the proxy.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS' }, origin);
  }
  const forwardMethod = method;
  // Local benchmark-only switches, active only when the server process explicitly opts in with
  // WEB_PROXY_BENCHMARK / WEB_PROXY_BENCHMARK_DISABLE_CACHE. Production leaves both unset.
  const benchmarkRaw = process.env.WEB_PROXY_BENCHMARK === '1' && safeHeaderValue(request.headers.get('x-cm-proxy-benchmark-mode') || '').toLowerCase() === 'raw';
  const benchmarkNoCache = process.env.WEB_PROXY_BENCHMARK_DISABLE_CACHE === '1';
  const wantsJson = (request.headers.get('accept') || '').includes('application/json') || reqUrl.searchParams.get('format') === 'json' || reqUrl.searchParams.get('format') === 'json';
  const policy = contentPolicy();
  const sessionCfg = sessionConfig();
  const sessionState = sessionFromRequest(request, sessionCfg);
  const cookieJar = sessionState.jar;
  const navigationRequest = isNavigationRequest(request);
  const incomingSiteToken = reqUrl.searchParams.get('__ps') || '';
  const firstHost = String(initialTarget && initialTarget.host ? initialTarget.host : (() => { try { return new URL(targetUrl).hostname.replace(/^\.+|\.+$/g, ''); } catch { return ''; } })()).toLowerCase();
  const tokenMatchesFirstHost = Boolean(sessionCfg.enabled && incomingSiteToken && firstHost && verifySiteToken(sessionCfg, cookieJar, firstHost, incomingSiteToken));
  const credentialed = Boolean(sessionCfg.enabled && (navigationRequest || tokenMatchesFirstHost));
  const authHeaderValue = credentialed ? sanitizeAuthHeader(request.headers.get('authorization') || '') : '';
  let targetCookies = '';
  try { targetCookies = sessionCfg.enabled && credentialed ? cookieHeaderFor(cookieJar, targetUrl) : ''; } catch { targetCookies = ''; }
  const hasClientAuth = Boolean(authHeaderValue);
  // Credentials that can reach an upstream (directly or on a navigation redirect) must bypass
  // every shared cache. Anonymous public assets can still use it while login sessions are on.
  const credentialsUpstream = Boolean(hasClientAuth || targetCookies || (sessionCfg.enabled && navigationRequest && cookieJar.cookies.length > 0));

  let body;
  if (!['GET', 'HEAD'].includes(forwardMethod)) {
    body = await readRequestBodyLimited(request, MAX_POST_BYTES);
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
    // Browsers may send a compressed request body (for example YouTube's gzip JSON API POSTs).
    // Pass the matching Content-Encoding so the upstream decodes the body instead of treating
    // compressed bytes as plain JSON/text. Only known encodings are forwarded.
    const reqEncoding = safeHeaderValue(request.headers.get('content-encoding') || '').toLowerCase();
    if (/^(gzip|deflate|br|zstd)$/.test(reqEncoding)) headers['Content-Encoding'] = reqEncoding;
  }
  if (range) headers['Range'] = range;
  const pageReferrer = upstreamRefererForRequest(request, endpoint);
  if (pageReferrer) headers.Referer = pageReferrer;
  if (!range && (forwardMethod === 'GET' || forwardMethod === 'HEAD')) {
    const inm = safeHeaderValue(request.headers.get('if-none-match') || '');
    const ims = safeHeaderValue(request.headers.get('if-modified-since') || '');
    if (inm) headers['If-None-Match'] = inm.slice(0, 512);
    if (ims) headers['If-Modified-Since'] = ims.slice(0, 128);
  }
  if (credentialed) {
    if (authHeaderValue) headers.Authorization = authHeaderValue;
  }
  const clientSignal = request.signal || (context && context.signal) || undefined;
  const fetchOptions = {
    method: forwardMethod,
    body,
    headers,
    signal: clientSignal,
    cookieJar,
    cookieConfig: sessionCfg,
    credentialed,
    navigationRequest,
    cookieHost: firstHost,
    timing
  };
  const tryFetch = () => fetchWithRedirects(initialTarget || new URL(targetUrl), fetchOptions);
  const cacheScope = credentialsUpstream ? `credentialed=${sessionState.jar.sid}` : 'anonymous';
  // Include the session runtime mode so a process that changes configuration never serves a
  // raw entry captured under the other mode (also keeps tests and config reloads deterministic).
  const keyBase = `${cacheVariantKey(request, targetUrl, forwardMethod)} scope=${cacheScope} sess=${sessionCfg.enabled ? 1 : 0}`;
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
      cookieUpdates: fetched.cookieUpdates || 0,
      hadSetCookie: Boolean(fetched.hadSetCookie || fetched.cookieUpdates),
      cache: 'BYPASS'
    };
  } else {
    result = await acquireUpstream(keyBase, tryFetch, { method: forwardMethod, signal: clientSignal, range: '', noCache: credentialsUpstream || benchmarkNoCache, timing, noHeuristicCache: Boolean(context && context.warpGateway) });
  }

  const upstreamStatus = result.status;
  const upstreamHeaders = result.headers;
  const upstreamType = safeHeaderValue(upstreamHeaders.get('content-type') || 'application/octet-stream');
  const mimeInfo = result.mime ? { mime: result.mime, source: result.mimeSource || 'header' } : effectiveMime(upstreamType, result.finalUrl && result.finalUrl.pathname);
  const mime = mimeInfo.mime || upstreamType.split(';')[0].toLowerCase().trim() || 'application/octet-stream';
  const mimeSource = mimeInfo.source || 'header';
  const effectiveUpstreamType = mimeSource === 'inferred' ? mime : upstreamType;
  const types = classifyMime(mime);
  const finalUrl = result.finalUrl;
  const finalHost = String(finalUrl.hostname || '').toLowerCase().replace(/\.$/, '');
  let siteToken = '';
  if (sessionCfg.enabled) {
    if (incomingSiteToken && verifySiteToken(sessionCfg, cookieJar, finalHost, incomingSiteToken)) siteToken = incomingSiteToken;
    else if (navigationRequest) siteToken = createSiteToken(sessionCfg, cookieJar, finalHost);
    else if (tokenMatchesFirstHost && finalHost === firstHost) siteToken = incomingSiteToken;
  }
  const loginPrivate = Boolean(sessionCfg.enabled && (targetCookies || hasClientAuth || types.isHtml));
  const htmlClientCookies = types.isHtml && sessionCfg.enabled ? cookiesForClient(cookieJar, finalUrl.href) : [];
  const htmlRealtimeEndpoint = types.isHtml ? realtimeEndpointFor(request, context) : '';
  const htmlRealtimeAuthToken = types.isHtml && htmlRealtimeEndpoint && sessionCfg.enabled ? createWebSocketRelayToken(sessionCfg, finalHost) : '';
  const htmlIce = types.isHtml ? buildIceConfig() : null;
  const htmlRuntime = types.isHtml ? {
    siteToken,
    sessions: sessionCfg.enabled,
    clientCookies: htmlClientCookies,
    realtimeEndpoint: htmlRealtimeEndpoint,
    realtimeAuthToken: htmlRealtimeAuthToken,
    iceServers: htmlIce.iceServers,
    referrer: pageReferrer,
    eme: true
  } : null;
  const preferredEnc = preferredEncoding(request) || 'identity';
  const finalKey = `final|${cacheVariantKey(request, targetUrl, forwardMethod)}|mime=${mime}|enc=${preferredEnc}|endpoint=${endpoint}|site=${shortCacheHash(siteToken)}|sessions=${sessionCfg.enabled ? 1 : 0}|runtime=${shortCacheHash(htmlRuntime ? JSON.stringify(htmlRuntime) : '')}`;
  const finalCacheAllowed = Boolean(!credentialsUpstream && !benchmarkNoCache && !benchmarkRaw && forwardMethod === 'GET' && !rangeMode && upstreamStatus === 200 && !loginPrivate && (!result.hadSetCookie || explicitSharedCache(upstreamHeaders)) && result.buffered && (types.isCss || types.isJs || types.isJson));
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
    'X-Proxy-Final-Url': safeHeaderValue(finalUrl.href).slice(0, 2048),
    'X-Proxy-Mime-Source': mimeSource,
    'X-Proxy-Session': sessionCfg.enabled ? (credentialed ? 'authenticated' : 'enabled') : 'disabled'
  };
  Object.assign(baseDiag, timingHeaders(timing, baseDiag['X-Proxy-Cache']));
  if (sessionCfg.enabled && (sessionState.valid === false || Number(result.cookieUpdates) > 0 || types.isHtml)) {
    const sealed = sealJar(cookieJar, sessionCfg);
    if (sealed) baseDiag['Set-Cookie'] = sessionCookieHeader(sealed, sessionCfg);
  }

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

  // Bounded rewritten-response cache. Only anonymous, complete, cacheable responses are stored;
  // the key includes the rewrite context (endpoint, site-token hash, HTML runtime hash, encoding)
  // so per-session tokens or TURN credentials can never be reused for another request context.
  if (finalCacheAllowed) {
    const finalLookupStarted = performance.now();
    const cachedFinal = cacheGet(finalKey);
    timing.cacheLookupMs = (timing.cacheLookupMs || 0) + (performance.now() - finalLookupStarted);
    if (cachedFinal) {
      result.cache = 'HIT';
      timing.rewrites = cachedFinal.rewrites || 0;
      for (const [key, value] of Object.entries(cachedFinal.headers || {})) outHeaders[key] = value;
      outHeaders['X-Proxy-Cache'] = 'HIT';
      const requestEtag = safeHeaderValue(request.headers.get('if-none-match') || '');
      const requestModified = safeHeaderValue(request.headers.get('if-modified-since') || '');
      const cachedEtag = cachedFinal.etag || outHeaders.ETag || '';
      const cachedModified = cachedFinal.lastModified || outHeaders['Last-Modified'] || '';
      if (etagMatches(requestEtag, cachedEtag) || (!requestEtag && requestModified && cachedModified && requestModified === cachedModified)) {
        delete outHeaders['Content-Length'];
        delete outHeaders['Content-Encoding'];
        delete outHeaders['X-Proxy-Response-Size'];
        Object.assign(outHeaders, timingHeaders(timing, 'HIT'));
        return new Response(null, { status: 304, headers: outHeaders });
      }
      Object.assign(outHeaders, timingHeaders(timing, 'HIT'));
      return new Response(cachedFinal.body, { status: cachedFinal.status, headers: outHeaders });
    }
  }

  const setBodyHeaders = async (bodyBuffer, contentType, compressible) => {
    outHeaders['Content-Type'] = contentType;
    let finalBody = bodyBuffer;
    if (compressible) {
      const compressStarted = performance.now();
      const compressed = await maybeCompress(bodyBuffer, request);
      timing.compressMs += performance.now() - compressStarted;
      finalBody = compressed.body;
      if (compressed.encoding) outHeaders['Content-Encoding'] = compressed.encoding;
    }
    outHeaders['Vary'] = mergedVary(upstreamHeaders, Boolean(outHeaders['Content-Encoding']));
    outHeaders['Content-Length'] = String(finalBody.byteLength);
    outHeaders['X-Proxy-Response-Size'] = String(finalBody.byteLength);
    return finalBody;
  };

  if (forwardMethod === 'HEAD' || result.noBody || upstreamStatus === 204 || upstreamStatus === 304) {
    try { if (result.response && result.response.body) await result.response.body.cancel(); } catch {}
    const upstreamLength = upstreamHeaders.get('content-length');
    if (upstreamLength && !upstreamHeaders.get('content-encoding')) outHeaders['Content-Length'] = safeHeaderValue(upstreamLength);
    outHeaders['Content-Type'] = effectiveUpstreamType;
    Object.assign(outHeaders, timingHeaders(timing, result.cache || 'BYPASS'));
    return new Response(null, { status: upstreamStatus, headers: outHeaders });
  }

  if (result.buffered) {
    let outputBuffer = result.body;
    let contentType = effectiveUpstreamType;
    let unchanged = false;
    if (!benchmarkRaw && (types.isHtml || types.isCss || types.isJs)) {
      const kind = types.isHtml ? 'html' : types.isCss ? 'css' : 'js';
      let rewritten;
      try {
        const text = decodeBody(outputBuffer, upstreamType, types.isHtml);
        const rewriteStarted = performance.now();
        if (types.isHtml) {
          rewritten = rewriteHtml(text, finalUrl, endpoint, { ...htmlRuntime, timing });
        } else if (types.isCss) {
          rewritten = rewriteCss(text, finalUrl.href, endpoint, siteToken, hostOfUrl(finalUrl.href));
          timing.cssRewriteMs += performance.now() - rewriteStarted;
        } else {
          const importState = { dynamicImport: false };
          rewritten = rewriteJsImports(text, finalUrl.href, endpoint, importState, siteToken);
          if (importState.dynamicImport) rewritten = prependHelper(rewritten, dynamicImportHelper(endpoint, siteToken, hostOfUrl(finalUrl.href)));
          timing.jsRewriteMs += performance.now() - rewriteStarted;
        }
        timing.rewriteMs += performance.now() - rewriteStarted;
        if (!types.isHtml) unchanged = rewritten === text;
      } catch (error) {
        // Never return half-rewritten or broken code as a successful response.
        const detail = error && error.message ? String(error.message).slice(0, 200) : 'unknown error';
        console.error('Web proxy rewrite error:', kind, finalUrl.href, detail);
        if (wantsJson) return json(502, { ok: false, error: `The proxy could not safely rewrite this ${kind.toUpperCase()} resource.`, code: 'REWRITE_FAILED', resource: finalUrl.href }, { ...baseDiag, 'X-Proxy-Rewrite-Error': `${kind}:${detail}` }, origin);
        const page = errorPage(502, 'Rewrite failed', `The proxy could not safely rewrite this ${kind.toUpperCase()} resource, so it was not served broken. Open the original website for this page.`, finalUrl.href, 'REWRITE_FAILED', origin);
        page.headers.set('X-Proxy-Rewrite-Error', `${kind}:${detail}`);
        return page;
      }
      contentType = `${mime}; charset=utf-8`;
      let rewrites = 0;
      const marker = endpoint + '?url=';
      let pos = 0;
      while ((pos = rewritten.indexOf(marker, pos)) !== -1) { rewrites += 1; pos += marker.length; }
      timing.rewrites = rewrites;
      if (types.isHtml && upstreamStatus === 200) {
        // Compact server timing snapshot for the minimal diagnostics panel. It is injected per
        // response (never exposed as a shared cached body) and contains only numbers/labels.
        const perfSnapshot = {
          dnsMs: Math.round(timing.dnsMs * 10) / 10,
          ttfbMs: Math.round(timing.ttfbMs * 10) / 10,
          downloadMs: Math.round(timing.downloadMs * 10) / 10,
          rewriteMs: Math.round(timing.rewriteMs * 10) / 10,
          parseMs: Math.round(timing.htmlParseMs * 10) / 10,
          jsRewriteMs: Math.round(timing.jsRewriteMs * 10) / 10,
          cssRewriteMs: Math.round(timing.cssRewriteMs * 10) / 10,
          size: Buffer.byteLength(rewritten, 'utf8'),
          cache: result.cache || 'BYPASS',
          rewrites,
          upstreamRequests: timing.upstreamRequests || 0,
          retries: timing.upstreamRetries || 0,
          failed: timing.upstreamFailed || 0,
          serverMs: Math.round(performance.now() - timing.start)
        };
        rewritten = injectPerfMeta(rewritten, `<meta name="cm-proxy-perf" content="${escapeAttr(JSON.stringify(perfSnapshot))}">`);
      }
      outputBuffer = Buffer.from(rewritten, 'utf8');
      outHeaders['X-Proxy-Rewrite'] = `${kind};rewrites=${rewrites}`;
      outHeaders['Cache-Control'] = responseCacheControl(upstreamHeaders, kind, loginPrivate);
    } else if (types.isHtml || types.isCss || types.isJs || types.isJson) {
      const kind = types.isHtml ? 'html' : types.isCss ? 'css' : types.isJs ? 'js' : 'json';
      if (types.isJson && !benchmarkRaw) unchanged = true;
      outHeaders['Cache-Control'] = responseCacheControl(upstreamHeaders, kind, loginPrivate);
    } else {
      const binaryEncoding = upstreamHeaders.get('content-encoding');
      if (binaryEncoding) outHeaders['Content-Encoding'] = safeHeaderValue(binaryEncoding);
      outHeaders['Cache-Control'] = binaryResponseCacheControl(upstreamHeaders, types, loginPrivate);
    }
    // When a text resource needed no rewriting at all, return the upstream bytes exactly as
    // they arrived (still compressed) and skip a second compression pass. The client must accept
    // the upstream encoding; otherwise the normal re-encode path runs.
    const rawEncoding = result.rawEncoding || '';
    const passRawBody = Boolean(unchanged && result.rawBody && rawEncoding
      && acceptedEncodings(request).includes(rawEncoding));
    let finalBody;
    if (passRawBody) {
      outHeaders['Content-Type'] = effectiveUpstreamType;
      outHeaders['Content-Encoding'] = rawEncoding;
      outHeaders['Vary'] = mergedVary(upstreamHeaders, true);
      outHeaders['Content-Length'] = String(result.rawBody.byteLength);
      outHeaders['X-Proxy-Response-Size'] = String(result.rawBody.byteLength);
      finalBody = result.rawBody;
    } else {
      finalBody = await setBodyHeaders(outputBuffer, contentType, types.isHtml || types.isCss || types.isJs || types.isJson);
    }
    const actualEncoding = outHeaders['Content-Encoding'] || null;
    if (finalCacheAllowed && (actualEncoding === null || actualEncoding === (preferredEncoding(request) || null))) {
      const ttl = computeCacheTtl(upstreamHeaders, mime, true);
      if (ttl > 0 && finalBody.byteLength <= RESPONSE_CACHE_MAX_OBJECT) {
        const storedHeaders = {};
        for (const name of ['Content-Type', 'Content-Encoding', 'Vary', 'Cache-Control', 'ETag', 'Last-Modified', 'Content-Disposition', 'X-Proxy-Rewrite', 'Content-Length', 'X-Proxy-Response-Size']) {
          if (outHeaders[name] != null) storedHeaders[name] = outHeaders[name];
        }
        cacheSet(finalKey, {
          status: upstreamStatus,
          headers: storedHeaders,
          body: finalBody,
          finalUrl: finalUrl.href,
          redirects: result.redirects,
          address: result.address,
          expires: Date.now() + ttl,
          rewrites: timing.rewrites,
          etag: storedHeaders.ETag || '',
          lastModified: storedHeaders['Last-Modified'] || ''
        });
      }
    }
    Object.assign(outHeaders, timingHeaders(timing, result.cache || 'BYPASS'));
    return new Response(finalBody, { status: upstreamStatus, headers: outHeaders });
  }

  // Streaming pass-through for media, images, fonts, wasm and other binaries.
  const streamResponse = result.response;
  const upstreamLength = parseContentLength(upstreamHeaders.get('content-length'));
  const hasLength = Number.isFinite(upstreamLength) && upstreamLength >= 0;
  const encoding = upstreamHeaders.get('content-encoding');
  const configuredStreamLimit = types.isMedia ? mediaMaxBytes() : (types.isJson ? MAX_JSON_BYTES : MAX_BINARY_BYTES);
  const streamLimit = effectiveStreamLimit(configuredStreamLimit);
  const platformCapped = streamLimit < configuredStreamLimit;
  const tooLargeResult = (message) => {
    const limitScope = platformCapped ? 'platform' : 'proxy';
    if (wantsJson) {
      return json(502, { ok: false, error: message, code: 'TOO_LARGE', limitScope, limitBytes: streamLimit }, { ...baseDiag, 'X-Proxy-Limit-Scope': limitScope, 'X-Proxy-Stream-Limit': String(streamLimit) }, origin);
    }
    const page = errorPage(502, 'Response too large', message, finalUrl.href, 'TOO_LARGE', origin);
    page.headers.set('X-Proxy-Limit-Scope', limitScope);
    page.headers.set('X-Proxy-Stream-Limit', String(streamLimit));
    return page;
  };
  if (hasLength && upstreamLength > streamLimit) {
    try { await streamResponse.body?.cancel(); } catch {}
    const message = platformCapped
      ? `This response (${upstreamLength} bytes) exceeds the ${streamLimit}-byte streamed-response cap used on this deployment to stay below Netlify's 20 MB streamed-response limit. Open the original address or run proxy-server.mjs for larger downloads.`
      : types.isMedia
        ? 'The media file is larger than the proxy size limit.'
        : 'The file is larger than the proxy size limit for non-media downloads.';
    return tooLargeResult(message);
  }
  // On a serverless runtime, chunked non-media responses have no Content-Length to check.
  // Buffer them up to the effective limit so an oversized download returns an explicit
  // TOO_LARGE error instead of being cut off after the 200 status has been sent. Sizeable
  // media streams keep streaming immediately because players use Range requests and expect
  // low time-to-first-byte.
  let preBufferedStream = null;
  if (isServerlessRuntime() && !hasLength && !rangeMode && !types.isMedia && streamResponse.body) {
    const preRead = await readUpTo(streamResponse, streamLimit);
    if (preRead.overflow) {
      try { await preRead.reader.cancel(); } catch {}
      return tooLargeResult(streamTooLargeError('This response', streamLimit, platformCapped).message);
    }
    preBufferedStream = preRead.buffer;
  }
  outHeaders['Content-Type'] = effectiveUpstreamType;
  outHeaders['Cache-Control'] = binaryResponseCacheControl(upstreamHeaders, types, loginPrivate);
  outHeaders['Vary'] = mergedVary(upstreamHeaders, Boolean(encoding));
  if (encoding) outHeaders['Content-Encoding'] = safeHeaderValue(encoding);
  if (preBufferedStream) {
    outHeaders['Content-Length'] = String(preBufferedStream.byteLength);
    outHeaders['X-Proxy-Response-Size'] = String(preBufferedStream.byteLength);
  } else if (hasLength) {
    outHeaders['Content-Length'] = String(upstreamLength);
    outHeaders['X-Proxy-Response-Size'] = String(upstreamLength);
  }
  timing.streaming = !preBufferedStream;
  Object.assign(outHeaders, timingHeaders(timing, result.cache || 'BYPASS'));
  if (preBufferedStream) return new Response(preBufferedStream, { status: upstreamStatus, headers: outHeaders });
  if (!streamResponse.body) return new Response(Buffer.alloc(0), { status: upstreamStatus, headers: outHeaders });
  const streamLabel = types.isMedia ? 'This media file' : 'This response';
  const bodyStream = result.streamCache
    ? streamWithCache(streamResponse.body, streamLimit, streamLabel, result.streamCache, platformCapped)
    : limitedStream(streamResponse.body, streamLimit, streamLabel, platformCapped);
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
      ? `Content-Type, Accept, Range, X-Requested-With, Authorization, X-CM-Proxy-Site, ${requestedHeaders}`
      : 'Content-Type, Accept, Range, X-Requested-With, Authorization, X-CM-Proxy-Site';
    return new Response(null, { status: 204, headers: corsHeaders({ 'Access-Control-Allow-Headers': allowHeaders, 'Access-Control-Max-Age': '600' }, origin) });
  }
  if (!proxyEnabled()) {
    return json(503, { ok: false, error: 'The web proxy is disabled on this deployment (WEB_PROXY_ENABLED=false).', code: 'DISABLED' }, {}, origin);
  }
  // Path-based prefix proxy for ES import-map prefix values (see proxyPrefixUrl).
  if (url.pathname.startsWith('/api/web/p/') || url.pathname.startsWith('/.netlify/functions/web/p/')) {
    if (method !== 'GET' && method !== 'HEAD') {
      return json(405, { ok: false, error: 'Prefix module requests only support GET and HEAD.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD' }, origin);
    }
    try {
      const marker = '/p/';
      const markerIndex = url.pathname.indexOf(marker);
      const endpointPath = url.pathname.slice(0, markerIndex);
      const rest = url.pathname.slice(markerIndex + marker.length);
      const first = rest.indexOf('/');
      const second = first === -1 ? -1 : rest.indexOf('/', first + 1);
      if (first === -1 || second === -1) throw new Error('bad prefix');
      const tokenPart = rest.slice(0, first);
      const encodedBase = rest.slice(first + 1, second);
      const relPath = rest.slice(second + 1);
      const siteToken = tokenPart === '~' ? '' : decodeURIComponent(tokenPart);
      const baseUrl = Buffer.from(encodedBase, 'base64url').toString('utf8');
      const parsedBase = new URL(baseUrl);
      if ((parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') || !parsedBase.pathname.endsWith('/') || baseUrl.length > 4096) throw new Error('bad base');
      const joined = new URL(relPath, parsedBase.href);
      if (joined.origin !== parsedBase.origin) throw new Error('prefix escape');
      joined.search = url.search || '';
      const next = new URL(`${url.origin}${endpointPath}`);
      next.searchParams.set('url', joined.href);
      if (siteToken) next.searchParams.set('__ps', siteToken);
      const init = { method, headers: request.headers, signal: request.signal };
      return await handleWebProxy(new Request(next.href, init), context);
    } catch {
      return json(400, { ok: false, error: 'Invalid prefix module request.', code: 'INVALID_URL' }, {}, origin);
    }
  }
  if (process.env.WEB_PROXY_BENCHMARK === '1' && url.searchParams.get('__benchmark_reset') === '1') {
    if (method !== 'POST') return json(405, { ok: false, error: 'Benchmark reset requires POST.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'POST' }, origin);
    __resetProxyInternalState();
    return json(200, { ok: true }, {}, origin);
  }
  if (url.searchParams.get('__proxy_shim') === '1') {
    return shimResponse(origin);
  }
  if (url.searchParams.get('__proxy_worker') === '1') {
    return await proxyWorkerResponse(url, request, context, origin);
  }
  if (url.searchParams.get('suggest') === '1') {
    return await handleSuggest(request, url, origin, context);
  }
  if (url.searchParams.get('__proxy_cookie') === '1') {
    return await handleCookieSync(request, origin);
  }
  if (url.searchParams.get('__proxy_logout') === '1') {
    return handleLogout(request, origin);
  }
      const policy = contentPolicy();
    const serverlessRuntime = isServerlessRuntime();
    const effectiveBinaryLimit = effectiveStreamLimit(MAX_BINARY_BYTES);
    const effectiveMediaLimit = effectiveStreamLimit(mediaMaxBytes());
    if (url.searchParams.get('health') === '1') {
    const approved = approvedHosts();
    const rateCfg = rateLimitConfig();
    const sessionCfg = sessionConfig();
    const ice = buildIceConfig();
    const wsEndpoint = realtimeEndpointFor(request, context);
    const siteOrigins = context && context.siteOrigins && typeof context.siteOrigins === 'object' ? context.siteOrigins : { enabled: false, note: 'Service workers require a separate site-origin gateway; the sandboxed /api/web iframe has an opaque origin.' };
    const warpOnHost = Boolean(context && context.warpGateway);
    const transportStatus = buildTransportStatus();
    return json(200, {
      ok: true,
      service: 'Code Maths Web Proxy',
      version: PROXY_VERSION,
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
        maxMediaBytes: mediaMaxBytes(),
        effectiveBinaryLimitBytes: effectiveBinaryLimit,
        effectiveMediaLimitBytes: effectiveMediaLimit,
        platformStreamLimitBytes: SERVERLESS_STREAM_LIMIT_BYTES,
        streamLimitScope: serverlessRuntime ? 'serverless-19MiB-safety-cap-below-netlify-20MB' : 'configured',
        timeoutMs: FETCH_TIMEOUT_MS,
        idleTimeoutMs: idleTimeoutMs(),
        inspectConcurrency: INSPECT_CONCURRENCY,
        inspectCacheEntries: MAX_INSPECT_CACHE_ENTRIES,
        inspectCacheTtlMs: INSPECT_CACHE_TTL_MS,
        responseCacheMaxEntries: RESPONSE_CACHE_MAX_ENTRIES,
        responseCacheMaxBytes: RESPONSE_CACHE_MAX_BYTES,
        responseCacheMaxObject: RESPONSE_CACHE_MAX_OBJECT,
        dnsCacheTtlMs: DNS_TTL_MS,
        dnsCacheEntries: DNS_CACHE_MAX,
        streamedBinaryBuckets: ['image', 'font', 'audio', 'video', 'pdf', 'archive', 'wasm', 'download'],
        streamingMode: 'streamed binary/media; rewritten text is bounded and buffered',
        cookieLimits: sessionCfg.limits,
        suggestCacheEntries: SUGGEST_CACHE_MAX_ENTRIES,
        suggestCacheTtlMs: SUGGEST_CACHE_TTL_MS
      },
      features: {
        generalWebsites: policy.mode === 'general',
        streamingMedia: true,
        streamingBinary: true,
        retries: true,
        rangeRequests: true,
        redirectValidation: true,
        redirectLoopDetection: true,
        crossHostHeaderStripping: true,
        dnsPinning: true,
        dnsValidation: true,
        dnsRecordValidation: true,
        tlsVerification: true,
        hopByHopHeaderStripping: true,
        binaryStreaming: true,
        rangePassthrough: true,
        responseSizeLimits: true,
        sessionIsolation: sessionCfg.enabled,
        cookieLimits: true,
        dnsCache: true,
        responseCache: true,
        requestDeduplication: true,
        gzipCompression: true,
        contentNegotiationCache: true,
        htmlStreaming: false,
        jsImportRewrite: true,
        importMapRewrite: true,
        idleTimeout: true,
        inspectionEngine: true,
        compatibilityDetection: true,
        rateLimiting: true,
        exponentialBackoff: true,
        storageShim: true,
        tlsErrorClassification: true,
        dynamicImportRewrite: true,
        workerRewrite: true,
        workerWrapper: true,
        sharedWorkerRewrite: true,
        nativeBrowserMode: true,
        webAssemblySandbox: true,
        webGlSandbox: true,
        largeTextBundles: true,
        eventSourceRewrite: true,
        lazySrcsetRewrite: true,
        inlineScriptImportRewrite: true,
        cssCommentSafeRewrite: true,
        mimeInference: true,
        shimErrorReporting: true,
        shimRenderReporting: true,
        duckDuckGoSuggestions: true,
        cookieJar: sessionCfg.enabled,
        loginSessions: sessionCfg.enabled,
        webSockets: Boolean(wsEndpoint && sessionCfg.enabled),
        websocketRelay: Boolean(wsEndpoint && sessionCfg.enabled),
        applicationServiceWorkers: true,
        webRtcIce: true,
        webRtcUdpRelay: ice.turnConfigured,
        webRtcProxy: false,
        webAuthn: false,
        credentialManagement: false,
        permissions: false,
        nativeBrowserFallback: true,
        drmEmePassthrough: true,
        serviceWorkers: Boolean(siteOrigins && siteOrigins.enabled),
        warpGateway: warpOnHost,
        experimentalWasmRewriter: true,
        webglDiagnostics: true,
        wispV2: false,
        epoxyTransport: false,
        libcurlTransport: false,
        scramjetEngine: false
      },
      transports: transportStatus.transports,
      rewriteEngine: transportStatus.rewriteEngine,
      graphicsCompatibility: {
        diagnosticsModule: '/proxy/gpu-diagnostics.js',
        probes: ['canvas2d', 'webgl1', 'webgl2', 'shaderCompile', 'textureReadback', 'renderingTiming', 'contextLossRecovery'],
        spoofsDrivers: false,
        note: 'WebGL/Canvas diagnostics run in the browser diagnostics panel and report measured status only; WebGL is graphics, not a network transport.'
      },
      transportResearch: transportStatus.research,
      login: summaryForHealth(sessionCfg),
      realtime: {
        gatewayConfigured: Boolean(wsEndpoint),
        endpoint: wsEndpoint || '',
        note: wsEndpoint
          ? 'WebSocket upgrades are relayed by the long-running gateway at this endpoint. Netlify Functions themselves cannot accept upgrades.'
          : 'Set WEB_PROXY_WS_GATEWAY_URL to the wss:// WebSocket relay endpoint, or use proxy-server.mjs / warp-gateway.mjs. Sandboxed pages otherwise leave WebSocket unsupported.'
      },
      ice: {
        stunConfigured: ice.stunConfigured,
        turnConfigured: ice.turnConfigured,
        udpRelay: ice.udpRelay,
        ttlSeconds: ice.ttlSeconds,
        serverCount: ice.iceServers.length,
        error: ice.turnError,
        note: 'ICE servers are injected into proxied pages. WebRTC media and data channels stay in the browser; STUN/TURN are provided by the gateway/network, not by the HTTP proxy.'
      },
      drm: {
        emePassthrough: true,
        decryptionOrBypass: false,
        note: 'EME APIs are left intact and the proxy iframe allows encrypted-media. Actual playback needs a browser CDM supported on this device and the site license server. DRM is never decrypted or bypassed.'
      },
      applicationServiceWorkers: {
        supported: true,
        apps: ['Koma Reader', 'HZ OS'],
        note: 'First-party application service workers run on the normal HTTPS Netlify origin. This does not enable service workers inside sandboxed third-party proxy pages.'
      },
      serviceWorkers: {
        sandboxedSupported: false,
        siteOrigins: siteOrigins,
        note: siteOrigins && siteOrigins.enabled
          ? 'A separate isolated per-site origin gateway is configured. Open a page through that origin to register and run real service workers.'
          : 'Browsers block service-worker registration in the sandboxed opaque-origin /api/web iframe. Use the isolated site-origin gateway where browser origin rules permit it.'
      },
      rateLimit: {
        limitPerMinute: rateCfg.limitPerMinute,
        burst: rateCfg.burst,
        scope: 'per-client-ip',
        note: 'Token bucket rate limit for proxy and inspection requests. Health, shim and CORS preflight requests are not counted.'
      },
      warp: {
        supportedOnThisHost: warpOnHost,
        states: ['not-configured', 'gateway-offline', 'gateway-online', 'disconnected', 'connected', 'connection-failed', 'unsupported'],
        control: ['connect', 'disconnect', 'health'],
        automaticFallback: true,
        note: 'Netlify Functions are short-lived and cannot run a persistent Cloudflare WARP tunnel. WARP needs a separate long-running gateway (warp-gateway.mjs) on a host with the Cloudflare WARP client. The normal proxy backend stays the fallback.'
      },
      limitations: [
        { feature: 'websocket', supported: Boolean(wsEndpoint), note: wsEndpoint ? 'WebSocket upgrades are relayed by the configured gateway for ws:// and wss:// targets.' : 'WebSocket upgrades need a long-running gateway (WEB_PROXY_WS_GATEWAY_URL, proxy-server.mjs or warp-gateway.mjs). Serverless functions cannot accept upgrades.' },
        { feature: 'webRtc', supported: true, note: ice.turnConfigured ? 'RTCPeerConnection receives STUN and TURN relay servers; media/UDP is relayed by the configured TURN gateway, never by the HTTP proxy.' : 'RTCPeerConnection receives STUN servers only. Configure WEB_PROXY_TURN_URLS and WEB_PROXY_TURN_SECRET for UDP relay through coturn.' },
        { feature: 'applicationServiceWorkers', supported: true, note: 'Koma Reader and HZ OS use first-party service workers on the normal HTTPS application origin.' },
        { feature: 'serviceWorkers', supported: Boolean(siteOrigins && siteOrigins.enabled), note: siteOrigins && siteOrigins.enabled ? 'Real service workers are available through the isolated per-site origin gateway.' : 'External proxied websites still cannot register service workers inside the sandboxed opaque-origin iframe; no wildcard site-origin domain is configured.' },
        { feature: 'sandboxCookieAccess', supported: false, note: 'The proxied iframe stays sandboxed without allow-same-origin so upstream content stays isolated. A browser extension that reads document.cookie inside the sandbox can report a SecurityError; that is an extension error, not a proxy failure.' },
        { feature: 'workerSubresources', supported: true, note: 'Workers start through a same-origin blob bootstrap and a proxy wrapper that patches fetch, XMLHttpRequest, importScripts, nested Worker, WebSocket, EventSource and a fake location. Tested in Chromium for classic workers, importScripts and worker fetch.' },
        { feature: 'sharedWorkers', supported: false, note: 'SharedWorker constructor URLs are routed toward the wrapper, but sandboxed opaque-origin browsers can still reject SharedWorker. Use Worker, the isolated site-origin gateway, or Native Browser Mode for SharedWorker-dependent sites.' },
        { feature: 'webAuthn', supported: false, note: 'WebAuthn/Passkeys and Credential Management need the site origin and a browser credential UI, so they are blocked inside the sandboxed opaque-origin iframe. Use Native Browser Mode (unproxied) at the official site.' },
        { feature: 'oauthPopups', supported: false, note: 'OAuth popups that depend on window.opener, the original site origin or storage partitioning can fail inside the sandbox. Use Native Browser Mode (unproxied) for account sign-in.' },
        { feature: 'permissions', supported: false, note: 'Permission-gated APIs (camera, microphone, geolocation, notifications, USB, Bluetooth) are not granted to the opaque-origin proxy frame. Use Native Browser Mode where the site needs them.' },
        { feature: 'indexedDbSandboxStorage', supported: false, note: 'IndexedDB/Storage in the sandboxed opaque-origin iframe is unavailable or ephemeral; the shim provides in-memory fallbacks only. Use Native Browser Mode for persistent site storage.' },
        { feature: 'nativeBrowserMode', supported: true, note: 'Native Browser Mode opens the real upstream URL directly in a normal browser tab using its own origin, cookies, sign-in, WebRTC and DRM. It is clearly labelled not proxied and does not bypass network filters, MDM or administrator controls.' },
        { feature: 'largeTextBundles', supported: true, note: 'HTML is accepted up to 8 MB and rewritten JavaScript/JSON up to 16 MB, which lets large application bundles such as YouTube load through the proxy.' },
        { feature: 'geforceNow', supported: false, note: 'GeForce NOW cannot start a cloud gaming session inside the sandboxed opaque-origin proxy iframe: it needs its original secure origin, account login, IndexedDB, service workers, WebRTC/TURN media and native browser DRM. Use Native Browser Mode at the official site; the proxy does not claim this works.' },
        { feature: 'serviceWorkerGateway', supported: Boolean(siteOrigins && siteOrigins.enabled), note: 'Service workers need the isolated per-site origin gateway (PROXY_SITE_DOMAIN); they do not register in the sandboxed proxy iframe.' },
        { feature: 'cookies', supported: sessionCfg.enabled, note: sessionCfg.enabled ? 'An encrypted, authenticated, host-isolated cookie jar stores upstream login cookies in one browser session cookie. Pages need a signed per-host token; cookies never cross upstream hosts.' : sessionCfg.reason },
        { feature: 'drm', supported: true, note: 'EME is allowed through the browser API and iframe permissions policy. The proxy never decrypts, removes or bypasses DRM; playback still needs a browser-supported CDM and the site license server.' },
        { feature: 'schoolNetworkBypass', supported: false, note: 'The proxy does not bypass MDM, Securly, LGfL, DNS filtering, DPI or other school network controls. Use the diagnostics allowlist report and ask the network administrator.' }
      ],
      deployment: {
        serverless: serverlessRuntime,
        platform: serverlessRuntime ? 'netlify-functions' : 'node-server',
        streamedResponseLimitBytes: serverlessRuntime ? SERVERLESS_STREAM_LIMIT_BYTES : null,
        publishedPlatformStreamLimitBytes: 20 * 1024 * 1024,
        executionLimitSeconds: serverlessRuntime ? SERVERLESS_EXECUTION_LIMIT_SECONDS : null,
        note: serverlessRuntime
          ? 'Netlify Functions are short-lived: connections, DNS cache and response cache are per-instance. Netlify caps streamed responses at 20 MB and synchronous execution at 60 seconds. The proxy caps streamed responses at 19 MiB with an explicit TOO_LARGE error instead of a truncated download. Run proxy-server.mjs for persistent keep-alive and larger streaming.'
          : 'Netlify Functions are short-lived: connections, DNS cache and response cache are per-instance. Netlify response size/time limits also cap very large streamed media. Run proxy-server.mjs for persistent keep-alive and unlimited streaming.'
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
        const lowerKey = key.toLowerCase();
        if (key === 'url' || key === '__proxy_form' || lowerKey === '__ps' || lowerKey === '__ws' || lowerKey === '__ref' || lowerKey.startsWith('__proxy') || lowerKey.startsWith('__pw_')) continue;
        merged.searchParams.append(key, value);
      }
      targetUrl = merged.href;
    } catch {}
  }

  const inspectMode = url.searchParams.get('inspect') === '1' || url.searchParams.get('inspect') === 'true';
  if (inspectMode && method !== 'GET' && method !== 'HEAD') {
    return json(405, { ok: false, error: 'The inspection endpoint only supports GET and HEAD.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD' }, origin);
  }
  const limited = checkRateLimit(request, context);
  if (limited) {
    const message = 'Too many requests from this client. Try again later.';
    const extra = { 'Retry-After': String(limited.retryAfterSeconds) };
    if (wantsJson || inspectMode) {
      return json(429, { ok: false, error: message, code: 'RATE_LIMITED', retryAfterSeconds: limited.retryAfterSeconds }, extra, origin);
    }
    const page = errorPage(429, 'Too many requests', message, targetUrl, 'RATE_LIMITED', origin);
    page.headers.set('Retry-After', String(limited.retryAfterSeconds));
    return page;
  }
  if (inspectMode) {
    try {
      const { result, cache } = await inspectPublicTarget(targetUrl, request.signal || (context && context.signal));
      return json(200, result, { 'X-Inspect-Cache': cache }, origin);
    } catch (error) {
      const status = Number(error && error.status) || 502;
      const code = (error && error.code) || 'INSPECT_ERROR';
      const message = error && error.message ? error.message : 'The page could not be inspected.';
      if (code !== 'CANCELLED') console.error('Web proxy inspect error:', status, code, message);
      return json(status, { ok: false, error: message, code }, {}, origin);
    }
  }

  try {
    // Validate the first hop before doing any work so blocked destinations never open sockets.
    // The validated target (including pinned DNS answers) is handed to the fetch path so it is
    // not resolved and checked a second time.
    const timing = createTiming();
    const validateStarted = performance.now();
    const target = await validateTarget(targetUrl, timing);
    timing.validateMs = performance.now() - validateStarted;
    return await handleProxyFetch(request, targetUrl, context, target, timing);
  } catch (error) {
    const explicitCode = error && typeof error.code === 'string' ? error.code : '';
    const statusValue = Number(error && error.status);
    // Only proxyError-style failures (status + uppercase error code) expose their message.
    // Raw Node/zlib errors can also carry a .code (for example ECONNRESET or Z_DATA_ERROR)
    // and must not leak internal error text or addresses to the client.
    const knownFailure = Boolean(error && error.isProxyError === true) && Number.isFinite(statusValue) && statusValue >= 400 && statusValue <= 599 && /^[A-Z][A-Z0-9_]*$/.test(explicitCode);
    const status = knownFailure ? statusValue : 502;
    const code = knownFailure ? explicitCode : 'PROXY_ERROR';
    const message = knownFailure && error.message
      ? String(error.message)
      : 'The proxy could not complete that request because of an internal error.';
    let safeTarget = targetUrl;
    try { const parsed = new URL(targetUrl); safeTarget = `${parsed.origin}${parsed.pathname}`; } catch {}
    if (!knownFailure) console.error('Web proxy internal error:', safeTarget, error && error.name ? String(error.name) : 'Error');
    else if (code !== 'CANCELLED') console.error('Web proxy error:', status, code, safeTarget, message);
    if (wantsJson) return json(status, { ok: false, error: message, code }, {}, origin);
    const titles = {
      400: 'Invalid address',
      403: code === 'CONTENT_BLOCKED_ADULT' || code === 'CONTENT_BLOCKED_MALICIOUS' ? 'Blocked by content policy' : code === 'DANGEROUS_DOWNLOAD' ? 'Download blocked' : code === 'HOST_NOT_ALLOWED' ? 'Destination not allowed' : 'Blocked address',
      405: 'Method not allowed',
      413: 'Request too large',
      429: 'Too many requests',
      502: code === 'WARP_UNAVAILABLE' ? 'WARP gateway unavailable' : code === 'TOO_LARGE' ? 'Response too large' : 'Could not load page',
      504: 'Website timed out'
    };
    return errorPage(status, titles[status] || 'Could not load page', message, targetUrl, code, origin);
  }
}

export default async function handler(request, context) {
  return handleWebProxy(request, context);
}
