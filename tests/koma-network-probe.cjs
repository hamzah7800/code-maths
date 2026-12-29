const { chromium } = require('playwright');

const BASE = 'http://127.0.0.1:8787/games/koma/';

async function run() {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();

  const consoleEntries = [];
  const failedRequests = [];
  page.on('console', msg => consoleEntries.push({ type: msg.type(), text: msg.text().slice(0, 300) }));
  page.on('pageerror', e => consoleEntries.push({ type: 'pageerror', text: e.message.slice(0, 300) }));
  page.on('response', res => {
    try {
      const status = res.status();
      if (status >= 400) {
        failedRequests.push({ url: res.url().slice(0, 220), status, statusText: res.statusText() });
      }
    } catch {}
  });

  await page.goto(BASE, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => document.documentElement && document.documentElement.innerHTML.length > 0, { timeout: 30000 });
  console.log('LOADED', await page.title(), page.url());
  console.log('SEARCH INPUT PRESENT', !!(await page.$('input[type="text"]')));
  console.log('BODY SAMPLE', (await page.$eval('body', el => el.innerHTML.slice(0, 1200))) || '');
  console.log('SCRIPT TAGS', await page.$$eval('script[src]', els => els.map(e => e.getAttribute('src'))));
  console.log('LINK TAGS', await page.$$eval('link[rel="stylesheet"][href]', els => els.map(e => e.getAttribute('href'))));

  await page.waitForTimeout(4000);
  console.log('AFTER 4s SEARCH INPUT PRESENT', !!(await page.$('input[type="text"]')));
  console.log('AFTER 4s BODY', (await page.$eval('body', el => el.innerHTML.slice(0, 1200))) || '');
  console.log('CONSOLE SAMPLE', consoleEntries.slice(-20));
  console.log('FAILED REQUESTS', failedRequests.slice(0, 20));

  await page.screenshot({ path: 'tests/koma-live-failure.png', fullPage: false });

  // Dump the runtime proxy base and init state.
  console.log('PROXY_BASE DUMP', await page.evaluate(() => { try { return { PROXY_BASE: window.PROXY_BASE, KOMA_API_CONFIG: window.KOMA_API_CONFIG ? JSON.parse(JSON.stringify(window.KOMA_API_CONFIG)) : null, CM_KOMA_CONFIG: window.CM_KOMA_CONFIG ? JSON.parse(JSON.stringify(window.CM_KOMA_CONFIG)) : null, IS_LOCAL_KOMA: window.IS_LOCAL_KOMA, hasSearchInput: !!document.querySelector('#searchInput'), mainChildren: document.querySelector('main.main') ? Array.from(document.querySelector('main.main').children).slice(0, 8).map(c => c.id || c.className || (c.tagName + ' ' + (c.getAttribute('data-page') || ''))) : [] }; } catch (e) { return { error: e.message }; } }));

  await browser.close();
}

run().catch(e => {
  console.error('FATAL', e.message);
  process.exit(1);
});
