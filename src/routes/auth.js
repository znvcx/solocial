import { Router } from 'express';
import crypto from 'node:crypto';
import { q, tx } from '../db/index.js';
import { hashPassword, verifyPassword, sha256 } from '../lib/crypto.js';
import { createSession, destroySession, rateLimit, requireAuth, revokeUserSessions } from '../lib/auth.js';
import { HttpError, jsonParse, slugHandle } from '../lib/util.js';
import { engineSource, hasInstanceAccess, instanceHasKeys, publicKeys, sharedKeys, topInterests } from '../services/settings.js';
import { budgetState, sharedBudget } from '../services/budget.js';
import { unreadCount } from '../services/notifications.js';
import { unreadTotal } from '../services/articles.js';
import { bubbleOf, canConfigure, isAdmin, isInstanceAdmin, isOwner, roleOf, publicHuman } from '../lib/bubble.js';
import { findInvite, invitePreview, joinBubble, announceArrival, bubbleName } from '../services/circle.js';
import { enqueue } from '../engine/jobs.js';
import { avatarUrl } from '../services/avatars.js';
import { syncOfficialChangelog, welcomeHumanOfficial } from '../services/official.js';
import { getPublicConfig, getRuntimeConfig } from '../services/appConfig.js';
import { askTelemetry } from '../services/telemetry.js';

export const router = Router();

// Haché factice : une adresse inconnue coûte le même calcul scrypt qu'un vrai,
// pour que le temps de réponse ne révèle pas quels comptes existent.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

export function mePayload(userId) {
  const u = q.one('SELECT * FROM users WHERE id = ?', userId);
  const bubbleId = bubbleOf(u);
  const host = bubbleId === u.id ? u : q.one('SELECT * FROM users WHERE id = ?', bubbleId);
  // Une clé, son adresse et son coût ne regardent que son propriétaire ; les autres ne voient que l'état des moteurs.
  const source = engineSource(bubbleId, u.id);
  const ownKeys = publicKeys(u.id);
  const keys = !source ? [] : source.owner === u.id ? ownKeys : sharedKeys(source.owner);
  const payer = source?.payer ?? u.id;
  const budget = budgetState(payer);
  const viewer = { id: u.id, bubble: bubbleId };
  const humans = q.all('SELECT * FROM users WHERE bubble_id = ? ORDER BY joined_at, id', bubbleId).map(publicHuman);
  return {
    telemetryAsk: askTelemetry(isInstanceAdmin(u)),
    user: {
      id: u.uuid,
      email: u.email,
      handle: u.username,
      name: u.display_name,
      bio: u.bio,
      avatarSeed: u.avatar_seed,
      avatar: avatarUrl(u.avatar_file),
      echoLevel: host.echo_level,
      echoSelf: u.echo_self ?? null,
      relationDrift: u.relation_drift !== 0,
      activityLevel: host.activity_level,
      language: host.language,
      followerCount: u.follower_count,
      createdAt: u.created_at,
      appearance: u.appearance ? jsonParse(u.appearance, null) : null,
    },
    // ai : moteur par défaut (null tant qu'aucun n'est utilisable) ; keys : tous les moteurs qui écrivent pour cette personne.
    ai: keys.find((k) => k.isDefault) || keys[0] || null,
    keys,
    // D'où viennent ces moteurs : own (ses clés), host (celles de l'hôte), instance, ou null.
    aiSource: !source ? null : source.owner === null ? 'instance' : source.owner === u.id ? 'own' : 'host',
    // Ses clés personnelles, réglées dans Réglages, et son droit d'utiliser celles de l'instance.
    ownKeys,
    instanceKeys: { allowed: hasInstanceAccess(u), available: instanceHasKeys() },
    isInstanceAdmin: isInstanceAdmin(u),
    canConfigure: canConfigure(u),
    // Plafonds de dépense : les montants pour qui paie, seulement « à l'arrêt jusqu'à… » pour les autres.
    budget: payer === u.id ? budget : sharedBudget(budget),
    // La bulle : son nom, son hôte, ses humains, et la place de la personne (owner, admin, member).
    bubble: {
      name: bubbleName(host),
      customName: host.bubble_name || null,
      role: roleOf(u),
      isOwner: isOwner(u),
      isAdmin: isAdmin(u),
      hostileAllowed: host.allow_hostile !== 0,
      host: { id: host.uuid, handle: host.username, name: host.display_name, avatarSeed: host.avatar_seed, avatar: avatarUrl(host.avatar_file) },
      humans,
    },
    counts: {
      feeds: q.one('SELECT COUNT(*) AS n FROM feeds WHERE user_id = ?', bubbleId).n,
      personas: q.one('SELECT COUNT(*) AS n FROM personas WHERE user_id = ? AND official = 0', bubbleId).n,
      posts: q.one('SELECT COUNT(*) AS n FROM posts WHERE user_id = ? AND persona_id IS NULL AND author_id = ?', bubbleId, userId).n,
      unread: unreadCount(userId),
      unreadArticles: unreadTotal(viewer),
    },
    interests: topInterests(userId, 14),
    config: getPublicConfig(),
  };
}

/**
 * @handle des mentions, tiré du pseudo : unique sur le serveur, et sans homonyme parmi les membres IA
 * de la bulle rejointe (une @mention doit désigner une seule personne).
 */
