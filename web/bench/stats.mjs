// Statistiques du banc d'essai (fonctions pures, testées par tests/unit/bench-stats.test.mjs).

/** Quantile (interpolation linéaire) d'un tableau de nombres. */
export function quantile(values, q) {
  if (!values.length) return 0;
  const s = Float64Array.from(values).sort();
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

export function mean(values) {
  if (!values.length) return 0;
  let t = 0;
  for (const v of values) t += v;
  return t / values.length;
}

/**
 * Résumé des durées d'image (intervalles entre deux images présentées, en ms).
 * Un « à-coup » est une image qui dure plus de 1,5 fois la médiane ET plus que la période
 * cible + 4 ms (pour ne pas compter le bruit). Un « gros à-coup » dépasse 50 ms.
 */
export function frameSummary(frameMs, targetMs = 1000 / 60) {
  const f = frameMs.filter((v) => v > 0);
  const med = quantile(f, 0.5);
  const hitchLimit = Math.max(med * 1.5, targetMs + 4);
  let hitches = 0;
  let big = 0;
  for (const v of f) {
    if (v > hitchLimit) hitches++;
    if (v > 50) big++;
  }
  const totalMs = f.reduce((a, b) => a + b, 0);
  // irrégularité : écart-type des intervalles (une cadence régulière a un écart-type faible)
  const m = mean(f);
  let varSum = 0;
  for (const v of f) varSum += (v - m) * (v - m);
  return {
    frames: f.length,
    fps: totalMs > 0 ? (f.length * 1000) / totalMs : 0,
    median: med,
    p95: quantile(f, 0.95),
    p99: quantile(f, 0.99),
    worst: f.length ? Math.max(...f) : 0,
    stddev: f.length ? Math.sqrt(varSum / f.length) : 0,
    hitches,
    bigHitches: big,
    hitchLimit,
  };
}

/** Résumé par sous-système : moyenne, p95 et pire valeur (ms par image). */
export function subsystemSummary(subsystems) {
  const out = {};
  for (const [name, arr] of Object.entries(subsystems)) {
    if (!arr.length) continue;
    const m = mean(arr);
    const worst = Math.max(...arr);
    if (m === 0 && worst === 0) continue;
    out[name] = { mean: m, p95: quantile(arr, 0.95), worst };
  }
  return out;
}

/**
 * Sépare le temps « calcul du jeu » (JavaScript du jeu) du temps « dessin » :
 *  - game : logique + IA + présentation + vues (animation) + effets + caméra + interface
 *  - renderSubmit : temps CPU passé dans renderer.render (préparation et envoi des commandes WebGL)
 *  - wait : reste de l'intervalle d'image = attente du GPU / du compositeur / de la synchro écran.
 */
export function splitCost(snapshot) {
  const s = snapshot.subsystems;
  const n = snapshot.frames;
  const pick = (k) => s[k] || new Array(n).fill(0);
  const gameKeys = ['logic', 'present', 'views', 'vfx', 'camera', 'ui'];
  const game = new Array(n).fill(0);
  for (const k of gameKeys) {
    const a = pick(k);
    for (let i = 0; i < n; i++) game[i] += a[i];
  }
  const render = pick('render');
  const gpu = s['gpu'] || null;
  const wait = new Array(n);
  for (let i = 0; i < n; i++) wait[i] = Math.max(0, (snapshot.frameMs[i] || 0) - (snapshot.workMs[i] || 0));
  const r = {
    game: { mean: mean(game), p95: quantile(game, 0.95), worst: game.length ? Math.max(...game) : 0 },
    renderSubmit: { mean: mean(render), p95: quantile(render, 0.95), worst: render.length ? Math.max(...render) : 0 },
    work: { mean: mean(snapshot.workMs), p95: quantile(snapshot.workMs, 0.95) },
    waitOutsideJs: { mean: mean(wait), p95: quantile(wait, 0.95) },
  };
  if (gpu) r.gpuSync = { mean: mean(gpu), p95: quantile(gpu, 0.95), worst: Math.max(...gpu) };
  return r;
}

/** Régularité de la cadence : part des intervalles proches d'un multiple de la période écran. */
export function cadenceRegularity(frameMs, vsyncMs) {
  const f = frameMs.filter((v) => v > 0);
  if (!f.length) return { onMultiple: 0, multiples: {} };
  let ok = 0;
  const multiples = {};
  for (const v of f) {
    const k = Math.max(1, Math.round(v / vsyncMs));
    if (Math.abs(v - k * vsyncMs) < vsyncMs * 0.25) ok++;
    multiples[k] = (multiples[k] || 0) + 1;
  }
  return { onMultiple: ok / f.length, multiples };
}
