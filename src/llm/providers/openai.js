import { httpError } from '../errors.js';

/** OpenAI officiel, ou tout serveur compatible (Mistral, OpenRouter, Ollama, LM Studio…). */
export async function complete({ apiKey, model, baseUrl, provider }, { system, prompt, maxTokens }) {
  const official = provider === 'openai';
  const url = `${(baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')}/chat/completions`;
  const body = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ],
    response_format: { type: 'json_object' },
  };
  // Les modèles récents d'OpenAI attendent max_completion_tokens et n'acceptent pas toujours temperature.
  if (official) body.max_completion_tokens = Math.max(maxTokens, 2000);
  else {
    body.max_tokens = maxTokens;
    body.temperature = 0.95;
  }
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw await httpError(provider, res);
  const data = await res.json();
  return data.choices?.[0]?.message?.content ?? '';
}
