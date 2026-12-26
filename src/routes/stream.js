import { Router } from 'express';
import { subscribe } from '../lib/events.js';
import { sessionValid } from '../lib/auth.js';
import { parseTime } from '../db/index.js';

export const router = Router();

// Flux temps réel (Server-Sent Events) : posts, commentaires, likes, notifications de la bulle.
router.get('/', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // nginx : ne pas bufferiser
  });
  res.flushHeaders();
  res.write('retry: 4000\n\n');
  const sessionHash = req.sessionHash || null;
  const sessionExpiresAt = req.sessionExpiresAt ? parseTime(req.sessionExpiresAt) : null;
  const unsubscribe = subscribe(req.user.id, res, { sessionHash });
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
  };
  const closeIfInvalid = () => {
    if (sessionExpiresAt && Date.now() >= sessionExpiresAt) {
      if (!res.writableEnded && !res.destroyed) res.end();
      cleanup();
      return true;
    }
    if (sessionHash && !sessionValid(sessionHash)) {
      if (!res.writableEnded && !res.destroyed) res.end();
      cleanup();
      return true;
    }
    return false;
  };
  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) return cleanup();
    if (closeIfInvalid()) return;
    try {
      res.write(': ping\n\n');
    } catch {
      res.destroy();
      cleanup();
    }
  }, 25_000);
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
});
