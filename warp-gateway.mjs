// Code Maths optional Cloudflare WARP gateway.
//
// Netlify Functions are short-lived and cannot host a persistent WARP tunnel. This process runs
// on a separate long-lived host where the Cloudflare WARP/Cloudflare One client is installed in
// local proxy mode (127.0.0.1:40000 by default, HTTP or SOCKS5). It exposes the same /api/web
// proxy contract as the normal backend, plus /api/warp/health and /api/warp/session for the
// existing proxy UI. The normal Netlify / proxy-server.mjs backend remains the fallback.
//
// Security:
//   - Reuses the shared web.mjs target validation, DNS pinning, redirect validation and SSRF
//     rules. User proxy requests are never tunnelled to private/internal addresses.
//   - DNS is validated once and the tunnel CONNECT/SOCKS5 target is the validated IP address,
//     not a hostname, so DNS rebinding cannot redirect the tunnel. Host headers and TLS SNI keep
//     the original hostname for certificate verification and virtual hosting.
//   - The optional WARP_GATEWAY_TOKEN protects /api/warp/health and /api/warp/session. Page
//     navigation uses short-lived HMAC-signed session paths (/api/web/s/<token>) minted by the
//     session endpoint, so the access token is never placed in URLs or page content.
//   - WARP is reported connected only after the gateway confirms the local proxy is reachable and
//     Cloudflare's /cdn-cgi/trace through the tunnel reports warp=on or warp=plus. A reachable
//     proxy or a configured environment variable is never enough by itself.
//   - WebSockets (ws:// and wss://) are relayed as real end-to-end TCP/TLS upgrades through the
//     WARP tunnel; frames are never decoded, simulated or replaced.
//   - WebRTC media/UDP is not carried by the HTTP gateway. /api/rtc/ice supplies STUN and
//     time-limited TURN (coturn REST HMAC) credentials so browser WebRTC can use direct or TURN
//     UDP relay. TURN/coturn must be deployed and hosted separately from this gateway.
//   - DRM/EME is passed through browser APIs and iframe permissions only. The proxy never
//     decrypts, removes or bypasses DRM.
//   - Service workers require the isolated per-site origin listener (PROXY_SITE_DOMAIN and
//     wildcard DNS/TLS) embedded by this gateway or run with site-origin-gateway.mjs.
//   - Optional WARP connect/disconnect runs only allowlisted warp-cli commands (status,
//     connect, disconnect) when WARP_CONTROL_ENABLED=true. Control endpoints require
//     WARP_GATEWAY_TOKEN, an allowed Origin, X-Warp-Control: 1, JSON content type, and an
//     exclusive operation lock. Success is reported only after warp-cli status succeeds, the
//     Cloudflare trace confirms warp=on|plus with a public egress IP, and (for disconnect)
//     direct normal connectivity is confirmed. The gateway never bypasses MDM or filtering.
//
// Environment variables:
//   WARP_PROXY_URL=http://127.0.0.1:40000        Local WARP proxy (http:// or socks5://, localhost only)
//   WARP_TRACE_URL=https://www.cloudflare.com/cdn-cgi/trace  Fixed WARP verification target
//   WARP_GATEWAY_HOST=127.0.0.1                  Bind address (keep loopback behind a TLS reverse proxy)
//   WARP_GATEWAY_PORT=8788                       Listen port
//   WARP_GATEWAY_TOKEN=                          Optional shared access token (strongly recommended publicly)
//   WARP_GATEWAY_ALLOWED_ORIGINS=                Comma-separated browser origins allowed to call the status/session API
//   WARP_SESSION_TTL_SECONDS=3600                Signed page-session lifetime
//   WARP_TRACE_TIMEOUT_MS=6000                   WARP probe/trace timeout
//   WARP_PROXY_ALLOW_REMOTE=false                Allow a non-loopback WARP proxy address (not recommended)
//   WARP_TRACE_ALLOW_HTTP=false                  Test-only: allow an http:// trace target
//   WARP_CONTROL_ENABLED=false                   Enable allowlisted warp-cli control via /api/warp/connect|disconnect
//   WARP_CLI_PATH=warp-cli                       Path to the Cloudflare WARP CLI binary
//   WARP_CONTROL_SETTLE_MS=0                     Wait after warp-cli before polling confirmation
//   WARP_CONTROL_POLL_ATTEMPTS=12                Health polls after control before failing confirmation
//   WARP_CONTROL_POLL_INTERVAL_MS=1000           Delay between confirmation polls
//   WARP_CONTROL_TIMEOUT_MS=12000                warp-cli command timeout
//   WEB_PROXY_TIMEOUT_MS=9000                    Shared proxy timeout (Cloudflare One local proxy can drop requests after 10 s)
//   WEB_PROXY_WS_GATEWAY_URL=                    Optional public wss:// WebSocket relay URL advertised to proxied pages
//   WEB_PROXY_WS_MAX_CONNECTIONS=128             proxy-server.mjs concurrent WebSocket limit
//   WARP_GATEWAY_WS_MAX_CONNECTIONS=256          WARP gateway concurrent WebSocket limit
//   WEB_PROXY_SESSION_SECRET=                    >=16-char secret enabling encrypted host-isolated login sessions (required publicly)
//   WEB_PROXY_LOGIN_SESSIONS=true                Enable login session jar when the secret is set
//   WEB_PROXY_SESSION_TTL_SECONDS=604800         Login session lifetime
//   WEB_PROXY_STUN_URLS=stun:stun.cloudflare.com:3478  Comma-separated STUN URLs injected into proxied pages
//   WEB_PROXY_TURN_URLS=                         Comma-separated TURN URLs (e.g. turn:turn.example.com:3478?transport=udp)
//   WEB_PROXY_TURN_SECRET=                       Shared coturn static-auth-secret for time-limited TURN credentials
//   PROXY_SITE_DOMAIN=                           Wildcard domain for isolated service-worker origins (e.g. proxy.example.com)
//   PROXY_SITE_PORT=8790                         Site-origin listener port (or embedded listener port)
//   PROXY_SITE_BIND=127.0.0.1                     Site-origin bind address
//   PROXY_SITE_SCHEME=https                       Public scheme for isolated site origins (http for local development)
//   PROXY_SITE_PUBLIC_PORT=                      Public port when not 80/443

import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import net, { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { lookup as dnsLookup } from 'node:dns/promises';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleWebProxy, __setAgentProviderForGateway, validateTarget } from './netlify/functions/web.mjs';
import { handleWebSocketUpgrade, rejectUpgrade } from './proxy-lib/ws-relay.mjs';
import { sessionConfig, sessionFromCookieHeader, verifySiteToken, cookieHeaderFor } from './proxy-lib/sessions.mjs';
import { createSiteOriginServer, siteOriginConfigFromEnv, siteOriginSummary } from './proxy-lib/site-origin.mjs';

export const GATEWAY_VERSION = '2.0';
const DEFAULT_WARP_PROXY = 'http://127.0.0.1:40000';
const DEFAULT_TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace';
const MAX_GATEWAY_BODY = 1024 * 1024;
const MAX_TRACE_BYTES = 16 * 1024;

function gatewayError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

function parseWarpProxy(raw, options = {}) {
  const input = String(raw || '').trim();
  let parsed;
  try { parsed = new URL(input); } catch {
    throw gatewayError('WARP_PROXY_URL is not a valid URL.', 'WARP_CONFIG_ERROR');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'socks5:') {
    throw gatewayError('WARP_PROXY_URL must use http:// or socks5:// (the WARP local proxy protocols).', 'WARP_CONFIG_ERROR');
  }
  if (parsed.username || parsed.password) {
    throw gatewayError('WARP_PROXY_URL must not contain credentials. The local WARP proxy does not need them.', 'WARP_CONFIG_ERROR');
  }
  if (parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== '/')) {
    throw gatewayError('WARP_PROXY_URL must contain only a scheme, host and port.', 'WARP_CONFIG_ERROR');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!options.allowRemote && !isLoopbackHost(host)) {
    throw gatewayError('WARP_PROXY_URL must point to loopback (localhost, 127.0.0.1 or ::1). Use WARP_PROXY_ALLOW_REMOTE=true only if you intentionally run the WARP proxy elsewhere.', 'WARP_CONFIG_ERROR');
  }
  const port = Number(parsed.port || 40000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw gatewayError('WARP_PROXY_URL has an invalid port.', 'WARP_CONFIG_ERROR');
  }
  return { protocol: parsed.protocol, host, port, label: `${parsed.protocol}//${host}:${port}` };
}

