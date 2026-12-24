import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Offline tests for the Anix modular provider registry and URL validation.
const source = readFileSync(new URL('../games/anix/providers.js', import.meta.url), 'utf8');
const created = [];
const windowObj = {};
const document = {
  createElement(tag) {
    const el = {
      tagName: String(tag).toUpperCase(),
      className: '',
      title: '',
      attributes: {},
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; }
    };
    created.push(el);
    return el;
  }
};
const context = vm.createContext({ window: windowObj, document, console, URL });
vm.runInContext(source, context, { filename: 'providers.js' });
const P = windowObj.AnixProviders;
assert.ok(P, 'AnixProviders is exposed');
assert.deepEqual(Object.keys(P).sort(), ['all', 'buildArchiveFileUrl', 'createEmbedFrame', 'embedProviders', 'get', 'getInvalidConfigs', 'register', 'resetConfigCache', 'resolveEmbed', 'validateArchiveFileUrl', 'validateDrivePreviewUrl', 'validateDriveStreamUrl', 'validateUrl'].sort());

const hosts = ['licensed.example.com'];
assert.equal(P.validateUrl('https://licensed.example.com/embed/1', hosts, 'Licensed'), 'https://licensed.example.com/embed/1');
assert.equal(P.validateUrl('https://sub.licensed.example.com/embed/1', hosts, 'Licensed'), 'https://sub.licensed.example.com/embed/1');
for (const [bad, label] of [
  ['http://licensed.example.com/embed/1', 'https'],
  ['javascript:alert(1)', 'https'],
  ['https://user:pass@licensed.example.com/embed/1', 'credentials'],
  ['https://evil.example/embed/1', 'approved host'],
  ['https://licensed.example.com.evil.example/embed/1', 'approved host'],
  ['https://127.0.0.1/embed/1', 'bare IP'],
  ['https://localhost/embed/1', 'local address'],
  ['https://[::1]/embed/1', 'bare IP'],
  ['https://metadata.google.internal/embed/1', 'bare IP']
]) {
  assert.throws(() => P.validateUrl(bad, hosts, 'Licensed'), /./, `${label}: ${bad} must be rejected`);
  assert.throws(() => P.validateUrl(bad, hosts, 'Licensed'), /HTTPS|credentials|approved host|bare IP|local address|invalid URL/i);
}

// Built-in adapter validators
assert.equal(P.validateArchiveFileUrl('https://archive.org/download/demo/file.mp4'), 'https://archive.org/download/demo/file.mp4');
assert.throws(() => P.validateArchiveFileUrl('https://evil.example/download/demo/file.mp4'));
assert.throws(() => P.validateArchiveFileUrl('https://archive.org/details/demo'));
assert.throws(() => P.validateArchiveFileUrl('http://archive.org/download/demo/file.mp4'));
assert.equal(P.buildArchiveFileUrl('demo', 'file name.mp4'), 'https://archive.org/download/demo/file%20name.mp4');
assert.throws(() => P.buildArchiveFileUrl('demo', '../../etc'));
const stream = P.validateDriveStreamUrl('https://www.googleapis.com/drive/v3/files/abc?alt=media');
assert.match(stream, /^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/abc\?alt=media/);
assert.throws(() => P.validateDriveStreamUrl('https://evil.example/drive/v3/files/abc'));
assert.throws(() => P.validateDriveStreamUrl('https://www.googleapis.com/upload/drive/v3/files/abc'));
assert.equal(P.validateDrivePreviewUrl('https://drive.google.com/file/d/abc/preview'), 'https://drive.google.com/file/d/abc/preview');
assert.throws(() => P.validateDrivePreviewUrl('https://drive.google.com.evil.example/file/d/abc/preview'));

