import { api } from '../api.js';
import { state, onLive } from '../state.js';
import { avatar } from '../avatar.js';
import { stageHead, skeletons } from '../components.js';
import { esc, icon, timeAgo, $ } from '../ui.js';
import { setBadge } from '../app.js';

const ICONS = { like: icon.heart, comment_like: icon.heart, comment: icon.chat, reply: icon.reply, follow: icon.follow, mention: icon.bell, share: icon.send, join: icon.invite };
const CLASS = { like: 'n-like', comment_like: 'n-like', comment: 'n-comment', reply: 'n-reply', follow: 'n-follow', mention: 'n-reply', share: 'n-share', join: 'n-follow' };

// Les likes consécutifs sur un même post sont regroupés, comme sur un vrai réseau.
function group(list) {
  const out = [];
  for (const n of list) {
    const prev = out[out.length - 1];
    if (prev && ['like', 'comment_like'].includes(n.type) && prev.type === n.type && prev.postId === n.postId && prev.commentExcerpt === n.commentExcerpt) {
      if (!prev.people.some((p) => p.id === n.persona?.id)) prev.people.push(n.persona);
      prev.read = prev.read && n.read;
    } else out.push({ ...n, people: n.persona ? [n.persona] : [] });
  }
  return out;
}

function names(people) {
  const first = people.slice(0, 2).map((p) => `<b>${esc(p.name)}</b>`);
  const rest = people.length - first.length;
  if (rest > 0) return `${first.join(', ')} et ${rest} autre${rest > 1 ? 's' : ''}`;
  return first.join(' et ');
}

function item(n) {
  const who = names(n.people);
  const text = {
    like: `${who} ${n.people.length > 1 ? 'ont' : 'a'} aimé ton post`,
    comment_like: `${who} ${n.people.length > 1 ? 'ont' : 'a'} aimé ton commentaire`,
    comment: `${who} a commenté ton post`,
    reply: `${who} t’a répondu`,
    follow: `${who} s’est abonné·e à toi`,
    mention: `${who} parle de toi`,
    share: `${who} veut te montrer un post`,
    join: `${who} a rejoint ta bulle`,
  }[n.type];
  const excerpt =
    n.type === 'share' && n.note ? `« ${n.note} » · ${n.postExcerpt}` : ['comment', 'reply', 'comment_like'].includes(n.type) || (n.type === 'mention' && n.commentExcerpt) ? n.commentExcerpt : n.type === 'join' ? '' : n.postExcerpt;
  const proche = n.people.some((p) => p?.type === 'user');
  const href = n.postId ? `#/post/${n.postId}` : n.people[0] ? `#/@${n.people[0].handle}` : '#/';
  return `<a class="notif${n.read ? '' : ' unread'}${proche ? ' from-proche' : ''}" href="${href}">
    <span class="notif-icon ${CLASS[n.type]}">${ICONS[n.type]}</span>
    <span class="notif-body">
      <span class="notif-faces">${n.people.slice(0, 6).map((p) => avatar(p, 30, { halo: p?.type === 'user' })).join('')}</span>
      <p>${text} <time datetime="${esc(n.createdAt)}" data-time>${timeAgo(n.createdAt)}</time></p>
      ${excerpt ? `<p class="excerpt">${esc(excerpt)}</p>` : ''}
    </span>
  </a>`;
}

export async function render(view) {
  view.innerHTML = `${stageHead('Notifications')}${skeletons(3)}`;
  const { notifications } = await api.get('/notifications');
  view.innerHTML = `${stageHead('Notifications')}<div data-list>${
    notifications.length
      ? group(notifications).map(item).join('')
      : '<div class="empty"><h2>Aucune notification</h2><p>Publie un post ou commente un article : ta bulle réagit en quelques secondes.</p><a class="btn btn-quiet" href="#/">Aller au fil</a></div>'
  }</div>`;
  await api.post('/notifications/read');
  state.me.counts.unread = 0;
  setBadge(0);

  const off = onLive((type, data) => {
    if (type !== 'notification') return;
    const list = $('[data-list]', view);
    $('.empty', list)?.remove();
    list.insertAdjacentHTML('afterbegin', item({ ...data.notification, people: data.notification.persona ? [data.notification.persona] : [] }));
    api.post('/notifications/read').then(() => setBadge(0)).catch((err) => console.error('[notifications] marquage comme lues', err));
  });
  return off;
}
