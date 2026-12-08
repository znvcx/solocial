// Voix des membres : aucun tiret cadratin dans les textes générés, et une manie stable par membre.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noEmDash } from '../src/lib/util.js';
import { QUIRKS, quirkFor } from '../src/services/traits.js';

test('noEmDash remplace le cadratin par une virgule sans laisser de ponctuation orpheline', () => {
  assert.equal(noEmDash('Non — pas du tout.'), 'Non, pas du tout.');
  assert.equal(noEmDash('Une chose — une seule — compte.'), 'Une chose, une seule, compte.');
  assert.equal(noEmDash('C’est ça —'), 'C’est ça');
  assert.equal(noEmDash('— Oui'), 'Oui');
  assert.equal(noEmDash('Bon — !'), 'Bon!');
  assert.equal(noEmDash('Sans tiret, rien ne change.'), 'Sans tiret, rien ne change.');
  assert.equal(noEmDash(undefined), '');
});

test('noEmDash ne laisse aucun cadratin dans une sortie', () => {
  const out = noEmDash('a — b ― c —— d — e. — f');
  assert.ok(!/[—―]/.test(out), out);
});

test('quirkFor donne toujours la même manie pour le même pseudo, et une manie du catalogue', () => {
  assert.equal(quirkFor('lea_marchand'), quirkFor('lea_marchand'));
  assert.ok(QUIRKS.includes(quirkFor('karim_b')));
  assert.ok(QUIRKS.includes(quirkFor('')));
});
