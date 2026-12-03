// Budget de pixels par niveau de qualité + qualité automatique.
//
// Problème corrigé : la résolution interne était « devicePixelRatio × échelle ». Un grand écran
// d'ordinateur (ou un téléphone à densité 3) calculait alors des millions de pixels de plus
// qu'un écran ordinaire, pour un gain de netteté invisible.
// Ici chaque niveau a un PLAFOND de pixels calculés ; on garde la densité native tant qu'on
// est sous le plafond (image nette), sinon on la réduit juste assez. L'interface (DOM) reste
// toujours à la résolution native.
// Module pur : testé dans tests/unit/auto-quality.test.mjs.

/** Plafond de pixels calculés par niveau (en mégapixels) et densité minimale acceptée. */
export const PIXEL_BUDGET = [
  { mp: 0.55 },   // faible  (~ 990 x 557)
  { mp: 0.95 },   // moyen   (~1300 x 731)
  { mp: 1.6 },    // élevé   (~1690 x 950)
  { mp: 2.2 },    // ultra   (~1980 x 1114, 1080p natif)
];

/**
 * Densité de rendu (pixelRatio Three.js) pour une fenêtre CSS w x h.
 * @param {number} cssW largeur CSS
 * @param {number} cssH hauteur CSS
 * @param {number} dpr devicePixelRatio de l'écran
 * @param {number} tier 0..3
 * @param {number} scale facteur de la qualité automatique (0..1]
 */
export function pixelRatioFor(cssW, cssH, dpr, tier, scale = 1) {
  const b = PIXEL_BUDGET[Math.max(0, Math.min(3, tier))];
  const cssPixels = Math.max(1, cssW * cssH);
  const maxRatio = Math.sqrt((b.mp * 1e6) / cssPixels);   // densité qui remplit le budget
  // le budget fait loi (comme une console qui calcule en 1080p pour un écran 4K) ;
  // l'échelle de la qualité automatique ne descend jamais sous son minimum (netteté)
  const r = Math.min(dpr, maxRatio) * scale;
  return Math.floor(r * 1000) / 1000;
}

export function renderedPixels(cssW, cssH, ratio) {
  return Math.round(cssW * ratio) * Math.round(cssH * ratio);
}

/**
 * Qualité automatique : ajuste l'échelle de résolution pour viser la cadence du niveau,
 * SANS dégrader l'image pour rien :
 *  - on ne baisse la résolution que si le goulot est le dessin (l'image dépasse son budget alors
 *    que notre JavaScript n'en a utilisé qu'une partie) ;
 *  - si le goulot est le calcul JavaScript, réduire les pixels ne servirait à rien : on laisse
 *    le régulateur de cadence choisir une cadence régulière plus basse ;
 *  - on remonte progressivement quand il y a de la marge.
 */
export class AutoQuality {
  constructor(opts = {}) {
    this.enabled = opts.enabled !== false;
    this.scale = 1;
    this.minScale = opts.minScale || 0.6;
    this.window = 0;
    this._over = 0;
    this._cpuBound = 0;
    this._good = 0;
    this._frames = 0;
    this.changes = 0;
    this.lastReason = '';
  }

  /**
   * @param {number} frameMs intervalle réel depuis l'image précédente
   * @param {number} workMs temps JavaScript de notre boucle pour cette image
   * @param {number} targetMs durée visée (cadence du niveau, via le régulateur)
   * @returns {boolean} true si l'échelle a changé (il faut redimensionner)
   */
  report(frameMs, workMs, targetMs) {
    if (!this.enabled || frameMs <= 0) return false;
    this._frames++;
    const late = frameMs > targetMs * 1.2;
    if (late) {
      if (workMs > targetMs * 0.75) this._cpuBound++;
      else this._over++;
    }
    if (!late && frameMs < targetMs * 1.05 && workMs < targetMs * 0.5) this._good++;
    if (this._frames < 60) return false;          // décision sur ~1 s d'images
    const n = this._frames;
    const overRatio = this._over / n;
    const cpuRatio = this._cpuBound / n;
    const goodRatio = this._good / n;
    this._frames = 0; this._over = 0; this._cpuBound = 0; this._good = 0;
    if (overRatio > 0.2 && this.scale > this.minScale) {
      this.scale = Math.max(this.minScale, Math.round((this.scale - 0.1) * 100) / 100);
      this.changes++;
      this.lastReason = 'dessin trop lent';
      this.window = 0;
      return true;
    }
    if (cpuRatio > 0.2) { this.lastReason = 'calcul JS : résolution conservée'; this.window = 0; return false; }
    if (goodRatio > 0.9 && this.scale < 1) {
      this.window++;
      if (this.window >= 4) {                     // ~4 s de marge confortable
        this.scale = Math.min(1, Math.round((this.scale + 0.05) * 100) / 100);
        this.changes++;
        this.lastReason = 'marge disponible';
        this.window = 0;
        return true;
      }
    } else {
      this.window = 0;
    }
    return false;
  }
}
