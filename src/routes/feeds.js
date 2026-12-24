import { Router } from 'express';
import { q, now } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { resolveFeed, fetchFeed, previewFeed } from '../services/rss.js';
import { assertPublicUrl } from '../lib/net.js';
import { hasAI, needAI } from '../services/settings.js';
import { catalog, search, parseOpml } from '../services/discover.js';
import { enqueue } from '../engine/jobs.js';
import { rateLimit } from '../lib/auth.js';
import { idOf } from '../lib/ids.js';
import { applyFilters } from '../services/filters.js';
import { articleCounts, MARKS_JOIN, READ_AT } from '../services/articles.js';
import { viewerOf, isAdmin } from '../lib/bubble.js';

export const router = Router();

const toFeed = (f, req) => ({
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
  addedBy: f.adder || null,
  // Une source se retire ou se règle par la personne qui l'a ajoutée, ou par l'hôte et ses co-hôtes.
  canEdit: req ? isAdmin(req.user) || f.added_by === req.user.id : false,
});

// Paramètre : l'id de la personne qui lit (ses non lus).
const SELECT = `SELECT f.*, ad.display_name AS adder,
  (SELECT COUNT(*) FROM articles a WHERE a.feed_id = f.id) AS articles,
  (SELECT COUNT(*) FROM articles a WHERE a.feed_id = f.id AND a.status = 'posted') AS posted,
  (SELECT COUNT(*) FROM articles a ${MARKS_JOIN} WHERE a.feed_id = f.id AND ${READ_AT} IS NULL AND a.filtered = 0) AS unread
  FROM feeds f LEFT JOIN users ad ON ad.id = f.added_by`;

const cleanCategory = (c) => String(c || '').trim().slice(0, 30) || 'Divers';

const MAX_FEEDS = 150;
const withScheme = (raw) => (/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);

/** Ajoute un flux. validate = false pour un import OPML : on fait confiance au fichier, la lecture dira le reste. */
async function addFeed(userId, { url, category, title }, { validate = true, addedBy = userId } = {}) {
  if (q.one('SELECT COUNT(*) AS n FROM feeds WHERE user_id = ?', userId).n >= MAX_FEEDS) throw new HttpError(400, `Limite de ${MAX_FEEDS} flux atteinte.`);
  const raw = String(url || '').trim();
  if (!raw) throw new HttpError(400, "Colle l'adresse d'un flux RSS ou d'un site.");
  const found = validate ? await resolveFeed(withScheme(raw)) : { url: (await assertPublicUrl(withScheme(raw))).toString(), title: null, siteUrl: null };
  if (q.one('SELECT 1 FROM feeds WHERE user_id = ? AND url = ?', userId, found.url)) throw new HttpError(409, 'Ta bulle suit déjà ce flux.');
  const r = q.run(
    `INSERT INTO feeds (user_id, added_by, url, title, site_url, category)
      SELECT ?, ?, ?, ?, ?, ?
      WHERE (SELECT COUNT(*) FROM feeds WHERE user_id = ?) < ?`,
    userId,
    addedBy,
    found.url,
    String(title || found.title || new URL(found.url).hostname).slice(0, 120),
    found.siteUrl,
    cleanCategory(category),
    userId,
    MAX_FEEDS
  );
  if (!r.changes) throw new HttpError(400, `Limite de ${MAX_FEEDS} flux atteinte.`);
  const feed = q.one('SELECT * FROM feeds WHERE id = ?', r.lastInsertRowid);
  // Première lecture tout de suite (sans bloquer la réponse) si un moteur IA est configuré.
  if (validate && hasAI(userId)) fetchFeed(feed, { initial: true }).catch((err) => console.error('[feeds] première lecture', err));
  return feed;
}

router.get('/', (req, res) => {
  res.json({ feeds: q.all(`${SELECT} WHERE f.user_id = ? ORDER BY f.category, f.title`, req.user.id, req.bubbleId).map((f) => toFeed(f, req)) });
});

const feedOf = (req, id) => q.one(`${SELECT} WHERE f.id = ?`, req.user.id, id);

/** Tout le monde peut enrichir la bulle d'une source ; elle profite à tous. */
router.post('/', async (req, res) => {
  rateLimit(`add:${req.user.id}`, 60, 10 * 60_000);
  const feed = await addFeed(req.bubbleId, req.body, { addedBy: req.user.id });
  res.status(201).json({ feed: toFeed(feedOf(req, feed.id), req) });
});

const adminOnly = (req, what = 'faire ça') => {
  if (!isAdmin(req.user)) throw new HttpError(403, `Seuls l’hôte de la bulle et ses co-hôtes peuvent ${what}.`);
};

