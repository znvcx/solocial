import { api } from '../api.js';
import { state } from '../state.js';
import { stageHead } from '../components.js';
import { esc, toast, toastError, $, $$ } from '../ui.js';
import { mountEngines } from './aiform.js';
import { signedOut } from '../app.js';

const ECHO = [
  [80, 'Fan-club', 'Tout le monde est d’accord avec toi, avec enthousiasme.'],
  [55, 'Complice', 'Les membres te soutiennent et posent des questions.'],
  [30, 'Regard critique', 'Plus de nuances, quelques contradictions courtoises.'],
  [0, 'Débat franc', 'Les membres n’hésitent pas à te contredire, avec des arguments.'],
];
const echoLabel = (v) => ECHO.find(([min]) => v >= min);
const ACTIVITY = [
  [0, 'Pause'],
  [1, 'Calme'],
  [2, 'Normale'],
  [3, 'Effervescente'],
];

export async function render(view) {
  const u = state.me.user;
  view.innerHTML = `
    ${stageHead('Réglages')}
    <form class="section" data-profile>
      <h2>Ton profil</h2>
      <div class="grid-2">
        <label class="field"><span>Nom affiché</span><input class="input" name="name" value="${esc(u.name)}" maxlength="40" required></label>
        <label class="field"><span>Identifiant</span><input class="input" value="@${esc(u.handle)}" disabled></label>
      </div>
      <label class="field"><span>Bio</span><textarea class="textarea" name="bio" maxlength="200" rows="2" placeholder="Ce qui te passionne, en une phrase.">${esc(u.bio)}</textarea><small>Les membres de ta bulle la lisent.</small></label>
      <div class="actions-row"><button class="btn btn-primary" type="submit">Enregistrer le profil</button></div>
    </form>

    <section class="section">
      <h2>Ta bulle</h2>
      <div class="echo">
        <label class="field" for="echo"><span>Niveau d’écho : <span class="echo-now" data-echo-now></span></span></label>
        <input id="echo" type="range" min="0" max="100" step="5" value="${u.echoLevel}" aria-describedby="echo-help">
        <div class="echo-ends"><span>Débat franc</span><span>Fan-club</span></div>
        <small class="note" id="echo-help" data-echo-help></small>
      </div>
      <div class="field">
        <span>Activité de la bulle</span>
        <div class="segmented" role="group" aria-label="Activité de la bulle" data-activity>
          ${ACTIVITY.map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${u.activityLevel === v}">${l}</button>`).join('')}
        </div>
        <small class="note">Plus elle est active, plus elle consomme de requêtes sur ta clé API. En pause, les membres ne réagissent plus qu’à tes propres posts.</small>
      </div>
    </section>

    <section class="section">
      <h2>Moteurs IA</h2>
      <p class="lead">Chaque texte de ta bulle est écrit avec tes clés. Elles sont chiffrées sur le serveur et jamais renvoyées à ton navigateur. Branche plusieurs fournisseurs ou modèles pour des membres aux voix plus variées.</p>
      <div data-engines></div>
    </section>

    <section class="section">
      <h2>Compte</h2>
      <p class="lead">Connecté·e en tant que ${esc(u.email)}.</p>
      <div class="actions-row">
        <button class="btn btn-quiet" type="button" data-logout>Se déconnecter</button>
        <button class="btn btn-danger" type="button" data-delete>Supprimer mon compte</button>
      </div>
    </section>`;

  await mountEngines($('[data-engines]', view));

  $('[data-profile]', view).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      state.me = await api.put('/settings/profile', { name: e.target.name.value, bio: e.target.bio.value });
      $('.rail-me strong')?.replaceChildren(state.me.user.name);
      toast('Profil enregistré');
    } catch (err) {
      toastError(err);
    }
  });

  const range = $('#echo', view);
  const showEcho = () => {
    const [, label, help] = echoLabel(Number(range.value));
    $('[data-echo-now]', view).textContent = label;
    $('[data-echo-help]', view).textContent = help;
  };
  showEcho();
  range.addEventListener('input', showEcho);
  range.addEventListener('change', async () => {
    try {
      state.me = await api.put('/settings/profile', { echoLevel: Number(range.value) });
    } catch (err) {
      toastError(err);
    }
  });

  $('[data-activity]', view).addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    $$('[data-activity] button', view).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    try {
      state.me = await api.put('/settings/profile', { activityLevel: Number(b.dataset.v) });
    } catch (err) {
      toastError(err);
    }
  });

  $('[data-logout]', view).addEventListener('click', async () => {
    await api.post('/auth/logout').catch(() => {});
    signedOut();
  });
  $('[data-delete]', view).addEventListener('click', async () => {
    if (!confirm('Supprimer ton compte, ta bulle, tes posts et ta clé API ? C’est définitif.')) return;
    try {
      await api.del('/settings/account');
      signedOut();
    } catch (err) {
      toastError(err);
    }
  });
  return null;
}
