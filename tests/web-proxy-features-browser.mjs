import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

// Real-browser tests for Web Proxy 12.0 features using Playwright Chromium:
// - WebSocket relay (real browser frames through the proxy shim to a TLS wss:// upstream)
// - WebRTC wrapper merging injected ICE/TURN servers and a real loopback data channel
// - EME requestMediaKeySystemAccess passthrough (ClearKey where Chromium supports it)
// - Contract of service workers in the sandboxed iframe (honest failure)
// - Real service worker registration, control and native cookie isolation on isolated
//   per-site origins served by proxy-lib/site-origin.mjs
//
// The Node transport is mocked only for fake upstream hostnames. Browser connections to the
// proxy server, WebSocket relay, isolated site origins and the upstream TLS WebSocket server
// are real sockets.

process.env.WEB_PROXY_SESSION_SECRET = process.env.WEB_PROXY_SESSION_SECRET || 'feature-browser-session-secret-0123456789';
process.env.WEB_PROXY_STUN_URLS = 'stun:stun.cloudflare.com:3478,stun:stun.test:3478';
process.env.WEB_PROXY_TURN_URLS = 'turn:turn.test:3478?transport=udp';
process.env.WEB_PROXY_TURN_SECRET = 'feature-browser-turn-secret-0123456789';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const {
  handleWebProxy,
  validateTarget,
  __setTransportForTests,
  __setDnsLookupForTests
} = await import('../netlify/functions/web.mjs');
const { handleWebSocketUpgrade, rejectUpgrade } = await import('../proxy-lib/ws-relay.mjs');
const { createSiteOriginServer, encodeSiteLabel } = await import('../proxy-lib/site-origin.mjs');

function wsAccept(key) {
  return createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}
function serverFrame(text) {
  const payload = Buffer.from(String(text));
  assert.ok(payload.length < 126);
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
}
function serverBinaryFrame(payload) {
  assert.ok(payload.length < 126);
  return Buffer.concat([Buffer.from([0x82, payload.length]), payload]);
}
function readClientFrames(buffer, onText, onBinary) {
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
    else if (first === 0x82 && onBinary) onBinary(payload);
    else if (first === 0x88) onText(null);
    offset = maskEnd + length;
  }
  return offset;
}

