// L'atelier : #/atelier (lancer une séance, retrouver les anciennes) et #/atelier/<id> (la suivre et intervenir).
import { api } from '../api.js';
import { go, onLive } from '../state.js';
import { avatar } from '../avatar.js';
import { stageHead, skeletons } from '../components.js';
import { esc, rich, icon, timeAgo, toast, toastError, autosize, $, $$ } from '../ui.js';

const STATUS = { running: 'en cours', paused: 'en pause', done: 'terminée', stopped: 'arrêtée' };
const PLACEHOLDER = {
  atelier: 'Ton objectif, et le contexte utile : « Trouver 50 inscrits à mon club de lecture d’ici juin, sans budget. »',
  proces: 'L’idée ou la question à juger : « Faut-il passer l’équipe à la semaine de quatre jours ? »',
  repetition: 'Colle ici le texte que tu comptes envoyer, et dis à qui.',
};
/** Appels au modèle d'une séance : une prise de parole par membre et par tour, plus la synthèse. */
const calls = (seats, rounds) => seats * rounds + 1;

async function renderList(view) {
  view.innerHTML = `${stageHead('Atelier', { back: true })}${skeletons(2)}`;
  const { sessions, formats } = await api.get('/brainstorms');
  let format = formats[0];
  view.innerHTML = `
    ${stageHead('Atelier', { back: true, sub: 'Fais travailler ta bulle sur ton sujet' })}
    <form class="section" data-new>
      <div class="segmented" role="group" aria-label="Format de la séance">${formats.map((f) => `<button type="button" data-format="${f.key}" aria-pressed="${f === format}">${esc(f.label)}</button>`).join('')}</div>
      <p class="note" data-hint></p>
      <label class="field"><span>Ton sujet</span><textarea class="textarea" name="topic" maxlength="2000" rows="4" required></textarea></label>
      <div class="actions-row">
        <label class="field"><span>Participants</span><select class="select" name="seats">${[3, 4, 5, 6].map((n) => `<option${n === 4 ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
        <button class="btn btn-primary" type="submit">${icon.bulb}Lancer la séance</button>
      </div>
      <p class="note" data-cost></p>
      <p class="form-error" role="alert" data-error></p>
    </form>
    ${
      sessions.length
        ? `<div class="bs-list">${sessions
            .map((s) => `<a class="bs-item" href="#/atelier/${s.id}"><span class="bs-kind">${esc(s.formatLabel)} · ${STATUS[s.status]} · ${esc(timeAgo(s.createdAt))}</span><span class="bs-topic">${esc(s.topic.slice(0, 140))}</span></a>`)
            .join('')}</div>`
        : '<div class="empty"><h2>Aucune séance</h2><p>Lance un sujet : quelques membres aux avis opposés en débattent, tu interviens quand tu veux, et tu repars avec une synthèse.</p></div>'
    }`;

  const form = $('[data-new]', view);
  const refresh = () => {
    $('[data-hint]', form).textContent = format.hint;
    form.topic.placeholder = PLACEHOLDER[format.key] || '';
    $('[data-cost]', form).textContent = `Environ ${calls(Number(form.seats.value), format.rounds)} appels à ton moteur IA. La séance n’est visible que de toi.`;
  };
  refresh();
  form.seats.addEventListener('change', refresh);
  form.addEventListener('click', (e) => {
    const b = e.target.closest('[data-format]');
    if (!b) return;
    format = formats.find((f) => f.key === b.dataset.format);
    $$('[data-format]', form).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    refresh();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    const error = $('[data-error]', form);
    error.textContent = '';
    btn.disabled = true;
    try {
      const { session } = await api.post('/brainstorms', { format: format.key, topic: form.topic.value, seats: Number(form.seats.value) });
      go(`#/atelier/${session.id}`);
    } catch (err) {
      btn.disabled = false;
      error.textContent = err.message;
    }
  });
  return null;
}

function turn(t) {
  const who = t.human ? `<b>${esc(t.name)}</b><span class="bs-role">toi</span>` : `${t.handle ? `<a href="#/@${esc(t.handle)}"><b>${esc(t.name)}</b></a>` : `<b>${esc(t.name)}</b>`}<span class="bs-role">${esc(t.role)}</span>`;
  return `<div class="bs-turn${t.human ? ' is-mine' : ''}">
    ${t.human ? '' : avatar({ name: t.name, handle: t.handle, avatarSeed: t.avatarSeed || t.name }, 36)}
    <div class="bs-bubble"><p class="bs-who">${who}</p><p>${rich(t.content)}</p></div>
  </div>`;
}

const synthesisText = (s) => [s.synthesis.verdict, ...s.synthesis.sections.map((x) => `${x.title}\n${x.items.map((i) => `- ${i}`).join('\n')}`)].filter(Boolean).join('\n\n');

