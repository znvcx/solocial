import { Router } from 'express';
import { q, now, parseTime } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import {
  publicPersona,
  personaFor,
  PERSONA_VIEW,
  createPersona,
  deletePersona,
  cleanInterests,
  recountFollowers,
  MAX_CAST,
  MIN_CAST,
  MAX_USER_PERSONAS,
  canEditPersona,
  activeCount,
} from '../services/personas.js';
import { ARCHETYPES, REGISTERS } from '../services/traits.js';
import { idOf } from '../lib/ids.js';
import { rateLimit } from '../lib/auth.js';
import { emit } from '../lib/events.js';
import { viewerOf, isAdmin, humanByHandle, publicHuman, emitBubble } from '../lib/bubble.js';
import { searchAll } from '../services/search.js';
import { listPosts } from '../services/posts.js';
import { listNotifications, unreadCount } from '../services/notifications.js';
import { topInterests, bubbleInterests, hasAI, keyLabel, setInterest, bumpInterests } from '../services/settings.js';
import { digest } from '../services/circle.js';
import { plan as planLife } from '../engine/life.js';
import { publicRelation, setRelation, stepRelation, resetRelation, notableRelations, hostileAllowed } from '../services/relations.js';
import { ECHO_MIN, ECHO_MAX, isHostile } from '../services/traits.js';
import { listMemories, remember, cleanFact, memoryEnabled, publicMemory } from '../services/memory.js';
import { linksOf } from '../services/links.js';

export const router = Router();

router.get('/notifications', (req, res) => {
  res.json({ notifications: listNotifications(req.user.id), unread: unreadCount(req.user.id) });
});

router.post('/notifications/read', (req, res) => {
  q.run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), req.user.id);
  res.json({ unread: 0 });
});

router.get('/personas', (req, res) => {
  const me = req.user.id;
  const rows = q.all(
    `SELECT v.*, (SELECT MAX(created_at) FROM comments c WHERE c.persona_id = v.id) AS last_comment,
       (SELECT MAX(created_at) FROM posts p WHERE p.persona_id = v.id) AS last_post
     FROM (${PERSONA_VIEW} WHERE pe.user_id = ? AND pe.official = 0) v`,
    me,
    me,
    req.bubbleId
  );
  const officialRow = q.one(`${PERSONA_VIEW} WHERE pe.user_id = ? AND pe.official = 1`, me, me, req.bubbleId);
  const withActivity = rows
    .map((p) => ({ ...publicPersona(p, req.user), joinedAt: p.created_at, lastActiveAt: [p.last_comment, p.last_post].filter(Boolean).sort().pop() || p.created_at }))
    .sort((a, b) => parseTime(b.lastActiveAt) - parseTime(a.lastActiveAt));
  const myCount = rows.filter((p) => p.added_by === me).length;
  res.json({ personas: withActivity, official: officialRow ? publicPersona(officialRow, req.user) : null, myCount, maxPerMember: MAX_USER_PERSONAS });
});

/** Caractères et registres proposés à la création d'un membre. */
router.get('/personas/traits', (_req, res) => res.json({ archetypes: ARCHETYPES, registers: REGISTERS }));

router.post('/personas', (req, res) => {
  const bubbleId = req.bubbleId;
  rateLimit(`persona:${req.user.id}`, 30, 3600_000);
  if (q.one('SELECT COUNT(*) AS n FROM personas WHERE user_id = ? AND official = 0', bubbleId).n >= MAX_CAST) throw new HttpError(400, `Ta bulle compte déjà ${MAX_CAST} membres, le maximum.`);
  if (!isAdmin(req.user) && q.one('SELECT COUNT(*) AS n FROM personas WHERE user_id = ? AND added_by = ? AND official = 0', bubbleId, req.user.id).n >= MAX_USER_PERSONAS) {
    throw new HttpError(400, `Tu as déjà créé ${MAX_USER_PERSONAS} membres, le maximum par personne.`);
  }
  const name = String(req.body.name || '').trim();
  if (name.length < 2 || name.length > 40) throw new HttpError(400, 'Le nom du membre doit faire 2 à 40 caractères.');
  if (!cleanInterests(req.body.interests).length) throw new HttpError(400, 'Donne-lui au moins un centre d’intérêt : c’est ce qui guide ses lectures.');
  const p = createPersona(bubbleId, req.body, { addedBy: req.user.id });
  res.status(201).json({ persona: publicPersona(personaFor(req.user.id, p.id), req.user) });
});

