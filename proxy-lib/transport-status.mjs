/*
 * Web Proxy 13.5 transport and engine status.
 *
 * This module reports only what is actually deployed. The stable HTTP transport remains the
 * only operational upstream transport. Wisp v2, Epoxy and Libcurl need a persistent Wisp
 * WebSocket server (not available on Netlify Functions), and no Wisp backend is configured,
 * so none of them are marked available or operational. No fake endpoint is created.
 */

export const TRANSPORT_STATUS_VERSION = '1.0.0';

export const TRANSPORT_RESEARCH = Object.freeze([
  {
    name: 'Scramjet',
    packageName: '@mercuryworkshop/scramjet',
    versionEvaluated: '2.1.0',
    licence: 'AGPL-3.0-only',
    role: 'HTML/CSS/JS/URL rewriting + service worker runtime',
    decision: 'not-adopted',
    reason: 'AGPL-3.0-only production dependency (~6.3 MB unpacked) with service-worker/site-origin requirements; the stable 13.3 server rewriter remains the production engine and no compatibility advantage was measured on the Netlify Functions deployment.'
  },
  {
    name: 'Proxy Transports',
    packageName: '@mercuryworkshop/proxy-transports',
    versionEvaluated: '1.0.2',
    licence: 'MIT',
    role: 'transport abstraction',
    decision: 'not-bundled',
    reason: 'Transport abstraction is implemented locally in this module; no extra dependency is needed while HTTP is the only operational transport.'
  },
  {
    name: 'Epoxy Transport',
    packageName: '@mercuryworkshop/epoxy-transport',
    versionEvaluated: '3.0.2',
    licence: 'AGPL-3.0-only',
    role: 'browser-side WASM TLS over Wisp',
    decision: 'not-bundled',
    reason: 'Requires a configured persistent Wisp v2 WebSocket backend (and epoxy-tls); Netlify Functions cannot accept those upgrades, no backend is configured, and no paid infrastructure was added.'
  },
  {
    name: 'Libcurl Transport',
    packageName: '@mercuryworkshop/libcurl-transport',
    versionEvaluated: '2.0.6',
    licence: 'AGPL-3.0-only',
    role: 'libcurl.js WASM transport over Wisp',
    decision: 'not-bundled',
    reason: 'Requires a configured persistent Wisp backend; WASM does not remove browser restrictions and no measured benefit over the existing validated HTTP transport was established.'
  },
  {
    name: 'Wisp Protocol',
    repository: 'MercuryWorkshop/wisp-protocol',
    versionEvaluated: 'v2 specification',
    licence: 'protocol documentation (CC-BY-4.0 per upstream repository)',
    role: 'persistent WebSocket stream protocol',
    decision: 'documented-not-deployed',
    reason: 'Persistent WebSocket lifecycle, authentication, TCP/UDP stream multiplexing and resource limits need a long-running backend; Netlify Functions cannot host it. Netlify Server with persistent WebSockets is a possible future deployment route only and was not migrated or enabled.'
  },
  {
    name: 'Ultraviolet',
    decision: 'not-adopted',
    reason: 'Deprecated and archived; examined only for compatibility research.'
  },
  {
    name: 'lol-html',
    packageName: 'lol_html',
    versionEvaluated: '3.0.3',
    licence: 'BSD-3-Clause',
    role: 'streaming HTML parser/rewriter',
    decision: 'not-adopted',
    reason: 'Not compiled into the browser bundle; streaming HTML rewriting remains in the stable server rewriter where Node streams and strict size bounds apply. A standalone WASM rewrite kernel was built instead for measured URL absolutization.'
  },
  {
    name: 'Oxc',
    versionEvaluated: 'oxlint_v1.99.0',
    licence: 'MIT',
    role: 'JavaScript parser/AST transformations',
    decision: 'not-adopted',
    reason: 'Syntax-aware JavaScript rewriting remains in the stable server-side token-aware rewriter; adding an Oxc WASM parser/transform bundle was not justified for the Netlify Functions deployment.'
  },
  {
    name: 'InvisiProxyLTS',
    versionEvaluated: 'v8.5.2.1',
    licence: 'AGPL-3.0',
    role: 'reference architecture only',
    decision: 'reference-only',
    reason: 'Inspected for Scramjet/Wisp/Epoxy/Libcurl integration patterns; its Node/Nginx/Wisp deployment is not compatible with Netlify Functions and none of its code was copied.'
  }
]);

