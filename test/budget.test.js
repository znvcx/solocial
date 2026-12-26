// Plafonds de dépense IA et réglages fins de la verbosité, sans serveur : directement sur une base temporaire.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-budget-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';
const { q, db } = await import('../src/db/index.js');
const { budgetState, checkBudget, isBlocked, readCap, sharedBudget } = await import('../src/services/budget.js');
const { recordUsage, usageSummary } = await import('../src/services/usage.js');
const { verbosityOf, mergeVerbosity, lifeShares, ambientCommentChance, lengthOf, LENGTHS, DEFAULTS, SHARE } = await import('../src/services/tuning.js');
const { actionsPerHour } = await import('../src/services/verbosity.js');
const { onUserPost, onUserComment } = await import('../src/engine/mirror.js');
const { BUDGET_WAIT } = await import('../src/engine/jobs.js');
const { router } = await import('../src/routes/settings.js');

after(() => {
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const today = new Date().toISOString().slice(0, 10);
let n = 0;
/** Un hôte avec un moteur à 1 $ / 10 $ le million de jetons. */
function host() {
  n++;
  const id = q.run("INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES (?, ?, 'Test', 'x', 'seed')", `b${n}@example.com`, `budget${n}`).lastInsertRowid;
  const keyId = q.run("INSERT INTO ai_keys (user_id, provider, model, price_in, price_out) VALUES (?, 'openai', 'gpt-test', 1, 10)", id).lastInsertRowid;
  return { id, keyId };
}
const uuidOf = (keyId) => q.one('SELECT uuid FROM ai_keys WHERE id = ?', keyId).uuid;
/** Consommation d'un jour : 1 M de jetons lus + 1 M écrits = 11 $. */
const spend = (u, day = today, millions = 1) =>
  q.run(
    `INSERT INTO ai_usage (user_id, key_id, key_uuid, provider, model, day, calls, input_tokens, output_tokens) VALUES (?, ?, ?, 'openai', 'gpt-test', ?, 1, ?, ?)
     ON CONFLICT (user_id, key_id, key_uuid, model, day) DO UPDATE SET calls = calls + 1, input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens`,
    u.id,
    u.keyId,
    uuidOf(u.keyId),
    day,
    millions * 1e6,
    millions * 1e6
  );

test('readCap : vide = pas de plafond, virgule acceptée, hors bornes refusé', () => {
  assert.equal(readCap(''), null);
  assert.equal(readCap(null), null);
  assert.equal(readCap('2,5'), 2.5);
  assert.equal(readCap('0'), 0);
  assert.equal(readCap('-1'), undefined);
  assert.equal(readCap('abc'), undefined);
  assert.equal(readCap('1e9'), undefined);
});

test('sans plafond, rien ne bloque', () => {
  const u = host();
  spend(u, today, 100);
  assert.equal(isBlocked(u.id), false);
  assert.doesNotThrow(() => checkBudget(u.id));
  assert.equal(budgetState(u.id).blocked, null);
});

test('plafond du jour : alerte à 80 %, refus au plafond, sans compter les jours précédents', () => {
  const u = host();
  spend(u, '2000-01-01', 50); // vieux : hors du jour et du mois
  q.run('UPDATE users SET budget_daily = 13 WHERE id = ?', u.id);
  spend(u); // 11 $ sur 13 $
  let s = budgetState(u.id);
  assert.equal(Math.round(s.today), 11);
  assert.equal(s.warn, 'daily');
  assert.equal(s.blocked, null);
  checkBudget(u.id);
  assert.match(q.one('SELECT budget_notice FROM users WHERE id = ?', u.id).budget_notice, /^warn:daily:/);

  spend(u, today, 0.5); // 16,5 $
  s = budgetState(u.id);
  assert.equal(s.blocked, 'daily');
  assert.ok(Date.parse(s.resetsAt) > Date.now());
  assert.equal(isBlocked(u.id), true);
  assert.throws(
    () => checkBudget(u.id),
    (err) => err.budget === true && !err.fatal && !!err.resetsAt
  );
  assert.match(q.one('SELECT budget_notice FROM users WHERE id = ?', u.id).budget_notice, /^block:daily:/);
  // Un proche ne voit que l'arrêt, pas les montants.
  assert.deepEqual(Object.keys(sharedBudget(s)).sort(), ['blocked', 'resetsAt']);
});

test('plafond du mois : prioritaire, et un plafond à 0 coupe tout', () => {
  const u = host();
  q.run('UPDATE users SET budget_daily = 100, budget_monthly = 5 WHERE id = ?', u.id);
  spend(u);
  assert.equal(budgetState(u.id).blocked, 'monthly');
  const v = host();
  q.run('UPDATE users SET budget_daily = 0 WHERE id = ?', v.id);
  assert.equal(budgetState(v.id).blocked, 'daily');
});

test('relever le plafond mensuel avance les jobs si seul le plafond du jour reste atteint', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T18:00:00Z') });
  const u = host();
  const other = host();
  q.run('UPDATE users SET bubble_id = ? WHERE id = ?', other.id, u.id);
  const noKeyMemberId = q.run(
    "INSERT INTO users (email, username, display_name, password_hash, avatar_seed, bubble_id) VALUES (?, ?, 'SansCle', 'x', 'seed', ?)",
    'nokey@example.com', 'nokey', other.id
  ).lastInsertRowid;
  const noKeyMember = { id: noKeyMemberId };
  spend(u, '2026-12-20');
  q.run('UPDATE users SET budget_daily = 5, budget_monthly = 10 WHERE id = ?', u.id);
  const initial = '2027-01-01 00:10:00';
  const queue = (id, reason, actorId = null) => q.run(
    "INSERT INTO jobs (user_id, actor_id, type, run_at, last_error) VALUES (?, ?, 'article_post', ?, ?)",
    id, actorId, initial, reason
  ).lastInsertRowid;
  const waiting = queue(u.id, BUDGET_WAIT);
  const asMember = queue(other.id, BUDGET_WAIT, u.id);
  const asNoKeyMember = queue(other.id, BUDGET_WAIT, noKeyMember.id);
  const ordinary = queue(u.id, null);
  const foreign = queue(other.id, BUDGET_WAIT);
  const job = (id) => q.one('SELECT run_at, last_error FROM jobs WHERE id = ?', id);
  assert.equal(budgetState(u.id).blocked, 'monthly');

  const update = (body, user = u) => new Promise((resolve, reject) => {
    router({ method: 'PUT', url: '/ai/budget', user, body }, { json: resolve }, reject);
  });
  assert.equal((await update({ daily: 5, monthly: 20 })).blocked, 'daily');
  const rescheduled = job(waiting);
  assert.ok(rescheduled.run_at >= '2026-12-21 00:00:00' && rescheduled.run_at < '2026-12-21 00:30:00', rescheduled.run_at);
  assert.equal(rescheduled.last_error, BUDGET_WAIT);
  const rescheduledMember = job(asMember);
  assert.ok(rescheduledMember.run_at >= '2026-12-21 00:00:00' && rescheduledMember.run_at < '2026-12-21 00:30:00', rescheduledMember.run_at);
  assert.equal(rescheduledMember.last_error, BUDGET_WAIT);
  assert.equal(job(ordinary).run_at, initial);
  assert.equal(job(foreign).run_at, initial);

  // Un membre sans clé qui utilise le moteur de l'hôte ne doit pas pouvoir avancer ses jobs en modifiant son propre budget.
  await update({ daily: 0 }, noKeyMember);
  assert.equal(job(asNoKeyMember).run_at, initial);

  await update({ daily: 5, monthly: 20 });
  assert.deepEqual(job(waiting), rescheduled);
  await update({ daily: null, monthly: 20 });
  assert.equal(job(waiting).run_at, '2026-12-20 18:00:00');
  assert.equal(job(waiting).last_error, null);
});

test('une consommation datée du mois suivant ne compte pas dans le plafond courant', () => {
  const u = host();
  const next = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  spend(u, next, 100);
  q.run('UPDATE users SET budget_monthly = 1 WHERE id = ?', u.id);
  const s = budgetState(u.id);
  assert.equal(s.month, 0);
  assert.equal(s.blocked, null);
});

test('un tarif corrigé qui débloque le budget libère les jobs en attente', async () => {
  const u = host();
  const k = q.run("INSERT INTO ai_keys (user_id, provider, model, price_in, price_out) VALUES (?, 'demo', 'demo', 1, 10)", u.id).lastInsertRowid;
  q.run("INSERT INTO ai_usage (user_id, key_id, key_uuid, provider, model, day, calls, input_tokens, output_tokens) VALUES (?, ?, ?, 'demo', 'demo', ?, 1, 1000000, 1000000)", u.id, k, uuidOf(k), today);
  q.run('UPDATE users SET budget_daily = 5 WHERE id = ?', u.id);
  assert.equal(budgetState(u.id).blocked, 'daily');
  const far = '2099-01-01 00:00:00';
  const id = q.run("INSERT INTO jobs (user_id, type, run_at, last_error) VALUES (?, 'article_post', ?, ?)", u.id, far, BUDGET_WAIT).lastInsertRowid;
  const keyUuid = q.one('SELECT uuid FROM ai_keys WHERE id = ?', k).uuid;
  await new Promise((resolve, reject) => {
    router({ method: 'PATCH', url: `/ai/keys/${keyUuid}`, user: u, params: { id: keyUuid }, body: { priceIn: 0.1, priceOut: 0.1 } }, { json: resolve }, reject);
  });
  assert.equal(budgetState(u.id).blocked, null);
  const job = q.one('SELECT run_at, last_error FROM jobs WHERE id = ?', id);
  assert.ok(job.run_at < far);
  assert.equal(job.last_error, null);
});

test('un moteur sans tarif connu est signalé, pas compté', () => {
  const u = host();
  const k = q.run("INSERT INTO ai_keys (user_id, provider, model) VALUES (?, 'openai_compatible', 'mystere')", u.id).lastInsertRowid;
  q.run("INSERT INTO ai_usage (user_id, key_id, key_uuid, provider, model, day, calls, input_tokens, output_tokens) VALUES (?, ?, ?, 'openai_compatible', 'mystere', ?, 3, 1000, 1000)", u.id, k, uuidOf(k), today);
  q.run('UPDATE users SET budget_daily = 1 WHERE id = ?', u.id);
  const s = budgetState(u.id);
  assert.equal(s.unpriced, 3);
  assert.equal(s.today, 0);
});

test('le budget applique le même tarif que la page Consommation pour un moteur compatible', () => {
  const u = host();
  const k = q.run(
    'INSERT INTO ai_keys (user_id, provider, model, base_url) VALUES (?, ?, ?, ?)',
    u.id, 'openai_compatible', 'gpt-4.1-mini', 'https://api.openai.com/v1'
  ).lastInsertRowid;
  recordUsage(u.id, { id: k, provider: 'openai_compatible', model: 'gpt-4.1-mini' }, { input: 1e6, output: 1e6 });
  const cost = usageSummary(u.id).totals.today.cost;
  assert.ok(cost > 0);
  q.run('UPDATE users SET budget_daily = ? WHERE id = ?', cost, u.id);
  const state = budgetState(u.id);
  assert.equal(state.today, cost);
  assert.equal(state.unpriced, 0);
  assert.equal(state.blocked, 'daily');
});

test('un moteur compatible supprimé garde son tarif public dans le budget et le relevé', () => {
  const u = host();
  const k = q.run('INSERT INTO ai_keys (user_id, provider, model, base_url) VALUES (?, ?, ?, ?)', u.id, 'openai_compatible', 'gpt-4.1-mini', 'https://api.openai.com/v1').lastInsertRowid;
  recordUsage(u.id, { id: k, provider: 'openai_compatible', model: 'gpt-4.1-mini' }, { input: 1e6, output: 1e6 });
  assert.equal(q.one('SELECT provider FROM ai_usage WHERE key_id = ?', k).provider, 'openai');
  const before = budgetState(u.id).today;
  assert.ok(before > 0);
  q.run('DELETE FROM ai_keys WHERE id = ?', k);
  const state = budgetState(u.id);
  assert.equal(state.today, before);
  assert.equal(state.unpriced, 0);
  const row = usageSummary(u.id).keys.find((x) => x.deleted);
  assert.equal(row.today.cost, before);
  assert.equal(row.today.unpriced, 0);
});

test('un moteur ajouté avec l’identifiant d’un moteur supprimé ne reprend pas son historique', () => {
  const u = host();
  const old = q.run("INSERT INTO ai_keys (user_id, provider, model, price_in, price_out) VALUES (?, 'openai', 'gpt-test', 1, 10)", u.id).lastInsertRowid;
  recordUsage(u.id, { id: old, provider: 'openai', model: 'gpt-test' }, { input: 1e6, output: 1e6 });
  q.run('DELETE FROM ai_keys WHERE id = ?', old);
  const fresh = q.run("INSERT INTO ai_keys (id, user_id, provider, model, price_in, price_out) VALUES (?, ?, 'openai', 'gpt-test', 100, 100)", old, u.id).lastInsertRowid;
  assert.equal(fresh, old);
  recordUsage(u.id, { id: fresh, provider: 'openai', model: 'gpt-test' }, { input: 1e6, output: 1e6 });
  const keys = usageSummary(u.id).keys;
  const gone = keys.find((x) => x.deleted);
  const live = keys.find((x) => !x.deleted);
  assert.equal(gone.all.calls, 1);
  assert.equal(live.all.calls, 1);
  // Le tarif personnalisé suit le moteur supprimé ; le nouveau garde le sien, sans l'historique de l'autre.
  assert.equal(gone.all.unpriced, 1);
  assert.equal(live.all.cost, 200);
});

test('migration : la consommation d’avant n’est rattachée qu’à un moteur vérifiable', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../src/db/migrate.js');
  const d = new DatabaseSync(':memory:');
  d.exec('PRAGMA foreign_keys = ON');
  d.exec(fs.readFileSync(path.join(import.meta.dirname, '../src/db/schema.sql'), 'utf8'));
  migrate(d);
  d.exec('DROP TABLE ai_usage');
  d.exec(`CREATE TABLE ai_usage (user_id INTEGER NOT NULL, key_id INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, day TEXT NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, key_id, model, day))`);
  d.exec("INSERT INTO users (id, email, username, display_name, password_hash, avatar_seed) VALUES (1, 'm@example.com', 'mig', 'Mig', 'x', 's')");
  // Moteur 1 créé le 2026-06-10 : la consommation du 1er juin est celle d'un moteur disparu qui portait le même identifiant.
  d.exec("INSERT INTO ai_keys (id, user_id, provider, model, base_url, created_at) VALUES (1, 1, 'openai_compatible', 'gpt-4.1-mini', 'https://api.openai.com/v1', '2026-06-10 12:00:00')");
  d.exec("INSERT INTO ai_usage VALUES (1, 1, 'openai_compatible', 'gpt-4.1-mini', '2026-06-01', 1, 10, 10), (1, 1, 'openai_compatible', 'gpt-4.1-mini', '2026-06-12', 2, 10, 10)");
  migrate(d);
  const rows = d.prepare('SELECT day, key_uuid, provider FROM ai_usage ORDER BY day').all();
  const uuid = d.prepare('SELECT uuid FROM ai_keys WHERE id = 1').get().uuid;
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { day: '2026-06-01', key_uuid: '', provider: 'openai_compatible' },
    { day: '2026-06-12', key_uuid: uuid, provider: 'openai' },
  ]);
  d.close();
});