const bubblePersona = (req, uuid) => {
  const p = q.one('SELECT * FROM personas WHERE id = ? AND user_id = ?', idOf('personas', uuid), req.bubbleId);
  if (!p) throw new HttpError(404, "Ce membre n'existe pas dans ta bulle.");
  return p;
};

/**
 * Suivre (choix de chaque personne : ses posts arrivent ou non dans son fil) ;
 * sourdine et portrait (pour toute la bulle : hôte et co-hôtes seulement).
 */
router.patch('/personas/:id', (req, res) => {
  const me = req.user.id;
  const p = bubblePersona(req, req.params.id);
  const b = req.body;
  if (b.followed !== undefined) {
    if (b.followed) q.run('DELETE FROM persona_unfollows WHERE user_id = ? AND persona_id = ?', me, p.id);
    else q.run('INSERT OR IGNORE INTO persona_unfollows (user_id, persona_id) VALUES (?, ?)', me, p.id);
  }
  const text = (key, max, min = 0) => {
    if (b[key] === undefined) return undefined;
    const v = String(b[key]).trim();
    if (v.length < min || v.length > max) throw new HttpError(400, `Ce champ fait ${min ? `${min} à ` : 'au plus '}${max} caractères.`);
    return v;
  };
  const sets = {
    muted: b.muted === undefined ? undefined : b.muted ? 1 : 0,
    display_name: text('name', 40, 2),
    bio: text('bio', 200),
    worldview: text('worldview', 300),
    tone: text('tone', 120),
    archetype: text('archetype', 160),
    register: text('register', 120),
    interests: b.interests === undefined ? undefined : JSON.stringify(cleanInterests(b.interests)),
    agreeableness: b.agreeableness === undefined ? undefined : Math.max(0, Math.min(100, Math.round(Number(b.agreeableness) || 0))),
  };
  if (sets.interests === '[]') throw new HttpError(400, 'Garde au moins un centre d’intérêt.');
  const entries = Object.entries(sets).filter(([, v]) => v !== undefined);
  if (entries.length) {
    if (!canEditPersona(req.user, p)) throw new HttpError(403, 'Seuls l’hôte, ses co-hôtes ou la personne qui a créé ce membre peuvent le modifier.');
    if (p.official && entries.some(([k]) => k !== 'muted')) {
      throw new HttpError(400, 'Le portrait du compte officiel ne peut pas être modifié.');
    }
    q.run(`UPDATE personas SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`, ...entries.map(([, v]) => v), p.id);
  }
  // Mis en sourdine : ses réactions déjà programmées tombent.
  if (sets.muted === 1) q.run("UPDATE jobs SET status = 'failed', last_error = 'membre en sourdine' WHERE user_id = ? AND status = 'queued' AND json_extract(payload, '$.personaId') = ?", req.bubbleId, p.id);
  res.json({ persona: publicPersona(personaFor(me, p.id), req.user) });
});

/**
 * Sa relation avec un membre : chacun règle la sienne, pour lui seul, hôte ou non.
 * echo : niveau fixe (null : laisser la relation vivre) ; step : 1 plus doux, -1 plus dur ; reset : repartir de zéro.
 */
router.put('/personas/:id/relation', (req, res) => {
  rateLimit(`relation:${req.user.id}`, 120, 600_000);
  const p = bubblePersona(req, req.params.id);
  if (p.official) throw new HttpError(400, 'Le compte officiel n’a pas de jauge de relation.');
  const b = req.body;
  if (b.reset === true) resetRelation(req.user.id, p.id);
  else if (b.step === 1 || b.step === -1) stepRelation(req.user, p, b.step);
  else if (b.echo === null) setRelation(req.user.id, p, null);
  else if (Number.isInteger(b.echo) && b.echo >= ECHO_MIN && b.echo <= ECHO_MAX) {
    if (isHostile(b.echo) && !hostileAllowed(req.bubbleId)) throw new HttpError(403, 'L’hôte de la bulle n’autorise pas les membres hostiles.');
    setRelation(req.user.id, p, b.echo);
  } else throw new HttpError(400, `Indique une relation de ${ECHO_MIN} (hostile) à ${ECHO_MAX} (fan-club), « null » pour la laisser vivre, un pas (1 ou -1) ou reset.`);
  res.json({ relation: publicRelation(q.one('SELECT * FROM users WHERE id = ?', req.user.id), p) });
});

/** Les relations qui sortent de l'ordinaire : un choix fixe ou une humeur marquée. */
router.get('/relations', (req, res) => {
  res.json({ relations: notableRelations(req.user, req.bubbleId).map(({ persona, relation }) => ({ persona: publicPersona(persona), relation })) });
});

// ---------------------------------------------------------------- mémoire (chacun la sienne)

