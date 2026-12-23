// Real-browser check for Kaomo chapter CBZ downloads.
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, statSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL_TO_TEST = process.argv[2] || 'https://koma-reader-hz.netlify.app/games/koma/';
const port = 9900 + Math.floor(Math.random() * 80);
const profile = mkdtempSync(path.join(tmpdir(), 'cm-koma-'));
const downloads = mkdtempSync(path.join(tmpdir(), 'cm-dl-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-popup-blocking',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1366,900', 'about:blank'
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
function waitForFile(predicate, timeoutMs = 30000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const hits = readdirSync(downloads).filter(name => !name.endsWith('.crdownload')).filter(predicate);
      if (hits.length) {
        const file = path.join(downloads, hits[0]);
        try {
          if (statSync(file).size > 100) { resolve({ file, name: hits[0], size: statSync(file).size }); return; }
        } catch {}
      }
      if (Date.now() - started > timeoutMs) { reject(new Error('Download did not finish. Files: ' + readdirSync(downloads).join(', '))); return; }
      setTimeout(tick, 500);
    };
    tick();
  });
}

let code = 0;
try {
  const ws = new WebSocket(await pageWs());
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await send('Page.navigate', { url: URL_TO_TEST });
  await sleep(12000);

  // --- Chapter CBZ download ---
  await send('Runtime.evaluate', { expression: `(async()=>{
    document.querySelector('[data-page="discover"]')?.click();
    const inp=document.getElementById('searchInput');
    inp.value='One Piece';
    document.querySelector('#searchBtn')?.click();
    await new Promise(r=>setTimeout(r,10000));
    const cards=[...document.querySelectorAll('.manga-card')];
    const target=cards.find(c=>c.querySelector('.card-title')?.textContent?.trim()==='One Piece')||cards[0];
    target?.click();
    await new Promise(r=>setTimeout(r,1200));
    document.getElementById('fetchMangaDexBtn')?.click();
    await new Promise(r=>setTimeout(r,14000));
    const btn=document.querySelector('.chapter-entry [data-md-read]')||document.querySelector('.chapter-entry [data-md-verify-read]');
    btn?.click();
    await new Promise(r=>setTimeout(r,14000));
    document.getElementById('readerDownload')?.click();
  })()`, awaitPromise: true });
  const cbz = await waitForFile(name => /\.cbz$/i.test(name), 45000);
  const cbzHead = readFileSync(cbz.file).subarray(0, 2).toString('latin1');
  console.log('CBZ_DOWNLOAD:', JSON.stringify({ name: cbz.name, size: cbz.size, zipMagic: cbzHead === 'PK' }));
  const library = await send('Runtime.evaluate', { expression: `({readerTitle:document.getElementById('readerTitle')?.textContent||'', toast:document.getElementById('toast')?.textContent||''})`, returnByValue: true });
  console.log('KOMA_STATE:', JSON.stringify(library.result?.value));
  console.log('CONSOLE_ERRORS:', JSON.stringify(errors.slice(0, 5)));
  if (!(cbzHead === 'PK' && errors.length === 0)) { console.error('KOMA DOWNLOAD CHECK FAILED'); code = 1; }
  else console.log('KOMA DOWNLOAD CHECK PASSED');
  ws.close();
} catch (error) {
  console.error('KOMA DOWNLOAD CHECK ERROR:', error.message);
  code = 1;
} finally {
  try { chrome.kill(); } catch {}
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  try { rmSync(downloads, { recursive: true, force: true }); } catch {}
  process.exit(code);
}
