// Lire un article sans quitter Solocial : texte intégral, enregistrement, discussion de la bulle.
import { api } from '../api.js';
import { state } from '../state.js';
import { stageHead, feedFav, renderBlocks } from '../components.js';
import { esc, icon, fullDate, toastError, $ } from '../ui.js';
import { setArticlesBadge } from '../app.js';

const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);

function actions(a) {
  return `
    <button class="btn btn-quiet btn-small" type="button" data-act="star" aria-pressed="${a.starred}" title="s">${icon.bookmark}${a.starred ? 'Enregistré' : 'Enregistrer'}</button>
    <button class="btn btn-quiet btn-small" type="button" data-act="read" title="m">${a.read ? icon.dot : icon.ring}${a.read ? 'Garder non lu' : 'Marquer lu'}</button>
    ${a.postId ? `<a class="btn btn-quiet btn-small" href="#/post/${esc(a.postId)}">${icon.chat}Discussion</a>` : ''}
    ${safeUrl(a.link) ? `<a class="btn btn-primary btn-small" href="${esc(a.link)}" target="_blank" rel="noopener noreferrer" data-act="visit" title="v">${icon.external}Sur le site</a>` : ''}`;
}

export async function render(view, id) {
  view.innerHTML = `${stageHead('Article', { back: true })}<div class="loader">Chargement…</div>`;
  let { article: a } = await api.get(`/articles/${id}`);
  const list = state.readerList || [];
  const pos = list.indexOf(id);
  const prev = pos > 0 ? list[pos - 1] : null;
  const next = pos >= 0 && pos < list.length - 1 ? list[pos + 1] : null;
  const date = a.publishedAt || a.sortAt;
  const img = safeUrl(a.image);

  // Nœud propre à cette vue : ses écouteurs disparaissent avec elle.
  const root = document.createElement('div');
  view.replaceChildren(root);
  root.innerHTML = `
    ${stageHead(esc(a.feed.title || 'Article'), {
      back: true,
      sub: esc(a.domain || ''),
      right: `${prev ? `<a class="icon-btn" href="#/article/${prev}" aria-label="Article précédent" title="Article précédent (k)" data-nav-prev>${icon.back}</a>` : ''}${
        next ? `<a class="icon-btn flip" href="#/article/${next}" aria-label="Article suivant" title="Article suivant (j)" data-nav-next>${icon.back}</a>` : ''
      }`,
    })}
    <article class="reader" data-reader>
      <header class="reader-head">
        <a class="reader-src" href="#/articles?f=${esc(a.feed.id)}">${feedFav(a.feed.title, a.domain)}<span>${esc(a.feed.title || '')}</span></a>
        <h1>${esc(a.title)}</h1>
        ${date ? `<time datetime="${esc(date)}">${esc(fullDate(date))}</time>` : ''}
        <div class="actions-row reader-acts" data-acts>${actions(a)}</div>
      </header>
      <div class="reader-body" data-body>
        ${img ? `<img class="reader-hero" src="${esc(img)}" alt="" referrerpolicy="no-referrer">` : ''}
        ${a.summary ? `<p class="reader-lead">${esc(a.summary)}</p>` : ''}
        <p class="loader" data-loading>Récupération du texte intégral…</p>
      </div>
      <footer class="reader-foot actions-row" data-acts>${actions(a)}</footer>
    </article>`;

  const drawActions = () => root.querySelectorAll('[data-acts]').forEach((el) => (el.innerHTML = actions(a)));
  async function patch(change) {
    const before = { read: a.read, starred: a.starred };
    Object.assign(a, change);
    drawActions();
    try {
      const r = await api.patch(`/articles/${a.id}`, change);
      a = r.article;
      setArticlesBadge(r.unread);
    } catch (err) {
      Object.assign(a, before);
      drawActions();
      toastError(err);
    }
  }
  // opened : l'article a vraiment été ouvert, ce qui nourrit le profil d'intérêts de la personne.
  if (!a.read) patch({ read: true, opened: true });

  root.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'star') patch({ starred: !a.starred });
    else if (act.dataset.act === 'read') patch({ read: !a.read });
  });

  // Texte intégral : le résumé s'affiche d'abord, le texte complet le remplace dès qu'il arrive.
  async function loadFull(fromPage = false) {
    const body = $('[data-body]', root);
    try {
      const full = await api.get(`/articles/${a.id}/full${fromPage ? '?from=page' : ''}`);
      if (!body.isConnected) return;
      if (full.source === 'summary') {
        $('[data-loading]', body).outerHTML = `<p class="note reader-note">${esc(full.error || 'Le texte intégral n’est pas disponible.')} ${safeUrl(a.link) ? `<a href="${esc(a.link)}" target="_blank" rel="noopener noreferrer">Lire sur le site</a>.` : ''}</p>`;
        return;
      }
      // Le texte intégral contient souvent déjà l'image d'en-tête et le chapô.
      const hasImg = full.blocks.some((b) => b.t === 'img');
      // Texte fourni par le flux : parfois un simple extrait. La version du site reste à un clic.
      const note =
        full.error ? `<p class="note reader-note">${esc(full.error)}</p>`
        : full.source === 'feed' && safeUrl(a.link) ? `<p class="note reader-src-note">Texte fourni par le flux. Incomplet ? <button type="button" class="link-btn" data-from-page>Charger la version du site</button></p>`
        : '';
      body.innerHTML = `${img && !hasImg ? `<img class="reader-hero" src="${esc(img)}" alt="" referrerpolicy="no-referrer">` : ''}${renderBlocks(full.blocks)}${note}`;
    } catch (err) {
      const loading = $('[data-loading]', root);
      if (loading) loading.outerHTML = `<p class="note reader-note">${esc(err.message)}</p>`;
    }
  }
  root.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-from-page]');
    if (!btn) return;
    btn.closest('p').outerHTML = '<p class="loader" data-loading>Lecture de la page du site…</p>';
    loadFull(true);
  });
  await loadFull();
  return null;
}
