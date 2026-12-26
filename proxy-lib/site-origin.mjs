// Isolated per-site origin gateway.
//
// Browsers only allow service-worker registration on a real, non-opaque secure origin. A sandboxed
// /api/web iframe has an opaque origin, so service workers cannot register there by design. This
// optional gateway serves each upstream site on its own subdomain, for example
// https://s-<base32-host>.proxy.example.com/. Same-origin URLs then keep working, browser cookies
// stay naturally isolated by origin, and real service workers can register, cache and intercept.
//
// Requirements for production: wildcard DNS (*.proxy.example.com) and a wildcard TLS certificate
// at a TLS reverse proxy in front of this HTTP listener. For local tests/development,
// *.localhost resolves to loopback and works over http://.

import http from 'node:http';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { siteOriginRequest, validateTarget } from '../netlify/functions/web.mjs';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const MAX_SITE_BODY_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_REWRITE_BYTES = 10 * 1024 * 1024;
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const REQUEST_HEADERS = [
  'accept', 'accept-language', 'content-type', 'authorization', 'range', 'if-none-match', 'if-modified-since',
  'if-range', 'cache-control', 'pragma', 'x-requested-with', 'x-csrf-token', 'x-xsrf-token', 'x-api-key'
];

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of Buffer.from(buffer)) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of String(text || '').toLowerCase()) {
    const index = BASE32.indexOf(ch);
    if (index < 0) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function encodeSiteLabel(targetUrl) {
  const u = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl));
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  if (u.username || u.password) return '';
  const scheme = u.protocol === 'https:' ? 's' : 'h';
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  const bytes = Buffer.from(host, 'ascii');
  if (!bytes.length || bytes.length > 37) return '';
  const encoded = base32Encode(bytes);
  const label = `${scheme}-${encoded}`;
  return label.length <= 63 ? label : '';
}

export function decodeSiteLabel(label) {
  const match = /^([sh])-([a-z2-7]{2,60})$/.exec(String(label || '').toLowerCase());
  if (!match) return null;
  const hostBytes = base32Decode(match[2]);
  if (!hostBytes) return null;
  const host = hostBytes.toString('ascii').toLowerCase().replace(/\.$/, '');
  if (!host || /[^a-z0-9.-]/.test(host) || host.startsWith('.') || host.includes('..')) return null;
  return { scheme: match[1] === 's' ? 'https' : 'http', host };
}

function publicPortPart(config) {
  const port = config.publicPort == null ? config.port : config.publicPort;
  if (!port) return '';
  if (config.scheme === 'https' && Number(port) === 443) return '';
  if (config.scheme === 'http' && Number(port) === 80) return '';
  return `:${port}`;
}

export function siteOriginConfigFromEnv(env = process.env) {
  const domain = String(env.PROXY_SITE_DOMAIN || '').trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  const port = Number(env.PROXY_SITE_PORT || 8790);
  const scheme = String(env.PROXY_SITE_SCHEME || (domain === 'localhost' ? 'http' : 'https')).toLowerCase() === 'http' ? 'http' : 'https';
  const bind = String(env.PROXY_SITE_BIND || '127.0.0.1');
  const publicPort = env.PROXY_SITE_PUBLIC_PORT != null && String(env.PROXY_SITE_PUBLIC_PORT).trim() !== ''
    ? Number(env.PROXY_SITE_PUBLIC_PORT)
    : (env.PROXY_SITE_DOMAIN ? port : '');
  return {
    enabled: Boolean(domain),
    domain,
    port,
    bind,
    scheme,
    publicPort: publicPort === '' ? '' : publicPort,
    note: domain
      ? `Each site is served at ${scheme}://s-<base32-host>.${domain}${publicPort && !(scheme === 'https' && publicPort === 443) && !(scheme === 'http' && publicPort === 80) ? ':' + publicPort : ''}/. Register service workers and log in on that isolated origin.`
      : 'Set PROXY_SITE_DOMAIN (and PROXY_SITE_PORT/PROXY_SITE_SCHEME) to enable real service-worker origins. /api/web stays sandboxed.'
  };
}

export function siteOriginSummary(config) {
  return {
    enabled: Boolean(config && config.enabled && config.domain),
    scheme: config ? config.scheme : '',
    domain: config ? config.domain : '',
    port: config ? (config.publicPort == null ? config.port : config.publicPort) : '',
    listenPort: config ? config.port : '',
    note: config && config.note ? config.note : 'Service workers require an isolated site-origin gateway; the sandboxed /api/web iframe has an opaque origin.'
  };
}

export function siteOriginForTarget(targetUrl, config) {
  let u;
  try { u = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl)); } catch { return ''; }
  if (!config || !config.enabled || !config.domain) return '';
  const label = encodeSiteLabel(u);
  if (!label) return '';
  return `${config.scheme}://${label}.${config.domain}${publicPortPart(config)}${u.pathname || '/'}${u.search}${u.hash}`;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Rewrite exact upstream-origin URLs to root-relative paths. Same-origin resources then stay on
