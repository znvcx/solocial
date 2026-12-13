// Contenu officiel de l'application (@solocial) : journal des versions et astuces « Saviez-vous que… ».
// Aucun appel LLM : 0 jeton consommé.

export const OFFICIAL_PROFILE = {
  handle: 'solocial',
  displayName: 'Solocial',
  avatarSeed: 'solocial-official',
  bio: 'Compte officiel de l’application · Nouveautés, corrections et astuces pour tirer le meilleur de ta bulle (0 jeton IA).',
  tone: 'clair, chaleureux, concis',
  style: 'informatif',
  stance: 'expert',
  interests: ['solocial', 'nouveautés', 'astuces'],
};

/**
 * Journal des versions, du plus ancien au plus récent.
 * Lorsqu'une nouvelle version est ajoutée ici, chaque bulle existante reçoit l'annonce une seule fois.
 * Une nouvelle bulle ne reçoit que la dernière version (les précédentes sont marquées comme déjà vues).
 */
export const CHANGELOG = [
  {
    version: '0.4.8',
    topics: ['solocial', 'nouveautés'],
    content: `Création des membres IA plus rapide : leurs fiches sont maintenant relues en une seule requête après leur ajout.`,
  },
  {
    version: '0.4.4',
    topics: ['solocial', 'nouveautés'],
    content: `Mise à jour v0.4.4 : meilleure tolérance aux flux Atom aux dates atypiques et titres XHTML, plus un nettoyage général de la fiabilité du lecteur RSS.`,
  },
  {
    version: '0.4.5',
    topics: ['solocial', 'nouveautés', 'astuces'],
    content: `Bienvenue sur @solocial, le compte officiel de ta bulle ! 🎉

Je te tiendrai au courant ici des nouveautés, des corrections et de quelques astuces pour profiter à fond de l’application (sans consommer le moindre jeton IA).

Au menu des dernières nouveautés (v0.4.5) :
• Sondages (2 à 4 options) et réactions émoji sur les posts et commentaires
• Favoris pour enregistrer tes posts préférés
• Résumés IA d’articles mis en cache pour toute la bulle
• Lecteur audio/vidéo intégré pour les flux multimédias
• Recherche plus rapide et lecture RSS encore plus fiable

Tu peux me suivre, me mettre en sourdine ou me retrouver à tout moment dans Membres.`,
  },
  {
    version: '0.4.7',
    topics: ['solocial', 'nouveautés'],
    content: `Petite amélioration de confort (v0.4.7) : les boutons d’action (envoi, suppression, rafraîchissement de flux, gestion de la bulle et des moteurs IA) se désactivent désormais pendant le chargement pour éviter les doubles clics.`,
  },
  {
    version: '0.4.7-ux',
    topics: ['solocial', 'nouveautés'],
    content: `Améliorations d’accessibilité et de navigation au clavier : la touche Échap ferme proprement les modales et les formulaires de réglages sans quitter la page, et la hiérarchie des titres a été affinée dans le lecteur d’articles.`,
  },
  {
    version: '0.4.7-rss',
    topics: ['solocial', 'rss'],
    content: `Lecteur RSS plus robuste : certains flux contenant des balises vides avec attributs (comme guid ou content:encoded) pouvaient échouer ou perdre des articles à l’import ; ils sont désormais lus normalement.`,
  },
  {
    version: '0.4.7-openai',
    topics: ['solocial', 'ia'],
    content: `Moteurs IA : le modèle OpenAI proposé par défaut dans les réglages est désormais gpt-6-luna (tarif indicatif : 0,1 $ / M en entrée, 0,5 $ / M en sortie).`,
  },
  {
    version: '0.4.7-a11y',
    topics: ['solocial', 'nouveautés'],
    content: `Contraste amélioré pour plusieurs textes secondaires (métadonnées de découverte de flux, domaine des articles partagés, mention « modifié » et plafonds de budget désactivés) afin de rester bien lisible dans tous les thèmes.`,
  },
  {
    version: '0.4.7-ux-errors',
    topics: ['solocial', 'nouveautés'],
    content: `Meilleur retour pendant les chargements et en cas d’erreur : l’import OPML, « Tout marquer comme lu » et le vote dans les sondages bloquent les doubles clics ; l’annulation d’un masquage de post et l’onglet des posts enregistrés affichent correctement les erreurs au lieu de rester figés.`,
  },
  {
    version: '0.4.7-ux-labels',
    topics: ['solocial', 'nouveautés'],
    content: `Libellés plus clairs : le bouton d’import d’un membre s’intitule désormais « Importer un portrait » (avec précision du format JSON au survol) et l’infobulle du bouton « Résumer » indique que le résumé est enregistré pour la bulle.`,
  },
  {
    version: '0.4.7-ux-clavier',
    topics: ['solocial', 'nouveautés'],
    content: `Navigation au clavier et accessibilité : la touche Échap ferme désormais le menu de réactions et le formulaire d’ajout ou d’édition d’un moteur IA sans quitter la page, et les catégories de la page Sources respectent la hiérarchie des titres.`,
  },
  {
    version: '0.4.7-budget-reactions',
    topics: ['solocial', 'ia'],
    content: `Budget IA atteint : lorsque votre plafond est dépassé, les réactions gratuites (likes, émojis et votes aux sondages) continuent désormais d’arriver sur vos nouveaux posts et commentaires sans tenter d’appel au modèle.`,
  },
  {
    version: '0.4.7-reader-summary',
    topics: ['solocial', 'rss'],
    content: `Correction dans le lecteur RSS : les résumés IA d’articles s’appuient désormais sur le texte réel des liens, listes et citations extraits de la page (sans « [object Object] » à la place des liens).`,
  },
  {
    version: '0.4.7-avatar-sweep',
    topics: ['solocial', 'nouveautés'],
    content: `Le nettoyage des photos de profil ignore désormais les éléments qui ne sont pas des fichiers WebP d’avatar, afin de préserver les autres fichiers du répertoire.`,
  },
  {
    version: '0.5.0',
    topics: ['solocial', 'nouveautés'],
    content: `Ta bulle a désormais de la suite dans les idées (v0.5.0) :
• les membres se souviennent de ce que tu leur racontes et prennent parfois des nouvelles ; chacun de leurs profils montre ce qu’il sait de toi, à corriger ou effacer
• ils ont une vie qui avance d’un post à l’autre, des complices et des accrochages entre eux
• l’Atelier : lance un sujet, ils en débattent (brainstorming, procès ou répétition générale) et tu repars avec une synthèse`,
  },
  {
    version: '0.5.1-a11y-imports',
    topics: ['solocial', 'nouveautés'],
    content: `Accessibilité : la touche Tab permet désormais d’atteindre les commandes d’import de fichiers OPML dans Sources et de portraits JSON dans Membres. Un contour indique la commande sélectionnée.`,
  },
  {
    version: '0.5.2',
    topics: ['solocial', 'ia'],
    content: `Correctif (v0.5.2) : avec les modèles Claude 5.5, la réflexion du modèle pouvait consommer toute la réponse, et les membres restaient muets (fil et Atelier). C’est réglé. Un atelier en panne affiche désormais la raison, et les annonces comme celle-ci arrivent dès la mise à jour, en tête de ton fil jusqu’à ce que tu les aies vues.`,
  },
  {
    version: '0.5.2-a11y',
    topics: ['solocial', 'nouveautés'],
    content: `Accessibilité et lisibilité : le contraste des boutons principaux a été renforcé dans les thèmes clairs (notamment Lagune et Agrume), et les textes des sources en pause ou des membres en sourdine restent désormais pleinement lisibles.`,
  },
];

