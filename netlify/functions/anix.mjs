// Anix TMDB metadata API (Netlify Function v2 compatible, shared with proxy-server.mjs).
//
// Security model
//   - Fixed routes only. A request can never choose an arbitrary upstream URL.
//   - TMDB credentials stay in server-side environment variables:
//       TMDB_API_KEY       -> TMDB v3 API key
//       TMDB_ACCESS_TOKEN  -> TMDB v4 read access token (preferred when both are set)
//   - Inputs (media type, TMDB id, season, genre, sort, page, query) are validated
//     against strict allowlists before the upstream URL is built.
//   - Bounded in-memory response cache (no user data is stored).
//
// Routes (GET /api/anix?type=...)
//   health | diagnostics | genres | lists | list | search | discover | details | season | recommendations
//
// Provider embed URLs and playback stay in the browser (games/anix/providers.js).
// This function only returns TMDB metadata.

export const TMDB_BASE = 'https://api.themoviedb.org/3';
export const CACHE_TTL_MS = 5 * 60 * 1000;
export const CACHE_MAX_ENTRIES = 120;

const REQUEST_TIMEOUT_MS = 12000;
const MAX_PAGE = 500;

const MOVIE_LIST_CATEGORIES = Object.freeze({
  trending: '/trending/movie/week',
  popular: '/movie/popular',
  top_rated: '/movie/top_rated',
  now_playing: '/movie/now_playing',
  upcoming: '/movie/upcoming'
});
const TV_LIST_CATEGORIES = Object.freeze({
  trending: '/trending/tv/week',
  popular: '/tv/popular',
  top_rated: '/tv/top_rated',
  on_the_air: '/tv/on_the_air',
  airing_today: '/tv/airing_today'
});
const ALL_LIST_CATEGORIES = Object.freeze({
  trending: '/trending/all/week'
});

const DISCOVER_SORTS = Object.freeze({
  movie: Object.freeze({
    popular: { sort_by: 'popularity.desc' },
    top_rated: { sort_by: 'vote_average.desc', 'vote_count.gte': '200' },
    recent: { sort_by: 'primary_release_date.desc', 'vote_count.gte': '20', 'primary_release_date.lte': 'today' }
  }),
  tv: Object.freeze({
    popular: { sort_by: 'popularity.desc' },
    top_rated: { sort_by: 'vote_average.desc', 'vote_count.gte': '100' },
    recent: { sort_by: 'first_air_date.desc', 'vote_count.gte': '10', 'first_air_date.lte': 'today' }
  })
});
const DISCOVER_SORT_KEYS = new Set(['popular', 'top_rated', 'recent']);
const GENRE_RE = /^\d{1,6}(,\d{1,6}){0,9}$/;
const ID_RE = /^\d{1,10}$/;
const MAX_QUERY_LENGTH = 200;

const cache = new Map();

export function clearCache() {
  cache.clear();
}

export class HttpError extends Error {
  constructor(status, message, code = 'BAD_REQUEST') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function json(status, body, extraHeaders = {}) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...extraHeaders
  };
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
}

function readInt(value, { name, min, max, fallback }) {
  if (value == null || value === '') return fallback;
  if (!/^\d{1,6}$/.test(String(value))) throw new HttpError(400, `Invalid ${name}.`);
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new HttpError(400, `Invalid ${name}.`);
  return number;
}

function readMedia(value, { allowAll = false } = {}) {
  const media = String(value || '').toLowerCase();
  if (media === 'movie' || media === 'tv') return media;
  if (allowAll && media === 'all') return 'all';
  throw new HttpError(400, `Invalid media type. Use "movie"${allowAll ? ', "tv" or "all"' : ' or "tv"'}.`);
}

function readId(value) {
  if (!ID_RE.test(String(value || ''))) throw new HttpError(400, 'A numeric TMDB id is required.');
  return String(value);
}

function getCredentials(env = process.env) {
  const token = String(env.TMDB_ACCESS_TOKEN || '').trim();
  const apiKey = String(env.TMDB_API_KEY || '').trim();
  if (token) return { mode: 'bearer', token };
  if (apiKey) return { mode: 'key', apiKey };
  return null;
}

