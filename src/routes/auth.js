import { Router } from 'express';
import crypto from 'node:crypto';
import { q } from '../db/index.js';
import { config } from '../config.js';
import { hashPassword, verifyPassword } from '../lib/crypto.js';
import { createSession, destroySession, rateLimit, requireAuth } from '../lib/auth.js';
import { HttpError } from '../lib/util.js';
import { publicKeys, topInterests } from '../services/settings.js';
import { unreadCount } from '../services/notifications.js';

export const router = Router();

export function mePayload(userId) {
  const u = q.one('SELECT * FROM users WHERE id = ?', userId);
  const keys = publicKeys(userId);
  return {
    user: {
      id: u.id,
      email: u.email,
      handle: u.username,
      name: u.display_name,
      bio: u.bio,
      avatarSeed: u.avatar_seed,
      echoLevel: u.echo_level,
      activityLevel: u.activity_level,
      language: u.language,
      followerCount: u.follower_count,
      createdAt: u.created_at,
    },
    // ai : moteur par défaut (null tant qu'aucun n'est configuré) ; keys : tous les moteurs.
    ai: keys.find((k) => k.isDefault) || keys[0] || null,
    keys,
    counts: {
      feeds: q.one('SELECT COUNT(*) AS n FROM feeds WHERE user_id = ?', userId).n,
      personas: q.one('SELECT COUNT(*) AS n FROM personas WHERE user_id = ?', userId).n,
      posts: q.one('SELECT COUNT(*) AS n FROM posts WHERE user_id = ? AND persona_id IS NULL', userId).n,
      unread: unreadCount(userId),
    },
    interests: topInterests(userId, 14),
  };
}

router.post('/register', (req, res) => {
  if (!config.allowRegistration) throw new HttpError(403, 'Les inscriptions sont fermées sur ce serveur.');
  rateLimit(`register:${req.ip}`, 10, 3600_000);
  const email = String(req.body.email || '').trim();
  const username = String(req.body.username || '').trim();
  const name = String(req.body.name || '').trim();
  const password = String(req.body.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "L'adresse e-mail n'est pas valide.");
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) throw new HttpError(400, "L'identifiant doit faire 3 à 20 caractères : lettres, chiffres ou _.");
  if (name.length < 1 || name.length > 40) throw new HttpError(400, 'Ton nom affiché doit faire 1 à 40 caractères.');
  if (password.length < 8) throw new HttpError(400, 'Le mot de passe doit faire au moins 8 caractères.');
  if (q.one('SELECT 1 FROM users WHERE email = ?', email)) throw new HttpError(409, 'Un compte existe déjà avec cette adresse.');
  if (q.one('SELECT 1 FROM users WHERE username = ?', username)) throw new HttpError(409, 'Cet identifiant est déjà pris.');
  const r = q.run(
    'INSERT INTO users (email, username, display_name, password_hash, avatar_seed, last_seen_at) VALUES (?, ?, ?, ?, ?, datetime(\'now\'))',
    email,
    username,
    name,
    hashPassword(password),
    crypto.randomBytes(6).toString('hex')
  );
  createSession(res, r.lastInsertRowid);
  res.status(201).json(mePayload(r.lastInsertRowid));
});

router.post('/login', (req, res) => {
  rateLimit(`login:${req.ip}`);
  const login = String(req.body.login || '').trim();
  const user = q.one('SELECT * FROM users WHERE email = ? OR username = ?', login, login);
  if (!user || !verifyPassword(String(req.body.password || ''), user.password_hash)) {
    throw new HttpError(401, 'Identifiant ou mot de passe incorrect.');
  }
  createSession(res, user.id);
  res.json(mePayload(user.id));
});

router.post('/logout', (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => res.json(mePayload(req.user.id)));
