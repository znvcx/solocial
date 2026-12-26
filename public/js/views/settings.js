import { api } from '../api.js';
import { state, go } from '../state.js';
import { stageHead } from '../components.js';
import { esc, icon, toast, toastError, $, $$ } from '../ui.js';
import { mountEngines } from './aiform.js';
import { mountUsage } from './usage.js';
import { mountBudget } from './budget.js';
import { signedOut } from '../app.js';
import { avatar, avatarInner } from '../avatar.js';
import { THEMES, MODES, ACCENTS, COLORS, appearance, applyAppearance, schemeOf, customColors, currentPalette, paletteReport } from '../theme.js';
import { SELF_CHOICES, relationLevel, relationWhy } from '../relation.js';

// Le curseur fixe le centre : ~80 % des membres sont proches de ce niveau, les autres sont étalés sur le reste.
const ECHO = [
  [80, 'Fan-club', 'La plupart des membres sont d’accord avec toi, avec enthousiasme. Quelques-uns restent plus réservés.'],
  [55, 'Complice', 'La plupart te soutiennent et posent des questions, avec quelques voix discordantes.'],
  [30, 'Regard critique', 'Plus de nuances et des contradictions courtoises, avec quelques membres plus enthousiastes ou plus sévères.'],
  [0, 'Débat franc', 'Beaucoup de membres te contredisent, avec des arguments. Certains sont plus conciliants.'],
  // Tout à gauche : mode hostile (valeur -5, côté serveur aussi).
  [-5, 'Hostile', 'La plupart des membres te contredisent, te clashent et t’insultent sans retenue. Ambiance brutale : tu peux revenir à tout moment.'],
];
const echoLabel = (v) => ECHO.find(([min]) => v >= min);
const VERBOSITY = [
  [0, 'Pause'],
  [1, 'Calme'],
  [2, 'Normale'],
  [3, 'Bavarde'],
];
// Réglages fins : clé côté serveur (services/tuning.js), libellé, crans, explication.
const MIX = ['Jamais', 'Peu', 'Normal', 'Beaucoup'];
const FINE = [
  ['posts', 'Posts spontanés', MIX, 'Humeurs, anecdotes et coups de gueule des membres, sans lien.'],
  ['comments', 'Commentaires des membres', MIX, 'Les membres commentent d’eux-mêmes les posts récents, les leurs comme les tiens.'],
  ['replies', 'Discussions entre membres', MIX, 'Deux membres se répondent sous un post.'],
  ['reactions', 'Réactions à ce que tu écris', ['Aucune', 'Discrètes', 'Normales', 'Nombreuses'], 'Commentaires et réponses quand un humain de la bulle publie ou commente : aucun, un seul, 2 à 4, 4 à 6. Les likes restent dans tous les cas.'],
  ['articles', 'Articles partagés dans le fil', ['Aucun', '2 par heure', '6 par heure', 'Sans limite'], 'Les nouveaux articles de tes sources que les membres partagent et commentent. Les autres restent dans le lecteur.'],
  ['length', 'Longueur des messages', ['Brefs', 'Normaux', 'Longs'], 'Environ 140, 280 ou 500 caractères par post (110, 220 ou 400 par commentaire). Plus c’est long, plus chaque message coûte.'],
];

const fr = (n) => n.toLocaleString('fr-FR', { maximumFractionDigits: 1 });
const usd = (n) => (n === 0 ? 'gratuit' : n < 0.01 ? '< 0,01 $' : `${n.toFixed(2).replace('.', ',')} $`);
const levelEst = (est, v) => est?.levels.find((l) => l.level === v);

/** Petit libellé de coût sous chaque niveau : plus la bulle est bavarde, plus il monte. */
function costTag(est, v) {
  const l = levelEst(est, v);
  if (!l) return '';
  return l.costPerHour == null ? 'coût inconnu' : `${usd(l.costPerHour)} / h`;
}

function describeVerbosity(est, v) {
  const l = levelEst(est, v);
  if (!l) return '';
  if (v === 0) return 'Pause : la bulle ne lance plus rien de son côté. Les membres réagissent encore à tes propres posts.';
  const volume = `Par heure de présence : ~${fr(l.posts)} posts, ~${fr(l.comments)} commentaires, ~${fr(l.replies)} réponses entre membres, ~${fr(l.likes)} likes.`;
  const cost =
    l.costPerHour == null
      ? 'Coût inconnu : indique le tarif de tes moteurs (Tes clés IA) pour l’estimer.'
      : `Soit ~${fr(l.llmCalls)} appels IA, environ ${usd(l.costPerHour)} par heure.`;
  return `${volume} ${cost}`;
}

