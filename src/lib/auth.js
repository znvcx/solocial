import { q, now, parseTime } from '../db/index.js';
import { config } from '../config.js';
import { randomToken, sha256 } from './crypto.js';
import { HttpError } from './util.js';
import { runAs } from './actor.js';
import { getRuntimeConfig } from '../services/appConfig.js';
import { closeSession, closeUser } from './events.js';

const COOKIE = 'solocial_sid';
const TTL_MS = 30 * 24 * 3600 * 1000;
const MUTATING_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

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
  if (token) {
    const hash = sha256(token);
    q.run('DELETE FROM sessions WHERE token_hash = ?', hash);
    closeSession(hash);
  }
  clearSessionCookie(res);
}

/** Supprime toutes les sessions de l'utilisateur sauf celle de la requête ; renvoie leur nombre. */
export function revokeOtherSessions(req, userId) {
  const token = readCookie(req, COOKIE);
  const keepHash = token ? sha256(token) : null;
  const changes = q.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', userId, keepHash || '').changes;
  closeUser(userId, { exceptSessionHash: keepHash });
  return changes;
}

/** Supprime toutes les sessions d'un utilisateur et ferme ses flux SSE ouverts. */
export function revokeUserSessions(userId) {
  const changes = q.run('DELETE FROM sessions WHERE user_id = ?', userId).changes;
  closeUser(userId);
  return changes;
}

/** Vrai si la session existe toujours et n'a pas expiré. */
export const sessionValid = (sessionHash) =>
  !!q.one('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?', sessionHash, now());

/** Signe de présence : la personne est là, et sa bulle se réveille (elle vit tant qu'un de ses humains est là). */
export function markActive(userId) {
  const t = now();
  q.run('UPDATE users SET present_at = ?, active_at = ? WHERE id = ?', t, t, userId);
  q.run('UPDATE users SET active_at = ? WHERE id = (SELECT bubble_id FROM users WHERE id = ?) AND id <> ?', t, userId, userId);
}

// Au-delà de 3 heures sans visite, la visite précédente sert de repère au résumé « pendant ton absence ».
const VISIT_GAP_MS = 3 * 3600_000;

/** Vrai si l'utilisateur a donné signe de vie dans les IDLE_MINUTES dernières minutes. */
export const activeSince = () => now(-getRuntimeConfig('behavior.idleMinutes', config.idleMinutes) * 60_000);

/** Attache req.user si une session valide existe. */
export function loadUser(req, _res, next) {
  const token = readCookie(req, COOKIE);
  if (token) {
    const tokenHash = sha256(token);
    const row = q.one(
      `SELECT u.*, s.expires_at AS session_expires_at FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      tokenHash,
      now()
    );
    if (row) {
      const { session_expires_at: sessionExpiresAt, ...user } = row;
      req.user = user;
      req.sessionHash = tokenHash;
      req.sessionExpiresAt = sessionExpiresAt;
      req.bubbleId = user.bubble_id || user.id;
      // Throttle : on ne réécrit last_seen qu'une fois par minute.
      const gap = Date.now() - parseTime(user.last_seen_at);
      if (gap > 60_000) {
        if (gap > VISIT_GAP_MS && user.last_seen_at) q.run('UPDATE users SET prev_seen_at = ? WHERE id = ?', user.last_seen_at, user.id);
        q.run('UPDATE users SET last_seen_at = ? WHERE id = ?', now(), user.id);
      }
      // Une action (POST, PATCH…) prouve la présence ; une simple lecture non :
      // un onglet oublié qui recharge son fil ne doit pas tenir la bulle éveillée.
      if (MUTATING_METHODS.includes(req.method) && Date.now() - parseTime(user.present_at) > 15_000) markActive(user.id);
      // Ce que la requête déclenche côté IA se fait au nom de cette personne.
      return runAs(user.id, next);
    }
  }
  next();
}

export function requireAuth(req, _res, next) {
  if (!req.user) throw new HttpError(401, 'Connecte-toi pour continuer.');
  next();
}

/** Protection CSRF : un formulaire tiers ne peut pas ajouter l’en-tête exigé sur les requêtes mutantes. */
export function requireJson(req, _res, next) {
  if (MUTATING_METHODS.includes(req.method) && req.headers['x-solocial'] !== '1') {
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

/** Sessions expirées : supprimées par le nettoyage horaire du moteur, avec fermeture des flux liés. */
export function purgeSessions() {
  const t = now();
  const expired = q.all('SELECT token_hash FROM sessions WHERE expires_at <= ?', t);
  const r = q.run('DELETE FROM sessions WHERE expires_at <= ?', t);
  for (const row of expired) closeSession(row.token_hash);
  return r;
}
