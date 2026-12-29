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
  // Long wait for the search handler and catalogue fetch to settle.
  await page.waitForTimeout(22000);
  const cardsAtSearch = await page.$$eval('.manga-card', els => els.length);
  console.log('cardsAtSearch', cardsAtSearch);
  if (!cardsAtSearch) {
    console.log('searchPanelHTML', (await page.$eval('main.main', el => el.innerHTML.slice(0, 2000))) || '');
    console.log('logs', JSON.stringify(logs, null, 2));
    await browser.close();
    process.exit(1);
  }
  const firstCardTitle = await page.$eval('.manga-card', el => (el.querySelector('.card-title')?.textContent || '').trim());
  console.log('firstCardTitle', firstCardTitle);
  await page.click('.manga-card');
  // Wait up to 120s for either the detail overlay or the reader to appear.
  await page.waitForFunction(() => document.querySelector('#detailOverlay') || document.querySelector('#readerPages'), { timeout: 120000 });
  const detailVisible = !!(await page.$('#detailOverlay'));
  console.log('detailVisible', detailVisible);
  console.log('readerVisible', !!(await page.$('#readerPages')));
  console.log('mangaDexListVisible', !!(await page.$('#mangaDexChapterList')));
  console.log('mangaDexStatus', (await page.$eval('#mangaDexStatus', el => el.textContent ? el.textContent.trim() : '')) || '');
  console.log('detailTile', detailVisible ? ((await page.$eval('#detailTile, .detail-title', el => el.textContent ? el.textContent.trim() : '')) || '') : '');
  console.log('clickableChapterButtons', detailVisible ? await page.$$eval('#mangaDexChapterList button[data-md-read], #mangaDexChapterList button[data-md-verify-read], #mangaDexChapterList .chapter-entry', els => els.length) : 0);
  // If the chapter list is empty, wait a little more in case it is still being populated.
  if (!detailVisible || !await page.$('#mangaDexChapterList') || (await page.$eval('#mangaDexChapterList', el => (el.innerHTML || '').trim() === ''))) {
    await page.waitForTimeout(25000);
    console.log('mangaDexStatus-after-wait', (await page.$eval('#mangaDexStatus', el => el.textContent ? el.textContent.trim() : '')) || '');
    console.log('clickableChapterButtons-after-wait', detailVisible ? await page.$$eval('#mangaDexChapterList button[data-md-read], #mangaDexChapterList button[data-md-verify-read], #mangaDexChapterList .chapter-entry', els => els.length) : 0);
    console.log('mangaDexListInner-after-wait', (await page.$eval('#mangaDexChapterList', el => el.innerHTML.slice(0, 2500)) || '') || '');
  }
  console.log('logs', JSON.stringify(logs, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e.message, e.stack ? e.stack.slice(0, 400) : ''); process.exit(1); });
