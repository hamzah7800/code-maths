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
check('catalogue has 59 playable games, 2 apps, 25 external entries', kinds.game === 59 && kinds.app === 2 && kinds.external === 25, JSON.stringify(kinds));
const playable = entries.filter((e) => e.kind === 'game' && e.status === 'available');
check('exactly 59 available in-site games', playable.length === 59, String(playable.length));
const originals = entries.filter((e) => e.kind === 'game' && /^Original/.test(e.source));
const existing = entries.filter((e) => e.kind === 'game' && !/^Original/.test(e.source));
check('41 original games + 18 existing games', originals.length === 41 && existing.length === 18, `${originals.length} / ${existing.length}`);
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
check('hub opens every game in a new tab without an iframe modal', /function launchGame\(/.test(hub) && /window\.open\(destination, '_blank', 'noopener,noreferrer'\)/.test(hub) && !/<iframe/i.test(hub) && !hub.includes('id="playerModal"'));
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
check('Koma service worker keeps cache version koma-shell-v25 and caches config.js without EPUB assets', /koma-shell-v25/.test(read('games/koma/service-worker.js')) && /config\.js/.test(read('games/koma/service-worker.js')) && !/vendor\/epub\.min\.js/.test(read('games/koma/service-worker.js')));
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

/* ---------- Anix ---------- */
const anix = read('games/anix/index.html');
const ANIX_REQUIRED = [
  'Anix — Film &amp; TV Streamer', 'https://api.tvmaze.com', 'https://archive.org', '/advancedsearch.php', '/metadata/',
  '<video id="playerVideo"', 'anix.v1.favourites', 'anix.v1.progress', 'anix.v1.history', 'Metadata only',
  'Not integrated', 'Working', 'TVMaze', 'Internet Archive', 'watchlist', 'Continue watching', 'Recently viewed',
  'officialSite', 'loading="lazy"', 'prefers-reduced-motion'
];
for (const needle of ANIX_REQUIRED) if (!anix.includes(needle)) check(`Anix contains "${needle}"`, false);
check('Anix uses real keyless sources, native video and on-device lists', ANIX_REQUIRED.every((s) => anix.includes(s)));
const banned = ['vidlink', 'otakuvid', 'multiembed', 'vidsrc', 'vidsrc.pm', 'vidsrc.in', 'smashystream', '2embed', 'superembed'];
check('Anix has no unlicensed/iframe streaming embeds', !banned.some((b) => anix.toLowerCase().includes(b)) && !/<iframe/i.test(anix));
check('Anix has no inline secrets', !/(sk-[A-Za-z0-9]{16,}|api[_-]?key\s*[:=]\s*["'][A-Za-z0-9]{16,})/i.test(anix));
const anixInline = [...anix.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
let anixParseOk = true, anixParseErr = '';
for (const src of anixInline) { try { new vm.Script(src, { filename: 'anix-inline.js' }); } catch (e) { anixParseOk = false; anixParseErr = e.message; } }
check('Anix inline script parses', anixInline.length === 1 && anixParseOk, anixParseErr);
check('Anix filters out adult/exploitation results and requires a playable video format', /format:\(MPEG4/.test(anix) && /subject:exploitation/.test(anix));
check('Anix explains resume/start-over/progress model', /start over/i.test(anix) && /Resumed at/.test(anix) && /savePlayerProgress/.test(anix));

/* ---------- summary ---------- */
const total = passed + failures.length;
console.log(`\nGames hub smoke tests: ${passed}/${total} checks passed.`);
if (failures.length) {
  console.error('Failed checks:\n - ' + failures.join('\n - '));
  process.exit(1);
}
