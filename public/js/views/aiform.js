// Moteurs IA : plusieurs fournisseurs et modèles, chaque membre de la bulle écrit avec l'un d'eux.
// Partagé par l'accueil, les réglages (clés personnelles) et l'administration (clés de l'instance).
import { api } from '../api.js';
import { state } from '../state.js';
import { esc, icon, toast, toastError, $, $$ } from '../ui.js';

const DESCRIPTIONS = {
  demo: 'Sans clé. Des textes simples générés sur le serveur, pour essayer.',
  openai: 'Modèles GPT. Payant à l’usage.',
  anthropic: 'Modèles Claude. Payant à l’usage.',
  gemini: 'Modèles Gemini. Niveau gratuit limité.',
  xai: 'Modèles Grok. Payant à l’usage.',
  openai_compatible: 'Mistral, OpenRouter, Ollama… via une URL compatible OpenAI.',
};

const ext = (href, text) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;

// Marche à suivre pour obtenir une clé, fournisseur par fournisseur.
const KEY_HELP = {
  demo: {
    steps: ['Rien à faire : choisis ce mode et valide. Les textes sont générés sur le serveur, sans IA et sans frais.'],
    note: 'Pratique pour découvrir Solocial. Les membres restent assez répétitifs : ajoute un vrai moteur dès que tu veux des voix crédibles.',
  },
  openai: {
    steps: [
      `Connecte-toi (ou crée un compte) sur ${ext('https://platform.openai.com', 'platform.openai.com')}.`,
      `Dans ${ext('https://platform.openai.com/settings/organization/billing/overview', 'Billing')}, ajoute un moyen de paiement et quelques dollars de crédit : sans crédit, l’API refuse les requêtes.`,
      `Ouvre ${ext('https://platform.openai.com/api-keys', 'API keys')}, clique sur <b>Create new secret key</b> et donne-lui un nom (« Solocial »).`,
      'Copie la clé tout de suite (elle commence par <code>sk-</code>) : OpenAI ne la réaffiche plus ensuite.',
    ],
    note: 'Un abonnement ChatGPT Plus ou Pro ne donne pas accès à l’API : la facturation est séparée.',
  },
  anthropic: {
    steps: [
      `Connecte-toi (ou crée un compte) sur la ${ext('https://console.anthropic.com', 'console Anthropic')}.`,
      `Dans ${ext('https://console.anthropic.com/settings/billing', 'Billing')}, achète un peu de crédit (5 $ suffisent largement pour commencer).`,
      `Ouvre ${ext('https://console.anthropic.com/settings/keys', 'API keys')} et clique sur <b>Create Key</b>.`,
      'Copie la clé (elle commence par <code>sk-ant-</code>) : elle n’est affichée qu’une fois.',
    ],
    note: 'Un abonnement Claude Pro ou Max ne donne pas accès à l’API : la facturation est séparée.',
  },
  gemini: {
    steps: [
      `Ouvre ${ext('https://aistudio.google.com/apikey', 'Google AI Studio')} avec ton compte Google et accepte les conditions.`,
      'Clique sur <b>Create API key</b>, puis choisis un projet Google Cloud (ou laisse AI Studio en créer un).',
      'Copie la clé (elle commence par <code>AIza</code>).',
    ],
    note: 'Gemini propose un niveau gratuit, limité en nombre de requêtes par minute et par jour. Sur ce niveau, Google peut utiliser les échanges pour améliorer ses modèles. Active la facturation du projet pour lever les limites.',
  },
  xai: {
    steps: [
      `Connecte-toi (ou crée un compte) sur la ${ext('https://console.x.ai', 'console xAI')}.`,
      'Dans la facturation de ton équipe, ajoute du crédit : sans crédit, l’API refuse les requêtes.',
      'Ouvre la page des clés API et crée une clé, avec un nom qui te parle (« Solocial »).',
      'Copie-la tout de suite (elle commence par <code>xai-</code>).',
    ],
    note: 'Un abonnement à Grok ou à X ne donne pas accès à l’API : la facturation est séparée.',
  },
  openai_compatible: {
    steps: [
      `<b>Mistral</b> : crée une clé dans ${ext('https://console.mistral.ai/api-keys', 'console.mistral.ai')} (rubrique API Keys). URL de base : <code>https://api.mistral.ai/v1</code>.`,
      `<b>OpenRouter</b> : crée une clé sur ${ext('https://openrouter.ai/settings/keys', 'openrouter.ai')} et ajoute du crédit. URL de base : <code>https://openrouter.ai/api/v1</code>. Le modèle s’écrit avec son fournisseur, par exemple <code>mistralai/mistral-small</code>.`,
      `<b>Infomaniak</b>, hébergé en Suisse : dans le ${ext('https://manager.infomaniak.com', 'Manager')}, crée un jeton API de portée <code>ai-tools</code>. URL de base : <code>https://api.infomaniak.com/2/ai/IDENTIFIANT/openai/v1</code>, avec l’identifiant de ton produit AI Tools.`,
      `<b>Ollama</b>, sur ta machine : pas de clé. URL de base : <code>http://localhost:11434/v1</code>, et le nom d’un modèle installé (<code>ollama list</code>).`,
    ],
    note: 'Pour Ollama ou tout serveur du réseau local, l’instance Solocial doit autoriser ces adresses (variable ALLOW_PRIVATE_URLS=true). Sinon la connexion est refusée.',
  },
};

