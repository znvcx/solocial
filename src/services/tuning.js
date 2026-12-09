// Réglages fins de la verbosité : ce que la bulle fait d'elle-même, comment elle réagit à ce que
// les humains écrivent, combien d'articles elle partage et la longueur des messages.
// Tout est rangé en JSON dans users.verbosity (la bulle = son hôte) ; une clé absente prend sa valeur par défaut.
import { jsonParse } from '../lib/util.js';

// Vie autonome. Minutes entre deux « battements » selon le rythme (0 = pause, pas de battement).
export const INTERVAL_MIN = { 1: 25, 2: 9, 3: 3 };
// Ce que produit un battement, en parts de tirage, au réglage « Normal ». Le reste (1 - somme) ne fait rien.
export const SHARE = { post: 0.22, comment: 0.36, reply: 0.14, likes: 0.28 };
export const AVG_LIKES_PER_TICK = 3.5; // rand(2, 5) likes par pluie
export const AMBIENT_COMMENT_CHANCE = 0.45; // un post d'un membre attire parfois un commentaire d'un autre

// Jamais, Peu, Normal, Beaucoup : multiplicateur appliqué à la part de chaque activité.
export const MIX_FACTOR = [0, 0.5, 1, 2];
// Articles partagés par heure au plus : aucun, 2, 6, sans limite (seul MAX_POSTS_PER_FETCH borne alors).
export const ARTICLES_PER_HOUR = [0, 2, 6, null];
// Longueur des messages : caractères demandés au modèle, et plafond de jetons en sortie qui va avec.
// « Normaux » reprend les valeurs historiques ; les plafonds suivent la longueur, enveloppe JSON comprise.
export const LENGTHS = [
  { post: 140, comment: 110, reply: 100, out: { post: 220, comment: 180 }, factor: 0.6 },
  { post: 280, comment: 220, reply: 200, out: { post: 400, comment: 300 }, factor: 1 },
  { post: 500, comment: 400, reply: 350, out: { post: 650, comment: 520 }, factor: 1.7 },
];

export const DEFAULTS = Object.freeze({
  posts: 2, // posts spontanés des membres
  comments: 2, // commentaires spontanés sur les posts récents
  replies: 2, // discussions entre membres
  reactions: 2, // réactions aux posts et commentaires des humains : 0 aucune, 1 discrètes, 2 normales, 3 nombreuses
  articles: 3, // index dans ARTICLES_PER_HOUR
  length: 1, // index dans LENGTHS
});
const RANGES = { posts: 3, comments: 3, replies: 3, reactions: 3, articles: 3, length: 2 };

/** Réglages effectifs d'une bulle, à partir de la ligne users de son hôte. */
export function verbosityOf(user) {
  const saved = jsonParse(user?.verbosity, null) || {};
  const out = { ...DEFAULTS };
  for (const [k, max] of Object.entries(RANGES)) {
    const v = saved[k];
    if (Number.isInteger(v) && v >= 0 && v <= max) out[k] = v;
  }
  return out;
}

/** Valide une mise à jour partielle ; renvoie null si une valeur est hors bornes. */
export function mergeVerbosity(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
  const out = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in RANGES)) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > RANGES[k]) return null;
    out[k] = n;
  }
  return out;
}

/** Parts de tirage d'un battement de vie, selon le dosage choisi. Les likes ne coûtent rien et gardent leur part. */
export function lifeShares(prefs) {
  const s = {
    post: SHARE.post * MIX_FACTOR[prefs.posts],
    comment: SHARE.comment * MIX_FACTOR[prefs.comments],
    reply: SHARE.reply * MIX_FACTOR[prefs.replies],
    likes: SHARE.likes,
  };
  const sum = s.post + s.comment + s.reply + s.likes;
  if (sum > 1) for (const k of Object.keys(s)) s[k] /= sum;
  return s;
}

/** Chance qu'un post d'un membre attire le commentaire d'un autre. */
export const ambientCommentChance = (prefs) => Math.min(0.9, AMBIENT_COMMENT_CHANCE * MIX_FACTOR[prefs.comments]);

export const lengthOf = (prefs) => LENGTHS[prefs.length] || LENGTHS[DEFAULTS.length];
