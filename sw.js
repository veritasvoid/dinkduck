// Network first so everyone gets the latest version; the cache only covers being offline.
const CACHE = 'dinkduck-v42';
const SHELL = ['./', 'index.html', 'styles.css?v=32', 'app.js?v=35', 'motion.js?v=1', 'theme.js?v=14', 'lines.js?v=4', 'scheduler.js?v=12', 'store.js?v=13', 'push.js?v=13', 'config.js?v=11', 'vendor/firebase.js?v=11',
  'manifest.webmanifest', 'icons/logo-light-512.webp', 'icons/logo-dark-512.webp', 'icons/logo-light-256.webp', 'icons/logo-dark-256.webp', 'icons/logo-256.png', 'icons/icon-192.png', 'icons/apple-touch-icon.png?v=2'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Only a page load may fall back to index.html: handing that to an image or script would break it.
  const saved = () => caches.match(e.request).then(r => r || (e.request.mode === 'navigate' ? caches.match('index.html') : undefined));
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then(res => {
        if (!res.ok) return saved().then(r => r || res); // a server hiccup: use the saved copy, and don't save the error
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
        return res;
      })
      .catch(() => saved().then(r => r || Response.error()))
  );
});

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
