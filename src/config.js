import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = path.resolve(import.meta.dirname, '..');
const dataDir = path.resolve(root, process.env.DATA_DIR || 'data');
fs.mkdirSync(dataDir, { recursive: true });

function loadSecret() {
  if (process.env.APP_SECRET) return process.env.APP_SECRET;
  const file = path.join(dataDir, '.secret');
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    console.log(`[config] Secret de chiffrement généré dans ${file}`);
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
  secureCookies: process.env.SECURE_COOKIES === 'true',
  allowRegistration: process.env.ALLOW_REGISTRATION !== 'false',
  allowPrivateUrls: process.env.ALLOW_PRIVATE_URLS === 'true',
  feedIntervalMin: int(process.env.FEED_INTERVAL_MIN, 15),
  // Minutes sans signe de présence (onglet visible + interaction) avant que la bulle ne s'endorme.
  idleMinutes: int(process.env.IDLE_MINUTES, 5),
  maxPostsPerFetch: int(process.env.MAX_POSTS_PER_FETCH, 4),
};
