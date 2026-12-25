'use strict';
// Real-browser smoke test for Anix using Playwright.
// - Serves the real site with proxy-server.mjs on a test port.
// - Mocks ONLY the remote services: /api/anix (TMDB data), image.tmdb.org,
//   cinesrc.st and the VidSrc mirrors. CineSrc posts the real documented events.
// Run with: node tests/anix-browser-smoke.cjs
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.ANIX_TEST_PORT) || 8798;
const BASE = `http://127.0.0.1:${PORT}`;
const PAGE_PATH = '/games/anix/index.html';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

const MATRIX = { id: 603, title: 'The Matrix', media_type: 'movie', poster_path: '/matrix.jpg', backdrop_path: '/matrix-bg.jpg', overview: 'A hacker learns the truth about his reality.', release_date: '1999-03-31', vote_average: 8.2, popularity: 90, genre_ids: [28, 878], adult: false };
const INCEPTION = { id: 27205, title: 'Inception', media_type: 'movie', poster_path: '/inception.jpg', backdrop_path: '/inception-bg.jpg', overview: 'A thief enters dreams to steal secrets.', release_date: '2010-07-16', vote_average: 8.4, popularity: 88, genre_ids: [28, 35], adult: false };
const INTERSTELLAR = { id: 157336, title: 'Interstellar', media_type: 'movie', poster_path: '/interstellar.jpg', backdrop_path: '/interstellar-bg.jpg', overview: 'Explorers travel through a wormhole.', release_date: '2014-11-05', vote_average: 8.4, popularity: 80, genre_ids: [18], adult: false };
const DUNE = { id: 438631, title: 'Dune', media_type: 'movie', poster_path: '/dune.jpg', backdrop_path: '/dune-bg.jpg', overview: 'A duke heir protects his desert planet.', release_date: '2021-09-15', vote_average: 8.0, popularity: 70, genre_ids: [878], adult: false };
const GOT = { id: 1399, name: 'Game of Thrones', media_type: 'tv', poster_path: '/got.jpg', backdrop_path: '/got-bg.jpg', overview: 'Noble families fight for control of Westeros.', first_air_date: '2011-04-17', vote_average: 8.4, popularity: 95, genre_ids: [18, 10765], adult: false };
const BB = { id: 1396, name: 'Breaking Bad', media_type: 'tv', poster_path: '/bb.jpg', backdrop_path: '/bb-bg.jpg', overview: 'A chemistry teacher turns to crime.', first_air_date: '2008-01-20', vote_average: 8.9, popularity: 85, genre_ids: [18], adult: false };
const MATRIX_SERIES = { id: 9999, name: 'Matrix: The Series', media_type: 'tv', poster_path: '/series.jpg', backdrop_path: null, overview: 'A series about the Matrix.', first_air_date: '2020-01-01', vote_average: 7.1, adult: false };
const UNRATED = { id: 777, title: 'Unrated Film', media_type: 'movie', poster_path: null, backdrop_path: null, overview: 'A film with no TMDB rating yet.', release_date: '2022-05-01', vote_average: 0, popularity: 10, genre_ids: [18], adult: false };
const LONG_SHOW = { id: 555, name: 'Long Show', media_type: 'tv', poster_path: null, backdrop_path: null, overview: 'A show with a large episode list.', first_air_date: '2020-01-01', vote_average: 7.5, popularity: 12, genre_ids: [18], adult: false };

function movieDetails(item) {
  return Object.assign({}, item, {
    runtime: 136,
    status: 'Released',
    tagline: 'Welcome to the real world.',
    genres: [{ id: 28, name: 'Action' }, { id: 878, name: 'Science Fiction' }],
    credits: {
      cast: [
        { id: 1, name: 'Keanu Reeves', character: 'Neo', profile_path: '/keanu.jpg', order: 0 },
        { id: 2, name: 'Carrie-Anne Moss', character: 'Trinity', profile_path: null, order: 1 }
      ],
      crew: [
        { id: 10, name: 'Lana Wachowski', job: 'Director', department: 'Directing', profile_path: '/lana.jpg' },
        { id: 11, name: 'Joel Silver', job: 'Producer', department: 'Production', profile_path: null }
      ]
    },
    videos: { results: [] },
    recommendations: { results: item.id === 603 ? [INCEPTION, INTERSTELLAR] : [MATRIX] },
    similar: { results: [] },
    vote_count: 24000
  });
}

const GOT_DETAILS = Object.assign({}, GOT, {
  number_of_seasons: 2,
  number_of_episodes: 3,
  status: 'Ended',
  tagline: 'Winter is coming.',
  episode_run_time: [60],
  last_air_date: '2019-05-19',
  networks: [{ name: 'HBO' }],
  created_by: [{ name: 'David Benioff' }, { name: 'D. B. Weiss' }],
  genres: [{ id: 18, name: 'Drama' }, { id: 10765, name: 'Sci-Fi & Fantasy' }],
  seasons: [
    { season_number: 0, name: 'Specials', episode_count: 0, air_date: null, poster_path: '/s0.jpg' },
    { season_number: 1, name: 'Season 1', episode_count: 2, air_date: '2011-04-17', poster_path: '/s1.jpg' },
    { season_number: 2, name: 'Season 2', episode_count: 1, air_date: '2012-04-01', poster_path: '/s2.jpg' }
  ],
  aggregate_credits: {
    cast: [
      { id: 5, name: 'Emilia Clarke', roles: [{ character: 'Daenerys Targaryen' }], profile_path: '/emilia.jpg' },
      { id: 6, name: 'Kit Harington', roles: [{ character: 'Jon Snow' }], profile_path: null }
    ]
  },
  credits: { crew: [{ id: 12, name: 'David Benioff', job: 'Producer', department: 'Production', profile_path: null }] },
  videos: { results: [] },
  recommendations: { results: [BB] },
  similar: { results: [] },
  vote_count: 22000
});
const BB_DETAILS = Object.assign({}, BB, {
  number_of_seasons: 1,
  number_of_episodes: 1,
  status: 'Ended',
  episode_run_time: [47],
  seasons: [{ season_number: 1, name: 'Season 1', episode_count: 1, air_date: '2008-01-20', poster_path: '/bb-s1.jpg' }],
  aggregate_credits: { cast: [{ id: 7, name: 'Bryan Cranston', roles: [{ character: 'Walter White' }], profile_path: null }] },
  credits: { crew: [] },
  videos: { results: [] },
  recommendations: { results: [GOT] },
  similar: { results: [] },
  first_air_date: '2008-01-20'
});
const UNRATED_DETAILS = Object.assign({}, movieDetails(UNRATED), { vote_average: 0, vote_count: 0 });
const LONG_DETAILS = Object.assign({}, LONG_SHOW, {
  number_of_seasons: 1,
  number_of_episodes: 45,
  status: 'Returning Series',
  episode_run_time: [42],
  seasons: [{ season_number: 1, name: 'Season 1', episode_count: 45, air_date: '2020-01-01', poster_path: null }],
  aggregate_credits: { cast: [] },
  credits: { crew: [] },
  videos: { results: [] },
  recommendations: { results: [] },
  similar: { results: [] },
  vote_count: 100
});
const LONG_EPISODES = {
  season_number: 1, name: 'Season 1', overview: 'A long season.', air_date: '2020-01-01', poster_path: null,
  episodes: Array.from({ length: 45 }, (_, index) => ({
    season_number: 1, episode_number: index + 1, name: 'Episode ' + (index + 1),
    overview: 'Description for episode ' + (index + 1) + '.', still_path: null, air_date: '2020-01-01', runtime: 42, vote_average: 7.4
  }))
};
const GOT_SEASONS = {
  0: { season_number: 0, name: 'Specials', overview: '', air_date: null, poster_path: '/s0.jpg', episodes: [] },
  1: {
    season_number: 1, name: 'Season 1', overview: 'The first season.', air_date: '2011-04-17', poster_path: '/s1.jpg',
    episodes: [
      { season_number: 1, episode_number: 1, name: 'Winter Is Coming', overview: 'Eddard Stark is torn between family and duty.', still_path: '/still1.jpg', air_date: '2011-04-17', runtime: 62, vote_average: 8.0 },
      { season_number: 1, episode_number: 2, name: 'The Kingsroad', overview: 'Bran wakes up and Jon heads north.', still_path: '/still2.jpg', air_date: '2011-04-24', runtime: 56, vote_average: 8.3 }
    ]
  },
  2: {
    season_number: 2, name: 'Season 2', overview: 'The second season.', air_date: '2012-04-01', poster_path: '/s2.jpg',
    episodes: [
      { season_number: 2, episode_number: 1, name: 'The North Remembers', overview: 'Tyrion arrives in King\'s Landing.', still_path: '/still3.jpg', air_date: '2012-04-01', runtime: 53, vote_average: 8.4 }
    ]
  }
};

function createTmdbMock() {
  const log = [];
  const state = { failMode: false, configured: true, diagnosticsChecks: null };
  function json(route, status, body) {
    return route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
  }
  function pageOf(results, page, totalPages) {
    return { page: Number(page) || 1, results, total_pages: totalPages || 1, total_results: results.length };
  }
  async function handle(route) {
    const url = new URL(route.request().url());
    const q = Object.fromEntries(url.searchParams.entries());
    log.push({ type: q.type || '', q: Object.assign({}, q) });
    if (state.failMode) return route.abort('failed');
    const type = q.type;
    if (type === 'health') return json(route, 200, { ok: true, service: 'Anix TMDB API', configured: state.configured, routes: ['health', 'diagnostics', 'genres', 'lists', 'list', 'search', 'discover', 'details', 'season', 'recommendations'] });
    if (type === 'diagnostics') {
      if (!state.configured) {
        const notConfigured = { ok: false, status: 0, code: 'TMDB_NOT_CONFIGURED', error: 'TMDB metadata is not configured on the server. Set TMDB_API_KEY or TMDB_ACCESS_TOKEN.' };
        return json(route, 200, { ok: true, service: 'Anix TMDB API', credentials: { configured: false, mode: 'none' }, checks: { tmdbAuth: notConfigured, tmdbSearch: notConfigured, tmdbDetails: notConfigured } });
      }
      const checks = state.diagnosticsChecks || {
        tmdbAuth: { ok: true, status: 200, imagesConfigured: true },
        tmdbSearch: { ok: true, status: 200, results: 2 },
        tmdbDetails: { ok: true, status: 200, id: 603, title: 'The Matrix' }
      };
      return json(route, 200, { ok: true, service: 'Anix TMDB API', credentials: { configured: true, mode: 'mock' }, checks });
    }
    if (!state.configured) return json(route, 503, { ok: false, error: 'TMDB metadata is not configured on the server. Set TMDB_API_KEY or TMDB_ACCESS_TOKEN.', code: 'TMDB_NOT_CONFIGURED' });
    const page = Number(q.page) || 1;
    if (type === 'genres') {
      return json(route, 200, { ok: true, movie: [{ id: 28, name: 'Action' }, { id: 35, name: 'Comedy' }, { id: 18, name: 'Drama' }, { id: 878, name: 'Science Fiction' }], tv: [{ id: 18, name: 'Drama' }, { id: 10765, name: 'Sci-Fi & Fantasy' }] });
    }
    if (type === 'lists') {
      return json(route, 200, {
        trending: pageOf([Object.assign({}, MATRIX, { media_type: 'movie' }), Object.assign({}, GOT, { media_type: 'tv' }), Object.assign({}, INCEPTION, { media_type: 'movie' }), Object.assign({}, BB, { media_type: 'tv' }), Object.assign({}, INTERSTELLAR, { media_type: 'movie' })]),
        popularMovies: pageOf([MATRIX, INCEPTION, INTERSTELLAR]),
        popularTv: pageOf([GOT, BB]),
        recentMovies: pageOf([DUNE, INTERSTELLAR, MATRIX]),
        recentTv: pageOf([GOT, BB])
      });
    }
    if (type === 'list') {
      if (q.media === 'movie') {
        const sets = { popular: [MATRIX, INCEPTION, INTERSTELLAR], top_rated: [INCEPTION, MATRIX], trending: [MATRIX, INCEPTION], upcoming: [DUNE], now_playing: [DUNE] };
        const set = sets[q.category] || [];
        if (q.category === 'popular' && page === 2) return json(route, 200, pageOf([DUNE], 2, 2));
        return json(route, 200, pageOf(set, page, q.category === 'popular' ? 2 : 1));
      }
      const sets = { popular: [GOT, BB], top_rated: [BB, GOT], trending: [GOT], on_the_air: [GOT, BB], airing_today: [BB] };
      return json(route, 200, pageOf(sets[q.category] || [], page, 1));
    }
    if (type === 'discover') {
      if (q.media === 'movie') {
        if (q.genre === '28') return json(route, 200, pageOf([MATRIX, INCEPTION], page, 1));
        if (q.sort === 'recent') return json(route, 200, pageOf([DUNE, MATRIX], page, 1));
        if (q.sort === 'top_rated') return json(route, 200, pageOf([INCEPTION, INTERSTELLAR], page, 1));
        return json(route, 200, pageOf([MATRIX, INCEPTION, INTERSTELLAR, DUNE], page, 1));
      }
      if (q.genre === '18') return json(route, 200, pageOf([GOT, BB], page, 1));
      if (q.sort === 'recent') return json(route, 200, pageOf([BB, GOT], page, 1));
      return json(route, 200, pageOf([GOT, BB], page, 1));
    }
    if (type === 'search') {
      const query = String(q.q || '').toLowerCase();
      if (query.includes('matrix')) return json(route, 200, pageOf([Object.assign({}, MATRIX, { media_type: 'movie' }), MATRIX_SERIES, { id: 77, name: 'Someone', media_type: 'person' }], page, 1));
      if (query.includes('inception')) return json(route, 200, pageOf([Object.assign({}, INCEPTION, { media_type: 'movie' })], page, 1));
      if (query.includes('game')) return json(route, 200, pageOf([Object.assign({}, GOT, { media_type: 'tv' })], page, 1));
      if (query === 'page') return page === 1 ? json(route, 200, pageOf([MATRIX, Object.assign({}, GOT, { media_type: 'tv' })], 1, 2)) : json(route, 200, pageOf([INCEPTION], page, 2));
      return json(route, 200, pageOf([], page, 0));
    }
    if (type === 'details') {
      const id = Number(q.id);
      const table = { movie: { 603: movieDetails(MATRIX), 27205: movieDetails(INCEPTION), 157336: movieDetails(INTERSTELLAR), 438631: movieDetails(DUNE), 777: UNRATED_DETAILS }, tv: { 1399: GOT_DETAILS, 1396: BB_DETAILS, 555: LONG_DETAILS } };
      const data = table[q.media] && table[q.media][id];
      if (!data) return json(route, 404, { ok: false, error: 'Title not found on TMDB.', code: 'NOT_FOUND' });
      return json(route, 200, data);
    }
    if (type === 'season') {
      if (Number(q.id) === 555) return json(route, 200, LONG_EPISODES);
      if (Number(q.id) !== 1399) return json(route, 404, { ok: false, error: 'Title not found on TMDB.', code: 'NOT_FOUND' });
      const season = GOT_SEASONS[Number(q.season)];
      if (!season) return json(route, 404, { ok: false, error: 'Title not found on TMDB.', code: 'NOT_FOUND' });
      return json(route, 200, season);
    }
    if (type === 'recommendations') {
      const id = Number(q.id);
      const results = q.media === 'tv' ? (id === 1399 ? [BB] : [GOT]) : (id === 603 ? [INCEPTION, INTERSTELLAR] : [MATRIX]);
      return json(route, 200, pageOf(results, page, 1));
    }
    return json(route, 400, { ok: false, error: 'Unexpected mock request: ' + url.search, code: 'BAD_REQUEST' });
  }
  return { log, state, handle };
}

