// Real-browser check for Koma EPUB import and offline local library.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL_TO_TEST = process.argv[2] || 'https://koma-reader-hz.netlify.app/games/koma/';
const port = 9700 + Math.floor(Math.random() * 80);
const profile = mkdtempSync(path.join(tmpdir(), 'cm-import-'));
const epubPath = path.join(profile, 'Pride and Prejudice.epub');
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
let code = 0;
try {
  const epubRes = await fetch(URL_TO_TEST.replace(/\/games\/koma\/?$/, '') + '/api/proxy?type=book-file&bookId=1342');
  if (!epubRes.ok) throw new Error('Could not fetch EPUB fixture: HTTP ' + epubRes.status);
  const bytes = Buffer.from(await epubRes.arrayBuffer());
  writeFileSync(epubPath, bytes);
  console.log('EPUB_FIXTURE_BYTES:', bytes.length);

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
  await send('DOM.enable');
  await send('Network.enable');
  await send('Page.navigate', { url: URL_TO_TEST });
  await sleep(11000);
  await send('Runtime.evaluate', { expression: `(async()=>{await navigator.serviceWorker?.ready;})()`, awaitPromise: true });
  await sleep(1200);
  const doc = await send('DOM.getDocument', { depth: -1 });
  const node = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#fileInput' });
  if (!node.nodeId) throw new Error('file input not found');
  await send('DOM.setFileInputFiles', { files: [epubPath], nodeId: node.nodeId });
  await sleep(9000);
  const result = await send('Runtime.evaluate', { expression: `({
    toast:document.getElementById('toast')?.textContent||'',
    readerOpen:document.getElementById('readerOverlay')?.classList.contains('show')||false,
    readerTitle:document.getElementById('readerTitle')?.textContent||'',
    readerType:state.currentReader?.type||'',
    epubBookTitle:state.epubBook?.packaging?.metadata?.title||'',
    localFiles:state.localFiles?.map(f=>({name:f.name,kind:f.kind,size:f.size})).slice(0,5)||[],
    libraryFiles:(typeof state!=='undefined'&&state.localFiles)?state.localFiles.length:0,
    error:document.getElementById('readerEpub')?.innerText?.slice(0,120)||''
  })`, returnByValue: true });
  const value = result.result?.value || {};
  console.log('IMPORT_STATE:', JSON.stringify(value));
  console.log('CONSOLE_ERRORS:', JSON.stringify(errors.slice(0, 5)));
  const imported = value.readerType === 'epub' && value.localFiles.some(f => /Pride and Prejudice/i.test(f.name));
  if (!imported) { console.error('KOMA IMPORT CHECK FAILED'); code = 1; }
  else console.log('KOMA IMPORT CHECK PASSED');

  // Offline reading check: reload with the network disabled, then open the local EPUB.
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await send('Page.reload', { ignoreCache: false });
  await sleep(5500);
  const offline = await send('Runtime.evaluate', { expression: `(async()=>{
    const shell=!!document.getElementById('mangaGrid')&&document.title.includes('Koma');
    const files=typeof state!=='undefined'&&Array.isArray(state.localFiles)?state.localFiles.length:0;
    document.querySelector('[data-page="library"]')?.click();
    await new Promise(r=>setTimeout(r,500));
    const openBtn=document.querySelector('[data-open-file]');
    openBtn?.click();
    await new Promise(r=>setTimeout(r,3500));
    const cachesList=await caches.keys();
    return {shell,files,openBtn:!!openBtn,readerOpen:document.getElementById('readerOverlay')?.classList.contains('show')||false,readerTitle:document.getElementById('readerTitle')?.textContent||'',readerType:state.currentReader?.type||'',caches:cachesList};
  })()`, awaitPromise: true, returnByValue: true });
  const off = offline.result?.value || {};
  console.log('OFFLINE_STATE:', JSON.stringify(off));
  if (!(off.shell && off.files >= 1 && off.openBtn && off.readerOpen && off.readerType === 'epub' && errors.length === 0)) {
    console.error('KOMA OFFLINE CHECK FAILED'); code = 1;
  } else console.log('KOMA OFFLINE CHECK PASSED');
  ws.close();
} catch (error) {
  console.error('KOMA IMPORT CHECK ERROR:', error.message);
  code = 1;
} finally {
  try { chrome.kill(); } catch {}
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(code);
}
