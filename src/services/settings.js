import { q, tx, now } from '../db/index.js';
import { apiKeyContext, decrypt, encrypt, isLegacyCipher } from '../lib/crypto.js';
import { emit, emitAll } from '../lib/events.js';
import { emitBubble } from '../lib/bubble.js';
import { currentActor } from '../lib/actor.js';
import { uuidOf } from '../lib/ids.js';
import { HttpError } from '../lib/util.js';
import { PROVIDERS } from '../llm/index.js';
import { priceFor, knownPrice, refreshPrices, vendorOf } from '../llm/pricing.js';

// ---------------------------------------------------------------- moteurs IA
// Une clé appartient à une personne (user_id) ou à l'instance (user_id NULL, gérée par l'administrateur).

const personOf = (id) => q.one('SELECT id, bubble_id, instance_admin, instance_keys FROM users WHERE id = ?', id);
const hasKeys = (owner) => !!q.one('SELECT 1 FROM ai_keys WHERE user_id IS ? LIMIT 1', owner);

/** Droit d'utiliser les clés de l'instance : l'administrateur toujours, les autres selon son choix. */
export const hasInstanceAccess = (user) => !!user && (!!user.instance_admin || !!user.instance_keys);
export const instanceHasKeys = () => hasKeys(null);

/**
 * Sur quelles clés écrire pour cette bulle, et à qui compter la dépense. Dans l'ordre :
 * la clé personnelle de la personne qui agit, celle de l'hôte de la bulle, puis celles de l'instance si elle y a droit.
 * Sans personne derrière (vie autonome de la bulle), c'est l'hôte. owner : propriétaire des clés (null = l'instance).
 */
export function engineSource(bubbleId, actorId = currentActor()) {
  const host = personOf(bubbleId);
  if (!host) return null;
  const actor = actorId && actorId !== bubbleId ? personOf(actorId) : null;
  const who = actor?.bubble_id === bubbleId ? actor : host;
  if (hasKeys(who.id)) return { payer: who.id, owner: who.id };
  if (who !== host && hasKeys(host.id)) return { payer: host.id, owner: host.id };
  if (hasInstanceAccess(who) && instanceHasKeys()) return { payer: who.id, owner: null };
  return null;
}

/** Même règle en SQL, pour l'hôte seul (alias : la table users) : quelles bulles peuvent vivre toutes seules. */
export const hostHasAI = (alias) => `(EXISTS (SELECT 1 FROM ai_keys k WHERE k.user_id = ${alias}.id)
  OR ((${alias}.instance_admin = 1 OR ${alias}.instance_keys = 1) AND EXISTS (SELECT 1 FROM ai_keys k WHERE k.user_id IS NULL)))`;

/** Refus clair quand personne ne peut écrire : il manque une clé, ou le droit d'utiliser celles de l'instance. */
export function needAI(bubbleId, what) {
  if (hasAI(bubbleId)) return;
  const who = personOf(currentActor() ?? bubbleId);
  throw new HttpError(400, instanceHasKeys() && !hasInstanceAccess(who) ? `Ajoute ta clé IA dans Réglages ${what}.` : `Configure un moteur IA dans Réglages ${what}.`);
}

function toAI(row) {
  let apiKey = null;
  if (row.api_key_enc) {
    try {
      apiKey = decrypt(row.api_key_enc, apiKeyContext(row.user_id));
    } catch {
      apiKey = null; // secret changé : la clé doit être ressaisie
    }
  }
  return { id: row.id, provider: row.provider, model: row.model, baseUrl: row.base_url, apiKey, status: row.status, label: keyLabel(row) };
}

/**
 * Au démarrage : rechiffre les clés de l'ancien format (v1) dans le format lié au propriétaire (v2),
 * et signale fort un secret qui ne correspond pas à la base (restauration sans le bon APP_SECRET).
 */