const CINESRC_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>CineSrc mock</title></head><body style="margin:0;background:#000;color:#fff;font-family:sans-serif">
<div id="mock">CineSrc mock player</div>
<script>
window.__commands = [];
window.__emit = function (event) { try { window.parent.postMessage(event, '*'); } catch (error) {} };
window.addEventListener('message', function (event) {
  if (!event.data || event.data.type !== 'cinesrc:command') return;
  window.__commands.push(event.data);
  var values = { getCurrentTime: 42.5, getDuration: 3600, getVolume: 0.8, getMuted: false, getPaused: false, getPlaybackRate: 1 };
  if (Object.prototype.hasOwnProperty.call(values, event.data.command)) {
    window.parent.postMessage({ type: 'cinesrc:response', command: event.data.command, result: values[event.data.command] }, '*');
  }
});
setTimeout(function () { window.__emit({ type: 'cinesrc:ready' }); }, 25);
</script></body></html>`;

const VIDS_FALLBACK_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>VidSrc mock</title></head><body style="margin:0;background:#111;color:#fff;font-family:sans-serif"><div id="mock">VidSrc mock player</div></body></html>';

function createRoutes() {
  const requests = { cinesrc: [], vidsrc: [], search: [], proxy: [] };
  const options = { cinesrcFail: false, proxyFail: false, providerStatus: null };
  return { requests, options };
}

const MOCK_ALLOWLIST = ['archive.org', 'cinesrc.st', 'vidsrc.ir', 'vidsrc2.ru', 'vidsrc.sh'];

async function installRoutes(context, tmdb, routes) {
  await context.route('**/api/anix**', (route) => tmdb.handle(route));
  // Mock the backend web proxy: only HEAD availability probes and health checks go here.
  await context.route('**/api/web**', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const target = url.searchParams.get('url') || '';
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (url.searchParams.get('health') === '1') {
      if (routes.options.proxyFail) return route.abort('failed');
      return route.fulfill({
        status: 200, contentType: 'application/json', headers: cors,
        body: JSON.stringify({ ok: true, service: 'Code Maths Web Proxy', enabled: true, allowlist: { hosts: MOCK_ALLOWLIST, custom: false } })
      });
    }
    routes.requests.proxy.push({ url: target, method: request.method() });
    if (routes.options.proxyFail) return route.abort('failed');
    let host = '';
    try { host = new URL(target).hostname; } catch (error) {}
    const configured = routes.options.providerStatus ? routes.options.providerStatus[host] : undefined;
    const status = configured === undefined ? 200 : configured;
    if (!status) {
      return route.fulfill({ status: 502, contentType: 'application/json', headers: Object.assign({ 'X-Proxy-Error-Code': 'UPSTREAM_ERROR' }, cors), body: JSON.stringify({ ok: false, error: 'The website could not be reached.', code: 'UPSTREAM_ERROR' }) });
    }
    if (status >= 500) {
      return route.fulfill({ status: 502, contentType: 'application/json', headers: Object.assign({ 'X-Upstream-Status': String(status), 'X-Proxy-Error-Code': 'UPSTREAM_ERROR' }, cors), body: JSON.stringify({ ok: false, error: 'The website responded with HTTP ' + status + '.', code: 'UPSTREAM_ERROR', upstreamStatus: status }) });
    }
    return route.fulfill({
      status, contentType: 'text/html; charset=utf-8', headers: Object.assign({ 'X-Upstream-Status': String(status) }, cors),
      body: status >= 400 ? '<html><body>blocked</body></html>' : '<html><body>ok</body></html>'
    });
  });
  await context.route('https://image.tmdb.org/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
  await context.route('https://cinesrc.st/**', (route) => {
    routes.requests.cinesrc.push(route.request().url());
    if (routes.options.cinesrcFail) return route.abort('failed');
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: CINESRC_HTML });
  });
  for (const host of ['vidsrc.ir', 'vidsrc2.ru', 'vidsrc.sh']) {
    await context.route(`https://${host}/**`, (route) => {
      routes.requests.vidsrc.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: VIDS_FALLBACK_HTML });
    });
  }
}

async function waitForServer() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(BASE + PAGE_PATH);
      if (response.ok) return;
    } catch (error) {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Local test server did not start on ' + BASE);
}

const INIT_CONFIG = `window.ANIX_APP_CONFIG = { apiBase: location.origin + '/api/anix', readyTimeoutMs: 1200, fallbackTimeoutMs: 2500, searchDebounceMs: 900 };`;

async function newPage(browser, options = {}) {
  const context = await browser.newContext({ viewport: options.viewport || { width: 1440, height: 900 } });
  const tmdb = createTmdbMock();
  const routes = createRoutes();
  await installRoutes(context, tmdb, routes);
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error && error.message || error)));
  await page.addInitScript(INIT_CONFIG);
  if (options.legacyLocalStorage) {
    await page.addInitScript((values) => {
      for (const [key, value] of Object.entries(values)) window.localStorage.setItem(key, value);
    }, options.legacyLocalStorage);
  }
  return { context, page, tmdb, routes, pageErrors };
}

async function gotoApp(page, hash = '') {
  const part = hash ? (hash.startsWith('#') ? hash : '#' + hash) : '';
  await page.goto(BASE + PAGE_PATH + part, { waitUntil: 'domcontentloaded' });
}

async function waitForHome(page) {
  await page.waitForSelector('#heroBox .hero h1', { timeout: 10000 });
}

async function waitForCinesrcReady(page) {
  await page.waitForFunction(() => {
    const status = document.querySelector('.player-source-status');
    return status && /CineSrc ready/.test(status.textContent || '');
  }, { timeout: 8000 });
}

async function cinesrcFrame(page, urlPart = 'cinesrc.st') {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const frame = page.frames().find((candidate) => candidate.url().includes(urlPart));
    if (frame) return frame;
    await page.waitForTimeout(100);
  }
  throw new Error('CineSrc frame was not found');
}

async function waitForIframeSrc(page, prefix) {
  await page.waitForFunction((expected) => {
    const frame = document.querySelector('#anixPlayerFrame');
    return Boolean(frame && String(frame.src || '').startsWith(expected));
  }, prefix, { timeout: 8000 });
}

async function waitForCondition(page, predicate, arg, timeout = 8000, interval = 100) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (await page.evaluate(predicate, arg)) return true;
    } catch (error) { lastError = error; }
    await page.waitForTimeout(interval);
  }
  throw new Error('Condition was not met in time' + (lastError ? ': ' + lastError.message : ''));
}

async function waitPlayerClosed(page) {
  await page.waitForFunction(() => {
    const overlay = document.getElementById('playerOverlay');
    return overlay && !overlay.classList.contains('show');
  }, { timeout: 8000 });
}

async function waitPlayerReady(page, name) {
  await page.waitForFunction((providerName) => {
    const status = document.querySelector('#playerMount .player-source-status');
    return status && status.textContent === providerName + ' ready';
  }, name, { timeout: 8000 });
}

function frameCinesrcUrl(frame) {
  const url = new URL(frame.url());
  return { url, params: url.searchParams };
}

async function withBrowser(fn) {
  const browser = await chromium.launch({ headless: true });
  try { return await fn(browser); } finally { await browser.close(); }
}

