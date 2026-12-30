// Participation aux statistiques communes : la question posée à l'administrateur, seule à l'écran,
// et la même information dans l'administration pour changer d'avis.
import { api } from './api.js';

const NAME = 'Solocial';
const PATH = '/admin/instance/telemetry';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const place = (s) => {
  try {
    return new URL(s.url).host;
  } catch {
    return s.url;
  }
};

const figures = (s) => `<dl class="tele-data">
    <div><dt>Application</dt><dd>${NAME} ${esc(s.figures.version)}</dd></div>
    <div><dt>Comptes sur ton instance</dt><dd>${esc(s.figures.comptes)}</dd></div>
    <div><dt>Comptes actifs depuis 30 jours</dt><dd>${esc(s.figures.actifs_30j)}</dd></div>
    <div><dt>Numéro de l’instance</dt><dd>tiré au hasard, pour ne pas la compter deux fois</dd></div>
  </dl>`;
const privacy = (s) => `<p class="tele-note">Comme pour toute connexion, ${esc(place(s))} voit passer l’adresse IP de ton serveur. Elle n’est pas enregistrée avec ces chiffres. Les totaux sont publics : <a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">les voir</a>.</p>`;

/** L'écran de la question. done(true) : réponse enregistrée ; done(false) : impossible de répondre pour l'instant. */
export async function mountTelemetryAsk(root, done) {
  root.innerHTML = '<div class="tele" aria-busy="true"></div>';
  const box = root.firstElementChild;
  const later = (err) => {
    const p = box.querySelector('[role=alert]');
    p.innerHTML = `${esc(err.message)} <button type="button" class="link">Continuer, la question reviendra</button>`;
    p.querySelector('button').addEventListener('click', () => done(false));
  };
  let s;
  try {
    s = await api.get(PATH);
  } catch (err) {
    box.removeAttribute('aria-busy');
    box.innerHTML = '<p role="alert"></p>';
    return later(err);
  }
  box.removeAttribute('aria-busy');
  box.innerHTML = `<h1 tabindex="-1">Veux-tu que ton instance soit comptée ?</h1>
    <p>${NAME} est un logiciel libre : chacun l’installe chez soi, et personne ne sait combien de gens s’en servent. Avec ton accord, ton instance envoie ceci à ${esc(place(s))}, une fois par semaine :</p>
    ${figures(s)}
    <p><b>Ça ne révèle pas grand-chose.</b> Aucun nom, aucune adresse e‑mail, aucun contenu, pas même l’adresse de ton site.</p>
    <p><b>C’est utile à la communauté.</b> On voit que le projet sert vraiment, et quelles versions sont encore installées.</p>
    <p><b>Tu peux arrêter à tout moment</b> dans Administration, « Participation ». Ton instance est alors retirée des chiffres.</p>
    <div class="tele-do"><button type="button" class="btn btn-primary" data-answer="1">Oui, participer</button><button type="button" class="btn btn-quiet" data-answer="0">Non merci</button></div>
    <p role="alert"></p>
    ${privacy(s)}`;
  box.querySelector('h1').focus({ preventScroll: true });
  const buttons = box.querySelectorAll('[data-answer]');
  for (const b of buttons)
    b.addEventListener('click', async () => {
      for (const x of buttons) x.disabled = true;
      try {
        await api.post(PATH, { enabled: b.dataset.answer === '1' });
      } catch (err) {
        for (const x of buttons) x.disabled = false;
        return later(err);
      }
      done(true);
    });
}

/** Le même choix, dans l'administration. */
export async function mountTelemetryCard(root) {
  const paint = (s) => {
    if (!s.available) {
      root.innerHTML = '<p>La participation est coupée dans la configuration du serveur (TELEMETRY_URL est vide). Rien n’est envoyé.</p>';
      return;
    }
    const sent = s.lastSentAt ? `Dernier envoi le ${new Date(s.lastSentAt).toLocaleDateString('fr-FR', { dateStyle: 'long' })}.` : 'Le premier envoi n’est pas encore passé.';
    root.innerHTML = `<div class="tele-card">
      <p role="status"><b>${s.enabled ? 'Ton instance participe.' : 'Ton instance ne participe pas.'}</b> ${s.enabled ? sent : 'Rien n’est envoyé.'}</p>
      <p>${s.enabled ? 'Voici ce qui part' : 'Si tu participes, voici ce qui partira'} une fois par semaine, pour estimer combien de personnes utilisent ${NAME} :</p>
      ${figures(s)}
      <div class="tele-do"><button type="button" class="${s.enabled ? 'btn btn-quiet' : 'btn btn-primary'}">${s.enabled ? 'Arrêter de participer' : 'Participer'}</button></div>
      <p role="alert"></p>
      ${privacy(s)}
    </div>`;
    const b = root.querySelector('.tele-do button');
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        paint(await api.post(PATH, { enabled: !s.enabled }));
      } catch (err) {
        b.disabled = false;
        root.querySelector('[role=alert]').textContent = err.message;
      }
    });
  };
  try {
    paint(await api.get(PATH));
  } catch (err) {
    root.innerHTML = `<p role="alert">${esc(err.message)}</p>`;
  }
}
