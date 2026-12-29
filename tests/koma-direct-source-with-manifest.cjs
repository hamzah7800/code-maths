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
    function countByAvail(chs) {
      const out = {};
      for (const ch of chs) {
        let a = 'no-manifest';
        if (ch._komaManifest) a = ch._komaManifest.firstPageVerified && Array.isArray(ch._komaManifest.pages) && ch._komaManifest.pages.length ? 'hosted' : 'needs-page-check';
        out[a] = (out[a] || 0) + 1;
      }
      return out;
    }
    const status = $('mangaDexStatus');
    const list = $('mangaDexChapterList');
    let chapters = state.remoteChapters || [];
    console.log('beforeAppend', { chapterCount: chapters.length, byAvail: countByAvail(chapters) });
    console.log('beforeButtons', list ? list.querySelectorAll('button[data-md-read], button[data-md-verify-read]').length : NaN);
    const ok = await findApprovedFallbackSources(state.remoteManga?.item || state.remoteManga || item, status, list, true);
    chapters = state.remoteChapters || [];
    console.log('afterAppend', { ok, chapterCount: chapters.length, byAvail: countByAvail(chapters) });
    console.log('afterButtons', list ? list.querySelectorAll('button[data-md-read], button[data-md-verify-read]').length : NaN);
    console.log('status', status ? status.textContent.trim() : '');
    return { ok, chapterCount: chapters.length, byAvail: countByAvail(chapters) };
  });
  console.log('loaded', loaded);

  const patched = await page.evaluate(async () => {
    function countByAvail(chs) {
      const out = {};
      for (const ch of chs) {
        let a = 'no-manifest';
        if (ch._komaManifest) a = ch._komaManifest.firstPageVerified && Array.isArray(ch._komaManifest.pages) && ch._komaManifest.pages.length ? 'hosted' : 'needs-page-check';
        out[a] = (out[a] || 0) + 1;
      }
      return out;
    }
    const status = $('mangaDexStatus');
    const list = $('mangaDexChapterList');
    const chapters = state.remoteChapters || [];
    console.log('beforePatch', { chapterCount: chapters.length, byAvail: countByAvail(chapters) });
    let patchedCount = 0;
    const batch = [];
    for (const ch of chapters) {
      if (ch._komaManifest) { patchedCount++; continue; }
      const src = ch.source;
      const titleId = ch.titleHid;
      const chapterId = ch.id;
      try {
        const manifest = await proxyJSON({ type: 'source-chapter', source: src, titleId, chapterId });
        if (manifest?.firstPageVerified && manifest?.pages?.length) {
          ch._komaManifest = manifest;
          ch._komaManifestAt = Date.now();
          batch.push(chapterKey(ch));
          patchedCount++;
        }
      } catch (e) { console.log('manifestFetchFailed', src, titleId, chapterId, e.message); }
    }
    state.remoteChapters = chapters;
    renderVisibleMangaDexChapters();
    console.log('afterPatch', { chapterCount: chapters.length, patchedCount, byAvail: countByAvail(chapters) });
    console.log('afterButtons', list ? list.querySelectorAll('button[data-md-read], button[data-md-verify-read]').length : NaN);
    if (batch.length) console.log('patchedFirst3', batch.slice(0, 3).join(', '));
    return { chapterCount: chapters.length, patchedCount, byAvail: countByAvail(chapters) };
  });
  console.log('patched', patched);

  await browser.close();
  process.exit(patched.chapterCount > 0 && patched.byAvail['hosted'] > 0 ? 0 : 10);
})().catch(e => { console.error('FATAL', e.message, e.stack ? e.stack.slice(0, 400) : ''); process.exit(1); });
