// Clés IA de l'instance et comptes : réservé à l'administrateur de l'instance (pas aux co-hôtes de sa bulle).
import { Router } from 'express';
import { q } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { emit } from '../lib/events.js';
import { idOf } from '../lib/ids.js';
import { bubbleOf, humanIds, isOwner, requireInstanceAdmin } from '../lib/bubble.js';
import { publicKeys, resumeJobs } from '../services/settings.js';
import { instanceSpending } from '../services/usage.js';
import { avatarUrl } from '../services/avatars.js';
import { mountKeyRoutes } from './aiKeys.js';
import { telemetryStatus, setTelemetry } from '../services/telemetry.js';

export const router = Router();
router.use(requireInstanceAdmin);

// ---------------------------------------------------------------- participation aux statistiques communes

router.get('/telemetry', (_req, res) => res.json(telemetryStatus()));
router.post('/telemetry', (req, res) => {
  if (typeof req.body.enabled !== 'boolean') throw new HttpError(400, 'Réponds par oui ou par non.');
  res.json(setTelemetry(req.body.enabled));
});

const payload = () => ({ keys: publicKeys(null) });
router.get('/ai/keys', (_req, res) => res.json(payload()));
mountKeyRoutes(router, { ownerOf: () => null, payload });

function listAccounts(viewerId) {
  const spending = instanceSpending();
  const rows = q.all(
    `SELECT u.*, h.display_name AS host_name, (SELECT COUNT(*) FROM ai_keys k WHERE k.user_id = u.id) AS own_keys
     FROM users u LEFT JOIN users h ON h.id = u.bubble_id ORDER BY u.id`
  );
  return rows.map((u) => ({
    id: u.uuid,
    name: u.display_name,
    handle: u.username,
    email: u.email,
    avatarSeed: u.avatar_seed,
    avatar: avatarUrl(u.avatar_file),
    createdAt: u.created_at,
    self: u.id === viewerId,
    admin: !!u.instance_admin,
    instanceKeys: !!u.instance_admin || !!u.instance_keys,
    // Le nombre seulement : les clés personnelles ne regardent que leur propriétaire.
    ownKeys: u.own_keys,
    host: isOwner(u) ? null : u.host_name,
    month: spending.get(u.id) || { cost: 0, calls: 0 },
  }));
}

router.get('/users', (req, res) => res.json({ users: listAccounts(req.user.id) }));

router.patch('/users/:id', (req, res) => {
  const u = q.one('SELECT * FROM users WHERE id = ?', idOf('users', req.params.id));
  if (!u) throw new HttpError(404, 'Compte introuvable.');
  const { instanceKeys, admin } = req.body;
  for (const v of [instanceKeys, admin]) if (v !== undefined && typeof v !== 'boolean') throw new HttpError(400, 'Ce réglage est oui ou non.');
  if (admin === false && u.instance_admin && !q.one('SELECT 1 FROM users WHERE instance_admin = 1 AND id <> ?', u.id)) {
    throw new HttpError(400, 'Il faut au moins un administrateur.');
  }
  if (admin !== undefined) q.run('UPDATE users SET instance_admin = ? WHERE id = ?', admin, u.id);
  if (instanceKeys !== undefined) q.run('UPDATE users SET instance_keys = ? WHERE id = ?', instanceKeys, u.id);
  if (instanceKeys || admin) resumeJobs(u.id);
  // Son droit change aussi ce que voient ses proches, si elle est l'hôte d'une bulle.
  for (const id of bubbleOf(u) === u.id ? humanIds(u.id) : [u.id]) if (id !== req.user.id) emit(id, 'ai:changed');
  res.json({ users: listAccounts(req.user.id) });
});