async function scenarioMainFlow(browser) {
  console.log('Scenario 1: desktop flow (home, catalogues, search, detail, player, episodes, fallback, persistence, settings)');
  const { context, page, tmdb, routes, pageErrors } = await newPage(browser);
  page.setDefaultTimeout(9000);
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  // ---- Home ----
  await gotoApp(page);
  await waitForHome(page);
  assert.equal(await page.locator('#heroBox .hero h1').textContent(), 'The Matrix');
  const shelfTitles = await page.locator('.shelf h2').allTextContents();
  for (const title of ['Trending now', 'Popular movies', 'Popular TV shows', 'Recently added movies', 'Recently added TV']) {
    assert.ok(shelfTitles.includes(title), 'home shelf ' + title + ' (got ' + shelfTitles.join(', ') + ')');
  }
  assert.equal(await page.locator('.hero-dot').count(), 5, 'five hero slides from trending');
  const loadingAttrs = await page.locator('.card img').evaluateAll((imgs) => imgs.map((img) => img.getAttribute('loading')));
  assert.ok(loadingAttrs.length >= 5 && loadingAttrs.every((value) => value === 'lazy'), 'all card images are lazy loaded');
  assert.equal(await page.locator('#navWatchlistCount').textContent(), '0');
  await page.locator('[data-action="hero-go"][data-index="1"]').click();
  await page.waitForFunction(() => document.querySelector('#heroBox .hero h1') && document.querySelector('#heroBox .hero h1').textContent === 'Game of Thrones');
  assert.ok((await page.locator('#heroBox .hero-badge').textContent()).includes('Trending TV series'));
  assert.ok(await page.locator('#configBanner').isHidden(), 'no config banner when configured');
  assert.equal(await page.locator('#sideStatusText').textContent(), 'TMDB connected');

  // ---- Movie catalogue ----
  await page.locator('.sidebar a[data-nav="movies"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Movie catalogue');
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 3);
  assert.equal(await page.locator('#viewRoot .grid .card').count(), 3);
  assert.ok((await page.locator('.result-summary').textContent()).includes('3 titles loaded'));
  await page.locator('[data-action="load-more"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 4);
  assert.ok((await page.locator('#viewRoot .grid .card-title').allTextContents()).includes('Dune'), 'Load more appends page 2');
  await page.locator('.toolbar .chips a.chip', { hasText: 'Action' }).first().click();
  await page.waitForFunction(() => window.location.hash.includes('genre=28'));
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 2);
  assert.ok((await page.locator('.result-summary').textContent()).includes('Genre filter on'));
  assert.ok(routes && tmdb.log.some((entry) => entry.type === 'discover' && entry.q.genre === '28' && entry.q.media === 'movie'));
  await page.locator('select[data-catalog-sort="movie"]').selectOption('recent');
  await page.waitForFunction(() => window.location.hash.includes('sort=recent'));
  await waitForCondition(page, () => window.AnixApp.state.catalog.movie.sort === 'recent' && window.AnixApp.state.catalog.movie.genre === '28');
  assert.ok(tmdb.log.some((entry) => entry.type === 'discover' && entry.q.genre === '28' && entry.q.sort === 'recent'));
  await page.locator('.toolbar .chips a.chip', { hasText: 'All genres' }).click();
  await page.waitForFunction(() => window.location.hash === '#/movies?sort=recent');
  await page.waitForFunction(() => {
    const titles = Array.from(document.querySelectorAll('#viewRoot .grid .card-title')).map((el) => el.textContent);
    return titles.length === 2 && titles.includes('Dune') && titles.includes('The Matrix');
  });

  // ---- TV catalogue ----
  await page.locator('.sidebar a[data-nav="tv"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'TV series catalogue');
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 2);
  assert.deepEqual(await page.locator('#viewRoot .grid .card-title').allTextContents(), ['Game of Thrones', 'Breaking Bad']);
  assert.deepEqual(await page.locator('#viewRoot .grid .card-badge').allTextContents(), ['TV', 'TV']);
  const tvChips = await page.locator('.toolbar .chips a.chip').allTextContents();
  assert.ok(tvChips.includes('Drama') && tvChips.includes('Sci-Fi & Fantasy'));

  // ---- Debounced instant search ----
  const beforeSearch = tmdb.log.filter((entry) => entry.type === 'search').length;
  await page.locator('#searchInput').click();
  await page.locator('#searchInput').type('matrix', { delay: 35 });
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent.indexOf('Results for') === 0, { timeout: 8000 });
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 2);
  await page.waitForTimeout(350);
  const searchCalls = tmdb.log.filter((entry) => entry.type === 'search');
  assert.equal(searchCalls.length - beforeSearch, 1, 'debounce collapses rapid typing into one search request');
  assert.equal(searchCalls[searchCalls.length - 1].q.q, 'matrix');
  assert.ok(await page.evaluate(() => window.location.hash.includes('q=matrix')));
  const titles = await page.locator('#viewRoot .grid .card-title').allTextContents();
  assert.deepEqual(titles, ['The Matrix', 'Matrix: The Series'], 'person results are dropped from multi-search');
  const tabs = await page.locator('[data-action="search-media"]').allTextContents();
  assert.deepEqual(tabs, ['All (2)', 'Movies (1)', 'TV Shows (1)']);
  await page.locator('[data-action="search-media"][data-media="tv"]').click();
  await page.waitForFunction(() => window.location.hash.includes('media=tv'));
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 1);
  assert.equal(await page.locator('#viewRoot .grid .card-title').textContent(), 'Matrix: The Series');
  await page.locator('[data-action="search-media"][data-media="movie"]').click();
  await page.waitForFunction(() => window.location.hash.includes('media=movie'));
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 1 && document.querySelector('#viewRoot .grid .card-title').textContent === 'The Matrix');
  assert.equal(await page.locator('#viewRoot .grid .card-title').textContent(), 'The Matrix');

  // ---- Movie detail ----
  await page.goto(BASE + PAGE_PATH + '#/title/movie/603', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'The Matrix');
  assert.ok((await page.locator('.detail-overview').textContent()).includes('A hacker learns the truth'));
  const metaPills = await page.locator('.detail-meta .pill').allTextContents();
  assert.ok(metaPills.includes('1999') && metaPills.includes('Action') && metaPills.includes('2h 16m'), 'detail meta pills: ' + metaPills.join(' | '));
  assert.equal(await page.locator('.cast-card').count(), 2);
  assert.ok((await page.locator('.cast-card').first().textContent()).includes('Keanu Reeves'));
  assert.equal(await page.locator('.cast-avatar-empty').count(), 1, 'missing profile image falls back to initials');
  assert.ok((await page.locator('.detail-section .chips .chip').allTextContents()).some((text) => text.includes('Lana Wachowski · Director')));
  const facts = await page.locator('.fact').allTextContents();
  assert.ok(facts.some((text) => text.includes('Director') && text.includes('Lana Wachowski')));
  assert.equal(await page.locator('.source-row').count(), 4);
  const sourceTexts = await page.locator('.source-row').allTextContents();
  for (const name of ['CineSrc', 'VidSrc (ir)', 'VidSrc (ru)', 'VidSrc (sh)']) assert.ok(sourceTexts.some((text) => text.includes(name)), 'source row ' + name);
  assert.equal(await page.locator('.source-row .badge').first().textContent(), 'Primary');
  assert.deepEqual(await page.locator('.source-row .badge').allTextContents(), ['Primary', 'Fallback', 'Fallback', 'Fallback']);
  assert.deepEqual(await page.locator('.shelf .card-title').allTextContents(), ['Inception', 'Interstellar'], 'recommended titles on movie detail');

  // ---- Watchlist + favourites ----
  const watchBtn = page.locator('.detail-actions [data-action="toggle-watchlist"]');
  const favBtn = page.locator('.detail-actions [data-action="toggle-favourite"]');
  assert.equal(await watchBtn.textContent(), '+ Watchlist');
  await watchBtn.click();
  await waitForCondition(page, () => document.querySelector('.detail-actions [data-action="toggle-watchlist"]').textContent === '✓ In watchlist' && document.getElementById('navWatchlistCount').textContent === '1');
  assert.equal(await page.locator('#navWatchlistCount').getAttribute('data-zero'), 'false');
  await favBtn.click();
  await waitForCondition(page, () => document.querySelector('.detail-actions [data-action="toggle-favourite"]').textContent === '♥ Favourite' && document.getElementById('navFavouritesCount').textContent === '1');
  assert.equal(await page.locator('#navFavouritesCount').getAttribute('data-zero'), 'false');

  // Reload keeps IndexedDB data.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'The Matrix' && document.querySelector('.detail-actions [data-action="toggle-watchlist"]').textContent === '✓ In watchlist');
  assert.equal(await page.locator('#navWatchlistCount').textContent(), '1');
  await page.locator('.sidebar a[data-nav="watchlist"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Watchlist');
  assert.equal(await page.locator('#viewRoot .grid .card').count(), 1);
  assert.equal(await page.locator('#viewRoot .grid .card-title').textContent(), 'The Matrix');
  await page.locator('.sidebar a[data-nav="favourites"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Favourites');
  assert.equal(await page.locator('#viewRoot .grid .card-title').textContent(), 'The Matrix');

  // ---- Movie playback with CineSrc ----
  await page.goto(BASE + PAGE_PATH + '#/title/movie/603', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.detail-actions .btn-primary') && document.querySelector('.detail-title').textContent === 'The Matrix');
  await page.locator('.detail-actions .btn-primary').click();
  await page.waitForSelector('#playerOverlay.show #anixPlayerFrame');
  assert.equal(await page.locator('#playerMount iframe').count(), 1, 'exactly one iframe after opening the player');
  const csFrame = await cinesrcFrame(page);
  const firstUrl = frameCinesrcUrl(csFrame);
  assert.equal(firstUrl.url.origin + firstUrl.url.pathname, 'https://cinesrc.st/embed/movie/603');
  assert.equal(firstUrl.params.get('seek'), '10');
  assert.equal(firstUrl.params.get('autoplay'), 'true');
  assert.equal(firstUrl.params.get('muted'), 'false');
  assert.equal(firstUrl.params.get('color'), '#e50914');
  assert.equal(firstUrl.params.get('controls'), 'true');
  assert.equal(firstUrl.params.get('back'), 'close');
  assert.equal(firstUrl.params.get('autonext'), 'true');
  assert.equal(firstUrl.params.get('autoskip'), 'false');
  assert.equal(firstUrl.params.get('prioritize'), 'false');
  assert.equal(firstUrl.params.get('quality'), '1080');
  assert.equal(firstUrl.params.get('t'), null, 'no resume time on a fresh movie');
  assert.equal(firstUrl.params.get('continueprompt'), null);
  assert.equal(firstUrl.params.get('febbox'), null);
  await waitPlayerReady(page, 'CineSrc');
  assert.ok(await page.locator('.player-loading').isHidden(), 'loading layer hides when CineSrc is ready');
  assert.equal(await page.locator('[data-action="hero"]').count(), 0);
  await page.locator('#playerMount .source-btn.active').waitFor();
  assert.equal(await page.locator('#playerMount .source-btn.active').getAttribute('data-provider'), 'cinesrc');
  assert.equal(await page.locator('#playerMount .source-btn').count(), 4);

  // Mock frame receives preferred volume/mute after ready.
  await csFrame.waitForFunction(() => Array.isArray(window.__commands) && window.__commands.length >= 2, null, { timeout: 6000 });
  const initialCommands = await csFrame.evaluate(() => window.__commands.map((cmd) => ({ type: cmd.type, command: cmd.command, args: cmd.args })));
  assert.ok(initialCommands.every((cmd) => cmd.type === 'cinesrc:command' && Array.isArray(cmd.args)), 'commands use the wrapped cinesrc:command shape');
  assert.ok(initialCommands.some((cmd) => cmd.command === 'setVolume' && cmd.args[0] === 0.8), 'saved volume command is sent');
  assert.ok(initialCommands.some((cmd) => cmd.command === 'setMuted' && cmd.args[0] === false), 'saved mute command is sent');

  // Commands + getters via the CineSrc protocol.
  const commandResults = await page.evaluate(async () => {
    const player = window.AnixApp.getPlayer();
    await player.seek(90);
    await player.setVolume(0.35);
    await player.setMuted(true);
    await player.setPlaybackRate(1.5);
    await player.pause();
    await player.play();
    return {
      time: await player.getCurrentTime(),
      duration: await player.getDuration(),
      volume: await player.getVolume(),
      muted: await player.getMuted(),
      paused: await player.getPaused(),
      rate: await player.getPlaybackRate()
    };
  });
  assert.deepEqual(commandResults, { time: 42.5, duration: 3600, volume: 0.8, muted: false, paused: false, rate: 1 });
  const sentCommands = await csFrame.evaluate(() => window.__commands.map((cmd) => ({ command: cmd.command, args: cmd.args })));
  for (const expected of [
    { command: 'setVolume', args: [0.35] },
    { command: 'setMuted', args: [true] },
    { command: 'setPlaybackRate', args: [1.5] },
    { command: 'seek', args: [90] },
    { command: 'pause', args: [] },
    { command: 'play', args: [] }
  ]) {
    assert.ok(sentCommands.some((cmd) => cmd.command === expected.command && JSON.stringify(cmd.args) === JSON.stringify(expected.args)), 'command sent: ' + JSON.stringify(expected));
  }

  // Progress from CineSrc timeupdate; spoofed messages must be ignored.
  await csFrame.evaluate(() => window.__emit({ type: 'cinesrc:timeupdate', currentTime: 120, duration: 3600 }));
  await waitForCondition(page, async () => { const p = await window.AnixStore.getProgress('movie:603'); return Boolean(p && p.currentTime === 120); });
  assert.equal(await page.evaluate(async () => (await window.AnixStore.getProgress('movie:603')).duration), 3600);
  await page.evaluate(() => window.postMessage({ type: 'cinesrc:timeupdate', currentTime: 9999, duration: 3600 }, '*'));
  await csFrame.evaluate(() => window.__emit({ type: 'cinesrc:pause' }));
  await page.waitForTimeout(300);
  await page.waitForFunction(() => window.AnixApp.state.progress.some((p) => p.key === 'movie:603' && p.currentTime === 120));

  // Fullscreen toggle.
  await page.locator('#playerFullscreenBtn').click();
  await page.waitForTimeout(400);
  const fullscreenEntered = await page.evaluate(() => document.fullscreenElement && document.fullscreenElement.id === 'playerOverlay');
  if (fullscreenEntered) {
    assert.equal(await page.locator('#playerFullscreenBtn').getAttribute('aria-pressed'), 'true');
    await page.locator('#playerFullscreenBtn').click();
    await page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 4000 });
    await page.waitForFunction(() => document.getElementById('playerFullscreenBtn').getAttribute('aria-pressed') === 'false');
  } else {
    console.log('  (headless browser refused fullscreen; verifying button wiring only)');
  }

  // Close player, then Continue Watching + Resume + History.
  await page.locator('#playerClose').click();
  await waitPlayerClosed(page);
  await waitForCondition(page, async () => { const p = await window.AnixStore.getProgress('movie:603'); return Boolean(p && p.currentTime === 120 && p.completed === false); });
  await page.locator('.sidebar a[data-nav="continue"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Continue watching');
  await page.waitForSelector('.wide-card');
  assert.equal(await page.locator('.wide-card').count(), 1);
  assert.equal(await page.locator('.wide-title').textContent(), 'The Matrix');
  const wideMeta = await page.locator('.wide-card .wide-meta').allTextContents();
  assert.deepEqual(wideMeta, ['1999 · Movie', '2:00 / 1:00:00 · 3% watched']);
  await page.locator('.sidebar a[data-nav="history"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Recently watched');
  await page.waitForSelector('.history-row');
  assert.equal(await page.locator('.history-row').count(), 1);
  assert.ok((await page.locator('.history-row').textContent()).includes('The Matrix'));
  assert.equal(await page.locator('.history-row .h-kind').textContent(), 'MOVIE');
  await page.locator('.sidebar a[data-nav="continue"]').click();
  await page.waitForSelector('.wide-card [data-action="resume-entry"][data-key="movie:603"]');
  await page.locator('.wide-card [data-action="resume-entry"][data-key="movie:603"]').click();
  await page.waitForSelector('#playerOverlay.show #anixPlayerFrame');
  const resumeFrame = await cinesrcFrame(page);
  const resumeUrl = frameCinesrcUrl(resumeFrame);
  assert.equal(resumeUrl.params.get('t'), '120', 'resume passes the saved position as t');
  assert.equal(resumeUrl.params.get('continueprompt'), 'true');
  await waitPlayerReady(page, 'CineSrc');
  await page.locator('#playerClose').click();
  await waitPlayerClosed(page);

  // ---- TV detail + episodes ----
  await page.goto(BASE + PAGE_PATH + '#/title/tv/1399', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'Game of Thrones');
  await page.waitForSelector('.episode-card');
  const seasonChips = await page.locator('.season-picker a.chip').allTextContents();
  assert.deepEqual(seasonChips, ['Specials · 0', 'Season 1 · 2', 'Season 2 · 1']);
  assert.equal(await page.locator('.season-picker a.chip.active').textContent(), 'Season 1 · 2');
  assert.equal(await page.locator('.episode-card').count(), 2);
  const epTexts = await page.locator('.episode-card').allTextContents();
  assert.ok(epTexts[0].includes('S1 E1') && epTexts[0].includes('Winter Is Coming') && epTexts[0].includes('Eddard Stark'));
  assert.ok(epTexts[1].includes('S1 E2') && epTexts[1].includes('The Kingsroad'));
  assert.ok(await page.locator('.episode-card .episode-thumb img').first().getAttribute('src') === 'https://image.tmdb.org/t/p/w300/still1.jpg');
  const tvFacts = await page.locator('.fact').allTextContents();
  assert.ok(tvFacts.some((text) => text.includes('Network') && text.includes('HBO')));
  assert.ok(tvFacts.some((text) => text.includes('Created by') && text.includes('David Benioff')));
  assert.ok((await page.locator('.cast-card').first().textContent()).includes('Emilia Clarke'));
  assert.ok((await page.locator('.cast-role').first().textContent()).includes('Daenerys Targaryen'));
  assert.deepEqual(await page.locator('.shelf .card-title').allTextContents(), ['Breaking Bad']);

  // Switch season to 2 and back to 1.
  await page.locator('.season-picker a.chip', { hasText: 'Season 2' }).click();
  await page.waitForFunction(() => window.location.hash.includes('season=2'));
  await page.waitForFunction(() => document.querySelectorAll('.episode-card').length === 1 && document.querySelector('.episode-card').textContent.includes('The North Remembers'));
  assert.ok(await page.evaluate(() => window.AnixApp.state.detail.seasonNumber === 2));

  // Start TV episode 1 from the episode card.
  await page.locator('.sidebar a[data-nav="tv"]').click();
  await page.waitForSelector('#viewRoot .grid .card-title');
  await page.locator('#viewRoot .grid .card-title', { hasText: 'Game of Thrones' }).click();
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'Game of Thrones');
  await page.waitForSelector('.episode-card');
  await page.locator('.episode-card .episode-actions [data-action="play-detail"]:not([data-restart="1"])').first().click();
  await page.waitForSelector('#playerOverlay.show #anixPlayerFrame');
  let tvFrame = await cinesrcFrame(page, 'cinesrc.st/embed/tv/1399');
  const tvUrl = frameCinesrcUrl(tvFrame);
  assert.equal(tvUrl.url.origin + tvUrl.url.pathname, 'https://cinesrc.st/embed/tv/1399');
  assert.equal(tvUrl.params.get('s'), '1');
  assert.equal(tvUrl.params.get('e'), '1');
  assert.equal(tvUrl.params.get('seek'), '10');
  assert.equal(tvUrl.params.get('quality'), '1080');
  assert.equal(tvUrl.params.get('t'), null, 'fresh episode has no resume time');
  assert.ok((await page.locator('#playerSub').textContent()).includes('S1 E1'));
  await waitPlayerReady(page, 'CineSrc');
  await page.waitForFunction(() => { const b = document.querySelector('#playerMount [aria-label="Next episode"]'); return b && !b.disabled; });
  assert.equal(await page.locator('#playerMount .episode-label').textContent(), 'S1 E1 · Winter Is Coming');

  // CineSrc internal next episode: same iframe, no reload, state + history updated.
  await tvFrame.evaluate(() => window.__emit({ type: 'cinesrc:timeupdate', currentTime: 300, duration: 3600 }));
  const iframeCountBefore = await page.evaluate(() => document.querySelectorAll('#playerMount iframe').length);
  const csRequestsBefore = routes.requests.cinesrc.length;
  await page.evaluate(() => { window.__nextepisodeFrame = document.querySelector('#anixPlayerFrame'); });
  await tvFrame.evaluate(() => window.__emit({ type: 'cinesrc:nextepisode', season: 1, episode: 2, internalNavigation: true, source: 'auto' }));
  await waitForCondition(page, () => {
    const sub = document.getElementById('playerSub');
    return sub && sub.textContent.includes('S1 E2');
  });
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.querySelectorAll('#playerMount iframe').length), 1, 'still one iframe after internal next episode');
  assert.equal(iframeCountBefore, 1);
  assert.equal(await page.evaluate(() => window.__nextepisodeFrame === document.querySelector('#anixPlayerFrame') && window.__nextepisodeFrame.isConnected), true, 'the same iframe element stays mounted');
  assert.equal(routes.requests.cinesrc.length, csRequestsBefore, 'no new CineSrc request after internalNavigation');
  assert.equal(tvFrame.isDetached(), false, 'the CineSrc frame is not detached');
  assert.equal(frameCinesrcUrl(tvFrame).params.get('e'), '1', 'frame URL stays on the original episode URL');
  assert.equal(await page.evaluate(() => window.AnixPlayer && window.AnixApp.getPlayer().getState().media.episode), 2);
  assert.equal(await page.locator('#playerMount .episode-label').textContent(), 'S1 E2 · The Kingsroad');
  assert.ok((await page.locator('#playerSub').textContent()).includes('S1 E2 · The Kingsroad'));
  assert.equal(await page.locator('#playerMount [aria-label="Previous episode"]').isDisabled(), false);
  await waitForCondition(page, () => window.AnixApp.state.history.some((h) => h.key === 'tv:1399' && h.episode && h.episode.season === 1 && h.episode.episode === 2));
  await tvFrame.evaluate(() => window.__emit({ type: 'cinesrc:timeupdate', currentTime: 45, duration: 3600 }));
  await waitForCondition(page, async () => { const p = await window.AnixStore.getProgress('tv:1399:s1:e2'); return Boolean(p && p.currentTime === 45); });
  assert.equal(await page.evaluate(async () => (await window.AnixStore.getProgress('tv:1399:s1:e2')).episodeTitle), 'The Kingsroad');

  // Manual provider switch to vidsrc2.ru.
  await page.locator('#playerMount .source-btn[data-provider="vidsrc2-ru"]').click();
  await waitForIframeSrc(page, 'https://vidsrc2.ru/embed/tv/1399/1/2');
  await waitForCondition(page, () => window.AnixApp.getPlayer().getState().providerId === 'vidsrc2-ru');
  assert.equal(await page.locator('#playerMount iframe').count(), 1, 'only one iframe after provider switch');
  await waitPlayerReady(page, 'VidSrc (ru)');
  assert.ok((await page.locator('#playerSub').textContent()).includes('S1 E2 · The Kingsroad'));
  await waitForCondition(page, () => window.AnixApp.state.prefs.preferredProvider === 'vidsrc2-ru');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).preferredProvider === 'vidsrc2-ru');
  assert.equal(await page.locator('#playerMount .source-btn.active').getAttribute('data-provider'), 'vidsrc2-ru');
  const protocolError = await page.evaluate(() => window.AnixApp.getPlayer().seek(10).then(() => 'resolved', (error) => error.message));
  assert.ok(/CineSrc is not the active player/.test(protocolError), 'CineSrc commands are refused on VidSrc: ' + protocolError);
  const vidsrcFrames = page.frames().filter((frame) => frame.url().includes('vidsrc2.ru'));
  assert.equal(vidsrcFrames.length, 1);

  // Manual next/previous episode on VidSrc (crosses seasons).
  await page.locator('#playerMount [aria-label="Next episode"]').click();
  await waitForIframeSrc(page, 'https://vidsrc2.ru/embed/tv/1399/2/1');
  await waitForCondition(page, () => {
    const sub = document.getElementById('playerSub');
    return sub && sub.textContent.includes('S2 E1 · The North Remembers');
  });
  assert.equal(await page.locator('#playerMount iframe').count(), 1);
  await waitPlayerReady(page, 'VidSrc (ru)');
  await page.locator('#playerMount [aria-label="Previous episode"]').click();
  await waitForIframeSrc(page, 'https://vidsrc2.ru/embed/tv/1399/1/2');
  await page.waitForFunction(() => document.getElementById('playerSub').textContent.includes('S1 E2 · The Kingsroad'));
  await waitPlayerReady(page, 'VidSrc (ru)');

  // Back to CineSrc, then a cinesrc:error triggers automatic fallback to VidSrc (ir).
  await page.locator('#playerMount .source-btn[data-provider="cinesrc"]').click();
  await waitForIframeSrc(page, 'https://cinesrc.st/embed/tv/1399');
  const errorFrame = await cinesrcFrame(page, 'cinesrc.st/embed/tv/1399');
  await waitPlayerReady(page, 'CineSrc');
  await errorFrame.evaluate(() => window.__emit({ type: 'cinesrc:error', error: 'Stream unavailable' }));
  await waitForIframeSrc(page, 'https://vidsrc.ir/embed/tv/1399/1/2');
  await waitForCondition(page, () => window.AnixApp.getPlayer().getState().providerId === 'vidsrc-ir');
  assert.equal(await page.locator('#playerMount iframe').count(), 1);
  const noticeText = await page.locator('#playerMount .player-notice').textContent();
  assert.ok(noticeText.includes('CineSrc did not load. Switched to VidSrc (ir).'), 'fallback notice: ' + noticeText);
  assert.ok(!(await page.locator('#playerMount .player-notice').evaluate((el) => el.classList.contains('hidden'))));
  await waitPlayerReady(page, 'VidSrc (ir)');
  assert.equal(await page.locator('#playerMount .source-btn.active').getAttribute('data-provider'), 'vidsrc-ir');
  await page.locator('#playerClose').click();
  await waitPlayerClosed(page);

  // Continue Watching + history now include the TV episode.
  await page.locator('.sidebar a[data-nav="continue"]').click();
  await page.waitForSelector('.wide-card');
  const continueTitles = await page.locator('.wide-title').allTextContents();
  assert.deepEqual(continueTitles, ['Game of Thrones', 'Game of Thrones', 'The Matrix'], 'latest TV episode first, then the earlier episode, then the movie in progress');
  const continueMetas = await page.locator('.wide-card .wide-meta').allTextContents();
  for (const label of ['S1 E2 · The Kingsroad', 'S1 E1 · Winter Is Coming', '1999 · Movie']) assert.ok(continueMetas.includes(label), 'Continue Watching card: ' + label);
  assert.equal(await page.locator('.wide-card [data-action="resume-entry"][data-key="tv:1399:s1:e2"]').count(), 1);
  await waitForCondition(page, () => window.AnixApp.state.progress.some((p) => p.key === 'tv:1399:s1:e2' && p.currentTime === 45));
  await page.locator('.sidebar a[data-nav="history"]').click();
  await page.waitForSelector('.history-row');
  assert.equal(await page.locator('.history-row').count(), 2);
  const historyRows = await page.locator('.history-row').allTextContents();
  assert.ok(historyRows[0].includes('Game of Thrones') && historyRows[0].includes('S1 E2 · The Kingsroad'), 'TV history first: ' + historyRows[0]);
  assert.equal(await page.locator('.history-row .h-kind').first().textContent(), 'TV');
  assert.ok(historyRows[1].includes('The Matrix'));

  // ---- Providers & settings ----
  await page.locator('.sidebar a[data-nav="providers"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Providers & settings');
  assert.equal(await page.locator('.provider-card').count(), 4);
  const providerNames = await page.locator('.provider-card h3').allTextContents();
  assert.deepEqual(providerNames, ['CineSrc', 'VidSrc (ir)', 'VidSrc (ru)', 'VidSrc (sh)']);
  const providerBadges = await page.locator('.provider-card .badge').allTextContents();
  assert.equal(providerBadges.filter((text) => text === 'Allowlisted').length, 4, 'all providers allowlisted');
  assert.equal(providerBadges.filter((text) => text === 'CineSrc postMessage').length, 1);
  assert.equal(providerBadges.filter((text) => text === 'Manual episode controls').length, 3);
  assert.equal(await page.locator('.status-line .badge').textContent(), 'Connected');
  assert.ok((await page.locator('.settings-panel').first().textContent()).includes('cinesrc.st'));
  const allowlistHtml = await page.locator('.settings-panel').first().innerHTML();
  for (const host of ['cinesrc.st', 'vidsrc.ir', 'vidsrc2.ru', 'vidsrc.sh']) assert.ok(allowlistHtml.includes('<code>' + host + '</code>'), 'allowlist shows ' + host);
  assert.equal(await page.locator('[data-pref="seek"]').inputValue(), '10');
  assert.equal(await page.locator('[data-pref="preferredProvider"]').inputValue(), 'cinesrc');
  assert.equal(await page.locator('[data-pref="quality"]').inputValue(), '1080');
  assert.equal(await page.locator('[data-pref="autoFallback"]').isChecked(), true);
  assert.equal(await page.locator('[data-pref="autoskip"]').isChecked(), false);
  assert.equal(await page.locator('[data-pref="muted"]').isChecked(), false);
  assert.ok((await page.locator('.settings-panel').last().textContent()).includes('Legacy Anix v1 data was found') === false);

  await page.locator('[data-pref="seek"]').fill('25');
  await page.locator('[data-pref="seek"]').press('Tab');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).seek === 25);
  await page.locator('[data-pref="seek"]').fill('150');
  await page.locator('[data-pref="seek"]').press('Tab');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).seek === 99, null, 4000);
  assert.equal(await page.locator('[data-pref="seek"]').inputValue(), '99', 'seek step clamps to 99');
  await page.locator('[data-pref="seek"]').fill('25');
  await page.locator('[data-pref="seek"]').press('Tab');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).seek === 25);
  await page.locator('[data-pref="quality"]').selectOption('720');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).quality === '720');
  await page.locator('[data-pref="autoskip"]').check();
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).autoskip === true);
  await page.locator('[data-pref="volume"]').fill('0.5');
  await page.locator('[data-pref="volume"]').press('Tab');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).volume === 0.5);
  await page.locator('[data-pref="back"]').fill('javascript:alert(1)');
  await page.locator('[data-pref="back"]').press('Tab');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).back === 'close', null, 4000);
  assert.equal(await page.locator('[data-pref="back"]').inputValue(), 'close', 'unsafe back URL is rejected');
  await page.locator('[data-pref="back"]').fill('https://example.com/return');
  await page.locator('[data-pref="back"]').press('Tab');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).back === 'https://example.com/return');
  await page.locator('[data-pref="lastserver"]').fill('srv-42');
  await page.locator('[data-pref="lastserver"]').press('Tab');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).lastserver === 'srv-42');
  await page.locator('[data-pref="febbox"]').fill('feb-token-123');
  await page.locator('[data-pref="febbox"]').press('Tab');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).febbox === 'feb-token-123');
  await page.waitForFunction(() => document.getElementById('toast').textContent.includes('Player setting saved'));

  // Reload: settings and library persisted in IndexedDB.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Providers & settings');
  await waitForCondition(page, () => window.AnixApp.state.prefs.seek === 25 && window.AnixApp.state.prefs.quality === '720');
  assert.equal(await page.locator('[data-pref="seek"]').inputValue(), '25');
  assert.equal(await page.locator('[data-pref="quality"]').inputValue(), '720');
  assert.equal(await page.locator('[data-pref="autoskip"]').isChecked(), true);
  assert.equal(await page.locator('[data-pref="autoFallback"]').isChecked(), true);
  assert.equal(await page.locator('[data-pref="volume"]').inputValue(), '0.5');
  assert.equal(await page.locator('[data-pref="back"]').inputValue(), 'https://example.com/return');
  assert.equal(await page.locator('[data-pref="lastserver"]').inputValue(), 'srv-42');
  assert.equal(await page.locator('[data-pref="febbox"]').inputValue(), 'feb-token-123');

  // New playback uses the saved preferences and handles sourceused/skipintro/ended.
  await page.goto(BASE + PAGE_PATH + '#/title/movie/603', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'The Matrix');
  await page.locator('.detail-actions .btn-primary').click();
  await page.waitForSelector('#playerOverlay.show #anixPlayerFrame');
  const prefsFrame = await cinesrcFrame(page);
  const prefsUrl = frameCinesrcUrl(prefsFrame);
  assert.equal(prefsUrl.params.get('seek'), '25');
  assert.equal(prefsUrl.params.get('quality'), '720');
  assert.equal(prefsUrl.params.get('autoskip'), 'true');
  assert.equal(prefsUrl.params.get('lastserver'), 'srv-42');
  assert.equal(prefsUrl.params.get('febbox'), 'feb-token-123');
  assert.equal(prefsUrl.params.get('back'), 'https://example.com/return');
  assert.equal(prefsUrl.params.get('t'), '120', 'existing progress resumes at 120');
  assert.equal(prefsUrl.params.get('continueprompt'), 'true');
  await waitPlayerReady(page, 'CineSrc');
  await prefsFrame.evaluate(() => window.__emit({ type: 'cinesrc:sourceused', sourceId: 'srv-77' }));
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).lastserver === 'srv-77');
  assert.equal(await page.evaluate(() => window.AnixApp.state.prefs.lastserver), 'srv-77');
  await prefsFrame.evaluate(() => window.__emit({ type: 'cinesrc:skipintro', time: 42 }));
  await page.waitForFunction(() => document.getElementById('toast').textContent.includes('Intro skipped'));
  assert.equal(await page.evaluate(() => window.AnixApp.state.history.some((h) => h.key === 'movie:603' && h.episode === undefined)), true);
  await prefsFrame.evaluate(() => window.__emit({ type: 'cinesrc:timeupdate', currentTime: 3500, duration: 3600 }));
  await waitForCondition(page, async () => { const p = await window.AnixStore.getProgress('movie:603'); return Boolean(p && p.currentTime === 3500); });
  await prefsFrame.evaluate(() => window.__emit({ type: 'cinesrc:ended' }));
  await waitForCondition(page, async () => { const p = await window.AnixStore.getProgress('movie:603'); return Boolean(p && p.completed === true); });
  await page.locator('#playerClose').click();
  await waitPlayerClosed(page);
  await page.locator('.sidebar a[data-nav="continue"]').click();
  await page.waitForSelector('.wide-card');
  const remaining = await page.locator('.wide-title').allTextContents();
  assert.deepEqual(remaining, ['Game of Thrones', 'Game of Thrones'], 'finished movies drop off Continue Watching; both TV episodes stay');
  assert.ok(!(await page.locator('.wide-card .wide-meta').allTextContents()).some((text) => text.includes('Movie')), 'no movie remains in Continue Watching');

  // Details reload also clears the completed flag when rewatching from the start.
  assert.equal(await page.evaluate(() => window.AnixApp.state.progress.find((p) => p.key === 'movie:603').completed), true);

  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  const fatalConsole = consoleErrors.filter((text) => /TypeError|ReferenceError|SyntaxError|Uncaught/i.test(text));
  assert.deepEqual(fatalConsole, [], 'no fatal console errors');
  await context.close();
}

