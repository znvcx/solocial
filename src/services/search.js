// Recherche dans la bulle : articles reçus, posts et commentaires. Plein texte (FTS5) sans accents ni
// casse quand SQLite le permet, sinon une recherche simple par LIKE.
import { q } from '../db/index.js';
import { ftsEnabled } from '../db/migrate.js';
import { ARTICLE_SELECT, toArticle } from './articles.js';
import { getPost, getComment } from './posts.js';

const LIMIT = 20;

/** « Élections 2027 » → "élections"* AND "2027"* : chaque mot doit apparaître, en début de mot. */
function ftsQuery(raw) {
  const words = raw.match(/[\p{L}\p{N}]+/gu) || [];
  return words.slice(0, 8).map((w) => `"${w}"*`).join(' ');
}

const likeOf = (raw) => `%${raw.toLowerCase().replace(/[%_\\]/g, '\\$&')}%`;

function ids(table, cols, userId, raw) {
  if (ftsEnabled) {
    const match = ftsQuery(raw);
    if (!match) return [];
    return q
      .all(`SELECT t.id FROM ${table}_fts JOIN ${table} t ON t.id = ${table}_fts.rowid WHERE ${table}_fts MATCH ? AND t.user_id = ? ORDER BY rank LIMIT ?`, match, userId, LIMIT * 3)
      .map((r) => r.id);
  }
  const like = likeOf(raw);
  return q
    .all(`SELECT id FROM ${table} WHERE user_id = ? AND (${cols.map((c) => `lower(${c}) LIKE ? ESCAPE '\\'`).join(' OR ')}) ORDER BY id DESC LIMIT ?`, userId, ...cols.map(() => like), LIMIT * 3)
    .map((r) => r.id);
}

export function searchAll(viewer, raw) {
  const text = String(raw).trim().slice(0, 100);
  if (text.length < 2) return { query: text, articles: [], posts: [], comments: [] };
  const userId = viewer.bubble;

  const articleIds = ids('articles', ['title', 'summary'], userId, text);
  const articles = articleIds.length
    ? q.all(`${ARTICLE_SELECT} WHERE a.user_id = ? AND a.filtered = 0 AND a.id IN (${articleIds.map(() => '?').join(',')})`, viewer.id, userId, ...articleIds)
    : [];
  // Les plus pertinents d'abord (ordre du classement), puis on garde les 20 premiers.
  const rank = new Map(articleIds.map((id, i) => [id, i]));
  articles.sort((a, b) => rank.get(a.id) - rank.get(b.id));

  const posts = ids('posts', ['content'], userId, text).slice(0, LIMIT).map((id) => getPost(userId, id, viewer)).filter(Boolean);
  const comments = ids('comments', ['content'], userId, text)
    .slice(0, LIMIT)
    .map((id) => getComment(userId, id, viewer))
    .filter(Boolean);
  return { query: text, articles: articles.slice(0, LIMIT).map(toArticle), posts, comments };
}
