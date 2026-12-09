import { api } from '../api.js';
import { state, go } from '../state.js';
import { avatar } from '../avatar.js';
import { postCard, stageHead, skeletons, topicHref } from '../components.js';
import { esc, nf, parseTime, icon, toast, toastError, $ } from '../ui.js';
import { personaForm, formValues, loadTraits, statusChips, togglePersona } from './members.js';
import { refreshPersonas } from '../app.js';

const agreement = (v = 50) => (v >= 80 ? 'Presque toujours' : v >= 60 ? 'Souvent' : v >= 40 ? 'Une fois sur deux' : v >= 20 ? 'Rarement' : 'Presque jamais');
const month = (s) => parseTime(s).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });

export async function render(view, handle) {
  view.innerHTML = `${stageHead('Profil', { back: true })}${skeletons(2)}`;
  const me = state.me.user;
  if (!handle || handle.toLowerCase() === me.handle.toLowerCase()) {
    if (handle) return go('#/moi');
    const { posts } = await api.get('/me/posts');
    const interests = state.me.interests || [];
    view.innerHTML = `
      ${stageHead(esc(me.name), { sub: `${posts.length} post${posts.length > 1 ? 's' : ''}` })}
      <section class="profile">
        <div class="profile-top">${avatar(me, 96, { halo: true })}</div>
        <h2>${esc(me.name)}</h2>
        <div class="handle">@${esc(me.handle)}</div>
        ${me.bio ? `<p class="bio">${esc(me.bio)}</p>` : '<p class="bio note"><a href="#/reglages">Ajoute une bio</a> : les membres la lisent pour mieux te connaître.</p>'}
        <div class="profile-stats">
          <span><b>${nf(me.followerCount)}</b> abonné${me.followerCount > 1 ? 's' : ''}</span>
          <a href="#/membres"><b>${nf(state.me.counts.personas)}</b> membres dans ta bulle</a>
          <span>Membre depuis ${month(me.createdAt)}</span>
        </div>
        ${interests.length ? `<div class="chips" aria-label="Tes centres d’intérêt">${interests.slice(0, 10).map((i) => `<a class="chip" href="${topicHref(i.topic)}" title="Les posts sur ce sujet">${esc(i.topic)}</a>`).join('')}</div>` : ''}
      </section>
      <div>${posts.length ? posts.map((p) => postCard(p)).join('') : '<div class="empty"><h2>Rien publié pour l’instant</h2><p>Ton premier post déclenchera une vague de réactions. Lance-toi depuis ton fil.</p><a class="btn btn-quiet" href="#/">Aller au fil</a></div>'}</div>`;
    return null;
  }

  const { persona: p, posts } = await api.get(`/personas/${encodeURIComponent(handle)}`);
  const root = document.createElement('div');
  view.replaceChildren(root);
  root.innerHTML = `
    ${stageHead(esc(p.name), { back: true, sub: `${p.posts} post${p.posts > 1 ? 's' : ''}` })}
    <section class="profile">
      <div class="profile-top">${avatar(p, 96)}</div>
      <h2>${esc(p.name)}</h2>
      <div class="handle">@${esc(p.handle)}</div>
      <p class="bio">${esc(p.bio)}</p>
      <div class="profile-stats">
        <span><b>${nf(p.followers)}</b> abonnés</span>
        <span><b>${nf(p.comments)}</b> commentaires</span>
        <span>Membre depuis ${month(p.joinedAt)}</span>
      </div>
      <div class="chips">
        ${statusChips(p)}
        ${p.interests.map((i) => `<a class="chip" href="${topicHref(i)}">${esc(i)}</a>`).join('')}
      </div>
      <div class="actions-row persona-acts" data-acts>
        <button class="btn btn-small ${p.followed === false ? 'btn-primary' : 'btn-quiet'}" type="button" data-act="follow">${p.followed === false ? 'Suivre' : 'Suivi'}</button>
        <button class="btn btn-small btn-quiet" type="button" data-act="mute">${p.muted ? `${icon.bell}Réactiver` : `${icon.mute}Sourdine`}</button>
        <button class="btn btn-small btn-quiet" type="button" data-act="edit">${icon.pencil}Modifier</button>
        <button class="btn btn-small btn-danger" type="button" data-act="exclude">Exclure</button>
      </div>
      <div data-edit hidden></div>
      <dl class="persona-card">
        ${p.archetype ? `<div><dt>Caractère</dt><dd>${esc(p.archetype.charAt(0).toUpperCase() + p.archetype.slice(1))}</dd></div>` : ''}
        ${p.worldview ? `<div><dt>Convictions</dt><dd>${esc(p.worldview)}</dd></div>` : ''}
        <div><dt>D'accord avec les autres</dt><dd>${agreement(p.agreeableness)}</dd></div>
        ${p.voice ? `<div><dt>Écrit avec</dt><dd>${esc(p.voice)}</dd></div>` : ''}
      </dl>
    </section>
    <div>${posts.length ? posts.map((x) => postCard(x)).join('') : `<div class="empty"><h2>Pas encore de post</h2><p>${esc(p.name.split(' ')[0])} commente plus qu’il ou elle ne publie. Ça viendra.</p></div>`}</div>`;

  const edit = $('[data-edit]', root);
  // Échap referme le formulaire de retouche, comme le bouton Annuler.
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !edit.hidden && edit.contains(e.target)) {
      e.stopPropagation();
      edit.hidden = true;
    }
  });
  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-form-cancel]')) {
      edit.hidden = true;
      return;
    }
    const act = e.target.closest('[data-acts] [data-act]');
    if (!act) return;
    try {
      if (act.dataset.act === 'follow' || act.dataset.act === 'mute') {
        act.disabled = true;
        await togglePersona(p, act.dataset.act);
        refreshPersonas();
        return render(view, handle);
      }
      if (act.dataset.act === 'edit') {
        edit.innerHTML = `<h2 class="edit-title">Retoucher le portrait</h2>${personaForm(p, await loadTraits())}`;
        edit.hidden = false;
        $('input[name=name]', edit).focus();
        return;
      }
      if (act.dataset.act === 'exclude') {
        if (!confirm(`Exclure ${p.name} de ta bulle ? Ses posts, commentaires et likes disparaissent avec lui ou elle. C’est définitif.`)) return;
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
    try {
      await api.patch(`/personas/${p.id}`, formValues(form));
      toast('Portrait mis à jour. Ses prochains messages en tiendront compte.');
      refreshPersonas();
      render(view, handle);
    } catch (err) {
      $('[data-form-error]', form).textContent = err.message;
    }
  });
  return null;
}
