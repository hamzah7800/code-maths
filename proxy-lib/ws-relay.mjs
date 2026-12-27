// Real WebSocket relay for the long-running Code Maths gateway and local proxy server.
//
// The relay validates the ws:// or wss:// target with the same SSRF/DNS-pinning policy as the
// HTTP proxy, opens a pinned TCP (or TLS) connection, sends the browser's HTTP Upgrade request
// to the upstream, and then pipes bytes in both directions. WebSocket frames are never decoded,
// simulated or replaced. ws:// uses TCP port 80; wss:// uses TLS port 443 with certificate
// verification and SNI.

import net from 'node:net';
import tls from 'node:tls';
import { isIP } from 'node:net';

const MAX_HANDSHAKE_BYTES = 64 * 1024;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10000;
const DEFAULT_IDLE_TIMEOUT_MS = 120000;

function response(status, code, message) {
  return JSON.stringify({ ok: false, error: message, code });
}

export function rejectUpgrade(socket, status, code, message) {
  try {
    if (!socket || socket.destroyed) return;
    const body = response(status, code, message);
    socket.write(
      `HTTP/1.1 ${status} ${status === 400 ? 'Bad Request' : status === 403 ? 'Forbidden' : status === 405 ? 'Method Not Allowed' : status === 429 ? 'Too Many Requests' : 'Bad Gateway'}\r\n` +
      'Content-Type: application/json; charset=utf-8\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      'Cache-Control: no-store\r\n' +
      'Connection: close\r\n\r\n' + body
    );
  } catch {}
  try { socket.destroy(); } catch {}
}

function requestPath(req) {
  try {
    return new URL(req.url || '/', 'http://gateway.local');
  } catch {
    return null;
  }
}

function headerString(req, name) {
  const value = req.headers ? req.headers[name] : undefined;
  if (Array.isArray(value)) return value.join(', ');
  return value == null ? '' : String(value);
}

function safeHeaderLine(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

export function parseWebSocketTarget(rawTarget, options = {}) {
  let parsed;
  try { parsed = new URL(String(rawTarget || '')); } catch { return null; }
  if (parsed.username || parsed.password) return null;
  let mapped;
  if (parsed.protocol === 'ws:') mapped = 'http:';
  else if (parsed.protocol === 'wss:') mapped = 'https:';
  else return null;
  const allowNonStandardPorts = options.allowNonStandardPorts === true;
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443' && !allowNonStandardPorts) return null;
  const validateUrl = new URL(parsed.href);
  validateUrl.protocol = mapped;
  validateUrl.hash = '';
  return {
    requestedUrl: parsed.href,
    validateUrl: validateUrl.href,
    isSecure: parsed.protocol === 'wss:',
    host: parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase(),
    port: parsed.port ? Number(parsed.port) : (parsed.protocol === 'wss:' ? 443 : 80),
    path: validateUrl.pathname + validateUrl.search,
    hostHeader: parsed.host,
    targetUrl: validateUrl
  };
}

function wrapTls(socket, address, targetMeta, options) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timerMs = Math.max(500, Number(options.handshakeTimeoutMs) || DEFAULT_HANDSHAKE_TIMEOUT_MS);
    const tlsSocket = tls.connect({
      socket,
      host: address,
      port: targetMeta.port,
      servername: isIP(targetMeta.host) ? undefined : targetMeta.host,
      ALPNProtocols: ['http/1.1'],
      rejectUnauthorized: true,
      ...(options.tlsCa ? { ca: options.tlsCa } : {})
    });
    const done = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) { try { tlsSocket.destroy(); } catch {} reject(error); return; }
      resolve(tlsSocket);
    };
    const timer = setTimeout(() => done(Object.assign(new Error('WebSocket upstream connect timed out.'), { code: 'WS_CONNECT_TIMEOUT' })), Math.max(500, Number(options.connectTimeoutMs) || timerMs));
    tlsSocket.once('secureConnect', () => done(null));
    tlsSocket.once('error', (error) => done(error));
  });
}

