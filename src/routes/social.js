import { Router } from 'express';
import { q, now, parseTime } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { publicPersona, createPersona, deletePersona, cleanInterests, MAX_CAST, MIN_CAST, activeCount } from '../services/personas.js';
import { ARCHETYPES, REGISTERS } from '../services/traits.js';
import { idOf } from '../lib/ids.js';
import { rateLimit } from '../lib/auth.js';
import { emit } from '../lib/events.js';
import { searchAll } from '../services/search.js';
import { listPosts } from '../services/posts.js';
import { listNotifications, unreadCount } from '../services/notifications.js';
import { topInterests, hasAI, keyLabel } from '../services/settings.js';
import { plan as planLife } from '../engine/life.js';

export const router = Router();

router.get('/notifications', (req, res) => {
  res.json({ notifications: listNotifications(req.user.id), unread: unreadCount(req.user.id) });
});

router.post('/notifications/read', (req, res) => {
  q.run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), req.user.id);
  res.json({ unread: 0 });
});

router.get('/personas', (req, res) => {
  const rows = q.all(
    `SELECT pe.*, (SELECT MAX(created_at) FROM comments c WHERE c.persona_id = pe.id) AS last_comment,
       (SELECT MAX(created_at) FROM posts p WHERE p.persona_id = pe.id) AS last_post
     FROM personas pe WHERE pe.user_id = ?`,
    req.user.id
  );
  const withActivity = rows
    .map((p) => ({ ...publicPersona(p), followsYou: !!p.follows_user, joinedAt: p.created_at, lastActiveAt: [p.last_comment, p.last_post].filter(Boolean).sort().pop() || p.created_at }))
    .sort((a, b) => parseTime(b.lastActiveAt) - parseTime(a.lastActiveAt));
  res.json({ personas: withActivity });
});

/** Caractères et registres proposés à la création d'un membre. */
router.get('/personas/traits', (_req, res) => res.json({ archetypes: ARCHETYPES, registers: REGISTERS }));

router.post('/personas', (req, res) => {
  const userId = req.user.id;
  rateLimit(`persona:${userId}`, 30, 3600_000);
  if (q.one('SELECT COUNT(*) AS n FROM personas WHERE user_id = ?', userId).n >= MAX_CAST) throw new HttpError(400, `Ta bulle compte déjà ${MAX_CAST} membres, le maximum.`);
  const name = String(req.body.name || '').trim();
  if (name.length < 2 || name.length > 40) throw new HttpError(400, 'Le nom du membre doit faire 2 à 40 caractères.');
  if (!cleanInterests(req.body.interests).length) throw new HttpError(400, 'Donne-lui au moins un centre d’intérêt : c’est ce qui guide ses lectures.');
  const p = createPersona(userId, req.body);
  res.status(201).json({ persona: { ...publicPersona(p), followsYou: false } });
});

const ownPersona = (userId, uuid) => {
  const p = q.one('SELECT * FROM personas WHERE id = ? AND user_id = ?', idOf('personas', uuid), userId);
  if (!p) throw new HttpError(404, "Ce membre n'existe pas dans ta bulle.");
  return p;
};

