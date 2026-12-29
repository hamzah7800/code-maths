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

  const stateBefore = await page.evaluate(() => ({
    remoteChapters: state.remoteChapters ? state.remoteChapters.length : 0,
    remoteManga: state.remoteManga ? { id: state.remoteManga.id, source: state.remoteManga.source } : null,
  }));
  console.log('stateBefore', stateBefore);

  const patched = await page.evaluate(async () => {
    const status = $('mangaDexStatus');
    const list = $('mangaDexChapterList');
    status.textContent = 'Populating One Piece direct chapters for read test…';
    function countByAvail(chs) {
      const out = {};
      for (const ch of chs) {
        let a = 'no-manifest';
        if (ch._komaManifest) a = ch._komaManifest.firstPageVerified && Array.isArray(ch._komaManifest.pages) && ch._komaManifest.pages.length ? 'hosted' : 'needs-page-check';
        out[a] = (out[a] || 0) + 1;
      }
      return out;
    }
    const src = 'mangakatana';
    const rows = await searchDirectSource(src, 'One Piece');
    const match = rows.find(r => /^(one.?piece|one piece)/i.test(String(r.title||'')));
    if (!match) throw new Error('mangaKatana One Piece match not found');
    const titleId = String(match.providerId);
    const payload = await proxyJSON({ type: 'source-chapters', source: src, titleId });
    const chapters = Array.isArray(payload?.chapters) ? payload.chapters : [];
    console.log('fetchedChapterCount', chapters.length);
    if (!chapters.length) throw new Error('mangaKatana One Piece chapters empty');
    const mapped = chapters.map(ch => ({ ...ch, source: src, titleHid: titleId }));
    if (state.remoteManga && state.remoteManga.id !== match.id) {
      state.remoteManga = { id: match.id, title: match.title || 'One Piece', item: match, source: 'mangakatana' };
      state.remoteChapterAlternatives = [];
    } else if (!state.remoteManga) {
      state.remoteManga = { id: match.id, title: match.title || 'One Piece', item: match, source: 'mangakatana' };
    }
    state.remoteChapters = mapped;
    state.remoteChaptersShown = Math.max(160, state.remoteChaptersShown || 160);
    state.remoteChapterSearch = '';
    state.selectedRemoteChapterIds = [];
    const first = mapped[0];
    console.log('firstChapterId', first.id, 'firstLabel', first.label);
    const manifest = await proxyJSON({ type: 'source-chapter', source: src, titleId, chapterId: first.id });
    console.log('firstManifestKeys', Object.keys(manifest));
    console.log('firstManifestFirstPageVerified', manifest?.firstPageVerified);
    console.log('firstManifestPagesCount', manifest?.pages ? manifest.pages.length : 0);
    if (manifest?.firstPageVerified && manifest?.pages?.length) {
      first._komaManifest = manifest;
      first._komaManifestAt = Date.now();
      first._komaPageProbeAt = Date.now();
      console.log('attachedFirstManifest', first.id);
    } else {
      console.log('firstManifestNotUsable', manifest?.firstPageVerified, manifest?.pages ? manifest.pages.length : 0);
    }
    renderVisibleMangaDexChapters();
    status.textContent = state.remoteChapters.length + ' readable chapters loaded from MangaKatana.';
    console.log('byAvail', countByAvail(state.remoteChapters));
    console.log('buttonCount', list ? list.querySelectorAll('button[data-md-read], button[data-md-verify-read]').length : NaN);
    console.log('listInner', list ? list.innerHTML.slice(0, 400) : null);
    return {
      fetchedChapterCount: chapters.length,
      firstChapterId: first.id,
      firstChapterLabel: first.label,
      firstManifestFirstPageVerified: manifest?.firstPageVerified,
      firstManifestPages: manifest?.pages ? manifest.pages.length : 0,
      firstAttached: !!first._komaManifest,
      byAvail: countByAvail(state.remoteChapters),
      buttonCount: list ? list.querySelectorAll('button[data-md-read], button[data-md-verify-read]').length : 0,
      listInner: list ? list.innerHTML.slice(0, 400) : null,
    };
  });
  console.log('patched', JSON.stringify(patched));
  await browser.close();
  process.exit(patched.fetchedChapterCount > 0 && patched.firstAttached && patched.buttonCount > 0 ? 0 : 10);
})().catch(e => { console.error('FATAL', e.message, e.stack ? e.stack.slice(0, 400) : ''); process.exit(1); });
