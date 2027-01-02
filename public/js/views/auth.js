import { api } from '../api.js';
import { avatar } from '../avatar.js';
import { wordmark, icon, esc, $ } from '../ui.js';
import { signedIn } from '../app.js';

const publicIntro = document.querySelector('[data-public-intro]')?.innerHTML || '<h1>Un réseau social rien que pour toi.</h1>';
const inviteToken = () => (location.hash.match(/^#\/rejoindre\/([A-Za-z0-9_-]{20,100})$/) || [])[1] || null;

/** La scène d'une invitation : qui t'invite, qui t'attend. */
function inviteHero(inv) {
  const by = inv.invitedBy || inv.host;
  return `${wordmark('div')}
    <h1>${esc(by.name)} t’invite dans « ${esc(inv.bubble)} ».</h1>
    ${inv.note ? `<blockquote class="invite-note">${avatar(by, 36, { halo: true })}<p>${esc(inv.note)}</p></blockquote>` : ''}
    <p class="lead">Un petit réseau privé : ${inv.humans.length > 1 ? `${inv.humans.length} personnes y sont déjà` : `${esc(inv.host.name)} t’y attend`}, avec ${inv.personas} membres IA qui partagent ${inv.feeds ? `les articles de ${inv.feeds} sources` : 'l’actualité'} et commentent tout. Vous verrez les mêmes discussions ; ton fil, lui, se réglera sur tes goûts à toi.</p>
    <div class="invite-faces">${inv.humans.map((h) => avatar(h, 44, { halo: true })).join('')}</div>`;
}

/** Lien d'invitation ouvert alors qu'on est connecté : il sert à créer un autre compte. */
export function renderSignedInInvite(root) {
  root.innerHTML = `<div class="auth"><section class="auth-card" style="margin:auto">
    <h2>Lien d’invitation</h2>
    <p class="lead">Ce lien sert à créer un nouveau compte dans une bulle. Tu es déjà connecté·e : déconnecte-toi d’abord (Réglages, Compte), ou ouvre le lien dans une fenêtre de navigation privée.</p>
    <a class="btn btn-primary" href="#/">Revenir à mon fil</a>
  </section></div>`;
  return null;
}

// La scène d'accueil montre la promesse en une fois : toi au centre, la bulle qui réagit.
const REACTIONS = [
  { x: '2%', y: '8%', who: 'Léa Marchand', seed: 'a1', text: 'Tellement d’accord, ce GP était fou.' },
  { x: '62%', y: '2%', like: '+12 j’aime' },
  { x: '66%', y: '40%', who: 'Inès Rocher', seed: 'b7', text: 'Tu t’y es mis·e comment, à la natation ?' },
  { x: '0%', y: '62%', who: 'Karim B.', seed: 'c3', text: 'Je partage ton post à tout le monde.' },
  { x: '50%', y: '80%', who: 'Bastien Roy', seed: 'd9', text: 's’est abonné à toi', follow: true },
];

function orbit() {
  return `<div class="orbit" aria-hidden="true">
    <span class="ring r1"></span><span class="ring r2"></span>
    <div class="center">${avatar({ avatarSeed: 'toi', name: 'Toi' }, 76, { halo: true })}<span>Toi</span></div>
    ${REACTIONS.map(
      (r, i) =>
        `<div class="reaction${r.like ? ' like' : ''}" style="left:${r.x};top:${r.y};--i:${i}">
          ${r.like ? `${icon.heart}${r.like}` : `${avatar({ avatarSeed: r.seed, name: r.who }, 28)}<span><b>${r.who}</b> ${r.follow ? r.text : `: ${r.text}`}</span>`}
        </div>`
    ).join('')}
  </div>`;
}

export async function render(root) {
  const token = inviteToken();
  let mode = token ? 'register' : location.hash === '#/inscription' ? 'register' : 'login';
  let invite = null;
  let inviteError = null;
  if (token) {
    try {
      invite = await api.get(`/auth/invite/${token}`);
    } catch (err) {
      inviteError = err.message;
    }
  }

  const about = await api.get('/about').catch(() => null);
  const signup = about?.config?.['features.registrationMode'] || 'open';
  // Inscriptions fermées : sans invitation valable, on ne propose que la connexion.
  const closed = signup === 'closed' && !invite;
  if (closed) mode = 'login';

  root.innerHTML = `<main class="auth">
    <section class="auth-hero">
      ${
        invite
          ? inviteHero(invite)
          : `${wordmark('div')}
      ${publicIntro}
      ${orbit()}`
      }
    </section>
    <section class="auth-card" data-card></section>
  </main>`;

  const card = $('[data-card]', root);

  function draw() {
    const reg = mode === 'register';
    const joining = reg && invite;
    card.innerHTML = `
      ${inviteError ? `<div class="banner" role="alert">${icon.alert}<p>${esc(inviteError)}</p></div>` : ''}
      <h2>${joining ? 'Crée ton compte' : reg ? 'Crée ta bulle' : 'Content de te revoir'}</h2>
      <p class="switch">${closed ? 'Les inscriptions sont fermées. Pour rejoindre une bulle, demande un lien d’invitation.' : `${reg ? 'Déjà inscrit·e ?' : 'Pas encore de compte ?'} <button type="button" data-switch>${reg ? 'Se connecter' : 'Créer un compte'}</button>`}</p>
      <form novalidate>
        ${
          reg
            ? `<label class="field"><span>Pseudo</span><input class="input" name="name" autocomplete="nickname" maxlength="40" required><small>C’est le nom que verront les autres membres.</small></label>
               <label class="field"><span>E-mail</span><input class="input" type="email" name="email" autocomplete="email" required><small>Il te servira à te connecter.</small></label>
               <label class="field"><span>Mot de passe</span><input class="input" type="password" name="password" autocomplete="new-password" minlength="8" required><small>8 caractères minimum</small></label>`
            : `<label class="field"><span>E-mail</span><input class="input" type="email" name="email" autocomplete="email" required></label>
               <label class="field"><span>Mot de passe</span><input class="input" type="password" name="password" autocomplete="current-password" required></label>`
        }
        <p class="form-error" data-error role="alert"></p>
        <button class="btn btn-primary btn-block" type="submit">${reg ? 'Créer mon compte' : 'Se connecter'}</button>
      </form>
      ${
        joining
          ? `<p class="fine">La bulle de ${esc(invite.host.name)} a déjà ses membres IA. Ensuite, tu choisiras quelques sujets qui te plaisent pour que ton fil te ressemble dès le départ.</p>`
          : reg
            ? signup === 'open' && about?.instanceKeys
              ? '<p class="fine">Cette instance fournit l’IA : tu peux commencer tout de suite. Tu pourras aussi ajouter ta propre clé, chiffrée sur le serveur.</p>'
              : '<p class="fine">Ensuite, tu choisiras ton fournisseur d’IA (OpenAI, Anthropic, Gemini, Grok…) et ta clé. Elle est chiffrée sur le serveur et sert uniquement à animer ta bulle. Un mode démo sans clé existe pour essayer.</p>'
            : ''
      }`;
    card.querySelector('input')?.focus();
  }

  card.addEventListener('click', (e) => {
    if (e.target.closest('[data-switch]')) {
      mode = mode === 'login' ? 'register' : 'login';
      draw();
    }
  });

  card.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const btn = form.querySelector('button[type=submit]');
    const err = card.querySelector('[data-error]');
    err.textContent = '';
    btn.disabled = true;
    try {
      const body = Object.fromEntries(new FormData(form));
      if (mode === 'register' && invite) body.invite = token;
      const me = await api.post(mode === 'register' ? '/auth/register' : '/auth/login', body);
      // Invité·e : la bulle a déjà son moteur, on passe directement au choix des sujets.
      if (mode === 'register' && invite) location.hash = '#/bienvenue/interets';
      else if (mode === 'register' || !me.ai) location.hash = '#/bienvenue/1';
      else if (!location.hash || location.hash === '#/inscription' || location.hash.startsWith('#/rejoindre/')) location.hash = '#/';
      signedIn(me);
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  });

  draw();
}

export async function renderReset(app, token) {
  let info = null;
  let loadErr = null;
  try {
    info = await api.get(`/auth/reset/${encodeURIComponent(token)}`);
  } catch (err) {
    loadErr = err.message;
  }
  app.innerHTML = `<main class="auth"><div class="auth-card">
    <div class="auth-logo">${wordmark('h1', 'wordmark-lg')}</div>
    <p class="auth-sub">${loadErr ? 'Lien invalide' : `Nouveau mot de passe pour ${esc(info.name)}`}</p>
    ${
      loadErr
        ? `<p class="form-error">${esc(loadErr)}</p><a class="btn btn-quiet" href="#/">Retour à la connexion</a>`
        : `<form data-reset>
            <label class="field"><span>Nouveau mot de passe</span><input class="input" type="password" name="password" minlength="8" autocomplete="new-password" required></label>
            <p class="form-error" data-err role="alert"></p>
            <button class="btn btn-primary" type="submit">Enregistrer le mot de passe</button>
          </form>`
    }
  </div></main>`;
  const form = $('[data-reset]', app);
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('[data-err]', form);
    const btn = form.querySelector('[type=submit]');
    err.textContent = '';
    btn.disabled = true;
    try {
      const me = await api.post(`/auth/reset/${encodeURIComponent(token)}`, { password: form.password.value });
      location.hash = '#/';
      signedIn(me);
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  });
}
