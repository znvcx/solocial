import dns from 'node:dns/promises';
import net from 'node:net';
import Parser from 'rss-parser';
import { q, now } from '../db/index.js';
import { config } from '../config.js';
import { HttpError, stripHtml, truncate, rand } from '../lib/util.js';
import { enqueue } from '../engine/jobs.js';

const UA = 'Mozilla/5.0 (compatible; Solocial/0.1; lecteur RSS personnel)';

const parser = new Parser({
  timeout: 15_000,
  headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' },
  customFields: {
    item: [
      ['media:content', 'mediaContent', { keepArray: true }],
      ['media:thumbnail', 'mediaThumbnail'],
      ['content:encoded', 'contentEncoded'],
    ],
  },
});

// --- Protection SSRF : pas d'URL vers le réseau interne du serveur -------------------
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPrivateIp(v6.slice(7));
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80');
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
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12_000) });
  const html = await res.text();
  const tag = html.match(/<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]*>/i)?.[0];
  const href = tag?.match(/href=["']([^"']+)["']/i)?.[1];
  return href ? new URL(href, url).toString() : null;
}

/** Valide une URL de flux (avec découverte automatique depuis une page web). */
export async function resolveFeed(raw) {
  const url = (await assertPublicUrl(raw.trim())).toString();
  try {
    const feed = await parser.parseURL(url);
    return { url, title: feed.title?.trim() || new URL(url).hostname, siteUrl: feed.link || null };
  } catch {
    // 1. La page annonce son flux (<link rel="alternate">) ; 2. sinon, on essaie les chemins habituels.
    const announced = await discover(url).catch(() => null);
    const origin = new URL(url).origin;
    const candidates = [announced, ...['/feed', '/rss', '/feed.xml', '/rss.xml', '/atom.xml', '/index.xml', '/feed/'].map((p) => origin + p)].filter(Boolean);
    for (const candidate of [...new Set(candidates)]) {
      if (candidate === url) continue;
      try {
        await assertPublicUrl(candidate);
        const feed = await parser.parseURL(candidate);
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
    await assertPublicUrl(feed.url);
    const parsed = await parser.parseURL(feed.url);
    const items = (parsed.items || [])
      .map((it) => ({
        guid: String(it.guid || it.id || it.link || it.title || '').slice(0, 500),
        title: stripHtml(it.title || '').slice(0, 300),
        link: it.link || null,
        summary: truncate(stripHtml(it.contentSnippet || it.summary || it.content || it.contentEncoded || ''), 900),
        image: imageOf(it),
        published: it.isoDate ? new Date(it.isoDate) : null,
      }))
      .filter((it) => it.guid && it.title)
      .sort((a, b) => (b.published?.getTime() || 0) - (a.published?.getTime() || 0));

    const fresh = [];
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
  const feed = await parser.parseURL(url);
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