function startTlsWsUpstream(tlsOptions) {
  const state = { upgrades: [], names: [] };
  const server = https.createServer(tlsOptions, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ws upstream');
  });
  server.on('secureConnection', (socket) => { try { state.names.push(socket.servername || ''); } catch {} });
  server.on('upgrade', (req, socket, head) => {
    state.upgrades.push({ url: req.url, headers: req.headers });
    if (req.url.startsWith('/reject')) {
      socket.write('HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: 9\r\nConnection: close\r\n\r\nforbidden');
      socket.end();
      return;
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${wsAccept(req.headers['sec-websocket-key'])}\r\n` +
      'Sec-WebSocket-Protocol: chat\r\n\r\n'
    );
    let pending = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    const process = () => {
      pending = pending.slice(readClientFrames(pending, (text) => {
        if (text === null) { try { socket.end(); } catch {} return; }
        socket.write(serverFrame('echo:' + text));
      }, (payload) => {
        socket.write(serverBinaryFrame(Buffer.concat([Buffer.from('echo-bin:'), payload])));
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

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}
function closeServer(server) {
  return new Promise((resolve) => {
    try { server.closeAllConnections?.(); } catch {}
    try { server.close(() => resolve()); } catch { resolve(); }
  });
}

function upstreamResponse(body, { status = 200, headers = {}, setCookies = [] } = {}) {
  const response = new Response(body, { status, headers });
  if (setCookies.length) Object.defineProperty(response, '__cmSetCookies', { value: setCookies });
  return response;
}

const APP_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Feature app</title></head><body><h1>Feature app</h1>
<script>
(function(){
  window.__featureResults = [];
  function send(name, payload){ var item = Object.assign({ source: 'cm-feature', name: name }, payload || {}); try { window.__featureResults.push(item); } catch (e) {} try { (window.top || window).postMessage(item, '*'); } catch (e) {} }
  function withTimeout(p, ms, label){ return Promise.race([p, new Promise(function(_, rej){ setTimeout(function(){ rej(new Error(label + '-timeout')); }, ms); })]); }
  function wsConnect(url, sendText){
    return withTimeout(new Promise(function(resolve){
      var ws, finished = false;
      function done(x){ if (finished) return; finished = true; try { if (ws) ws.close(); } catch (e) {} resolve(x); }
      try { ws = new WebSocket(url, 'chat'); } catch (e) { return done({ opened: false, connected: false, error: 'ctor:' + e.message }); }
      var opened = false;
      ws.onopen = function(){ opened = true; if (sendText != null) ws.send(sendText); };
      ws.onmessage = function(ev){ done({ opened: true, connected: true, echo: String(ev.data) }); };
      ws.onerror = function(){ done({ opened: opened, connected: false, failed: !opened, error: 'error-event' }); };
      ws.onclose = function(ev){ done({ opened: opened, connected: false, failed: !opened, error: 'closed:' + ev.code }); };
    }), 7000, 'websocket');
  }
  function wsBinaryTest(url){
    return withTimeout(new Promise(function(resolve){
      var ws, finished = false;
      function done(x){ if (finished) return; finished = true; try { if (ws) ws.close(); } catch (e) {} resolve(x); }
      try { ws = new WebSocket(url, 'chat'); } catch (e) { return done({ opened: false, connected: false, error: 'ctor:' + e.message }); }
      var opened = false;
      ws.binaryType = 'arraybuffer';
      ws.onopen = function(){ opened = true; try { ws.send(new Uint8Array([1,2,3,4,5])); } catch (e) { done({ opened: true, connected: false, error: 'send:' + e.message }); } };
      ws.onmessage = function(ev){ var arr = []; try { arr = Array.prototype.slice.call(new Uint8Array(ev.data)); } catch (e) { arr = []; } done({ opened: true, connected: true, binary: ev.data instanceof ArrayBuffer, bytes: arr }); };
      ws.onerror = function(){ done({ opened: opened, connected: false, error: 'error-event' }); };
      ws.onclose = function(ev){ done({ opened: opened, connected: false, error: 'closed:' + ev.code }); };
    }), 7000, 'websocket-binary');
  }
  function workerTest(){
    return withTimeout(new Promise(function(resolve){
      var w;
      try { w = new Worker('/feature-worker.js'); } catch (e) { return resolve({ worker: false, error: 'ctor:' + e.message }); }
      var finished = false;
      function done(x){ if (finished) return; finished = true; try { w.terminate(); } catch (e) {} resolve(x); }
      w.onmessage = function(ev){ done(Object.assign({ worker: true }, ev.data || {})); };
      w.onerror = function(ev){ done({ worker: false, error: String((ev && ev.message) || 'worker-error') }); };
      w.postMessage('ping');
      setTimeout(function(){ done({ worker: false, timeout: true }); }, 6000);
    }), 8000, 'worker');
  }
  async function wasmTest(){
    try {
      var bytes = new Uint8Array([0,97,115,109,1,0,0,0,1,7,1,96,2,127,127,1,127,3,2,1,0,7,7,1,3,97,100,100,0,0,10,9,1,7,0,32,0,32,1,106,11]);
      var instantiated = await WebAssembly.instantiate(bytes);
      var instance = instantiated.instance || instantiated;
      return { wasm: true, sum: instance.exports.add(2, 3), memory: typeof WebAssembly.Memory === 'function' };
    } catch (e) { return { wasm: false, error: String((e && e.message) || e) }; }
  }
  function webglTest(){
    try {
      var c = document.createElement('canvas'); c.width = 64; c.height = 64;
      var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (!gl) return { webgl: false };
      var dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return { webgl: true, version: String(gl.getParameter(gl.VERSION)), renderer: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER)) };
    } catch (e) { return { webgl: false, error: String((e && e.message) || e) }; }
  }
  function flatUrls(list){
    var out = [];
    (list || []).forEach(function(server){ var u = server && server.urls; if (Array.isArray(u)) out = out.concat(u); else if (u) out.push(u); });
    return out;
  }
  async function rtcTest(){
    var pc1 = new RTCPeerConnection({ iceServers: [{ urls: 'stun:user-provided.invalid:3478' }] });
    var pc2 = new RTCPeerConnection();
    var config = pc1.getConfiguration();
    var urls = flatUrls(config.iceServers);
    var turnServer = (config.iceServers || []).find(function(s){ return JSON.stringify(s.urls || '').indexOf('turn.test') !== -1; });
    var out = {
      iceUrls: urls,
      userServerMerged: urls.indexOf('stun:user-provided.invalid:3478') !== -1,
      stunInjected: urls.some(function(u){ return u.indexOf('stun:stun.cloudflare.com:3478') !== -1; }),
      turnInjected: urls.some(function(u){ return u.indexOf('turn.test') !== -1; }),
      turnCredential: Boolean(turnServer && turnServer.username && turnServer.credential),
      dataChannel: false,
      received: ''
    };
    var dc1 = pc1.createDataChannel('feature-test');
    var received = new Promise(function(resolve, reject){
      var timer = setTimeout(function(){ reject(new Error('datachannel-timeout')); }, 9000);
      pc2.ondatachannel = function(e){
        var dc2 = e.channel;
        dc2.onmessage = function(ev){ clearTimeout(timer); resolve(String(ev.data)); };
      };
    });
    var q1 = [], q2 = [];
    pc1.onicecandidate = function(e){ if (e.candidate) { if (pc2.remoteDescription) pc2.addIceCandidate(e.candidate).catch(function(){}); else q1.push(e.candidate); } };
    pc2.onicecandidate = function(e){ if (e.candidate) { if (pc1.remoteDescription) pc1.addIceCandidate(e.candidate).catch(function(){}); else q2.push(e.candidate); } };
    var offer = await pc1.createOffer();
    await pc1.setLocalDescription(offer);
    await pc2.setRemoteDescription(offer);
    for (var i = 0; i < q1.length; i++) await pc2.addIceCandidate(q1[i]).catch(function(){});
    var answer = await pc2.createAnswer();
    await pc2.setLocalDescription(answer);
    await pc1.setRemoteDescription(answer);
    for (var j = 0; j < q2.length; j++) await pc1.addIceCandidate(q2[j]).catch(function(){});
    dc1.onopen = function(){ dc1.send('webrtc-hello'); };
    out.received = await withTimeout(received, 10000, 'datachannel');
    out.dataChannel = true;
    try { pc1.close(); pc2.close(); } catch (e) {}
    return out;
  }
  async function emeTest(){
    var out = { clearKey: false };
    try {
      var access = await navigator.requestMediaKeySystemAccess('org.w3.clearkey', [{ initDataTypes: ['keyids'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }]);
      out.clearKey = access.keySystem === 'org.w3.clearkey';
      out.clearKeySystem = access.keySystem;
    } catch (e) { out.clearKeyError = e.name + ': ' + e.message; }
    try {
      await navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{ initDataTypes: ['keyids'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }]);
      out.widevine = true;
    } catch (e) { out.widevine = false; out.widevineError = e.name; }
    return out;
  }
  async function sandboxSwTest(){
    try { await navigator.serviceWorker.register('/sw.js'); return { registered: true }; }
    catch (e) { return { registered: false, error: e.name + ': ' + e.message }; }
  }
  async function shimTest(){
    var out = { shim: window.__cmProxyShim === true };
    try {
      out.parentDescriptorConfigurable = Boolean(Object.getOwnPropertyDescriptor(window, 'parent') && Object.getOwnPropertyDescriptor(window, 'parent').configurable);
      out.noGlobalToStringOverride = String(Function.prototype.toString).indexOf('[native code]') !== -1;
      var nativeFetchRef = window.fetch, nativeWS = window.WebSocket, nativeXHR = XMLHttpRequest.prototype.open, nativeParent = Object.getOwnPropertyDescriptor(window, 'parent');
      var res = await fetch(location.origin + location.pathname + '?__proxy_shim=1');
      var src = await res.text();
      out.shimFetched = res.ok && src.indexOf('__cmProxyShim') !== -1;
      (0, eval)(src);
      var parentDesc = Object.getOwnPropertyDescriptor(window, 'parent');
      out.idempotent = window.fetch === nativeFetchRef && window.WebSocket === nativeWS && XMLHttpRequest.prototype.open === nativeXHR && Boolean(parentDesc) && parentDesc.configurable === nativeParent.configurable;
      out.shimCount = document.querySelectorAll('script[data-cm-proxy-shim]').length;
    } catch (e) { out.error = String((e && e.message) || e); }
    return out;
  }
  (async function(){
    var name;
    for (name of ['websocket', 'websocket-binary', 'websocket-fail', 'worker', 'wasm', 'webgl', 'webrtc', 'eme', 'shim-idempotence', 'serviceworker-sandbox']) {
      try {
        var result;
        if (name === 'websocket') result = await wsConnect('wss://ws.test/echo?room=7', 'hello-browser');
        else if (name === 'websocket-binary') result = await wsBinaryTest('wss://ws.test/echo-binary');
        else if (name === 'websocket-fail') result = await wsConnect('wss://ws.test/reject', null);
        else if (name === 'worker') result = await workerTest();
        else if (name === 'wasm') result = await wasmTest();
        else if (name === 'webgl') result = await webglTest();
        else if (name === 'webrtc') result = await rtcTest();
        else if (name === 'eme') result = await emeTest();
        else if (name === 'shim-idempotence') result = await shimTest();
        else result = await sandboxSwTest();
        send(name, result);
      } catch (e) { send(name, { error: String((e && e.message) || e) }); }
    }
    send('done', {});
  })();
})();
</script></body></html>`;

function swPageHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>SW site</title></head><body><h1>SW site</h1>
<script>
(async function(){
  var out = { registered: false };
  try {
    var reg = await navigator.serviceWorker.register('/sw.js');
    out.registered = true;
    out.scope = reg.scope;
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise(function(resolve){
        var timer = setTimeout(resolve, 2500);
        navigator.serviceWorker.addEventListener('controllerchange', function(){ clearTimeout(timer); resolve(); }, { once: true });
      });
    }
    out.controller = Boolean(navigator.serviceWorker.controller);
    var swRes = await fetch('/sw-provenance');
    out.swBody = await swRes.text();
    out.swHeader = swRes.headers.get('X-SW-Provenance') || '';
    var whoRes = await fetch('/api/whoami');
    var who = await whoRes.json();
    out.whoCookie = who.cookie || '';
  } catch (e) { out.error = e.name + ': ' + e.message; }
  window.__swResult = out;
  document.title = 'done';
})();
</script></body></html>`;
}

const SW_SOURCE = `self.addEventListener('install', function(){ self.skipWaiting(); });
self.addEventListener('activate', function(event){ event.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function(event){
  var path = new URL(event.request.url).pathname;
  if (path === '/sw-provenance') {
    event.respondWith(new Response('sw-controlled-response', { headers: { 'Content-Type': 'text/plain', 'X-SW-Provenance': 'service-worker' } }));
  }
});`;

const WORKER_SOURCE = `self.onmessage = function(ev){
  if (!ev || ev.data !== 'ping') return;
  var out = { pong: true, origin: self.location.origin, pathname: self.location.pathname, imported: false, fetched: '' };
  try { self.importScripts('/feature-worker-helper.js'); out.imported = self.__cmWorkerHelper === 'ok'; }
  catch (e) { out.importError = String((e && e.message) || e); }
  fetch('/feature-worker-data.json').then(function(r){ return r.text(); }).then(function(t){ out.fetched = t; self.postMessage(out); })
    .catch(function(e){ out.fetchError = String((e && e.message) || e); self.postMessage(out); });
};`;
const WORKER_HELPER = `self.__cmWorkerHelper = 'ok';`;

const BADSW_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Bad SW site</title></head><body><h1>Bad SW</h1>
<script>
(async function(){
  var out = { registered: false };
  try { await navigator.serviceWorker.register('/sw.js'); out.registered = true; }
  catch (e) { out.error = e.name + ': ' + e.message; }
  window.__swResult = out;
  document.title = 'done';
})();
</script></body></html>`;

const HARNESS_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Proxy feature harness</title></head><body>
<script>
window.__featureResults = [];
window.addEventListener('message', function(e){
  if (e.data && e.data.source === 'cm-feature') window.__featureResults.push(e.data);
});
</script>
<iframe id="frame" title="Proxied feature viewport" sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-pointer-lock allow-presentation" allow="fullscreen; autoplay; clipboard-read; clipboard-write; encrypted-media; camera; microphone; display-capture" referrerpolicy="no-referrer" src="/api/web?url=https%3A%2F%2Fapp.test%2F"></iframe>
</body></html>`;

const DNS_MAP = {
  'app.test': [{ address: '93.184.216.40', family: 4 }],
  'ws.test': [{ address: '93.184.216.44', family: 4 }],
  'site.test': [{ address: '93.184.216.50', family: 4 }],
  'other.test': [{ address: '93.184.216.51', family: 4 }],
  'badsw.test': [{ address: '93.184.216.52', family: 4 }]
};
__setDnsLookupForTests(async (host) => {
  if (!DNS_MAP[host]) throw new Error('ENOTFOUND ' + host);
  return DNS_MAP[host];
});

const seenWarnings = [];
__setTransportForTests(async (spec) => {
  const url = new URL(spec.url);
  const headers = new Headers(spec.headers || {});
  if (url.hostname === 'app.test' && url.pathname === '/') {
    return upstreamResponse(APP_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (url.hostname === 'app.test' && url.pathname === '/feature-worker.js') {
    return upstreamResponse(WORKER_SOURCE, { headers: { 'Content-Type': 'application/javascript; charset=utf-8' } });
  }
  if (url.hostname === 'app.test' && url.pathname === '/feature-worker-helper.js') {
    return upstreamResponse(WORKER_HELPER, { headers: { 'Content-Type': 'application/javascript; charset=utf-8' } });
  }
  if (url.hostname === 'app.test' && url.pathname === '/feature-worker-data.json') {
    return upstreamResponse('worker-data-ok', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  if (url.hostname === 'site.test' && url.pathname === '/') {
    return upstreamResponse(swPageHtml(), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
      setCookies: [
        'sid=sw-login; Domain=site.test; Path=/; HttpOnly; SameSite=Lax',
        'theme=light; Path=/; SameSite=Lax'
      ]
    });
  }
  if (url.hostname === 'site.test' && url.pathname === '/sw.js') {
    return upstreamResponse(SW_SOURCE, { headers: { 'Content-Type': 'application/javascript; charset=utf-8' } });
  }
  if (url.hostname === 'site.test' && url.pathname === '/sw-provenance') {
    return upstreamResponse('network-response', { headers: { 'Content-Type': 'text/plain' } });
  }
  if (url.hostname === 'site.test' && url.pathname === '/api/whoami') {
    return upstreamResponse(JSON.stringify({ cookie: headers.get('cookie') || '' }), { headers: { 'Content-Type': 'application/json' } });
  }
  if (url.hostname === 'other.test' && url.pathname === '/api/whoami') {
    return upstreamResponse(JSON.stringify({ cookie: headers.get('cookie') || '' }), { headers: { 'Content-Type': 'application/json' } });
  }
  if (url.hostname === 'badsw.test' && url.pathname === '/') {
    return upstreamResponse(BADSW_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (url.hostname === 'badsw.test' && url.pathname === '/sw.js') {
    return upstreamResponse('missing', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  }
  seenWarnings.push(`${spec.method || 'GET'} ${spec.url}`);
  return upstreamResponse('not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
});

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-browser-features-'));
const keyPath = path.join(tmpDir, 'key.pem');
const certPath = path.join(tmpDir, 'cert.pem');
const certResult = spawnSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath,
  '-days', '2', '-subj', '/CN=ws.test', '-addext', 'subjectAltName=DNS:ws.test'
], { encoding: 'utf8' });
assert.equal(certResult.status, 0, 'openssl can create the test wss:// certificate for ws.test: ' + (certResult.stderr || ''));
const tlsOptions = { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
const tlsCa = fs.readFileSync(certPath);

const wsUpstream = startTlsWsUpstream(tlsOptions);
const wsUpstreamPort = await listen(wsUpstream.server);

// Real site-origin server for isolated service-worker origins.
const siteConfig = { enabled: true, domain: 'localhost', scheme: 'http', port: 0, publicPort: '', note: '', bind: '127.0.0.1' };
const siteGateway = createSiteOriginServer({ config: siteConfig });
const sitePort = await listen(siteGateway.server);
siteConfig.publicPort = sitePort;

// Local proxy endpoint (real handleWebProxy + WebSocket relay) used by the browser.
let proxyPort = 0;
const proxyServer = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://127.0.0.1:${proxyPort}`);
    if (url.pathname === '/feature-harness.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(HARNESS_HTML);
      return;
    }
    if (url.pathname === '/api/web') {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (!value || ['host', 'connection', 'proxy-authorization', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'x-warp-gateway-token'].includes(key.toLowerCase())) continue;
        headers.set(key, Array.isArray(value) ? value.join(', ') : String(value));
      }
      const request = new Request(url.href, { method: req.method, headers });
      const response = await handleWebProxy(request, {
        ip: '127.0.0.1',
        realtimeEndpoint: `ws://127.0.0.1:${proxyPort}/api/web/ws`
      });
      const outHeaders = {};
      response.headers.forEach((value, key) => { outHeaders[key] = value; });
      res.writeHead(response.status, outHeaders);
      if (!response.body) { res.end(); return; }
      const reader = response.body.getReader();
      res.on('error', () => {});
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (res.destroyed) break;
        if (!res.write(value)) await new Promise((resolve) => { res.once('drain', resolve); res.once('close', resolve); });
      }
      try { res.end(); } catch {}
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  } catch (error) {
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Server error: ' + error.message);
  }
});
proxyPort = await listen(proxyServer);
proxyServer.on('connection', (socket) => { socket.on('error', () => {}); });
proxyServer.on('clientError', (error, socket) => { try { socket.destroy(); } catch {} });
proxyServer.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});
  try {
    const url = new URL(req.url || '/', 'http://gateway.local');
    if (url.pathname !== '/api/web/ws') {
      rejectUpgrade(socket, 404, 'NOT_FOUND', 'WebSocket relay endpoint is /api/web/ws');
      return;
    }
    handleWebSocketUpgrade(req, socket, head, {
      validateTarget,
      tlsCa,
      openTunnel: (address, port) => new Promise((resolve, reject) => {
        const upstream = net.connect(wsUpstreamPort, '127.0.0.1', () => resolve(upstream));
        upstream.on('error', () => {});
        upstream.once('error', reject);
      }),
      limitConnections: () => true
    });
  } catch {
    rejectUpgrade(socket, 400, 'WS_UPGRADE_FAILED', 'Invalid WebSocket upgrade.');
  }
});

