import { httpError } from '../errors.js';
import { safeRequest } from '../../lib/net.js';
import { jsonFormat } from '../infomaniak.js';

const THINKING_MARGIN = 1024;

/** Adresse des fournisseurs connus ; un serveur compatible donne la sienne. */
export const BASE_URLS = { openai: 'https://api.openai.com/v1', xai: 'https://api.grok.com/v1' };

/** Réflexion de Grok au plus bas : seul grok-4.3 accepte « none », les suivants la gardent toujours. Un modèle inconnu garde son réglage par défaut. */
const grokEffort = (model) => (/^grok-4\.3(-|$)/.test(model) ? 'none' : /^grok-(4\.[5-9]|[5-9])(?!.*multi-agent)/.test(model) ? 'low' : null);

/** OpenAI officiel, Grok, ou tout serveur compatible (Mistral, OpenRouter, Ollama, LM Studio…). */
export async function complete({ apiKey, model, baseUrl, provider }, { system, prompt, maxTokens }) {
  const official = provider === 'openai';
  const url = `${(baseUrl || BASE_URLS[provider] || BASE_URLS.openai).replace(/\/+$/, '')}/chat/completions`;
  const body = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ],
    response_format: jsonFormat(url),
  };
  // Les modèles récents d'OpenAI attendent max_completion_tokens et n'acceptent pas toujours temperature.
  if (official) {
    // Réflexion au plus bas (ses jetons sont facturés comme de la sortie) : certains GPT-6 acceptent « none »,
    // la famille GPT-5 d'origine « minimal ». Les modèles historiques (gpt-3.5*, gpt-4*) ne réfléchissent pas.
    const noThink = /^gpt-(3\.5|4)/.test(model);
    const effort = /^gpt-6(\.1-terra|-luna)/.test(model) ? 'none' : /^gpt-5(-mini|-nano)?(-\d{4}-\d{2}-\d{2})?$/.test(model) ? 'minimal' : null;
    if (effort) body.reasoning_effort = effort;
    // Le plafond inclut la réflexion : on n'ajoute de marge que là où elle reste active.
    body.max_completion_tokens = noThink || effort === 'none' ? maxTokens : maxTokens + THINKING_MARGIN;
  } else if (provider === 'xai') {
    const effort = grokEffort(model);
    if (effort) body.reasoning_effort = effort;
    // Chez xAI, ce plafond ne compte que la réponse visible, pas la réflexion.
    body.max_completion_tokens = maxTokens;
    body.temperature = 0.95;
  } else {
    body.max_tokens = maxTokens;
    body.temperature = 0.95;
  }
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  // Serveur compatible : adresse choisie par l'utilisateur, donc passée par safeRequest (adresse interne
  // refusée y compris par rebinding DNS, pas de redirection qui emporterait la clé, réponse plafonnée).
  const res = official
    ? await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(90_000) })
    : await safeRequest(url, { headers, body: JSON.stringify(body) });
  if (!res.ok) throw await httpError(provider, res, apiKey);
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content ?? '';
  const u = data.usage || {};
  // xAI peut ne compter la réflexion, facturée en sortie, que dans le total.
  const output = Math.max(u.completion_tokens || 0, provider === 'xai' ? (u.total_tokens || 0) - (u.prompt_tokens || 0) : 0);
  return { text, truncated: data.choices?.[0]?.finish_reason === 'length', usage: { input: u.prompt_tokens || 0, output } };
}
