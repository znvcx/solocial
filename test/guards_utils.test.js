// Contrôle d’accès par bulle (bubble.js), visibilité des avatars (avatars.js),
// mentions et cloisonnement des notifications (relations.js, notifications.js).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-guards-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';

const { bubbleOf, isOwner, isAdmin, roleOf, canConfigure, requireInstanceAdmin, requireConfigure, requireAdmin, requireOwner, humanByHandle, humanIds, humanCount } = await import('../src/lib/bubble.js');
const { sniffFormat, avatarUrl, canSeeAvatar } = await import('../src/services/avatars.js');
const { notify, mentionedHumans, notifyMentions, listNotifications, unreadCount } = await import('../src/services/notifications.js');
const { mentionedPersonas } = await import('../src/services/relations.js');
const { q, db } = await import('../src/db/index.js');

after(() => {
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function mkUser(name, { bubbleId = null, role = 'member', instanceAdmin = 0, avatarFile = null } = {}) {
  const id = q.run(
    "INSERT INTO users (email, username, display_name, password_hash, avatar_seed, bubble_role, instance_admin, avatar_file) VALUES (?, ?, ?, 'x', 's', ?, ?, ?)",
    `${name}@t.t`,
    name,
    name,
    role,
    instanceAdmin,
    avatarFile
  ).lastInsertRowid;
  q.run('UPDATE users SET bubble_id = ? WHERE id = ?', bubbleId || id, id);
  return q.one('SELECT * FROM users WHERE id = ?', id);
}

test('bubble.js : rôles, gardes et recherche insensible à la casse', () => {
  const instHost = mkUser('instHost', { instanceAdmin: 1 });
  const instCoHost = mkUser('instCo', { bubbleId: instHost.id, role: 'admin' });
  const instMember = mkUser('instMem', { bubbleId: instHost.id, role: 'member' });
  const otherHost = mkUser('otherHost', { instanceAdmin: 0 });
  const otherCoHost = mkUser('otherCo', { bubbleId: otherHost.id, role: 'admin' });

  assert.equal(bubbleOf(instHost), instHost.id);
  assert.equal(bubbleOf(instCoHost), instHost.id);
  assert.equal(isOwner(instHost), true);
  assert.equal(isOwner(instCoHost), false);
  assert.equal(isAdmin(instHost), true);
  assert.equal(isAdmin(instCoHost), true);
  assert.equal(isAdmin(instMember), false);
  assert.equal(roleOf(instHost), 'owner');
  assert.equal(roleOf(instCoHost), 'admin');
  assert.equal(roleOf(instMember), 'member');

  // Seul l'administrateur d'instance et les co-hôtes de SA bulle peuvent configurer.
  assert.equal(canConfigure(instHost), true);
  assert.equal(canConfigure(instCoHost), true);
  assert.equal(canConfigure(instMember), false);
  assert.equal(canConfigure(otherHost), false);
  assert.equal(canConfigure(otherCoHost), false);

  let ok = 0;
  const next = () => { ok++; };
  requireInstanceAdmin({ user: instHost }, {}, next);
  assert.throws(() => requireInstanceAdmin({ user: instCoHost }, {}, next), { status: 403 });
  requireConfigure({ user: instCoHost }, {}, next);
  assert.throws(() => requireConfigure({ user: otherCoHost }, {}, next), { status: 403 });
  requireAdmin({ user: otherCoHost }, {}, next);
  assert.throws(() => requireAdmin({ user: instMember }, {}, next), { status: 403 });
  requireOwner({ user: otherHost }, {}, next);
  assert.throws(() => requireOwner({ user: otherCoHost }, {}, next), { status: 403 });
  assert.equal(ok, 4);

  assert.equal(humanCount(instHost.id), 3);
  assert.deepEqual(humanIds(instHost.id).sort(), [instHost.id, instCoHost.id, instMember.id].sort());
  assert.equal(humanByHandle(instHost.id, 'INSTCO')?.id, instCoHost.id);
  assert.equal(humanByHandle(instHost.id, 'otherHost'), undefined);
});

test('avatars.js : sniffFormat, avatarUrl et canSeeAvatar', () => {
  assert.equal(sniffFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), 'jpeg');
  assert.equal(sniffFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])), 'png');
  assert.equal(sniffFormat(Buffer.from('GIF89a123456')), 'gif');
  assert.equal(sniffFormat(Buffer.from('RIFF1234WEBP')), 'webp');
  assert.equal(sniffFormat(Buffer.from([0, 0, 0, 20, ...Buffer.from('ftypavif0000avif')])), 'avif');
  assert.equal(sniffFormat(Buffer.from([0, 0, 0, 20, ...Buffer.from('ftypmp420000isom')])), null);
  assert.equal(sniffFormat(Buffer.from('<svg></svg>')), null);
  assert.equal(sniffFormat(Buffer.from('short')), null);

  const uuidFile = '12345678-1234-4234-8234-1234567890ab.webp';
  assert.equal(avatarUrl(uuidFile), `uploads/avatars/${uuidFile}`);
  assert.equal(avatarUrl('../etc/passwd'), null);
  assert.equal(avatarUrl('12345678-1234-1234-8234-1234567890ab.webp'), null); // pas UUID v4

  const fileA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';
  const fileB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp';
  const host = mkUser('avHost', { avatarFile: fileA });
  const mate = mkUser('avMate', { bubbleId: host.id });
  const ex = mkUser('avEx', { avatarFile: fileB });
  const stranger = mkUser('avStranger');

  assert.equal(canSeeAvatar(host, fileA), true);
  assert.equal(canSeeAvatar(mate, fileA), true);
  assert.equal(canSeeAvatar(stranger, fileA), false);
  assert.equal(canSeeAvatar(null, fileA), false);
  assert.equal(canSeeAvatar(host, 'invalide.webp'), false);

  // Un ancien membre ayant laissé un post dans la bulle reste visible dans cette bulle uniquement.
  q.run("INSERT INTO posts (user_id, author_id, content) VALUES (?, ?, 'Souvenir')", host.id, ex.id);
  assert.equal(canSeeAvatar(mate, fileB), true);
  assert.equal(canSeeAvatar(stranger, fileB), false);
});

