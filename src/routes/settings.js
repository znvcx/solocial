import express, { Router } from 'express';
import { q, tx, now } from '../db/index.js';
import { config } from '../config.js';
import { apiKeyContext, decrypt, encrypt, hashPassword, verifyPassword } from '../lib/crypto.js';
import { HttpError, jsonParse } from '../lib/util.js';
import { PROVIDERS, LLMError } from '../llm/index.js';
import { listModels } from '../llm/models.js';
import { contextForKey, markKeyOk, markKeyError, rebalance } from '../services/settings.js';
import { assertPublicUrl } from '../lib/net.js';
import { enqueue, pendingCount, BUDGET_WAIT, BUDGET_SPREAD_SECONDS } from '../engine/jobs.js';
import * as brain from '../services/brain.js';
import { mePayload } from './auth.js';
import { usageSummary } from '../services/usage.js';
import { activityEstimates } from '../services/verbosity.js';
import { budgetState, sharedBudget, readCap } from '../services/budget.js';
import { verbosityOf, mergeVerbosity } from '../services/tuning.js';
import { emitBubble } from '../lib/bubble.js';
import { ECHO_MIN, ECHO_MAX } from '../services/traits.js';
import { idOf, uuidOf } from '../lib/ids.js';
import { rerollEchoes } from '../services/personas.js';
import { publicRelation, notableRelations } from '../services/relations.js';
import { clearSessionCookie, rateLimit, revokeOtherSessions } from '../lib/auth.js';
import { isOwner, requireOwner } from '../lib/bubble.js';
import { dissolveBubble, recountBubble } from '../services/circle.js';
import { exportMemories } from '../services/memory.js';
import { exportBrainstorms } from '../services/brainstorm.js';
import { setAvatar, clearAvatar, dropAvatarFile, AVATAR_TYPES, AVATAR_MAX_BYTES } from '../services/avatars.js';
import { getRuntimeConfig } from '../services/appConfig.js';

export const router = Router();

// Moteurs IA, consommation, écho et verbosité : la bulle tourne sur les clés de l'hôte, lui seul les règle.
router.use(['/ai', '/activity'], requireOwner);

router.get('/providers', (_req, res) => res.json(PROVIDERS));

router.put('/profile', (req, res) => {
  const u = req.user;
  const name = req.body.name !== undefined ? String(req.body.name).trim() : u.display_name;
  const bio = req.body.bio !== undefined ? String(req.body.bio).trim() : u.bio;
  const echo = req.body.echoLevel !== undefined ? Number(req.body.echoLevel) : u.echo_level;
  const activity = req.body.activityLevel !== undefined ? Number(req.body.activityLevel) : u.activity_level;
  const language = ['fr', 'en'].includes(req.body.language) ? req.body.language : u.language;
  if (name.length < 1 || name.length > 40) throw new HttpError(400, 'Ton pseudo doit faire 1 à 40 caractères.');
  if (bio.length > 200) throw new HttpError(400, 'La bio est limitée à 200 caractères.');
  if (!(echo >= ECHO_MIN && echo <= ECHO_MAX)) throw new HttpError(400, `Le niveau d'écho va de ${ECHO_MIN} (hostile) à ${ECHO_MAX}.`);
  if (![0, 1, 2, 3].includes(activity)) throw new HttpError(400, "Niveau d'activité inconnu.");
  // Comment les membres te traitent : réglage de chacun, pour lui seul (même dans la bulle d'un autre).
  const self = req.body.echoSelf;
  if (self !== undefined && self !== null && !(Number.isInteger(self) && self >= ECHO_MIN && self <= ECHO_MAX)) throw new HttpError(400, `Ce réglage va de ${ECHO_MIN} (hostile) à ${ECHO_MAX}.`);
  for (const k of ['relationDrift', 'allowHostile']) if (req.body[k] !== undefined && typeof req.body[k] !== 'boolean') throw new HttpError(400, 'Ce réglage est oui ou non.');
  const bubbleWide = ['echoLevel', 'activityLevel', 'language', 'allowHostile'].some((k) => req.body[k] !== undefined);
  if (bubbleWide && !isOwner(u)) throw new HttpError(403, 'L’écho, la verbosité, la langue et l’hostilité permise dans la bulle se règlent par son hôte.');
  tx(() => {
    q.run('UPDATE users SET display_name = ?, bio = ?, echo_level = ?, activity_level = ?, language = ? WHERE id = ?', name, bio, Math.round(echo), activity, language, u.id);
    if (self !== undefined) q.run('UPDATE users SET echo_self = ? WHERE id = ?', self, u.id);
    if (req.body.relationDrift !== undefined) q.run('UPDATE users SET relation_drift = ? WHERE id = ?', req.body.relationDrift ? 1 : 0, u.id);
    // L'hôte décide si des membres peuvent devenir hostiles envers les humains de sa bulle (lui compris).
    if (req.body.allowHostile !== undefined) q.run('UPDATE users SET allow_hostile = ? WHERE id = ?', req.body.allowHostile ? 1 : 0, u.id);
  });
  // Le curseur a bougé : chaque membre retire son niveau d'écho autour de la nouvelle position.
  if (Math.round(echo) !== u.echo_level) rerollEchoes(u.id);
  res.json(mePayload(u.id));
});

