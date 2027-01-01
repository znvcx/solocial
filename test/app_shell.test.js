// Coquille du navigateur : routes, temps réel, actions globales et profils, avec app.js chargé tel quel
// dans un DOM simulé (linkedom). Les tests se suivent : une seule session, comme dans un onglet.
import { test, mock, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';

const flush = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => {
  for (let i = 0; i < 20; i++) await flush();
};
async function until(cond, what) {
  const end = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`Jamais arrivé : ${what}`);
    await flush();
  }
}

const dom = parseHTML('<!doctype html><html><head></head><body><div id="app"></div><div id="toasts"></div></body></html>');
const { document } = dom;
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const win = new EventTarget();
Object.assign(win, { matchMedia: () => ({ matches: false, addEventListener() {} }), scrollTo() {}, getSelection: () => '' });

// Comme un navigateur : changer le hash déclenche « hashchange ».
let hash = '#/moi';
const location = {
  origin: 'http://localhost',
  pathname: '/',
  get hash() {
    return hash;
  },
  set hash(v) {
    if (v === hash) return;
    hash = v;
    win.dispatchEvent(new Event('hashchange'));
  },
};

const streams = [];
class FakeEventSource {
  static CLOSED = 2;
  readyState = 1;
  closed = false;
  handlers = new Map();
  constructor() {
    streams.push(this);
  }
  addEventListener(type, fn) {
    this.handlers.set(type, fn);
  }
  close() {
    this.closed = true;
  }
}
const emit = (type, data) => streams.at(-1).handlers.get(type)({ data: JSON.stringify(data) });

const TIME = '2024-05-02 10:00:00';
const ZOE = { id: 'p-zoe', type: 'persona', handle: 'zoe', name: 'Zoé <b>', avatarSeed: 'z', bio: 'Lit tout', interests: ['vélo'], lastActiveAt: TIME };
const LEO = { id: 'u2', type: 'user', handle: 'leo', name: 'Léo Petit', avatarSeed: 'l', online: false, presentAt: null };
const ME = { id: 'u1', type: 'user', handle: 'alix', name: 'Alix', avatarSeed: 'a', bio: '', followerCount: 1, createdAt: TIME };
const post = (id, author = ZOE, extra = {}) => ({ id, author, content: `Texte ${id}`, createdAt: TIME, liked: false, likeCount: 2, commentCount: 1, reactions: [], ...extra });
const me = (extra = {}) => ({
  user: { ...ME },
  ai: { provider: 'demo' },
  aiSource: 'own',
  keys: [{ id: 'k1', label: 'Moteur', status: 'ok', lastError: null }],
  ownKeys: [{ id: 'k1', label: 'Moteur', status: 'ok', lastError: null }],
  interests: [{ topic: 'vélo', weight: 2 }],
  counts: { unread: 3, unreadArticles: 0, feeds: 0, posts: 0, personas: 1 },
  bubble: { name: 'Chez Alix', isOwner: true, isAdmin: true, host: { id: 'u1', name: 'Alix' }, humans: [{ ...ME, online: true }, LEO] },
  ...extra,
});

// Réponses de l'API : « MÉTHODE chemin » → valeur, ou fonction du corps. fail() répond une erreur HTTP.
class Fail {
  constructor(status, error) {
    Object.assign(this, { status, error });
  }
}
const fail = (status, error) => new Fail(status, error);
const answers = {
  'GET /auth/me': () => me(),
  'GET /personas': { personas: [ZOE] },
  'GET /me/posts': { posts: [post('a1', ME), post('a2'), post('a3', ZOE, { poll: { options: ['Oui', 'Non'], counts: [1, 0], totalVotes: 1, myVote: null } })] },
  'GET /interests': { interests: [{ topic: 'vélo', weight: 2 }, { topic: '<jazz>', weight: 1 }] },
};
const calls = [];
const called = (key) => calls.filter((c) => c.key === key);

