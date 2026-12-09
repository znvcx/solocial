// Photos de profil envoyées par les utilisateurs. Chaque image est décodée puis réencodée par sharp :
// recadrée en carré, réduite, compressée en WebP et débarrassée de ses métadonnées (EXIF, position GPS…).
// Le fichier prend un nom UUID v4 neuf à chaque envoi : l'URL change, le navigateur peut la garder en cache pour toujours.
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
const SIZE = 256; // côté du carré enregistré, en pixels : assez pour un affichage à 96 px en écran haute densité
const FILE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$/;
const FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif']);

fs.mkdirSync(AVATAR_DIR, { recursive: true });

/** URL publique d'une photo de profil (null : l'avatar génératif s'affiche). */
export const avatarUrl = (file) => (file && FILE_RE.test(file) ? `${AVATAR_PATH}/${file}` : null);

function unlinkAvatar(file) {
  if (!file || !FILE_RE.test(file)) return;
  fs.rm(path.join(AVATAR_DIR, file), { force: true }, (err) => {
    if (err) console.warn(`[avatars] Suppression impossible de ${file} : ${err.code || err.message}`);
  });
}

/** Décode, recadre, compresse : renvoie le WebP à enregistrer. 400 si ce n'est pas une image lisible. */
export async function compressAvatar(input) {
  if (!Buffer.isBuffer(input) || !input.length) throw new HttpError(400, 'Aucune image reçue.');
  let image;
  try {
    // limitInputPixels : refuse les « bombes de décompression » (petit fichier, image gigantesque).
    image = sharp(input, { limitInputPixels: 50_000_000, failOn: 'error' });
    const meta = await image.metadata();
    if (!FORMATS.has(meta.format)) throw new Error(`format ${meta.format}`);
    return await image
      .rotate() // applique l'orientation EXIF avant de la jeter avec le reste des métadonnées
      .resize(SIZE, SIZE, { fit: 'cover', position: 'attention' })
      .webp({ quality: 80, effort: 5 })
      .toBuffer();
  } catch {
    throw new HttpError(400, 'Image illisible. Formats acceptés : JPEG, PNG, WebP, GIF ou AVIF.');
  }
}

/** Remplace la photo de profil de l'utilisateur ; l'ancienne est effacée du disque. */
export async function setAvatar(userId, input) {
  const data = await compressAvatar(input);
  const file = `${crypto.randomUUID()}.webp`;
  await fs.promises.writeFile(path.join(AVATAR_DIR, file), data, { flag: 'wx', mode: 0o640 });
  const old = q.one('SELECT avatar_file FROM users WHERE id = ?', userId)?.avatar_file;
  q.run('UPDATE users SET avatar_file = ? WHERE id = ?', file, userId);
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
