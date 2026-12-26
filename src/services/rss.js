import Parser from 'rss-parser';
import { q, now, tx } from '../db/index.js';
import { config } from '../config.js';
import { HttpError, stripHtml, truncate, rand } from '../lib/util.js';
import { assertPublicUrl, safeGet, safeFetch } from '../lib/net.js';
import { enqueue } from '../engine/jobs.js';
import { emit } from '../lib/events.js';
import { humanIds } from '../lib/bubble.js';
import { loadRules, isFiltered } from './filters.js';
import { htmlToBlocks, blocksLength } from './reader.js';
import { unreadTotal } from './articles.js';
import { verbosityOf, ARTICLES_PER_HOUR } from './tuning.js';
import { isBlocked } from './budget.js';

/**
 * Combien d'articles la bulle peut encore confier à ses membres cette heure-ci : le réglage « articles partagés »,
 * moins ceux déjà programmés depuis une heure. Budget atteint : aucun (ils restent lisibles dans le lecteur).
 */
function articleAllowance(bubbleId, wanted) {
  if (isBlocked(bubbleId)) return 0;
  const cap = ARTICLES_PER_HOUR[verbosityOf(q.one('SELECT verbosity FROM users WHERE id = ?', bubbleId)).articles];
  if (cap == null) return wanted;
  const recent = q.one("SELECT COUNT(*) AS n FROM jobs WHERE user_id = ? AND type = 'article_post' AND created_at >= ?", bubbleId, now(-3600_000)).n;
  return Math.max(0, Math.min(wanted, cap - recent));
}

const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*';

// rss-parser appelle toISOString() sans garde sur <published> et <updated> en Atom : une seule date
// illisible ferait échouer tout le flux. On écarte les valeurs non analysables avant son traitement.
class SafeParser extends Parser {
  parseItemAtom(entry) {
    const validDates = (v) => (Array.isArray(v) ? v.filter((d) => typeof d === 'string' && Number.isFinite(Date.parse(d))) : v);
    return super.parseItemAtom({ ...entry, published: validDates(entry.published), updated: validDates(entry.updated) });
  }
}

// Le téléchargement est fait par safeGet (lib/net.js : SSRF, redirections, taille) ; rss-parser ne fait qu'analyser.
const parser = new SafeParser({
  customFields: {
    item: [
      ['media:content', 'mediaContent', { keepArray: true }],
      ['media:thumbnail', 'mediaThumbnail'],
      ['content:encoded', 'contentEncoded'],
    ],
  },
});

const textOf = (v) => (typeof v === 'string' ? v : typeof v?._ === 'string' ? v._ : '');

export const parseFeed = (xml) => parser.parseString(xml);
const parseFeedUrl = async (url) => parseFeed(await safeGet(url, { accept: FEED_ACCEPT }));

// --- Lecture ---------------------------------------------------------------------------
function imageOf(item) {
  const fromMedia = item.mediaContent?.find?.((m) => m?.$?.url && (!m.$.medium || m.$.medium === 'image'))?.$?.url;
  const enc = item.enclosure;
  const enclosure = enc?.url && (/^image\//i.test(enc.type || '') || (!enc.type && /\.(jpe?g|png|gif|webp|avif|svg)([?#]|$)/i.test(enc.url))) ? enc.url : null;
  const thumb = item.mediaThumbnail?.$?.url;
  const inline = (textOf(item.contentEncoded) || textOf(item.content)).match(/<img[^>]+src=["']([^"']+)["']/i)?.[1];
  const url = fromMedia || enclosure || thumb || inline;
  return url && /^https?:\/\//.test(url) ? url : null;
}

async function discover(url) {
  const html = await safeGet(url, { accept: 'text/html,application/xhtml+xml', timeout: 12_000 });
  const tag = html.match(/<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]*>/i)?.[0];
  const href = tag?.match(/href=["']([^"']+)["']/i)?.[1];
  return href ? new URL(href, url).toString() : null;
}

