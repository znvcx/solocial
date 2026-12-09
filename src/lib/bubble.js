// La bulle partagée : un hôte (dont la bulle porte l'id) et les proches qu'il a invités.
// Les tables de contenu (sources, membres IA, posts, jobs, moteurs…) portent l'id de la bulle ;
// ce qui est propre à chaque personne (intérêts, notifications, lu / enregistré) porte l'id de la personne.
import { q } from '../db/index.js';
import { emit } from './events.js';
import { HttpError } from './util.js';
import { activeSince } from './auth.js';
import { avatarUrl } from '../services/avatars.js';

export const bubbleOf = (user) => user.bubble_id || user.id;
export const isOwner = (user) => bubbleOf(user) === user.id;
export const isAdmin = (user) => isOwner(user) || user.bubble_role === 'admin';
export const roleOf = (user) => (isOwner(user) ? 'owner' : user.bubble_role === 'admin' ? 'admin' : 'member');

/** Celui qui lit : sa personne (id) et sa bulle. */
export const viewerOf = (req) => ({ id: req.user.id, bubble: req.bubbleId });

/** Les humains d'une bulle (hôte compris). */
export const humanIds = (bubbleId) => q.all('SELECT id FROM users WHERE bubble_id = ?', bubbleId).map((r) => r.id);
export const humanCount = (bubbleId) => q.one('SELECT COUNT(*) AS n FROM users WHERE bubble_id = ?', bubbleId).n;

/** Humains présents devant leur écran en ce moment. */
export const presentHumans = (bubbleId) =>
  q.all('SELECT * FROM users WHERE bubble_id = ? AND present_at >= ? ORDER BY present_at DESC', bubbleId, activeSince());

/** Événement temps réel pour tous les humains de la bulle (sauf except). */
export function emitBubble(bubbleId, type, data = {}, { except = null } = {}) {
  for (const id of humanIds(bubbleId)) if (id !== except) emit(id, type, data);
}

/** Humain de la bulle à partir de son identifiant (@handle), sans tenir compte de la casse. */
export const humanByHandle = (bubbleId, handle) => q.one('SELECT * FROM users WHERE bubble_id = ? AND username = ?', bubbleId, String(handle || ''));

export function requireAdmin(req, _res, next) {
  if (!isAdmin(req.user)) throw new HttpError(403, 'Seuls l’hôte de la bulle et ses co-hôtes peuvent faire ça.');
  next();
}

export function requireOwner(req, _res, next) {
  if (!isOwner(req.user)) throw new HttpError(403, 'Seul l’hôte de la bulle peut faire ça.');
  next();
}

/** Carte publique d'un humain de la bulle. */
export const publicHuman = (u) => ({
  id: u.uuid,
  type: 'user',
  handle: u.username,
  name: u.display_name,
  avatarSeed: u.avatar_seed,
  avatar: avatarUrl(u.avatar_file),
  bio: u.bio,
  role: roleOf(u),
  joinedAt: u.joined_at || u.created_at,
  presentAt: u.present_at,
  online: !!u.present_at && u.present_at >= activeSince(),
});
