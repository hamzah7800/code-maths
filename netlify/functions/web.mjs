// Code Maths web proxy backend (Netlify Function v2 compatible).
// Fetches a user-supplied public http(s) URL, rewrites HTML/CSS links so they
// keep flowing through this endpoint, and serves the result with a sandboxed
// CSP so proxied scripts cannot read the host site's storage or cookies.
//
// Environment variables:
//   WEB_PROXY_ENABLED=false  -> disable the endpoint completely
//   WEB_PROXY_USER_AGENT     -> override the outbound User-Agent
// No API keys or secrets are needed.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_BINARY_BYTES = 20 * 1024 * 1024;
const MAX_POST_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 25000;
const ALLOWED_PORTS = new Set(['80', '443', '8080', '8443']);
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36 CodeMathsProxy/1.0';

function proxyEnabled() {
  return String(process.env.WEB_PROXY_ENABLED || 'true').toLowerCase() !== 'false';
}

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Range',
    'Vary': 'Origin',
    ...extra
  };
}

function json(status, data, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra })
  });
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

function isPrivateIpv4(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIpv6(ip) {
  const clean = ip.toLowerCase().split('%')[0];
  if (clean === '::' || clean === '::1') return true;
  if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb') || clean.startsWith('ff')) return true;
  const mapped = clean.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  const mappedHex = clean.match(/::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16), lo = parseInt(mappedHex[2], 16);
    return isPrivateIpv4([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'));
  }
  if (clean.startsWith('64:ff9b:') || clean.startsWith('2001:db8:') || clean.startsWith('2001:10') || clean.startsWith('2001:20')) return true;
  return false;
}

async function validateTarget(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw Object.assign(new Error('That is not a valid URL.'), { status: 400 });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw Object.assign(new Error('Only http:// and https:// URLs are allowed.'), { status: 400 });
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error('URLs with usernames or passwords are not allowed.'), { status: 400 });
  }
  if (parsed.port && !ALLOWED_PORTS.has(parsed.port)) {
    throw Object.assign(new Error('That port is not allowed.'), { status: 400 });
  }
  const rawHost = parsed.hostname.toLowerCase().replace(/\.$/, '');
  // Node keeps IPv6 brackets in URL.hostname (for example "[::1]"). Strip them
  // before net.isIP and DNS lookup so loopback and private IPv6 targets are blocked.
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    throw Object.assign(new Error('Local and private network addresses are blocked.'), { status: 403 });
  }
  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    if (isPrivateIpv4(host)) throw Object.assign(new Error('Private network addresses are blocked.'), { status: 403 });
  } else if (ipVersion === 6) {
    if (isPrivateIpv6(host)) throw Object.assign(new Error('Private network addresses are blocked.'), { status: 403 });
  } else {
    let records;
    try {
      records = await lookup(host, { all: true, verbatim: true });
    } catch {
      throw Object.assign(new Error('That domain could not be resolved.'), { status: 502 });
    }
    if (!records.length) throw Object.assign(new Error('That domain could not be resolved.'), { status: 502 });
    for (const record of records) {
      if (record.family === 4 && isPrivateIpv4(record.address)) throw Object.assign(new Error('That domain points to a private network address.'), { status: 403 });
      if (record.family === 6 && isPrivateIpv6(record.address)) throw Object.assign(new Error('That domain points to a private network address.'), { status: 403 });
    }
  }
  parsed.hash = '';
  return parsed;
}

async function fetchWithRedirects(startUrl, options) {
  let current = startUrl;
  let method = options.method || 'GET';
  let body = options.body;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await validateTarget(current.href);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let response;
    try {
      response = await fetch(current.href, {
        method,
        body,
        redirect: 'manual',
        signal: controller.signal,
        headers: options.headers
      });
    } catch (error) {
      clearTimeout(timer);
      if (error && error.name === 'AbortError') throw Object.assign(new Error('The website took too long to respond.'), { status: 504 });
      throw Object.assign(new Error('The website could not be reached.'), { status: 502 });
    } finally {
      clearTimeout(timer);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) return { response, finalUrl: current };
      if (hop === MAX_REDIRECTS) throw Object.assign(new Error('Too many redirects.'), { status: 502 });
      current = new URL(location, current);
      if (response.status === 303 || response.status === 301 || response.status === 302) { method = 'GET'; body = undefined; }
      try { await response.body?.cancel(); } catch {}
      continue;
    }
    return { response, finalUrl: current };
  }
  throw Object.assign(new Error('Too many redirects.'), { status: 502 });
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

  // Help unrewritten relative requests and dynamic loaders resolve to the origin.
  const baseTag = `<base href="${escapeAttr(base)}">`;
  if (/<head\b[^>]*>/i.test(out)) {
    out = out.replace(/<head\b[^>]*>/i, (match) => `${match}${baseTag}`);
  } else {
    out = `${baseTag}${out}`;
  }
  return out;
}

