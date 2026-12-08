import { Router } from 'express';
import { q, now } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { resolveFeed, fetchFeed, previewFeed } from '../services/rss.js';
import { assertPublicUrl } from '../lib/net.js';
import { hasAI } from '../services/settings.js';
import { catalog, search, parseOpml } from '../services/discover.js';
import { enqueue } from '../engine/jobs.js';
import { rateLimit } from '../lib/auth.js';
import { idOf } from '../lib/ids.js';
import { applyFilters } from '../services/filters.js';
import { articleCounts } from '../services/articles.js';

export const router = Router();

const toFeed = (f) => ({
  id: f.uuid,
  url: f.url,
  title: f.title,
  siteUrl: f.site_url,
  category: f.category,
  active: !!f.active,
  lastFetchedAt: f.last_fetched_at,
  lastError: f.last_error,
  articles: f.articles ?? 0,
  posted: f.posted ?? 0,
  unread: f.unread ?? 0,
});

const SELECT = `SELECT f.*,
  (SELECT COUNT(*) FROM articles a WHERE a.feed_id = f.id) AS articles,
  (SELECT COUNT(*) FROM articles a WHERE a.feed_id = f.id AND a.status = 'posted') AS posted,
  (SELECT COUNT(*) FROM articles a WHERE a.feed_id = f.id AND a.read_at IS NULL AND a.filtered = 0) AS unread
  FROM feeds f`;

const cleanCategory = (c) => String(c || '').trim().slice(0, 30) || 'Divers';

const MAX_FEEDS = 150;
const withScheme = (raw) => (/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);

/** Ajoute un flux. validate = false pour un import OPML : on fait confiance au fichier, la lecture dira le reste. */
async function addFeed(userId, { url, category, title }, { validate = true } = {}) {
  if (q.one('SELECT COUNT(*) AS n FROM feeds WHERE user_id = ?', userId).n >= MAX_FEEDS) throw new HttpError(400, `Limite de ${MAX_FEEDS} flux atteinte.`);
  const raw = String(url || '').trim();
  if (!raw) throw new HttpError(400, "Colle l'adresse d'un flux RSS ou d'un site.");
  const found = validate ? await resolveFeed(withScheme(raw)) : { url: (await assertPublicUrl(withScheme(raw))).toString(), title: null, siteUrl: null };
  if (q.one('SELECT 1 FROM feeds WHERE user_id = ? AND url = ?', userId, found.url)) throw new HttpError(409, 'Tu suis déjà ce flux.');
  const r = q.run(
    'INSERT INTO feeds (user_id, url, title, site_url, category) VALUES (?, ?, ?, ?, ?)',
    userId,
    found.url,
    String(title || found.title || new URL(found.url).hostname).slice(0, 120),
    found.siteUrl,
    cleanCategory(category)
  );
  const feed = q.one('SELECT * FROM feeds WHERE id = ?', r.lastInsertRowid);
  // Première lecture tout de suite (sans bloquer la réponse) si un moteur IA est configuré.
  if (validate && hasAI(userId)) fetchFeed(feed, { initial: true });
  return feed;
}

router.get('/', (req, res) => {
  res.json({ feeds: q.all(`${SELECT} WHERE f.user_id = ? ORDER BY f.category, f.title`, req.user.id).map(toFeed) });
});

router.post('/', async (req, res) => {
  rateLimit(`add:${req.user.id}`, 60, 10 * 60_000);
  const feed = await addFeed(req.user.id, req.body);
  res.status(201).json({ feed: toFeed(feed) });
});

// ---------------------------------------------------------------- découverte

router.get('/catalog', (_req, res) => res.json({ groups: catalog() }));

router.get('/search', async (req, res) => {
  rateLimit(`search:${req.user.id}`, 40, 60_000);
  res.json(await search(String(req.query.q || ''), { locale: req.user.language || 'fr' }));
});

