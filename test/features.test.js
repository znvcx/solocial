// Lecteur RSS et gestion de la bulle, de bout en bout : un faux site sert un flux et une page,
// le serveur tourne à part en mode démo (réseau local autorisé pour joindre le faux site).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-feat-'));
const port = 4100 + Math.floor(Math.random() * 90);
const base = `http://127.0.0.1:${port}/api`;
let server;
let site;
let siteUrl;
let logs = '';
const hits = { feed: 0, notModified: 0 };

const paragraph = 'Le vélo électrique change la façon dont les villes moyennes pensent leurs déplacements quotidiens. ';
const day = 24 * 3600_000;
const rss = () => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel><title>Le Fil Test</title><link>${siteUrl}/</link><description>Flux de test</description>
<item><title>Un long article complet</title><link>${siteUrl}/long</link><guid>long</guid><pubDate>${new Date(Date.now() - 3600_000).toUTCString()}</pubDate>
<description>Résumé court du long article.</description>
<content:encoded><![CDATA[<h2>Intertitre</h2>${`<p>${paragraph.repeat(4)}<a href="/source">une source</a></p>`.repeat(6)}<script>alert(1)</script><ul><li>premier point</li><li>second point</li></ul><img src="/photo.jpg" alt="Photo">]]></content:encoded></item>
<item><title>La crypto s'effondre encore</title><link>${siteUrl}/crypto</link><guid>crypto</guid><pubDate>${new Date(Date.now() - 2 * 3600_000).toUTCString()}</pubDate><description>Les cryptomonnaies chutent.</description></item>
<item><title>Page à extraire</title><link>${siteUrl}/page</link><guid>page</guid><pubDate>${new Date(Date.now() - 3 * 3600_000).toUTCString()}</pubDate><description>Juste un chapeau.</description></item>
<item><title>Vieille nouvelle</title><link>${siteUrl}/vieux</link><guid>vieux</guid><pubDate>${new Date(Date.now() - 30 * day).toUTCString()}</pubDate><description>Il y a un mois.</description></item>
</channel></rss>`;
const page = `<!doctype html><html><head><title>Page à extraire</title></head><body><nav>Accueil · Rubriques</nav>
<article><h1>Page à extraire</h1>${`<p>${'Les jardins partagés reprennent vie au printemps, et les associations de quartier cherchent des bénévoles. '.repeat(3)}</p>`.repeat(8)}</article>
<footer>Mentions légales</footer></body></html>`;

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
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, headers: res.headers, data };
  };
}

async function signUp(call) {
  const name = `u${Math.random().toString(36).slice(2, 10)}`;
  const r = await call('POST', '/auth/register', { email: `${name}@example.com`, name, password: 'motdepasse1' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal((await call('POST', '/settings/ai/keys', { provider: 'demo' })).status, 201);
  return name;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, tries = 60) {
  for (let i = 0; i < tries; i++) {
    const v = await fn();
    if (v) return v;
    await wait(200);
  }
  throw new Error(`délai dépassé : ${label}\n${logs.slice(-2000)}`);
}

before(async () => {
  site = http.createServer((req, res) => {
    if (req.url === '/feed.xml') {
      hits.feed++;
      if (req.headers['if-none-match'] === '"v1"') {
        hits.notModified++;
        res.writeHead(304);
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/rss+xml', etag: '"v1"' });
      return res.end(rss());
    }
    if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(page);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  siteUrl = `http://127.0.0.1:${site.address().port}`;

  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, APP_SECRET: 'test-secret-features', ALLOW_PRIVATE_URLS: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => (logs += d));
  server.stderr.on('data', (d) => (logs += d));
  await until(async () => {
    if (server.exitCode !== null) throw new Error(`Le serveur s'est arrêté prématurément (${server.exitCode}) :\n${logs}`);
    try {
      return (await fetch(`${base}/about`)).ok;
    } catch {
      return false;
    }
  }, 'démarrage du serveur', 120);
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

