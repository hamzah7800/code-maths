// Static + structural smoke tests for the games hub, catalogue, original games, Koma and Anix.
// No dependencies. Run with: node tests/games-hub-smoke.mjs
import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const failures = [];
let passed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`ok   ${name}`); }
  else { failures.push(name); console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`); }
}
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => existsSync(path.join(ROOT, rel));

/* ---------- catalogue ---------- */
const catalogue = JSON.parse(read('games/catalogue.json'));
const sandbox = { window: {} };
vm.runInNewContext(read('games/catalogue.js'), sandbox, { filename: 'games/catalogue.js' });
const jsCategories = sandbox.window.GAME_CATEGORIES;
const jsEntries = sandbox.window.GAME_CATALOGUE;
check('catalogue.js exposes categories + entries', Array.isArray(jsCategories) && Array.isArray(jsEntries));
check('catalogue.js matches catalogue.json', JSON.stringify(jsEntries) === JSON.stringify(catalogue.entries) && JSON.stringify(jsCategories) === JSON.stringify(catalogue.categories));

const REQUIRED_CATEGORIES = ['Action', 'Adventure', 'Arcade', 'Racing', 'Sports', 'Puzzle', 'Strategy', 'Multiplayer', 'Platformer', 'Simulation', 'Casual'];
check('all 11 required categories exist', REQUIRED_CATEGORIES.every((c) => catalogue.categories.includes(c)), JSON.stringify(catalogue.categories));

const entries = catalogue.entries;
const ids = entries.map((e) => e.id);
check('catalogue ids are unique and non-empty', ids.every(Boolean) && new Set(ids).size === ids.length);
const kinds = entries.reduce((acc, e) => ((acc[e.kind] = (acc[e.kind] || 0) + 1), acc), {});
check('catalogue has 74 playable games, 3 apps, 25 external entries', kinds.game === 74 && kinds.app === 3 && kinds.external === 25, JSON.stringify(kinds));
check('HZ OS app entry and thumbnail are registered', entries.some((e) => e.id === 'hz-os' && e.kind === 'app' && e.url === 'games/hz-os/index.html' && e.thumbnail === 'games/thumbnails/hz-os.svg' && exists(e.url) && exists(e.thumbnail)));
const playable = entries.filter((e) => e.kind === 'game' && e.status === 'available');
check('exactly 74 available in-site games', playable.length === 74, String(playable.length));
const originals = entries.filter((e) => e.kind === 'game' && /^Original/.test(e.source));
const existing = entries.filter((e) => e.kind === 'game' && !/^Original/.test(e.source));
check('41 original games + 33 existing/github games', originals.length === 41 && existing.length === 33, `${originals.length} / ${existing.length}`);
const GITHUB_GAME_IDS = ['star-battle', 'classic-pool', 'chrome-dino', 'wordpluck', 'anti-pacman', 'bullet-hell', 'factorish', 'strider', 'gomoku', 'xonix', 'jezzball', 'pixel-leap', 'factors-game', 'javascript-racer', 'astray'];
check('all 15 GitHub games are catalogued with source, commit, license and SOURCE.md', GITHUB_GAME_IDS.every((id) => {
  const e = entries.find((x) => x.id === id);
  return e && e.kind === 'game' && e.status === 'available' && /^GitHub/.test(e.source) && /^[a-f0-9]{40}$/.test(e.commit || '') && e.repository && e.licence && exists(`games/${id}/SOURCE.md`) && exists(`games/${id}/index.html`);
}));
check('new GitHub games are MIT or Unlicense', GITHUB_GAME_IDS.every((id) => /^(MIT|Unlicense)/.test(entries.find((x) => x.id === id)?.licence || '')));
check('no duplicate URLs in catalogue', new Set(entries.map((e) => e.url)).size === entries.length);
check('all originals are MIT licensed', originals.every((e) => e.licence === 'MIT'));
check('all entries carry a source and licence', entries.every((e) => e.source && e.licence));

for (const e of entries) {
  if (e.kind !== 'external' && !exists(e.url)) check(`entry ${e.id} HTML file exists`, false, e.url);
  const isPlayable = e.kind === 'game' && e.status === 'available';
  if (isPlayable && !REQUIRED_CATEGORIES.includes(e.category)) check(`entry ${e.id} category valid`, false, e.category);
  if (e.kind !== 'game' && !e.category) check(`entry ${e.id} has a label category`, false, e.category);
  const tags = Array.isArray(e.tags) ? e.tags : [];
  if (isPlayable && !tags.some((t) => REQUIRED_CATEGORIES.includes(t) || t === e.category)) check(`entry ${e.id} filterable`, false, JSON.stringify(tags));
  if (isPlayable && !/^games\/[a-z0-9-]+\/index\.html$/.test(e.url)) check(`game ${e.id} URL is a local single-page path`, false, e.url);
  if (!exists(e.thumbnail) || !/<svg[\s>]/i.test(read(e.thumbnail))) check(`thumbnail ${e.id} is SVG`, false, e.thumbnail);
  if (e.kind === 'external' && !/^https?:\/\//.test(e.url)) check(`external ${e.id} URL absolute`, false, e.url);
}
check('every catalogue entry has a local thumbnail file', entries.every((e) => exists(e.thumbnail)));
check('broken external entries are marked unavailable', ['void', 'crossy-road-web', '1v1-lol'].every((id) => entries.find((e) => e.id === id)?.status === 'unavailable'));
check('new external entries point to absolute https URLs', ['hole-io', 'friday-night-funkin', 'rooftop-snipers', 'penalty-shooters-2', 'tiny-fishing'].every((id) => /^https:\/\//.test(entries.find((e) => e.id === id)?.url || '')));
check('street-fighter + tiktok marked external', ['street-fighter', 'tiktok'].every((id) => entries.find((e) => e.id === id)?.status === 'external'));

/* ---------- GitHub Pages publishing ---------- */
// GitHub Pages runs Jekyll by default, which hides every folder that starts with "_".
// The hub CSS and shared game kit live in games/_shared, so .nojekyll is required.
check('repository has .nojekyll so GitHub Pages publishes games/_shared', exists('.nojekyll'));
check('hub loads its shared stylesheets', read('index.html').includes('games/_shared/theme.css') && read('index.html').includes('games/_shared/hub.css'));

/* ---------- original games use the shared kit ---------- */
check('shared game kit exists', exists('games/_shared/kit.js'));
const kit = read('games/_shared/kit.js');
check('kit exposes GameKit.game + helpers', /GameKit/.test(kit) && /\.game\s*[:(=]|game\s*[:(]/.test(kit) && /\.rr\s*=\s*function|function\s+rr|rr\s*[:(]/.test(kit));
const kitBuffer = read('games/_shared/kit.js');
check('kit has no obvious remote dependency', !/https?:\/\/(?!www\.w3\.org)/.test(kitBuffer));
for (const g of originals) {
  const html = read(g.url);
  if (!/\.\.\/_shared\/kit\.js/.test(html) || !/GameKit\.game\s*\(/.test(html)) check(`original ${g.id} loads shared kit`, false);
  if (!/viewport/i.test(html)) check(`original ${g.id} is viewport responsive`, false);
}
check('all 41 original games load ../_shared/kit.js and call GameKit.game', originals.every((g) => /\.\.\/_shared\/kit\.js/.test(read(g.url)) && /GameKit\.game\s*\(/.test(read(g.url))));
check('original games licence note exists', exists('games/_shared/LICENSE') && /MIT License/.test(read('games/_shared/LICENSE')));

/* ---------- existing game repairs ---------- */
const parkour = read('games/advanced-parkour/index.html');
check('Sky Parkour 3D uses compatible three.js + PointerLockControls', /three@0\.128\.0\/build\/three\.min\.js/.test(parkour) && /three@0\.128\.0\/examples\/js\/controls\/PointerLockControls\.js/.test(parkour) && !/three@0\.160/.test(parkour));
const galaga = read('games/galaga/index.html');
check('Star Wing has canvas-drawn ships (no broken base64 sprites)', /drawPlayerShip/.test(galaga) && /drawEnemyShip/.test(galaga) && !/data:image\/png;base64/.test(galaga));
const classic2048 = read('games/2048/game.js');
check('2048 supports arrow-key and WASD controls', /addEventListener\('keydown'/.test(classic2048) && /ArrowLeft/.test(classic2048) && /ArrowDown/.test(classic2048));

/* ---------- hub ---------- */
const hub = read('index.html');
const hubScript = hub.match(/<script\s+type="module">([\s\S]*?)<\/script>/);
check('hub contains one inline module script', Boolean(hubScript));
if (hubScript) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'hub-syntax-'));
  try {
    const file = path.join(tmp, 'hub-module.mjs');
    writeFileSync(file, hubScript[1], 'utf8');
    let ok = true; let detail = '';
    try { execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }); }
    catch (err) { ok = false; detail = String(err.stderr || err.message).slice(0, 300); }
    check('hub inline module parses as valid ESM', ok, detail);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
const HUB_STRINGS = [
  'games/catalogue.js', 'auth.js', 'initAuth', 'loginWithWorker', 'logoutWorker', 'onAuthStateChange', 'isWorkerConfigured',
  'id="loginContainer"', 'id="loginForm"', 'id="username"', 'id="password"', 'id="loginSubmit"', 'id="error-message"',
  'id="userChip"', 'id="userNameLabel"', 'id="lockBtn"', 'id="gameSection"', 'id="brandReset"',
  'window.closeGamePlayer', 'cmhub.favourites.v1', 'cmhub.recent.v1', 'IntersectionObserver', "loading = 'lazy'"
];
for (const needle of HUB_STRINGS) if (!hub.includes(needle)) check(`hub keeps "${needle}"`, false);
check('hub keeps auth contract, shelves and lazy loading hooks', HUB_STRINGS.every((s) => hub.includes(s)));
check('hub loads the central routing policy and launches tabs without an iframe modal', hub.includes('games/_shared/routing.js') && exists('games/_shared/routing.js') && /function launchGame\(/.test(hub) && /window\.open\(destination, '_blank', 'noopener,noreferrer'\)/.test(hub) && /decideGameRoute/.test(hub) && !/<iframe/i.test(hub) && !hub.includes('id="playerModal"'));
const routingCtx = { location: { href: 'https://example.test/' }, URL };
vm.runInNewContext(read('games/_shared/routing.js'), routingCtx, { filename: 'games/_shared/routing.js' });
const routing = routingCtx.CMRouting;
check('central routing policy exports game and provider decisions', Boolean(routing && typeof routing.decideGameRoute === 'function' && typeof routing.providerRoute === 'function'));
if (routing) {
  const localRoute = routing.decideGameRoute(entries.find((e) => e.id === 'snake'), { baseUrl: 'https://example.test/' });
  check('local game routing stays local and direct', localRoute.mode === 'local' && localRoute.destination === 'https://example.test/games/snake/index.html' && localRoute.usesProxy === false);
  const sf = entries.find((e) => e.id === 'street-fighter');
  const sfRoute = routing.decideGameRoute(sf, { baseUrl: 'https://example.test/' });
  check('Street Fighter is the explicit direct exception with its preserved URL', sfRoute.mode === 'direct-exception' && sfRoute.directException === true && sfRoute.usesProxy === false && sfRoute.destination === 'https://gorgeous-brigadeiros-e5e250.netlify.app/' && sfRoute.playerUrl === '');
  const externals = entries.filter((e) => e.kind === 'external' && e.status !== 'unavailable');
  const nonSF = externals.filter((e) => e.id !== 'street-fighter');
  check('every other external game routes through the proxy player', nonSF.every((e) => {
    const r = routing.decideGameRoute(e, { baseUrl: 'https://example.test/' });
    return r.mode === 'proxy-player' && r.usesProxy === true && r.destination.startsWith('https://example.test/proxy/index.html?player=1&url=') && r.playerUrl === r.destination;
  }));
  check('Street Fighter URL cannot be proxied even under another id', routing.decideGameRoute({ id: 'other', name: 'Other', url: 'https://gorgeous-brigadeiros-e5e250.netlify.app/', kind: 'external', status: 'external' }, { baseUrl: 'https://example.test/' }).mode === 'direct-exception');
  check('routing policy rejects unavailable and non-http entries', routing.decideGameRoute({ id: 'x', name: 'X', url: 'https://example.test/', kind: 'external', status: 'unavailable' }).mode === 'unavailable' && routing.decideGameRoute({ id: 'y', name: 'Y', url: 'javascript:alert(1)', kind: 'external' }).mode !== 'proxy-player');
  const komaPolicy = routing.providerPolicy('koma');
  const anixPolicy = routing.providerPolicy('anix');
  check('Koma routing policy uses fixed-route /api/proxy for every configured source', komaPolicy && komaPolicy.endpointPath === '/api/proxy' && komaPolicy.usesWebProxyForProviders === false && ['mangadex', 'mangafire', 'onemanga', 'asura', 'mangakatana', 'mangaread', 'mangapill', 'comick', 'consumet'].every((id) => komaPolicy.providers[id] && /api\/proxy/.test(komaPolicy.providers[id].route)));
  check('Anix routing policy keeps metadata on /api/anix, availability on /api/web and playback direct', anixPolicy && anixPolicy.metadataPath === '/api/anix' && anixPolicy.availabilityProxyPath === '/api/web' && anixPolicy.playbackMode === 'direct-browser' && anixPolicy.usesWebProxyForPlayback === false && ['cinesrc', 'vidsrc-ir', 'vidsrc2-ru', 'vidsrc-sh'].every((id) => anixPolicy.providers[id] && anixPolicy.providers[id].playbackMode === 'direct-browser'));
  const komaApi = read('api/proxy.js');
  check('Koma frontend loads routing.js and shows route diagnostics', read('games/koma/index.html').includes('../_shared/routing.js') && read('games/koma/index.html').includes('CMRouting.providerRoute') && read('games/koma/index.html').includes('provider.requestedUrl') && read('games/koma/index.html').includes('provider.compatibility'));
  check('Koma API diagnostics expose route, upstream status, timing, cache, failure reason, compatibility and fixed-route policy', komaApi.includes('KOMA_DIAGNOSTIC_ROUTES') && komaApi.includes('routingPolicy') && komaApi.includes('apiWebUsedForProviders: false') && komaApi.includes('arbitraryUrlProxy: false') && komaApi.includes('responseTimeMs') && komaApi.includes('failureReason') && komaApi.includes('cacheResult') && komaApi.includes('compatibility') && komaApi.includes('upstreamStatus'));
  check('Anix provider diagnostics report route, proxy/upstream status, MIME, timing, cache and compatibility', read('games/anix/anix-backend.js').includes('requestedRoute') && read('games/anix/anix-backend.js').includes('mime:') && read('games/anix/anix-app.js').includes('compatibilityLabel') && read('games/anix/anix-app.js').includes('proxyStatus') && read('games/anix/anix-app.js').includes('failureReason'));
  check('hub has a proxy player route only for non-Street-Fighter external entries', hub.includes('route.mode === \'proxy-player\'') && hub.includes('route.mode === \'direct-exception\''));
}
check('hub ignores duplicate clicks while a launch is in flight', /LAUNCH_GUARD_MS/.test(hub) && /lastLaunch\.id === game\.id/.test(hub));
check('hub has no redundant Open in New Tab button', !/Open in New Tab/i.test(hub) && !hub.includes('id="playerOpenTab"') && !hub.includes('Open full page'));
check('hub has no inline secrets or API keys', !/(sk-[A-Za-z0-9]{16,}|api[_-]?key\s*[:=]\s*["'][A-Za-z0-9]{16,})/i.test(hub));
check('hub uses the lightweight shared stylesheet with dark blue glass palette', /href="games\/_shared\/hub\.css"/.test(hub) && /--bg-base:\s*var\(--cm-bg,\s*#07090f\)/.test(read('games/_shared/hub.css')) && !/class="liquid-canvas"/.test(hub));
check('auth.js exports expected contract', ['AUTH_WORKER_URL', 'initAuth', 'onAuthStateChange', 'loginWithWorker', 'logoutWorker', 'isWorkerConfigured'].every((s) => read('auth.js').includes(s)));

/* ---------- proxy and local dev config ---------- */
const proxyHtml = read('proxy/index.html');
const proxyInline = [...proxyHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
let proxyParseOk = true; let proxyParseErr = '';
try { new Function(proxyInline); } catch (e) { proxyParseOk = false; proxyParseErr = e.message; }
check('proxy inline script parses', proxyInline.length > 100 && proxyParseOk, proxyParseErr);
check('proxy inline script has no body close tag (Live Server injection safe)', !/<\/body/i.test(proxyInline));
check('proxy config exposes local backend URL for static dev servers', /localBackendUrl/.test(read('proxy/config.js')) && /localBackendUrl/.test(proxyHtml));
check('Koma loads API config with local dev base (Live Server compatible)', /src="\.\/config\.js"/.test(read('games/koma/index.html')) && /localApiBase/.test(read('games/koma/config.js')) && /komaLocalApiBase/.test(read('games/koma/index.html')));

/* ---------- Koma ---------- */
const koma = read('games/koma/index.html');
const KOMA_STRINGS = [
  'OFFICIAL_EXTERNAL_HOSTS', 'coverThumb:cleanCover',
  'async function validateMangaDexChapters', 'async function findMatchingMangaDexTitles', 'async function searchMangaBaka',
  'async function searchMangaUpdates', 'async function searchDirectSource', 'async function findAndFetchDirectSource', 'async function loadApiSources',
  'const MAX_READER_IMAGE_LOADS=3', 'readerWidth:760', 'id="readerSeek"', 'id="readerFullscreen"',
  'koma.v2.bookmarks', 'koma.v2.searches', 'id="genreFilter"', 'id="sortFilter"', 'id="resetFiltersBtn"', 'id="recentSearches"',
  'id="readerBookmark"', 'id="readerBookmarkJump"', 'id="readerBgSetting"', 'id="readerBrightnessSetting"', 'id="readerBrightnessOutput"',
  'id="heroResumeBtn"', 'id="searchClear"', 'id="apiSourcesList"', 'id="refreshApiSourcesBtn"'
];
for (const needle of KOMA_STRINGS) if (!koma.includes(needle)) check(`Koma keeps/contains "${needle}"`, false);
check('Koma keeps test contract strings and new discovery/bookmark/comfort controls', KOMA_STRINGS.every((s) => koma.includes(s)));
check('Koma removes the books and novels page', !koma.includes('Books & novels') && !koma.includes('id="page-books"') && !koma.includes('booksFullTextOnly'));
check('Koma searches MangaFire, 1Manga, Asura Scans, MangaKatana, MangaRead and MangaPill and reads their page manifests', koma.includes("searchDirectSource('mangafire'") && koma.includes("searchDirectSource('onemanga'") && koma.includes("searchDirectSource('asura'") && koma.includes("searchDirectSource('mangakatana'") && koma.includes("searchDirectSource('mangaread'") && koma.includes("searchDirectSource('mangapill'") && koma.includes("type:'source-search'") && koma.includes("type:'source-chapters'") && koma.includes("type:'source-chapter'") && koma.includes("type:'source-page'"));
check('Koma sends raw provider title IDs to direct-source chapter requests', koma.includes('function rawDirectSourceId(source,value)') && koma.includes('rawDirectSourceId(source,item?.sourceIds?.[source])') && koma.includes('rawDirectSourceId(source,match.providerId||match.id)'));
check('Koma reader HUD toggle flips the setting once', /function toggleReaderHud\(\)\{\s*state\.settings\.readerHud=state\.settings\.readerHud===false;\s*applySettings\(\);\s*\}/.test(koma));
check('Koma reveals a hidden reader HUD on any click or scroll', koma.includes("$('readerBody').addEventListener('click',()=>revealReaderHud())") && koma.includes("$('readerBody').addEventListener('scroll',()=>{if(state.settings.readerHud===false)revealReaderHud()},{passive:true})"));
check('Koma imports only CBZ/ZIP/CBR chapters', koma.includes('.cbz,.cbr,.zip,application/zip') && !koma.includes('pdf|epub|txt') && !koma.includes('data-book-read'));
check('Koma service worker keeps cache version koma-shell-v26 and caches config.js + routing.js without EPUB assets', /koma-shell-v26/.test(read('games/koma/service-worker.js')) && /config\.js/.test(read('games/koma/service-worker.js')) && /routing\.js/.test(read('games/koma/service-worker.js')) && !/vendor\/epub\.min\.js/.test(read('games/koma/service-worker.js')));
check('Koma never opens external websites from its reader or cards', !/window\.open|target="_blank"|data-book-open/.test(koma));
check('Koma disables Comick and uses challenge-free fallbacks by default', /comick:false/.test(koma) && !/type:'comick-search'|type:'comick-chapters'|type:'comick-chapter'/.test(koma) && /mangabaka-search/.test(koma) && /mangaupdates-search/.test(koma));
check('Koma does not load an EPUB reader', !/epub\.min\.js/.test(koma) && !/openAs:'epub'/.test(koma));
check('Koma keeps key-free frontend (no provider secrets)', !/(TENRAI_SERVER_KEYS|MAL_CLIENT_IDS|COMICK_COOKIE|CONSUMET_API_KEY)\s*[:=]\s*['"][^'"]+['"]/.test(koma));
const komaInline = [...koma.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.trim().length > 200);
let komaParseOk = true, komaParseErr = '';
for (const src of komaInline) { try { new vm.Script(src, { filename: 'koma-inline.js' }); } catch (e) { komaParseOk = false; komaParseErr = e.message; } }
check('Koma inline scripts parse', komaInline.length >= 1 && komaParseOk, komaParseErr);
const proxy = read('api/proxy.js');
check('AniList search API supports genre + sort options', /genre_in:\s*\$genres/.test(proxy) && /allowedGenres/.test(proxy) && /sortOptions/.test(proxy));

/* ---------- Anix (v2: TMDB metadata via server function + approved embed providers) ---------- */
const anix = read('games/anix/index.html');
const ANIX_FILES = ['providers-config.js', 'anix-backend.js', 'providers.js', 'anix-store.js', 'anix-metadata.js', 'anix-player.js', 'anix-app.js', 'anix.css'];
for (const file of ANIX_FILES) check(`Anix file ${file} exists`, exists('games/anix/' + file));
check('Anix TMDB server function exists', exists('netlify/functions/anix.mjs'));
const anixConfig = read('games/anix/providers-config.js');
const anixProviders = read('games/anix/providers.js');
const anixStore = read('games/anix/anix-store.js');
const anixMetadata = read('games/anix/anix-metadata.js');
const anixPlayer = read('games/anix/anix-player.js');
const anixApp = read('games/anix/anix-app.js');
const anixBackend = read('games/anix/anix-backend.js');
const anixFn = read('netlify/functions/anix.mjs');
const anixCss = read('games/anix/anix.css');
const ANIX_REQUIRED = [
  'Anix — Film &amp; TV Streamer', 'href="./anix.css"', 'id="viewRoot"', 'id="configBanner"', 'id="searchInput"', 'id="sidebar"',
  'class="mobile-nav"', 'id="playerOverlay"', 'id="playerMount"', 'id="playerClose"', 'id="playerFullscreenBtn"', 'id="sidebarBackdrop"',
  'id="toast"', 'data-nav="movies"', 'data-nav="tv"', 'data-nav="watchlist"', 'data-nav="favourites"', 'data-nav="continue"',
  'data-nav="history"', 'data-nav="providers"', 'name="viewport"'
];
for (const needle of ANIX_REQUIRED) if (!anix.includes(needle)) check(`Anix contains "${needle}"`, false);
check('Anix index provides the app shell, responsive navigation, search and player overlay', ANIX_REQUIRED.every((s) => anix.includes(s)));
const anixScripts = [...anix.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
check('Anix loads the central routing policy then only local script files in module order', JSON.stringify(anixScripts) === JSON.stringify(['../_shared/routing.js', './providers-config.js', './anix-backend.js', './providers.js', './anix-store.js', './anix-metadata.js', './anix-player.js', './anix-app.js']), JSON.stringify(anixScripts));
const anixInline = [...anix.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((src) => src.trim());
check('Anix index has no inline script', anixInline.length === 0);
check('Anix no longer loads TVMaze, Internet Archive, Google Drive or a native video element', !/tvmaze|archive\.org|drive\.js|playerVideo/i.test(anix) && !/<video\b/i.test(anix) && !anixScripts.some((src) => /drive\.js/.test(src)));
let anixParseOk = true, anixParseErr = '';
for (const file of ['providers-config.js', 'anix-backend.js', 'providers.js', 'anix-store.js', 'anix-metadata.js', 'anix-player.js', 'anix-app.js']) {
  try { new vm.Script(read('games/anix/' + file), { filename: file }); } catch (e) { anixParseOk = false; anixParseErr = file + ': ' + e.message; }
}
check('Anix frontend scripts parse', anixParseOk, anixParseErr);
check('Anix embed host allowlist is exactly CineSrc plus the three VidSrc mirrors', /allowedEmbedHosts:\s*\['cinesrc\.st',\s*'vidsrc\.ir',\s*'vidsrc2\.ru',\s*'vidsrc\.sh'\]/.test(anixConfig));
check('Anix ships four enabled embed providers (CineSrc primary, three VidSrc fallbacks)', ['cinesrc', 'vidsrc-ir', 'vidsrc2-ru', 'vidsrc-sh'].every((id) => new RegExp("id: '" + id + "'").test(anixConfig)) && (anixConfig.match(/kind: 'embed'/g) || []).length === 4 && anixConfig.includes("role: 'Primary'") && (anixConfig.match(/role: 'Fallback'/g) || []).length === 3);
const anixBannedEmbeds = ['vidlink', 'otakuvid', 'multiembed', 'vidsrc.pm', 'vidsrc.in', 'vidsrc.me', 'vidsrc.to', 'vidsrc.xyz', 'smashystream', '2embed', 'superembed', 'embed.su', 'vidsrc.net', 'vidsrc.cc', 'vidsrc.dev'];
const anixFrontend = [anix, anixConfig, anixProviders, anixStore, anixMetadata, anixPlayer, anixApp].join('\n');
check('Anix has no embed host outside the allowlist', !anixBannedEmbeds.some((host) => anixFrontend.toLowerCase().includes(host)));
check('Anix CineSrc URLs use https://cinesrc.st/embed, TV s/e params and documented options', anixConfig.includes("embedBase: 'https://cinesrc.st/embed'") && anixProviders.includes("var CINESRC_ORIGIN = 'https://cinesrc.st'") && anixProviders.includes("params.set('s', String(info.season))") && anixProviders.includes("params.set('e', String(info.episode))") && ['seek', 'autoplay', 'muted', 'color', 'controls', 'back', 'autonext', 'autoskip', 'prioritize', 'lastserver', 'quality', 'febbox', 'continueprompt'].every((name) => anixProviders.includes(name)));
check('Anix VidSrc URLs use the documented /embed/movie and /embed/tv paths', anixProviders.includes('function buildVidSrcUrl') && anixProviders.includes("if (info.type === 'tv') url += '/' + info.season + '/' + info.episode;") && anixConfig.includes("urlPattern: 'vidsrc'"));
check('Anix validates CineSrc postMessage origin, source, structure and command wrapper', anixProviders.includes("if (origin !== CINESRC_ORIGIN) return { valid: false, reason: 'origin' };") && anixPlayer.includes('if (event.source !== state.iframe.contentWindow) return;') && anixProviders.includes("return { type: 'cinesrc:command', command: command, args: out };") && anixPlayer.includes('contentWindow.postMessage(message, targetOrigin)') && anixProviders.includes('EXPECTED_ORIGIN: CINESRC_ORIGIN'));
const anixNextEpisodeSegment = anixPlayer.slice(anixPlayer.indexOf('function handleNextEpisode'), anixPlayer.indexOf('/* ---------------- CineSrc commands'));
check('Anix handles every documented CineSrc event without remounting on internal next episode', ['cinesrc:ready', 'cinesrc:play', 'cinesrc:pause', 'cinesrc:loadedmetadata', 'cinesrc:timeupdate', 'cinesrc:seeking', 'cinesrc:seeked', 'cinesrc:ended', 'cinesrc:volumechange', 'cinesrc:ratechange', 'cinesrc:nextepisode', 'cinesrc:skipintro', 'cinesrc:sourceused', 'cinesrc:close', 'cinesrc:error', 'cinesrc:response'].every((name) => anixProviders.includes("'" + name + "'")) && anixNextEpisodeSegment.length > 50 && !/mountProvider|removeIframe|\.src\s*=|createElement\('iframe'/.test(anixNextEpisodeSegment));
check('Anix mounts exactly one lazy iframe at a time and cleans listeners', anixPlayer.includes("frame.setAttribute('loading', 'lazy')") && anixPlayer.includes('function removeIframe()') && anixPlayer.includes('function detachMessageListener()') && (anixPlayer.match(/createElement\('iframe'\)/g) || []).length === 1);
check('Anix stores library data in IndexedDB with legacy migration and rollback', anixStore.includes("DB_NAME = 'anix.v2.db'") && ['meta', 'watchlist', 'favourites', 'progress', 'history'].every((name) => anixStore.includes("'" + name + "'")) && anixStore.includes('function migrateLegacy()') && anixStore.includes('function rollbackLegacyMigration()') && ['anix.v1.favourites', 'anix.v1.history', 'anix.v1.progress'].every((key) => anixStore.includes(key)));
check('Anix frontend never holds TMDB credentials or API keys', !/api_key|bearer\s+[A-Za-z0-9._-]{8,}/i.test(anixMetadata) && !/(TMDB_API_KEY|TMDB_ACCESS_TOKEN)\s*[:=]\s*['"][^'"]+['"]/.test(anixFrontend) && !/(sk-[A-Za-z0-9]{16,}|[a-f0-9]{32})/.test(anixMetadata));
check('Anix TMDB server function reads env secrets and uses a fixed TMDB base', /process\.env/.test(anixFn) && anixFn.includes('TMDB_API_KEY') && anixFn.includes('TMDB_ACCESS_TOKEN') && anixFn.includes("export const TMDB_BASE = 'https://api.themoviedb.org/3'") && anixFn.includes("code: 'TMDB_NOT_CONFIGURED'") && anixFn.includes('export default async function handler') && anixFn.includes('export function buildUpstreamRequest'));
check('Anix keeps metadata separate from playback providers', !/cinesrc|vidsrc/i.test(anixMetadata) && !/themoviedb\.org/i.test(anixConfig) && anixConfig.includes("remoteApiBase: 'https://koma-reader-hz.netlify.app/api/anix'") && anixConfig.includes('allowedEmbedHosts'));
check('Anix uses lazy images, reduced-motion support and responsive CSS', anixApp.includes('loading="lazy"') && anixCss.includes('prefers-reduced-motion') && /@media \(max-width:\s*600px\)/.test(anixCss) && anix.includes('class="mobile-nav"'));
check('Anix shows setup, error, empty and fallback states in the UI', ['TMDB metadata is not configured', 'Metadata could not load', 'Play on ', 'Playback sources', 'Recommended titles', 'Continue watching', 'Search movies and TV shows'].every((text) => anix.includes(text) || anixApp.includes(text) || anixFn.includes(text)));
check('Anix backend config centralises the Netlify backend, /api/anix and /api/web', anixBackend.includes("REMOTE_BACKEND_ORIGIN = 'https://koma-reader-hz.netlify.app'") && anixBackend.includes("API_ANIX_PATH = '/api/anix'") && anixBackend.includes("API_WEB_PATH = '/api/web'") && anixBackend.includes('function resolveBackendOrigin()') && anixBackend.includes('function resolveWebProxyBase()') && anixBackend.includes('function fetchJson(') && anixMetadata.includes('AnixBackend') && !anixBackend.includes('TMDB_ACCESS_TOKEN') && !anixBackend.includes('TMDB_API_KEY'));
check('Anix red design system uses the required palette', ['--bg:#090909', '--bg-2:#111111', '--surface:#181818', '--accent:#e50914', '--accent-2:#ff3038', '--text:#ffffff', '--muted:#a1a1aa'].every((token) => anixCss.includes(token)) && !/#1e2748|#0b0d12|#151922/.test(anixCss));
check('Anix store upgrades safely and adds ratings + search history', anixStore.includes('DB_VERSION = 2') && anixStore.includes("'ratings'") && anixStore.includes('function setRating(') && anixStore.includes('function removeRating(') && anixStore.includes('function ratingsItems()') && anixStore.includes('function addSearchHistory(') && anixStore.includes('function clearSearchHistory(') && anixStore.includes('ratingsPreserved'));
check('Anix episode drawer has seasons, episode search/filter, progress, highlight and pagination', anix.includes('id="episodeDrawer"') && anix.includes('id="playerEpisodesBtn"') && anixApp.includes('function renderEpisodeDrawer()') && anixApp.includes('function loadDrawerSeason(') && anixApp.includes('drawer-play-episode') && anixApp.includes('id="episodeSeasonSelect"') && anixApp.includes('id="episodeSearch"') && anixApp.includes('id="episodeFilter"') && anixApp.includes('aria-current=') && anixApp.includes('EPISODE_PAGE_SIZE') && anixApp.includes('episode-show-more') && anixApp.includes('Now playing'));
check('Anix ratings UI separates TMDB ratings from personal ratings', anixApp.includes('TMDB rating') && anixApp.includes('Your rating') && anixApp.includes('data-action="set-rating"') && anixApp.includes('data-action="remove-rating"') && anixApp.includes('My ratings') && anixApp.includes('ratingFilter') && anixApp.includes('Not rated on TMDB yet'));
check('Anix diagnostics route and screen cover every required check', anixFn.includes("type === 'diagnostics'") && anixFn.includes('export async function runDiagnostics') && anixFn.includes('tmdbAuth') && anixFn.includes('tmdbSearch') && anixFn.includes('tmdbDetails') && anixApp.includes('data-action="run-diagnostics"') && ['Backend availability', 'Anix API availability', 'TMDB authentication', 'TMDB search', 'TMDB details', 'Provider configuration', 'Provider availability', 'Proxy connectivity'].every((text) => anixApp.includes(text)));
check('Anix provider health shows configured, working, unavailable and unsupported states', anixApp.includes('function checkProviderHealth(') && anixApp.includes('function blockedProviderIds()') && anixApp.includes('data-action="check-provider"') && anixApp.includes('Not checked') && anixApp.includes('Working') && anixApp.includes('Unavailable') && anixApp.includes('Unsupported') && anixPlayer.includes('blockedProviders') && anixPlayer.includes('state.blocked'));
check('Anix search has suggestions, history and pagination without extra requests', anix.includes('id="searchSuggestions"') && anixApp.includes('renderSearchSuggestions') && anixApp.includes('rememberSearch') && anixApp.includes('load-more-search') && anixApp.includes('never adds extra TMDB requests'));
check('Web proxy allowlist includes the approved Anix embed hosts for availability checks', ['cinesrc.st', 'vidsrc.ir', 'vidsrc2.ru', 'vidsrc.sh'].every((host) => read('netlify/functions/web.mjs').includes("'" + host + "'")) && read('netlify/functions/web.mjs').includes('X-Proxy-Error-Code'));

/* ---------- summary ---------- */
const total = passed + failures.length;
console.log(`\nGames hub smoke tests: ${passed}/${total} checks passed.`);
if (failures.length) {
  console.error('Failed checks:\n - ' + failures.join('\n - '));
  process.exit(1);
}
