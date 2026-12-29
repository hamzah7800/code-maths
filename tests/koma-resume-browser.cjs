const { chromium } = require('playwright');

const BASE = 'http://127.0.0.1:8787/games/koma/';
const LOCAL_API_BASE = '/api/proxy';

const STEPS = new Map();

async function snapshotLocalStorage(label) {
  const ls = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key) ls[key] = localStorage.getItem(key);
  }
  return { type: 'localStorage', label, keys: Object.keys(ls), payload: ls };
}

async function resumeStoreInfo() {
  try {
    const raw = localStorage.getItem('koma.v2.readerResume');
    const data = raw ? JSON.parse(raw) : null;
    return { present: Array.isArray(data), count: Array.isArray(data) ? data.length : 0, first: (Array.isArray(data) ? data[0] : null) };
  } catch (e) {
    return { present: false, error: e.message };
  }
}

async function readerPageFromUI(page) {
  const text = await page.$eval('#readerCount', el => el.textContent ? el.textContent.trim() : '');
  const m = String(text).match(/\d+/);
  return m ? m[0] : null;
}

async function openChapterFromListOrRows(page) {
  const chapterEntry = await page.$('.chapter-entry');
  if (!chapterEntry) throw new Error('No .chapter-entry visible on the detail page');
  const readBtn = await chapterEntry.$('[data-md-read], [data-md-verify-read]');
  if (readBtn) {
    await readBtn.click();
  } else {
    await chapterEntry.click();
  }
  await page.waitForFunction(() => document.querySelector('#readerPages') && !document.querySelector('#readerPages').classList.contains('hidden'), { timeout: 45000 });
}

async function scrollToMiddle(page, totalPages) {
  const middle = Math.max(1, Math.floor((totalPages - 1) / 2));
  const scrolledIntoView = await page.evaluate((mid) => {
    const img = document.querySelector(`#readerPages img[data-page="${mid}"]`);
    if (!img) return false;
    img.scrollIntoView({ block: 'center' });
    return true;
  }, middle);
  if (!scrolledIntoView) throw new Error('Could not locate page image for middle index ' + middle);
  await page.waitForTimeout(800);
  return middle;
}

async function record(label, value) {
  STEPS.set(label, value);
}

