import { avatar, pairOf } from './avatar.js';
import { esc, rich, timeAgo, fullDate, nf, icon, wordmark } from './ui.js';
import { state } from './state.js';

export const isMe = (a) => a?.type === 'user';
export const authorHref = (a) => (isMe(a) ? '#/moi' : `#/@${a.handle}`);
const count = (n) => (n ? nf(n) : '');
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);

function head(a, createdAt) {
  return `<header class="post-head">
    <a class="name" href="${authorHref(a)}" data-stop>${esc(a.name)}</a>
    <span class="handle">@${esc(a.handle)}</span>
    <time datetime="${esc(createdAt)}" title="${esc(fullDate(createdAt))}" data-time>${timeAgo(createdAt)}</time>
  </header>`;
}

/** Pastille d'une source : son icône, ou son initiale sur une teinte propre au site. */
export function feedFav(name, site, img = null) {
  if (img) return `<span class="feed-fav" aria-hidden="true"><img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>`;
  const [bg, fg] = pairOf(site || name);
  const letter = esc(String(name || site || '?').trim().charAt(0).toUpperCase());
  return `<span class="feed-fav is-letter" aria-hidden="true" style="--fav-bg:${bg};--fav-fg:${fg}">${letter}</span>`;
}

export function articleCard(a) {
  const link = safeUrl(a.link);
  const img = safeUrl(a.image);
  const tag = link ? 'a' : 'div';
  const attrs = link ? `href="${esc(link)}" target="_blank" rel="noopener noreferrer" data-stop` : '';
  return `<${tag} class="article${img ? '' : ' no-img'}" ${attrs}>
    <div class="article-txt">
      <span class="article-src">${icon.link}${esc(a.domain || a.source || 'article')}</span>
      <strong>${esc(a.title)}</strong>
      ${a.summary ? `<p>${esc(a.summary)}</p>` : ''}
    </div>
    ${img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
  </${tag}>`;
}

export function postCard(p, { detail = false } = {}) {
  const mine = isMe(p.author);
  return `<article class="post${detail ? ' is-detail' : ''}${mine ? ' is-mine' : ''}" data-post-id="${p.id}" ${detail ? '' : 'data-open'}>
    <a href="${authorHref(p.author)}" data-stop aria-label="Profil de ${esc(p.author.name)}">${avatar(p.author, detail ? 48 : 44, { halo: mine })}</a>
    <div class="post-body">
      ${head(p.author, p.createdAt)}
      <div class="post-text">${rich(p.content)}</div>
      ${p.article ? articleCard(p.article) : ''}
      ${detail ? '' : '<div class="typing" data-typing hidden></div>'}
      <footer class="post-actions">
        <button class="act like" type="button" data-action="like-post" aria-pressed="${p.liked}" aria-label="J'aime">${icon.heart}<span class="count" data-like-count>${count(p.likeCount)}</span></button>
        <a class="act act-comment" href="#/post/${p.id}" data-stop aria-label="Commentaires">${icon.chat}<span class="count" data-comment-count>${count(p.commentCount)}</span></a>
        ${mine ? `<button class="act delete" type="button" data-action="delete-post" aria-label="Supprimer ce post">${icon.trash}</button>` : ''}
      </footer>
    </div>
  </article>`;
}

export function commentItem(c, { reply = false } = {}) {
  const mine = isMe(c.author);
  return `<div class="comment${reply ? ' reply' : ''}" data-comment-id="${c.id}">
    <a href="${authorHref(c.author)}" data-stop aria-label="Profil de ${esc(c.author.name)}">${avatar(c.author, reply ? 30 : 36, { halo: mine })}</a>
    <div class="comment-body">
      <div class="comment-bubble">
        ${head(c.author, c.createdAt)}
        <div class="comment-text">${rich(c.content)}</div>
      </div>
      <div class="comment-actions">
        <button class="act like" type="button" data-action="like-comment" aria-pressed="${c.liked}" aria-label="J'aime ce commentaire">${icon.heart}<span class="count" data-like-count>${count(c.likeCount)}</span></button>
        <button class="act" type="button" data-action="reply" data-id="${c.id}" data-name="${esc(c.author.name)}">${icon.reply}Répondre</button>
      </div>
    </div>
  </div>`;
}

export const typingHtml = (persona) =>
  `${avatar(persona, 20)}<span><b>${esc(persona.name)}</b> écrit</span><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>`;

export function composer() {
  const u = state.me.user;
  return `<form class="composer" data-composer>
    <span class="ripple-host">${avatar(u, 48, { halo: true })}</span>
    <div class="composer-main">
      <label class="sr-only" for="compose">Nouveau post</label>
      <textarea id="compose" rows="1" maxlength="1000" placeholder="Qu'est-ce qui t'occupe l'esprit ?"></textarea>
      <div class="composer-bar">
        <span class="composer-count" data-count hidden></span>
        <button class="btn btn-primary" type="submit" disabled>Publier</button>
      </div>
    </div>
  </form>`;
}

export const skeletons = (n = 3) =>
  Array.from(
    { length: n },
    () => `<div class="skeleton" aria-hidden="true"><i style="width:44px;height:44px;border-radius:50%"></i><div style="flex:1;display:grid;gap:8px"><i style="width:40%;height:12px"></i><i style="width:92%;height:12px"></i><i style="width:70%;height:12px"></i></div></div>`
  ).join('');

/** brand : sur mobile, le logo remplace le titre (gardé pour les lecteurs d'écran). Réservé au fil. */
export function stageHead(title, { sub = '', back = false, right = '', brand = false } = {}) {
  return `<header class="stage-head${brand ? ' has-brand' : ''}">
    ${back ? `<button class="back" type="button" data-action="back" aria-label="Retour">${icon.back}</button>` : ''}
    ${brand ? `<span class="stage-brand" aria-hidden="true">${wordmark()}</span>` : ''}
    <div><h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div>
    <span class="spacer"></span>${right}
  </header>`;
}

export function aiBanner() {
  const keys = state.me?.keys || [];
  const bad = keys.filter((k) => k.status === 'error');
  if (!bad.length) return '';
  const k = bad[0];
  const lead = bad.length === keys.length ? 'Ta bulle ne peut plus parler' : `Le moteur « ${esc(k.label)} » est en panne ; ses membres empruntent tes autres moteurs en attendant`;
  return `<div class="banner" role="alert" data-ai-banner>${icon.alert}<p>${lead}. ${esc(k.lastError || '')} <a href="#/reglages">Ouvrir les réglages</a></p></div>`;
}
