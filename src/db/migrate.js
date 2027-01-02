// Migrations des bases créées par une version précédente. Idempotent : sans effet sur une base à jour.
import { randomTraits, spreadEchoes } from '../services/traits.js';
import { vendorOf } from '../llm/pricing.js';

/** Tables dont les lignes ont un identifiant public (UUID v4) : voir lib/ids.js. */
export const PUBLIC_ID_TABLES = ['posts', 'comments', 'feeds', 'ai_keys', 'personas', 'notifications', 'users', 'articles', 'filters', 'invites', 'persona_memories', 'brainstorms'];

/** Recherche plein texte (FTS5) disponible : sinon, la recherche se rabat sur LIKE. */
export let ftsEnabled = false;

const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
const tableExists = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

// Types de notification : la contrainte CHECK ne s'élargit qu'en reconstruisant la table (voir plus bas).
const NOTIFICATIONS_DDL = `CREATE TABLE notifications (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT NOT NULL CHECK (type IN ('like','comment','reply','follow','comment_like','mention','share','join')),
  persona_id  INTEGER REFERENCES personas(id) ON DELETE CASCADE,
  actor_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
  note        TEXT,
  post_id     INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  comment_id  INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  read_at     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  uuid        TEXT
)`;

/** v0.6 : nouveaux types de notification (mention, partage, arrivée d'un proche) et auteur humain. */
function widenNotifications(db) {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notifications'").get()?.sql || '';
  if (sql.includes("'join'")) return;
  const keep = columns(db, 'notifications').filter((c) => ['id', 'user_id', 'type', 'persona_id', 'post_id', 'comment_id', 'read_at', 'created_at', 'uuid'].includes(c)).join(', ');
  db.exec('BEGIN');
  try {
    db.exec(`${NOTIFICATIONS_DDL.replace('CREATE TABLE notifications', 'CREATE TABLE notifications_v6')};
      INSERT INTO notifications_v6 (${keep}) SELECT ${keep} FROM notifications;
      DROP TABLE notifications;
      ALTER TABLE notifications_v6 RENAME TO notifications;
      CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, id DESC);
      CREATE INDEX IF NOT EXISTS notifications_post ON notifications (post_id) WHERE post_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS notifications_comment ON notifications (comment_id) WHERE comment_id IS NOT NULL;`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * v0.6 : la consommation désigne son moteur par son uuid (key_id est réutilisé par SQLite après une suppression)
 * et garde le fournisseur tarifaire résolu. Une ligne d'avant n'est rattachée à un moteur que si c'est vérifiable :
 * le moteur existe, appartient au même compte et a été créé au plus tard le jour de la consommation.
 */
function rebuildUsage(db) {
  if (columns(db, 'ai_usage').includes('key_uuid')) return;
  db.exec('BEGIN');
  try {
    db.exec(`CREATE TABLE ai_usage_v6 (
      user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key_id         INTEGER NOT NULL,
      key_uuid       TEXT NOT NULL DEFAULT '',
      provider       TEXT NOT NULL,
      model          TEXT NOT NULL,
      day            TEXT NOT NULL,
      calls          INTEGER NOT NULL DEFAULT 0,
      input_tokens   INTEGER NOT NULL DEFAULT 0,
      output_tokens  INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, key_id, key_uuid, model, day)
    );
    INSERT INTO ai_usage_v6 (user_id, key_id, key_uuid, provider, model, day, calls, input_tokens, output_tokens)
      SELECT u.user_id, u.key_id,
             COALESCE((SELECT k.uuid FROM ai_keys k WHERE k.id = u.key_id AND k.user_id = u.user_id AND date(k.created_at) <= u.day), ''),
             u.provider, u.model, u.day, u.calls, u.input_tokens, u.output_tokens
      FROM ai_usage u;
    DROP TABLE ai_usage;
    ALTER TABLE ai_usage_v6 RENAME TO ai_usage;`);
    const fix = db.prepare("UPDATE ai_usage SET provider = ? WHERE key_uuid = ? AND provider = 'openai_compatible'");
    for (const k of db.prepare("SELECT uuid, provider, base_url FROM ai_keys WHERE provider = 'openai_compatible'").all()) {
      const vendor = vendorOf(k.provider, k.base_url);
      if (vendor !== k.provider) fix.run(vendor, k.uuid);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * v0.5.18 : une clé sans propriétaire (user_id NULL) appartient à l'instance. v0.5.25 : le fournisseur « xai » (Grok) est admis.
 * SQLite ne sait ni lever un NOT NULL ni élargir un CHECK : la table est reconstruite, clés étrangères suspendues
 * pour que les membres IA gardent leur moteur.
 */
function widenKeys(db) {
  const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ai_keys'").get().sql;
  const owned = db.prepare('PRAGMA table_info(ai_keys)').all().find((c) => c.name === 'user_id').notnull;
  if (!owned && ddl.includes("'xai'")) return;
  const next = ddl
    .replace(/^CREATE TABLE\s+"?ai_keys"?/i, 'CREATE TABLE ai_keys_next')
    .replace(/(\buser_id\s+INTEGER)\s+NOT NULL/i, '$1')
    .replace(/(\bprovider\s+IN\s*\()(?![^)]*'xai')/i, "$1'xai',");
  const cols = columns(db, 'ai_keys').join(', ');
  const fk = db.prepare('PRAGMA foreign_keys').get().foreign_keys;
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(`${next};
      INSERT INTO ai_keys_next (${cols}) SELECT ${cols} FROM ai_keys;
      DROP TABLE ai_keys;
      ALTER TABLE ai_keys_next RENAME TO ai_keys;
      CREATE INDEX IF NOT EXISTS ai_keys_user ON ai_keys (user_id);`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    if (fk) db.exec('PRAGMA foreign_keys = ON');
  }
}

export function migrate(db) {
  const add = (table, column, def) => {
    if (!columns(db, table).includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  };
  widenNotifications(db);

  // v0.2 : personnalités plus marquées, angle des commentaires, plusieurs moteurs IA.
  add('personas', 'archetype', "TEXT NOT NULL DEFAULT ''");
  add('personas', 'worldview', "TEXT NOT NULL DEFAULT ''");
  add('personas', 'agreeableness', 'INTEGER NOT NULL DEFAULT 50');
  add('personas', 'register', "TEXT NOT NULL DEFAULT ''");
  add('personas', 'length_pref', "TEXT NOT NULL DEFAULT ''");
  add('personas', 'ai_key_id', 'INTEGER REFERENCES ai_keys(id) ON DELETE SET NULL');
  add('comments', 'angle', 'TEXT');
  // Ici et pas dans schema.sql : sur une base v0.1, la colonne n'existe qu'après la ligne ci-dessus.
  db.exec('CREATE INDEX IF NOT EXISTS personas_key ON personas (ai_key_id)');
  // v0.3 : chaque membre a son propre niveau d'écho, tiré autour du curseur de son utilisateur.
  if (!columns(db, 'personas').includes('echo_level')) {
    add('personas', 'echo_level', 'INTEGER NOT NULL DEFAULT 70');
    const set = db.prepare('UPDATE personas SET echo_level = ? WHERE id = ?');
    for (const u of db.prepare('SELECT id, echo_level FROM users').all()) {
      const ids = db.prepare('SELECT id FROM personas WHERE user_id = ? ORDER BY id').all(u.id);
      const levels = spreadEchoes(ids.length, u.echo_level);
      ids.forEach((p, i) => set.run(levels[i], p.id));
    }
  }
  // v0.3 : la bulle ne vit que si l'utilisateur est réellement devant son écran.
  add('users', 'active_at', 'TEXT');
  // v0.3 : suivi des coûts, avec un tarif personnalisable par moteur.
  add('ai_keys', 'price_in', 'REAL');
  add('ai_keys', 'price_out', 'REAL');
  widenKeys(db);
  // v0.4 : thème de couleurs choisi par l'utilisateur.
  add('users', 'appearance', 'TEXT');

  // v0.4 : identifiants publics. Les clés entières restent internes ; l'utilisateur ne voit que des UUID v4.
  const UUID_SQL = "lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))";
  // v0.4 : étendu aux membres, aux notifications et aux comptes (plus aucune clé entière dans l'API).
  for (const table of PUBLIC_ID_TABLES) {
    add(table, 'uuid', 'TEXT');
    db.exec(`UPDATE ${table} SET uuid = ${UUID_SQL} WHERE uuid IS NULL`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${table}_uuid ON ${table} (uuid)`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_uuid_fill AFTER INSERT ON ${table} WHEN NEW.uuid IS NULL
             BEGIN UPDATE ${table} SET uuid = ${UUID_SQL} WHERE id = NEW.id; END`);
  }

  // v0.5 : vrai lecteur RSS (lu, enregistré, filtres, texte intégral), lecture conditionnelle des flux.
  add('feeds', 'etag', 'TEXT');
  add('feeds', 'last_modified', 'TEXT');
  add('articles', 'starred_at', 'TEXT');
  add('articles', 'filtered', 'INTEGER NOT NULL DEFAULT 0');
  add('articles', 'full_text', 'TEXT');
  if (!columns(db, 'articles').includes('sort_at')) {
    add('articles', 'sort_at', 'TEXT');
    db.exec("UPDATE articles SET sort_at = COALESCE(MIN(published_at, created_at), created_at)");
  }
  if (!columns(db, 'articles').includes('read_at')) {
    add('articles', 'read_at', 'TEXT');
    // Les articles accumulés avant cette version ne débarquent pas tous en « non lus » : seuls les 3 derniers jours.
    db.exec("UPDATE articles SET read_at = datetime('now') WHERE sort_at < datetime('now', '-3 days')");
  }
  // v0.5 : l'utilisateur gère les membres de sa bulle et peut corriger ce qu'il a écrit.
  add('personas', 'followed', 'INTEGER NOT NULL DEFAULT 1');
  add('personas', 'muted', 'INTEGER NOT NULL DEFAULT 0');
  add('posts', 'edited_at', 'TEXT');
  add('comments', 'edited_at', 'TEXT');
  db.exec(`CREATE INDEX IF NOT EXISTS articles_list ON articles (user_id, sort_at DESC, id DESC);
           CREATE INDEX IF NOT EXISTS articles_unread ON articles (user_id, feed_id) WHERE read_at IS NULL AND filtered = 0;
           CREATE INDEX IF NOT EXISTS articles_starred ON articles (user_id, starred_at) WHERE starred_at IS NOT NULL;
           CREATE INDEX IF NOT EXISTS posts_article ON posts (article_id) WHERE article_id IS NOT NULL;`);
  setupFts(db);

  // v0.6 : bulle partagée. users.bubble_id désigne l'hôte ; toutes les tables de contenu gardent
  // user_id = la bulle, et l'auteur humain d'un post, d'un commentaire ou d'un like est dans author_id.
  add('users', 'bubble_id', 'INTEGER');
  add('users', 'bubble_role', "TEXT NOT NULL DEFAULT 'member'");
  add('users', 'bubble_name', 'TEXT');
  add('users', 'joined_at', 'TEXT');
  add('users', 'present_at', 'TEXT');
  add('users', 'prev_seen_at', 'TEXT');
  // Plafonds de dépense IA et réglages fins de la verbosité.
  add('users', 'verbosity', 'TEXT');
  add('users', 'budget_daily', 'REAL');
  add('users', 'budget_monthly', 'REAL');
  add('users', 'budget_notice', 'TEXT');
  // Photo de profil envoyée par l'utilisateur (nom de fichier UUID dans data/uploads/avatars).
  add('users', 'avatar_file', 'TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_avatar ON users (avatar_file) WHERE avatar_file IS NOT NULL');
  // v0.6 : relations avec les membres IA : réglage « envers moi » et évolution selon la façon dont on leur parle.
  add('users', 'echo_self', 'INTEGER');
  add('users', 'relation_drift', 'INTEGER NOT NULL DEFAULT 1');
  add('users', 'allow_hostile', 'INTEGER NOT NULL DEFAULT 1');
  // v0.7 : résumés IA en cache, médias RSS, posts entre humains, sondages.
  add('articles', 'ai_summary', 'TEXT');
  add('articles', 'media_url', 'TEXT');
  add('articles', 'media_type', 'TEXT');
  add('posts', 'no_ai', 'INTEGER NOT NULL DEFAULT 0');
  add('posts', 'poll_json', 'TEXT');
  add('feeds', 'added_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  add('posts', 'author_id', 'INTEGER REFERENCES users(id) ON DELETE CASCADE');
  add('comments', 'author_id', 'INTEGER REFERENCES users(id) ON DELETE CASCADE');
  add('likes', 'author_id', 'INTEGER REFERENCES users(id) ON DELETE CASCADE');
  // Un compte créé sans bulle est l'hôte de la sienne. Une bulle disparue (hôte supprimé) rend chacun à la sienne.
  db.exec(`CREATE TRIGGER IF NOT EXISTS users_bubble_fill AFTER INSERT ON users WHEN NEW.bubble_id IS NULL
           BEGIN UPDATE users SET bubble_id = NEW.id, joined_at = NEW.created_at WHERE id = NEW.id; END`);
  db.exec(`UPDATE users SET bubble_id = id, joined_at = COALESCE(joined_at, created_at)
           WHERE bubble_id IS NULL OR bubble_id NOT IN (SELECT id FROM users)`);

  if (db.prepare('PRAGMA user_version').get().user_version < 6) {
    db.exec('BEGIN');
    try {
      db.exec(`UPDATE posts SET author_id = user_id WHERE persona_id IS NULL AND author_id IS NULL;
        UPDATE comments SET author_id = user_id WHERE persona_id IS NULL AND author_id IS NULL;
        UPDATE likes SET author_id = user_id WHERE persona_id IS NULL AND author_id IS NULL;
        UPDATE feeds SET added_by = user_id WHERE added_by IS NULL;
        INSERT OR IGNORE INTO persona_follows (persona_id, user_id) SELECT id, user_id FROM personas WHERE follows_user = 1;
        INSERT OR IGNORE INTO persona_unfollows (user_id, persona_id) SELECT user_id, id FROM personas WHERE followed = 0;
        INSERT OR IGNORE INTO article_marks (user_id, article_id, read_set, read_at, starred_at)
          SELECT user_id, id, 1, read_at, starred_at FROM articles WHERE read_at IS NOT NULL OR starred_at IS NOT NULL;
        UPDATE articles SET read_at = CASE WHEN published_at IS NOT NULL AND published_at < datetime(created_at, '-7 days') THEN created_at END;`);
      db.exec('PRAGMA user_version = 6');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  db.exec(`DROP INDEX IF EXISTS likes_unique;
    CREATE UNIQUE INDEX IF NOT EXISTS likes_once ON likes (user_id, IFNULL(post_id, 0), IFNULL(comment_id, 0), IFNULL(persona_id, 0), IFNULL(author_id, 0));
    CREATE INDEX IF NOT EXISTS likes_author ON likes (author_id) WHERE author_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS posts_author ON posts (author_id, created_at) WHERE author_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS comments_author ON comments (author_id) WHERE author_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS notifications_actor ON notifications (actor_id) WHERE actor_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS users_bubble ON users (bubble_id);
    CREATE INDEX IF NOT EXISTS article_marks_article ON article_marks (article_id);
    CREATE INDEX IF NOT EXISTS persona_follows_user ON persona_follows (user_id);
    CREATE INDEX IF NOT EXISTS invites_bubble ON invites (bubble_id);
    CREATE INDEX IF NOT EXISTS posts_created ON posts (user_id, created_at);`);

  if (tableExists(db, 'ai_settings')) {
    db.exec(`INSERT INTO ai_keys (user_id, provider, model, api_key_enc, key_hint, base_url, is_default, status, last_error, last_error_at)
             SELECT user_id, provider, model, api_key_enc, key_hint, base_url, 1,
                    CASE WHEN last_error IS NULL THEN 'ok' ELSE 'error' END, last_error, last_error_at
             FROM ai_settings WHERE user_id NOT IN (SELECT user_id FROM ai_keys)`);
    db.exec('DROP TABLE ai_settings');
  }

  // v0.4.5+ : compte officiel de l'application (@solocial).
  add('personas', 'official', 'INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS official_posts (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key         TEXT NOT NULL,
    posted_at   TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, key)
  )`);

  // v0.5 : mémoire des membres (désactivable par chacun) et « affaire en cours » de chaque membre.
  add('users', 'memory', 'INTEGER NOT NULL DEFAULT 1');
  add('personas', 'life', 'TEXT');
  add('personas', 'life_at', 'TEXT');
  // Dernière annonce officielle que la personne a vue : elle n'est plus épinglée.
  add('users', 'seen_announcement', 'INTEGER');
  // v0.5.11 : chaque membre de la bulle peut créer ses propres bots (jusqu'à 3 pour les non-admins).
  add('personas', 'added_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');

  // v0.5.12 : panneau de configuration d'administration (valeurs dynamiques et journal d'audit).
  db.exec(`CREATE TABLE IF NOT EXISTS app_settings (
    key         TEXT PRIMARY KEY,
    value_json  TEXT NOT NULL,
    updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_by  INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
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
  CREATE INDEX IF NOT EXISTS app_settings_history_id ON app_settings_history (id DESC);`);

  rebuildUsage(db);

  // v0.5.18 : clés IA de l'instance, partageables compte par compte, et administrateur de l'instance.
  // instance : consommation faite sur une clé d'instance ; actor_id : la personne dont l'action a créé le job.
  add('ai_usage', 'instance', 'INTEGER NOT NULL DEFAULT 0');
  add('jobs', 'actor_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  add('users', 'instance_keys', 'INTEGER NOT NULL DEFAULT 1');
  add('users', 'instance_admin', 'INTEGER NOT NULL DEFAULT 0');
  // Il y a toujours un administrateur : à défaut, le plus ancien compte.
  db.exec('UPDATE users SET instance_admin = 1 WHERE id = (SELECT MIN(id) FROM users) AND NOT EXISTS (SELECT 1 FROM users WHERE instance_admin = 1)');
  // « Inscriptions ouvertes : oui / non » devient un choix à trois modes.
  db.exec(`INSERT OR IGNORE INTO app_settings (key, value_json, updated_at, updated_by)
             SELECT 'features.registrationMode', CASE value_json WHEN 'false' THEN '"closed"' ELSE '"open"' END, updated_at, updated_by
             FROM app_settings WHERE key = 'features.allowRegistration';
           DELETE FROM app_settings WHERE key = 'features.allowRegistration';`);

  // v0.5.14 : résumés e-mail hebdomadaire et mensuel (élargit la contrainte CHECK sur mail_prefs.mode).
  const mailPrefsSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'mail_prefs'").get()?.sql || '';
  if (mailPrefsSql && !mailPrefsSql.includes("'monthly'")) {
    db.exec('BEGIN');
    try {
      db.exec(`CREATE TABLE mail_prefs_new (
        user_id         INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        mode            TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'instant', 'daily', 'weekly', 'monthly')),
        confirmed_email TEXT NOT NULL DEFAULT '',
        last_sent_at    TEXT,
        checked_at      TEXT,
        updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO mail_prefs_new (user_id, mode, confirmed_email, last_sent_at, checked_at, updated_at)
        SELECT user_id, mode, confirmed_email, last_sent_at, checked_at, updated_at FROM mail_prefs;
      DROP TABLE mail_prefs;
      ALTER TABLE mail_prefs_new RENAME TO mail_prefs;`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  // Les personas d'avant reçoivent un caractère tiré au sort.
  const bare = db.prepare("SELECT id FROM personas WHERE archetype = ''").all();
  const update = db.prepare('UPDATE personas SET archetype = ?, agreeableness = ?, register = ?, length_pref = ? WHERE id = ?');
  for (const { id } of bare) {
    const t = randomTraits();
    update.run(t.archetype, t.agreeableness, t.register, t.lengthPref, id);
  }
}

/**
 * Index plein texte (sans accents ni casse) sur les articles, les posts et les commentaires.
 * Tables « external content » : le texte n'est pas dupliqué, des déclencheurs tiennent l'index à jour.
 * Un SQLite compilé sans FTS5 laisse simplement la recherche en mode LIKE.
 */
function setupFts(db) {
  const specs = [
    ['articles', ['title', 'summary']],
    ['posts', ['content']],
    ['comments', ['content']],
  ];
  try {
    for (const [table, cols] of specs) {
      const fts = `${table}_fts`;
      const fresh = !tableExists(db, fts);
      const list = cols.join(', ');
      const vals = (prefix) => cols.map((c) => `${prefix}.${c}`).join(', ');
      db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ${fts} USING fts5(${list}, content='${table}', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
        CREATE TRIGGER IF NOT EXISTS ${fts}_ai AFTER INSERT ON ${table} BEGIN
          INSERT INTO ${fts} (rowid, ${list}) VALUES (new.id, ${vals('new')}); END;
        CREATE TRIGGER IF NOT EXISTS ${fts}_ad AFTER DELETE ON ${table} BEGIN
          INSERT INTO ${fts} (${fts}, rowid, ${list}) VALUES ('delete', old.id, ${vals('old')}); END;
        CREATE TRIGGER IF NOT EXISTS ${fts}_au AFTER UPDATE OF ${list} ON ${table} BEGIN
          INSERT INTO ${fts} (${fts}, rowid, ${list}) VALUES ('delete', old.id, ${vals('old')});
          INSERT INTO ${fts} (rowid, ${list}) VALUES (new.id, ${vals('new')}); END;`);
      if (fresh) db.exec(`INSERT INTO ${fts} (${fts}) VALUES ('rebuild')`);
    }
    ftsEnabled = true;
  } catch (err) {
    console.warn(`[base] Recherche plein texte indisponible (${err.message}) : recherche simple à la place.`);
  }
}
