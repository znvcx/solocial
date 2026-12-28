// Schéma centralisé, typé et validé de la configuration dynamique d'administration.
// Source unique de vérité : valeurs par défaut en fallback, validation client/serveur,
// cache mémoire O(1), persistance SQLite, chiffrement des secrets, journal d'audit et retour arrière.
import { q, tx, now } from '../db/index.js';
import { config as envConfig } from '../config.js';
import { encrypt, decrypt } from '../lib/crypto.js';
import { jsonParse } from '../lib/util.js';
import { emitAll } from '../lib/events.js';

export const REDACTED = '__REDACTED__';
const HISTORY_MAX = 50;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const SECRET_CONTEXT = (key) => `app-config:${key}`;

export const CONFIG_SECTIONS = [
  { id: 'appearance', label: 'Apparence & Thème', icon: 'spark', description: 'Identité visuelle par défaut, palette, densité et animations.' },
  { id: 'content', label: 'Contenus & Textes', icon: 'paper', description: 'Nom de l’instance, bandeau d’information, réactions et annonces.' },
  { id: 'features', label: 'Fonctionnalités', icon: 'filter', description: 'Interrupteurs (feature flags) pour activer ou masquer les modules.' },
  { id: 'behavior', label: 'Comportement & Règles', icon: 'people', description: 'Rythme par défaut, modération, lecture RSS et délais d’inactivité.' },
  { id: 'integrations', label: 'Intégrations & API', icon: 'link', description: 'Catalogue de tarifs, limites moteurs IA et clés secrètes chiffrées.' },
  { id: 'performance', label: 'Performances', icon: 'bulb', description: 'Cadence des flux temps réel, file de jobs et mise en cache client.' },
  {
    id: 'mail',
    label: 'E-mail (Mailgun)',
    icon: 'link',
    description: 'Envoi d’e-mails par Mailgun. Désactivé tant que rien n’est configuré : l’application fonctionne très bien sans.',
    guide: {
      title: 'Configurer Mailgun, pas à pas',
      steps: [
        'Ouvre ton compte sur **mailgun.com** (ou crée-le). Note la région choisie à l’inscription, **États-Unis** ou **Europe** : tu en auras besoin plus bas.',
        'Ajoute un **domaine d’envoi** : menu **Sending**, puis **Domains**, puis **Add new domain**. Le plus simple est un sous-domaine du tien, par exemple `mg.exemple.fr`. Mailgun affiche alors des enregistrements DNS (SPF, DKIM) à recopier chez ton hébergeur de nom de domaine ; reviens cliquer sur **Verify DNS settings** jusqu’à ce que le domaine passe à **Active**. Pour un simple essai, le domaine bac à sable `sandboxXXXX.mailgun.org` fonctionne sans DNS, mais n’envoie qu’aux adresses ajoutées dans **Authorized Recipients** (5 au plus, à confirmer par e-mail).',
        'Crée une **clé d’envoi** : dans les réglages de ce domaine, ouvre **Sending API keys**, puis **Add sending key**. Elle ne marche que pour ce domaine, c’est la plus sûre. Copie-la tout de suite, Mailgun ne la réaffiche pas. Si ton menu est différent, cherche « API keys » : une clé privée de compte (**Account**, puis **API security**) convient aussi.',
        'Remplis les champs ci-dessous : région, domaine d’envoi **exactement comme dans Mailgun**, clé, adresse d’expédition (elle doit finir par ce domaine) et **adresse publique** de l’application (celle que tu tapes dans ton navigateur : elle sert aux liens des e-mails). Active l’envoi, puis **enregistre** avec la barre du bas.',
        'Clique sur **Envoyer un e-mail de test** : le message arrive à l’adresse de ton compte d’hôte. S’il échoue, le message d’erreur dit ce qui cloche (clé refusée, mauvaise région, domaine inconnu, destinataire non autorisé…).',
      ],
      links: [
        { label: 'Mailgun', url: 'https://www.mailgun.com/' },
        { label: 'Documentation Mailgun', url: 'https://documentation.mailgun.com/' },
      ],
      note: 'La clé est chiffrée en base et n’apparaît jamais en clair, ni dans l’historique, ni dans les exports.',
      action: { label: 'Envoyer un e-mail de test', endpoint: '/admin/config/mail/test', needsSaved: 'mail.' },
    },
  },
];

const THEMES = [
  { value: 'bulle', label: 'Bulle' },
  { value: 'lagune', label: 'Lagune' },
  { value: 'prune', label: 'Prune' },
  { value: 'agrume', label: 'Agrume' },
  { value: 'foret', label: 'Forêt' },
  { value: 'klein', label: 'Klein' },
  { value: 'ocean', label: 'Océan' },
  { value: 'sakura', label: 'Sakura' },
  { value: 'ardoise', label: 'Ardoise' },
  { value: 'cafe', label: 'Café' },
  { value: 'contraste', label: 'Contraste' },
];

