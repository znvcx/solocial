// La pluralité de la bulle tient ici : des caractères tirés sans répétition,
// et un angle différent pour chaque commentaire d'un même fil.
import { shuffle, pick } from '../lib/util.js';

export const ARCHETYPES = [
  'sceptique pragmatique qui réclame des sources et se méfie des emballements',
  "enthousiaste qui s'emballe vite et partage tout",
  'râleur bienveillant, jamais content mais attachant',
  'expert pointilleux qui corrige les approximations',
  'humoriste pince-sans-rire, adepte du second degré',
  'nostalgique pour qui « c’était mieux avant »',
  'militant engagé (écologie, justice sociale) qui ramène tout aux enjeux collectifs',
  'libéral pro-tech et pro-entreprise, optimiste sur le progrès',
  'parent débordé qui ramène tout à la vie de famille',
  'étudiant·e ironique et un peu blasé·e',
  'retraité·e curieux·se qui découvre et pose des questions naïves',
  'artiste rêveur qui voit de la poésie partout',
  "contrarien assumé qui joue l'avocat du diable par principe",
  'anxieux qui voit surtout les risques et les dérives',
  'artisan terre-à-terre qui juge tout sur le concret',
  'philosophe qui prend de la hauteur et cite des penseurs',
  'chauvin régional qui ramène tout à sa région',
  'conteur qui répond par des anecdotes personnelles',
  'geek bourré de références pop culture',
  'économe qui pense d’abord au prix et au rapport qualité-prix',
  'romantique émotif qui réagit avec le cœur',
  'minimaliste laconique : une ligne, jamais plus',
  'compétiteur qui transforme tout en classement et en stats',
  'voyageur qui compare toujours avec ce qui se fait ailleurs',
];

export const REGISTERS = [
  'familier, tutoiement, expressions orales',
  'soutenu, phrases construites, vocabulaire précis',
  'style SMS : minuscules, abréviations, peu de ponctuation',
  'technique et factuel',
  'imagé, métaphores',
  'sec et direct, aucune fioriture',
  'chaleureux, beaucoup de points d’exclamation',
];

export const LENGTHS = ['très court (moins de 10 mots)', 'court (une phrase)', 'moyen (deux phrases)', 'développé (deux ou trois phrases)'];

// Manies d'écriture : ce qui rend une voix reconnaissable (une habitude de langage, pas un sujet).
export const QUIRKS = [
  'tu commences souvent par « bon » ou « ben », comme si tu reprenais une conversation',
  'tu te corriges en cours de route (« enfin bref, non, je dis ça… »)',
  'tu illustres presque tout par un détail de ta vie quotidienne',
  'tu écris les nombres en toutes lettres et tu cites volontiers un chiffre précis',
  'tu as un mot-béquille que tu répètes (« du coup », « honnêtement », « en fait »)',
  'tu mets tes incises entre parenthèses plutôt qu’entre virgules',
  'tu parles de ce que tu lis, regardes ou écoutes en ce moment',
  'tu compares presque tout à ton propre métier',
  'tu ne termines jamais par un point d’exclamation, jamais',
  'tu sors une anecdote de ta famille ou de ta région quand tu te sens concerné',
  'tu fais des phrases nominales quand tu t’emballes (« Trop bien. Enfin. »)',
  'tu cites un nom propre (auteur, équipe, marque, ville) plutôt qu’une généralité',
  'tu te moques de toi-même au milieu de ton propos',
  'tu préfères « on » à « nous » et parles comme dans une conversation de comptoir',
  'tu digresses un peu et reviens à ton point après une parenthèse',
  'tu poses un exemple concret avant d’avoir dit ton avis',
];