// Photo de profil : le corps de la requête est l'image brute. Il n'est lu qu'une fois la session vérifiée
// et la limite d'envois passée, et seulement pour les types d'image acceptés.
const readImage = express.raw({ type: AVATAR_TYPES, limit: AVATAR_MAX_BYTES });
const avatarLimit = (req, _res, next) => {
  rateLimit(`avatar:${req.user.id}`, 20, 3600_000);
  next();
};

router.put('/avatar', avatarLimit, readImage, async (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'Envoie une image (JPEG, PNG, WebP, GIF ou AVIF).');
  await setAvatar(req.user.id, req.body);
  res.json(mePayload(req.user.id));
});

router.delete('/avatar', (req, res) => {
  clearAvatar(req.user.id);
  res.json(mePayload(req.user.id));
});

// ---------------------------------------------------------------- apparence

const THEMES = ['bulle', 'lagune', 'prune', 'agrume', 'foret', 'klein', 'ocean', 'sakura', 'ardoise', 'cafe', 'contraste'];
const MODES = ['auto', 'light', 'dark'];
const COLOR_KEYS = ['brume', 'papier', 'encre', 'lien'];

router.put('/appearance', (req, res) => {
  const theme = String(req.body.theme || 'bulle');
  const mode = String(req.body.mode || 'auto');
  const accent = req.body.accent ? String(req.body.accent).toLowerCase() : null;
  // Couleurs du thème réglées à la main, séparément pour le clair et le sombre.
  const colors = {};
  for (const scheme of ['light', 'dark']) {
    const src = req.body.colors?.[scheme];
    if (!src || typeof src !== 'object') continue;
    for (const key of COLOR_KEYS) {
      if (src[key] == null || src[key] === '') continue;
      const value = String(src[key]).toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(value)) throw new HttpError(400, 'Les couleurs doivent être au format #rrggbb.');
      (colors[scheme] ||= {})[key] = value;
    }
  }
  if (!THEMES.includes(theme)) throw new HttpError(400, 'Thème inconnu.');
  if (!MODES.includes(mode)) throw new HttpError(400, 'Mode inconnu : auto, clair ou sombre.');
  if (accent !== null && !/^#[0-9a-f]{6}$/.test(accent)) throw new HttpError(400, 'La couleur doit être au format #rrggbb.');
  q.run('UPDATE users SET appearance = ? WHERE id = ?', JSON.stringify({ theme, mode, accent, colors }), req.user.id);
  res.json(mePayload(req.user.id));
});

// ---------------------------------------------------------------- moteurs IA

const MAX_KEYS = 8;

