/* HZ OS 0.1 Minecraft & Java: genuine Java/launcher/instance detection through the optional
 * native runtime. Microsoft authentication happens only inside the user's own launcher; HZ OS
 * never asks for passwords, never reads tokens/account files and never bypasses ownership. */
import { nativeApi } from '../native.js';
import { formatBytes } from '../fs.js';

function archLabel(arch) {
  const a = String(arch || '').toLowerCase();
  if (a === 'x86_64' || a === 'amd64') return '64-bit x86 (x86_64)';
  if (a === 'aarch64' || a === 'arm64') return '64-bit ARM (aarch64)';
  if (a === 'x86' || a === 'i686') return '32-bit x86';
  return arch || 'unknown';
}

export async function render(container, ctx) {
  const { escapeHtml, getIcon, native } = ctx;
  let data = null, processes = [], selectedId = null, error = '', loading = false;

  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<span class="pill" id="mcModePill">Browser-only mode</span>' +
        '<span class="grow"></span>' +
        '<button class="btn small" type="button" id="mcRefreshBtn">' + getIcon('refresh', '', 14) + ' Check Java, launchers & instances</button>' +
      '</div>' +
      '<div class="app-main mc-main">' +
        '<div id="mcErrorBanner" class="err-banner hidden"></div>' +
        '<div id="mcBody"></div>' +
      '</div>' +
    '</div>';
  const body = container.querySelector('#mcBody');
  const errorBanner = container.querySelector('#mcErrorBanner');
  const modePill = container.querySelector('#mcModePill');

  function setError(msg) { error = msg || ''; errorBanner.textContent = error; errorBanner.classList.toggle('hidden', !error); }
  function renderPill() {
    const connected = native.isConnected();
    modePill.textContent = connected ? 'Native runtime connected' : 'Browser-only mode';
    modePill.className = 'pill ' + (connected ? 'ok' : 'warn');
  }
  function kvRow(k, v) { const r = document.createElement('div'); r.className = 'kv-row'; const a = document.createElement('span'); a.className = 'kv-k'; a.textContent = k; const b = document.createElement('span'); b.className = 'kv-v'; b.textContent = String(v == null || v === '' ? '—' : v); r.append(a, b); return r; }
  function selectedInstance() {
    if (!data || !Array.isArray(data.instances)) return null;
    return data.instances.find((i) => i.id === selectedId) || data.instances[0] || null;
  }
  function runningProcessesFor(instanceId) { return processes.filter((p) => p && p.running && (p.appId === 'minecraft:' + instanceId || p.name === 'minecraft:' + instanceId)); }
  function renderBrowserOnly() {
    const wrap = document.createElement('div');
    const warn = document.createElement('div'); warn.className = 'warn-banner';
    warn.textContent = 'Native runtime not paired. Java detection, launcher discovery, Minecraft instances, native logs and launching require the optional Linux native companion. HZ OS does not fake Java or Minecraft results in browser-only mode.';
    const actions = document.createElement('div'); actions.className = 'toolbar-row'; actions.style.marginTop = '10px';
    const open = document.createElement('button'); open.type = 'button'; open.className = 'btn small primary'; open.textContent = 'Open Linux Native to pair';
    open.addEventListener('click', () => ctx.openApp('linux'));
    actions.appendChild(open);
    wrap.append(warn, actions, authNote());
    return wrap;
  }
  function authNote() {
    const box = document.createElement('div'); box.className = 'panel auth-note'; box.style.marginTop = '12px';
    const h = document.createElement('h3'); h.textContent = 'Microsoft authentication & ownership';
    const p = document.createElement('p'); p.className = 'note'; p.style.margin = '0';
    p.textContent = 'Sign in to Microsoft only inside your own Minecraft launcher (PrismLauncher, MultiMC or the official launcher). HZ OS never asks for your Microsoft password, never reads or stores launcher account tokens or accounts.json, and never bypasses Microsoft authentication or game ownership. Launching an instance delegates login and ownership checks to the launcher you already use.';
    box.append(h, p); return box;
  }
  function renderData() {
    body.replaceChildren();
    if (!data) return;
    const grid = document.createElement('div'); grid.className = 'two-col';
    // Java panel
    const java = data.java || {};
    const javaPanel = document.createElement('section'); javaPanel.className = 'panel';
    const jh = document.createElement('h3'); jh.textContent = 'Java runtime'; javaPanel.appendChild(jh);
    const jlist = Array.isArray(java.runtimes) ? java.runtimes : (Array.isArray(java.binaries) ? java.binaries : []);
    const hasJava = java.found !== undefined ? Boolean(java.found) : jlist.length > 0;
    if (!hasJava && !jlist.length) {
      const w = document.createElement('div'); w.className = 'warn-banner';
      w.textContent = 'No Java runtime was detected on PATH or in standard Java locations. Minecraft launchers usually need a compatible Java runtime. ' + (java.note || 'Install Java through your Linux distribution and refresh.');
      javaPanel.appendChild(w);
    } else {
      const top = document.createElement('div'); top.className = 'kv';
      if (java.version) top.appendChild(kvRow('Default Java version', java.version));
      if (java.vendor) top.appendChild(kvRow('Vendor', java.vendor));
      if (java.arch) top.appendChild(kvRow('Architecture', archLabel(java.arch) + ' (' + java.arch + ')'));
      if (java.path) top.appendChild(kvRow('Binary', java.path));
      if (java.javaHome) top.appendChild(kvRow('JAVA_HOME', java.javaHome));
      if (top.childNodes.length) javaPanel.appendChild(top);
      if (jlist.length) {
        const sub = document.createElement('div'); sub.className = 'list'; sub.style.marginTop = '8px';
        jlist.forEach((j) => {
          const item = document.createElement('div'); item.className = 'list-item static';
          item.innerHTML = '<span class="icon-tile">' + getIcon('chip', '', 15) + '</span><span class="grow"><span class="li-title"></span><span class="li-sub"></span></span>';
          item.querySelector('.li-title').textContent = 'Java ' + (j.version || 'unknown version') + (j.vendor ? ' · ' + j.vendor : '');
          item.querySelector('.li-sub').textContent = archLabel(j.arch) + (j.path ? ' · ' + j.path : '') + (j.javaHome ? ' · ' + j.javaHome : '');
          sub.appendChild(item);
        });
        javaPanel.appendChild(sub);
      }
    }
    // Graphics panel
    const graphics = data.graphics || {};
    const gPanel = document.createElement('section'); gPanel.className = 'panel';
    const gh = document.createElement('h3'); gh.textContent = 'Graphics for Minecraft'; gPanel.appendChild(gh);
    const gkv = document.createElement('div'); gkv.className = 'kv';
    gkv.appendChild(kvRow('Renderer', graphics.renderer || 'not detected'));
    if (graphics.driver) gkv.appendChild(kvRow('Driver', graphics.driver));
    if (graphics.acceleration) gkv.appendChild(kvRow('Acceleration hint', graphics.acceleration));
    if (Array.isArray(graphics.drmCards) && graphics.drmCards.length) gkv.appendChild(kvRow('DRM devices', graphics.drmCards.join(', ')));
    if (Array.isArray(graphics.notes) && graphics.notes.length) gkv.appendChild(kvRow('Notes', graphics.notes.join(' ')));
    gPanel.appendChild(gkv);
    const gp = document.createElement('p'); gp.className = 'note'; gp.style.margin = '8px 0 0';
    gp.textContent = 'Detected from the Linux host where possible. Software rendering (llvmpipe/SwiftShader) may run Minecraft slowly; HZ OS does not change graphics drivers or spoof GPU information.';
    gPanel.appendChild(gp);
    grid.append(javaPanel, gPanel);
    body.appendChild(grid);

    // Launchers
    const launchers = Array.isArray(data.launchers) ? data.launchers : [];
    const lPanel = document.createElement('section'); lPanel.className = 'panel';
    const lh = document.createElement('h3'); lh.textContent = 'Installed Minecraft launchers'; lPanel.appendChild(lh);
    if (!launchers.length) { const e = document.createElement('div'); e.className = 'empty'; e.textContent = 'No supported Minecraft launchers were detected (PrismLauncher, MultiMC and common launcher locations are checked).'; lPanel.appendChild(e); }
    else {
      const list = document.createElement('div'); list.className = 'list';
      launchers.forEach((l) => {
        const row = document.createElement('div'); row.className = 'list-item static';
        row.innerHTML = '<span class="icon-tile">' + getIcon('minecraft', '', 15) + '</span><span class="grow"><span class="li-title"></span><span class="li-sub"></span></span>';
        row.querySelector('.li-title').textContent = l.name || l.id || 'Launcher';
        row.querySelector('.li-sub').textContent = (l.path || '') + (l.exists === false ? ' · not found' : '');
        list.appendChild(row);
      });
      lPanel.appendChild(list);
    }
    body.appendChild(lPanel);

    // Instances
    const instances = Array.isArray(data.instances) ? data.instances : [];
    const iPanel = document.createElement('section'); iPanel.className = 'panel';
    const ih = document.createElement('h3'); ih.textContent = 'Minecraft instances (select an instance)'; iPanel.appendChild(ih);
    if (!instances.length) {
      const e = document.createElement('div'); e.className = 'empty'; e.textContent = 'No Minecraft instances were found. HZ OS checks supported launcher instance directories; create or import an instance in your launcher first.';
      iPanel.appendChild(e);
    } else {
      if (!selectedId || !instances.some((i) => i.id === selectedId)) selectedId = instances[0].id;
      const split = document.createElement('div'); split.className = 'two-col mc-split';
      const list = document.createElement('div'); list.className = 'list'; list.id = 'mcInstanceList';
      instances.forEach((inst) => {
        const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'list-item' + (inst.id === selectedId ? ' active' : ''); btn.dataset.mcInstance = inst.id;
        btn.innerHTML = '<span class="icon-tile">' + getIcon('minecraft', '', 15) + '</span><span class="grow"><span class="li-title"></span><span class="li-sub"></span></span>';
        btn.querySelector('.li-title').textContent = inst.name || inst.id;
        btn.querySelector('.li-sub').textContent = [inst.launcher || inst.launcherId || '', inst.mcVersion || '', inst.loader || '', inst.javaVersion ? 'Java ' + inst.javaVersion : ''].filter(Boolean).join(' · ') || 'Minecraft instance';
        btn.addEventListener('click', () => { selectedId = inst.id; renderData(); });
        list.appendChild(btn);
      });
      const detail = document.createElement('div'); detail.className = 'mc-detail'; detail.id = 'mcInstanceDetail';
      const inst = selectedInstance();
      if (inst) {
        const dkv = document.createElement('div'); dkv.className = 'kv';
        dkv.appendChild(kvRow('Instance', inst.name || inst.id));
        dkv.appendChild(kvRow('Launcher', inst.launcher || inst.launcherId || 'unknown'));
        dkv.appendChild(kvRow('Directory', inst.path || 'unknown'));
        dkv.appendChild(kvRow('Settings file', inst.settingsPath || (inst.path ? inst.path + '/instance.cfg' : 'not found')));
        dkv.appendChild(kvRow('Logs directory', inst.logsPath || (inst.path ? inst.path + '/minecraft/logs' : 'not found')));
        if (inst.mcVersion) dkv.appendChild(kvRow('Minecraft version', inst.mcVersion));
        if (inst.loader) dkv.appendChild(kvRow('Loader', inst.loader));
        if (inst.javaVersion) dkv.appendChild(kvRow('Java setting', inst.javaVersion));
        if (inst.memoryMb) dkv.appendChild(kvRow('Memory setting', inst.memoryMb + ' MB'));
        if (inst.settings && typeof inst.settings === 'object') {
          Object.entries(inst.settings).slice(0, 12).forEach(([k, v]) => { if (v != null && v !== '') dkv.appendChild(kvRow('Setting: ' + k, String(v))); });
        }
        detail.appendChild(dkv);
        const missing = Array.isArray(inst.missingDependencies) ? inst.missingDependencies : [];
        if (missing.length) {
          const warn = document.createElement('div'); warn.className = 'warn-banner'; warn.style.marginTop = '8px';
          warn.textContent = 'Missing dependencies: ' + missing.join('; ') + '. Install or repair them in your launcher before launching.';
          detail.appendChild(warn);
        }
        const running = runningProcessesFor(inst.id);
        if (running.length) {
          const okRow = document.createElement('div'); okRow.className = 'ok-banner'; okRow.style.marginTop = '8px';
          okRow.textContent = 'Tracked process running: ' + running.map((p) => (p.pid || p.id)).join(', ');
          detail.appendChild(okRow);
        }
        const actions = document.createElement('div'); actions.className = 'toolbar-row'; actions.style.marginTop = '10px';
        const launch = document.createElement('button'); launch.type = 'button'; launch.className = 'btn small primary'; launch.id = 'mcLaunchBtn'; launch.innerHTML = getIcon('play', '', 13) + ' Launch via launcher…';
        launch.addEventListener('click', () => launchInstance(inst));
        const logsBtn = document.createElement('button'); logsBtn.type = 'button'; logsBtn.className = 'btn small'; logsBtn.id = 'mcLogsBtn'; logsBtn.textContent = 'View logs';
        logsBtn.addEventListener('click', () => viewLogs(inst));
        const stop = document.createElement('button'); stop.type = 'button'; stop.className = 'btn small danger'; stop.id = 'mcStopBtn'; stop.textContent = 'Stop Minecraft'; stop.disabled = !running.length;
        stop.addEventListener('click', () => stopInstance(inst, running));
        actions.append(launch, logsBtn, stop);
        detail.appendChild(actions);
        const auth = document.createElement('p'); auth.className = 'note'; auth.style.margin = '8px 0 0';
        auth.textContent = 'Sign in to Microsoft only inside your launcher. HZ OS does not request passwords, does not read token files and does not bypass authentication or ownership.';
        detail.appendChild(auth);
      }
      split.append(list, detail); iPanel.appendChild(split);
    }
    body.appendChild(iPanel);
    if (Array.isArray(data.notes) && data.notes.length) {
      const notes = document.createElement('p'); notes.className = 'note'; notes.textContent = data.notes.join(' '); body.appendChild(notes);
    }
    body.appendChild(authNote());
  }
  async function refresh(showToast = true) {
    renderPill();
    if (!native.isConnected()) { data = null; processes = []; body.replaceChildren(renderBrowserOnly()); if (showToast) ctx.toast('Native runtime not paired; browser-only mode', 'warn'); return; }
    loading = true; setError('');
    try {
      const [st, pr] = await Promise.all([nativeApi.minecraftStatus(), nativeApi.processes().catch(() => ({ processes: [] }))]);
      data = st || {}; processes = Array.isArray(pr.processes) ? pr.processes : [];
      renderData();
      if (showToast) ctx.toast('Checked Java, launchers and Minecraft instances', 'ok');
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      setError('Minecraft/Java detection failed: ' + msg);
      // fall back to browser-only UI with error
      if (!data) body.replaceChildren(renderBrowserOnly());
    } finally { loading = false; }
  }
  async function launchInstance(inst) {
    const missing = Array.isArray(inst.missingDependencies) ? inst.missingDependencies : [];
    const msg = 'The native runtime will ask your launcher to start instance “' + (inst.name || inst.id) + '”.' +
      (missing.length ? '\n\nWarning — missing dependencies reported: ' + missing.join('; ') + '. The launcher may fail or ask you to repair the instance.' : '') +
      '\n\nMicrosoft sign-in is handled only by your launcher. HZ OS never receives your Microsoft password, tokens or account files.';
    const ok = await ctx.confirmDialog('Launch ' + (inst.name || inst.id) + '?', msg, { confirmLabel: 'Approve launch', confirmId: 'mcLaunchConfirm' });
    if (!ok) return;
    try {
      const res = await nativeApi.minecraftLaunch(inst.id, true);
      ctx.toast((res && res.message) ? res.message : ('Launch requested for ' + (inst.name || inst.id)), 'ok');
      await refresh(false);
    } catch (e) { ctx.toast('Minecraft launch failed: ' + (e && e.message ? e.message : String(e)), 'err'); }
  }
  async function stopInstance(inst, running) {
    if (!running.length) return;
    const ok = await ctx.confirmDialog('Stop ' + (inst.name || inst.id) + '?', 'The native runtime will terminate the launcher/process it started for this instance (pid ' + running.map((p) => p.pid || '?').join(', ') + '). Save your world if Minecraft is running.', { danger: true, confirmLabel: 'Stop process', confirmId: 'mcStopConfirm' });
    if (!ok) return;
    try {
      for (const proc of running) await nativeApi.terminateProcess(proc.id);
      ctx.toast('Stop requested for ' + running.length + ' process' + (running.length === 1 ? '' : 'es'), 'ok');
      await refresh(false);
    } catch (e) { ctx.toast('Stop failed: ' + (e && e.message ? e.message : String(e)), 'err'); }
  }
  async function viewLogs(inst) {
    try {
      const res = await nativeApi.minecraftLogs(inst.id);
      const files = Array.isArray(res.logs) ? res.logs : [];
      const box = document.createElement('div'); box.className = 'stack';
      const meta = document.createElement('div'); meta.className = 'note';
      meta.textContent = 'Instance logs directory: ' + (res.logsPath || inst.logsPath || 'unknown') + (res.logsPath ? '' : '') + '. Logs are read-only.';
      box.appendChild(meta);
      if (!files.length) {
        const e = document.createElement('div'); e.className = 'empty'; e.textContent = 'No log files found yet for this instance.';
        box.appendChild(e);
      } else {
        files.forEach((file) => {
          const title = document.createElement('div'); title.className = 'section-head'; title.style.marginTop = '6px';
          const h = document.createElement('strong'); h.textContent = file.name || file.path || 'log';
          const p = document.createElement('span'); p.className = 'pill'; p.textContent = (file.size != null ? formatBytes(file.size) : '') + (file.truncated ? ' · tail only' : '');
          title.append(h, p);
          const pre = document.createElement('pre'); pre.className = 'log-pre'; pre.textContent = file.content || file.tail || '(empty log)';
          box.append(title, pre);
        });
      }
      ctx.showDialog({ title: 'Logs — ' + (inst.name || inst.id), wide: true, body: box, actions: [{ label: 'Close', className: 'primary' }] });
    } catch (e) { ctx.toast('Could not read Minecraft logs: ' + (e && e.message ? e.message : String(e)), 'err'); }
  }

  container.querySelector('#mcRefreshBtn').addEventListener('click', () => refresh(true));
  const onNative = () => { renderPill(); refresh(false).catch(() => {}); };
  window.addEventListener('hz-native-change', onNative);
  renderPill();
  if (native.isConnected()) await refresh(false).catch(() => {}); else { body.replaceChildren(renderBrowserOnly()); }
  return () => { window.removeEventListener('hz-native-change', onNative); };
}
