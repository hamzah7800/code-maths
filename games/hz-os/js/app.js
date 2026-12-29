/* HZ OS 0.1 desktop shell: boot, icons, start menu, taskbar/tray, dialogs, context menus,
 * keyboard shortcuts, lazy app loading and persistence. */
import { getIcon } from './icons.js';
import { HZ_VERSION, loadState, getState, mutate, saveStateNow, exportBackup, applyBackupState, resetState, recordRecent, toggleFavourite, clearRecents, applyAppearance, onStateChange, validateBackup, STORE_APP_IDS } from './state.js';
import { ensureSeed, exportVfs, importVfs, clearVfs, formatBytes, stat, baseName, dataUrlToText } from './fs.js';
import { GAMES, STORE_ITEMS, getGame, getStoreItem } from './catalog.js';
import { WindowManager } from './wm.js';
import {
  nativeApi, getNativeState, getNativeBase, pairNative, unpairNative, refreshNativeStatus,
  restoreNativeSession, normalizeNativeBase, isNativeConnected, hasNativeSessionInMemory
} from './native.js';

const bootStart = performance.now();
const $ = (id) => document.getElementById(id);
const APP_DEFS = {
  files: {
    id: 'files', name: 'Files', icon: 'files', category: 'System',
    description: 'Browser virtual files and approved native directories.', size: [920, 600], minSize: [440, 320],
    desktop: true, keywords: ['file', 'manager', 'folder', 'explorer', 'documents'], loader: () => import('./apps/files.js')
  },
  store: {
    id: 'store', name: 'App Store', icon: 'store', category: 'System',
    description: 'Install web apps, games, native Linux packages and Wine helpers.', size: [940, 610], minSize: [460, 340],
    desktop: true, keywords: ['store', 'install', 'apps', 'packages', 'updates'], loader: () => import('./apps/store.js')
  },
  games: {
    id: 'games', name: 'Web Games', icon: 'games', category: 'Games',
    description: 'HTML5, Canvas, WebGL and WASM games library.', size: [960, 640], minSize: [480, 360],
    desktop: true, heavy: true, keywords: ['games', 'play', 'webgl', 'canvas', 'gamepad'], loader: () => import('./apps/games.js')
  },
  wasm: {
    id: 'wasm', name: 'WASM Lab', icon: 'wasm', category: 'Development',
    description: 'Lazy-load Rust/WASM computation with JS fallback and measurements.', size: [860, 620], minSize: [420, 360],
    desktop: true, heavy: true, keywords: ['wasm', 'webassembly', 'rust', 'simd', 'benchmark'], loader: () => import('./apps/wasm-lab.js')
  },
  webgl: {
    id: 'webgl', name: 'WebGL Lab', icon: 'webgl', category: 'Development',
    description: 'WebGL 1/2 diagnostics, 3D demo and context-loss recovery.', size: [900, 640], minSize: [440, 380],
    desktop: true, heavy: true, keywords: ['webgl', 'gpu', '3d', 'graphics', 'shader'], loader: () => import('./apps/webgl-lab.js')
  },
  browser: {
    id: 'browser', name: 'Web Browser', icon: 'browser', category: 'Internet',
    description: 'Open web pages in a sandboxed browser view. Many sites block embedding; use Open in system browser when needed.', size: [980, 680], minSize: [480, 360],
    desktop: true, heavy: true, keywords: ['browser', 'web', 'internet', 'url', 'iframe'], loader: () => import('./apps/browser.js')
  },
  python: {
    id: 'python', name: 'Python (Lazy)', icon: 'chip', category: 'Development',
    description: 'Load Pyodide on demand and run Python in a Web Worker.', size: [760, 560], minSize: [420, 360],
    desktop: false, heavy: true, keywords: ['python', 'pyodide', 'code', 'worker'], loader: () => import('./apps/python.js')
  },
  'task-manager': {
    id: 'task-manager', name: 'Task Manager', icon: 'chip', category: 'System',
    description: 'System monitor for memory, isolation, and workers.', size: [520, 420], minSize: [360, 300],
    desktop: true, heavy: false, keywords: ['task', 'manager', 'memory', 'workers'], loader: () => import('./apps/task-manager.js')
  },
  'media-studio': {
    id: 'media-studio', name: 'Media & Paint', icon: 'files', category: 'Creative',
    description: 'Canvas paint studio and image viewer.', size: [760, 480], minSize: [420, 320],
    desktop: true, heavy: false, keywords: ['paint', 'canvas', 'image', 'media'], loader: () => import('./apps/media-studio.js')
  },
  linux: {
    id: 'linux', name: 'Linux Native', icon: 'linux', category: 'Native Linux applications',
    description: 'Pair with the optional Rust native companion for genuine Linux features.', size: [940, 630], minSize: [460, 340],
    desktop: true, keywords: ['linux', 'native', 'runtime', 'rust', 'crostini', 'wsl'], loader: () => import('./apps/linux.js')
  },
  minecraft: {
    id: 'minecraft', name: 'Minecraft & Java', icon: 'minecraft', category: 'Games',
    description: 'Detect Java, launchers and Minecraft instances through the native runtime.', size: [900, 620], minSize: [460, 340],
    desktop: true, keywords: ['minecraft', 'java', 'prism', 'launcher', 'game'], loader: () => import('./apps/minecraft.js')
  },
  wine: {
    id: 'wine', name: 'Wine & BAT', icon: 'wine', category: 'Utilities',
    description: 'Detect Wine and run reviewed .exe/.bat files on Linux with explicit approval.', size: [920, 640], minSize: [460, 360],
    desktop: true, keywords: ['wine', 'bat', 'exe', 'windows', 'prefix'], loader: () => import('./apps/wine.js')
  },
  settings: {
    id: 'settings', name: 'Settings', icon: 'settings', category: 'System',
    description: 'Appearance, low-memory mode, backup, reset and PWA install.', size: [900, 620], minSize: [440, 340],
    desktop: true, keywords: ['settings', 'theme', 'wallpaper', 'backup', 'reset', 'low memory'], loader: () => import('./apps/settings.js')
  },
  about: {
    id: 'about', name: 'About HZ OS', icon: 'about', category: 'System',
    description: 'Version, capabilities, shortcuts and honest limitations.', size: [760, 560], minSize: [400, 320],
    desktop: false, keywords: ['about', 'version', 'help', 'shortcuts', 'license'], loader: () => import('./apps/simple.js')
  },
  calculator: {
    id: 'calculator', name: 'Calculator', icon: 'calculator', category: 'Utilities',
    description: 'Installable local calculator web app.', size: [400, 520], minSize: [330, 400],
    desktop: false, storeApp: true, keywords: ['calculator', 'math', 'numbers'], loader: () => import('./apps/simple.js')
  },
  notes: {
    id: 'notes', name: 'HZ Notes', icon: 'notes', category: 'Productivity',
    description: 'Installable notes web app stored in IndexedDB.', size: [760, 560], minSize: [400, 320],
    desktop: false, storeApp: true, keywords: ['notes', 'text', 'write', 'documents'], loader: () => import('./apps/simple.js')
  }
};
const moduleCache = new Map();
let wm = null;
let deferredInstallPrompt = null;
let clockTimer = null;
let activeDialogClose = null;
let bootInfo = { startupMs: null, bootedAt: null, sw: 'not registered', memoryMode: false };
let desktopSelection = null;
let swRegistration = null;

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(message, type = '', timeout = 3200) {
  const wrap = $('toastWrap');
  if (!wrap) return;
  const node = document.createElement('div');
  node.className = 'hz-toast' + (type ? ' ' + type : '');
  node.textContent = String(message == null ? '' : message);
  wrap.appendChild(node);
  setTimeout(() => { node.remove(); }, timeout);
}
window.hzNotify = (title, message, type = 'ok') => toast((title ? title + ': ' : '') + (message || ''), type);
function downloadBlobUrl(name, url) {
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener'; a.style.display = 'none';
  document.body.appendChild(a); a.click(); a.remove();
}
function downloadText(name, text, mime = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  downloadBlobUrl(name, url);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function downloadDataUrl(name, dataUrl) {
  const a = document.createElement('a');
  a.href = dataUrl; a.download = name; a.rel = 'noopener'; a.style.display = 'none';
  document.body.appendChild(a); a.click(); a.remove();
}
function formatNumber(n) { return new Intl.NumberFormat().format(Math.round(Number(n) || 0)); }

/* ---------- dialogs ---------- */
function closeTopDialog() {
  if (activeDialogClose) { const close = activeDialogClose; close(); return true; }
  return false;
}
function showDialog({ title, body, wide = false, actions = [], onClose = null }) {
  const layer = $('dialogLayer');
  layer.replaceChildren();
  const dialog = document.createElement('div');
  dialog.className = 'hz-dialog' + (wide ? ' wide' : '');
  dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-label', String(title || 'Dialog'));
  const head = document.createElement('div'); head.className = 'dialog-head';
  const h3 = document.createElement('h3'); h3.textContent = String(title || '');
  const x = document.createElement('button'); x.type = 'button'; x.className = 'win-btn'; x.setAttribute('aria-label', 'Close dialog'); x.textContent = '✕';
  head.append(h3, x);
  const bodyEl = document.createElement('div'); bodyEl.className = 'dialog-body';
  if (body instanceof Node) bodyEl.appendChild(body); else bodyEl.innerHTML = String(body || '');
  const foot = document.createElement('div'); foot.className = 'dialog-foot';
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    layer.classList.remove('open'); layer.replaceChildren();
    if (activeDialogClose === close) activeDialogClose = null;
    if (typeof onClose === 'function') { try { onClose(); } catch {} }
  }
  actions.forEach((action) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn ' + (action.className || '');
    btn.textContent = action.label;
    if (action.id) btn.id = action.id;
    btn.addEventListener('click', () => {
      const result = action.onClick ? action.onClick(close, dialog) : undefined;
      if (action.close !== false && result !== false) close();
    });
    foot.appendChild(btn);
  });
  if (!actions.length) {
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn primary'; btn.textContent = 'Close'; btn.addEventListener('click', close); foot.appendChild(btn);
  }
  x.addEventListener('click', close);
  dialog.append(head, bodyEl, foot);
  layer.appendChild(dialog);
  layer.classList.add('open');
  activeDialogClose = close;
  layer.onclick = (event) => { if (event.target === layer) close(); };
  const first = dialog.querySelector('button.primary, input, button'); if (first) setTimeout(() => { try { first.focus(); } catch {} }, 20);
  return { el: dialog, bodyEl, close };
}
function confirmDialog(title, message, options = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const finish = (value) => { if (!answered) { answered = true; resolve(value); } };
    showDialog({
      title,
      body: '<p style="margin:0;line-height:1.55">' + escapeHtml(message) + '</p>',
      actions: [
        { label: options.cancelLabel || 'Cancel', onClick: () => finish(false) },
        { label: options.confirmLabel || 'Confirm', id: options.confirmId || 'hfDialogConfirmBtn', className: options.danger ? 'danger' : 'primary', onClick: () => finish(true) }
      ],
      onClose: () => finish(false)
    });
  });
}
function promptDialog(title, label, defaultValue = '', options = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const finish = (value) => { if (!answered) { answered = true; resolve(value); } };
    const box = document.createElement('div');
    box.className = 'stack';
    const lab = document.createElement('label'); lab.className = 'note'; lab.textContent = label;
    const input = document.createElement('input'); input.className = 'field'; input.id = options.inputId || 'hfDialogInput'; input.value = String(defaultValue == null ? '' : defaultValue); input.autocomplete = 'off';
    box.append(lab, input);
    const submit = (close) => { const value = input.value.trim(); finish(value ? value : null); close(); };
    const dialog = showDialog({
      title, body: box,
      actions: [
        { label: 'Cancel', onClick: () => finish(null) },
        { label: options.confirmLabel || 'OK', className: 'primary', id: options.confirmId || 'hfDialogPromptConfirm', onClick: (close) => submit(close) }
      ],
      onClose: () => finish(null)
    });
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); finish(input.value.trim() || null); dialog.close(); } });
    setTimeout(() => { try { input.focus(); input.select(); } catch {} }, 30);
  });
}