/** Valide les champs d'un moteur ; renvoie les colonnes à enregistrer. */
async function readKeyFields(userId, body, current = null) {
  const provider = current ? current.provider : String(body.provider || '');
  const spec = PROVIDERS[provider];
  if (!spec) throw new HttpError(400, 'Choisis un fournisseur dans la liste.');
  const model = provider === 'demo' ? 'demo' : String(body.model ?? current?.model ?? '').trim();
  if (!model) throw new HttpError(400, 'Indique le nom du modèle à utiliser.');
  let baseUrl = null;
  const newKey = provider === 'demo' ? '' : String(body.apiKey || '').trim();
  if (newKey.length > 1000) throw new HttpError(400, 'Cette clé API est anormalement longue.');
  let keptEnc = current?.api_key_enc || null;
  if (provider === 'openai_compatible') {
    baseUrl = String(body.baseUrl ?? current?.base_url ?? '').trim();
    if (!baseUrl) throw new HttpError(400, "Indique l'URL de base de ton serveur (ex : https://api.mistral.ai/v1).");
    const url = await assertPublicUrl(baseUrl);
    // La clé enregistrée ne suit pas un changement d'adresse : sinon une session volée suffirait
    // à l'envoyer vers un serveur pirate (il n'aurait plus qu'à cliquer sur « Tester »).
    if (current && keptEnc && baseUrl !== current.base_url && !newKey) {
      throw new HttpError(400, "L'adresse du serveur a changé : colle à nouveau la clé API à lui confier.");
    }
    if (body.clearKey === true && !newKey) keptEnc = null;
    // Une clé envoyée en HTTP circule en clair. Permis seulement pour un serveur local (ALLOW_PRIVATE_URLS).
    if (url.protocol !== 'https:' && (newKey || keptEnc) && !config.allowPrivateUrls) {
      throw new HttpError(400, 'Une clé API ne peut être envoyée qu’en HTTPS : utilise une adresse en https://.');
    }
  }
  const keyEnc = newKey ? encrypt(newKey, apiKeyContext(userId)) : keptEnc;
  const keyHint = newKey ? (newKey.length >= 12 ? newKey.slice(-4) : null) : keyEnc ? current?.key_hint || null : null;
  if (spec.needsKey && !keyEnc) throw new HttpError(400, `Colle ta clé API ${spec.label}.`);
  const label = body.label !== undefined ? String(body.label).trim().slice(0, 40) || null : current?.label ?? null;
  return { provider, model, baseUrl, keyEnc, keyHint, label };
}

/** Après un changement de moteur : les jobs suspendus repartent, le casting se complète, les flux en attente sont lus. */
function afterKeysChanged(userId) {
  q.run("UPDATE jobs SET status = 'queued', attempts = 0, run_at = ? WHERE user_id = ? AND status = 'failed' AND last_error = 'suspendu : clé refusée'", now(), userId);
  if (!pendingCount(userId, 'bootstrap_cast')) enqueue(userId, 'bootstrap_cast');
  for (const f of q.all('SELECT id FROM feeds WHERE user_id = ? AND last_fetched_at IS NULL', userId)) {
    enqueue(userId, 'fetch_feed', { feedId: f.id, initial: true }, 2_000);
  }
}

/** Tarif personnalisé en $ par million de jetons ; deux champs vides reviennent à la grille connue. */
function readPrice(body) {
  const parse = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : Number(String(v).replace(',', '.')));
  const pin = parse(body.priceIn);
  const pout = parse(body.priceOut);
  if (pin === null && pout === null) return [null, null];
  if (pin === null || pout === null) throw new HttpError(400, 'Indique le tarif d’entrée et celui de sortie, ou laisse les deux vides.');
  if (![pin, pout].every((n) => Number.isFinite(n) && n >= 0 && n <= 10_000)) throw new HttpError(400, 'Un tarif est un nombre de dollars par million de jetons, entre 0 et 10 000.');
  return [pin, pout];
}

router.get('/ai/usage', (req, res) => res.json(usageSummary(req.user.id)));

/** Verbosité : volumes et coût estimé par heure de présence, pour chaque niveau, et réglages fins. */
router.get('/activity', (req, res) => res.json(activityEstimates(req.user.id)));

router.put('/activity', (req, res) => {
  const u = req.user;
  const level = req.body.level !== undefined ? Number(req.body.level) : u.activity_level;
  if (![0, 1, 2, 3].includes(level)) throw new HttpError(400, "Niveau d'activité inconnu.");
  const prefs = req.body.verbosity !== undefined ? mergeVerbosity(verbosityOf(u), req.body.verbosity) : verbosityOf(u);
  if (!prefs) throw new HttpError(400, 'Réglage de verbosité inconnu.');
  q.run('UPDATE users SET activity_level = ?, verbosity = ? WHERE id = ?', level, JSON.stringify(prefs), u.id);
  res.json({ ...activityEstimates(u.id), level });
});

/** Plafonds de dépense : par jour et par mois civil (UTC), en dollars ; vide = pas de plafond. */
router.get('/ai/budget', (req, res) => res.json(budgetState(req.user.id)));

