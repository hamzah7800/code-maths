// Vercel serverless API for Koma.
// Only named, read-only providers/routes are exposed; arbitrary URL proxying is blocked.
const MANGADEX = 'https://api.mangadex.org';
const GUTENDEX = 'https://gutendex.com';
const COMICK = 'https://api.comick.dev';
const atHomeCache = new Map();
const requestLog = new Map();

function sendJson(res, status, data, extra = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (!res.getHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
  for (const [key, value] of Object.entries(extra)) res.setHeader(key, value);
  res.end(JSON.stringify(data));
}
function rateLimited(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const now = Date.now();
  const entry = requestLog.get(ip) || { start: now, count: 0 };
  if (now - entry.start > 60_000) { entry.start = now; entry.count = 0; }
  entry.count += 1;
  requestLog.set(ip, entry);
  return entry.count > 300;
}
function validId(value) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value || '')); }
function safeFilename(value) { return /^[a-zA-Z0-9._-]{1,180}$/.test(String(value || '')) && !String(value).includes('..'); }
async function fetchJson(url, headers = {}) {
  const response = await fetch(url, { headers: { 'User-Agent': 'KomaReader/1.0 (personal non-commercial reader)', Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(15_000) });
  const body = await response.text();
  if (!response.ok) throw Object.assign(new Error(`Upstream returned ${response.status}`), { status: response.status });
  try { return JSON.parse(body); } catch { throw new Error('Upstream returned invalid JSON'); }
}
async function reportAtHome(url, success, bytes, duration, cached) {
  try { await fetch('https://api.mangadex.network/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, success, bytes, duration, cached }), signal: AbortSignal.timeout(3000) }); } catch { /* reporting must never interrupt reading */ }
}
async function getAtHome(chapterId) {
  const cached = atHomeCache.get(chapterId);
  if (cached && cached.expires > Date.now()) return cached.value;
  const data = await fetchJson(`${MANGADEX}/at-home/server/${chapterId}`);
  atHomeCache.set(chapterId, { value: data, expires: Date.now() + 12 * 60_000 });
  if (atHomeCache.size > 500) atHomeCache.delete(atHomeCache.keys().next().value);
  return data;
}
function mdQueryPath(type, q, limit = 10) {
  const p = new URLSearchParams();
  if (type === 'manga-search') {
    p.set('title', q);
    p.set('limit', String(Math.min(25, Math.max(1, Number(limit) || 10))));
    p.append('contentRating[]', 'safe');
    p.append('contentRating[]', 'suggestive');
    p.append('includes[]', 'cover_art');
    p.set('order[relevance]', 'desc');
    return `${MANGADEX}/manga?${p}`;
  }
  return null;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
  res.setHeader('Vary', 'Origin');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
  if (rateLimited(req)) return sendJson(res, 429, { error: 'Please slow down and try again shortly.' });

  const q = req.query || {};
  const type = String(q.type || '');
  try {
    if (type === 'health') {
      return sendJson(res, 200, { ok: true, service: 'Koma API', providers: ['MangaDex', 'Comick catalogue', 'Project Gutenberg'] });
    }

    if (type === 'manga-search') {
      const title = String(q.q || '').trim().slice(0, 140);
      if (!title) return sendJson(res, 400, { error: 'Search text is required.' });
      const data = await fetchJson(mdQueryPath(type, title, q.limit));
      res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
      return sendJson(res, 200, data);
    }

    if (type === 'comick-search') {
      const title = String(q.q || '').trim().slice(0, 100);
      if (title.length < 2) return sendJson(res, 400, { error: 'Enter at least two characters to search Comick.' });
      const limit = Math.min(20, Math.max(1, Number(q.limit) || 20));
      const params = new URLSearchParams({ q: title, limit: String(limit) });
      const data = await fetchJson(`${COMICK}/v1.0/search/?${params}`);
      res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
      return sendJson(res, 200, data);
    }

    if (type === 'chapters') {
      const mangaId = String(q.mangaId || '');
      if (!validId(mangaId)) return sendJson(res, 400, { error: 'Invalid MangaDex manga ID.' });
      const limit = Math.min(100, Math.max(1, Number(q.limit) || 100));
      const offset = Math.min(9_900, Math.max(0, Number(q.offset) || 0));
      const p = new URLSearchParams();
      p.set('limit', String(limit)); p.set('offset', String(offset));
      p.append('translatedLanguage[]', 'en');
      p.append('includes[]', 'scanlation_group');
      p.set('order[volume]', 'asc'); p.set('order[chapter]', 'asc');
      const data = await fetchJson(`${MANGADEX}/manga/${mangaId}/feed?${p}`);
      res.setHeader('Cache-Control', 'public, s-maxage=180, stale-while-revalidate=300');
      return sendJson(res, 200, data);
    }

    if (type === 'chapter') {
      const chapterId = String(q.chapterId || '');
      if (!validId(chapterId)) return sendJson(res, 400, { error: 'Invalid MangaDex chapter ID.' });
      const data = await getAtHome(chapterId);
      res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=1800');
      return sendJson(res, 200, data);
    }

    if (type === 'page') {
      const chapterId = String(q.chapterId || '');
      const filename = String(q.filename || '');
      const pageIndex = Number(q.page);
      const quality = q.quality === 'data-saver' ? 'data-saver' : 'data';
      if (!validId(chapterId) || !Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex > 500 || !safeFilename(filename)) {
        return sendJson(res, 400, { error: 'Invalid chapter page request.' });
      }
      const data = await getAtHome(chapterId);
      const chapter = data.chapter || {};
      const list = quality === 'data-saver' ? (chapter.dataSaver || []) : (chapter.data || []);
      // The filename must be one returned by MangaDex for this exact chapter.
      if (list[pageIndex] !== filename) return sendJson(res, 404, { error: 'Page not found for this chapter.' });
      const base = new URL(data.baseUrl);
      if (base.protocol !== 'https:' || !(base.hostname === 'uploads.mangadex.org' || base.hostname.endsWith('.mangadex.network'))) return sendJson(res, 502, { error: 'Unexpected MangaDex image host.' });
      const hash = String(chapter.hash || '');
      if (!/^[a-f0-9]{16,128}$/i.test(hash)) return sendJson(res, 502, { error: 'Invalid chapter image hash.' });
      // Keep the path prefix from the temporary @Home base URL (some hosts use a token path).
      const imageUrl = `${String(data.baseUrl).replace(/\/+$/, '')}/${quality}/${hash}/${encodeURIComponent(filename)}`;
      const started = Date.now();
      try {
        const upstream = await fetch(imageUrl, { headers: { 'User-Agent': 'KomaReader/1.0', Referer: 'https://mangadex.org/', Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' }, signal: AbortSignal.timeout(20_000) });
        if (!upstream.ok || !upstream.body) {
          const failedBytes = upstream.body ? Buffer.from(await upstream.arrayBuffer()).length : 0;
          await reportAtHome(imageUrl, false, failedBytes, Date.now() - started, false);
          return sendJson(res, upstream.status || 502, { error: 'MangaDex image could not be fetched.' });
        }
        const buffer = Buffer.from(await upstream.arrayBuffer());
        await reportAtHome(imageUrl, true, buffer.length, Date.now() - started, String(upstream.headers.get('x-cache') || '').toUpperCase().startsWith('HIT'));
        // Vercel limits function responses to 4.5 MB; compressed pages keep each response below that ceiling.
        if (buffer.length > 4 * 1024 * 1024) return sendJson(res, 413, { error: 'This image exceeds the Vercel function limit. Use a lower-resolution chapter or import a local CBZ.' });
        res.statusCode = 200;
        res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream');
        res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.end(buffer);
      } catch (imageError) {
        await reportAtHome(imageUrl, false, 0, Date.now() - started, false);
        throw imageError;
      }
    }

    if (type === 'books') {
      const search = String(q.q || '').trim().slice(0, 140);
      if (!search) return sendJson(res, 400, { error: 'Book search text is required.' });
      const p = new URLSearchParams({ search, copyright: 'false', mime_type: 'application/epub+zip', page: '1' });
      const data = await fetchJson(`${GUTENDEX}/books/?${p}`);
      res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=7200');
      return sendJson(res, 200, data);
    }


    return sendJson(res, 400, { error: 'Unknown API operation.' });
  } catch (error) {
    const status = Number(error.status) || (error.name === 'TimeoutError' ? 504 : 502);
    return sendJson(res, status, { error: error.message || 'Provider request failed.' });
  }
}