/* ---------- context menu ---------- */
function closeContextMenu() { const menu = $('contextMenu'); if (menu) { menu.classList.add('hidden'); menu.replaceChildren(); } }
function showContextMenu(x, y, items) {
  const menu = $('contextMenu');
  if (!menu) return;
  menu.replaceChildren();
  items.forEach((item) => {
    if (item.separator) { const sep = document.createElement('div'); sep.className = 'ctx-sep'; menu.appendChild(sep); return; }
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'ctx-item' + (item.danger ? ' danger' : ''); btn.setAttribute('role', 'menuitem');
    btn.disabled = Boolean(item.disabled);
    btn.innerHTML = (item.icon ? getIcon(item.icon, '', 15) : '') + '<span></span>';
    btn.querySelector('span').textContent = item.label;
    btn.addEventListener('click', () => { closeContextMenu(); if (typeof item.action === 'function') item.action(); });
    menu.appendChild(btn);
  });
  menu.classList.remove('hidden');
  const rect = menu.getBoundingClientRect();
  const left = Math.max(6, Math.min(window.innerWidth - rect.width - 6, x));
  const top = Math.max(6, Math.min(window.innerHeight - rect.height - 6, y));
  menu.style.left = left + 'px'; menu.style.top = top + 'px';
}

/* ---------- native indicator / install prompt ---------- */
function notifyNativeChange() {
  renderNativeIndicator();
  window.dispatchEvent(new CustomEvent('hz-native-change'));
}
function renderNativeIndicator() {
  const btn = $('nativeIndicator'); const text = $('nativeIndicatorText');
  if (!btn || !text) return;
  const ns = getNativeState();
  btn.classList.toggle('connected', Boolean(ns.connected));
  text.textContent = ns.connected ? 'Native: connected' : (ns.paired ? 'Native: reconnecting…' : 'Native: not paired');
  btn.title = ns.connected ? 'Native runtime connected on ' + ns.baseUrl : 'Native runtime not paired or not running — open Linux Native';
}
function refreshInstallUi() {
  const btn = $('installAppBtn');
  if (!btn) return;
  if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) {
    btn.disabled = true; btn.title = 'HZ OS is already running as an installed app.';
  } else if (deferredInstallPrompt) {
    btn.disabled = false; btn.title = 'Install HZ OS as a PWA';
  } else {
    btn.disabled = true; btn.title = 'Browser install prompt is not available yet. Use the browser menu Install app when offered.';
  }
}
async function triggerInstall() {
  if (!deferredInstallPrompt) {
    toast(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches ? 'HZ OS is already installed and running standalone.' : 'The browser has not offered an install prompt. Use the browser menu “Install app” when available.', 'warn');
    return false;
  }
  try {
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    refreshInstallUi();
    toast(choice && choice.outcome === 'accepted' ? 'HZ OS install accepted by the browser.' : 'HZ OS install prompt was dismissed.', choice && choice.outcome === 'accepted' ? 'ok' : '');
    return Boolean(choice && choice.outcome === 'accepted');
  } catch (error) {
    toast('Install prompt failed: ' + (error && error.message ? error.message : String(error)), 'err');
    return false;
  }
}

