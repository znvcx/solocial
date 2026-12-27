// Les proches : qui partage la bulle, les invitations, les rôles. Et la petite fenêtre « Montrer à un proche ».
import { api } from '../api.js';
import { state, go } from '../state.js';
import { avatar } from '../avatar.js';
import { stageHead, skeletons } from '../components.js';
import { esc, icon, toast, toastError, timeAgo, nf, $, $$ } from '../ui.js';

const ROLE = { owner: 'Hôte', admin: 'Co-hôte', member: '' };
const inviteLink = (token) => `${location.origin}${location.pathname}#/rejoindre/${token}`;
const until = (s) => {
  const days = Math.round((new Date(s.replace(' ', 'T') + 'Z') - Date.now()) / 86_400_000);
  return days <= 0 ? 'expire aujourd’hui' : days === 1 ? 'expire demain' : `expire dans ${days} jours`;
};

function humanRow(h, b) {
  const me = h.id === state.me.user.id;
  const canRole = b.role === 'owner' && h.role !== 'owner';
  const canRemove = !me && h.role !== 'owner' && (b.role === 'owner' || (b.role === 'admin' && h.role === 'member'));
  return `<div class="member human" data-human-id="${esc(h.id)}">
    <a href="${me ? '#/moi' : `#/@${esc(h.handle)}`}" aria-label="Profil de ${esc(h.name)}">${avatar(h, 44, { halo: true })}</a>
    <div class="member-info">
      <a class="member-name" href="${me ? '#/moi' : `#/@${esc(h.handle)}`}"><strong>${esc(h.name)}</strong> <span class="handle">@${esc(h.handle)}</span></a>
      <p>${h.online ? '<span class="dot-live" aria-hidden="true"></span> là en ce moment' : h.presentAt ? `vu·e il y a ${esc(timeAgo(h.presentAt))}` : 'pas encore passé·e'} · ${nf(h.posts)} post${h.posts > 1 ? 's' : ''} · arrivé·e ${esc(timeAgo(h.joinedAt))}</p>
      <div class="chips">${ROLE[h.role] ? `<span class="chip follows">${ROLE[h.role]}</span>` : ''}${me ? '<span class="chip">Toi</span>' : ''}</div>
    </div>
    <div class="member-acts">
      ${canRole ? `<button class="btn btn-small btn-quiet" type="button" data-act="role" title="Un co-hôte gère les sources, les filtres, les membres IA et invite à son tour. Les clés API restent à toi.">${h.role === 'admin' ? 'Retirer co-hôte' : 'Faire co-hôte'}</button>` : ''}
      ${canRole ? `<button class="btn btn-small btn-quiet" type="button" data-act="reset-link" title="Générer un lien de réinitialisation de mot de passe (valable 24 h)">Réinitialiser le mot de passe</button>` : ''}
      ${canRemove ? `<button class="icon-btn" type="button" data-act="remove" aria-label="Retirer ${esc(h.name)} de la bulle" title="Retirer de la bulle">${icon.close}</button>` : ''}
    </div>
  </div>`;
}

function inviteRow(i) {
  return `<li data-invite-id="${esc(i.id)}">
    <span class="chip ${i.role === 'admin' ? 'follows' : ''}">${i.role === 'admin' ? 'Co-hôte' : 'Membre'}</span>
    <span class="invite-what">${i.note ? `« ${esc(i.note)} »` : 'Sans message'}<small>${i.uses}/${i.maxUses} utilisée${i.maxUses > 1 ? 's' : ''} · ${until(i.expiresAt)}${i.createdBy ? ` · par ${esc(i.createdBy)}` : ''}</small></span>
    <button class="btn btn-ghost btn-small" type="button" data-revoke>Annuler</button>
  </li>`;
}

export async function render(view) {
  view.innerHTML = `${stageHead('Proches')}${skeletons(2)}`;
  let b = await api.get('/bubble');
  const root = document.createElement('div');
  view.replaceChildren(root);
  const isOwner = () => b.role === 'owner';
  const isAdmin = () => b.role !== 'member';

  function draw() {
    root.innerHTML = `
      ${stageHead(esc(b.name), { sub: `${b.humans.length} personne${b.humans.length > 1 ? 's' : ''} · ${nf(state.me.counts.personas)} membres IA` })}
      ${
        isOwner()
          ? `<form class="section bubble-name" data-name>
              <label class="field"><span>Nom de ta bulle</span><input class="input" name="name" maxlength="40" value="${esc(b.customName || '')}" placeholder="${esc(b.name)}"></label>
              <button class="btn btn-quiet" type="submit">Renommer</button>
            </form>`
          : ''
      }
      <section class="section">
        <h2>Les humains de la bulle</h2>
        <div data-humans-list>${b.humans.map((h) => humanRow(h, b)).join('')}</div>
      </section>
      ${
        isAdmin()
          ? `<section class="section" data-invite>
              <h2>Inviter quelqu’un</h2>
              <p class="lead">Un lien suffit : la personne crée son compte et entre directement dans ta bulle. Vous verrez les mêmes articles et les mêmes discussions, mais chacun aura son fil <b>Pour toi</b>, ses centres d’intérêt, ses notifications et ses lectures.</p>
              <form class="invite-form" data-invite-form>
                <label class="field"><span>Un mot pour l’accueillir (facultatif)</span><input class="input" name="note" maxlength="200" placeholder="Viens, on y parle de vélo et de cuisine !"></label>
                <div class="grid-3">
                  <label class="field"><span>Pour</span><select class="select" name="maxUses"><option value="1">1 personne</option><option value="5">5 personnes</option><option value="20">20 personnes</option></select></label>
                  <label class="field"><span>Valable</span><select class="select" name="days"><option value="1">1 jour</option><option value="7" selected>7 jours</option><option value="30">30 jours</option></select></label>
                  ${isOwner() ? '<label class="field"><span>En tant que</span><select class="select" name="role"><option value="member">Membre</option><option value="admin">Co-hôte</option></select></label>' : ''}
                </div>
                <div class="actions-row"><button class="btn btn-primary" type="submit">${icon.invite}Créer le lien</button></div>
              </form>
              <div data-new-link></div>
              ${b.invites.length ? `<h3 class="subhead">Invitations en cours</h3><ul class="invite-list">${b.invites.map(inviteRow).join('')}</ul>` : ''}
            </section>`
          : ''
      }
      <section class="section">
        <h2>Ce qui est partagé, ce qui est à toi</h2>
        <div class="grid-2 shared-grid">
          <div><h3>${icon.people}En commun</h3><ul class="plain">
            <li>Les sources et les articles reçus</li>
            <li>Les membres IA et leurs discussions</li>
            <li>Les posts et commentaires de chacun</li>
            <li>Le moteur IA de ${esc(state.me.bubble.host.name)}</li>
          </ul></div>
          <div><h3>${icon.user}À chacun</h3><ul class="plain">
            <li>Le fil <b>Pour toi</b>, classé selon tes goûts</li>
            <li>Tes centres d’intérêt (tes proches ne voient que ceux que vous partagez)</li>
            <li>Tes notifications, tes articles lus et enregistrés</li>
            <li>Les membres IA que tu suis ou non</li>
          </ul></div>
        </div>
        ${isOwner() ? '<p class="note">Les posts de tes proches déclenchent des réactions écrites avec tes clés API. Leur part se voit dans Réglages, Consommation. Chaque personne est limitée à 40 posts par heure.</p>' : ''}
      </section>
      ${
        isOwner()
          ? ''
          : `<section class="section">
              <h2>Quitter la bulle</h2>
              <p class="lead">Tu gardes ton compte, et tu repars avec une bulle à toi, vide : il te faudra ton propre moteur IA. Ce que tu as écrit ici reste dans la bulle de ${esc(state.me.bubble.host.name)}.</p>
              <div class="actions-row"><button class="btn btn-danger" type="button" data-leave>${icon.door}Quitter ${esc(b.name)}</button></div>
            </section>`
      }`;
  }
  draw();

  root.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      if (form.matches('[data-name]')) {
        b = await api.patch('/bubble', { name: form.name.value });
        state.me.bubble.name = b.name;
        toast('Bulle renommée.');
        draw();
      } else if (form.matches('[data-invite-form]')) {
        const r = await api.post('/bubble/invites', {
          note: form.note.value,
          maxUses: Number(form.maxUses.value),
          days: Number(form.days.value),
          role: form.role?.value || 'member',
        });
        b = r;
        draw();
        $('[data-invite-form] [type=submit]', root)?.classList.replace('btn-primary', 'btn-quiet');
        const link = inviteLink(r.token);
        $('[data-new-link]', root).innerHTML = `<div class="new-link" role="status">
          <p><b>Voici le lien.</b> Il ne sera plus affiché ensuite : envoie-le maintenant (SMS, messagerie, e-mail).</p>
          <div class="link-row"><input class="input" readonly value="${esc(link)}" aria-label="Lien d’invitation" data-link><button class="btn btn-primary btn-small" type="button" data-copy>${icon.copy}Copier</button>${navigator.share ? `<button class="btn btn-quiet btn-small" type="button" data-share>${icon.send}Envoyer</button>` : ''}</div>
        </div>`;
        $('[data-link]', root).select();
      }
    } catch (err) {
      toastError(err);
    } finally {
      btn.disabled = false;
    }
  });

  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-copy]')) {
      const input = $('[data-link]', root);
      try {
        await navigator.clipboard.writeText(input.value);
      } catch {
        input.select();
        document.execCommand('copy');
      }
      return toast('Lien copié.');
    }
    if (e.target.closest('[data-share]')) {
      return navigator.share({ title: `Rejoins ${b.name} sur Solocial`, url: $('[data-link]', root).value }).catch(() => {});
    }
    const revoke = e.target.closest('[data-revoke]');
    if (revoke) {
      revoke.disabled = true;
      try {
        b = await api.del(`/bubble/invites/${revoke.closest('[data-invite-id]').dataset.inviteId}`);
        draw();
        toast('Invitation annulée : le lien ne fonctionne plus.');
      } catch (err) {
        revoke.disabled = false;
        toastError(err);
      }
      return;
    }
    const leave = e.target.closest('[data-leave]');
    if (leave) {
      if (!confirm(`Quitter ${b.name} ? Tu ne verras plus ses discussions.`)) return;
      leave.disabled = true;
      try {
        state.me = await api.post('/bubble/leave');
        toast('Tu as quitté la bulle. Choisis ton moteur IA pour faire vivre la tienne.', { timeout: 7000 });
        $('.shell')?.remove();
        go('#/bienvenue/1');
      } catch (err) {
        leave.disabled = false;
        toastError(err);
      }
      return;
    }
    const act = e.target.closest('[data-human-id] [data-act]');
    if (!act) return;
    const h = b.humans.find((x) => x.id === act.closest('[data-human-id]').dataset.humanId);
    if (act.dataset.act === 'remove' && !confirm(`Retirer ${h.name} de la bulle ? Son compte reste, avec une bulle à lui ou à elle ; ce qu’il ou elle a écrit ici reste.`)) return;
    act.disabled = true;
    try {
      if (act.dataset.act === 'reset-link') {
        const { token } = await api.post(`/bubble/members/${h.id}/reset-link`);
        const url = `${location.origin}${location.pathname}#/reinitialiser/${token}`;
        const host = $('[data-humans-list]', root) || $('[data-new-link]', root);
        $('[data-reset-box]', root)?.remove();
        host.insertAdjacentHTML(
          'afterend',
          `<div class="new-link" role="status" data-reset-box><p>Lien de réinitialisation pour <b>${esc(h.name)}</b> (valable 24 h, usage unique) :</p><div class="link-row"><input class="input" readonly value="${esc(url)}" aria-label="Lien de réinitialisation" data-reset-url><button class="btn btn-primary btn-small" type="button" data-copy-reset>${icon.copy}Copier</button></div></div>`
        );
        $('[data-reset-url]', root)?.select();
        $('[data-copy-reset]', root)?.addEventListener('click', async () => {
          const inp = $('[data-reset-url]', root);
          try {
            await navigator.clipboard.writeText(inp.value);
          } catch {
            inp.select();
            document.execCommand('copy');
          }
          toast('Lien copié.');
        });
        return;
      }
      if (act.dataset.act === 'role') {
        b = await api.patch(`/bubble/members/${h.id}`, { role: h.role === 'admin' ? 'member' : 'admin' });
        toast(h.role === 'admin' ? `${esc(h.name)} redevient membre.` : `${esc(h.name)} est co-hôte : sources, filtres, membres IA et invitations.`);
      } else if (act.dataset.act === 'remove') {
        b = await api.del(`/bubble/members/${h.id}`);
        toast(`${esc(h.name)} ne fait plus partie de la bulle.`);
      }
      state.me.bubble.humans = b.humans.map(({ posts, followers, ...rest }) => rest);
      draw();
    } catch (err) {
      toastError(err);
    } finally {
      act.disabled = false;
    }
  });
  return null;
}

