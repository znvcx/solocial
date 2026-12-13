// Un job par prise de parole : la séance avance au rythme d'une conversation et attend si personne ne la regarde.
import { q } from '../db/index.js';
import { register, enqueue } from './jobs.js';
import * as brain from '../services/brain.js';
import { getContext, contextFor } from '../services/settings.js';
import { FORMATS, nextSpeaker, roleOf, turnsOf, changed, isPending } from '../services/brainstorm.js';

const PAUSE_MS = 2_000;

/** Depuis une route : programme la suite, sauf si un tour est déjà prévu. */
export function advance(session) {
  if (!isPending(session)) enqueue(session.user_id, 'brainstorm_step', { id: session.id }, PAUSE_MS);
}

const transcriptOf = (s) => turnsOf(s.id).map((t) => ({ name: t.name, role: t.human ? null : roleOf(s.format, t.role)?.name || t.role, content: t.content }));

register('brainstorm_step', async (userId, { id }) => {
  const read = () => q.one("SELECT * FROM brainstorms WHERE id = ? AND user_id = ? AND status = 'running'", id, userId);
  // Depuis le job lui-même, encore « running », isPending() le compterait : on programme directement.
  const next = () => enqueue(userId, 'brainstorm_step', { id }, PAUSE_MS);
  const ctx = getContext(userId);
  let session = read();
  if (!ctx || !session) return false;
  const format = FORMATS[session.format];
  let speaker = nextSpeaker(session);
  if (!speaker && session.round < session.rounds) {
    q.run('UPDATE brainstorms SET round = round + 1 WHERE id = ?', id);
    session = read();
    speaker = nextSpeaker(session);
  }

  if (speaker) {
    const role = roleOf(session.format, speaker.role) || format.roles[0];
    const out = await brain.brainstormTurn(contextFor(ctx, speaker), speaker, {
      topic: session.topic,
      format,
      role,
      task: format.tasks[Math.min(session.round, format.tasks.length) - 1],
      transcript: transcriptOf(session).slice(-14),
      max: format.max,
    });
    // Séance arrêtée ou supprimée pendant l'appel : on ne l'allonge pas.
    if (!read()) return true;
    q.run(
      'INSERT INTO brainstorm_turns (brainstorm_id, persona_id, name, role, content, round) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      speaker.id,
      speaker.display_name,
      speaker.role,
      out.text,
      session.round
    );
    next();
    changed(session);
    return true;
  }

  const said = turnsOf(id).length;
  const synthesis = await brain.brainstormSynthesis(ctx, { topic: session.topic, format, transcript: transcriptOf(session) });
  if (!read()) return true;
  // La personne est intervenue pendant la synthèse : on la refait en tenant compte de ce qu'elle a dit.
  if (turnsOf(id).length !== said) {
    next();
    return true;
  }
  q.run("UPDATE brainstorms SET synthesis = ?, status = 'done' WHERE id = ?", JSON.stringify(synthesis), id);
  changed(session);
  return true;
});
