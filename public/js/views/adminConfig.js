import { api } from '../api.js';
import { state } from '../state.js';
import { stageHead } from '../components.js';
import { esc, icon, toast, toastError, fullDate, $, $$ } from '../ui.js';
import { applyPublicConfig } from '../app.js';
import { avatar } from '../avatar.js';
import { mountEngines, instanceScope } from './aiform.js';
import { mountUsage, money } from './usage.js';
import { mountTelemetryCard } from '../telemetry.js';

const REDACTED = '__REDACTED__';
const ACTION_LABELS = {
  update: 'Mise à jour',
  reset: 'Réinitialisation',
  import: 'Import JSON',
  rollback: 'Restauration',
};

const deepClone = (v) => (Array.isArray(v) ? [...v] : v && typeof v === 'object' ? { ...v } : v);
const equalVal = (a, b) => {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => x === b[i]);
  if (a && b && typeof a === 'object' && typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
};

function formatDisplay(def, val) {
  if (def?.secret) {
    if (val === REDACTED) return '•••• (masqué)';
    if (val && typeof val === 'object') return val.configured ? `Configuré${val.hint ? ` (••••${val.hint})` : ''}` : 'Non défini';
    return val ? '•••• (modifié)' : 'Effacé / vide';
  }
  if (val === '' || val === null || val === undefined) return 'Vide';
  if (typeof val === 'boolean') return val ? 'Activé' : 'Désactivé';
  if (Array.isArray(val)) return val.length ? val.join(' · ') : 'Liste vide';
  if (def?.type === 'select' && def.options) {
    const opt = def.options.find((o) => o.value === val);
    return opt ? opt.label : String(val);
  }
  return def?.unit ? `${val} ${def.unit}` : String(val);
}

function validateField(def, raw) {
  if (def.type === 'number') {
    const n = Number(raw);
    if (!Number.isFinite(n)) return 'Nombre invalide.';
    if (Number.isInteger(def.step ?? 1) && !Number.isInteger(n)) return 'Nombre entier attendu.';
    if (def.min !== undefined && n < def.min) return `Minimum ${def.min}.`;
    if (def.max !== undefined && n > def.max) return `Maximum ${def.max}.`;
  } else if (def.type === 'url') {
    const v = String(raw || '').trim();
    if (!v) return def.allowEmpty ? null : 'URL requise.';
    try {
      const u = new URL(v);
      if (!['http:', 'https:'].includes(u.protocol)) return 'Utilise http:// ou https://.';
    } catch {
      return 'URL invalide.';
    }
  } else if (def.type === 'color') {
    if (!/^#[0-9a-f]{6}$/i.test(String(raw || '').trim())) return 'Format #rrggbb requis.';
  } else if (def.type === 'string' || def.type === 'textarea') {
    const v = String(raw || '').trim();
    if (def.minLength && v.length < def.minLength) return `Au moins ${def.minLength} caractère(s).`;
    if (def.maxLength && v.length > def.maxLength) return `Maximum ${def.maxLength} caractères.`;
    if (v && def.pattern && !new RegExp(def.pattern).test(def.lowercase ? v.toLowerCase() : v)) return def.patternError || 'Format invalide.';
  } else if (def.type === 'list' && Array.isArray(raw)) {
    if (def.maxItems && raw.length > def.maxItems) return `Maximum ${def.maxItems} éléments.`;
  }
  return null;
}

function confirmDialog(title, message, confirmLabel = 'Confirmer', { danger = false } = {}) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'cfg-dialog';
    dlg.setAttribute('aria-labelledby', 'cfg-confirm-title');
    dlg.innerHTML = `<form method="dialog" class="cfg-dialog-body">
      <h2 id="cfg-confirm-title">${esc(title)}</h2>
      <p class="lead">${esc(message)}</p>
      <div class="actions-row">
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" value="ok" type="submit">${esc(confirmLabel)}</button>
        <button class="btn btn-ghost" value="cancel" type="button" data-dlg-cancel>Annuler</button>
      </div>
    </form>`;
    document.body.append(dlg);
    const done = (ok) => {
      dlg.close();
      dlg.remove();
      resolve(ok);
    };
    dlg.querySelector('[data-dlg-cancel]').addEventListener('click', () => done(false));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(false);
    });
    dlg.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      done(true);
    });
    dlg.showModal();
  });
}

/** Texte court avec **gras** et `code`, sans autre balise : tout le reste est échappé. */
const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>');