/* ---------- desktop icons ---------- */
function storeAppsInstalled() { const s = getState(); return (s.installedApps || []).filter((id) => STORE_APP_IDS.includes(id) && APP_DEFS[id]); }
function desktopItems() {
  const s = getState();
  const items = [];
  for (const app of Object.values(APP_DEFS)) {
    if (app.desktop && !app.storeApp) items.push({ id: app.id, type: 'app', title: app.name, icon: app.icon, appId: app.id });
  }
  for (const appId of storeAppsInstalled()) {
    const app = APP_DEFS[appId];
    items.push({ id: app.id, type: 'store-app', title: app.name, icon: app.icon, appId: app.id, removable: true });
  }
  for (const gameId of (s.installedGames || [])) {
    const game = getGame(gameId);
    if (!game) continue;
    if (items.some((it) => it.id === 'game:' + gameId)) continue;
    items.push({ id: 'game:' + gameId, type: 'game', title: game.title, thumb: game.thumb, gameId, removable: true });
  }
  return items;
}
function autoIconPosition(index) {
  const desktop = $('desktop');
  const h = Math.max(320, desktop.clientHeight || 620);
  const rows = Math.max(3, Math.floor((h - 28) / 100));
  const col = Math.floor(index / rows), row = index % rows;
  return { x: 10 + col * 94, y: 10 + row * 98 };
}
function iconPositionFor(id, index) {
  const s = getState();
  const saved = s.iconPositions && s.iconPositions[id];
  const desktop = $('desktop');
  const maxX = Math.max(0, (desktop.clientWidth || 1000) - 92);
  const maxY = Math.max(0, (desktop.clientHeight || 620) - 96);
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    return { x: Math.max(0, Math.min(maxX, saved.x)), y: Math.max(0, Math.min(maxY, saved.y)) };
  }
  return autoIconPosition(index);
}
function renderDesktopIcons() {
  const layer = $('desktopIcons');
  if (!layer) return;
  const items = desktopItems();
  const frag = document.createDocumentFragment();
  items.forEach((item, index) => {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'desktop-icon'; btn.dataset.iconId = item.id; btn.dataset.iconType = item.type;
    if (item.appId) btn.dataset.openApp = item.appId;
    if (item.gameId) btn.dataset.openGame = item.gameId;
    btn.title = item.title;
    btn.setAttribute('aria-label', item.title);
    const tile = document.createElement('span'); tile.className = 'icon-tile';
    if (item.thumb) {
      const img = document.createElement('img'); img.src = item.thumb; img.alt = ''; img.draggable = false;
      img.addEventListener('error', () => { img.remove(); tile.innerHTML = getIcon('games', '', 24); });
      tile.appendChild(img);
    } else tile.innerHTML = getIcon(item.icon || 'file', '', 24);
    const label = document.createElement('span'); label.className = 'icon-label'; label.textContent = item.title;
    btn.append(tile, label);
    const pos = iconPositionFor(item.id, index);
    btn.style.left = pos.x + 'px'; btn.style.top = pos.y + 'px';
    if (desktopSelection === item.id) btn.classList.add('selected');
    let moved = false, dragStart = null, startPos = null, pointerId = null;
    btn.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      pointerId = event.pointerId;
      dragStart = { x: event.clientX, y: event.clientY };
      startPos = { x: parseInt(btn.style.left, 10) || 0, y: parseInt(btn.style.top, 10) || 0 };
      moved = false;
      btn.setPointerCapture(event.pointerId);
      event.stopPropagation();
    });
    btn.addEventListener('pointermove', (event) => {
      if (!dragStart || event.pointerId !== pointerId) return;
      const dx = event.clientX - dragStart.x, dy = event.clientY - dragStart.y;
      if (!moved && Math.hypot(dx, dy) > 4) moved = true;
      if (!moved) return;
      const desktop = $('desktop');
      const x = Math.max(0, Math.min((desktop.clientWidth || 1000) - 90, startPos.x + dx));
      const y = Math.max(0, Math.min((desktop.clientHeight || 620) - 92, startPos.y + dy));
      btn.style.left = x + 'px'; btn.style.top = y + 'px';
    });
    const endDrag = (event) => {
      if (!dragStart || (event && event.pointerId !== pointerId)) return;
      try { btn.releasePointerCapture(pointerId); } catch {}
      dragStart = null; pointerId = null;
      if (moved) {
        const x = Math.round((parseInt(btn.style.left, 10) || 0) / 8) * 8;
        const y = Math.round((parseInt(btn.style.top, 10) || 0) / 8) * 8;
        btn.style.left = x + 'px'; btn.style.top = y + 'px';
        mutate((s) => { s.iconPositions = { ...(s.iconPositions || {}), [item.id]: { x, y } }; }, { reason: 'icon-position', immediate: true });
      }
    };
    btn.addEventListener('pointerup', endDrag);
    btn.addEventListener('pointercancel', endDrag);
    btn.addEventListener('click', (event) => {
      if (moved) { moved = false; return; }
      desktopSelection = item.id;
      layer.querySelectorAll('.desktop-icon').forEach((node) => node.classList.toggle('selected', node === btn));
      if (event.detail > 1) return;
    });
    btn.addEventListener('dblclick', (event) => {
      event.preventDefault(); event.stopPropagation();
      if (event.target.closest('.desktop-icon')) openDesktopItem(item);
    });
    btn.addEventListener('contextmenu', (event) => {
      event.preventDefault(); event.stopPropagation();
      showIconContextMenu(item, event.clientX, event.clientY);
    });
    btn.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openDesktopItem(item); }
      else if (event.key === 'Delete' && item.removable) { event.preventDefault(); removeShortcut(item); }
    });
    frag.appendChild(btn);
  });
  layer.replaceChildren(frag);
}
function openDesktopItem(item) {
  if (item.appId) openApp(item.appId);
  else if (item.gameId) openApp('games', { play: item.gameId });
}
function showIconContextMenu(item, x, y) {
  const entries = [{ label: item.gameId ? 'Play ' + item.title : 'Open ' + item.title, icon: item.gameId ? 'play' : (item.icon || 'play'), action: () => openDesktopItem(item) }];
  if (item.removable) {
    entries.push({ separator: true });
    entries.push({
      label: item.gameId ? 'Remove game shortcut' : 'Uninstall web app',
      icon: 'trash', danger: true, action: async () => {
        if (item.gameId) {
          mutate((s) => { s.installedGames = (s.installedGames || []).filter((id) => id !== item.gameId); }, { reason: 'uninstall-game', immediate: true });
          toast(item.title + ' shortcut removed');
        } else {
          const ok = await confirmDialog('Uninstall ' + item.title + '?', 'This removes the web app from HZ OS on this device. Its data is not sent anywhere.', { danger: true, confirmLabel: 'Uninstall' });
          if (ok) {
            mutate((s) => { s.installedApps = (s.installedApps || []).filter((id) => id !== item.appId); }, { reason: 'uninstall-app', immediate: true });
            toast(item.title + ' uninstalled');
          }
        }
      }
    });
  }
  entries.push({ separator: true }, { label: 'Refresh desktop', icon: 'refresh', action: () => renderDesktopIcons() });
  showContextMenu(x, y, entries);
}
async function removeShortcut(item) {
  if (!item.removable) return;
  const ok = await confirmDialog(item.gameId ? 'Remove game shortcut?' : 'Uninstall web app?', item.title + ' will be removed from desktop and installed items. You can add or install it again later.', { danger: true, confirmLabel: 'Remove' });
  if (!ok) return;
  if (item.gameId) mutate((s) => { s.installedGames = (s.installedGames || []).filter((id) => id !== item.gameId); }, { reason: 'uninstall-game', immediate: true });
  else mutate((s) => { s.installedApps = (s.installedApps || []).filter((id) => id !== item.appId); }, { reason: 'uninstall-app', immediate: true });
}
function showDesktopContextMenu(x, y) {
  const wallpapers = ['aurora', 'deep', 'grid', 'midnight', 'none'];
  showContextMenu(x, y, [
    { label: 'Open Settings', icon: 'settings', action: () => openApp('settings') },
    { label: 'Open App Store', icon: 'store', action: () => openApp('store') },
    { separator: true },
    { label: 'Next wallpaper', icon: 'webgl', action: () => {
      const current = wallpapers.indexOf(getState().wallpaper);
      mutate((s) => { s.wallpaper = wallpapers[(current + 1) % wallpapers.length]; }, { reason: 'wallpaper', immediate: true });
    } },
    { label: (getState().preferences.lowMemoryMode ? 'Turn off' : 'Turn on') + ' low-memory mode', icon: 'chip', action: toggleLowMemory },
    { separator: true },
    { label: 'Arrange icons', icon: 'refresh', action: () => { mutate((s) => { s.iconPositions = {}; }, { reason: 'icon-layout', immediate: true }); renderDesktopIcons(); toast('Icons arranged', 'ok'); } },
    { label: 'Refresh desktop', icon: 'refresh', action: () => { renderDesktopIcons(); toast('Desktop refreshed'); } },
    { label: 'About HZ OS', icon: 'about', action: () => openApp('about') }
  ]);
}
function toggleLowMemory() {
  mutate((s) => { s.preferences.lowMemoryMode = !s.preferences.lowMemoryMode; }, { reason: 'low-memory', immediate: true });
  toast('Low-memory mode ' + (getState().preferences.lowMemoryMode ? 'enabled' : 'disabled'), 'ok');
}
function selectDesktopOnly() {
  desktopSelection = null;
  document.querySelectorAll('.desktop-icon.selected').forEach((node) => node.classList.remove('selected'));
}

