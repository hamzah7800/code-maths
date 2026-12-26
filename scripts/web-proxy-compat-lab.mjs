// Live website compatibility lab for Web Proxy 11.0.
// Starts the real local proxy server, opens the real proxy UI in Chromium, runs the built-in
// Website compatibility lab against the controlled destinations in proxy/config.js and prints
// the measured report. This uses real upstream requests; a mocked browser test lives in
// tests/web-proxy-browser.cjs.
// Usage: node scripts/web-proxy-compat-lab.mjs [--out report.json] [--port 8795]

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argValue(name, fallback) {
  const index = args.indexOf(name);
  return index !== -1 && args[index + 1] ? args[index + 1] : fallback;
}
const PORT = Number(argValue('--port', '8795'));
const OUT = argValue('--out', '');
const BASE = `http://127.0.0.1:${PORT}`;

const configSource = fs.readFileSync(path.join(ROOT, 'proxy', 'config.js'), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(configSource, sandbox, { filename: 'proxy/config.js' });
const config = sandbox.window.CM_WEB_PROXY_CONFIG || {};
const targets = Array.isArray(config.compatibilityTargets) ? config.compatibilityTargets : [];
if (!targets.length) throw new Error('No compatibilityTargets found in proxy/config.js');

const server = spawn(process.execPath, ['proxy-server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let serverLog = '';
server.stdout.on('data', (chunk) => { serverLog += String(chunk); });
server.stderr.on('data', (chunk) => { serverLog += String(chunk); });

let browser;
try {
  const deadline = Date.now() + 20000;
  let health = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/api/web?health=1');
      if (res.ok) { health = await res.json(); break; }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!health) throw new Error('Local proxy did not start: ' + serverLog.slice(-500));
  console.log(`Live compatibility lab · proxy v${health.version} · policy=${health.policy ? health.policy.mode : 'unknown'} · ${targets.length} destinations`);

  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String((error && error.message) || error)));
  await page.goto(BASE + '/proxy/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('statusText').textContent === 'Proxy online', null, { timeout: 15000 });
  await page.click('#menuBtn');
  await page.click('#diagnosticsBtn');
  await page.waitForSelector('#diagnosticsPanel:not(.hidden)');
  await page.click('#compatLabBtn');
  await page.waitForFunction(() => {
    const text = document.getElementById('diagStatus').textContent || '';
    return text.startsWith('Compatibility lab completed') || text.startsWith('Compatibility lab failed');
  }, null, { timeout: 180000 });
  const status = await page.locator('#diagStatus').textContent();
  if (!status.startsWith('Compatibility lab completed')) throw new Error('Compatibility lab failed: ' + status);
  const output = await page.locator('#compatLabOutput').textContent();
  const rows = await page.locator('#diagnosticsBody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent.trim())));
  const labRows = rows.filter((row) => row[0].startsWith('Lab: '));
  console.log('\n' + output + '\n');
  console.log('Status: ' + status);
  if (pageErrors.length) console.log('UI page errors observed: ' + pageErrors.join(' | '));
  const report = {
    capturedAt: new Date().toISOString(),
    proxyVersion: health.version,
    backend: BASE + '/api/web',
    policy: health.policy ? health.policy.mode : 'unknown',
    status,
    output,
    rows: labRows,
    pageErrors
  };
  if (OUT) {
    fs.writeFileSync(path.resolve(ROOT, OUT), JSON.stringify(report, null, 2));
    console.log('Report written to ' + OUT);
  }
} catch (error) {
  console.error('Compatibility lab failed:', (error && error.stack) || error);
  if (serverLog) console.error('--- server log ---\n' + serverLog.slice(-2000));
  process.exitCode = 1;
} finally {
  try { if (browser) await browser.close(); } catch {}
  try { server.kill(); } catch {}
}