function parseTraceUrl(raw, allowHttp) {
  let parsed;
  try { parsed = new URL(String(raw || DEFAULT_TRACE_URL)); } catch {
    throw gatewayError('WARP_TRACE_URL is not a valid URL.', 'WARP_CONFIG_ERROR');
  }
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw gatewayError('WARP_TRACE_URL must use https://. WARP_TRACE_ALLOW_HTTP=true is only for local tests.', 'WARP_CONFIG_ERROR');
  }
  if (parsed.username || parsed.password) {
    throw gatewayError('WARP_TRACE_URL must not contain credentials.', 'WARP_CONFIG_ERROR');
  }
  return parsed;
}

export function buildGatewayConfig(options = {}) {
  const env = options.env || process.env;
  const host = String(options.host !== undefined ? options.host : (env.WARP_GATEWAY_HOST || '127.0.0.1'));
  const port = Number(options.port !== undefined ? options.port : (env.WARP_GATEWAY_PORT || 8788));
  const token = String(options.token !== undefined ? options.token : (env.WARP_GATEWAY_TOKEN || ''));
  const allowedOrigins = (Array.isArray(options.allowedOrigins)
    ? options.allowedOrigins
    : String(env.WARP_GATEWAY_ALLOWED_ORIGINS || '').split(','))
    .map((item) => String(item).trim().toLowerCase())
    .filter(Boolean);
  const warpProxyUrl = options.warpProxyUrl !== undefined ? options.warpProxyUrl : (env.WARP_PROXY_URL || DEFAULT_WARP_PROXY);
  const allowRemoteProxy = options.allowRemoteProxy === true || env.WARP_PROXY_ALLOW_REMOTE === 'true';
  const warpProxy = parseWarpProxy(warpProxyUrl, { allowRemote: allowRemoteProxy });
  const allowHttpTrace = options.allowHttpTrace === true || env.WARP_TRACE_ALLOW_HTTP === 'true';
  const traceUrl = parseTraceUrl(options.traceUrl !== undefined ? options.traceUrl : (env.WARP_TRACE_URL || DEFAULT_TRACE_URL), allowHttpTrace);
  const rawSessionTtl = options.sessionTtlMs !== undefined
    ? Number(options.sessionTtlMs)
    : (Number(env.WARP_SESSION_TTL_SECONDS || 3600) * 1000);
  const sessionTtlMs = Number.isFinite(rawSessionTtl) ? Math.max(60000, Math.min(86400000, rawSessionTtl)) : 3600000;
  const traceTimeoutMs = Math.max(500, Number(options.traceTimeoutMs !== undefined ? options.traceTimeoutMs : (env.WARP_TRACE_TIMEOUT_MS || 6000)) || 6000);
  const proxyConnectTimeoutMs = Math.max(500, Number(options.proxyConnectTimeoutMs || 4000));
  const healthCacheMs = Math.max(0, Number(options.healthCacheMs !== undefined ? options.healthCacheMs : 2000));
  const warpControl = options.warpControl === true || env.WARP_CONTROL_ENABLED === 'true';
  const warpCliPath = String(options.warpCliPath !== undefined ? options.warpCliPath : (env.WARP_CLI_PATH || 'warp-cli'));
  const rawSettle = Number(options.controlSettleMs !== undefined ? options.controlSettleMs : (env.WARP_CONTROL_SETTLE_MS || 0));
  const rawPoll = Number(options.controlPollAttempts !== undefined ? options.controlPollAttempts : (env.WARP_CONTROL_POLL_ATTEMPTS || 12));
  const rawPollInterval = Number(options.controlPollIntervalMs !== undefined ? options.controlPollIntervalMs : (env.WARP_CONTROL_POLL_INTERVAL_MS || 1000));
  return {
    host,
    port,
    token,
    allowedOrigins,
    warpProxy,
    traceUrl,
    allowHttpTrace,
    sessionTtlMs,
    traceTimeoutMs,
    proxyConnectTimeoutMs,
    tunnelTimeoutMs: Math.min(traceTimeoutMs, 8000),
    healthCacheMs,
    warpControl,
    warpCliPath,
    warpControlRunner: typeof options.warpControlRunner === 'function' ? options.warpControlRunner : null,
    warpControlSettleMs: Number.isFinite(rawSettle) ? Math.max(0, Math.min(10000, rawSettle)) : 0,
    warpControlPollAttempts: Number.isFinite(rawPoll) ? Math.max(1, Math.min(20, Math.floor(rawPoll))) : 12,
    warpControlPollIntervalMs: Number.isFinite(rawPollInterval) ? Math.max(0, Math.min(5000, rawPollInterval)) : 1000,
    warpControlTimeoutMs: Math.max(1000, Number(options.warpControlTimeoutMs || env.WARP_CONTROL_TIMEOUT_MS || 12000)),
    wsMaxConnections: Math.max(1, Number(options.wsMaxConnections || env.WARP_GATEWAY_WS_MAX_CONNECTIONS || 256)),
    trustProxy: options.trustProxy !== false && env.WARP_GATEWAY_TRUST_PROXY !== 'false',
    dnsLookup: typeof options.dnsLookup === 'function' ? options.dnsLookup : null
  };
}

function formatAuthority(address, port) {
  const ip = String(address);
  return `${ip.includes(':') ? '[' + ip + ']' : ip}:${port}`;
}

function connectTcp(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = net.connect({ host, port });
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('connect', onConnect);
      socket.removeListener('error', onError);
      if (error) {
        try { socket.destroy(); } catch {}
        reject(error);
        return;
      }
      socket.setTimeout(0);
      socket.setNoDelay(true);
      resolve(socket);
    };
    const onConnect = () => finish(null);
    const onError = () => finish(gatewayError(`WARP local proxy is not reachable at ${host}:${port}. Start Cloudflare WARP in local proxy mode on the gateway host.`, 'WARP_PROXY_UNREACHABLE'));
    const timer = setTimeout(() => finish(gatewayError(`WARP local proxy at ${host}:${port} did not accept a connection in time.`, 'WARP_PROXY_UNREACHABLE')), timeoutMs);
    socket.once('connect', onConnect);
    socket.once('error', onError);
  });
}

function readFromSocket(socket, check, maxBytes, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let settled = false;
    const cleanup = () => {
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      clearTimeout(timer);
    };
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) {
        try { socket.destroy(); } catch {}
        reject(error);
        return;
      }
      try { socket.pause(); } catch {}
      if (value && value.leftover && value.leftover.length) {
        try { socket.unshift(value.leftover); } catch {}
      }
      resolve(value);
    };
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > maxBytes) {
        finish(gatewayError('The WARP local proxy handshake response was too large.', 'WARP_TUNNEL_FAILED'));
        return;
      }
      let result;
      try { result = check(buffer); } catch (error) { finish(gatewayError(error.message || 'Invalid WARP proxy reply.', 'WARP_TUNNEL_FAILED')); return; }
      if (result) finish(null, result);
    };
    const onError = () => finish(gatewayError('The WARP local proxy closed the connection during the tunnel handshake.', 'WARP_TUNNEL_FAILED'));
    const onClose = () => finish(gatewayError('The WARP local proxy closed the connection before the tunnel was ready.', 'WARP_TUNNEL_FAILED'));
    const timer = setTimeout(() => finish(gatewayError('The WARP local proxy did not complete the tunnel handshake in time.', 'WARP_TUNNEL_TIMEOUT')), timeoutMs);
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.resume();
  });
}

async function readExact(socket, bytes, timeoutMs) {
  const result = await readFromSocket(socket, (buffer) => {
    if (buffer.length < bytes) return null;
    return { data: buffer.slice(0, bytes), leftover: buffer.slice(bytes) };
  }, bytes + 4096, timeoutMs);
  return result.data;
}

function ipv6ToBytes(address) {
  let value = String(address).split('%')[0].toLowerCase();
  let ipv4Tail = null;
  const lastColon = value.lastIndexOf(':');
  if (lastColon >= 0 && value.slice(lastColon + 1).includes('.')) {
    const v4 = value.slice(lastColon + 1).split('.').map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) throw new Error('Invalid IPv6 address.');
    ipv4Tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    value = value.slice(0, lastColon + 1) + '0:0';
  }
  let groups;
  if (value.includes('::')) {
    const index = value.indexOf('::');
    const left = value.slice(0, index) ? value.slice(0, index).split(':') : [];
    const right = value.slice(index + 2) ? value.slice(index + 2).split(':') : [];
    const fill = 8 - left.length - right.length;
    if (fill < 0) throw new Error('Invalid IPv6 address.');
    groups = left.concat(new Array(fill).fill('0'), right);
  } else {
    groups = value.split(':');
  }
  if (groups.length !== 8) throw new Error('Invalid IPv6 address.');
  if (ipv4Tail) {
    groups[6] = String(ipv4Tail[0]);
    groups[7] = String(ipv4Tail[1]);
  }
  const out = Buffer.alloc(16);
  groups.forEach((group, index) => {
    if (!/^[0-9a-f]{1,4}$/.test(group)) throw new Error('Invalid IPv6 address.');
    out.writeUInt16BE(parseInt(group, 16), index * 2);
  });
  return out;
}

