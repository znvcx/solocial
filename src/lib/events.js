// Bus d'événements temps réel : une liste de connexions SSE par utilisateur.
const clients = new Map();

// Au-delà (onglets oubliés, script qui boucle), la connexion la plus ancienne est fermée :
// chaque flux ouvert garde une socket du serveur.
const MAX_STREAMS_PER_USER = 8;

export function subscribe(userId, res) {
  if (!clients.has(userId)) clients.set(userId, new Set());
  const set = clients.get(userId);
  if (set.size >= MAX_STREAMS_PER_USER) {
    const oldest = set.values().next().value;
    set.delete(oldest);
    if (!oldest.writableEnded && !oldest.destroyed) oldest.end();
  }
  set.add(res);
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
  for (const res of set) {
    if (res.writableEnded || res.destroyed) {
      set.delete(res);
      continue;
    }
    try {
      res.write(frame);
    } catch {
      set.delete(res);
    }
  }
  if (set.size === 0) clients.delete(userId);
}

export const isOnline = (userId) => clients.has(userId);

/** Diffuse un événement temps réel à tous les utilisateurs connectés (ex. configuration mise à jour). */
export function emitAll(type, data = {}) {
  const frame = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const [userId, set] of clients) {
    for (const res of set) {
      if (res.writableEnded || res.destroyed) {
        set.delete(res);
        continue;
      }
      try {
        res.write(frame);
      } catch {
        set.delete(res);
      }
    }
    if (set.size === 0) clients.delete(userId);
  }
}

/** À l'arrêt du serveur : ferme tous les flux temps réel (le navigateur se reconnectera seul). */
export function closeAll() {
  for (const set of clients.values()) {
    for (const res of set) {
      if (!res.writableEnded && !res.destroyed) res.end();
    }
  }
  clients.clear();
}
