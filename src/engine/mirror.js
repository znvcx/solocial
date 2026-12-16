// L'effet miroir : chaque action de l'utilisateur déclenche une vague de réactions,
// et nourrit son profil d'intérêts pour que la bulle lui ressemble de plus en plus.
import { q, tx } from '../db/index.js';
import { rand, chance, jsonParse } from '../lib/util.js';
import { enqueue } from './jobs.js';
import * as brain from '../services/brain.js';
import { extractTopics as quickTopics } from '../llm/demo.js';
import { getContext, bumpInterests } from '../services/settings.js';
import { ensureCast, pickPersonas, pickDiverse, maybeSpawnMirror } from '../services/personas.js';
import { verbosityOf } from '../services/tuning.js';
import { isBlocked } from '../services/budget.js';
import { heard, mentionedPersonas } from '../services/relations.js';
import { toneScore } from '../services/tone.js';

// Réglage « réactions à vos posts » : aucune, discrètes, normales, nombreuses.
// Nombre de commentaires de base, chance qu'en plus deux membres se répondent, chance qu'un membre rebondisse sur ton commentaire.
const REACTIONS = [
  { comments: 0, extra: 0, exchange: 0, chimeIn: 0 },
  { comments: 1, extra: 0, exchange: 0, chimeIn: 0 },
  { comments: 2, extra: 2, exchange: 0.45, chimeIn: 0.3 },
  { comments: 4, extra: 2, exchange: 0.7, chimeIn: 0.5 },
];

// userId : la bulle. L'auteur humain du post ou du commentaire est dans author_id : c'est son profil qui s'enrichit.
export async function onUserPost(userId, postId) {
  const ctx = getContext(userId);
  const post = q.one('SELECT * FROM posts WHERE id = ? AND user_id = ? AND persona_id IS NULL', postId, userId);
  if (!ctx || !post || post.no_ai) return false;
  // Budget atteint : les réactions sans jetons (likes, émojis, votes) restent, les appels IA sont coupés.
  const quiet = isBlocked(userId);
  if (!quiet) await ensureCast(ctx);
  const authorId = post.author_id || userId;

  const art = post.article_id ? q.one('SELECT title FROM articles WHERE id = ?', post.article_id) : null;
  const topicInput = art ? `${post.content}\n${art.title}` : post.content;
  const quick = quickTopics(topicInput);
  const useLLM = !quiet && !(post.content.length < 40 && quick.some((t) => t.weight >= 1));
  const topics = useLLM ? await brain.extractTopics(ctx, topicInput) : quick;
  const names = topics.map((t) => t.topic);
  q.run('UPDATE posts SET topics = ? WHERE id = ?', JSON.stringify(names), postId);
  bumpInterests(authorId, topics, 1);
  // Interpeller un membre dans un post, c'est lui parler : il retient le ton.
  const mentionedIds = mentionedPersonas(userId, post.content);
  for (const id of mentionedIds) heard(authorId, id, toneScore(post.content));

  const echo = Math.max(0, ctx.user.echo_level); // le mode hostile (négatif) ne change pas le nombre de likes
  const r = quiet ? REACTIONS[0] : REACTIONS[verbosityOf(ctx.user).reactions];

  // Vague de likes : rapide au début, puis ça s'étire.
  const likers = pickPersonas(userId, { topics: names, n: 3 + Math.round((echo / 100) * 7) });
  let t = rand(1_500, 5_000);
  // Une seule transaction par vague : une synchronisation disque au lieu d'une par job.
  tx(() => {
    for (const p of likers) {
      enqueue(userId, 'persona_like', { postId, personaId: p.id }, t);
      t += rand(3_000, 40_000);
    }
  });

  // Réactions émojis organiques (0 jeton) : 1 à 2 personas réagissent avec un émoji.
  const reactors = pickPersonas(userId, { topics: names, n: rand(1, 2) });
  let rt = rand(8_000, 25_000);
  for (const p of reactors) {
    enqueue(userId, 'persona_react', { postId, personaId: p.id }, rt);
    rt += rand(15_000, 60_000);
  }

  // Sondage : les votes arrivent progressivement dans le temps, comme de vrais membres (0 jeton).
  if (post.poll_json) {
    const voters = pickPersonas(userId, { topics: names, n: rand(4, 9) });
    let vt = rand(6_000, 18_000);
    tx(() => {
      for (const p of voters) {
        enqueue(userId, 'persona_vote', { postId, personaId: p.id }, vt);
        vt += rand(12_000, 75_000);
      }
    });
  }

  // Commentaires : les @mentions en priorité (sans appel supplémentaire), puis le plus concerné et des tempéraments éloignés.
  // Au réglage normal : 2 à 4 commentaires, un de plus quand l'écho est haut.
  const nComments = r.comments + (r.extra ? (echo >= 50) + (chance(0.5) ? 1 : 0) : 0);
  const mentioned = mentionedIds.length && nComments
    ? q.all(`SELECT * FROM personas WHERE user_id = ? AND muted = 0 AND official = 0 AND id IN (${mentionedIds.map(() => '?').join(',')})`, userId, ...mentionedIds).slice(0, nComments)
    : [];
  const rest = nComments > mentioned.length ? pickDiverse(userId, { topics: names, n: nComments - mentioned.length, exclude: mentioned.map((p) => p.id) }) : [];
  const commenters = [...mentioned, ...rest];
  let c = rand(7_000, 16_000);
  tx(() => {
    for (const p of commenters) {
      enqueue(userId, 'persona_comment', { postId, personaId: p.id }, c);
      c += rand(20_000, 70_000);
    }
  });
  // Parfois, deux membres se répondent sous ton post.
  if (commenters.length >= 2 && chance(r.exchange)) {
    enqueue(userId, 'persona_comment', { postId, personaId: commenters[0].id, replyToLatestPersona: true }, c + rand(30_000, 90_000));
  }
  // Un nouvel abonné de temps en temps.
  if (chance(0.3)) {
    const [f] = q.all(
      'SELECT id FROM personas pe WHERE user_id = ? AND muted = 0 AND official = 0 AND NOT EXISTS (SELECT 1 FROM persona_follows x WHERE x.persona_id = pe.id AND x.user_id = ?) ORDER BY RANDOM() LIMIT 1',
      userId,
      authorId
    );
    if (f) enqueue(userId, 'persona_follow', { personaId: f.id, targetId: authorId }, rand(60_000, 5 * 60_000));
  }

  // Sujet récurrent sans spécialiste : un nouveau membre arrive, passionné par ce sujet.
  const spawned = quiet ? null : await maybeSpawnMirror(ctx, names, authorId);
  if (spawned) {
    enqueue(userId, 'persona_follow', { personaId: spawned.id, targetId: authorId }, rand(15_000, 30_000));
    enqueue(userId, 'persona_like', { postId, personaId: spawned.id }, rand(20_000, 40_000));
    if (r.comments) enqueue(userId, 'persona_comment', { postId, personaId: spawned.id }, rand(45_000, 90_000));
  }
  return !quiet && ctx.ai.provider !== 'demo';
}

