// La bulle partagée : invitations, contenu commun, goûts et fils propres à chacun, droits, départs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-bubble-'));
const port = 4000 + Math.floor(Math.random() * 90);
const base = `http://127.0.0.1:${port}/api`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
let server;
let logs = '';

function client() {
  let cookie = '';
  const call = async (method, p, body, headers = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'content-type': 'application/json', 'x-solocial': '1', cookie, ...headers },
      body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  // Statut d'un fichier servi hors de l'API (photo de profil), avec la session de ce client.
  call.file = async (p) => (await fetch(`http://127.0.0.1:${port}/${p}`, { headers: { cookie } })).status;
  call.cookie = () => cookie;
  return call;
}

async function signUp(call, name, extra = {}) {
  const r = await call('POST', '/auth/register', { email: `${name}@example.com`, name: name[0].toUpperCase() + name.slice(1), password: 'motdepasse1', ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
}

function internalIds(value) {
  const found = [];
  const walk = (v, p) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
    else if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) {
        if ((k === 'id' || /Id$/.test(k)) && x !== null && !UUID.test(String(x))) found.push(`${p}.${k}=${x}`);
        walk(x, `${p}.${k}`);
      }
  };
  walk(value, '');
  return found;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, tries = 60) {
  for (let i = 0; i < tries; i++) {
    const v = await fn();
    if (v) return v;
    await wait(150);
  }
  return null;
}

before(async () => {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, APP_SECRET: 'test-secret', ALLOW_PRIVATE_URLS: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => (logs += d));
  server.stderr.on('data', (d) => (logs += d));
  for (let i = 0; i < 200; i++) {
    if (server.exitCode !== null) break;
    try {
      if ((await fetch(`${base}/about`)).ok) return;
    } catch {}
    await wait(100);
  }
  throw new Error(`Le serveur n'a pas démarré :\n${logs}`);
});

