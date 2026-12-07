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

export function articlePost(persona, article) {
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
  const text = [pick(hooks[persona.stance] || hooks.fan), summary && chance(0.5) ? `« ${summary} »` : '', pick(tails)].filter(Boolean).join(' ');
  return { text, topics: extractTopics(`${article.title} ${article.summary || ''}`).map((t) => t.topic) };
}

export function spontaneousPost(persona, topic) {
  const t = topic || pick(persona.interests);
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

export function comment(persona, { isUserPost, authorName, topics, echo, avoid = [] }) {
  const name = firstName(authorName);
  const t = topics?.[0];
  const byStance = {
    fan: [
      `Tellement d’accord avec toi ${name}.`,
      `Ça fait plaisir de lire ça ! Tu as mis des mots sur ce que je pensais.`,
      `Je plussoie à 200 %. ${t ? `Sur ${t}, tu as l’œil.` : ''}`,
      `Voilà pourquoi je te suis ${name} 👏`,
    ],
    curieux: [
      `Intéressant ! Tu t’es mis·e à ${t || 'ça'} comment ?`,
      `Tu recommanderais quoi à quelqu’un qui débute ?`,
      `J’ai une question : tu penses que ça va durer ?`,
    ],
    taquin: [
      `Bon, je joue l’avocat du diable : c’est peut-être plus nuancé. Mais j’avoue, l’argument tient.`,
      `Je voulais te contredire ${name}, mais je n’ai rien trouvé. Bien joué.`,
      `Ok tu as raison. Ne t’habitue pas trop 😄`,
    ],
    expert: [
      `Petit complément${t ? ` sur ${t}` : ''} : ce qui change la donne, c’est la régularité. Mais ton point est juste.`,
      `Les chiffres vont dans ton sens, d’ailleurs. Bien vu.`,
      `C’est exactement ce que montrent les dernières études. Tu es en avance.`,
    ],
  };
  let lines = byStance[persona.stance] || byStance.fan;
  if (!isUserPost) {
    lines = ['Pas faux.', 'Je ne savais pas, merci du partage.', 'Hâte de voir la suite.', 'Ça me rappelle une discussion de la semaine dernière.', 'Je partage l’avis, avec une petite réserve.'];
  } else if (echo < 30 && chance(0.6)) {
    lines = byStance.taquin;
  }
  const fresh = lines.map((l) => l.trim()).filter((l) => !avoid.includes(l));
  return { text: pick(fresh.length ? fresh : lines).trim() };
}

export function reply(persona, { targetName, targetIsUser }) {
  const name = firstName(targetName);
  const lines = targetIsUser
    ? [`Merci ${name} ! Content·e que tu sois d’accord.`, `Exactement ce que j’essayais de dire, merci ${name}.`, `Ah, tu marques un point.`, `Toujours un plaisir d’échanger avec toi ${name}.`]
    : [`@${slugHandle(targetName)} pas faux du tout.`, `Je ne suis pas d’accord, mais j’aime l’idée.`, `Pareil, mot pour mot.`, `Tu m’as convaincu·e.`];
  return { text: pick(lines) };
}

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
