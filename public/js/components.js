import { avatar, pairOf } from './avatar.js';
import { esc, rich, timeAgo, fullDate, nf, icon, wordmark } from './ui.js';
import { state } from './state.js';

/** Auteur humain : soi-même, ou un proche de la bulle. */
export const isHuman = (a) => a?.type === 'user';
export const isMe = (a) => isHuman(a) && !!a.id && a.id === state.me?.user.id;
export const authorHref = (a) => (isMe(a) ? '#/moi' : `#/@${a.handle}`);
const isAdmin = () => !!state.me?.bubble?.isAdmin;
/** D'autres humains dans la bulle : on peut leur montrer un post. */
export const hasProches = () => (state.me?.bubble?.humans || []).length > 1;
const count = (n) => (n ? nf(n) : '');
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);

function head(a, createdAt, editedAt = null) {
  // Un proche est une vraie personne : son nom porte une marque, pour ne jamais le confondre avec un membre IA.
  const proche = isHuman(a) && !isMe(a) ? '<span class="tag-proche" title="Une vraie personne de ta bulle">proche</span>' : '';
  const officiel = a?.official ? '<span class="tag-official" title="Compte officiel de Solocial">officiel</span>' : '';
  return `<header class="post-head">
    <a class="name" href="${authorHref(a)}" data-stop>${esc(a.name)}</a>${proche}${officiel}
    <span class="handle">@${esc(a.handle)}</span>
    <time datetime="${esc(createdAt)}" title="${esc(fullDate(createdAt))}" data-time>${timeAgo(createdAt)}</time>
    ${editedAt ? `<span class="edited" title="Modifié le ${esc(fullDate(editedAt))}">· modifié</span>` : ''}
  </header>`;
}

/** Lien vers un sujet : le fil filtré sur ce sujet. */
export const topicHref = (topic) => `#/sujet/${encodeURIComponent(topic)}`;

/** Pastille d'une source : son icône, ou son initiale sur une teinte propre au site. */
export function feedFav(name, site, img = null) {
  const src = safeUrl(img);
  if (src) return `<span class="feed-fav" aria-hidden="true"><img src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>`;
  const [bg, fg] = pairOf(site || name);
  const letter = esc(String(name || site || '?').trim().charAt(0).toUpperCase());
  return `<span class="feed-fav is-letter" aria-hidden="true" style="--fav-bg:${bg};--fav-fg:${fg}">${letter}</span>`;
}

/** Carte d'article dans un post : elle ouvre le lecteur intégré (le lien d'origine reste dans le lecteur). */
export function articleCard(a) {
  const link = safeUrl(a.link);
  const img = safeUrl(a.image);
  let tag = 'div';
  let attrs = '';
  if (a.id) [tag, attrs] = ['a', `href="#/article/${esc(a.id)}" data-stop data-article-link="${esc(a.id)}"`];
  else if (link) [tag, attrs] = ['a', `href="${esc(link)}" target="_blank" rel="noopener noreferrer" data-stop`];
  return `<${tag} class="article${img ? '' : ' no-img'}${a.read ? ' is-read' : ''}" ${attrs}>
    <div class="article-txt">
      <span class="article-src">${icon.paper}${esc(a.source || a.domain || 'article')}${a.source && a.domain ? ` <span class="article-dom">· ${esc(a.domain)}</span>` : ''}</span>
      <strong>${esc(a.title)}</strong>
      ${a.summary ? `<p>${esc(a.summary)}</p>` : ''}
    </div>
    ${img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
  </${tag}>`;
}

/** Pourquoi ce post est là, dans le fil « Pour toi » : en clair, pas de boîte noire. */
export function reasonText(r) {
  if (!r) return '';
  if (r.kind === 'mention') return `${icon.bell}On parle de toi`;
  if (r.kind === 'proche') return '';
  if (r.kind === 'interest') return `${icon.spark}Parce que tu t’intéresses à ${r.topics.map((t) => `<a href="${topicHref(t)}" data-stop>${esc(t)}</a>`).join(' et ')}`;
  if (r.kind === 'favori') return `${icon.heart}Quelqu’un que tu aimes lire`;
  if (r.kind === 'official') return `${icon.spark}Annonce officielle de Solocial`;
  if (r.kind === 'source') return `${icon.rss}Une source que tu lis souvent`;
  return '';
}

