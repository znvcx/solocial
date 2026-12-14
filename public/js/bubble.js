// La bulle d'intérêts : toi au centre, tes sujets en orbite autour de toi.
// Plus un sujet pèse dans ton fil, plus il est proche de toi et plus son étiquette est marquée.
// Les positions sont calculées ici (placement glouton sans chevauchement, sans bibliothèque) et animées
// en CSS quand les poids changent : chaque sujet garde sa couleur et son nœud, quel que soit son rang.
import { esc } from './ui.js';
import { avatar } from './avatar.js';
import { state } from './state.js';

// Repère du dessin : les tailles sont exprimées dans ce repère, puis mises à l'échelle du conteneur (cqw).
const W = 280;
const H = 290;
const CX = W / 2;
const CY = H / 2;
const ME = 30; // rayon réservé à ton avatar
const R_MIN = 60; // orbite du sujet le plus fort
const R_MAX = 124; // orbite des sujets les plus faibles
const MAX_SHOWN = 8;
const RINGS = [60, 92, 124];
// Orbites étirées en hauteur : les étiquettes sont larges et basses, elles s'empilent mieux verticalement.
const RX = 0.84;
const RY = 1;
// Teintes du film irisé, réservé à « toi » : la bulle te représente. Elles suivent le thème choisi.
const HUES = ['var(--i1)', 'var(--i2)', 'var(--i3)', 'var(--i4)', 'var(--i5)', 'var(--i6)', 'var(--i7)'];

const hueOf = (topic) => {
  let h = 0;
  for (const ch of topic) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return HUES[h % HUES.length];
};

const short = (t) => (t.length > 18 ? `${t.slice(0, 17).trimEnd()}…` : t);

/** Taille approchée d'une étiquette (police à chasse variable : ~0,56 em par caractère). */
function pillSize(label, fs) {
  return { w: label.length * fs * 0.56 + fs * 1.9 + 8, h: fs * 1.3 + 10 };
}

/** Place chaque étiquette sur son orbite, au plus près de l'angle voulu, sans chevaucher les autres ni l'avatar. */
function layout(items) {
  const placed = [];
  const GAP = 4;
  const free = (x, y, w, h) => {
    if (x - w / 2 < 2 || x + w / 2 > W - 2 || y - h / 2 < 2 || y + h / 2 > H - 2) return false;
    // L'avatar : on écarte l'étiquette du disque central.
    const nx = Math.max(x - w / 2, Math.min(CX, x + w / 2));
    const ny = Math.max(y - h / 2, Math.min(CY, y + h / 2));
    if (Math.hypot(nx - CX, ny - CY) < ME + 6) return false;
    return placed.every((p) => Math.abs(p.x - x) * 2 >= p.w + w + GAP * 2 || Math.abs(p.y - y) * 2 >= p.h + h + GAP * 2);
  };
  // Places réparties régulièrement autour de toi ; les sujets y sont distribués par l'angle d'or,
  // pour que deux sujets voisins en poids ne se retrouvent pas du même côté.
  const n = items.length;
  const taken = new Set();
  items.forEach((it, i) => {
    let slot = Math.round(i * 0.618034 * n) % n;
    while (taken.has(slot)) slot = (slot + 1) % n;
    taken.add(slot);
    const base = -Math.PI / 2 + (slot / n) * Math.PI * 2 + (n % 2 ? 0 : Math.PI / n / 2);
    const { w, h } = pillSize(it.label, it.fs);
    let spot = null;
    for (const dr of [0, 10, -8, 20, 30, 42]) {
      const r = Math.max(R_MIN - 6, it.orbit + dr);
      for (let k = 0; k <= 30 && !spot; k++) {
        const da = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.2;
        const a = base + da;
        const x = CX + Math.cos(a) * r * RX;
        const y = CY + Math.sin(a) * r * RY;
        if (free(x, y, w, h)) spot = { x, y };
      }
      if (spot) break;
    }
    if (spot) placed.push({ ...it, ...spot, w, h });
    else it.hidden = true;
  });
  return placed;
}

