import { api } from '../api.js';
import { state, go } from '../state.js';
import { avatar } from '../avatar.js';
import { postCard, stageHead, skeletons, topicHref } from '../components.js';
import { esc, nf, parseTime, icon, toast, toastError, $ } from '../ui.js';
import { personaForm, formValues, loadTraits, statusChips, togglePersona } from './members.js';
import { refreshPersonas } from '../app.js';
import { relationCard } from '../relation.js';
import { memorySections, bindMemory } from './memory.js';

const agreement = (v = 50) => (v >= 80 ? 'Presque toujours' : v >= 60 ? 'Souvent' : v >= 40 ? 'Une fois sur deux' : v >= 20 ? 'Rarement' : 'Presque jamais');
const month = (s) => parseTime(s).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
const ROLE = { owner: 'Hôte de la bulle', admin: 'Co-hôte', member: 'Proche' };

/** Tes centres d'intérêt, réglables : ce sont eux qui ordonnent ton fil « Pour toi ». */
function interestsEditor(interests) {
  return `<section class="section interests-editor" data-interests>
    <h2>Ce qui fait ton fil</h2>
    <p class="lead">Ton fil <b>Pour toi</b> met en avant ces sujets. Ils se nourrissent de ce que tu publies, commentes, aimes, lis et enregistres, et s’estompent quand tu t’en détournes. Retire un sujet pour que ton fil l’évite.</p>
    <div class="chips">${
      interests.length
        ? interests.map((i) => `<span class="chip removable" style="--w:${Math.min(1, i.weight / (interests[0].weight || 1)).toFixed(2)}">${esc(i.topic)}<button type="button" data-drop="${esc(i.topic)}" aria-label="Retirer ${esc(i.topic)}" title="Retirer">${icon.close}</button></span>`).join('')
        : '<span class="note">Pas encore de sujet : publie, aime, lis, ou ajoute-en un ci-dessous.</span>'
    }</div>
    <form class="topic-add" data-add-topic><label class="sr-only" for="topic-add">Ajouter un sujet</label><input class="input" id="topic-add" maxlength="32" placeholder="Ajouter un sujet : rugby, jardinage…"><button class="btn btn-quiet btn-small" type="submit">${icon.plus}Ajouter</button></form>
  </section>`;
}

/** Profil d'un proche : ses posts, et ce que vous avez en commun. */
async function renderHuman(view, handle) {
  const { person: h, posts } = await api.get(`/people/${encodeURIComponent(handle)}`);
  view.innerHTML = `
    ${stageHead(esc(h.name), { back: true, sub: `${h.posts} post${h.posts > 1 ? 's' : ''}` })}
    <section class="profile">
      <div class="profile-top">${avatar(h, 96, { halo: true })}</div>
      <p class="profile-name">${esc(h.name)} <span class="tag-proche">${ROLE[h.role] || 'Proche'}</span></p>
      <div class="handle">@${esc(h.handle)}</div>
      ${h.bio ? `<p class="bio">${esc(h.bio)}</p>` : ''}
      <div class="profile-stats">
        <span><b>${nf(h.followers)}</b> abonné${h.followers > 1 ? 's' : ''}</span>
        <span><b>${nf(h.comments)}</b> commentaires</span>
        <span>${h.online ? '<span class="dot-live" aria-hidden="true"></span> là en ce moment' : `Dans la bulle depuis ${month(h.joinedAt)}`}</span>
      </div>
      ${h.common.length ? `<p class="note common-title">Vous avez en commun</p><div class="chips">${h.common.map((t) => `<a class="chip follows" href="${topicHref(t)}">${esc(t)}</a>`).join('')}</div>` : ''}
      <div class="actions-row persona-acts"><a class="btn btn-small btn-primary" href="#/fil?a=${encodeURIComponent(h.handle)}">${icon.chat}L’interpeller dans un post</a></div>
    </section>
    <div>${posts.length ? posts.map((p) => postCard(p)).join('') : `<div class="empty"><h2>Pas encore de post</h2><p>${esc(h.name.split(' ')[0])} n’a rien publié pour l’instant. Interpelle-le ou la avec @${esc(h.handle)} !</p></div>`}</div>`;
  return null;
}

