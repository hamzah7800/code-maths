import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import handler from '../netlify/functions/web.mjs';
import { buildTransportStatus, TRANSPORT_RESEARCH } from '../proxy-lib/transport-status.mjs';
import {
  ENGINE_META,
  detectWasmFeatures,
  instantiateEngineFromBytes,
  createJsFallbackEngine,
  loadRewriterEngine,
  runSelfTest,
  rewriteHtmlRootUrlsJs,
  rewriteCssRootUrlsJs,
  HTML_BENCHMARK_FIXTURE,
  CSS_BENCHMARK_FIXTURE
} from '../proxy/rewriter-engine.js';
import { runGpuDiagnostics, GPU_DIAGNOSTICS_VERSION } from '../proxy/gpu-diagnostics.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://upstream.example';

// 1. Backend health/version + honest transport/engine metadata (no fake Wisp/Epoxy/Libcurl).
const healthRes = await handler(
  new Request('https://koma-reader-hz.netlify.app/api/web?health=1', { headers: { Origin: 'https://koma-reader-hz.netlify.app' } }),
  { ip: '127.0.0.99' }
);
assert.equal(healthRes.status, 200);
const health = await healthRes.json();
assert.equal(health.ok, true);
assert.equal(health.version, '13.6', 'health reports Web Proxy 13.6');
assert.equal(health.features.experimentalWasmRewriter, true);
assert.equal(health.features.webglDiagnostics, true);
assert.equal(health.features.wispV2, false);
assert.equal(health.features.epoxyTransport, false);
assert.equal(health.features.libcurlTransport, false);
assert.equal(health.features.scramjetEngine, false);
assert.equal(health.transports.http.operational, true, 'HTTP remains the operational transport');
assert.equal(health.transports.http.serverlessCompatible, true);
assert.equal(health.transports.wisp.operational, false, 'Wisp is not operational without a real backend');
assert.equal(health.transports.wisp.configured, false);
assert.equal(health.transports.wisp.state, 'unsupported by deployment');
assert.equal(health.transports.epoxy.operational, false);
assert.equal(health.transports.libcurl.operational, false);
assert.equal(health.transports.epoxy.requires, 'wisp-v2');
assert.equal(health.transports.libcurl.requires, 'wisp-v2');
assert.equal(typeof health.transports.wisp.note, 'string');
assert.equal(/^wss?:\/\//i.test(String(health.realtime && health.realtime.endpoint || '')), false, 'no fake Wisp endpoint is exposed');
assert.equal(health.rewriteEngine.production.id, 'stable-js');
assert.equal(health.rewriteEngine.production.operational, true);
assert.equal(health.rewriteEngine.experimental.loadedByDefault, false);
assert.equal(health.rewriteEngine.experimental.jsFallback, true);
assert.equal(health.rewriteEngine.experimental.operational, false);
assert.equal(health.rewriteEngine.scramjet.adopted, false);
assert.ok(Array.isArray(health.transportResearch) && health.transportResearch.length >= 6);
assert.ok(health.transportResearch.some((item) => item.name === 'Scramjet' && item.licence === 'AGPL-3.0-only'));
assert.ok(health.transportResearch.some((item) => item.name === 'lol-html' && item.licence === 'BSD-3-Clause'));
assert.ok(health.transportResearch.some((item) => item.name === 'Oxc' && item.licence === 'MIT'));

const directStatus = buildTransportStatus();
assert.equal(directStatus.transports.http.operational, true);
assert.equal(directStatus.transports.wisp.operational, false);
assert.equal(directStatus.rewriteEngine.experimental.loadedByDefault, false);
assert.ok(TRANSPORT_RESEARCH.some((item) => item.name === 'Ultraviolet' && item.decision === 'not-adopted'));
for (const item of TRANSPORT_RESEARCH) {
  assert.equal(item.decision === 'not-adopted' || item.decision === 'not-bundled' || item.decision === 'documented-not-deployed' || item.decision === 'reference-only', true, item.name + ' has an explicit non-production decision');
}

// 2. Real Rust/WASM kernels: ABI, exports, scalar and SIMD builds, fixture equality with JS fallback.
const wasmFeatures = detectWasmFeatures();
assert.equal(wasmFeatures.webAssembly, true, 'Node supports WebAssembly');
assert.equal(wasmFeatures.threads, false, 'threads require SharedArrayBuffer + cross-origin isolation; not claimed here');

const scalarBytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'proxy/rewriter-core.wasm')));
const simdBytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'proxy/rewriter-core-simd.wasm')));
assert.ok(scalarBytes.length > 1000 && scalarBytes.length < 200000, 'scalar WASM module is small');
assert.ok(simdBytes.length > 1000 && simdBytes.length < 200000, 'SIMD WASM module is small');
assert.equal(new TextDecoder().decode(scalarBytes.slice(0, 4)), '\0asm', 'scalar file is a WASM binary');
assert.equal(new TextDecoder().decode(simdBytes.slice(0, 4)), '\0asm', 'SIMD file is a WASM binary');

