// Photos de profil envoyées par les utilisateurs. Chaque image est décodée puis réencodée par sharp :
// recadrée en carré, réduite, compressée en WebP et débarrassée de ses métadonnées (EXIF, position GPS…).
// Le fichier prend un nom UUID v4 neuf à chaque envoi : l'URL change, le navigateur peut la garder en cache pour toujours.
//
// Sécurité :
// - seuls JPEG, PNG, WebP, GIF et AVIF passent, reconnus à leurs premiers octets avant tout décodage
//   (pas de SVG, de TIFF ni des autres formats que libvips sait lire : moins de code exposé) ;
// - décodage borné : nombre de pixels, une seule page, délai maximal, deux traitements à la fois ;
// - les photos ne sont servies qu'aux personnes connectées qui partagent une bulle avec leur auteur
//   (voir canSeeAvatar) ; ailleurs, l'avatar génératif s'affiche.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { config } from '../config.js';
import { q } from '../db/index.js';
import { HttpError } from '../lib/util.js';

export const AVATAR_DIR = path.join(config.dataDir, 'uploads', 'avatars');
/** Chemin public, relatif à la racine de l'application (elle peut vivre sous un sous-chemin). */
export const AVATAR_PATH = 'uploads/avatars';
/** Taille maximale du fichier reçu. Le navigateur réduit l'image avant l'envoi : c'est une marge. */
export const AVATAR_MAX_BYTES = 4 * 1024 * 1024;
/** Types MIME acceptés à l'envoi (Content-Type de la requête). */
export const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];
export const FILE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$/;

const SIZE = 256; // côté du carré enregistré, en pixels : assez pour un affichage à 96 px en écran haute densité
const MAX_PIXELS = 36_000_000; // ~ 7 300 × 4 900 : au-delà, refus (protège des « bombes de décompression »)
const MAX_PARALLEL = 2; // traitements simultanés : un afflux d'envois ne doit pas affamer le serveur
const ORPHAN_GRACE_MS = 3600_000; // un fichier non référencé plus vieux que ça est un reste (envoi interrompu…)

fs.mkdirSync(AVATAR_DIR, { recursive: true, mode: 0o750 });
// Pas de cache d'opérations libvips (mémoire rendue aussitôt), un seul fil par image.
sharp.cache(false);
sharp.concurrency(1);

/** URL publique d'une photo de profil (null : l'avatar génératif s'affiche). */
export const avatarUrl = (file) => (file && FILE_RE.test(file) ? `${AVATAR_PATH}/${file}` : null);

/** Format réel d'après les premiers octets du fichier, quel que soit le Content-Type annoncé ; null si inconnu. */
export function sniffFormat(buf) {
  if (buf.length < 12) return null;
  const ascii = (from, to) => buf.toString('latin1', from, to);
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  // AVIF : boîte ISO-BMFF « ftyp » dont la marque principale ou une marque compatible est avif/avis.
  if (ascii(4, 8) === 'ftyp') {
    const size = Math.min(buf.readUInt32BE(0), buf.length, 256);
    for (let i = 8; i + 4 <= size; i += 4) {
      if (i === 12) continue; // champ « minor_version »
      if (['avif', 'avis'].includes(ascii(i, i + 4))) return 'avif';
    }
  }
  return null;
}

// sharp rapporte l'AVIF comme « heif ».
const SHARP_FORMAT = { jpeg: 'jpeg', png: 'png', gif: 'gif', webp: 'webp', avif: 'heif' };

let running = 0;