const myMemory = (req) => {
  const m = q.one('SELECT * FROM persona_memories WHERE id = ? AND user_id = ?', idOf('persona_memories', req.params.id), req.user.id);
  if (!m) throw new HttpError(404, 'Ce souvenir est déjà oublié.');
  return m;
};
const readFact = (body) => {
  const fact = cleanFact(body.fact);
  if (fact.length < 4) throw new HttpError(400, 'Écris au moins quelques mots.');
  return fact;
};

/** Confier soi-même quelque chose à un membre. */
router.post('/personas/:id/memories', (req, res) => {
  rateLimit(`memory:${req.user.id}`, 60, 600_000);
  const p = bubblePersona(req, req.params.id);
  if (p.official) throw new HttpError(400, 'Le compte officiel ne retient rien.');
  if (!memoryEnabled(req.user.id)) throw new HttpError(400, 'La mémoire est désactivée.');
  remember(req.user.id, p.id, readFact(req.body));
  res.status(201).json({ memories: listMemories(req.user.id, p.id) });
});

router.patch('/memories/:id', (req, res) => {
  const m = myMemory(req);
  q.run('UPDATE persona_memories SET fact = ? WHERE id = ?', readFact(req.body), m.id);
  res.json({ memory: publicMemory(q.one('SELECT * FROM persona_memories WHERE id = ?', m.id)) });
});

router.delete('/memories/:id', (req, res) => {
  q.run('DELETE FROM persona_memories WHERE id = ?', myMemory(req).id);
  res.json({ ok: true });
});

/** Activer ou couper la mémoire, pour tous les membres. La couper efface ce qui a été retenu. */
router.put('/memory', (req, res) => {
  const enabled = req.body.enabled === true;
  q.run('UPDATE users SET memory = ? WHERE id = ?', enabled ? 1 : 0, req.user.id);
  if (!enabled) q.run('DELETE FROM persona_memories WHERE user_id = ?', req.user.id);
  res.json({ enabled });
});

router.delete('/personas/:id', (req, res) => {
  const p = bubblePersona(req, req.params.id);
  if (p.official) throw new HttpError(400, 'Le compte officiel de l’application ne peut pas être exclu.');
  if (!canEditPersona(req.user, p)) throw new HttpError(403, 'Seuls l’hôte, ses co-hôtes ou la personne qui a créé ce membre peuvent l’exclure.');
  deletePersona(req.bubbleId, p.id);
  for (const h of q.all('SELECT id FROM users WHERE bubble_id = ?', req.bubbleId)) emit(h.id, 'me', { followerCount: recountFollowers(h.id) });
  // Sous le minimum, un nouveau membre viendra compléter la bulle.
  res.json({ ok: true, replaced: activeCount(req.bubbleId) < MIN_CAST });
});

router.get('/search', (req, res) => {
  rateLimit(`find:${req.user.id}`, 120, 60_000);
  res.json(searchAll(viewerOf(req), String(req.query.q || '')));
});

router.get('/personas/:handle', (req, res) => {
  const me = req.user.id;
  const p = q.one(`${PERSONA_VIEW} WHERE pe.user_id = ? AND pe.handle = ?`, me, me, req.bubbleId, req.params.handle);
  if (!p) throw new HttpError(404, "Ce membre n'existe pas dans ta bulle.");
  const stats = q.one(
    `SELECT (SELECT COUNT(*) FROM posts WHERE persona_id = ?) AS posts,
            (SELECT COUNT(*) FROM comments WHERE persona_id = ?) AS comments`,
    p.id,
    p.id
  );
  const key = p.ai_key_id ? q.one('SELECT * FROM ai_keys WHERE id = ?', p.ai_key_id) : null;
  res.json({
    persona: {
      ...publicPersona(p, req.user),
      joinedAt: p.created_at,
      tone: p.tone,
      worldview: p.worldview,
      register: p.register,
      voice: key ? keyLabel(key) : null,
      relation: publicRelation(req.user, p),
      life: p.life,
      links: linksOf(p.id),
      memoryEnabled: memoryEnabled(me),
      memories: listMemories(me, p.id),
      ...stats,
    },
    posts: listPosts(viewerOf(req), { personaId: p.id, limit: 30 }),
  });
});

/**
 * Profil d'un proche : ses posts, et les centres d'intérêt que vous avez en commun
 * (ses autres goûts restent à lui : on ne montre que ce qui vous rapproche).
 */
