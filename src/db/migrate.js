// Migrations des bases créées par une version précédente. Idempotent : sans effet sur une base à jour.
import { randomTraits, spreadEchoes } from '../services/traits.js';

/** Tables dont les lignes ont un identifiant public (UUID v4) : voir lib/ids.js. */
export const PUBLIC_ID_TABLES = ['posts', 'comments', 'feeds', 'ai_keys', 'personas', 'notifications', 'users'];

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
