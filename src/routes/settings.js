import { Router } from 'express';
import { q, now } from '../db/index.js';
import { encrypt } from '../lib/crypto.js';
import { HttpError } from '../lib/util.js';
import { PROVIDERS, LLMError } from '../llm/index.js';
import { getContext, clearAIError } from '../services/settings.js';
import { assertPublicUrl } from '../services/rss.js';
import { enqueue, pendingCount } from '../engine/jobs.js';
import * as brain from '../services/brain.js';
import { mePayload } from './auth.js';

export const router = Router();

router.get('/providers', (_req, res) => res.json(PROVIDERS));

router.put('/profile', (req, res) => {
  const u = req.user;
  const name = req.body.name !== undefined ? String(req.body.name).trim() : u.display_name;
  const bio = req.body.bio !== undefined ? String(req.body.bio).trim() : u.bio;
  const echo = req.body.echoLevel !== undefined ? Number(req.body.echoLevel) : u.echo_level;
  const activity = req.body.activityLevel !== undefined ? Number(req.body.activityLevel) : u.activity_level;
  const language = ['fr', 'en'].includes(req.body.language) ? req.body.language : u.language;
  if (name.length < 1 || name.length > 40) throw new HttpError(400, 'Ton nom affiché doit faire 1 à 40 caractères.');
  if (bio.length > 200) throw new HttpError(400, 'La bio est limitée à 200 caractères.');
  if (!(echo >= 0 && echo <= 100)) throw new HttpError(400, "Le niveau d'écho va de 0 à 100.");
  if (![0, 1, 2, 3].includes(activity)) throw new HttpError(400, "Niveau d'activité inconnu.");
  q.run('UPDATE users SET display_name = ?, bio = ?, echo_level = ?, activity_level = ?, language = ? WHERE id = ?', name, bio, Math.round(echo), activity, language, u.id);
  res.json(mePayload(u.id));
});

router.put('/ai', async (req, res) => {
  const userId = req.user.id;
  const provider = String(req.body.provider || '');
  const spec = PROVIDERS[provider];
  if (!spec) throw new HttpError(400, 'Choisis un fournisseur dans la liste.');
  const model = provider === 'demo' ? 'demo' : String(req.body.model || '').trim();
  if (!model) throw new HttpError(400, 'Indique le nom du modèle à utiliser.');
  let baseUrl = null;
  if (provider === 'openai_compatible') {
    baseUrl = String(req.body.baseUrl || '').trim();
    if (!baseUrl) throw new HttpError(400, "Indique l'URL de base de ton serveur (ex : https://api.mistral.ai/v1).");
    await assertPublicUrl(baseUrl);
  }

  const current = q.one('SELECT * FROM ai_settings WHERE user_id = ?', userId);
  const newKey = String(req.body.apiKey || '').trim();
  let keyEnc = current?.api_key_enc || null;
  let keyHint = current?.key_hint || null;
  if (newKey) {
    keyEnc = encrypt(newKey);
    keyHint = newKey.slice(-4);
  } else if (current && current.provider !== provider) {
    keyEnc = null;
    keyHint = null;
  }
  if (provider === 'demo') {
    keyEnc = null;
    keyHint = null;
  }
  if (spec.needsKey && !keyEnc) throw new HttpError(400, `Colle ta clé API ${spec.label}.`);

  q.run(
    `INSERT INTO ai_settings (user_id, provider, model, api_key_enc, key_hint, base_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET provider = excluded.provider, model = excluded.model, api_key_enc = excluded.api_key_enc,
       key_hint = excluded.key_hint, base_url = excluded.base_url, updated_at = excluded.updated_at, last_error = NULL, last_error_at = NULL`,
    userId,
    provider,
    model,
    keyEnc,
    keyHint,
    baseUrl,
    now()
  );
  clearAIError(userId);
  // Les jobs suspendus après une clé refusée peuvent repartir.
  q.run("UPDATE jobs SET status = 'queued', attempts = 0, run_at = ? WHERE user_id = ? AND status = 'failed' AND last_error = 'suspendu : clé refusée'", now(), userId);
  if (!pendingCount(userId, 'bootstrap_cast')) enqueue(userId, 'bootstrap_cast');
  // Flux ajoutés avant le moteur : on les lit maintenant, après la création du casting.
  for (const f of q.all('SELECT id FROM feeds WHERE user_id = ? AND last_fetched_at IS NULL', userId)) {
    enqueue(userId, 'fetch_feed', { feedId: f.id, initial: true }, 2_000);
  }
  res.json(mePayload(userId));
});

router.post('/ai/test', async (req, res) => {
  const ctx = getContext(req.user.id);
  if (!ctx) throw new HttpError(400, "Enregistre d'abord un fournisseur.");
  const started = Date.now();
  try {
    const out = await brain.ping(ctx);
    res.json({ ok: out.ok, ms: Date.now() - started });
  } catch (err) {
    if (err instanceof LLMError) return res.json({ ok: false, error: err.message });
    throw err;
  }
});

router.delete('/account', (req, res) => {
  q.run('DELETE FROM users WHERE id = ?', req.user.id);
  res.clearCookie('solocial_sid', { path: '/' });
  res.json({ ok: true });
});
