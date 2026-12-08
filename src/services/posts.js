import { q } from '../db/index.js';
import { jsonParse } from '../lib/util.js';

const POST_SELECT = `
  SELECT p.*,
    pe.uuid AS pe_uuid, pe.handle AS pe_handle, pe.display_name AS pe_name, pe.avatar_seed AS pe_seed, pe.bio AS pe_bio,
    u.username AS u_handle, u.display_name AS u_name, u.avatar_seed AS u_seed, u.bio AS u_bio,
    a.uuid AS a_uuid, a.title AS a_title, a.link AS a_link, a.image_url AS a_image, a.summary AS a_summary, a.read_at AS a_read,
    f.uuid AS f_uuid, f.title AS f_title, f.site_url AS f_site, f.category AS f_category,
    EXISTS (SELECT 1 FROM likes l WHERE l.post_id = p.id AND l.persona_id IS NULL) AS liked
  FROM posts p
  JOIN users u ON u.id = p.user_id
  LEFT JOIN personas pe ON pe.id = p.persona_id
  LEFT JOIN articles a ON a.id = p.article_id
  LEFT JOIN feeds f ON f.id = a.feed_id`;

const domainOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

function authorOf(row) {
  return row.persona_id
    ? { type: 'persona', id: row.pe_uuid, handle: row.pe_handle, name: row.pe_name, avatarSeed: row.pe_seed, bio: row.pe_bio }
    : { type: 'user', handle: row.u_handle, name: row.u_name, avatarSeed: row.u_seed, bio: row.u_bio };
}

function toPost(row) {
  return {
    id: row.uuid,
    content: row.content,
    createdAt: row.created_at,
    editedAt: row.edited_at,
    likeCount: row.like_count,
    commentCount: row.comment_count,
    liked: !!row.liked,
    topics: jsonParse(row.topics, []),
    author: authorOf(row),
    article: row.article_id
      ? {
          id: row.a_uuid,
          title: row.a_title,
          link: row.a_link,
          image: row.a_image,
          summary: row.a_summary,
          read: !!row.a_read,
          source: row.f_title,
          feedId: row.f_uuid,
          domain: domainOf(row.a_link),
          category: row.f_category,
        }
      : null,
  };
}

export function getPost(userId, id) {
  const row = q.one(`${POST_SELECT} WHERE p.user_id = ? AND p.id = ?`, userId, id);
  return row ? toPost(row) : null;
}

/**
 * Posts du fil. fil : masque ce que l'utilisateur a écarté (membres non suivis ou en sourdine,
 * articles filtrés). feedId / category : posts qui partagent un article de cette source ou catégorie.
 * topic : posts étiquetés avec ce sujet, ou qui le mentionnent.
 */
export function listPosts(userId, { before = null, limit = 20, personaId = null, mine = false, fil = false, feedId = null, category = null, topic = null } = {}) {
  const where = ['p.user_id = ?'];
  const params = [userId];
  if (fil) where.push('(pe.id IS NULL OR (pe.followed = 1 AND pe.muted = 0))', '(a.id IS NULL OR a.filtered = 0)');
  if (feedId) {
    where.push('a.feed_id = ?');
    params.push(feedId);
  }
  if (category) {
    where.push('f.category = ?');
    params.push(category);
  }
  if (topic) {
    const t = String(topic).toLowerCase();
    const like = `%${t.replace(/[%_\\]/g, '\\$&')}%`;
    where.push("(EXISTS (SELECT 1 FROM json_each(p.topics) j WHERE lower(j.value) = ?) OR lower(p.content) LIKE ? ESCAPE '\\' OR lower(a.title) LIKE ? ESCAPE '\\')");
    params.push(t, like, like);
  }
  if (before) {
    where.push('p.id < ?');
    params.push(before);
  }
  if (personaId) {
    where.push('p.persona_id = ?');
    params.push(personaId);
  }
  if (mine) where.push('p.persona_id IS NULL');
  params.push(Math.min(50, limit));
  return q.all(`${POST_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.id DESC LIMIT ?`, ...params).map(toPost);
}

const COMMENT_SELECT = `
  SELECT c.*,
    pe.uuid AS pe_uuid, pe.handle AS pe_handle, pe.display_name AS pe_name, pe.avatar_seed AS pe_seed, pe.bio AS pe_bio,
    u.username AS u_handle, u.display_name AS u_name, u.avatar_seed AS u_seed, u.bio AS u_bio,
    po.uuid AS post_uuid, par.uuid AS parent_uuid,
    EXISTS (SELECT 1 FROM likes l WHERE l.comment_id = c.id AND l.persona_id IS NULL) AS liked
  FROM comments c
  JOIN users u ON u.id = c.user_id
  JOIN posts po ON po.id = c.post_id
  LEFT JOIN comments par ON par.id = c.parent_id
  LEFT JOIN personas pe ON pe.id = c.persona_id`;

function toComment(row) {
  return {
    id: row.uuid,
    postId: row.post_uuid,
    parentId: row.parent_uuid,
    content: row.content,
    createdAt: row.created_at,
    editedAt: row.edited_at,
    likeCount: row.like_count,
    liked: !!row.liked,
    author: authorOf(row),
  };
}

export function getComment(userId, id) {
  const row = q.one(`${COMMENT_SELECT} WHERE c.user_id = ? AND c.id = ?`, userId, id);
  return row ? toComment(row) : null;
}

export function listComments(userId, postId) {
  return q.all(`${COMMENT_SELECT} WHERE c.user_id = ? AND c.post_id = ? ORDER BY c.id`, userId, postId).map(toComment);
}

/** Fil de discussion compact, pour donner du contexte au LLM. */
// 6 derniers commentaires suffisent à éviter les redites ; chaque commentaire de plus est renvoyé
// au modèle à chaque nouvel appel sur ce fil.
export function threadForPrompt(postId, limit = 6) {
  return q
    .all(
      `SELECT c.content, COALESCE(pe.display_name, u.display_name) AS name FROM comments c
       JOIN users u ON u.id = c.user_id LEFT JOIN personas pe ON pe.id = c.persona_id
       WHERE c.post_id = ? ORDER BY c.id DESC LIMIT ?`,
      postId,
      limit
    )
    .reverse();
}
