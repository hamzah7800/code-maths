/* HZ OS 0.1 worker pool: runs byte-sum tasks across Web Workers.
 * Each worker tries to load the Rust WASM core and use its sum_bytes function.
 * It falls back to JavaScript if WASM cannot be loaded. */
export function detectPoolSupport() {
  return {
    worker: typeof Worker === 'function',
    sharedArrayBuffer: typeof SharedArrayBuffer === 'function',
    crossOriginIsolated: typeof crossOriginIsolated === 'boolean' ? crossOriginIsolated : false
  };
}

const wasmUrlDefault = '/games/hz-os/assets/hz-core.wasm';

const workerSource = `
let wasmExports = null;
async function loadWasm(url) {
  if (wasmExports) return wasmExports;
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error('WASM HTTP ' + response.status);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
  wasmExports = instance.exports;
  return wasmExports;
}
self.onmessage = async (event) => {
  const data = event.data || {};
  const buffer = data.buffer;
  const start = data.start || 0;
  const end = data.end || 0;
  const length = Math.max(0, end - start);
  try {
    const ex = await loadWasm(data.wasmUrl || '${wasmUrlDefault}');
    if (typeof ex.sum_bytes !== 'function' || typeof ex.alloc !== 'function') throw new Error('bad wasm exports');
    const ptr = ex.alloc(Math.max(1, length));
    try {
      if (length) new Uint8Array(ex.memory.buffer).set(new Uint8Array(buffer, start, length), ptr);
      const sum = Number(ex.sum_bytes(ptr, length)) >>> 0;
      self.postMessage({ start, end, sum, wasm: true });
    } finally {
      try { ex.dealloc(ptr, Math.max(1, length)); } catch {}
    }
  } catch (error) {
    const view = new Uint8Array(buffer, start, length);
    let sum = 0;
    for (let i = 0; i < view.length; i += 1) sum = (sum + view[i]) >>> 0;
    self.postMessage({ start, end, sum, wasm: false, error: String(error && error.message ? error.message : error) });
  }
};
`;

function makeWorkerUrl() {
  const blob = new Blob([workerSource], { type: 'text/javascript' });
  return URL.createObjectURL(blob);
}

export async function runWorkerPool(inputBytes, size = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4))), wasmUrl = wasmUrlDefault) {
  const support = detectPoolSupport();
  if (!support.worker) throw new Error('Web Workers are not available in this browser.');
  const n = inputBytes.byteLength || inputBytes.length || 0;
  const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  const useShared = support.sharedArrayBuffer && support.crossOriginIsolated;
  const buffer = useShared ? new SharedArrayBuffer(n) : new ArrayBuffer(n);
  new Uint8Array(buffer).set(bytes);
  const url = makeWorkerUrl();
  const workers = Array.from({ length: size }, () => new Worker(url));
  try {
    const chunk = Math.ceil(n / size) || 1;
    const tasks = workers.map((worker, index) => new Promise((resolve, reject) => {
      const start = index * chunk;
      const end = Math.min(n, start + chunk);
      if (start >= end && n > 0) { resolve({ start, end, sum: 0, wasm: true }); return; }
      if (n === 0) { resolve({ start: 0, end: 0, sum: 0, wasm: true }); return; }
      worker.onmessage = (event) => resolve(event.data);
      worker.onerror = (event) => reject(new Error((event && event.message) || 'Worker failed'));
      worker.postMessage({ buffer, start, end, wasmUrl });
    }));
    const t0 = performance.now();
    const results = await Promise.all(tasks);
    const elapsed = performance.now() - t0;
    let total = 0;
    let usedWasm = true;
    for (const result of results) {
      total = (total + (result.sum || 0)) >>> 0;
      if (!result.wasm) usedWasm = false;
    }
    return { threads: size, bytes: n, shared: useShared, total, elapsedMs: elapsed, usedWasm, results };
  } finally {
    for (const worker of workers) worker.terminate();
    URL.revokeObjectURL(url);
  }
}