/* ---------- start menu ---------- */
function startAppList() {
  const ids = [...Object.values(APP_DEFS).filter((app) => !app.storeApp).map((app) => app.id), ...storeAppsInstalled()];
  return [...new Set(ids)].map((id) => APP_DEFS[id]).filter(Boolean);
}
function renderStartMenu(query = '') {
  const body = $('startBody');
  if (!body) return;
  const q = String(query || '').trim().toLowerCase();
  const apps = startAppList();
  const matches = (app) => !q || [app.name, app.description, app.category, ...(app.keywords || [])].join(' ').toLowerCase().includes(q);
  const shownApps = apps.filter(matches).sort((a, b) => a.name.localeCompare(b.name));
  const frag = document.createDocumentFragment();
  const section = (title) => { const h = document.createElement('div'); h.className = 'start-section-title'; h.textContent = title; frag.appendChild(h); };
  const appButton = (app) => {
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'start-app'; btn.dataset.startApp = app.id;
    btn.innerHTML = '<span class="icon-tile">' + getIcon(app.icon || 'file', '', 20) + '</span><span class="st-label"></span>';
    btn.querySelector('.st-label').textContent = app.name; btn.title = app.description || app.name;
    btn.addEventListener('click', () => { closeStartMenu(); openApp(app.id); });
    return btn;
  };
  if (q) {
    section('Results');
    if (!shownApps.length) { const e = document.createElement('div'); e.className = 'start-empty'; e.textContent = 'No installed apps matched “' + query + '”.'; frag.appendChild(e); }
    else { const grid = document.createElement('div'); grid.className = 'start-grid'; grid.id = 'startSearchResults'; shownApps.forEach((app) => grid.appendChild(appButton(app))); frag.appendChild(grid); }
  } else {
    section('Apps');
    const grid = document.createElement('div'); grid.className = 'start-grid'; grid.id = 'startSearchResults';
    shownApps.forEach((app) => grid.appendChild(appButton(app)));
    frag.appendChild(grid);
    const games = (getState().installedGames || []).map(getGame).filter(Boolean);
    if (games.length) {
      section('Installed games');
      const gameGrid = document.createElement('div'); gameGrid.className = 'start-grid';
      games.forEach((game) => {
        const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'start-app'; btn.dataset.startGame = game.id;
        btn.innerHTML = '<span class="icon-tile">' + getIcon('games', '', 20) + '</span><span class="st-label"></span>';
        btn.querySelector('.st-label').textContent = game.title;
        btn.addEventListener('click', () => { closeStartMenu(); openApp('games', { play: game.id }); });
        gameGrid.appendChild(btn);
      });
      frag.appendChild(gameGrid);
    }
    const recent = (getState().recents.apps || []).map((id) => APP_DEFS[id]).filter((app) => app && (!app.storeApp || storeAppsInstalled().includes(app.id))).slice(0, 5);
    if (recent.length) {
      section('Recent apps');
      const list = document.createElement('div'); list.className = 'start-recent';
      recent.forEach((app) => {
        const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'start-recent-item'; btn.dataset.startApp = app.id;
        btn.innerHTML = getIcon(app.icon || 'file', '', 16) + '<span></span>';
        btn.querySelector('span').textContent = app.name;
        btn.addEventListener('click', () => { closeStartMenu(); openApp(app.id); });
        list.appendChild(btn);
      });
      frag.appendChild(list);
    }
  }
  body.replaceChildren(frag);
}
function openStartMenu() {
  const menu = $('startMenu'); const btn = $('startBtn'); const input = $('startSearch');
  if (!menu) return;
  menu.classList.remove('hidden'); btn.setAttribute('aria-expanded', 'true');
  if (input) { input.value = ''; }
  renderStartMenu('');
  refreshInstallUi();
  setTimeout(() => { try { input.focus(); } catch {} }, 30);
}
function closeStartMenu() {
  const menu = $('startMenu'); const btn = $('startBtn');
  if (!menu) return;
  menu.classList.add('hidden'); btn.setAttribute('aria-expanded', 'false');
}
function toggleStartMenu() { const menu = $('startMenu'); if (menu && !menu.classList.contains('hidden')) closeStartMenu(); else openStartMenu(); }

