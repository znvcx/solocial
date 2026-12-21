import crypto from 'node:crypto';
import { config } from '../config.js';

// v1 (ancien) : clé = SHA-256 du secret, aucun contexte. Gardé pour relire les bases existantes.
const keyV1 = crypto.createHash('sha256').update(`solocial:api-keys:${config.secret}`).digest();
// v2 : clé dérivée par HKDF, et chaque texte chiffré est lié à son contexte (données associées, AAD) :
// copiée vers la ligne d'un autre utilisateur, une clé chiffrée devient indéchiffrable.
const keyV2 = Buffer.from(crypto.hkdfSync('sha256', config.secret, 'solocial', 'api-keys:v2', 32));

const b64 = (x) => x.toString('base64url');

/** Chiffre une chaîne (clé API) en AES-256-GCM, liée à `context`. Format : v2.iv.tag.data (base64url). */
export function encrypt(plain, context) {
  if (!context) throw new Error('Contexte de chiffrement manquant');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyV2, iv);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v2', b64(iv), b64(cipher.getAuthTag()), b64(data)].join('.');
}

export function decrypt(payload, context) {
  const [v, iv, tag, data] = String(payload).split('.');
  if (v !== 'v1' && v !== 'v2') throw new Error('Format de chiffrement inconnu');
  if (v === 'v2' && !context) throw new Error('Contexte de chiffrement manquant');
  const decipher = crypto.createDecipheriv('aes-256-gcm', v === 'v2' ? keyV2 : keyV1, Buffer.from(iv, 'base64url'));
  if (v === 'v2') decipher.setAAD(Buffer.from(String(context), 'utf8'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

export const isLegacyCipher = (payload) => String(payload).startsWith('v1.');

/** Contexte de chiffrement d'une clé API : elle n'est lisible que sur une ligne de son propriétaire (null : l'instance). */
export const apiKeyContext = (userId) => (userId == null ? 'ai_key:instance' : `ai_key:user:${userId}`);

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export function verifyPassword(password, stored) {
  const [algo, salt, hash] = String(stored).split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'base64url'), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(expected, actual);
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
