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
  await page.fill('#searchInput', 'One Piece');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(20000);
  const cards = await page.$$eval('.manga-card', els => els.length);
  console.log('cards', cards);
  if (!cards) throw new Error('No manga cards after One Piece search');
  await page.click('.manga-card');
  await page.waitForFunction(() => document.querySelector('#detailOverlay') || document.querySelector('#readerPages'), { timeout: 60000 });
  console.log('detailVisible', true);

  const loaded = await page.evaluate(async () => {
    const status = $('mangaDexStatus');
    const list = $('mangaDexChapterList');
    const before = { chapterCount: (state.remoteChapters||[]).length, status: status ? status.textContent.trim() : '' };
    console.log('beforeCall', before);
    try {
      const ok = await findApprovedFallbackSources(state.remoteManga?.item || state.remoteManga || item, status, list, state.remoteChapters.length > 0);
      console.log('afterCall', { ok, chapterCount: (state.remoteChapters||[]).length, status: status ? status.textContent.trim() : '' });
      const chs = state.remoteChapters || [];
      const byAvail = {};
      for (const ch of chs) {
        let a = 'unavailable';
        if (ch._komaManifest) {
          a = ch._komaManifest.firstPageVerified && Array.isArray(ch._komaManifest.pages) && ch._komaManifest.pages.length ? 'hosted' : 'needs-page-check';
        } else {
          a = 'no-manifest';
        }
        byAvail[a] = (byAvail[a] || 0) + 1;
      }
      console.log('byAvail', byAvail);
      console.log('first2', chs.slice(0,2).map(ch => ({
        id: ch.id, number: ch.number, label: ch.label,
        source: ch.source, manifest: ch._komaManifest ? 'present' : 'absent',
        firstPage: ch._komaManifest?.firstPageVerified,
        pages: ch._komaManifest?.pages ? ch._komaManifest.pages.length : 0,
      })));
      return { ok, chapterCount: chs.length, status: status ? status.textContent.trim() : '', byAvail };
    } catch(e) {
      console.log('callError', e.message);
      return { ok:false, error:e.message, chapterCount:(state.remoteChapters||[]).length, status:status?status.textContent.trim():'' };
    }
  });
  console.log('loaded', loaded);
  await browser.close();
  process.exit(loaded.chapterCount > 0 ? 0 : 10);
})().catch(e => { console.error('FATAL', e.message, e.stack ? e.stack.slice(0, 400) : ''); process.exit(1); });
