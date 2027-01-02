import { httpError } from '../errors.js';

const THINKING_MARGIN = 1024;

/**
 * La réflexion compte dans max_tokens : avec nos plafonds serrés, elle peut consommer toute la réponse.
 * On la coupe là où l'API le permet ; ailleurs, effort minimal et marge bornée pour réfléchir.
 * Les modèles non listés ne réfléchissent pas sans qu'on le demande.
 */
function thinkingFor(model, maxTokens) {
  if (/^claude-(haiku-5|sonnet-5(?!-[56]))/.test(model)) return { max_tokens: maxTokens, thinking: { type: 'disabled' } };
  // Sonnet 5.5 refuse « disabled » : « between_tools » est son équivalent.
  if (/^claude-sonnet-5-5/.test(model)) return { max_tokens: maxTokens, thinking: { type: 'between_tools' } };
  if (/^claude-(opus-5|sonnet-5-6|fable|mythos)/.test(model)) return { max_tokens: maxTokens + THINKING_MARGIN, output_config: { effort: 'low' } };
  return { max_tokens: maxTokens };
}

export async function complete({ apiKey, model }, { system, prompt, maxTokens }) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      ...thinkingFor(model, maxTokens),
      system,
      messages: [{ role: 'user', content: prompt }],
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw await httpError('anthropic', res, apiKey);
  const data = await res.json();
  const text = (data.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
  const u = data.usage || {};
  const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  return { text, truncated: data.stop_reason === 'max_tokens', usage: { input, output: u.output_tokens || 0 } };
}