// the isolated site subdomain. Other origins are left untouched (normal direct third-party traffic).
export function rewriteSameOriginText(text, targetUrl, { html = false } = {}) {
  const source = String(text || '');
  const u = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl));
  const authority = u.host;
  const prefixes = [`https://${authority}`, `http://${authority}`, `//${authority}`];
  let out = source;
  for (const prefix of prefixes) {
    const re = new RegExp(escapeRegExp(prefix) + `(?=[/:?#"'\\s<>)]|$)`, 'gi');
    out = out.replace(re, '');
  }
  if (html) {
    out = out.replace(/<base\b[^>]*>/gi, '');
    out = out.replace(/\sintegrity\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
  }
  return out;
}

export function rewriteSetCookie(line) {
  const parts = String(line || '').split(';');
  if (!parts.length) return '';
  const kept = [parts.shift()];
  for (const part of parts) {
    if (/^\s*domain\s*=/i.test(part)) continue;
    kept.push(part);
  }
  return kept.join(';');
}

function rewriteLocation(location, targetUrl, config) {
  if (!location) return location;
  let absolute;
  try { absolute = new URL(location, targetUrl); } catch { return location; }
  if (absolute.protocol !== 'http:' && absolute.protocol !== 'https:') return location;
  if (absolute.hostname.toLowerCase() === targetUrl.hostname.toLowerCase() && absolute.port === targetUrl.port) {
    return `${absolute.pathname || '/'}${absolute.search}${absolute.hash}`;
  }
  return siteOriginForTarget(absolute, config) || location;
}

function decodeTextBody(buffer, encoding) {
  const enc = String(encoding || '').toLowerCase();
  if (!enc || enc === 'identity') return buffer;
  if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buffer);
  if (enc === 'deflate') return zlib.inflateSync(buffer);
  if (enc === 'br') return zlib.brotliDecompressSync(buffer);
  throw new Error('Unsupported content encoding: ' + encoding);
}

