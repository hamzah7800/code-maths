import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Offline tests for the Anix provider registry, embed URL allowlist, CineSrc
// URL/query builder, VidSrc URL builder and CineSrc postMessage protocol.
const configSource = readFileSync(new URL('../games/anix/providers-config.js', import.meta.url), 'utf8');
const providerSource = readFileSync(new URL('../games/anix/providers.js', import.meta.url), 'utf8');

function load() {
  const windowObj = { URL, URLSearchParams };
  const document = { createElement: () => { throw new Error('not needed'); } };
  const context = vm.createContext({ window: windowObj, document, console, URL, URLSearchParams });
  vm.runInContext(configSource, context, { filename: 'providers-config.js' });
  vm.runInContext(providerSource, context, { filename: 'providers.js' });
  return windowObj;
}

const windowObj = load();
const P = windowObj.AnixProviders;
assert.ok(P, 'AnixProviders is exposed');
const plain = (value) => JSON.parse(JSON.stringify(value));
const same = (actual, expected, message) => assert.deepEqual(plain(actual), plain(expected), message);

// ----- default configuration: allowlist + provider order -----
same(P.getAllowedHosts().slice().sort(), ['cinesrc.st', 'vidsrc.ir', 'vidsrc.sh', 'vidsrc2.ru']);
const embeds = P.embedProviders();
same(embeds.map((p) => p.id), ['cinesrc', 'vidsrc-ir', 'vidsrc2-ru', 'vidsrc-sh'], 'providers must be ordered by priority');
assert.equal(embeds[0].name, 'CineSrc');
assert.equal(embeds[0].role, 'Primary');
assert.equal(embeds[0].protocol, 'cinesrc');
assert.equal(embeds[0].origin, 'https://cinesrc.st');
for (const fallback of embeds.slice(1)) {
  assert.equal(fallback.role, 'Fallback');
  assert.equal(fallback.protocol, 'none', `${fallback.id} must not claim CineSrc postMessage support`);
  assert.equal(fallback.supports.postMessage, false);
}
same(Array.from(P.providersFor('movie')).map((p) => p.id), ['cinesrc', 'vidsrc-ir', 'vidsrc2-ru', 'vidsrc-sh']);
same(Array.from(P.providersFor('tv')).map((p) => p.id), ['cinesrc', 'vidsrc-ir', 'vidsrc2-ru', 'vidsrc-sh']);
assert.equal(P.getInvalidConfigs().length, 0);
assert.equal(P.embedProviders().length, 4, 'no extra providers are enabled by default');
assert.equal(P.providers().filter((p) => p.kind !== 'embed').length, 0, 'future providers stay disabled by default');

// ----- URL validation -----
const cinesrcHosts = ['cinesrc.st'];
assert.equal(P.validateUrl('https://cinesrc.st/embed/movie/1', cinesrcHosts, 'CineSrc'), 'https://cinesrc.st/embed/movie/1');
for (const [bad, pattern] of [
  ['http://cinesrc.st/embed/movie/1', /HTTPS/],
  ['javascript:alert(1)', /HTTPS|invalid URL/],
  ['https://user:pass@cinesrc.st/embed/movie/1', /credentials/],
  ['https://evil.example/embed/movie/1', /approved host/],
  ['https://cinesrc.st.evil.example/embed/movie/1', /approved host/],
  ['https://sub.cinesrc.st/embed/movie/1', /approved host/],
  ['https://127.0.0.1/embed/movie/1', /bare IP/],
  ['https://localhost/embed/movie/1', /local address/],
  ['https://[::1]/embed/movie/1', /bare IP|invalid URL/],
  ['https://cinesrc.st:8443/embed/movie/1', /port/],
  ['https://metadata.google.internal/embed/movie/1', /local address|bare IP/]
]) {
  assert.throws(() => P.validateUrl(bad, cinesrcHosts, 'CineSrc'), pattern, `must reject ${bad}`);
}
assert.equal(P.validateEmbedUrl('https://cinesrc.st/embed/movie/603', 'cinesrc'), 'https://cinesrc.st/embed/movie/603');
assert.throws(() => P.validateEmbedUrl('https://cinesrc.st/other/movie/603', 'cinesrc'), /must stay under/);
assert.throws(() => P.validateEmbedUrl('https://evil.example/embed/movie/603', 'cinesrc'), /approved host/);
assert.throws(() => P.validateEmbedUrl('https://vidsrc.ir/embed/movie/603', 'cinesrc'), /approved host/);
assert.throws(() => P.validateEmbedUrl('https://evil.example/embed/movie/603', 'nope'), /Unknown embed provider/);

