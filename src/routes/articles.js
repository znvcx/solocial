import { Router } from 'express';
import { q, now } from '../db/index.js';
import { HttpError, truncate } from '../lib/util.js';
import { idOf } from '../lib/ids.js';
import { rateLimit } from '../lib/auth.js';
import { listArticles, getArticle, articleCounts, scopeWhere, unreadTotal, cachedFullText } from '../services/articles.js';
import { extractPage } from '../services/reader.js';

export const router = Router();

const VIEWS = ['unread', 'all', 'starred', 'filtered'];

/** Portée demandée : vue, source (UUID public) ou catégorie. */
function readScope(userId, src) {
  const view = VIEWS.includes(src.view) ? src.view : 'unread';
  let feedId = null;
  if (src.feed) {
    feedId = q.one('SELECT id FROM feeds WHERE id = ? AND user_id = ?', idOf('feeds', String(src.feed)), userId)?.id;
    if (!feedId) throw new HttpError(404, 'Source introuvable.');
  }
  const category = src.category ? String(src.category).slice(0, 30) : null;
  return { view, feedId, category };
}

const ownArticle = (userId, uuid) => {
  const row = q.one('SELECT * FROM articles WHERE id = ? AND user_id = ?', idOf('articles', uuid), userId);
  if (!row) throw new HttpError(404, "Cet article n'existe pas ou plus.");
  return row;
};

router.get('/', (req, res) => {
  const scope = readScope(req.user.id, req.query);
  let before = null;
  if (req.query.before) {
    before = q.one('SELECT id, sort_at, starred_at FROM articles WHERE id = ? AND user_id = ?', idOf('articles', String(req.query.before)), req.user.id) || null;
  }
  // at : heure du serveur, que « tout marquer comme lu » renvoie pour épargner les articles arrivés depuis.
  res.json({ articles: listArticles(req.user.id, scope, { before, limit: Number(req.query.limit) || 30 }), at: now() });
});

router.get('/counts', (req, res) => res.json(articleCounts(req.user.id)));

/**
 * Tout marquer comme lu dans une portée. until : horodatage de chargement de la liste,
 * pour ne pas marquer les articles arrivés entre-temps et que l'utilisateur n'a pas vus.
 */
router.post('/read-all', (req, res) => {
  const scope = readScope(req.user.id, { ...req.body, view: 'unread' });
  const { where, params } = scopeWhere(req.user.id, scope);
  const until = typeof req.body.until === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(req.body.until) ? req.body.until : null;
  if (until) {
    where.push('a.created_at <= ?');
    params.push(until);
  }
  const r = q.run(`UPDATE articles SET read_at = ? WHERE id IN (SELECT a.id FROM articles a JOIN feeds f ON f.id = a.feed_id WHERE ${where.join(' AND ')})`, now(), ...params);
  res.json({ marked: r.changes, ...articleCounts(req.user.id) });
});

router.get('/:id', (req, res) => {
  const row = ownArticle(req.user.id, req.params.id);
  res.json({ article: getArticle(req.user.id, row.id) });
});

router.patch('/:id', (req, res) => {
  const row = ownArticle(req.user.id, req.params.id);
  if (req.body.read !== undefined) q.run('UPDATE articles SET read_at = ? WHERE id = ?', req.body.read ? row.read_at || now() : null, row.id);
  if (req.body.starred !== undefined) q.run('UPDATE articles SET starred_at = ? WHERE id = ?', req.body.starred ? row.starred_at || now() : null, row.id);
  res.json({ article: getArticle(req.user.id, row.id), unread: unreadTotal(req.user.id) });
});

const readable = (msg) => String(msg).replace(/^Status code (\d+)$/, 'le site a répondu $1');

/**
 * Texte intégral : celui du flux s'il est complet, sinon extrait de la page (mis en cache).
 * from=page force l'extraction depuis le site (quand le flux ne donne qu'un extrait).
 */
router.get('/:id/full', async (req, res) => {
  const row = ownArticle(req.user.id, req.params.id);
  const cached = cachedFullText(row.id);
  const forcePage = req.query.from === 'page' && cached?.source !== 'page';
  if (cached?.blocks && !forcePage) return res.json(cached);
  const fallback = row.summary ? [{ t: 'p', x: [row.summary] }] : [];
  if (!row.link) return res.json({ source: 'summary', blocks: fallback, error: "Cet article n'a pas de lien vers sa page." });
  rateLimit(`full:${req.user.id}`, 40, 10 * 60_000);
  try {
    const blocks = await extractPage(row.link);
    const data = { source: 'page', blocks };
    q.run('UPDATE articles SET full_text = ? WHERE id = ?', JSON.stringify(data), row.id);
    res.json(data);
  } catch (err) {
    // Le texte du flux reste la meilleure version disponible.
    if (cached?.blocks) return res.json({ ...cached, error: `La page du site n'a pas pu être lue (${truncate(readable(err.message), 160)}).` });
    res.json({ source: 'summary', blocks: fallback, error: `Le texte intégral n'a pas pu être récupéré (${truncate(readable(err.message), 160)}).` });
  }
});