/** Après un changement qui bouge le budget (plafond, tarif) : les jobs en attente repartent ou se recalent sur la reprise. */
function rescheduleBudgetJobs(userId) {
  const state = budgetState(userId);
  if (!state.blocked) {
    q.run("UPDATE jobs SET run_at = ?, last_error = NULL WHERE user_id = ? AND status = 'queued' AND last_error = ?", now(), userId, BUDGET_WAIT);
  } else {
    // Si la remise à zéro est avancée, répartit les jobs encore prévus après la nouvelle demi-heure de reprise.
    q.run(
      `UPDATE jobs SET run_at = datetime(?, abs(random() % ?) || ' seconds')
       WHERE user_id = ? AND status = 'queued' AND last_error = ? AND run_at >= datetime(?, ? || ' seconds')`,
      state.resetsAt, BUDGET_SPREAD_SECONDS, userId, BUDGET_WAIT, state.resetsAt, BUDGET_SPREAD_SECONDS
    );
  }
  return state;
}

router.put('/ai/budget', (req, res) => {
  const daily = readCap(req.body.daily);
  const monthly = readCap(req.body.monthly);
  if (daily === undefined || monthly === undefined) throw new HttpError(400, 'Un plafond est un montant en dollars, entre 0 et 100 000, ou vide.');
  const userId = req.user.id;
  // Nouveaux plafonds : les alertes repartent de zéro.
  q.run('UPDATE users SET budget_daily = ?, budget_monthly = ?, budget_notice = NULL WHERE id = ?', daily, monthly, userId);
  const state = rescheduleBudgetJobs(userId);
  emitBubble(userId, 'ai:budget', sharedBudget(state));
  res.json(state);
});

const ownKey = (userId, id) => {
  const k = q.one('SELECT * FROM ai_keys WHERE id = ? AND user_id = ?', idOf('ai_keys', id), userId);
  if (!k) throw new HttpError(404, 'Moteur introuvable.');
  return k;
};

/**
 * Modèles disponibles pour une clé en cours de saisie, ou pour celle d'un moteur déjà enregistré.
 * La clé enregistrée ne part que vers l'adresse pour laquelle elle a été donnée.
 */
router.post('/ai/models', async (req, res) => {
  const userId = req.user.id;
  rateLimit(`models:${userId}`, 60);
  const provider = String(req.body.provider || '');
  if (!PROVIDERS[provider] || provider === 'demo') throw new HttpError(400, 'Choisis un fournisseur dans la liste.');
  const custom = provider === 'openai_compatible';
  const baseUrl = custom ? String(req.body.baseUrl || '').trim() : null;
  if (custom && !baseUrl) throw new HttpError(400, "Indique d'abord l'URL de base de ton serveur.");
  let apiKey = String(req.body.apiKey || '').trim();
  if (apiKey.length > 1000) throw new HttpError(400, 'Cette clé API est anormalement longue.');
  if (!apiKey && req.body.key) {
    const row = ownKey(userId, req.body.key);
    if (row.api_key_enc && row.provider === provider && (!custom || row.base_url === baseUrl)) {
      try {
        apiKey = decrypt(row.api_key_enc, apiKeyContext(userId));
      } catch {
        apiKey = ''; // secret changé : la clé doit être ressaisie
      }
    }
  }
  if (!apiKey && PROVIDERS[provider].needsKey) throw new HttpError(400, `Colle ta clé API ${PROVIDERS[provider].label}.`);
  if (custom && apiKey && (await assertPublicUrl(baseUrl)).protocol !== 'https:' && !config.allowPrivateUrls) {
    throw new HttpError(400, 'Une clé API ne peut être envoyée qu’en HTTPS : utilise une adresse en https://.');
  }
  try {
    res.json({ models: await listModels({ provider, apiKey, baseUrl }) });
  } catch (err) {
    throw err instanceof LLMError ? new HttpError(400, err.message) : err;
  }
});

router.post('/ai/keys', async (req, res) => {
  const userId = req.user.id;
  const maxKeys = getRuntimeConfig('integrations.maxAiKeys', MAX_KEYS);
  const count = q.one('SELECT COUNT(*) AS n FROM ai_keys WHERE user_id = ?', userId).n;
  if (count >= maxKeys) throw new HttpError(400, `Tu peux brancher jusqu'à ${maxKeys} moteurs.`);
  const f = await readKeyFields(userId, req.body);
  const r = q.run(
    'INSERT INTO ai_keys (user_id, provider, model, label, api_key_enc, key_hint, base_url, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    userId,
    f.provider,
    f.model,
    f.label,
    f.keyEnc,
    f.keyHint,
    f.baseUrl,
    count === 0 ? 1 : 0
  );
  // Un nouveau moteur prend sa part des membres existants : la bulle gagne une voix.
  if (count > 0 && req.body.rebalance !== false) rebalance(userId);
  afterKeysChanged(userId);
  res.status(201).json({ ...mePayload(userId), keyId: uuidOf('ai_keys', r.lastInsertRowid) });
});

