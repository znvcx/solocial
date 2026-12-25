// Les proches d'une bulle : invitations, arrivée, départ, rôles, et le résumé « pendant ton absence ».
import { q, tx, now } from '../db/index.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { HttpError } from '../lib/util.js';
import { emit } from '../lib/events.js';
import { emitBubble, publicHuman } from '../lib/bubble.js';
import { notify } from './notifications.js';
import { recountFollowers } from './personas.js';
import { avatarUrl } from './avatars.js';

export const MAX_HUMANS = 24;
const MAX_OPEN_INVITES = 20;

const toInvite = (r) => ({
  id: r.uuid,
  role: r.role,
  note: r.note,
  maxUses: r.max_uses,
  uses: r.uses,
  expiresAt: r.expires_at,
  revoked: !!r.revoked_at,
  active: !r.revoked_at && r.uses < r.max_uses && r.expires_at > now(),
  createdAt: r.created_at,
  createdBy: r.creator,
});

export const listInvites = (bubbleId) =>
  q.all(
    `SELECT i.*, u.display_name AS creator FROM invites i LEFT JOIN users u ON u.id = i.created_by
     WHERE i.bubble_id = ? AND i.revoked_at IS NULL AND i.expires_at > ? AND i.uses < i.max_uses ORDER BY i.id DESC`,
    bubbleId,
    now()
  ).map(toInvite);

/** Crée un lien d'invitation. Le jeton n'est renvoyé qu'ici : la base n'en garde que le haché. */
export function createInvite(bubbleId, creatorId, { role = 'member', maxUses = 1, days = 7, note = '' } = {}) {
  const open = q.one("SELECT COUNT(*) AS n FROM invites WHERE bubble_id = ? AND revoked_at IS NULL AND expires_at > ? AND uses < max_uses", bubbleId, now()).n;
  if (open >= MAX_OPEN_INVITES) throw new HttpError(400, `Tu as déjà ${MAX_OPEN_INVITES} invitations en cours : révoque celles qui ne servent plus.`);
  const uses = Math.max(1, Math.min(20, Math.round(Number(maxUses) || 1)));
  const life = Math.max(1, Math.min(30, Math.round(Number(days) || 7)));
  const token = randomToken(24);
  const r = q.run(
    'INSERT INTO invites (bubble_id, created_by, token_hash, role, note, max_uses, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    bubbleId,
    creatorId,
    sha256(token),
    role === 'admin' ? 'admin' : 'member',
    String(note || '').trim().slice(0, 200) || null,
    uses,
    now(life * 24 * 3600_000)
  );
  return { token, invite: toInvite(q.one('SELECT * FROM invites WHERE id = ?', r.lastInsertRowid)) };
}

/** L'invitation d'un jeton, si elle est encore valable (sinon une erreur qui dit pourquoi). */
export function findInvite(token) {
  const row = typeof token === 'string' && token.length >= 20 && token.length <= 100 ? q.one('SELECT * FROM invites WHERE token_hash = ?', sha256(token)) : null;
  if (!row) throw new HttpError(404, 'Ce lien d’invitation n’existe pas. Vérifie qu’il a été copié en entier.');
  if (row.revoked_at) throw new HttpError(410, 'Cette invitation a été annulée par la personne qui l’a envoyée.');
  if (row.expires_at <= now()) throw new HttpError(410, 'Cette invitation a expiré. Demande un nouveau lien.');
  if (row.uses >= row.max_uses) throw new HttpError(410, 'Cette invitation a déjà servi. Demande un nouveau lien.');
  if (q.one('SELECT COUNT(*) AS n FROM users WHERE bubble_id = ?', row.bubble_id).n >= MAX_HUMANS) throw new HttpError(409, 'Cette bulle est complète.');
  return row;
}

/**
 * Ce que voit une personne invitée avant de créer son compte : qui l'invite, et qui l'attend.
 * Avatars génératifs seulement : un lien d'invitation qui fuit ne doit pas montrer les visages de la bulle.
 */
export function invitePreview(token) {
  const inv = findInvite(token);
  const host = q.one('SELECT * FROM users WHERE id = ?', inv.bubble_id);
  const by = inv.created_by ? q.one('SELECT display_name, avatar_seed FROM users WHERE id = ?', inv.created_by) : null;
  const humans = q.all('SELECT display_name, avatar_seed FROM users WHERE bubble_id = ? ORDER BY joined_at LIMIT 8', inv.bubble_id);
  return {
    bubble: bubbleName(host),
    host: { name: host.display_name, avatarSeed: host.avatar_seed },
    invitedBy: by ? { name: by.display_name, avatarSeed: by.avatar_seed } : null,
    note: inv.note,
    role: inv.role,
    humans: humans.map((h) => ({ name: h.display_name, avatarSeed: h.avatar_seed })),
    personas: q.one('SELECT COUNT(*) AS n FROM personas WHERE user_id = ? AND muted = 0', inv.bubble_id).n,
    feeds: q.one('SELECT COUNT(*) AS n FROM feeds WHERE user_id = ?', inv.bubble_id).n,
    expiresAt: inv.expires_at,
  };
}

export const bubbleName = (host) => host.bubble_name || `La bulle de ${host.display_name.split(' ')[0]}`;

/**
 * Un nouveau compte entre dans la bulle de l'invitation (dans la même transaction que sa création).
 * Ses articles de plus de trois jours arrivent lus : il découvre l'actualité récente, pas tout l'historique.
 */