export const CONFIG_SCHEMA = [
  // ---- Apparence & Thème ----
  {
    key: 'appearance.defaultTheme',
    section: 'appearance',
    type: 'select',
    label: 'Thème par défaut',
    help: 'Palette appliquée aux visiteurs et aux nouveaux comptes avant personnalisation.',
    default: 'bulle',
    options: THEMES,
    public: true,
  },
  {
    key: 'appearance.defaultMode',
    section: 'appearance',
    type: 'select',
    label: 'Mode clair / sombre par défaut',
    help: 'Choix initial de luminosité : Auto suit le système de la personne.',
    default: 'auto',
    options: [
      { value: 'auto', label: 'Automatique (système)' },
      { value: 'light', label: 'Clair' },
      { value: 'dark', label: 'Sombre' },
    ],
    public: true,
  },
  {
    key: 'appearance.defaultAccent',
    section: 'appearance',
    type: 'color',
    label: 'Couleur d’accent par défaut',
    help: 'Teinte des boutons principaux et badges lorsque le thème n’est pas surchargé.',
    default: '#da2b64',
    public: true,
  },
  {
    key: 'appearance.compactMode',
    section: 'appearance',
    type: 'boolean',
    label: 'Densité compacte',
    help: 'Réduit légèrement les marges verticales dans les listes et le fil.',
    default: false,
    public: true,
  },
  {
    key: 'appearance.enableAnimations',
    section: 'appearance',
    type: 'boolean',
    label: 'Animations et transitions',
    help: 'Active les micro-interactions et lueurs d’ambiance (respecte toujours prefers-reduced-motion).',
    default: true,
    public: true,
  },

  // ---- Contenus & Textes ----
  {
    key: 'content.appName',
    section: 'content',
    type: 'string',
    label: 'Nom de l’application',
    help: 'Titre affiché dans l’onglet du navigateur et sur l’écran de connexion.',
    default: 'Solocial',
    minLength: 1,
    maxLength: 40,
    public: true,
  },
  {
    key: 'content.tagline',
    section: 'content',
    type: 'string',
    label: 'Accroche principale',
    help: 'Courte phrase affichée sous le nom de l’instance.',
    default: 'Un réseau social rien que pour toi : tes flux RSS deviennent un fil vivant.',
    maxLength: 160,
    public: true,
  },
  {
    key: 'content.announcementBanner',
    section: 'content',
    type: 'textarea',
    label: 'Bandeau d’information global',
    help: 'Message affiché en haut de l’application pour tous les utilisateurs (laisser vide pour masquer).',
    default: '',
    maxLength: 280,
    placeholder: 'Ex. : Maintenance prévue dimanche à 22h.',
    public: true,
  },
  {
    key: 'content.footerNotice',
    section: 'content',
    type: 'string',
    label: 'Mention de pied de page',
    help: 'Court texte affiché dans le panneau latéral (optionnel).',
    default: '',
    maxLength: 120,
    placeholder: 'Ex. : Instance familiale hébergée en France',
    public: true,
  },
  {
    key: 'content.reactionEmojis',
    section: 'content',
    type: 'list',
    label: 'Émojis de réaction',
    help: 'Liste des réactions rapides proposées sous les posts et commentaires.',
    default: ['👍', '😂', '🤔', '🔥', '👏'],
    maxItems: 10,
    itemMaxLength: 8,
    public: true,
  },
  {
    key: 'content.officialChangelogEnabled',
    section: 'content',
    type: 'boolean',
    label: 'Annonces officielles @solocial',
    help: 'Publie les nouveautés de version dans le fil via le compte officiel (0 jeton).',
    default: true,
    public: false,
  },
  {
    key: 'content.officialTipsEnabled',
    section: 'content',
    type: 'boolean',
    label: 'Astuces « Saviez-vous que… »',
    help: 'Publie occasionnellement des conseils d’utilisation via @solocial (0 jeton).',
    default: true,
    public: false,
  },

  // ---- Fonctionnalités (Feature Flags) ----
  {
    key: 'features.registrationMode',
    section: 'features',
    type: 'select',
    label: 'Inscriptions',
    help: 'Ouvertes : chacun peut créer un compte et utiliser les clés IA de l’instance. Ouvertes, clé IA personnelle : chacun peut créer un compte, mais doit ajouter sa propre clé (tu peux ensuite ouvrir l’accès compte par compte). Fermées : seul un lien d’invitation permet de créer un compte.',
    default: envConfig.allowRegistration ? 'open' : 'closed',
    options: [
      { value: 'open', label: 'Ouvertes' },
      { value: 'own_keys', label: 'Ouvertes, clé IA personnelle' },
      { value: 'closed', label: 'Fermées' },
    ],
    public: true,
  },
  {
    key: 'features.sharedBubbles',
    section: 'features',
    type: 'boolean',
    label: 'Bulles partagées & invitations',
    help: 'Autorise la création de liens d’invitation pour inviter des proches dans la bulle.',
    default: true,
    public: true,
  },
  {
    key: 'features.brainstorms',
    section: 'features',
    type: 'boolean',
    label: 'Atelier (Brainstorms IA)',
    help: 'Active ou masque le module de débat guidé entre membres IA.',
    default: true,
    public: true,
  },
  {
    key: 'features.polls',
    section: 'features',
    type: 'boolean',
    label: 'Sondages dans le composeur',
    help: 'Permet de joindre un sondage (2 à 4 choix) lors de la rédaction d’un post.',
    default: true,
    public: true,
  },
  {
    key: 'features.reactions',
    section: 'features',
    type: 'boolean',
    label: 'Réactions rapides (émojis)',
    help: 'Affiche la barre de réactions sous les posts et commentaires.',
    default: true,
    public: true,
  },
  {
    key: 'features.readerMode',
    section: 'features',
    type: 'boolean',
    label: 'Mode lecture plein texte',
    help: 'Permet d’extraire le contenu complet des articles RSS dans le lecteur intégré.',
    default: true,
    public: true,
  },
  {
    key: 'features.personaMemory',
    section: 'features',
    type: 'boolean',
    label: 'Mémoire des membres IA',
    help: 'Autorise les membres à retenir des éléments de vos échanges précédents.',
    default: true,
    public: true,
  },

  // ---- Comportement & Règles métier ----
  {
    key: 'behavior.defaultEchoLevel',
    section: 'behavior',
    type: 'number',
    label: 'Niveau d’écho par défaut',
    help: 'Position initiale du curseur d’attitude (-5 = hostile, 0 = débat franc, 100 = fan-club).',
    default: 70,
    min: -5,
    max: 100,
    step: 5,
    unit: '',
    public: false,
  },
  {
    key: 'behavior.defaultActivityLevel',
    section: 'behavior',
    type: 'select',
    label: 'Verbosité initiale',
    help: 'Niveau d’activité attribué aux nouvelles bulles (modifiable par chaque hôte).',
    default: 2,
    options: [
      { value: 0, label: '0 — Pause' },
      { value: 1, label: '1 — Calme' },
      { value: 2, label: '2 — Normale' },
      { value: 3, label: '3 — Bavarde' },
    ],
    public: false,
  },
  {
    key: 'behavior.feedIntervalMin',
    section: 'behavior',
    type: 'number',
    label: 'Intervalle de lecture RSS',
    help: 'Fréquence minimale de rafraîchissement de chaque flux actif.',
    default: envConfig.feedIntervalMin,
    min: 5,
    max: 120,
    step: 5,
    unit: 'min',
    public: false,
  },
  {
    key: 'behavior.maxPostsPerFetch',
    section: 'behavior',
    type: 'number',
    label: 'Max articles partagés par relève',
    help: 'Plafond d’articles transformés en posts IA lors d’une même lecture de flux.',
    default: envConfig.maxPostsPerFetch,
    min: 1,
    max: 20,
    step: 1,
    unit: 'posts',
    public: false,
  },
  {
    key: 'behavior.idleMinutes',
    section: 'behavior',
    type: 'number',
    label: 'Délai avant mise en sommeil',
    help: 'Minutes sans signe de présence avant que la bulle cesse les tâches autonomes.',
    default: envConfig.idleMinutes,
    min: 1,
    max: 60,
    step: 1,
    unit: 'min',
    public: false,
  },
  {
    key: 'behavior.maxMemberBots',
    section: 'behavior',
    type: 'number',
    label: 'Bots max par proche',
    help: 'Nombre maximal de membres IA qu’un proche non-admin peut créer dans une bulle.',
    default: 3,
    min: 0,
    max: 10,
    step: 1,
    unit: 'bots',
    public: true,
  },

  // ---- Intégrations & API ----
  {
    key: 'integrations.pricesUrl',
    section: 'integrations',
    type: 'url',
    label: 'URL du catalogue de tarifs',
    help: 'Source publique JSON des tarifs de modèles (laisser vide pour utiliser uniquement la grille intégrée).',
    default: envConfig.pricesUrl,
    maxLength: 300,
    allowEmpty: true,
    placeholder: 'https://openrouter.ai/api/v1/models',
    public: false,
  },
  {
    key: 'integrations.maxAiKeys',
    section: 'integrations',
    type: 'number',
    label: 'Moteurs IA max par personne',
    help: 'Nombre maximal de clés/fournisseurs connectables simultanément, par personne et pour l’instance.',
    default: 8,
    min: 1,
    max: 16,
    step: 1,
    unit: 'moteurs',
    public: false,
  },
  {
    key: 'integrations.instanceMonthlyBudget',
    section: 'integrations',
    type: 'number',
    label: 'Budget mensuel des clés de l’instance',
    help: 'Dépense estimée par mois civil, tous comptes confondus, au-delà de laquelle les clés de l’instance ne répondent plus aux membres (0 : aucun plafond). L’administrateur et les personnes qui ont leur propre clé ne sont pas concernés.',
    default: 0,
    min: 0,
    max: 1000,
    step: 1,
    unit: '$',
    public: false,
  },
  {
    key: 'integrations.llmTimeoutSec',
    section: 'integrations',
    type: 'number',
    label: 'Délai d’expiration API IA',
    help: 'Durée maximale d’attente d’une réponse d’un fournisseur IA avant annulation.',
    default: 45,
    min: 10,
    max: 120,
    step: 5,
    unit: 's',
    public: false,
  },
  {
    key: 'integrations.webhookSecret',
    section: 'integrations',
    type: 'secret',
    label: 'Jeton secret d’intégration',
    help: 'Stocké chiffré (AES-256-GCM) côté serveur. Jamais exposé en clair ni inclus dans les exports JSON.',
    default: '',
    maxLength: 512,
    secret: true,
    public: false,
  },

  // ---------------------------------------------------------------- E-mail (Mailgun)
  {
    key: 'mail.enabled',
    section: 'mail',
    type: 'boolean',
    label: 'Envoyer des e-mails',
    help: 'Interrupteur général. Sans lui, aucun e-mail ne part, même si Mailgun est configuré.',
    default: false,
    public: false,
  },
  {
    key: 'mail.mailgunRegion',
    section: 'mail',
    type: 'select',
    label: 'Région Mailgun',
    help: 'La région de ton compte Mailgun.',
    where: 'Choisie à l’inscription. Si tu hésites : adresse de ton tableau de bord app.mailgun.com (États-Unis) ou app.eu.mailgun.com (Europe). Une mauvaise région donne « domaine introuvable ».',
    default: 'us',
    options: [
      { value: 'us', label: 'États-Unis (api.mailgun.net)' },
      { value: 'eu', label: 'Europe (api.eu.mailgun.net)' },
    ],
    public: false,
  },
  {
    key: 'mail.mailgunDomain',
    section: 'mail',
    type: 'string',
    label: 'Domaine d’envoi',
    help: 'Le domaine déclaré dans Mailgun, sans « https:// » ni « @ ».',
    where: 'Dans Mailgun : Sending, puis Domains. Recopie le nom tel qu’il est écrit, par exemple mg.exemple.fr.',
    placeholder: 'mg.exemple.fr',
    default: '',
    maxLength: 253,
    lowercase: true,
    pattern: '^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$',
    patternError: 'Nom de domaine attendu, par exemple mg.exemple.fr (sans https:// ni @).',
    public: false,
  },
  {
    key: 'mail.mailgunApiKey',
    section: 'mail',
    type: 'secret',
    label: 'Clé API Mailgun',
    help: 'Clé d’envoi du domaine (ou clé privée du compte). Chiffrée en base, jamais renvoyée en clair.',
    where: 'Dans Mailgun : réglages du domaine, puis Sending API keys, puis Add sending key. Colle la clé dès sa création, elle ne sera plus affichée.',
    default: '',
    maxLength: 200,
    public: false,
    secret: true,
  },
  {
    key: 'mail.fromAddress',
    section: 'mail',
    type: 'string',
    label: 'Adresse d’expédition',
    help: 'L’adresse qui apparaît comme expéditeur. Vide : no-reply@ suivi de ton domaine d’envoi.',
    where: 'Elle doit se terminer par le domaine d’envoi, sinon Mailgun refuse le message.',
    placeholder: 'no-reply@mg.exemple.fr',
    default: '',
    maxLength: 254,
    lowercase: true,
    pattern: '^[^\\s@<>",;]+@[^\\s@<>",;]+\\.[^\\s@<>",;]+$',
    patternError: 'Adresse e-mail attendue, par exemple no-reply@mg.exemple.fr.',
    public: false,
  },
  {
    key: 'mail.fromName',
    section: 'mail',
    type: 'string',
    label: 'Nom de l’expéditeur',
    help: 'Le nom affiché dans la boîte de réception. Vide : le nom de l’instance.',
    default: '',
    maxLength: 80,
    public: false,
  },

  {
    key: 'mail.publicUrl',
    section: 'mail',
    type: 'url',
    allowEmpty: true,
    label: 'Adresse publique de l’application',
    help: 'L’adresse que les membres de la bulle tapent dans leur navigateur. Elle sert aux liens des e-mails de notification. Vide : aucune notification par e-mail ne part.',
    where: 'Par exemple https://bulle.exemple.fr, avec le sous-dossier éventuel et sans « #/ ». Chaque personne choisit ensuite elle-même de recevoir des e-mails dans leurs réglages.',
    default: '',
    maxLength: 300,
    public: false,
  },
  {
    key: 'mail.digestHour',
    section: 'mail',
    type: 'number',
    label: 'Heure d’envoi des résumés',
    help: 'Les membres qui choisissent un résumé (quotidien, hebdomadaire ou mensuel) le reçoivent après cette heure (heure du serveur).',
    default: 8,
    min: 0,
    max: 23,
    step: 1,
    unit: 'h',
    public: false,
  },
  {
    key: 'mail.refreshHours',
    section: 'mail',
    type: 'number',
    label: 'Recherche des nouveautés',
    help: 'Toutes les combien d’heures l’application cherche des nouveautés pour les membres qui reçoivent des e-mails, même quand ils ne sont pas connectés.',
    default: 6,
    min: 1,
    max: 48,
    step: 1,
    unit: 'h',
    public: false,
  },
  {
    key: 'mail.kinds',
    section: 'mail',
    type: 'list',
    label: 'Notifications envoyées par e-mail',
    help: 'Les types de notifications de la bulle qui peuvent aussi partir par e-mail, pour les personnes qui l’ont demandé. Valeurs possibles : reply, mention, share, join, comment, like, follow, comment_like.',
    default: ['reply', 'mention', 'share', 'join'],
    maxItems: 8,
    itemMaxLength: 16,
    public: false,
  },

  // ---- Performances ----
  {
    key: 'performance.sseHeartbeatSec',
    section: 'performance',
    type: 'number',
    label: 'Heartbeat temps réel (SSE)',
    help: 'Intervalle des pings keep-alive pour maintenir la connexion ouverte derrière un proxy.',
    default: 25,
    min: 10,
    max: 60,
    step: 5,
    unit: 's',
    public: false,
  },
  {
    key: 'performance.feedBatchSize',
    section: 'performance',
    type: 'number',
    label: 'Flux RSS traités par cycle',
    help: 'Nombre maximal de flux interrogés en parallèle lors d’un passage du planificateur.',
    default: 4,
    min: 1,
    max: 12,
    step: 1,
    unit: 'flux',
    public: false,
  },
  {
    key: 'performance.maxQueuedJobsPerUser',
    section: 'performance',
    type: 'number',
    label: 'File d’attente max par bulle',
    help: 'Limite de posts et commentaires IA en attente avant d’ignorer les nouveaux battements.',
    default: 6,
    min: 2,
    max: 24,
    step: 1,
    unit: 'jobs',
    public: false,
  },
  {
    key: 'performance.maxSearchResults',
    section: 'performance',
    type: 'number',
    label: 'Résultats de recherche max',
    help: 'Plafond d’éléments renvoyés par catégorie dans la recherche plein texte.',
    default: 30,
    min: 10,
    max: 100,
    step: 5,
    unit: 'rés.',
    public: false,
  },
  {
    key: 'performance.liveRefreshThrottleMs',
    section: 'performance',
    type: 'number',
    label: 'Anti-rebond du rafraîchissement client',
    help: 'Délai minimal entre deux rafraîchissements automatiques de l’interface sur événement temps réel.',
    default: 1500,
    min: 200,
    max: 5000,
    step: 100,
    unit: 'ms',
    public: true,
  },
];

