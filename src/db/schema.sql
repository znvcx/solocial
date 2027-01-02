-- Solocial : chaque ligne de contenu porte un user_id, celui de la bulle (= l'id de son hôte).
-- Une bulle peut accueillir plusieurs humains (users.bubble_id) : ils partagent sources, membres IA,
-- posts et moteurs de l'hôte ; intérêts, notifications et état de lecture restent à chacun.

CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY,
  email           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  username        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name    TEXT NOT NULL,
  password_hash   TEXT NOT NULL,
  bio             TEXT NOT NULL DEFAULT '',
  avatar_seed     TEXT NOT NULL,
  avatar_file     TEXT,                         -- photo de profil (data/uploads/avatars/<uuid>.webp) ; NULL = avatar génératif
  language        TEXT NOT NULL DEFAULT 'fr',
  echo_level      INTEGER NOT NULL DEFAULT 70,  -- curseur : -5 = hostile, 0 = débat franc, 100 = fan-club ; centre de la distribution des membres
  echo_self       INTEGER,                      -- comment les membres traitent cette personne par défaut ; NULL = selon leur caractère
  relation_drift  INTEGER NOT NULL DEFAULT 1,   -- les relations évoluent selon la façon dont elle leur parle
  allow_hostile   INTEGER NOT NULL DEFAULT 1,   -- (hôte) les membres peuvent devenir hostiles envers les humains de la bulle
  activity_level  INTEGER NOT NULL DEFAULT 2,   -- 0 pause, 1 calme, 2 normal, 3 effervescent
  verbosity       TEXT,                         -- JSON : réglages fins de la verbosité (voir services/verbosity.js)
  budget_daily    REAL,                         -- plafond de dépense IA par jour (UTC), en dollars ; NULL = aucun
  budget_monthly  REAL,                         -- plafond par mois civil (UTC), en dollars ; NULL = aucun
  budget_notice   TEXT,                         -- dernière alerte de budget envoyée (évite de la répéter)
  follower_count  INTEGER NOT NULL DEFAULT 0,
  last_seen_at    TEXT,
  active_at       TEXT,
  last_life_at    TEXT,
  appearance      TEXT,                         -- JSON { theme, mode, accent, colors } : couleurs choisies dans les réglages
  bubble_id       INTEGER,                      -- bulle de l'utilisateur : son propre id s'il en est l'hôte
  bubble_role     TEXT NOT NULL DEFAULT 'member', -- dans la bulle d'un autre : 'admin' (co-hôte) ou 'member'
  bubble_name     TEXT,                         -- nom de la bulle, choisi par son hôte
  joined_at       TEXT,                         -- arrivée dans la bulle actuelle
  present_at      TEXT,                         -- présence réelle de la personne (active_at : celle de sa bulle)
  prev_seen_at    TEXT,                         -- visite précédente, pour le résumé « pendant ton absence »
  instance_admin  INTEGER NOT NULL DEFAULT 0,   -- administre l'instance (configuration, clés d'instance, comptes) ; le premier compte l'est
  instance_keys   INTEGER NOT NULL DEFAULT 1,   -- a le droit d'utiliser les clés IA de l'instance
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Plusieurs moteurs par utilisateur : chaque persona écrit avec l'un d'eux. user_id NULL : clé de l'instance.
CREATE TABLE IF NOT EXISTS ai_keys (
  id             INTEGER PRIMARY KEY,
  uuid           TEXT,              -- identifiant public (UUID v4), rempli par déclencheur
  user_id        INTEGER REFERENCES users(id) ON DELETE CASCADE,
  provider       TEXT NOT NULL CHECK (provider IN ('openai','anthropic','gemini','xai','openai_compatible','demo')),
  model          TEXT NOT NULL,
  label          TEXT,
  api_key_enc    TEXT,              -- AES-256-GCM, jamais renvoyée au client
  key_hint       TEXT,              -- 4 derniers caractères, pour l'affichage
  base_url       TEXT,
  is_default     INTEGER NOT NULL DEFAULT 0,  -- sert aux tâches internes (analyse, casting)
  status         TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','error')),
  last_error     TEXT,
  last_error_at  TEXT,
  price_in       REAL,              -- tarif saisi par l'utilisateur, en dollars par million de jetons (sinon : grille connue)
  price_out      REAL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ai_keys_user ON ai_keys (user_id);

CREATE TABLE IF NOT EXISTS feeds (
  id               INTEGER PRIMARY KEY,
  uuid           TEXT,              -- identifiant public (UUID v4), rempli par déclencheur
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url              TEXT NOT NULL,
  title            TEXT,
  site_url         TEXT,
  category         TEXT NOT NULL DEFAULT 'Divers',
  active           INTEGER NOT NULL DEFAULT 1,
  last_fetched_at  TEXT,
  last_error       TEXT,
  etag             TEXT,              -- en-têtes de cache du serveur : la lecture suivante est conditionnelle
  last_modified    TEXT,
  added_by         INTEGER REFERENCES users(id) ON DELETE SET NULL, -- qui l'a ajoutée à la bulle
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, url)
);

