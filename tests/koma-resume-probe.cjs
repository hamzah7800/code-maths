const { chromium } = require('playwright');

const BASE = 'http://127.0.0.1:8787/games/koma/';

async function textSel(page, selector) {
  try {
    const el = await page.$(selector);
    if (!el) return null;
    const t = await el.getProperty('textContent');
    return t ? t.jsonValue().trim() : '';
  } catch {
    return null;
  }
}

async function run() {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();

  const errors = [];
  const infos = [];
  page.on('console', msg => {
    const text = msg.text();
    if (msg.type() === 'error') errors.push(text);
    else if (msg.type() === 'warning') errors.push('[warn] ' + text);
    else infos.push(text.slice(0, 200));
  });
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));

  await page.goto(BASE, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => document.documentElement && document.documentElement.innerHTML.length > 0, { timeout: 30000 });
  console.log('LOADED', await page.title(), page.url());
  console.log('BODY SAMPLE', (await page.$eval('body', el => el.innerHTML.slice(0, 600))) || '');
  console.log('SEARCH INPUT PRESENT', !!(await page.$('#searchInput')));
  console.log('HERO BUTTONS PRESENT', !(!(await page.$('#exploreBtn')) && !(await page.$('#heroResumeBtn'))));

  await page.evaluate(() => { const now = Date.now(); const utc = new Date(now - (now % 1000)); const exp = new Date(utc.getTime() + 31536000000).toUTCString(); document.cookie = `koma_api_base=${encodeURIComponent('/api/proxy')}; path=/; expires=${exp}`; });
  await page.reload({ waitUntil: 'load', timeout: 60000 });
  const hasSearch = await page.$('#searchInput');
  console.log('RELOADED-WITH-COOKIE', await page.title(), page.url(), 'SEARCH-INPUT', !!hasSearch, 'BODY SAMPLE', (await page.$eval('body', el => el.innerHTML.slice(0, 600))) || '');

  await page.fill('#searchInput', 'One Piece');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(6000);

  const cards = await page.$$eval('.manga-card', els => els.length);
  console.log('ONE-PIECE CARDS', cards);
  console.log('SEARCH INPUT AFTER SEARCH', await textSel(page, 'input[type="text"]'));
  console.log('SEARCH RESULTS STATUS', await textSel(page, '#resultCount'), await textSel(page, '#catalogueTitle'));
  console.log('BODY SAMPLE AFTER SEARCH', (await page.$eval('body', el => el.innerHTML.slice(0, 900))) || '');

  if (!cards) throw new Error('No manga cards after One Piece search');

  await page.click('.manga-card');
  await page.waitForFunction(() => document.querySelector('#detailOverlay') !== null || document.querySelector('#readerPages') !== null, { timeout: 45000 });
  console.log('DETAIL VISIBLE', !!(await page.$('#detailOverlay')));
  console.log('READER VISIBLE', !!(await page.$('#readerPages') && !(await page.$eval('#readerPages', el => el.classList.contains('hidden') ? true : false))));
  console.log('BODY SAMPLE AFTER DETAIL', (await page.$eval('body', el => el.innerHTML.slice(0, 1200))) || '');

  const detailOverlayExists = await page.$('#detailOverlay');
  if (detailOverlayExists) {
    console.log('DETAIL OVERLAY HTML SAMPLE', (await detailOverlayExists.getProperty('innerHTML')).jsonValue ? ((await detailOverlayExists.getProperty('innerHTML')).jsonValue()).slice(0, 1500) : '');
  }

  const readerPages = await page.$('#readerPages');
  if (readerPages && !(await page.$eval('#readerPages', el => el.classList.contains('hidden') ? true : false))) {
    console.log('READER ALREADY OPEN');
  } else if (detailOverlayExists) {
    const chapterEntry = await page.$('.chapter-entry');
    console.log('CHAPTER ENTRY FOUND', !!chapterEntry);
    if (chapterEntry) {
      const readBtn = await chapterEntry.$('[data-md-read], [data-md-verify-read]');
      console.log('READ BUTTON FOUND', !!readBtn, readBtn ? (await readBtn.getAttribute('data-md-read') || await readBtn.getAttribute('data-md-verify-read')) : '');
      if (readBtn) {
        await readBtn.click();
        await page.waitForFunction(() => document.querySelector('#readerPages') && !document.querySelector('#readerPages').classList.contains('hidden'), { timeout: 45000 });
        console.log('CHAPTER CLICKED VIA READ BUTTON, READER NOW OPEN');
      } else {
        await chapterEntry.click();
        await page.waitForFunction(() => document.querySelector('#readerPages') && !document.querySelector('#readerPages').classList.contains('hidden'), { timeout: 45000 });
        console.log('CHAPTER ENTRY CLICKED, READER NOW OPEN');
      }
    } else {
      const fallback = await page.$('.chapter-list a, .chapter-item, [data-chapter], [data-open-chapter]');
      if (fallback) {
        console.log('USING FALLBACK CHAPTER SELECTOR');
        await fallback.click();
        await page.waitForFunction(() => document.querySelector('#readerPages') && !document.querySelector('#readerPages').classList.contains('hidden'), { timeout: 45000 });
        console.log('FALLBACK CHAPTER CLICKED, READER NOW OPEN');
      } else {
        throw new Error('No chapter element visible on the detail page');
      }
    }
  } else {
    throw new Error('opened One Piece but neither detail overlay nor reader appeared');
  }

  const pages = await page.$$eval('#readerPages img[data-page]', imgs => imgs.length);
  console.log('PAGE COUNT', pages);
  if (!pages) throw new Error('Reader open but no page images');

  const middle = Math.max(1, Math.floor((pages - 1) / 2));
  await page.evaluate((m) => { const img = document.querySelector(`#readerPages img[data-page="${m}"]`); if (img) img.scrollIntoView({ block: 'center' }); }, middle);
  await page.waitForTimeout(1500);
  console.log('SCROLLED TO MIDDLE', middle);
  console.log('READER COUNT AFTER SCROLL', await textSel(page, '#readerCount'));
  console.log('READER PROGRESS AFTER SCROLL', await textSel(page, '#readerProgress'));
  console.log('RESUME STORE', await page.evaluate(() => { try { const raw = localStorage.getItem('koma.v2.readerResume'); const d = raw ? JSON.parse(raw) : null; return { present: Array.isArray(d), count: Array.isArray(d) ? d.length : 0, first: Array.isArray(d) ? d[0] : null }; } catch (e) { return { present: false, error: e.message }; } }));

  await page.reload({ waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('#readerPages') && !document.querySelector('#readerPages').classList.contains('hidden'), { timeout: 45000 });
  console.log('AFTER REFRESH READER COUNT', await textSel(page, '#readerCount'));
  console.log('AFTER REFRESH READER PROGRESS', await textSel(page, '#readerProgress'));
  console.log('AFTER REFRESH RESUME STORE', await page.evaluate(() => { try { const raw = localStorage.getItem('koma.v2.readerResume'); const d = raw ? JSON.parse(raw) : null; return { present: Array.isArray(d), count: Array.isArray(d) ? d.length : 0, first: Array.isArray(d) ? d[0] : null }; } catch (e) { return { present: false, error: e.message }; } }));

  await page.close();
  const reopened = await context.newPage();
  reopened.on('console', msg => {
    const text = msg.text();
    if (msg.type() === 'error') errors.push(text);
    else if (msg.type() === 'warning') errors.push('[warn] ' + text);
    else infos.push(text.slice(0, 200));
  });
  reopened.on('pageerror', e => pageErrors.push(e.message));
  await reopened.goto(BASE, { waitUntil: 'load', timeout: 60000 });
  await reopened.waitForFunction(() => document.querySelector('#heroResumeBtn') !== null, { timeout: 30000 });
  const heroVisible = await reopened.$eval('#heroResumeBtn', el => el.offsetParent !== null);
  console.log('HERO RESUME VISIBLE', heroVisible);
  if (heroVisible) {
    await reopened.click('#heroResumeBtn');
    await reopened.waitForFunction(() => document.querySelector('#readerPages') && !document.querySelector('#readerPages').classList.contains('hidden'), { timeout: 45000 });
    console.log('AFTER CONTINUE READER COUNT', await textSel(reopened, '#readerCount'));
    console.log('AFTER CONTINUE RESUME STORE', await reopened.evaluate(() => { try { const raw = localStorage.getItem('koma.v2.readerResume'); const d = raw ? JSON.parse(raw) : null; return { present: Array.isArray(d), count: Array.isArray(d) ? d.length : 0, first: Array.isArray(d) ? d[0] : null }; } catch (e) { return { present: false, error: e.message }; } }));
  }

  console.log('CONSOLE ERRORS', errors.length ? errors.slice(0, 20) : 'none');
  console.log('PAGE ERRORS', pageErrors.length ? pageErrors.slice(0, 20) : 'none');
  console.log('CONSOLE INFOS SAMPLE', infos.slice(0, 10));

  await browser.close();
}

run().catch(e => {
  console.error('FATAL', e.message);
  process.exit(1);
});