after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('bulle partagée : de l’invitation au départ', async () => {
  const host = client();
  const kid = client();
  const friend = client();

  const first = await host('POST', '/auth/register', { email: 'hote@example.com', name: 'Hôte', password: 'motdepasse1' });
  assert.equal(first.status, 201, JSON.stringify(first.data));
  assert.equal(first.data.bubble.role, 'owner');
  assert.equal((await host('POST', '/settings/ai/keys', { provider: 'demo' })).status, 201);
  const personas = await until(async () => {
    const r = (await host('GET', '/personas')).data.personas;
    return r.length >= 8 && r;
  });
  assert.ok(personas, 'casting incomplet');

  // Invitation : le jeton n'est montré qu'une fois, la liste n'en garde que la trace.
  const inv = await host('POST', '/bubble/invites', { note: 'Viens voir !', maxUses: 1, days: 7 });
  assert.equal(inv.status, 201, JSON.stringify(inv.data));
  assert.match(inv.data.token, /^[A-Za-z0-9_-]{20,}$/);
  assert.equal(inv.data.invites.length, 1);
  assert.ok(!JSON.stringify(inv.data.invites).includes(inv.data.token));

  const preview = await kid('GET', `/auth/invite/${inv.data.token}`);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.note, 'Viens voir !');
  assert.equal(preview.data.host.name, 'Hôte');
  assert.ok(!JSON.stringify(preview.data).includes('hote@'), 'aucune adresse avant inscription');
  assert.equal((await kid('GET', '/auth/invite/nimporte-quoi-mais-assez-long-pour-passer')).status, 404);

  // Le @handle vient du pseudo ; s'il est déjà porté par un membre IA de la bulle, il prend un suffixe.
  const kidMe = await signUp(kid, 'fiston', { invite: inv.data.token, name: personas[0].name });
  assert.notEqual(kidMe.user.handle, personas[0].handle);
  assert.equal(kidMe.bubble.role, 'member');
  assert.equal(kidMe.bubble.host.handle, 'hote');
  assert.equal(kidMe.bubble.humans.length, 2);
  // Pas de clé exposée à un proche, mais l'état du moteur, oui.
  assert.ok(kidMe.ai, 'le proche voit le moteur de la bulle');
  assert.ok(!('baseUrl' in kidMe.ai) && !('usage' in kidMe.ai));
  assert.deepEqual((await kid('GET', '/settings/ai/usage')).data.keys, [], 'il ne voit que sa propre consommation');
  assert.equal((await kid('GET', '/admin/instance/ai/keys')).status, 403);

  // Photo de profil du proche : visible dans sa bulle, pas ailleurs.
  const sharp = (await import('sharp')).default;
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#17775f' } }).png().toBuffer();
  const kidPhoto = (await kid('PUT', '/settings/avatar', png, { 'content-type': 'image/png' })).data.user.avatar;
  assert.ok(kidPhoto);
  assert.equal(await host.file(kidPhoto), 200);
  assert.equal(await friend.file(kidPhoto), 404, 'pas encore de session');

  // Lien à usage unique : épuisé.
  const reuse = await friend('POST', '/auth/register', { email: 'f@example.com', name: 'Amie', password: 'motdepasse1', invite: inv.data.token });
  assert.ok([409, 410].includes(reuse.status), `statut ${reuse.status}`);

  // Contenu commun : mêmes membres IA, mêmes sources.
  const kidPersonas = (await kid('GET', '/personas')).data.personas;
  assert.deepEqual(kidPersonas.map((p) => p.id).sort(), personas.map((p) => p.id).sort());

  // Le post du proche est vu par l'hôte, avec un auteur humain identifié par UUID.
  const post = await kid('POST', '/posts', { content: '@hote regarde ce que j’ai trouvé sur les volcans d’Islande et la géologie !' });
  assert.equal(post.status, 201, JSON.stringify(post.data));
  const seen = (await host('GET', '/posts')).data.posts.find((p) => p.id === post.data.post.id);
  assert.ok(seen, 'l’hôte voit le post de son proche');
  assert.equal(seen.author.type, 'user');
  assert.equal(seen.author.handle, kidMe.user.handle);
  assert.deepEqual(internalIds(seen), []);

  // La mention notifie l'hôte, et lui seul.
  const n = await until(async () => (await host('GET', '/notifications')).data.notifications.find((x) => x.type === 'mention'));
  assert.ok(n, 'mention notifiée');
  assert.equal((await kid('GET', '/notifications')).data.notifications.filter((x) => x.type === 'mention').length, 0);

  // Like de l'hôte : propre à lui ; le proche est notifié.
  assert.equal((await host('POST', `/posts/${post.data.post.id}/like`)).status, 200);
  const kidView = (await kid('GET', `/posts/${post.data.post.id}`)).data.post;
  assert.equal(kidView.liked, false);
  assert.equal(kidView.likeCount, 1);
  assert.ok(await until(async () => (await kid('GET', '/notifications')).data.notifications.some((x) => x.type === 'like' && x.persona?.type === 'user')));

  // Droits : un proche ne modifie ni ne supprime le post d'un autre ; l'hôte peut le retirer.
  const hostPost = await host('POST', '/posts', { content: 'Un post de l’hôte sur la cuisine.' });
  assert.equal((await kid('PATCH', `/posts/${hostPost.data.post.id}`, { content: 'piraté' })).status, 403);
  assert.equal((await kid('DELETE', `/posts/${hostPost.data.post.id}`)).status, 403);

  // Modifier un commentaire pour y mentionner un proche le notifie (une seule fois), et droits refusés en 403.
  const kidComment = await kid('POST', `/posts/${hostPost.data.post.id}/comments`, { content: 'Premier jet.' });
  assert.equal(kidComment.status, 201);
  const mentionsBefore = (await host('GET', '/notifications')).data.notifications.filter((x) => x.type === 'mention').length;
  const patchedComment = await kid('PATCH', `/posts/comments/${kidComment.data.comment.id}`, { content: 'Premier jet pour @hote.' });
  assert.equal(patchedComment.status, 200);
  assert.equal((await host('GET', '/notifications')).data.notifications.filter((x) => x.type === 'mention').length, mentionsBefore + 1);
  await kid('PATCH', `/posts/comments/${kidComment.data.comment.id}`, { content: 'Deuxième jet pour @hote.' });
  assert.equal((await host('GET', '/notifications')).data.notifications.filter((x) => x.type === 'mention').length, mentionsBefore + 1);
  const kidMentionComment = await kid('POST', `/posts/${hostPost.data.post.id}/comments`, { content: 'Mot pour @hote.' });
  assert.equal(kidMentionComment.status, 201);
  await kid('PATCH', `/posts/comments/${kidMentionComment.data.comment.id}`, { content: 'Mot retouché pour @hote.' });
  assert.equal((await host('GET', '/notifications')).data.notifications.filter((x) => x.type === 'mention').length, mentionsBefore + 1);
  const hostComment = await host('POST', `/posts/${hostPost.data.post.id}/comments`, { content: 'Réponse hôte.' });
  assert.equal(hostComment.status, 201);
  assert.equal((await kid('PATCH', `/posts/comments/${hostComment.data.comment.id}`, { content: 'piraté' })).status, 403);
  assert.equal((await kid('DELETE', `/posts/comments/${hostComment.data.comment.id}`)).status, 403);
  // Réglages de la bulle réservés.
  assert.equal((await kid('POST', '/bubble/invites', {})).status, 403);
  assert.equal((await kid('PATCH', '/bubble', { name: 'Chez moi' })).status, 403);

  // Un proche peut créer jusqu'à 3 bots, et modifier / mettre en sourdine / exclure uniquement les siens.
  const otherBot = kidPersonas.find((p) => !p.official);
  assert.equal(otherBot.canEdit, false);
  assert.equal((await kid('PATCH', `/personas/${otherBot.id}`, { bio: 'piraté' })).status, 403);
  assert.equal((await kid('PATCH', `/personas/${otherBot.id}`, { muted: true })).status, 403);
  assert.equal((await kid('DELETE', `/personas/${otherBot.id}`)).status, 403);

  const createdBots = [];
  for (let i = 1; i <= 3; i++) {
    const r = await kid('POST', '/personas', { name: `Bot Proche ${i}`, interests: ['lecture', 'science'] });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.persona.canEdit, true);
    assert.equal(r.data.persona.addedBy, kidMe.user.name);
    createdBots.push(r.data.persona);
  }
  assert.equal((await kid('POST', '/personas', { name: 'Bot Proche 4', interests: ['lecture'] })).status, 400);
  const kidList = await kid('GET', '/personas');
  assert.equal(kidList.data.myCount, 3);
  assert.equal(kidList.data.maxPerMember, 3);

  // Le proche peut modifier, mettre en sourdine et exclure son propre bot, puis en recréer un.
  const mine = createdBots[0];
  const edited = await kid('PATCH', `/personas/${mine.id}`, { bio: 'Curieux de tout', muted: true });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.persona.muted, true);
  assert.equal((await kid('GET', `/personas/${mine.handle}`)).data.persona.addedBy, kidMe.user.name);
  assert.equal((await kid('DELETE', `/personas/${mine.id}`)).status, 200);
  const replacedBot = await kid('POST', '/personas', { name: 'Bot Proche Remplaçant', interests: ['cinéma'] });
  assert.equal(replacedBot.status, 201);
  // L'hôte peut aussi exclure le bot d'un proche.
  assert.equal((await host('DELETE', `/personas/${replacedBot.data.persona.id}`)).status, 200);

  // Goûts propres à chacun : l'hôte ajoute des sujets, ils ne deviennent pas ceux du proche.
  const hi = await host('POST', '/interests', { topics: ['jardinage', 'rugby'] });
  assert.ok(hi.data.interests.some((i) => i.topic === 'jardinage'));
  // Les sujets d'un post sont tirés après coup (analyse en tâche de fond).
  const ki = await until(async () => {
    const r = (await kid('GET', '/interests')).data.interests;
    return r.length && r;
  }, 100);
  assert.ok(ki, 'le post du proche nourrit ses centres d’intérêt');
  assert.ok(!ki.some((i) => i.topic === 'jardinage'));
  // Sur le profil de l'hôte, le proche ne voit que les goûts communs.
  const prof = await kid('GET', '/people/hote');
  assert.equal(prof.status, 200);
  assert.ok(!prof.data.person.common.includes('jardinage'));
  assert.deepEqual(internalIds(prof.data), []);
  // Retirer un sujet le rend négatif : il disparaît de la liste.
  const dropped = await host('DELETE', '/interests/rugby');
  assert.ok(!dropped.data.interests.some((i) => i.topic === 'rugby'));

  // Fil « Pour toi » : chacun le sien, avec une raison par post.
  const ft = await kid('GET', '/posts?mode=pourtoi');
  assert.equal(ft.status, 200);
  assert.ok(Array.isArray(ft.data.posts));
  assert.ok(ft.data.at);
  const hostMine = (await host('GET', '/posts?mode=pourtoi')).data.posts.find((p) => p.id === post.data.post.id);
  assert.ok(hostMine, 'le post du proche est dans le fil Pour toi de l’hôte');
  assert.ok(['mention', 'proche'].includes(hostMine.reason?.kind), JSON.stringify(hostMine.reason));

  // Masquer un post : effet pour soi seulement.
  assert.equal((await host('POST', `/posts/${post.data.post.id}/hide`)).status, 200);
  assert.ok(!(await host('GET', '/posts')).data.posts.some((p) => p.id === post.data.post.id));
  assert.ok((await kid('GET', '/posts')).data.posts.some((p) => p.id === post.data.post.id));
  await host('POST', `/posts/${post.data.post.id}/hide`, { undo: true });

  // Montrer un post à un proche.
  const sent = await host('POST', `/posts/${hostPost.data.post.id}/send`, { to: [kidMe.user.id], note: 'Pour toi !' });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal(sent.data.sent, 1);
  const share = await until(async () => (await kid('GET', '/notifications')).data.notifications.find((x) => x.type === 'share'));
  assert.equal(share?.note, 'Pour toi !');

  // Articles : lus et enregistrés à titre personnel.
  const arts = (await host('GET', '/articles')).data.articles;
  if (arts.length) {
    await host('PATCH', `/articles/${arts[0].id}`, { starred: true });
    const k = (await kid('GET', `/articles/${arts[0].id}`)).data.article;
    assert.ok(!k.starred);
  }

  // Bulle renommée par l'hôte, rôle de co-hôte, départ.
  assert.equal((await host('PATCH', '/bubble', { name: 'Chez nous' })).data.name, 'Chez nous');
  const b = await host('PATCH', `/bubble/members/${kidMe.user.id}`, { role: 'admin' });
  assert.equal(b.data.humans.find((h) => h.id === kidMe.user.id).role, 'admin');
  // Un co-hôte invite, mais seulement des membres.
  const coInv = await kid('POST', '/bubble/invites', { role: 'admin' });
  assert.equal(coInv.status, 201);
  assert.equal(coInv.data.invite.role, 'member');
  assert.deepEqual(internalIds(coInv.data), []);

  const amie = await signUp(friend, 'amie', { invite: coInv.data.token });
  assert.equal(amie.bubble.humans.length, 3);
  // L'arrivée est annoncée à l'hôte.
  assert.ok(await until(async () => (await host('GET', '/notifications')).data.notifications.some((x) => x.type === 'join')));
  // Un co-hôte ne retire pas l'hôte ; l'hôte retire l'amie, qui retrouve une bulle à elle.
  assert.equal((await kid('DELETE', `/bubble/members/${first.data.user.id}`)).status, 400);
  assert.equal((await host('DELETE', `/bubble/members/${amie.user.id}`)).status, 200);
  const alone = (await friend('GET', '/auth/me')).data;
  assert.equal(alone.bubble.role, 'owner');
  assert.equal(alone.bubble.humans.length, 1);
  assert.equal((await friend('GET', '/personas')).data.personas.length, 0);

  // Le fils quitte la bulle de lui-même ; ses posts restent chez l'hôte.
  const left = await kid('POST', '/bubble/leave');
  assert.equal(left.status, 200);
  assert.equal(left.data.bubble.role, 'owner');
  assert.ok((await host('GET', '/posts')).data.posts.some((p) => p.id === post.data.post.id));
  assert.equal((await host('GET', '/bubble')).data.humans.length, 1);
  // Ses posts restés chez l'hôte gardent sa photo ; l'amie, partie, ne la voit plus.
  assert.equal(await host.file(kidPhoto), 200);
  assert.equal(await friend.file(kidPhoto), 404);
  // L'hôte ne peut pas quitter sa propre bulle.
  assert.equal((await host('POST', '/bubble/leave')).status, 400);
  // Une interaction chez l'hôte sur l'ancien post du fils ne le notifie plus dans sa nouvelle bulle.
  assert.equal((await host('POST', `/posts/${post.data.post.id}/comments`, { content: 'Après ton départ.' })).status, 201);
  assert.equal((await kid('GET', '/notifications')).data.notifications.length, 0);
});

