// Les clés entières restent internes (jointures, file de jobs). Tout ce que voit l'utilisateur
// (URLs, API, DOM, événements temps réel) passe par la colonne uuid.
import { q } from '../db/index.js';
import { PUBLIC_ID_TABLES } from '../db/migrate.js';
import { HttpError } from './util.js';

const TABLES = new Set(PUBLIC_ID_TABLES);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);

/** UUID public d'une ligne, depuis sa clé interne (null si absente). */
export function uuidOf(table, id) {
  if (!TABLES.has(table) || id == null) return null;
  return q.one(`SELECT uuid FROM ${table} WHERE id = ?`, id)?.uuid ?? null;
}

/** Clé interne depuis un UUID public ; 400 si le format est invalide, null si inconnu. */
export function idOf(table, uuid) {
  if (!TABLES.has(table)) throw new Error(`Table inconnue : ${table}`);
  if (!isUuid(uuid)) throw new HttpError(400, 'Identifiant invalide.');
  return q.one(`SELECT id FROM ${table} WHERE uuid = ?`, String(uuid).toLowerCase())?.id ?? null;
}