/** Une source de la bulle que la personne a le droit de régler. */
const editableFeed = (req, uuid) => {
  const feed = q.one('SELECT * FROM feeds WHERE id = ? AND user_id = ?', idOf('feeds', uuid), req.bubbleId);
  if (!feed) throw new HttpError(404, 'Flux introuvable.');
  if (!isAdmin(req.user) && feed.added_by !== req.user.id) throw new HttpError(403, 'Seule la personne qui a ajouté cette source, ou l’hôte de la bulle, peut la régler.');
  return feed;
};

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
    // Une entrée nulle ou qui n'est pas un objet ferait échouer tout le lot (item.url sur null).
    if (!item || typeof item !== 'object') {
      results.push({ url: null, ok: false, error: 'Entrée de flux invalide.' });
      continue;
    }
    try {
      const feed = await addFeed(req.bubbleId, item, { addedBy: req.user.id });
      results.push({ url: item.url, ok: true, feed: toFeed(feedOf(req, feed.id), req) });
    } catch (err) {
      results.push({ url: item.url, ok: false, error: err.message });
    }
  }
  res.json({ results });
});

router.post('/opml', async (req, res) => {
  adminOnly(req, 'importer un fichier OPML');
  rateLimit(`opml:${req.user.id}`, 6, 3600_000);
  const entries = parseOpml(String(req.body.opml || '')).slice(0, MAX_FEEDS);
  if (!entries.length) throw new HttpError(400, "Aucun abonnement trouvé dans ce fichier. Exporte-le en OPML depuis ton ancien lecteur RSS.");
  let added = 0;
  const errors = [];
  for (const e of entries) {
    try {
      await addFeed(req.bubbleId, e, { validate: false, addedBy: req.user.id });
      added++;
    } catch (err) {
      if (err.status !== 409) errors.push(`${e.title || e.url} : ${err.message}`);
      if (/Limite/.test(err.message)) break;
    }
  }
  if (added && hasAI(req.bubbleId)) {
    for (const f of q.all('SELECT id FROM feeds WHERE user_id = ? AND last_fetched_at IS NULL LIMIT 20', req.bubbleId)) {
      enqueue(req.bubbleId, 'fetch_feed', { feedId: f.id, initial: true }, 1_000);
    }
  }
  res.json({ found: entries.length, added, errors: errors.slice(0, 10) });
});

// ---------------------------------------------------------------- export OPML

const xmlEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

/** Les abonnements au format OPML, lisible par tous les lecteurs RSS, rangés par catégorie. */
router.get('/opml', (req, res) => {
  const feeds = q.all('SELECT * FROM feeds WHERE user_id = ? ORDER BY category, title', req.bubbleId);
  const groups = feeds.reduce((acc, f) => ((acc[f.category] ||= []).push(f), acc), Object.create(null));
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
const filtersPayload = (req) => {
  const counts = articleCounts(viewerOf(req));
  return { filters: listFilters(req.bubbleId), filtered: counts.filtered, unread: counts.unread, canEdit: isAdmin(req.user) };
};

router.get('/filters', (req, res) => res.json(filtersPayload(req)));

// Les filtres valent pour toute la bulle (un article écarté n'est partagé par personne) : hôte et co-hôtes.
router.post('/filters', (req, res) => {
  adminOnly(req, 'gérer les filtres');
  const userId = req.bubbleId;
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
  res.status(201).json(filtersPayload(req));
});

router.delete('/filters/:id', (req, res) => {
  adminOnly(req, 'gérer les filtres');
  const r = q.run('DELETE FROM filters WHERE id = ? AND user_id = ?', idOf('filters', req.params.id), req.bubbleId);
  if (!r.changes) throw new HttpError(404, 'Filtre introuvable.');
  applyFilters(req.bubbleId);
  res.json(filtersPayload(req));
});

router.patch('/:id', (req, res) => {
  const feed = editableFeed(req, req.params.id);
  const category = req.body.category !== undefined ? cleanCategory(req.body.category) : feed.category;
  const active = req.body.active !== undefined ? (req.body.active ? 1 : 0) : feed.active;
  const title = req.body.title !== undefined ? String(req.body.title).trim().slice(0, 120) || feed.title : feed.title;
  q.run('UPDATE feeds SET category = ?, active = ?, title = ? WHERE id = ?', category, active, title, feed.id);
  res.json({ feed: toFeed(feedOf(req, feed.id), req) });
});

/** Lire une source tout de suite : tout le monde peut le demander (c'est la même lecture pour toute la bulle). */
router.post('/:id/refresh', async (req, res) => {
  rateLimit(`refresh:${req.user.id}`, 30, 10 * 60_000);
  const feed = q.one('SELECT * FROM feeds WHERE id = ? AND user_id = ?', idOf('feeds', req.params.id), req.bubbleId);
  if (!feed) throw new HttpError(404, 'Flux introuvable.');
  needAI(req.bubbleId, 'avant de lire tes flux');
  const result = await fetchFeed(feed, { initial: !feed.last_fetched_at });
  res.json({ result, feed: toFeed(feedOf(req, feed.id), req) });
});

router.delete('/:id', (req, res) => {
  const feed = editableFeed(req, req.params.id);
  q.run('DELETE FROM feeds WHERE id = ?', feed.id);
  // Ses filtres propres partent avec lui ; ceux qui visaient toutes les sources restent.
  applyFilters(req.bubbleId);
  res.json({ ok: true, at: now() });
});
