import { api } from '../api.js';
import { state, onLive } from '../state.js';
import { postCard, composer, skeletons, stageHead, aiBanner, isMe, mentionAssist } from '../components.js';
import { avatar } from '../avatar.js';
import { toastError, autosize, esc, icon, timeAgo, $, $$ } from '../ui.js';

// Le fil entier se lit « Pour toi » (classé selon tes goûts) ou « Récent » (chronologique). Le choix est retenu.
const MODE_KEY = 'solocial:fil';
const plural = (n, one, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;

/** « Pendant ton absence » : ce qui s'est passé depuis ta dernière visite, en une carte. */
function digestCard(d) {
  const lines = [];
  if (d.proches.length) lines.push(`${d.proches.map((p) => `<a href="#/@${esc(p.handle)}">${esc(p.name.split(' ')[0])}</a>`).join(', ')} ${d.proches.length > 1 ? 'ont' : 'a'} publié`);
  if (d.mentions) lines.push(`${plural(d.mentions, 'message')} pour toi (mentions, partages)`);
  if (d.reactions) lines.push(`${plural(d.reactions, 'réaction')} à ce que tu as écrit`);
  if (d.newcomers.length) lines.push(`${d.newcomers.map(esc).join(', ')} ${d.newcomers.length > 1 ? 'ont' : 'a'} rejoint la bulle`);
  if (d.posts) lines.push(`${plural(d.posts, 'post')} dans la bulle${d.articles ? `, ${plural(d.articles, 'article')} reçus` : ''}`);
  return `<section class="digest" data-digest>
    <div class="digest-faces">${d.proches.slice(0, 4).map((p) => avatar(p, 30)).join('')}</div>
    <div class="digest-body">
      <h2>Pendant ton absence <small>depuis ${esc(timeAgo(d.since))}</small></h2>
      <ul>${lines.map((l) => `<li>${l}</li>`).join('')}</ul>
      ${d.mentions ? '<a class="btn btn-quiet btn-small" href="#/notifications">Voir ce qui t’attend</a>' : ''}
    </div>
    <button class="icon-btn" type="button" data-digest-close aria-label="Fermer le résumé" title="Fermer">${icon.close}</button>
  </section>`;
}

/**
 * Le fil, entier ou filtré : #/fil?c=<catégorie>, #/fil?f=<source>, #/sujet/<sujet>.
 * Filtré, il ne montre que les posts concernés et n'affiche pas le composer.
 */
export function render(view, query = '', topicParam = null) {
  const params = new URLSearchParams(String(query || '').replace(/^\?/, ''));
  let topic = topicParam || null;
  try {
    if (topic) topic = decodeURIComponent(topic);
  } catch {}
  const filter = { category: params.get('c'), feed: params.get('f'), topic };
  const filtered = !!(filter.category || filter.feed || filter.topic);
  if (params.get('m')) localStorage.setItem(MODE_KEY, params.get('m') === 'recent' ? 'recent' : 'pourtoi');
  const mode = filtered ? 'recent' : localStorage.getItem(MODE_KEY) === 'recent' ? 'recent' : 'pourtoi';
  const title = filter.topic ? `Sujet : ${esc(filter.topic)}` : filter.category ? esc(filter.category) : 'Ton fil';
  const tab = (href, label, on) => `<a href="${href}" role="tab" aria-selected="${on}">${esc(label)}</a>`;

  view.innerHTML = `
    ${stageHead(title, {
      brand: !filtered,
      back: filtered,
      sub: filter.topic ? 'les posts qui en parlent' : '',
      right: `<a class="icon-btn" href="#/atelier" aria-label="Atelier : faire débattre ta bulle" title="Atelier">${icon.bulb}</a><a class="icon-btn" href="#/recherche" aria-label="Rechercher" title="Rechercher (/)">${icon.search}</a>`,
    })}
    <div data-banners>${aiBanner()}</div>
    <div data-feed-tabs hidden></div>
    ${filtered ? '' : composer()}
    ${
      filtered
        ? ''
        : `<div class="fil-mode"><div class="segmented" role="group" aria-label="Ordre du fil">
            <a href="#/fil?m=pourtoi" role="button" aria-pressed="${mode === 'pourtoi'}" title="Classé selon ce que tu aimes, commentes et lis">${icon.spark}Pour toi</a>
            <a href="#/fil?m=recent" role="button" aria-pressed="${mode === 'recent'}" title="Du plus récent au plus ancien">Récent</a>
          </div><span class="note" data-mode-note>${mode === 'pourtoi' ? 'Tes proches d’abord, puis ce qui colle à tes goûts.' : 'Tout, du plus récent au plus ancien.'}</span></div>
          <div data-digest-host></div>`
    }
    <div class="new-pill" data-pill hidden><button type="button"></button></div>
    <div data-list><div data-feed-skeletons>${skeletons(4)}</div></div>
    <div data-sentinel class="loader" hidden>Chargement…</div>`;

  const list = $('[data-list]', view);
  const pill = $('[data-pill]', view);
  const sentinel = $('[data-sentinel]', view);
  let selectedFeed = null;
  let loaded = false;
  let disposed = false;
  let oldest = null;
  let done = false;
  // « Pour toi » : pages par rang dans un ensemble figé à l'heure du premier chargement, puis suite chronologique.
  let ranked = mode === 'pourtoi' ? { at: null, offset: 0 } : null;
  const shown = new Set();
  let loading = false;
  const waiting = [];

  function empty() {
    if (filtered) {
      list.innerHTML = `<div class="empty"><h2>Rien pour l’instant</h2><p>${filter.topic ? 'Aucun post ne parle encore de ce sujet. Publie quelque chose : ta bulle te répondra.' : 'Aucun article de cette sélection n’a encore été partagé par les membres.'}</p>${selectedFeed || filter.category ? `<a class="btn btn-quiet" href="#/articles?${selectedFeed ? `f=${selectedFeed.id}` : `c=${encodeURIComponent(filter.category)}`}">Lire ses articles</a>` : ''}</div>`;
      return;
    }
    const noFeeds = !state.me.counts.feeds;
    list.innerHTML = `<div class="empty">
      <h2>Ton fil se remplit</h2>
      <p>${noFeeds ? 'Ajoute des sources pour que les membres de ta bulle partagent leurs articles, ou publie ton premier post : ils te répondront.' : 'Les membres lisent tes sources. Les premiers posts arrivent dans une minute ; en attendant, publie quelque chose.'}</p>
      ${noFeeds ? '<a class="btn btn-quiet" href="#/sources">Ajouter des sources</a>' : ''}
    </div>`;
  }

  // L'annonce épinglée compte comme vue dès qu'elle est à l'écran, onglet visible. Elle reste en place
  // jusqu'au prochain affichage du fil : rien ne bouge sous les yeux.
  const seen = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting || document.hidden) continue;
        seen.unobserve(en.target);
        api.post(`/posts/${en.target.dataset.postId}/seen`).catch(() => {});
      }
    },
    { threshold: 0.5 }
  );
  // Un onglet ouvert en arrière-plan : on revérifie quand il passe devant.
  const watchPin = () => {
    const pin = $('[data-pinned]', list);
    if (!pin || document.hidden) return;
    seen.unobserve(pin);
    seen.observe(pin);
  };

  async function loadMore() {
    if (disposed || loading || done) return;
    loading = true;
    try {
      const first = !loaded;
      let posts;
      if (ranked) {
        const qs = new URLSearchParams({ mode: 'pourtoi', offset: String(ranked.offset) });
        if (ranked.at) qs.set('at', ranked.at);
        const r = await api.get(`/posts?${qs}`);
        posts = r.posts;
        ranked.at = r.at;
        if (r.next != null) ranked.offset = r.next;
        else {
          // Classement épuisé : la suite, plus ancienne, arrive dans l'ordre chronologique.
          ranked = null;
          oldest = r.olderBefore;
          done = !oldest;
        }
      } else {
        const qs = new URLSearchParams();
        if (oldest) qs.set('before', oldest);
        if (filter.feed) qs.set('feed', filter.feed);
        else if (filter.category) qs.set('category', filter.category);
        if (filter.topic) qs.set('topic', filter.topic);
        ({ posts } = await api.get(`/posts${qs.toString() ? `?${qs}` : ''}`));
        // L'annonce épinglée s'ajoute à la page : elle ne compte ni pour le curseur ni pour la fin du fil.
        const page = posts.filter((p) => !p.pinned);
        if (page.length) oldest = page[page.length - 1].id;
        done = page.length < 20;
      }
      if (disposed) return;
      posts = posts.filter((p) => !shown.has(p.id));
      posts.forEach((p) => shown.add(p.id));
      loaded = true;
      if (first) $('[data-feed-skeletons]', list)?.remove();
      if (first && !shown.size && done) empty();
      list.insertAdjacentHTML('beforeend', posts.map((p) => postCard(p)).join(''));
      sentinel.hidden = done;
      if (first) watchPin();
    } catch (err) {
      if (!disposed) toastError(err);
    } finally {
      loading = false;
    }
  }

  function prepend(posts, fresh = true) {
    $('.empty', list)?.remove();
    // Les nouveaux posts passent sous l'annonce épinglée.
    const pin = $('[data-pinned]', list);
    const html = posts.map((p) => postCard(p)).join('');
    if (pin) pin.insertAdjacentHTML('afterend', html);
    else list.insertAdjacentHTML('afterbegin', html);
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
  loadMore();
  if (!filter.topic) {
    api.get('/feeds').then(({ feeds }) => {
      if (disposed) return;
      selectedFeed = filter.feed ? feeds.find((f) => f.id === filter.feed) : null;
      if (selectedFeed) {
        const heading = $('.stage-head h1', view);
        heading.textContent = selectedFeed.title;
        heading.insertAdjacentHTML('afterend', '<div class="sub">les articles de cette source partagés dans ta bulle</div>');
        if ($('.empty', list)) empty();
        return;
      }
      const cats = [...new Set(feeds.map((f) => f.category))].sort((a, b) => a.localeCompare(b, 'fr'));
      if (cats.length < 2) return;
      const tabs = $('[data-feed-tabs]', view);
      tabs.innerHTML = `<nav class="tabs fil-tabs" role="tablist" aria-label="Filtrer le fil par catégorie">${tab('#/', 'Tout', !filtered)}${cats.map((c) => tab(`#/fil?c=${encodeURIComponent(c)}`, c, filter.category === c)).join('')}</nav>`;
      tabs.hidden = false;
    }).catch(() => {});
  }
  if (filtered) {
    return () => {
      disposed = true;
      io.disconnect();
      seen.disconnect();
    };
  }

  // Résumé « pendant ton absence »
  api
    .get('/digest')
    .then(({ digest }) => {
      const host = $('[data-digest-host]', view);
      if (disposed || !digest || !host) return;
      host.innerHTML = digestCard(digest);
      $('[data-digest-close]', host).addEventListener('click', () => {
        host.innerHTML = '';
        api.post('/digest/seen').catch(() => {});
      });
    })
    .catch(() => {});

  // Composer
  const form = $('[data-composer]', view);
  const ta = form.querySelector('textarea');
  const submit = form.querySelector('[type=submit]');
  const counter = $('[data-count]', form);
  const pollBtn = $('[data-toggle-poll]', form);
  const pollBox = $('[data-poll-box]', form);
  const pollOpts = $('[data-poll-opts]', form);
  const addPollOpt = $('[data-add-poll-opt]', form);
  const noAiCheck = form.querySelector('[name="noAi"]');
  mentionAssist(ta);
  autosize(ta);
  function resetPoll() {
    if (!pollBox) return;
    pollOpts.innerHTML = `
      <input class="input" type="text" maxlength="80" placeholder="Option 1" aria-label="Option 1" data-poll-opt>
      <input class="input" type="text" maxlength="80" placeholder="Option 2" aria-label="Option 2" data-poll-opt>`;
    if (addPollOpt) addPollOpt.hidden = false;
    pollBox.hidden = true;
    pollBtn?.setAttribute('aria-pressed', 'false');
  }
  pollBtn?.addEventListener('click', () => {
    const open = pollBox.hidden;
    pollBox.hidden = !open;
    pollBtn.setAttribute('aria-pressed', String(open));
    if (open) pollBox.querySelector('[data-poll-opt]')?.focus();
  });
  $('[data-close-poll]', form)?.addEventListener('click', resetPoll);
  addPollOpt?.addEventListener('click', () => {
    const count = pollOpts.querySelectorAll('[data-poll-opt]').length;
    if (count >= 4) return;
    const inp = document.createElement('input');
    inp.className = 'input';
    inp.type = 'text';
    inp.maxLength = 80;
    inp.placeholder = `Option ${count + 1}`;
    inp.setAttribute('aria-label', `Option ${count + 1}`);
    inp.dataset.pollOpt = '';
    pollOpts.append(inp);
    inp.focus();
    if (count + 1 >= 4) addPollOpt.hidden = true;
  });
  $('[data-clear-article]', form)?.addEventListener('click', (e) => {
    state.draftArticle = null;
    e.currentTarget.closest('[data-draft-article]')?.remove();
  });
  if (state.draftArticle) {
    queueMicrotask(() => ta.focus());
  }
  // Venu du profil d'un proche (« L'interpeller dans un post ») : la mention est déjà prête.
  if (/^[a-z0-9_]{2,30}$/i.test(params.get('a') || '')) {
    ta.value = `@${params.get('a')} `;
    queueMicrotask(() => {
      ta.dispatchEvent(new Event('input'));
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }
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
      const payload = { content: ta.value, noAi: !!noAiCheck?.checked };
      const artEl = $('[data-draft-article]', form);
      if (artEl) payload.articleId = artEl.dataset.draftArticle;
      if (pollBox && !pollBox.hidden) {
        const options = [...pollBox.querySelectorAll('[data-poll-opt]')].map((i) => i.value.trim()).filter(Boolean);
        if (options.length) payload.poll = { options };
      }
      const { post } = await api.post('/posts', payload);
      ta.value = '';
      ta.dispatchEvent(new Event('input'));
      state.draftArticle = null;
      $('[data-draft-article]', form)?.remove();
      resetPoll();
      if (noAiCheck) noAiCheck.checked = false;
      // L'onde irisée part de ton avatar : ta bulle a entendu.
      const host = $('.ripple-host', form);
      for (let i = 0; i < 3; i++) host.insertAdjacentHTML('beforeend', '<span class="ripple"></span>');
      setTimeout(() => $$('.ripple', host).forEach((r) => r.remove()), 2000);
      shown.add(post.id);
      prepend([post]);
      state.me.counts.posts++;
    } catch (err) {
      toastError(err);
      submit.disabled = false;
    }
  });

  const off = onLive((type, data) => {
    if (type !== 'post:new' || !data.post || isMe(data.post.author)) return;
    if ($(`[data-post-id="${data.post.id}"]`, list) || shown.has(data.post.id)) return;
    shown.add(data.post.id);
    if (window.scrollY < 140 && document.activeElement !== ta) prepend([data.post]);
    else {
      waiting.push(data.post);
      updatePill();
    }
  });

  document.addEventListener('visibilitychange', watchPin);
  return () => {
    disposed = true;
    io.disconnect();
    seen.disconnect();
    document.removeEventListener('visibilitychange', watchPin);
    off();
  };
}
