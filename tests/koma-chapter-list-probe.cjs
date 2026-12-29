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
  await page.waitForFunction(() => document.querySelector('#detailOverlay'), { timeout: 45000 });
  console.log('detailVisible', true);
  console.log('fetchBtnPresent', !!(await page.$('#fetchMangaDexBtn')));
  console.log('fetchBtnDisabled', await page.$eval('#fetchMangaDexBtn', el => el.disabled));
  console.log('fetchBtnText', (await page.$eval('#fetchMangaDexBtn', el => el.textContent ? el.textContent.trim() : '')) || '');
  console.log('mangaDexStatusBefore', (await page.$eval('#mangaDexStatus', el => el.textContent ? el.textContent.trim() : '')) || '');
  console.log('mangaDexListInnerBefore', (await page.$eval('#mangaDexChapterList', el => el ? el.innerHTML.slice(0, 400) : '')) || '');
  await page.click('#fetchMangaDexBtn');
  for (const waitSec of [3, 6, 10, 15, 22, 30]) {
    await page.waitForTimeout(waitSec * 1000);
    const disabled = await page.$eval('#fetchMangaDexBtn', el => el.disabled);
    const text = (await page.$eval('#fetchMangaDexBtn', el => el.textContent ? el.textContent.trim() : '')) || '';
    const status = (await page.$eval('#mangaDexStatus', el => el.textContent ? el.textContent.trim() : '')) || '';
    const listInner = (await page.$eval('#mangaDexChapterList', el => el ? el.innerHTML.slice(0, 1200) : '')) || '';
    const chapterButtons = await page.$$eval('#mangaDexChapterList button[data-md-read], #mangaDexChapterList button[data-md-verify-read]', els => els.length);
    console.log('after', waitSec + 's', { disabled, text, status, chapterButtons, listInner: listInner.slice(0, 600) });
    if (chapterButtons > 0 || /chapters? found/i.test(status) || /readable chapters/i.test(status)) {
      console.log('mangaDexChapterListFinal', listInner);
      console.log('logs', JSON.stringify(logs, null, 2));
      await browser.close();
      process.exit(0);
    }
  }
  console.log('final', { disabled: await page.$eval('#fetchMangaDexBtn', el => el.disabled), text: (await page.$eval('#fetchMangaDexBtn', el => el.textContent ? el.textContent.trim() : '')) || '', status: (await page.$eval('#mangaDexStatus', el => el.textContent ? el.textContent.trim() : '')) || '', chapterButtons: await page.$$eval('#mangaDexChapterList button[data-md-read], #mangaDexChapterList button[data-md-verify-read]', els => els.length), listInner: (await page.$eval('#mangaDexChapterList', el => el ? el.innerHTML.slice(0, 1200) : '')) || '' });
  console.log('logs', JSON.stringify(logs, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e.message, e.stack ? e.stack.slice(0, 400) : ''); process.exit(1); });
