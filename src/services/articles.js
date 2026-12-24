// Le lecteur RSS : tous les articles reçus par la bulle, partagés ou non par les membres.
// Les articles sont communs à la bulle ; « lu » et « enregistré » sont propres à chaque personne (article_marks).
import { q, now } from '../db/index.js';
import { jsonParse } from '../lib/util.js';

const domainOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

/** État « lu » d'un article pour la personne jointe en m : son choix, sinon l'état par défaut de l'article. */
export const READ_AT = '(CASE WHEN m.read_set = 1 THEN m.read_at ELSE a.read_at END)';
/** Jointure de l'état de lecture : son paramètre (l'id de la personne) vient en premier. */
export const MARKS_JOIN = 'LEFT JOIN article_marks m ON m.article_id = a.id AND m.user_id = ?';

export const ARTICLE_SELECT = `
  SELECT a.id, a.uuid, a.title, a.link, a.summary, a.image_url, a.media_url, a.media_type, a.ai_summary, a.published_at, a.sort_at, a.filtered, a.feed_id,
    ${READ_AT} AS read_at, m.starred_at AS starred_at,
    a.full_text IS NOT NULL AS has_full,
    f.uuid AS f_uuid, f.title AS f_title, f.site_url AS f_site, f.url AS f_url, f.category AS f_category,
    (SELECT p.uuid FROM posts p WHERE p.article_id = a.id ORDER BY p.id LIMIT 1) AS post_uuid,
    (SELECT p.topics FROM posts p WHERE p.article_id = a.id ORDER BY p.id LIMIT 1) AS post_topics
  FROM articles a JOIN feeds f ON f.id = a.feed_id ${MARKS_JOIN}`;

export function toArticle(row) {
  return {
    id: row.uuid,
    title: row.title,
    link: row.link,
    summary: row.summary,
    image: row.image_url,
    media: row.media_url ? { url: row.media_url, type: row.media_type || 'audio/mpeg' } : null,
    aiSummary: row.ai_summary || null,
    publishedAt: row.published_at,
    sortAt: row.sort_at,
    read: !!row.read_at,
    starred: !!row.starred_at,
    filtered: !!row.filtered,
    hasFullText: !!row.has_full,
    domain: domainOf(row.link) || domainOf(row.f_site || row.f_url),
    feed: { id: row.f_uuid, title: row.f_title, siteUrl: row.f_site, category: row.f_category },
    postId: row.post_uuid,
  };
}

/**
 * Conditions communes à la liste et au « tout marquer comme lu ».
 * view : unread | all | starred | filtered ; feedId (interne) ou category pour restreindre.
 * Les paramètres renvoyés suivent celui de MARKS_JOIN.
 */
export function scopeWhere(bubbleId, { view = 'unread', feedId = null, category = null } = {}) {
  const where = ['a.user_id = ?'];
  const params = [bubbleId];
  if (view === 'filtered') where.push('a.filtered = 1');
  else where.push('a.filtered = 0');
  if (view === 'unread' || view === 'foryou') where.push(`${READ_AT} IS NULL`);
  if (view === 'starred') where.push('m.starred_at IS NOT NULL');
  if (feedId) {
    where.push('a.feed_id = ?');
    params.push(feedId);
  }
  if (category) {
    where.push('f.category = ?');
    params.push(category);
  }
  return { where, params };
}

export function listArticles(viewer, scope, { before = null, limit = 30 } = {}) {
  const { where, params } = scopeWhere(viewer.bubble, scope);
  const key = scope.view === 'starred' ? 'm.starred_at' : 'a.sort_at';
  const field = scope.view === 'starred' ? 'starred_at' : 'sort_at';
  if (before) {
    // Pagination stable : (clé de tri, id) strictement avant le dernier article affiché.
    where.push(`(${key} < ? OR (${key} = ? AND a.id < ?))`);
    params.push(before[field], before[field], before.id);
  }
  // Enregistrés : dans l'ordre où ils ont été mis de côté.
  return q.all(`${ARTICLE_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${key} DESC, a.id DESC LIMIT ?`, viewer.id, ...params, Math.min(60, limit)).map(toArticle);
}

