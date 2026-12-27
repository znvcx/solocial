// Parcours de bout en bout sur une base neuve : le serveur tourne dans un processus à part, en mode démo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-test-'));
const port = 3900 + Math.floor(Math.random() * 90);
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
    return { status: res.status, headers: res.headers, data: await res.json().catch(() => null) };
  };
  // Fichier servi hors de l'API (photo de profil…), avec la session de ce client.
  call.file = (p) => fetch(`http://127.0.0.1:${port}/${p}`, { headers: { cookie } });
  return call;
}

async function signUp(call, name = `u${Math.random().toString(36).slice(2, 10)}`) {
  const r = await call('POST', '/auth/register', { email: `${name}@example.com`, name, password: 'motdepasse1' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return name;
}

/** Toutes les clés "id" ou "...Id" d'une réponse doivent être des UUID (aucune clé interne). */
function internalIds(value, where = '') {
  const found = [];
  const walk = (v, p) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
    else if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) {
        if ((k === 'id' || /Id$/.test(k)) && x !== null && !UUID.test(String(x))) found.push(`${p}.${k}=${x}`);
        walk(x, `${p}.${k}`);
      }
  };
  walk(value, where);
  return found;
}

before(async () => {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, APP_SECRET: 'test-secret', ALLOW_PRIVATE_URLS: 'false', PUBLIC_ORIGIN: 'https://social.example.org' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => (logs += d));
  server.stderr.on('data', (d) => (logs += d));
  for (let i = 0; i < 200; i++) {
    if (server.exitCode !== null) break;
    try {
      if ((await fetch(`${base}/about`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Le serveur n'a pas démarré :\n${logs}`);
});

after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
  }
  // Windows libère le fichier de base avec un léger retard.
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('en-têtes de sécurité et API non mise en cache', async () => {
  const r = await client()('GET', '/about');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.match(r.headers.get('content-security-policy'), /object-src 'none'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('x-robots-tag'), 'noindex');
});

test('accueil public, URL canonique et sitemap cohérents', async () => {
  const rootUrl = new URL('/', base);
  const [home, robots, sitemap, alias, missing] = await Promise.all([
    fetch(rootUrl),
    fetch(new URL('robots.txt', rootUrl)),
    fetch(new URL('sitemap.xml', rootUrl)),
    fetch(new URL('index.html', rootUrl), { redirect: 'manual' }),
    fetch(new URL('page-inconnue', rootUrl)),
  ]);
  assert.equal(home.status, 200);
  assert.equal(home.headers.get('x-robots-tag'), null);
  const html = await home.text();
  assert.match(html, /<h1>Un réseau social rien que pour toi\.<\/h1>/);
  assert.match(html, /rel="canonical" href="https:\/\/social\.example\.org\/"/);
  assert.match(html, /property="og:image" content="https:\/\/social\.example\.org\/icons\/icon-512\.png"/);
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /^Sitemap: https:\/\/social\.example\.org\/sitemap\.xml$/m);
  assert.equal(sitemap.status, 200);
  assert.match(await sitemap.text(), /<loc>https:\/\/social\.example\.org\/<\/loc>/);
  assert.equal(alias.status, 301);
  assert.equal(new URL(alias.headers.get('location'), alias.url).href, rootUrl.href);
  assert.equal(missing.status, 404);
});

test('les requêtes qui modifient exigent l’en-tête anti-CSRF', async () => {
  const r = await client()('POST', '/auth/login', { email: 'x', password: 'y' }, { 'x-solocial': '' });
  assert.equal(r.status, 403);
});

test('corps absent ou JSON invalide : erreur 4xx en français, jamais 500', async () => {
  const noBody = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'x-solocial': '1' } });
  assert.equal(noBody.status, 401);
  const broken = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'x-solocial': '1', 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(broken.status, 400);
  assert.equal((await broken.json()).error, 'Requête mal formée (JSON invalide).');
});

test('connexion : bon et mauvais mot de passe, cookie malformé', async () => {
  const call = client();
  const name = await signUp(call);
  assert.equal((await call('POST', '/auth/login', { email: `${name}@example.com`, password: 'mauvais!!' })).status, 401);
  assert.equal((await call('POST', '/auth/login', { email: 'inconnu_zz@example.com', password: 'mauvais!!' })).status, 401);
  assert.equal((await call('POST', '/auth/login', { email: `${name}@example.com`, password: 'motdepasse1' })).status, 200);
  assert.equal((await client()('GET', '/auth/me', undefined, { cookie: 'solocial_sid=%E0%A4%A' })).status, 401);
  assert.equal((await client()('POST', '/auth/register', { email: `${'a'.repeat(250)}@example.com`, name: 'Long', password: 'motdepasse1' }, { 'x-forwarded-for': '203.0.113.8' })).status, 400);
});

