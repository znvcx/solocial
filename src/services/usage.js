// Consommation des moteurs IA : jetons comptés à chaque appel, coût estimé à la lecture
// (un tarif corrigé dans Réglages s'applique donc aussi à l'historique).
import { q } from '../db/index.js';
import { priceFor, costOf, vendorOf } from '../llm/pricing.js';
import { keyLabel } from './settings.js';

const DAY_MS = 86_400_000;
const dayOf = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

export function recordUsage(userId, ai, usage) {
  if (!usage || !ai?.id) return;
  // Le moteur est retrouvé par son uuid (key_id peut être réutilisé), et rangé sous son fournisseur tarifaire.
  const key = q.one('SELECT uuid, provider, base_url FROM ai_keys WHERE id = ? AND user_id = ?', ai.id, userId);
  if (!key) return;
  const input = Math.max(0, Math.round(usage.input || 0));
  const output = Math.max(0, Math.round(usage.output || 0));
  q.run(
    `INSERT INTO ai_usage (user_id, key_id, key_uuid, provider, model, day, calls, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT (user_id, key_id, key_uuid, model, day) DO UPDATE SET
       calls = calls + 1, input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens`,
    userId,
    ai.id,
    key.uuid,
    vendorOf(key.provider, key.base_url),
    ai.model,
    dayOf(),
    input,
    output
  );
}

/**
 * Coût d'une ligne de consommation, au tarif actuel de son moteur (null si on ne le connaît pas).
 * keys : les moteurs actuels, par uuid.
 * Le tarif personnalisé ne vaut que pour le modèle actuel du moteur.
 */
export function rowCost(keys, r) {
  const key = r.key_uuid ? keys.get(r.key_uuid) : null;
  const price = key && key.model === r.model ? priceFor(key) : priceFor({ provider: r.provider, model: r.model, base_url: key?.base_url });
  return costOf(price, r.input_tokens, r.output_tokens);
}

const empty = () => ({ calls: 0, input: 0, output: 0, cost: 0, unpriced: 0 });
function add(acc, row, cost) {
  acc.calls += row.calls;
  acc.input += row.input_tokens;
  acc.output += row.output_tokens;
  if (cost == null) acc.unpriced += row.calls;
  else acc.cost += cost;
}

/** Résumé pour la page Réglages : par moteur et par période, plus une série quotidienne sur 30 jours. */
export function usageSummary(userId, days = 30) {
  const keys = new Map(q.all('SELECT * FROM ai_keys WHERE user_id = ?', userId).map((k) => [k.uuid, k]));
  const rows = q.all('SELECT * FROM ai_usage WHERE user_id = ? ORDER BY day', userId);
  const today = dayOf();
  const since7 = dayOf(Date.now() - 6 * DAY_MS);
  const sinceN = dayOf(Date.now() - (days - 1) * DAY_MS);

  const periods = () => ({ today: empty(), week: empty(), month: empty(), all: empty() });
  const totals = periods();
  const byKey = new Map();
  const series = new Map();
  for (let i = days - 1; i >= 0; i--) series.set(dayOf(Date.now() - i * DAY_MS), empty());

  for (const r of rows) {
    const key = r.key_uuid ? keys.get(r.key_uuid) : null;
    const cost = rowCost(keys, r);
    const id = r.key_uuid || `ancien:${r.key_id}`;
    let k = byKey.get(id);
    if (!k) {
      k = {
        keyId: id, // interne, retiré avant l'envoi
        label: key ? keyLabel(key) : `${keyLabel({ provider: r.provider, model: r.model })} (supprimé)`,
        deleted: !key,
        ...periods(),
      };
      byKey.set(id, k);
    }
    for (const target of [totals, k]) {
      add(target.all, r, cost);
      if (r.day >= sinceN) add(target.month, r, cost);
      if (r.day >= since7) add(target.week, r, cost);
      if (r.day === today) add(target.today, r, cost);
    }
    if (series.has(r.day)) add(series.get(r.day), r, cost);
  }

  // Les moteurs branchés apparaissent même sans consommation, avec leur tarif.
  for (const key of keys.values()) {
    if (!byKey.has(key.uuid)) byKey.set(key.uuid, { keyId: key.uuid, label: keyLabel(key), deleted: false, ...periods() });
  }
  // Identifiant public du moteur (null pour un moteur supprimé) à la place de la clé interne.
  const list = [...byKey.values()].map(({ keyId, ...k }) => {
    const key = keys.get(keyId);
    return { ...k, id: key?.uuid ?? null, price: key ? priceFor(key) : null };
  });
  list.sort((a, b) => a.deleted - b.deleted || b.month.cost - a.month.cost || b.all.calls - a.all.calls);

  return {
    currency: 'USD',
    totals,
    keys: list,
    days: [...series].map(([day, v]) => ({ day, ...v })),
  };
}
