import assert from 'node:assert/strict';
import handler, { clearCache, buildUpstreamRequest, TMDB_BASE } from '../netlify/functions/anix.mjs';

// Offline tests for the Anix TMDB metadata function.
const realFetch = globalThis.fetch;
const ENV_KEYS = ['TMDB_API_KEY', 'TMDB_ACCESS_TOKEN'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function setEnv(values) {
  for (const key of ENV_KEYS) {
    if (values[key] === undefined || values[key] === null) delete process.env[key];
    else process.env[key] = values[key];
  }
}
function restoreEnv() {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
}

let fetchCalls = [];
let fetchReply = null;
function mockFetch(impl) {
  fetchCalls = [];
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init: init || {} });
    if (impl) return impl(String(url), init || {});
    return new Response(JSON.stringify({ ok: true, source: 'mock' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}
function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
async function call(query, options = {}) {
  const url = 'https://anix.test/api/anix' + (query ? '?' + query : '');
  return handler(new Request(url, { method: options.method || 'GET' }), { ip: '127.0.0.1' });
}
async function expectJson(response, status) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('content-type') || '', /application\/json/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  return response.json();
}
function lastUrl() {
  assert.ok(fetchCalls.length, 'expected an upstream fetch');
  return new URL(fetchCalls[fetchCalls.length - 1].url);
}

try {
  /* ---------- unconfigured server ---------- */
  setEnv({});
  mockFetch();
  clearCache();
  const healthOff = await expectJson(await call('type=health'), 200);
  assert.equal(healthOff.ok, true);
  assert.equal(healthOff.configured, false);
  assert.equal(healthOff.service, 'Anix TMDB API');
  for (const route of ['health', 'diagnostics', 'genres', 'lists', 'list', 'search', 'discover', 'details', 'season', 'recommendations']) assert.ok(healthOff.routes.includes(route), `health routes include ${route}`);
  assert.equal(fetchCalls.length, 0, 'health must not call TMDB');

  /* ---------- diagnostics without credentials ---------- */
  const diagOffRes = await call('type=diagnostics');
  const diagOffCache = diagOffRes.headers.get('cache-control') || '';
  assert.match(diagOffCache, /no-store/, 'diagnostics are not cached');
  const diagOff = await expectJson(diagOffRes, 200);
  assert.equal(diagOff.ok, true);
  assert.equal(diagOff.credentials.configured, false);
  assert.equal(diagOff.credentials.mode, 'none');
  for (const key of ['tmdbAuth', 'tmdbSearch', 'tmdbDetails']) {
    assert.equal(diagOff.checks[key].ok, false, `${key} reports failure when unconfigured`);
    assert.equal(diagOff.checks[key].status, 0);
    assert.equal(diagOff.checks[key].code, 'TMDB_NOT_CONFIGURED');
  }
  assert.equal(fetchCalls.length, 0, 'unconfigured diagnostics must not call TMDB');

  const notConfigured = await expectJson(await call('type=list&media=movie&category=popular'), 503);
  assert.equal(notConfigured.ok, false);
  assert.equal(notConfigured.code, 'TMDB_NOT_CONFIGURED');
  assert.match(notConfigured.error, /TMDB_API_KEY or TMDB_ACCESS_TOKEN/);
  assert.equal(fetchCalls.length, 0, 'no upstream call without credentials');

  /* ---------- upstream request mapping with API key ---------- */
  setEnv({ TMDB_API_KEY: 'test-api-key-secret', TMDB_ACCESS_TOKEN: undefined });
  clearCache();
  mockFetch();
  const healthOn = await expectJson(await call('type=health'), 200);
  assert.equal(healthOn.configured, true);
  assert.ok(!JSON.stringify(healthOn).includes('test-api-key-secret'), 'health must not leak the key');

  const popular = await expectJson(await call('type=list&media=movie&category=popular&page=2'), 200);
  assert.equal(popular.source, 'mock');
  let url = lastUrl();
  assert.equal(url.origin + url.pathname, TMDB_BASE + '/movie/popular');
  assert.equal(url.searchParams.get('page'), '2');
  assert.equal(url.searchParams.get('include_adult'), 'false');
  assert.equal(url.searchParams.get('language'), 'en-US');
  assert.equal(url.searchParams.get('api_key'), 'test-api-key-secret');
  assert.equal(fetchCalls[0].init.method || 'GET', 'GET');
  assert.equal(fetchCalls[0].init.headers.Accept, 'application/json');
  assert.ok(!fetchCalls[0].init.headers.Authorization, 'API key mode does not send Authorization');

  // Cache: same request is served without another upstream fetch.
  const callCount = fetchCalls.length;
  const cached = await expectJson(await call('type=list&media=movie&category=popular&page=2'), 200);
  assert.equal(cached.source, 'mock');
  assert.equal(fetchCalls.length, callCount, 'identical requests are cached');

  for (const [query, expectedPath] of [
    ['type=list&media=movie&category=trending', '/trending/movie/week'],
    ['type=list&media=movie&category=top_rated', '/movie/top_rated'],
    ['type=list&media=movie&category=now_playing', '/movie/now_playing'],
    ['type=list&media=movie&category=upcoming', '/movie/upcoming'],
    ['type=list&media=tv&category=popular', '/tv/popular'],
    ['type=list&media=tv&category=trending', '/trending/tv/week'],
    ['type=list&media=tv&category=top_rated', '/tv/top_rated'],
    ['type=list&media=tv&category=on_the_air', '/tv/on_the_air'],
    ['type=list&media=tv&category=airing_today', '/tv/airing_today'],
    ['type=list&media=all&category=trending', '/trending/all/week']
  ]) {
    const res = await expectJson(await call(query), 200);
    assert.equal(res.source, 'mock');
    url = lastUrl();
    assert.equal(url.pathname, '/3' + expectedPath, query);
  }

  // Search
  await expectJson(await call('type=search&q=' + encodeURIComponent('The Matrix & More') + '&page=3'), 200);
  url = lastUrl();
  assert.equal(url.pathname, '/3/search/multi');
  assert.equal(url.searchParams.get('query'), 'The Matrix & More');
  assert.equal(url.searchParams.get('include_adult'), 'false');
  assert.equal(url.searchParams.get('page'), '3');
  await expectJson(await call('type=search&q=Alien&media=movie'), 200);
  assert.equal(lastUrl().pathname, '/3/search/movie');
  await expectJson(await call('type=search&q=Lost&media=tv'), 200);
  assert.equal(lastUrl().pathname, '/3/search/tv');

  // Discover
  await expectJson(await call('type=discover&media=movie&genre=28&sort=top_rated&page=4'), 200);
  url = lastUrl();
  assert.equal(url.pathname, '/3/discover/movie');
  assert.equal(url.searchParams.get('with_genres'), '28');
  assert.equal(url.searchParams.get('sort_by'), 'vote_average.desc');
  assert.equal(url.searchParams.get('vote_count.gte'), '200');
  assert.equal(url.searchParams.get('include_adult'), 'false');
  assert.equal(url.searchParams.get('page'), '4');
  await expectJson(await call('type=discover&media=tv&sort=recent'), 200);
  url = lastUrl();
  assert.equal(url.pathname, '/3/discover/tv');
  assert.equal(url.searchParams.get('sort_by'), 'first_air_date.desc');
  assert.equal(url.searchParams.get('first_air_date.lte'), 'today');
  assert.ok(!url.searchParams.has('with_genres'));
  await expectJson(await call('type=discover&media=movie&sort=recent&genre=18,35'), 200);
  url = lastUrl();
  assert.equal(url.searchParams.get('primary_release_date.lte'), 'today');
  assert.equal(url.searchParams.get('with_genres'), '18,35');

  // Details
  await expectJson(await call('type=details&media=movie&id=603'), 200);
  url = lastUrl();
  assert.equal(url.pathname, '/3/movie/603');
  assert.equal(url.searchParams.get('language'), 'en-US');
  assert.match(url.searchParams.get('append_to_response'), /credits/);
  assert.match(url.searchParams.get('append_to_response'), /videos/);
  assert.match(url.searchParams.get('append_to_response'), /recommendations/);
  assert.match(url.searchParams.get('append_to_response'), /similar/);
  assert.match(url.searchParams.get('append_to_response'), /external_ids/);
  assert.ok(!/aggregate_credits/.test(url.searchParams.get('append_to_response')));
  await expectJson(await call('type=details&media=tv&id=1399'), 200);
  url = lastUrl();
  assert.equal(url.pathname, '/3/tv/1399');
  assert.match(url.searchParams.get('append_to_response'), /aggregate_credits/);

  // Season (specials season 0 allowed)
  await expectJson(await call('type=season&id=1399&season=0'), 200);
  assert.equal(lastUrl().pathname, '/3/tv/1399/season/0');
  await expectJson(await call('type=season&id=1399&season=2'), 200);
  assert.equal(lastUrl().pathname, '/3/tv/1399/season/2');

  // Recommendations
  await expectJson(await call('type=recommendations&media=tv&id=1399&page=2'), 200);
  url = lastUrl();
  assert.equal(url.pathname, '/3/tv/1399/recommendations');
  assert.equal(url.searchParams.get('page'), '2');

  // Genres aggregate
  fetchCalls = [];
  mockFetch((requestUrl) => {
    if (requestUrl.includes('/genre/movie/list')) return jsonResponse({ genres: [{ id: 28, name: 'Action' }] });
    if (requestUrl.includes('/genre/tv/list')) return jsonResponse({ genres: [{ id: 18, name: 'Drama' }] });
    return jsonResponse({ error: 'unexpected' }, 500);
  });
  clearCache();
  const genres = await expectJson(await call('type=genres'), 200);
  assert.equal(fetchCalls.length, 2);
  assert.deepEqual(genres, { ok: true, movie: [{ id: 28, name: 'Action' }], tv: [{ id: 18, name: 'Drama' }] });

  // Aggregate home lists
  mockFetch((requestUrl) => jsonResponse({ results: [{ id: 1, path: new URL(requestUrl).pathname }] }));
  clearCache();
  const lists = await expectJson(await call('type=lists'), 200);
  for (const key of ['trending', 'popularMovies', 'popularTv', 'recentMovies', 'recentTv']) assert.ok(Array.isArray(lists[key].results), `lists.${key}`);
  assert.deepEqual(fetchCalls.map((entry) => new URL(entry.url).pathname).sort(), [
    '/3/movie/now_playing', '/3/movie/popular', '/3/trending/all/week', '/3/tv/on_the_air', '/3/tv/popular'
  ]);

  // Extra/unknown query parameters never reach TMDB or change the path.
  mockFetch();
  clearCache();
  await expectJson(await call('type=details&media=movie&id=603&append_to_response=../../evil&url=https://evil.example'), 200);
  url = lastUrl();
  assert.equal(url.origin + url.pathname, TMDB_BASE + '/movie/603');
  assert.equal(url.searchParams.get('append_to_response'), 'credits,videos,recommendations,similar,external_ids');
  assert.ok(!url.searchParams.has('url'));

  /* ---------- diagnostics with credentials (mock upstream) ---------- */
  setEnv({ TMDB_ACCESS_TOKEN: 'test-bearer-secret', TMDB_API_KEY: 'ignored-key' });
  clearCache();
  mockFetch((requestUrl) => {
    const path = new URL(requestUrl).pathname;
    if (path === '/3/configuration') return jsonResponse({ images: { secure_base_url: 'https://image.tmdb.org/t/p/' } });
    if (path === '/3/search/multi') return jsonResponse({ results: [{ id: 603 }, { id: 2 }] });
    if (path === '/3/movie/603') return jsonResponse({ id: 603, title: 'The Matrix' });
    return jsonResponse({ status_message: 'Unexpected path' }, 500);
  });
  const diagOn = await expectJson(await call('type=diagnostics'), 200);
  assert.equal(diagOn.ok, true);
  assert.equal(diagOn.credentials.configured, true);
  assert.equal(diagOn.credentials.mode, 'bearer');
  assert.equal(diagOn.checks.tmdbAuth.ok, true);
  assert.equal(diagOn.checks.tmdbAuth.status, 200);
  assert.equal(diagOn.checks.tmdbAuth.imagesConfigured, true);
  assert.equal(diagOn.checks.tmdbSearch.ok, true);
  assert.equal(diagOn.checks.tmdbSearch.status, 200);
  assert.equal(diagOn.checks.tmdbSearch.results, 2);
  assert.equal(diagOn.checks.tmdbDetails.ok, true);
  assert.equal(diagOn.checks.tmdbDetails.status, 200);
  assert.equal(diagOn.checks.tmdbDetails.id, 603);
  assert.equal(diagOn.checks.tmdbDetails.title, 'The Matrix');
  assert.ok(!JSON.stringify(diagOn).includes('test-bearer-secret'), 'diagnostics must not leak the token');
  assert.ok(!JSON.stringify(diagOn).includes('ignored-key'), 'diagnostics must not leak the API key');
  assert.equal(fetchCalls.length, 3, 'diagnostics performs exactly the three live probes');
  assert.ok(fetchCalls.every((entry) => entry.init.headers.Authorization === 'Bearer test-bearer-secret'));
  assert.ok(fetchCalls.every((entry) => !new URL(entry.url).searchParams.has('api_key')), 'bearer probes never add api_key');

  clearCache();
  mockFetch((requestUrl) => {
    const path = new URL(requestUrl).pathname;
    if (path === '/3/configuration') return jsonResponse({ status_message: 'Invalid token' }, 401);
    if (path === '/3/search/multi') return jsonResponse({ unexpected: true });
    if (path === '/3/movie/603') return jsonResponse({ status_message: 'Server down' }, 500);
    return jsonResponse({}, 500);
  });
  const diagFail = await expectJson(await call('type=diagnostics'), 200);
  assert.equal(diagFail.ok, true, 'diagnostics route itself still succeeds');
  assert.equal(diagFail.checks.tmdbAuth.ok, false);
  assert.equal(diagFail.checks.tmdbAuth.status, 401);
  assert.equal(diagFail.checks.tmdbAuth.code, 'TMDB_AUTH_ERROR');
  assert.equal(diagFail.checks.tmdbSearch.ok, false);
  assert.equal(diagFail.checks.tmdbSearch.status, 200);
  assert.equal(diagFail.checks.tmdbSearch.code, 'INVALID_RESPONSE');
  assert.equal(diagFail.checks.tmdbDetails.ok, false);
  assert.equal(diagFail.checks.tmdbDetails.status, 500);
  assert.equal(diagFail.checks.tmdbDetails.code, 'UPSTREAM_ERROR');
  assert.ok(!JSON.stringify(diagFail).includes('test-bearer-secret'));

  /* ---------- bearer token mode ---------- */
  setEnv({ TMDB_ACCESS_TOKEN: 'test-bearer-secret', TMDB_API_KEY: 'ignored-key' });
  clearCache();
  mockFetch();
  const bearerRes = await expectJson(await call('type=list&media=tv&category=popular'), 200);
  assert.equal(bearerRes.source, 'mock');
  url = lastUrl();
  assert.equal(url.searchParams.get('api_key'), null, 'bearer mode must not add api_key to the URL');
  assert.equal(fetchCalls[0].init.headers.Authorization, 'Bearer test-bearer-secret');

  /* ---------- input validation ---------- */
  setEnv({ TMDB_API_KEY: 'test-api-key-secret' });
  clearCache();
  mockFetch();
  const badQueries = [
    ['', 400],
    ['type=unknown', 400],
    ['type=list&media=person&category=popular', 400],
    ['type=list&media=movie&category=on_the_air', 400],
    ['type=list&media=tv&category=nope', 400],
    ['type=list&media=movie&category=popular&page=0', 400],
    ['type=list&media=movie&category=popular&page=501', 400],
    ['type=list&media=movie&category=popular&page=abc', 400],
    ['type=search', 400],
    ['type=search&q=', 400],
    ['type=search&q=' + 'a'.repeat(201), 400],
    ['type=search&q=ok&media=all', 400],
    ['type=search&q=ok&page=-1', 400],
    ['type=discover&media=movie&sort=revenue.desc', 400],
    ['type=discover&media=all&sort=popular', 400],
    ['type=discover&media=movie&sort=popular&genre=28%2Cabc', 400],
    ['type=discover&media=movie&sort=popular&genre=%3Cscript%3E', 400],
    ['type=details&media=movie', 400],
    ['type=details&media=movie&id=abc', 400],
    ['type=details&media=movie&id=603%2Fcredits', 400],
    ['type=details&media=person&id=1', 400],
    ['type=details&media=movie&id=../../etc', 400],
    ['type=season&id=1399', 400],
    ['type=season&id=1399&season=101', 400],
    ['type=season&id=1399&season=1.5', 400],
    ['type=season&id=1399&season=1%2F2', 400],
    ['type=recommendations&media=movie&id=abc', 400],
    ['type=recommendations&media=all&id=1', 400]
  ];
  for (const [query, expectedStatus] of badQueries) {
    const body = await expectJson(await call(query), expectedStatus);
    assert.equal(body.ok, false, query);
    assert.equal(body.code, 'BAD_REQUEST', query);
  }
  assert.equal(fetchCalls.length, 0, 'invalid requests must never reach TMDB');

  mockFetch(() => jsonResponse({ status_message: 'Not found' }, 404));
  const notFound = await expectJson(await call('type=details&media=movie&id=1'), 404);
  assert.equal(notFound.ok, false);
  assert.equal(notFound.code, 'NOT_FOUND');

  const post = await call('type=health', { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD, OPTIONS');
  const options = await call('type=health', { method: 'OPTIONS' });
  assert.equal(options.status, 204);
  const wrongPath = await handler(new Request('https://anix.test/api/other?type=health'), {});
  assert.equal(wrongPath.status, 404);

  /* ---------- upstream error mapping ---------- */
  setEnv({ TMDB_API_KEY: 'test-api-key-secret' });
  const errorCases = [
    [() => jsonResponse({ status_message: 'Invalid API key' }, 401), 502, 'TMDB_AUTH_ERROR'],
    [() => jsonResponse({ status_message: 'Forbidden' }, 403), 502, 'TMDB_AUTH_ERROR'],
    [() => jsonResponse({ status_message: 'Not found' }, 404), 404, 'NOT_FOUND'],
    [() => jsonResponse({ status_message: 'Too many requests' }, 429), 429, 'RATE_LIMITED'],
    [() => jsonResponse({ status_message: 'Server down' }, 500), 502, 'UPSTREAM_ERROR'],
    [() => new Response('<html>not json</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }), 502, 'UPSTREAM_ERROR'],
    [() => { throw new TypeError('network down'); }, 502, 'UPSTREAM_ERROR']
  ];
  for (const [reply, expectedStatus, expectedCode] of errorCases) {
    clearCache();
    mockFetch(() => reply());
    const body = await expectJson(await call('type=list&media=movie&category=popular'), expectedStatus);
    assert.equal(body.ok, false);
    assert.equal(body.code, expectedCode);
    assert.ok(!JSON.stringify(body).includes('test-api-key-secret'), 'errors must not leak the key');
  }

  /* ---------- buildUpstreamRequest helper ---------- */
  const plan = buildUpstreamRequest({ type: 'season', id: '1399', season: '3' });
  assert.equal(plan.requests[0].path, '/tv/1399/season/3');
  assert.throws(() => buildUpstreamRequest({ type: 'search', q: '' }), /query is required/);
  assert.throws(() => buildUpstreamRequest({ type: 'details', media: 'movie', id: 'abc' }), /numeric TMDB id/);

  console.log('Anix TMDB API smoke tests passed: health, diagnostics, credentials, fixed routes, validation, caching and error mapping.');
} finally {
  globalThis.fetch = realFetch;
  restoreEnv();
}
