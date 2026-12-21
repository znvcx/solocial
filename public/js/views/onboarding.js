import { api } from '../api.js';
import { state, go, onLive } from '../state.js';
import { avatar } from '../avatar.js';
import { wordmark, esc, toastError, $ } from '../ui.js';
import { mountEngines } from './aiform.js';
import { mountDiscover } from './discover.js';

const STEPS = ['Ton moteur IA', 'Tes sources', 'Ta bulle'];

function frame(step, body) {
  return `<div class="onboard">
    <div class="onboard-top">
      ${wordmark('div')}
      <ol class="steps" aria-label="Étapes">
        ${STEPS.map((s, i) => `<li ${i + 1 === step ? 'aria-current="step"' : ''} class="${i + 1 < step ? 'done' : ''}"><span>${s}</span></li>`).join('')}
      </ol>
    </div>
    <div class="onboard-card">${body}</div>
  </div>`;
}

/** Saisie de sujets : des pastilles à cocher, et un champ pour en ajouter. Renvoie la liste choisie. */
export function topicPicker(host, suggestions, chosen = new Set()) {
  const all = [...new Set([...suggestions, ...chosen])];
  const draw = () => {
    host.innerHTML = `<div class="chips topic-picker">${all
      .map((t) => `<button type="button" class="chip pick" aria-pressed="${chosen.has(t)}" data-topic="${esc(t)}">${esc(t)}</button>`)
      .join('')}</div>
      <form class="topic-add" data-topic-add><label class="sr-only" for="topic-new">Autre sujet</label><input class="input" id="topic-new" maxlength="32" placeholder="Un autre sujet : jardinage, rugby, jazz…"><button class="btn btn-quiet btn-small" type="submit">Ajouter</button></form>`;
  };
  draw();
  host.addEventListener('click', (e) => {
    const b = e.target.closest('[data-topic]');
    if (!b) return;
    const t = b.dataset.topic;
    chosen.has(t) ? chosen.delete(t) : chosen.add(t);
    b.setAttribute('aria-pressed', String(chosen.has(t)));
    host.dispatchEvent(new Event('change'));
  });
  host.addEventListener('submit', (e) => {
    if (!e.target.matches('[data-topic-add]')) return;
    e.preventDefault();
    const input = e.target.querySelector('input');
    const t = input.value.trim().toLowerCase().slice(0, 32);
    if (!t) return;
    if (!all.includes(t)) all.push(t);
    chosen.add(t);
    draw();
    host.querySelector('#topic-new').focus();
    host.dispatchEvent(new Event('change'));
  });
  return chosen;
}

/** Arrivée d'un proche invité : pas de moteur à brancher, juste ce qui lui plaît, pour que son fil lui ressemble tout de suite. */
async function renderInterests(root) {
  const b = state.me.bubble;
  root.innerHTML = `<div class="onboard">
    <div class="onboard-top">${wordmark('div')}</div>
    <div class="onboard-card">
      <header>
        <div class="forming">${avatar(state.me.user, 52, { halo: true })}<h1>Bienvenue dans ${esc(b.name)}</h1></div>
        <p>Tu vas voir les mêmes articles et les mêmes discussions que ${esc(b.host.name)}${b.humans.length > 2 ? ' et les autres' : ''}. Ton fil, lui, est à toi : il met en avant ce qui t’intéresse. Choisis quelques sujets pour démarrer ; il s’affinera ensuite avec ce que tu aimes, commentes et lis.</p>
      </header>
      <div class="section" data-picker><p class="loader">Chargement…</p></div>
      <footer>
        <span class="note" data-count>Choisis au moins trois sujets, ou passe cette étape.</span>
        <button class="btn btn-primary" type="button" data-next>Passer</button>
      </footer>
    </div>
  </div>`;
  const { suggestions } = await api.get('/interests');
  const picker = $('[data-picker]', root);
  const chosen = topicPicker(picker, suggestions.length ? suggestions : ['actualité', 'sciences', 'cuisine', 'sport', 'musique', 'cinéma', 'voyage', 'tech', 'lecture', 'jeux vidéo']);
  const next = $('[data-next]', root);
  picker.addEventListener('change', () => {
    next.textContent = chosen.size ? 'Entrer dans mon fil' : 'Passer';
    $('[data-count]', root).textContent = chosen.size ? `${chosen.size} sujet${chosen.size > 1 ? 's' : ''} choisi${chosen.size > 1 ? 's' : ''}` : 'Choisis au moins trois sujets, ou passe cette étape.';
  });
  next.addEventListener('click', async () => {
    next.disabled = true;
    try {
      if (chosen.size) await api.post('/interests', { topics: [...chosen] });
      state.me = await api.get('/auth/me');
      go('#/');
    } catch (ex) {
      next.disabled = false;
      toastError(ex);
    }
  });
  return null;
}

