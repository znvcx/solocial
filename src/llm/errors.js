export class LLMError extends Error {
  constructor(message, { status = 0, provider = '', fatal = false, badOutput = false, budget = false } = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
    this.provider = provider;
    // fatal : inutile de réessayer (clé refusée, modèle inconnu…)
    this.fatal = fatal;
    // badOutput : l'appel a abouti (et a été facturé) mais la réponse est inutilisable.
    this.badOutput = badOutput;
    // budget : refusé avant l'appel, un plafond de dépense est atteint (rien n'a été facturé).
    this.budget = budget;
  }
}

const NAMES = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', openai_compatible: 'ton serveur compatible OpenAI' };

export function redactSecret(text, apiKey) {
  let out = String(text || '');
  if (apiKey && apiKey.length >= 4) out = out.replaceAll(apiKey, '***');
  return out
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    .replace(/\bsk-(?:proj-|ant-[a-z0-9-]+-)?[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}/g, 'AIza***');
}

export async function httpError(provider, res, apiKey = '') {
  let detail = '';
  try {
    const body = await res.json();
    detail = body?.error?.message || body?.message || JSON.stringify(body).slice(0, 200);
  } catch {
    detail = res.statusText;
  }
  detail = redactSecret(detail, apiKey);
  const who = NAMES[provider] || provider;
  const s = res.status;
  let message;
  if (s === 401 || s === 403) message = `${who} a refusé la clé API (${s}). Vérifie-la dans Réglages.`;
  else if (s === 404) message = `${who} ne connaît pas ce modèle (${s}). Vérifie son nom dans Réglages.`;
  else if (s === 429) message = `${who} limite le débit ou ton crédit est épuisé (429).`;
  else if (s === 400) message = `${who} a rejeté la requête (400) : ${detail}`;
  else message = `${who} a répondu ${s} : ${detail}`;
  return new LLMError(message, { status: s, provider, fatal: [400, 401, 403, 404].includes(s) });
}