// Build the fixed upstream request for a validated /api/anix query object.
export function buildUpstreamRequest(query, env = process.env) {
  const type = String(query.type || '').toLowerCase();
  const params = new URLSearchParams();
  params.set('language', 'en-US');

  if (type === 'lists') {
    // Aggregate home lists in one round trip (health stays separate).
    const page = readInt(query.page, { name: 'page', min: 1, max: MAX_PAGE, fallback: 1 });
    params.set('page', String(page));
    return {
      type,
      requests: [
        { key: 'trending', path: '/trending/all/week', params: new URLSearchParams(params) },
        { key: 'popularMovies', path: '/movie/popular', params: new URLSearchParams(params) },
        { key: 'popularTv', path: '/tv/popular', params: new URLSearchParams(params) },
        { key: 'recentMovies', path: '/movie/now_playing', params: new URLSearchParams(params) },
        { key: 'recentTv', path: '/tv/on_the_air', params: new URLSearchParams(params) }
      ]
    };
  }

  if (type === 'genres') {
    return {
      type,
      requests: [
        { key: 'movie', path: '/genre/movie/list', params: new URLSearchParams({ language: 'en-US' }) },
        { key: 'tv', path: '/genre/tv/list', params: new URLSearchParams({ language: 'en-US' }) }
      ]
    };
  }

  if (type === 'list') {
    const media = readMedia(query.media, { allowAll: true });
    const category = String(query.category || '').toLowerCase();
    const table = media === 'movie' ? MOVIE_LIST_CATEGORIES : media === 'tv' ? TV_LIST_CATEGORIES : ALL_LIST_CATEGORIES;
    if (!Object.prototype.hasOwnProperty.call(table, category)) {
      throw new HttpError(400, `Unsupported category "${category || ''}" for ${media}.`);
    }
    const page = readInt(query.page, { name: 'page', min: 1, max: MAX_PAGE, fallback: 1 });
    params.set('page', String(page));
    if (category !== 'trending') params.set('include_adult', 'false');
    return { type, media, category, requests: [{ key: 'data', path: table[category], params }] };
  }

  if (type === 'search') {
    const q = String(query.q || '').trim();
    if (!q) throw new HttpError(400, 'A search query is required.');
    if (q.length > MAX_QUERY_LENGTH) throw new HttpError(400, 'Search query is too long.');
    const page = readInt(query.page, { name: 'page', min: 1, max: MAX_PAGE, fallback: 1 });
    const media = query.media ? readMedia(query.media) : 'all';
    const path = media === 'movie' ? '/search/movie' : media === 'tv' ? '/search/tv' : '/search/multi';
    params.set('query', q);
    params.set('include_adult', 'false');
    params.set('page', String(page));
    return { type, media, q, page, requests: [{ key: 'data', path, params }] };
  }

  if (type === 'discover') {
    const media = readMedia(query.media);
    const sortKey = String(query.sort || 'popular').toLowerCase();
    if (!DISCOVER_SORT_KEYS.has(sortKey)) throw new HttpError(400, 'Unsupported sort option.');
    const genre = query.genre == null ? '' : String(query.genre).trim();
    if (genre && !GENRE_RE.test(genre)) throw new HttpError(400, 'Invalid genre filter.');
    const page = readInt(query.page, { name: 'page', min: 1, max: MAX_PAGE, fallback: 1 });
    const sort = DISCOVER_SORTS[media][sortKey];
    for (const [key, value] of Object.entries(sort)) params.set(key, value);
    params.set('include_adult', 'false');
    params.set('page', String(page));
    if (genre) params.set('with_genres', genre);
    return { type, media, genre, sort: sortKey, page, requests: [{ key: 'data', path: `/discover/${media}`, params }] };
  }

  if (type === 'details') {
    const media = readMedia(query.media);
    const id = readId(query.id);
    const append = media === 'movie'
      ? 'credits,videos,recommendations,similar,external_ids'
      : 'credits,aggregate_credits,videos,recommendations,similar,external_ids';
    params.set('append_to_response', append);
    return { type, media, id, requests: [{ key: 'data', path: `/${media}/${id}`, params }] };
  }

  if (type === 'season') {
    const id = readId(query.id);
    const season = readInt(query.season, { name: 'season', min: 0, max: 100, fallback: -1 });
    if (season < 0) throw new HttpError(400, 'A season number is required.');
    return { type, id, season, requests: [{ key: 'data', path: `/tv/${id}/season/${season}`, params }] };
  }

  if (type === 'recommendations') {
    const media = readMedia(query.media);
    const id = readId(query.id);
    const page = readInt(query.page, { name: 'page', min: 1, max: MAX_PAGE, fallback: 1 });
    params.set('page', String(page));
    return { type, media, id, page, requests: [{ key: 'data', path: `/${media}/${id}/recommendations`, params }] };
  }

  throw new HttpError(400, 'Unsupported request type. Use health, genres, lists, list, search, discover, details, season or recommendations.');
}

