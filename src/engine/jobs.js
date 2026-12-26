// File de jobs persistée en SQLite. Les réactions des personas sont programmées
// avec un délai (run_at) : c'est ce qui donne au fil son rythme humain.
import { q, now } from '../db/index.js';
import { LLMError } from '../llm/index.js';
import { refreshPrices } from '../llm/pricing.js';
import { markKeyError, decayInterests, engineSource, listKeyRows, suspendJobs } from '../services/settings.js';
import { runAs, currentActor } from '../lib/actor.js';
import { activeSince, purgeSessions } from '../lib/auth.js';

const handlers = new Map();
const MAX_CONCURRENCY = 3;
let busy = 0;

// Budget atteint : ces jobs-là attendent la remise à zéro (un article à partager, un casting, un accueil) ;
// les réactions, elles, n'auraient plus de sens à retardement et sont abandonnées.
const WAITS_FOR_BUDGET = new Set(['article_post', 'bootstrap_cast', 'welcome_human']);
export const BUDGET_WAIT = 'en attente : budget atteint';
export const BUDGET_SPREAD_SECONDS = 30 * 60;

export function register(type, fn) {
  handlers.set(type, fn);
}

/** userId : la bulle. La personne en cours (requête ou job parent) est notée : ses réactions s'écrivent avec sa clé. */
export function enqueue(userId, type, payload = {}, delayMs = 0) {
  const actor = currentActor();
  q.run('INSERT INTO jobs (user_id, type, payload, run_at, actor_id) VALUES (?, ?, ?, ?, ?)', userId, type, JSON.stringify(payload), now(delayMs), actor === userId ? null : actor);
}

export function pendingCount(userId, type) {
  return q.one("SELECT COUNT(*) AS n FROM jobs WHERE user_id = ? AND type = ? AND status IN ('queued','running')", userId, type).n;
}

export function work() {
  if (busy >= MAX_CONCURRENCY) return;
  // Seuls les utilisateurs présents devant leur écran font travailler les moteurs IA :
  // les jobs des autres attendent leur retour.
  const due = q.all(
    `SELECT j.* FROM jobs j JOIN users u ON u.id = j.user_id
     WHERE j.status = 'queued' AND j.run_at <= ? AND u.active_at >= ?
     ORDER BY j.run_at LIMIT ?`,
    now(),
    activeSince(),
    MAX_CONCURRENCY - busy
  );
  for (const job of due) {
    const claimed = q.run("UPDATE jobs SET status = 'running', attempts = attempts + 1 WHERE id = ? AND status = 'queued'", job.id);
    if (!claimed.changes) continue;
    busy++;
    run({ ...job, attempts: job.attempts + 1 })
      // Si la gestion d'erreur échoue à son tour (base verrouillée…), un rejet non géré arrêterait le processus.
      .catch((err) => console.error(`[jobs] ${job.type}#${job.id} : échec de la mise à jour du statut`, err))
      .finally(() => busy--);
  }
}

const run = (job) => runAs(job.actor_id, () => perform(job));

