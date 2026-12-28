'use strict';
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PROXY_TEST_PORT) || 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const PAGE_PATH = '/proxy/';

const MOCK_HEALTH = { ok: true, service: 'Code Maths Web Proxy', version: '13.6', enabled: true };

async function waitForServer() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(BASE + PAGE_PATH);
      if (response.ok) return;
    } catch (error) {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Local test server did not start on ' + BASE);
}

async function main() {
  const server = spawn(process.execPath, ['proxy-server.mjs'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1' }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  server.stdout.on('data', (chunk) => { serverLog += String(chunk); });
  server.stderr.on('data', (chunk) => { serverLog += String(chunk); });

  const browser = await chromium.launch();
  try {
    await waitForServer();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.route('**/api/web**', async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('health') === '1') {
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(MOCK_HEALTH) });
      }
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', headers: { 'Access-Control-Allow-Origin': '*' }, body: '<!doctype html><html><head><title>Mock page</title></head><body>Mock page</body></html>' });
    });
    const page = await context.newPage();
    await page.goto(BASE + PAGE_PATH, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('statusText').textContent === 'Proxy online', null, { timeout: 8000 });

    const youtubeUrls = [
      'https://www.youtube.com/',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com/results?search_query=test'
    ];

    for (const target of youtubeUrls) {
      const popupPromise = context.waitForEvent('page');
      await page.fill('#addressInput', target);
      await page.press('#addressInput', 'Enter');
      const popup = await popupPromise;
      await popup.waitForFunction(() => location.href.includes('/api/web'), null, { timeout: 5000 }).catch(() => {});
      await popup.waitForLoadState('domcontentloaded').catch(() => {});
      const popupUrl = popup.url();
      assert.ok(popupUrl.startsWith(BASE), 'YouTube popup stays on the proxy origin: ' + popupUrl);
      assert.ok(popupUrl.includes('/api/web?url=' + encodeURIComponent(target)), 'YouTube popup uses the proxied URL: ' + popupUrl);
      assert.ok(!/^https?:\/\/(www\.)?youtube\.com/i.test(popupUrl), 'YouTube popup does not navigate directly to YouTube: ' + popupUrl);
      assert.equal(await popup.evaluate(() => window.opener), null, 'YouTube popup has no opener');
      await popup.close();
    }

    // Popup blocking is reported when window.open returns null.
    await page.evaluate(() => { window.__realOpen = window.open; window.open = () => null; });
    await page.fill('#addressInput', 'https://www.youtube.com/');
    await page.press('#addressInput', 'Enter');
    await page.waitForFunction(() => /blocked the new tab/i.test(document.getElementById('toast').textContent), null, { timeout: 5000 });
    await page.evaluate(() => { window.open = window.__realOpen; });

    // Normal websites still load through the proxy UI.
    await page.fill('#addressInput', 'https://example.com/plain');
    await page.press('#addressInput', 'Enter');
    await page.waitForFunction(() => document.getElementById('frame').classList.contains('show') && document.getElementById('loader').classList.contains('hidden'), null, { timeout: 8000 });
    assert.equal(await page.inputValue('#addressInput'), 'https://example.com/plain');

    await context.close();
    console.log('YouTube new-tab proxy tests passed.');
  } catch (error) {
    console.error('\nYouTube new-tab proxy test failed:', (error && error.stack) || error);
    if (serverLog) console.error('\n--- server log ---\n' + serverLog.slice(-3000));
    process.exitCode = 1;
  } finally {
    try { await browser.close(); } catch (error) {}
    try { server.kill(); } catch (error) {}
  }
}

main();
