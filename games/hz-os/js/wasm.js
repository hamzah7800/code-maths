/* HZ OS 0.1 lazy WebAssembly module loader + JavaScript fallbacks.
 *
 * The WASM module performs normal user-space checksum/byte computation only. It has no
 * syscalls and no kernel access. Nothing here is loaded at startup; the WASM Lab calls
 * loadWasmEngine() on demand and can release the instance again. */
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
const encoder = new TextEncoder();

export function detectWasmFeatures() {
  const hasWasm = typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function';
  let simd = false;
  if (hasWasm && typeof WebAssembly.validate === 'function') {
    try { simd = WebAssembly.validate(SIMD_PROBE); } catch { simd = false; }
  }
  const sharedArrayBuffer = typeof SharedArrayBuffer === 'function';
  const crossOriginIsolated = typeof globalThis.crossOriginIsolated === 'boolean' ? globalThis.crossOriginIsolated : false;
  return {
    webAssembly: hasWasm,
    simd,
    sharedArrayBuffer,
    crossOriginIsolated,
    threads: Boolean(hasWasm && sharedArrayBuffer && crossOriginIsolated),
    worker: typeof Worker === 'function'
  };
}

export function crc32Js(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < data.length; i += 1) {
    crc ^= data[i];
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

export function fnv1a32Js(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  let hash = 0x811C9DC5;
  for (let i = 0; i < data.length; i += 1) {
    hash ^= data[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function sumBytesJs(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) sum = (sum + data[i]) >>> 0;
  return sum >>> 0;
}

function callWasmHash(instance, fnName, bytes) {
  const ex = instance.exports;
  const ptr = ex.alloc(Math.max(1, bytes.length));
  try {
    const view = new Uint8Array(ex.memory.buffer);
    if (bytes.length) view.set(bytes, 0 + ptr);
    return Number(ex[fnName](ptr, bytes.length)) >>> 0;
  } finally {
    try { ex.dealloc(ptr, Math.max(1, bytes.length)); } catch {}
  }
}

export function createJsFallback(reason = 'JavaScript fallback') {
  return {
    mode: 'js-fallback',
    module: null,
    wasm: false,
    reason,
    features: detectWasmFeatures(),
    crc32: (bytes) => crc32Js(bytes),
    fnv1a32: (bytes) => fnv1a32Js(bytes),
    sumBytes: (bytes) => sumBytesJs(bytes),
    dispose() {}
  };
}

export async function instantiateWasmFromBytes(source, fileName = 'hz-core.wasm') {
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(source);
  const started = performance.now();
  const sharedMemory = (typeof SharedArrayBuffer === 'function' && (typeof crossOriginIsolated === 'undefined' || crossOriginIsolated))
    ? new WebAssembly.Memory({ initial: 1, maximum: 32, shared: true })
    : null;
  const imports = sharedMemory ? { env: { memory: sharedMemory } } : {};
  const { instance } = await WebAssembly.instantiate(bytes, imports);
  const ex = instance.exports;
  const wasmMemory = ex.memory || sharedMemory;
  if (!ex || typeof ex.crc32 !== 'function' || typeof ex.fnv1a32 !== 'function' || typeof ex.alloc !== 'function') {
    throw new Error('WASM module exports do not match HZ OS core');
  }
  if (typeof ex.abi_version === 'function' && ex.abi_version() !== 1) throw new Error('Unsupported WASM ABI');
  const moduleFeatures = Number(typeof ex.engine_features === 'function' ? ex.engine_features() : 1);
  let disposed = false;
  const ensure = () => { if (disposed) throw new Error('WASM engine was released'); };
  return {
    mode: 'wasm',
    module: fileName,
    wasm: true,
    bytes: bytes.byteLength,
    initMs: Math.round((performance.now() - started) * 1000) / 1000,
    features: detectWasmFeatures(),
    moduleFeatures: { simd: Boolean(moduleFeatures & 2), atomics: Boolean(moduleFeatures & 4) },
    crc32: (data) => { ensure(); return callWasmHash(instance, 'crc32', data); },
    fnv1a32: (data) => { ensure(); return callWasmHash(instance, 'fnv1a32', data); },
    sumBytes: (data) => { ensure(); return callWasmHash(instance, 'sum_bytes', data); },
    dispose() { disposed = true; }
  };
}

export async function loadWasmEngine(options = {}) {
  const features = options.features || detectWasmFeatures();
  if (!features.webAssembly) return createJsFallback('WebAssembly is not available in this browser');
  try {
    if (options.bytes) return await instantiateWasmFromBytes(options.bytes, options.fileName || 'hz-core.wasm');
    const fetchImpl = options.fetchImpl || fetch.bind(globalThis);
    const base = options.baseUrl || new URL('../assets/', import.meta.url).href;
    const fileName = (!options.forceScalar && features.simd) ? 'hz-core-simd.wasm' : 'hz-core.wasm';
    const url = new URL(fileName, base).href;
    const res = await fetchImpl(url, { cache: 'no-store' });
    if (!res.ok) return createJsFallback('WASM fetch failed with HTTP ' + res.status);
    const engine = await instantiateWasmFromBytes(new Uint8Array(await res.arrayBuffer()), fileName);
    engine.wasmUrl = url;
    return engine;
  } catch (error) {
    return createJsFallback('WASM load failed: ' + (error && error.message ? error.message : String(error)));
  }
}

export function makeBenchmarkInput(sizeBytes = 512 * 1024, label = 'HZ OS') {
  const target = Math.max(64, Math.min(4 * 1024 * 1024, Number(sizeBytes) || 512 * 1024));
  const seed = encoder.encode(label + ' | lazy WASM computation benchmark | 0123456789abcdef\n');
  const out = new Uint8Array(target);
  for (let i = 0; i < target; i += 1) out[i] = seed[i % seed.length] ^ ((i * 31) & 0xff);
  return out;
}

export function benchmarkEngine(engine, bytes, iterations = 3) {
  if (!engine) throw new Error('Engine required');
  const runs = Math.max(1, Math.min(30, Number(iterations) || 3));
  // Warm-up.
  const warm = { crc: engine.crc32(bytes), fnv: engine.fnv1a32(bytes), sum: engine.sumBytes(bytes) };
  const started = performance.now();
  let crc = warm.crc, fnv = warm.fnv, sum = warm.sum;
  for (let i = 0; i < runs; i += 1) {
    crc = engine.crc32(bytes);
    fnv = engine.fnv1a32(bytes);
    sum = engine.sumBytes(bytes);
  }
  const ms = performance.now() - started;
  const totalBytes = bytes.length * runs * 3;
  return {
    mode: engine.mode,
    runs,
    iterations: runs,
    bytesPerRun: bytes.length,
    ms: Math.round(ms * 1000) / 1000,
    msPerRun: Math.round((ms / runs) * 1000) / 1000,
    throughputMBs: ms > 0 ? Math.round((totalBytes / (1024 * 1024)) / (ms / 1000) * 10) / 10 : null,
    results: { crc32: crc >>> 0, fnv1a32: fnv >>> 0, sumBytes: sum >>> 0 }
  };
}

export function testWasmInWorker(wasmUrl, expectedCrc, inputBytes, timeoutMs = 5000) {
  if (typeof Worker !== 'function') return Promise.resolve({ tested: false, available: false, state: 'unavailable', reason: 'Worker API is unavailable in this browser' });
  return new Promise((resolve) => {
    let worker = null;
    let blobUrl = '';
    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (worker) worker.terminate(); } catch {}
      try { if (blobUrl) URL.revokeObjectURL(blobUrl); } catch {}
      resolve(result);
    };
    try {
      const source = `
        self.onmessage = async (event) => {
          try {
            const { url, input } = event.data;
            const res = await fetch(url, { cache: 'no-store' });
            if (!res.ok) throw new Error('WASM HTTP ' + res.status);
            const { instance } = await WebAssembly.instantiate(await res.arrayBuffer(), {});
            const ex = instance.exports;
            const bytes = new Uint8Array(input);
            const ptr = ex.alloc(Math.max(1, bytes.length));
            new Uint8Array(ex.memory.buffer).set(bytes, ptr);
            const start = performance.now();
            const crc = Number(ex.crc32(ptr, bytes.length)) >>> 0;
            const fnv = Number(ex.fnv1a32(ptr, bytes.length)) >>> 0;
            const ms = performance.now() - start;
            ex.dealloc(ptr, Math.max(1, bytes.length));
            self.postMessage({ ok: true, crc32: crc, fnv1a32: fnv, ms: ms, features: ex.engine_features ? ex.engine_features() : 0 });
          } catch (error) {
            self.postMessage({ ok: false, error: String(error && error.message ? error.message : error) });
          }
        };`;
      blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      worker = new Worker(blobUrl);
      timer = setTimeout(() => finish({ tested: true, available: false, state: 'blocked by browser', reason: 'WASM worker timed out' }), timeoutMs);
      worker.onmessage = (event) => {
        const d = event.data || {};
        const ok = Boolean(d.ok && (d.crc32 >>> 0) === (expectedCrc >>> 0));
        finish({ tested: true, available: ok, state: ok ? 'available' : 'failed', crc32: d.crc32 >>> 0, fnv1a32: d.fnv1a32 >>> 0, ms: typeof d.ms === 'number' ? Math.round(d.ms * 1000) / 1000 : null, features: d.features || 0, reason: ok ? '' : (d.error || 'Worker result did not match main-thread CRC-32') });
      };
      worker.onerror = (event) => finish({ tested: true, available: false, state: 'blocked by browser', reason: (event && event.message) || 'Worker error (possibly blocked by page policy)' });
      worker.postMessage({ url: wasmUrl, input: Array.from(inputBytes.slice(0, 65536)) });
    } catch (error) {
      finish({ tested: true, available: false, state: 'blocked by browser', reason: error && error.message ? error.message : String(error) });
    }
  });
}
