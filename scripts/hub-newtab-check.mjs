// Real-browser check for the hub: unlock with a stubbed auth module, then verify
// every game opens in one new tab and duplicate clicks do not open two tabs.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL_TO_TEST = process.argv[2] || 'http://127.0.0.1:8790/';
const port = 9800 + Math.floor(Math.random() * 100);
const profile = mkdtempSync(path.join(tmpdir(), 'cm-hub-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-popup-blocking',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1366,900', 'about:blank'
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
async function listTargets() {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  return (await res.json()).filter(t => t.type === 'page');
}

let code = 0;
try {
  const ws = new WebSocket(await pageWs());
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  const consoleErrors = [];
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') consoleErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    if (msg.method === 'Fetch.requestPaused') {
      const body = Buffer.from(stub).toString('base64');
      ws.send(JSON.stringify({ id: ++id, method: 'Fetch.fulfillRequest', params: {
        requestId: msg.params.requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }, { name: 'Cache-Control', value: 'no-store' }],
        body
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
  await send('Fetch.enable', { patterns: [{ urlPattern: '*auth.js*', requestStage: 'Request' }] });
  await send('Page.navigate', { url: URL_TO_TEST });
  await sleep(2500);
  const unlocked = await send('Runtime.evaluate', { expression: 'document.body.classList.contains("unlocked") && !document.getElementById("gameSection").hidden && document.querySelectorAll(".game-card").length', returnByValue: true });
  const cardCount = Number(unlocked.result?.value) || 0;
  if (!cardCount) throw new Error('Hub did not unlock or no game cards rendered: ' + JSON.stringify(unlocked.result?.value));

  // Count real window.open calls so a browser/platform extra tab is not mistaken for a hub bug.
  await send('Runtime.evaluate', { expression: `(()=>{window.__cmOpenCalls=[];const orig=window.open;window.open=function(...args){window.__cmOpenCalls.push({url:String(args[0]||''),stack:String(new Error().stack||'').split('\\n').slice(1,4).join(' | ')});return orig.apply(this,args)}})()` });
  const runClick = async (search, selector) => {
    const before = await send('Runtime.evaluate', { expression: 'window.__cmOpenCalls.length', returnByValue: true });
    const expression = `(async()=>{
      const box=document.getElementById('searchBox');
      box.value=${JSON.stringify(search)};
      box.dispatchEvent(new Event('input',{bubbles:true}));
      await new Promise(r=>setTimeout(r,250));
      const card=${selector};
      if(!card)return {found:false};
      card.click();
      card.click();
      return {found:true,name:card.querySelector('h3')?.textContent||''};
    })()`;
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    await sleep(900);
    const after = await send('Runtime.evaluate', { expression: 'window.__cmOpenCalls.length', returnByValue: true });
    const calls = Number(after.result?.value || 0) - Number(before.result?.value || 0);
    return { ...(result.result?.value || {}), openCalls: calls };
  };

  const baseline = (await listTargets()).length;
  const localInfo = await runClick('2048', `[...document.querySelectorAll('.game-card')].find(c=>c.dataset.id==='2048')`);
  const afterLocal = await listTargets();
  const localTabs = afterLocal.filter(t => /\/games\/2048\//.test(t.url));
  const externalInfo = await runClick('Subway Surfers', `[...document.querySelectorAll('.game-card')].find(c=>c.dataset.id==='subway-surfers')`);
  const afterExternal = await listTargets();
  const externalTabs = afterExternal.filter(t => /poki\.com\/en\/g\/subway-surfers/.test(t.url));
  const appInfo = await runClick('Koma', `[...document.querySelectorAll('.feature-card')].find(c=>c.dataset.appId==='koma')`);
  const afterApp = await listTargets();
  const appTabs = afterApp.filter(t => /\/games\/koma\//.test(t.url));
  // Netlify injects a platform "Powered by Netlify" iframe badge on its hosted pages.
  // Exclude only that known badge; any hub or player iframe still fails the check.
  const dom = await send('Runtime.evaluate', { expression: `(()=>{const frames=[...document.querySelectorAll('iframe')].filter(f=>f.id!=='nl-badge-frame');return {href:location.href,title:document.title,iframes:frames.length,iframeSrcs:frames.map(f=>f.src).slice(0,3),platformBadges:document.querySelectorAll('iframe#nl-badge-frame').length,newTabButtons:[...document.querySelectorAll('a,button')].filter(e=>/new tab|open full page/i.test(e.textContent||'')).length}})()`, returnByValue: true });
  const values = dom.result?.value || {};
  const report = {
    cardCount,
    baseline,
    local: { found: localInfo?.found, name: localInfo?.name, tabsOpened: localTabs.length, openCalls: localInfo?.openCalls },
    external: { found: externalInfo?.found, name: externalInfo?.name, tabsOpened: externalTabs.length, openCalls: externalInfo?.openCalls },
    app: { found: appInfo?.found, tabsOpened: appTabs.length, openCalls: appInfo?.openCalls, urls: appTabs.map(t => t.url) },
    iframes: values.iframes,
    iframeSrcs: values.iframeSrcs,
    netlifyPlatformBadges: values.platformBadges,
    pageAfterCheck: { href: values.href, title: values.title },
    allTargetsAfterApp: afterApp.map(t => ({ url: t.url, title: t.title })),
    redundantNewTabButtons: values.newTabButtons,
    consoleErrors
  };
  console.log(JSON.stringify(report, null, 2));
  const pass = report.local.found && report.local.tabsOpened === 1
    && report.external.found && report.external.tabsOpened === 1
    && report.app.found && report.app.tabsOpened === 1
    && report.iframes === 0 && report.redundantNewTabButtons === 0
    && consoleErrors.length === 0;
  if (!pass) { console.error('HUB NEW-TAB CHECK FAILED'); code = 1; }
  else console.log('HUB NEW-TAB CHECK PASSED');
  ws.close();
} catch (error) {
  console.error('HUB NEW-TAB CHECK ERROR:', error.message);
  code = 1;
} finally {
  try { chrome.kill(); } catch {}
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(code);
}
