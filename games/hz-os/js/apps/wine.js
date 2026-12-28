/* HZ OS 0.1 Wine & BAT: genuine Wine detection/prefixes and reviewed .exe/.bat execution
 * through the optional native runtime. BAT source must be displayed and explicitly approved;
 * downloaded BAT files are never auto-run; Linux shell scripts are distinguished and refused;
 * Wine runs as the current user with no silent administrator rights. */
import { nativeApi } from '../native.js';
import { formatBytes } from '../fs.js';

export async function render(container, ctx) {
  const { escapeHtml, getIcon, native } = ctx;
  let wine = null, roots = [], inspected = null, lastRun = null, error = '';

  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<span class="pill" id="wineModePill">Browser-only mode</span>' +
        '<label class="note" for="winePrefix" style="margin:0 0 0 8px">Wine prefix for runs:</label>' +
        '<select class="field" id="winePrefix" aria-label="Selected Wine prefix"><option value="">No prefix</option></select>' +
        '<label class="note" for="wineWorkDir" style="margin:0 0 0 8px">Working directory:</label>' +
        '<select class="field" id="wineWorkDir" aria-label="Restricted working directory"><option value="">File folder (validated approved dir)</option></select>' +
        '<span class="grow"></span>' +
        '<button class="btn small" type="button" id="wineRefreshBtn">' + getIcon('refresh', '', 14) + ' Check Wine & prefixes</button>' +
      '</div>' +
      '<div class="app-main wine-main">' +
        '<div id="wineErrorBanner" class="err-banner hidden"></div>' +
        '<div id="wineBody"></div>' +
      '</div>' +
    '</div>';
  const body = container.querySelector('#wineBody');
  const errorBanner = container.querySelector('#wineErrorBanner');
  const modePill = container.querySelector('#wineModePill');
  const prefixSelect = container.querySelector('#winePrefix');
  const workSelect = container.querySelector('#wineWorkDir');

  function setError(msg) { error = msg || ''; errorBanner.textContent = error; errorBanner.classList.toggle('hidden', !error); }
  function renderPill() { const c = native.isConnected(); modePill.textContent = c ? 'Native runtime connected' : 'Browser-only mode'; modePill.className = 'pill ' + (c ? 'ok' : 'warn'); }
  function kvRow(k, v) { const r = document.createElement('div'); r.className = 'kv-row'; const a = document.createElement('span'); a.className = 'kv-k'; a.textContent = k; const b = document.createElement('span'); b.className = 'kv-v'; b.textContent = String(v == null || v === '' ? '—' : v); r.append(a, b); return r; }
  function selectedPrefix() {
    if (!wine || !Array.isArray(wine.prefixes)) return null;
    return wine.prefixes.find((p) => p.id === prefixSelect.value) || null;
  }
  function canRun() { return native.isConnected() && wine && wine.found && Boolean(selectedPrefix()); }
  function fillSelects() {
    const prevPrefix = prefixSelect.value;
    prefixSelect.innerHTML = '';
    const prefixes = wine && Array.isArray(wine.prefixes) ? wine.prefixes : [];
    if (!prefixes.length) { const o = document.createElement('option'); o.value = ''; o.textContent = 'No Wine prefixes detected'; prefixSelect.appendChild(o); }
    else {
      prefixes.forEach((p) => {
        const o = document.createElement('option'); o.value = p.id;
        o.textContent = (p.label || p.id) + ' — ' + (p.path || '') + (p.arch ? ' (' + p.arch + ')' : '');
        prefixSelect.appendChild(o);
      });
      if (prevPrefix && prefixes.some((p) => p.id === prevPrefix)) prefixSelect.value = prevPrefix;
    }
    const prevWork = workSelect.value;
    workSelect.innerHTML = '';
    const def = document.createElement('option'); def.value = ''; def.textContent = 'File folder (validated approved dir)'; workSelect.appendChild(def);
    roots.forEach((r) => { const o = document.createElement('option'); o.value = r.path || ''; o.textContent = (r.label || r.id) + ' — ' + (r.path || ''); workSelect.appendChild(o); });
    if (prevWork && (prevWork === '' || roots.some((r) => r.path === prevWork))) workSelect.value = prevWork;
  }
  function renderBrowserOnly() {
    const wrap = document.createElement('div');
    const warn = document.createElement('div'); warn.className = 'warn-banner';
    warn.textContent = 'Native runtime not paired. Genuine Wine detection, prefixes and .exe/.bat execution require the optional Linux native companion. HZ OS does not fake Wine results and cannot run Windows programs in browser-only mode.';
    const actions = document.createElement('div'); actions.className = 'toolbar-row'; actions.style.marginTop = '10px';
    const open = document.createElement('button'); open.type = 'button'; open.className = 'btn small primary'; open.textContent = 'Open Linux Native to pair';
    open.addEventListener('click', () => ctx.openApp('linux'));
    actions.appendChild(open);
    wrap.append(warn, actions, safetyPanel());
    return wrap;
  }
  function safetyPanel() {
    const p = document.createElement('div'); p.className = 'panel safety-note'; p.style.marginTop = '12px';
    const h = document.createElement('h3'); h.textContent = 'BAT and Wine safety rules';
    const ul = document.createElement('ul'); ul.className = 'note'; ul.style.margin = '0'; ul.style.paddingLeft = '18px';
    [
      'HZ OS never auto-runs a .bat file, including files downloaded from the internet.',
      'You must load and read the BAT source, select an approved prefix and working directory, then explicitly confirm execution.',
      'The BAT source hash is checked again by the native runtime before running; if the file changes after review, execution is refused.',
      '.bat/.cmd files are passed to Wine cmd with an argument array (no host shell, no string concatenation).',
      'Linux shell scripts (.sh) and files with shell-script content are distinguished and are never run as BAT.',
      'Wine runs as your normal user. HZ OS never attempts silent administrator rights, never runs sudo/pkexec and never collects passwords.',
      'Only files inside approved directories are accepted; working directories are restricted to approved directories.'
    ].forEach((t) => { const li = document.createElement('li'); li.textContent = t; ul.appendChild(li); });
    p.append(h, ul); return p;
  }
  function invalidateInspection() { inspected = null; const el = body.querySelector('#wineBatResult'); if (el) el.innerHTML = '<span class="note">Source not loaded yet. Enter the absolute .bat path in an approved directory and press Inspect BAT source.</span>'; updateRunButtons(); }
  function updateRunButtons() {
    const batBtn = body.querySelector('#wineRunBatBtn'); const exeBtn = body.querySelector('#wineRunExeBtn');
    const exePath = body.querySelector('#wineExePath');
    const batOk = Boolean(canRun() && inspected && inspected.isBat && inspected.classification === 'windows-batch');
    if (batBtn) {
      batBtn.disabled = !batOk;
      batBtn.title = !canRun() ? 'Wine must be detected, native runtime paired and a prefix selected' : !inspected ? 'Inspect the BAT source first' : !inspected.isBat ? 'The inspected file is not a Windows batch file' : 'Run the reviewed BAT with Wine cmd';
    }
    if (exeBtn) {
      const pathOk = exePath && /\.exe$/i.test(exePath.value.trim());
      exeBtn.disabled = !(canRun() && pathOk);
      exeBtn.title = !canRun() ? 'Wine must be detected, native runtime paired and a prefix selected' : !pathOk ? 'Enter an absolute .exe path in an approved directory' : 'Run the .exe with Wine';
    }
  }
  function renderRunResult() {
    const box = body.querySelector('#wineRunResult'); if (!box) return;
    if (!lastRun) { box.innerHTML = '<span class="note">No Wine process started in this window yet.</span>'; return; }
    box.innerHTML = '';
    const kv = document.createElement('div'); kv.className = 'kv';
    kv.appendChild(kvRow('Process id', lastRun.processId || lastRun.id || '—'));
    kv.appendChild(kvRow('PID', lastRun.pid || '—'));
    kv.appendChild(kvRow('Message', lastRun.message || 'started'));
    const actions = document.createElement('div'); actions.className = 'toolbar-row'; actions.style.marginTop = '8px';
    const out = document.createElement('button'); out.type = 'button'; out.className = 'btn small'; out.id = 'wineShowOutputBtn'; out.textContent = 'Show output (stdout/stderr)';
    out.addEventListener('click', async () => {
      const id = lastRun.processId || lastRun.id; if (!id) { ctx.toast('No process id returned', 'warn'); return; }
      try {
        const res = await nativeApi.processLogs(id);
        const logBox = body.querySelector('#wineOutputBox'); logBox.classList.remove('hidden');
        logBox.innerHTML = '<div class="two-col" style="margin-top:8px"><div><div class="note">stdout' + (res.truncated ? ' (truncated)' : '') + '</div><pre class="log-pre" id="wineStdout">' + escapeHtml(res.stdout || '(empty)') + '</pre></div><div><div class="note">stderr' + (res.truncated ? ' (truncated)' : '') + '</div><pre class="log-pre" id="wineStderr">' + escapeHtml(res.stderr || '(empty)') + '</pre></div></div>';
      } catch (e) { ctx.toast('Could not read process output: ' + (e && e.message ? e.message : String(e)), 'err'); }
    });
    const term = document.createElement('button'); term.type = 'button'; term.className = 'btn small danger'; term.textContent = 'Terminate process';
    term.addEventListener('click', async () => {
      const id = lastRun.processId || lastRun.id; if (!id) return;
      const ok = await ctx.confirmDialog('Terminate Wine process?', 'The native runtime will terminate process ' + id + ' that it started. Save any work in the Windows program first.', { danger: true, confirmLabel: 'Terminate', confirmId: 'wineTerminateConfirm' });
      if (!ok) return;
      try { const res = await nativeApi.terminateProcess(id); ctx.toast((res && res.message) || 'Terminate requested', 'ok'); }
      catch (e) { ctx.toast('Terminate failed: ' + (e && e.message ? e.message : String(e)), 'err'); }
    });
    actions.append(out, term); box.append(kv, actions);
    const outBox = document.createElement('div'); outBox.id = 'wineOutputBox'; outBox.className = 'hidden'; box.appendChild(outBox);
  }
  function renderData() {
    body.replaceChildren();
    if (!wine) { body.appendChild(renderBrowserOnly()); return; }
    // Wine status
    const statusPanel = document.createElement('section'); statusPanel.className = 'panel';
    const sh = document.createElement('h3'); sh.textContent = 'Wine status'; statusPanel.appendChild(sh);
    if (!wine.found) {
      const w = document.createElement('div'); w.className = 'warn-banner';
      w.textContent = 'Wine was not detected on this host. Install Wine through your Linux distribution to run Windows .exe and .bat files. HZ OS does not bundle Wine or Windows software.' + (wine.note ? ' ' + wine.note : '');
      statusPanel.appendChild(w);
    } else {
      const kv = document.createElement('div'); kv.className = 'kv';
      kv.appendChild(kvRow('Wine version', wine.version || 'detected (version output unavailable)'));
      kv.appendChild(kvRow('Architecture support', wine.arch || 'unknown'));
      kv.appendChild(kvRow('Wine binary', wine.path || 'wine'));
      const prefixes = Array.isArray(wine.prefixes) ? wine.prefixes : [];
      kv.appendChild(kvRow('Detected prefixes', prefixes.length ? prefixes.map((p) => (p.path || p.id) + (p.arch ? ' (' + p.arch + ')' : '')).join(', ') : 'none detected — create one with wineboot/winecfg first'));
      if (wine.wine64) kv.appendChild(kvRow('wine64 binary', wine.wine64));
      statusPanel.appendChild(kv);
      if (!prefixes.length) { const w = document.createElement('div'); w.className = 'warn-banner'; w.style.marginTop = '8px'; w.textContent = 'No Wine prefixes were detected in standard locations (~/.wine, ~/.local/share/wineprefixes, ~/Games). Create a prefix with wineboot/winecfg in your Linux terminal, then press Check Wine & prefixes. HZ OS never creates prefixes silently.'; statusPanel.appendChild(w); }
    }
    const available = Array.isArray(wine.approvedRoots) && wine.approvedRoots.length ? wine.approvedRoots : roots.map((r) => r.path);
    const note = document.createElement('p'); note.className = 'note'; note.style.margin = '8px 0 0';
    note.textContent = 'Files must be inside approved directories: ' + (available.length ? available.join(', ') : 'Desktop, Documents, Downloads, Pictures in the host home folder') + '. Wine runs as your user with your selected prefix; no silent administrator rights.';
    statusPanel.appendChild(note);
    body.appendChild(statusPanel);

    // BAT section
    const batPanel = document.createElement('section'); batPanel.className = 'panel';
    const bh = document.createElement('h3'); bh.textContent = 'Windows batch file (.bat / .cmd) — review source before running';
    batPanel.appendChild(bh);
    const batRow = document.createElement('div'); batRow.className = 'native-pair-row';
    batRow.innerHTML = '<label class="note" for="wineBatPath">Absolute path to .bat/.cmd file (or .sh/.exe to inspect and distinguish)</label>' +
      '<input class="field grow" id="wineBatPath" type="text" placeholder="/home/you/Downloads/example.bat" spellcheck="false" autocomplete="off">' +
      '<button class="btn" type="button" id="wineInspectBatBtn">' + getIcon('file', '', 14) + ' Inspect BAT source</button>' +
      '<button class="btn primary" type="button" id="wineRunBatBtn" disabled>Run BAT with Wine…</button>';
    batPanel.appendChild(batRow);
    const batResult = document.createElement('div'); batResult.id = 'wineBatResult'; batResult.className = 'result-box'; batResult.style.marginTop = '10px';
    batResult.innerHTML = '<span class="note">Source not loaded yet. Enter the absolute .bat path in an approved directory and press Inspect BAT source.</span>';
    batPanel.appendChild(batResult);
    body.appendChild(batPanel);

    // EXE section
    const exePanel = document.createElement('section'); exePanel.className = 'panel';
    const eh = document.createElement('h3'); eh.textContent = 'Windows executable (.exe) — explicit approval required'; exePanel.appendChild(eh);
    const exeRow = document.createElement('div'); exeRow.className = 'native-pair-row';
    exeRow.innerHTML = '<label class="note" for="wineExePath">Absolute path to .exe file in an approved directory</label>' +
      '<input class="field grow" id="wineExePath" type="text" placeholder="/home/you/Downloads/program.exe" spellcheck="false" autocomplete="off">' +
      '<button class="btn primary" type="button" id="wineRunExeBtn" disabled>Run .exe with Wine…</button>';
    exePanel.appendChild(exeRow);
    const exeNote = document.createElement('p'); exeNote.className = 'note'; exeNote.style.margin = '8px 0 0';
    exeNote.textContent = 'The executable is started with an argument array (no arguments from HZ OS, no host shell) using your selected prefix and restricted working directory. You will confirm the path, prefix and working directory before launch.';
    exePanel.appendChild(exeNote);
    body.appendChild(exePanel);

    // Run result
    const resPanel = document.createElement('section'); resPanel.className = 'panel';
    const rh = document.createElement('h3'); rh.textContent = 'Wine process result'; resPanel.appendChild(rh);
    const runResult = document.createElement('div'); runResult.id = 'wineRunResult'; runResult.className = 'result-box'; resPanel.appendChild(runResult);
    body.appendChild(resPanel);
    body.appendChild(safetyPanel());

    const batInput = body.querySelector('#wineBatPath'); const exeInput = body.querySelector('#wineExePath');
    batInput.addEventListener('input', invalidateInspection);
    exeInput.addEventListener('input', updateRunButtons);
    body.querySelector('#wineInspectBatBtn').addEventListener('click', () => inspectBat(batInput.value.trim()));
    body.querySelector('#wineRunBatBtn').addEventListener('click', runBat);
    body.querySelector('#wineRunExeBtn').addEventListener('click', runExe);
    renderRunResult(); updateRunButtons();
    if (inspected) renderInspection();
  }
  function renderInspection() {
    const el = body.querySelector('#wineBatResult'); if (!el) return;
    const info = inspected;
    if (!info) { el.innerHTML = '<span class="note">Source not loaded yet.</span>'; return; }
    el.innerHTML = '';
    const kv = document.createElement('div'); kv.className = 'kv';
    kv.appendChild(kvRow('Path', info.path || '(unknown)'));
    kv.appendChild(kvRow('Size', info.size != null ? formatBytes(info.size) + ' (' + info.size + ' bytes)' : '—'));
    kv.appendChild(kvRow('Classification', info.classificationLabel || info.classification || (info.isBat ? 'windows-batch' : 'unknown')));
    if (info.sourceHash) kv.appendChild(kvRow('Source review hash', info.sourceHash));
    if (info.truncated) kv.appendChild(kvRow('Note', 'Source preview truncated; full source is longer.'));
    el.appendChild(kv);
    if (!info.isBat || info.classification !== 'windows-batch') {
      const w = document.createElement('div'); w.className = 'err-banner'; w.style.marginTop = '8px';
      w.textContent = info.classification === 'linux-shell-script' ? 'This is a Linux shell script, not a Windows batch file. HZ OS will not run it as BAT and never executes Linux shell scripts here.' : 'This file is not classified as a Windows batch file, so the Run BAT button stays disabled.';
      el.appendChild(w);
    }
    if (info.source != null) {
      const lbl = document.createElement('div'); lbl.className = 'note'; lbl.style.marginTop = '8px'; lbl.textContent = 'BAT source (read-only preview — review every line before approving):';
      const pre = document.createElement('pre'); pre.className = 'log-pre bat-source'; pre.id = 'wineBatSource'; pre.textContent = info.source || '(empty file)';
      el.append(lbl, pre);
    }
    updateRunButtons();
  }
  async function inspectBat(path) {
    if (!native.isConnected()) { ctx.toast('Native runtime is not paired', 'warn'); return; }
    if (!path) { setError('Enter the absolute path of the .bat file to inspect'); ctx.toast('Enter a file path first', 'warn'); return; }
    setError('');
    const el = body.querySelector('#wineBatResult');
    if (el) el.innerHTML = '<span class="note">Reading file through the native runtime…</span>';
    try {
      const res = await nativeApi.wineBatSource(path);
      const isBat = Boolean(res.isBat);
      const classification = res.classification || (isBat ? 'windows-batch' : (res.errorKind || 'unknown'));
      inspected = {
        path: res.path || path, size: res.size, source: res.source != null ? res.source : (res.preview || ''),
        truncated: Boolean(res.truncated), isBat, classification,
        classificationLabel: classification === 'windows-batch' ? 'Windows batch file (.bat/.cmd)' : classification === 'linux-shell-script' ? 'Linux shell script — not a BAT file' : classification === 'binary' ? 'Binary file — not a BAT file' : 'Not a Windows batch file',
        sourceHash: res.sourceHash || res.hash || ''
      };
      renderInspection();
      ctx.toast(isBat && classification === 'windows-batch' ? 'BAT source loaded. Review it before running.' : 'File inspected: not a runnable Windows batch file', isBat ? 'ok' : 'warn');
    } catch (e) {
      inspected = null;
      const msg = e && e.message ? e.message : String(e);
      setError('BAT inspection failed: ' + msg);
      if (el) el.innerHTML = '<div class="err-banner">' + escapeHtml(msg) + '</div>';
      updateRunButtons();
    }
  }
  async function runBat() {
    const batPath = body.querySelector('#wineBatPath'); const path = batPath ? batPath.value.trim() : '';
    if (!inspected || !inspected.isBat || inspected.classification !== 'windows-batch') { ctx.toast('Inspect and review the BAT source first', 'warn'); return; }
    if (path !== inspected.path) { invalidateInspection(); ctx.toast('Path changed after inspection; inspect the BAT source again', 'warn'); return; }
    const prefix = selectedPrefix(); if (!prefix) { ctx.toast('Select a detected Wine prefix first', 'warn'); return; }
    const workDir = workSelect.value || '';
    const ok = await ctx.confirmDialog('Run reviewed BAT with Wine?', 'File: ' + path + '\nPrefix: ' + (prefix.path || prefix.id) + '\nWorking directory: ' + (workDir || 'file folder (validated approved directory)') + '\n\nYou reviewed the BAT source displayed in this window. Wine cmd will run this batch file with your normal user permissions. HZ OS will not elevate to administrator, will not use the host shell, and will refuse execution if the file changed since review (hash ' + (inspected.sourceHash || 'n/a') + ').', { confirmLabel: 'Approve and run BAT', confirmId: 'wineRunBatConfirm', danger: false });
    if (!ok) { ctx.toast('BAT execution cancelled', ''); return; }
    try {
      const res = await nativeApi.wineRun({ kind: 'bat', path, prefixId: prefix.id, workDir, approve: true, sourceHash: inspected.sourceHash });
      lastRun = { ...res, message: (res && res.message) || 'Wine cmd started for reviewed BAT' };
      ctx.toast(lastRun.message, 'ok'); renderRunResult();
    } catch (e) { const msg = e && e.message ? e.message : String(e); setError('Wine BAT run failed: ' + msg); ctx.toast('Wine BAT run failed: ' + msg, 'err'); }
  }
  async function runExe() {
    const exePath = body.querySelector('#wineExePath'); const path = exePath ? exePath.value.trim() : '';
    if (!path) { ctx.toast('Enter the absolute .exe path first', 'warn'); return; }
    if (!/\.exe$/i.test(path)) { ctx.toast('Only .exe files are accepted here; use Inspect BAT source for batch files', 'warn'); return; }
    const prefix = selectedPrefix(); if (!prefix) { ctx.toast('Select a detected Wine prefix first', 'warn'); return; }
    const workDir = workSelect.value || '';
    const ok = await ctx.confirmDialog('Run .exe with Wine?', 'File: ' + path + '\nPrefix: ' + (prefix.path || prefix.id) + '\nWorking directory: ' + (workDir || 'file folder (validated approved directory)') + '\n\nThe native runtime will start this executable with Wine as your normal user using an argument array (no host shell, no extra arguments). Administrator rights are never requested silently. Only run executables you trust.', { confirmLabel: 'Approve and run .exe', confirmId: 'wineRunExeConfirm' });
    if (!ok) { ctx.toast('Wine .exe launch cancelled', ''); return; }
    try {
      const res = await nativeApi.wineRun({ kind: 'exe', path, prefixId: prefix.id, workDir, approve: true });
      lastRun = { ...res, message: (res && res.message) || 'Wine started for .exe' };
      ctx.toast(lastRun.message, 'ok'); renderRunResult();
    } catch (e) { const msg = e && e.message ? e.message : String(e); setError('Wine .exe run failed: ' + msg); ctx.toast('Wine .exe run failed: ' + msg, 'err'); }
  }
  async function refresh(showToast = true) {
    renderPill();
    if (!native.isConnected()) {
      wine = null; roots = []; inspected = null; fillSelects(); body.replaceChildren(renderBrowserOnly());
      if (showToast) ctx.toast('Native runtime not paired; browser-only mode', 'warn');
      return;
    }
    setError('');
    try {
      const [st, rt] = await Promise.all([nativeApi.wineStatus(), nativeApi.fsRoots().catch(() => ({ roots: [] }))]);
      wine = st || {}; roots = Array.isArray(rt.roots) ? rt.roots : [];
      fillSelects(); renderData();
      if (showToast) ctx.toast(wine.found ? 'Wine status refreshed' : 'Wine was not detected on this host', wine.found ? 'ok' : 'warn');
    } catch (e) {
      const msg = e && e.message ? e.message : String(e); setError('Wine detection failed: ' + msg);
      if (!wine) { fillSelects(); body.replaceChildren(renderBrowserOnly()); }
    }
  }
  container.querySelector('#wineRefreshBtn').addEventListener('click', () => refresh(true));
  prefixSelect.addEventListener('change', updateRunButtons);
  workSelect.addEventListener('change', updateRunButtons);
  const onNative = () => { renderPill(); refresh(false).catch(() => {}); };
  window.addEventListener('hz-native-change', onNative);
  renderPill(); fillSelects();
  if (native.isConnected()) await refresh(false).catch(() => {}); else body.replaceChildren(renderBrowserOnly());
  return () => { window.removeEventListener('hz-native-change', onNative); };
}
