import { createHash } from 'node:crypto';
import { q, tx, parseTime } from '../db/index.js';
import { jsonParse } from '../lib/util.js';
import { emitBubble } from '../lib/bubble.js';
import { activeSince } from '../lib/auth.js';
import { OFFICIAL_PROFILE, CHANGELOG, TIPS } from '../catalog/official.js';
import { getPost, filWhere } from './posts.js';

export const TIP_INTERVAL_MS = 48 * 3600_000; // un message « Saviez-vous que… » tous les ~2 jours
export const TIP_COOLDOWN_MS = 4 * 3600_000;  // pas de doublon juste après une annonce de version

/** Garantit la présence du compte officiel @solocial dans la bulle. */
export function ensureOfficialPersona(bubbleId) {
  const existing = q.one('SELECT * FROM personas WHERE user_id = ? AND official = 1', bubbleId);
  if (existing) return existing;

  const taken = (h) =>
    q.one('SELECT 1 FROM personas WHERE user_id = ? AND handle = ?', bubbleId, h) ||
    q.one('SELECT 1 FROM users WHERE bubble_id = ? AND username = ?', bubbleId, h);

  let handle = OFFICIAL_PROFILE.handle;
  if (taken(handle)) {
    handle = `${OFFICIAL_PROFILE.handle}_app`;
    for (let i = 2; taken(handle); i++) handle = `${OFFICIAL_PROFILE.handle}_app${i}`;
  }

  const r = q.run(
    `INSERT INTO personas (user_id, handle, display_name, avatar_seed, bio, tone, style, stance, interests, activity, followers,
       archetype, worldview, agreeableness, register, length_pref, ai_key_id, official)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, '', '', 50, '', '', NULL, 1)`,
    bubbleId,
    handle,
    OFFICIAL_PROFILE.displayName,
    OFFICIAL_PROFILE.avatarSeed,
    OFFICIAL_PROFILE.bio,
    OFFICIAL_PROFILE.tone,
    OFFICIAL_PROFILE.style,
    OFFICIAL_PROFILE.stance,
    JSON.stringify(OFFICIAL_PROFILE.interests)
  );
  return q.one('SELECT * FROM personas WHERE id = ?', r.lastInsertRowid);
}

function postOfficial(bubbleId, persona, { key, content, topics = [] }, { emit = true } = {}) {
  const postId = tx(() => {
    const mark = q.run('INSERT OR IGNORE INTO official_posts (user_id, key) VALUES (?, ?)', bubbleId, key);
    if (!mark.changes) return null;
    const r = q.run(
      'INSERT INTO posts (user_id, persona_id, content, topics) VALUES (?, ?, ?, ?)',
      bubbleId,
      persona.id,
      content,
      JSON.stringify(topics)
    );
    return r.lastInsertRowid;
  });
  if (postId && emit) emitBubble(bubbleId, 'post:new', { post: getPost(bubbleId, postId) });
  return postId;
}

/**
 * Publie les annonces de version manquantes pour cette bulle.
 * Une bulle qui n'a encore reçu aucune annonce ne reçoit que la dernière version
 * (les précédentes sont marquées comme déjà vues pour ne pas inonder le fil).
 */
export function syncOfficialChangelog(bubbleId, { emit = true } = {}) {
  const persona = ensureOfficialPersona(bubbleId);
  if (!persona || persona.muted || !CHANGELOG.length) return [];

  const seen = new Set(
    q.all("SELECT key FROM official_posts WHERE user_id = ? AND key LIKE 'changelog:%'", bubbleId).map((r) => r.key)
  );
  if (seen.size === 0 && CHANGELOG.length > 1) {
    tx(() => {
      for (const entry of CHANGELOG.slice(0, -1)) {
        q.run('INSERT OR IGNORE INTO official_posts (user_id, key) VALUES (?, ?)', bubbleId, `changelog:${entry.version}`);
        seen.add(`changelog:${entry.version}`);
      }
    });
  }

  const created = [];
  for (const entry of CHANGELOG) {
    const key = `changelog:${entry.version}`;
    if (seen.has(key)) continue;
    const id = postOfficial(bubbleId, persona, { key, content: entry.content, topics: entry.topics }, { emit });
    if (id) created.push(id);
  }
  return created;
}

/** Publie une astuce « Saviez-vous que… » si le délai depuis la dernière est écoulé. */
export function maybePostOfficialTip(
  bubbleId,
  { nowMs = Date.now(), minIntervalMs = TIP_INTERVAL_MS, minCooldownMs = TIP_COOLDOWN_MS, emit = true } = {}
) {
  const persona = ensureOfficialPersona(bubbleId);
  if (!persona || persona.muted || !TIPS.length) return null;

  const lastTip = q.one("SELECT MAX(posted_at) AS at FROM official_posts WHERE user_id = ? AND key LIKE 'tip:%'", bubbleId);
  if (lastTip?.at && nowMs - parseTime(lastTip.at) < minIntervalMs) return null;

  const lastAny = q.one('SELECT MAX(posted_at) AS at FROM official_posts WHERE user_id = ?', bubbleId);
  if (lastAny?.at && nowMs - parseTime(lastAny.at) < minCooldownMs) return null;

  const seen = new Set(
    q.all("SELECT key FROM official_posts WHERE user_id = ? AND key LIKE 'tip:%'", bubbleId).map((r) => r.key)
  );
  const next = TIPS.find((t) => !seen.has(t.key));
  if (!next) return null;

  return postOfficial(bubbleId, persona, next, { emit });
}

