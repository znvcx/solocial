import { activeSince } from '../lib/auth.js';
import { q, now } from '../db/index.js';
import { config } from '../config.js';
import { getRuntimeConfig } from '../services/appConfig.js';
import { work, recover, cleanup, drain } from './jobs.js';
import { sweep as lifeSweep } from './life.js';
import { hostHasAI } from '../services/settings.js';
import { fetchFeed } from '../services/rss.js';
import { sweepAvatars } from '../services/avatars.js';
import { officialSweep, announceReleases } from '../services/official.js';
import './handlers.js';

const inFlight = new Set();

function feedSweep() {
  const intervalMin = getRuntimeConfig('behavior.feedIntervalMin', config.feedIntervalMin);
  const batchSize = getRuntimeConfig('performance.feedBatchSize', 4);
  const feeds = q.all(
    `SELECT f.* FROM feeds f
     JOIN users u ON u.id = f.user_id
     WHERE ${hostHasAI('u')} AND f.active = 1 AND u.active_at >= ? AND (f.last_fetched_at IS NULL OR f.last_fetched_at <= ?)
     ORDER BY f.last_fetched_at LIMIT ?`,
    activeSince(),
    now(-intervalMin * 60_000),
    batchSize
  );
  for (const feed of feeds) {
    if (inFlight.has(feed.id)) continue;
    inFlight.add(feed.id);
    fetchFeed(feed, { initial: !feed.last_fetched_at })
      // Le catch de fetchFeed écrit en base : s'il échoue à son tour, ne pas laisser un rejet non géré arrêter le processus.
      .catch((err) => console.error('[scheduler] feeds', err))
      .finally(() => inFlight.delete(feed.id));
  }
}

function safe(fn, name) {
  return () => {
    try {
      fn();
    } catch (err) {
      console.error(`[scheduler] ${name}`, err);
    }
  };
}

const timers = [];

export function startScheduler() {
  recover();
  safe(announceReleases, 'official')();
  timers.push(
    setInterval(safe(work, 'jobs'), 1_500),
    setInterval(safe(feedSweep, 'feeds'), 60_000),
    setInterval(safe(lifeSweep, 'life'), 30_000),
    setInterval(safe(cleanup, 'cleanup'), 3600_000),
    setInterval(safe(sweepAvatars, 'avatars'), 6 * 3600_000),
    setInterval(safe(officialSweep, 'official'), 10 * 60_000),
    setTimeout(safe(sweepAvatars, 'avatars'), 30_000),
    setTimeout(safe(officialSweep, 'official'), 10_000),
    setTimeout(safe(feedSweep, 'feeds'), 5_000)
  );
  console.log('[moteur] File de jobs, lecteur RSS et vie autonome démarrés.');
}

/** Arrête de lancer de nouveaux travaux et attend ceux en cours (borné par timeoutMs). */
export async function stopScheduler(timeoutMs) {
  for (const t of timers.splice(0)) clearInterval(t);
  return drain(timeoutMs);
}