async function scenarioFallbackAndNetwork(browser) {
  console.log('Scenario 2: CineSrc network failure, preferred provider reuse and manual fallback with auto-fallback off');
  const { context, page, tmdb, routes, pageErrors } = await newPage(browser);
  page.setDefaultTimeout(9000);
  routes.options.cinesrcFail = true;

  // Fresh movie (skip watchlist): open detail and play.
  await gotoApp(page, '#/title/movie/27205');
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'Inception');
  await page.locator('.detail-actions .btn-primary').click();
  await page.waitForSelector('#playerOverlay.show');
  // CineSrc load fails -> automatic fallback to VidSrc (ir) with a single iframe.
  await waitForIframeSrc(page, 'https://vidsrc.ir/embed/movie/27205');
  await waitForCondition(page, () => window.AnixApp.getPlayer().getState().providerId === 'vidsrc-ir');
  assert.equal(await page.locator('#playerMount iframe').count(), 1);
  const notice = await page.locator('#playerMount .player-notice').textContent();
  assert.ok(/CineSrc did not load\. Switched to VidSrc \(ir\)\./.test(notice), 'fallback notice: ' + notice);
  assert.ok(routes.requests.cinesrc.some((url) => url.startsWith('https://cinesrc.st/embed/movie/27205')));
  await waitPlayerReady(page, 'VidSrc (ir)');

  // Manually pick vidsrc-sh: saved as preferred source.
  await page.locator('#playerMount .source-btn[data-provider="vidsrc-sh"]').click();
  await waitForIframeSrc(page, 'https://vidsrc.sh/embed/movie/27205');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).preferredProvider === 'vidsrc-sh');
  assert.equal(await page.locator('#playerMount iframe').count(), 1);
  await waitPlayerReady(page, 'VidSrc (sh)');
  await page.locator('#playerClose').click();
  await waitPlayerClosed(page);

  // Reopen: preferred provider is used directly (no new CineSrc request).
  const cinesrcBefore = routes.requests.cinesrc.length;
  await page.locator('.detail-actions .btn-primary').click();
  await page.waitForSelector('#playerOverlay.show #anixPlayerFrame');
  await waitForIframeSrc(page, 'https://vidsrc.sh/embed/movie/27205');
  await page.waitForTimeout(500);
  assert.equal(routes.requests.cinesrc.length, cinesrcBefore, 'preferred VidSrc skips CineSrc');
  assert.equal(await page.locator('#playerMount iframe').count(), 1);
  await page.locator('#playerClose').click();
  await waitPlayerClosed(page);

  // Disable automatic fallback and prefer CineSrc in settings.
  await page.locator('.sidebar a[data-nav="providers"]').click();
  await page.waitForSelector('[data-pref="autoFallback"]');
  await page.locator('[data-pref="autoFallback"]').uncheck();
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).autoFallback === false);
  await page.locator('[data-pref="preferredProvider"]').selectOption('cinesrc');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).preferredProvider === 'cinesrc');
  await page.locator('.sidebar a[data-nav="movies"]').click();
  await page.waitForSelector('#viewRoot .grid .card-title');
  await page.locator('#viewRoot .grid .card-title', { hasText: 'Inception' }).click();
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'Inception');
  const csCount = routes.requests.cinesrc.length;
  await page.locator('.detail-actions .btn-primary').click();
  await page.waitForSelector('#playerOverlay.show');
  await page.waitForSelector('#playerMount .player-error:not(.hidden)', { timeout: 6000 });
  assert.equal(await page.locator('#playerMount iframe').count(), 0, 'failed iframe removed when no fallback is allowed');
  assert.equal(await page.evaluate(() => window.AnixApp.getPlayer().getState().providerId), 'cinesrc');
  assert.ok(routes.requests.cinesrc.length > csCount || routes.options.cinesrcFail);
  const errorText = await page.locator('#playerMount .player-error').textContent();
  assert.ok(errorText.includes('Playback could not start'), 'error layer: ' + errorText);
  assert.ok(errorText.includes('Try again'));
  assert.equal(await page.evaluate(() => window.AnixApp.getPlayer().getState().tried.join(',')), 'cinesrc', 'only CineSrc was attempted');
  assert.equal(await page.locator('#playerMount .player-source-status').textContent(), 'All sources failed');
  const useVid = page.locator('#playerMount .player-error [data-provider="vidsrc-ir"]');
  assert.ok((await useVid.textContent()).includes('Use VidSrc (ir)'));
  await useVid.click();
  await waitForIframeSrc(page, 'https://vidsrc.ir/embed/movie/27205');
  await waitForCondition(page, () => window.AnixApp.getPlayer().getState().providerId === 'vidsrc-ir');
  assert.equal(await page.locator('#playerMount iframe').count(), 1);
  assert.ok(await page.locator('#playerMount .player-error').isHidden());
  await waitPlayerReady(page, 'VidSrc (ir)');
  await page.locator('#playerClose').click();
  await waitPlayerClosed(page);

  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  await context.close();
}

