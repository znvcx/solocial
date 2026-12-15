// Contraste des couleurs (WCAG 2.x) : fonctions pures, partagées par les réglages et les tests.

const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

export const isHex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
export const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (rgb) => '#' + rgb.map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0')).join('');

export function luminance(hex) {
  const [r, g, b] = rgbOf(hex).map((n) => lin(n / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Mélange : `part` (0 à 1) de `a` dans `b`, comme color-mix(in srgb). */
export function mix(a, b, part) {
  const [ra, rb] = [rgbOf(a), rgbOf(b)];
  return toHex(ra.map((n, i) => n * part + rb[i] * (1 - part)));
}

/** Noir ou blanc, selon le meilleur contraste avec la couleur donnée. */
export const onColor = (hex) => (contrast(hex, '#ffffff') >= contrast(hex, '#141414') ? '#ffffff' : '#141414');

/**
 * Paires de couleurs à vérifier pour une palette { brume, papier, encre, ardoise, lien, accent, surAccent }.
 * `min` : 4,5 pour du texte courant, 3 pour de grands éléments.
 */
export const PAIRS = [
  ['encre', 'papier', 4.5, 'Le texte sur les cartes'],
  ['encre', 'brume', 4.5, 'Le texte sur le fond'],
  ['ardoise', 'papier', 4.5, 'Le texte secondaire sur les cartes'],
  ['lien', 'papier', 4.5, 'Les liens sur les cartes'],
  ['lien', 'brume', 4.5, 'Les liens sur le fond'],
  ['accent', 'papier', 4.5, 'La couleur d’action sur les cartes (j’aime, alertes)'],
  ['surAccent', 'accent', 4.5, 'Le texte des boutons d’action'],
];

export function contrastReport(p) {
  return PAIRS.filter(([a, b]) => isHex(p[a]) && isHex(p[b])).map(([a, b, min, label]) => {
    const ratio = contrast(p[a], p[b]);
    return { a, b, min, label, ratio, ok: ratio >= min };
  });
}
