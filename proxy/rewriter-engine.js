/*
 * Web Proxy 13.6 experimental WebAssembly rewriter engine.
 *
 * This module is lazy-loaded by diagnostics only. It is NOT the production server rewriter:
 * the stable 13.3 JavaScript rewriter in netlify/functions/web.mjs remains the production
 * engine for every proxied response. This experimental engine provides a small, measurable
 * Rust/WASM URL-absolutization kernel (HTML attributes and CSS url()) plus an identical
 * JavaScript fallback. It does not fetch, resolve DNS, execute scripts, or bypass any
 * security check.
 */
export const ENGINE_META = Object.freeze({
  name: 'hz-proxy-rewriter',
  version: '1.0.0',
  abi: 1,
  productionEngine: 'stable-js-13.3',
  components: {
    html: { wasm: 'rewrite_html_root_urls', fallback: 'rewriteHtmlRootUrlsJs', scope: 'root-relative URL attributes outside comments/script/style' },
    css: { wasm: 'rewrite_css_root_urls', fallback: 'rewriteCssRootUrlsJs', scope: 'root-relative url(...) values outside comments' },
    url: { wasm: 'root-relative insertion into absolute origin', fallback: 'same JavaScript rule', scope: 'no protocol-relative //host or absolute URLs' },
    javascript: { wasm: false, fallback: 'stable server-side token-aware JS rewriter', scope: 'Oxc/WASM JS rewriting was not adopted; production engine remains unchanged' },
    workers: { wasm: true, fallback: 'main-thread JavaScript', scope: 'WASM worker self-check where Worker + fetch permit' },
    runtime: { featureDetection: true, fallback: 'JavaScript functions' }
  }
});

export const HTML_BENCHMARK_FIXTURE = '<!doctype html><html><head><title>Fixture</title><link rel="stylesheet" href="/app.css"><script src="/app.js"></script><style>.hero{background:url(/hero.png)}</style></head><body><a href="/about">About</a><img src="/logo.png" alt="/not-an-attr"><img src="//cdn.example/x.png"><a href="https://example.com/abs">Abs</a><!-- <a href="/comment">no</a> --><form action="/submit"><button formaction="/alt">Go</button></form><script>const x = \'<a href="/inside-script">not rewritten</a>\';</script></body></html>';
export const CSS_BENCHMARK_FIXTURE = '/* url(/comment.png) */ .a{background:url(/a.png)} .b{background:url("/b.png")} .c{background:url(\'/c.png\')} .d{background:url(//cdn.example/d.png)} .e{background:url(https://example.com/e.png)} .f{mask:url(data:image/png;base64,AAAA)}';

const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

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
    threads: Boolean(hasWasm && sharedArrayBuffer && crossOriginIsolated),
    sharedArrayBuffer,
    crossOriginIsolated,
    worker: typeof Worker === 'function',
    webgl: typeof WebGLRenderingContext === 'function',
    webgl2: typeof WebGL2RenderingContext === 'function'
  };
}

