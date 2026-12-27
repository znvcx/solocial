// L'atelier. Chaque séance appartient à la personne qui l'a lancée : les autres humains de la bulle ne la voient pas.
import { Router } from 'express';
import { q, tx } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { idOf } from '../lib/ids.js';
import { rateLimit } from '../lib/auth.js';
import { needAI, getContext } from '../services/settings.js';
import { ensureCast, pickDiverse } from '../services/personas.js';
import { extractTopics } from '../llm/demo.js';
import { FORMATS, MIN_SEATS, MAX_SEATS, MAX_ROUNDS, publicSession, changed } from '../services/brainstorm.js';
import { advance } from '../engine/brainstorm.js';

export const router = Router();

const mine = (req) => {
  const s = q.one('SELECT * FROM brainstorms WHERE id = ? AND author_id = ? AND user_id = ?', idOf('brainstorms', req.params.id), req.user.id, req.bubbleId);
  if (!s) throw new HttpError(404, "Cette séance n'existe pas ou plus.");
  return s;
};
const reload = (id) => q.one('SELECT * FROM brainstorms WHERE id = ?', id);
const answer = (res, id, status = 200) => res.status(status).json({ session: publicSession(reload(id), { turns: true }) });
const requireAI = (req) => needAI(req.bubbleId, 'pour ouvrir un atelier');
/** Un tour de plus : la synthèse sera refaite. */
const reopen = (s) => {
  if (s.rounds >= MAX_ROUNDS) throw new HttpError(400, 'Cette séance a assez duré : ouvres-en une nouvelle.');
  q.run("UPDATE brainstorms SET status = 'running', synthesis = NULL, rounds = rounds + 1, round = rounds + 1 WHERE id = ?", s.id);
};
const limitTalk = (req) => rateLimit(`brainstorm-say:${req.user.id}`, 60, 3600_000);

router.get('/', (req, res) => {
  const rows = q.all('SELECT * FROM brainstorms WHERE author_id = ? AND user_id = ? ORDER BY id DESC LIMIT 50', req.user.id, req.bubbleId);
  res.json({
    sessions: rows.map((s) => publicSession(s)),
    formats: Object.entries(FORMATS).map(([key, f]) => ({ key, label: f.label, hint: f.hint, rounds: f.tasks.length })),
  });
});

router.post('/', async (req, res) => {
  requireAI(req);
  const format = String(req.body.format || 'atelier');
  if (!Object.hasOwn(FORMATS, format)) throw new HttpError(400, 'Format inconnu.');
  const topic = String(req.body.topic || '').trim();
  if (topic.length < 8) throw new HttpError(400, 'Décris ton sujet en quelques mots de plus.');
  if (topic.length > 2000) throw new HttpError(400, 'Le sujet est limité à 2000 caractères.');
  const count = Math.max(MIN_SEATS, Math.min(MAX_SEATS, Number.parseInt(req.body.seats, 10) || 4));
  rateLimit(`brainstorm:${req.user.id}`, 12, 3600_000);

  await ensureCast(getContext(req.bubbleId));
  const picked = pickDiverse(req.bubbleId, { topics: extractTopics(topic).map((t) => t.topic), n: count });
  if (picked.length < 2) throw new HttpError(400, 'Il faut au moins deux membres actifs dans ta bulle.');
  const { roles, tasks } = FORMATS[format];
  const id = tx(() => {
    const r = q.run('INSERT INTO brainstorms (user_id, author_id, format, topic, rounds) VALUES (?, ?, ?, ?, ?)', req.bubbleId, req.user.id, format, topic, tasks.length);
    picked.forEach((p, i) => q.run('INSERT INTO brainstorm_seats (brainstorm_id, persona_id, role, seat) VALUES (?, ?, ?, ?)', r.lastInsertRowid, p.id, roles[i % roles.length].key, i));
    return r.lastInsertRowid;
  });
  advance(reload(id));
  answer(res, id, 201);
});

router.get('/:id', (req, res) => answer(res, mine(req).id));

/** Intervenir : une précision ou une objection. Si la séance est finie, elle repart pour un tour. */
router.post('/:id/say', (req, res) => {
  requireAI(req);
  const s = mine(req);
  const content = String(req.body.content || '').trim();
  if (!content || content.length > 800) throw new HttpError(400, 'Ton intervention fait 1 à 800 caractères.');
  limitTalk(req);
  tx(() => {
    if (s.status === 'done') reopen(s);
    else if (s.status === 'stopped') q.run("UPDATE brainstorms SET status = 'running' WHERE id = ?", s.id);
    q.run('INSERT INTO brainstorm_turns (brainstorm_id, human, name, content, round) VALUES (?, 1, ?, ?, ?)', s.id, req.user.display_name, content, reload(s.id).round);
  });
  advance(reload(s.id));
  changed(s);
  answer(res, s.id);
});

router.post('/:id/more', (req, res) => {
  requireAI(req);
  const s = mine(req);
  if (s.status !== 'done') throw new HttpError(400, s.status === 'running' ? 'La séance est déjà en cours.' : 'Reprends la séance avant de la prolonger.');
  limitTalk(req);
  reopen(s);
  advance(reload(s.id));
  answer(res, s.id);
});

router.post('/:id/stop', (req, res) => {
  const s = mine(req);
  q.run("UPDATE brainstorms SET status = 'stopped' WHERE id = ? AND status = 'running'", s.id);
  answer(res, s.id);
});

/** Reprendre une séance en pause (ou arrêtée) là où elle en était. */
router.post('/:id/resume', (req, res) => {
  requireAI(req);
  const s = mine(req);
  if (s.status === 'done') throw new HttpError(400, 'Cette séance est terminée.');
  limitTalk(req);
  q.run("UPDATE brainstorms SET status = 'running' WHERE id = ?", s.id);
  advance(reload(s.id));
  answer(res, s.id);
});

router.delete('/:id', (req, res) => {
  q.run('DELETE FROM brainstorms WHERE id = ?', mine(req).id);
  res.json({ ok: true });
});