/* ---------- taskbar / clock / fullscreen ---------- */
function updateClock() {
  const now = new Date();
  const clock = $('clockText'), date = $('dateText');
  if (clock) {
    const opts = { hour: '2-digit', minute: '2-digit', hour12: false };
    if (getState().preferences.showSeconds) opts.second = '2-digit';
    clock.textContent = now.toLocaleTimeString([], opts);
  }
  if (date) date.textContent = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  scheduleClock();
}
function scheduleClock() {
  if (clockTimer) clearTimeout(clockTimer);
  const delay = getState().preferences.showSeconds ? 1000 : 15000;
  clockTimer = setTimeout(updateClock, delay);
}
async function toggleFullscreen(target) {
  try {
    const el = target || document.documentElement;
    if (document.fullscreenElement) { await document.exitFullscreen(); return false; }
    if (!el.requestFullscreen) { toast('Fullscreen is not available in this browser.', 'warn'); return false; }
    await el.requestFullscreen();
    return true;
  } catch (error) {
    toast('Fullscreen request failed: ' + (error && error.message ? error.message : String(error)), 'warn');
    return false;
  }
}
function syncFullscreenButton() {
  const btn = $('fullscreenBtn');
  if (!btn) return;
  const on = Boolean(document.fullscreenElement);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.title = on ? 'Exit fullscreen' : 'Toggle fullscreen';
  btn.style.color = on ? 'var(--accent-2)' : '';
}

