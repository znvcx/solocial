// Estimation du coût IA selon la verbosité de la bulle : ce que coûte une heure de présence, niveau par niveau.
// Les probabilités sont celles du moteur de vie (services/tuning.js), dosées par les réglages fins :
// l'estimation suit le vrai comportement.
import { q } from '../db/index.js';
import { priceFor, costOf } from '../llm/pricing.js';
import { INTERVAL_MIN, AVG_LIKES_PER_TICK, DEFAULTS, verbosityOf, lifeShares, ambientCommentChance, lengthOf, LENGTHS } from './tuning.js';
import { engineSource, listKeyRows } from './settings.js';

// Hypothèse tant qu'il n'y a pas assez d'historique : un prompt de persona + contexte, une réponse courte.
const FALLBACK_TOKENS = { input: 900, output: 150 };
const MIN_CALLS_FOR_MEASURE = 20;

/** Nombre moyen d'actions par heure de présence, à un niveau donné. Les likes ne consomment aucun jeton. */
export function actionsPerHour(level, prefs = DEFAULTS) {
  const every = INTERVAL_MIN[level];
  if (!every) return { posts: 0, comments: 0, replies: 0, likes: 0, llmCalls: 0 };
  const ticks = 60 / every;
  const share = lifeShares(prefs);
  const posts = ticks * share.post;
  // Chaque post d'un membre peut attirer un commentaire d'un autre membre.
  const comments = ticks * share.comment + posts * ambientCommentChance(prefs);
  const replies = ticks * share.reply;
  const likes = ticks * share.likes * AVG_LIKES_PER_TICK;
  return { posts, comments, replies, likes, llmCalls: posts + comments + replies };
}

/** Jetons moyens par appel : mesurés sur l'historique de l'utilisateur quand il y en a assez. */
function tokenBasis(userId) {
  const r = q.one('SELECT SUM(calls) AS calls, SUM(input_tokens) AS input, SUM(output_tokens) AS output FROM ai_usage WHERE user_id = ?', userId);
  if (r?.calls >= MIN_CALLS_FOR_MEASURE) return { input: r.input / r.calls, output: r.output / r.calls, measured: true };
  return { ...FALLBACK_TOKENS, measured: false };
}

/** Niveaux de verbosité avec leurs volumes et leur coût estimé par heure de présence. */
export function activityEstimates(userId) {
  const prefs = verbosityOf(q.one('SELECT verbosity FROM users WHERE id = ?', userId));
  const measured = tokenBasis(userId);
  // Des messages plus courts ou plus longs changent surtout les jetons écrits (l'historique est supposé « normal »).
  const ratio = lengthOf(prefs).factor / LENGTHS[DEFAULTS.length].factor;
  const tokens = { ...measured, output: Math.round(measured.output * ratio) };
  const source = engineSource(userId);
  const keys = source ? listKeyRows(source.owner) : [];
  // Les membres sont répartis à parts égales entre les moteurs : on moyenne leurs tarifs.
  const prices = keys.map((k) => priceFor(k)).filter(Boolean);
  const costPerCall = prices.length ? prices.reduce((sum, p) => sum + costOf(p, tokens.input, tokens.output), 0) / prices.length : null;
  const round = (n) => Math.round(n * 10) / 10;

  return {
    currency: 'USD',
    prefs,
    basis: { ...tokens, costPerCall, pricedKeys: prices.length, unpricedKeys: keys.length - prices.length },
    levels: [0, 1, 2, 3].map((level) => {
      const a = actionsPerHour(level, prefs);
      return {
        level,
        posts: round(a.posts),
        comments: round(a.comments),
        replies: round(a.replies),
        likes: round(a.likes),
        llmCalls: round(a.llmCalls),
        costPerHour: costPerCall == null ? null : a.llmCalls * costPerCall,
      };
    }),
  };
}
