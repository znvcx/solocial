// Bus d'événements temps réel : une liste de connexions SSE par utilisateur.
const clients = new Map();

export function subscribe(userId, res) {
  if (!clients.has(userId)) clients.set(userId, new Set());
  clients.get(userId).add(res);
  return () => {
    const set = clients.get(userId);
    set?.delete(res);
    if (set && set.size === 0) clients.delete(userId);
  };
}

export function emit(userId, type, data = {}) {
  const set = clients.get(userId);
  if (!set) return;
  const frame = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) res.write(frame);
}

export const isOnline = (userId) => clients.has(userId);
