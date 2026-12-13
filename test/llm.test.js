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
    assert.deepEqual([sent.max_tokens, sent.thinking, sent.output_config], [4416, undefined, { effort: 'low' }]);
    await ask('claude-haiku-4-5');
    assert.deepEqual([sent.max_tokens, sent.thinking, sent.output_config], [320, undefined, undefined]);
    reply = { content: [{ type: 'thinking', thinking: '' }], stop_reason: 'max_tokens' };
    await assert.rejects(() => ask('claude-haiku-5-5'), (err) => err.badOutput && /coupée/.test(err.message));
  } finally {
    globalThis.fetch = origFetch;
  }
});
