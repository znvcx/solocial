// Plafonds de dépense IA, vérifiés avant chaque appel : une bulle qui s'emballe ne vide pas un crédit.
// La dépense est la même estimation que la page Consommation (jetons comptés × tarif du moteur).
// Un appel autorisé juste sous le plafond peut le dépasser du prix de cet appel (quelques centimes au plus).
import { q } from '../db/index.js';
import { LLMError } from '../llm/errors.js';
import { emit } from '../lib/events.js';
import { humanIds } from '../lib/bubble.js';
import { rowCost, pricingKeys, instanceSpending } from './usage.js';
import { engineSource } from './settings.js';
import { getRuntimeConfig } from './appConfig.js';

export const WARN_RATIO = 0.8; // alerte à 80 % d'un plafond
export const MAX_BUDGET = 100_000;

const dayOf = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

/** Prochaine remise à zéro : minuit UTC pour le plafond du jour, le 1er du mois suivant pour celui du mois. */
function resetOf(kind, t = Date.now()) {
  const d = new Date(t);
  const next = kind === 'daily' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  return new Date(next).toISOString();
}

/** Dépense estimée du jour et du mois civil en cours (UTC), au tarif actuel de chaque moteur. */
export function spending(userId) {
  const today = dayOf();
  const keys = pricingKeys(userId);
  // Borné au jour courant : une ligne datée du futur (horloge corrigée) ne doit pas bloquer le mois en cours.
  const rows = q.all('SELECT * FROM ai_usage WHERE user_id = ? AND day >= ? AND day <= ?', userId, `${today.slice(0, 7)}-01`, today);
  const out = { today: 0, month: 0, unpriced: 0 };
  for (const r of rows) {
    const cost = rowCost(keys, r);
    if (cost == null) {
      out.unpriced += r.calls;
      continue;
    }
    out.month += cost;
    if (r.day === today) out.today += cost;
  }
  return out;
}

const capsOf = (userId) =>
  q.one('SELECT budget_daily, budget_monthly, instance_admin, EXISTS (SELECT 1 FROM ai_keys k WHERE k.user_id = users.id) AS own FROM users WHERE id = ?', userId);

/** Plafond mensuel que l'administrateur a posé sur les clés de l'instance ; il ne vaut ni pour lui, ni pour qui a sa propre clé. */
const instanceCap = (u) => (u.own || u.instance_admin ? 0 : getRuntimeConfig('integrations.instanceMonthlyBudget', 0));
const instanceSpent = () => [...instanceSpending().values()].reduce((sum, r) => sum + r.cost, 0);

/** État du budget d'une personne : plafonds, dépense, plafond atteint (blocked) ou proche (warn). */
export function budgetState(userId) {
  const u = capsOf(userId);
  if (!u) return null;
  const shared = instanceCap(u);
  const s = spending(userId);
  const caps = [
    ['monthly', s.month, u.budget_monthly],
    ['daily', s.today, u.budget_daily],
  ];
  const hit = (shared > 0 && instanceSpent() >= shared && ['instance']) || caps.find(([, spent, cap]) => cap != null && spent >= cap);
  const near = !hit && caps.find(([, spent, cap]) => cap != null && spent >= cap * WARN_RATIO);
  return {
    currency: 'USD',
    daily: u.budget_daily,
    monthly: u.budget_monthly,
    today: s.today,
    month: s.month,
    unpriced: s.unpriced,
    blocked: hit ? hit[0] : null,
    warn: near ? near[0] : null,
    resetsAt: hit ? resetOf(hit[0]) : null,
  };
}

/** Ce qu'un proche en voit : que la bulle est à l'arrêt, et jusqu'à quand. Jamais les montants. */
export const sharedBudget = (state) => ({ blocked: state?.blocked ?? null, resetsAt: state?.resetsAt ?? null });

const uncapped = (u) => !u || (u.budget_daily == null && u.budget_monthly == null && !instanceCap(u));

/** La bulle est-elle à l'arrêt ? On regarde le budget de qui paierait l'appel (voir engineSource). */
export function isBlocked(bubbleId) {
  const userId = engineSource(bubbleId)?.payer ?? bubbleId;
  return !uncapped(capsOf(userId)) && !!budgetState(userId).blocked;
}

/** Prévient la personne, et sa bulle quand elle en est l'hôte (sans les montants). */
export function emitBudget(userId, state) {
  const shared = sharedBudget(state);
  // Un proche qui a sa propre clé n'est pas arrêté par le budget de l'hôte.
  for (const id of humanIds(userId)) if (id !== userId && engineSource(userId, id)?.payer === userId) emit(id, 'ai:budget', shared);
  emit(userId, 'ai:budget', { ...shared, warn: state.warn });
}

/** Une alerte par palier et par période : pas de toast à chaque appel refusé. */
function notice(userId, state) {
  const kind = state.blocked || state.warn;
  if (!kind) return;
  const period = kind === 'daily' ? dayOf() : dayOf().slice(0, 7);
  const tag = `${state.blocked ? 'block' : 'warn'}:${kind}:${period}`;
  const r = q.run('UPDATE users SET budget_notice = ? WHERE id = ? AND (budget_notice IS NULL OR budget_notice <> ?)', tag, userId, tag);
  if (r.changes) emitBudget(userId, state);
}

/** Avant un appel au modèle : refuse si un plafond est atteint (LLMError budget, sans nouvel essai). */
export function checkBudget(userId) {
  if (uncapped(capsOf(userId))) return;
  const state = budgetState(userId);
  notice(userId, state);
  if (!state.blocked) return;
  const what = { daily: 'du jour', monthly: 'du mois', instance: 'de l’instance' }[state.blocked];
  const err = new LLMError(`Budget IA ${what} atteint : la bulle se tait jusqu’à la remise à zéro.`, { budget: true });
  err.resetsAt = state.resetsAt;
  throw err;
}

/** Valide un plafond saisi : vide = aucun plafond. */
export function readCap(v) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= MAX_BUDGET ? Math.round(n * 100) / 100 : undefined;
}