// Embed configuration validation
windowObj.ANIX_PROVIDER_CONFIG = {
  embedProviders: [
    { id: 'disabled-one', name: 'Disabled', enabled: false, hosts: ['licensed.example.com'], resolve: () => 'https://licensed.example.com/x' },
    { id: 'good-one', name: 'Good One', enabled: true, hosts: ['licensed.example.com'], licenceNote: 'Test licence', resolve: ({ film }) => `https://licensed.example.com/embed/${film.id}` },
    { id: 'wildcard', name: 'Wildcard', enabled: true, hosts: ['*'], resolve: () => 'https://licensed.example.com/x' },
    { id: 'localhost', name: 'Localhost', enabled: true, hosts: ['localhost'], resolve: () => 'https://licensed.example.com/x' },
    { id: 'no-resolver', name: 'No resolver', enabled: true, hosts: ['licensed.example.com'] },
    { id: 'http-only', name: 'HTTP only', enabled: true, hosts: ['licensed.example.com'], resolve: () => 'http://licensed.example.com/x' },
    { id: 'unapproved-runtime', name: 'Unapproved runtime', enabled: true, hosts: ['licensed.example.com'], resolve: () => 'https://evil.example/x' },
    { id: 'good-one', name: 'Duplicate', enabled: true, hosts: ['licensed.example.com'], resolve: () => 'https://licensed.example.com/x' }
  ]
};
P.resetConfigCache();
const embeds = P.embedProviders();
assert.equal(embeds.length, 3, 'only enabled entries with valid hosts/config are registered');
const ids = embeds.map((p) => p.id);
assert.ok(ids.includes('embed-good-one'));
assert.ok(ids.includes('embed-http-only'), 'configuration loads; runtime URL validation rejects http');
assert.ok(ids.includes('embed-unapproved-runtime'), 'configuration loads; runtime URL validation rejects bad host');
assert.ok(!ids.includes('embed-wildcard') && !ids.includes('embed-localhost') && !ids.includes('embed-no-resolver'));
const invalidReasons = P.getInvalidConfigs().map((x) => x.reason).join(' | ');
assert.match(invalidReasons, /no valid https host for wildcard/);
assert.match(invalidReasons, /no valid https host for localhost/);
assert.match(invalidReasons, /missing resolve\/buildUrl\/urlTemplate for no-resolver/);
assert.match(invalidReasons, /duplicate id good-one/);

const film = { id: 'demo-film', title: 'Demo Film' };
const good = embeds.find((p) => p.id === 'embed-good-one');
assert.equal(P.resolveEmbed(good, film), 'https://licensed.example.com/embed/demo-film');
assert.equal(P.resolveEmbed('embed-good-one', film), 'https://licensed.example.com/embed/demo-film');
assert.equal(P.resolveEmbed(embeds.find((p) => p.id === 'embed-http-only'), film), null, 'http embed URL is rejected');
assert.equal(P.resolveEmbed(embeds.find((p) => p.id === 'embed-unapproved-runtime'), film), null, 'unapproved host URL is rejected');
assert.equal(P.resolveEmbed('embed-disabled-one', film), null, 'disabled provider is not registered');
assert.equal(P.resolveEmbed('embed-wildcard', film), null);

const frame = P.createEmbedFrame(good, film, { title: 'Good One player' });
assert.equal(frame.tagName, 'IFRAME');
assert.equal(frame.src, 'https://licensed.example.com/embed/demo-film');
assert.equal(frame.title, 'Good One player');
assert.equal(frame.getAttribute('sandbox'), 'allow-scripts allow-forms allow-presentation allow-popups allow-popups-to-escape-sandbox');
assert.ok(!frame.getAttribute('sandbox').includes('allow-same-origin'), 'embed sandbox must not grant same-origin access');
assert.equal(frame.getAttribute('allow'), 'autoplay; fullscreen; encrypted-media; picture-in-picture');
assert.equal(frame.getAttribute('referrerpolicy'), 'no-referrer');
assert.throws(() => P.createEmbedFrame(embeds.find((p) => p.id === 'embed-http-only'), film));
assert.throws(() => P.createEmbedFrame({ id: 'embed-fake', name: 'Fake', kind: 'embed' }, film));
assert.equal(created.length, 1, 'a rejected provider must not create an iframe element');

// Wasm/script injection-ish template resolver still validated on output
windowObj.ANIX_PROVIDER_CONFIG = {
  embedProviders: [{ id: 'template', name: 'Template', enabled: true, hosts: ['licensed.example.com'], urlTemplate: 'https://licensed.example.com/embed/{id}?title={title}' }]
};
P.resetConfigCache();
const tpl = P.embedProviders()[0];
assert.equal(P.resolveEmbed(tpl, { id: 'a/b', title: 'Hello World & More' }), 'https://licensed.example.com/embed/a%2Fb?title=Hello%20World%20%26%20More');

P.resetConfigCache();
windowObj.ANIX_PROVIDER_CONFIG = { embedProviders: [] };
assert.equal(P.embedProviders().length, 0, 'default empty config registers no embeds');
console.log('Anix provider smoke tests passed: adapter registry, URL/host validation, embed configuration errors, sandboxed iframe creation.');