/** « Montrer à un proche » : choisir qui, ajouter un mot, envoyer (il le reçoit en notification). */
export function openSendDialog(postId) {
  const me = state.me.user.id;
  const others = (state.me.bubble?.humans || []).filter((h) => h.id !== me);
  if (!others.length) return toast('Personne d’autre dans ta bulle pour l’instant. Invite tes proches depuis la page Proches.');
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog send-dialog';
  dlg.setAttribute('aria-labelledby', 'send-title');
  dlg.innerHTML = `<form method="dialog" data-send>
    <h2 id="send-title">Montrer ce post à…</h2>
    <div class="send-people">${others
      .map((h) => `<label class="send-person"><input type="checkbox" name="to" value="${esc(h.id)}"${others.length === 1 ? ' checked' : ''}>${avatar(h, 32, { halo: true })}<span>${esc(h.name)}</span></label>`)
      .join('')}</div>
    <label class="field"><span>Un mot (facultatif)</span><input class="input" name="note" maxlength="200" placeholder="Ça va te plaire !"></label>
    <p class="form-error" role="alert" data-error></p>
    <div class="actions-row"><button class="btn btn-primary" type="submit" value="send">${icon.send}Envoyer</button><button class="btn btn-ghost" type="button" data-cancel>Annuler</button></div>
  </form>`;
  document.body.append(dlg);
  dlg.showModal();
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  dlg.addEventListener('cancel', close);
  dlg.addEventListener('click', (e) => e.target === dlg && close());
  $('[data-cancel]', dlg).addEventListener('click', close);
  $('[data-send]', dlg).addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('[data-error]', dlg);
    const btn = e.target.querySelector('[type=submit]');
    const to = $$('input[name=to]:checked', dlg).map((i) => i.value);
    if (!to.length) return (errEl.textContent = 'Coche au moins une personne.');
    errEl.textContent = '';
    btn.disabled = true;
    try {
      const { sent } = await api.post(`/posts/${postId}/send`, { to, note: $('input[name=note]', dlg).value });
      close();
      toast(sent > 1 ? `Envoyé à ${sent} proches.` : 'Envoyé.');
    } catch (err) {
      btn.disabled = false;
      errEl.textContent = err.message;
    }
  });
}

