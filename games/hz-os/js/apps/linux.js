/* HZ OS 0.1 Linux Native app: pairing, genuine system info, approved app launching, process
 * tracking/logs/termination and approved directories. Requires the optional loopback Rust
 * companion. Browser-only mode shows honest browser information and no fabricated Linux data. */
import { nativeApi, DEFAULT_NATIVE_BASE } from '../native.js';
import { formatBytes } from '../fs.js';

export async function render(container, ctx) {
  const { escapeHtml, getIcon, native } = ctx;
  let status = null, apps = [], processes = [], roots = [], logs = null;
  let error = '';
  let busy = false;
  const ns0 = native.getState();

  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<span class="pill" id="nativeModePill">Browser-only mode</span>' +
        '<span class="grow"></span>' +
        '<button class="btn small" type="button" id="nativeRefreshBtn">' + getIcon('refresh', '', 14) + ' Refresh from runtime</button>' +
        '<button class="btn small" type="button" id="nativeOpenFilesBtn">' + getIcon('files', '', 14) + ' Native Files</button>' +
      '</div>' +
      '<div class="app-main native-main">' +
        '<section class="panel" id="nativePairPanel">' +
          '<h3>Pair native runtime (loopback only)</h3>' +
          '<p class="note" style="margin:0 0 8px">Start <code>games/hz-os/native</code> on a Linux host (or Crostini / WSL2 where supported), then enter the pairing code printed by the runtime. The code is exchanged for a random session token. HZ OS never asks for your Linux password. Only http://127.0.0.1 or http://localhost addresses are accepted.</p>' +
          '<div class="native-pair-row">' +
            '<label class="note" for="nativeBaseUrl">Runtime URL</label>' +
            '<input class="field" id="nativeBaseUrl" type="url" value="' + escapeHtml(ns0.baseUrl || DEFAULT_NATIVE_BASE) + '" spellcheck="false" autocomplete="off">' +
            '<label class="note" for="nativePairCode">Pairing code</label>' +
            '<input class="field" id="nativePairCode" type="text" placeholder="Code printed by the native companion" spellcheck="false" autocomplete="off">' +
            '<button class="btn primary" type="button" id="nativePairBtn">Pair</button>' +
            '<button class="btn small danger" type="button" id="nativeUnpairBtn">Unpair</button>' +
          '</div>' +
          '<div id="nativeStatusText" class="status-line" style="margin-top:10px">Status: not paired. Browser-only HZ OS works without the native runtime.</div>' +
          '<div id="nativeErrorBanner" class="err-banner hidden" style="margin-top:8px"></div>' +
        '</section>' +
        '<section class="panel"><h3>System information</h3><div id="nativeSystemInfo" class="result-box"><span class="note">Not connected. Showing browser information only; no Linux system information is invented.</span></div></section>' +
        '<div class="two-col">' +
          '<section class="panel"><h3>Approved applications</h3><div id="nativeAppsList" class="list"><div class="note">Pair the native runtime to list approved applications.</div></div></section>' +
          '<section class="panel"><h3>Approved directories</h3><div id="nativeRootsList" class="list"><div class="note">Pair the native runtime to list approved directories.</div></div></section>' +
        '</div>' +
        '<section class="panel"><h3>Processes started by the native runtime</h3><div class="toolbar-row"><span class="note" style="margin:0">Only processes launched through the approved app list are shown. HZ OS cannot inspect or kill arbitrary processes.</span><span class="grow"></span><button class="btn small" type="button" id="nativeRefreshProcsBtn">Refresh processes</button></div><div id="nativeProcessesList" class="list" style="margin-top:8px"><div class="note">No native runtime paired.</div></div><div id="nativeLogBox" class="hidden" style="margin-top:10px"></div></section>' +
      '</div>' +
    '</div>';
  const modePill = container.querySelector('#nativeModePill');
  const statusText = container.querySelector('#nativeStatusText');
  const errorBanner = container.querySelector('#nativeErrorBanner');
  const systemInfo = container.querySelector('#nativeSystemInfo');
  const appsList = container.querySelector('#nativeAppsList');
  const rootsList = container.querySelector('#nativeRootsList');
  const procsList = container.querySelector('#nativeProcessesList');
  const logBox = container.querySelector('#nativeLogBox');
  const baseInput = container.querySelector('#nativeBaseUrl');
  const codeInput = container.querySelector('#nativePairCode');

  function setError(msg) { error = msg || ''; errorBanner.textContent = error; errorBanner.classList.toggle('hidden', !error); }
  function renderStatus() {
    const ns = native.getState();
    if (ns.connected) {
      modePill.textContent = 'Native runtime connected'; modePill.className = 'pill ok';
      statusText.textContent = 'Status: connected to ' + ns.baseUrl + ' (session token kept in memory/sessionStorage only, never IndexedDB or backups).';
    } else if (ns.paired) {
      modePill.textContent = 'Native runtime reconnecting'; modePill.className = 'pill warn';
      statusText.textContent = 'Status: paired but not connected' + (ns.lastError ? ' — ' + ns.lastError : '') + '. Press Refresh or pair again.';
    } else {
      modePill.textContent = 'Browser-only mode'; modePill.className = 'pill warn';
      statusText.textContent = 'Status: not paired. Browser-only HZ OS works without the native runtime.' + (ns.lastError ? ' ' + ns.lastError : '');
    }
    modePill.title = ns.connected ? 'Paired loopback runtime: ' + ns.baseUrl : 'Optional native Linux runtime is not connected';
    container.querySelector('#nativePairBtn').disabled = busy;
    container.querySelector('#nativeUnpairBtn').disabled = busy || !ns.paired;
  }
  function addKv(parent, k, v) {
    const r = document.createElement('div'); r.className = 'kv-row';
    const a = document.createElement('span'); a.className = 'kv-k'; a.textContent = k;
    const b = document.createElement('span'); b.className = 'kv-v'; b.textContent = String(v == null || v === '' ? '—' : v);
    r.append(a, b); parent.appendChild(r);
  }
  function browserInfo() {
    const box = document.createElement('div'); box.className = 'stack';
    const warn = document.createElement('div'); warn.className = 'warn-banner';
    warn.textContent = 'Native runtime not connected. This is browser-only mode: browser information is shown, not Linux system data. Linux/Minecraft/Wine features need the optional paired native companion.';
    const kv = document.createElement('div'); kv.className = 'kv';
    addKv(kv, 'Mode', 'Browser-only PWA');
    addKv(kv, 'Platform (user agent)', navigator.platform || 'unknown');
    addKv(kv, 'Logical CPU threads reported by browser', navigator.hardwareConcurrency || 'unknown');
    addKv(kv, 'deviceMemory hint', typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory + ' GB (browser hint, capped)' : 'not exposed');
    addKv(kv, 'Cross-origin isolated', typeof crossOriginIsolated === 'boolean' && crossOriginIsolated ? 'yes' : 'no');
    addKv(kv, 'WebAssembly', typeof WebAssembly === 'object' ? 'available' : 'unavailable');
    addKv(kv, 'Startup time (this session)', ctx.getBootInfo().startupMs != null ? ctx.getBootInfo().startupMs + ' ms' : '—');
    addKv(kv, 'Service worker', ctx.getBootInfo().sw || '—');
    box.append(warn, kv); return box;
  }
  function renderSystem() {
    systemInfo.replaceChildren();
    if (!status) { systemInfo.appendChild(browserInfo()); return; }
    const sys = status.system || {};
    const kv = document.createElement('div'); kv.className = 'kv';
    addKv(kv, 'Runtime', (status.runtime && status.runtime.name ? status.runtime.name : 'HZ OS native companion') + ' ' + (status.runtime && status.runtime.version ? status.runtime.version : ''));
    addKv(kv, 'OS', (sys.osName || sys.os || 'Linux') + (sys.distro ? ' (' + sys.distro + ')' : ''));
    addKv(kv, 'Kernel', sys.kernel || 'unknown');
    addKv(kv, 'Environment', sys.environment || 'linux');
    addKv(kv, 'Architecture', sys.arch || 'unknown');
    addKv(kv, 'CPU', [sys.cpuModel || 'unknown', sys.cpuCores ? sys.cpuCores + ' logical cores' : ''].filter(Boolean).join(' · '));
    addKv(kv, 'Memory', sys.memoryTotalBytes ? formatBytes(sys.memoryAvailableBytes || 0) + ' available of ' + formatBytes(sys.memoryTotalBytes) : 'unavailable');
    if (Array.isArray(sys.storage) && sys.storage.length) {
      sys.storage.forEach((disk) => addKv(kv, 'Storage ' + (disk.mount || ''), formatBytes(disk.availableBytes || 0) + ' free of ' + formatBytes(disk.totalBytes || 0) + (disk.filesystem ? ' (' + disk.filesystem + ')' : '')));
    } else addKv(kv, 'Storage', 'unavailable');
    if (sys.graphics) addKv(kv, 'Graphics', [sys.graphics.renderer || 'unknown renderer', sys.graphics.driver || ''].filter(Boolean).join(' · '));
    addKv(kv, 'Loopback endpoint', (status.loopback && status.loopback.address) || native.getState().baseUrl);
    addKv(kv, 'Approved app allowlist', status.capabilities && status.capabilities.approvedApps != null ? status.capabilities.approvedApps + ' entries' : 'enforced by runtime');
    const note = document.createElement('p'); note.className = 'note'; note.style.margin = '8px 0 0';
    note.textContent = 'Reported by the native runtime from the host OS. Browser-only mode never fabricates these values.';
    systemInfo.append(kv, note);
  }
  function renderApps() {
    appsList.replaceChildren();
    if (!native.isConnected()) { const d = document.createElement('div'); d.className = 'note'; d.textContent = 'Not connected. Pair the native runtime to list approved applications.'; appsList.appendChild(d); return; }
    if (!apps.length) { const d = document.createElement('div'); d.className = 'empty'; d.textContent = 'No approved applications detected on this host.'; appsList.appendChild(d); return; }
    apps.forEach((app) => {
      const row = document.createElement('div'); row.className = 'list-item static';
      row.innerHTML = '<span class="icon-tile">' + getIcon(app.category === 'Games' ? 'games' : 'store', '', 16) + '</span><span class="grow"><span class="li-title"></span><span class="li-sub"></span></span>';
      row.querySelector('.li-title').textContent = app.name || app.id;
      row.querySelector('.li-sub').textContent = (app.description || '') + ' · ' + (app.category || 'Application') + ' · ' + (app.installed === false ? 'not installed' : 'installed');
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn small primary'; btn.textContent = 'Launch…';
      btn.dataset.launchNativeApp = app.id;
      btn.disabled = app.installed === false;
      btn.addEventListener('click', async () => {
        const ok = await ctx.confirmDialog('Launch ' + (app.name || app.id) + ' natively?', 'The native runtime will launch approved executable “' + app.id + '” with fixed safe arguments. It does not accept shell commands from HZ OS. Only approved applications can be launched.', { confirmLabel: 'Approve launch', confirmId: 'nativeLaunchConfirm' });
        if (!ok) return;
        try {
          const res = await nativeApi.launchApp(app.id, true);
          ctx.toast((res && res.message) ? res.message : ('Launched ' + (app.name || app.id)), 'ok');
          await refreshRuntimeData(false);
        } catch (e) { ctx.toast('Launch failed: ' + (e && e.message ? e.message : String(e)), 'err'); }
      });
      row.appendChild(btn); appsList.appendChild(row);
    });
  }
  function renderRoots() {
    rootsList.replaceChildren();
    if (!native.isConnected()) { const d = document.createElement('div'); d.className = 'note'; d.textContent = 'Not connected. Pair the native runtime to list approved directories (Desktop, Documents, Downloads, Pictures).'; rootsList.appendChild(d); return; }
    if (!roots.length) { const d = document.createElement('div'); d.className = 'empty'; d.textContent = 'No approved directories exist in the host home folder.'; rootsList.appendChild(d); return; }
    roots.forEach((root) => {
      const row = document.createElement('div'); row.className = 'list-item static';
      row.innerHTML = '<span class="icon-tile">' + getIcon('folder', '', 16) + '</span><span class="grow"><span class="li-title"></span><span class="li-sub"></span></span>';
      row.querySelector('.li-title').textContent = root.label || root.id;
      row.querySelector('.li-sub').textContent = root.path || '';
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn small'; btn.textContent = 'Open in Files';
      btn.addEventListener('click', () => ctx.openApp('files', { mode: 'native', rootId: root.id }));
      row.appendChild(btn); rootsList.appendChild(row);
    });
  }
  function renderProcesses() {
    procsList.replaceChildren();
    if (!native.isConnected()) { const d = document.createElement('div'); d.className = 'note'; d.textContent = 'No native runtime paired.'; procsList.appendChild(d); return; }
    if (!processes.length) { const d = document.createElement('div'); d.className = 'empty'; d.textContent = 'No processes started through HZ OS in this runtime session.'; procsList.appendChild(d); return; }
    processes.forEach((proc) => {
      const row = document.createElement('div'); row.className = 'list-item static process-row'; row.dataset.processId = proc.id;
      row.innerHTML = '<span class="icon-tile">' + getIcon('chip', '', 16) + '</span><span class="grow"><span class="li-title"></span><span class="li-sub"></span></span>';
      row.querySelector('.li-title').textContent = (proc.name || proc.appId || proc.id) + (proc.pid ? ' (pid ' + proc.pid + ')' : '');
      row.querySelector('.li-sub').textContent = 'Status: ' + (proc.running ? 'running' : 'exited') + (proc.exitCode != null ? ', exit code ' + proc.exitCode : '') + ' · started ' + (proc.startedAt || '—');
      const logsBtn = document.createElement('button'); logsBtn.type = 'button'; logsBtn.className = 'btn small'; logsBtn.textContent = 'Logs';
      logsBtn.addEventListener('click', () => showLogs(proc));
      const termBtn = document.createElement('button'); termBtn.type = 'button'; termBtn.className = 'btn small danger'; termBtn.textContent = 'Terminate'; termBtn.disabled = !proc.running;
      termBtn.addEventListener('click', async () => {
        const ok = await ctx.confirmDialog('Terminate ' + (proc.name || proc.id) + '?', 'The native runtime will send a terminate signal to the process it started (pid ' + (proc.pid || 'unknown') + '). Arbitrary system processes cannot be terminated from HZ OS.', { danger: true, confirmLabel: 'Terminate', confirmId: 'nativeTerminateConfirm' });
        if (!ok) return;
        try { const res = await nativeApi.terminateProcess(proc.id); ctx.toast((res && res.message) ? res.message : 'Terminate requested', 'ok'); await refreshRuntimeData(false); }
        catch (e) { ctx.toast('Terminate failed: ' + (e && e.message ? e.message : String(e)), 'err'); }
      });
      row.append(logsBtn, termBtn); procsList.appendChild(row);
    });
  }
  async function showLogs(proc) {
    try {
      const res = await nativeApi.processLogs(proc.id);
      logs = { proc, res };
      logBox.classList.remove('hidden');
      logBox.innerHTML =
        '<div class="section-head"><h3 style="margin:0">Logs: ' + escapeHtml(proc.name || proc.id) + '</h3><span class="pill">' + (res.running ? 'running' : 'exited' + (res.exitCode != null ? ', exit ' + res.exitCode : '')) + '</span></div>' +
        '<div class="two-col" style="margin-top:8px">' +
          '<div><div class="note">stdout' + (res.truncated ? ' (truncated)' : '') + '</div><pre class="log-pre" id="nativeStdout">' + escapeHtml(res.stdout || '(empty)') + '</pre></div>' +
          '<div><div class="note">stderr' + (res.truncated ? ' (truncated)' : '') + '</div><pre class="log-pre" id="nativeStderr">' + escapeHtml(res.stderr || '(empty)') + '</pre></div>' +
        '</div>';
      logBox.scrollIntoView({ block: 'nearest' });
    } catch (e) { ctx.toast('Logs failed: ' + (e && e.message ? e.message : String(e)), 'err'); }
  }
  function resetDataUi() {
    status = null; apps = []; processes = []; roots = []; logs = null;
    logBox.classList.add('hidden'); logBox.replaceChildren();
    renderSystem(); renderApps(); renderRoots(); renderProcesses();
  }
  async function refreshRuntimeData(showToast = true) {
    if (!native.isConnected()) { resetDataUi(); return; }
    setError('');
    try {
      const [st, ap, pr, rt] = await Promise.all([
        nativeApi.status(), nativeApi.apps(), nativeApi.processes(), nativeApi.fsRoots()
      ]);
      status = st; apps = Array.isArray(ap.apps) ? ap.apps : []; processes = Array.isArray(pr.processes) ? pr.processes : []; roots = Array.isArray(rt.roots) ? rt.roots : [];
      renderSystem(); renderApps(); renderRoots(); renderProcesses();
      if (showToast) ctx.toast('Refreshed native runtime data', 'ok');
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      setError(msg); ctx.toast('Native refresh failed: ' + msg, 'err');
      renderApps(); renderRoots(); renderProcesses();
    }
  }
  async function pairAction() {
    const base = baseInput.value.trim();
    const code = codeInput.value;
    if (!code || code.trim().length < 8) { setError('Enter the pairing code printed by the native companion (at least 8 characters).'); ctx.toast('Pairing code must be at least 8 characters', 'warn'); return; }
    busy = true; setError(''); renderStatus();
    try {
      await native.pair(base, code);
      codeInput.value = '';
      native.notify();
      renderStatus();
      await refreshRuntimeData(false);
      ctx.toast('Paired with native runtime on ' + native.getState().baseUrl, 'ok');
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      setError('Pairing failed: ' + msg); ctx.toast('Pairing failed: ' + msg, 'err');
      native.notify();
    } finally { busy = false; renderStatus(); }
  }
  async function unpairAction() {
    busy = true; renderStatus();
    try { await native.unpair(); ctx.toast('Unpaired from native runtime', 'ok'); }
    catch (e) { ctx.toast('Unpair error: ' + (e && e.message ? e.message : String(e)), 'warn'); }
    finally { busy = false; codeInput.value = ''; native.notify(); renderStatus(); resetDataUi(); }
  }
  container.querySelector('#nativePairBtn').addEventListener('click', pairAction);
  container.querySelector('#nativeUnpairBtn').addEventListener('click', unpairAction);
  container.querySelector('#nativeRefreshBtn').addEventListener('click', async () => {
    if (!native.isConnected()) { ctx.toast('Native runtime is not paired. Browser-only mode is active.', 'warn'); native.notify(); renderStatus(); resetDataUi(); return; }
    try { await native.refresh(); native.notify(); } catch (e) { setError(e && e.message ? e.message : String(e)); native.notify(); }
    renderStatus(); await refreshRuntimeData(true);
  });
  container.querySelector('#nativeOpenFilesBtn').addEventListener('click', () => ctx.openApp('files', native.isConnected() ? { mode: 'native' } : { mode: 'browser' }));
  container.querySelector('#nativeRefreshProcsBtn').addEventListener('click', async () => {
    if (!native.isConnected()) { ctx.toast('Native runtime is not paired', 'warn'); renderProcesses(); return; }
    try { const pr = await nativeApi.processes(); processes = Array.isArray(pr.processes) ? pr.processes : []; renderProcesses(); ctx.toast('Processes refreshed', 'ok'); }
    catch (e) { ctx.toast('Process refresh failed: ' + (e && e.message ? e.message : String(e)), 'err'); }
  });
  const onNative = () => { renderStatus(); if (native.isConnected()) refreshRuntimeData(false).catch(() => {}); else resetDataUi(); };
  window.addEventListener('hz-native-change', onNative);

  renderStatus();
  if (native.isConnected()) await refreshRuntimeData(false).catch(() => {}); else resetDataUi();
  return () => { window.removeEventListener('hz-native-change', onNative); };
}