function connectAddress(options, targetMeta, address) {
  const port = targetMeta.port;
  if (typeof options.openTunnel === 'function') {
    const timeoutMs = Math.max(500, Number(options.connectTimeoutMs) || DEFAULT_HANDSHAKE_TIMEOUT_MS);
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(Object.assign(new Error('WebSocket upstream connect timed out.'), { code: 'WS_CONNECT_TIMEOUT' }));
      }, timeoutMs);
      Promise.resolve()
        .then(() => options.openTunnel(address, port))
        .then((socket) => {
          if (settled) { try { socket && socket.destroy(); } catch {} return; }
          settled = true;
          clearTimeout(timer);
          if (!targetMeta.isSecure) { resolve(socket); return; }
          wrapTls(socket, address, targetMeta, options).then(resolve, reject);
        }, (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(error);
        });
    });
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let socket;
    const done = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) { try { if (socket) socket.destroy(); } catch {} reject(error); return; }
      resolve(socket);
    };
    const timer = setTimeout(() => done(Object.assign(new Error('WebSocket upstream connect timed out.'), { code: 'WS_CONNECT_TIMEOUT' })), Math.max(500, Number(options.connectTimeoutMs) || DEFAULT_HANDSHAKE_TIMEOUT_MS));
    socket = targetMeta.isSecure
      ? tls.connect({
        host: address,
        port,
        servername: isIP(targetMeta.host) ? undefined : targetMeta.host,
        ALPNProtocols: ['http/1.1'],
        rejectUnauthorized: true,
        ...(options.tlsCa ? { ca: options.tlsCa } : {})
      })
      : net.connect({ host: address, port });
    socket.once(targetMeta.isSecure ? 'secureConnect' : 'connect', () => done(null));
    socket.once('error', (error) => done(error));
  });
}

