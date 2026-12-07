import { q, tx, now } from '../db/index.js';
import { decrypt } from '../lib/crypto.js';
import { emit } from '../lib/events.js';
import { uuidOf } from '../lib/ids.js';
import { PROVIDERS } from '../llm/index.js';
import { priceFor, knownPrice } from '../llm/pricing.js';

// ---------------------------------------------------------------- moteurs IA (plusieurs par utilisateur)

function toAI(row) {
  let apiKey = null;
  if (row.api_key_enc) {
    try {
      apiKey = decrypt(row.api_key_enc);
    } catch {
      apiKey = null; // secret changé : la clé doit être ressaisie
    }
  }
  return { id: row.id, provider: row.provider, model: row.model, baseUrl: row.base_url, apiKey, status: row.status, label: keyLabel(row) };
}

export function keyLabel(row) {
  if (row.label) return row.label;
  if (row.provider === 'demo') return 'Mode démo';
  return `${PROVIDERS[row.provider]?.label || row.provider} · ${row.model}`;
}

export const hasAI = (userId) => !!q.one('SELECT 1 FROM ai_keys WHERE user_id = ?', userId);
export const listKeyRows = (userId) => q.all('SELECT * FROM ai_keys WHERE user_id = ? ORDER BY is_default DESC, id', userId);

/** Moteur par défaut, ou à défaut le premier moteur en état de marche. */
function defaultRow(userId) {
  const rows = listKeyRows(userId);
  return rows.find((r) => r.is_default && r.status === 'ok') || rows.find((r) => r.status === 'ok') || rows[0] || null;
}

/** Contexte pour parler au LLM au nom d'un utilisateur (moteur par défaut). */
export function getContext(userId) {
  const user = q.one('SELECT * FROM users WHERE id = ?', userId);
  const row = user && defaultRow(userId);
  return row ? { user, ai: toAI(row) } : null;
}

/** Chaque persona écrit avec son propre moteur ; si celui-ci est en panne, il emprunte le moteur par défaut. */
export function contextFor(ctx, persona) {
  if (!persona?.ai_key_id) return ctx;
  const row = q.one('SELECT * FROM ai_keys WHERE id = ? AND user_id = ?', persona.ai_key_id, ctx.user.id);
  if (!row || row.status !== 'ok') return ctx;
  return { ...ctx, ai: toAI(row) };
}

/** Contexte qui force un moteur précis, même en erreur (pour le tester). */
export function contextForKey(userId, keyId) {
  const user = q.one('SELECT * FROM users WHERE id = ?', userId);
  const row = q.one('SELECT * FROM ai_keys WHERE id = ? AND user_id = ?', keyId, userId);
  return user && row ? { user, ai: { ...toAI(row), status: 'ok' } } : null;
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
    personas: q.one('SELECT COUNT(*) AS n FROM personas WHERE ai_key_id = ?', row.id).n,
    price: priceFor(row),
    knownPrice: knownPrice(row.provider, row.model),
  };
}

export const publicKeys = (userId) => listKeyRows(userId).map(publicKey);

export function markKeyError(userId, keyId, err) {
  const r = q.run("UPDATE ai_keys SET status = 'error', last_error = ?, last_error_at = ? WHERE id = ? AND user_id = ?", err.message, now(), keyId, userId);
  if (!r.changes) return;
  const row = q.one('SELECT * FROM ai_keys WHERE id = ?', keyId);
  emit(userId, 'ai:error', { keyId: row.uuid, label: keyLabel(row), message: err.message });
}

export function markKeyOk(userId, keyId) {
  const r = q.run("UPDATE ai_keys SET status = 'ok', last_error = NULL, last_error_at = NULL WHERE id = ? AND user_id = ? AND status <> 'ok'", keyId, userId);
  if (r.changes) emit(userId, 'ai:ok', { keyId: uuidOf('ai_keys', keyId) });
}

/** Le moteur le moins chargé, pour un nouveau persona. */
export function leastLoadedKey(userId) {
  return q.one(
    `SELECT k.id FROM ai_keys k WHERE k.user_id = ? AND k.status = 'ok'
     ORDER BY (SELECT COUNT(*) FROM personas p WHERE p.ai_key_id = k.id), k.id LIMIT 1`,
    userId
  )?.id ?? null;
}

/** Répartit les membres de la bulle à parts égales entre les moteurs. */
export function rebalance(userId) {
  const keys = listKeyRows(userId).filter((k) => k.status === 'ok');
  if (!keys.length) return;
  const personas = q.all('SELECT id FROM personas WHERE user_id = ? ORDER BY RANDOM()', userId);
  tx(() => personas.forEach((p, i) => q.run('UPDATE personas SET ai_key_id = ? WHERE id = ?', keys[i % keys.length].id, p.id)));
}

// ---------------------------------------------------------------- intérêts

export function topInterests(userId, limit = 8) {
  return q.all('SELECT topic, weight FROM interests WHERE user_id = ? ORDER BY weight DESC LIMIT ?', userId, limit);
}

export function bumpInterests(userId, topics, factor = 1) {
  if (!topics.length) return;
  tx(() => {
    for (const t of topics) {
      const topic = String(t.topic ?? t).toLowerCase().trim().slice(0, 32);
      if (!topic) continue;
      const w = (t.weight ?? 1) * factor;
      q.run(
        `INSERT INTO interests (user_id, topic, weight, mentions, updated_at) VALUES (?, ?, ?, 1, ?)
         ON CONFLICT (user_id, topic) DO UPDATE SET weight = weight + excluded.weight, mentions = mentions + 1, updated_at = excluded.updated_at`,
        userId,
        topic,
        w,
        now()
      );
    }
  });
  emit(userId, 'interests', { interests: topInterests(userId, 14) });
}