test('relations : chacun règle la sienne avec un membre, et le ton employé la fait évoluer', async () => {
  const host = client();
  const guest = client();
  await signUp(host, 'hotesse');
  assert.equal((await host('POST', '/settings/ai/keys', { provider: 'demo' })).status, 201);
  const personas = await until(async () => {
    const r = (await host('GET', '/personas')).data.personas;
    return r.length >= 8 && r;
  });
  assert.ok(personas, 'casting incomplet');
  const inv = await host('POST', '/bubble/invites', { maxUses: 1, days: 7 });
  await signUp(guest, 'invitee', { invite: inv.data.token });
  const [lea, max] = personas;
  const rel = async (call, p) => (await call('GET', `/personas/${p.handle}`)).data.persona.relation;

  // Au départ : son caractère, rien de fixé, aucune humeur.
  const start = await rel(guest, lea);
  assert.equal(start.manual, null);
  assert.equal(start.source, 'own');
  assert.equal(start.echo, start.own);

  // Une invitée (pas l'hôte) règle sa relation : elle seule est concernée.
  const set = await guest('PUT', `/personas/${lea.id}/relation`, { echo: 90 });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.equal(set.data.relation.echo, 90);
  assert.equal(set.data.relation.source, 'manual');
  assert.equal((await rel(host, lea)).source, 'own', 'la relation de l’hôte ne bouge pas');
  assert.equal((await guest('PUT', `/personas/${lea.id}/relation`, { echo: 500 })).status, 400);

  // « Plus dur avec moi » : un cran de moins à partir d'aujourd'hui.
  const harder = await guest('PUT', `/personas/${lea.id}/relation`, { step: -1 });
  assert.equal(harder.data.relation.echo, 65);
  assert.equal((await guest('GET', '/relations')).data.relations.length, 1);

  // Réglage « envers moi » : s'applique aux autres membres, pas à celle qu'elle a réglée.
  const me = await guest('PUT', '/settings/profile', { echoSelf: -5 });
  assert.equal(me.status, 200, JSON.stringify(me.data));
  assert.equal(me.data.user.echoSelf, -5);
  assert.equal((await rel(guest, max)).echo, -5);
  assert.equal((await rel(guest, lea)).echo, 65);
  await guest('PUT', '/settings/profile', { echoSelf: null });

  // Lui parler mal (en l'interpellant) : il lui en veut. Rien ne bouge pour l'hôte.
  for (let i = 0; i < 3; i++) assert.equal((await guest('POST', '/posts', { content: `@${max.handle} ta gueule, abruti` })).status, 201);
  const angry = await until(async () => {
    const r = await rel(guest, max);
    return r.mood <= -60 && r;
  });
  assert.ok(angry, 'l’humeur aurait dû chuter');
  assert.equal(angry.source, 'mood');
  // Son niveau envers elle : son caractère moins la rancune (trois insultes suffisent à rendre hostile un membre complice).
  assert.equal(angry.echo, Math.max(-5, Math.round(angry.own + angry.mood)));
  assert.equal((await rel(host, max)).mood, 0);

  // Couper l'évolution : la relation revient à son caractère ; repartir de zéro efface tout.
  await guest('PUT', '/settings/profile', { relationDrift: false });
  assert.equal((await rel(guest, max)).source, 'own');
  await guest('PUT', '/settings/profile', { relationDrift: true });
  assert.equal((await guest('PUT', `/personas/${max.id}/relation`, { reset: true })).data.relation.mood, 0);
  assert.equal((await guest('PUT', `/personas/${lea.id}/relation`, { reset: true })).data.relation.manual, null);
  assert.equal((await guest('GET', '/relations')).data.relations.length, 0);

  // Entrées mal formées : refusées, rien n'est écrit à moitié.
  for (const body of [{ echo: '' }, { echo: true }, { echo: 12.5 }, { step: 2 }, { reset: 'oui' }, {}]) {
    assert.equal((await guest('PUT', `/personas/${lea.id}/relation`, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await guest('PUT', '/settings/profile', { bio: 'avant', echoSelf: '10' })).status, 400);
  assert.notEqual((await guest('GET', '/auth/me')).data.user.bio, 'avant');
  assert.equal((await guest('PUT', '/settings/profile', { relationDrift: 'non' })).status, 400);

  // Seul l'hôte décide si l'hostilité est permise dans sa bulle ; s'il l'interdit, plus personne n'y est insulté.
  assert.equal((await guest('PUT', '/settings/profile', { allowHostile: false })).status, 403);
  assert.equal((await host('PUT', '/settings/profile', { allowHostile: false })).data.bubble.hostileAllowed, false);
  assert.equal((await guest('PUT', `/personas/${lea.id}/relation`, { echo: -5 })).status, 403);
  await guest('PUT', '/settings/profile', { echoSelf: -5 });
  const floored = await rel(guest, max);
  assert.equal(floored.source, 'host');
  assert.equal(floored.hostileAllowed, false);
  assert.ok(floored.echo > -2, `pas hostile : ${floored.echo}`);
  for (let i = 0; i < 4; i++) await guest('PUT', `/personas/${lea.id}/relation`, { step: -1 });
  assert.ok((await rel(guest, lea)).echo > -2, '« plus dur » ne franchit pas le plancher');
  await host('PUT', '/settings/profile', { allowHostile: true });
  assert.ok((await rel(guest, lea)).manual > -2, 'le choix enregistré reste au plancher');
  await guest('PUT', '/settings/profile', { echoSelf: null });
  await guest('PUT', `/personas/${lea.id}/relation`, { reset: true });

  // L'export personnel garde ses réglages (y compris l'apparence).
  await guest('PUT', '/settings/appearance', { theme: 'prune', mode: 'light', accent: null, colors: {} });
  const exp = (await guest('GET', '/settings/export')).data;
  assert.equal(exp.profile.relationsEvolve, true);
  assert.deepEqual(exp.profile.appearance, { theme: 'prune', mode: 'light', accent: null, colors: {} });
});

test('sondage : le vote diffusé en SSE ne fuit pas myVote aux autres membres', async () => {
  const host = client();
  const guest = client();
  await signUp(host, 'hote_sondage');
  const inv = (await host('POST', '/bubble/invites', {})).data;
  await signUp(guest, 'proche_sondage', { invite: inv.token });

  const created = await host('POST', '/posts', {
    content: 'Thé ou café ?',
    noAi: true,
    poll: { options: ['Thé', 'Café'] },
  });
  assert.equal(created.status, 201);
  const pid = created.data.post.id;

  // Le proche écoute le flux SSE et attend l'ouverture effective de l'abonnement (retry: 4000).
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 3000);
  const sseRes = await fetch(`${base}/stream`, { headers: { cookie: guest.cookie() }, signal: ac.signal });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const seenBlocks = [];

  const nextBlock = async () => {
    while (true) {
      const idx = buf.indexOf('\n\n');
      if (idx !== -1) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        seenBlocks.push(block);
        return block;
      }
      const { value, done } = await reader.read().catch(() => ({ done: true }));
      if (done) return null;
      buf += dec.decode(value, { stream: true });
    }
  };

  try {
    await nextBlock(); // retry: 4000
    const vote = await host('POST', `/posts/${pid}/vote`, { optionIndex: 1 });
    assert.equal(vote.status, 200);
    assert.equal(vote.data.poll.myVote, 1);

    let ssePoll = null;
    for (let block = await nextBlock(); block !== null; block = await nextBlock()) {
      const ev = block.match(/^event:\s*(.+)$/m)?.[1];
      const data = block.match(/^data:\s*(.+)$/m)?.[1];
      if (ev === 'post:poll' && data) {
        ssePoll = JSON.parse(data);
        break;
      }
    }
    assert.ok(ssePoll, `événement post:poll attendu, reçu : ${JSON.stringify(seenBlocks)}`);
    assert.equal(ssePoll.postId, pid);
    assert.equal(ssePoll.poll.myVote, null);
    assert.deepEqual(ssePoll.poll.counts, [0, 1]);
    assert.equal(ssePoll.poll.totalVotes, 1);
  } finally {
    clearTimeout(timer);
    ac.abort();
  }
});

test('révoquer les autres sessions ferme leurs flux SSE immédiatement', async () => {
  const host = client();
  const reg = await host('POST', '/auth/register', { email: 'sse-revoke@example.com', name: 'Révoc', password: 'motdepasse1' });
  assert.equal(reg.status, 201);

  const second = client();
  const login = await second('POST', '/auth/login', { email: 'sse-revoke@example.com', password: 'motdepasse1' });
  assert.equal(login.status, 200);

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 3000);
  const sseRes = await fetch(`${base}/stream`, { headers: { cookie: second.cookie() }, signal: ac.signal });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body.getReader();
  const dec = new TextDecoder();
  try {
    // Attendre l'ouverture effective du flux (retry: 4000).
    const first = await reader.read();
    assert.equal(first.done, false);
    assert.match(dec.decode(first.value), /retry: 4000/);

    const revoked = await host('POST', '/settings/sessions/revoke-others');
    assert.equal(revoked.status, 200);
    assert.ok(revoked.data.revoked >= 1);

    const next = await reader.read();
    assert.equal(next.done, true);
  } finally {
    clearTimeout(timer);
    ac.abort();
  }
});
