// Apparence : thème de couleurs, mode clair/sombre, couleur d'action et couleurs du thème ajustées à la main.
// Le choix est enregistré sur le compte (il suit l'utilisateur d'un appareil à l'autre)
// et recopié dans localStorage pour que theme-boot.js l'applique dès le chargement.

import { isHex, onColor, mix, contrastReport } from './contrast.js';

export const THEMES = [
  { id: 'bulle', name: 'Bulle', hint: 'Lavande et framboise' },
  { id: 'lagune', name: 'Lagune', hint: 'Turquoise et corail' },
  { id: 'prune', name: 'Prune', hint: 'Mauve et violet vif' },
  { id: 'agrume', name: 'Agrume', hint: 'Soleil et orange' },
  { id: 'foret', name: 'Forêt', hint: 'Sous-bois et baie' },
  { id: 'klein', name: 'Klein', hint: 'Noir, blanc, bleu' },
  { id: 'ocean', name: 'Océan', hint: 'Bleu profond et orange' },
  { id: 'sakura', name: 'Sakura', hint: 'Rose poudré et prune' },
  { id: 'ardoise', name: 'Ardoise', hint: 'Gris bleuté et sarcelle' },
  { id: 'cafe', name: 'Café', hint: 'Crème et terre cuite' },
  { id: 'contraste', name: 'Contraste', hint: 'Noir et blanc francs' },
];

export const MODES = [
  ['auto', 'Auto'],
  ['light', 'Clair'],
  ['dark', 'Sombre'],
];

export const ACCENTS = [
  ['#e0336b', 'Framboise'],
  ['#f0532c', 'Corail'],
  ['#f77f00', 'Mandarine'],
  ['#d4a017', 'Moutarde'],
  ['#12867a', 'Sarcelle'],
  ['#2f6fed', 'Azur'],
  ['#7b2ff7', 'Violet'],
  ['#c026d3', 'Fuchsia'],
];

/** Couleurs du thème modifiables : variable CSS, libellé. Réglées séparément pour le clair et le sombre. */
export const COLORS = [
  ['brume', 'Fond'],
  ['papier', 'Cartes'],
  ['encre', 'Texte'],
  ['lien', 'Liens'],
];
const SURFACE = ['brume', 'papier', 'encre'];

const KEY = 'solocial:appearance';
export const DEFAULT = { theme: 'bulle', mode: 'auto', accent: null, colors: {} };
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
let current = { ...DEFAULT, ...readLocal() };

function readLocal() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
}

export const schemeOf = (mode) => (mode === 'dark' || (mode !== 'light' && darkQuery.matches) ? 'dark' : 'light');
export const appearance = () => ({ ...current });

/** Couleurs modifiées à la main pour un mode : uniquement des #rrggbb connus. */
export function customColors(a, scheme) {
  const src = a.colors?.[scheme] || {};
  return Object.fromEntries(COLORS.filter(([k]) => isHex(src[k])).map(([k]) => [k, src[k].toLowerCase()]));
}

/** Palette effective (thème, réglages manuels compris) pour calculer les contrastes. */
export function currentPalette() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(`--${n}`).trim().toLowerCase();
  const p = { brume: v('brume'), papier: v('papier'), encre: v('encre'), ardoise: v('ardoise'), lien: v('lien'), accent: v('accent'), surAccent: v('sur-accent') };
  // Avec des couleurs de surface modifiées, le CSS dérive l'ardoise : on refait le même calcul.
  if (document.documentElement.hasAttribute('data-custom-surface') && isHex(p.encre) && isHex(p.papier)) p.ardoise = mix(p.encre, p.papier, 0.68);
  return p;
}

export const paletteReport = () => contrastReport(currentPalette());

export function applyAppearance(a = current) {
  current = { ...DEFAULT, ...a, colors: a.colors || {} };
  const root = document.documentElement;
  const scheme = schemeOf(current.mode);
  root.dataset.theme = THEMES.some((t) => t.id === current.theme) ? current.theme : 'bulle';
  root.dataset.scheme = scheme;
  const onAccent = isHex(current.accent) ? onColor(current.accent) : null;
  if (onAccent) {
    root.style.setProperty('--accent', current.accent);
    root.style.setProperty('--sur-accent', onAccent);
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--sur-accent');
  }
  const custom = customColors(current, scheme);
  COLORS.forEach(([k]) => (custom[k] ? root.style.setProperty(`--${k}`, custom[k]) : root.style.removeProperty(`--${k}`)));
  if (custom.lien) root.style.setProperty('--focus-c', custom.lien);
  else root.style.removeProperty('--focus-c');
  root.toggleAttribute('data-custom-surface', SURFACE.some((k) => custom[k]));
  // Barre du navigateur mobile : la couleur du fond du thème.
  const brume = getComputedStyle(root).getPropertyValue('--brume').trim();
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', brume));
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...current, onAccent }));
  } catch {}
  document.dispatchEvent(new CustomEvent('appearance', { detail: { ...current, scheme } }));
}

// En mode auto, suivre le système quand il bascule.
darkQuery.addEventListener('change', () => current.mode === 'auto' && applyAppearance());
