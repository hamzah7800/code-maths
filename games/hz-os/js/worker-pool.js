/* HZ OS 0.1 worker pool: runs a simple byte-sum task across multiple Web Workers.
 * Uses SharedArrayBuffer when cross-origin isolated; otherwise transfers chunk buffers. */
export function detectPoolSupport() {
  return {
    worker: typeof Worker === 'function',
    sharedArrayBuffer: typeof SharedArrayBuffer === 'function',
    crossOriginIsolated: typeof crossOriginIsolated === 'boolean' ? crossOriginIsolated : false
  };
}

const workerSource = `
self.onmessage = (event) => {
  const data = event.data || {};
  const buffer = data.buffer;
  const start = data.start || 0;
  const end = data.end || 0;
  const view = new Uint8Array(buffer, start, end - start);
  let sum = 0;
  for (let i = 0; i < view.length; i += 1) sum += view[i];
  self.postMessage({ start, end, sum });
};
`;

function makeWorkerUrl() {
  const blob = new Blob([workerSource], { type: 'text/javascript' });
  return URL.createObjectURL(blob);
}

export async function runWorkerPool(inputBytes, size = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4)))) {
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
    const chunk = Math.ceil(n / size);
    const tasks = workers.map((worker, index) => new Promise((resolve, reject) => {
      const start = index * chunk;
      const end = Math.min(n, start + chunk);
      if (start >= end) { resolve({ start, end, sum: 0 }); return; }
      worker.onmessage = (event) => resolve(event.data);
      worker.onerror = (event) => reject(new Error((event && event.message) || 'Worker failed'));
      worker.postMessage({ buffer, start, end });
    }));
    const t0 = performance.now();
    const results = await Promise.all(tasks);
    const elapsed = performance.now() - t0;
    let total = 0;
    for (const result of results) total += result.sum;
    return { threads: size, bytes: n, shared: useShared, total, elapsedMs: elapsed, results };
  } finally {
    for (const worker of workers) worker.terminate();
    URL.revokeObjectURL(url);
  }
}