function synthesisCard(s) {
  return `<section class="bs-synthesis">
    <h2>Synthèse</h2>
    <p class="bs-verdict">${esc(s.synthesis.verdict)}</p>
    ${s.synthesis.sections.map((x) => `<h3>${esc(x.title)}</h3><ul>${x.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`).join('')}
    <div class="actions-row"><button class="btn btn-quiet btn-small" type="button" data-bs="copy">${icon.copy}Copier</button><button class="btn btn-quiet btn-small" type="button" data-bs="more">Un tour de plus</button></div>
  </section>`;
}

async function renderSession(view, id) {
  view.innerHTML = `${stageHead('Atelier', { back: true })}${skeletons(3)}`;
  let session = (await api.get(`/brainstorms/${id}`)).session;
  view.innerHTML = `
    <div data-head></div>
    <div data-body></div>
    <form class="bs-say" data-say>
      <label class="sr-only" for="bs-input">Intervenir</label>
      <textarea class="textarea" id="bs-input" maxlength="800" rows="2" placeholder="Précise, objecte, ajoute une contrainte…"></textarea>
      <button class="btn btn-primary btn-small" type="submit">Intervenir</button>
    </form>`;

  function draw() {
    const s = session;
    $('[data-head]', view).innerHTML = stageHead(esc(s.formatLabel), { back: true, sub: `${STATUS[s.status]} · tour ${Math.min(s.round, s.rounds)} sur ${s.rounds}` });
    const seats = `<div class="bs-seats">${s.seats.map((p) => `<span class="chip">${avatar(p, 20)}${esc(p.name)} · ${esc(p.role)}</span>`).join('')}</div>`;
    const control =
      s.status === 'running'
        ? `<div class="bs-state" role="status"><span>${s.speaking ? `${esc(s.speaking)} réfléchit…` : 'Le modérateur rédige la synthèse…'}</span><button class="btn btn-ghost btn-small" type="button" data-bs="stop">Arrêter</button></div>`
        : s.status !== 'done'
          ? `<div class="bs-state" role="status"><span>${s.status === 'paused' ? s.error ? `Séance en pause. ${esc(s.error)}` : 'Séance en pause (absence, budget atteint ou moteur en panne).' : 'Séance arrêtée.'}</span><button class="btn btn-quiet btn-small" type="button" data-bs="resume">Reprendre</button></div>`
          : '';
    $('[data-body]', view).innerHTML = `
      <div class="bs-brief"><p>${rich(s.topic)}</p>${seats}</div>
      <div class="bs-turns">${s.turns.map(turn).join('')}</div>
      ${control}
      ${s.synthesis ? synthesisCard(s) : ''}
      <div class="actions-row bs-foot"><button class="btn btn-ghost btn-small" type="button" data-bs="delete">${icon.trash}Supprimer la séance</button></div>`;
    syncBusy();
  }
  // Actions en cours : conservées d'un rendu à l'autre pour empêcher le double envoi.
  const pending = new Set();
  function syncBusy() {
    view.querySelectorAll('[data-bs]').forEach((b) => { b.disabled = pending.has(b.dataset.bs); });
  }
  draw();

  const update = (r) => {
    session = r.session;
    draw();
  };
  const reload = () => api.get(`/brainstorms/${id}`).then(update).catch(() => {});
  const off = onLive((type, data) => type === 'brainstorm' && data.id === id && reload());
  // Filet : une séance mise en pause (panne, budget) n'émet rien.
  const timer = setInterval(() => session.status === 'running' && !document.hidden && reload(), 15_000);

  const input = $('#bs-input', view);
  autosize(input);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) input.form.requestSubmit();
  });

  const onClick = async (e) => {
    const action = e.target.closest('[data-bs]')?.dataset.bs;
    if (!action || pending.has(action)) return;
    let failed = false;
    try {
      if (action === 'copy') {
        await navigator.clipboard.writeText(synthesisText(session));
        return toast('Synthèse copiée.');
      }
      if (action === 'delete') {
        if (!confirm('Supprimer cette séance et sa synthèse ?')) return;
        pending.add(action);
        syncBusy();
        await api.del(`/brainstorms/${id}`);
        return go('#/atelier');
      }
      pending.add(action);
      syncBusy();
      update(await api.post(`/brainstorms/${id}/${action}`));
    } catch (err) {
      failed = true;
      toastError(err);
    } finally {
      // Après une suppression réussie, le bouton reste bloqué jusqu'au changement de page.
      if (failed || action !== 'delete') pending.delete(action);
      syncBusy();
    }
  };
  const onSubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('[type=submit]');
    if (btn.disabled || !input.value.trim()) return;
    btn.disabled = true;
    try {
      update(await api.post(`/brainstorms/${id}/say`, { content: input.value }));
      input.value = '';
      input.dispatchEvent(new Event('input'));
    } catch (err) {
      toastError(err);
    } finally {
      btn.disabled = false;
    }
  };
  $('[data-body]', view).addEventListener('click', onClick);
  $('[data-say]', view).addEventListener('submit', onSubmit);

  return () => {
    off();
    clearInterval(timer);
  };
}

export const render = (view, id) => (id ? renderSession(view, id) : renderList(view));
