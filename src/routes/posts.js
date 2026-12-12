import { Router } from 'express';
import { q, tx, now } from '../db/index.js';
import { HttpError, jsonParse } from '../lib/util.js';
import { enqueue } from '../engine/jobs.js';
import { onUserLike } from '../engine/mirror.js';
import { getPost, listPosts, listComments, getComment, REACTION_EMOJIS } from '../services/posts.js';
import { rankedFil } from '../services/ranking.js';
import { hasAI, bumpInterests } from '../services/settings.js';
import { notify, notifyMentions } from '../services/notifications.js';
import { idOf, uuidOf } from '../lib/ids.js';
import { rateLimit } from '../lib/auth.js';
import { feel } from '../services/relations.js';
import { LIKE_DELTA, HIDE_DELTA } from '../services/tone.js';
import { emitBubble, isAdmin, viewerOf } from '../lib/bubble.js';

export const router = Router();

/** Post de la bulle depuis l'UUID public (404 s'il n'existe pas ou n'est pas dans la bulle). */
const bubblePost = (req, uuid) => {
  const post = q.one('SELECT * FROM posts WHERE id = ? AND user_id = ?', idOf('posts', uuid), req.bubbleId);
  if (!post) throw new HttpError(404, "Ce post n'existe pas ou plus.");
  return post;
};
const isAuthor = (req, row) => !row.persona_id && row.author_id === req.user.id;
const TIME_RE = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/;

/**
 * Le fil. mode=pourtoi : classé pour la personne (at + offset pour les pages suivantes) ;
 * sinon chronologique (before). Un fil filtré (source, catégorie, sujet) est toujours chronologique.
 */
router.get('/', (req, res) => {
  const viewer = viewerOf(req);
  const before = req.query.before ? idOf('posts', String(req.query.before)) : null;
  let feedId = null;
  if (req.query.feed) {
    feedId = q.one('SELECT id FROM feeds WHERE id = ? AND user_id = ?', idOf('feeds', String(req.query.feed)), req.bubbleId)?.id;
    if (!feedId) throw new HttpError(404, 'Source introuvable.');
  }
  const category = req.query.category ? String(req.query.category).slice(0, 30) : null;
  const topic = req.query.topic ? String(req.query.topic).trim().slice(0, 40) : null;
  const saved = req.query.saved === '1' || req.query.saved === 'true';
  if (req.query.mode === 'pourtoi' && !before && !feedId && !category && !topic && !saved) {
    const at = TIME_RE.test(String(req.query.at || '')) ? String(req.query.at) : now();
    const offset = Math.max(0, Math.min(2000, Number.parseInt(req.query.offset, 10) || 0));
    return res.json(rankedFil(viewer, { at, offset, username: req.user.username }));
  }
  res.json({ posts: listPosts(viewer, { before, limit: 20, fil: true, feedId, category, topic, saved }) });
});

router.get('/:id', (req, res) => {
  const row = bubblePost(req, req.params.id);
  const viewer = viewerOf(req);
  res.json({ post: getPost(req.bubbleId, row.id, viewer), comments: listComments(viewer, row.id) });
});

const readContent = (body, max, what) => {
  const content = String(body.content || '').trim();
  if (!content) throw new HttpError(400, what === 'post' ? 'Écris quelque chose avant de publier.' : 'Ton commentaire est vide.');
  if (content.length > max) throw new HttpError(400, what === 'post' ? `Un post est limité à ${max} caractères.` : `Un commentaire est limité à ${max} caractères.`);
  return content;
};

/** Votes locaux (0 jeton) des personas actifs sur un sondage, selon leur propension à être d'accord. */
function castPersonaPollVotes(bubbleId, postId, options) {
  const personas = q.all('SELECT id, agreeableness, avatar_seed FROM personas WHERE user_id = ? AND muted = 0 AND official = 0 LIMIT 12', bubbleId);
  for (const p of personas) {
    // Choix déterministe mais varié selon le persona et la taille du sondage (0 jeton).
    const hash = [...String(p.avatar_seed || p.id)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, postId);
    const idx = p.agreeableness >= 70 && hash % 3 === 0 ? 0 : hash % options.length;
    q.run('INSERT OR IGNORE INTO poll_votes (post_id, persona_id, option_index) VALUES (?, ?, ?)', postId, p.id, idx);
  }
}

