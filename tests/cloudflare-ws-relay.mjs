import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseWssTarget, verifyRelayTicket, normaliseHost } from '../cloudflare/ws-relay/src/index.js';

const secret = 'unit-test-session-secret-at-least-32-chars';
const now = 1800000000;
function ticket(host, expires = now + 120, key = secret) {
  const payload = 'cm-ws-v1|' + host + '|' + expires;
  return expires + '.' + createHmac('sha256', key).update(payload).digest('base64url');
}

assert.equal(normaliseHost('Example.COM.'), 'example.com');
assert.equal(normaliseHost('127.0.0.1'), '');
assert.equal(normaliseHost('localhost'), '');
assert.equal(normaliseHost('internal.example'), '');

assert.equal(parseWssTarget('wss://example.com/socket', 'example.com')?.href, 'https://example.com/socket');
assert.equal(parseWssTarget('wss://socket.example.com/socket', 'example.com'), null);
assert.equal(parseWssTarget('ws://example.com/socket', 'example.com'), null);
assert.equal(parseWssTarget('wss://127.0.0.1/socket', '127.0.0.1'), null);
assert.equal(parseWssTarget('wss://example.com:8443/socket', 'example.com'), null);
assert.equal(parseWssTarget('wss://user:pass@example.com/socket', 'example.com'), null);
assert.equal(parseWssTarget('wss://example.com/socket#fragment', 'example.com'), null);

assert.equal(await verifyRelayTicket(ticket('example.com'), 'example.com', secret, now), true);
assert.equal(await verifyRelayTicket(ticket('example.com'), 'other.example', secret, now), false);
assert.equal(await verifyRelayTicket(ticket('example.com', now - 1), 'example.com', secret, now), false);
assert.equal(await verifyRelayTicket(ticket('example.com', now + 120, 'different-secret-value'), 'example.com', secret, now), false);
assert.equal(await verifyRelayTicket('malformed', 'example.com', secret, now), false);
assert.equal(await verifyRelayTicket(ticket('example.com'), 'example.com', '', now), false);

const [hzIndex, hzWorker, komaIndex, packageJson, proxyMin] = await Promise.all([
  readFile(new URL('../games/hz-os/index.html', import.meta.url), 'utf8'),
  readFile(new URL('../games/hz-os/sw.js', import.meta.url), 'utf8'),
  readFile(new URL('../games/koma/index.html', import.meta.url), 'utf8'),
  readFile(new URL('../package.json', import.meta.url), 'utf8'),
  readFile(new URL('../proxy/app.min.js', import.meta.url), 'utf8'),
]);
assert.match(hzIndex, /navigator\.serviceWorker\.register\('\.\/sw\.js'/);
assert.match(hzWorker, /hz-os-shell-v0\.1\.1/);
assert.match(komaIndex, /navigator\.serviceWorker\.register\('\.\/service-worker\.js'/);
assert.match(packageJson, /cloudflare-ws-relay\.mjs/);
assert.match(proxyMin, /App Service Workers/);
assert.match(proxyMin, /external proxy restricted/);

console.log('Cloudflare WebSocket relay auth/target and first-party service-worker tests passed.');