export const SCHEMA_BY_KEY = new Map(CONFIG_SCHEMA.map((d) => [d.key, d]));

export const DEFAULT_VALUES = Object.freeze(
  Object.fromEntries(CONFIG_SCHEMA.map((d) => [d.key, Array.isArray(d.default) ? [...d.default] : d.default]))
);

// ---------------------------------------------------------------- validation

function validateOne(def, raw) {
  switch (def.type) {
    case 'boolean': {
      if (typeof raw !== 'boolean') return { error: 'Doit être vrai ou faux.' };
      return { value: raw };
    }
    case 'number': {
      // Number() lirait null, « » ou false comme 0 : un champ vidé lèverait un plafond.
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
      if (!Number.isFinite(n)) return { error: 'Doit être un nombre valide.' };
      const step = def.step ?? 1;
      if (Number.isInteger(step) && !Number.isInteger(n)) return { error: 'Doit être un nombre entier.' };
      if (def.min !== undefined && n < def.min) return { error: `Doit être ≥ ${def.min}.` };
      if (def.max !== undefined && n > def.max) return { error: `Doit être ≤ ${def.max}.` };
      return { value: n };
    }
    case 'string':
    case 'textarea': {
      if (typeof raw !== 'string') return { error: 'Doit être un texte.' };
      const v = raw.trim();
      if (def.minLength && v.length < def.minLength) return { error: `Au moins ${def.minLength} caractère(s).` };
      if (def.maxLength && v.length > def.maxLength) return { error: `Maximum ${def.maxLength} caractères.` };
      const out = def.lowercase ? v.toLowerCase() : v;
      if (out && def.pattern && !new RegExp(def.pattern).test(out)) return { error: def.patternError || 'Format invalide.' };
      return { value: out };
    }
    case 'url': {
      if (typeof raw !== 'string') return { error: 'Doit être une URL.' };
      const v = raw.trim();
      if (!v) return def.allowEmpty ? { value: '' } : { error: 'URL requise.' };
      if (def.maxLength && v.length > def.maxLength) return { error: `Maximum ${def.maxLength} caractères.` };
      try {
        const u = new URL(v);
        if (!['http:', 'https:'].includes(u.protocol)) return { error: 'Seuls http:// et https:// sont autorisés.' };
      } catch {
        return { error: 'Format d’URL invalide.' };
      }
      return { value: v };
    }
    case 'color': {
      if (typeof raw !== 'string') return { error: 'Doit être une couleur #rrggbb.' };
      const v = raw.trim().toLowerCase();
      if (!HEX_RE.test(v)) return { error: 'Format attendu : #rrggbb.' };
      return { value: v };
    }
    case 'select': {
      const match = def.options.find((o) => o.value === raw);
      if (!match) return { error: 'Valeur non autorisée dans la liste.' };
      return { value: match.value };
    }
    case 'list': {
      if (!Array.isArray(raw)) return { error: 'Doit être une liste.' };
      const maxItems = def.maxItems ?? 20;
      const itemMax = def.itemMaxLength ?? 64;
      const seen = new Set();
      const cleaned = [];
      for (const item of raw) {
        if (typeof item !== 'string') return { error: 'Chaque élément doit être un texte.' };
        const t = item.trim();
        if (!t) continue;
        if (t.length > itemMax) return { error: `Élément trop long (max ${itemMax} car.).` };
        if (!seen.has(t)) {
          seen.add(t);
          cleaned.push(t);
        }
      }
      if (cleaned.length > maxItems) return { error: `Maximum ${maxItems} éléments.` };
      return { value: cleaned };
    }
    case 'secret': {
      if (raw === REDACTED) return { skip: true };
      if (raw === null) return { value: '' };
      if (typeof raw !== 'string') return { error: 'Doit être une chaîne secrète.' };
      const v = raw.trim();
      if (def.maxLength && v.length > def.maxLength) return { error: `Maximum ${def.maxLength} caractères.` };
      return { value: v };
    }
    default:
      return { error: 'Type inconnu.' };
  }
}

