// Apparence : thème de couleurs, mode clair/sombre et couleur d'action.
// Le choix est enregistré sur le compte (il suit l'utilisateur d'un appareil à l'autre)
// et recopié dans localStorage pour que theme-boot.js l'applique dès le chargement.

export const THEMES = [
  { id: 'bulle', name: 'Bulle', hint: 'Lavande et framboise' },
  { id: 'lagune', name: 'Lagune', hint: 'Turquoise et corail' },
  { id: 'prune', name: 'Prune', hint: 'Mauve et violet vif' },
  { id: 'agrume', name: 'Agrume', hint: 'Soleil et orange' },
  { id: 'foret', name: 'Forêt', hint: 'Sous-bois et baie' },
  { id: 'klein', name: 'Klein', hint: 'Noir, blanc, bleu' },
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

const KEY = 'solocial:appearance';
export const DEFAULT = { theme: 'bulle', mode: 'auto', accent: null };
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
let current = { ...DEFAULT, ...readLocal() };

function readLocal() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
}

/** Texte lisible sur une couleur : noir ou blanc, selon le meilleur contraste. */
function onColor(hex) {
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (1.05 / (L + 0.05) >= (L + 0.05) / 0.05) ? '#ffffff' : '#141414';
}

export const schemeOf = (mode) => (mode === 'dark' || (mode !== 'light' && darkQuery.matches) ? 'dark' : 'light');
export const appearance = () => ({ ...current });

export function applyAppearance(a = current) {
  current = { ...DEFAULT, ...a };
  const root = document.documentElement;
  const scheme = schemeOf(current.mode);
  root.dataset.theme = THEMES.some((t) => t.id === current.theme) ? current.theme : 'bulle';
  root.dataset.scheme = scheme;
  const onAccent = current.accent ? onColor(current.accent) : null;
  if (current.accent) {
    root.style.setProperty('--accent', current.accent);
    root.style.setProperty('--sur-accent', onAccent);
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--sur-accent');
  }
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