function isSpace(ch) { return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f'; }
function isNameChar(code) {
  const c = String.fromCharCode(code);
  return /[A-Za-z0-9_:\-@.]/.test(c);
}
function startsWithCi(input, at, needle) {
  if (at + needle.length > input.length) return false;
  return input.slice(at, at + needle.length).toLowerCase() === needle.toLowerCase();
}
function isUrlAttribute(name) {
  return ['href', 'src', 'action', 'poster', 'formaction', 'data', 'cite', 'background'].includes(name.toLowerCase());
}
function isRootRelativeAt(input, at) {
  return input.charAt(at) === '/' && input.charAt(at + 1) !== '/';
}

// JavaScript fallback with the same rules as the Rust kernel. This is used when WASM is
// unavailable, blocked, or disabled, and as the reference for WASM output equality tests.
export function rewriteHtmlRootUrlsJs(input, origin) {
  const src = String(input || '');
  const base = String(origin || '');
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src.charAt(i) !== '<') { out += src.charAt(i); i += 1; continue; }
    if (startsWithCi(src, i, '<!--')) {
      const start = i;
      i += 4;
      while (i + 2 < src.length && !(src.charAt(i) === '-' && src.charAt(i + 1) === '-' && src.charAt(i + 2) === '>')) i += 1;
      i = i + 2 < src.length ? i + 3 : src.length;
      out += src.slice(start, i);
      continue;
    }
    out += '<';
    i += 1;
    let tagName = '';
    while (i < src.length && /[A-Za-z0-9:\-]/.test(src.charAt(i))) {
      tagName += src.charAt(i).toLowerCase();
      out += src.charAt(i);
      i += 1;
    }
    const rawTag = tagName === 'script' || tagName === 'style';
    let closed = false;
    while (i < src.length) {
      const ch = src.charAt(i);
      if (ch === '>') { out += ch; i += 1; closed = true; break; }
      if (ch === '/' && src.charAt(i + 1) === '>') { out += '/>'; i += 2; closed = true; break; }
      if (isSpace(ch) || ch === '/') { out += ch; i += 1; continue; }
      const nameStart = i;
      while (i < src.length && isNameChar(src.charCodeAt(i))) { out += src.charAt(i); i += 1; }
      if (i === nameStart) { out += src.charAt(i); i += 1; continue; }
      const name = src.slice(nameStart, i);
      let afterName = i;
      while (afterName < src.length && isSpace(src.charAt(afterName))) afterName += 1;
      if (src.charAt(afterName) !== '=') continue;
      while (i < afterName) { out += src.charAt(i); i += 1; }
      out += '=';
      i += 1;
      while (i < src.length && isSpace(src.charAt(i))) { out += src.charAt(i); i += 1; }
      if (i >= src.length) break;
      const quote = src.charAt(i);
      const quoted = quote === '"' || quote === "'";
      if (quoted) {
        out += quote;
        i += 1;
        if (isUrlAttribute(name) && isRootRelativeAt(src, i)) out += base;
        while (i < src.length && src.charAt(i) !== quote) { out += src.charAt(i); i += 1; }
        if (i < src.length) { out += src.charAt(i); i += 1; }
      } else {
        if (isUrlAttribute(name) && isRootRelativeAt(src, i)) out += base;
        while (i < src.length && !isSpace(src.charAt(i)) && src.charAt(i) !== '>' && !(src.charAt(i) === '/' && src.charAt(i + 1) === '>')) {
          out += src.charAt(i);
          i += 1;
        }
      }
    }
    if (!closed) break;
    if (rawTag) {
      const closing = tagName === 'script' ? '</script' : '</style';
      while (i < src.length) {
        if (startsWithCi(src, i, closing)) break;
        out += src.charAt(i);
        i += 1;
      }
    }
  }
  return out;
}

export function rewriteCssRootUrlsJs(input, origin) {
  const src = String(input || '');
  const base = String(origin || '');
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src.charAt(i) === '/' && src.charAt(i + 1) === '*') {
      out += '/*';
      i += 2;
      while (i < src.length) {
        if (src.charAt(i) === '*' && src.charAt(i + 1) === '/') { out += '*/'; i += 2; break; }
        out += src.charAt(i);
        i += 1;
      }
      continue;
    }
    if (startsWithCi(src, i, 'url(')) {
      out += src.slice(i, i + 4);
      i += 4;
      while (i < src.length && isSpace(src.charAt(i))) { out += src.charAt(i); i += 1; }
      let quote = null;
      if (src.charAt(i) === '"' || src.charAt(i) === "'") { quote = src.charAt(i); out += quote; i += 1; }
      if (isRootRelativeAt(src, i)) out += base;
      while (i < src.length) {
        const ch = src.charAt(i);
        if (quote) {
          if (ch === quote) { out += ch; i += 1; break; }
        } else if (ch === ')') {
          break;
        }
        out += ch;
        i += 1;
      }
      continue;
    }
    out += src.charAt(i);
    i += 1;
  }
  return out;
}

