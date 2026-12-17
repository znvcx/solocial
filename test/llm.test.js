import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJSON, completeJSON, LLMError } from '../src/llm/index.js';

test('parseJSON lit un objet ou tableau brut ou entouré de balises Markdown', () => {
  assert.deepEqual(parseJSON('{"ok":true}'), { ok: true });
  assert.deepEqual(parseJSON('```json\n{"text":"salut"}\n```'), { text: 'salut' });
  assert.deepEqual(parseJSON('[1, 2]'), [1, 2]);
});

test('parseJSON extrait un bloc Markdown ou JSON même entouré de texte avec crochets', () => {
  const withFence = 'Voici [1] :\n```json\n{"text":"bonjour"}\n```\n[note : relu]';
  assert.deepEqual(parseJSON(withFence), { text: 'bonjour' });

  const withFenceAtEnd = 'Voici [1] :\n```json\n{"text":"fin"}\n```';
  assert.deepEqual(parseJSON(withFenceAtEnd), { text: 'fin' });

  const withUnclosedFence = '```json\n{"text":"tronqué"}';
  assert.deepEqual(parseJSON(withUnclosedFence), { text: 'tronqué' });

  const withTrailingNote = 'Réponse : {"text":"avec } accolade et [crochet]"} [fin]';
  assert.deepEqual(parseJSON(withTrailingNote), { text: 'avec } accolade et [crochet]' });

  const afterBadBrace = 'Attention {brouillon} puis {"ok":true}';
  assert.deepEqual(parseJSON(afterBadBrace), { ok: true });
});

test('parseJSON reste linéaire sur une longue réponse malformée, sans perdre le JSON valide', () => {
  const isBad = (err) => err instanceof LLMError && err.badOutput === true;
  const t0 = performance.now();
  for (const bad of [
    '{'.repeat(1_000_000),
    '[' + '{"a":'.repeat(200_000),
    '['.repeat(500_000) + 'x' + ']'.repeat(500_000),
    '{\\"'.repeat(300_000),
    '["[ "'.repeat(200_000),
  ]) {
    assert.throws(() => parseJSON(bad), isBad);
  }
  assert.ok(performance.now() - t0 < 1500, 'le balayage tolérant doit rester linéaire');

  // Entrées que les tentatives de plafond ou de budget refusaient à tort.
  assert.deepEqual(parseJSON('{'.repeat(5500) + '{"a":1}'), { a: 1 });
  assert.deepEqual(parseJSON('{'.repeat(2100) + '{"a":1}'), { a: 1 });
  assert.deepEqual(parseJSON('x'.repeat(250_000) + ' {"a":1}'), { a: 1 });
  assert.deepEqual(parseJSON('Voici [exemple : {"a":1}'), { a: 1 });
  assert.deepEqual(parseJSON('{brouillon {"ok":true}}'), { ok: true });
  const big = { items: Array.from({ length: 4000 }, (_, i) => ({ id: i, text: `profil ${i}` })) };
  assert.deepEqual(parseJSON('Préambule : ' + JSON.stringify(big) + ' fin'), big);
});

test('parseJSON rejette les primitives JSON et les sorties vides avec badOutput', () => {
  for (const bad of ['', null, 'null', '123', '"texte"', 'true', 'pas du json']) {
    assert.throws(
      () => parseJSON(bad),
      (err) => err instanceof LLMError && err.badOutput === true
    );
  }
});

