// Séquences de prises synchronisées (port de scripts/combat/grab_lib.gd).
// Le défenseur est positionné par rapport à l'attaquant à chaque frame (décalage
// le long de l'avant de l'attaquant) et joue l'animation miroir : les deux
// modèles restent parfaitement calés.
// path : [[frame, distance], ...] ; hits (ultime) : [[frame, part des dégâts d'ultime], ...]

export const GRAB_SEQS = Object.freeze({
  slam: {
    name: 'Body Slam de Kin', length: 72, hitFrame: 53, damage: 16.0,
    atkAnim: 'slam_atk', defAnim: 'slam_def', techWindow: 12,
    path: [[0, 0.62], [10, 0.55], [26, 0.25], [44, 0.25], [53, 1.15], [72, 1.15]],
  },
  throw: {
    name: 'Projection du Fleuve', length: 58, hitFrame: 44, damage: 13.0,
    atkAnim: 'throw_atk', defAnim: 'throw_def', techWindow: 12,
    path: [[0, 0.62], [10, 0.55], [22, 0.75], [33, 1.7], [44, 2.6], [58, 2.6]],
  },
  ultimate: {
    name: 'Ultime', length: 150, hitFrame: 95, damage: 0.0,
    atkAnim: 'ult_atk', defAnim: 'ult_def', techWindow: 0,
    hits: [[8, 0.08], [14, 0.08], [22, 0.08], [30, 0.08], [40, 0.16], [95, 0.52]],
    path: [[0, 0.85], [30, 0.95], [40, 1.0], [60, 1.25], [95, 1.35], [150, 1.35]],
  },
});

/** Distance défenseur/attaquant à la frame f (interpolation « smoothstep » entre les clés). */
export function grabOffsetAt(seq, f) {
  const path = seq.path;
  if (f <= path[0][0]) return path[0][1];
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    if (f <= b[0]) {
      let t = (f - a[0]) / Math.max(1.0, b[0] - a[0]);
      t = t * t * (3.0 - 2.0 * t);
      return a[1] + (b[1] - a[1]) * t;
    }
  }
  return path[path.length - 1][1];
}
