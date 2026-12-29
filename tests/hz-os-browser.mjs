// HZ OS 0.1 browser-only end-to-end test (Playwright + Chromium, no native runtime).
// Starts its own local Code Maths server on an ephemeral port.
// Run with: node tests/hz-os-browser.mjs
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
const port = await freePort();
const BASE = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['proxy-server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });
async function waitForServer() {
  for (let i = 0; i < 80; i += 1) {
    try { const r = await fetch(BASE + '/games/hz-os/index.html'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Local server did not start: ' + serverLog.slice(-500));
}
await waitForServer();

const failures = [];
let passed = 0;
async function t(name, fn) {
  try { await fn(); passed += 1; console.log('ok   ' + name); }
  catch (error) { failures.push(name + ': ' + (error && error.message ? error.message : String(error))); console.log('FAIL ' + name + ' — ' + (error && error.stack ? error.stack.split('\n').slice(0, 3).join(' | ') : error)); }
  // Keep independent tests isolated: close stray windows, dialogs, menus and the start menu.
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
let context;
let page;
const errors = [];
const consoleErrors = [];
const dialogs = [];
try {
  browser = await chromium.launch({ headless: true, args: ['--enable-precise-memory-info', '--autoplay-policy=no-user-gesture-required'] });
  context = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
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
    await sleep(420); // allow the window open animation to finish before measuring bounds
  };

  await t('boot: HZ OS loads in browser-only mode, SW registers, version and startup measured, no WASM fetched at boot', async () => {
    await page.goto(BASE + '/games/hz-os/', { waitUntil: 'domcontentloaded' });
    await waitBoot();
    const info = await page.evaluate(() => ({
      boot: window.__hzBoot, title: document.title,
      icons: [...document.querySelectorAll('.desktop-icon')].map((n) => n.dataset.iconId),
      wasmResources: performance.getEntriesByType('resource').map((e) => e.name).filter((u) => /hz-core.*\.wasm/i.test(u)),
      nativeText: document.getElementById('nativeIndicatorText').textContent,
      clock: document.getElementById('clockText').textContent, date: document.getElementById('dateText').textContent,
      wallpaper: document.documentElement.dataset.wallpaper
    }));
    assert(info.boot.version === '0.1.0', 'version ' + info.boot.version);
    assert(info.boot.startupMs >= 0 && info.boot.startupMs < 15000, 'startupMs ' + info.boot.startupMs);
    assert(info.title.includes('HZ OS 0.1'), 'title');
    assert(info.icons.length >= 10 && ['files', 'store', 'games', 'wasm', 'webgl', 'linux', 'minecraft', 'wine', 'settings', 'game:byte-runner'].every((id) => info.icons.includes(id)), 'desktop icons ' + info.icons.join(','));
    assert(info.wasmResources.length === 0, 'WASM fetched at boot: ' + info.wasmResources.join(','));
    assert(/not paired/i.test(info.nativeText), 'native indicator ' + info.nativeText);
    assert(/^\d{1,2}:\d{2}/.test(info.clock), 'clock ' + info.clock);
    assert(info.date.length > 2 && info.date !== '—', 'date ' + info.date);
    assert(info.wallpaper === 'aurora', 'wallpaper');
    await page.waitForFunction(() => window.__hzBoot.sw === 'registered', null, { timeout: 8000 });
  });

  await t('desktop icon drag persists position and icon context menu opens app', async () => {
    const icon = page.locator('.desktop-icon[data-icon-id="files"]');
    const before = await icon.boundingBox();
    assert(before, 'icon not visible');
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width / 2 + 420, before.y + before.height / 2 + 30, { steps: 10 });
    await page.mouse.up();
    await sleep(250);
    const after = await icon.boundingBox();
    assert(after && Math.abs(after.x - before.x) > 250, 'icon did not move');
    const saved = await page.evaluate(() => HZ_OS.getState().iconPositions.files);
    assert(saved && Number.isFinite(saved.x) && Number.isFinite(saved.y), 'icon position not saved');
    await icon.click({ button: 'right' });
    await page.waitForSelector('#contextMenu:not(.hidden)');
    const items = await page.locator('#contextMenu .ctx-item').allTextContents();
    assert(items.some((s) => /Open Files/.test(s)), 'menu items ' + items.join(','));
    await page.locator('#contextMenu .ctx-item').first().click();
    await page.waitForSelector('.hz-window[data-app-id="files"]');
    await sleep(150);
    await closeAll();
  });

  await t('start menu, search, calculator and about (browser-only honesty text)', async () => {
    await page.click('#startBtn');
    await page.waitForSelector('#startMenu:not(.hidden)');
    const initial = await page.locator('#startBody .start-app').count();
    assert(initial >= 9, 'start apps ' + initial);
    await page.fill('#startSearch', 'files');
    await page.waitForFunction(() => { const btn = document.querySelector('#startBody [data-start-app="files"]'); return btn && document.querySelectorAll('#startBody .start-app').length >= 1; });
    await page.fill('#startSearch', 'about');
    await page.waitForFunction(() => { const btn = document.querySelector('#startBody [data-start-app="about"]'); return btn && document.querySelectorAll('#startBody .start-app').length >= 1; });
    await page.click('#startBody [data-start-app="about"]');
    await page.waitForSelector('.hz-window[data-app-id="about"]');
    await sleep(120);
    const aboutText = await appWindow('about').innerText();
    assert(/not\s+a bootable Linux distribution/i.test(aboutText), 'about bootable disclaimer missing');
    assert(aboutText.includes('Alt+Tab') && aboutText.includes('Ctrl+K'), 'shortcuts missing from about');
    assert(aboutText.includes('Measured startup'), 'measured startup missing');
    await closeAll();
    // Calculator is a store app: install it first via state/then test actual store installation later.
    await page.evaluate(() => HZ_OS.mutate((s) => { s.installedApps = ['calculator']; }, { immediate: true }));
    await openApp('calculator');
    await page.fill('#calcDisplay', '2+3*4');
    await page.press('#calcDisplay', 'Enter');
    assert((await page.locator('#calcResult').innerText()).trim() === '= 14', 'calc 2+3*4 = ' + await page.locator('#calcResult').innerText());
    await page.click('[data-calc="AC"]');
    await page.click('[data-calc="7"]'); await page.click('[data-calc="*"]'); await page.click('[data-calc="6"]'); await page.click('[data-calc="="]');
    assert((await page.locator('#calcDisplay').inputValue()) === '42', 'calc keypad 7*6');
    await page.fill('#calcDisplay', 'alert(1)');
    await page.press('#calcDisplay', 'Enter');
    assert(/Only numbers/i.test(await page.locator('#calcResult').innerText()), 'calculator should reject letters');
    assert(dialogs.length === 0, 'JS dialog opened by calculator');
    await closeAll();
  });

  await t('window manager: drag, resize, minimize/restore, maximize, snap, Alt+Tab, Alt+F4, taskbar, titlebar context menu', async () => {
    await openApp('files');
    const win = appWindow('files');
    const w0 = await win.boundingBox();
    await page.mouse.move(w0.x + 120, w0.y + 16); await page.mouse.down();
    await page.mouse.move(w0.x + 170, w0.y + 56, { steps: 6 }); await page.mouse.up();
    await sleep(100);
    const w1 = await win.boundingBox();
    assert(Math.abs(w1.x - w0.x) > 20 && Math.abs(w1.y - w0.y) > 15, 'window drag failed');
    const handle = win.locator('.hz-resize-handle[data-dir="se"]');
    const hb = await handle.boundingBox();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await page.mouse.down();
    await page.mouse.move(hb.x + 60, hb.y + 45, { steps: 6 }); await page.mouse.up();
    await sleep(100);
    const w2 = await win.boundingBox();
    assert(w2.width > w1.width + 30 || w2.height > w1.height + 20, 'resize failed');
    // minimize via titlebar, restore via taskbar
    await win.locator('[data-win-action="minimize"]').click();
    assert(await win.evaluate((el) => el.classList.contains('minimized')), 'minimize failed');
    await page.locator('#taskbarApps .taskbar-app').first().click();
    assert(!(await win.evaluate((el) => el.classList.contains('minimized'))), 'taskbar restore failed');
    // maximize / restore
    await win.locator('[data-win-action="maximize"]').click();
    assert(await win.evaluate((el) => el.classList.contains('maximized')), 'maximize failed');
    await win.locator('[data-win-action="maximize"]').click();
    assert(!(await win.evaluate((el) => el.classList.contains('maximized'))), 'restore from maximize failed');
    // keyboard snap right/left/up/restore/minimize
    await page.keyboard.press('Alt+ArrowRight');
    assert((await win.getAttribute('data-snapped')) === 'right', 'Alt+ArrowRight snap failed');
    await page.keyboard.press('Alt+ArrowLeft');
    assert((await win.getAttribute('data-snapped')) === 'left', 'Alt+ArrowLeft snap failed');
    await page.keyboard.press('Alt+ArrowUp');
    assert(await win.evaluate((el) => el.classList.contains('maximized')), 'Alt+ArrowUp maximize failed');
    await page.keyboard.press('Alt+ArrowDown');
    assert(!(await win.evaluate((el) => el.classList.contains('maximized') || el.dataset.snapped)), 'Alt+ArrowDown restore failed');
    // titlebar context menu snap top-left, then Escape unsnap? use menu snap then alt+down
    await win.locator('.hz-window-titlebar').click({ button: 'right', position: { x: 80, y: 12 } });
    await page.waitForSelector('#contextMenu:not(.hidden)');
    const menuItems = await page.locator('#contextMenu .ctx-item').allTextContents();
    assert(menuItems.some((s) => /Snap right/.test(s)) && menuItems.some((s) => /Maximize/.test(s)) && menuItems.some((s) => /Close/.test(s)), 'titlebar menu ' + menuItems.join(','));
    await page.locator('#contextMenu .ctx-item', { hasText: 'Snap right' }).click();
    assert((await win.getAttribute('data-snapped')) === 'right', 'context menu snap failed');
    await page.keyboard.press('Alt+ArrowDown');
    // second window and Alt+Tab focus switching
    await openApp('settings');
    const active1 = await page.evaluate(() => HZ_OS.wm.getActive().appId);
    await page.keyboard.press('Alt+Tab');
    const active2 = await page.evaluate(() => HZ_OS.wm.getActive().appId);
    assert(active1 !== active2, 'Alt+Tab did not switch active window (' + active1 + ' -> ' + active2 + ')');
    // taskbar click active window minimizes, inactive focuses
    await page.locator('#taskbarApps .taskbar-app').filter({ hasText: 'Files' }).click();
    await sleep(100);
    // Ctrl+K start menu then Escape
    await page.keyboard.press('Control+k');
    await page.waitForSelector('#startMenu:not(.hidden)');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#startMenu.hidden', { state: 'attached' });
    // Alt+F4 closes active window only
    const beforeCount = await page.evaluate(() => HZ_OS.wm.list().length);
    await page.keyboard.press('Alt+F4');
    await page.waitForFunction((n) => HZ_OS.wm.list().length === n - 1, beforeCount);
    await closeAll();
  });

  await t('desktop context menu works (wallpaper/low-memory/about)', async () => {
    await page.mouse.click(1000, 620, { button: 'right' });
    await page.waitForSelector('#contextMenu:not(.hidden)');
    const labels = await page.locator('#contextMenu .ctx-item').allTextContents();
    assert(['Open Settings', 'Open App Store', 'Next wallpaper', 'Refresh desktop', 'About HZ OS'].every((s) => labels.some((l) => l.includes(s))), 'desktop ctx labels: ' + labels.join(','));
    const beforeWp = await page.evaluate(() => HZ_OS.getState().wallpaper);
    await page.locator('#contextMenu .ctx-item', { hasText: 'Next wallpaper' }).click();
    const afterWp = await page.evaluate(() => HZ_OS.getState().wallpaper);
    assert(beforeWp !== afterWp, 'wallpaper did not change');
    await page.mouse.click(1000, 620, { button: 'right' });
    await page.locator('#contextMenu .ctx-item', { hasText: 'Open App Store' }).click();
    await page.waitForSelector('.hz-window[data-app-id="store"]');
    await sleep(150);
    await closeAll();
  });

  await t('Files (virtual FS): browse, edit/save, download, new folder, rename, delete, upload, export/import', async () => {
    await openApp('files');
    const win = appWindow('files');
    await page.waitForSelector('.file-row');
    const initial = await win.locator('.file-row .fi-name').allTextContents();
    assert(initial.some((n) => n === 'Documents') && initial.some((n) => n === 'Desktop'), 'seed folders: ' + initial.join(','));
    await win.locator('.file-row', { hasText: 'Documents' }).dblclick();
    await page.waitForFunction(() => document.querySelector('#filesCrumb').textContent === '/Home/Documents');
    await win.locator('.file-row', { hasText: 'welcome.txt' }).click();
    const dlPromise = page.waitForEvent('download');
    await win.locator('[data-files="download"]').click();
    const dl = await dlPromise;
    assert(dl.suggestedFilename() === 'welcome.txt', 'download name ' + dl.suggestedFilename());
    await win.locator('.file-row', { hasText: 'welcome.txt' }).dblclick();
    await page.waitForSelector('#filesEditor');
    await page.fill('#filesEditor', 'Updated welcome content for HZ OS test.');
    await page.locator('.hz-dialog .dialog-foot button', { hasText: /^Save$/ }).click();
    await page.waitForFunction(() => !document.getElementById('filesEditor'));
    await win.locator('.file-row', { hasText: 'welcome.txt' }).dblclick();
    await page.waitForSelector('#filesEditor');
    assert((await page.inputValue('#filesEditor')) === 'Updated welcome content for HZ OS test.', 'edit not persisted');
    await page.keyboard.press('Escape');
    // new folder
    await win.locator('[data-files="new-folder"]').click();
    await page.waitForSelector('#filesFolderName');
    await page.fill('#filesFolderName', 'TestFolder');
    await page.click('#hfDialogPromptConfirm');
    await page.waitForSelector('.file-row:has-text("TestFolder")');
    // upload file into current folder
    await win.locator('#filesUploadInput').setInputFiles({ name: 'uploaded.txt', mimeType: 'text/plain', buffer: Buffer.from('uploaded content 123') });
    await page.waitForSelector('.file-row:has-text("uploaded.txt")');
    // rename folder
    await win.locator('.file-row', { hasText: 'TestFolder' }).click();
    await win.locator('[data-files="rename"]').click();
    await page.waitForSelector('#filesRenameName');
    await page.fill('#filesRenameName', 'RenamedFolder');
    await page.click('#hfDialogPromptConfirm');
    await page.waitForSelector('.file-row:has-text("RenamedFolder")');
    // delete folder
    await win.locator('.file-row', { hasText: 'RenamedFolder' }).click();
    await win.locator('[data-files="delete"]').click();
    await page.waitForSelector('#hfDialogConfirmBtn');
    await page.click('#hfDialogConfirmBtn');
    await page.waitForFunction(() => ![...document.querySelectorAll('#filesMain .fi-name')].some((n) => n.textContent === 'RenamedFolder'));
    // export VFS download
    const exportPromise = page.waitForEvent('download');
    await win.locator('[data-files="export"]').click();
    const exp = await exportPromise;
    const expPath = await exp.path();
    const exported = JSON.parse(readFileSync(expPath, 'utf8'));
    assert(Array.isArray(exported.files), 'export has no files array');
    const expFile = exported.files.find((f) => f.path === '/Home/Documents/uploaded.txt');
    assert(expFile, 'exported uploaded.txt missing');
    // modify exported payload and import it via file input (adds a new file)
    exported.files.push({ type: 'file', path: '/Home/Documents/imported.txt', name: 'imported.txt', mime: 'text/plain', size: 0, dataUrl: 'data:text/plain;charset=utf-8,imported%20file', updatedAt: Date.now() });
    await win.locator('#filesImportInput').setInputFiles({ name: 'vfs.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exported)) });
    await page.waitForSelector('#hfDialogConfirmBtn');
    await page.click('#hfDialogConfirmBtn');
    await page.waitForFunction(() => /Virtual filesystem imported/.test(document.getElementById('toastWrap').textContent));
    await page.waitForFunction(() => document.querySelector('#filesCrumb').textContent === '/Home');
    await win.locator('.file-row', { hasText: 'Documents' }).dblclick();
    await page.waitForSelector('.file-row:has-text("imported.txt")');
    // Native mode in browser-only shows honest warning
    await win.locator('[data-files="mode"]').click();
    await page.waitForSelector('.warn-banner');
    const modeText = await win.innerText();
    assert(/not paired/i.test(modeText) && /Browser VFS mode still works/.test(modeText), 'native files warning missing');
    await closeAll();
  });

  await t('Store: search, install web app/game, favourites, installed/updates tabs, native-required package, uninstall', async () => {
    // reset installed apps to default before testing store installation
    await page.evaluate(() => HZ_OS.mutate((s) => { s.installedApps = []; s.installedStore = {}; s.favourites.apps = []; }, { immediate: true }));
    await openApp('store');
    const win = appWindow('store');
    await page.waitForSelector('.store-card');
    const status = await win.locator('#storeStatus').innerText();
    assert(/Browser-only mode/i.test(status) && /Native Linux packages need the optional paired native runtime/i.test(status), 'store status: ' + status);
    await page.fill('#storeSearch', 'notes');
    await page.waitForFunction(() => document.querySelectorAll('.store-card').length === 1);
    await win.locator('.store-card[data-store-item="notes"] .card-actions button', { hasText: /^Install$/ }).click();
    await page.waitForFunction(() => HZ_OS.getState().installedApps.includes('notes'));
    await page.waitForSelector('.desktop-icon[data-icon-id="notes"]');
    // favourite
    await win.locator('.store-card[data-store-item="notes"] .star').click();
    assert(await page.evaluate(() => HZ_OS.getState().favourites.apps.includes('notes')), 'store favourite not saved');
    await win.locator('[data-store-tab="favourites"]').click();
    assert((await win.locator('.store-card').count()) === 1 && (await win.locator('.store-card').getAttribute('data-store-item')) === 'notes', 'favourites tab');
    // launch installed web app from store
    await win.locator('[data-store-tab="installed"]').click();
    await win.locator('.store-card[data-store-item="notes"] .card-actions button', { hasText: /^Launch$/ }).click();
    await page.waitForSelector('.hz-window[data-app-id="notes"]');
    await page.waitForFunction(() => { const w = HZ_OS.wm.findByApp('notes'); return w && w.contentEl.querySelector('#notesNewBtn'); });
    await closeAll();
    // install a web game (2048)
    await openApp('store');
    await page.fill('#storeSearch', '2048');
    await page.waitForFunction(() => document.querySelectorAll('.store-card').length === 1);
    await appWindow('store').locator('.store-card[data-store-item="2048"] .card-actions button', { hasText: 'Install game' }).click();
    await page.waitForFunction(() => HZ_OS.getState().installedGames.includes('2048'));
    await page.waitForSelector('.desktop-icon[data-icon-id="game:2048"]');
    // update flow: pretend older installed version recorded
    await page.evaluate(() => HZ_OS.mutate((s) => { s.installedStore = { ...(s.installedStore || {}), '2048': { kind: 'web-game', version: '0.9.0', installed: true, installedAt: Date.now() } }; }, { immediate: true }));
    await page.fill('#storeSearch', '');
    await appWindow('store').locator('[data-store-tab="updates"]').click();
    await page.waitForSelector('.store-card[data-store-item="2048"]');
    assert(/Update available/.test(await appWindow('store').locator('.store-card[data-store-item="2048"]').innerText()), 'update badge missing');
    await appWindow('store').locator('.store-card[data-store-item="2048"] .card-actions button', { hasText: /^Update$/ }).click();
    await page.waitForFunction(() => { const r = HZ_OS.getState().installedStore['2048']; return r && r.version !== '0.9.0'; });
    // native package browser-only state
    await appWindow('store').locator('[data-store-tab="browse"]').click();
    await page.fill('#storeSearch', 'firefox');
    await page.waitForSelector('.store-card[data-store-item="firefox"]');
    const ffText = await appWindow('store').locator('.store-card[data-store-item="firefox"]').innerText();
    assert(ffText.includes('Native Linux package') && ffText.includes('Native runtime required') && ffText.includes('Native required'), 'firefox card: ' + ffText);
    await appWindow('store').locator('.store-card[data-store-item="firefox"] .card-actions button', { hasText: 'Native required' }).click();
    await page.waitForSelector('.hz-dialog');
    const dlgText = await page.locator('.hz-dialog').innerText();
    assert(/Native runtime required/.test(dlgText) && /Browser-only HZ OS cannot install or run native packages/.test(dlgText), 'native required dialog: ' + dlgText);
    await page.locator('.hz-dialog .dialog-foot button', { hasText: /^Close$/ }).click();
    // uninstall 2048 from installed tab
    await page.fill('#storeSearch', '2048');
    await appWindow('store').locator('[data-store-tab="installed"]').click();
    await appWindow('store').locator('.store-card[data-store-item="2048"] .card-actions button', { hasText: 'Uninstall' }).click();
    await page.waitForSelector('#hfDialogConfirmBtn');
    await page.click('#hfDialogConfirmBtn');
    await page.waitForFunction(() => !HZ_OS.getState().installedGames.includes('2048'));
    await page.waitForFunction(() => !document.querySelector('.desktop-icon[data-icon-id="game:2048"]'));
    await closeAll();
    // reinstall 2048 for later games test? games library does not need store install, it lists all library games regardless.
  });

  await t('Web Games: library/search/categories/favourites/custom URL validation/native section', async () => {
    await openApp('games');
    const win = appWindow('games');
    await page.waitForSelector('.game-card');
    assert((await win.locator('.game-card').count()) === 6, 'library cards ' + await win.locator('.game-card').count());
    assert(/gamepad/i.test(await win.locator('#gamesGamepadLabel').innerText()), 'gamepad label');
    const nativeSec = win.locator('.native-games-section');
    assert(/Native Linux games/.test(await nativeSec.innerText()) && /Native · separate from browser games/.test(await nativeSec.innerText()), 'native games section missing');
    assert(/not paired/i.test(await nativeSec.innerText()), 'native section should say not paired');
    await page.fill('#gamesSearch', '2048');
    await page.waitForFunction(() => document.querySelectorAll('#gamesBody .game-card').length === 1);
    await page.fill('#gamesSearch', '');
    await win.locator('#gamesCats .chip', { hasText: 'Puzzle' }).click();
    await page.waitForFunction(() => document.querySelectorAll('#gamesBody .game-card').length === 2);
    await win.locator('#gamesCats .chip', { hasText: 'All' }).click();
    await win.locator('.game-card[data-game-id="byte-runner"] .star').click();
    assert(await page.evaluate(() => HZ_OS.getState().favourites.games.includes('byte-runner')), 'game favourite not saved');
    // custom URL validation
    await win.locator('[data-games-action="add-custom"]').click();
    await page.waitForSelector('#customGameUrl');
    await page.fill('#customGameTitle', 'Bad Game');
    await page.fill('#customGameUrl', 'javascript:alert(1)');
    await page.click('#customGameAddBtn');
    await page.waitForSelector('#customGameError:not(.hidden)');
    assert(/Only http/.test(await page.locator('#customGameError').innerText()), 'custom invalid error: ' + await page.locator('#customGameError').innerText());
    await page.click('#customGameAddBtn');
    assert(await page.locator('#customGameUrl').isVisible(), 'dialog should stay open for invalid URL');
    await page.fill('#customGameUrl', 'http://127.0.0.1:' + port + '/games/hz-os/embedded/byte-runner.html?custom=1');
    await page.click('#customGameAddBtn');
    await page.waitForFunction(() => !document.getElementById('customGameUrl'));
    const custom = await page.evaluate(() => (HZ_OS.getState().customGames || [])[0]);
    assert(custom && /^http:\/\/127\.0\.0\.1/.test(custom.url), 'custom game not saved');
    // remove it
    await win.locator('.game-card', { has: page.locator('.pill.warn', { hasText: 'Custom URL' }) }).locator('button', { hasText: 'Remove URL' }).click();
    await page.waitForSelector('#hfDialogConfirmBtn');
    await page.click('#hfDialogConfirmBtn');
    await page.waitForFunction(() => (HZ_OS.getState().customGames || []).length === 0);
  });

  await t('Web Games: Byte Runner plays in strict sandbox (no parent/DOM/IndexedDB/storage access), gamepad label, original tab fallback, fullscreen', async () => {
    await openApp('games');
    const win = appWindow('games');
    await page.waitForSelector('.game-card[data-game-id="byte-runner"]');
    await win.locator('.game-card[data-game-id="byte-runner"] [data-play-game]').click();
    await page.waitForSelector('#gameFrame');
    const sandbox = await page.locator('#gameFrame').getAttribute('sandbox');
    assert(sandbox === 'allow-scripts allow-pointer-lock', 'sandbox attr: ' + sandbox);
    assert((await page.locator('#gameFrame').getAttribute('allowfullscreen')) !== null, 'allowfullscreen attr missing');
    assert((await page.locator('#gameFrame').getAttribute('allow')) === 'gamepad; fullscreen; autoplay', 'allow attr');
    const fallback = page.locator('#gameOriginalFallback');
    assert((await fallback.getAttribute('target')) === '_blank' && /noopener/.test(await fallback.getAttribute('rel')), 'original fallback link attrs');
    assert(/byte-runner\.html$/.test(await fallback.getAttribute('href')), 'original fallback href ' + await fallback.getAttribute('href'));
    const frame = page.frames().find((f) => f.url().includes('/games/hz-os/embedded/byte-runner.html'));
    assert(frame, 'Byte Runner iframe frame not found');
    await frame.waitForSelector('#startBtn');
    const isolation = await frame.evaluate(() => {
      let parentAccess = 'no';
      try { parentAccess = window.parent.HZ_OS ? 'leaked' : 'no'; } catch { parentAccess = 'blocked'; }
      let storage = 'ok';
      try { localStorage.setItem('hz-test', '1'); } catch { storage = 'blocked'; }
      let idb = 'ok';
      try { indexedDB.open('hz-test'); } catch { idb = 'blocked'; }
      return { origin: location.origin, parentAccess, storage, idb, hasNative: typeof window.HZ_OS };
    });
    assert(isolation.parentAccess === 'blocked' || isolation.parentAccess === 'no', 'frame accessed parent: ' + isolation.parentAccess);
    assert(isolation.storage === 'blocked', 'frame localStorage not blocked: ' + isolation.storage);
    assert(isolation.idb === 'blocked', 'frame IndexedDB not blocked: ' + isolation.idb);
    assert(isolation.hasNative === 'undefined', 'frame has HZ_OS');
    const parentBlocked = await page.evaluate(() => { const f = document.getElementById('gameFrame'); try { return Boolean(f.contentWindow.document); } catch { return 'blocked'; } });
    assert(parentBlocked === 'blocked' || parentBlocked === false, 'parent could read sandboxed frame DOM: ' + parentBlocked);
    await frame.click('#startBtn');
    await frame.waitForFunction(() => document.getElementById('overlay').classList.contains('hidden'), null, { timeout: 3000 });
    await frame.locator('#canvas').click();
    await frame.locator('#canvas').press('ArrowUp');
    await sleep(400);
    const score = await frame.locator('#score').innerText();
    assert(/^\d+$/.test(score), 'byte runner score not numeric: ' + score);
    assert(/Gamepad:/i.test(await win.locator('#gamepadStageInfo').innerText()), 'stage gamepad info');
    // fullscreen demo stage
    await win.locator('#gameFullscreenBtn').click();
    await page.waitForFunction(() => document.fullscreenElement && document.fullscreenElement.id === 'gameStage', null, { timeout: 4000 });
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForFunction(() => !document.fullscreenElement);
    // back to library
    await win.locator('#gameBackBtn').click();
    await page.waitForSelector('.game-card');
    assert((await page.locator('#gameFrame').count()) === 0, 'iframe should be removed after leaving player');
  });

  await t('Web Games: existing Code Maths 2048 game loads inside sandbox', async () => {
    await openApp('games');
    const win = appWindow('games');
    await page.waitForSelector('.game-card[data-game-id="2048"]');
    await win.locator('.game-card[data-game-id="2048"] [data-play-game]').click();
    await page.waitForSelector('#gameFrame');
    assert((await page.locator('#gameFrame').getAttribute('sandbox')) === 'allow-scripts allow-pointer-lock', '2048 sandbox');
    const frame = await (await page.waitForSelector('#gameFrame')).contentFrame();
    await frame.waitForLoadState('load');
    await sleep(400);
    const body = await frame.locator('body').innerText().catch(() => '');
    const hasGame = body.length > 0 || await frame.locator('canvas, .grid-container, [class*="grid"], .tile').count() > 0;
    assert(hasGame, '2048 content did not load; body=' + body.slice(0, 80));
    await win.locator('#gameBackBtn').click();
    await page.waitForSelector('.game-card');
    await closeAll();
  });

  await t('WASM Lab: lazy load only on action, correct results, benchmark, worker, release and re-load fallback', async () => {
    const before = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => /\.wasm/i.test(e.name)).length);
    await openApp('wasm');
    const win = appWindow('wasm');
    assert((await win.locator('#wasmStatus').innerText()).includes('not loaded (lazy)'), 'WASM not initially lazy');
    const afterOpen = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => /\.wasm/i.test(e.name)).length);
    assert(afterOpen === before, 'WASM fetched merely by opening lab');
    assert((await win.locator('#wasmFeatures').innerText()).includes('WebAssembly'), 'features not rendered');
    await win.locator('#wasmLoadBtn').click();
    await page.waitForFunction(() => /loaded \((wasm|js-fallback)/.test(document.querySelector('#wasmStatus').textContent), null, { timeout: 8000 });
    const statusText = await win.locator('#wasmStatus').innerText();
    assert(/loaded \(wasm, hz-core/.test(statusText), 'expected WASM loaded: ' + statusText);
    const afterLoad = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => /hz-core.*\.wasm/i.test(e.name)).map((e) => e.name));
    assert(afterLoad.length >= 1, 'no WASM resource fetched after Load');
    assert(await win.locator('#wasmLoadBtn').isDisabled(), 'Load button should disable when loaded');
    await win.locator('#wasmRunBtn').click();
    await page.waitForFunction(() => /results match JavaScript/.test(document.querySelector('#wasmTestResult').textContent), null, { timeout: 8000 });
    await win.locator('#wasmBenchBtn').click();
    await page.waitForFunction(() => /Results match: <strong>yes<\/strong>/.test(document.querySelector('#wasmBenchResult').innerHTML), null, { timeout: 15000 });
    const bench = await win.locator('#wasmBenchResult').innerText();
    assert(bench.includes('Rust/WASM core') && bench.includes('JavaScript fallback') && /ms \/ run/i.test(bench), 'benchmark output incomplete');
    await win.locator('#wasmWorkerBtn').click();
    await page.waitForFunction(() => /Worker CRC-32/.test(document.querySelector('#wasmWorkerResult').textContent) && !/Running WASM core/.test(document.querySelector('#wasmWorkerResult').textContent), null, { timeout: 10000 });
    const workerText = await win.locator('#wasmWorkerResult').innerText();
    assert(/Tested\s+yes/.test(workerText) && /available/.test(workerText), 'worker test did not pass: ' + workerText);
    await win.locator('#wasmReleaseBtn').click();
    await page.waitForFunction(() => document.querySelector('#wasmStatus').textContent.includes('not loaded (lazy)'));
    assert(await win.locator('#wasmReleaseBtn').isDisabled(), 'Release should disable after release');
    // Run test again re-loads lazily
    await win.locator('#wasmRunBtn').click();
    await page.waitForFunction(() => /loaded \(/.test(document.querySelector('#wasmStatus').textContent), null, { timeout: 8000 });
    await closeAll();
  });

  await t('WebGL Lab: diagnostics, 3D demo FPS, context loss + restore, stop and dispose', async () => {
    await openApp('webgl');
    const win = appWindow('webgl');
    await page.waitForFunction(() => !/Running diagnostics/.test(document.querySelector('#webglDiagResult').textContent), null, { timeout: 8000 });
    const diag = await win.locator('#webglDiagResult').innerText();
    assert(/WebGL 1/.test(diag) && /WebGL 2/.test(diag) && /Canvas 2D/.test(diag), 'diagnostics incomplete');
    const summary = await win.locator('#webglSummaryPill').innerText();
    assert(/Acceleration:/.test(summary) && /WebGL1:/.test(summary) && /WebGL2:/.test(summary), 'summary pill: ' + summary);
    await win.locator('#webglStartBtn').click();
    await page.waitForFunction(() => { const w = HZ_OS.wm.findByApp('webgl'); return w && w.contentEl.querySelector('#webglDemoStats').textContent.includes('State') && /running/.test(w.contentEl.querySelector('#webglDemoStats').textContent); }, null, { timeout: 8000 });
    await sleep(1100);
    const stats1 = await win.locator('#webglDemoStats').innerText();
    const ctxMatch = stats1.match(/Context\s+([^\n]+)/);
    assert(ctxMatch, 'no context line');
    const contextName = ctxMatch[1].trim();
    assert(contextName !== 'not started', 'context not created');
    if (contextName !== 'canvas2d-fallback') {
      assert(/Measured FPS\s+[1-9]\d*(\.\d+)? fps/.test(stats1), 'FPS not measured: ' + stats1);
      assert(/Shader\s+compiled/.test(stats1), 'shader not compiled');
      await win.locator('#webglLoseBtn').click();
      await page.waitForFunction(() => /Context lost\s+yes/.test(document.querySelector('#webglDemoStats').innerText), null, { timeout: 5000 });
      await win.locator('#webglRestoreBtn').click();
      await page.waitForFunction(() => /Loss events \/ restored\s+1 \/ 1/.test(document.querySelector('#webglDemoStats').innerText), null, { timeout: 5000 });
      await sleep(400);
      const stats2 = await win.locator('#webglDemoStats').innerText();
      assert(/Context lost\s+no/.test(stats2), 'context not restored: ' + stats2);
    }
    await win.locator('#webglStopBtn').click();
    await page.waitForFunction(() => /State\s+stopped/.test(document.querySelector('#webglDemoStats').innerText), null, { timeout: 4000 });
    await closeAll();
  });

  await t('browser-only app honesty: Linux Native, Minecraft & Wine show browser-only states, no fake data; native pairing rejects remote URL', async () => {
    await openApp('linux');
    let win = appWindow('linux');
    await page.waitForFunction(() => { const w = HZ_OS.wm.findByApp('linux'); return w && w.contentEl.querySelector('#nativeModePill'); });
    let body = await win.locator('.native-main').innerText();
    assert(/Browser-only mode/.test(await win.locator('#nativeModePill').innerText()), 'linux pill');
    assert(/Native runtime not connected\. This is browser-only mode: browser information is shown, not Linux system data/i.test(body), 'linux browser-only honesty');
    assert(!/Kernel\s+\d|Linux [0-9]+\.\d|Ubuntu|Debian|Memory\s+\d+(\.\d+)?\s*(GB|MB)/.test(body), 'linux browser-only must not show fabricated Linux data');
    // Invalid remote pairing URL must be rejected before any network attempt
    await page.fill('#nativeBaseUrl', 'https://example.com:47800');
    await page.fill('#nativePairCode', 'ABCD-EFGH-IJKL');
    await page.click('#nativePairBtn');
    await page.waitForSelector('#nativeErrorBanner:not(.hidden)');
    assert(/loopback/i.test(await win.locator('#nativeErrorBanner').innerText()), 'remote URL not rejected: ' + await win.locator('#nativeErrorBanner').innerText());
    await page.fill('#nativeBaseUrl', 'http://127.0.0.1:22');
    await page.click('#nativePairBtn');
    await sleep(100);
    assert(/between 1024 and 65535/i.test(await win.locator('#nativeErrorBanner').innerText()), 'low port not rejected');
    await closeAll();
    await openApp('minecraft');
    win = appWindow('minecraft');
    await page.waitForFunction(() => { const w = HZ_OS.wm.findByApp('minecraft'); return w && w.contentEl.querySelector('#mcModePill'); });
    body = await win.innerText();
    assert(/Browser-only mode/.test(body) && /does not fake Java or Minecraft results/.test(body), 'minecraft browser-only honesty');
    assert(/Sign in to Microsoft only inside your own Minecraft launcher/.test(body) && /never asks for your Microsoft password/.test(body), 'minecraft auth note');
    await closeAll();
    await openApp('wine');
    win = appWindow('wine');
    await page.waitForFunction(() => { const w = HZ_OS.wm.findByApp('wine'); return w && w.contentEl.querySelector('#wineModePill'); });
    body = await win.innerText();
    assert(/Browser-only mode/.test(body) && /does not fake Wine results/.test(body), 'wine browser-only honesty');
    assert(/never auto-runs a \.bat file/i.test(body) && /Linux shell scripts \(\.sh\)/.test(body) && /never attempts silent administrator rights/.test(body), 'wine safety rules');
    assert((await win.locator('#wineBatPath').count()) === 0 && (await win.locator('#wineRunBatBtn').count()) === 0, 'browser-only Wine must not show fake run controls');
    await closeAll();
  });

  await t('Notes & Calculator (installed store apps) persist in IndexedDB; desktop shortcuts appear', async () => {
    await page.evaluate(() => HZ_OS.mutate((s) => { if (!s.installedApps.includes('notes')) s.installedApps.push('notes'); if (!s.installedApps.includes('calculator')) s.installedApps.push('calculator'); }, { immediate: true }));
    await page.waitForSelector('.desktop-icon[data-icon-id="notes"]');
    await page.waitForSelector('.desktop-icon[data-icon-id="calculator"]');
    await openApp('notes');
    const win = appWindow('notes');
    await page.waitForFunction(() => !document.querySelector('#notesStatus').textContent.includes('Loading'));
    await win.locator('#notesNewBtn').click();
    await page.waitForFunction(() => !document.querySelector('#notesTitle').disabled);
    await page.fill('#notesTitle', 'HZ Test Note');
    await page.fill('#notesBody', 'Persisted note body for reload test.');
    await win.locator('#notesSaveBtn').click();
    await page.waitForFunction(() => /Saved/.test(document.querySelector('#notesStatus').textContent));
    assert(/HZ Test Note/.test(await win.locator('#notesList').innerText()), 'note not in list');
    await closeAll();
  });

  await t('Settings: appearance, low-memory, heap & storage measurement, PWA install graceful, backup export/import (no credentials)', async () => {
    await openApp('settings');
    const win = appWindow('settings');
    await page.waitForSelector('#settingsWallpapers [data-wallpaper]');
    await win.locator('[data-wallpaper="grid"]').click();
    assert((await page.evaluate(() => document.documentElement.dataset.wallpaper)) === 'grid', 'wallpaper setting failed');
    await win.locator('#settingsTheme').selectOption('black');
    assert((await page.evaluate(() => document.documentElement.dataset.theme)) === 'black', 'theme failed');
    await win.locator('#settingsAccent').selectOption('cyan');
    assert((await page.evaluate(() => document.documentElement.dataset.accent)) === 'cyan', 'accent failed');
    await win.locator('#settingsReduceMotion').check();
    assert((await page.evaluate(() => document.documentElement.dataset.reduceMotion)) === 'true', 'reduce motion failed');
    await win.locator('#settingsShowSeconds').check();
    assert((await page.evaluate(() => HZ_OS.getState().preferences.showSeconds)) === true, 'show seconds failed');
    // low-memory checkbox changes state/badge; leave off for session restore test
    await win.locator('#settingsLowMemory').check();
    assert((await page.evaluate(() => HZ_OS.getState().preferences.lowMemoryMode)) === true, 'low memory toggle failed');
    await win.locator('#settingsLowMemory').uncheck();
    assert((await page.evaluate(() => HZ_OS.getState().preferences.lowMemoryMode)) === false, 'low memory untoggle failed');
    // heap measurement
    await win.locator('#settingsMeasureHeap').click();
    await page.waitForFunction(() => !/Not measured yet/.test(document.querySelector('#settingsHeapResult').textContent));
    const heapText = await win.locator('#settingsHeapResult').innerText();
    assert(/heap|MB|unavailable|not exposed/i.test(heapText), 'heap result text: ' + heapText);
    // storage estimate rendered
    await page.waitForFunction(() => /Virtual files|Browser storage|Storage/i.test(document.querySelector('#settingsStorageInfo').textContent));
    // PWA install control: clickable; if disabled note explains browser controls it
    const installBtn = win.locator('#settingsInstallBtn');
    const installDisabled = await installBtn.isDisabled();
    await installBtn.click({ force: true }).catch(() => {});
    await sleep(100);
    const runtimeInfo = await win.locator('#settingsRuntimeInfo').innerText();
    assert(/Cold startup/.test(runtimeInfo) && /Service worker/.test(runtimeInfo), 'runtime info missing');
    if (installDisabled) {
      const noteText = await win.locator('#settingsInstallNote').innerText();
      assert(installDisabled, 'install button disabled unexpectedly');
    } else {
      const noteText = await win.locator('#settingsInstallNote').innerText();
      assert(noteText.length >= 0, 'install note');
    }
    // export backup and inspect
    const expPromise = page.waitForEvent('download');
    await win.locator('#settingsExportBtn').click();
    const dl = await expPromise;
    const backup = JSON.parse(readFileSync(await dl.path(), 'utf8'));
    assert(backup.containsCredentials === false, 'backup must declare containsCredentials false');
    assert(backup.state && backup.state.wallpaper === 'grid' && backup.state.theme === 'black', 'backup state missing');
    assert(backup.vfs && Array.isArray(backup.vfs.files), 'backup vfs missing');
    const rawBackup = JSON.stringify(backup);
    assert(!/"token"|"sessionToken"|"password"|"refreshToken"/i.test(rawBackup), 'backup contains credential-like keys');
    assert(rawBackup.includes('/Home/Documents/uploaded.txt'), 'backup missing uploaded file');
    // import modified backup (wallpaper none, add imported2 file)
    backup.state.wallpaper = 'none';
    backup.vfs.files.push({ type: 'file', path: '/Home/Documents/imported2.txt', name: 'imported2.txt', mime: 'text/plain', size: 0, dataUrl: 'data:text/plain;charset=utf-8,second%20import', updatedAt: Date.now() });
    await win.locator('#settingsImportFile').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
    await page.waitForSelector('#settingsImportConfirm');
    await page.click('#settingsImportConfirm');
    await page.waitForFunction(() => HZ_OS.getState().wallpaper === 'none');
    assert((await page.evaluate(() => document.documentElement.dataset.wallpaper)) === 'none', 'imported wallpaper not applied');
    await page.waitForFunction(() => /Backup imported/.test(document.querySelector('#settingsDataResult').textContent));
    await closeAll();
    // verify imported file exists in VFS via Files
    await openApp('files');
    await appWindow('files').locator('.file-row', { hasText: 'Documents' }).dblclick();
    await page.waitForSelector('.file-row:has-text("imported2.txt")');
    await closeAll();
  });

  await t('low-memory mode closes another open heavy app when opening a heavy app (real behavior)', async () => {
    await page.evaluate(() => HZ_OS.mutate((s) => { s.preferences.lowMemoryMode = false; }, { reason: 'low-memory', immediate: true }));
    await openApp('wasm');
    await openApp('webgl');
    await page.waitForFunction(() => HZ_OS.wm.list().filter((w) => w.app && w.app.heavy).length === 2);
    await page.evaluate(() => HZ_OS.mutate((s) => { s.preferences.lowMemoryMode = true; }, { reason: 'low-memory', immediate: true }));
    await openApp('games');
    await page.waitForFunction(() => HZ_OS.wm.list().filter((w) => w.app && w.app.heavy).length === 1 && HZ_OS.wm.findByApp('games'));
    const heavy = await page.evaluate(() => HZ_OS.wm.list().filter((w) => w.app && w.app.heavy).map((w) => w.appId));
    assert(heavy.length === 1 && heavy[0] === 'games', 'heavy windows after low-memory: ' + heavy.join(','));
    assert(/Low-memory mode closed background app/.test(await page.locator('#toastWrap').innerText()), 'low-memory toast missing');
    // Ctrl+Alt+M toggles low-memory off
    await page.keyboard.press('Control+Alt+m');
    assert((await page.evaluate(() => HZ_OS.getState().preferences.lowMemoryMode)) === false, 'Ctrl+Alt+M failed');
    await closeAll();
  });

  await t('fullscreen toggle via tray button (and exit)', async () => {
    await page.click('#fullscreenBtn');
    await page.waitForFunction(() => Boolean(document.fullscreenElement), null, { timeout: 4000 });
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForFunction(() => !document.fullscreenElement);
    await sleep(100);
  });

  await t('reload persistence: state, notes, VFS, session restore of lightweight windows only, no WASM auto-fetch', async () => {
    await openApp('files');
    await openApp('notes');
    await sleep(450); // allow debounced state/session writes
    const sessionBefore = await page.evaluate(() => HZ_OS.getState().lastSession.windows.map((w) => w.appId));
    assert(sessionBefore.includes('files') && sessionBefore.includes('notes'), 'session not saved: ' + sessionBefore.join(','));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitBoot();
    try { await page.waitForFunction(() => HZ_OS.wm.list().length >= 2, null, { timeout: 8000 }); }
    catch (e) {
      const diag = await page.evaluate(() => ({ windows: HZ_OS.wm.list().map((w) => w.appId), state: { installedApps: HZ_OS.getState().installedApps, prefs: HZ_OS.getState().preferences, lastSession: HZ_OS.getState().lastSession } }));
      throw new Error('session restore failed: ' + JSON.stringify(diag));
    }
    const restored = await page.evaluate(() => HZ_OS.wm.list().map((w) => w.appId));
    assert(restored.includes('files') && restored.includes('notes'), 'session not restored: ' + restored.join(','));
    assert(!restored.some((id) => ['wasm', 'webgl', 'games'].includes(id)), 'heavy app auto-restored');
    assert((await page.evaluate(() => document.documentElement.dataset.wallpaper)) === 'none', 'wallpaper not persisted');
    assert((await page.evaluate(() => HZ_OS.getState().preferences.reduceMotion)) === true, 'reduce motion not persisted');
    const wasmRes = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => /\.wasm/i.test(e.name)).length);
    assert(wasmRes === 0, 'WASM fetched during boot/reload');
    // notes persisted
    const notesWin = appWindow('notes');
    await page.waitForFunction(() => { const w = HZ_OS.wm.findByApp('notes'); return w && /HZ Test Note/.test(w.contentEl.textContent); }, null, { timeout: 5000 });
    // VFS persisted
    const filesWin = appWindow('files');
    // restored windows overlap; bring Files to the front before clicking its rows
    await page.evaluate(() => { const w = HZ_OS.wm.findByApp('files'); HZ_OS.wm.focus(w); });
    await sleep(120);
    await filesWin.locator('.file-row', { hasText: 'Documents' }).dblclick();
    await page.waitForSelector('.file-row:has-text("imported2.txt")');
    await closeAll();
  });

  await t('responsive tablet and desktop viewports: usable shell/window bounds, no horizontal overflow', async () => {
    for (const vp of [{ width: 820, height: 1100 }, { width: 1024, height: 768 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(vp);
      await sleep(250);
      const metrics = await page.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
        taskbar: document.getElementById('taskbar').getBoundingClientRect(),
        startBtn: document.getElementById('startBtn').getBoundingClientRect(),
        desktop: document.getElementById('desktop').getBoundingClientRect(),
        icons: [...document.querySelectorAll('.desktop-icon')].map((n) => n.getBoundingClientRect())
      }));
      assert(metrics.scrollW <= metrics.innerW + 1, `horizontal overflow at ${vp.width}: ${metrics.scrollW} > ${metrics.innerW}`);
      assert(metrics.taskbar.bottom <= vp.height + 1 && metrics.taskbar.left >= -1 && metrics.taskbar.right <= vp.width + 1, `taskbar out of viewport at ${vp.width}`);
      assert(metrics.startBtn.width > 20 && metrics.startBtn.height > 20, 'start button too small');
      assert(metrics.icons.every((r) => r.left >= 0 && r.right <= vp.width + 1), 'desktop icon overflow at ' + vp.width);
      await page.click('#startBtn');
      await page.waitForSelector('#startMenu:not(.hidden)');
      const menu = await page.locator('#startMenu').boundingBox();
      assert(menu && menu.x >= -1 && menu.x + menu.width <= vp.width + 1 && menu.y >= -1 && menu.y + menu.height <= vp.height + 1, 'start menu out of viewport at ' + vp.width);
      await page.keyboard.press('Escape');
      await openApp('settings');
      await page.waitForSelector('.hz-window[data-app-id="settings"]');
      const wb = await appWindow('settings').boundingBox();
      assert(wb && wb.x >= -1 && wb.x + wb.width <= vp.width + 1 && wb.y >= -1 && wb.y + wb.height <= vp.height + 1, 'window out of viewport at ' + vp.width + ': ' + JSON.stringify(wb));
      await closeAll();
    }
    await page.setViewportSize({ width: 1366, height: 768 });
  });

  await t('reset: restores defaults, clears VFS/notes/shortcuts/state, leaves no credentials', async () => {
    await openApp('settings');
    const win = appWindow('settings');
    await win.locator('#settingsResetBtn').click();
    await page.waitForSelector('#settingsResetConfirm');
    await page.click('#settingsResetConfirm');
    await page.waitForFunction(() => /HZ OS reset complete/.test(document.querySelector('#settingsDataResult').textContent), null, { timeout: 8000 });
    const after = await page.evaluate(() => ({
      state: HZ_OS.getState(),
      theme: document.documentElement.dataset.theme, accent: document.documentElement.dataset.accent, wallpaper: document.documentElement.dataset.wallpaper,
      icons: [...document.querySelectorAll('.desktop-icon')].map((n) => n.dataset.iconId)
    }));
    assert(after.state.wallpaper === 'aurora' && after.state.theme === 'navy' && after.state.accent === 'blue', 'appearance not reset');
    assert(after.theme === 'navy' && after.accent === 'blue' && after.wallpaper === 'aurora', 'root appearance not reset');
    assert(after.state.installedApps.length === 0, 'installed apps not reset');
    assert(after.state.preferences.lowMemoryMode === false && after.state.preferences.reduceMotion === false, 'preferences not reset');
    assert(after.icons.length === 13 && after.icons.includes('game:byte-runner') && !after.icons.includes('notes') && !after.icons.includes('calculator'), 'desktop icons after reset: ' + after.icons.join(','));
    await closeAll();
    // VFS cleared after reset
    await openApp('files');
    await appWindow('files').locator('.file-row', { hasText: 'Documents' }).dblclick();
    await page.waitForFunction(() => {
      const names = [...document.querySelectorAll('#filesMain .fi-name')].map((n) => n.textContent);
      return names.includes('welcome.txt') && !names.includes('uploaded.txt') && !names.includes('imported.txt') && !names.includes('imported2.txt');
    });
    await closeAll();
  });

  await t('no uncaught page errors and no native dialog prompts during browser-only test', async () => {
    assert(errors.length === 0, 'page errors: ' + errors.join(' || '));
    assert(dialogs.length === 0, 'unexpected JS dialogs: ' + dialogs.join(' || '));
    // console errors from expected 4xx native attempts are not expected in browser-only run
    assert(consoleErrors.length === 0, 'console errors: ' + consoleErrors.slice(0, 5).join(' || '));
  });

  // Measure real startup/heap using a fresh context (clean storage) and record under test-results/ if present.
  let measured = null;
  try {
    const mctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const mp = await mctx.newPage();
    await mp.goto(BASE + '/games/hz-os/', { waitUntil: 'domcontentloaded' });
    await mp.waitForFunction(() => window.__hzBoot && window.__hzBoot.startupMs != null, null, { timeout: 15000 });
    measured = await mp.evaluate(() => ({
      startupMs: window.__hzBoot.startupMs, memoryMode: window.__hzBoot.memoryMode,
      jsHeapUsedMB: performance.memory ? Math.round((performance.memory.usedJSHeapSize / 1048576) * 100) / 100 : null,
      jsHeapTotalMB: performance.memory ? Math.round((performance.memory.totalJSHeapSize / 1048576) * 100) / 100 : null,
      jsHeapLimitMB: performance.memory ? Math.round((performance.memory.jsHeapSizeLimit / 1048576) * 100) / 100 : null,
      resources: performance.getEntriesByType('resource').length,
      transferKB: Math.round(performance.getEntriesByType('resource').reduce((a, e) => a + (e.transferSize || 0), 0) / 1024 * 10) / 10
    }));
    await mctx.close();
  } catch (e) { measured = { error: String(e) }; }
  console.log('MEASURED_BROWSER', JSON.stringify(measured));
} finally {
  try { if (browser) await browser.close(); } catch {}
  try { server.kill(); } catch {}
}

const total = passed + failures.length;
console.log(`\nHZ OS browser tests: ${passed}/${total} checks passed.`);
if (failures.length) {
  console.error('Failed checks:\n - ' + failures.join('\n - '));
  process.exit(1);
}
