// Service worker Solocial : coquille de l'app en cache pour un démarrage instantané et hors ligne.
// Les appels /api ne sont jamais interceptés (données toujours fraîches, flux SSE intact).
const CACHE = 'solocial-shell-v7';
const SHELL = [
  './',
  'favicon.svg',
  'manifest.webmanifest',
  'css/app.css',
  'js/theme-boot.js',
  'js/api.js',
  'js/app.js',
  'js/avatar.js',
  'js/bubble.js',
  'js/components.js',
  'js/contrast.js',
  'js/keyboard.js',
  'js/offline.js',
  'js/presence.js',
  'js/relation.js',
  'js/state.js',
  'js/telemetry.js',
  'js/theme.js',
  'js/ui.js',
  'js/views/about.js',
  'js/views/adminConfig.js',
  'js/views/aiform.js',
  'js/views/articles.js',
  'js/views/auth.js',
  'js/views/brainstorm.js',
  'js/views/budget.js',
  'js/views/circle.js',
  'js/views/discover.js',
  'js/views/feed.js',
  'js/views/members.js',
  'js/views/memory.js',
  'js/views/notifications.js',
  'js/views/onboarding.js',
  'js/views/post.js',
  'js/views/profile.js',
  'js/views/reader.js',
  'js/views/search.js',
  'js/views/settings.js',
  'js/views/sources.js',
  'js/views/usage.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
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
