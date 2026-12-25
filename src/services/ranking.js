// Le fil « Pour toi » : les mêmes posts pour toute la bulle, dans un ordre propre à chaque personne.
// Pas de boîte noire : chaque post classé porte la raison principale de sa place (reason), affichée dans le fil.
import { randomUUID } from 'node:crypto';
import { q, now, parseTime } from '../db/index.js';
import { HttpError, norm, jsonParse } from '../lib/util.js';
import { extractTopics as quickTopics } from '../llm/demo.js';
import { interestMap } from './settings.js';
import { recentFilRows, hydratePosts } from './posts.js';
import { ARTICLE_SELECT, articleRows, scopeWhere, toArticle } from './articles.js';

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Profil d'affinité d'une personne : ses sujets, poids ramenés entre -1 et 1 (1 = son sujet le plus fort).
 * Chaque sujet sait se reconnaître dans un texte (en début de mot, sans accents ni casse).
 */
function profileFromMap(map) {
  const max = Math.max(1, ...[...map.values()].filter((w) => w > 0));
  return [...map]
    .filter(([t]) => norm(t).length >= 2)
    .map(([topic, w]) => ({ topic, key: norm(topic), w: Math.max(-1, w / max), re: new RegExp(`(^|[^a-z0-9])${escapeRe(norm(topic))}`) }));
}

export function profileOf(userId) {
  return profileFromMap(interestMap(userId));
}

/**
 * Affinité entre un profil et un contenu (sujets étiquetés + texte libre).
 * Renvoie un score (négatif si le contenu touche un sujet écarté) et les sujets aimés qui l'expliquent.
 */
export function affinity(profile, topics = [], text = '') {
  const keys = topics.map(norm).filter(Boolean);
  const body = norm(text);
  let score = 0;
  const hits = [];
  for (const p of profile) {
    let m = 0;
    for (const k of keys) m = Math.max(m, k === p.key ? 1 : k.includes(p.key) || p.key.includes(k) ? 0.5 : 0);
    if (m < 1 && body && p.re.test(body)) m = Math.max(m, 0.6);
    if (!m) continue;
    score += m * p.w;
    if (p.w > 0) hits.push({ topic: p.topic, v: m * p.w });
  }
  hits.sort((a, b) => b.v - a.v);
  return { score: Math.max(-1.5, Math.min(2, score)), topics: hits.slice(0, 2).map((h) => h.topic) };
}

/** Membres IA et proches dont la personne a aimé les posts ces deux derniers mois. */
function likedAuthors(userId) {
  const rows = q.all(
    `SELECT p.persona_id, p.author_id, COUNT(*) AS n FROM likes l JOIN posts p ON p.id = l.post_id
     WHERE l.author_id = ? AND l.created_at >= ? GROUP BY p.persona_id, p.author_id`,
    userId,
    now(-60 * 24 * 3600_000)
  );
  const personas = new Map();
  const humans = new Map();
  for (const r of rows) {
    if (r.persona_id) personas.set(r.persona_id, r.n);
    else if (r.author_id) humans.set(r.author_id, r.n);
  }
  return { personas, humans };
}

const mentionRe = (handle) => new RegExp(`(^|[\\s(])@${escapeRe(handle)}(?![a-z0-9_])`, 'i');