/** Valide un dictionnaire de paramètres (partiel ou complet). */
/** Anciens fichiers d'export et anciennes versions de l'historique : « allowRegistration » (oui / non) devient un mode. */
function modernize(input) {
  if (!('features.allowRegistration' in input)) return input;
  const { 'features.allowRegistration': open, ...rest } = input;
  return typeof open === 'boolean' ? { 'features.registrationMode': open ? 'open' : 'closed', ...rest } : rest;
}

export function validateConfigPatch(input, { rejectUnknown = true } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, values: {}, errors: { _root: 'Format JSON attendu : un objet clé/valeur.' } };
  }
  const values = {};
  const errors = {};
  for (const [key, raw] of Object.entries(modernize(input))) {
    const def = SCHEMA_BY_KEY.get(key);
    if (!def) {
      if (rejectUnknown) errors[key] = 'Paramètre inconnu.';
      continue;
    }
    const res = validateOne(def, raw);
    if (res.error) errors[key] = res.error;
    else if (!res.skip) values[key] = res.value;
  }
  return { ok: Object.keys(errors).length === 0, values, errors };
}

// ---------------------------------------------------------------- chiffrement & masquage

function encodeStored(def, value) {
  if (!def.secret) return JSON.stringify(value);
  if (!value) return JSON.stringify(null);
  return JSON.stringify({ enc: encrypt(value, SECRET_CONTEXT(def.key)), hint: value.length >= 8 ? value.slice(-4) : null });
}

