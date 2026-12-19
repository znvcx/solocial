// Choix du modèle : la liste vient du fournisseur, les tarifs du catalogue public (ici, deux faux serveurs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-models-'));
const listen = (handler) => new Promise((resolve) => {
  const s = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(s));
});
const json = (res, body) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
};
const keys = [];
const pricesAuth = [];
let provider;
let catalogue;
let server;
let base;
let baseUrl;
let cookie = '';
let logs = '';

const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-solocial': '1', cookie }, body: body && JSON.stringify(body) });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return { status: res.status, data: await res.json().catch(() => null) };
};

before(async () => {
  provider = await listen((req, res) => {
    keys.push(req.headers.authorization || '');
    json(res, { data: [{ id: 'zeta' }, { id: 'text-embedding-1' }, { id: 'alpha' }] });
  });
  catalogue = await listen((req, res) => {
    pricesAuth.push(req.headers.authorization || req.headers['x-api-key'] || '');
    json(res, { data: [{ id: 'anthropic/claude-opus-5.5', pricing: { prompt: '0.000003', completion: '0.000015' } }, { id: 'mistralai/mistral-nemo', is_open_weight: true, pricing: { prompt: '0.00000001', completion: '0.00000001' } }] });
  });
  baseUrl = `http://127.0.0.1:${provider.address().port}/v1`;
  const probe = await listen(() => {});
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  base = `http://127.0.0.1:${port}/api`;
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, APP_SECRET: 'x'.repeat(40), ALLOW_PRIVATE_URLS: 'true', PRICES_URL: `http://127.0.0.1:${catalogue.address().port}/models` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => (logs += d));
  server.stderr.on('data', (d) => (logs += d));
  for (let i = 0; i < 200 && server.exitCode === null; i++) {
    try {
      await fetch(`${base}/auth/me`);
      const r = await call('POST', '/auth/register', { email: 'a@example.org', name: 'Alice', password: 'motdepasse-solide-42' });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      return;
    } catch (err) {
      if (err instanceof assert.AssertionError) throw err;
    }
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
  for (const s of [provider, catalogue]) {
    s?.closeAllConnections();
    s?.close();
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('la liste vient du fournisseur, sans les modèles qui ne conversent pas', async () => {
  const r = await call('POST', '/settings/ai/models', { provider: 'openai_compatible', baseUrl, apiKey: 'cle-secrete-1' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.models.map((m) => m.id), ['alpha', 'zeta']);
  assert.equal(keys.at(-1), 'Bearer cle-secrete-1');
  assert.ok(pricesAuth.length && pricesAuth.every((a) => a === ''), 'aucune clé ne part vers le catalogue');
  assert.equal((await call('POST', '/settings/ai/models', { provider: 'anthropic' })).status, 400, 'sans clé, pas de liste');
});

test('la clé enregistrée relit la liste, mais ne part pas vers une autre adresse', async () => {
  const add = await call('POST', '/settings/ai/keys', { provider: 'openai_compatible', model: 'alpha', baseUrl, apiKey: 'cle-secrete-2' });
  assert.equal(add.status, 201, JSON.stringify(add.data));
  const id = add.data.keyId;
  await call('POST', '/settings/ai/models', { provider: 'openai_compatible', baseUrl, key: id });
  assert.equal(keys.at(-1), 'Bearer cle-secrete-2');
  await call('POST', '/settings/ai/models', { provider: 'openai_compatible', baseUrl: baseUrl.replace('/v1', '/ailleurs'), key: id });
  assert.equal(keys.at(-1), '');
});

test('le tarif du catalogue passe devant la grille', async () => {
  const add = await call('POST', '/settings/ai/keys', { provider: 'anthropic', model: 'claude-opus-5-5', apiKey: 'cle-bidon-longue' });
  const e = add.data.keys.find((k) => k.id === add.data.keyId);
  assert.deepEqual(e.price, { input: 3, output: 15, source: 'openrouter' });
});