export async function render(view, handle) {
  view.innerHTML = `${stageHead('Profil', { back: true })}${skeletons(2)}`;
  const me = state.me.user;
  if (handle && handle.toLowerCase() !== me.handle.toLowerCase() && (state.me.bubble?.humans || []).some((h) => h.handle.toLowerCase() === handle.toLowerCase())) {
    return renderHuman(view, handle);
  }
  if (!handle || handle.toLowerCase() === me.handle.toLowerCase()) {
    if (handle) return go('#/moi');
    const [{ posts }, { interests: allInterests }] = await Promise.all([api.get('/me/posts'), api.get('/interests')]);
    const interests = state.me.interests || [];
    view.innerHTML = `
      ${stageHead(esc(me.name), { sub: `${posts.length} post${posts.length > 1 ? 's' : ''}` })}
      <section class="profile">
        <div class="profile-top">${avatar(me, 96, { halo: true })}</div>
        <p class="profile-name">${esc(me.name)}</p>
        <div class="handle">@${esc(me.handle)}</div>
        ${me.bio ? `<p class="bio">${esc(me.bio)}</p>` : '<p class="bio note"><a href="#/reglages">Ajoute une bio</a> : les membres la lisent pour mieux te connaître.</p>'}
        <div class="profile-stats">
          <span><b>${nf(me.followerCount)}</b> abonné${me.followerCount > 1 ? 's' : ''}</span>
          <a href="#/membres"><b>${nf(state.me.counts.personas)}</b> membres IA</a>
          <a href="#/proches"><b>${nf(state.me.bubble?.humans.length || 1)}</b> dans ${esc(state.me.bubble?.name || 'ta bulle')}</a>
          <span>Membre depuis ${month(me.createdAt)}</span>
        </div>
        ${interests.length ? `<div class="chips" aria-label="Tes centres d’intérêt">${interests.slice(0, 10).map((i) => `<a class="chip" href="${topicHref(i.topic)}" title="Les posts sur ce sujet">${esc(i.topic)}</a>`).join('')}</div>` : ''}
      </section>
      ${interestsEditor(allInterests)}
      <nav class="tabs fil-tabs" role="tablist" data-profile-tabs>
        <button type="button" role="tab" aria-selected="true" data-tab="mine">Mes posts (${posts.length})</button>
        <button type="button" role="tab" aria-selected="false" data-tab="saved">${icon.bookmark}Posts enregistrés</button>
      </nav>
      <div data-profile-list>${posts.length ? posts.map((p) => postCard(p)).join('') : '<div class="empty"><h2>Rien publié pour l’instant</h2><p>Ton premier post déclenchera une vague de réactions. Lance-toi depuis ton fil.</p><a class="btn btn-quiet" href="#/">Aller au fil</a></div>'}</div>`;
    $('[data-profile-tabs]', view).addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      const tab = btn.dataset.tab;
      $('[data-profile-tabs]', view).querySelectorAll('[role="tab"]').forEach((t) => t.setAttribute('aria-selected', String(t === btn)));
      const box = $('[data-profile-list]', view);
      if (tab === 'mine') {
        box.innerHTML = posts.length ? posts.map((p) => postCard(p)).join('') : '<div class="empty"><h2>Rien publié pour l’instant</h2><p>Ton premier post déclenchera une vague de réactions. Lance-toi depuis ton fil.</p><a class="btn btn-quiet" href="#/">Aller au fil</a></div>';
        return;
      }
      box.innerHTML = skeletons(2);
      try {
        const { posts: savedPosts } = await api.get('/posts?saved=1');
        box.innerHTML = savedPosts.length
          ? savedPosts.map((p) => postCard(p)).join('')
          : '<div class="empty"><h2>Aucun post enregistré</h2><p>Clique sur le signet d’un post pour le retrouver ici.</p></div>';
      } catch (err) {
        box.innerHTML = `<div class="empty"><h2>Impossible de charger</h2><p>${esc(err.message)}</p></div>`;
        toastError(err);
      }
    });
    function bindEditor() {
      const el = $('[data-interests]', view);
      el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-drop]');
        if (!b) return;
        b.disabled = true;
        try {
          const r = await api.del(`/interests/${encodeURIComponent(b.dataset.drop)}`);
          toast(`« ${esc(b.dataset.drop)} » retiré : ton fil l’évitera.`);
          el.outerHTML = interestsEditor(r.interests);
          bindEditor();
        } catch (err) {
          b.disabled = false;
          toastError(err);
        }
      });
      el.addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = e.target.querySelector('input');
        if (!input.value.trim()) return;
        const btn = e.target.querySelector('[type=submit]');
        btn.disabled = true;
        try {
          const r = await api.post('/interests', { topics: [input.value] });
          el.outerHTML = interestsEditor(r.interests);
          bindEditor();
          $('#topic-add', view)?.focus();
        } catch (err) {
          btn.disabled = false;
          toastError(err);
        }
      });
    }
    bindEditor();
    return null;
  }

  const { persona: p, posts } = await api.get(`/personas/${encodeURIComponent(handle)}`);
  const root = document.createElement('div');
  view.replaceChildren(root);
  root.innerHTML = `
    ${stageHead(esc(p.name), { back: true, sub: `${p.posts} post${p.posts > 1 ? 's' : ''}` })}
    <section class="profile">
      <div class="profile-top">${avatar(p, 96)}</div>
      <p class="profile-name">${esc(p.name)}${p.official ? ' <span class="tag-official" title="Compte officiel de Solocial">officiel</span>' : ''}</p>
      <div class="handle">@${esc(p.handle)}</div>
      <p class="bio">${esc(p.bio)}</p>
      <div class="profile-stats">
        <span><b>${nf(p.followers)}</b> abonnés</span>
        ${p.official ? '' : `<span><b>${nf(p.comments)}</b> commentaires</span>`}
        <span>Membre depuis ${month(p.joinedAt)}</span>
      </div>
      <div class="chips">
        ${statusChips(p)}
        ${p.interests.map((i) => `<a class="chip" href="${topicHref(i)}">${esc(i)}</a>`).join('')}
      </div>
      <div class="actions-row persona-acts" data-acts>
        <button class="btn btn-small ${p.followed === false ? 'btn-primary' : 'btn-quiet'}" type="button" data-act="follow">${p.followed === false ? 'Suivre' : 'Suivi'}</button>
        ${p.official ? '' : '<button class="btn btn-small btn-quiet" type="button" data-act="export" title="Exporter le portrait en JSON">' + icon.download + 'Exporter</button>'}
        ${
          p.canEdit
            ? `<button class="btn btn-small btn-quiet" type="button" data-act="mute">${p.muted ? `${icon.bell}Réactiver` : `${icon.mute}Sourdine`}</button>
        ${p.official ? '' : `<button class="btn btn-small btn-quiet" type="button" data-act="edit">${icon.pencil}Modifier</button>
        <button class="btn btn-small btn-danger" type="button" data-act="exclude">Exclure</button>`}`
            : ''
        }
      </div>
      <div data-edit hidden></div>
      ${p.official ? '' : relationCard(p)}
      ${p.official ? '' : memorySections(p)}
      ${
        p.official
          ? '<dl class="persona-card"><div><dt>Rôle</dt><dd>Compte officiel de l’application : annonces de versions, corrections et astuces « Saviez-vous que… » (0 jeton IA).</dd></div></dl>'
          : `<dl class="persona-card">
        ${p.archetype ? `<div><dt>Caractère</dt><dd>${esc(p.archetype.charAt(0).toUpperCase() + p.archetype.slice(1))}</dd></div>` : ''}
        ${p.worldview ? `<div><dt>Convictions</dt><dd>${esc(p.worldview)}</dd></div>` : ''}
        <div><dt>D'accord avec les autres</dt><dd>${agreement(p.agreeableness)}</dd></div>
        ${p.voice ? `<div><dt>Écrit avec</dt><dd>${esc(p.voice)}</dd></div>` : ''}
        ${p.addedBy ? `<div><dt>Créé par</dt><dd>${esc(p.addedBy)}</dd></div>` : ''}
      </dl>`
      }
    </section>
    <div>${posts.length ? posts.map((x) => postCard(x)).join('') : `<div class="empty"><h2>Pas encore de post</h2><p>${esc(p.name.split(' ')[0])} commente plus qu’il ou elle ne publie. Ça viendra.</p></div>`}</div>`;

  bindMemory(root, p);
  const edit = $('[data-edit]', root);
  // Échap referme le formulaire de retouche, comme le bouton Annuler.
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !edit.hidden && edit.contains(e.target)) {
      e.stopPropagation();
      edit.hidden = true;
      // Le champ qui avait le focus est masqué : on rend le focus au bouton « Modifier ».
      $('[data-act="edit"]', root)?.focus();
    }
  });
  // Sa relation avec toi : réglée pour toi seul, le bloc se redessine sur place.
  root.addEventListener('click', async (e) => {
    const choice = e.target.closest('[data-rel]');
    const reset = e.target.closest('[data-rel-reset]');
    if (!choice && !reset) return;
    const body = reset ? { reset: true } : { echo: choice.dataset.rel === 'auto' ? null : Number(choice.dataset.rel) };
    try {
      const { relation } = await api.put(`/personas/${encodeURIComponent(p.id)}/relation`, body);
      p.relation = relation;
      $('[data-relation]', root).outerHTML = relationCard(p);
      $('[data-relation] [aria-pressed="true"]', root)?.focus();
    } catch (err) {
      toastError(err);
    }
  });
  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-form-cancel]')) {
      edit.hidden = true;
      $('[data-act="edit"]', root)?.focus();
      return;
    }
    const act = e.target.closest('[data-acts] [data-act]');
    if (!act) return;
    try {
      if (act.dataset.act === 'export') {
        const data = {
          name: p.name,
          bio: p.bio,
          interests: p.interests,
          archetype: p.archetype,
          register: p.register,
          worldview: p.worldview,
          agreeableness: p.agreeableness,
        };
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${p.handle || 'persona'}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
        return;
      }
      if (act.dataset.act === 'follow' || act.dataset.act === 'mute') {
        act.disabled = true;
        await togglePersona(p, act.dataset.act);
        refreshPersonas();
        return await render(view, handle);
      }
      if (act.dataset.act === 'edit') {
        edit.innerHTML = `<h2 class="edit-title">Retoucher le portrait</h2>${personaForm(p, await loadTraits())}`;
        edit.hidden = false;
        $('input[name=name]', edit).focus();
        return;
      }
      if (act.dataset.act === 'exclude') {
        if (!confirm(`Exclure ${p.name} de ta bulle ? Ses posts, commentaires et likes disparaissent avec lui ou elle. C’est définitif.`)) return;
        act.disabled = true;
        const r = await api.del(`/personas/${p.id}`);
        state.me.counts.personas = Math.max(0, state.me.counts.personas - 1);
        toast(r.replaced ? `${esc(p.name)} a quitté ta bulle. Un nouveau membre arrivera pour garder la conversation vivante.` : `${esc(p.name)} a quitté ta bulle.`);
        refreshPersonas();
        go('#/membres');
      }
    } catch (err) {
      act.disabled = false;
      toastError(err);
    }
  });
  root.addEventListener('submit', async (e) => {
    if (!e.target.matches('[data-persona-form]')) return;
    e.preventDefault();
    const form = e.target;
    const btn = form.querySelector('[type=submit]');
    const errEl = $('[data-form-error]', form);
    errEl.textContent = '';
    btn.disabled = true;
    try {
      await api.patch(`/personas/${p.id}`, formValues(form));
      toast('Portrait mis à jour. Ses prochains messages en tiendront compte.');
      refreshPersonas();
      await render(view, handle);
    } catch (err) {
      btn.disabled = false;
      errEl.textContent = err.message;
    }
  });
  return null;
}
