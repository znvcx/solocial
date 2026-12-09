import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { httpError } from '../src/llm/errors.js';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-errors-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';
const { q, db } = await import('../src/db/index.js');
const { subscribe } = await import('../src/lib/events.js');
const { markKeyError, publicKeys, sharedKeys } = await import('../src/services/settings.js');

after(() => {
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function fakeRes(status, body, statusText = 'Bad Request') {
  return {
    status,
    statusText,
    async json() {
      if (body === null) throw new Error('not json');
      return body;
    },
  };
}

test('httpError masque la clé passée et les motifs Bearer / sk- / AIza dans le détail', async () => {
  const customKey = 'mon-secret-tres-prive-999';
  const err = await httpError(
    'openai_compatible',
    fakeRes(500, { error: { message: `Header reçu : Authorization: Bearer tok_abc123 et clé ${customKey}` } }),
    customKey
  );
  assert.equal(err.message.includes(customKey), false);
  assert.equal(err.message.includes('tok_abc123'), false);
  assert.match(err.message, /Bearer \*\*\*/);
  assert.match(err.message, /\*\*\*/);

  const errSk = await httpError(
    'openai',
    fakeRes(400, { message: 'Clé invalide sk-proj-AbCdEfGhIjKlMnOp1234 et AIzaSyAbCdEfGhIjKlMnOpQrStUv' })
  );
  assert.equal(errSk.message.includes('AbCdEfGhIjKlMnOp1234'), false);
  assert.equal(errSk.message.includes('AIzaSyAbCdEfGhIjKlMnOpQrStUv'), false);
  assert.match(errSk.message, /sk-\*\*\*/);
  assert.match(errSk.message, /AIza\*\*\*/);

  const errText = await httpError('anthropic', fakeRes(502, null, `Bad Gateway (${customKey})`), customKey);
  assert.equal(errText.message.includes(customKey), false);
  assert.match(errText.message, /502/);
});

test('sharedKeys et ai:error ne divulguent pas last_error aux proches', () => {
  const ownerId = q.run(
    "INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES ('host@example.com', 'host', 'Host', 'x', 'seed')"
  ).lastInsertRowid;
  q.run('UPDATE users SET bubble_id = ? WHERE id = ?', ownerId, ownerId);
  const friendId = q.run(
    "INSERT INTO users (email, username, display_name, password_hash, avatar_seed, bubble_id) VALUES ('friend@example.com', 'friend', 'Friend', 'x', 'seed', ?)",
    ownerId
  ).lastInsertRowid;
  const keyId = q.run(
    "INSERT INTO ai_keys (user_id, provider, model) VALUES (?, 'openai', 'gpt-test')",
    ownerId
  ).lastInsertRowid;

  const ownerEvents = [];
  const friendEvents = [];
  const parseSse = (list) => ({
    write(frame) {
      const dataLine = frame.split('\n').find((l) => l.startsWith('data: '));
      list.push(JSON.parse(dataLine.slice(6)));
    },
    end() {},
  });
  const unsubOwner = subscribe(ownerId, parseSse(ownerEvents));
  const unsubFriend = subscribe(friendId, parseSse(friendEvents));

  try {
    markKeyError(ownerId, keyId, new Error('Erreur détaillée interne'));

    const ownerView = publicKeys(ownerId);
    assert.equal(ownerView[0].status, 'error');
    assert.equal(ownerView[0].lastError, 'Erreur détaillée interne');

    const friendView = sharedKeys(ownerId);
    assert.equal(friendView[0].status, 'error');
    assert.equal('lastError' in friendView[0], false);

    assert.equal(ownerEvents.length, 1);
    assert.equal(ownerEvents[0].message, 'Erreur détaillée interne');

    assert.equal(friendEvents.length, 1);
    assert.equal('message' in friendEvents[0], false);
  } finally {
    unsubOwner();
    unsubFriend();
  }
});
