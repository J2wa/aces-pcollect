const CACHE_NAME = 'blur-organizer-v10';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './assets/favicon.svg',
  './assets/logo.svg',
  './assets/logo-white.svg',
  './assets/icon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/apple-touch-icon.png',
  './js/aces-logo.js',
  './js/admin-auth-client.js',
  './js/app.js',
  './js/batch-curator.js',
  './js/collector-workflow.js',
  './js/constants.js',
  './js/coordinator.js',
  './js/crypto-utils.js',
  './js/exif-parser.js',
  './js/loading-ui.js',
  './js/naming.js',
  './js/quotas.js',
  './js/role-workflow.js',
  './js/zip-writer.js',
  './js/xlsx-writer.js',
  './js/exporter.js',
  './js/db.js',
  './js/consent-pad.js',
  './js/ui-helpers.js',
  './js/supabase-client.js',
  './js/gemini-client.js',
  './js/offline-status.js',
  './js/shooting-guide.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(event.request).then((cached) => cached || caches.match('./index.html')))
  );
});
