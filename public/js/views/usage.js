// Consommation des moteurs IA : coût estimé sur 30 jours, barres quotidiennes, détail par moteur.
import { api } from '../api.js';
import { esc, $ } from '../ui.js';

const usd = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usdFine = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 3, maximumFractionDigits: 3 });
const compact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat('fr-FR');
const dayFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

export function money(v) {
  if (!v) return usd.format(0);
  if (v < 0.001) return `< ${usdFine.format(0.001)}`;
  return v < 1 ? usdFine.format(v) : usd.format(v);
}
const plural = (n, word) => `${whole.format(n)} ${word}${n > 1 ? 's' : ''}`;
const rate = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 0, maximumFractionDigits: 2 });
const priceText = (p) => (p && !p.input && !p.output ? 'gratuit' : p ? `${rate.format(p.input)} / ${rate.format(p.output)} par million de jetons` : 'tarif inconnu');

function chart(days) {
  const max = Math.max(...days.map((d) => d.cost));
  if (!max) return '<p class="usage-empty">Aucune dépense sur les 30 derniers jours.</p>';
  const W = 600;
  const H = 120;
  const gap = 2;
  const bw = (W - gap * (days.length - 1)) / days.length;
  const bars = days
    .map((d, i) => {
      const h = d.cost ? Math.max(3, (d.cost / max) * (H - 4)) : 0;
      const x = i * (bw + gap);
      const label = `${dayFmt.format(new Date(d.day))} : ${money(d.cost)}, ${plural(d.calls, 'appel')}`;
      // La zone de survol couvre toute la hauteur, plus large que la barre elle-même.
      return `<g class="ubar" tabindex="0" role="img" aria-label="${esc(label)}" data-tip="${esc(label)}">
        <rect class="hit" x="${x}" y="0" width="${bw + gap}" height="${H}"></rect>
        ${h ? `<path class="bar" d="M${x},${H} v${-(h - 3)} q0,-3 3,-3 h${bw - 6} q3,0 3,3 v${h - 3} z"></path>` : `<rect class="zero" x="${x}" y="${H - 1}" width="${bw}" height="1"></rect>`}
      </g>`;
    })
    .join('');
  const first = dayFmt.format(new Date(days[0].day));
  return `<figure class="usage-chart">
      <span class="usage-max">max. ${money(max)} par jour</span>
      <div class="usage-plot">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Dépense quotidienne sur 30 jours">${bars}</svg>
        <div class="usage-tip" data-tip-box hidden></div>
      </div>
      <figcaption><span>${esc(first)}</span><span>aujourd’hui</span></figcaption>
    </figure>`;
}

function keyRow(k) {
  const m = k.month;
  return `<div class="usage-key${k.deleted ? ' deleted' : ''}">
      <div class="usage-key-info">
        <strong>${esc(k.label)}</strong>
        <span class="meta">
          <span>${plural(m.calls, 'appel')}</span>
          <span>${compact.format(m.input)} jetons lus, ${compact.format(m.output)} écrits</span>
          ${k.deleted ? '' : `<span>${priceText(k.price)}</span>`}
        </span>
      </div>
      <div class="usage-key-cost">
        <strong>${m.unpriced && !m.cost ? '?' : money(m.cost)}</strong>
        <span>${money(k.all.cost)} au total</span>
      </div>
    </div>`;
}

/** Monte le bloc « Consommation » (la sienne, ou celle de l'instance selon url) ; renvoie une fonction pour le rafraîchir. */
export function mountUsage(root, { url = '/settings/ai/usage' } = {}) {
  async function refresh() {
    let u;
    try {
      u = await api.get(url);
    } catch (err) {
      root.innerHTML = `<p class="form-error">${esc(err.message)}</p>`;
      return;
    }
    const t = u.totals;
    const unpriced = t.month.unpriced;
    root.innerHTML = `
      <div class="usage-head">
        <div class="usage-hero"><strong>${money(t.month.cost)}</strong><span>sur les 30 derniers jours</span></div>
        <dl class="usage-stats">
          <div><dt>Aujourd’hui</dt><dd>${money(t.today.cost)}</dd></div>
          <div><dt>7 jours</dt><dd>${money(t.week.cost)}</dd></div>
          <div><dt>Depuis le début</dt><dd>${money(t.all.cost)}</dd></div>
        </dl>
      </div>
      ${chart(u.days)}
      <div class="usage-keys">${u.keys.map(keyRow).join('')}</div>
      <p class="note">Estimation calculée à partir des jetons comptés par Solocial et des tarifs publics des modèles. La facture de ton fournisseur fait foi. Pour corriger un tarif, ouvre « Modifier » sur le moteur.${
        unpriced ? ` ${plural(unpriced, 'appel')} sur 30 jours n’${unpriced > 1 ? 'ont' : 'a'} pas de tarif connu et ne ${unpriced > 1 ? 'sont' : 'est'} pas compté${unpriced > 1 ? 's' : ''}.` : ''
      }</p>`;

    const tip = $('[data-tip-box]', root);
    const plot = $('.usage-plot', root);
    if (!tip) return;
    const show = (g) => {
      const box = plot.getBoundingClientRect();
      const r = g.querySelector('.hit').getBoundingClientRect();
      tip.textContent = g.dataset.tip;
      tip.hidden = false;
      const half = tip.offsetWidth / 2;
      const x = Math.min(Math.max(r.left + r.width / 2 - box.left, half), box.width - half);
      tip.style.left = `${x}px`;
      plot.querySelectorAll('.ubar.on').forEach((n) => n.classList.remove('on'));
      g.classList.add('on');
    };
    const hide = () => {
      tip.hidden = true;
      plot.querySelectorAll('.ubar.on').forEach((n) => n.classList.remove('on'));
    };
    plot.querySelectorAll('.ubar').forEach((g) => {
      g.addEventListener('pointerenter', () => show(g));
      g.addEventListener('focus', () => show(g));
      g.addEventListener('blur', hide);
    });
    plot.addEventListener('pointerleave', hide);
  }
  refresh();
  return refresh;
}
