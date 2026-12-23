// Drives the Eaglercraft client through its boot screen with real CDP input.
// Env: MINE_URL, MINE_SHOT, MINE_KEYS (comma list), MINE_CLICKS ("x,y;x,y"), MINE_WAIT_MS
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL_TO_TEST = process.env.MINE_URL || 'http://127.0.0.1:8790/games/mine/';
const port = 9600 + Math.floor(Math.random() * 100);
const profile = mkdtempSync(path.join(tmpdir(), 'cm-mine-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required',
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
  const ws = new WebSocket(await pageWs());
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  const errors = [];
  const logs = [];
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    if (msg.method === 'Runtime.consoleAPICalled') logs.push(msg.params.type + ': ' + msg.params.args.map(a => a.value ?? a.description ?? '').join(' '));
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_TO_TEST });
  await sleep(2500);
  await send('Runtime.evaluate', { expression: 'document.getElementById("optFps").click(); document.getElementById("startBtn").click();' });
  await sleep(Number(process.env.MINE_BOOT_WAIT_MS) || 14000);
  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    await sleep(250);
  };
  const key = async (keyName, codeName, vk) => {
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key: keyName, code: codeName, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    }
    await sleep(250);
  };
  await click(683, 450);
  const keys = (process.env.MINE_KEYS || 'Enter').split(',').map(s => s.trim()).filter(Boolean);
  for (const k of keys) {
    if (k === 'Space') await key(' ', 'Space', 32);
    else if (k === 'Enter') await key('Enter', 'Enter', 13);
    else if (k === 'KeyE') await key('e', 'KeyE', 69);
    else if (k === 'Escape') await key('Escape', 'Escape', 27);
    else await key(k, k, k.toUpperCase().charCodeAt(0));
  }
  if (process.env.MINE_CLICK_WAIT_MS) await sleep(Number(process.env.MINE_CLICK_WAIT_MS));
  const clicks = (process.env.MINE_CLICKS || '').split(';').map(s => s.trim()).filter(Boolean);
  for (const c of clicks) {
    const [x, y] = c.split(',').map(Number);
    await click(x, y);
    if (process.env.MINE_BETWEEN_CLICKS_MS) await sleep(Number(process.env.MINE_BETWEEN_CLICKS_MS));
  }
  await sleep(Number(process.env.MINE_AFTER_MS) || 2500);
  const fps = await send('Runtime.evaluate', { expression: '({fps:document.getElementById("fpsLabel").textContent, canvas:!!document.querySelector("#game_frame canvas"), hud:!document.getElementById("hud").classList.contains("hidden"), ls:Object.keys(localStorage), mem:performance.memory?{usedJSHeapMB:Math.round(performance.memory.usedJSHeapSize/1048576),totalJSHeapMB:Math.round(performance.memory.totalJSHeapSize/1048576)}:null})', returnByValue: true });
  if (process.env.MINE_SHOT) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(process.env.MINE_SHOT, Buffer.from(shot.data, 'base64'));
    console.log('SCREENSHOT:', process.env.MINE_SHOT);
  }
  console.log('STATE:', JSON.stringify(fps.result?.value));
  console.log('EXCEPTIONS:', JSON.stringify(errors.slice(0, 5)));
  console.log('LOG_TAIL:', JSON.stringify(logs.slice(-8)));
  if (errors.length) code = 1;
  ws.close();
} catch (error) {
  console.error('MINE CHECK ERROR:', error.message);
  code = 1;
} finally {
  try { chrome.kill(); } catch {}
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(code);
}
