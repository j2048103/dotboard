// 點點板 Service Worker：HTML/JS/CSS 走 network-first，/api 不快取
const CACHE_NAME = 'dotboard-v21';
const PRECACHE = [
  '/', '/index.html', '/css/app.css?v=17', '/js/app.js?v=17', '/img/hero-v1.webp', '/img/empty-v1.webp', '/manifest.webmanifest',
  '/icons/favicon-v1.png', '/icons/apple-touch-icon-v1.png', '/icons/icon-192-v1.png', '/icons/icon-512-v1.png', '/icons/maskable-512-v1.png',
];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(PRECACHE)).catch(() => {}));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE_NAME) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(e.request);
      if (res.ok) { const c = await caches.open(CACHE_NAME); c.put(e.request, res.clone()); }
      return res;
    } catch {
      const hit = await caches.match(e.request);
      if (hit) return hit;
      if (e.request.mode === 'navigate') return (await caches.match('/index.html')) || Response.error();
      return Response.error();
    }
  })());
});
