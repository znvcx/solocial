// Notifications par e-mail : choix de chaque personne, double confirmation, file d'envoi, regroupement,
// résumé quotidien, désinscription et reprise après une panne.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

// Faux Mailgun : garde chaque message reçu.
const sent = [];
let reply = { status: 200, body: { id: '<x>', message: 'Queued' } };
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const form = Object.fromEntries(new URLSearchParams(raw));
    if (reply.status === 200) sent.push(form);
    res.writeHead(reply.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply.body));
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-notify-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir-du-tout';
process.env.MAILGUN_BASE_URL = `http://127.0.0.1:${fake.address().port}`;

const { q, db } = await import('../src/db/index.js');
const { validateConfigPatch, updateConfig } = await import('../src/services/appConfig.js');
const updateSettings = (patch) => updateConfig(validateConfigPatch(patch).values);
const N = await import('../src/services/mail-notify.js');

const server = await new Promise((resolve) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = req.headers['x-test-user'] ? q.one('SELECT * FROM users WHERE id = ?', Number(req.headers['x-test-user'])) : undefined;
    next();
  });
  app.use('/api/mail', N.mailPublicRouter);
  app.use('/api/me/mail', (req, res, next) => (req.user ? next() : res.status(401).end()), N.mailMeRouter);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;

after(() => {
  server.close();
  fake.close();
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const PUBLIC = 'https://bulle.exemple.fr/app';
const addUser = (name) => Number(q.run('INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES (?, ?, ?, ?, ?)', `${name}@test.fr`, name, name, 'x', `seed-${name}`).lastInsertRowid);
const as = (id) => ({ 'x-test-user': String(id), 'content-type': 'application/json' });
const get = (p, id) => fetch(`${base}${p}`, { headers: id ? as(id) : {} });
const put = (p, id, body) => fetch(`${base}${p}`, { method: 'PUT', headers: as(id), body: JSON.stringify(body) });
/** Un lien de l'e-mail pointe vers l'adresse publique : on le rejoue sur le serveur de test. */
const local = (url) => url.replace(`${PUBLIC}`, base);
const linkIn = (text, part) => text.split(/\s+/).find((w) => w.includes(part));
const confirm = async (userId, mode) => {
  const before = sent.length;
  const r = await (await put('/api/me/mail', userId, { mode })).json();
  assert.equal(r.pending, true);
  const url = linkIn(sent[before].text, '/api/mail/confirm');
  assert.equal((await fetch(local(url))).status, 200);
};

test('sans Mailgun ni adresse publique, rien n’est mis en file et le choix est refusé', async () => {
  const id = addUser('inactif');
  assert.equal(N.mailAvailable(), false);
  assert.equal(N.queueMail(id, { key: 'a', title: 'Titre' }), false);
  assert.equal((await put('/api/me/mail', id, { mode: 'instant' })).status, 400);
  const state = await (await get('/api/me/mail', id)).json();
  assert.deepEqual({ available: state.available, mode: state.mode }, { available: false, mode: 'off' });
  updateSettings({ 'mail.mailgunDomain': 'mg.exemple.fr', 'mail.mailgunApiKey': 'key-test-1', 'mail.enabled': true, 'mail.digestHour': 8 }, null);
  assert.equal(N.mailAvailable(), false, 'il manque encore l’adresse publique');
  updateSettings({ 'mail.publicUrl': PUBLIC }, null);
  assert.equal(N.mailAvailable(), true);
});

test('double confirmation : le mode ne change qu’au clic sur le lien, et un lien trafiqué est refusé', async () => {
  const id = addUser('lea');
  assert.equal(N.queueMail(id, { key: 'k0', title: 'Avant' }), false, 'rien ne part sans demande');
  const r = await (await put('/api/me/mail', id, { mode: 'instant' })).json();
  assert.equal(r.pending, true);
  assert.equal(r.mode, 'off');
  const mail = sent.at(-1);
  assert.equal(mail.to, 'lea@test.fr');
  const url = linkIn(mail.text, '/api/mail/confirm');
  assert.ok(url.startsWith(`${PUBLIC}/api/mail/confirm?u=${id}&m=instant&e=`));
  assert.equal(N.queueMail(id, { key: 'k1', title: 'Pas encore' }), false);

  assert.equal((await fetch(local(url).replace('m=instant', 'm=daily'))).status, 400, 'le mode fait partie du jeton');
  assert.equal((await fetch(local(url).replace(/t=.*/, 't=faux'))).status, 400);
  assert.equal((await fetch(local(url))).status, 200);
  assert.equal((await (await get('/api/me/mail', id)).json()).mode, 'instant');
  // Une fois l’adresse confirmée, changer de mode ne redemande rien.
  const again = await (await put('/api/me/mail', id, { mode: 'daily' })).json();
  assert.deepEqual({ mode: again.mode, pending: again.pending }, { mode: 'daily', pending: false });
  await put('/api/me/mail', id, { mode: 'instant' });
});

test('un lien de confirmation expire et ne réactive rien après une désinscription', async (t) => {
  const id = addUser('zoe');
  await put('/api/me/mail', id, { mode: 'instant' });
  const url = local(linkIn(sent.at(-1).text, '/api/mail/confirm'));
  assert.equal((await fetch(url.replace(/e=\d+/, 'e=9999999999999'))).status, 400, 'l’échéance est signée');

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 49 * 3600_000 });
  assert.equal((await fetch(url)).status, 400, 'lien expiré');
  t.mock.timers.reset();

  assert.equal((await fetch(url)).status, 200);
  assert.equal((await fetch(url)).status, 200, 'un second clic reste accepté');
  assert.equal((await fetch(local(N.unsubscribeUrl(id)))).status, 200);
  assert.equal((await fetch(url)).status, 400);
  assert.equal(N.getMailPrefs(id).mode, 'off');

  // Désinscription avant même d'avoir cliqué : le lien en attente ne vaut plus rien.
  const other = addUser('noa');
  await put('/api/me/mail', other, { mode: 'daily' });
  const pending = local(linkIn(sent.at(-1).text, '/api/mail/confirm'));
  await fetch(local(N.unsubscribeUrl(other)));
  assert.equal((await fetch(pending)).status, 400);
  assert.equal(N.getMailPrefs(other).mode, 'off');

  // Deux « off » dans la même milliseconde : le lien émis entre les deux est tout de même invalidé.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const same = addUser('lou');
  await put('/api/me/mail', same, { mode: 'off' });
  await put('/api/me/mail', same, { mode: 'daily' });
  const between = local(linkIn(sent.at(-1).text, '/api/mail/confirm'));
  await fetch(local(N.unsubscribeUrl(same)));
  assert.equal((await fetch(between)).status, 400);
  assert.equal(N.getMailPrefs(same).mode, 'off');
});

