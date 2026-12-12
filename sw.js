// Service Worker: שומר את קוד האפליקציה במכשיר, כדי שתעבוד גם בלי אינטרנט.
// הוא לא נוגע בנתונים (הם ב-IndexedDB) ולא שולח שום דבר לשום מקום.
const CACHE = 'planner-v0.6.0';
const SHELL = [
  './', './index.html', './css/app.css', './js/app.js', './js/db.js', './js/logic.js', './js/export.js', './js/site.js', './js/forecast.js', './js/plan-ui.js', './js/autobackup.js', './js/xlsx.js',
  './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// קודם מהמטמון (מהיר ועובד בלי רשת); ברקע מנסה לרענן מהרשת לפעם הבאה.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const hit = await cache.match(req, { ignoreSearch: true });
    const net = fetch(req).then(res => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    }).catch(() => null);
    return hit || (await net) || cache.match('./index.html');
  }));
});
