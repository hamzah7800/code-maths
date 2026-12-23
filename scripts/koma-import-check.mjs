// Real-browser check for Koma CBZ import and offline local reading.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL_TO_TEST = process.argv[2] || 'https://koma-reader-hz.netlify.app/games/koma/';
const port = 9700 + Math.floor(Math.random() * 80);
const profile = mkdtempSync(path.join(tmpdir(), 'cm-import-'));
const cbzPath = path.join(profile, 'Sample Chapter.cbz');

function makeStoredZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = entry.data;
    const crc = typeof zlib.crc32 === 'function' ? zlib.crc32(data) >>> 0 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, name);
    offset += local.length + name.length + data.length;
  }
  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuffer, end]);
}

const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
writeFileSync(cbzPath, makeStoredZip([
  { name: '001.gif', data: gif },
  { name: '002.gif', data: gif }
]));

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
  console.log('CBZ_FIXTURE_BYTES:', makeStoredZip([{ name: '001.gif', data: gif }]).length);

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
  await send('DOM.setFileInputFiles', { files: [cbzPath], nodeId: node.nodeId });
  await sleep(9000);
  const result = await send('Runtime.evaluate', { expression: `({
    toast:document.getElementById('toast')?.textContent||'',
    readerOpen:document.getElementById('readerOverlay')?.classList.contains('show')||false,
    readerTitle:document.getElementById('readerTitle')?.textContent||'',
    readerType:state.currentReader?.type||'',
    localFiles:state.localFiles?.map(f=>({name:f.name,kind:f.kind,size:f.size})).slice(0,5)||[],
    libraryFiles:(typeof state!=='undefined'&&state.localFiles)?state.localFiles.length:0
  })`, returnByValue: true });
  const value = result.result?.value || {};
  console.log('IMPORT_STATE:', JSON.stringify(value));
  console.log('CONSOLE_ERRORS:', JSON.stringify(errors.slice(0, 5)));
  const imported = value.readerType === 'local' && value.localFiles.some(f => /Sample Chapter/i.test(f.name));
  if (!imported) { console.error('KOMA IMPORT CHECK FAILED'); code = 1; }
  else console.log('KOMA IMPORT CHECK PASSED');

  // Offline reading check: reload with the network disabled, then open the local CBZ.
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
  if (!(off.shell && off.files >= 1 && off.openBtn && off.readerOpen && off.readerType === 'local' && errors.length === 0)) {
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
