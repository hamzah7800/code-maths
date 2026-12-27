import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { handleWebSocketUpgrade, parseWebSocketTarget } from '../proxy-lib/ws-relay.mjs';

// Offline real-socket tests for Web Proxy 12.0 WebSocket relay (ws:// and wss://).
function wsAccept(key) {
  return createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}
function serverFrame(text) {
  const payload = Buffer.from(String(text));
  assert.ok(payload.length < 126);
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
}
function readClientFrames(buffer, onText) {
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (buffer.length < cursor + 2) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) break;
    const maskEnd = cursor + (masked ? 4 : 0);
    if (buffer.length < maskEnd + length) break;
    const mask = masked ? buffer.slice(cursor, cursor + 4) : null;
    const payload = Buffer.from(buffer.slice(maskEnd, maskEnd + length));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    if (first === 0x81) onText(payload.toString('utf8'));
    else if (first === 0x88) onText(null); // close frame
    offset = maskEnd + length;
  }
  return offset;
}

function startWsUpstream(useTls, tlsOptions) {
  const state = { upgrades: [], tlsServernames: [] };
  const handler = (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('http upstream');
  };
  const server = useTls ? https.createServer(tlsOptions, handler) : http.createServer(handler);
  if (useTls) server.on('secureConnection', (socket) => { try { state.tlsServernames.push(socket.servername || ''); } catch {} });
  server.on('upgrade', (req, socket, head) => {
    state.upgrades.push({ url: req.url, headers: req.headers });
    if (req.url.startsWith('/reject')) {
      socket.write('HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: 9\r\nConnection: close\r\n\r\nforbidden');
      socket.end();
      return;
    }
    const accept = wsAccept(req.headers['sec-websocket-key']);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      'Sec-WebSocket-Protocol: chat\r\n\r\n'
    );
    let pending = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    const process = () => {
      pending = pending.slice(readClientFrames(pending, (text) => {
        if (text === null) { try { socket.end(); } catch {} return; }
        socket.write(serverFrame('echo:' + text));
      }));
    };
    if (pending.length) process();
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      process();
    });
    socket.on('error', () => {});
  });
  return { server, state };
}

async function listen(server, host = '127.0.0.1') {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  return server.address().port;
}
async function close(server) {
  await new Promise((resolve) => server.close(() => resolve()));
}
function connectWs(url, hooks = {}) {
  return new Promise((resolve) => {
    const socket = new WebSocket(url, 'chat');
    const events = [];
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      events.push('timeout');
      try { socket.close(); } catch {}
      finish({ ok: false, events, why: 'timeout' });
    }, 6000);
    socket.onopen = () => {
      events.push('open');
      if (hooks.onOpen) hooks.onOpen(socket);
    };
    socket.onmessage = (event) => {
      events.push('message:' + event.data);
      if (hooks.onMessage) hooks.onMessage(event, socket, events, finish);
    };
    socket.onerror = () => {
      events.push('error');
      finish({ ok: false, events, why: 'error' });
    };
    socket.onclose = (event) => {
      events.push('close:' + event.code);
      finish({ ok: settled ? false : true, events, closed: true, code: event.code });
    };
  });
}

// ---------- Target parsing and validation ----------
{
  assert.equal(parseWebSocketTarget('ws://example.com/socket').port, 80);
  assert.equal(parseWebSocketTarget('wss://example.com/socket').port, 443);
  assert.equal(parseWebSocketTarget('wss://example.com/socket').isSecure, true);
  assert.equal(parseWebSocketTarget('ws://example.com:80/socket').hostHeader, 'example.com');
  assert.equal(parseWebSocketTarget('wss://example.com:443/socket').hostHeader, 'example.com');
  assert.equal(parseWebSocketTarget('ws://example.com:8080/socket'), null, 'non-standard ports are rejected in production');
  assert.ok(parseWebSocketTarget('ws://127.0.0.1:8080/socket', { allowNonStandardPorts: true }), 'test-only port allowance');
  assert.equal(parseWebSocketTarget('http://example.com/socket'), null, 'HTTP URLs are not accepted as WebSocket targets');
  assert.equal(parseWebSocketTarget('wss://user:pass@example.com/socket'), null, 'credential URLs are rejected');
  assert.equal(parseWebSocketTarget('javascript:alert(1)'), null);
}