router.post('/', (req, res) => {
  const content = readContent(req.body, 1000, 'post');
  const noAi = !!req.body.noAi;
  if (!noAi && !hasAI(req.bubbleId)) throw new HttpError(400, 'Configure ton moteur IA pour que ta bulle puisse te répondre.');
  let articleId = null;
  if (req.body.articleId) {
    const art = q.one('SELECT id FROM articles WHERE id = ? AND user_id = ?', idOf('articles', String(req.body.articleId)), req.bubbleId);
    if (!art) throw new HttpError(404, 'Article introuvable.');
    articleId = art.id;
  }
  let pollJson = null;
  let pollOptions = null;
  if (req.body.poll) {
    const raw = Array.isArray(req.body.poll.options) ? req.body.poll.options : [];
    const seen = new Set();
    pollOptions = [];
    for (const item of raw) {
      const opt = String(item || '').trim().slice(0, 80);
      const key = opt.toLowerCase();
      if (opt && !seen.has(key)) {
        seen.add(key);
        pollOptions.push(opt);
      }
    }
    if (pollOptions.length < 2 || pollOptions.length > 4) {
      throw new HttpError(400, 'Un sondage doit contenir entre 2 et 4 options distinctes.');
    }
    pollJson = JSON.stringify({ options: pollOptions });
  }
  // Chaque post déclenche une vague de réactions sur les moteurs de l'hôte : un plafond raisonnable par personne.
  rateLimit(`post:${req.user.id}`, 40, 3600_000);
  const postId = tx(() => {
    const r = q.run(
      'INSERT INTO posts (user_id, author_id, article_id, content, no_ai, poll_json) VALUES (?, ?, ?, ?, ?, ?)',
      req.bubbleId,
      req.user.id,
      articleId,
      content,
      noAi ? 1 : 0,
      pollJson
    );
    if (pollOptions && !noAi) castPersonaPollVotes(req.bubbleId, r.lastInsertRowid, pollOptions);
    return r.lastInsertRowid;
  });
  if (!noAi) enqueue(req.bubbleId, 'analyze_user_post', { postId });
  notifyMentions(req.bubbleId, content, { actorId: req.user.id, postId });
  emitBubble(req.bubbleId, 'post:new', { post: getPost(req.bubbleId, postId) }, { except: req.user.id });
  res.status(201).json({ post: getPost(req.bubbleId, postId, viewerOf(req)) });
});

/** Corriger son post : le texte change, les réactions déjà reçues restent. */
router.patch('/:id', (req, res) => {
  const post = bubblePost(req, req.params.id);
  if (!isAuthor(req, post)) throw new HttpError(403, 'Tu ne peux modifier que tes propres posts.');
  const content = readContent(req.body, 1000, 'post');
  if (content !== post.content) {
    q.run('UPDATE posts SET content = ?, edited_at = ? WHERE id = ?', content, now(), post.id);
    notifyMentions(req.bubbleId, content, { actorId: req.user.id, postId: post.id });
  }
  res.json({ post: getPost(req.bubbleId, post.id, viewerOf(req)) });
});

/** Son propre post ; l'hôte et ses co-hôtes peuvent aussi retirer n'importe quel post de la bulle (modération). */
router.delete('/:id', (req, res) => {
  const post = bubblePost(req, req.params.id);
  if (!isAuthor(req, post) && !isAdmin(req.user)) throw new HttpError(403, 'Tu ne peux supprimer que tes propres posts.');
  q.run('DELETE FROM posts WHERE id = ?', post.id);
  emitBubble(req.bubbleId, 'post:removed', { postId: post.uuid }, { except: req.user.id });
  res.json({ ok: true });
});

