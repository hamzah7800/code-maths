import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createHash, createHmac } from 'node:crypto';
import { __setDnsLookupForTests, __resetProxyInternalState } from '../netlify/functions/web.mjs';
import {
  buildGatewayConfig,
  createWarpGatewayServer,
  verifySessionToken,
  buildIcePayload
} from '../warp-gateway.mjs';
import { createEmptyJar, applySetCookie, sealJar, sessionConfig, sessionCookieHeader, createSiteToken, SESSION_COOKIE } from '../proxy-lib/sessions.mjs';

function wsAccept(key) {
  return createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}
function serverFrame(text) {
  const payload = Buffer.from(String(text));
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
}
function readWsFrames(buffer, onText) {
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let cursor = offset + 2;
    if (length === 126) { if (buffer.length < cursor + 2) break; length = buffer.readUInt16BE(cursor); cursor += 2; }
    else if (length === 127) break;
    const maskEnd = cursor + (masked ? 4 : 0);
    if (buffer.length < maskEnd + length) break;
    const mask = masked ? buffer.slice(cursor, cursor + 4) : null;
    const payload = Buffer.from(buffer.slice(maskEnd, maskEnd + length));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    if (first === 0x81) onText(payload.toString('utf8'));
    else if (first === 0x88) onText(null);
    offset = maskEnd + length;
  }
  return offset;
}
function connectNodeWs(url, options = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, options.protocols);
    let settled = false;
    const done = (result) => { if (settled) return; settled = true; clearTimeout(timer); try { ws.close(); } catch {} resolve(result); };
    const timer = setTimeout(() => done({ ok: false, why: 'timeout' }), 6000);
    ws.onopen = () => ws.send(options.message || 'hello');
    ws.onmessage = (event) => done({ ok: true, message: event.data });
    ws.onerror = () => done({ ok: false, why: 'error' });
    ws.onclose = (event) => done({ ok: false, why: 'close', code: event.code });
  });
}

// Offline tests for the optional WARP gateway. A local HTTP/SOCKS5 mock stands in for the
// Cloudflare WARP local proxy and a local origin stands in for the internet. No real network,
// DNS, Cloudflare WARP client or credentials are used.
const TOKEN = 'test-gateway-secret-token-12345';
const ORIGIN = 'https://koma-reader-hz.netlify.app';

const DNS = {
  'example.test': [{ address: '93.184.216.34', family: 4 }],
  'rebind.test': [{ address: '127.0.0.1', family: 4 }],
  'mixed.test': [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }]
};
__setDnsLookupForTests(async (host) => {
  const records = DNS[host];
  if (!records) throw Object.assign(new Error('ENOTFOUND ' + host), { code: 'ENOTFOUND' });
  return records;
});

function rawRequest(url, options = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const headers = { ...(options.headers || {}) };
    let body = options.body;
    if (body != null && !Buffer.isBuffer(body) && typeof body !== 'string') body = JSON.stringify(body);
    if (body != null && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const req = http.request({
      hostname: u.hostname,
      port: u.port || 80,
      path: u.pathname + u.search,
      method: options.method || 'GET',
      headers
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body != null) req.end(body); else req.end();
  });
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

async function closeServer(server) {
  await new Promise((resolve) => { try { server.close(() => resolve()); } catch { resolve(); } });
}
function trackSockets(server) {
  const sockets = new Set();
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  return { destroyAll() { for (const socket of sockets) { try { socket.destroy(); } catch {} } } };
}

async function unusedPort() {
  const probe = net.createServer();
  const port = await listen(probe);
  await closeServer(probe);
  return port;
}

function startOrigin() {
  const state = { warpState: 'on', traceIp: '203.0.113.9', requests: [], upgrades: [] };
  const server = http.createServer((req, res) => {
    state.requests.push({ url: req.url, host: req.headers.host || '', headers: req.headers });
    if (req.url.startsWith('/cdn-cgi/trace')) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`fl=test\nwarp=${state.warpState}\ncolo=SJC\n${state.traceIp ? 'ip=' + state.traceIp + '\n' : ''}`);
      return;
    }
    if (req.url === '/redirect-local') {
      res.writeHead(302, { Location: 'http://127.0.0.1/secret' });
      res.end();
      return;
    }
    if (req.url === '/redirect-private-domain') {
      res.writeHead(302, { Location: 'http://rebind.test/secret' });
      res.end();
      return;
    }
    if (req.url === '/page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>WARP Mock</title></head><body><a href="/page2">Next</a><p>WARP tunnel page</p></body></html>');
      return;
    }
    if (req.url === '/echo') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ host: req.headers.host || '', url: req.url, headers: req.headers }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
  });
  server.on('upgrade', (req, socket, head) => {
    state.upgrades.push({ url: req.url, headers: req.headers });
    if (req.url && req.url.startsWith('/ws-reject')) {
      socket.write('HTTP/1.1 403 Forbidden\r\nContent-Length: 9\r\nConnection: close\r\n\r\nforbidden');
      socket.end();
      return;
    }
    const accept = wsAccept(req.headers['sec-websocket-key'] || '');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    let pending = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    const processFrames = () => {
      pending = pending.slice(readWsFrames(pending, (text) => {
        if (text === null) { try { socket.end(); } catch {} return; }
        socket.write(serverFrame('tunnel-echo:' + text));
      }));
    };
    if (pending.length) processFrames();
    socket.on('data', (chunk) => { pending = Buffer.concat([pending, chunk]); processFrames(); });
    socket.on('error', () => {});
  });
  const tracker = trackSockets(server);
  return { server, state, destroySockets: tracker.destroyAll };
}

