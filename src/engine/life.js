// La vie autonome : même quand l'utilisateur ne fait rien, la bulle bouge.
import { activeSince } from '../lib/auth.js';
import { q, now, parseTime } from '../db/index.js';
import { rand, chance, pick } from '../lib/util.js';
import { enqueue, pendingCount } from './jobs.js';
import { MIN_CAST, MAX_CAST, activeCount } from '../services/personas.js';

// Minutes entre deux "battements" selon le niveau de verbosité choisi (0 = pause, pas de battement).
export const INTERVAL_MIN = { 1: 25, 2: 9, 3: 3 };
// Ce que produit un battement, en parts de tirage. Le reste (1 - somme) ne fait rien.
export const SHARE = { post: 0.22, comment: 0.36, reply: 0.14, likes: 0.28 };
export const AVG_LIKES_PER_TICK = 3.5; // rand(2, 5) likes par pluie
export const AMBIENT_COMMENT_CHANCE = 0.45; // un post d'un membre attire parfois un commentaire d'un autre

export function sweep() {
  const users = q.all(
    `SELECT u.id, u.activity_level, u.last_life_at FROM users u
     WHERE u.bubble_id = u.id AND u.activity_level > 0 AND u.active_at >= ? AND EXISTS (SELECT 1 FROM ai_keys k WHERE k.user_id = u.id)`,
    activeSince()
  );
  for (const u of users) {
    const interval = (INTERVAL_MIN[u.activity_level] || 9) * 60_000;
    if (Date.now() - parseTime(u.last_life_at) < interval * (0.7 + Math.random() * 0.6)) continue;
    q.run('UPDATE users SET last_life_at = ? WHERE id = ?', now(), u.id);
    plan(u.id);
  }
}

const otherPersona = (userId, excludeId) =>
  q.one('SELECT id FROM personas WHERE user_id = ? AND id <> ? AND muted = 0 ORDER BY RANDOM() LIMIT 1', userId, excludeId ?? 0);

export function plan(userId) {
  if (activeCount(userId) < MIN_CAST && q.one('SELECT COUNT(*) AS n FROM personas WHERE user_id = ?', userId).n < MAX_CAST) {
    if (!pendingCount(userId, 'bootstrap_cast')) enqueue(userId, 'bootstrap_cast');
    return;
  }
  // Pas d'embouteillage : si des réactions sont déjà prévues, on laisse passer ce battement.
  if (pendingCount(userId, 'persona_comment') + pendingCount(userId, 'persona_post') > 6) return;

  const roll = Math.random();
  if (roll < SHARE.post) {
    enqueue(userId, 'persona_post', {}, rand(0, 40_000));
    return;
  }
  if (roll < SHARE.post + SHARE.comment) {
    // Un commentaire sur un post récent ; les posts de l'utilisateur ont leur chance aussi.
    const preferUser = chance(0.3);
    const post =
      (preferUser && q.one(`SELECT id, persona_id FROM posts WHERE user_id = ? AND persona_id IS NULL AND created_at >= ? ORDER BY RANDOM() LIMIT 1`, userId, now(-7 * 24 * 3600_000))) ||
      q.one(`SELECT id, persona_id FROM posts WHERE user_id = ? AND comment_count < 7 AND created_at >= ? ORDER BY RANDOM() LIMIT 1`, userId, now(-3 * 24 * 3600_000));
    const persona = post && otherPersona(userId, post.persona_id);
    if (post && persona) enqueue(userId, 'persona_comment', { postId: post.id, personaId: persona.id }, rand(0, 30_000));
    return;
  }
  if (roll < SHARE.post + SHARE.comment + SHARE.reply) {
    // Deux membres discutent entre eux.
    const c = q.one(
      `SELECT id, post_id, persona_id FROM comments WHERE user_id = ? AND persona_id IS NOT NULL AND created_at >= ? ORDER BY RANDOM() LIMIT 1`,
      userId,
      now(-2 * 24 * 3600_000)
    );
    const persona = c && otherPersona(userId, c.persona_id);
    if (c && persona) enqueue(userId, 'persona_comment', { postId: c.post_id, personaId: persona.id, parentId: c.id }, rand(0, 30_000));
    return;
  }
  // Une pluie de likes, y compris sur d'anciens posts de l'utilisateur.
  const posts = q.all('SELECT id FROM posts WHERE user_id = ? AND created_at >= ? ORDER BY RANDOM() LIMIT 4', userId, now(-7 * 24 * 3600_000));
  let t = rand(0, 20_000);
  for (let i = 0; i < rand(2, 5) && posts.length; i++) {
    const persona = otherPersona(userId, null);
    if (persona) enqueue(userId, 'persona_like', { postId: pick(posts).id, personaId: persona.id }, t);
    t += rand(10_000, 60_000);
  }
}