function pillMarkup(p, share, grew) {
  return `<a class="bub${grew ? ' grew' : ''}${p.rank === 0 ? ' top' : ''}" href="#/sujet/${encodeURIComponent(p.topic)}" data-topic="${esc(p.topic)}"
      title="${esc(p.topic)} : ${share} % de ta bulle. Voir les posts sur ce sujet."
      style="--c:${hueOf(p.topic)};--x:${((p.x / W) * 100).toFixed(2)};--y:${((p.y / H) * 100).toFixed(2)};--fs:${p.fs.toFixed(2)};--force:${p.force.toFixed(2)}">${esc(p.label)}</a>`;
}

/** Dessine (ou met à jour) la bulle dans el. grew : sujets qui viennent de grossir. */
export function drawBubble(el, interests, grew = null) {
  const shown = interests.slice(0, MAX_SHOWN);
  const total = shown.reduce((s, i) => s + i.weight, 0) || 1;
  const max = Math.max(...shown.map((i) => i.weight)) || 1;
  const items = shown
    .map((i) => {
      const force = Math.sqrt(Math.max(0, i.weight) / max); // 1 pour le sujet le plus fort
      return { topic: i.topic, weight: i.weight, force, label: short(i.topic), fs: 11 + force * 5, orbit: R_MIN + (1 - force) * (R_MAX - R_MIN) };
    })
    .sort((a, b) => b.weight - a.weight || a.topic.localeCompare(b.topic))
    .map((it, rank) => ({ ...it, rank }));
  const placed = layout(items);
  const rest = [...interests.slice(MAX_SHOWN), ...items.filter((i) => i.hidden)];

  if (!el.querySelector('.orbit-map')) {
    const me = state.me?.user;
    el.innerHTML = `<div class="orbit-map" role="group">
        <svg class="orbit-rings" viewBox="0 0 ${W} ${H}" aria-hidden="true">
          ${RINGS.map((r) => `<ellipse cx="${CX}" cy="${CY}" rx="${(r * RX).toFixed(1)}" ry="${(r * RY).toFixed(1)}"></ellipse>`).join('')}
        </svg>
        <span class="orbit-me" aria-hidden="true">${me ? avatar(me, 48, { halo: true }) : ''}</span>
        <div class="orbit-topics"></div>
      </div>
      <p class="bubble-rest"></p>`;
  }
  const map = el.querySelector('.orbit-map');
  map.setAttribute('aria-label', `Ta bulle, du sujet le plus présent au moins présent : ${placed.map((p) => `${p.topic} ${Math.round((p.weight / total) * 100)} %`).join(', ')}`);

  const layer = el.querySelector('.orbit-topics');
  const existing = new Map([...layer.children].map((a) => [a.dataset.topic, a]));
  for (const p of placed) {
    const share = Math.round((p.weight / total) * 100);
    const tmp = document.createElement('div');
    tmp.innerHTML = pillMarkup(p, share, grew?.includes(p.topic));
    const node = tmp.firstElementChild;
    const old = existing.get(p.topic);
    if (old) {
      // Même nœud : l'étiquette glisse vers sa nouvelle orbite.
      for (const attr of ['style', 'class', 'title']) old.setAttribute(attr, node.getAttribute(attr));
      old.textContent = node.textContent;
      existing.delete(p.topic);
    } else {
      node.classList.add('enter');
      node.style.setProperty('--i', layer.children.length);
      layer.append(node);
      setTimeout(() => node.classList.remove('enter'), 900);
    }
  }
  for (const a of existing.values()) a.remove();
  if (grew) setTimeout(() => layer.querySelectorAll('.bub.grew').forEach((a) => a.classList.remove('grew')), 1000);

  el.querySelector('.bubble-rest').innerHTML = rest.length
    ? `Et aussi : ${rest.map((i) => `<a href="#/sujet/${encodeURIComponent(i.topic)}">${esc(i.topic)}</a>`).join(', ')}.`
    : '';
}
