// Cadence d'images calée sur l'écran.
//
// Problème corrigé : une limite fixe « 60 images/s » tombe mal sur un écran à 75, 90 ou 144 Hz
// (on obtient 37,5 ou 48 images/s irrégulières : alternance de 2 et 3 rafraîchissements).
// Ici on rend une image tous les `divisor` rafraîchissements de l'écran :
//  - ordinateur (mode 'max')  : divisor = 1 -> toute la fréquence de l'écran (60, 75, 144 Hz…)
//  - téléphone   (mode 'auto') : plus grand rythme RÉGULIER <= 60 i/s (120 Hz -> 60, 90 Hz -> 45,
//                                144 Hz -> 48, 60 Hz -> 60) pour la batterie et la chauffe
//  - économie    (mode 'eco')  : plus grand rythme régulier <= 30 i/s
// Si l'appareil ne suit pas (rafraîchissements manqués), on augmente le diviseur pour garder
// une cadence régulière plutôt qu'une cadence hachée ; on le redescend quand il y a de la marge.
// Module pur (aucun accès au DOM) : testé dans tests/unit/pacer.test.mjs.

const COMMON_HZ = [24, 30, 48, 50, 60, 72, 75, 85, 90, 100, 120, 144, 165, 175, 240, 360];

/** Ramène une fréquence mesurée à la fréquence d'écran courante la plus proche (±4 %). */
export function snapRefreshHz(hz) {
  let best = hz;
  let bestErr = Infinity;
  for (const c of COMMON_HZ) {
    const err = Math.abs(c - hz) / c;
    if (err < bestErr) { bestErr = err; best = c; }
  }
  return bestErr < 0.04 ? best : Math.round(hz);
}

/** Diviseur minimal pour que la cadence résultante ne dépasse pas `capFps` (0 = pas de limite). */
export function divisorForCap(refreshHz, capFps) {
  if (!capFps || capFps <= 0) return 1;
  return Math.max(1, Math.ceil(refreshHz / capFps - 1e-6));
}

export class FramePacer {
  /**
   * @param {{mode?: 'max'|'auto'|'eco', mobile?: boolean, maxDivisor?: number}} opts
   */
  constructor(opts = {}) {
    this.mode = opts.mode || 'auto';
    this.mobile = !!opts.mobile;
    this.maxDivisor = opts.maxDivisor || 4;
    this.refreshHz = 60;
    this.vsyncMs = 1000 / 60;
    this.divisor = 1;
    this.loadDivisor = 1;          // diviseur supplémentaire imposé par la charge
    this._deltas = new Float64Array(64);
    this._dn = 0;
    this._lastT = -1;
    this._t0 = -1;
    this._lastRenderIdx = -1e9;
    this._lastRenderT = -1;
    this._missRate = 0;            // taux de rafraîchissements manqués (moyenne glissante)
    this._prevBusy = false;        // l'image précédente a-t-elle occupé la page longtemps ?
    this._okTime = 0;
    this._overTime = 0;            // durée continue de surcharge (s), voir reportFrame
    this._missLong = 0;            // taux de ratés sur une fenêtre longue (~2 s)
    /**
     * Vrai = ne pas baisser la cadence pour l'instant : la qualité automatique peut encore
     * réduire la résolution (goulot = dessin). On préfère une image un peu moins fine à une
     * cadence divisée par deux.
     */
    this.holdLoadIncrease = false;
    this._clock = 0;               // temps écoulé (s), pour les délais de nouvel essai
    this._retryDelay = 2;          // délai avant de retenter la cadence supérieure (s)
    this._lastRecoverAt = -1e9;
    this.rendered = 0;
    this.skipped = 0;
    this._updateDivisor();
  }

  setMode(mode) { this.mode = mode; this.loadDivisor = 1; this._updateDivisor(); }

  /** Limite de cadence du mode courant (i/s, 0 = aucune). */
  capFps() {
    if (this.mode === 'eco') return 30;
    if (this.mode === 'max') return 0;
    return this.mobile ? 60 : 0;   // auto : pleine fréquence sur ordinateur, <= 60 sur mobile
  }

  _updateDivisor() {
    const base = divisorForCap(this.refreshHz, this.capFps());
    this.divisor = Math.min(this.maxDivisor * base, base * this.loadDivisor);
  }

  /** Cadence visée (images/s). */
  get targetFps() { return this.refreshHz / this.divisor; }
  /** Durée visée d'une image (ms). */
  get targetMs() { return this.vsyncMs * this.divisor; }

  /**
   * Met à jour l'estimation de la fréquence de l'écran avec l'horodatage d'un rAF.
   * On n'apprend QUE des intervalles qui suivent un rappel léger (image sautée, menu, image
   * peu coûteuse) : quand la page est surchargée, le navigateur saute des rafraîchissements
   * et l'intervalle ne reflète plus l'écran.
   */
  _sampleRefresh(t) {
    if (this._lastT >= 0 && !this._prevBusy) {
      const d = t - this._lastT;
      if (d > 2 && d < 60) {
        this._deltas[this._dn % this._deltas.length] = d;
        this._dn++;
        if (this._dn >= 16 && (this._dn & 15) === 0) {
          // le plus petit intervalle fréquent ≈ une période d'écran (les rAF « sautés » donnent des multiples)
          const n = Math.min(this._dn, this._deltas.length);
          const arr = Array.from(this._deltas.subarray(0, n)).sort((a, b) => a - b);
          const p20 = arr[Math.floor(n * 0.2)];
          const hz = snapRefreshHz(1000 / p20);
          if (hz !== this.refreshHz) {
            this.refreshHz = hz;
            this.vsyncMs = 1000 / hz;
            this._updateDivisor();
          }
        }
      }
    }
    this._lastT = t;
  }