function keyHelp(provider, { open = true } = {}) {
  const h = KEY_HELP[provider];
  if (!h) return '';
  const title = provider === 'demo' ? 'Comment ça marche ?' : provider === 'openai_compatible' ? 'Où trouver l’adresse et la clé ?' : 'Comment obtenir ta clé ?';
  return `<details class="key-help"${open ? ' open' : ''}>
      <summary>${title}</summary>
      <ol>${h.steps.map((s) => `<li>${s}</li>`).join('')}</ol>
      ${h.note ? `<p class="note">${h.note}</p>` : ''}
    </details>`;
}

async function providers() {
  if (!state.providers) state.providers = await api.get('/settings/providers');
  return state.providers;
}

/** Clés personnelles : celles de Réglages. */
const PERSONAL = {
  base: '/settings/ai',
  instance: false,
  keys: () => state.me.ownKeys || [],
  apply: (me) => (state.me = me),
  reload: async () => (state.me = await api.get('/auth/me')),
  // La dernière clé ne se retire que si quelque chose d'autre peut faire parler la bulle.
  canRemove: (total) => total > 1 || !state.me.bubble?.isOwner || (state.me.instanceKeys?.allowed && state.me.instanceKeys?.available),
};

/** Clés de l'instance : celles d'Admin. Leur état peut changer celui de l'administrateur, qu'on relit donc aussi. */
export async function instanceScope() {
  let keys = (await api.get('/admin/instance/ai/keys')).keys;
  const refreshMe = async () => (state.me = await api.get('/auth/me'));
  return {
    base: '/admin/instance/ai',
    instance: true,
    keys: () => keys,
    apply: (r) => {
      keys = r.keys;
      return refreshMe().catch(() => {});
    },
    reload: async () => (keys = (await api.get('/admin/instance/ai/keys')).keys),
    canRemove: () => true,
  };
}

/** Formulaire d'ajout (key = null) ou de modification d'un moteur. */
function engineForm(key, provs, scope) {
  const editing = !!key;
  const current = key || { provider: scope.keys().length ? 'openai' : 'anthropic', model: '' };
  return `<form class="engine-form" data-engine-form ${editing ? `data-id="${key.id}"` : ''} novalidate>
    ${
      editing
        ? ''
        : `<div class="providers" role="radiogroup" aria-label="Fournisseur d'IA">
        ${Object.entries(provs)
          .map(
            ([k, p]) => `<div class="provider">
              <input type="radio" name="provider" id="pv-${k}" value="${k}" ${current.provider === k ? 'checked' : ''}>
              <label for="pv-${k}"><b>${esc(p.label)}</b><span>${DESCRIPTIONS[k] || ''}</span></label>
            </div>`
          )
          .join('')}
      </div>`
    }
    <div data-key-help>${editing && key.provider !== 'demo' ? keyHelp(key.provider, { open: false }) : ''}</div>
    <label class="field" data-base-url><span>URL de base</span>
      <input class="input" type="url" name="baseUrl" placeholder="https://api.mistral.ai/v1" value="${esc(current.baseUrl || '')}" autocomplete="off" spellcheck="false">
      <small>Adresse du serveur qui répond comme OpenAI (Mistral, Ollama, LM Studio…), généralement terminée par /v1.</small>
    </label>
    <label class="field" data-llm-fields><span>Clé API</span>
      <input class="input" type="password" name="apiKey" autocomplete="off" spellcheck="false">
      <small>Chiffrée sur le serveur, jamais réaffichée.</small>
    </label>
    <div class="field model-field" data-llm-fields>
      <label for="model-${key?.id || 'new'}"><b>Modèle</b></label>
      <input class="input" type="search" data-filter placeholder="Filtrer la liste" aria-label="Filtrer les modèles" autocomplete="off" hidden>
      <select class="select" id="model-${key?.id || 'new'}" data-select></select>
      <input class="input" name="model" data-typed aria-label="Nom du modèle" value="${esc(current.model !== 'demo' ? current.model : '')}" maxlength="120" autocomplete="off" spellcheck="false" placeholder="Nom exact du modèle" hidden>
      <p class="model-price" data-price aria-live="polite"></p>
      <small data-model-note></small>
      <button class="btn btn-ghost btn-small" type="button" data-manual hidden></button>
    </div>
    <label class="field"><span>Nom affiché <small>(facultatif)</small></span>
      <input class="input" name="label" maxlength="40" placeholder="Ex : Claude rapide" value="${esc(current.customLabel || '')}">
    </label>
    ${editing && key.provider !== 'demo' ? priceFields(key) : ''}
    <p class="form-error" data-error role="alert"></p>
    <div class="actions-row">
      <button class="btn btn-primary" type="submit">${editing ? 'Enregistrer' : 'Ajouter ce moteur'}</button>
      <button class="btn btn-ghost" type="button" data-cancel>Annuler</button>
    </div>
  </form>`;
}

