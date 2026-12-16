// Traits des membres : casting varié, répartition des niveaux d'écho et choix des angles de commentaire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ARCHETYPES, ANGLES, HOSTILE_ANGLES, ECHO_MIN, ECHO_MAX, isHostile,
  makeSlots, spreadEchoes, chooseAngle, randomTraits,
} from '../src/services/traits.js';

test('makeSlots : archétypes uniques tant que le catalogue suffit, et bornes respectées', () => {
  const slots = makeSlots(10);
  assert.equal(slots.length, 10);
  assert.equal(new Set(slots.map((s) => s.archetype)).size, 10);
  for (const s of slots) {
    assert.ok(ARCHETYPES.includes(s.archetype));
    assert.ok(s.agreeableness >= 5 && s.agreeableness <= 98, String(s.agreeableness));
    assert.ok(s.age >= 18 && s.age <= 75, String(s.age));
  }
});

test('makeSlots : évite les archétypes déjà pris et déborde sans planter quand il en manque', () => {
  const taken = ARCHETYPES.slice(0, 3);
  const slots = makeSlots(ARCHETYPES.length - 3, taken);
  assert.ok(slots.every((s) => !taken.includes(s.archetype)));
  const many = makeSlots(ARCHETYPES.length + 5);
  assert.equal(many.length, ARCHETYPES.length + 5);
  assert.ok(many.every((s) => ARCHETYPES.includes(s.archetype)));
  assert.deepEqual(makeSlots(0), []);
});

test('randomTraits : une fiche complète', () => {
  const t = randomTraits();
  assert.ok(ARCHETYPES.includes(t.archetype));
  assert.equal(typeof t.register, 'string');
  assert.equal(typeof t.lengthPref, 'string');
});

test('spreadEchoes : n entiers bornés, la majorité près du curseur, le reste à l’écart', () => {
  for (const cursor of [-5, 0, 50, 100, 250]) {
    const values = spreadEchoes(20, cursor);
    assert.equal(values.length, 20);
    const c = Math.min(ECHO_MAX, Math.max(ECHO_MIN, cursor));
    for (const v of values) {
      assert.ok(Number.isInteger(v) && v >= ECHO_MIN && v <= ECHO_MAX, `${cursor} → ${v}`);
    }
    assert.equal(values.filter((v) => Math.abs(v - c) <= 3).length, 16, `curseur ${cursor}`);
    assert.ok(values.filter((v) => Math.abs(v - c) > 10).length >= 4, `curseur ${cursor}`);
  }
  assert.deepEqual(spreadEchoes(0, 50), []);
});

test('isHostile : seuil à -2', () => {
  assert.equal(isHostile(-2), true);
  assert.equal(isHostile(-5), true);
  assert.equal(isHostile(-1), false);
  assert.equal(isHostile(50), false);
});

test('chooseAngle : un membre hostile n’a que des angles hostiles', () => {
  for (let i = 0; i < 100; i++) {
    assert.ok(HOSTILE_ANGLES.includes(chooseAngle({ echo_level: -5, agreeableness: 50 }, { aboutUser: true })));
  }
});

test('chooseAngle : jamais d’angle réservé au mode hostile hors mode hostile', () => {
  for (let i = 0; i < 300; i++) {
    const a = chooseAngle({ echo_level: 50, agreeableness: 50 });
    assert.ok(ANGLES[a] && !ANGLES[a].hostileOnly, a);
  }
});

test('chooseAngle : évite les angles déjà pris et se rabat sur le lot complet quand tous le sont', () => {
  const only = ['humour', 'question', 'fait'];
  for (let i = 0; i < 50; i++) {
    assert.ok(['question', 'fait'].includes(chooseAngle({ agreeableness: 50 }, { only, used: ['humour'] })));
    assert.ok(only.includes(chooseAngle({ agreeableness: 50 }, { only, used: only })));
  }
});

test('chooseAngle : sous le post de l’utilisateur, l’écho élevé penche vers l’accord', (t) => {
  // Tirages déterministes : la même grille régulière de 2000 valeurs pour chaque niveau d'écho.
  const share = (echo) => {
    let i = 0;
    const mock = t.mock.method(Math, 'random', () => (i++ + 0.5) / 2000);
    let agree = 0;
    for (let k = 0; k < 2000; k++) {
      if (ANGLES[chooseAngle({ echo_level: echo, agreeableness: 50 }, { aboutUser: true })].pol > 0.3) agree++;
    }
    mock.mock.restore();
    return agree / 2000;
  };
  assert.ok(share(100) > share(0) + 0.1);
});

test('chooseAngle : valeurs par défaut quand le membre n’a ni écho ni accord', () => {
  assert.ok(ANGLES[chooseAngle({})]);
});
