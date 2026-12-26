// Chaque type de job = une action d'un persona (ou du moteur).
import { q, tx, now, parseTime } from '../db/index.js';
import { emit } from '../lib/events.js';
import { emitBubble, presentHumans } from '../lib/bubble.js';
import { uuidOf } from '../lib/ids.js';
import { rand, chance, pick, jsonParse } from '../lib/util.js';
import { register, enqueue } from './jobs.js';
import * as brain from '../services/brain.js';
import { extractTopics as quickTopics } from '../llm/demo.js';
import { getContext, contextFor, topInterests } from '../services/settings.js';
import { bestAudience } from '../services/ranking.js';
import { chooseAngle, REPLY_ANGLES } from '../services/traits.js';
import { ensureCast, pickPersonas, publicPersona, personaInterests, recountFollowers } from '../services/personas.js';
import { getPost, getComment, threadForPrompt } from '../services/posts.js';
import { notify, notifyMentions } from '../services/notifications.js';
import { towards, feel, hostileTowards } from '../services/relations.js';
import { toneDelta } from '../services/tone.js';
import { fetchFeed } from '../services/rss.js';
import { onUserPost, onUserComment } from './mirror.js';
import { plan as planLife } from './life.js';
import { recall, remember, markFollowedUp, memoryEnabled } from '../services/memory.js';
import { bond, bondLine, deltaFor } from '../services/links.js';
import './brainstorm.js';
import { verbosityOf, ambientCommentChance } from '../services/tuning.js';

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
  if (chance(ambientCommentChance(verbosityOf(q.one('SELECT verbosity FROM users WHERE id = ?', userId))))) {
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
  // Un article taillé pour l'un des proches : le membre l'interpelle parfois (« @leo, celui-là est pour toi »).
  const audience = chance(0.3) ? bestAudience(userId, hint, `${art.title} ${art.summary || ''}`) : null;
  // Chaque persona écrit avec son propre moteur : des voix vraiment différentes.
  const out = await brain.writeArticlePost(contextFor(ctx, persona), persona, art, audience);
  if (!q.one("SELECT 1 FROM articles WHERE id = ? AND status = 'pending'", art.id)) {
    return false;
  }
  if (!q.one('SELECT 1 FROM personas WHERE id = ? AND muted = 0', persona.id)) {
    q.run("UPDATE articles SET status = 'skipped' WHERE id = ? AND status = 'pending'", art.id);
    return false;
  }
  const postId = tx(() => {
    const id = insertPost(userId, persona.id, out.text, out.topics?.length ? out.topics : hint.slice(0, 2), art.id);
    q.run("UPDATE articles SET status = 'posted' WHERE id = ?", art.id);
    return id;
  });
  emitBubble(userId, 'post:new', { post: getPost(userId, postId) });
  notifyMentions(userId, out.text, { personaId: persona.id, postId });
  scheduleAmbient(userId, postId, persona.id, out.topics || hint);
  return true;
});

register('persona_post', async (userId, { personaId } = {}) => {
  const ctx = getContext(userId);
  if (!ctx) return false;
  // Effet miroir de la personne qui est là : la bulle parle de ce qui passionne ceux qui la regardent.
  const here = presentHumans(userId);
  const focus = here.length ? pick(here).id : userId;
  const interests = topInterests(focus, 5).map((i) => i.topic);
  // Effet miroir : plus d'une fois sur deux, on parle de ce qui passionne l'utilisateur.
  const mirrorTopic = interests.length && chance(0.55) ? pick(interests) : null;
  const persona = personaId
    ? q.one('SELECT * FROM personas WHERE id = ? AND user_id = ? AND muted = 0', personaId, userId)
    : pickPersonas(userId, { topics: mirrorTopic ? [mirrorTopic] : [], n: 1, followedOnly: true })[0];
  if (!persona) return false;
  const topic = mirrorTopic || pick(personaInterests(persona)) || 'la vie';
  const headlines = q.all("SELECT title FROM articles WHERE user_id = ? AND status = 'posted' ORDER BY id DESC LIMIT 3", userId).map((a) => a.title);
  // Une vie qui continue : de temps en temps le post fait avancer son affaire en cours, et il relit ses derniers messages.
  const aboutLife = chance(persona.life ? 0.35 : 0.2);
  const lifeDays = persona.life_at ? Math.floor((Date.now() - parseTime(persona.life_at)) / (24 * 3600_000)) : 0;
  const ownPosts = q.all('SELECT content FROM posts WHERE persona_id = ? ORDER BY id DESC LIMIT 3', persona.id).map((p) => p.content);
  const out = await brain.writeSpontaneousPost(contextFor(ctx, persona), persona, { topic, headlines, ownPosts, aboutLife, lifeDays });
  if (!q.one('SELECT 1 FROM personas WHERE id = ? AND muted = 0', persona.id)) return false;
  // life_at date le début de l'histoire : une affaire qui traîne finit par être conclue.
  if (out.life) q.run('UPDATE personas SET life = ?, life_at = ? WHERE id = ?', out.life, persona.life && lifeDays <= 10 ? persona.life_at || now() : now(), persona.id);
  const postId = insertPost(userId, persona.id, out.text, out.topics);
  emitBubble(userId, 'post:new', { post: getPost(userId, postId) });
  notifyMentions(userId, out.text, { personaId: persona.id, postId });
  scheduleAmbient(userId, postId, persona.id, out.topics);
  return true;
});

