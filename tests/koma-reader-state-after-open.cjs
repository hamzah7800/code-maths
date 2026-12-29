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
  console.log('detailVisible', !!(await page.$('#detailOverlay')));
  console.log('readerVisible', !!(await page.$('#readerPages')));
  for (const i of [1, 2, 3, 5, 8, 13]) {
    await page.waitForTimeout(i * 1500);
    const readerVisible = !!(await page.$('#readerPages'));
    const readerHidden = readerVisible ? await page.$eval('#readerPages', el => el.classList.contains('hidden')) : null;
    const pages = readerVisible ? await page.$eval('#readerPages', el => el.querySelectorAll('img[data-page]').length) : null;
    const readerHTML = readerVisible ? (await page.$eval('#readerPages', el => el.innerHTML.slice(0, 600)) || '') : null;
    console.log('poll', i + 's', { readerVisible, readerHidden, pages, readerHTML: readerHTML && readerHTML.slice(0, 200) });
    if (pages && pages > 0) {
      console.log('readerPagesHTML-final', readerHTML);
      console.log('readerResumeStore', (() => { try { const raw = localStorage.getItem('koma.v2.readerResume'); return raw ? JSON.parse(raw) : null; } catch (e) { return { error: e.message }; } })());
      console.log('historyStore', (() => { try { const raw = localStorage.getItem('koma.v2.history'); return raw ? JSON.parse(raw) : null; } catch (e) { return { error: e.message }; } })());
      await browser.close();
      process.exit(0);
    }
  }
  console.log('final', { readerVisible: !!(await page.$('#readerPages')), readerHidden: await page.$eval('#readerPages', el => el.classList.contains('hidden')), readerHTML: (await page.$eval('#readerPages', el => el ? el.innerHTML.slice(0, 800) : '')) || 'none' });
  console.log('logs', JSON.stringify(logs, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e.message, e.stack ? e.stack.slice(0, 400) : ''); process.exit(1); });
