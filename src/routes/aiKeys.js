// Gestion des clés IA. Les mêmes routes servent aux clés personnelles (Réglages) et à celles de l'instance (Admin) :
// seul change leur propriétaire, l'id d'une personne ou null pour l'instance.
import { q, tx, now } from '../db/index.js';
import { config } from '../config.js';
import { apiKeyContext, decrypt, encrypt } from '../lib/crypto.js';
import { HttpError } from '../lib/util.js';
import { PROVIDERS, LLMError } from '../llm/index.js';
import { listModels } from '../llm/models.js';
import { contextForKey, engineSource, hasInstanceAccess, instanceHasKeys, markKeyOk, markKeyError, rebalance, resumeJobs } from '../services/settings.js';
import { assertPublicUrl } from '../lib/net.js';
import { enqueue, pendingCount, BUDGET_WAIT, BUDGET_SPREAD_SECONDS } from '../engine/jobs.js';
import * as brain from '../services/brain.js';
import { usageSummary } from '../services/usage.js';
import { budgetState, emitBudget } from '../services/budget.js';
import { emit, emitAll } from '../lib/events.js';
import { humanIds, isOwner } from '../lib/bubble.js';
import { idOf, uuidOf } from '../lib/ids.js';
import { rateLimit } from '../lib/auth.js';
import { getRuntimeConfig } from '../services/appConfig.js';

const MAX_KEYS = 8;

/** Valide les champs d'un moteur ; renvoie les colonnes à enregistrer. */
async function readKeyFields(owner, body, current = null) {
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
  const keyEnc = newKey ? encrypt(newKey, apiKeyContext(owner)) : keptEnc;
  const keyHint = newKey ? (newKey.length >= 12 ? newKey.slice(-4) : null) : keyEnc ? current?.key_hint || null : null;
  if (spec.needsKey && !keyEnc) throw new HttpError(400, `Colle ta clé API ${spec.label}.`);
  const label = body.label !== undefined ? String(body.label).trim().slice(0, 40) || null : current?.label ?? null;
  return { provider, model, baseUrl, keyEnc, keyHint, label };
}

