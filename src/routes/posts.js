import { Router } from 'express';
import { q, tx, now } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { enqueue } from '../engine/jobs.js';
import { onUserLike } from '../engine/mirror.js';
import { getPost, listPosts, listComments, getComment } from '../services/posts.js';
import { hasAI } from '../services/settings.js';
import { idOf } from '../lib/ids.js';

export const router = Router();

/** Post de l'utilisateur depuis l'UUID public (404 s'il n'existe pas ou n'est pas à lui). */
const ownPost = (userId, uuid) => {
  const post = q.one('SELECT * FROM posts WHERE id = ? AND user_id = ?', idOf('posts', uuid), userId);
  if (!post) throw new HttpError(404, "Ce post n'existe pas ou plus.");
  return post;
};

router.get('/', (req, res) => {
  const userId = req.user.id;
  const before = req.query.before ? idOf('posts', String(req.query.before)) : null;
  let feedId = null;
  if (req.query.feed) {
    feedId = q.one('SELECT id FROM feeds WHERE id = ? AND user_id = ?', idOf('feeds', String(req.query.feed)), userId)?.id;
    if (!feedId) throw new HttpError(404, 'Source introuvable.');
  }
  const category = req.query.category ? String(req.query.category).slice(0, 30) : null;
  const topic = req.query.topic ? String(req.query.topic).trim().slice(0, 40) : null;
  const mine = req.query.mine === '1';
  res.json({ posts: listPosts(userId, { before, limit: 20, mine, fil: !mine, feedId, category, topic }) });
});

router.get('/:id', (req, res) => {
  const row = ownPost(req.user.id, req.params.id);
  res.json({ post: getPost(req.user.id, row.id), comments: listComments(req.user.id, row.id) });
});

router.post('/', (req, res) => {
  const content = String(req.body.content || '').trim();
  if (!content) throw new HttpError(400, 'Écris quelque chose avant de publier.');
  if (content.length > 1000) throw new HttpError(400, 'Un post est limité à 1000 caractères.');
  if (!hasAI(req.user.id)) throw new HttpError(400, 'Configure ton moteur IA pour que ta bulle puisse te répondre.');
  const r = q.run('INSERT INTO posts (user_id, content) VALUES (?, ?)', req.user.id, content);
  enqueue(req.user.id, 'analyze_user_post', { postId: r.lastInsertRowid });
  res.status(201).json({ post: getPost(req.user.id, r.lastInsertRowid) });
});

const readContent = (body, max, what) => {
  const content = String(body.content || '').trim();
  if (!content) throw new HttpError(400, what === 'post' ? 'Écris quelque chose avant de publier.' : 'Ton commentaire est vide.');
  if (content.length > max) throw new HttpError(400, what === 'post' ? `Un post est limité à ${max} caractères.` : `Un commentaire est limité à ${max} caractères.`);
  return content;
};

/** Corriger son post : le texte change, les réactions déjà reçues restent. */
router.patch('/:id', (req, res) => {
  const post = ownPost(req.user.id, req.params.id);
  if (post.persona_id) throw new HttpError(403, 'Tu ne peux modifier que tes propres posts.');
  const content = readContent(req.body, 1000, 'post');
  if (content !== post.content) q.run('UPDATE posts SET content = ?, edited_at = ? WHERE id = ?', content, now(), post.id);
  res.json({ post: getPost(req.user.id, post.id) });
});

router.delete('/:id', (req, res) => {
  const r = q.run('DELETE FROM posts WHERE id = ? AND user_id = ? AND persona_id IS NULL', idOf('posts', req.params.id), req.user.id);
  if (!r.changes) throw new HttpError(404, 'Tu ne peux supprimer que tes propres posts.');
  res.json({ ok: true });
});

