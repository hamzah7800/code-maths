// HZ OS 0.1 frontend test against a loopback MOCK native runtime.
// This verifies UI flows, approval payloads, CORS/origin usage and token placement. It does NOT
// verify the real Rust companion, real Linux processes, Wine, Minecraft or package managers.
// Run with: node tests/hz-os-native-mock.mjs
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
const serverPort = await freePort();
const mockPort = await freePort();
const BASE = `http://127.0.0.1:${serverPort}`;
const MOCK_BASE = `http://127.0.0.1:${mockPort}`;
const projectServer = spawn(process.execPath, ['proxy-server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(serverPort), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
projectServer.stdout.on('data', (d) => { serverLog += d.toString(); });
projectServer.stderr.on('data', (d) => { serverLog += d.toString(); });
for (let i = 0; i < 80; i += 1) {
  try { const r = await fetch(BASE + '/games/hz-os/index.html'); if (r.ok) break; } catch {}
  await sleep(150);
}

/* ---------------- mock native runtime ---------------- */
const PAIR_CODE = 'MOCK-CODE-1234';
const TOKEN = 'mock-session-token-0123456789abcdef0123456789abcdef';
let pairingCode = PAIR_CODE;
const requests = [];
const preflights = [];
let activeToken = null;
let procSeq = 1;
let processes = [];
const PACKAGES = { firefox: { name: 'Firefox', installed: true, version: '120.0' }, gimp: { name: 'gimp', installed: false, version: null }, vlc: { name: 'vlc', installed: false, version: null }, htop: { name: 'htop', installed: true, version: '3.3' }, code: { name: 'code', installed: false, version: null }, libreoffice: { name: 'libreoffice', installed: false, version: null }, supertuxkart: { name: 'supertuxkart', installed: false, version: null }, 'google-chrome-stable': { name: 'Google Chrome', installed: false, version: null } };
const APPROVED_APPS = ['firefox', 'gimp', 'vlc', 'htop', 'code', 'libreoffice', 'supertuxkart'];
const fsData = {
  documents: {
    '/': { type: 'dir' },
    '/notes.txt': { type: 'file', content: 'Mock native file content.\nSecond line.' },
    '/Projects': { type: 'dir' },
    '/Projects/welcome.txt': { type: 'file', content: 'Mock project file.' }
  },
  downloads: {
    '/': { type: 'dir' },
    '/hello.bat': { type: 'file', content: '@echo off\r\necho hello from mock\r\n' },
    '/script.sh': { type: 'file', content: '#!/bin/sh\necho nope\n' },
    '/setup.exe': { type: 'file', content: 'MZmockbinary' }
  },
  desktop: { '/': { type: 'dir' } },
  pictures: { '/': { type: 'dir' } }
};
function addProcess(appId, name) {
  const id = 'proc-' + (procSeq++);
  const proc = { id, pid: 4200 + procSeq, appId, name, startedAt: new Date().toISOString(), running: true, exitCode: null, stdout: 'Mock stdout for ' + name + '\n', stderr: 'Mock stderr for ' + name + '\n' };
  processes.push(proc);
  return proc;
}
function fsEntries(root, dir) {
  const data = fsData[root];
  if (!data) return null;
  const prefix = dir === '/' ? '/' : dir + '/';
  const entries = [];
  for (const key of Object.keys(data)) {
    if (key === dir || !key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    if (!rest || rest.includes('/')) continue;
    const rec = data[key];
    entries.push({ name: rest, path: key, type: rec.type, size: rec.type === 'file' ? Buffer.byteLength(rec.content || '') : 0, modified: Date.now() });
  }
  return entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : (a.type === 'dir' ? -1 : 1)));
}
function sendJson(res, status, value, origin) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': origin || 'null', 'Vary': 'Origin' };
  res.writeHead(status, headers);
  res.end(JSON.stringify(value));
}
function err(res, status, code, message, origin) { sendJson(res, status, { ok: false, error: message, code }, origin); }

