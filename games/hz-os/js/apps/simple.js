/* HZ OS 0.1 small apps: About, Calculator (safe parser, no eval) and HZ Notes (IndexedDB). */
import { idb } from '../idb.js';
import { HZ_VERSION } from '../state.js';
import { detectWasmFeatures } from '../wasm.js';

/* ---------- safe calculator expression parser (no eval, no Function) ---------- */
export function evaluateExpression(input) {
  const raw = String(input == null ? '' : input).replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/,/g, '.').replace(/\s+/g, '');
  if (!raw) throw new Error('Empty expression');
  if (!/^[0-9+\-*/().%]+$/.test(raw)) throw new Error('Only numbers and + - * / ( ) % are supported');
  let i = 0;
  const peek = () => raw[i];
  function parseExpression() {
    let value = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = raw[i++];
      const right = parseTerm();
      value = op === '+' ? value + right : value - right;
    }
    return value;
  }
  function parseTerm() {
    let value = parseUnary();
    while (peek() === '*' || peek() === '/') {
      const op = raw[i++];
      const right = parseUnary();
      if (op === '*') value *= right;
      else { if (right === 0) throw new Error('Division by zero'); value /= right; }
    }
    return value;
  }
  function parseUnary() {
    if (peek() === '+') { i++; return parseUnary(); }
    if (peek() === '-') { i++; return -parseUnary(); }
    return parsePostfix();
  }
  function parsePostfix() {
    let value = parsePrimary();
    while (peek() === '%') { i++; value = value / 100; }
    return value;
  }
  function parsePrimary() {
    if (peek() === '(') {
      i++;
      const value = parseExpression();
      if (peek() !== ')') throw new Error('Missing closing parenthesis');
      i++;
      return value;
    }
    const start = i;
    while (i < raw.length && /[0-9.]/.test(raw[i])) i++;
    if (i === start) throw new Error('Unexpected character at position ' + (i + 1));
    const text = raw.slice(start, i);
    if (!/^\d+(\.\d+)?$|^\.\d+$/.test(text)) throw new Error('Invalid number: ' + text);
    return Number(text);
  }
  const result = parseExpression();
  if (i !== raw.length) throw new Error('Unexpected character “' + raw[i] + '” at position ' + (i + 1));
  if (!Number.isFinite(result)) throw new Error('Result is not a finite number');
  return Math.abs(result) < 1e-12 ? 0 : Math.round(result * 1e12) / 1e12;
}