const commentWithName = (userId, id) =>
  q.one(
    `SELECT c.*, COALESCE(pe.display_name, u.display_name) AS name, COALESCE(pe.handle, u.username) AS handle FROM comments c
     LEFT JOIN users u ON u.id = c.author_id LEFT JOIN personas pe ON pe.id = c.persona_id
     WHERE c.id = ? AND c.user_id = ?`,
    id,
    userId
  );

// gauge : le commentaire visé est un humain qui s'adressait à ce membre ; sa valeur est le ton déjà compté (lecture rapide).
register('persona_comment', async (userId, { postId, personaId, parentId = null, replyToLatestPersona = false, gauge = null }) => {
  const ctx = getContext(userId);
  const post = q.one('SELECT * FROM posts WHERE id = ? AND user_id = ?', postId, userId);
  const persona = q.one('SELECT * FROM personas WHERE id = ? AND user_id = ? AND muted = 0', personaId, userId);
  if (!ctx || !post || post.no_ai || !persona) return false;

  let parent = parentId ? commentWithName(userId, parentId) : null;
  if (replyToLatestPersona) {
    const latest = q.one('SELECT id FROM comments WHERE post_id = ? AND persona_id IS NOT NULL AND persona_id <> ? ORDER BY id DESC LIMIT 1', postId, personaId);
    if (!latest) return false;
    parent = commentWithName(userId, latest.id);
  }
  if (!parent && post.persona_id === persona.id) return false;

  emitBubble(userId, 'typing', { postId: uuidOf('posts', postId), persona: publicPersona(persona) });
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
  // À qui parle le membre ? À l'humain qu'il cite en réponse, sinon à l'auteur humain du post.
  // C'est sa relation avec cette personne qui règle son ton ; entre membres, chacun garde le sien.
  const targetId = parent ? (!parent.persona_id ? parent.author_id : null) : !post.persona_id ? post.author_id : null;
  const target = targetId ? q.one('SELECT * FROM users WHERE id = ?', targetId) : null;
  // L'autre membre à qui il répond : leur lien colore la réponse.
  const otherId = parent ? parent.persona_id : post.persona_id;
  const other = otherId && otherId !== persona.id ? q.one('SELECT id, handle FROM personas WHERE id = ? AND official = 0', otherId) : null;
  const voice = { ...towards(persona, target), bond: other ? bondLine(persona.id, other.id, other.handle) : '' };
  // Ce qu'il sait de la personne, et ce qu'il peut retenir de ce qu'elle vient d'écrire.
  const memories = targetId ? recall(targetId, persona.id) : [];
  const memo = !!targetId && memoryEnabled(targetId);
  let text;
  let angle;
  let note = '';
  if (parent) {
    angle = chooseAngle(voice, { aboutUser: !parent.persona_id, only: REPLY_ANGLES });
    const askTone = gauge !== null && !parent.persona_id;
    let tone;
    ({ text, tone, memo: note } = await brain.writeReply(pctx, voice, ctxPost, { name: parent.name, content: parent.content, isUser: !parent.persona_id }, angle, { gauge: askTone, memories, memo }));
    // Le modèle a lu le message mieux que la lecture rapide : on corrige l'écart.
    if (askTone && tone !== null && tone !== undefined && targetId) feel(targetId, persona.id, toneDelta(tone) - toneDelta(gauge));
    if (parent.persona_id && parent.handle && !text.startsWith('@')) text = `@${parent.handle} ${text}`;
  } else {
    angle = chooseAngle(voice, { aboutUser: !post.persona_id, used });
    ({ text, memo: note } = await brain.writeComment(pctx, voice, ctxPost, angle, { memories, memo }));
  }
  // Le message ou le membre peut avoir été supprimé pendant l'appel : on évite une erreur FK et un souvenir orphelin.
  if (!q.one('SELECT 1 FROM posts WHERE id = ?', postId) || (parent && !q.one('SELECT 1 FROM comments WHERE id = ?', parent.id)) || !q.one('SELECT 1 FROM personas WHERE id = ? AND muted = 0', persona.id)) {
    return false;
  }
  if (memo && note) {
    remember(targetId, persona.id, note, { postId, commentId: parent?.id ?? null });
  }
  if (other) bond(persona.id, other.id, deltaFor(angle), full.topics?.[0]);

  // On garde le parent réel ; l'interface aplatit les fils sur un niveau.
  const threadParent = parent ? parent.id : null;
  const commentId = tx(() => {
    const r = q.run('INSERT INTO comments (user_id, post_id, parent_id, persona_id, content, angle) VALUES (?, ?, ?, ?, ?, ?)', userId, postId, threadParent, persona.id, text, angle);
    q.run('UPDATE posts SET comment_count = comment_count + 1 WHERE id = ?', postId);
    return r.lastInsertRowid;
  });
  const count = q.one('SELECT comment_count FROM posts WHERE id = ?', postId).comment_count;
  emitBubble(userId, 'comment:new', { postId: uuidOf('posts', postId), comment: getComment(userId, commentId), commentCount: count });

  // Prévenir l'humain concerné : celui à qui le membre répond, sinon l'auteur du post.
  const told = [];
  if (parent && !parent.persona_id && parent.author_id) {
    notify(parent.author_id, 'reply', { personaId, postId, commentId });
    told.push(parent.author_id);
  } else if (!post.persona_id && post.author_id) {
    notify(post.author_id, 'comment', { personaId, postId, commentId });
    told.push(post.author_id);
  }
  notifyMentions(userId, text, { personaId, postId, commentId, skip: told });
  return true;
});

