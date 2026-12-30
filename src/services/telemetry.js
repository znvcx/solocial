// Participation aux statistiques communes : avec l'accord de l'administrateur, et seulement avec lui,
// l'instance envoie une fois par semaine sa version et deux totaux (comptes, comptes actifs) à TELEMETRY_URL.
// Rien ne part tant que la question n'a pas reçu un oui. Un non, ou un retrait, efface l'instance des chiffres.
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { q } from '../db/index.js';
import { config } from '../config.js';

const APP = 'solocial';
const KEY = 'telemetry';
const DAY = 86400_000;
const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

// { enabled, instance, lastSentAt, forget, forgetUntil } ; absent : la question n'a pas encore été posée.
// Hors du schéma des réglages : ni l'export, ni l'import, ni une remise à zéro ne peuvent décider à la place de l'administrateur.
function load() {
  try {
    const s = JSON.parse(q.one('SELECT value_json AS v FROM app_settings WHERE key = ?', KEY)?.v ?? 'null');
    return typeof s?.enabled === 'boolean' ? s : null;
  } catch {
    return null;
  }
}
const save = (s) => q.run('INSERT INTO app_settings (key, value_json) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json', KEY, JSON.stringify(s));

/** Exactement ce qui part, numéro de l'instance à part. */
function figures() {
  const n = q.one("SELECT COUNT(*) AS total, COALESCE(SUM(last_seen_at >= datetime('now', '-30 days')), 0) AS active FROM users");
  return { app: APP, version, comptes: n.total, actifs_30j: n.active };
}

/** Faut-il poser la question à cette personne ? */
export const askTelemetry = (isAdmin) => !!isAdmin && !!config.telemetryUrl && !load();

export function telemetryStatus() {
  const s = load();
  return {
    available: !!config.telemetryUrl,
    enabled: !!s?.enabled,
    lastSentAt: s?.lastSentAt || null,
    url: config.telemetryUrl,
    figures: figures(),
  };
}

export function setTelemetry(enabled) {
  const s = load();
  if (enabled && !s?.enabled) save({ enabled: true, instance: s?.forget || crypto.randomUUID() });
  if (!enabled) {
    const forget = s?.instance || s?.forget;
    save({ enabled: false, ...(forget && { forget, forgetUntil: s.forgetUntil || Date.now() + 30 * DAY }) });
  }
  syncTelemetry();
  return telemetryStatus();
}

async function post(body) {
  const res = await fetch(config.telemetryUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': `${APP}/${version}` },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.ok !== true) throw new Error(`réponse ${res.status}`);
}

async function step() {
  let s = load();
  if (s?.forget) {
    // Au-delà de 30 jours, le serveur central a déjà effacé une instance silencieuse.
    if (Date.now() < s.forgetUntil) await post({ instance: s.forget, retirer: true });
    const cur = load();
    if (cur?.forget === s.forget) save({ enabled: cur.enabled, ...(cur.instance && { instance: cur.instance }) });
    s = load();
  }
  if (!s?.enabled || Date.now() - (Date.parse(s.lastSentAt) || 0) < 7 * DAY) return;
  await post({ instance: s.instance, ...figures() });
  const cur = load();
  // Accord retiré pendant l'envoi : le tour suivant demande l'effacement.
  if (cur?.instance === s.instance) save({ ...cur, lastSentAt: new Date().toISOString() });
}

let running = false;
let again = false;
let warned = false;
/** Envoie ce qui doit l'être. Un échec n'a aucun effet sur l'application : nouvel essai une heure plus tard. */
export async function syncTelemetry() {
  if (!config.telemetryUrl) return;
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      await step();
    } while (again);
    warned = false;
  } catch (err) {
    if (!warned) console.warn(`[statistiques] Envoi impossible pour le moment (${err.cause?.code || err.message}).`);
    warned = true;
  } finally {
    running = false;
  }
}

export function startTelemetry() {
  setTimeout(syncTelemetry, 60_000).unref();
  setInterval(syncTelemetry, 3600_000).unref();
}
