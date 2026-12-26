/* Koma offline shell cache.
   API and third-party requests are deliberately left to the browser. */
const VERSION = 'koma-shell-v26';
const SHELL = `${VERSION}-shell`;
const SCOPE = new URL('./', self.registration.scope);
const APP_FILES = [
  new URL('./', SCOPE).href,
  new URL('./index.html', SCOPE).href,
  new URL('./manifest.webmanifest', SCOPE).href,
  new URL('./config.js', SCOPE).href,
  new URL('../_shared/routing.js', SCOPE).href,
  new URL('./icon.svg', SCOPE).href,
  new URL('./vendor/jszip.min.js', SCOPE).href
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    // One missing optional shell asset must not prevent the worker updating.
    const cache = await caches.open(SHELL);
    await Promise.allSettled(APP_FILES.map(url => cache.add(url)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith('koma-') && key !== SHELL)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function cachedShellPage() {
  try {
    const cache = await caches.open(SHELL);
    return await cache.match(new URL('./index.html', SCOPE).href)
      || await cache.match(new URL('./', SCOPE).href)
      || null;
  } catch {
    return null;
  }
}

async function navigationRequest(request) {
  try {
    return await fetch(request);
  } catch {
    const cached = await cachedShellPage();
    if (cached) return cached;
    return new Response('Koma is offline and its saved app shell is unavailable.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
}

async function sameOriginAsset(request) {
  try {
    const cache = await caches.open(SHELL);
    const cached = await cache.match(request);
    if (cached) return cached;
  } catch {
    // Cache Storage may be disabled; try the network below.
  }
  try {
    return await fetch(request);
  } catch {
    return new Response('This Koma asset is not available offline.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const ownOrigin = url.origin === self.location.origin;

  // Important: do not intercept /api/proxy, Netlify, image hosts, or CDNs.
  // Cross-origin API/CDN requests must retain their normal browser CORS and
  // network behavior; a failed fetch must not become an unhandled SW rejection.
  if (!ownOrigin) return;

  if (request.mode === 'navigate') {
    event.respondWith(navigationRequest(request));
    return;
  }

  if (request.destination === 'script' && url.pathname.includes('/vendor/')) {
    event.respondWith(sameOriginAsset(request));
  }
});
