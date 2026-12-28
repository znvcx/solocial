import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-admin-config-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';

const { q, db } = await import('../src/db/index.js');
const { loadUser, requireAuth, requireJson } = await import('../src/lib/auth.js');
const { router: authRoutes } = await import('../src/routes/auth.js');
const { router: adminConfigRoutes } = await import('../src/routes/adminConfig.js');
const {
  REDACTED,
  validateConfigPatch,
  getRuntimeConfig,
  getPublicConfig,
  getAdminConfigPayload,
  updateConfig,
  resetConfig,
  listConfigHistory,
  rollbackConfig,
  exportConfigJson,
  invalidateConfigCache,
} = await import('../src/services/appConfig.js');
const { hashPassword } = await import('../src/lib/crypto.js');

after(() => {
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(requireJson);
  app.use(loadUser);
  app.use('/api/auth', authRoutes);
  app.use('/api/admin/config', requireAuth, adminConfigRoutes);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  return app;
}

async function startServer(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base };
}

async function reqJson(base, method, path, { body, cookie } = {}) {
  const headers = { 'x-solocial': '1', 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, headers: res.headers };
}

function seedUser({ email, username, role = 'member', bubbleId = null }) {
  const r = q.run(
    'INSERT INTO users (email, username, display_name, password_hash, avatar_seed, bubble_role) VALUES (?, ?, ?, ?, ?, ?)',
    email,
    username,
    username,
    hashPassword('secret1234'),
    `seed-${username}`,
    role
  );
  const id = Number(r.lastInsertRowid);
  if (bubbleId) q.run('UPDATE users SET bubble_id = ? WHERE id = ?', bubbleId, id);
  return id;
}

test('validateConfigPatch : types, bornes, URLs, couleurs, listes et clés inconnues', () => {
  assert.equal(validateConfigPatch({ 'content.appName': 'Mon Réseau', 'behavior.idleMinutes': 12 }).ok, true);
  assert.equal(validateConfigPatch({ 'unknown.key': true }).ok, false);
  assert.equal(validateConfigPatch({ 'behavior.idleMinutes': 999 }).ok, false);
  assert.equal(validateConfigPatch({ 'behavior.idleMinutes': 2.5 }).ok, false);
  // Un champ vidé arrive en null (NaN en JSON) : il ne doit pas devenir 0, c'est-à-dire « aucun plafond ».
  for (const empty of [null, '', ' ', false, []]) {
    assert.equal(validateConfigPatch({ 'integrations.instanceMonthlyBudget': empty }).ok, false, JSON.stringify(empty));
  }
  assert.equal(validateConfigPatch({ 'appearance.defaultAccent': 'red' }).ok, false);
  assert.equal(validateConfigPatch({ 'appearance.defaultAccent': '#112233' }).ok, true);
  assert.equal(validateConfigPatch({ 'integrations.pricesUrl': 'ftp://bad.example' }).ok, false);
  assert.equal(validateConfigPatch({ 'integrations.pricesUrl': '' }).ok, true);
  assert.equal(validateConfigPatch({ 'features.polls': 'oui' }).ok, false);
  assert.equal(validateConfigPatch({ 'content.reactionEmojis': ['👍', '👍', '🔥'] }).values['content.reactionEmojis'].length, 2);
});

test('appConfig : persistance, secrets chiffrés, repli sur valeur corrompue, audit et rollback', () => {
  resetConfig();
  const r1 = updateConfig({ 'content.appName': 'BulleTest', 'integrations.webhookSecret': 'super-secret-value-1234' });
  assert.equal(r1.changed, 2);
  assert.equal(getRuntimeConfig('content.appName'), 'BulleTest');
  assert.equal(getRuntimeConfig('integrations.webhookSecret'), 'super-secret-value-1234');

  // Ne jamais exposer le secret en clair
  const adminPayload = getAdminConfigPayload();
  assert.equal(adminPayload.values['integrations.webhookSecret'].configured, true);
  assert.equal(adminPayload.values['integrations.webhookSecret'].hint, '1234');
  assert.equal('integrations.webhookSecret' in getPublicConfig(), false);

  const exported = exportConfigJson();
  assert.equal(exported.format, 'solocial-config');
  assert.equal(exported.values['integrations.webhookSecret'], REDACTED);

  // Valeur corrompue en base → repli automatique vers la valeur par défaut
  q.run("INSERT OR REPLACE INTO app_settings (key, value_json) VALUES ('behavior.idleMinutes', '{bad-json')");
  invalidateConfigCache();
  assert.equal(getRuntimeConfig('behavior.idleMinutes'), 5);

  // Historique & rollback
  const hist = listConfigHistory(10);
  assert.ok(hist.length >= 1);
  assert.equal(hist[0].diff.find((d) => d.key === 'integrations.webhookSecret').after, REDACTED);

  updateConfig({ 'content.appName': 'DeuxièmeNom' });
  assert.equal(getRuntimeConfig('content.appName'), 'DeuxièmeNom');

  const rb = rollbackConfig(hist[0].id);
  assert.ok(rb);
  assert.equal(getRuntimeConfig('content.appName'), 'BulleTest');
  // Le secret existant n'a pas été effacé par le rollback
  assert.equal(getRuntimeConfig('integrations.webhookSecret'), 'super-secret-value-1234');

  // Réinitialiser (section ou tout) conserve les secrets, absents de l'historique
  resetConfig({ section: 'integrations' });
  assert.equal(getRuntimeConfig('integrations.webhookSecret'), 'super-secret-value-1234');
  resetConfig();
  assert.equal(getRuntimeConfig('content.appName'), 'Solocial');
  assert.equal(getRuntimeConfig('integrations.webhookSecret'), 'super-secret-value-1234');
});