test('URL vers le réseau interne refusées', async () => {
  const call = client();
  await signUp(call);
  for (const url of ['http://127.0.0.1/', 'http://[::1]/', 'http://[::ffff:7f00:1]/', 'http://169.254.169.254/latest/meta-data/', 'file:///etc/passwd']) {
    const r = await call('GET', `/feeds/preview?url=${encodeURIComponent(url)}`);
    assert.equal(r.status, 400, `${url} → ${r.status}`);
  }
  const k = await call('POST', '/settings/ai/keys', { provider: 'openai_compatible', model: 'm', baseUrl: 'http://127.0.0.1:11434/v1' });
  assert.equal(k.status, 400);
});

test('parcours démo : casting, post, réactions, aucune clé interne exposée', async () => {
  const call = client();
  await signUp(call);
  assert.equal((await call('POST', '/settings/ai/keys', { provider: 'demo' })).status, 201);
  const post = await call('POST', '/posts', { content: 'Quarante longueurs de crawl à la piscine ce matin !' });
  assert.equal(post.status, 201);

  // Le moteur démo crée le casting puis réagit au post (likes, commentaires) en quelques secondes.
  let personas = [];
  for (let i = 0; i < 40 && personas.length < 10; i++) {
    await new Promise((r) => setTimeout(r, 250));
    personas = (await call('GET', '/personas')).data.personas;
  }
  assert.ok(personas.length >= 10, `casting incomplet (${personas.length})`);

  const responses = {};
  for (const p of ['/auth/me', '/personas', '/posts', '/notifications', '/settings/ai/usage', '/feeds', `/personas/${personas[0].handle}`, `/posts/${post.data.post.id}`]) {
    const r = await call('GET', p);
    assert.equal(r.status, 200, p);
    responses[p] = r.data;
  }
  assert.deepEqual(internalIds(responses), []);
});

test('budget IA et réglages fins : validation, état dans /auth/me, estimations recalculées', async () => {
  const call = client();
  await signUp(call);
  assert.equal((await call('PUT', '/settings/ai/budget', { daily: '-3' })).status, 400);
  const set = await call('PUT', '/settings/ai/budget', { daily: '0', monthly: '12,5' });
  assert.equal(set.status, 200);
  assert.equal(set.data.daily, 0);
  assert.equal(set.data.monthly, 12.5);
  assert.equal(set.data.blocked, 'daily'); // un plafond à 0 coupe tout
  assert.equal((await call('GET', '/auth/me')).data.budget.blocked, 'daily');
  const cleared = await call('PUT', '/settings/ai/budget', { daily: '', monthly: null });
  assert.equal(cleared.data.blocked, null);
  assert.equal(cleared.data.daily, null);

  assert.equal((await call('PUT', '/settings/activity', { verbosity: { posts: 7 } })).status, 400);
  assert.equal((await call('PUT', '/settings/activity', { level: 9 })).status, 400);
  const before = (await call('GET', '/settings/activity')).data;
  assert.equal(before.prefs.posts, 2);
  const quiet = await call('PUT', '/settings/activity', { level: 3, verbosity: { posts: 0, comments: 0, replies: 0 } });
  assert.equal(quiet.status, 200);
  assert.equal(quiet.data.level, 3);
  assert.equal(quiet.data.prefs.posts, 0);
  assert.equal(quiet.data.prefs.length, 1); // les autres réglages ne bougent pas
  assert.equal(quiet.data.levels.find((l) => l.level === 3).llmCalls, 0);
  assert.equal((await call('GET', '/auth/me')).data.user.activityLevel, 3);
});

test('suppression du compte : mot de passe exigé', async () => {
  const call = client();
  const name = await signUp(call);
  assert.equal((await call('DELETE', '/settings/account')).status, 403);
  assert.equal((await call('DELETE', '/settings/account', { password: 'mauvais!!' })).status, 403);
  const ok = await call('DELETE', '/settings/account', { password: 'motdepasse1' });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie') || '', /solocial_sid=;/);
  assert.equal((await call('GET', '/auth/me')).status, 401);
  assert.equal((await client()('POST', '/auth/login', { email: `${name}@example.com`, password: 'motdepasse1' })).status, 401);
});

