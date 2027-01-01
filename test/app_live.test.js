// Temps réel côté navigateur : app.js est chargé tel quel dans un DOM simulé (linkedom).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';

const flush = () => new Promise((resolve) => setImmediate(resolve));
async function until(cond, what) {
  const end = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`Jamais arrivé : ${what}`);
    await flush();
  }
}

test('une rafale de nouveaux membres ne relit la liste des membres qu’une fois', async (t) => {
  // Minuteurs simulés avant le chargement : ceux d'app.js ne retiennent pas le processus.
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.after(() => mock.timers.reset());

  const dom = parseHTML('<!doctype html><html><head></head><body><div id="app"></div></body></html>');
  const win = new EventTarget();
  const location = { hash: '#/a-propos', origin: 'http://localhost', pathname: '/' };
  Object.assign(win, { matchMedia: () => ({ matches: false, addEventListener() {} }), scrollTo() {} });
  const storage = new Map();
  const streams = [];
  class FakeEventSource {
    static CLOSED = 2;
    constructor() {
      this.handlers = new Map();
      streams.push(this);
    }
    addEventListener(type, fn) {
      this.handlers.set(type, fn);
    }
    close() {}
    emit(type, data) {
      this.handlers.get(type)({ data: JSON.stringify(data) });
    }
  }

  const member = (i) => ({ id: `m${i}`, type: 'persona', handle: `membre${i}`, name: `Membre ${i}`, avatarSeed: `s${i}`, bio: 'bio', interests: [], lastActiveAt: '2020-01-01 00:00:00' });
  const members = Array.from({ length: 10 }, (_, i) => member(i));
  let reads = 0;
  const answers = {
    'api/auth/me': () => ({
      user: { id: 'u1', name: 'Alix', handle: 'alix', avatarSeed: 'a' },
      ai: { provider: 'demo' },
      keys: [],
      interests: [],
      counts: { unread: 0, unreadArticles: 0, feeds: 0, posts: 0 },
      bubble: { isOwner: true, isAdmin: true, humans: [] },
    }),
    'api/personas': () => (reads++, { personas: members }),
  };
  const globals = {
    window: win,
    document: dom.document,
    location,
    CustomEvent: dom.CustomEvent,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) },
    EventSource: FakeEventSource,
    fetch: async (url) => new Response(JSON.stringify(answers[url]?.() ?? {}), { headers: { 'content-type': 'application/json' } }),
  };
  for (const [k, value] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });

  const { refreshPersonas } = await import('../public/js/app.js');
  const { state } = await import('../public/js/state.js');
  assert.equal(typeof refreshPersonas, 'function');
  await until(() => reads === 1 && state.personas.length === 10, 'première lecture des membres');

  state.personas = [];
  reads = 0;
  for (const p of members) streams[0].emit('persona:new', p);
  assert.equal(state.personas.length, 10, 'les nouveaux membres sont connus tout de suite');
  // Un commentaire dans la même rafale partage la même relecture.
  streams[0].emit('comment:new', { postId: 'p1', commentCount: 1 });
  mock.timers.tick(1500);
  await until(() => reads > 0, 'relecture des membres');
  for (let i = 0; i < 20; i++) await flush();
  assert.equal(reads, 1);
  assert.equal(dom.document.querySelectorAll('[data-online] a').length, 6);

  // Une arrivée isolée, plus tard, relit bien la liste.
  streams[0].emit('persona:new', member(11));
  mock.timers.tick(1500);
  await until(() => reads === 2, 'relecture après une arrivée isolée');

  // Un commentaire par seconde ne repousse pas sans fin l'affichage d'un nouveau membre.
  const late = member(12);
  members.unshift(late);
  streams[0].emit('persona:new', late);
  mock.timers.tick(1000);
  streams[0].emit('comment:new', { postId: 'p1', commentCount: 2 });
  mock.timers.tick(1000);
  for (let i = 0; i < 20; i++) await flush();
  assert.equal(reads, 3, 'la relecture a lieu malgré les commentaires');
  assert.ok(dom.document.querySelector('[data-online] a[href="#/@membre12"]'), 'le nouveau membre est dans le panneau');
  // Le commentaire suivant programme bien une nouvelle relecture.
  streams[0].emit('comment:new', { postId: 'p1', commentCount: 3 });
  mock.timers.tick(1500);
  await until(() => reads === 4, 'relecture après le commentaire suivant');
});
