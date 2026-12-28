// Nouvelles fonctionnalités économes en jetons : posts entre humains, sondages, favoris, réactions, résumés en cache, reset mot de passe.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-new-'));
const port = 4200 + Math.floor(Math.random() * 90);
const base = `http://127.0.0.1:${port}/api`;
let server;
let site;
let siteUrl;
let logs = '';

const rss = () => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel><title>Podcast &amp; Actus</title><link>${siteUrl}/</link><description>Test</description>
<item>
  <title>Épisode 1 : La sobriété numérique</title>
  <link>${siteUrl}/ep1</link>
  <guid>ep1</guid>
  <pubDate>${new Date(Date.now() - 3600_000).toUTCString()}</pubDate>
  <description>Un épisode sur l'économie de jetons et les architectures légères.</description>
  <enclosure url="${siteUrl}/audio.mp3" type="audio/mpeg" length="12345" />
</item>
<item>
  <title>Titre seul</title>
  <link>${siteUrl}/vide</link>
  <guid>vide</guid>
  <pubDate>${new Date(Date.now() - 7200_000).toUTCString()}</pubDate>
</item>
</channel></rss>`;

function client() {
  let cookie = '';
  return async (method, p, body, headers = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'content-type': 'application/json', 'x-solocial': '1', cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, json };
  };
}

before(async () => {
  site = http.createServer((req, res) => {
    if (req.url === '/feed.xml') {
      res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' });
      return res.end(rss());
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  siteUrl = `http://127.0.0.1:${site.address().port}`;

  server = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      SECRET_FILE: path.join(dataDir, '.secret'),
      ALLOW_PRIVATE_URLS: 'true',
      FEED_INTERVAL_MIN: '60',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => (logs += d));
  server.stderr.on('data', (d) => (logs += d));
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    if (server.exitCode !== null) break;
    try {
      const r = await fetch(`${base}/about`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Le serveur n'a pas démarré :\n${logs}`);
});