const mockServer = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const origin = req.headers.origin || '';
  const allowedOrigin = BASE;
  const cors = origin === allowedOrigin ? origin : null;
  if (req.method === 'OPTIONS') {
    preflights.push({ path: url.pathname, origin });
    if (!cors) { res.writeHead(403); res.end(); return; }
    res.writeHead(204, {
      'Access-Control-Allow-Origin': cors, 'Vary': 'Origin',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
      'Access-Control-Max-Age': '60'
    });
    res.end();
    return;
  }
  if (url.pathname.startsWith('/api/') && !cors) { err(res, 403, 'ORIGIN_NOT_ALLOWED', 'Origin is not in the native runtime allowlist', null); return; }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body = null;
  if (raw) { try { body = JSON.parse(raw); } catch { err(res, 400, 'BAD_JSON', 'Request body must be valid JSON', cors); return; } }
  const method = req.method || 'GET';
  const auth = req.headers.authorization || '';
  requests.push({ method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, origin, auth: auth ? 'Bearer <redacted>' : '' });
  // pairing endpoint (no session token required)
  if (method === 'POST' && url.pathname === '/api/pair') {
    const given = String(body && body.code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (given !== pairingCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase()) { err(res, 401, 'BAD_PAIRING_CODE', 'Incorrect pairing code. Use the code printed by the native companion.', cors); return; }
    activeToken = TOKEN;
    pairingCode = 'ROTATED-CODE-9999';
    sendJson(res, 200, { ok: true, sessionToken: TOKEN, runtimeVersion: '0.1.0-mock', loopback: { address: '127.0.0.1', port: mockPort }, note: 'Mock token for frontend tests only.' }, cors);
    return;
  }
  if (auth !== 'Bearer ' + activeToken || !activeToken) { err(res, 401, 'NATIVE_UNAUTHORISED', 'Missing or invalid native session token. Pair again.', cors); return; }
  const ok = (value = { ok: true }) => sendJson(res, 200, value, cors);
  const port = mockPort;
  if (method === 'GET' && url.pathname === '/api/status') {
    return ok({
      runtime: { name: 'hz-os-native (mock)', version: '0.1.0-mock' },
      system: {
        os: 'Linux', osName: 'Linux', distro: 'Mock Linux 1.0', kernel: '6.0.0-mock', environment: 'mock', arch: 'x86_64',
        cpuModel: 'Mock CPU', cpuCores: 8, memoryTotalBytes: 16 * 1024 ** 3, memoryAvailableBytes: 8 * 1024 ** 3,
        storage: [{ mount: '/', filesystem: 'ext4', totalBytes: 100 * 1024 ** 3, availableBytes: 40 * 1024 ** 3 }],
        graphics: { renderer: 'Mock GPU renderer', driver: 'mock-driver', acceleration: 'hardware' }
      },
      loopback: { address: '127.0.0.1', port },
      capabilities: { shellAccess: 'none', loopbackOnly: true, approvedApps: APPROVED_APPS.length, allowedOrigins: [BASE], explicitApprovalRequired: ['apps/launch', 'minecraft/launch', 'wine/run', 'packages/install', 'packages/uninstall'], noSilentElevation: true }
    });
  }
  if (method === 'POST' && url.pathname === '/api/unpair') { activeToken = null; return ok({ ok: true, message: 'Unpaired; discard the local session token.' }); }
  if (method === 'GET' && url.pathname === '/api/apps') {
    return ok({ apps: [
      { id: 'firefox', name: 'Firefox', description: 'Mock browser', category: 'Browsers', kind: 'native', installed: true, binary: '/usr/bin/firefox', allowed: true },
      { id: 'gimp', name: 'GIMP', description: 'Mock image editor', category: 'Entertainment', kind: 'native', installed: false, binary: null, allowed: true },
      { id: 'htop', name: 'htop', description: 'Mock process viewer', category: 'Utilities', kind: 'native', installed: true, binary: '/usr/bin/htop', allowed: true },
      { id: 'google-chrome-stable', name: 'Google Chrome', description: 'Mock Chrome browser', category: 'Browsers', kind: 'native', installed: false, binary: null, allowed: true }
    ], scope: 'approved allowlist only (mock)' });
  }
  if (method === 'POST' && url.pathname === '/api/apps/launch') {
    if (!body || body.approve !== true) return err(res, 400, 'APPROVAL_REQUIRED', 'Explicit approval (approve=true) is required to launch a native application', cors);
    if (!APPROVED_APPS.includes(body.appId)) return err(res, 403, 'APP_NOT_APPROVED', 'Application is not in the native runtime approved allowlist', cors);
    const proc = addProcess(body.appId, body.appId);
    return ok({ ok: true, processId: proc.id, pid: proc.pid, appId: body.appId, message: 'Started approved application ' + body.appId + ' (pid ' + proc.pid + ')' });
  }
  if (method === 'GET' && url.pathname === '/api/processes') {
    return ok({ processes: processes.map((p) => ({ id: p.id, pid: p.pid, appId: p.appId, name: p.name, startedAt: p.startedAt, running: p.running, exitCode: p.exitCode })) });
  }
  if (method === 'GET' && url.pathname === '/api/processes/logs') {
    const proc = processes.find((p) => p.id === url.searchParams.get('id'));
    if (!proc) return err(res, 404, 'UNKNOWN_PROCESS', 'Unknown process id', cors);
    return ok({ id: proc.id, appId: proc.appId, name: proc.name, pid: proc.pid, running: proc.running, exitCode: proc.exitCode, startedAt: proc.startedAt, stdout: proc.stdout, stderr: proc.stderr, truncated: false });
  }
  if (method === 'POST' && url.pathname === '/api/processes/terminate') {
    const id = body && body.id;
    if (!id) return err(res, 400, 'BAD_REQUEST', 'Missing process id', cors);
    const proc = processes.find((p) => p.id === id);
    if (!proc) return err(res, 404, 'UNKNOWN_PROCESS', 'Unknown process id', cors);
    proc.running = false; proc.exitCode = 0;
    return ok({ ok: true, processId: id, pid: proc.pid, message: 'Terminate signal sent to tracked process' });
  }
  if (method === 'GET' && url.pathname === '/api/fs/roots') {
    return ok({ roots: [
      { id: 'documents', label: 'Documents', path: '/home/mock/Documents' },
      { id: 'downloads', label: 'Downloads', path: '/home/mock/Downloads' },
      { id: 'desktop', label: 'Desktop', path: '/home/mock/Desktop' },
      { id: 'pictures', label: 'Pictures', path: '/home/mock/Pictures' }
    ] });
  }
  if (method === 'GET' && url.pathname === '/api/fs/list') {
    const root = url.searchParams.get('root'); const dir = url.searchParams.get('path') || '/';
    const entries = fsEntries(root, dir);
    if (!entries) return err(res, 404, 'ROOT_NOT_FOUND', 'Approved root not found', cors);
    return ok({ root, rootPath: '/home/mock/' + root, path: dir, entries });
  }
  if (method === 'GET' && url.pathname === '/api/fs/read') {
    const root = url.searchParams.get('root'); const p = url.searchParams.get('path'); const encoding = (url.searchParams.get('encoding') || 'utf8').toLowerCase();
    const rec = fsData[root] && fsData[root][p];
    if (!rec || rec.type !== 'file') return err(res, 404, 'NOT_FOUND', 'File not found', cors);
    const content = encoding === 'base64' ? Buffer.from(rec.content || '').toString('base64') : (rec.content || '');
    return ok({ root, rootPath: '/home/mock/' + root, path: p, name: p.split('/').pop(), size: Buffer.byteLength(rec.content || ''), encoding, content, mime: 'text/plain', modified: Date.now() });
  }
  if (method === 'POST' && url.pathname === '/api/fs/write') {
    const root = body.root; const p = body.path; const content = body.encoding === 'dataurl' ? decodeURIComponent(String(body.content || '').split(',').slice(1).join(',') || '') : String(body.content || '');
    if (!fsData[root] || !fsData[root][p] || fsData[root][p].type !== 'file') return err(res, 404, 'NOT_FOUND', 'File not found', cors);
    fsData[root][p].content = content;
    return ok({ ok: true, root, path: p, rootPath: '/home/mock/' + root, bytes: Buffer.byteLength(content) });
  }
  if (method === 'POST' && url.pathname === '/api/fs/mkdir') {
    const root = body.root; const p = body.path;
    if (!fsData[root] || !p || p === '/') return err(res, 400, 'BAD_REQUEST', 'Invalid folder', cors);
    fsData[root][p] = { type: 'dir' };
    return ok({ ok: true, root, path: p, rootPath: '/home/mock/' + root });
  }
  if (method === 'POST' && url.pathname === '/api/fs/rename') {
    const root = body.root; const p = body.path; const newName = body.newName;
    const rec = fsData[root] && fsData[root][p];
    if (!rec) return err(res, 404, 'NOT_FOUND', 'Item not found', cors);
    if (!newName || /[\\/]/.test(newName) || newName === '.' || newName === '..') return err(res, 400, 'BAD_NAME', 'Invalid name', cors);
    const parent = p.slice(0, p.lastIndexOf('/')) || '';
    const next = parent + '/' + newName;
    if (fsData[root][next]) return err(res, 409, 'ALREADY_EXISTS', 'An item with that name already exists', cors);
    for (const key of Object.keys(fsData[root])) {
      if (key === p || key.startsWith(p + '/')) {
        const nk = next + key.slice(p.length);
        fsData[root][nk] = fsData[root][key];
        delete fsData[root][key];
      }
    }
    return ok({ ok: true, root, path: next, rootPath: '/home/mock/' + root });
  }
  if (method === 'POST' && url.pathname === '/api/fs/delete') {
    const root = body.root; const p = body.path;
    if (!fsData[root] || !fsData[root][p] || p === '/') return err(res, 404, 'NOT_FOUND', 'Item not found', cors);
    for (const key of Object.keys(fsData[root])) if (key === p || key.startsWith(p + '/')) delete fsData[root][key];
    return ok({ ok: true, root, path: p, rootPath: '/home/mock/' + root });
  }
  if (method === 'GET' && url.pathname === '/api/minecraft/status') {
    return ok({
      java: { found: true, version: '17.0.9', vendor: 'Mock JDK', arch: 'x86_64', path: '/usr/bin/java', javaHome: '/usr/lib/jvm/mock-17', runtimes: [
        { version: '17.0.9', vendor: 'Mock JDK', arch: 'x86_64', path: '/usr/bin/java', javaHome: '/usr/lib/jvm/mock-17' },
        { version: '21.0.1', vendor: 'Mock OpenJDK', arch: 'x86_64', path: '/usr/lib/jvm/mock-21/bin/java', javaHome: '/usr/lib/jvm/mock-21' }
      ] },
      launchers: [{ id: 'prism', name: 'PrismLauncher', path: '/usr/bin/prismlauncher', detected: true, instancesDir: '/home/mock/.local/share/PrismLauncher/instances', launchSupported: true }],
      instances: [
        { id: 'inst-1', name: 'Survival 1.20', launcherId: 'prism', launcher: 'PrismLauncher', path: '/home/mock/.local/share/PrismLauncher/instances/survival', settingsPath: '/home/mock/.local/share/PrismLauncher/instances/survival/instance.cfg', logsPath: '/home/mock/.local/share/PrismLauncher/instances/survival/minecraft/logs', mcVersion: '1.20.1', loader: 'Fabric 0.15', javaVersion: '17', memoryMb: '2048', settings: { InstanceType: 'OneSix', OverrideMemory: 'true' }, missingDependencies: ['fabric-api 0.92', 'modmenu 9.0'], hasLogs: true },
        { id: 'inst-2', name: 'Creative Test', launcherId: 'prism', launcher: 'PrismLauncher', path: '/home/mock/.local/share/PrismLauncher/instances/creative', settingsPath: '/home/mock/.local/share/PrismLauncher/instances/creative/instance.cfg', logsPath: '/home/mock/.local/share/PrismLauncher/instances/creative/minecraft/logs', mcVersion: '1.21', loader: 'Vanilla', javaVersion: '21', memoryMb: '4096', settings: { InstanceType: 'OneSix' }, missingDependencies: [], hasLogs: true }
      ],
      graphics: { renderer: 'Mock GPU renderer', driver: 'mock-driver', acceleration: 'hardware', drmCards: ['/dev/dri/card0'], notes: ['Mock graphics note.'] },
      notes: ['Microsoft authentication is handled only inside your launcher. HZ OS never asks for Microsoft passwords, never reads token/accounts files and never bypasses ownership checks.']
    });
  }
  if (method === 'GET' && url.pathname === '/api/minecraft/logs') {
    const id = url.searchParams.get('id');
    if (id !== 'inst-1' && id !== 'inst-2') return err(res, 404, 'INSTANCE_NOT_FOUND', 'Minecraft instance was not found', cors);
    return ok({ id, name: id === 'inst-1' ? 'Survival 1.20' : 'Creative Test', logsPath: '/home/mock/.local/share/PrismLauncher/instances/' + id + '/minecraft/logs', logs: [{ name: 'latest.log', size: 120, modified: Date.now(), content: 'Mock Minecraft log for ' + id + '\nSecond log line', truncated: false }] });
  }
  if (method === 'POST' && url.pathname === '/api/minecraft/launch') {
    if (!body || body.approve !== true) return err(res, 400, 'APPROVAL_REQUIRED', 'Explicit approval (approve=true) is required to launch a Minecraft instance', cors);
    if (!['inst-1', 'inst-2'].includes(body.instanceId)) return err(res, 404, 'INSTANCE_NOT_FOUND', 'Minecraft instance was not found', cors);
    const proc = addProcess('minecraft:' + body.instanceId, 'Minecraft: ' + (body.instanceId === 'inst-1' ? 'Survival 1.20' : 'Creative Test'));
    return ok({ ok: true, instanceId: body.instanceId, processId: proc.id, pid: proc.pid, launcher: 'prism', message: 'Requested launch of instance through PrismLauncher (pid ' + proc.pid + '). Sign in to Microsoft only inside your launcher.' });
  }
  if (method === 'GET' && url.pathname === '/api/wine/status') {
    return ok({ found: true, version: 'wine-9.0-mock', arch: 'wine64 present (64-bit Windows programs; 32-bit depends on the Wine build)', path: '/usr/bin/wine', wine64: '/usr/bin/wine64', prefixes: [{ id: 'default', label: 'default (~/.wine)', path: '/home/mock/.wine', arch: 'win64' }], approvedRoots: ['/home/mock/Documents', '/home/mock/Downloads'], note: 'Wine is executed directly with an argument array (no host shell). Mock runtime.' });
  }
  if (method === 'GET' && url.pathname === '/api/wine/bat-source') {
    const p = url.searchParams.get('path') || '';
    const ext = (p.split('.').pop() || '').toLowerCase();
    if (ext === 'sh') {
      const source = '#!/bin/sh\necho nope\n';
      return ok({ path: p, name: p.split('/').pop(), size: source.length, classification: 'linux-shell-script', isBat: false, source, truncated: false, sourceHash: 'shhash123' });
    }
    if (ext === 'bat' || ext === 'cmd') {
      const source = '@echo off\r\necho hello from mock\r\n';
      return ok({ path: p, name: p.split('/').pop(), size: source.length, classification: 'windows-batch', isBat: true, source, truncated: false, sourceHash: 'bathash456' });
    }
    if (ext === 'exe') return ok({ path: p, name: p.split('/').pop(), size: 13, classification: 'binary', isBat: false, source: null, truncated: false, sourceHash: 'exehash789' });
    return ok({ path: p, name: p.split('/').pop(), size: 5, classification: 'unknown-text', isBat: false, source: 'hello', truncated: false, sourceHash: 'texthash000' });
  }
  if (method === 'POST' && url.pathname === '/api/wine/run') {
    if (!body || body.approve !== true) return err(res, 400, 'APPROVAL_REQUIRED', 'Explicit approval (approve=true) is required to run a Windows program with Wine', cors);
    if (!body.prefixId) return err(res, 400, 'BAD_REQUEST', 'Missing selected prefixId', cors);
    if (body.kind === 'bat') {
      if (!body.sourceHash) return err(res, 400, 'SOURCE_REVIEW_REQUIRED', 'BAT source must be reviewed first', cors);
      if (body.sourceHash !== 'bathash456') return err(res, 409, 'SOURCE_CHANGED', 'The BAT file changed since it was reviewed', cors);
      const proc = addProcess('wine:bat', 'wine cmd (reviewed BAT)');
      proc.stdout = 'Mock wine cmd stdout line\n'; proc.stderr = 'Mock wine cmd stderr line\n';
      return ok({ ok: true, processId: proc.id, pid: proc.pid, kind: 'bat', path: body.path, prefix: '/home/mock/.wine', workDir: body.workDir || '/home/mock/Downloads', message: 'Started Wine cmd for reviewed BAT hello.bat (pid ' + proc.pid + ')' });
    }
    if (body.kind === 'exe') {
      const proc = addProcess('wine:exe', 'wine (EXE)');
      return ok({ ok: true, processId: proc.id, pid: proc.pid, kind: 'exe', path: body.path, prefix: '/home/mock/.wine', workDir: body.workDir || '/home/mock/Downloads', message: 'Started .exe setup.exe with Wine (pid ' + proc.pid + ')' });
    }
    return err(res, 400, 'BAD_REQUEST', "kind must be 'bat' or 'exe'", cors);
  }
  if (method === 'GET' && url.pathname === '/api/packages') {
    return ok({ manager: 'apt', managerPath: '/usr/bin/apt-get', elevated: false, canElevate: true, canInstall: true, pkexecAvailable: true, packages: Object.entries(PACKAGES).map(([id, p]) => ({ id, name: p.name, installed: p.installed, installedVersion: p.version })), note: 'Mock packages. Package actions use pkexec on the real runtime so the host polkit agent shows its own dialog. HZ OS never runs sudo silently.' });
  }
  if (method === 'POST' && (url.pathname === '/api/packages/install' || url.pathname === '/api/packages/uninstall')) {
    if (!body || body.approve !== true) return err(res, 400, 'APPROVAL_REQUIRED', 'Explicit approval (approve=true) is required for native package actions', cors);
    const pkg = PACKAGES[body.packageId];
    if (!pkg) return err(res, 403, 'PACKAGE_NOT_APPROVED', 'Package is not in the native runtime allowlist', cors);
    const install = url.pathname.endsWith('/install');
    pkg.installed = install; pkg.version = install ? '9.9-mock' : null;
    return ok({ ok: true, packageId: body.packageId, manager: 'apt', message: "Native package '" + body.packageId + "' " + (install ? 'installed' : 'removed') + ' through apt', outputTail: 'mock package manager output' });
  }
  err(res, 404, 'NOT_FOUND', 'No mock route for ' + method + ' ' + url.pathname, cors);
});
await new Promise((resolve) => mockServer.listen(mockPort, '127.0.0.1', resolve));