async function connectThroughHttpProxy(proxy, address, port, timeoutMs) {
  const socket = await connectTcp(proxy.host, proxy.port, timeoutMs);
  const authority = formatAuthority(address, port);
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Connection: keep-alive\r\n\r\n`);
  const response = await readFromSocket(socket, (buffer) => {
    const end = buffer.indexOf('\r\n\r\n');
    if (end < 0) return null;
    return { header: buffer.slice(0, end).toString('latin1'), leftover: buffer.slice(end + 4) };
  }, 16384, timeoutMs);
  const firstLine = response.header.split('\r\n')[0] || '';
  const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(firstLine);
  if (!match || Number(match[1]) < 200 || Number(match[1]) >= 300) {
    throw gatewayError(`WARP local proxy refused the tunnel (${firstLine.slice(0, 80) || 'no response'}).`, 'WARP_TUNNEL_FAILED');
  }
  // readFromSocket leaves the socket paused so handshake bytes are not lost. Resume it for the
  // HTTP request/response stream (the HTTPS agent wraps it with tls.connect straight away).
  try { socket.resume(); } catch {}
  return socket;
}

async function connectThroughSocks5Proxy(proxy, address, port, timeoutMs) {
  const socket = await connectTcp(proxy.host, proxy.port, timeoutMs);
  socket.write(Buffer.from([0x05, 0x01, 0x00]));
  const greeting = await readExact(socket, 2, timeoutMs);
  if (greeting[0] !== 0x05 || greeting[1] !== 0x00) {
    throw gatewayError('WARP local SOCKS5 proxy requires an unsupported authentication method.', 'WARP_TUNNEL_FAILED');
  }
  const family = isIP(address);
  let request;
  if (family === 4) {
    const parts = address.split('.').map(Number);
    request = Buffer.from([0x05, 0x01, 0x00, 0x01, ...parts, (port >> 8) & 0xff, port & 0xff]);
  } else if (family === 6) {
    request = Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x04]),
      ipv6ToBytes(address),
      Buffer.from([(port >> 8) & 0xff, port & 0xff])
    ]);
  } else {
    try { socket.destroy(); } catch {}
    throw gatewayError('The WARP gateway can only tunnel to a validated IP address.', 'WARP_TUNNEL_FAILED');
  }
  socket.write(request);
  const head = await readExact(socket, 4, timeoutMs);
  if (head[0] !== 0x05) throw gatewayError('The WARP local proxy returned an invalid SOCKS5 reply.', 'WARP_TUNNEL_FAILED');
  if (head[1] !== 0x00) throw gatewayError(`WARP local proxy refused the SOCKS5 tunnel (reply ${head[1]}).`, 'WARP_TUNNEL_FAILED');
  if (head[2] !== 0x00) throw gatewayError('The WARP local proxy returned an unsupported SOCKS5 address type.', 'WARP_TUNNEL_FAILED');
  const atyp = head[3];
  if (atyp === 0x01) await readExact(socket, 4 + 2, timeoutMs);
  else if (atyp === 0x04) await readExact(socket, 16 + 2, timeoutMs);
  else if (atyp === 0x03) {
    const length = await readExact(socket, 1, timeoutMs);
    await readExact(socket, length[0] + 2, timeoutMs);
  } else {
    throw gatewayError('The WARP local proxy returned an unknown SOCKS5 address type.', 'WARP_TUNNEL_FAILED');
  }
  try { socket.resume(); } catch {}
  return socket;
}

export async function openWarpTunnel(proxy, address, port, timeoutMs = 8000) {
  if (!isIP(String(address))) throw gatewayError('The WARP gateway can only tunnel to a validated IP address.', 'WARP_TUNNEL_FAILED');
  try {
    if (proxy.protocol === 'socks5:') return await connectThroughSocks5Proxy(proxy, address, Number(port), timeoutMs);
    return await connectThroughHttpProxy(proxy, address, Number(port), timeoutMs);
  } catch (error) {
    if (error && typeof error.code === 'string' && error.code.startsWith('WARP_')) throw error;
    throw gatewayError('The WARP gateway could not open a tunnel: ' + (error && error.message ? error.message : 'unknown error'), 'WARP_TUNNEL_FAILED');
  }
}

function resolvePinnedTarget(options, dnsResolver) {
  return new Promise((resolve, reject) => {
    const hostname = options.host;
    const done = (error, address, family) => {
      if (error) {
        reject(gatewayError('Could not resolve the validated target address for the WARP tunnel.', 'WARP_TUNNEL_FAILED'));
        return;
      }
      let entries;
      if (Array.isArray(address)) entries = address;
      else if (address && typeof address === 'object') entries = [address];
      else entries = [{ address, family }];
      const valid = entries.find((entry) => entry && isIP(String(entry.address)));
      if (!valid) {
        reject(gatewayError('The WARP tunnel did not receive a validated IP address.', 'WARP_TUNNEL_FAILED'));
        return;
      }
      resolve({ address: String(valid.address), family: Number(valid.family) || isIP(String(valid.address)) });
    };
    try {
      if (typeof options.lookup === 'function') {
        const maybe = options.lookup(hostname, { all: true }, done);
        if (maybe && typeof maybe.then === 'function') maybe.then((value) => done(null, value), done);
        return;
      }
      const lookupPromise = dnsResolver ? dnsResolver(hostname, { all: true }) : dnsLookup(hostname, { all: true });
      Promise.resolve(lookupPromise).then((value) => done(null, value), done);
    } catch (error) {
      done(error);
    }
  });
}

export function createWarpAgents(proxy, options = {}) {
  const tunnelTimeoutMs = Math.max(500, Number(options.tunnelTimeoutMs) || 8000);
  const dnsResolver = typeof options.dnsLookup === 'function' ? options.dnsLookup : null;

  class WarpHttpAgent extends http.Agent {
    constructor() {
      super({ keepAlive: true, maxSockets: 32, maxFreeSockets: 8, timeout: 30000 });
    }
    createConnection(options, callback) {
      resolvePinnedTarget(options, dnsResolver)
        .then(({ address }) => openWarpTunnel(proxy, address, Number(options.port) || 80, tunnelTimeoutMs))
        .then((socket) => callback(null, socket), (error) => callback(error));
    }
  }

  class WarpHttpsAgent extends https.Agent {
    constructor() {
      super({ keepAlive: true, maxSockets: 32, maxFreeSockets: 8, timeout: 30000, keepAliveMsecs: 1000 });
    }
    createConnection(options, callback) {
      resolvePinnedTarget(options, dnsResolver)
        .then(({ address }) => openWarpTunnel(proxy, address, Number(options.port) || 443, tunnelTimeoutMs))
        .then((socket) => {
          const host = String(options.host || '');
          const servernameHost = String(options.servername || host);
          const tlsSocket = tls.connect({
            socket,
            host,
            port: Number(options.port) || 443,
            servername: isIP(servernameHost) ? undefined : servernameHost,
            ALPNProtocols: ['http/1.1'],
            rejectUnauthorized: true
          });
          const onSecure = () => {
            tlsSocket.removeListener('error', onError);
            callback(null, tlsSocket);
          };
          const onError = (error) => {
            try { tlsSocket.destroy(); } catch {}
            callback(error);
          };
          tlsSocket.once('secureConnect', onSecure);
          tlsSocket.once('error', onError);
        }, (error) => callback(error));
    }
  }

  const httpAgent = new WarpHttpAgent();
  const httpsAgent = new WarpHttpsAgent();
  return {
    http: httpAgent,
    https: httpsAgent,
    destroy() {
      try { httpAgent.destroy(); } catch {}
      try { httpsAgent.destroy(); } catch {}
    }
  };
}

function traceRequestOptions(config, agents) {
  const target = config.traceUrl;
  const isHttps = target.protocol === 'https:';
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const port = Number(target.port) || (isHttps ? 443 : 80);
  const lookupFn = config.dnsLookup
    ? (hostname, options, callback) => {
        try {
          const result = config.dnsLookup(hostname, options);
          if (result && typeof result.then === 'function') result.then((value) => callback(null, value), callback);
          else callback(null, result);
        } catch (error) { callback(error); }
      }
    : (hostname, options, callback) => {
        dnsLookup(hostname, options).then((value) => callback(null, value), callback);
      };
  return {
    protocol: target.protocol,
    hostname: host,
    port,
    path: target.pathname + target.search,
    method: 'GET',
    headers: {
      'User-Agent': 'CodeMathsWarpGateway/1.0',
      'Accept': 'text/plain',
      'Connection': 'close'
    },
    agent: isHttps ? agents.https : agents.http,
    servername: isHttps && !isIP(host) ? host : undefined,
    lookup: lookupFn,
    timeout: config.traceTimeoutMs
  };
}

async function fetchTraceViaWarp(config, agents) {
  const target = config.traceUrl;
  const isHttps = target.protocol === 'https:';
  const transport = isHttps ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error); else resolve(value);
    };
    let request;
    try {
      request = transport.request(traceRequestOptions(config, agents), (response) => {
        const status = Number(response.statusCode) || 0;
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_TRACE_BYTES) {
            const error = gatewayError('The WARP verification response was too large.', 'WARP_TRACE_FAILED');
            try { request.destroy(error); } catch {}
            finish(error);
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', (error) => finish(gatewayError('The WARP verification response failed: ' + (error && error.message ? error.message : 'unknown error'), 'WARP_TRACE_FAILED')));
        response.on('end', () => finish(null, { status, body: Buffer.concat(chunks).toString('utf8') }));
      });
    } catch (error) {
      finish(gatewayError('The gateway could not start the WARP verification request: ' + (error && error.message ? error.message : 'unknown error'), 'WARP_TRACE_FAILED'));
      return;
    }
    request.on('timeout', () => {
      const error = gatewayError('The WARP verification request timed out.', 'WARP_TRACE_TIMEOUT');
      try { request.destroy(error); } catch {}
      finish(error);
    });
    request.on('error', (error) => {
      if (error && typeof error.code === 'string' && error.code.startsWith('WARP_')) {
        finish(error);
        return;
      }
      finish(gatewayError('The gateway could not reach the WARP verification endpoint: ' + (error && error.message ? error.message : 'unknown error'), 'WARP_TRACE_FAILED'));
    });
    request.end();
  });
}

export function isPublicEgressIp(address) {
  const value = String(address || '').trim();
  const family = isIP(value);
  if (family === 4) {
    const parts = value.split('.').map(Number);
    if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return false;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return false;
    if (parts[0] === 169 && parts[1] === 254) return false;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return false;
    if (parts[0] === 192 && parts[1] === 168) return false;
    if (parts[0] >= 224) return false;
    return true;
  }
  if (family === 6) {
    const lower = value.toLowerCase();
    if (lower === '::' || lower === '::1' || lower.startsWith('::ffff:')) return false;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return false;
    if (/^fe[89ab]/.test(lower)) return false;
    return true;
  }
  return false;
}

// Performs the real WARP verification. A configured proxy is not treated as connected until the
// local proxy is reachable, the Cloudflare trace fetched through it reports warp=on/plus, and the
// reported egress IP is a valid public address (routing check).
export async function probeWarpHealth(config, agents) {
  const started = Date.now();
  const result = {
    configured: Boolean(config.warpProxy),
    available: false,
    connected: false,
    confirmed: false,
    warpState: '',
    colo: '',
    egressIp: '',
    latencyMs: null,
    lastCheckedAt: new Date().toISOString(),
    error: '',
    checks: {
      proxy: { ok: false, latencyMs: null, error: '' },
      trace: { ok: false, latencyMs: null, error: '' },
      routing: { ok: false, egressIp: '', warpState: '', error: '' }
    }
  };
  const proxyStarted = Date.now();
  try {
    const probeSocket = await connectTcp(config.warpProxy.host, config.warpProxy.port, config.proxyConnectTimeoutMs);
    try { probeSocket.destroy(); } catch {}
    result.available = true;
    result.checks.proxy = { ok: true, latencyMs: Date.now() - proxyStarted, error: '' };
  } catch (error) {
    result.checks.proxy = {
      ok: false,
      latencyMs: Date.now() - proxyStarted,
      error: error && error.message ? error.message : 'The local WARP proxy is not reachable.'
    };
    result.error = result.checks.proxy.error;
    result.latencyMs = Date.now() - started;
    return result;
  }
  const traceStarted = Date.now();
  try {
    const trace = await fetchTraceViaWarp(config, agents);
    result.checks.trace.latencyMs = Date.now() - traceStarted;
    if (trace.status < 200 || trace.status >= 300) {
      throw gatewayError(`The WARP verification endpoint returned HTTP ${trace.status}.`, 'WARP_TRACE_FAILED');
    }
    const params = {};
    for (const line of trace.body.split(/\r?\n/)) {
      const index = line.indexOf('=');
      if (index > 0) params[line.slice(0, index).trim()] = line.slice(index + 1).trim();
    }
    result.warpState = params.warp || '';
    result.colo = params.colo || '';
    result.egressIp = params.ip || '';
    result.checks.trace.ok = true;
    if (/^(on|plus)$/i.test(result.warpState)) {
      if (isPublicEgressIp(result.egressIp)) {
        result.confirmed = true;
        result.connected = true;
        result.checks.routing = { ok: true, egressIp: result.egressIp, warpState: result.warpState, error: '' };
      } else {
        result.error = 'Cloudflare reports WARP on, but the trace did not include a valid public egress IP. Routing through WARP is not confirmed.';
        result.checks.routing = { ok: false, egressIp: result.egressIp, warpState: result.warpState, error: result.error };
      }
    } else {
      result.error = `Cloudflare reports warp=${result.warpState || 'unknown'} through the local proxy. WARP is not confirmed as connected.`;
      result.checks.routing = { ok: false, egressIp: result.egressIp, warpState: result.warpState, error: result.error };
    }
  } catch (error) {
    result.checks.trace = {
      ok: false,
      latencyMs: Date.now() - traceStarted,
      error: error && error.message ? error.message : 'The WARP verification request failed.'
    };
    result.checks.routing = {
      ok: false,
      egressIp: '',
      warpState: result.warpState,
      error: 'The external IP/routing check did not run because the trace request failed.'
    };
    result.error = result.checks.trace.error;
  }
  result.latencyMs = Date.now() - started;
  return result;
}

// Direct (non-WARP) trace request used to confirm normal connectivity after disconnect.
function fetchTraceDirect(config) {
  const target = config.traceUrl;
  const isHttps = target.protocol === 'https:';
  const transport = isHttps ? https : http;
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const options = {
    protocol: target.protocol,
    hostname: host,
    port: Number(target.port) || (isHttps ? 443 : 80),
    path: target.pathname + target.search,
    method: 'GET',
    headers: {
      'User-Agent': 'CodeMathsWarpGateway/1.0',
      'Accept': 'text/plain',
      'Connection': 'close'
    },
    timeout: config.traceTimeoutMs
  };
  if (isHttps && !isIP(host)) options.servername = host;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error); else resolve(value);
    };
    let request;
    try {
      request = transport.request(options, (response) => {
        const status = Number(response.statusCode) || 0;
        response.resume();
        response.on('end', () => finish(null, { status }));
        response.on('error', (error) => finish(gatewayError('Normal connectivity check failed: ' + (error && error.message ? error.message : 'response error'), 'WARP_NORMAL_CHECK_FAILED')));
      });
    } catch (error) {
      finish(gatewayError('Normal connectivity check could not start: ' + (error && error.message ? error.message : 'unknown error'), 'WARP_NORMAL_CHECK_FAILED'));
      return;
    }
    request.on('timeout', () => {
      const error = gatewayError('Normal connectivity check timed out.', 'WARP_NORMAL_CHECK_TIMEOUT');
      try { request.destroy(error); } catch {}
      finish(error);
    });
    request.on('error', (error) => finish(error && typeof error.code === 'string' && error.code.startsWith('WARP_') ? error : gatewayError('Normal connectivity check failed: ' + (error && error.message ? error.message : 'network error'), 'WARP_NORMAL_CHECK_FAILED')));
    request.end();
  });
}

async function checkNormalConnectivity(config) {
  const started = Date.now();
  try {
    const response = await fetchTraceDirect(config);
    if (response.status < 200 || response.status >= 300) {
      return { ok: false, status: response.status, latencyMs: Date.now() - started, error: `Normal connectivity check returned HTTP ${response.status}.` };
    }
    return { ok: true, status: response.status, latencyMs: Date.now() - started, error: '' };
  } catch (error) {
    return { ok: false, status: null, latencyMs: Date.now() - started, error: error && error.message ? error.message : 'Normal connectivity check failed.' };
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

function classifyWarpCommandError(error) {
  const code = error && error.code;
  const exitCode = Number(error && error.exitCode) || 1;
  if (code === 'ENOENT' || exitCode === 127) return { ok: false, exitCode: 127, missing: true, timeout: false, output: '' };
  if (code === 'ETIMEDOUT' || exitCode === 124 || (error && error.timeout === true)) return { ok: false, exitCode: 124, missing: false, timeout: true, output: '' };
  const message = String(error && error.message ? error.message : error || 'WARP control command failed.').slice(0, 500);
  return { ok: false, exitCode, missing: false, timeout: false, output: message };
}

function sanitizeWarpCommandFailure(action, command) {
  if (command.missing) return 'warp-cli is not installed on the gateway host.';
  if (command.timeout) return `warp-cli ${action} did not finish in time.`;
  const raw = String(command.output || '');
  if (/permission denied|access denied|not authorized|requires (root|administrator)|must be run as (root|administrator)|sudo/i.test(raw)) {
    return `warp-cli ${action} failed: permission denied.`;
  }
  if (/not logged in|login required|registration|not registered|unauthorized|authentication/i.test(raw)) {
    return `warp-cli ${action} failed: the WARP client is not registered or authenticated.`;
  }
  return `warp-cli ${action} failed (exit code ${command.exitCode}). Check the Cloudflare WARP client on the gateway host.`;
}

function runWarpControlCommand(config, action) {
  return new Promise((resolve) => {
    if (!['status', 'connect', 'disconnect'].includes(action)) {
      resolve({ ok: false, action, exitCode: 2, missing: false, timeout: false, output: 'Unsupported WARP control action.' });
      return;
    }
    const timeoutMs = action === 'status' ? Math.min(config.warpControlTimeoutMs, 5000) : config.warpControlTimeoutMs;
    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ action, ...result });
    };
    if (config.warpControlRunner) {
      timer = setTimeout(() => finish({ ok: false, exitCode: 124, missing: false, timeout: true, output: '' }), timeoutMs);
      Promise.resolve()
        .then(() => config.warpControlRunner(action))
        .then((value) => finish({ ok: true, exitCode: 0, missing: false, timeout: false, output: value == null ? '' : String(value).slice(0, 500) }))
        .catch((error) => finish(classifyWarpCommandError(error)));
      return;
    }
    let output = '';
    const append = (chunk) => { output = (output + String(chunk)).slice(-2000); };
    let child;
    try {
      child = spawn(config.warpCliPath, [action], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false });
    } catch (error) {
      finish(classifyWarpCommandError(error));
      return;
    }
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', (error) => finish(classifyWarpCommandError(error)));
    child.on('close', (code) => finish({
      ok: code === 0,
      exitCode: Number.isInteger(code) ? code : 1,
      missing: false,
      timeout: false,
      output: output.trim().slice(0, 500) || (code === 0 ? 'ok' : 'warp-cli returned an error.')
    }));
    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ ok: false, exitCode: 124, missing: false, timeout: true, output: '' });
    }, timeoutMs);
  });
}

export async function changeWarpConnection(config, agents, state, action) {
  if (!['connect', 'disconnect'].includes(action)) {
    return { ok: false, status: 400, commandOk: false, code: 'WARP_CONTROL_INVALID', error: 'Unsupported WARP control action.' };
  }
  if (!config.warpControl) {
    return { ok: false, status: 501, commandOk: false, code: 'WARP_CONTROL_UNAVAILABLE', error: 'WARP connect/disconnect is disabled on this gateway. Set WARP_CONTROL_ENABLED=true on a host where warp-cli can control the Cloudflare WARP client.' };
  }
  if (!config.token) {
    return { ok: false, status: 503, commandOk: false, code: 'WARP_CONTROL_AUTH_REQUIRED', error: 'WARP_GATEWAY_TOKEN must be configured on the gateway before WARP control can be used.' };
  }
  if (!state.control) state.control = { inFlight: null, seq: 0, last: null };
  if (state.control.inFlight) {
    return {
      ok: false,
      status: 409,
      commandOk: false,
      busy: true,
      action: state.control.inFlight.action,
      code: 'WARP_BUSY',
      error: `Another WARP ${state.control.inFlight.action} operation is already in progress. Wait for it to finish.`
    };
  }
  const operation = { id: ++state.control.seq, action, startedAt: Date.now() };
  state.control.inFlight = operation;
  let finalResult = null;
  const finish = (result) => { finalResult = result; return result; };
  try {
    // Verify the WARP client is installed and operational before changing state.
    const clientStatus = await runWarpControlCommand(config, 'status');
    if (!clientStatus.ok) {
      if (clientStatus.missing) {
        return finish({ ok: false, status: 503, commandOk: false, action, code: 'WARP_CLIENT_MISSING', error: 'warp-cli is not installed on the gateway host.', exitCode: 127 });
      }
      if (clientStatus.timeout) {
        return finish({ ok: false, status: 504, commandOk: false, action, code: 'WARP_CLIENT_TIMEOUT', error: 'warp-cli status did not finish in time.', exitCode: 124 });
      }
      return finish({ ok: false, status: 502, commandOk: false, action, code: 'WARP_CLIENT_UNAVAILABLE', error: 'The WARP client is not operational on the gateway host: ' + sanitizeWarpCommandFailure('status', clientStatus), exitCode: clientStatus.exitCode });
    }
    // Connect is idempotent: do not run a duplicate command when routing is already confirmed.
    if (action === 'connect') {
      const current = await probeWarpHealth(config, agents);
      state.health = current;
      state.healthCheckedAt = Date.now();
      if (current.connected === true) {
        return finish({ ok: true, commandOk: true, alreadyConnected: true, action, exitCode: 0, warp: current });
      }
    }
    const command = await runWarpControlCommand(config, action);
    if (!command.ok) {
      if (command.missing) {
        return finish({ ok: false, status: 503, commandOk: false, action, code: 'WARP_CLIENT_MISSING', error: 'warp-cli is not installed on the gateway host.', exitCode: 127 });
      }
      if (command.timeout) {
        return finish({ ok: false, status: 504, commandOk: false, action, code: action === 'connect' ? 'WARP_CONNECT_TIMEOUT' : 'WARP_DISCONNECT_TIMEOUT', error: `warp-cli ${action} did not finish in time.`, exitCode: 124 });
      }
      return finish({ ok: false, status: 502, commandOk: false, action, code: action === 'connect' ? 'WARP_CONNECT_FAILED' : 'WARP_DISCONNECT_FAILED', error: sanitizeWarpCommandFailure(action, command), exitCode: command.exitCode });
    }
    if (config.warpControlSettleMs > 0) await sleep(config.warpControlSettleMs);
    let warp = null;
    for (let attempt = 1; attempt <= config.warpControlPollAttempts; attempt++) {
      warp = await probeWarpHealth(config, agents);
      state.health = warp;
      state.healthCheckedAt = Date.now();
      const reachedGoal = action === 'connect' ? warp.connected === true : warp.connected !== true;
      if (reachedGoal || attempt >= config.warpControlPollAttempts) break;
      await sleep(config.warpControlPollIntervalMs);
    }
    const reachedGoal = action === 'connect' ? Boolean(warp && warp.connected === true) : Boolean(warp && warp.connected !== true);
    if (!reachedGoal) {
      return finish({
        ok: false,
        status: 502,
        commandOk: true,
        action,
        exitCode: command.exitCode,
        warp,
        code: action === 'connect' ? 'WARP_CONNECT_NOT_CONFIRMED' : 'WARP_DISCONNECT_NOT_CONFIRMED',
        error: action === 'connect'
          ? 'warp-cli connect exited successfully, but Cloudflare trace and external IP/routing checks did not confirm WARP as connected.'
          : 'warp-cli disconnect exited successfully, but the gateway still reports WARP as connected.'
      });
    }
    let normalConnectivity = null;
    if (action === 'disconnect') {
      normalConnectivity = await checkNormalConnectivity(config);
      if (!normalConnectivity.ok) {
        return finish({
          ok: false,
          status: 502,
          commandOk: true,
          action,
          exitCode: command.exitCode,
          warp,
          normalConnectivity,
          code: 'WARP_NORMAL_ROUTE_UNCONFIRMED',
          error: 'warp-cli disconnect ran and WARP is off, but normal network connectivity could not be confirmed: ' + normalConnectivity.error
        });
      }
    }
    return finish({ ok: true, commandOk: true, action, exitCode: command.exitCode, warp, ...(normalConnectivity ? { normalConnectivity } : {}) });
  } finally {
    state.control.inFlight = null;
    state.control.last = {
      action: finalResult && finalResult.action ? finalResult.action : action,
      ok: Boolean(finalResult && finalResult.ok),
      code: finalResult && finalResult.code ? finalResult.code : (finalResult && finalResult.ok ? 'OK' : 'WARP_CONTROL_FAILED'),
      at: new Date().toISOString(),
      durationMs: Date.now() - operation.startedAt,
      id: operation.id,
      exitCode: finalResult && finalResult.exitCode != null ? finalResult.exitCode : null
    };
  }
}

function createSessionToken(secret, ttlMs) {
  const expiresAt = Date.now() + ttlMs;
  const nonce = randomBytes(12).toString('base64url');
  const data = `${expiresAt}.${nonce}`;
  const signature = createHmac('sha256', secret).update(data).digest('base64url');
  return { token: `${data}.${signature}`, expiresAt };
}

export function verifySessionToken(secret, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return false;
  const expiresAt = Number(parts[0]);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;
  const data = `${parts[0]}.${parts[1]}`;
  const expected = createHmac('sha256', secret).update(data).digest('base64url');
  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(parts[2]);
  if (expectedBuffer.length !== actualBuffer.length) return false;
  try { return timingSafeEqual(expectedBuffer, actualBuffer); } catch { return false; }
}

function safeTokenEqual(expected, actual) {
  if (!expected) return true;
  if (!actual) return false;
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(actual));
  if (a.length !== b.length) return false;
  try { return timingSafeEqual(a, b); } catch { return false; }
}

function gatewayCors(req, config) {
  const origin = req.headers.origin ? String(req.headers.origin) : '';
  let allow = '';
  if (!config.allowedOrigins.length) allow = origin || '*';
  else if (origin && config.allowedOrigins.includes(origin.toLowerCase())) allow = origin;
  const allowed = !config.allowedOrigins.length || !origin || Boolean(allow);
  const headers = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Warp-Gateway-Token, X-Warp-Control, X-Requested-With',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '600'
  };
  if (allow) {
    headers['Access-Control-Allow-Origin'] = allow;
    if (allow !== '*') headers['Vary'] = 'Origin';
  }
  return { allowed, headers };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders
  });
  res.end(body);
}

function sendUnauthorized(req, res, config, message = 'Gateway access token is required.') {
  const cors = gatewayCors(req, config);
  if (req.headers.accept && String(req.headers.accept).includes('application/json')) {
    sendJson(res, 401, { ok: false, error: message, code: 'WARP_GATEWAY_UNAUTHORIZED' }, cors.headers);
    return;
  }
  const body = Buffer.from(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>WARP gateway access required</title></head><body><h1>WARP gateway access required</h1><p>${message}</p></body></html>`);
  res.writeHead(401, {
    ...cors.headers,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length
  });
  res.end(body);
}