test('lecteur RSS : non lus, lu, enregistré, texte intégral, filtres, lecture conditionnelle, OPML, recherche', async () => {
  const call = client();
  await signUp(call);
  const added = await call('POST', '/feeds', { url: `${siteUrl}/feed.xml`, category: 'Ville' });
  assert.equal(added.status, 201, JSON.stringify(added.data));
  const feedId = added.data.feed.id;

  // Tous les articles arrivent ; la vieille nouvelle est déjà lue (première lecture de la source).
  const all = await until(async () => {
    const r = await call('GET', '/articles?view=all');
    return r.data.articles.length === 4 && r.data.articles;
  }, 'articles reçus');
  assert.deepEqual(all.map((a) => a.title), ['Un long article complet', "La crypto s'effondre encore", 'Page à extraire', 'Vieille nouvelle']);
  assert.equal(all.find((a) => a.title === 'Vieille nouvelle').read, true);
  let counts = (await call('GET', '/articles/counts')).data;
  assert.equal(counts.unread, 3);
  assert.equal(counts.feeds[feedId], 3);
  assert.equal(counts.categories.Ville, 3);

  // Texte intégral fourni par le flux : blocs propres, script retiré, liens et image résolus.
  const long = all[0];
  assert.equal(long.hasFullText, true);
  const full = (await call('GET', `/articles/${long.id}/full`)).data;
  assert.equal(full.source, 'feed');
  assert.equal(full.blocks[0].t, 'h2');
  assert.ok(!JSON.stringify(full).includes('alert(1)'));
  assert.ok(full.blocks.some((b) => b.t === 'ul' && b.items.length === 2));
  assert.ok(full.blocks.some((b) => b.t === 'img' && b.src === `${siteUrl}/photo.jpg`));
  assert.ok(full.blocks.some((b) => b.x?.some((s) => s.h === `${siteUrl}/source`)));

  // Pagination par curseur : un identifiant absent (supprimé ou d'une autre bulle) ne renvoie pas la première page.
  const missingCursor = await call('GET', '/articles?view=all&before=00000000-0000-4000-8000-000000000000');
  assert.equal(missingCursor.status, 200);
  assert.deepEqual(missingCursor.data.articles, []);
  assert.equal((await call('GET', '/articles?view=all&before=pas-un-uuid')).status, 400);

  // Texte intégral extrait de la page : le menu et le pied de page ne passent pas.
  const pageArt = all.find((a) => a.title === 'Page à extraire');
  const extracted = (await call('GET', `/articles/${pageArt.id}/full`)).data;
  assert.equal(extracted.source, 'page', JSON.stringify(extracted));
  assert.match(JSON.stringify(extracted.blocks), /jardins partagés/);
  assert.doesNotMatch(JSON.stringify(extracted.blocks), /Mentions légales/);

  // Lu, enregistré.
  let r = await call('PATCH', `/articles/${long.id}`, { read: true, starred: true });
  assert.equal(r.data.article.read, true);
  assert.equal(r.data.unread, 2);
  assert.deepEqual((await call('GET', '/articles?view=starred')).data.articles.map((a) => a.id), [long.id]);
  assert.equal((await call('GET', '/articles?view=unread')).data.articles.length, 2);

  // Filtre « mute » : l'article sur la crypto disparaît des listes et des non lus, et revient quand on retire le filtre.
  r = await call('POST', '/feeds/filters', { term: 'Crypto' });
  assert.equal(r.status, 201);
  assert.equal(r.data.filtered, 1);
  assert.equal(r.data.unread, 1);
  assert.ok(!(await call('GET', '/articles?view=all')).data.articles.some((a) => /crypto/i.test(a.title)));
  assert.equal((await call('GET', '/articles?view=filtered')).data.articles.length, 1);
  assert.equal((await call('POST', '/feeds/filters', { term: 'crypto' })).status, 409);
  // Filtre « only » sur la source : seuls les articles qui parlent de jardins restent.
  const only = await call('POST', '/feeds/filters', { term: 'extraire', mode: 'only', feedId });
  assert.equal(only.data.filtered, 3);
  for (const f of only.data.filters) assert.equal((await call('DELETE', `/feeds/filters/${f.id}`)).status, 200);
  assert.equal((await call('GET', '/articles/counts')).data.filtered, 0);

  // Une borne temporelle fournie mais invalide est refusée sans rien marquer.
  for (const bad of ['hier', '2026-12-24', '2026-02-30 12:00:00', 12345, {}]) {
    const rej = await call('POST', '/articles/read-all', { feed: feedId, until: bad });
    assert.equal(rej.status, 400, `until invalide doit renvoyer 400 : ${JSON.stringify(bad)}`);
  }
  assert.ok((await call('GET', '/articles/counts')).data.unread > 0);

  // Tout marquer comme lu, borné à la source (sans borne).
  r = await call('POST', '/articles/read-all', { feed: feedId });
  assert.equal(r.data.unread, 0);

  // Lecture conditionnelle : le serveur répond 304, rien n'est retéléchargé.
  const refresh = await call('POST', `/feeds/${feedId}/refresh`);
  assert.equal(refresh.data.result.notModified, true);
  assert.ok(hits.notModified >= 1);

  // OPML exporté, relisible.
  const opml = await call('GET', '/feeds/opml');
  assert.equal(opml.status, 200);
  assert.match(opml.headers.get('content-disposition'), /attachment/);
  assert.match(opml.data, /<outline text="Ville"/);
  assert.match(opml.data, new RegExp(`xmlUrl="${siteUrl}/feed.xml"`));

  // Recherche sans accents ni casse.
  const found = (await call('GET', `/search?q=${encodeURIComponent('RESUME court')}`)).data;
  assert.deepEqual(found.articles.map((a) => a.title), ['Un long article complet']);
  const byTitle = (await call('GET', `/search?q=${encodeURIComponent('extraire')}`)).data;
  assert.deepEqual(byTitle.articles.map((a) => a.title), ['Page à extraire']);

  // Le fil se filtre par source une fois les articles partagés par les membres.
  const shared = await until(async () => {
    const p = (await call('GET', `/posts?feed=${feedId}`)).data.posts;
    return p.length > 0 && p;
  }, 'partage par un membre', 100);
  assert.ok(shared.every((p) => p.article?.feedId === feedId));
  assert.equal((await call('GET', '/posts?category=Inexistante')).data.posts.length, 0);
});

