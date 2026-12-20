// Envoi d'e-mails par Mailgun (API HTTP, sans dépendance).
// Module autonome, repris à l'identique dans les autres « Finder » : il ne dépend que de getSetting,
// de HttpError et, facultativement, de config.userAgent. Les réglages vivent dans le domaine « mail » du schéma de configuration.
import { config } from '../config.js';
import { getRuntimeConfig as getSetting } from './appConfig.js';
import { HttpError } from '../lib/util.js';

const HOSTS = { us: 'https://api.mailgun.net', eu: 'https://api.eu.mailgun.net' };
const ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const oneLine = (s, max) => String(s ?? '').replace(/[\r\n\t\0]+/g, ' ').trim().slice(0, max);

/** Réglages lus à chaque envoi : une modification de l'administration s'applique tout de suite. */
export function mailSettings() {
  const domain = String(getSetting('mail.mailgunDomain') || '');
  return {
    enabled: getSetting('mail.enabled') === true,
    region: getSetting('mail.mailgunRegion') === 'eu' ? 'eu' : 'us',
    domain,
    key: getSetting('mail.mailgunApiKey') || '',
    fromAddress: String(getSetting('mail.fromAddress') || '') || (domain ? `no-reply@${domain}` : ''),
    fromName: String(getSetting('mail.fromName') || '') || String(getSetting('content.appName') || ''),
    // Notifications : adresse que les destinataires ouvrent dans leur navigateur (liens des e-mails), heure et cadence.
    publicUrl: String(getSetting('mail.publicUrl') || '').replace(/\/+$/, ''),
    digestHour: Number.isInteger(getSetting('mail.digestHour')) ? getSetting('mail.digestHour') : 8,
    refreshHours: Number(getSetting('mail.refreshHours')) || 6,
    appName: String(getSetting('content.appName') || ''),
  };
}

/** Vrai si Mailgun est complet (domaine et clé), qu'il soit activé ou non. */
export const mailConfigured = () => {
  const s = mailSettings();
  return !!(s.domain && s.key);
};

/** Vrai si l'application peut envoyer des e-mails : à tester avant de proposer une fonction qui en dépend. */
export const mailEnabled = () => mailSettings().enabled && mailConfigured();

/** Explique en français une réponse d'erreur de Mailgun. */
export function explainMailgun(status, apiMessage = '') {
  const said = String(apiMessage || '').slice(0, 200);
  if (status === 401) return 'Mailgun refuse la clé API. Vérifie qu’elle est complète et qu’elle appartient bien à ce domaine et à cette région.';
  if (status === 403 && /sandbox|authorized/i.test(said)) return 'Le domaine bac à sable n’envoie qu’aux adresses autorisées : ajoute le destinataire dans « Authorized Recipients » chez Mailgun et confirme l’e-mail reçu, ou utilise ton propre domaine.';
  if (status === 403) return `Mailgun refuse l’envoi${said ? ` : ${said}` : '.'} Le domaine est peut-être désactivé ou non vérifié.`;
  if (status === 404) return 'Mailgun ne connaît pas ce domaine. Vérifie son orthographe et la région (États-Unis ou Europe).';
  if (status === 400) return `Mailgun a rejeté le message${said ? ` : ${said}` : '.'} Vérifie que l’adresse d’expédition se termine par le domaine d’envoi.`;
  if (status === 402) return 'Mailgun signale un problème de facturation ou de crédit sur le compte.';
  if (status === 429) return 'Mailgun demande de ralentir : réessaie dans un moment.';
  return `Mailgun a répondu ${status}${said ? ` : ${said}` : '.'}`;
}

/**
 * Envoie un message. `force` ignore l'interrupteur général (test depuis l'administration).
 * Lève une HttpError au texte lisible ; renvoie l'identifiant du message chez Mailgun.
 */
export async function sendMail({ to, subject, text, html = '', headers = {}, force = false }) {
  const s = mailSettings();
  if (!s.domain || !s.key) throw new HttpError(400, 'Mailgun n’est pas configuré : renseigne le domaine d’envoi et la clé API.');
  if (!force && !s.enabled) throw new HttpError(400, 'L’envoi d’e-mails est désactivé dans la configuration.');
  const recipient = oneLine(to, 254);
  if (!ADDRESS.test(recipient)) throw new HttpError(400, 'Adresse du destinataire invalide.');
  if (!ADDRESS.test(s.fromAddress)) throw new HttpError(400, 'Adresse d’expédition invalide.');

  const name = oneLine(s.fromName, 80).replace(/["<>]/g, '');
  const form = new URLSearchParams({
    from: name ? `"${name}" <${s.fromAddress}>` : s.fromAddress,
    to: recipient,
    subject: oneLine(subject, 200) || '(sans objet)',
    text: String(text ?? ''),
  });
  if (html) form.set('html', String(html));
  for (const [k, v] of Object.entries(headers)) form.set(`h:${oneLine(k, 60)}`, oneLine(v, 500));

  // L'adresse de base ne vient que de l'environnement (tests) ou des deux régions connues : jamais d'une saisie.
  const base = config.mailgunBase || HOSTS[s.region];
  let res;
  try {
    res = await fetch(`${base}/v3/${encodeURIComponent(s.domain)}/messages`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`api:${s.key}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': config.userAgent || 'Finder (self-hosted)',
      },
      body: form,
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
  } catch {
    throw new HttpError(502, 'Mailgun ne répond pas. Réessaie dans un moment.');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status === 429 ? 429 : 502, explainMailgun(res.status, body.message));
  return String(body.id || '');
}