test('API /api/admin/config : contrôle d’accès strict (401/403/200), import/export et mode d’inscription en direct', async () => {
  const { server, base } = await startServer(makeApp());
  try {
    const ownerId = seedUser({ email: 'owner-cfg@test.local', username: 'ownercfg', role: 'member' });
    q.run('UPDATE users SET instance_admin = 1 WHERE id = ?', ownerId);
    seedUser({ email: 'member-cfg@test.local', username: 'membercfg', role: 'member', bubbleId: ownerId });
    // Hôte de sa propre bulle, mais pas administrateur de l'instance ; co-hôte de la bulle de l'administrateur.
    seedUser({ email: 'host-cfg@test.local', username: 'hostcfg' });
    seedUser({ email: 'cohost-cfg@test.local', username: 'cohostcfg', role: 'admin', bubbleId: ownerId });
    for (const [email, status] of [['host-cfg@test.local', 403], ['cohost-cfg@test.local', 200]]) {
      const login = await reqJson(base, 'POST', '/api/auth/login', { body: { email, password: 'secret1234' } });
      assert.equal((await reqJson(base, 'GET', '/api/admin/config', { cookie: login.headers.get('set-cookie').split(';')[0] })).status, status, email);
    }

    // Non authentifié → 401
    assert.equal((await reqJson(base, 'GET', '/api/admin/config')).status, 401);

    // Connexion membre simple → 403
    const mLogin = await reqJson(base, 'POST', '/api/auth/login', { body: { email: 'member-cfg@test.local', password: 'secret1234' } });
    const mCookie = mLogin.headers.get('set-cookie').split(';')[0];
    assert.equal((await reqJson(base, 'GET', '/api/admin/config', { cookie: mCookie })).status, 403);
    assert.equal((await reqJson(base, 'PUT', '/api/admin/config', { cookie: mCookie, body: { values: { 'content.appName': 'Hack' } } })).status, 403);

    // Connexion hôte (admin) → 200
    const oLogin = await reqJson(base, 'POST', '/api/auth/login', { body: { email: 'owner-cfg@test.local', password: 'secret1234' } });
    const oCookie = oLogin.headers.get('set-cookie').split(';')[0];
    assert.equal((await reqJson(base, 'GET', '/api/admin/config', { cookie: oCookie })).status, 200);

    // Désactiver les inscriptions publiques à chaud
    const putRes = await reqJson(base, 'PUT', '/api/admin/config', {
      cookie: oCookie,
      body: { values: { 'features.registrationMode': 'closed', 'integrations.webhookSecret': 'tok-xyz-9999' }, note: 'Fermeture temporaire' },
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.json.values['integrations.webhookSecret'].configured, true);
    assert.equal(putRes.json.values['integrations.webhookSecret'].hint, '9999');

    // Vérifier l'effet immédiat sur /api/auth/register
    const regBlocked = await reqJson(base, 'POST', '/api/auth/register', {
      body: { email: 'new@test.local', name: 'New', password: 'password123' },
    });
    assert.equal(regBlocked.status, 403);

    // Export JSON → secret masqué
    const expRes = await reqJson(base, 'GET', '/api/admin/config/export', { cookie: oCookie });
    assert.equal(expRes.status, 200);
    assert.equal(expRes.json.values['integrations.webhookSecret'], REDACTED);

    // Import validation + import (ne doit pas écraser le secret)
    // Un export d'une version précédente reste importable.
    delete expRes.json.values['features.registrationMode'];
    expRes.json.values['features.allowRegistration'] = true;
    const valRes = await reqJson(base, 'POST', '/api/admin/config/validate', { cookie: oCookie, body: { config: expRes.json } });
    assert.equal(valRes.status, 200);
    assert.deepEqual([...valRes.json.skippedSecrets].sort(), ['integrations.webhookSecret', 'mail.mailgunApiKey']);

    const impRes = await reqJson(base, 'POST', '/api/admin/config/import', { cookie: oCookie, body: { config: expRes.json } });
    assert.equal(impRes.status, 200);
    assert.equal(getRuntimeConfig('integrations.webhookSecret'), 'tok-xyz-9999');
    assert.equal(getRuntimeConfig('features.registrationMode'), 'open');
  } finally {
    resetConfig();
    server.close();
  }
});