/* ---------- app loading and context ---------- */
async function loadAppModule(appId) {
  if (moduleCache.has(appId)) return moduleCache.get(appId);
  const def = APP_DEFS[appId];
  if (!def) throw new Error('Unknown app: ' + appId);
  const promise = def.loader();
  moduleCache.set(appId, promise);
  return promise;
}
function makeAppContext(win) {
  return {
    app: APP_DEFS[win.appId], appId: win.appId, win, params: win.params || {},
    restoring: Boolean(win.params && win.params.restoring),
    getState, mutate, saveStateNow, recordRecent, toggleFavourite, clearRecents,
    openApp, openFileInOs, closeWindow: () => wm.close(win), toast,
    showDialog, confirmDialog, promptDialog, showContextMenu,
    escapeHtml, getIcon, formatBytes, formatNumber,
    downloadText, downloadDataUrl, downloadBlobUrl, toggleFullscreen,
    exportBackupData: async () => exportBackup(await exportVfs()),
    importBackupData: async (payload) => {
      validateBackup(payload);
      if (payload.vfs) await importVfs(payload.vfs);
      applyBackupState(payload);
      await saveStateNow();
      return getState();
    },
    resetAllData: async () => {
      await resetState();
      await clearVfs();
      await saveStateNow();
      return getState();
    },
    native: {
      api: nativeApi, getState: getNativeState, pair: pairNative, unpair: unpairNative,
      refresh: refreshNativeStatus, restore: restoreNativeSession, notify: notifyNativeChange,
      normalizeBase: normalizeNativeBase, isConnected: isNativeConnected
    },
    refreshDesktop: renderDesktopIcons,
    refreshStartMenu: () => { if ($('startMenu') && !$('startMenu').classList.contains('hidden')) renderStartMenu($('startSearch').value); },
    openSettings: (section) => openApp('settings', { section }),
    installPrompt: triggerInstall,
    getBootInfo: () => ({ ...bootInfo, sw: bootInfo.sw }),
    updateWindowTitle: (title) => { win.title = title; win.el.querySelector('.title-text').textContent = title; wm.renderTaskbar(); },
    closeTopDialog: closeTopDialog
  };
}
async function openApp(appId, params = {}, options = {}) {
  const def = APP_DEFS[appId];
  if (!def) { toast('Unknown app: ' + appId, 'err'); return null; }
  if (def.storeApp && !storeAppsInstalled().includes(appId)) {
    toast(def.name + ' is not installed. Install it from the App Store first.', 'warn');
    return null;
  }
  const state = getState();
  if (state.preferences.lowMemoryMode && def.heavy) {
    for (const other of wm.list()) {
      if (other.id !== (wm.findByApp(appId) || {}).id && other.app && other.app.heavy) {
        const name = other.title; wm.close(other); toast('Low-memory mode closed background app: ' + name, 'warn');
      }
    }
  }
  if (!options.skipRecent) recordRecent('apps', appId);
  const geometry = appId === 'browser' ? null : (options.geometry || (state.windowSettings && state.windowSettings[appId]) || null);
  const win = await wm.open(appId, params, geometry);
  if (win && params && params.play && appId === 'games') { /* games module handles play param */ }
  if (win && appId === 'browser') {
    try {
      const area = wm.workArea();
      win.maximized = true; win.snapped = null;
      win.restoreRect = null;
      win.el.classList.add('maximized'); win.el.classList.remove('snapped');
      win.rect = { x: 0, y: 0, w: area.w, h: area.h };
      wm.applyRect(win, win.rect);
      wm.focus(win);
    } catch (error) {}
  }
  return win;
}
function openCommandPalette() {
  const existing = document.getElementById('hzCommandPalette');
  if (existing) { existing.remove(); return; }
  const overlay = document.createElement('div');
  overlay.id = 'hzCommandPalette';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;display:grid;place-items:start center;padding-top:12vh;background:rgba(2,6,14,.55)';
  const panel = document.createElement('div');
  panel.style.cssText = 'width:min(560px,92vw);background:var(--surface);border:1px solid var(--line-2);border-radius:12px;padding:10px;box-shadow:0 20px 60px rgba(0,0,0,.5)';
  const input = document.createElement('input');
  input.className = 'field'; input.placeholder = 'Search apps, files, themes…'; input.style.width = '100%';
  const list = document.createElement('div'); list.style.cssText = 'max-height:320px;overflow:auto;margin-top:8px';
  panel.append(input, list);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  const apps = Object.values(APP_DEFS);
  function renderList(q) {
    const needle = String(q || '').trim().toLowerCase();
    list.innerHTML = '';
    const matches = apps.filter((a) => !needle || (a.name + ' ' + (a.description || '') + ' ' + (a.category || '')).toLowerCase().includes(needle));
    matches.slice(0, 12).forEach((app, index) => {
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'list-item' + (index === 0 ? ' active' : ''); btn.style.width = '100%'; btn.textContent = app.name;
      btn.addEventListener('click', () => { overlay.remove(); openApp(app.id); });
      list.appendChild(btn);
    });
    if (!matches.length) { const empty = document.createElement('div'); empty.className = 'empty'; empty.textContent = 'No matches'; list.appendChild(empty); }
  }
  input.addEventListener('input', () => renderList(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { overlay.remove(); }
    if (e.key === 'Enter') { const first = list.querySelector('button'); if (first) first.click(); }
  });
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  renderList('');
  input.focus();
}

async function openFileInOs(path) {
  const record = await stat(path);
  if (!record || record.type !== 'file') return null;
  const name = baseName(path);
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  let content = '';
  try { content = dataUrlToText(record.dataUrl); } catch (error) { content = ''; }
  if (ext === 'py') return openApp('python', { path, content });
  if (['txt', 'md', 'json', 'js', 'css', 'rs'].includes(ext)) return openApp('notes', { path, content });
  if (ext === 'html' || ext === 'htm') return openApp('browser', { url: record.dataUrl });
  if (['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif'].includes(ext)) return openApp('media-studio', { path });
  return openApp('files', { path });
}

