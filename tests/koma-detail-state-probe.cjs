const { chromium } = require('playwright');

(async () => {
  const BASE = 'http://127.0.0.1:8787/games/koma/';
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const logs = { console: [], pageerror: [] };
  page.on('console', msg => logs.console.push(msg.type() + ': ' + msg.text().slice(0, 220)));
  page.on('pageerror', e => logs.pageerror.push(e.message));
  await page.goto(BASE, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('#searchInput') !== null, { timeout: 30000 });
  await page.evaluate(() => { const now = Date.now(); const utc = new Date(now - (now % 1000)); const exp = new Date(utc.getTime() + 31536000000).toUTCString(); document.cookie = `koma_api_base=${
    encodeURIComponent('/api/proxy')
  }; path=/; expires=${exp}`; });
  await page.reload({ waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('#searchInput') !== null, { timeout: 30000 });
  await page.fill('#searchInput', 'One Piece');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(20000);
  const firstCards = await page.$$eval('.manga-card', els => els.length);
  console.log('cards', firstCards);
  const firstCardTitle = firstCards ? await page.$eval('.manga-card', el => (el.querySelector('.card-title')?.textContent || '').trim()) : null;
  console.log('firstCardTitle', firstCardTitle);
  await page.click('.manga-card');
  await page.waitForFunction(() => document.querySelector('#detailOverlay') || document.querySelector('#readerPages'), { timeout: 45000 });
  const detailVisible = !!(await page.$('#detailOverlay'));
  console.log('detailVisible', detailVisible);
  console.log('readerPagesVisible', !!(await page.$('#readerPages')));
  console.log('readerPagesHidden', detailVisible ? null : await page.$eval('#readerPages', el => el.classList.contains('hidden')));
  console.log('chapterEntries', await page.$$eval('.chapter-entry, .chapter-list .chapter-entry, #mangaDexChapterList .chapter-entry', els => els.length));
  try { console.log('readerState', await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('koma.v2.readerState') || 'null'); } catch { return null; } })); } catch {}
  try { console.log('chapterState', await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('koma.v2.chapterState') || 'null'); } catch { return null; } })); } catch {}
  try { console.log('readerStateDialog', await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('koma.v2.readerStateDialog') || 'null'); } catch { return null; } })); } catch {}
  console.log('currentReaderDump', await page.evaluate(() => { try { return JSON.parse(JSON.stringify(window.state?.currentReader || window.currentReader || null)); } catch { return null; } }));
  console.log('pageCountUI', (await page.$eval('#readerCount', el => el.textContent ? el.textContent.trim() : '')) || 'none');
  console.log('readerBodyHTML', (await page.$eval('#readerPages', el => el.innerHTML.slice(0, 600)) || '') || 'none');
  console.log('logs', JSON.stringify(logs, null, 2));
  await browser.close();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
