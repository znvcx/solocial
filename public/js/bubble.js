// La bulle d'intérêts : des cercles serrés dans une membrane, leur aire suit le poids de chaque sujet.
// Les positions sont calculées ici (empilement glouton, sans bibliothèque) et animées en CSS
// quand les poids changent : chaque sujet garde sa couleur, quel que soit son rang.
import { esc } from './ui.js';

const SIZE = 300;
const PAD = 3; // espace entre deux cercles
const MAX_SHOWN = 9;
// Teintes du film irisé, réservé à « toi » : la bulle te représente. Elles suivent le thème choisi.
const HUES = ['var(--i1)', 'var(--i2)', 'var(--i3)', 'var(--i4)', 'var(--i5)', 'var(--i6)', 'var(--i7)'];

const hueOf = (topic) => {
  let h = 0;
  for (const ch of topic) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return HUES[h % HUES.length];
};

/** Empilement : le plus gros au centre, chaque suivant tangent à deux voisins, au plus près du centre. */
function pack(radii) {
  const placed = [];
  const fits = (x, y, r) => placed.every((c) => Math.hypot(c.x - x, c.y - y) >= c.r + r + PAD - 0.01);
  for (const r of radii) {
    if (!placed.length) {
      placed.push({ x: 0, y: 0, r });
      continue;
    }
    const cands = [];
    for (const a of placed) {
      for (let k = 0; k < 12; k++) {
        const t = (k / 12) * Math.PI * 2;
        cands.push([a.x + Math.cos(t) * (a.r + r + PAD), a.y + Math.sin(t) * (a.r + r + PAD)]);
      }
      for (const b of placed) {
        if (b === a) continue;
        // Cercle tangent à a et b : intersection des cercles de rayons ra+r et rb+r.
        const ra = a.r + r + PAD;
        const rb = b.r + r + PAD;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d > ra + rb || d < Math.abs(ra - rb) || !d) continue;
        const l = (ra * ra - rb * rb + d * d) / (2 * d);
        const h = Math.sqrt(Math.max(0, ra * ra - l * l));
        const mx = a.x + (dx * l) / d;
        const my = a.y + (dy * l) / d;
        cands.push([mx + (h * dy) / d, my - (h * dx) / d], [mx - (h * dy) / d, my + (h * dx) / d]);
      }
    }
    let best = null;
    for (const [x, y] of cands) {
      if (!fits(x, y, r)) continue;
      const score = Math.hypot(x, y) + r * 0.2;
      if (!best || score < best.score) best = { x, y, score };
    }
    if (!best) best = { x: Math.max(...placed.map((c) => c.x + c.r)) + r + PAD, y: 0 };
    placed.push({ x: best.x, y: best.y, r });
  }
  // Centre et rayon de l'enveloppe (approchés par le centre de la boîte englobante).
  const minX = Math.min(...placed.map((c) => c.x - c.r));
  const maxX = Math.max(...placed.map((c) => c.x + c.r));
  const minY = Math.min(...placed.map((c) => c.y - c.r));
  const maxY = Math.max(...placed.map((c) => c.y + c.r));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const R = Math.max(...placed.map((c) => Math.hypot(c.x - cx, c.y - cy) + c.r));
  return { circles: placed.map((c) => ({ ...c, x: c.x - cx, y: c.y - cy })), R };
}

/** Libellé sur une ou deux lignes, réduit pour tenir dans le cercle (ou absent s'il est trop petit). */
function fitLabel(text, r) {
  const words = text.split(/\s+/);
  let lines = [text];
  if (words.length > 1 && text.length > 9) {
    // Coupe la plus équilibrée en deux lignes.
    let bestCut = 1;
    let bestDiff = Infinity;
    for (let i = 1; i < words.length; i++) {
      const diff = Math.abs(words.slice(0, i).join(' ').length - words.slice(i).join(' ').length);
      if (diff < bestDiff) [bestCut, bestDiff] = [i, diff];
    }
    lines = [words.slice(0, bestCut).join(' '), words.slice(bestCut).join(' ')];
  }
  const longest = Math.max(...lines.map((l) => l.length));
  const room = r * 1.7;
  let fs = Math.min(15, Math.max(10, r * 0.3));
  fs = Math.min(fs, room / (longest * 0.56));
  if (fs < 9) {
    fs = 9;
    const max = Math.max(3, Math.floor(room / (fs * 0.56)) - 1);
    lines = [lines.join(' ').slice(0, max).trimEnd() + '…'];
  }
  return { lines, fs };
}