async function connectPinned(options, targetMeta, validated) {
  const entries = Array.isArray(validated && validated.addresses) ? validated.addresses : [];
  const addresses = [];
  for (const entry of entries) {
    const address = entry && typeof entry === 'object' ? String(entry.address || '') : '';
    const family = Number(entry && entry.family);
    if (address && (family === 4 || family === 6) && isIP(address) === family && !addresses.includes(address)) addresses.push(address);
  }
  if (!addresses.length) {
    throw Object.assign(new Error('No validated address for WebSocket target.'), { code: 'WS_DNS_FAILED' });
  }
  let lastError = null;
  // Every validated address is tried in order. A failed first family (for example IPv6 on an
  // IPv4-only host) falls back to the next pinned address without re-resolving DNS.
  for (const address of addresses) {
    try {
      return await connectAddress(options, targetMeta, address);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || Object.assign(new Error('The WebSocket upstream could not be reached.'), { code: 'WS_CONNECT_FAILED' });
}

function buildUpstreamHandshake(req, targetMeta, options, validated) {
  const lines = [
    `GET ${targetMeta.path || '/'} HTTP/1.1`,
    `Host: ${safeHeaderLine(targetMeta.hostHeader)}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${safeHeaderLine(headerString(req, 'sec-websocket-key'))}`,
    `Sec-WebSocket-Version: ${safeHeaderLine(headerString(req, 'sec-websocket-version') || '13')}`
  ];
  const protocol = headerString(req, 'sec-websocket-protocol');
  if (protocol) lines.push(`Sec-WebSocket-Protocol: ${safeHeaderLine(protocol).slice(0, 2000)}`);
  const extensions = headerString(req, 'sec-websocket-extensions');
  if (extensions) lines.push(`Sec-WebSocket-Extensions: ${safeHeaderLine(extensions).slice(0, 2000)}`);
  const userAgent = headerString(req, 'user-agent');
  if (userAgent) lines.push(`User-Agent: ${safeHeaderLine(userAgent).slice(0, 500)}`);
  const acceptLanguage = headerString(req, 'accept-language');
  if (acceptLanguage) lines.push(`Accept-Language: ${safeHeaderLine(acceptLanguage).slice(0, 200)}`);
  // Only a page origin signed by the proxy is passed through. A browser sandbox sends Origin:
  // null, which real sites reject, so the gateway restores the signed page origin when present.
  let origin = '';
  try {
    if (typeof options.originForRequest === 'function') origin = options.originForRequest(req, targetMeta, validated) || '';
  } catch {}
  if (origin && /^https?:\/\//i.test(origin)) lines.push(`Origin: ${safeHeaderLine(origin).slice(0, 300)}`);
  else {
    const rawOrigin = headerString(req, 'origin');
    if (rawOrigin && rawOrigin !== 'null' && /^https?:\/\//i.test(rawOrigin)) lines.push(`Origin: ${safeHeaderLine(rawOrigin).slice(0, 300)}`);
  }
  // Same-host authenticated sockets can carry the isolated session jar cookies. Cross-host
  // sockets never receive another host's cookies.
  let cookie = '';
  try {
    if (typeof options.cookieForRequest === 'function') cookie = options.cookieForRequest(req, targetMeta, validated) || '';
  } catch {}
  cookie = safeHeaderLine(cookie).slice(0, 8000);
  if (cookie) lines.push(`Cookie: ${cookie}`);
  lines.push('', '');
  return lines.join('\r\n');
}

function relaySockets(upstream, client, initialClientBytes, upstreamLeftover, idleTimeoutMs) {
  const timeout = Math.max(5000, Number(idleTimeoutMs) || DEFAULT_IDLE_TIMEOUT_MS);
  const destroyBoth = () => {
    try { upstream.destroy(); } catch {}
    try { client.destroy(); } catch {}
  };
  for (const sock of [upstream, client]) {
    try { sock.setTimeout(timeout, destroyBoth); sock.setNoDelay(true); sock.setKeepAlive(true, 30000); } catch {}
  }
  if (upstreamLeftover && upstreamLeftover.length) { try { client.write(upstreamLeftover); } catch { destroyBoth(); return; } }
  if (initialClientBytes && initialClientBytes.length) { try { upstream.write(initialClientBytes); } catch { destroyBoth(); return; } }
  upstream.pipe(client);
  client.pipe(upstream);
  upstream.on('error', destroyBoth);
  client.on('error', destroyBoth);
  upstream.on('close', destroyBoth);
  client.on('close', destroyBoth);
}

function readUpstreamHandshake(upstream, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let settled = false;
    const cleanup = () => {
      upstream.removeListener('data', onData);
      upstream.removeListener('error', onError);
      upstream.removeListener('close', onClose);
      clearTimeout(timer);
    };
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) { reject(error); return; }
      resolve(value);
    };
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > MAX_HANDSHAKE_BYTES) {
        finish(Object.assign(new Error('Upstream WebSocket handshake was too large.'), { code: 'WS_HANDSHAKE_TOO_LARGE' }));
        return;
      }
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      finish(null, { header: buffer.slice(0, end).toString('latin1'), leftover: buffer.slice(end + 4) });
    };
    const onError = () => finish(Object.assign(new Error('Upstream closed during the WebSocket handshake.'), { code: 'WS_HANDSHAKE_FAILED' }));
    const onClose = () => finish(Object.assign(new Error('Upstream closed before completing the WebSocket handshake.'), { code: 'WS_HANDSHAKE_FAILED' }));
    const timer = setTimeout(() => finish(Object.assign(new Error('Upstream WebSocket handshake timed out.'), { code: 'WS_HANDSHAKE_TIMEOUT' })), Math.max(500, Number(timeoutMs) || DEFAULT_HANDSHAKE_TIMEOUT_MS));
    upstream.on('data', onData);
    upstream.once('error', onError);
    upstream.once('close', onClose);
    upstream.resume();
  });
}