async function renderApp(win, contentEl) {
  try {
    const mod = await loadAppModule(win.appId);
    if (win.closed) return null;
    if (typeof mod.render !== 'function') throw new Error('App module has no render function');
    const result = await mod.render(contentEl, makeAppContext(win));
    if (win.closed) {
      if (typeof result === 'function') { try { result(); } catch {} }
      else if (result && typeof result.cleanup === 'function') { try { result.cleanup(); } catch {} }
      return null;
    }
    return result;
  } catch (error) {
    console.error('HZ OS app failed to open:', win.appId, error);
    contentEl.innerHTML = '<div class="app-body"><div class="err-banner">This app failed to open: ' + escapeHtml(error && error.message ? error.message : String(error)) + '</div></div>';
    return null;
  }
}

/* ---------- keyboard shortcuts ---------- */
function onKeyDown(event) {
  const target = event.target;
  const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
  if (event.key === 'Escape') {
    if (closeTopDialog()) { event.preventDefault(); return; }
    const ctxMenu = $('contextMenu');
    if (ctxMenu && !ctxMenu.classList.contains('hidden')) { closeContextMenu(); event.preventDefault(); return; }
    const start = $('startMenu');
    if (start && !start.classList.contains('hidden')) { closeStartMenu(); event.preventDefault(); return; }
    selectDesktopOnly();
    return;
  }
  if (event.altKey && event.key === 'Tab') {
    event.preventDefault(); closeStartMenu(); closeContextMenu(); wm.cycle(); return;
  }
  if (event.altKey && event.key === 'F4') {
    event.preventDefault(); wm.closeActive(); return;
  }
  if (event.altKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
    const active = wm.getActive();
    if (active) {
      event.preventDefault();
      if (event.key === 'ArrowLeft') wm.snap(active, 'left');
      else if (event.key === 'ArrowRight') wm.snap(active, 'right');
      else if (event.key === 'ArrowUp') wm.snap(active, 'top');
      else if (event.key === 'ArrowDown') {
        if (active.maximized || active.snapped) wm.unsnap(active);
        else wm.toggleMinimize(active, true);
      }
    }
    return;
  }
  if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'k') {
    event.preventDefault(); openStartMenu(); return;
  }
  if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'm') { event.preventDefault(); toggleLowMemory(); return; }
  if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'f') { event.preventDefault(); toggleFullscreen(); return; }
  if ((event.altKey && event.code === 'Space') || (event.ctrlKey && event.key.toLowerCase() === 'k')) { event.preventDefault(); openCommandPalette(); return; }
  if (typing) return;
}

/* ---------- session restore / persistence wiring ---------- */
function syncSessionWindows() {
  if (!wm) return;
  const current = wm.list().map((w) => w.appId).filter((id, index, arr) => arr.indexOf(id) === index);
  const previous = ((getState().lastSession && getState().lastSession.windows) || []).map((w) => w.appId);
  if (JSON.stringify(current) === JSON.stringify(previous)) return;
  mutate((s) => { s.lastSession = { windows: current.map((appId) => ({ appId })) }; }, { reason: 'session' });
}
function bindWm() {
  const saved = getState().windowSettings || {};
  wm = new WindowManager({
    layer: $('windowsLayer'), desktop: $('desktop'), taskbarApps: $('taskbarApps'), snapPreview: $('snapPreview'),
    getApp: (appId) => APP_DEFS[appId],
    renderApp,
    onGeometryChange: (appId, rect) => {
      mutate((s) => { s.windowSettings = { ...(s.windowSettings || {}), [appId]: rect }; }, { reason: 'window-geometry' });
    },
    onChange: () => { syncSessionWindows(); },
    onClose: () => { syncSessionWindows(); },
    onWindowContextMenu: (win, x, y) => {
      showContextMenu(x, y, [
        { label: 'Minimize', icon: 'file', action: () => wm.toggleMinimize(win, true) },
        { label: (win.maximized ? 'Restore' : 'Maximize'), icon: 'fullscreen', action: () => wm.toggleMaximize(win) },
        { separator: true },
        { label: 'Snap left', icon: 'back', action: () => wm.snap(win, 'left') },
        { label: 'Snap right', icon: 'play', action: () => wm.snap(win, 'right') },
        { label: 'Snap top-left', action: () => wm.snap(win, 'topleft') },
        { label: 'Snap top-right', action: () => wm.snap(win, 'topright') },
        { label: 'Snap bottom-left', action: () => wm.snap(win, 'bottomleft') },
        { label: 'Snap bottom-right', action: () => wm.snap(win, 'bottomright') },
        { separator: true },
        { label: 'Close', icon: 'trash', danger: true, action: () => wm.close(win) }
      ]);
    }
  });
}
async function restoreLastSession() {
  const s = getState();
  if (!s.preferences.restoreSession) return;
  const saved = (s.lastSession && Array.isArray(s.lastSession.windows) ? s.lastSession.windows : []).map((w) => w && w.appId).filter(Boolean);
  const unique = saved.filter((id, index, arr) => arr.indexOf(id) === index);
  const restoreable = unique.filter((id) => {
    const def = APP_DEFS[id];
    if (!def) return false;
    if (def.storeApp && !storeAppsInstalled().includes(id)) return false;
    if (def.heavy) return false; // never auto-load games, WASM demos or WebGL animations at startup
    return true;
  });
  const cap = s.preferences.lowMemoryMode ? 1 : 3;
  for (const appId of restoreable.slice(0, cap)) {
    await openApp(appId, { restoring: true }, { skipRecent: true });
  }
}
function onStateChanged(state, reason) {
  applyAppearance();
  renderNativeIndicator();
  if (reason !== 'window-geometry') {
    renderDesktopIcons();
  }
  if ($('startMenu') && !$('startMenu').classList.contains('hidden')) renderStartMenu($('startSearch').value || '');
  if (reason === 'low-memory' || reason === 'reset' || reason === 'import' || reason === 'load') {
    renderDesktopIcons();
    renderNativeIndicator();
  }
  if (reason === 'import' || reason === 'reset') { saveStateNow().catch(() => {}); }
  scheduleClock();
}
function setupEventListeners() {
  $('startBtn').addEventListener('click', (event) => { event.stopPropagation(); toggleStartMenu(); });
  $('startSearch').addEventListener('input', (event) => renderStartMenu(event.target.value));
  $('startSearch').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      const first = $('startBody').querySelector('[data-start-app], [data-start-game]');
      if (first) first.click();
    }
  });
  $('openSettingsBtn').addEventListener('click', () => { closeStartMenu(); openApp('settings'); });
  $('installAppBtn').addEventListener('click', triggerInstall);
  $('nativeIndicator').addEventListener('click', () => openApp('linux'));
  $('fullscreenBtn').addEventListener('click', () => toggleFullscreen());
  $('clockBtn').addEventListener('click', () => openApp('settings', { section: 'system' }));
  document.addEventListener('fullscreenchange', syncFullscreenButton);
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('pointerdown', (event) => {
    const menu = $('contextMenu');
    if (menu && !menu.classList.contains('hidden') && !event.target.closest('#contextMenu')) closeContextMenu();
    const start = $('startMenu');
    if (start && !start.classList.contains('hidden') && !event.target.closest('#startMenu') && !event.target.closest('#startBtn')) closeStartMenu();
  }, true);
  window.addEventListener('resize', () => { if (!wm) return; for (const win of wm.list()) { const area = wm.workArea(); if (win.maximized) continue; const r = win.rect; const x = Math.max(0, Math.min(Math.max(0, area.w - 100), r.x)); const y = Math.max(0, Math.min(Math.max(0, area.h - 60), r.y)); wm.applyRect(win, { x, y, w: Math.min(r.w, area.w), h: Math.min(r.h, area.h) }); } });
  window.addEventListener('beforeunload', () => { saveStateNow().catch(() => {}); });
  window.addEventListener('hz-native-change', renderNativeIndicator);
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); deferredInstallPrompt = event; refreshInstallUi();
  });
  window.addEventListener('appinstalled', () => { deferredInstallPrompt = null; refreshInstallUi(); toast('HZ OS installed', 'ok'); });
  $('desktop').addEventListener('contextmenu', (event) => {
    if (event.target.closest('.hz-window') || event.target.closest('.desktop-icon')) return;
    event.preventDefault(); closeStartMenu(); showDesktopContextMenu(event.clientX, event.clientY);
  });
  $('desktop').addEventListener('pointerdown', (event) => {
    if (event.target.closest('.hz-window') || event.target.closest('.desktop-icon')) return;
    selectDesktopOnly();
  });
  $('windowsLayer').addEventListener('contextmenu', (event) => {
    if (event.target.closest('.hz-window')) return;
    event.preventDefault(); showDesktopContextMenu(event.clientX, event.clientY);
  });
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) { bootInfo.sw = 'unavailable'; return; }
  if (!/^https?:$/.test(location.protocol)) { bootInfo.sw = 'not registered (non-http origin)'; return; }
  try {
    swRegistration = await navigator.serviceWorker.register('./sw.js', { scope: './' });
    bootInfo.sw = 'registered';
    window.addEventListener('hz-sw-update', () => {});
  } catch (error) {
    bootInfo.sw = 'registration failed: ' + (error && error.message ? error.message : String(error));
  }
}