router.post('/:id/like', (req, res) => {
  const userId = req.user.id;
  const post = ownPost(userId, req.params.id);
  const liked = tx(() => {
    const del = q.run('DELETE FROM likes WHERE user_id = ? AND post_id = ? AND persona_id IS NULL', userId, post.id);
    if (del.changes) {
      q.run('UPDATE posts SET like_count = MAX(0, like_count - 1) WHERE id = ?', post.id);
      return false;
    }
    q.run('INSERT INTO likes (user_id, post_id) VALUES (?, ?)', userId, post.id);
    q.run('UPDATE posts SET like_count = like_count + 1 WHERE id = ?', post.id);
    return true;
  });
  if (liked && post.persona_id) onUserLike(userId, post);
  res.json({ liked, likeCount: q.one('SELECT like_count FROM posts WHERE id = ?', post.id).like_count });
});

router.post('/:id/comments', (req, res) => {
  const userId = req.user.id;
  const post = ownPost(userId, req.params.id);
  const content = String(req.body.content || '').trim();
  if (!content) throw new HttpError(400, 'Ton commentaire est vide.');
  if (content.length > 600) throw new HttpError(400, 'Un commentaire est limité à 600 caractères.');
  let parentId = null;
  if (req.body.parentId) {
    const parent = q.one('SELECT id, parent_id FROM comments WHERE id = ? AND post_id = ?', idOf('comments', req.body.parentId), post.id);
    if (!parent) throw new HttpError(404, 'Le commentaire auquel tu réponds a disparu.');
    parentId = parent.id;
  }
  const commentId = tx(() => {
    // On stocke le parent réel (pour savoir à qui on répond) ; l'affichage aplatit sur un niveau.
    const r = q.run('INSERT INTO comments (user_id, post_id, parent_id, content) VALUES (?, ?, ?, ?)', userId, post.id, parentId, content);
    q.run('UPDATE posts SET comment_count = comment_count + 1 WHERE id = ?', post.id);
    return r.lastInsertRowid;
  });
  enqueue(userId, 'analyze_user_comment', { commentId });
  res.status(201).json({ comment: getComment(userId, commentId), commentCount: post.comment_count + 1 });
});

const ownComment = (userId, uuid) => {
  const c = q.one('SELECT * FROM comments WHERE id = ? AND user_id = ? AND persona_id IS NULL', idOf('comments', uuid), userId);
  if (!c) throw new HttpError(404, 'Tu ne peux modifier que tes propres commentaires.');
  return c;
};

router.patch('/comments/:id', (req, res) => {
  const c = ownComment(req.user.id, req.params.id);
  const content = readContent(req.body, 600, 'comment');
  if (content !== c.content) q.run('UPDATE comments SET content = ?, edited_at = ? WHERE id = ?', content, now(), c.id);
  res.json({ comment: getComment(req.user.id, c.id) });
});

/** Supprimer son commentaire emporte les réponses qui lui sont adressées ; le compteur du post suit. */
router.delete('/comments/:id', (req, res) => {
  const c = ownComment(req.user.id, req.params.id);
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
  res.json({ removed, commentCount });
});

router.post('/comments/:id/like', (req, res) => {
  const userId = req.user.id;
  const c = q.one('SELECT * FROM comments WHERE id = ? AND user_id = ?', idOf('comments', req.params.id), userId);
  if (!c) throw new HttpError(404, 'Commentaire introuvable.');
  const liked = tx(() => {
    const del = q.run('DELETE FROM likes WHERE user_id = ? AND comment_id = ? AND persona_id IS NULL', userId, c.id);
    if (del.changes) {
      q.run('UPDATE comments SET like_count = MAX(0, like_count - 1) WHERE id = ?', c.id);
      return false;
    }
    q.run('INSERT INTO likes (user_id, comment_id) VALUES (?, ?)', userId, c.id);
    q.run('UPDATE comments SET like_count = like_count + 1 WHERE id = ?', c.id);
    return true;
  });
  res.json({ liked, likeCount: q.one('SELECT like_count FROM comments WHERE id = ?', c.id).like_count });
});
