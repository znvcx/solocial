// Migrations des bases créées par une version précédente. Idempotent : sans effet sur une base à jour.
import { randomTraits, spreadEchoes } from '../services/traits.js';

/** Tables dont les lignes ont un identifiant public (UUID v4) : voir lib/ids.js. */
export const PUBLIC_ID_TABLES = ['posts', 'comments', 'feeds', 'ai_keys', 'personas', 'notifications', 'users', 'articles', 'filters'];

/** Recherche plein texte (FTS5) disponible : sinon, la recherche se rabat sur LIKE. */
export let ftsEnabled = false;

const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
const tableExists = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

export function migrate(db) {
  const add = (table, column, def) => {
    if (!columns(db, table).includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  };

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

  if (tableExists(db, 'ai_settings')) {
    db.exec(`INSERT INTO ai_keys (user_id, provider, model, api_key_enc, key_hint, base_url, is_default, status, last_error, last_error_at)
             SELECT user_id, provider, model, api_key_enc, key_hint, base_url, 1,
                    CASE WHEN last_error IS NULL THEN 'ok' ELSE 'error' END, last_error, last_error_at
             FROM ai_settings WHERE user_id NOT IN (SELECT user_id FROM ai_keys)`);
    db.exec('DROP TABLE ai_settings');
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
