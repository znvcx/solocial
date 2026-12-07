// File de jobs persistée en SQLite. Les réactions des personas sont programmées
// avec un délai (run_at) : c'est ce qui donne au fil son rythme humain.
import { q, now } from '../db/index.js';
import { LLMError } from '../llm/index.js';
import { recordAIError, clearAIError } from '../services/settings.js';

const handlers = new Map();
const MAX_CONCURRENCY = 3;
let busy = 0;

export function register(type, fn) {
  handlers.set(type, fn);
}

export function enqueue(userId, type, payload = {}, delayMs = 0) {
  q.run('INSERT INTO jobs (user_id, type, payload, run_at) VALUES (?, ?, ?, ?)', userId, type, JSON.stringify(payload), now(delayMs));
}

export function pendingCount(userId, type) {
  return q.one("SELECT COUNT(*) AS n FROM jobs WHERE user_id = ? AND type = ? AND status IN ('queued','running')", userId, type).n;
}

export function work() {
  if (busy >= MAX_CONCURRENCY) return;
  const due = q.all("SELECT * FROM jobs WHERE status = 'queued' AND run_at <= ? ORDER BY run_at LIMIT ?", now(), MAX_CONCURRENCY - busy);
  for (const job of due) {
    const claimed = q.run("UPDATE jobs SET status = 'running', attempts = attempts + 1 WHERE id = ? AND status = 'queued'", job.id);
    if (!claimed.changes) continue;
    busy++;
    run({ ...job, attempts: job.attempts + 1 }).finally(() => busy--);
  }
}

async function run(job) {
  const handler = handlers.get(job.type);
  try {
    if (!handler) throw new Error(`Type de job inconnu : ${job.type}`);
    const usedLLM = await handler(job.user_id, JSON.parse(job.payload));
    q.run("UPDATE jobs SET status = 'done' WHERE id = ?", job.id);
    if (usedLLM) clearAIError(job.user_id);
  } catch (err) {
    const retry = !err.fatal && job.attempts < 3;
    q.run('UPDATE jobs SET status = ?, run_at = ?, last_error = ? WHERE id = ?', retry ? 'queued' : 'failed', now(job.attempts * 45_000), String(err.message).slice(0, 500), job.id);
    if (err instanceof LLMError) {
      recordAIError(job.user_id, err);
      // Clé refusée : inutile de vider la file en échecs, on suspend les jobs LLM de cet utilisateur.
      if (err.fatal && [401, 403].includes(err.status)) {
        q.run("UPDATE jobs SET status = 'failed', last_error = 'suspendu : clé refusée' WHERE user_id = ? AND status = 'queued' AND type <> 'persona_like'", job.user_id);
      }
    } else {
      console.error(`[jobs] ${job.type}#${job.id}`, err.message);
    }
  }
}

/** Au démarrage : les jobs interrompus par un arrêt repartent. */
export function recover() {
  q.run("UPDATE jobs SET status = 'queued' WHERE status = 'running'");
}

export function cleanup() {
  q.run("DELETE FROM jobs WHERE status IN ('done','failed') AND created_at < ?", now(-2 * 24 * 3600_000));
}