export const REACTION_EMOJIS = ['👍', '😂', '🤔', '🔥', '👏'];

export function pollBlock(poll) {
  if (!poll?.options?.length) return '';
  const total = poll.totalVotes || 0;
  return `<div class="poll" data-poll>
    ${poll.options
      .map((opt, i) => {
        const n = poll.counts?.[i] || 0;
        const pct = total ? Math.round((n / total) * 100) : 0;
        const voted = poll.myVote === i;
        return `<button class="poll-opt${voted ? ' is-voted' : ''}" type="button" data-action="vote-poll" data-opt="${i}" data-stop aria-pressed="${voted}">
          <span class="poll-bar" style="width:${pct}%"></span>
          <span class="poll-label">${voted ? `<span class="poll-check" aria-hidden="true">${icon.check}</span>` : ''}${esc(opt)}</span>
          <span class="poll-stat">${total ? `${pct} %` : ''}</span>
        </button>`;
      })
      .join('')}
    <div class="poll-meta">${total ? `${total} vote${total > 1 ? 's' : ''}` : 'Aucun vote pour l’instant · clique pour voter'}</div>
  </div>`;
}

export function reactionsBar(reactions = []) {
  const pills = reactions
    .map(
      (r) =>
        `<button class="react-pill${r.mine ? ' is-mine' : ''}" type="button" data-action="react" data-emoji="${esc(r.emoji)}" data-stop aria-pressed="${r.mine}" aria-label="${esc(r.emoji)} (${r.count})">${esc(r.emoji)} <span>${r.count}</span></button>`
    )
    .join('');
  return `<div class="reactions" data-reactions>${pills}<span class="react-picker-wrap"><button class="react-add" type="button" data-action="react-menu" data-stop aria-label="Ajouter une réaction" title="Réagir">${icon.smile}</button><span class="react-menu" data-react-menu hidden>${REACTION_EMOJIS.map((e) => `<button type="button" data-action="react" data-emoji="${e}" data-stop aria-label="Réagir avec ${e}">${e}</button>`).join('')}</span></span></div>`;
}

export function postCard(p, { detail = false } = {}) {
  const mine = isMe(p.author);
  const why = reasonText(p.reason);
  const proche = isHuman(p.author) && !mine;
  const official = !!p.author?.official;
  return `<article class="post${detail ? ' is-detail' : ''}${mine ? ' is-mine' : ''}${proche ? ' is-proche' : ''}${official ? ' is-official' : ''}" data-post-id="${p.id}"${p.pinned ? ' data-pinned' : ''} ${detail ? '' : 'data-open'}>
    <a href="${authorHref(p.author)}" data-stop aria-label="Profil de ${esc(p.author.name)}">${avatar(p.author, detail ? 48 : 44, { halo: mine || proche })}</a>
    <div class="post-body">
      ${why ? `<p class="why">${why}</p>` : ''}
      ${head(p.author, p.createdAt, p.editedAt)}
      ${p.noAi ? '<span class="chip small" title="Post entre humains : aucune réaction IA (0 jeton)">Entre humains</span>' : ''}
      <div class="post-text" data-text>${rich(p.content)}</div>
      ${p.article ? articleCard(p.article) : ''}
      ${p.poll ? pollBlock(p.poll) : ''}
      ${detail && p.topics?.length ? `<div class="chips post-topics">${p.topics.map((t) => `<a class="chip" href="${topicHref(t)}" data-stop>${esc(t)}</a>`).join('')}</div>` : ''}
      ${reactionsBar(p.reactions)}
      ${detail ? '' : '<div class="typing" data-typing hidden></div>'}
      <footer class="post-actions">
        <button class="act like" type="button" data-action="like-post" aria-pressed="${p.liked}" aria-label="J'aime">${icon.heart}<span class="count" data-like-count>${count(p.likeCount)}</span></button>
        <a class="act act-comment" href="#/post/${p.id}" data-stop aria-label="Commentaires">${icon.chat}<span class="count" data-comment-count>${count(p.commentCount)}</span></a>
        <span class="act-end">
          <button class="act${p.bookmarked ? ' is-saved' : ''}" type="button" data-action="bookmark-post" aria-pressed="${!!p.bookmarked}" aria-label="${p.bookmarked ? 'Retirer des enregistrés' : 'Enregistrer ce post'}" title="${p.bookmarked ? 'Enregistré' : 'Enregistrer'}">${icon.bookmark}</button>
          ${hasProches() ? `<button class="act" type="button" data-action="send-post" aria-label="Montrer à un proche" title="Montrer à un proche">${icon.send}</button>` : ''}
          ${mine ? '' : `<button class="act" type="button" data-action="hide-post" aria-label="Moins de ce genre" title="Moins de ce genre">${icon.less}</button>`}
          ${mine ? `<button class="act" type="button" data-action="edit-post" aria-label="Modifier ce post" title="Modifier">${icon.pencil}</button>` : ''}
          ${mine || (isAdmin() && isHuman(p.author)) ? `<button class="act delete" type="button" data-action="delete-post" aria-label="${mine ? 'Supprimer ce post' : 'Retirer ce post de la bulle'}" title="${mine ? 'Supprimer' : 'Retirer (modération)'}">${icon.trash}</button>` : ''}
        </span>
      </footer>
    </div>
  </article>`;
}

