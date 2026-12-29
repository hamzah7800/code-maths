/* HZ OS 0.1 Settings: appearance, low-memory mode, startup, PWA install, storage,
 * backup/import/reset. Credentials are never stored in IndexedDB or backups. */
import { formatBytes } from '../fs.js';
import { HZ_VERSION } from '../state.js';

const WALLPAPERS = [
  { id: 'aurora', label: 'Aurora' }, { id: 'deep', label: 'Deep blue' }, { id: 'grid', label: 'Grid' },
  { id: 'midnight', label: 'Midnight' }, { id: 'none', label: 'Plain black' }
];

export async function render(container, ctx) {
  const { getState, mutate, escapeHtml, getIcon, native } = ctx;
  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-main settings-main">' +
        '<section class="panel" id="settingsAppearance">' +
          '<h3>Appearance</h3>' +
          '<div class="settings-row"><span class="settings-label">Wallpaper</span><div class="wallpaper-grid" id="settingsWallpapers"></div></div>' +
          '<div class="settings-row"><label class="settings-label" for="settingsTheme">Theme</label><select class="field" id="settingsTheme"><option value="midnight">Midnight Dark</option><option value="neon">Cyber Neon</option><option value="glass">Classic Glass</option><option value="light">Clean Light</option><option value="navy">Navy (legacy)</option><option value="black">Black</option><option value="slate">Slate</option></select></div>' +
          '<div class="settings-row"><label class="settings-label" for="settingsAccent">Accent colour</label><select class="field" id="settingsAccent"><option value="blue">Blue</option><option value="cyan">Cyan</option><option value="violet">Violet</option></select></div>' +
          '<div class="settings-row"><label class="settings-label" for="settingsReduceMotion">Reduce motion</label><input type="checkbox" id="settingsReduceMotion"></div>' +
          '<div class="settings-row"><label class="settings-label" for="settingsShowSeconds">Show seconds in clock</label><input type="checkbox" id="settingsShowSeconds"></div>' +
        '</section>' +
        '<section class="panel" id="settingsPerformance">' +
          '<h3>Performance &amp; startup</h3>' +
          '<div class="settings-row"><label class="settings-label" for="settingsLowMemory">Low-memory mode</label><input type="checkbox" id="settingsLowMemory"></div>' +
          '<p class="note" style="margin:0 0 8px">Low-memory mode closes another open heavy app (Web Games, WASM Lab, WebGL Lab) before opening a heavy app, limits session restore to one lightweight window and never auto-starts heavy demos. It does not claim a specific RAM saving unless measured.</p>' +
          '<div class="settings-row"><label class="settings-label" for="settingsRestoreSession">Restore lightweight apps on next launch</label><input type="checkbox" id="settingsRestoreSession"></div>' +
          '<div class="kv" id="settingsRuntimeInfo"></div>' +
          '<div class="toolbar-row" style="margin-top:8px"><button class="btn small" type="button" id="settingsMeasureHeap">Measure JS heap now</button><span class="note" id="settingsHeapResult" style="margin:0">Not measured yet.</span></div>' +
        '</section>' +
        '<section class="panel" id="settingsInstall">' +
          '<h3>Install as an app (PWA)</h3>' +
          '<p class="note" style="margin:0 0 8px">HZ OS is a PWA with a web manifest and service worker cache. The browser controls installation; HZ OS can only open the install prompt when the browser offers it. If the button is disabled, use the browser menu “Install app”.</p>' +
          '<div class="toolbar-row"><button class="btn primary" type="button" id="settingsInstallBtn">' + getIcon('download', '', 14) + ' Install HZ OS…</button><span class="note" id="settingsInstallNote" style="margin:0"></span></div>' +
        '</section>' +
        '<section class="panel" id="settingsData">' +
          '<h3>Storage, backup &amp; reset</h3>' +
          '<p class="note" style="margin:0 0 8px">Backups include settings and browser virtual files only (<code>containsCredentials: false</code>). Native session tokens, Wine/Minecraft/launcher files and passwords are never written to IndexedDB or backups.</p>' +
          '<div class="kv" id="settingsStorageInfo"></div>' +
          '<div class="toolbar-row" style="margin-top:10px">' +
            '<button class="btn small" type="button" id="settingsExportBtn">' + getIcon('download', '', 14) + ' Export backup</button>' +
            '<button class="btn small" type="button" id="settingsImportBtn">' + getIcon('upload', '', 14) + ' Import backup</button>' +
            '<input type="file" id="settingsImportFile" accept="application/json,.json" class="hidden">' +
            '<button class="btn small danger" type="button" id="settingsResetBtn">' + getIcon('trash', '', 14) + ' Reset HZ OS…</button>' +
          '</div>' +
          '<div id="settingsDataResult" class="result-box" style="margin-top:10px"><span class="note">No backup operation in this window yet.</span></div>' +
        '</section>' +
        '<p class="note" style="text-align:center">HZ OS ' + escapeHtml(HZ_VERSION) + ' · browser-first desktop · not a bootable Linux distribution</p>' +
      '</div>' +
    '</div>';
  const wallpapersEl = container.querySelector('#settingsWallpapers');
  const themeSel = container.querySelector('#settingsTheme');
  const accentSel = container.querySelector('#settingsAccent');
  const reduceMotion = container.querySelector('#settingsReduceMotion');
  const showSeconds = container.querySelector('#settingsShowSeconds');
  const lowMemory = container.querySelector('#settingsLowMemory');
  const restoreSession = container.querySelector('#settingsRestoreSession');
  const runtimeInfo = container.querySelector('#settingsRuntimeInfo');
  const heapResult = container.querySelector('#settingsHeapResult');
  const installBtn = container.querySelector('#settingsInstallBtn');
  const installNote = container.querySelector('#settingsInstallNote');
  const storageInfo = container.querySelector('#settingsStorageInfo');
  const importFile = container.querySelector('#settingsImportFile');
  const dataResult = container.querySelector('#settingsDataResult');

  function sync() {
    const s = getState();
    wallpapersEl.querySelectorAll('[data-wallpaper]').forEach((b) => b.classList.toggle('active', b.dataset.wallpaper === s.wallpaper));
    themeSel.value = s.theme || 'navy';
    accentSel.value = s.accent || 'blue';
    reduceMotion.checked = Boolean(s.preferences.reduceMotion);
    showSeconds.checked = Boolean(s.preferences.showSeconds);
    lowMemory.checked = Boolean(s.preferences.lowMemoryMode);
    restoreSession.checked = Boolean(s.preferences.restoreSession);
  }
  function buildWallpapers() {
    wallpapersEl.replaceChildren();
    WALLPAPERS.forEach((w) => {
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'wallpaper-swatch'; btn.dataset.wallpaper = w.id; btn.title = w.label; btn.setAttribute('aria-label', 'Wallpaper: ' + w.label);
      const preview = document.createElement('span'); preview.className = 'wp-preview wp-' + w.id;
      const label = document.createElement('span'); label.className = 'wp-label'; label.textContent = w.label;
      btn.append(preview, label);
      btn.addEventListener('click', () => { mutate((st) => { st.wallpaper = w.id; }, { reason: 'wallpaper', immediate: true }); sync(); ctx.toast('Wallpaper: ' + w.label, 'ok'); });
      wallpapersEl.appendChild(btn);
    });
  }
  function renderRuntimeInfo() {
    const boot = ctx.getBootInfo();
    const rows = [
      ['Version', HZ_VERSION],
      ['Cold startup (this session, measured)', boot.startupMs != null ? boot.startupMs + ' ms' : 'not available yet'],
      ['Boot completed', boot.bootedAt || '—'],
      ['Service worker', boot.sw || 'not registered yet (registration runs after boot)'],
      ['Low-memory mode', getState().preferences.lowMemoryMode ? 'on' : 'off'],
      ['Native runtime', native.getState().connected ? 'connected' : 'browser-only (not paired)'],
      ['deviceMemory hint', typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory + ' GB' : 'not exposed'],
      ['Cross-origin isolated (threads)', typeof crossOriginIsolated === 'boolean' && crossOriginIsolated ? 'yes' : 'no']
    ];
    runtimeInfo.replaceChildren();
    rows.forEach(([k, v]) => { const r = document.createElement('div'); r.className = 'kv-row'; const a = document.createElement('span'); a.className = 'kv-k'; a.textContent = k; const b = document.createElement('span'); b.className = 'kv-v'; b.textContent = String(v); r.append(a, b); runtimeInfo.appendChild(r); });
    const standalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
    installNote.textContent = standalone ? 'Running as installed app.' : 'If your browser supports PWA install, it offers the prompt here or in the browser menu.';
  }
  async function renderStorage() {
    const rows = [];
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        rows.push(['Origin storage used', formatBytes(est.usage || 0)]);
        rows.push(['Origin storage quota', formatBytes(est.quota || 0)]);
      } else rows.push(['Origin storage estimate', 'Storage API not available in this browser']);
    } catch { rows.push(['Origin storage estimate', 'unavailable']); }
    rows.push(['Installed web apps', (getState().installedApps || []).length ? getState().installedApps.join(', ') : 'none']);
    rows.push(['Installed games', (getState().installedGames || []).join(', ') || 'none']);
    rows.push(['Backup contents', 'settings + virtual files only; no credentials']);
    storageInfo.replaceChildren();
    rows.forEach(([k, v]) => { const r = document.createElement('div'); r.className = 'kv-row'; const a = document.createElement('span'); a.className = 'kv-k'; a.textContent = k; const b = document.createElement('span'); b.className = 'kv-v'; b.textContent = String(v); r.append(a, b); storageInfo.appendChild(r); });
  }
  function measureHeap() {
    const perf = window.performance;
    if (perf && perf.memory && typeof perf.memory.usedJSHeapSize === 'number') {
      heapResult.textContent = 'JS heap used: ' + formatBytes(perf.memory.usedJSHeapSize) + ' of ' + formatBytes(perf.memory.totalJSHeapSize) + ' (Chromium performance.memory, this tab only).';
    } else {
      heapResult.textContent = 'performance.memory is not exposed by this browser; JS heap size cannot be measured from JavaScript here.';
    }
  }
  async function exportBackup() {
    try {
      const payload = await ctx.exportBackupData();
      const name = 'hz-os-backup-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json';
      ctx.downloadText(name, JSON.stringify(payload, null, 2), 'application/json');
      dataResult.innerHTML = '<span class="ok-text">Backup exported:</span> <span class="note">' + escapeHtml(name) + ' — ' + (payload.vfs && payload.vfs.files ? payload.vfs.files.length + ' virtual file entries' : 'no VFS payload') + ', containsCredentials=' + String(payload.containsCredentials) + '.</span>';
      ctx.toast('Backup exported', 'ok');
    } catch (e) { dataResult.innerHTML = '<span class="err-text">Export failed:</span> ' + escapeHtml(e && e.message ? e.message : String(e)); ctx.toast('Export failed', 'err'); }
  }
  async function importBackupFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      let payload;
      try { payload = JSON.parse(text); } catch { throw new Error('File is not valid JSON'); }
      if (!payload || payload.app !== 'hz-os') throw new Error('Not an HZ OS backup file');
      const filesCount = payload.vfs && Array.isArray(payload.vfs.files) ? payload.vfs.files.length : 0;
      const ok = await ctx.confirmDialog('Import HZ OS backup?', 'This replaces HZ OS settings' + (filesCount ? ' and the browser virtual filesystem (' + filesCount + ' entries)' : '') + ' in this browser profile. The current data is not merged. Export the current state first if you need it. Native files, Wine/Minecraft data and native sessions are not touched.', { confirmLabel: 'Import backup', confirmId: 'settingsImportConfirm' });
      if (!ok) return;
      await ctx.importBackupData(payload);
      sync(); renderRuntimeInfo(); await renderStorage(); ctx.refreshDesktop();
      dataResult.innerHTML = '<span class="ok-text">Backup imported:</span> <span class="note">' + escapeHtml(file.name || 'backup.json') + ' — settings' + (filesCount ? ' and ' + filesCount + ' virtual file entries' : '') + ' restored.</span>';
      ctx.toast('Backup imported', 'ok');
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      dataResult.innerHTML = '<span class="err-text">Import failed:</span> ' + escapeHtml(msg);
      ctx.toast('Import failed: ' + msg, 'err');
    }
  }
  async function resetAll() {
    const ok = await ctx.confirmDialog('Reset HZ OS on this device?', 'This deletes HZ OS settings, installed web apps/games, custom game URLs, window layout, notes and the browser virtual filesystem in this browser profile, then restores defaults. Saved native files, Wine prefixes, Minecraft instances and launcher data are NOT deleted. Native pairing is disconnected. This cannot be undone.', { danger: true, confirmLabel: 'Reset HZ OS', confirmId: 'settingsResetConfirm' });
    if (!ok) return;
    try {
      if (native.getState().paired) await native.unpair().catch(() => {});
      await ctx.resetAllData();
      native.notify();
      sync(); renderRuntimeInfo(); await renderStorage(); ctx.refreshDesktop();
      dataResult.innerHTML = '<span class="ok-text">HZ OS reset complete.</span> <span class="note">Defaults restored. Open apps may still show previous data until reopened.</span>';
      ctx.toast('HZ OS reset to defaults', 'ok');
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      dataResult.innerHTML = '<span class="err-text">Reset failed:</span> ' + escapeHtml(msg);
      ctx.toast('Reset failed: ' + msg, 'err');
    }
  }

  wallpapersEl && buildWallpapers();
  themeSel.addEventListener('change', () => { mutate((s) => { s.theme = themeSel.value; }, { reason: 'theme', immediate: true }); ctx.toast('Theme: ' + themeSel.value, 'ok'); });
  accentSel.addEventListener('change', () => { mutate((s) => { s.accent = accentSel.value; }, { reason: 'accent', immediate: true }); ctx.toast('Accent: ' + accentSel.value, 'ok'); });
  reduceMotion.addEventListener('change', () => { mutate((s) => { s.preferences.reduceMotion = reduceMotion.checked; }, { reason: 'reduce-motion', immediate: true }); sync(); });
  showSeconds.addEventListener('change', () => { mutate((s) => { s.preferences.showSeconds = showSeconds.checked; }, { reason: 'show-seconds', immediate: true }); sync(); });
  lowMemory.addEventListener('change', () => { mutate((s) => { s.preferences.lowMemoryMode = lowMemory.checked; }, { reason: 'low-memory', immediate: true }); sync(); renderRuntimeInfo(); ctx.toast('Low-memory mode ' + (lowMemory.checked ? 'enabled' : 'disabled'), 'ok'); });
  restoreSession.addEventListener('change', () => { mutate((s) => { s.preferences.restoreSession = restoreSession.checked; }, { reason: 'restore-session', immediate: true }); sync(); });
  container.querySelector('#settingsMeasureHeap').addEventListener('click', measureHeap);
  installBtn.addEventListener('click', async () => { installBtn.disabled = true; try { await ctx.installPrompt(); } finally { installBtn.disabled = false; renderRuntimeInfo(); } });
  container.querySelector('#settingsExportBtn').addEventListener('click', exportBackup);
  container.querySelector('#settingsImportBtn').addEventListener('click', () => { importFile.value = ''; importFile.click(); });
  importFile.addEventListener('change', () => importBackupFile(importFile.files && importFile.files[0]));
  container.querySelector('#settingsResetBtn').addEventListener('click', resetAll);

  sync(); renderRuntimeInfo(); await renderStorage();
  const onNative = () => { renderRuntimeInfo(); };
  window.addEventListener('hz-native-change', onNative);
  return () => { window.removeEventListener('hz-native-change', onNative); };
}
