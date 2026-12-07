// Trouver des flux sans effort : un annuaire vérifié, la recherche dans l'annuaire public de Feedly,
// et la découverte automatique depuis une simple adresse de site.
import fs from 'node:fs';
import path from 'node:path';
import { norm, truncate, stripHtml } from '../lib/util.js';
import { resolveFeed } from './rss.js';

const CATALOG = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../catalog/feeds.json'), 'utf8'));
const ALL = Object.entries(CATALOG).flatMap(([group, feeds]) => feeds.map((f) => ({ ...f, group, source: 'catalog' })));

export const catalog = () => Object.entries(CATALOG).map(([name, feeds]) => ({ name, feeds: feeds.map((f) => ({ ...f, source: 'catalog' })) }));

function searchCatalog(query) {
  const words = norm(query).split(/\s+/).filter(Boolean);
  return ALL.map((f) => {
    const hay = norm(`${f.title} ${f.group} ${f.category} ${f.description} ${f.url}`);
    const score = words.reduce((s, w) => s + (hay.includes(w) ? (norm(f.title).includes(w) ? 3 : 1) : -5), 0);
    return { f, score };
  })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.f);
}

const cache = new Map();
const CACHE_MS = 15 * 60_000;

/** Recherche dans l'annuaire public de Feedly (sans compte). */
async function searchFeedly(query, locale) {
  const key = `${locale}:${norm(query)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.results;
  const url = `https://cloud.feedly.com/v3/search/feeds?query=${encodeURIComponent(query)}&count=30&locale=${locale}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Solocial/0.2 (lecteur RSS personnel)' }, signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`annuaire indisponible (${res.status})`);
  const data = await res.json();
  const results = (data.results || [])
    .filter((r) => r.feedId?.startsWith('feed/'))
    .map((r) => ({
      title: stripHtml(r.title || '').slice(0, 120) || r.website,
      url: r.feedId.slice(5),
      site: r.website || null,
      description: truncate(stripHtml(r.description || ''), 160),
      subscribers: r.subscribers || 0,
      icon: /^https:\/\//.test(r.iconUrl || '') ? r.iconUrl : null,
      lang: r.language || null,
      category: r.topics?.[0] ? r.topics[0].charAt(0).toUpperCase() + r.topics[0].slice(1) : null,
      updatedAt: r.updated || r.lastUpdated || null,
      source: 'feedly',
    }));
  cache.set(key, { at: Date.now(), results });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return results;
}

const looksLikeUrl = (q) => /^https?:\/\//i.test(q) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(q);

/**
 * Recherche combinée : adresse de site (découverte du flux), annuaire intégré, puis annuaire public.
 * Renvoie aussi un avertissement si l'annuaire public n'a pas répondu, sans faire échouer la recherche.
 */
export async function search(query, { locale = 'fr' } = {}) {
  const q = query.trim().slice(0, 200);
  if (!q) return { results: [] };
  if (looksLikeUrl(q)) {
    try {
      const found = await resolveFeed(/^https?:\/\//i.test(q) ? q : `https://${q}`);
      return { results: [{ title: found.title, url: found.url, site: found.siteUrl, description: '', source: 'url' }] };
    } catch (err) {
      return { results: [], warning: err.message };
    }
  }
  const local = searchCatalog(q);
  let remote = [];
  let warning = null;
  try {
    remote = await searchFeedly(q, locale);
  } catch (err) {
    warning = `La recherche élargie est indisponible pour le moment (${err.message}). Voici les résultats de l'annuaire intégré.`;
  }
  const seen = new Set(local.map((f) => f.url.replace(/^https?:\/\//, '').replace(/\/$/, '')));
  const merged = [...local, ...remote.filter((r) => !seen.has(r.url.replace(/^https?:\/\//, '').replace(/\/$/, '')))];
  return { results: merged.slice(0, 36), warning };
}

/** Lit un fichier OPML (export d'un autre lecteur RSS) : URL, titre et dossier de chaque abonnement. */
export function parseOpml(text) {
  const out = [];
  const stack = [];
  const attr = (tag, name) => {
    const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i')) || tag.match(new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i'));
    return m ? m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>') : null;
  };
  for (const m of String(text).matchAll(/<\/outline\s*>|<outline\b[^>]*?(\/?)>/gi)) {
    const tag = m[0];
    if (tag.startsWith('</')) {
      stack.pop();
      continue;
    }
    const xmlUrl = attr(tag, 'xmlUrl');
    const title = attr(tag, 'title') || attr(tag, 'text');
    if (xmlUrl) out.push({ url: xmlUrl.trim(), title: title?.trim() || null, category: stack[stack.length - 1] || null });
    if (!m[1]) stack.push(xmlUrl ? stack[stack.length - 1] || null : title?.trim() || null);
  }
  return out;
}