router.patch('/ai/keys/:id', async (req, res) => {
  const userId = req.user.id;
  const key = ownKey(userId, req.params.id);
  const f = await readKeyFields(userId, req.body, key);
  const wasBlocked = budgetState(userId).blocked;
  q.run(
    "UPDATE ai_keys SET model = ?, label = ?, api_key_enc = ?, key_hint = ?, base_url = ?, status = 'ok', last_error = NULL, last_error_at = NULL WHERE id = ?",
    f.model,
    f.label,
    f.keyEnc,
    f.keyHint,
    f.baseUrl,
    key.id
  );
  if (req.body.isDefault) {
    q.run('UPDATE ai_keys SET is_default = (id = ?) WHERE user_id = ?', key.id, userId);
  }
  if ('priceIn' in req.body || 'priceOut' in req.body) {
    const [pin, pout] = readPrice(req.body);
    q.run('UPDATE ai_keys SET price_in = ?, price_out = ? WHERE id = ?', pin, pout, key.id);
  }
  // Un tarif ou un modèle changé recalcule la dépense : un budget débloqué libère les jobs qui l'attendaient.
  const state = rescheduleBudgetJobs(userId);
  if (state.blocked !== wasBlocked) emitBubble(userId, 'ai:budget', sharedBudget(state));
  afterKeysChanged(userId);
  res.json(mePayload(userId));
});

router.post('/ai/keys/:id/test', async (req, res) => {
  const userId = req.user.id;
  const key = ownKey(userId, req.params.id);
  const started = Date.now();
  try {
    const out = await brain.ping(contextForKey(userId, key.id));
    markKeyOk(userId, key.id);
    res.json({ ok: out.ok, ms: Date.now() - started });
  } catch (err) {
    if (!(err instanceof LLMError)) throw err;
    markKeyError(userId, key.id, err);
    res.json({ ok: false, error: err.message });
  }
});

router.delete('/ai/keys/:id', (req, res) => {
  const userId = req.user.id;
  const key = ownKey(userId, req.params.id);
  const count = q.one('SELECT COUNT(*) AS n FROM ai_keys WHERE user_id = ?', userId).n;
  if (count <= 1) throw new HttpError(400, 'Garde au moins un moteur : sans lui, ta bulle se tait.');
  q.run('DELETE FROM ai_keys WHERE id = ?', key.id);
  if (key.is_default) q.run('UPDATE ai_keys SET is_default = 1 WHERE id = (SELECT id FROM ai_keys WHERE user_id = ? ORDER BY id LIMIT 1)', userId);
  rebalance(userId);
  res.json(mePayload(userId));
});

router.post('/ai/rebalance', (req, res) => {
  rebalance(req.user.id);
  res.json(mePayload(req.user.id));
});

router.put('/password', (req, res) => {
  rateLimit(`password:${req.user.id}`, 5);
  const current = String(req.body.current || '');
  const next = String(req.body.password || '');
  if (!verifyPassword(current, req.user.password_hash)) throw new HttpError(403, 'Mot de passe actuel incorrect.');
  if (next.length < 8 || next.length > 256) throw new HttpError(400, 'Le nouveau mot de passe doit faire entre 8 et 256 caractères.');
  q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(next), req.user.id);
  // Toutes les autres sessions tombent : un mot de passe changé après une fuite doit en couper l'accès.
  revokeOtherSessions(req, req.user.id);
  res.json({ ok: true });
});

/** « Déconnecter mes autres appareils » : seule la session en cours survit. */
router.post('/sessions/revoke-others', (req, res) => {
  res.json({ revoked: revokeOtherSessions(req, req.user.id) });
});

/**
 * Export de toutes les données du compte, en JSON lisible : profil, sources, filtres, articles,
 * membres, posts et discussions. Les clés API n'y figurent jamais.
 */
