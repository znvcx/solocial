// Prise de nouvelles, affaire en cours et liens entre membres : le moteur, appelé directement (mode démo).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-life-'));
process.env.DATA_DIR = dataDir;
process.env.APP_SECRET = 'test-secret';

const { db, q, now } = await import('../src/db/index.js');
const { enqueue, work, drain } = await import('../src/engine/jobs.js');
await import('../src/engine/handlers.js');
const { createPersona } = await import('../src/services/personas.js');
const { remember, dueCheckin, MAX_PER_PAIR } = await import('../src/services/memory.js');
const { bond, bondLine, linksOf, linkBetween } = await import('../src/services/links.js');

after(() => {
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const user = q.run(
  "INSERT INTO users (email, username, display_name, password_hash, avatar_seed, active_at, present_at) VALUES ('a@example.com', 'alix', 'Alix', 'x', 's', ?, ?)",
  now(),
  now()
).lastInsertRowid;
q.run("INSERT INTO ai_keys (user_id, provider, model, is_default) VALUES (?, 'demo', 'demo', 1)", user);
const lea = createPersona(user, { name: 'Léa', interests: ['cuisine'] });
const tom = createPersona(user, { name: 'Tom', interests: ['cuisine'] });

async function run(type, payload) {
  enqueue(user, type, payload);
  work();
  await drain(5_000);
  const job = q.one('SELECT status, last_error FROM jobs WHERE type = ? ORDER BY id DESC LIMIT 1', type);
  assert.equal(job.status, 'done', job.last_error);
}

test('un membre reprend des nouvelles, une seule fois et pas trop tôt', async () => {
  remember(user, lea.id, 'Passe un entretien lundi.');
  assert.equal(dueCheckin(user), undefined, 'un souvenir tout frais n’est pas relancé');
  q.run('UPDATE persona_memories SET created_at = ?', now(-2 * 24 * 3600_000));
  const due = dueCheckin(user);
  assert.ok(due);

  await run('persona_checkin', { memoryId: due.id });
  const post = q.one('SELECT content FROM posts WHERE persona_id = ? ORDER BY id DESC LIMIT 1', lea.id);
  assert.match(post.content, /@alix/i);
  assert.equal(dueCheckin(user), undefined);
});

test('la mémoire est bornée et ne garde pas de doublon', () => {
  assert.equal(remember(user, tom.id, 'Aime le café.'), true);
  assert.equal(remember(user, tom.id, 'aime le cafe.'), false);
  for (let i = 0; i < MAX_PER_PAIR + 5; i++) remember(user, tom.id, `Fait numéro ${i}`);
  assert.equal(q.one('SELECT COUNT(*) AS n FROM persona_memories WHERE persona_id = ?', tom.id).n, MAX_PER_PAIR);
});

test('les posts spontanés font naître puis avancer une affaire en cours', async () => {
  for (let i = 0; i < 80 && !q.one('SELECT life FROM personas WHERE id = ?', lea.id).life; i++) await run('persona_post', { personaId: lea.id });
  const { life, life_at } = q.one('SELECT life, life_at FROM personas WHERE id = ?', lea.id);
  assert.ok(life && life_at);
});

test('les échanges font évoluer le lien entre deux membres', () => {
  const start = linkBetween(lea.id, tom.id).affinity;
  bond(tom.id, lea.id, -100, 'les pâtes');
  assert.ok(linkBetween(lea.id, tom.id).affinity < start);
  assert.match(bondLine(lea.id, tom.id, 'tom'), /frotte.*les pâtes/);
  assert.equal(linksOf(lea.id)[0].handle, 'tom');
  bond(lea.id, tom.id, 500);
  assert.equal(linkBetween(lea.id, tom.id).affinity, 100);
});
