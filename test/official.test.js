import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-official-'));
const port = 4350 + Math.floor(Math.random() * 90);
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
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
}

before(async () => {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, APP_SECRET: 'test-secret-official-0123456789abcdef' },
  });
  server.stdout.on('data', (d) => (logs += d));
  server.stderr.on('data', (d) => (logs += d));
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${base}/about`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Le serveur n'a pas démarré :\n${logs}`);
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise((r) => server.once('exit', r));
  }
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {}
});

test('compte officiel @solocial : création, changelog, protection et suivi', async () => {
  const host = client();
  const reg = await host('POST', '/auth/register', { email: 'off@example.com', name: 'Hôte', password: 'motdepasse-long' });
  assert.equal(reg.status, 201);
  // Le compte officiel ne compte pas dans les personas IA.
  assert.equal(reg.json.counts.personas, 0);

  // GET /personas sépare official de personas.
  const list = await host('GET', '/personas');
  assert.equal(list.status, 200);
  assert.equal(list.json.personas.length, 0);
  assert.ok(list.json.official);
  assert.equal(list.json.official.handle, 'solocial');
  assert.equal(list.json.official.official, true);

  // La dernière version du changelog est déjà publiée dans le fil (0 jeton).
  const feed = await host('GET', '/posts');
  assert.equal(feed.status, 200);
  assert.equal(feed.json.posts.length, 1);
  assert.equal(feed.json.posts[0].author.handle, 'solocial');
  assert.equal(feed.json.posts[0].author.official, true);

  // Profil de @solocial accessible.
  const prof = await host('GET', '/personas/solocial');
  assert.equal(prof.status, 200);
  assert.equal(prof.json.persona.official, true);
  assert.equal(prof.json.posts.length, 1);

  const offId = list.json.official.id;
  // Impossible de modifier le portrait, régler une relation ou exclure @solocial.
  assert.equal((await host('PATCH', `/personas/${offId}`, { name: 'Autre' })).status, 400);
  assert.equal((await host('PUT', `/personas/${offId}/relation`, { echo: 90 })).status, 400);
  assert.equal((await host('DELETE', `/personas/${offId}`)).status, 400);

  // Mais on peut ne plus le suivre (ses posts quittent le fil), puis le suivre à nouveau.
  assert.equal((await host('PATCH', `/personas/${offId}`, { followed: false })).status, 200);
  assert.equal((await host('GET', '/posts')).json.posts.length, 0);
  assert.equal((await host('PATCH', `/personas/${offId}`, { followed: true })).status, 200);
  assert.equal((await host('GET', '/posts')).json.posts.length, 1);

  // Et l'hôte peut le mettre en sourdine / le réactiver.
  const muted = await host('PATCH', `/personas/${offId}`, { muted: true });
  assert.equal(muted.status, 200);
  assert.equal(muted.json.persona.muted, true);
  assert.equal((await host('GET', '/posts')).json.posts.length, 0);
  assert.equal((await host('PATCH', `/personas/${offId}`, { muted: false })).status, 200);
  assert.equal((await host('GET', '/posts')).json.posts.length, 1);

  // Accueil d'un nouveau persona créé à la main.
  // L'annonce de version reste en tête du fil, dans les deux ordres, même après des posts plus récents.
  assert.equal((await host('POST', '/posts', { content: 'Plus récent que l’annonce', noAi: true })).status, 201);
  for (const url of ['/posts', '/posts?mode=pourtoi']) {
    const { posts } = (await host('GET', url)).json;
    assert.equal(posts[0].pinned, true);
    assert.equal(posts[0].author.handle, 'solocial');
    assert.equal(posts.filter((p) => p.id === posts[0].id).length, 1);
  }

  // Une fois vue, elle reprend sa place de post ordinaire, sous les plus récents.
  const pinned = (await host('GET', '/posts')).json.posts[0];
  assert.equal((await host('POST', `/posts/${pinned.id}/seen`, {})).status, 200);
  const after = (await host('GET', '/posts')).json.posts;
  assert.equal(after[0].author.handle !== 'solocial', true);
  assert.ok(after.some((p) => p.id === pinned.id && !p.pinned));

  const createdP = await host('POST', '/personas', { name: 'Claire Test', interests: 'astro, vélo' });
  assert.equal(createdP.status, 201);
  const postsAfterP = (await host('GET', '/posts')).json.posts;
  assert.ok(postsAfterP.some((p) => p.author.handle === 'solocial' && p.content.includes('@claire_test') && p.content.includes('astro')));

  // Accueil d'un proche qui rejoint la bulle via une invitation.
  const inv = await host('POST', '/bubble/invites', {});
  assert.equal(inv.status, 201);
  const proche = client();
  const regProche = await proche('POST', '/auth/register', { email: 'proche@example.com', name: 'Camille', password: 'motdepasse-long', invite: inv.json.token });
  assert.equal(regProche.status, 201);
  const postsAfterH = (await host('GET', '/posts')).json.posts;
  assert.ok(postsAfterH.some((p) => p.author.handle === 'solocial' && p.content.includes(`@${regProche.json.user.handle}`)));
});

