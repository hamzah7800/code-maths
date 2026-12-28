/* HZ OS 0.1 WebGL Lab: real WebGL 1/2 diagnostics, interactive 3D demo, measured FPS and
 * WEBGL_lose_context recovery. Stops and disposes the demo when the app closes. */
import { runGraphicsDiagnostics, createWebGLDemo } from '../webgl.js';

export async function render(container, ctx) {
  const { escapeHtml, getIcon } = ctx;
  let diagnostics = null;
  let demo = null;
  let stats = null;
  let demoError = '';

  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<button class="btn small" type="button" id="webglDiagBtn">' + getIcon('refresh', '', 14) + ' Run diagnostics</button>' +
        '<button class="btn small primary" type="button" id="webglStartBtn">' + getIcon('play', '', 14) + ' Start 3D demo</button>' +
        '<button class="btn small" type="button" id="webglStopBtn">Stop demo</button>' +
        '<button class="btn small" type="button" id="webglLoseBtn">Simulate context loss</button>' +
        '<button class="btn small" type="button" id="webglRestoreBtn">Restore context</button>' +
        '<button class="btn small" type="button" id="webglFsBtn">' + getIcon('fullscreen', '', 14) + ' Fullscreen demo</button>' +
        '<span class="grow"></span>' +
        '<span class="pill" id="webglSummaryPill">Diagnostics pending</span>' +
      '</div>' +
      '<div class="app-main webgl-main">' +
        '<div class="two-col webgl-top">' +
          '<div class="panel"><h3>Graphics diagnostics</h3><div id="webglDiagResult" class="result-box"><span class="note">Running diagnostics…</span></div></div>' +
          '<div class="panel"><h3>3D demo status</h3><div id="webglDemoStats" class="kv"></div><p class="note" style="margin:8px 0 0">FPS is measured from real animation frames. Some devices or browsers force software rendering; the renderer string above is reported as the browser gives it. The demo stops when you press Stop demo or close this app.</p></div>' +
        '</div>' +
        '<div class="panel webgl-demo-panel"><h3>Interactive rotating cube</h3>' +
          '<div class="webgl-canvas-wrap" id="webglCanvasWrap"><canvas id="webglCanvas" width="800" height="420" aria-label="WebGL rotating cube demo"></canvas><div class="webgl-overlay" id="webglOverlay">Press “Start 3D demo” to initialize WebGL (no demo runs until started).</div></div>' +
          '<div id="webglErrorBanner" class="err-banner hidden" style="margin-top:8px"></div>' +
          '<p class="note" id="webglNotes" style="margin:8px 0 0"></p>' +
        '</div>' +
      '</div>' +
    '</div>';
  const diagEl = container.querySelector('#webglDiagResult');
  const statsEl = container.querySelector('#webglDemoStats');
  const summaryPill = container.querySelector('#webglSummaryPill');
  const canvas = container.querySelector('#webglCanvas');
  const overlay = container.querySelector('#webglOverlay');
  const errorBanner = container.querySelector('#webglErrorBanner');
  const notesEl = container.querySelector('#webglNotes');
  const canvasWrap = container.querySelector('#webglCanvasWrap');

  function renderDiagnostics() {
    if (!diagnostics) return;
    const d = diagnostics;
    summaryPill.textContent = 'Acceleration: ' + d.summary.acceleration + ' · WebGL1: ' + d.summary.webgl1 + ' · WebGL2: ' + d.summary.webgl2;
    const block = (label, r, extra) => {
      if (!r) return '';
      const stateClass = r.available ? 'ok-text' : 'warn-text';
      return '<div class="diag-block"><div class="diag-head"><strong>' + escapeHtml(label) + '</strong><span class="' + stateClass + '">' + escapeHtml(r.state || 'unknown') + '</span></div>' +
        (r.reason ? '<div class="note">' + escapeHtml(r.reason) + '</div>' : '') +
        (r.vendor || r.renderer ? '<div class="diag-line"><span>Vendor</span><code>' + escapeHtml(r.vendor || '—') + '</code></div><div class="diag-line"><span>Renderer</span><code>' + escapeHtml(r.renderer || '—') + '</code></div>' : '') +
        (r.version ? '<div class="diag-line"><span>Version</span><code>' + escapeHtml(r.version) + '</code></div>' : '') +
        (r.glsl ? '<div class="diag-line"><span>GLSL</span><code>' + escapeHtml(r.glsl) + '</code></div>' : '') +
        (r.maxTextureSize ? '<div class="diag-line"><span>Max texture</span><code>' + r.maxTextureSize + '</code></div>' : '') +
        (r.acceleration ? '<div class="diag-line"><span>Acceleration</span><code>' + escapeHtml(r.acceleration) + ' — ' + escapeHtml(r.accelerationReason || '') + '</code></div>' : '') +
        '</div>';
    };
    diagEl.innerHTML =
      '<div class="diag-grid">' +
        '<div class="diag-mini"><span class="note">Canvas 2D</span><strong class="' + (d.canvas2d.state === 'available' ? 'ok-text' : 'warn-text') + '">' + escapeHtml(d.canvas2d.state) + '</strong>' + (d.canvas2d.reason ? '<div class="note">' + escapeHtml(d.canvas2d.reason) + '</div>' : '') + '</div>' +
        block('WebGL 1', d.webgl1) + block('WebGL 2', d.webgl2) +
      '</div>' +
      '<div class="note" style="margin-top:8px">Checked at ' + escapeHtml(d.checkedAt) + ' in this browser. ' + d.notes.map(escapeHtml).join(' ') + '</div>';
    notesEl.textContent = d.notes.join(' ');
  }
  function setError(message) {
    demoError = message || '';
    errorBanner.textContent = demoError;
    errorBanner.classList.toggle('hidden', !demoError);
  }
  function renderStats() {
    const s = stats || { running: false, contextName: 'not started', fps: 0, shaderInfo: 'not compiled', contextLost: false, contextLoss: { events: 0, restored: 0, state: 'not tested' }, renderer: '', error: '', disposed: false };
    statsEl.replaceChildren();
    const add = (k, v) => { const r = document.createElement('div'); r.className = 'kv-row'; const a = document.createElement('span'); a.className = 'kv-k'; a.textContent = k; const b = document.createElement('span'); b.className = 'kv-v'; b.textContent = String(v); r.append(a, b); statsEl.appendChild(r); };
    add('State', s.disposed ? 'disposed' : s.running ? 'running' : 'stopped');
    add('Context', s.contextName);
    add('Measured FPS', s.fps ? s.fps + ' fps' : '—');
    add('Shader', s.shaderInfo);
    add('Context lost', s.contextLost ? 'yes' : 'no');
    add('Loss events / restored', (s.contextLoss.events || 0) + ' / ' + (s.contextLoss.restored || 0) + ' (' + (s.contextLoss.state || 'not tested') + ')');
    add('Renderer', s.renderer || '—');
    if (s.error) add('Note', s.error);
    overlay.classList.toggle('hidden', Boolean(s.running && !s.error));
    if (s.error && !s.running) overlay.textContent = s.error;
    else if (s.running) overlay.classList.add('hidden');
    if (demo && demo.error) setError(demo.error); else if (!demoError) errorBanner.classList.add('hidden');
  }
  function ensureDemo() {
    if (demo) return demo;
    setError('');
    demo = createWebGLDemo(canvas, {
      onStats(next) { stats = next; if (next.error && next.error.indexOf('context lost') >= 0) { demoError = 'WebGL context lost. Press Restore context to recover the scene.'; } else if (!next.error) demoError = ''; renderStats(); },
      onRecovered() { ctx.toast('WebGL context restored; shaders and geometry rebuilt', 'ok'); }
    });
    return demo;
  }
  function runDiag() {
    diagEl.innerHTML = '<span class="note">Running diagnostics…</span>';
    try {
      diagnostics = runGraphicsDiagnostics();
      renderDiagnostics();
      const accel = diagnostics.summary.acceleration;
      ctx.toast('Diagnostics complete: ' + diagnostics.summary.webgl1 + ' / ' + diagnostics.summary.webgl2 + ' (' + accel + ' acceleration classifier)', 'ok');
    } catch (error) {
      diagEl.innerHTML = '<div class="err-banner">' + escapeHtml(error && error.message ? error.message : String(error)) + '</div>';
    }
  }
  function startDemo() {
    try {
      const d = ensureDemo();
      const canvas2dFallback = !d.contextName || d.contextName === 'canvas2d-fallback';
      d.start();
      stats = { running: true, disposed: false, contextName: d.contextName, fps: d.fps, shaderInfo: canvas2dFallback ? 'n/a' : 'compiled', contextLost: false, contextLoss: { events: 0, restored: 0, state: canvas2dFallback ? 'unavailable' : 'not tested' }, renderer: canvas.dataset.renderer || '', error: d.error || '' };
      renderStats();
      ctx.toast(canvas2dFallback ? 'WebGL unavailable; Canvas 2D fallback demo started' : 'WebGL demo started (' + d.contextName + ')', canvas2dFallback ? 'warn' : 'ok');
    } catch (error) { setError(error && error.message ? error.message : String(error)); ctx.toast('Could not start 3D demo: ' + demoError, 'err'); }
  }
  function stopDemo() {
    if (!demo) { ctx.toast('3D demo is not running', ''); return; }
    demo.stop();
    renderStats();
    overlay.textContent = 'Demo stopped. Press “Start 3D demo” to resume.';
    overlay.classList.remove('hidden');
  }
  function loseContext() {
    if (!demo) { ctx.toast('Start the 3D demo first, then simulate context loss', 'warn'); return; }
    const ok = demo.loseContext();
    if (!ok) { setError(demo.error || 'Could not force context loss'); ctx.toast(demo.error || 'Context loss extension unavailable', 'warn'); }
    else { demoError = 'WebGL context loss requested. Press Restore context to recover.'; setError(demoError); ctx.toast('Context loss requested', 'warn'); }
    renderStats();
  }
  function restoreContext() {
    if (!demo) { ctx.toast('Start the 3D demo first', 'warn'); return; }
    const ok = demo.restoreContext();
    if (!ok) { setError(demo.error || 'Could not restore context'); ctx.toast(demo.error || 'Restore failed', 'warn'); }
    else ctx.toast('Context restore requested; waiting for browser webglcontextrestored event', 'ok');
  }

  container.querySelector('#webglDiagBtn').addEventListener('click', runDiag);
  container.querySelector('#webglStartBtn').addEventListener('click', startDemo);
  container.querySelector('#webglStopBtn').addEventListener('click', stopDemo);
  container.querySelector('#webglLoseBtn').addEventListener('click', loseContext);
  container.querySelector('#webglRestoreBtn').addEventListener('click', restoreContext);
  container.querySelector('#webglFsBtn').addEventListener('click', () => ctx.toggleFullscreen(canvasWrap));

  runDiag();
  renderStats();
  return () => {
    if (demo) { try { demo.dispose(); } catch {} demo = null; }
    stats = null;
  };
}