  /**
   * À appeler à chaque requestAnimationFrame avec son horodatage.
   * @returns {boolean} true si l'on doit calculer et dessiner une image maintenant.
   */
  shouldRender(t) {
    this._sampleRefresh(t);
    if (this._t0 < 0) this._t0 = t;
    // Sonde d'apprentissage : tant que la fréquence n'est pas connue et que chaque image est
    // lourde, aucun intervalle n'est exploitable. On saute alors un rafraîchissement sur deux
    // pour observer un intervalle « léger » (seulement pendant les ~32 premières images).
    if (this._dn < 16 && this._prevBusy && this.rendered > 0) {
      this.skipped++;
      this._prevBusy = false;
      return false;
    }
    const idx = Math.round((t - this._t0) / this.vsyncMs);
    if (this.divisor > 1 && idx - this._lastRenderIdx < this.divisor) {
      this.skipped++;
      this._prevBusy = false;
      return false;
    }
    // rafraîchissements manqués depuis la dernière image rendue (l'appareil ne suit pas)
    if (this._lastRenderT >= 0) {
      const elapsedVs = Math.round((t - this._lastRenderT) / this.vsyncMs);
      const miss = elapsedVs > this.divisor ? 1 : 0;
      this._missRate = this._missRate * 0.95 + miss * 0.05;
      this._missLong = this._missLong * 0.99 + miss * 0.01;
    }
    this._lastRenderIdx = idx;
    this._lastRenderT = t;
    this.rendered++;
    return true;
  }

  /**
   * Rapporte le coût de l'image qui vient d'être produite (temps CPU de notre boucle, ms)
   * et la durée écoulée réelle (dt, secondes). Ajuste la charge : on descend d'un cran
   * (cadence régulière plus basse) après des pertes répétées, on remonte avec de la marge.
   */
  reportFrame(workMs, dt) {
    this._clock += dt;
    // coût moyen (moyenne glissante) : une image lourde isolée ne bloque pas la remontée
    this._workAvg = this._workAvg === undefined ? workMs : this._workAvg * 0.9 + workMs * 0.1;
    // « lourde » = assez longue pour déborder d'un rafraîchissement, même sur un écran rapide
    // dont on ne connaît pas encore la fréquence (2,5 ms < période d'un écran 360 Hz)
    this._prevBusy = workMs > Math.min(this.vsyncMs * 0.6, 2.5);
    // plus d'un rafraîchissement sur quatre manqué PENDANT AU MOINS 0,4 s : cadence hachée ->
    // on descend d'un cran. Sans cette durée minimale, un hoquet du navigateur de ~0,1 à 0,3 s
    // (ramasse-miettes, compositeur, notification) suffisait à passer à 30 i/s pendant 2 s :
    // mesuré sur le banc (fin-c60 : 55 i/s et 267 à-coups pour un travail JS de 0,5 ms).
    // Second critère, fenêtre longue : plus d'une image sur huit ratée en moyenne sur ~2 s,
    // même sans rafale (GPU juste à la limite) : 30 i/s réguliers valent mieux que 50 hachés
    // (mesuré : 50 i/s et 601 à-coups sans ce critère, essai abp-new-c60-2).
    this._overTime = this._missRate > 0.25 ? this._overTime + dt : 0;
    const overloaded = this._overTime >= 0.4 || this._missLong > 0.12;
    if (overloaded && this.loadDivisor < this.maxDivisor && !this.holdLoadIncrease) {
      this._overTime = 0;
      this._missLong = 0;
      // échec juste après une remontée : la cadence supérieure ne tient pas, on attendra
      // deux fois plus longtemps avant de la retenter (2 s, 4 s, 8 s… 30 s au plus)
      this._retryDelay = this._clock - this._lastRecoverAt < 3 ? Math.min(30, this._retryDelay * 2) : 2;
      this.loadDivisor++;
      this._missRate = 0;
      this._okTime = 0;
      this._updateDivisor();
      return;
    }
    // Remontée : notre calcul tient dans le budget de la cadence supérieure (avec marge).
    // Une image manquée de temps en temps n'empêche pas l'essai (la version précédente
    // exigeait 3 s sans aucun raté et pouvait rester bloquée en bas) ; si la cadence
    // supérieure échoue, le délai double.
    const base = divisorForCap(this.refreshHz, this.capFps());
    const upperBudget = this.vsyncMs * Math.max(base, this.divisor - base);
    if (this.loadDivisor > 1 && this._workAvg < upperBudget * 0.6 && this._missRate < 0.15) {
      this._okTime += dt;
      if (this._okTime > this._retryDelay) {
        this.loadDivisor--;
        this._okTime = 0;
        this._missRate = 0;
        this._missLong = 0;
        this._lastRecoverAt = this._clock;
        this._updateDivisor();
      }
    } else if (this._workAvg >= upperBudget * 0.6) {
      this._okTime = 0;
    }
  }
}