async function scenarioNotConfigured(browser) {
  console.log('Scenario 3: TMDB not configured state');
  const { context, page, tmdb, pageErrors } = await newPage(browser);
  page.setDefaultTimeout(9000);
  tmdb.state.configured = false;
  await gotoApp(page);
  await page.waitForSelector('#configBanner .config-banner');
  assert.ok((await page.locator('#configBanner').textContent()).includes('TMDB metadata is not configured'));
  assert.ok((await page.locator('#configBanner').textContent()).includes('TMDB_API_KEY'));
  assert.equal(await page.locator('#sideStatusText').textContent(), 'TMDB not configured');
  await page.waitForFunction(() => document.querySelector('#viewRoot .state-box strong') && document.querySelector('#viewRoot .state-box strong').textContent === 'TMDB metadata is not configured');
  assert.equal(await page.locator('#heroBox .hero').count(), 0);
  assert.ok(await page.locator('#configBanner a[href="#/providers"]').count() > 0);
  await page.locator('.sidebar a[data-nav="movies"]').click();
  await page.waitForFunction(() => document.querySelector('#viewRoot .state-box strong') && document.querySelector('#viewRoot .state-box strong').textContent === 'TMDB metadata is not configured');
  await page.locator('.sidebar a[data-nav="providers"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Providers & settings');
  assert.equal(await page.locator('.status-line .badge').textContent(), 'Not configured');
  assert.equal(await page.locator('.provider-card').count(), 4, 'provider configuration still visible');
  assert.ok((await page.locator('.status-line').textContent()).includes('TMDB_API_KEY'));
  assert.ok(!(await page.content()).includes('TMDB_API_KEY='), 'no key value is embedded in the page');

  // Diagnostics reports the real unconfigured state instead of inventing a score.
  await page.locator('.sidebar a[data-nav="diagnostics"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Diagnostics');
  await page.locator('[data-action="run-diagnostics"]').click();
  await waitForCondition(page, () => {
    const button = document.querySelector('[data-action="run-diagnostics"]');
    const details = document.querySelector('.diag-card[data-diag="tmdbDetails"]');
    return button && !button.disabled && details && details.classList.contains('fail');
  }, null, 12000);
  const apiText = await page.locator('.diag-card[data-diag="anixApi"]').textContent();
  assert.ok(apiText.includes('Working') && apiText.includes('TMDB configured: no'), 'Anix API card: ' + apiText);
  for (const id of ['tmdbAuth', 'tmdbSearch', 'tmdbDetails']) {
    const text = await page.locator(`.diag-card[data-diag="${id}"]`).textContent();
    assert.ok(text.includes('Failed') && text.includes('TMDB_NOT_CONFIGURED'), id + ' unconfigured card: ' + text);
    assert.ok(!text.includes('TMDB HTTP'), id + ' does not show an invented TMDB status');
  }
  assert.equal(await page.locator('.diag-card[data-diag="providers"] .diag-sub-row .badge.good').count(), 4, 'provider endpoints still checked through the proxy when TMDB is unconfigured');
  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  await context.close();
}

async function scenarioNetworkRecovery(browser) {
  console.log('Scenario 4: metadata network failure and recovery (home + search)');
  const { context, page, tmdb, pageErrors } = await newPage(browser);
  page.setDefaultTimeout(9000);
  tmdb.state.failMode = true;
  await gotoApp(page);
  await page.waitForSelector('#viewRoot .state-box.error');
  assert.ok((await page.locator('#viewRoot .state-box.error').textContent()).includes('Metadata could not load'));
  assert.ok((await page.locator('#configBanner').textContent()).includes('Metadata service unavailable.'));
  assert.equal(await page.locator('#sideStatusText').textContent(), 'Metadata offline');
  assert.equal(await page.locator('#netPill').textContent(), 'Online', 'browser reports online while the API is down');
  assert.equal(await page.locator('#heroBox .hero').count(), 0);
  // Recovery through the banner re-check.
  tmdb.state.failMode = false;
  await page.locator('#configBanner [data-action="retry-health"]').click();
  await waitForHome(page);
  await page.waitForFunction(() => document.getElementById('configBanner').innerHTML.trim() === '' || !document.querySelector('#configBanner .config-banner'));
  assert.equal(await page.locator('#sideStatusText').textContent(), 'TMDB connected');
  // Saved library links are available even if metadata is down.
  // Now fail only search, then recover with Try again.
  tmdb.state.failMode = true;
  await page.locator('#searchInput').click();
  await page.locator('#searchInput').type('matrix', { delay: 20 });
  await page.waitForSelector('#viewRoot .state-box.error', { timeout: 8000 });
  assert.ok((await page.locator('.view-head h1').textContent()).includes('Results for “matrix”'));
  assert.ok((await page.locator('#viewRoot .state-box.error').textContent()).includes('Metadata could not load'));
  tmdb.state.failMode = false;
  await page.locator('#viewRoot [data-action="retry-route"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 2);
  assert.deepEqual(await page.locator('#viewRoot .grid .card-title').allTextContents(), ['The Matrix', 'Matrix: The Series']);
  assert.deepEqual(pageErrors, []);
  await context.close();
}

async function scenarioLegacyMigration(browser) {
  console.log('Scenario 5: legacy v1 localStorage migration, legacy view, rollback and re-migration');
  const favourites = [
    { key: 'film:night', kind: 'film', item: { id: 'night', title: 'Night of the Living Dead', year: '1968', desc: 'Classic horror', thumb: 'https://archive.org/night.jpg' }, addedAt: 111 },
    { key: 'tv:lost', kind: 'tv', item: { name: 'Lost Guide', summary: 'Island show' }, addedAt: 222 }
  ];
  const history = [{ key: 'film:night', kind: 'film', title: 'Night of the Living Dead', image: 'https://archive.org/night.jpg', sub: '1968', viewedAt: 333 }];
  const progress = {
    'night::night.mp4': { key: 'night::night.mp4', film: { id: 'night', title: 'Night of the Living Dead', thumb: 'thumb.jpg', year: '1968' }, file: { name: 'night.mp4' }, position: 120, duration: 3600, completed: false, updatedAt: 444 }
  };
  const legacy = {
    'anix.v1.favourites': JSON.stringify(favourites),
    'anix.v1.history': JSON.stringify(history),
    'anix.v1.progress': JSON.stringify(progress),
    'anix.v1.driveClientId': 'client-id-legacy',
    'anix.v1.driveLibrary': '{"files":[{"id":"abc"}]}'
  };
  const { context, page, pageErrors } = await newPage(browser, { legacyLocalStorage: legacy });
  page.setDefaultTimeout(9000);
  await gotoApp(page);
  await waitForHome(page);
  await waitForCondition(page, () => window.AnixApp.state.migration && window.AnixApp.state.migration.status === 'done');
  assert.equal(await page.locator('#navWatchlistCount').textContent(), '2');
  assert.equal(await page.locator('#navContinueCount').textContent(), '1');
  assert.equal(await page.locator('#toast').textContent(), 'Legacy Anix data migrated (4 items). Roll back in Providers & settings.');
  assert.equal(await page.evaluate(() => JSON.stringify(window.AnixApp.state.watchlist.map((w) => w.key).sort())), JSON.stringify(['legacy:film:night', 'legacy:tv:lost']));
  assert.equal(await page.evaluate(() => localStorage.getItem('anix.v1.favourites')), legacy['anix.v1.favourites'], 'legacy favourites untouched');
  assert.equal(await page.evaluate(() => localStorage.getItem('anix.v1.history')), legacy['anix.v1.history']);
  assert.equal(await page.evaluate(() => localStorage.getItem('anix.v1.progress')), legacy['anix.v1.progress']);
  assert.equal(await page.evaluate(() => localStorage.getItem('anix.v1.driveClientId')), 'client-id-legacy');
  // Legacy data on home: Continue Watching shelf with the legacy entry.
  assert.ok((await page.locator('.shelf h2').allTextContents()).includes('Continue watching'));
  assert.ok(await page.locator('.wide-card .wide-title').count() >= 1);

  await page.locator('.sidebar a[data-nav="watchlist"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Watchlist');
  await page.waitForSelector('#viewRoot .grid .card');
  assert.equal(await page.locator('#viewRoot .grid .card').count(), 2);
  assert.deepEqual(await page.locator('#viewRoot .grid .card-badge').allTextContents(), ['LEGACY', 'LEGACY']);
  assert.deepEqual(await page.locator('#viewRoot .grid .card-title').allTextContents(), ['Lost Guide', 'Night of the Living Dead'], 'newest legacy favourite first');
  assert.equal(await page.locator('#viewRoot .grid .card-play').count(), 0, 'legacy cards have no play overlay');
  await page.locator('#viewRoot .grid .card-title', { hasText: 'Night of the Living Dead' }).click();
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'Night of the Living Dead');
  assert.ok(await page.evaluate(() => window.location.hash.startsWith('#/legacy')));
  const legacyText = await page.locator('#viewRoot').textContent();
  assert.ok(legacyText.includes('Legacy item.'));
  assert.ok(legacyText.includes('cannot be matched to the new CineSrc / VidSrc playback sources'));
  assert.equal(await page.locator('#viewRoot [data-action="play-detail"]').count(), 0, 'no playback buttons on legacy items');
  assert.ok(await page.locator('#viewRoot [data-action="remove-watchlist"]').count() === 1);

  await page.locator('.sidebar a[data-nav="continue"]').click();
  await page.waitForSelector('.wide-card');
  assert.equal(await page.locator('.wide-card').count(), 1);
  assert.ok((await page.locator('.wide-card .wide-meta').allTextContents()).join(' | ').includes('2:00 / 1:00:00'));
  assert.equal(await page.locator('.wide-card [data-action="resume-entry"]').count(), 0, 'legacy progress has no Resume button');
  await page.locator('.sidebar a[data-nav="history"]').click();
  await page.waitForSelector('.history-row');
  assert.equal(await page.locator('.history-row .h-kind').textContent(), 'LEGACY');

  // Providers page: migration summary + rollback.
  await page.locator('.sidebar a[data-nav="providers"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Providers & settings');
  const dataPanel = page.locator('.settings-panel').last();
  assert.ok((await dataPanel.textContent()).includes('Legacy data migrated on'));
  assert.ok((await dataPanel.textContent()).includes('2 watchlist item(s), 1 progress record(s), 1 history item(s)'));
  assert.ok((await dataPanel.textContent()).includes('anix.v2.db'));
  assert.equal(await page.locator('[data-action="rollback-migration"]').count(), 1);

  // Tamper a legacy key, then roll back: original values come back from the backup.
  await page.evaluate(() => localStorage.setItem('anix.v1.driveClientId', 'changed-after-migration'));
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('[data-action="rollback-migration"]').click();
  await waitForCondition(page, () => window.AnixApp.state.migration && window.AnixApp.state.migration.status === 'rolled-back');
  await waitForCondition(page, () => window.AnixApp.state.watchlist.length === 0 && window.AnixApp.state.progress.length === 0 && window.AnixApp.state.history.length === 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('anix.v1.driveClientId')), 'client-id-legacy', 'rollback restores the original legacy value');
  assert.equal(await page.evaluate(() => localStorage.getItem('anix.v1.favourites')), legacy['anix.v1.favourites']);
  assert.equal(await page.evaluate(() => localStorage.getItem('anix.v1.history')), legacy['anix.v1.history']);
  assert.equal(await page.evaluate(() => localStorage.getItem('anix.v1.progress')), legacy['anix.v1.progress']);
  await page.waitForFunction(() => document.querySelector('.settings-panel:last-child').textContent.includes('was rolled back'));
  assert.equal(await page.locator('[data-action="rollback-migration"]').count(), 0);
  assert.equal(await page.locator('#navWatchlistCount').textContent(), '0');
  assert.equal(await page.locator('#navContinueCount').textContent(), '0');

  // Re-scan: migrates again, still keeping the original keys.
  await page.locator('[data-action="migrate-legacy"]').click();
  await waitForCondition(page, () => window.AnixApp.state.migration && window.AnixApp.state.migration.status === 'done' && window.AnixApp.state.watchlist.length === 2);
  await page.waitForFunction(() => document.querySelector('.settings-panel:last-child').textContent.includes('Legacy data migrated on'));
  assert.equal(await page.locator('[data-action="rollback-migration"]').count(), 1);
  assert.equal(await page.evaluate(() => localStorage.getItem('anix.v1.favourites')), legacy['anix.v1.favourites']);
  assert.equal(await page.locator('#navWatchlistCount').textContent(), '2');
  assert.equal(await page.locator('#navContinueCount').textContent(), '1');
  // Already migrated: scanning again reports it without duplicating.
  await page.locator('[data-action="migrate-legacy"]').click();
  await page.waitForFunction(() => document.getElementById('toast').textContent.includes('Legacy data is already migrated.'));
  assert.equal(await page.locator('#navWatchlistCount').textContent(), '2');

  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  await context.close();
}