export function checkKeyEncryption() {
  const rows = q.all('SELECT id, user_id, api_key_enc FROM ai_keys WHERE api_key_enc IS NOT NULL');
  let upgraded = 0;
  let unreadable = 0;
  tx(() => {
    for (const row of rows) {
      const context = apiKeyContext(row.user_id);
      let plain;
      try {
        plain = decrypt(row.api_key_enc, context);
      } catch {
        unreadable++;
        continue;
      }
      if (isLegacyCipher(row.api_key_enc)) {
        q.run('UPDATE ai_keys SET api_key_enc = ? WHERE id = ?', encrypt(plain, context), row.id);
        upgraded++;
      }
    }
  });
  if (upgraded) console.log(`[sécurité] ${upgraded} clé(s) API rechiffrée(s) au format v2.`);
  if (unreadable) {
    console.error(
      `[sécurité] ${unreadable} clé(s) API sur ${rows.length} sont illisibles : le secret de chiffrement (APP_SECRET ou .secret) ` +
        'ne correspond pas à cette base. Remets le secret d’origine, sinon ces clés devront être ressaisies dans Réglages.'
    );
  }
  return { total: rows.length, upgraded, unreadable };
}

export function keyLabel(row) {
  if (row.label) return row.label;
  if (row.provider === 'demo') return 'Mode démo';
  return `${PROVIDERS[row.provider]?.label || row.provider} · ${row.model}`;
}

export const hasAI = (bubbleId) => !!engineSource(bubbleId);
/** Moteurs d'une personne, ou de l'instance (owner null). */
export const listKeyRows = (owner) => q.all('SELECT * FROM ai_keys WHERE user_id IS ? ORDER BY is_default DESC, id', owner);

/** Moteur par défaut, ou à défaut le premier moteur en état de marche. */
function defaultRow(userId) {
  const rows = listKeyRows(userId);
  return rows.find((r) => r.is_default && r.status === 'ok') || rows.find((r) => r.status === 'ok') || rows[0] || null;
}

/** Contexte pour parler au LLM au nom d'une bulle (moteur par défaut). user : l'hôte ; payer : à qui compter l'appel. */
export function getContext(bubbleId) {
  const user = q.one('SELECT * FROM users WHERE id = ?', bubbleId);
  const source = user && engineSource(bubbleId);
  return source ? { user, ...source, ai: toAI(defaultRow(source.owner)) } : null;
}

/** Chaque persona écrit avec son propre moteur ; si celui-ci est en panne, il emprunte le moteur par défaut. */
export function contextFor(ctx, persona) {
  if (!persona) return ctx;
  if (ctx.owner !== undefined && ctx.owner !== ctx.user.id) {
    // Clés d'un proche ou de l'instance : les membres n'y sont pas affectés, on les répartit de façon stable.
    const rows = listKeyRows(ctx.owner).filter((r) => r.status === 'ok');
    return rows.length ? { ...ctx, ai: toAI(rows[persona.id % rows.length]) } : ctx;
  }
  if (!persona.ai_key_id) return ctx;
  const row = q.one('SELECT * FROM ai_keys WHERE id = ? AND user_id = ?', persona.ai_key_id, ctx.user.id);
  if (!row || row.status !== 'ok') return ctx;
  return { ...ctx, ai: toAI(row) };
}

/** Contexte qui force un moteur précis, même en erreur (pour le tester). */
export function contextForKey(userId, keyId, owner = userId) {
  const user = q.one('SELECT * FROM users WHERE id = ?', userId);
  const row = q.one('SELECT * FROM ai_keys WHERE id = ? AND user_id IS ?', keyId, owner);
  return user && row ? { user, payer: userId, owner, ai: { ...toAI(row), status: 'ok' } } : null;
}