after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }
  site?.close();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('nouvelles fonctionnalités économes en jetons de bout en bout', async () => {
  const host = client();
  const reg = await host('POST', '/auth/register', { email: 'host@test.local', name: 'Alice', password: 'password123' });
  assert.equal(reg.status, 201);

  // 1. Post « Sans les membres IA » fonctionne même sans moteur IA configuré (0 jeton)
  const noAiPost = await host('POST', '/posts', { content: 'Note perso sans IA', noAi: true });
  assert.equal(noAiPost.status, 201);
  assert.equal(noAiPost.json.post.noAi, true);

  // Active le mode démo pour tester les personas, sondages et résumés
  const ai = await host('POST', '/settings/ai/keys', { provider: 'demo' });
  assert.equal(ai.status, 201);

  // 2. Sondage : validation des options + votes locaux + vote humain + changement d'avis
  const badPoll1 = await host('POST', '/posts', { content: 'Sondage invalide', poll: { options: ['Oui', 'oui'] } });
  assert.equal(badPoll1.status, 400);
  const badPoll2 = await host('POST', '/posts', { content: 'Trop d options', poll: { options: ['1', '2', '3', '4', '5'] } });
  assert.equal(badPoll2.status, 400);

  const pollPost = await host('POST', '/posts', {
    content: 'Quel format préférez-vous ?',
    poll: { options: ['Court', 'Long'] },
  });
  assert.equal(pollPost.status, 201);
  assert.equal(pollPost.json.post.poll.options.length, 2);
  // Un sondage fraîchement publié commence à 0 vote (les votes IA arrivent progressivement en tâche de fond).
  assert.equal(pollPost.json.post.poll.totalVotes, 0);
  const pid = pollPost.json.post.id;

  const badVote = await host('POST', `/posts/${pid}/vote`, { optionIndex: 9 });
  assert.equal(badVote.status, 400);

  const vote = await host('POST', `/posts/${pid}/vote`, { optionIndex: 0 });
  assert.equal(vote.status, 200);
  assert.equal(vote.json.poll.myVote, 0);
  const totalAfterFirstVote = vote.json.poll.totalVotes;
  assert.ok(totalAfterFirstVote >= 1);

  const changeVote = await host('POST', `/posts/${pid}/vote`, { optionIndex: 1 });
  assert.equal(changeVote.status, 200);
  assert.equal(changeVote.json.poll.myVote, 1);
  assert.equal(changeVote.json.poll.totalVotes, totalAfterFirstVote);

  // 3. Favoris de posts (0 jeton)
  const bm1 = await host('POST', `/posts/${pid}/bookmark`);
  assert.equal(bm1.status, 200);
  assert.equal(bm1.json.bookmarked, true);

  const saved = await host('GET', '/posts?saved=1');
  assert.equal(saved.status, 200);
  assert.equal(saved.json.posts.length, 1);
  assert.equal(saved.json.posts[0].id, pid);

  const bm2 = await host('POST', `/posts/${pid}/bookmark`);
  assert.equal(bm2.json.bookmarked, false);

  // 4. Réactions émojis (0 jeton)
  const badReact = await host('POST', `/posts/${pid}/react`, { emoji: '💩' });
  assert.equal(badReact.status, 400);

  const r1 = await host('POST', `/posts/${pid}/react`, { emoji: '🔥' });
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.json.reactions, [{ emoji: '🔥', count: 1, mine: true }]);

  const r2 = await host('POST', `/posts/${pid}/react`, { emoji: '🔥' });
  assert.equal(r2.json.reactions.length, 0);

  // 5. Flux RSS avec enclosure média + résumé IA en cache + synthèse des non lus
  const feed = await host('POST', '/feeds', { url: `${siteUrl}/feed.xml`, category: 'Tech' });
  assert.equal(feed.status, 201);

  let arts;
  for (let i = 0; i < 30; i++) {
    arts = await host('GET', '/articles?view=all');
    if (arts.json.articles?.length) break;
    await new Promise((r) => setTimeout(r, 80));
  }
  assert.equal(arts.status, 200);
  const ep = arts.json.articles[0];
  assert.ok(ep, 'Article non importé à temps');
  assert.equal(ep.media?.url, `${siteUrl}/audio.mp3`);
  assert.equal(ep.media?.type, 'audio/mpeg');

  const sum1 = await host('POST', `/articles/${ep.id}/summary`);
  assert.equal(sum1.status, 200);
  assert.equal(sum1.json.cached, false);
  assert.ok(sum1.json.summary.length > 5);

  const sum2 = await host('POST', `/articles/${ep.id}/summary`);
  assert.equal(sum2.status, 200);
  assert.equal(sum2.json.cached, true);
  assert.equal(sum2.json.summary, sum1.json.summary);

  // Page illisible et aucun texte dans le flux : refus, rien n'est mis en cache.
  const bare = arts.json.articles.find((a) => a.title === 'Titre seul');
  assert.equal((await host('POST', `/articles/${bare.id}/summary`)).status, 422);
  assert.equal((await host('GET', `/articles/${bare.id}`)).json.article.aiSummary, null);
  // Page illisible, texte du flux seul : le résumé n'est pas enregistré en base.
  assert.equal((await host('GET', `/articles/${ep.id}`)).json.article.aiSummary, null);

  const dig = await host('POST', '/articles/digest', {});
  assert.equal(dig.status, 200);
  assert.equal(dig.json.cached, false);
  assert.ok(dig.json.count >= 1);
  assert.ok(dig.json.digest.includes('sobriété numérique'));

  const dig2 = await host('POST', '/articles/digest', {});
  assert.equal(dig2.status, 200);
  assert.equal(dig2.json.cached, true);
  assert.equal(dig2.json.digest, dig.json.digest);

  // Partage manuel d'un article dans le fil (sans IA)
  const shareArt = await host('POST', '/posts', { content: 'À écouter absolument !', articleId: ep.id, noAi: true });
  assert.equal(shareArt.status, 201);
  assert.equal(shareArt.json.post.article?.id, ep.id);
  assert.equal(shareArt.json.post.noAi, true);

  const badArt = await host('POST', '/posts', { content: 'Inexistant', articleId: '00000000-0000-4000-8000-000000000000', noAi: true });
  assert.equal(badArt.status, 404);

  // 6. Invitation d'un proche + lien de réinitialisation de mot de passe par l'hôte
  const inv = await host('POST', '/bubble/invites', { maxUses: 1, days: 1 });
  assert.equal(inv.status, 201);

  const proche = client();
  const preg = await proche('POST', '/auth/register', { email: 'bob@test.local', name: 'Bob', password: 'oldpassword', invite: inv.json.token });
  assert.equal(preg.status, 201);
  const bobId = preg.json.user.id;

  const rstLink = await host('POST', `/bubble/members/${bobId}/reset-link`);
  assert.equal(rstLink.status, 201);
  const resetToken = rstLink.json.token;

  const bob2 = client();
  const checkRst = await bob2('GET', `/auth/reset/${resetToken}`);
  assert.equal(checkRst.status, 200);
  assert.equal(checkRst.json.name, 'Bob');

  const shortPwd = await bob2('POST', `/auth/reset/${resetToken}`, { password: '123' });
  assert.equal(shortPwd.status, 400);

  const doRst = await bob2('POST', `/auth/reset/${resetToken}`, { password: 'newpassword123' });
  assert.equal(doRst.status, 200);

  // L'ancien mot de passe ne marche plus, le nouveau oui
  const oldLogin = await client()('POST', '/auth/login', { email: 'bob@test.local', password: 'oldpassword' });
  assert.equal(oldLogin.status, 401);
  const newLogin = await client()('POST', '/auth/login', { email: 'bob@test.local', password: 'newpassword123' });
  assert.equal(newLogin.status, 200);

  // Le lien est à usage unique
  const reuseRst = await bob2('GET', `/auth/reset/${resetToken}`);
  assert.equal(reuseRst.status, 404);
});