test('mentionedPersonas, mentionedHumans, notify et notifyMentions : cloisonnement et déduplication', () => {
  const h1 = mkUser('alice_m');
  const h2 = mkUser('bob_m', { bubbleId: h1.id });
  const h3 = mkUser('charlie_m'); // autre bulle

  const p1 = q.run("INSERT INTO personas (user_id, handle, display_name, bio, archetype, avatar_seed) VALUES (?, 'Ada_Bot', 'Ada', 'b', 'a', 's')", h1.id).lastInsertRowid;
  const p2 = q.run("INSERT INTO personas (user_id, handle, display_name, bio, archetype, avatar_seed) VALUES (?, 'Turing', 'Turing', 'b', 'a', 's')", h1.id).lastInsertRowid;
  const pOther = q.run("INSERT INTO personas (user_id, handle, display_name, bio, archetype, avatar_seed) VALUES (?, 'Externe', 'Ext', 'b', 'a', 's')", h3.id).lastInsertRowid;

  assert.deepEqual(mentionedPersonas(h1.id, 'Salut @ada_bot, (@TURING) et @ada_bot et @externe et @inconnu'), [p1, p2]);
  assert.deepEqual(mentionedHumans(h1.id, 'Ping @ALICE_M @bob_m @charlie_m').map((u) => u.id), [h1.id, h2.id]);

  const postId = q.run("INSERT INTO posts (user_id, author_id, content) VALUES (?, ?, 'Post')", h1.id, h1.id).lastInsertRowid;

  // Pas d'auto-notification, pas de fuite inter-bulle, pas de doublon de mention.
  notify(h1.id, 'like', { actorId: h1.id, postId });
  notify(h1.id, 'mention', { personaId: pOther, postId });
  assert.equal(unreadCount(h1.id), 0);

  notifyMentions(h1.id, 'Hello @alice_m et @bob_m', { actorId: h2.id, postId, skip: [h2.id] });
  notifyMentions(h1.id, 'Re-ping @alice_m', { actorId: h2.id, postId });
  assert.equal(unreadCount(h1.id), 1);
  assert.equal(listNotifications(h1.id)[0].type, 'mention');
  assert.equal(unreadCount(h2.id), 0);
});