function startHttpWarpProxy(originPort) {
  const stats = { connects: [], reject: false };
  const server = net.createServer((client) => {
    let buffer = Buffer.alloc(0);
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      client.removeListener('data', onData);
      const header = buffer.slice(0, end).toString('latin1');
      const rest = buffer.slice(end + 4);
      const match = /^CONNECT\s+(\S+)\s+HTTP\/\d/.exec(header.split('\r\n')[0] || '');
      if (!match) {
        client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
      stats.connects.push(match[1]);
      if (stats.reject) {
        client.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        return;
      }
      const upstream = net.connect({ host: '127.0.0.1', port: originPort }, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (rest.length) upstream.write(rest);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      upstream.on('error', () => client.destroy());
      client.on('close', () => { try { upstream.destroy(); } catch {} });
      upstream.on('close', () => { try { client.destroy(); } catch {} });
    };
    client.on('data', onData);
    client.on('error', () => {});
  });
  const tracker = trackSockets(server);
  return listen(server).then((port) => ({ server, port, stats, destroySockets: tracker.destroyAll }));
}

function startSocks5Proxy(originPort) {
  const stats = { connects: [], reject: false };
  const server = net.createServer((client) => {
    let buffer = Buffer.alloc(0);
    let stage = 'greeting';
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 'greeting') {
        if (buffer.length < 2) return;
        const methods = buffer[1];
        if (buffer.length < 2 + methods) return;
        buffer = buffer.slice(2 + methods);
        client.write(Buffer.from([0x05, 0x00]));
        stage = 'request';
      }
      if (stage === 'request') {
        if (buffer.length < 10) return;
        if (buffer[0] !== 0x05 || buffer[1] !== 0x01 || buffer[3] !== 0x01) {
          client.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          return;
        }
        const address = [buffer[4], buffer[5], buffer[6], buffer[7]].join('.');
        const port = buffer.readUInt16BE(8);
        const rest = buffer.slice(10);
        stats.connects.push(`${address}:${port}`);
        client.removeListener('data', onData);
        if (stats.reject) {
          client.end(Buffer.from([0x05, 0x02, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          return;
        }
        const upstream = net.connect({ host: '127.0.0.1', port: originPort }, () => {
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          if (rest.length) upstream.write(rest);
          client.pipe(upstream);
          upstream.pipe(client);
        });
        upstream.on('error', () => client.destroy());
        client.on('close', () => { try { upstream.destroy(); } catch {} });
        upstream.on('close', () => { try { client.destroy(); } catch {} });
      }
    };
    client.on('data', onData);
    client.on('error', () => {});
  });
  const tracker = trackSockets(server);
  return listen(server).then((port) => ({ server, port, stats, destroySockets: tracker.destroyAll }));
}

async function startGateway(options) {
  const gateway = createWarpGatewayServer({ port: 0, host: '127.0.0.1', healthCacheMs: 0, allowedOrigins: [ORIGIN], ...options });
  const tracker = trackSockets(gateway.server);
  await new Promise((resolve, reject) => {
    gateway.server.once('error', reject);
    gateway.server.listen(0, '127.0.0.1', resolve);
  });
  const port = gateway.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  return {
    gateway,
    base,
    async close() {
      tracker.destroyAll();
      await new Promise((resolve) => { try { gateway.server.close(() => resolve()); } catch { resolve(); } });
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
}

function assertNoToken(text, label) {
  assert.equal(String(text).includes(TOKEN), false, `${label} must not contain the gateway token`);
}

// ---------- Configuration validation ----------
{
  assert.throws(() => buildGatewayConfig({ env: {}, warpProxyUrl: 'http://192.168.1.50:40000' }), /loopback/i, 'remote WARP proxy is rejected by default');
  assert.throws(() => buildGatewayConfig({ env: {}, warpProxyUrl: 'http://user:pass@127.0.0.1:40000' }), /credentials/i, 'WARP proxy credentials are rejected');
  assert.throws(() => buildGatewayConfig({ env: {}, warpProxyUrl: 'socks4://127.0.0.1:40000' }), /http:\/\/ or socks5:\/\//i, 'unsupported WARP proxy scheme is rejected');
  assert.throws(() => buildGatewayConfig({ env: {}, traceUrl: 'http://127.0.0.1/cdn-cgi/trace' }), /https:\/\//i, 'HTTP trace target requires explicit test flag');
  const config = buildGatewayConfig({
    env: {},
    warpProxyUrl: 'socks5://127.0.0.1:40000',
    traceUrl: 'http://127.0.0.1:1234/cdn-cgi/trace',
    allowHttpTrace: true,
    token: TOKEN,
    allowedOrigins: [ORIGIN]
  });
  assert.equal(config.warpProxy.protocol, 'socks5:');
  assert.equal(config.warpProxy.port, 40000);
  assert.equal(config.traceUrl.hostname, '127.0.0.1');
  assert.equal(config.token, TOKEN);
}

const origin = startOrigin();
const originPort = await listen(origin.server);
const httpProxy = await startHttpWarpProxy(originPort);
const traceUrl = `http://127.0.0.1:${originPort}/cdn-cgi/trace`;
const dnsLookup = async (host) => {
  if (host === '127.0.0.1') return [{ address: '127.0.0.1', family: 4 }];
  const records = DNS[host];
  if (!records) throw Object.assign(new Error('ENOTFOUND ' + host), { code: 'ENOTFOUND' });
  return records;
};

let gateway = await startGateway({
  warpProxyUrl: `http://127.0.0.1:${httpProxy.port}`,
  traceUrl,
  allowHttpTrace: true,
  token: TOKEN,
  dnsLookup
});
const authHeaders = { Origin: ORIGIN, 'X-Warp-Gateway-Token': TOKEN, Accept: 'application/json' };
const controlHeaders = { ...authHeaders, 'Content-Type': 'application/json', 'X-Warp-Control': '1' };

// ---------- Health authentication and CORS ----------
{
  const noToken = await rawRequest(gateway.base + '/api/warp/health?refresh=1', { headers: { Origin: ORIGIN, Accept: 'application/json' } });
  assert.equal(noToken.status, 401);
  assert.equal(noToken.json.code, 'WARP_GATEWAY_UNAUTHORIZED');
  assertNoToken(noToken.text, 'unauthorized health response');

  const wrongToken = await rawRequest(gateway.base + '/api/warp/health?refresh=1', { headers: { ...authHeaders, 'X-Warp-Gateway-Token': 'wrong-token' } });
  assert.equal(wrongToken.status, 401);
  assertNoToken(wrongToken.text, 'wrong-token health response');

  const badOrigin = await rawRequest(gateway.base + '/api/warp/health?refresh=1', { headers: { ...authHeaders, Origin: 'https://evil.example' } });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.json.code, 'ORIGIN_NOT_ALLOWED');

  const preflight = await rawRequest(gateway.base + '/api/warp/health', { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'X-Warp-Gateway-Token' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], ORIGIN);
  assert.match(preflight.headers['access-control-allow-headers'], /X-Warp-Gateway-Token/i);
  assert.equal(preflight.headers['access-control-allow-credentials'], undefined, 'gateway does not enable credentialed CORS');
}

// ---------- Health: confirmed WARP connection ----------
let sessionPath = '';
{
  const health = await rawRequest(gateway.base + '/api/warp/health?refresh=1', { headers: authHeaders });
  assert.equal(health.status, 200);
  assert.equal(health.headers['access-control-allow-origin'], ORIGIN);
  assert.equal(health.headers['cache-control'], 'no-store');
  assertNoToken(health.text, 'health response');
  assert.equal(health.json.gateway.ok, true);
  assert.equal(health.json.gateway.authRequired, true);
  assert.equal(health.json.warp.available, true, 'mock WARP proxy is reachable');
  assert.equal(health.json.warp.connected, true, 'WARP is connected when trace reports warp=on');
  assert.equal(health.json.warp.confirmed, true);
  assert.equal(health.json.warp.warpState, 'on');
  assert.equal(health.json.warp.colo, 'SJC');
  assert.equal(health.json.warp.egressIp, '203.0.113.9');
  assert.equal(health.json.warp.checks.proxy.ok, true);
  assert.equal(health.json.warp.checks.trace.ok, true);
  assert.equal(health.json.warp.checks.routing.ok, true, 'external IP/routing check confirms the public egress IP');
  assert.equal(health.json.warp.checks.routing.egressIp, '203.0.113.9');
  assert.equal(typeof health.json.warp.checks.proxy.latencyMs, 'number');
  assert.equal(typeof health.json.warp.checks.trace.latencyMs, 'number');
  assert.equal(health.json.proxyPath, null, 'token-protected gateway does not advertise an unsigned page path');
  assert.equal(health.json.auth.required, true);
  assert.equal(health.json.features.webSockets, true);
  assert.equal(health.json.features.webSocketTls, true);
  assert.equal(health.json.features.webRtc, true);
  assert.equal(health.json.features.webRtcIce, true);
  assert.equal(health.json.features.udp, false, 'UDP relay is honest false until TURN is configured');
  assert.equal(health.json.features.webRtcUdpRelay, false);
  assert.equal(health.json.features.udp, false);
  assert.equal(health.json.features.privateTargets, false);
  assert.equal(health.json.websocket.path, '/api/web/s/<session-token>/ws');
  assert.deepEqual(health.json.websocket.protocols, ['ws:', 'wss:']);
  assert.equal(health.json.ice.endpoint, '/api/rtc/ice');
  assert.equal(health.json.ice.turnConfigured, false);
  assert.equal(health.json.serviceWorkers.sandboxedSupported, false);
  assert.equal(health.json.serviceWorkers.siteOrigins.enabled, false);
  assert.equal(health.json.control.supported, false);
  assert.equal(health.json.control.configured, false);
  assert.equal(health.json.gateway.warpControlEnabled, false);
  assert.equal(health.json.features.warpConfirmed, true);
  assert.equal(health.json.features.dnsPinning, true);
  assert.match(health.json.note, /Netlify Functions cannot host a persistent WARP tunnel/);

  // GET /api/warp/status reports the same real runtime state and enforces auth/CORS.
  const status = await rawRequest(gateway.base + '/api/warp/status', { headers: authHeaders });
  assert.equal(status.status, 200);
  assert.equal(status.headers['access-control-allow-origin'], ORIGIN);
  assertNoToken(status.text, 'status response');
  assert.equal(status.json.warp.connected, true);
  assert.equal(status.json.warp.checks.routing.ok, true);
  assert.equal(status.json.control.supported, false);
  const statusNoToken = await rawRequest(gateway.base + '/api/warp/status', { headers: { Origin: ORIGIN, Accept: 'application/json' } });
  assert.equal(statusNoToken.status, 401);
  const statusBadOrigin = await rawRequest(gateway.base + '/api/warp/status', { headers: { ...authHeaders, Origin: 'https://evil.example' } });
  assert.equal(statusBadOrigin.status, 403);
  const statusPost = await rawRequest(gateway.base + '/api/warp/status', { method: 'POST', headers: authHeaders });
  assert.equal(statusPost.status, 405);

  // A trace with a missing or non-public egress IP is never reported as routed through WARP.
  origin.state.traceIp = '';
  const noIp = await rawRequest(gateway.base + '/api/warp/status', { headers: authHeaders });
  assert.equal(noIp.json.warp.connected, false, 'warp=on without a public egress IP is not confirmed');
  assert.equal(noIp.json.warp.confirmed, false);
  assert.equal(noIp.json.warp.checks.routing.ok, false);
  assert.match(noIp.json.warp.error, /egress IP/i);
  origin.state.traceIp = '127.0.0.1';
  const privateIp = await rawRequest(gateway.base + '/api/warp/health?refresh=1', { headers: authHeaders });
  assert.equal(privateIp.json.warp.connected, false, 'a private egress IP is not accepted as WARP routing');
  assert.equal(privateIp.json.warp.checks.routing.ok, false);
  origin.state.traceIp = '203.0.113.9';
}

// ---------- Session endpoint and token isolation ----------
{
  const getSession = await rawRequest(gateway.base + '/api/warp/session', { headers: authHeaders });
  assert.equal(getSession.status, 405);

  const unsignedSession = await rawRequest(gateway.base + '/api/warp/session', { method: 'POST', headers: { Origin: ORIGIN, Accept: 'application/json' } });
  assert.equal(unsignedSession.status, 401);
  assert.equal(unsignedSession.json.code, 'WARP_GATEWAY_UNAUTHORIZED');

  const session = await rawRequest(gateway.base + '/api/warp/session', { method: 'POST', headers: authHeaders });
  assert.equal(session.status, 200);
  assert.equal(session.json.ok, true);
  assert.equal(session.json.tokenRequired, true);
  assert.equal(typeof session.json.expiresAt, 'number');
  assert.match(session.json.proxyPath, /^\/api\/web\/s\/[A-Za-z0-9._-]+$/);
  assertNoToken(session.text, 'session response');
  assert.equal(session.json.proxyPath.includes(TOKEN), false, 'session path does not embed the gateway token');
  const sessionToken = session.json.proxyPath.slice('/api/web/s/'.length);
  assert.equal(verifySessionToken(TOKEN, sessionToken), true, 'session token is a valid HMAC session');
  assert.equal(verifySessionToken('different-secret-1234567890', sessionToken), false, 'session token is bound to the gateway secret');
  sessionPath = session.json.proxyPath;
}

// ---------- Proxy requests through the pinned WARP tunnel ----------
{
  const withoutSession = await rawRequest(gateway.base + '/api/web?url=' + encodeURIComponent('http://example.test/page'), { headers: { Origin: ORIGIN, Accept: 'application/json', 'X-Warp-Gateway-Token': TOKEN } });
  assert.equal(withoutSession.status, 401);
  assert.equal(withoutSession.json.code, 'WARP_GATEWAY_UNAUTHORIZED');

  const invalidSession = await rawRequest(gateway.base + '/api/web/s/not.a.valid-session?url=' + encodeURIComponent('http://example.test/page'), { headers: { Origin: ORIGIN } });
  assert.equal(invalidSession.status, 401);

  origin.state.requests.length = 0;
  httpProxy.stats.connects.length = 0;
  const page = await rawRequest(gateway.base + sessionPath + '?url=' + encodeURIComponent('http://example.test/page'), { headers: { Origin: ORIGIN } });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'] || '', /text\/html/);
  assert.match(page.text, /WARP tunnel page/);
  assertNoToken(page.text, 'proxied page');
  assert.deepEqual(httpProxy.stats.connects, ['93.184.216.34:80'], 'CONNECT uses the validated pinned IP address, not a hostname');
  const pageOriginReq = origin.state.requests.find((r) => r.url === '/page');
  assert.ok(pageOriginReq, 'origin received the page request through the mock WARP proxy');
  assert.equal(pageOriginReq.host, 'example.test', 'Host header keeps the original hostname');
  assert.equal(pageOriginReq.headers['x-warp-gateway-token'], undefined, 'gateway token is stripped before upstream');

  origin.state.requests.length = 0;
  const echo = await rawRequest(gateway.base + sessionPath + '?url=' + encodeURIComponent('http://example.test/echo'), { headers: { Origin: ORIGIN, 'X-Warp-Gateway-Token': TOKEN } });
  assert.equal(echo.status, 200);
  assert.equal(echo.json.host, 'example.test');
  assert.equal(echo.json.headers['x-warp-gateway-token'], undefined);
  assertNoToken(echo.text, 'echo response');
  assert.ok(httpProxy.stats.connects.length >= 1 && httpProxy.stats.connects.every((c) => c === '93.184.216.34:80'), 'HTTP keep-alive reuses or re-tunnels only to the pinned address');
}

// ---------- SSRF, private targets, DNS rebinding and redirects never open a tunnel ----------
{
  const blockedTargets = [
    ['http://127.0.0.1/secret', 'PRIVATE_IP'],
    ['http://localhost/secret', 'LOCAL_HOST'],
    ['http://10.0.0.5/secret', 'PRIVATE_IP'],
    ['http://169.254.169.254/latest/meta-data/', 'PRIVATE_IP'],
    ['http://[::1]/secret', 'PRIVATE_IP'],
    ['http://user:pass@example.test/page', 'CREDENTIALS_IN_URL'],
    ['http://example.test:8080/page', 'BAD_PORT'],
    ['http://rebind.test/secret', 'PRIVATE_IP'],
    ['http://mixed.test/secret', 'PRIVATE_IP']
  ];
  const before = httpProxy.stats.connects.length;
  for (const [target, expectedCode] of blockedTargets) {
    const res = await rawRequest(gateway.base + sessionPath + '?url=' + encodeURIComponent(target), { headers: { Origin: ORIGIN } });
    assert.equal(res.headers['x-proxy-error-code'], expectedCode, `${target} -> ${expectedCode}`);
    assertNoToken(res.text, `blocked ${target} response`);
  }
  for (const path of ['/redirect-local', '/redirect-private-domain']) {
    const res = await rawRequest(gateway.base + sessionPath + '?url=' + encodeURIComponent('http://example.test' + path), { headers: { Origin: ORIGIN } });
    assert.equal(res.headers['x-proxy-error-code'], 'PRIVATE_IP', `${path} redirect is blocked`);
    assertNoToken(res.text, `redirect ${path} response`);
  }
  // The two public /redirect-* requests must be sent through WARP to discover their
  // 302 response. That public first-hop tunnel is legitimate. The security invariant is
  // that no tunnel is opened to the blocked redirect destination (127.0.0.1 / rebind.test).
  // Count and inspect the actual CONNECT authorities instead of asserting that no public
  // first-hop tunnel was needed; keep-alive may reuse one connection for both requests.
  const newTunnelTargets = httpProxy.stats.connects.slice(before);
  assert.ok(
    newTunnelTargets.every((target) => target === '93.184.216.34:80'),
    'blocked targets and redirect destinations never open a tunnel; only the validated public first-hop IP is permitted'
  );
  assert.ok(newTunnelTargets.length <= 2, 'public redirect first hops use no more than one tunnel per redirect');
}

// ---------- WARP trace not on/plus, and tunnel failure, never show connected ----------
{
  origin.state.warpState = 'off';
  const off = await rawRequest(gateway.base + '/api/warp/health?refresh=1', { headers: authHeaders });
  assert.equal(off.status, 200);
  assert.equal(off.json.gateway.ok, true);
  assert.equal(off.json.warp.available, true);
  assert.equal(off.json.warp.connected, false, 'warp=off is not connected');
  assert.equal(off.json.warp.confirmed, false);
  assert.equal(off.json.warp.warpState, 'off');
  assert.match(off.json.warp.error, /warp=off/);
  assert.equal(off.json.features.warpConfirmed, false);

  origin.state.warpState = 'plus';
  const plus = await rawRequest(gateway.base + '/api/warp/health?refresh=1', { headers: authHeaders });
  assert.equal(plus.json.warp.connected, true);
  assert.equal(plus.json.warp.confirmed, true);
  assert.equal(plus.json.warp.warpState, 'plus');
  origin.state.warpState = 'on';

  httpProxy.stats.reject = true;
  const failedHealth = await rawRequest(gateway.base + '/api/warp/health?refresh=1', { headers: authHeaders });
  assert.equal(failedHealth.status, 200);
  assert.equal(failedHealth.json.gateway.ok, true);
  assert.equal(failedHealth.json.warp.available, true, 'TCP probe still succeeds when the proxy rejects tunnels');
  assert.equal(failedHealth.json.warp.connected, false);
  assert.equal(failedHealth.json.warp.confirmed, false);
  assert.match(failedHealth.json.warp.error, /refused the tunnel|503/i);

  // Drop pooled tunnels so the next page request must open a new CONNECT and hits the rejection.
  gateway.gateway.agents.destroy();
  const failedPage = await rawRequest(gateway.base + sessionPath + '?url=' + encodeURIComponent('http://example.test/page'), { headers: { Origin: ORIGIN } });
  assert.equal(failedPage.status, 502);
  assert.equal(failedPage.headers['x-proxy-error-code'], 'WARP_UNAVAILABLE');
  assert.match(failedPage.text, /WARP gateway unavailable/i);
  assertNoToken(failedPage.text, 'WARP tunnel failure response');
  httpProxy.stats.reject = false;
}

// ---------- WebSocket relay through the pinned WARP tunnel ----------
{
  const session = await rawRequest(gateway.base + '/api/warp/session', { method: 'POST', headers: authHeaders });
  assert.equal(session.status, 200);
  const wsPath = session.json.proxyPath;
  const gatewayPort = new URL(gateway.base).port;
  const wsUrl = (target) => `ws://127.0.0.1:${gatewayPort}${wsPath}/ws?url=${encodeURIComponent(target)}`;

  origin.state.upgrades.length = 0;
  httpProxy.stats.connects.length = 0;
  const echoed = await connectNodeWs(wsUrl('ws://example.test/chat?room=1'), { message: 'through-warp' });
  assert.equal(echoed.ok, true, 'WebSocket connects through the WARP gateway');
  assert.equal(echoed.message, 'tunnel-echo:through-warp', 'browser frames round-trip through the tunnel');
  assert.equal(origin.state.upgrades.length, 1);
  assert.equal(origin.state.upgrades[0].url, '/chat?room=1');
  assert.equal(origin.state.upgrades[0].headers.host, 'example.test');
  assert.deepEqual(httpProxy.stats.connects, ['93.184.216.34:80'], 'WebSocket tunnel CONNECT uses the validated pinned IP');

  const rejectedUpstream = await connectNodeWs(wsUrl('ws://example.test/ws-reject'));
  assert.equal(rejectedUpstream.ok, false, 'an upstream non-101 response is not an open WebSocket');

  const beforeBlocked = origin.state.upgrades.length;
  const blockedWs = await connectNodeWs(wsUrl('ws://127.0.0.1/secret'));
  assert.equal(blockedWs.ok, false, 'WebSocket to a private target is blocked');
  assert.equal(origin.state.upgrades.length, beforeBlocked, 'blocked WebSocket never reaches upstream');
  const blockedBadPort = await connectNodeWs(wsUrl('ws://example.test:8080/chat'));
  assert.equal(blockedBadPort.ok, false, 'non-standard WebSocket ports are rejected');
  const missingTarget = await connectNodeWs(`ws://127.0.0.1:${gatewayPort}${wsPath}/ws`);
  assert.equal(missingTarget.ok, false);

  // Session jar cookies and the signed page origin are attached to same-host WebSockets only.
  const previousSecret = process.env.WEB_PROXY_SESSION_SECRET;
  process.env.WEB_PROXY_SESSION_SECRET = '0123456789abcdef0123456789abcdef';
  try {
    const cfg = sessionConfig();
    const jar = createEmptyJar();
    applySetCookie(jar, 'sid=ws-login-cookie; Path=/', 'https://example.test/', Date.now());
    const sealed = sealJar(jar, cfg);
    const siteToken = createSiteToken(cfg, jar, 'example.test');
    const cookiePair = `${SESSION_COOKIE}=${sealed}`;
    const rawUpgrade = (targetPath, extraHeaders = {}) => new Promise((resolve) => {
      const socket = net.connect(Number(gatewayPort), '127.0.0.1', () => {
        const headers = {
          Host: `127.0.0.1:${gatewayPort}`,
          Upgrade: 'websocket',
          Connection: 'Upgrade',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Version': '13',
          ...extraHeaders
        };
        socket.write(`GET ${targetPath} HTTP/1.1\r\n` + Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
      });
      let text = '';
      socket.on('data', (chunk) => { text += chunk.toString('latin1'); if (text.includes('\r\n\r\n')) { /* keep for headers */ } });
      socket.on('error', () => resolve({ text }));
      setTimeout(() => { try { socket.destroy(); } catch {} resolve({ text }); }, 350);
    });
    origin.state.upgrades.length = 0;
    const withCreds = `/api/web/s/${wsPath.slice('/api/web/s/'.length)}/ws?url=${encodeURIComponent('ws://example.test/auth-chat')}&__ps=${encodeURIComponent(siteToken)}&__ph=example.test`;
    const raw = await rawUpgrade(withCreds, { Cookie: cookiePair, Origin: ORIGIN });
    assert.match(raw.text, /^HTTP\/1\.1 101 /, 'authenticated WebSocket upgrades successfully');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(origin.state.upgrades.length, 1);
    assert.equal(origin.state.upgrades[0].headers.cookie, 'sid=ws-login-cookie', 'same-host session jar cookie reaches the upstream WebSocket');
    assert.equal(origin.state.upgrades[0].headers.origin, 'http://example.test', 'the signed page origin is restored for the upstream WebSocket');

    // A token for a different host must not attach the cookie.
    origin.state.upgrades.length = 0;
    const wrongHostToken = createSiteToken(cfg, jar, 'other.test');
    const wrong = await rawUpgrade(`/api/web/s/${wsPath.slice('/api/web/s/'.length)}/ws?url=${encodeURIComponent('ws://example.test/auth-chat')}&__ps=${encodeURIComponent(wrongHostToken)}&__ph=other.test`, { Cookie: cookiePair, Origin: ORIGIN });
    assert.match(wrong.text, /^HTTP\/1\.1 101 /);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(origin.state.upgrades.length, 1);
    assert.equal(origin.state.upgrades[0].headers.cookie, undefined, 'a page token for another host never gets the login cookie on a WebSocket');
  } finally {
    if (previousSecret === undefined) delete process.env.WEB_PROXY_SESSION_SECRET;
    else process.env.WEB_PROXY_SESSION_SECRET = previousSecret;
  }
}

// ---------- ICE/TURN endpoint and control-disabled failure ----------
{
  const noToken = await rawRequest(gateway.base + '/api/rtc/ice', { headers: { Origin: ORIGIN, Accept: 'application/json' } });
  assert.equal(noToken.status, 401);
  const badOrigin = await rawRequest(gateway.base + '/api/rtc/ice', { headers: { ...authHeaders, Origin: 'https://evil.example' } });
  assert.equal(badOrigin.status, 403);
  const postIce = await rawRequest(gateway.base + '/api/rtc/ice', { method: 'POST', headers: authHeaders });
  assert.equal(postIce.status, 405);
  const previousTurn = { urls: process.env.WEB_PROXY_TURN_URLS, secret: process.env.WEB_PROXY_TURN_SECRET, stun: process.env.WEB_PROXY_STUN_URLS };
  process.env.WEB_PROXY_STUN_URLS = 'stun:stun.example.net:3478';
  process.env.WEB_PROXY_TURN_URLS = 'turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp';
  process.env.WEB_PROXY_TURN_SECRET = 'turn-shared-secret-0123456789';
  try {
    const ice = await rawRequest(gateway.base + '/api/rtc/ice', { headers: authHeaders });
    assert.equal(ice.status, 200);
    assert.equal(ice.headers['access-control-allow-origin'], ORIGIN);
    assert.equal(ice.json.ok, true);
    assert.equal(ice.json.turnConfigured, true);
    assert.equal(ice.json.udpRelay, true);
    assert.equal(ice.json.iceServers.length, 2);
    const turn = ice.json.iceServers[1];
    assert.equal(turn.credential, createHmac('sha1', 'turn-shared-secret-0123456789').update(turn.username).digest('base64'), 'ICE endpoint issues coturn REST HMAC credentials');
    assert.match(turn.username, /^\d+:cmgw[0-9a-f]{16}$/);
    assert.equal(ice.text.includes('turn-shared-secret'), false, 'TURN shared secret is never sent to the client');
    const healthWithTurn = await rawRequest(gateway.base + '/api/warp/health?refresh=1', { headers: authHeaders });
    assert.equal(healthWithTurn.json.features.udp, true);
    assert.equal(healthWithTurn.json.features.webRtcUdpRelay, true);
    assert.equal(healthWithTurn.json.features.turnConfigured, true);
    assert.equal(healthWithTurn.json.ice.turnConfigured, true);
    delete process.env.WEB_PROXY_TURN_SECRET;
    const missingSecretIce = await rawRequest(gateway.base + '/api/rtc/ice', { headers: authHeaders });
    assert.equal(missingSecretIce.json.turnConfigured, false);
    assert.equal(missingSecretIce.json.udpRelay, false);
    assert.match(missingSecretIce.json.error, /WEB_PROXY_TURN_SECRET/);
  } finally {
    for (const [k, v] of [['WEB_PROXY_TURN_URLS', previousTurn.urls], ['WEB_PROXY_TURN_SECRET', previousTurn.secret], ['WEB_PROXY_STUN_URLS', previousTurn.stun]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }

  const controlOff = await rawRequest(gateway.base + '/api/warp/connect', { method: 'POST', headers: controlHeaders });
  assert.equal(controlOff.status, 501);
  assert.equal(controlOff.json.code, 'WARP_CONTROL_UNAVAILABLE');
  const controlNoToken = await rawRequest(gateway.base + '/api/warp/connect', { method: 'POST', headers: { Origin: ORIGIN, Accept: 'application/json', 'Content-Type': 'application/json', 'X-Warp-Control': '1' } });
  assert.equal(controlNoToken.status, 401);
  const controlGet = await rawRequest(gateway.base + '/api/warp/disconnect', { headers: authHeaders });
  assert.equal(controlGet.status, 405);
  const controlNoCsrf = await rawRequest(gateway.base + '/api/warp/connect', { method: 'POST', headers: authHeaders });
  assert.equal(controlNoCsrf.status, 403);
  assert.equal(controlNoCsrf.json.code, 'WARP_CONTROL_FORBIDDEN');
  const controlNoJson = await rawRequest(gateway.base + '/api/warp/connect', { method: 'POST', headers: { ...authHeaders, 'X-Warp-Control': '1' } });
  assert.equal(controlNoJson.status, 403);
  assert.equal(controlNoJson.json.code, 'WARP_CONTROL_FORBIDDEN');
}

await gateway.close();

// ---------- Real warp-cli connect/disconnect control (mocked runner) ----------
{
  const runnerState = { actions: [], statusCalls: 0, fail: false, noConfirm: false, missing: false, statusFail: false, hangConnect: false, connectResolve: null };
  async function controlRunner(action) {
    if (action === 'status') {
      runnerState.statusCalls += 1;
      if (runnerState.missing) throw Object.assign(new Error('spawn warp-cli ENOENT'), { code: 'ENOENT' });
      if (runnerState.statusFail) throw Object.assign(new Error('daemon unavailable'), { exitCode: 1 });
      return 'Status update: checked';
    }
    if (runnerState.missing) throw Object.assign(new Error('warp-cli not installed'), { code: 'ENOENT' });
    runnerState.actions.push(action);
    if (runnerState.hangConnect && action === 'connect') {
      return new Promise((resolve) => { runnerState.connectResolve = () => resolve('connect ok'); });
    }
    if (runnerState.fail) throw Object.assign(new Error('warp-cli: permission denied secret-marker-123'), { exitCode: 1 });
    if (!runnerState.noConfirm) origin.state.warpState = action === 'connect' ? 'on' : 'off';
    return action + ' ok';
  }
  const controlGateway = await startGateway({
    warpProxyUrl: `http://127.0.0.1:${httpProxy.port}`,
    traceUrl,
    allowHttpTrace: true,
    token: TOKEN,
    dnsLookup,
    warpControl: true,
    controlPollAttempts: 1,
    warpControlRunner: controlRunner,
    siteOrigins: { enabled: true, scheme: 'https', domain: 'proxy.example.com', port: '443', note: 'test' }
  });
  try {
    origin.state.warpState = 'off';
    const health = await rawRequest(controlGateway.base + '/api/warp/health?refresh=1', { headers: authHeaders });
    assert.equal(health.json.gateway.warpControlEnabled, true);
    assert.equal(health.json.gateway.warpControlReady, true);
    assert.equal(health.json.control.supported, true);
    assert.equal(health.json.control.connected, false);
    assert.equal(health.json.control.busy, false);
    assert.equal(health.json.serviceWorkers.siteOrigins.enabled, true);
    assert.equal(health.json.serviceWorkers.sandboxedSupported, false);

    const connect = await rawRequest(controlGateway.base + '/api/warp/connect', { method: 'POST', headers: controlHeaders });
    assert.equal(connect.status, 200);
    assert.equal(connect.json.ok, true);
    assert.equal(connect.json.controlResult.action, 'connect');
    assert.equal(connect.json.controlResult.connected, true);
    assert.equal(connect.json.warp.connected, true, 'connect is confirmed by the Cloudflare trace probe');
    assert.equal(connect.json.warp.confirmed, true);
    assert.equal(connect.json.warp.checks.routing.ok, true, 'connect verifies the external IP/routing check');
    assert.equal(connect.json.control.connected, true);
    assert.deepEqual(runnerState.actions, ['connect']);
    assert.ok(runnerState.statusCalls >= 1, 'warp-cli status verifies the client before connecting');

    // Refresh/status after connect reports the actual connected state.
    const statusConnected = await rawRequest(controlGateway.base + '/api/warp/status', { headers: authHeaders });
    assert.equal(statusConnected.json.warp.connected, true);
    assert.equal(statusConnected.json.control.connected, true);
    assert.equal(statusConnected.json.control.busy, false);
    assert.equal(statusConnected.json.control.lastOperation.action, 'connect');
    assert.equal(statusConnected.json.control.lastOperation.ok, true);
    assertNoToken(statusConnected.text, 'status after connect');

    // Idempotent connect does not run a duplicate warp-cli connect when already confirmed.
    const actionsBeforeIdempotent = runnerState.actions.length;
    const idempotent = await rawRequest(controlGateway.base + '/api/warp/connect', { method: 'POST', headers: controlHeaders });
    assert.equal(idempotent.status, 200);
    assert.equal(idempotent.json.controlResult.alreadyConnected, true);
    assert.equal(runnerState.actions.length, actionsBeforeIdempotent, 'already connected does not run warp-cli connect again');

    const disconnect = await rawRequest(controlGateway.base + '/api/warp/disconnect', { method: 'POST', headers: controlHeaders });
    assert.equal(disconnect.status, 200);
    assert.equal(disconnect.json.ok, true);
    assert.equal(disconnect.json.controlResult.connected, false);
    assert.equal(disconnect.json.controlResult.normalConnectivity.ok, true, 'disconnect confirms direct normal connectivity is restored');
    assert.equal(disconnect.json.warp.connected, false);
    assert.equal(disconnect.json.control.connected, false);
    assert.deepEqual(runnerState.actions, ['connect', 'disconnect']);

    runnerState.fail = true;
    const failed = await rawRequest(controlGateway.base + '/api/warp/connect', { method: 'POST', headers: controlHeaders });
    assert.equal(failed.status, 502);
    assert.equal(failed.json.code, 'WARP_CONNECT_FAILED');
    assert.match(failed.json.error, /warp-cli connect failed.*permission denied/i);
    assert.equal(failed.text.includes('secret-marker-123'), false, 'raw warp-cli error output is not exposed');
    runnerState.fail = false;

    origin.state.warpState = 'off';
    runnerState.noConfirm = true;
    const notConfirmed = await rawRequest(controlGateway.base + '/api/warp/connect', { method: 'POST', headers: controlHeaders });
    assert.equal(notConfirmed.status, 502);
    assert.equal(notConfirmed.json.code, 'WARP_CONNECT_NOT_CONFIRMED');
    assert.equal(notConfirmed.json.warp.connected, false, 'a successful exit code alone never reports WARP connected');
    runnerState.noConfirm = false;

    // Missing WARP client and client status failures are distinct, honest errors.
    runnerState.missing = true;
    const missing = await rawRequest(controlGateway.base + '/api/warp/connect', { method: 'POST', headers: controlHeaders });
    assert.equal(missing.status, 503);
    assert.equal(missing.json.code, 'WARP_CLIENT_MISSING');
    assert.match(missing.json.error, /not installed/i);
    runnerState.missing = false;
    runnerState.statusFail = true;
    const statusFailed = await rawRequest(controlGateway.base + '/api/warp/connect', { method: 'POST', headers: controlHeaders });
    assert.equal(statusFailed.status, 502);
    assert.equal(statusFailed.json.code, 'WARP_CLIENT_UNAVAILABLE');
    runnerState.statusFail = false;

    // Duplicate and conflicting control requests are rejected while an operation is in flight.
    origin.state.warpState = 'off';
    runnerState.hangConnect = true;
    runnerState.connectResolve = null;
    const connectsBeforeDuplicate = runnerState.actions.filter((item) => item === 'connect').length;
    const pendingConnect = rawRequest(controlGateway.base + '/api/warp/connect', { method: 'POST', headers: controlHeaders });
    const waitDeadline = Date.now() + 2000;
    while (!runnerState.connectResolve && Date.now() < waitDeadline) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(typeof runnerState.connectResolve, 'function', 'first connect reached the warp-cli runner');
    const duplicate = await rawRequest(controlGateway.base + '/api/warp/connect', { method: 'POST', headers: controlHeaders });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.json.code, 'WARP_BUSY');
    assert.equal(duplicate.json.busy, true);
    const conflicting = await rawRequest(controlGateway.base + '/api/warp/disconnect', { method: 'POST', headers: controlHeaders });
    assert.equal(conflicting.status, 409, 'a conflicting disconnect cannot interrupt an in-flight connect');
    const busyStatus = await rawRequest(controlGateway.base + '/api/warp/status', { headers: authHeaders });
    assert.equal(busyStatus.json.control.busy, true);
    assert.equal(busyStatus.json.control.inFlight.action, 'connect');
    origin.state.warpState = 'on';
    runnerState.connectResolve();
    const connectFinished = await pendingConnect;
    assert.equal(connectFinished.status, 200);
    assert.equal(connectFinished.json.warp.connected, true);
    assert.equal(connectFinished.json.control.busy, false);
    const connectCount = runnerState.actions.filter((item) => item === 'connect').length;
    assert.equal(connectCount - connectsBeforeDuplicate, 1, 'only the first of the duplicate requests ran warp-cli connect');
    runnerState.hangConnect = false;

    const badOrigin = await rawRequest(controlGateway.base + '/api/warp/connect', { method: 'POST', headers: { ...controlHeaders, Origin: 'https://evil.example' } });
    assert.equal(badOrigin.status, 403);
    const wrongToken = await rawRequest(controlGateway.base + '/api/warp/disconnect', { method: 'POST', headers: { ...controlHeaders, 'X-Warp-Gateway-Token': 'wrong-token' } });
    assert.equal(wrongToken.status, 401);
    const noToken = await rawRequest(controlGateway.base + '/api/warp/disconnect', { method: 'POST', headers: { Origin: ORIGIN, Accept: 'application/json', 'Content-Type': 'application/json', 'X-Warp-Control': '1' } });
    assert.equal(noToken.status, 401);
    const noCsrf = await rawRequest(controlGateway.base + '/api/warp/disconnect', { method: 'POST', headers: authHeaders });
    assert.equal(noCsrf.status, 403);

    // Gateway logout clears the session cookie on the gateway origin.
    const logout = await rawRequest(controlGateway.base + '/api/warp/logout', { method: 'POST', headers: { ...authHeaders, Cookie: SESSION_COOKIE + '=anything' } });
    assert.equal(logout.status, 200);
    assert.match(logout.headers['set-cookie'][0] || '', /Max-Age=0/);
    assert.equal(logout.json.cleared, true);
  } finally {
    origin.state.warpState = 'on';
    await controlGateway.close();
  }
}

// ---------- WARP control timeout ----------
{
  const timeoutGateway = await startGateway({
    warpProxyUrl: `http://127.0.0.1:${httpProxy.port}`,
    traceUrl,
    allowHttpTrace: true,
    token: TOKEN,
    dnsLookup,
    warpControl: true,
    warpControlTimeoutMs: 1000,
    controlPollAttempts: 1,
    warpControlRunner: (action) => {
      if (action === 'status') return Promise.resolve('ok');
      return new Promise(() => {});
    }
  });
  try {
    origin.state.warpState = 'off';
    const started = Date.now();
    const timedOut = await rawRequest(timeoutGateway.base + '/api/warp/connect', { method: 'POST', headers: controlHeaders });
    assert.equal(timedOut.status, 504);
    assert.equal(timedOut.json.code, 'WARP_CONNECT_TIMEOUT');
    assert.match(timedOut.json.error, /did not finish in time/i);
    assert.ok(Date.now() - started >= 900, 'timeout waits for the configured condition');
    assert.equal(timedOut.json.warp, undefined, 'timeout response does not claim WARP connected');
    const after = await rawRequest(timeoutGateway.base + '/api/warp/status', { headers: authHeaders });
    assert.equal(after.json.control.busy, false, 'operation lock is released after a timeout');
    assert.equal(after.json.control.lastOperation.code, 'WARP_CONNECT_TIMEOUT');
    assert.equal(after.json.warp.connected, false);
  } finally {
    origin.state.warpState = 'on';
    await timeoutGateway.close();
  }
}

// ---------- WARP control requires a configured gateway token ----------
{
  const noTokenGateway = await startGateway({
    warpProxyUrl: `http://127.0.0.1:${httpProxy.port}`,
    traceUrl,
    allowHttpTrace: true,
    token: '',
    allowedOrigins: [],
    dnsLookup,
    warpControl: true,
    warpControlRunner: async (action) => (action === 'status' ? 'ok' : 'should not run')
  });
  try {
    const health = await rawRequest(noTokenGateway.base + '/api/warp/status', { headers: { Accept: 'application/json' } });
    assert.equal(health.json.control.configured, true);
    assert.equal(health.json.control.supported, false, 'control is unsupported without a gateway token');
    assert.equal(health.json.features.warpControl, false);
    assert.match(health.json.control.note, /WARP_GATEWAY_TOKEN/);
    const denied = await rawRequest(noTokenGateway.base + '/api/warp/connect', { method: 'POST', headers: { Origin: ORIGIN, Accept: 'application/json', 'Content-Type': 'application/json', 'X-Warp-Control': '1' } });
    assert.equal(denied.status, 503);
    assert.equal(denied.json.code, 'WARP_CONTROL_AUTH_REQUIRED');
  } finally {
    await noTokenGateway.close();
  }
}

// ---------- Gateway restart and recovery ----------
{
  origin.state.warpState = 'on';
  const actions = [];
  const makeGateway = () => startGateway({
    warpProxyUrl: `http://127.0.0.1:${httpProxy.port}`,
    traceUrl,
    allowHttpTrace: true,
    token: TOKEN,
    dnsLookup,
    warpControl: true,
    controlPollAttempts: 1,
    warpControlRunner: async (action) => {
      if (action === 'status') return 'ok';
      actions.push(action);
      origin.state.warpState = action === 'connect' ? 'on' : 'off';
      return action + ' ok';
    }
  });
  const first = await makeGateway();
  try {
    const off = await rawRequest(first.base + '/api/warp/disconnect', { method: 'POST', headers: controlHeaders });
    assert.equal(off.status, 200);
    assert.equal(off.json.warp.connected, false);
  } finally {
    await first.close();
  }
  // The replacement process has no in-memory connection state or stale lock; it reads the real WARP state.
  origin.state.warpState = 'off';
  const second = await makeGateway();
  try {
    const freshStatus = await rawRequest(second.base + '/api/warp/status', { headers: authHeaders });
    assert.equal(freshStatus.status, 200);
    assert.equal(freshStatus.json.warp.connected, false);
    assert.equal(freshStatus.json.control.busy, false);
    assert.equal(freshStatus.json.control.lastOperation, null);
    const recovered = await rawRequest(second.base + '/api/warp/connect', { method: 'POST', headers: controlHeaders });
    assert.equal(recovered.status, 200);
    assert.equal(recovered.json.warp.connected, true, 'control works after a gateway restart');
    assert.deepEqual(actions, ['disconnect', 'connect']);
  } finally {
    origin.state.warpState = 'on';
    await second.close();
  }
}

// ---------- ICE payload helper unit checks ----------
{
  const stun = buildIcePayload({ WEB_PROXY_STUN_URLS: 'stun:stun.example.net:3478' });
  assert.equal(stun.turnConfigured, false);
  assert.equal(stun.iceServers.length, 1);
  const both = buildIcePayload({ WEB_PROXY_STUN_URLS: 'stun:stun.example.net:3478', WEB_PROXY_TURN_URLS: 'turn:turn.example.com:3478', WEB_PROXY_TURN_SECRET: 'turn-shared-secret-0123456789' });
  assert.equal(both.turnConfigured, true);
  assert.equal(both.udpRelay, true);
  assert.equal(both.iceServers.length, 2);
  assert.equal(both.iceServers[1].credential, createHmac('sha1', 'turn-shared-secret-0123456789').update(both.iceServers[1].username).digest('base64'));
}

// ---------- Unavailable local WARP proxy ----------
{
  const deadPort = await unusedPort();
  gateway = await startGateway({
    warpProxyUrl: `http://127.0.0.1:${deadPort}`,
    traceUrl,
    allowHttpTrace: true,
    token: TOKEN,
    dnsLookup
  });
  const health = await rawRequest(gateway.base + '/api/warp/health?refresh=1', { headers: authHeaders });
  assert.equal(health.status, 200);
  assert.equal(health.json.gateway.ok, true, 'gateway itself is healthy');
  assert.equal(health.json.warp.available, false, 'WARP local proxy is unavailable');
  assert.equal(health.json.warp.connected, false);
  assert.equal(health.json.warp.confirmed, false);
  assert.match(health.json.warp.error, /not reachable/i);
  assert.equal(health.json.features.warpConfirmed, false);
  assertNoToken(health.text, 'unavailable WARP health response');

  const session = await rawRequest(gateway.base + '/api/warp/session', { method: 'POST', headers: authHeaders });
  assert.equal(session.status, 200);
  const failedPage = await rawRequest(gateway.base + session.json.proxyPath + '?url=' + encodeURIComponent('http://example.test/page'), { headers: { Origin: ORIGIN } });
  assert.equal(failedPage.status, 502);
  assert.equal(failedPage.headers['x-proxy-error-code'], 'WARP_UNAVAILABLE');
  await gateway.close();
}

// ---------- Optional token disabled ----------
{
  gateway = await startGateway({
    warpProxyUrl: `http://127.0.0.1:${httpProxy.port}`,
    traceUrl,
    allowHttpTrace: true,
    token: '',
    allowedOrigins: [],
    dnsLookup
  });
  const health = await rawRequest(gateway.base + '/api/warp/health?refresh=1', { headers: { Origin: ORIGIN, Accept: 'application/json' } });
  assert.equal(health.status, 200);
  assert.equal(health.json.auth.required, false);
  assert.equal(health.json.proxyPath, '/api/web');
  assert.equal(health.headers['access-control-allow-origin'], ORIGIN);
  const session = await rawRequest(gateway.base + '/api/warp/session', { method: 'POST', headers: { Origin: ORIGIN, Accept: 'application/json' } });
  assert.equal(session.status, 200);
  assert.equal(session.json.tokenRequired, false);
  assert.equal(session.json.proxyPath, '/api/web');
  const page = await rawRequest(gateway.base + '/api/web?url=' + encodeURIComponent('http://example.test/page'), { headers: { Origin: ORIGIN } });
  assert.equal(page.status, 200);
  assert.match(page.text, /WARP tunnel page/);
  await gateway.close();
}

// ---------- SOCKS5 local WARP proxy ----------
{
  const socks = await startSocks5Proxy(originPort);
  try {
    gateway = await startGateway({
      warpProxyUrl: `socks5://127.0.0.1:${socks.port}`,
      traceUrl,
      allowHttpTrace: true,
      token: TOKEN,
      dnsLookup
    });
    const health = await rawRequest(gateway.base + '/api/warp/health?refresh=1', { headers: authHeaders });
    assert.equal(health.status, 200);
    assert.equal(health.json.gateway.proxyProtocol, 'socks5');
    assert.equal(health.json.warp.connected, true, 'SOCKS5 WARP proxy is confirmed');
    assert.equal(health.json.warp.confirmed, true);
    const session = await rawRequest(gateway.base + '/api/warp/session', { method: 'POST', headers: authHeaders });
    socks.stats.connects.length = 0;
    const page = await rawRequest(gateway.base + session.json.proxyPath + '?url=' + encodeURIComponent('http://example.test/page'), { headers: { Origin: ORIGIN } });
    assert.equal(page.status, 200);
    assert.match(page.text, /WARP tunnel page/);
    assert.ok(socks.stats.connects.includes('93.184.216.34:80'), 'SOCKS5 tunnel connects to the pinned validated IP');
    const before = socks.stats.connects.length;
    const blocked = await rawRequest(gateway.base + session.json.proxyPath + '?url=' + encodeURIComponent('http://127.0.0.1/secret'), { headers: { Origin: ORIGIN } });
    assert.equal(blocked.headers['x-proxy-error-code'], 'PRIVATE_IP');
    assert.equal(socks.stats.connects.length, before, 'SOCKS5 tunnel is not opened for a private target');
    await gateway.close();
  } finally {
    socks.destroySockets();
    await closeServer(socks.server);
  }
}

httpProxy.destroySockets();
await closeServer(httpProxy.server);
origin.destroySockets();
await closeServer(origin.server);
__setDnsLookupForTests(null);
__resetProxyInternalState();

console.log('WARP gateway smoke tests passed.');
