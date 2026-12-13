import { q } from '../db/index.js';
import { jsonParse } from '../lib/util.js';
import { avatarUrl } from './avatars.js';

// viewer : { id, bubble } — la personne qui lit (son like, son état de lecture) et sa bulle.
// Un viewer null (événement diffusé à toute la bulle) donne l'état neutre : pas liké, lecture par défaut.
const vid = (viewer) => viewer?.id ?? 0;

const POST_SELECT = `
  SELECT p.*,
    pe.uuid AS pe_uuid, pe.handle AS pe_handle, pe.display_name AS pe_name, pe.avatar_seed AS pe_seed, pe.bio AS pe_bio, pe.official AS pe_official,
    u.uuid AS u_uuid, u.username AS u_handle, u.display_name AS u_name, u.avatar_seed AS u_seed, u.avatar_file AS u_avatar, u.bio AS u_bio,
    a.uuid AS a_uuid, a.title AS a_title, a.link AS a_link, a.image_url AS a_image, a.summary AS a_summary,
    CASE WHEN am.read_set = 1 THEN am.read_at ELSE a.read_at END AS a_read,
    f.uuid AS f_uuid, f.title AS f_title, f.site_url AS f_site, f.category AS f_category,
    EXISTS (SELECT 1 FROM likes l WHERE l.post_id = p.id AND l.author_id = ?) AS liked,
    EXISTS (SELECT 1 FROM post_bookmarks pb WHERE pb.post_id = p.id AND pb.user_id = ?) AS bookmarked
  FROM posts p
  LEFT JOIN users u ON u.id = p.author_id
  LEFT JOIN personas pe ON pe.id = p.persona_id
  LEFT JOIN articles a ON a.id = p.article_id
  LEFT JOIN article_marks am ON am.article_id = a.id AND am.user_id = ?
  LEFT JOIN feeds f ON f.id = a.feed_id`;

const domainOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

function authorOf(row) {
  if (row.persona_id) return { type: 'persona', id: row.pe_uuid, handle: row.pe_handle, name: row.pe_name, avatarSeed: row.pe_seed, bio: row.pe_bio, official: !!row.pe_official };
  // Auteur humain : une personne de la bulle (compte supprimé entre-temps : son contenu part avec lui).
  return { type: 'user', id: row.u_uuid, handle: row.u_handle, name: row.u_name, avatarSeed: row.u_seed, avatar: avatarUrl(row.u_avatar), bio: row.u_bio };
}

export const REACTION_EMOJIS = ['👍', '😂', '🤔', '🔥', '👏'];

function loadReactions(col, ids, viewer) {
  const map = new Map();
  if (!ids.length) return map;
  const v = vid(viewer);
  const rows = q.all(
    `SELECT ${col} AS target_id, emoji, COUNT(*) AS n, MAX(CASE WHEN user_id = ? THEN 1 ELSE 0 END) AS mine
     FROM reactions WHERE ${col} IN (${ids.map(() => '?').join(',')})
     GROUP BY ${col}, emoji ORDER BY MIN(id)`,
    v,
    ...ids
  );
  for (const r of rows) {
    let list = map.get(r.target_id);
    if (!list) map.set(r.target_id, (list = []));
    list.push({ emoji: r.emoji, count: r.n, mine: !!r.mine });
  }
  return map;
}

function loadPolls(rows, viewer) {
  const withPoll = rows.filter((r) => r.poll_json);
  const map = new Map();
  if (!withPoll.length) return map;
  const v = vid(viewer);
  const ids = withPoll.map((r) => r.id);
  const votes = q.all(
    `SELECT post_id, option_index, COUNT(*) AS n, MAX(CASE WHEN user_id = ? THEN 1 ELSE 0 END) AS mine
     FROM poll_votes WHERE post_id IN (${ids.map(() => '?').join(',')})
     GROUP BY post_id, option_index`,
    v,
    ...ids
  );
  const byPost = new Map();
  for (const row of votes) {
    let list = byPost.get(row.post_id);
    if (!list) byPost.set(row.post_id, (list = []));
    list.push(row);
  }
  for (const r of withPoll) {
    const parsed = jsonParse(r.poll_json, null);
    if (!parsed?.options?.length) continue;
    const pVotes = byPost.get(r.id) || [];
    const counts = parsed.options.map((_, i) => pVotes.find((x) => x.option_index === i)?.n || 0);
    const myRow = pVotes.find((x) => x.mine);
    map.set(r.id, {
      options: parsed.options,
      counts,
      totalVotes: counts.reduce((a, b) => a + b, 0),
      myVote: myRow ? myRow.option_index : null,
    });
  }
  return map;
}

