import { api } from '../api.js';
import { state } from '../state.js';
import { stageHead, skeletons } from '../components.js';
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
    <span class="feed-fav" aria-hidden="true">${esc((f.title || host(site)).trim().charAt(0).toUpperCase())}</span>
    <div class="feed-info">
      <strong>${esc(f.title || host(f.url))}</strong>
      <span class="meta">
        <span>${esc(host(f.url))}</span>
        <span>${f.lastFetchedAt ? `lu il y a ${timeAgo(f.lastFetchedAt).replace("à l'instant", 'un instant')}` : 'jamais lu'}</span>
        <span>${f.posted} partagé${f.posted > 1 ? 's' : ''} sur ${f.articles}</span>
        ${f.active ? '' : '<span>en pause</span>'}
        ${f.lastError ? `<span class="err" title="${esc(f.lastError)}">erreur de lecture</span>` : ''}
      </span>
    </div>
    <button class="icon-btn" type="button" data-act="refresh" aria-label="Lire maintenant" title="Lire maintenant">${icon.refresh}</button>
    <button class="icon-btn" type="button" data-act="toggle" aria-label="${f.active ? 'Mettre en pause' : 'Reprendre'}" title="${f.active ? 'Mettre en pause' : 'Reprendre'}">${f.active ? icon.pause : icon.play}</button>
    <button class="icon-btn" type="button" data-act="delete" aria-label="Retirer ce flux" title="Retirer">${icon.trash}</button>
  </div>`;
}

export async function render(view) {
  view.innerHTML = `${stageHead('Sources')}${skeletons(2)}`;
  let { feeds } = await api.get('/feeds');
  // Nœud propre à cette vue : ses écouteurs disparaissent avec elle.
  const root = document.createElement('div');
  view.replaceChildren(root);

  function draw() {
    const cats = [...new Set(feeds.map((f) => f.category))];
    const groups = feeds.reduce((acc, f) => ((acc[f.category] ||= []).push(f), acc), {});
    root.innerHTML = `
      ${stageHead('Sources', { sub: `${feeds.length} flux suivi${feeds.length > 1 ? 's' : ''}`, right: `<a class="btn btn-primary btn-small" href="#/decouvrir">${icon.compass}Découvrir des sources</a>` })}
      <section class="section">
        <h2>Ajouter une source</h2>
        <p class="lead">Colle l’adresse d’un flux RSS ou Atom, ou simplement celle d’un site : Solocial cherche son flux tout seul. Pour parcourir les sources par thème, ouvre <a href="#/decouvrir"><b>Découvrir</b></a>.</p>
        <form data-add class="grid-2" style="grid-template-columns:2fr 1fr;align-items:end">
          <label class="field"><span>Adresse</span><input class="input" name="url" placeholder="https://exemple.fr" inputmode="url" required></label>
          <label class="field"><span>Catégorie</span><input class="input" name="category" list="cats" placeholder="Tech, F1…" maxlength="30"><datalist id="cats">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></label>
          <div class="actions-row" style="grid-column:1/-1"><button class="btn btn-primary" type="submit">Ajouter</button><span class="form-error" data-error role="alert"></span></div>
        </form>
        <div class="actions-row">
          <label class="btn btn-quiet btn-small file-btn">${icon.upload}Importer un fichier OPML<input type="file" accept=".opml,.xml,text/xml,application/xml" data-opml hidden></label>
          <span class="note">Pour récupérer d’un coup tes abonnements d’un autre lecteur RSS (Feedly, Inoreader, NetNewsWire…).</span>
        </div>
      </section>
      ${
        feeds.length
          ? Object.entries(groups)
              .map(([cat, list]) => `<div class="feed-group"><h3>${esc(cat)}</h3>${list.map(row).join('')}</div>`)
              .join('')
          : '<div class="empty"><h2>Aucune source</h2><p>Sans source, ta bulle parle surtout de toi. Ajoute un flux pour qu’elle partage l’actualité qui t’intéresse.</p></div>'
      }`;
  }
  draw();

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
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 2_000_000) return toastError(new Error('Ce fichier est trop lourd (2 Mo maximum).'));
    try {
      toast('Import en cours…', { timeout: 2000 });
      const r = await api.post('/feeds/opml', { opml: await file.text() });
      ({ feeds } = await api.get('/feeds'));
      state.me.counts.feeds = feeds.length;
      draw();
      toast(`${r.added} source${r.added > 1 ? 's' : ''} importée${r.added > 1 ? 's' : ''} sur ${r.found}.${r.errors.length ? ` ${r.errors.length} ignorée${r.errors.length > 1 ? 's' : ''}.` : ''}`, { timeout: 6000 });
    } catch (err) {
      toastError(err);
    }
  });

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const id = Number(b.closest('[data-feed-id]').dataset.feedId);
    const feed = feeds.find((f) => f.id === id);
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
        if (!confirm(`Retirer « ${feed.title} » ? Les posts déjà publiés restent dans ton fil.`)) return;
        await api.del(`/feeds/${id}`);
        feeds = feeds.filter((f) => f.id !== id);
        state.me.counts.feeds = feeds.length;
      }
      draw();
    } catch (ex) {
      b.classList.remove('spin');
      toastError(ex);
    }
  });
  return null;
}