test('service officiel : idempotence, intervalle des astuces « Saviez-vous que… » et sourdine', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-off-unit-'));
  process.env.DATA_DIR = tmp;
  const { q } = await import('../src/db/index.js');
  const { ensureOfficialPersona, syncOfficialChangelog, maybePostOfficialTip } = await import('../src/services/official.js');
  const { CHANGELOG, TIPS } = await import('../src/catalog/official.js');

  try {
    const u = q.run(
      "INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES ('u@example.com', 'u', 'U', 'h', 'seed')"
    );
    const uid = u.lastInsertRowid;
    q.run('UPDATE users SET bubble_id = ? WHERE id = ?', uid, uid);

    const p1 = ensureOfficialPersona(uid);
    const p2 = ensureOfficialPersona(uid);
    assert.equal(p1.id, p2.id);
    assert.equal(p1.official, 1);

    // Premier sync : ne publie que la dernière version du changelog, marque les précédentes comme vues.
    const created = syncOfficialChangelog(uid, { emit: false });
    assert.equal(created.length, 1);
    assert.deepEqual(syncOfficialChangelog(uid, { emit: false }), []);
    assert.equal(q.all("SELECT key FROM official_posts WHERE user_id = ? AND key LIKE 'changelog:%'", uid).length, CHANGELOG.length);

    // Trop tôt pour une astuce (cooldown après le changelog).
    assert.equal(maybePostOfficialTip(uid, { nowMs: Date.now(), emit: false }), null);

    // Une fois le délai passé, une astuce est publiée.
    const future = Date.now() + 5 * 3600_000;
    const tip1 = maybePostOfficialTip(uid, { nowMs: future, minCooldownMs: 4 * 3600_000, minIntervalMs: 48 * 3600_000, emit: false });
    assert.ok(tip1);
    // Pas deux astuces de suite avant l'intervalle de 48h.
    assert.equal(maybePostOfficialTip(uid, { nowMs: future + 3600_000, emit: false }), null);

    // Si on avance au-delà de l'intervalle, la deuxième astuce arrive (différente de la première).
    const tip2 = maybePostOfficialTip(uid, { nowMs: future + 49 * 3600_000, emit: false });
    assert.ok(tip2);
    assert.notEqual(tip1, tip2);
    assert.equal(q.all("SELECT key FROM official_posts WHERE user_id = ? AND key LIKE 'tip:%'", uid).length, 2);
    assert.ok(TIPS.length >= 2);

    // Une annonce publiée avec un ancien texte prend le nouveau.
    const { createHash } = await import('node:crypto');
    const { rewordAnnouncements } = await import('../src/services/official.js');
    const last = CHANGELOG.at(-1);
    const was = last.was;
    last.was = createHash('sha256').update('ancien texte').digest('hex').slice(0, 16);
    q.run('UPDATE posts SET content = ? WHERE id = ?', 'ancien texte', created[0]);
    rewordAnnouncements();
    last.was = was;
    assert.equal(q.one('SELECT content FROM posts WHERE id = ?', created[0]).content, last.content);

    // En sourdine : aucune astuce publiée.
    q.run('UPDATE personas SET muted = 1 WHERE id = ?', p1.id);
    assert.equal(maybePostOfficialTip(uid, { nowMs: future + 100 * 3600_000, emit: false }), null);

    // Le compte officiel est exclu de la répartition des moteurs et de leur comptage.
    const { publicKeys, leastLoadedKey, rebalance } = await import('../src/services/settings.js');
    const k1 = q.run("INSERT INTO ai_keys (user_id, provider, model, is_default) VALUES (?, 'demo', 'demo', 1)", uid).lastInsertRowid;
    const k2 = q.run("INSERT INTO ai_keys (user_id, provider, model, is_default) VALUES (?, 'demo', 'demo', 0)", uid).lastInsertRowid;
    // Même si @solocial avait déjà un moteur affecté en base, il est ignoré et détaché au rééquilibrage.
    q.run('UPDATE personas SET ai_key_id = ? WHERE id = ?', k1, p1.id);
    const pRegular = q.run(
      `INSERT INTO personas (user_id, handle, display_name, avatar_seed, archetype, ai_key_id, official)
       VALUES (?, 'regulier', 'Régulier', 's', 'curieux', ?, 0)`,
      uid,
      k2
    ).lastInsertRowid;
    assert.equal(publicKeys(uid).find((k) => k.isDefault).personas, 0);
    assert.equal(leastLoadedKey(uid), k1);
    rebalance(uid);
    assert.equal(q.one('SELECT ai_key_id FROM personas WHERE id = ?', p1.id).ai_key_id, null);
    assert.ok([k1, k2].includes(q.one('SELECT ai_key_id FROM personas WHERE id = ?', pRegular).ai_key_id));
    assert.equal(publicKeys(uid).reduce((n, k) => n + k.personas, 0), 1);
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {}
  }
});