export function publicKey(row) {
  return {
    id: row.uuid,
    provider: row.provider,
    model: row.model,
    label: keyLabel(row),
    customLabel: row.label,
    keyHint: row.key_hint,
    baseUrl: row.base_url,
    isDefault: !!row.is_default,
    status: row.status,
    lastError: row.last_error,
    lastErrorAt: row.last_error_at,
    personas: q.one('SELECT COUNT(*) AS n FROM personas WHERE ai_key_id = ? AND official = 0', row.id).n,
    price: priceFor(row),
    knownPrice: knownPrice(vendorOf(row.provider, row.base_url), row.model),
  };
}

export function publicKeys(owner) {
  const rows = listKeyRows(owner);
  // En arrière-plan : un vrai moteur garde un tarif à jour, une bulle en mode démo n'appelle personne.
  if (rows.some((r) => r.provider !== 'demo')) refreshPrices();
  return rows.map(publicKey);
}

/** Ce qu'on voit des moteurs d'un autre (l'hôte, ou l'instance) : leur état, jamais leur clé, leur adresse, leur coût ni leur erreur. */
export const sharedKeys = (owner) =>
  listKeyRows(owner).map((row) => ({ id: row.uuid, provider: row.provider, label: keyLabel(row), isDefault: !!row.is_default, status: row.status, shared: true }));

const admins = () => q.all('SELECT id FROM users WHERE instance_admin = 1').map((r) => r.id);

/** Le détail de la panne ne va qu'à qui peut la réparer : le propriétaire de la clé, ou l'administrateur pour l'instance. */
export function markKeyError(owner, keyId, err) {
  const r = q.run("UPDATE ai_keys SET status = 'error', last_error = ?, last_error_at = ? WHERE id = ? AND user_id IS ?", err.message, now(), keyId, owner);
  if (!r.changes) return;
  const row = q.one('SELECT * FROM ai_keys WHERE id = ?', keyId);
  const state = { keyId: row.uuid, label: keyLabel(row) };
  if (owner === null) emitAll('ai:error', state);
  else emitBubble(owner, 'ai:error', state, { except: owner });
  for (const id of owner === null ? admins() : [owner]) emit(id, 'ai:error', { ...state, message: err.message });
}

export function markKeyOk(owner, keyId) {
  const r = q.run("UPDATE ai_keys SET status = 'ok', last_error = NULL, last_error_at = NULL WHERE id = ? AND user_id IS ? AND status <> 'ok'", keyId, owner);
  if (!r.changes) return;
  resumeJobs(owner);
  const state = { keyId: uuidOf('ai_keys', keyId) };
  if (owner === null) return emitAll('ai:ok', state);
  emitBubble(owner, 'ai:ok', state, { except: owner });
  emit(owner, 'ai:ok', state);
}

const SUSPENDED = 'suspendu : clé refusée';

/** Plus aucun moteur valide pour la personne derrière ces jobs : on les suspend plutôt que d'accumuler les échecs. */
export const suspendJobs = (bubbleId, actorId) =>
  q.run("UPDATE jobs SET status = 'failed', last_error = ? WHERE user_id = ? AND actor_id IS ? AND status = 'queued' AND type <> 'persona_like'", SUSPENDED, bubbleId, actorId);

/** Un moteur est de nouveau disponible pour cette personne (null : pour tout le monde) : ses jobs suspendus repartent. */
export const resumeJobs = (userId) =>
  q.run("UPDATE jobs SET status = 'queued', attempts = 0, run_at = ? WHERE status = 'failed' AND last_error = ? AND (? IS NULL OR user_id = ? OR actor_id = ?)", now(), SUSPENDED, userId, userId, userId);

/** Le moteur le moins chargé, pour un nouveau persona. */
export function leastLoadedKey(userId) {
  return q.one(
    `SELECT k.id FROM ai_keys k WHERE k.user_id = ? AND k.status = 'ok'
     ORDER BY (SELECT COUNT(*) FROM personas p WHERE p.ai_key_id = k.id AND p.official = 0), k.id LIMIT 1`,
    userId
  )?.id ?? null;
}

