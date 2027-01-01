// Réglages : profil, apparence, photo, verbosité et mot de passe. Bornes, droits, et rien d'écrit après un refus.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-settings-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';

const { q, db } = await import('../src/db/index.js');
const { loadUser, requireAuth, requireJson } = await import('../src/lib/auth.js');
const { router: auth } = await import('../src/routes/auth.js');
const { router: settings } = await import('../src/routes/settings.js');
const { createPersona } = await import('../src/services/personas.js');

let server;
let base;
before(async () => {
  const app = express();
  app.use(express.json(), requireJson, loadUser);
  app.use('/auth', auth);
  app.use(requireAuth);
  app.use('/settings', settings);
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
async function register(name) {
  const call = client();
  const r = await call('POST', '/auth/register', { email: `${name}@example.com`, name, password: 'motdepasse1' });
  assert.equal(r.status, 201);
  const row = () => q.one('SELECT * FROM users WHERE email = ?', `${name}@example.com`);
  return { call, row, id: row().id };
}

test('profil : champs nettoyés, mise à jour partielle, et rien d’écrit quand une valeur est refusée', async () => {
  const { call, row } = await register('paula');
  const ok = await call('PUT', '/settings/profile', { name: '  Paula P.  ', bio: ' Vélo et café ', language: 'en', activityLevel: 1 });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.name, 'Paula P.');
  assert.equal(ok.data.user.bio, 'Vélo et café');
  assert.equal(ok.data.user.language, 'en');
  assert.equal(ok.data.user.activityLevel, 1);

  // Un seul champ envoyé : les autres restent.
  const partial = await call('PUT', '/settings/profile', { bio: '' });
  assert.equal(partial.data.user.bio, '');
  assert.equal(partial.data.user.name, 'Paula P.');
  assert.equal(partial.data.user.activityLevel, 1);
  // Langue inconnue : l'ancienne est gardée.
  assert.equal((await call('PUT', '/settings/profile', { language: 'xx' })).data.user.language, 'en');

  const avant = row();
  for (const bad of [
    { name: '   ' },
    { name: 'x'.repeat(41) },
    { bio: 'x'.repeat(201) },
    { echoLevel: 101 },
    { echoLevel: -6 },
    { echoLevel: 'fort' },
    { activityLevel: 4 },
    { activityLevel: 1.5 },
    { echoSelf: 200 },
    { allowHostile: 'oui' },
  ]) {
    const r = await call('PUT', '/settings/profile', { name: 'Intrus', bio: 'intrus', ...bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.ok(r.data.error);
  }
  const apres = row();
  for (const k of ['display_name', 'bio', 'echo_level', 'echo_self', 'activity_level', 'language', 'allow_hostile']) assert.equal(apres[k], avant[k], k);
});

test('profil : déplacer le curseur d’écho retire le niveau des membres de sa bulle seulement', async () => {
  const a = await register('ugo');
  const b = await register('vera');
  for (const u of [a, b]) for (const name of ['Un Membre', 'Deux Membre', 'Trois Membre']) createPersona(u.id, { name, interests: 'velo' });
  // Valeur hors de portée du tirage : on voit à coup sûr quelles lignes ont été retirées au sort.
  q.run('UPDATE personas SET echo_level = 999');
  const levels = (id) => q.all('SELECT echo_level FROM personas WHERE user_id = ? AND official = 0', id).map((p) => p.echo_level);

  await a.call('PUT', '/settings/profile', { bio: 'sans toucher au curseur' });
  assert.deepEqual(levels(a.id), [999, 999, 999], 'sans changement, aucun tirage');

  assert.equal((await a.call('PUT', '/settings/profile', { echoLevel: 20 })).data.user.echoLevel, 20);
  assert.equal(levels(a.id).length, 3);
  assert.ok(levels(a.id).every((v) => v >= -5 && v <= 100));
  assert.deepEqual(levels(b.id), [999, 999, 999], 'la bulle voisine ne bouge pas');
});

test('apparence : couleurs en minuscules, clés inconnues ignorées, valeurs refusées sans effet', async () => {
  const { call, row } = await register('theo');
  const r = await call('PUT', '/settings/appearance', {
    theme: 'prune',
    mode: 'dark',
    accent: '#AABBCC',
    colors: { light: { brume: '#FFFFFF', encre: '' }, dark: { lien: '#00FF00', inconnue: 'url(x)' }, sepia: { brume: '#111111' } },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.user.appearance, { theme: 'prune', mode: 'dark', accent: '#aabbcc', colors: { light: { brume: '#ffffff' }, dark: { lien: '#00ff00' } } });

  const avant = row().appearance;
  for (const bad of [{ theme: 'neon' }, { mode: 'nuit' }, { accent: 'rouge' }, { accent: '#fff' }, { accent: '#aabbcc;}' }, { colors: { dark: { papier: 'red;}' } } }]) {
    assert.equal((await call('PUT', '/settings/appearance', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(row().appearance, avant);

  // Corps vide : retour aux valeurs d'origine.
  assert.deepEqual((await call('PUT', '/settings/appearance', {})).data.user.appearance, { theme: 'bulle', mode: 'auto', accent: null, colors: {} });
});

test('photo de profil : un type non accepté est refusé, et les envois sont limités par personne', async () => {
  const a = await register('remi');
  const b = await register('sara');
  for (let i = 0; i < 20; i++) assert.equal((await a.call('PUT', '/settings/avatar', { pas: 'une image' })).status, 415);
  assert.equal((await a.call('PUT', '/settings/avatar', { pas: 'une image' })).status, 429);
  assert.equal((await b.call('PUT', '/settings/avatar', { pas: 'une image' })).status, 415, 'la limite d’une personne ne touche pas les autres');
  assert.equal(a.row().avatar_file, null);
  // Retirer une photo qu'on n'a pas ne casse rien.
  const cleared = await a.call('DELETE', '/settings/avatar');
  assert.equal(cleared.status, 200);
  assert.ok(!cleared.data.user.avatar);
});

test('verbosité : les réglages s’ajoutent aux précédents, et un réglage inconnu n’écrit rien', async () => {
  const { call, row } = await register('nils');
  const first = await call('PUT', '/settings/activity', { level: 2, verbosity: { posts: 0 } });
  assert.equal(first.data.level, 2);
  assert.equal(first.data.prefs.posts, 0);
  const second = await call('PUT', '/settings/activity', { verbosity: { length: 2 } });
  assert.equal(second.data.level, 2, 'niveau gardé');
  assert.equal(second.data.prefs.posts, 0, 'réglage précédent gardé');
  assert.equal(second.data.prefs.length, 2);

  const avant = row().verbosity;
  for (const verbosity of [{ inconnu: 1 }, { length: 3 }, { posts: -1 }, { posts: 1, replies: 'x' }, [], null]) {
    assert.equal((await call('PUT', '/settings/activity', { level: 0, verbosity })).status, 400, JSON.stringify(verbosity));
  }
  assert.equal(row().verbosity, avant);
  assert.equal(row().activity_level, 2);
});

test('mot de passe : bornes de longueur et limite d’essais, même avec le bon mot de passe ensuite', async () => {
  const { call, row } = await register('lina');
  const avant = row().password_hash;
  assert.equal((await call('PUT', '/settings/password', { current: 'motdepasse1', password: 'x'.repeat(257) })).status, 400);
  for (let i = 0; i < 4; i++) assert.equal((await call('PUT', '/settings/password', { current: `essai-${i}`, password: 'nouveau-mdp-2' })).status, 403);
  assert.equal((await call('PUT', '/settings/password', { current: 'motdepasse1', password: 'nouveau-mdp-2' })).status, 429);
  assert.equal(row().password_hash, avant);
});
