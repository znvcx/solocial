// Cas limites du parsing RSS/Atom (dates invalides en Atom, titres non textuels).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-rss-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';
process.env.ALLOW_PRIVATE_URLS = 'true';

const { parseFeed, fetchFeed } = await import('../src/services/rss.js');
const { q, db } = await import('../src/db/index.js');

after(() => {
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('parseFeed : une date Atom invalide ou vide ne fait pas échouer tout le flux', async () => {
  const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Flux Atom</title>
  <entry>
    <id>tag:example.com,2026:1</id>
    <title>Date published invalide avec repli sur updated</title>
    <published>date-invalide</published>
    <updated>2026-06-01T12:00:00Z</updated>
  </entry>
  <entry>
    <id>tag:example.com,2026:2</id>
    <title>Dates vides</title>
    <published>   </published>
    <updated>inconnue</updated>
  </entry>
</feed>`;
  const parsed = await parseFeed(atom);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].isoDate, '2026-06-01T12:00:00.000Z');
  assert.equal(parsed.items[1].isoDate, undefined);
});

test('fetchFeed : importe un flux Atom malgré une date invalide et un titre XHTML', async () => {
  const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">Flux XHTML</div></title>
  <entry>
    <id>tag:example.com,2026:3</id>
    <title>Article valide sans date</title>
    <published>pas-une-date</published>
    <summary>Résumé de test.</summary>
  </entry>
</feed>`;
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/atom+xml; charset=utf-8' });
    res.end(atom);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const userId = q.run("INSERT INTO users (email, username, display_name, avatar_seed, password_hash) VALUES ('rss@example.com', 'rssuser', 'RSS', 'seed', 'hash')").lastInsertRowid;
    const url = `http://127.0.0.1:${srv.address().port}/atom.xml`;
    const feedId = q.run('INSERT INTO feeds (user_id, url) VALUES (?, ?)', userId, url).lastInsertRowid;
    const feed = q.one('SELECT * FROM feeds WHERE id = ?', feedId);
    const res = await fetchFeed(feed);
    assert.equal(res.error, undefined);
    assert.equal(res.fresh, 1);
    const art = q.one('SELECT title, published_at FROM articles WHERE feed_id = ?', feedId);
    assert.equal(art.title, 'Article valide sans date');
    assert.equal(art.published_at, null);
  } finally {
    srv.close();
  }
});

test('fetchFeed : tolère les balises guid/content:encoded vides avec attributs et id Atom avec attributs', async () => {
  const rss = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Flux RSS atypique</title>
    <item>
      <guid isPermaLink="false"/>
      <title>Premier article</title>
      <link>https://exemple.test/1</link>
      <content:encoded xml:lang="fr"/>
    </item>
    <item>
      <guid isPermaLink="false"/>
      <title>Deuxième article</title>
      <link>https://exemple.test/2</link>
      <description>Résumé normal</description>
    </item>
  </channel>
</rss>`;
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' });
    res.end(rss);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const userId = q.run("INSERT INTO users (email, username, display_name, avatar_seed, password_hash) VALUES ('rss2@example.com', 'rssuser2', 'RSS2', 'seed', 'hash')").lastInsertRowid;
    const url = `http://127.0.0.1:${srv.address().port}/rss.xml`;
    const feedId = q.run('INSERT INTO feeds (user_id, url) VALUES (?, ?)', userId, url).lastInsertRowid;
    const feed = q.one('SELECT * FROM feeds WHERE id = ?', feedId);
    const res = await fetchFeed(feed);
    assert.equal(res.error, undefined);
    assert.equal(res.fresh, 2);
    const rows = q.all('SELECT guid, title, summary FROM articles WHERE feed_id = ? ORDER BY guid', feedId);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].guid, 'https://exemple.test/1');
    assert.equal(rows[0].summary, '');
    assert.equal(rows[1].guid, 'https://exemple.test/2');
  } finally {
    srv.close();
  }
});

test('fetchFeed : tronque le titre du flux en base à 120 caractères', async () => {
  const longTitle = 'Titre '.repeat(40);
  const rss = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <title>${longTitle}</title>
    <item>
      <guid>guid-long-title</guid>
      <title>Article</title>
    </item>
  </channel>
</rss>`;
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' });
    res.end(rss);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const userId = q.run("INSERT INTO users (email, username, display_name, avatar_seed, password_hash) VALUES ('rss3@example.com', 'rssuser3', 'RSS3', 'seed', 'hash')").lastInsertRowid;
    const url = `http://127.0.0.1:${srv.address().port}/rss.xml`;
    const feedId = q.run('INSERT INTO feeds (user_id, url) VALUES (?, ?)', userId, url).lastInsertRowid;
    const feed = q.one('SELECT * FROM feeds WHERE id = ?', feedId);
    const res = await fetchFeed(feed);
    assert.equal(res.error, undefined);
    const updated = q.one('SELECT title FROM feeds WHERE id = ?', feedId);
    assert.ok(updated.title.length <= 120, `titre trop long (${updated.title.length})`);
    assert.ok(updated.title.endsWith('…'));
  } finally {
    srv.close();
  }
});

test('fetchFeed : une pièce jointe sans type MIME n’est prise pour une image que si son URL est une image', async () => {
  const rss = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <title>Podcast et photos</title>
    <item>
      <guid>ep-audio</guid>
      <title>Épisode audio sans type</title>
      <enclosure url="https://exemple.test/episode.mp3" length="1024" />
    </item>
    <item>
      <guid>photo-jpg</guid>
      <title>Photo sans type</title>
      <enclosure url="https://exemple.test/photo.jpg?w=800" length="1024" />
    </item>
    <item>
      <guid>photo-frag</guid>
      <title>Photo sans type avec fragment</title>
      <enclosure url="https://exemple.test/photo.jpg#preview" length="1024" />
    </item>
  </channel>
</rss>`;
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' });
    res.end(rss);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const userId = q.run("INSERT INTO users (email, username, display_name, avatar_seed, password_hash) VALUES ('rss4@example.com', 'rssuser4', 'RSS4', 'seed', 'hash')").lastInsertRowid;
    const url = `http://127.0.0.1:${srv.address().port}/rss.xml`;
    const feedId = q.run('INSERT INTO feeds (user_id, url) VALUES (?, ?)', userId, url).lastInsertRowid;
    const feed = q.one('SELECT * FROM feeds WHERE id = ?', feedId);
    const res = await fetchFeed(feed);
    assert.equal(res.error, undefined);
    const audio = q.one("SELECT image_url, media_url FROM articles WHERE feed_id = ? AND guid = 'ep-audio'", feedId);
    assert.equal(audio.image_url, null);
    assert.equal(audio.media_url, 'https://exemple.test/episode.mp3');
    const photo = q.one("SELECT image_url, media_url FROM articles WHERE feed_id = ? AND guid = 'photo-jpg'", feedId);
    assert.equal(photo.image_url, 'https://exemple.test/photo.jpg?w=800');
    assert.equal(photo.media_url, null);
    const photoFrag = q.one("SELECT image_url, media_url FROM articles WHERE feed_id = ? AND guid = 'photo-frag'", feedId);
    assert.equal(photoFrag.image_url, 'https://exemple.test/photo.jpg#preview');
    assert.equal(photoFrag.media_url, null);
  } finally {
    srv.close();
  }
});