function gatewayIceSummary() {
  const stun = String(process.env.WEB_PROXY_STUN_URLS || 'stun:stun.cloudflare.com:3478').split(/[\s,]+/).filter((v) => /^stuns?:/i.test(v));
  const turn = String(process.env.WEB_PROXY_TURN_URLS || '').split(/[\s,]+/).filter((v) => /^turns?:/i.test(v));
  const turnSecret = String(process.env.WEB_PROXY_TURN_SECRET || '');
  return { stunConfigured: stun.length > 0, turnConfigured: turn.length > 0 && turnSecret.length >= 16, udpRelay: turn.length > 0 && turnSecret.length >= 16 };
}

export function buildIcePayload(env = process.env) {
  const stunUrls = String(env.WEB_PROXY_STUN_URLS || 'stun:stun.cloudflare.com:3478').split(/[\s,]+/).map((v) => v.trim()).filter((v) => /^stuns?:/i.test(v));
  const turnUrls = String(env.WEB_PROXY_TURN_URLS || '').split(/[\s,]+/).map((v) => v.trim()).filter((v) => /^turns?:/i.test(v));
  const turnSecret = String(env.WEB_PROXY_TURN_SECRET || '');
  const ttlSeconds = 6 * 60 * 60;
  const iceServers = [];
  if (stunUrls.length) iceServers.push({ urls: stunUrls.slice(0, 4) });
  let turnConfigured = false;
  let turnError = '';
  if (turnUrls.length && turnSecret.length >= 16) {
    const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
    const username = `${expires}:cmgw${randomBytes(8).toString('hex')}`;
    const credential = createHmac('sha1', turnSecret).update(username).digest('base64');
    iceServers.push({ urls: turnUrls.slice(0, 4), username, credential });
    turnConfigured = true;
  } else if (turnUrls.length) {
    turnError = 'WEB_PROXY_TURN_SECRET (16+ characters) is required.';
  }
  return {
    ok: true,
    iceServers,
    stunConfigured: stunUrls.length > 0,
    turnConfigured,
    udpRelay: turnConfigured,
    ttlSeconds,
    error: turnError,
    note: 'STUN/TURN credentials are ephemeral. TURN relays UDP media through the configured coturn server; the WARP/HTTP gateway never carries WebRTC media.'
  };
}

