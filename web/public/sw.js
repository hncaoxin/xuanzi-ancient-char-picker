/* Minimal PWA service worker: app-shell cache only.
 * 注意：图片（/api/img/ 与旧的 /images/）一律不进缓存，避免被离线落盘成"合法下载"。
 */
const CACHE = 'pick-shell-v4';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // 图片：直连网络，永不缓存
  if (url.pathname.startsWith('/api/img/') || url.pathname.startsWith('/images/')) return;
  // API：network-first（不写缓存）
  if (url.pathname.startsWith('/api/')) {
    e.respondWith(fetch(e.request).catch(() => Response.error()));
    return;
  }
  // Navigations/HTML: network-first (avoid stale index.html after deploy)
  if (e.request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    e.respondWith(fetch(e.request).then(res => { caches.open(CACHE).then(c => c.put(e.request, res.clone())); return res; }).catch(() => caches.match(e.request).then(r => r || caches.match('/index.html'))));
    return;
  }
  // Static assets: network-first for /assets/ (hashed bundles must update after deploy), cache fallback for offline
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(fetch(e.request).then(res => { if (res.ok) caches.open(CACHE).then(c => c.put(e.request, res.clone())); return res; }).catch(() => caches.match(e.request)));
    return;
  }
  // Other static files: stale-while-revalidate
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(e.request);
    const net = fetch(e.request).then(res => { if (res.ok) c.put(e.request, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  }));
});
