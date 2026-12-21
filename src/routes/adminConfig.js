// Routes API d'administration de la configuration dynamique.
// Accès strictement réservé à l'administrateur de l'instance et aux co-hôtes de sa bulle.
import { Router } from 'express';
import { requireConfigure } from '../lib/bubble.js';
import { rateLimit } from '../lib/auth.js';
import { emitAll } from '../lib/events.js';
import { releaseBudgetJobs } from './aiKeys.js';
import { HttpError } from '../lib/util.js';
import { sendMail, mailSettings } from '../services/mail.js';
import {
  CONFIG_SECTIONS,
  REDACTED,
  getAdminConfigPayload,
  validateConfigPatch,
  updateConfig,
  resetConfig,
  listConfigHistory,
  rollbackConfig,
  exportConfigJson,
} from '../services/appConfig.js';

export const router = Router();

/** Le plafond des clés de l'instance a changé : les jobs qui l'attendaient retentent leur chance. */
const applied = (result) => {
  if (result?.diff?.some((d) => d.key === 'integrations.instanceMonthlyBudget')) {
    releaseBudgetJobs();
    emitAll('ai:changed');
  }
  return result;
};

// Toutes les routes de ce module exigent le rôle administrateur (en plus de requireAuth en amont).
router.use(requireConfigure);

router.get('/', (_req, res) => {
  res.json(getAdminConfigPayload());
});

router.put('/', (req, res) => {
  rateLimit(`admin-config:${req.user.id}`, 60, 60_000);
  const rawValues = req.body.values && typeof req.body.values === 'object' ? req.body.values : null;
  if (!rawValues) throw new HttpError(400, 'Objet « values » requis.');
  const check = validateConfigPatch(rawValues, { rejectUnknown: true });
  if (!check.ok) {
    return res.status(400).json({ error: 'Certains paramètres sont invalides.', fieldErrors: check.errors });
  }
  const result = applied(updateConfig(check.values, { actor: req.user, note: req.body.note }));
  res.json({ ok: true, changed: result.changed, diff: result.diff || [], ...result.payload });
});

router.post('/reset', (req, res) => {
  rateLimit(`admin-config:${req.user.id}`, 30, 60_000);
  const section = req.body.section ? String(req.body.section) : null;
  if (section && !CONFIG_SECTIONS.some((s) => s.id === section)) {
    throw new HttpError(400, 'Section de configuration inconnue.');
  }
  const result = applied(resetConfig({ section, actor: req.user, note: req.body.note }));
  res.json({ ok: true, changed: result.changed, diff: result.diff || [], ...result.payload });
});

router.get('/history', (req, res) => {
  const limit = Number(req.query.limit) || 30;
  res.json({ history: listConfigHistory(limit) });
});

router.post('/rollback/:id', (req, res) => {
  rateLimit(`admin-config:${req.user.id}`, 30, 60_000);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Identifiant d’historique invalide.');
  const result = applied(rollbackConfig(id, { actor: req.user }));
  if (!result) throw new HttpError(404, 'Version d’historique introuvable.');
  res.json({ ok: true, changed: result.changed, diff: result.diff || [], ...result.payload });
});

// Message d'essai vers l'adresse du compte administrateur lui-même : jamais vers une adresse saisie, pour ne pas servir de relais.
router.post('/mail/test', async (req, res) => {
  rateLimit(`mail-test:${req.user.id}`, 6, 10 * 60_000);
  const s = mailSettings();
  await sendMail({
    to: req.user.email,
    force: true,
    subject: `Essai d'envoi depuis ${s.fromName || 'Finder'}`,
    text: `Bonjour,\n\nCe message confirme que l'envoi d'e-mails par Mailgun fonctionne sur cette instance.\n\nPense à activer « Envoyer des e-mails » dans la configuration si ce n'est pas déjà fait.`,
  });
  res.json({ ok: true, to: req.user.email, enabled: s.enabled, publicUrl: !!s.publicUrl });
});

router.get('/export', (_req, res) => {
  const data = exportConfigJson();
  res.set('Content-Disposition', `attachment; filename="solocial-config-${new Date().toISOString().slice(0, 10)}.json"`);
  res.type('application/json').send(JSON.stringify(data, null, 2));
});

/** Extrait et valide un fichier JSON d'import (utilisé par /validate et /import). */
function parseImportBody(body) {
  const payload = body?.config && typeof body.config === 'object' ? body.config : body;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'Le fichier JSON doit être un objet.', fieldErrors: {} };
  }
  if (payload.format && payload.format !== 'solocial-config') {
    return { ok: false, error: 'Format non reconnu : « solocial-config » attendu.', fieldErrors: {} };
  }
  const rawValues = payload.values && typeof payload.values === 'object' && !Array.isArray(payload.values) ? payload.values : null;
  if (!rawValues) {
    return { ok: false, error: 'Propriété « values » manquante ou invalide dans le JSON.', fieldErrors: {} };
  }
  const check = validateConfigPatch(rawValues, { rejectUnknown: true });
  const skippedSecrets = Object.entries(rawValues)
    .filter(([, v]) => v === REDACTED)
    .map(([k]) => k);
  return { ...check, skippedSecrets };
}

router.post('/validate', (req, res) => {
  const check = parseImportBody(req.body);
  if (!check.ok) {
    return res.status(400).json({ ok: false, error: check.error || 'Validation échouée.', fieldErrors: check.errors || check.fieldErrors || {} });
  }
  res.json({
    ok: true,
    keysCount: Object.keys(check.values).length,
    skippedSecrets: check.skippedSecrets,
    values: check.values,
  });
});

router.post('/import', (req, res) => {
  rateLimit(`admin-config:${req.user.id}`, 20, 60_000);
  const check = parseImportBody(req.body);
  if (!check.ok) {
    return res.status(400).json({ error: check.error || 'Le fichier d’import contient des valeurs invalides.', fieldErrors: check.errors || check.fieldErrors || {} });
  }
  const result = applied(
    updateConfig(check.values, {
      actor: req.user,
      action: 'import',
      note: req.body.note || `Import JSON (${Object.keys(check.values).length} paramètre(s))`,
    })
  );
  res.json({ ok: true, changed: result.changed, skippedSecrets: check.skippedSecrets, diff: result.diff || [], ...result.payload });
});
