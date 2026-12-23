// Captures main pages at four viewport sizes and checks horizontal overflow / console errors.
// Usage: node scripts/ui-screenshots.mjs http://127.0.0.1:8790 .tmp-shots
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const BASE = (process.argv[2] || 'http://127.0.0.1:8790').replace(/\/$/, '');
const OUT = path.resolve(process.argv[3] || '.tmp-shots');
mkdirSync(OUT, { recursive: true });
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SIZES = [
  ['desktop', 1920, 1080, false],
  ['laptop', 1366, 900, false],
  ['tablet', 768, 1024, true],
  ['mobile', 390, 844, true]
];
const PAGES = [
  { id: 'hub', url: BASE + '/', wait: 2600, auth: true },
  { id: 'koma', url: BASE + '/games/koma/', wait: 7000 },
  { id: 'anix', url: BASE + '/games/anix/', wait: 7000 },
  { id: 'anix-drive', url: BASE + '/games/anix/', wait: 5000, after: `document.querySelector('.nav-item[data-view="drive"]')?.click(); await new Promise(r=>setTimeout(r,500));` },
  { id: 'mine', url: BASE + '/games/mine/', wait: 2000 },
  { id: 'proxy', url: BASE + '/proxy/', wait: 2500 }
];
const port = 9400 + Math.floor(Math.random() * 100);
const profile = mkdtempSync(path.join(tmpdir(), 'cm-shots-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-popup-blocking', '--enable-unsafe-swiftshader',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'
], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stub = `
const listeners = new Set();
export const AUTH_WORKER_URL = 'stub';
export const isWorkerConfigured = () => true;
export const onAuthStateChange = cb => { listeners.add(cb); cb('tester'); return () => listeners.delete(cb); };
export const initAuth = async () => { listeners.forEach(cb => cb('tester')); return 'tester'; };
export const loginWithWorker = async () => 'tester';
export const logoutWorker = async () => {};
`;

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

const report = [];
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
    if (msg.method === 'Fetch.requestPaused') {
      ws.send(JSON.stringify({ id: ++id, method: 'Fetch.fulfillRequest', params: {
        requestId: msg.params.requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }, { name: 'Cache-Control', value: 'no-store' }],
        body: Buffer.from(stub).toString('base64')
      } }));
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  const only = (process.env.ONLY_PAGES || '').split(',').map(s => s.trim()).filter(Boolean);
  for (const [sizeName, width, height, mobile] of SIZES) {
    for (const page of PAGES.filter(p => !only.length || only.includes(p.id))) {
      errors.length = 0; failed.length = 0;
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
      if (page.auth) {
        await send('Fetch.enable', { patterns: [{ urlPattern: '*auth.js*', requestStage: 'Request' }] });
      } else {
        await send('Fetch.disable').catch(() => {});
      }
      await send('Page.navigate', { url: 'about:blank' });
      await sleep(120);
      await send('Page.navigate', { url: page.url });
      await sleep(page.wait);
      if (page.after) {
        await send('Runtime.evaluate', { expression: `(async()=>{${page.after}})()`, awaitPromise: true }).catch(() => {});
        await sleep(500);
      }
      const metrics = await send('Runtime.evaluate', { expression: `(()=>{
        const de=document.documentElement;
        const over=[...document.querySelectorAll('body *')].filter(el=>{
          const r=el.getBoundingClientRect();
          if(r.width<=0||r.height<=0)return false;
          const st=getComputedStyle(el);
          if(st.position==='fixed'||st.visibility==='hidden'||st.display==='none')return false;
          return r.right>window.innerWidth+2||r.left<-2;
        }).slice(0,6).map(el=>el.tagName.toLowerCase()+'.'+String(el.className||'').split(' ').slice(0,2).join('.'));
        return {scrollWidth:de.scrollWidth,innerWidth:window.innerWidth,overflow:de.scrollWidth>window.innerWidth+2,offenders:over,title:document.title};
      })()`, returnByValue: true });
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const file = `${page.id}-${sizeName}.png`;
      writeFileSync(path.join(OUT, file), Buffer.from(shot.data, 'base64'));
      const m = metrics.result?.value || {};
      report.push({ page: page.id, size: sizeName, file, overflow: m.overflow, scrollWidth: m.scrollWidth, innerWidth: m.innerWidth, offenders: m.offenders, errors: [...new Set(errors)].slice(0, 3), failed: [...new Set(failed)].slice(0, 3) });
    }
  }
  console.log(JSON.stringify(report, null, 2));
  const bad = report.filter(r => r.overflow || r.errors.length || r.failed.length);
  if (bad.length) { console.error('UI CHECK ISSUES:', bad.length); code = 1; }
  else console.log('UI CHECK PASSED: no horizontal overflow or console errors.');
  ws.close();
} catch (error) {
  console.error('UI CHECK ERROR:', error.message);
  code = 1;
} finally {
  try { chrome.kill(); } catch {}
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(code);
}
