/* HZ OS 0.1 Python: loads Pyodide only when requested, keeps the UI on the main thread,
 * and runs code in a Web Worker. */
export async function render(container, ctx) {
  const { escapeHtml, getIcon } = ctx;
  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<button class="btn small primary" type="button" id="pythonLoadBtn">' + getIcon('chip', '', 14) + ' Load Python (lazy)</button>' +
        '<button class="btn small" type="button" id="pythonRunBtn">Run</button>' +
        '<button class="btn small danger" type="button" id="pythonStopBtn">Stop worker</button>' +
        '<span class="grow"></span>' +
        '<span class="note" id="pythonStatus" style="margin:0">Python not loaded (lazy)</span>' +
      '</div>' +
      '<div class="app-main" style="display:grid;grid-template-rows:auto 1fr;gap:8px;padding:8px">' +
        '<textarea id="pythonCode" class="field" style="min-height:120px;font-family:monospace" spellcheck="false">print("Hello from Python")\n2 + 2</textarea>' +
        '<pre id="pythonOutput" class="result-box" style="margin:0;white-space:pre-wrap;min-height:120px;overflow:auto"></pre>' +
      '</div>' +
      '<p class="note" style="margin:8px 0 0">Pyodide is downloaded only when you press Load Python. Code runs in a Web Worker so the desktop stays responsive.</p>' +
    '</div>';
  const status = container.querySelector('#pythonStatus');
  const codeEl = container.querySelector('#pythonCode');
  if (ctx.params && ctx.params.content) codeEl.value = ctx.params.content;
  const outputEl = container.querySelector('#pythonOutput');
  let worker = null;
  let loading = false;
  let nextId = 1;

  function setStatus(text) { status.textContent = text; }
  function stopWorker() {
    if (worker) { try { worker.terminate(); } catch {} worker = null; }
    setStatus('Python worker stopped');
  }

  container.querySelector('#pythonLoadBtn').addEventListener('click', () => {
    if (worker || loading) return;
    loading = true;
    setStatus('Loading Python (Pyodide)…');
    outputEl.textContent = '';
    try {
      worker = new Worker('/games/hz-os/js/python-worker.js');
    } catch (error) {
      loading = false;
      setStatus('Could not start Python worker');
      outputEl.textContent = String(error && error.message ? error.message : error);
      return;
    }
    worker.onmessage = (event) => {
      const data = event.data || {};
      if (data.type === 'loaded') {
        loading = false;
        setStatus('Python loaded');
        outputEl.textContent = 'Python is ready. Press Run.';
        return;
      }
      if (data.type === 'result') {
        outputEl.textContent = data.result || '(no output)';
        setStatus('Finished');
        return;
      }
      if (data.type === 'error') {
        loading = false;
        setStatus('Python error');
        outputEl.textContent = data.error || 'Unknown error';
      }
    };
    worker.onerror = (event) => {
      loading = false;
      setStatus('Python worker failed');
      outputEl.textContent = (event && event.message) || 'Worker error';
    };
    worker.postMessage({ type: 'load' });
  });

  container.querySelector('#pythonRunBtn').addEventListener('click', () => {
    if (!worker) { setStatus('Load Python first'); return; }
    const id = nextId++;
    setStatus('Running…');
    outputEl.textContent = '';
    worker.postMessage({ type: 'run', id, code: codeEl.value });
  });

  container.querySelector('#pythonStopBtn').addEventListener('click', stopWorker);

  return { cleanup: stopWorker };
}