function basisNote(est) {
  if (!est) return '';
  const b = est.basis;
  const how = b.measured ? 'd’après ta consommation passée' : `hypothèse de ${b.input} jetons en entrée et ${b.output} en sortie`;
  const unpriced = b.unpricedKeys ? ` ${b.unpricedKeys} moteur(s) sans tarif connu ne sont pas comptés.` : '';
  return `Estimation ${how}, au tarif moyen de tes moteurs.${unpriced} Les réactions à tes posts et les articles RSS ne sont pas inclus.`;
}

function fineTuning(prefs) {
  if (!prefs) return '';
  return `<details class="fine-tuning">
      <summary>Réglages fins</summary>
      <div class="fine-grid">
        ${FINE.map(
          ([k, label, steps, help]) => `<div class="field">
            <span id="fine-${k}">${label}</span>
            <div class="segmented" role="group" aria-labelledby="fine-${k}" data-fine="${k}">
              ${steps.map((s, i) => `<button type="button" data-v="${i}" aria-pressed="${prefs[k] === i}">${s}</button>`).join('')}
            </div>
            <small>${help}</small>
          </div>`
        ).join('')}
      </div>
    </details>`;
}

/** Aperçu miniature : il porte son propre data-theme, donc ses vraies couleurs. */
const themePreview = (id, scheme) =>
  `<span class="theme-preview" data-theme="${id}" data-scheme="${scheme}" aria-hidden="true">
    <span class="tp-me"></span>
    <span class="tp-sheet"><span class="tp-line"></span><span class="tp-line short"></span><span class="tp-row"><span class="tp-link"></span><span class="tp-btn"></span></span></span>
  </span>`;

