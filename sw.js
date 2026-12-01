/* ROVY STORE service worker
   - Navigations: network-first, offline fallback to /pwa-offline.html
   - Same-origin static assets: stale-while-revalidate
   - Cross-origin (Supabase, fonts, CDN, Unsplash, WhatsApp): network only, never cached
   Bump CACHE_VERSION whenever HTML/JS/CSS change so old caches are dropped. */
const CACHE_VERSION = 'rovy-pwa-v15';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.add('/pwa-offline.html')).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Never handle the dashboard: it has its own scope and must not be cached by the store worker.
  if (url.pathname === '/admin' || url.pathname.indexOf('/admin/') === 0) return;

  // Only handle same-origin requests; let everything else hit the network directly.
  if (url.origin !== self.location.origin) return;

  // Page navigations: network first, cache the good copy, offline page as last resort.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() =>
          caches.match(req).then((cached) => cached || caches.match('/pwa-offline.html'))
        )
    );
    return;
  }

  // Static assets: stale-while-revalidate.
  if (/\.(css|js|svg|png|jpg|jpeg|webp|ico|woff2?|webmanifest)$/i.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const network = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              const copy = res.clone();
              caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
            }
            return res;
          })
          .catch(() => cached);
        return cached || network;
      })
    );
  }
});
