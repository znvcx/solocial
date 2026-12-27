// Notifications par e-mail : file d'envoi, choix de chaque personne, résumés (quotidien, hebdomadaire, mensuel), confirmation de l'adresse
// et désinscription en un clic.
// Module autonome, repris à l'identique dans chaque « Finder » : il ne dépend que de ./mail.js (envoi et réglages),
// de la base (tables mail_prefs et mail_outbox, dans schema.sql), de config.secret, de HttpError et de rateLimit.
//
// Principes :
//  - désactivé par défaut : personne ne reçoit rien sans l'avoir demandé ;
//  - double confirmation : activer demande de cliquer un lien reçu à l'adresse du compte, sinon n'importe qui
//    pourrait faire écrire à l'adresse d'un tiers ;
//  - chaque message porte un lien de désinscription ;
//  - aucun échec d'envoi ne remonte à l'application : l'alerte reste dans l'application, l'e-mail est réessayé.
import crypto from 'node:crypto';
import { Router } from 'express';
import { q } from '../db/index.js';
import { config } from '../config.js';
import { HttpError } from '../lib/util.js';
import { rateLimit } from '../lib/auth.js';
import { mailEnabled, mailSettings, sendMail } from './mail.js';

export const MAIL_MODES = ['off', 'instant', 'daily', 'weekly', 'monthly'];
const HOUR = 3_600_000;
const INSTANT_GAP_MS = 5 * 60_000; // des alertes proches partent ensemble, dans un seul message
const DIGEST_MARGIN_MS = 4 * HOUR; // un résumé peut partir un peu avant son échéance, pour ne pas glisser d'une fois sur l'autre
const MAX_TRIES = 5;
const PER_RUN = 40; // messages au plus par passage
// Attente après un échec : sans elle, une panne de quelques minutes épuisait tous les essais (un par passage).
const RETRY_DELAYS_MS = [5, 15, 60, 60].map((minutes) => minutes * 60_000);
const retries = new Map(); // user_id → { failures, until } ; en mémoire, un redémarrage réessaie tout de suite
const nowIso = () => new Date().toISOString();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Vrai si l'instance peut envoyer des notifications : Mailgun prêt, interrupteur actif et adresse publique connue. */
export const mailAvailable = () => mailEnabled() && !!mailSettings().publicUrl;

// ---------------------------------------------------------------- jetons (confirmation, désinscription)