let browser;
try {
  browser = await chromium.launch({ headless: true });

  // ---------- Feature tests inside the real sandboxed proxy iframe ----------
  const context = await browser.newContext();
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(`http://127.0.0.1:${proxyPort}/feature-harness.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(200);
  const appFrame = page.frames().find((frame) => frame.url().includes('app.test'));
  assert.ok(appFrame, 'the proxied app iframe exists');
  try {
    await appFrame.waitForFunction(() => Array.isArray(window.__featureResults) && window.__featureResults.some((item) => item.name === 'done'), null, { timeout: 30000 });
  } catch (error) {
    console.error('Feature results at timeout:', JSON.stringify(await appFrame.evaluate(() => window.__featureResults).catch(() => 'unavailable')));
    console.error('Frames:', page.frames().map((frame) => frame.url()));
    console.error('Page errors:', pageErrors);
    throw error;
  }
  const results = {};
  for (const item of await appFrame.evaluate(() => window.__featureResults)) results[item.name] = item;
  await page.waitForFunction(() => Array.isArray(window.__featureResults) && window.__featureResults.some((item) => item.name === 'done'), null, { timeout: 5000 });
  const parentMessages = await page.evaluate(() => window.__featureResults);

  assert.ok(parentMessages.some((item) => item.name === 'done'), 'the sandboxed iframe can post feature results to the parent page');
  assert.equal(results.websocket.connected, true, 'WebSocket connects through the proxy shim: ' + JSON.stringify(results.websocket));
  assert.equal(results.websocket.echo, 'echo:hello-browser', 'WebSocket frames round-trip through the real relay and TLS upstream');
  assert.equal(results['websocket-binary'].connected, true, 'binary WebSocket connects: ' + JSON.stringify(results['websocket-binary']));
  assert.equal(results['websocket-binary'].binary, true, 'binary WebSocket echo stays binary');
  assert.deepEqual(results['websocket-binary'].bytes, [101, 99, 104, 111, 45, 98, 105, 110, 58, 1, 2, 3, 4, 5], 'binary WebSocket payload round-trips byte for byte');
  assert.equal(results['websocket-fail'].connected, false, 'a rejected upstream WebSocket does not open');
  assert.equal(results.worker.worker, true, 'Worker wrapper starts: ' + JSON.stringify(results.worker));
  assert.equal(results.worker.pong, true, 'worker message round-trips through the wrapper');
  assert.equal(results.worker.origin, 'https://app.test', 'worker sees the upstream origin through the location facade');
  assert.equal(results.worker.imported, true, 'importScripts inside a wrapped worker loads upstream JS: ' + JSON.stringify(results.worker));
  assert.equal(results.worker.fetched, 'worker-data-ok', 'fetch inside a wrapped worker reaches the upstream');
  assert.equal(results.wasm.wasm, true, 'WebAssembly instantiates in the sandboxed page: ' + JSON.stringify(results.wasm));
  assert.equal(results.wasm.sum, 5, 'WebAssembly export runs correctly');
  assert.equal(results.webgl.webgl, true, 'WebGL context is available: ' + JSON.stringify(results.webgl));
  assert.equal(results['websocket-fail'].failed, true);
  assert.ok(wsUpstream.state.names.includes('ws.test'), 'wss:// upstream TLS used SNI ws.test');
  assert.ok(wsUpstream.state.upgrades.some((u) => u.url === '/echo?room=7'), 'upstream received the mapped WebSocket path and query');
  assert.ok(wsUpstream.state.upgrades.some((u) => u.url === '/reject'), 'the rejection probe reached upstream');

  assert.equal(results.webrtc.dataChannel, true, 'WebRTC data channel opens and carries a message: ' + JSON.stringify(results.webrtc));
  assert.equal(results.webrtc.received, 'webrtc-hello');
  assert.equal(results.webrtc.userServerMerged, true, 'shim keeps page-provided ICE servers');
  assert.equal(results.webrtc.stunInjected, true, 'shim injects configured STUN servers');
  assert.equal(results.webrtc.turnInjected, true, 'shim injects configured TURN servers');
  assert.equal(results.webrtc.turnCredential, true, 'TURN REST credentials are injected for UDP relay');
  assert.ok(results.webrtc.iceUrls.includes('turn:turn.test:3478?transport=udp'));

  assert.equal(results.eme.clearKey, true, 'EME ClearKey requestMediaKeySystemAccess succeeds in the sandboxed iframe with encrypted-media permission: ' + JSON.stringify(results.eme));
  assert.equal(results.eme.clearKeySystem, 'org.w3.clearkey');
  assert.equal(typeof results.eme.widevine, 'boolean', 'EME reports honestly whether Widevine is available in this browser');

  assert.equal(results['shim-idempotence'].shim, true, 'shim marker is set');
  assert.equal(results['shim-idempotence'].shimFetched, true, 'shim source is served through the proxy');
  assert.equal(results['shim-idempotence'].idempotent, true, 'evaluating the shim twice does not double-wrap globals');
  assert.equal(results['shim-idempotence'].noGlobalToStringOverride, true, 'Function.prototype.toString is not globally spoofed');
  assert.equal(results['shim-idempotence'].parentDescriptorConfigurable, true, 'parent facade descriptor stays configurable and non-destructive');
  assert.equal(results['shim-idempotence'].shimCount, 1, 'only one shim script tag is injected');

  assert.equal(results['serviceworker-sandbox'].registered, false, 'service workers cannot register inside the sandboxed opaque-origin iframe');
  assert.match(results['serviceworker-sandbox'].error || '', /SecurityError|NotSupportedError|not available|opaque|origin/i);
  assert.deepEqual(pageErrors, [], 'no uncaught page errors in the feature iframe');
  await context.close();

  // ---------- Real service worker and cookie isolation on isolated site origins ----------
  const swContext = await browser.newContext();
  const swPage = await swContext.newPage();
  const swLabel = encodeSiteLabel('https://site.test/');
  const otherLabel = encodeSiteLabel('https://other.test/');
  const badswLabel = encodeSiteLabel('https://badsw.test/');
  const swOrigin = `http://${swLabel}.localhost:${sitePort}`;
  await swPage.goto(swOrigin + '/', { waitUntil: 'domcontentloaded' });
  await swPage.waitForFunction(() => Boolean(window.__swResult), null, { timeout: 15000 });
  let swResult = await swPage.evaluate(() => window.__swResult);
  assert.equal(swResult.ok, undefined);
  assert.equal(swResult.registered, true, 'service worker registers on the isolated site origin: ' + JSON.stringify(swResult));
  assert.equal(swResult.controller, true, 'service worker controls the page');
  assert.ok(swResult.scope.startsWith(swOrigin + '/'), 'service worker scope is the isolated site origin');
  assert.equal(swResult.swBody, 'sw-controlled-response', 'fetch is served by the active service worker');
  assert.equal(swResult.swHeader, 'service-worker');
  assert.match(swResult.whoCookie, /(?:^|;\s*)sid=sw-login(?:;|$)/, 'native cookie from upstream Set-Cookie is forwarded back upstream');
  assert.match(swResult.whoCookie, /(?:^|;\s*)theme=light(?:;|$)/);

  // Reload: the service worker still controls the page and the native cookie persists.
  await swPage.reload({ waitUntil: 'domcontentloaded' });
  await swPage.waitForFunction(() => Boolean(window.__swResult), null, { timeout: 15000 });
  swResult = await swPage.evaluate(() => window.__swResult);
  assert.equal(swResult.registered, true);
  assert.equal(swResult.controller, true, 'service worker still controls the page after reload');
  assert.equal(swResult.swBody, 'sw-controlled-response', 'service worker still intercepts fetch after reload');
  assert.match(swResult.whoCookie, /(?:^|;\s*)sid=sw-login(?:;|$)/, 'native cookie persists across reload');

  // Cookies are isolated per isolated site origin: another host never receives site.test cookies.
  const otherPage = await swContext.newPage();
  await otherPage.goto(`http://${otherLabel}.localhost:${sitePort}/api/whoami`, { waitUntil: 'domcontentloaded' });
  const otherBody = await otherPage.evaluate(() => document.body.innerText);
  const otherJson = JSON.parse(otherBody);
  assert.equal(otherJson.cookie.includes('sid=sw-login'), false, 'native cookies do not leak to another isolated site origin');
  assert.equal(otherJson.cookie.includes('theme=light'), false);

  // Service-worker registration failure (404 script) is reported honestly, not simulated.
  const badswPage = await swContext.newPage();
  await badswPage.goto(`http://${badswLabel}.localhost:${sitePort}/`, { waitUntil: 'domcontentloaded' });
  await badswPage.waitForFunction(() => Boolean(window.__swResult), null, { timeout: 15000 });
  const badswResult = await badswPage.evaluate(() => window.__swResult);
  assert.equal(badswResult.registered, false, 'a missing service-worker script fails registration');
  assert.ok(badswResult.error, 'the registration failure is reported');
  await swContext.close();

  assert.equal(seenWarnings.length, 0, 'no unexpected upstream paths were requested: ' + seenWarnings.join(', '));
  console.log(`Web Proxy 12.0 real-browser feature tests passed: WebSocket wss relay (${wsUpstream.state.upgrades.length} upstream upgrades), WebRTC data channel with STUN/TURN injection, EME ClearKey passthrough, sandbox service-worker restriction, real site-origin service worker install/control/reload, native cookie persistence and isolation, and service-worker 404 failure.`);
} finally {
  try { if (browser) await browser.close(); } catch {}
  await closeServer(proxyServer);
  await closeServer(siteGateway.server);
  await closeServer(wsUpstream.server);
  __setTransportForTests(null);
  __setDnsLookupForTests(null);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
}