const scalar = await instantiateEngineFromBytes(scalarBytes, { fileName: 'rewriter-core.wasm' });
const simd = await instantiateEngineFromBytes(simdBytes, { fileName: 'rewriter-core-simd.wasm' });
assert.equal(scalar.mode, 'wasm');
assert.equal(scalar.abi, 1);
assert.equal(scalar.moduleFeatures.simd, false);
assert.equal(scalar.moduleFeatures.atomics, false);
assert.equal(simd.mode, 'wasm');
assert.equal(simd.moduleFeatures.simd, true);
assert.equal(ENGINE_META.productionEngine, 'stable-js-13.3');
assert.equal(ENGINE_META.components.javascript.wasm, false);

// Edge fixtures: comments, raw text, malformed markup, unquoted attrs, protocol-relative and
// absolute URLs must stay untouched, CSS comments/quotes/data URLs must stay intact.
const htmlEdge = '<a href="/x">x</a><img src=/y.png alt=z><img srcset="a.png 1x" data="/data"><form action=\'/go\'><a href="//cdn.example/x">c</a><a href="https://abs.example/">a</a><!-- <a href="/no"> --><script>const a = "<a href=\\"/no\\">"</script><style>.a{background:url(/style.png)}</style><div data-x="1" href="/q"><a href=/unquoted>u</a><a href="/unterminated"';
const cssEdge = '/* url(/no.png) */ .a{background:url(/a.png)} .b{background:url("/b.png")} .c{background:url(\'/c.png\')} .d{background:url( //cdn.example/x)} .e{background:url(data:image/png;base64,AAAA)} .f{background:url(https://abs.example/x)} .g{background:URL( /spaced.png )}';
for (const engine of [scalar, simd]) {
  assert.equal(engine.rewriteHtmlRootUrls(htmlEdge, ORIGIN), rewriteHtmlRootUrlsJs(htmlEdge, ORIGIN), engine.module + ' HTML output matches JS fallback');
  assert.equal(engine.rewriteCssRootUrls(cssEdge, ORIGIN), rewriteCssRootUrlsJs(cssEdge, ORIGIN), engine.module + ' CSS output matches JS fallback');
  assert.equal(engine.rewriteHtmlRootUrls(HTML_BENCHMARK_FIXTURE, ORIGIN), rewriteHtmlRootUrlsJs(HTML_BENCHMARK_FIXTURE, ORIGIN));
  assert.equal(engine.rewriteCssRootUrls(CSS_BENCHMARK_FIXTURE, ORIGIN), rewriteCssRootUrlsJs(CSS_BENCHMARK_FIXTURE, ORIGIN));
  assert.equal(engine.rewriteHtmlRootUrls('', ORIGIN), '');
  assert.equal(engine.rewriteCssRootUrls('', ORIGIN), '');
  assert.ok(engine.rewriteHtmlRootUrls('<a href="/x">', 'https://proxy.example').includes('href="https://proxy.example/x"'));
}
assert.ok(rewriteHtmlRootUrlsJs(htmlEdge, ORIGIN).includes('href="https://upstream.example/x"'));
assert.ok(rewriteHtmlRootUrlsJs(htmlEdge, ORIGIN).includes('src=https://upstream.example/y.png'));
assert.ok(rewriteHtmlRootUrlsJs(htmlEdge, ORIGIN).includes('href="//cdn.example/x"'), 'protocol-relative URLs are not changed by the kernel');
assert.ok(rewriteHtmlRootUrlsJs(htmlEdge, ORIGIN).includes('href="/no"'), 'HTML comments are copied unchanged');
assert.ok(rewriteCssRootUrlsJs(cssEdge, ORIGIN).includes('url(/no.png)'), 'CSS comments are copied unchanged');
assert.ok(rewriteCssRootUrlsJs(cssEdge, ORIGIN).includes('url("https://upstream.example/b.png")'));
assert.ok(rewriteCssRootUrlsJs(cssEdge, ORIGIN).includes('url( //cdn.example/x)'), 'protocol-relative CSS URL is unchanged');

