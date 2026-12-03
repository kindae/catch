// Synthèse audio 100 % procédurale (port de scripts/autoload/sfx.gd).
// Fonctions PURES : elles ne produisent que des Float32Array (mono, RATE Hz) et
// n'utilisent ni WebAudio ni DOM, pour être testables dans Node et utilisables
// dans un Worker. Le hasard passe par un Rng déterministe fourni par l'appelant.
import { Rng } from '../core/rng.js';

export const RATE = 22050;
export const BPM = 132.0;
export const POOL_SIZE = 10;

const TAU = Math.PI * 2;

/** Facteur du WAV 16 bits de Godot : clamp(v,-1,1) * 32000 / 32768 à la relecture. */
const PCM_SCALE = 32000 / 32768;

/** Noms des sons d'effets, dans l'ordre de génération de Godot (même flux aléatoire). */
export const SFX_NAMES = ['hit_light', 'hit_heavy', 'block', 'whoosh', 'slam', 'power', 'zap',
  'transform', 'bell', 'ko', 'ui', 'crowd_loop', 'cheer'];

/** Nombre d'échantillons de la boucle musicale (4 mesures à BPM). */
export function musicLength() {
  const beat = 60.0 / BPM;
  return Math.trunc(4 * 4 * beat * RATE);
}

/** Enveloppe attaque linéaire + décroissance exponentielle. */
function env(t, a, d) {
  if (t < a) return t / a;
  return Math.exp(-(t - a) * d);
}

function buf(sec) {
  return new Float32Array(Math.trunc(sec * RATE));
}

function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

/**
 * Équivalent de _to_wav : borne à [-1, 1] et applique l'échelle 16 bits de Godot (en place).
 * @param {Float32Array} b
 */
export function finalize(b) {
  for (let i = 0; i < b.length; i++) b[i] = clamp(b[i], -1, 1) * PCM_SCALE;
  return b;
}

/**
 * Génère tous les effets sonores (port de _build_sfx).
 * @param {Rng} rng flux aléatoire partagé (Godot : _rng, graine 243)
 * @returns {Record<string, Float32Array>} tampons finalisés (crête <= 1)
 */
