import { Router } from 'express';
import { subscribe } from '../lib/events.js';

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
  const unsubscribe = subscribe(req.user.id, res);
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
  };
  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) return cleanup();
    res.write(': ping\n\n');
  }, 25_000);
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
});