/** Décode, recadre, compresse : renvoie le WebP à enregistrer. 400 si ce n'est pas une image acceptée. */
export async function compressAvatar(input) {
  if (!Buffer.isBuffer(input) || !input.length) throw new HttpError(400, 'Aucune image reçue.');
  const format = sniffFormat(input);
  if (!format) throw new HttpError(400, 'Image refusée. Formats acceptés : JPEG, PNG, WebP, GIF ou AVIF.');
  if (running >= MAX_PARALLEL) throw new HttpError(503, 'Le serveur traite déjà d’autres images. Réessaie dans un instant.');
  running++;
  try {
    const image = sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'error', pages: 1, sequentialRead: true });
    const meta = await image.metadata();
    // Le décodeur choisi par libvips doit être celui que les premiers octets annonçaient.
    if (meta.format !== SHARP_FORMAT[format]) throw new Error(`format ${meta.format} ≠ ${format}`);
    if (!meta.width || !meta.height || meta.width * meta.height > MAX_PIXELS) throw new Error('dimensions');
    return await image
      .rotate() // applique l'orientation EXIF avant de la jeter avec le reste des métadonnées
      .resize(SIZE, SIZE, { fit: 'cover', position: 'attention' })
      .webp({ quality: 80, effort: 4 })
      .timeout({ seconds: 10 })
      .toBuffer();
  } catch {
    throw new HttpError(400, 'Image illisible ou trop grande. Formats acceptés : JPEG, PNG, WebP, GIF ou AVIF.');
  } finally {
    running--;
  }
}

function unlinkAvatar(file) {
  if (!file || !FILE_RE.test(file)) return;
  fs.rm(path.join(AVATAR_DIR, file), { force: true }, (err) => {
    if (err) console.warn(`[avatars] Suppression impossible de ${file} : ${err.code || err.message}`);
  });
}

/** Remplace la photo de profil de l'utilisateur ; l'ancienne est effacée du disque. */
export async function setAvatar(userId, input) {
  const data = await compressAvatar(input);
  const file = `${crypto.randomUUID()}.webp`;
  await fs.promises.writeFile(path.join(AVATAR_DIR, file), data, { flag: 'wx', mode: 0o640 });
  // Lecture et écriture sans await entre elles : aucun autre envoi ne peut s'intercaler.
  const old = q.one('SELECT avatar_file FROM users WHERE id = ?', userId)?.avatar_file;
  const r = q.run('UPDATE users SET avatar_file = ? WHERE id = ?', file, userId);
  if (!r.changes) {
    // Compte supprimé pendant le traitement : le fichier n'appartient plus à personne.
    unlinkAvatar(file);
    throw new HttpError(404, 'Compte introuvable.');
  }
  unlinkAvatar(old);
  return file;
}

/** Retire la photo de profil : l'avatar génératif reprend sa place. */
export function clearAvatar(userId) {
  const old = q.one('SELECT avatar_file FROM users WHERE id = ?', userId)?.avatar_file;
  q.run('UPDATE users SET avatar_file = NULL WHERE id = ?', userId);
  unlinkAvatar(old);
}

/** Compte supprimé : sa photo part avec lui. */
export const dropAvatarFile = (file) => unlinkAvatar(file);

/**
 * La personne connectée peut-elle voir cette photo ? Oui pour la sienne, pour celles des gens de sa bulle,
 * et pour celles des anciens de sa bulle dont les posts ou commentaires y sont restés.
 */
export function canSeeAvatar(viewer, file) {
  if (!viewer || !FILE_RE.test(file)) return false;
  const bubble = viewer.bubble_id || viewer.id;
  return !!q.one(
    `SELECT 1 FROM users o WHERE o.avatar_file = ? AND (
       o.id = ? OR o.bubble_id = ?
       OR EXISTS (SELECT 1 FROM posts p WHERE p.author_id = o.id AND p.user_id = ?)
       OR EXISTS (SELECT 1 FROM comments c WHERE c.author_id = o.id AND c.user_id = ?))`,
    file,
    viewer.id,
    bubble,
    bubble,
    bubble
  );
}

/** Ménage : fichiers qui ne sont la photo de personne (envoi interrompu, arrêt brutal, dépôt manuel). */
export function sweepAvatars() {
  const used = new Set(q.all('SELECT avatar_file FROM users WHERE avatar_file IS NOT NULL').map((r) => r.avatar_file));
  let removed = 0;
  for (const name of fs.readdirSync(AVATAR_DIR)) {
    if (!FILE_RE.test(name) || used.has(name)) continue;
    const full = path.join(AVATAR_DIR, name);
    try {
      const st = fs.lstatSync(full);
      if (!st.isFile() || Date.now() - st.mtimeMs < ORPHAN_GRACE_MS) continue; // peut-être un envoi en cours
      fs.rmSync(full, { recursive: true, force: true });
      removed++;
    } catch {}
  }
  if (removed) console.log(`[avatars] ${removed} fichier(s) orphelin(s) supprimé(s).`);
}