/** Mode d'emploi d'une section (étapes, liens, bouton d'essai), décrit dans le schéma. */
function renderGuide(sec) {
  const g = sec.guide;
  if (!g) return '';
  return `<div class="cfg-guide" data-guide="${esc(sec.id)}">
    <h3>${esc(g.title)}</h3>
    <ol>${g.steps.map((t) => `<li>${inline(t)}</li>`).join('')}</ol>
    ${g.links?.length ? `<p class="cfg-guide-links">${g.links.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}</a>`).join(' · ')}</p>` : ''}
    ${g.note ? `<p class="cfg-help">${esc(g.note)}</p>` : ''}
    ${g.action ? `<div class="cfg-guide-action"><button type="button" class="btn btn-quiet btn-small" data-guide-action="${esc(sec.id)}">${esc(g.action.label)}</button><p class="cfg-guide-result" data-guide-result="${esc(sec.id)}" role="status" aria-live="polite"></p></div>` : ''}
  </div>`;
}

function renderControl(def, val, hasSecretDraft) {
  const id = `cfg-${def.key.replace(/\./g, '-')}`;
  switch (def.type) {
    case 'boolean':
      return `<button type="button" class="cfg-switch" role="switch" id="${id}" data-cfg-bool="${esc(def.key)}" aria-checked="${val ? 'true' : 'false'}" aria-label="${esc(def.label)}">
        <span class="cfg-switch-thumb"></span>
      </button>`;
    case 'select':
      return `<select class="select" id="${id}" data-cfg-input="${esc(def.key)}">
        ${def.options.map((o) => `<option value="${esc(String(o.value))}"${o.value === val ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}
      </select>`;
    case 'color': {
      const hex = /^#[0-9a-f]{6}$/i.test(String(val || '')) ? val : def.default;
      return `<div class="cfg-color">
        <input type="color" id="${id}" value="${esc(hex)}" data-cfg-color="${esc(def.key)}" aria-label="${esc(def.label)}">
        <input class="input cfg-color-hex" type="text" value="${esc(String(val || ''))}" maxlength="7" data-cfg-input="${esc(def.key)}" aria-label="Code hexadécimal de ${esc(def.label)}">
      </div>`;
    }
    case 'number':
      return `<div class="cfg-range">
        <input type="range" min="${def.min}" max="${def.max}" step="${def.step ?? 1}" value="${esc(String(val))}" data-cfg-range="${esc(def.key)}" aria-label="${esc(def.label)}">
        <div class="cfg-range-num">
          <input class="input" type="number" id="${id}" min="${def.min}" max="${def.max}" step="${def.step ?? 1}" value="${esc(String(val))}" data-cfg-input="${esc(def.key)}">
          ${def.unit ? `<span class="cfg-unit">${esc(def.unit)}</span>` : ''}
        </div>
      </div>`;
    case 'textarea':
      return `<textarea class="textarea" id="${id}" rows="2" maxlength="${def.maxLength || 500}" placeholder="${esc(def.placeholder || '')}" data-cfg-input="${esc(def.key)}">${esc(String(val || ''))}</textarea>`;
    case 'url':
      return `<input class="input" type="url" id="${id}" maxlength="${def.maxLength || 300}" placeholder="${esc(def.placeholder || 'https://…')}" value="${esc(String(val || ''))}" data-cfg-input="${esc(def.key)}">`;
    case 'list': {
      const items = Array.isArray(val) ? val : [];
      return `<div class="cfg-list" data-cfg-list="${esc(def.key)}">
        <div class="cfg-chips">
          ${items.map((item, i) => `<span class="cfg-chip">${esc(item)}<button type="button" data-list-del="${i}" aria-label="Retirer ${esc(item)}">${icon.close}</button></span>`).join('') || '<span class="cfg-empty-list">Aucun élément</span>'}
        </div>
        <div class="cfg-list-add">
          <input class="input" type="text" id="${id}" maxlength="${def.itemMaxLength || 32}" placeholder="Ajouter un élément…" data-list-input>
          <button class="btn btn-quiet btn-small" type="button" data-list-add>${icon.plus}Ajouter</button>
        </div>
      </div>`;
    }
    case 'secret': {
      const configured = val && typeof val === 'object' ? !!val.configured : !!val;
      const hint = val && typeof val === 'object' ? val.hint : null;
      const draftNote = hasSecretDraft === '' ? 'Sera effacé à l’enregistrement' : hasSecretDraft ? 'Nouvelle valeur prête à chiffrer' : configured ? `Configuré${hint ? ` (••••${hint})` : ''}` : 'Non défini';
      return `<div class="cfg-secret">
        <input class="input" type="password" id="${id}" autocomplete="new-password" placeholder="${configured ? 'Laisser vide pour conserver le secret actuel' : 'Coller le jeton secret…'}" value="${hasSecretDraft && hasSecretDraft !== '' ? esc(hasSecretDraft) : ''}" data-cfg-secret="${esc(def.key)}">
        <button class="btn btn-ghost btn-small" type="button" data-secret-clear="${esc(def.key)}"${configured || hasSecretDraft ? '' : ' hidden'}>Effacer</button>
        <small class="note cfg-secret-status">${esc(draftNote)}</small>
      </div>`;
    }
    default:
      return `<input class="input" type="text" id="${id}" maxlength="${def.maxLength || 200}" placeholder="${esc(def.placeholder || '')}" value="${esc(String(val || ''))}" data-cfg-input="${esc(def.key)}">`;
  }
}

// Onglets réservés à l'administrateur de l'instance (les co-hôtes de sa bulle n'ont que la configuration).
const ADMIN_TABS = ['ia', 'comptes', 'participation'];