function healthPayload(config, state, warp) {
  const ice = gatewayIceSummary();
  const controlSupported = Boolean(config.warpControl && config.token);
  const wsPath = config.token ? '/api/web/s/<session-token>/ws' : '/api/web/ws';
  return {
    ok: true,
    service: 'Code Maths WARP Gateway',
    version: GATEWAY_VERSION,
    gateway: {
      ok: true,
      uptimeMs: Date.now() - state.startedAt,
      authRequired: Boolean(config.token),
      allowedOriginsConfigured: config.allowedOrigins.length > 0,
      proxyProtocol: config.warpProxy.protocol.replace(':', ''),
      warpControlEnabled: config.warpControl,
      warpControlReady: controlSupported
    },
    warp,
    routing: {
      gatewayModes: ['normal', 'auto', 'warp'],
      gatewayRoute: 'warp',
      normalFallbackRequired: true,
      privateTargetsAllowed: false,
      note: 'The gateway handles public HTTP(S) and WebSocket targets with the shared proxy policy. Keep the normal proxy backend for automatic fallback and private-destination blocking.'
    },
    features: {
      httpProxy: true,
      httpsProxy: true,
      tcpOnly: !ice.udpRelay,
      webSockets: true,
      webSocketTls: true,
      webRtc: true,
      webRtcIce: true,
      udp: ice.udpRelay,
      webRtcUdpRelay: ice.udpRelay,
      stunConfigured: ice.stunConfigured,
      turnConfigured: ice.turnConfigured,
      warpControl: controlSupported,
      privateTargets: false,
      dnsPinning: true,
      trafficMustBeConfirmedByGateway: true,
      warpConfirmed: warp.confirmed === true
    },
    websocket: {
      path: wsPath,
      protocols: ['ws:', 'wss:'],
      sameHostSessionCookies: true,
      note: 'Real HTTP Upgrade relay. Browser frames are piped end-to-end without decoding or simulation.'
    },
    ice: {
      stunConfigured: ice.stunConfigured,
      turnConfigured: ice.turnConfigured,
      udpRelay: ice.udpRelay,
      endpoint: '/api/rtc/ice',
      note: ice.turnConfigured ? 'STUN and ephemeral TURN credentials are issued to proxied pages. TURN media is carried by the configured coturn relay.' : 'STUN only. Set WEB_PROXY_TURN_URLS and WEB_PROXY_TURN_SECRET and run coturn for UDP relay.'
    },
    serviceWorkers: {
      sandboxedSupported: false,
      siteOrigins: config.siteOrigins || { enabled: false },
      note: config.siteOrigins && config.siteOrigins.enabled
        ? 'Open a page on its isolated site origin to register a real service worker. The /api/web iframe stays sandboxed.'
        : 'Set PROXY_SITE_DOMAIN (and run the site-origin listener) to enable real service-worker origins.'
    },
    limits: {
      maxRequestBodyBytes: MAX_GATEWAY_BODY,
      traceTimeoutMs: config.traceTimeoutMs,
      proxyConnectTimeoutMs: config.proxyConnectTimeoutMs,
      tunnelTimeoutMs: config.tunnelTimeoutMs,
      sessionTtlMs: config.sessionTtlMs,
      maxWebSocketConnections: config.wsMaxConnections,
      note: 'Cloudflare One local proxy mode can enforce a 10 second per-request limit and carries TCP only. WebRTC media uses STUN/TURN directly, not the WARP HTTP proxy.'
    },
    proxyPath: config.token ? null : '/api/web',
    auth: {
      required: Boolean(config.token),
      header: 'X-Warp-Gateway-Token',
      sessionPath: '/api/warp/session'
    },
    control: {
      supported: controlSupported,
      configured: config.warpControl,
      authRequired: Boolean(config.token),
      connected: Boolean(warp && warp.connected),
      busy: Boolean(state.control && state.control.inFlight),
      inFlight: state.control && state.control.inFlight ? { action: state.control.inFlight.action, startedAt: state.control.inFlight.startedAt } : null,
      lastOperation: state.control && state.control.last ? state.control.last : null,
      actions: ['connect', 'disconnect'],
      csrfHeader: 'X-Warp-Control',
      statusEndpoint: '/api/warp/status',
      note: controlSupported
        ? 'POST /api/warp/connect or /api/warp/disconnect requires the gateway token, an allowed Origin, X-Warp-Control: 1 and JSON content type. It runs allowlisted warp-cli status/connect/disconnect, locks concurrent operations, and confirms state with Cloudflare trace plus an external IP check.'
        : (!config.warpControl
            ? 'Set WARP_CONTROL_ENABLED=true on the gateway host to allow real warp-cli connect/disconnect.'
            : 'Set WARP_GATEWAY_TOKEN on the gateway host before enabling WARP control.')
    },
    note: 'WARP runs on this gateway host. Netlify Functions cannot host a persistent WARP tunnel and remain the normal proxy fallback.'
  };
}

