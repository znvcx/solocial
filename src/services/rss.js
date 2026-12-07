import dns from 'node:dns/promises';
import net from 'node:net';
import Parser from 'rss-parser';
import { q, now, tx } from '../db/index.js';
import { config } from '../config.js';
import { HttpError, stripHtml, truncate, rand } from '../lib/util.js';
import { enqueue } from '../engine/jobs.js';

const UA = 'Mozilla/5.0 (compatible; Solocial/0.4; lecteur RSS personnel)';
const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*';
const MAX_BYTES = 5 * 1024 * 1024; // un flux ou une page plus lourds sont refusés (mémoire du serveur)
const MAX_REDIRECTS = 5;

// Le téléchargement est fait par safeFetch (chaque redirection est vérifiée) ; rss-parser ne fait qu'analyser.
const parser = new Parser({
  customFields: {
    item: [
      ['media:content', 'mediaContent', { keepArray: true }],
      ['media:thumbnail', 'mediaThumbnail'],
      ['content:encoded', 'contentEncoded'],
    ],
  },
});

// --- Protection SSRF : pas d'URL vers le réseau interne du serveur -------------------
const blocked = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of [
  // Les IPv4 encapsulées (::ffff:7f00:1 = 127.0.0.1) sont vérifiées d'office par BlockList contre les règles IPv4.
  ['::', 127], // :: et ::1
  ['64:ff9b::', 96], // NAT64
  ['2002::', 16], // 6to4
  ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
]) blocked.addSubnet(addr, prefix, 'ipv6');

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return blocked.check(ip, 'ipv4');
  if (net.isIPv6(ip)) return blocked.check(ip, 'ipv6');
  return true;
}

export async function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "Cette adresse n'est pas une URL valide.");
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new HttpError(400, 'Seules les adresses http et https sont acceptées.');
  if (config.allowPrivateUrls) return url;
  let addrs;
  try {
    addrs = await dns.lookup(url.hostname, { all: true });
  } catch {
    throw new HttpError(400, `Le domaine ${url.hostname} est introuvable.`);
  }
  if (addrs.some((a) => isPrivateIp(a.address))) throw new HttpError(400, 'Les adresses du réseau local ne sont pas autorisées sur ce serveur.');
  return url;
}

async function readCapped(res, max) {
  if (Number(res.headers.get('content-length')) > max) {
    await res.body?.cancel();
    throw new Error('réponse trop volumineuse');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > max) throw new Error('réponse trop volumineuse');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * GET protégé : chaque redirection est revérifiée (une URL publique ne peut pas rebondir vers
 * le réseau interne) et la réponse est plafonnée en taille.
 */
async function safeFetch(raw, { accept = FEED_ACCEPT, timeout = 15_000 } = {}) {
  const signal = AbortSignal.timeout(timeout);
  let url = String(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(url);
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: accept }, redirect: 'manual', signal });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      url = new URL(location, url).toString();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`Status code ${res.status}`);
    }
    return readCapped(res, MAX_BYTES);
  }
  throw new Error('trop de redirections');
}

const parseFeedUrl = async (url) => parser.parseString(await safeFetch(url));

// --- Lecture ---------------------------------------------------------------------------
function imageOf(item) {
  const fromMedia = item.mediaContent?.find?.((m) => m?.$?.url && (!m.$.medium || m.$.medium === 'image'))?.$?.url;
  const enclosure = item.enclosure?.url && /^image\//.test(item.enclosure.type || 'image/') ? item.enclosure.url : null;
  const thumb = item.mediaThumbnail?.$?.url;
  const inline = (item.contentEncoded || item.content || '').match(/<img[^>]+src=["']([^"']+)["']/i)?.[1];
  const url = fromMedia || enclosure || thumb || inline;
  return url && /^https?:\/\//.test(url) ? url : null;
}

async function discover(url) {
  const html = await safeFetch(url, { accept: 'text/html,application/xhtml+xml', timeout: 12_000 });
  const tag = html.match(/<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]*>/i)?.[0];
  const href = tag?.match(/href=["']([^"']+)["']/i)?.[1];
  return href ? new URL(href, url).toString() : null;
}