// ----- CineSrc movie URL + customization parameters -----
const movieUrl = P.buildPlaybackUrl('cinesrc', { type: 'movie', tmdbId: 603 }, {
  seek: 15, autoplay: false, muted: true, color: '#E50914', controls: true, back: 'close',
  autonext: false, autoskip: true, prioritize: true, lastserver: 'server-2', t: 125,
  continueprompt: false, quality: '720', febbox: 'feb-token_123'
});
assert.ok(movieUrl.startsWith('https://cinesrc.st/embed/movie/603?'), movieUrl);
assert.ok(movieUrl.includes('color=%23e50914'), 'color must be URL-encoded hex: ' + movieUrl);
const movieParams = new URL(movieUrl).searchParams;
assert.equal(movieParams.get('seek'), '15');
assert.equal(movieParams.get('autoplay'), 'false');
assert.equal(movieParams.get('muted'), 'true');
assert.equal(movieParams.get('color'), '#e50914');
assert.equal(movieParams.get('controls'), 'true');
assert.equal(movieParams.get('back'), 'close');
assert.equal(movieParams.get('autonext'), 'false');
assert.equal(movieParams.get('autoskip'), 'true');
assert.equal(movieParams.get('prioritize'), 'true');
assert.equal(movieParams.get('lastserver'), 'server-2');
assert.equal(movieParams.get('t'), '125');
assert.equal(movieParams.get('continueprompt'), 'false');
assert.equal(movieParams.get('quality'), '720');
assert.equal(movieParams.get('febbox'), 'feb-token_123');
assert.ok(!movieParams.has('s') && !movieParams.has('e'), 'movie URLs must not include TV parameters');

// Defaults: only supported defaults are sent; t/continueprompt/lastserver/febbox are omitted.
const defaultMovieUrl = P.buildPlaybackUrl('cinesrc', { type: 'movie', tmdbId: '603' }, {});
assert.ok(defaultMovieUrl.startsWith('https://cinesrc.st/embed/movie/603?'), defaultMovieUrl);
const def = new URL(defaultMovieUrl).searchParams;
assert.equal(def.get('seek'), '10');
assert.equal(def.get('autoplay'), 'true');
assert.equal(def.get('muted'), 'false');
assert.equal(def.get('color'), '#e50914');
assert.equal(def.get('controls'), 'true');
assert.equal(def.get('back'), 'close');
assert.equal(def.get('autonext'), 'true');
assert.equal(def.get('autoskip'), 'false');
assert.equal(def.get('prioritize'), 'false');
assert.equal(def.get('quality'), '1080');
for (const omitted of ['t', 'continueprompt', 'lastserver', 'febbox', 's', 'e']) assert.ok(!def.has(omitted), `${omitted} should be omitted`);

