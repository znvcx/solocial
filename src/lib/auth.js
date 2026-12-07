import { q, now, parseTime } from '../db/index.js';
import { config } from '../config.js';
import { randomToken, sha256 } from './crypto.js';
import { HttpError } from './util.js';

const COOKIE = 'solocial_sid';
const TTL_MS = 30 * 24 * 3600 * 1000;

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function createSession(res, userId) {
  const token = randomToken();
  q.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256(token), userId, now(TTL_MS));
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secureCookies,
    maxAge: TTL_MS,
    path: config.basePath,
  });
}

export function destroySession(req, res) {
  const token = readCookie(req, COOKIE);
  if (token) q.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
  res.clearCookie(COOKIE, { path: config.basePath });
}

export const markActive = (userId) => q.run('UPDATE users SET active_at = ? WHERE id = ?', now(), userId);

/** Vrai si l'utilisateur a donné signe de vie dans les IDLE_MINUTES dernières minutes. */
export const activeSince = () => now(-config.idleMinutes * 60_000);

/** Attache req.user si une session valide existe. */
export function loadUser(req, _res, next) {
  const token = readCookie(req, COOKIE);
  if (token) {
    const row = q.one(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      sha256(token),
      now()
    );
    if (row) {
      req.user = row;
      // Throttle : on ne réécrit last_seen qu'une fois par minute.
      if (Date.now() - parseTime(row.last_seen_at) > 60_000) {
        q.run('UPDATE users SET last_seen_at = ? WHERE id = ?', now(), row.id);
      }
      // Une action (POST, PATCH…) prouve la présence ; une simple lecture non :
      // un onglet oublié qui recharge son fil ne doit pas tenir la bulle éveillée.
      if (req.method !== 'GET' && Date.now() - parseTime(row.active_at) > 15_000) markActive(row.id);
    }
  }
  next();
}

export function requireAuth(req, _res, next) {
  if (!req.user) throw new HttpError(401, 'Connecte-toi pour continuer.');
  next();
}

/** Protection CSRF : les requêtes qui modifient doivent être du JSON (pas de formulaire cross-site possible). */
export function requireJson(req, _res, next) {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.headers['x-solocial'] !== '1') {
    throw new HttpError(403, 'Requête refusée.');
  }
  next();
}

// Limiteur très simple pour la connexion.
const attempts = new Map();
export function rateLimit(key, max = 10, windowMs = 15 * 60_000) {
  const t = Date.now();
  const entry = attempts.get(key);
  if (!entry || t - entry.start > windowMs) {
    attempts.set(key, { start: t, count: 1 });
    return;
  }
  entry.count += 1;
  if (entry.count > max) throw new HttpError(429, 'Trop de tentatives. Réessaie dans quelques minutes.');
}