/** Après un changement de moteur : les jobs suspendus repartent, le casting se complète, les flux en attente sont lus. */
function afterKeysChanged(owner) {
  resumeJobs(owner);
  // Clé d'instance, ou d'un proche : sa bulle n'est pas la sienne à peupler, la vie autonome s'en charge.
  const user = owner === null ? null : q.one('SELECT * FROM users WHERE id = ?', owner);
  if (!user || !isOwner(user)) return;
  const userId = owner;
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

function waitingPaidBy(userId) {
  return q
    .all("SELECT id, user_id, actor_id FROM jobs WHERE (user_id = ? OR actor_id = ?) AND status = 'queued' AND last_error = ?", userId, userId, BUDGET_WAIT)
    .filter((job) => engineSource(job.user_id, job.actor_id)?.payer === userId);
}

function applyBudgetSchedule(ids, state) {
  if (!ids.length) return;
  const placeholders = ids.map(() => '?').join(',');
  if (!state.blocked) {
    q.run(`UPDATE jobs SET run_at = ?, last_error = NULL WHERE id IN (${placeholders})`, now(), ...ids);
  } else {
    // Si la remise à zéro est avancée, répartit les jobs encore prévus après la nouvelle demi-heure de reprise.
    q.run(
      `UPDATE jobs SET run_at = datetime(?, abs(random() % ?) || ' seconds')
       WHERE id IN (${placeholders}) AND run_at >= datetime(?, ? || ' seconds')`,
      state.resetsAt, BUDGET_SPREAD_SECONDS, ...ids, state.resetsAt, BUDGET_SPREAD_SECONDS
    );
  }
}

/** Après un changement qui bouge le budget (plafond, tarif) : les jobs en attente repartent ou se recalent sur la reprise. */
export function rescheduleBudgetJobs(userId) {
  const state = budgetState(userId);
  applyBudgetSchedule(waitingPaidBy(userId).map((job) => job.id), state);
  return state;
}

/** Le budget de l'instance a bougé (plafond, tarif, clé) : tous les jobs qui attendaient retentent leur chance, sans frais s'ils sont encore bloqués. */
export const releaseBudgetJobs = () => q.run("UPDATE jobs SET run_at = ?, last_error = NULL WHERE status = 'queued' AND last_error = ?", now(), BUDGET_WAIT);

const budgetMoved = (owner) => {
  if (owner !== null) return rescheduleBudgetJobs(owner);
  releaseBudgetJobs();
  return null;
};

/** Des moteurs apparaissent ou disparaissent : les autres personnes concernées relisent leur état (celle qui agit l'a en réponse). */
function enginesMoved(owner, actorId) {
  if (owner === null) emitAll('ai:changed');
  else for (const id of humanIds(owner)) if (id !== actorId) emit(id, 'ai:changed');
}

const ownKey = (owner, id) => {
  const k = q.one('SELECT * FROM ai_keys WHERE id = ? AND user_id IS ?', idOf('ai_keys', id), owner);
  if (!k) throw new HttpError(404, 'Moteur introuvable.');
  return k;
};

/** ownerOf(req) : propriétaire des clés ; payload(req) : ce que chaque changement renvoie. */
export function mountKeyRoutes(router, { ownerOf, payload }) {
  router.get('/ai/usage', (req, res) => res.json(usageSummary(ownerOf(req))));

  /**
   * Modèles disponibles pour une clé en cours de saisie, ou pour celle d'un moteur déjà enregistré.
   * La clé enregistrée ne part que vers l'adresse pour laquelle elle a été donnée.
   */
  router.post('/ai/models', async (req, res) => {
    const owner = ownerOf(req);
    rateLimit(`models:${req.user.id}`, 60);
    const provider = String(req.body.provider || '');
    if (!PROVIDERS[provider] || provider === 'demo') throw new HttpError(400, 'Choisis un fournisseur dans la liste.');
    const custom = provider === 'openai_compatible';
    const baseUrl = custom ? String(req.body.baseUrl || '').trim() : null;
    if (custom && !baseUrl) throw new HttpError(400, "Indique d'abord l'URL de base de ton serveur.");
    let apiKey = String(req.body.apiKey || '').trim();
    if (apiKey.length > 1000) throw new HttpError(400, 'Cette clé API est anormalement longue.');
    if (!apiKey && req.body.key) {
      const row = ownKey(owner, req.body.key);
      if (row.api_key_enc && row.provider === provider && (!custom || row.base_url === baseUrl)) {
        try {
          apiKey = decrypt(row.api_key_enc, apiKeyContext(owner));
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
    const owner = ownerOf(req);
    const maxKeys = getRuntimeConfig('integrations.maxAiKeys', MAX_KEYS);
    const count = q.one('SELECT COUNT(*) AS n FROM ai_keys WHERE user_id IS ?', owner).n;
    if (count >= maxKeys) throw new HttpError(400, `Tu peux brancher jusqu'à ${maxKeys} moteurs.`);
    const f = await readKeyFields(owner, req.body);
    const r = q.run(
      'INSERT INTO ai_keys (user_id, provider, model, label, api_key_enc, key_hint, base_url, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      owner,
      f.provider,
      f.model,
      f.label,
      f.keyEnc,
      f.keyHint,
      f.baseUrl,
      count === 0 ? 1 : 0
    );
    // Un nouveau moteur prend sa part des membres existants : la bulle gagne une voix.
    if (count > 0 && req.body.rebalance !== false) rebalance(owner);
    afterKeysChanged(owner);
    budgetMoved(owner);
    // Première clé : ce qui écrit pour ces personnes vient de changer.
    if (count === 0) enginesMoved(owner, req.user.id);
    res.status(201).json({ ...payload(req), keyId: uuidOf('ai_keys', r.lastInsertRowid) });
  });

  router.patch('/ai/keys/:id', async (req, res) => {
    const owner = ownerOf(req);
    const key = ownKey(owner, req.params.id);
    const body = req.body || {};
    const bodyKeys = Object.keys(body);
    if (bodyKeys.length === 1 && bodyKeys[0] === 'isDefault') {
      if (body.isDefault) {
        q.run('UPDATE ai_keys SET is_default = (id = ?) WHERE user_id IS ?', key.id, owner);
      }
      return res.json(payload(req));
    }
    const f = await readKeyFields(owner, body, key);
    const hasPrice = 'priceIn' in body || 'priceOut' in body;
    const price = hasPrice ? readPrice(body) : null;
    const wasBlocked = owner !== null && budgetState(owner).blocked;
    tx(() => {
      q.run(
        "UPDATE ai_keys SET model = ?, label = ?, api_key_enc = ?, key_hint = ?, base_url = ?, status = 'ok', last_error = NULL, last_error_at = NULL WHERE id = ?",
        f.model,
        f.label,
        f.keyEnc,
        f.keyHint,
        f.baseUrl,
        key.id
      );
      if (body.isDefault) {
        q.run('UPDATE ai_keys SET is_default = (id = ?) WHERE user_id IS ?', key.id, owner);
      }
      if (hasPrice) {
        q.run('UPDATE ai_keys SET price_in = ?, price_out = ? WHERE id = ?', price[0], price[1], key.id);
      }
    });
    // Un tarif ou un modèle changé recalcule la dépense : un budget débloqué libère les jobs qui l'attendaient.
    const state = budgetMoved(owner);
    if (state && state.blocked !== wasBlocked) emitBudget(owner, state);
    afterKeysChanged(owner);
    res.json(payload(req));
  });

  router.post('/ai/keys/:id/test', async (req, res) => {
    const owner = ownerOf(req);
    const key = ownKey(owner, req.params.id);
    const started = Date.now();
    try {
      const out = await brain.ping(contextForKey(req.user.id, key.id, owner));
      if (out.ok) markKeyOk(owner, key.id);
      res.json({ ok: out.ok, ms: Date.now() - started });
    } catch (err) {
      if (!(err instanceof LLMError)) throw err;
      markKeyError(owner, key.id, err);
      res.json({ ok: false, error: err.message });
    }
  });

  router.delete('/ai/keys/:id', (req, res) => {
    const owner = ownerOf(req);
    const key = ownKey(owner, req.params.id);
    const count = q.one('SELECT COUNT(*) AS n FROM ai_keys WHERE user_id IS ?', owner).n;
    if (count <= 1 && owner !== null && isOwner(req.user) && !(hasInstanceAccess(req.user) && instanceHasKeys())) {
      throw new HttpError(400, 'Garde au moins un moteur : sans lui, ta bulle se tait.');
    }
    const formerJobs = owner !== null && count <= 1 ? waitingPaidBy(owner) : [];
    q.run('DELETE FROM ai_keys WHERE id = ?', key.id);
    if (key.is_default) q.run('UPDATE ai_keys SET is_default = 1 WHERE id = (SELECT id FROM ai_keys WHERE user_id IS ? ORDER BY id LIMIT 1)', owner);
    rebalance(owner);
    budgetMoved(owner);
    if (formerJobs.length) {
      const byPayer = new Map();
      for (const job of formerJobs) {
        const payer = engineSource(job.user_id, job.actor_id)?.payer;
        if (!payer || payer === owner) continue;
        if (!byPayer.has(payer)) byPayer.set(payer, []);
        byPayer.get(payer).push(job.id);
      }
      for (const [payer, ids] of byPayer) applyBudgetSchedule(ids, budgetState(payer));
    }
    if (count <= 1) enginesMoved(owner, req.user.id);
    res.json(payload(req));
  });

  router.post('/ai/rebalance', (req, res) => {
    rebalance(ownerOf(req));
    res.json(payload(req));
  });
}
