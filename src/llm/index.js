import * as openai from './providers/openai.js';
import * as anthropic from './providers/anthropic.js';
import * as gemini from './providers/gemini.js';
import { LLMError, redactSecret } from './errors.js';

export { LLMError };

const providers = { openai, openai_compatible: openai, xai: openai, anthropic, gemini };

export const PROVIDERS = {
  demo: { label: 'Mode démo', models: ['demo'], needsKey: false },
  // Le premier modèle de chaque liste est celui proposé par défaut.
  openai: { label: 'OpenAI', models: ['gpt-6-luna', 'gpt-5-mini', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.2-astra'], needsKey: true },
  anthropic: { label: 'Anthropic', models: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'], needsKey: true },
  gemini: { label: 'Google Gemini', models: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.1-pro-preview'], needsKey: true },
  xai: { label: 'Grok (xAI)', models: ['grok-4.3', 'grok-4.7'], needsKey: true },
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

// Reconnaissance JSON (RFC 8259) en temps linéaire. memo[p] garde, pour une valeur qui commence
// en p ({, [ ou "), l'indice de son dernier caractère, ou FAIL. Chaque position n'est donc
// analysée qu'une fois, même quand le balayage repart de chaque ouverture : une longue réponse
// malformée (« {{{{… ») ne coûte plus un temps quadratique qui bloquerait la boucle d'événements.
const UNKNOWN = -2;
const FAIL = -1;
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const ESCAPES = new Set([...'"\\/bfnrt'].map((c) => c.charCodeAt(0)));
const isHex = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);

function skipWs(t, p) {
  for (;;) {
    const c = t.charCodeAt(p);
    if (c === 32 || c === 9 || c === 10 || c === 13) p++;
    else return p;
  }
}

function stringEnd(t, q, memo) {
  if (memo[q] !== UNKNOWN) return memo[q];
  let end = FAIL;
  for (let p = q + 1; p < t.length; p++) {
    const c = t.charCodeAt(p);
    if (c === 34) { end = p; break; }
    if (c < 32) break;
    if (c === 92) {
      const e = t.charCodeAt(p + 1);
      if (ESCAPES.has(e)) p++;
      else if (e === 117 && [2, 3, 4, 5].every((k) => isHex(t.charCodeAt(p + k)))) p += 5;
      else break;
    }
  }
  memo[q] = end;
  return end;
}

function scalarEnd(t, p) {
  for (const lit of ['true', 'false', 'null']) if (t.startsWith(lit, p)) return p + lit.length;
  NUMBER.lastIndex = p;
  return NUMBER.test(t) ? NUMBER.lastIndex : FAIL;
}

const OPEN_KEY = 0, KEY = 1, COLON = 2, OPEN_VALUE = 3, VALUE = 4, NEXT = 5;

/** Fin (incluse) de l'objet ou du tableau JSON valide qui commence en r, sinon FAIL. Itératif : pas de limite de pile. */
function containerEnd(t, r, memo) {
  if (memo[r] !== UNKNOWN) return memo[r];
  const stack = [];
  let start = r;
  let obj = t.charCodeAt(r) === 123;
  let state = obj ? OPEN_KEY : OPEN_VALUE;
  let p = r + 1;
  const fail = () => {
    memo[start] = FAIL;
    for (const f of stack) memo[f.start] = FAIL;
    return FAIL;
  };
  for (;;) {
    p = skipWs(t, p);
    if (p >= t.length) return fail();
    const c = t.charCodeAt(p);
    let closed = false;
    if (state === OPEN_KEY || state === KEY) {
      if (state === OPEN_KEY && c === 125) closed = true;
      else {
        if (c !== 34) return fail();
        const e = stringEnd(t, p, memo);
        if (e === FAIL) return fail();
        p = e + 1;
        state = COLON;
      }
    } else if (state === COLON) {
      if (c !== 58) return fail();
      p++;
      state = VALUE;
    } else if (state === NEXT) {
      if (c === 44) {
        p++;
        state = obj ? KEY : VALUE;
      } else if (c === (obj ? 125 : 93)) closed = true;
      else return fail();
    } else if (state === OPEN_VALUE && c === 93) {
      closed = true;
    } else if (c === 123 || c === 91) {
      const known = memo[p];
      if (known === FAIL) return fail();
      if (known !== UNKNOWN) {
        p = known + 1;
        state = NEXT;
      } else {
        stack.push({ start, obj });
        start = p;
        obj = c === 123;
        state = obj ? OPEN_KEY : OPEN_VALUE;
        p++;
      }
    } else {
      const e = c === 34 ? stringEnd(t, p, memo) + 1 : scalarEnd(t, p);
      if (e <= 0) return fail();
      p = e;
      state = NEXT;
    }
    if (closed) {
      memo[start] = p;
      if (!stack.length) return p;
      ({ start, obj } = stack.pop());
      p++;
      state = NEXT;
    }
  }
}

/** Premier objet ou tableau JSON valide du texte, en partant de chaque { ou [ dans l'ordre. */
function extractBalancedJSON(text) {
  const memo = new Int32Array(text.length).fill(UNKNOWN);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c !== 123 && c !== 91) continue;
    const end = containerEnd(text, i, memo);
    if (end === FAIL) continue;
    const parsed = tryParseObject(text.slice(i, end + 1));
    if (parsed) return parsed;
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