function renderAbout(container, ctx) {
  const { getState, native, escapeHtml } = ctx;
  const features = detectWasmFeatures();
  const boot = ctx.getBootInfo();
  container.innerHTML =
    '<div class="app-view"><div class="app-main about-main">' +
      '<div class="about-hero"><div class="about-logo">HZ</div><div><h2 style="margin:0">HZ OS ' + escapeHtml(HZ_VERSION) + '</h2><p class="note" style="margin:4px 0 0">Browser-first desktop PWA with an optional native Linux companion.</p></div></div>' +
      '<div class="two-col">' +
        '<section class="panel"><h3>What HZ OS is</h3><ul class="note about-list">' +
          '<li>A browser desktop: HTML, CSS, JavaScript, WebAssembly, WebGL, IndexedDB and a service worker.</li>' +
          '<li>Runs browser-only: files, web apps, sandboxed HTML5 games, WASM Lab, WebGL Lab, notes, calculator, settings, backup and reset.</li>' +
          '<li>Optional native runtime at <code>games/hz-os/native</code> (Rust) over loopback with pairing and explicit approvals for Linux apps, Java/Minecraft launchers, Wine/.exe/.bat and native packages.</li>' +
          '<li><strong>Not</strong> a bootable Linux distribution, kernel, emulator or Windows compatibility layer of its own.</li>' +
        '</ul></section>' +
        '<section class="panel"><h3>Current session</h3><div class="kv">' +
          '<div class="kv-row"><span class="kv-k">Version</span><span class="kv-v">' + escapeHtml(HZ_VERSION) + '</span></div>' +
          '<div class="kv-row"><span class="kv-k">Measured startup</span><span class="kv-v">' + (boot.startupMs != null ? boot.startupMs + ' ms' : '—') + '</span></div>' +
          '<div class="kv-row"><span class="kv-k">Native runtime</span><span class="kv-v">' + (native.getState().connected ? 'connected' : 'browser-only (not paired)') + '</span></div>' +
          '<div class="kv-row"><span class="kv-k">Service worker</span><span class="kv-v">' + escapeHtml(boot.sw || 'pending') + '</span></div>' +
          '<div class="kv-row"><span class="kv-k">WebAssembly / SIMD</span><span class="kv-v">' + (features.webAssembly ? 'available' : 'unavailable') + ' / ' + (features.simd ? 'available' : 'unavailable') + '</span></div>' +
          '<div class="kv-row"><span class="kv-k">WASM threads</span><span class="kv-v">' + (features.threads ? 'available' : 'unavailable (needs SharedArrayBuffer + cross-origin isolation)') + '</span></div>' +
          '<div class="kv-row"><span class="kv-k">Gamepad API</span><span class="kv-v">' + (typeof navigator.getGamepads === 'function' ? 'available' : 'unavailable') + '</span></div>' +
          '<div class="kv-row"><span class="kv-k">Low-memory mode</span><span class="kv-v">' + (getState().preferences.lowMemoryMode ? 'on' : 'off') + '</span></div>' +
        '</div></section>' +
      '</div>' +
      '<section class="panel"><h3>Keyboard shortcuts</h3><div class="kv">' +
        '<div class="kv-row"><span class="kv-k">Alt+Tab</span><span class="kv-v">Switch between open windows</span></div>' +
        '<div class="kv-row"><span class="kv-k">Alt+Arrow Left / Right</span><span class="kv-v">Snap active window left / right</span></div>' +
        '<div class="kv-row"><span class="kv-k">Alt+Arrow Up</span><span class="kv-v">Maximize active window</span></div>' +
        '<div class="kv-row"><span class="kv-k">Alt+Arrow Down</span><span class="kv-v">Restore snapped window or minimize</span></div>' +
        '<div class="kv-row"><span class="kv-k">Alt+F4</span><span class="kv-v">Close active window</span></div>' +
        '<div class="kv-row"><span class="kv-k">Ctrl+K</span><span class="kv-v">Open start menu search</span></div>' +
        '<div class="kv-row"><span class="kv-k">Ctrl+Alt+M</span><span class="kv-v">Toggle low-memory mode</span></div>' +
        '<div class="kv-row"><span class="kv-k">Ctrl+Alt+F</span><span class="kv-v">Toggle fullscreen</span></div>' +
        '<div class="kv-row"><span class="kv-k">Esc</span><span class="kv-v">Close dialog / menu / selection</span></div>' +
      '</div></section>' +
      '<section class="panel"><h3>Safety &amp; honesty notes</h3><ul class="note about-list">' +
        '<li>Game iframes use strict sandboxing and cannot access HZ OS state, IndexedDB, native tokens or native file APIs.</li>' +
        '<li>No credentials, Microsoft passwords, native session tokens or Wine/Minecraft files are stored in IndexedDB or backups.</li>' +
        '<li>Wine BAT files are never auto-run: source must be shown, reviewed and approved; Linux shell scripts are distinguished and never run as BAT.</li>' +
        '<li>Native packages are installed only with explicit approval through the host package manager; HZ OS never silently elevates rights.</li>' +
        '<li>Values shown in System Info, WASM measurements and WebGL/FPS status are real measurements or honest unavailable states.</li>' +
      '</ul></section>' +
      '<div class="toolbar-row" style="margin-top:10px"><button class="btn small" type="button" onclick="window.HZ_OS && window.HZ_OS.openApp(\'settings\')">Open Settings</button><button class="btn small" type="button" onclick="window.HZ_OS && window.HZ_OS.openApp(\'linux\')">Open Linux Native</button><a class="btn small" href="../../index.html">Code Maths hub</a></div>' +
    '</div></div>';
}

