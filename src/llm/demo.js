// Mode démo : un petit générateur local pour tester Solocial sans clé API.
// Les textes sont des gabarits : c'est vivant, mais bien moins fin qu'un vrai modèle.
import { pick, shuffle, norm, truncate, chance, slugHandle } from '../lib/util.js';

const POOL = [
  { displayName: 'Léa Marchand', bio: 'Dev front le jour, nageuse le soir. Je lis trop de newsletters.', tone: 'chaleureuse, enthousiaste', style: 'phrases courtes, un émoji de temps en temps', stance: 'fan', interests: ['code', 'natation', 'tech'] },
  { displayName: 'Karim B.', bio: 'Ingénieur mécanique. La F1 le dimanche, rien d’autre ne compte.', tone: 'passionné, direct', style: 'ponctuation expressive', stance: 'expert', interests: ['formule 1', 'automobile', 'sciences'] },
  { displayName: 'Inès Rocher', bio: 'Prof de SVT à Nantes. Toujours une question en trop.', tone: 'curieuse, bienveillante', style: 'pose des questions', stance: 'curieux', interests: ['sciences', 'écologie', 'lecture'] },
  { displayName: 'Tom Vasseur', bio: 'Je cuisine plus que je ne devrais. Lyon.', tone: 'drôle, gourmand', style: 'familier, autodérision', stance: 'taquin', interests: ['cuisine', 'voyage', 'football'] },
  { displayName: 'Maëlle K.', bio: 'Graphiste freelance, collectionneuse de vinyles.', tone: 'douce, sensible', style: 'phrases imagées', stance: 'fan', interests: ['musique', 'design', 'photo'] },
  { displayName: 'Hugo Lefèvre', bio: 'Data engineer. Je mets des tableurs partout.', tone: 'pince-sans-rire', style: 'ironie légère', stance: 'taquin', interests: ['ia', 'code', 'jeux vidéo'] },
  { displayName: 'Sofia Mendes', bio: 'Triathlète amatrice, kiné de métier.', tone: 'motivante, positive', style: 'énergique', stance: 'fan', interests: ['natation', 'running', 'vélo'] },
  { displayName: 'Bastien Roy', bio: 'Journaliste sportif en Bretagne. Café noir, avis tranchés.', tone: 'vif, informé', style: 'phrases nettes', stance: 'expert', interests: ['football', 'formule 1', 'vélo'] },
  { displayName: 'Chloé Dumas', bio: 'Étudiante en archi, je dessine dans le métro.', tone: 'spontanée', style: 'minuscules, émojis', stance: 'curieux', interests: ['design', 'cinéma', 'voyage'] },
  { displayName: 'Nadia Benali', bio: 'Cheffe de projet IA. Optimiste mais vigilante.', tone: 'posée, réfléchie', style: 'nuancé', stance: 'expert', interests: ['ia', 'tech', 'politique'] },
  { displayName: 'Julien Perret', bio: 'Papa de deux, joueur de Switch le soir.', tone: 'sympathique', style: 'conversationnel', stance: 'fan', interests: ['jeux vidéo', 'cinéma', 'tech'] },
  { displayName: 'Camille Faure', bio: 'Libraire à Toulouse. Je recommande des livres à tout le monde.', tone: 'cultivée, chaleureuse', style: 'références littéraires', stance: 'curieux', interests: ['lecture', 'cinéma', 'politique'] },
  { displayName: 'Yanis Morel', bio: 'Photographe de rue, toujours en vadrouille.', tone: 'contemplatif', style: 'descriptif', stance: 'curieux', interests: ['photo', 'voyage', 'musique'] },
  { displayName: 'Élodie Garnier', bio: 'Ingé climat. J’aime les chiffres qui font réfléchir.', tone: 'engagée, précise', style: 'argumenté', stance: 'expert', interests: ['écologie', 'sciences', 'vélo'] },
  { displayName: 'Max Durand', bio: 'Marathonien du dimanche, mangeur de pâtes tous les jours.', tone: 'blagueur', style: 'autodérision', stance: 'taquin', interests: ['running', 'cuisine', 'football'] },
  { displayName: 'Ana Ribeiro', bio: 'UX researcher. J’observe les gens (gentiment).', tone: 'empathique', style: 'questions ouvertes', stance: 'fan', interests: ['design', 'tech', 'lecture'] },
];