test('verbosityOf : valeurs par défaut, valeurs invalides ignorées', () => {
  assert.deepEqual(verbosityOf({ verbosity: null }), { ...DEFAULTS });
  assert.deepEqual(verbosityOf({ verbosity: '{"posts":0,"length":9,"bidon":1}' }), { ...DEFAULTS, posts: 0 });
  assert.deepEqual(verbosityOf({ verbosity: '{invalide' }), { ...DEFAULTS });
  assert.equal(mergeVerbosity(DEFAULTS, { posts: 4 }), null);
  assert.equal(mergeVerbosity(DEFAULTS, { inconnu: 1 }), null);
  assert.equal(mergeVerbosity(DEFAULTS, []), null);
  assert.deepEqual(mergeVerbosity(DEFAULTS, { replies: 0, length: 2 }), { ...DEFAULTS, replies: 0, length: 2 });
});

test('lengthOf : choix valide et repli sur la longueur normale', () => {
  assert.equal(lengthOf({ length: 0 }), LENGTHS[0]);
  assert.equal(lengthOf({ length: 2 }), LENGTHS[2]);
  assert.equal(lengthOf({ length: 99 }), LENGTHS[DEFAULTS.length]);
  assert.equal(lengthOf({}), LENGTHS[DEFAULTS.length]);
});

