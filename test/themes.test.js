// Thèmes : chaque palette fournie doit rester lisible (contraste WCAG) en clair comme en sombre.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { contrastReport, contrast, mix } from '../public/js/contrast.js';

const css = fs.readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8');
const themesJs = fs.readFileSync(new URL('../public/js/theme.js', import.meta.url), 'utf8');
const routeJs = fs.readFileSync(new URL('../src/routes/settings.js', import.meta.url), 'utf8');

const ids = [...themesJs.matchAll(/\{ id: '([a-z]+)', name:/g)].map((m) => m[1]);

/** Variables d'un bloc [data-theme='x'] (clair) ou [data-theme='x'][data-scheme='dark']. */
function palette(id, dark) {
  const sel = dark ? `[data-theme='${id}'][data-scheme='dark']` : `[data-theme='${id}']`;
  const re = new RegExp(`(?:^|\\n)(?::root, )?${sel.replace(/[[\]]/g, '\\$&')} \\{([^}]*)\\}`);
  const m = css.match(re);
  assert.ok(m, `bloc CSS introuvable : ${sel}`);
  const v = Object.fromEntries([...m[1].matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((x) => [x[1], x[2]]));
  return { brume: v.brume, papier: v.papier, encre: v.encre, ardoise: v.ardoise, lien: v.lien, accent: v.accent, surAccent: v['sur-accent'] };
}

test('thèmes : le client, le serveur et le CSS déclarent les mêmes identifiants', () => {
  assert.ok(ids.length >= 11);
  const server = routeJs.match(/const THEMES = \[([^\]]*)\]/)[1].match(/'([a-z]+)'/g).map((s) => s.slice(1, -1));
  assert.deepEqual([...server].sort(), [...ids].sort());
});

for (const id of ids) {
  for (const dark of [false, true]) {
    test(`thème ${id} (${dark ? 'sombre' : 'clair'}) : textes lisibles`, () => {
      const bad = contrastReport(palette(id, dark)).filter((r) => !r.ok);
      assert.deepEqual(bad.map((r) => `${r.label} : ${r.ratio.toFixed(2)}:1 (min ${r.min})`), []);
    });
  }
}

function statusColors(dark) {
  const sel = dark ? "\\[data-scheme='dark'\\]" : ':root';
  const m = css.match(new RegExp(`(?:^|\\n)${sel} \\{([^}]*)\\}`));
  assert.ok(m, `bloc CSS introuvable : ${sel}`);
  const menthe = m[1].match(/--menthe:\s*(#[0-9a-f]{6})/i)?.[1];
  const ambre = m[1].match(/--ambre:\s*(#[0-9a-f]{6})/i)?.[1];
  assert.ok(menthe && ambre, `--menthe / --ambre introuvables dans ${sel}`);
  return { menthe, ambre };
}

for (const dark of [false, true]) {
  test(`couleurs d'état (${dark ? 'sombre' : 'clair'}) : menthe et ambre lisibles sur tous les thèmes`, () => {
    const { menthe, ambre } = statusColors(dark);
    const bad = [];
    for (const id of ids) {
      const { papier } = palette(id, dark);
      const checks = [
        ['menthe sur carte', contrast(menthe, papier)],
        ['menthe sur pastille', contrast(menthe, mix(menthe, papier, 0.14))],
        ['ambre sur carte', contrast(ambre, papier)],
        ['ambre sur pastille', contrast(ambre, mix(ambre, papier, 0.18))],
      ];
      for (const [label, ratio] of checks) {
        if (ratio < 4.5) bad.push(`${id} (${label}) : ${ratio.toFixed(2)}:1`);
      }
    }
    assert.deepEqual(bad, []);
  });
}

test("couleurs d'état (clair avec carte noire personnalisée) : menthe et ambre lisibles", () => {
  const m = css.match(/\[data-scheme='light'\]\[data-custom-surface\]\s*\{([^}]*)\}/);
  const base = statusColors(false);
  const menthe = m?.[1].match(/--menthe:\s*(#[0-9a-f]{6})/i)?.[1] ?? base.menthe;
  const ambre = m?.[1].match(/--ambre:\s*(#[0-9a-f]{6})/i)?.[1] ?? base.ambre;
  const noir = '#000000';
  const checks = [
    ['menthe sur carte noire', contrast(menthe, noir)],
    ['ambre sur carte noire', contrast(ambre, noir)],
    ['ambre sur pastille (carte noire)', contrast(ambre, mix(ambre, noir, 0.18))],
  ];
  const bad = checks.filter(([, ratio]) => ratio < 4.5).map(([label, ratio]) => `${label} : ${ratio.toFixed(2)}:1`);
  assert.deepEqual(bad, []);
});