export function buildSfx(rng = new Rng(243)) {
  const out = {};
  const rnd = () => rng.range(-1, 1);
  let b, lp;

  // Coup léger : bruit filtré + impact grave
  b = buf(0.14);
  lp = 0;
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    lp += (rnd() - lp) * 0.35;
    b[i] = (lp * 0.9 + Math.sin(TAU * (150.0 - t * 400.0) * t) * 0.8) * env(t, 0.002, 38.0);
  }
  out.hit_light = b;

  // Coup lourd
  b = buf(0.32);
  lp = 0;
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    lp += (rnd() - lp) * 0.18;
    b[i] = (lp * 1.1 + Math.sin(TAU * (95.0 - t * 120.0) * t) * 1.0) * env(t, 0.003, 14.0);
  }
  out.hit_heavy = b;

  // Blocage : claquement sec
  b = buf(0.1);
  lp = 0;
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    const n = rnd();
    lp += (n - lp) * 0.5;
    b[i] = ((n - lp) * 0.8 + Math.sin(TAU * 900.0 * t) * 0.3) * env(t, 0.001, 50.0);
  }
  out.block = b;

  // Souffle (coup dans le vide)
  b = buf(0.2);
  lp = 0;
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    lp += (rnd() - lp) * (0.05 + t * 0.8);
    b[i] = lp * Math.sin(Math.PI * t / 0.2) * 0.9;
  }
  out.whoosh = b;

  // Chute sur le tapis + vibration des cordes
  b = buf(0.6);
  lp = 0;
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    lp += (rnd() - lp) * 0.12;
    const thump = Math.sin(TAU * (60.0 - t * 40.0) * t) * env(t, 0.002, 9.0);
    const rope = Math.sin(TAU * 180.0 * t) * Math.sin(TAU * 7.0 * t) * env(t, 0.01, 6.0) * 0.25;
    b[i] = lp * env(t, 0.002, 10.0) * 1.2 + thump * 1.2 + rope;
  }
  out.slam = b;

  // Pouvoir mystique : montée + vibrato
  b = buf(0.7);
  let ph = 0;
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    ph += TAU * (220.0 + t * 700.0 + Math.sin(TAU * 18.0 * t) * 30.0) / RATE;
    b[i] = (Math.sin(ph) * 0.5 + Math.sin(ph * 1.5) * 0.25 + rng.range(-0.2, 0.2)) * Math.sin(Math.PI * t / 0.7);
  }
  out.power = b;

  // Électricité
  b = buf(0.5);
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    const buzz = Math.sign(Math.sin(TAU * 70.0 * t)) * 0.3;
    // même ordre de tirage que Godot : valeur d'abord, puis le test de probabilité
    const n = rnd();
    const crackle = n * (rng.next() < 0.15 ? 1.0 : 0.2);
    b[i] = (buzz + crackle * 0.6) * env(t, 0.005, 4.0);
  }
  out.zap = b;

  // Transformation : accord qui enfle
  b = buf(1.4);
  const chord = [110.0, 164.8, 220.0, 277.2, 329.6];
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    let s = 0;
    for (const f of chord) s += Math.sin(TAU * f * t * (1.0 + t * 0.05));
    const trem = 0.7 + 0.3 * Math.sin(TAU * (4.0 + t * 10.0) * t);
    b[i] = (s * 0.16 * trem + rnd() * 0.25 * t) * Math.min(t * 2.0, 1.0) * clamp((1.4 - t) * 4.0, 0, 1);
  }
  out.transform = b;

  // Cloche du ring (trois coups : l'enveloppe repart toutes les 0,35 s)
  b = buf(1.2);
  const partials = [[1.0, 1.0], [2.01, 0.5], [3.12, 0.3], [4.7, 0.15]];
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    let s = 0;
    for (const k of partials) s += Math.sin(TAU * 830.0 * k[0] * t) * k[1];
    const t2 = t % 0.35;
    b[i] = s * 0.35 * env(t2, 0.001, 5.0);
  }
  out.bell = b;

  // K.O. : impact + cloche grave
  b = buf(1.0);
  lp = 0;
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    lp += (rnd() - lp) * 0.1;
    b[i] = lp * env(t, 0.002, 6.0) + Math.sin(TAU * 55.0 * t) * env(t, 0.002, 4.0)
      + Math.sin(TAU * 220.0 * t) * 0.3 * env(t, 0.01, 3.0);
  }
  out.ko = b;

  // Clic d'interface
  b = buf(0.05);
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    b[i] = Math.sin(TAU * 1400.0 * t) * env(t, 0.001, 90.0) * 0.6;
  }
  out.ui = b;

  // Foule : rumeur en boucle
  b = buf(4.0);
  let lp1 = 0;
  let lp2 = 0;
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    const n = rnd();
    lp1 += (n - lp1) * 0.08;
    lp2 += (lp1 - lp2) * 0.3;
    const mod = 0.7 + 0.2 * Math.sin(TAU * 0.5 * t) + 0.1 * Math.sin(TAU * 1.75 * t + 1.0);
    b[i] = (lp1 - lp2 * 0.5) * mod * 1.6;
  }
  out.crowd_loop = b;

  // Acclamation
  b = buf(1.8);
  lp1 = 0;
  for (let i = 0; i < b.length; i++) {
    const t = i / RATE;
    lp1 += (rnd() - lp1) * 0.25;
    b[i] = lp1 * Math.sin(Math.PI * t / 1.8) * (0.8 + 0.2 * Math.sin(TAU * 9.0 * t)) * 1.4;
  }
  out.cheer = b;

  for (const k in out) finalize(out[k]);
  return out;
}

// ------------------------------------------------------------------ musique

function addKick(out, t0) {
  const len = Math.trunc(0.25 * RATE);
  let ph = 0;
  for (let i = 0; i < len; i++) {
    if (t0 + i >= out.length) break;
    const t = i / RATE;
    ph += TAU * (45.0 + 90.0 * Math.exp(-t * 30.0)) / RATE;
    out[t0 + i] += Math.sin(ph) * Math.exp(-t * 12.0) * 0.9;
  }
}

function addSnare(out, t0, rng, amp) {
  const len = Math.trunc(0.15 * RATE);
  for (let i = 0; i < len; i++) {
    if (t0 + i >= out.length) break;
    const t = i / RATE;
    out[t0 + i] += (rng.range(-1, 1) * 0.7 + Math.sin(TAU * 190.0 * t) * 0.4) * Math.exp(-t * 28.0) * amp;
  }
}