export function commentItem(c, { reply = false } = {}) {
  const mine = isMe(c.author);
  const proche = isHuman(c.author) && !mine;
  return `<div class="comment${reply ? ' reply' : ''}${proche ? ' is-proche' : ''}" data-comment-id="${c.id}">
    <a href="${authorHref(c.author)}" data-stop aria-label="Profil de ${esc(c.author.name)}">${avatar(c.author, reply ? 30 : 36, { halo: mine || proche })}</a>
    <div class="comment-body">
      <div class="comment-bubble">
        ${head(c.author, c.createdAt, c.editedAt)}
        <div class="comment-text" data-text>${rich(c.content)}</div>
        ${reactionsBar(c.reactions)}
      </div>
      <div class="comment-actions">
        <button class="act like" type="button" data-action="like-comment" aria-pressed="${c.liked}" aria-label="J'aime ce commentaire">${icon.heart}<span class="count" data-like-count>${count(c.likeCount)}</span></button>
        <button class="act" type="button" data-action="reply" data-id="${c.id}" data-name="${esc(c.author.name)}">${icon.reply}Répondre</button>
        ${c.to && c.to === state.me?.user.id ? `<button class="act" type="button" data-action="tone" data-persona="${esc(c.author.id)}" data-handle="${esc(c.author.handle)}" data-name="${esc(c.author.name)}" aria-expanded="false" title="Régler son ton envers toi">Son ton</button>` : ''}
        ${mine ? `<button class="act" type="button" data-action="edit-comment">${icon.pencil}Modifier</button>` : ''}
        ${mine || (isAdmin() && proche) ? `<button class="act" type="button" data-action="delete-comment">${icon.trash}${mine ? 'Supprimer' : 'Retirer'}</button>` : ''}
      </div>
    </div>
  </div>`;
}

export const typingHtml = (persona) =>
  `${avatar(persona, 20)}<span><b>${esc(persona.name)}</b> écrit</span><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>`;

