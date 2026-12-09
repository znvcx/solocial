import { api } from '../api.js';
import { state, onLive } from '../state.js';
import { avatar } from '../avatar.js';
import { postCard, commentItem, stageHead, typingHtml, skeletons, editInPlace, mentionAssist } from '../components.js';
import { esc, toast, toastError, autosize, $, $$ } from '../ui.js';

const countLabel = (n) => (n ? `${n} commentaire${n > 1 ? 's' : ''}` : '');

export async function render(view, id) {
  view.innerHTML = `${stageHead('Post', { back: true })}${skeletons(2)}`;
  const { post, comments } = await api.get(`/posts/${id}`);
  const byId = new Map(comments.map((c) => [c.id, c]));
  const rootOf = (c) => {
    let cur = c;
    for (let i = 0; i < 20 && cur.parentId && byId.has(cur.parentId); i++) cur = byId.get(cur.parentId);
    return cur.id;
  };

  view.innerHTML = `
    ${stageHead('Post', { back: true, sub: `<span data-ccount>${countLabel(post.commentCount)}</span>` })}
    ${postCard(post, { detail: true })}
    <div class="comment-form">
      ${avatar(state.me.user, 36, { halo: true })}
      <form data-comment-form>
        <label class="sr-only" for="comment">Ton commentaire</label>
        <textarea class="textarea" id="comment" rows="1" maxlength="600" placeholder="Ajoute ton grain de sel…"></textarea>
        <div class="row">
          <span class="replying" data-replying hidden></span>
          <span></span>
          <button class="btn btn-primary btn-small" type="submit" disabled>Commenter</button>
        </div>
      </form>
    </div>
    <div class="comments" data-comments></div>
    <div class="typing comments-typing" data-thread-typing hidden></div>`;

  const list = $('[data-comments]', view);
  function place(c, fresh = false) {
    const root = rootOf(c);
    const html = commentItem(c, { reply: root !== c.id });
    if (root === c.id) list.insertAdjacentHTML('beforeend', `<div class="thread" data-root="${c.id}">${html}</div>`);
    else {
      const thread = $(`[data-root="${root}"]`, list);
      thread ? thread.insertAdjacentHTML('beforeend', html) : list.insertAdjacentHTML('beforeend', html);
    }
    if (fresh) $(`[data-comment-id="${c.id}"]`, list)?.classList.add('fresh');
  }
  comments.forEach((c) => place(c));
  // Le compte de l'en-tête suit les commentaires qui arrivent en direct.
  const setCount = (n) => ($('[data-ccount]', view).textContent = countLabel(n));
  if (!comments.length) list.innerHTML = '<p class="note" data-none style="padding:18px 20px">Pas encore de commentaire. Les membres arrivent souvent vite.</p>';

  // Formulaire et réponses
  const form = $('[data-comment-form]', view);
  const ta = form.querySelector('textarea');
  const submit = form.querySelector('[type=submit]');
  const replying = $('[data-replying]', view);
  let replyTo = null;
  mentionAssist(ta);
  autosize(ta);
  ta.addEventListener('input', () => (submit.disabled = !ta.value.trim()));
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !submit.disabled) form.requestSubmit();
  });

  function setReply(target) {
    replyTo = target;
    replying.hidden = !target;
    replying.innerHTML = target ? `Réponse à <b>${esc(target.name)}</b> <button type="button" data-cancel>annuler</button>` : '';
    submit.textContent = target ? 'Répondre' : 'Commenter';
  }
  replying.addEventListener('click', (e) => e.target.closest('[data-cancel]') && setReply(null));
  list.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-comment-id]');
    const c = el && byId.get(el.dataset.commentId);
    if (c && e.target.closest('[data-action="edit-comment"]')) {
      editInPlace($('[data-text]', el), {
        value: c.content,
        max: 600,
        save: async (content) => (await api.patch(`/posts/comments/${c.id}`, { content })).comment,
        onDone: (updated) => {
          byId.set(updated.id, updated);
          el.outerHTML = commentItem(updated, { reply: el.classList.contains('reply') });
        },
      });
      return;
    }
    if (c && e.target.closest('[data-action="delete-comment"]')) {
      const replies = [...byId.values()].some((x) => x.parentId === c.id);
      if (!confirm(replies ? 'Supprimer ce commentaire et les réponses qui lui sont adressées ?' : 'Supprimer ce commentaire ?')) return;
      try {
        const { removed, commentCount } = await api.del(`/posts/comments/${c.id}`);
        for (const id of removed) {
          byId.delete(id);
          const node = $(`[data-comment-id="${id}"]`, list);
          const thread = node?.closest('[data-root]');
          node?.remove();
          if (thread && !thread.children.length) thread.remove();
        }
        // Un fil dont la racine disparaît : ses réponses restantes (d'autres branches) restent affichées.
        $$('[data-root]', list).forEach((t) => !t.children.length && t.remove());
        $(`[data-post-id="${post.id}"] [data-comment-count]`, view).textContent = commentCount || '';
        setCount(commentCount);
        toast('Commentaire supprimé');
      } catch (err) {
        toastError(err);
      }
      return;
    }
    const b = e.target.closest('[data-action="reply"]');
    if (!b) return;
    setReply({ id: b.dataset.id, name: b.dataset.name });
    ta.focus();
    ta.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      const { comment, commentCount } = await api.post(`/posts/${post.id}/comments`, { content: ta.value, parentId: replyTo?.id });
      $('[data-none]', list)?.remove();
      byId.set(comment.id, comment);
      place(comment, true);
      $(`[data-post-id="${post.id}"] [data-comment-count]`, view).textContent = commentCount;
      setCount(commentCount);
      ta.value = '';
      ta.dispatchEvent(new Event('input'));
      setReply(null);
    } catch (err) {
      toastError(err);
      submit.disabled = false;
    }
  });

  // Temps réel : les membres écrivent sous tes yeux.
  const typing = $('[data-thread-typing]', view);
  let typingTimer;
  const off = onLive((type, data) => {
    if (data.postId !== post.id) return;
    if (type === 'typing') {
      typing.innerHTML = typingHtml(data.persona);
      typing.hidden = false;
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => (typing.hidden = true), 60_000);
    }
    if (type === 'comment:new' && data.comment && !byId.has(data.comment.id)) {
      typing.hidden = true;
      $('[data-none]', list)?.remove();
      byId.set(data.comment.id, data.comment);
      place(data.comment, true);
      if (data.commentCount) setCount(data.commentCount);
    }
  });

  return () => {
    off();
    clearTimeout(typingTimer);
  };
}