/** Score d'un post pour une personne, et la raison principale de sa place. */
function scorePost(row, ctx) {
  const hours = Math.max(0, (ctx.at - parseTime(row.created_at)) / 3600_000);
  const fresh = 1 / (1 + hours / 8) ** 1.1;
  const topics = jsonParse(row.topics, []);
  const aff = affinity(ctx.profile, topics, `${row.a_title || ''} ${row.persona_id ? '' : row.content}`);
  const human = !row.persona_id;
  const mine = human && row.author_id === ctx.userId;
  const fromProche = human && !mine;
  const mentioned = !mine && ctx.mention.test(row.content);
  const fav = row.persona_id ? ctx.liked.personas.get(row.persona_id) || 0 : ctx.liked.humans.get(row.author_id) || 0;
  const engagement = Math.log1p(row.like_count + 2 * row.comment_count);

  let s = 1 + 1.6 * aff.score;
  if (fromProche) s += 1.6; // les proches d'abord : c'est avec eux qu'on parle
  if (mine && hours < 24) s += 0.4;
  if (mentioned) s += 2;
  s += Math.min(0.8, fav * 0.15);
  s += 0.12 * engagement;
  if (row.a_read && !fromProche) s -= 0.3; // article déjà lu : moins urgent

  let reason = null;
  if (mentioned) reason = { kind: 'mention' };
  else if (fromProche) reason = { kind: 'proche' };
  else if (aff.topics.length && aff.score > 0.25) reason = { kind: 'interest', topics: aff.topics };
  else if (row.pe_official) reason = { kind: 'official' };
  else if (fav >= 3) reason = { kind: 'favori' };
  else if (hours < 2) reason = { kind: 'recent' };
  return { score: s * fresh, reason, author: row.persona_id ? `p${row.persona_id}` : `u${row.author_id}` };
}

/**
 * Fil « Pour toi ». at : l'heure du premier chargement (les pages suivantes classent le même ensemble).
 * Quand le classement est épuisé, olderBefore indique où reprendre dans l'ordre chronologique.
 */
export function rankedFil(viewer, { at = now(), offset = 0, limit = 20, username = '' } = {}) {
  const rows = recentFilRows(viewer, { at });
  const ctx = { userId: viewer.id, at: parseTime(at), profile: profileOf(viewer.id), liked: likedAuthors(viewer.id), mention: username ? mentionRe(username) : /$^/ };
  const scored = rows.map((row) => ({ row, ...scorePost(row, ctx) })).sort((a, b) => b.score - a.score);
  // Diversité : le deuxième post d'un même auteur perd un peu, le troisième davantage.
  const seen = new Map();
  for (const x of scored) {
    const n = seen.get(x.author) || 0;
    seen.set(x.author, n + 1);
    x.score *= 0.88 ** n;
  }
  scored.sort((a, b) => b.score - a.score);
  const page = scored.slice(offset, offset + limit);
  const exhausted = offset + limit >= scored.length;
  const oldest = rows.length ? rows[rows.length - 1].uuid : null;
  const hydrated = hydratePosts(page.map((x) => x.row), viewer);
  return {
    posts: hydrated.map((p, i) => ({ ...p, reason: page[i].reason })),
    at,
    next: exhausted ? null : offset + limit,
    // Au-delà de la fenêtre classée, le fil continue dans l'ordre chronologique.
    olderBefore: exhausted ? oldest : null,
  };
}

/** Ce que lit une personne, source par source, sur le dernier mois : part de ses lectures. */
function feedShare(userId) {
  const rows = q.all(
    `SELECT a.feed_id, COUNT(*) AS n FROM article_marks m JOIN articles a ON a.id = m.article_id
     WHERE m.user_id = ? AND m.read_set = 1 AND m.read_at >= ? GROUP BY a.feed_id`,
    userId,
    now(-30 * 24 * 3600_000)
  );
  const total = rows.reduce((s, r) => s + r.n, 0) || 1;
  return new Map(rows.map((r) => [r.feed_id, r.n / total]));
}

const articleSnapshots = new Map();
const MAX_ARTICLE_SNAPSHOTS = 256;

/** Articles non lus, classés pour une personne : ses sujets, ses sources de prédilection, la fraîcheur. */
function scoreArticles(viewer, scope) {
  const rows = articleRows(viewer, { ...scope, view: 'unread' });
  const profile = profileOf(viewer.id);
  const share = feedShare(viewer.id);
  const t = Date.now();
  return rows
    .map((row) => {
      const topics = jsonParse(row.post_topics, null) || quickTopics(`${row.title} ${row.summary || ''}`).map((x) => x.topic);
      const aff = affinity(profile, topics, `${row.title} ${row.summary || ''}`);
      const hours = Math.max(0, (t - parseTime(row.sort_at)) / 3600_000);
      const fromFeed = share.get(row.feed_id) || 0;
      const s = (1 + 1.8 * aff.score + 1.2 * fromFeed) / (1 + hours / 24);
      const reason = aff.topics.length && aff.score > 0.25 ? { kind: 'interest', topics: aff.topics } : fromFeed >= 0.15 ? { kind: 'source' } : null;
      return { row, s, reason };
    })
    .sort((a, b) => b.s - a.s);
}

