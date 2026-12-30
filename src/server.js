import path from 'node:path';
import { readFileSync } from 'node:fs';
import express from 'express';
import { config } from './config.js';
import { db } from './db/index.js';
import { closeAll } from './lib/events.js';
import { loadUser, requireAuth, requireJson } from './lib/auth.js';
import { router as authRoutes } from './routes/auth.js';
import { router as settingsRoutes } from './routes/settings.js';
import { router as feedRoutes } from './routes/feeds.js';
import { router as postRoutes } from './routes/posts.js';
import { router as articleRoutes } from './routes/articles.js';
import { router as socialRoutes } from './routes/social.js';
import { router as streamRoutes } from './routes/stream.js';
import { router as bubbleRoutes } from './routes/bubble.js';
import { router as brainstormRoutes } from './routes/brainstorms.js';
import { router as adminConfigRoutes } from './routes/adminConfig.js';
import { startTelemetry } from './services/telemetry.js';
import { instanceHasKeys } from './services/settings.js';
import { router as instanceRoutes } from './routes/instance.js';
import { startScheduler, stopScheduler } from './engine/scheduler.js';
import { checkKeyEncryption } from './services/settings.js';
import { getPublicConfig } from './services/appConfig.js';
import { mailPublicRouter, mailMeRouter, startMailScheduler } from './services/mail-notify.js';
import { AVATAR_DIR, AVATAR_PATH, FILE_RE, canSeeAvatar } from './services/avatars.js';

checkKeyEncryption();

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const publicPath = config.basePath === '/' ? '/' : `${config.basePath}/`;
const origin = config.publicOrigin ? new URL(config.publicOrigin) : null;
if (origin && (!['http:', 'https:'].includes(origin.protocol) || origin.href !== `${origin.origin}/`)) {
  throw new Error('PUBLIC_ORIGIN doit être une origine HTTP(S), sans identifiants ni chemin.');
}
const canonical = origin ? new URL(origin.origin + publicPath) : null;
const escapeMarkup = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const home = readFileSync(path.join(config.publicDir, 'index.html'), 'utf8').replace('<!-- public-url -->', canonical ? [
  `<link rel="canonical" href="${escapeMarkup(canonical.href)}">`,
  `<meta property="og:url" content="${escapeMarkup(canonical.href)}">`,
  `<meta property="og:image" content="${escapeMarkup(new URL('icons/icon-512.png', canonical).href)}">`,
  '<meta property="og:image:alt" content="Logo de Solocial">',
  `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebSite', name: 'Solocial', url: canonical.href }).replaceAll('<', '\\u003c')}</script>`,
].join('\n  ') : '');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' https: data:; style-src 'self' https://fonts.googleapis.com 'unsafe-inline'; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};
app.use((req, res, next) => {
  res.set(SECURITY_HEADERS);
  // Servi en HTTPS (déclaré, ou vu à travers le proxy) : le navigateur n'essaiera plus jamais le HTTP en clair.
  if (config.secureCookies || req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
});

const api = express.Router();
// L'import OPML peut peser lourd ; le reste de l'API reste limité à 64 Ko.
api.use('/feeds/opml', express.json({ limit: '3mb' }));
api.use(express.json({ limit: '64kb' }));
// Données privées : ni le navigateur ni un proxy ne doivent les garder en cache.
// Corps absent ou qui n'est pas un objet (Express 5 laisse req.body à undefined) : les routes reçoivent {}.
api.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) req.body = {};
  next();
});
// Le chargement de la session peut écrire en base : vérifier l’en-tête CSRF d’abord.
api.use(requireJson);
api.use(loadUser);
api.get('/about', (_req, res) => res.json({ version: pkg.version, config: getPublicConfig(), instanceKeys: instanceHasKeys() }));
api.use('/auth', authRoutes);
// Liens des e-mails (confirmation, désinscription) : ouverts sans connexion.
api.use('/mail', mailPublicRouter);
api.use(requireAuth);
api.use('/settings/mail', mailMeRouter);
api.use('/settings', settingsRoutes);
api.use('/admin/config', adminConfigRoutes);
api.use('/admin/instance', instanceRoutes);
api.use('/feeds', feedRoutes);
api.use('/posts', postRoutes);
api.use('/articles', articleRoutes);
api.use('/stream', streamRoutes);
api.use('/bubble', bubbleRoutes);
api.use('/brainstorms', brainstormRoutes);
api.use('/', socialRoutes);
api.use((_req, _res, next) => next(Object.assign(new Error('Route inconnue.'), { status: 404 })));
// Erreurs du lecteur de corps JSON (express.json) : messages techniques en anglais, remplacés.
const BODY_ERRORS = {
  'entity.parse.failed': 'Requête mal formée (JSON invalide).',
  'entity.too.large': 'Requête trop volumineuse.',
  'encoding.unsupported': 'Encodage de la requête non pris en charge.',
};
api.use((err, _req, res, _next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error('[api]', err);
  res.status(status).json({ error: status >= 500 ? 'Erreur interne du serveur.' : BODY_ERRORS[err.type] || err.message });
});