test('envoi immédiat : regroupé, avec liens absolus et désinscription, sans doublon', async () => {
  const id = addUser('max');
  await confirm(id, 'instant');
  assert.equal(N.queueMail(id, { key: 'price:1', title: '« Hades » passe à 5,00 $', link: '#/j/12' }), true);
  assert.equal(N.queueMail(id, { key: 'out:2', title: '« Celeste » est sorti.', link: '#/j/13' }), true);
  const before = sent.length;
  const at = new Date(Date.now() + 3600_000);
  assert.equal(await N.flushMail({ at }), 1, 'un seul message pour les deux alertes');
  const m = sent[before];
  assert.match(m.subject, /^2 nouveautés sur /);
  assert.ok(m.text.includes(`${PUBLIC}/#/j/12`) && m.text.includes(`${PUBLIC}/#/j/13`));
  assert.ok(m.html.includes('Hades'));
  assert.ok(m['h:List-Unsubscribe'].startsWith(`<${PUBLIC}/api/mail/unsubscribe?u=${id}&t=`));

  // La même alerte n’est jamais renvoyée.
  N.queueMail(id, { key: 'price:1', title: '« Hades » passe à 5,00 $' });
  assert.equal(await N.flushMail({ at: new Date(Date.now() + 2 * 3600_000) }), 0);

  // Une alerte seule : son texte devient l’objet.
  N.queueMail(id, { key: 'out:3', title: '« Hollow Knight » est sorti.' });
  const n = sent.length;
  assert.equal(await N.flushMail({ at: new Date(Date.now() + 3 * 3600_000) }), 1);
  assert.equal(sent[n].subject, '« Hollow Knight » est sorti.');
});

test('envoi immédiat : deux passages rapprochés ne produisent pas deux messages', async () => {
  const id = addUser('vif');
  await confirm(id, 'instant');
  N.queueMail(id, { key: 'a', title: 'Un' });
  const first = await N.flushMail({ at: new Date(Date.now() + 10 * 60_000) });
  N.queueMail(id, { key: 'b', title: 'Deux' });
  assert.equal(first, 1);
  assert.equal(await N.flushMail({ at: new Date(Date.now() + 10 * 60_000 + 30_000) }), 0, 'trop tôt : on regroupe');
  assert.equal(await N.flushMail({ at: new Date(Date.now() + 30 * 60_000) }), 1);
});

