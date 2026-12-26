// Présence réelle : la bulle ne vit (et ne consomme de crédits IA) que si quelqu'un est devant l'écran.
// On signale la présence au serveur seulement si l'onglet est visible ET qu'il y a eu une interaction
// récente. Un onglet oublié en arrière-plan, ou ouvert sans personne devant, laisse la bulle s'endormir.
import { api } from './api.js';

const HEARTBEAT_MS = 60_000; // un signe de vie par minute au plus
const INPUT_WINDOW_MS = 3 * 60_000; // une interaction compte pendant 3 minutes

let lastInput = Date.now();
let lastSent = 0;
let timer = null;
let started = false;
let bound = false;
const listeners = new Set();
let awake = true;

const visible = () => document.visibilityState === 'visible';
const present = () => visible() && Date.now() - lastInput < INPUT_WINDOW_MS;

function setAwake(v) {
  if (v === awake) return;
  awake = v;
  listeners.forEach((fn) => fn(v));
}

function beat(force = false) {
  const ok = present();
  setAwake(ok);
  if (!ok) return;
  if (!force && Date.now() - lastSent < HEARTBEAT_MS - 1_000) return;
  lastSent = Date.now();
  api.post('/presence').catch(() => {});
}

function onInput() {
  if (!started) return;
  const wasAway = !present();
  lastInput = Date.now();
  // De retour après une absence : on réveille la bulle tout de suite (au plus toutes les 15 s).
  if (wasAway && Date.now() - lastSent > 15_000) beat(true);
  else if (visible()) setAwake(true);
}

export function startPresence() {
  if (started) return;
  started = true;
  lastInput = Date.now();
  lastSent = 0;
  timer = setInterval(() => beat(), 15_000);
  beat(true);
  if (bound) return;
  bound = true;
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'touchstart', 'focus']) {
    window.addEventListener(ev, onInput, { passive: true, capture: true });
  }
  document.addEventListener('visibilitychange', () => started && (visible() ? onInput() : setAwake(false)));
}

export function stopPresence() {
  clearInterval(timer);
  timer = null;
  started = false;
  awake = true;
}

/** fn(awake) est appelé quand la bulle s'endort ou se réveille côté navigateur. */
export const onPresence = (fn) => (listeners.add(fn), () => listeners.delete(fn));
export const isAwake = () => awake;
