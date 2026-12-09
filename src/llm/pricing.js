// Tarifs publics connus, en dollars par million de jetons (entrée / sortie).
// Ils servent d'estimation : chaque moteur peut recevoir son propre tarif dans Réglages,
// et les fournisseurs changent leurs prix. Le préfixe le plus long l'emporte (gpt-5-mini avant gpt-5).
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
  demo: { demo: [0, 0] },
};

/** Tarif d'un modèle : [entrée, sortie] en $/M de jetons, ou null si on ne le connaît pas. */
export function knownPrice(provider, model) {
  const table = PRICES[provider];
  if (!table) return null;
  const m = String(model || '').toLowerCase();
  const hit = Object.keys(table)
    .filter((k) => m.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return hit ? table[hit] : null;
}

/** Tarif effectif d'un moteur : celui saisi par l'utilisateur, sinon la grille. */
export function priceFor({ provider, model, price_in: pin, price_out: pout }) {
  if (pin != null && pout != null) return { input: pin, output: pout, source: 'custom' };
  const k = knownPrice(provider, model);
  return k ? { input: k[0], output: k[1], source: 'known' } : null;
}

export const costOf = (price, input, output) => (price ? (input * price.input + output * price.output) / 1e6 : null);