/** Valide une URL de flux (avec découverte automatique depuis une page web). */
export async function resolveFeed(raw) {
  const url = (await assertPublicUrl(raw.trim())).toString();
  try {
    const feed = await parseFeedUrl(url);
    return { url, title: textOf(feed.title).trim() || new URL(url).hostname, siteUrl: textOf(feed.link) || null };
  } catch {
    // 1. La page annonce son flux (<link rel="alternate">) ; 2. sinon, on essaie les chemins habituels.
    const announced = await discover(url).catch(() => null);
    const origin = new URL(url).origin;
    const candidates = [announced, ...['/feed', '/rss', '/feed.xml', '/rss.xml', '/atom.xml', '/index.xml', '/feed/'].map((p) => origin + p)].filter(Boolean);
    for (const candidate of [...new Set(candidates)]) {
      if (candidate === url) continue;
      try {
        const feed = await parseFeedUrl(candidate);
        return { url: candidate, title: textOf(feed.title).trim() || new URL(candidate).hostname, siteUrl: textOf(feed.link) || url };
      } catch {}
    }
    throw new HttpError(400, "Aucun flux RSS ou Atom trouvé à cette adresse. Colle l'URL du flux (souvent /feed, /rss ou .xml).");
  }
}

/**
 * Récupère un flux, enregistre les nouveaux articles et programme leur publication,
 * étalée dans le temps pour que le fil ait l'air humain.
 */
/** Texte intégral fourni par le flux lui-même (beaucoup de blogs publient l'article entier). */
function feedFullText(it, link) {
  const html = textOf(it.contentEncoded) || textOf(it.content);
  // Plus long que le résumé (900 caractères) : le flux en dit davantage que ce qu'on garde en résumé.
  if (stripHtml(html).length < 1000) return null;
  try {
    const blocks = htmlToBlocks(html.slice(0, 400_000), link || undefined);
    return blocksLength(blocks) >= 900 ? JSON.stringify({ source: 'feed', blocks }) : null;
  } catch {
    return null;
  }
}

const OLD_ON_FIRST_READ = 7 * 24 * 3600_000;

