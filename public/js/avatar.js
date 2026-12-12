// Avatars génératifs, déterministes à partir d'une graine. Aucun service externe.
const PAIRS = [
  ['#FFDCCB', '#C2410C'],
  ['#D9E3FF', '#3A4FC8'],
  ['#D3F2E6', '#17775F'],
  ['#FFEDB8', '#A16207'],
  ['#E8DCFF', '#6D3FD0'],
  ['#FFD8E6', '#BE185D'],
  ['#D4EEFF', '#0B6FA4'],
  ['#E4F3CC', '#4D7C0F'],
  ['#F2E2D6', '#8A4B2A'],
  ['#E1E3F4', '#383C78'],
];

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Couple fond/encre stable pour une graine : la même palette que les avatars. */
export const pairOf = (seed) => PAIRS[hash(String(seed)) % PAIRS.length];

export function initials(name = '?') {
  const parts = String(name).replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/);
  const a = parts[0]?.[0] || '?';
  const b = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (a + b).toUpperCase();
}

export function avatarSvg(seed = '', name = '') {
  const h = hash(String(seed) + name);
  const [bg, fg] = PAIRS[h % PAIRS.length];
  const shape = (h >> 4) % 3;
  const x = 18 + ((h >> 8) % 28);
  const y = 18 + ((h >> 13) % 28);
  const rot = (h >> 17) % 90;
  const deco =
    shape === 0
      ? `<circle cx="${x + 26}" cy="${y + 28}" r="22" fill="${fg}" opacity=".16"/>`
      : shape === 1
        ? `<rect x="${x + 6}" y="${y + 14}" width="40" height="40" rx="12" fill="${fg}" opacity=".14" transform="rotate(${rot} 32 32)"/>`
        : `<path d="M0 ${44 + (h % 10)} Q32 ${30 + ((h >> 3) % 14)} 64 ${46 + ((h >> 6) % 10)} V64 H0Z" fill="${fg}" opacity=".15"/>`;
  const txt = initials(name);
  const size = txt.length > 1 ? 23 : 27;
  return `<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" fill="${bg}"/>${deco}<text x="32" y="33" text-anchor="middle" dominant-baseline="central" font-family="Bricolage Grotesque, system-ui, sans-serif" font-weight="700" font-size="${size}" fill="${fg}" letter-spacing="-0.5">${txt}</text></svg>`;
}

// Photo de profil envoyée par un humain : le serveur ne renvoie que ce motif (nom UUID, WebP).
const PHOTO_RE = /^uploads\/avatars\/[0-9a-f-]{36}\.webp$/;

const attr = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Contenu d'un avatar : compte officiel, photo de profil si la personne en a mis une, sinon l'avatar génératif. */
export function avatarInner(author) {
  if (author?.official) {
    return `<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" fill="#3A4FC8"/><circle cx="32" cy="32" r="21" fill="#FFFFFF" opacity=".16"/><circle cx="32" cy="32" r="13" fill="none" stroke="#FFFFFF" stroke-width="5"/></svg>`;
  }
  const src = author?.avatar;
  if (typeof src === 'string' && PHOTO_RE.test(src)) {
    return `<img src="${src}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-seed="${attr(author.avatarSeed)}" data-name="${attr(author.name)}">`;
  }
  return avatarSvg(author?.avatarSeed, author?.name);
}

// Photo refusée ou disparue (la personne a quitté la bulle, l'a retirée…) : l'avatar génératif prend le relais.
// Écouteur global en phase de capture : la CSP interdit les attributs onerror, et l'événement « error » ne remonte pas.
if (typeof document !== 'undefined') {
  document.addEventListener(
    'error',
    (e) => {
      const img = e.target;
      if (img instanceof HTMLImageElement && img.parentElement?.classList.contains('avatar') && 'seed' in img.dataset) {
        img.outerHTML = avatarSvg(img.dataset.seed, img.dataset.name);
      }
    },
    true
  );
}

/** Avatar HTML. halo = true pour l'utilisateur : l'anneau irisé le distingue de tous les autres. */
export function avatar(author, size = 44, { halo = false } = {}) {
  const inner = `<span class="avatar" style="width:${size}px;height:${size}px">${avatarInner(author)}</span>`;
  return halo ? `<span class="halo">${inner}</span>` : inner;
}