function buildUrl(pathname, params, credentials) {
  const url = new URL(TMDB_BASE + pathname);
  for (const [key, value] of params.entries()) url.searchParams.set(key, value);
  if (credentials.mode === 'key') url.searchParams.set('api_key', credentials.apiKey);
  return url;
}

async function fetchJson(url, credentials) {
  const headers = { Accept: 'application/json' };
  if (credentials.mode === 'bearer') headers.Authorization = `Bearer ${credentials.token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(url.href, { headers, signal: controller.signal });
  } catch (error) {
    const aborted = error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    throw new HttpError(aborted ? 504 : 502, aborted ? 'TMDB took too long to respond.' : 'Could not reach TMDB.', aborted ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR');
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) {
    if (response.status === 404) throw new HttpError(404, 'Title not found on TMDB.', 'NOT_FOUND');
    if (response.status === 401 || response.status === 403) throw new HttpError(502, 'TMDB rejected the server API key. Check TMDB_API_KEY / TMDB_ACCESS_TOKEN.', 'TMDB_AUTH_ERROR');
    if (response.status === 429) throw new HttpError(429, 'TMDB rate limit reached. Try again in a moment.', 'RATE_LIMITED');
    throw new HttpError(502, `TMDB request failed (HTTP ${response.status}).`, 'UPSTREAM_ERROR');
  }
  if (!data || typeof data !== 'object') throw new HttpError(502, 'TMDB returned an invalid response.', 'UPSTREAM_ERROR');
  return data;
}

async function fetchCached(request, credentials) {
  const pathAndParams = request.path + '?' + request.params.toString();
  const now = Date.now();
  const hit = cache.get(pathAndParams);
  if (hit && hit.expires > now) {
    cache.delete(pathAndParams);
    cache.set(pathAndParams, hit);
    return hit.data;
  }
  if (hit) cache.delete(pathAndParams);
  const url = buildUrl(request.path, request.params, credentials);
  const data = await fetchJson(url, credentials);
  cache.set(pathAndParams, { expires: now + CACHE_TTL_MS, data });
  while (cache.size > CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
  return data;
}

/* ---------------- diagnostics ----------------
 * Performs live TMDB checks and reports the real upstream HTTP status for
 * each one. Credentials and tokens are never included in the response.
 * The diagnostics route itself returns 200 even when an upstream check fails.
 */
async function probeUpstream(pathname, params, credentials) {
  const url = buildUrl(pathname, params, credentials);
  const headers = { Accept: 'application/json' };
  if (credentials.mode === 'bearer') headers.Authorization = `Bearer ${credentials.token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url.href, { headers, signal: controller.signal });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) {
      let code = 'UPSTREAM_ERROR';
      if (response.status === 401 || response.status === 403) code = 'TMDB_AUTH_ERROR';
      else if (response.status === 404) code = 'NOT_FOUND';
      else if (response.status === 429) code = 'RATE_LIMITED';
      return { ok: false, status: response.status, code, error: `TMDB responded with HTTP ${response.status}.` };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, status: response.status, code: 'INVALID_RESPONSE', error: 'TMDB returned an invalid response.' };
    }
    return { ok: true, status: response.status, data };
  } catch (error) {
    const aborted = error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    return {
      ok: false,
      status: 0,
      code: aborted ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR',
      error: aborted ? 'TMDB took too long to respond.' : 'Could not reach TMDB.'
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runDiagnostics(env = process.env) {
  const credentials = getCredentials(env);
  const base = {
    ok: true,
    service: 'Anix TMDB API',
    generatedAt: new Date().toISOString(),
    credentials: { configured: Boolean(credentials), mode: credentials ? credentials.mode : 'none' }
  };
  if (!credentials) {
    const notConfigured = {
      ok: false,
      status: 0,
      code: 'TMDB_NOT_CONFIGURED',
      error: 'TMDB metadata is not configured on the server. Set TMDB_API_KEY or TMDB_ACCESS_TOKEN.'
    };
    return Object.assign(base, {
      checks: { tmdbAuth: notConfigured, tmdbSearch: notConfigured, tmdbDetails: notConfigured }
    });
  }
  const language = new URLSearchParams({ language: 'en-US' });
  const searchParams = new URLSearchParams({ language: 'en-US', query: 'matrix', page: '1', include_adult: 'false' });
  const detailsParams = new URLSearchParams({ language: 'en-US' });
  const [auth, search, details] = await Promise.all([
    probeUpstream('/configuration', new URLSearchParams(language), credentials),
    probeUpstream('/search/multi', searchParams, credentials),
    probeUpstream('/movie/603', detailsParams, credentials)
  ]);
  const failed = (probe) => ({ ok: false, status: probe.status, code: probe.code, error: probe.error });
  const tmdbAuth = auth.ok
    ? { ok: true, status: auth.status, imagesConfigured: Boolean(auth.data.images && auth.data.images.secure_base_url) }
    : failed(auth);
  const tmdbSearch = search.ok
    ? (Array.isArray(search.data.results)
      ? { ok: true, status: search.status, results: search.data.results.length }
      : { ok: false, status: search.status, code: 'INVALID_RESPONSE', error: 'TMDB search response was malformed.' })
    : failed(search);
  const tmdbDetails = details.ok
    ? (Number(details.data.id) > 0
      ? { ok: true, status: details.status, id: Number(details.data.id), title: String(details.data.title || '') }
      : { ok: false, status: details.status, code: 'INVALID_RESPONSE', error: 'TMDB details response was malformed.' })
    : failed(details);
  return Object.assign(base, { checks: { tmdbAuth, tmdbSearch, tmdbDetails } });
}

async function handle(request, env) {
  const url = new URL(request.url);
  const method = (request.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') return json(204, null);
  if (method !== 'GET' && method !== 'HEAD') return json(405, { ok: false, error: 'Method not allowed. Use GET.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD, OPTIONS' });
  if (url.pathname !== '/api/anix') return json(404, { ok: false, error: 'Not found.', code: 'NOT_FOUND' });

  const query = Object.fromEntries(url.searchParams.entries());
  const type = String(query.type || '').toLowerCase();
  const credentials = getCredentials(env);

  if (type === 'health') {
    return json(200, {
      ok: true,
      service: 'Anix TMDB API',
      configured: Boolean(credentials),
      routes: ['health', 'diagnostics', 'genres', 'lists', 'list', 'search', 'discover', 'details', 'season', 'recommendations']
    }, { 'Cache-Control': 'no-store' });
  }

  if (type === 'diagnostics') {
    return json(200, await runDiagnostics(env), { 'Cache-Control': 'no-store' });
  }

  if (!credentials) {
    return json(503, {
      ok: false,
      error: 'TMDB metadata is not configured on the server. Set TMDB_API_KEY or TMDB_ACCESS_TOKEN.',
      code: 'TMDB_NOT_CONFIGURED'
    });
  }

  let plan;
  try {
    plan = buildUpstreamRequest(query, env);
  } catch (error) {
    if (error instanceof HttpError) return json(error.status, { ok: false, error: error.message, code: error.code });
    throw error;
  }

  try {
    if (plan.type === 'genres') {
      const results = await Promise.all(plan.requests.map((entry) => fetchCached(entry, credentials)));
      return json(200, {
        ok: true,
        movie: Array.isArray(results[0]?.genres) ? results[0].genres : [],
        tv: Array.isArray(results[1]?.genres) ? results[1].genres : []
      }, { 'Cache-Control': 'public, max-age=300, s-maxage=3600' });
    }
    if (plan.type === 'lists') {
      const results = await Promise.all(plan.requests.map((entry) => fetchCached(entry, credentials)));
      const payload = {};
      plan.requests.forEach((entry, index) => { payload[entry.key] = results[index]; });
      return json(200, payload, { 'Cache-Control': 'public, max-age=120, s-maxage=600' });
    }
    const data = await fetchCached(plan.requests[0], credentials);
    return json(200, data, { 'Cache-Control': 'public, max-age=120, s-maxage=600' });
  } catch (error) {
    if (error instanceof HttpError) return json(error.status, { ok: false, error: error.message, code: error.code });
    console.error('Anix TMDB API error:', error);
    return json(502, { ok: false, error: 'TMDB metadata request failed.', code: 'UPSTREAM_ERROR' });
  }
}

export default async function handler(request, context) {
  try {
    return await handle(request, process.env);
  } catch (error) {
    console.error('Anix API handler error:', error);
    return json(500, { ok: false, error: 'Anix metadata API error.', code: 'SERVER_ERROR' });
  }
}
