'use strict';
// Real-browser smoke test for the Web Proxy 3.0 UI using Playwright.
// - Serves the real site with proxy-server.mjs on a test port.
// - Mocks ONLY /api/web responses (health, page navigations and diagnostics) so the UI can be
//   tested deterministically. Live website tests are run separately and are not mocked.
// Run with: node tests/web-proxy-browser.cjs
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PROXY_TEST_PORT) || 8797;
const BASE = `http://127.0.0.1:${PORT}`;
const PAGE_PATH = '/proxy/';

const MOCK_HEALTH = {
  ok: true,
  service: 'Code Maths Web Proxy',
  version: '3.0',
  enabled: true,
  policy: { mode: 'general', allowlistMode: false, blockAdult: true, blockMalicious: true, blockDangerousDownloads: true, note: 'heuristic' },
  allowlist: { custom: false, hosts: ['archive.org', 'cinesrc.st', 'vidsrc.ir', 'vidsrc2.ru', 'vidsrc.sh'] },
  features: { generalWebsites: true, streamingMedia: true, cookieJar: false, loginSessions: false, webRtcProxy: false }
};

function baseHeaders(target, extra) {
  return Object.assign({
    'Access-Control-Allow-Origin': '*',
    'Content-Type': 'text/html; charset=utf-8',
    'X-Code-Maths-Proxy': '1',
    'X-Upstream-Status': '200',
    'X-Proxy-Cache': 'MISS',
    'X-Proxy-Redirects': '0',
    'X-Proxy-Time-Ms': '12',
    'X-Proxy-Resolved-Ip': '93.184.216.34',
    'X-Proxy-Response-Size': '120',
    'X-Proxy-Final-Url': target,
    'X-Proxy-Policy': 'general;adult-filter=on;malicious-filter=on'
  }, extra || {});
}

function handleWebRoute(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.searchParams.get('health') === '1') {
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': '*' }, body: JSON.stringify(MOCK_HEALTH) });
  }
  const target = url.searchParams.get('url') || '';
  const method = request.method();
  let parsed;
  try { parsed = new URL(target); } catch (error) { return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ ok: false, code: 'INVALID_URL' }) }); }
  const host = parsed.hostname;
  const pathname = parsed.pathname;

  if (host === 'pornhub.com') {
    return route.fulfill({ status: 403, contentType: 'text/html; charset=utf-8', headers: baseHeaders(target, { 'X-Proxy-Error-Code': 'CONTENT_BLOCKED_ADULT' }), body: '<!doctype html><html><body>Blocked by content policy</body></html>' });
  }
  if (host === '127.0.0.1') {
    return route.fulfill({ status: 403, contentType: 'text/html; charset=utf-8', headers: baseHeaders(target, { 'X-Proxy-Error-Code': 'PRIVATE_IP' }), body: '<!doctype html><html><body>Blocked address</body></html>' });
  }
  if (host === 'example.com' && pathname === '/missing') {
    return route.fulfill({ status: 404, contentType: 'text/html; charset=utf-8', headers: baseHeaders(target, { 'X-Upstream-Status': '404' }), body: '<!doctype html><html><body>Upstream 404</body></html>' });
  }
  if (host === 'example.com' && pathname === '/slow-timeout') {
    return route.abort('timedout');
  }
  // Diagnostics targets: realistic status/content-type/headers.
  const headerMap = {
    'en.wikipedia.org:/wiki/Web_browser': { type: 'text/html; charset=utf-8' },
    'cdn.jsdelivr.net:/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css': { type: 'text/css; charset=utf-8' },
    'cdn.jsdelivr.net:/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js': { type: 'application/javascript; charset=utf-8' },
    'en.wikipedia.org:/static/images/icons/wikipedia.png': { type: 'image/png' },
    'fonts.gstatic.com:/s/roboto/v30/KFOmCnqEu92Fr1Mu4mxK.woff2': { type: 'font/woff2' },
    'httpbin.org:/json': { type: 'application/json; charset=utf-8' },
    'www.w3.org:/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf': { type: 'application/pdf' },
    'httpbin.org:/redirect/2': { type: 'application/json; charset=utf-8', redirects: '2', final: 'https://httpbin.org/get' },
    'httpbin.org:/cookies/set?cm_proxy_test=1': { type: 'application/json; charset=utf-8' }
  };
  const key = host + ':' + pathname + parsed.search;
  const diag = headerMap[key];
  if (diag) {
    const isRange = Boolean(request.headers()['range']);
    const status = key.includes('dummy.pdf') && isRange ? 206 : 200;
    const headers = baseHeaders(target, {
      'Content-Type': diag.type,
      'X-Proxy-Redirects': diag.redirects || '0',
      'X-Proxy-Final-Url': diag.final || target,
      'X-Proxy-Resolved-Ip': host === 'fonts.gstatic.com' ? '142.250.187.131' : '93.184.216.34',
      'X-Proxy-Cache': 'MISS',
      'X-Proxy-Response-Size': '2048',
      ...(status === 206 ? { 'Content-Range': 'bytes 0-99/4721', 'Accept-Ranges': 'bytes' } : {})
    });
    const body = method === 'HEAD' ? '' : 'x'.repeat(method === 'HEAD' ? 0 : (status === 206 ? 100 : 512));
    return route.fulfill({ status, contentType: diag.type, headers, body });
  }
  return route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    headers: baseHeaders(target, { 'Cache-Control': 'no-store' }),
    body: '<!doctype html><html><head><meta charset="utf-8"><title>Mock proxied page</title></head><body><h1>Mock page for ' + host + '</h1></body></html>'
  });
}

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