export function joinBubble(userId, inv) {
  tx(() => {
    const claimed = q.run('UPDATE invites SET uses = uses + 1 WHERE id = ? AND uses < max_uses AND revoked_at IS NULL', inv.id);
    if (!claimed.changes) throw new HttpError(410, 'Cette invitation vient de servir. Demande un nouveau lien.');
    q.run('UPDATE users SET bubble_id = ?, bubble_role = ?, joined_at = ?, activity_level = 0 WHERE id = ?', inv.bubble_id, inv.role, now(), userId);
    q.run(
      `INSERT OR IGNORE INTO article_marks (user_id, article_id, read_set, read_at)
       SELECT ?, id, 1, ? FROM articles WHERE user_id = ? AND sort_at < ?`,
      userId,
      now(),
      inv.bubble_id,
      now(-3 * 24 * 3600_000)
    );
  });
}

/** Annonce une arrivée à toute la bulle. */
export function announceArrival(bubbleId, userId) {
  const u = q.one('SELECT * FROM users WHERE id = ?', userId);
  for (const h of q.all('SELECT id FROM users WHERE bubble_id = ? AND id <> ?', bubbleId, userId)) notify(h.id, 'join', { actorId: userId });
  emitBubble(bubbleId, 'human:join', { human: publicHuman(u) }, { except: userId });
}

/**
 * Une personne quitte la bulle (de son plein gré ou retirée par un hôte) : elle retrouve une bulle à elle, vide.
 * Ce qu'elle a écrit reste dans l'ancienne bulle ; son état de lecture, ses notifications et ses abonnés n'ont plus de sens.
 */
export function leaveBubble(userId) {
  const u = q.one('SELECT * FROM users WHERE id = ?', userId);
  const old = u.bubble_id;
  if (old === userId) throw new HttpError(400, 'Tu es l’hôte de cette bulle : tu ne peux pas la quitter.');
  tx(() => {
    q.run("UPDATE users SET bubble_id = id, bubble_role = 'member', joined_at = ?, activity_level = 2 WHERE id = ?", now(), userId);
    q.run('DELETE FROM password_resets WHERE user_id = ?', userId);
    q.run('DELETE FROM article_marks WHERE user_id = ?', userId);
    q.run('DELETE FROM notifications WHERE user_id = ?', userId);
    q.run('DELETE FROM persona_follows WHERE user_id = ?', userId);
    q.run('DELETE FROM persona_unfollows WHERE user_id = ?', userId);
    q.run('DELETE FROM post_hides WHERE user_id = ?', userId);
    q.run('DELETE FROM persona_relations WHERE user_id = ?', userId);
  });
  recountFollowers(userId);
  emit(userId, 'bubble:left', {});
  emitBubble(old, 'human:leave', { id: u.uuid });
}

/** L'hôte s'en va (suppression de son compte) : chacun de ses proches repart avec sa propre bulle. */
export function dissolveBubble(hostId) {
  for (const h of q.all('SELECT id FROM users WHERE bubble_id = ? AND id <> ?', hostId, hostId)) leaveBubble(h.id);
}

/** Après la suppression d'un compte : les compteurs dénormalisés de la bulle suivent les likes et commentaires disparus. */
export function recountBubble(bubbleId) {
  tx(() => {
    q.run(
      `UPDATE posts SET comment_count = (SELECT COUNT(*) FROM comments c WHERE c.post_id = posts.id),
         like_count = (SELECT COUNT(*) FROM likes l WHERE l.post_id = posts.id) WHERE user_id = ?`,
      bubbleId
    );
    q.run('UPDATE comments SET like_count = (SELECT COUNT(*) FROM likes l WHERE l.comment_id = comments.id) WHERE user_id = ?', bubbleId);
  });
}

/**
 * « Pendant ton absence » : ce qui s'est passé depuis la visite précédente, sans aucun appel à l'IA.
 * null si la personne n'a pas été absente (ou s'il ne s'est rien passé).
 */
export function digest(viewer, since) {
  if (!since) return null;
  const n = (sql, ...p) => q.one(sql, ...p).n;
  const proches = q.all(
    `SELECT u.uuid, u.username, u.display_name, u.avatar_seed, u.avatar_file, COUNT(p.id) AS posts FROM posts p JOIN users u ON u.id = p.author_id
     WHERE p.user_id = ? AND p.persona_id IS NULL AND p.author_id <> ? AND p.created_at > ? GROUP BY u.id ORDER BY posts DESC LIMIT 5`,
    viewer.bubble,
    viewer.id,
    since
  );
  const out = {
    since,
    proches: proches.map((r) => ({ id: r.uuid, handle: r.username, name: r.display_name, avatarSeed: r.avatar_seed, avatar: avatarUrl(r.avatar_file), posts: r.posts })),
    posts: n('SELECT COUNT(*) AS n FROM posts WHERE user_id = ? AND created_at > ?', viewer.bubble, since),
    articles: n('SELECT COUNT(*) AS n FROM articles WHERE user_id = ? AND filtered = 0 AND created_at > ?', viewer.bubble, since),
    reactions: n("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type IN ('like','comment','reply','comment_like') AND created_at > ?", viewer.id, since),
    mentions: n("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type IN ('mention','share') AND created_at > ?", viewer.id, since),
    newcomers: q.all('SELECT display_name FROM users WHERE bubble_id = ? AND id <> ? AND joined_at > ?', viewer.bubble, viewer.id, since).map((r) => r.display_name),
  };
  return out.posts || out.articles || out.reactions || out.mentions || out.newcomers.length ? out : null;
}
