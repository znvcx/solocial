// Sauvegarde cohérente de la base, prise sans arrêter le serveur : npm run backup [-- chemin/fichier.db]
// Le secret de chiffrement n'y est volontairement PAS : il se sauvegarde à part (gestionnaire de mots de passe…),
// pour qu'une copie de la base perdue ou volée ne livre pas les clés API en clair.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(import.meta.dirname, '..');
const dbPath = path.join(path.resolve(root, process.env.DATA_DIR || 'data'), 'solocial.db');
if (!fs.existsSync(dbPath)) {
  console.error(`Aucune base trouvée : ${dbPath}`);
  process.exit(1);
}

const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const out = path.resolve(process.argv[2] || path.join(root, 'backups', `solocial-${stamp}.db`));
if (fs.existsSync(out)) {
  console.error(`Le fichier existe déjà : ${out}`);
  process.exit(1);
}
fs.mkdirSync(path.dirname(out), { recursive: true });

const db = new DatabaseSync(dbPath, { readOnly: true });
db.exec('PRAGMA busy_timeout = 5000');
// VACUUM INTO écrit une copie compacte et cohérente, même pendant que le serveur écrit (mode WAL).
db.prepare('VACUUM INTO ?').run(out);
db.close();
fs.chmodSync(out, 0o600);

console.log(`Base sauvegardée dans ${out}`);
console.log(`Les photos de profil ne sont pas dans la base : copie aussi ${path.join(path.dirname(dbPath), 'uploads')} si tu veux les garder.`);
console.log('Le secret de chiffrement (APP_SECRET ou le fichier .secret) n’est pas inclus : garde-le à part.');
console.log('Pour restaurer : serveur arrêté, copie ce fichier en data/solocial.db (supprime -wal et -shm), remets le même secret.');
