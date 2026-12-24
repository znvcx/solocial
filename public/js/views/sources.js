import { api } from '../api.js';
import { state } from '../state.js';
import { stageHead, skeletons, feedFav } from '../components.js';
import { setArticlesBadge } from '../app.js';
import { esc, icon, timeAgo, toast, toastError, $ } from '../ui.js';

const host = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
};

function row(f) {
  const site = f.siteUrl || f.url;
  return `<div class="feed-row${f.active ? '' : ' paused'}" data-feed-id="${f.id}">
    ${feedFav(f.title || host(site), host(site))}
    <div class="feed-info">
      <a class="feed-title" href="#/articles?f=${esc(f.id)}&amp;v=all" title="Lire ses articles"><strong>${esc(f.title || host(f.url))}</strong>${f.unread ? `<span class="unread-pill">${f.unread} non lu${f.unread > 1 ? 's' : ''}</span>` : ''}</a>
      <span class="meta">
        <span>${esc(host(f.url))}</span>
        <span>${f.lastFetchedAt ? `lu il y a ${timeAgo(f.lastFetchedAt).replace("à l'instant", 'un instant')}` : 'jamais lu'}</span>
        <span>${f.posted} partagé${f.posted > 1 ? 's' : ''} sur ${f.articles}</span>
        ${f.active ? '' : '<span>en pause</span>'}
        ${f.lastError ? `<span class="err" title="${esc(f.lastError)}">erreur de lecture</span>` : ''}
        ${f.addedBy && (state.me.bubble?.humans || []).length > 1 ? `<span>ajoutée par ${esc(f.addedBy)}</span>` : ''}
      </span>
    </div>
    <button class="icon-btn" type="button" data-act="refresh" aria-label="Lire maintenant" title="Lire maintenant">${icon.refresh}</button>
    ${
      f.canEdit
        ? `<button class="icon-btn" type="button" data-act="toggle" aria-label="${f.active ? 'Mettre en pause' : 'Reprendre'}" title="${f.active ? 'Mettre en pause' : 'Reprendre'}">${f.active ? icon.pause : icon.play}</button>
    <button class="icon-btn" type="button" data-act="delete" aria-label="Retirer ce flux" title="Retirer">${icon.trash}</button>`
        : ''
    }
  </div>`;
}

const modeLabel = { mute: 'Masquer', only: 'Ne garder que' };

const filterForm = (feeds) => `<form class="filter-form" data-filter-add>
      <label class="field"><span>Mot ou expression</span><input class="input" name="term" minlength="2" maxlength="60" required placeholder="crypto, ligue 1…"></label>
      <label class="field"><span>Action</span><select class="select" name="mode"><option value="mute">Masquer</option><option value="only">Ne garder que</option></select></label>
      <label class="field"><span>Sources</span><select class="select" name="feedId"><option value="">Toutes</option>${feeds.map((f) => `<option value="${esc(f.id)}">${esc(f.title)}</option>`).join('')}</select></label>
      <button class="btn btn-quiet" type="submit">${icon.filter}Ajouter</button>
    </form>
    <p class="form-error" data-filter-error role="alert"></p>`;

function filtersSection(feeds, data) {
  const list = data.filters;
  if (!data.canEdit && !list.length) return '';
  return `<section class="section" id="filtres" data-filters>
    <h2>Filtres de mots-clés</h2>
    ${data.canEdit ? '' : `<p class="note">Les filtres valent pour toute la bulle : ${esc(state.me.bubble?.host.name || 'l’hôte')} les règle.</p>`}
    <p class="lead">Un article écarté n’est ni partagé par les membres, ni compté dans les non lus. « Masquer » écarte les articles qui contiennent le mot ; « Ne garder que » écarte tous ceux qui n’en contiennent aucun. Sans tenir compte des accents ni des majuscules, en début de mot : « crypto » écarte aussi « cryptomonnaie ».</p>
    ${data.canEdit ? filterForm(feeds) : ''}
    ${
      list.length
        ? `<ul class="filter-list">${list
            .map(
              (r) => `<li data-filter-id="${esc(r.id)}"><span class="chip ${r.mode === 'mute' ? 'muted' : 'follows'}">${modeLabel[r.mode]}</span><b>${esc(r.term)}</b><span class="note">${r.feedTitle ? `dans ${esc(r.feedTitle)}` : 'partout'}</span>${data.canEdit ? `<button class="icon-btn" type="button" data-filter-del aria-label="Retirer le filtre ${esc(r.term)}" title="Retirer">${icon.close}</button>` : ''}</li>`
            )
            .join('')}</ul>`
        : ''
    }
    ${data.filtered ? `<p class="note"><a href="#/articles?v=filtered">${data.filtered} article${data.filtered > 1 ? 's' : ''} écarté${data.filtered > 1 ? 's' : ''}</a> pour l’instant.</p>` : ''}
  </section>`;
}