const FIRST = ['Lucie', 'Nathan', 'Zoé', 'Malik', 'Jeanne', 'Théo', 'Sarah', 'Adrien', 'Lina', 'Paul', 'Alice', 'Rayan', 'Manon', 'Victor', 'Emma', 'Noé'];
const LAST = ['Martin', 'Petit', 'Lambert', 'Girard', 'Chevalier', 'Blanc', 'Roux', 'Fontaine', 'Mercier', 'Caron', 'B.', 'D.'];

export function personas(count, focusTopics = [], takenHandles = []) {
  const taken = new Set(takenHandles.map(norm));
  const out = [];
  const focus = focusTopics.map(norm);
  const ranked = shuffle(POOL).sort((a, b) => score(b, focus) - score(a, focus));
  for (const p of ranked) {
    if (out.length >= count) break;
    const handle = slugHandle(p.displayName);
    if (taken.has(handle)) continue;
    taken.add(handle);
    out.push({ ...p, handle, activity: 2 + Math.floor(Math.random() * 3) });
  }
  // Pool épuisé (ou sujet sans spécialiste) : on fabrique des profils.
  while (out.length < count) {
    const name = `${pick(FIRST)} ${pick(LAST)}`;
    let handle = slugHandle(name);
    if (taken.has(handle)) handle = `${handle}_${Math.floor(Math.random() * 90 + 10)}`;
    taken.add(handle);
    const topic = focusTopics[0] || pick(['tech', 'cuisine', 'cinéma', 'musique']);
    out.push({
      displayName: name,
      handle,
      bio: `Fan de ${topic} depuis toujours. J’en parle à qui veut l’entendre.`,
      tone: 'enthousiaste',
      style: 'spontané',
      stance: pick(['fan', 'curieux']),
      interests: [topic, ...shuffle(['voyage', 'lecture', 'cuisine', 'tech']).slice(0, 2)],
      activity: 3,
    });
  }
  return out;
}

const score = (p, focus) => p.interests.filter((i) => focus.some((f) => norm(i).includes(f) || f.includes(norm(i)))).length;

const firstName = (name) => String(name || '').split(' ')[0];

export function articlePost(persona, article, audience = null) {
  const hooks = {
    fan: ['Lu ce matin et je suis ravi·e.', 'Enfin une bonne nouvelle dans mon fil !', 'J’adore ce genre d’article.'],
    curieux: ['Quelqu’un a un avis là-dessus ?', 'Je découvre, et j’ai plein de questions.', 'Vous en pensez quoi ?'],
    taquin: ['Bon. Il faut qu’on en parle.', 'Je dis ça, je dis rien…', 'Accrochez-vous, celle-là vaut le détour.'],
    expert: ['Article intéressant, avec un bémol.', 'À lire, surtout le passage sur les chiffres.', 'Un bon résumé de la situation.'],
  };
  const tails = [
    'Ça va faire parler.',
    'Je suis curieux·se de voir la suite.',
    'On en reparle dans une semaine ?',
    'Je n’aurais pas parié là-dessus.',
    'Ça résume bien ce que je pense depuis un moment.',
  ];
  const summary = truncate(article.summary?.split(/(?<=[.!?])\s/)[0], 140);
  const critical = ['Je ne vois pas où est la nouvelle, honnêtement.', 'Encore un article qui survend le sujet.', 'Lu en entier. Je reste très dubitatif.', 'Ça m’agace un peu, ce genre d’annonce.'];
  const hook = (persona.agreeableness ?? 50) < 40 && chance(0.7) ? pick(critical) : pick(hooks[persona.stance] || hooks.fan);
  const nudge = audience ? pick([`@${audience.handle} celui-là est pour toi.`, `@${audience.handle} tu vas aimer.`, `Je pense à toi @${audience.handle}.`]) : '';
  const text = [nudge, voice(hook, persona), summary && chance(0.5) ? `« ${summary} »` : '', pick(tails)].filter(Boolean).join(' ');
  return { text, topics: extractTopics(`${article.title} ${article.summary || ''}`).map((t) => t.topic) };
}