async function scenarioResponsive(browser) {
  console.log('Scenario 6: mobile and tablet layout, sidebar, detail, episodes and player fit');
  const { context, page, pageErrors } = await newPage(browser, { viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(9000);
  const expectNoHorizontalOverflow = async (label) => {
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      innerWidth: window.innerWidth
    }));
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, label + ': no horizontal overflow (' + JSON.stringify(metrics) + ')');
  };

  await gotoApp(page);
  await waitForHome(page);
  await expectNoHorizontalOverflow('home mobile');
  assert.equal(await page.locator('#menuBtn').isVisible(), true, 'menu button visible on mobile');
  assert.equal(await page.locator('.mobile-nav').isVisible(), true, 'bottom navigation visible on mobile');
  const sidebarBefore = await page.locator('#sidebar').evaluate((el) => el.getBoundingClientRect().right);
  assert.ok(sidebarBefore <= 1, 'sidebar starts off-screen (right=' + sidebarBefore + ')');
  const navRect = await page.locator('.mobile-nav').boundingBox();
  assert.ok(navRect && navRect.y + navRect.height <= 845 && navRect.y > 600, 'bottom nav sits at the bottom of the viewport');
  // Hero controls stay inside the viewport.
  const heroRect = await page.locator('#heroBox .hero').boundingBox();
  assert.ok(heroRect && heroRect.width <= 390 && heroRect.x >= -1, 'hero fits the mobile viewport');

  // Open the sidebar drawer, navigate to TV, and verify it closes.
  await page.locator('#menuBtn').click();
  await page.waitForFunction(() => document.getElementById('sidebar').classList.contains('open'));
  assert.equal(await page.locator('#menuBtn').getAttribute('aria-expanded'), 'true');
  await page.waitForTimeout(350);
  const sidebarOpenRight = await page.locator('#sidebar').evaluate((el) => el.getBoundingClientRect().right);
  assert.ok(sidebarOpenRight > 100, 'sidebar slides in when opened (right=' + sidebarOpenRight + ')');
  await page.locator('#sidebar a[data-nav="tv"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'TV series catalogue');
  await page.waitForFunction(() => !document.getElementById('sidebar').classList.contains('open'));
  await page.waitForFunction(() => !document.body.classList.contains('modal-open'));
  await page.waitForSelector('#viewRoot .grid .card');
  await expectNoHorizontalOverflow('tv catalogue mobile');

  // Mobile bottom nav navigation.
  await page.locator('.mobile-nav a[href="#/movies"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Movie catalogue');
  await page.waitForSelector('#viewRoot .grid .card');
  await expectNoHorizontalOverflow('movie catalogue mobile');
  const cols = await page.locator('#viewRoot .grid').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length);
  assert.ok(cols >= 2 && cols <= 3, 'movie grid uses ' + cols + ' columns on mobile');
  const cardRects = await page.locator('#viewRoot .grid .card').evaluateAll((cards) => cards.map((card) => { const r = card.getBoundingClientRect(); return { left: r.left, right: r.right }; }));
  assert.ok(cardRects.every((rect) => rect.left >= -1 && rect.right <= 391), 'all cards stay inside the mobile viewport');

  // TV detail, season picker and episodes on mobile.
  await gotoApp(page, '#/title/tv/1399');
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'Game of Thrones');
  await page.waitForSelector('.episode-card');
  await expectNoHorizontalOverflow('tv detail mobile');
  assert.equal(await page.locator('.episode-card').count(), 2);
  const epThumb = await page.locator('.episode-thumb').first().boundingBox();
  assert.ok(epThumb && epThumb.width >= 200 && epThumb.width <= 360, 'episode thumbnail fills the card width on mobile (' + epThumb.width + 'px)');
  const epCardRect = await page.locator('.episode-card').first().boundingBox();
  assert.ok(epCardRect.x >= -1 && epCardRect.x + epCardRect.width <= 391, 'episode card fits the mobile viewport');
  const epMainRect = await page.locator('.episode-card .episode-main').first().boundingBox();
  assert.ok(epMainRect.y >= epThumb.y + epThumb.height - 2, 'episode info stacks below the thumbnail on mobile');
  const seasonRects = await page.locator('.season-picker a.chip').evaluateAll((chips) => chips.map((chip) => { const r = chip.getBoundingClientRect(); return { left: r.left, right: r.right }; }));
  assert.ok(seasonRects.every((r) => r.left >= -1 && r.right <= 391), 'season chips wrap inside the viewport');

  // Player overlay fits the mobile viewport with a 16:9 frame and one iframe.
  await page.locator('.detail-actions .btn-primary').click();
  await page.waitForSelector('#playerOverlay.show #anixPlayerFrame');
  await waitPlayerReady(page, 'CineSrc');
  await page.waitForTimeout(250);
  const frameRect = await page.locator('#playerMount .player-frame').boundingBox();
  assert.ok(frameRect && frameRect.width > 300 && frameRect.width <= 390, 'player frame fits viewport width (' + (frameRect && frameRect.width) + 'px)');
  const ratio = frameRect.width / frameRect.height;
  assert.ok(Math.abs(ratio - 16 / 9) < 0.08, 'player frame keeps 16:9 ratio (' + ratio.toFixed(3) + ')');
  assert.equal(await page.locator('#playerMount iframe').count(), 1);
  await expectNoHorizontalOverflow('player open mobile');
  const closeRect = await page.locator('#playerClose').boundingBox();
  assert.ok(closeRect && closeRect.x >= 0 && closeRect.x + closeRect.width <= 390 && closeRect.y >= 0, 'close button reachable on mobile');
  // Mobile episode drawer fits the viewport and closes after choosing an episode.
  await page.locator('#playerEpisodesBtn').click();
  await page.waitForSelector('#episodeDrawer:not(.hidden) .drawer-episode');
  await expectNoHorizontalOverflow('episode drawer open mobile');
  const drawerBox = await page.locator('#episodeDrawer').boundingBox();
  assert.ok(drawerBox && drawerBox.x >= -1 && drawerBox.x + drawerBox.width <= 391, 'episode drawer fits the mobile viewport (' + JSON.stringify(drawerBox) + ')');
  const drawerRowBox = await page.locator('#episodeDrawer .drawer-episode').first().boundingBox();
  assert.ok(drawerRowBox && drawerRowBox.x >= -1 && drawerRowBox.x + drawerRowBox.width <= 391, 'drawer episode rows fit the mobile viewport');
  await page.locator('#episodeDrawer .drawer-episode').nth(1).click();
  await waitForCondition(page, () => { const p = window.AnixApp.getPlayer().getState(); return p.media.season === 1 && p.media.episode === 2; });
  await waitPlayerReady(page, 'CineSrc');
  await waitForCondition(page, () => document.querySelector('#episodeDrawer').classList.contains('hidden'));
  assert.equal(await page.locator('#playerMount iframe').count(), 1);
  await page.locator('#playerClose').click();
  await waitPlayerClosed(page);

  // Tablet breakpoint.
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.evaluate(() => { window.location.hash = '#/home'; });
  await waitForHome(page);
  await expectNoHorizontalOverflow('home tablet');
  await page.evaluate(() => { window.location.hash = '#/title/movie/603'; });
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'The Matrix');
  await expectNoHorizontalOverflow('movie detail tablet');
  assert.ok(await page.locator('.shelf .card').count() >= 2);

  // Reset to phone size and check landscape phone home.
  await page.setViewportSize({ width: 844, height: 390 });
  await page.evaluate(() => { window.location.hash = '#/home'; });
  await waitForHome(page);
  await expectNoHorizontalOverflow('home phone landscape');

  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  await context.close();
}

async function waitForCinesrcEpisode(page, season, episode, t) {
  await page.waitForFunction(([s, e, time]) => {
    const frame = document.querySelector('#anixPlayerFrame');
    if (!frame) return false;
    try {
      const url = new URL(frame.src);
      return url.pathname === '/embed/tv/1399' && url.searchParams.get('s') === String(s) && url.searchParams.get('e') === String(e) && (time == null || url.searchParams.get('t') === String(time));
    } catch (error) { return false; }
  }, [season, episode, t == null ? null : t], { timeout: 8000 });
  return cinesrcFrame(page);
}