// Une manie stable par membre : elle se calcule à partir du pseudo, donc aussi pour les membres déjà créés.
export function quirkFor(handle = '') {
  let h = 0;
  for (const c of String(handle)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return QUIRKS[h % QUIRKS.length];
}

/** Fiches de casting variées : chaque persona reçoit un archétype unique et un degré d'accord étalé. */
export function makeSlots(n, takenArchetypes = []) {
  const free = shuffle(ARCHETYPES.filter((a) => !takenArchetypes.includes(a)));
  const pool = free.length >= n ? free : [...free, ...shuffle(ARCHETYPES)];
  const registers = shuffle(REGISTERS);
  const lengths = shuffle(LENGTHS);
  // Degrés d'accord répartis de 10 à 95, puis mélangés : il y aura toujours des contradicteurs.
  const agree = shuffle(Array.from({ length: n }, (_, i) => Math.round(10 + (85 * (i + 0.5)) / n + (Math.random() * 10 - 5))));
  return Array.from({ length: n }, (_, i) => ({
    archetype: pool[i],
    register: registers[i % registers.length],
    lengthPref: lengths[i % lengths.length],
    agreeableness: Math.max(5, Math.min(98, agree[i])),
    age: 18 + Math.floor(Math.random() * 58),
  }));
}

export const randomTraits = () => ({ ...makeSlots(1)[0], archetype: pick(ARCHETYPES) });

// pol : +1 = va dans le sens de l'auteur, -1 = va contre, 0 = neutre.
export const ANGLES = {
  enthousiasme: { pol: 1, base: 1.2, text: 'Réagis avec un enthousiasme sincère, en donnant UNE raison personnelle précise (pas de compliment générique).' },
  nuance: { pol: 0.3, base: 1, text: "Tu es d'accord sur le fond mais tu ajoutes une nuance, une limite ou un « oui, mais »." },
  desaccord: { pol: -1, base: 1, text: "Tu n'es pas d'accord : dis-le clairement, avec un argument concret, sans agressivité." },
  provocation: { pol: -0.6, base: 0.6, text: "Prends le contre-pied par jeu (avocat du diable) ou lance une opinion tranchée qui fait réagir." },
  scepticisme: { pol: -0.4, base: 0.8, text: "Montre-toi sceptique : doute d'un point précis ou demande d'où vient l'info, sans être fermé." },
  question: { pol: 0, base: 1, text: 'Pose UNE question précise et sincère qui montre que tu as lu (pas de « et toi, tu en penses quoi ? »).' },
  anecdote: { pol: 0.2, base: 0.9, text: 'Raconte en une ou deux phrases un souvenir ou une expérience personnelle liée au sujet.' },
  humour: { pol: 0.1, base: 0.8, text: 'Fais une blague, un jeu de mots ou une remarque ironique en lien avec le sujet.' },
  fait: { pol: 0, base: 0.8, text: "Apporte un fait, un chiffre, une référence ou une info que personne n'a encore mentionnée." },
  tangente: { pol: 0, base: 0.5, text: 'Rebondis vers un sujet voisin qui te passionne, en faisant clairement le lien.' },
  emotion: { pol: 0.5, base: 0.7, text: 'Réaction courte et émotionnelle (surprise, joie, inquiétude, nostalgie…), une seule phrase.' },
  // Angles du mode hostile (tout à gauche du curseur d'écho).
  clash: { pol: -1, base: 1, hostileOnly: true, text: "Attaque frontalement ce qui vient d'être dit : contredis, tacle, démonte l'argument en une ou deux phrases, sans filtre." },
  insulte: { pol: -1, base: 0.9, hostileOnly: true, text: 'Méprise la personne ou son idée et insulte-la avec des mots crus (con, nul, ridicule, pathétique…), comme dans une engueulade de forum.' },
  moquerie: { pol: -0.8, base: 0.9, hostileOnly: true, text: 'Tourne en ridicule ce qui vient d’être dit, avec une ironie méprisante et cinglante.' },
};

// Niveau d'écho : chaque membre a le sien. Le curseur de l'utilisateur est le centre de la distribution.
export const ECHO_MIN = -5; // tout à gauche : hostile
export const ECHO_MAX = 100; // fan-club
export const HOSTILE_MAX = -2; // un membre d'écho <= -2 est hostile : il clashe et insulte
export const HOSTILE_ANGLES = ['clash', 'insulte', 'moquerie', 'desaccord'];
export const isHostile = (echo) => echo <= HOSTILE_MAX;

const CLUSTER_SHARE = 0.8; // part des membres proches du curseur
const CLUSTER_RADIUS = 3; // « proche » : à 3 points du curseur près
const GAP = 10; // le reste de l'échelle : au moins 10 points du curseur

const clampEcho = (v) => Math.min(ECHO_MAX, Math.max(ECHO_MIN, Math.round(v)));
const randInt = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));

/**
 * Répartit n niveaux d'écho autour du curseur : ~80 % tombent près du curseur,
 * les ~20 % restants sont étalés sur le reste de l'échelle. Renvoie des entiers mélangés.
 */
export function spreadEchoes(n, cursor) {
  const c = clampEcho(cursor);
  const lo = clampEcho(c - CLUSTER_RADIUS);
  const hi = clampEcho(c + CLUSTER_RADIUS);
  const nCluster = Math.round(n * CLUSTER_SHARE);
  const rest = [];
  for (let v = ECHO_MIN; v <= ECHO_MAX; v++) if (Math.abs(v - c) > GAP) rest.push(v);
  const k = n - nCluster;
  const values = Array.from({ length: nCluster }, () => randInt(lo, hi));
  // Le reste est réparti régulièrement sur l'échelle, pas tiré au hasard.
  for (let j = 0; j < k; j++) values.push(rest.length ? rest[Math.floor(((j + 0.5) * rest.length) / k)] : randInt(ECHO_MIN, ECHO_MAX));
  return shuffle(values);
}
// Les angles hostiles n'apparaissent jamais hors mode hostile.
const NORMAL_ANGLES = Object.keys(ANGLES).filter((a) => !ANGLES[a].hostileOnly);

/**
 * Choisit l'angle d'un commentaire.
 * Sous le post de l'utilisateur, le niveau d'écho penche la balance, sans jamais la figer :
 * le caractère du persona compte autant.
 */
export function chooseAngle(persona, { aboutUser = false, used = [], only = null } = {}) {
  const agree = persona.agreeableness ?? 50;
  const hostile = isHostile(persona.echo_level ?? 50);
  // Sous le post de l'utilisateur, le niveau d'écho du membre penche la balance (les négatifs comptent comme 0).
  const level = Math.max(0, persona.echo_level ?? 50);
  const t = (aboutUser ? level * 0.55 + agree * 0.45 : agree) / 100;
  // En mode hostile, tout le monde attaque : le caractère du persona reste pris en compte dans les poids.
  const pool = hostile ? HOSTILE_ANGLES : only || NORMAL_ANGLES;
  const names = pool.filter((a) => !used.includes(a));
  const candidates = names.length ? names : pool;
  const weights = candidates.map((a) => {
    const { pol, base } = ANGLES[a];
    const tilt = pol >= 0 ? 1 - pol + pol * 2 * t : 1 + pol + -pol * 2 * (1 - t);
    return Math.max(0.02, base * tilt);
  });
  let r = Math.random() * weights.reduce((s, w) => s + w, 0);
  for (let i = 0; i < candidates.length; i++) {
    r -= weights[i];
    if (r <= 0) return candidates[i];
  }
  return candidates[candidates.length - 1];
}

export const REPLY_ANGLES = ['enthousiasme', 'nuance', 'desaccord', 'question', 'humour', 'fait', 'scepticisme', 'emotion'];
