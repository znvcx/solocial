// La personne pour qui le serveur travaille en ce moment (requête en cours, ou job né de son action).
// C'est elle qui décide de la clé IA utilisée : voir engineSource dans services/settings.js.
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

export const runAs = (userId, fn) => store.run(userId ?? null, fn);
export const currentActor = () => store.getStore() ?? null;