const sign = (purpose, ...parts) => crypto.createHmac('sha256', config.secret).update([purpose, ...parts].join(':')).digest('base64url').slice(0, 32);
const check = (given, expected) => {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const lower = (s) => String(s || '').trim().toLowerCase();
const CONFIRM_TTL_MS = 48 * HOUR;
/** Change à chaque choix enregistré (dont la désinscription) : un lien de confirmation antérieur ne peut plus rien activer. */
const prefsStamp = (userId) => Date.parse(q.one('SELECT updated_at FROM mail_prefs WHERE user_id = ?', userId)?.updated_at) || 0;
const confirmToken = (userId, email, mode, expires, stamp) => sign('confirm', userId, lower(email), mode, expires, stamp);

const link = (path) => `${mailSettings().publicUrl}${path}`;
/** Adresse absolue d'un lien interne de l'application (« #/j/12 »). */
export const absoluteLink = (l) => (l ? `${mailSettings().publicUrl}/${String(l).replace(/^\/+/, '')}` : '');
export const unsubscribeUrl = (userId) => link(`/api/mail/unsubscribe?u=${userId}&t=${sign('unsub', userId)}`);

// ---------------------------------------------------------------- choix de chaque personne

const userRow = (id) => q.one('SELECT * FROM users WHERE id = ?', id);

/** { mode, confirmedEmail } : « off » tant que rien n'a été demandé et confirmé. */
export function getMailPrefs(userId) {
  const r = q.one('SELECT mode, confirmed_email FROM mail_prefs WHERE user_id = ?', userId);
  return { mode: MAIL_MODES.includes(r?.mode) ? r.mode : 'off', confirmedEmail: r?.confirmed_email || '' };
}

function writePrefs(userId, mode, confirmedEmail = null) {
  // Toujours au moins 1 ms après le choix précédent : deux écritures dans la même milliseconde restent distinctes pour prefsStamp.
  const updatedAt = new Date(Math.max(Date.now(), prefsStamp(userId) + 1)).toISOString();
  q.run(
    `INSERT INTO mail_prefs (user_id, mode, confirmed_email, updated_at) VALUES (?, ?, COALESCE(?, ''), ?)
     ON CONFLICT (user_id) DO UPDATE SET mode = excluded.mode, confirmed_email = COALESCE(?, confirmed_email), updated_at = excluded.updated_at`,
    userId,
    mode,
    confirmedEmail,
    updatedAt,
    confirmedEmail
  );
}

/**
 * Demande un mode. Arrêter est immédiat. Activer est immédiat si l'adresse du compte est déjà confirmée,
 * sinon un message de confirmation part et le mode ne change qu'au clic. Renvoie { mode, pending }.
 */
export async function requestMailMode(user, mode) {
  if (!MAIL_MODES.includes(mode)) throw new HttpError(400, 'Choix invalide.');
  if (mode === 'off') {
    writePrefs(user.id, 'off');
    return { mode: 'off', pending: false };
  }
  if (!mailAvailable()) throw new HttpError(400, 'L’envoi d’e-mails n’est pas activé sur cette instance.');
  const prefs = getMailPrefs(user.id);
  if (lower(prefs.confirmedEmail) === lower(user.email)) {
    writePrefs(user.id, mode);
    return { mode, pending: false };
  }
  const s = mailSettings();
  const expires = Date.now() + CONFIRM_TTL_MS;
  const stamp = prefsStamp(user.id);
  const url = link(`/api/mail/confirm?u=${user.id}&m=${mode}&e=${expires}&s=${stamp}&t=${confirmToken(user.id, user.email, mode, expires, stamp)}`);
  await sendMail({
    to: user.email,
    subject: `Confirme tes notifications par e-mail sur ${s.appName || 'l’application'}`,
    text: `Tu as demandé à recevoir des notifications par e-mail.\n\nPour confirmer que cette adresse est bien la tienne, ouvre ce lien :\n${url}\n\nSi tu n’y es pour rien, ignore simplement ce message : rien ne sera envoyé.`,
    html: `<p>Tu as demandé à recevoir des notifications par e-mail.</p><p><a href="${esc(url)}">Je confirme cette adresse</a></p><p style="color:#666">Si tu n’y es pour rien, ignore simplement ce message : rien ne sera envoyé.</p>`,
  });
  return { mode: prefs.mode, pending: true };
}

// ---------------------------------------------------------------- file d'envoi

/**
 * Met une notification en attente d'envoi. Sans effet si l'instance n'envoie pas d'e-mails, si la personne n'a rien
 * demandé (ou a changé d'adresse depuis), ou si la même notification (key) a déjà été mise en file.
 */
export function queueMail(userId, { key, title, body = '', link: where = '' }) {
  try {
    if (!userId || !key || !title || !mailAvailable()) return false;
    const prefs = getMailPrefs(userId);
    if (prefs.mode === 'off') return false;
    const u = userRow(userId);
    if (!u?.email || u.disabled || lower(u.email) !== lower(prefs.confirmedEmail)) return false;
    q.run('INSERT OR IGNORE INTO mail_outbox (user_id, key, title, body, link) VALUES (?, ?, ?, ?, ?)', userId, String(key).slice(0, 200), String(title).slice(0, 300), String(body).slice(0, 1000), String(where).slice(0, 300));
    return true;
  } catch (err) {
    console.error('[mail]', err.message);
    return false;
  }
}

function compose(items, userId) {
  const s = mailSettings();
  const name = s.appName || 'l’application';
  const unsub = unsubscribeUrl(userId);
  const subject = items.length === 1 ? items[0].title : `${items.length} nouveautés sur ${name}`;
  const foot = `Tu reçois ce message parce que tu as activé les notifications par e-mail de ${name}.`;
  const text = `${items.map((i) => `• ${i.title}${i.body ? `\n  ${i.body}` : ''}${i.link ? `\n  ${absoluteLink(i.link)}` : ''}`).join('\n\n')}\n\n—\n${foot}\nTe désinscrire : ${unsub}`;
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#222">${items
    .map((i) => `<p style="margin:0 0 14px"><b>${esc(i.title)}</b>${i.body ? `<br>${esc(i.body)}` : ''}${i.link ? `<br><a href="${esc(absoluteLink(i.link))}">Ouvrir</a>` : ''}</p>`)
    .join('')}<hr style="border:0;border-top:1px solid #ddd;margin:20px 0"><p style="font-size:12px;color:#777">${esc(foot)} <a href="${esc(unsub)}">Me désinscrire</a></p></div>`;
  return { subject, text, html, headers: { 'List-Unsubscribe': `<${unsub}>` } };
}

/** Même jour et même heure le mois suivant (ramené au dernier jour si ce mois est plus court). */
function oneMonthAfter(iso) {
  const d = new Date(iso);
  const day = d.getDate();
  d.setMonth(d.getMonth() + 1, 1);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return d.getTime();
}

/**
 * Envoie ce qui est dû : tout de suite (regroupé) pour « instant », après l'heure choisie pour les résumés
 * (« daily » chaque jour, « weekly » chaque semaine, « monthly » chaque mois).
 * S'arrête au premier refus de Mailgun pour ne pas l'insister ; les messages sont réessayés au passage suivant.
 */
export async function flushMail({ at = new Date(), max = PER_RUN } = {}) {
  if (!mailAvailable()) return 0;
  const { digestHour } = mailSettings();
  let sent = 0;
  const people = q.all('SELECT DISTINCT user_id FROM mail_outbox WHERE sent_at IS NULL AND tries < ? ORDER BY user_id', MAX_TRIES);
  for (const { user_id: userId } of people) {
    if (sent >= max) break;
    const prefs = q.one('SELECT mode, last_sent_at, confirmed_email FROM mail_prefs WHERE user_id = ?', userId);
    const u = userRow(userId);
    // Plus d'accord, compte suspendu ou adresse changée : ce qui attendait n'a plus lieu de partir.
    if (!prefs || prefs.mode === 'off' || !u?.email || u.disabled || lower(u.email) !== lower(prefs.confirmed_email)) {
      q.run('DELETE FROM mail_outbox WHERE user_id = ? AND sent_at IS NULL', userId);
      continue;
    }
    const since = prefs.last_sent_at ? at.getTime() - Date.parse(prefs.last_sent_at) : Infinity;
    if (prefs.mode === 'instant' && since < INSTANT_GAP_MS) continue;
    if (prefs.mode === 'daily' && (since < 24 * HOUR - DIGEST_MARGIN_MS || at.getHours() < digestHour)) continue;
    if (prefs.mode === 'weekly' && (since < 7 * 24 * HOUR - DIGEST_MARGIN_MS || at.getHours() < digestHour)) continue;
    if (prefs.mode === 'monthly' && ((prefs.last_sent_at && at.getTime() < oneMonthAfter(prefs.last_sent_at) - DIGEST_MARGIN_MS) || at.getHours() < digestHour)) continue;
    const retry = retries.get(userId);
    if (retry && at.getTime() < retry.until) continue;
    const items = q.all('SELECT id, title, body, link FROM mail_outbox WHERE user_id = ? AND sent_at IS NULL AND tries < ? ORDER BY id LIMIT 30', userId, MAX_TRIES);
    if (!items.length) continue;
    const ids = items.map((i) => i.id);
    const marks = ids.map(() => '?').join(',');
    try {
      await sendMail({ to: u.email, ...compose(items, userId) });
      q.run(`UPDATE mail_outbox SET sent_at = ? WHERE id IN (${marks})`, at.toISOString(), ...ids);
      q.run('UPDATE mail_prefs SET last_sent_at = ? WHERE user_id = ?', at.toISOString(), userId);
      retries.delete(userId);
      sent++;
    } catch (err) {
      const failures = (retry?.failures || 0) + 1;
      retries.set(userId, { failures, until: at.getTime() + RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length) - 1] });
      q.run(`UPDATE mail_outbox SET tries = tries + 1, last_error = ? WHERE id IN (${marks})`, String(err.message).slice(0, 300), ...ids);
      if (err.status === 429 || err.status === 502) break;
    }
  }
  // Ménage : les messages envoyés ne servent plus qu'à éviter les doublons (45 jours pour couvrir le résumé mensuel).
  // Exception : en mensuel, ce qui dépasse les 30 lignes d'un message attend le mois suivant, parfois au-delà de 45 jours.
  q.run(
    `DELETE FROM mail_outbox WHERE (sent_at IS NOT NULL AND sent_at < ?) OR (created_at < datetime('now', '-45 days')
       AND NOT (sent_at IS NULL AND tries < ? AND user_id IN (SELECT user_id FROM mail_prefs WHERE mode = 'monthly')))`,
    new Date(Date.now() - 45 * 24 * HOUR).toISOString(),
    MAX_TRIES
  );
  // Plus rien à réessayer (abandon, compte supprimé…) : inutile de garder l'attente en mémoire.
  for (const userId of retries.keys()) {
    if (!q.one('SELECT 1 FROM mail_outbox WHERE user_id = ? AND sent_at IS NULL AND tries < ?', userId, MAX_TRIES)) retries.delete(userId);
  }
  return sent;
}

/** Fait chercher les nouveautés (refresh(user)) pour les personnes qui reçoivent des e-mails, à la cadence réglée. */
export async function refreshDue(refresh, { limit = 5 } = {}) {
  const cutoff = new Date(Date.now() - mailSettings().refreshHours * HOUR).toISOString();
  const due = q.all("SELECT user_id FROM mail_prefs WHERE mode != 'off' AND (checked_at IS NULL OR checked_at < ?) ORDER BY checked_at LIMIT ?", cutoff, limit);
  for (const { user_id: id } of due) {
    // Marqué avant : une panne ne fait pas reboucler sur la même personne à chaque passage.
    q.run('UPDATE mail_prefs SET checked_at = ? WHERE user_id = ?', nowIso(), id);
    const u = userRow(id);
    if (!u || u.disabled) continue;
    try {
      await refresh(u);
    } catch (err) {
      console.error('[mail] vérification', err.message);
    }
  }
}

let timer = null;
/** Passage toutes les minutes : nouveautés (refresh) puis envois. À lancer une fois, au démarrage du serveur. */
export function startMailScheduler({ refresh = null } = {}) {
  if (timer) return;
  let running = false;
  const tick = async () => {
    if (running || !mailAvailable()) return;
    running = true;
    try {
      if (refresh) await refreshDue(refresh);
      await flushMail();
    } catch (err) {
      console.error('[mail]', err.message);
    } finally {
      running = false;
    }
  };
  timer = setInterval(tick, 60_000);
  timer.unref();
  setTimeout(tick, 20_000).unref();
}

// ---------------------------------------------------------------- routes

function page(res, status, title, message) {
  const home = mailSettings().publicUrl;
  res
    .status(status)
    .type('html')
    .send(
      `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;line-height:1.5"><h1 style="font-size:1.4rem">${esc(title)}</h1><p>${esc(message)}</p>${home ? `<p><a href="${esc(home)}/">Retour à l’application</a></p>` : ''}</body></html>`
    );
}