const previews = new Map();
router.get('/preview', async (req, res) => {
  rateLimit(`preview:${req.user.id}`, 60, 60_000);
  const url = String(req.query.url || '');
  const hit = previews.get(url);
  if (hit && Date.now() - hit.at < 15 * 60_000) return res.json(hit.data);
  try {
    const data = await previewFeed(url);
    previews.set(url, { at: Date.now(), data });
    if (previews.size > 300) previews.delete(previews.keys().next().value);
    res.json(data);
  } catch (err) {
    throw new HttpError(err.status || 400, err.status ? err.message : `Ce flux ne répond pas (${err.message}).`);
  }
});

/** Ajout groupé : chaque flux réussit ou échoue indépendamment. */
router.post('/bulk', async (req, res) => {
  // Chaque flux = plusieurs requêtes sortantes (validation, découverte) : on borne le débit.
  rateLimit(`bulk:${req.user.id}`, 10, 10 * 60_000);
  const list = Array.isArray(req.body.feeds) ? req.body.feeds.slice(0, 40) : [];
  const results = [];
  for (const item of list) {
    try {
      results.push({ url: item.url, ok: true, feed: toFeed(await addFeed(req.user.id, item)) });
    } catch (err) {
      results.push({ url: item.url, ok: false, error: err.message });
    }
  }
  res.json({ results });
});

router.post('/opml', async (req, res) => {
  rateLimit(`opml:${req.user.id}`, 6, 3600_000);
  const entries = parseOpml(String(req.body.opml || '')).slice(0, MAX_FEEDS);
  if (!entries.length) throw new HttpError(400, "Aucun abonnement trouvé dans ce fichier. Exporte-le en OPML depuis ton ancien lecteur RSS.");
  let added = 0;
  const errors = [];
  for (const e of entries) {
    try {
      await addFeed(req.user.id, e, { validate: false });
      added++;
    } catch (err) {
      if (err.status !== 409) errors.push(`${e.title || e.url} : ${err.message}`);
      if (/Limite/.test(err.message)) break;
    }
  }
  if (added && hasAI(req.user.id)) {
    for (const f of q.all('SELECT id FROM feeds WHERE user_id = ? AND last_fetched_at IS NULL LIMIT 20', req.user.id)) {
      enqueue(req.user.id, 'fetch_feed', { feedId: f.id, initial: true }, 1_000);
    }
  }
  res.json({ found: entries.length, added, errors: errors.slice(0, 10) });
});

// ---------------------------------------------------------------- export OPML

const xmlEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

/** Les abonnements au format OPML, lisible par tous les lecteurs RSS, rangés par catégorie. */
router.get('/opml', (req, res) => {
  const feeds = q.all('SELECT * FROM feeds WHERE user_id = ? ORDER BY category, title', req.user.id);
  const groups = feeds.reduce((acc, f) => ((acc[f.category] ||= []).push(f), acc), {});
  const outline = (f) =>
    `      <outline type="rss" text="${xmlEsc(f.title)}" title="${xmlEsc(f.title)}" xmlUrl="${xmlEsc(f.url)}"${f.site_url ? ` htmlUrl="${xmlEsc(f.site_url)}"` : ''}/>`;
  const body = Object.entries(groups)
    .map(([cat, list]) => `    <outline text="${xmlEsc(cat)}" title="${xmlEsc(cat)}">\n${list.map(outline).join('\n')}\n    </outline>`)
    .join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head>
    <title>Abonnements Solocial de ${xmlEsc(req.user.display_name)}</title>
    <dateCreated>${new Date().toUTCString()}</dateCreated>
  </head>
  <body>
${body}
  </body>
</opml>
`;
  res.set('Content-Type', 'text/x-opml; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="solocial-${req.user.username}.opml"`);
  res.send(xml);
});

// ---------------------------------------------------------------- filtres de mots-clés

const MAX_FILTERS = 100;
const toFilter = (r) => ({ id: r.uuid, term: r.term, mode: r.mode, feedId: r.f_uuid || null, feedTitle: r.f_title || null });
const listFilters = (userId) =>
  q.all('SELECT r.*, f.uuid AS f_uuid, f.title AS f_title FROM filters r LEFT JOIN feeds f ON f.id = r.feed_id WHERE r.user_id = ? ORDER BY r.mode, r.term', userId).map(toFilter);
