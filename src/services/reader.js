// Lecture intégrale : le texte d'un article, extrait de son flux ou de sa page, sans quitter Solocial.
// Le HTML n'est jamais renvoyé tel quel : il devient une liste de blocs (paragraphe, titre, liste,
// citation, image…) que le navigateur affiche en échappant tout. Aucun script ni style ne passe.
import { parseHTML } from 'linkedom';
import { Readability } from '@mozilla/readability';
import { safeFetch } from '../lib/net.js';

const MAX_BLOCKS = 400;
const MAX_CHARS = 120_000;
const SKIP = new Set(['script', 'style', 'noscript', 'iframe', 'object', 'embed', 'form', 'button', 'input', 'select', 'textarea', 'svg', 'canvas', 'nav', 'aside', 'footer', 'template', 'video', 'audio', 'source', 'picture']);
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'i', 'ins', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'wbr', 'font', 'label']);

const httpUrl = (raw, base) => {
  try {
    const u = new URL(String(raw || '').trim(), base);
    return /^https?:$/.test(u.protocol) ? u.toString() : null;
  } catch {
    return null;
  }
};

/** Image d'un <img> : src, ou les attributs des chargements différés, ou la première entrée de srcset. */
function imageSrc(el, base) {
  const candidates = [el.getAttribute('src'), el.getAttribute('data-src'), el.getAttribute('data-lazy-src'), el.getAttribute('data-original'), (el.getAttribute('srcset') || el.getAttribute('data-srcset') || '').split(',')[0].trim().split(/\s+/)[0]];
  for (const c of candidates) {
    if (!c || c.startsWith('data:')) continue;
    const u = httpUrl(c, base);
    if (u) return u;
  }
  return null;
}

/**
 * Convertit du HTML en blocs. Segments de texte : une chaîne, ou { h: lien, s: texte } pour un lien.
 * Blocs : { t: 'p'|'h2'|'h3'|'quote', x: segments } · { t: 'ul'|'ol', items: [segments] } ·
 * { t: 'pre', s } · { t: 'img', src, alt } · { t: 'cap', s } (légende).
 */
