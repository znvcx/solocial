// Plafonds de dépense IA : par jour et par mois, avec la jauge de ce qui est déjà dépensé.
import { api } from '../api.js';
import { state } from '../state.js';
import { untilText } from '../components.js';
import { esc, toast, $ } from '../ui.js';
import { money } from './usage.js';

const cap = (v) => (v == null ? '' : String(v).replace('.', ','));

function meter(label, spent, limit) {
  if (limit == null) return `<div class="budget-meter off"><div class="budget-meter-row"><span>${label}</span><span>${money(spent)}, sans plafond</span></div></div>`;
  const ratio = limit > 0 ? spent / limit : 1;
  const tone = ratio >= 1 ? ' over' : ratio >= 0.8 ? ' near' : '';
  const pct = Math.min(100, Math.round(ratio * 100));
  return `<div class="budget-meter${tone}">
      <div class="budget-meter-row"><span>${label}</span><span>${money(spent)} sur ${money(limit)}</span></div>
      <div class="budget-bar" role="progressbar" aria-label="${esc(label)} : ${pct} % du plafond" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div>
    </div>`;
}

function status(b) {
  if (b.blocked === 'instance') return `<p class="budget-status over" role="status">Le budget des clés de l’instance est épuisé ${untilText(b.resetsAt)}. Ajoute ta propre clé pour continuer sans attendre.</p>`;
  if (b.blocked) return `<p class="budget-status over" role="status">Plafond ${b.blocked === 'daily' ? 'du jour' : 'du mois'} atteint : les membres IA se taisent ${untilText(b.resetsAt)}.</p>`;
  if (b.warn) return `<p class="budget-status near" role="status">Plus de 80 % du plafond ${b.warn === 'daily' ? 'du jour' : 'du mois'} est dépensé.</p>`;
  return '';
}

/** Monte le bloc « Budget » ; renvoie une fonction pour rafraîchir les jauges. */
export function mountBudget(root) {
  let b = null;
  const paint = () => {
    $('[data-budget-meters]', root).innerHTML = `${status(b)}${meter('Aujourd’hui', b.today, b.daily)}${meter('Ce mois-ci', b.month, b.monthly)}`;
    $('[data-budget-unpriced]', root).textContent = b.unpriced
      ? `${b.unpriced} appel${b.unpriced > 1 ? 's' : ''} de ce mois n’${b.unpriced > 1 ? 'ont' : 'a'} pas de tarif connu et ne compte${b.unpriced > 1 ? 'nt' : ''} pas : indique le tarif du moteur concerné (« Modifier ») pour qu’il soit plafonné aussi.`
      : '';
  };

  root.innerHTML = `
    <form class="budget-form" data-budget-form novalidate>
      <label class="field"><span>Plafond par jour</span><span class="money-input"><input class="input" name="daily" inputmode="decimal" autocomplete="off" placeholder="Aucun"><span aria-hidden="true">$</span></span></label>
      <label class="field"><span>Plafond par mois</span><span class="money-input"><input class="input" name="monthly" inputmode="decimal" autocomplete="off" placeholder="Aucun"><span aria-hidden="true">$</span></span></label>
      <button class="btn btn-primary" type="submit">Enregistrer</button>
    </form>
    <p class="form-error" data-budget-error role="alert"></p>
    <div class="budget-meters" data-budget-meters></div>
    <small class="note">Vérifié avant chaque appel IA. Plafond atteint : plus aucun texte n’est écrit, les likes continuent et les articles attendent la remise à zéro (minuit UTC pour le jour, le 1er du mois pour le mois). Le dernier appel lancé peut dépasser le plafond de quelques centimes. Laisse vide pour ne rien plafonner.</small>
    <small class="note err" data-budget-unpriced></small>`;

  const form = $('[data-budget-form]', root);
  const error = $('[data-budget-error]', root);

  async function refresh(fill = false) {
    try {
      b = await api.get('/settings/ai/budget');
    } catch (err) {
      error.textContent = err.message;
      return;
    }
    if (fill) {
      form.daily.value = cap(b.daily);
      form.monthly.value = cap(b.monthly);
    }
    paint();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    error.textContent = '';
    try {
      b = await api.put('/settings/ai/budget', { daily: form.daily.value, monthly: form.monthly.value });
      form.daily.value = cap(b.daily);
      form.monthly.value = cap(b.monthly);
      state.me.budget = b;
      paint();
      toast(b.daily == null && b.monthly == null ? 'Aucun plafond : la dépense n’est plus limitée.' : 'Budget enregistré');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });

  refresh(true);
  return () => refresh(false);
}
