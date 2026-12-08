// Protection des requêtes sortantes (lib/net.js), sans réseau extérieur : le DNS est simulé.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-net-'));
process.env.APP_SECRET = 'test-secret';
const { isPrivateIp, assertPublicUrl, safeGet, safeRequest } = await import('../src/lib/net.js');
const { config } = await import('../src/config.js');
after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

test('isPrivateIp : plages internes bloquées, adresses publiques permises', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1'])
    assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '93.184.215.14', '2a00:1450:4007::1', '::ffff:8.8.8.8']) assert.equal(isPrivateIp(ip), false, ip);
});

test('assertPublicUrl : schémas non http refusés', async () => {
  for (const url of ['file:///etc/passwd', 'ftp://example.com/', 'javascript:alert(1)', 'pas une url'])
    await assert.rejects(assertPublicUrl(url), { status: 400 }, url);
});

test('rebinding DNS : l’adresse est revérifiée au moment de la connexion', async () => {
  let hits = 0;
  const srv = http.createServer((_q, r) => {
    hits++;
    r.end('<rss></rss>');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  const realPromise = dns.promises.lookup;
  const realLookup = dns.lookup;
  // Le domaine répond « public » à la vérification, puis « 127.0.0.1 » à la connexion.
  dns.promises.lookup = async (h, o) => (h === 'rebind.test' ? [{ address: '93.184.215.14', family: 4 }] : realPromise(h, o));
  dns.lookup = (h, o, cb) => (h === 'rebind.test' ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : realLookup(h, o, cb));
  try {
    await assert.rejects(safeGet(`http://rebind.test:${port}/feed`), /réseau local/);
    assert.equal(hits, 0);
  } finally {
    dns.promises.lookup = realPromise;
    dns.lookup = realLookup;
    srv.close();
  }
});

test('safeRequest : réseau local refusé, redirection jamais suivie, réponse plafonnée', async () => {
  const srv = http.createServer((req, r) => {
    if (req.url === '/redirect') {
      r.writeHead(307, { location: 'http://evil.test/steal' });
      return r.end();
    }
    if (req.url === '/big') return r.end('x'.repeat(4096));
    r.setHeader('content-type', 'application/json');
    r.end('{"ok":true}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    await assert.rejects(safeRequest(`${base}/v1`), /réseau local/);
    config.allowPrivateUrls = true;
    assert.deepEqual(await (await safeRequest(`${base}/v1`, { body: '{}' })).json(), { ok: true });
    await assert.rejects(safeRequest(`${base}/redirect`), /redirection refusée/);
    await assert.rejects(safeRequest(`${base}/big`, { maxBytes: 1024 }), /trop volumineuse/);
  } finally {
    config.allowPrivateUrls = false;
    srv.close();
  }
});
