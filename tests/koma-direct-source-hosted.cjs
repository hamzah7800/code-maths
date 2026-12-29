const { chromium } = require('playwright');

(async () => {
  const BASE = 'http://127.0.0.1:8787/games/koma/';
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.goto(BASE, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('#searchInput') !== null, { timeout: 30000 });
  await page.evaluate(() => { const now = Date.now(); const utc = new Date(now - (now % 1000)); const exp = new Date(utc.getTime() + 31536000000).toUTCString(); document.cookie = `koma_api_base=${encodeURIComponent('/api/proxy')}; path=/; expires=${exp}`; });
  await page.reload({ waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('#searchInput') !== null, { timeout: 30000 });

  const result = await page.evaluate(async () => {
    const source = 'mangakatana';
    const query = 'One Piece';
    const rows = await searchDirectSource(source, query);
    const match = rows.find(r => /^(one.?piece|one piece)/i.test(String(r.title||'')));
    const titleId = match ? String(match.providerId) : null;
    console.log('titleId', titleId);
    let chapters = [];
    if (titleId) {
      const payload = await proxyJSON({ type: 'source-chapters', source, titleId });
      chapters = (Array.isArray(payload?.chapters) ? payload.chapters : []).map(ch => ({ ...ch, source, titleHid: titleId }));
    }
    console.log('chCount', chapters.length);
    if (!chapters.length) throw new Error('no chapters');
    const first = chapters[0];
    console.log('firstChapterBeforeManifest', JSON.stringify({ id: first.id, number: first.number, label: first.label, source, titleHid: first.titleHid }));
    const manifest = await proxyJSON({ type: 'source-chapter', source, titleId, chapterId: first.id });
    console.log('manifestKeys', Object.keys(manifest));
    console.log('manifestFirstPage', manifest?.firstPageVerified);
    console.log('manifestPagesCount', manifest?.pages ? manifest.pages.length : 0);
    console.log('manifestFirstPageFailedReason', manifest?.firstPageVerified ? 'verified' : (manifest && manifest?.pages && Array.isArray(manifest?.pages) ? 'manifestPresentButNotVerified' : 'manifestMissingPagesOrFirstPageVerified'))
    first._komaManifest = manifest;
    first._komaManifestAt = Date.now();
    first._komaPageProbeAt = Date.now();
    const avail = mdChapterAvailability(first);
    console.log('mdChapterAvailability first', first.id, avail, 'manifestFirstPageVerified', manifest?.firstPageVerified, 'manifestPagesLength', manifest?.pages ? manifest.pages.length : 0);
    return { titleId, chCount: chapters.length, firstId: first.id, firstLabel: first.label, source: first.source, titleHid: first.titleHid, manifestFirstPage: manifest?.firstPageVerified, manifestPages: manifest?.pages ? manifest.pages.length : 0, avail }
  });
  console.log('result', JSON.stringify(result));
  await browser.close();
  process.exit(result.availability === 'hosted' ? 0 : 10);
})().catch(e => { console.error('FATAL', e.message, e.stack ? e.stack.slice(0, 400) : ''); process.exit(1); });
