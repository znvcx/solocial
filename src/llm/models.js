// Modèles qu'une clé permet d'utiliser, demandés au fournisseur.
import { PROVIDERS } from './index.js';
import { LLMError, httpError, redactSecret } from './errors.js';
import { knownPrice, learnPrices, perMillion, refreshPrices, vendorOf } from './pricing.js';
import { safeRequest } from '../lib/net.js';
import { BASE_URLS } from './providers/openai.js';

// Ni du texte, ni une conversation : images, voix, vecteurs, modération…
const NOT_CHAT = /embed|whisper|tts|dall-e|image|imagen|veo|lyria|banana|audio|realtime|live|moderation|transcri|sora|babbage|davinci|instruct|search|guard|ocr|voxtral|robotics|computer-use|deep-research|imagine|video|voice|multi-agent|aqa|playai|orpheus/i;
// Chez OpenAI, ceux-là ne répondent pas à l'adresse « chat/completions » utilisée ici.
const NOT_OPENAI_CHAT = /codex|-pro(-|$)|^(?!gpt-|o\d|chatgpt-)/i;

async function getJSON(provider, url, headers, apiKey) {
  const res = await safeRequest(url, { method: 'GET', headers, timeout: 20_000, maxBytes: 12 * 1024 * 1024 });
  if (res.ok) return res.json();
  if (res.status === 404) throw new LLMError('Ce serveur ne donne pas la liste de ses modèles.', { status: 404, provider });
  throw await httpError(provider, res, apiKey);
}

async function anthropic(apiKey) {
  const { data = [] } = await getJSON('anthropic', 'https://api.anthropic.com/v1/models?limit=1000', { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, apiKey);
  return data.map((m) => ({ id: m.id, name: m.display_name }));
}

async function gemini(apiKey) {
  const { models = [] } = await getJSON('gemini', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { 'x-goog-api-key': apiKey }, apiKey);
  return models
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
    .map((m) => ({ id: m.name.replace(/^models\//, ''), name: m.displayName }))
    .filter((m) => !NOT_CHAT.test(m.id));
}

async function openai(provider, vendor, apiKey, baseUrl) {
  const url = `${(baseUrl || BASE_URLS[provider] || BASE_URLS.openai).replace(/\/+$/, '')}/models`;
  const body = await getJSON(provider, url, apiKey ? { authorization: `Bearer ${apiKey}` } : {}, apiKey);
  return (Array.isArray(body) ? body : body.data || [])
    .filter((m) => typeof m?.id === 'string')
    .filter((m) => {
      if (vendor === 'openai_compatible') return !/embed|whisper/i.test(m.id);
      if (vendor === 'infomaniak') return !/embed|whisper|flux|photomaker|rerank|bge|minilm/i.test(m.id);
      if (vendor === 'openrouter') return !m.id.endsWith(':batch') && (m.architecture?.output_modalities || ['text']).join() === 'text';
      if (vendor === 'mistral') return m.capabilities?.completion_chat !== false && !NOT_CHAT.test(m.id);
      return m.active !== false && !NOT_CHAT.test(m.id) && !(vendor === 'openai' && NOT_OPENAI_CHAT.test(m.id));
    })
    .map((m) => ({ id: m.id, name: vendor === 'openrouter' ? m.name : null, aliases: m.aliases, pricing: vendor === 'openrouter' ? perMillion(m.pricing) : null }));
}

/** Liste triée : [{ id, name, price, suggested }]. price vaut null quand le tarif est inconnu. */
export async function listModels({ provider, apiKey, baseUrl }) {
  const vendor = vendorOf(provider, baseUrl);
  const prices = refreshPrices();
  let found;
  try {
    found = provider === 'anthropic' ? await anthropic(apiKey) : provider === 'gemini' ? await gemini(apiKey) : await openai(provider, vendor, apiKey, baseUrl);
  } catch (err) {
    if (err instanceof LLMError) {
      // Gemini et xAI signalent une clé fausse par un 400.
      const badKey = [401, 403].includes(err.status) || (err.status === 400 && /api key/i.test(err.message));
      throw badKey ? new LLMError(`${provider === 'openai_compatible' ? 'Ce serveur' : PROVIDERS[provider].label} refuse cette clé. Vérifie qu'elle est complète et toujours active.`, { status: err.status, provider }) : err;
    }
    throw new LLMError(`Impossible de lire la liste des modèles : ${redactSecret(err.message, apiKey)}`, { provider });
  }
  await prices;
  await learnPrices(vendor, found);
  const advised = PROVIDERS[provider].models;
  const seen = new Set();
  return found
    .filter((m) => m.id.length <= 120 && !seen.has(m.id) && seen.add(m.id))
    .map((m) => {
      const price = m.pricing
        ? { input: m.pricing[0], output: m.pricing[1], source: 'openrouter' }
        : knownPrice(vendor, m.id);
      return { id: m.id, name: m.name && m.name !== m.id ? m.name : null, price, suggested: advised.includes(m.id) };
    })
    .sort((a, b) => b.suggested - a.suggested || (a.suggested ? advised.indexOf(a.id) - advised.indexOf(b.id) : a.id.localeCompare(b.id, 'fr', { numeric: true })));
}
