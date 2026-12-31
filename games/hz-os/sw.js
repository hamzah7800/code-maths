/* HZ OS 0.1 service worker (scope: games/hz-os/). Offline shell cache for the PWA.
 * No API/native requests are cached. No credentials are stored by this worker. */
const CACHE_NAME = 'hz-os-shell-v0.1.1';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/os.css',
  './js/app.js',
  './js/idb.js',
  './js/state.js',
  './js/fs.js',
  './js/native.js',
  './js/icons.js',
  './js/wasm.js',
  './js/webgl.js',
  './js/wm.js',
  './js/catalog.js',
  './js/apps/files.js',
  './js/apps/browser.js',
  './js/apps/python.js',
  './js/apps/task-manager.js',
  './js/apps/media-studio.js',
  './js/worker-pool.js',
  './js/python-worker.js',
  './js/apps/store.js',
  './js/apps/games.js',
  './js/apps/wasm-lab.js',
  './js/apps/webgl-lab.js',
  './js/apps/linux.js',
  './js/apps/minecraft.js',
  './js/apps/wine.js',
  './js/apps/settings.js',
  './js/apps/simple.js',
  './embedded/byte-runner.html',
  './assets/hz-core.wasm',
  './assets/hz-core-simd.wasm',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon.svg',
  './assets/thumbs/byte-runner.svg',
  './assets/thumbs/2048.svg',
  './assets/thumbs/chess.svg',
  './assets/thumbs/astray.svg',
  './assets/thumbs/classic-pool.svg',
  './assets/thumbs/brick-breaker.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('hz-os-shell-') && key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const scope = new URL(self.registration.scope);
  if (!url.pathname.startsWith(scope.pathname)) return;
  event.respondWith(
    caches.match(req, { ignoreSearch: req.mode === 'navigate' }).then((cached) => {
      if (cached) {
        // Refresh cached navigation/shell assets in the background when online.
        event.waitUntil(fetch(req).then((res) => {
          if (res && res.ok && res.type === 'basic') return caches.open(CACHE_NAME).then((cache) => cache.put(req, res.clone()));
          return null;
        }).catch(() => {}));
        return cached;
      }
      return fetch(req).then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {}));
        }
        return res;
      }).catch(() => {
        if (req.mode === 'navigate') return caches.match('./index.html');
        return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
      });
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