function decodeStored(def, rawJson) {
  const parsed = jsonParse(rawJson, undefined);
  if (parsed === undefined) return { valid: false };
  if (!def.secret) {
    const v = validateOne(def, parsed);
    return v.error ? { valid: false } : { valid: true, value: v.value };
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.enc) return { valid: true, value: '', hint: null };
  try {
    const plain = decrypt(parsed.enc, SECRET_CONTEXT(def.key));
    return { valid: true, value: plain, hint: parsed.hint || null };
  } catch {
    return { valid: false };
  }
}

function maskValue(def, value, meta = null) {
  if (!def.secret) return Array.isArray(value) ? [...value] : value;
  const configured = !!value;
  const hint = meta?.hint ?? (value && value.length >= 8 ? value.slice(-4) : null);
  return { configured, hint: configured ? hint : null };
}

function equalValues(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i]);
  return a === b;
}

// ---------------------------------------------------------------- cache mémoire O(1)

let cache = null; // { raw: Map<key, value>, secrets: Map<key, { hint }>, publicConfig: object, updatedAt: string | null, version: number }

export function invalidateConfigCache() {
  cache = null;
}

function ensureLoaded() {
  if (cache) return cache;
  const raw = new Map();
  const secrets = new Map();
  for (const def of CONFIG_SCHEMA) {
    raw.set(def.key, Array.isArray(def.default) ? [...def.default] : def.default);
    if (def.secret) secrets.set(def.key, { hint: null });
  }
  let updatedAt = null;
  let version = 0;
  try {
    const rows = q.all('SELECT key, value_json, updated_at FROM app_settings');
    for (const row of rows) {
      const def = SCHEMA_BY_KEY.get(row.key);
      if (!def) continue;
      const decoded = decodeStored(def, row.value_json);
      if (!decoded.valid) continue;
      raw.set(def.key, decoded.value);
      if (def.secret) secrets.set(def.key, { hint: decoded.hint || null });
      if (row.updated_at && (!updatedAt || row.updated_at > updatedAt)) updatedAt = row.updated_at;
    }
    version = q.one('SELECT MAX(version) AS v FROM app_settings_history')?.v || 0;
  } catch {
    // Fallback complet vers les valeurs par défaut si la table est absente ou corrompue.
  }
  const publicConfig = {};
  for (const def of CONFIG_SCHEMA) {
    if (def.public && !def.secret) publicConfig[def.key] = Array.isArray(raw.get(def.key)) ? [...raw.get(def.key)] : raw.get(def.key);
  }
  cache = { raw, secrets, publicConfig, updatedAt, version };
  return cache;
}