function callWasmRewrite(instance, fnName, input, origin) {
  const ex = instance.exports;
  const inBytes = encoder.encode(String(input || ''));
  const originBytes = encoder.encode(String(origin || ''));
  let inPtr = 0;
  let originPtr = 0;
  let outPtr = 0;
  let outCap = 0;
  try {
    inPtr = ex.alloc(Math.max(1, inBytes.length));
    originPtr = ex.alloc(Math.max(1, originBytes.length));
    const memory = () => new Uint8Array(ex.memory.buffer);
    if (inBytes.length) memory().set(inBytes, inPtr);
    if (originBytes.length) memory().set(originBytes, originPtr);
    let cap = Math.max(64, inBytes.length + originBytes.length * (Math.max(4, Math.ceil(inBytes.length / 8))) + 16);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      outCap = cap;
      outPtr = ex.alloc(cap);
      const written = ex[fnName](inPtr, inBytes.length, originPtr, originBytes.length, outPtr, outCap);
      if (written >= 0) {
        const result = decoder.decode(new Uint8Array(ex.memory.buffer, outPtr, written));
        ex.dealloc(outPtr, outCap);
        outPtr = 0;
        return result;
      }
      ex.dealloc(outPtr, outCap);
      outPtr = 0;
      cap *= 2;
    }
    throw new Error('WASM rewriter output buffer overflow');
  } finally {
    if (outPtr) { try { ex.dealloc(outPtr, outCap); } catch {} }
    if (originPtr) { try { ex.dealloc(originPtr, Math.max(1, originBytes.length)); } catch {} }
    if (inPtr) { try { ex.dealloc(inPtr, Math.max(1, inBytes.length)); } catch {} }
  }
}

export function createJsFallbackEngine(reason = 'JavaScript fallback selected') {
  return {
    mode: 'js-fallback',
    wasm: false,
    module: null,
    features: detectWasmFeatures(),
    reason,
    rewriteHtmlRootUrls: rewriteHtmlRootUrlsJs,
    rewriteCssRootUrls: rewriteCssRootUrlsJs
  };
}

export function instantiateEngineFromBytes(bytes, options = {}) {
  const features = options.features || detectWasmFeatures();
  if (!features.webAssembly) return createJsFallbackEngine('WebAssembly is unavailable in this browser');
  if (!(bytes instanceof Uint8Array) && !(bytes instanceof ArrayBuffer)) throw new Error('WASM bytes are required');
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const started = nowMs();
  return WebAssembly.instantiate(source, {}).then(({ instance }) => {
    const ex = instance.exports;
    if (!ex || typeof ex.abi_version !== 'function' || typeof ex.rewrite_html_root_urls !== 'function' || typeof ex.rewrite_css_root_urls !== 'function') {
      throw new Error('WASM rewriter exports do not match ABI 1');
    }
    const abi = ex.abi_version();
    if (abi !== ENGINE_META.abi) throw new Error('Unsupported WASM rewriter ABI ' + abi);
    const engineFeatures = typeof ex.engine_features === 'function' ? ex.engine_features() : abi;
    const wasmBytes = source.byteLength;
    return {
      mode: 'wasm',
      wasm: true,
      module: options.fileName || 'rewriter-core.wasm',
      abi,
      moduleFeatures: {
        simd: Boolean(engineFeatures & 2),
        atomics: Boolean(engineFeatures & 4)
      },
      features,
      reason: '',
      wasmBytes,
      initMs: roundMs(nowMs() - started),
      rewriteHtmlRootUrls: (input, origin) => callWasmRewrite(instance, 'rewrite_html_root_urls', input, origin),
      rewriteCssRootUrls: (input, origin) => callWasmRewrite(instance, 'rewrite_css_root_urls', input, origin)
    };
  });
}

function nowMs() {
  return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}
function roundMs(n) { return Math.round(n * 1000) / 1000; }

let defaultEnginePromise = null;