/** Valide une URL de flux (avec découverte automatique depuis une page web). */
export async function resolveFeed(raw) {
  const url = (await assertPublicUrl(raw.trim())).toString();
  try {
    const feed = await parseFeedUrl(url);
    return { url, title: feed.title?.trim() || new URL(url).hostname, siteUrl: feed.link || null };
  } catch {
    // 1. La page annonce son flux (<link rel="alternate">) ; 2. sinon, on essaie les chemins habituels.
    const announced = await discover(url).catch(() => null);
    const origin = new URL(url).origin;
    const candidates = [announced, ...['/feed', '/rss', '/feed.xml', '/rss.xml', '/atom.xml', '/index.xml', '/feed/'].map((p) => origin + p)].filter(Boolean);
    for (const candidate of [...new Set(candidates)]) {
      if (candidate === url) continue;
      try {
        const feed = await parseFeedUrl(candidate);
        return { url: candidate, title: feed.title?.trim() || new URL(candidate).hostname, siteUrl: feed.link || url };
      } catch {}
    }
    throw new HttpError(400, "Aucun flux RSS ou Atom trouvé à cette adresse. Colle l'URL du flux (souvent /feed, /rss ou .xml).");
  }
}

/**
 * Récupère un flux, enregistre les nouveaux articles et programme leur publication,
 * étalée dans le temps pour que le fil ait l'air humain.
 */
export async function fetchFeed(feed, { initial = false } = {}) {
  try {
    const parsed = await parseFeedUrl(feed.url);
    const items = (parsed.items || [])
      .map((it) => ({
        guid: String(it.guid || it.id || it.link || it.title || '').slice(0, 500),
        title: stripHtml(it.title || '').slice(0, 300),
        link: it.link || null,
        summary: truncate(stripHtml(it.contentSnippet || it.summary || it.content || it.contentEncoded || ''), 900),
        image: imageOf(it),
        // Une date illisible ferait planter toute la lecture du flux (toISOString sur NaN).
        published: Number.isFinite(Date.parse(it.isoDate)) ? new Date(it.isoDate) : null,
      }))
      .filter((it) => it.guid && it.title)
      .sort((a, b) => (b.published?.getTime() || 0) - (a.published?.getTime() || 0));

    // Une seule transaction : un flux de 50 articles = une écriture disque au lieu de 50.
    const fresh = [];
    tx(() => {
      for (const it of items) {
        const r = q.run(
          `INSERT OR IGNORE INTO articles (user_id, feed_id, guid, title, link, summary, image_url, published_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'skipped')`,
          feed.user_id,
          feed.id,
          it.guid,
          it.title,
          it.link,
          it.summary,
          it.image,
          it.published ? now(it.published.getTime() - Date.now()) : null
        );
        if (r.changes) fresh.push({ id: r.lastInsertRowid, ...it });
      }
    });

    // On ne publie que les plus récents ; le reste est archivé sans appel au LLM.
    const maxAge = 3 * 24 * 3600_000;
    const toPost = fresh.filter((it) => !it.published || Date.now() - it.published.getTime() < maxAge).slice(0, initial ? 3 : config.maxPostsPerFetch);
    let delay = initial ? rand(3_000, 8_000) : rand(20_000, 90_000);
    for (const it of toPost) {
      q.run("UPDATE articles SET status = 'pending' WHERE id = ?", it.id);
      enqueue(feed.user_id, 'article_post', { articleId: it.id }, delay);
      delay += initial ? rand(15_000, 35_000) : rand(2 * 60_000, 9 * 60_000);
    }

    q.run(
      'UPDATE feeds SET last_fetched_at = ?, last_error = NULL, title = COALESCE(title, ?), site_url = COALESCE(site_url, ?) WHERE id = ?',
      now(),
      parsed.title || null,
      parsed.link || null,
      feed.id
    );
    return { found: items.length, fresh: fresh.length, queued: toPost.length };
  } catch (err) {
    q.run('UPDATE feeds SET last_fetched_at = ?, last_error = ? WHERE id = ?', now(), truncate(err.message, 300), feed.id);
    return { error: err.message };
  }
}

/** Aperçu d'un flux avant de le suivre : titre, description et derniers articles. */
export async function previewFeed(raw) {
  const url = (await assertPublicUrl(raw)).toString();
  const feed = await parseFeedUrl(url);
  return {
    url,
    title: feed.title?.trim() || new URL(url).hostname,
    site: feed.link || null,
    description: truncate(stripHtml(feed.description || ''), 200),
    items: (feed.items || []).slice(0, 5).map((it) => ({
      title: stripHtml(it.title || '').slice(0, 200),
      link: it.link || null,
      date: it.isoDate || null,
      image: imageOf(it),
    })),
  };
}
