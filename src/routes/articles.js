import { Router } from 'express';
import { q, now } from '../db/index.js';
import { HttpError, truncate } from '../lib/util.js';
import { idOf } from '../lib/ids.js';
import { rateLimit } from '../lib/auth.js';
import { viewerOf } from '../lib/bubble.js';
import { listArticles, getArticle, articleCounts, scopeWhere, unreadTotal, cachedFullText, cursorRow, markArticle, MARKS_JOIN, READ_AT } from '../services/articles.js';
import { rankedArticles, articleTopics } from '../services/ranking.js';
import { bumpInterests, needAI, getContext } from '../services/settings.js';
import { extractPage, blocksText } from '../services/reader.js';
import { summarizeArticle, digestArticles } from '../services/brain.js';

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
  // Entier entre 1 et 60 : un LIMIT négatif lèverait toute borne en SQLite, un décimal ferait échouer la requête.
  const limit = Math.min(60, Math.max(1, Math.trunc(Number(req.query.limit)) || 30));
  // « Pour toi » : les non lus classés selon les goûts de la personne au premier chargement.
  if (scope.view === 'foryou') {
    const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
    const snapshot = typeof req.query.snapshot === 'string' ? req.query.snapshot : null;
    return res.json({ ...rankedArticles(viewer, scope, { snapshot, offset, limit }), at: now() });
  }
  let before = null;
  if (req.query.before) {
    before = cursorRow(viewer, idOf('articles', String(req.query.before)));
    if (!before) return res.json({ articles: [], at: now() });
  }
  // at : heure du serveur, que « tout marquer comme lu » renvoie pour épargner les articles arrivés depuis.
  res.json({ articles: listArticles(viewer, scope, { before, limit }), at: now() });
});

router.get('/counts', (req, res) => res.json(articleCounts(viewerOf(req))));

/**
 * Tout marquer comme lu dans une portée. until : horodatage de chargement de la liste,
 * pour ne pas marquer les articles arrivés entre-temps et que la personne n'a pas vus.
 */
function parseUntil(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(raw)) {
    throw new HttpError(400, 'La borne temporelle est invalide.');
  }
  const date = new Date(`${raw.replace(' ', 'T')}Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 19).replace('T', ' ') !== raw) {
    throw new HttpError(400, 'La borne temporelle est invalide.');
  }
  return raw;
}

router.post('/read-all', (req, res) => {
  const viewer = viewerOf(req);
  const scope = readScope(req.bubbleId, { ...req.body, view: 'unread' });
  const { where, params } = scopeWhere(req.bubbleId, scope);
  const until = parseUntil(req.body.until);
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

function requireAiContext(bubbleId, msg) {
  needAI(bubbleId, msg);
  const ctx = getContext(bubbleId);
  if (!ctx) throw new HttpError(400, 'Aucun moteur IA valide disponible.');
  return ctx;
}

const summaryInFlight = new Map();
const digestCache = new Map();
// Résumés faits sans la page (illisible) : gardés un moment en mémoire seulement.
const partialSummaries = new Map();

/** Résumé IA en 3 points, mis en cache en base pour toute la bulle (0 jeton ensuite). */
router.post('/:id/summary', async (req, res) => {
  const row = bubbleArticle(req, req.params.id);
  if (row.ai_summary) return res.json({ summary: row.ai_summary, cached: true });
  const partial = partialSummaries.get(row.uuid);
  if (partial && partial.expires > Date.now()) return res.json({ summary: partial.summary, cached: true });
  const ctx = requireAiContext(req.bubbleId, 'pour résumer cet article');
  rateLimit(`summary:${req.user.id}`, 30, 3600_000);

  let job = summaryInFlight.get(row.id);
  if (!job) {
    job = (async () => {
      let text = row.summary || '';
      const cached = cachedFullText(row.id);
      let pageFailed = false;
      if (cached?.blocks?.length) {
        text = blocksText(cached.blocks) || text;
      } else if (row.link && text.length < 400) {
        try {
          const blocks = await extractPage(row.link);
          q.run('UPDATE articles SET full_text = ? WHERE id = ?', JSON.stringify({ source: 'page', blocks }), row.id);
          text = blocksText(blocks) || text;
        } catch (err) {
          console.warn(`[articles] Page de l'article ${row.id} illisible : ${err.message}`);
          // Résumer le seul titre n'apporterait rien : on refuse avant tout appel facturé.
          if (!text) throw new HttpError(422, "La page de l'article est illisible et le flux ne fournit aucun texte : rien à résumer.");
          pageFailed = true;
        }
      }
      const summary = await summarizeArticle(ctx, row.title, text || row.title);
      // La panne peut être passagère : ce résumé ne devient pas définitif, la page sera retentée plus tard.
      if (pageFailed) {
        if (partialSummaries.size >= 200) partialSummaries.delete(partialSummaries.keys().next().value);
        partialSummaries.set(row.uuid, { summary, expires: Date.now() + 15 * 60_000 });
      } else {
        q.run('UPDATE articles SET ai_summary = ? WHERE id = ?', summary, row.id);
      }
      return summary;
    })().finally(() => summaryInFlight.delete(row.id));
    summaryInFlight.set(row.id, job);
  }
  const summary = await job;
  res.json({ summary, cached: false });
});

/** Synthèse des derniers titres non lus (n'envoie que les titres pour économiser les jetons). */
router.post('/digest', async (req, res) => {
  const ctx = requireAiContext(req.bubbleId, 'pour obtenir cette synthèse');
  rateLimit(`digest:${req.user.id}`, 15, 3600_000);

  const scope = readScope(req.bubbleId, { ...req.body, view: 'unread' });
  const { where, params } = scopeWhere(req.bubbleId, scope);
  const rows = q.all(
    `SELECT a.id, a.title, f.title AS source FROM articles a JOIN feeds f ON f.id = a.feed_id ${MARKS_JOIN}
     WHERE ${where.join(' AND ')} ORDER BY a.sort_at DESC, a.id DESC LIMIT 15`,
    req.user.id,
    ...params
  );
  if (!rows.length) return res.json({ digest: 'Aucun article non lu dans cette sélection.', count: 0, cached: false });
  const cacheKey = `${req.bubbleId}:${scope.feedId || ''}:${scope.category || ''}:${rows.map((r) => r.id).join(',')}`;
  const hit = digestCache.get(cacheKey);
  if (hit && hit.expires > Date.now()) {
    return res.json({ digest: hit.digest, count: rows.length, cached: true });
  }
  const digest = await digestArticles(ctx, rows);
  if (digestCache.size >= 200) digestCache.delete(digestCache.keys().next().value);
  digestCache.set(cacheKey, { digest, expires: Date.now() + 15 * 60_000 });
  res.json({ digest, count: rows.length, cached: false });
});
