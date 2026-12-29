// Koma Netlify API gateway — fixed manga/manhwa provider routes only.
// No arbitrary URL proxying. Keep provider credentials in Netlify Environment Variables.
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const MD = 'https://api.mangadex.org';
const ANILIST = 'https://graphql.anilist.co';
const TENRAI = 'https://api.tenrai.org/v1';
const MAL_API = 'https://api.myanimelist.net/v2';
const KITSU = 'https://kitsu.io/api/edge';
const COMICK = 'https://api.comick.dev';
const PROJECT_GUTENBERG = 'https://www.gutenberg.org';
const OPEN_LIBRARY = 'https://openlibrary.org';
const GOOGLE_BOOKS = 'https://www.googleapis.com/books/v1';
const HARDCOVER = 'https://api.hardcover.app/v1/graphql';
const STANDARD_EBOOKS_FEED = 'https://standardebooks.org/feeds/atom/new-releases';
const INTERNET_ARCHIVE = 'https://archive.org';
const MANGA_BAKA = 'https://api.mangabaka.org/v2';
const MANGA_UPDATES = 'https://api.mangaupdates.com/v1';
const COMIC_VINE = 'https://comicvine.gamespot.com/api';
const MANGA_FIRE = 'https://mangafire.to';
const ONE_MANGA = 'https://1manga.co';
const ASURA_API = 'https://api.asurascans.com/api';
const ASURA_SITE = 'https://asurascans.com';
const MANGA_KATANA = 'https://mangakatana.com';
const MANGA_READ = 'https://www.mangaread.org';
const MANGA_PILL = 'https://mangapill.com';
const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
// Current MangaFire web API signing keys. Override with Netlify environment
// variables if MangaFire rotates them; other manga sources still act as fallback.
const MANGA_FIRE_KEYS = {
  hmac: '4ff812cd960fd41351a85023886ccb9224cbd2fbda64befa86c0f0078e0e7234',
  aes: '55b802a50ae433b8c1e5bf89f0ca78e2bae784904c0de9d239884c322bb05fc0',
  prefix: 'kd0'
};

const cache = new Map();
const inFlightCache = new Map();
const rateMap = new Map();
const atHomeCache = new Map();
const comickChapterCache = new Map();
const consumetChapterCache = new Map();
const apiKeyRotation = new Map();
let diagnosticsCache = null;
let diagnosticsCacheAt = 0;
// Back off when Comick returns a Cloudflare challenge instead of chapter data.
let comickBlockedUntil = 0;

const DEFAULT_COMICK_IMAGE_HOSTS = [
  'meo.comick.pictures',
  'meo3.comick.pictures',
  'meo4.comick.pictures',
  'meo5.comick.pictures'
];
const DEFAULT_COVER_HOSTS = [
  's4.anilist.co',
  'cdn.myanimelist.net',
  'media.kitsu.io',
  'media.kitsu.app',
  'uploads.mangadex.org',
  ...DEFAULT_COMICK_IMAGE_HOSTS,
  'cdn.mangabaka.dev',
  'cdn.mangabaka.org',
  'images.mangabaka.dev',
  'cdn.mangaupdates.com',
  's.mfcdn.nl',
  'thumb.mghcdn.com',
  'imgx.mghcdn.com',
  'img.mghcdn.com',
  'cdn.asurascans.com',
  'mangakatana.com',
  'www.mangaread.org',
  'mangaread.org',
  'cdn.readdetectiveconan.com',
  'mangapill.com'
];

function sendJson(res, status, data, extra = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [key, value] of Object.entries(extra)) res.setHeader(key, value);
  res.end(JSON.stringify(data));
}

function sendBytes(res, status, bytes, contentType, cacheControl = 'public, max-age=300') {
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Content-Length', String(bytes.length));
  res.end(bytes);
}

function rateLimited(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0].trim();
  const now = Date.now();
  const entry = rateMap.get(ip) || { start: now, count: 0 };
  if (now - entry.start >= 60_000) {
    entry.start = now;
    entry.count = 0;
  }
  entry.count += 1;
  rateMap.set(ip, entry);
  if (rateMap.size > 5000) {
    for (const [key, value] of rateMap) {
      if (now - value.start > 120_000) rateMap.delete(key);
    }
  }
  return entry.count > 600;
}

function cacheGet(key, ttlMs) {
  const item = cache.get(key);
  if (!item || item.expires <= Date.now()) return null;
  if (Date.now() - item.created > ttlMs) return null;
  return item.value;
}
function cacheSet(key, value, ttlMs) {
  cache.set(key, { value, created: Date.now(), expires: Date.now() + ttlMs });
  if (cache.size > 1200) {
    const now = Date.now();
    for (const [key, item] of cache) if (item.expires <= now) cache.delete(key);
    while (cache.size > 1000) cache.delete(cache.keys().next().value);
  }
}
async function cacheLoad(key, ttlMs, loader) {
  const cached = cacheGet(key, ttlMs);
  if (cached !== null) return cached;
  const pending = inFlightCache.get(key);
  if (pending) return pending;
  const request = Promise.resolve()
    .then(loader)
    .then(value => {
      cacheSet(key, value, ttlMs);
      return value;
    })
    .finally(() => inFlightCache.delete(key));
  inFlightCache.set(key, request);
  return request;
}

async function fetchResponse(url, options = {}, timeout = 15_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': 'KomaReader/1.1 (personal non-commercial reader)',
        Accept: 'application/json',
        ...(options.headers || {})
      }
    });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithRetry(url, options = {}, timeout = 15_000, attempts = 2) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fetchJson(url, options, timeout);
    } catch (error) {
      lastError = error;
      const status = Number(error?.status) || 0;
      // Only retry transient statuses and transport failures. Auth, not-found
      // and validation errors need a different path, not another request.
      if (status && ![408, 425, 429, 500, 502, 503, 504].includes(status)) throw error;
      if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function fetchJson(url, options = {}, timeout = 15_000) {
  const response = await fetchResponse(url, options, timeout);
  const text = await response.text();

  let payload;

  // Parse the response before checking its HTTP status.
  // AniList can return useful GraphQL errors with HTTP 400.
  try {
    payload = JSON.parse(text);
  } catch {
    if (!response.ok) {
      throw Object.assign(
        new Error(
          `Upstream returned HTTP ${response.status}: ${text.slice(0, 500)}`
        ),
        { status: response.status }
      );
    }

    throw new Error('Upstream returned invalid JSON.');
  }

  // Report the actual GraphQL error instead of hiding it.
  if (!response.ok) {
    const graphqlErrors = Array.isArray(payload?.errors)
      ? payload.errors
          .map(error => error?.message)
          .filter(Boolean)
          .join('; ')
      : '';

    const message =
      graphqlErrors ||
      payload?.message ||
      payload?.error ||
      `Upstream returned HTTP ${response.status}`;

    throw Object.assign(new Error(message), {
      status: response.status
    });
  }

  return payload;
}

async function fetchText(url, options = {}, timeout = 15_000) {
  const response = await fetchResponse(url, options, timeout);
  const body = await response.text();
  if (!response.ok) {
    throw Object.assign(new Error(`Upstream returned HTTP ${response.status}: ${body.slice(0, 300)}`), { status: response.status });
  }
  return body;
}

function csvSet(value, defaults = []) {
  const source = String(value || '').trim();
  return new Set((source ? source.split(',') : defaults).map(x => x.trim().toLowerCase()).filter(Boolean));
}
function envKeyList(...names) {
  const values = names.flatMap(name => String(process.env[name] || '').split(/[\r\n,;]+/));
  return [...new Set(values.map(value => value.trim()).filter(Boolean))];
}
function envKeyCount(...names) { return envKeyList(...names).length; }
async function fetchJsonWithKeyRotation(provider, keys, makeRequest, timeout = 15_000) {
  if (!keys.length) throw new Error(provider + ' has no API credentials configured.');
  const start = (apiKeyRotation.get(provider) || 0) % keys.length;
  let lastError;
  for (let offset = 0; offset < keys.length; offset++) {
    const index = (start + offset) % keys.length;
    const request = makeRequest(keys[index]);
    try {
      const payload = await fetchJsonWithRetry(request.url, request.options || {}, timeout);
      apiKeyRotation.set(provider, (index + 1) % keys.length);
      return payload;
    } catch (error) {
      lastError = error;
      const status = Number(error?.status) || 0;
      // Rotate credentials on authentication or quota failures only. Do not
      // hide real provider outages or malformed requests behind key retries.
      if (![401, 403, 429].includes(status)) throw error;
    }
  }
  apiKeyRotation.set(provider, (start + 1) % keys.length);
  throw lastError || new Error(provider + ' credentials were rejected.');
}
function approvedComickHids() { return csvSet(process.env.COMICK_APPROVED_HIDS); }
function comickChapterAccessEnabled() {
  // Use a new opt-in name so older deployments that still have the legacy
  // COMICK_CHAPTERS_ENABLED=true variable stay safely off by default.
  return String(process.env.KOMA_ENABLE_COMICK || '').trim().toLowerCase() === 'true';
}
function isComickChapterApproved(hid) {
  return comickChapterAccessEnabled() || approvedComickHids().has(String(hid || '').toLowerCase());
}
function approvedConsumetIds() { return csvSet(process.env.CONSUMET_APPROVED_IDS); }
function consumetChapterAccessEnabled() {
  return String(process.env.CONSUMET_CHAPTERS_ENABLED || '').trim().toLowerCase() === 'true';
}
function consumetImageHosts() { return csvSet(process.env.CONSUMET_IMAGE_HOSTS); }
function comickImageHosts() { return csvSet(process.env.COMICK_IMAGE_HOSTS, DEFAULT_COMICK_IMAGE_HOSTS); }
function isSafeUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
}
function isSafeHid(value) { return /^[A-Za-z0-9_-]{1,80}$/.test(String(value || '')); }
function safeFilename(value) {
  const v = String(value || '');
  // Filenames are URL-encoded as one path segment. Permit normal punctuation
  // and Unicode while rejecting traversal, path separators, and control bytes.
  const hasControl = [...v].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);
  return v.length > 0 && v.length <= 180 && !v.includes('..') &&
    !v.includes('/') && !v.includes(String.fromCharCode(92)) && !hasControl;
}
function normaliseCountry(value) {
  const v = String(value || '').trim().toLowerCase();
  if (['jp', 'ja', 'japan', 'manga'].includes(v)) return 'JP';
  if (['kr', 'ko', 'korea', 'south korea', 'manhwa'].includes(v)) return 'KR';
  return '';
}
const BLOCKED_TERMS = ['doujinshi','doujin','fan made','fan-made','fan comic','fancomic','fan colored','fan-colored','fan coloured','fan fiction','fanfiction','hentai','erotica','ecchi','smut','adult','porn','pornographic','nsfw','explicit','suggestive','sexual content','nudity'];
function containsBlockedTerms(values) {
  const chunks = (Array.isArray(values) ? values : [values]).flat(Infinity)
    .map(v => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()).filter(Boolean);
  const text = chunks.join(' ');
  return BLOCKED_TERMS.some(term => {
    const wanted = term.toLowerCase();
    // Single words must match whole words so innocent tags such as
    // "Primarily Adult Cast" do not hide a safe title. Phrases stay substring matches.
    if (wanted.includes(' ')) return text.includes(wanted);
    return chunks.some(chunk => chunk === wanted || chunk.startsWith(wanted + ' '));
  });
}
function isEnglish(value) {
  const v = String(value || '').trim().toLowerCase();
  // Comick uses `gb` for English in its catalogue/chapter API; other providers
  // commonly use `en` or `english`.
  return ['en', 'gb', 'eng', 'english'].includes(v) || /^en[-_]/.test(v);
}
function jsonArray(payload) {
  if (Array.isArray(payload)) return payload;
  for (const key of ['results', 'data', 'comics', 'chapters', 'firstChapters', 'items']) {
    if (Array.isArray(payload?.[key])) return payload[key];
  }
  return [];
}

function parseAllowedHosts(value, defaults = []) {
  return csvSet(value, defaults);
}
function checkedHttpsUrl(raw, hostSet) {
  let url;
  try { url = new URL(String(raw || '')); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  if (!hostSet.has(url.hostname.toLowerCase())) return null;
  if (url.username || url.password) return null;
  return url;
}

function sniffImageContentType(bytes) {
  if (!bytes || bytes.length < 12) return '';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = bytes.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }
  return '';
}
async function fetchImageBytes(rawUrl, allowedHosts, maxBytes = 12 * 1024 * 1024, extraHeaders = {}) {
  const url = checkedHttpsUrl(rawUrl, allowedHosts);
  if (!url) throw new Error('Image host is not allowlisted.');
  const response = await fetchResponse(url.href, {
    headers: {
      Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
      ...extraHeaders
    }
  }, 20_000);
  if (!response.ok) throw Object.assign(new Error(`Image server returned HTTP ${response.status}.`), { status: response.status });
  let contentType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const announcedSize = Number(response.headers.get('content-length') || 0);
  const limitMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
  if (announcedSize > maxBytes) throw Object.assign(new Error(`Image exceeds the ${limitMb} MB proxy limit.`), { status: 413 });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error('The source returned an empty image.');
  if (bytes.length > maxBytes) throw Object.assign(new Error(`Image exceeds the ${limitMb} MB proxy limit.`), { status: 413 });
  if (!contentType.startsWith('image/')) {
    // MangaKatana and some CDNs send images as application/octet-stream.
    const sniffed = sniffImageContentType(bytes);
    if (!sniffed) throw new Error('The source did not return an image.');
    contentType = sniffed;
  }
  return { bytes, contentType };
}

function coverRefererForHost(host) {
  const value = String(host || '').toLowerCase();
  if (value === 'cdn.readdetectiveconan.com' || value.endsWith('.readdetectiveconan.com')) return MANGA_PILL + '/';
  if (value === 'www.mangaread.org' || value === 'mangaread.org') return MANGA_READ + '/';
  if (value === 'mangakatana.com' || /^i\d+\.mangakatana\.com$/.test(value)) return MANGA_KATANA + '/';
  if (value === 'cdn.asurascans.com' || value.endsWith('.asurascans.com')) return ASURA_SITE + '/';
  return '';
}

// -------------------- MangaDex --------------------
const atHomeTTL = 8 * 60_000;
async function getAtHome(chapterId, force = false) {
  const cached = atHomeCache.get(chapterId);
  if (!force && cached && cached.expires > Date.now()) return cached.value;
  const value = await fetchJson(`${MD}/at-home/server/${encodeURIComponent(chapterId)}`);
  atHomeCache.set(chapterId, { value, expires: Date.now() + atHomeTTL });
  if (atHomeCache.size > 700) atHomeCache.delete(atHomeCache.keys().next().value);
  return value;
}
function mdImageUrl(manifest, quality, filename) {
  const base = new URL(String(manifest.baseUrl || ''));
  if (base.protocol !== 'https:' || !(
    base.hostname === 'uploads.mangadex.org' || base.hostname.endsWith('.mangadex.network')
  )) throw new Error('Unexpected MangaDex image host.');
  const hash = String(manifest.chapter?.hash || '');
  if (!/^[a-f0-9]{16,128}$/i.test(hash)) throw new Error('Invalid MangaDex image hash.');
  return `${String(manifest.baseUrl).replace(/\/+$/, '')}/${quality}/${hash}/${encodeURIComponent(filename)}`;
}
async function reportMangaDexAtHome(imageUrl, success, bytes, duration, cached = false) {
  try {
    await fetch('https://api.mangadex.network/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: imageUrl, success, bytes, duration, cached }),
      signal: AbortSignal.timeout(3000)
    });
  } catch { /* reporting must not break reading */ }
}
async function fetchMangaDexImage(imageUrl, maxBytes = 12 * 1024 * 1024) {
  const started = Date.now();
  const host = new URL(imageUrl).hostname;
  if (!(host === 'uploads.mangadex.org' || host.endsWith('.mangadex.network'))) {
    throw new Error('Unexpected MangaDex image host.');
  }
  try {
    const image = await fetchImageBytes(imageUrl, new Set([host]), maxBytes);
    await reportMangaDexAtHome(imageUrl, true, image.bytes.length, Date.now() - started, false);
    return image;
  } catch (error) {
    await reportMangaDexAtHome(imageUrl, false, 0, Date.now() - started, false);
    throw error;
  }
}

function buildMangaDexSearchUrl(query, limit = 10) {
  const p = new URLSearchParams();
  p.set('title', String(query).slice(0, 140));
  p.set('limit', String(Math.min(25, Math.max(1, Number(limit) || 10))));
  // Strictly safe; do not add suggestive/erotica/explicit.
  p.append('contentRating[]', 'safe');
  // Restrict original title language to Japanese and Korean.
  p.append('originalLanguage[]', 'ja');
  p.append('originalLanguage[]', 'ko');
  p.append('includes[]', 'cover_art');
  p.set('order[relevance]', 'desc');
  return `${MD}/manga?${p.toString()}`;
}

