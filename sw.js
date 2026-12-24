// Opening the app: ask the network for the page, but only for a moment. On a weak signal the saved copy opens instead.
// Everything else (scripts, styles, fonts, logos) comes from the saved copy straight away. Those are saved together
// as one set each time CACHE changes, so bump it with every update (see README > Shipping an update).
const CACHE = 'dinkduck-v64';
const PAGE_WAIT = 2500;
const SHELL = ['index.html', 'styles.css?v=49', 'app.js?v=56', 'motion.js?v=2', 'smooth.js?v=1', 'theme.js?v=16', 'lines.js?v=5', 'sun.js?v=2', 'scheduler.js?v=13', 'planner.js?v=1', 'store.js?v=15', 'push.js?v=15', 'config.js?v=12', 'vendor/firebase.js?v=11', 'vendor/qrcode.js?v=1',
  'fonts/inter.woff2', 'fonts/inter-ext.woff2', 'fonts/bricolage.woff2',
  'manifest.webmanifest', 'icons/logo-light-512.webp', 'icons/logo-dark-512.webp', 'icons/logo-light-256.webp', 'icons/logo-dark-256.webp', 'icons/logo-256.png', 'icons/icon-192.png', 'icons/apple-touch-icon.png?v=2'];

self.addEventListener('install', e => {
  // 'reload' skips the browser's own cache, so a new set never picks up an old page.
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(e.request.mode === 'navigate' ? page(e.request) : file(e.request));
});
async function page(req) {
  const saved = await caches.match('index.html');
  const net = fetch(req, { cache: 'no-cache' }).then(res => (res.ok || !saved ? res : saved));
  if (!saved) return net;
  return Promise.race([net.catch(() => saved), new Promise(r => setTimeout(r, PAGE_WAIT, saved))]);
}
async function file(req) {
  return (await caches.match(req)) || fetch(req, { cache: 'no-cache' });
}

// Round alerts sent by the push Worker. Ask for the full alert: sound, vibration (Android) and a
// fresh buzz even when it replaces an earlier alert with the same tag. The phone's own settings still
// have the final say (see README > "No sound on alerts").
self.addEventListener('push', e => {
  let msg = {};
  try { msg = e.data ? e.data.json() : {}; } catch { msg = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(msg.title || 'Dink&Duck', {
    body: msg.body || 'A new round is on.',
    icon: 'icons/icon-192.png',
    badge: 'icons/favicon-48.png',
    tag: msg.tag || 'dinkduck-round',
    renotify: true,
    silent: false,
    vibrate: [300, 120, 300, 120, 300],
    timestamp: Date.now(),
    data: { url: msg.url || './' },
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.startsWith(self.registration.scope));
    return open ? open.focus() : self.clients.openWindow(target);
  }));
});
