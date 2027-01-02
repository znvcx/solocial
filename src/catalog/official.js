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
 * Ton : vague et agréable à lire (« on a travaillé sur tel aspect »), jamais le détail technique.
 * was : empreinte d'un ancien texte publié, pour le remplacer dans les bulles existantes.
 * Une nouvelle bulle ne reçoit que la dernière version (les précédentes sont marquées comme déjà vues).
 */
export const CHANGELOG = [
  {
    version: '0.4.8',
    topics: ['solocial', 'nouveautés'],
    was: 'fabedb497b15c8d9',
    content: `On a passé un moment en coulisses à rendre l’arrivée des nouveaux membres plus fluide. Une bulle qui s’agrandit sans faire la queue, c’est quand même plus sympa.`,
  },
  {
    version: '0.4.4',
    topics: ['solocial', 'nouveautés'],
    was: '94a964445df8dca9',
    content: `On a chouchouté la lecture de tes sources. Certains sites ont des façons bien à eux de publier, et la bulle s’en accommode mieux.`,
  },
  {
    version: '0.4.5',
    topics: ['solocial', 'nouveautés', 'astuces'],
    was: '8b36bc3756ccecb8',
    content: `Bienvenue dans ta bulle ! 🎉

Ici c’est Solocial. Je passerai de temps en temps te raconter ce qui change et te souffler quelques astuces. Installe-toi, publie quelque chose, et regarde qui réagit.`,
  },
  {
    version: '0.4.7',
    topics: ['solocial', 'nouveautés'],
    was: 'a527611e0d166205',
    content: `Petit coup de polish sur les boutons : ils répondent mieux quand tu cliques, même quand tu es pressé.`,
  },
  {
    version: '0.4.7-ux',
    topics: ['solocial', 'nouveautés'],
    was: 'aac2a65e0f9238fe',
    content: `On a travaillé le confort de navigation, surtout pour celles et ceux qui préfèrent le clavier à la souris.`,
  },
  {
    version: '0.4.7-rss',
    topics: ['solocial', 'rss'],
    was: 'b3f26c7050b97bc3',
    content: `Des articles qui se perdaient en route ? On s’est penché sur la question, ta revue de presse devrait arriver plus complète.`,
  },
  {
    version: '0.4.7-openai',
    topics: ['solocial', 'ia'],
    was: 'ab1c28292331eca0',
    content: `Du nouveau du côté des moteurs qui font parler ta bulle. Si tu aimes essayer d’autres voix, fais un tour dans les Réglages.`,
  },
  {
    version: '0.4.7-a11y',
    topics: ['solocial', 'nouveautés'],
    was: 'ea27ed5db2142e93',
    content: `On a soigné la lisibilité. Tes yeux nous diront merci, surtout tard le soir.`,
  },
  {
    version: '0.4.7-ux-errors',
    topics: ['solocial', 'nouveautés'],
    was: 'ecef562d6a55f7b1',
    content: `On a travaillé sur les moments d’attente et les petits imprévus : l’application te dit mieux où elle en est.`,
  },
  {
    version: '0.4.7-ux-labels',
    topics: ['solocial', 'nouveautés'],
    was: 'fa2a5b871148b566',
    content: `Quelques mots ont été choisis avec plus de soin ici et là, pour qu’on sache du premier coup à quoi sert chaque bouton.`,
  },
  {
    version: '0.4.7-ux-clavier',
    topics: ['solocial', 'nouveautés'],
    was: 'e90f826fa6b17341',
    content: `Encore un peu de douceur pour la navigation au clavier. Aller, venir, refermer : tout s’enchaîne mieux.`,
  },
  {
    version: '0.4.7-budget-reactions',
    topics: ['solocial', 'ia'],
    was: 'c281ebea87c37691',
    content: `Même quand ta bulle se met à l’économie, elle reste chaleureuse. On a veillé à ça.`,
  },
  {
    version: '0.4.7-reader-summary',
    topics: ['solocial', 'rss'],
    was: '38c464d884b9c7f4',
    content: `Les résumés d’articles ont eu droit à notre attention : de quoi savoir plus vite ce qui mérite ta pause café.`,
  },
  {
    version: '0.4.7-avatar-sweep',
    topics: ['solocial', 'nouveautés'],
    was: '3acfa20bdd647eeb',
    content: `Un peu de rangement en coulisses. Rien de spectaculaire, mais une maison bien tenue, ça compte.`,
  },
  {
    version: '0.5.0',
    topics: ['solocial', 'nouveautés'],
    was: 'ef1fe95f95db8693',
    content: `Ta bulle a désormais de la suite dans les idées. ✨

Les membres se souviennent mieux de toi, mènent leur petite vie, et un Atelier t’attend pour les faire plancher sur tes projets. Lance-leur un sujet, tu risques d’être surpris.`,
  },
  {
    version: '0.5.1-a11y-imports',
    topics: ['solocial', 'nouveautés'],
    was: 'db65327ce2a07fe8',
    content: `On continue de rendre Solocial agréable à utiliser pour tout le monde, quelle que soit ta façon de naviguer.`,
  },
  {
    version: '0.5.2',
    topics: ['solocial', 'ia'],
    was: '49f3f56bd67a9307',
    content: `On s’est occupé de la conversation. 💬

Ta bulle avait parfois la langue un peu nouée, on l’a aidée à la retrouver. Publie quelque chose ou ouvre l’Atelier : il y a du monde qui a des choses à te dire.`,
  },
  {
    version: '0.5.2-a11y',
    topics: ['solocial', 'nouveautés'],
    was: '3e07bad53d8436f1',
    content: `Un peu plus de lumière sur les boutons et les textes discrets : on a travaillé le confort des yeux, quel que soit ton thème préféré.`,
  },
  {
    version: '0.5.3-accueil',
    topics: ['solocial', 'nouveautés'],
    content: `À la fin de l’accueil, le bouton t’indique que ton fil s’ouvre. Si l’ouverture échoue, tu peux réessayer sur place.`,
  },
  {
    version: '0.5.3-souvenirs',
    topics: ['solocial', 'nouveautés'],
    content: `Quand tu confies un souvenir à un membre, le bouton t’indique que l’envoi est en cours. Si l’envoi échoue, tu peux réessayer sur place.`,
  },
  {
    version: '0.5.3-souvenirs-confirm',
    topics: ['solocial', 'nouveautés'],
    content: `Un peu plus de douceur autour des souvenirs : on a veillé à ce qu’un geste un peu trop rapide ne les fasse pas disparaître par mégarde.`,
  },
  {
    version: '0.5.3-lumiere',
    topics: ['solocial', 'nouveautés'],
    content: `Ta bulle fait peau neuve ! Des couleurs franches aux teintes de ton thème, des conversations dans de vraies bulles, de grandes images pour les articles partagés, et tes sujets favoris qui gravitent désormais autour de toi. Bonne lecture.`,
  },
  {
    version: '0.5.4-atelier-ux',
    topics: ['solocial', 'nouveautés'],
    content: `On a peaufiné plusieurs petits détails du quotidien : des échanges plus sereins, des synthèses d’Atelier qui arrivent plus souvent à bon port, et une navigation un peu plus douce du côté des profils, des membres et des invitations.`,
  },
  {
    version: '0.5.4-navigation-sources',
    topics: ['solocial', 'nouveautés'],
    content: `Le menu s’allège sur mobile. Depuis Articles, retrouve tes sources ou pars en découvrir de nouvelles.`,
  },
  {
    version: '0.5.5-ia-sobre',
    topics: ['solocial', 'ia'],
    content: `On a veillé à ce que ta bulle reste sobre dans ses échanges : juste ce qu’il faut pour s’exprimer, sans dépenser plus que prévu.`,
  },
  {
    version: '0.5.5-securite-presence',
    topics: ['solocial', 'nouveautés'],
    content: `On a renforcé la protection des actions qui signalent ta présence et réveillent ta bulle.`,
  },
  {
    version: '0.5.5-profils-titres',
    topics: ['solocial', 'nouveautés'],
    content: `Les profils des membres sont un peu mieux rangés pour les lecteurs d’écran : on s’y repère plus facilement d’un titre à l’autre.`,
  },
  {
    version: '0.5.9-hors-ligne',
    topics: ['solocial', 'nouveautés'],
    content: `On a consolidé l’ouverture de l’application hors ligne : même après une mise à jour et sans réseau, ta bulle démarre sans accroc.`,
  },
  {
    version: '0.5.9-choix-moteur',
    topics: ['solocial', 'nouveautés'],
    content: `Choisir la voix de ta bulle devient plus simple : dans Réglages, les modèles se présentent d’eux-mêmes, chacun avec son prix. Plus besoin de retenir des noms à rallonge.`,
  },
  {
    version: '0.5.10-membres-proches',
    topics: ['solocial', 'nouveautés'],
    content: `La bulle s’ouvre un peu plus à tes proches : chacun peut désormais inviter ses propres personnalités autour de la table, et en prendre soin à sa guise.`,
  },
  {
    version: '0.5.10-budget-moteurs',
    topics: ['solocial', 'ia'],
    content: `Le budget IA tient désormais compte du tarif connu de ton moteur compatible OpenAI, comme la page Consommation.`,
  },
  {
    version: '0.5.10-budget-reprise',
    topics: ['solocial', 'ia'],
    content: `On a peaufiné la reprise des activités dans ta bulle quand tu ajustes ton budget IA.`,
  },
  {
    version: '0.5.11-panneau-admin',
    topics: ['solocial', 'nouveautés'],
    content: `Un nouvel espace fait son apparition pour façonner la bulle en direct, sans rien redémarrer. Plus de liberté pour ajuster l’ambiance au fil de l’eau.`,
  },
  {
    version: '0.5.11-sondages',
    topics: ['solocial', 'nouveautés'],
    content: `Les sondages en direct se font plus discrets : chacun garde bien son propre choix sous les yeux quand la bulle vote en même temps.`,
  },
  {
    version: '0.5.11-navigation-presence',
    topics: ['solocial', 'nouveautés'],
    content: `On a fait un brin de ménage en coulisses autour de la connexion, du changement de bulle et du réveil de la page, pour que tout reste bien net d’une session à l’autre.`,
  },
  {
    version: '0.5.11-courriers',
    topics: ['solocial', 'nouveautés'],
    content: `La bulle apprend à envoyer des courriers : un guide pas à pas t’aide à tout brancher depuis l’administration, avec un petit essai pour vérifier que ça part bien.`,
  },
  {
    version: '0.5.11-courriers-notifs',
    topics: ['solocial', 'nouveautés'],
    content: `Ta bulle peut maintenant te prévenir par courrier quand il se passe quelque chose : tout de suite ou en un petit résumé par jour, à toi de choisir, et tu peux t’arrêter en un clic.`,
  },
  {
    version: '0.5.14',
    topics: ['solocial', 'nouveautés'],
    content: `Un peu de rangement et plus de souplesse pour ta bulle : les moteurs et le suivi de consommation trouvent désormais leur place dans l’administration, et les résumés par courrier s’adaptent mieux à ton rythme — jusqu’à une fois par semaine ou par mois.`,
  },
  {
    version: '0.5.16',
    topics: ['solocial', 'nouveautés'],
    content: `Ton fil se met en place plus vite quand tu reviens, et l’administration a un peu plus de place pour respirer.`,
  },
  {
    version: '0.5.18-atelier',
    topics: ['solocial', 'nouveautés'],
    content: `Dans l’atelier, tu peux envoyer une intervention au clavier sans la répéter si tu appuies plusieurs fois avant la réponse.`,
  },
  {
    version: '0.5.18-atelier-sourdine',
    topics: ['solocial', 'nouveautés'],
    content: `Dans l’atelier, l’aperçu tient compte des membres en sourdine et annonce la synthèse si personne ne peut prendre la parole.`,
  },
  {
    version: '0.5.18-categories-sources',
    topics: ['solocial', 'rss'],
    content: `Toutes tes catégories de sources s’affichent dans la liste et dans les exports OPML, avec le bon nombre d’articles non lus.`,
  },
  {
    version: '0.5.18-plafond-sources',
    topics: ['solocial', 'rss'],
    content: `Ta bulle respecte désormais la limite de 150 sources même quand plusieurs ajouts se font en même temps.`,
  },
  {
    version: '0.5.18-articles-pour-toi',
    topics: ['solocial', 'rss'],
    content: `On a rendu la lecture de tes articles « Pour toi » plus fluide quand tu parcours la liste.`,
  },
  {
    version: '0.5.18-apparence-reglages',
    topics: ['solocial', 'nouveautés'],
    content: `Tes choix de thème et de couleurs restent bien à toi d’une session à l’autre, suivent le passage clair/sombre dans les Réglages et t’accompagnent jusque dans l’export de ton compte.`,
  },
  {
    version: '0.5.18-marquer-lu',
    topics: ['solocial', 'rss'],
    content: `On a renforcé « Tout marquer comme lu » pour qu’il respecte toujours la période affichée quand tu cliques.`,
  },
  {
    version: '0.5.18-sessions-temps-reel',
    topics: ['solocial', 'nouveautés'],
    content: `On a consolidé la fermeture des connexions en direct quand tu te déconnectes ou révoques un appareil.`,
  },
  {
    version: '0.5.19-reprise-moteurs',
    topics: ['solocial', 'nouveautés'],
    content: `Quand le test d’un moteur IA en panne réussit, les tâches qui attendaient peuvent reprendre automatiquement.`,
  },
  {
    version: '0.5.19-liens-depart',
    topics: ['solocial', 'nouveautés'],
    content: `Quand tu quittes une bulle, les liens de réinitialisation de mot de passe créés par son hôte cessent de fonctionner.`,
  },
  {
    version: '0.5.19-moteurs-repartition',
    topics: ['solocial', 'nouveautés'],
    content: `On a pris soin des coulisses de tes moteurs pour garder une répartition juste et des réglages toujours fidèles.`,
  },
  {
    version: '0.5.21-ux-clavier',
    topics: ['solocial', 'nouveautés'],
    content: `Quelques retouches de confort au clavier et sur l’interface pour naviguer plus naturellement d’un bouton à l’autre.`,
  },
  {
    version: '0.5.21-rss-enclosure',
    topics: ['solocial', 'rss'],
    content: `On a affiné la lecture des pièces jointes de tes flux pour que les images et les médias trouvent toujours leur juste place.`,
  },
  {
    version: '0.5.21-reprise-cles-partagees',
    topics: ['solocial', 'nouveautés'],
    content: `On a amélioré la remise en route automatique des moteurs IA lorsqu’ils sont partagés ou personnels dans une bulle.`,
  },
  {
    version: '0.5.21-atelier-reprise',
    topics: ['solocial', 'nouveautés'],
    content: `On a affiné le fil des séances dans l’atelier pour que reprendre la parole après une pause garde toujours le bon rythme.`,
  },
  {
    version: '0.5.21-mentions-commentaires',
    topics: ['solocial', 'nouveautés'],
    content: `Quand tu modifies un commentaire pour y appeler un proche, il reçoit désormais bien sa notification.`,
  },
  {
    version: '0.5.21-articles-pagination',
    topics: ['solocial', 'nouveautés'],
    content: `On a peaufiné le défilement de la liste des articles pour éviter les retours en arrière imprévus en bout de page.`,
  },
  {
    version: '0.5.21-moteurs-validation-tarif',
    topics: ['solocial', 'nouveautés'],
    content: `Les réglages de tes moteurs vérifient désormais tous les champs avant d’enregistrer quoi que ce soit, pour ne rien modifier à moitié en cas d’erreur.`,
  },
  {
    version: '0.5.21-proches-lien-mdp',
    topics: ['solocial', 'nouveautés'],
    content: `On a soigné la page Proches pour que les coups de pouce à tes invités s’affichent au bon endroit et restent bien lisibles.`,
  },
  {
    version: '0.5.22-courriers-patience',
    topics: ['solocial', 'nouveautés'],
    content: `Les courriers de ta bulle se montrent plus patients : quand l’envoi coince un moment, ils retentent leur chance un peu plus tard.`,
  },
  {
    version: '0.5.22-courriers-rythme',
    topics: ['solocial', 'nouveautés'],
    content: `On a réaccordé l’horloge de tes résumés par courrier : ceux de la semaine et du mois prennent maintenant tout leur temps avant de repartir.`,
  },
  {
    version: '0.5.22-courriers-parole',
    topics: ['solocial', 'nouveautés'],
    content: `Quand tu dis stop aux courriers de ta bulle, c’est stop : on a veillé à ce que les vieux messages ne reviennent pas sur ta décision.`,
  },
  {
    version: '0.5.23-reglages-vides',
    topics: ['solocial', 'nouveautés'],
    content: `Dans les coulisses, une case laissée vide ne passe plus pour un zéro : les réglages de ta bulle attendent que tu aies vraiment choisi.`,
  },
  {
    version: '0.5.23-trousseau',
    topics: ['solocial', 'nouveautés'],
    content: `Quand tu fais le grand ménage dans les réglages, ta bulle garde maintenant son petit trousseau bien au chaud.`,
  },
  {
    version: '0.5.23-resume',
    topics: ['solocial', 'nouveautés'],
    content: `Quand un article fait le timide, ta bulle ne s’arrête plus à sa première impression : elle saura retenter sa chance un peu plus tard.`,
  },
  {
    version: '0.5.23-contrastes-etat',
    topics: ['solocial', 'nouveautés'],
    content: `Un peu plus de contraste sur les pastilles et les couleurs d’état en mode clair : c’est plus reposant à lire, quel que soit ton thème.`,
  },
  {
    version: '0.5.24-grok',
    topics: ['solocial', 'ia'],
    content: `Une nouvelle voix peut s’inviter dans ta bulle : Grok rejoint la liste des moteurs à brancher dans tes Réglages. Infomaniak, hébergé en Suisse, s’y branche aussi, par son adresse.`,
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

Dans Administration → Moteurs IA, ajoutez jusqu’à 8 moteurs (OpenAI, Claude, Gemini, Mistral, Ollama…). Les membres de votre bulle se répartissent entre eux, ce qui rend les voix encore plus variées — et si un moteur tombe en panne, les autres prennent le relais.`,
  },
  {
    key: 'tip:budget',
    topics: ['astuces', 'ia'],
    content: `Saviez-vous que vous pouvez fixer un plafond de dépense IA par jour et par mois ?

Dans Administration → Budget, indiquez un montant en dollars : une alerte vous prévient à 80 %, et la bulle se met en pause automatiquement au plafond jusqu’à la remise à zéro.`,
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
  {
    key: 'tip:admin-config',
    topics: ['astuces', 'solocial'],
    content: `Saviez-vous que vous pouvez piloter les réglages globaux de votre instance en temps réel ?

Depuis le menu Admin, prévisualisez vos changements en mode brouillon, consultez l’historique pour revenir en arrière en un clic, ou exportez votre configuration.`,
  },
];