test('lifeShares : « Normal » reprend les parts historiques, « Jamais » coupe, « Beaucoup » reste une probabilité', () => {
  assert.deepEqual(lifeShares(DEFAULTS), SHARE);
  const none = lifeShares({ ...DEFAULTS, posts: 0, comments: 0, replies: 0 });
  assert.equal(none.post + none.comment + none.reply, 0);
  assert.equal(none.likes, SHARE.likes);
  const lots = lifeShares({ ...DEFAULTS, posts: 3, comments: 3, replies: 3 });
  assert.ok(Math.abs(lots.post + lots.comment + lots.reply + lots.likes - 1) < 1e-9);
  assert.ok(lots.post > SHARE.post);
  assert.equal(ambientCommentChance({ ...DEFAULTS, comments: 0 }), 0);
});

test('actionsPerHour : sans posts ni commentaires spontanés, plus aucun appel IA de la vie autonome', () => {
  const quiet = { ...DEFAULTS, posts: 0, comments: 0, replies: 0 };
  assert.equal(actionsPerHour(2, quiet).llmCalls, 0);
  assert.ok(actionsPerHour(2, quiet).likes > 0);
  assert.ok(actionsPerHour(2).llmCalls > actionsPerHour(2, { ...DEFAULTS, posts: 1 }).llmCalls);
});