function mediaOf(it) {
  const enc = it.enclosure;
  if (!enc?.url || !/^https?:\/\//i.test(enc.url)) return { url: null, type: null };
  const type = String(enc.type || '').toLowerCase();
  if (type.startsWith('audio/') || type.startsWith('video/') || /\.(mp3|m4a|ogg|opus|wav|mp4|webm)(\?|$)/i.test(enc.url)) {
    return { url: enc.url.slice(0, 1000), type: type.slice(0, 80) || (/\.(mp4|webm)/i.test(enc.url) ? 'video/mp4' : 'audio/mpeg') };
  }
  return { url: null, type: null };
}

export async function fetchFeed(feed, { initial = false } = {}) {
  try {
    // Lecture conditionnelle : si le serveur répond 304, rien n'a changé et rien n'est téléchargé.
    const conditional = {};
    if (feed.etag) conditional['If-None-Match'] = feed.etag;
    if (feed.last_modified) conditional['If-Modified-Since'] = feed.last_modified;
    const res = await safeFetch(feed.url, { accept: FEED_ACCEPT, headers: conditional });
    if (res.status === 304) {
      q.run('UPDATE feeds SET last_fetched_at = ?, last_error = NULL WHERE id = ?', now(), feed.id);
      return { found: 0, fresh: 0, queued: 0, notModified: true };
    }
    const parsed = await parseFeed(res.text);
    const firstRead = !feed.last_fetched_at;
    const rules = loadRules(feed.user_id);
    const items = (parsed.items || [])
      .map((it) => {
        const media = mediaOf(it);
        return {
          guid: (textOf(it.guid) || textOf(it.id) || textOf(it.link) || textOf(it.title)).slice(0, 500),
          title: stripHtml(textOf(it.title)).slice(0, 300),
          link: textOf(it.link) || null,
          summary: truncate(stripHtml(textOf(it.contentSnippet) || textOf(it.summary) || textOf(it.content) || textOf(it.contentEncoded)), 900),
          image: imageOf(it),
          mediaUrl: media.url,
          mediaType: media.type,
          raw: it,
          // Une date illisible ferait planter toute la lecture du flux (toISOString sur NaN).
          published: Number.isFinite(Date.parse(it.isoDate)) ? new Date(it.isoDate) : null,
        };
      })
      .filter((it) => it.guid && it.title)
      .sort((a, b) => (b.published?.getTime() || 0) - (a.published?.getTime() || 0));

    // Une seule transaction : un flux de 50 articles = une écriture disque au lieu de 50.
    // Du plus ancien au plus récent : à date égale, l'ordre d'arrivée reste chronologique.
    const fresh = [];
    const known = new Set(q.all('SELECT guid FROM articles WHERE feed_id = ?', feed.id).map((r) => r.guid));
    tx(() => {
      for (const it of [...items].reverse()) {
        if (known.has(it.guid)) continue;
        const published = it.published ? now(Math.min(0, it.published.getTime() - Date.now())) : null;
        const filtered = isFiltered(rules, feed.id, it.title, it.summary);
        // Première lecture d'une source : ses vieux articles arrivent déjà lus, pour ne pas noyer les non lus.
        const old = firstRead && it.published && Date.now() - it.published.getTime() > OLD_ON_FIRST_READ;
        const r = q.run(
          `INSERT OR IGNORE INTO articles (user_id, feed_id, guid, title, link, summary, image_url, media_url, media_type, published_at, sort_at, read_at, filtered, full_text, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'skipped')`,
          feed.user_id,
          feed.id,
          it.guid,
          it.title,
          it.link,
          it.summary,
          it.image,
          it.mediaUrl,
          it.mediaType,
          it.published ? now(it.published.getTime() - Date.now()) : null,
          published || now(),
          old ? now() : null,
          filtered ? 1 : 0,
          filtered ? null : feedFullText(it.raw, it.link)
        );
        if (r.changes && !filtered) fresh.push({ id: r.lastInsertRowid, ...it });
      }
    });
    fresh.reverse();

    // On ne publie que les plus récents ; le reste est archivé sans appel au LLM.
    const maxAge = 3 * 24 * 3600_000;
    const recentItems = fresh.filter((it) => !it.published || Date.now() - it.published.getTime() < maxAge);
    const toPost = recentItems.slice(0, articleAllowance(feed.user_id, initial ? 3 : config.maxPostsPerFetch));
    let delay = initial ? rand(3_000, 8_000) : rand(20_000, 90_000);
    // Une seule transaction : 2 écritures par article, donc une seule synchronisation disque.
    tx(() => {
      for (const it of toPost) {
        q.run("UPDATE articles SET status = 'pending' WHERE id = ?", it.id);
        enqueue(feed.user_id, 'article_post', { articleId: it.id }, delay);
        delay += initial ? rand(15_000, 35_000) : rand(2 * 60_000, 9 * 60_000);
      }
    });

    q.run(
      'UPDATE feeds SET last_fetched_at = ?, last_error = NULL, title = COALESCE(title, ?), site_url = COALESCE(site_url, ?), etag = ?, last_modified = ? WHERE id = ?',
      now(),
      truncate(stripHtml(textOf(parsed.title)), 120) || null,
      textOf(parsed.link) || null,
      String(res.headers.etag || '').slice(0, 300) || null,
      String(res.headers['last-modified'] || '').slice(0, 100) || null,
      feed.id
    );
    // Chaque humain de la bulle voit son propre compteur de non lus.
    if (fresh.length) for (const id of humanIds(feed.user_id)) emit(id, 'articles', { unread: unreadTotal({ id, bubble: feed.user_id }) });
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
    title: textOf(feed.title).trim() || new URL(url).hostname,
    site: textOf(feed.link) || null,
    description: truncate(stripHtml(textOf(feed.description)), 200),
    items: (feed.items || []).slice(0, 5).map((it) => ({
      title: stripHtml(textOf(it.title)).slice(0, 200),
      link: textOf(it.link) || null,
      date: it.isoDate || null,
      image: imageOf(it),
    })),
  };
}