test('résumé quotidien : après l’heure choisie, une fois par jour', async () => {
  const id = addUser('rose');
  await confirm(id, 'daily');
  N.queueMail(id, { key: 'd1', title: 'Matin' });
  const day = (h) => new Date(2031, 0, 5, h, 0);
  assert.equal(await N.flushMail({ at: day(3) }), 0, 'avant 8 h');
  const n = sent.length;
  assert.equal(await N.flushMail({ at: day(9) }), 1);
  assert.equal(sent[n].to, 'rose@test.fr');
  N.queueMail(id, { key: 'd2', title: 'Après-midi' });
  assert.equal(await N.flushMail({ at: day(15) }), 0, 'déjà reçu aujourd’hui');
  assert.equal(await N.flushMail({ at: new Date(2031, 0, 6, 9, 0) }), 1, 'le lendemain');
});

test('résumé hebdomadaire : après l’heure choisie, une fois par semaine', async () => {
  const id = addUser('paul');
  await confirm(id, 'weekly');
  N.queueMail(id, { key: 'w1', title: 'Semaine 1' });
  assert.equal(await N.flushMail({ at: new Date(2031, 1, 1, 3, 0) }), 0, 'avant 8 h');
  const n = sent.length;
  assert.equal(await N.flushMail({ at: new Date(2031, 1, 1, 9, 0) }), 1);
  assert.equal(sent[n].to, 'paul@test.fr');
  N.queueMail(id, { key: 'w2', title: 'Semaine 1 bis' });
  assert.equal(await N.flushMail({ at: new Date(2031, 1, 7, 9, 0) }), 0, 'six jours après : trop tôt');
  assert.equal(await N.flushMail({ at: new Date(2031, 1, 8, 8, 0) }), 1, 'la semaine suivante, avec un peu de marge');
});

test('résumé mensuel : après l’heure choisie, une fois par mois, sans perte avant envoi', async () => {
  const id = addUser('lena');
  await confirm(id, 'monthly');
  N.queueMail(id, { key: 'm1', title: 'Mois 1' });
  assert.equal(await N.flushMail({ at: new Date(2031, 2, 1, 3, 0) }), 0, 'avant 8 h');
  const n = sent.length;
  assert.equal(await N.flushMail({ at: new Date(2031, 2, 1, 9, 0) }), 1);
  assert.equal(sent[n].to, 'lena@test.fr');
  N.queueMail(id, { key: 'm2', title: 'Mois 2' });
  // Un message resté d'un résumé trop plein dépasse 45 jours : il doit rester en file jusqu'au suivant.
  q.run("UPDATE mail_outbox SET created_at = datetime('now', '-60 days') WHERE user_id = ? AND key = 'm2'", id);
  assert.equal(await N.flushMail({ at: new Date(2031, 2, 20, 9, 0) }), 0, 'moins d’un mois');
  assert.ok(q.one("SELECT 1 FROM mail_outbox WHERE user_id = ? AND key = 'm2' AND sent_at IS NULL", id), 'toujours en attente après 60 jours');
  assert.equal(await N.flushMail({ at: new Date(2031, 2, 31, 9, 0) }), 0, 'la veille de l’échéance');
  assert.equal(await N.flushMail({ at: new Date(2031, 3, 1, 8, 0) }), 1, 'le mois suivant, avec un peu de marge');

  // Fin de mois : après le 31 janvier, l’échéance tombe le dernier jour de février.
  q.run('UPDATE mail_prefs SET last_sent_at = ? WHERE user_id = ?', new Date(2033, 0, 31, 9, 0).toISOString(), id);
  N.queueMail(id, { key: 'm3', title: 'Mois 3' });
  assert.equal(await N.flushMail({ at: new Date(2033, 1, 27, 9, 0) }), 0, 'avant la fin de février');
  assert.equal(await N.flushMail({ at: new Date(2033, 1, 28, 9, 0) }), 1, 'le dernier jour de février');
});

test('désinscription : un clic, plus rien ne part, et ce qui attendait est jeté', async () => {
  const id = addUser('ugo');
  await confirm(id, 'instant');
  N.queueMail(id, { key: 'u1', title: 'Premier message' });
  await N.flushMail({ at: new Date(Date.now() + 99 * 3600_000) });
  const url = linkIn(sent.at(-1).text, '/api/mail/unsubscribe');
  assert.ok(url, 'chaque message porte son lien de désinscription');

  N.queueMail(id, { key: 'u2', title: 'En attente' });
  assert.equal((await fetch(local(url).replace(/t=.*/, 't=faux'))).status, 400);
  assert.equal((await get('/api/me/mail', id).then((r) => r.json())).mode, 'instant', 'un faux lien ne change rien');
  assert.equal((await fetch(local(url))).status, 200);
  assert.equal((await get('/api/me/mail', id).then((r) => r.json())).mode, 'off');

  const n = sent.length;
  assert.equal(await N.flushMail({ at: new Date(Date.now() + 120 * 3600_000) }), 0);
  assert.equal(sent.length, n, 'ce qui attendait ne part pas');
  assert.equal(N.queueMail(id, { key: 'u3', title: 'Après' }), false);
});