export function rankedArticles(viewer, scope, { snapshot = null, offset = 0, limit = 30 } = {}) {
  const scopeKey = JSON.stringify([viewer.id, viewer.bubble, scope.feedId, scope.category]);
  if (snapshot === null && offset === 0) {
    const scored = scoreArticles(viewer, scope);
    const next = limit < scored.length ? limit : null;
    if (next !== null) {
      snapshot = randomUUID();
      const ranking = scored.map(({ row, reason }) => ({ uuid: row.uuid, reason }));
      if (articleSnapshots.size >= MAX_ARTICLE_SNAPSHOTS) articleSnapshots.delete(articleSnapshots.keys().next().value);
      articleSnapshots.set(snapshot, { scopeKey, ranking });
    }
    return {
      articles: scored.slice(0, limit).map(({ row, reason }) => ({ ...toArticle(row), reason })),
      snapshot,
      next,
    };
  }

  const saved = articleSnapshots.get(snapshot);
  if (!saved || saved.scopeKey !== scopeKey) throw new HttpError(409, 'Recharge « Pour toi » pour reprendre le classement.');
  // Les lectures et suppressions laissent leur place dans le classement. La requête
  // remplit la page avec les articles encore non lus, dans leur ordre initial.
  const remaining = saved.ranking.slice(offset);
  const uuids = remaining.map(({ uuid }) => uuid);
  const { where, params } = scopeWhere(viewer.bubble, { ...scope, view: 'unread' });
  const rows = q.all(
    `${ARTICLE_SELECT} JOIN json_each(?) AS rang ON a.uuid = rang.value
     WHERE ${where.join(' AND ')} ORDER BY rang.key LIMIT ?`,
    viewer.id, JSON.stringify(uuids), ...params, limit + 1,
  );
  const page = rows.slice(0, limit);
  return {
    articles: page.map((row) => ({ ...toArticle(row), reason: remaining[uuids.indexOf(row.uuid)].reason })),
    snapshot,
    next: rows.length > limit ? offset + uuids.indexOf(page[page.length - 1].uuid) + 1 : null,
  };
}

/**
 * Le proche le plus concerné par un contenu, s'il l'est franchement : un membre IA pourra l'interpeller.
 * exclude : les humains à ne pas désigner.
 */
export function bestAudience(bubbleId, topics, text, { exclude = [], min = 0.6 } = {}) {
  const humans = q
    .all('SELECT id, username, display_name FROM users WHERE bubble_id = ?', bubbleId)
    .filter((u) => !exclude.includes(u.id));
  if (!humans.length) return null;
  const maps = new Map();
  const rows = q.all(
    `SELECT user_id, topic, weight FROM interests WHERE user_id IN (${humans.map(() => '?').join(',')})`,
    ...humans.map((u) => u.id)
  );
  for (const r of rows) {
    let m = maps.get(r.user_id);
    if (!m) maps.set(r.user_id, (m = new Map()));
    m.set(r.topic, r.weight);
  }
  let best = null;
  for (const u of humans) {
    const aff = affinity(profileFromMap(maps.get(u.id) || new Map()), topics, text);
    if (aff.score >= min && aff.topics.length && (!best || aff.score > best.score)) best = { id: u.id, handle: u.username, name: u.display_name, topics: aff.topics, score: aff.score };
  }
  return best;
}

/** Sujets d'un article, pour nourrir le profil de celui qui le lit ou l'enregistre. */
export function articleTopics(articleId) {
  const post = q.one('SELECT topics FROM posts WHERE article_id = ? ORDER BY id LIMIT 1', articleId);
  const fromPost = jsonParse(post?.topics, []);
  if (fromPost.length) return fromPost.map((topic) => ({ topic, weight: 0.8 }));
  const a = q.one('SELECT title, summary FROM articles WHERE id = ?', articleId);
  return a ? quickTopics(`${a.title} ${a.summary || ''}`).filter((x) => x.weight >= 0.6) : [];
}
