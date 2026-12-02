// Profileur léger par sous-système, sans allocation pendant le jeu.
// Usage dans le code :  const t0 = Profiler.t();  ...  Profiler.add('ai', t0);
// Chaque image : Profiler.frameStart(now) au début, Profiler.frameEnd(now) à la fin.
// Les temps s'additionnent dans l'image courante puis sont rangés dans des tampons
// circulaires (une valeur par image) lus par le banc d'essai.

const CAP = 8192;              // ~2 min à 60 i/s, ~1 min à 144 i/s
const names = [];              // nom -> index
const index = new Map();
const acc = [];                // ms accumulées dans l'image courante
const rings = [];              // Float32Array par sous-système
const frameMs = new Float32Array(CAP);   // intervalle entre deux images présentées
const workMs = new Float32Array(CAP);    // temps CPU passé dans notre boucle pour l'image
let head = 0;
let count = 0;
let frameT0 = 0;
let lastFrameT = 0;

function slot(name) {
  let i = index.get(name);
  if (i === undefined) {
    i = names.length;
    names.push(name);
    index.set(name, i);
    acc.push(0);
    rings.push(new Float32Array(CAP));
  }
  return i;
}

// sous-systèmes connus (ordre d'affichage)
for (const n of ['logic', 'ai', 'logic.fighters', 'logic.collide', 'logic.projectiles', 'present',
  'views', 'vfx', 'camera', 'ui', 'render', 'spawn']) slot(n);

export const Profiler = {
  enabled: true,
  /** Horodatage courant (ms). */
  t() { return performance.now(); },
  /** Ajoute le temps écoulé depuis t0 au sous-système `name`. */
  add(name, t0) {
    if (!this.enabled) return;
    const i = index.get(name) ?? slot(name);
    acc[i] += performance.now() - t0;
  },
  /** Ajoute une durée déjà mesurée (ms). */
  addMs(name, ms) {
    if (!this.enabled) return;
    const i = index.get(name) ?? slot(name);
    acc[i] += ms;
  },
  /** Compteur (ex. nombre de créations d'objets dans l'image). */
  count(name, n = 1) { this.addMs(name, n); },
  frameStart(now) { frameT0 = now; },
  frameEnd(now) {
    if (!this.enabled) return;
    frameMs[head] = lastFrameT > 0 ? frameT0 - lastFrameT : 0;
    workMs[head] = now - frameT0;
    for (let i = 0; i < acc.length; i++) { rings[i][head] = acc[i]; acc[i] = 0; }
    lastFrameT = frameT0;
    head = (head + 1) % CAP;
    if (count < CAP) count++;
  },
  reset() {
    head = 0; count = 0; lastFrameT = 0;
    for (let i = 0; i < acc.length; i++) acc[i] = 0;
  },
  /** Copie des données (hors jeu : alloue). */
  snapshot() {
    const n = count;
    const start = (head - n + CAP) % CAP;
    const take = (ring) => { const out = new Array(n); for (let k = 0; k < n; k++) out[k] = ring[(start + k) % CAP]; return out; };
    const subs = {};
    for (let i = 0; i < names.length; i++) subs[names[i]] = take(rings[i]);
    return { frames: n, frameMs: take(frameMs), workMs: take(workMs), subsystems: subs };
  },
};