// Clamping and sanitising.
const sanitized = P.buildPlaybackUrl('cinesrc', { type: 'movie', tmdbId: 603, resumeAt: 42 }, {
  seek: 500, autoplay: 'true', muted: '0', color: 'red', controls: 0, back: 'javascript:alert(1)',
  autonext: 'false', autoskip: 1, prioritize: 0, lastserver: 'bad server<script>', t: -5,
  continueprompt: 1, quality: '4k', febbox: ''
});
const sp = new URL(sanitized).searchParams;
assert.equal(sp.get('seek'), '99');
assert.equal(sp.get('color'), '#e50914');
assert.equal(sp.get('back'), 'close');
assert.equal(sp.get('controls'), 'false');
assert.equal(sp.get('muted'), 'false');
assert.equal(sp.get('quality'), '1080');
assert.equal(sp.get('t'), '42', 'media.resumeAt takes precedence over prefs.t');
assert.equal(sp.get('continueprompt'), 'true');
assert.ok(!sp.has('lastserver'), 'unsafe lastserver values are dropped');
assert.ok(!sp.has('febbox'), 'empty febbox is omitted');
assert.equal(new URL(P.buildPlaybackUrl('cinesrc', { type: 'movie', tmdbId: 1 }, { seek: 0 })).searchParams.get('seek'), '1');
assert.equal(new URL(P.buildPlaybackUrl('cinesrc', { type: 'movie', tmdbId: 1 }, { back: 'https://example.com/return' })).searchParams.get('back'), 'https://example.com/return');
assert.equal(new URL(P.buildPlaybackUrl('cinesrc', { type: 'movie', tmdbId: 1 }, { back: 'http://example.com/return' })).searchParams.get('back'), 'close');

// ----- CineSrc TV URL -----
const tvUrl = P.buildPlaybackUrl('cinesrc', { type: 'tv', tmdbId: 1399, season: 2, episode: 3, resumeAt: 300 }, { seek: 10, autoplay: true, muted: false, color: '#e50914', controls: true, back: 'close', autonext: true, autoskip: false, prioritize: true, lastserver: 'srv-a', continueprompt: true, quality: '1080' });
assert.ok(tvUrl.startsWith('https://cinesrc.st/embed/tv/1399?s=2&e=3&'), tvUrl);
const tvParams = new URL(tvUrl).searchParams;
assert.equal(tvParams.get('s'), '2');
assert.equal(tvParams.get('e'), '3');
assert.equal(tvParams.get('t'), '300');
assert.equal(tvParams.get('continueprompt'), 'true');
assert.equal(tvParams.get('lastserver'), 'srv-a');
assert.equal(tvParams.get('prioritize'), 'true');
assert.equal(new URL(P.buildPlaybackUrl('cinesrc', { type: 'tv', tmdbId: 1, season: 0, episode: 1 }, {})).searchParams.get('s'), '0', 'specials season 0 is valid');

// Invalid media is rejected.
assert.throws(() => P.buildPlaybackUrl('cinesrc', { type: 'movie', tmdbId: 'abc' }, {}), /TMDB id/);
assert.throws(() => P.buildPlaybackUrl('cinesrc', { type: 'tv', tmdbId: 1399, episode: 1 }, {}), /season/);
assert.throws(() => P.buildPlaybackUrl('cinesrc', { type: 'tv', tmdbId: 1399, season: 1 }, {}), /episode/);
assert.throws(() => P.buildPlaybackUrl('cinesrc', { type: 'anime', tmdbId: 1 }, {}), /Media type/);
assert.throws(() => P.buildPlaybackUrl('cinesrc', { type: 'tv', tmdbId: 1399, season: -1, episode: 1 }, {}), /season/);
assert.throws(() => P.buildPlaybackUrl('missing-provider', { type: 'movie', tmdbId: 1 }, {}), /Unknown/);

// ----- VidSrc mirrors: documented paths only, no invented query parameters -----
const prefs = { seek: 15, autoplay: false, color: '#00ff00', t: 50, quality: '720', febbox: 'x' };
assert.equal(P.buildPlaybackUrl('vidsrc-ir', { type: 'movie', tmdbId: 603 }, prefs), 'https://vidsrc.ir/embed/movie/603');
assert.equal(P.buildPlaybackUrl('vidsrc-ir', { type: 'tv', tmdbId: 1399, season: 1, episode: 2 }, prefs), 'https://vidsrc.ir/embed/tv/1399/1/2');
assert.equal(P.buildPlaybackUrl('vidsrc2-ru', { type: 'movie', tmdbId: 603 }, prefs), 'https://vidsrc2.ru/embed/movie/603');
assert.equal(P.buildPlaybackUrl('vidsrc2-ru', { type: 'tv', tmdbId: 1399, season: 4, episode: 5 }, prefs), 'https://vidsrc2.ru/embed/tv/1399/4/5');
assert.equal(P.buildPlaybackUrl('vidsrc-sh', { type: 'movie', tmdbId: 603 }, prefs), 'https://vidsrc.sh/embed/movie/603');
assert.equal(P.buildPlaybackUrl('vidsrc-sh', { type: 'tv', tmdbId: 1399, season: 1, episode: 1 }, prefs), 'https://vidsrc.sh/embed/tv/1399/1/1');
assert.throws(() => P.buildPlaybackUrl('vidsrc-ir', { type: 'tv', tmdbId: 1399, season: 1 }, {}), /episode/);