// Handles one HTTP Upgrade request. The caller must route only the intended WebSocket path
// (for example /api/web/ws) and verify any gateway session token before calling this function.
export async function handleWebSocketUpgrade(req, clientSocket, head, options = {}) {
  const socket = clientSocket;
  try {
    const upgrade = headerString(req, 'upgrade').toLowerCase();
    const connection = headerString(req, 'connection').toLowerCase();
    if (req.method !== 'GET' || upgrade !== 'websocket' || !connection.split(/\s*,\s*/).includes('upgrade')) {
      rejectUpgrade(socket, 400, 'WS_UPGRADE_REQUIRED', 'This endpoint only accepts HTTP WebSocket upgrades.');
      return false;
    }
    if (!headerString(req, 'sec-websocket-key') || headerString(req, 'sec-websocket-version') !== '13') {
      rejectUpgrade(socket, 400, 'WS_BAD_HANDSHAKE', 'Missing or unsupported WebSocket handshake headers.');
      return false;
    }
    const url = requestPath(req);
    const rawTarget = url ? url.searchParams.get('url') : '';
    if (!rawTarget) {
      rejectUpgrade(socket, 400, 'MISSING_URL', 'Add ?url=wss://... to open a WebSocket relay.');
      return false;
    }
    const targetMeta = parseWebSocketTarget(rawTarget, { allowNonStandardPorts: options.allowTestPorts === true });
    if (!targetMeta) {
      rejectUpgrade(socket, 400, 'BAD_WS_URL', 'Only ws:// and wss:// URLs on standard ports are allowed.');
      return false;
    }
    if (typeof options.limitConnections === 'function' && !options.limitConnections(socket)) {
      rejectUpgrade(socket, 429, 'WS_LIMIT', 'Too many active WebSocket relay connections.');
      return false;
    }
    let validated;
    try {
      validated = await options.validateTarget(targetMeta.validateUrl);
    } catch (error) {
      const status = Number(error && error.status) || 403;
      rejectUpgrade(socket, status, (error && error.code) || 'WS_TARGET_BLOCKED', error && error.message ? error.message : 'The WebSocket target is blocked.');
      return false;
    }
    let upstream;
    try {
      upstream = await connectPinned(options, targetMeta, validated);
    } catch (error) {
      // Never echo raw socket/TLS errors (which can include resolved addresses and ports).
      const timedOut = Boolean(error && error.code === 'WS_CONNECT_TIMEOUT');
      const warpFailed = Boolean(error && error.code && String(error.code).startsWith('WARP_'));
      rejectUpgrade(socket, 502, warpFailed ? 'WARP_UNAVAILABLE' : (timedOut ? 'WS_CONNECT_TIMEOUT' : 'WS_CONNECT_FAILED'),
        warpFailed ? 'The WebSocket WARP gateway could not reach the target.' : (timedOut ? 'The WebSocket upstream connect timed out.' : 'The WebSocket upstream could not be reached.'));
      return false;
    }
    const requestText = buildUpstreamHandshake(req, targetMeta, options, validated);
    upstream.write(requestText);
    let handshake;
    try {
      handshake = await readUpstreamHandshake(upstream, options.handshakeTimeoutMs || DEFAULT_HANDSHAKE_TIMEOUT_MS);
    } catch (error) {
      try { upstream.destroy(); } catch {}
      rejectUpgrade(socket, 502, (error && error.code) || 'WS_HANDSHAKE_FAILED', error && error.message ? error.message : 'The WebSocket upstream handshake failed.');
      return false;
    }
    const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(handshake.header.split('\r\n')[0] || '');
    const statusCode = statusMatch ? Number(statusMatch[1]) : 502;
    if (statusCode !== 101) {
      try { upstream.destroy(); } catch {}
      // Do not relay the upstream non-upgrade response headers: they may contain Set-Cookie or
      // other host-scoped headers that must not be stored on the gateway origin.
      rejectUpgrade(socket, 502, 'WS_UPSTREAM_REJECTED', 'The WebSocket upstream rejected the upgrade (HTTP ' + statusCode + ').');
      return false;
    }
    if (socket.destroyed) { try { upstream.destroy(); } catch {} return false; }
    try { socket.write(`${handshake.header}\r\n\r\n`); } catch { try { upstream.destroy(); } catch {} try { socket.destroy(); } catch {} return false; }
    relaySockets(upstream, socket, head, handshake.leftover, options.idleTimeoutMs);
    return true;
  } catch (error) {
    rejectUpgrade(socket, 502, 'WS_RELAY_ERROR', 'The WebSocket relay failed.');
    return false;
  }
}

export const __wsRelayInternals = Object.freeze({
  MAX_HANDSHAKE_BYTES,
  DEFAULT_HANDSHAKE_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  readUpstreamHandshake,
  buildUpstreamHandshake
});