/** Répartit les membres de la bulle à parts égales entre les moteurs. */
export function rebalance(userId) {
  const keys = listKeyRows(userId).filter((k) => k.status === 'ok');
  if (!keys.length) return;
  const personas = q.all('SELECT id FROM personas WHERE user_id = ? AND official = 0 ORDER BY RANDOM()', userId);
  tx(() => {
    q.run('UPDATE personas SET ai_key_id = NULL WHERE user_id = ? AND official = 1 AND ai_key_id IS NOT NULL', userId);
    personas.forEach((p, i) => q.run('UPDATE personas SET ai_key_id = ? WHERE id = ?', keys[i % keys.length].id, p.id));
  });
}

// ---------------------------------------------------------------- intérêts (propres à chaque humain)

/** Centres d'intérêt d'une personne, du plus fort au plus faible (les sujets écartés, négatifs, n'en font pas partie). */
export function topInterests(userId, limit = 8) {
  return q.all('SELECT topic, weight FROM interests WHERE user_id = ? AND weight > 0.05 ORDER BY weight DESC LIMIT ?', userId, limit);
}

/** Tout le profil d'une personne, sujets écartés compris : sujet → poids. */
export const interestMap = (userId) => new Map(q.all('SELECT topic, weight FROM interests WHERE user_id = ?', userId).map((r) => [r.topic, r.weight]));

/** Intérêts cumulés de tous les humains d'une bulle : ce dont la bulle parle, pour le casting. */
export function bubbleInterests(bubbleId, limit = 8) {
  return q.all(
    `SELECT i.topic, SUM(i.weight) AS weight FROM interests i JOIN users u ON u.id = i.user_id
     WHERE u.bubble_id = ? AND i.weight > 0 GROUP BY i.topic ORDER BY weight DESC LIMIT ?`,
    bubbleId,
    limit
  );
}

const cleanTopic = (t) => String(t ?? '').toLowerCase().trim().replace(/\s+/g, ' ').slice(0, 32);

/**
 * Nourrit le profil d'une personne. factor négatif : « moins de ce genre ».
 * Un poids reste borné (-3 à 12) : un sujet très aimé ne doit pas écraser tout le reste.
 */
export function bumpInterests(userId, topics, factor = 1) {
  if (!topics?.length) return;
  tx(() => {
    for (const t of topics) {
      const topic = cleanTopic(t?.topic ?? t);
      if (!topic) continue;
      const w = (t?.weight ?? 1) * factor;
      q.run(
        `INSERT INTO interests (user_id, topic, weight, mentions, updated_at) VALUES (?, ?, ?, 1, ?)
         ON CONFLICT (user_id, topic) DO UPDATE SET weight = MIN(12, MAX(-3, weight + excluded.weight)), mentions = mentions + 1, updated_at = excluded.updated_at`,
        userId,
        topic,
        w,
        now()
      );
    }
  });
  emit(userId, 'interests', { interests: topInterests(userId, 14) });
}

/** Choix explicite : un sujet ajouté à la main compte comme plusieurs posts ; retiré, il est écarté. */
export function setInterest(userId, topic, weight) {
  const t = cleanTopic(topic);
  if (!t) return;
  q.run(
    `INSERT INTO interests (user_id, topic, weight, mentions, updated_at) VALUES (?, ?, ?, 1, ?)
     ON CONFLICT (user_id, topic) DO UPDATE SET weight = excluded.weight, updated_at = excluded.updated_at`,
    userId,
    t,
    weight,
    now()
  );
  emit(userId, 'interests', { interests: topInterests(userId, 14) });
}

/**
 * Les goûts changent : chaque heure, tous les poids s'érodent un peu (demi-vie d'environ un mois),
 * et les sujets devenus insignifiants sont oubliés.
 */
export function decayInterests() {
  q.run('UPDATE interests SET weight = weight * 0.999');
  q.run('DELETE FROM interests WHERE ABS(weight) < 0.05');
}
