// Infomaniak (Suisse), branché comme serveur compatible OpenAI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'infomaniak-'));
process.env.APP_SECRET = 'x'.repeat(40);
process.env.PRICES_URL = '';
const { priceFor } = await import('../src/llm/pricing.js');
const { jsonFormat } = await import('../src/llm/infomaniak.js');

const URL_BASE = 'https://api.infomaniak.com/2/ai/4242/openai/v1';

test('Infomaniak : réponse JSON demandée par un schéma, « json_object » ailleurs', () => {
  const format = jsonFormat(`${URL_BASE}/chat/completions`);
  assert.equal(format.type, 'json_schema');
  assert.equal(format.json_schema.schema.type, 'object');
  for (const url of ['https://api.mistral.ai/v1', 'https://api.infomaniak.com.exemple.org/v1', 'pas une adresse']) {
    assert.deepEqual(jsonFormat(url), { type: 'json_object' });
  }
});

test('Infomaniak : son tarif vaut à son adresse, pas sur un autre serveur', () => {
  const engine = { provider: 'openai_compatible', model: 'mistralai/Mistral-Small-4-119B-2603', base_url: URL_BASE };
  assert.deepEqual(priceFor(engine), { input: 0.25, output: 0.9375, source: 'known' });
  assert.equal(priceFor({ ...engine, base_url: 'https://ia.exemple.ch/v1' }), null);
  assert.equal(priceFor({ ...engine, price_in: 1, price_out: 2 }).source, 'custom');
});

test('Claude : Sonnet 5.6 refuse « disabled », la réflexion se règle par l’effort', async (t) => {
  const { complete } = await import('../src/llm/providers/anthropic.js');
  const bodies = {};
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies[body.model] = body;
    return Response.json({ content: [{ type: 'text', text: '{}' }], usage: {} });
  });
  for (const model of ['claude-sonnet-5', 'claude-sonnet-5-5', 'claude-sonnet-5-6']) await complete({ apiKey: 'k', model }, { system: 's', prompt: 'p', maxTokens: 300 });
  assert.deepEqual(bodies['claude-sonnet-5'].thinking, { type: 'disabled' });
  assert.deepEqual(bodies['claude-sonnet-5-5'].thinking, { type: 'between_tools' });
  assert.equal(bodies['claude-sonnet-5-6'].thinking, undefined);
  assert.deepEqual(bodies['claude-sonnet-5-6'].output_config, { effort: 'low' });
});