router.post('/:id/like', (req, res) => {
  const me = req.user.id;
  const post = bubblePost(req, req.params.id);
  const liked = tx(() => {
    const del = q.run('DELETE FROM likes WHERE post_id = ? AND author_id = ?', post.id, me);
    if (del.changes) {
      q.run('UPDATE posts SET like_count = MAX(0, like_count - 1) WHERE id = ?', post.id);
      return false;
    }
    q.run('INSERT INTO likes (user_id, post_id, author_id) VALUES (?, ?, ?)', req.bubbleId, post.id, me);
    q.run('UPDATE posts SET like_count = like_count + 1 WHERE id = ?', post.id);
    return true;
  });
  const likeCount = q.one('SELECT like_count FROM posts WHERE id = ?', post.id).like_count;
  // Un like rapproche un peu du membre qui a écrit (un like retiré, un peu moins).
  if (post.persona_id) feel(me, post.persona_id, liked ? LIKE_DELTA : -LIKE_DELTA);
  if (liked) {
    if (!isAuthor(req, post)) onUserLike(me, post);
    if (!post.persona_id) notify(post.author_id, 'like', { actorId: me, postId: post.id });
  }
  emitBubble(req.bubbleId, 'like', { postId: post.uuid, likeCount }, { except: me });
  res.json({ liked, likeCount });
});

/** Enregistrer / retirer un post de ses favoris (par personne, 0 jeton). */
router.post('/:id/bookmark', (req, res) => {
  const post = bubblePost(req, req.params.id);
  const del = q.run('DELETE FROM post_bookmarks WHERE user_id = ? AND post_id = ?', req.user.id, post.id);
  if (del.changes) return res.json({ bookmarked: false });
  q.run('INSERT OR IGNORE INTO post_bookmarks (user_id, post_id) VALUES (?, ?)', req.user.id, post.id);
  res.json({ bookmarked: true });
});

/** Voter sur un sondage (0 jeton). */
router.post('/:id/vote', (req, res) => {
  rateLimit(`vote:${req.user.id}`, 120, 3600_000);
  const post = bubblePost(req, req.params.id);
  const poll = jsonParse(post.poll_json, null);
  if (!poll?.options?.length) throw new HttpError(400, 'Ce post ne contient pas de sondage.');
  const idx = Number.parseInt(req.body.optionIndex, 10);
  if (!Number.isInteger(idx) || idx < 0 || idx >= poll.options.length) throw new HttpError(400, 'Option de sondage invalide.');
  q.run(
    `INSERT INTO poll_votes (post_id, user_id, option_index) VALUES (?, ?, ?)
     ON CONFLICT (post_id, IFNULL(user_id, 0), IFNULL(persona_id, 0)) DO UPDATE SET option_index = excluded.option_index`,
    post.id,
    req.user.id,
    idx
  );
  const updated = getPost(req.bubbleId, post.id, viewerOf(req));
  emitBubble(req.bubbleId, 'post:poll', { postId: post.uuid, poll: updated.poll }, { except: req.user.id });
  res.json({ poll: updated.poll });
});

function toggleReaction(req, targetCol, targetId, postUuid, commentUuid = null) {
  rateLimit(`react:${req.user.id}`, 180, 3600_000);
  const emoji = String(req.body.emoji || '').trim();
  if (!REACTION_EMOJIS.includes(emoji)) throw new HttpError(400, 'Réaction non prise en charge.');
  const del = q.run(`DELETE FROM reactions WHERE ${targetCol} = ? AND user_id = ? AND emoji = ?`, targetId, req.user.id, emoji);
  if (!del.changes) {
    q.run(`INSERT OR IGNORE INTO reactions (bubble_id, ${targetCol}, user_id, emoji) VALUES (?, ?, ?, ?)`, req.bubbleId, targetId, req.user.id, emoji);
  }
  const rows = q.all(
    `SELECT emoji, COUNT(*) AS n, MAX(CASE WHEN user_id = ? THEN 1 ELSE 0 END) AS mine
     FROM reactions WHERE ${targetCol} = ? GROUP BY emoji ORDER BY MIN(id)`,
    req.user.id,
    targetId
  );
  const reactions = rows.map((r) => ({ emoji: r.emoji, count: r.n, mine: !!r.mine }));
  emitBubble(req.bubbleId, 'reaction', { postId: postUuid, commentId: commentUuid, reactions: rows.map((r) => ({ emoji: r.emoji, count: r.n })) }, { except: req.user.id });
  return reactions;
}

