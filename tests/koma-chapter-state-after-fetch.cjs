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
  await page.waitForFunction(() => { const btn = document.getElementById('fetchMangaDexBtn'); return btn && !btn.disabled && (btn.textContent.trim().includes('Find') || btn.textContent.trim().includes('refresh')); }, { timeout: 20000 });
  await page.click('#fetchMangaDexBtn');
  await page.waitForFunction(() => { const status = document.getElementById('mangaDexStatus'); return status && /readable chapters loaded|Read chapters loaded|chapters loaded/.test(status.textContent); }, { timeout: 60000 });
  const stateDump = await page.evaluate(() => {
    const srcs = {};
    const avail = {};
    const chapters = state?.remoteChapters || [];
    for (const ch of chapters) {
      const source = ch.source || 'mangadex';
      srcs[source] = (srcs[source] || 0) + 1;
      const key = (ch._komaManifest?.firstPageVerified ? 'hosted' : ch._komaManifest ? 'needs-page-check' : 'unavailable');
      avail[key] = (avail[key] || 0) + 1;
    }
    return { chapterCount: chapters.length, sources: srcs, availability: avail };
  });
  console.log('stateAfterFetch', stateDump);
  console.log('status', (await page.$eval('#mangaDexStatus', el => el.textContent ? el.textContent.trim() : '')) || '');
  console.log('chapterButtons', await page.$$eval('#mangaDexChapterList button[data-md-read], #mangaDexChapterList button[data-md-verify-read]', els => els.length));
  console.log('cookies', JSON.stringify(await browser.newContext().cookies()));
  console.log('logs', JSON.stringify(logs, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e.message, e.stack ? e.stack.slice(0, 400) : ''); process.exit(1); });