function accountRow(u) {
  const keys = u.ownKeys ? `${u.ownKeys} clé${u.ownKeys > 1 ? 's' : ''} personnelle${u.ownKeys > 1 ? 's' : ''}` : 'pas de clé personnelle';
  const how = u.ownKeys ? 'utilise sa clé' : u.instanceKeys ? 'utilise les clés de l’instance' : u.host ? `dépend de ${esc(u.host)}` : 'doit ajouter sa clé';
  return `<div class="account" data-account="${esc(u.id)}">
    ${avatar(u, 40)}
    <div class="account-info">
      <strong>${esc(u.name)}${u.self ? ' <span class="chip small">toi</span>' : ''}${u.admin ? ' <span class="chip small">administrateur</span>' : ''}</strong>
      <span class="note">${esc(u.email)}${u.host ? ` · dans la bulle de ${esc(u.host)}` : ''}</span>
      <span class="note">${keys}, ${how}${u.month.calls ? ` · ${money(u.month.cost)} ce mois-ci sur l’instance` : ''}</span>
    </div>
    <div class="account-acts">
      <label class="check"><input type="checkbox" data-access${u.instanceKeys ? ' checked' : ''}${u.admin ? ' disabled' : ''}> <span>Clés de l’instance</span></label>
      <button class="btn btn-ghost btn-small" type="button" data-admin-role>${u.admin ? 'Retirer l’administration' : 'Nommer administrateur'}</button>
    </div>
  </div>`;
}

/** Comptes de l'instance : qui peut utiliser ses clés, qui l'administre. */
async function mountAccounts(root) {
  let users = [];
  const paint = () => (root.innerHTML = `<div class="accounts">${users.map(accountRow).join('')}</div>`);
  const save = async (id, patch, done) => {
    try {
      users = (await api.patch(`/admin/instance/users/${id}`, patch)).users;
      toast(done);
    } catch (err) {
      toastError(err);
    }
    paint();
  };
  root.addEventListener('change', (e) => {
    if (!e.target.matches('[data-access]')) return;
    const u = users.find((x) => x.id === e.target.closest('[data-account]').dataset.account);
    e.target.disabled = true;
    save(u.id, { instanceKeys: e.target.checked }, e.target.checked ? `${esc(u.name)} peut utiliser les clés de l’instance.` : `${esc(u.name)} n’utilise plus les clés de l’instance.`);
  });
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-admin-role]');
    if (!b) return;
    const u = users.find((x) => x.id === b.closest('[data-account]').dataset.account);
    const ok = await confirmDialog(
      u.admin ? `Retirer l’administration à ${u.name} ?` : `Nommer ${u.name} administrateur ?`,
      u.admin ? 'Cette personne n’aura plus accès à la configuration, aux clés de l’instance ni aux comptes.' : 'Cette personne pourra tout régler ici : configuration, clés de l’instance et comptes, y compris le tien.',
      u.admin ? 'Retirer' : 'Nommer administrateur',
      { danger: true }
    );
    if (!ok) return;
    b.disabled = true;
    await save(u.id, { admin: !u.admin }, 'Droits enregistrés');
    // On vient peut-être de se retirer soi-même : la page se recharge avec les bons droits.
    if (u.self) location.reload();
  });
  try {
    users = (await api.get('/admin/instance/users')).users;
    paint();
  } catch (err) {
    root.innerHTML = `<p class="form-error">${esc(err.message)}</p>`;
  }
}

