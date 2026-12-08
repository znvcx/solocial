// Le lecteur RSS : tous les articles reçus, partagés ou non par les membres.
import { q } from '../db/index.js';
import { jsonParse } from '../lib/util.js';

const domainOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

export const ARTICLE_SELECT = `
  SELECT a.id, a.uuid, a.title, a.link, a.summary, a.image_url, a.published_at, a.sort_at, a.read_at, a.starred_at, a.filtered,
    a.full_text IS NOT NULL AS has_full,
    f.uuid AS f_uuid, f.title AS f_title, f.site_url AS f_site, f.url AS f_url, f.category AS f_category,
    (SELECT p.uuid FROM posts p WHERE p.article_id = a.id ORDER BY p.id LIMIT 1) AS post_uuid
  FROM articles a JOIN feeds f ON f.id = a.feed_id`;

export function toArticle(row) {
  return {
    id: row.uuid,
    title: row.title,
    link: row.link,
    summary: row.summary,
    image: row.image_url,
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
 */
export function scopeWhere(userId, { view = 'unread', feedId = null, category = null } = {}) {
  const where = ['a.user_id = ?'];
  const params = [userId];
  if (view === 'filtered') where.push('a.filtered = 1');
  else where.push('a.filtered = 0');
  if (view === 'unread') where.push('a.read_at IS NULL');
  if (view === 'starred') where.push('a.starred_at IS NOT NULL');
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

export function listArticles(userId, scope, { before = null, limit = 30 } = {}) {
  const { where, params } = scopeWhere(userId, scope);
  if (before) {
    // Pagination stable : (date de tri, id) strictement avant le dernier article affiché.
    where.push('(a.sort_at < ? OR (a.sort_at = ? AND a.id < ?))');
    params.push(before.sort_at, before.sort_at, before.id);
  }
  // Enregistrés : dans l'ordre où ils ont été mis de côté.
  const order = scope.view === 'starred' ? 'a.starred_at DESC, a.id DESC' : 'a.sort_at DESC, a.id DESC';
  return q.all(`${ARTICLE_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`, ...params, Math.min(60, limit)).map(toArticle);
}

export function getArticle(userId, id) {
  const row = q.one(`${ARTICLE_SELECT} WHERE a.user_id = ? AND a.id = ?`, userId, id);
  return row ? toArticle(row) : null;
}

export const unreadTotal = (userId) => q.one('SELECT COUNT(*) AS n FROM articles WHERE user_id = ? AND read_at IS NULL AND filtered = 0', userId).n;

/** Non lus par source et par catégorie, plus le total et le nombre d'enregistrés. */
export function articleCounts(userId) {
  const rows = q.all(
    `SELECT f.uuid, f.category, COUNT(a.id) AS n FROM feeds f
     LEFT JOIN articles a ON a.feed_id = f.id AND a.read_at IS NULL AND a.filtered = 0
     WHERE f.user_id = ? GROUP BY f.id`,
    userId
  );
  const feeds = {};
  const categories = {};
  let total = 0;
  for (const r of rows) {
    feeds[r.uuid] = r.n;
    categories[r.category] = (categories[r.category] || 0) + r.n;
    total += r.n;
  }
  const starred = q.one('SELECT COUNT(*) AS n FROM articles WHERE user_id = ? AND starred_at IS NOT NULL AND filtered = 0', userId).n;
  const filtered = q.one('SELECT COUNT(*) AS n FROM articles WHERE user_id = ? AND filtered = 1', userId).n;
  return { unread: total, feeds, categories, starred, filtered };
}

/** Texte intégral en cache (null s'il n'a pas encore été extrait). */
export const cachedFullText = (articleId) => jsonParse(q.one('SELECT full_text FROM articles WHERE id = ?', articleId)?.full_text, null);