test('onUserPost et onUserComment : budget bloqué garde les réactions à 0 jeton sans appeler le modèle', async () => {
  const u = host();
  q.run('UPDATE users SET budget_daily = 0, bubble_id = id WHERE id = ?', u.id);
  assert.equal(isBlocked(u.id), true);
  q.run(
    "INSERT INTO personas (user_id, handle, display_name, avatar_seed, archetype) VALUES (?, 'alice', 'Alice', 'seed-a', 'curieux')",
    u.id
  );
  const postId = q.run(
    'INSERT INTO posts (user_id, author_id, content) VALUES (?, ?, ?)',
    u.id,
    u.id,
    'Un message suffisamment long pour déclencher normalement l’extraction de sujets par le modèle IA.'
  ).lastInsertRowid;
  const commentId = q.run(
    'INSERT INTO comments (user_id, post_id, author_id, content) VALUES (?, ?, ?, ?)',
    u.id,
    postId,
    u.id,
    'Un commentaire lui aussi assez long pour dépasser le seuil de quarante caractères sans appel modèle.'
  ).lastInsertRowid;

  assert.equal(await onUserPost(u.id, postId), false);
  assert.equal(await onUserComment(u.id, commentId), false);

  const likes = q.one("SELECT COUNT(*) AS n FROM jobs WHERE user_id = ? AND type = 'persona_like'", u.id).n;
  const comments = q.one("SELECT COUNT(*) AS n FROM jobs WHERE user_id = ? AND type = 'persona_comment'", u.id).n;
  assert.ok(likes >= 2);
  assert.equal(comments, 0);
});