async function scenarioEpisodeDrawer(browser) {
  console.log('Scenario 7: episode drawer, season switching, search/filter, progress restore, last watched and pagination');
  const { context, page, tmdb, routes, pageErrors } = await newPage(browser);
  page.setDefaultTimeout(9000);
  await gotoApp(page, '#/title/tv/1399');
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'Game of Thrones');
  await page.waitForSelector('.episode-card');
  await page.locator('.detail-actions .btn-primary').click();
  await page.waitForSelector('#playerOverlay.show #anixPlayerFrame');
  await waitPlayerReady(page, 'CineSrc');
  assert.equal(await page.locator('#playerEpisodesBtn').isVisible(), true, 'episodes toggle is visible for TV playback');
  assert.equal(await page.locator('#episodeDrawer').evaluate((el) => el.classList.contains('hidden')), true);
  await page.locator('#playerEpisodesBtn').click();
  await page.waitForSelector('#episodeDrawer:not(.hidden) .drawer-episode');
  assert.equal(await page.locator('#episodeDrawer .drawer-episode').count(), 2);
  const firstRow = page.locator('#episodeDrawer .drawer-episode').first();
  const firstText = await firstRow.textContent();
  assert.ok(firstText.includes('S1 E1') && firstText.includes('Winter Is Coming'), 'drawer row: ' + firstText);
  assert.ok(firstText.includes('Eddard Stark is torn between family and duty.'), 'drawer shows episode description');
  assert.ok(firstText.includes('1h 2m'), 'drawer shows runtime');
  assert.equal(await firstRow.getAttribute('aria-current'), 'true');
  assert.ok(await firstRow.evaluate((el) => el.classList.contains('playing')));
  assert.ok(firstText.includes('Now playing'));
  const seasonOptions = await page.locator('#episodeSeasonSelect option').allTextContents();
  assert.ok(seasonOptions.some((text) => text.includes('Specials')) && seasonOptions.some((text) => text.includes('Season 1')) && seasonOptions.some((text) => text.includes('Season 2')), 'all seasons listed: ' + seasonOptions.join(' | '));

  // Switch seasons and play S2 E1 directly from the drawer.
  await page.locator('#episodeSeasonSelect').selectOption('2');
  await page.waitForFunction(() => document.querySelectorAll('#episodeDrawer .drawer-episode').length === 1 && document.querySelector('#episodeDrawer .drawer-episode').textContent.includes('The North Remembers'));
  const s2Row = page.locator('#episodeDrawer .drawer-episode').first();
  const s2Text = await s2Row.textContent();
  assert.ok(s2Text.includes('S2 E1') && s2Text.includes('Tyrion arrives') && s2Text.includes('53m'), 'season 2 row: ' + s2Text);
  await s2Row.click();
  const s2Frame = await waitForCinesrcEpisode(page, 2, 1, null);
  assert.equal(frameCinesrcUrl(s2Frame).params.get('t'), null, 'fresh episode has no resume time');
  await waitPlayerReady(page, 'CineSrc');
  await page.waitForFunction(() => document.querySelector('#playerMount .episode-label').textContent === 'S2 E1 · The North Remembers');
  await page.waitForFunction(() => {
    const row = document.querySelector('#episodeDrawer .drawer-episode');
    return row && row.classList.contains('playing') && row.getAttribute('aria-current') === 'true' && /S2 E1/.test(row.textContent);
  });
  assert.equal(await page.locator('#playerMount iframe').count(), 1);

  // Search and filter inside the drawer.
  await page.locator('#episodeSearch').fill('north');
  await page.waitForFunction(() => document.querySelectorAll('#episodeDrawer .drawer-episode').length === 1 && document.querySelector('#episodeDrawer .drawer-episode').textContent.includes('The North Remembers'));
  await page.locator('#episodeSearch').fill('zzzz');
  await page.waitForFunction(() => document.querySelector('#episodeDrawerList').textContent.includes('No episodes match this search or filter.'));
  assert.equal(await page.locator('#episodeDrawer .drawer-episode').count(), 0);
  await page.locator('#episodeSearch').fill('');
  await page.waitForFunction(() => document.querySelectorAll('#episodeDrawer .drawer-episode').length === 1);

  // Save progress on S2 E1, switch away and back: the saved position is restored.
  await s2Frame.evaluate(() => window.__emit({ type: 'cinesrc:timeupdate', currentTime: 100, duration: 3600 }));
  await waitForCondition(page, async () => { const p = await window.AnixStore.getProgress('tv:1399:s2:e1'); return Boolean(p && p.currentTime === 100 && p.completed === false); });
  await page.locator('#episodeSeasonSelect').selectOption('1');
  await page.waitForFunction(() => document.querySelectorAll('#episodeDrawer .drawer-episode').length === 2);
  await page.locator('#episodeDrawer .drawer-episode', { hasText: 'The Kingsroad' }).click();
  await waitForCinesrcEpisode(page, 1, 2, null);
  await waitPlayerReady(page, 'CineSrc');
  await page.locator('#episodeSeasonSelect').selectOption('2');
  await page.waitForFunction(() => document.querySelectorAll('#episodeDrawer .drawer-episode').length === 1);
  await page.locator('#episodeDrawer .drawer-episode').first().click();
  const restoredFrame = await waitForCinesrcEpisode(page, 2, 1, 100);
  assert.equal(frameCinesrcUrl(restoredFrame).params.get('continueprompt'), 'true');
  await waitPlayerReady(page, 'CineSrc');

  // Closing and reopening the show restores the last watched episode from detail.
  await page.locator('#playerClose').click();
  await waitPlayerClosed(page);
  assert.ok(await page.locator('#episodeDrawer').evaluate((el) => el.classList.contains('hidden')), 'drawer closes with the player');
  await page.goto(BASE + PAGE_PATH + '#/title/tv/1399', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'Game of Thrones');
  await page.waitForSelector('.episode-card');
  await page.waitForFunction(() => { const btn = document.querySelector('.detail-actions .btn-primary'); return btn && btn.textContent.includes('Resume S2 E1'); });
  assert.equal(await page.locator('.season-picker a.chip.active').textContent(), 'Season 2 · 1', 'detail opens the last watched season');
  await page.locator('.detail-actions .btn-primary').click();
  await page.waitForSelector('#playerOverlay.show #anixPlayerFrame');
  const reopenFrame = await waitForCinesrcEpisode(page, 2, 1, 100);
  assert.equal(frameCinesrcUrl(reopenFrame).params.get('s'), '2');
  await waitPlayerReady(page, 'CineSrc');

  // Mark the episode completed, check Watched tag and drawer filters.
  const liveFrame = await cinesrcFrame(page, 'cinesrc.st/embed/tv/1399');
  await liveFrame.evaluate(() => window.__emit({ type: 'cinesrc:ended' }));
  await waitForCondition(page, async () => { const p = await window.AnixStore.getProgress('tv:1399:s2:e1'); return Boolean(p && p.completed === true); });
  await page.locator('#playerEpisodesBtn').click();
  await page.waitForSelector('#episodeDrawer:not(.hidden) .drawer-episode');
  await page.waitForFunction(() => { const sel = document.querySelector('#episodeSeasonSelect'); return sel && sel.value === '2'; });
  const watchedRow = await page.locator('#episodeDrawer .drawer-episode').textContent();
  assert.ok(watchedRow.includes('Watched') && watchedRow.includes('Completed'), 'watched state shown in drawer: ' + watchedRow);
  assert.equal(await page.locator('#episodeDrawer .drawer-episode .drawer-tag.done').count(), 1);
  await page.locator('#episodeFilter').selectOption('completed');
  await page.waitForFunction(() => document.querySelectorAll('#episodeDrawer .drawer-episode').length === 1);
  await page.locator('#episodeFilter').selectOption('unwatched');
  await page.waitForFunction(() => document.querySelector('#episodeDrawerList').textContent.includes('No episodes match this search or filter.'));
  await page.locator('#episodeFilter').selectOption('all');
  await page.waitForFunction(() => document.querySelectorAll('#episodeDrawer .drawer-episode').length === 1);
  // Escape closes the drawer first, then the player.
  await page.keyboard.press('Escape');
  await waitForCondition(page, () => document.querySelector('#episodeDrawer').classList.contains('hidden'));
  assert.ok(await page.locator('#playerOverlay').evaluate((el) => el.classList.contains('show')), 'first Escape closes only the drawer');
  await page.keyboard.press('Escape');
  await waitPlayerClosed(page);

  // Completed last-watched episode is restored when reopening the show.
  await page.goto(BASE + PAGE_PATH + '#/title/tv/1399', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'Game of Thrones');
  await page.waitForSelector('.episode-card');
  await waitForCondition(page, () => { const btn = document.querySelector('.detail-actions .btn-primary'); return btn && btn.textContent.includes('Play S2 E1'); });
  assert.equal(await page.locator('.season-picker a.chip.active').textContent(), 'Season 2 · 1');
  assert.equal(await page.locator('.episode-card').count(), 1);
  const completedCard = await page.locator('.episode-card').first().textContent();
  assert.ok(completedCard.includes('The North Remembers') && completedCard.includes('Watched'), 'completed episode card: ' + completedCard);

  // Large season: pagination, lazy thumbnails and fallback artwork.
  await page.goto(BASE + PAGE_PATH + '#/title/tv/555', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'Long Show');
  await page.waitForSelector('.episode-card');
  await page.locator('.detail-actions .btn-primary').click();
  await page.waitForSelector('#playerOverlay.show #anixPlayerFrame');
  await waitPlayerReady(page, 'CineSrc');
  await page.locator('#playerEpisodesBtn').click();
  await page.waitForSelector('#episodeDrawer:not(.hidden) .drawer-episode');
  assert.equal(await page.locator('#episodeDrawer .drawer-episode').count(), 40, 'large seasons paginate to 40 episodes');
  assert.equal(await page.locator('#episodeDrawer .drawer-episode img[loading="lazy"]').count(), 40, 'drawer thumbnails are lazy-loaded');
  const fallbackSrc = await page.locator('#episodeDrawer .drawer-episode img').first().getAttribute('src');
  assert.ok(fallbackSrc.startsWith('data:image/svg+xml'), 'missing still uses fallback artwork');
  await page.locator('[data-action="episode-show-more"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#episodeDrawer .drawer-episode').length === 45);
  await page.locator('#episodeSearch').fill('Episode 45');
  await page.waitForFunction(() => document.querySelectorAll('#episodeDrawer .drawer-episode').length === 1 && document.querySelector('#episodeDrawer .drawer-episode').textContent.includes('Episode 45'));
  await page.locator('#episodeDrawer .drawer-episode').first().click();
  await waitForCondition(page, () => { const p = window.AnixApp.getPlayer().getState(); return p.media.season === 1 && p.media.episode === 45; });
  await page.waitForFunction(() => document.querySelector('#playerMount .episode-label').textContent === 'S1 E45 · Episode 45');
  assert.equal(await page.locator('#playerMount iframe').count(), 1);
  await page.keyboard.press('e');
  await waitForCondition(page, () => document.querySelector('#episodeDrawer').classList.contains('hidden'));
  await page.keyboard.press('e');
  await page.waitForSelector('#episodeDrawer:not(.hidden)');
  await page.locator('#playerClose').click();
  await waitPlayerClosed(page);
  assert.ok(await page.locator('#episodeDrawer').evaluate((el) => el.classList.contains('hidden')));
  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  await context.close();
}

async function scenarioRatings(browser) {
  console.log('Scenario 8: TMDB rating display, personal 1-10 ratings, My Ratings filter, persistence, removal and unrated title');
  const { context, page, pageErrors } = await newPage(browser);
  page.setDefaultTimeout(9000);
  await gotoApp(page, '#/title/movie/603');
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'The Matrix');
  await page.waitForSelector('#ratingsSection');
  const tmdbPanel = page.locator('.rating-panel.tmdb-rating');
  const tmdbText = await tmdbPanel.textContent();
  assert.ok(tmdbText.includes('TMDB rating') && tmdbText.includes('8.2') && tmdbText.includes('/10'), 'TMDB rating panel: ' + tmdbText);
  assert.ok(tmdbText.includes('24,000 TMDB votes'), 'TMDB vote count shown: ' + tmdbText);
  assert.equal(await tmdbPanel.locator('.star-row span:not(.off)').count(), 4, '8.2 renders as 4 of 5 filled stars');
  const personalPanel = page.locator('.rating-panel.personal');
  assert.ok((await personalPanel.textContent()).includes('Not rated yet'));
  assert.equal(await personalPanel.locator('.star-btn').count(), 10, 'personal rating offers 1-10');
  assert.equal(await page.locator('#navRatingsCount').textContent(), '0');

  await page.locator('[data-action="set-rating"][data-key="movie:603"][data-score="8"]').click();
  await waitForCondition(page, async () => { const r = await window.AnixStore.getRating('movie:603'); return Boolean(r && r.score === 8); });
  await page.waitForFunction(() => { const el = document.querySelector('.rating-panel.personal .rating-value'); return el && el.textContent === 'Your rating: 8/10'; });
  assert.equal(await page.locator('.rating-panel.personal .star-btn.on').count(), 8);
  assert.equal(await page.locator('.rating-panel.personal .star-btn[data-score="8"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.rating-panel.personal .star-btn[data-score="9"]').getAttribute('aria-pressed'), 'false');
  assert.ok((await page.locator('.detail-meta .pill.user').textContent()).includes('Your rating: 8/10'));
  assert.equal(await page.locator('#navRatingsCount').textContent(), '1');
  assert.ok((await tmdbPanel.textContent()).includes('8.2'), 'personal rating does not replace the TMDB score');

  await page.locator('[data-action="set-rating"][data-key="movie:603"][data-score="10"]').click();
  await waitForCondition(page, async () => { const r = await window.AnixStore.getRating('movie:603'); return Boolean(r && r.score === 10); });
  await page.waitForFunction(() => document.querySelector('.rating-panel.personal .rating-value').textContent === 'Your rating: 10/10');
  assert.equal(await page.locator('.rating-panel.personal .star-btn.on').count(), 10);

  await page.goto(BASE + PAGE_PATH + '#/title/movie/27205', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'Inception');
  await page.locator('[data-action="set-rating"][data-key="movie:27205"][data-score="5"]').click();
  await waitForCondition(page, async () => { const r = await window.AnixStore.getRating('movie:27205'); return Boolean(r && r.score === 5); });
  await page.waitForFunction(() => document.getElementById('navRatingsCount').textContent === '2');

  await page.locator('.sidebar a[data-nav="ratings"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'My ratings');
  await page.waitForSelector('#viewRoot .grid .card');
  assert.equal(await page.locator('#viewRoot .grid .card').count(), 2);
  assert.deepEqual((await page.locator('#viewRoot .grid .card-title').allTextContents()).slice().sort(), ['Inception', 'The Matrix']);
  const userRates = await page.locator('#viewRoot .card-user-rate').allTextContents();
  assert.ok(userRates.includes('You: 10/10') && userRates.includes('You: 5/10'), 'personal score badges: ' + userRates.join(' | '));
  await page.locator('#ratingFilter').selectOption('5');
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 1 && document.querySelector('#viewRoot .grid .card-title').textContent === 'Inception');
  await page.locator('#ratingFilter').selectOption('10');
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 1 && document.querySelector('#viewRoot .grid .card-title').textContent === 'The Matrix');
  await page.locator('#ratingFilter').selectOption('1');
  await page.waitForFunction(() => document.querySelector('#viewRoot .state-box strong') && document.querySelector('#viewRoot .state-box strong').textContent === 'No titles rated 1/10');
  assert.equal(await page.locator('#viewRoot .grid .card').count(), 0);

  // Ratings persist after refresh.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'My ratings');
  await page.waitForSelector('#viewRoot .grid .card');
  assert.equal(await page.locator('#viewRoot .grid .card').count(), 2);
  assert.equal(await page.locator('#ratingFilter').inputValue(), 'all');
  assert.equal(await page.locator('#navRatingsCount').textContent(), '2');

  // Remove one rating from My Ratings and one from the detail page.
  await page.locator('#viewRoot .grid .card', { hasText: 'Inception' }).locator('[data-action="remove-rating"]').click();
  await waitForCondition(page, async () => (await window.AnixStore.getRating('movie:27205')) === null);
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 1);
  assert.equal(await page.locator('#viewRoot .grid .card-title').textContent(), 'The Matrix');
  await page.goto(BASE + PAGE_PATH + '#/title/movie/603', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'The Matrix');
  await page.waitForFunction(() => { const el = document.querySelector('.rating-panel.personal .rating-value'); return el && el.textContent === 'Your rating: 10/10'; });
  await page.locator('[data-action="remove-rating"][data-key="movie:603"]').click();
  await waitForCondition(page, async () => (await window.AnixStore.getRating('movie:603')) === null);
  await page.waitForFunction(() => document.querySelector('.rating-panel.personal .rating-value').textContent === 'Not rated yet');
  assert.equal(await page.locator('.rating-panel.personal .rating-actions [data-action="remove-rating"]').count(), 0);
  assert.equal(await page.locator('#navRatingsCount').textContent(), '0');

  // Unrated title: honest TMDB unavailable state plus missing-poster fallback.
  await page.goto(BASE + PAGE_PATH + '#/title/movie/777', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'Unrated Film');
  await page.waitForSelector('#ratingsSection');
  const unratedPanel = page.locator('.rating-panel.tmdb-rating');
  const unratedText = await unratedPanel.textContent();
  assert.ok(unratedText.includes('Not rated on TMDB yet'), 'unavailable state: ' + unratedText);
  assert.ok(!unratedText.includes('0/10') && !unratedText.includes('votes'), 'no invented score or votes for unrated title');
  assert.equal(await unratedPanel.locator('.rating-score').count(), 0);
  const posterSrc = await page.locator('.detail-poster img').getAttribute('src');
  assert.ok(posterSrc.startsWith('data:image/svg+xml'), 'missing poster uses fallback artwork');
  await page.locator('[data-action="set-rating"][data-key="movie:777"][data-score="6"]').click();
  await waitForCondition(page, async () => { const r = await window.AnixStore.getRating('movie:777'); return Boolean(r && r.score === 6); });
  await page.locator('.sidebar a[data-nav="ratings"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'My ratings');
  await page.waitForSelector('#viewRoot .grid .card');
  assert.equal(await page.locator('#viewRoot .grid .card-title').textContent(), 'Unrated Film');
  assert.ok((await page.locator('#viewRoot .grid .card img').getAttribute('src')).startsWith('data:image/svg+xml'));
  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  await context.close();
}