/** Les annonces déjà publiées prennent le texte actuel du catalogue. */
export function rewordAnnouncements() {
  const current = new Map(CHANGELOG.filter((e) => e.was).map((e) => [e.was, e.content]));
  for (const p of q.all('SELECT p.id, p.content FROM posts p JOIN personas pe ON pe.id = p.persona_id WHERE pe.official = 1')) {
    const text = current.get(createHash('sha256').update(p.content).digest('hex').slice(0, 16));
    if (text) q.run('UPDATE posts SET content = ? WHERE id = ?', text, p.id);
  }
}

/**
 * Au démarrage, donc après chaque mise à jour : annonce la nouvelle version dans toutes les bulles,
 * présentes ou non (0 jeton). Sans cela, il fallait être là au moment d'un passage périodique.
 */
export function announceReleases() {
  rewordAnnouncements();
  for (const b of q.all('SELECT id FROM users WHERE bubble_id = id')) syncOfficialChangelog(b.id, { emit: false });
}

/** Passage périodique : assure le compte officiel, le changelog et les astuces des bulles actives. */
export function officialSweep() {
  const bubbles = q.all('SELECT id FROM users WHERE bubble_id = id AND active_at >= ?', activeSince());
  for (const b of bubbles) {
    syncOfficialChangelog(b.id);
    maybePostOfficialTip(b.id);
  }
}

/**
 * L'annonce de la dernière version, en tête du fil tant que la personne ne l'a pas vue.
 * null si elle l'a vue ou écartée, ou ne suit pas @solocial (ou l'a mis en sourdine).
 */
export function pinnedAnnouncement(viewer) {
  const latest = CHANGELOG.at(-1);
  if (!latest) return null;
  const f = filWhere(viewer.id);
  const row = q.one(
    `SELECT p.id FROM posts p JOIN personas pe ON pe.id = p.persona_id LEFT JOIN articles a ON a.id = p.article_id
     WHERE p.user_id = ? AND pe.official = 1 AND p.content = ? AND ${f.where.join(' AND ')} ORDER BY p.id DESC LIMIT 1`,
    viewer.bubble,
    latest.content,
    ...f.params
  );
  const seen = q.one('SELECT seen_announcement AS id FROM users WHERE id = ?', viewer.id)?.id;
  return row && row.id !== seen ? { ...getPost(viewer.bubble, row.id, viewer), pinned: true, reason: { kind: 'official' } } : null;
}

/** L'annonce a été affichée à l'écran : elle redevient un post comme les autres. */
export function markAnnouncementSeen(userId, postId) {
  q.run('UPDATE users SET seen_announcement = ? WHERE id = ?', postId, userId);
}

/** Message d'accueil de @solocial lorsqu'un proche rejoint la bulle (0 jeton). */
export function welcomeHumanOfficial(bubbleId, humanId, { emit = true } = {}) {
  const persona = ensureOfficialPersona(bubbleId);
  if (!persona || persona.muted) return null;
  const human = q.one('SELECT id, username, display_name FROM users WHERE id = ?', humanId);
  if (!human) return null;
  const content = `Bienvenue dans la bulle, ${human.display_name} (@${human.username}) ! 👋\n\nIci, tu partages les mêmes sources et les mêmes membres que tes proches, tout en gardant ton propre fil « Pour toi », tes lectures et tes notifications.`;
  return postOfficial(
    bubbleId,
    persona,
    { key: `welcome:human:${human.id}`, content, topics: ['bulle', 'solocial'] },
    { emit }
  );
}

/** Message d'accueil de @solocial lorsqu'un nouveau persona est ajouté à la bulle (0 jeton). */
export function welcomePersonaOfficial(bubbleId, newPersona, { emit = true } = {}) {
  const persona = ensureOfficialPersona(bubbleId);
  if (!persona || persona.muted || !newPersona?.id) return null;
  const interests = jsonParse(newPersona.interests, []).slice(0, 3);
  const content = `Un nouveau membre rejoint la bulle : bienvenue à ${newPersona.display_name} (@${newPersona.handle}) ! 🎉${interests.length ? `\n\nSes sujets favoris : ${interests.join(', ')}.` : ''}`;
  return postOfficial(
    bubbleId,
    persona,
    { key: `welcome:persona:${newPersona.id}`, content, topics: [...interests, 'solocial'] },
    { emit }
  );
}