export async function render(root, step) {
  if (step === 'interets') return renderInterests(root);
  // Un proche n'a pas de moteur à configurer : la bulle tourne sur celui de son hôte.
  if (state.me.bubble && !state.me.bubble.isOwner) return go('#/bienvenue/interets');
  if (step > 1 && !state.me.ai) return go('#/bienvenue/1');

  if (step === 1) {
    const { allowed, available } = state.me.instanceKeys || {};
    const shared = allowed && available;
    const intro = shared
      ? 'Cette instance te prête ses clés IA : tu peux continuer tout de suite. Si tu préfères utiliser la tienne, ajoute-la ici, elle passera toujours en premier.'
      : `Les membres de ton réseau écrivent avec le modèle d’IA de ton choix, et ta propre clé API.${available ? ' Sur cette instance, chaque nouveau compte apporte la sienne.' : ''}`;
    root.innerHTML = frame(
      1,
      `<header>
        <h1>Qui fera parler ta bulle ?</h1>
        <p>${intro} Tu peux brancher plusieurs moteurs : chaque membre en utilisera un, ce qui donne des voix vraiment différentes.</p>
      </header>
      <div class="section" data-engines></div>
      <footer>
        <span class="note" data-engines-note></span>
        <button class="btn btn-primary" type="button" data-next>Continuer</button>
      </footer>`
    );
    const next = $('[data-next]', root);
    const sync = () => {
      const n = state.me.ownKeys?.length || 0;
      next.disabled = !state.me.ai;
      $('[data-engines-note]', root).textContent = n ? `${n} moteur${n > 1 ? 's' : ''} branché${n > 1 ? 's' : ''}` : shared ? 'Tu utiliseras les clés de l’instance.' : 'Ajoute au moins un moteur pour continuer.';
    };
    await mountEngines($('[data-engines]', root), { onChange: sync, optional: shared });
    sync();
    next.addEventListener('click', () => go('#/bienvenue/2'));
    return null;
  }

  if (step === 2) {
    root.innerHTML = frame(
      2,
      `<header>
        <h1>Qu’est-ce que tu aimes lire ?</h1>
        <p>Chaque nouvel article de tes sources sera partagé dans ton fil par un membre de ta bulle. Parcours les thèmes, cherche un sujet ou colle l’adresse d’un site, et suis autant de sources que tu veux.</p>
      </header>
      <div class="section disc-host is-embedded" data-host></div>
      <footer>
        <span class="note" data-count></span>
        <button class="btn btn-primary" type="button" data-next>Continuer</button>
      </footer>`
    );
    const count = $('[data-count]', root);
    const next = $('[data-next]', root);
    const cleanup = await mountDiscover($('[data-host]', root), {
      onChange: (n) => {
        count.textContent = n ? `${n} source${n > 1 ? 's' : ''} suivie${n > 1 ? 's' : ''}` : 'Aucune source pour l’instant : tu pourras en ajouter plus tard.';
        next.textContent = n ? 'Continuer' : 'Passer';
      },
    });
    next.addEventListener('click', () => go('#/bienvenue/3'));
    return cleanup;
  }

  // Étape 3 : on regarde la bulle se peupler en direct.
  root.innerHTML = frame(
    3,
    `<header>
      <div class="forming">${avatar(state.me.user, 52, { halo: true })}<h1>Ta bulle se forme</h1></div>
      <p>Voici les premiers membres de ton réseau. Chacun a son caractère et ses passions ; plus tu publies, plus ils s’accordent à toi. De nouveaux visages arriveront avec le temps.</p>
    </header>
    <div class="section"><div class="cast" data-cast></div><p class="note" data-cast-note>Les membres arrivent…</p></div>
    <footer>
      <span class="note">Les premiers articles arrivent dans ton fil d’ici une minute.</span>
      <div>
        <button class="btn btn-primary" type="button" data-enter>Entrer dans mon fil</button>
        <p class="form-error" role="alert" data-enter-error></p>
      </div>
    </footer>`
  );
  const cast = $('[data-cast]', root);
  const shown = new Set();
  const add = (p, i = 0) => {
    if (shown.has(p.id)) return;
    shown.add(p.id);
    cast.insertAdjacentHTML(
      'beforeend',
      `<div class="cast-item" style="animation-delay:${i * 90}ms">${avatar(p, 40)}<div><strong>${esc(p.name)}</strong><span>${esc(p.bio)}</span></div></div>`
    );
    $('[data-cast-note]', root).textContent = `${shown.size} membre${shown.size > 1 ? 's' : ''} dans ta bulle.`;
  };
  const load = async () => {
    try {
      const { personas } = await api.get('/personas');
      personas.forEach(add);
    } catch (ex) {
      toastError(ex);
    }
  };
  await load();
  const poll = setInterval(() => (shown.size >= 10 ? clearInterval(poll) : load()), 2500);
  const off = onLive((type, data) => type === 'persona:new' && add(data));
  const enter = $('[data-enter]', root);
  const enterError = $('[data-enter-error]', root);
  enter.addEventListener('click', async () => {
    enter.disabled = true;
    const label = enter.textContent;
    enter.textContent = 'Ouverture du fil…';
    enterError.textContent = '';
    try {
      state.me = await api.get('/auth/me');
      go('#/');
    } catch {
      enter.textContent = label;
      enter.disabled = false;
      enterError.textContent = 'Impossible d’ouvrir ton fil. Réessaie dans un instant.';
      if (document.activeElement === document.body) enter.focus();
    }
  });
  return () => {
    clearInterval(poll);
    off();
  };
}
