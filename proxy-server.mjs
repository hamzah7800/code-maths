// Local static file server + web proxy endpoint for development/self-hosting.
// Usage: node proxy-server.mjs   (then open http://localhost:8787/)
// The same proxy handler is used by the Netlify function (netlify/functions/web.mjs).

import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleWebProxy, validateTarget } from './netlify/functions/web.mjs';
import { handleWebSocketUpgrade, rejectUpgrade } from './proxy-lib/ws-relay.mjs';
import { sessionConfig, sessionFromCookieHeader, verifySiteToken, cookieHeaderFor } from './proxy-lib/sessions.mjs';
import { siteOriginConfigFromEnv, siteOriginSummary } from './proxy-lib/site-origin.mjs';
import anixApiHandler from './netlify/functions/anix.mjs';
import komaApiHandler from './api/proxy.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1';
if (!process.env.WEB_PROXY_SESSION_SECRET) {
  process.env.WEB_PROXY_SESSION_SECRET = randomBytes(32).toString('hex');
  console.warn('WEB_PROXY_SESSION_SECRET is not set. Using an ephemeral local secret; logins last until this server restarts.');
}

function requestScheme(req) {
  const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return forwarded === 'https' ? 'https' : 'http';
}
function realtimeEndpoint(req) {
  const host = String(req.headers.host || `${HOST}:${PORT}`);
  return `${requestScheme(req) === 'https' ? 'wss' : 'ws'}://${host}/api/web/ws`;
}
function wsPageContext(req, targetMeta) {
  const config = sessionConfig();
  if (!config.enabled) return { origin: '', cookie: '' };
  const url = new URL(req.url || '/', 'http://gateway.local');
  const token = url.searchParams.get('__ps') || '';
  const pageHost = String(url.searchParams.get('__ph') || '').toLowerCase().replace(/\.$/, '');
  const session = sessionFromCookieHeader(req.headers.cookie || '', config);
  if (!token || !pageHost || !verifySiteToken(config, session.jar, pageHost, token)) return { origin: '', cookie: '' };
  let cookie = '';
  if (targetMeta.host === pageHost && targetMeta.port === (targetMeta.isSecure ? 443 : 80)) {
    cookie = cookieHeaderFor(session.jar, targetMeta.validateUrl);
  }
  return { origin: `${targetMeta.isSecure ? 'https' : 'http'}://${pageHost}`, cookie };
}
let wsConnections = 0;
const WS_MAX_CONNECTIONS = Math.max(1, Number(process.env.WEB_PROXY_WS_MAX_CONNECTIONS) || 128);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.epk': 'application/octet-stream'
};

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);
const staticCompressedCache = new Map();
const STATIC_COMPRESS_LIMIT = 2 * 1024 * 1024;
const COMPRESSIBLE_EXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.webmanifest', '.map']);
const TINY_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0b5fb3"/><text x="16" y="22" font-size="13" font-family="Arial" font-weight="700" fill="white" text-anchor="middle">CM</text></svg>';

function preferredStaticEncoding(req) {
  const header = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (!header) return '';
  const qualities = new Map();
  for (const part of header.split(',')) {
    const pieces = part.trim().split(';');
    const name = (pieces.shift() || '').trim();
    if (!name) continue;
    let q = 1;
    for (const piece of pieces) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(piece);
      if (match) q = Number(match[1]);
    }
    qualities.set(name, Number.isFinite(q) ? q : 0);
  }
  const quality = (name) => (qualities.has(name) ? qualities.get(name) : (qualities.has('*') ? qualities.get('*') : 0));
  const br = quality('br');
  const gz = quality('gzip');
  if (br > 0 && br >= gz) return 'br';
  if (gz > 0) return 'gzip';
  return '';
}