// ----- future/optional provider adapters via configuration -----
windowObj.ANIX_PROVIDER_CONFIG = {
  allowedEmbedHosts: ['cinesrc.st', 'vidsrc.ir'],
  allowedExtraHosts: ['www.youtube-nocookie.com', 'media.example.com'],
  embedProviders: [
    { id: 'cinesrc', name: 'CineSrc', kind: 'embed', enabled: true, priority: 1, hosts: ['cinesrc.st'], origin: 'https://cinesrc.st', embedBase: 'https://cinesrc.st/embed', urlPattern: 'cinesrc', protocol: 'cinesrc', supports: { movie: true, tv: true, postMessage: true } },
    { id: 'disabled-one', name: 'Disabled', kind: 'embed', enabled: false, hosts: ['vidsrc.ir'], embedBase: 'https://vidsrc.ir/embed', urlPattern: 'vidsrc' },
    { id: 'not-allowlisted', name: 'Evil', kind: 'embed', enabled: true, hosts: ['evil.example'], embedBase: 'https://evil.example/embed', urlPattern: 'vidsrc' },
    { id: 'wildcard', name: 'Wildcard', kind: 'embed', enabled: true, hosts: ['*'], embedBase: 'https://cinesrc.st/embed', urlPattern: 'vidsrc' },
    { id: 'badbase', name: 'Bad base', kind: 'embed', enabled: true, hosts: ['cinesrc.st'], embedBase: 'https://cinesrc.st/not-embed', urlPattern: 'vidsrc' },
    { id: 'unknown-kind', name: 'Unknown', kind: 'hologram', enabled: true, hosts: ['vidsrc.ir'] },
    { id: 'no-pattern', name: 'No pattern', kind: 'embed', enabled: true, hosts: ['vidsrc.ir'] }
  ],
  futureProviders: [
    { id: 'official-trailer', name: 'Official trailer', kind: 'trailer', enabled: true, priority: 20, hosts: ['www.youtube-nocookie.com'], urlTemplate: 'https://www.youtube-nocookie.com/embed/{key}?rel=0' },
    { id: 'self-hosted', name: 'Self-hosted media', kind: 'direct', enabled: true, priority: 30, hosts: ['media.example.com'], urlTemplate: 'https://media.example.com/{type}/{tmdbId}.mp4' },
    { id: 'disabled-trailer', name: 'Off', kind: 'trailer', enabled: false, hosts: ['www.youtube-nocookie.com'], urlTemplate: 'https://www.youtube-nocookie.com/embed/{key}' },
    { id: 'extra-not-allowed', name: 'Extra evil', kind: 'trailer', enabled: true, hosts: ['evil.example'], urlTemplate: 'https://evil.example/{key}' },
    { id: 'official-trailer', name: 'Duplicate', kind: 'trailer', enabled: true, hosts: ['www.youtube-nocookie.com'], urlTemplate: 'https://www.youtube-nocookie.com/embed/{key}' }
  ]
};
P.resetConfigCache();
same(Array.from(P.embedProviders()).map((p) => p.id), ['cinesrc'], 'only allowlisted enabled embed providers register');
const allProviders = P.providers();
same(Array.from(allProviders).map((p) => p.id).sort(), ['cinesrc', 'official-trailer', 'self-hosted']);
assert.equal(P.get('disabled-one'), null);
assert.equal(P.get('official-trailer').kind, 'trailer');
assert.equal(P.get('self-hosted').kind, 'direct');
const invalidReasons = P.getInvalidConfigs().map((entry) => entry.reason).join(' | ');
assert.match(invalidReasons, /host not in allowedEmbedHosts for not-allowlisted/);
assert.match(invalidReasons, /no valid https host for wildcard/);
assert.match(invalidReasons, /embedBase path must start with \/embed for badbase/);
assert.match(invalidReasons, /unknown kind for unknown-kind/);
assert.match(invalidReasons, /missing embedBase\/urlPattern\/resolve for no-pattern/);
assert.match(invalidReasons, /host not in allowedExtraHosts for extra-not-allowed/);
assert.match(invalidReasons, /duplicate id official-trailer/);
assert.equal(P.buildPlaybackUrl('official-trailer', { type: 'trailer', key: 'dQw4w9WgXcQ' }, {}), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0');
assert.equal(P.buildPlaybackUrl('self-hosted', { type: 'movie', tmdbId: 603 }, {}), 'https://media.example.com/movie/603.mp4');
assert.equal(P.buildPlaybackUrl('self-hosted', { type: 'tv', tmdbId: 1399, season: 1, episode: 2 }, {}), 'https://media.example.com/tv/1399.mp4');
assert.throws(() => P.buildPlaybackUrl('disabled-one', { type: 'movie', tmdbId: 1 }, {}), /Unknown/);

// A provider whose resolve() returns a non-allowlisted URL must be rejected.
windowObj.ANIX_PROVIDER_CONFIG = {
  allowedEmbedHosts: ['cinesrc.st'],
  allowedExtraHosts: [],
  embedProviders: [{ id: 'sneaky', name: 'Sneaky', kind: 'embed', enabled: true, hosts: ['cinesrc.st'], resolve: () => 'https://evil.example/embed/x' }]
};
P.resetConfigCache();
assert.throws(() => P.buildPlaybackUrl('sneaky', { type: 'movie', tmdbId: 1 }, {}), /approved host/);

// Restore default configuration for protocol tests.
windowObj.ANIX_PROVIDER_CONFIG = {
  allowedEmbedHosts: ['cinesrc.st', 'vidsrc.ir', 'vidsrc2.ru', 'vidsrc.sh'],
  allowedExtraHosts: [],
  embedProviders: [
    { id: 'cinesrc', name: 'CineSrc', role: 'Primary', kind: 'embed', enabled: true, priority: 1, hosts: ['cinesrc.st'], origin: 'https://cinesrc.st', embedBase: 'https://cinesrc.st/embed', urlPattern: 'cinesrc', protocol: 'cinesrc', supports: { movie: true, tv: true, postMessage: true, internalNavigation: true } }
  ],
  futureProviders: []
};
P.resetConfigCache();

// ----- CineSrc postMessage protocol: events -----
const proto = P.cinesrcProtocol;
assert.equal(proto.EXPECTED_ORIGIN, 'https://cinesrc.st');
for (const requiredEvent of ['cinesrc:ready', 'cinesrc:play', 'cinesrc:pause', 'cinesrc:loadedmetadata', 'cinesrc:timeupdate', 'cinesrc:seeking', 'cinesrc:seeked', 'cinesrc:ended', 'cinesrc:volumechange', 'cinesrc:ratechange', 'cinesrc:nextepisode', 'cinesrc:skipintro', 'cinesrc:sourceused', 'cinesrc:close', 'cinesrc:error', 'cinesrc:response']) {
  assert.ok(proto.EVENTS.includes(requiredEvent), `event list must include ${requiredEvent}`);
}
for (const requiredCommand of ['play', 'pause', 'seek', 'setVolume', 'setMuted', 'setPlaybackRate', 'getCurrentTime', 'getDuration', 'getVolume', 'getMuted', 'getPaused', 'getPlaybackRate']) {
  assert.ok(proto.COMMANDS.includes(requiredCommand), `command list must include ${requiredCommand}`);
}

const fakeSource = {};
const okEvents = [
  [{ type: 'cinesrc:ready' }, 'cinesrc:ready'],
  [{ type: 'cinesrc:play' }, 'cinesrc:play'],
  [{ type: 'cinesrc:pause' }, 'cinesrc:pause'],
  [{ type: 'cinesrc:ended' }, 'cinesrc:ended'],
  [{ type: 'cinesrc:close' }, 'cinesrc:close'],
  [{ type: 'cinesrc:loadedmetadata', duration: 3600 }, 'cinesrc:loadedmetadata'],
  [{ type: 'cinesrc:timeupdate', currentTime: 12.5, duration: 3600 }, 'cinesrc:timeupdate'],
  [{ type: 'cinesrc:seeking', currentTime: 40, duration: 3600 }, 'cinesrc:seeking'],
  [{ type: 'cinesrc:seeked', currentTime: 40, duration: 3600 }, 'cinesrc:seeked'],
  [{ type: 'cinesrc:volumechange', volume: 0.5, muted: false }, 'cinesrc:volumechange'],
  [{ type: 'cinesrc:ratechange', playbackRate: 1.5 }, 'cinesrc:ratechange'],
  [{ type: 'cinesrc:nextepisode', season: 1, episode: 2, internalNavigation: true, source: 'auto' }, 'cinesrc:nextepisode'],
  [{ type: 'cinesrc:nextepisode', season: 0, episode: 1, internalNavigation: false }, 'cinesrc:nextepisode'],
  [{ type: 'cinesrc:skipintro', time: 45 }, 'cinesrc:skipintro'],
  [{ type: 'cinesrc:sourceused', sourceId: 'server-3' }, 'cinesrc:sourceused'],
  [{ type: 'cinesrc:sourceused', sourceId: 7 }, 'cinesrc:sourceused'],
  [{ type: 'cinesrc:error', error: 'Stream not found' }, 'cinesrc:error'],
  [{ type: 'cinesrc:error', error: { message: 'Blocked' } }, 'cinesrc:error'],
  [{ type: 'cinesrc:response', command: 'getCurrentTime', result: 42.5 }, 'cinesrc:response']
];
for (const [data, type] of okEvents) {
  const parsed = proto.parseEvent('https://cinesrc.st', data, { source: fakeSource, expectedSource: fakeSource });
  assert.equal(parsed.valid, true, `${type} should be valid: ${JSON.stringify(parsed)}`);
  assert.equal(parsed.type, type);
}
assert.equal(proto.parseEvent('https://cinesrc.st', { type: 'cinesrc:timeupdate', currentTime: 10, duration: 50 }, {}).payload.currentTime, 10);
assert.equal(proto.parseEvent('https://cinesrc.st', { type: 'cinesrc:nextepisode', season: 2, episode: 4, internalNavigation: true, source: 'button' }, {}).payload.internalNavigation, true);
assert.equal(proto.parseEvent('https://cinesrc.st', { type: 'cinesrc:error', error: { message: 'Blocked' } }, {}).payload.error, 'Blocked');
assert.equal(proto.parseEvent('https://cinesrc.st', { type: 'cinesrc:sourceused', sourceId: 7 }, {}).payload.sourceId, '7');
assert.equal(proto.parseEvent('https://cinesrc.st', { type: 'cinesrc:response', command: 'getCurrentTime', result: 42.5 }, {}).payload.result, 42.5);

const badMessages = [
  ['https://evil.example', { type: 'cinesrc:ready' }, {}, 'origin'],
  ['http://cinesrc.st', { type: 'cinesrc:ready' }, {}, 'origin'],
  ['https://cinesrc.st.evil.example', { type: 'cinesrc:ready' }, {}, 'origin'],
  ['', { type: 'cinesrc:ready' }, {}, 'origin'],
  ['https://cinesrc.st', null, {}, 'data'],
  ['https://cinesrc.st', 'cinesrc:ready', {}, 'data'],
  ['https://cinesrc.st', [], {}, 'data'],
  ['https://cinesrc.st', { type: 'ready' }, {}, 'type'],
  ['https://cinesrc.st', { type: 'cinesrc:unknown' }, {}, 'unknown-event'],
  ['https://cinesrc.st', { type: 'cinesrc:timeupdate', currentTime: '10', duration: 50 }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:timeupdate', currentTime: -1, duration: 50 }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:timeupdate', currentTime: 10 }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:nextepisode', season: 1, episode: 2 }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:nextepisode', season: 1.5, episode: 2, internalNavigation: true }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:nextepisode', season: 1, episode: 0, internalNavigation: true }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:nextepisode', season: 1, episode: 2, internalNavigation: 'yes' }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:volumechange', volume: 2, muted: false }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:ratechange', playbackRate: 0 }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:skipintro', time: '5' }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:sourceused', sourceId: '' }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:error' }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:response', result: 1 }, {}, 'payload'],
  ['https://cinesrc.st', { type: 'cinesrc:ready' }, { source: fakeSource, expectedSource: {} }, 'source']
];
for (const [origin, data, opts, reason] of badMessages) {
  const parsed = proto.parseEvent(origin, data, opts);
  assert.equal(parsed.valid, false, `must reject ${JSON.stringify(data)} from ${origin}`);
  assert.equal(parsed.reason, reason, `reason for ${JSON.stringify(data)}: ${JSON.stringify(parsed)}`);
}
assert.equal(proto.parseEvent('https://cinesrc.st', { type: 'cinesrc:ready' }, { expectedOrigin: 'https://evil.example' }).valid, false, 'expectedOrigin can never be relaxed');

