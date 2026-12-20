// Notifications : chacune est adressée à une personne de la bulle. Elle vient d'un membre IA (persona_id)
// ou d'un proche (actor_id) : like, commentaire, réponse, abonnement, mention, partage, arrivée dans la bulle.
import { q } from '../db/index.js';
import { emit } from '../lib/events.js';
import { truncate } from '../lib/util.js';
import { avatarUrl } from './avatars.js';
import { getRuntimeConfig } from './appConfig.js';
import { queueMail } from './mail-notify.js';

const SELECT = `
  SELECT n.*, pe.uuid AS persona_uuid, pe.handle, pe.display_name, pe.avatar_seed, pe.official AS pe_official,
    ac.uuid AS actor_uuid, ac.username AS actor_handle, ac.display_name AS actor_name, ac.avatar_seed AS actor_seed, ac.avatar_file AS actor_avatar,
    p.uuid AS post_uuid, p.content AS post_content, c.content AS comment_content
  FROM notifications n
  LEFT JOIN personas pe ON pe.id = n.persona_id
  LEFT JOIN users ac ON ac.id = n.actor_id
  LEFT JOIN posts p ON p.id = n.post_id
  LEFT JOIN comments c ON c.id = n.comment_id`;

function from(r) {
  if (r.persona_id) return { id: r.persona_uuid, type: 'persona', handle: r.handle, name: r.display_name, avatarSeed: r.avatar_seed, official: !!r.pe_official };
  if (r.actor_id) return { id: r.actor_uuid, type: 'user', handle: r.actor_handle, name: r.actor_name, avatarSeed: r.actor_seed, avatar: avatarUrl(r.actor_avatar) };
  return null;
}

const toNotification = (r) => ({
  id: r.uuid,
  type: r.type,
  read: !!r.read_at,
  createdAt: r.created_at,
  // « persona » : qui en est à l'origine, membre IA ou proche (type 'user').
  persona: from(r),
  note: r.note || null,
  postId: r.post_uuid,
  postExcerpt: truncate(r.post_content || '', 90),
  commentExcerpt: truncate(r.comment_content || '', 140),
});

const MAIL_TITLES = {
  like: (w) => `${w} a aimé ton post.`,
  comment: (w) => `${w} a commenté ton post.`,
  reply: (w) => `${w} t’a répondu.`,
  follow: (w) => `${w} s’est abonné·e à toi.`,
  comment_like: (w) => `${w} a aimé ton commentaire.`,
  mention: (w) => `${w} t’a mentionné·e.`,
  share: (w) => `${w} a partagé un post avec toi.`,
  join: (w) => `${w} a rejoint la bulle.`,
};

/** Une notification part aussi par e-mail pour qui l'a demandé, si son type fait partie de ceux que l'administration autorise. */
function mailNotification(userId, type, n) {
  const kinds = getRuntimeConfig('mail.kinds', []);
  if (!MAIL_TITLES[type] || !Array.isArray(kinds) || !kinds.includes(type)) return;
  queueMail(userId, {
    key: `n:${n.id}`,
    title: MAIL_TITLES[type](n.persona?.name || 'Quelqu’un'),
    body: n.commentExcerpt || n.note || n.postExcerpt || '',
    link: n.postId ? `#/post/${n.postId}` : '#/',
  });
}

/**
 * Notifie une personne. personaId ou actorId dit qui en est à l'origine ; on ne se notifie jamais soi-même.
 * Une même mention ou un même partage n'est pas notifié deux fois.
 */
export function notify(userId, type, { personaId = null, actorId = null, postId = null, commentId = null, note = null } = {}) {
  if (!userId || (actorId && actorId === userId)) return;
  // Cloisonnement : on ne notifie jamais une personne d'un événement hors de sa bulle (ex. ancien post après un départ).
  const target = q.one('SELECT id, bubble_id FROM users WHERE id = ?', userId);
  if (!target) return;
  const bubbleId = target.bubble_id || target.id;
  if (
    (personaId && !q.one('SELECT 1 FROM personas WHERE id = ? AND user_id = ?', personaId, bubbleId)) ||
    (actorId && !q.one('SELECT 1 FROM users WHERE id = ? AND COALESCE(bubble_id, id) = ?', actorId, bubbleId)) ||
    (postId && !q.one('SELECT 1 FROM posts WHERE id = ? AND user_id = ?', postId, bubbleId)) ||
    (commentId && !q.one('SELECT 1 FROM comments WHERE id = ? AND user_id = ?', commentId, bubbleId))
  ) {
    return;
  }
  if (type === 'mention' && q.one('SELECT 1 FROM notifications WHERE user_id = ? AND type = ? AND post_id IS ? AND comment_id IS ?', userId, type, postId, commentId)) return;
  const r = q.run(
    'INSERT INTO notifications (user_id, type, persona_id, actor_id, post_id, comment_id, note) VALUES (?, ?, ?, ?, ?, ?, ?)',
    userId,
    type,
    personaId,
    actorId,
    postId,
    commentId,
    note
  );
  const row = q.one(`${SELECT} WHERE n.id = ?`, r.lastInsertRowid);
  const notification = toNotification(row);
  emit(userId, 'notification', { notification, unread: unreadCount(userId) });
  mailNotification(userId, type, notification);
}

/** Les @mentions d'un texte qui désignent des humains de la bulle. */
export function mentionedHumans(bubbleId, text) {
  const handles = [...new Set([...String(text || '').matchAll(/(^|[\s(])@([a-z0-9_]{2,30})/gi)].map((m) => m[2].toLowerCase()))];
  if (!handles.length) return [];
  return q.all(`SELECT id, username FROM users WHERE bubble_id = ? AND lower(username) IN (${handles.map(() => '?').join(',')})`, bubbleId, ...handles);
}

/** Notifie les humains mentionnés dans un texte (sauf ceux de skip, déjà prévenus autrement). */
export function notifyMentions(bubbleId, text, { personaId = null, actorId = null, postId = null, commentId = null, skip = [] } = {}) {
  for (const h of mentionedHumans(bubbleId, text)) {
    if (!skip.includes(h.id)) notify(h.id, 'mention', { personaId, actorId, postId, commentId });
  }
}

export const listNotifications = (userId, limit = 80) => q.all(`${SELECT} WHERE n.user_id = ? ORDER BY n.id DESC LIMIT ?`, userId, limit).map(toNotification);
export const unreadCount = (userId) => q.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', userId).n;
