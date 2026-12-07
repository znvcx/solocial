import { q, now } from '../db/index.js';
import { decrypt } from '../lib/crypto.js';
import { emit } from '../lib/events.js';

export function getAI(userId) {
  const r = q.one('SELECT * FROM ai_settings WHERE user_id = ?', userId);
  if (!r) return null;
  let apiKey = null;
  if (r.api_key_enc) {
    try {
      apiKey = decrypt(r.api_key_enc);
    } catch {
      apiKey = null; // secret changé : la clé doit être ressaisie
    }
  }
  return { provider: r.provider, model: r.model, baseUrl: r.base_url, apiKey };
}

/** Contexte complet pour parler au LLM au nom d'un utilisateur. */
export function getContext(userId) {
  const user = q.one('SELECT * FROM users WHERE id = ?', userId);
  const ai = user && getAI(userId);
  return user && ai ? { user, ai } : null;
}

export function publicAI(userId) {
  const r = q.one('SELECT provider, model, key_hint, base_url, last_error, last_error_at FROM ai_settings WHERE user_id = ?', userId);
  if (!r) return null;
  return { provider: r.provider, model: r.model, keyHint: r.key_hint, baseUrl: r.base_url, lastError: r.last_error, lastErrorAt: r.last_error_at };
}

export function recordAIError(userId, err) {
  q.run('UPDATE ai_settings SET last_error = ?, last_error_at = ? WHERE user_id = ?', err.message, now(), userId);
  emit(userId, 'ai:error', { message: err.message });
}

export function clearAIError(userId) {
  const r = q.run('UPDATE ai_settings SET last_error = NULL, last_error_at = NULL WHERE user_id = ? AND last_error IS NOT NULL', userId);
  if (r.changes) emit(userId, 'ai:ok', {});
}

export function topInterests(userId, limit = 8) {
  return q.all('SELECT topic, weight FROM interests WHERE user_id = ? ORDER BY weight DESC LIMIT ?', userId, limit);
}

export function bumpInterests(userId, topics, factor = 1) {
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
  emit(userId, 'interests', { interests: topInterests(userId, 14) });
}
