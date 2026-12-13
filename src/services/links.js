// Les liens entre membres IA : complicités et rivalités nées de leurs échanges. Calcul local, 0 jeton.
import { q, now } from '../db/index.js';
import { norm, jsonParse, truncate } from '../lib/util.js';

const clamp = (v) => Math.max(-100, Math.min(100, Math.round(v)));
export const NOTABLE = 25; // en deçà, le lien n'est ni montré ni dit au membre

/** Ce que l'angle d'une réponse fait au lien entre les deux membres. */
const ANGLE_DELTA = { enthousiasme: 10, emotion: 6, anecdote: 3, question: 2, humour: 3, nuance: -3, fait: -2, scepticisme: -6, desaccord: -10, provocation: -10, clash: -16, insulte: -20, moquerie: -16 };
export const deltaFor = (angle) => ANGLE_DELTA[angle] ?? 0;

const pair = (x, y) => (x < y ? [x, y] : [y, x]);

/** Première impression : des goûts communs rapprochent, des tempéraments opposés éloignent, le reste est un peu de hasard. */
function firstImpression(a, b) {
  const get = (id) => q.one('SELECT interests, agreeableness FROM personas WHERE id = ?', id);
  const [x, y] = [get(a), get(b)];
  if (!x || !y) return 0;
  const ys = new Set(jsonParse(y.interests, []).map(norm));
  const shared = jsonParse(x.interests, []).filter((t) => ys.has(norm(t))).length;
  const gap = Math.abs((x.agreeableness ?? 50) - (y.agreeableness ?? 50));
  const luck = ((a * 31 + b * 17) % 21) - 10;
  return clamp(shared * 12 - Math.max(0, gap - 30) / 3 + luck);
}

export function linkBetween(x, y) {
  const [a, b] = pair(x, y);
  return q.one('SELECT * FROM persona_links WHERE a_id = ? AND b_id = ?', a, b) || { a_id: a, b_id: b, affinity: firstImpression(a, b), note: null };
}

/** Fait évoluer le lien ; topic : ce qui vient de les rapprocher ou de les opposer. */
export function bond(x, y, delta, topic = null) {
  if (!x || !y || x === y || !delta) return;
  const link = linkBetween(x, y);
  const note = topic && Math.abs(delta) >= 6 ? truncate(`${delta > 0 ? 'd’accord' : 'accrochage'} à propos de ${topic}`, 80) : link.note;
  q.run(
    `INSERT INTO persona_links (a_id, b_id, affinity, note, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (a_id, b_id) DO UPDATE SET affinity = excluded.affinity, note = excluded.note, updated_at = excluded.updated_at`,
    link.a_id,
    link.b_id,
    clamp(link.affinity + delta),
    note,
    now()
  );
}

/** Le lien dit comme un trait de caractère, pour le prompt. Vide tant qu'il n'a rien de notable. */
export function bondLine(selfId, otherId, otherHandle) {
  const { affinity, note } = linkBetween(selfId, otherId);
  if (Math.abs(affinity) < NOTABLE) return '';
  const past = note ? ` Dernier épisode entre vous : ${note}.` : '';
  return affinity > 0
    ? `@${otherHandle} est un de tes complices ici : vous avez vos habitudes, vous vous taquinez, tu peux faire allusion à vos échanges.${past}`
    : `Entre @${otherHandle} et toi, ça frotte depuis un moment : tu ne lui passes rien et tu peux le rappeler.${past}`;
}

/** Les membres avec qui celui-ci a une histoire, les liens les plus marqués d'abord. */
export function linksOf(personaId) {
  const rows = q.all(
    `SELECT pe.handle, pe.display_name, pe.avatar_seed, l.affinity, l.note FROM persona_links l
     JOIN personas pe ON pe.id = CASE WHEN l.a_id = ? THEN l.b_id ELSE l.a_id END
     WHERE (l.a_id = ? OR l.b_id = ?) AND ABS(l.affinity) >= ? ORDER BY ABS(l.affinity) DESC LIMIT 8`,
    personaId,
    personaId,
    personaId,
    NOTABLE
  );
  return rows.map((r) => ({ handle: r.handle, name: r.display_name, avatarSeed: r.avatar_seed, affinity: r.affinity, note: r.note }));
}

/** Un membre actif qui a une histoire avec celui-ci (plus le lien est fort, plus il a envie de répondre). */
export const closestTo = (bubbleId, personaId) =>
  q.one(
    `SELECT pe.id FROM persona_links l
     JOIN personas pe ON pe.id = CASE WHEN l.a_id = ? THEN l.b_id ELSE l.a_id END
     WHERE (l.a_id = ? OR l.b_id = ?) AND ABS(l.affinity) >= ? AND pe.user_id = ? AND pe.muted = 0
     ORDER BY ABS(l.affinity) * (50 + abs(random() % 100)) DESC LIMIT 1`,
    personaId,
    personaId,
    personaId,
    NOTABLE,
    bubbleId
  );
