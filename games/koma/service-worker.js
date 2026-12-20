/* Koma offline cache. Page images are persisted in IndexedDB by the reader to avoid double storage. */
const VERSION = 'koma-shell-v6';
const SHELL = `${VERSION}-shell`;
const RUNTIME = `${VERSION}-runtime`;
const SCOPE = new URL('./', self.registration.scope);
const MAX_RUNTIME_ENTRIES = 240;
const MAX_RUNTIME_ITEM_BYTES = 2 * 1024 * 1024;
const MAX_RUNTIME_TOTAL_BYTES = 80 * 1024 * 1024;
const PAGE_TYPES = new Set(['page', 'comick-page', 'consumet-page']);
const APP_FILES = [
  new URL('./', SCOPE).href,
  new URL('./index.html', SCOPE).href,
  new URL('./manifest.webmanifest', SCOPE).href,
  new URL('./icon.svg', SCOPE).href,
  new URL('./vendor/jszip.min.js', SCOPE).href
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await cache.addAll(APP_FILES);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('koma-') && ![SHELL, RUNTIME].includes(key)).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function cachedResponse(request) {
  const runtime = await caches.open(RUNTIME);
  const cached = await runtime.match(request);
  if (cached) return cached;
  const shell = await caches.open(SHELL);
  return shell.match(request);
}

async function storeRuntime(request, response) {
  if (!response || !response.ok || request.method !== 'GET') return;
  const url = new URL(request.url);
  const type = url.searchParams.get('type');
  // Reader pages are stored as Blobs in IndexedDB. Do not duplicate 100s of MB in CacheStorage.
  if (type && PAGE_TYPES.has(type)) return;
  const declaredSize = Number(response.headers.get('content-length') || 0);
  if (declaredSize > MAX_RUNTIME_ITEM_BYTES) return;
  const blob = await response.clone().blob();
  if (blob.size > MAX_RUNTIME_ITEM_BYTES) return;
  const headers = new Headers(response.headers);
  headers.delete('set-cookie');
  headers.set('Cache-Control', 'public, max-age=86400');
  headers.set('X-Koma-Cache-Size', String(blob.size));
  const copy = new Response(blob, { status: response.status, statusText: response.statusText, headers });
  const cache = await caches.open(RUNTIME);
  await cache.put(request, copy);
  let keys = await cache.keys();
  let totalBytes = 0;
  const sizes = await Promise.all(keys.map(async key => {
    const cached = await cache.match(key);
    return Number(cached?.headers.get('X-Koma-Cache-Size') || 0);
  }));
  totalBytes = sizes.reduce((sum, size) => sum + size, 0);
  while (keys.length > MAX_RUNTIME_ENTRIES || totalBytes > MAX_RUNTIME_TOTAL_BYTES) {
    const removed = sizes.shift() || 0;
    const oldest = keys.shift();
    if (!oldest) break;
    await cache.delete(oldest);
    totalBytes -= removed;
  }
}

async function networkFirst(request, fallbackToShell = false) {
  try {
    const response = await fetch(request);
    // A filter page / rate-limit / provider outage may return an HTTP error rather than a network error.
    if ([403, 429, 500, 502, 503, 504].includes(response.status)) {
      const cached = await cachedResponse(request);
      if (cached) return cached;
    }
    if (response.ok) storeRuntime(request, response).catch(() => {});
    return response;
  } catch (error) {
    const cached = await cachedResponse(request);
    if (cached) return cached;
    if (fallbackToShell) {
      const shell = await caches.open(SHELL);
      const page = await shell.match(new URL('./index.html', SCOPE).href);
      if (page) return page;
    }
    throw error;
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const ownOrigin = url.origin === self.location.origin;
  const proxyPath = url.pathname.endsWith('/api/proxy');
  const externalApi = !ownOrigin && /\/api\/proxy$/.test(url.pathname);
  const appScript = request.destination === 'script' && url.hostname === 'cdn.jsdelivr.net';

  if (request.mode === 'navigate' && ownOrigin) {
    event.respondWith(networkFirst(request, true));
    return;
  }
  if (proxyPath || externalApi || appScript || (ownOrigin && url.pathname.includes('/vendor/'))) {
    event.respondWith(networkFirst(request));
  }
});