/* ---------- notes ---------- */
const NOTES_KEY = 'hz-notes-v1';
function timeLabel(ts) { try { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch { return ''; } }

async function renderNotes(container, ctx) {
  let notes = [];
  let selectedId = null;
  let saveTimer = null;
  let dirty = false;
  let loadError = '';
  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<button class="btn small primary" type="button" id="notesNewBtn">' + ctx.getIcon('plus', '', 14) + ' New note</button>' +
        '<button class="btn small" type="button" id="notesSaveBtn">' + ctx.getIcon('download', '', 14) + ' Save</button>' +
        '<button class="btn small danger" type="button" id="notesDeleteBtn">' + ctx.getIcon('trash', '', 14) + ' Delete</button>' +
        '<span class="grow"></span>' +
        '<span class="note" id="notesStatus" style="margin:0">Loading notes…</span>' +
      '</div>' +
      '<div class="app-split notes-split">' +
        '<aside class="app-side" id="notesList"></aside>' +
        '<main class="app-main notes-editor">' +
          '<input class="field notes-title" id="notesTitle" type="text" placeholder="Note title" aria-label="Note title" disabled>' +
          '<textarea class="field notes-body" id="notesBody" placeholder="Write your note…" aria-label="Note body" disabled></textarea>' +
          '<p class="note" style="margin:0">Notes are stored locally in this browser profile IndexedDB. Do not store passwords or credentials.</p>' +
        '</main>' +
      '</div>' +
    '</div>';
  const listEl = container.querySelector('#notesList');
  const titleEl = container.querySelector('#notesTitle');
  const bodyEl = container.querySelector('#notesBody');
  const statusEl = container.querySelector('#notesStatus');
  const saveBtn = container.querySelector('#notesSaveBtn');
  const deleteBtn = container.querySelector('#notesDeleteBtn');
  function selected() { return notes.find((n) => n.id === selectedId) || null; }
  function setStatus(text) { statusEl.textContent = text; }
  function renderList() {
    listEl.replaceChildren();
    if (!notes.length) { const e = document.createElement('div'); e.className = 'note'; e.textContent = 'No notes yet. Press New note.'; listEl.appendChild(e); return; }
    const sorted = [...notes].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    sorted.forEach((note) => {
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'list-item' + (note.id === selectedId ? ' active' : ''); btn.dataset.noteId = note.id;
      btn.innerHTML = '<span class="icon-tile">' + ctx.getIcon('notes', '', 15) + '</span><span class="grow"><span class="li-title"></span><span class="li-sub"></span></span>';
      btn.querySelector('.li-title').textContent = note.title || 'Untitled note';
      const preview = String(note.body || '').replace(/\s+/g, ' ').slice(0, 42);
      btn.querySelector('.li-sub').textContent = (preview || 'Empty note') + ' · ' + timeLabel(note.updatedAt);
      btn.addEventListener('click', async () => { await flushSave(); selectedId = note.id; loadEditor(); renderList(); });
      listEl.appendChild(btn);
    });
  }
  function loadEditor() {
    const note = selected();
    const enabled = Boolean(note);
    titleEl.disabled = !enabled; bodyEl.disabled = !enabled; deleteBtn.disabled = !enabled;
    saveBtn.disabled = !enabled;
    titleEl.value = note ? (note.title || '') : '';
    bodyEl.value = note ? (note.body || '') : '';
  }
  async function persist() {
    try { await idb.set('kv', NOTES_KEY, notes); dirty = false; setStatus('Saved ' + timeLabel(Date.now())); }
    catch (e) { setStatus('Save failed: ' + (e && e.message ? e.message : String(e))); ctx.toast('Notes save failed', 'err'); }
  }
  async function flushSave() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (dirty) await persist();
  }
  function markDirty() {
    const note = selected(); if (!note) return;
    note.title = titleEl.value; note.body = bodyEl.value; note.updatedAt = Date.now();
    dirty = true; setStatus('Unsaved changes…');
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => { saveTimer = null; if (dirty) { await persist(); renderList(); } }, 500);
  }
  async function createNote() {
    await flushSave();
    const note = { id: 'note-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), title: '', body: '', updatedAt: Date.now() };
    notes.push(note); selectedId = note.id; dirty = true;
    await persist(); loadEditor(); renderList();
    try { titleEl.focus(); } catch {}
  }
  async function deleteNote() {
    const note = selected(); if (!note) return;
    const ok = await ctx.confirmDialog('Delete note?', '“' + (note.title || 'Untitled note') + '” will be deleted from this browser profile.', { danger: true, confirmLabel: 'Delete' });
    if (!ok) return;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    notes = notes.filter((n) => n.id !== note.id); selectedId = notes.length ? notes[0].id : null; dirty = true;
    await persist(); loadEditor(); renderList(); ctx.toast('Note deleted', 'ok');
  }
  titleEl.addEventListener('input', markDirty);
  bodyEl.addEventListener('input', markDirty);
  saveBtn.addEventListener('click', async () => { const note = selected(); if (!note) return; note.title = titleEl.value; note.body = bodyEl.value; note.updatedAt = Date.now(); dirty = true; await flushSave(); renderList(); ctx.toast('Note saved', 'ok'); });
  container.querySelector('#notesNewBtn').addEventListener('click', createNote);
  deleteBtn.addEventListener('click', deleteNote);

  try {
    const stored = await idb.get('kv', NOTES_KEY);
    notes = Array.isArray(stored) ? stored.filter((n) => n && typeof n.id === 'string') : [];
    if (notes.length) selectedId = [...notes].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0].id;
    setStatus(notes.length ? 'Loaded ' + notes.length + ' note' + (notes.length === 1 ? '' : 's') : 'Ready');
  } catch (e) { loadError = e && e.message ? e.message : String(e); setStatus('Load failed: ' + loadError); }
  loadEditor(); renderList();
  return async () => { await flushSave(); };
}