let state;
before(async () => {
  // Minuteurs simulés avant le chargement : ceux d'app.js ne retiennent pas le processus.
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const storage = new Map();
  const globals = {
    window: win,
    document,
    location,
    history: { length: 1 },
    CustomEvent: dom.CustomEvent,
    HashChangeEvent: class extends Event {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) },
    EventSource: FakeEventSource,
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    confirm: () => true,
    fetch: async (url, { method, body }) => {
      const key = `${method} ${url.slice('api'.length)}`;
      const data = body === undefined ? undefined : JSON.parse(body);
      calls.push({ key, body: data });
      const a = answers[key];
      const out = (await (typeof a === 'function' ? a(data) : a)) ?? {};
      const failed = out instanceof Fail;
      return new Response(JSON.stringify(failed ? { error: out.error } : out), { status: failed ? out.status : 200, headers: { 'content-type': 'application/json' } });
    },
  };
  for (const [k, value] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  await import('../public/js/app.js');
  ({ state } = await import('../public/js/state.js'));
  await openProfile();
});
after(() => mock.timers.reset());

const fire = (el, type, props = {}) => {
  const e = Object.assign(new dom.Event(type, { bubbles: true, cancelable: true }), props);
  el.dispatchEvent(e);
  return e;
};
const click = async (el) => {
  assert.ok(el, 'élément à cliquer');
  fire(el, 'click');
  await settle();
};
const ready = () => $('#view') && !$('#view').hasAttribute('aria-busy');
async function visit(to) {
  location.hash = to;
  await settle();
}
/** Mon profil, redessiné : trois posts sur lesquels agir. */
async function openProfile() {
  if (hash === '#/moi') win.dispatchEvent(new Event('hashchange'));
  else location.hash = '#/moi';
  await until(() => ready() && $('[data-profile-tabs]'), 'mon profil');
  await settle();
  $('#toasts').innerHTML = '';
  calls.length = 0;
}
const toasts = () => $$('#toasts .toast p').map((p) => p.innerHTML);
const inPost = (id, sel) => $(`[data-post-id="${id}"] ${sel}`);

// ---------------------------------------------------------------- routes