export function buildTransportStatus() {
  return {
    version: TRANSPORT_STATUS_VERSION,
    transports: {
      http: {
        id: 'http',
        label: 'Validated HTTP/HTTPS proxy transport',
        available: true,
        operational: true,
        selected: true,
        serverlessCompatible: true,
        implementation: 'netlify/functions/web.mjs + proxy-server.mjs',
        note: 'SSRF/DNS validation and pinning, TLS verification, redirect revalidation, host-isolated session cookies and streaming remain active. This is the production transport.'
      },
      wisp: {
        id: 'wisp',
        label: 'Wisp v2 persistent WebSocket transport',
        available: false,
        operational: false,
        configured: false,
        selected: false,
        serverlessCompatible: false,
        state: 'unsupported by deployment',
        note: 'Netlify Functions cannot accept persistent WebSocket upgrades and no Wisp v2 backend is configured. The existing WebSocket relay endpoint is not a Wisp server. Future option: a separate long-running host or Netlify Server with persistent WebSockets, not enabled here.'
      },
      epoxy: {
        id: 'epoxy',
        label: 'Epoxy WASM TLS transport',
        available: false,
        operational: false,
        configured: false,
        selected: false,
        serverlessCompatible: false,
        requires: 'wisp-v2',
        state: 'unavailable',
        licence: 'AGPL-3.0-only',
        note: 'Not bundled. Requires a configured Wisp endpoint and would add an AGPL production dependency; no endpoint exists on the current deployment.'
      },
      libcurl: {
        id: 'libcurl',
        label: 'Libcurl.js WASM transport',
        available: false,
        operational: false,
        configured: false,
        selected: false,
        serverlessCompatible: false,
        requires: 'wisp-v2',
        state: 'unavailable',
        licence: 'AGPL-3.0-only',
        note: 'Not bundled. Requires a configured Wisp endpoint; no live backend exists, so it is not reported as operational.'
      }
    },
    rewriteEngine: {
      production: {
        id: 'stable-js',
        version: '13.3',
        label: 'Stable server-side token-aware JavaScript rewriter',
        operational: true,
        components: ['HTML', 'CSS', 'JavaScript', 'URL', 'workers', 'dynamic imports', 'import maps', 'service-worker site-origin gateway']
      },
      experimental: {
        id: 'hz-wasm-root-url-kernel',
        version: '1.0.0',
        label: 'Lazy-loaded Rust/WASM URL-absolutization kernel (experimental, diagnostics only)',
        operational: false,
        loadedByDefault: false,
        wasmModules: ['/proxy/rewriter-core.wasm', '/proxy/rewriter-core-simd.wasm'],
        jsFallback: true,
        components: {
          html: 'WASM root-relative URL attributes + identical JS fallback',
          css: 'WASM root-relative url() + identical JS fallback',
          url: 'root-relative prefix only; full URL resolution stays in the stable server engine',
          javascript: 'stable server-side rewriter (Oxc/WASM JS rewriting not adopted)',
          workers: 'WASM instantiation self-check in a Worker where browser permits',
          runtime: 'WebAssembly/SIMD/threads/SharedArrayBuffer feature detection with JS fallback'
        },
        note: 'Not used to rewrite production responses. Loaded only when diagnostics request it so startup and normal proxying do not pay WASM load cost.'
      },
      scramjet: {
        id: 'scramjet',
        versionEvaluated: '2.1.0',
        adopted: false,
        operational: false,
        licence: 'AGPL-3.0-only',
        note: 'Evaluated; stable 13.3 rewriting engine retained. No Scramjet service worker or runtime is loaded.'
      }
    },
    research: TRANSPORT_RESEARCH
  };
}

export default buildTransportStatus;
