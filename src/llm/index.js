import * as openai from './providers/openai.js';
import * as anthropic from './providers/anthropic.js';
import * as gemini from './providers/gemini.js';
import { LLMError, redactSecret } from './errors.js';

export { LLMError };

const providers = { openai, openai_compatible: openai, anthropic, gemini };

export const PROVIDERS = {
  demo: { label: 'Mode démo', models: ['demo'], needsKey: false },
  // Le premier modèle de chaque liste est celui proposé par défaut.
  openai: { label: 'OpenAI', models: ['gpt-6-luna', 'gpt-5-mini', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.2-astra'], needsKey: true },
  anthropic: { label: 'Anthropic', models: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'], needsKey: true },
  gemini: { label: 'Google Gemini', models: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.1-pro-preview'], needsKey: true },
  openai_compatible: { label: 'Compatible OpenAI', models: [], needsKey: false },
};

/** Appelle le LLM configuré par l'utilisateur et renvoie un objet JSON. */
export async function completeJSON(ai, { system, prompt, maxTokens = 900, onUsage }) {
  const provider = providers[ai.provider];
  if (!provider) throw new LLMError(`Fournisseur inconnu : ${ai.provider}`, { fatal: true });
  let text;
  let truncated;
  try {
    const out = await provider.complete(ai, { system, prompt, maxTokens });
    text = out.text;
    truncated = out.truncated;
    // Compté avant l'analyse du JSON : une réponse illisible a quand même été facturée.
    onUsage?.(out.usage);
  } catch (err) {
    if (err instanceof LLMError) throw err;
    const reason = err.name === 'TimeoutError' || err.cause?.name === 'TimeoutError' ? 'délai dépassé' : err.message;
    throw new LLMError(`Impossible de joindre ${ai.provider} : ${redactSecret(reason, ai.apiKey)}`, { provider: ai.provider });
  }
  if (truncated) {
    // Réponse coupée : seul un JSON entier (balises Markdown de bord retirées) est accepté.
    // Le balayage tolérant de parseJSON pourrait sinon prendre un objet imbriqué pour la réponse complète.
    const raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    const whole = tryParseObject(raw);
    if (whole) return whole;
    throw new LLMError(`La réponse de ${ai.model} a été coupée avant la fin (plafond de jetons atteint, souvent par la réflexion du modèle).`, { badOutput: true });
  }
  return parseJSON(text);
}

function tryParseObject(raw) {
  try {
    const val = JSON.parse(raw);
    return val && typeof val === 'object' ? val : null;
  } catch {
    return null;
  }
}

function extractBalancedJSON(text) {
  for (let i = 0; i < text.length; i++) {
    const open = text[i];
    if (open !== '{' && open !== '[') continue;
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (escape) {
        escape = false;
        continue;
      }
      if (inString) {
        if (ch === '\\') escape = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) {
          const parsed = tryParseObject(text.slice(i, j + 1));
          if (parsed) return parsed;
          break;
        }
      }
    }
  }
  return null;
}

export function parseJSON(text) {
  const raw = String(text || '').trim();
  const direct = tryParseObject(raw);
  if (direct) return direct;

  // Bloc Markdown (seul ou entouré de texte) : on extrait son contenu avant de balayer le reste.
  for (const m of raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const fenced = tryParseObject(m[1].trim());
    if (fenced) return fenced;
  }

  // Réponse tronquée après ```json sans balise de fermeture : on retire le préfixe et on balaie.
  const stripped = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const balanced = extractBalancedJSON(stripped);
  if (balanced) return balanced;

  throw new LLMError("Le modèle a renvoyé une réponse illisible (JSON attendu).", { badOutput: true });
}