export async function render(view, initialTab = null) {
  if (!state.me?.canConfigure) {
    view.innerHTML = `${stageHead('Administration', { back: true })}
      <div class="empty"><h2>Accès réservé</h2><p>Ce panneau de configuration est strictement réservé aux administrateurs de l’instance.</p><a class="btn btn-quiet" href="#/reglages">Revenir aux réglages</a></div>`;
    return null;
  }
  const admin = !!state.me.isInstanceAdmin;

  view.innerHTML = `${stageHead('Configuration', { sub: 'Chargement des paramètres…', back: true })}<div class="empty">Chargement…</div>`;

  let payload;
  let history = [];
  try {
    [payload, { history }] = await Promise.all([api.get('/admin/config'), api.get('/admin/config/history?limit=30')]);
  } catch (err) {
    view.innerHTML = `${stageHead('Configuration', { back: true })}<div class="empty"><h2>Impossible de charger la configuration</h2><p>${esc(err.message)}</p></div>`;
    return null;
  }

  const schemaByKey = new Map(payload.schema.map((d) => [d.key, d]));
  let savedValues = Object.fromEntries(Object.entries(payload.values).map(([k, v]) => [k, deepClone(v)]));
  let draft = {}; // { key: newValue }
  let fieldErrors = {};
  let activeTab = admin && ADMIN_TABS.includes(initialTab) ? initialTab : payload.sections[0]?.id || 'all';
  let search = '';
  let onlyModified = false;
  let previewMode = false;

  const currentValue = (key) => (key in draft ? draft[key] : savedValues[key]);
  const isDirty = (key) => {
    if (!(key in draft)) return false;
    const def = schemaByKey.get(key);
    if (def?.secret) return true;
    return !equalVal(draft[key], savedValues[key]);
  };
  const isNonDefault = (key) => {
    const def = schemaByKey.get(key);
    const cur = currentValue(key);
    if (def?.secret) return !!(cur && typeof cur === 'object' ? cur.configured : cur);
    return !equalVal(cur, payload.defaults[key]);
  };
  const dirtyKeys = () => Object.keys(draft).filter(isDirty);

  function syncPreview() {
    if (!previewMode) return;
    const preview = {};
    for (const def of payload.schema) {
      if (def.public && !def.secret) preview[def.key] = currentValue(def.key);
    }
    applyPublicConfig(preview);
  }

  function disablePreview() {
    previewMode = false;
    applyPublicConfig(state.me?.config || {});
  }

  function setDraft(key, value) {
    const def = schemaByKey.get(key);
    if (!def) return;
    if (def.secret) {
      draft[key] = value;
      delete fieldErrors[key];
    } else if (equalVal(value, savedValues[key])) {
      delete draft[key];
      delete fieldErrors[key];
    } else {
      draft[key] = value;
      const err = validateField(def, value);
      if (err) fieldErrors[key] = err;
      else delete fieldErrors[key];
    }
    syncPreview();
    drawChrome();
  }

  function renderFieldRow(def) {
    const cur = currentValue(def.key);
    const dirty = isDirty(def.key);
    const modified = isNonDefault(def.key);
    const err = fieldErrors[def.key];
    const id = `cfg-${def.key.replace(/\./g, '-')}`;
    const defLabel = def.secret ? 'Non défini' : formatDisplay(def, payload.defaults[def.key]);
    return `<div class="cfg-row${dirty ? ' is-dirty' : ''}${err ? ' has-error' : ''}" data-row="${esc(def.key)}">
      <div class="cfg-meta">
        <div class="cfg-title-line">
          <label class="cfg-label" for="${id}">${esc(def.label)}</label>
          <span class="cfg-help-icon" title="${esc(def.help)}" aria-label="${esc(def.help)}">?</span>
          ${dirty ? '<span class="cfg-badge is-draft">Brouillon</span>' : modified ? '<span class="cfg-badge is-custom">Modifié</span>' : ''}
        </div>
        <p class="cfg-help">${esc(def.help)}</p>
        ${def.where ? `<p class="cfg-help cfg-where"><b>Où le trouver :</b> ${esc(def.where)}</p>` : ''}
        <div class="cfg-submeta">
          <code class="cfg-key">${esc(def.key)}</code>
          <span class="cfg-default">Défaut : <b>${esc(defLabel)}</b></span>
          ${def.public ? '<span class="cfg-scope" title="Appliqué immédiatement côté client">Temps réel</span>' : '<span class="cfg-scope is-server" title="Appliqué côté serveur">Serveur</span>'}
        </div>
      </div>
      <div class="cfg-control">
        <div class="cfg-control-line">
          ${renderControl(def, cur, def.key in draft ? draft[def.key] : undefined)}
          ${!def.secret && modified ? `<button type="button" class="icon-btn cfg-reset-one" data-reset-one="${esc(def.key)}" title="Revenir à la valeur par défaut (${esc(defLabel)})" aria-label="Rétablir ${esc(def.label)}">${icon.refresh}</button>` : ''}
        </div>
        ${err ? `<p class="cfg-error" role="alert">${esc(err)}</p>` : ''}
      </div>
    </div>`;
  }

  function renderHistory() {
    if (!history.length) {
      return '<div class="empty"><p>Aucune modification enregistrée pour le moment.</p></div>';
    }
    return `<div class="cfg-history">
      ${history
        .map(
          (h) => `<article class="cfg-hist-item">
          <header class="cfg-hist-head">
            <span class="cfg-badge is-version">v${h.version}</span>
            <strong>${esc(ACTION_LABELS[h.action] || h.action)}</strong>
            <span class="cfg-hist-meta">par ${esc(h.actorName)} · ${esc(fullDate(h.createdAt))}</span>
            <span class="spacer"></span>
            <button type="button" class="btn btn-quiet btn-small" data-rollback="${h.id}">Restaurer</button>
          </header>
          ${h.note ? `<p class="cfg-hist-note">${esc(h.note)}</p>` : ''}
          ${
            h.diff?.length
              ? `<ul class="cfg-diff-list">${h.diff
                  .slice(0, 8)
                  .map((d) => {
                    const def = schemaByKey.get(d.key);
                    return `<li><code>${esc(d.key)}</code> : <span class="cfg-old">${esc(formatDisplay(def, d.before))}</span> → <span class="cfg-new">${esc(formatDisplay(def, d.after))}</span></li>`;
                  })
                  .join('')}${h.diff.length > 8 ? `<li>… et ${h.diff.length - 8} autre(s) paramètre(s)</li>` : ''}</ul>`
              : ''
          }
        </article>`
        )
        .join('')}
    </div>`;
  }

  function drawChrome() {
    const dirty = dirtyKeys();
    const saveBar = $('[data-save-bar]', view);
    if (saveBar) {
      saveBar.hidden = dirty.length === 0 && !previewMode;
      const countEl = $('[data-dirty-count]', saveBar);
      if (countEl) countEl.textContent = dirty.length ? `${dirty.length} modification${dirty.length > 1 ? 's' : ''} non enregistrée${dirty.length > 1 ? 's' : ''}` : 'Mode prévisualisation actif';
      const pubBtn = $('[data-publish]', saveBar);
      if (pubBtn) pubBtn.disabled = dirty.length === 0 || Object.keys(fieldErrors).length > 0;
    }
    const diffBtn = $('[data-show-diff]', view);
    if (diffBtn) diffBtn.hidden = dirty.length === 0;
    $$('[data-tab]', view).forEach((btn) => {
      const tid = btn.dataset.tab;
      const count = tid === 'history' || ADMIN_TABS.includes(tid) ? 0 : payload.schema.filter((d) => (tid === 'all' || d.section === tid) && isDirty(d.key)).length;
      const dot = btn.querySelector('.cfg-tab-count');
      if (dot) {
        dot.textContent = count || '';
        dot.hidden = !count;
      }
    });
    // Sync error & dirty badges in place without stealing input focus
    $$('[data-row]', view).forEach((row) => {
      const key = row.dataset.row;
      const d = isDirty(key);
      const e = fieldErrors[key];
      row.classList.toggle('is-dirty', d);
      row.classList.toggle('has-error', !!e);
      let errEl = row.querySelector('.cfg-error');
      if (e) {
        if (!errEl) {
          errEl = document.createElement('p');
          errEl.className = 'cfg-error';
          errEl.setAttribute('role', 'alert');
          row.querySelector('.cfg-control')?.append(errEl);
        }
        errEl.textContent = e;
      } else {
        errEl?.remove();
      }
    });
  }

  function draw() {
    const qLower = search.trim().toLowerCase();
    const filtering = qLower.length > 0 || onlyModified;
    const matches = (d) => {
      if (onlyModified && !isNonDefault(d.key) && !isDirty(d.key)) return false;
      if (!qLower) return true;
      return d.label.toLowerCase().includes(qLower) || d.help.toLowerCase().includes(qLower) || d.key.toLowerCase().includes(qLower);
    };

    const visibleSections =
      activeTab === 'history' || ADMIN_TABS.includes(activeTab)
        ? []
        : payload.sections
            .filter((s) => activeTab === 'all' || filtering || s.id === activeTab)
            .map((s) => ({ ...s, fields: payload.schema.filter((d) => d.section === s.id && matches(d)) }))
            .filter((s) => s.fields.length > 0);

    const dirty = dirtyKeys();

    view.innerHTML = `
      ${stageHead('Configuration', {
        sub: `Version #${payload.version} · Pilotage en temps réel sans redéploiement`,
        back: true,
        right: `<div class="cfg-head-acts">
          <a class="btn btn-quiet btn-small" href="api/admin/config/export" download>${icon.download}Exporter</a>
          <label class="btn btn-quiet btn-small">${icon.upload}Importer<input type="file" accept="application/json,.json" data-import-file class="sr-only"></label>
          <button type="button" class="btn btn-danger btn-small" data-reset-global>Tout rétablir</button>
        </div>`,
      })}

      <div class="cfg-toolbar"${ADMIN_TABS.includes(activeTab) ? ' hidden' : ''}>
        <div class="cfg-search">
          ${icon.search}
          <input class="input" type="search" placeholder="Rechercher un paramètre (libellé, clé, aide)…" value="${esc(search)}" data-search aria-label="Rechercher un paramètre">
        </div>
        <label class="check cfg-filter-toggle">
          <input type="checkbox" data-only-modified${onlyModified ? ' checked' : ''}>
          <span>Modifiés uniquement</span>
        </label>
        <label class="check cfg-preview-toggle" title="Applique visuellement vos brouillons dans cet onglet sans enregistrer">
          <input type="checkbox" data-preview-toggle${previewMode ? ' checked' : ''}>
          <span>Prévisualiser</span>
        </label>
      </div>

      <nav class="cfg-tabs" role="tablist" aria-label="Domaines de configuration">
        ${admin ? `<button type="button" role="tab" class="cfg-tab" data-tab="ia" aria-selected="${activeTab === 'ia'}">${icon.spark}<span>Clés de l’instance</span></button>
        <button type="button" role="tab" class="cfg-tab" data-tab="comptes" aria-selected="${activeTab === 'comptes'}">${icon.people}<span>Comptes</span></button>
        <button type="button" role="tab" class="cfg-tab" data-tab="participation" aria-selected="${activeTab === 'participation'}">${icon.check || ''}<span>Participation</span></button>` : ''}
        ${payload.sections
          .map(
            (s) => `<button type="button" role="tab" class="cfg-tab" data-tab="${esc(s.id)}" aria-selected="${activeTab === s.id}">
              ${icon[s.icon] || ''}<span>${esc(s.label)}</span><span class="cfg-tab-count" hidden></span>
            </button>`
          )
          .join('')}
        <button type="button" role="tab" class="cfg-tab" data-tab="all" aria-selected="${activeTab === 'all'}">
          <span>Tout voir</span><span class="cfg-tab-count" hidden></span>
        </button>
        <button type="button" role="tab" class="cfg-tab" data-tab="history" aria-selected="${activeTab === 'history'}">
          ${icon.refresh}<span>Historique (${history.length})</span>
        </button>
      </nav>

      <div class="cfg-body">
        ${
          activeTab === 'ia' && admin
            ? `<section class="section">
                <h2>Clés de l’instance</h2>
                <p class="lead">Elles servent aux comptes que tu autorises et qui n’ont pas leur propre clé. Toi seul peux les gérer ; elles sont chiffrées sur le serveur et jamais renvoyées au navigateur. Ta clé personnelle, elle, se règle dans <a href="#/reglages">Réglages</a>.</p>
                <div data-engines></div>
              </section>
              <section class="section">
                <h2>Consommation de l’instance</h2>
                <p class="lead">Tous comptes confondus. Le plafond mensuel se règle dans « Intégrations &amp; API ».</p>
                <div data-usage></div>
              </section>`
            : activeTab === 'comptes' && admin
              ? `<section class="section">
                <h2>Comptes</h2>
                <p class="lead">Choisis qui peut utiliser les clés de l’instance. Une clé personnelle passe toujours en premier.</p>
                <div data-accounts></div>
              </section>`
            : activeTab === 'participation' && admin
              ? `<section class="section">
                <h2>Participation aux statistiques</h2>
                <div data-telemetry></div>
              </section>`
            : activeTab === 'history'
              ? renderHistory()
              : visibleSections.length
                ? visibleSections
                    .map(
                      (s) => `<details class="cfg-accordion" data-section="${esc(s.id)}" open>
                    <summary class="cfg-acc-head">
                      <div>
                        <h2>${esc(s.label)}</h2>
                        <p>${esc(s.description)}</p>
                      </div>
                      <span class="spacer"></span>
                      <button type="button" class="btn btn-ghost btn-small" data-reset-section="${esc(s.id)}" data-stop>Rétablir la section</button>
                    </summary>
                    <div class="cfg-acc-body">
                      ${renderGuide(s)}
                      ${s.fields.map(renderFieldRow).join('')}
                    </div>
                  </details>`
                    )
                    .join('')
                : `<div class="empty"><h2>Aucun paramètre trouvé</h2><p>Essaie un autre mot-clé ou désactive le filtre.</p></div>`
        }
      </div>

      <div class="cfg-save-bar" data-save-bar${dirty.length === 0 && !previewMode ? ' hidden' : ''}>
        <div class="cfg-save-info">
          <strong data-dirty-count></strong>
          <small>${previewMode ? 'Prévisualisation en direct active dans cet onglet.' : 'Cliquez sur Enregistrer pour publier en temps réel.'}</small>
        </div>
        <span class="spacer"></span>
        <button type="button" class="btn btn-quiet btn-small" data-show-diff${dirty.length === 0 ? ' hidden' : ''}>Avant / Après</button>
        <button type="button" class="btn btn-ghost btn-small" data-discard>Annuler</button>
        <button type="button" class="btn btn-primary btn-small" data-publish${dirty.length === 0 || Object.keys(fieldErrors).length > 0 ? ' disabled' : ''}>Enregistrer &amp; Publier</button>
      </div>
    `;
    bindEvents();
    drawChrome();
    if (activeTab === 'ia' && admin) {
      const refreshUsage = mountUsage($('[data-usage]', view), { url: '/admin/instance/ai/usage' });
      const root = $('[data-engines]', view);
      instanceScope()
        .then((scope) => mountEngines(root, { scope, optional: true, onChange: refreshUsage }))
        .catch((err) => toastError(err));
    }
    if (activeTab === 'comptes' && admin) mountAccounts($('[data-accounts]', view));
    if (activeTab === 'participation' && admin) mountTelemetryCard($('[data-telemetry]', view));
  }

  function openDiffAndPublish() {
    const keys = dirtyKeys();
    if (!keys.length) return;
    const dlg = document.createElement('dialog');
    dlg.className = 'cfg-dialog cfg-dialog-wide';
    dlg.setAttribute('aria-labelledby', 'cfg-diff-title');
    dlg.innerHTML = `<form method="dialog" class="cfg-dialog-body">
      <h2 id="cfg-diff-title">Résumé avant publication (Avant / Après)</h2>
      <ul class="cfg-diff-list is-modal">
        ${keys
          .map((k) => {
            const def = schemaByKey.get(k);
            return `<li><strong>${esc(def.label)}</strong> <code>${esc(k)}</code><div><span class="cfg-old">${esc(formatDisplay(def, savedValues[k]))}</span> → <span class="cfg-new">${esc(formatDisplay(def, draft[k]))}</span></div></li>`;
          })
          .join('')}
      </ul>
      <label class="field">
        <span>Note d’audit (optionnelle)</span>
        <input class="input" type="text" name="note" maxlength="200" placeholder="Ex. : Passage en mode maintenance pour la soirée">
      </label>
      <div class="actions-row">
        <button class="btn btn-primary" type="submit" value="publish">Enregistrer &amp; Publier</button>
        <button class="btn btn-ghost" type="button" data-dlg-cancel>Fermer</button>
      </div>
    </form>`;
    document.body.append(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    dlg.querySelector('[data-dlg-cancel]').addEventListener('click', () => {
      dlg.close();
      dlg.remove();
    });
    dlg.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const note = e.target.note.value.trim() || null;
      dlg.close();
      dlg.remove();
      await publishChanges(note);
    });
    dlg.showModal();
  }

  async function publishChanges(note = null) {
    const keys = dirtyKeys();
    if (!keys.length) return;
    const values = Object.fromEntries(keys.map((k) => [k, draft[k]]));
    try {
      const res = await api.put('/admin/config', { values, note });
      savedValues = Object.fromEntries(Object.entries(res.values).map(([k, v]) => [k, deepClone(v)]));
      payload.version = res.version;
      payload.updatedAt = res.updatedAt;
      draft = {};
      fieldErrors = {};
      if (previewMode) previewMode = false;
      history = (await api.get('/admin/config/history?limit=30')).history;
      toast(`Configuration publiée (${res.changed} changement${res.changed > 1 ? 's' : ''}).`);
      draw();
    } catch (err) {
      toastError(err);
    }
  }

  function bindEvents() {
    const searchInput = $('[data-search]', view);
    searchInput?.addEventListener('input', () => {
      search = searchInput.value;
      const pos = searchInput.selectionStart;
      draw();
      const next = $('[data-search]', view);
      next?.focus();
      next?.setSelectionRange(pos, pos);
    });
    $('[data-only-modified]', view)?.addEventListener('change', (e) => {
      onlyModified = e.target.checked;
      draw();
    });
    $('[data-preview-toggle]', view)?.addEventListener('change', (e) => {
      previewMode = e.target.checked;
      if (previewMode) {
        syncPreview();
        toast('Mode prévisualisation activé (local uniquement).');
      } else {
        disablePreview();
        toast('Prévisualisation désactivée.');
      }
      drawChrome();
    });

    // Bouton d'essai d'une section guidée (envoi d'un e-mail de test)
    $$('[data-guide-action]', view).forEach((btn) =>
      btn.addEventListener('click', async () => {
        const sec = payload.sections.find((x) => x.id === btn.dataset.guideAction);
        const action = sec?.guide?.action;
        const out = $(`[data-guide-result="${sec.id}"]`, view);
        const pending = action.needsSaved && payload.schema.some((d) => d.key.startsWith(action.needsSaved) && isDirty(d.key));
        out.classList.remove('is-err');
        if (pending) {
          out.classList.add('is-err');
          out.textContent = 'Enregistre d’abord tes modifications : l’essai utilise la configuration enregistrée.';
          return;
        }
        btn.disabled = true;
        out.textContent = 'Envoi en cours…';
        try {
          const res = await api.post(action.endpoint, {});
          out.textContent = `Message envoyé à ${res.to}. Vérifie ta boîte de réception (et les indésirables).${res.enabled === false ? ' Attention : « Envoyer des e-mails » est encore désactivé.' : ''}${res.publicUrl === false ? ' Pour les notifications, renseigne aussi l’adresse publique de l’application.' : ''}`;
        } catch (err) {
          out.classList.add('is-err');
          out.textContent = err.message;
        } finally {
          btn.disabled = false;
        }
      })
    );

    $$('[data-tab]', view).forEach((btn) =>
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        draw();
      })
    );

    // Switches (boolean)
    $$('[data-cfg-bool]', view).forEach((btn) =>
      btn.addEventListener('click', () => {
        const key = btn.dataset.cfgBool;
        const next = btn.getAttribute('aria-checked') !== 'true';
        btn.setAttribute('aria-checked', String(next));
        setDraft(key, next);
      })
    );

    // Standard inputs, selects, textareas
    $$('[data-cfg-input]', view).forEach((el) => {
      const handler = () => {
        const key = el.dataset.cfgInput;
        const def = schemaByKey.get(key);
        let val = el.value;
        if (def.type === 'number') {
          val = el.value === '' ? NaN : Number(el.value);
          const range = $(`[data-cfg-range="${key}"]`, view);
          if (range && Number.isFinite(val)) range.value = String(val);
        } else if (def.type === 'select' && typeof def.default === 'number') {
          val = Number(el.value);
        } else if (def.type === 'color') {
          const picker = $(`[data-cfg-color="${key}"]`, view);
          if (picker && /^#[0-9a-f]{6}$/i.test(val)) picker.value = val;
        }
        setDraft(key, val);
      };
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', handler);
    });

    // Synchronized color picker
    $$('[data-cfg-color]', view).forEach((el) =>
      el.addEventListener('input', () => {
        const key = el.dataset.cfgColor;
        const hexInput = $(`[data-cfg-input="${key}"]`, view);
        if (hexInput) hexInput.value = el.value;
        setDraft(key, el.value.toLowerCase());
      })
    );

    // Synchronized range slider
    $$('[data-cfg-range]', view).forEach((el) =>
      el.addEventListener('input', () => {
        const key = el.dataset.cfgRange;
        const num = Number(el.value);
        const numInput = $(`[data-cfg-input="${key}"]`, view);
        if (numInput) numInput.value = String(num);
        setDraft(key, num);
      })
    );

    // Secret inputs & clear button
    $$('[data-cfg-secret]', view).forEach((el) =>
      el.addEventListener('input', () => {
        const key = el.dataset.cfgSecret;
        const val = el.value.trim();
        if (!val) delete draft[key];
        else setDraft(key, val);
        const row = el.closest('.cfg-secret');
        const note = row?.querySelector('.cfg-secret-status');
        if (note) note.textContent = val ? 'Nouvelle valeur prête à chiffrer' : 'Secret actuel conservé';
        drawChrome();
      })
    );
    $$('[data-secret-clear]', view).forEach((btn) =>
      btn.addEventListener('click', () => {
        const key = btn.dataset.secretClear;
        setDraft(key, '');
        const inp = $(`[data-cfg-secret="${key}"]`, view);
        if (inp) inp.value = '';
        const note = btn.closest('.cfg-secret')?.querySelector('.cfg-secret-status');
        if (note) note.textContent = 'Sera effacé à l’enregistrement';
        btn.hidden = true;
      })
    );

    // List editors
    $$('[data-cfg-list]', view).forEach((box) => {
      const key = box.dataset.cfgList;
      const def = schemaByKey.get(key);
      const addInput = $('[data-list-input]', box);
      const addBtn = $('[data-list-add]', box);
      const addItem = () => {
        const v = addInput.value.trim();
        if (!v) return;
        const cur = Array.isArray(currentValue(key)) ? [...currentValue(key)] : [];
        if (cur.includes(v)) return;
        if (def.maxItems && cur.length >= def.maxItems) {
          toast(`Maximum ${def.maxItems} éléments.`, { error: true });
          return;
        }
        cur.push(v);
        setDraft(key, cur);
        draw();
      };
      addBtn.addEventListener('click', addItem);
      addInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          addItem();
        }
      });
      $$('[data-list-del]', box).forEach((del) =>
        del.addEventListener('click', () => {
          const idx = Number(del.dataset.listDel);
          const cur = Array.isArray(currentValue(key)) ? [...currentValue(key)] : [];
          cur.splice(idx, 1);
          setDraft(key, cur);
          draw();
        })
      );
    });

    // Reset single parameter to default
    $$('[data-reset-one]', view).forEach((btn) =>
      btn.addEventListener('click', () => {
        const key = btn.dataset.resetOne;
        setDraft(key, deepClone(payload.defaults[key]));
        draw();
      })
    );

    // Reset section
    $$('[data-reset-section]', view).forEach((btn) =>
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const sectionId = btn.dataset.resetSection;
        const section = payload.sections.find((s) => s.id === sectionId);
        const ok = await confirmDialog(
          `Rétablir « ${section?.label || sectionId} » ?`,
          'Tous les paramètres de cette section retrouveront leur valeur par défaut immédiatement. Les clés et jetons secrets sont conservés.',
          'Rétablir la section',
          { danger: true }
        );
        if (!ok) return;
        try {
          const res = await api.post('/admin/config/reset', { section: sectionId });
          savedValues = Object.fromEntries(Object.entries(res.values).map(([k, v]) => [k, deepClone(v)]));
          payload.version = res.version;
          for (const d of payload.schema.filter((x) => x.section === sectionId)) {
            delete draft[d.key];
            delete fieldErrors[d.key];
          }
          history = (await api.get('/admin/config/history?limit=30')).history;
          toast('Section rétablie aux valeurs par défaut.');
          draw();
        } catch (err) {
          toastError(err);
        }
      })
    );

    // Reset global
    $('[data-reset-global]', view)?.addEventListener('click', async () => {
      const ok = await confirmDialog(
        'Tout rétablir aux valeurs par défaut ?',
        'L’ensemble de la configuration reviendra à ses valeurs d’origine (une sauvegarde reste accessible dans l’historique). Les clés et jetons secrets sont conservés.',
        'Tout rétablir',
        { danger: true }
      );
      if (!ok) return;
      try {
        const res = await api.post('/admin/config/reset', {});
        savedValues = Object.fromEntries(Object.entries(res.values).map(([k, v]) => [k, deepClone(v)]));
        payload.version = res.version;
        draft = {};
        fieldErrors = {};
        disablePreview();
        history = (await api.get('/admin/config/history?limit=30')).history;
        toast('Configuration globale rétablie.');
        draw();
      } catch (err) {
        toastError(err);
      }
    });

    // Save bar actions
    $('[data-show-diff]', view)?.addEventListener('click', openDiffAndPublish);
    $('[data-publish]', view)?.addEventListener('click', () => publishChanges());
    $('[data-discard]', view)?.addEventListener('click', () => {
      draft = {};
      fieldErrors = {};
      disablePreview();
      toast('Modifications non enregistrées annulées.');
      draw();
    });

    // Rollback history
    $$('[data-rollback]', view).forEach((btn) =>
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.rollback);
        const entry = history.find((h) => h.id === id);
        const ok = await confirmDialog(
          `Restaurer la version #${entry?.version || id} ?`,
          'Les paramètres non secrets retrouveront leur état à cette date. Les secrets existants ne sont pas écrasés.',
          'Restaurer cette version'
        );
        if (!ok) return;
        try {
          const res = await api.post(`/admin/config/rollback/${id}`, {});
          savedValues = Object.fromEntries(Object.entries(res.values).map(([k, v]) => [k, deepClone(v)]));
          payload.version = res.version;
          draft = {};
          fieldErrors = {};
          disablePreview();
          history = (await api.get('/admin/config/history?limit=30')).history;
          toast(`Version #${entry?.version} restaurée.`);
          draw();
        } catch (err) {
          toastError(err);
        }
      })
    );

    // Import JSON with pre-validation
    $('[data-import-file]', view)?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      let parsed;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        toast('Le fichier sélectionné n’est pas un JSON valide.', { error: true });
        return;
      }
      try {
        const check = await api.post('/admin/config/validate', { config: parsed });
        const skippedMsg = check.skippedSecrets?.length ? ` (${check.skippedSecrets.length} secret(s) masqué(s) ignoré(s))` : '';
        const ok = await confirmDialog(
          'Importer cette configuration ?',
          `Validation réussie : ${check.keysCount} paramètre(s) prêt(s) à être appliqués${skippedMsg}.`,
          'Importer et publier'
        );
        if (!ok) return;
        const res = await api.post('/admin/config/import', { config: parsed });
        savedValues = Object.fromEntries(Object.entries(res.values).map(([k, v]) => [k, deepClone(v)]));
        payload.version = res.version;
        draft = {};
        fieldErrors = {};
        disablePreview();
        history = (await api.get('/admin/config/history?limit=30')).history;
        toast(`Import terminé (${res.changed} changement${res.changed > 1 ? 's' : ''}).`);
        draw();
      } catch (err) {
        toastError(err);
      }
    });
  }

  draw();

  // Nettoyage si l'admin quitte la page en mode prévisualisation.
  return () => {
    if (previewMode) applyPublicConfig(state.me?.config || {});
  };
}
