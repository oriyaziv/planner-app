// Service Worker: שומר את קוד האפליקציה במכשיר, כדי שתעבוד גם בלי אינטרנט.
// הוא לא נוגע בנתונים (הם ב-IndexedDB) ולא שולח שום דבר לשום מקום.
const CACHE = 'planner-v0.9.18';
const SHELL = [
  './', './index.html', './css/app.css', './js/app.js', './js/db.js', './js/logic.js', './js/export.js', './js/site.js', './js/forecast.js', './js/plan-ui.js', './js/autobackup.js', './js/xlsx.js', './js/backlog-xlsx.js', './js/xlsx-write.js', './js/output-export.js', './js/backlog-export.js', './js/tasks.js', './js/tasks-ui.js',
  './js/hours-xlsx.js',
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

// קודם מהרשת (כך כל קבצי הקוד תמיד מאותה גרסה), ובלי רשת — מהמטמון. המתנה קצרה לרשת, כדי שגם חיבור איטי לא יתקע.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const net = fetch(req, { cache: 'no-cache' }).then(res => { if (res.ok) cache.put(req, res.clone()); return res; });
    const timeout = new Promise(r => setTimeout(r, 4000, null));
    try { const res = await Promise.race([net, timeout]); if (res) return res; } catch { /* בלי רשת */ }
    return (await cache.match(req, { ignoreSearch: true })) || net.catch(() => cache.match('./index.html'));
  }));
});