function renderCalculator(container, ctx) {
  container.innerHTML =
    '<div class="app-view"><div class="calc-wrap">' +
      '<input class="field calc-display" id="calcDisplay" type="text" inputmode="decimal" placeholder="0" aria-label="Calculator expression" autocomplete="off" spellcheck="false">' +
      '<div class="calc-result" id="calcResult" aria-live="polite">Ready</div>' +
      '<div class="calc-grid">' +
        '<button type="button" class="calc-btn fn" data-calc="AC">AC</button>' +
        '<button type="button" class="calc-btn fn" data-calc="(">(</button>' +
        '<button type="button" class="calc-btn fn" data-calc=")">)</button>' +
        '<button type="button" class="calc-btn op" data-calc="/">÷</button>' +
        '<button type="button" class="calc-btn" data-calc="7">7</button>' +
        '<button type="button" class="calc-btn" data-calc="8">8</button>' +
        '<button type="button" class="calc-btn" data-calc="9">9</button>' +
        '<button type="button" class="calc-btn op" data-calc="*">×</button>' +
        '<button type="button" class="calc-btn" data-calc="4">4</button>' +
        '<button type="button" class="calc-btn" data-calc="5">5</button>' +
        '<button type="button" class="calc-btn" data-calc="6">6</button>' +
        '<button type="button" class="calc-btn op" data-calc="-">−</button>' +
        '<button type="button" class="calc-btn" data-calc="1">1</button>' +
        '<button type="button" class="calc-btn" data-calc="2">2</button>' +
        '<button type="button" class="calc-btn" data-calc="3">3</button>' +
        '<button type="button" class="calc-btn op" data-calc="+">+</button>' +
        '<button type="button" class="calc-btn" data-calc="0">0</button>' +
        '<button type="button" class="calc-btn" data-calc=".">.</button>' +
        '<button type="button" class="calc-btn fn" data-calc="%">%</button>' +
        '<button type="button" class="calc-btn primary" data-calc="=">=</button>' +
        '<button type="button" class="calc-btn fn" data-calc="BACK">⌫</button>' +
        '<button type="button" class="calc-btn fn" data-calc="NEG">±</button>' +
        '<button type="button" class="calc-btn fn" data-calc="ANS" style="grid-column:span 2">Ans</button>' +
      '</div>' +
      '<p class="note" style="margin:8px 0 0">Safe local parser (no <code>eval</code>). Supports + − × ÷, parentheses, decimals and postfix %. Keyboard Enter calculates, Esc clears.</p>' +
    '</div></div>';
  const display = container.querySelector('#calcDisplay');
  const resultEl = container.querySelector('#calcResult');
  let lastAnswer = 0;
  function calculate() {
    try {
      if (!display.value.trim()) { resultEl.textContent = 'Ready'; resultEl.className = 'calc-result'; return; }
      const value = evaluateExpression(display.value);
      lastAnswer = value;
      resultEl.textContent = '= ' + value;
      resultEl.className = 'calc-result ok';
      display.value = String(value);
    } catch (error) {
      resultEl.textContent = error && error.message ? error.message : 'Invalid expression';
      resultEl.className = 'calc-result err';
    }
  }
  function press(key) {
    const v = display.value;
    if (key === 'AC') { display.value = ''; resultEl.textContent = 'Ready'; resultEl.className = 'calc-result'; return; }
    if (key === 'BACK') { display.value = v.slice(0, -1); return; }
    if (key === '=') { calculate(); return; }
    if (key === 'ANS') { display.value = v + String(lastAnswer); return; }
    if (key === 'NEG') { display.value = v.startsWith('-') ? v.slice(1) : '-' + v; return; }
    display.value = v + key;
  }
  container.querySelector('.calc-grid').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-calc]'); if (!btn) return;
    press(btn.dataset.calc);
  });
  display.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); calculate(); }
    else if (event.key === 'Escape') { event.preventDefault(); press('AC'); }
  });
  setTimeout(() => { try { display.focus(); } catch {} }, 40);
}

export async function render(container, ctx) {
  if (ctx.appId === 'about') return renderAbout(container, ctx);
  if (ctx.appId === 'calculator') { renderCalculator(container, ctx); return () => {}; }
  if (ctx.appId === 'notes') return renderNotes(container, ctx);
  container.innerHTML = '<div class="app-body"><div class="empty">Unknown app: ' + ctx.escapeHtml(ctx.appId) + '</div></div>';
  return () => {};
}
