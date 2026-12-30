// Participation aux statistiques communes : rien ne part sans accord, et le retrait efface l'instance.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-stats-'));
const received = [];
let answer = 200;
let central;
let server;
let base;

const wait = async (ok) => {
  for (let i = 0; i < 100; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail('délai dépassé');
};
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));

function client() {
  let cookie = '';
  return async (method, url, body) => {
    const res = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', 'x-solocial': '1', cookie }, body: body && JSON.stringify(body) });
    const set = res.headers.getSetCookie()[0];
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
const signup = (c, name) => c('POST', '/auth/register', { name, email: `${name}@exemple.org`, password: 'trois mots sans lien 42' });

async function start(url) {
  const probe = net.createServer();
  const port = await listen(probe);
  await new Promise((r) => probe.close(r));
  base = `http://127.0.0.1:${port}/api`;
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, APP_SECRET: 'x'.repeat(40), PRICES_URL: '', SETUP_CODE: '', BASE_PATH: '/', SECURE_COOKIES: 'false', ALLOW_REGISTRATION: 'true', TELEMETRY_URL: url },
    stdio: 'ignore',
  });
  await wait(() => fetch(`${base}/about`).then((r) => r.ok, () => false));
}
async function stop() {
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
}

let url;
const admin = client();
const member = client();
const PATH = '/admin/instance/telemetry';

before(async () => {
  central = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      received.push(JSON.parse(raw));
      res.writeHead(answer, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: answer === 200 }));
    });
  });
  url = `http://127.0.0.1:${await listen(central)}/`;
  await start(url);
});
after(async () => {
  await stop();
  await new Promise((r) => central.close(r));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('la question est posée au seul administrateur, et rien ne part avant sa réponse', async () => {
  assert.equal((await signup(admin, 'admin')).data.telemetryAsk, true);
  assert.equal((await signup(member, 'membre')).data.telemetryAsk, false);
  for (const c of [member, client()]) {
    assert.ok([401, 403].includes((await c('GET', PATH)).status));
    assert.ok([401, 403].includes((await c('POST', PATH, { enabled: true })).status));
  }
  assert.equal((await admin('POST', PATH, { enabled: 'oui' })).status, 400);
  assert.equal((await admin('POST', PATH, {})).status, 400);
  const s = (await admin('GET', PATH)).data;
  assert.equal(s.enabled, false);
  assert.deepEqual({ ...s.figures, version: '' }, { app: 'solocial', version: '', comptes: 2, actifs_30j: 2 });
  assert.equal(received.length, 0);
});

test('non : la question ne revient pas, rien ne part', async () => {
  assert.equal((await admin('POST', PATH, { enabled: false })).data.enabled, false);
  assert.equal((await admin('GET', '/auth/me')).data.telemetryAsk, false);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(received.length, 0);
});

test('oui : un seul envoi, avec les seuls chiffres annoncés', async () => {
  await admin('POST', PATH, { enabled: true });
  await wait(async () => (await admin('GET', PATH)).data.lastSentAt);
  await admin('POST', PATH, { enabled: true });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(received.length, 1);
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const { instance, ...rest } = received[0];
  assert.match(instance, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.deepEqual(rest, { app: 'solocial', version, comptes: 2, actifs_30j: 2 });
});

test('arrêt : l’instance demande son retrait, et un nouvel accord prend un autre numéro', async () => {
  await admin('POST', PATH, { enabled: false });
  await wait(() => received.length === 2);
  assert.deepEqual(received[1], { instance: received[0].instance, retirer: true });
  await new Promise((r) => setTimeout(r, 100));
  await admin('POST', PATH, { enabled: true });
  await wait(() => received.length === 3);
  assert.notEqual(received[2].instance, received[0].instance);
});

test('service central en panne : l’application répond, le choix est gardé', async () => {
  answer = 500;
  await admin('POST', PATH, { enabled: false });
  await wait(() => received.length === 4);
  await admin('POST', PATH, { enabled: true });
  const s = (await admin('GET', PATH)).data;
  assert.equal(s.enabled, true);
  assert.equal(s.lastSentAt, null);
});

test('TELEMETRY_URL vide : ni question, ni envoi', async () => {
  await stop();
  const n = received.length;
  await start('');
  const s = (await admin('GET', PATH)).data;
  assert.equal(s.available, false);
  await admin('POST', PATH, { enabled: true });
  assert.equal((await admin('GET', '/auth/me')).data.telemetryAsk, false);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(received.length, n);
});