test('completeJSON masque la clé API dans les erreurs réseau non-LLMError', async () => {
  const origFetch = globalThis.fetch;
  const secret = 'mon-jeton-secret-12345';
  globalThis.fetch = async () => {
    throw new Error(`ECONNREFUSED avec ${secret} et Bearer tok_xyz`);
  };
  try {
    await assert.rejects(
      () => completeJSON({ provider: 'openai', model: 'gpt-test', apiKey: secret }, { system: 's', prompt: 'p' }),
      (err) =>
        err instanceof LLMError &&
        !err.message.includes(secret) &&
        !err.message.includes('tok_xyz') &&
        err.message.includes('***')
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Claude 5 : la réflexion ne mange pas la réponse, et une réponse coupée se dit', async () => {
  const origFetch = globalThis.fetch;
  let sent;
  let reply = { content: [{ type: 'text', text: '{"ok":true}' }], stop_reason: 'end_turn' };
  globalThis.fetch = async (_url, opts) => {
    sent = JSON.parse(opts.body);
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const ask = (model) => completeJSON({ provider: 'anthropic', model, apiKey: 'k' }, { system: 's', prompt: 'p', maxTokens: 320 });
  try {
    await ask('claude-haiku-5-5');
    assert.deepEqual([sent.max_tokens, sent.thinking], [320, { type: 'disabled' }]);
    await ask('claude-sonnet-5-5');
    assert.deepEqual([sent.max_tokens, sent.thinking], [320, { type: 'between_tools' }]);
    await ask('claude-opus-5-5');
    assert.deepEqual([sent.max_tokens, sent.thinking, sent.output_config], [1344, undefined, { effort: 'low' }]);
    await ask('claude-haiku-4-5');
    assert.deepEqual([sent.max_tokens, sent.thinking, sent.output_config], [320, undefined, undefined]);
    reply = { content: [{ type: 'thinking', thinking: '' }], stop_reason: 'max_tokens' };
    await assert.rejects(() => ask('claude-haiku-5-5'), (err) => err.badOutput && /coupée/.test(err.message));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('OpenAI et Gemini : plafond strict sans réflexion, marge bornée sinon', async () => {
  const origFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (_url, opts) => {
    sent = JSON.parse(opts.body);
    const isGemini = _url.includes('generativelanguage.googleapis.com');
    const payload = isGemini
      ? { candidates: [{ content: { parts: [{ text: '{"ok":true}' }] }, finishReason: 'STOP' }] }
      : { choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const askOpenAI = (model) => completeJSON({ provider: 'openai', model, apiKey: 'k' }, { system: 's', prompt: 'p', maxTokens: 220 });
  const askGemini = (model) => completeJSON({ provider: 'gemini', model, apiKey: 'k' }, { system: 's', prompt: 'p', maxTokens: 220 });
  try {
    await askOpenAI('gpt-4o');
    assert.deepEqual([sent.max_completion_tokens, sent.reasoning_effort], [220, undefined]);
    await askOpenAI('gpt-4.1-mini');
    assert.deepEqual([sent.max_completion_tokens, sent.reasoning_effort], [220, undefined]);
    await askOpenAI('gpt-6-luna');
    assert.deepEqual([sent.max_completion_tokens, sent.reasoning_effort], [220, 'none']);
    await askOpenAI('gpt-5-mini');
    assert.deepEqual([sent.max_completion_tokens, sent.reasoning_effort], [1244, 'minimal']);
    await askOpenAI('gpt-6.2-sol');
    assert.deepEqual([sent.max_completion_tokens, sent.reasoning_effort], [1244, undefined]);

    await askGemini('gemini-2.5-flash');
    assert.deepEqual([sent.generationConfig.maxOutputTokens, sent.generationConfig.thinkingConfig], [220, { thinkingBudget: 0 }]);
    await askGemini('gemini-2.0-flash');
    assert.deepEqual([sent.generationConfig.maxOutputTokens, sent.generationConfig.thinkingConfig], [220, undefined]);
    await askGemini('gemini-3.5-flash-lite');
    assert.deepEqual([sent.generationConfig.maxOutputTokens, sent.generationConfig.thinkingConfig], [476, { thinkingLevel: 'minimal' }]);
    await askGemini('gemini-3.1-pro-preview');
    assert.deepEqual([sent.generationConfig.maxOutputTokens, sent.generationConfig.thinkingConfig], [1244, undefined]);
  } finally {
    globalThis.fetch = origFetch;
  }
});