/** Suivre, mettre en sourdine, ou retoucher le portrait d'un membre. */
router.patch('/personas/:id', (req, res) => {
  const userId = req.user.id;
  const p = ownPersona(userId, req.params.id);
  const b = req.body;
  const text = (key, max, min = 0) => {
    if (b[key] === undefined) return undefined;
    const v = String(b[key]).trim();
    if (v.length < min || v.length > max) throw new HttpError(400, `Ce champ fait ${min ? `${min} à ` : 'au plus '}${max} caractères.`);
    return v;
  };
  const sets = {
    followed: b.followed === undefined ? undefined : b.followed ? 1 : 0,
    muted: b.muted === undefined ? undefined : b.muted ? 1 : 0,
    display_name: text('name', 40, 2),
    bio: text('bio', 200),
    worldview: text('worldview', 300),
    tone: text('tone', 120),
    archetype: text('archetype', 160),
    register: text('register', 120),
    interests: b.interests === undefined ? undefined : JSON.stringify(cleanInterests(b.interests)),
    agreeableness: b.agreeableness === undefined ? undefined : Math.max(0, Math.min(100, Math.round(Number(b.agreeableness) || 0))),
  };
  if (sets.interests === '[]') throw new HttpError(400, 'Garde au moins un centre d’intérêt.');
  const entries = Object.entries(sets).filter(([, v]) => v !== undefined);
  if (entries.length) q.run(`UPDATE personas SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`, ...entries.map(([, v]) => v), p.id);
  // Mis en sourdine : ses réactions déjà programmées tombent.
  if (sets.muted === 1) q.run("UPDATE jobs SET status = 'failed', last_error = 'membre en sourdine' WHERE user_id = ? AND status = 'queued' AND json_extract(payload, '$.personaId') = ?", userId, p.id);
  const fresh = q.one('SELECT * FROM personas WHERE id = ?', p.id);
  res.json({ persona: { ...publicPersona(fresh), followsYou: !!fresh.follows_user } });
});

router.delete('/personas/:id', (req, res) => {
  const userId = req.user.id;
  const p = ownPersona(userId, req.params.id);
  deletePersona(userId, p.id);
  emit(userId, 'me', { followerCount: q.one('SELECT follower_count FROM users WHERE id = ?', userId).follower_count });
  // Sous le minimum, un nouveau membre viendra compléter la bulle.
  res.json({ ok: true, replaced: activeCount(userId) < MIN_CAST });
});

router.get('/search', (req, res) => {
  rateLimit(`find:${req.user.id}`, 120, 60_000);
  res.json(searchAll(req.user.id, String(req.query.q || '')));
});

router.get('/personas/:handle', (req, res) => {
  const p = q.one('SELECT * FROM personas WHERE user_id = ? AND handle = ?', req.user.id, req.params.handle);
  if (!p) throw new HttpError(404, "Ce membre n'existe pas dans ta bulle.");
  const stats = q.one(
    `SELECT (SELECT COUNT(*) FROM posts WHERE persona_id = ?) AS posts,
            (SELECT COUNT(*) FROM comments WHERE persona_id = ?) AS comments`,
    p.id,
    p.id
  );
  const key = p.ai_key_id ? q.one('SELECT * FROM ai_keys WHERE id = ?', p.ai_key_id) : null;
  res.json({
    persona: { ...publicPersona(p), followsYou: !!p.follows_user, joinedAt: p.created_at, tone: p.tone, worldview: p.worldview, register: p.register, voice: key ? keyLabel(key) : null, ...stats },
    posts: listPosts(req.user.id, { personaId: p.id, limit: 30 }),
  });
});

router.get('/me/posts', (req, res) => res.json({ posts: listPosts(req.user.id, { mine: true, limit: 30 }) }));

// Signe de présence envoyé par le navigateur quand l'onglet est visible et que l'utilisateur interagit.
// (Le marquage lui-même est fait par loadUser pour toute requête non-GET.)
router.post('/presence', (_req, res) => res.json({ ok: true }));

router.get('/interests', (req, res) => res.json({ interests: topInterests(req.user.id, 14) }));

// "Réveiller la bulle" : un battement de vie immédiat, limité à un toutes les 20 s.
const lastNudge = new Map();
router.post('/life/nudge', (req, res) => {
  const t = lastNudge.get(req.user.id) || 0;
  if (Date.now() - t < 20_000) throw new HttpError(429, 'Ta bulle se réveille déjà. Patiente quelques secondes.');
  if (!hasAI(req.user.id)) throw new HttpError(400, 'Configure ton moteur IA pour réveiller ta bulle.');
  lastNudge.set(req.user.id, Date.now());
  planLife(req.user.id);
  planLife(req.user.id);
  res.json({ ok: true });
});
