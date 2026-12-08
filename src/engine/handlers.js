// Chaque type de job = une action d'un persona (ou du moteur).
import { q, tx } from '../db/index.js';
import { emit } from '../lib/events.js';
import { uuidOf } from '../lib/ids.js';
import { rand, chance, pick } from '../lib/util.js';
import { register, enqueue } from './jobs.js';
import * as brain from '../services/brain.js';
import { extractTopics as quickTopics } from '../llm/demo.js';
import { getContext, contextFor, topInterests } from '../services/settings.js';
import { chooseAngle, REPLY_ANGLES } from '../services/traits.js';
import { ensureCast, pickPersonas, publicPersona, personaInterests } from '../services/personas.js';
import { getPost, getComment, threadForPrompt } from '../services/posts.js';
import { notify } from '../services/notifications.js';
import { fetchFeed } from '../services/rss.js';
import { onUserPost, onUserComment } from './mirror.js';
import { plan as planLife, AMBIENT_COMMENT_CHANCE } from './life.js';

function insertPost(userId, personaId, content, topics, articleId = null) {
  const r = q.run('INSERT INTO posts (user_id, persona_id, article_id, content, topics) VALUES (?, ?, ?, ?, ?)', userId, personaId, articleId, content, JSON.stringify(topics || []));
  return r.lastInsertRowid;
}

/** Après la publication d'un persona : quelques likes et parfois un commentaire, étalés. */
function scheduleAmbient(userId, postId, authorId, topics) {
  const likers = pickPersonas(userId, { topics, n: rand(1, 6), exclude: [authorId] });
  let t = rand(20_000, 60_000);
  for (const p of likers) {
    enqueue(userId, 'persona_like', { postId, personaId: p.id }, t);
    t += rand(30_000, 4 * 60_000);
  }
  if (chance(AMBIENT_COMMENT_CHANCE)) {
    const [c] = pickPersonas(userId, { topics, n: 1, exclude: [authorId] });
    if (c) enqueue(userId, 'persona_comment', { postId, personaId: c.id }, rand(60_000, 8 * 60_000));
  }
}

register('bootstrap_cast', async (userId) => {
  const ctx = getContext(userId);
  if (!ctx) return false;
  await ensureCast(ctx);
});

register('fetch_feed', async (userId, { feedId, initial }) => {
  const feed = q.one('SELECT * FROM feeds WHERE id = ? AND user_id = ?', feedId, userId);
  if (feed) await fetchFeed(feed, { initial });
  return false;
});

register('article_post', async (userId, { articleId }) => {
  const art = q.one(
    'SELECT a.*, f.category, f.title AS feed_title FROM articles a JOIN feeds f ON f.id = a.feed_id WHERE a.id = ? AND a.user_id = ?',
    articleId,
    userId
  );
  if (!art || art.status !== 'pending') return false;
  const ctx = getContext(userId);
  if (!ctx) return false;
  await ensureCast(ctx);
  const hint = [art.category, ...quickTopics(art.title).map((t) => t.topic)];
  const [persona] = pickPersonas(userId, { topics: hint, n: 1, followedOnly: true });
  if (!persona) return false;
  // Chaque persona écrit avec son propre moteur : des voix vraiment différentes.
  const out = await brain.writeArticlePost(contextFor(ctx, persona), persona, art);
  const postId = tx(() => {
    const id = insertPost(userId, persona.id, out.text, out.topics?.length ? out.topics : hint.slice(0, 2), art.id);
    q.run("UPDATE articles SET status = 'posted' WHERE id = ?", art.id);
    return id;
  });
  emit(userId, 'post:new', { post: getPost(userId, postId) });
  scheduleAmbient(userId, postId, persona.id, out.topics || hint);
  return true;
});

register('persona_post', async (userId, { personaId } = {}) => {
  const ctx = getContext(userId);
  if (!ctx) return false;
  const interests = topInterests(userId, 5).map((i) => i.topic);
  // Effet miroir : plus d'une fois sur deux, on parle de ce qui passionne l'utilisateur.
  const mirrorTopic = interests.length && chance(0.55) ? pick(interests) : null;
  const persona = personaId
    ? q.one('SELECT * FROM personas WHERE id = ? AND user_id = ? AND muted = 0', personaId, userId)
    : pickPersonas(userId, { topics: mirrorTopic ? [mirrorTopic] : [], n: 1, followedOnly: true })[0];
  if (!persona) return false;
  const topic = mirrorTopic || pick(personaInterests(persona)) || 'la vie';
  const headlines = q.all("SELECT title FROM articles WHERE user_id = ? AND status = 'posted' ORDER BY id DESC LIMIT 3", userId).map((a) => a.title);
  const out = await brain.writeSpontaneousPost(contextFor(ctx, persona), persona, { topic, headlines });
  const postId = insertPost(userId, persona.id, out.text, out.topics);
  emit(userId, 'post:new', { post: getPost(userId, postId) });
  scheduleAmbient(userId, postId, persona.id, out.topics);
  return true;
});

const commentWithName = (userId, id) =>
  q.one(
    `SELECT c.*, COALESCE(pe.display_name, u.display_name) AS name, pe.handle AS handle FROM comments c
     JOIN users u ON u.id = c.user_id LEFT JOIN personas pe ON pe.id = c.persona_id
     WHERE c.id = ? AND c.user_id = ?`,
    id,
    userId
  );

