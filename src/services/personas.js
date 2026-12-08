import crypto from 'node:crypto';
import { q, tx, parseTime } from '../db/index.js';
import { norm, jsonParse, slugHandle } from '../lib/util.js';
import { emit } from '../lib/events.js';
import * as brain from './brain.js';
import { topInterests, leastLoadedKey } from './settings.js';
import { spreadEchoes, makeSlots } from './traits.js';

export const MIN_CAST = 10;
export const MAX_CAST = 32;

/** Membres qui participent : ceux en sourdine ne comptent pas pour garder la bulle vivante. */
export const activeCount = (userId) => q.one('SELECT COUNT(*) AS n FROM personas WHERE user_id = ? AND muted = 0', userId).n;

export const personaInterests = (p) => jsonParse(p.interests, []);

export function publicPersona(p) {
  return {
    id: p.uuid,
    type: 'persona',
    handle: p.handle,
    name: p.display_name,
    avatarSeed: p.avatar_seed,
    bio: p.bio,
    interests: personaInterests(p),
    stance: p.stance,
    archetype: p.archetype,
    agreeableness: p.agreeableness,
    followers: p.followers,
    followed: p.followed !== 0,
    muted: !!p.muted,
  };
}

/** Redistribue les niveaux d'écho de tous les membres autour du curseur de l'utilisateur (80 % proches, 20 % étalés). */
export function rerollEchoes(userId) {
  const cursor = q.one('SELECT echo_level FROM users WHERE id = ?', userId)?.echo_level ?? 70;
  const ids = q.all('SELECT id FROM personas WHERE user_id = ? ORDER BY id', userId);
  const levels = spreadEchoes(ids.length, cursor);
  tx(() => ids.forEach((p, i) => q.run('UPDATE personas SET echo_level = ? WHERE id = ?', levels[i], p.id)));
}

function insertPersonas(userId, list) {
  const ids = tx(() => list.map((p) => insertPersona(userId, p)));
  // Un nouveau membre change la répartition : on redistribue pour garder ~80 % près du curseur.
  if (ids.length) rerollEchoes(userId);
  return ids.map((id) => q.one('SELECT * FROM personas WHERE id = ?', id));
}

