import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-ranking-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';

const { db, q } = await import('../src/db/index.js');
const { markArticle } = await import('../src/services/articles.js');
const { rankedArticles, bestAudience } = await import('../src/services/ranking.js');

after(() => {
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
});

test('« Pour toi » conserve son ordre après une lecture et le renouvelle au rechargement', () => {
  const user = (name) => q.run(
    'INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES (?, ?, ?, ?, ?)',
    `${name}@test.local`, name, name, 'x', name,
  ).lastInsertRowid;
  const id = user('lecteur');
  const viewer = { id, bubble: id };
  const feed = q.run('INSERT INTO feeds (user_id, url) VALUES (?, ?)', id, 'https://example.org/rss').lastInsertRowid;
  for (const day of [1, 2, 3]) {
    q.run(
      'INSERT INTO articles (user_id, feed_id, guid, title, sort_at) VALUES (?, ?, ?, ?, ?)',
      id, feed, String(day), `Article ${day}`, `2025-01-0${day} 00:00:00`,
    );
  }
  const scope = { view: 'foryou', feedId: feed };
  const first = rankedArticles(viewer, scope, { limit: 1 });
  assert.equal(first.articles[0].title, 'Article 3');
  markArticle(id, q.one('SELECT id FROM articles WHERE uuid = ?', first.articles[0].id).id, { read: true });

  const cursor = { snapshot: first.snapshot, offset: first.next, limit: 1 };
  const second = rankedArticles(viewer, scope, cursor);
  assert.equal(second.articles[0].title, 'Article 2');
  const third = rankedArticles(viewer, scope, { ...cursor, offset: second.next });
  assert.equal(third.articles[0].title, 'Article 1');
  assert.equal(third.next, null);

  const refreshed = rankedArticles(viewer, scope);
  assert.deepEqual(refreshed.articles.map((a) => a.title), ['Article 2', 'Article 1']);
  assert.throws(() => rankedArticles({ ...viewer, id: user('proche') }, scope, cursor), { status: 409 });
  assert.throws(() => rankedArticles(viewer, { view: 'foryou' }, cursor), { status: 409 });
});

test('bestAudience : choisit le proche le plus concerné et respecte exclude', () => {
  const mk = (name, bubbleId = null) => {
    const id = q.run(
      'INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES (?, ?, ?, ?, ?)',
      `${name}@test.local`, name, name, 'x', name,
    ).lastInsertRowid;
    q.run('UPDATE users SET bubble_id = ? WHERE id = ?', bubbleId ?? id, id);
    return id;
  };
  const host = mk('hote');
  const alice = mk('alice', host);
  const bob = mk('bob', host);
  q.run('INSERT INTO interests (user_id, topic, weight) VALUES (?, ?, ?)', alice, 'astronomie', 3);
  q.run('INSERT INTO interests (user_id, topic, weight) VALUES (?, ?, ?)', bob, 'cuisine', 4);

  const picked = bestAudience(host, ['astronomie'], 'Observation des étoiles');
  assert.equal(picked?.id, alice);
  assert.equal(bestAudience(host, ['astronomie'], 'Observation des étoiles', { exclude: [alice] }), null);
});
