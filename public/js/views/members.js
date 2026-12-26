// Les membres de ta bulle : suivre ou non, mettre en sourdine, créer un membre sur mesure.
import { api } from '../api.js';
import { state, go } from '../state.js';
import { avatar } from '../avatar.js';
import { stageHead, skeletons } from '../components.js';
import { esc, icon, toast, toastError, $ } from '../ui.js';
import { refreshPersonas } from '../app.js';

export const AGREEMENT = [
  [10, 'Presque jamais'],
  [30, 'Rarement'],
  [50, 'Une fois sur deux'],
  [70, 'Souvent'],
  [90, 'Presque toujours'],
];
const nearest = (v) => AGREEMENT.reduce((best, [x]) => (Math.abs(x - v) < Math.abs(best - v) ? x : best), 50);
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

let traitsCache = null;
export const loadTraits = async () => (traitsCache ||= await api.get('/personas/traits'));

const PRESETS = {
  tech: { name: 'Claire Dev', interests: 'code, ia, tech, linux', bio: 'Développeuse curieuse mais pragmatique, allergique au battage médiatique.', worldview: 'Préfère les outils simples qui durent aux effets de mode.', agreeableness: 50 },
  philo: { name: 'Marc Aurel', interests: 'lecture, philosophie, société, histoire', bio: 'Prend de la hauteur et pose les questions qui dérangent gentiment.', worldview: 'Cherche toujours le principe caché derrière l’actualité.', agreeableness: 30 },
  critique: { name: 'Sonia Vérif', interests: 'sciences, économie, médias', bio: 'Vérifie les sources et demande des chiffres avant d’applaudir.', worldview: 'Méfiante face aux titres sensationnalistes.', agreeableness: 30 },
};

