import { Router } from 'express';
import { q, now, parseTime } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { publicPersona } from '../services/personas.js';
import { listPosts } from '../services/posts.js';
import { listNotifications, unreadCount } from '../services/notifications.js';
import { topInterests } from '../services/settings.js';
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
    .map((p) => ({ ...publicPersona(p), followsYou: !!p.follows_user, lastActiveAt: [p.last_comment, p.last_post].filter(Boolean).sort().pop() || p.created_at }))
    .sort((a, b) => parseTime(b.lastActiveAt) - parseTime(a.lastActiveAt));
  res.json({ personas: withActivity });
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
  res.json({
    persona: { ...publicPersona(p), followsYou: !!p.follows_user, joinedAt: p.created_at, tone: p.tone, ...stats },
    posts: listPosts(req.user.id, { personaId: p.id, limit: 30 }),
  });
});

router.get('/me/posts', (req, res) => res.json({ posts: listPosts(req.user.id, { mine: true, limit: 30 }) }));

router.get('/interests', (req, res) => res.json({ interests: topInterests(req.user.id, 14) }));

// "Réveiller la bulle" : un battement de vie immédiat, limité à un toutes les 20 s.
const lastNudge = new Map();
router.post('/life/nudge', (req, res) => {
  const t = lastNudge.get(req.user.id) || 0;
  if (Date.now() - t < 20_000) throw new HttpError(429, 'Ta bulle se réveille déjà. Patiente quelques secondes.');
  if (!q.one('SELECT 1 FROM ai_settings WHERE user_id = ?', req.user.id)) throw new HttpError(400, 'Configure ton moteur IA pour réveiller ta bulle.');
  lastNudge.set(req.user.id, Date.now());
  planLife(req.user.id);
  planLife(req.user.id);
  res.json({ ok: true });
});