CREATE TABLE IF NOT EXISTS articles (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  feed_id       INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
  guid          TEXT NOT NULL,
  title         TEXT NOT NULL,
  link          TEXT,
  summary       TEXT,
  image_url     TEXT,
  published_at  TEXT,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','posted','skipped')),
  sort_at       TEXT,                 -- date de tri : publication, ramenée à l'arrivée si elle est dans le futur
  read_at       TEXT,                 -- lu d'office (vieil article d'une source qu'on vient d'ajouter) ; sinon voir article_marks
  starred_at    TEXT,                 -- ancien état d'enregistrement, repris dans article_marks
  filtered      INTEGER NOT NULL DEFAULT 0, -- écarté par un filtre de mots-clés : ni partagé ni listé
  full_text     TEXT,                 -- JSON : texte intégral extrait (blocs), en cache
  ai_summary    TEXT,                 -- résumé IA en cache pour la bulle (économie de jetons)
  media_url     TEXT,                 -- URL audio/vidéo (enclosure RSS)
  media_type    TEXT,                 -- type MIME du média
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (feed_id, guid)
);

CREATE TABLE IF NOT EXISTS personas (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  handle        TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  avatar_seed   TEXT NOT NULL,
  bio           TEXT NOT NULL DEFAULT '',
  tone          TEXT NOT NULL DEFAULT '',     -- ex : "chaleureux, un peu taquin"
  style         TEXT NOT NULL DEFAULT '',     -- ex : "phrases courtes, émojis rares"
  stance        TEXT NOT NULL DEFAULT 'fan' CHECK (stance IN ('fan','curieux','taquin','expert')),
  interests     TEXT NOT NULL DEFAULT '[]',   -- JSON
  activity      INTEGER NOT NULL DEFAULT 3,   -- 1..5
  followers     INTEGER NOT NULL DEFAULT 0,
  follows_user  INTEGER NOT NULL DEFAULT 0,   -- ce persona est abonné à l'utilisateur
  archetype     TEXT NOT NULL DEFAULT '',     -- ex : "sceptique qui réclame des sources"
  worldview     TEXT NOT NULL DEFAULT '',     -- convictions, ce qui l'agace
  agreeableness INTEGER NOT NULL DEFAULT 50,  -- 0 = contredit presque toujours, 100 = approuve presque toujours
  echo_level    INTEGER NOT NULL DEFAULT 70,  -- niveau d'écho propre au membre : -5 hostile, 100 fan ; tiré autour du curseur de l'utilisateur
  register      TEXT NOT NULL DEFAULT '',     -- familier, soutenu, SMS…
  length_pref   TEXT NOT NULL DEFAULT '',
  ai_key_id     INTEGER REFERENCES ai_keys(id) ON DELETE SET NULL,
  followed      INTEGER NOT NULL DEFAULT 1,   -- suivi par l'utilisateur : ses posts arrivent dans le fil
  muted         INTEGER NOT NULL DEFAULT 0,   -- en sourdine : ne publie, ne commente et ne like plus
  official      INTEGER NOT NULL DEFAULT 0,   -- 1 = compte officiel de l'application (@solocial)
  added_by      INTEGER REFERENCES users(id) ON DELETE SET NULL, -- humain qui l'a créé (NULL = casting auto)
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, handle)
);