async function handleMangaDexPage(q, res) {
  const chapterId = String(q.chapterId || '');
  const filename = String(q.filename || '');
  const pageIndex = Number(q.page);
  const quality = q.quality === 'data' ? 'data' : 'data-saver';
  if (!isSafeUuid(chapterId) || !Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex > 500 || !safeFilename(filename)) {
    return sendJson(res, 400, { error: 'Invalid MangaDex page request.' });
  }
  const manifest = await getAtHome(chapterId);
  const chapter = manifest.chapter || {};
  const list = quality === 'data-saver' ? (chapter.dataSaver || []) : (chapter.data || []);
  if (list[pageIndex] !== filename) return sendJson(res, 404, { error: 'Page is not in the MangaDex chapter manifest.' });
  const imageUrl = mdImageUrl(manifest, quality, filename);
  try {
    const image = await fetchMangaDexImage(imageUrl, 12 * 1024 * 1024);
    return sendBytes(res, 200, image.bytes, image.contentType, 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
  } catch (error) {
    if (quality === 'data-saver') throw error;
    // The UI asks for data-saver first. If full quality fails here, try the data-saver
    // rendition only when the same filename exists in the @Home dataSaver list.
    const saver = Array.isArray(chapter.dataSaver) ? chapter.dataSaver : [];
    const saverFilename = saver[pageIndex];
    if (!saverFilename) throw error;
    const saverUrl = mdImageUrl(manifest, 'data-saver', saverFilename);
    const image = await fetchMangaDexImage(saverUrl, 12 * 1024 * 1024);
    return sendBytes(res, 200, image.bytes, image.contentType, 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
  }
}

// -------------------- AniList / Kitsu catalogue --------------------
const ANILIST_QUERY = `query KomaManga($search: String, $country: CountryCode, $sort: [MediaSort], $genres: [String], $blockedTags: [String]) {
  Page(page: 1, perPage: 30) {
    media(type: MANGA, isAdult: false, countryOfOrigin: $country, search: $search, sort: $sort, genre_in: $genres, tag_not_in: $blockedTags) {
      id
      title { romaji english native }
      synonyms
      description(asHtml: false)
      coverImage { extraLarge large medium }
      averageScore popularity chapters volumes status format genres
      siteUrl startDate { year }
      countryOfOrigin isAdult isLicensed
      tags { name rank category isAdultSpoiler: isAdult isGeneralSpoiler }
    }
  }
}`;

async function handleAniListSearch(q) {
  const country = ['JP', 'KR'].includes(String(q.country || '').toUpperCase()) ? String(q.country).toUpperCase() : '';
  if (!country) return sendJsonDummy();
  const mode = String(q.mode || 'popular');
  const search = String(q.q || '').trim().slice(0, 100);
  const allowedGenres = ['Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Horror', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller', 'Historical'];
  const genre = allowedGenres.includes(String(q.genre || '')) ? String(q.genre) : '';
  const sortOptions = {
    popular: ['TRENDING_DESC', 'POPULARITY_DESC'],
    score: ['SCORE_DESC'],
    new: ['START_DATE_DESC'],
    title: ['TITLE_ROMAJI']
  };
  const sortKey = sortOptions[String(q.sort || '')] ? String(q.sort) : (mode === 'new' ? 'new' : 'popular');
  const cacheKey = `catalogue:anilist:${country}:${mode}:${genre}:${sortKey}:${search.toLowerCase()}`;

  return cacheLoad(cacheKey, 3 * 60_000, async () => {
    const sort = mode === 'search' && search && !q.sort ? ['SEARCH_MATCH'] : sortOptions[sortKey];
    const body = {
      query: ANILIST_QUERY,
      variables: {
        search: search || null,
        country,
        sort,
        genres: genre ? [genre] : null,
        blockedTags: ['Doujinshi', 'Fan Made', 'Fan Fiction', 'Indie', 'Anthology']
      }
    };
    const result = await fetchJsonWithRetry(ANILIST, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body)
    }, 18_000);
    if (Array.isArray(result.errors) && result.errors.length) {
      throw new Error(result.errors[0].message || 'AniList query failed.');
    }
    const media = result?.data?.Page?.media;
    if (Array.isArray(media)) {
      result.data.Page.media = media.filter(item => item?.isAdult === false &&
        normaliseCountry(item.countryOfOrigin) === country &&
        String(item?.format || '').toUpperCase() !== 'NOVEL' &&
        !containsBlockedTerms([item.title?.english, item.title?.romaji, item.tags?.map(tag => tag.name)]));
    }
    return result;
  });
}
function sendJsonDummy() { return { data: { Page: { media: [] } } }; }

async function handleKitsuSearch(q) {
  const query = String(q.q || '').trim().slice(0, 100);
  const mode = String(q.mode || '');
  const cacheKey = `catalogue:kitsu:${mode}:${query.toLowerCase()}`;

  return cacheLoad(cacheKey, 3 * 60_000, async () => {
    // Kitsu removed its nsfw and ageRating filters; sending them returns HTTP 400.
    // Fetch the safe catalogue feed once, then filter age rating and titles here.
    const p = new URLSearchParams();
    if (query) p.set('filter[text]', query);
    p.set('page[limit]', '20');
    p.set('sort', mode === 'new' ? '-startDate' : '-userCount');
    const data = await fetchJsonWithRetry(`${KITSU}/manga?${p.toString()}`, {
      headers: { Accept: 'application/vnd.api+json' }
    }, 15_000);
    const results = [];
    for (const item of Array.isArray(data?.data) ? data.data : []) {
      const attributes = item.attributes || {};
      if (attributes.nsfw === true ||
          ['R', 'R18', 'RX', 'MA', 'M', 'NC-17'].includes(String(attributes.ageRating || '').toUpperCase()) ||
          containsBlockedTerms([attributes.canonicalTitle, attributes.synopsis])) continue;
      const origin = normaliseCountry(attributes.countryOfOrigin || attributes.origin || attributes.originalLanguage || attributes.mangaType || attributes.subtype);
      if (!origin) continue;
      results.push(item);
    }
    return { data: [...new Map(results.map(item => [String(item.id), item])).values()] };
  });
}

// -------------------- Tenrai / MyAnimeList metadata --------------------
// Tenrai is the maintained Jikan-compatible catalogue. It is metadata only;
// it does not provide chapter pages. Its optional Server Key stays server-side.
async function handleTenraiSearch(q) {
  const query = String(q.q || '').trim().slice(0, 140);
  const mode = String(q.mode || 'popular');
  const params = new URLSearchParams({ limit: '30', page: '1', 'sfw-strict': 'true' });
  if (query) params.set('q', query);
  else {
    params.set('order_by', mode === 'new' ? 'start_date' : 'popularity');
    params.set('sort', 'desc');
  }
  const serverKeys = envKeyList('TENRAI_SERVER_KEYS', 'TENRAI_SERVER_KEY');
  const url = TENRAI + '/manga?' + params.toString();
  const result = serverKeys.length
    ? await fetchJsonWithKeyRotation('Tenrai', serverKeys, key => ({
        url,
        options: { headers: { 'X-Server-Key': key } }
      }), 15_000)
    : await fetchJsonWithRetry(url, {}, 15_000);
  const rows = Array.isArray(result.data) ? result.data : [];
  result.data = rows.filter(row => !containsBlockedTerms([
    row.title, row.title_english, row.title_japanese, row.synopsis,
    (row.genres || []).map(item => item.name), (row.themes || []).map(item => item.name)
  ])).map(row => ({
    ...row,
    country: /manhwa/i.test(String(row.type || '')) ? 'KR' : 'JP',
    format: /manhwa/i.test(String(row.type || '')) ? 'MANHWA' : 'MANGA'
  }));
  return result;
}

// Official MyAnimeList API v2. A user-created Client ID is optional.
// Without MAL_CLIENT_ID this route cleanly returns an empty result set.
async function handleMyAnimeListSearch(q) {
  const clientIds = envKeyList('MAL_CLIENT_IDS', 'MAL_CLIENT_ID');
  const query = String(q.q || '').trim().slice(0, 140);
  if (!clientIds.length || !query) return { configured: Boolean(clientIds.length), data: [] };
  const params = new URLSearchParams({
    q: query,
    limit: '20',
    fields: 'id,title,main_picture,synopsis,mean,num_chapters,num_volumes,status,media_type,start_date,genres'
  });
  const url = MAL_API + '/manga?' + params.toString();
  const payload = await fetchJsonWithKeyRotation('MyAnimeList', clientIds, key => ({
    url,
    options: { headers: { 'X-MAL-CLIENT-ID': key } }
  }), 15_000);
  const rows = Array.isArray(payload.data) ? payload.data : [];
  return {
    configured: true,
    data: rows.map(entry => entry && entry.node ? entry.node : entry).filter(Boolean).map(row => ({
      ...row,
      country: /manhwa/i.test(String(row.media_type || '')) ? 'KR' : 'JP',
      format: /manhwa/i.test(String(row.media_type || '')) ? 'MANHWA' : 'MANGA'
    }))
  };
}

// -------------------- MangaBaka catalogue fallback --------------------
// Public MangaBaka search needs no key. It aggregates AniList, Kitsu,
// MyAnimeList, MangaUpdates, Anime-Planet and Shikimori metadata, so it is a
// reliable fallback when a primary catalogue is unavailable.
function pickMangaBakaTitle(row) {
  const titles = Array.isArray(row?.titles)
    ? row.titles.filter(item => item && String(item.title || '').trim())
    : [];
  const language = item => String(item?.language || '').toLowerCase();
  const english = titles.find(item => language(item) === 'en' && item.is_primary) || titles.find(item => language(item) === 'en');
  const romaji = titles.find(item => ['ja-latn', 'ko-latn'].includes(language(item)) && item.is_primary)
    || titles.find(item => ['ja-latn', 'ko-latn'].includes(language(item)));
  const native = titles.find(item => ['ja', 'ko'].includes(language(item)) && item.is_primary)
    || titles.find(item => ['ja', 'ko'].includes(language(item)));
  return {
    title: String(english?.title || row?.title || romaji?.title || native?.title || titles[0]?.title || '').trim(),
    altTitle: String(romaji?.title || native?.title || '').trim(),
    nativeTitle: String(native?.title || '').trim(),
    aliases: [...new Set(titles.map(item => String(item.title || '').trim()).filter(Boolean))].slice(0, 24)
  };
}
function normaliseMangaBakaRow(row, country) {
  if (!row || row.state === 'deleted' || row.merged_with) return null;
  const contentRating = String(row.content_rating || '').trim().toLowerCase();
  if (contentRating && contentRating !== 'safe') return null;
  const origin = normaliseCountry(row.original_language === 'ja' ? 'manga' : row.original_language === 'ko' ? 'manhwa' : row.original_language);
  if (!origin || (country && origin !== country)) return null;
  const type = String(row.type || '').trim().toLowerCase();
  if (type && !['manga', 'manhwa', 'one_shot', 'one-shot'].includes(type)) return null;
  const titleInfo = pickMangaBakaTitle(row);
  if (!titleInfo.title) return null;
  if (containsBlockedTerms([titleInfo.title, titleInfo.altTitle, titleInfo.nativeTitle, row.description])) return null;
  const cover = row.cover || {};
  const thumb = cover.x250 || cover.x350 || cover.raw || '';
  const large = cover.x350 || cover.x250 || cover.raw || '';
  const score = Number(row.rating) > 0 ? Number(row.rating) / 10 : null;
  const start = row.published?.start_date ? String(row.published.start_date) : '';
  const genres = Array.isArray(row.genres)
    ? row.genres.map(item => typeof item === 'string' ? item : item?.name).filter(Boolean)
    : (Array.isArray(row.tags) ? row.tags.filter(tag => tag?.is_genre).map(tag => tag.name).filter(Boolean).slice(0, 12) : []);
  return {
    id: String(row.id), title: titleInfo.title, altTitle: titleInfo.altTitle,
    nativeTitle: titleInfo.nativeTitle, aliases: titleInfo.aliases,
    description: String(row.description || ''), cover: thumb, coverLarge: large, score,
    chapters: Number(row.total_chapters) || null, volumes: Number(row.final_volume) || null,
    status: String(row.status || '').trim().toUpperCase(),
    format: origin === 'KR' || type === 'manhwa' ? 'MANHWA' : 'MANGA',
    genres, year: start ? Number(start.slice(0, 4)) || null : null,
    country: origin, url: '', viewable: false, licensed: row.is_licensed === true, isAdult: false
  };
}
async function handleMangaBakaSearch(q) {
  const query = String(q.q || '').trim().slice(0, 140);
  const mode = String(q.mode || (query ? 'search' : 'popular'));
  const country = ['JP', 'KR'].includes(String(q.country || '').toUpperCase())
    ? String(q.country).toUpperCase() : '';
  if (!country) return { provider: 'MangaBaka', results: [] };
  const cacheKey = `catalogue:mangabaka:${country}:${mode}:${query.toLowerCase()}`;
  return cacheLoad(cacheKey, 3 * 60_000, async () => {
    const params = new URLSearchParams({
      limit: '20', content_rating: 'safe',
      original_language: country === 'KR' ? 'ko' : 'ja'
    });
    if (query) params.set('q', query);
    if (!query) params.set('sort_by', mode === 'new' ? 'created_at_desc' : 'popularity_asc');
    else if (mode === 'new') params.set('sort_by', 'created_at_desc');
    const payload = await fetchJsonWithRetry(`${MANGA_BAKA}/series/search?${params.toString()}`, {
      headers: { Accept: 'application/json' }
    }, 18_000);
    const results = (Array.isArray(payload?.data) ? payload.data : [])
      .map(row => normaliseMangaBakaRow(row, country)).filter(Boolean);
    return { provider: 'MangaBaka', results };
  });
}

// -------------------- MangaUpdates catalogue fallback --------------------
function normaliseMangaUpdatesRow(record) {
  if (!record) return null;
  const type = String(record.type || '').trim().toLowerCase();
  const country = type === 'manhwa' ? 'KR' : type === 'manga' ? 'JP' : '';
  if (!country) return null;
  const title = String(record.title || '').replace(/\s+/g, ' ').trim();
  if (!title) return null;
  const genres = (Array.isArray(record.genres) ? record.genres : [])
    .map(item => typeof item === 'string' ? item : item?.genre).filter(Boolean);
  if (containsBlockedTerms([title, record.description, genres])) return null;
  const image = record.image?.url?.thumb || record.image?.url?.original || '';
  const large = record.image?.url?.original || record.image?.url?.thumb || '';
  return {
    id: String(record.series_id || ''), title, altTitle: '', nativeTitle: '', aliases: [title],
    description: String(record.description || ''), cover: image, coverLarge: large,
    score: Number(record.bayesian_rating) > 0 ? Number(record.bayesian_rating) : null,
    chapters: null, volumes: null, status: record.completed === true ? 'FINISHED' : '',
    format: country === 'KR' ? 'MANHWA' : 'MANGA', genres,
    year: Number(String(record.year || '').slice(0, 4)) || null,
    country, url: '', viewable: false, licensed: false, isAdult: false
  };
}
async function handleMangaUpdatesSearch(q) {
  const query = String(q.q || '').trim().slice(0, 140);
  if (query.length < 2) return { provider: 'MangaUpdates', results: [] };
  const cacheKey = `catalogue:mangaupdates:${query.toLowerCase()}`;
  return cacheLoad(cacheKey, 5 * 60_000, async () => {
    const payload = await fetchJsonWithRetry(`${MANGA_UPDATES}/series/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ search: query, page: 1, perpage: 20 })
    }, 18_000);
    const results = (Array.isArray(payload?.results) ? payload.results : [])
      .map(entry => normaliseMangaUpdatesRow(entry?.record || entry)).filter(Boolean);
    return { provider: 'MangaUpdates', results };
  });
}

// -------------------- Comic Vine metadata (optional API key) --------------------
function normaliseComicVineRow(row) {
  if (!row) return null;
  const title = String(row.name || row.title || '').replace(/\s+/g, ' ').trim();
  if (!title) return null;
  if (containsBlockedTerms([title, row.description])) return null;
  const image = row.image || {};
  const thumb = image.small_url || image.medium_url || image.original_url || '';
  const large = image.medium_url || image.original_url || image.small_url || '';
  return {
    id: String(row.id || ''), title, altTitle: '', nativeTitle: '', aliases: [title],
    description: String(row.description || ''), cover: thumb, coverLarge: large,
    score: null, chapters: Number(row.count_of_issues) || null, volumes: null, status: '',
    format: 'COMICS', genres: [], year: Number(row.start_year) || null,
    country: '', url: '', viewable: false, licensed: false, isAdult: false
  };
}
async function handleComicVineSearch(q) {
  const keys = envKeyList('COMIC_VINE_API_KEYS', 'COMIC_VINE_API_KEY');
  const query = String(q.q || '').trim().slice(0, 140);
  if (!keys.length || query.length < 2) {
    return { provider: 'Comic Vine', configured: Boolean(keys.length), results: [] };
  }
  const cacheKey = `catalogue:comicvine:${query.toLowerCase()}`;
  return cacheLoad(cacheKey, 10 * 60_000, async () => {
    const params = new URLSearchParams({
      query, resources: 'volume', format: 'json', limit: '20',
      field_list: 'id,name,image,start_year,description,count_of_issues,publisher'
    });
    const url = `${COMIC_VINE}/search/?${params.toString()}`;
    const payload = await fetchJsonWithKeyRotation('Comic Vine', keys, key => ({
      url: url + '&api_key=' + encodeURIComponent(key)
    }), 15_000);
    const results = (Array.isArray(payload?.results) ? payload.results : [])
      .map(normaliseComicVineRow).filter(Boolean);
    return { provider: 'Comic Vine', configured: true, results };
  });
}

// -------------------- Direct manga/manhwa reading sources --------------------
// These providers supply catalogue entries, English chapter lists and page images
// inside Koma. Page images are always proxied through this fixed-route API.
function isSafeSourceRef(value) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,160}$/.test(String(value || ''));
}
function decodeHtmlText(value) {
  return decodeFeedText(String(value || ''))
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function publicSourceHeaders(extra = {}) {
  return {
    'User-Agent': BROWSER_USER_AGENT,
    Accept: 'application/json, text/html;q=0.9',
    ...extra
  };
}
function mangafireSourceKeys() {
  const envHmac = String(process.env.MANGAFIRE_HMAC_KEY || '').trim();
  const envAes = String(process.env.MANGAFIRE_AES_KEY || '').trim();
  const envPrefix = String(process.env.MANGAFIRE_PREFIX || '').trim();
  const hmac = /^[a-f0-9]{64}$/i.test(envHmac) ? envHmac : MANGA_FIRE_KEYS.hmac;
  const aes = /^[a-f0-9]{64}$/i.test(envAes) ? envAes : MANGA_FIRE_KEYS.aes;
  const prefix = /^[a-z0-9]{1,12}$/i.test(envPrefix) ? envPrefix : MANGA_FIRE_KEYS.prefix;
  return { hmac, aes, prefix };
}
function mangafireVrf(pathQuery, keys, now = Date.now()) {
  const step = Math.floor(now / 1000 / 600).toString(36);
  const mac = crypto.createHmac('sha256', Buffer.from(keys.hmac, 'hex'))
    .update(step + '\n' + pathQuery)
    .digest().subarray(0, 12).toString('base64url');
  return keys.prefix + '.' + step + '.' + mac;
}
function decryptMangafireBody(bytes, aesHex) {
  if (!bytes || bytes.length < 28) throw new Error('MangaFire returned an empty encrypted response.');
  const nonce = bytes.subarray(0, 12);
  const tag = bytes.subarray(bytes.length - 16);
  const ciphertext = bytes.subarray(12, bytes.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(aesHex, 'hex'), nonce);
  decipher.setAuthTag(tag);
  let plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  if (plain[0] !== 0x7b) {
    try { plain = zlib.inflateRawSync(plain); } catch { /* keep the original plaintext */ }
  }
  return JSON.parse(plain.toString('utf8'));
}
async function mangafireRequest(pathQuery, timeout = 20_000) {
  const keys = mangafireSourceKeys();
  const signed = pathQuery + (pathQuery.includes('?') ? '&' : '?') + 'vrf=' + mangafireVrf(pathQuery, keys);
  const response = await fetchResponse(MANGA_FIRE + signed, {
    headers: publicSourceHeaders({ Accept: 'application/json', Referer: MANGA_FIRE + '/', Origin: MANGA_FIRE })
  }, timeout);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!response.ok) {
    const message = buffer.toString('utf8').slice(0, 200) || ('MangaFire returned HTTP ' + response.status);
    throw Object.assign(new Error(message), { status: response.status });
  }
  if (response.headers.get('x-enc') === '1') return decryptMangafireBody(buffer, keys.aes);
  return JSON.parse(buffer.toString('utf8'));
}
async function mangafireGet(pathQuery, ttl = 2 * 60_000) {
  return cacheLoad('mangafire:' + pathQuery, ttl, () => mangafireRequest(pathQuery));
}
function mangafireImageAllowed(raw) {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    return host === 's.mfcdn.nl' || /^[a-z0-9-]+\.mfcdn\d+\.xyz$/.test(host);
  } catch { return false; }
}
function normaliseMangafireRow(row) {
  if (!row?.id || !row.title) return null;
  const contentRating = String(row.content_rating || '').trim().toLowerCase();
  if (contentRating && contentRating !== 'safe') return null;
  const type = String(row.type || '').trim().toLowerCase();
  const country = type === 'manhwa' ? 'KR' : type === 'manga' ? 'JP' : '';
  if (!country) return null;
  if (containsBlockedTerms([row.title, row.alt_titles, row.synopsis_html])) return null;
  const poster = row.poster || {};
  const cover = poster.medium || poster.large || poster.small || '';
  return {
    id: String(row.id), title: String(row.title).trim(), altTitle: '',
    aliases: Array.isArray(row.alt_titles) ? row.alt_titles.slice(0, 24) : [],
    description: decodeHtmlText(row.synopsis_html || ''),
    cover, coverLarge: poster.large || cover,
    score: Number(row.rated_avg) > 0 ? Number(row.rated_avg) : null,
    chapters: Number(row.latest_chapter) || null, volumes: null,
    status: String(row.status || '').trim().toUpperCase(),
    format: type === 'manhwa' ? 'MANHWA' : 'MANGA', genres: [],
    year: Number(row.year) || null, country, url: '',
    viewable: true, licensed: false, isAdult: false
  };
}
async function mangafireSearch(query) {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 2) return { results: [] };
  const params = new URLSearchParams();
  params.set('keyword', q);
  params.set('page', '1');
  params.set('limit', '20');
  params.append('content_ratings[]', 'safe');
  const payload = await mangafireRequest('/api/v2/titles?' + params.toString());
  const results = (Array.isArray(payload?.data) ? payload.data : [])
    .map(normaliseMangafireRow).filter(Boolean);
  return { results };
}
async function mangafireChapters(titleId) {
  if (!isSafeSourceRef(titleId)) throw Object.assign(new Error('Invalid MangaFire title ID.'), { status: 400 });
  return cacheLoad('mangafire:chapters:' + titleId, 3 * 60_000, async () => {
    const all = [];
    for (let page = 1; page <= 20; page++) {
      const payload = await mangafireRequest(`/api/v2/titles/${encodeURIComponent(titleId)}/chapters?language=en&sort=number&order=asc&page=${page}&limit=200`);
      const rows = Array.isArray(payload?.data) ? payload.data : [];
      all.push(...rows);
      if (!rows.length || !payload?.meta?.has_more) break;
    }
    const byNumber = new Map();
    for (const row of all.filter(item => item?.id)) {
      const cleanName = String(row.name || '').replace(/^Chapter\s+[\d.]+\s*[-:]?\s*/i, '').trim();
      const label = `Ch. ${row.number ?? ''}${cleanName ? ' — ' + cleanName : ''}`.trim();
      const candidate = {
        id: String(row.id), titleHid: String(titleId), label,
        group: row.type === 'official' ? 'MangaFire Official' : 'MangaFire',
        number: row.number ?? null, volume: row.volume ?? null
      };
      const key = row.number != null ? String(row.number) : 'id:' + candidate.id;
      const existing = byNumber.get(key);
      // MangaFire often returns two uploads for the same chapter number.
      // Keep the cleaner non-mirror row first; fall back to the official row.
      if (!existing || (existing.group === 'MangaFire Official' && candidate.group !== 'MangaFire Official')) {
        byNumber.set(key, candidate);
      }
    }
    return [...byNumber.values()];
  });
}
async function mangafireChapter(titleId, chapterId) {
  if (!isSafeSourceRef(chapterId)) throw Object.assign(new Error('Invalid MangaFire chapter ID.'), { status: 400 });
  return cacheLoad('mangafire:chapter:' + chapterId, 5 * 60_000, async () => {
    const payload = await mangafireRequest(`/api/v2/chapters/${encodeURIComponent(chapterId)}`);
    const items = payload?.data?.pages?.items;
    const pages = (Array.isArray(items) ? items : []).map((item, index) => ({
      url: String(item?.url || ''), index
    })).filter(page => mangafireImageAllowed(page.url));
    return {
      pages, firstPageVerified: pages.length > 0,
      titleId: String(payload?.data?.title?.id || titleId || ''), chapterId
    };
  });
}

// 1Manga is server-rendered. Search, chapter lists and reader images are read
// from its own public HTML pages; no browser or external reader is opened.
function oneMangaCoverForSlug(slug) {
  const base = String(slug || '').replace(/(?:_\d+|--\d+)$/, '');
  return base ? 'https://thumb.mghcdn.com/mn/' + encodeURIComponent(base) + '.jpg' : '';
}
async function oneMangaHtmlSearch(query) {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 2) return { results: [] };
  const html = await cacheLoad('onemanga:search:' + q.toLowerCase(), 3 * 60_000, () =>
    fetchText(ONE_MANGA + '/search?q=' + encodeURIComponent(q), {
      headers: publicSourceHeaders({ Accept: 'text/html,application/xhtml+xml' })
    }, 20_000));
  const rows = [];
  const seenSlugs = new Set();
  const seenTitles = new Set();
  const titlePattern = /<a\b[^>]*href="https:\/\/1manga\.co\/manga\/([^"\/]+)"[^>]*>([^<]{2,160})<\/a>/gi;
  for (const match of html.matchAll(titlePattern)) {
    const slug = match[1];
    const title = decodeHtmlText(match[2]);
    const titleKey = title.toLowerCase();
    if (!isSafeSourceRef(slug) || !title || seenSlugs.has(slug) || seenTitles.has(titleKey)) continue;
    seenSlugs.add(slug); seenTitles.add(titleKey);
    if (containsBlockedTerms([title])) continue;
    const cover = oneMangaCoverForSlug(slug);
    rows.push({
      id: slug, title, altTitle: '', aliases: [], description: '',
      cover, coverLarge: cover, score: null, chapters: null, volumes: null,
      status: '', format: 'MANGA', genres: [], year: null, country: 'JP', url: '',
      viewable: true, licensed: false, isAdult: false
    });
    if (rows.length >= 24) break;
  }
  return { results: rows };
}
async function oneMangaHtmlChapters(slug) {
  if (!isSafeSourceRef(slug)) throw Object.assign(new Error('Invalid 1Manga title slug.'), { status: 400 });
  return cacheLoad('onemanga:chapters:' + slug, 5 * 60_000, async () => {
    const html = await fetchText(ONE_MANGA + '/manga/' + encodeURIComponent(slug), {
      headers: publicSourceHeaders({ Accept: 'text/html,application/xhtml+xml' })
    }, 20_000);
    const wanted = slug.toLowerCase();
    const byLabel = new Map();
    const seen = new Set();
    const isShortChapterId = value => /^chapter-\d+(?:\.\d+)?$/i.test(value);
    const linkPattern = /<a\b[^>]*href="https:\/\/1manga\.co\/chapter\/([^"\/]+)\/([^"\/]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    for (const match of html.matchAll(linkPattern)) {
      if (match[1].toLowerCase() !== wanted) continue;
      const chapterId = match[2];
      if (!isSafeSourceRef(chapterId) || seen.has(chapterId)) continue;
      seen.add(chapterId);
      let label = decodeHtmlText(match[3]).replace(/\b\d{2}-\d{2}-\d{4}\b/g, '').trim();
      const idNumber = chapterId.match(/^chapter-(\d+(?:\.\d+)?)$/i);
      const labelNumber = label.match(/^#\s*(\d+(?:\.\d+)?)/);
      const number = idNumber ? Number(idNumber[1]) : labelNumber ? Number(labelNumber[1]) : null;
      if (!label || /^start reading$/i.test(label)) {
        label = number != null ? 'Ch. ' + number : chapterId.replace(/^chapter-/i, 'Ch. ');
      } else if (labelNumber) {
        const rest = label.replace(/^#\s*\d+(?:\.\d+)?\s*[-–—:]?\s*/, '').trim();
        label = 'Ch. ' + labelNumber[1] + (rest ? ' — ' + rest : '');
      }
      const candidate = {
        id: chapterId, titleHid: slug, label,
        group: '1Manga', number: Number.isFinite(number) ? number : null, volume: null
      };
      const key = label.toLowerCase();
      const existing = byLabel.get(key);
      // 1Manga keeps legacy short chapter IDs and newer internal IDs for the
      // same chapter. The short ID is the one that still returns page images.
      if (!existing || (isShortChapterId(chapterId) && !isShortChapterId(existing.id)) ||
          (isShortChapterId(chapterId) === isShortChapterId(existing.id) && chapterId.length < existing.id.length)) {
        byLabel.set(key, candidate);
      }
    }
    return [...byLabel.values()].sort((a, b) => {
      if (Number.isFinite(a.number) && Number.isFinite(b.number) && a.number !== b.number) return a.number - b.number;
      return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
    });
  });
}
// 1Manga's MangaHub GraphQL API returns clean chapter lists and page paths.
// The HTML scraper above stays as a fallback for local/older responses.
let oneMangaAccessKey = crypto.randomBytes(16).toString('hex');
function oneMangaApiHeaders(extra = {}) {
  return publicSourceHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Origin: ONE_MANGA,
    Referer: ONE_MANGA + '/',
    'x-mhub-access': oneMangaAccessKey,
    Cookie: 'mhub_access=' + oneMangaAccessKey,
    ...extra
  });
}
async function oneMangaGraphql(query) {
  const response = await fetchResponse(ONE_MANGA + '/graphql', {
    method: 'POST', headers: oneMangaApiHeaders(), body: JSON.stringify({ query })
  }, 20_000);
  const text = await response.text();
  if (!response.ok) throw Object.assign(new Error('1Manga API returned HTTP ' + response.status), { status: response.status });
  let payload;
  try { payload = JSON.parse(text); } catch { throw new Error('1Manga returned an invalid API response.'); }
  const message = Array.isArray(payload?.errors) ? String(payload.errors[0]?.message || '') : '';
  if (message) {
    if (/rate\s*limit|api\s*key|encryption/i.test(message)) oneMangaAccessKey = crypto.randomBytes(16).toString('hex');
    throw Object.assign(new Error(message), { status: /rate\s*limit/i.test(message) ? 429 : 502 });
  }
  return payload?.data || {};
}
function oneMangaCoverFromImage(image, slug) {
  const value = String(image || '').trim();
  if (!value) return oneMangaCoverForSlug(slug);
  if (/^https?:\/\//i.test(value)) return value;
  return 'https://thumb.mghcdn.com/' + value.replace(/^\/+/, '');
}
async function oneMangaSearch(query) {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 2) return { results: [] };
  try {
    return await cacheLoad('onemanga:gql:search:' + q.toLowerCase(), 3 * 60_000, async () => {
      const gql = `{ search(x: mn03, q: ${JSON.stringify(q)}, genre: "all", mod: POPULAR, hideNSFW: true, hideYaoi: true, offset: 0) { rows { title slug image } } }`;
      const data = await oneMangaGraphql(gql);
      const rows = Array.isArray(data?.search?.rows) ? data.search.rows : [];
      const results = [];
      const seen = new Set();
      for (const row of rows) {
        const slug = String(row?.slug || '');
        const title = decodeHtmlText(row?.title || '');
        const key = title.toLowerCase();
        if (!isSafeSourceRef(slug) || !title || seen.has(slug) || seen.has(key)) continue;
        seen.add(slug); seen.add(key);
        if (containsBlockedTerms([title])) continue;
        const cover = oneMangaCoverFromImage(row.image, slug);
        results.push({
          id: slug, title, altTitle: '', aliases: [], description: '',
          cover, coverLarge: cover, score: null, chapters: null, volumes: null,
          status: '', format: 'MANGA', genres: [], year: null, country: 'JP', url: '',
          viewable: true, licensed: false, isAdult: false
        });
        if (results.length >= 24) break;
      }
      if (!results.length) throw new Error('1Manga search returned no rows.');
      return { results };
    });
  } catch (error) {
    console.info('1Manga GraphQL search unavailable, using HTML:', error.message);
    return oneMangaHtmlSearch(q);
  }
}
async function oneMangaChapters(slug) {
  if (!isSafeSourceRef(slug)) throw Object.assign(new Error('Invalid 1Manga title slug.'), { status: 400 });
  try {
    return await cacheLoad('onemanga:gql:chapters:' + slug, 5 * 60_000, async () => {
      const gql = `{ manga(x: mn03, slug: ${JSON.stringify(slug)}) { chapters { number title date } } }`;
      const data = await oneMangaGraphql(gql);
      const rows = Array.isArray(data?.manga?.chapters) ? data.manga.chapters : [];
      if (!rows.length) throw new Error('1Manga returned no chapters.');
      const seen = new Set();
      const chapters = [];
      for (const row of rows) {
        const number = Number(row?.number);
        if (!Number.isFinite(number)) continue;
        const numText = String(row.number).replace(/\.0$/, '');
        if (seen.has(numText)) continue;
        seen.add(numText);
        const rawTitle = decodeHtmlText(row.title || '');
        const cleanTitle = rawTitle.replace(/^chapter\s*[\d.]+\s*[-–—:]?\s*/i, '').trim();
        let label = 'Ch. ' + numText;
        if (cleanTitle && cleanTitle !== numText && cleanTitle.toLowerCase() !== ('chapter ' + numText).toLowerCase()) {
          label += ' — ' + cleanTitle;
        }
        chapters.push({
          id: numText, titleHid: slug, label,
          group: '1Manga', number, volume: null
        });
      }
      if (!chapters.length) throw new Error('1Manga returned no usable chapters.');
      return chapters.sort((a, b) => a.number - b.number);
    });
  } catch (error) {
    console.info('1Manga GraphQL chapters unavailable, using HTML:', error.message);
    return oneMangaHtmlChapters(slug);
  }
}
async function decryptOneMangaPages(pages) {
  const parts = String(pages).split(':');
  if (parts.length < 6) throw new Error('1Manga returned an invalid encrypted page payload.');
  const cryptoResponse = await fetchResponse(ONE_MANGA + '/api/chapter-crypto', {
    headers: oneMangaApiHeaders({ Accept: 'application/json' })
  }, 15_000);
  if (!cryptoResponse.ok) throw Object.assign(new Error('1Manga page key request failed.'), { status: cryptoResponse.status });
  const cryptoPayload = await cryptoResponse.json();
  const keyData = cryptoPayload?.keys?.[parts[2]] || cryptoPayload?.key;
  if (!keyData) throw new Error('1Manga page key is missing.');
  const key = Buffer.from(keyData, 'base64url');
  const iv = Buffer.from(parts[3], 'base64url');
  const tag = Buffer.from(parts[4], 'base64url');
  const ciphertext = Buffer.from(parts[5], 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
function oneMangaPagesFromJson(pagesString) {
  const raw = String(pagesString || '').trim();
  if (!raw) return [];
  let data;
  try { data = JSON.parse(raw); } catch { return []; }
  let list = [];
  if (data && !Array.isArray(data) && Array.isArray(data.i)) {
    const prefix = String(data.p || '');
    list = data.i.map(item => prefix + String(item));
  } else if (Array.isArray(data)) {
    list = data.map(item => String(item));
  } else if (data && typeof data === 'object') {
    list = Object.values(data).map(item => String(item));
  }
  return list.map(item => /^https?:\/\//i.test(item) ? item : 'https://imgx.mghcdn.com/' + item.replace(/^\/+/, ''))
    .filter(oneMangaImageAllowed);
}
async function oneMangaChapter(slug, chapterId) {
  if (!isSafeSourceRef(slug) || !isSafeSourceRef(chapterId)) {
    throw Object.assign(new Error('Invalid 1Manga chapter request.'), { status: 400 });
  }
  const numText = String(chapterId).replace(/^chapter-/i, '');
  const number = Number(numText);
  if (!Number.isFinite(number)) throw Object.assign(new Error('Invalid 1Manga chapter number.'), { status: 400 });
  try {
    return await cacheLoad('onemanga:gql:chapter:' + slug + ':' + numText, 5 * 60_000, async () => {
      const gql = `{ chapter(x: mn03, slug: ${JSON.stringify(slug)}, number: ${number}) { pages mangaID number } }`;
      const data = await oneMangaGraphql(gql);
      const chapter = data?.chapter;
      if (!chapter) throw new Error('1Manga chapter was not found.');
      let pagesString = String(chapter.pages || '');
      if (pagesString.startsWith('enc:v1')) pagesString = await decryptOneMangaPages(pagesString);
      const pages = oneMangaPagesFromJson(pagesString).map((url, index) => ({ url, index }));
      if (!pages.length) throw new Error('1Manga chapter returned no page images.');
      return { pages, firstPageVerified: pages.length > 0, titleId: slug, chapterId: numText };
    });
  } catch (error) {
    console.info('1Manga GraphQL chapter unavailable, using HTML:', error.message);
    const htmlChapterId = /^chapter-/i.test(chapterId) ? chapterId : 'chapter-' + chapterId;
    return oneMangaHtmlChapter(slug, htmlChapterId);
  }
}

function oneMangaImageAllowed(raw) {
  try {
    const url = new URL(String(raw || ''));
    return url.protocol === 'https:' && ['imgx.mghcdn.com', 'img.mghcdn.com'].includes(url.hostname.toLowerCase());
  } catch { return false; }
}
async function oneMangaHtmlChapter(slug, chapterId) {
  if (!isSafeSourceRef(slug) || !isSafeSourceRef(chapterId)) {
    throw Object.assign(new Error('Invalid 1Manga chapter request.'), { status: 400 });
  }
  return cacheLoad('onemanga:chapter:' + slug + ':' + chapterId, 5 * 60_000, async () => {
    const html = await fetchText(`${ONE_MANGA}/chapter/${encodeURIComponent(slug)}/${encodeURIComponent(chapterId)}`, {
      headers: publicSourceHeaders({ Accept: 'text/html,application/xhtml+xml' })
    }, 20_000);
    const pages = [];
    const seen = new Set();
    const add = raw => {
      let value = decodeHtmlText(raw).replace(/&amp;/g, '&');
      if (value.startsWith('//')) value = 'https:' + value;
      if (!oneMangaImageAllowed(value) || seen.has(value)) return;
      seen.add(value);
      pages.push({ url: value, index: pages.length });
    };
    for (const match of html.matchAll(/<img\b[^>]*?(?:src|data-src)="([^"]+)"/gi)) add(match[1]);
    if (!pages.length) {
      for (const match of html.matchAll(/<link\b[^>]*rel="preload"[^>]*as="image"[^>]*href="([^"]+)"/gi)) add(match[1]);
    }
    return { pages, firstPageVerified: pages.length > 0, titleId: slug, chapterId };
  });
}

// Asura Scans exposes a public JSON API for catalogue, chapters and page URLs.
function asuraLocked(row) {
  if (row?.is_premium) return true;
  if (!row?.early_access_until) return false;
  const until = Date.parse(row.early_access_until);
  return Number.isFinite(until) && until > Date.now();
}
function normaliseAsuraRow(row) {
  if (!row?.slug || !row.title) return null;
  const type = String(row.type || '').trim().toLowerCase();
  const country = type === 'manhwa' ? 'KR' : type === 'manga' ? 'JP' : '';
  if (!country) return null;
  if (containsBlockedTerms([row.title, row.alt_titles, row.description])) return null;
  const cover = row.cover || row.cover_url || '';
  const genres = (Array.isArray(row.genres) ? row.genres : []).map(g => g?.name || g).filter(Boolean);
  return {
    id: String(row.slug), title: String(row.title).trim(),
    altTitle: Array.isArray(row.alt_titles) ? String(row.alt_titles[0] || '') : '',
    aliases: Array.isArray(row.alt_titles) ? row.alt_titles.slice(0, 24) : [],
    description: decodeHtmlText(row.description || ''), cover, coverLarge: cover,
    score: Number(row.rating) > 0 ? Number(row.rating) : null,
    chapters: Number(row.chapter_count) || null, volumes: null,
    status: String(row.status || '').trim().toUpperCase(),
    format: type === 'manhwa' ? 'MANHWA' : 'MANGA', genres,
    year: Number(row.year) || null, country, url: '',
    viewable: true, licensed: false, isAdult: false
  };
}
async function asuraSearch(query) {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 2) return { results: [] };
  const params = new URLSearchParams({ offset: '0', limit: '20', search: q });
  const payload = await cacheLoad('asura:search:' + q.toLowerCase(), 3 * 60_000, () =>
    fetchJsonWithRetry(ASURA_API + '/series?' + params.toString(), {
      headers: publicSourceHeaders({ Accept: 'application/json' })
    }, 18_000));
  const results = (Array.isArray(payload?.data) ? payload.data : [])
    .map(normaliseAsuraRow).filter(Boolean);
  return { results };
}
async function asuraChapters(slug) {
  if (!isSafeSourceRef(slug)) throw Object.assign(new Error('Invalid Asura Scans title slug.'), { status: 400 });
  return cacheLoad('asura:chapters:' + slug, 5 * 60_000, async () => {
    const payload = await fetchJsonWithRetry(`${ASURA_API}/series/${encodeURIComponent(slug)}/chapters`, {
      headers: publicSourceHeaders({ Accept: 'application/json' })
    }, 18_000);
    return (Array.isArray(payload?.data) ? payload.data : []).filter(row => !asuraLocked(row)).map(row => {
      const title = String(row.title || '').trim();
      return {
        id: String(row.number), titleHid: slug,
        label: `Ch. ${row.number}${title ? ' — ' + title : ''}`,
        group: 'Asura Scans', number: row.number ?? null, volume: null
      };
    }).sort((a, b) => {
      const av = Number(a.number), bv = Number(b.number);
      if (Number.isFinite(av) && Number.isFinite(bv) && av !== bv) return av - bv;
      return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
    });
  });
}
function asuraImageAllowed(raw) {
  try {
    const url = new URL(String(raw || ''));
    return url.protocol === 'https:' && (url.hostname === 'cdn.asurascans.com' || url.hostname.endsWith('.asurascans.com'));
  } catch { return false; }
}
async function asuraChapter(slug, chapterId) {
  if (!isSafeSourceRef(slug) || !isSafeSourceRef(chapterId)) {
    throw Object.assign(new Error('Invalid Asura Scans chapter request.'), { status: 400 });
  }
  return cacheLoad('asura:chapter:' + slug + ':' + chapterId, 5 * 60_000, async () => {
    const payload = await fetchJsonWithRetry(`${ASURA_API}/series/${encodeURIComponent(slug)}/chapters/${encodeURIComponent(chapterId)}`, {
      headers: publicSourceHeaders({ Accept: 'application/json' })
    }, 18_000);
    if (payload?.data?.is_locked) throw Object.assign(new Error('This Asura Scans chapter is locked.'), { status: 403 });
    const items = payload?.data?.chapter?.pages;
    const pages = (Array.isArray(items) ? items : []).map((item, index) => ({
      url: String(item?.url || ''), index
    })).filter(page => asuraImageAllowed(page.url));
    return { pages, firstPageVerified: pages.length > 0, titleId: slug, chapterId };
  });
}
// MangaKatana is server-rendered and reachable from hosted deployments.
// Its page CDN returns JPEG bytes with an octet-stream header; the image fetch
// helper sniffs the real image type.
async function mangaKatanaHtml(url, timeout = 20_000) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetchResponse(url, {
        headers: publicSourceHeaders({ Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' })
      }, timeout);
      const html = await response.text();
      if (!response.ok) throw Object.assign(new Error('MangaKatana returned HTTP ' + response.status), { status: response.status });
      if (html.trim().length > 400) return html;
      lastError = new Error('MangaKatana returned an empty page.');
    } catch (error) {
      const status = Number(error?.status) || 0;
      if (status && status !== 429 && status < 500) throw error;
      lastError = error;
    }
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
  }
  throw lastError || new Error('MangaKatana did not respond.');
}
function mangaKatanaImageAllowed(raw) {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    return host === 'mangakatana.com' || /^i\d+\.mangakatana\.com$/.test(host);
  } catch { return false; }
}
async function mangaKatanaSearch(query) {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 2) return { results: [] };
  return cacheLoad('mangakatana:search:' + q.toLowerCase(), 3 * 60_000, async () => {
    const html = await mangaKatanaHtml(MANGA_KATANA + '/?search=' + encodeURIComponent(q) + '&search_by=book_name');
    const cards = html.split('<div class="item"').slice(1);
    const results = [];
    const seenSlugs = new Set();
    const seenTitles = new Set();
    for (const card of cards) {
      const href = (card.match(/<h3 class="title">\s*<a href="([^"]+)"/) || card.match(/href="(https:\/\/mangakatana\.com\/manga\/[^"\/]+)"/) || [])[1] || '';
      const slug = (href.match(/\/manga\/([^\/?#]+)/) || [])[1] || '';
      if (!slug || !isSafeSourceRef(slug)) continue;
      const title = decodeHtmlText((card.match(/<h3 class="title">\s*<a[^>]*>([\s\S]*?)<\/a>/) || [])[1] || slug);
      const key = title.toLowerCase();
      if (!title || seenSlugs.has(slug) || seenTitles.has(key)) continue;
      seenSlugs.add(slug); seenTitles.add(key);
      const genres = [...new Set([...card.matchAll(/\/genre\/([^"]+)"/g)].map(m => decodeHtmlText(m[1].replace(/-/g, ' '))))].slice(0, 16);
      if (containsBlockedTerms([title, ...genres])) continue;
      if (genres.some(g => /^(adult|hentai|smut|erotica|yaoi|yuri)$/i.test(g))) continue;
      const rawCover = (card.match(/<img src="([^"]+)"/) || [])[1] || '';
      const cover = /^https:\/\//i.test(rawCover) && mangaKatanaImageAllowed(rawCover) ? rawCover : '';
      const status = ((card.match(/<div class="status ([a-z]+)"/) || [])[1] || '').toUpperCase();
      const description = decodeHtmlText((card.match(/<div class="summary[^"]*">([\s\S]*?)<\/div>/) || [])[1] || '').slice(0, 1200);
      const countText = decodeHtmlText((card.match(/<h3 class="title">[\s\S]*?<span>([\s\S]*?)<\/span>/) || [])[1] || '');
      const countMatch = countText.match(/(\d+)\s*chapter/i) || countText.match(/chapter\s*(\d+)/i);
      const chapterCount = countMatch ? Number(countMatch[1]) : null;
      const isManhwa = genres.some(g => /manhwa/i.test(g));
      results.push({
        id: slug, title, altTitle: '', aliases: [], description,
        cover, coverLarge: cover, score: null, chapters: chapterCount, volumes: null,
        status, format: isManhwa ? 'MANHWA' : 'MANGA', genres,
        year: null, country: isManhwa ? 'KR' : 'JP', url: '',
        viewable: true, licensed: false, isAdult: false
      });
    }
    results.sort((a, b) => (Number(b.chapters) || 0) - (Number(a.chapters) || 0));
    return { results: results.slice(0, 24) };
  });
}
async function mangaKatanaChapters(slug) {
  if (!isSafeSourceRef(slug)) throw Object.assign(new Error('Invalid MangaKatana title slug.'), { status: 400 });
  return cacheLoad('mangakatana:chapters:' + slug, 5 * 60_000, async () => {
    const html = await mangaKatanaHtml(MANGA_KATANA + '/manga/' + encodeURIComponent(slug));
    const pattern = /<div class="chapter"><a href="(https:\/\/mangakatana\.com\/manga\/([^"\/]+)\/(c[^"\/]+))"[^>]*>([\s\S]*?)<\/a><\/div><\/td><td><div class="update_time">([^<]*)<\/div>/gi;
    const chapters = [];
    const seen = new Set();
    for (const match of html.matchAll(pattern)) {
      if (String(match[2] || '').toLowerCase() !== slug.toLowerCase()) continue;
      const chapterId = String(match[3] || '');
      if (!isSafeSourceRef(chapterId) || seen.has(chapterId)) continue;
      seen.add(chapterId);
      const rawLabel = decodeHtmlText(match[4] || '');
      const numberMatch = rawLabel.match(/chapter\s*(\d+(?:\.\d+)?)/i) || chapterId.match(/^c(\d+(?:\.\d+)?)/i);
      const number = numberMatch ? Number(numberMatch[1]) : null;
      let label = rawLabel.replace(/^chapter\s*/i, 'Ch. ').replace(/^(Ch\.\s*[\d.]+)\s*[:\-–—]\s*/i, '$1 — ').trim();
      if (!/^Ch\./i.test(label)) label = 'Ch. ' + chapterId.replace(/^c/i, '') + (label ? ' — ' + label : '');
      chapters.push({
        id: chapterId, titleHid: slug, label, group: 'MangaKatana',
        number: Number.isFinite(number) ? number : null, volume: null
      });
    }
    if (!chapters.length) throw new Error('MangaKatana returned no chapters.');
    return chapters.sort((a, b) => {
      const av = Number(a.number), bv = Number(b.number);
      if (Number.isFinite(av) && Number.isFinite(bv) && av !== bv) return av - bv;
      return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
    });
  });
}
async function mangaKatanaChapter(slug, chapterId) {
  if (!isSafeSourceRef(slug) || !isSafeSourceRef(chapterId)) {
    throw Object.assign(new Error('Invalid MangaKatana chapter request.'), { status: 400 });
  }
  return cacheLoad('mangakatana:chapter:' + slug + ':' + chapterId, 5 * 60_000, async () => {
    const html = await mangaKatanaHtml(MANGA_KATANA + '/manga/' + encodeURIComponent(slug) + '/' + encodeURIComponent(chapterId));
    const arrayMatch = html.match(/var\s+thzq\s*=\s*(\[[\s\S]*?\]);/);
    const urls = arrayMatch ? [...arrayMatch[1].matchAll(/https:\/\/[A-Za-z0-9.-]+\.mangakatana\.com\/[^'"]+?\.(?:jpe?g|png|webp)(?:\?[^'"]*)?/gi)].map(m => m[0]) : [];
    const pages = [];
    const seen = new Set();
    for (const url of urls) {
      if (/\/imgs\/coming_soon\./i.test(url) || !mangaKatanaImageAllowed(url) || seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, index: pages.length });
    }
    if (!pages.length) throw Object.assign(new Error('This MangaKatana chapter has no readable page images.'), { status: 404 });
    return { pages, firstPageVerified: pages.length > 0, titleId: slug, chapterId };
  });
}

// Shared HTML fetch for server-rendered sources. Retries transient failures
// and empty challenge pages, but never retries a real client error.
async function directHtml(url, label, timeout = 20_000) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetchResponse(url, {
        headers: publicSourceHeaders({ Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' })
      }, timeout);
      const html = await response.text();
      if (!response.ok) {
        const blocked = /just a moment|attention required|cf-chl|challenge-platform/i.test(html);
        throw Object.assign(new Error(label + (blocked ? ' returned a Cloudflare challenge.' : ' returned HTTP ' + response.status)), { status: response.status });
      }
      if (html.trim().length > 400) return html;
      lastError = new Error(label + ' returned an empty page.');
    } catch (error) {
      const status = Number(error?.status) || 0;
      if (status && status !== 429 && status < 500) throw error;
      lastError = error;
    }
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
  }
  throw lastError || new Error(label + ' did not respond.');
}

// -------------------- MangaRead (WordPress Madara catalogue) --------------------
function mangaReadImageAllowed(raw) {
  try {
    const url = new URL(String(raw || ''));
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && (host === 'www.mangaread.org' || host === 'mangaread.org') &&
      url.pathname.toLowerCase().startsWith('/wp-content/uploads/');
  } catch { return false; }
}
async function mangaReadSearch(query) {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 2) return { results: [] };
  return cacheLoad('mangaread:search:' + q.toLowerCase(), 3 * 60_000, async () => {
    const html = await directHtml(MANGA_READ + '/?s=' + encodeURIComponent(q) + '&post_type=wp-manga', 'MangaRead');
    const blocks = html.split('<div class="row c-tabs-item__content">').slice(1);
    const results = [];
    const seen = new Set();
    for (const block of blocks) {
      const link = block.match(/href="(https:\/\/www\.mangaread\.org\/manga\/([A-Za-z0-9-]+)\/)"/i);
      if (!link) continue;
      const slug = link[2];
      if (!isSafeSourceRef(slug) || seen.has(slug)) continue;
      const title = decodeHtmlText((block.match(/<h3 class="h4"><a[^>]*>([\s\S]*?)<\/a>/) || [])[1] || '');
      if (!title) continue;
      seen.add(slug);
      const imgTag = (block.match(/<img[^>]+>/) || [''])[0];
      const rawCover = (imgTag.match(/(?:data-src|src)="([^"]+)"/i) || [])[1] || '';
      const alt = decodeHtmlText((imgTag.match(/alt="([^"]*)"/i) || [])[1] || '');
      const kindText = title + ' ' + alt;
      if (/\bmanhua\b/i.test(kindText) || /\bnovel\b/i.test(kindText)) continue;
      const genres = [...new Set([...block.matchAll(/\/genres\/([^"\/]+)\//g)]
        .map(m => decodeHtmlText(decodeHtmlText(m[1]).replace(/-/g, ' '))))].filter(Boolean).slice(0, 16);
      if (containsBlockedTerms([title, alt, ...genres])) continue;
      if (genres.some(g => /^(adult|hentai|smut|erotica|yaoi|yuri)$/i.test(g))) continue;
      const isManhwa = /\bmanhwa\b/i.test(kindText + ' ' + genres.join(' '));
      const isManga = /\bmanga\b/i.test(kindText);
      let cover = '';
      try {
        const parsedCover = new URL(rawCover);
        if (parsedCover.protocol === 'https:' && /(^|\.)mangaread\.org$/i.test(parsedCover.hostname)) cover = parsedCover.href;
      } catch {}
      results.push({
        id: slug, title, altTitle: '', aliases: [], description: '',
        cover, coverLarge: cover, score: null, chapters: null, volumes: null,
        status: '', format: isManhwa ? 'MANHWA' : 'MANGA', genres,
        year: null, country: isManhwa ? 'KR' : (isManga ? 'JP' : ''),
        url: '', viewable: true, licensed: false, isAdult: false
      });
    }
    return { results: results.slice(0, 24) };
  });
}
function parseMangaReadChapters(html, slug) {
  const chapters = [];
  const seen = new Set();
  const escaped = String(slug).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp('<a href="https:\\/\\/www\\.mangaread\\.org\\/manga\\/' + escaped + '\\/([A-Za-z0-9._-]+)\\/"[^>]*>([\\s\\S]*?)<\\/a>', 'gi');
  for (const match of String(html || '').matchAll(pattern)) {
    const chapterId = String(match[1] || '');
    if (!isSafeSourceRef(chapterId) || seen.has(chapterId) || !/^chapter-\d/i.test(chapterId)) continue;
    seen.add(chapterId);
    const rawLabel = decodeHtmlText(match[2] || '');
    const numberMatch = chapterId.match(/^chapter-(\d+)(?:-(\d+))?/i) || rawLabel.match(/(\d+(?:\.\d+)?)/);
    let number = null;
    if (numberMatch) {
      number = /^chapter-\d+-\d+$/i.test(chapterId) && numberMatch[2]
        ? Number(numberMatch[1] + '.' + numberMatch[2])
        : Number(numberMatch[1]);
      if (!Number.isFinite(number)) number = null;
    }
    let label = rawLabel.replace(/^chapter\s*/i, 'Ch. ').replace(/^(Ch\.\s*[\d.]+)\s*[-–—:]\s*/i, '$1 — ').trim();
    if (!/^Ch\./i.test(label)) label = 'Ch. ' + chapterId.replace(/^chapter-/i, '') + (label ? ' — ' + label : '');
    chapters.push({ id: chapterId, titleHid: slug, label, group: 'MangaRead', number, volume: null });
  }
  return chapters;
}
async function mangaReadChapters(slug) {
  if (!isSafeSourceRef(slug)) throw Object.assign(new Error('Invalid MangaRead title slug.'), { status: 400 });
  return cacheLoad('mangaread:chapters:' + slug, 5 * 60_000, async () => {
    let chapters = [];
    try {
      const html = await directHtml(MANGA_READ + '/manga/' + encodeURIComponent(slug) + '/', 'MangaRead');
      chapters = parseMangaReadChapters(html, slug);
    } catch (error) {
      if (Number(error?.status) !== 404) throw error;
    }
    if (!chapters.length) {
      // Some Madara titles load the chapter list through the theme's AJAX endpoint.
      try {
        const response = await fetchResponse(MANGA_READ + '/manga/' + encodeURIComponent(slug) + '/ajax/chapters/', {
          method: 'POST',
          headers: publicSourceHeaders({
            Accept: 'text/html,application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: MANGA_READ + '/manga/' + encodeURIComponent(slug) + '/'
          })
        }, 20_000);
        if (response.ok) chapters = parseMangaReadChapters(await response.text(), slug);
      } catch {}
    }
    if (!chapters.length) throw Object.assign(new Error('MangaRead returned no chapters.'), { status: 404 });
    return chapters.sort((a, b) => {
      const av = Number(a.number), bv = Number(b.number);
      if (Number.isFinite(av) && Number.isFinite(bv) && av !== bv) return av - bv;
      return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
    });
  });
}
async function mangaReadChapter(slug, chapterId) {
  if (!isSafeSourceRef(slug) || !isSafeSourceRef(chapterId)) {
    throw Object.assign(new Error('Invalid MangaRead chapter request.'), { status: 400 });
  }
  return cacheLoad('mangaread:chapter:' + slug + ':' + chapterId, 5 * 60_000, async () => {
    const html = await directHtml(MANGA_READ + '/manga/' + encodeURIComponent(slug) + '/' + encodeURIComponent(chapterId) + '/', 'MangaRead');
    const pages = [];
    const seen = new Set();
    for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
      const tag = match[0];
      if (!/wp-manga-chapter-img/i.test(tag)) continue;
      const raw = (tag.match(/\bdata-src="([^"]*)"/i) || [])[1] || (tag.match(/\bsrc="([^"]*)"/i) || [])[1] || '';
      let url = raw.trim().replace(/&amp;/g, '&');
      if (!url || url.startsWith('data:')) continue;
      if (url.startsWith('//')) url = 'https:' + url;
      if (!mangaReadImageAllowed(url) || seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, index: pages.length });
    }
    if (!pages.length) throw Object.assign(new Error('This MangaRead chapter has no readable page images.'), { status: 404 });
    return { pages, firstPageVerified: pages.length > 0, titleId: slug, chapterId };
  });
}

// -------------------- MangaPill --------------------
function mangaPillImageAllowed(raw) {
  try {
    const url = new URL(String(raw || ''));
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && (host === 'cdn.readdetectiveconan.com' || host.endsWith('.readdetectiveconan.com'));
  } catch { return false; }
}
async function mangaPillSearch(query) {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 2) return { results: [] };
  return cacheLoad('mangapill:search:' + q.toLowerCase(), 3 * 60_000, async () => {
    const html = await directHtml(MANGA_PILL + '/search?q=' + encodeURIComponent(q) + '&type=&status=', 'MangaPill');
    const anchors = [...html.matchAll(/<a href="\/manga\/(\d+)\/([A-Za-z0-9_-]+)" class="relative block">/g)];
    const results = [];
    const seen = new Set();
    for (let i = 0; i < anchors.length; i++) {
      const mangaId = anchors[i][1], slug = anchors[i][2];
      if (!/^\d+$/.test(mangaId) || !isSafeSourceRef(slug) || seen.has(mangaId)) continue;
      const start = anchors[i].index;
      const end = i + 1 < anchors.length ? anchors[i + 1].index : Math.min(html.length, start + 4000);
      const chunk = html.slice(start, end);
      const title = decodeHtmlText((chunk.match(/<div class="mt-3 font-black[^"]*">([\s\S]*?)<\/div>/) || [])[1] || '');
      if (!title) continue;
      const imgTag = (chunk.match(/<img[^>]+>/) || [''])[0];
      const rawCover = (imgTag.match(/(?:data-src|src)="([^"]+)"/i) || [])[1] || '';
      const typeText = decodeHtmlText((chunk.match(/<div class="text-xs leading-5 bg-(?!card)[^"]*">([\s\S]*?)<\/div>/i) || [])[1] || '');
      const genres = [...chunk.matchAll(/<div class="text-xs leading-5 bg-card[^"]*">([\s\S]*?)<\/div>/g)]
        .map(m => decodeHtmlText(m[1])).filter(Boolean).slice(0, 16);
      if (/manhua/i.test(typeText + ' ' + genres.join(' ')) || /\bnovel\b/i.test(title)) continue;
      if (containsBlockedTerms([title, ...genres])) continue;
      if (genres.some(g => /^(adult|hentai|smut|erotica|yaoi|yuri)$/i.test(g))) continue;
      const isManhwa = /manhwa/i.test(typeText + ' ' + genres.join(' '));
      const cover = /^https:\/\//i.test(rawCover) && mangaPillImageAllowed(rawCover) ? rawCover : '';
      seen.add(mangaId);
      results.push({
        id: mangaId, title, altTitle: '', aliases: [], description: '',
        cover, coverLarge: cover, score: null, chapters: null, volumes: null,
        status: '', format: isManhwa ? 'MANHWA' : 'MANGA', genres,
        year: null, country: isManhwa ? 'KR' : 'JP', url: '',
        viewable: true, licensed: false, isAdult: false
      });
    }
    return { results: results.slice(0, 24) };
  });
}
async function mangaPillChapters(titleId) {
  if (!/^\d+$/.test(String(titleId || '')) || !isSafeSourceRef(titleId)) {
    throw Object.assign(new Error('Invalid MangaPill title ID.'), { status: 400 });
  }
  return cacheLoad('mangapill:chapters:' + titleId, 5 * 60_000, async () => {
    const html = await directHtml(MANGA_PILL + '/manga/' + encodeURIComponent(titleId), 'MangaPill');
    const prefix = String(titleId) + '-';
    const chapters = [];
    const seen = new Set();
    for (const match of html.matchAll(/<a[^>]+href="\/chapters\/(\d+-\d+)\/([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const chapterId = String(match[1] || '');
      if (!chapterId.startsWith(prefix) || !isSafeSourceRef(chapterId) || seen.has(chapterId)) continue;
      const slug = String(match[2] || '');
      const rawLabel = decodeHtmlText(match[3] || '');
      const numberMatch = slug.match(/chapter-(\d+(?:\.\d+)?)/i) || rawLabel.match(/(\d+(?:\.\d+)?)/);
      const number = numberMatch ? Number(numberMatch[1]) : null;
      let label = rawLabel.replace(/^chapter\s*/i, 'Ch. ').trim();
      if (!/^Ch\./i.test(label)) label = 'Ch. ' + (Number.isFinite(number) ? number : chapterId);
      seen.add(chapterId);
      chapters.push({ id: chapterId, titleHid: String(titleId), label, group: 'MangaPill', number: Number.isFinite(number) ? number : null, volume: null });
    }
    if (!chapters.length) throw Object.assign(new Error('MangaPill returned no chapters.'), { status: 404 });
    return chapters.sort((a, b) => {
      const av = Number(a.number), bv = Number(b.number);
      if (Number.isFinite(av) && Number.isFinite(bv) && av !== bv) return av - bv;
      return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
    });
  });
}
async function mangaPillChapter(titleId, chapterId) {
  if (!/^\d+-\d+$/.test(String(chapterId || '')) || !isSafeSourceRef(chapterId) || (titleId && !isSafeSourceRef(titleId))) {
    throw Object.assign(new Error('Invalid MangaPill chapter request.'), { status: 400 });
  }
  return cacheLoad('mangapill:chapter:' + chapterId, 5 * 60_000, async () => {
    const html = await directHtml(MANGA_PILL + '/chapters/' + encodeURIComponent(chapterId), 'MangaPill');
    const pages = [];
    const seen = new Set();
    for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
      const tag = match[0];
      if (!/js-page/i.test(tag)) continue;
      const raw = (tag.match(/\bdata-src="([^"]*)"/i) || [])[1] || (tag.match(/\bsrc="([^"]*)"/i) || [])[1] || '';
      let url = raw.trim().replace(/&amp;/g, '&');
      if (url.startsWith('//')) url = 'https:' + url;
      if (!mangaPillImageAllowed(url) || seen.has(url)) continue;
      seen.add(url);
      pages.push({ url, index: pages.length });
    }
    if (!pages.length) throw Object.assign(new Error('This MangaPill chapter has no readable page images.'), { status: 404 });
    return { pages, firstPageVerified: pages.length > 0, titleId: String(titleId || ''), chapterId };
  });
}

const MANGA_SOURCES = {
  mangafire: {
    label: 'MangaFire', search: mangafireSearch, chapters: mangafireChapters,
    chapter: mangafireChapter, imageAllowed: mangafireImageAllowed, referer: MANGA_FIRE + '/'
  },
  onemanga: {
    label: '1Manga', search: oneMangaSearch, chapters: oneMangaChapters,
    chapter: oneMangaChapter, imageAllowed: oneMangaImageAllowed, referer: ONE_MANGA + '/'
  },
  asura: {
    label: 'Asura Scans', search: asuraSearch, chapters: asuraChapters,
    chapter: asuraChapter, imageAllowed: asuraImageAllowed, referer: ASURA_SITE + '/'
  },
  mangakatana: {
    label: 'MangaKatana', search: mangaKatanaSearch, chapters: mangaKatanaChapters,
    chapter: mangaKatanaChapter, imageAllowed: mangaKatanaImageAllowed, referer: MANGA_KATANA + '/'
  },
  mangaread: {
    label: 'MangaRead', search: mangaReadSearch, chapters: mangaReadChapters,
    chapter: mangaReadChapter, imageAllowed: mangaReadImageAllowed, referer: MANGA_READ + '/'
  },
  mangapill: {
    label: 'MangaPill', search: mangaPillSearch, chapters: mangaPillChapters,
    chapter: mangaPillChapter, imageAllowed: mangaPillImageAllowed, referer: MANGA_PILL + '/'
  }
};
function getMangaSource(value) {
  const key = String(value || '').trim().toLowerCase();
  if (!MANGA_SOURCES[key]) throw Object.assign(new Error('Unknown manga source.'), { status: 400 });
  return key;
}
async function sourceSearch(source, query) {
  const data = await MANGA_SOURCES[source].search(query);
  return { source, provider: MANGA_SOURCES[source].label, results: data.results || [] };
}
async function sourceChapters(source, titleId) {
  if (!isSafeSourceRef(titleId)) throw Object.assign(new Error('Invalid source title ID.'), { status: 400 });
  const chapters = await MANGA_SOURCES[source].chapters(titleId);
  return { source, provider: MANGA_SOURCES[source].label, titleId, chapters };
}
// A chapter is marked readable only after its first page image is fetched from
// the real image host. The result is cached briefly so later page requests do
// not probe the image again for every page in the same chapter. This keeps
// chapter-list loading lazy: only the chapter a reader opens is verified.
const sourcePageVerifyCache = new Map();
async function verifySourceFirstPage(source, manifest) {
  const pages = Array.isArray(manifest?.pages) ? manifest.pages : [];
  const first = pages[0];
  const def = MANGA_SOURCES[source];
  if (!first || !def?.imageAllowed?.(first.url)) return false;
  const key = `${source}:${manifest?.chapterId || ''}:${first.url}`;
  const cached = sourcePageVerifyCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.ok;
  let ok = false;
  try {
    const host = new URL(first.url).hostname.toLowerCase();
    await fetchImageBytes(first.url, new Set([host]), 12 * 1024 * 1024, { Referer: def.referer });
    ok = true;
  } catch {
    ok = false;
  }
  sourcePageVerifyCache.set(key, { ok, expires: Date.now() + (ok ? 5 * 60_000 : 60_000) });
  if (sourcePageVerifyCache.size > 600) sourcePageVerifyCache.delete(sourcePageVerifyCache.keys().next().value);
  return ok;
}
async function sourceChapter(source, titleId, chapterId) {
  if (!isSafeSourceRef(chapterId)) throw Object.assign(new Error('Invalid source chapter ID.'), { status: 400 });
  if (titleId && !isSafeSourceRef(titleId)) throw Object.assign(new Error('Invalid source title ID.'), { status: 400 });
  const manifest = await MANGA_SOURCES[source].chapter(titleId, chapterId);
  const firstPageVerified = await verifySourceFirstPage(source, manifest);
  return { source, provider: MANGA_SOURCES[source].label, ...manifest, firstPageVerified };
}
async function handleSourcePage(q, res) {
  const source = getMangaSource(q.source);
  const { label, imageAllowed, referer } = MANGA_SOURCES[source];
  const titleId = String(q.titleId || '');
  const chapterId = String(q.chapterId || '');
  const pageIndex = Number(q.page);
  if (!isSafeSourceRef(chapterId) || (titleId && !isSafeSourceRef(titleId)) || !Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex > 1000) {
    return sendJson(res, 400, { error: 'Invalid ' + label + ' page request.' });
  }
  const manifest = await sourceChapter(source, titleId, chapterId);
  const page = manifest.pages?.[pageIndex];
  if (!page || !imageAllowed(page.url)) return sendJson(res, 404, { error: 'Page is not in the ' + label + ' chapter manifest.' });
  const host = new URL(page.url).hostname.toLowerCase();
  const image = await fetchImageBytes(page.url, new Set([host]), 12 * 1024 * 1024, { Referer: referer });
  return sendBytes(res, 200, image.bytes, image.contentType, 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
}

// -------------------- Comick catalogue / chapter adapter --------------------
const COMICK_TTL = 5 * 60_000;
function extractComickImageUrls(chapterPayload) {
  const chapter = chapterPayload?.chapter || chapterPayload?.data?.chapter || chapterPayload?.data || chapterPayload;
  const values = chapter?.md_images || chapter?.images || chapter?.pages || chapter?.chapter_images || [];
  if (!Array.isArray(values)) return [];
  return values.map((item, index) => {
    if (typeof item === 'string') {
      const raw = /^https:\/\//i.test(item) ? item : `https://meo.comick.pictures/${item.replace(/^\/+/, '')}`;
      return { key: raw, url: raw, index };
    }
    const raw = item?.url || item?.src || item?.image || item?.b2key || item?.key || '';
    if (!raw) return null;
    const url = /^https:\/\//i.test(String(raw)) ? String(raw) : `https://meo.comick.pictures/${String(raw).replace(/^\/+/, '')}`;
    return { key: url, url, index };
  }).filter(Boolean);
}

function comickProviderEnabled() {
  return comickChapterAccessEnabled() || approvedComickHids().size > 0;
}
async function fetchComickJson(path) {
  if (!comickProviderEnabled()) {
    throw Object.assign(
      new Error('Comick is turned off because its upstream blocks Koma requests. Koma uses challenge-free providers instead.'),
      { status: 503, providerDisabled: true }
    );
  }
  if (Date.now() < comickBlockedUntil) {
    throw Object.assign(
      new Error('Comick is temporarily unavailable: its API returned a Cloudflare challenge (HTTP 403). Koma has paused Comick requests; retry after the cooldown or use another authorised source.'),
      { status: 503, providerBlocked: true, retryAfterSeconds: Math.ceil((comickBlockedUntil - Date.now()) / 1000) }
    );
  }
  try {
    return await fetchJson(`${COMICK}${path}`, { headers: { Accept: 'application/json' } }, 18_000);
  } catch (error) {
    const message = String(error?.message || '');
    if (Number(error?.status) === 403 && /cloudflare|just a moment|cf-chl|challenge/i.test(message)) {
      comickBlockedUntil = Date.now() + 10 * 60_000;
      throw Object.assign(
        new Error('Comick temporarily blocked Koma API requests with a Cloudflare challenge (HTTP 403). No chapter data was retrieved. Koma paused further Comick requests for 10 minutes.'),
        { status: 503, providerBlocked: true, retryAfterSeconds: 600 }
      );
    }
    throw error;
  }
}

async function comickSearch(query) {
  const q = String(query || '').trim().slice(0, 100);
  if (!comickProviderEnabled()) return { results: [], disabled: true };
  if (q.length < 2) return { results: [] };
  const key = `comick:search:${q.toLowerCase()}`;
  const cached = cacheGet(key, COMICK_TTL);
  if (cached) return cached;
  let payload;
  try {
    // Current Comick Catalog API search route. Content rating is restricted to safe.
    payload = await fetchComickJson(`/v1.0/search/?q=${encodeURIComponent(q)}&type=comic&content_rating=safe&limit=20`);
  } catch {
    // Compatibility route for older Comick API deployments.
    payload = await fetchComickJson(`/search?q=${encodeURIComponent(q)}`);
  }
  const rows = jsonArray(payload);
  const results = rows.map(row => {
    const hid = String(row.hid || row.comic?.hid || row.id || '');
    const country = normaliseCountry(row.country || row.country_of_origin || row.comic?.country);
    const genres = row.genres || row.tags || row.md_comics?.genres || [];
    const title = String(row.title || row.name || row.comic?.title || '').trim();
    if (!isSafeHid(hid) || !title || !country || row.is_nsfw === true || row.nsfw === true || containsBlockedTerms([title, genres])) return null;
    return {
      hid,
      slug: String(row.slug || row.comic?.slug || ''),
      title,
      desc: row.desc || row.description || '',
      cover_url: row.cover_url || row.thumbnail || row.cover || '',
      country,
      genres,
      year: Number(row.year) || null,
      last_chapter: row.last_chapter || row.last_released_number || null,
      approvedForChapters: isComickChapterApproved(hid)
    };
  }).filter(Boolean);
  const result = { results };
  cacheSet(key, result, COMICK_TTL);
  return result;
}

async function findComickTitle(hid, slug = '') {
  if (!isSafeHid(hid) || !isComickChapterApproved(hid)) {
    throw Object.assign(new Error('This Comick title HID is not approved for chapter access.'), { status: 403 });
  }
  const lookup = String(slug || hid).trim();
  if (!isSafeHid(lookup)) throw new Error('Invalid Comick title slug.');
  return fetchComickJson(`/comic/${encodeURIComponent(lookup)}`);
}

async function comickChapters(hid, slug = '') {
  const details = await findComickTitle(hid, slug);
  const slugKey = String(slug || details?.comic?.slug || details?.slug || '').trim();
  const titleHid = String(hid || '').trim();

  // Comick's chapter-list route is HID-based (not the title slug), English is
  // represented by the language code "gb", and its pagination is zero-based.
  // Keep fallbacks for older API deployments that accepted slug/en.
  const routeKeys = [...new Set([titleHid, slugKey].filter(Boolean))];
  const queryVariants = [
    { lang: 'gb', routeKeys },
    { lang: 'en', routeKeys },
    { lang: '', routeKeys }
  ];
  let collected = [];
  let lastError = null;

  for (const variant of queryVariants) {
    const variantRows = [];
    let routeWorked = false;
    for (const routeKey of variant.routeKeys) {
      const rowsForRoute = [];
      let routeFailed = false;
      for (let page = 0; page < 50; page++) {
        const params = new URLSearchParams({ limit: '100', page: String(page) });
        if (variant.lang) params.set('lang', variant.lang);
        try {
          const payload = await fetchComickJson(
            `/comic/${encodeURIComponent(routeKey)}/chapters?${params.toString()}`
          );
          const rows = jsonArray(payload);
          routeWorked = true;
          if (!rows.length) break;
          rowsForRoute.push(...rows.filter(row => !row.lang || isEnglish(row.lang)));
          if (rows.length < 100) break;
        } catch (error) {
          lastError = error;
          routeFailed = true;
          break;
        }
      }
      if (rowsForRoute.length) {
        variantRows.push(...rowsForRoute);
        break;
      }
      // If the HID route was accepted but empty, try the slug route and then
      // the next language parameter. Do not mistake a valid empty page for a
      // transport failure.
      if (routeFailed) continue;
    }
    if (variantRows.length) {
      collected = variantRows;
      break;
    }
    if (routeWorked) {
      // A valid endpoint with no matching English chapters can still have
      // firstChapters embedded in the title details; try those below.
      continue;
    }
  }

  let rows = collected;
  if (!rows.length) {
    const embedded = details?.chapters || details?.firstChapters ||
      details?.comic?.chapters || details?.comic?.firstChapters || [];
    rows = jsonArray({ chapters: embedded }).filter(row => !row.lang || isEnglish(row.lang));
  }

  const seen = new Set();
  rows = rows.filter(row => {
    const id = String(row.hid || row.id || '');
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  if (!rows.length && lastError) throw lastError;
  return { results: rows };
}

async function comickChapter(chapterHid, titleHid) {
  if (!isSafeHid(titleHid) || !isComickChapterApproved(titleHid) || !isSafeHid(chapterHid)) {
    throw Object.assign(new Error('Comick title or chapter is not approved.'), { status: 403 });
  }
  const key = `comick:chapter:${chapterHid}`;
  const cached = cacheGet(key, COMICK_TTL);
  if (cached) return cached;
  const payload = await fetchComickJson(`/chapter/${encodeURIComponent(chapterHid)}`);
  const pages = extractComickImageUrls(payload);
  if (!pages.length) return { pages: [], firstPageVerified: false };
  const allowed = comickImageHosts();
  let firstPageVerified = false;
  try {
    await fetchImageBytes(pages[0].url, allowed, 4 * 1024 * 1024);
    firstPageVerified = true;
  } catch {}
  const result = { pages, firstPageVerified };
  comickChapterCache.set(chapterHid, { result, expires: Date.now() + COMICK_TTL });
  cacheSet(key, result, COMICK_TTL);
  return result;
}

async function handleComickPage(q, res) {
  const chapterHid = String(q.hid || '');
  const titleHid = String(q.titleHid || '');
  const pageIndex = Number(q.page);
  const key = String(q.key || '');
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex > 500 || !key) {
    return sendJson(res, 400, { error: 'Invalid Comick page request.' });
  }
  const manifest = await comickChapter(chapterHid, titleHid);
  const page = manifest.pages?.[pageIndex];
  if (!manifest.firstPageVerified || !page || page.key !== key) return sendJson(res, 404, { error: 'Page is not in the approved Comick chapter manifest.' });
  const image = await fetchImageBytes(page.url, comickImageHosts(), 4 * 1024 * 1024);
  return sendBytes(res, 200, image.bytes, image.contentType, 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
}

// -------------------- Optional self-hosted Consumet adapter --------------------
function consumetBase() {
  const raw = String(process.env.CONSUMET_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  const url = new URL(raw);
  if (url.protocol !== 'https:') throw new Error('CONSUMET_BASE_URL must use HTTPS.');
  return url.href.replace(/\/+$/, '');
}
function consumetProvider() {
  const provider = String(process.env.CONSUMET_PROVIDER || 'mangadex').trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,40}$/.test(provider)) throw new Error('Invalid Consumet provider name.');
  return provider;
}
function consumetApproved(id) {
  return isSafeHid(id) && (
    consumetChapterAccessEnabled() || approvedConsumetIds().has(String(id).toLowerCase())
  );
}
async function consumetJson(path) {
  const base = consumetBase();
  if (!base) throw Object.assign(new Error('Consumet is disabled. Configure CONSUMET_BASE_URL.'), { status: 503 });
  return fetchJson(`${base}${path}`, { headers: { Accept: 'application/json' } }, 20_000);
}
async function consumetSearch(query) {
  const q = String(query || '').trim().slice(0, 100);
  if (q.length < 2 || !consumetBase()) return { results: [] };
  const provider = consumetProvider();
  const payload = await consumetJson(`/manga/${provider}/${encodeURIComponent(q)}`);
  const rows = jsonArray(payload).map(row => {
    const id = String(row.id || row.mangaId || '');
    const country = normaliseCountry(row.countryOfOrigin || row.country || row.origin);
    const title = String(row.title || row.name || '').trim();
    if (!isSafeHid(id) || !title || !country || row.isAdult === true || row.nsfw === true || containsBlockedTerms([title, row.genres])) return null;
    return {
      id,
      title,
      image: row.image || row.cover || row.poster || '',
      description: row.description || '',
      countryOfOrigin: country,
      genres: row.genres || [],
      approvedForChapters: consumetApproved(id)
    };
  }).filter(Boolean);
  return { results: rows };
}
async function consumetInfo(id) {
  if (!consumetApproved(id)) throw Object.assign(new Error('Consumet title is not approved for chapter access.'), { status: 403 });
  const provider = consumetProvider();
  return consumetJson(`/manga/${provider}/info/${encodeURIComponent(id)}`);
}
async function consumetChapter(chapterId, mangaId) {
  if (!consumetApproved(mangaId) || !isSafeHid(chapterId)) {
    throw Object.assign(new Error('Consumet title or chapter is not approved.'), { status: 403 });
  }
  const key = `consumet:chapter:${mangaId}:${chapterId}`;
  const cached = cacheGet(key, 3 * 60_000);
  if (cached) return cached;
  const provider = consumetProvider();
  const payload = await consumetJson(`/manga/${provider}/read/${encodeURIComponent(chapterId)}`);
  const rows = jsonArray(payload).map((entry, index) => {
    const url = typeof entry === 'string' ? entry : entry?.img || entry?.url || entry?.src || '';
    return url ? { url: String(url), index } : null;
  }).filter(Boolean);
  const allowed = consumetImageHosts();
  const pages = rows.filter(row => checkedHttpsUrl(row.url, allowed));
  let firstPageVerified = false;
  if (pages.length) {
    try { await fetchImageBytes(pages[0].url, allowed, 4 * 1024 * 1024); firstPageVerified = true; } catch {}
  }
  const result = { pages, firstPageVerified };
  cacheSet(key, result, 3 * 60_000);
  consumetChapterCache.set(`${mangaId}:${chapterId}`, { result, expires: Date.now() + 3 * 60_000 });
  return result;
}
async function handleConsumetPage(q, res) {
  const mangaId = String(q.mangaId || '');
  const chapterId = String(q.chapterId || '');
  const pageIndex = Number(q.page);
  const rawUrl = String(q.url || '');
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex > 500) return sendJson(res, 400, { error: 'Invalid Consumet page request.' });
  const manifest = await consumetChapter(chapterId, mangaId);
  const page = manifest.pages?.[pageIndex];
  if (!manifest.firstPageVerified || !page || page.url !== rawUrl) return sendJson(res, 404, { error: 'Page is not in the approved Consumet chapter manifest.' });
  const image = await fetchImageBytes(page.url, consumetImageHosts(), 4 * 1024 * 1024);
  return sendBytes(res, 200, image.bytes, image.contentType, 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
}

// -------------------- Books --------------------
function bookKey(title, author) { return `${String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${String(author || '').toLowerCase()}`; }
function normalisedBook({ id, title, author, cover, year, provider, downloadUrl = '', downloadId = '', isFullText = false, externalUrl = '', accessKind = 'catalogue-only' }) {
  if (!title) return null;
  return {
    id: String(id), title: String(title), authors: author ? [{ name: String(author) }] : [],
    cover: cover || '', year: year || null, provider,
    downloadUrl: downloadUrl || '', downloadId: downloadId || '', isFullText: Boolean(isFullText || downloadUrl),
    accessKind: isFullText || downloadUrl ? accessKind : 'catalogue-only',
    externalUrl: externalUrl || '', sources: [provider], sourceLinks: externalUrl ? [{ provider, url: externalUrl }] : []
  };
}
// Project Gutenberg's own OPDS catalogue is intended for ebook-reader clients.
// Do not scrape its human-facing HTML pages or attempt to bypass automated-access challenges.
function xmlTextField(source, tagName) {
  const match = String(source || '').match(new RegExp('<' + tagName + '\\b[^>]*>([\\s\\S]*?)<\\/' + tagName + '\\s*>', 'i'));
  return decodeFeedText(match?.[1] || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
function xmlLinkFields(source) {
  return [...String(source || '').matchAll(/<link\b([^>]*)>/gi)].map(match => {
    const attrs = match[1];
    const read = name => {
      const attribute = [...attrs.matchAll(/([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
        .find(value => value[1].toLowerCase() === name.toLowerCase());
      return decodeFeedText(attribute?.[2] ?? attribute?.[3] ?? '');
    };
    return { rel: read('rel'), type: read('type'), href: read('href'), title: read('title') };
  });
}
function gutenbergBookId(entry) {
  const candidates = [xmlTextField(entry, 'id'), ...xmlLinkFields(entry).map(link => link.href)];
  for (const candidate of candidates) {
    const match = String(candidate).match(/\/ebooks\/(\d+)(?:\.opds)?(?:[/?#\s]|$)/i);
    if (match) return match[1];
  }
  return '';
}
function gutenbergSafeUrl(raw) {
  try {
    const url = new URL(String(raw || ''), PROJECT_GUTENBERG + '/');
    if (url.protocol !== 'https:' || !['www.gutenberg.org', 'gutenberg.org'].includes(url.hostname.toLowerCase()) || url.username || url.password) return null;
    return url;
  } catch { return null; }
}
function gutenbergEpubLink(links) {
  return (Array.isArray(links) ? links : []).find(link => {
    const rel = String(link.rel || '').toLowerCase();
    const type = String(link.type || '').split(';')[0].trim().toLowerCase();
    return type === 'application/epub+zip' &&
      (rel === 'http://opds-spec.org/acquisition' || rel.startsWith('http://opds-spec.org/acquisition/') ||
       rel === 'https://opds-spec.org/acquisition' || rel.startsWith('https://opds-spec.org/acquisition/')) &&
      Boolean(gutenbergSafeUrl(link.href));
  }) || null;
}
async function fetchGutenbergRecord(bookId) {
  const id = String(bookId || '');
  if (!/^\d{1,8}$/.test(id)) throw Object.assign(new Error('Invalid Project Gutenberg book ID.'), { status: 400 });
  return cacheLoad('gutenberg:record:' + id, 60 * 60_000, async () => {
    const xml = await fetchText(PROJECT_GUTENBERG + '/ebooks/' + id + '.opds', {
      headers: { Accept: 'application/atom+xml, application/xml;q=0.9' }
    }, 20_000);
    return { xml, title: xmlTextField(xml, 'title'), links: xmlLinkFields(xml) };
  });
}
async function searchProjectGutenberg(query) {
  if (String(process.env.GUTENBERG_ENABLED || 'true').toLowerCase() === 'false') return [];
  const text = String(query || '').trim().slice(0, 140);
  if (!text) return [];
  const params = new URLSearchParams({ query: text });
  const xml = await cacheLoad('gutenberg:search:' + text.toLowerCase(), 5 * 60_000, () =>
    fetchText(PROJECT_GUTENBERG + '/ebooks/search.opds/?' + params, {
      headers: { Accept: 'application/atom+xml, application/xml;q=0.9' }
    }, 20_000)
  );
  const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  const candidates = [];
  const seen = new Set();
  for (const entry of entries) {
    const id = gutenbergBookId(entry);
    const title = xmlTextField(entry, 'title');
    const authorBlock = (entry.match(/<author\b[^>]*>[\s\S]*?<\/author>/i) || [])[0] || '';
    const author = xmlTextField(authorBlock, 'name') || xmlTextField(entry, 'content');
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    candidates.push({ id, title, author, links: xmlLinkFields(entry) });
  }
  // Search entries are lightweight navigation records. Read a limited first
  // page of full book records to confirm a genuine EPUB acquisition link.
  const checked = await Promise.allSettled(candidates.slice(0, 8).map(async candidate => {
    const record = await fetchGutenbergRecord(candidate.id);
    const links = [...candidate.links, ...record.links];
    const acquisition = gutenbergEpubLink(links);
    if (!acquisition) return null;
    const fileUrl = gutenbergSafeUrl(acquisition.href);
    if (!fileUrl) return null;
    const imageLink = links.find(link =>
      /^https?:\/\/opds-spec.org\/(?:image|image\/thumbnail)$/i.test(String(link.rel || '')) &&
      String(link.type || '').toLowerCase().startsWith('image/')
    );
    const cover = imageLink ? gutenbergSafeUrl(imageLink.href)?.href || '' : '';
    return normalisedBook({
      id: 'gutenberg:' + candidate.id,
      title: candidate.title,
      author: candidate.author,
      cover,
      provider: 'Project Gutenberg',
      downloadId: candidate.id,
      downloadUrl: fileUrl.href,
      isFullText: true,
      accessKind: 'public-domain-epub',
      externalUrl: PROJECT_GUTENBERG + '/ebooks/' + candidate.id
    });
  }));
  const results = checked.filter(item => item.status === 'fulfilled' && item.value).map(item => item.value);
  if (!results.length && checked.length && checked.every(item => item.status === 'rejected')) throw checked[0].reason;
  return results;
}
async function searchOpenLibrary(query) {
  if (String(process.env.OPEN_LIBRARY_ENABLED || 'true').toLowerCase() === 'false') return [];
  const p = new URLSearchParams({ q: query, limit: '12', fields: 'key,title,author_name,cover_i,first_publish_year' });
  const data = await fetchJson(`${OPEN_LIBRARY}/search.json?${p}`);
  return (data.docs || []).map(book => normalisedBook({
    id: `openlibrary:${book.key || book.title}`, title: book.title, author: book.author_name?.[0],
    cover: book.cover_i ? `https://covers.openlibrary.org/b/id/${book.cover_i}-L.jpg` : '',
    year: book.first_publish_year, provider: 'Open Library',
    externalUrl: book.key ? `https://openlibrary.org${book.key}` : ''
  })).filter(Boolean);
}
function decodeFeedText(value) {
  return String(value || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16) || 0))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n) || 0));
}
async function searchStandardEbooks(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const xml = await fetchText(STANDARD_EBOOKS_FEED, {
    headers: { Accept: 'application/atom+xml, application/xml;q=0.9' }
  }, 15_000);
  const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  return entries.map((entry, index) => {
    const title = decodeFeedText((entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]).replace(/<[^>]+>/g, '').trim();
    const author = decodeFeedText((entry.match(/<author\b[\s\S]*?<name[^>]*>([\s\S]*?)<\/name>[\s\S]*?<\/author>/i) || [])[1]).replace(/<[^>]+>/g, '').trim();
    const id = decodeFeedText((entry.match(/<id[^>]*>([\s\S]*?)<\/id>/i) || [])[1]).trim();
    const hrefs = [...entry.matchAll(/<link\b([^>]+)>/gi)].map(match => {
      const attrs = match[1];
      return {
        rel: (attrs.match(/\brel=["']([^"']+)/i) || [])[1] || '',
        href: (attrs.match(/\bhref=["']([^"']+)/i) || [])[1] || '',
        type: (attrs.match(/\btype=["']([^"']+)/i) || [])[1] || ''
      };
    });
    const pageUrl = hrefs.find(link => link.rel === 'alternate')?.href || id;
    if (!title || !(title.toLowerCase().includes(q) || author.toLowerCase().includes(q))) return null;
    let externalUrl = '';
    try {
      const url = new URL(pageUrl);
      if (url.protocol === 'https:' && url.hostname === 'standardebooks.org') externalUrl = url.href;
    } catch {}
    return normalisedBook({
      id: 'standardebooks:' + (id || index), title, author, provider: 'Standard Ebooks',
      externalUrl, accessKind: 'official-reader'
    });
  }).filter(Boolean);
}
async function searchInternetArchive(query) {
  const q = String(query || '').trim().slice(0, 120);
  if (!q) return [];
  const params = new URLSearchParams({
    q: `mediatype:texts AND (title:"${q.replace(/["\\]/g, ' ')}" OR creator:"${q.replace(/["\\]/g, ' ')}")`,
    fl: 'identifier,title,creator,year,mediatype',
    rows: '12', page: '1', output: 'json'
  });
  const data = await fetchJson(`${INTERNET_ARCHIVE}/advancedsearch.php?${params}`, {}, 18_000);
  return (data?.response?.docs || []).map((book, index) => {
    const identifier = String(book.identifier || '');
    if (!/^[A-Za-z0-9._-]{1,120}$/.test(identifier)) return null;
    return normalisedBook({
      id: 'archive:' + identifier, title: book.title,
      author: Array.isArray(book.creator) ? book.creator[0] : book.creator,
      year: Number(book.year) || null, provider: 'Internet Archive',
      cover: `https://archive.org/services/img/${encodeURIComponent(identifier)}`,
      externalUrl: `https://archive.org/details/${encodeURIComponent(identifier)}`,
      accessKind: 'archive-access-check'
    });
  }).filter(Boolean);
}

async function searchGoogleBooks(query) {
  const keys = envKeyList('GOOGLE_BOOKS_API_KEYS', 'GOOGLE_BOOKS_API_KEY');
  if (!keys.length) return [];
  const p = new URLSearchParams({ q: query, maxResults: '12', printType: 'books' });
  const baseUrl = `${GOOGLE_BOOKS}/volumes?${p}`;
  const data = await fetchJsonWithKeyRotation('Google Books', keys, key => ({
    url: baseUrl + '&key=' + encodeURIComponent(key)
  }), 15_000);
  return (data.items || []).map(item => {
    const info = item.volumeInfo || {}, access = item.accessInfo || {};
    const epub = access.epub || {};
    return normalisedBook({
      id: `google:${item.id}`, title: info.title, author: info.authors?.[0],
      cover: info.imageLinks?.thumbnail || info.imageLinks?.smallThumbnail || '',
      year: Number(String(info.publishedDate || '').slice(0, 4)) || null,
      provider: 'Google Books',
      downloadUrl: epub.isAvailable && epub.downloadLink ? epub.downloadLink : '',
      externalUrl: info.infoLink || ''
    });
  }).filter(Boolean);
}
async function searchHardcover(query) {
  const keys = envKeyList('HARDCOVER_API_KEYS', 'HARDCOVER_API_KEY');
  if (!keys.length) return [];
  // Optional metadata-only result provider. Hardcover does not serve EPUB files.
  const graph = `query KomaBooks($q: String!) { search(query: $q, query_type: "Book", per_page: 12) { results } }`;
  const data = await fetchJsonWithKeyRotation('Hardcover', keys, key => ({
    url: HARDCOVER,
    options: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ query: graph, variables: { q: query } })
    }
  }), 15_000);
  const rows = data?.data?.search?.results || [];
  return rows.map((row, i) => normalisedBook({
    id: `hardcover:${row.id || i}`, title: row.title || row.name,
    author: row.author || row.contributions?.[0]?.author?.name,
    cover: row.image?.url || row.cover_url || '', year: row.release_year || null,
    provider: 'Hardcover', externalUrl: row.url || ''
  })).filter(Boolean);
}

async function booksSearch(query) {
  const q = String(query || '').trim().slice(0, 140);
  if (!q) throw Object.assign(new Error('Book search text is required.'), { status: 400 });
  const providers = [
    ['Project Gutenberg', () => searchProjectGutenberg(q)],
    ['Open Library', () => searchOpenLibrary(q)],
    ['Google Books', () => searchGoogleBooks(q)],
    ['Hardcover', () => searchHardcover(q)],
    ['Standard Ebooks', () => searchStandardEbooks(q)],
    ['Internet Archive', () => searchInternetArchive(q)]
  ];
  const settled = await Promise.allSettled(providers.map(([, fn]) => fn()));
  const resultGroups = [];
  const providerStatus = [];
  settled.forEach((entry, i) => {
    providerStatus.push({ name: providers[i][0], ok: entry.status === 'fulfilled', error: entry.status === 'rejected' ? String(entry.reason?.message || 'Unavailable') : '' });
    if (entry.status === 'fulfilled') resultGroups.push(entry.value);
  });
  const map = new Map();
  for (const group of resultGroups) for (const book of group) {
    const author = book.authors?.[0]?.name || '';
    const key = bookKey(book.title, author);
    if (!map.has(key)) map.set(key, book);
    else {
      const current = map.get(key);
      if (!current.cover && book.cover) current.cover = book.cover;
      current.sources = [...new Set([...(current.sources || [current.provider]), ...(book.sources || [book.provider])])];
      current.sourceLinks = [...new Map([...(current.sourceLinks || []), ...(book.sourceLinks || [])].map(link => [link.provider, link])).values()];
      if (!current.downloadUrl && book.downloadUrl) current.downloadUrl = book.downloadUrl;
      if (!current.downloadId && book.downloadId) current.downloadId = book.downloadId;
      current.isFullText = Boolean(current.isFullText || book.isFullText);
      if (!current.externalUrl && book.externalUrl) current.externalUrl = book.externalUrl;
    }
  }
  return { results: [...map.values()].slice(0, 40), providers: providerStatus };
}


async function fetchGutenbergEpub(bookId) {
  const id = String(bookId || '');
  if (!/^\d{1,8}$/.test(id)) throw Object.assign(new Error('Invalid Project Gutenberg book ID.'), { status: 400 });
  const record = await fetchGutenbergRecord(id);
  const acquisition = gutenbergEpubLink(record.links);
  if (!acquisition) throw Object.assign(new Error('Project Gutenberg does not list an EPUB acquisition link for this title.'), { status: 404 });
  const target = gutenbergSafeUrl(acquisition.href);
  if (!target) throw Object.assign(new Error('Project Gutenberg supplied an unapproved EPUB URL.'), { status: 502 });
  const response = await fetchResponse(target.href, {
    headers: { Accept: 'application/epub+zip, application/octet-stream;q=0.9' }
  }, 45_000);
  if (!response.ok) throw Object.assign(new Error('Project Gutenberg returned HTTP ' + response.status + ' for the EPUB.'), { status: response.status });
  const finalUrl = gutenbergSafeUrl(response.url || target.href);
  if (!finalUrl) throw Object.assign(new Error('Project Gutenberg redirected to an unapproved download host.'), { status: 502 });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error('Project Gutenberg returned an empty EPUB.');
  if (bytes.length > 60 * 1024 * 1024) throw Object.assign(new Error('The EPUB exceeds Koma’s 60 MB download limit.'), { status: 413 });
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw Object.assign(new Error('Project Gutenberg did not return a valid EPUB ZIP file.'), { status: 502 });
  }
  return { bytes, title: String(record.title || 'Project Gutenberg ' + id) };
}
function safeProviderMessage(message) {
  const text = String(message || 'Provider request failed.').slice(0, 300);
  if (/!doctype html|<html/i.test(text) || (/cloudflare|just a moment|cf-chl/i.test(text) && !/comick/i.test(text))) {
    return 'This source is temporarily unavailable. Koma will use another source.';
  }
  return text;
}
function diagnosticState(error) {
  const status = Number(error?.status) || 0;
  const message = safeProviderMessage(error?.message || 'Provider request failed.').slice(0, 240);
  if (status === 403 && /cloudflare|just a moment|challenge/i.test(message)) return { status: 'blocked', detail: message };
  if (status === 401 || status === 403) return { status: 'forbidden', detail: message };
  if (status === 404) return { status: 'not-found', detail: message };
  if (status === 429) return { status: 'rate-limited', detail: message };
  if (status >= 500 || status === 504) return { status: 'upstream-error', detail: message };
  return { status: 'error', detail: message };
}

// Central diagnostic metadata for every provider Koma can call. All of these
// requests run inside this fixed-route /api/proxy backend. Arbitrary URLs are
// never accepted and /api/web is not used for Koma provider traffic.
const KOMA_DIAGNOSTIC_ROUTES = Object.freeze({
  'MangaDex': { id: 'mangadex', requestedUrl: 'https://api.mangadex.org', route: '/api/proxy?type=chapter + image (fixed MangaDex feed and upload hosts)', sources: ['api.mangadex.org', 'uploads.mangadex.org', 'api.mangadex.network'] },
  'MangaFire': { id: 'mangafire', requestedUrl: 'https://mangafire.to/api/v2', route: '/api/proxy?type=source-search / source-chapters / source-chapter / source-page', sources: ['mangafire.to', 's.mfcdn.nl'] },
  '1Manga': { id: 'onemanga', requestedUrl: 'https://1manga.co', route: '/api/proxy?type=source-search / source-chapters / source-chapter / source-page', sources: ['1manga.co'] },
  'Asura Scans': { id: 'asura', requestedUrl: 'https://api.asurascans.com/api', route: '/api/proxy?type=source-search / source-chapters / source-chapter / source-page', sources: ['api.asurascans.com', 'asurascans.com', 'cdn.asurascans.com'] },
  'MangaKatana': { id: 'mangakatana', requestedUrl: 'https://mangakatana.com', route: '/api/proxy?type=source-search / source-chapters / source-chapter / source-page', sources: ['mangakatana.com'] },
  'MangaRead': { id: 'mangaread', requestedUrl: 'https://www.mangaread.org', route: '/api/proxy?type=source-search / source-chapters / source-chapter / source-page', sources: ['www.mangaread.org'] },
  'MangaPill': { id: 'mangapill', requestedUrl: 'https://mangapill.com', route: '/api/proxy?type=source-search / source-chapters / source-chapter / source-page', sources: ['mangapill.com'] },
  'AniList': { id: 'anilist', requestedUrl: 'https://graphql.anilist.co', route: '/api/proxy?type=anilist-search / catalogue', sources: ['graphql.anilist.co', 's4.anilist.co'] },
  'Kitsu': { id: 'kitsu', requestedUrl: 'https://kitsu.io/api/edge', route: '/api/proxy?type=kitsu-search', sources: ['kitsu.io', 'media.kitsu.io', 'media.kitsu.app'] },
  'Tenrai': { id: 'tenrai', requestedUrl: 'https://api.tenrai.org/v1', route: '/api/proxy?type=tenrai-search', sources: ['api.tenrai.org'] },
  'MangaBaka': { id: 'mangabaka', requestedUrl: 'https://api.mangabaka.org/v2', route: '/api/proxy?type=mangabaka-search', sources: ['api.mangabaka.org', 'cdn.mangabaka.dev', 'cdn.mangabaka.org'] },
  'MangaUpdates': { id: 'mangaupdates', requestedUrl: 'https://api.mangaupdates.com/v1', route: '/api/proxy?type=mangaupdates-search', sources: ['api.mangaupdates.com', 'cdn.mangaupdates.com'] },
  'MyAnimeList': { id: 'mal', requestedUrl: 'https://api.myanimelist.net/v2', route: '/api/proxy?type=mal-search', sources: ['api.myanimelist.net', 'cdn.myanimelist.net'] },
  'Comick': { id: 'comick', requestedUrl: 'https://api.comick.dev', route: '/api/proxy?type=comick-* (only for approved titles; disabled by default)', sources: ['api.comick.dev', 'meo.comick.pictures'] },
  'Consumet': { id: 'consumet', requestedUrl: 'self-hosted CONSUMET_BASE_URL', route: '/api/proxy?type=consumet-* (self-hosted HTTPS service)', sources: ['self-hosted HTTPS service'] }
});
function diagnosticClassification(status) {
  if (status === 'online') return 'Working';
  if (status === 'partial') return 'Partially supported';
  if (status === 'blocked' || status === 'forbidden') return 'Blocked by source';
  if (status === 'disabled' || status === 'not-configured') return 'Disabled or not configured';
  if (status === 'not-tested') return 'Not tested';
  return 'Unavailable upstream';
}

async function runSourceDiagnostics() {
  if (diagnosticsCache && Date.now() - diagnosticsCacheAt < 120_000) return diagnosticsCache;
  const sampleMangaId = String(process.env.KOMA_DIAGNOSTIC_MANGA_ID || 'df5f8e3d-64a1-4287-8f08-4a732e9cb757');
  const sampleChapterId = String(process.env.KOMA_DIAGNOSTIC_CHAPTER_ID || '8155d766-6757-4be3-956d-92f66d8358c9');
  const check = async (name, run) => {
    const started = Date.now();
    try { return { name, ...await run(), responseTimeMs: Date.now() - started }; }
    catch (error) {
      const state = diagnosticState(error);
      return { name, ...state, upstreamStatus: Number(error?.status) || null, failureReason: state.detail, responseTimeMs: Date.now() - started };
    }
  };
  const providers = await Promise.all([
    check('MangaDex', async () => {
      const p = new URLSearchParams({ limit: '10', 'translatedLanguage[]': 'en', includeUnavailable: '1' });
      const feed = await fetchJson(`${MD}/manga/${encodeURIComponent(sampleMangaId)}/feed?${p.toString()}`);
      const rows = Array.isArray(feed.data) ? feed.data.filter(row =>
        row?.attributes?.isUnavailable !== true && !String(row?.attributes?.externalUrl || '').trim()
      ) : [];
      const manifest = await getAtHome(sampleChapterId, true);
      const chapter = manifest?.chapter || {};
      const files = Array.isArray(chapter.dataSaver) && chapter.dataSaver.length
        ? chapter.dataSaver : (Array.isArray(chapter.data) ? chapter.data : []);
      if (!files.length) throw Object.assign(new Error('The diagnostic chapter has no page files.'), { status: 404 });
      const quality = Array.isArray(chapter.dataSaver) && chapter.dataSaver.length ? 'data-saver' : 'data';
      const imageUrl = mdImageUrl(manifest, quality, files[0]);
      const image = await fetchMangaDexImage(imageUrl, 4 * 1024 * 1024);
      return {
        status: rows.length && image.bytes.length ? 'online' : 'partial',
        catalogue: 'not-tested',
        chapters: `${rows.length} English chapter rows in the sample title`,
        pages: `First page fetched successfully · ${files.length} pages in the diagnostic chapter`,
        detail: `Feed HTTP 200 · page image HTTP 200 · ${image.bytes.length} bytes`
      };
    }),
    check('AniList', async () => {
      const result = await handleAniListSearch({ q: 'Myst, Might, Mayhem', mode: 'search', country: 'KR' });
      const count = result?.data?.Page?.media?.length || 0;
      return { status: 'online', catalogue: `${count} matching catalogue entries`, chapters: 'metadata only', pages: 'not provided', detail: 'Catalogue search responded; AniList does not serve chapter images.' };
    }),
    check('Kitsu', async () => {
      const result = await handleKitsuSearch({ q: 'Myst, Might, Mayhem', mode: 'search' });
      const count = Array.isArray(result?.data) ? result.data.length : 0;
      return { status: 'online', catalogue: `${count} matching catalogue entries`, chapters: 'metadata only', pages: 'not provided', detail: 'Catalogue search responded; Kitsu does not serve chapter images in Koma.' };
    }),
    check('Tenrai', async () => {
      const result = await handleTenraiSearch({ q: 'Myst, Might, Mayhem', mode: 'search' });
      const count = Array.isArray(result?.data) ? result.data.length : 0;
      return { status: 'online', catalogue: `${count} matching catalogue entries`, chapters: 'metadata only', pages: 'not provided', detail: 'Jikan-compatible metadata service; no chapter-page endpoint is used by Koma.' };
    }),
    check('MangaBaka', async () => {
      const result = await handleMangaBakaSearch({ q: 'Myst, Might, Mayhem', mode: 'search', country: 'KR' });
      const count = Array.isArray(result?.results) ? result.results.length : 0;
      return { status: 'online', catalogue: `${count} matching catalogue entries`, chapters: 'metadata only', pages: 'not provided', detail: 'Keyless MangaBaka catalogue fallback responded; it does not host chapter pages.' };
    }),
    check('MangaUpdates', async () => {
      const result = await handleMangaUpdatesSearch({ q: 'Myst, Might, Mayhem' });
      const count = Array.isArray(result?.results) ? result.results.length : 0;
      return { status: 'online', catalogue: `${count} matching catalogue entries`, chapters: 'metadata only', pages: 'not provided', detail: 'Keyless MangaUpdates catalogue fallback responded; it does not host chapter pages.' };
    }),
    check('MangaFire', async () => {
      const search = await mangafireSearch('Boruto');
      const top = search.results?.[0];
      if (!top) return { status: 'partial', catalogue: '0 search results', chapters: 'no match', pages: 'not tested', detail: 'MangaFire search responded but returned no safe title.' };
      const chapters = await mangafireChapters(top.id);
      const first = chapters[0];
      if (!first) return { status: 'partial', catalogue: `${search.results.length} search results`, chapters: 'no English chapters', pages: 'not tested', detail: 'MangaFire matched a title but returned no English chapter rows.' };
      const manifest = await mangafireChapter(top.id, first.id);
      return { status: manifest.pages.length ? 'online' : 'partial', catalogue: `${search.results.length} search results`, chapters: `${chapters.length} English chapter rows`, pages: `${manifest.pages.length} page images in the first chapter`, detail: 'MangaFire catalogue, chapter list and page manifest responded.' };
    }),
    check('1Manga', async () => {
      const search = await oneMangaSearch('Boruto');
      const top = search.results?.[0];
      if (!top) return { status: 'partial', catalogue: '0 search results', chapters: 'no match', pages: 'not tested', detail: '1Manga search responded but returned no safe title.' };
      const chapters = await oneMangaChapters(top.id);
      const first = chapters[0];
      if (!first) return { status: 'partial', catalogue: `${search.results.length} search results`, chapters: 'no English chapters', pages: 'not tested', detail: '1Manga matched a title but returned no English chapter rows.' };
      const manifest = await oneMangaChapter(top.id, first.id);
      return { status: manifest.pages.length ? 'online' : 'partial', catalogue: `${search.results.length} search results`, chapters: `${chapters.length} English chapter rows`, pages: `${manifest.pages.length} page images in the first chapter`, detail: '1Manga catalogue, chapter list and page manifest responded.' };
    }),
    check('Asura Scans', async () => {
      const search = await asuraSearch('Solo Leveling');
      const top = search.results?.find(row => /^solo leveling$/i.test(row.title)) || search.results?.[0];
      if (!top) return { status: 'partial', catalogue: '0 search results', chapters: 'no match', pages: 'not tested', detail: 'Asura Scans search responded but returned no safe title.' };
      const chapters = await asuraChapters(top.id);
      const first = chapters[0];
      if (!first) return { status: 'partial', catalogue: `${search.results.length} search results`, chapters: 'no unlocked chapters', pages: 'not tested', detail: 'Asura Scans matched a title but returned no unlocked chapter rows.' };
      const manifest = await asuraChapter(top.id, first.id);
      return { status: manifest.pages.length ? 'online' : 'partial', catalogue: `${search.results.length} search results`, chapters: `${chapters.length} unlocked chapter rows`, pages: `${manifest.pages.length} page images in the first chapter`, detail: 'Asura Scans catalogue, chapter list and page manifest responded.' };
    }),
    check('MangaKatana', async () => {
      const search = await mangaKatanaSearch('One Piece');
      const top = search.results?.find(row => /^one piece$/i.test(row.title)) || search.results?.[0];
      if (!top) return { status: 'partial', catalogue: '0 search results', chapters: 'no match', pages: 'not tested', detail: 'MangaKatana search responded but returned no safe title.' };
      const chapters = await mangaKatanaChapters(top.id);
      const first = chapters[0];
      if (!first) return { status: 'partial', catalogue: `${search.results.length} search results`, chapters: 'no chapters', pages: 'not tested', detail: 'MangaKatana matched a title but returned no chapter rows.' };
      const manifest = await mangaKatanaChapter(top.id, first.id);
      return { status: manifest.pages.length ? 'online' : 'partial', catalogue: `${search.results.length} search results`, chapters: `${chapters.length} chapter rows`, pages: `${manifest.pages.length} page images in the first chapter`, detail: 'MangaKatana catalogue, chapter list and page manifest responded.' };
    }),
    check('MangaRead', async () => {
      const search = await mangaReadSearch('One Piece');
      const top = search.results?.find(row => /^one piece$/i.test(row.title)) || search.results?.[0];
      if (!top) return { status: 'partial', catalogue: '0 search results', chapters: 'no match', pages: 'not tested', detail: 'MangaRead search responded but returned no safe title.' };
      const chapters = await mangaReadChapters(top.id);
      const first = chapters[0];
      if (!first) return { status: 'partial', catalogue: `${search.results.length} search results`, chapters: 'no chapters', pages: 'not tested', detail: 'MangaRead matched a title but returned no chapter rows.' };
      const manifest = await mangaReadChapter(top.id, first.id);
      return { status: manifest.pages.length ? 'online' : 'partial', catalogue: `${search.results.length} search results`, chapters: `${chapters.length} chapter rows`, pages: `${manifest.pages.length} page images in the first chapter`, detail: 'MangaRead catalogue, chapter list and page manifest responded.' };
    }),
    check('MangaPill', async () => {
      const search = await mangaPillSearch('One Piece');
      const top = search.results?.find(row => /^one piece$/i.test(row.title)) || search.results?.[0];
      if (!top) return { status: 'partial', catalogue: '0 search results', chapters: 'no match', pages: 'not tested', detail: 'MangaPill search responded but returned no safe title.' };
      const chapters = await mangaPillChapters(top.id);
      const first = chapters[0];
      if (!first) return { status: 'partial', catalogue: `${search.results.length} search results`, chapters: 'no chapters', pages: 'not tested', detail: 'MangaPill matched a title but returned no chapter rows.' };
      const manifest = await mangaPillChapter(top.id, first.id);
      return { status: manifest.pages.length ? 'online' : 'partial', catalogue: `${search.results.length} search results`, chapters: `${chapters.length} chapter rows`, pages: `${manifest.pages.length} page images in the first chapter`, detail: 'MangaPill catalogue, chapter list and page manifest responded.' };
    }),
    check('MyAnimeList', async () => {
      if (!envKeyCount('MAL_CLIENT_IDS', 'MAL_CLIENT_ID')) {
        return { status: 'not-configured', catalogue: 'optional Client ID not configured', chapters: 'metadata only', pages: 'not provided', detail: 'A Client ID is optional and only enables metadata lookup.' };
      }
      const result = await handleMyAnimeListSearch({ q: 'Myst, Might, Mayhem' });
      return { status: 'online', catalogue: `${(result.data || []).length} matching catalogue entries`, chapters: 'metadata only', pages: 'not provided', detail: 'MAL metadata endpoint responded.' };
    }),
    check('Comick', async () => {
      if (!comickProviderEnabled()) {
        return { status: 'disabled', catalogue: 'Turned off', chapters: 'unavailable', pages: 'not provided', detail: 'Comick is turned off because its upstream blocks Koma requests. Koma uses challenge-free providers instead.' };
      }
      const result = await comickSearch('Myst, Might, Mayhem');
      const rows = Array.isArray(result.results) ? result.results : [];
      const match = rows.find(row => isComickChapterApproved(row.hid));
      if (!match) {
        return { status: 'partial', catalogue: `${rows.length} search results`, chapters: 'not enabled for returned titles', pages: 'not tested', detail: 'Search works, but no returned title is approved for chapter access.' };
      }
      const chapters = await comickChapters(match.hid, match.slug);
      const count = Array.isArray(chapters.results) ? chapters.results.length : 0;
      return { status: 'online', catalogue: `${rows.length} search results`, chapters: `${count} English chapter rows`, pages: 'requires chapter image probe', detail: 'Comick chapter endpoint responded.' };
    }),
    check('Consumet', async () => {
      if (!consumetBase()) return { status: 'not-configured', catalogue: 'self-hosted server not configured', chapters: 'unavailable', pages: 'unavailable', detail: 'Set CONSUMET_BASE_URL to your own HTTPS service before enabling this source.' };
      const result = await consumetSearch('Myst, Might, Mayhem');
      const rows = Array.isArray(result.results) ? result.results : [];
      const match = rows.find(row => consumetApproved(row.id));
      if (!match) return { status: 'partial', catalogue: `${rows.length} search results`, chapters: 'no approved match', pages: 'not tested', detail: 'Self-hosted service answered but returned no approved matching title.' };
      const info = await consumetInfo(match.id);
      return { status: 'online', catalogue: `${rows.length} search results`, chapters: `${Array.isArray(info.chapters) ? info.chapters.length : 0} chapter rows`, pages: 'not tested', detail: 'Self-hosted provider information endpoint responded.' };
    }),
  ]);
  const routedProviders = providers.map(provider => {
    const meta = KOMA_DIAGNOSTIC_ROUTES[provider.name] || {};
    const classification = diagnosticClassification(provider.status);
    return {
      ...provider,
      id: meta.id || '',
      requestedUrl: meta.requestedUrl || '',
      route: meta.route || '/api/proxy (fixed-route server relay)',
      transport: 'server-fixed-route',
      proxyStatus: 200,
      proxyStatusNote: 'This row came from /api/proxy?type=diagnostics returning HTTP 200; provider HTTP calls happen inside that server function, not through a browser /api/web request.',
      upstreamStatus: provider.upstreamStatus != null ? provider.upstreamStatus : (provider.status === 'online' ? 200 : null),
      mime: 'not separately captured by diagnostic probe',
      cache: 'bounded server cache where supported; per-provider hit not measured',
      cacheResult: 'not measured per provider',
      failureReason: provider.status === 'online' ? '' : (provider.failureReason || provider.detail || ''),
      compatibility: classification === 'Working' ? 'Working through the fixed-route /api/proxy server relay' : classification + '; see failure reason',
      classification,
      durationMs: provider.responseTimeMs,
      sources: meta.sources || []
    };
  });
  const result = {
    ok: true,
    testedAt: new Date().toISOString(),
    providers: routedProviders,
    routingPolicy: {
      app: 'Koma',
      endpoint: '/api/proxy',
      mode: 'server-fixed-route',
      arbitraryUrlProxy: false,
      apiWebUsedForProviders: false,
      note: 'All Koma providers use the existing fixed-route server relay in /api/proxy. This preserves its image allowlists and avoids recursive proxy loops. No silent direct fallback is performed.'
    },
    configured: {
      tenraiServerKeys: envKeyCount('TENRAI_SERVER_KEYS', 'TENRAI_SERVER_KEY'),
      myAnimeListClientIds: envKeyCount('MAL_CLIENT_IDS', 'MAL_CLIENT_ID'),
      consumetServer: Boolean(consumetBase()),
      comickChapterAccessEnabled: comickChapterAccessEnabled(),
      mangafireKeys: 1
    }
  };
  diagnosticsCache = result;
  diagnosticsCacheAt = Date.now();
  return result;
}


function comickTitleMatchScore(candidateTitle, expectedTitle) {
  const clean = value => String(value || '').normalize('NFKD').toLowerCase()
    .replace(/[\\u0300-\\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const a = clean(candidateTitle), b = clean(expectedTitle);
  if (!a || !b) return 0;
  if (a === b) return 100;
  const aa = new Set(a.split(' ').filter(Boolean));
  const bb = new Set(b.split(' ').filter(Boolean));
  const shared = [...aa].filter(token => bb.has(token)).length;
  const smaller = Math.min(aa.size, bb.size);
  return smaller >= 2 && shared / smaller >= 0.9 ? 85 + Math.round(shared / smaller * 10) : 0;
}

async function runComickTitleDiagnostics(query, expectedTitle, expectedCountry) {
  if (!comickProviderEnabled()) {
    return {
      ok: true, testedAt: new Date().toISOString(), query: String(query || ''), expectedTitle: String(expectedTitle || ''),
      status: 'disabled', detail: 'Comick is turned off because its upstream blocks Koma requests. Koma uses challenge-free providers instead.',
      searchResults: 0, candidates: []
    };
  }
  const q = String(query || expectedTitle || '').trim().slice(0, 100);
  const title = String(expectedTitle || q).trim().slice(0, 140);
  const country = normaliseCountry(expectedCountry);
  if (q.length < 2 || title.length < 2) {
    throw Object.assign(new Error('Enter a title with at least two characters.'), { status: 400 });
  }
  const search = await comickSearch(q);
  const rows = Array.isArray(search.results) ? search.results : [];
  const ranked = rows.map(row => ({
    row,
    score: comickTitleMatchScore(row.title, title)
  })).sort((a, b) => b.score - a.score).slice(0, 8);
  const candidates = [];
  for (const candidate of ranked) {
    const row = candidate.row;
    const report = {
      title: row.title,
      hid: row.hid,
      country: row.country,
      titleMatchScore: candidate.score,
      approvedForChapters: row.approvedForChapters === true,
      status: 'not-tested',
      chapterCount: 0,
      englishChapterCount: 0,
      firstPageVerified: false,
      detail: ''
    };
    if (candidate.score < 85) {
      report.status = 'title-mismatch';
      report.detail = 'Comick search returned this title, but its name does not confidently match the selected catalogue title.';
    } else if (country && row.country !== country) {
      report.status = 'country-mismatch';
      report.detail = 'The Comick catalogue origin does not match the selected title origin.';
    } else if (!row.approvedForChapters) {
      report.status = 'not-approved';
      report.detail = 'This Comick title is not enabled for chapter access.';
    } else {
      try {
        const chapterData = await comickChapters(row.hid, row.slug || '');
        const chapters = Array.isArray(chapterData.results) ? chapterData.results : [];
        report.chapterCount = chapters.length;
        report.englishChapterCount = chapters.filter(ch => !ch.lang || isEnglish(ch.lang)).length;
        const first = chapters.find(ch => isSafeHid(ch.hid || ch.id));
        if (!first) {
          report.status = 'no-english-chapters';
          report.detail = 'The title matched, but Comick returned no English chapter records.';
        } else {
          const manifest = await comickChapter(String(first.hid || first.id), row.hid);
          report.firstPageVerified = manifest.firstPageVerified === true && manifest.pages?.length > 0;
          report.status = report.firstPageVerified ? 'readable' : 'image-unverified';
          report.detail = report.firstPageVerified
            ? 'The first chapter image was fetched successfully. Koma can verify this source path.'
            : 'Chapter records exist, but the first page image could not be verified.';
        }
      } catch (error) {
        report.status = 'upstream-error';
        report.detail = String(error?.message || 'Comick chapter or image check failed.').slice(0, 240);
      }
    }
    candidates.push(report);
    if (report.status === 'readable') break;
  }
  const best = candidates.find(candidate => candidate.status === 'readable') ||
    candidates.find(candidate => ['image-unverified', 'no-english-chapters', 'upstream-error'].includes(candidate.status)) ||
    candidates[0] || null;
  return {
    ok: true,
    testedAt: new Date().toISOString(),
    query: q,
    expectedTitle: title,
    expectedCountry: country || '',
    searchResults: rows.length,
    status: best?.status || 'no-match',
    detail: best?.detail || 'Comick returned no safe catalogue candidates for this search.',
    candidates
  };
}

// -------------------- Fixed-route request handler --------------------
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed.' });
  if (rateLimited(req)) return sendJson(res, 429, { error: 'Request limit reached. Try again in a minute.' });

  const q = req.query || {};
  const type = String(q.type || '');
  try {
    if (type === 'comick-title-diagnostics') {
      const data = await runComickTitleDiagnostics(q.q, q.expectedTitle || q.title, q.country);
      return sendJson(res, 200, data, { 'Cache-Control': 'no-store' });
    }

    if (type === 'diagnostics') {
      const data = await runSourceDiagnostics();
      return sendJson(res, 200, data, { 'Cache-Control': 'no-store' });
    }

    if (type === 'health') {
      return sendJson(res, 200, {
        ok: true,
        service: 'Koma API',
        providers: ['AniList', 'MangaBaka', 'MangaUpdates', 'Tenrai', 'MyAnimeList (optional)', 'Kitsu', 'MangaDex', 'MangaFire', '1Manga', 'Asura Scans', 'MangaKatana', 'MangaRead', 'MangaPill', 'Consumet (self-hosted)'],
        configured: {
          comickChapterAllowlist: approvedComickHids().size,
          comickAllSafeTitles: comickChapterAccessEnabled(),
          comickImageHosts: comickImageHosts().size,
          consumet: Boolean(process.env.CONSUMET_BASE_URL),
          consumetProvider: String(process.env.CONSUMET_PROVIDER || 'mangadex'),
          consumetChapterAllowlist: approvedConsumetIds().size,
          consumetAllSafeTitles: consumetChapterAccessEnabled(),
          consumetImageHosts: consumetImageHosts().size,
          tenraiServerKey: envKeyCount('TENRAI_SERVER_KEYS', 'TENRAI_SERVER_KEY') > 0,
          tenraiServerKeys: envKeyCount('TENRAI_SERVER_KEYS', 'TENRAI_SERVER_KEY'),
          myAnimeList: envKeyCount('MAL_CLIENT_IDS', 'MAL_CLIENT_ID') > 0,
          myAnimeListClientIds: envKeyCount('MAL_CLIENT_IDS', 'MAL_CLIENT_ID'),
          mangaFireConfigured: true,
          oneMangaConfigured: true,
          asuraScansConfigured: true,
          mangaKatanaConfigured: true,
          mangaReadConfigured: true,
          mangaPillConfigured: true,
          comickDisabledByDefault: !comickProviderEnabled()
        }
      });
    }

    if (type === 'anilist-search') {
      const data = await handleAniListSearch(q);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' });
    }

    if (type === 'mangabaka-search') {
      const data = await handleMangaBakaSearch(q);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' });
    }

    if (type === 'mangaupdates-search') {
      const data = await handleMangaUpdatesSearch(q);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' });
    }

    if (type === 'kitsu-search') {
      const data = await handleKitsuSearch(q);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' });
    }

    if (type === 'tenrai-search') {
      const data = await handleTenraiSearch(q);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=60, s-maxage=600, stale-while-revalidate=1200' });
    }

    if (type === 'mal-search') {
      const data = await handleMyAnimeListSearch(q);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=60, s-maxage=600, stale-while-revalidate=1200' });
    }

    if (type === 'manga-search') {
      const title = String(q.q || '').trim().slice(0, 140);
      if (!title) return sendJson(res, 400, { error: 'Search text is required.' });
      const data = await fetchJson(buildMangaDexSearchUrl(title, q.limit));
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' });
    }

    if (type === 'chapters') {
      const mangaId = String(q.mangaId || '');
      if (!isSafeUuid(mangaId)) return sendJson(res, 400, { error: 'Invalid MangaDex manga ID.' });
      const limit = Math.min(100, Math.max(1, Number(q.limit) || 100));
      const offset = Math.min(9900, Math.max(0, Number(q.offset) || 0));
      const p = new URLSearchParams();
      p.set('limit', String(limit)); p.set('offset', String(offset));
      p.append('translatedLanguage[]', 'en');
      p.append('includes[]', 'scanlation_group');
      // Request external-link entries too. Koma displays these as source links,
      // never as MangaDex-hosted reader/download buttons.
      p.set('includeExternalUrl', '1');
      // Do not send includeEmptyPages: MangaDex has had feed omissions when this filter is set.
      // Request the full feed; this title returned chapters with 1 but zero rows with 0.
      // Filter takedown rows locally below, while retaining externally linked source rows.
      p.set('includeUnavailable', '1');
      p.set('order[volume]', 'asc'); p.set('order[chapter]', 'asc');
      let data = await fetchJson(MD + '/manga/' + mangaId + '/feed?' + p.toString());
      let rawRows = Array.isArray(data.data) ? data.data : [];

      // MangaDex has intermittently returned an empty collection for the
      // fully-filtered feed even when the same manga has English chapters.
      // Retry progressively simpler, bounded queries. Keep the upstream total
      // and raw page size so the frontend can paginate without silently
      // treating a transient empty response as "no chapters".
      if (rawRows.length === 0) {
        const fallbackVariants = [
          { limit: Math.min(limit, 10), includeUnavailable: '1' },
          { limit: Math.min(limit, 10) }
        ];
        let lastFallbackError = null;
        for (const variant of fallbackVariants) {
          const fallback = new URLSearchParams();
          fallback.set('limit', String(variant.limit));
          if (offset > 0) fallback.set('offset', String(offset));
          fallback.append('translatedLanguage[]', 'en');
          if (variant.includeUnavailable) fallback.set('includeUnavailable', variant.includeUnavailable);
          if (variant.includeExternalUrl) fallback.set('includeExternalUrl', variant.includeExternalUrl);
          try {
            const fallbackData = await fetchJson(MD + '/manga/' + mangaId + '/feed?' + fallback.toString());
            const fallbackRows = Array.isArray(fallbackData.data) ? fallbackData.data : [];
            if (fallbackRows.length > 0) {
              data = fallbackData;
              rawRows = fallbackRows;
              break;
            }
            // Preserve a non-zero total even if this particular page is empty.
            if (Number(fallbackData.total) > Number(data.total || 0)) data.total = fallbackData.total;
          } catch (error) {
            lastFallbackError = error;
          }
        }
        if (!rawRows.length && lastFallbackError && Number(data.total || 0) === 0) {
          throw lastFallbackError;
        }
      }

      // Keep external-link rows so the frontend can render their official
      // source links. Pagination advances by the raw upstream page size.
      const scanned = rawRows.length;
      data.data = rawRows.filter(row => {
        const attributes = row?.attributes || {};
        return attributes.isUnavailable !== true;
      });
      const total = Number(data.total) || 0;
      data.komaPagination = {
        offset,
        scanned,
        nextOffset: offset + scanned,
        total,
        hasMore: scanned > 0 && offset + scanned < total
      };
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=30, s-maxage=180, stale-while-revalidate=300' });
    }

    if (type === 'chapter') {
      const chapterId = String(q.chapterId || '');
      if (!isSafeUuid(chapterId)) return sendJson(res, 400, { error: 'Invalid MangaDex chapter ID.' });
      // Return the complete page manifest immediately. Do not download/test page 1
      // for every chapter in a title; the image is fetched through /page on demand.
      const manifest = await getAtHome(chapterId, String(q.refresh || '') === '1');
      const chapter = manifest?.chapter || {};
      const saver = Array.isArray(chapter.dataSaver) ? chapter.dataSaver : [];
      const full = Array.isArray(chapter.data) ? chapter.data : [];
      const pageCount = full.length || saver.length;
      if (!pageCount) return sendJson(res, 404, { error: 'This chapter has no hosted page images.' });
      return sendJson(res, 200, { ...manifest, pageCount }, { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' });
    }

    if (type === 'page') return await handleMangaDexPage(q, res);

    if (type === 'comick-search') {
      const data = await comickSearch(q.q);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' });
    }

    if (type === 'comick-chapters') {
      const hid = String(q.hid || ''), slug = String(q.slug || '');
      if (!isSafeHid(hid) || !isComickChapterApproved(hid)) return sendJson(res, 403, { error: 'Comick title is not approved for chapter access.' });
      const data = await comickChapters(hid, slug);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=30, s-maxage=180, stale-while-revalidate=300' });
    }

    if (type === 'comick-chapter') {
      const hid = String(q.hid || ''), titleHid = String(q.titleHid || '');
      if (!isSafeHid(hid) || !isSafeHid(titleHid)) return sendJson(res, 400, { error: 'Invalid Comick chapter request.' });
      const data = await comickChapter(hid, titleHid);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=30, s-maxage=180, stale-while-revalidate=300' });
    }

    if (type === 'comick-page') return await handleComickPage(q, res);

    if (type === 'consumet-search') {
      const data = await consumetSearch(q.q);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=30, s-maxage=180, stale-while-revalidate=300' });
    }

    if (type === 'consumet-info') {
      const id = String(q.id || '');
      if (!consumetApproved(id)) return sendJson(res, 403, { error: 'Consumet title is not approved for chapter access.' });
      const data = await consumetInfo(id);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=30, s-maxage=180, stale-while-revalidate=300' });
    }

    if (type === 'consumet-chapter') {
      const chapterId = String(q.chapterId || ''), mangaId = String(q.mangaId || '');
      if (!isSafeHid(chapterId) || !consumetApproved(mangaId)) return sendJson(res, 403, { error: 'Consumet title or chapter is not approved.' });
      const data = await consumetChapter(chapterId, mangaId);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=30, s-maxage=120, stale-while-revalidate=240' });
    }

    if (type === 'consumet-page') return await handleConsumetPage(q, res);

    if (type === 'source-search') {
      const source = getMangaSource(q.source);
      const data = await sourceSearch(source, q.q);
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' });
    }

    if (type === 'source-chapters') {
      const source = getMangaSource(q.source);
      const data = await sourceChapters(source, String(q.titleId || ''));
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=30, s-maxage=180, stale-while-revalidate=300' });
    }

    if (type === 'source-chapter') {
      const source = getMangaSource(q.source);
      const data = await sourceChapter(source, String(q.titleId || ''), String(q.chapterId || ''));
      return sendJson(res, 200, data, { 'Cache-Control': 'public, max-age=30, s-maxage=180, stale-while-revalidate=300' });
    }

    if (type === 'source-page') return await handleSourcePage(q, res);

    if (type === 'image') {
      const raw = String(q.url || '');
      const allowed = parseAllowedHosts(process.env.COVER_IMAGE_HOSTS, DEFAULT_COVER_HOSTS);
      let coverHost = '';
      try { coverHost = new URL(raw).hostname; } catch {}
      const coverReferer = coverRefererForHost(coverHost);
      const image = await fetchImageBytes(raw, allowed, 4 * 1024 * 1024, coverReferer ? { Referer: coverReferer } : {});
      return sendBytes(res, 200, image.bytes, image.contentType, 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=2592000');
    }

    return sendJson(res, 400, { error: 'Unknown API operation.' });
  } catch (error) {
    const upstreamStatus = Number(error.status);
    if (type === 'chapter' && upstreamStatus === 404) {
      return sendJson(res, 404, {
        error: 'MangaDex has no hosted page images for this chapter. It may be empty, unavailable, or hosted on an external site. Try another chapter.'
      });
    }
    const status = upstreamStatus || (error.name === 'AbortError' || error.name === 'TimeoutError' ? 504 : 502);
    return sendJson(res, status, { error: safeProviderMessage(error.message || 'Provider request failed.') });
  }
}