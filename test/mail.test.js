// Envoi d'e-mails par Mailgun : réglages, essai depuis l'administration, messages d'erreur.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

// Faux Mailgun : garde ce qu'il reçoit, répond ce que le test demande.
const calls = [];
let reply = { status: 200, body: { id: '<abc@mg.exemple.fr>', message: 'Queued. Thank you.' } };
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    calls.push({ url: req.url, auth: req.headers.authorization, form: Object.fromEntries(new URLSearchParams(raw)) });
    res.writeHead(reply.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply.body));
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-mail-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';
process.env.MAILGUN_BASE_URL = `http://127.0.0.1:${fake.address().port}`;

const { q, db } = await import('../src/db/index.js');
const { loadUser, requireAuth, requireJson } = await import('../src/lib/auth.js');
const { router: authRoutes } = await import('../src/routes/auth.js');
const { router: adminConfigRoutes } = await import('../src/routes/adminConfig.js');
const { validateConfigPatch, getAdminConfigPayload, exportConfigJson, resetConfig, SCHEMA_BY_KEY } = await import('../src/services/appConfig.js');
const { hashPassword } = await import('../src/lib/crypto.js');
const { explainMailgun } = await import('../src/services/mail.js');

after(() => {
  fake.close();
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

async function call(base, method, p, { body, cookie } = {}) {
  const headers = { 'x-solocial': '1', 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${base}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

function seedUser({ email, username, bubbleId = null }) {
  const r = q.run(
    'INSERT INTO users (email, username, display_name, password_hash, avatar_seed, bubble_role) VALUES (?, ?, ?, ?, ?, ?)',
    email,
    username,
    username,
    hashPassword('secret1234'),
    `seed-${username}`,
    'member'
  );
  const id = Number(r.lastInsertRowid);
  if (bubbleId) q.run('UPDATE users SET bubble_id = ? WHERE id = ?', bubbleId, id);
  return id;
}

test('le schéma décrit la configuration Mailgun et son mode d’emploi', () => {
  for (const key of ['mail.enabled', 'mail.mailgunRegion', 'mail.mailgunDomain', 'mail.mailgunApiKey', 'mail.fromAddress', 'mail.fromName']) {
    assert.ok(SCHEMA_BY_KEY.get(key), key);
    assert.equal(!!SCHEMA_BY_KEY.get(key).public, false, `${key} ne doit pas être public`);
  }
  assert.equal(SCHEMA_BY_KEY.get('mail.mailgunApiKey').secret, true);
  const payload = getAdminConfigPayload();
  const section = payload.sections.find((s) => s.id === 'mail');
  assert.ok(section.guide.steps.length >= 4);
  assert.equal(section.guide.action.endpoint, '/admin/config/mail/test');
  assert.ok(payload.schema.find((f) => f.key === 'mail.mailgunApiKey').where);
});

test('validation : domaine et adresse sont contrôlés et mis en minuscules', () => {
  assert.deepEqual(validateConfigPatch({ 'mail.mailgunDomain': ' MG.Exemple.fr ' }).values, { 'mail.mailgunDomain': 'mg.exemple.fr' });
  assert.equal(validateConfigPatch({ 'mail.mailgunDomain': '' }).ok, true);
  for (const bad of ['https://mg.exemple.fr', 'no-reply@mg.exemple.fr', 'exemple', 'mg exemple.fr']) assert.equal(validateConfigPatch({ 'mail.mailgunDomain': bad }).ok, false, bad);
  assert.equal(validateConfigPatch({ 'mail.fromAddress': 'no-reply@mg.exemple.fr' }).ok, true);
  assert.equal(validateConfigPatch({ 'mail.fromAddress': 'pas une adresse' }).ok, false);
});

test('les messages d’erreur de Mailgun sont lisibles', () => {
  assert.match(explainMailgun(401), /clé API/);
  assert.match(explainMailgun(404), /région/);
  assert.match(explainMailgun(403, 'Sandbox subdomains are for test purposes only'), /Authorized Recipients/);
  assert.match(explainMailgun(500, 'oups'), /500/);
});

test('API : essai d’envoi réservé aux administrateurs, requête complète, clé jamais exposée', async () => {
  resetConfig();
  const server = await new Promise((resolve) => {
    const s = makeApp().listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const ownerId = seedUser({ email: 'owner-mail@test.local', username: 'ownermail' });
    q.run('UPDATE users SET instance_admin = 1 WHERE id = ?', ownerId);
    seedUser({ email: 'member-mail@test.local', username: 'membermail', bubbleId: ownerId });
    const login = async (email) => (await call(base, 'POST', '/api/auth/login', { body: { email, password: 'secret1234' } })).headers.get('set-cookie').split(';')[0];
    const oCookie = await login('owner-mail@test.local');
    const mCookie = await login('member-mail@test.local');

    assert.equal((await call(base, 'POST', '/api/admin/config/mail/test', { body: {} })).status, 401);
    assert.equal((await call(base, 'POST', '/api/admin/config/mail/test', { cookie: mCookie, body: {} })).status, 403);

    const none = await call(base, 'POST', '/api/admin/config/mail/test', { cookie: oCookie, body: {} });
    assert.equal(none.status, 400);
    assert.match(none.json.error, /pas configuré/);
    assert.equal(calls.length, 0);

    const saved = await call(base, 'PUT', '/api/admin/config', {
      cookie: oCookie,
      body: { values: { 'mail.mailgunDomain': 'MG.exemple.fr', 'mail.mailgunApiKey': 'key-secrete-123456', 'mail.mailgunRegion': 'eu', 'mail.fromName': 'Ma Bulle "test"' } },
    });
    assert.equal(saved.status, 200, saved.text);
    assert.ok(!saved.text.includes('key-secrete-123456'));

    // Activé ou non, l'essai part : on configure avant d'activer.
    const ok = await call(base, 'POST', '/api/admin/config/mail/test', { cookie: oCookie, body: {} });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.to, 'owner-mail@test.local');
    assert.equal(ok.json.enabled, false);
    const sent = calls.at(-1);
    assert.equal(sent.url, '/v3/mg.exemple.fr/messages');
    assert.equal(sent.auth, `Basic ${Buffer.from('api:key-secrete-123456').toString('base64')}`);
    assert.equal(sent.form.to, 'owner-mail@test.local');
    assert.equal(sent.form.from, '"Ma Bulle test" <no-reply@mg.exemple.fr>');
    assert.ok(sent.form.subject && sent.form.text);

    // Ni l'export, ni la lecture de la configuration, ni l'historique ne livrent la clé.
    assert.ok(!JSON.stringify(exportConfigJson()).includes('key-secrete-123456'));
    for (const p of ['/api/admin/config', '/api/admin/config/export', '/api/admin/config/history']) assert.ok(!(await call(base, 'GET', p, { cookie: oCookie })).text.includes('key-secrete-123456'), p);

    // Les refus de Mailgun sont expliqués.
    reply = { status: 401, body: { message: 'Forbidden' } };
    const refused = await call(base, 'POST', '/api/admin/config/mail/test', { cookie: oCookie, body: {} });
    assert.equal(refused.status, 502);
    assert.match(refused.json.error, /clé API/);
    reply = { status: 404, body: { message: 'Domain not found' } };
    assert.match((await call(base, 'POST', '/api/admin/config/mail/test', { cookie: oCookie, body: {} })).json.error, /domaine/);
    reply = { status: 200, body: { id: '<x>', message: 'Queued' } };

    // Limité en fréquence.
    let last;
    for (let i = 0; i < 8; i++) last = await call(base, 'POST', '/api/admin/config/mail/test', { cookie: oCookie, body: {} });
    assert.equal(last.status, 429);
  } finally {
    resetConfig();
    server.close();
  }
});