function handleFor(name, bubbleId) {
  const base = slugHandle(name);
  const free = (h) => !q.one('SELECT 1 FROM users WHERE username = ?', h) && !(bubbleId && q.one('SELECT 1 FROM personas WHERE user_id = ? AND handle = ?', bubbleId, h));
  if (free(base)) return base;
  for (let i = 2; i < 10_000; i++) {
    const h = `${base.slice(0, 20 - String(i).length - 1)}_${i}`;
    if (free(h)) return h;
  }
  return `u_${crypto.randomBytes(8).toString('hex')}`;
}

/** Aperçu d'une invitation, avant inscription : qui invite, qui attend dans la bulle. */
router.get('/invite/:token', (req, res) => {
  rateLimit(`invite:${req.ip}`, 60, 15 * 60_000);
  res.json(invitePreview(req.params.token));
});

router.post('/register', (req, res) => {
  // Une invitation ouvre la porte même quand les inscriptions sont fermées : une instance peut être réservée aux invités.
  rateLimit(`register:${req.ip}`, 10, 3600_000);
  const invite = req.body.invite ? findInvite(String(req.body.invite)) : null;
  const mode = getRuntimeConfig('features.registrationMode', 'open');
  if (mode === 'closed' && !invite) throw new HttpError(403, 'Les inscriptions sont fermées sur ce serveur. Il faut un lien d’invitation.');
  const email = String(req.body.email || '').trim();
  const name = String(req.body.name || '').trim();
  const password = String(req.body.password || '');
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "L'adresse e-mail n'est pas valide.");
  if (name.length < 1 || name.length > 40) throw new HttpError(400, 'Ton pseudo doit faire 1 à 40 caractères.');
  if (password.length < 8 || password.length > 256) throw new HttpError(400, 'Le mot de passe doit faire entre 8 et 256 caractères.');
  if (q.one('SELECT 1 FROM users WHERE email = ?', email)) throw new HttpError(409, 'Un compte existe déjà avec cette adresse.');
  const passwordHash = hashPassword(password);
  const userId = tx(() => {
    const username = handleFor(name, invite?.bubble_id);
    const r = q.run(
      // Le premier compte administre l'instance. En mode « clé personnelle », les suivants n'ont pas accès aux clés de l'instance.
      `INSERT INTO users (email, username, display_name, password_hash, avatar_seed, last_seen_at, instance_keys, instance_admin)
       VALUES (?, ?, ?, ?, ?, datetime('now'), ?, NOT EXISTS (SELECT 1 FROM users WHERE instance_admin = 1))`,
      email,
      username,
      name,
      passwordHash,
      crypto.randomBytes(6).toString('hex'),
      mode === 'own_keys' ? 0 : 1
    );
    if (invite) joinBubble(r.lastInsertRowid, invite);
    return r.lastInsertRowid;
  });
  if (invite) {
    announceArrival(invite.bubble_id, userId);
    welcomeHumanOfficial(invite.bubble_id, userId);
    enqueue(invite.bubble_id, 'welcome_human', { humanId: userId }, 20_000);
  } else {
    syncOfficialChangelog(userId, { emit: false });
  }
  createSession(res, userId);
  res.status(201).json(mePayload(userId));
});

router.post('/login', (req, res) => {
  // L'adresse e-mail sert d'identifiant ; « login » reste accepté pour les anciens clients.
  const email = String(req.body.email ?? req.body.login ?? '').trim().slice(0, 254);
  const password = String(req.body.password || '');
  rateLimit(`login:${req.ip}`);
  // Aussi par compte visé : une attaque répartie sur plusieurs IP reste freinée.
  rateLimit(`login-id:${email.toLowerCase()}`, 20);
  const user = q.one('SELECT * FROM users WHERE email = ?', email);
  const valid = verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !valid) {
    throw new HttpError(401, 'Adresse e-mail ou mot de passe incorrect.');
  }
  createSession(res, user.id);
  res.json(mePayload(user.id));
});

router.post('/logout', (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => res.json(mePayload(req.user.id)));

function validReset(token) {
  const raw = String(token || '').trim();
  if (!raw || raw.length > 100) throw new HttpError(404, 'Ce lien de réinitialisation est invalide ou expiré.');
  const row = q.one(
    `SELECT pr.*, u.display_name, u.username, u.email FROM password_resets pr JOIN users u ON u.id = pr.user_id
     WHERE pr.token_hash = ? AND pr.used_at IS NULL AND pr.expires_at > datetime('now')
       AND pr.created_by = u.bubble_id AND u.bubble_id <> u.id`,
    sha256(raw)
  );
  if (!row) throw new HttpError(404, 'Ce lien de réinitialisation est invalide ou expiré.');
  return row;
}

router.get('/reset/:token', (req, res) => {
  rateLimit(`reset:${req.ip}`, 30);
  const r = validReset(req.params.token);
  res.json({ name: r.display_name, handle: r.username });
});

router.post('/reset/:token', (req, res) => {
  rateLimit(`reset:${req.ip}`, 20);
  const r = validReset(req.params.token);
  const password = String(req.body.password || '');
  if (password.length < 8 || password.length > 200) throw new HttpError(400, 'Le mot de passe doit contenir au moins 8 caractères.');
  tx(() => {
    q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(password), r.user_id);
    q.run("UPDATE password_resets SET used_at = datetime('now') WHERE token_hash = ?", r.token_hash);
    revokeUserSessions(r.user_id);
  });
  createSession(res, r.user_id);
  res.json(mePayload(r.user_id));
});
