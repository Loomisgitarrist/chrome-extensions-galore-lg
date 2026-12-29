/* Chrome Extensions Galore LG – service worker (offline-first for the shell) */
const CACHE = 'ceg-v4';
const CORE = [
  '/',
  '/index.html',
  '/privacy.html',
  '/terms.html',
  '/manifest.webmanifest',
  '/images/brand/pwa-192.png',
  '/images/brand/pwa-512.png',
  '/images/brand/maskable-512.png',
  '/images/brand/apple-touch-icon.png',
  '/images/brand/favicon-32.png',
  '/images/ext/goae-icon.png',
  '/images/ext/csv-checker-icon.png',
  '/images/ext/csv-shopify-icon.png',
  '/images/ext/goae-shot-1.png',
  '/images/ext/goae-shot-2.png',
  '/images/ext/csv-checker-shot-1.png',
  '/images/ext/csv-shopify-shot-1.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => cached || caches.match('/index.html'));

      return cached || network;
    })
  );
});