const priceNum = (n) => String(n).replace('.', ',');
const money = (n) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: 4 })}\u00a0$`;
/** Tarif en clair, pour un million de jetons. */
const priceText = (p) => (p.input || p.output ? `Entrée ${money(p.input)}, sortie ${money(p.output)} par million de jetons.` : 'Gratuit.');

/** Tarif du moteur, pour estimer les coûts. Vide = grille publique connue. */
function priceFields(key) {
  const custom = key.price?.source === 'custom';
  const known = key.knownPrice;
  const ph = (i) => (known ? priceNum(i ? known.output : known.input) : 'inconnu');
  return `<fieldset class="field price-fields">
      <legend>Tarif en dollars par million de jetons</legend>
      <div class="grid-2">
        <label class="field"><span>Entrée</span><input class="input" name="priceIn" inputmode="decimal" placeholder="${ph(0)}" value="${custom ? priceNum(key.price.input) : ''}"></label>
        <label class="field"><span>Sortie</span><input class="input" name="priceOut" inputmode="decimal" placeholder="${ph(1)}" value="${custom ? priceNum(key.price.output) : ''}"></label>
      </div>
      <small>Laisse vide pour utiliser le tarif public, affiché sous le modèle. S’il est inconnu, indique-le pour estimer tes coûts (0 pour un modèle local gratuit).</small>
    </fieldset>`;
}

/** Liste des modèles demandée au fournisseur, avec le tarif de celui qui est choisi. Renvoie la fonction qui la recharge. */
function bindModels(form, provs, { key, provider, scope }) {
  const select = $('[data-select]', form);
  const filter = $('[data-filter]', form);
  const typed = $('[data-typed]', form);
  const note = $('[data-model-note]', form);
  const manual = $('[data-manual]', form);
  let models = [];
  let asked = '';
  let run = 0;
  let byHand = false;

  const words = () => filter.value.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (m) => words().every((w) => `${m.id} ${m.name || ''}`.toLowerCase().includes(w));
  const showPrice = () => {
    const name = typed.value.trim();
    const m = models.find((x) => x.id === name);
    const k = key?.model === name ? key.knownPrice : null;
    const price = m?.price || k;
    const unknown = key ? 'Tarif inconnu. Tu peux le saisir plus bas pour suivre tes dépenses.' : 'Tarif inconnu. Tu pourras le saisir en modifiant ce moteur, pour suivre tes dépenses.';
    const viaOpenRouter = /^https:\/\/openrouter\.ai\//.test(form.baseUrl.value.trim()) && provider() === 'openai_compatible';
    $('[data-price]', form).innerHTML =
      !name || (byHand && !price) ? '' : price ? `<b>${priceText(price)}</b>${price.source === 'openrouter' && !viaOpenRouter ? '<small>Relevé dans le catalogue public d’OpenRouter. Le tarif de ton fournisseur fait foi.</small>' : ''}` : unknown;
    if (form.priceIn) {
      form.priceIn.placeholder = price ? priceNum(price.input) : 'inconnu';
      form.priceOut.placeholder = price ? priceNum(price.output) : 'inconnu';
    }
  };
  /** Remplit la liste ; le modèle choisi y reste, même filtré ou absent chez le fournisseur. */
  const paint = () => {
    const cur = typed.value;
    const opt = (m) => `<option value="${esc(m.id)}" ${m.id === cur ? 'selected' : ''}>${esc(m.name ? `${m.name} (${m.id})` : m.id)}</option>`;
    const group = (label, l) => (l.length ? `<optgroup label="${label}">${l.map(opt).join('')}</optgroup>` : '');
    const shown = models.filter((m) => m.id === cur || matches(m));
    const advised = shown.filter((m) => m.suggested);
    const lost = cur && !models.some((m) => m.id === cur);
    select.innerHTML =
      (lost ? `<option value="${esc(cur)}" selected>${esc(cur)} (absent de la liste)</option>` : '') +
      group('Conseillés', advised) +
      group(advised.length ? 'Autres modèles' : 'Modèles disponibles', shown.filter((m) => !m.suggested));
    const n = models.filter(matches).length;
    note.textContent = !words().length ? `${n} ${n > 1 ? 'modèles disponibles' : 'modèle disponible'} avec cette connexion.` : n ? `${n} ${n > 1 ? 'modèles correspondent' : 'modèle correspond'} : choisis dans la liste.` : 'Aucun modèle ne correspond.';
  };
  const layout = () => {
    const ready = models.length > 0;
    select.hidden = byHand;
    typed.hidden = !byHand;
    select.disabled = !ready;
    filter.hidden = byHand || models.length < 25;
    manual.hidden = byHand && !ready;
    manual.textContent = byHand ? 'Choisir dans la liste' : 'Saisir le nom à la main';
    showPrice();
  };
  const waiting = (text) => {
    models = [];
    // Un moteur déjà réglé garde son modèle sous les yeux, même sans la liste.
    select.innerHTML = `<option value="">${esc(key && typed.value ? `${typed.value} (${text.toLowerCase()})` : text)}</option>`;
    note.textContent = '';
    note.classList.remove('form-error');
    layout();
  };
  const load = async () => {
    const p = provider();
    if (p === 'demo') return;
    const custom = p === 'openai_compatible';
    const apiKey = form.apiKey.value.trim();
    const baseUrl = form.baseUrl.value.trim();
    const sign = JSON.stringify([p, apiKey, custom ? baseUrl : '']);
    if (sign === asked) return;
    asked = sign;
    const mine = ++run;
    if (custom && (!baseUrl || !form.baseUrl.validity.valid)) return waiting('Indique d’abord l’URL de base');
    if (provs[p].needsKey && !apiKey && !key) return waiting('Colle d’abord ta clé');
    waiting('Lecture des modèles…');
    try {
      const r = await api.post(`${scope.base}/models`, { provider: p, apiKey: apiKey || undefined, baseUrl: custom ? baseUrl : undefined, key: key?.id });
      if (mine !== run) return;
      if (!r.models.length) throw new Error('Aucun modèle utilisable dans la réponse du fournisseur.');
      models = r.models;
      if (!typed.value) typed.value = models[0].id;
      filter.value = '';
      paint();
      layout();
    } catch (err) {
      if (mine !== run) return;
      asked = '';
      waiting('Liste indisponible');
      note.textContent = err.message;
      note.classList.add('form-error');
    }
  };
  let timer;
  form.apiKey.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(load, 700);
  });
  form.apiKey.addEventListener('change', load);
  // Pas pendant la frappe de l'adresse : la clé partirait vers un domaine à moitié écrit.
  form.baseUrl.addEventListener('change', load);
  select.addEventListener('change', () => {
    typed.value = select.value;
    showPrice();
  });
  filter.addEventListener('input', paint);
  // Entrée dans le filtre ne doit pas enregistrer le moteur.
  filter.addEventListener('keydown', (e) => e.key === 'Enter' && e.preventDefault());
  typed.addEventListener('input', showPrice);
  manual.addEventListener('click', () => {
    byHand = !byHand;
    if (!byHand && models.length) paint();
    layout();
    (byHand ? typed : select).focus();
  });
  return {
    load,
    /** Autre fournisseur : une clé ne vaut que pour le sien, elle ne doit pas partir ailleurs. */
    reset() {
      clearTimeout(timer);
      form.apiKey.value = '';
      typed.value = '';
      byHand = false;
      asked = '';
      run++;
    },
  };
}

function bindEngineForm(form, provs, { onDone, scope }) {
  const editing = !!form.dataset.id;
  const keyRow = editing ? scope.keys().find((k) => k.id === form.dataset.id) : null;
  const provider = () => (editing ? keyRow.provider : form.provider.value);
  const picker = bindModels(form, provs, { key: keyRow, provider, scope });
  const sync = () => {
    const p = provider();
    $$('[data-llm-fields]', form).forEach((el) => (el.hidden = p === 'demo'));
    $('[data-base-url]', form).hidden = p !== 'openai_compatible';
    if (!editing) $('[data-key-help]', form).innerHTML = keyHelp(p);
    form.apiKey.placeholder = editing && keyRow.keyHint ? `Clé enregistrée (…${keyRow.keyHint}). Laisse vide pour la garder.` : p === 'openai_compatible' ? 'Facultative selon ton serveur' : 'Colle ta clé ici';
    picker.load();
  };
  form.addEventListener('change', (e) => {
    if (e.target.name !== 'provider') return;
    picker.reset();
    sync();
  });
  sync();
  const cancelBtn = form.querySelector('[data-cancel]');
  cancelBtn.addEventListener('click', () => onDone(null));
  // Échap referme le formulaire moteur lorsqu'il est annulable.
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !cancelBtn.hidden) {
      e.preventDefault();
      e.stopPropagation();
      onDone(null);
    }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('[data-error]', form);
    const btn = form.querySelector('[type=submit]');
    err.textContent = '';
    if (provider() !== 'demo' && !form.model.value.trim()) {
      err.textContent = 'Choisis un modèle.';
      return;
    }
    btn.disabled = true;
    try {
      const body = Object.fromEntries(new FormData(form));
      const me = editing ? await api.patch(`${scope.base}/keys/${keyRow.id}`, body) : await api.post(`${scope.base}/keys`, body);
      await scope.apply(me);
      onDone(me);
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  });
  form.querySelector('input:not([type=radio])')?.focus();
}

const personalNote = (scope) => (!scope.instance && state.me.bubble?.isOwner ? 'Ses membres seront répartis entre tes autres moteurs.' : 'Les autres moteurs prendront le relais.');

function engineRow(k, total, scope) {
  const status = k.status === 'error' ? `<span class="engine-err">${esc(k.lastError || 'Erreur')}</span>` : '';
  return `<div class="engine" data-key="${k.id}">
    <span class="engine-dot ${k.status}" aria-hidden="true"></span>
    <div class="engine-info">
      <strong>${esc(k.label)}${k.isDefault && total > 1 ? ' <span class="chip small">par défaut</span>' : ''}</strong>
      <span class="meta">
        <span>${k.provider === 'demo' ? 'sans clé' : k.keyHint ? `clé …${esc(k.keyHint)}` : 'sans clé'}</span>
        ${k.provider === 'demo' ? '' : `<span>${k.price ? priceText(k.price).replace(/\.$/, '') : 'tarif inconnu'}</span>`}
        ${scope.instance || !state.me.bubble?.isOwner ? '' : `<span>${k.personas} membre${k.personas > 1 ? 's' : ''}</span>`}
      </span>
      ${status}
      <span class="note" data-test-out aria-live="polite"></span>
    </div>
    <div class="engine-actions">
      <button class="btn btn-ghost btn-small" type="button" data-act="test">Tester</button>
      <button class="btn btn-ghost btn-small" type="button" data-act="edit">Modifier</button>
      ${total > 1 && !k.isDefault ? '<button class="btn btn-ghost btn-small" type="button" data-act="default">Par défaut</button>' : ''}
      ${scope.canRemove(total) ? `<button class="icon-btn" type="button" data-act="delete" aria-label="Retirer ce moteur" title="Retirer">${icon.trash}</button>` : ''}
    </div>
    <div class="engine-edit" data-edit></div>
  </div>`;
}

/**
 * Monte le gestionnaire de moteurs dans root.
 * onChange() est appelé après chaque ajout, modification ou suppression.
 * optional : sans moteur, on propose d'en ajouter un au lieu d'ouvrir le formulaire d'office.
 */
export async function mountEngines(root, { onChange, openAdd = false, optional = false, scope = PERSONAL } = {}) {
  const provs = await providers();

  function draw(showAdd = false) {
    const keys = scope.keys();
    const personal = !scope.instance && state.me.bubble?.isOwner;
    root.innerHTML = `
      ${keys.length ? `<div class="engines">${keys.map((k) => engineRow(k, keys.length, scope)).join('')}</div>` : ''}
      ${keys.length > 1 ? `<p class="note">${personal ? 'Chaque membre de ta bulle écrit avec l’un de ces moteurs' : 'Les membres IA se partagent ces moteurs'} : des modèles différents donnent des voix différentes. Le moteur par défaut sert aussi à analyser ${scope.instance ? 'les' : 'tes'} posts et à créer les nouveaux membres.</p>` : ''}
      <div data-add>${
        showAdd || (!keys.length && !optional)
          ? engineForm(null, provs, scope)
          : `<div class="actions-row">
               <button class="btn btn-quiet" type="button" data-act="add">${icon.plus}${keys.length || scope.instance ? 'Ajouter un moteur' : 'Ajouter ma clé'}</button>
               ${keys.length > 1 && personal ? '<button class="btn btn-ghost" type="button" data-act="rebalance">Répartir les membres à parts égales</button>' : ''}
             </div>`
      }</div>`;
    const addForm = $('[data-add] [data-engine-form]', root);
    if (addForm) {
      if (!keys.length && !optional) addForm.querySelector('[data-cancel]').hidden = true;
      bindEngineForm(addForm, provs, {
        scope,
        onDone: (me) => {
          if (me) toast(keys.length && personal ? 'Moteur ajouté. Une partie des membres l’utilise désormais.' : 'Moteur enregistré');
          draw();
          if (me) onChange?.();
        },
      });
    }
  }

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.closest('[data-engine-form]')) return;
    const act = b.dataset.act;
    if (act === 'add') return draw(true);
    if (act === 'rebalance') {
      b.disabled = true;
      try {
        await scope.apply(await api.post(`${scope.base}/rebalance`));
        toast('Membres répartis entre tes moteurs');
        draw();
      } catch (err) {
        b.disabled = false;
        toastError(err);
      }
      return;
    }
    const row = b.closest('[data-key]');
    const id = row.dataset.key;
    const k = scope.keys().find((x) => x.id === id);
    try {
      if (act === 'test') {
        const out = $('[data-test-out]', row);
        out.className = 'note';
        out.textContent = 'Test en cours…';
        b.disabled = true;
        const r = await api.post(`${scope.base}/keys/${id}/test`);
        b.disabled = false;
        await scope.reload();
        draw();
        const out2 = $(`[data-key="${id}"] [data-test-out]`, root);
        out2.className = `note ${r.ok ? 'ok' : 'err'}`;
        out2.textContent = r.ok ? `Connexion réussie${r.ms >= 100 ? ` en ${(r.ms / 1000).toFixed(1).replace('.', ',')} s` : ''}` : r.error || 'Réponse inattendue du modèle.';
      } else if (act === 'edit') {
        const slot = $('[data-edit]', row);
        if (slot.innerHTML) {
          slot.innerHTML = '';
          return;
        }
        $$('[data-edit]', root).forEach((s) => (s.innerHTML = ''));
        slot.innerHTML = engineForm(k, provs, scope);
        bindEngineForm(slot.firstElementChild, provs, {
          scope,
          onDone: (me) => {
            if (me) toast('Moteur enregistré');
            draw();
            if (me) onChange?.();
          },
        });
      } else if (act === 'default') {
        b.disabled = true;
        await scope.apply(await api.patch(`${scope.base}/keys/${id}`, { isDefault: true }));
        draw();
        onChange?.();
      } else if (act === 'delete') {
        const last = scope.keys().length === 1;
        const after = last
          ? scope.instance
            ? 'Les personnes qui comptent sur les clés de l’instance n’auront plus d’IA tant que tu n’en remets pas une.'
            : state.me.bubble?.isOwner
              ? 'Ta bulle utilisera ensuite les clés de l’instance.'
              : 'Les réponses à tes messages ne passeront plus par ta clé.'
          : personalNote(scope);
        if (!confirm(`Retirer « ${k.label} » ? ${after}`)) return;
        b.disabled = true;
        await scope.apply(await api.del(`${scope.base}/keys/${id}`));
        draw();
        onChange?.();
      }
    } catch (err) {
      b.disabled = false;
      toastError(err);
    }
  });

  draw(openAdd);
}
