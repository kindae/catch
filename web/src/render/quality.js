// Profils graphiques — port fidèle de scripts/autoload/settings.gd (PROFILES).
// scale = résolution interne 3D maximale (multipliée par devicePixelRatio, comme
// scaling_3d_scale dans Godot) ; minScale = plancher de la résolution adaptative.
// msaa = nombre d'échantillons (Viewport.MSAA_DISABLED / 2X / 4X -> 0 / 2 / 4).

export const Quality = Object.freeze({ LOW: 0, MEDIUM: 1, HIGH: 2, ULTRA: 3 });

export const QUALITY_NAMES = Object.freeze(['Faible', 'Moyen', 'Élevé', 'Ultra']);

export const PROFILES = Object.freeze([
  Object.freeze({
    tier: Quality.LOW, name: 'Faible', scale: 0.6, minScale: 0.5, msaa: 0, shadows: false,
    shadowSize: 1024, glow: false, crowd: 140, particles: 0.4, fog: false, lights: 1, auraShell: false,
  }),
  Object.freeze({
    tier: Quality.MEDIUM, name: 'Moyen', scale: 0.8, minScale: 0.55, msaa: 2, shadows: true,
    shadowSize: 1024, glow: true, crowd: 320, particles: 0.7, fog: false, lights: 2, auraShell: true,
  }),
  Object.freeze({
    tier: Quality.HIGH, name: 'Élevé', scale: 0.92, minScale: 0.65, msaa: 2, shadows: true,
    shadowSize: 2048, glow: true, crowd: 560, particles: 1.0, fog: true, lights: 3, auraShell: true,
  }),
  Object.freeze({
    tier: Quality.ULTRA, name: 'Ultra', scale: 1.0, minScale: 0.75, msaa: 4, shadows: true,
    shadowSize: 4096, glow: true, crowd: 900, particles: 1.25, fog: true, lights: 4, auraShell: true,
  }),
]);

/**
 * Renvoie le profil correspondant à `q` : un numéro de niveau (0..3) ou un profil déjà résolu.
 * @param {number|object} q
 */
export function profileFor(q) {
  if (typeof q === 'number') return PROFILES[Math.max(0, Math.min(PROFILES.length - 1, q | 0))];
  if (q && typeof q === 'object' && typeof q.crowd === 'number') return q;
  return PROFILES[Quality.MEDIUM];
}

/** Niveau par défaut (settings.gd : Moyen sur mobile, Élevé sur ordinateur). */
export function defaultQuality(mobile) {
  return mobile ? Quality.MEDIUM : Quality.HIGH;
}