router.post('/:id/react', (req, res) => {
  const post = bubblePost(req, req.params.id);
  res.json({ reactions: toggleReaction(req, 'post_id', post.id, post.uuid) });
});

/**
 * « Moins de ce genre » : le post quitte le fil de la personne et ses sujets perdent du poids dans son profil.
 * undo : on revient en arrière (le post revient, le profil est rétabli).
 */
router.post('/:id/hide', (req, res) => {
  const post = bubblePost(req, req.params.id);
  const topics = jsonParse(post.topics, []);
  if (req.body.undo) {
    const r = q.run('DELETE FROM post_hides WHERE user_id = ? AND post_id = ?', req.user.id, post.id);
    if (r.changes) bumpInterests(req.user.id, topics, 0.6);
    if (r.changes && post.persona_id) feel(req.user.id, post.persona_id, -HIDE_DELTA);
    return res.json({ hidden: false });
  }
  const r = q.run('INSERT OR IGNORE INTO post_hides (user_id, post_id) VALUES (?, ?)', req.user.id, post.id);
  if (r.changes) bumpInterests(req.user.id, topics, -0.6);
  if (r.changes && post.persona_id) feel(req.user.id, post.persona_id, HIDE_DELTA);
  res.json({ hidden: true, topics });
});

/** Montrer un post à un ou plusieurs proches, avec un mot : ils le reçoivent en notification. */
router.post('/:id/send', (req, res) => {
  const post = bubblePost(req, req.params.id);
  rateLimit(`send:${req.user.id}`, 60, 3600_000);
  const to = (Array.isArray(req.body.to) ? req.body.to : [req.body.to]).filter(Boolean).slice(0, 24);
  if (!to.length) throw new HttpError(400, 'Choisis au moins un proche.');
  const note = String(req.body.note || '').trim().slice(0, 200) || null;
  let sent = 0;
  for (const uuid of to) {
    const target = q.one('SELECT id FROM users WHERE id = ? AND bubble_id = ?', idOf('users', String(uuid)), req.bubbleId);
    if (!target || target.id === req.user.id) continue;
    notify(target.id, 'share', { actorId: req.user.id, postId: post.id, note });
    sent++;
  }
  if (!sent) throw new HttpError(404, 'Personne à qui l’envoyer dans ta bulle.');
  res.json({ sent });
});

router.post('/:id/comments', (req, res) => {
  const me = req.user.id;
  const post = bubblePost(req, req.params.id);
  const content = readContent(req.body, 600, 'comment');
  rateLimit(`comment:${me}`, 120, 3600_000);
  let parent = null;
  if (req.body.parentId) {
    parent = q.one('SELECT id, parent_id, author_id, persona_id FROM comments WHERE id = ? AND post_id = ?', idOf('comments', req.body.parentId), post.id);
    if (!parent) throw new HttpError(404, 'Le commentaire auquel tu réponds a disparu.');
  }
  const commentId = tx(() => {
    // On stocke le parent réel (pour savoir à qui on répond) ; l'affichage aplatit sur un niveau.
    const r = q.run('INSERT INTO comments (user_id, post_id, parent_id, author_id, content) VALUES (?, ?, ?, ?, ?)', req.bubbleId, post.id, parent?.id ?? null, me, content);
    q.run('UPDATE posts SET comment_count = comment_count + 1 WHERE id = ?', post.id);
    return r.lastInsertRowid;
  });
  enqueue(req.bubbleId, 'analyze_user_comment', { commentId });

  // Les proches concernés sont prévenus : celui à qui on répond, l'auteur du post, les personnes mentionnées.
  const told = [];
  if (parent && !parent.persona_id && parent.author_id !== me) {
    notify(parent.author_id, 'reply', { actorId: me, postId: post.id, commentId });
    told.push(parent.author_id);
  }
  if (!post.persona_id && post.author_id !== me && !told.includes(post.author_id)) {
    notify(post.author_id, 'comment', { actorId: me, postId: post.id, commentId });
    told.push(post.author_id);
  }
  notifyMentions(req.bubbleId, content, { actorId: me, postId: post.id, commentId, skip: told });

  const commentCount = q.one('SELECT comment_count FROM posts WHERE id = ?', post.id).comment_count;
  emitBubble(req.bubbleId, 'comment:new', { postId: post.uuid, comment: getComment(req.bubbleId, commentId), commentCount }, { except: me });
  res.status(201).json({ comment: getComment(req.bubbleId, commentId, viewerOf(req)), commentCount });
});