/** Pages ouvertes depuis un e-mail, sans connexion : à monter avant l'authentification, sous /api/mail. */
export const mailPublicRouter = Router();
mailPublicRouter.get('/unsubscribe', (req, res) => {
  const id = Number(req.query.u);
  if (!Number.isInteger(id) || !check(req.query.t, sign('unsub', id))) return page(res, 400, 'Lien invalide', 'Ce lien de désinscription n’est pas valide.');
  writePrefs(id, 'off');
  page(res, 200, 'Tu es désinscrit·e', 'Tu ne recevras plus de notifications par e-mail. Tu peux les réactiver quand tu veux dans tes réglages.');
});
mailPublicRouter.get('/confirm', (req, res) => {
  const id = Number(req.query.u);
  const mode = String(req.query.m);
  const u = Number.isInteger(id) ? userRow(id) : null;
  const refuse = () => page(res, 400, 'Lien invalide', 'Ce lien de confirmation n’est plus valable (expiré, désinscription ou changement d’adresse depuis). Demande-le de nouveau depuis tes réglages.');
  const expires = Number(req.query.e);
  const stamp = Number(req.query.s);
  if (!u || !['instant', 'daily', 'weekly', 'monthly'].includes(mode) || !(expires > Date.now()) || !check(req.query.t, confirmToken(id, u.email, mode, expires, stamp))) {
    return refuse();
  }
  if (prefsStamp(id) === stamp) {
    writePrefs(id, mode, u.email);
  } else {
    // Lien rouvert (double clic, antivirus de messagerie) : on le dit confirmé seulement si c'est toujours le cas, sans rien réécrire.
    const prefs = getMailPrefs(id);
    if (prefs.mode !== mode || lower(prefs.confirmedEmail) !== lower(u.email)) return refuse();
  }
  const CONFIRM_MESSAGES = {
    instant: 'Tu recevras les notifications par e-mail, regroupées si elles arrivent ensemble.',
    daily: 'Tu recevras un résumé par jour.',
    weekly: 'Tu recevras un résumé par semaine.',
    monthly: 'Tu recevras un résumé par mois.',
  };
  page(res, 200, 'C’est confirmé', CONFIRM_MESSAGES[mode]);
});

/** Réglage de la personne connectée : à monter derrière l'authentification, sous /api/me/mail. */
export const mailMeRouter = Router();
mailMeRouter.get('/', (req, res) => {
  const prefs = getMailPrefs(req.user.id);
  res.json({ available: mailAvailable(), mode: lower(prefs.confirmedEmail) === lower(req.user.email) ? prefs.mode : 'off', email: req.user.email });
});
mailMeRouter.put('/', async (req, res) => {
  rateLimit(`mail-mode:${req.user.id}`, 6, 60 * 60_000);
  res.json({ available: mailAvailable(), email: req.user.email, ...(await requestMailMode(req.user, String(req.body?.mode))) });
});