async function newPage(browser, options = {}) {
  const context = await browser.newContext({ viewport: options.viewport || { width: 1440, height: 900 } });
  if (options.clipboard) await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await context.route('**/api/web**', handleWebRoute);
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String((error && error.message) || error)));
  await page.goto(BASE + PAGE_PATH, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('statusText').textContent === 'Proxy online', null, { timeout: 8000 });
  return { context, page, pageErrors };
}

async function loadByOmnibox(page, value) {
  await page.fill('#addressInput', value);
  await page.press('#addressInput', 'Enter');
}

async function scenarioControls(browser) {
  const { context, page, pageErrors } = await newPage(browser, { clipboard: true });

  assert.equal(await page.title(), 'Web Proxy — Code Maths Arcade');
  for (const id of ['backBtn', 'forwardBtn', 'reloadBtn', 'homeBtn', 'addressInput', 'copyUrlBtn', 'openOriginalBtn', 'fullscreenBtn', 'newTabBtn', 'cloakBtn', 'diagnosticsBtn', 'clearSessionBtn', 'settingsBtn', 'securePill', 'progressBar', 'frame']) {
    assert.equal(await page.locator('#' + id).count(), 1, 'control #' + id + ' exists');
  }
  const sandbox = await page.locator('#frame').getAttribute('sandbox');
  assert.ok(sandbox.includes('allow-scripts') && sandbox.includes('allow-forms') && sandbox.includes('allow-popups'), 'iframe keeps the sandbox permissions');
  assert.ok(!sandbox.includes('allow-same-origin'), 'iframe never grants allow-same-origin');
  assert.match(await page.locator('#homeNote').textContent(), /General public websites are allowed/);

  // Load a page through the omnibox.
  await loadByOmnibox(page, 'https://example.com/page');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  await page.waitForFunction(() => document.getElementById('loader').classList.contains('hidden'));
  assert.ok((await page.locator('#frame').getAttribute('src')).includes('url=' + encodeURIComponent('https://example.com/page')));
  assert.equal(await page.inputValue('#addressInput'), 'https://example.com/page');
  assert.ok(await page.locator('#securePill').evaluate((el) => el.classList.contains('secure')), 'HTTPS shows a secure indicator');
  assert.equal(await page.locator('#secureText').textContent(), 'HTTPS');
  assert.equal(await page.locator('#backBtn').isDisabled(), true, 'back is disabled with one history entry');
  assert.equal(await page.locator('#progressBar').evaluate((el) => el.classList.contains('hidden')), true, 'progress indicator hides after load');
  await page.waitForFunction(() => !document.getElementById('diagnosticsBody').textContent.includes('No requests recorded yet.'), null, { timeout: 8000 });
  // Probe navigation row is recorded for diagnostics.
  const diagRowsAfterNav = await page.locator('#diagnosticsBody tr').count();
  assert.ok(diagRowsAfterNav >= 1, 'navigation probe records a diagnostics row');

  // HTTP indicator and second history entry.
  await loadByOmnibox(page, 'http://example.com/plain');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  assert.ok(await page.locator('#securePill').evaluate((el) => el.classList.contains('insecure')), 'HTTP shows a warning indicator');
  assert.equal(await page.locator('#secureText').textContent(), 'HTTP');
  assert.equal(await page.locator('#backBtn').isDisabled(), false, 'back is enabled with two entries');

  // Back and forward navigation.
  await page.click('#backBtn');
  await page.waitForFunction(() => document.getElementById('addressInput').value === 'https://example.com/page');
  assert.equal(await page.locator('#forwardBtn').isDisabled(), false, 'forward enabled after going back');
  await page.click('#forwardBtn');
  await page.waitForFunction(() => document.getElementById('addressInput').value === 'http://example.com/plain');

  // Copy URL.
  await page.click('#copyUrlBtn');
  await page.waitForFunction(() => document.getElementById('toast').textContent === 'URL copied');
  const clipboard = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
  if (clipboard) assert.equal(clipboard, 'http://example.com/plain');

  // Open original website opens the upstream URL directly.
  const popupPromise = context.waitForEvent('page');
  await page.click('#openOriginalBtn');
  const originalPage = await popupPromise;
  await originalPage.waitForLoadState('domcontentloaded').catch(() => {});
  assert.ok(originalPage.url().startsWith('http://example.com/plain'), 'Open original opens the upstream URL, got ' + originalPage.url());
  await originalPage.close();

  // New tab opens the proxied URL in a new tab.
  const proxiedPopupPromise = context.waitForEvent('page');
  await page.click('#newTabBtn');
  const proxiedPopup = await proxiedPopupPromise;
  await proxiedPopup.waitForLoadState('domcontentloaded').catch(() => {});
  assert.ok(proxiedPopup.url().includes('/api/web?url=' + encodeURIComponent('http://example.com/plain')), 'new tab opens the proxied URL');
  await proxiedPopup.close();

  // Cloaked tab uses about:blank with a nested iframe.
  const cloakPopupPromise = context.waitForEvent('page');
  await page.click('#cloakBtn');
  const cloakPopup = await cloakPopupPromise;
  await cloakPopup.waitForLoadState('domcontentloaded').catch(() => {});
  assert.equal(cloakPopup.url(), 'about:blank');
  const cloakFrameSrc = await cloakPopup.locator('iframe').getAttribute('src');
  assert.ok(cloakFrameSrc.includes('/api/web?url=' + encodeURIComponent('http://example.com/plain')));
  await cloakPopup.close();

  // Blocked destination shows a clear error card with the backend code.
  await loadByOmnibox(page, 'https://pornhub.com/');
  await page.waitForSelector('#proxyErrorCard');
  assert.match(await page.locator('#proxyErrorCard h2').textContent(), /Blocked by policy/);
  assert.match(await page.locator('#proxyErrorCard code').textContent(), /CONTENT_BLOCKED_ADULT/);
  assert.match(await page.locator('#proxyErrorCard p').textContent(), /adult-content filter/i);
  assert.equal(await page.locator('#frame').evaluate((el) => el.classList.contains('show')), false, 'iframe is hidden behind the error screen');

  // Private target is blocked (local check plus proxy error code).
  await loadByOmnibox(page, 'http://127.0.0.1/');
  await page.waitForSelector('#proxyErrorCard');
  assert.match(await page.locator('#proxyErrorCard code').textContent(), /PRIVATE_IP/);
  assert.ok(await page.locator('#securePill').evaluate((el) => el.classList.contains('blocked')), 'private address is marked as blocked locally');

  // Retry and Start page actions on the error card.
  await page.click('#proxyHomeBtn');
  await page.waitForFunction(() => !document.getElementById('proxyErrorCard') && !document.getElementById('stage').classList.contains('hidden'));
  assert.equal(await page.inputValue('#addressInput'), '');

  // Upstream 404 is shown as an upstream restriction, not a proxy failure.
  await loadByOmnibox(page, 'https://example.com/missing');
  await page.waitForFunction(() => document.getElementById('secureText').textContent === 'HTTP 404');
  assert.equal(await page.locator('#proxyErrorCard').count(), 0, 'upstream 404 does not show the proxy error card');

  // Settings dialog.
  await page.click('#settingsBtn');
  await page.waitForSelector('#settingsBack.show');
  assert.equal(await page.locator('#backendInput').count(), 1);
  assert.equal(await page.locator('#engineSelect option').count(), 3);
  await page.click('#closeSettingsBtn');
  await page.waitForFunction(() => !document.getElementById('settingsBack').classList.contains('show'));

  // Clear browsing session resets history, frame and session storage.
  await page.click('#clearSessionBtn');
  await page.waitForFunction(() => !document.getElementById('stage').classList.contains('hidden') && document.getElementById('addressInput').value === '');
  assert.equal(await page.locator('#backBtn').isDisabled(), true);
  assert.equal(await page.locator('#forwardBtn').isDisabled(), true);
  assert.equal(await page.locator('#frame').evaluate((el) => el.classList.contains('show')), false);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('cm.proxy.session.v1')), null);
  assert.equal(await page.locator('#toast').textContent(), 'Browsing session cleared');

  assert.deepEqual(pageErrors, [], 'no uncaught page errors in controls scenario');
  await context.close();
}