register('persona_comment', async (userId, { postId, personaId, parentId = null, replyToLatestPersona = false }) => {
  const ctx = getContext(userId);
  const post = q.one('SELECT * FROM posts WHERE id = ? AND user_id = ?', postId, userId);
  const persona = q.one('SELECT * FROM personas WHERE id = ? AND user_id = ? AND muted = 0', personaId, userId);
  if (!ctx || !post || !persona) return false;

  let parent = parentId ? commentWithName(userId, parentId) : null;
  if (replyToLatestPersona) {
    const latest = q.one('SELECT id FROM comments WHERE post_id = ? AND persona_id IS NOT NULL AND persona_id <> ? ORDER BY id DESC LIMIT 1', postId, personaId);
    if (!latest) return false;
    parent = commentWithName(userId, latest.id);
  }
  if (!parent && post.persona_id === persona.id) return false;

  emit(userId, 'typing', { postId: uuidOf('posts', postId), persona: publicPersona(persona) });
  const full = getPost(userId, postId);
  const ctxPost = {
    authorName: full.author.name,
    isUserPost: !post.persona_id,
    content: post.content,
    articleTitle: full.article?.title,
    thread: threadForPrompt(postId),
    topics: full.topics,
  };

  // Un angle par commentaire, jamais deux fois le même dans un fil : c'est ce qui crée la pluralité.
  const used = q.all('SELECT angle FROM comments WHERE post_id = ? AND angle IS NOT NULL', postId).map((r) => r.angle);
  const pctx = contextFor(ctx, persona);
  let text;
  let angle;
  if (parent) {
    angle = chooseAngle(persona, { aboutUser: !parent.persona_id, only: REPLY_ANGLES });
    ({ text } = await brain.writeReply(pctx, persona, ctxPost, { name: parent.name, content: parent.content, isUser: !parent.persona_id }, angle));
    if (parent.persona_id && parent.handle && !text.startsWith('@')) text = `@${parent.handle} ${text}`;
  } else {
    angle = chooseAngle(persona, { aboutUser: !post.persona_id, used });
    ({ text } = await brain.writeComment(pctx, persona, ctxPost, angle));
  }

  // On garde le parent réel ; l'interface aplatit les fils sur un niveau.
  const threadParent = parent ? parent.id : null;
  const commentId = tx(() => {
    const r = q.run('INSERT INTO comments (user_id, post_id, parent_id, persona_id, content, angle) VALUES (?, ?, ?, ?, ?, ?)', userId, postId, threadParent, persona.id, text, angle);
    q.run('UPDATE posts SET comment_count = comment_count + 1 WHERE id = ?', postId);
    return r.lastInsertRowid;
  });
  const count = q.one('SELECT comment_count FROM posts WHERE id = ?', postId).comment_count;
  emit(userId, 'comment:new', { postId: uuidOf('posts', postId), comment: getComment(userId, commentId), commentCount: count });

  if (parent && !parent.persona_id) notify(userId, 'reply', { personaId, postId, commentId });
  else if (!post.persona_id) notify(userId, 'comment', { personaId, postId, commentId });
  return true;
});

register('persona_like', async (userId, { postId = null, commentId = null, personaId }) => {
  const persona = q.one('SELECT * FROM personas WHERE id = ? AND user_id = ? AND muted = 0', personaId, userId);
  if (!persona) return false;
  if (postId) {
    const post = q.one('SELECT * FROM posts WHERE id = ? AND user_id = ?', postId, userId);
    if (!post || post.persona_id === personaId) return false;
    const r = q.run('INSERT OR IGNORE INTO likes (user_id, post_id, persona_id) VALUES (?, ?, ?)', userId, postId, personaId);
    if (!r.changes) return false;
    q.run('UPDATE posts SET like_count = like_count + 1 WHERE id = ?', postId);
    const likeCount = q.one('SELECT like_count FROM posts WHERE id = ?', postId).like_count;
    emit(userId, 'like', { postId: uuidOf('posts', postId), likeCount, persona: publicPersona(persona) });
    if (!post.persona_id) notify(userId, 'like', { personaId, postId });
  } else if (commentId) {
    const c = q.one('SELECT * FROM comments WHERE id = ? AND user_id = ?', commentId, userId);
    if (!c || c.persona_id === personaId) return false;
    const r = q.run('INSERT OR IGNORE INTO likes (user_id, comment_id, persona_id) VALUES (?, ?, ?)', userId, commentId, personaId);
    if (!r.changes) return false;
    q.run('UPDATE comments SET like_count = like_count + 1 WHERE id = ?', commentId);
    const likeCount = q.one('SELECT like_count FROM comments WHERE id = ?', commentId).like_count;
    emit(userId, 'like', { commentId: uuidOf('comments', commentId), postId: uuidOf('posts', c.post_id), likeCount, persona: publicPersona(persona) });
    if (!c.persona_id) notify(userId, 'comment_like', { personaId, postId: c.post_id, commentId });
  }
  return false;
});

register('persona_follow', async (userId, { personaId }) => {
  const r = q.run('UPDATE personas SET follows_user = 1 WHERE id = ? AND user_id = ? AND follows_user = 0 AND muted = 0', personaId, userId);
  if (!r.changes) return false;
  q.run('UPDATE users SET follower_count = follower_count + 1 WHERE id = ?', userId);
  emit(userId, 'me', { followerCount: q.one('SELECT follower_count FROM users WHERE id = ?', userId).follower_count });
  notify(userId, 'follow', { personaId });
  return false;
});

register('analyze_user_post', async (userId, { postId }) => onUserPost(userId, postId));
register('analyze_user_comment', async (userId, { commentId }) => onUserComment(userId, commentId));
register('life_tick', async (userId) => {
  planLife(userId);
  return false;
});