export function composer() {
  const u = state.me.user;
  const art = state.draftArticle;
  return `<form class="composer" data-composer>
    <span class="ripple-host">${avatar(u, 48, { halo: true })}</span>
    <div class="composer-main">
      <label class="sr-only" for="compose">Nouveau post</label>
      <textarea id="compose" rows="1" maxlength="1000" placeholder="${hasProches() ? 'Qu’est-ce qui t’occupe l’esprit ? @ pour interpeller un proche ou un membre IA' : 'Qu’est-ce qui t’occupe l’esprit ? @ pour interpeller un membre IA'}"></textarea>
      ${
        art
          ? `<div class="composer-attach" data-draft-article="${esc(art.id)}">
              <span>${icon.paper}<b>${esc(art.title)}</b></span>
              <button type="button" class="icon-btn" data-clear-article aria-label="Retirer l'article" title="Retirer">${icon.close}</button>
            </div>`
          : ''
      }
      <div class="composer-poll" data-poll-box hidden>
        <div class="composer-poll-head">
          <span>${icon.poll}Sondage (2 à 4 choix)</span>
          <button class="link-btn" type="button" data-close-poll>Retirer</button>
        </div>
        <div class="composer-poll-opts" data-poll-opts>
          <input class="input" type="text" maxlength="80" placeholder="Option 1" aria-label="Option 1" data-poll-opt>
          <input class="input" type="text" maxlength="80" placeholder="Option 2" aria-label="Option 2" data-poll-opt>
        </div>
        <button class="btn btn-quiet btn-small" type="button" data-add-poll-opt>${icon.plus}Ajouter une option</button>
      </div>
      <div class="composer-bar">
        <button class="btn btn-quiet btn-small" type="button" data-toggle-poll aria-pressed="false" title="Ajouter un sondage">${icon.poll}Sondage</button>
        <label class="composer-noai" title="Ne déclenche aucune réaction IA (0 jeton)">
          <input type="checkbox" name="noAi"><span>Sans les membres IA</span>
        </label>
        <span class="spacer"></span>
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
export function stageHead(title, { sub = '', back = false, right = '', brand = false, tag = 'h1' } = {}) {
  const cls = tag === 'h1' ? '' : ' class="stage-title"';
  return `<header class="stage-head${brand ? ' has-brand' : ''}">
    ${back ? `<button class="back" type="button" data-action="back" aria-label="Retour">${icon.back}</button>` : ''}
    ${brand ? `<span class="stage-brand" aria-hidden="true">${wordmark()}</span>` : ''}
    <div><${tag}${cls}>${title}</${tag}>${sub ? `<div class="sub">${sub}</div>` : ''}</div>
    <span class="spacer"></span>${right}
  </header>`;
}

const hourFmt = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const monthFmt = new Intl.DateTimeFormat('fr-FR', { month: 'long' });

/** « jusqu’à 01:00 » ou « jusqu’au 1er janvier à 01:00 » : la remise à zéro d'un plafond, à l'heure locale. */
export function untilText(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'jusqu’à la remise à zéro';
  if (d - Date.now() < 20 * 3600_000) return `jusqu’à ${hourFmt.format(d)}`;
  const day = d.getDate() === 1 ? '1er' : String(d.getDate());
  return `jusqu’au ${day} ${monthFmt.format(d)} à ${hourFmt.format(d)}`;
}

/** Plafond de dépense atteint : la bulle se tait jusqu'à la remise à zéro. */
export function budgetBanner() {
  const b = state.me?.budget;
  if (!b?.blocked) return '';
  const until = untilText(b.resetsAt);
  if (b.blocked === 'instance') {
    return `<div class="banner" role="status" data-budget-banner>${icon.alert}<p>Le budget des clés de l’instance est épuisé ${until}. Pour continuer sans attendre, <a href="#/reglages">ajoute ta propre clé</a>.</p></div>`;
  }
  if (state.me.aiSource === 'host') {
    return `<div class="banner" role="status" data-budget-banner>${icon.alert}<p>La bulle se tait ${until} : ${esc(state.me.bubble.host.name)} a atteint le budget IA qu’il ou elle s’était fixé.</p></div>`;
  }
  const what = b.blocked === 'daily' ? 'du jour' : 'du mois';
  return `<div class="banner" role="status" data-budget-banner>${icon.alert}<p>Budget IA ${what} atteint : ${state.me.bubble?.isOwner ? 'ta bulle se tait' : 'les membres ne te répondent plus'} ${until}. Les likes continuent, les articles attendent. <a href="#/reglages">Changer le plafond</a></p></div>`;
}

export function aiBanner() {
  return budgetBanner() + engineBanner();
}

function engineBanner() {
  const keys = state.me?.keys || [];
  if (!keys.length && state.me?.instanceKeys?.available && !state.me.instanceKeys.allowed) {
    return `<div class="banner" role="status" data-ai-banner>${icon.alert}<p>Pour que les membres IA te répondent, <a href="#/reglages">ajoute ta clé IA dans Réglages</a>.</p></div>`;
  }
  const bad = keys.filter((k) => k.status === 'error');
  if (!bad.length) return '';
  const k = bad[0];
  if (state.me.aiSource === 'instance') {
    if (bad.length < keys.length && !state.me.isInstanceAdmin) return '';
    const next = state.me.isInstanceAdmin ? '<a href="#/admin/ia">Ouvrir les clés de l’instance</a>' : 'Préviens la personne qui l’administre, ou <a href="#/reglages">ajoute ta propre clé</a>.';
    return `<div class="banner" role="alert" data-ai-banner>${icon.alert}<p>${bad.length === keys.length ? 'Les membres IA ne peuvent plus parler : les moteurs de l’instance sont en panne.' : `Le moteur « ${esc(k.label)} » de l’instance est en panne.`} ${next}</p></div>`;
  }
  // Clés de l'hôte : le proche n'a pas la main dessus, on lui dit qui prévenir.
  if (state.me.aiSource === 'host') {
    if (bad.length < keys.length) return '';
    return `<div class="banner" role="alert" data-ai-banner>${icon.alert}<p>Ta bulle ne peut plus parler : le moteur de ${esc(state.me.bubble.host.name)} est en panne. Préviens-le ou préviens-la, tout repartira dès qu’il sera réparé.</p></div>`;
  }
  const lead = bad.length === keys.length ? 'Ta bulle ne peut plus parler' : `Le moteur « ${esc(k.label)} » est en panne ; ses membres empruntent tes autres moteurs en attendant`;
  return `<div class="banner" role="alert" data-ai-banner>${icon.alert}<p>${lead}. ${esc(k.lastError || '')} <a href="#/reglages">Ouvrir les réglages</a></p></div>`;
}

// ---------------------------------------------------------------- lecteur RSS

/** Une ligne de la liste d'articles. */
export function articleRow(a, { heading = 'h2' } = {}) {
  const img = safeUrl(a.image);
  const date = a.publishedAt || a.sortAt;
  return `<article class="art${a.read ? ' is-read' : ''}${a.starred ? ' is-starred' : ''}" data-article-id="${esc(a.id)}" data-open-article>
    ${feedFav(a.feed.title, a.domain)}
    <div class="art-main">
      ${a.reason ? `<p class="why">${reasonText(a.reason)}</p>` : ''}
      <div class="art-meta"><span class="art-src">${esc(a.feed.title || a.domain || '')}</span><time datetime="${esc(date)}" title="${esc(fullDate(date))}" data-time>${timeAgo(date)}</time>${a.postId ? `<a class="art-shared" href="#/post/${esc(a.postId)}" data-stop title="Partagé dans ta bulle">${icon.chat}discussion</a>` : ''}</div>
      <${heading} class="art-title"><a href="#/article/${esc(a.id)}" data-stop data-article-link="${esc(a.id)}">${esc(a.title)}</a></${heading}>
      ${a.summary ? `<p class="art-sum">${esc(a.summary)}</p>` : ''}
    </div>
    ${img ? `<img class="art-img" src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
    <div class="art-acts">
      <button class="icon-btn" type="button" data-act="star" aria-pressed="${a.starred}" aria-label="${a.starred ? 'Retirer des enregistrés' : 'Enregistrer pour plus tard'}" title="${a.starred ? 'Retirer des enregistrés (s)' : 'Enregistrer pour plus tard (s)'}">${icon.bookmark}</button>
      <button class="icon-btn" type="button" data-act="read" aria-pressed="${a.read}" aria-label="${a.read ? 'Marquer comme non lu' : 'Marquer comme lu'}" title="${a.read ? 'Marquer comme non lu (m)' : 'Marquer comme lu (m)'}">${a.read ? icon.ring : icon.dot}</button>
      ${safeUrl(a.link) ? `<a class="icon-btn" href="${esc(a.link)}" target="_blank" rel="noopener noreferrer" data-stop data-act="visit" aria-label="Ouvrir sur le site" title="Ouvrir sur le site (v)">${icon.external}</a>` : ''}
    </div>
  </article>`;
}

const segments = (x = []) =>
  x.map((s) => (typeof s === 'string' ? esc(s) : safeUrl(s.h) ? `<a href="${esc(s.h)}" target="_blank" rel="noopener noreferrer nofollow">${esc(s.s)}</a>` : esc(s.s))).join('');

/** Texte intégral : blocs construits par le serveur, échappés ici un à un. */
export function renderBlocks(blocks = []) {
  return blocks
    .map((b) => {
      switch (b.t) {
        case 'h2':
          return `<h2>${segments(b.x)}</h2>`;
        case 'h3':
          return `<h3>${segments(b.x)}</h3>`;
        case 'quote':
          return `<blockquote>${segments(b.x)}</blockquote>`;
        case 'ul':
        case 'ol':
          return `<${b.t}>${(b.items || []).map((i) => `<li>${segments(i)}</li>`).join('')}</${b.t}>`;
        case 'pre':
          return `<pre>${esc(b.s)}</pre>`;
        case 'cap':
          return `<p class="cap">${esc(b.s)}</p>`;
        case 'img':
          return safeUrl(b.src) ? `<img src="${esc(b.src)}" alt="${esc(b.alt || '')}" loading="lazy" referrerpolicy="no-referrer">` : '';
        default:
          return `<p>${segments(b.x)}</p>`;
      }
    })
    .join('');
}

/**
 * Édition sur place d'un texte (post ou commentaire) : le texte devient un champ, Ctrl+Entrée enregistre,
 * Échap annule. save(texte) renvoie l'objet mis à jour ; onDone(objet) redessine.
 */
export function editInPlace(textEl, { value, max, save, onDone }) {
  if (textEl.dataset.editing) return;
  textEl.dataset.editing = '1';
  const html = textEl.innerHTML;
  textEl.innerHTML = `<form class="edit-inline" data-stop>
    <textarea class="textarea" maxlength="${max}" rows="2" aria-label="Modifier le texte"></textarea>
    <div class="actions-row"><button class="btn btn-primary btn-small" type="submit">Enregistrer</button><button class="btn btn-ghost btn-small" type="button" data-cancel>Annuler</button><span class="form-error" role="alert"></span></div>
  </form>`;
  const form = textEl.querySelector('form');
  const ta = form.querySelector('textarea');
  ta.value = value;
  ta.style.height = `${Math.max(64, ta.scrollHeight)}px`;
  ta.addEventListener('input', () => {
    ta.style.height = 'auto';
    ta.style.height = `${ta.scrollHeight}px`;
  });
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  const close = () => {
    delete textEl.dataset.editing;
    textEl.innerHTML = html;
  };
  form.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.closest('[data-cancel]')) close();
  });
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') close();
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const updated = await save(ta.value);
      delete textEl.dataset.editing;
      onDone(updated);
    } catch (err) {
      btn.disabled = false;
      form.querySelector('.form-error').textContent = err.message;
    }
  });
}