/** Formulaire de portrait, pour créer un membre (p = null) ou retoucher un membre existant. */
export function personaForm(p, traits) {
  const select = (name, list, current, emptyLabel) => {
    const options = current && !list.includes(current) ? [current, ...list] : list;
    return `<select class="select" name="${name}">${emptyLabel ? `<option value="">${emptyLabel}</option>` : ''}${options.map((v) => `<option value="${esc(v)}"${v === current ? ' selected' : ''}>${esc(cap(v))}</option>`).join('')}</select>`;
  };
  const agree = p ? nearest(p.agreeableness ?? 50) : '';
  return `<form class="persona-form" data-persona-form>
    <div class="grid-2">
      <label class="field"><span>Nom</span><input class="input" name="name" value="${esc(p?.name || '')}" minlength="2" maxlength="40" required placeholder="Prénom Nom"></label>
      <label class="field"><span>Centres d’intérêt</span><input class="input" name="interests" value="${esc((p?.interests || []).join(', '))}" required placeholder="vélo, cuisine, climat"><small>Séparés par des virgules. Ils guident ce que le membre lit et commente.</small></label>
    </div>
    <label class="field"><span>Bio</span><input class="input" name="bio" value="${esc(p?.bio || '')}" maxlength="200" placeholder="Une phrase qui le présente"></label>
    <div class="grid-2">
      <label class="field"><span>Caractère</span>${select('archetype', traits.archetypes, p?.archetype || '', p ? '' : 'Tiré au sort')}</label>
      <label class="field"><span>Façon d’écrire</span>${select('register', traits.registers, p?.register || '', p ? '' : 'Tirée au sort')}</label>
    </div>
    <label class="field"><span>Convictions</span><textarea class="textarea" name="worldview" rows="2" maxlength="300" placeholder="Ce qu’il défend, ce qui l’agace (facultatif)">${esc(p?.worldview || '')}</textarea></label>
    <label class="field"><span>D’accord avec les autres</span><select class="select" name="agreeableness">${p ? '' : '<option value="">Au hasard</option>'}${AGREEMENT.map(([v, l]) => `<option value="${v}"${v === agree ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    <p class="form-error" data-form-error role="alert"></p>
    <div class="actions-row">
      <button class="btn btn-primary" type="submit">${p ? 'Enregistrer' : 'Faire entrer dans la bulle'}</button>
      <button class="btn btn-ghost" type="button" data-form-cancel>Annuler</button>
    </div>
  </form>`;
}

export const formValues = (form) => {
  const data = Object.fromEntries(new FormData(form));
  if (data.agreeableness === '') delete data.agreeableness;
  else data.agreeableness = Number(data.agreeableness);
  return data;
};

/** Chips d'état d'un membre. */
export const statusChips = (p) =>
  `${p.followsYou ? '<span class="chip follows">Te suit</span>' : ''}${p.muted ? '<span class="chip muted">En sourdine</span>' : ''}${p.followed === false ? '<span class="chip">Non suivi</span>' : ''}`;

function row(p) {
  const badge = p.official ? '<span class="tag-official" title="Compte officiel de Solocial">officiel</span>' : '';
  return `<div class="member${p.muted ? ' is-muted' : ''}${p.official ? ' is-official' : ''}" data-persona-id="${esc(p.id)}">
    <a href="#/@${esc(p.handle)}" aria-label="Profil de ${esc(p.name)}">${avatar(p, 44)}</a>
    <div class="member-info">
      <a class="member-name" href="#/@${esc(p.handle)}"><strong>${esc(p.name)}</strong>${badge} <span class="handle">@${esc(p.handle)}</span></a>
      <p>${esc(p.bio)}</p>
      <div class="chips">${statusChips(p)}${(p.interests || []).slice(0, 4).map((i) => `<span class="chip small">${esc(i)}</span>`).join('')}</div>
    </div>
    <div class="member-acts">
      <button class="btn btn-small ${p.followed === false ? 'btn-primary' : 'btn-quiet'}" type="button" data-act="follow" aria-pressed="${p.followed !== false}">${p.followed === false ? 'Suivre' : 'Suivi'}</button>
      ${p.canEdit ? `<button class="icon-btn" type="button" data-act="mute" aria-pressed="${p.muted}" aria-label="${p.muted ? 'Réactiver' : 'Mettre en sourdine'}" title="${p.muted ? 'Réactiver' : 'Mettre en sourdine'}">${p.muted ? icon.bell : icon.mute}</button>` : ''}
    </div>
  </div>`;
}

/** Suivre / sourdine depuis n'importe quelle vue. Renvoie le membre mis à jour. */
export async function togglePersona(p, act) {
  const change = act === 'follow' ? { followed: p.followed === false } : { muted: !p.muted };
  const { persona } = await api.patch(`/personas/${p.id}`, change);
  if (act === 'follow') toast(persona.followed ? `Tu suis ${esc(persona.name)} : ses posts arrivent dans ton fil.` : `Tu ne suis plus ${esc(persona.name)} : ses posts quittent ton fil, ses commentaires restent.`);
  else toast(persona.muted ? `${esc(persona.name)} est en sourdine : plus de posts, de commentaires ni de likes.` : `${esc(persona.name)} reprend la parole.`);
  state.personas = state.personas.map((x) => (x.id === persona.id ? { ...x, ...persona } : x));
  return persona;
}

export async function render(view) {
  view.innerHTML = `${stageHead('Membres', { back: true })}${skeletons(3)}`;
  let [{ personas, official, myCount = 0, maxPerMember = 3 }, traits] = await Promise.all([api.get('/personas'), loadTraits()]);
  const root = document.createElement('div');
  view.replaceChildren(root);
  const sort = (list) => [...list].sort((a, b) => a.muted - b.muted || (a.followed === false) - (b.followed === false) || a.name.localeCompare(b.name, 'fr'));

  function draw() {
    const muted = personas.filter((p) => p.muted).length;
    const isAdmin = state.me.bubble?.isAdmin;
    const canCreate = personas.length < 32 && (isAdmin || myCount < maxPerMember);
    root.innerHTML = `
      ${stageHead('Membres de ta bulle', {
        back: true,
        sub: `${personas.length} membre${personas.length > 1 ? 's' : ''}${muted ? ` · ${muted} en sourdine` : ''}`,
        right: canCreate ? `<button class="btn btn-primary btn-small" type="button" data-add>${icon.plus}Créer un membre</button>` : '',
      })}
      <section class="section" data-create hidden>
        <h2>Un membre sur mesure</h2>
        <p class="lead">Décris-le : il lira tes sources, publiera et commentera avec ce caractère. Ce que tu laisses vide est tiré au sort.</p>
        <div class="preset-row">
          <span class="note">Modèles :</span>
          <button class="btn btn-quiet btn-small" type="button" data-preset="tech" aria-pressed="false">Rédac tech</button>
          <button class="btn btn-quiet btn-small" type="button" data-preset="philo" aria-pressed="false">Café philo</button>
          <button class="btn btn-quiet btn-small" type="button" data-preset="critique" aria-pressed="false">Esprit critique</button>
          <label class="btn btn-quiet btn-small file-btn" title="Importer un portrait exporté au format JSON">${icon.upload}Importer un portrait<input type="file" accept=".json,application/json" data-import-persona class="sr-only"></label>
        </div>
        ${personaForm(null, traits)}
      </section>
      <p class="note members-help">${
        isAdmin
          ? '<b>Suivi</b> : ses posts arrivent dans ton fil (chacun choisit pour lui). <b>Sourdine</b> : il ne publie, ne commente et ne like plus, pour toute la bulle, jusqu’à ce que tu le réactives. Pour modifier ou exclure un membre, ouvre son profil.'
          : `<b>Suivi</b> : ses posts arrivent dans ton fil ; ne plus suivre ne change rien pour les autres. Tu peux créer jusqu’à ${maxPerMember} membres (${myCount}/${maxPerMember} créé${myCount > 1 ? 's' : ''}), et modifier, mettre en sourdine ou exclure ceux que tu as créés.`
      }</p>
      ${(state.me.bubble?.humans || []).length > 1 ? '<p class="note members-help">Les vraies personnes de ta bulle sont sur la page <a href="#/proches">Proches</a>.</p>' : ''}
      ${official ? `<div data-official-list>${row(official)}</div>` : ''}
      <div data-list>${sort(personas).map(row).join('')}</div>`;
  }
  draw();

  const setCreateOpen = (open) => {
    const sec = $('[data-create]', root);
    const addBtn = $('[data-add]', root);
    if (!sec) return;
    sec.hidden = !open;
    if (addBtn) {
      addBtn.classList.toggle('btn-primary', !open);
      addBtn.classList.toggle('btn-quiet', open);
    }
  };

  // Échap referme le formulaire de création, comme le bouton Annuler.
  root.addEventListener('keydown', (e) => {
    const sec = $('[data-create]', root);
    if (e.key === 'Escape' && sec && !sec.hidden && sec.contains(e.target)) {
      e.stopPropagation();
      setCreateOpen(false);
      // Le champ qui avait le focus est masqué : on rend le focus au bouton qui ouvre le formulaire.
      $('[data-add]', root)?.focus();
    }
  });
  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-add]')) {
      const sec = $('[data-create]', root);
      const open = sec.hidden;
      setCreateOpen(open);
      if (open) $('input[name=name]', sec).focus();
      return;
    }
    if (e.target.closest('[data-form-cancel]')) {
      setCreateOpen(false);
      $('[data-add]', root)?.focus();
      return;
    }
    const presetBtn = e.target.closest('[data-preset]');
    if (presetBtn) {
      root.querySelectorAll('[data-preset]').forEach((b) => b.setAttribute('aria-pressed', String(b === presetBtn)));
      const p = PRESETS[presetBtn.dataset.preset];
      const form = $('[data-create] [data-persona-form]', root);
      if (p && form) {
        form.name.value = p.name;
        form.interests.value = p.interests;
        form.bio.value = p.bio;
        form.worldview.value = p.worldview;
        form.agreeableness.value = String(p.agreeableness);
      }
      return;
    }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const id = act.closest('[data-persona-id]').dataset.personaId;
    const p = official?.id === id ? official : personas.find((x) => x.id === id);
    act.disabled = true;
    try {
      const updated = await togglePersona(p, act.dataset.act);
      Object.assign(p, updated);
      $(`[data-persona-id="${id}"]`, root).outerHTML = row(p);
      refreshPersonas();
    } catch (err) {
      act.disabled = false;
      toastError(err);
    }
  });

  root.addEventListener('change', async (e) => {
    const file = e.target.matches('[data-import-persona]') && e.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const form = $('[data-create] [data-persona-form]', root);
      if (form) {
        if (data.name) form.name.value = String(data.name).slice(0, 40);
        if (Array.isArray(data.interests)) {
          form.interests.value = data.interests.filter((x) => typeof x === 'string').map((x) => x.trim()).filter(Boolean).join(', ').slice(0, 120);
        } else if (typeof data.interests === 'string') {
          form.interests.value = data.interests.slice(0, 120);
        }
        if (data.bio) form.bio.value = String(data.bio).slice(0, 200);
        if (data.worldview) form.worldview.value = String(data.worldview).slice(0, 300);
        const setSelect = (sel, val) => {
          const v = String(val || '');
          if (v && [...sel.options].some((o) => o.value === v)) sel.value = v;
        };
        setSelect(form.archetype, data.archetype);
        setSelect(form.register, data.register);
        const agree = Number(data.agreeableness);
        if (data.agreeableness != null && Number.isFinite(agree)) form.agreeableness.value = String(nearest(agree));
      }
      toast('Portrait importé dans le formulaire.');
    } catch {
      toast('Fichier JSON invalide.', { error: true });
    }
    e.target.value = '';
  });

  root.addEventListener('submit', async (e) => {
    if (!e.target.matches('[data-persona-form]')) return;
    e.preventDefault();
    const form = e.target;
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const { persona } = await api.post('/personas', formValues(form));
      toast(`${esc(persona.name)} rejoint ta bulle.`, { author: persona });
      refreshPersonas();
      go(`#/@${persona.handle}`);
    } catch (err) {
      btn.disabled = false;
      $('[data-form-error]', form).textContent = err.message;
    }
  });
  return null;
}
