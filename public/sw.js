// Service worker Solocial : coquille de l'app en cache pour un démarrage instantané et hors ligne.
// Les appels /api ne sont jamais interceptés (données toujours fraîches, flux SSE intact).
const CACHE = 'solocial-shell-v3';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', 'favicon.svg', 'manifest.webmanifest'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const scope = new URL(self.registration.scope).pathname;
  if (url.pathname.startsWith(scope + 'api/')) return;
  // Photos de profil : URLs immuables, déjà gardées par le cache HTTP ; inutile de les empiler ici.
  if (url.pathname.startsWith(scope + 'uploads/')) return;

  // Réseau d'abord (toujours la dernière version), cache en secours hors ligne.
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && res.status !== 206) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req.mode === 'navigate' ? './' : req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req.mode === 'navigate' ? './' : req).then((r) => r || Response.error())),
  );
});
