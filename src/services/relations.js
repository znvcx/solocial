// Relations entre chaque humain et chaque membre IA de la bulle.
// Le membre garde son tempérament (personas.echo_level) pour tout le monde ; quand il s'adresse à une personne,
// c'est sa relation avec elle qui compte : choisie par la personne, ou née de la façon dont elle lui parle.
import { q, now, parseTime } from '../db/index.js';
import { isHostile, ECHO_MIN } from './traits.js';
import { clampEcho, decayMood, effectiveEcho, relationLine, toneDelta, promptName, MOOD_MAX, NO_HOSTILE_FLOOR } from './tone.js';

const DAY = 24 * 3600_000;

/** Les membres IA de la bulle qu'un texte interpelle avec @pseudo. */
export function mentionedPersonas(bubbleId, text) {
  const handles = [...new Set([...String(text || '').matchAll(/(^|[\s(])@([a-z0-9_]{2,30})/gi)].map((m) => m[2].toLowerCase()))];
  if (!handles.length) return [];
  const byHandle = new Map(
    q
      .all(`SELECT id, lower(handle) AS h FROM personas WHERE user_id = ? AND lower(handle) IN (${handles.map(() => '?').join(',')})`, bubbleId, ...handles)
      .map((p) => [p.h, p.id])
  );
  return handles.map((h) => byHandle.get(h)).filter(Boolean);
}
const STEP = 25; // « plus doux / plus dur avec moi » : un cran

const rowOf = (userId, personaId) => q.one('SELECT * FROM persona_relations WHERE user_id = ? AND persona_id = ?', userId, personaId);
const moodNow = (row) => (row ? decayMood(row.mood, (Date.now() - parseTime(row.mood_at)) / DAY) : 0);

/**
 * L'hôte autorise-t-il l'hostilité envers les humains de sa bulle ? (persona.user_id : la bulle, donc l'id de l'hôte.)
 * Sinon, aucune relation (choisie, par défaut ou née d'échanges) ne descend sous « contradicteur ».
 */
export const hostileAllowed = (bubbleId) => (q.one('SELECT allow_hostile FROM users WHERE id = ?', bubbleId)?.allow_hostile ?? 1) !== 0;

function computeRelation(human, persona, row, allowHostile) {
  const drift = human.relation_drift ?? 1;
  const mood = drift ? moodNow(row) : 0;
  const own = persona.echo_level ?? 50;
  const { echo, source } = effectiveEcho({ own, manual: row?.echo ?? null, selfDefault: human.echo_self ?? null, mood, allowHostile });
  return { echo, source, own, mood, manual: row?.echo ?? null, allowHostile };
}

/** La relation d'un membre avec une personne : niveau d'écho appliqué, d'où il vient, humeur du moment. */
export function relationOf(human, persona) {
  return computeRelation(human, persona, rowOf(human.id, persona.id), hostileAllowed(persona.user_id));
}

/**
 * Le membre tel qu'il se présente à une personne : son niveau d'écho envers elle, et la phrase qui le justifie.
 * human : la ligne users de la personne à qui il s'adresse ; sans elle (échange entre membres), rien ne change.
 */
export function towards(persona, human) {
  if (!human) return persona;
  const r = relationOf(human, persona);
  // Le pseudo est un texte libre qui entre dans les consignes du membre : nettoyé, il ne peut rien y ajouter.
  const name = promptName(human.display_name);
  return {
    ...persona,
    echo_level: r.echo,
    relation: { name, line: relationLine(name, r.own, r.echo, r.source), hostile: isHostile(r.echo) && !isHostile(r.own) },
  };
}

/** Le membre est-il hostile envers cette personne ? (Il ne like plus ce qu'elle écrit.) */
export const hostileTowards = (persona, humanId) => {
  const human = humanId ? q.one('SELECT id, echo_self, relation_drift FROM users WHERE id = ?', humanId) : null;
  return human ? isHostile(relationOf(human, persona).echo) : false;
};

/** L'humeur du membre envers la personne bouge (ton d'un message, like…). Rien n'est retenu si la personne a coupé l'évolution. */
export function feel(humanId, personaId, delta) {
  if (!delta || !humanId || !personaId) return;
  const human = q.one('SELECT relation_drift FROM users WHERE id = ?', humanId);
  if (!human?.relation_drift) return;
  const mood = Math.max(-MOOD_MAX, Math.min(MOOD_MAX, moodNow(rowOf(humanId, personaId)) + delta));
  q.run(
    `INSERT INTO persona_relations (user_id, persona_id, mood, mood_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, persona_id) DO UPDATE SET mood = excluded.mood, mood_at = excluded.mood_at`,
    humanId,
    personaId,
    mood,
    now()
  );
}

/** Un message adressé au membre, avec le ton lu (-2 … 2). */
export const heard = (humanId, personaId, tone) => feel(humanId, personaId, toneDelta(tone));

/** Choix explicite de la personne : un niveau fixe (null : laisser vivre la relation). Jamais hostile si l'hôte l'interdit. */
export function setRelation(humanId, persona, echo) {
  const floor = hostileAllowed(persona.user_id) ? ECHO_MIN : NO_HOSTILE_FLOOR;
  q.run(
    `INSERT INTO persona_relations (user_id, persona_id, echo, mood_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, persona_id) DO UPDATE SET echo = excluded.echo`,
    humanId,
    persona.id,
    echo === null ? null : Math.max(floor, clampEcho(echo)),
    now()
  );
}

/** « Plus doux / plus dur avec moi » : un cran à partir de ce que la personne vit aujourd'hui. */
export function stepRelation(human, persona, dir) {
  const { echo } = relationOf(human, persona);
  setRelation(human.id, persona, echo + (dir > 0 ? STEP : -STEP));
}

/** Repartir de zéro : ni choix fixe, ni rancune, ni affection. */
export const resetRelation = (humanId, personaId) => q.run('DELETE FROM persona_relations WHERE user_id = ? AND persona_id = ?', humanId, personaId);

const toPublicRelation = (r) => ({ echo: r.echo, own: r.own, mood: Math.round(r.mood), manual: r.manual, source: r.source, hostileAllowed: r.allowHostile });

/** Ce que la personne voit de sa relation avec un membre. */
export function publicRelation(human, persona) {
  return toPublicRelation(relationOf(human, persona));
}

/** Les relations qui sortent de l'ordinaire : un choix fixe, ou une humeur marquée. */
export function notableRelations(human, bubbleId) {
  const allowHostile = hostileAllowed(bubbleId);
  return q
    .all(
      'SELECT pe.*, r.echo AS r_echo, r.mood AS r_mood, r.mood_at AS r_mood_at FROM persona_relations r JOIN personas pe ON pe.id = r.persona_id WHERE r.user_id = ? AND pe.user_id = ? ORDER BY pe.display_name',
      human.id,
      bubbleId
    )
    .map(({ r_echo, r_mood, r_mood_at, ...persona }) => ({
      persona,
      relation: toPublicRelation(computeRelation(human, persona, { echo: r_echo, mood: r_mood, mood_at: r_mood_at }, allowHostile)),
    }))
    .filter(({ relation: r }) => r.manual !== null || Math.abs(r.mood) >= 5);
}