const filtersPayload = (userId) => {
  const counts = articleCounts(userId);
  return { filters: listFilters(userId), filtered: counts.filtered, unread: counts.unread };
};

router.get('/filters', (req, res) => res.json(filtersPayload(req.user.id)));

router.post('/filters', (req, res) => {
  const userId = req.user.id;
  const term = String(req.body.term || '').trim().replace(/\s+/g, ' ');
  const mode = req.body.mode === 'only' ? 'only' : 'mute';
  if (term.length < 2 || term.length > 60) throw new HttpError(400, 'Un filtre fait entre 2 et 60 caractères.');
  if (q.one('SELECT COUNT(*) AS n FROM filters WHERE user_id = ?', userId).n >= MAX_FILTERS) throw new HttpError(400, `Limite de ${MAX_FILTERS} filtres atteinte.`);
  let feedId = null;
  if (req.body.feedId) {
    feedId = q.one('SELECT id FROM feeds WHERE id = ? AND user_id = ?', idOf('feeds', String(req.body.feedId)), userId)?.id;
    if (!feedId) throw new HttpError(404, 'Source introuvable.');
  }
  if (q.one('SELECT 1 FROM filters WHERE user_id = ? AND lower(term) = lower(?) AND mode = ? AND feed_id IS ?', userId, term, mode, feedId)) {
    throw new HttpError(409, 'Ce filtre existe déjà.');
  }
  q.run('INSERT INTO filters (user_id, feed_id, term, mode) VALUES (?, ?, ?, ?)', userId, feedId, term, mode);
  applyFilters(userId);
  res.status(201).json(filtersPayload(userId));
});

router.delete('/filters/:id', (req, res) => {
  const r = q.run('DELETE FROM filters WHERE id = ? AND user_id = ?', idOf('filters', req.params.id), req.user.id);
  if (!r.changes) throw new HttpError(404, 'Filtre introuvable.');
  applyFilters(req.user.id);
  res.json(filtersPayload(req.user.id));
});

router.patch('/:id', (req, res) => {
  const feed = q.one('SELECT * FROM feeds WHERE id = ? AND user_id = ?', idOf('feeds', req.params.id), req.user.id);
  if (!feed) throw new HttpError(404, 'Flux introuvable.');
  const category = req.body.category !== undefined ? cleanCategory(req.body.category) : feed.category;
  const active = req.body.active !== undefined ? (req.body.active ? 1 : 0) : feed.active;
  const title = req.body.title !== undefined ? String(req.body.title).trim().slice(0, 120) || feed.title : feed.title;
  q.run('UPDATE feeds SET category = ?, active = ?, title = ? WHERE id = ?', category, active, title, feed.id);
  res.json({ feed: toFeed(q.one(`${SELECT} WHERE f.id = ?`, feed.id)) });
});

router.post('/:id/refresh', async (req, res) => {
  rateLimit(`refresh:${req.user.id}`, 30, 10 * 60_000);
  const feed = q.one('SELECT * FROM feeds WHERE id = ? AND user_id = ?', idOf('feeds', req.params.id), req.user.id);
  if (!feed) throw new HttpError(404, 'Flux introuvable.');
  if (!hasAI(req.user.id)) throw new HttpError(400, 'Configure ton moteur IA avant de lire tes flux.');
  const result = await fetchFeed(feed, { initial: !feed.last_fetched_at });
  res.json({ result, feed: toFeed(q.one(`${SELECT} WHERE f.id = ?`, feed.id)) });
});

router.delete('/:id', (req, res) => {
  const r = q.run('DELETE FROM feeds WHERE id = ? AND user_id = ?', idOf('feeds', req.params.id), req.user.id);
  if (!r.changes) throw new HttpError(404, 'Flux introuvable.');
  // Ses filtres propres partent avec lui ; ceux qui visaient toutes les sources restent.
  applyFilters(req.user.id);
  res.json({ ok: true, at: now() });
});
