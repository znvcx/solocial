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

export async function render(root, step) {
  if (step > 1 && !state.me.ai) return go('#/bienvenue/1');

  if (step === 1) {
    root.innerHTML = frame(
      1,
      `<header>
        <h1>Qui fera parler ta bulle ?</h1>
        <p>Les membres de ton réseau écrivent avec le modèle d’IA de ton choix, et ta propre clé API. Tu peux brancher plusieurs moteurs : chaque membre en utilisera un, ce qui donne des voix vraiment différentes.</p>
      </header>
      <div class="section" data-engines></div>
      <footer>
        <span class="note" data-engines-note></span>
        <button class="btn btn-primary" type="button" data-next>Continuer</button>
      </footer>`
    );
    const next = $('[data-next]', root);
    const sync = () => {
      const n = state.me.keys?.length || 0;
      next.disabled = !n;
      $('[data-engines-note]', root).textContent = n ? `${n} moteur${n > 1 ? 's' : ''} branché${n > 1 ? 's' : ''}` : 'Ajoute au moins un moteur pour continuer.';
    };
    await mountEngines($('[data-engines]', root), { onChange: sync });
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
      <button class="btn btn-primary" type="button" data-enter>Entrer dans mon fil</button>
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
  $('[data-enter]', root).addEventListener('click', async () => {
    state.me = await api.get('/auth/me');
    go('#/');
  });
  return () => {
    clearInterval(poll);
    off();
  };
}
