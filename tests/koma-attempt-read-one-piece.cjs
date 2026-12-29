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
  for (const waitSec of [2, 4, 7, 11, 16, 22, 30, 40, 55]) {
    await page.waitForTimeout(waitSec * 1000);
    const status = (await page.$eval('#mangaDexStatus', el => el.textContent ? el.textContent.trim() : '')) || '';
    const buttons = await page.$$eval('#mangaDexChapterList button[data-md-read], #mangaDexChapterList button[data-md-verify-read]', els => els.length);
    const listInner = (await page.$eval('#mangaDexChapterList', el => el ? el.innerHTML.slice(0, 400) : '')) || '';
    console.log('pollFetch', waitSec + 's', { status, chapterButtons: buttons, listInner: listInner.slice(0, 200) });
    if (buttons > 0 || /readable chapters loaded|chapters loaded/.test(status)) {
      console.log('fetchDone');
      console.log('mangaDexStatus', status);
      console.log('chapterButtons', buttons);
      console.log('listInner', listInner);
      break;
    }
  }
  console.log('mangaDexStatus', (await page.$eval('#mangaDexStatus', el => el.textContent ? el.textContent.trim() : '')) || '');
  const chapterButtons = await page.$$eval('#mangaDexChapterList button[data-md-read], #mangaDexChapterList button[data-md-verify-read]', els => els.length);
  console.log('chapterButtons', chapterButtons);
  console.log('listInner', (await page.$eval('#mangaDexChapterList', el => el ? el.innerHTML.slice(0, 1200) : '')) || '');
  const readerVisible = !!(await page.$('#readerPages'));
  const readerHidden = readerVisible ? await page.$eval('#readerPages', el => el.classList.contains('hidden')) : null;
  const pageImages = readerVisible ? await page.$eval('#readerPages', el => el.querySelectorAll('img[data-page]').length) : 0;
  console.log('readerVisible', readerVisible);
  console.log('readerHidden', readerHidden);
  console.log('pageImages', pageImages);
  console.log('readerHTML', (await page.$eval('#readerPages', el => el ? el.innerHTML.slice(0, 400) : '')) || 'none');
  const resumeRecord = await page.evaluate(() => { try { const raw = localStorage.getItem('koma.v2.readerResume'); return raw ? JSON.parse(raw) : null; } catch (e) { return { error: e.message }; } });
  console.log('readerResumeRecord', JSON.stringify(resumeRecord));
  const historyRecord = await page.evaluate(() => { try { const raw = localStorage.getItem('koma.v2.history'); return raw ? JSON.parse(raw).slice(-5) : null; } catch (e) { return { error: e.message }; } });
  console.log('historyTail', JSON.stringify(historyRecord));
  console.log('logs', JSON.stringify(logs, null, 2));
  await browser.close();
  process.exit(chapterButtons > 0 || pageImages > 0 ? 0 : 10);
})().catch(e => { console.error('FATAL', e.message, e.stack ? e.stack.slice(0, 400) : ''); process.exit(1); });
