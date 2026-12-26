// Bus SSE : diffusion, limite par utilisateur, nettoyage des flux fermés ou en erreur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subscribe, emit, isOnline, closeAll, closeSession, closeUser } from '../src/lib/events.js';

function fakeRes(opts = {}) {
  return {
    writableEnded: false,
    destroyed: false,
    chunks: [],
    ended: false,
    write(chunk) {
      if (opts.throwOnWrite) throw new Error('flux cassé');
      this.chunks.push(chunk);
      return true;
    },
    end() {
      this.ended = true;
      this.writableEnded = true;
    },
  };
}

test('subscribe, emit et unsubscribe diffusent et nettoient la présence', () => {
  closeAll();
  const res = fakeRes();
  const unsub = subscribe(1, res);
  assert.equal(isOnline(1), true);
  emit(1, 'post:new', { id: 'abc' });
  assert.equal(res.chunks.length, 1);
  assert.match(res.chunks[0], /^event: post:new\ndata: \{"id":"abc"\}\n\n$/);
  unsub();
  assert.equal(isOnline(1), false);
});

test('emit ignore et retire les flux terminés, détruits ou en erreur sans bloquer les autres', () => {
  closeAll();
  const ended = fakeRes();
  ended.writableEnded = true;
  const broken = fakeRes({ throwOnWrite: true });
  const healthy = fakeRes();

  subscribe(2, ended);
  subscribe(2, broken);
  subscribe(2, healthy);

  emit(2, 'ping', { ok: true });
  assert.equal(ended.chunks.length, 0);
  assert.equal(broken.ended, true);
  assert.equal(healthy.chunks.length, 1);
  assert.equal(isOnline(2), true);

  // Si le dernier flux sain se ferme avant unsubscribe, emit nettoie l'utilisateur.
  healthy.destroyed = true;
  emit(2, 'ping', { ok: false });
  assert.equal(isOnline(2), false);
});

test('subscribe ferme le plus ancien flux au-delà du plafond par utilisateur', () => {
  closeAll();
  const streams = [];
  for (let i = 0; i < 9; i++) {
    const res = fakeRes();
    streams.push(res);
    subscribe(3, res);
  }
  assert.equal(streams[0].ended, true);
  assert.equal(streams[8].ended, false);
  emit(3, 'test', { n: 1 });
  assert.equal(streams[0].chunks.length, 0);
  assert.equal(streams[8].chunks.length, 1);
  closeAll();
  assert.equal(streams[8].ended, true);
  assert.equal(isOnline(3), false);
});

test('closeSession et closeUser ferment uniquement les flux concernés', () => {
  closeAll();
  const s1 = fakeRes();
  const s2 = fakeRes();
  const otherUser = fakeRes();

  subscribe(10, s1, { sessionHash: 'hash-a' });
  subscribe(10, s2, { sessionHash: 'hash-b' });
  subscribe(11, otherUser, { sessionHash: 'hash-c' });

  assert.equal(closeSession('hash-a'), 1);
  assert.equal(s1.ended, true);
  assert.equal(s2.ended, false);
  assert.equal(otherUser.ended, false);
  assert.equal(isOnline(10), true);

  const s3 = fakeRes();
  subscribe(10, s3, { sessionHash: 'hash-d' });
  assert.equal(closeUser(10, { exceptSessionHash: 'hash-d' }), 1);
  assert.equal(s2.ended, true);
  assert.equal(s3.ended, false);
  assert.equal(closeUser(10), 1);
  assert.equal(s3.ended, true);
  assert.equal(isOnline(10), false);
  assert.equal(isOnline(11), true);
  closeAll();
});
