// La relation entre un humain et un membre IA : ce que le membre ressent pour lui, et comment ça se dit dans le prompt.
// Fonctions pures (sans base de données) : relations.js s'occupe du stockage.
import { norm } from '../lib/util.js';
import { ECHO_MIN, ECHO_MAX, HOSTILE_MAX, isHostile } from './traits.js';

export const clampEcho = (v) => Math.min(ECHO_MAX, Math.max(ECHO_MIN, Math.round(v)));
/** Plancher quand l'hôte n'autorise pas l'hostilité envers les humains de sa bulle : contradicteur, jamais insultant. */
export const NO_HOSTILE_FLOOR = HOSTILE_MAX + 1;

/**
 * Pseudo d'un humain tel qu'il entre dans un prompt : c'est un texte libre, il ne doit pas pouvoir y glisser
 * des consignes. Ni retour à la ligne, ni guillemets, ni accolades ou chevrons, 40 caractères au plus.
 */
export function promptName(name) {
  const clean = String(name ?? '')
    .normalize('NFKC')
    .replace(/[\p{C}]/gu, ' ')
    .replace(/["«»“”„‟'’`{}[\]<>\\|#*_~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
  return clean || 'cette personne';
}

/** Rancune et affection s'estompent : la moitié est oubliée au bout de dix jours sans échange. */
export const MOOD_HALF_LIFE_DAYS = 10;
export const MOOD_MAX = 100;
export const decayMood = (mood, days) => (days > 0 ? mood * 0.5 ** (days / MOOD_HALF_LIFE_DAYS) : mood);

/**
 * Effet d'un message sur l'humeur du membre envers son auteur, selon le ton lu (-2 agressif … 2 chaleureux).
 * L'agressivité marque plus vite que la gentillesse : trois insultes suffisent à rendre hostile un membre complice.
 */
export const TONE_DELTA = { '-2': -30, '-1': -12, 0: 0, 1: 7, 2: 14 };
export const toneDelta = (tone) => TONE_DELTA[Math.max(-2, Math.min(2, Math.round(Number(tone) || 0)))] ?? 0;
/** Gestes sans paroles : un like rapproche un peu, « moins de ce genre » sur son post éloigne un peu. */
export const LIKE_DELTA = 3;
export const HIDE_DELTA = -5;

const SEVERE = [
  'con', 'conne', 'connard', 'connasse', 'debile', 'cretin', 'cretine', 'idiot', 'idiote', 'abruti', 'abrutie', 'imbecile',
  'ta gueule', 'ferme la', 'ferme ta gueule', 'tais toi', 'degage', 'va te faire', 'va chier', 'enfoire', 'bouffon', 'guignol',
  'stupide', 'pauvre type', 'pauvre con', 'minable', 'pathetique', 'attarde', 'tocard', 'fdp', 'ntm', 'tg',
  'shut up', 'stfu', 'moron', 'stupid', 'dumb', 'loser', 'asshole', 'jerk', 'pathetic', 'fuck you', 'idiots',
];
const MILD = [
  "n'importe quoi", 'nimporte quoi', 'ridicule', 'lamentable', 'foutaise', 'foutaises', 'connerie', 'conneries', 'nul', 'nulle',
  'tu racontes', 'raconte pas', 'bullshit', 'nonsense', 'whatever', 'ridiculous', 'garbage',
];
const WARM = [
  'merci', 'bravo', 'super', 'genial', "j'adore", 'jadore', 'bien vu', 'tu as raison', "t'as raison", 'chouette', 'excellent',
  'excellente', 'sympa', 'top', 'cool', 'interessant', "d'accord avec toi", 'belle analyse', 'bonne idee', 'bien dit', 'stp',
  "s'il te plait", 'svp', 'thanks', 'thank you', 'please', 'great point', 'good point', 'well said', 'love it', 'i agree',
];
const words = (list) => new RegExp(`(?:^|[^a-z0-9])(?:${list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?=$|[^a-z0-9])`, 'g');
const SEVERE_RE = words(SEVERE);
const MILD_RE = words(MILD);
const WARM_RE = words(WARM);
const WARM_EMOJI = /[❤😊🙏👍🥰😍🤗💪👏]/u;
const count = (re, s) => (s.match(re) || []).length;

/**
 * Lecture rapide et gratuite du ton d'un message adressé à un membre : -2 (agressif, insultant) à 2 (chaleureux).
 * Sert quand le modèle ne lit pas le message lui-même (mode démo, pas de réponse prévue) ; sinon c'est lui qui tranche.
 */
export function toneScore(text) {
  const raw = String(text || '');
  const s = norm(raw).replace(/[’`]/g, "'").replace(/-/g, ' ');
  const severe = count(SEVERE_RE, s);
  const letters = raw.replace(/[^A-Za-zÀ-ÿ]/g, '');
  const shouting = letters.length >= 12 && letters.replace(/[^A-ZÀ-Þ]/g, '').length / letters.length > 0.7;
  const mild = count(MILD_RE, s) + (shouting ? 1 : 0);
  const warm = count(WARM_RE, s) + (WARM_EMOJI.test(raw) ? 1 : 0);
  if (severe) return warm && severe === 1 ? -1 : -2;
  if (mild) return warm >= 2 ? 0 : -1;
  return warm >= 2 ? 2 : warm;
}

/**
 * Niveau d'écho d'un membre envers une personne.
 * Choix de la personne pour ce membre > son réglage « envers moi » > le niveau propre du membre ;
 * l'humeur (ce que le membre a retenu de vos échanges) s'ajoute, sauf si la personne a fixé la relation elle-même.
 */
export function effectiveEcho({ own, manual = null, selfDefault = null, mood = 0, allowHostile = true }) {
  const floor = allowHostile ? ECHO_MIN : NO_HOSTILE_FLOOR;
  const manualSet = manual !== null && manual !== undefined;
  const wanted = manualSet ? clampEcho(manual) : clampEcho((selfDefault ?? own) + mood);
  // Hostilité interdite par l'hôte : le niveau remonte au plancher, et on le dit (source « host »).
  if (wanted < floor) return { echo: floor, source: 'host' };
  if (manualSet) return { echo: wanted, source: 'manual' };
  const source = Math.abs(mood) >= 5 ? 'mood' : selfDefault !== null && selfDefault !== undefined ? 'default' : 'own';
  return { echo: wanted, source };
}

/**
 * La relation dite comme un trait de caractère, pour que le membre reste lui-même :
 * on n'écrit pas « ton niveau est 15 » mais « Marc t'agace : avec lui, tu es plus sec que d'habitude ».
 * Vide quand la relation ne change rien de notable.
 */
export function relationLine(name, own, echo, source) {
  if (source === 'host') return `Avec ${name}, tu peux être franc et en désaccord, mais tu ne l'insultes jamais et tu ne le ou la tournes pas en ridicule.`;
  const fromMood = source === 'mood';
  const hostileNow = isHostile(echo);
  const hostileUsually = isHostile(own);
  if (hostileNow && !hostileUsually) {
    return fromMood
      ? `${name} t'a mal parlé ces derniers temps et tu ne le lui pardonnes pas : avec lui ou elle, tu ne prends plus aucun gant.`
      : `${name} t'insupporte : avec lui ou elle, tu ne prends aucun gant.`;
  }
  if (!hostileNow && hostileUsually) {
    return fromMood
      ? `D'habitude tu es cassant, mais ${name} te parle toujours avec respect : avec lui ou elle, tu restes franc sans jamais l'insulter.`
      : `D'habitude tu es cassant, mais tu as un faible pour ${name} : avec lui ou elle, tu restes franc sans jamais l'insulter.`;
  }
  if (Math.abs(echo - own) < 12) return '';
  if (echo > own) {
    return fromMood
      ? `${name} te parle avec gentillesse et tu l'apprécies : avec lui ou elle, tu es plus bienveillant que d'habitude.`
      : `Tu as un faible pour ${name} : avec lui ou elle, tu es plus bienveillant que d'habitude.`;
  }
  return fromMood
    ? `${name} t'a parlé sèchement ces derniers temps et tu t'en souviens : avec lui ou elle, tu es plus sec et plus critique que d'habitude.`
    : `${name} t'agace : avec lui ou elle, tu es plus sec et plus critique que d'habitude.`;
}
