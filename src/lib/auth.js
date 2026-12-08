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
    if (k !== name) continue;
    try {
      return decodeURIComponent(v.join('='));
    } catch {
      return null; // cookie malformé : traité comme absent plutôt qu'en erreur 500
    }
  }
  return null;
}

// Secure si SECURE_COOKIES le dit, ou si la requête est arrivée en HTTPS : req.secure lit
// X-Forwarded-Proto envoyé par le proxy local (trust proxy = loopback), un oubli de réglage ne laisse plus filer le cookie en clair.
const cookieOptions = (req) => ({ httpOnly: true, sameSite: 'lax', secure: config.secureCookies || !!req?.secure, path: config.basePath });
export const clearSessionCookie = (res) => res.clearCookie(COOKIE, cookieOptions(res.req));

export function createSession(res, userId) {
  const token = randomToken();
  q.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256(token), userId, now(TTL_MS));
  res.cookie(COOKIE, token, { ...cookieOptions(res.req), maxAge: TTL_MS });
}

export function destroySession(req, res) {
  const token = readCookie(req, COOKIE);
  if (token) q.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
  clearSessionCookie(res);
}

/** Supprime toutes les sessions de l'utilisateur sauf celle de la requête ; renvoie leur nombre. */
export function revokeOtherSessions(req, userId) {
  const token = readCookie(req, COOKIE);
  return q.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', userId, token ? sha256(token) : '').changes;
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

// Limiteur très simple (connexion, recherche…). Les fenêtres expirées sont purgées régulièrement,
// sinon la table grossirait sans fin avec chaque IP ou identifiant essayé.
const attempts = new Map();
export function rateLimit(key, max = 10, windowMs = 15 * 60_000) {
  const t = Date.now();
  const entry = attempts.get(key);
  if (!entry || t > entry.until) {
    attempts.set(key, { until: t + windowMs, count: 1 });
    return;
  }
  entry.count += 1;
  if (entry.count > max) throw new HttpError(429, 'Trop de tentatives. Réessaie dans quelques minutes.');
}
setInterval(() => {
  const t = Date.now();
  for (const [k, e] of attempts) if (t > e.until) attempts.delete(k);
}, 10 * 60_000).unref();

/** Sessions expirées : supprimées par le nettoyage horaire du moteur. */
export const purgeSessions = () => q.run('DELETE FROM sessions WHERE expires_at <= ?', now());
