import crypto from 'node:crypto';
import { q, parseTime } from '../db/index.js';
import { norm, jsonParse } from '../lib/util.js';
import { emit } from '../lib/events.js';
import * as brain from './brain.js';
import { topInterests } from './settings.js';

export const MIN_CAST = 10;
const MAX_CAST = 32;

export const personaInterests = (p) => jsonParse(p.interests, []);

export function publicPersona(p) {
  return {
    id: p.id,
    type: 'persona',
    handle: p.handle,
    name: p.display_name,
    avatarSeed: p.avatar_seed,
    bio: p.bio,
    interests: personaInterests(p),
    stance: p.stance,
    followers: p.followers,
  };
}

function insertPersonas(userId, list) {
  const created = [];
  for (const p of list) {
    let handle = p.handle;
    for (let i = 2; q.one('SELECT 1 FROM personas WHERE user_id = ? AND handle = ?', userId, handle); i++) handle = `${p.handle}${i}`;
    const r = q.run(
      `INSERT INTO personas (user_id, handle, display_name, avatar_seed, bio, tone, style, stance, interests, activity, followers)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      Math.floor(40 + Math.random() * 2400)
    );
    created.push(q.one('SELECT * FROM personas WHERE id = ?', r.lastInsertRowid));
  }
  return created;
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
  const count = q.one('SELECT COUNT(*) AS n FROM personas WHERE user_id = ?', userId).n;
  if (count >= MIN_CAST) return [];
  const categories = q.all('SELECT DISTINCT category FROM feeds WHERE user_id = ?', userId).map((r) => r.category);
  const interests = [...topInterests(userId, 6).map((i) => i.topic), ...categories];
  const taken = q.all('SELECT handle FROM personas WHERE user_id = ?', userId).map((r) => r.handle);
  const list = await brain.generatePersonas(ctx, { count: MIN_CAST - count, userInterests: interests, takenHandles: taken });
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
export function pickPersonas(userId, { topics = [], n = 1, exclude = [] } = {}) {
  return q
    .all('SELECT * FROM personas WHERE user_id = ?', userId)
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
  const [spec] = await brain.generatePersonas(ctx, { count: 1, focusTopics: [topic], takenHandles: all.map((p) => p.handle) });
  if (!spec) return null;
  const [p] = insertPersonas(userId, [spec]);
  emit(userId, 'persona:new', publicPersona(p));
  return p;
}
