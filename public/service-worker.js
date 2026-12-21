const CACHE_NAME = 'anitrack-v8.5';

// Dynamically determine the base path (e.g. '/' or '/AniTrack/') based on service worker location
const BASE_PATH = self.location.pathname.substring(0, self.location.pathname.lastIndexOf('/') + 1);

const RELATIVE_ASSETS = [
  '',
  'index.html',
  'manifest.json',
  'icon-192.png',
  'icon-512.png',
  'apple-touch-icon.png',
  'favicon.png',
  'data/anitrack-master-database.json',
  'css/tailwind.built.css?v=8.5',
  'css/style.css?v=8.5',
  'js/master-db-store.js?v=8.5',
  'js/storage.js?v=8.5',
  'js/ui.js?v=8.5',
  'js/catalogue.js?v=8.5',
  'js/collection.js?v=8.5',
  'js/watch-order-db.js?v=8.5',
  'js/franchise.js?v=8.5',
  'js/app.js?v=8.5'
];

const STATIC_ASSETS = RELATIVE_ASSETS.map(asset => BASE_PATH + asset).concat([
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css'
]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.allSettled(
        STATIC_ASSETS.map(url =>
          cache.add(new Request(url, { cache: 'reload' })).catch(err => {
            console.warn('PWA: Failed to precache asset:', url, err);
          })
        )
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // Never cache local backend API or external API requests
  if (url.pathname.startsWith('/api/') || url.hostname.includes('kitsu.io') || url.hostname.includes('anilist.co')) {
    event.respondWith(fetch(event.request));
    return;
  }

  // Network-first for HTML navigation
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const clone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(BASE_PATH + 'index.html', clone));
        }
        return networkResponse;
      }).catch(async () => {
        return (
          (await caches.match(BASE_PATH + 'index.html')) ||
          (await caches.match(BASE_PATH)) ||
          (await caches.match('./index.html')) ||
          (await caches.match('/index.html')) ||
          (await caches.match('/'))
        );
      })
    );
    return;
  }

  // Network-first for same-origin code/config files so new HTML never mixes with stale JS
  const isSameOriginCode = url.origin === self.location.origin &&
    /\.(js|css|html|json)(\?.*)?$/i.test(url.pathname + url.search);

  if (isSameOriginCode) {
    event.respondWith(
      fetch(event.request).then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseToCache));
        }
        return networkResponse;
      }).catch(async () => {
        return (await caches.match(event.request)) || (await caches.match(url.pathname));
      })
    );
    return;
  }

  // Stale-while-revalidate for icons, images, and CDN resources
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      const fetchPromise = fetch(event.request).then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && (networkResponse.type === 'basic' || networkResponse.type === 'cors')) {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseToCache));
        }
        return networkResponse;
      }).catch(() => {});

      return cachedResponse || fetchPromise;
    })
  );
});
