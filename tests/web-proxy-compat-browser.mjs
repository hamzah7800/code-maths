// Web Proxy 13.2 real-browser compatibility tests.
// Runs Chromium against a local proxy server (default) or a deployed base URL (--base):
// - Native Browser Mode UI: clearly labelled "not proxied" and opens the real URL in a new tab.
// - YouTube watch page: consent handling, player metadata, real video playback.
// - CrazyGames Hangman: game iframe, canvas rendering and playable interaction.
// - GeForce NOW: honest sandbox capability diagnostics and recorded failures.
// Screenshots, failed requests and console errors are written to test-results/compat.
// Usage: node tests/web-proxy-compat-browser.mjs [--base https://site.example] [--port 8793]

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argValue(name, fallback) {
  const index = args.indexOf(name);
  return index !== -1 && args[index + 1] ? args[index + 1] : fallback;
}
const OUT_DIR = path.resolve(ROOT, argValue('--out-dir', 'test-results/compat'));
fs.mkdirSync(OUT_DIR, { recursive: true });
const LIVE_BASE = argValue('--base', '').replace(/\/+$/, '');
const PORT = Number(argValue('--port', process.env.WEB_PROXY_COMPAT_PORT || '8793'));
let BASE = LIVE_BASE || `http://127.0.0.1:${PORT}`;

let server = null;
let serverLog = '';
async function waitForHealth() {
  const deadline = Date.now() + 25000;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/api/web?health=1', { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const data = await res.json();
        if (data && data.ok) return data;
      } else lastError = 'HTTP ' + res.status;
    } catch (error) { lastError = String(error && error.message || error); }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Proxy health check failed at ' + BASE + ': ' + lastError + (serverLog ? ' · server log: ' + serverLog.slice(-500) : ''));
}

function uniquePush(list, value, max = 30) {
  const text = String(value || '').slice(0, 300);
  if (text && !list.includes(text) && list.length < max) list.push(text);
}

function trackPage(page) {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  page.on('console', (msg) => { if (msg.type() === 'error') uniquePush(consoleErrors, msg.text()); });
  page.on('pageerror', (error) => uniquePush(pageErrors, (error && error.message) || error));
  page.on('requestfailed', (req) => uniquePush(failedRequests, (req.failure()?.errorText || 'failed') + ' ' + req.url()));
  page.on('response', (res) => { if (res.status() >= 400) uniquePush(failedRequests, 'HTTP ' + res.status() + ' ' + res.url()); });
  return { consoleErrors, pageErrors, failedRequests };
}

function findProxyFrame(page, hostFragment) {
  return page.frames().find((f) => f !== page.mainFrame() && f.url().includes('/api/web') && f.url().includes(hostFragment));
}

async function openProxyTarget(context, target, viewport = { width: 1365, height: 900 }) {
  const page = await context.newPage();
  await page.setViewportSize(viewport);
  const logs = trackPage(page);
  await page.goto(BASE + '/proxy/?url=' + encodeURIComponent(target), { waitUntil: 'commit', timeout: 20000 }).catch(() => {});
  return { page, logs };
}

const report = {
  capturedAt: new Date().toISOString(),
  base: BASE,
  health: null,
  nativeMode: null,
  youtube: null,
  crazyGames: null,
  geForceNow: null
};

