// La relation d'un membre IA avec toi : libellés et réglages, partagés par le profil, les commentaires et les réglages.
import { esc } from './ui.js';

// Seuils (niveau d'écho minimal) : un membre est hostile à -2 et moins, comme côté serveur.
const LEVELS = [
  [80, 'Fan', 'te soutient avec enthousiasme'],
  [55, 'Complice', 'te soutient le plus souvent, avec quelques réserves'],
  [30, 'Regard critique', 'nuance et te contredit avec courtoisie'],
  [-1, 'Contradicteur', 'te contredit souvent, arguments à l’appui'],
  [-5, 'Hostile', 'te clashe et t’insulte sans retenue'],
];
export const relationLevel = (v) => LEVELS.find(([min]) => v >= min) || LEVELS[LEVELS.length - 1];

/** Choix proposés : null = laisser vivre la relation (son caractère, puis ce que vous vivez ensemble). */
export const RELATION_CHOICES = [
  [null, 'Laisser vivre'],
  [90, 'Fan'],
  [65, 'Complice'],
  [40, 'Critique'],
  [10, 'Contradicteur'],
  [-5, 'Hostile'],
];
/** Réglage « envers moi » par défaut : les mêmes niveaux, sans le choix « laisser vivre ». */
export const SELF_CHOICES = [
  [null, 'Selon leur caractère'],
  [90, 'Fan-club'],
  [65, 'Complices'],
  [40, 'Regard critique'],
  [10, 'Contradicteurs'],
  [-5, 'Hostiles'],
];

const nearest = (v) => RELATION_CHOICES.filter(([x]) => x !== null).reduce((a, b) => (Math.abs(b[0] - v) < Math.abs(a[0] - v) ? b : a))[0];

/** D'où vient la relation, en clair. */
export function relationWhy(r) {
  if (r.source === 'host') return 'l’hôte de la bulle n’autorise pas les membres hostiles';
  if (r.manual !== null) return 'c’est toi qui l’as choisi';
  if (r.source === 'mood') return r.mood > 0 ? 'à force de vos échanges, il ou elle t’apprécie' : 'il ou elle t’en veut de la façon dont tu lui as parlé';
  if (r.source === 'default') return 'ton réglage « envers moi »';
  return 'son caractère';
}

/** Bloc « Avec toi » du profil d'un membre. */
export function relationCard(p) {
  const r = p.relation;
  const [, label, does] = relationLevel(r.echo);
  const [, ownLabel] = relationLevel(r.own);
  const pressed = r.manual === null ? null : nearest(r.manual);
  const first = esc(p.name.split(' ')[0]);
  return `<section class="relation-card" data-relation aria-labelledby="relation-title">
    <h3 id="relation-title">Avec toi : <b>${label}</b></h3>
    <p>${first} ${does} (${relationWhy(r)}).${ownLabel !== label ? ` Avec les autres : ${ownLabel.toLowerCase()}.` : ''}</p>
    <div class="segmented" role="group" aria-label="Sa relation avec toi">
      ${RELATION_CHOICES.filter(([v]) => r.hostileAllowed !== false || v === null || v > -2).map(([v, l]) => `<button type="button" data-rel="${v === null ? 'auto' : v}" aria-pressed="${v === pressed}">${l}</button>`).join('')}
    </div>
    <small class="note">Ce choix ne vaut que pour toi : avec les autres, ${first} garde son caractère. «&nbsp;Laisser vivre&nbsp;» : son attitude suit la façon dont tu lui parles.</small>
    ${r.manual !== null || Math.abs(r.mood) >= 5 ? '<button class="btn btn-ghost btn-small" type="button" data-rel-reset>Repartir de zéro</button>' : ''}
  </section>`;
}
