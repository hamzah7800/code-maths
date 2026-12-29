const { chromium } = require('playwright');

(async () => {
  const BASE = 'http://127.0.0.1:8787/games/koma/';
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const logs = { console: [], pageerror: [] };
  page.on('console', msg => logs.console.push(msg.type() + ': ' + msg.text().slice(0, 240)));
  page.on('pageerror', e => logs.pageerror.push(e.message));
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

  const directResult = await page.evaluate(async () => {
    const source = 'mangakatana';
    const query = 'One Piece';
    const rows = await searchDirectSource(source, query);
    console.log('directRowsCount', rows.length);
    const title = rows.find(r => /^(one.?piece|one piece)/i.test(String(r.title||'')));
    console.log('directMatch', title ? { id: title.providerId, title: title.title } : null);
    let chapters = [];
    if (title) {
      const payload = await proxyJSON({ type: 'source-chapters', source, titleId: String(title.providerId) });
      const raw = Array.isArray(payload?.chapters) ? payload.chapters : [];
      chapters = raw.map(ch => ({ ...ch, source, titleHid: String(title.providerId) }));
    }
    console.log('directChCount', chapters.length);
    console.log('firstChapter', chapters[0] ? {
      id: chapters[0].id, number: chapters[0].number, label: chapters[0].label,
      _komaManifest: chapters[0]._komaManifest ? 'present' : 'absent',
      firstPageVerified: chapters[0]._komaManifest?.firstPageVerified,
      pages: chapters[0]._komaManifest?.pages ? chapters[0]._komaManifest.pages.length : 0,
    } : null);
    return { rows: rows.length, matchId: title ? String(title.providerId) : null, chapters: chapters.length };
  });
  console.log('directResult', directResult);

  const onPageState = await page.evaluate(() => {
    const chs = (typeof state !== 'undefined' ? state : window?.state) && (typeof state?.remoteChapters === 'object' ? state.remoteChapters : null) || [];
    const bySource = {}, byAvail = {};
    for (const ch of chs) {
      const s = ch.source || 'mangadex';
      let a = 'unavailable';
      if (ch._komaManifest) {
        a = ch._komaManifest.firstPageVerified && Array.isArray(ch._komaManifest.pages) && ch._komaManifest.pages.length ? 'hosted' : 'needs-page-check';
      }
      bySource[s] = (bySource[s] || 0) + 1;
      byAvail[a] = (byAvail[a] || 0) + 1;
    }
    return { chapterCount: chs.length, bySource, byAvail };
  });
  console.log('onPageState', onPageState);
  console.log('status', (await page.$eval('#mangaDexStatus', el => el.textContent ? el.textContent.trim() : '')) || '');
  console.log('logs', JSON.stringify(logs, null, 2));
  await browser.close();
  await new Promise(r => setTimeout(r, 1500));
  process.exit(onPageState.chapterCount > 0 ? 0 : 10);
})().catch(e => { console.error('FATAL', e.message, e.stack ? e.stack.slice(0, 400) : ''); process.exit(1); });