export function loadRewriterEngine(options = {}) {
  if (!defaultEnginePromise || options.noCache) {
    const promise = (async () => {
      const features = options.features || detectWasmFeatures();
      if (!features.webAssembly) return createJsFallbackEngine('WebAssembly is unavailable in this browser');
      try {
        if (options.bytes) {
          return await instantiateEngineFromBytes(options.bytes, { fileName: options.fileName || 'rewriter-core.wasm', features });
        }
        const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
        if (!fetchImpl) return createJsFallbackEngine('fetch is unavailable; JavaScript fallback selected');
        const base = options.wasmBaseUrl || import.meta.url;
        const file = (!options.forceScalar && features.simd) ? 'rewriter-core-simd.wasm' : 'rewriter-core.wasm';
        const url = new URL(file, base).href;
        const started = nowMs();
        const response = await fetchImpl(url, { cache: 'no-store' });
        if (!response.ok) return createJsFallbackEngine('WASM module fetch failed with HTTP ' + response.status);
        const bytes = new Uint8Array(await response.arrayBuffer());
        const engine = await instantiateEngineFromBytes(bytes, { fileName: file, features });
        engine.fetchMs = roundMs(nowMs() - started);
        engine.wasmUrl = url;
        return engine;
      } catch (error) {
        return createJsFallbackEngine('WASM load failed: ' + (error && error.message ? error.message : String(error)));
      }
    })();
    if (!options.noCache) defaultEnginePromise = promise;
    return promise;
  }
  return defaultEnginePromise;
}

export function testWasmWorker(wasmUrl, timeoutMs = 4000) {
  if (typeof Worker !== 'function') return Promise.resolve({ tested: false, available: false, state: 'unavailable', reason: 'Worker API is unavailable in this browser' });
  return new Promise((resolve) => {
    let worker;
    let timer = null;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (worker) worker.terminate(); } catch {}
      resolve(value);
    };
    try {
      const source = `
        self.onmessage = async (event) => {
          try {
            const url = event.data && event.data.url;
            if (!url) { self.postMessage({ ok: false, error: 'missing wasm url' }); return; }
            const res = await fetch(url, { cache: 'no-store' });
            if (!res.ok) { self.postMessage({ ok: false, error: 'HTTP ' + res.status }); return; }
            const { instance } = await WebAssembly.instantiate(await res.arrayBuffer(), {});
            const ex = instance.exports;
            if (!ex || typeof ex.rewrite_css_root_urls !== 'function') { self.postMessage({ ok: false, error: 'missing exports' }); return; }
            const enc = new TextEncoder();
            const dec = new TextDecoder();
            const input = enc.encode('.a{background:url(/worker.png)}');
            const origin = enc.encode('https://worker.example');
            const inPtr = ex.alloc(input.length);
            const originPtr = ex.alloc(origin.length);
            new Uint8Array(ex.memory.buffer).set(input, inPtr);
            new Uint8Array(ex.memory.buffer).set(origin, originPtr);
            const outPtr = ex.alloc(512);
            const written = ex.rewrite_css_root_urls(inPtr, input.length, originPtr, origin.length, outPtr, 512);
            const output = written >= 0 ? dec.decode(new Uint8Array(ex.memory.buffer, outPtr, written)) : '';
            self.postMessage({ ok: written >= 0 && output === '.a{background:url(https://worker.example/worker.png)}', output, features: ex.engine_features ? ex.engine_features() : 0 });
          } catch (error) {
            self.postMessage({ ok: false, error: String(error && error.message ? error.message : error) });
          }
        };`;
      const blob = new Blob([source], { type: 'text/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      worker = new Worker(blobUrl);
      URL.revokeObjectURL(blobUrl);
      timer = setTimeout(() => finish({ tested: true, available: false, state: 'blocked by browser', reason: 'WASM worker self-check timed out' }), timeoutMs);
      worker.onmessage = (event) => {
        const data = event.data || {};
        finish({ tested: true, available: Boolean(data.ok), state: data.ok ? 'available' : 'blocked by browser', output: data.output || '', features: data.features || 0, reason: data.ok ? '' : (data.error || 'WASM worker self-check failed') });
      };
      worker.onerror = (event) => finish({ tested: true, available: false, state: 'blocked by browser', reason: (event && event.message) || 'Worker error (possibly blocked by page policy)' });
      worker.postMessage({ url: wasmUrl });
    } catch (error) {
      finish({ tested: true, available: false, state: 'blocked by browser', reason: error && error.message ? error.message : String(error) });
    }
  });
}