app.use(['/api', `/${AVATAR_PATH}`], (_req, res, next) => {
  res.set('X-Robots-Tag', 'noindex');
  next();
});
app.use('/api', api);
// Photos de profil : réservées aux personnes connectées qui partagent une bulle avec leur auteur.
// Refus, nom invalide ou fichier absent : toujours 404, sans dire si la photo existe.
// Chaque envoi crée un fichier au nom neuf (UUID) : le contenu d'une URL ne change jamais, le cache peut la garder.
app.get(`/${AVATAR_PATH}/:file`, loadUser, (req, res) => {
  const file = req.params.file;
  if (!FILE_RE.test(file) || !canSeeAvatar(req.user, file)) return res.status(404).type('text/plain').send('Introuvable.');
  res.sendFile(file, {
    root: AVATAR_DIR,
    dotfiles: 'deny',
    headers: {
      'Content-Type': 'image/webp',
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  }, (err) => {
    if (err && !res.headersSent) res.status(404).type('text/plain').send('Introuvable.');
  });
});
app.use(`/${AVATAR_PATH}`, (_req, res) => res.status(404).type('text/plain').send('Introuvable.'));
app.get(['/sw.js', '/manifest.webmanifest'], (req, res, next) => {
  res.set('Cache-Control', 'no-cache');
  next();
});
app.get('/', (_req, res) => res.set('Cache-Control', 'no-cache').type('html').send(home));
app.get('/index.html', (_req, res) => res.redirect(301, './'));
app.get('/robots.txt', (_req, res) => {
  const sitemap = canonical ? `Sitemap: ${new URL('sitemap.xml', canonical).href}\n` : '';
  res.type('text/plain').send(`User-agent: *\nDisallow: ${publicPath}api/\nDisallow: ${publicPath}uploads/\n${sitemap}`);
});
app.get('/sitemap.xml', (_req, res) => {
  if (!canonical) return res.status(404).type('text/plain').send('Introuvable.');
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${escapeMarkup(canonical.href)}</loc></url></urlset>\n`);
});
// Scripts et styles revalidés à chaque chargement (304 s'ils n'ont pas changé) : après une mise à jour,
// un module en cache ne doit pas côtoyer les nouveaux, sinon leurs imports ne concordent plus.
app.use(
  express.static(config.publicDir, {
    index: false,
    maxAge: '1h',
    setHeaders: (res, file) => {
      if (/\.(js|css|html)$/.test(file)) res.set('Cache-Control', 'no-cache');
    },
  })
);
app.use((_req, res) => res.status(404).type('text/plain').send('Introuvable.'));

const server = app.listen(config.port, config.host, () => {
  console.log(`\n  Solocial tourne sur http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}\n`);
  startScheduler();
});

// Arrêt propre (systemd, mise à jour YunoHost, Ctrl+C) : plus de nouvelles requêtes ni de nouveaux jobs,
// les jobs en cours finissent leur appel IA, puis la base est fermée proprement.
// Envoi des notifications par e-mail (seulement pour qui l'a demandé).
startMailScheduler();

// Statistiques communes : une fois par semaine, seulement si l'administrateur a dit oui.
startTelemetry();

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[serveur] ${signal} reçu : arrêt en cours…`);
  server.close();
  closeAll();
  const left = await stopScheduler(20_000);
  if (left) console.warn(`[serveur] ${left} job(s) interrompu(s), ils reprendront au prochain démarrage.`);
  db.close();
  process.exit(0);
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => shutdown(signal));