async function scenarioSearchDiscovery(browser) {
  console.log('Scenario 9: search history, suggestions, debounce, pagination, empty state and clearing history');
  const { context, page, tmdb, pageErrors } = await newPage(browser);
  page.setDefaultTimeout(9000);
  await gotoApp(page);
  await waitForHome(page);
  await page.locator('#searchInput').click();
  await page.locator('#searchInput').type('matrix', { delay: 20 });
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent.indexOf('Results for') === 0);
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 2);
  await waitForCondition(page, async () => (await window.AnixStore.searchHistory()).includes('matrix'));
  assert.ok(await page.evaluate(() => window.AnixApp.state.searchHistory.includes('matrix')));

  await page.locator('#searchInput').click();
  await page.waitForSelector('#searchSuggestions:not(.hidden)');
  const recent = await page.locator('#searchSuggestions .suggest-item[data-suggestion="history"]').allTextContents();
  assert.ok(recent.includes('matrix'), 'recent search suggestion: ' + recent.join(' | '));
  const titleSuggestions = await page.locator('#searchSuggestions .suggest-item[data-suggestion="title"]').allTextContents();
  assert.ok(titleSuggestions.some((text) => text.includes('The Matrix')) && titleSuggestions.some((text) => text.includes('Matrix: The Series')), 'title suggestions: ' + titleSuggestions.join(' | '));
  await page.keyboard.press('Escape');
  await waitForCondition(page, () => document.querySelector('#searchSuggestions').classList.contains('hidden'));

  const searchCallsBefore = tmdb.log.filter((entry) => entry.type === 'search').length;
  // Type and click the matching title suggestion in one synchronous step so the
  // pending debounce timer cannot fire between the two browser actions.
  const suggestionPick = await page.evaluate(() => {
    const input = document.getElementById('searchInput');
    input.focus();
    input.value = 'mat';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const suggestion = document.querySelector('#searchSuggestions .suggest-item[data-suggestion="title"][data-key="movie:603"]');
    const rendered = Boolean(suggestion && document.querySelector('#searchSuggestions') && !document.querySelector('#searchSuggestions').classList.contains('hidden'));
    if (suggestion) suggestion.click();
    return { rendered };
  });
  assert.equal(suggestionPick.rendered, true, 'The Matrix title suggestion is rendered for "mat"');
  await page.waitForFunction(() => window.location.hash === '#/title/movie/603');
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'The Matrix');
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.location.hash), '#/title/movie/603', 'pending debounce timer cleared by a title suggestion click');
  assert.equal(tmdb.log.filter((entry) => entry.type === 'search').length, searchCallsBefore, 'suggestions add no extra TMDB search requests');

  // Search landing page and recent-search chip in the same session.
  await page.evaluate(() => { window.location.hash = '#/search'; });
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Find something to watch');
  assert.ok((await page.locator('#viewRoot').textContent()).includes('Recent searches'));
  assert.equal(await page.locator('[data-suggestion="history"][data-query="matrix"]').count(), 1);
  assert.equal(await page.locator('[data-action="clear-search-history"]').count(), 1);
  await page.locator('[data-suggestion="history"][data-query="matrix"]').click();
  await page.waitForFunction(() => window.location.hash.includes('q=matrix'));
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 2);
  await waitForCondition(page, async () => { const list = await window.AnixStore.searchHistory(); return list.length === 1 && list[0] === 'matrix'; });

  // Pagination.
  await page.locator('#searchInput').fill('page');
  await page.waitForFunction(() => window.location.hash.includes('q=page'), null, { timeout: 8000 });
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 2);
  assert.equal(await page.locator('[data-action="load-more-search"]').count(), 1);
  await page.locator('[data-action="load-more-search"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#viewRoot .grid .card').length === 3);
  assert.deepEqual((await page.locator('#viewRoot .grid .card-title').allTextContents()).slice().sort(), ['Game of Thrones', 'Inception', 'The Matrix']);
  assert.equal(await page.locator('[data-action="load-more-search"]').count(), 0);
  assert.deepEqual(tmdb.log.filter((entry) => entry.type === 'search' && entry.q.q === 'page').map((entry) => entry.q.page), ['1', '2']);

  // Empty state.
  await page.locator('#searchInput').fill('zzzz');
  await page.waitForFunction(() => window.location.hash.includes('q=zzzz'), null, { timeout: 8000 });
  await page.waitForFunction(() => document.querySelector('#viewRoot .state-box strong') && document.querySelector('#viewRoot .state-box strong').textContent === 'No titles found');
  assert.equal(await page.locator('#viewRoot .grid .card').count(), 0);

  // Clear history from the landing page.
  await page.evaluate(() => { window.location.hash = '#/search'; });
  await page.waitForSelector('[data-action="clear-search-history"]');
  await page.locator('[data-action="clear-search-history"]').click();
  await waitForCondition(page, async () => (await window.AnixStore.searchHistory()).length === 0);
  await page.waitForFunction(() => !document.querySelector('#viewRoot [data-action="clear-search-history"]'));
  await page.waitForFunction(() => document.getElementById('toast').textContent.includes('Search history cleared'));
  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  await context.close();
}

async function scenarioDiagnosticsAndProviders(browser) {
  console.log('Scenario 10: diagnostics statuses, provider health, blocked-provider handling, TMDB errors, proxy failure');
  const { context, page, tmdb, routes, pageErrors } = await newPage(browser);
  page.setDefaultTimeout(9000);
  routes.options.providerStatus = { 'cinesrc.st': 200, 'vidsrc.ir': 403, 'vidsrc2.ru': 0, 'vidsrc.sh': 200 };
  await gotoApp(page, '#/diagnostics');
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Diagnostics');
  assert.equal(await page.locator('.diag-card').count(), 8, 'eight separate diagnostic checks');
  for (const label of ['Backend availability', 'Anix API availability', 'TMDB authentication', 'TMDB search', 'TMDB details', 'Provider configuration', 'Provider availability', 'Proxy connectivity']) {
    assert.ok((await page.locator('.diag-grid').textContent()).includes(label), 'diagnostics includes ' + label);
  }
  await page.locator('[data-action="run-diagnostics"]').click();
  await waitForCondition(page, () => {
    const button = document.querySelector('[data-action="run-diagnostics"]');
    const cards = Array.from(document.querySelectorAll('.diag-card'));
    return button && !button.disabled && cards.length === 8 && cards.every((card) => !card.classList.contains('pending'));
  }, null, 12000);
  const card = (id) => page.locator(`.diag-card[data-diag="${id}"]`);
  for (const id of ['backend', 'anixApi', 'tmdbAuth', 'tmdbSearch', 'tmdbDetails', 'providerConfig', 'providers', 'proxy']) {
    const text = await card(id).textContent();
    assert.ok((await card(id).getAttribute('class')).includes('ok'), id + ' should pass: ' + text);
    assert.ok(text.includes('Working'), id + ' shows Working: ' + text);
  }
  assert.ok((await card('anixApi').textContent()).includes('HTTP 200'));
  assert.ok((await card('tmdbAuth').textContent()).includes('Anix HTTP 200 · TMDB HTTP 200'));
  assert.ok((await card('tmdbSearch').textContent()).includes('2 results'));
  assert.ok((await card('tmdbDetails').textContent()).includes('The Matrix'));
  assert.ok(/Allowlisted hosts: \d+/.test(await card('proxy').textContent()));
  const subRows = await card('providers').locator('.diag-sub-row').allTextContents();
  assert.equal(subRows.length, 4);
  assert.ok(subRows[0].includes('CineSrc') && subRows[0].includes('Working') && subRows[0].includes('HTTP 200'), 'provider row 1: ' + subRows[0]);
  assert.ok(subRows[1].includes('VidSrc (ir)') && subRows[1].includes('Unavailable') && subRows[1].includes('HTTP 403'), 'provider row 2: ' + subRows[1]);
  assert.ok(subRows[2].includes('VidSrc (ru)') && subRows[2].includes('Unavailable'), 'provider row 3: ' + subRows[2]);
  assert.ok(subRows[3].includes('VidSrc (sh)') && subRows[3].includes('Working') && subRows[3].includes('HTTP 200'), 'provider row 4: ' + subRows[3]);
  const probes = routes.requests.proxy.filter((entry) => entry.url.includes('/embed/movie/603'));
  assert.equal(probes.length, 4, 'one availability probe per provider');
  assert.ok(probes.every((entry) => entry.method === 'HEAD'), 'availability checks use HEAD through /api/web');
  assert.deepEqual(probes.map((entry) => new URL(entry.url).hostname).sort(), ['cinesrc.st', 'vidsrc.ir', 'vidsrc.sh', 'vidsrc2.ru']);

  // Provider page shows the cached health states; a blocked preferred provider is skipped.
  await page.locator('.sidebar a[data-nav="providers"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Providers & settings');
  assert.deepEqual(await page.locator('.provider-card .provider-health .badge').allTextContents(), ['Working', 'Unavailable', 'Unavailable', 'Working']);
  assert.ok((await page.locator('.provider-card').nth(1).textContent()).includes('HTTP 403'));
  await page.locator('[data-pref="preferredProvider"]').selectOption('vidsrc-ir');
  await waitForCondition(page, async () => (await window.AnixStore.getPrefs()).preferredProvider === 'vidsrc-ir');
  await page.locator('.sidebar a[data-nav="movies"]').click();
  await page.waitForSelector('#viewRoot .grid .card-title');
  await page.locator('#viewRoot .grid .card-title', { hasText: 'The Matrix' }).first().click();
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'The Matrix');
  await page.locator('.detail-actions .btn-primary').click();
  await page.waitForSelector('#playerOverlay.show #anixPlayerFrame');
  await waitForCondition(page, () => window.AnixApp.getPlayer().getState().providerId === 'cinesrc');
  assert.equal(await page.locator('#playerMount .source-btn.active').getAttribute('data-provider'), 'cinesrc', 'blocked preferred provider is not selected');
  assert.equal(routes.requests.vidsrc.length, 0, 'blocked provider is not loaded');
  await waitPlayerReady(page, 'CineSrc');

  // Manual switch to a blocked provider is refused with a clear notice.
  await page.locator('#playerMount .source-btn[data-provider="vidsrc-ir"]').click();
  await page.waitForFunction(() => /failed its last availability check/i.test(document.querySelector('#playerMount .player-notice').textContent || ''));
  assert.equal(await page.locator('#playerMount .source-btn.active').getAttribute('data-provider'), 'cinesrc');
  assert.equal(await page.locator('#playerMount iframe').count(), 1);

  // Automatic fallback skips blocked providers and lands on the healthy mirror.
  const csFrame = await cinesrcFrame(page);
  await csFrame.evaluate(() => window.__emit({ type: 'cinesrc:error', error: 'Stream unavailable' }));
  await waitForIframeSrc(page, 'https://vidsrc.sh/embed/movie/603');
  await waitForCondition(page, () => window.AnixApp.getPlayer().getState().providerId === 'vidsrc-sh');
  assert.equal(await page.locator('#playerMount iframe').count(), 1);
  assert.ok((await page.locator('#playerMount .player-notice').textContent()).includes('CineSrc did not load. Switched to VidSrc (sh).'));
  await page.locator('#playerClose').click();
  await waitPlayerClosed(page);

  // TMDB check failures and malformed responses are reported accurately.
  tmdb.state.diagnosticsChecks = {
    tmdbAuth: { ok: false, status: 401, code: 'TMDB_AUTH_ERROR', error: 'TMDB responded with HTTP 401.' },
    tmdbSearch: { ok: false, status: 200, code: 'INVALID_RESPONSE', error: 'TMDB search response was malformed.' },
    tmdbDetails: { ok: false, status: 500, code: 'UPSTREAM_ERROR', error: 'TMDB responded with HTTP 500.' }
  };
  await page.locator('.sidebar a[data-nav="diagnostics"]').click();
  await page.waitForFunction(() => document.querySelector('.view-head h1') && document.querySelector('.view-head h1').textContent === 'Diagnostics');
  await page.locator('[data-action="run-diagnostics"]').click();
  await waitForCondition(page, () => {
    const button = document.querySelector('[data-action="run-diagnostics"]');
    const details = document.querySelector('.diag-card[data-diag="tmdbDetails"]');
    return button && !button.disabled && details && details.classList.contains('fail');
  }, null, 12000);
  const authText = await card('tmdbAuth').textContent();
  assert.ok(authText.includes('Failed') && authText.includes('Anix HTTP 200 · TMDB HTTP 401') && authText.includes('TMDB_AUTH_ERROR'), 'auth failure card: ' + authText);
  const searchFailText = await card('tmdbSearch').textContent();
  assert.ok(searchFailText.includes('Failed') && searchFailText.includes('TMDB HTTP 200') && searchFailText.includes('INVALID_RESPONSE'), 'malformed search card: ' + searchFailText);
  const detailsFailText = await card('tmdbDetails').textContent();
  assert.ok(detailsFailText.includes('Failed') && detailsFailText.includes('TMDB HTTP 500') && detailsFailText.includes('UPSTREAM_ERROR'), 'details failure card: ' + detailsFailText);

  // Proxy outage: proxy and provider cards fail; no cached provider stays Working.
  routes.options.proxyFail = true;
  await page.locator('[data-action="run-diagnostics"]').click();
  await waitForCondition(page, () => {
    const button = document.querySelector('[data-action="run-diagnostics"]');
    const proxy = document.querySelector('.diag-card[data-diag="proxy"]');
    const providers = document.querySelector('.diag-card[data-diag="providers"]');
    return button && !button.disabled && proxy && proxy.classList.contains('fail') && providers && providers.classList.contains('fail');
  }, null, 12000);
  const proxyText = await card('proxy').textContent();
  assert.ok(proxyText.includes('Failed') && /Could not reach the server|Failed to fetch|NetworkError/i.test(proxyText), 'proxy failure card: ' + proxyText);
  const providersFailText = await card('providers').textContent();
  assert.ok(providersFailText.includes('Failed') && providersFailText.includes('0 of 4 provider endpoints reachable'), 'providers failure card: ' + providersFailText);
  assert.equal(await card('providers').locator('.diag-sub-row .badge.bad').count(), 4);

  // Every provider is now blocked: playback refuses to start with a clear message.
  await page.locator('.sidebar a[data-nav="movies"]').click();
  await page.waitForSelector('#viewRoot .grid .card-title');
  await page.locator('#viewRoot .grid .card-title', { hasText: 'The Matrix' }).first().click();
  await page.waitForFunction(() => document.querySelector('.detail-title') && document.querySelector('.detail-title').textContent === 'The Matrix');
  await page.locator('.detail-actions .btn-primary').click();
  await page.waitForFunction(() => document.getElementById('toast').textContent.includes('All playback providers failed their last availability check.'));
  assert.ok(await page.locator('#playerOverlay').evaluate((el) => !el.classList.contains('show')), 'player does not open when every provider is blocked');
  assert.equal(await page.locator('#playerMount iframe').count(), 0);
  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  await context.close();
}

async function main() {
  console.log('Starting local Anix server on ' + BASE + ' …');
  const server = spawn(process.execPath, ['proxy-server.mjs'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1' }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  server.stdout.on('data', (chunk) => { serverLog += String(chunk); });
  server.stderr.on('data', (chunk) => { serverLog += String(chunk); });
  let serverError = null;
  server.on('exit', (code) => { if (code != null && code !== 0) serverError = 'server exited with code ' + code; });
  try {
    await waitForServer();
    if (serverError) throw new Error(serverError + '\n' + serverLog);
    await withBrowser(async (browser) => {
      await scenarioMainFlow(browser);
      await scenarioFallbackAndNetwork(browser);
      await scenarioNotConfigured(browser);
      await scenarioNetworkRecovery(browser);
      await scenarioLegacyMigration(browser);
      await scenarioResponsive(browser);
      await scenarioEpisodeDrawer(browser);
      await scenarioRatings(browser);
      await scenarioSearchDiscovery(browser);
      await scenarioDiagnosticsAndProviders(browser);
    });
    console.log('Anix browser smoke tests passed: desktop flow, CineSrc protocol, TV episodes, fallback, persistence, settings, network errors, legacy migration/rollback, responsive layouts, episode drawer, ratings, search discovery and diagnostics/provider checks.');
  } catch (error) {
    console.error('\nAnix browser smoke test failed:', error && error.stack || error);
    if (serverLog) console.error('\n--- server log ---\n' + serverLog.slice(-4000));
    process.exitCode = 1;
  } finally {
    try { server.kill(); } catch (error) {}
  }
}

main();

module.exports = { BASE, PAGE_PATH };
