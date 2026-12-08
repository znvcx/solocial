// Filtres de mots-clés : un article écarté n'est ni partagé par les membres, ni listé, ni compté en non lu.
// Le test porte sur le titre et le résumé, sans casse ni accents, en début de mot : « crypto » écarte
// aussi « cryptomonnaie », mais pas « microcrypto ».
import { q, tx } from '../db/index.js';
import { norm } from '../lib/util.js';

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Règles d'un utilisateur, prêtes à tester. */
export function loadRules(userId) {
  return q.all('SELECT feed_id, term, mode FROM filters WHERE user_id = ?', userId).map((r) => ({
    feedId: r.feed_id,
    mode: r.mode,
    re: new RegExp(`(^|[^a-z0-9])${escapeRe(norm(r.term))}`),
  }));
}

/** Vrai si l'article doit être écarté par les règles. */
export function isFiltered(rules, feedId, title, summary) {
  const applicable = rules.filter((r) => r.feedId === null || r.feedId === feedId);
  if (!applicable.length) return false;
  const text = norm(`${title || ''} ${summary || ''}`);
  if (applicable.some((r) => r.mode === 'mute' && r.re.test(text))) return true;
  const only = applicable.filter((r) => r.mode === 'only');
  return only.length > 0 && !only.some((r) => r.re.test(text));
}

/** Recalcule l'état de tous les articles de l'utilisateur après un changement de règles. Renvoie le nombre d'écartés. */
export function applyFilters(userId) {
  const rules = loadRules(userId);
  const rows = q.all('SELECT id, feed_id, title, summary, filtered FROM articles WHERE user_id = ?', userId);
  let count = 0;
  tx(() => {
    for (const a of rows) {
      const f = isFiltered(rules, a.feed_id, a.title, a.summary) ? 1 : 0;
      count += f;
      if (f !== a.filtered) q.run('UPDATE articles SET filtered = ? WHERE id = ?', f, a.id);
    }
  });
  return count;
}
