-- Solocial : chaque ligne porte un user_id. Une bulle = un utilisateur.

CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY,
  email           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  username        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name    TEXT NOT NULL,
  password_hash   TEXT NOT NULL,
  bio             TEXT NOT NULL DEFAULT '',
  avatar_seed     TEXT NOT NULL,
  language        TEXT NOT NULL DEFAULT 'fr',
  echo_level      INTEGER NOT NULL DEFAULT 70,  -- curseur : -5 = hostile, 0 = débat franc, 100 = fan-club ; centre de la distribution des membres
  activity_level  INTEGER NOT NULL DEFAULT 2,   -- 0 pause, 1 calme, 2 normal, 3 effervescent
  follower_count  INTEGER NOT NULL DEFAULT 0,
  last_seen_at    TEXT,
  active_at       TEXT,
  last_life_at    TEXT,
  appearance      TEXT,                         -- JSON { theme, mode, accent } : couleurs choisies dans les réglages
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Plusieurs moteurs par utilisateur : chaque persona écrit avec l'un d'eux.
CREATE TABLE IF NOT EXISTS ai_keys (
  id             INTEGER PRIMARY KEY,
  uuid           TEXT,              -- identifiant public (UUID v4), rempli par déclencheur
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider       TEXT NOT NULL CHECK (provider IN ('openai','anthropic','gemini','openai_compatible','demo')),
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
  read_at       TEXT,                 -- lu par l'utilisateur
  starred_at    TEXT,                 -- enregistré (favori, à lire plus tard)
  filtered      INTEGER NOT NULL DEFAULT 0, -- écarté par un filtre de mots-clés : ni partagé ni listé
  full_text     TEXT,                 -- JSON : texte intégral extrait (blocs), en cache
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
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, handle)
);

-- persona_id NULL : écrit par l'utilisateur lui-même.
CREATE TABLE IF NOT EXISTS posts (
  id             INTEGER PRIMARY KEY,
  uuid           TEXT,              -- identifiant public (UUID v4), rempli par déclencheur
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_id     INTEGER REFERENCES personas(id) ON DELETE CASCADE,
  article_id     INTEGER REFERENCES articles(id) ON DELETE SET NULL,
  content        TEXT NOT NULL,
  topics         TEXT NOT NULL DEFAULT '[]',
  like_count     INTEGER NOT NULL DEFAULT 0,
  comment_count  INTEGER NOT NULL DEFAULT 0,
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
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((post_id IS NULL) <> (comment_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS likes_unique
  ON likes (user_id, IFNULL(post_id, 0), IFNULL(comment_id, 0), IFNULL(persona_id, 0));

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
  type        TEXT NOT NULL CHECK (type IN ('like','comment','reply','follow','comment_like')),
  persona_id  INTEGER REFERENCES personas(id) ON DELETE CASCADE,
  post_id     INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  comment_id  INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  read_at     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, id DESC);

-- Jetons consommés par jour et par moteur. Pas de clé étrangère sur key_id :
-- l'historique survit à la suppression d'un moteur (provider et model restent pour estimer le coût).
CREATE TABLE IF NOT EXISTS ai_usage (
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_id         INTEGER NOT NULL,
  provider       TEXT NOT NULL,
  model          TEXT NOT NULL,
  day            TEXT NOT NULL,     -- AAAA-MM-JJ (UTC)
  calls          INTEGER NOT NULL DEFAULT 0,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, key_id, model, day)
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