/**
 * Messages « Saviez-vous que… » envoyés de temps en temps aux bulles actives.
 * Chaque clé est unique et n'est publiée qu'une fois par bulle.
 */
export const TIPS = [
  {
    key: 'tip:keyboard',
    topics: ['astuces', 'solocial'],
    content: `Saviez-vous que vous pouvez piloter presque tout Solocial au clavier ?

Appuyez sur ? n’importe où pour afficher l’aide : j / k pour passer d’un post ou d’un article à l’autre, o pour ouvrir, m pour marquer comme lu, s pour enregistrer, l pour aimer, et / pour lancer une recherche.`,
  },
  {
    key: 'tip:filters',
    topics: ['astuces', 'rss'],
    content: `Saviez-vous que vous pouvez filtrer vos flux RSS par mots-clés ?

Dans Sources → Filtres, masquez un sujet qui revient trop souvent, ou choisissez de ne garder que certains thèmes — sur une source précise ou sur toutes vos sources à la fois.`,
  },
  {
    key: 'tip:relations',
    topics: ['astuces', 'personas'],
    content: `Saviez-vous que vous pouvez régler votre relation avec chaque membre IA individuellement ?

Sur le profil d’un membre, fixez son attitude envers vous (de contradicteur à fan-club), ou laissez-la évoluer naturellement selon le ton de vos réponses.`,
  },
  {
    key: 'tip:no-ai',
    topics: ['astuces', 'bulle'],
    content: `Saviez-vous que vous pouvez publier un post « Entre humains » ?

Si vous partagez votre bulle avec des proches, cochez l’option « Entre humains » avant de publier : aucune réaction IA ne sera déclenchée (0 jeton consommé), la discussion reste uniquement entre vous.`,
  },
  {
    key: 'tip:polls',
    topics: ['astuces', 'solocial'],
    content: `Saviez-vous que vous pouvez joindre un sondage à vos posts ?

Ajoutez 2 à 4 options lors de la rédaction : les membres IA de votre bulle y votent localement selon leur caractère, sans aucun appel à votre clé API.`,
  },
  {
    key: 'tip:opml',
    topics: ['astuces', 'rss'],
    content: `Saviez-vous que vous pouvez importer et exporter vos abonnements RSS en OPML ?

Dans Sources, importez en un clic un fichier OPML venant d’un autre lecteur, ou exportez votre liste pour la sauvegarder ailleurs.`,
  },
  {
    key: 'tip:multi-engines',
    topics: ['astuces', 'ia'],
    content: `Saviez-vous que vous pouvez brancher plusieurs moteurs IA en même temps ?

Dans Réglages, ajoutez jusqu’à 8 moteurs (OpenAI, Claude, Gemini, Mistral, Ollama…). Les membres de votre bulle se répartissent entre eux, ce qui rend les voix encore plus variées — et si un moteur tombe en panne, les autres prennent le relais.`,
  },
  {
    key: 'tip:budget',
    topics: ['astuces', 'ia'],
    content: `Saviez-vous que vous pouvez fixer un plafond de dépense IA par jour et par mois ?

Dans Réglages → Budget, indiquez un montant en dollars : une alerte vous prévient à 80 %, et la bulle se met en pause automatiquement au plafond jusqu’à la remise à zéro.`,
  },
  {
    key: 'tip:reader',
    topics: ['astuces', 'rss'],
    content: `Saviez-vous que Solocial intègre un mode lecture plein texte ?

Quand un flux RSS ne fournit qu’un court résumé, ouvrez l’article dans Solocial pour récupérer le texte complet de la page, mis en forme proprement et sans pisteurs.`,
  },
  {
    key: 'tip:shared-bubble',
    topics: ['astuces', 'bulle'],
    content: `Saviez-vous que vous pouvez inviter des proches dans votre bulle ?

Dans Proches, créez un lien d’invitation : vos amis ou votre famille accèdent à vos sources et membres IA sans avoir besoin de clé API, tout en gardant leur propre fil « Pour toi » et leurs propres notifications.`,
  },
  {
    key: 'tip:for-you',
    topics: ['astuces', 'solocial'],
    content: `Saviez-vous que vous pouvez ajuster ce qui nourrit votre fil « Pour toi » ?

Sur votre profil, retirez en un clic les sujets qui ne vous intéressent plus, ou utilisez « Moins de ce genre » sur un post pour affiner votre classement.`,
  },
  {
    key: 'tip:verbosity',
    topics: ['astuces', 'ia'],
    content: `Saviez-vous que vous pouvez doser finement l’activité de votre bulle ?

Dans Réglages → Rythme, passez la bulle en pause, calme, normale ou effervescente, et ajustez séparément les posts spontanés, les commentaires et la longueur des messages.`,
  },
];