register('persona_like', async (userId, { postId = null, commentId = null, personaId }) => {
  const persona = q.one('SELECT * FROM personas WHERE id = ? AND user_id = ? AND muted = 0', personaId, userId);
  if (!persona) return false;
  if (postId) {
    const post = q.one('SELECT * FROM posts WHERE id = ? AND user_id = ?', postId, userId);
    if (!post || post.no_ai || post.persona_id === personaId) return false;
    // Un membre hostile envers l'auteur ne like pas ce qu'il écrit.
    if (!post.persona_id && hostileTowards(persona, post.author_id)) return false;
    const r = q.run('INSERT OR IGNORE INTO likes (user_id, post_id, persona_id) VALUES (?, ?, ?)', userId, postId, personaId);
    if (!r.changes) return false;
    q.run('UPDATE posts SET like_count = like_count + 1 WHERE id = ?', postId);
    if (post.persona_id) bond(personaId, post.persona_id, 1);
    const likeCount = q.one('SELECT like_count FROM posts WHERE id = ?', postId).like_count;
    emitBubble(userId, 'like', { postId: uuidOf('posts', postId), likeCount, persona: publicPersona(persona) });
    if (!post.persona_id) notify(post.author_id, 'like', { personaId, postId });
  } else if (commentId) {
    const c = q.one('SELECT * FROM comments WHERE id = ? AND user_id = ?', commentId, userId);
    if (!c || c.persona_id === personaId) return false;
    if (!c.persona_id && hostileTowards(persona, c.author_id)) return false;
    const r = q.run('INSERT OR IGNORE INTO likes (user_id, comment_id, persona_id) VALUES (?, ?, ?)', userId, commentId, personaId);
    if (!r.changes) return false;
    q.run('UPDATE comments SET like_count = like_count + 1 WHERE id = ?', commentId);
    const likeCount = q.one('SELECT like_count FROM comments WHERE id = ?', commentId).like_count;
    emitBubble(userId, 'like', { commentId: uuidOf('comments', commentId), postId: uuidOf('posts', c.post_id), likeCount, persona: publicPersona(persona) });
    if (!c.persona_id) notify(c.author_id, 'comment_like', { personaId, postId: c.post_id, commentId });
  }
  return false;
});