function addShaker(out, t0, rng, amp) {
  const len = Math.trunc(0.05 * RATE);
  let prev = 0;
  for (let i = 0; i < len; i++) {
    if (t0 + i >= out.length) break;
    const t = i / RATE;
    const nz = rng.range(-1, 1);
    out[t0 + i] += (nz - prev) * Math.exp(-t * 70.0) * amp;
    prev = nz;
  }
}

function addBass(out, t0, f, dur) {
  const len = Math.trunc(dur * RATE);
  for (let i = 0; i < len; i++) {
    if (t0 + i >= out.length) break;
    const t = i / RATE;
    const v = Math.sin(TAU * f * t) + 0.3 * Math.sin(TAU * f * 2.0 * t);
    out[t0 + i] += v * 0.35 * Math.min(t * 200.0, 1.0) * Math.exp(-t * 3.0);
  }
}

/** Corde pincée en Karplus-Strong (guitare seben / likembe). */
function addPluck(out, t0, f, amp, rng) {
  const period = Math.max(2, Math.trunc(RATE / f));
  const ring = new Float32Array(period);
  for (let i = 0; i < period; i++) ring[i] = rng.range(-1, 1);
  const len = Math.trunc(0.45 * RATE);
  let idx = 0;
  for (let i = 0; i < len; i++) {
    if (t0 + i >= out.length) break;
    const nxt = (idx + 1) % period;
    const v = ring[idx];
    ring[idx] = (v + ring[nxt]) * 0.497;
    out[t0 + i] += v * amp;
    idx = nxt;
  }
}

/**
 * Boucle musicale originale (port de _generate_music) : 4 mesures de rythme inspiré de la
 * rumba/seben (grosse caisse, caisse claire, shaker, basse et guitare en Karplus-Strong sur
 * une gamme pentatonique), normalisation douce par tanh.
 * @param {number} seed graine (Godot : 1960)
 * @returns {Float32Array} boucle finalisée de musicLength() échantillons
 */
export function generateMusic(seed = 1960) {
  const rng = new Rng(seed);
  const beat = 60.0 / BPM;
  const bars = 4;
  const n = musicLength();
  const out = new Float32Array(n);
  const step = beat / 4.0;
  const steps = bars * 16;
  const at = (s) => Math.trunc(s * step * RATE);

  // Batterie
  for (let s = 0; s < steps; s++) {
    const t0 = at(s);
    const inBar = s % 16;
    if (inBar === 0 || inBar === 6 || inBar === 8 || inBar === 14) addKick(out, t0);
    if (inBar === 4 || inBar === 12) addSnare(out, t0, rng, 0.45);
    if (inBar === 10 && Math.trunc(s / 16) % 2 === 1) addSnare(out, t0, rng, 0.25);
    addShaker(out, t0, rng, s % 2 === 0 ? 0.12 : 0.07);
  }

  // Basse
  const bassLine = [55.0, 0, 0, 55.0, 0, 0, 73.4, 0, 82.4, 0, 0, 73.4, 0, 65.4, 0, 0];
  const roots = [1.0, 1.0, 1.335, 1.122];
  for (let s = 0; s < steps; s++) {
    const f = bassLine[s % 16];
    if (f > 0) addBass(out, at(s), f * roots[Math.trunc(s / 16)], step * 2.5);
  }

  // Guitare seben / likembe (Karplus-Strong)
  const scale = [440.0, 493.9, 554.4, 659.3, 740.0, 880.0, 987.8, 1108.7];
  const pattern = [0, 2, 4, 2, 5, 4, 2, 4, 3, 5, 7, 5, 4, 2, 3, 1];
  for (let s = 0; s < steps; s++) {
    const bar = Math.trunc(s / 16);
    const idx = pattern[(s + bar * 3) % 16];
    const r = roots[bar];
    const f2 = scale[idx] * (r < 1.3 ? r : r * 0.5);
    addPluck(out, at(s), f2 * 0.5, 0.17, rng);
  }

  // Normalisation douce
  let peak = 0.001;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  const g = 0.8 / peak;
  for (let i = 0; i < n; i++) out[i] = Math.tanh(out[i] * g);
  return finalize(out);
}
