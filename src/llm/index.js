import * as openai from './providers/openai.js';
import * as anthropic from './providers/anthropic.js';
import * as gemini from './providers/gemini.js';
import { LLMError } from './errors.js';

export { LLMError };

const providers = { openai, openai_compatible: openai, anthropic, gemini };

export const PROVIDERS = {
  demo: { label: 'Mode démo', models: ['demo'], needsKey: false },
  openai: { label: 'OpenAI', models: ['gpt-5-mini', 'gpt-5', 'gpt-4.1-mini'], needsKey: true },
  anthropic: { label: 'Anthropic', models: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'], needsKey: true },
  gemini: { label: 'Google Gemini', models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'], needsKey: true },
  openai_compatible: { label: 'Compatible OpenAI', models: [], needsKey: false },
};

/** Appelle le LLM configuré par l'utilisateur et renvoie un objet JSON. */
export async function completeJSON(ai, { system, prompt, maxTokens = 900 }) {
  const provider = providers[ai.provider];
  if (!provider) throw new LLMError(`Fournisseur inconnu : ${ai.provider}`, { fatal: true });
  let text;
  try {
    text = await provider.complete(ai, { system, prompt, maxTokens });
  } catch (err) {
    if (err instanceof LLMError) throw err;
    const reason = err.name === 'TimeoutError' ? 'délai dépassé' : err.message;
    throw new LLMError(`Impossible de joindre ${ai.provider} : ${reason}`, { provider: ai.provider });
  }
  return parseJSON(text);
}

export function parseJSON(text) {
  const t = String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '');
  try {
    return JSON.parse(t);
  } catch {
    const m = t.match(/[[{][\s\S]*[\]}]/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {}
    }
  }
  throw new LLMError("Le modèle a renvoyé une réponse illisible (JSON attendu).");
}