/* ---------------- test runner ---------------- */
const failures = [];
let passed = 0;
async function t(name, fn) {
  try { await fn(); passed += 1; console.log('ok   ' + name); }
  catch (error) { failures.push(name + ': ' + (error && error.message ? error.message : String(error))); console.log('FAIL ' + name + ' — ' + (error && error.stack ? error.stack.split('\n').slice(0, 3).join(' | ') : error)); }
  try {
    if (page && !page.isClosed()) await page.evaluate(() => {
      try { if (window.HZ_OS && HZ_OS.wm) HZ_OS.wm.closeAll(); } catch {}
      try { const sm = document.getElementById('startMenu'); if (sm) sm.classList.add('hidden'); } catch {}
      try { const cm = document.getElementById('contextMenu'); if (cm) { cm.classList.add('hidden'); cm.replaceChildren(); } } catch {}
      try { const dl = document.getElementById('dialogLayer'); if (dl) { dl.classList.remove('open'); dl.replaceChildren(); } } catch {}
    }).catch(() => {});
    if (page && !page.isClosed()) await sleep(180);
  } catch {}
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'Assertion failed'); }
const lastReq = (p, method = 'GET') => [...requests].reverse().find((r) => r.path === p && r.method === method);

let browser; let context; let page;
const errors = []; const consoleErrors = []; const dialogs = [];
try {
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  page = await context.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push('console: ' + msg.text()); });
  page.on('dialog', async (d) => { dialogs.push(d.message()); await d.dismiss(); });

  const appWindow = (appId) => page.locator(`.hz-window[data-app-id="${appId}"]`);
  const closeAll = async () => { await page.evaluate(() => HZ_OS.wm.closeAll()); await page.waitForFunction(() => HZ_OS.wm.list().length === 0); await sleep(160); };
  const waitBoot = async () => {
    await page.waitForFunction(() => window.HZ_OS && window.__hzBoot && window.__hzBoot.startupMs != null && window.HZ_OS.bootInfo.version, null, { timeout: 20000 });
    await page.waitForFunction(() => !document.getElementById('bootScreen'), null, { timeout: 5000 }).catch(() => {});
  };
  const openApp = async (id, params = {}) => {
    await page.evaluate(([a, p]) => HZ_OS.openApp(a, p), [id, params]);
    await page.waitForSelector(`.hz-window[data-app-id="${id}"]`, { timeout: 10000 });
    await page.waitForFunction((a) => { const w = HZ_OS.wm.findByApp(a); return w && w.contentEl && w.contentEl.querySelector('.app-view, .app-body'); }, id, { timeout: 10000 });
    await sleep(420);
  };
  const clickDialogButton = async (dialogId, buttonText) => {
    await page.waitForSelector('#' + dialogId);
    if (buttonText) await page.locator('.hz-dialog .dialog-foot button', { hasText: buttonText }).click();
    else await page.click('#' + dialogId);
    await page.waitForFunction(() => !document.getElementById('dialogLayer').classList.contains('open'));
  };
  const cancelDialog = async () => {
    await page.waitForSelector('.hz-dialog');
    await page.locator('.hz-dialog .dialog-foot button', { hasText: /^Cancel$/ }).click();
    await page.waitForFunction(() => !document.getElementById('dialogLayer').classList.contains('open'));
  };

  await t('boot browser-only before pairing: tray shows not paired, no token in storage', async () => {
    await page.goto(BASE + '/games/hz-os/', { waitUntil: 'domcontentloaded' });
    await waitBoot();
    assert(/not paired/i.test(await page.locator('#nativeIndicatorText').innerText()), 'tray before pairing');
    const stored = await page.evaluate(() => ({ session: sessionStorage.getItem('hz.native.session'), local: JSON.stringify(localStorage) }));
    assert(!stored.session && !/mock-session-token/.test(stored.local), 'token present before pairing');
    assert(requests.length === 0, 'no native requests before pairing');
  });

  await t('Linux Native: reject wrong pairing code, pair over loopback with valid Origin, show system info, apps, roots', async () => {
    await openApp('linux');
    const win = appWindow('linux');
    await page.fill('#nativeBaseUrl', MOCK_BASE);
    await page.fill('#nativePairCode', 'WRONG-CODE-1234');
    await win.locator('#nativePairBtn').click();
    await page.waitForSelector('#nativeErrorBanner:not(.hidden)');
    assert(/Incorrect pairing code/i.test(await win.locator('#nativeErrorBanner').innerText()), 'wrong code error: ' + await win.locator('#nativeErrorBanner').innerText());
    assert(!(await page.evaluate(() => HZ_OS.native.getState().paired)), 'paired after wrong code');
    assert(requests.filter((r) => r.path === '/api/pair').length === 1, 'pair request count after wrong code');
    await page.fill('#nativePairCode', PAIR_CODE);
    await win.locator('#nativePairBtn').click();
    await page.waitForFunction(() => HZ_OS.native.getState().connected, null, { timeout: 8000 });
    assert(/connected to/i.test(await win.locator('#nativeStatusText').innerText()), 'linux status');
    assert(/Native: connected/.test(await page.locator('#nativeIndicatorText').innerText()), 'tray connected');
    const sys = await win.locator('#nativeSystemInfo').innerText();
    assert(/Mock Linux 1\.0/.test(sys) && /6\.0\.0-mock/.test(sys) && /Mock CPU · 8 logical cores/.test(sys) && /8\.00 GB available of 16\.00 GB/.test(sys) && /Mock GPU renderer/.test(sys), 'system info: ' + sys.replace(/\n/g, ' | ').slice(0, 300));
    const appsText = await win.locator('#nativeAppsList').innerText();
    assert(/Firefox/.test(appsText) && /GIMP/.test(appsText) && /not installed/.test(appsText), 'apps list');
    const rootsText = await win.locator('#nativeRootsList').innerText();
    assert(/Documents/.test(rootsText) && /Downloads/.test(rootsText) && /\/home\/mock\/Documents/.test(rootsText), 'roots list');
    assert(requests.filter((r) => r.path !== '/api/pair' && r.path !== '/api/status').every((r) => r.origin === BASE), 'native requests must use allowed origin');
    assert(requests.filter((r) => r.path !== '/api/pair').every((r) => /^Bearer /.test(r.auth)), 'authenticated requests must use Bearer token');
  });

  await t('Linux Native: approved app launch requires confirmation (cancel sends no request), returns process, logs, terminate', async () => {
    await openApp('linux');
    const win = appWindow('linux');
    await page.waitForSelector('[data-launch-native-app="firefox"]');
    const before = requests.filter((r) => r.path === '/api/apps/launch').length;
    await win.locator('[data-launch-native-app="firefox"]').click();
    await page.waitForSelector('#nativeLaunchConfirm');
    await page.locator('.hz-dialog .dialog-foot button', { hasText: /^Cancel$/ }).click();
    await page.waitForFunction(() => !document.getElementById('dialogLayer').classList.contains('open'));
    await sleep(120);
    assert(requests.filter((r) => r.path === '/api/apps/launch').length === before, 'cancel sent launch request');
    await win.locator('[data-launch-native-app="firefox"]').click();
    await clickDialogButton('nativeLaunchConfirm');
    await page.waitForFunction(() => /firefox/i.test(document.querySelector('#nativeProcessesList').textContent), null, { timeout: 5000 });
    const launch = lastReq('/api/apps/launch', 'POST');
    assert(launch && launch.body.appId === 'firefox' && launch.body.approve === true, 'launch payload: ' + JSON.stringify(launch && launch.body));
    await win.locator('#nativeProcessesList .process-row button', { hasText: 'Logs' }).first().click();
    await page.waitForSelector('#nativeStdout');
    assert(/Mock stdout for firefox/.test(await win.locator('#nativeStdout').innerText()), 'process stdout missing');
    assert(/Mock stderr for firefox/.test(await win.locator('#nativeStderr').innerText()), 'process stderr missing');
    await win.locator('#nativeProcessesList .process-row button', { hasText: 'Terminate' }).first().click();
    await page.waitForSelector('#nativeTerminateConfirm');
    await page.locator('.hz-dialog .dialog-foot button', { hasText: /^Cancel$/ }).click();
    await page.waitForFunction(() => !document.getElementById('dialogLayer').classList.contains('open'));
    assert(requests.filter((r) => r.path === '/api/processes/terminate').length === 0, 'cancel terminate sent request');
    await win.locator('#nativeProcessesList .process-row button', { hasText: 'Terminate' }).first().click();
    await clickDialogButton('nativeTerminateConfirm');
    await page.waitForFunction(() => /exited/.test(document.querySelector('#nativeProcessesList').textContent), null, { timeout: 5000 });
    const term = lastReq('/api/processes/terminate', 'POST');
    assert(term && term.body.id === 'proc-1', 'terminate payload: ' + JSON.stringify(term && term.body));
    await closeAll();
  });

  await t('Minecraft: Java, launchers, instance select/detail, missing deps, logs, approved launch, stop, Microsoft auth note', async () => {
    await openApp('minecraft');
    const win = appWindow('minecraft');
    await page.waitForFunction(() => { const w = HZ_OS.wm.findByApp('minecraft'); return w && /Default Java version/.test(w.contentEl.textContent); }, null, { timeout: 8000 });
    const text = await win.locator('#mcBody').innerText();
    assert(/17\.0\.9/.test(text) && /Mock JDK/.test(text) && /64-bit x86 \(x86_64\)/.test(text), 'java detection missing');
    assert(/PrismLauncher/.test(text) && /\/usr\/bin\/prismlauncher/.test(text), 'launcher missing');
    assert(/Mock GPU renderer/.test(text) && /Mock graphics note/.test(text), 'graphics missing');
    assert(/Sign in to Microsoft only inside your launcher/.test(text) && /never asks for your Microsoft password/.test(text) && /never reads or stores launcher account tokens/.test(text), 'auth ownership note missing');
    const instButtons = win.locator('#mcInstanceList [data-mc-instance]');
    assert((await instButtons.count()) === 2, 'instances count');
    await win.locator('[data-mc-instance="inst-2"]').click();
    let detail = await win.locator('#mcInstanceDetail').innerText();
    assert(/Creative Test/.test(detail) && /1\.21/.test(detail) && /4096 MB/.test(detail), 'inst-2 detail: ' + detail.slice(0, 150));
    const beforeLaunch = requests.filter((r) => r.path === '/api/minecraft/launch').length;
    await win.locator('#mcLaunchBtn').click();
    await page.waitForSelector('#mcLaunchConfirm');
    await page.locator('.hz-dialog .dialog-foot button', { hasText: /^Cancel$/ }).click();
    await page.waitForFunction(() => !document.getElementById('dialogLayer').classList.contains('open'));
    assert(requests.filter((r) => r.path === '/api/minecraft/launch').length === beforeLaunch, 'cancel minecraft launch sent request');
    // select instance with missing deps
    await win.locator('[data-mc-instance="inst-1"]').click();
    detail = await win.locator('#mcInstanceDetail').innerText();
    assert(/Missing dependencies: fabric-api 0\.92; modmenu 9\.0/.test(detail), 'missing dependencies not shown: ' + detail.slice(0, 200));
    assert(/\/minecraft\/logs/.test(detail) && /instance\.cfg/.test(detail), 'settings/logs paths missing');
    await win.locator('#mcLaunchBtn').click();
    await page.waitForSelector('#mcLaunchConfirm');
    const dlgText = await page.locator('.hz-dialog').innerText();
    assert(/missing dependencies/i.test(dlgText) && /Microsoft sign-in is handled only by your launcher/i.test(dlgText), 'launch confirm warning');
    await clickDialogButton('mcLaunchConfirm');
    await page.waitForFunction(() => /Tracked process running/.test(document.querySelector('#mcInstanceDetail').textContent), null, { timeout: 5000 });
    const launch = lastReq('/api/minecraft/launch', 'POST');
    assert(launch && launch.body.instanceId === 'inst-1' && launch.body.approve === true, 'minecraft launch payload: ' + JSON.stringify(launch && launch.body));
    // logs
    await win.locator('#mcLogsBtn').click();
    await page.waitForSelector('.hz-dialog .log-pre');
    const logDlg = await page.locator('.hz-dialog').innerText();
    assert(/Logs — Survival 1\.20/.test(logDlg) && /latest\.log/.test(logDlg) && /Mock Minecraft log for inst-1/.test(logDlg) && /read-only/.test(logDlg), 'minecraft logs dialog');
    await page.locator('.hz-dialog .dialog-foot button', { hasText: /^Close$/ }).click();
    await page.waitForFunction(() => !document.getElementById('dialogLayer').classList.contains('open'));
    // stop
    assert(await win.locator('#mcStopBtn').isEnabled(), 'Stop button should be enabled while tracked process runs');
    await win.locator('#mcStopBtn').click();
    await page.waitForSelector('#mcStopConfirm');
    await clickDialogButton('mcStopConfirm');
    await page.waitForFunction(() => /Tracked process running/.test(document.querySelector('#mcInstanceDetail').textContent) === false, null, { timeout: 5000 });
    const term = lastReq('/api/processes/terminate', 'POST');
    assert(term && /^proc-/.test(term.body.id), 'minecraft stop terminate payload');
    assert(await win.locator('#mcStopBtn').isDisabled(), 'Stop should disable after process stopped');
    await closeAll();
  });

  await t('Wine & BAT: status/prefixes, BAT source/hash review, cancel no request, approved BAT run with payload, logs, .sh refused, .exe approval', async () => {
    await openApp('wine');
    const win = appWindow('wine');
    await page.waitForFunction(() => { const w = HZ_OS.wm.findByApp('wine'); return w && /Wine version/.test(w.contentEl.textContent); }, null, { timeout: 8000 });
    const body = await win.locator('#wineBody').innerText();
    assert(/wine-9\.0-mock/.test(body) && /\/usr\/bin\/wine/.test(body) && /\/home\/mock\/\.wine \(win64\)/.test(body), 'wine status missing: ' + body.slice(0, 200));
    assert(/never attempts silent administrator rights/.test(body) && /never auto-runs a \.bat file/.test(body), 'wine safety panel missing');
    assert((await win.locator('#winePrefix option').count()) >= 1, 'prefix options');
    await win.locator('#winePrefix').selectOption('default');
    await win.locator('#wineWorkDir').selectOption('/home/mock/Documents');
    await page.fill('#wineBatPath', '/home/mock/Downloads/hello.bat');
    assert(await win.locator('#wineRunBatBtn').isDisabled(), 'Run BAT should be disabled before inspection');
    await win.locator('#wineInspectBatBtn').click();
    await page.waitForSelector('#wineBatSource');
    const srcText = await win.locator('#wineBatSource').innerText();
    assert(srcText.includes('@echo off') && srcText.includes('echo hello from mock'), 'BAT source not shown');
    const insp = await win.locator('#wineBatResult').innerText();
    assert(/Windows batch file \(\.bat\/\.cmd\)/.test(insp) && /bathash456/.test(insp) && /hello\.bat/.test(insp), 'inspection metadata: ' + insp.slice(0, 250));
    assert(await win.locator('#wineRunBatBtn').isEnabled(), 'Run BAT should enable after review with prefix');
    // cancel
    const beforeBat = requests.filter((r) => r.path === '/api/wine/run').length;
    await win.locator('#wineRunBatBtn').click();
    await page.waitForSelector('#wineRunBatConfirm');
    const confirmText = await page.locator('.hz-dialog').innerText();
    assert(/hello\.bat/.test(confirmText) && /\/home\/mock\/Documents/.test(confirmText) && /bathash456/.test(confirmText) && /\/home\/mock\/\.wine/.test(confirmText), 'BAT confirm details: ' + confirmText.slice(0, 250));
    await page.locator('.hz-dialog .dialog-foot button', { hasText: /^Cancel$/ }).click();
    await page.waitForFunction(() => !document.getElementById('dialogLayer').classList.contains('open'));
    assert(requests.filter((r) => r.path === '/api/wine/run').length === beforeBat, 'cancel BAT run sent request');
    await win.locator('#wineRunBatBtn').click();
    await clickDialogButton('wineRunBatConfirm');
    await page.waitForFunction(() => /proc-\d+/.test(document.querySelector('#wineRunResult').textContent), null, { timeout: 5000 });
    const run = lastReq('/api/wine/run', 'POST');
    assert(run && run.body.kind === 'bat' && run.body.path === '/home/mock/Downloads/hello.bat' && run.body.prefixId === 'default' && run.body.workDir === '/home/mock/Documents' && run.body.approve === true && run.body.sourceHash === 'bathash456', 'BAT run payload: ' + JSON.stringify(run && run.body));
    // show output
    await win.locator('#wineShowOutputBtn').click();
    await page.waitForSelector('#wineStdout');
    assert(/Mock wine cmd stdout line/.test(await win.locator('#wineStdout').innerText()) && /Mock wine cmd stderr line/.test(await win.locator('#wineStderr').innerText()), 'wine stdout/stderr missing');
    // Linux shell script must be distinguished and refused
    const runBeforeSh = requests.filter((r) => r.path === '/api/wine/run').length;
    await page.fill('#wineBatPath', '/home/mock/Downloads/script.sh');
    assert(await win.locator('#wineRunBatBtn').isDisabled(), 'changing BAT path must invalidate review and disable run');
    await win.locator('#wineInspectBatBtn').click();
    await page.waitForFunction(() => /Linux shell script/.test(document.querySelector('#wineBatResult').textContent), null, { timeout: 5000 });
    const shText = await win.locator('#wineBatResult').innerText();
    assert(/Linux shell script — not a BAT file/.test(shText) && /will not run it as BAT/.test(shText), 'shell script distinction: ' + shText.slice(0, 200));
    assert(await win.locator('#wineRunBatBtn').isDisabled(), 'Run BAT must remain disabled for .sh');
    assert(requests.filter((r) => r.path === '/api/wine/run').length === runBeforeSh, '.sh inspection triggered wine run');
    // .exe path validation + approval
    await page.fill('#wineExePath', '/home/mock/Downloads/notexe.txt');
    assert(await win.locator('#wineRunExeBtn').isDisabled(), 'Run .exe must reject non-.exe path');
    await page.fill('#wineExePath', '/home/mock/Downloads/setup.exe');
    assert(await win.locator('#wineRunExeBtn').isEnabled(), 'Run .exe should enable for .exe path with prefix');
    const beforeExe = requests.filter((r) => r.path === '/api/wine/run').length;
    await win.locator('#wineRunExeBtn').click();
    await page.waitForSelector('#wineRunExeConfirm');
    const exeDlg = await page.locator('.hz-dialog').innerText();
    assert(/setup\.exe/.test(exeDlg) && /no host shell/.test(exeDlg) && /never requested silently/.test(exeDlg), 'exe confirm text');
    await page.locator('.hz-dialog .dialog-foot button', { hasText: /^Cancel$/ }).click();
    await page.waitForFunction(() => !document.getElementById('dialogLayer').classList.contains('open'));
    assert(requests.filter((r) => r.path === '/api/wine/run').length === beforeExe, 'cancel exe sent request');
    await win.locator('#wineRunExeBtn').click();
    await clickDialogButton('wineRunExeConfirm');
    await page.waitForFunction(() => /setup\.exe/.test(document.querySelector('#wineRunResult').textContent), null, { timeout: 5000 });
    const exeRun = lastReq('/api/wine/run', 'POST');
    assert(exeRun && exeRun.body.kind === 'exe' && exeRun.body.path === '/home/mock/Downloads/setup.exe' && exeRun.body.prefixId === 'default' && exeRun.body.approve === true && !('sourceHash' in exeRun.body), 'EXE run payload: ' + JSON.stringify(exeRun && exeRun.body));
    await closeAll();
  });

  await t('Native Files: approved roots only, read/edit/save, mkdir, rename, delete via approved-dir APIs; switch to browser VFS', async () => {
    await openApp('linux');
    await page.waitForSelector('#nativeRootsList button');
    await appWindow('linux').locator('#nativeRootsList .list-item', { hasText: 'Documents' }).locator('button', { hasText: 'Open in Files' }).click();
    await page.waitForSelector('.hz-window[data-app-id="files"]');
    const win = appWindow('files');
    try { await page.waitForFunction(() => { const w = HZ_OS.wm.findByApp('files'); const c = w && w.contentEl && w.contentEl.querySelector('#filesCrumb'); return c && /Documents \//.test(c.textContent); }, null, { timeout: 8000 }); }
    catch (e) {
      const diag = await page.evaluate(() => { const w = HZ_OS.wm.findByApp('files'); return { text: w ? w.contentEl.innerText.slice(0, 400) : 'no window', crumb: w && w.contentEl.querySelector('#filesCrumb') ? w.contentEl.querySelector('#filesCrumb').textContent : null, native: HZ_OS.native.getState() }; });
      throw new Error('native Files crumb failed: ' + JSON.stringify(diag));
    }
    await page.waitForSelector('.file-row');
    let rows = await win.locator('.file-row .fi-name').allTextContents();
    assert(rows.includes('notes.txt') && rows.includes('Projects'), 'native root listing: ' + rows.join(','));
    // read/edit/save
    await win.locator('.file-row', { hasText: 'notes.txt' }).dblclick();
    await page.waitForSelector('#filesNativeEditor');
    assert((await page.inputValue('#filesNativeEditor')) === 'Mock native file content.\nSecond line.', 'native file content');
    await page.fill('#filesNativeEditor', 'Edited via native mock.');
    await page.locator('.hz-dialog .dialog-foot button', { hasText: /^Save$/ }).click();
    await page.waitForFunction(() => !document.getElementById('filesNativeEditor'));
    const write = lastReq('/api/fs/write', 'POST');
    assert(write && write.body.root === 'documents' && write.body.path === '/notes.txt' && write.body.content === 'Edited via native mock.' && write.body.encoding === 'utf8', 'fs write payload: ' + JSON.stringify(write && write.body));
    await win.locator('.file-row', { hasText: 'notes.txt' }).dblclick();
    await page.waitForSelector('#filesNativeEditor');
    assert((await page.inputValue('#filesNativeEditor')) === 'Edited via native mock.', 'native edit not saved');
    await page.keyboard.press('Escape');
    // mkdir
    await win.locator('[data-files="new-folder"]').click();
    await page.waitForSelector('#filesFolderName');
    await page.fill('#filesFolderName', 'NewDir');
    await page.click('#hfDialogPromptConfirm');
    await page.waitForSelector('.file-row:has-text("NewDir")');
    const mkdir = lastReq('/api/fs/mkdir', 'POST');
    assert(mkdir && mkdir.body.root === 'documents' && mkdir.body.path === '/NewDir', 'mkdir payload: ' + JSON.stringify(mkdir && mkdir.body));
    // rename Projects
    await win.locator('.file-row', { hasText: 'Projects' }).click();
    await win.locator('[data-files="rename"]').click();
    await page.waitForSelector('#filesRenameName');
    await page.fill('#filesRenameName', 'RenamedProjects');
    await page.click('#hfDialogPromptConfirm');
    await page.waitForSelector('.file-row:has-text("RenamedProjects")');
    const ren = lastReq('/api/fs/rename', 'POST');
    assert(ren && ren.body.root === 'documents' && ren.body.path === '/Projects' && ren.body.newName === 'RenamedProjects', 'rename payload: ' + JSON.stringify(ren && ren.body));
    // delete NewDir
    await win.locator('.file-row', { hasText: 'NewDir' }).click();
    await win.locator('[data-files="delete"]').click();
    await page.waitForSelector('#hfDialogConfirmBtn');
    await page.click('#hfDialogConfirmBtn');
    await page.waitForFunction(() => ![...document.querySelectorAll('#filesMain .fi-name')].some((n) => n.textContent === 'NewDir'));
    const del = lastReq('/api/fs/delete', 'POST');
    assert(del && del.body.root === 'documents' && del.body.path === '/NewDir', 'delete payload: ' + JSON.stringify(del && del.body));
    // switch root to Downloads
    await win.locator('#filesSide .list-item', { hasText: 'Downloads' }).click();
    await page.waitForSelector('.file-row:has-text("hello.bat")');
    rows = await win.locator('.file-row .fi-name').allTextContents();
    assert(rows.includes('hello.bat') && rows.includes('script.sh') && rows.includes('setup.exe'), 'downloads listing: ' + rows.join(','));
    // switch back to browser VFS
    await win.locator('[data-files="mode"]').click();
    await page.waitForFunction(() => /\/Home/.test(document.querySelector('#filesCrumb').textContent));
    await closeAll();
  });

  await t('Store with native runtime: package status, native install cancel/approve payloads, launch, uninstall', async () => {
    await openApp('store');
    const win = appWindow('store');
    await page.waitForFunction(() => { const w = HZ_OS.wm.findByApp('store'); return w && /Detected package manager: apt/.test(w.contentEl.querySelector('#storeStatus').textContent); }, null, { timeout: 8000 });
    await page.waitForSelector('.store-card');
    const status = await win.locator('#storeStatus').innerText();
    assert(/Native runtime connected/.test(status) && /apt/.test(status), 'store native status: ' + status);
    await page.fill('#storeSearch', 'gimp');
    await page.waitForFunction(() => document.querySelectorAll('.store-card').length === 1);
    const card = win.locator('.store-card[data-store-item="gimp"]');
    assert(/Install…/.test(await card.innerText()), 'gimp should offer Install… when paired');
    const before = requests.filter((r) => r.path === '/api/packages/install').length;
    await card.locator('.card-actions button', { hasText: 'Install…' }).click();
    await page.waitForSelector('#storeNativeConfirm');
    const dlgText = await page.locator('.hz-dialog').innerText();
    assert(/does not collect passwords/.test(dlgText) && /host package manager/.test(dlgText), 'native install confirmation text');
    await page.locator('.hz-dialog .dialog-foot button', { hasText: /^Cancel$/ }).click();
    await page.waitForFunction(() => !document.getElementById('dialogLayer').classList.contains('open'));
    await sleep(150);
    assert(requests.filter((r) => r.path === '/api/packages/install').length === before, 'cancel native install sent request');
    await card.locator('.card-actions button', { hasText: 'Install…' }).click();
    await clickDialogButton('storeNativeConfirm');
    await page.waitForFunction(() => /Installed/.test(document.querySelector('.store-card[data-store-item="gimp"]').textContent), null, { timeout: 6000 });
    const inst = lastReq('/api/packages/install', 'POST');
    assert(inst && inst.body.packageId === 'gimp' && inst.body.approve === true, 'package install payload: ' + JSON.stringify(inst && inst.body));
    // launch installed native package
    await win.locator('.store-card[data-store-item="gimp"] .card-actions button', { hasText: /^Launch$/ }).click();
    await page.waitForSelector('#storeLaunchConfirm');
    await clickDialogButton('storeLaunchConfirm');
    await page.waitForFunction(() => /Started approved application gimp/.test(document.getElementById('toastWrap').textContent), null, { timeout: 5000 });
    const launch = lastReq('/api/apps/launch', 'POST');
    assert(launch && launch.body.appId === 'gimp' && launch.body.approve === true, 'store launch payload: ' + JSON.stringify(launch && launch.body));
    // uninstall
    await win.locator('.store-card[data-store-item="gimp"] .card-actions button', { hasText: 'Uninstall' }).click();
    await page.waitForSelector('#storeNativeConfirm');
    const udlg = await page.locator('.hz-dialog').innerText();
    assert(/will not silently elevate rights/.test(udlg), 'uninstall confirmation text');
    await clickDialogButton('storeNativeConfirm');
    await page.waitForFunction(() => /Install…/.test(document.querySelector('.store-card[data-store-item="gimp"]').textContent), null, { timeout: 6000 });
    const uninst = lastReq('/api/packages/uninstall', 'POST');
    assert(uninst && uninst.body.packageId === 'gimp' && uninst.body.approve === true, 'package uninstall payload: ' + JSON.stringify(uninst && uninst.body));
    await closeAll();
  });

  await t('token stays in memory/sessionStorage only (not IndexedDB/backup), reload restores native session, reset disconnects', async () => {
    const stored = await page.evaluate(() => sessionStorage.getItem('hz.native.session'));
    assert(stored && stored.includes(TOKEN), 'sessionStorage token missing');
    const idbDump = await page.evaluate(() => new Promise((resolve, reject) => {
      const req = indexedDB.open('hz-os-db', 1);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result; const out = {};
        const stores = ['kv', 'vfs']; let pending = stores.length;
        for (const store of stores) {
          const tx = db.transaction(store, 'readonly'); const r = tx.objectStore(store).getAll();
          r.onsuccess = () => { out[store] = r.result; if (--pending === 0) resolve(JSON.stringify(out)); };
          r.onerror = () => reject(r.error);
        }
      };
    }));
    assert(!idbDump.includes(TOKEN), 'native token leaked into IndexedDB');
    assert(!/"password"|"refreshToken"|"microsoftPassword"/i.test(idbDump), 'credential-like keys in IndexedDB');
    const backup = await page.evaluate(() => HZ_OS.exportBackup());
    const backupStr = JSON.stringify(backup);
    assert(backup.containsCredentials === false, 'backup containsCredentials flag');
    assert(!backupStr.includes(TOKEN) && !backupStr.includes('MOCK-CODE'), 'native token/code leaked into backup');
    // reload: sessionStorage token restores pairing without a new /api/pair
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitBoot();
    await page.waitForFunction(() => HZ_OS.native.getState().connected, null, { timeout: 8000 });
    assert(/Native: connected/.test(await page.locator('#nativeIndicatorText').innerText()), 'tray after reload');
    const pairCount = requests.filter((r) => r.path === '/api/pair').length;
    assert(pairCount === 2, 'reload should not call /api/pair again; count=' + pairCount);
    await openApp('linux');
    await page.waitForFunction(() => { const w = HZ_OS.wm.findByApp('linux'); return w && /Mock Linux 1\.0/.test(w.contentEl.textContent); }, null, { timeout: 8000 });
    await closeAll();
    // reset disconnects native pairing and clears sessionStorage
    await openApp('settings');
    const win = appWindow('settings');
    await win.locator('#settingsResetBtn').click();
    await page.waitForSelector('#settingsResetConfirm');
    await page.click('#settingsResetConfirm');
    await page.waitForFunction(() => /HZ OS reset complete/.test(document.querySelector('#settingsDataResult').textContent), null, { timeout: 8000 });
    assert(!(await page.evaluate(() => HZ_OS.native.getState().paired)), 'reset did not unpair');
    assert((await page.evaluate(() => sessionStorage.getItem('hz.native.session'))) === null, 'reset did not clear session token');
    assert(/Native: not paired/.test(await page.locator('#nativeIndicatorText').innerText()), 'tray after reset');
    assert(lastReq('/api/unpair', 'POST'), 'reset did not call /api/unpair');
    await closeAll();
  });

  await t('all native requests used the allowed Origin; no page errors or unexpected dialogs; mock contract checks', async () => {
    assert(requests.length > 20, 'too few mock native requests: ' + requests.length);
    assert(preflights.length > 0 && preflights.every((p) => p.origin === BASE), 'preflight origins: ' + JSON.stringify(preflights.slice(0, 3)));
    assert(errors.length === 0, 'page errors: ' + errors.join(' || '));
    assert(dialogs.length === 0, 'unexpected JS dialogs: ' + dialogs.join(' || '));
    const unexpectedConsoleErrors = consoleErrors.filter((line) => !/Failed to load resource: the server responded with a status of 401/.test(line));
    assert(unexpectedConsoleErrors.length === 0, 'console errors: ' + unexpectedConsoleErrors.slice(0, 5).join(' || '));
    // Every approval-gated action that reached the mock carried approve: true and the exact payload fields.
    for (const pathName of ['/api/apps/launch', '/api/minecraft/launch', '/api/wine/run', '/api/packages/install', '/api/packages/uninstall']) {
      const hits = requests.filter((r) => r.path === pathName && r.method === 'POST');
      assert(hits.length >= 1, 'no requests recorded for ' + pathName);
      assert(hits.every((r) => r.body && r.body.approve === true), 'approval missing for ' + pathName);
    }
    // Mock endpoints exercised cover the full declared API surface.
    const seen = new Set(requests.map((r) => r.method + ' ' + r.path));
    const expected = ['POST /api/pair', 'GET /api/status', 'GET /api/apps', 'POST /api/apps/launch', 'GET /api/processes', 'GET /api/processes/logs', 'POST /api/processes/terminate', 'GET /api/fs/roots', 'GET /api/fs/list', 'GET /api/fs/read', 'POST /api/fs/write', 'POST /api/fs/mkdir', 'POST /api/fs/rename', 'POST /api/fs/delete', 'GET /api/minecraft/status', 'GET /api/minecraft/logs', 'POST /api/minecraft/launch', 'GET /api/wine/status', 'GET /api/wine/bat-source', 'POST /api/wine/run', 'GET /api/packages', 'POST /api/packages/install', 'POST /api/packages/uninstall', 'POST /api/unpair'];
    const missing = expected.filter((e) => !seen.has(e));
    assert(missing.length === 0, 'mock endpoints not exercised: ' + missing.join(', '));
  });
} finally {
  try { if (browser) await browser.close(); } catch {}
  try { projectServer.kill(); } catch {}
  try { await new Promise((r) => mockServer.close(r)); } catch {}
}

const total = passed + failures.length;
console.log(`\nHZ OS native-mock tests: ${passed}/${total} checks passed.`);
if (failures.length) {
  console.error('Failed checks:\n - ' + failures.join('\n - '));
  process.exit(1);
}
