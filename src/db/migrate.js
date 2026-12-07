// Migrations des bases créées par une version précédente. Idempotent : sans effet sur une base à jour.
import { randomTraits } from '../services/traits.js';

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
  // v0.3 : la bulle ne vit que si l'utilisateur est réellement devant son écran.
  add('users', 'active_at', 'TEXT');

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
