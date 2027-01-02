// Tarifs des modèles, en dollars par million de jetons (entrée / sortie).
//
// Les API d'Anthropic, OpenAI, Google ou Mistral listent leurs modèles sans leurs prix. Le catalogue public
// d'OpenRouter les donne, sans clé : il est relu une fois par jour et gardé dans le dossier de données.
// Chaque moteur peut aussi recevoir son propre tarif, qui passe devant.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { safeRequest } from '../lib/net.js';
import { pool } from '../lib/util.js';

// Grille de secours, pour un modèle absent du catalogue ou tant que celui-ci n'a jamais pu être lu.
const PRICES = {
  anthropic: {
    'claude-fable-5-2': [8, 40],
    'claude-fable-5': [10, 50],
    'claude-opus-5-5': [4, 20],
    'claude-opus-5': [5, 25],
    'claude-opus-4': [5, 25],
    'claude-sonnet-5': [2, 10],
    'claude-sonnet-4': [3, 15],
    'claude-haiku-5-5': [0.1, 0.5],
    'claude-haiku-4-5': [1, 5],
  },
  openai: {
    'gpt-6.2-astra': [8, 40],
    'gpt-6.2-sol': [2, 10],
    'gpt-6.1-terra': [1, 5],
    'gpt-6-luna': [0.1, 0.5],
    'gpt-5-nano': [0.05, 0.4],
    'gpt-5-mini': [0.25, 2],
    'gpt-5': [1.25, 10],
    'gpt-4.1-nano': [0.1, 0.4],
    'gpt-4.1-mini': [0.4, 1.6],
    'gpt-4.1': [2, 8],
    'gpt-4o-mini': [0.15, 0.6],
    'gpt-4o': [2.5, 10],
  },
  gemini: {
    'gemini-3.5-flash-lite': [0.3, 2.5],
    'gemini-2.5-flash-lite': [0.1, 0.4],
    'gemini-2.5-flash': [0.3, 2.5],
    'gemini-2.5-pro': [1.25, 10],
  },
  xai: {
    'grok-4.3': [1.25, 2.5],
    'grok-4.5': [2, 6],
    'grok-4.6': [2, 6],
    'grok-4.7': [2, 6],
  },
  // Tarifs en francs d'Infomaniak, convertis à 0,80 franc le dollar.
  infomaniak: {
    'mistralai/mistral-small-4-119b-2603': [0.25, 0.9375],
    'mistralai/ministral-3-14b-instruct-2512': [0.375, 0.5],
    'qwen/qwen3-5-397b-a17b-fp8': [1, 4.5],
    'qwen/qwen3-8-27b-fp8': [0.5, 3.75],
    'swiss-ai/apertus-v1-5-70b': [0.875, 3.125],
  },
  demo: { demo: [0, 0] },
};
// Nos fournisseurs et leur nom dans le catalogue.
const VENDORS = { anthropic: 'anthropic', openai: 'openai', gemini: 'google', mistral: 'mistralai', xai: 'x-ai' };

// Modèles ouverts : plusieurs hébergeurs, chacun son prix. Ici, l'hébergeur à chercher et le début du nom au catalogue.
const HOSTS = { mistral: ['mistral', 'mistralai/'], deepseek: ['deepseek', 'deepseek/'], groq: ['groq', ''] };

// Serveurs « compatibles OpenAI » connus : leur adresse dit de quel fournisseur il s'agit.
const SERVERS = {
  'api.openai.com': 'openai',
  'api.mistral.ai': 'mistral',
  'openrouter.ai': 'openrouter',
  'api.groq.com': 'groq',
  'api.deepseek.com': 'deepseek',
  'api.grok.com': 'xai',
  'api.x.ai': 'xai',
  'api.infomaniak.com': 'infomaniak',
};
/** Le fournisseur réel derrière un moteur, pour son tarif et le tri de ses modèles. */
export function vendorOf(provider, baseUrl) {
  if (provider !== 'openai_compatible') return provider;
  try {
    return SERVERS[new URL(baseUrl).hostname] || provider;
  } catch {
    return provider;
  }
}

const DAY = 86_400_000;
const file = path.join(config.dataDir, 'prices.json');
// models : nom → [entrée, sortie, poids ouverts ?, nom exact]. hosts : « fournisseur/modèle » → [entrée, sortie, relevé le],
// redemandé avec la liste des modèles quand il a plus d'un jour.
let book = { at: 0, models: {}, hosts: {} };
try {
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (saved?.models && saved.hosts) book = saved;
} catch {
  // Premier démarrage, ou fichier illisible : il sera réécrit.
}

/** « claude-opus-5.5 » et « claude-opus-5-5 » désignent le même modèle. */
const same = (id) => String(id || '').toLowerCase().replace(/^~/, '').replaceAll('.', '-');
const undated = (id) => id.replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '');

/** Prix par jeton d'une réponse d'API, en [entrée, sortie] par million ; null s'il manque ou varie (valeur négative). */
export function perMillion(pricing) {
  const [i, o] = [pricing?.prompt, pricing?.completion].map((v) => (v == null || v === '' ? NaN : Number((Number(v) * 1e6).toFixed(4))));
  return i >= 0 && o >= 0 ? [i, o] : null;
}

const getJSON = async (url) => {
  const res = await safeRequest(url, { method: 'GET', timeout: 10_000, maxBytes: 12 * 1024 * 1024 });
  if (!res.ok) throw new Error(`réponse ${res.status}`);
  return res.json();
};