/** Lecture synchrone O(1) d'un paramètre dynamique, avec repli automatique sur sa valeur par défaut. */
export function getRuntimeConfig(key, fallback = undefined) {
  const c = ensureLoaded();
  if (c.raw.has(key)) return c.raw.get(key);
  if (SCHEMA_BY_KEY.has(key)) return SCHEMA_BY_KEY.get(key).default;
  return fallback;
}

/** Sous-ensemble sûr et non sensible exposé au client (aucun secret ni détail interne). */
export function getPublicConfig() {
  return { ...ensureLoaded().publicConfig };
}

/** État complet pour le panneau d'administration (secrets systématiquement masqués). */
export function getAdminConfigPayload() {
  const c = ensureLoaded();
  const values = {};
  const defaults = {};
  for (const def of CONFIG_SCHEMA) {
    values[def.key] = maskValue(def, c.raw.get(def.key), c.secrets.get(def.key));
    defaults[def.key] = def.secret ? { configured: false, hint: null } : Array.isArray(def.default) ? [...def.default] : def.default;
  }
  return {
    sections: CONFIG_SECTIONS,
    schema: CONFIG_SCHEMA.map((d) => ({
      key: d.key,
      section: d.section,
      type: d.type,
      label: d.label,
      help: d.help,
      default: d.secret ? '' : d.default,
      min: d.min,
      max: d.max,
      step: d.step,
      unit: d.unit,
      options: d.options,
      minLength: d.minLength,
      maxLength: d.maxLength,
      maxItems: d.maxItems,
      itemMaxLength: d.itemMaxLength,
      placeholder: d.placeholder,
      where: d.where,
      pattern: d.pattern,
      patternError: d.patternError,
      lowercase: d.lowercase,
      allowEmpty: d.allowEmpty,
      secret: !!d.secret,
      public: !!d.public,
    })),
    values,
    defaults,
    version: c.version,
    updatedAt: c.updatedAt,
  };
}

