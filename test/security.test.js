// Sécurité : garde-fous d'authentification (auth.js) et résolution d'identifiants publics (ids.js).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-sec-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';

const { requireAuth, requireJson, rateLimit, loadUser, purgeSessions, sessionValid, revokeOtherSessions, revokeUserSessions } = await import('../src/lib/auth.js');
const { isUuid, uuidOf, idOf } = await import('../src/lib/ids.js');
const { sha256 } = await import('../src/lib/crypto.js');
const { q, db, now } = await import('../src/db/index.js');

after(() => {
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('requireJson et requireAuth : CSRF, méthodes sûres et session exigée', () => {
  let called = 0;
  const next = () => {
    called++;
  };
  requireJson({ method: 'GET', headers: {} }, {}, next);
  assert.equal(called, 1);

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.throws(() => requireJson({ method, headers: {} }, {}, next), { status: 403 });
    requireJson({ method, headers: { 'x-solocial': '1' } }, {}, next);
  }
  assert.equal(called, 5);

  assert.throws(() => requireAuth({ headers: {} }, {}, next), { status: 401 });
  requireAuth({ user: { id: 1 } }, {}, next);
  assert.equal(called, 6);
});

test('rateLimit : autorise jusqu’au seuil, bloque au-delà, et réinitialise après fenêtre', async () => {
  const key = `test:${Date.now()}`;
  rateLimit(key, 2, 40);
  rateLimit(key, 2, 40);
  assert.throws(() => rateLimit(key, 2, 40), { status: 429 });
  rateLimit(`${key}:autre`, 2, 40); // clé distincte indépendante
  await new Promise((r) => setTimeout(r, 60));
  assert.doesNotThrow(() => rateLimit(key, 2, 40));
});

test('loadUser et purgeSessions : expiration de session et mise à jour de la présence', () => {
  const uid = q.run("INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES ('s@t.t', 'sec', 'S', 'x', 's')").lastInsertRowid;
  q.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256('expired-tok'), uid, now(-1000));
  q.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256('valid-tok'), uid, now(60_000));

  const reqExpired = { method: 'GET', headers: { cookie: 'solocial_sid=expired-tok' } };
  loadUser(reqExpired, {}, () => {});
  assert.equal(reqExpired.user, undefined);

  const reqValid = { method: 'GET', headers: { cookie: 'solocial_sid=valid-tok' } };
  loadUser(reqValid, {}, () => {});
  assert.equal(reqValid.user?.id, uid);

  loadUser({ method: 'HEAD', headers: reqValid.headers }, {}, () => {});
  assert.equal(q.one('SELECT present_at FROM users WHERE id = ?', uid).present_at, null);
  loadUser({ method: 'POST', headers: reqValid.headers }, {}, () => {});
  assert.ok(q.one('SELECT present_at FROM users WHERE id = ?', uid).present_at);

  assert.equal(purgeSessions().changes, 1);
  assert.equal(q.one('SELECT COUNT(*) AS n FROM sessions').n, 1);
});

test('loadUser : cookie malformé toléré sans erreur 500', () => {
  const req = { method: 'GET', headers: { cookie: 'solocial_sid=%E0%A4%A' } };
  let called = 0;
  loadUser(req, {}, () => { called++; });
  assert.equal(called, 1);
  assert.equal(req.user, undefined);
});

test('sessionValid, revokeOtherSessions et revokeUserSessions', () => {
  const uid = q.run("INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES ('rev@t.t', 'revu', 'R', 'x', 's')").lastInsertRowid;
  q.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256('t1'), uid, now(60_000));
  q.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256('t2'), uid, now(60_000));
  q.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256('texp'), uid, now(-1000));

  assert.equal(sessionValid(sha256('t1')), true);
  assert.equal(sessionValid(sha256('texp')), false);
  assert.equal(sessionValid(sha256('inconnue')), false);

  const revokedOthers = revokeOtherSessions({ headers: { cookie: 'solocial_sid=t1' } }, uid);
  assert.equal(revokedOthers, 2);
  assert.equal(sessionValid(sha256('t1')), true);
  assert.equal(sessionValid(sha256('t2')), false);

  assert.equal(revokeUserSessions(uid), 1);
  assert.equal(sessionValid(sha256('t1')), false);
});

test('isUuid, uuidOf et idOf : validation du format, tables autorisées et résolution', () => {
  const valid = '12345678-90AB-CDEF-1234-567890ABCDEF';
  assert.equal(isUuid(valid), true);
  assert.equal(isUuid('pas-un-uuid'), false);
  assert.equal(isUuid(123), false);

  assert.equal(uuidOf('inconnue', 1), null);
  assert.equal(uuidOf('users', null), null);
  assert.throws(() => idOf('inconnue', valid), /Table inconnue/);
  assert.throws(() => idOf('users', 'invalide'), { status: 400 });
  assert.equal(idOf('users', valid), null);

  const uid = q.run("INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES ('id@t.t', 'idu', 'I', 'x', 's')").lastInsertRowid;
  const uuid = uuidOf('users', uid);
  assert.equal(isUuid(uuid), true);
  assert.equal(idOf('users', uuid.toUpperCase()), uid);
});
