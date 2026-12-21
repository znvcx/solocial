// Les proches : qui est dans la bulle, les invitations, les rôles, le départ.
import { Router } from 'express';
import crypto from 'node:crypto';
import { q, now } from '../db/index.js';
import { sha256 } from '../lib/crypto.js';
import { HttpError } from '../lib/util.js';
import { idOf } from '../lib/ids.js';
import { rateLimit } from '../lib/auth.js';
import { isAdmin, isInstanceAdmin, isOwner, roleOf, publicHuman, requireAdmin, requireOwner, emitBubble } from '../lib/bubble.js';
import { emit } from '../lib/events.js';
import { listInvites, createInvite, leaveBubble, bubbleName, MAX_HUMANS } from '../services/circle.js';
import { mePayload } from './auth.js';

export const router = Router();

function payload(req) {
  const host = q.one('SELECT * FROM users WHERE id = ?', req.bubbleId);
  const humans = q.all('SELECT * FROM users WHERE bubble_id = ? ORDER BY joined_at, id', req.bubbleId).map((u) => ({
    ...publicHuman(u),
    followers: u.follower_count,
    posts: q.one('SELECT COUNT(*) AS n FROM posts WHERE author_id = ? AND user_id = ? AND persona_id IS NULL', u.id, req.bubbleId).n,
  }));
  return {
    name: bubbleName(host),
    customName: host.bubble_name || null,
    role: roleOf(req.user),
    humans,
    max: MAX_HUMANS,
    invites: isAdmin(req.user) ? listInvites(req.bubbleId) : [],
  };
}

router.get('/', (req, res) => res.json(payload(req)));

/** Le nom de la bulle (« Chez les Martin ») : vide, elle redevient « La bulle de … ». */
router.patch('/', requireOwner, (req, res) => {
  const name = String(req.body.name ?? '').trim().replace(/\s+/g, ' ');
  if (name.length > 40) throw new HttpError(400, 'Le nom de la bulle fait au plus 40 caractères.');
  q.run('UPDATE users SET bubble_name = ? WHERE id = ?', name || null, req.bubbleId);
  emitBubble(req.bubbleId, 'bubble', { name: bubbleName(q.one('SELECT * FROM users WHERE id = ?', req.bubbleId)) });
  res.json(payload(req));
});

/** Nouveau lien d'invitation. Le jeton n'est montré qu'une fois : la base n'en garde que le haché. */
router.post('/invites', requireAdmin, (req, res) => {
  rateLimit(`invite-new:${req.user.id}`, 30, 3600_000);
  const humans = q.one('SELECT COUNT(*) AS n FROM users WHERE bubble_id = ?', req.bubbleId).n;
  if (humans >= MAX_HUMANS) throw new HttpError(400, `Ta bulle accueille déjà ${MAX_HUMANS} personnes, le maximum.`);
  // Seul l'hôte peut faire entrer un co-hôte.
  const role = req.body.role === 'admin' && isOwner(req.user) ? 'admin' : 'member';
  const { token, invite } = createInvite(req.bubbleId, req.user.id, { role, maxUses: req.body.maxUses, days: req.body.days, note: req.body.note });
  res.status(201).json({ token, invite, ...payload(req) });
});

router.delete('/invites/:id', requireAdmin, (req, res) => {
  const r = q.run('UPDATE invites SET revoked_at = ? WHERE id = ? AND bubble_id = ? AND revoked_at IS NULL', now(), idOf('invites', req.params.id), req.bubbleId);
  if (!r.changes) throw new HttpError(404, 'Invitation introuvable.');
  res.json(payload(req));
});

const humanOf = (req, uuid) => {
  const u = q.one('SELECT * FROM users WHERE id = ? AND bubble_id = ?', idOf('users', uuid), req.bubbleId);
  if (!u) throw new HttpError(404, "Cette personne n'est pas dans ta bulle.");
  return u;
};

/** Co-hôte ou simple membre : seul l'hôte en décide. */
router.patch('/members/:id', requireOwner, (req, res) => {
  const u = humanOf(req, req.params.id);
  if (isOwner(u)) throw new HttpError(400, 'Tu es l’hôte de cette bulle.');
  const role = req.body.role === 'admin' ? 'admin' : 'member';
  q.run('UPDATE users SET bubble_role = ? WHERE id = ?', role, u.id);
  emit(u.id, 'me:refresh', {});
  res.json(payload(req));
});

/** Retirer quelqu'un de la bulle : il garde son compte, avec une bulle à lui. Un co-hôte ne retire que des membres. */
router.delete('/members/:id', requireAdmin, (req, res) => {
  const u = humanOf(req, req.params.id);
  if (isOwner(u)) throw new HttpError(400, 'L’hôte ne peut pas être retiré de sa propre bulle.');
  if (u.id === req.user.id) throw new HttpError(400, 'Pour partir, utilise « Quitter la bulle ».');
  if (!isOwner(req.user) && u.bubble_role === 'admin') throw new HttpError(403, 'Seul l’hôte peut retirer un co-hôte.');
  q.run('DELETE FROM password_resets WHERE user_id = ?', u.id);
  leaveBubble(u.id);
  res.json(payload(req));
});

/** Lien de réinitialisation de mot de passe à usage unique (24 h) généré par l'hôte pour un proche. */
router.post('/members/:id/reset-link', requireOwner, (req, res) => {
  const u = humanOf(req, req.params.id);
  if (isOwner(u)) throw new HttpError(400, 'Change ton mot de passe depuis Réglages.');
  // Sinon un simple hôte pourrait prendre la main sur toute l'instance.
  if (isInstanceAdmin(u) && !isInstanceAdmin(req.user)) throw new HttpError(403, 'Le mot de passe de l’administrateur de l’instance ne se réinitialise pas d’ici.');
  const token = crypto.randomBytes(24).toString('base64url');
  const expiresAt = now(24 * 3600_000);
  q.run('DELETE FROM password_resets WHERE user_id = ?', u.id);
  q.run('INSERT INTO password_resets (token_hash, user_id, created_by, expires_at) VALUES (?, ?, ?, ?)', sha256(token), u.id, req.user.id, expiresAt);
  res.status(201).json({ token, expiresAt, user: { name: u.display_name, handle: u.username } });
});

/** Quitter la bulle de quelqu'un : on repart avec la sienne, vide. */
router.post('/leave', (req, res) => {
  if (isOwner(req.user)) throw new HttpError(400, 'Tu es l’hôte de cette bulle : tu ne peux pas la quitter.');
  leaveBubble(req.user.id);
  res.json(mePayload(req.user.id));
});
