// Clés IA de l'instance et clés personnelles : qui écrit avec quoi, à qui c'est compté, qui peut y toucher.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-instance-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';

const { q, db } = await import('../src/db/index.js');
const { loadUser, requireAuth, requireJson } = await import('../src/lib/auth.js');
const { runAs } = await import('../src/lib/actor.js');
const { router: auth } = await import('../src/routes/auth.js');
const { router: settings } = await import('../src/routes/settings.js');
const { router: instance } = await import('../src/routes/instance.js');
const { router: bubble } = await import('../src/routes/bubble.js');
const { router: posts } = await import('../src/routes/posts.js');
const { updateConfig } = await import('../src/services/appConfig.js');
const { engineSource, getContext, contextFor, hostHasAI, markKeyError, checkKeyEncryption } = await import('../src/services/settings.js');
const brain = await import('../src/services/brain.js');
const { recordUsage, usageSummary } = await import('../src/services/usage.js');
const { budgetState, isBlocked, checkBudget } = await import('../src/services/budget.js');
const { enqueue } = await import('../src/engine/jobs.js');

let server;
let base;
before(async () => {
  const app = express();
  app.use(express.json(), requireJson, loadUser);
  app.use('/auth', auth);
  app.use(requireAuth);
  app.use('/settings', settings);
  app.use('/admin/instance', instance);
  app.use('/bubble', bubble);
  app.use('/posts', posts);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  server = await new Promise((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function client() {
  let cookie = '';
  return async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-solocial': '1', cookie }, body: body && JSON.stringify(body) });
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
const register = async (name, extra = {}) => {
  const call = client();
  const r = await call('POST', '/auth/register', { email: `${name}@example.com`, name, password: 'motdepasse1', ...extra });
  return { call, status: r.status, me: r.data, id: q.one('SELECT id FROM users WHERE email = ?', `${name}@example.com`)?.id };
};
const KEY = { provider: 'openai', model: 'gpt-test', apiKey: 'sk-instance-secret-1234' };

test('du premier compte au dernier : rôles, modes, accès et priorité des clés', async () => {
  // Le premier compte administre l'instance ; le suivant est l'hôte de sa bulle, rien de plus.
  const admin = await register('admin');
  const ana = await register('ana');
  assert.equal(admin.me.isInstanceAdmin, true);
  assert.equal(ana.me.isInstanceAdmin, false);
  assert.equal(ana.me.canConfigure, false);
  assert.equal(ana.me.bubble.isAdmin, true);
  for (const [m, p] of [['GET', '/ai/keys'], ['POST', '/ai/keys'], ['GET', '/ai/usage'], ['GET', '/users'], ['PATCH', `/users/${ana.me.user.id}`]]) {
    assert.equal((await ana.call(m, `/admin/instance${p}`, m === 'GET' ? undefined : {})).status, 403, p);
  }

  // Clé d'instance : visible et modifiable de l'administrateur seul, utilisable par les autres.
  const added = await admin.call('POST', '/admin/instance/ai/keys', KEY);
  assert.equal(added.status, 201, JSON.stringify(added.data));
  assert.equal(added.data.keys[0].keyHint, '1234');
  let me = (await ana.call('GET', '/auth/me')).data;
  assert.equal(me.aiSource, 'instance');
  assert.deepEqual(me.ownKeys, []);
  assert.ok(!('keyHint' in me.keys[0]) && !('lastError' in me.keys[0]), 'rien de la clé ne sort');
  assert.equal((await ana.call('PATCH', `/settings/ai/keys/${added.data.keys[0].id}`, { model: 'x' })).status, 404);
  assert.equal(getContext(ana.id).ai.apiKey, KEY.apiKey);
  assert.equal(checkKeyEncryption().unreadable, 0);

  // Accès retiré : plus d'IA tant qu'elle n'a pas sa clé ; rendu : tout repart.
  const access = (id, instanceKeys) => admin.call('PATCH', `/admin/instance/users/${id}`, { instanceKeys });
  assert.equal((await access(ana.me.user.id, 'non')).status, 400);
  assert.equal((await access(ana.me.user.id, false)).status, 200);
  assert.equal(engineSource(ana.id), null);
  const refused = await ana.call('POST', '/posts', { content: 'Bonjour la bulle' });
  assert.equal(refused.status, 400);
  assert.match(refused.data.error, /Ajoute ta clé IA dans Réglages/);
  assert.equal(q.all(`SELECT u.id FROM users u WHERE ${hostHasAI('u')}`).some((u) => u.id === ana.id), false);

  // Sa clé personnelle suffit, et passe avant celles de l'instance même une fois l'accès rendu.
  me = (await ana.call('POST', '/settings/ai/keys', { provider: 'openai', model: 'gpt-ana', apiKey: 'sk-ana-secret-0000' })).data;
  assert.equal(me.aiSource, 'own');
  await access(ana.me.user.id, true);
  assert.deepEqual(engineSource(ana.id), { payer: ana.id, owner: ana.id });
  const users = (await admin.call('GET', '/admin/instance/users')).data.users;
  assert.equal(users.find((u) => u.id === ana.me.user.id).ownKeys, 1);
  assert.ok(!JSON.stringify(users).includes('0000'), 'aucun indice sur la clé personnelle');

  // Dernière clé personnelle : retirable seulement si l'instance prend le relais.
  await access(ana.me.user.id, false);
  assert.equal((await ana.call('DELETE', `/settings/ai/keys/${me.ownKeys[0].id}`)).status, 400);
  await access(ana.me.user.id, true);
  assert.equal((await ana.call('DELETE', `/settings/ai/keys/${me.ownKeys[0].id}`)).data.aiSource, 'instance');

  // Mode « clé personnelle » : le nouveau compte n'a pas l'accès, les anciens le gardent.
  updateConfig({ 'features.registrationMode': 'own_keys' });
  const bob = await register('bob');
  assert.equal(bob.me.ai, null);
  assert.deepEqual(bob.me.instanceKeys, { allowed: false, available: true });
  assert.equal((await ana.call('GET', '/auth/me')).data.aiSource, 'instance');
  updateConfig({ 'features.registrationMode': 'closed' });
  assert.equal((await register('carl')).status, 403);
  updateConfig({ 'features.registrationMode': 'open' });

  // Un administrateur au moins, toujours.
  assert.equal((await admin.call('PATCH', `/admin/instance/users/${admin.me.user.id}`, { admin: false })).status, 400);
  assert.equal((await admin.call('DELETE', '/settings/account', { password: 'motdepasse1' })).status, 400);
});

test('dans une bulle partagée : la clé de la personne qui agit, sinon celle de l’hôte, sinon l’instance', async () => {
  const host = await register('hote');
  const invite = (await host.call('POST', '/bubble/invites', {})).data.token;
  const kid = await register('proche', { invite });
  await host.call('POST', '/settings/ai/keys', { provider: 'openai', model: 'gpt-host', apiKey: 'sk-host-secret-0000' });
  assert.equal((await kid.call('GET', '/auth/me')).data.aiSource, 'host');
  await kid.call('POST', '/settings/ai/keys', { provider: 'openai', model: 'gpt-kid', apiKey: 'sk-kid-secret-00000' });
  assert.equal((await kid.call('GET', '/auth/me')).data.aiSource, 'own');

  assert.equal(getContext(host.id).ai.model, 'gpt-host', 'la vie de la bulle reste à l’hôte');
  const asKid = runAs(kid.id, () => getContext(host.id));
  assert.equal(asKid.ai.model, 'gpt-kid');
  assert.equal(asKid.payer, kid.id);
  // Un membre IA rattaché au moteur de l'hôte écrit quand même avec la clé du proche.
  const hostKey = q.one('SELECT id FROM ai_keys WHERE user_id = ?', host.id).id;
  assert.equal(contextFor(asKid, { id: 7, ai_key_id: hostKey }).ai.model, 'gpt-kid');
  assert.equal(contextFor(getContext(host.id), { id: 7, ai_key_id: hostKey }).ai.model, 'gpt-host');
  // Une personne d'une autre bulle n'y change rien.
  const ana = q.one("SELECT id FROM users WHERE email = 'ana@example.com'").id;
  assert.equal(runAs(ana, () => getContext(host.id)).ai.model, 'gpt-host');

  // Le post du proche garde sa trace jusque dans les jobs ; celui de l'hôte n'en a pas besoin.
  await kid.call('POST', '/posts', { content: 'Coucou tout le monde' });
  const job = q.one("SELECT * FROM jobs WHERE user_id = ? AND type = 'analyze_user_post' ORDER BY id DESC", host.id);
  assert.equal(job.actor_id, kid.id);
  runAs(host.id, () => enqueue(host.id, 'life_tick'));
  assert.equal(q.one("SELECT actor_id FROM jobs WHERE type = 'life_tick'").actor_id, null);

  // La dépense va à qui paie, et son plafond n'arrête que lui.
  recordUsage(kid.id, asKid.ai, { input: 1000, output: 10 });
  assert.equal(usageSummary(kid.id).totals.today.calls, 1);
  assert.equal(usageSummary(host.id).totals.today.calls, 0);
  q.run('UPDATE users SET budget_daily = 0 WHERE id = ?', host.id);
  assert.equal(isBlocked(host.id), true);
  assert.equal(runAs(kid.id, () => isBlocked(host.id)), false);
  q.run('UPDATE users SET budget_daily = NULL WHERE id = ?', host.id);

  // Un simple hôte ne peut pas prendre la main sur l'administrateur par un lien de mot de passe.
  q.run('UPDATE users SET instance_admin = 1 WHERE id = ?', kid.id);
  assert.equal((await host.call('POST', `/bubble/members/${kid.me.user.id}/reset-link`, {})).status, 403);
  q.run('UPDATE users SET instance_admin = 0 WHERE id = ?', kid.id);
  assert.equal((await host.call('POST', `/bubble/members/${kid.me.user.id}/reset-link`, {})).status, 201);
});

test('budget de l’instance : il arrête les membres, pas l’administrateur ni qui a sa clé', () => {
  const id = (name) => q.one('SELECT id FROM users WHERE email = ?', `${name}@example.com`).id;
  const key = q.one('SELECT id, uuid FROM ai_keys WHERE user_id IS NULL');
  q.run('UPDATE ai_keys SET price_in = 1, price_out = 10 WHERE id = ?', key.id);
  recordUsage(id('ana'), getContext(id('ana')).ai, { input: 5e6, output: 0 });
  assert.equal(usageSummary(null).totals.today.cost, 5);
  updateConfig({ 'integrations.instanceMonthlyBudget': 5 });
  assert.equal(budgetState(id('ana')).blocked, 'instance');
  assert.throws(() => checkBudget(id('ana')), /instance/);
  assert.doesNotThrow(() => checkBudget(id('admin')));
  assert.doesNotThrow(() => checkBudget(id('hote')));
  updateConfig({ 'integrations.instanceMonthlyBudget': 0 });
  assert.equal(isBlocked(id('ana')), false);

  markKeyError(null, key.id, new Error('Clé refusée'));
  assert.equal(q.one('SELECT status FROM ai_keys WHERE id = ?', key.id).status, 'error');
});

test('migration : clés et moteurs des membres conservés, premier compte administrateur, ancien réglage repris', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../src/db/migrate.js');
  const d = new DatabaseSync(':memory:');
  d.exec('PRAGMA foreign_keys = ON');
  // Le schéma d'avant : user_id obligatoire, ni rôle d'instance ni accès aux clés.
  const old = fs
    .readFileSync(path.join(import.meta.dirname, '../src/db/schema.sql'), 'utf8')
    .replace(/^ {2}instance_(admin|keys).*\n/gm, '')
    .replace(/(CREATE TABLE IF NOT EXISTS ai_keys \([\s\S]*?user_id\s+INTEGER)( REFERENCES)/, '$1 NOT NULL$2');
  d.exec(old);
  d.exec(`INSERT INTO users (id, email, username, display_name, password_hash, avatar_seed) VALUES (3, 'a@x.fr', 'a', 'A', 'x', 's'), (5, 'b@x.fr', 'b', 'B', 'x', 's');
    INSERT INTO ai_keys (id, user_id, provider, model) VALUES (1, 3, 'demo', 'demo'), (2, 5, 'demo', 'demo');
    INSERT INTO personas (user_id, handle, display_name, avatar_seed, archetype, ai_key_id) VALUES (5, 'p', 'P', 's', 'curieux', 2);
    CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')), updated_by INTEGER);
    INSERT INTO app_settings (key, value_json) VALUES ('features.allowRegistration', 'false');`);
  assert.equal(d.prepare('PRAGMA table_info(ai_keys)').all().find((c) => c.name === 'user_id').notnull, 1);
  migrate(d);
  migrate(d);
  assert.equal(d.prepare('PRAGMA table_info(ai_keys)').all().find((c) => c.name === 'user_id').notnull, 0);
  assert.equal(d.prepare('SELECT ai_key_id FROM personas').get().ai_key_id, 2);
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM ai_keys WHERE uuid IS NOT NULL').get().n, 2);
  assert.deepEqual(d.prepare('SELECT id, instance_admin AS a, instance_keys AS k FROM users ORDER BY id').all().map((r) => ({ ...r })), [{ id: 3, a: 1, k: 1 }, { id: 5, a: 0, k: 1 }]);
  assert.equal(d.prepare("SELECT value_json AS v FROM app_settings WHERE key = 'features.registrationMode'").get().v, '"closed"');
  assert.equal(d.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.deepEqual(d.prepare('PRAGMA foreign_key_check').all(), []);
  d.exec('DELETE FROM users WHERE id = 5');
  assert.equal(d.prepare('SELECT COUNT(*) AS n FROM ai_keys').get().n, 1, 'la cascade fonctionne encore');
  d.close();
});

test('choisir un moteur par défaut seul conserve son état de panne', async () => {
  const user = await register('default-err');
  const first = await user.call('POST', '/settings/ai/keys', { provider: 'openai', model: 'gpt-1', apiKey: 'sk-first-1234' });
  const second = await user.call('POST', '/settings/ai/keys', { provider: 'openai', model: 'gpt-2', apiKey: 'sk-second-5678' });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);

  const secondRow = q.one('SELECT id, uuid FROM ai_keys WHERE uuid = ?', second.data.keyId);
  markKeyError(user.id, secondRow.id, new Error('Clé refusée (401)'));

  const patched = await user.call('PATCH', `/settings/ai/keys/${secondRow.uuid}`, { isDefault: true });
  assert.equal(patched.status, 200);
  const afterKey = patched.data.keys.find((k) => k.id === secondRow.uuid);
  assert.equal(afterKey.isDefault, true);
  assert.equal(afterKey.status, 'error');
  assert.equal(afterKey.lastError, 'Clé refusée (401)');
  assert.ok(afterKey.lastErrorAt);
  const otherKey = patched.data.keys.find((k) => k.id === first.data.keyId);
  assert.equal(otherKey.isDefault, false);

  // Une modification réelle d'un champ remet toujours le moteur en état ok.
  const repaired = await user.call('PATCH', `/settings/ai/keys/${secondRow.uuid}`, { model: 'gpt-2-fixed' });
  assert.equal(repaired.status, 200);
  const fixedKey = repaired.data.keys.find((k) => k.id === secondRow.uuid);
  assert.equal(fixedKey.status, 'ok');
  assert.equal(fixedKey.lastError, null);
});

test('un appel réussi remet au vert une clé d’instance ou la clé personnelle d’un proche', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ topics: ['tech'] }) }, finish_reason: 'stop' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  try {
    // 1. Clé d'instance en erreur (seule clé disponible pour ana)
    const ana = q.one("SELECT id FROM users WHERE email = 'ana@example.com'").id;
    const instKey = q.one('SELECT id FROM ai_keys WHERE user_id IS NULL');
    markKeyError(null, instKey.id, new Error('Erreur temporaire instance'));
    assert.equal(q.one('SELECT status FROM ai_keys WHERE id = ?', instKey.id).status, 'error');
    const instCtx = getContext(ana);
    assert.equal(instCtx.owner, null);
    assert.equal(instCtx.ai.status, 'error');
    await brain.extractTopics(instCtx, 'Bonjour tech');
    const afterInst = q.one('SELECT status, last_error FROM ai_keys WHERE id = ?', instKey.id);
    assert.equal(afterInst.status, 'ok');
    assert.equal(afterInst.last_error, null);

    // 2. Clé personnelle d'un proche en erreur (dans la bulle de l'hôte)
    const hostId = q.one("SELECT id FROM users WHERE email = 'hote@example.com'").id;
    const kidId = q.one("SELECT id FROM users WHERE email = 'proche@example.com'").id;
    const kidKey = q.one('SELECT id FROM ai_keys WHERE user_id = ?', kidId);
    markKeyError(kidId, kidKey.id, new Error('Erreur temporaire proche'));
    assert.equal(q.one('SELECT status FROM ai_keys WHERE id = ?', kidKey.id).status, 'error');
    const kidCtx = runAs(kidId, () => getContext(hostId));
    assert.equal(kidCtx.owner, kidId);
    assert.equal(kidCtx.ai.status, 'error');
    await brain.extractTopics(kidCtx, 'Bonjour tech');
    const afterKid = q.one('SELECT status, last_error FROM ai_keys WHERE id = ?', kidKey.id);
    assert.equal(afterKid.status, 'ok');
    assert.equal(afterKid.last_error, null);
  } finally {
    globalThis.fetch = origFetch;
  }
});
