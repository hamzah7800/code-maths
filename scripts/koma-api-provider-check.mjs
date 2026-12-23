// Calls Koma's real local API and prints live provider results.
// Usage: node scripts/koma-api-provider-check.mjs [baseUrl]
const base = (process.argv[2] || 'http://127.0.0.1:8787/api/proxy').replace(/\/$/, '');
async function call(type, extra = {}) {
  const res = await fetch(`${base}?${new URLSearchParams({ type, ...extra })}`);
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text };
}
async function test(name, type, extra, summarize) {
  try {
    const r = await call(type, extra);
    console.log(`${name}: HTTP ${r.status} ${r.data ? summarize(r.data) : r.text.slice(0, 100)}${r.data?.error ? ' error=' + r.data.error : ''}`);
    if (r.status === 404) process.exitCode = 1;
    return r.data;
  } catch (error) {
    console.log(`${name}: REQUEST FAILED ${error.message}`);
    process.exitCode = 1;
    return null;
  }
}
await test('health', 'health', {}, d => `ok=${d.ok} providers=${d.providers?.length || 0}`);
await test('AniList search', 'anilist-search', { q: 'One Piece', mode: 'search', country: 'JP', genre: '', sort: '' }, d => `media=${d.data?.Page?.media?.length ?? 'n/a'}`);
await test('MangaBaka search', 'mangabaka-search', { q: 'One Piece', mode: 'search', country: 'JP' }, d => `results=${d.results?.length ?? 'n/a'}`);
await test('MangaUpdates search', 'mangaupdates-search', { q: 'One Piece' }, d => `results=${d.results?.length ?? 'n/a'}`);
await test('Kitsu search', 'kitsu-search', { q: 'One Piece', mode: 'search' }, d => `data=${d.data?.length ?? 'n/a'}`);
await test('MangaFire search', 'source-search', { source: 'mangafire', q: 'One Piece' }, d => `results=${d.results?.length ?? 'n/a'}`);
await test('1Manga search', 'source-search', { source: 'onemanga', q: 'One Piece' }, d => `results=${d.results?.length ?? 'n/a'}`);
await test('Asura Scans search', 'source-search', { source: 'asura', q: 'Solo Leveling' }, d => `results=${d.results?.length ?? 'n/a'}`);
const md = await test('MangaDex search', 'manga-search', { q: 'One Piece' }, d => `data=${d.data?.length ?? 'n/a'}`);
let mdChecked = false;
for (const item of (md?.data || []).slice(0, 5)) {
  const r = await call('chapters', { mangaId: item.id, limit: 20, offset: 0 });
  if (r.status === 404) process.exitCode = 1;
  const rows = r.data?.data?.length ?? 0;
  if (rows > 0) {
    console.log(`MangaDex chapters: HTTP ${r.status} data=${rows} total=${r.data?.total ?? 'n/a'} (manga ${item.id})`);
    mdChecked = true;
    break;
  }
}
if (!mdChecked) console.log('MangaDex chapters: no rows returned for first 5 search results');
await test('Tenrai search', 'tenrai-search', { q: 'One Piece' }, d => `data=${d.data?.length ?? 'n/a'}`);
await test('Comick search (off by default)', 'comick-search', { q: 'One Piece' }, d => `disabled=${d.disabled === true} results=${d.results?.length ?? 0}`);
await test('Diagnostics', 'diagnostics', {}, d => `providers=${d.providers?.length ?? 0}`);
