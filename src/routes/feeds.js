import { Router } from 'express';
import { q, now } from '../db/index.js';
import { HttpError } from '../lib/util.js';
import { resolveFeed, fetchFeed, SUGGESTED_FEEDS } from '../services/rss.js';

export const router = Router();

const toFeed = (f) => ({
  id: f.id,
  url: f.url,
  title: f.title,
  siteUrl: f.site_url,
  category: f.category,
  active: !!f.active,
  lastFetchedAt: f.last_fetched_at,
  lastError: f.last_error,
  articles: f.articles ?? 0,
  posted: f.posted ?? 0,
});

const SELECT = `SELECT f.*,
  (SELECT COUNT(*) FROM articles a WHERE a.feed_id = f.id) AS articles,
  (SELECT COUNT(*) FROM articles a WHERE a.feed_id = f.id AND a.status = 'posted') AS posted
  FROM feeds f`;

const cleanCategory = (c) => String(c || '').trim().slice(0, 30) || 'Divers';

router.get('/', (req, res) => {
  res.json({
    feeds: q.all(`${SELECT} WHERE f.user_id = ? ORDER BY f.category, f.title`, req.user.id).map(toFeed),
    suggested: SUGGESTED_FEEDS,
  });
});

router.post('/', async (req, res) => {
  const userId = req.user.id;
  if (q.one('SELECT COUNT(*) AS n FROM feeds WHERE user_id = ?', userId).n >= 60) throw new HttpError(400, 'Limite de 60 flux atteinte.');
  const raw = String(req.body.url || '').trim();
  if (!raw) throw new HttpError(400, "Colle l'adresse d'un flux RSS ou d'un site.");
  const found = await resolveFeed(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  if (q.one('SELECT 1 FROM feeds WHERE user_id = ? AND url = ?', userId, found.url)) throw new HttpError(409, 'Tu suis déjà ce flux.');
  const r = q.run(
    'INSERT INTO feeds (user_id, url, title, site_url, category) VALUES (?, ?, ?, ?, ?)',
    userId,
    found.url,
    String(req.body.title || found.title).slice(0, 120),
    found.siteUrl,
    cleanCategory(req.body.category)
  );
  const feed = q.one('SELECT * FROM feeds WHERE id = ?', r.lastInsertRowid);
  // Première lecture tout de suite (sans bloquer la réponse) si un moteur IA est configuré.
  if (q.one('SELECT 1 FROM ai_settings WHERE user_id = ?', userId)) fetchFeed(feed, { initial: true });
  res.status(201).json({ feed: toFeed(feed) });
});

router.patch('/:id', (req, res) => {
  const feed = q.one('SELECT * FROM feeds WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  if (!feed) throw new HttpError(404, 'Flux introuvable.');
  const category = req.body.category !== undefined ? cleanCategory(req.body.category) : feed.category;
  const active = req.body.active !== undefined ? (req.body.active ? 1 : 0) : feed.active;
  const title = req.body.title !== undefined ? String(req.body.title).trim().slice(0, 120) || feed.title : feed.title;
  q.run('UPDATE feeds SET category = ?, active = ?, title = ? WHERE id = ?', category, active, title, feed.id);
  res.json({ feed: toFeed(q.one(`${SELECT} WHERE f.id = ?`, feed.id)) });
});

router.post('/:id/refresh', async (req, res) => {
  const feed = q.one('SELECT * FROM feeds WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  if (!feed) throw new HttpError(404, 'Flux introuvable.');
  if (!q.one('SELECT 1 FROM ai_settings WHERE user_id = ?', req.user.id)) throw new HttpError(400, 'Configure ton moteur IA avant de lire tes flux.');
  const result = await fetchFeed(feed, { initial: !feed.last_fetched_at });
  res.json({ result, feed: toFeed(q.one(`${SELECT} WHERE f.id = ?`, feed.id)) });
});

router.delete('/:id', (req, res) => {
  const r = q.run('DELETE FROM feeds WHERE id = ? AND user_id = ?', req.params.id, req.user.id);
  if (!r.changes) throw new HttpError(404, 'Flux introuvable.');
  res.json({ ok: true, at: now() });
});
