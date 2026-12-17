import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const publicDir = path.join(root, 'public');
const swSource = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');

function listJsFiles(dir, prefix = 'js') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listJsFiles(path.join(dir, entry.name), rel));
    else if (entry.name.endsWith('.js')) out.push(rel);
  }
  return out;
}

function createHarness() {
  const handlers = {};
  const base = 'https://solocial.test/';
  const abs = (req) => new URL(typeof req === 'string' ? req : req.url, base).href;
  const stores = new Map([
    ['solocial-shell-v3', new Map([[base, new Response('old-shell')], [base + 'js/app.js', new Response('old-app')]])],
  ]);
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const entries = stores.get(name);
      return {
        async addAll(urls) {
          for (const u of urls) entries.set(abs(u), new Response(u));
        },
        async put(req, res) {
          entries.set(abs(req), res);
        },
      };
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(req) {
      for (const items of stores.values()) {
        if (items.has(abs(req))) return items.get(abs(req));
      }
    },
  };
  return { handlers, stores, caches, base };
}

test('sw.js précache toute la coquille et fonctionne hors ligne après mise à jour', async () => {
  const { handlers, stores, caches, base } = createHarness();
  vm.runInNewContext(swSource, {
    self: {
      registration: { scope: base },
      addEventListener: (name, fn) => { handlers[name] = fn; },
      skipWaiting() {},
      clients: { claim() {} },
    },
    caches,
    location: new URL(base),
    URL,
    Response,
    fetch: async () => { throw new Error('offline'); },
  });

  for (const event of ['install', 'activate']) {
    let work;
    handlers[event]({ waitUntil: (p) => { work = p; } });
    await work;
  }

  assert.equal(stores.has('solocial-shell-v3'), false);
  const current = [...stores.values()][0];
  const expected = [
    './',
    'favicon.svg',
    'manifest.webmanifest',
    'css/app.css',
    ...listJsFiles(path.join(publicDir, 'js')),
  ];
  for (const asset of expected) {
    const fileOnDisk = asset === './' ? 'index.html' : asset;
    assert.equal(fs.existsSync(path.join(publicDir, fileOnDisk)), true, `${fileOnDisk} manquant`);
    assert.equal(current.has(new URL(asset, base).href), true, `${asset} absent du précache`);
  }

  // Hors ligne après mise à jour : la navigation et tous les scripts/CSS répondent 200.
  for (const [url, mode] of [[base, 'navigate'], [base + 'css/app.css', 'no-cors'], [base + 'js/theme-boot.js', 'no-cors'], [base + 'js/app.js', 'cors']]) {
    let resPromise;
    handlers.fetch({ request: { method: 'GET', url, mode }, respondWith: (p) => { resPromise = p; } });
    const res = await resPromise;
    assert.equal(res.status, 200, `${url} doit répondre 200 hors ligne`);
  }
});

test('sw.js n’intercepte ni non-GET, ni /api/, ni /uploads/, et ne met pas en cache 206', async () => {
  const { handlers, stores, caches, base } = createHarness();
  vm.runInNewContext(swSource, {
    self: {
      registration: { scope: base },
      addEventListener: (name, fn) => { handlers[name] = fn; },
      skipWaiting() {},
      clients: { claim() {} },
    },
    caches,
    location: new URL(base),
    URL,
    Response,
    fetch: async () => new Response('partial', { status: 206 }),
  });

  for (const [method, url] of [
    ['POST', base],
    ['GET', base + 'api/about'],
    ['GET', base + 'api/stream'],
    ['GET', base + 'uploads/avatars/a.webp'],
  ]) {
    handlers.fetch({
      request: { method, url },
      respondWith: () => assert.fail(`interception inattendue pour ${method} ${url}`),
    });
  }

  let resPromise;
  handlers.fetch({
    request: { method: 'GET', url: base + 'chunk.txt', mode: 'cors' },
    respondWith: (p) => { resPromise = p; },
  });
  const res = await resPromise;
  assert.equal(res.status, 206);
  for (const items of stores.values()) {
    assert.equal(items.has(base + 'chunk.txt'), false);
  }
});
