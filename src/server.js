import path from 'node:path';
import express from 'express';
import { config } from './config.js';
import './db/index.js';
import { loadUser, requireAuth, requireJson } from './lib/auth.js';
import { router as authRoutes } from './routes/auth.js';
import { router as settingsRoutes } from './routes/settings.js';
import { router as feedRoutes } from './routes/feeds.js';
import { router as postRoutes } from './routes/posts.js';
import { router as socialRoutes } from './routes/social.js';
import { router as streamRoutes } from './routes/stream.js';
import { startScheduler } from './engine/scheduler.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');

app.use((_req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' https: data:; style-src 'self' https://fonts.googleapis.com 'unsafe-inline'; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
  });
  next();
});

const api = express.Router();
// L'import OPML peut peser lourd ; le reste de l'API reste limité à 64 Ko.
api.use('/feeds/opml', express.json({ limit: '3mb' }));
api.use(express.json({ limit: '64kb' }));
api.use(loadUser);
api.use(requireJson);
api.use('/auth', authRoutes);
api.use(requireAuth);
api.use('/settings', settingsRoutes);
api.use('/feeds', feedRoutes);
api.use('/posts', postRoutes);
api.use('/stream', streamRoutes);
api.use('/', socialRoutes);
api.use((_req, _res, next) => next(Object.assign(new Error('Route inconnue.'), { status: 404 })));
api.use((err, _req, res, _next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error('[api]', err);
  res.status(status).json({ error: status >= 500 ? 'Erreur interne du serveur.' : err.message });
});

app.use('/api', api);
app.use(express.static(config.publicDir, { maxAge: '1h' }));
app.get('/{*splat}', (_req, res) => res.sendFile(path.join(config.publicDir, 'index.html')));

app.listen(config.port, config.host, () => {
  console.log(`\n  Solocial tourne sur http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}\n`);
  startScheduler();
});