// ---------- Plain ws:// relay, headers, origin/cookie hooks, connection limit ----------
const wsUpstream = startWsUpstream(false);
const wsPort = await listen(wsUpstream.server);
let relayOptions = {
  allowTestPorts: true,
  validateTarget: async (url) => ({ url: new URL(url), host: new URL(url).hostname, addresses: [{ address: '127.0.0.1', family: 4 }] }),
  originForRequest: () => 'https://page.test',
  cookieForRequest: () => 'sid=abc123; theme=dark',
  limitConnections: () => true
};
const relay = http.createServer((req, res) => { res.writeHead(200); res.end('relay'); });
relay.on('upgrade', (req, socket, head) => handleWebSocketUpgrade(req, socket, head, relayOptions));
const relayPort = await listen(relay);
{
  const res = await connectWs(`ws://127.0.0.1:${relayPort}/api/web/ws?url=${encodeURIComponent(`ws://127.0.0.1:${wsPort}/chat?room=1`)}`, {
    onOpen: (socket) => socket.send('hello'),
    onMessage: (event, socket, events, finish) => { socket.close(); finish({ ok: true, events }); }
  });
  assert.equal(res.ok, true, 'plain ws:// relay connects');
  assert.ok(res.events.includes('message:echo:hello'), 'frame round-trips end-to-end');
  assert.equal(wsUpstream.state.upgrades.length, 1);
  const upgrade = wsUpstream.state.upgrades[0];
  assert.equal(upgrade.url, '/chat?room=1');
  assert.equal(upgrade.headers.origin, 'https://page.test', 'signed page origin is restored for the upstream');
  assert.equal(upgrade.headers.cookie, 'sid=abc123; theme=dark', 'same-host session cookies are attached by hook');
  assert.equal(upgrade.headers.host, `127.0.0.1:${wsPort}`);
}
{
  // Multiple messages and bidirectional frames.
  const res = await connectWs(`ws://127.0.0.1:${relayPort}/api/web/ws?url=${encodeURIComponent(`ws://127.0.0.1:${wsPort}/multi`)}`, {
    onOpen: (socket) => { socket.send('one'); socket.send('two'); },
    onMessage: (event, socket, events, finish) => { if (events.filter((e) => e.startsWith('message:')).length >= 2) { socket.close(); finish({ ok: true, events }); } }
  });
  assert.equal(res.ok, true);
  assert.ok(res.events.includes('message:echo:one') && res.events.includes('message:echo:two'));
}
{
  // Non-101 upstream response is rejected (the browser cannot use it as an open socket).
  const res = await connectWs(`ws://127.0.0.1:${relayPort}/api/web/ws?url=${encodeURIComponent(`ws://127.0.0.1:${wsPort}/reject`)}`);
  assert.equal(res.ok, false, 'upstream 403 is not accepted as an open WebSocket');
  assert.ok(res.events.includes('error') || res.events.some((e) => e.startsWith('close:')));
}
{
  // Connection limit failure.
  const previous = relayOptions.limitConnections;
  relayOptions.limitConnections = () => false;
  const res = await connectWs(`ws://127.0.0.1:${relayPort}/api/web/ws?url=${encodeURIComponent(`ws://127.0.0.1:${wsPort}/limited`)}`);
  assert.equal(res.ok, false, 'connection limit rejects the upgrade');
  relayOptions.limitConnections = previous;
  // Raw handshake shows HTTP 429 and a clear JSON code.
  const raw = await new Promise((resolve) => {
    const socket = net.connect(relayPort, '127.0.0.1', () => {
      relayOptions.limitConnections = () => false;
      socket.write(`GET /api/web/ws?url=${encodeURIComponent(`ws://127.0.0.1:${wsPort}/limited`)} HTTP/1.1\r\nHost: 127.0.0.1:${relayPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let text = '';
    socket.on('data', (chunk) => { text += chunk.toString('utf8'); });
    socket.on('close', () => { relayOptions.limitConnections = previous; resolve(text); });
    socket.on('error', () => { relayOptions.limitConnections = previous; resolve(text); });
    setTimeout(() => { socket.destroy(); }, 2000);
  });
  assert.match(raw, /^HTTP\/1\.1 429/);
  assert.match(raw, /WS_LIMIT/);
}
{
  // Blocked target, bad URL, missing URL and missing handshake headers return JSON errors, never a tunnel.
  const rawHandshake = (pathAndQuery) => new Promise((resolve) => {
    const socket = net.connect(relayPort, '127.0.0.1', () => {
      socket.write(`GET ${pathAndQuery} HTTP/1.1\r\nHost: 127.0.0.1:${relayPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let text = '';
    socket.on('data', (chunk) => { text += chunk.toString('utf8'); });
    socket.on('close', () => resolve(text));
    socket.on('error', () => resolve(text));
    setTimeout(() => socket.destroy(), 2000);
  });
  const missing = await rawHandshake('/api/web/ws');
  assert.match(missing, /^HTTP\/1\.1 400/);
  assert.match(missing, /MISSING_URL/);
  const badUrl = await rawHandshake('/api/web/ws?url=' + encodeURIComponent('http://example.com/'));
  assert.match(badUrl, /^HTTP\/1\.1 400/);
  assert.match(badUrl, /BAD_WS_URL/);
  const previousValidate = relayOptions.validateTarget;
  relayOptions.validateTarget = async () => { throw Object.assign(new Error('Private, loopback and internal destinations are blocked.'), { status: 403, code: 'PRIVATE_IP' }); };
  const blocked = await rawHandshake('/api/web/ws?url=' + encodeURIComponent('ws://127.0.0.1/secret'));
  assert.match(blocked, /^HTTP\/1\.1 403/);
  assert.match(blocked, /PRIVATE_IP/);
  assert.equal(wsUpstream.state.upgrades.some((u) => u.url === '/limited' || u.url === '/secret'), false, 'blocked or limited sockets never reach upstream');
  relayOptions.validateTarget = previousValidate;

  let notUpgrade = '';
  const fakeSocket = { destroyed: false, write(chunk) { notUpgrade += String(chunk); }, destroy() { this.destroyed = true; } };
  const accepted = await handleWebSocketUpgrade({ method: 'GET', headers: {}, url: '/api/web/ws' }, fakeSocket, null, {});
  assert.equal(accepted, false);
  assert.match(notUpgrade, /^HTTP\/1\.1 400/);
  assert.match(notUpgrade, /WS_UPGRADE_REQUIRED/);
  let badHandshake = '';
  const badSocket = { destroyed: false, write(chunk) { badHandshake += String(chunk); }, destroy() { this.destroyed = true; } };
  await handleWebSocketUpgrade({ method: 'GET', headers: { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-key': 'abc', 'sec-websocket-version': '8' }, url: '/api/web/ws?url=ws%3A%2F%2Fexample.com%2F' }, badSocket, null, {});
  assert.match(badHandshake, /WS_BAD_HANDSHAKE/);
}
{
  // Unreachable upstream returns a handshake failure, not a fake open socket.
  relayOptions.validateTarget = async (url) => ({ url: new URL(url), host: '127.0.0.1', addresses: [{ address: '127.0.0.1', family: 4 }] });
  const deadPort = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => resolve(port)); });
  });
  const res = await connectWs(`ws://127.0.0.1:${relayPort}/api/web/ws?url=${encodeURIComponent(`ws://127.0.0.1:${deadPort}/dead`)}`);
  assert.equal(res.ok, false, 'unreachable upstream fails the WebSocket connection');
  relayOptions.validateTarget = async (url) => ({ url: new URL(url), host: new URL(url).hostname, addresses: [{ address: '127.0.0.1', family: 4 }] });
}

// ---------- Secure wss:// relay: certificate verification on by default, SNI, TLS works ----------
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-wss-'));
const keyPath = path.join(tmpDir, 'key.pem');
const certPath = path.join(tmpDir, 'cert.pem');
const certResult = spawnSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath,
  '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'
], { encoding: 'utf8' });
let tlsTested = false;
if (certResult.status === 0 && fs.existsSync(keyPath) && fs.existsSync(certPath)) {
  tlsTested = true;
  const tlsOptions = { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  const wssUpstream = startWsUpstream(true, tlsOptions);
  const wssPort = await listen(wssUpstream.server);
  const tlsCa = fs.readFileSync(certPath);

  // Without a trusted CA, the self-signed certificate must be rejected (no verification bypass).
  relayOptions.validateTarget = async (url) => ({ url: new URL(url), host: 'localhost', addresses: [{ address: '127.0.0.1', family: 4 }] });
  relayOptions.tlsCa = undefined;
  const rejected = await connectWs(`ws://127.0.0.1:${relayPort}/api/web/ws?url=${encodeURIComponent(`wss://localhost:${wssPort}/secure`)}`);
  assert.equal(rejected.ok, false, 'wss:// rejects an untrusted self-signed certificate by default');
  assert.equal(wssUpstream.state.upgrades.length, 0, 'TLS verification failure never sends the WebSocket handshake');

  // With the test CA trusted, the same TLS upstream succeeds with SNI and echoes frames.
  relayOptions.tlsCa = tlsCa;
  const secure = await connectWs(`ws://127.0.0.1:${relayPort}/api/web/ws?url=${encodeURIComponent(`wss://localhost:${wssPort}/secure?x=1`)}`, {
    onOpen: (socket) => socket.send('secure-hello'),
    onMessage: (event, socket, events, finish) => { socket.close(); finish({ ok: true, events }); }
  });
  assert.equal(secure.ok, true, 'wss:// relay connects over TLS');
  assert.ok(secure.events.includes('message:echo:secure-hello'), 'wss:// frames round-trip');
  assert.equal(wssUpstream.state.upgrades[0].url, '/secure?x=1');
  assert.ok(wssUpstream.state.tlsServernames.includes('localhost'), 'TLS SNI uses the original hostname, not the pinned IP');
  relayOptions.tlsCa = undefined;
  await close(wssUpstream.server);
  delete relayOptions.tlsCa;
  relayOptions.validateTarget = async (url) => ({ url: new URL(url), host: new URL(url).hostname, addresses: [{ address: '127.0.0.1', family: 4 }] });
}

// ---------- WARP tunnel hook is used when provided ----------
{
  const tunnels = [];
  const previousOpenTunnel = relayOptions.openTunnel;
  relayOptions.openTunnel = async (address, port) => {
    tunnels.push(`${address}:${port}`);
    return new Promise((resolve, reject) => {
      const socket = net.connect(wsPort, '127.0.0.1', () => resolve(socket));
      socket.once('error', reject);
    });
  };
  const res = await connectWs(`ws://127.0.0.1:${relayPort}/api/web/ws?url=${encodeURIComponent(`ws://127.0.0.1:${wsPort}/via-tunnel`)}`, {
    onOpen: (socket) => socket.send('tunnel'),
    onMessage: (event, socket, events, finish) => { socket.close(); finish({ ok: true, events }); }
  });
  assert.equal(res.ok, true);
  assert.ok(res.events.includes('message:echo:tunnel'));
  assert.deepEqual(tunnels, [`127.0.0.1:${wsPort}`], 'the relay asks the tunnel hook for the validated pinned address');
  relayOptions.openTunnel = previousOpenTunnel;
  delete relayOptions.openTunnel;
}

// ---------- Alternating validated addresses, and generic connect errors ----------
{
  const previousValidate = relayOptions.validateTarget;
  const previousOpenTunnel = relayOptions.openTunnel;
  relayOptions.validateTarget = async (url) => ({
    url: new URL(url), host: new URL(url).hostname,
    addresses: [{ address: '198.51.100.10', family: 4 }, { address: '127.0.0.1', family: 4 }]
  });
  const attempts = [];
  relayOptions.openTunnel = async (address) => {
    attempts.push(address);
    if (address === '198.51.100.10') throw new Error('connect ECONNREFUSED 198.51.100.10:80');
    return await new Promise((resolve, reject) => {
      const socket = net.connect(wsPort, '127.0.0.1', () => resolve(socket));
      socket.once('error', reject);
    });
  };
  const res = await connectWs(`ws://127.0.0.1:${relayPort}/api/web/ws?url=${encodeURIComponent('ws://198.51.100.10/fallback')}`, {
    onOpen: (socket) => socket.send('fallback'),
    onMessage: (event, socket, events, finish) => { socket.close(); finish({ ok: true, events }); }
  });
  assert.equal(res.ok, true, 'relay falls back to the next validated address when the first fails');
  assert.deepEqual(attempts, ['198.51.100.10', '127.0.0.1'], 'each validated address is tried in order without re-resolving');

  relayOptions.openTunnel = async () => { throw new Error('connect ECONNREFUSED 198.51.100.99:443'); };
  const rawFailure = await new Promise((resolve) => {
    const socket = net.connect(relayPort, '127.0.0.1', () => {
      socket.write(`GET /api/web/ws?url=${encodeURIComponent('ws://198.51.100.99/secret')} HTTP/1.1\r\nHost: 127.0.0.1:${relayPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let text = '';
    socket.on('data', (chunk) => { text += chunk.toString('utf8'); });
    socket.on('close', () => resolve(text));
    socket.on('error', () => resolve(text));
    setTimeout(() => socket.destroy(), 2000);
  });
  assert.match(rawFailure, /^HTTP\/1\.1 502/);
  assert.match(rawFailure, /WS_CONNECT_FAILED/);
  assert.equal(rawFailure.includes('198.51.100.99'), false, 'connect errors never echo resolved IPs or ports');
  relayOptions.validateTarget = previousValidate;
  relayOptions.openTunnel = previousOpenTunnel;
  delete relayOptions.openTunnel;
}

await close(relay);
await close(wsUpstream.server);
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}

console.log(`Web Proxy 12.0 WebSocket relay tests passed: ws:// and ${tlsTested ? 'wss:// (TLS certificate verification, SNI and frames)' : 'wss:// target validation (openssl unavailable, live TLS fixture skipped)'} , pinned target hook, origin/cookie hooks, connection limits, blocked targets and failure handling.`);