function insertPersona(userId, p) {
  let handle = p.handle;
  for (let i = 2; q.one('SELECT 1 FROM personas WHERE user_id = ? AND handle = ?', userId, handle); i++) handle = `${p.handle}${i}`;
  const r = q.run(
    `INSERT INTO personas (user_id, handle, display_name, avatar_seed, bio, tone, style, stance, interests, activity, followers,
       archetype, worldview, agreeableness, register, length_pref, ai_key_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    userId,
    handle,
    p.displayName,
    crypto.randomBytes(6).toString('hex'),
    p.bio,
    p.tone,
    p.style,
    p.stance,
    JSON.stringify(p.interests),
    p.activity,
    Math.floor(40 + Math.random() * 2400),
    p.archetype || '',
    p.worldview || '',
    p.agreeableness ?? 50,
    p.register || '',
    p.lengthPref || '',
    leastLoadedKey(userId) // chaque nouveau membre rejoint le moteur le moins chargé
  );
  return r.lastInsertRowid;
}

const casting = new Map();

/** Garantit un casting minimal, inspiré des catégories de flux et des intérêts de l'utilisateur. */
export function ensureCast(ctx) {
  // Un seul casting à la fois par utilisateur : plusieurs jobs peuvent le demander en même temps.
  const id = ctx.user.id;
  if (casting.has(id)) return casting.get(id).then(() => []);
  const job = buildCast(ctx).finally(() => casting.delete(id));
  casting.set(id, job);
  return job;
}

async function buildCast(ctx) {
  const userId = ctx.user.id;
  const count = activeCount(userId);
  if (count >= MIN_CAST) return [];
  if (q.one('SELECT COUNT(*) AS n FROM personas WHERE user_id = ?', userId).n >= MAX_CAST) return [];
  const categories = q.all('SELECT DISTINCT category FROM feeds WHERE user_id = ?', userId).map((r) => r.category);
  const interests = [...topInterests(userId, 6).map((i) => i.topic), ...categories];
  const existing = q.all('SELECT handle, archetype FROM personas WHERE user_id = ?', userId);
  const list = await brain.generatePersonas(ctx, {
    count: MIN_CAST - count,
    userInterests: interests,
    takenHandles: existing.map((r) => r.handle),
    takenArchetypes: existing.map((r) => r.archetype),
  });
  const created = insertPersonas(userId, list);
  for (const p of created) emit(userId, 'persona:new', publicPersona(p));
  return created;
}

const overlap = (a, b) => {
  let s = 0;
  for (const x of a.map(norm)) for (const y of b.map(norm)) s += x === y ? 1 : x && y && (x.includes(y) || y.includes(x)) ? 0.5 : 0;
  return s;
};

/** Choisit des personas, en favorisant ceux qui partagent les sujets donnés. */
export function pickPersonas(userId, { topics = [], n = 1, exclude = [], followedOnly = false } = {}) {
  const all = q.all('SELECT * FROM personas WHERE user_id = ? AND muted = 0', userId);
  // Partages d'articles et posts spontanés : par les membres suivis, sinon ils n'arriveraient pas dans le fil.
  const followed = followedOnly ? all.filter((p) => p.followed) : all;
  return (followed.length ? followed : all)
    .filter((p) => !exclude.includes(p.id))
    .map((p) => ({ p, s: overlap(personaInterests(p), topics) * 2 + Math.random() * 1.6 + p.activity * 0.15 }))
    .sort((a, b) => b.s - a.s)
    .slice(0, n)
    .map((x) => x.p);
}

/**
 * Effet miroir : si un sujet revient souvent chez l'utilisateur et qu'aucun persona ne le couvre,
 * un nouveau membre passionné par ce sujet arrive et s'abonne.
 */
export async function maybeSpawnMirror(ctx, topics) {
  const userId = ctx.user.id;
  const strong = q
    .all('SELECT topic, weight FROM interests WHERE user_id = ? AND weight >= 1.8 ORDER BY weight DESC LIMIT 5', userId)
    .filter((i) => topics.some((t) => norm(t) === norm(i.topic)));
  if (!strong.length) return null;
  const all = q.all('SELECT * FROM personas WHERE user_id = ?', userId);
  if (all.length >= MAX_CAST) return null;
  const latest = Math.max(0, ...all.map((p) => parseTime(p.created_at)));
  if (Date.now() - latest < 90 * 60_000) return null;
  const topic = strong.find((i) => !all.some((p) => overlap(personaInterests(p), [i.topic]) >= 1))?.topic;
  if (!topic) return null;
  const [spec] = await brain.generatePersonas(ctx, { count: 1, focusTopics: [topic], takenHandles: all.map((p) => p.handle), takenArchetypes: all.map((p) => p.archetype) });
  if (!spec) return null;
  const [p] = insertPersonas(userId, [spec]);
  emit(userId, 'persona:new', publicPersona(p));
  return p;
}

/**
 * Choisit des commentateurs aux tempéraments éloignés : le premier est le plus concerné par le sujet,
 * les suivants sont ceux dont le degré d'accord diffère le plus des déjà choisis.
 */
export function pickDiverse(userId, { topics = [], n = 3, exclude = [] } = {}) {
  const pool = pickPersonas(userId, { topics, n: Math.max(n * 3, 8), exclude });
  if (pool.length <= 1) return pool;
  const chosen = [pool.shift()];
  while (chosen.length < n && pool.length) {
    let best = 0;
    let bestScore = -1;
    pool.forEach((p, i) => {
      const spread = Math.min(...chosen.map((c) => Math.abs((c.agreeableness ?? 50) - (p.agreeableness ?? 50))));
      const archetypeNew = chosen.every((c) => c.archetype !== p.archetype) ? 15 : 0;
      const score = spread + archetypeNew + Math.random() * 10;
      if (score > bestScore) [best, bestScore] = [i, score];
    });
    chosen.push(pool.splice(best, 1)[0]);
  }
  return chosen;
}

// ---------------------------------------------------------------- gestion par l'utilisateur

const clip = (v, n) => String(v ?? '').trim().slice(0, n);
export const cleanInterests = (v) =>
  [...new Set((Array.isArray(v) ? v : String(v || '').split(','))
    .map((t) => String(t).toLowerCase().trim().slice(0, 32))
    .filter(Boolean))].slice(0, 8);

/** Un membre créé à la main : les champs laissés vides sont tirés au sort comme pour le casting. */
export function createPersona(userId, spec) {
  const taken = q.all('SELECT archetype FROM personas WHERE user_id = ?', userId).map((r) => r.archetype);
  const [slot] = makeSlots(1, taken);
  const name = clip(spec.name, 40);
  const [p] = insertPersonas(userId, [
    {
      handle: slugHandle(spec.handle || name),
      displayName: name,
      bio: clip(spec.bio, 200),
      tone: clip(spec.tone, 120),
      style: '',
      stance: 'curieux',
      interests: cleanInterests(spec.interests),
      activity: 3,
      archetype: clip(spec.archetype, 160) || slot.archetype,
      worldview: clip(spec.worldview, 300),
      agreeableness: Number.isFinite(Number(spec.agreeableness)) && spec.agreeableness !== '' && spec.agreeableness !== null ? Math.max(0, Math.min(100, Math.round(Number(spec.agreeableness)))) : slot.agreeableness,
      register: clip(spec.register, 120) || slot.register,
      lengthPref: slot.lengthPref,
    },
  ]);
  emit(userId, 'persona:new', publicPersona(p));
  return p;
}

/**
 * Exclure un membre : il part avec tout ce qu'il a écrit. Les compteurs dénormalisés
 * (likes, commentaires, abonnés) sont recalculés, puisque ses likes et ses commentaires disparaissent aussi.
 */
export function deletePersona(userId, personaId) {
  tx(() => {
    q.run('DELETE FROM personas WHERE id = ? AND user_id = ?', personaId, userId);
    q.run(
      `UPDATE posts SET comment_count = (SELECT COUNT(*) FROM comments c WHERE c.post_id = posts.id),
         like_count = (SELECT COUNT(*) FROM likes l WHERE l.post_id = posts.id) WHERE user_id = ?`,
      userId
    );
    q.run('UPDATE comments SET like_count = (SELECT COUNT(*) FROM likes l WHERE l.comment_id = comments.id) WHERE user_id = ?', userId);
    q.run('UPDATE users SET follower_count = (SELECT COUNT(*) FROM personas WHERE user_id = ? AND follows_user = 1) WHERE id = ?', userId, userId);
  });
}
