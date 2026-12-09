import { Router } from 'express';
import { q, now } from '../db/index.js';
import { HttpError, truncate } from '../lib/util.js';
import { idOf } from '../lib/ids.js';
import { rateLimit } from '../lib/auth.js';
import { viewerOf } from '../lib/bubble.js';
import { listArticles, getArticle, articleCounts, scopeWhere, unreadTotal, cachedFullText, cursorRow, markArticle, MARKS_JOIN, READ_AT } from '../services/articles.js';
import { rankedArticles, articleTopics } from '../services/ranking.js';
import { bumpInterests } from '../services/settings.js';
import { extractPage } from '../services/reader.js';

export const router = Router();

const VIEWS = ['unread', 'foryou', 'all', 'starred', 'filtered'];

/** Portée demandée : vue, source (UUID public) ou catégorie. */
function readScope(bubbleId, src) {
  const view = VIEWS.includes(src.view) ? src.view : 'unread';
  let feedId = null;
  if (src.feed) {
    feedId = q.one('SELECT id FROM feeds WHERE id = ? AND user_id = ?', idOf('feeds', String(src.feed)), bubbleId)?.id;
    if (!feedId) throw new HttpError(404, 'Source introuvable.');
  }
  const category = src.category ? String(src.category).slice(0, 30) : null;
  return { view, feedId, category };
}

const bubbleArticle = (req, uuid) => {
  const row = q.one('SELECT * FROM articles WHERE id = ? AND user_id = ?', idOf('articles', uuid), req.bubbleId);
  if (!row) throw new HttpError(404, "Cet article n'existe pas ou plus.");
  return row;
};

router.get('/', (req, res) => {
  const viewer = viewerOf(req);
  const scope = readScope(req.bubbleId, req.query);
  const limit = Number(req.query.limit) || 30;
  // « Pour toi » : les non lus classés selon les goûts de la personne (pagination par rang).
  if (scope.view === 'foryou') {
    const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
    return res.json({ ...rankedArticles(viewer, scope, { offset, limit: Math.min(60, limit) }), at: now() });
  }
  const before = req.query.before ? cursorRow(viewer, idOf('articles', String(req.query.before))) : null;
  // at : heure du serveur, que « tout marquer comme lu » renvoie pour épargner les articles arrivés depuis.
  res.json({ articles: listArticles(viewer, scope, { before, limit }), at: now() });
});

router.get('/counts', (req, res) => res.json(articleCounts(viewerOf(req))));

/**
 * Tout marquer comme lu dans une portée. until : horodatage de chargement de la liste,
 * pour ne pas marquer les articles arrivés entre-temps et que la personne n'a pas vus.
 */
router.post('/read-all', (req, res) => {
  const viewer = viewerOf(req);
  const scope = readScope(req.bubbleId, { ...req.body, view: 'unread' });
  const { where, params } = scopeWhere(req.bubbleId, scope);
  const until = typeof req.body.until === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(req.body.until) ? req.body.until : null;
  if (until) {
    where.push('a.created_at <= ?');
    params.push(until);
  }
  const t = now();
  const r = q.run(
    `INSERT INTO article_marks (user_id, article_id, read_set, read_at)
     SELECT ?, a.id, 1, ? FROM articles a JOIN feeds f ON f.id = a.feed_id ${MARKS_JOIN} WHERE ${where.join(' AND ')}
     ON CONFLICT (user_id, article_id) DO UPDATE SET read_set = 1, read_at = excluded.read_at`,
    viewer.id,
    t,
    viewer.id,
    ...params
  );
  res.json({ marked: r.changes, ...articleCounts(viewer) });
});

router.get('/:id', (req, res) => {
  const row = bubbleArticle(req, req.params.id);
  res.json({ article: getArticle(viewerOf(req), row.id) });
});

/**
 * Lu, enregistré : l'état de la personne seulement. opened : l'article a été ouvert dans le lecteur,
 * ce qui nourrit son profil d'intérêts (l'enregistrer aussi, davantage).
 */
router.patch('/:id', (req, res) => {
  const viewer = viewerOf(req);
  const row = bubbleArticle(req, req.params.id);
  const before = q.one(`SELECT ${READ_AT} AS read_at, m.starred_at FROM articles a ${MARKS_JOIN} WHERE a.id = ?`, viewer.id, row.id);
  markArticle(viewer.id, row.id, {
    read: req.body.read === undefined ? undefined : !!req.body.read,
    starred: req.body.starred === undefined ? undefined : !!req.body.starred,
  });
  if (req.body.opened && req.body.read && !before.read_at) bumpInterests(viewer.id, articleTopics(row.id), 0.15);
  if (req.body.starred && !before.starred_at) bumpInterests(viewer.id, articleTopics(row.id), 0.4);
  res.json({ article: getArticle(viewer, row.id), unread: unreadTotal(viewer) });
});

const readable = (msg) => String(msg).replace(/^Status code (\d+)$/, 'le site a répondu $1');

/**
 * Texte intégral : celui du flux s'il est complet, sinon extrait de la page (mis en cache pour toute la bulle).
 * from=page force l'extraction depuis le site (quand le flux ne donne qu'un extrait).
 */
router.get('/:id/full', async (req, res) => {
  const row = bubbleArticle(req, req.params.id);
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
