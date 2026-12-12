// Utilitaires purs (util.js) et règles de filtres de mots-clés (filters.js).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-util-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';
const { norm, jsonParse, stripHtml, truncate, slugHandle, shuffle, rand } = await import('../src/lib/util.js');
const { isFiltered, loadRules, applyFilters } = await import('../src/services/filters.js');
const { q, db } = await import('../src/db/index.js');
after(() => {
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('norm : minuscule, sans accents, espaces retirés, null toléré', () => {
  assert.equal(norm('  Éléphant À L’Île '), 'elephant a l’ile');
  assert.equal(norm(null), '');
  assert.equal(norm(undefined), '');
});

test('jsonParse : valeur de repli si le JSON est invalide', () => {
  assert.deepEqual(jsonParse('{"a":1}', null), { a: 1 });
  assert.deepEqual(jsonParse('{pas du json', []), []);
  assert.equal(jsonParse(undefined, 'x'), 'x');
});

test('stripHtml : retire balises, scripts, styles et décode les entités courantes', () => {
  assert.equal(stripHtml('<p>Salut <b>toi</b></p><script>alert(1)</script><style>p{}</style>'), 'Salut toi');
  assert.equal(stripHtml('Tom &amp; Jerry &quot;ok&quot; &#39;x&#39; &lt;3&nbsp;&gt;'), 'Tom & Jerry "ok" \'x\' <3 >');
  assert.equal(stripHtml(null), '');
});

test('truncate : coupe avec une ellipse, laisse intact un texte court', () => {
  assert.equal(truncate('abcdef', 10), 'abcdef');
  assert.equal(truncate('abcdef', 4), 'abc…');
  assert.equal(truncate('abc def', 5), 'abc…');
  assert.equal(truncate(null, 5), '');
});

test('slugHandle : identifiant ASCII, 18 caractères au plus, repli « membre »', () => {
  assert.equal(slugHandle('Élodie Martin-Dupont'), 'elodie_martin_dupo');
  assert.equal(slugHandle('  !!!  '), 'membre');
  assert.equal(slugHandle(undefined), 'membre');
  assert.ok(slugHandle('a'.repeat(50)).length <= 18);
});

const rule = (term, mode, feedId = null) => ({
  feedId,
  mode,
  re: loadRulesRe(term),
});
// Construit l'expression de la même façon que loadRules, via la base.
function loadRulesRe(term) {
  const user = q.run("INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES (?, ?, 'T', 'x', 's')", `${term}@t.t`, `u_${term}`).lastInsertRowid;
  q.run("INSERT INTO filters (user_id, feed_id, term, mode) VALUES (?, NULL, ?, 'mute')", user, term);
  return loadRules(user)[0].re;
}

test('isFiltered : masquer en début de mot, sans casse ni accents', () => {
  const rules = [rule('crypto', 'mute')];
  assert.equal(isFiltered(rules, 1, 'Le CRYPTOmonnaie bondit', ''), true);
  assert.equal(isFiltered(rules, 1, 'Microcrypto', ''), false);
  assert.equal(isFiltered(rules, 1, 'Rien', 'un résumé crypto'), true);
  assert.equal(isFiltered([], 1, 'crypto', ''), false);
});

test('isFiltered : « ne garder que » et portée par source', () => {
  const only = [rule('café', 'only')];
  assert.equal(isFiltered(only, 1, 'Un CAFE serré', ''), false);
  assert.equal(isFiltered(only, 1, 'Du thé', ''), true);
  const scoped = [rule('thé', 'mute', 7)];
  assert.equal(isFiltered(scoped, 7, 'Du thé', ''), true);
  assert.equal(isFiltered(scoped, 8, 'Du thé', ''), false);
});

test('loadRules : un terme avec des caractères spéciaux n’est pas pris pour une regex', () => {
  const user = q.run("INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES ('s@t.t', 'spe', 'S', 'x', 's')").lastInsertRowid;
  q.run("INSERT INTO filters (user_id, feed_id, term, mode) VALUES (?, NULL, 'c++ (beta', 'mute')", user);
  const rules = loadRules(user);
  assert.equal(isFiltered(rules, 1, 'Du c++ (beta aujourd’hui', ''), true);
  assert.equal(isFiltered(rules, 1, 'Du cccc', ''), false);
});

test('applyFilters : recalcule le drapeau filtered et ne touche pas les autres utilisateurs', () => {
  const mk = (n) => q.run("INSERT INTO users (email, username, display_name, password_hash, avatar_seed) VALUES (?, ?, 'X', 'x', 's')", `${n}@x.x`, n).lastInsertRowid;
  const a = mk('ua');
  const b = mk('ub');
  const feed = (u) => q.run("INSERT INTO feeds (user_id, url, title) VALUES (?, ?, 'F')", u, `https://ex.org/${u}`).lastInsertRowid;
  const fa = feed(a);
  const fb = feed(b);
  const art = (u, f, g, t) => q.run("INSERT INTO articles (user_id, feed_id, guid, title, link) VALUES (?, ?, ?, ?, 'https://ex.org/x')", u, f, g, t).lastInsertRowid;
  const a1 = art(a, fa, 'g1', 'Football ce soir');
  const a2 = art(a, fa, 'g2', 'Jardinage');
  const b1 = art(b, fb, 'g3', 'Football ce soir');
  q.run("INSERT INTO filters (user_id, feed_id, term, mode) VALUES (?, NULL, 'football', 'mute')", a);
  assert.equal(applyFilters(a), 1);
  const f = (id) => q.one('SELECT filtered FROM articles WHERE id = ?', id).filtered;
  assert.equal(f(a1), 1);
  assert.equal(f(a2), 0);
  assert.equal(f(b1), 0);
});

test('shuffle et rand : bornes respectées et tableau d’origine intact', () => {
  const src = [1, 2, 3, 4, 5];
  const out = shuffle(src);
  assert.deepEqual(src, [1, 2, 3, 4, 5]);
  assert.deepEqual([...out].sort((a, b) => a - b), src);
  for (let i = 0; i < 30; i++) {
    const v = rand(3, 7);
    assert.ok(v >= 3 && v <= 7 && Number.isInteger(v));
  }
});

test('isFiltered : mute prime sur only et tolère titre ou résumé null', () => {
  const rules = [rule('science', 'only'), rule('astronomie', 'mute')];
  assert.equal(isFiltered(rules, 1, 'Science et astronomie', null), true);
  assert.equal(isFiltered(rules, 1, 'Science et biologie', null), false);
  assert.equal(isFiltered(rules, 1, null, null), true);
});