test('supprimer la dernière clé d’un membre recale ses jobs en attente sur le budget de l’hôte', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T18:00:00Z') });
  const h = host();
  const member = host();
  q.run('UPDATE users SET bubble_id = ? WHERE id = ?', h.id, member.id);
  spend(member, '2026-12-20');
  q.run('UPDATE users SET budget_daily = 5 WHERE id = ?', member.id);
  assert.equal(budgetState(member.id).blocked, 'daily');
  assert.equal(budgetState(h.id).blocked, null);

  const initial = '2027-01-01 00:10:00';
  const memberJob = q.run(
    "INSERT INTO jobs (user_id, actor_id, type, run_at, last_error) VALUES (?, ?, 'article_post', ?, ?)",
    h.id, member.id, initial, BUDGET_WAIT
  ).lastInsertRowid;
  const hostJob = q.run(
    "INSERT INTO jobs (user_id, actor_id, type, run_at, last_error) VALUES (?, NULL, 'article_post', ?, ?)",
    h.id, initial, BUDGET_WAIT
  ).lastInsertRowid;

  const user = { id: member.id, bubble_id: h.id };
  await new Promise((resolve, reject) => {
    router({ method: 'DELETE', url: `/ai/keys/${uuidOf(member.keyId)}`, user, body: {} }, { json: resolve }, reject);
  });

  const job = (id) => q.one('SELECT run_at, last_error FROM jobs WHERE id = ?', id);
  assert.equal(job(memberJob).run_at, '2026-12-20 18:00:00');
  assert.equal(job(memberJob).last_error, null);
  assert.equal(job(hostJob).run_at, initial);
  assert.equal(job(hostJob).last_error, BUDGET_WAIT);
});