export async function onUserComment(userId, commentId) {
  const ctx = getContext(userId);
  const comment = q.one('SELECT * FROM comments WHERE id = ? AND user_id = ? AND persona_id IS NULL', commentId, userId);
  if (!ctx || !comment) return false;
  const post = q.one('SELECT * FROM posts WHERE id = ?', comment.post_id);
  if (!post || post.no_ai) return false;
  const quiet = isBlocked(userId);
  const r = quiet ? REACTIONS[0] : REACTIONS[verbosityOf(ctx.user).reactions];

  // Qui répond ? Un persona @mentionné en priorité, sinon l'auteur du commentaire visé, sinon l'auteur du post, sinon le dernier persona du fil.
  const mentionedIds = mentionedPersonas(userId, comment.content);
  let responder = mentionedIds[0] || null;
  if (!responder && comment.parent_id) {
    const parent = q.one('SELECT persona_id FROM comments WHERE id = ?', comment.parent_id);
    responder = parent?.persona_id || null;
  }
  if (!responder && post.persona_id && chance(0.9)) responder = post.persona_id;
  if (!responder && !post.persona_id) {
    responder = q.one('SELECT persona_id FROM comments WHERE post_id = ? AND persona_id IS NOT NULL ORDER BY id DESC LIMIT 1', post.id)?.persona_id || null;
  }
  // À qui parle-t-on ? Au membre dont on commente le message ou le post, et à ceux qu'on @mentionne.
  // Chacun retient le ton (lecture rapide, gratuite) ; celui qui répond le relit avec le modèle et corrige l'écart.
  const humanId = comment.author_id || userId;
  const parentPersona = comment.parent_id ? q.one('SELECT persona_id FROM comments WHERE id = ?', comment.parent_id)?.persona_id : null;
  const addressed = new Set([comment.parent_id ? parentPersona : post.persona_id, ...mentionedIds].filter(Boolean));
  const tone = toneScore(comment.content);
  for (const id of addressed) heard(humanId, id, tone);
  if (responder && r.comments) {
    const resp = q.one('SELECT official FROM personas WHERE id = ?', responder);
    if (resp && !resp.official) {
      const gauge = addressed.has(responder) ? tone : null;
      enqueue(userId, 'persona_comment', { postId: post.id, personaId: responder, parentId: commentId, gauge }, rand(8_000, 35_000));
    }
  }

  // Un autre membre rebondit parfois sur ce que tu as dit.
  // Le dictionnaire local reconnaît déjà le sujet (poids 1) : inutile de payer un appel au modèle.
  const quick = quickTopics(comment.content);
  const recognized = quick.some((t) => t.weight >= 1);
  const useLLM = !quiet && comment.content.length >= 40 && !recognized;
  const topics = useLLM ? await brain.extractTopics(ctx, comment.content) : quick;
  const names = topics.map((t) => t.topic);
  if (chance(r.chimeIn)) {
    const [other] = pickPersonas(userId, { topics: names, n: 1, exclude: [responder, post.persona_id].filter(Boolean) });
    if (other) enqueue(userId, 'persona_comment', { postId: post.id, personaId: other.id, parentId: commentId }, rand(40_000, 120_000));
  }

  const likers = pickPersonas(userId, { topics: names, n: rand(1, 2 + Math.round(Math.max(0, ctx.user.echo_level) / 40)) });
  let t = rand(3_000, 10_000);
  for (const p of likers) {
    enqueue(userId, 'persona_like', { commentId, personaId: p.id }, t);
    t += rand(5_000, 45_000);
  }
  if (chance(0.45)) {
    const [reactor] = pickPersonas(userId, { topics: names, n: 1 });
    if (reactor) enqueue(userId, 'persona_react', { commentId, personaId: reactor.id }, rand(10_000, 50_000));
  }

  bumpInterests(comment.author_id || userId, topics, 0.5);
  return ctx.ai.provider !== 'demo' && useLLM;
}

/** Un like renforce légèrement les intérêts de la personne qui aime (humainId : la personne, pas la bulle). */
export function onUserLike(humanId, post) {
  const topics = jsonParse(post.topics, []);
  if (topics.length) bumpInterests(humanId, topics, 0.3);
}