export function welcome(persona, newcomer) {
  const first = String(newcomer.name || '').split(' ')[0] || newcomer.handle;
  const lines = [
    `Bienvenue @${newcomer.handle} ! Installe-toi, ici on parle de tout et surtout de rien.`,
    `Tiens, du monde ! Salut @${newcomer.handle}, tu t'intéresses à quoi, toi ?`,
    `@${newcomer.handle} bienvenue ${first}. Petit conseil : ne crois pas tout ce que je dis.`,
    `Une nouvelle tête ! Content·e de te voir @${newcomer.handle}. Présente-toi, on ne mord pas (enfin, presque).`,
  ];
  return { text: voice(pick(lines), persona), topics: ['bienvenue'] };
}

const LIVES = [
  'Tu repeins ta cuisine et la couleur choisie vire à la catastrophe.',
  'Tu suis un cours du soir et tu es de loin le moins doué du groupe.',
  'Tu héberges le chat d’un voisin qui devait ne rester que trois jours.',
  'Tu prépares un déménagement et les cartons s’empilent sans avancer.',
  'Tu as lancé un potager sur ton balcon et les pigeons gagnent.',
];

export function memo(text) {
  const sentence = String(text || '').split(/(?<=[.!?])\s+/).find((s) => /(^|\s)(je |j['’]|mon |ma |mes )/i.test(s));
  return sentence ? `A écrit : « ${truncate(sentence.trim(), 100)} »` : '';
}

export function checkin(persona, human) {
  return { text: voice(pick([`@${human.handle} alors, des nouvelles ? Je repensais à ce que tu racontais.`, `@${human.handle} dis, ça en est où ton histoire ?`]), persona) };
}

export function brainstormTurn(persona, { topic, role, transcript }) {
  const subject = truncate(String(topic || '').split('\n')[0], 60);
  const last = [...transcript].reverse().find((t) => t.name !== persona.display_name);
  const after = last ? `${last.name}, je ne te suis pas : ` : '';
  const lines = [
    `Je commencerais petit sur « ${subject} » : une version testable en une semaine.`,
    `${after}le vrai obstacle est le temps disponible, pas l’idée.`,
    'Je propose de parler à trois personnes concernées avant de construire quoi que ce soit.',
    `${after}ton approche suppose que tout marche du premier coup.`,
    'Qui doit être convaincu en premier ? Commençons par cette personne.',
    'Je fixerais une date et un chiffre, sinon on ne saura jamais si ça marche.',
    'Regardons ce qui a déjà été essayé avant d’inventer autre chose.',
  ];
  // Au fil de la séance, pas au hasard : deux prises de parole voisines ne se répètent pas.
  return { text: voice(lines[(transcript.length + role.key.length) % lines.length], persona) };
}

export function brainstormSynthesis(format, transcript) {
  const said = transcript.map((t) => truncate(t.content, 140));
  return {
    verdict: 'Mode démo : voici un résumé mécanique des échanges. Branche un moteur IA pour une vraie synthèse.',
    sections: format.sections.map((title, i) => ({ title, items: [said[i % Math.max(1, said.length)] || 'Rien à signaler.'] })),
  };
}

export function spontaneousPost(persona, topic, { aboutLife = false } = {}) {
  const t = topic || pick(persona.interests);
  if (aboutLife) {
    const life = persona.life || pick(LIVES);
    return { text: `Des nouvelles du front. ${life.replace(/^Tu /, 'Je ').replace(/\bta\b/g, 'ma').replace(/\bton\b/g, 'mon')}`, topics: [t], life };
  }
  const lines = [
    `Question du soir : c’est quoi votre meilleur souvenir lié à ${t} ?`,
    `Je me suis remis·e à fond sur ${t} cette semaine. Ça fait un bien fou.`,
    `Avis impopulaire sur ${t} : on complique souvent des choses simples. Prouvez-moi le contraire.`,
    `Vous avez une ressource à conseiller sur ${t} ? Livre, chaîne, compte, je prends tout.`,
    `Trois ans que je m’intéresse à ${t} et je découvre encore des trucs chaque semaine.`,
    `Petite victoire du jour côté ${t}. Personne ne me demande, mais je partage quand même.`,
  ];
  return { text: pick(lines), topics: [t] };
}

// Gabarits par angle : deux commentaires d'un même fil ne disent jamais la même chose.
const BY_ANGLE = {
  enthousiasme: ['Ça me parle tellement, {topic} c’est mon truc depuis des années.', 'Oh oui ! Rien que d’y penser j’ai le sourire.', 'Merci {name}, j’avais besoin de lire ça aujourd’hui.', 'Je valide à fond, je l’ai vécu exactement comme ça.'],
  nuance: ['Oui, mais je ne mettrais pas tout le monde dans le même sac.', 'D’accord sur le fond, beaucoup moins sur la forme.', 'Vrai pour {topic}, mais ça dépend énormément du contexte.', 'Je te suis à moitié : l’idée est bonne, l’exécution moins.'],
  desaccord: ['Alors là, pas du tout d’accord. Pour moi c’est l’inverse.', 'Désolé {name}, mais je vois les choses autrement : on surestime complètement ça.', 'Hmm non. J’ai vécu exactement le contraire.', 'Je vais être la voix discordante : ça ne marche pas comme ça.'],
  provocation: ['Avis impopulaire : tout ça est très surcoté.', 'Je vais me faire des amis : qui s’intéresse encore vraiment à {topic} ?', 'Et si on arrêtait de s’extasier deux minutes ?', 'Franchement, dans dix ans personne ne s’en souviendra.'],
  scepticisme: ['Tu as une source ? J’ai du mal à y croire.', 'Mouais. J’attends de voir avant de m’emballer.', 'Je demande à voir, ça sonne trop beau.', 'On nous a déjà fait le coup plusieurs fois…'],
  question: ['Tu l’as découvert comment ?', 'Concrètement, tu conseillerais quoi pour commencer ?', 'Ça fait combien de temps que tu suis {topic} ?', 'Et le prix dans tout ça, quelqu’un sait ?'],
  anecdote: ['Ça me rappelle la fois où j’ai tout plaqué pour un week-end {topic}. Meilleure décision de l’année.', 'Mon père m’en parlait déjà quand j’étais gamin.', 'La semaine dernière j’en discutais avec ma sœur, elle ne veut rien entendre.', 'J’ai essayé il y a deux ans. Je n’en suis toujours pas remis.'],
  humour: ['Je lis ça en réunion et je fais semblant de prendre des notes.', 'Bon, je préviens ma banque ou pas ?', 'Encore un post qui va me coûter des heures de sommeil.', 'Mon chat a lu par-dessus mon épaule, il est sceptique.'],
  fait: ['Pour info, c’est un sujet qui revient à peu près tous les dix ans.', 'Il y a eu une étude là-dessus récemment, les chiffres surprennent.', 'Petit rappel : ce n’est pas la première fois que ça arrive.', 'À l’étranger, ça se fait déjà depuis un moment.'],
  tangente: ['Ça me fait penser à {other}, c’est le même genre de débat.', 'Rien à voir, mais pareil côté {other} en ce moment.', 'C’est fou comme ça ressemble à ce qui se passe avec {other}.'],
  emotion: ['Waouh.', 'Ça me serre un peu le cœur, honnêtement.', 'Trop bien 😄', 'Nostalgie…', 'J’ai des frissons.'],
  clash: ['Non. Ton argument s’effondre dès la deuxième phrase.', 'Démonte-moi ça si tu peux, mais tu vas pas y arriver.', 'Ça tient debout comme une chaise en carton, ton truc sur {topic}.'],
  insulte: ['Franchement, t’es à côté de la plaque. Lamentable.', 'Quel nul, sérieux. Relis-toi avant de poster.', 'Lourd. Vraiment lourd, ce post.'],
  moquerie: ['Bravo, la pensée profonde du jour.', 'Tu dois être fier de celui-là, tiens.'],
};

/** Le registre du persona colore le gabarit (minuscules SMS, ponctuation sèche, exclamations…). */
function voice(text, persona) {
  const reg = persona.register || '';
  if (reg.startsWith('style SMS')) return text.toLowerCase().replace(/[.!]+$/u, '').replace(/ ?: /g, ' ').replace(/’/g, "'");
  if (reg.startsWith('sec')) return text.replace(/ ?!+/g, '.').replace(/[😄]/gu, '').trim();
  if (reg.startsWith('chaleureux')) return text.replace(/\.$/, ' !');
  return text;
}

function fill(line, { name, topic, other }) {
  return line.replaceAll('{name}', name || '').replaceAll('{topic}', topic || 'ça').replaceAll('{other}', other || 'la politique');
}

export function comment(persona, { angle = 'question', authorName, topics, avoid = [], isUserPost }) {
  const others = JSON.parse(persona.interests || '[]');
  const vars = { name: isUserPost ? firstName(authorName) : '', topic: topics?.[0], other: others.find((i) => i !== topics?.[0]) };
  const lines = (BY_ANGLE[angle] || BY_ANGLE.question).map((l) => voice(fill(l, vars), persona).replace(/\s+([,.])/g, '$1').trim());
  const fresh = lines.filter((l) => !avoid.includes(l));
  return { text: pick(fresh.length ? fresh : lines) };
}

export function reply(persona, { angle = 'nuance', targetName }) {
  const name = firstName(targetName);
  const byAngle = {
    enthousiasme: [`Carrément ${name}, tu résumes mieux que moi.`, 'Voilà, exactement !'],
    nuance: ['Je vois l’idée, mais je maintiens qu’il y a un « mais ».', 'Pas faux, même si je reste partagé.'],
    desaccord: [`Non ${name}, là je ne te suis pas du tout.`, 'On ne sera pas d’accord là-dessus, et c’est très bien.'],
    question: ['Tu peux développer ? Je ne suis pas sûr de comprendre.', 'Tu dis ça par expérience ?'],
    humour: ['Je note, je note… pour mieux te contredire demain.', 'Tu viens de gagner un débat que je ne savais pas avoir lancé.'],
    fait: ['Pour être précis, c’est un peu plus compliqué que ça.', 'Les chiffres disent autre chose, mais je comprends le ressenti.'],
    scepticisme: ['Hmm, tu es sûr de ça ?', 'Je demande à voir.'],
    emotion: ['Ah, ça me touche.', 'Haha, tu m’as eu.'],
    clash: ['Non. Ton raisonnement s’effondre à la deuxième phrase.', 'Relis ce que tu viens d’écrire, ça se démonte tout seul.'],
    insulte: ['Ferme-la deux minutes, tu veux bien ?', 'T’as dit une connerie et tu le sais.'],
    moquerie: ['Trop drôle, t’es sérieux là ?', 'Mignon. Tu t’es entraîné pour ça ?'],
  };
  const lines = byAngle[angle] || byAngle.nuance;
  return { text: voice(pick(lines), persona) };
}

const WORLDVIEWS = {
  sceptique: 'Ne croit que ce qui est sourcé. Agacé par le buzz et les annonces sans lendemain.',
  enthousiaste: 'Pense que la curiosité sauve tout. Agacée par les rabat-joie.',
  râleur: 'Trouve que tout était mieux pensé avant. Agacé par les files d’attente et le marketing.',
  expert: 'Exige la précision. Agacé par les raccourcis et les titres racoleurs.',
  humoriste: 'Pense qu’on se prend trop au sérieux. Agacé par les donneurs de leçons.',
  nostalgique: 'Regrette les objets qui duraient. Agacé par l’obsolescence et les abonnements.',
  militant: 'Croit à l’action collective et à la sobriété. Agacé par le greenwashing.',
  libéral: 'Croit au progrès et à l’initiative privée. Agacé par la réglementation tatillonne.',
};
export const worldviewFor = (archetype = '') => WORLDVIEWS[Object.keys(WORLDVIEWS).find((k) => archetype.includes(k))] || 'A des avis tranchés et assume de ne pas plaire à tout le monde.';

const DICT = [
  ['formule 1', /\b(f1|formule ?1|grand prix|verstappen|hamilton|leclerc|ferrari|mclaren|red bull|pole position|paddock)\b/],
  ['natation', /\b(natation|nager|nage|piscine|crawl|brasse|longueurs?)\b/],
  ['code', /\b(code|coder|dev|developpeur|javascript|typescript|python|php|node|react|bug|api|git|programmation)\b/],
  ['ia', /\b(ia|intelligence artificielle|llm|gpt|claude|gemini|chatgpt|openai|anthropic|mistral)\b/],
  ['football', /\b(foot|football|ligue 1|psg|om|ol|champions league|but|mondial)\b/],
  ['cuisine', /\b(cuisine|recette|cuisiner|gateau|restaurant|chef|patisserie|plat)\b/],
  ['cinéma', /\b(film|cinema|serie|netflix|realisateur|acteur|actrice)\b/],
  ['musique', /\b(musique|album|concert|chanson|vinyle|festival)\b/],
  ['jeux vidéo', /\b(jeu video|jeux video|gaming|switch|ps5|xbox|steam|nintendo)\b/],
  ['voyage', /\b(voyage|vacances|avion|japon|road ?trip|valise)\b/],
  ['sciences', /\b(science|espace|nasa|esa|planete|physique|astronomie|biologie)\b/],
  ['politique', /\b(politique|election|gouvernement|assemblee|ministre|president)\b/],
  ['tech', /\b(tech|smartphone|apple|iphone|android|startup|ordinateur|gadget)\b/],
  ['running', /\b(running|marathon|courir|trail|footing|semi)\b/],
  ['vélo', /\b(velo|cyclisme|tour de france|gravel)\b/],
  ['photo', /\b(photo|photographie|appareil|objectif|argentique)\b/],
  ['lecture', /\b(livre|lire|roman|lecture|bd|manga)\b/],
  ['écologie', /\b(climat|ecologie|environnement|carbone|biodiversite)\b/],
  ['design', /\b(design|graphisme|typo|ux|ui|illustration)\b/],
];
const STOP = new Set(['aujourd', 'toujours', 'vraiment', 'quelque', 'pourquoi', 'comment', 'beaucoup', 'maintenant', 'pendant', 'depuis', 'encore', 'cette', 'semaine', 'demain', 'plusieurs', 'contre', 'apres', 'avant', 'entre']);

export function extractTopics(text) {
  const n = norm(text);
  const found = DICT.filter(([, re]) => re.test(n)).map(([topic]) => ({ topic, weight: 1 }));
  if (found.length) return found.slice(0, 3);
  const words = [...new Set(n.match(/[a-z]{7,}/g) || [])].filter((w) => !STOP.has(w));
  return words.slice(0, 2).map((topic) => ({ topic, weight: 0.4 }));
}

export function summarizeArticle(title, text) {
  const sentences = String(text || '')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 25);
  const pts = sentences.slice(0, 3).map((s) => `• ${s.slice(0, 140)}${s.length > 140 ? '…' : ''}`);
  return pts.length ? pts.join('\n') : `• Sujet principal : ${title}`;
}

export function digestArticles(items) {
  if (!items.length) return 'Aucun article non lu à résumer.';
  return items
    .slice(0, 8)
    .map((it) => `• ${it.source ? `[${it.source}] ` : ''}${it.title}`)
    .join('\n');
}