function sanitizeFileName(name) {
  return String(name || 'download').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120) || 'download';
}

async function handleProxyFetch(request, targetUrl, context) {
  const reqUrl = new URL(request.url);
  const endpoint = `${reqUrl.origin}${reqUrl.pathname}`;
  const method = request.method.toUpperCase();
  const forwardMethod = ['GET', 'HEAD', 'POST'].includes(method) ? method : 'GET';

  let body;
  if (forwardMethod === 'POST') {
    const raw = await request.arrayBuffer();
    if (raw.byteLength > MAX_POST_BYTES) return errorPage(413, 'Request too large', 'Form and POST bodies are limited to 1 MB through the proxy.', targetUrl);
    body = raw;
  }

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
  const contentType = (response.headers.get('content-type') || 'application/octet-stream').toLowerCase();
  const status = response.status;

  if (status >= 400 && status !== 404 && status !== 403) {
    // Still pass upstream status through, but avoid huge error pages.
  }

  const encoding = response.headers.get('content-encoding');
  // fetch() decompresses the body for us when reading arrayBuffer().
  const rawBuffer = Buffer.from(await response.arrayBuffer());
  const isHtml = contentType.includes('text/html') || contentType.includes('application/xhtml+xml');
  const isCss = contentType.includes('text/css');
  const limit = isHtml || isCss ? MAX_HTML_BYTES : MAX_BINARY_BYTES;
  if (rawBuffer.byteLength > limit) {
    return errorPage(502, 'Page too large', 'The page is larger than the proxy size limit.', finalUrl.href);
  }

  const outHeaders = corsHeaders({
    'Content-Type': response.headers.get('content-type') || 'application/octet-stream',
    'Cache-Control': 'private, max-age=0, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "sandbox allow-scripts allow-forms allow-popups allow-downloads allow-presentation",
    'X-Code-Maths-Proxy': '1'
  });

  if (range) {
    const contentRange = response.headers.get('content-range');
    const acceptRanges = response.headers.get('accept-ranges');
    if (contentRange) outHeaders['Content-Range'] = contentRange;
    if (acceptRanges) outHeaders['Accept-Ranges'] = acceptRanges;
  }

  if (isHtml || isCss) {
    const text = rawBuffer.toString('utf8');
    const rewritten = isHtml ? rewriteHtml(text, finalUrl, endpoint) : rewriteCss(text, finalUrl, endpoint);
    outHeaders['Content-Type'] = `${contentType.split(';')[0]}; charset=utf-8`;
    if (forwardMethod === 'HEAD') return new Response(null, { status, headers: outHeaders });
    return new Response(rewritten, { status, headers: outHeaders });
  }

  // Binary passthrough (images, fonts, scripts, media).
  if (forwardMethod === 'HEAD') return new Response(null, { status, headers: outHeaders });
  return new Response(rawBuffer, { status, headers: outHeaders });
}

export async function handleWebProxy(request, context = {}) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }
  if (!proxyEnabled()) {
    return json(503, { ok: false, error: 'The web proxy is disabled on this deployment (WEB_PROXY_ENABLED=false).' });
  }
  if (url.searchParams.get('health') === '1') {
    return json(200, { ok: true, service: 'Code Maths Web Proxy', enabled: true, maxHtmlBytes: MAX_HTML_BYTES });
  }

  let targetUrl = url.searchParams.get('url');
  if (!targetUrl) {
    if ((request.headers.get('accept') || '').includes('application/json') || url.searchParams.get('format') === 'json') {
      return json(400, { ok: false, error: 'Missing ?url=https://... parameter.' });
    }
    return errorPage(400, 'Missing address', 'Add a full URL in the address bar, for example https://example.com/');
  }
  targetUrl = String(targetUrl).trim();
  if (/^(javascript|data|vbscript|file):/i.test(targetUrl)) {
    return json(400, { ok: false, error: 'That URL scheme is not allowed.' });
  }
  if (!/^https?:\/\//i.test(targetUrl)) targetUrl = 'https://' + targetUrl;

  try {
    return await handleProxyFetch(request, targetUrl, context);
  } catch (error) {
    const status = Number(error && error.status) || 502;
    const message = error && error.message ? error.message : 'The proxy could not load that page.';
    console.error('Web proxy error:', status, targetUrl, message);
    const wantsJson = (request.headers.get('accept') || '').includes('application/json') || url.searchParams.get('format') === 'json';
    if (wantsJson) return json(status, { ok: false, error: message });
    return errorPage(status, status === 403 ? 'Blocked address' : status === 504 ? 'Website timed out' : 'Could not load page', message, targetUrl);
  }
}

export default async function handler(request, context) {
  return handleWebProxy(request, context);
}