const bubbleComment = (req, uuid) => {
  const c = q.one('SELECT * FROM comments WHERE id = ? AND user_id = ?', idOf('comments', uuid), req.bubbleId);
  if (!c) throw new HttpError(404, 'Commentaire introuvable.');
  return c;
};

router.patch('/comments/:id', (req, res) => {
  const c = bubbleComment(req, req.params.id);
  if (!isAuthor(req, c)) throw new HttpError(404, 'Tu ne peux modifier que tes propres commentaires.');
  const content = readContent(req.body, 600, 'comment');
  if (content !== c.content) q.run('UPDATE comments SET content = ?, edited_at = ? WHERE id = ?', content, now(), c.id);
  res.json({ comment: getComment(req.bubbleId, c.id, viewerOf(req)) });
});

/** Supprimer son commentaire emporte les réponses qui lui sont adressées ; le compteur du post suit. */
router.delete('/comments/:id', (req, res) => {
  const c = bubbleComment(req, req.params.id);
  if (!isAuthor(req, c) && !isAdmin(req.user)) throw new HttpError(404, 'Tu ne peux supprimer que tes propres commentaires.');
  const removed = tx(() => {
    const ids = q
      .all(
        `WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT c.id FROM comments c JOIN sub ON c.parent_id = sub.id)
         SELECT c.uuid FROM sub JOIN comments c ON c.id = sub.id`,
        c.id
      )
      .map((r) => r.uuid);
    q.run('DELETE FROM comments WHERE id = ?', c.id);
    q.run('UPDATE posts SET comment_count = MAX(0, comment_count - ?) WHERE id = ?', ids.length, c.post_id);
    return ids;
  });
  const commentCount = q.one('SELECT comment_count FROM posts WHERE id = ?', c.post_id).comment_count;
  emitBubble(req.bubbleId, 'comment:removed', { postId: uuidOf('posts', c.post_id), removed, commentCount }, { except: req.user.id });
  res.json({ removed, commentCount });
});

router.post('/comments/:id/like', (req, res) => {
  const me = req.user.id;
  const c = bubbleComment(req, req.params.id);
  const liked = tx(() => {
    const del = q.run('DELETE FROM likes WHERE comment_id = ? AND author_id = ?', c.id, me);
    if (del.changes) {
      q.run('UPDATE comments SET like_count = MAX(0, like_count - 1) WHERE id = ?', c.id);
      return false;
    }
    q.run('INSERT INTO likes (user_id, comment_id, author_id) VALUES (?, ?, ?)', req.bubbleId, c.id, me);
    q.run('UPDATE comments SET like_count = like_count + 1 WHERE id = ?', c.id);
    return true;
  });
  const likeCount = q.one('SELECT like_count FROM comments WHERE id = ?', c.id).like_count;
  if (c.persona_id) feel(me, c.persona_id, liked ? LIKE_DELTA : -LIKE_DELTA);
  if (liked && !c.persona_id) notify(c.author_id, 'comment_like', { actorId: me, postId: c.post_id, commentId: c.id });
  emitBubble(req.bubbleId, 'like', { commentId: c.uuid, postId: uuidOf('posts', c.post_id), likeCount }, { except: me });
  res.json({ liked, likeCount });
});

router.post('/comments/:id/react', (req, res) => {
  const c = bubbleComment(req, req.params.id);
  res.json({ reactions: toggleReaction(req, 'comment_id', c.id, uuidOf('posts', c.post_id), c.uuid) });
});
