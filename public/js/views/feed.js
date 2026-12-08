import { api } from '../api.js';
import { state, onLive } from '../state.js';
import { postCard, composer, skeletons, stageHead, aiBanner, isMe } from '../components.js';
import { toastError, autosize, esc, icon, $, $$ } from '../ui.js';

/**
 * Le fil, entier ou filtré : #/fil?c=<catégorie>, #/fil?f=<source>, #/sujet/<sujet>.
 * Filtré, il ne montre que les posts concernés et n'affiche pas le composer.
 */
export async function render(view, query = '', topicParam = null) {
  const params = new URLSearchParams(String(query || '').replace(/^\?/, ''));
  let topic = topicParam || null;
  try {
    if (topic) topic = decodeURIComponent(topic);
  } catch {}
  const filter = { category: params.get('c'), feed: params.get('f'), topic };
  const filtered = !!(filter.category || filter.feed || filter.topic);
  const feeds = await api.get('/feeds').then((r) => r.feeds).catch(() => []);
  const feed = filter.feed ? feeds.find((f) => f.id === filter.feed) : null;
  const cats = [...new Set(feeds.map((f) => f.category))].sort((a, b) => a.localeCompare(b, 'fr'));
  const title = filter.topic ? `Sujet : ${esc(filter.topic)}` : feed ? esc(feed.title) : filter.category ? esc(filter.category) : 'Ton fil';
  const tab = (href, label, on) => `<a href="${href}" role="tab" aria-selected="${on}">${esc(label)}</a>`;

  view.innerHTML = `
    ${stageHead(title, {
      brand: !filtered,
      back: filtered,
      sub: filter.topic ? 'les posts qui en parlent' : feed ? 'les articles de cette source partagés dans ta bulle' : '',
      right: `<a class="icon-btn" href="#/recherche" aria-label="Rechercher" title="Rechercher (/)">${icon.search}</a>`,
    })}
    ${aiBanner()}
    ${cats.length > 1 && !filter.topic && !feed ? `<nav class="tabs fil-tabs" role="tablist" aria-label="Filtrer le fil par catégorie">${tab('#/', 'Tout', !filtered)}${cats.map((c) => tab(`#/fil?c=${encodeURIComponent(c)}`, c, filter.category === c)).join('')}</nav>` : ''}
    ${filtered ? '' : composer()}
    <div class="new-pill" data-pill hidden><button type="button"></button></div>
    <div data-list>${skeletons(4)}</div>
    <div data-sentinel class="loader" hidden>Chargement…</div>`;

  const list = $('[data-list]', view);
  const pill = $('[data-pill]', view);
  const sentinel = $('[data-sentinel]', view);
  let oldest = null;
  let done = false;
  let loading = false;
  const waiting = [];

  function empty() {
    if (filtered) {
      list.innerHTML = `<div class="empty"><h2>Rien pour l’instant</h2><p>${filter.topic ? 'Aucun post ne parle encore de ce sujet. Publie quelque chose : ta bulle te répondra.' : 'Aucun article de cette sélection n’a encore été partagé par les membres.'}</p>${feed || filter.category ? `<a class="btn btn-quiet" href="#/articles?${feed ? `f=${feed.id}` : `c=${encodeURIComponent(filter.category)}`}">Lire ses articles</a>` : ''}</div>`;
      return;
    }
    const noFeeds = !state.me.counts.feeds;
    list.innerHTML = `<div class="empty">
      <h2>Ton fil se remplit</h2>
      <p>${noFeeds ? 'Ajoute des sources pour que les membres de ta bulle partagent leurs articles, ou publie ton premier post : ils te répondront.' : 'Les membres lisent tes sources. Les premiers posts arrivent dans une minute ; en attendant, publie quelque chose.'}</p>
      ${noFeeds ? '<a class="btn btn-quiet" href="#/sources">Ajouter des sources</a>' : ''}
    </div>`;
  }

  async function loadMore() {
    if (loading || done) return;
    loading = true;
    try {
      const qs = new URLSearchParams();
      if (oldest) qs.set('before', oldest);
      if (filter.feed) qs.set('feed', filter.feed);
      else if (filter.category) qs.set('category', filter.category);
      if (filter.topic) qs.set('topic', filter.topic);
      const { posts } = await api.get(`/posts${qs.toString() ? `?${qs}` : ''}`);
      if (!oldest) list.innerHTML = '';
      if (!oldest && !posts.length) empty();
      list.insertAdjacentHTML('beforeend', posts.map((p) => postCard(p)).join(''));
      if (posts.length) oldest = posts[posts.length - 1].id;
      done = posts.length < 20;
      sentinel.hidden = done;
    } catch (err) {
      toastError(err);
    } finally {
      loading = false;
    }
  }

  function prepend(posts, fresh = true) {
    $('.empty', list)?.remove();
    list.insertAdjacentHTML('afterbegin', posts.map((p) => postCard(p)).join(''));
    if (fresh) posts.forEach((p) => $(`[data-post-id="${p.id}"]`, list)?.classList.add('fresh'));
  }

  function updatePill() {
    pill.hidden = !waiting.length;
    $('button', pill).textContent = waiting.length === 1 ? '1 nouveau post' : `${waiting.length} nouveaux posts`;
  }
  $('button', pill).addEventListener('click', () => {
    prepend(waiting.splice(0).reverse());
    updatePill();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  const io = new IntersectionObserver((entries) => entries.some((en) => en.isIntersecting) && loadMore(), { rootMargin: '600px' });
  io.observe(sentinel);
  if (filtered) {
    await loadMore();
    return () => io.disconnect();
  }

  // Composer
  const form = $('[data-composer]', view);
  const ta = form.querySelector('textarea');
  const submit = form.querySelector('[type=submit]');
  const counter = $('[data-count]', form);
  autosize(ta);
  ta.addEventListener('input', () => {
    const n = ta.value.trim().length;
    submit.disabled = !n;
    counter.hidden = ta.value.length < 800;
    counter.textContent = `${1000 - ta.value.length}`;
    counter.classList.toggle('warn', ta.value.length > 950);
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !submit.disabled) form.requestSubmit();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      const { post } = await api.post('/posts', { content: ta.value });
      ta.value = '';
      ta.dispatchEvent(new Event('input'));
      // L'onde irisée part de ton avatar : ta bulle a entendu.
      const host = $('.ripple-host', form);
      for (let i = 0; i < 3; i++) host.insertAdjacentHTML('beforeend', '<span class="ripple"></span>');
      setTimeout(() => $$('.ripple', host).forEach((r) => r.remove()), 2000);
      prepend([post]);
      state.me.counts.posts++;
    } catch (err) {
      toastError(err);
      submit.disabled = false;
    }
  });

  const off = onLive((type, data) => {
    if (type !== 'post:new' || !data.post || isMe(data.post.author)) return;
    if ($(`[data-post-id="${data.post.id}"]`, list)) return;
    if (window.scrollY < 140 && document.activeElement !== ta) prepend([data.post]);
    else {
      waiting.push(data.post);
      updatePill();
    }
  });

  await loadMore();
  return () => {
    io.disconnect();
    off();
  };
}