export function toPost(row, { reactions = [], poll = null } = {}) {
  return {
    id: row.uuid,
    content: row.content,
    createdAt: row.created_at,
    editedAt: row.edited_at,
    likeCount: row.like_count,
    commentCount: row.comment_count,
    liked: !!row.liked,
    bookmarked: !!row.bookmarked,
    noAi: !!row.no_ai,
    poll,
    reactions,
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

export function hydratePosts(rows, viewer) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const rx = loadReactions('post_id', ids, viewer);
  const polls = loadPolls(rows, viewer);
  return rows.map((r) => toPost(r, { reactions: rx.get(r.id) || [], poll: polls.get(r.id) || null }));
}

function orderedById(ids, rows, mapFn) {
  const byId = new Map(rows.map((r) => [r.id, mapFn(r)]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

export function getPost(bubbleId, id, viewer = null) {
  const v = vid(viewer);
  const row = q.one(`${POST_SELECT} WHERE p.user_id = ? AND p.id = ?`, v, v, v, bubbleId, id);
  return row ? hydratePosts([row], viewer)[0] : null;
}

/** Charge plusieurs posts en une seule requête, en conservant l'ordre des identifiants donnés. */
export function getPostsByIds(bubbleId, ids, viewer = null) {
  if (!ids.length) return [];
  const v = vid(viewer);
  const rows = q.all(`${POST_SELECT} WHERE p.user_id = ? AND p.id IN (${ids.map(() => '?').join(',')})`, v, v, v, bubbleId, ...ids);
  const hydrated = hydratePosts(rows, viewer);
  const byId = new Map(rows.map((r, i) => [r.id, hydrated[i]]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

/**
 * Conditions du fil d'une personne : sans les membres IA en sourdine ou qu'elle ne suit pas,
 * sans les articles écartés par les filtres, ni les posts qu'elle a écartés (« moins de ce genre »).
 */
export function filWhere(viewerId) {
  return {
    where: [
      `(pe.id IS NULL OR (pe.muted = 0 AND NOT EXISTS (SELECT 1 FROM persona_unfollows x WHERE x.persona_id = pe.id AND x.user_id = ?)))`,
      '(a.id IS NULL OR a.filtered = 0)',
      'NOT EXISTS (SELECT 1 FROM post_hides h WHERE h.post_id = p.id AND h.user_id = ?)',
    ],
    params: [viewerId, viewerId],
  };
}

/**
 * Posts de la bulle, du plus récent au plus ancien. fil : le fil de la personne (voir filWhere).
 * feedId / category : posts qui partagent un article de cette source ou catégorie.
 * topic : posts étiquetés avec ce sujet, ou qui le mentionnent. authorId : posts d'un humain ; personaId : d'un membre IA.
 */
export function listPosts(viewer, { before = null, limit = 20, personaId = null, authorId = null, fil = false, feedId = null, category = null, topic = null, saved = false, raw = false } = {}) {
  const where = ['p.user_id = ?'];
  const params = [viewer.bubble];
  if (fil) {
    const f = filWhere(viewer.id);
    where.push(...f.where);
    params.push(...f.params);
  }
  if (saved) {
    where.push('EXISTS (SELECT 1 FROM post_bookmarks pb WHERE pb.post_id = p.id AND pb.user_id = ?)');
    params.push(viewer.id);
  }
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
  if (authorId) {
    where.push('p.persona_id IS NULL AND p.author_id = ?');
    params.push(authorId);
  }
  params.push(Math.min(raw ? 600 : 50, limit));
  const v = vid(viewer);
  const rows = q.all(`${POST_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.id DESC LIMIT ?`, v, v, v, ...params);
  return raw ? rows : hydratePosts(rows, viewer);
}

/** Candidats du fil « Pour toi » : les posts des derniers jours, bruts (le classement est fait par ranking.js). */
export function recentFilRows(viewer, { at, days = 10, limit = 500 }) {
  const f = filWhere(viewer.id);
  return q.all(
    `${POST_SELECT} WHERE p.user_id = ? AND p.created_at <= ? AND p.created_at >= datetime(?, ?) AND ${f.where.join(' AND ')}
     ORDER BY p.id DESC LIMIT ?`,
    viewer.id,
    viewer.id,
    viewer.id,
    viewer.bubble,
    at,
    at,
    `-${Number(days)} days`,
    ...f.params,
    limit
  );
}

const COMMENT_SELECT = `
  SELECT c.*,
    pe.uuid AS pe_uuid, pe.handle AS pe_handle, pe.display_name AS pe_name, pe.avatar_seed AS pe_seed, pe.bio AS pe_bio, pe.official AS pe_official,
    u.uuid AS u_uuid, u.username AS u_handle, u.display_name AS u_name, u.avatar_seed AS u_seed, u.avatar_file AS u_avatar, u.bio AS u_bio,
    po.uuid AS post_uuid, par.uuid AS parent_uuid, tu.uuid AS to_uuid,
    EXISTS (SELECT 1 FROM likes l WHERE l.comment_id = c.id AND l.author_id = ?) AS liked
  FROM comments c
  LEFT JOIN users u ON u.id = c.author_id
  JOIN posts po ON po.id = c.post_id
  LEFT JOIN comments par ON par.id = c.parent_id
  LEFT JOIN personas pe ON pe.id = c.persona_id
  -- L'humain à qui s'adresse un membre : celui à qui il répond, sinon l'auteur humain du post.
  LEFT JOIN users tu ON c.persona_id IS NOT NULL AND tu.id = CASE WHEN c.parent_id IS NULL THEN po.author_id ELSE par.author_id END`;

function toComment(row, reactions = []) {
  return {
    id: row.uuid,
    postId: row.post_uuid,
    parentId: row.parent_uuid,
    content: row.content,
    createdAt: row.created_at,
    editedAt: row.edited_at,
    likeCount: row.like_count,
    liked: !!row.liked,
    reactions,
    author: authorOf(row),
    to: row.to_uuid || null,
  };
}

function hydrateComments(rows, viewer) {
  if (!rows.length) return [];
  const rx = loadReactions('comment_id', rows.map((r) => r.id), viewer);
  return rows.map((r) => toComment(r, rx.get(r.id) || []));
}

export function getComment(bubbleId, id, viewer = null) {
  const row = q.one(`${COMMENT_SELECT} WHERE c.user_id = ? AND c.id = ?`, vid(viewer), bubbleId, id);
  return row ? hydrateComments([row], viewer)[0] : null;
}

/** Charge plusieurs commentaires en une seule requête, en conservant l'ordre des identifiants donnés. */
export function getCommentsByIds(bubbleId, ids, viewer = null) {
  if (!ids.length) return [];
  const rows = q.all(`${COMMENT_SELECT} WHERE c.user_id = ? AND c.id IN (${ids.map(() => '?').join(',')})`, vid(viewer), bubbleId, ...ids);
  const hydrated = hydrateComments(rows, viewer);
  const byId = new Map(rows.map((r, i) => [r.id, hydrated[i]]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

export function listComments(viewer, postId) {
  const rows = q.all(`${COMMENT_SELECT} WHERE c.user_id = ? AND c.post_id = ? ORDER BY c.id`, vid(viewer), viewer.bubble, postId);
  return hydrateComments(rows, viewer);
}

/** Fil de discussion compact, pour donner du contexte au LLM. */
// 6 derniers commentaires suffisent à éviter les redites ; chaque commentaire de plus est renvoyé
// au modèle à chaque nouvel appel sur ce fil.
export function threadForPrompt(postId, limit = 6) {
  return q
    .all(
      `SELECT c.content, COALESCE(pe.display_name, u.display_name) AS name FROM comments c
       LEFT JOIN users u ON u.id = c.author_id LEFT JOIN personas pe ON pe.id = c.persona_id
       WHERE c.post_id = ? ORDER BY c.id DESC LIMIT ?`,
      postId,
      limit
    )
    .reverse();
}
