// Recherche plein texte (search.js) et calcul d'affinité (ranking.js).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-search-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';

const { searchAll } = await import('../src/services/search.js');
const { profileOf, affinity } = await import('../src/services/ranking.js');
const { q, db } = await import('../src/db/index.js');

after(() => {
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function seedUser(name) {
  const id = q.run("INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES (?, ?, ?, 'x', 's')", `${name}@t.t`, name, name).lastInsertRowid;
  q.run('UPDATE users SET bubble_id = ? WHERE id = ?', id, id);
  return id;
}

test('searchAll : requête trop courte, caractères spéciaux, filtrés exclus et isolation par bulle', () => {
  const u1 = seedUser('bulle1');
  const u2 = seedUser('bulle2');
  const f1 = q.run("INSERT INTO feeds (user_id, url, title) VALUES (?, 'https://ex.test/1', 'Flux 1')", u1).lastInsertRowid;
  const f2 = q.run("INSERT INTO feeds (user_id, url, title) VALUES (?, 'https://ex.test/2', 'Flux 2')", u2).lastInsertRowid;

  q.run("INSERT INTO articles (user_id, feed_id, guid, title, summary, link, filtered) VALUES (?, ?, 'a1', 'Élections municipales 2026', 'Débat à Lyon', 'https://ex.test/a1', 0)", u1, f1);
  q.run("INSERT INTO articles (user_id, feed_id, guid, title, summary, link, filtered) VALUES (?, ?, 'a2', 'Élections filtrées', 'Masqué', 'https://ex.test/a2', 1)", u1, f1);
  q.run("INSERT INTO articles (user_id, feed_id, guid, title, summary, link, filtered) VALUES (?, ?, 'b1', 'Élections ailleurs', 'Autre bulle', 'https://ex.test/b1', 0)", u2, f2);

  const p1 = q.run("INSERT INTO posts (user_id, author_id, content) VALUES (?, ?, 'Préparation des élections locales')", u1, u1).lastInsertRowid;
  q.run("INSERT INTO posts (user_id, author_id, content) VALUES (?, ?, 'Élections dans bulle 2')", u2, u2);
  q.run("INSERT INTO comments (user_id, post_id, author_id, content) VALUES (?, ?, ?, 'Mon avis sur cette élection')", u1, p1, u1);

  const v1 = { id: u1, bubble: u1 };

  // Moins de 2 caractères : vide sans erreur.
  assert.deepEqual(searchAll(v1, ' '), { query: '', articles: [], posts: [], comments: [] });
  assert.deepEqual(searchAll(v1, 'a'), { query: 'a', articles: [], posts: [], comments: [] });

  // Tronqué à 100 caractères.
  assert.equal(searchAll(v1, 'x'.repeat(120)).query.length, 100);

  // Sans accents, sans casse, préfixe, articles filtrés exclus, aucune fuite de u2.
  const res = searchAll(v1, 'election');
  assert.deepEqual(res.articles.map((a) => a.title), ['Élections municipales 2026']);
  assert.equal(res.posts.length, 1);
  assert.equal(res.comments.length, 1);

  // Ponctuation / caractères spéciaux FTS5 ou LIKE ne font pas planter.
  assert.doesNotThrow(() => searchAll(v1, 'C++ "test" (100%) _?'));
  assert.deepEqual(searchAll(v1, '"""()').articles, []);

  // Requête multi-mots (ET logique) et correspondance dans le résumé.
  const multi = searchAll(v1, 'debat lyon');
  assert.deepEqual(multi.articles.map((a) => a.title), ['Élections municipales 2026']);
  assert.equal(searchAll(v1, 'debat marseille').articles.length, 0);

  // Aucune fuite de posts ou commentaires d'une autre bulle.
  assert.equal(res.posts.every((p) => p.content !== 'Élections dans bulle 2'), true);
});

test('profileOf et affinity : normalisation, correspondance texte, sujets écartés et bornes', () => {
  const u = seedUser('lecteur');
  q.run("INSERT INTO interests (user_id, topic, weight, mentions) VALUES (?, 'Vélo', 10, 5)", u);
  q.run("INSERT INTO interests (user_id, topic, weight, mentions) VALUES (?, 'Écologie', 5, 2)", u);
  q.run("INSERT INTO interests (user_id, topic, weight, mentions) VALUES (?, 'Crypto', -8, 1)", u);
  q.run("INSERT INTO interests (user_id, topic, weight, mentions) VALUES (?, 'A', 10, 1)", u); // < 2 chars ignoré

  const prof = profileOf(u);
  assert.equal(prof.length, 3);
  assert.equal(prof.find((p) => p.topic === 'Vélo').w, 1);
  assert.equal(prof.find((p) => p.topic === 'Écologie').w, 0.5);
  assert.equal(prof.find((p) => p.topic === 'Crypto').w, -0.8);

  const pos = affinity(prof, ['vélo', 'écologie'], '');
  assert.equal(pos.score, 1.5);
  assert.deepEqual(pos.topics, ['Vélo', 'Écologie']);

  // Détection dans le texte libre sans accents.
  const textHit = affinity(prof, [], 'Un grand tour a velo demain');
  assert.ok(textHit.score > 0.5);
  assert.deepEqual(textHit.topics, ['Vélo']);

  // Sujet écarté : score négatif, n'apparaît pas dans les sujets expliquant l'intérêt.
  const neg = affinity(prof, ['crypto'], '');
  assert.equal(neg.score, -0.8);
  assert.deepEqual(neg.topics, []);
});
