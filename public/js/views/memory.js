// Sur le profil d'un membre : sa vie en cours, ses liens avec les autres, et ce qu'il sait de toi.
import { api } from '../api.js';
import { avatar } from '../avatar.js';
import { esc, icon, timeAgo, toast, toastError, $ } from '../ui.js';

const firstName = (p) => p.name.split(' ')[0];

function memoryBox(p) {
  const list = p.memories.length
    ? `<ul class="memory-list">${p.memories
        .map(
          (m) => `<li data-memory="${esc(m.id)}">
            <span class="memory-fact">${esc(m.fact)}<small>${esc(timeAgo(m.createdAt))}</small></span>
            <button class="icon-btn" type="button" data-memory-edit aria-label="Corriger ce souvenir" title="Corriger">${icon.pencil}</button>
            <button class="icon-btn" type="button" data-memory-drop aria-label="Effacer ce souvenir" title="Effacer">${icon.trash}</button>
          </li>`
        )
        .join('')}</ul>`
    : `<p class="note">Rien pour l’instant. Les choses se retiennent au fil de vos échanges, et tu peux aussi en confier une ci-dessous.</p>`;
  return `<div class="profile-block" data-memories>
    <h2>Ce que ${esc(firstName(p))} sait de toi</h2>
    ${
      p.memoryEnabled
        ? `<p class="note">Toi seul·e vois cette liste. Ses messages peuvent y faire allusion, et ils sont visibles de ta bulle.</p>
           ${list}
           <form class="topic-add" data-memory-add><label class="sr-only" for="memory-add">À retenir</label><input class="input" id="memory-add" maxlength="160" placeholder="Je passe mon permis en mars…"><button class="btn btn-quiet btn-small" type="submit">${icon.plus}Retenir</button></form>
           <button class="link-btn" type="button" data-memory-toggle="off">Couper la mémoire pour tous les membres</button>`
        : `<p class="note">La mémoire est coupée : aucun membre ne retient quoi que ce soit de toi.</p>
           <button class="btn btn-quiet btn-small" type="button" data-memory-toggle="on">Activer la mémoire</button>`
    }
  </div>`;
}

export function memorySections(p) {
  const links = p.links?.length
    ? `<div class="profile-block"><h2>Ses liens dans la bulle</h2><ul class="link-list">${p.links
        .map(
          (l) => `<li><a href="#/@${esc(l.handle)}">${avatar(l, 30)}<span><b>${esc(l.name)}</b><small>${l.affinity > 0 ? 'complice' : 'ça frotte'}${l.note ? ` · ${esc(l.note)}` : ''}</small></span></a></li>`
        )
        .join('')}</ul></div>`
    : '';
  return `${p.life ? `<div class="profile-block"><h2>En ce moment dans la vie de ${esc(firstName(p))}</h2><p>« ${esc(p.life)} »</p></div>` : ''}${links}${memoryBox(p)}`;
}

export function bindMemory(root, p) {
  let envoiEnCours = false;
  const actualiserBouton = () => {
    const bouton = $('[data-memory-add] button', root);
    if (!bouton) return;
    bouton.disabled = envoiEnCours;
    bouton.innerHTML = envoiEnCours ? 'Envoi…' : `${icon.plus}Retenir`;
  };
  const redraw = () => {
    $('[data-memories]', root).outerHTML = memoryBox(p);
    if (envoiEnCours) actualiserBouton();
  };

  root.addEventListener('click', async (e) => {
    const toggle = e.target.closest('[data-memory-toggle]');
    const item = e.target.closest('[data-memory]');
    try {
      if (toggle) {
        const enabled = toggle.dataset.memoryToggle === 'on';
        if (!enabled && !confirm('Couper la mémoire efface tout ce que les membres ont retenu de toi. Continuer ?')) return;
        await api.put('/memory', { enabled });
        p.memoryEnabled = enabled;
        if (!enabled) p.memories = [];
        redraw();
        return;
      }
      if (!item) return;
      const memory = p.memories.find((m) => m.id === item.dataset.memory);
      if (!memory) return;
      if (e.target.closest('[data-memory-drop]')) {
        if (!confirm(`Effacer ce souvenir : « ${memory.fact} » ?`)) return;
        await api.del(`/memories/${memory.id}`);
        p.memories = p.memories.filter((m) => m !== memory);
        redraw();
        toast('Oublié.');
      } else if (e.target.closest('[data-memory-edit]')) {
        const fact = prompt('Corriger ce souvenir', memory.fact);
        if (fact === null || fact.trim() === memory.fact) return;
        Object.assign(memory, (await api.patch(`/memories/${memory.id}`, { fact })).memory);
        redraw();
      }
    } catch (err) {
      toastError(err);
    }
  });

  root.addEventListener('submit', async (e) => {
    if (!e.target.matches('[data-memory-add]')) return;
    e.preventDefault();
    const input = e.target.querySelector('input');
    if (envoiEnCours || !input.value.trim()) return;
    envoiEnCours = true;
    actualiserBouton();
    try {
      p.memories = (await api.post(`/personas/${p.id}/memories`, { fact: input.value })).memories;
      envoiEnCours = false;
      redraw();
      $('#memory-add', root)?.focus();
    } catch (err) {
      envoiEnCours = false;
      actualiserBouton();
      toastError(err);
    }
  });
}
