// Grille tarifaire des moteurs IA (pricing.js) : préfixe le plus long, tarif perso, coût.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { knownPrice, priceFor, costOf, vendorOf } = await import('../src/llm/pricing.js');
const pair = (p) => p && [p.input, p.output];

test('knownPrice : le préfixe le plus long l\'emporte', () => {
  assert.deepEqual(pair(knownPrice('openai', 'gpt-5-mini-2025')), [0.25, 2]);
  assert.deepEqual(pair(knownPrice('openai', 'gpt-5-nano')), [0.05, 0.4]);
  assert.deepEqual(pair(knownPrice('openai', 'gpt-5.1')), [1.25, 10]);
  assert.deepEqual(pair(knownPrice('openai', 'gpt-4o-mini')), [0.15, 0.6]);
  assert.deepEqual(pair(knownPrice('gemini', 'gemini-2.5-flash-lite')), [0.1, 0.4]);
});

test('knownPrice : insensible à la casse, null si inconnu', () => {
  assert.deepEqual(pair(knownPrice('openai', 'GPT-4O')), [2.5, 10]);
  assert.equal(knownPrice('openai', 'modele-inconnu'), null);
  assert.equal(knownPrice('inconnu', 'gpt-4o'), null);
  assert.equal(knownPrice('openai', null), null);
  assert.deepEqual(pair(knownPrice('demo', 'demo')), [0, 0]);
});

test('priceFor : le tarif saisi prime, sinon la grille, sinon null', () => {
  assert.deepEqual(priceFor({ provider: 'openai', model: 'gpt-4o', price_in: 1, price_out: 2 }), { input: 1, output: 2, source: 'custom' });
  assert.deepEqual(priceFor({ provider: 'openai', model: 'gpt-4o', price_in: 0, price_out: 0 }), { input: 0, output: 0, source: 'custom' });
  assert.deepEqual(priceFor({ provider: 'openai', model: 'gpt-4o', price_in: 1, price_out: null }), { input: 2.5, output: 10, source: 'known' });
  assert.equal(priceFor({ provider: 'openai', model: 'zzz' }), null);
});

test('costOf : dollars pour des jetons, null sans tarif', () => {
  assert.equal(costOf({ input: 2, output: 10 }, 1_000_000, 500_000), 7);
  assert.equal(costOf({ input: 2, output: 10 }, 0, 0), 0);
  assert.equal(costOf(null, 100, 100), null);
});

test('vendorOf : l’adresse d’un serveur compatible dit de qui il s’agit', () => {
  assert.equal(vendorOf('openai_compatible', 'https://api.mistral.ai/v1'), 'mistral');
  assert.equal(vendorOf('openai_compatible', 'https://openrouter.ai.exemple.org/v1'), 'openai_compatible');
  assert.equal(vendorOf('openai_compatible', null), 'openai_compatible');
  assert.equal(vendorOf('anthropic', null), 'anthropic');
});
