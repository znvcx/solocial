// Génère les icônes PNG de la PWA (sans dépendance) : node scripts/make-icons.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};
const png = (size, rgba) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
};

const hex = (h) => [h >> 16, (h >> 8) & 255, h & 255];
const stops = [[0, hex(0xff8fb1)], [0.35, hex(0xffc46b)], [0.65, hex(0x7fe0c8)], [1, hex(0x8fa8ff)]];
const grad = (t) => {
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, c0] = stops[i - 1], [t1, c1] = stops[i];
      const k = (t - t0) / (t1 - t0);
      return c0.map((v, j) => v + (c1[j] - v) * k);
    }
  }
  return stops.at(-1)[1];
};
const BG = hex(0x1d1a44);

// Même dessin que favicon.svg (viewBox 64). `scale` réduit l'anneau (zone sûre maskable), `round` arrondit le fond.
function render(size, { round, scale }) {
  const buf = Buffer.alloc(size * size * 4);
  const SS = 3;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const u = ((x + (sx + 0.5) / SS) / size) * 64, v = ((y + (sy + 0.5) / SS) / size) * 64;
      let inside = true;
      if (round) {
        const cx = Math.min(Math.max(u, 18), 46), cy = Math.min(Math.max(v, 18), 46);
        inside = Math.hypot(u - cx, v - cy) <= 18;
      }
      if (!inside) continue;
      const d = Math.hypot(u - 32, v - 32) / scale;
      const ring = Math.abs(d - 16) <= 4;
      const c = ring ? grad(Math.min(1, Math.max(0, ((u - 32) / scale + (v - 32) / scale + 32) / 64))) : BG;
      r += c[0]; g += c[1]; b += c[2]; a += 255;
    }
    const n = SS * SS, i = (y * size + x) * 4;
    const alpha = a / n;
    buf[i] = a ? r / (a / 255) : 0; buf[i + 1] = a ? g / (a / 255) : 0; buf[i + 2] = a ? b / (a / 255) : 0; buf[i + 3] = alpha;
  }
  return buf;
}

const out = (name, size, opts) => fs.writeFileSync(`public/icons/${name}`, png(size, render(size, opts)));
out('icon-192.png', 192, { round: true, scale: 1 });
out('icon-512.png', 512, { round: true, scale: 1 });
out('maskable-512.png', 512, { round: false, scale: 1.25 });
out('apple-touch-icon.png', 180, { round: false, scale: 1.1 });
console.log('Icônes générées dans public/icons');