// Un membre revient sur ce qu'il a retenu d'une personne (« alors, cet entretien ? »).
register('persona_checkin', async (userId, { memoryId }) => {
  const ctx = getContext(userId);
  const m = q.one('SELECT * FROM persona_memories WHERE id = ? AND followed_up_at IS NULL', memoryId);
  if (!ctx || !m || !memoryEnabled(m.user_id)) return false;
  const persona = q.one('SELECT * FROM personas WHERE id = ? AND user_id = ? AND muted = 0', m.persona_id, userId);
  const human = q.one('SELECT * FROM users WHERE id = ? AND bubble_id = ?', m.user_id, userId);
  if (!persona || !human) return false;
  const days = Math.floor((Date.now() - parseTime(m.created_at)) / (24 * 3600_000));
  const out = await brain.writeCheckin(contextFor(ctx, persona), towards(persona, human), { name: human.display_name, handle: human.username }, m.fact, days);
  // Effacé pendant l'appel : on ne relance pas sur un souvenir que la personne a retiré.
  if (!q.one('SELECT 1 FROM persona_memories WHERE id = ?', m.id)) return true;
  const postId = tx(() => {
    markFollowedUp(m.id);
    return insertPost(userId, persona.id, out.text, []);
  });
  emitBubble(userId, 'post:new', { post: getPost(userId, postId) });
  notifyMentions(userId, out.text, { personaId: persona.id, postId });
  return true;
});

// Un membre s'abonne à un humain de la bulle (par défaut l'hôte, pour les jobs d'avant la bulle partagée).
register('persona_follow', async (userId, { personaId, targetId = userId }) => {
  const persona = q.one('SELECT id FROM personas WHERE id = ? AND user_id = ? AND muted = 0', personaId, userId);
  const target = q.one('SELECT id FROM users WHERE id = ? AND bubble_id = ?', targetId, userId);
  if (!persona || !target) return false;
  const r = q.run('INSERT OR IGNORE INTO persona_follows (persona_id, user_id) VALUES (?, ?)', personaId, targetId);
  if (!r.changes) return false;
  emit(targetId, 'me', { followerCount: recountFollowers(targetId) });
  notify(targetId, 'follow', { personaId });
  return false;
});

// Un proche vient d'arriver : un membre l'accueille publiquement, d'autres suivront.
register('welcome_human', async (userId, { humanId }) => {
  const ctx = getContext(userId);
  const human = q.one('SELECT * FROM users WHERE id = ? AND bubble_id = ?', humanId, userId);
  if (!ctx || !human) return false;
  await ensureCast(ctx);
  const [persona] = pickPersonas(userId, { n: 1, followedOnly: true });
  if (!persona) return false;
  const host = human.id === userId ? null : ctx.user.display_name;
  const out = await brain.writeWelcome(contextFor(ctx, persona), towards(persona, human), { name: human.display_name, handle: human.username, host });
  if (!q.one('SELECT 1 FROM personas WHERE id = ? AND muted = 0', persona.id) || !q.one('SELECT 1 FROM users WHERE id = ? AND bubble_id = ?', humanId, userId)) {
    return false;
  }
  const postId = insertPost(userId, persona.id, out.text, out.topics);
  emitBubble(userId, 'post:new', { post: getPost(userId, postId) });
  notifyMentions(userId, out.text, { personaId: persona.id, postId });
  scheduleAmbient(userId, postId, persona.id, out.topics);
  // Quelques membres s'abonnent au nouveau venu dans l'heure.
  let t = rand(60_000, 4 * 60_000);
  for (const p of pickPersonas(userId, { n: rand(2, 4), exclude: [persona.id] })) {
    enqueue(userId, 'persona_follow', { personaId: p.id, targetId: humanId }, t);
    t += rand(2 * 60_000, 12 * 60_000);
  }
  enqueue(userId, 'persona_follow', { personaId: persona.id, targetId: humanId }, rand(20_000, 50_000));
  return true;
});