function circleMarkup(c, share, grew) {
  const { lines, fs } = fitLabel(c.topic, c.r);
  const showShare = c.r * 2 > (lines.length + 1.4) * fs * 1.15 && c.r > 30;
  const rows = lines.length + (showShare ? 1 : 0);
  const lh = fs * 1.12;
  const y0 = -((rows - 1) * lh) / 2 + fs * 0.36;
  const tspans = lines.map((l, i) => `<tspan x="0" y="${(y0 + i * lh).toFixed(1)}">${esc(l)}</tspan>`).join('');
  const pct = showShare ? `<tspan class="pct" x="0" y="${(y0 + lines.length * lh).toFixed(1)}">${share} %</tspan>` : '';
  return `<g class="bub${grew ? ' grew' : ''}" data-topic="${esc(c.topic)}" tabindex="0" role="link" aria-label="${esc(c.topic)} : voir les posts sur ce sujet" style="--c:${hueOf(c.topic)};transform:translate(${c.x.toFixed(1)}px,${c.y.toFixed(1)}px)">
      <title>${esc(c.topic)} : ${share} % de ta bulle. Clique pour voir les posts sur ce sujet.</title>
      <circle style="r:${c.r.toFixed(1)}px" r="${c.r.toFixed(1)}"></circle>
      <text style="font-size:${fs.toFixed(1)}px">${tspans}${pct}</text>
    </g>`;
}

/** Dessine (ou met à jour) la bulle dans el. grew : sujets qui viennent de grossir. */
export function drawBubble(el, interests, grew = null) {
  const shown = interests.slice(0, MAX_SHOWN);
  const rest = interests.slice(MAX_SHOWN);
  const total = shown.reduce((s, i) => s + i.weight, 0) || 1;
  const max = Math.max(...shown.map((i) => i.weight));
  // Aire proportionnelle au poids, avec un plancher pour que les petits sujets restent lisibles.
  const items = shown
    .map((i) => ({ topic: i.topic, weight: i.weight, r: Math.max(0.56, Math.sqrt(i.weight / max)) }))
    .sort((a, b) => b.r - a.r || a.topic.localeCompare(b.topic));
  const { circles, R } = pack(items.map((i) => i.r * 40));
  const inner = SIZE / 2 - 10;
  // Plancher d'échelle : avec un ou deux sujets, la bulle reste petite au centre de la membrane
  // au lieu de la remplir ; elle grandit à mesure que les sujets s'ajoutent.
  const k = inner / Math.max(R, 100);
  const placed = circles.map((c, idx) => ({ ...items[idx], x: c.x * k, y: c.y * k, r: c.r * k }));

  let svg = el.querySelector('svg.bubble-map');
  if (!svg) {
    el.innerHTML = `<svg class="bubble-map" viewBox="${-SIZE / 2} ${-SIZE / 2} ${SIZE} ${SIZE}" role="group">
        <defs><linearGradient id="membrane" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style="stop-color:var(--i1)"/><stop offset="0.3" style="stop-color:var(--i2)"/><stop offset="0.55" style="stop-color:var(--i3)"/>
          <stop offset="0.8" style="stop-color:var(--i4)"/><stop offset="1" style="stop-color:var(--i5)"/></linearGradient></defs>
        <circle class="membrane" r="${SIZE / 2 - 2}"></circle>
        <g class="bubs"></g>
      </svg>
      <p class="bubble-rest"></p>`;
    svg = el.querySelector('svg.bubble-map');
  }
  svg.setAttribute('aria-label', `Ta bulle : ${placed.map((p) => `${p.topic} ${Math.round((p.weight / total) * 100)} %`).join(', ')}`);

  const layer = svg.querySelector('.bubs');
  const existing = new Map([...layer.children].map((g) => [g.dataset.topic, g]));
  for (const p of placed) {
    const share = Math.round((p.weight / total) * 100);
    const fresh = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    fresh.innerHTML = circleMarkup(p, share, grew?.includes(p.topic));
    const node = fresh.firstElementChild;
    const old = existing.get(p.topic);
    if (old) {
      // Même nœud : la position et le rayon glissent vers leurs nouvelles valeurs.
      old.setAttribute('style', node.getAttribute('style'));
      old.setAttribute('class', node.getAttribute('class'));
      const oc = old.querySelector('circle');
      const nc = node.querySelector('circle');
      oc.setAttribute('style', nc.getAttribute('style'));
      oc.setAttribute('r', nc.getAttribute('r'));
      old.querySelector('text').replaceWith(node.querySelector('text'));
      old.querySelector('title').replaceWith(node.querySelector('title'));
      existing.delete(p.topic);
    } else {
      node.classList.add('enter');
      layer.append(node);
      setTimeout(() => node.classList.remove('enter'), 700);
    }
  }
  for (const g of existing.values()) g.remove();
  if (grew) setTimeout(() => layer.querySelectorAll('.bub.grew').forEach((g) => g.classList.remove('grew')), 900);

  el.querySelector('.bubble-rest').innerHTML = rest.length
    ? `Et aussi : ${rest.map((i) => `<a href="#/sujet/${encodeURIComponent(i.topic)}">${esc(i.topic)}</a>`).join(', ')}.`
    : '';
}