async function run() {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 900 },
  });

  const main = await context.newPage();
  const errors = [];
  const infos = [];
  main.on('console', msg => {
    const text = msg.text();
    if (msg.type() === 'error') errors.push(text);
    else if (msg.type() === 'warning') errors.push('[warn] ' + text);
    else infos.push(text.slice(0, 200));
  });
  const pageErrors = [];
  main.on('pageerror', e => pageErrors.push(e.message));

  await main.goto(BASE, { waitUntil: 'load', timeout: 60000 });
  await main.waitForFunction(() => document.documentElement && document.documentElement.innerHTML.length > 0, { timeout: 30000 });
  await record('load-app', { title: await main.title(), url: main.url() });

  await main.evaluate(() => { const now = Date.now(); const utc = new Date(now - (now % 1000)); const exp = new Date(utc.getTime() + 31536000000).toUTCString(); document.cookie = `koma_api_base=${encodeURIComponent('/api/proxy')}; path=/; expires=${exp}`; });
  await main.reload({ waitUntil: 'load', timeout: 60000 });
  await main.waitForFunction(() => document.querySelector('#searchInput'), { timeout: 30000 });
  await record('reload-with-local-api-cookie', { url: main.url() });

  await main.fill('#searchInput', 'One Piece');
  await main.keyboard.press('Enter');
  await main.waitForTimeout(9000);

  const firstCards = await main.$$eval('.manga-card', cards => cards.length);
  await record('one-piece-search', { cards: firstCards });
  if (!firstCards) throw new Error('No manga cards after One Piece search');

  await main.click('.manga-card');
  await main.waitForFunction(() => document.querySelector('#detailOverlay') !== null || document.querySelector('#readerPages') !== null, { timeout: 45000 });
  await record('opened-one-piece', {
    detailVisible: !!(await main.$('#detailOverlay')),
    chapterListVisible: !!(await main.$('#mangaDexChapterList') || main.$('.chapter-list')),
    readerVisible: !!(await main.$('#readerPages')),
  });

  if (await main.$('#readerPages') && !(await main.$eval('#readerPages', el => el.classList.contains('hidden') ? true : false)) && (await main.$eval('#readerPages img[data-page]', imgs => imgs && imgs.length ? imgs.length : 0)) > 0) {
    await record('opened-chapter-directly', { ok: true });
  } else if (await main.$('#detailOverlay')) {
    await openChapterFromListOrRows(main);
    await record('opened-chapter-from-list', { ok: true });
  } else {
    throw new Error('opened One Piece but neither detail overlay nor reader appeared');
  }

  let pages = 0; let readerBodyVisible = false; let readerPagesHTML = '';
  try { ({ pages, readerBodyVisible, readerPagesHTML } = await main.$eval('#readerPages', el => ({ pages: el.querySelectorAll ? el.querySelectorAll('img[data-page]').length : -1, readerBodyVisible: !el.classList.contains('hidden'), readerPagesHTML: el.innerHTML.slice(0, 2000) }))); } catch (e) { console.error('readerPagesEvalFailed', e.message); }
  await record('chapter-page-count', { pages, readerBodyVisible, readerPagesHTML });
  if (pages < 1) throw new Error('Chapter opened but no page images rendered');
  if (!readerBodyVisible) throw new Error('Reader pages container is hidden');
  console.log('readerPagesHTML-before-scroll', readerPagesHTML.slice(0, 400));

  const middleIndex = await scrollToMiddle(main, pages);
  const pageAfterScroll = await readerPageFromUI(main);
  console.log('pageBeforeReloadOnePiece', { middleIndex, pageAfterScroll, readerPagesHTML: (await main.$eval('#readerPages', el => el ? el.innerHTML.slice(0, 400) : '')) || 'none' });
  await record('scrolled-to-middle', { middleIndex, pageAfterScroll });

  await main.reload({ waitUntil: 'load', timeout: 120000 });
  await main.waitForFunction(() => { try { const el = document.querySelector('#readerPages'); return el && el.querySelectorAll && el.querySelectorAll('img[data-page]').length > 0 && !el.classList.contains('hidden'); } catch { return false; } }, { timeout: 120000 });
  const pageAfterRefresh = await readerPageFromUI(main);
  await record('reader-page-after-refresh', { pageAfterRefresh, restored: pageAfterRefresh === pageAfterScroll });
  await record('snapshot-after-refresh', await snapshotLocalStorage('after-one-piece-refresh'));
  await record('resume-after-refresh', await resumeStoreInfo());
  console.log('readerPagesHTML-after-refresh', (await main.$eval('#readerPages', el => el ? el.innerHTML.slice(0, 400) : '')) || 'none');
  console.log('heroResumeBtnVisibleAfterRefresh', (await main.$eval('#heroResumeBtn', el => el ? el.offsetParent !== null : false)) || false);
  await main.close();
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
  const heroResumeVisible = await reopened.$eval('#heroResumeBtn', el => el.offsetParent !== null);
  await record('reopened-app', { heroResumeVisible });

  if (heroResumeVisible) {
    await reopened.click('#heroResumeBtn');
    await reopened.waitForFunction(() => { try { const el = document.querySelector('#readerPages'); return el && el.querySelectorAll && el.querySelectorAll('img[data-page]').length > 0 && !el.classList.contains('hidden'); } catch { return false; } }, { timeout: 120000 });
    const pageAfterContinue = await readerPageFromUI(reopened);
    await record('continue-reading', { pageAfterContinue });
    console.log('readerPagesHTML-after-continue', (await reopened.$eval('#readerPages', el => el ? el.innerHTML.slice(0, 400) : '')) || 'none');
    console.log('heroResumeBtnVisibleAfterContinue', (await reopened.$eval('#heroResumeBtn', el => el ? el.offsetParent !== null : false)) || false);
  } else {
    await record('continue-reading', { note: 'hero resume button hidden' });
  }
  await record('snapshot-after-reopen', await snapshotLocalStorage('after-reopen'));
  await record('resume-after-reopen', await resumeStoreInfo());

  // Second title
  const title2Page = await context.newPage();
  title2Page.on('console', msg => {
    const text = msg.text();
    if (msg.type() === 'error') errors.push(text);
    else if (msg.type() === 'warning') errors.push('[warn] ' + text);
    else infos.push(text.slice(0, 200));
  });
  title2Page.on('pageerror', e => pageErrors.push(e.message));
  await title2Page.goto(BASE, { waitUntil: 'load', timeout: 60000 });
  await title2Page.waitForFunction(() => document.querySelector('#searchInput'), { timeout: 30000 });
  await title2Page.fill('#searchInput', 'Naruto');
  await title2Page.keyboard.press('Enter');
  await title2Page.waitForTimeout(15000);
  const secondCards = await title2Page.$$eval('.manga-card', cards => cards.length);
  await record('second-title-search', { title: 'Naruto', cards: secondCards });
  if (!secondCards) throw new Error('No manga cards after Naruto search');

  await title2Page.click('.manga-card');
  await title2Page.waitForFunction(() => document.querySelector('#detailOverlay') || document.querySelector('#readerPages'), { timeout: 45000 });
  await record('opened-second-title', { detailVisible: !!(await title2Page.$('#detailOverlay')), readerVisible: !!(await title2Page.$('#readerPages')) });

  if (await title2Page.$('#readerPages') && !(await title2Page.$eval('#readerPages', el => el.classList.contains('hidden') ? true : false)) && (await title2Page.$eval('#readerPages img[data-page]', imgs => imgs && imgs.length ? imgs.length : 0)) > 0) {
    await record('opened-second-chapter-directly', { ok: true });
  } else if (await title2Page.$('#detailOverlay')) {
    await openChapterFromListOrRows(title2Page);
    await record('opened-second-chapter-from-list', { ok: true });
  } else {
    throw new Error('opened second title but neither detail overlay nor reader appeared');
  }

  const probe2Pages = await title2Page.$eval('#readerPages', el => el.querySelectorAll('img[data-page]').length);
  await record('second-chapter-page-count', { pages: probe2Pages });
  if (!probe2Pages || probe2Pages < 1) throw new Error('Second chapter opened but no page images rendered');
  const probe2BodyVisible = await title2Page.$eval('#readerPages', el => el.classList.contains('hidden') ? false : true);
  if (!probe2BodyVisible) throw new Error('Second reader pages container is hidden');

  const title2ReaderHTML = await title2Page.$eval('#readerPages', el => el ? el.innerHTML.slice(0, 400) : '');
  console.log('title2ReaderHTML-open', title2ReaderHTML);
  const secondMiddle = await scrollToMiddle(title2Page, probe2Pages);
  const secondPageAfterScroll = await readerPageFromUI(title2Page);
  await record('second-scrolled-to-middle', { middleIndex: secondMiddle, pageAfterScroll: secondPageAfterScroll });

  await title2Page.reload({ waitUntil: 'load', timeout: 120000 });
  await title2Page.waitForFunction(() => { try { const el = document.querySelector('#readerPages'); return el && el.querySelectorAll && el.querySelectorAll('img[data-page]').length > 0 && !el.classList.contains('hidden'); } catch { return false; } }, { timeout: 120000 });
  const secondPageAfterRefresh = await readerPageFromUI(title2Page);
  await record('second-refresh', { pageAfterRefresh: secondPageAfterRefresh, restored: secondPageAfterRefresh === secondPageAfterScroll });
  await record('resume-after-second-refresh', await resumeStoreInfo());

  await record('local-import-test', { note: 'No CBZ/ZIP/EPUB file present in repo; Koma imports only CBZ/ZIP/CBR, EPUB not supported' });

  await browser.close();

  const payload = { steps: Array.from(STEPS.entries()), consoleErrors: errors, consoleInfos: infos, pageErrors };
  try { fs.writeFileSync('tests/koma-resume-browser-payload.json', JSON.stringify(payload, null, 2)); } catch (e) {}
  console.log(JSON.stringify(payload, null, 2));
  console.log('done-seed-12345');
}

run().catch(e => {
  console.error('FATAL', e.message);
  process.exit(1);
});