export async function runSelfTest(options = {}) {
  const loadStart = nowMs();
  const engine = options.engine || await loadRewriterEngine(options.engineOptions || {});
  const loadMs = roundMs(nowMs() - loadStart);
  const features = engine.features || detectWasmFeatures();
  const origin = options.origin || 'https://upstream.example';
  const htmlFixture = options.htmlFixture || HTML_BENCHMARK_FIXTURE;
  const cssFixture = options.cssFixture || CSS_BENCHMARK_FIXTURE;
  const jsHtml = rewriteHtmlRootUrlsJs(htmlFixture, origin);
  const jsCss = rewriteCssRootUrlsJs(cssFixture, origin);
  const wasmHtml = engine.rewriteHtmlRootUrls(htmlFixture, origin);
  const wasmCss = engine.rewriteCssRootUrls(cssFixture, origin);
  const htmlMatch = wasmHtml === jsHtml;
  const cssMatch = wasmCss === jsCss;

  // Warm up, then measure identical inputs for the selected engine and the JS fallback.
  const iterations = Math.max(5, Math.min(5000, Number(options.iterations) || 150));
  const benchInput = htmlFixture.repeat(Math.max(1, Math.min(20, Number(options.repeat) || 4)));
  const benchCss = cssFixture.repeat(Math.max(1, Math.min(20, Number(options.repeat) || 4)));
  function measure(fn, html, css) {
    const started = nowMs();
    let guard = 0;
    for (let i = 0; i < iterations; i += 1) {
      const h = fn.html(html, origin);
      const c = fn.css(css, origin);
      if (h.length + c.length < 0) guard += 1;
    }
    return { ms: roundMs(nowMs() - started), guard };
  }
  measure({ html: engine.rewriteHtmlRootUrls, css: engine.rewriteCssRootUrls }, benchInput, benchCss);
  measure({ html: rewriteHtmlRootUrlsJs, css: rewriteCssRootUrlsJs }, benchInput, benchCss);
  const engineTiming = measure({ html: engine.rewriteHtmlRootUrls, css: engine.rewriteCssRootUrls }, benchInput, benchCss);
  const jsTiming = measure({ html: rewriteHtmlRootUrlsJs, css: rewriteCssRootUrlsJs }, benchInput, benchCss);
  const wasmRuns = engine.wasm ? Math.max(1, iterations) : 0;
  const result = {
    engine: engine.mode,
    module: engine.module || null,
    wasm: Boolean(engine.wasm),
    reason: engine.reason || '',
    wasmBytes: engine.wasmBytes || null,
    fetchMs: engine.fetchMs != null ? engine.fetchMs : null,
    initMs: engine.initMs != null ? engine.initMs : null,
    loadMs,
    features,
    moduleFeatures: engine.moduleFeatures || null,
    fixtures: {
      htmlMatch,
      cssMatch,
      htmlLength: htmlFixture.length,
      cssLength: cssFixture.length,
      wasmOutputSample: wasmHtml.slice(0, 260),
      cssOutputSample: wasmCss.slice(0, 260)
    },
    benchmark: {
      iterations,
      inputBytes: encoder.encode(benchInput).length + encoder.encode(benchCss).length,
      wasmRuns,
      engineMs: engineTiming.ms,
      jsMs: jsTiming.ms,
      engineMsPerRun: roundMs(engineTiming.ms / iterations),
      jsMsPerRun: roundMs(jsTiming.ms / iterations),
      measuredSpeedup: engine.wasm && engineTiming.ms > 0 ? Math.round((jsTiming.ms / engineTiming.ms) * 100) / 100 : null,
      note: 'Speedup is reported only from these measured runs; the JS fallback remains the production rewriting engine.'
    },
    components: ENGINE_META.components,
    worker: null,
    checkedAt: new Date().toISOString()
  };
  if (options.testWorker !== false) {
    const wasmUrl = options.workerWasmUrl || engine.wasmUrl || null;
    if (wasmUrl) result.worker = await testWasmWorker(wasmUrl);
    else result.worker = { tested: false, available: false, state: 'not tested', reason: 'No fetched WASM URL available for worker test' };
  }
  result.ok = htmlMatch && cssMatch;
  return result;
}

if (typeof window !== 'undefined') {
  window.HZRewriterEngine = { ENGINE_META, detectWasmFeatures, loadRewriterEngine, runSelfTest, rewriteHtmlRootUrlsJs, rewriteCssRootUrlsJs };
}
