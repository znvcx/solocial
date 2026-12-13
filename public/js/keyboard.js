// Raccourcis clavier, à la manière des lecteurs RSS : j/k pour avancer, o pour ouvrir, m pour lu, s pour enregistrer…
// Ils agissent sur l'élément « sous le curseur » (post du fil ou article de la liste) en cliquant
// sur ses propres boutons : un seul comportement, qu'on passe par la souris ou par le clavier.
import { go } from './state.js';
import { esc, $, $$ } from './ui.js';

const ITEMS = '.post[data-post-id]:not(.is-detail), .art[data-article-id]';
const SHORTCUTS = [
  ['Se déplacer', [
    ['j', 'Élément suivant (article suivant dans le lecteur)'],
    ['k', 'Élément précédent'],
    ['o ou Entrée', 'Ouvrir le post ou l’article'],
    ['u ou Échap', 'Revenir en arrière'],
  ]],
  ['Agir sur l’élément', [
    ['m', 'Marquer comme lu ou non lu'],
    ['s', 'Enregistrer pour plus tard'],
    ['v', 'Ouvrir l’article sur son site'],
    ['l', 'Aimer le post'],
    ['Maj + A', 'Tout marquer comme lu'],
  ]],
  ['Aller à', [
    ['g puis f', 'Fil'],
    ['g puis a', 'Articles'],
    ['g puis e', 'Enregistrés'],
    ['g puis n', 'Notifications'],
    ['g puis s', 'Sources'],
    ['g puis m', 'Membres'],
    ['/', 'Rechercher'],
    ['?', 'Cette aide'],
  ]],
];

const typing = (el) => el && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName));
const current = () => $('.is-cursor');

function move(dir) {
  const items = $$(ITEMS);
  if (!items.length) {
    // Dans le lecteur, j/k passent à l'article voisin de la liste.
    const nav = $(dir > 0 ? '[data-nav-next]' : '[data-nav-prev]');
    if (nav) go(nav.getAttribute('href'));
    return;
  }
  const cur = current();
  let i = cur ? items.indexOf(cur) + dir : 0;
  i = Math.max(0, Math.min(items.length - 1, i));
  cur?.classList.remove('is-cursor');
  const next = items[i];
  next.classList.add('is-cursor');
  // L'en-tête collant masque le haut de l'écran : on garde de la marge.
  const top = next.getBoundingClientRect().top;
  if (top < 80 || next.getBoundingClientRect().bottom > innerHeight) window.scrollBy({ top: top - 90, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function open(el) {
  if (!el) return;
  if (el.dataset.articleId) go(`#/article/${el.dataset.articleId}`);
  else if (el.dataset.postId) go(`#/post/${el.dataset.postId}`);
}

/** Clique le bouton d'action de l'élément courant, ou celui de la page (lecteur, post ouvert). */
function press(selector) {
  const scope = current() || $('[data-reader]') || $('.post.is-detail');
  const btn = scope?.querySelector(selector);
  if (btn) btn.click();
  return !!btn;
}

let dialog = null;
function showHelp() {
  if (dialog?.open) return dialog.close();
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.className = 'kbd-help';
    dialog.setAttribute('aria-labelledby', 'kbd-title');
    dialog.innerHTML = `<h2 id="kbd-title">Raccourcis clavier</h2>
      ${SHORTCUTS.map(([title, list]) => `<section><h3>${esc(title)}</h3><dl>${list.map(([k, d]) => `<div><dt>${k.split(' ').map((w) => (['ou', 'puis', '+'].includes(w) ? ` ${w} ` : `<kbd>${esc(w)}</kbd>`)).join('')}</dt><dd>${esc(d)}</dd></div>`).join('')}</dl></section>`).join('')}
      <form method="dialog"><button class="btn btn-quiet" type="submit">Fermer</button></form>`;
    dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());
    document.body.append(dialog);
  }
  dialog.showModal();
}

let gPending = 0;
const GOTO = { f: '#/', a: '#/articles', e: '#/articles?v=starred', n: '#/notifications', s: '#/sources', m: '#/membres', p: '#/moi', r: '#/reglages' };

export function startKeyboard() {
  document.addEventListener('solocial:shortcuts', showHelp);
  // Un clic dans la liste place le curseur sur l'élément cliqué : j/k repartent de là.
  document.addEventListener('pointerdown', (e) => {
    const item = e.target.closest?.(ITEMS);
    if (!item) return;
    current()?.classList.remove('is-cursor');
    item.classList.add('is-cursor');
  });
  window.addEventListener('hashchange', () => (gPending = 0));

  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typing(e.target) || $('dialog[open]')) return;
    if (!document.querySelector('.shell')) return; // pas avant la connexion
    const k = e.key;
    if (Date.now() - gPending < 1500 && GOTO[k]) {
      gPending = 0;
      e.preventDefault();
      return go(GOTO[k]);
    }
    gPending = 0;
    switch (k) {
      case 'j':
      case 'k':
        e.preventDefault();
        return move(k === 'j' ? 1 : -1);
      case 'o':
      case 'Enter':
        if (k === 'Enter' && e.target.closest?.('a, button')) return;
        if (current()) {
          e.preventDefault();
          open(current());
        }
        return;
      case 'm':
        if (press('[data-act="read"]')) e.preventDefault();
        return;
      case 's':
        if (press('[data-act="star"]')) e.preventDefault();
        return;
      case 'l':
        if (press('[data-action="like-post"]')) e.preventDefault();
        return;
      case 'v': {
        const link = (current() || $('[data-reader]'))?.querySelector('[data-act="visit"]');
        if (link) {
          e.preventDefault();
          link.click();
        }
        return;
      }
      case 'A':
        if (e.shiftKey && $('[data-action="read-all"]')) {
          e.preventDefault();
          $('[data-action="read-all"]').click();
        }
        return;
      case 'u':
      case 'Escape': {
        const back = $('.stage-head [data-action="back"]');
        if (back) {
          e.preventDefault();
          back.click();
        }
        return;
      }
      case 'g':
        gPending = Date.now();
        return;
      case '/':
        e.preventDefault();
        if (location.hash.startsWith('#/recherche')) $('#q')?.focus();
        else go('#/recherche');
        return;
      case '?':
        e.preventDefault();
        return showHelp();
    }
  });
}