// ---------------------------------------------------------------- mentions

/**
 * Aide à la mention : taper « @ » propose les proches d'abord, puis les membres IA.
 * Flèches pour choisir, Entrée ou Tab pour insérer, Échap pour fermer.
 */
export function mentionAssist(ta) {
  const box = document.createElement('div');
  box.className = 'mention-box';
  box.setAttribute('role', 'listbox');
  box.hidden = true;
  ta.insertAdjacentElement('afterend', box);
  let items = [];
  let index = 0;
  const people = () => {
    const me = state.me.user.id;
    const humans = (state.me.bubble?.humans || []).filter((h) => h.id !== me).map((h) => ({ ...h, human: true }));
    return [...humans, ...(state.personas || []).filter((p) => !p.muted)];
  };
  const close = () => {
    box.hidden = true;
    items = [];
  };
  const query = () => ta.value.slice(0, ta.selectionStart).match(/(^|[\s(])@([a-z0-9_]{0,30})$/i);
  function draw() {
    box.innerHTML = items
      .map(
        (p, i) =>
          `<button type="button" role="option" aria-selected="${i === index}" data-i="${i}">${avatar(p, 22)}<span><b>${esc(p.name)}</b> @${esc(p.handle)}</span>${p.human ? '<span class="tag-proche">proche</span>' : ''}</button>`
      )
      .join('');
  }
  function insert(p) {
    const m = query();
    if (!m) return close();
    const start = ta.selectionStart - m[2].length;
    ta.value = `${ta.value.slice(0, start)}${p.handle} ${ta.value.slice(ta.selectionStart)}`;
    ta.selectionStart = ta.selectionEnd = start + p.handle.length + 1;
    ta.dispatchEvent(new Event('input'));
    ta.focus();
    close();
  }
  ta.addEventListener('input', () => {
    const m = query();
    if (!m) return close();
    const needle = m[2].toLowerCase();
    items = people()
      .filter((p) => p.handle.toLowerCase().startsWith(needle) || p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(needle)))
      .slice(0, 6);
    index = 0;
    box.hidden = !items.length;
    if (items.length) draw();
  });
  ta.addEventListener('keydown', (e) => {
    if (box.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      index = (index + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
      draw();
    } else if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') {
      e.preventDefault();
      e.stopImmediatePropagation();
      insert(items[index]);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  });
  box.addEventListener('mousedown', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    e.preventDefault();
    insert(items[Number(b.dataset.i)]);
  });
  ta.addEventListener('blur', () => setTimeout(close, 150));
}
