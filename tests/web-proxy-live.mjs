import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

if (process.env.LIVE_TESTS !== '1') {
  console.log('Live website tests are opt-in. Set LIVE_TESTS=1 to run real external network checks.');
  process.exit(0);
}

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PROXY_LIVE_PORT) || 8794;
const BASE = `http://127.0.0.1:${PORT}`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

const summary = { passed: [], failed: [], skipped: [], destinations: [], browser: [] };
const proxyUrl = (target, extra = '') => `${BASE}/api/web?url=${encodeURIComponent(target)}${extra}`;
const inspectUrl = (target) => `${BASE}/api/web?inspect=1&url=${encodeURIComponent(target)}`;

async function probeDestination(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: controller.signal, headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' } });
    const status = res.status;
    try { await res.body?.cancel(); } catch {}
    return { available: status >= 200 && status < 400, status, error: status >= 400 ? 'direct HTTP ' + status : '' };
  } catch (error) {
    return { available: false, status: 0, error: error && error.name === 'AbortError' ? 'direct request timed out' : String(error && error.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

async function proxyCase(name, target, fn) {
  const destination = await probeDestination(target);
  summary.destinations.push({ name, target, ...destination });
  if (!destination.available) {
    summary.skipped.push({ name, reason: 'destination unavailable (' + destination.error + ')' });
    console.log('SKIP ' + name + ' — destination unavailable (' + destination.error + ')');
    return;
  }
  try {
    await fn();
    summary.passed.push(name);
    console.log('PASS ' + name);
  } catch (error) {
    summary.failed.push({ name, error: String(error && error.message || error) });
    console.error('FAIL ' + name + ' — ' + String(error && error.message || error));
  }
}

async function fetchProxy(target, init = {}) {
  const response = await fetch(proxyUrl(target), { redirect: 'manual', ...init });
  return response;
}

async function main() {
  const server = spawn(process.execPath, ['proxy-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  server.stdout.on('data', (chunk) => { serverLog += String(chunk); });
  server.stderr.on('data', (chunk) => { serverLog += String(chunk); });
  const waitDeadline = Date.now() + 15000;
  let online = false;
  while (Date.now() < waitDeadline) {
    try {
      const res = await fetch(BASE + '/api/web?health=1');
      if (res.ok) { online = true; break; }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (!online) throw new Error('Local proxy server did not start: ' + serverLog.slice(-500));
  const health = await (await fetch(BASE + '/api/web?health=1')).json();
  assert.equal(health.version, '13.6', 'live backend reports Web Proxy 13.6');
  assert.equal(health.features.tlsErrorClassification, true);
  assert.equal(health.features.dynamicImportRewrite, true);
  assert.equal(health.features.inlineScriptImportRewrite, true);
  assert.equal(health.features.cssCommentSafeRewrite, true);
  assert.equal(health.features.mimeInference, true);
  assert.equal(health.features.sharedWorkerRewrite, true);
  assert.equal(health.features.shimErrorReporting, true);
  assert.equal(health.features.shimRenderReporting, true);
  assert.ok(Array.isArray(health.limitations) && health.limitations.some((item) => item.feature === 'schoolNetworkBypass' && item.supported === false), 'live backend reports that school network controls are not bypassed');
  console.log('Live proxy backend version ' + health.version + ' · policy=' + health.policy.mode + ' · rateLimit=' + health.rateLimit.limitPerMinute + '/min');

  try {
    // ---------- Proxy functionality against real public pages ----------
    await proxyCase('static example.com HTML rewriting', 'https://example.com/', async () => {
      const res = await fetchProxy('https://example.com/');
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('x-code-maths-proxy'), '1');
      assert.match(res.headers.get('content-type') || '', /text\/html/);
      assert.ok(Number(res.headers.get('x-proxy-time-ms')) >= 0);
      const html = await res.text();
      assert.ok(html.includes('<base href="https://example.com/">'), 'base href points at upstream final URL');
      assert.ok(html.includes('__proxy_shim=1'), 'compatibility shim is injected');
      assert.ok(html.includes('/api/web?url='), 'links/resources are rewritten through the proxy');
      assert.match(html, /Example Domain/i);
    });

    let wikiTarget = 'https://en.wikipedia.org/wiki/Web_browser';
    await proxyCase('HTML + CSS + images on Wikipedia', wikiTarget, async () => {
      const res = await fetchProxy(wikiTarget);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /text\/html/);
      const html = await res.text();
      assert.match(html, /Wikipedia/i);
      const rewriteBase = `${BASE}/api/web?url=`;
      assert.ok(html.includes(rewriteBase), 'page contains proxied resources');
      const stylesheetUrls = [...html.matchAll(/<link\b[^>]*>/gi)]
        .map((match) => match[0])
        .filter((tag) => /rel=["']stylesheet["']/i.test(tag))
        .map((tag) => (/href=["']([^"']+)["']/i.exec(tag) || [])[1])
        .filter(Boolean)
        .map((href) => href.replace(/&amp;/g, '&'));
      assert.ok(stylesheetUrls.length >= 2, 'multiple proxied stylesheets discovered (' + stylesheetUrls.length + ')');
      for (const cssUrl of stylesheetUrls.slice(0, 3)) {
        const cssRes = await fetch(cssUrl, { headers: { Accept: 'text/css,*/*;q=0.1' } });
        assert.ok(cssRes.status === 200 || cssRes.status === 304, 'proxied stylesheet fetches with HTTP ' + cssRes.status);
        assert.match(cssRes.headers.get('content-type') || '', /text\/css/);
        const cssText = await cssRes.text();
        assert.ok(cssText.length > 0, 'stylesheets have content');
        assert.ok(cssRes.headers.get('x-proxy-rewrite') === null || /css/.test(cssRes.headers.get('x-proxy-rewrite') || ''), 'CSS rewrite header is present');
      }
      const imageMatch = /<img\b[^>]*src=["']([^"']+)["']/i.exec(html);
      if (imageMatch) {
        const imgRes = await fetch(imageMatch[1].replace(/&amp;/g, '&'));
        assert.equal(imgRes.status, 200, 'proxied image loads');
        assert.match(imgRes.headers.get('content-type') || '', /image\//);
        const bytes = await imgRes.arrayBuffer();
        assert.ok(bytes.byteLength > 0);
      }
    });

    await proxyCase('Font binary through the proxy', 'https://fonts.gstatic.com/s/roboto/v30/KFOmCnqEu92Fr1Mu4mxK.woff2', async () => {
      const res = await fetchProxy('https://fonts.gstatic.com/s/roboto/v30/KFOmCnqEu92Fr1Mu4mxK.woff2');
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /font\/woff2/);
      const bytes = await res.arrayBuffer();
      assert.equal(bytes.byteLength, 15744);
      assert.ok(['BYPASS', 'MISS', 'HIT'].includes(res.headers.get('x-proxy-cache')), 'streamed font reports a valid cache status');
      assert.equal(bytes.byteLength > 0, true, 'streamed font body is not empty');
    });

    await proxyCase('Large 5 MB resource streaming', 'https://speed.cloudflare.com/__down?bytes=5000000', async () => {
      const target = 'https://speed.cloudflare.com/__down?bytes=5000000';
      const res = await fetchProxy(target);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /application\/octet-stream/);
      const bytes = await res.arrayBuffer();
      assert.equal(bytes.byteLength, 5000000, 'the full large resource streams through the proxy');
      assert.equal(res.headers.get('x-proxy-cache'), 'BYPASS', 'large binary resources bypass the text cache');
      const range = await fetchProxy(target, { headers: { Range: 'bytes=0-65535' } });
      if (range.status === 206) {
        const rangeBytes = await range.arrayBuffer();
        assert.equal(rangeBytes.byteLength, 65536, 'range request on the large resource returns the requested bytes');
      } else {
        assert.equal(range.status, 200, 'range request either returns 206 or the full 200 response');
        await range.body?.cancel();
      }
    });

    await proxyCase('JavaScript and JSON API through the proxy', 'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js', async () => {
      const jsRes = await fetchProxy('https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js');
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type') || '', /javascript/);
      const jsText = await jsRes.text();
      assert.ok(jsText.length > 1000);
      assert.match(jsRes.headers.get('x-proxy-rewrite') || '', /js;/);
    });

    await proxyCase('Archive.org HTML, main bundle parse and Vite lazy chunk', 'https://archive.org/', async () => {
      const pageRes = await fetchProxy('https://archive.org/');
      assert.equal(pageRes.status, 200, 'Archive.org HTML returns HTTP 200 through the proxy');
      const html = await pageRes.text();
      assert.ok(html.includes('__proxy_shim=1'), 'Archive.org HTML includes the compatibility shim');
      const scriptMatch = /<script\b[^>]*src=["']([^"']*offshoot_assets\/main-[^"']+\.js)["']/i.exec(html)
        || /<script\b[^>]*src=["']([^"']*\/api\/web\?url=[^"']*offshoot_assets%2Fmain-[^"']+)["']/i.exec(html);
      assert.ok(scriptMatch, 'Archive.org main offshoot bundle is referenced through the proxy');
      const scriptUrl = scriptMatch[1].replace(/&amp;/g, '&');
      const jsRes = await fetch(scriptUrl.startsWith('http') ? scriptUrl : BASE + scriptUrl);
      assert.equal(jsRes.status, 200, 'Archive.org main JavaScript returns HTTP 200');
      assert.match(jsRes.headers.get('content-type') || '', /javascript/);
      assert.match(jsRes.headers.get('x-proxy-rewrite') || '', /^js;rewrites=/);
      const transformed = await jsRes.text();
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-archive-js-'));
      const file = path.join(dir, 'archive-main.mjs');
      try {
        fs.writeFileSync(file, transformed, 'utf8');
        execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      assert.equal(/Unexpected token/.test(transformed), false, 'transformed Archive.org bundle has no unexpected-token text');
      const lazyMatches = [...transformed.matchAll(/import\("(http:\/\/127\.0\.0\.1:\d+\/api\/web\?url=https%3A%2F%2Farchive\.org%2Foffshoot_assets%2F[^"]+)"\)/g)].map((m) => m[1]);
      assert.ok(lazyMatches.length > 0, 'Vite lazy-loaded chunk imports resolve through the proxy');
      const chunkUrl = lazyMatches[0].replace(/&amp;/g, '&');
      assert.ok(decodeURIComponent(chunkUrl).includes('https://archive.org/offshoot_assets/'), 'lazy chunk target stays on the archive.org upstream host');
      const chunkRes = await fetch(chunkUrl);
      assert.equal(chunkRes.status, 200, 'Vite lazy chunk returns HTTP 200 through the proxy');
      assert.match(chunkRes.headers.get('content-type') || '', /javascript/);
      await chunkRes.body?.cancel();
      const dependencies = [...transformed.matchAll(/"offshoot_assets\/[^"]+\.js"/g)].length;
      assert.ok(dependencies > 0, 'Vite dependency map strings remain available to the preload helper');
      console.log('  archive.org: main bundle parsed (' + transformed.length + ' chars), lazy chunks=' + lazyMatches.length + ', dependency entries=' + dependencies);
    });

    await proxyCase('Public JSON API through the proxy and inspection', 'https://api.github.com/repos/nodejs/node', async () => {
      const res = await fetchProxy('https://api.github.com/repos/nodejs/node', { headers: { Accept: 'application/json' } });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /application\/json/);
      const data = await res.json();
      assert.equal(data.full_name, 'nodejs/node');
      const inspected = await (await fetch(inspectUrl('https://api.github.com/repos/nodejs/node'), { headers: { Accept: 'application/json' } })).json();
      assert.equal(inspected.ok, true);
      assert.equal(inspected.kind, 'json');
      assert.equal(inspected.compatibility.primary, 'api-driven');
      assert.ok(inspected.json.keys.includes('full_name'));
    });

    await proxyCase('Redirect chain', 'https://httpbin.org/redirect/2', async () => {
      const res = await fetchProxy('https://httpbin.org/redirect/2');
      assert.equal(res.status, 200);
      assert.ok(Number(res.headers.get('x-proxy-redirects') || 0) >= 2, 'redirect count is recorded');
      assert.match(res.headers.get('x-proxy-final-url') || '', /\/get$/);
      const text = await res.text();
      assert.match(text, /"url"/);
    });

    await proxyCase('Binary PDF and HTTP range request', 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf', async () => {
      const full = await fetchProxy('https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf');
      assert.equal(full.status, 200);
      assert.match(full.headers.get('content-type') || '', /application\/pdf/);
      const bytes = new Uint8Array(await full.arrayBuffer());
      assert.ok(bytes.length > 100);
      assert.equal(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]), '%PDF');
      const range = await fetchProxy('https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf', { headers: { Range: 'bytes=0-99' } });
      assert.equal(range.status, 206);
      assert.ok((range.headers.get('content-range') || '').startsWith('bytes 0-99/'));
      const rangeBytes = await range.arrayBuffer();
      assert.equal(rangeBytes.byteLength, 100);
    });

    await proxyCase('Public page inspection/scraping metadata and resources', wikiTarget, async () => {
      const res = await fetch(inspectUrl(wikiTarget), { headers: { Accept: 'application/json' } });
      assert.equal(res.status, 200);
      assert.ok(res.headers.get('x-inspect-cache'));
      const data = await res.json();
      assert.equal(data.ok, true);
      assert.equal(data.kind, 'html');
      assert.ok(data.metadata.title && data.metadata.title.length > 0, 'title extracted');
      assert.ok(data.resources.links.length > 0, 'links discovered');
      assert.ok(data.resources.stylesheets.length > 0, 'stylesheets discovered');
      assert.ok(data.resources.scripts.length > 0, 'scripts discovered');
      assert.ok(data.resources.images.length > 0, 'images discovered');
      assert.ok(data.compatibility && data.compatibility.primary && data.compatibility.status, 'compatibility classification returned');
      assert.ok(data.dns && data.dns.addresses.length > 0, 'DNS addresses returned');
      assert.ok(data.timing && data.timing.totalMs >= 0, 'timing returned');
      assert.ok(data.pagination && typeof data.pagination.detected === 'boolean');
      console.log('  inspection: ' + data.compatibility.primary + ' (' + data.compatibility.status + '), links=' + data.resources.links.length + ', images=' + data.resources.images.length + ', scripts=' + data.resources.scripts.length + ', stylesheets=' + data.resources.stylesheets.length + ', ms=' + data.timing.totalMs);
    });

    await proxyCase('Pagination detection on Hacker News', 'https://news.ycombinator.com/', async () => {
      const res = await fetch(inspectUrl('https://news.ycombinator.com/'), { headers: { Accept: 'application/json' } });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.ok, true);
      assert.equal(data.kind, 'html');
      assert.ok(data.pagination && (data.pagination.detected || data.pagination.pages.length > 0), 'pagination links detected');
      console.log('  pagination: next=' + (data.pagination.next || 'none') + ', pages=' + data.pagination.pages.length + ', compatibility=' + data.compatibility.primary);
    });

    await proxyCase('HTML5 game page classification and inspection', 'https://2048game.com/', async () => {
      const res = await fetchProxy('https://2048game.com/');
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /text\/html/);
      const inspected = await (await fetch(inspectUrl('https://2048game.com/'), { headers: { Accept: 'application/json' } })).json();
      assert.equal(inspected.ok, true);
      assert.ok(inspected.compatibility.categories.includes('html5-game') || inspected.compatibility.categories.includes('javascript-application'), 'game page is classified as a JavaScript/HTML5 game application');
      assert.ok(inspected.compatibility.primary, 'compatibility primary category returned');
      console.log('  game classification: ' + inspected.compatibility.primary + ' (' + inspected.compatibility.status + ')');
    });

    await proxyCase('DuckDuckGo autocomplete suggestions endpoint', 'https://duckduckgo.com/', async () => {
      const res = await fetch(BASE + '/api/web?suggest=1&q=code%20maths');
      assert.equal(res.status, 200);
      assert.ok(res.headers.get('x-proxy-cache') === 'MISS' || res.headers.get('x-proxy-cache') === 'HIT');
      const data = await res.json();
      assert.equal(data.ok, true);
      assert.equal(data.query, 'code maths');
      assert.ok(Array.isArray(data.suggestions), 'suggestions is an array');
      assert.ok(data.suggestions.length > 0, 'DuckDuckGo returned at least one suggestion');
      assert.ok(data.suggestions.length <= 8, 'suggestions are bounded');
      console.log('  suggestions: ' + data.suggestions.join(' | '));
    });

    await proxyCase('WebGL page classification and inspection', 'https://get.webgl.org/', async () => {
      const res = await fetchProxy('https://get.webgl.org/');
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /text\/html/);
      const inspected = await (await fetch(inspectUrl('https://get.webgl.org/'), { headers: { Accept: 'application/json' } })).json();
      assert.equal(inspected.ok, true);
      assert.ok(inspected.compatibility && inspected.compatibility.primary, 'compatibility classification returned');
      assert.ok(inspected.compatibility.categories.includes('webgl-game') || inspected.compatibility.categories.includes('javascript-application') || inspected.compatibility.categories.includes('standard-html'), 'WebGL page is classified honestly');
      console.log('  webgl classification: ' + inspected.compatibility.primary + ' (' + inspected.compatibility.status + ') categories=' + inspected.compatibility.categories.join(','));
    });

    // ---------- Browser compatibility against real pages through the real backend ----------
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const uiErrors = [];
      page.on('pageerror', (error) => uiErrors.push(String(error && error.message || error)));
      await page.goto(BASE + '/proxy/', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.getElementById('statusText').textContent === 'Proxy online', null, { timeout: 10000 });

      async function browserCase(name, target, verify) {
        const destination = await probeDestination(target);
        summary.destinations.push({ name: 'browser: ' + name, target, ...destination });
        if (!destination.available) {
          summary.skipped.push({ name: 'browser: ' + name, reason: 'destination unavailable (' + destination.error + ')' });
          console.log('SKIP browser: ' + name + ' — destination unavailable (' + destination.error + ')');
          return;
        }
        try {
          await page.fill('#addressInput', target);
          await page.press('#addressInput', 'Enter');
          await page.waitForFunction(() => document.getElementById('frame').classList.contains('show') && document.getElementById('loader').classList.contains('hidden'), null, { timeout: 40000 });
          await page.waitForTimeout(1800);
          assert.equal(await page.locator('#proxyErrorCard').count(), 0, 'no proxy error card for ' + target);
          const frame = page.frames().find((candidate) => candidate.url().includes('/api/web?url=' + encodeURIComponent(target)));
          assert.ok(frame, 'proxied iframe frame exists for ' + target);
          const info = await verify(frame);
          summary.browser.push({ name, target, info });
          summary.passed.push('browser: ' + name);
          console.log('PASS browser: ' + name + ' — ' + JSON.stringify(info));
        } catch (error) {
          summary.failed.push({ name: 'browser: ' + name, error: String(error && error.message || error) });
          console.error('FAIL browser: ' + name + ' — ' + String(error && error.message || error));
        }
      }

      await browserCase('static example.com', 'https://example.com/', async (frame) => {
        const info = await frame.evaluate(() => ({
          title: document.title,
          bodyText: (document.body && document.body.innerText || '').slice(0, 200),
          shim: Boolean(window.__cmProxyShim),
          links: document.querySelectorAll('a').length
        }));
        assert.match(info.title, /Example Domain/i);
        assert.match(info.bodyText, /documentation examples/i);
        assert.equal(info.shim, true, 'shim runs inside the proxied page');
        assert.ok(info.links > 0);
        return info;
      });

      await browserCase('JavaScript-heavy Wikipedia', wikiTarget, async (frame) => {
        const info = await frame.evaluate(() => ({
          title: document.title,
          shim: Boolean(window.__cmProxyShim),
          links: document.querySelectorAll('a').length,
          images: document.images.length,
          stylesheets: document.querySelectorAll('link[rel="stylesheet"]').length,
          scripts: document.scripts.length,
          bodyTextLength: (document.body && document.body.innerText || '').length
        }));
        assert.match(info.title, /Web browser|Wikipedia/i);
        assert.equal(info.shim, true);
        assert.ok(info.links > 10, 'links render in the proxied page');
        assert.ok(info.bodyTextLength > 200, 'page text renders');
        return info;
      });

      // Archive.org: confirm the rendered page, report browser-console limitations separately from
      // proxy syntax errors, and verify Vite lazy chunks requested the upstream proxy route.
      if (summary.destinations.some((item) => item.name === 'Archive.org HTML, main bundle parse and Vite lazy chunk' && item.available)) {
        const archiveConsole = [];
        const archiveErrors = [];
        const onConsole = (msg) => { if (msg.type() === 'error') archiveConsole.push(msg.text()); };
        const onPageError = (err) => archiveErrors.push(String(err && err.message || err));
        page.on('console', onConsole);
        page.on('pageerror', onPageError);
        try {
          await page.fill('#addressInput', 'https://archive.org/');
          await page.press('#addressInput', 'Enter');
          await page.waitForFunction(() => document.getElementById('addressInput').value === 'https://archive.org/' && document.getElementById('frame').classList.contains('show') && document.getElementById('loader').classList.contains('hidden') && (document.getElementById('frame').getAttribute('src') || '').includes(encodeURIComponent('https://archive.org/')), null, { timeout: 60000 });
          await page.waitForTimeout(4000);
          const frame = page.frames().find((candidate) => candidate.url().includes('/api/web?url=' + encodeURIComponent('https://archive.org/')));
          assert.ok(frame, 'proxied Archive.org iframe exists');
          let info = null;
          for (let attempt = 0; attempt < 20; attempt++) {
            info = await frame.evaluate(() => ({
              title: document.title,
              bodyTextLength: (document.body && document.body.innerText || '').length,
              textPrefix: (document.body && document.body.innerText || '').trim().slice(0, 120),
              elements: document.querySelectorAll('*').length,
              bodyChildren: document.body ? document.body.children.length : 0,
              bodyTextContentLength: document.body ? document.body.textContent.length : 0,
              bodyHtmlPreview: document.body ? document.body.innerHTML.slice(0, 300) : '',
              shadowTextLength: (function () {
                let total = 0;
                let queue = [document.documentElement];
                while (queue.length) {
                  const el = queue.shift();
                  if (!el) continue;
                  if (el.shadowRoot) {
                    total += (el.shadowRoot.textContent || '').trim().length;
                    queue.push(...el.shadowRoot.children);
                  }
                  queue.push(...el.children);
                }
                return total;
              })(),
              shim: Boolean(window.__cmProxyShim),
              scripts: document.scripts.length,
              resources: performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => name.includes('/api/web?url=') || name.includes('offshoot_assets')).slice(0, 12)
            }));
            if (info.bodyTextLength > 50 || info.shadowTextLength > 50) break;
            await page.waitForTimeout(750);
          }
          assert.ok(info.bodyTextLength > 50 || info.shadowTextLength > 50, 'Archive.org page content renders');
          assert.equal(info.shim, true, 'Archive.org page runs the compatibility shim');
          const syntaxErrors = [...archiveErrors, ...archiveConsole].filter((text) => /Unexpected token|SyntaxError/i.test(text) && /offshoot_assets|main-/i.test(text));
          assert.equal(syntaxErrors.length, 0, 'no JavaScript syntax error in Archive.org main bundle: ' + syntaxErrors.join(' | '));
          const limitationConsole = [...new Set([...archiveErrors, ...archiveConsole].map((text) => String(text).slice(0, 220)))].slice(0, 8);
          console.log('INFO browser: Archive.org render — ' + JSON.stringify({ title: info.title, shadowTextLength: info.shadowTextLength, elements: info.elements, shim: info.shim, scripts: info.scripts, proxiedResources: info.resources.length }) + (limitationConsole.length ? ' · reported console/upstream limitations: ' + limitationConsole.join(' | ') : ' · no console errors reported'));
          summary.browser.push({ name: 'Archive.org render', target: 'https://archive.org/', info, consoleErrors: limitationConsole });
          summary.passed.push('browser: Archive.org render');
        } catch (error) {
          summary.failed.push({ name: 'browser: Archive.org render', error: String(error && error.message || error) });
          console.error('FAIL browser: Archive.org render — ' + String(error && error.message || error));
        } finally {
          page.off('console', onConsole);
          page.off('pageerror', onPageError);
        }
      }

      // Heavy ad-supported game pages (2048game.com, play2048.co) are checked through the HTTP
      // proxy/inspection section above. Their background ad scripts misbehave inside a sandboxed
      // iframe and can stall headless renderer evaluation, so they are not used as interactive
      // iframe fixtures. Controlled HTML5/WebGL/WebSocket/WebRTC fixtures are covered by the
      // reliability and browser suites.

      // WebGL capability is checked in the browser; get.webgl.org is inspected through the HTTP
      // proxy above. Loading get.webgl.org in headless Chromium can hang the renderer, so it is
      // not used as a browser iframe fixture.
      const webglCapability = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        try {
          const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
          return { available: Boolean(gl), renderer: gl ? String(gl.getParameter(gl.RENDERER) || '') : '' };
        } catch (error) { return { available: false, renderer: '', error: String(error && error.message || error) }; }
      });
      summary.browser.push({ name: 'WebGL capability (browser)', target: 'local canvas', info: webglCapability });
      console.log('INFO browser: WebGL capability — ' + JSON.stringify(webglCapability));

      assert.deepEqual(uiErrors, [], 'no uncaught proxy UI errors during live browser tests');
      await context.close();
    } finally {
      await browser.close();
    }
  } finally {
    try { server.kill(); } catch {}
  }

  console.log('\nLive website test summary:');
  console.log('  proxy + browser passed: ' + summary.passed.length);
  console.log('  skipped (destination unavailable): ' + summary.skipped.length);
  for (const skip of summary.skipped) console.log('    - ' + skip.name + ': ' + skip.reason);
  console.log('  failed: ' + summary.failed.length);
  for (const fail of summary.failed) console.log('    - ' + fail.name + ': ' + fail.error);
  if (summary.failed.length) process.exitCode = 1;
}

await main();
