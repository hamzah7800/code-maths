/* HZ OS 0.1 WASM Lab: lazy loads the Rust/WASM core, reports real feature support, runs tests,
 * measures WASM vs JS on identical input, tests a worker, and can release the module. */
import {
  detectWasmFeatures, loadWasmEngine, createJsFallback, makeBenchmarkInput, benchmarkEngine,
  testWasmInWorker, crc32Js, fnv1a32Js, sumBytesJs
} from '../wasm.js';
import { runWorkerPool } from '../worker-pool.js';

export async function render(container, ctx) {
  const { escapeHtml, getIcon } = ctx;
  let engine = null;
  let loading = false;
  let loadMs = null;
  let lastTest = null;
  let lastBench = null;
  let lastWorker = null;
  let lastError = '';
  const features = detectWasmFeatures();

  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<button class="btn small primary" type="button" id="wasmLoadBtn">' + getIcon('chip', '', 14) + ' Load WASM (lazy)</button>' +
        '<button class="btn small" type="button" id="wasmRunBtn">Run test</button>' +
        '<button class="btn small" type="button" id="wasmBenchBtn">Benchmark WASM vs JS</button>' +
        '<button class="btn small" type="button" id="wasmWorkerBtn">Test in Worker</button>' +
        '<button class="btn small" type="button" id="wasmPoolBtn">Run worker pool</button>' +
        '<button class="btn small danger" type="button" id="wasmReleaseBtn">Release WASM</button>' +
        '<span class="grow"></span>' +
        '<select class="field wasm-size" id="wasmInputSize" aria-label="Benchmark input size">' +
          '<option value="65536">64 KB input</option>' +
          '<option value="524288" selected>512 KB input</option>' +
          '<option value="2097152">2 MB input</option>' +
        '</select>' +
      '</div>' +
      '<div class="app-main wasm-main">' +
        '<div class="panel" id="wasmStatusPanel"><div class="pill" id="wasmStatus">WASM module: not loaded (lazy)</div></div>' +
        '<div class="two-col">' +
          '<div class="panel"><h3>Detected browser features</h3><div class="kv" id="wasmFeatures"></div></div>' +
          '<div class="panel"><h3>Loaded engine</h3><div class="kv" id="wasmEngineInfo"></div><p class="note" id="wasmNote" style="margin:8px 0 0">The WASM module is not fetched at startup. It is loaded only when you press Load WASM, Run test or Benchmark. Every operation has a JavaScript fallback.</p></div>' +
        '</div>' +
        '<div class="panel"><h3>Test result</h3><div id="wasmTestResult" class="result-box"><span class="note">No test run yet. Press Run test; it lazy-loads the engine when needed.</span></div></div>' +
        '<div class="panel"><h3>Measured performance (same input, same run)</h3><div id="wasmBenchResult" class="result-box"><span class="note">No benchmark run yet. Measurements are timed in this browser tab and are not estimates.</span></div></div>' +
        '<div class="panel"><h3>Worker test</h3><div id="wasmWorkerResult" class="result-box"><span class="note">No worker test yet. Press Test in Worker after loading WASM from HTTP(S).</span></div></div>' +
        '<div class="panel"><h3>Worker pool</h3><div id="wasmPoolResult" class="result-box"><span class="note">No worker-pool run yet. Press Run worker pool to split a 1 MB task across CPU threads.</span></div></div>' +
      '</div>' +
    '</div>';
  const statusEl = container.querySelector('#wasmStatus');
  const featuresEl = container.querySelector('#wasmFeatures');
  const engineInfoEl = container.querySelector('#wasmEngineInfo');
  const testEl = container.querySelector('#wasmTestResult');
  const benchEl = container.querySelector('#wasmBenchResult');
  const workerEl = container.querySelector('#wasmWorkerResult');
  const poolEl = container.querySelector('#wasmPoolResult');
  const noteEl = container.querySelector('#wasmNote');
  const sizeSelect = container.querySelector('#wasmInputSize');

  function row(k, v, node) {
    const r = document.createElement('div'); r.className = 'kv-row';
    const kk = document.createElement('span'); kk.className = 'kv-k'; kk.textContent = k;
    const vv = document.createElement('span'); vv.className = 'kv-v';
    if (node instanceof Node) vv.appendChild(node); else vv.textContent = String(v);
    r.append(kk, vv); return r;
  }
  function renderFeatures() {
    featuresEl.replaceChildren(
      row('WebAssembly', features.webAssembly ? 'available' : 'unavailable'),
      row('SIMD (wasm simd128)', features.simd ? 'available' : 'not available'),
      row('SharedArrayBuffer', features.sharedArrayBuffer ? 'available' : 'not available'),
      row('Cross-origin isolated', features.crossOriginIsolated ? 'yes' : 'no'),
      row('WASM threads', features.threads ? 'available (shared memory + isolation)' : 'not available (needs COOP/COEP + SharedArrayBuffer)'),
      row('Web Worker API', features.worker ? 'available' : 'unavailable')
    );
  }
  function renderEngine() {
    const busy = loading;
    container.querySelectorAll('#wasmLoadBtn, #wasmRunBtn, #wasmBenchBtn, #wasmWorkerBtn').forEach((b) => { b.disabled = busy; });
    container.querySelector('#wasmLoadBtn').disabled = busy || Boolean(engine);
    container.querySelector('#wasmReleaseBtn').disabled = busy || !engine;
    container.querySelector('#wasmWorkerBtn').disabled = busy || !engine || !engine.wasmUrl;
    container.querySelector('#wasmWorkerBtn').title = !engine ? 'Load WASM first' : (!engine.wasmUrl ? 'WASM engine is not a fetched module' : 'Run the WASM core inside a Web Worker');
    if (loading) { statusEl.textContent = 'WASM module: loading lazily…'; return; }
    if (!engine) {
      statusEl.textContent = 'WASM module: not loaded (lazy)' + (lastError ? ' — ' + lastError : '');
      engineInfoEl.replaceChildren(row('State', 'released / not loaded'), row('Last error', lastError || 'none'));
      return;
    }
    if (engine.wasm) {
      statusEl.textContent = 'WASM module: loaded (' + engine.mode + ', ' + engine.module + ', ' + engine.bytes + ' bytes, init ' + engine.initMs + ' ms)';
      engineInfoEl.replaceChildren(
        row('State', 'loaded'), row('Engine mode', 'WebAssembly (Rust core)'),
        row('Module file', engine.module || 'hz-core.wasm'), row('Module bytes', String(engine.bytes || '—')),
        row('Module SIMD flag', engine.moduleFeatures && engine.moduleFeatures.simd ? 'yes' : 'no'),
        row('Init time', (engine.initMs != null ? engine.initMs : '—') + ' ms'),
        row('Load request time', loadMs != null ? loadMs + ' ms' : '—'),
        row('Disposal', 'Releases instance references and refuses further calls')
      );
      noteEl.textContent = 'The WASM module is ordinary user-space computation (CRC-32, FNV-1a, byte sum). No syscalls, no kernel access. Loaded lazily on demand; release it to free memory.';
    } else {
      statusEl.textContent = 'JS fallback active — ' + (engine.reason || 'WebAssembly unavailable');
      engineInfoEl.replaceChildren(
        row('State', 'loaded'), row('Engine mode', 'JavaScript fallback'), row('Reason', engine.reason || 'unavailable'),
        row('Module bytes', '—'), row('Init time', (loadMs != null ? loadMs + ' ms' : '—')),
        row('Functions', 'CRC-32, FNV-1a, byte sum (identical JS implementations)')
      );
      noteEl.textContent = 'WASM could not be used in this browser, so the identical JavaScript implementations are active. Results show the actual fallback mode; nothing is faked.';
    }
  }
  function renderTest() {
    if (!lastTest) return;
    const t = lastTest;
    testEl.innerHTML =
      '<div class="result-grid">' +
        '<div><span class="note">Input</span><strong>' + escapeHtml(t.label) + ' (' + t.bytes + ' bytes)</strong></div>' +
        '<div><span class="note">Engine</span><strong>' + escapeHtml(t.mode) + '</strong></div>' +
        '<div><span class="note">CRC-32 (engine / JS)</span><strong>' + t.crc32 + ' / ' + t.jsCrc32 + '</strong></div>' +
        '<div><span class="note">FNV-1a (engine / JS)</span><strong>' + t.fnv1a32 + ' / ' + t.jsFnv + '</strong></div>' +
        '<div><span class="note">Byte sum (engine / JS)</span><strong>' + t.sumBytes + ' / ' + t.jsSum + '</strong></div>' +
        '<div><span class="note">Match</span><strong class="' + (t.match ? 'ok-text' : 'err-text') + '">' + (t.match ? '✓ results match JavaScript' : '✗ mismatch') + '</strong></div>' +
      '</div>';
  }
  function renderBench() {
    if (!lastBench) return;
    const b = lastBench;
    benchEl.innerHTML =
      '<div class="table-wrap"><table class="table">' +
        '<thead><tr><th>Engine</th><th>Mode</th><th>Runs</th><th>Total ms</th><th>ms / run (3 ops)</th><th>Throughput</th><th>CRC-32</th></tr></thead>' +
        '<tbody>' +
          '<tr><td>Rust/WASM core</td><td>' + escapeHtml(b.wasm.mode) + '</td><td>' + b.wasm.runs + '</td><td>' + b.wasm.ms + '</td><td>' + b.wasm.msPerRun + '</td><td>' + (b.wasm.throughputMBs != null ? b.wasm.throughputMBs + ' MB/s' : '—') + '</td><td>' + b.wasm.results.crc32 + '</td></tr>' +
          '<tr><td>JavaScript fallback</td><td>' + escapeHtml(b.js.mode) + '</td><td>' + b.js.runs + '</td><td>' + b.js.ms + '</td><td>' + b.js.msPerRun + '</td><td>' + (b.js.throughputMBs != null ? b.js.throughputMBs + ' MB/s' : '—') + '</td><td>' + b.js.results.crc32 + '</td></tr>' +
        '</tbody></table></div>' +
      '<p class="note" style="margin:8px 0 0">Input: ' + b.inputBytes + ' bytes, ' + b.runs + ' measured runs after warm-up, timed with performance.now(). Speedup (JS ms / WASM ms): <strong>' + escapeHtml(b.speedup) + '</strong>. Results match: <strong>' + (b.match ? 'yes' : 'no') + '</strong>. ' + escapeHtml(b.note) + '</p>';
  }
  function renderWorker() {
    if (!lastWorker) return;
    const w = lastWorker;
    workerEl.innerHTML =
      '<div class="kv">' +
        '<div class="kv-row"><span class="kv-k">State</span><span class="kv-v ' + (w.available ? 'ok-text' : 'err-text') + '">' + escapeHtml(w.state || (w.available ? 'available' : 'unavailable')) + '</span></div>' +
        '<div class="kv-row"><span class="kv-k">Tested</span><span class="kv-v">' + (w.tested ? 'yes' : 'no') + '</span></div>' +
        '<div class="kv-row"><span class="kv-k">Worker CRC-32</span><span class="kv-v">' + (w.crc32 != null ? w.crc32 : '—') + '</span></div>' +
        '<div class="kv-row"><span class="kv-k">Worker FNV-1a</span><span class="kv-v">' + (w.fnv1a32 != null ? w.fnv1a32 : '—') + '</span></div>' +
        '<div class="kv-row"><span class="kv-k">Worker ms</span><span class="kv-v">' + (w.ms != null ? w.ms : '—') + '</span></div>' +
        '<div class="kv-row"><span class="kv-k">Reason</span><span class="kv-v">' + escapeHtml(w.reason || '—') + '</span></div>' +
      '</div>' + (w.blockedHint ? '<p class="note" style="margin:8px 0 0">' + escapeHtml(w.blockedHint) + '</p>' : '');
  }
  async function ensureEngine() {
    if (engine) return engine;
    loading = true; lastError = ''; renderEngine();
    const started = performance.now();
    try {
      const next = await loadWasmEngine();
      loadMs = Math.round((performance.now() - started) * 10) / 10;
      engine = next;
      if (!engine.wasm) ctx.toast('WASM unavailable; using JavaScript fallback: ' + engine.reason, 'warn');
      else ctx.toast('WASM core loaded lazily (' + engine.module + ', ' + engine.initMs + ' ms init)', 'ok');
    } catch (error) {
      lastError = error && error.message ? error.message : String(error);
      engine = createJsFallback(lastError);
      loadMs = Math.round((performance.now() - started) * 10) / 10;
      ctx.toast('WASM load error; JavaScript fallback active', 'warn');
    } finally { loading = false; renderEngine(); }
    return engine;
  }
  async function loadAction() {
    if (engine) { ctx.toast('WASM engine is already loaded. Release it first to reload.', 'warn'); return; }
    await ensureEngine();
  }
  async function runTest() {
    const eng = await ensureEngine();
    if (!eng) return;
    const input = makeBenchmarkInput(128 * 1024, 'HZ OS lazy WASM test');
    try {
      const crc32 = eng.crc32(input) >>> 0, fnv1a32 = eng.fnv1a32(input) >>> 0, sumBytes = eng.sumBytes(input) >>> 0;
      const jsCrc = crc32Js(input), jsFnv = fnv1a32Js(input), jsSum = sumBytesJs(input);
      const match = crc32 === jsCrc && fnv1a32 === jsFnv && sumBytes === jsSum;
      lastTest = { label: 'HZ OS lazy WASM test', bytes: input.length, mode: eng.wasm ? 'WASM (' + eng.module + ')' : 'JS fallback (' + (eng.reason || 'unavailable') + ')', crc32, fnv1a32, sumBytes, jsCrc32: jsCrc, jsFnv, jsSum, match };
      renderTest();
      ctx.toast(match ? 'WASM/JS test results match' : 'WASM/JS results mismatch', match ? 'ok' : 'err');
    } catch (error) { ctx.toast('Test failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
  }
  async function runBench() {
    const eng = await ensureEngine();
    if (!eng) return;
    const size = Number(sizeSelect.value) || 524288;
    const iterations = 5;
    const input = makeBenchmarkInput(size, 'HZ OS benchmark input');
    try {
      const jsEngine = createJsFallback('JavaScript fallback for comparison');
      const wasmRes = benchmarkEngine(eng, input, iterations);
      const jsRes = benchmarkEngine(jsEngine, input, iterations);
      const match = wasmRes.results.crc32 === jsRes.results.crc32 && wasmRes.results.fnv1a32 === jsRes.results.fnv1a32 && wasmRes.results.sumBytes === jsRes.results.sumBytes;
      let speedup;
      if (!eng.wasm) speedup = 'n/a (WASM engine not active; JS fallback measured against JS)';
      else if (wasmRes.ms > 0 && jsRes.ms > 0) speedup = Math.round((jsRes.ms / wasmRes.ms) * 100) / 100 + 'x';
      else speedup = 'n/a (timer resolution)';
      lastBench = { wasm: wasmRes, js: jsRes, inputBytes: input.length, runs: iterations, speedup, match, note: eng.wasm ? 'One sample in this browser tab; CPU frequency, scheduling and shared load can vary, so treat a single run as an indication, not a guaranteed speedup.' : 'The WASM engine is not active; the JS fallback was timed twice for reference.' };
      renderBench();
      ctx.toast(eng.wasm ? 'Benchmark complete (measured in this tab)' : 'JS fallback benchmark complete', 'ok');
    } catch (error) { ctx.toast('Benchmark failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
  }
  async function runWorker() {
    if (!engine) { ctx.toast('Load WASM first', 'warn'); return; }
    if (!engine.wasmUrl) { ctx.toast('Worker test needs the WASM file loaded over HTTP(S)', 'warn'); return; }
    const input = makeBenchmarkInput(64 * 1024, 'HZ OS worker test');
    const expectedCrc = engine.crc32(input) >>> 0;
    workerEl.innerHTML = '<span class="note">Running WASM core in a Web Worker…</span>';
    const res = await testWasmInWorker(engine.wasmUrl, expectedCrc, input, 6000);
    lastWorker = { ...res, blockedHint: !res.available ? 'If the worker was blocked, the page may lack Worker permissions or the WASM file may not be reachable by the worker. The main-thread WASM test remains valid.' : '' };
    renderWorker();
    ctx.toast(res.available ? 'WASM worker test passed' : 'WASM worker unavailable: ' + (res.reason || res.state), res.available ? 'ok' : 'warn');
  }
  function release() {
    if (!engine) { ctx.toast('WASM engine is not loaded', 'warn'); return; }
    try { engine.dispose(); } catch {}
    engine = null; lastError = '';
    ctx.toast('WASM engine released; next action will lazy-load it again', 'ok');
    renderEngine();
  }
  container.querySelector('#wasmLoadBtn').addEventListener('click', loadAction);
  container.querySelector('#wasmRunBtn').addEventListener('click', runTest);
  container.querySelector('#wasmBenchBtn').addEventListener('click', runBench);
  container.querySelector('#wasmWorkerBtn').addEventListener('click', runWorker);
  container.querySelector('#wasmPoolBtn').addEventListener('click', async () => {
    poolEl.innerHTML = '<span class="note">Running worker pool…</span>';
    try {
      const input = makeBenchmarkInput(1024 * 1024);
      const result = await runWorkerPool(input);
      poolEl.innerHTML =
        '<div class="result-grid">' +
          '<div><span class="note">Threads</span><strong>' + result.threads + '</strong></div>' +
          '<div><span class="note">Bytes</span><strong>' + result.bytes + '</strong></div>' +
          '<div><span class="note">Shared memory</span><strong>' + (result.shared ? 'SharedArrayBuffer' : 'transferred buffers') + '</strong></div>' +
          '<div><span class="note">Total</span><strong>' + result.total + '</strong></div>' +
          '<div><span class="note">Time</span><strong>' + result.elapsedMs.toFixed(2) + ' ms</strong></div>' +
        '</div>';
    } catch (error) {
      poolEl.innerHTML = '<span class="err-text">' + escapeHtml(error && error.message ? error.message : String(error)) + '</span>';
    }
  });
  container.querySelector('#wasmReleaseBtn').addEventListener('click', release);

  renderFeatures(); renderEngine(); renderTest(); renderBench(); renderWorker();
  return () => { if (engine) { try { engine.dispose(); } catch {} engine = null; } };
}
