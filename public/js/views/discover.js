// Découvrir des sources : annuaire par thème, recherche libre, aperçu, suivi en un clic.
// Le même composant sert à la page « Découvrir » et à l'étape 2 de l'onboarding.
import { api } from '../api.js';
import { state } from '../state.js';
import { stageHead } from '../components.js';
import { esc, icon, timeAgo, nf, toastError, $, $$ } from '../ui.js';

const host = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
};
const key = (u) => String(u).replace(/^https?:\/\//, '').replace(/\/$/, '');

let catalogCache = null;

export async function mountDiscover(root, { onChange } = {}) {
  const [{ groups }, { feeds }] = await Promise.all([catalogCache ? { groups: catalogCache } : api.get('/feeds/catalog'), api.get('/feeds')]);
  catalogCache = groups;
  const followed = new Map(feeds.map((f) => [key(f.url), f]));
  let tab = groups[0].name;
  let results = null; // null : on affiche l'annuaire ; sinon, les résultats de recherche
  let warning = null;
  let searching = false;
  let timer;
  let seq = 0;

  root.innerHTML = `
    <div class="disc">
      <form class="disc-search" role="search" data-search>
        ${icon.search}
        <label class="sr-only" for="disc-q">Chercher une source</label>
        <input id="disc-q" class="input" type="search" autocomplete="off" spellcheck="false" placeholder="Un sujet, un média ou un site : formule 1, cuisine, lemonde.fr…">
      </form>
      <div class="tabs" role="tablist" aria-label="Thèmes" data-tabs>
        ${groups.map((g) => `<button type="button" role="tab" data-tab="${esc(g.name)}" aria-selected="${g.name === tab}">${esc(g.name)}</button>`).join('')}
      </div>
      <p class="note" data-status aria-live="polite"></p>
      <div class="disc-list" data-list></div>
    </div>`;

  const list = $('[data-list]', root);
  const status = $('[data-status]', root);
  const input = $('#disc-q', root);
  const tabs = $('[data-tabs]', root);

  function row(f, group) {
    const k = key(f.url);
    const isOn = followed.has(k);
    const meta = [
      `<span>${esc(host(f.site || f.url))}</span>`,
      f.lang && f.lang !== 'fr' ? `<span class="lang">${esc(f.lang.toUpperCase())}</span>` : '',
      f.subscribers ? `<span>${nf(f.subscribers)} lecteurs sur Feedly</span>` : '',
      f.updatedAt ? `<span>mis à jour il y a ${timeAgo(new Date(f.updatedAt).toISOString().replace('T', ' ').slice(0, 19)).replace("à l'instant", 'un instant')}</span>` : '',
    ].join('');
    const initial = esc((f.title || host(f.url)).trim().charAt(0).toUpperCase());
    return `<div class="disc-row" data-url="${esc(f.url)}" data-cat="${esc(f.category || group || 'Divers')}" data-title="${esc(f.title)}">
      <span class="feed-fav" aria-hidden="true">${f.icon ? `<img src="${esc(f.icon)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : initial}</span>
      <div class="disc-info">
        <strong>${esc(f.title)}</strong>
        ${f.description ? `<p>${esc(f.description)}</p>` : ''}
        <span class="meta">${meta}</span>
        <div class="disc-preview" data-preview hidden></div>
      </div>
      <div class="disc-actions">
        <button class="btn btn-ghost btn-small" type="button" data-act="preview" aria-expanded="false">Aperçu</button>
        <button class="btn btn-small follow" type="button" data-act="follow" aria-pressed="${isOn}">${isOn ? `${icon.check}Suivi` : `${icon.plus}Suivre`}</button>
      </div>
    </div>`;
  }

  function draw() {
    tabs.hidden = results !== null;
    if (searching) {
      status.textContent = 'Recherche…';
      return;
    }
    if (results === null) {
      const g = groups.find((x) => x.name === tab);
      status.textContent = '';
      list.innerHTML = g.feeds.map((f) => row(f, g.name)).join('');
      return;
    }
    status.className = `note${warning && !results.length ? ' err' : ''}`;
    status.textContent = warning || (results.length ? `${results.length} source${results.length > 1 ? 's' : ''} trouvée${results.length > 1 ? 's' : ''}` : '');
    list.innerHTML = results.length
      ? results.map((f) => row(f, f.category)).join('')
      : warning
        ? ''
        : '<div class="empty"><h2>Aucune source trouvée</h2><p>Essaie un mot plus général, en français ou en anglais, ou colle directement l’adresse du site.</p></div>';
  }

  async function runSearch(q) {
    const mine = ++seq;
    if (!q.trim()) {
      results = null;
      warning = null;
      searching = false;
      return draw();
    }
    searching = true;
    draw();
    try {
      const r = await api.get(`/feeds/search?q=${encodeURIComponent(q)}`);
      if (mine !== seq) return;
      results = r.results;
      warning = r.warning || null;
    } catch (err) {
      if (mine !== seq) return;
      results = [];
      warning = err.message;
    }
    searching = false;
    draw();
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => runSearch(input.value), 450);
  });
  $('[data-search]', root).addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(timer);
    runSearch(input.value);
  });

  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    tab = b.dataset.tab;
    $$('[data-tab]', tabs).forEach((t) => t.setAttribute('aria-selected', String(t === b)));
    draw();
  });

  list.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const r = b.closest('.disc-row');
    const url = r.dataset.url;

    if (b.dataset.act === 'preview') {
      const box = $('[data-preview]', r);
      const open = b.getAttribute('aria-expanded') === 'true';
      b.setAttribute('aria-expanded', String(!open));
      box.hidden = open;
      if (open || box.dataset.loaded) return;
      box.innerHTML = '<p class="note">Lecture du flux…</p>';
      try {
        const p = await api.get(`/feeds/preview?url=${encodeURIComponent(url)}`);
        box.dataset.loaded = '1';
        box.innerHTML = p.items.length
          ? `<ul>${p.items.map((it) => `<li><span>${esc(it.title)}</span>${it.date ? `<time>${timeAgo(it.date.replace('T', ' ').slice(0, 19))}</time>` : ''}</li>`).join('')}</ul>`
          : '<p class="note">Ce flux ne contient aucun article pour l’instant.</p>';
      } catch (err) {
        box.innerHTML = `<p class="note err">${esc(err.message)}</p>`;
      }
      return;
    }

    // Suivre / ne plus suivre
    const k = key(url);
    const current = followed.get(k);
    b.disabled = true;
    try {
      if (current) {
        await api.del(`/feeds/${current.id}`);
        followed.delete(k);
      } else {
        b.innerHTML = 'Ajout…';
        const { feed } = await api.post('/feeds', { url, category: r.dataset.cat, title: r.dataset.title });
        followed.set(key(feed.url), feed);
        followed.set(k, feed);
      }
      const on = followed.has(k);
      b.setAttribute('aria-pressed', String(on));
      b.innerHTML = on ? `${icon.check}Suivi` : `${icon.plus}Suivre`;
      state.me.counts.feeds = new Set([...followed.values()].map((f) => f.id)).size;
      onChange?.(state.me.counts.feeds);
    } catch (err) {
      b.innerHTML = current ? `${icon.check}Suivi` : `${icon.plus}Suivre`;
      toastError(err);
    } finally {
      b.disabled = false;
    }
  });

  draw();
  onChange?.(feeds.length);
  return () => clearTimeout(timer);
}

export async function render(view) {
  view.innerHTML = `${stageHead('Découvrir', { sub: 'Trouve des sources et suis-les d’un clic' })}<div class="section disc-host" data-host></div>`;
  return mountDiscover($('[data-host]', view));
}