async function readRequestBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('Request body too large');
      error.code = 'BODY_TOO_LARGE';
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function handleProxyRoute(req, res, config, state, pathname) {
  if (config.token) {
    const match = /^\/api\/web\/s\/([^/]+)$/.exec(pathname);
    if (!match || !verifySessionToken(config.token, decodeURIComponent(match[1]))) {
      sendUnauthorized(req, res, config, 'The WARP gateway session is missing or expired. Open WARP settings and check the connection again.');
      return;
    }
  } else if (pathname !== '/api/web' && !/^\/api\/web\/s\/[^/]+$/.test(pathname)) {
    sendJson(res, 404, { ok: false, error: 'Not found.', code: 'NOT_FOUND' });
    return;
  }
  const abortController = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abortController.abort(); });
  const headers = new Headers();
  const blocked = new Set([
    'host', 'connection', 'proxy-authorization', 'x-forwarded-for',
    'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'x-warp-gateway-token'
  ]);
  for (const [key, value] of Object.entries(req.headers)) {
    if (value == null) continue;
    if (blocked.has(key.toLowerCase())) continue;
    headers.set(key, Array.isArray(value) ? value.join(', ') : String(value));
  }
  let body;
  if (!['GET', 'HEAD'].includes(req.method || 'GET')) {
    try {
      body = await readRequestBody(req, MAX_GATEWAY_BODY);
    } catch (error) {
      sendJson(res, 413, { ok: false, error: 'Request body too large.', code: 'REQUEST_TOO_LARGE' });
      return;
    }
  }
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto = config.trustProxy && (forwardedProto === 'https' || forwardedProto === 'http') ? forwardedProto : 'http';
  const hostHeader = String(req.headers.host || `${config.host}:${config.port}`);
  const requestUrl = new URL(req.url || '/', `${proto}://${hostHeader}`);
  const request = new Request(requestUrl.href, {
    method: req.method,
    headers,
    signal: abortController.signal,
    body: ['GET', 'HEAD'].includes(req.method || 'GET') ? undefined : body
  });
  const realtimeBase = config.token ? pathname : '/api/web';
  const realtimeEndpoint = `${proto === 'https' ? 'wss' : 'ws'}://${hostHeader}${realtimeBase}/ws`;
  const response = await handleWebProxy(request, {
    ip: req.socket.remoteAddress || 'gateway',
    gateway: true,
    warpGateway: true,
    realtimeEndpoint,
    siteOrigins: config.siteOrigins
  });
  const outHeaders = {};
  response.headers.forEach((value, key) => { outHeaders[key] = value; });
  res.writeHead(response.status, outHeaders);
  if (req.method === 'HEAD' || !response.body) {
    if (response.body) { try { await response.body.cancel(); } catch {} }
    res.end();
    return;
  }
  const stream = Readable.fromWeb(response.body);
  stream.on('error', () => { try { res.destroy(); } catch {} });
  res.on('close', () => { try { stream.destroy(); } catch {} });
  stream.pipe(res);
}

