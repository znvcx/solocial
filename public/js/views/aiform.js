// Moteurs IA : plusieurs fournisseurs et modèles, chaque membre de la bulle écrit avec l'un d'eux.
// Partagé par l'onboarding et les réglages.
import { api } from '../api.js';
import { state } from '../state.js';
import { esc, icon, toast, toastError, $, $$ } from '../ui.js';

const DESCRIPTIONS = {
  demo: 'Sans clé. Des textes simples générés sur le serveur, pour essayer.',
  openai: 'Modèles GPT. Clé sur platform.openai.com',
  anthropic: 'Modèles Claude. Clé sur console.anthropic.com',
  gemini: 'Modèles Gemini. Clé sur aistudio.google.com',
  openai_compatible: 'Mistral, OpenRouter, Ollama… via une URL compatible OpenAI.',
};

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
    </label>
    <label class="field"><span>Nom affiché <small>(facultatif)</small></span>
      <input class="input" name="label" maxlength="40" placeholder="Ex : Claude rapide" value="${esc(current.customLabel || '')}">
    </label>
    <p class="form-error" data-error role="alert"></p>
    <div class="actions-row">
      <button class="btn btn-primary" type="submit">${editing ? 'Enregistrer' : 'Ajouter ce moteur'}</button>
      <button class="btn btn-ghost" type="button" data-cancel>Annuler</button>
    </div>
  </form>`;
}

function bindEngineForm(form, provs, { onDone }) {
  const editing = !!form.dataset.id;
  const keyRow = editing ? state.me.keys.find((k) => k.id === Number(form.dataset.id)) : null;
  const provider = () => (editing ? keyRow.provider : form.provider.value);
  const sync = () => {
    const p = provider();
    const spec = provs[p];
    $('[data-llm-fields]', form).hidden = p === 'demo';
    $('[data-base-url]', form).hidden = p !== 'openai_compatible';
    form.querySelector('datalist').innerHTML = spec.models.map((m) => `<option value="${esc(m)}">`).join('');
    if (!editing && spec.models.length && !spec.models.includes(form.model.value)) form.model.value = spec.models[0];
    form.apiKey.placeholder = editing && keyRow.keyHint ? `Clé enregistrée (…${keyRow.keyHint}). Laisse vide pour la garder.` : p === 'openai_compatible' ? 'Facultative selon ton serveur' : 'Colle ta clé ici';
  };
  form.addEventListener('change', (e) => e.target.name === 'provider' && sync());
  sync();
  form.querySelector('[data-cancel]').addEventListener('click', () => onDone(null));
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
      try {
        state.me = await api.post('/settings/ai/rebalance');
        toast('Membres répartis entre tes moteurs');
        draw();
      } catch (err) {
        toastError(err);
      }
      return;
    }
    const row = b.closest('[data-key]');
    const id = Number(row.dataset.key);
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
        state.me = await api.patch(`/settings/ai/keys/${id}`, { isDefault: true });
        draw();
        onChange?.(state.me);
      } else if (act === 'delete') {
        if (!confirm(`Retirer « ${k.label} » ? Ses membres seront répartis entre tes autres moteurs.`)) return;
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
