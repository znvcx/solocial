// Le "cerveau" : tous les prompts envoyés aux modèles. Un seul endroit à ajuster pour changer la voix de la bulle.
import { completeJSON, LLMError } from '../llm/index.js';
import * as demo from '../llm/demo.js';
import { truncate, slugHandle } from '../lib/util.js';

const LANG = { fr: 'en français', en: 'in English' };
const isDemo = (ctx) => ctx.ai.provider === 'demo';
const interestsOf = (p) => (Array.isArray(p.interests) ? p.interests : JSON.parse(p.interests || '[]'));

const STANCE = {
  fan: 'Tu es enthousiaste et chaleureux, tu encourages volontiers.',
  curieux: 'Tu es curieux, tu poses volontiers une question précise.',
  taquin: "Tu as de l'humour et tu taquines gentiment, sans jamais être méchant.",
  expert: 'Tu apportes un fait, un chiffre ou un complément concret.',
};

function personaSystem(ctx, p) {
  return [
    `Tu es ${p.display_name} (@${p.handle}), membre d'un petit réseau social appelé Solocial.`,
    `Bio : ${p.bio}`,
    `Ton : ${p.tone}. Style d'écriture : ${p.style}.`,
    `Centres d'intérêt : ${interestsOf(p).join(', ')}.`,
    STANCE[p.stance] || '',
    '',
    `Règles : écris ${LANG[ctx.user.language] || LANG.fr}, comme une vraie personne sur un réseau social, à la première personne.`,
    "Naturel et spécifique, jamais de ton publicitaire ni de formules creuses. Pas de liste, pas de guillemets autour de ta réponse.",
    'Au plus un hashtag et un émoji, souvent aucun. Ne mentionne jamais que tu es une IA ou un personnage.',
    'Réponds uniquement avec un objet JSON valide.',
  ].join('\n');
}

function echoInstruction(level, name) {
  if (level >= 80) return `Tu es pleinement en phase avec ${name} : tu valides son propos avec un enthousiasme sincère et tu le valorises, sans flagornerie grossière.`;
  if (level >= 55) return `Tu es globalement d'accord avec ${name} et tu le montres ; tu peux ajouter une question ou une petite nuance.`;
  if (level >= 30) return `Tu apportes un regard complémentaire à ${name} : une légère contradiction courtoise ou une question qui fait réfléchir.`;
  return `Tu n'es pas forcément d'accord avec ${name} : tu débats franchement, avec des arguments et de la bienveillance.`;
}

function cleanText(out, max = 600) {
  let text = typeof out === 'string' ? out : out?.text;
  text = String(text || '')
    .trim()
    .replace(/^["«»“”\s]+|["«»“”\s]+$/g, '')
    .replace(/^@\w+\s*:\s*/, '');
  if (!text) throw new LLMError('Le modèle a renvoyé un texte vide.');
  return truncate(text, max);
}

const cleanTopics = (list) =>
  (Array.isArray(list) ? list : [])
    .map((t) => (typeof t === 'string' ? t : t?.topic))
    .filter(Boolean)
    .map((t) => String(t).toLowerCase().trim().slice(0, 32))
    .slice(0, 4);

// ---------------------------------------------------------------------------

export async function generatePersonas(ctx, { count, focusTopics = [], userInterests = [], takenHandles = [] }) {
  if (isDemo(ctx)) return demo.personas(count, focusTopics.length ? focusTopics : userInterests, takenHandles);
  const focus = focusTopics.length
    ? `Tous partagent une vraie passion pour : ${focusTopics.join(', ')}.`
    : `Le membre principal du réseau s'intéresse à : ${userInterests.join(', ') || 'actualité, tech, culture'}. Une bonne partie des profils partage ces intérêts, les autres apportent de la variété.`;
  const out = await completeJSON(ctx.ai, {
    system: `Tu crées des membres fictifs mais crédibles pour un petit réseau social. Réponds uniquement en JSON valide, ${LANG[ctx.user.language] || LANG.fr}.`,
    prompt: `Crée ${count} profils variés (âges, métiers, régions, caractères, façons d'écrire). ${focus}
Postures possibles : "fan" (enthousiaste), "curieux" (pose des questions), "taquin" (humour, contradiction légère), "expert" (complète avec des faits). Majorité de fan et curieux.
Identifiants déjà pris : ${takenHandles.join(', ') || 'aucun'}.
Format : {"personas":[{"displayName":"Prénom Nom ou pseudo","handle":"identifiant_minuscule_sans_espace","bio":"bio à la première personne, 110 caractères max","tone":"2 à 4 adjectifs","style":"manière d'écrire : longueur, émojis, ponctuation, tics","stance":"fan|curieux|taquin|expert","interests":["3 à 5 sujets courts en minuscules"],"activity":3}]}`,
    maxTokens: 300 * count + 400,
  });
  const list = Array.isArray(out) ? out : out.personas;
  if (!Array.isArray(list) || !list.length) throw new LLMError("Le modèle n'a pas renvoyé de profils.");
  return list.slice(0, count).map((p) => ({
    displayName: truncate(String(p.displayName || p.name || 'Membre'), 40),
    handle: slugHandle(p.handle || p.displayName),
    bio: truncate(String(p.bio || ''), 160),
    tone: truncate(String(p.tone || ''), 80),
    style: truncate(String(p.style || ''), 140),
    stance: ['fan', 'curieux', 'taquin', 'expert'].includes(p.stance) ? p.stance : 'fan',
    interests: cleanTopics(p.interests),
    activity: Math.min(5, Math.max(1, Number.parseInt(p.activity, 10) || 3)),
  }));
}

