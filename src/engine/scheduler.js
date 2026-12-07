import { q, now } from '../db/index.js';
import { config } from '../config.js';
import { work, recover, cleanup } from './jobs.js';
import { sweep as lifeSweep } from './life.js';
import { fetchFeed } from '../services/rss.js';
import './handlers.js';

const inFlight = new Set();

function feedSweep() {
  const feeds = q.all(
    `SELECT f.* FROM feeds f
     JOIN users u ON u.id = f.user_id
     JOIN ai_settings s ON s.user_id = f.user_id
     WHERE f.active = 1 AND u.last_seen_at >= ? AND (f.last_fetched_at IS NULL OR f.last_fetched_at <= ?)
     ORDER BY f.last_fetched_at LIMIT 4`,
    now(-config.activeWindowHours * 3600_000),
    now(-config.feedIntervalMin * 60_000)
  );
  for (const feed of feeds) {
    if (inFlight.has(feed.id)) continue;
    inFlight.add(feed.id);
    fetchFeed(feed, { initial: !feed.last_fetched_at }).finally(() => inFlight.delete(feed.id));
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

export function startScheduler() {
  recover();
  setInterval(safe(work, 'jobs'), 1_500);
  setInterval(safe(feedSweep, 'feeds'), 60_000);
  setInterval(safe(lifeSweep, 'life'), 30_000);
  setInterval(safe(cleanup, 'cleanup'), 3600_000);
  setTimeout(safe(feedSweep, 'feeds'), 5_000);
  console.log('[moteur] File de jobs, lecteur RSS et vie autonome démarrés.');
}