const failures = [];
let browser;
try {
  if (!LIVE_BASE) {
    server = spawn(process.execPath, ['proxy-server.mjs'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    server.stdout.on('data', (chunk) => { serverLog += String(chunk); });
    server.stderr.on('data', (chunk) => { serverLog += String(chunk); });
  }
  const health = await waitForHealth();
  report.health = { version: health.version, policy: health.policy ? health.policy.mode : '', realtime: health.realtime || null, turnConfigured: Boolean(health.turnConfigured || health.ice?.turn?.configured), ice: health.ice || null };
  console.log('Compatibility target: ' + BASE + ' · proxy v' + health.version + (LIVE_BASE ? ' (live)' : ' (local)'));

  browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required']
  });

  // ---------- Native Browser Mode UI ----------
  {
    const context = await browser.newContext({ viewport: { width: 1365, height: 900 } });
    const page = await context.newPage();
    const logs = trackPage(page);
    await page.goto(BASE + '/proxy/', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForFunction(() => document.getElementById('statusText')?.textContent === 'Proxy online', null, { timeout: 15000 });
    await page.click('#modeNativeBtn');
    await page.waitForSelector('#nativePanel:not(.hidden)');
    const ui = await page.evaluate(() => ({
      nativePressed: document.getElementById('modeNativeBtn').getAttribute('aria-pressed'),
      proxyPressed: document.getElementById('modeProxyBtn').getAttribute('aria-pressed'),
      status: document.getElementById('statusText').textContent,
      panelText: document.getElementById('nativePanel').innerText.replace(/\s+/g, ' '),
      secureClass: document.getElementById('securePill').className,
      secureText: document.getElementById('securePill').innerText,
      secureTitle: document.getElementById('securePill').title,
      frameSrc: document.getElementById('frame').getAttribute('src'),
      savedMode: (() => { try { return JSON.parse(localStorage.getItem('cm.proxy.settings.v1') || '{}').browseMode; } catch (e) { return ''; } })()
    }));
    assert.equal(ui.nativePressed, 'true', 'Native button is selected');
    assert.equal(ui.proxyPressed, 'false', 'Proxy button is not selected in Native mode');
    assert.match(ui.status, /not proxied/i, 'status says Native mode is not proxied');
    assert.match(ui.panelText, /not proxied/i, 'Native panel says it is not proxied');
    assert.match(ui.panelText, /WebRTC/i, 'Native panel explains browser capabilities');
    assert.match(ui.secureText, /Direct/i, 'address pill says Direct');
    assert.match(ui.secureClass, /\bdirect\b/, 'address pill uses the direct class');
    assert.match(ui.secureTitle, /not proxied/i, 'address pill title says not proxied');
    assert.equal(ui.frameSrc, 'about:blank', 'proxy iframe is cleared in Native mode');
    assert.equal(ui.savedMode, 'native', 'Native mode is saved');

    await page.fill('#addressInput', 'https://example.com/');
    const popupPromise = context.waitForEvent('page', { timeout: 8000 });
    await page.press('#addressInput', 'Enter');
    const popup = await popupPromise;
    await popup.waitForLoadState('commit', { timeout: 8000 }).catch(() => {});
    const popupUrl = popup.url();
    assert.ok(/^https:\/\/example\.com\//.test(popupUrl), 'Native mode opens the real upstream URL directly: ' + popupUrl);
    assert.equal(popupUrl.includes('/api/web'), false, 'Native mode tab is not routed through the proxy');
    await popup.close().catch(() => {});
    await page.waitForFunction((u) => document.getElementById('nativeTarget')?.textContent === u, 'https://example.com/', { timeout: 5000 });
    const panelAfter = await page.evaluate(() => ({
      target: document.getElementById('nativeTarget').textContent,
      openDisabled: document.getElementById('nativeOpenBtn').disabled
    }));
    assert.equal(panelAfter.target, 'https://example.com/');
    assert.equal(panelAfter.openDisabled, false);
    await page.screenshot({ path: path.join(OUT_DIR, 'native-browser-mode.png') });

    // Proxy Mode must restore proxying and hide the native panel.
    await page.click('#modeProxyBtn');
    await page.waitForFunction(() => document.getElementById('nativePanel').classList.contains('hidden'), null, { timeout: 5000 });
    await page.waitForFunction(() => (document.getElementById('frame').getAttribute('src') || '').includes('/api/web?url=https%3A%2F%2Fexample.com%2F'), null, { timeout: 8000 });
    const proxyState = await page.evaluate(() => ({
      proxyPressed: document.getElementById('modeProxyBtn').getAttribute('aria-pressed'),
      nativePressed: document.getElementById('modeNativeBtn').getAttribute('aria-pressed'),
      frameSrc: document.getElementById('frame').getAttribute('src') || '',
      panelHidden: document.getElementById('nativePanel').classList.contains('hidden')
    }));
    assert.equal(proxyState.proxyPressed, 'true');
    assert.equal(proxyState.nativePressed, 'false');
    assert.equal(proxyState.panelHidden, true);
    assert.ok(proxyState.frameSrc.includes('/api/web?url=https%3A%2F%2Fexample.com%2F'), 'Proxy Mode loads through /api/web');
    report.nativeMode = { ok: true, ui, popupUrl, panelAfter, proxyState, ...logs };
    console.log('PASS Native Browser Mode UI and direct fallback');
    await context.close();
  }

  // ---------- YouTube watch page ----------
  {
    const context = await browser.newContext({ viewport: { width: 1365, height: 900 } });
    const { page, logs } = await openProxyTarget(context, 'https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    await page.waitForTimeout(10000);
    let frame = findProxyFrame(page, 'youtube.com');
    let consentHandled = false;
    if (frame) {
      try {
        const reject = frame.locator('button', { hasText: /Reject all/i }).first();
        if (await reject.count() && await reject.isVisible().catch(() => false)) {
          await reject.click({ timeout: 5000 });
          consentHandled = true;
          await page.waitForTimeout(6000);
        }
      } catch (error) { uniquePush(logs.consoleErrors, 'consent-click: ' + error.message); }
      frame = findProxyFrame(page, 'youtube.com');
    }
    let videoState = null;
    try {
      if (frame) {
        await frame.waitForFunction(() => { const v = document.querySelector('video'); return Boolean(v && v.readyState >= 2 && v.videoWidth > 0); }, null, { timeout: 25000 });
        await page.waitForTimeout(5000);
        const readVideo = () => frame.evaluate(() => {
          const v = document.querySelector('video');
          return v ? {
            readyState: v.readyState, paused: v.paused, currentTime: v.currentTime, duration: v.duration,
            videoWidth: v.videoWidth, videoHeight: v.videoHeight, error: v.error ? v.error.message : '',
            src: (v.currentSrc || '').slice(0, 120)
          } : null;
        });
        videoState = await readVideo();
        if (videoState && videoState.paused) {
          const playBtn = frame.locator('.ytp-large-play-button, .ytp-play-button').first();
          if (await playBtn.count() && await playBtn.isVisible().catch(() => false)) await playBtn.click({ timeout: 4000 }).catch(() => {});
          else await frame.locator('video').first().click({ force: true, timeout: 4000 }).catch(() => {});
          await page.waitForTimeout(5000);
          videoState = await readVideo();
        }
        const meta = await frame.evaluate(() => ({
          title: document.title,
          h1: (document.querySelector('h1.ytd-watch-metadata, h1.title') || {}).innerText || '',
          bodyText: (document.body && document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
          player: Boolean(document.querySelector('#movie_player, .html5-video-player')),
          consentVisible: Boolean(Array.from(document.querySelectorAll('button')).find((b) => /Reject all/i.test(b.innerText || '') && b.offsetParent !== null))
        }));
        report.youtube = {
          tested: true, url: page.url(), title: meta.title, h1: meta.h1, bodySnippet: meta.bodyText,
          player: meta.player, consentHandled, consentVisible: meta.consentVisible, video: videoState,
          works: Boolean(videoState && videoState.readyState >= 2 && videoState.videoWidth > 0 && !videoState.paused && videoState.currentTime > 0),
          screenshot: path.relative(ROOT, path.join(OUT_DIR, 'youtube-watch.png')).replace(/\\/g, '/'), ...logs
        };
        await page.screenshot({ path: path.join(OUT_DIR, 'youtube-watch.png') });
        assert.ok(meta.title.includes('Big Buck Bunny') || meta.h1.includes('Big Buck Bunny'), 'YouTube watch page title rendered: ' + meta.title + ' / ' + meta.h1);
        assert.ok(videoState, 'YouTube video element exists');
        assert.ok(videoState.readyState >= 2 && videoState.videoWidth > 0, 'YouTube video metadata and frames loaded: ' + JSON.stringify(videoState));
        assert.ok(!videoState.paused && videoState.currentTime > 0, 'YouTube video is actually playing: ' + JSON.stringify(videoState));
      }
    } catch (error) {
      let failInfo = {};
      try {
        const f = findProxyFrame(page, 'youtube.com');
        if (f) failInfo = await f.evaluate(() => ({ title: document.title, bodySnippet: (document.body && document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400) }));
      } catch {}
      report.youtube = { tested: true, works: false, url: page.url(), consentHandled, video: videoState, error: error.message, ...failInfo, ...logs };
      failures.push('YouTube: ' + error.message);
      console.error('FAIL YouTube — ' + error.message + (failInfo.title ? ' · page title: ' + failInfo.title : ''));
      await page.screenshot({ path: path.join(OUT_DIR, 'youtube-watch.png') }).catch(() => {});
    }
    if (report.youtube && report.youtube.works) console.log('PASS YouTube watch page loads and playback advances (t=' + (videoState && videoState.currentTime).toFixed(2) + 's, ' + (videoState && videoState.videoWidth) + 'x' + (videoState && videoState.videoHeight) + ')');
    await context.close();
  }

  // ---------- CrazyGames Hangman ----------
  {
    const context = await browser.newContext({ viewport: { width: 1365, height: 900 } });
    const { page, logs } = await openProxyTarget(context, 'https://www.crazygames.com/game/hangman-cfc');
    await page.waitForTimeout(10000);
    const proxyFrame = findProxyFrame(page, 'crazygames.com');
    if (proxyFrame) {
      await proxyFrame.evaluate(() => {
        const t = Array.from(document.querySelectorAll('a, button')).find((el) => /continue without disabling/i.test(el.innerText || ''));
        if (t) t.click();
      }).catch(() => {});
    }
    let game;
    for (let i = 0; i < 16 && !game; i++) {
      await page.waitForTimeout(1500);
      game = page.frames().find((f) => f.url().includes('hangman-cfc.game-files.crazygames.com') && !f.url().includes('up-aps') && f.url().includes('hangman-cfc%2F2'));
    }
    try {
      assert.ok(game, 'CrazyGames game iframe loaded: ' + page.frames().map((f) => f.url().slice(0, 140)).join(' | '));
      await page.waitForTimeout(3500);
      const canvas = game.locator('canvas').first();
      assert.ok(await canvas.count(), 'game canvas exists');
      const box = await canvas.boundingBox();
      assert.ok(box && box.width > 100 && box.height > 100, 'game canvas has a rendered size: ' + JSON.stringify(box));
      const before = await page.screenshot();
      for (let i = 0; i < 4; i++) {
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForTimeout(1100);
      }
      const clicks = [[0.045, 0.75], [0.11, 0.75], [0.21, 0.75], [0.30, 0.75], [0.36, 0.75], [0.055, 0.75], [0.155, 0.66]];
      for (const [fx, fy] of clicks) {
        await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
        await page.waitForTimeout(450);
      }
      await page.waitForTimeout(1200);
      const after = await page.screenshot();
      fs.writeFileSync(path.join(OUT_DIR, 'crazygames-before.png'), before);
      fs.writeFileSync(path.join(OUT_DIR, 'crazygames-playable.png'), after);
      const spriteInfo = await game.evaluate(() => ({
        title: document.title,
        canvases: Array.from(document.querySelectorAll('canvas')).map((c) => ({ width: c.width, height: c.height })),
        bodyText: (document.body && document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 200)
      }));
      const changed = Buffer.compare(before, after) !== 0;
      report.crazyGames = {
        tested: true, works: true, gameFrame: game.url().slice(0, 300), canvasBox: box, spriteInfo,
        screenshotBefore: path.relative(ROOT, path.join(OUT_DIR, 'crazygames-before.png')).replace(/\\/g, '/'),
        screenshot: path.relative(ROOT, path.join(OUT_DIR, 'crazygames-playable.png')).replace(/\\/g, '/'),
        screenChangedAfterClicks: changed, clicksSent: 4 + clicks.length, ...logs
      };
      assert.equal(changed, true, 'canvas game state changed after real mouse clicks (splash/tutorial and letter guesses)');
    } catch (error) {
      report.crazyGames = { tested: true, works: false, gameFrame: game ? game.url() : '', error: error.message, ...logs };
      failures.push('CrazyGames: ' + error.message);
      console.error('FAIL CrazyGames — ' + error.message);
      await page.screenshot({ path: path.join(OUT_DIR, 'crazygames-playable.png') }).catch(() => {});
    }
    if (report.crazyGames && report.crazyGames.works) console.log('PASS CrazyGames Hangman loads and responds to playable mouse interaction (' + report.crazyGames.spriteInfo.canvases.length + ' canvas)');
    await context.close();
  }

  // ---------- GeForce NOW diagnostics (honest unsupported report) ----------
  {
    const context = await browser.newContext({ viewport: { width: 1365, height: 900 } });
    const { page, logs } = await openProxyTarget(context, 'https://play.geforcenow.com/');
    await page.waitForTimeout(12000);
    const frame = findProxyFrame(page, 'geforcenow.com');
    const parentState = await page.evaluate(() => ({
      bodyText: (document.body && document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 500),
      errorCard: Boolean(document.querySelector('.error-card, .frame-error')),
      hasNativePanel: Boolean(document.getElementById('nativePanel')),
      status: document.getElementById('statusText')?.textContent || ''
    }));
    let diag = null;
    if (frame) {
      diag = await frame.evaluate(async () => {
        const out = {
          title: document.title,
          bodyText: (document.body && document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 500),
          readyState: document.readyState,
          origin: window.origin,
          isSecureContext: Boolean(window.isSecureContext),
          hasRTCPeerConnection: typeof RTCPeerConnection === 'function',
          hasWebSocket: typeof WebSocket === 'function',
          hasWebTransport: typeof WebTransport === 'function',
          serviceWorkerType: typeof navigator.serviceWorker,
          hasMediaSource: typeof window.MediaSource === 'function',
          hasWebAssembly: typeof WebAssembly === 'object',
          hasGamepad: typeof navigator.getGamepads === 'function',
          cookiesEnabled: Boolean(navigator.cookieEnabled),
          localStorage: null, sessionStorage: null, indexedDB: null, serviceWorker: null, eme: {}
        };
        try { localStorage.setItem('cm-probe', '1'); out.localStorage = localStorage.getItem('cm-probe') === '1' ? 'works' : 'failed'; } catch (e) { out.localStorage = e.name + ': ' + e.message; }
        try { sessionStorage.setItem('cm-probe', '1'); out.sessionStorage = sessionStorage.getItem('cm-probe') === '1' ? 'works' : 'failed'; } catch (e) { out.sessionStorage = e.name + ': ' + e.message; }
        out.indexedDB = await new Promise((resolve) => {
          try {
            const req = indexedDB.open('cm-geforce-probe', 1);
            req.onerror = () => resolve('error: ' + (req.error && req.error.name));
            req.onblocked = () => resolve('blocked');
            req.onsuccess = () => { try { req.result.close(); } catch (e) {} resolve('works'); };
            setTimeout(() => resolve('timeout'), 3000);
          } catch (e) { resolve(e.name + ': ' + e.message); }
        });
        try { await navigator.serviceWorker.register('/sw-probe.js'); out.serviceWorker = 'registered'; }
        catch (e) { out.serviceWorker = e.name + ': ' + e.message; }
        for (const keySystem of ['org.w3.clearkey', 'com.widevine.alpha']) {
          try {
            const access = await navigator.requestMediaKeySystemAccess(keySystem, [{ initDataTypes: ['keyids'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }]);
            out.eme[keySystem] = access.keySystem === keySystem ? 'available' : 'unexpected';
          } catch (e) { out.eme[keySystem] = (e && e.name || 'Error') + ': ' + (e && e.message || ''); }
        }
        return out;
      });
    }
    await page.screenshot({ path: path.join(OUT_DIR, 'geforce-now-proxy.png') });
    report.geForceNow = {
      tested: true,
      works: false,
      proxyFrameFound: Boolean(frame),
      proxyUrl: frame ? frame.url().slice(0, 300) : '',
      parentState,
      diagnostics: diag,
      limitations: diag ? [
        'Sandboxed proxy page has an opaque origin (' + String(diag.origin) + ') and is not a secure context: ' + String(diag.isSecureContext) + '.',
        'IndexedDB: ' + String(diag.indexedDB),
        'Service worker: ' + String(diag.serviceWorker),
        'EME ClearKey: ' + String(diag.eme && diag.eme['org.w3.clearkey']) + ' · Widevine: ' + String(diag.eme && diag.eme['com.widevine.alpha']),
        'GeForce NOW needs its original origin, secure context, account login, IndexedDB, service workers, WebRTC/TURN media and native browser DRM; use Native Browser Mode at the official site.'
      ] : ['The GeForce NOW page did not load inside the proxy; use Native Browser Mode at https://play.geforcenow.com/.'],
      screenshot: path.relative(ROOT, path.join(OUT_DIR, 'geforce-now-proxy.png')).replace(/\\/g, '/'),
      ...logs
    };
    assert.ok(diag || parentState.bodyText, 'GeForce NOW diagnostic captured either iframe capabilities or the parent error state');
    if (diag) {
      assert.ok(diag.indexedDB === 'works' ? true : /SecurityError|opaque|blocked|error/i.test(diag.indexedDB), 'IndexedDB diagnostic recorded: ' + diag.indexedDB);
      assert.ok(diag.serviceWorker !== 'registered', 'Service worker cannot be claimed as available in the sandbox: ' + diag.serviceWorker);
    }
    console.log('PASS GeForce NOW diagnostics recorded (not claimed playable; origin=' + (diag ? diag.origin : 'no iframe') + ', IndexedDB=' + (diag ? diag.indexedDB : 'n/a') + ', SW=' + (diag ? diag.serviceWorker : 'n/a') + ')');
    await context.close();
  }

  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
  if (failures.length) throw new Error('Compatibility checks failed: ' + failures.join(' | '));
  console.log('Web Proxy 13.2 real-browser compatibility tests passed. Report: ' + path.relative(ROOT, path.join(OUT_DIR, 'report.json')));
} catch (error) {
  try { fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2)); } catch {}
  console.error('Compatibility browser test failed:', (error && error.stack) || error);
  if (serverLog) console.error('--- server log ---\n' + serverLog.slice(-1500));
  process.exitCode = 1;
} finally {
  try { if (browser) await browser.close(); } catch {}
  try { if (server) server.kill(); } catch {}
}
