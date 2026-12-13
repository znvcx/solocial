// Chiffrement des clés API : format v2 lié au propriétaire, relecture et migration de l'ancien format v1.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-crypto-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';
const { encrypt, decrypt, apiKeyContext, hashPassword, verifyPassword } = await import('../src/lib/crypto.js');
const { q, db } = await import('../src/db/index.js');
const { checkKeyEncryption } = await import('../src/services/settings.js');
after(() => {
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** Chiffrement au format v1 d'avant (clé SHA-256, sans contexte), pour simuler une base existante. */
function encryptV1(plain) {
  const key = crypto.createHash('sha256').update(`solocial:api-keys:${process.env.APP_SECRET}`).digest();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv, c.getAuthTag(), data].map((x) => (typeof x === 'string' ? x : x.toString('base64url'))).join('.');
}

test('v2 : aller-retour, et illisible dans le contexte d’un autre utilisateur', () => {
  const enc = encrypt('sk-abc', apiKeyContext(1));
  assert.match(enc, /^v2\./);
  assert.equal(decrypt(enc, apiKeyContext(1)), 'sk-abc');
  assert.throws(() => decrypt(enc, apiKeyContext(2)));
  assert.throws(() => decrypt(enc), /Contexte/);
  assert.throws(() => decrypt(enc, ''), /Contexte/);
  assert.throws(() => encrypt('sk-abc'), /Contexte/);
});

test('v1 : relu, puis rechiffré en v2 au démarrage', () => {
  const user = q.run("INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES ('a@b.c', 'abc', 'A', 'x', 's')").lastInsertRowid;
  q.run("INSERT INTO ai_keys (user_id, provider, model, api_key_enc) VALUES (?, 'openai', 'm', ?)", user, encryptV1('sk-old'));
  q.run("INSERT INTO ai_keys (user_id, provider, model, api_key_enc) VALUES (?, 'openai', 'm', 'v2.AAAA.AAAA.AAAA')", user);
  assert.deepEqual(checkKeyEncryption(), { total: 2, upgraded: 1, unreadable: 1 });
  const row = q.one("SELECT api_key_enc FROM ai_keys WHERE user_id = ? AND api_key_enc NOT LIKE 'v2.AAAA%'", user);
  assert.match(row.api_key_enc, /^v2\./);
  assert.equal(decrypt(row.api_key_enc, apiKeyContext(user)), 'sk-old');
  assert.deepEqual(checkKeyEncryption(), { total: 2, upgraded: 0, unreadable: 1 });
});

test('hashPassword et verifyPassword : aller-retour, mauvais mot de passe et format invalide', () => {
  const h = hashPassword('secret-utilisateur-123');
  assert.match(h, /^scrypt\$/);
  assert.equal(verifyPassword('secret-utilisateur-123', h), true);
  assert.equal(verifyPassword('mauvais-mot-de-passe', h), false);
  assert.equal(verifyPassword('secret', 'invalide'), false);
  assert.equal(verifyPassword('secret', 'bcrypt$aa$bb'), false);
  assert.equal(verifyPassword('secret', null), false);
});

test('decrypt : format inconnu ou étiquette altérée refusés', () => {
  assert.throws(() => decrypt('v3.a.b.c', apiKeyContext(1)), /Format/);
  const enc = encrypt('sk-test', apiKeyContext(1));
  const parts = enc.split('.');
  parts[2] = 'A'.repeat(parts[2].length);
  assert.throws(() => decrypt(parts.join('.'), apiKeyContext(1)));
});