test('changer d’adresse coupe les envois', async () => {
  const id = addUser('eva');
  await confirm(id, 'instant');
  q.run('UPDATE users SET email = ? WHERE id = ?', 'eva-nouvelle@test.fr', id);
  assert.equal(N.queueMail(id, { key: 'e1', title: 'Ancienne adresse' }), false, 'l’adresse n’est plus confirmée');
  assert.equal((await (await get('/api/me/mail', id)).json()).mode, 'off');
});

test('une panne de Mailgun ne perd rien : réessai au passage suivant, abandon après cinq échecs', async () => {
  const id = addUser('tim');
  await confirm(id, 'instant');
  N.queueMail(id, { key: 'p1', title: 'À renvoyer' });
  reply = { status: 500, body: { message: 'boom' } };
  const n = sent.length;
  assert.equal(await N.flushMail({ at: new Date(Date.now() + 300 * 3600_000) }), 0);
  assert.equal(q.one('SELECT tries FROM mail_outbox WHERE user_id = ? AND key = ?', id, 'p1').tries, 1);
  // Le passage de la minute suivante n’use pas un nouvel essai.
  assert.equal(await N.flushMail({ at: new Date(Date.now() + 300 * 3600_000 + 60_000) }), 0);
  assert.equal(q.one('SELECT tries FROM mail_outbox WHERE user_id = ? AND key = ?', id, 'p1').tries, 1);
  reply = { status: 200, body: { id: '<x>', message: 'Queued' } };
  assert.equal(await N.flushMail({ at: new Date(Date.now() + 301 * 3600_000) }), 1);
  assert.equal(sent.length, n + 1);

  N.queueMail(id, { key: 'p2', title: 'Perdu' });
  reply = { status: 500, body: { message: 'boom' } };
  for (let i = 0; i < 6; i++) await N.flushMail({ at: new Date(Date.now() + (400 + i) * 3600_000) });
  reply = { status: 200, body: { id: '<x>', message: 'Queued' } };
  assert.equal(q.one('SELECT tries FROM mail_outbox WHERE user_id = ? AND key = ?', id, 'p2').tries, 5);
  assert.equal(await N.flushMail({ at: new Date(Date.now() + 500 * 3600_000) }), 0, 'abandonné');
});

test('recherche en arrière-plan : seulement pour qui reçoit des e-mails, à la cadence réglée', async () => {
  const on = addUser('nina');
  await confirm(on, 'instant');
  const off = addUser('otto');
  const seen = [];
  await N.refreshDue(async (u) => seen.push(u.id), { limit: 100 });
  assert.ok(seen.includes(on));
  assert.ok(!seen.includes(off));
  seen.length = 0;
  await N.refreshDue(async (u) => seen.push(u.id), { limit: 100 });
  assert.ok(!seen.includes(on), 'vérifié il y a moins de six heures');
});

test('une notification de la bulle devient un e-mail pour qui l’a demandé, selon les types autorisés', async () => {
  const { notify } = await import('../src/services/notifications.js');
  const owner = addUser('hote');
  q.run('UPDATE users SET bubble_id = id WHERE id = ?', owner);
  const friend = addUser('ami');
  q.run('UPDATE users SET bubble_id = ? WHERE id = ?', owner, friend);
  const quiet = addUser('discret');
  q.run('UPDATE users SET bubble_id = ? WHERE id = ?', owner, quiet);
  await confirm(owner, 'instant');
  const n = sent.length;
  notify(owner, 'like', { actorId: friend }); // pas dans les types par défaut
  notify(owner, 'join', { actorId: friend });
  notify(quiet, 'join', { actorId: friend }); // n’a rien demandé
  assert.equal(q.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?', owner).n, 2, 'tout reste dans l’application');
  assert.equal(await N.flushMail({ at: new Date(Date.now() + 700 * 3600_000) }), 1);
  assert.equal(sent.length, n + 1);
  assert.equal(sent.at(-1).to, 'hote@test.fr');
  assert.equal(sent.at(-1).subject, 'ami a rejoint la bulle.');
});
