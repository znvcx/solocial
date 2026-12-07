// Formulaire "moteur IA", partagé par l'onboarding et les réglages.
import { api } from '../api.js';
import { state } from '../state.js';
import { esc, $ } from '../ui.js';

const DESCRIPTIONS = {
  demo: 'Sans clé. Des textes simples générés sur le serveur, pour essayer.',
  openai: 'Modèles GPT. Clé sur platform.openai.com',
  anthropic: 'Modèles Claude. Clé sur console.anthropic.com',
  gemini: 'Modèles Gemini. Clé sur aistudio.google.com',
  openai_compatible: 'Mistral, OpenRouter, Ollama… via une URL compatible OpenAI.',
};

export async function aiForm({ submitLabel = 'Enregistrer' } = {}) {
  if (!state.providers) state.providers = await api.get('/settings/providers');
  const ai = state.me.ai || { provider: 'anthropic', model: '' };
  const entries = Object.entries(state.providers);
  return `<form class="ai-form" data-ai-form novalidate>
    <div class="providers" role="radiogroup" aria-label="Fournisseur d'IA">
      ${entries
        .map(
          ([key, p]) => `<div class="provider">
            <input type="radio" name="provider" id="pv-${key}" value="${key}" ${ai.provider === key ? 'checked' : ''}>
            <label for="pv-${key}"><b>${esc(p.label)}</b><span>${DESCRIPTIONS[key] || ''}</span></label>
          </div>`
        )
        .join('')}
    </div>
    <div class="grid-2" data-llm-fields style="margin-top:16px">
      <label class="field"><span>Modèle</span>
        <input class="input" name="model" list="model-list" autocomplete="off" spellcheck="false" value="${esc(ai.provider !== 'demo' ? ai.model : '')}">
        <datalist id="model-list"></datalist>
        <small>Choisis dans la liste ou tape le nom exact d'un modèle.</small>
      </label>
      <label class="field"><span>Clé API</span>
        <input class="input" type="password" name="apiKey" autocomplete="off" spellcheck="false">
        <small data-key-help>Chiffrée sur le serveur, jamais réaffichée.</small>
      </label>
    </div>
    <label class="field" data-base-url style="margin-top:14px"><span>URL de base</span>
      <input class="input" name="baseUrl" placeholder="https://api.mistral.ai/v1" value="${esc(ai.baseUrl || '')}" spellcheck="false">
    </label>
    <p class="form-error" data-error role="alert" style="margin-top:12px"></p>
    <div class="actions-row">
      <button class="btn btn-primary" type="submit">${submitLabel}</button>
      ${state.me.ai ? '<button class="btn btn-quiet" type="button" data-test>Tester la connexion</button>' : ''}
      <span class="note" data-test-out aria-live="polite"></span>
    </div>
  </form>`;
}

export function bindAiForm(root, { onSaved } = {}) {
  const form = $('[data-ai-form]', root);
  const sync = () => {
    const provider = form.provider.value;
    const spec = state.providers[provider];
    $('[data-llm-fields]', form).hidden = provider === 'demo';
    $('[data-base-url]', form).hidden = provider !== 'openai_compatible';
    $('#model-list', form).innerHTML = spec.models.map((m) => `<option value="${esc(m)}">`).join('');
    const current = state.me.ai;
    const sameProvider = current?.provider === provider;
    if (!sameProvider && spec.models.length && !spec.models.includes(form.model.value)) form.model.value = spec.models[0];
    if (sameProvider && current.model !== 'demo') form.model.value = current.model;
    form.apiKey.placeholder = sameProvider && current.keyHint ? `Clé enregistrée (…${current.keyHint}). Laisse vide pour la garder.` : provider === 'openai_compatible' ? 'Facultative selon ton serveur' : 'Colle ta clé ici';
  };
  form.addEventListener('change', (e) => e.target.name === 'provider' && sync());
  sync();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('[data-error]', form);
    const btn = form.querySelector('[type=submit]');
    err.textContent = '';
    btn.disabled = true;
    try {
      const me = await api.put('/settings/ai', Object.fromEntries(new FormData(form)));
      state.me = me;
      form.apiKey.value = '';
      sync();
      onSaved?.(me);
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false;
    }
  });

  $('[data-test]', form)?.addEventListener('click', async (e) => {
    const out = $('[data-test-out]', form);
    out.className = 'note';
    out.textContent = 'Test en cours…';
    e.target.disabled = true;
    try {
      const r = await api.post('/settings/ai/test');
      out.className = `note ${r.ok ? 'ok' : 'err'}`;
      out.textContent = r.ok ? `Connexion réussie en ${(r.ms / 1000).toFixed(1)} s` : r.error || 'Réponse inattendue du modèle.';
    } catch (ex) {
      out.className = 'note err';
      out.textContent = ex.message;
    } finally {
      e.target.disabled = false;
    }
  });
}