register('analyze_user_post', async (userId, { postId }) => onUserPost(userId, postId));
register('analyze_user_comment', async (userId, { commentId }) => onUserComment(userId, commentId));
register('life_tick', async (userId) => {
  planLife(userId);
  return false;
});

/** Vote progressif d'un persona sur un sondage (0 jeton). */
register('persona_vote', async (userId, { postId, personaId }) => {
  const post = q.one('SELECT * FROM posts WHERE id = ? AND user_id = ?', postId, userId);
  const persona = q.one('SELECT * FROM personas WHERE id = ? AND user_id = ? AND muted = 0 AND official = 0', personaId, userId);
  if (!post || post.no_ai || !post.poll_json || !persona) return false;
  const poll = jsonParse(post.poll_json, null);
  if (!poll?.options?.length) return false;
  const hash = [...String(persona.avatar_seed || persona.id)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, postId);
  const hostile = !post.persona_id && hostileTowards(persona, post.author_id);
  const idx = hostile ? poll.options.length - 1 : persona.agreeableness >= 70 && hash % 3 === 0 ? 0 : hash % poll.options.length;
  const r = q.run('INSERT OR IGNORE INTO poll_votes (post_id, persona_id, option_index) VALUES (?, ?, ?)', postId, personaId, idx);
  if (!r.changes) return false;
  const updated = getPost(userId, postId);
  emitBubble(userId, 'post:poll', { postId: post.uuid, poll: updated.poll });
  return false;
});

function emojiForPersona(persona) {
  const arch = String(persona.archetype || '');
  if (/humor|taquin/.test(arch)) return chance(0.65) ? '😂' : '👍';
  if (/scept|expert|râl/.test(arch)) return chance(0.7) ? '🤔' : '👍';
  if (/enthousiaste|militant/.test(arch)) return pick(['🔥', '👏', '👍']);
  return pick(['👍', '🤔', '👏']);
}

/** Réaction émoji organique d'un persona (0 jeton). */
register('persona_react', async (userId, { postId = null, commentId = null, personaId }) => {
  const persona = q.one('SELECT * FROM personas WHERE id = ? AND user_id = ? AND muted = 0 AND official = 0', personaId, userId);
  if (!persona) return false;
  if (postId) {
    const post = q.one('SELECT * FROM posts WHERE id = ? AND user_id = ?', postId, userId);
    if (!post || post.no_ai || post.persona_id === personaId) return false;
    if (!post.persona_id && hostileTowards(persona, post.author_id)) return false;
    const emoji = emojiForPersona(persona);
    const r = q.run('INSERT OR IGNORE INTO reactions (bubble_id, post_id, persona_id, emoji) VALUES (?, ?, ?, ?)', userId, postId, personaId, emoji);
    if (!r.changes) return false;
    const reactions = q.all('SELECT emoji, COUNT(*) AS n FROM reactions WHERE post_id = ? GROUP BY emoji ORDER BY MIN(id)', postId).map((x) => ({ emoji: x.emoji, count: x.n }));
    emitBubble(userId, 'reaction', { postId: post.uuid, commentId: null, reactions });
  } else if (commentId) {
    const c = q.one('SELECT c.*, p.no_ai FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.id = ? AND c.user_id = ?', commentId, userId);
    if (!c || c.no_ai || c.persona_id === personaId) return false;
    if (!c.persona_id && hostileTowards(persona, c.author_id)) return false;
    const emoji = emojiForPersona(persona);
    const r = q.run('INSERT OR IGNORE INTO reactions (bubble_id, comment_id, persona_id, emoji) VALUES (?, ?, ?, ?)', userId, commentId, personaId, emoji);
    if (!r.changes) return false;
    const reactions = q.all('SELECT emoji, COUNT(*) AS n FROM reactions WHERE comment_id = ? GROUP BY emoji ORDER BY MIN(id)', commentId).map((x) => ({ emoji: x.emoji, count: x.n }));
    emitBubble(userId, 'reaction', { postId: uuidOf('posts', c.post_id), commentId: c.uuid, reactions });
  }
  return false;
});