router.get('/export', (req, res) => {
  rateLimit(`export:${req.user.id}`, 10, 3600_000);
  if (!isOwner(req.user)) return exportPersonal(req, res);
  const userId = req.user.id;
  const u = q.one('SELECT * FROM users WHERE id = ?', userId);
  const json = (s) => jsonParse(s, []);
  const feeds = q.all('SELECT * FROM feeds WHERE user_id = ? ORDER BY category, title', userId);
  const feedUrl = new Map(feeds.map((f) => [f.id, f.url]));
  const personas = q.all('SELECT * FROM personas WHERE user_id = ? ORDER BY id', userId);
  const handle = new Map(personas.map((p) => [p.id, p.handle]));
  const humans = new Map(q.all('SELECT id, username FROM users WHERE id IN (SELECT author_id FROM posts WHERE user_id = ? UNION SELECT author_id FROM comments WHERE user_id = ?)', userId, userId).map((h) => [h.id, h.username]));
  const author = (personaId, authorId) => (personaId ? `@${handle.get(personaId)}` : `@${humans.get(authorId) || u.username}`);
  const comments = q.all('SELECT * FROM comments WHERE user_id = ? ORDER BY id', userId);
  const byPost = comments.reduce((acc, c) => ((acc[c.post_id] ||= []).push(c), acc), {});
  const commentUuid = new Map(comments.map((c) => [c.id, c.uuid]));
  const articleLink = new Map(q.all('SELECT a.id, a.link FROM articles a WHERE a.user_id = ? AND a.id IN (SELECT article_id FROM posts WHERE user_id = ?)', userId, userId).map((a) => [a.id, a.link]));

  const data = {
    format: 'solocial-export',
    version: 1,
    exportedAt: new Date().toISOString(),
    profile: {
      handle: u.username,
      name: u.display_name,
      email: u.email,
      bio: u.bio,
      language: u.language,
      echoLevel: u.echo_level,
      activityLevel: u.activity_level,
      verbosity: verbosityOf(u),
      budget: { daily: u.budget_daily, monthly: u.budget_monthly },
      membersTowardMe: u.echo_self,
      relationsEvolve: u.relation_drift !== 0,
      followers: u.follower_count,
      createdAt: u.created_at,
    },
    interests: q.all('SELECT topic, weight, mentions FROM interests WHERE user_id = ? ORDER BY weight DESC', userId),
    memories: exportMemories(userId),
    brainstorms: exportBrainstorms(userId),
    feeds: feeds.map((f) => ({ url: f.url, title: f.title, siteUrl: f.site_url, category: f.category, active: !!f.active, createdAt: f.created_at })),
    filters: q.all('SELECT term, mode, feed_id FROM filters WHERE user_id = ?', userId).map((r) => ({ term: r.term, mode: r.mode, feed: r.feed_id ? feedUrl.get(r.feed_id) : null })),
    articles: q.all(
      `SELECT a.*, CASE WHEN m.read_set = 1 THEN m.read_at ELSE a.read_at END AS read_at, m.starred_at AS starred_at
       FROM articles a LEFT JOIN article_marks m ON m.article_id = a.id AND m.user_id = ? WHERE a.user_id = ? ORDER BY a.sort_at DESC`,
      userId,
      userId
    ).map((a) => ({
      title: a.title,
      link: a.link,
      feed: feedUrl.get(a.feed_id),
      summary: a.summary,
      publishedAt: a.published_at,
      receivedAt: a.created_at,
      readAt: a.read_at,
      starredAt: a.starred_at,
      filtered: !!a.filtered,
    })),
    members: personas.map((p) => ({
      handle: p.handle,
      name: p.display_name,
      bio: p.bio,
      interests: json(p.interests),
      character: p.archetype,
      worldview: p.worldview,
      register: p.register,
      agreeableness: p.agreeableness,
      echoLevel: p.echo_level,
      relationWithMe: relationExport(u, p),
      followed: !!p.followed,
      muted: !!p.muted,
      followsYou: !!q.one('SELECT 1 FROM persona_follows WHERE persona_id = ? AND user_id = ?', p.id, userId),
      joinedAt: p.created_at,
    })),
    posts: q.all('SELECT * FROM posts WHERE user_id = ? ORDER BY id', userId).map((p) => ({
      id: p.uuid,
      author: author(p.persona_id, p.author_id),
      content: p.content,
      article: p.article_id ? articleLink.get(p.article_id) || null : null,
      topics: json(p.topics),
      likes: p.like_count,
      createdAt: p.created_at,
      editedAt: p.edited_at,
      comments: (byPost[p.id] || []).map((c) => ({
        id: c.uuid,
        replyTo: c.parent_id ? commentUuid.get(c.parent_id) || null : null,
        author: author(c.persona_id, c.author_id),
        content: c.content,
        likes: c.like_count,
        createdAt: c.created_at,
        editedAt: c.edited_at,
      })),
    })),
  };
  res.set('Content-Disposition', `attachment; filename="solocial-${u.username}-${new Date().toISOString().slice(0, 10)}.json"`);
  res.type('application/json').send(JSON.stringify(data, null, 2));
});