export function createWarpGatewayServer(options = {}) {
  const config = buildGatewayConfig(options);
  config.siteOrigins = options.siteOrigins || siteOriginSummary(siteOriginConfigFromEnv(options.env || process.env));
  if (!process.env.WEB_PROXY_SESSION_SECRET) {
    process.env.WEB_PROXY_SESSION_SECRET = randomBytes(32).toString('hex');
    console.warn('WEB_PROXY_SESSION_SECRET is not set. The gateway is using an ephemeral secret; set it for persistent login sessions.');
  }
  const agents = createWarpAgents(config.warpProxy, { tunnelTimeoutMs: config.tunnelTimeoutMs, dnsLookup: config.dnsLookup });
  const state = {
    startedAt: Date.now(),
    health: null,
    healthCheckedAt: 0,
    control: { inFlight: null, seq: 0, last: null }
  };
  let wsConnections = 0;
  __setAgentProviderForGateway((kind) => (kind === 'https' ? agents.https : agents.http));

  async function getHealth(force) {
    if (!force && state.health && (Date.now() - state.healthCheckedAt) < config.healthCacheMs) return state.health;
    const warp = await probeWarpHealth(config, agents);
    state.health = warp;
    state.healthCheckedAt = Date.now();
    return warp;
  }

  function wsPageContext(req, targetMeta) {
    const sessionCfg = sessionConfig();
    if (!sessionCfg.enabled) return { origin: '', cookie: '' };
    const reqUrl = new URL(req.url || '/', 'http://gateway.local');
    const token = reqUrl.searchParams.get('__ps') || '';
    const pageHost = String(reqUrl.searchParams.get('__ph') || '').toLowerCase().replace(/\.$/, '');
    const session = sessionFromCookieHeader(req.headers.cookie || '', sessionCfg);
    if (!token || !pageHost || !verifySiteToken(sessionCfg, session.jar, pageHost, token)) return { origin: '', cookie: '' };
    let cookie = '';
    if (targetMeta.host === pageHost && targetMeta.port === (targetMeta.isSecure ? 443 : 80)) {
      cookie = cookieHeaderFor(session.jar, targetMeta.targetUrl.href);
    }
    return { origin: `${targetMeta.isSecure ? 'https' : 'http'}://${pageHost}`, cookie };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://gateway.local');
      const pathname = url.pathname;
      if (req.method === 'OPTIONS') {
        if (pathname.startsWith('/api/web')) {
          await handleProxyRoute(req, res, config, state, pathname);
          return;
        }
        const cors = gatewayCors(req, config);
        if (!cors.allowed) {
          sendJson(res, 403, { ok: false, error: 'Origin is not allowed to call this WARP gateway.', code: 'ORIGIN_NOT_ALLOWED' });
          return;
        }
        res.writeHead(204, cors.headers);
        res.end();
        return;
      }
      if (pathname === '/api/warp/health' || pathname === '/api/warp/status') {
        const cors = gatewayCors(req, config);
        if (!cors.allowed) {
          sendJson(res, 403, { ok: false, error: 'Origin is not allowed to call this WARP gateway.', code: 'ORIGIN_NOT_ALLOWED' });
          return;
        }
        if (config.token && !safeTokenEqual(config.token, req.headers['x-warp-gateway-token'])) {
          sendUnauthorized(req, res, config);
          return;
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' }, { ...cors.headers, Allow: 'GET, HEAD, OPTIONS' });
          return;
        }
        const force = pathname === '/api/warp/status'
          ? url.searchParams.get('refresh') !== '0'
          : url.searchParams.get('refresh') === '1';
        const warp = await getHealth(force);
        const payload = healthPayload(config, state, warp);
        if (req.method === 'HEAD') {
          const body = Buffer.from(JSON.stringify(payload));
          res.writeHead(200, { ...cors.headers, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
          res.end();
          return;
        }
        sendJson(res, 200, payload, cors.headers);
        return;
      }
      if (pathname === '/api/warp/session') {
        const cors = gatewayCors(req, config);
        if (!cors.allowed) {
          sendJson(res, 403, { ok: false, error: 'Origin is not allowed to call this WARP gateway.', code: 'ORIGIN_NOT_ALLOWED' });
          return;
        }
        if (config.token && !safeTokenEqual(config.token, req.headers['x-warp-gateway-token'])) {
          sendUnauthorized(req, res, config);
          return;
        }
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' }, { ...cors.headers, Allow: 'POST, OPTIONS' });
          return;
        }
        if (!config.token) {
          sendJson(res, 200, { ok: true, tokenRequired: false, proxyPath: '/api/web', expiresAt: null }, cors.headers);
          return;
        }
        const session = createSessionToken(config.token, config.sessionTtlMs);
        sendJson(res, 200, {
          ok: true,
          tokenRequired: true,
          proxyPath: `/api/web/s/${session.token}`,
          expiresAt: session.expiresAt
        }, cors.headers);
        return;
      }
      if (pathname === '/api/warp/connect' || pathname === '/api/warp/disconnect') {
        const cors = gatewayCors(req, config);
        if (!cors.allowed) {
          sendJson(res, 403, { ok: false, error: 'Origin is not allowed to call this WARP gateway.', code: 'ORIGIN_NOT_ALLOWED' });
          return;
        }
        if (config.token && !safeTokenEqual(config.token, req.headers['x-warp-gateway-token'])) {
          sendUnauthorized(req, res, config);
          return;
        }
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' }, { ...cors.headers, Allow: 'POST, OPTIONS' });
          return;
        }
        if (String(req.headers['x-warp-control'] || '') !== '1' || !/application\/json/i.test(String(req.headers['content-type'] || ''))) {
          req.resume();
          sendJson(res, 403, { ok: false, error: 'WARP control requests require the X-Warp-Control: 1 header and Content-Type: application/json.', code: 'WARP_CONTROL_FORBIDDEN' }, cors.headers);
          return;
        }
        req.resume();
        const action = pathname.endsWith('disconnect') ? 'disconnect' : 'connect';
        const result = await changeWarpConnection(config, agents, state, action);
        if (!result.ok) {
          const status = Number(result.status) || 502;
          sendJson(res, status, {
            ok: false,
            error: result.error,
            code: result.code,
            ...(result.exitCode != null ? { exitCode: result.exitCode } : {}),
            ...(result.busy ? { busy: true } : {}),
            ...(result.warp ? { warp: result.warp } : {}),
            ...(result.normalConnectivity ? { normalConnectivity: result.normalConnectivity } : {}),
            ...(state.control && state.control.last ? { lastOperation: state.control.last } : {})
          }, cors.headers);
          return;
        }
        const warp = result.warp || state.health || await getHealth(true);
        const payload = healthPayload(config, state, warp);
        payload.controlResult = {
          action,
          commandOk: Boolean(result.commandOk),
          exitCode: result.exitCode,
          connected: Boolean(warp && warp.connected),
          alreadyConnected: Boolean(result.alreadyConnected),
          normalConnectivity: result.normalConnectivity || null
        };
        sendJson(res, 200, payload, cors.headers);
        return;
      }
      if (pathname === '/api/rtc/ice') {
        const cors = gatewayCors(req, config);
        if (!cors.allowed) {
          sendJson(res, 403, { ok: false, error: 'Origin is not allowed to call this WARP gateway.', code: 'ORIGIN_NOT_ALLOWED' });
          return;
        }
        if (config.token && !safeTokenEqual(config.token, req.headers['x-warp-gateway-token'])) {
          sendUnauthorized(req, res, config);
          return;
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' }, { ...cors.headers, Allow: 'GET, HEAD, OPTIONS' });
          return;
        }
        const payload = buildIcePayload();
        if (req.method === 'HEAD') {
          const body = Buffer.from(JSON.stringify(payload));
          res.writeHead(200, { ...cors.headers, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
          res.end();
          return;
        }
        sendJson(res, 200, payload, cors.headers);
        return;
      }
      if (pathname === '/api/warp/logout') {
        const cors = gatewayCors(req, config);
        if (!cors.allowed) {
          sendJson(res, 403, { ok: false, error: 'Origin is not allowed to call this WARP gateway.', code: 'ORIGIN_NOT_ALLOWED' });
          return;
        }
        if (config.token && !safeTokenEqual(config.token, req.headers['x-warp-gateway-token'])) {
          sendUnauthorized(req, res, config);
          return;
        }
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' }, { ...cors.headers, Allow: 'POST, OPTIONS' });
          return;
        }
        const logoutHeaders = new Headers();
        if (req.headers.cookie) logoutHeaders.set('cookie', Array.isArray(req.headers.cookie) ? req.headers.cookie.join('; ') : String(req.headers.cookie));
        logoutHeaders.set('accept', 'application/json');
        const logoutRequest = new Request('http://gateway.local/api/web?__proxy_logout=1', { method: 'POST', headers: logoutHeaders });
        const logoutResponse = await handleWebProxy(logoutRequest, { ip: req.socket.remoteAddress || 'gateway', gateway: true, warpGateway: true, siteOrigins: config.siteOrigins });
        const body = await logoutResponse.text();
        const setCookies = typeof logoutResponse.headers.getSetCookie === 'function' ? logoutResponse.headers.getSetCookie() : [];
        const extra = { ...cors.headers, 'Content-Type': 'application/json; charset=utf-8' };
        if (setCookies.length) extra['Set-Cookie'] = setCookies;
        res.writeHead(logoutResponse.status, extra);
        res.end(body);
        return;
      }
      if (pathname === '/api/web' || pathname.startsWith('/api/web/s/')) {
        await handleProxyRoute(req, res, config, state, pathname);
        return;
      }
      if (pathname === '/' || pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          service: 'Code Maths WARP Gateway',
          version: GATEWAY_VERSION,
          endpoints: { health: '/api/warp/health', status: '/api/warp/status', session: '/api/warp/session', connect: '/api/warp/connect', disconnect: '/api/warp/disconnect', ice: '/api/rtc/ice', websocket: config.token ? '/api/web/s/<session>/ws' : '/api/web/ws', proxy: config.token ? '/api/web/s/<session>' : '/api/web' }
        });
        return;
      }
      sendJson(res, 404, { ok: false, error: 'Not found.', code: 'NOT_FOUND' });
    } catch (error) {
      console.error('WARP gateway request error:', error && error.message ? error.message : error);
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: 'WARP gateway error.', code: 'GATEWAY_ERROR' });
      } else {
        try { res.destroy(); } catch {}
      }
    }
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://gateway.local');
      const pathname = reqUrl.pathname;
      if (config.token) {
        const match = /^\/api\/web\/s\/([^/]+)\/ws$/.exec(pathname);
        if (!match || !verifySessionToken(config.token, decodeURIComponent(match[1]))) {
          rejectUpgrade(socket, 401, 'WARP_GATEWAY_UNAUTHORIZED', 'The WARP gateway WebSocket session is missing or expired.');
          return;
        }
      } else if (pathname !== '/api/web/ws') {
        rejectUpgrade(socket, 404, 'NOT_FOUND', 'WebSocket relay endpoint is /api/web/ws?url=wss://...');
        return;
      }
      wsConnections += 1;
      socket.once('close', () => { wsConnections = Math.max(0, wsConnections - 1); });
      handleWebSocketUpgrade(req, socket, head, {
        validateTarget,
        openTunnel: (address, port) => openWarpTunnel(config.warpProxy, address, port, config.tunnelTimeoutMs),
        limitConnections: () => wsConnections <= config.wsMaxConnections,
        originForRequest: (r, targetMeta) => wsPageContext(r, targetMeta).origin,
        cookieForRequest: (r, targetMeta) => wsPageContext(r, targetMeta).cookie
      });
    } catch {
      rejectUpgrade(socket, 400, 'WS_UPGRADE_FAILED', 'The WebSocket upgrade request was invalid.');
    }
  });

  server.on('close', () => {
    try { agents.destroy(); } catch {}
    __setAgentProviderForGateway(null);
  });

  return { server, config, agents, getHealth, state };
}

