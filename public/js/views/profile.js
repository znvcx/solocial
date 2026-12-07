import { api } from '../api.js';
import { state, go } from '../state.js';
import { avatar } from '../avatar.js';
import { postCard, stageHead, skeletons } from '../components.js';
import { esc, nf, parseTime } from '../ui.js';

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
          <span>Membre depuis ${month(me.createdAt)}</span>
        </div>
        ${interests.length ? `<div class="chips">${interests.slice(0, 8).map((i) => `<span class="chip">${esc(i.topic)}</span>`).join('')}</div>` : ''}
      </section>
      <div>${posts.length ? posts.map((p) => postCard(p)).join('') : '<div class="empty"><h2>Rien publié pour l’instant</h2><p>Ton premier post déclenchera une vague de réactions. Lance-toi depuis ton fil.</p><a class="btn btn-quiet" href="#/">Aller au fil</a></div>'}</div>`;
    return null;
  }

  const { persona: p, posts } = await api.get(`/personas/${encodeURIComponent(handle)}`);
  view.innerHTML = `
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
        ${p.followsYou ? '<span class="chip follows">Te suit</span>' : ''}
        ${p.interests.map((i) => `<span class="chip">${esc(i)}</span>`).join('')}
      </div>
      <dl class="persona-card">
        ${p.archetype ? `<div><dt>Caractère</dt><dd>${esc(p.archetype.charAt(0).toUpperCase() + p.archetype.slice(1))}</dd></div>` : ''}
        ${p.worldview ? `<div><dt>Convictions</dt><dd>${esc(p.worldview)}</dd></div>` : ''}
        <div><dt>D'accord avec les autres</dt><dd>${agreement(p.agreeableness)}</dd></div>
        ${p.voice ? `<div><dt>Écrit avec</dt><dd>${esc(p.voice)}</dd></div>` : ''}
      </dl>
    </section>
    <div>${posts.length ? posts.map((x) => postCard(x)).join('') : `<div class="empty"><h2>Pas encore de post</h2><p>${esc(p.name.split(' ')[0])} commente plus qu’il ou elle ne publie. Ça viendra.</p></div>`}</div>`;
  return null;
}