// ---------------------------------------------------------------- écriture, audit & rollback

function computeDiff(beforeMap, afterMap) {
  const diff = [];
  for (const def of CONFIG_SCHEMA) {
    const before = beforeMap.get(def.key);
    const after = afterMap.get(def.key);
    if (equalValues(before, after)) continue;
    diff.push({
      key: def.key,
      label: def.label,
      before: def.secret ? (before ? REDACTED : '') : before,
      after: def.secret ? (after ? REDACTED : '') : after,
    });
  }
  return diff;
}

function buildSnapshot(map) {
  const snap = {};
  for (const def of CONFIG_SCHEMA) {
    // Les secrets ne sont jamais stockés en clair dans l'historique.
    if (def.secret) snap[def.key] = REDACTED;
    else snap[def.key] = map.get(def.key);
  }
  return snap;
}

function persistAndBroadcast({ values, action, note, actor }) {
  const current = ensureLoaded();
  const nextMap = new Map(current.raw);
  for (const [k, v] of Object.entries(values)) nextMap.set(k, v);
  const diff = computeDiff(current.raw, nextMap);
  if (!diff.length && action === 'update') {
    return { changed: 0, payload: getAdminConfigPayload() };
  }
  const cleanNote = note ? String(note).trim().slice(0, 200) || null : null;
  const ts = now();
  tx(() => {
    for (const [k, v] of Object.entries(values)) {
      const def = SCHEMA_BY_KEY.get(k);
      if (!def) continue;
      if (!def.secret && equalValues(v, def.default)) {
        q.run('DELETE FROM app_settings WHERE key = ?', k);
      } else if (def.secret && !v) {
        q.run('DELETE FROM app_settings WHERE key = ?', k);
      } else {
        q.run(
          `INSERT INTO app_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
          k,
          encodeStored(def, v),
          ts,
          actor?.id ?? null
        );
      }
    }
    const nextVersion = (q.one('SELECT MAX(version) AS v FROM app_settings_history')?.v || 0) + 1;
    q.run(
      'INSERT INTO app_settings_history (version, action, note, diff_json, snapshot_json, actor_id, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      nextVersion,
      action,
      cleanNote,
      JSON.stringify(diff),
      JSON.stringify(buildSnapshot(nextMap)),
      actor?.id ?? null,
      actor?.display_name || actor?.username || 'Admin',
      ts
    );
    // Borner l'historique aux HISTORY_MAX dernières entrées.
    q.run(
      'DELETE FROM app_settings_history WHERE id NOT IN (SELECT id FROM app_settings_history ORDER BY id DESC LIMIT ?)',
      HISTORY_MAX
    );
  });
  invalidateConfigCache();
  emitAll('config:updated', { publicConfig: getPublicConfig(), version: ensureLoaded().version });
  return { changed: diff.length, diff, payload: getAdminConfigPayload() };
}

export function updateConfig(validatedValues, { actor = null, note = null, action = 'update' } = {}) {
  return persistAndBroadcast({ values: validatedValues, action, note, actor });
}

export function resetConfig({ section = null, actor = null, note = null } = {}) {
  const targets = section ? CONFIG_SCHEMA.filter((d) => d.section === section) : CONFIG_SCHEMA;
  const values = {};
  for (const def of targets) {
    // Les secrets ne sont pas conservés dans l'historique : seul « Effacer » peut les supprimer.
    if (def.secret) continue;
    values[def.key] = Array.isArray(def.default) ? [...def.default] : def.default;
  }
  const label = section ? `Réinitialisation de la section « ${CONFIG_SECTIONS.find((s) => s.id === section)?.label || section} »` : 'Réinitialisation globale aux valeurs par défaut';
  return persistAndBroadcast({ values, action: 'reset', note: note || label, actor });
}

export function listConfigHistory(limit = 30) {
  const max = Math.min(Math.max(Number(limit) || 30, 1), HISTORY_MAX);
  return q
    .all('SELECT id, version, action, note, diff_json, actor_name, created_at FROM app_settings_history ORDER BY id DESC LIMIT ?', max)
    .map((r) => ({
      id: r.id,
      version: r.version,
      action: r.action,
      note: r.note,
      diff: jsonParse(r.diff_json, []),
      actorName: r.actor_name || 'Admin',
      createdAt: r.created_at,
    }));
}

export function rollbackConfig(historyId, { actor = null } = {}) {
  const row = q.one('SELECT * FROM app_settings_history WHERE id = ?', Number(historyId));
  if (!row) return null;
  const snap = jsonParse(row.snapshot_json, null);
  if (!snap || typeof snap !== 'object') return null;
  const { values } = validateConfigPatch(snap, { rejectUnknown: false });
  return persistAndBroadcast({
    values,
    action: 'rollback',
    note: `Restauration de la version #${row.version}`,
    actor,
  });
}

export function exportConfigJson() {
  const c = ensureLoaded();
  const values = {};
  for (const def of CONFIG_SCHEMA) {
    values[def.key] = def.secret ? REDACTED : Array.isArray(c.raw.get(def.key)) ? [...c.raw.get(def.key)] : c.raw.get(def.key);
  }
  return {
    format: 'solocial-config',
    version: 1,
    exportedAt: new Date().toISOString(),
    configVersion: c.version,
    values,
  };
}
