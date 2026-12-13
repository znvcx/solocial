// Moteurs IA : plusieurs fournisseurs et modèles, chaque membre de la bulle écrit avec l'un d'eux.
// Partagé par l'onboarding et les réglages.
import { api } from '../api.js';
import { state } from '../state.js';
import { esc, icon, toast, toastError, $, $$ } from '../ui.js';

const DESCRIPTIONS = {
  demo: 'Sans clé. Des textes simples générés sur le serveur, pour essayer.',
  openai: 'Modèles GPT. Payant à l’usage.',
  anthropic: 'Modèles Claude. Payant à l’usage.',
  gemini: 'Modèles Gemini. Niveau gratuit limité.',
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
  openai_compatible: {
    steps: [
      `<b>Mistral</b> : crée une clé dans ${ext('https://console.mistral.ai/api-keys', 'console.mistral.ai')} (rubrique API Keys). URL de base : <code>https://api.mistral.ai/v1</code>.`,
      `<b>OpenRouter</b> : crée une clé sur ${ext('https://openrouter.ai/settings/keys', 'openrouter.ai')} et ajoute du crédit. URL de base : <code>https://openrouter.ai/api/v1</code>. Le modèle s’écrit avec son fournisseur, par exemple <code>mistralai/mistral-small</code>.`,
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

/** Formulaire d'ajout (key = null) ou de modification d'un moteur. */
function engineForm(key, provs) {
  const editing = !!key;
  const current = key || { provider: state.me.keys?.length ? 'openai' : 'anthropic', model: '' };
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
    <div class="grid-2" data-llm-fields>
      <label class="field"><span>Modèle</span>
        <input class="input" name="model" list="model-list-${key?.id || 'new'}" autocomplete="off" spellcheck="false" value="${esc(current.model !== 'demo' ? current.model : '')}">
        <datalist id="model-list-${key?.id || 'new'}"></datalist>
        <small>Choisis dans la liste ou tape le nom exact d'un modèle.</small>
      </label>
      <label class="field"><span>Clé API</span>
        <input class="input" type="password" name="apiKey" autocomplete="off" spellcheck="false">
        <small>Chiffrée sur le serveur, jamais réaffichée.</small>
      </label>
    </div>
    <label class="field" data-base-url><span>URL de base</span>
      <input class="input" name="baseUrl" placeholder="https://api.mistral.ai/v1" value="${esc(current.baseUrl || '')}" spellcheck="false">
      <small>Adresse du serveur qui répond comme OpenAI (Mistral, Ollama, LM Studio…), généralement terminée par /v1.</small>
    </label>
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

/** Tarif du moteur, pour estimer les coûts. Vide = grille publique connue. */
function priceFields(key) {
  const custom = key.price?.source === 'custom';
  const known = key.knownPrice;
  const ph = (i) => (known ? priceNum(known[i]) : 'inconnu');
  return `<fieldset class="field price-fields">
      <legend>Tarif en dollars par million de jetons</legend>
      <div class="grid-2">
        <label class="field"><span>Entrée</span><input class="input" name="priceIn" inputmode="decimal" placeholder="${ph(0)}" value="${custom ? priceNum(key.price.input) : ''}"></label>
        <label class="field"><span>Sortie</span><input class="input" name="priceOut" inputmode="decimal" placeholder="${ph(1)}" value="${custom ? priceNum(key.price.output) : ''}"></label>
      </div>
      <small>${known ? 'Laisse vide pour utiliser le tarif public du modèle, affiché en grisé.' : 'Solocial ne connaît pas le tarif de ce modèle : indique-le pour estimer tes coûts (0 pour un modèle local gratuit).'}</small>
    </fieldset>`;
}

function bindEngineForm(form, provs, { onDone }) {
  const editing = !!form.dataset.id;
  const keyRow = editing ? state.me.keys.find((k) => k.id === form.dataset.id) : null;
  const provider = () => (editing ? keyRow.provider : form.provider.value);
  const sync = () => {
    const p = provider();
    const spec = provs[p];
    $('[data-llm-fields]', form).hidden = p === 'demo';
    $('[data-base-url]', form).hidden = p !== 'openai_compatible';
    if (!editing) $('[data-key-help]', form).innerHTML = keyHelp(p);
    form.querySelector('datalist').innerHTML = spec.models.map((m) => `<option value="${esc(m)}">`).join('');
    if (!editing && spec.models.length && !spec.models.includes(form.model.value)) form.model.value = spec.models[0];
    form.apiKey.placeholder = editing && keyRow.keyHint ? `Clé enregistrée (…${keyRow.keyHint}). Laisse vide pour la garder.` : p === 'openai_compatible' ? 'Facultative selon ton serveur' : 'Colle ta clé ici';
  };
  form.addEventListener('change', (e) => e.target.name === 'provider' && sync());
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
    btn.disabled = true;
    try {
      const body = Object.fromEntries(new FormData(form));
      const me = editing ? await api.patch(`/settings/ai/keys/${keyRow.id}`, body) : await api.post('/settings/ai/keys', body);
      state.me = me;
      onDone(me);
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  });
  form.querySelector('input:not([type=radio])')?.focus();
}

function engineRow(k, total) {
  const status = k.status === 'error' ? `<span class="engine-err">${esc(k.lastError || 'Erreur')}</span>` : '';
  return `<div class="engine" data-key="${k.id}">
    <span class="engine-dot ${k.status}" aria-hidden="true"></span>
    <div class="engine-info">
      <strong>${esc(k.label)}${k.isDefault && total > 1 ? ' <span class="chip small">par défaut</span>' : ''}</strong>
      <span class="meta">
        <span>${k.provider === 'demo' ? 'sans clé' : k.keyHint ? `clé …${esc(k.keyHint)}` : 'sans clé'}</span>
        <span>${k.personas} membre${k.personas > 1 ? 's' : ''}</span>
      </span>
      ${status}
      <span class="note" data-test-out aria-live="polite"></span>
    </div>
    <div class="engine-actions">
      <button class="btn btn-ghost btn-small" type="button" data-act="test">Tester</button>
      <button class="btn btn-ghost btn-small" type="button" data-act="edit">Modifier</button>
      ${total > 1 && !k.isDefault ? '<button class="btn btn-ghost btn-small" type="button" data-act="default">Par défaut</button>' : ''}
      ${total > 1 ? `<button class="icon-btn" type="button" data-act="delete" aria-label="Retirer ce moteur" title="Retirer">${icon.trash}</button>` : ''}
    </div>
    <div class="engine-edit" data-edit></div>
  </div>`;
}

/**
 * Monte le gestionnaire de moteurs dans root.
 * onChange(me) est appelé après chaque ajout, modification ou suppression.
 */
export async function mountEngines(root, { onChange, openAdd = false } = {}) {
  const provs = await providers();

  function draw(showAdd = false) {
    const keys = state.me.keys || [];
    root.innerHTML = `
      ${keys.length ? `<div class="engines">${keys.map((k) => engineRow(k, keys.length)).join('')}</div>` : ''}
      ${keys.length > 1 ? '<p class="note">Chaque membre de ta bulle écrit avec l’un de ces moteurs : des modèles différents donnent des voix différentes. Le moteur par défaut sert aussi à analyser tes posts et à créer les nouveaux membres.</p>' : ''}
      <div data-add>${
        showAdd || !keys.length
          ? engineForm(null, provs)
          : `<div class="actions-row">
               <button class="btn btn-quiet" type="button" data-act="add">${icon.plus}Ajouter un moteur</button>
               ${keys.length > 1 ? '<button class="btn btn-ghost" type="button" data-act="rebalance">Répartir les membres à parts égales</button>' : ''}
             </div>`
      }</div>`;
    const addForm = $('[data-add] [data-engine-form]', root);
    if (addForm) {
      if (!keys.length) addForm.querySelector('[data-cancel]').hidden = true;
      bindEngineForm(addForm, provs, {
        onDone: (me) => {
          if (me) toast(keys.length ? 'Moteur ajouté. Une partie des membres l’utilise désormais.' : 'Moteur enregistré');
          draw();
          if (me) onChange?.(me);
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
        state.me = await api.post('/settings/ai/rebalance');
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
    const k = state.me.keys.find((x) => x.id === id);
    try {
      if (act === 'test') {
        const out = $('[data-test-out]', row);
        out.className = 'note';
        out.textContent = 'Test en cours…';
        b.disabled = true;
        const r = await api.post(`/settings/ai/keys/${id}/test`);
        b.disabled = false;
        state.me = await api.get('/auth/me');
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
        slot.innerHTML = engineForm(k, provs);
        bindEngineForm(slot.firstElementChild, provs, {
          onDone: (me) => {
            if (me) toast('Moteur enregistré');
            draw();
            if (me) onChange?.(me);
          },
        });
      } else if (act === 'default') {
        b.disabled = true;
        state.me = await api.patch(`/settings/ai/keys/${id}`, { isDefault: true });
        draw();
        onChange?.(state.me);
      } else if (act === 'delete') {
        if (!confirm(`Retirer « ${k.label} » ? Ses membres seront répartis entre tes autres moteurs.`)) return;
        b.disabled = true;
        state.me = await api.del(`/settings/ai/keys/${id}`);
        draw();
        onChange?.(state.me);
      }
    } catch (err) {
      b.disabled = false;
      toastError(err);
    }
  });

  draw(openAdd);
}
