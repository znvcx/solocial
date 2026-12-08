// Requêtes sortantes vers des URL fournies par l'utilisateur (flux RSS, pages web) :
// protection SSRF, redirections vérifiées, taille plafonnée.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream';
import { config } from '../config.js';
import { HttpError } from './util.js';

const UA = 'Mozilla/5.0 (compatible; Solocial; lecteur RSS personnel)';
const MAX_BYTES = 5 * 1024 * 1024; // un flux ou une page plus lourds sont refusés (mémoire du serveur)
const MAX_REDIRECTS = 5;
const PRIVATE_MSG = 'Les adresses du réseau local ne sont pas autorisées sur ce serveur.';

const blocked = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of [
  // Les IPv4 encapsulées (::ffff:7f00:1 = 127.0.0.1) sont vérifiées d'office par BlockList contre les règles IPv4.
  ['::', 127], // :: et ::1
  ['64:ff9b::', 96], // NAT64
  ['2002::', 16], // 6to4
  ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
]) blocked.addSubnet(addr, prefix, 'ipv6');

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return blocked.check(ip, 'ipv4');
  if (net.isIPv6(ip)) return blocked.check(ip, 'ipv6');
  return true;
}

/** Valide une URL http(s) dont le domaine ne mène pas au réseau interne. Renvoie l'objet URL. */
export async function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "Cette adresse n'est pas une URL valide.");
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new HttpError(400, 'Seules les adresses http et https sont acceptées.');
  if (config.allowPrivateUrls) return url;
  let addrs;
  try {
    addrs = await dns.promises.lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true });
  } catch {
    throw new HttpError(400, `Le domaine ${url.hostname} est introuvable.`);
  }
  if (addrs.some((a) => isPrivateIp(a.address))) throw new HttpError(400, PRIVATE_MSG);
  return url;
}

/**
 * Résolution DNS au moment de la connexion : l'adresse réellement utilisée est revérifiée.
 * Sans cela, un domaine pourrait répondre « adresse publique » à la vérification puis
 * « 127.0.0.1 » à la connexion (rebinding DNS).
 */
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return callback(err);
    if (!config.allowPrivateUrls && addrs.some((a) => isPrivateIp(a.address))) return callback(new HttpError(400, PRIVATE_MSG));
    if (options.all) return callback(null, addrs);
    callback(null, addrs[0].address, addrs[0].family);
  });
}

function request(url, { method = 'GET', headers = {}, body, signal }) {
  const mod = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(url, { method, headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip, deflate, br', ...headers }, lookup: safeLookup, signal }, resolve);
    req.on('error', reject);
    req.end(body);
  });
}

function decoded(res) {
  const decoder = { gzip: zlib.createGunzip, 'x-gzip': zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress }[
    String(res.headers['content-encoding'] || '').toLowerCase()
  ];
  if (!decoder) return res;
  const out = decoder();
  pipeline(res, out, () => {});
  return out;
}

async function readCapped(res, max) {
  if (Number(res.headers['content-length']) > max) {
    res.destroy();
    throw new Error('réponse trop volumineuse');
  }
  const chunks = [];
  let size = 0;
  // La limite porte sur le contenu décompressé : une petite archive ne peut pas exploser en mémoire.
  for await (const chunk of decoded(res)) {
    size += chunk.length;
    if (size > max) {
      res.destroy();
      throw new Error('réponse trop volumineuse');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * GET protégé : chaque redirection est revérifiée (une URL publique ne peut pas rebondir vers
 * le réseau interne), l'adresse est contrôlée à la connexion, la réponse est plafonnée en taille.
 * headers : en-têtes en plus (lecture conditionnelle). Renvoie { status, headers, text, url } ;
 * un 304 (rien de neuf) revient avec un texte vide, tout autre statut hors 2xx lève une erreur.
 */
export async function safeFetch(raw, { accept = '*/*', timeout = 15_000, headers = {} } = {}) {
  const signal = AbortSignal.timeout(timeout);
  let url = String(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = await assertPublicUrl(url); // couvre aussi les IP littérales, que lookup ne voit pas
    const res = await request(target, { headers: { Accept: accept, ...headers }, signal });
    const status = res.statusCode;
    if (status >= 300 && status < 400 && status !== 304 && res.headers.location) {
      res.resume();
      url = new URL(res.headers.location, target).toString();
      continue;
    }
    if (status === 304) {
      res.resume();
      return { status, headers: res.headers, text: '', url: target.toString() };
    }
    if (status < 200 || status >= 300) {
      res.resume();
      throw new Error(`Status code ${status}`);
    }
    return { status, headers: res.headers, text: await readCapped(res, MAX_BYTES), url: target.toString() };
  }
  throw new Error('trop de redirections');
}

export const safeGet = async (raw, opts) => (await safeFetch(raw, opts)).text;

/**
 * Requête protégée vers un serveur choisi par l'utilisateur (moteur « compatible OpenAI ») :
 * adresse revérifiée à la connexion (rebinding DNS), aucune redirection suivie (elle emporterait
 * la clé API ailleurs), réponse plafonnée. Renvoie un objet proche de Response (ok, status, json…).
 */
export async function safeRequest(raw, { method = 'POST', headers = {}, body, timeout = 90_000, maxBytes = 2 * 1024 * 1024 } = {}) {
  const signal = AbortSignal.timeout(timeout);
  const target = await assertPublicUrl(String(raw));
  const length = body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) };
  const res = await request(target, { method, headers: { ...headers, ...length }, body, signal });
  const status = res.statusCode;
  if (status >= 300 && status < 400) {
    res.resume();
    throw new Error(`redirection refusée (${status})`);
  }
  const text = await readCapped(res, maxBytes);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: res.statusMessage || '',
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}
