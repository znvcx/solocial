import { q } from '../db/index.js';
import { emit } from '../lib/events.js';
import { truncate } from '../lib/util.js';

const SELECT = `
  SELECT n.*, pe.uuid AS persona_uuid, pe.handle, pe.display_name, pe.avatar_seed,
    p.uuid AS post_uuid, p.content AS post_content, c.content AS comment_content
  FROM notifications n
  LEFT JOIN personas pe ON pe.id = n.persona_id
  LEFT JOIN posts p ON p.id = n.post_id
  LEFT JOIN comments c ON c.id = n.comment_id`;

const toNotification = (r) => ({
  id: r.uuid,
  type: r.type,
  read: !!r.read_at,
  createdAt: r.created_at,
  persona: r.persona_id ? { id: r.persona_uuid, handle: r.handle, name: r.display_name, avatarSeed: r.avatar_seed } : null,
  postId: r.post_uuid,
  postExcerpt: truncate(r.post_content || '', 90),
  commentExcerpt: truncate(r.comment_content || '', 140),
});

export function notify(userId, type, { personaId, postId = null, commentId = null }) {
  const r = q.run('INSERT INTO notifications (user_id, type, persona_id, post_id, comment_id) VALUES (?, ?, ?, ?, ?)', userId, type, personaId, postId, commentId);
  const row = q.one(`${SELECT} WHERE n.id = ?`, r.lastInsertRowid);
  emit(userId, 'notification', { notification: toNotification(row), unread: unreadCount(userId) });
}

export const listNotifications = (userId, limit = 80) => q.all(`${SELECT} WHERE n.user_id = ? ORDER BY n.id DESC LIMIT ?`, userId, limit).map(toNotification);
export const unreadCount = (userId) => q.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', userId).n;