-- persona_id NULL : écrit par un humain de la bulle (author_id).
CREATE TABLE IF NOT EXISTS posts (
  id             INTEGER PRIMARY KEY,
  uuid           TEXT,              -- identifiant public (UUID v4), rempli par déclencheur
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_id     INTEGER REFERENCES personas(id) ON DELETE CASCADE,
  author_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,
  article_id     INTEGER REFERENCES articles(id) ON DELETE SET NULL,
  content        TEXT NOT NULL,
  topics         TEXT NOT NULL DEFAULT '[]',
  like_count     INTEGER NOT NULL DEFAULT 0,
  comment_count  INTEGER NOT NULL DEFAULT 0,
  no_ai          INTEGER NOT NULL DEFAULT 0, -- 1 = entre humains uniquement (aucune réaction IA)
  poll_json      TEXT,              -- JSON { options: [...] } si sondage attaché
  edited_at      TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS posts_feed ON posts (user_id, id DESC);

CREATE TABLE IF NOT EXISTS comments (
  id          INTEGER PRIMARY KEY,
  uuid           TEXT,              -- identifiant public (UUID v4), rempli par déclencheur
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id     INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  parent_id   INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  persona_id  INTEGER REFERENCES personas(id) ON DELETE CASCADE,
  author_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,
  content     TEXT NOT NULL,
  angle       TEXT,                 -- angle choisi pour un commentaire de persona
  like_count  INTEGER NOT NULL DEFAULT 0,
  edited_at   TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS comments_post ON comments (post_id, id);

CREATE TABLE IF NOT EXISTS likes (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id     INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  comment_id  INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  persona_id  INTEGER REFERENCES personas(id) ON DELETE CASCADE,
  author_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,  -- like d'un humain
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((post_id IS NULL) <> (comment_id IS NULL))
);
-- Index d'unicité (un like par auteur) : créé par migrate.js, qui connaît la colonne author_id.

-- Filtres de mots-clés : « mute » écarte les articles qui contiennent le terme,
-- « only » ne garde que ceux qui en contiennent au moins un. feed_id NULL : toutes les sources.
CREATE TABLE IF NOT EXISTS filters (
  id          INTEGER PRIMARY KEY,
  uuid        TEXT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  feed_id     INTEGER REFERENCES feeds(id) ON DELETE CASCADE,
  term        TEXT NOT NULL,
  mode        TEXT NOT NULL DEFAULT 'mute' CHECK (mode IN ('mute','only')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS filters_user ON filters (user_id);

CREATE TABLE IF NOT EXISTS interests (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic       TEXT NOT NULL,
  weight      REAL NOT NULL DEFAULT 0,
  mentions    INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, topic)
);

CREATE TABLE IF NOT EXISTS notifications (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT NOT NULL CHECK (type IN ('like','comment','reply','follow','comment_like','mention','share','join')),
  persona_id  INTEGER REFERENCES personas(id) ON DELETE CASCADE,
  actor_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,  -- un humain de la bulle (sinon : persona_id)
  note        TEXT,                                            -- mot joint à un partage
  post_id     INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  comment_id  INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  read_at     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, id DESC);

-- Jetons consommés par jour et par moteur. Pas de clé étrangère sur key_id :
-- l'historique survit à la suppression d'un moteur (provider et model restent pour estimer le coût).
-- key_id peut être réutilisé par SQLite après une suppression : le moteur est identifié par key_uuid
-- ('' = ligne d'avant, dont le moteur n'a pas pu être retrouvé avec certitude).
-- provider : le fournisseur tarifaire résolu (un moteur compatible OpenAI est rangé sous son vrai fournisseur).
CREATE TABLE IF NOT EXISTS ai_usage (
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_id         INTEGER NOT NULL,
  key_uuid       TEXT NOT NULL DEFAULT '',
  provider       TEXT NOT NULL,
  model          TEXT NOT NULL,
  day            TEXT NOT NULL,     -- AAAA-MM-JJ (UTC)
  calls          INTEGER NOT NULL DEFAULT 0,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, key_id, key_uuid, model, day)
);

-- File de travail différée : c'est elle qui étale les réactions dans le temps.
CREATE TABLE IF NOT EXISTS jobs (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  payload     TEXT NOT NULL DEFAULT '{}',
  run_at      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS jobs_due ON jobs (status, run_at);
-- pendingCount() est appelé à chaque battement de vie : sans cet index, il parcourt toute la file.
CREATE INDEX IF NOT EXISTS jobs_user_type ON jobs (user_id, type, status);

-- Index des clés étrangères : servent aux sous-requêtes "dernier passage d'un membre", "liké par moi",
-- et évitent un parcours complet de table à chaque suppression en cascade (post, commentaire, membre).
CREATE INDEX IF NOT EXISTS posts_persona ON posts (persona_id, created_at);
CREATE INDEX IF NOT EXISTS comments_persona ON comments (persona_id, created_at);
CREATE INDEX IF NOT EXISTS comments_user ON comments (user_id, created_at);
CREATE INDEX IF NOT EXISTS likes_post ON likes (post_id) WHERE post_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS likes_comment ON likes (comment_id) WHERE comment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_post ON notifications (post_id) WHERE post_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_comment ON notifications (comment_id) WHERE comment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS articles_user_status ON articles (user_id, status);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions (expires_at);

-- ---------------------------------------------------------------- bulle partagée

-- Liens d'invitation : seul le haché du jeton est gardé, le lien n'est montré qu'une fois.
CREATE TABLE IF NOT EXISTS invites (
  id          INTEGER PRIMARY KEY,
  uuid        TEXT,
  bubble_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  token_hash  TEXT NOT NULL UNIQUE,
  role        TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member','admin')),
  note        TEXT,
  max_uses    INTEGER NOT NULL DEFAULT 1,
  uses        INTEGER NOT NULL DEFAULT 0,
  expires_at  TEXT NOT NULL,
  revoked_at  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- État de lecture propre à chaque humain. read_set = 1 : l'état « lu » a été choisi (read_at NULL = non lu).
CREATE TABLE IF NOT EXISTS article_marks (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  article_id  INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  read_set    INTEGER NOT NULL DEFAULT 0,
  read_at     TEXT,
  starred_at  TEXT,
  PRIMARY KEY (user_id, article_id)
);

-- Les membres IA qui suivent chaque humain, et ceux que chaque humain ne suit plus.
CREATE TABLE IF NOT EXISTS persona_follows (
  persona_id  INTEGER NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (persona_id, user_id)
);
CREATE TABLE IF NOT EXISTS persona_unfollows (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_id  INTEGER NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, persona_id)
);

-- Relation de chaque humain avec chaque membre IA. echo : choix fixe de la personne (NULL = la relation vit) ;
-- mood : ce que le membre a retenu de vos échanges, en points d'écho (-100 rancune … 100 affection), qui s'estompe avec le temps.
CREATE TABLE IF NOT EXISTS persona_relations (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_id  INTEGER NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
  echo        INTEGER,
  mood        REAL NOT NULL DEFAULT 0,
  mood_at     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, persona_id)
);
CREATE INDEX IF NOT EXISTS persona_relations_persona ON persona_relations (persona_id);

-- « Moins de ce genre » : le post quitte le fil de cette personne seulement.
CREATE TABLE IF NOT EXISTS post_hides (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id     INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, post_id)
);

-- Posts enregistrés pour plus tard (par personne, 0 jeton).
CREATE TABLE IF NOT EXISTS post_bookmarks (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id     INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, post_id)
);
CREATE INDEX IF NOT EXISTS post_bookmarks_post ON post_bookmarks (post_id);

