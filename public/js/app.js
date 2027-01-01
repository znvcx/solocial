import { api } from './api.js';
import { state, go, dispatchLive } from './state.js';
import { avatar } from './avatar.js';
import { esc, icon, wordmark, toast, toastError, timeAgo, nf, parseTime, $, $$ } from './ui.js';
import { typingHtml, isMe, editInPlace, postCard, topicHref, budgetBanner, untilText, pollBlock, reactionsBar } from './components.js';
import { startPresence, stopPresence, onPresence } from './presence.js';
import { drawBubble } from './bubble.js';
import { applyAppearance, DEFAULT as DEFAULT_APPEARANCE } from './theme.js';
import * as authView from './views/auth.js';
import { startKeyboard } from './keyboard.js';
import { clearOfflineArticles } from './offline.js';
import { mountTelemetryAsk } from './telemetry.js';

const UUID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
const feedView = () => import('./views/feed.js');
const profileView = () => import('./views/profile.js');
const brainstormView = () => import('./views/brainstorm.js');

const app = document.getElementById('app');
let cleanup = null;
let routeSeq = 0;
let sessionSeq = 0;
let refreshEnginesSeq = 0;
let stream = null;
let streamRetryTimer = null;

// ---------------------------------------------------------------- routes
const routes = [
  [/^#?\/?$/, feedView, 'fil'],
  [/^#\/fil(\?.*)?$/, feedView, 'fil'],
  [/^#\/sujet\/([^/?]+)$/, feedView, 'fil', (topic) => ['', topic]],
  [new RegExp(`^#/post/${UUID}$`, 'i'), () => import('./views/post.js'), 'fil'],
  [/^#\/articles(\?.*)?$/, () => import('./views/articles.js'), 'articles'],
  [new RegExp(`^#/article/${UUID}$`, 'i'), () => import('./views/reader.js'), 'articles'],
  [/^#\/recherche(\?.*)?$/, () => import('./views/search.js'), 'recherche'],
  [/^#\/membres$/, () => import('./views/members.js'), 'moi'],
  [/^#\/atelier$/, brainstormView, 'atelier'],
  [new RegExp(`^#/atelier/${UUID}$`, 'i'), brainstormView, 'atelier'],
  [/^#\/proches$/, () => import('./views/circle.js'), 'proches'],
  [/^#\/moi$/, profileView, 'moi'],
  [/^#\/@([\w]+)$/, profileView, ''],
  [/^#\/notifications$/, () => import('./views/notifications.js'), 'notifications'],
  [/^#\/sources(\?.*)?$/, () => import('./views/sources.js'), 'sources'],
  [/^#\/decouvrir$/, () => import('./views/discover.js'), 'decouvrir'],
  [/^#\/reglages$/, () => import('./views/settings.js'), 'reglages'],
  [/^#\/admin(?:\/(ia|comptes))?$/, () => import('./views/adminConfig.js'), 'admin'],
  [/^#\/a-propos$/, () => import('./views/about.js'), ''],
];

async function route() {
  const seq = ++routeSeq;
  cleanup?.();
  cleanup = null;
  const hash = location.hash || '#/';

  if (hash.startsWith('#/reinitialiser/')) {
    app.innerHTML = '';
    const nextCleanup = (await authView.renderReset(app, hash.slice('#/reinitialiser/'.length))) || null;
    if (seq !== routeSeq) nextCleanup?.();
    else cleanup = nextCleanup;
    return;
  }

  if (!state.me) {
    const nextCleanup = (await authView.render(app)) || null;
    if (seq !== routeSeq) nextCleanup?.();
    else cleanup = nextCleanup;
    return;
  }
  // Un lien d'invitation ouvert alors qu'on est déjà connecté : il sert à créer un autre compte.
  if (hash.startsWith('#/rejoindre/')) {
    app.innerHTML = '';
    cleanup = authView.renderSignedInInvite(app);
    return;
  }
  // Question à l'administrateur, seule à l'écran, tant qu'il n'a pas répondu.
  if (state.me.telemetryAsk) {
    app.innerHTML = `<div class="onboard"><div class="onboard-top">${wordmark('div')}</div><main class="onboard-card"></main></div>`;
    window.scrollTo(0, 0);
    await mountTelemetryAsk($('main', app), async (answered) => {
      if (answered) state.me = await api.get('/auth/me').catch(() => ({ ...state.me, telemetryAsk: false }));
      else state.me.telemetryAsk = false;
      app.innerHTML = '';
      route();
    });
    return;
  }
  // Seul l'hôte configure un moteur ; un proche entre même si la bulle est momentanément sans moteur (le bandeau le dit).
  if (hash.startsWith('#/bienvenue') || (!state.me.ai && state.me.bubble?.isOwner !== false)) {
    if (!hash.startsWith('#/bienvenue')) return go('#/bienvenue/1');
    const step = hash.split('/')[2];
    try {
      const { render } = await import('./views/onboarding.js');
      if (seq !== routeSeq) return;
      const root = document.createElement('div');
      app.replaceChildren(root);
      const nextCleanup = (await render(root, step === 'interets' ? step : Number(step) || 1)) || null;
      if (seq !== routeSeq) nextCleanup?.();
      else cleanup = nextCleanup;
    } catch (err) {
      if (seq === routeSeq) app.innerHTML = routeError(err);
    }
    return;
  }

  const match = routes.find(([re]) => re.test(hash));
  if (!match) return go('#/');
  const [re, loadView, nav, viewParams = (...params) => params] = match;
  const params = viewParams(...hash.match(re).slice(1));
  const shellCreated = ensureShell();
  const shell = $('.shell');
  shell.toggleAttribute('data-admin', nav === 'admin');
  $$('.nav a').forEach((a) => (a.dataset.nav === nav ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  const oldView = $('#view');
  const view$ = oldView.cloneNode(false);
  oldView.replaceWith(view$);
  // Les pages de conversation (fil, post, profil) posent leurs bulles directement sur le fond ;
  // les autres pages gardent une feuille de verre.
  view$.dataset.mode = nav === 'fil' || loadView === profileView ? 'bulles' : 'feuille';
  view$.setAttribute('aria-busy', 'true');
  window.scrollTo(0, 0);
  try {
    const { render } = await loadView();
    if (seq !== routeSeq) return;
    const nextCleanup = (await render(view$, ...params)) || null;
    if (seq !== routeSeq) nextCleanup?.();
    else cleanup = nextCleanup;
  } catch (err) {
    if (seq !== routeSeq) return;
    view$.innerHTML = routeError(err);
  } finally {
    view$.removeAttribute('aria-busy');
    if (shellCreated && shell.isConnected) refreshPersonas();
  }
}

function routeError(err) {
  return `<div class="empty"><h2>Cette page ne s'est pas chargée</h2><p>${esc(err.message)}</p><a class="btn btn-quiet" href="#/">Revenir au fil</a></div>`;
}

// ---------------------------------------------------------------- shell
function ensureShell() {
  if ($('.shell')) return;
  const u = state.me.user;
  app.innerHTML = `
    <div class="shell">
      <button class="skip-link" type="button" data-action="skip">Aller au contenu</button>
      <nav class="rail" aria-label="Navigation principale">
        <a class="rail-brand" href="#/" aria-label="Solocial, accueil">${wordmark()}</a>
        <div class="nav">
          <a href="#/" data-nav="fil" title="Fil">${icon.home}<span class="label">Fil</span></a>
          <a href="#/articles" data-nav="articles" title="Articles">${icon.paper}<span class="label">Articles</span><span class="badge badge-soft" data-badge-articles hidden></span></a>
          <a href="#/notifications" data-nav="notifications" title="Notifications">${icon.bell}<span class="label">Notifications</span><span class="badge" data-badge hidden></span></a>
          <a class="nav-wide" href="#/recherche" data-nav="recherche" title="Recherche">${icon.search}<span class="label">Recherche</span></a>
          <a class="nav-wide" href="#/decouvrir" data-nav="decouvrir" title="Découvrir">${icon.compass}<span class="label">Découvrir</span></a>
          <a class="nav-wide" href="#/atelier" data-nav="atelier" title="Atelier">${icon.bulb}<span class="label">Atelier</span></a>
          <a href="#/proches" data-nav="proches" title="Proches">${icon.people}<span class="label">Proches</span></a>
          <a class="nav-wide" href="#/sources" data-nav="sources" title="Sources">${icon.rss}<span class="label">Sources</span></a>
          <a href="#/moi" data-nav="moi" title="Profil">${icon.user}<span class="label">Profil</span></a>
          <a href="#/reglages" data-nav="reglages" title="Réglages">${icon.cog}<span class="label">Réglages</span></a>
          ${state.me.canConfigure ? `<a href="#/admin" data-nav="admin" title="Administration">${icon.filter}<span class="label">Admin</span></a>` : ''}
        </div>
        <a class="rail-me" href="#/moi" data-me>
          ${avatar(u, 40, { halo: true })}
          <span class="who"><strong>${esc(u.name)}</strong><span>@${esc(u.handle)}</span></span>
        </a>
      </nav>
      <div class="stage-slot"><main class="stage" id="view" tabindex="-1"></main></div>
      <aside class="aside" aria-label="Ta bulle">
        <section>
          <h2>Ta bulle</h2>
          <p class="sleep-note" role="status">Ta bulle somnole pendant ton absence, pour ne pas consommer tes crédits IA. Elle reprend dès que tu reviens.</p>
          <div class="bubble-cloud" data-cloud></div>
          <p class="aside-hint" data-cloud-hint></p>
        </section>
        <section data-proches-aside>
          <h2>Tes proches</h2>
          <div class="online" data-humans></div>
        </section>
        <section>
          <h2>Actifs en ce moment</h2>
          <div class="online" data-online></div>
          <p class="aside-hint" style="margin-top:8px"><a class="aside-link" href="#/membres">Tous les membres de ta bulle</a></p>
        </section>
        <section>
          <button class="btn btn-quiet btn-block" type="button" data-action="nudge">${icon.spark}Réveiller la bulle</button>
          <p class="aside-hint" style="margin-top:8px">Lance tout de suite une vague de posts et de commentaires.</p>
        </section>
        <p class="aside-hint"><a class="aside-link" href="#/a-propos">À propos de Solocial</a> · <button class="aside-link" type="button" data-action="shortcuts">Raccourcis clavier</button></p>
        <p class="aside-hint" data-config-footer hidden></p>
      </aside>
    </div>`;
  setBadge(state.me.counts.unread);
  setArticlesBadge(state.me.counts.unreadArticles);
  renderCloud(state.me.interests);
  // Un sujet de la bulle mène aux posts qui en parlent.
  const cloud = $('[data-cloud]');
  const openTopic = (e) => {
    const g = e.target.closest('.bub');
    if (g && (e.type === 'click' || e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      go(topicHref(g.dataset.topic));
    }
  };
  cloud.addEventListener('click', openTopic);
  cloud.addEventListener('keydown', openTopic);
  renderHumans();
  applyPublicConfig(state.me?.config);
  return true;
}

/** Les vrais gens de la bulle, avec qui est là en ce moment. Seul, on propose d'inviter. */
export function renderHumans() {
  const el = $('[data-humans]');
  if (!el || !state.me?.bubble) return;
  const me = state.me.user.id;
  const others = state.me.bubble.humans.filter((h) => h.id !== me).sort((a, b) => b.online - a.online);
  const invite = state.me.bubble.isAdmin ? `<p class="aside-hint" style="margin-top:8px"><a class="aside-link" href="#/proches">${others.length ? 'Inviter quelqu’un d’autre' : 'Invite tes proches dans ta bulle'}</a></p>` : '';
  if (!others.length) {
    el.innerHTML = `<p class="aside-hint">Ta bulle n’a que toi et ses membres IA.${state.me.bubble.isAdmin ? ' Partage-la avec ta famille ou tes amis : chacun aura son fil, à son goût.' : ''}</p>${invite}`;
    return;
  }
  el.innerHTML =
    others
      .slice(0, 6)
      .map(
        (h) =>
          `<a href="#/@${esc(h.handle)}">${avatar(h, 36, { halo: true })}<span class="who"><strong>${esc(h.name)}</strong><span>${h.online ? 'là en ce moment' : h.presentAt ? `vu·e il y a ${timeAgo(h.presentAt).replace("à l'instant", 'un instant')}` : 'pas encore passé·e'}</span></span>${h.online ? '<span class="dot-live" aria-label="en ligne"></span>' : ''}</a>`
      )
      .join('') + invite;
}

/** Redessine la bannière de budget à partir de state.me.budget. */
function renderBudgetBanner() {
  $$('[data-budget-banner]').forEach((b) => b.remove());
  $('[data-banners]')?.insertAdjacentHTML('afterbegin', budgetBanner());
}

// Après la remise à zéro, le serveur reprend sans rien émettre : l'onglet reste ouvert avec une bannière d'arrêt.
// Il redemande donc l'état du budget à l'heure annoncée (setTimeout plafonne à ~24 jours).
let budgetTimer = null;
function watchBudgetReset() {
  clearTimeout(budgetTimer);
  const at = Date.parse(state.me?.budget?.resetsAt);
  if (!state.me?.budget?.blocked || !Number.isFinite(at)) return;
  const delay = Math.min(Math.max(at - Date.now(), 0) + 2000, 2 ** 31 - 1);
  budgetTimer = setTimeout(async () => {
    try {
      const me = await api.get('/auth/me');
      state.me.budget = me.budget;
      renderBudgetBanner();
      if (!me.budget?.blocked) toast('Le budget IA est remis à zéro : la bulle reprend la parole.', { timeout: 6000 });
    } catch {}
    // Toujours à l'arrêt (plafond encore atteint, réponse perdue) : nouvel essai, sans boucle serrée.
    if (state.me?.budget?.blocked) {
      const next = Date.parse(state.me.budget.resetsAt);
      state.me.budget.resetsAt = new Date(Math.max(next, Date.now() + 60_000)).toISOString();
      watchBudgetReset();
    }
  }, delay);
}

function clearLiveTimers() {
  clearTimeout(budgetTimer);
  budgetTimer = null;
  clearTimeout(personasRefreshTimer);
  personasRefreshTimer = null;
  clearTimeout(streamRetryTimer);
  streamRetryTimer = null;
  typingTimers.forEach((t) => clearTimeout(t));
  typingTimers.clear();
}

/** Le même moteur, dans la liste active et dans celle des clés personnelles. */
const engineRows = (keyId) => [...(state.me.keys || []), ...(state.me.ownKeys || [])].filter((k) => k.id === keyId);

/** Clés ou droits changés ailleurs : on relit l'état sans toucher à la page en cours, sauf si l'on n'a plus d'IA du tout. */
async function refreshEngines() {
  const seq = ++refreshEnginesSeq;
  const session = sessionSeq;
  const hostId = state.me?.bubble?.host?.id;
  try {
    const had = !!state.me?.ai;
    const next = await api.get('/auth/me');
    if (
      seq !== refreshEnginesSeq ||
      session !== sessionSeq ||
      !state.me ||
      state.me.bubble?.host?.id !== hostId ||
      next?.bubble?.host?.id !== hostId
    ) {
      return;
    }
    state.me = next;
    if (had && !state.me.ai) return route();
    renderBudgetBanner();
    if (!state.me.keys.some((k) => k.status === 'error')) $$('[data-ai-banner]').forEach((b) => b.remove());
  } catch {}
}

/** Recharge le profil (rôle changé, bulle quittée…) et redessine. */
async function reloadMe() {
  const seq = sessionSeq;
  try {
    const next = await api.get('/auth/me');
    if (seq !== sessionSeq || !state.me) return;
    state.me = next;
    state.personas = [];
    clearLiveTimers();
    watchBudgetReset();
    $('.shell')?.remove();
    route();
  } catch {}
}

/** Non lus du lecteur RSS : un repère discret, pas une alerte. */
export function setArticlesBadge(n) {
  if (n === undefined || n === null) return;
  if (state.me) state.me.counts.unreadArticles = n;
  const b = $('[data-badge-articles]');
  if (!b) return;
  b.hidden = !n;
  b.textContent = n > 999 ? '999+' : n;
}

function setBadge(n) {
  const b = $('[data-badge]');
  if (!b) return;
  b.hidden = !n;
  b.textContent = n > 99 ? '99+' : n;
}

function renderCloud(interests = [], grew = null) {
  const el = $('[data-cloud]');
  if (!el) return;
  const hint = $('[data-cloud-hint]');
  if (!interests.length) {
    el.innerHTML = '';
    hint.textContent = 'Publie ton premier post : les sujets qui te passionnent apparaîtront ici, et les membres s’y accorderont.';
    return;
  }
  hint.textContent = 'Plus un sujet est proche de toi, plus il compte dans ton fil. Ils bougent avec ce que tu publies et ce que tu aimes.';
  drawBubble(el, interests, grew);
}

export async function refreshPersonas() {
  const me = state.me;
  const el = $('[data-online]');
  try {
    const { personas } = await api.get('/personas');
    if (me !== state.me) return;
    state.personas = personas;
    if (!el) return;
    if (!personas.length) {
      el.innerHTML = '<p class="aside-hint">Les membres de ta bulle arrivent…</p>';
      return;
    }
    el.innerHTML = personas
      .slice(0, 6)
      .map((p) => {
        const recent = Date.now() - parseTime(p.lastActiveAt).getTime() < 20 * 60_000;
        const ago = timeAgo(p.lastActiveAt);
        const line = recent ? (ago === "à l'instant" ? "actif à l'instant" : `actif il y a ${ago}`) : esc(p.bio);
        return `<a href="#/@${esc(p.handle)}">${avatar(p, 36)}<span class="who"><strong>${esc(p.name)}</strong><span>${line}</span></span>${recent ? '<span class="dot-live" aria-label="actif"></span>' : ''}</a>`;
      })
      .join('');
  } catch {}
}

// ---------------------------------------------------------------- temps réel
let likeToastAt = 0;
let personasRefreshTimer = null;
const typingTimers = new Map();

/** Une rafale d'événements (casting de dix membres, vague de commentaires) ne relit la liste qu'une fois. Un événement ne repousse pas la relecture déjà prévue. */
function refreshPersonasSoon() {
  personasRefreshTimer ??= setTimeout(() => {
    personasRefreshTimer = null;
    refreshPersonas();
  }, 1500);
}

function showTyping(postId, persona) {
  $$(`[data-post-id="${postId}"] [data-typing]`).forEach((el) => {
    el.innerHTML = typingHtml(persona);
    el.hidden = false;
  });
  clearTimeout(typingTimers.get(postId));
  typingTimers.set(postId, setTimeout(() => hideTyping(postId), 60_000));
}
function hideTyping(postId) {
  $$(`[data-post-id="${postId}"] [data-typing]`).forEach((el) => (el.hidden = true));
}

function bump(el, value) {
  if (!el) return;
  el.textContent = value ? nf(value) : '';
  el.classList.remove('tick');
  void el.offsetWidth;
  el.classList.add('tick');
}

function connectStream() {
  clearTimeout(streamRetryTimer);
  streamRetryTimer = null;
  stream?.close();
  const current = new EventSource('api/stream');
  stream = current;
  current.onerror = () => {
    if (current !== stream || current.readyState !== EventSource.CLOSED || !state.me || streamRetryTimer) return;
    streamRetryTimer = setTimeout(async () => {
      streamRetryTimer = null;
      if (current !== stream || !state.me) return;
      try {
        await api.get('/auth/me');
        if (current === stream && state.me) connectStream();
      } catch (err) {
        if (current !== stream || !state.me) return;
        if (err?.status === 401) signedOut();
        else connectStream();
      }
    }, 8_000);
  };
  const on = (type, fn) =>
    stream.addEventListener(type, (e) => {
      const data = JSON.parse(e.data);
      fn?.(data);
      dispatchLive(type, data);
    });

  on('like', (d) => {
    const sel = d.commentId ? `[data-comment-id="${d.commentId}"] [data-like-count]` : `[data-post-id="${d.postId}"] .post-actions [data-like-count]`;
    $$(sel).forEach((el) => bump(el, d.likeCount));
  });
  on('typing', (d) => showTyping(d.postId, d.persona));
  on('comment:new', (d) => {
    hideTyping(d.postId);
    $$(`[data-post-id="${d.postId}"] [data-comment-count]`).forEach((el) => bump(el, d.commentCount));
    refreshPersonasSoon();
  });
  on('notification', ({ notification: n, unread }) => {
    setBadge(location.hash === '#/notifications' ? 0 : unread);
    const who = n.persona ? `<b>${esc(n.persona.name)}</b>` : 'Quelqu’un';
    if (n.type === 'mention') toast(`${who} parle de toi`, { author: n.persona, timeout: 6000 });
    else if (n.type === 'share') toast(`${who} veut te montrer un post${n.note ? ` : « ${esc(n.note)} »` : ''}`, { author: n.persona, timeout: 7000 });
    else if (n.type === 'join') toast(`${who} a rejoint ta bulle`, { author: n.persona, timeout: 6000 });
    else if (n.type === 'comment') toast(`${who} a commenté ton post`, { author: n.persona });
    else if (n.type === 'reply') toast(`${who} t’a répondu`, { author: n.persona });
    else if (n.type === 'follow') toast(`${who} s’est abonné·e à toi`, { author: n.persona });
    else if (n.type === 'like' && Date.now() - likeToastAt > 12_000) {
      likeToastAt = Date.now();
      toast(`${who} a aimé ton post`, { author: n.persona, timeout: 3000 });
    }
  });
  on('interests', ({ interests }) => {
    const before = new Map((state.me.interests || []).map((i) => [i.topic, i.weight]));
    const grew = interests.filter((i) => (before.get(i.topic) || 0) < i.weight).map((i) => i.topic);
    state.me.interests = interests;
    renderCloud(interests, grew);
  });
  on('persona:new', (p) => {
    state.personas = [p, ...state.personas.filter((x) => x.id !== p.id)];
    refreshPersonasSoon();
  });
  on('me', (d) => {
    if (d.followerCount !== undefined) state.me.user.followerCount = d.followerCount;
  });
  on('ai:error', ({ keyId, label, message }) => {
    const rows = engineRows(keyId);
    if (message && rows[0]?.lastError !== message) toast(`${esc(label)} : ${esc(message)}`, { error: true, timeout: 7000 });
    for (const k of rows) Object.assign(k, { status: 'error', ...(message ? { lastError: message } : {}) });
  });
  on('ai:ok', ({ keyId }) => {
    for (const k of engineRows(keyId)) Object.assign(k, { status: 'ok', lastError: null });
    if (!state.me.keys?.some((x) => x.status === 'error')) $$('[data-ai-banner]').forEach((b) => b.remove());
  });
  // Plafond de dépense : alerte à 80 %, arrêt au plafond, reprise quand l'hôte le relève.
  on('ai:budget', ({ blocked, warn, resetsAt }) => {
    const was = state.me.budget?.blocked;
    state.me.budget = { ...state.me.budget, blocked, warn, resetsAt };
    const mine = state.me.aiSource !== 'host';
    const what = (k) => ({ daily: 'du jour', monthly: 'du mois', instance: 'de l’instance' })[k];
    if (blocked && blocked !== was) {
      toast(mine ? `Budget IA ${what(blocked)} atteint : les membres IA se taisent ${untilText(resetsAt)}.` : `La bulle se tait ${untilText(resetsAt)} : budget IA atteint.`, { error: true, timeout: 8000 });
    } else if (warn && !blocked && mine) {
      toast(`Plus de 80 % du budget IA ${what(warn)} est dépensé.`, { timeout: 6000 });
    }
    renderBudgetBanner();
    watchBudgetReset();
  });
  on('post:new');
  on('brainstorm');
  on('articles', ({ unread }) => setArticlesBadge(unread));
  // La bulle partagée : arrivées, départs, rôle changé, contenus retirés par leur auteur ou un hôte.
  on('human:join', ({ human }) => {
    state.me.bubble.humans = [...state.me.bubble.humans.filter((h) => h.id !== human.id), human];
    renderHumans();
  });
  on('human:leave', ({ id }) => {
    state.me.bubble.humans = state.me.bubble.humans.filter((h) => h.id !== id);
    renderHumans();
  });
  on('bubble:left', () => {
    clearOfflineArticles();
    toast('Tu n’es plus dans cette bulle. Tu as maintenant la tienne : choisis ton moteur IA pour la faire vivre.', { timeout: 8000 });
    reloadMe();
  });
  on('me:refresh', reloadMe);
  on('ai:changed', refreshEngines);
  on('bubble', ({ name }) => {
    if (state.me.bubble) state.me.bubble.name = name;
  });
  on('config:updated', ({ publicConfig }) => {
    if (!publicConfig) return;
    if (state.me) state.me.config = publicConfig;
    applyPublicConfig(publicConfig);
  });
  on('post:removed', ({ postId }) => $$(`.post[data-post-id="${postId}"]:not(.is-detail)`).forEach((el) => el.remove()));
  on('post:poll', ({ postId, poll }) => {
    $$(`[data-post-id="${postId}"] [data-poll]`).forEach((el) => {
      // Préserve le vote local déjà affiché sur cet onglet.
      const voted = el.querySelector('.poll-opt.is-voted');
      const opt = voted ? Number(voted.dataset.opt) : null;
      el.outerHTML = pollBlock({ ...poll, myVote: Number.isInteger(opt) ? opt : null });
    });
  });
  on('reaction', ({ postId, commentId, reactions }) => {
    const sel = commentId ? `[data-comment-id="${commentId}"] [data-reactions]` : `[data-post-id="${postId}"] > .post-body > [data-reactions]`;
    $$(sel).forEach((el) => {
      // Préserve l'état local "mine" déjà présent sur le DOM de cet onglet.
      const mine = new Set([...el.querySelectorAll('.react-pill.is-mine')].map((b) => b.dataset.emoji));
      el.outerHTML = reactionsBar(reactions.map((r) => ({ ...r, mine: mine.has(r.emoji) })));
    });
  });
  on('comment:removed', ({ postId, removed, commentCount }) => {
    removed.forEach((id) => $(`[data-comment-id="${id}"]`)?.remove());
    $$(`[data-post-id="${postId}"] [data-comment-count]`).forEach((el) => bump(el, commentCount));
  });
  on('nudge', ({ by }) => toast(`${esc(by)} a réveillé la bulle.`, { timeout: 3000 }));
}

// ---------------------------------------------------------------- actions globales
async function toggleLike(btn, path) {
  const pressed = btn.getAttribute('aria-pressed') === 'true';
  btn.setAttribute('aria-pressed', String(!pressed));
  btn.classList.toggle('pop', !pressed);
  try {
    const { liked, likeCount } = await api.post(path);
    btn.setAttribute('aria-pressed', String(liked));
    btn.querySelector('[data-like-count]').textContent = likeCount ? nf(likeCount) : '';
  } catch (err) {
    btn.setAttribute('aria-pressed', String(pressed));
    toastError(err);
  }
}

// Échap referme un menu de réactions ou un sélecteur de ton ouvert sans déclencher le retour arrière de keyboard.js.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('dialog[open]')) return;
  const openMenus = $$('[data-react-menu]:not([hidden])');
  const openTones = $$('.tone-pick');
  if (!openMenus.length && !openTones.length) return;
  e.preventDefault();
  const activeMenu = openMenus.find((m) => m.contains(document.activeElement));
  openMenus.forEach((m) => (m.hidden = true));
  activeMenu?.parentElement?.querySelector('[data-action="react-menu"]')?.focus();
  openTones.forEach((picker) => {
    const hadFocus = picker.contains(document.activeElement);
    const btn = picker.closest('.comment-body')?.querySelector('[data-action="tone"]');
    picker.remove();
    btn?.setAttribute('aria-expanded', 'false');
    if (hadFocus) btn?.focus();
  });
});

app.addEventListener('click', async (e) => {
  if (!e.target.closest('.react-picker-wrap')) $$('[data-react-menu]').forEach((m) => (m.hidden = true));
  const action = e.target.closest('[data-action]');
  if (action) {
    const postEl = action.closest('[data-post-id]');
    const commentEl = action.closest('[data-comment-id]');
    switch (action.dataset.action) {
      case 'like-post':
        e.stopPropagation();
        return toggleLike(action, `/posts/${postEl.dataset.postId}/like`);
      case 'like-comment':
        return toggleLike(action, `/posts/comments/${commentEl.dataset.commentId}/like`);
      case 'delete-post': {
        e.stopPropagation();
        if (!confirm('Supprimer ce post et ses commentaires ?')) return;
        action.disabled = true;
        try {
          await api.del(`/posts/${postEl.dataset.postId}`);
          if (location.hash.startsWith('#/post/')) return go('#/');
          $$(`[data-post-id="${postEl.dataset.postId}"]`).forEach((el) => el.remove());
          toast('Post supprimé');
        } catch (err) {
          action.disabled = false;
          toastError(err);
        }
        return;
      }
      case 'edit-post': {
        e.stopPropagation();
        const id = postEl.dataset.postId;
        try {
          const { post } = await api.get(`/posts/${id}`);
          const detail = postEl.classList.contains('is-detail');
          editInPlace(postEl.querySelector('[data-text]'), {
            value: post.content,
            max: 1000,
            save: async (content) => (await api.patch(`/posts/${id}`, { content })).post,
            onDone: (updated) => (postEl.outerHTML = postCard(updated, { detail })),
          });
        } catch (err) {
          toastError(err);
        }
        return;
      }
      case 'hide-post': {
        e.stopPropagation();
        const id = postEl.dataset.postId;
        try {
          const { topics } = await api.post(`/posts/${id}/hide`);
          const card = postEl.cloneNode(true);
          if (!location.hash.startsWith('#/post/')) postEl.replaceWith(Object.assign(document.createElement('div'), { className: 'hidden-note', innerHTML: `<p>Post écarté de ton fil${topics.length ? ` : tu verras moins de « ${esc(topics.slice(0, 2).join(' », « '))} »` : ''}.</p><button class="btn btn-ghost btn-small" type="button" data-undo-hide="${esc(id)}">Annuler</button>` }));
          document.querySelector(`[data-undo-hide="${id}"]`)?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            btn.disabled = true;
            try {
              await api.post(`/posts/${id}/hide`, { undo: true });
              btn.closest('.hidden-note').replaceWith(card);
            } catch (err) {
              btn.disabled = false;
              toastError(err);
            }
          });
          if (location.hash.startsWith('#/post/')) toast('Noté : tu verras moins de posts de ce genre.');
        } catch (err) {
          toastError(err);
        }
        return;
      }
      // Sous un commentaire qui t'est adressé : régler le ton du membre envers toi, sur le moment.
      case 'tone': {
        const open = commentEl.querySelector('.tone-pick');
        if (open) {
          open.remove();
          action.setAttribute('aria-expanded', 'false');
          return;
        }
        action.setAttribute('aria-expanded', 'true');
        action.closest('.comment-actions').insertAdjacentHTML(
          'afterend',
          `<div class="tone-pick" role="group" aria-label="Le ton de ${esc(action.dataset.name)} envers toi">
            <button class="btn btn-quiet btn-small" type="button" data-action="tone-step" data-step="1">Plus doux avec moi</button>
            <button class="btn btn-quiet btn-small" type="button" data-action="tone-step" data-step="-1">Plus dur avec moi</button>
            <a class="btn btn-ghost btn-small" href="#/@${esc(action.dataset.handle || '')}" data-tone-more>Sa relation avec toi</a>
          </div>`
        );
        return;
      }
      case 'tone-step': {
        const btn = commentEl.querySelector('[data-action="tone"]');
        try {
          await api.put(`/personas/${encodeURIComponent(btn.dataset.persona)}/relation`, { step: Number(action.dataset.step) });
          const first = btn.dataset.name.split(' ')[0];
          toast(`Noté : ${esc(first)} ${Number(action.dataset.step) > 0 ? 'adoucira' : 'durcira'} son ton avec toi.`);
          commentEl.querySelector('.tone-pick')?.remove();
          btn.setAttribute('aria-expanded', 'false');
        } catch (err) {
          toastError(err);
        }
        return;
      }
      case 'send-post':
        e.stopPropagation();
        return (await import('./views/circle.js')).openSendDialog(postEl.dataset.postId);
      case 'bookmark-post': {
        e.stopPropagation();
        const id = postEl.dataset.postId;
        try {
          const { bookmarked } = await api.post(`/posts/${id}/bookmark`);
          action.setAttribute('aria-pressed', String(bookmarked));
          action.classList.toggle('is-saved', bookmarked);
          toast(bookmarked ? 'Post enregistré.' : 'Retiré des posts enregistrés.');
        } catch (err) {
          toastError(err);
        }
        return;
      }
      case 'vote-poll': {
        e.stopPropagation();
        const id = postEl.dataset.postId;
        action.disabled = true;
        try {
          const { poll } = await api.post(`/posts/${id}/vote`, { optionIndex: Number(action.dataset.opt) });
          $$(`[data-post-id="${id}"] [data-poll]`).forEach((el) => (el.outerHTML = pollBlock(poll)));
        } catch (err) {
          action.disabled = false;
          toastError(err);
        }
        return;
      }
      case 'react-menu': {
        e.stopPropagation();
        const menu = action.parentElement.querySelector('[data-react-menu]');
        const open = menu.hidden;
        $$('[data-react-menu]').forEach((m) => (m.hidden = true));
        menu.hidden = !open;
        return;
      }
      case 'react': {
        e.stopPropagation();
        const emoji = action.dataset.emoji;
        const box = action.closest('[data-reactions]');
        box?.querySelectorAll('[data-react-menu]').forEach((m) => (m.hidden = true));
        const path = commentEl ? `/posts/comments/${commentEl.dataset.commentId}/react` : `/posts/${postEl.dataset.postId}/react`;
        try {
          const { reactions } = await api.post(path, { emoji });
          if (box) box.outerHTML = reactionsBar(reactions);
        } catch (err) {
          toastError(err);
        }
        return;
      }
      case 'skip':
        return $('#view')?.focus();
      case 'shortcuts':
        return document.dispatchEvent(new Event('solocial:shortcuts'));
      case 'back':
        return history.length > 1 ? history.back() : go('#/');
      case 'nudge':
        try {
          action.disabled = true;
          await api.post('/life/nudge');
          toast('Ta bulle se réveille. Les premières réactions arrivent dans quelques secondes.');
        } catch (err) {
          toastError(err);
        } finally {
          setTimeout(() => (action.disabled = false), 20_000);
        }
        return;
    }
  }
  const open = e.target.closest('[data-open]');
  if (open && !e.target.closest('a, button, [data-stop], textarea, input')) {
    if (window.getSelection()?.toString()) return;
    go(`#/post/${open.dataset.postId}`);
  }
});

// Images d'articles cassées : on les retire proprement.
document.addEventListener(
  'error',
  (e) => {
    if (e.target.tagName !== 'IMG') return;
    if (e.target.closest('.article')) {
      e.target.closest('.article').classList.add('no-img');
      e.target.remove();
    } else if (e.target.closest('.art, .reader')) e.target.remove();
  },
  true
);

// Qui est là parmi les proches : rafraîchi de temps en temps (une simple lecture, qui ne réveille pas la bulle).
setInterval(() => {
  const me = state.me;
  if (!me?.bubble || !$('[data-humans]') || document.hidden) return;
  api
    .get('/bubble')
    .then((b) => {
      if (me !== state.me || !state.me?.bubble) return;
      state.me.bubble.humans = b.humans.map(({ posts, followers, ...rest }) => rest);
      renderHumans();
    })
    .catch(() => {});
}, 90_000);

// Les "il y a 3 min" restent justes.
setInterval(() => $$('[data-time]').forEach((t) => (t.textContent = timeAgo(t.getAttribute('datetime')))), 60_000);

// ---------------------------------------------------------------- démarrage
// Le thème enregistré sur le compte l'emporte sur celui mémorisé par ce navigateur.
const syncAppearance = () => state.me?.user && applyAppearance(state.me.user.appearance || DEFAULT_APPEARANCE);

/** Applique la configuration publique dynamique sans rechargement de page (utilisé aussi par la prévisualisation admin). */
export function applyPublicConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return;
  const appName = cfg['content.appName'] || 'Solocial';
  document.title = appName;
  const root = document.documentElement;
  root.toggleAttribute('data-compact', !!cfg['appearance.compactMode']);
  root.toggleAttribute('data-no-anim', cfg['appearance.enableAnimations'] === false);
  const footer = $('[data-config-footer]');
  if (footer) {
    const notice = String(cfg['content.footerNotice'] || '').trim();
    footer.textContent = notice;
    footer.hidden = !notice;
  }
  const existing = $('[data-config-banner]');
  const bannerText = String(cfg['content.announcementBanner'] || '').trim();
  const stage = $('#view');
  if (bannerText && stage) {
    if (existing) {
      const p = existing.querySelector('p');
      if (p) p.textContent = bannerText;
    } else {
      stage.insertAdjacentHTML('beforebegin', `<div class="banner config-banner" role="status" data-config-banner>${icon.alert}<p>${esc(bannerText)}</p></div>`);
    }
  } else if (existing) {
    existing.remove();
  }
}

export async function signedIn(me) {
  sessionSeq++;
  state.me = me;
  syncAppearance();
  applyPublicConfig(me.config);
  watchBudgetReset();
  connectStream();
  startPresence();
  route();
}

startKeyboard();

onPresence((awake) => document.body.classList.toggle('is-asleep', !awake));

export function signedOut() {
  sessionSeq++;
  routeSeq++;
  cleanup?.();
  cleanup = null;
  stream?.close();
  stream = null;
  clearLiveTimers();
  likeToastAt = 0;
  stopPresence();
  clearOfflineArticles();
  document.body.classList.remove('is-asleep');
  state.me = null;
  state.personas = [];
  state.providers = null;
  app.innerHTML = '';
  applyAppearance(DEFAULT_APPEARANCE);
  go('#/');
}

export const setMe = (me) => {
  state.me = me;
  watchBudgetReset();
  setBadge(me.counts.unread);
  renderHumans();
};
export { setBadge, isMe };

window.addEventListener('hashchange', route);

(async function boot() {
  try {
    state.me = await api.get('/auth/me');
    syncAppearance();
    applyPublicConfig(state.me.config);
    watchBudgetReset();
    connectStream();
    // Session déjà ouverte (rechargement de la page) : la présence doit repartir, sinon la bulle dort.
    startPresence();
  } catch (err) {
    state.me = null;
    if (err?.status === 401) clearOfflineArticles();
  }
  route();
})();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const register = () => navigator.serviceWorker.register('sw.js').catch(() => {});
    if ('requestIdleCallback' in window) requestIdleCallback(register, { timeout: 2000 });
    else setTimeout(register, 1000);
  }, { once: true });
}