export function htmlToBlocks(html, baseUrl) {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  const blocks = [];
  let chars = 0;
  let pending = [];

  const pushText = (arr, text) => {
    if (!text) return;
    const last = arr[arr.length - 1];
    if (typeof last === 'string') arr[arr.length - 1] = last + text;
    else arr.push(text);
  };
  const tidy = (segs) => {
    const out = [];
    for (const s of segs) {
      if (typeof s === 'string') pushText(out, s.replace(/[ \t\r\f\v]+/g, ' ').replace(/ ?\n ?/g, '\n'));
      else if (s.s.trim()) out.push({ h: s.h, s: s.s.replace(/\s+/g, ' ') });
    }
    if (typeof out[0] === 'string') out[0] = out[0].replace(/^\s+/, '');
    const end = out.length - 1;
    if (typeof out[end] === 'string') out[end] = out[end].replace(/\s+$/, '');
    return out.filter((s) => (typeof s === 'string' ? s.length : true));
  };
  const textOf = (segs) => segs.map((s) => (typeof s === 'string' ? s : s.s)).join('');
  const add = (block) => {
    if (blocks.length >= MAX_BLOCKS || chars >= MAX_CHARS) return;
    if (block.x) {
      block.x = tidy(block.x);
      const len = textOf(block.x).trim().length;
      if (!len) return;
      chars += len;
    }
    if (block.items) {
      block.items = block.items.map(tidy).filter((i) => textOf(i).trim());
      if (!block.items.length) return;
      chars += block.items.reduce((n, i) => n + textOf(i).length, 0);
    }
    if (block.s !== undefined) {
      block.s = block.t === 'pre' ? block.s.replace(/^\n+|\s+$/g, '') : block.s.replace(/\s+/g, ' ').trim();
      if (!block.s) return;
      chars += block.s.length;
    }
    blocks.push(block);
  };
  const flush = () => {
    if (pending.length) add({ t: 'p', x: pending });
    pending = [];
  };

  /** Texte d'un élément en ligne, liens conservés. */
  function inline(node, out) {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) pushText(out, child.textContent);
      else if (child.nodeType === 1) {
        const tag = child.localName;
        if (SKIP.has(tag)) continue;
        if (tag === 'br') pushText(out, '\n');
        else if (tag === 'img') continue;
        else if (tag === 'a') {
          const href = httpUrl(child.getAttribute('href'), baseUrl);
          const text = child.textContent;
          if (href && text.trim()) out.push({ h: href, s: text });
          else pushText(out, text);
        } else inline(child, out);
      }
    }
    return out;
  }

  function walk(node) {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        pushText(pending, child.textContent);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.localName;
      if (SKIP.has(tag)) continue;
      if (tag === 'img') {
        const src = imageSrc(child, baseUrl);
        // Pixels espions et icônes : ignorés.
        const w = Number(child.getAttribute('width'));
        if (src && !(w && w < 40)) {
          flush();
          add({ t: 'img', src, alt: (child.getAttribute('alt') || '').slice(0, 300) });
        }
        continue;
      }
      if (INLINE.has(tag) || tag === 'br') {
        if (tag === 'br') pushText(pending, '\n');
        else if (tag === 'a') inline({ childNodes: [child] }, pending);
        else if (child.querySelector?.('img, p, div, ul, ol, h1, h2, h3, h4, figure, blockquote')) walk(child);
        else inline(child, pending);
        continue;
      }
      flush();
      if (/^h[1-6]$/.test(tag)) add({ t: Number(tag[1]) <= 2 ? 'h2' : 'h3', x: inline(child, []) });
      else if (tag === 'p') {
        // Un paragraphe peut contenir une image : elle sort en bloc à part.
        for (const img of child.querySelectorAll('img')) {
          const src = imageSrc(img, baseUrl);
          if (src) add({ t: 'img', src, alt: (img.getAttribute('alt') || '').slice(0, 300) });
        }
        add({ t: 'p', x: inline(child, []) });
      } else if (tag === 'ul' || tag === 'ol') {
        add({ t: tag, items: [...child.children].filter((li) => li.localName === 'li').map((li) => inline(li, [])) });
      } else if (tag === 'blockquote') add({ t: 'quote', x: inline(child, []) });
      else if (tag === 'pre') add({ t: 'pre', s: child.textContent });
      else if (tag === 'figcaption') add({ t: 'cap', s: child.textContent });
      else if (tag === 'hr' || tag === 'table') continue;
      else walk(child);
      flush();
    }
  }

  walk(document.body);
  flush();
  return blocks;
}

export const blocksLength = (blocks) =>
  blocks.reduce((n, b) => n + (b.x ? b.x.reduce((m, s) => m + (typeof s === 'string' ? s.length : s.s.length), 0) : 0) + (b.s?.length || 0) + (b.items?.flat().length || 0) * 20, 0);

const segsText = (segs) => segs.map((s) => (typeof s === 'string' ? s : s.s)).join('');

/** Texte brut d'une liste de blocs (paragraphes, titres, citations, listes, code, légendes). */
export const blocksText = (blocks) =>
  blocks
    .map((b) => (Array.isArray(b.x) ? segsText(b.x) : Array.isArray(b.items) ? b.items.map(segsText).join(' ') : typeof b.s === 'string' ? b.s : ''))
    .filter(Boolean)
    .join(' ');

/** Télécharge la page d'un article et en extrait le contenu principal (Readability, comme le mode lecture de Firefox). */
export async function extractPage(url) {
  const res = await safeFetch(url, { accept: 'text/html,application/xhtml+xml', timeout: 15_000 });
  const { document } = parseHTML(res.text);
  const parsed = new Readability(document, { charThreshold: 300 }).parse();
  if (!parsed?.content) throw new Error('aucun texte principal trouvé sur la page');
  const blocks = htmlToBlocks(parsed.content, res.url);
  if (blocksLength(blocks) < 200) throw new Error('la page ne contient presque pas de texte (contenu chargé en JavaScript ou réservé aux abonnés)');
  return blocks;
}