export async function render(view, query = '') {
  view.innerHTML = `${stageHead('Sources')}${skeletons(2)}`;
  let [{ feeds }, filterData] = await Promise.all([api.get('/feeds'), api.get('/feeds/filters')]);
  // Nœud propre à cette vue : ses écouteurs disparaissent avec elle.
  const root = document.createElement('div');
  view.replaceChildren(root);

  function draw() {
    const cats = [...new Set(feeds.map((f) => f.category))];
    const groups = feeds.reduce((acc, f) => ((acc[f.category] ||= []).push(f), acc), Object.create(null));
    root.innerHTML = `
      ${stageHead('Sources', { sub: `${feeds.length} flux suivi${feeds.length > 1 ? 's' : ''}`, right: `<a class="btn btn-quiet btn-small" href="#/decouvrir">${icon.compass}Découvrir des sources</a>` })}
      <section class="section">
        <h2>Ajouter une source</h2>
        <p class="lead">Colle l’adresse d’un flux RSS ou Atom, ou simplement celle d’un site : Solocial cherche son flux tout seul. Pour parcourir les sources par thème, ouvre <a href="#/decouvrir"><b>Découvrir</b></a>.</p>
        <form data-add class="grid-2" style="grid-template-columns:2fr 1fr;align-items:end">
          <label class="field"><span>Adresse</span><input class="input" name="url" placeholder="https://exemple.fr" inputmode="url" required></label>
          <label class="field"><span>Catégorie</span><input class="input" name="category" list="cats" placeholder="Tech, F1…" maxlength="30"><datalist id="cats">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></label>
          <div class="actions-row" style="grid-column:1/-1"><button class="btn btn-primary" type="submit">Ajouter</button><span class="form-error" data-error role="alert"></span></div>
        </form>
        <div class="actions-row">
          ${state.me.bubble?.isAdmin ? `<label class="btn btn-quiet btn-small file-btn">${icon.upload}Importer un fichier OPML<input type="file" accept=".opml,.xml,text/xml,application/xml" data-opml class="sr-only"></label>` : ''}
          <a class="btn btn-quiet btn-small" href="api/feeds/opml" download>${icon.download}Exporter en OPML</a>
        </div>
        <p class="note">L’import récupère d’un coup tes abonnements d’un autre lecteur RSS (Feedly, Inoreader, NetNewsWire…) ; l’export les emporte vers n’importe quel autre.</p>
      </section>
      ${
        feeds.length
          ? Object.entries(groups)
              .map(([cat, list]) => `<div class="feed-group"><h2>${esc(cat)}</h2>${list.map(row).join('')}</div>`)
              .join('')
          : '<div class="empty"><h2>Aucune source</h2><p>Sans source, ta bulle parle surtout de toi. Ajoute un flux pour qu’elle partage l’actualité qui t’intéresse.</p></div>'
      }
      ${feeds.length ? filtersSection(feeds, filterData) : ''}`;
  }
  draw();
  if (/filtres/.test(query)) $('#filtres', root)?.scrollIntoView();

  root.addEventListener('submit', async (e) => {
    if (!e.target.matches('[data-filter-add]')) return;
    e.preventDefault();
    const f = e.target;
    const btn = f.querySelector('[type=submit]');
    $('[data-filter-error]', root).textContent = '';
    btn.disabled = true;
    try {
      filterData = await api.post('/feeds/filters', { term: f.term.value, mode: f.mode.value, feedId: f.feedId.value || null });
      ({ feeds } = await api.get('/feeds'));
      setArticlesBadge(filterData.unread);
      draw();
      $('#filtres', root)?.scrollIntoView({ block: 'nearest' });
      toast(filterData.filtered ? `${filterData.filtered} article${filterData.filtered > 1 ? 's' : ''} écarté${filterData.filtered > 1 ? 's' : ''} au total.` : 'Filtre ajouté. Aucun article n’est écarté pour l’instant.');
    } catch (err) {
      btn.disabled = false;
      $('[data-filter-error]', root).textContent = err.message;
    }
  });
  root.addEventListener('click', async (e) => {
    const del = e.target.closest('[data-filter-del]');
    if (!del) return;
    del.disabled = true;
    try {
      filterData = await api.del(`/feeds/filters/${del.closest('[data-filter-id]').dataset.filterId}`);
      ({ feeds } = await api.get('/feeds'));
      setArticlesBadge(filterData.unread);
      draw();
      $('#filtres', root)?.scrollIntoView({ block: 'nearest' });
    } catch (err) {
      del.disabled = false;
      toastError(err);
    }
  });

  async function add(url, category, btn) {
    const err = $('[data-error]', root);
    err.textContent = '';
    if (btn) btn.disabled = true;
    try {
      const { feed } = await api.post('/feeds', { url, category });
      feeds.push(feed);
      state.me.counts.feeds = feeds.length;
      toast(`${esc(feed.title)} ajouté. Les premiers articles arrivent dans ton fil.`);
      draw();
    } catch (ex) {
      if (btn) btn.disabled = false;
      $('[data-error]', root).textContent = ex.message;
    }
  }

  root.addEventListener('submit', (e) => {
    if (!e.target.matches('[data-add]')) return;
    e.preventDefault();
    const f = e.target;
    add(f.url.value.trim(), f.category.value.trim(), f.querySelector('[type=submit]'));
  });

  root.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-opml]')) return;
    const input = e.target;
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    if (file.size > 2_000_000) return toastError(new Error('Ce fichier est trop lourd (2 Mo maximum).'));
    const btn = input.closest('.file-btn');
    input.disabled = true;
    btn?.setAttribute('aria-busy', 'true');
    try {
      toast('Import en cours…', { timeout: 2000 });
      const r = await api.post('/feeds/opml', { opml: await file.text() });
      ({ feeds } = await api.get('/feeds'));
      state.me.counts.feeds = feeds.length;
      draw();
      toast(`${r.added} source${r.added > 1 ? 's' : ''} importée${r.added > 1 ? 's' : ''} sur ${r.found}.${r.errors.length ? ` ${r.errors.length} ignorée${r.errors.length > 1 ? 's' : ''}.` : ''}`, { timeout: 6000 });
    } catch (err) {
      input.disabled = false;
      btn?.removeAttribute('aria-busy');
      toastError(err);
    }
  });

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const id = b.closest('[data-feed-id]').dataset.feedId;
    const feed = feeds.find((f) => f.id === id);
    if (b.dataset.act === 'delete' && !confirm(`Retirer « ${feed.title} » ? Les posts déjà publiés restent dans ton fil.`)) return;
    b.disabled = true;
    try {
      if (b.dataset.act === 'refresh') {
        b.classList.add('spin');
        const { result, feed: updated } = await api.post(`/feeds/${id}/refresh`);
        Object.assign(feed, updated);
        toast(result.error ? `Lecture impossible : ${esc(result.error)}` : result.queued ? `${result.queued} nouvel${result.queued > 1 ? 's' : ''} article${result.queued > 1 ? 's' : ''} en route vers ton fil.` : 'Rien de neuf pour l’instant.', { error: !!result.error });
      } else if (b.dataset.act === 'toggle') {
        const { feed: updated } = await api.patch(`/feeds/${id}`, { active: !feed.active });
        Object.assign(feed, updated);
      } else if (b.dataset.act === 'delete') {
        await api.del(`/feeds/${id}`);
        feeds = feeds.filter((f) => f.id !== id);
        state.me.counts.feeds = feeds.length;
      }
      draw();
    } catch (ex) {
      b.disabled = false;
      b.classList.remove('spin');
      toastError(ex);
    }
  });
  return null;
}
