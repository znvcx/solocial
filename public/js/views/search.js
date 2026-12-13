// Recherche dans toute la bulle : articles reçus, posts et commentaires.
import { api } from '../api.js';
import { avatar } from '../avatar.js';
import { stageHead, postCard, articleRow } from '../components.js';
import { setArticlesBadge } from '../app.js';
import { esc, icon, rich, timeAgo, toastError, $ } from '../ui.js';

export async function render(view, query = '') {
  const initial = new URLSearchParams(query.replace(/^\?/, '')).get('q') || '';
  const root = document.createElement('div');
  view.replaceChildren(root);
  root.innerHTML = `
    ${stageHead('Recherche', { back: true })}
    <form class="section search-form" role="search" data-form>
      <div class="disc-search">${icon.search}<label class="sr-only" for="q">Rechercher</label>
        <input class="input" id="q" name="q" type="search" value="${esc(initial)}" placeholder="Un mot, un sujet, un nom…" autocomplete="off" enterkeyhint="search"></div>
      <p class="note">Dans les titres et résumés de tes articles, les posts et les commentaires de ta bulle. Sans tenir compte des accents ni des majuscules.</p>
    </form>
    <div data-results></div>`;

  const input = $('#q', root);
  const out = $('[data-results]', root);
  let seq = 0;

  async function run(text) {
    const n = ++seq;
    history.replaceState(null, '', `#/recherche${text ? `?q=${encodeURIComponent(text)}` : ''}`);
    if (text.trim().length < 2) {
      out.innerHTML = '';
      return;
    }
    out.innerHTML = '<div class="loader">Recherche…</div>';
    try {
      const r = await api.get(`/search?q=${encodeURIComponent(text)}`);
      if (n !== seq) return;
      const total = r.articles.length + r.posts.length + r.comments.length;
      if (!total) {
        out.innerHTML = `<div class="empty"><h2>Aucun résultat</h2><p>Rien ne parle de « ${esc(r.query)} » dans ta bulle. Essaie un mot plus court ou plus courant.</p></div>`;
        return;
      }
      const section = (title, n, html) => (n ? `<h2 class="list-title">${title} <small>${n}${n >= 20 ? '+' : ''}</small></h2>${html}` : '');
      out.innerHTML =
        section('Articles', r.articles.length, r.articles.map((a) => articleRow(a, { heading: 'h3' })).join('')) +
        section('Posts', r.posts.length, r.posts.map((p) => postCard(p)).join('')) +
        section(
          'Commentaires',
          r.comments.length,
          r.comments
            .map(
              (c) => `<a class="hit" href="#/post/${esc(c.postId)}">
                ${avatar(c.author, 32)}
                <span class="hit-body"><b>${esc(c.author.name)}</b> <time>${timeAgo(c.createdAt)}</time><span class="hit-text">${rich(c.content)}</span></span>
              </a>`
            )
            .join('')
        );
    } catch (err) {
      if (n === seq) out.innerHTML = '';
      toastError(err);
    }
  }

  let timer;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => run(input.value), 300);
  });
  $('[data-form]', root).addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(timer);
    run(input.value);
  });
  // Articles trouvés : un clic ouvre le lecteur, les boutons marquent lu ou enregistrent.
  out.addEventListener('click', async (e) => {
    const row = e.target.closest('[data-open-article]');
    if (!row) return;
    const act = e.target.closest('[data-act]');
    if (act && (act.dataset.act === 'star' || act.dataset.act === 'read')) {
      const key = act.dataset.act === 'star' ? 'starred' : 'read';
      try {
        const r = await api.patch(`/articles/${row.dataset.articleId}`, { [key]: act.getAttribute('aria-pressed') !== 'true' });
        row.outerHTML = articleRow(r.article, { heading: 'h3' });
        setArticlesBadge(r.unread);
      } catch (err) {
        toastError(err);
      }
      return;
    }
    if (!e.target.closest('a, button')) location.hash = `#/article/${row.dataset.articleId}`;
  });
  input.focus();
  if (initial) run(initial);
  return () => clearTimeout(timer);
}
