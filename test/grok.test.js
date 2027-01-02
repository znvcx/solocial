// Grok (xAI) : ce que son API attend de différent d'OpenAI, vérifié contre un faux serveur.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-'));
process.env.APP_SECRET = 'x'.repeat(40);
process.env.ALLOW_PRIVATE_URLS = 'true';
process.env.PRICES_URL = '';
const { PROVIDERS, completeJSON } = await import('../src/llm/index.js');
const { listModels } = await import('../src/llm/models.js');
const { knownPrice } = await import('../src/llm/pricing.js');
const { BASE_URLS, complete } = await import('../src/llm/providers/openai.js');
const { vendorOf } = await import('../src/llm/pricing.js');

// Un faux xAI : il garde la dernière requête et refuse la clé « xai-mauvaise-cle ».
let sent;
const server = http.createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  sent = { url: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null };
  res.setHeader('content-type', 'application/json');
  if (sent.auth === 'Bearer xai-mauvaise-cle') {
    res.statusCode = 400;
    return res.end(JSON.stringify({ code: 'invalid-argument', error: 'Incorrect API key provided. You can obtain an API key from https://console.x.ai.' }));
  }
  if (req.url === '/v1/models') {
    return res.end(JSON.stringify({ data: ['grok-4.7', 'grok-imagine-image-2.0', 'grok-imagine-video', 'grok-voice-3.0', 'grok-4.20-multi-agent-0309', 'grok-4.3'].map((id) => ({ id })) }));
  }
  res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 45 } }));
});
const official = BASE_URLS.xai;
before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  BASE_URLS.xai = `http://127.0.0.1:${server.address().port}/v1`;
});
after(() => {
  server.close();
  server.closeAllConnections();
});

const ask = (model, apiKey = 'xai-bonne-cle') => completeJSON({ provider: 'xai', model, apiKey }, { system: 's', prompt: 'p', maxTokens: 300 });

test('Grok : adresse officielle, réflexion au plus bas selon le modèle', async () => {
  assert.equal(official, 'https://api.grok.com/v1');
  for (const [model, effort] of [['grok-4.3', 'none'], ['grok-4.5', 'low'], ['grok-4.7', 'low'], ['grok-4.20-0309-reasoning', undefined], ['grok-build-0.1', undefined]]) {
    await ask(model);
    assert.equal(sent.url, '/v1/chat/completions');
    assert.equal(sent.auth, 'Bearer xai-bonne-cle');
    assert.equal(sent.body.reasoning_effort, effort, model);
    assert.equal(sent.body.max_completion_tokens, 300);
    assert.equal(sent.body.max_tokens, undefined);
  }
});

test('Grok : la réflexion, comptée dans le seul total, entre dans les jetons de sortie', async () => {
  const { usage } = await complete({ provider: 'xai', model: 'grok-4.7', apiKey: 'xai-bonne-cle', baseUrl: BASE_URLS.xai }, { system: 's', prompt: 'p', maxTokens: 300 });
  assert.deepEqual(usage, { input: 3, output: 42 });
});

test('Grok : une clé fausse (400 chez xAI) est annoncée comme refusée, sans la montrer', async () => {
  for (const run of [() => ask('grok-4.3', 'xai-mauvaise-cle'), () => listModels({ provider: 'xai', apiKey: 'xai-mauvaise-cle' })]) {
    await assert.rejects(run, (err) => err.status === 401 && /refus/.test(err.message) && !err.message.includes('mauvaise'));
  }
});

test('Grok : seuls les modèles de conversation sont proposés, les conseillés d’abord', async () => {
  const models = await listModels({ provider: 'xai', apiKey: 'xai-bonne-cle' });
  assert.deepEqual(models.map((m) => m.id), ['grok-4.3', 'grok-4.7']);
  assert.ok(models.every((m) => m.suggested) && PROVIDERS.xai.models[0] === 'grok-4.3');
});

test('Grok : tarif connu même sans catalogue', () => {
  assert.deepEqual(knownPrice('xai', 'grok-4.3'), { input: 1.25, output: 2.5, source: 'known' });
  assert.deepEqual(knownPrice('xai', 'grok-4.7'), { input: 2, output: 6, source: 'known' });
  for (const host of ['api.grok.com', 'api.x.ai']) assert.equal(vendorOf('openai_compatible', `https://${host}/v1`), 'xai');
});

test('Grok : une base d’avant accepte le fournisseur sans perdre les clés', async () => {
  const file = path.join(process.env.DATA_DIR, 'ancienne.db');
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../src/db/migrate.js');
  const schema = fs.readFileSync(new URL('../src/db/schema.sql', import.meta.url), 'utf8').replace("'xai',", '');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(schema);
  db.exec("INSERT INTO ai_keys (id, user_id, provider, model, api_key_enc, price_in, price_out, uuid) VALUES (7, NULL, 'openai', 'gpt-test', 'v2.x', 1, 2, 'u-7')");
  const add = () => db.exec("INSERT INTO ai_keys (user_id, provider, model) VALUES (NULL, 'xai', 'grok-4.3')");
  assert.throws(add, /CHECK/);
  migrate(db);
  migrate(db); // sans effet la seconde fois
  add();
  assert.deepEqual({ ...db.prepare('SELECT id, provider, model, api_key_enc, price_in, price_out, uuid FROM ai_keys WHERE id = 7').get() },
    { id: 7, provider: 'openai', model: 'gpt-test', api_key_enc: 'v2.x', price_in: 1, price_out: 2, uuid: 'u-7' });
  assert.match(db.prepare("SELECT uuid FROM ai_keys WHERE provider = 'xai'").get().uuid, /^[0-9a-f-]{36}$/);
  assert.throws(() => db.exec("INSERT INTO ai_keys (user_id, provider, model) VALUES (NULL, 'inconnu', 'm')"), /CHECK/);
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  db.close();
});