// JS fallback engine works with identical output and is chosen when WASM is unavailable.
const fallback = createJsFallbackEngine('test fallback');
assert.equal(fallback.wasm, false);
assert.equal(fallback.rewriteHtmlRootUrls(HTML_BENCHMARK_FIXTURE, ORIGIN), rewriteHtmlRootUrlsJs(HTML_BENCHMARK_FIXTURE, ORIGIN));
assert.equal(fallback.rewriteCssRootUrls(CSS_BENCHMARK_FIXTURE, ORIGIN), rewriteCssRootUrlsJs(CSS_BENCHMARK_FIXTURE, ORIGIN));

const failedLoad = await loadRewriterEngine({
  noCache: true,
  fetchImpl: async () => new Response('missing', { status: 404 }),
  features: { ...wasmFeatures, webAssembly: true, simd: false }
});
assert.equal(failedLoad.mode, 'js-fallback');
assert.equal(failedLoad.wasm, false);
assert.match(failedLoad.reason, /HTTP 404/);
assert.equal(failedLoad.rewriteHtmlRootUrls(HTML_BENCHMARK_FIXTURE, ORIGIN), rewriteHtmlRootUrlsJs(HTML_BENCHMARK_FIXTURE, ORIGIN));

const noWasm = await loadRewriterEngine({ noCache: true, features: { ...wasmFeatures, webAssembly: false } });
assert.equal(noWasm.mode, 'js-fallback');
assert.match(noWasm.reason, /WebAssembly is unavailable/);

// 3. Lazy load path: bytes option instantiates without fetching at module import time.
const lazyEngine = await loadRewriterEngine({ noCache: true, bytes: scalarBytes, fileName: 'rewriter-core.wasm' });
assert.equal(lazyEngine.mode, 'wasm');

// 4. Self-test/benchmark reports real measurements for WASM and JS fallback, with no fake worker.
const selfWasm = await runSelfTest({ engine: scalar, iterations: 30, testWorker: false, origin: ORIGIN });
assert.equal(selfWasm.ok, true);
assert.equal(selfWasm.wasm, true);
assert.equal(selfWasm.fixtures.htmlMatch, true);
assert.equal(selfWasm.fixtures.cssMatch, true);
assert.ok(selfWasm.benchmark.iterations === 30);
assert.ok(selfWasm.benchmark.inputBytes > 0);
assert.ok(selfWasm.benchmark.engineMs > 0);
assert.ok(selfWasm.benchmark.jsMs > 0);
assert.ok(typeof selfWasm.benchmark.measuredSpeedup === 'number' && selfWasm.benchmark.measuredSpeedup > 0);
assert.match(selfWasm.benchmark.note, /production rewriting engine/);
const selfFallback = await runSelfTest({ engine: fallback, iterations: 10, testWorker: false, origin: ORIGIN });
assert.equal(selfFallback.ok, true);
assert.equal(selfFallback.wasm, false);
assert.equal(selfFallback.benchmark.measuredSpeedup, null, 'fallback does not claim a WASM speedup');
assert.equal(selfFallback.benchmark.wasmRuns, 0);

// 5. GPU diagnostics module degrades honestly in Node (no document/canvas) and never fakes availability.
assert.equal(GPU_DIAGNOSTICS_VERSION, '1.0.0');
const nodeGpu = await runGpuDiagnostics();
assert.equal(nodeGpu.tested, true);
assert.equal(nodeGpu.ok, false, 'Node has no canvas/WebGL so the report must not pass');
assert.notEqual(nodeGpu.summary.webgl1, 'available');
assert.notEqual(nodeGpu.summary.webgl2, 'available');
assert.equal(nodeGpu.summary.canvas2d, 'unavailable');
assert.match(nodeGpu.notes.join(' '), /no driver strings are spoofed/);
assert.match(nodeGpu.notes.join(' '), /not a network transport/);

console.log('Web Proxy 13.6 WASM/graphics/transport tests passed: real scalar+SIMD Rust/WASM kernels match JS fallback on edge fixtures, lazy load + JS fallback work, health reports honest HTTP-only transport status with no Wisp/Epoxy/Libcurl/Scramjet claims, and GPU diagnostics reports honest unavailable states without a browser.');