/** Prix d'un modèle chez un hébergeur précis. Une promotion d'OpenRouter ne vaut pas en direct : elle est ignorée. */
async function hostPrice(host, name) {
  const { data } = await getJSON(`${config.pricesUrl}/${name.split('/').map(encodeURIComponent).join('/')}/endpoints`);
  const all = (data?.endpoints || [])
    .filter((e) => {
      const [h, ...variant] = String(e.tag).split('/');
      return h === host && !Number(e.pricing?.discount) && !/contributor|flex|batch|spot/.test(variant.join('/'));
    })
    .map((e) => perMillion(e.pricing))
    .filter(Boolean);
  // Le moins cher des tarifs restants est le tarif normal : les autres ajoutent une région ou une priorité.
  return all.sort((a, b) => a[0] + a[1] - b[0] - b[1])[0] || null;
}

/** Complète les tarifs d'une liste de modèles : noms de remplacement (« latest ») et modèles ouverts. */
export async function learnPrices(provider, models) {
  if (!config.pricesUrl) return;
  const missing = models.filter((m) => {
    const h = book.hosts[`${provider}/${same(m.id)}`];
    return h ? Date.now() - h[2] > DAY : !knownPrice(provider, m.id);
  }).slice(0, 80);
  const asked = new Map();
  let changed = false;
  await pool(missing, 6, async (m) => {
    for (const id of [m.id, ...(Array.isArray(m.aliases) ? m.aliases : [])]) {
      let p = catalogPrice(provider, id);
      let name = null;
      if (!p && HOSTS[provider]) {
        const [host, prefix] = HOSTS[provider];
        name = book.models[prefix + same(id)]?.[3];
        if (!name) continue;
        if (!asked.has(name)) asked.set(name, hostPrice(host, name).catch(() => null));
        const h = await asked.get(name);
        p = h && { input: h[0], output: h[1] };
      }
      if (!p) continue;
      book.hosts[`${provider}/${same(m.id)}`] = [p.input, p.output, Date.now()];
      changed = true;
      return;
    }
  });
  if (changed) save();
}
const save = () => {
  try {
    fs.writeFileSync(file, JSON.stringify(book));
  } catch (err) {
    console.warn(`[tarifs] Non enregistrés : ${err.message}`);
  }
};

let pending = null;
let retryAt = 0;
/** Relit le catalogue s'il a plus d'un jour. Ne lève jamais : sans réseau, les derniers tarifs connus restent. */
export function refreshPrices() {
  if (!config.pricesUrl || Date.now() - book.at < DAY || Date.now() < retryAt) return Promise.resolve();
  pending ||= (async () => {
    try {
      const models = {};
      for (const m of (await getJSON(config.pricesUrl)).data || []) {
        const p = perMillion(m.pricing);
        // Troisième valeur : poids ouverts, donc hébergé par des tiers à d'autres prix que chez son auteur.
        if (p && typeof m.id === 'string') models[same(m.id)] = [...p, m.is_open_weight ? 1 : 0, m.id];
      }
      if (!Object.keys(models).length) throw new Error('catalogue vide');
      book = { at: Date.now(), models, hosts: book.hosts };
      save();
    } catch (err) {
      retryAt = Date.now() + 10 * 60_000;
      console.warn(`[tarifs] Catalogue non relu : ${err.message}`);
    } finally {
      pending = null;
    }
  })();
  return pending;
}

const pick = (p, source) => ({ input: p[0], output: p[1], source });

/** Tarif du catalogue quand il vaut pour ce fournisseur : OpenRouter lui-même, ou un modèle propre à son auteur. */
function catalogPrice(provider, model) {
  const id = same(model);
  for (const n of [id, undated(id)]) {
    if (provider === 'openrouter' && book.models[n]) return pick(book.models[n], 'openrouter');
    const p = VENDORS[provider] && book.models[`${VENDORS[provider]}/${n}`];
    if (p && !p[2]) return pick(p, 'openrouter');
  }
  return null;
}

const GRID = Object.fromEntries(Object.entries(PRICES).map(([p, table]) => [p, Object.fromEntries(Object.entries(table).map(([m, v]) => [same(m), v]))]));

/** Grille de secours : le nom exact, ou le préfixe le plus long tant que le catalogue n'a jamais été lu (gpt-5-mini avant gpt-5). */
function gridPrice(provider, id) {
  const table = GRID[provider];
  if (!table) return null;
  const near = book.at ? null : Object.keys(table).filter((k) => id.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  return table[id] || table[undated(id)] || table[near] || null;
}

/** Tarif public d'un modèle : { input, output, source }, ou null si on ne le connaît pas. */
export function knownPrice(provider, model) {
  const id = same(model);
  const hit = book.hosts[`${provider}/${id}`];
  const last = gridPrice(provider, id);
  return catalogPrice(provider, model) || (hit && pick(hit, 'openrouter')) || (last ? pick(last, 'known') : null);
}

/** Tarif effectif d'un moteur : celui saisi à la main, sinon le tarif public. */
export function priceFor({ provider, model, base_url: baseUrl, price_in: pin, price_out: pout }) {
  if (pin != null && pout != null) return { input: pin, output: pout, source: 'custom' };
  return knownPrice(vendorOf(provider, baseUrl), model);
}

export const costOf = (price, input, output) => (price ? (input * price.input + output * price.output) / 1e6 : null);
