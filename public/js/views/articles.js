// Le lecteur RSS : tous les articles reçus, partagés ou non par les membres de la bulle.
import { api } from '../api.js';
import { state, go, onLive } from '../state.js';
import { stageHead, skeletons, articleRow } from '../components.js';
import { esc, icon, toast, toastError, $, $$ } from '../ui.js';
import { setArticlesBadge } from '../app.js';

const VIEWS = [
  ['unread', 'Non lus'],
  ['foryou', 'Pour toi'],
  ['all', 'Tous'],
  ['starred', 'Enregistrés'],
];

/** Portée lue dans l'adresse : #/articles?v=all&f=<source>&c=<catégorie>. */
export function scopeFromQuery(query = '') {
  const p = new URLSearchParams(query.replace(/^\?/, ''));
  return { view: p.get('v') || 'unread', feed: p.get('f') || null, category: p.get('c') || null };
}
export function scopeHref({ view = 'unread', feed = null, category = null }) {
  const p = new URLSearchParams();
  if (view !== 'unread') p.set('v', view);
  if (feed) p.set('f', feed);
  else if (category) p.set('c', category);
  const qs = p.toString();
  return `#/articles${qs ? `?${qs}` : ''}`;
}
const apiQuery = (scope) => {
  const p = new URLSearchParams({ view: scope.view });
  if (scope.feed) p.set('feed', scope.feed);
  else if (scope.category) p.set('category', scope.category);
  return p.toString();
};

