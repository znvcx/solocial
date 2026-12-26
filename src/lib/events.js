// Bus d'événements temps réel : une liste de connexions SSE par utilisateur.
const clients = new Map();
// Session associée à chaque flux ouvert (pour fermer immédiatement ceux d'une session révoquée).
const streamSessions = new WeakMap();

// Au-delà (onglets oubliés, script qui boucle), la connexion la plus ancienne est fermée :
// chaque flux ouvert garde une socket du serveur.
const MAX_STREAMS_PER_USER = 8;

function endStream(res) {
  if (!res.writableEnded && !res.destroyed) res.end();
}

export function subscribe(userId, res, { sessionHash = null } = {}) {
  if (!clients.has(userId)) clients.set(userId, new Set());
  const set = clients.get(userId);
  if (set.size >= MAX_STREAMS_PER_USER) {
    const oldest = set.values().next().value;
    set.delete(oldest);
    streamSessions.delete(oldest);
    endStream(oldest);
  }
  set.add(res);
  if (sessionHash) streamSessions.set(res, sessionHash);
  return () => {
    const set = clients.get(userId);
    set?.delete(res);
    streamSessions.delete(res);
    if (set && set.size === 0) clients.delete(userId);
  };
}

/** Ferme les flux SSE rattachés à une session donnée. */
export function closeSession(sessionHash) {
  if (!sessionHash) return 0;
  let closed = 0;
  for (const [userId, set] of clients) {
    for (const res of [...set]) {
      if (streamSessions.get(res) !== sessionHash) continue;
      set.delete(res);
      streamSessions.delete(res);
      endStream(res);
      closed += 1;
    }
    if (set.size === 0) clients.delete(userId);
  }
  return closed;
}

/** Ferme les flux SSE d'un utilisateur, sauf ceux d'une session à conserver. */
export function closeUser(userId, { exceptSessionHash = null } = {}) {
  const set = clients.get(userId);
  if (!set) return 0;
  let closed = 0;
  for (const res of [...set]) {
    if (exceptSessionHash && streamSessions.get(res) === exceptSessionHash) continue;
    set.delete(res);
    streamSessions.delete(res);
    endStream(res);
    closed += 1;
  }
  if (set.size === 0) clients.delete(userId);
  return closed;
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
      endStream(res);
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
        endStream(res);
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