async function perform(job) {
  const handler = handlers.get(job.type);
  try {
    if (!handler) throw new Error(`Type de job inconnu : ${job.type}`);
    await handler(job.user_id, JSON.parse(job.payload));
    q.run("UPDATE jobs SET status = 'done' WHERE id = ?", job.id);
  } catch (err) {
    if (err?.budget) {
      // Rien n'a été facturé : l'essai ne compte pas.
      const wait = WAITS_FOR_BUDGET.has(job.type) && err.resetsAt;
      // Étalés sur la demi-heure qui suit la remise à zéro, pour ne pas repartir d'un bloc.
      const runAt = now(wait ? Date.parse(err.resetsAt) - Date.now() + Math.random() * BUDGET_SPREAD_SECONDS * 1000 : 0);
      q.run(
        'UPDATE jobs SET status = ?, attempts = attempts - 1, run_at = ?, last_error = ? WHERE id = ?',
        wait ? 'queued' : 'failed',
        runAt,
        wait ? BUDGET_WAIT : 'abandonné : budget atteint',
        job.id
      );
      return;
    }
    // Réponse inutilisable : un seul nouvel essai, chaque essai étant un appel facturé en entier.
    let retry = !err?.fatal && job.attempts < (err?.badOutput ? 2 : 3);
    if (err instanceof LLMError && err.keyId && (err.fatal || job.attempts >= 3)) {
      // Le moteur fautif passe en erreur : ses personas empruntent un autre moteur au prochain essai.
      const source = engineSource(job.user_id);
      const owner = q.one('SELECT user_id FROM ai_keys WHERE id = ?', err.keyId)?.user_id;
      if (owner !== undefined) markKeyError(owner, err.keyId, err);
      const anyOk = !!source && listKeyRows(source.owner).some((k) => k.status === 'ok');
      if (anyOk) retry = job.attempts < 4;
      // Plus aucun moteur valide : on suspend les jobs IA plutôt que d'accumuler les échecs.
      else if (err.fatal) {
        suspendJobs(job.user_id, job.actor_id);
      }
    } else if (!(err instanceof LLMError)) {
      console.error(`[jobs] ${job.type}#${job.id}`, err?.message ?? err);
    }
    const delay = retry && err?.fatal ? 2_000 : job.attempts * 45_000;
    q.run('UPDATE jobs SET status = ?, run_at = ?, last_error = ? WHERE id = ?', retry ? 'queued' : 'failed', now(delay), String(err?.message ?? err).slice(0, 500), job.id);
  }
}

/**
 * À l'arrêt : attend la fin des jobs en cours. Un job coupé en plein appel IA serait relancé
 * au démarrage suivant, et l'appel payé deux fois. Renvoie le nombre de jobs encore en cours.
 */
export async function drain(timeoutMs = 20_000) {
  const until = Date.now() + timeoutMs;
  while (busy > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
  return busy;
}

/** Au démarrage : les jobs interrompus par un arrêt repartent. */
export function recover() {
  q.run("UPDATE jobs SET status = 'queued' WHERE status = 'running'");
}

export function cleanup() {
  purgeSessions();
  // L'interface n'affiche que les 80 dernières notifications : les vieilles déjà lues ne servent plus.
  q.run('DELETE FROM notifications WHERE read_at IS NOT NULL AND created_at < ?', now(-60 * 24 * 3600_000));
  q.run("DELETE FROM jobs WHERE status IN ('done','failed') AND created_at < ?", now(-2 * 24 * 3600_000));
  // Texte intégral en cache : gardé pour les articles enregistrés, libéré au bout d'un mois pour les autres.
  q.run(
    `UPDATE articles SET full_text = NULL WHERE full_text IS NOT NULL AND created_at < ?
     AND NOT EXISTS (SELECT 1 FROM article_marks m WHERE m.article_id = articles.id AND m.starred_at IS NOT NULL)`,
    now(-30 * 24 * 3600_000)
  );
  // Les goûts de chacun s'érodent doucement : le fil « Pour toi » suit ce qui compte aujourd'hui.
  decayInterests();
  if (q.one("SELECT 1 FROM ai_keys WHERE provider <> 'demo'")) refreshPrices(); // au plus une fois par jour
  // Invitations mortes depuis un mois : plus rien à afficher.
  q.run('DELETE FROM invites WHERE (expires_at < ? OR revoked_at IS NOT NULL OR uses >= max_uses) AND created_at < ?', now(-30 * 24 * 3600_000), now(-30 * 24 * 3600_000));
  // Liens de réinitialisation expirés ou déjà utilisés.
  q.run("DELETE FROM password_resets WHERE expires_at < datetime('now') OR used_at IS NOT NULL");
  // Réactions périmées d'un utilisateur absent depuis plus d'une heure : on les abandonne plutôt que
  // de les déverser d'un coup à son retour. Les articles, eux, restent en attente.
  q.run(
    `UPDATE jobs SET status = 'failed', last_error = 'abandonné : utilisateur absent'
     WHERE status = 'queued' AND type NOT IN ('article_post','fetch_feed','bootstrap_cast','analyze_user_post','analyze_user_comment','welcome_human')
       AND run_at < ? AND user_id IN (SELECT id FROM users WHERE active_at IS NULL OR active_at < ?)`,
    now(-3600_000),
    now(-3600_000)
  );
}
