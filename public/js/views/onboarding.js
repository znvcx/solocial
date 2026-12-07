import { api } from '../api.js';
import { state, go, onLive } from '../state.js';
import { avatar } from '../avatar.js';
import { wordmark, esc, icon, toastError, $ } from '../ui.js';
import { aiForm, bindAiForm } from './aiform.js';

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
        <p>Les membres de ton réseau écrivent avec le modèle d’IA de ton choix, et ta propre clé API. Tu peux en changer à tout moment dans les réglages.</p>
      </header>
      <div class="section">${await aiForm({ submitLabel: 'Continuer' })}</div>`
    );
    bindAiForm(root, { onSaved: () => go('#/bienvenue/2') });
    return null;
  }

  if (step === 2) {
    const { feeds, suggested } = await api.get('/feeds');
    const followed = new Set(feeds.map((f) => f.url));
    const chosen = new Set();
    root.innerHTML = frame(
      2,
      `<header>
        <h1>Qu’est-ce que tu aimes lire ?</h1>
        <p>Chaque nouvel article de tes flux sera partagé dans ton fil par un membre de ta bulle. Choisis quelques sources, ou colle l’adresse d’un site que tu suis.</p>
      </header>
      <div class="section">
        <div class="suggest" data-suggest>
          ${suggested
            .map(
              (s, i) =>
                `<button type="button" data-i="${i}" aria-pressed="${followed.has(s.url)}" ${followed.has(s.url) ? 'disabled' : ''}>${icon.plus}${esc(s.title)} <small>${esc(s.category)}</small></button>`
            )
            .join('')}
        </div>
        <form class="grid-2" data-custom style="align-items:end">
          <label class="field"><span>Un autre site ou flux</span><input class="input" name="url" placeholder="https://exemple.fr/feed" inputmode="url"></label>
          <label class="field"><span>Catégorie</span><input class="input" name="category" placeholder="Formule 1, Cuisine…" maxlength="30"></label>
        </form>
        <p class="form-error" data-error role="alert"></p>
      </div>
      <footer>
        <button class="btn btn-ghost" type="button" data-skip>Passer</button>
        <button class="btn btn-primary" type="button" data-next>Continuer</button>
      </footer>`
    );
    const err = $('[data-error]', root);
    $('[data-suggest]', root).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-i]');
      if (!b || b.disabled) return;
      const on = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(on));
      b.innerHTML = `${on ? icon.check : icon.plus}${esc(suggested[b.dataset.i].title)} <small>${esc(suggested[b.dataset.i].category)}</small>`;
      on ? chosen.add(+b.dataset.i) : chosen.delete(+b.dataset.i);
    });
    $('[data-skip]', root).addEventListener('click', () => go('#/bienvenue/3'));
    $('[data-next]', root).addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const custom = $('[data-custom]', root);
      const jobs = [...chosen].map((i) => ({ ...suggested[i], i }));
      if (custom.url.value.trim()) jobs.push({ url: custom.url.value.trim(), category: custom.category.value.trim() || 'Divers', title: custom.url.value.trim(), custom: true });
      err.textContent = '';
      btn.disabled = true;
      let failed = 0;
      for (const [n, j] of jobs.entries()) {
        btn.textContent = `Ajout ${n + 1} sur ${jobs.length}…`;
        try {
          await api.post('/feeds', { url: j.url, category: j.category });
          // Ajouté : on ne le renverra pas si l'utilisateur réessaie après une erreur.
          if (j.custom) custom.reset();
          else {
            chosen.delete(j.i);
            const b = $(`[data-suggest] button[data-i="${j.i}"]`, root);
            b.disabled = true;
          }
        } catch (ex) {
          failed++;
          err.textContent = `${j.title} : ${ex.message}`;
        }
      }
      btn.disabled = false;
      btn.textContent = 'Continuer';
      if (!failed) go('#/bienvenue/3');
    });
    return null;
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
