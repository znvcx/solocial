export const state = {
  me: null, // { user, ai, counts, interests }
  personas: [],
  providers: null,
};

export const go = (hash) => {
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
};

// Petit bus local : la vue courante s'abonne aux événements temps réel.
const listeners = new Set();
export const onLive = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
export const dispatchLive = (type, data) => listeners.forEach((fn) => fn(type, data));