// ----- CineSrc postMessage protocol: commands -----
same(proto.buildCommand('play'), { type: 'cinesrc:command', command: 'play', args: [] });
same(proto.buildCommand('pause'), { type: 'cinesrc:command', command: 'pause', args: [] });
same(proto.buildCommand('seek', [12.345]), { type: 'cinesrc:command', command: 'seek', args: [12.35] });
same(proto.buildCommand('seek', [0]), { type: 'cinesrc:command', command: 'seek', args: [0] });
same(proto.buildCommand('setVolume', [2]), { type: 'cinesrc:command', command: 'setVolume', args: [1] });
same(proto.buildCommand('setVolume', [-1]), { type: 'cinesrc:command', command: 'setVolume', args: [0] });
same(proto.buildCommand('setVolume', [0.35]), { type: 'cinesrc:command', command: 'setVolume', args: [0.35] });
same(proto.buildCommand('setMuted', [true]), { type: 'cinesrc:command', command: 'setMuted', args: [true] });
same(proto.buildCommand('setMuted', [false]), { type: 'cinesrc:command', command: 'setMuted', args: [false] });
same(proto.buildCommand('setPlaybackRate', [5]), { type: 'cinesrc:command', command: 'setPlaybackRate', args: [2] });
same(proto.buildCommand('setPlaybackRate', [0.1]), { type: 'cinesrc:command', command: 'setPlaybackRate', args: [0.25] });
for (const getter of ['getCurrentTime', 'getDuration', 'getVolume', 'getMuted', 'getPaused', 'getPlaybackRate']) {
  same(proto.buildCommand(getter), { type: 'cinesrc:command', command: getter, args: [] });
}
for (const [command, args] of [
  ['seek'], ['seek', ['10']], ['seek', [-1]], ['seek', [1, 2]], ['setVolume'], ['setVolume', ['0.5']], ['setMuted'], ['setMuted', ['true']],
  ['setPlaybackRate'], ['setPlaybackRate', [0]], ['setPlaybackRate', ['1']], ['play', [1]], ['pause', [1]], ['getDuration', [1]], ['deleteEverything', []], ['', []]
]) {
  assert.throws(() => proto.buildCommand(command, args), /./, `must reject command ${command} with ${JSON.stringify(args)}`);
}

// Invalid provider config is ignored, never crashes the registry.
windowObj.ANIX_PROVIDER_CONFIG = { allowedEmbedHosts: ['cinesrc.st'], embedProviders: [{ id: 'UpperCase', name: 'Upper', enabled: true, hosts: ['cinesrc.st'], embedBase: 'https://cinesrc.st/embed', urlPattern: 'cinesrc' }] };
P.resetConfigCache();
assert.equal(P.embedProviders().length, 1, 'provider ids are normalised to lowercase');
assert.equal(P.embedProviders()[0].id, 'uppercase');

console.log('Anix provider smoke tests passed: allowlist, CineSrc/VidSrc URL builders, query parameters, future adapters, protocol events and commands.');
