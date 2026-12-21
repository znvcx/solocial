// La vie autonome : même quand l'utilisateur ne fait rien, la bulle bouge.
import { activeSince } from '../lib/auth.js';
import { q, now, parseTime } from '../db/index.js';
import { rand, chance, pick } from '../lib/util.js';
import { enqueue, pendingCount } from './jobs.js';
import { MIN_CAST, MAX_CAST, activeCount } from '../services/personas.js';
// Rythme et parts de chaque activité : services/tuning.js, dosés par les réglages fins.
import { INTERVAL_MIN, verbosityOf, lifeShares } from '../services/tuning.js';
import { isBlocked } from '../services/budget.js';
import { hostHasAI } from '../services/settings.js';
import { dueCheckin } from '../services/memory.js';
import { closestTo } from '../services/links.js';
import { getRuntimeConfig } from '../services/appConfig.js';

export function sweep() {
  const users = q.all(
    `SELECT u.id, u.activity_level, u.last_life_at, u.verbosity FROM users u
     WHERE u.bubble_id = u.id AND u.activity_level > 0 AND u.active_at >= ? AND ${hostHasAI('u')}`,
    activeSince()
  );
  for (const u of users) {
    const interval = (INTERVAL_MIN[u.activity_level] || 9) * 60_000;
    if (Date.now() - parseTime(u.last_life_at) < interval * (0.7 + Math.random() * 0.6)) continue;
    q.run('UPDATE users SET last_life_at = ? WHERE id = ?', now(), u.id);
    // Budget épuisé : rien à programmer, chaque appel serait refusé.
    if (isBlocked(u.id)) continue;
    plan(u.id, verbosityOf(u));
  }
}

const otherPersona = (userId, excludeId) =>
  q.one('SELECT id FROM personas WHERE user_id = ? AND id <> ? AND muted = 0 AND official = 0 ORDER BY RANDOM() LIMIT 1', userId, excludeId ?? 0);

export function plan(userId, prefs = verbosityOf(q.one('SELECT verbosity FROM users WHERE id = ?', userId))) {
  if (activeCount(userId) < MIN_CAST && q.one('SELECT COUNT(*) AS n FROM personas WHERE user_id = ? AND official = 0', userId).n < MAX_CAST) {
    if (!pendingCount(userId, 'bootstrap_cast')) enqueue(userId, 'bootstrap_cast');
    return;
  }
  // Pas d'embouteillage : si des réactions sont déjà prévues, on laisse passer ce battement.
  if (pendingCount(userId, 'persona_comment') + pendingCount(userId, 'persona_post') > getRuntimeConfig('performance.maxQueuedJobsPerUser', 6)) return;

  const share = lifeShares(prefs);
  // Prendre des nouvelles passe avant le reste, mais pas à chaque battement.
  const due = (share.post || share.comment) && chance(0.3) && !pendingCount(userId, 'persona_checkin') ? dueCheckin(userId) : null;
  if (due) {
    enqueue(userId, 'persona_checkin', { memoryId: due.id }, rand(0, 30_000));
    return;
  }
  const roll = Math.random();
  if (roll < share.post) {
    enqueue(userId, 'persona_post', {}, rand(0, 40_000));
    return;
  }
  if (roll < share.post + share.comment) {
    // Un commentaire sur un post récent ; les posts de l'utilisateur ont leur chance aussi.
    const preferUser = chance(0.3);
    const post =
      (preferUser && q.one(`SELECT id, persona_id FROM posts WHERE user_id = ? AND persona_id IS NULL AND no_ai = 0 AND created_at >= ? ORDER BY RANDOM() LIMIT 1`, userId, now(-7 * 24 * 3600_000))) ||
      q.one(`SELECT id, persona_id FROM posts WHERE user_id = ? AND no_ai = 0 AND comment_count < 7 AND created_at >= ? ORDER BY RANDOM() LIMIT 1`, userId, now(-3 * 24 * 3600_000));
    const persona = post && otherPersona(userId, post.persona_id);
    if (post && persona) enqueue(userId, 'persona_comment', { postId: post.id, personaId: persona.id }, rand(0, 30_000));
    return;
  }
  if (roll < share.post + share.comment + share.reply) {
    // Deux membres discutent entre eux.
    const c = q.one(
      `SELECT id, post_id, persona_id FROM comments WHERE user_id = ? AND persona_id IS NOT NULL AND created_at >= ? ORDER BY RANDOM() LIMIT 1`,
      userId,
      now(-2 * 24 * 3600_000)
    );
    // Une fois sur deux, c'est un complice ou un rival qui saute sur l'occasion.
    const persona = c && ((chance(0.5) && closestTo(userId, c.persona_id)) || otherPersona(userId, c.persona_id));
    if (c && persona) enqueue(userId, 'persona_comment', { postId: c.post_id, personaId: persona.id, parentId: c.id }, rand(0, 30_000));
    return;
  }
  if (roll >= share.post + share.comment + share.reply + share.likes) return; // battement sans effet
  // Une pluie de likes, réactions et votes sur les sondages récents (0 jeton).
  const posts = q.all('SELECT id, poll_json FROM posts WHERE user_id = ? AND no_ai = 0 AND created_at >= ? ORDER BY RANDOM() LIMIT 4', userId, now(-7 * 24 * 3600_000));
  let t = rand(0, 20_000);
  for (let i = 0; i < rand(2, 5) && posts.length; i++) {
    const persona = otherPersona(userId, null);
    if (persona) {
      const target = pick(posts);
      enqueue(userId, 'persona_like', { postId: target.id, personaId: persona.id }, t);
      if (chance(0.25)) enqueue(userId, 'persona_react', { postId: target.id, personaId: persona.id }, t + rand(5_000, 25_000));
      if (target.poll_json && chance(0.5)) enqueue(userId, 'persona_vote', { postId: target.id, personaId: persona.id }, t + rand(3_000, 20_000));
    }
    t += rand(10_000, 60_000);
  }
}