export async function writeArticlePost(ctx, persona, article) {
  if (isDemo(ctx)) return demo.articlePost(persona, article);
  const out = await completeJSON(ctx.ai, {
    system: personaSystem(ctx, persona),
    prompt: `Tu partages cet article sur ton fil.
Titre : ${article.title}
Source : ${article.feed_title || article.category || ''}
Résumé : ${truncate(article.summary || '', 700)}

Écris le texte qui accompagne le lien (1 à 3 phrases, 280 caractères max) : ta réaction, une opinion, une anecdote ou une question à ta communauté. Ne recopie pas le titre.
Format : {"text":"…","topics":["1 à 3 sujets courts en minuscules"]}`,
  });
  return { text: cleanText(out, 400), topics: cleanTopics(out.topics) };
}

export async function writeSpontaneousPost(ctx, persona, { topic, headlines = [] }) {
  if (isDemo(ctx)) return demo.spontaneousPost(persona, topic);
  const out = await completeJSON(ctx.ai, {
    system: personaSystem(ctx, persona),
    prompt: `Écris un post spontané, sans lien, autour de : ${topic}.
Ça peut être une humeur, une anecdote du quotidien, un avis tranché, un conseil ou une question à la communauté. 1 à 3 phrases, 280 caractères max.
${headlines.length ? `Actualités récentes, si ça t'inspire : ${headlines.map((h) => `« ${h} »`).join(' ; ')}` : ''}
Format : {"text":"…","topics":["1 à 3 sujets courts en minuscules"]}`,
  });
  return { text: cleanText(out, 400), topics: cleanTopics(out.topics).length ? cleanTopics(out.topics) : [topic] };
}

function postContext(post) {
  return [
    `Post de ${post.authorName}${post.isUserPost ? ' (le membre que tu suis de près)' : ''} : « ${truncate(post.content, 600)} »`,
    post.articleTitle ? `Article partagé : « ${post.articleTitle} »` : '',
    post.thread?.length ? `Commentaires déjà publiés :\n${post.thread.map((c) => `- ${c.name} : ${truncate(c.content, 200)}`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function writeComment(ctx, persona, post) {
  const echo = ctx.user.echo_level;
  if (isDemo(ctx)) return demo.comment(persona, { isUserPost: post.isUserPost, authorName: post.authorName, topics: post.topics, echo, avoid: (post.thread || []).map((c) => c.content) });
  const mirror = post.isUserPost
    ? `${echoInstruction(echo, post.authorName)}
Tu tutoies ${post.authorName} et tu peux l'appeler par son prénom. Ce qui le/la passionne : ${post.userInterests.join(', ') || 'à découvrir'}.`
    : '';
  const out = await completeJSON(ctx.ai, {
    system: personaSystem(ctx, persona),
    prompt: `${postContext(post)}

${mirror}
Écris ton commentaire : 1 ou 2 phrases, 220 caractères max. Ne répète pas les autres commentaires.
Format : {"text":"…"}`,
  });
  return { text: cleanText(out, 320) };
}

export async function writeReply(ctx, persona, post, target) {
  const echo = ctx.user.echo_level;
  if (isDemo(ctx)) return demo.reply(persona, { targetName: target.name, targetIsUser: target.isUser });
  const mirror = target.isUser ? echoInstruction(echo, target.name) : `Tu réponds à ${target.name}, un autre membre : sois naturel, d'accord ou non.`;
  const out = await completeJSON(ctx.ai, {
    system: personaSystem(ctx, persona),
    prompt: `${postContext(post)}

${target.name} a écrit : « ${truncate(target.content, 400)} »
${mirror}
Écris ta réponse : 1 ou 2 phrases, 200 caractères max, en tutoyant.
Format : {"text":"…"}`,
  });
  return { text: cleanText(out, 300) };
}

export async function extractTopics(ctx, text) {
  if (isDemo(ctx)) return demo.extractTopics(text);
  try {
    const out = await completeJSON(ctx.ai, {
      system: 'Tu analyses des messages de réseau social pour en extraire les centres d’intérêt. Réponds uniquement en JSON.',
      prompt: `Message : « ${truncate(text, 1200)} »
Extrais 1 à 4 centres d'intérêt, sous forme de termes courts et génériques en minuscules (ex : "formule 1", "natation", "code", "cuisine", "ia").
weight entre 0.3 (évoqué en passant) et 1 (sujet principal).
Format : {"topics":[{"topic":"…","weight":1}]}`,
      maxTokens: 300,
    });
    const list = (out.topics || []).filter((t) => t?.topic);
    return list.slice(0, 4).map((t) => ({ topic: String(t.topic).toLowerCase().trim().slice(0, 32), weight: Math.min(1, Math.max(0.2, Number(t.weight) || 0.6)) }));
  } catch (err) {
    if (err instanceof LLMError && err.fatal) throw err;
    return demo.extractTopics(text);
  }
}

export async function ping(ctx) {
  if (isDemo(ctx)) return { ok: true };
  const out = await completeJSON(ctx.ai, { system: 'Réponds uniquement en JSON.', prompt: 'Réponds exactement {"ok":true}', maxTokens: 50 });
  return { ok: out.ok === true || out.ok === 'true' };
}
