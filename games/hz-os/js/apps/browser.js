/* HZ OS 0.1 Web Browser: opens a URL in a sandboxed iframe.
 * URL identifiers use the lazy Rust/WebAssembly core when available.
 * YouTube and other frame-blocking sites are opened through the Code Maths proxy. */
import { detectWasmFeatures, loadWasmEngine } from '../wasm.js';

const HOME_URL = 'https://example.com';

function isYouTubeUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com' ||
      host === 'youtube-nocookie.com' || host === 'www.youtube-nocookie.com' ||
      host.endsWith('.youtube.com') || host.endsWith('.youtube-nocookie.com') ||
      host === 'youtu.be' || host.endsWith('.youtu.be');
  } catch (error) {
    return false;
  }
}

export async function render(container, ctx) {
  const { escapeHtml, getIcon } = ctx;
  const features = detectWasmFeatures();
  let currentUrl = HOME_URL;
  let engine = null;
  let loadingWasm = false;
  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<button class="btn small" type="button" id="browserHomeBtn" title="Home">' + getIcon('files', '', 14) + '</button>' +
        '<button class="btn small" type="button" id="browserReloadBtn" title="Reload">' + getIcon('refresh', '', 14) + '</button>' +
        '<input class="field browser-url" id="browserUrl" type="url" value="' + escapeHtml(currentUrl) + '" placeholder="https://example.com" aria-label="Web address">' +
        '<button class="btn small primary" type="button" id="browserGoBtn">' + getIcon('refresh', '', 14) + ' Go</button>' +
        '<button class="btn small" type="button" id="browserWasmBtn">' + getIcon('chip', '', 14) + ' Load WASM</button>' +
        '<button class="btn small" type="button" id="browserOpenSystemBtn">' + getIcon('download', '', 14) + ' Open in system browser</button>' +
        '<span class="grow"></span>' +
        '<span class="note" id="browserStatus" style="margin:0">Sandboxed browser view</span>' +
      '</div>' +
      '<div class="app-main browser-main">' +
        '<iframe id="browserFrame" class="browser-frame" sandbox="allow-scripts allow-forms allow-popups" referrerpolicy="no-referrer" title="Sandboxed web page"></iframe>' +
      '</div>' +
      '<div class="panel" style="margin-top:8px"><h3>WebAssembly status</h3><div class="kv" id="browserWasmStatus"></div></div>' +
      '<p class="note" style="margin:8px 0 0">The frame is sandboxed and does not have same-origin access to HZ OS. Some websites block embedding and must be opened in the system browser. WASM is loaded only on demand.</p>' +
    '</div>';
  const urlInput = container.querySelector('#browserUrl');
  const frame = container.querySelector('#browserFrame');
  const status = container.querySelector('#browserStatus');
  const wasmBtn = container.querySelector('#browserWasmBtn');
  const wasmStatus = container.querySelector('#browserWasmStatus');

  function renderWasmStatus() {
    wasmStatus.replaceChildren();
    const rows = [
      ['WebAssembly', features.webAssembly ? 'available' : 'unavailable'],
      ['SIMD', features.simd ? 'available' : 'not available'],
      ['Engine', engine ? (engine.wasm ? 'Rust/WASM loaded' : 'JavaScript fallback') : 'not loaded (lazy)'],
      ['Threads', features.threads ? 'available' : 'not available']
    ];
    for (const [key, value] of rows) {
      const row = document.createElement('div');
      row.className = 'kv-row';
      const k = document.createElement('span');
      k.className = 'kv-k';
      k.textContent = key;
      const v = document.createElement('span');
      v.className = 'kv-v';
      v.textContent = value;
      row.append(k, v);
      wasmStatus.appendChild(row);
    }
  }

  async function ensureWasm() {
    if (engine || loadingWasm) return engine;
    loadingWasm = true;
    wasmBtn.disabled = true;
    status.textContent = 'Loading WebAssembly…';
    engine = await loadWasmEngine();
    loadingWasm = false;
    wasmBtn.disabled = Boolean(engine);
    renderWasmStatus();
    return engine;
  }

  function normalizeUrl(value) {
    const text = String(value == null ? '' : value).trim();
    if (!text) return '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return text;
    return 'https://' + text;
  }

  async function loadUrl(value) {
    const next = normalizeUrl(value == null ? urlInput.value : value);
    if (!next) { status.textContent = 'Enter a web address'; return; }
    currentUrl = next;
    urlInput.value = next;
    if (isYouTubeUrl(next)) {
      status.textContent = 'YouTube blocks embedding. Opening through the Code Maths proxy…';
      const proxyUrl = '/api/web?url=' + encodeURIComponent(next);
      try { window.open(proxyUrl, '_blank', 'noopener'); } catch (error) {}
      return;
    }
    status.textContent = 'Loading ' + next;
    const wasm = await ensureWasm();
    const bytes = new TextEncoder().encode(next);
    const id = wasm ? wasm.fnv1a32(bytes) : 0;
    status.textContent = 'Loading ' + next + (wasm ? ' · page id ' + id.toString(16) : '');
    frame.src = next;
  }

  function openSystem() {
    const next = normalizeUrl(urlInput.value || currentUrl);
    if (!next) { status.textContent = 'Enter a web address'; return; }
    try { window.open(next, '_blank', 'noopener'); status.textContent = 'Opened in system browser'; }
    catch (error) { status.textContent = 'Could not open system browser'; }
  }

  container.querySelector('#browserHomeBtn').addEventListener('click', () => loadUrl(HOME_URL));
  container.querySelector('#browserReloadBtn').addEventListener('click', () => { frame.src = currentUrl; status.textContent = 'Reloading ' + currentUrl; });
  container.querySelector('#browserGoBtn').addEventListener('click', () => loadUrl());
  wasmBtn.addEventListener('click', async () => { await ensureWasm(); status.textContent = engine && engine.wasm ? 'Rust/WebAssembly loaded' : 'JavaScript fallback active'; });
  container.querySelector('#browserOpenSystemBtn').addEventListener('click', openSystem);
  urlInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); loadUrl(); }
    if (event.key.toLowerCase() === 'l' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); urlInput.focus(); urlInput.select(); }
  });
  frame.addEventListener('load', () => { status.textContent = 'Loaded'; });
  renderWasmStatus();
  loadUrl(currentUrl);
  return {
    cleanup() {
      try { frame.src = 'about:blank'; } catch (error) {}
      if (engine && typeof engine.dispose === 'function') { try { engine.dispose(); } catch (error) {} }
    }
  };
}