test('scripts revalidés à chaque chargement : pas de mélange de versions après une mise à jour', async () => {
  const r = await fetch(`http://127.0.0.1:${port}/js/app.js`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  assert.ok(r.headers.get('etag'));
});

test('bulle : modifier et supprimer ses écrits, gérer les membres, sujets, export', async () => {
  const call = client();
  const name = await signUp(call);
  const post = (await call('POST', '/posts', { content: 'Premier essai de jardinage urbain sur mon balcon.' })).data.post;

  // Modifier son post.
  let r = await call('PATCH', `/posts/${post.id}`, { content: 'Premier essai de potager sur mon balcon.' });
  assert.equal(r.status, 200);
  assert.ok(r.data.post.editedAt);
  assert.equal(r.data.post.content, 'Premier essai de potager sur mon balcon.');

  // Commentaire : modifier, puis supprimer avec ses réponses.
  const c = (await call('POST', `/posts/${post.id}/comments`, { content: 'Et les tomates ?' })).data.comment;
  const reply = (await call('POST', `/posts/${post.id}/comments`, { content: 'Je réponds à moi-même.', parentId: c.id })).data.comment;
  r = await call('PATCH', `/posts/comments/${c.id}`, { content: 'Et les tomates cerises ?' });
  assert.equal(r.data.comment.content, 'Et les tomates cerises ?');
  assert.ok(r.data.comment.editedAt);
  assert.deepEqual((await call('GET', '/search?q=potager')).data.posts.map((p) => p.id), [post.id]);
  assert.deepEqual((await call('GET', '/search?q=cerises')).data.comments.map((x) => x.id), [c.id]);
  const before = (await call('GET', `/posts/${post.id}`)).data.post.commentCount;
  r = await call('DELETE', `/posts/comments/${c.id}`);
  assert.equal(r.status, 200);
  assert.ok(r.data.removed.includes(reply.id));
  assert.equal(r.data.commentCount, before - r.data.removed.length);
  const after = (await call('GET', `/posts/${post.id}`)).data;
  assert.ok(!after.comments.some((x) => x.id === c.id || x.id === reply.id));

  // Les membres : casting démo, puis ne plus suivre, sourdine, modifier, exclure, créer.
  const personas = await until(async () => {
    const p = (await call('GET', '/personas')).data.personas;
    return p.length >= 10 && p;
  }, 'casting');
  const [a, b, d] = personas;
  r = await call('PATCH', `/personas/${a.id}`, { followed: false });
  assert.equal(r.data.persona.followed, false);
  r = await call('PATCH', `/personas/${b.id}`, { muted: true, name: 'Nouveau Nom', interests: 'potager, Vélo' });
  assert.equal(r.data.persona.muted, true);
  assert.equal(r.data.persona.name, 'Nouveau Nom');
  assert.deepEqual(r.data.persona.interests, ['potager', 'vélo']);
  assert.equal((await call('PATCH', `/personas/${b.id}`, { interests: '' })).status, 400);
  // Le fil n'affiche plus les posts des membres non suivis ou en sourdine.
  const fil = (await call('GET', '/posts')).data.posts;
  assert.ok(!fil.some((p) => p.author.id === a.id || p.author.id === b.id));

  r = await call('DELETE', `/personas/${d.id}`);
  assert.equal(r.status, 200);
  assert.equal((await call('GET', `/personas/${d.handle}`)).status, 404);
  // Compteurs recalculés : chaque post a autant de commentaires qu'affichés.
  const detail = (await call('GET', `/posts/${post.id}`)).data;
  assert.equal(detail.post.commentCount, detail.comments.length);

  const traits = (await call('GET', '/personas/traits')).data;
  assert.ok(traits.archetypes.length > 10);
  assert.equal((await call('POST', '/personas', { name: 'Zoé', interests: '' })).status, 400);
  r = await call('POST', '/personas', { name: 'Zoé Martin', bio: 'Maraîchère', interests: ['potager', 'climat'], archetype: traits.archetypes[0], agreeableness: 30 });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.persona.handle, 'zoe_martin');
  assert.equal(r.data.persona.agreeableness, 30);

  // Sujet : les posts qui en parlent.
  const topic = (await call('GET', `/posts?topic=${encodeURIComponent('potager')}`)).data.posts;
  assert.ok(topic.some((p) => p.id === post.id));
  assert.equal((await call('GET', `/posts?topic=${encodeURIComponent('astrophysique')}`)).data.posts.length, 0);

  // Apparence : validation et présence dans l'export.
  assert.equal((await call('PUT', '/settings/appearance', { theme: 'lagune', mode: 'dark', accent: '#12867A', colors: { dark: { brume: '#0A1A1A' } } })).status, 200);
  assert.equal((await call('PUT', '/settings/appearance', { theme: 'lagune', mode: 'auto', colors: { light: { encre: 'bleu' } } })).status, 400);

  // Export : tout le compte, sans clé API.
  const exp = await call('GET', '/settings/export');
  assert.equal(exp.status, 200);
  assert.match(exp.headers.get('content-disposition'), new RegExp(`solocial-${name}`));
  assert.equal(exp.data.format, 'solocial-export');
  assert.equal(exp.data.profile.handle, name);
  assert.deepEqual(exp.data.profile.appearance, { theme: 'lagune', mode: 'dark', accent: '#12867a', colors: { dark: { brume: '#0a1a1a' } } });
  assert.ok(exp.data.members.some((m) => m.handle === 'zoe_martin'));
  assert.ok(exp.data.posts.some((p) => p.content === 'Premier essai de potager sur mon balcon.'));
  assert.doesNotMatch(JSON.stringify(exp.data), /api_key|apiKey|password/i);
});