/** Lignes brutes (pour le classement « Pour toi »). */
export function articleRows(viewer, scope, limit = 400) {
  const { where, params } = scopeWhere(viewer.bubble, scope);
  return q.all(`${ARTICLE_SELECT} WHERE ${where.join(' AND ')} ORDER BY a.sort_at DESC, a.id DESC LIMIT ?`, viewer.id, ...params, limit);
}

export function getArticle(viewer, id) {
  const row = q.one(`${ARTICLE_SELECT} WHERE a.user_id = ? AND a.id = ?`, viewer.id, viewer.bubble, id);
  return row ? toArticle(row) : null;
}

/** Curseur de pagination : la ligne de l'article, avec l'état de la personne. */
export const cursorRow = (viewer, id) =>
  q.one(`SELECT a.id, a.sort_at, m.starred_at FROM articles a ${MARKS_JOIN} WHERE a.id = ? AND a.user_id = ?`, viewer.id, id, viewer.bubble) || null;

export const unreadTotal = (viewer) =>
  q.one(`SELECT COUNT(*) AS n FROM articles a ${MARKS_JOIN} WHERE a.user_id = ? AND a.filtered = 0 AND ${READ_AT} IS NULL`, viewer.id, viewer.bubble).n;

/** Non lus par source et par catégorie, plus le total et le nombre d'enregistrés. */
export function articleCounts(viewer) {
  const rows = q.all(
    `SELECT f.uuid, f.category, COUNT(a.id) AS n FROM feeds f
     LEFT JOIN (articles a ${MARKS_JOIN}) ON a.feed_id = f.id AND a.filtered = 0 AND ${READ_AT} IS NULL
     WHERE f.user_id = ? GROUP BY f.id`,
    viewer.id,
    viewer.bubble
  );
  const feeds = {};
  const categories = Object.create(null);
  let total = 0;
  for (const r of rows) {
    feeds[r.uuid] = r.n;
    categories[r.category] = (categories[r.category] || 0) + r.n;
    total += r.n;
  }
  const starred = q.one(
    'SELECT COUNT(*) AS n FROM article_marks m JOIN articles a ON a.id = m.article_id WHERE m.user_id = ? AND a.user_id = ? AND m.starred_at IS NOT NULL AND a.filtered = 0',
    viewer.id,
    viewer.bubble
  ).n;
  const filtered = q.one('SELECT COUNT(*) AS n FROM articles WHERE user_id = ? AND filtered = 1', viewer.bubble).n;
  return { unread: total, feeds, categories, starred, filtered };
}

/** Lu / non lu, enregistré ou non : l'état d'une seule personne. */
export function markArticle(userId, articleId, { read, starred } = {}) {
  const cur = q.one('SELECT * FROM article_marks WHERE user_id = ? AND article_id = ?', userId, articleId);
  const def = q.one('SELECT read_at FROM articles WHERE id = ?', articleId)?.read_at ?? null;
  const readSet = read !== undefined ? 1 : cur?.read_set ?? 0;
  const readAt = read !== undefined ? (read ? (cur?.read_set ? cur.read_at : def) || now() : null) : cur?.read_at ?? null;
  const starredAt = starred !== undefined ? (starred ? cur?.starred_at || now() : null) : cur?.starred_at ?? null;
  q.run(
    `INSERT INTO article_marks (user_id, article_id, read_set, read_at, starred_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, article_id) DO UPDATE SET read_set = excluded.read_set, read_at = excluded.read_at, starred_at = excluded.starred_at`,
    userId,
    articleId,
    readSet,
    readAt,
    starredAt
  );
}

/** Texte intégral en cache (null s'il n'a pas encore été extrait). */
export const cachedFullText = (articleId) => jsonParse(q.one('SELECT full_text FROM articles WHERE id = ?', articleId)?.full_text, null);
