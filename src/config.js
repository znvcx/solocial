import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = path.resolve(import.meta.dirname, '..');
const dataDir = path.resolve(root, process.env.DATA_DIR || 'data');
fs.mkdirSync(dataDir, { recursive: true });

/**
 * Secret qui chiffre les clés API. Il vit à part de la base : une copie du dossier de données
 * (sauvegarde, synchro, disque partagé) ne doit pas livrer à la fois les clés chiffrées et de quoi les lire.
 * Ordre : APP_SECRET, puis le fichier SECRET_FILE (par défaut .secret à la racine), généré au besoin.
 */
function loadSecret() {
  if (process.env.APP_SECRET) {
    if (process.env.APP_SECRET.length < 32) console.warn('[config] APP_SECRET est court : utilise au moins 32 caractères aléatoires (openssl rand -hex 32).');
    return process.env.APP_SECRET;
  }
  const file = path.resolve(root, process.env.SECRET_FILE || '.secret');
  const legacy = path.join(dataDir, '.secret');
  // Versions précédentes : le secret était rangé dans le dossier de données. On le sort de là.
  if (!fs.existsSync(file) && fs.existsSync(legacy) && legacy !== file) {
    try {
      fs.copyFileSync(legacy, file, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(file, 0o600);
      fs.rmSync(legacy);
      console.log(`[config] Secret de chiffrement déplacé de ${legacy} vers ${file}`);
    } catch (err) {
      console.warn(`[config] Secret laissé dans ${legacy} (déplacement impossible : ${err.code || err.message}). Définis APP_SECRET ou SECRET_FILE hors du dossier de données.`);
      return fs.readFileSync(legacy, 'utf8').trim();
    }
  }
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
    console.log(`[config] Secret de chiffrement généré dans ${file}. Sauvegarde-le à part de la base.`);
  }
  return fs.readFileSync(file, 'utf8').trim();
}

const int = (v, d) => (Number.isFinite(Number.parseInt(v, 10)) ? Number.parseInt(v, 10) : d);

export const config = {
  root,
  dataDir,
  publicDir: path.join(root, 'public'),
  dbPath: path.join(dataDir, 'solocial.db'),
  host: process.env.HOST || '127.0.0.1',
  port: int(process.env.PORT, 3000),
  secret: loadSecret(),
  secureCookies: ['true', '1', 'yes'].includes(String(process.env.SECURE_COOKIES).toLowerCase()),
  allowRegistration: !['false', '0', 'no'].includes(String(process.env.ALLOW_REGISTRATION).toLowerCase()),
  allowPrivateUrls: process.env.ALLOW_PRIVATE_URLS === 'true',
  // Catalogue public d'où viennent les tarifs des modèles (vide : jamais appelé, la grille intégrée sert seule).
  pricesUrl: process.env.PRICES_URL ?? 'https://openrouter.ai/api/v1/models',
  // Mailgun : vide = adresses officielles selon la région choisie dans l'administration (la variable ne sert qu'aux tests).
  mailgunBase: (process.env.MAILGUN_BASE_URL || '').replace(/\/+$/, ''),
  // Statistiques communes (instances et comptes), envoyées seulement si l'administrateur dit oui. Vide : la question n'est pas posée.
  telemetryUrl: process.env.TELEMETRY_URL ?? 'https://ping.zrx.one/',
  feedIntervalMin: int(process.env.FEED_INTERVAL_MIN, 15),
  // Chemin public de l'application derrière le proxy (ex. /solocial). Sert à limiter le cookie de session.
  basePath: '/' + (process.env.BASE_PATH || '').replace(/^\/+|\/+$/g, ''),
  publicOrigin: process.env.PUBLIC_ORIGIN?.trim() || '',
  // Minutes sans signe de présence (onglet visible + interaction) avant que la bulle ne s'endorme.
  idleMinutes: int(process.env.IDLE_MINUTES, 5),
  maxPostsPerFetch: int(process.env.MAX_POSTS_PER_FETCH, 4),
};
