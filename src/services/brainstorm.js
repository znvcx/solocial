// L'atelier : quelques membres travaillent le sujet d'une personne, avec des rôles qui s'opposent.
// Un tour par job ; le modérateur fait la synthèse à la fin.
import { q } from '../db/index.js';
import { jsonParse } from '../lib/util.js';
import { uuidOf } from '../lib/ids.js';
import { emit } from '../lib/events.js';

export const MIN_SEATS = 3;
export const MAX_SEATS = 6;
export const MAX_ROUNDS = 6;

export const FORMATS = {
  atelier: {
    label: 'Brainstorming',
    hint: 'Un objectif à atteindre : ils proposent, se contredisent, puis convergent.',
    intro: 'un brainstorming pour atteindre un objectif.',
    max: 600,
    roles: [
      { key: 'visionnaire', name: 'Le visionnaire', mission: 'Tu vises haut et tu proposes des approches inattendues.' },
      { key: 'diable', name: 'L’avocat du diable', mission: 'Tu cherches la faille et tu dis pourquoi ça pourrait échouer.' },
      { key: 'pragmatique', name: 'Le pragmatique', mission: 'Tu ramènes au temps, à l’argent et à la première action faisable.' },
      { key: 'public', name: 'Le public visé', mission: 'Tu parles comme ceux à qui c’est destiné : ce qu’ils voudraient, ce qui les laisserait froids.' },
      { key: 'rebours', name: 'Le contre-pied', mission: 'Tu défends l’inverse de l’approche évidente, et tu remets en cause l’objectif lui-même.' },
      { key: 'prudent', name: 'Le prudent', mission: 'Tu repères les risques, les effets secondaires et ce qu’on ne pourra pas défaire.' },
    ],
    tasks: [
      'Premier tour : propose une piste concrète, la tienne, différente de celles déjà sur la table.',
      'Tour de confrontation : attaque la proposition qui te paraît la plus fragile en la nommant, puis dis ce qui la réparerait.',
      'Dernier tour : dis ce que tu gardes, ce que tu jettes, et la première chose à faire cette semaine.',
    ],
    sections: ['Le chemin proposé', 'Premières actions', 'Désaccords non tranchés', 'Risques à surveiller'],
  },
  proces: {
    label: 'Procès',
    hint: 'Une idée ou une question : deux camps plaident, le modérateur retient le meilleur argument de chacun.',
    intro: 'un débat contradictoire où deux camps s’affrontent.',
    max: 550,
    roles: [
      { key: 'pour', name: 'Camp du pour', mission: 'Tu défends l’idée, quoi que tu en penses en privé.' },
      { key: 'contre', name: 'Camp du contre', mission: 'Tu combats l’idée, quoi que tu en penses en privé.' },
    ],
    tasks: ['Plaidoirie : donne ton argument le plus fort, avec un exemple.', 'Réplique : démonte le meilleur argument du camp adverse, sans reprendre ce que ton camp a déjà dit.'],
    sections: ['Meilleur argument pour', 'Meilleur argument contre', 'Ce qui ferait basculer'],
  },
  repetition: {
    label: 'Répétition générale',
    hint: 'Colle un brouillon (annonce, mail, post) : un public difficile le reçoit, puis tu repars avec une version corrigée.',
    intro: 'un test de lecture : le sujet est un texte que son auteur compte envoyer.',
    max: 450,
    roles: [
      { key: 'presse', name: 'Le lecteur pressé', mission: 'Tu lis en diagonale : tu dis ce que tu as retenu et où tu as décroché.' },
      { key: 'sceptique', name: 'Le sceptique', mission: 'Tu ne crois rien sur parole : tu relèves ce qui sonne faux ou non prouvé.' },
      { key: 'susceptible', name: 'Le susceptible', mission: 'Tu prends tout au pire : tu signales ce qui pourrait vexer ou être mal compris.' },
      { key: 'pointilleux', name: 'Le pointilleux', mission: 'Tu traques le flou, les fautes et les informations manquantes.' },
      { key: 'allie', name: 'L’allié exigeant', mission: 'Tu veux que ça réussisse : tu dis ce qu’il faut garder et ce qu’il faut renforcer.' },
    ],
    tasks: ['Réagis à la réception de ce texte, comme tu le ferais vraiment.', 'Propose une réécriture précise du passage qui pose le plus de problème.'],
    sections: ['Ce qui marche', 'Ce qui coince', 'Version corrigée'],
  },
};