const isMain = (() => {
  try { return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();

if (isMain) {
  try {
    const gateway = createWarpGatewayServer();
    const { server, config } = gateway;
    let siteGateway = null;
    const siteConfig = siteOriginConfigFromEnv();
    if (siteConfig.enabled) {
      gateway.config.siteOrigins = siteOriginSummary(siteConfig);
      siteGateway = createSiteOriginServer({ config: siteConfig });
      siteGateway.server.on('error', (error) => console.error('Site-origin gateway error:', error.message));
      siteGateway.server.listen(siteConfig.port, siteConfig.bind, () => {
        console.log(`Site-origin gateway:      ${siteConfig.bind}:${siteConfig.port} (${siteConfig.note})`);
      });
    }
    server.on('error', (error) => {
      if (error.code === 'EADDRINUSE') console.error(`WARP gateway port ${config.port} is already in use. Stop the other process or set WARP_GATEWAY_PORT.`);
      else console.error('WARP gateway error:', error.message);
      process.exitCode = 1;
    });
    server.listen(config.port, config.host, () => {
      console.log(`Code Maths WARP gateway: http://${config.host}:${config.port}`);
      console.log(`WARP health:              http://${config.host}:${config.port}/api/warp/health`);
      console.log(`WARP local proxy:         ${config.warpProxy.label}`);
      console.log(`WARP verification target: ${config.traceUrl.origin}${config.traceUrl.pathname}`);
      console.log(`WebSocket relay:          ${config.token ? '/api/web/s/<session>/ws' : '/api/web/ws'} (ws:// and wss://)`);
      console.log(`WebRTC ICE endpoint:      /api/rtc/ice (TURN relay ${gatewayIceSummary().turnConfigured ? 'configured' : 'not configured'})`);
      console.log(`WARP control:             ${config.warpControl ? 'enabled (warp-cli connect/disconnect)' : 'disabled (set WARP_CONTROL_ENABLED=true to enable)'}`);
      console.log(config.token ? 'Gateway access token: required (X-Warp-Gateway-Token)' : 'Warning: WARP_GATEWAY_TOKEN is not set. Do not expose this gateway publicly without a token and TLS reverse proxy.');
    });
    const shutdown = () => {
      try { if (siteGateway) siteGateway.server.close(); } catch {}
      try { server.close(() => process.exit(0)); } catch { process.exit(0); }
      setTimeout(() => process.exit(0), 1500).unref();
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    console.error('WARP gateway failed to start:', error && error.message ? error.message : error);
    process.exitCode = 1;
  }
}
