// La mémoire des membres IA : quelques faits par personne et par membre, lisibles et effaçables par elle.
// Ils sont notés dans le même appel que le commentaire ou la réponse : aucun appel de plus.
import { q, now } from '../db/index.js';
import { norm, truncate } from '../lib/util.js';
import { activeSince } from '../lib/auth.js';

export const MAX_PER_PAIR = 20; // au-delà, le plus ancien est oublié
export const MAX_FACT = 160;
const IN_PROMPT = 6;
const DAY = 24 * 3600_000;

export const memoryEnabled = (userId) => !!q.one('SELECT memory FROM users WHERE id = ?', userId)?.memory;

export const cleanFact = (v) =>
  truncate(
    String(typeof v === 'string' ? v : '')
      .replace(/[\p{C}\s]+/gu, ' ')
      .replace(/[<>]/g, (c) => (c === '<' ? '‹' : '›'))
      .trim(),
    MAX_FACT
  );

/** Ce que le membre sait de la personne, du plus ancien au plus récent (pour le prompt). */
export function recall(userId, personaId, limit = IN_PROMPT) {
  if (!memoryEnabled(userId)) return [];
  return q.all('SELECT fact, created_at FROM persona_memories WHERE user_id = ? AND persona_id = ? ORDER BY id DESC LIMIT ?', userId, personaId, limit).reverse();
}

/** Retient un fait (ignoré s'il est déjà connu ou si la personne a coupé la mémoire). Renvoie true s'il est nouveau. */
export function remember(userId, personaId, fact, { postId = null, commentId = null } = {}) {
  const clean = cleanFact(fact);
  if (clean.length < 4 || !memoryEnabled(userId)) return false;
  const known = q.all('SELECT fact FROM persona_memories WHERE user_id = ? AND persona_id = ?', userId, personaId);
  if (known.some((k) => norm(k.fact) === norm(clean))) return false;
  q.run('INSERT INTO persona_memories (user_id, persona_id, fact, post_id, comment_id) VALUES (?, ?, ?, ?, ?)', userId, personaId, clean, postId, commentId);
  q.run(
    `DELETE FROM persona_memories WHERE user_id = ? AND persona_id = ? AND id NOT IN
       (SELECT id FROM persona_memories WHERE user_id = ? AND persona_id = ? ORDER BY id DESC LIMIT ?)`,
    userId,
    personaId,
    userId,
    personaId,
    MAX_PER_PAIR
  );
  return true;
}

/**
 * Le prochain souvenir sur lequel un membre peut prendre des nouvelles : d'une personne présente,
 * vieux de 18 h à 14 jours, jamais relancé, et au plus une relance par personne et par jour.
 */
export function dueCheckin(bubbleId) {
  return q.one(
    `SELECT m.id FROM persona_memories m
     JOIN users u ON u.id = m.user_id AND u.bubble_id = ? AND u.memory = 1 AND u.present_at >= ?
     JOIN personas pe ON pe.id = m.persona_id AND pe.user_id = u.bubble_id AND pe.muted = 0 AND pe.official = 0
     WHERE m.followed_up_at IS NULL AND m.created_at <= ? AND m.created_at >= ?
       AND NOT EXISTS (SELECT 1 FROM persona_unfollows x WHERE x.persona_id = m.persona_id AND x.user_id = m.user_id)
       AND NOT EXISTS (SELECT 1 FROM persona_memories r WHERE r.user_id = m.user_id AND r.followed_up_at >= ?)
     ORDER BY m.id DESC LIMIT 1`,
    bubbleId,
    activeSince(),
    now(-18 * 3600_000),
    now(-14 * DAY),
    now(-DAY)
  );
}

export const markFollowedUp = (id) => q.run('UPDATE persona_memories SET followed_up_at = ? WHERE id = ?', now(), id);

export const publicMemory = (m) => ({ id: m.uuid, fact: m.fact, createdAt: m.created_at });

export const listMemories = (userId, personaId) =>
  q.all('SELECT * FROM persona_memories WHERE user_id = ? AND persona_id = ? ORDER BY id DESC', userId, personaId).map(publicMemory);

/** Pour l'export : tout ce que les membres ont retenu de la personne. */
export const exportMemories = (userId) =>
  q
    .all('SELECT pe.handle, m.fact, m.created_at FROM persona_memories m JOIN personas pe ON pe.id = m.persona_id WHERE m.user_id = ? ORDER BY m.id', userId)
    .map((m) => ({ member: `@${m.handle}`, fact: m.fact, createdAt: m.created_at }));