function appearanceSection() {
  const a = appearance();
  const scheme = schemeOf(a.mode);
  return `<section class="section appearance" data-appearance>
      <h2>Apparence</h2>
      <div class="field">
        <span id="theme-label">Thème</span>
        <div class="themes" role="radiogroup" aria-labelledby="theme-label">
          ${THEMES.map(
            (t) => `<div class="theme"><input type="radio" name="theme" id="theme-${t.id}" value="${t.id}" ${a.theme === t.id ? 'checked' : ''}>
              <label for="theme-${t.id}">${themePreview(t.id, scheme)}<span class="theme-name">${t.name}<small>${t.hint}</small></span></label></div>`
          ).join('')}
        </div>
      </div>
      <div class="field">
        <span>Mode</span>
        <div class="segmented" role="group" aria-label="Mode clair ou sombre" data-mode>
          ${MODES.map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${a.mode === v}">${l}</button>`).join('')}
        </div>
        <small class="note">Auto suit le réglage clair ou sombre de ton appareil.</small>
      </div>
      <div class="field">
        <span>Couleur d’action</span>
        <div class="accent-row" data-accents>
          <button type="button" class="accent-auto" data-accent="" aria-pressed="${!a.accent}">Celle du thème</button>
          ${ACCENTS.map(([c, n]) => `<button type="button" data-accent="${c}" style="--sw:${c}" aria-label="${n}" title="${n}" aria-pressed="${a.accent === c}"></button>`).join('')}
          <label class="color-pick${a.accent && !ACCENTS.some(([c]) => c === a.accent) ? ' on' : ''}" title="Autre couleur">
            <input type="color" value="${a.accent || '#e0336b'}" aria-label="Choisir une autre couleur" data-accent-custom>
          </label>
        </div>
        <small class="note">Boutons, j’aime, badges et alertes. Le reste du thème ne change pas.</small>
      </div>
      <div class="field" data-colors>
        <span id="colors-label">Couleurs du thème</span>
        <div class="color-grid" role="group" aria-labelledby="colors-label">
          ${COLORS.map(([k, l]) => `<label class="color-field"><input type="color" data-color="${k}" aria-label="${l}"><span>${l}</span></label>`).join('')}
          <button type="button" class="btn btn-quiet" data-colors-reset>Rétablir</button>
        </div>
        <small class="note" data-colors-note></small>
        <ul class="legibility" data-legibility aria-live="polite"></ul>
      </div>
    </section>`;
}

/** Le thème actif, en #rrggbb, pour les sélecteurs de couleur (réglage manuel ou valeur du thème). */
function syncColors(root) {
  const a = appearance();
  const scheme = schemeOf(a.mode);
  const custom = customColors(a, scheme);
  const pal = currentPalette();
  $$('[data-color]', root).forEach((input) => {
    const k = input.dataset.color;
    if (/^#[0-9a-f]{6}$/.test(pal[k])) input.value = pal[k];
    input.closest('.color-field').classList.toggle('on', !!custom[k]);
  });
  $('[data-colors-reset]', root).hidden = !Object.keys(custom).length;
  $('[data-colors-note]', root).textContent = `Réglages du mode ${scheme === 'dark' ? 'sombre' : 'clair'} : l’autre mode garde les siens.`;
  // Lisibilité : on prévient quand une combinaison passe sous les seuils de contraste WCAG.
  const bad = paletteReport().filter((r) => !r.ok);
  $('[data-legibility]', root).innerHTML = bad
    .map((r) => `<li><strong>${r.label}</strong> : contraste ${r.ratio.toFixed(1).replace('.', ',')} pour 1, il en faut au moins ${String(r.min).replace('.', ',')}. Le texte risque d’être difficile à lire.</li>`)
    .join('');
}

function mountAppearance(root) {
  let saveTimer = null;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      if (!state.me) return;
      try {
        state.me = await api.put('/settings/appearance', appearance());
      } catch (err) {
        toastError(err);
      }
    }, 400);
  };
  const refreshUI = () => {
    const a = appearance();
    const scheme = schemeOf(a.mode);
    $$('.theme-preview', root).forEach((p) => (p.dataset.scheme = scheme));
    $$('[data-mode] button', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === a.mode)));
    $$('[data-accent]', root).forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.accent || null) === a.accent)));
    $('.color-pick', root).classList.toggle('on', !!a.accent && !ACCENTS.some(([c]) => c === a.accent));
    syncColors(root);
  };
  const update = (patch) => {
    applyAppearance({ ...appearance(), ...patch });
    refreshUI();
    save();
  };
  const setColor = (key, value) => {
    const a = appearance();
    const scheme = schemeOf(a.mode);
    const mine = { ...(a.colors?.[scheme] || {}) };
    if (value) mine[key] = value;
    else delete mine[key];
    const colors = { ...a.colors, [scheme]: mine };
    if (!Object.keys(mine).length) delete colors[scheme];
    update({ colors });
  };
  syncColors(root);
  document.addEventListener('appearance', refreshUI);
  $$('[data-color]', root).forEach((input) => input.addEventListener('input', () => setColor(input.dataset.color, input.value.toLowerCase())));
  $('[data-colors-reset]', root).addEventListener('click', () => {
    const a = appearance();
    const colors = { ...a.colors };
    delete colors[schemeOf(a.mode)];
    update({ colors });
  });
  root.addEventListener('change', (e) => {
    if (e.target.name === 'theme') update({ theme: e.target.value });
  });
  $('[data-mode]', root).addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (b) update({ mode: b.dataset.v });
  });
  $('[data-accents]', root).addEventListener('click', (e) => {
    const b = e.target.closest('button[data-accent]');
    if (b) update({ accent: b.dataset.accent || null });
  });
  $('[data-accent-custom]', root).addEventListener('input', (e) => update({ accent: e.target.value.toLowerCase() }));
  return () => document.removeEventListener('appearance', refreshUI);
}

// ---------------------------------------------------------------- photo de profil

const AVATAR_SIDE = 768; // le serveur garde 256 px : on réduit avant l'envoi pour ménager la connexion
const AVATAR_SEND_MAX = 4 * 1024 * 1024;

/** Réduit l'image dans le navigateur. Si elle ne s'y décode pas, le fichier part tel quel : le serveur tranchera. */
async function shrinkImage(file) {
  if (typeof createImageBitmap !== 'function') return file;
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return file;
  }
  const scale = Math.min(1, AVATAR_SIDE / Math.min(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  return blob && blob.size < file.size ? blob : file;
}

/** La photo vient de changer : l'avatar du menu et l'aperçu suivent sans recharger la page. */
function refreshAvatars(view) {
  const u = state.me.user;
  $('[data-avatar-preview]', view).innerHTML = avatar(u, 72, { halo: true });
  const rail = $('.rail-me .avatar');
  if (rail) rail.innerHTML = avatarInner(u);
  $('[data-avatar-clear]', view).hidden = !u.avatar;
}

function bindAvatarEditor(view) {
  const box = $('[data-avatar-edit]', view);
  const input = $('[data-avatar-file]', box);
  const clear = $('[data-avatar-clear]', box);
  const busy = (on) => {
    box.setAttribute('aria-busy', String(on));
    input.disabled = clear.disabled = on;
  };
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) return toastError('Choisis une image.');
    busy(true);
    try {
      const blob = await shrinkImage(file);
      if (blob.size > AVATAR_SEND_MAX) throw new Error('Cette image est trop lourde (4 Mo au plus).');
      state.me = await api.upload('/settings/avatar', blob);
      refreshAvatars(view);
      toast('Photo de profil mise à jour');
    } catch (err) {
      toastError(err);
    } finally {
      busy(false);
    }
  });
  clear.addEventListener('click', async () => {
    busy(true);
    try {
      state.me = await api.del('/settings/avatar');
      refreshAvatars(view);
      toast('Photo retirée : ton avatar dessiné revient.');
    } catch (err) {
      toastError(err);
    } finally {
      busy(false);
    }
  });
}

/** Les membres et toi : réglage « envers moi », évolution des relations, et les relations qui sortent de l'ordinaire. */
function mountRelations(view) {
  const box = $('[data-relations]', view);
  const list = $('[data-relations-list]', box);
  const save = async (body) => {
    try {
      state.me = await api.put('/settings/profile', body);
      toast('Réglage enregistré');
      loadList();
    } catch (err) {
      toastError(err);
    }
  };
  $('[data-echo-self]', box).addEventListener('change', (e) => save({ echoSelf: e.target.value === '' ? null : Number(e.target.value) }));
  $('[data-drift]', box).addEventListener('change', (e) => save({ relationDrift: e.target.checked }));
  $('[data-allow-hostile]', box)?.addEventListener('change', async (e) => {
    await save({ allowHostile: e.target.checked });
    if (view.isConnected) go('#/reglages');
  });
  async function loadList() {
    try {
      const { relations } = await api.get('/relations');
      list.innerHTML = relations.length
        ? `<h3 class="relations-title">Tes relations particulières</h3><ul class="relations-list">${relations
            .map(
              ({ persona: p, relation: r }) => `<li>${avatar(p, 32)}<a class="who" href="#/@${esc(p.handle)}"><b>${esc(p.name)}</b><small>${relationLevel(r.echo)[1]} : ${relationWhy(r)}</small></a>
              <button class="btn btn-ghost btn-small" type="button" data-reset="${esc(p.id)}">Repartir de zéro</button></li>`
            )
            .join('')}</ul>`
        : '';
    } catch {
      list.innerHTML = '';
    }
  }
  list.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-reset]');
    if (!b) return;
    b.disabled = true;
    try {
      await api.put(`/personas/${encodeURIComponent(b.dataset.reset)}/relation`, { reset: true });
      loadList();
    } catch (err) {
      b.disabled = false;
      toastError(err);
    }
  });
  loadList();
}

/** Avec quelles clés les membres IA répondent à cette personne, en ce moment. */
function engineStatus() {
  const { aiSource, instanceKeys, bubble } = state.me;
  const host = esc(bubble?.host?.name || '');
  if (aiSource === 'own') return bubble.isOwner ? 'Ta bulle écrit avec tes clés.' : `Les réactions à ce que tu fais sont écrites avec tes clés. Le reste de la bulle tourne sur celles de ${host}, ou de l’instance.`;
  if (aiSource === 'host') return `Pour l’instant, tout est écrit avec les clés de ${host}. Si tu ajoutes la tienne, elle servira aux réactions à ce que tu fais.`;
  if (aiSource === 'instance') return 'Pour l’instant, tu utilises les clés de l’instance. Si tu ajoutes la tienne, c’est elle qui servira.';
  return instanceKeys?.available && !instanceKeys.allowed ? 'Ton compte n’a pas accès aux clés de l’instance : ajoute la tienne pour que les membres IA te répondent.' : 'Aucune clé n’est disponible : ajoute la tienne pour que les membres IA te répondent.';
}

export async function render(view) {
  const u = state.me.user;
  const b = state.me.bubble;
  const owner = !!b?.isOwner;
  let est = owner ? await api.get('/settings/activity').catch(() => null) : null;
  view.innerHTML = `
    ${stageHead('Réglages')}
    <form class="section" data-profile>
      <h2>Ton profil</h2>
      <div class="avatar-edit" data-avatar-edit>
        <span data-avatar-preview>${avatar(u, 72, { halo: true })}</span>
        <div>
          <div class="actions-row">
            <label class="btn btn-quiet">Changer la photo<input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" data-avatar-file class="sr-only"></label>
            <button class="btn btn-ghost" type="button" data-avatar-clear ${u.avatar ? '' : 'hidden'}>Retirer</button>
          </div>
          <small class="note">JPEG, PNG, WebP, GIF ou AVIF. L’image est recadrée en carré et compressée ; ses métadonnées (lieu, appareil) sont effacées.</small>
        </div>
      </div>
      <div class="grid-2">
        <label class="field"><span>Pseudo</span><input class="input" name="name" value="${esc(u.name)}" maxlength="40" required></label>
        <label class="field"><span>Pour te mentionner</span><input class="input" value="@${esc(u.handle)}" disabled></label>
      </div>
      <label class="field"><span>Bio</span><textarea class="textarea" name="bio" maxlength="200" rows="2" placeholder="Ce qui te passionne, en une phrase.">${esc(u.bio)}</textarea><small>Les membres de ta bulle la lisent.</small></label>
      <div class="actions-row"><button class="btn btn-primary" type="submit">Enregistrer le profil</button></div>
    </form>

    ${appearanceSection()}

    <section class="section" data-relations>
      <h2>Les membres et toi</h2>
      <p class="lead">Ces réglages ne valent que pour toi. Quand un membre s’adresse à toi, il suit sa relation avec toi ; avec les autres, il garde son caractère.</p>
      <label class="field"><span>Envers toi, par défaut</span>
        <select class="select" data-echo-self>
          ${SELF_CHOICES.filter(([v]) => b?.hostileAllowed !== false || v === null || v > -2 || u.echoSelf === v).map(([v, l]) => `<option value="${v === null ? '' : v}"${(u.echoSelf ?? null) === v ? ' selected' : ''}>${l}</option>`).join('')}
        </select>
        <small>Sauf pour les membres dont tu as réglé la relation sur leur profil.</small>
      </label>
      <label class="check"><input type="checkbox" data-drift${u.relationDrift !== false ? ' checked' : ''}> <span>Leur attitude évolue selon la façon dont tu leur parles</span></label>
      <small class="note">${b?.hostileAllowed === false ? 'Parle-leur mal et ils deviennent plus durs avec toi, sans jamais t’insulter : l’hôte de la bulle n’autorise pas les membres hostiles.' : 'Parle-leur mal et ils finissent par devenir hostiles ; parle-leur avec gentillesse et ils s’adoucissent.'} Avec le temps, ils oublient.</small>
      ${
        owner
          ? `<label class="check"><input type="checkbox" data-allow-hostile${b?.hostileAllowed !== false ? ' checked' : ''}> <span>Autoriser les membres à devenir hostiles envers les humains de la bulle</span></label>
      <small class="note">Décoché, aucun membre n’insulte plus personne de ta bulle (toi compris), quels que soient les réglages de chacun : au pire, il contredit franchement.</small>`
          : ''
      }
      <div data-relations-list></div>
    </section>

    ${
      owner
        ? ''
        : `<section class="section">
      <h2>Ta bulle</h2>
      <p class="lead">Tu fais partie de <b>${esc(b.name)}</b>, la bulle de ${esc(b.host.name)}. L’écho et la verbosité se règlent de son côté. Ton fil, tes centres d’intérêt, tes notifications et tes lectures restent à toi.</p>
      <div class="actions-row"><a class="btn btn-quiet" href="#/proches">${icon.people}Voir les proches</a><a class="btn btn-ghost" href="#/moi">Régler mes centres d’intérêt</a></div>
    </section>`
    }
    <section class="section" ${owner ? '' : 'hidden'}>
      <h2>Ta bulle</h2>
      <div class="echo">
        <label class="field" for="echo"><span>Niveau d’écho : <span class="echo-now" data-echo-now></span></span></label>
        <input id="echo" type="range" min="-5" max="100" step="5" value="${u.echoLevel}" aria-describedby="echo-help">
        <div class="echo-ends"><span>Hostile</span><span>Fan-club</span></div>
        <small class="note" id="echo-help" data-echo-help></small>
        <small class="note">Chaque membre a son propre niveau : environ 80 % sont proches du curseur, les autres sont répartis sur le reste de l’échelle.</small>
      </div>
      <div class="field verbosity">
        <span>Verbosité de la bulle</span>
        <div class="segmented" role="group" aria-label="Verbosité de la bulle" data-activity>
          ${VERBOSITY.map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${u.activityLevel === v}"><span>${l}</span><small>${costTag(est, v)}</small></button>`).join('')}
        </div>
        <p class="verbosity-detail" data-verbosity-detail></p>
        <small class="note" data-verbosity-basis>${basisNote(est)}</small>
        <small class="note">Plus la bulle est bavarde, plus elle consomme de jetons. Pour une limite ferme, fixe un budget plus bas.</small>
      </div>
      ${fineTuning(est?.prefs)}
    </section>

    <section class="section" id="cles">
      <h2>Tes clés IA</h2>
      <p class="lead"><span data-engine-status>${engineStatus()}</span> Ta clé passe toujours en premier. Elle est chiffrée sur le serveur et jamais renvoyée à ton navigateur.</p>
      <div data-engines></div>
    </section>

    <section class="section">
      <h2>Budget</h2>
      <p class="lead">Un plafond de dépense pour ne jamais avoir de mauvaise surprise.</p>
      <div data-budget></div>
    </section>

    <section class="section">
      <h2>Consommation</h2>
      <div data-usage></div>
    </section>

    <section class="section" data-mail hidden>
      <h2>Notifications par e-mail</h2>
      <form data-mail-form>
        <label class="field" for="mail-mode"><span>Recevoir mes notifications par e-mail</span></label>
        <select class="select" id="mail-mode" name="mode" aria-describedby="mail-note">
          <option value="off">Non, seulement dans l’application</option>
          <option value="instant">Oui, dès qu’il y a du nouveau</option>
          <option value="daily">Oui, un résumé par jour</option>
          <option value="weekly">Oui, un résumé par semaine</option>
          <option value="monthly">Oui, un résumé par mois</option>
        </select>
        <small class="note" id="mail-note" data-mail-note></small>
        <div class="actions-row"><button class="btn btn-quiet" type="submit">Enregistrer</button></div>
      </form>
    </section>

    <section class="section">
      <h2>Tes données</h2>
      <p class="lead">${
        owner
          ? 'Emporte tout ce que contient ta bulle : profil, sources, filtres, articles reçus avec leur état (lu, enregistré), membres, posts et discussions de chacun. Un fichier JSON lisible ; tes clés API n’y figurent pas.'
          : 'Emporte ce qui est à toi : ton profil, tes centres d’intérêt, tes posts, tes commentaires et tes articles enregistrés. Un fichier JSON lisible.'
      }</p>
      <div class="actions-row">
        <a class="btn btn-quiet" href="api/settings/export" download>${icon.download}Exporter mes données</a>
        <a class="btn btn-quiet" href="api/feeds/opml" download>${icon.rss}Exporter mes sources (OPML)</a>
        <a class="btn btn-ghost" href="#/membres">${icon.people}Gérer les membres</a>
      </div>
    </section>

    <section class="section">
      <h2>Compte</h2>
      <p class="lead">Connecté·e en tant que ${esc(u.email)}.</p>
      <div class="actions-row">
        <button class="btn btn-quiet" type="button" data-logout>Se déconnecter</button>
        <button class="btn btn-quiet" type="button" data-logout-others>Déconnecter mes autres appareils</button>
        <button class="btn btn-quiet" type="button" data-password aria-expanded="false" aria-controls="change-password">Changer de mot de passe</button>
        <button class="btn btn-danger" type="button" data-delete aria-expanded="false" aria-controls="delete-account">Supprimer mon compte</button>
      </div>
      <form class="delete-account" id="change-password" data-password-form hidden>
        <label class="field">
          <span>Mot de passe actuel</span>
          <input class="input" type="password" name="current" autocomplete="current-password" required>
        </label>
        <label class="field">
          <span>Nouveau mot de passe (8 caractères minimum)</span>
          <input class="input" type="password" name="password" autocomplete="new-password" minlength="8" maxlength="256" required>
        </label>
        <p class="lead">Tes autres appareils seront déconnectés.</p>
        <p class="form-error" data-password-error role="alert"></p>
        <div class="actions-row">
          <button class="btn btn-primary" type="submit">Enregistrer</button>
          <button class="btn btn-ghost" type="button" data-password-cancel>Annuler</button>
        </div>
      </form>
      <form class="delete-account" id="delete-account" data-delete-form hidden>
        <p class="lead">${
          owner
            ? `Ton compte, ta bulle, tes posts, tes sources et tes clés API seront effacés. C’est définitif.${b.humans.length > 1 ? ' Tes proches garderont leur compte, avec chacun une bulle à lui, vide.' : ''}`
            : 'Ton compte, tes posts, tes commentaires et tes likes seront effacés. C’est définitif.'
        }</p>
        <label class="field">
          <span>Ton mot de passe, pour confirmer</span>
          <input class="input" type="password" name="password" autocomplete="current-password" required>
        </label>
        <p class="form-error" data-delete-error role="alert"></p>
        <div class="actions-row">
          <button class="btn btn-danger" type="submit">Supprimer définitivement</button>
          <button class="btn btn-ghost" type="button" data-delete-cancel>Annuler</button>
        </div>
      </form>
    </section>

    ${
      state.me.canConfigure
        ? `<section class="section">
      <h2>Administration de l’instance</h2>
      <p class="lead">${
        state.me.isInstanceAdmin
          ? 'Pilote en temps réel les paramètres globaux de l’instance, ses clés IA et les comptes qui peuvent s’en servir.'
          : 'Pilote en temps réel l’ensemble des paramètres globaux (apparence, contenus, fonctionnalités, règles métier, intégrations et performances) avec prévisualisation, historique et import/export JSON.'
      }</p>
      <div class="actions-row">
        <a class="btn btn-quiet" href="#/admin">${icon.filter}Ouvrir le panneau de configuration</a>
        ${state.me.isInstanceAdmin ? `<a class="btn btn-ghost" href="#/admin/ia">${icon.spark}Clés de l’instance</a><a class="btn btn-ghost" href="#/admin/comptes">${icon.people}Comptes</a>` : ''}
      </div>
    </section>`
        : ''
    }

    <section class="section">
      <h2>À propos</h2>
      <p class="lead">Comment fonctionne ta bulle, ce qui est envoyé à ton fournisseur d’IA, la licence et la version installée.</p>
      <div class="actions-row"><a class="btn btn-quiet" href="#/a-propos">Lire la page À propos</a></div>
    </section>`;

  const cleanupAppearance = mountAppearance($('[data-appearance]', view));

  const refreshUsage = mountUsage($('[data-usage]', view));
  const refreshBudget = mountBudget($('[data-budget]', view));
  // Un tarif corrigé change la dépense estimée, donc les jauges du budget.
  mountEngines($('[data-engines]', view), {
    optional: true,
    onChange: () => {
      $('[data-engine-status]', view).innerHTML = engineStatus();
      refreshUsage();
      refreshBudget();
    },
  }).catch((err) => toastError(err));

  bindAvatarEditor(view);

  $('[data-profile]', view).addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = e.target.querySelector('[type=submit]');
    submit.disabled = true;
    try {
      state.me = await api.put('/settings/profile', { name: e.target.name.value, bio: e.target.bio.value });
      $('.rail-me strong')?.replaceChildren(state.me.user.name);
      toast('Profil enregistré');
    } catch (err) {
      toastError(err);
    } finally {
      submit.disabled = false;
    }
  });

  // Notifications par e-mail : la section n'apparaît que si l'instance sait en envoyer (ou si la personne en reçoit déjà).
  const mailForm = $('[data-mail-form]', view);
  api
    .get('/settings/mail')
    .then((m) => {
      if (!m.available && m.mode === 'off') return;
      $('[data-mail]', view).hidden = false;
      mailForm.mode.value = m.mode;
      $('[data-mail-note]', view).textContent = `Les messages partent à ${m.email}. La première fois, un lien de confirmation t’est envoyé. Chaque e-mail permet aussi de se désinscrire.${m.available ? '' : ' L’envoi est actuellement suspendu sur cette instance.'}`;
    })
    .catch(() => {});
  mailForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = mailForm.querySelector('[type=submit]');
    submit.disabled = true;
    try {
      const r = await api.put('/settings/mail', { mode: mailForm.mode.value });
      if (r.pending) {
        mailForm.mode.value = r.mode;
        toast(`Un e-mail de confirmation vient de partir à ${esc(r.email)}. Ouvre son lien pour activer les notifications.`);
      } else toast('Enregistré');
    } catch (err) {
      toastError(err);
    } finally {
      submit.disabled = false;
    }
  });

  mountRelations(view);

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

  const showVerbosity = (v) => {
    $$('[data-activity] button', view).forEach((x) => {
      x.setAttribute('aria-pressed', String(Number(x.dataset.v) === v));
      x.querySelector('small').textContent = costTag(est, Number(x.dataset.v));
    });
    $('[data-verbosity-detail]', view).textContent = describeVerbosity(est, v);
    $('[data-verbosity-basis]', view).textContent = basisNote(est);
  };
  showVerbosity(u.activityLevel);
  // Le serveur renvoie les estimations recalculées : les coûts affichés suivent chaque réglage.
  const saveActivity = async (body) => {
    try {
      const next = await api.put('/settings/activity', body);
      est = next;
      state.me.user.activityLevel = next.level;
      showVerbosity(next.level);
      return true;
    } catch (err) {
      toastError(err);
      return false;
    }
  };
  $('[data-activity]', view).addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    const v = Number(b.dataset.v);
    showVerbosity(v);
    saveActivity({ level: v });
  });
  view.querySelectorAll('[data-fine]').forEach((group) =>
    group.addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b || b.getAttribute('aria-pressed') === 'true') return;
      const before = group.querySelector('[aria-pressed="true"]');
      const press = (el) => group.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === el)));
      press(b);
      if (!(await saveActivity({ verbosity: { [group.dataset.fine]: Number(b.dataset.v) } }))) press(before);
    })
  );

  $('[data-logout]', view).addEventListener('click', async () => {
    await api.post('/auth/logout').catch(() => {});
    signedOut();
  });
  $('[data-logout-others]', view).addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const { revoked } = await api.post('/settings/sessions/revoke-others');
      toast(revoked ? `${revoked} autre${revoked > 1 ? 's' : ''} session${revoked > 1 ? 's' : ''} fermée${revoked > 1 ? 's' : ''}.` : 'Aucune autre session ouverte.');
    } catch (err) {
      toastError(err);
    } finally {
      btn.disabled = false;
    }
  });

  const pwBtn = $('[data-password]', view);
  const pwForm = $('[data-password-form]', view);
  const pwError = $('[data-password-error]', pwForm);
  const togglePassword = (open) => {
    pwForm.hidden = !open;
    pwBtn.setAttribute('aria-expanded', String(open));
    pwError.textContent = '';
    pwForm.reset();
    if (open) pwForm.current.focus();
  };
  pwBtn.addEventListener('click', () => togglePassword(pwForm.hidden));
  $('[data-password-cancel]', pwForm).addEventListener('click', () => togglePassword(false));
  pwForm.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      togglePassword(false);
      pwBtn.focus();
    }
  });
  pwForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = pwForm.querySelector('[type=submit]');
    submit.disabled = true;
    pwError.textContent = '';
    try {
      await api.put('/settings/password', { current: pwForm.current.value, password: pwForm.password.value });
      togglePassword(false);
      toast('Mot de passe changé. Tes autres appareils sont déconnectés.');
    } catch (err) {
      pwError.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });

  // Suppression du compte : le mot de passe est redemandé (une session volée ou un ordinateur
  // laissé ouvert ne suffit pas à tout effacer).
  const delBtn = $('[data-delete]', view);
  const delForm = $('[data-delete-form]', view);
  const delError = $('[data-delete-error]', delForm);
  const toggleDelete = (open) => {
    delForm.hidden = !open;
    delBtn.setAttribute('aria-expanded', String(open));
    delError.textContent = '';
    delForm.reset();
    if (open) delForm.password.focus();
  };
  delBtn.addEventListener('click', () => toggleDelete(delForm.hidden));
  $('[data-delete-cancel]', delForm).addEventListener('click', () => toggleDelete(false));
  delForm.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      toggleDelete(false);
      delBtn.focus();
    }
  });
  delForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = delForm.querySelector('[type=submit]');
    submit.disabled = true;
    delError.textContent = '';
    try {
      await api.del('/settings/account', { password: delForm.password.value });
      signedOut();
    } catch (err) {
      delError.textContent = err.message;
      delForm.password.select();
    } finally {
      submit.disabled = false;
    }
  });
  return cleanupAppearance;
}