function mimeOf(headers) {
  return String(headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
}

function simpleError(res, status, code, message) {
  try {
    if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Code-Maths-Site-Origin': '1' });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Site origin error</title></head><body><h1>${status} ${code}</h1><p>${String(message).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}</p></body></html>`);
  } catch {}
}

async function handleSiteRequest(req, res, config) {
  const hostHeader = String(req.headers.host || '');
  const hostNoPort = hostHeader.split(':')[0].toLowerCase();
  const label = hostNoPort.split('.')[0];
  const decoded = decodeSiteLabel(label);
  if (!decoded) {
    simpleError(res, 404, 'NOT_A_SITE_ORIGIN', 'Use an encoded site-origin hostname such as s-<base32-host>.localhost.');
    return;
  }
  let targetUrl;
  try { targetUrl = new URL(`${decoded.scheme}://${decoded.host}${req.url || '/'}`); } catch {
    simpleError(res, 400, 'BAD_TARGET', 'The site-origin URL is invalid.');
    return;
  }
  const method = String(req.method || 'GET').toUpperCase();
  if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method)) {
    simpleError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    return;
  }
  let body;
  if (method !== 'GET' && method !== 'HEAD') {
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_SITE_BODY_BYTES) { simpleError(res, 413, 'REQUEST_TOO_LARGE', 'Request body too large for the site-origin gateway.'); return; }
        chunks.push(chunk);
      }
      body = chunks.length ? Buffer.concat(chunks) : undefined;
    } catch {
      simpleError(res, 400, 'BAD_BODY', 'The request body could not be read.');
      return;
    }
  }
  const headers = { ...{} };
  const siteOrigin = `${config.scheme}://${hostHeader}`;
  const incomingOrigin = String(req.headers.origin || '');
  const originIsSite = incomingOrigin && (() => { try { return new URL(incomingOrigin).host === hostHeader; } catch { return false; } })();
  for (const name of REQUEST_HEADERS) {
    const value = req.headers[name];
    if (value != null) headers[name] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  headers['user-agent'] = String(req.headers['user-agent'] || 'Mozilla/5.0 CodeMathsSiteOrigin/12.0');
  headers['accept-encoding'] = 'identity';
  const cookie = req.headers.cookie;
  if (cookie) headers.cookie = Array.isArray(cookie) ? cookie.join('; ') : String(cookie);
  if (incomingOrigin) headers.origin = originIsSite ? targetUrl.origin : incomingOrigin;
  const referer = req.headers.referer;
  if (referer) {
    try {
      const ref = new URL(String(referer));
      if (ref.host === hostHeader) headers.referer = targetUrl.origin + ref.pathname + ref.search;
      else headers.referer = String(referer);
    } catch { headers.referer = String(referer); }
  }
  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });
  let upstream;
  try {
    upstream = await siteOriginRequest(targetUrl.href, { method, headers, body, signal: abort.signal });
  } catch (error) {
    simpleError(res, Number(error && error.status) || 502, (error && error.code) || 'UPSTREAM_FAILED', error && error.message ? error.message : 'The site-origin upstream request failed.');
    return;
  }
  if (abort.signal.aborted) { try { upstream.response.body?.cancel(); } catch {} return; }
  const response = upstream.response;
  const status = response.status || 502;
  const mime = mimeOf(response.headers);
  const isHtml = mime === 'text/html' || mime === 'application/xhtml+xml';
  const isCss = mime === 'text/css';
  const isJs = /^(?:application|text)\/(?:x-)?(?:java|ecma)script$/.test(mime) || mime === 'application/ecmascript' || mime === 'text/ecmascript';
  const isTextRewrite = isHtml || isCss || isJs;
  const noBody = method === 'HEAD' || status === 204 || status === 205 || status === 304 || status < 200;
  const outHeaders = {};
  for (const [name, value] of response.headers.entries()) {
    const key = name.toLowerCase();
    if (HOP_BY_HOP.has(key) || key === 'set-cookie' || key === 'content-length') continue;
    outHeaders[name] = value;
  }
  if (isTextRewrite) {
    delete outHeaders['content-encoding'];
  }
  const rawCookies = Array.isArray(response.__cmSetCookies) ? response.__cmSetCookies : [];
  const cookies = rawCookies.map(rewriteSetCookie).filter(Boolean);
  const location = response.headers.get('location');
  if (location) outHeaders.location = rewriteLocation(location, targetUrl, config);
  if (cookies.length) res.setHeader('set-cookie', cookies);
  outHeaders['x-code-maths-site-origin'] = '1';
  outHeaders['x-proxy-resolved-ip'] = upstream.target.addresses && upstream.target.addresses[0] ? upstream.target.addresses[0].address : '';
  if (noBody) {
    try { await response.body?.cancel(); } catch {}
    res.writeHead(status, outHeaders);
    res.end();
    return;
  }
  if (isTextRewrite) {
    let buffer;
    try {
      const length = Number(response.headers.get('content-length'));
      if (Number.isFinite(length) && length > MAX_TEXT_REWRITE_BYTES) {
        try { await response.body?.cancel(); } catch {}
        simpleError(res, 502, 'TOO_LARGE', 'This text resource is larger than the site-origin rewrite limit.');
        return;
      }
      const chunks = [];
      let size = 0;
      if (response.body) {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_TEXT_REWRITE_BYTES) {
            try { await reader.cancel(); } catch {}
            simpleError(res, 502, 'TOO_LARGE', 'This text resource is larger than the site-origin rewrite limit.');
            return;
          }
          chunks.push(Buffer.from(value));
        }
      }
      buffer = Buffer.concat(chunks);
      buffer = decodeTextBody(buffer, response.headers.get('content-encoding'));
      const charsetMatch = /charset\s*=\s*["']?([^"';,\s]+)/i.exec(response.headers.get('content-type') || '');
      let charset = charsetMatch ? charsetMatch[1] : 'utf-8';
      try { new TextDecoder(charset); } catch { charset = 'utf-8'; }
      const text = new TextDecoder(charset, { fatal: false }).decode(buffer);
      const rewritten = rewriteSameOriginText(text, targetUrl, { html: isHtml });
      const finalBuffer = Buffer.from(rewritten, 'utf8');
      outHeaders['content-type'] = `${mime}; charset=utf-8`;
      outHeaders['content-length'] = String(finalBuffer.byteLength);
      res.writeHead(status, outHeaders);
      res.end(finalBuffer);
      return;
    } catch (error) {
      simpleError(res, 502, 'REWRITE_FAILED', error && error.message ? error.message : 'The site-origin text rewrite failed.');
      return;
    }
  }
  res.writeHead(status, outHeaders);
  if (!response.body) { res.end(); return; }
  const stream = Readable.fromWeb(response.body);
  stream.on('error', () => { try { res.destroy(); } catch {} });
  res.on('close', () => { try { stream.destroy(); } catch {} });
  stream.pipe(res);
}

export function createSiteOriginServer(options = {}) {
  const config = options.config || (options.env ? siteOriginConfigFromEnv(options.env) : siteOriginConfigFromEnv());
  const server = http.createServer((req, res) => {
    handleSiteRequest(req, res, config).catch((error) => {
      simpleError(res, 502, 'SITE_ORIGIN_ERROR', error && error.message ? error.message : 'Site-origin gateway error.');
    });
  });
  return { server, config };
}

export const __siteOriginInternals = Object.freeze({ handleSiteRequest, rewriteLocation, mimeOf, validateTarget });
