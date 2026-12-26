import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { __setDnsLookupForTests, __resetProxyInternalState } from '../netlify/functions/web.mjs';
import {
  buildGatewayConfig,
  createWarpGatewayServer,
  verifySessionToken
} from '../warp-gateway.mjs';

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
  await new Promise((resolve) => server.close(() => resolve()));
}

async function unusedPort() {
  const probe = net.createServer();
  const port = await listen(probe);
  await closeServer(probe);
  return port;
}

function startOrigin() {
  const state = { warpState: 'on', requests: [] };
  const server = http.createServer((req, res) => {
    state.requests.push({ url: req.url, host: req.headers.host || '', headers: req.headers });
    if (req.url.startsWith('/cdn-cgi/trace')) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`fl=test\nwarp=${state.warpState}\ncolo=SJC\nip=203.0.113.9\n`);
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
  return { server, state };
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
    };
    client.on('data', onData);
    client.on('error', () => {});
  });
  return listen(server).then((port) => ({ server, port, stats }));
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
      }
    };
    client.on('data', onData);
    client.on('error', () => {});
  });
  return listen(server).then((port) => ({ server, port, stats }));
}

async function startGateway(options) {
  const gateway = createWarpGatewayServer({ port: 0, host: '127.0.0.1', healthCacheMs: 0, allowedOrigins: [ORIGIN], ...options });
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
      await new Promise((resolve) => gateway.server.close(() => resolve()));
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
  assert.equal(typeof health.json.warp.checks.proxy.latencyMs, 'number');
  assert.equal(typeof health.json.warp.checks.trace.latencyMs, 'number');
  assert.equal(health.json.proxyPath, null, 'token-protected gateway does not advertise an unsigned page path');
  assert.equal(health.json.auth.required, true);
  assert.equal(health.json.features.tcpOnly, true);
  assert.equal(health.json.features.udp, false);
  assert.equal(health.json.features.webRtc, false);
  assert.equal(health.json.features.privateTargets, false);
  assert.equal(health.json.features.warpConfirmed, true);
  assert.equal(health.json.features.dnsPinning, true);
  assert.match(health.json.note, /Netlify Functions cannot host a persistent WARP tunnel/);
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
  assert.equal(httpProxy.stats.connects.length, before, 'blocked targets, DNS rebinding and blocked redirects never open a WARP tunnel');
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

await gateway.close();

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
    await closeServer(socks.server);
  }
}

await closeServer(httpProxy.server);
await closeServer(origin.server);
__setDnsLookupForTests(null);
__resetProxyInternalState();

console.log('WARP gateway smoke tests passed.');