test('changement de mot de passe : ancien exigé, autres sessions fermées', async () => {
  const a = client();
  const name = await signUp(a);
  const b = client();
  assert.equal((await b('POST', '/auth/login', { email: `${name}@example.com`, password: 'motdepasse1' })).status, 200);
  assert.equal((await a('PUT', '/settings/password', { current: 'mauvais!!', password: 'nouveau-mdp-2' })).status, 403);
  assert.equal((await a('PUT', '/settings/password', { current: 'motdepasse1', password: 'court' })).status, 400);
  assert.equal((await a('PUT', '/settings/password', { current: 'motdepasse1', password: 'nouveau-mdp-2' })).status, 200);
  assert.equal((await a('GET', '/auth/me')).status, 200);
  assert.equal((await b('GET', '/auth/me')).status, 401);
  assert.equal((await client()('POST', '/auth/login', { email: `${name}@example.com`, password: 'motdepasse1' })).status, 401);
  assert.equal((await client()('POST', '/auth/login', { email: `${name}@example.com`, password: 'nouveau-mdp-2' })).status, 200);
  const r = await a('POST', '/settings/sessions/revoke-others');
  assert.equal(r.status, 200);
  assert.equal(r.data.revoked, 1);
  assert.equal((await a('GET', '/auth/me')).status, 200);
});

test('serveur compatible OpenAI : clé seulement en HTTPS, et elle ne suit pas un changement d’adresse', async () => {
  const call = client();
  await signUp(call);
  assert.equal((await call('POST', '/settings/ai/keys', { provider: 'demo' })).status, 201);
  const base = { provider: 'openai_compatible', model: 'm', apiKey: 'sk-secret-1234', rebalance: false };
  assert.equal((await call('POST', '/settings/ai/keys', { ...base, baseUrl: 'http://93.184.215.14/v1' })).status, 400);
  const created = await call('POST', '/settings/ai/keys', { ...base, baseUrl: 'https://93.184.215.14/v1' });
  assert.equal(created.status, 201);
  assert.ok(!JSON.stringify(created.data).includes('sk-secret'), 'la clé ne doit jamais revenir au navigateur');
  assert.equal(created.data.keys.find((k) => k.id === created.data.keyId)?.keyHint, '1234');
  const shortKey = await call('POST', '/settings/ai/keys', {
    provider: 'openai_compatible',
    model: 'm',
    apiKey: 'tok12345',
    baseUrl: 'https://93.184.215.14/v1',
    rebalance: false,
  });
  assert.equal(shortKey.status, 201);
  assert.equal(shortKey.data.keys.find((k) => k.id === shortKey.data.keyId)?.keyHint, null);
  const id = created.data.keyId;
  assert.equal((await call('PATCH', `/settings/ai/keys/${id}`, { baseUrl: 'https://93.184.215.15/v1' })).status, 400);
  assert.equal((await call('PATCH', `/settings/ai/keys/${id}`, { label: 'Renommé' })).status, 200);
  assert.equal((await call('PATCH', `/settings/ai/keys/${id}`, { label: 'Invalide', model: 'autre', priceIn: '2' })).status, 400);
  const afterFailedPatch = await call('GET', '/auth/me');
  const unchanged = afterFailedPatch.data.keys.find((k) => k.id === id);
  assert.equal(unchanged?.customLabel, 'Renommé');
  assert.equal(unchanged?.model, 'm');
  assert.equal((await call('PATCH', `/settings/ai/keys/${id}`, { baseUrl: 'https://93.184.215.15/v1', apiKey: 'sk-secret-5678' })).status, 200);
});

test('HTTPS vu à travers le proxy : cookie Secure et HSTS, même sans SECURE_COOKIES', async () => {
  const plain = await client()('GET', '/about');
  assert.equal(plain.headers.get('strict-transport-security'), null);
  const call = client();
  const name = await signUp(call);
  const r = await call('POST', '/auth/login', { email: `${name}@example.com`, password: 'motdepasse1' }, { 'x-forwarded-proto': 'https' });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /;\s*Secure/i);
  assert.match(r.headers.get('strict-transport-security') || '', /max-age=/);
});

test('npm run backup : copie cohérente de la base, sans le secret', () => {
  const out = path.join(dataDir, 'copie', 'sauvegarde.db');
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/backup.mjs', out], { cwd: root, env: { ...process.env, DATA_DIR: dataDir } });
  const copy = new DatabaseSync(out, { readOnly: true });
  assert.ok(copy.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0);
  copy.close();
  assert.ok(!fs.readdirSync(path.dirname(out)).some((f) => f.includes('secret')));
});

