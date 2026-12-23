// Real-browser check for the proxy page: syntax, health, address bar, search,
// navigation, back/forward and mobile layout.
// Usage: node scripts/proxy-controls-check.mjs [pageUrl] [mobileScreenshot]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PAGE_URL = process.argv[2] || 'http://127.0.0.1:5500/proxy/';
const SHOT = process.argv[3] || '';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = 9600 + Math.floor(Math.random() * 100);
const profile = mkdtempSync(path.join(tmpdir(), 'cm-proxy-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-popup-blocking',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'
], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function pageWs() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const page = list.find(t => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(150);
  }
  throw new Error('Chrome did not start.');
}
let code = 0;
try {
  const ws = new WebSocket(await pageWs());
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  const errors = [];
  const failed = [];
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    if (msg.method === 'Network.loadingFailed' && !/ERR_ABORTED/.test(msg.params.errorText || '')) failed.push(msg.params.errorText);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  const evaluate = async (expression, awaitPromise = false) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: PAGE_URL });
  await sleep(3200);

  const health = await evaluate(`({status:document.getElementById('statusText')?.textContent,note:document.getElementById('homeNote')?.textContent,quick:document.getElementById('quickRow')?.children.length,cards:document.getElementById('homeCards')?.children.length})`);

  const submitAddress = async (value) => evaluate(`(()=>{const i=document.getElementById('addressInput');i.value=${JSON.stringify(value)};document.getElementById('omniboxForm').requestSubmit();return true})()`);
  const state = () => evaluate(`({address:document.getElementById('addressInput').value,frame:document.getElementById('frame').getAttribute('src')||'',back:document.getElementById('backBtn').disabled,forward:document.getElementById('forwardBtn').disabled,homeVisible:!document.getElementById('stage').classList.contains('hidden'),frameVisible:document.getElementById('frame').classList.contains('show'),loaderVisible:!document.getElementById('loader').classList.contains('hidden'),error:!!document.getElementById('proxyErrorCard'),errorText:document.getElementById('proxyErrorCard')?.innerText?.slice(0,160)||''})`);

  // 1. Address bar -> real URL.
  await submitAddress('https://example.com/');
  await sleep(3500);
  const afterUrl = await state();

  // 2. Address bar -> search query.
  await submitAddress('science quiz');
  await sleep(800);
  const afterSearch = await state();

  // 3. Back button returns to example.com.
  await evaluate(`document.getElementById('backBtn').click()`);
  await sleep(2500);
  const afterBack = await state();

  // 4. Forward returns to search.
  await evaluate(`document.getElementById('forwardBtn').click()`);
  await sleep(800);
  const afterForward = await state();

  // 5. Start page button.
  await evaluate(`document.getElementById('homeBtn').click()`);
  await sleep(300);
  const afterHome = await state();

  // 6. Mobile layout.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(400);
  const mobile = await evaluate(`(()=>{const de=document.documentElement;const input=document.getElementById('addressInput').getBoundingClientRect();const go=document.getElementById('goBtn').getBoundingClientRect();const header=document.querySelector('.topbar').getBoundingClientRect();const quick=document.getElementById('quickRow').getBoundingClientRect();return {overflow:de.scrollWidth>innerWidth+2,scrollWidth:de.scrollWidth,innerWidth,addressWidth:Math.round(input.width),goVisible:go.width>0&&go.height>0&&go.right<=innerWidth,topbarWidth:Math.round(header.width),quickTop:Math.round(quick.top),quickBottom:Math.round(quick.bottom),viewportTop:Math.round(document.getElementById('viewport').getBoundingClientRect().top)};})()`);
  if (SHOT) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
    console.log('SCREENSHOT:', SHOT);
  }

  const decodedSearchFrame = decodeURIComponent(afterSearch.frame);
  const checks = {
    noSyntaxOrRuntimeErrors: errors.length === 0,
    proxyBackendOnline: health.status === 'Proxy online',
    addressLoadedExample: /example\.com/.test(afterUrl.address) && /\/api\/web\?url=/.test(afterUrl.frame) && /example\.com/.test(afterUrl.frame) && afterUrl.back === true && afterUrl.forward === true,
    searchResolvedToDuckDuckGo: /duckduckgo\.com\/html\/\?q=science%20quiz/.test(decodedSearchFrame) && /duckduckgo\.com/.test(afterSearch.address) && afterSearch.back === false && afterSearch.forward === true,
    backRestoredExample: /example\.com/.test(afterBack.frame) && afterBack.back === true && afterBack.forward === false,
    forwardRestoredSearch: /duckduckgo\.com/.test(afterForward.frame) && afterForward.back === false && afterForward.forward === true,
    homeButtonReset: afterHome.homeVisible && !afterHome.frameVisible && afterHome.address === '',
    mobileNoOverflow: mobile.overflow === false && mobile.addressWidth > 150 && mobile.goVisible === true && mobile.viewportTop >= mobile.quickBottom - 1
  };
  console.log(JSON.stringify({ health, afterUrl, afterSearch, afterBack, afterForward, afterHome, mobile, checks, errors, failed }, null, 2));
  const bad = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
  if (bad.length) { console.error('PROXY CONTROLS CHECK FAILED:', bad.join(', ')); code = 1; }
  else console.log('PROXY CONTROLS CHECK PASSED');
  ws.close();
} catch (error) {
  console.error('PROXY CONTROLS CHECK ERROR:', error.message);
  code = 1;
} finally {
  try { chrome.kill(); } catch {}
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(code);
}