router.get('/people/:handle', (req, res) => {
  const u = humanByHandle(req.bubbleId, req.params.handle);
  if (!u) throw new HttpError(404, "Cette personne n'est pas dans ta bulle.");
  const mine = new Map(topInterests(req.user.id, 30).map((i) => [i.topic, i.weight]));
  const common = u.id === req.user.id ? [] : topInterests(u.id, 30).filter((i) => mine.has(i.topic)).map((i) => i.topic).slice(0, 8);
  const stats = q.one(
    `SELECT (SELECT COUNT(*) FROM posts WHERE author_id = ? AND user_id = ? AND persona_id IS NULL) AS posts,
            (SELECT COUNT(*) FROM comments WHERE author_id = ? AND user_id = ?) AS comments`,
    u.id,
    req.bubbleId,
    u.id,
    req.bubbleId
  );
  res.json({
    person: { ...publicHuman(u), followers: u.follower_count, common, ...stats },
    posts: listPosts(viewerOf(req), { authorId: u.id, limit: 30 }),
  });
});

router.get('/me/posts', (req, res) => res.json({ posts: listPosts(viewerOf(req), { authorId: req.user.id, limit: 30 }) }));

// Signe de présence envoyé par le navigateur quand l'onglet est visible et que l'utilisateur interagit.
// (Le marquage lui-même est fait par loadUser pour toute requête non-GET.)
router.post('/presence', (_req, res) => res.json({ ok: true }));

// ---------------------------------------------------------------- profil d'intérêts (chacun le sien)

const interestsPayload = (userId, bubbleId) => ({
  interests: topInterests(userId, 40),
  // Suggestions pour démarrer ou compléter : les sujets de la bulle que la personne n'a pas encore.
  suggestions: [
    ...new Set([
      ...bubbleInterests(bubbleId, 24).map((i) => i.topic),
      ...q.all('SELECT DISTINCT lower(category) AS c FROM feeds WHERE user_id = ?', bubbleId).map((r) => r.c),
    ]),
  ]
    .filter((t) => t && t !== 'divers' && !q.one('SELECT 1 FROM interests WHERE user_id = ? AND topic = ? AND weight > 0.05', userId, t))
    .slice(0, 24),
});

router.get('/interests', (req, res) => res.json(interestsPayload(req.user.id, req.bubbleId)));

/** Ajouter des sujets à la main (choix au premier pas dans la bulle, ou depuis son profil). */
router.post('/interests', (req, res) => {
  rateLimit(`interests:${req.user.id}`, 60, 600_000);
  const topics = cleanInterests(Array.isArray(req.body.topics) ? req.body.topics.slice(0, 16) : [req.body.topic]).slice(0, 16);
  if (!topics.length) throw new HttpError(400, 'Indique au moins un sujet.');
  // Un choix explicite vaut plusieurs posts sur le sujet.
  bumpInterests(req.user.id, topics.map((topic) => ({ topic, weight: 1 })), 2);
  res.status(201).json(interestsPayload(req.user.id, req.bubbleId));
});

/** Retirer un sujet : il passe en négatif, et le fil « Pour toi » l'évite au lieu de l'ignorer. */
router.delete('/interests/:topic', (req, res) => {
  setInterest(req.user.id, String(req.params.topic).slice(0, 32), -1);
  res.json(interestsPayload(req.user.id, req.bubbleId));
});

/** « Pendant ton absence » : le résumé depuis la visite précédente (null s'il n'y a rien à dire). */
router.get('/digest', (req, res) => {
  const since = req.user.prev_seen_at;
  res.json({ digest: since && Date.now() - parseTime(since) < 30 * 24 * 3600_000 ? digest(viewerOf(req), since) : null });
});

/** Le résumé a été lu : il ne revient qu'après la prochaine absence. */
router.post('/digest/seen', (req, res) => {
  q.run('UPDATE users SET prev_seen_at = NULL WHERE id = ?', req.user.id);
  res.json({ ok: true });
});

// "Réveiller la bulle" : un battement de vie immédiat, limité à un toutes les 20 s pour toute la bulle.
const lastNudge = new Map();
router.post('/life/nudge', (req, res) => {
  const t = lastNudge.get(req.bubbleId) || 0;
  if (Date.now() - t < 20_000) throw new HttpError(429, 'Ta bulle se réveille déjà. Patiente quelques secondes.');
  if (!hasAI(req.bubbleId)) throw new HttpError(400, 'Configure ton moteur IA pour réveiller ta bulle.');
  lastNudge.set(req.bubbleId, Date.now());
  planLife(req.bubbleId);
  planLife(req.bubbleId);
  emitBubble(req.bubbleId, 'nudge', { by: req.user.display_name }, { except: req.user.id });
  res.json({ ok: true });
});
