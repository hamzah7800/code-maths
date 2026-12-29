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
  const cards = await page.$$eval('#searchResults .manga-card, .grid .manga-card, main.main .manga-card', els => els.length);
  console.log('cardsFound', cards);
  const cardTitles = await page.$$eval('#searchResults .manga-card .card-title, .grid .manga-card .card-title, main.main .manga-card .card-title', els => els.map(el => el.textContent ? el.textContent.trim() : '').filter(Boolean).slice(0, 12));
  console.log('cardTitles', JSON.stringify(cardTitles));
  const resultsPanelHTML = (await page.$eval('#searchResults', el => el ? el.innerHTML.slice(0, 1500) : '')) || '';
  console.log('searchResultsHTML', resultsPanelHTML ? resultsPanelHTML.slice(0, 1500) : 'none');
  const discoverPanelHTML = (await page.$eval('main.main > div, main.main .page-discover', el => el ? el.innerHTML.slice(0, 1500) : '')) || '';
  console.log('discoverPanelHTML', discoverPanelHTML ? discoverPanelHTML.slice(0, 1500) : 'none');
  console.log('mangaDexStatusOnHome', (await page.$eval('#mangaDexStatus', el => el.textContent ? el.textContent.trim() : '')) || 'none');
  console.log('logs', JSON.stringify(logs, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e.message, e.stack ? e.stack.slice(0, 400) : ''); process.exit(1); });