export async function render(view, query = '') {
  const scope = scopeFromQuery(query);
  view.innerHTML = `${stageHead('Articles')}${skeletons(4)}`;
  const [{ feeds }, counts] = await Promise.all([api.get('/feeds'), api.get('/articles/counts')]);
  const feed = scope.feed ? feeds.find((f) => f.id === scope.feed) : null;
  if (scope.feed && !feed) return go('#/articles');
  const title = feed ? esc(feed.title) : scope.category ? esc(scope.category) : 'Articles';

  const root = document.createElement('div');
  view.replaceChildren(root);
  const cats = [...new Set(feeds.map((f) => f.category))].sort((a, b) => a.localeCompare(b, 'fr'));
  const option = (value, label, n) => `<option value="${esc(value)}"${value === (scope.feed ? `f:${scope.feed}` : scope.category ? `c:${scope.category}` : '') ? ' selected' : ''}>${esc(label)}${n ? ` (${n})` : ''}</option>`;

  root.innerHTML = `
    ${stageHead(title, {
      back: !!(feed || scope.category),
      sub: '<span data-unread-sub></span>',
      right: `<a class="icon-btn" href="#/recherche" aria-label="Rechercher" title="Rechercher (/)">${icon.search}</a>
        <button class="btn btn-quiet btn-small" type="button" data-action="digest" title="Synthèse IA des titres non lus (très économe)">${icon.spark}<span class="hide-s">Synthèse</span></button>
        <button class="btn btn-quiet btn-small" type="button" data-action="read-all" title="Tout marquer comme lu (Maj+A)">${icon.checks}<span class="hide-s">Tout lu</span></button>`,
    })}
    <div class="art-bar">
      <div class="segmented" role="group" aria-label="Articles à afficher">
        ${VIEWS.map(([v, l]) => `<button type="button" data-view="${v}" aria-pressed="${scope.view === v}">${l}${v === 'starred' && counts.starred ? ` <small>${counts.starred}</small>` : ''}</button>`).join('')}
      </div>
      <label class="sr-only" for="art-scope">Source</label>
      <select class="select art-scope" id="art-scope" data-scope>
        ${option('', 'Toutes les sources', counts.unread)}
        ${cats
          .map(
            (c) => `<optgroup label="${esc(c)}">${option(`c:${c}`, `Toute la catégorie ${c}`, counts.categories[c])}${feeds
              .filter((f) => f.category === c)
              .map((f) => option(`f:${f.id}`, f.title, counts.feeds[f.id]))
              .join('')}</optgroup>`
          )
          .join('')}
      </select>
      <div class="actions-row">
        <a class="btn btn-quiet btn-small" href="#/sources">${icon.rss}Sources</a>
        <a class="btn btn-quiet btn-small" href="#/decouvrir">${icon.compass}Découvrir des sources</a>
      </div>
    </div>
    <div class="ai-summary" data-digest-box hidden>
      <div class="ai-summary-head">${icon.spark}<strong>Synthèse des non lus</strong><span class="spacer"></span><button class="icon-btn" type="button" data-digest-close aria-label="Fermer">${icon.close}</button></div>
      <div class="ai-summary-text" data-digest-text></div>
    </div>
    <div data-list></div>
    <div data-sentinel class="loader" hidden>Chargement…</div>
    ${counts.filtered ? `<p class="note art-foot"><a href="${scopeHref({ ...scope, view: 'filtered' })}">${counts.filtered} article${counts.filtered > 1 ? 's' : ''} écarté${counts.filtered > 1 ? 's' : ''} par tes filtres</a> · <a href="#/sources#filtres">gérer les filtres</a></p>` : ''}`;

  const list = $('[data-list]', root);
  const sentinel = $('[data-sentinel]', root);
  const sub = $('[data-unread-sub]', root);
  let items = [];
  let done = false;
  let loading = false;
  let loadedAt = null; // heure du serveur au premier chargement de la liste
  let rankingPage = '';

  const scopeUnread = () => (scope.feed ? counts.feeds[scope.feed] : scope.category ? counts.categories[scope.category] : counts.unread) || 0;
  const setSub = () => {
    const n = scopeUnread();
    sub.textContent =
      scope.view === 'filtered' ? 'écartés par tes filtres' : scope.view === 'foryou' ? (n ? `${n} non lu${n > 1 ? 's' : ''}, les plus proches de tes goûts d’abord` : 'tout est lu') : n ? `${n} non lu${n > 1 ? 's' : ''}` : 'tout est lu';
  };
  setSub();

  function empty() {
    const msg = {
      foryou: ['Tout est lu', 'Les non lus arriveront ici, classés selon ce que tu lis, aimes et enregistres.'],
      unread: feeds.length ? ['Tout est lu', 'Les nouveaux articles de tes sources arriveront ici. Les anciens restent dans « Tous ».'] : ['Aucune source', 'Ajoute des flux RSS : leurs articles arriveront ici, et les membres de ta bulle en discuteront dans le fil.'],
      all: ['Aucun article', 'Tes sources n’ont encore rien publié, ou elles n’ont pas encore été lues.'],
      starred: ['Rien d’enregistré', 'Le signet d’un article le garde ici, pour le lire plus tard. Raccourci : s.'],
      filtered: ['Aucun article écarté', 'Tes filtres de mots-clés n’ont rien écarté.'],
    }[scope.view] || ['Aucun article', ''];
    list.innerHTML = `<div class="empty"><h2>${msg[0]}</h2><p>${msg[1]}</p>${feeds.length ? '' : '<a class="btn btn-quiet" href="#/sources">Ajouter des sources</a>'}</div>`;
  }

  async function loadMore() {
    if (loading || done) return;
    loading = true;
    try {
      const last = items[items.length - 1];
      // « Pour toi » se pagine par rang (offset), les autres vues par curseur (before).
      const page = scope.view === 'foryou' ? rankingPage : last ? `&before=${last.id}` : '';
      const { articles, at, next, snapshot } = await api.get(`/articles?${apiQuery(scope)}${page}`);
      if (!last) loadedAt = at;
      if (!last && !articles.length) empty();
      items.push(...articles);
      list.insertAdjacentHTML('beforeend', articles.map(articleRow).join(''));
      done = scope.view === 'foryou' ? next == null : articles.length < 30;
      if (scope.view === 'foryou' && !done) rankingPage = `&snapshot=${encodeURIComponent(snapshot)}&offset=${next}`;
      sentinel.hidden = done;
      state.readerList = items.map((a) => a.id);
    } catch (err) {
      if (scope.view === 'foryou' && err.status === 409) {
        done = true;
        sentinel.hidden = true;
      }
      toastError(err);
    } finally {
      loading = false;
    }
  }

  // Marque lu / non lu, enregistre : l'affichage suit tout de suite, le serveur confirme.
  async function patch(id, change) {
    const a = items.find((x) => x.id === id);
    const row = $(`[data-article-id="${id}"]`, list);
    if (!a || !row) return;
    const before = { read: a.read, starred: a.starred };
    Object.assign(a, change);
    redraw(row, a);
    try {
      const { article, unread } = await api.patch(`/articles/${id}`, change);
      if (change.read !== undefined && change.read !== before.read) {
        const d = change.read ? -1 : 1;
        counts.unread += d;
        if (counts.feeds[article.feed.id] !== undefined) counts.feeds[article.feed.id] += d;
        if (counts.categories[article.feed.category] !== undefined) counts.categories[article.feed.category] += d;
        setSub();
      }
      setArticlesBadge(unread);
    } catch (err) {
      Object.assign(a, before);
      redraw(row, a);
      toastError(err);
    }
  }
  function redraw(row, a) {
    const cursor = row.classList.contains('is-cursor');
    row.outerHTML = articleRow(a);
    if (cursor) $(`[data-article-id="${a.id}"]`, list)?.classList.add('is-cursor');
  }

  root.addEventListener('click', async (e) => {
    const viewBtn = e.target.closest('[data-view]');
    if (viewBtn) return go(scopeHref({ ...scope, view: viewBtn.dataset.view }));
    if (e.target.closest('[data-action="read-all"]')) return readAll();
    if (e.target.closest('[data-digest-close]')) {
      $('[data-digest-box]', root).hidden = true;
      return;
    }
    const digestBtn = e.target.closest('[data-action="digest"]');
    if (digestBtn) {
      const box = $('[data-digest-box]', root);
      const txt = $('[data-digest-text]', root);
      digestBtn.disabled = true;
      box.hidden = false;
      txt.innerHTML = '<p class="note">Synthèse des titres en cours…</p>';
      try {
        const { digest } = await api.post('/articles/digest', { feed: scope.feed, category: scope.feed ? null : scope.category });
        const lines = String(digest || '')
          .split('\n')
          .map((l) => l.replace(/^[•\-*]\s*/, '').trim())
          .filter(Boolean);
        txt.innerHTML = lines.length > 1 ? `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : `<p>${esc(lines[0] || digest)}</p>`;
      } catch (err) {
        box.hidden = true;
        toastError(err);
      } finally {
        digestBtn.disabled = false;
      }
      return;
    }
    const act = e.target.closest('[data-act]');
    const row = e.target.closest('[data-article-id]');
    if (act && row) {
      const a = items.find((x) => x.id === row.dataset.articleId);
      if (act.dataset.act === 'star') patch(a.id, { starred: !a.starred });
      else if (act.dataset.act === 'read') patch(a.id, { read: !a.read });
      else if (act.dataset.act === 'visit' && !a.read) patch(a.id, { read: true });
      return;
    }
    if (row && !e.target.closest('a, button')) {
      if (window.getSelection()?.toString()) return;
      go(`#/article/${row.dataset.articleId}`);
    }
  });
  $('[data-scope]', root).addEventListener('change', (e) => {
    const v = e.target.value;
    go(scopeHref({ view: scope.view, feed: v.startsWith('f:') ? v.slice(2) : null, category: v.startsWith('c:') ? v.slice(2) : null }));
  });

  async function readAll() {
    const n = scopeUnread();
    if (!n) return toast('Tout est déjà lu.');
    const where = feed ? `de « ${feed.title} »` : scope.category ? `de la catégorie ${scope.category}` : 'de toutes tes sources';
    if (n > 10 && !confirm(`Marquer comme lus les ${n} articles ${where} ?`)) return;
    const btn = $('[data-action="read-all"]', root);
    if (btn) btn.disabled = true;
    try {
      const r = await api.post('/articles/read-all', { feed: scope.feed, category: scope.feed ? null : scope.category, until: loadedAt });
      Object.assign(counts, r);
      setArticlesBadge(r.unread);
      toast(`${r.marked} article${r.marked > 1 ? 's' : ''} marqué${r.marked > 1 ? 's' : ''} comme lu${r.marked > 1 ? 's' : ''}.`);
      if (scope.view === 'foryou') return go(scopeHref(scope));
      if (scope.view === 'unread') {
        items = [];
        list.innerHTML = '';
        done = false;
        await loadMore();
      } else {
        items.forEach((a) => (a.read = true));
        $$('[data-article-id]', list).forEach((row) => redraw(row, items.find((a) => a.id === row.dataset.articleId)));
      }
      setSub();
    } catch (err) {
      toastError(err);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // Nouveaux articles pendant la lecture : on le signale sans bousculer la liste.
  const off = onLive((type, data) => {
    if (type !== 'articles') return;
    if (!$('[data-more]', root) && data.unread > counts.unread) {
      list.insertAdjacentHTML('beforebegin', `<div class="new-pill" data-more><button type="button">Nouveaux articles</button></div>`);
      $('[data-more] button', root).addEventListener('click', () => go(scopeHref(scope)));
    }
  });

  const io = new IntersectionObserver((entries) => entries.some((en) => en.isIntersecting) && loadMore(), { rootMargin: '600px' });
  io.observe(sentinel);
  await loadMore();
  return () => {
    io.disconnect();
    off();
  };
}