async function compressedStatic(filePath, info, encoding) {
  if (encoding === 'br' && info.size > 512 * 1024) encoding = 'gzip';
  const key = `${filePath}:${info.size}:${Math.floor(info.mtimeMs)}:${encoding}`;
  const cached = staticCompressedCache.get(key);
  if (cached) return cached;
  const raw = await readFile(filePath);
  const body = encoding === 'br'
    ? await brotliAsync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } })
    : await gzipAsync(raw, { level: 6 });
  if (staticCompressedCache.size >= 40) staticCompressedCache.delete(staticCompressedCache.keys().next().value);
  staticCompressedCache.set(key, body);
  return body;
}

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const filePath = path.resolve(ROOT, '.' + rel);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }
  let info;
  try {
    info = await stat(filePath);
    if (info.isDirectory()) {
      return serveStatic(req, res, pathname.replace(/\/?$/, '/'));
    }
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const encoding = COMPRESSIBLE_EXT.has(ext) && info.size >= 1024 && info.size <= STATIC_COMPRESS_LIMIT && req.method !== 'HEAD' ? preferredStaticEncoding(req) : '';
  if (encoding) {
    try {
      const compressed = await compressedStatic(filePath, info, encoding);
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': compressed.byteLength,
        'Content-Encoding': encoding,
        'Vary': 'Accept-Encoding',
        'Cache-Control': ext === '.epk' || ext === '.js' ? 'public, max-age=3600' : 'no-cache',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(compressed);
      return;
    } catch {}
  }
  // Stream static files so large game/runtime assets are not loaded into memory per request.
  const stream = createReadStream(filePath);
  stream.on('error', () => {
    try {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Server error');
    } catch {}
  });
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': ext === '.epk' || ext === '.js' ? 'public, max-age=3600' : 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  });
  if (req.method === 'HEAD') {
    stream.destroy();
    res.end();
    return;
  }
  res.on('close', () => { if (!res.writableEnded) { try { stream.destroy(); } catch {} } });
  stream.pipe(res);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
    if (url.pathname === '/api/web' || url.pathname.startsWith('/api/web/p/')) {
      // Cancel the upstream request when the browser abandons the response.
      const abortController = new AbortController();
      res.on('close', () => { if (!res.writableEnded) abortController.abort(); });
      const headers = new Headers();
      const blocked = new Set(['host', 'connection', 'proxy-authorization', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'x-warp-gateway-token', 'x-nf-client-connection-ip']);
      for (const [key, value] of Object.entries(req.headers)) {
        if (value == null) continue;
        if (blocked.has(key.toLowerCase())) continue;
        headers.set(key, Array.isArray(value) ? value.join(', ') : String(value));
      }
      let body;
      if (!['GET', 'HEAD'].includes(req.method || 'GET')) {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 1024 * 1024) { res.writeHead(413, { 'Content-Type': 'application/json' }); res.end('{"ok":false,"error":"Body too large"}'); return; }
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
      }
      const request = new Request(url.href, {
        method: req.method,
        headers,
        signal: abortController.signal,
        body: ['GET', 'HEAD'].includes(req.method || 'GET') ? undefined : body
      });
      const response = await handleWebProxy(request, { ip: req.socket.remoteAddress || 'local', realtimeEndpoint: realtimeEndpoint(req), siteOrigins: siteOriginSummary(siteOriginConfigFromEnv()) });
      const outHeaders = {};
      response.headers.forEach((value, key) => { outHeaders[key] = value; });
      res.writeHead(response.status, outHeaders);
      if (req.method === 'HEAD' || !response.body) { if (response.body) { try { await response.body.cancel(); } catch {} } res.end(); return; }
      // Stream proxied media and pages instead of buffering large videos in memory.
      const stream = Readable.fromWeb(response.body);
      stream.on('error', () => { try { res.destroy(); } catch {} });
      res.on('close', () => { try { stream.destroy(); } catch {} });
      stream.pipe(res);
      return;
    }
    if (url.pathname === '/api/anix') {
      const request = new Request(url.href, { method: req.method });
      const response = await anixApiHandler(request, { ip: req.socket.remoteAddress || 'local' });
      const outHeaders = {};
      response.headers.forEach((value, key) => { outHeaders[key] = value; });
      const body = req.method === 'HEAD' ? undefined : await response.text();
      res.writeHead(response.status, outHeaders);
      res.end(body);
      return;
    }
    if (url.pathname === '/api/proxy') {
      const reqObj = {
        method: req.method,
        headers: req.headers,
        query: Object.fromEntries(url.searchParams.entries()),
        socket: { remoteAddress: req.socket.remoteAddress || 'local' }
      };
      await komaApiHandler(reqObj, res);
      return;
    }
    if (url.pathname === '/favicon.ico') {
      // Do not send the 1.4 MB site logo for a browser's automatic favicon probe.
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Content-Length': Buffer.byteLength(TINY_ICON_SVG), 'Cache-Control': 'public, max-age=86400' });
      res.end(req.method === 'HEAD' ? undefined : TINY_ICON_SVG);
      return;
    }
    await serveStatic(req, res, url.pathname);
  } catch (error) {
    console.error('proxy-server error:', error);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Server error');
  }
});

server.on('upgrade', (req, socket, head) => {
  try {
    const url = new URL(req.url || '/', 'http://gateway.local');
    if (url.pathname !== '/api/web/ws') {
      rejectUpgrade(socket, 404, 'NOT_FOUND', 'WebSocket relay endpoint is /api/web/ws?url=wss://...');
      return;
    }
    wsConnections += 1;
    socket.once('close', () => { wsConnections = Math.max(0, wsConnections - 1); });
    handleWebSocketUpgrade(req, socket, head, {
      validateTarget,
      limitConnections: () => wsConnections <= WS_MAX_CONNECTIONS,
      originForRequest: (r, targetMeta) => wsPageContext(r, targetMeta).origin,
      cookieForRequest: (r, targetMeta) => wsPageContext(r, targetMeta).cookie
    });
  } catch {
    rejectUpgrade(socket, 400, 'WS_UPGRADE_FAILED', 'The WebSocket upgrade request was invalid.');
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Stop the other server or run: PORT=${PORT + 1} node proxy-server.mjs`);
    process.exitCode = 1;
    return;
  }
  throw error;
});

server.listen(PORT, HOST, () => {
  console.log(`Code Maths local server: http://localhost:${PORT}/`);
  console.log(`Koma page:             http://localhost:${PORT}/games/koma/`);
  console.log(`Koma API endpoint:     http://localhost:${PORT}/api/proxy`);
  console.log(`Anix TMDB endpoint:    http://localhost:${PORT}/api/anix`);
  console.log(`Web proxy endpoint:    http://localhost:${PORT}/api/web`);
  console.log(`WebSocket relay:       ws://localhost:${PORT}/api/web/ws (ws:// and wss:// targets)`);
});
