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
  const key = q.one('SELECT uuid, user_id, provider, base_url FROM ai_keys WHERE id = ? AND (user_id = ? OR user_id IS NULL)', ai.id, userId);
  if (!key) return;
  const input = Math.max(0, Math.round(usage.input || 0));
  const output = Math.max(0, Math.round(usage.output || 0));
  q.run(
    `INSERT INTO ai_usage (user_id, key_id, key_uuid, provider, model, day, calls, input_tokens, output_tokens, instance) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT (user_id, key_id, key_uuid, model, day) DO UPDATE SET
       calls = calls + 1, input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens`,
    userId,
    ai.id,
    key.uuid,
    vendorOf(key.provider, key.base_url),
    ai.model,
    dayOf(),
    input,
    output,
    key.user_id === null ? 1 : 0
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

/** Les moteurs qui donnent son tarif à la consommation d'une personne : les siens et ceux de l'instance. */
export const pricingKeys = (userId) => new Map(q.all('SELECT * FROM ai_keys WHERE user_id IS ? OR user_id IS NULL', userId).map((k) => [k.uuid, k]));

/** Dépense de chaque compte sur les clés de l'instance, sur le mois civil en cours (UTC) : id → { cost, calls }. */
export function instanceSpending() {
  const today = dayOf();
  const keys = pricingKeys(null);
  const out = new Map();
  for (const r of q.all('SELECT * FROM ai_usage WHERE instance = 1 AND day >= ? AND day <= ?', `${today.slice(0, 7)}-01`, today)) {
    const acc = out.get(r.user_id) || { cost: 0, calls: 0 };
    acc.cost += rowCost(keys, r) ?? 0;
    acc.calls += r.calls;
    out.set(r.user_id, acc);
  }
  return out;
}

/**
 * Résumé par moteur et par période, plus une série quotidienne sur 30 jours :
 * pour une personne (Réglages), ou pour les clés de l'instance, tous comptes confondus (userId null, Admin).
 */
export function usageSummary(userId, days = 30) {
  const keys = pricingKeys(userId);
  const rows = userId === null ? q.all('SELECT * FROM ai_usage WHERE instance = 1 ORDER BY day') : q.all('SELECT * FROM ai_usage WHERE user_id = ? ORDER BY day', userId);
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
        label: `${key ? keyLabel(key) : `${keyLabel({ provider: r.provider, model: r.model })} (supprimé)`}${r.instance && userId !== null ? ' (clé de l’instance)' : ''}`,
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
    if (key.user_id !== userId) continue;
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
