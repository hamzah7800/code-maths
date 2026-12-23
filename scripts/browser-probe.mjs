// Small Chrome DevTools probe for real-browser checks.
// Usage: node scripts/browser-probe.mjs <url> [waitMs] [evalExpression] [width] [height]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const [url, waitArg, expression, widthArg, heightArg] = process.argv.slice(2);
const waitMs = Number(waitArg) || 8000;
const width = Number(widthArg) || 1366;
const height = Number(heightArg) || 900;
const port = 9300 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(path.join(tmpdir(), 'cm-probe-'));

const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  `--window-size=${width},${height}`, 'about:blank'
], { stdio: 'ignore' });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function getWsUrl() {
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

let exitCode = 0;
try {
  const wsUrl = await getWsUrl();
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const pending = new Map();
  const events = { console: [], exceptions: [], failed: [], responses: [] };
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      events.console.push(msg.params.type + ': ' + msg.params.args.map(a => a.value ?? a.description ?? '').join(' '));
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      events.exceptions.push((d.exception?.description || d.text || 'exception').split('\n').slice(0, 4).join(' | '));
    }
    if (msg.method === 'Network.loadingFailed') {
      events.failed.push(msg.params.errorText + (msg.params.blockedReason ? ' (' + msg.params.blockedReason + ')' : ''));
    }
    if (msg.method === 'Network.responseReceived') {
      const r = msg.params.response;
      if (r.status >= 400) events.responses.push(`${r.status} ${r.url}`);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
  await send('Page.navigate', { url });
  await sleep(waitMs);
  const out = await send('Runtime.evaluate', {
    expression: expression || 'document.getElementById("resultCount")?.textContent || document.title',
    returnByValue: true, awaitPromise: true
  });
  if (process.env.SCREENSHOT) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(process.env.SCREENSHOT, Buffer.from(shot.data, 'base64'));
    console.log('SCREENSHOT:', process.env.SCREENSHOT);
  }
  console.log('RESULT:', JSON.stringify(out.result?.value ?? out.result?.description ?? null));
  console.log('CONSOLE:', JSON.stringify(events.console.slice(0, 30), null, 2));
  console.log('EXCEPTIONS:', JSON.stringify(events.exceptions.slice(0, 10), null, 2));
  console.log('FAILED:', JSON.stringify([...new Set(events.failed)].slice(0, 15), null, 2));
  console.log('HTTP_ERRORS:', JSON.stringify([...new Set(events.responses)].slice(0, 20), null, 2));
  ws.close();
} catch (error) {
  console.error('PROBE ERROR:', error.message);
  exitCode = 1;
} finally {
  try { chrome.kill(); } catch {}
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(exitCode);
}