async function boot() {
  const bootStatus = $('bootStatus');
  try {
    if (bootStatus) bootStatus.textContent = 'Loading saved desktop…';
    await loadState();
    bootInfo.memoryMode = false;
    await ensureSeed();
    if (bootStatus) bootStatus.textContent = 'Preparing windows…';
    bindWm();
    setupEventListeners();
    onStateChange(onStateChanged);
    renderDesktopIcons();
    updateClock();
    renderNativeIndicator();
    syncFullscreenButton();
    refreshInstallUi();
    if (bootStatus) bootStatus.textContent = 'Restoring desktop state…';
    await restoreNativeSession().catch(() => {});
    renderNativeIndicator();
    await restoreLastSession().catch(() => {});
    const params = new URLSearchParams(location.search);
    const initialApp = params.get('app');
    if (initialApp && APP_DEFS[initialApp]) await openApp(initialApp, {}, { skipRecent: false });
    const paramsPlay = params.get('game');
    if (paramsPlay && getGame(paramsPlay)) await openApp('games', { play: paramsPlay });
    registerServiceWorker().catch(() => {});
    bootInfo.startupMs = Math.round(performance.now() - bootStart);
    bootInfo.bootedAt = new Date().toISOString();
    bootInfo.version = HZ_VERSION;
    bootInfo.userAgent = navigator.userAgent;
    bootInfo.deviceMemory = typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : null;
    bootInfo.crossOriginIsolated = typeof crossOriginIsolated === 'boolean' ? crossOriginIsolated : false;
    window.HZ_OS = {
      version: HZ_VERSION,
      openApp,
      closeApp: (appId) => { const w = wm.findByApp(appId); if (w) wm.close(w); },
      getState,
      mutate,
      exportBackup: async () => exportBackup(await exportVfs()),
      applyBackup: async (payload) => { validateBackup(payload); if (payload.vfs) await importVfs(payload.vfs); const result = applyBackupState(payload); await saveStateNow(); return result; },
      reset: async () => { if (getNativeState().paired) await unpairNative().catch(() => {}); await resetState(); await clearVfs(); await saveStateNow(); notifyNativeChange(); },
      apps: Object.values(APP_DEFS).map((a) => ({ id: a.id, name: a.name, category: a.category, storeApp: Boolean(a.storeApp), desktop: Boolean(a.desktop) })),
      games: GAMES.map((g) => ({ id: g.id, title: g.title, url: g.url })),
      get wm() { return wm; },
      native: {
        getState: getNativeState, pair: pairNative, unpair: unpairNative, restore: restoreNativeSession,
        api: nativeApi, notify: notifyNativeChange, hasTokenInMemory: () => hasNativeSessionInMemory()
      },
      bootInfo,
      showToast: toast,
      toggleFullscreen,
      storeItems: STORE_ITEMS.map((i) => ({ id: i.id, name: i.name, kind: i.kind }))
    };
    window.__hzBoot = bootInfo;
    const bootEl = $('bootScreen');
    if (bootEl) { bootEl.classList.add('done'); setTimeout(() => { try { bootEl.remove(); } catch {} }, 320); }
  } catch (error) {
    console.error('HZ OS boot failed:', error);
    if (bootStatus) {
      bootStatus.textContent = 'Boot failed: ' + (error && error.message ? error.message : String(error));
      bootStatus.style.color = '#ff9b9b';
    }
  }
}

boot();