export const seatsOf = (id) =>
  q.all('SELECT s.seat, s.role, pe.* FROM brainstorm_seats s JOIN personas pe ON pe.id = s.persona_id WHERE s.brainstorm_id = ? ORDER BY s.seat', id);

export const turnsOf = (id) => q.all('SELECT * FROM brainstorm_turns WHERE brainstorm_id = ? ORDER BY id', id);

export const roleOf = (format, key) => FORMATS[format]?.roles.find((r) => r.key === key);

/** Le prochain à parler dans le tour en cours ; null quand tout le monde a parlé. */
export function nextSpeaker(session) {
  const spoke = new Set(q.all('SELECT persona_id FROM brainstorm_turns WHERE brainstorm_id = ? AND round = ? AND human = 0', session.id, session.round).map((t) => t.persona_id));
  return seatsOf(session.id).find((s) => !spoke.has(s.id) && !s.muted) || null;
}

/** En attente d'un job : sinon la séance est en pause (moteur en panne, budget, longue absence). */
export const isPending = (session) =>
  !!q.one("SELECT 1 FROM jobs WHERE user_id = ? AND type = 'brainstorm_step' AND status IN ('queued','running') AND json_extract(payload, '$.id') = ?", session.user_id, session.id);

/** Pourquoi la séance s'est arrêtée : l'erreur du dernier tour abandonné (gardée deux jours). */
const failureOf = (session) =>
  q.one(
    "SELECT status, last_error FROM jobs WHERE user_id = ? AND type = 'brainstorm_step' AND json_extract(payload, '$.id') = ? ORDER BY id DESC LIMIT 1",
    session.user_id,
    session.id
  );

export const changed = (session) => emit(session.author_id, 'brainstorm', { id: uuidOf('brainstorms', session.id) });

/** Pour l'export : les séances de la personne, échanges et synthèse compris. */
export const exportBrainstorms = (userId) =>
  q.all('SELECT * FROM brainstorms WHERE author_id = ? ORDER BY id', userId).map((s) => ({
    format: s.format,
    topic: s.topic,
    createdAt: s.created_at,
    turns: turnsOf(s.id).map((t) => ({ author: t.name, role: t.human ? null : t.role, content: t.content })),
    synthesis: jsonParse(s.synthesis, null),
  }));

export function publicSession(s, { turns = false } = {}) {
  const out = {
    id: s.uuid,
    format: s.format,
    formatLabel: FORMATS[s.format]?.label || s.format,
    topic: s.topic,
    status: s.status === 'running' && !isPending(s) ? 'paused' : s.status,
    round: s.round,
    rounds: s.rounds,
    createdAt: s.created_at,
  };
  if (!turns) return out;
  // Le détail d'une panne ne va qu'à l'hôte : les proches ne voient pas les erreurs de ses moteurs.
  if (out.status === 'paused' && s.author_id === s.user_id) {
    const job = failureOf(s);
    out.error = job?.status === 'failed' ? job.last_error : null;
  }
  const seats = seatsOf(s.id);
  const byId = new Map(seats.map((p) => [p.id, p]));
  return {
    ...out,
    synthesis: jsonParse(s.synthesis, null),
    seats: seats.map((p) => ({ handle: p.handle, name: p.display_name, avatarSeed: p.avatar_seed, role: roleOf(s.format, p.role)?.name || p.role })),
    turns: turnsOf(s.id).map((t) => ({
      id: t.id,
      human: !!t.human,
      name: t.name,
      handle: byId.get(t.persona_id)?.handle || null,
      avatarSeed: byId.get(t.persona_id)?.avatar_seed || null,
      role: t.human ? null : roleOf(s.format, t.role)?.name || t.role,
      content: t.content,
      round: t.round,
    })),
    // Entre deux tours, on cherche qui peut reprendre ; sans intervenant, le modérateur conclut.
    speaking: s.status === 'running'
      ? (nextSpeaker(s) || (s.round < s.rounds ? nextSpeaker({ ...s, round: s.round + 1 }) : null))?.display_name || null
      : null,
  };
}