async function scenarioDiagnostics(browser) {
  const { context, page, pageErrors } = await newPage(browser);
  await page.click('#diagnosticsBtn');
  await page.waitForSelector('#diagnosticsPanel:not(.hidden)');
  assert.equal(await page.locator('#frame').evaluate((el) => el.classList.contains('show')), false);
  await page.click('#runDiagBtn');
  await page.waitForFunction(() => document.getElementById('diagStatus').textContent.startsWith('Completed '), null, { timeout: 15000 });
  const status = await page.locator('#diagStatus').textContent();
  assert.match(status, /Completed 12 checks/);
  assert.match(status, /live HTTP requests through the proxy/);
  assert.match(status, /browser capability checks/);
  const rows = await page.locator('#diagnosticsBody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
  assert.ok(rows.length >= 12, 'diagnostics table has a row per check');
  const headerRow = await page.locator('#diagTable thead th').allTextContents();
  for (const expected of ['Requested website', 'Resolved destination', 'Status', 'Time', 'MIME type', 'Size', 'Cache', 'Redirects', 'Error details']) {
    assert.ok(headerRow.includes(expected), 'diagnostics header has ' + expected);
  }
  const findRow = (prefix) => rows.find((row) => row[0].startsWith(prefix));
  const htmlRow = findRow('HTML');
  assert.ok(htmlRow, 'HTML row exists');
  assert.ok(htmlRow[0].includes('✓'), 'HTML test passes');
  assert.equal(htmlRow[1], 'https://en.wikipedia.org/wiki/Web_browser');
  assert.match(htmlRow[2], /en\.wikipedia\.org → 93\.184\.216\.34/);
  assert.match(htmlRow[3], /proxy 200 · upstream 200/);
  assert.match(htmlRow[4], /ms/);
  assert.match(htmlRow[5], /text\/html/);
  assert.match(htmlRow[6], /B$/);
  assert.ok(htmlRow[7].length > 0, 'cache status is shown');
  assert.equal(htmlRow[8], '0');

  const rangeRow = findRow('Range request');
  assert.ok(rangeRow && rangeRow[0].includes('✓'), 'range test returns 206');
  assert.match(rangeRow[3], /proxy 206/);
  assert.match(rangeRow[5], /application\/pdf/);

  const redirectRow = findRow('Redirect');
  assert.ok(redirectRow && redirectRow[0].includes('✓'));
  assert.equal(redirectRow[8], '2', 'redirect count is displayed');
  assert.match(redirectRow[2], /httpbin\.org/);

  const cookieRow = findRow('Cookies');
  assert.ok(cookieRow, 'cookies row exists');
  assert.match(cookieRow[9], /Cookies are not forwarded/);

  const fontRow = findRow('Font');
  assert.ok(fontRow && fontRow[0].includes('✓'));
  assert.match(fontRow[2], /fonts\.gstatic\.com → 142\.250\.187\.131/);

  const webglRow = findRow('WebGL');
  assert.ok(webglRow, 'WebGL capability row exists');
  const webrtcRow = findRow('WebRTC');
  assert.ok(webrtcRow, 'WebRTC capability row exists');
  assert.match(webrtcRow[9], /WebRTC|tunnels/i);

  // Probe the current page from diagnostics.
  await page.click('#closeDiagBtn');
  await loadByOmnibox(page, 'https://example.com/probe-me');
  await page.waitForFunction(() => document.getElementById('frame').classList.contains('show'));
  await page.click('#diagnosticsBtn');
  await page.click('#probePageBtn');
  await page.waitForFunction(() => document.getElementById('diagStatus').textContent.startsWith('Probed '));
  const probeText = await page.locator('#diagnosticsBody').textContent();
  assert.match(probeText, /Probe current page/);
  assert.match(probeText, /https:\/\/example\.com\/probe-me/);
  assert.deepEqual(pageErrors, [], 'no uncaught page errors in diagnostics scenario');
  await context.close();
}

async function scenarioResponsive(browser) {
  for (const viewport of [{ width: 390, height: 844 }, { width: 820, height: 1180 }]) {
    const { context, page, pageErrors } = await newPage(browser, { viewport });
    assert.ok(await page.locator('#addressInput').isVisible(), 'address bar is visible at ' + viewport.width + 'px');
    assert.ok(await page.locator('#homeForm').isVisible(), 'home search is visible at ' + viewport.width + 'px');
    assert.ok(await page.locator('#diagnosticsBtn').isVisible(), 'diagnostics button is visible at ' + viewport.width + 'px');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 2, 'no horizontal overflow at ' + viewport.width + 'px (overflow ' + overflow + 'px)');
    assert.ok(await page.evaluate(() => document.querySelector('style').textContent.includes('prefers-reduced-motion')), 'reduced motion support is present');
    assert.deepEqual(pageErrors, [], 'no page errors at ' + viewport.width + 'px');
    await context.close();
  }
}

async function main() {
  console.log('Starting local proxy UI test server on ' + BASE + ' …');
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
    await scenarioControls(browser);
    await scenarioDiagnostics(browser);
    await scenarioResponsive(browser);
    console.log('Web proxy browser smoke tests passed: browser controls, security indicator, history, copy URL, open original, new/cloak tabs, error screens, upstream-vs-proxy errors, clear session, settings, diagnostics table, WebGL/WebRTC checks and responsive layouts (mocked backend; live edge checks are separate).');
  } catch (error) {
    console.error('\nWeb proxy browser smoke test failed:', (error && error.stack) || error);
    if (serverLog) console.error('\n--- server log ---\n' + serverLog.slice(-3000));
    process.exitCode = 1;
  } finally {
    try { await browser.close(); } catch (error) {}
    try { server.kill(); } catch (error) {}
  }
}

main();