/**
 * Export d'un proche : son profil, ses centres d'intérêt, ce qu'il a écrit dans la bulle et ses articles enregistrés.
 * Le reste (sources, membres, discussions des autres) appartient à la bulle de l'hôte.
 */
/** Relation d'une personne avec un membre, pour l'export : choix fixe, humeur du moment, niveau appliqué. */
const relationExport = (human, persona) => {
  const r = publicRelation(human, persona);
  return { fixed: r.manual, mood: r.mood, effective: r.echo };
};

function exportPersonal(req, res) {
  const u = req.user;
  const json = (s) => jsonParse(s, []);
  const data = {
    format: 'solocial-export',
    version: 1,
    scope: 'personal',
    exportedAt: new Date().toISOString(),
    profile: { handle: u.username, name: u.display_name, email: u.email, bio: u.bio, createdAt: u.created_at, joinedAt: u.joined_at, membersTowardMe: u.echo_self, relationsEvolve: u.relation_drift !== 0 },
    relations: notableRelations(u, req.bubbleId).map(({ persona, relation }) => ({ member: `@${persona.handle}`, ...relationExport(u, persona) })),
    memories: exportMemories(u.id),
    brainstorms: exportBrainstorms(u.id),
    interests: q.all('SELECT topic, weight, mentions FROM interests WHERE user_id = ? ORDER BY weight DESC', u.id),
    posts: q.all('SELECT * FROM posts WHERE author_id = ? AND persona_id IS NULL ORDER BY id', u.id).map((p) => ({
      id: p.uuid,
      content: p.content,
      topics: json(p.topics),
      likes: p.like_count,
      createdAt: p.created_at,
      editedAt: p.edited_at,
    })),
    comments: q.all('SELECT c.*, p.uuid AS post_uuid FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.author_id = ? ORDER BY c.id', u.id).map((c) => ({
      id: c.uuid,
      post: c.post_uuid,
      content: c.content,
      createdAt: c.created_at,
      editedAt: c.edited_at,
    })),
    starred: q.all(
      'SELECT a.title, a.link, m.starred_at FROM article_marks m JOIN articles a ON a.id = m.article_id WHERE m.user_id = ? AND m.starred_at IS NOT NULL ORDER BY m.starred_at DESC',
      u.id
    ).map((a) => ({ title: a.title, link: a.link, starredAt: a.starred_at })),
  };
  res.set('Content-Disposition', `attachment; filename="solocial-${u.username}-${new Date().toISOString().slice(0, 10)}.json"`);
  res.type('application/json').send(JSON.stringify(data, null, 2));
}

router.delete('/account', (req, res) => {
  // Mot de passe redemandé : une session volée ne suffit pas à tout effacer. 403 et non 401 :
  // la session reste valide, seule la confirmation est fausse.
  rateLimit(`delete:${req.user.id}`, 5);
  if (!verifyPassword(String(req.body?.password || ''), req.user.password_hash)) {
    throw new HttpError(403, 'Mot de passe incorrect.');
  }
  // L'hôte s'en va : ses proches repartent chacun avec leur propre bulle (vide), la sienne disparaît.
  if (isOwner(req.user)) dissolveBubble(req.user.id);
  q.run('DELETE FROM users WHERE id = ?', req.user.id); // sessions, posts, clés… suivent par ON DELETE CASCADE
  dropAvatarFile(req.user.avatar_file);
  // Un proche s'en va : ses likes et commentaires partent avec lui, les compteurs de la bulle suivent.
  if (!isOwner(req.user)) recountBubble(req.bubbleId);
  clearSessionCookie(res);
  res.json({ ok: true });
});