-- Votes de sondages (humains et personas).
CREATE TABLE IF NOT EXISTS poll_votes (
  id            INTEGER PRIMARY KEY,
  post_id       INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id       INTEGER REFERENCES users(id) ON DELETE CASCADE,
  persona_id    INTEGER REFERENCES personas(id) ON DELETE CASCADE,
  option_index  INTEGER NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS poll_votes_once ON poll_votes (post_id, IFNULL(user_id, 0), IFNULL(persona_id, 0));

-- Réactions émojis rapides sur les posts et commentaires.
CREATE TABLE IF NOT EXISTS reactions (
  id          INTEGER PRIMARY KEY,
  bubble_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id     INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  comment_id  INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id) ON DELETE CASCADE,
  persona_id  INTEGER REFERENCES personas(id) ON DELETE CASCADE,
  emoji       TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((post_id IS NULL) <> (comment_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS reactions_once ON reactions (IFNULL(post_id, 0), IFNULL(comment_id, 0), IFNULL(user_id, 0), IFNULL(persona_id, 0), emoji);
CREATE INDEX IF NOT EXISTS reactions_post ON reactions (post_id) WHERE post_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS reactions_comment ON reactions (comment_id) WHERE comment_id IS NOT NULL;

-- Liens de réinitialisation de mot de passe générés par l'hôte pour ses proches.
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  expires_at  TEXT NOT NULL,
  used_at     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Annonces et astuces déjà publiées par le compte officiel dans chaque bulle.
CREATE TABLE IF NOT EXISTS official_posts (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  posted_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, key)
);

-- ---------------------------------------------------------------- mémoire, liens entre membres, atelier

-- Ce qu'un membre IA a retenu d'une personne. Propre à la paire ; effacé avec le message d'où il vient.
CREATE TABLE IF NOT EXISTS persona_memories (
  id              INTEGER PRIMARY KEY,
  uuid            TEXT,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_id      INTEGER NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
  fact            TEXT NOT NULL,
  post_id         INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  comment_id      INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  followed_up_at  TEXT,              -- le membre est déjà revenu dessus
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS persona_memories_pair ON persona_memories (user_id, persona_id, id DESC);
CREATE INDEX IF NOT EXISTS persona_memories_persona ON persona_memories (persona_id);
CREATE INDEX IF NOT EXISTS persona_memories_post ON persona_memories (post_id) WHERE post_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS persona_memories_comment ON persona_memories (comment_id) WHERE comment_id IS NOT NULL;

-- Liens entre deux membres IA (a_id < b_id) : -100 rivaux … 100 complices.
CREATE TABLE IF NOT EXISTS persona_links (
  a_id        INTEGER NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
  b_id        INTEGER NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
  affinity    INTEGER NOT NULL DEFAULT 0,
  note        TEXT,                  -- le dernier sujet qui les a rapprochés ou opposés
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (a_id, b_id)
);
CREATE INDEX IF NOT EXISTS persona_links_b ON persona_links (b_id);

-- Atelier : un sujet soumis par une personne, débattu par quelques membres. Visible d'elle seule.
CREATE TABLE IF NOT EXISTS brainstorms (
  id          INTEGER PRIMARY KEY,
  uuid        TEXT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,  -- la bulle
  author_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  format      TEXT NOT NULL,
  topic       TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','stopped')),
  round       INTEGER NOT NULL DEFAULT 1,
  rounds      INTEGER NOT NULL,
  synthesis   TEXT,                  -- JSON { verdict, sections: [{ title, items }] }
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS brainstorms_author ON brainstorms (author_id, id DESC);

CREATE TABLE IF NOT EXISTS brainstorm_seats (
  brainstorm_id  INTEGER NOT NULL REFERENCES brainstorms(id) ON DELETE CASCADE,
  persona_id     INTEGER NOT NULL REFERENCES personas(id) ON DELETE CASCADE,
  role           TEXT NOT NULL,
  seat           INTEGER NOT NULL,
  PRIMARY KEY (brainstorm_id, persona_id)
);
CREATE INDEX IF NOT EXISTS brainstorm_seats_persona ON brainstorm_seats (persona_id);

-- persona_id NULL et human = 0 : le membre a quitté la bulle depuis.
CREATE TABLE IF NOT EXISTS brainstorm_turns (
  id             INTEGER PRIMARY KEY,
  brainstorm_id  INTEGER NOT NULL REFERENCES brainstorms(id) ON DELETE CASCADE,
  persona_id     INTEGER REFERENCES personas(id) ON DELETE SET NULL,
  human          INTEGER NOT NULL DEFAULT 0,
  name           TEXT NOT NULL,
  role           TEXT,
  content        TEXT NOT NULL,
  round          INTEGER NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS brainstorm_turns_session ON brainstorm_turns (brainstorm_id, id);
CREATE INDEX IF NOT EXISTS brainstorm_turns_persona ON brainstorm_turns (persona_id) WHERE persona_id IS NOT NULL;

-- ---------------------------------------------------------------- configuration d'administration

-- Paramètres dynamiques de l'application (surcharges des valeurs par défaut du schéma centralisé).
CREATE TABLE IF NOT EXISTS app_settings (
  key         TEXT PRIMARY KEY,
  value_json  TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL
);

-- Historique (audit) des modifications de configuration, permettant le retour arrière rapide.
CREATE TABLE IF NOT EXISTS app_settings_history (
  id             INTEGER PRIMARY KEY,
  version        INTEGER NOT NULL,
  action         TEXT NOT NULL CHECK (action IN ('update','reset','import','rollback')),
  note           TEXT,
  diff_json      TEXT NOT NULL DEFAULT '[]',
  snapshot_json  TEXT NOT NULL DEFAULT '{}',
  actor_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name     TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS app_settings_history_id ON app_settings_history (id DESC);

-- Notifications par e-mail : le choix de chaque personne (désactivé par défaut), puis la file des messages à envoyer.
-- confirmed_email : l'adresse dont la personne a confirmé la propriété par un lien reçu ; si elle change, plus rien ne part.
CREATE TABLE IF NOT EXISTS mail_prefs (
  user_id         INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mode            TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'instant', 'daily', 'weekly', 'monthly')),
  confirmed_email TEXT NOT NULL DEFAULT '',
  last_sent_at    TEXT,
  checked_at      TEXT,
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS mail_outbox (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  link        TEXT NOT NULL DEFAULT '',
  tries       INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT,
  sent_at     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, key)
);
CREATE INDEX IF NOT EXISTS mail_outbox_pending ON mail_outbox (user_id) WHERE sent_at IS NULL;
