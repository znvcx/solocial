import { Router } from 'express';
import { q, tx } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { enqueue } from '../engine/jobs.js';
import { onUserLike } from '../engine/mirror.js';
import { getPost, listPosts, listComments, getComment } from '../services/posts.js';
import { hasAI } from '../services/settings.js';

export const router = Router();

const id = (v) => {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) throw new HttpError(400, 'Identifiant invalide.');
  return n;
};

router.get('/', (req, res) => {
  const before = req.query.before ? id(req.query.before) : null;
  res.json({ posts: listPosts(req.user.id, { before, limit: 20, mine: req.query.mine === '1' }) });
});

router.get('/:id', (req, res) => {
  const post = getPost(req.user.id, id(req.params.id));
  if (!post) throw new HttpError(404, "Ce post n'existe pas ou plus.");
  res.json({ post, comments: listComments(req.user.id, post.id) });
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

router.delete('/:id', (req, res) => {
  const r = q.run('DELETE FROM posts WHERE id = ? AND user_id = ? AND persona_id IS NULL', id(req.params.id), req.user.id);
  if (!r.changes) throw new HttpError(404, 'Tu ne peux supprimer que tes propres posts.');
  res.json({ ok: true });
});

router.post('/:id/like', (req, res) => {
  const userId = req.user.id;
  const post = q.one('SELECT * FROM posts WHERE id = ? AND user_id = ?', id(req.params.id), userId);
  if (!post) throw new HttpError(404, "Ce post n'existe pas ou plus.");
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
  const post = q.one('SELECT * FROM posts WHERE id = ? AND user_id = ?', id(req.params.id), userId);
  if (!post) throw new HttpError(404, "Ce post n'existe pas ou plus.");
  const content = String(req.body.content || '').trim();
  if (!content) throw new HttpError(400, 'Ton commentaire est vide.');
  if (content.length > 600) throw new HttpError(400, 'Un commentaire est limité à 600 caractères.');
  let parentId = null;
  if (req.body.parentId) {
    const parent = q.one('SELECT id, parent_id FROM comments WHERE id = ? AND post_id = ?', id(req.body.parentId), post.id);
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

router.post('/comments/:id/like', (req, res) => {
  const userId = req.user.id;
  const c = q.one('SELECT * FROM comments WHERE id = ? AND user_id = ?', id(req.params.id), userId);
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
