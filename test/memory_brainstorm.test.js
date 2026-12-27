// Mémoire des membres, liens entre eux et atelier, de bout en bout en mode démo (sans clé).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-mem-'));
const port = 4300 + Math.floor(Math.random() * 90);
const base = `http://127.0.0.1:${port}/api`;
let server;
let logs = '';

function client() {
  let cookie = '';
  return async (method, p, body) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'content-type': 'application/json', 'x-solocial': '1', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

/** Attend qu'une condition devienne vraie, en signalant sa présence pour que les jobs tournent. */
async function until(call, fn, ms = 90_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await call('POST', '/presence', {});
    await new Promise((r) => setTimeout(r, 700));
  }
  assert.fail(`Délai dépassé\n${logs.slice(-2000)}`);
}

before(async () => {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, APP_SECRET: 'test-secret' },
  });
  server.stdout.on('data', (d) => (logs += d));
  server.stderr.on('data', (d) => (logs += d));
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${base}/about`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Le serveur n'a pas démarré :\n${logs}`);
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise((r) => server.once('exit', r));
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const signUp = async (call, name) => {
  const r = await call('POST', '/auth/register', { email: `${name}@example.com`, name, password: 'motdepasse1' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const key = await call('POST', '/settings/ai/keys', { provider: 'demo' });
  assert.ok(key.status < 300, JSON.stringify(key.data));
};

test('atelier : la séance va jusqu’à la synthèse, se relance, et reste privée', async () => {
  const me = client();
  await signUp(me, 'atelier');
  assert.equal((await me('POST', '/brainstorms', { format: 'inconnu', topic: 'Un sujet assez long' })).status, 400);
  assert.equal((await me('POST', '/brainstorms', { topic: 'court' })).status, 400);

  const created = await me('POST', '/brainstorms', { format: 'proces', topic: 'Faut-il passer à la semaine de quatre jours ?', seats: 3 });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const { id } = created.data.session;
  assert.equal(created.data.session.seats.length, 3);

  const done = await until(me, async () => {
    const s = (await me('GET', `/brainstorms/${id}`)).data.session;
    return s.status === 'done' && s;
  });
  assert.equal(done.turns.length, 3 * 2);
  assert.equal(done.synthesis.sections.length, 3);

  const said = await me('POST', `/brainstorms/${id}/say`, { content: 'Précision : nous sommes douze.' });
  assert.equal(said.data.session.status, 'running');
  assert.equal(said.data.session.rounds, 3);
  assert.equal(said.data.session.synthesis, null);
  assert.equal((await me('POST', `/brainstorms/${id}/stop`)).data.session.status, 'stopped');
  assert.equal((await me('POST', `/brainstorms/${id}/more`)).status, 400);
  const resumedBySay = await me('POST', `/brainstorms/${id}/say`, { content: 'On reprend sans sauter de tour.' });
  assert.equal(resumedBySay.data.session.status, 'running');
  assert.equal(resumedBySay.data.session.round, 3);
  assert.equal(resumedBySay.data.session.rounds, 3);

  const other = client();
  await signUp(other, 'curieux');
  assert.equal((await other('GET', `/brainstorms/${id}`)).status, 404);
  assert.deepEqual((await other('GET', '/brainstorms')).data.sessions, []);

  assert.equal((await me('DELETE', `/brainstorms/${id}`)).status, 200);
  assert.equal((await me('GET', `/brainstorms/${id}`)).status, 404);
});

test('mémoire : un membre retient, la personne lit, corrige, efface et coupe', async () => {
  const me = client();
  await signUp(me, 'memoire');
  const post = await me('POST', '/posts', { content: 'Je passe un entretien lundi pour un poste de fleuriste.' });
  assert.equal(post.status, 201);

  const db = new DatabaseSync(path.join(dataDir, 'solocial.db'), { readOnly: true });
  const row = await until(me, () =>
    db.prepare("SELECT pe.handle, m.fact FROM persona_memories m JOIN personas pe ON pe.id = m.persona_id JOIN users u ON u.id = m.user_id WHERE u.username = 'memoire' LIMIT 1").get()
  );
  db.close();
  assert.match(row.fact, /entretien/);

  const profile = (await me('GET', `/personas/${row.handle}`)).data.persona;
  assert.equal(profile.memoryEnabled, true);
  assert.equal(profile.memories.length, 1);
  const [m] = profile.memories;
  assert.equal((await me('PATCH', `/memories/${m.id}`, { fact: 'Cherche un poste de fleuriste.' })).data.memory.fact, 'Cherche un poste de fleuriste.');

  const other = client();
  await signUp(other, 'intrus');
  assert.equal((await other('DELETE', `/memories/${m.id}`)).status, 404);

  const added = await me('POST', `/personas/${profile.id}/memories`, { fact: 'Adore les pivoines.' });
  assert.equal(added.data.memories.length, 2);
  assert.ok((await me('GET', '/settings/export')).data.memories.length >= 2);
  assert.equal((await me('DELETE', `/memories/${m.id}`)).status, 200);

  assert.equal((await me('PUT', '/memory', { enabled: false })).data.enabled, false);
  const off = (await me('GET', `/personas/${row.handle}`)).data.persona;
  assert.equal(off.memoryEnabled, false);
  assert.deepEqual(off.memories, []);
  assert.equal((await me('POST', `/personas/${profile.id}/memories`, { fact: 'Ne doit pas être retenu.' })).status, 400);
});