test('routes : page en erreur, lien d’invitation et lien de réinitialisation', async () => {
  answers['GET /personas/inconnu'] = fail(404, 'Membre <i>introuvable</i>');
  await visit('#/@inconnu');
  assert.match($('#view').textContent, /ne s'est pas chargée/);
  assert.equal($('#view i'), null, 'le message d’erreur est échappé');
  assert.equal($('#view').hasAttribute('aria-busy'), false);

  await visit('#/rejoindre/jeton-assez-long-pour-etre-valide');
  assert.match($('#app').textContent, /déjà connecté/);

  answers['GET /auth/reset/abc'] = { name: 'Alix' };
  await visit('#/reinitialiser/abc');
  assert.match($('#app').textContent, /Nouveau mot de passe pour Alix/);
  assert.ok($('[data-reset]'));
});

test('routes : une page lente n’écrase pas celle ouverte entre-temps', async () => {
  let answer;
  answers['GET /personas/lente'] = () => new Promise((r) => (answer = r));
  await visit('#/@lente');
  assert.ok(answer, 'lecture en cours');
  await openProfile();
  answer(fail(500, 'Trop tard'));
  await settle();
  assert.ok($('[data-profile-tabs]'), 'mon profil est toujours là');
  assert.doesNotMatch($('#app').textContent, /Trop tard/);
});

test('routes : sans moteur, l’hôte est envoyé à l’accueil, pas un proche', async () => {
  const { ai, bubble } = state.me;
  state.me.ai = null;
  state.me.bubble = { ...bubble, isOwner: false };
  await openProfile();
  assert.equal(hash, '#/moi');

  state.me.bubble = bubble;
  win.dispatchEvent(new Event('hashchange'));
  assert.equal(hash, '#/bienvenue/1');
  state.me.ai = ai;
  await settle();
  await openProfile();
});

test('routes : la question à l’administrateur passe seule, et « plus tard » rend la page', async () => {
  answers['GET /admin/instance/telemetry'] = fail(500, 'Panne');
  state.me.telemetryAsk = true;
  win.dispatchEvent(new Event('hashchange'));
  await settle();
  assert.equal($('.shell'), null, 'rien d’autre à l’écran');
  await click($('.onboard-card button'));
  assert.equal(state.me.telemetryAsk, false);
  await until(() => $('[data-profile-tabs]'), 'retour à la page demandée');
});

// ---------------------------------------------------------------- coquille

test('panneau : proches en ligne d’abord, arrivée et départ en direct, invitation réservée aux hôtes', async () => {
  await openProfile();
  const names = () => $$('[data-humans] strong').map((s) => s.textContent);
  assert.deepEqual(names(), ['Léo Petit']);
  assert.match($('[data-humans]').textContent, /pas encore passé/);

  const ana = { id: 'u3', type: 'user', handle: 'ana', name: 'Ana', avatarSeed: 'n', online: true };
  emit('human:join', { human: ana });
  emit('human:join', { human: ana });
  assert.deepEqual(names(), ['Ana', 'Léo Petit'], 'en ligne d’abord, sans doublon');
  assert.equal($$('[data-humans] .dot-live').length, 1);

  emit('human:leave', { id: 'u3' });
  emit('human:leave', { id: 'u2' });
  assert.match($('[data-humans]').textContent, /n’a que toi/);
  assert.ok($('[data-humans] a[href="#/proches"]'));
  state.me.bubble.isAdmin = false;
  emit('human:leave', { id: 'personne' });
  assert.equal($('[data-humans] a[href="#/proches"]'), null);
  state.me.bubble.isAdmin = true;
  emit('human:join', { human: LEO });
});

test('un sujet de la bulle mène à ses posts, au clavier comme à la souris', async () => {
  await openProfile();
  emit('interests', { interests: [{ topic: 'vélo', weight: 2 }, { topic: 'jazz', weight: 3 }] });
  assert.deepEqual(state.me.interests.map((i) => i.topic), ['vélo', 'jazz']);
  assert.deepEqual($$('[data-cloud] .bub.grew').map((b) => b.dataset.topic), ['jazz'], 'seul le sujet qui a grossi est animé');

  answers[`GET /posts?topic=${encodeURIComponent('vélo')}`] = { posts: [post('v1')] };
  const velo = $$('[data-cloud] .bub').find((b) => b.dataset.topic === 'vélo');
  assert.equal(fire(velo, 'keydown', { key: 'a' }).defaultPrevented, false);
  assert.equal(hash, '#/moi');
  assert.equal(fire(velo, 'keydown', { key: 'Enter' }).defaultPrevented, true);
  assert.equal(hash, `#/sujet/${encodeURIComponent('vélo')}`);
  await until(() => ready() && $('#view [data-list] [data-post-id="v1"]'), 'les posts du sujet');
  assert.match($('#view h1').textContent, /Sujet : vélo/);
  await openProfile();
});

// ---------------------------------------------------------------- temps réel

test('temps réel : compteurs, réactions et sondage gardent ce que j’ai choisi', async () => {
  await openProfile();
  emit('like', { postId: 'a2', likeCount: 1234 });
  assert.equal(inPost('a2', '[data-like-count]').textContent.replace(/\s/g, ''), '1234');
  assert.equal(inPost('a1', '[data-like-count]').textContent, '2', 'les autres posts ne bougent pas');
  emit('like', { postId: 'a2', likeCount: 0 });
  assert.equal(inPost('a2', '[data-like-count]').textContent, '', 'zéro ne s’affiche pas');

  emit('typing', { postId: 'a2', persona: ZOE });
  assert.equal(inPost('a2', '[data-typing]').hidden, false);
  emit('comment:new', { postId: 'a2', commentCount: 5 });
  assert.equal(inPost('a2', '[data-typing]').hidden, true);
  assert.equal(inPost('a2', '[data-comment-count]').textContent, '5');
  emit('comment:removed', { postId: 'a2', removed: ['absent'], commentCount: 4 });
  assert.equal(inPost('a2', '[data-comment-count]').textContent, '4');

  // Ma réaction et mon vote ne figurent pas dans l'événement diffusé à tous.
  answers['POST /posts/a2/react'] = ({ emoji }) => ({ reactions: [{ emoji, count: 1, mine: true }] });
  await click(inPost('a2', '.react-menu [data-emoji="🔥"]'));
  emit('reaction', { postId: 'a2', reactions: [{ emoji: '🔥', count: 2 }, { emoji: '👏', count: 1 }] });
  assert.deepEqual($$('[data-post-id="a2"] .react-pill').map((b) => [b.dataset.emoji, b.classList.contains('is-mine')]), [['🔥', true], ['👏', false]]);

  answers['POST /posts/a3/vote'] = ({ optionIndex }) => ({ poll: { options: ['Oui', 'Non'], counts: [1, 1], totalVotes: 2, myVote: optionIndex } });
  await click(inPost('a3', '[data-opt="1"]'));
  assert.deepEqual(called('POST /posts/a3/vote')[0].body, { optionIndex: 1 });
  emit('post:poll', { postId: 'a3', poll: { options: ['Oui', 'Non'], counts: [3, 1], totalVotes: 4 } });
  assert.equal(inPost('a3', '.poll-opt.is-voted').dataset.opt, '1');
  assert.match(inPost('a3', '.poll-meta').textContent, /4 votes/);

  emit('post:removed', { postId: 'a3' });
  assert.equal($('[data-post-id="a3"]'), null);
});

test('notifications : pastille plafonnée, texte échappé, et une seule annonce de j’aime par rafale', async () => {
  await openProfile();
  emit('notification', { notification: { type: 'mention', persona: ZOE }, unread: 120 });
  assert.equal($('[data-badge]').textContent, '99+');
  assert.equal($('[data-badge]').hidden, false);
  assert.deepEqual(toasts(), ['<b>Zoé &lt;b&gt;</b> parle de toi']);

  $('#toasts').innerHTML = '';
  emit('notification', { notification: { type: 'share', persona: null, note: '<img src=x>' }, unread: 0 });
  assert.equal($('[data-badge]').hidden, true);
  assert.equal($('#toasts img'), null);
  assert.match(toasts()[0], /^Quelqu’un veut te montrer un post/);

  $('#toasts').innerHTML = '';
  for (let i = 0; i < 3; i++) emit('notification', { notification: { type: 'like', persona: ZOE }, unread: 1 });
  assert.equal(toasts().length, 1);
});

test('moteur en panne puis réparé : toutes les listes suivent, sans répéter la même alerte', async () => {
  await openProfile();
  emit('ai:error', { keyId: 'k1', label: 'Moteur', message: 'Clé refusée' });
  emit('ai:error', { keyId: 'k1', label: 'Moteur', message: 'Clé refusée' });
  assert.deepEqual(toasts(), ['Moteur : Clé refusée']);
  for (const list of [state.me.keys, state.me.ownKeys]) assert.deepEqual([list[0].status, list[0].lastError], ['error', 'Clé refusée']);

  $('#view').insertAdjacentHTML('afterbegin', '<div data-ai-banner></div>');
  emit('ai:ok', { keyId: 'k1' });
  for (const list of [state.me.keys, state.me.ownKeys]) assert.deepEqual([list[0].status, list[0].lastError], ['ok', null]);
  assert.equal($('[data-ai-banner]'), null);
});

test('budget : alerte à 80 %, arrêt annoncé une fois, bannière retirée à la reprise', async () => {
  await openProfile();
  $('#view').insertAdjacentHTML('afterbegin', '<div data-banners></div>');
  const resetsAt = new Date(Date.now() + 3600_000).toISOString();
  emit('ai:budget', { blocked: null, warn: 'daily', resetsAt });
  assert.deepEqual(toasts(), ['Plus de 80 % du budget IA du jour est dépensé.']);
  assert.equal($('[data-budget-banner]'), null);

  $('#toasts').innerHTML = '';
  emit('ai:budget', { blocked: 'monthly', warn: 'monthly', resetsAt });
  emit('ai:budget', { blocked: 'monthly', warn: 'monthly', resetsAt });
  assert.equal(toasts().length, 1);
  assert.match(toasts()[0], /^Budget IA du mois atteint/);
  assert.equal($$('[data-budget-banner]').length, 1, 'jamais deux bannières');

  emit('ai:budget', { blocked: null, warn: null, resetsAt });
  assert.equal($('[data-budget-banner]'), null);
  assert.equal(state.me.budget.blocked, null);
});

test('petits événements : abonnés, nom de la bulle, articles non lus, annonce de l’instance', async () => {
  await openProfile();
  emit('me', { followerCount: 7 });
  emit('bubble', { name: 'Nouveau nom' });
  emit('articles', { unread: 1500 });
  assert.equal(state.me.user.followerCount, 7);
  assert.equal(state.me.bubble.name, 'Nouveau nom');
  assert.equal($('[data-badge-articles]').textContent, '999+');
  emit('articles', { unread: 0 });
  assert.equal($('[data-badge-articles]').hidden, true);

  emit('config:updated', { publicConfig: { 'content.announcementBanner': '<b>Maintenance</b>', 'content.footerNotice': 'Pied' } });
  assert.equal($('[data-config-banner] p').textContent, '<b>Maintenance</b>');
  assert.equal($('[data-config-footer]').hidden, false);
  emit('config:updated', { publicConfig: {} });
  assert.equal($('[data-config-banner]'), null);
  assert.equal($('[data-config-footer]').hidden, true);
});

// ---------------------------------------------------------------- actions globales

test('j’aime : affiché tout de suite, corrigé par le serveur, annulé en cas d’échec', async () => {
  await openProfile();
  const btn = inPost('a2', '[data-action="like-post"]');
  let answer;
  answers['POST /posts/a2/like'] = () => new Promise((r) => (answer = r));
  await click(btn);
  assert.equal(btn.getAttribute('aria-pressed'), 'true', 'sans attendre la réponse');
  answer({ liked: true, likeCount: 3 });
  await settle();
  assert.equal(btn.querySelector('[data-like-count]').textContent, '3');

  answers['POST /posts/a2/like'] = fail(500, 'Panne <b>');
  await click(btn);
  assert.equal(btn.getAttribute('aria-pressed'), 'true', 'état d’avant rétabli');
  assert.deepEqual(toasts(), ['Panne &lt;b&gt;']);
});

test('enregistrer, écarter puis rétablir un post', async () => {
  await openProfile();
  answers['POST /posts/a2/bookmark'] = { bookmarked: true };
  const btn = inPost('a2', '[data-action="bookmark-post"]');
  await click(btn);
  assert.equal(btn.getAttribute('aria-pressed'), 'true');
  assert.ok(btn.classList.contains('is-saved'));

  answers['POST /posts/a2/hide'] = { topics: ['<u>foot</u>', 'rugby', 'golf'] };
  await click(inPost('a2', '[data-action="hide-post"]'));
  assert.equal($('[data-post-id="a2"]'), null);
  assert.match($('.hidden-note').textContent, /<u>foot<\/u> », « rugby/);
  assert.doesNotMatch($('.hidden-note').textContent, /golf/);

  // L'annulation qui échoue laisse la note et son bouton.
  answers['POST /posts/a2/hide'] = fail(500, 'Panne');
  await click($('[data-undo-hide]'));
  assert.equal($('[data-undo-hide]').disabled, false);
  answers['POST /posts/a2/hide'] = {};
  await click($('[data-undo-hide]'));
  assert.deepEqual(called('POST /posts/a2/hide').at(-1).body, { undo: true });
  assert.ok($('[data-post-id="a2"]'));
  assert.equal($('.hidden-note'), null);
});

test('supprimer un post : rien sans confirmation, et il reste si le serveur refuse', async () => {
  await openProfile();
  const btn = inPost('a1', '[data-action="delete-post"]');
  globalThis.confirm = () => false;
  await click(btn);
  assert.equal(called('DELETE /posts/a1').length, 0);

  globalThis.confirm = () => true;
  answers['DELETE /posts/a1'] = fail(403, 'Interdit');
  await click(btn);
  assert.ok($('[data-post-id="a1"]'));
  assert.equal(btn.disabled, false);

  answers['DELETE /posts/a1'] = {};
  await click(btn);
  assert.equal($('[data-post-id="a1"]'), null);
});

test('menu de réactions : un seul ouvert à la fois, refermé par un clic ailleurs ou Échap', async () => {
  await openProfile();
  const menu = (id) => inPost(id, '[data-react-menu]');
  await click(inPost('a1', '[data-action="react-menu"]'));
  assert.equal(menu('a1').hidden, false);
  await click(inPost('a2', '[data-action="react-menu"]'));
  assert.deepEqual([menu('a1').hidden, menu('a2').hidden], [true, false]);
  await click($('.profile-name'));
  assert.equal(menu('a2').hidden, true);

  assert.equal(fire(document.body, 'keydown', { key: 'Escape' }).defaultPrevented, false, 'rien à refermer');
  await click(inPost('a2', '[data-action="react-menu"]'));
  assert.equal(fire(document.body, 'keydown', { key: 'Escape' }).defaultPrevented, true);
  assert.equal(menu('a2').hidden, true);
});

test('ton d’un membre sous son commentaire : ouvrir, régler, refermer', async () => {
  const { commentItem } = await import('../public/js/components.js');
  await openProfile();
  $('#view').insertAdjacentHTML('beforeend', commentItem({ id: 'c1', author: ZOE, to: 'u1', content: 'Non.', createdAt: TIME, liked: false, likeCount: 0, reactions: [] }));
  const btn = $('[data-comment-id="c1"] [data-action="tone"]');
  await click(btn);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  await click(btn);
  assert.equal($('.tone-pick'), null);

  await click(btn);
  answers['PUT /personas/p-zoe/relation'] = {};
  await click($('.tone-pick [data-step="-1"]'));
  assert.deepEqual(called('PUT /personas/p-zoe/relation')[0].body, { step: -1 });
  assert.match(toasts()[0], /Zoé durcira son ton/);
  assert.equal($('.tone-pick'), null);
  assert.equal(btn.getAttribute('aria-expanded'), 'false');

  answers['POST /posts/comments/c1/like'] = { liked: true, likeCount: 1 };
  await click($('[data-comment-id="c1"] [data-action="like-comment"]'));
  assert.equal($('[data-comment-id="c1"] [data-like-count]').textContent, '1');
  emit('comment:removed', { postId: 'a2', removed: ['c1'], commentCount: 0 });
  assert.equal($('[data-comment-id="c1"]'), null);
});

test('réveiller la bulle : le bouton se repose vingt secondes', async () => {
  await openProfile();
  const btn = $('[data-action="nudge"]');
  await click(btn);
  assert.equal(called('POST /life/nudge').length, 1);
  assert.equal(btn.disabled, true);
  mock.timers.tick(19_000);
  assert.equal(btn.disabled, true);
  mock.timers.tick(1_000);
  assert.equal(btn.disabled, false);
});

// ---------------------------------------------------------------- profils

test('mon profil : sujets échappés, ajout, retrait et échec sans perte', async () => {
  await openProfile();
  const chips = () => $$('[data-interests] .chip').map((c) => c.textContent);
  assert.deepEqual(chips(), ['vélo', '<jazz>']);

  const form = () => $('[data-add-topic]');
  const input = () => $('#topic-add');
  input().value = '   ';
  fire(form(), 'submit');
  await settle();
  assert.equal(called('POST /interests').length, 0, 'un sujet vide ne part pas');

  input().value = 'rugby';
  answers['POST /interests'] = fail(400, 'Trop de sujets');
  fire(form(), 'submit');
  await settle();
  assert.equal(input().value, 'rugby', 'la saisie reste après un refus');
  assert.equal($('[data-add-topic] [type=submit]').disabled, false);

  answers['POST /interests'] = { interests: [{ topic: 'rugby', weight: 3 }, { topic: '<jazz>', weight: 1 }] };
  fire(form(), 'submit');
  await settle();
  assert.deepEqual(called('POST /interests').at(-1).body, { topics: ['rugby'] });
  assert.deepEqual(chips(), ['rugby', '<jazz>']);

  // Le bloc redessiné répond encore, et le sujet est encodé dans l'adresse.
  const url = `DELETE /interests/${encodeURIComponent('<jazz>')}`;
  answers[url] = { interests: [] };
  await click($('[data-drop="<jazz>"]') || $$('[data-drop]')[1]);
  assert.equal(called(url).length, 1);
  assert.match($('[data-interests] .chips').textContent, /Pas encore de sujet/);
});

test('mon profil : onglet des posts enregistrés, vide, en erreur, puis retour à mes posts', async () => {
  await openProfile();
  const list = () => $('[data-profile-list]');
  answers['GET /posts?saved=1'] = { posts: [] };
  await click($('[data-tab="saved"]'));
  assert.equal($('[data-tab="saved"]').getAttribute('aria-selected'), 'true');
  assert.equal($('[data-tab="mine"]').getAttribute('aria-selected'), 'false');
  assert.match(list().textContent, /Aucun post enregistré/);

  answers['GET /posts?saved=1'] = fail(500, 'Base <b>occupée</b>');
  await click($('[data-tab="saved"]'));
  assert.match(list().textContent, /Impossible de charger/);
  assert.equal(list().querySelector('b'), null);

  await click($('[data-tab="mine"]'));
  assert.equal(list().querySelectorAll('.post').length, 3);
});

test('profil d’un proche et d’un membre IA', async () => {
  answers['GET /people/LEO'] = { person: { ...LEO, role: 'admin', posts: 0, followers: 2, comments: 1, common: ['vélo'], joinedAt: TIME, bio: '<i>bio</i>' }, posts: [] };
  await visit('#/@LEO');
  await until(() => ready() && $('.profile'), 'profil du proche');
  assert.equal($('.tag-proche').textContent, 'Co-hôte');
  assert.equal($('.bio').textContent, '<i>bio</i>');
  assert.match($('#view').textContent, /Vous avez en commun/);
  assert.match($('#view').textContent, /Léo n’a rien publié/);

  const relation = { manual: null, mood: 0, echo: 60, own: 60, source: 'own' };
  const persona = { ...ZOE, posts: 0, comments: 2, followers: 3, joinedAt: TIME, followed: true, canEdit: false, agreeableness: 85, archetype: 'râleuse', relation, memories: [], links: [] };
  answers['GET /personas/zoe'] = { persona, posts: [] };
  await visit('#/@zoe');
  await until(() => ready() && $('.persona-card'), 'profil du membre');
  assert.match($('.persona-card').textContent, /Râleuse/);
  assert.match($('.persona-card').textContent, /Presque toujours/);
  assert.ok($('[data-act="follow"]'));
  assert.equal($('[data-act="exclude"]'), null, 'pas d’exclusion sans en avoir le droit');

  // Mon propre pseudo, quelle que soit la casse, mène à « Moi ».
  await visit('#/@ALIX');
  assert.equal(hash, '#/moi');
  await until(() => ready() && $('[data-profile-tabs]'), 'mon profil');
});

// ---------------------------------------------------------------- connexion au flux

test('flux coupé : une seule reconnexion, et retour à la connexion si la session est finie', async () => {
  await openProfile();
  const first = streams.at(-1);
  const n = streams.length;
  first.onerror();
  mock.timers.tick(8_000);
  await settle();
  assert.equal(streams.length, n, 'le navigateur réessaie seul tant que le flux n’est pas fermé');

  first.readyState = FakeEventSource.CLOSED;
  first.onerror();
  first.onerror();
  mock.timers.tick(8_000);
  await settle();
  assert.equal(streams.length, n + 1);
  assert.equal(first.closed, true);

  // Panne passagère du serveur : on retente, sans déconnecter.
  const second = streams.at(-1);
  answers['GET /auth/me'] = fail(503, 'Maintenance');
  second.readyState = FakeEventSource.CLOSED;
  second.onerror();
  mock.timers.tick(8_000);
  await settle();
  assert.equal(streams.length, n + 2);
  assert.ok(state.me);

  const third = streams.at(-1);
  answers['GET /auth/me'] = fail(401, 'Session expirée');
  third.readyState = FakeEventSource.CLOSED;
  third.onerror();
  mock.timers.tick(8_000);
  await settle();
  assert.equal(state.me, null);
  assert.equal(third.closed, true);
  assert.equal(streams.length, n + 2, 'plus de flux sans session');
  await until(() => $('.auth-card form'), 'formulaire de connexion');
  assert.match($('.auth-card').textContent, /Content de te revoir/);
});