test('photo de profil : compressée en WebP 256 px, nom UUID, ancienne effacée, retrait', async () => {
  const sharp = (await import('sharp')).default;
  const call = client();
  await signUp(call);
  const avatars = path.join(dataDir, 'uploads', 'avatars');
  // Une grande photo JPEG avec des métadonnées EXIF : elle doit ressortir petite, carrée et sans EXIF.
  const photo = await sharp({ create: { width: 1600, height: 900, channels: 3, background: '#c2410c' } })
    .jpeg({ quality: 95 })
    .withExif({ IFD0: { Make: 'TestCam', Copyright: 'secret' } })
    .toBuffer();

  const r = await call('PUT', '/settings/avatar', photo, { 'content-type': 'image/jpeg' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const url = r.data.user.avatar;
  const m = /^uploads\/avatars\/(.+)\.webp$/.exec(url);
  assert.ok(m && UUID.test(m[1]), url);
  const stored = fs.readFileSync(path.join(avatars, `${m[1]}.webp`));
  const meta = await sharp(stored).metadata();
  assert.equal(meta.format, 'webp');
  assert.equal(meta.width, 256);
  assert.equal(meta.height, 256);
  assert.equal(meta.exif, undefined);
  assert.ok(stored.length < photo.length / 2, `${stored.length} octets`);
  assert.equal(r.data.bubble.humans[0].avatar, url);

  const served = await call.file(url);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/webp');
  assert.match(served.headers.get('cache-control'), /private.*immutable/);
  assert.equal(served.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal((await call.file('uploads/avatars/inconnue.webp')).status, 404);
  assert.equal((await call.file('uploads/avatars/..%2F..%2Fsolocial.db')).status, 404);

  // Nouvelle photo : nouveau nom, l'ancien fichier disparaît.
  const r2 = await call('PUT', '/settings/avatar', photo, { 'content-type': 'image/jpeg' });
  assert.notEqual(r2.data.user.avatar, url);
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(fs.existsSync(path.join(avatars, `${m[1]}.webp`)), false);

  const cleared = await call('DELETE', '/settings/avatar');
  assert.equal(cleared.status, 200);
  assert.equal(cleared.data.user.avatar, null);
  await new Promise((done) => setTimeout(done, 100));
  assert.deepEqual(fs.readdirSync(avatars), []);
});

/** PNG réduit à sa signature et à son en-tête IHDR : de quoi annoncer des dimensions sans les payer. */
function pngHeader(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 0, 0, 0, 0], 8); // 8 bits, niveaux de gris
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const idat = zlib.deflateSync(Buffer.alloc(1024));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

test('photo de profil : seuls les vrais JPEG, PNG, WebP, GIF et AVIF passent, et jamais sans session', async () => {
  const sharp = (await import('sharp')).default;
  const call = client();
  await signUp(call);
  const put = (body, type) => call('PUT', '/settings/avatar', body, { 'content-type': type });
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><image href="file:///etc/passwd"/></svg>');
  const tiff = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#000' } }).tiff().toBuffer();
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#000' } }).png().toBuffer();

  // SVG annoncé comme tel : type refusé avant même la lecture du corps.
  assert.equal((await put(svg, 'image/svg+xml')).status, 415);
  // SVG ou TIFF déguisés en PNG : reconnus à leurs premiers octets, refusés sans être décodés.
  for (const body of [svg, tiff, Buffer.from('pas une image')]) {
    const r = await put(body, 'image/png');
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Image refusée/);
  }
  // En-tête PNG suivi de n'importe quoi : refusé par le décodeur.
  assert.equal((await put(Buffer.concat([png.subarray(0, 16), Buffer.alloc(64)]), 'image/png')).status, 400);
  // Bombe de décompression : PNG minuscule annonçant 20 000 × 20 000 pixels.
  const bomb = pngHeader(20000, 20000);
  const big = await put(bomb, 'image/png');
  assert.equal(big.status, 400);
  assert.match(big.data.error, /trop grande/);
  assert.equal((await put(Buffer.alloc(5 * 1024 * 1024, 0xff), 'image/jpeg')).status, 413);
  assert.equal((await call('PUT', '/settings/avatar', png, { 'content-type': 'image/png', 'x-solocial': '' })).status, 403);
  // PNG authentique annoncé en JPEG : accepté, c'est le contenu qui compte.
  assert.equal((await put(png, 'image/jpeg')).status, 200);

  // Sans session : ni envoi (401, corps non lu) ni lecture (404).
  const anon = client();
  assert.equal((await anon('PUT', '/settings/avatar', png, { 'content-type': 'image/png' })).status, 401);
  const url = (await call('GET', '/auth/me')).data.user.avatar;
  assert.equal((await anon.file(url)).status, 404);
  // Quelqu'un d'une autre bulle ne la voit pas non plus.
  const stranger = client();
  // Autre adresse (le serveur fait confiance au proxy local) : la limite d'inscriptions par IP est déjà entamée.
  const reg = await stranger('POST', '/auth/register', { email: 'inconnu@example.com', name: 'Inconnu', password: 'motdepasse1' }, { 'x-forwarded-for': '203.0.113.7' });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  assert.equal((await stranger.file(url)).status, 404);
  assert.equal((await call.file(url)).status, 200);
});
