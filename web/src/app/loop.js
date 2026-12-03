// Boucle principale — VERSION DE DÉPART, fidèle à Godot :
//  - logique à pas fixe 60 Hz (physics_ticks_per_second = 60) avec accumulateur ;
//    au plus 4 pas par image (max_physics_steps_per_frame = 4), le retard au-delà est oublié ;
//  - le ralenti (Engine.time_scale -> match.timeScale) s'applique au temps logique et au
//    temps « de jeu » des vues (process delta de Godot), pas à la caméra ;
//  - rendu à chaque requestAnimationFrame, avec interpolation (alpha = fraction du pas en cours,
//    get_physics_interpolation_fraction de Godot) ;
//  - cadence d'images confiée au régulateur FramePacer (pacer.js) : une image tous les N
//    rafraîchissements de l'écran (toute la fréquence sur ordinateur, <= 60 réguliers sur
//    téléphone, <= 30 en économie). CORRECTION n°1 : la version de départ appliquait une limite
//    FIXE de 60 i/s sur l'horloge, qui donne 48 i/s hachées à 144 Hz et 37,5 à 75 Hz.
//
// Le module ne connaît ni Three.js ni le jeu : main.js branche ses rappels.
import { Profiler } from '../perf/profiler.js';
import { FramePacer } from './pacer.js';

/** Durée d'un pas logique (s). */
export const STEP = 1 / 60;
/** Nombre maximal de pas logiques par image (max_physics_steps_per_frame). */
export const MAX_STEPS = 4;

export class GameLoop {
  /**
   * @param {object} hooks
   * @param {() => void} hooks.tick un pas logique (1/60 s) ; chronométré dans « logic »
   * @param {(dt:number, realDt:number, alpha:number) => void} hooks.frame une image :
   *   dt = temps de jeu (ralenti appliqué, 0 en pause), realDt = temps réel, alpha = interpolation
   * @param {() => number} [hooks.timeScale] facteur de ralenti courant (1 par défaut)
   * @param {() => boolean} [hooks.ticking] faux = pas de logique (menus, pause)
   * @param {(workMs:number, realDt:number) => void} [hooks.afterFrame] coût de l'image rendue
   * @param {{mobile?: boolean, mode?: 'max'|'auto'|'eco'}} [opts] réglages du régulateur
   */
  constructor(hooks, opts = {}) {
    this.hooks = hooks;
    /** Régulateur de cadence calé sur la fréquence de l'écran. */
    this.pacer = new FramePacer({ mode: opts.mode || 'auto', mobile: !!opts.mobile });
    /** Pause du jeu (get_tree().paused) : plus de logique ni de temps de jeu, le rendu continue. */
    this.paused = false;
    /** Images présentées et pas logiques exécutés depuis le démarrage (tests, banc). */
    this.frames = 0;
    this.ticks = 0;
    this._acc = 0;
    this._last = -1;
    this.lastWorkMs = 0;
    this._raf = 0;
    this._running = false;
    this._onFrame = (now) => this._frame(now);
  }

  start() {
    if (this._running) return;
    this._running = true;
    this._last = -1;
    this._raf = requestAnimationFrame(this._onFrame);
  }

  stop() {
    this._running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  /** Mode économie (<= 30 i/s réguliers) ou cadence automatique. */
  setEco(eco) {
    const mode = eco ? 'eco' : 'auto';
    if (this.pacer.mode !== mode) this.pacer.setMode(mode);
  }

  /** Cadence visée (i/s) et durée d'image visée (ms), pour la qualité automatique. */
  get targetFps() { return this.pacer.targetFps; }
  get targetMs() { return this.pacer.targetMs; }

  /** Oublie le temps logique en retard (nouveau combat, retour de pause). */
  resetAccumulator() {
    this._acc = 0;
  }

  _frame(now) {
    if (!this._running) return;
    this._raf = requestAnimationFrame(this._onFrame);
    // rendre à ce rafraîchissement ? (diviseur régulier de la fréquence de l'écran)
    if (!this.pacer.shouldRender(now)) return;
    const work0 = performance.now();
    Profiler.frameStart(now);
    // temps réel borné (retour d'arrière-plan) ; les pas logiques restent limités à MAX_STEPS
    const realDt = this._last < 0 ? STEP : Math.min(0.25, (now - this._last) / 1000);
    this._last = now;
    const h = this.hooks;
    const ticking = !this.paused && (!h.ticking || h.ticking());
    let dt = 0;
    if (!this.paused) {
      const scale = h.timeScale ? h.timeScale() : 1;
      dt = realDt * scale;
      if (ticking) {
        this._acc += dt;
        let steps = 0;
        while (this._acc >= STEP && steps < MAX_STEPS) {
          this._acc -= STEP;
          steps++;
          const t0 = Profiler.t();
          h.tick();
          Profiler.add('logic', t0);
          this.ticks++;
          // le combat a pu se terminer ou passer en pause pendant le pas
          if (this.paused || (h.ticking && !h.ticking())) break;
        }
        // retard au-delà de MAX_STEPS : oublié (comme Godot)
        if (this._acc >= STEP) this._acc = this._acc % STEP;
      } else {
        this._acc = 0;
      }
    }
    const alpha = ticking ? Math.min(1, this._acc / STEP) : 1;
    h.frame(dt, realDt, alpha);
    this.frames++;
    const end = performance.now();
    Profiler.frameEnd(end);
    // coût JavaScript de l'image -> le régulateur ajuste la cadence si l'appareil ne suit pas
    this.lastWorkMs = end - work0;
    this.pacer.reportFrame(this.lastWorkMs, realDt);
    if (h.afterFrame) h.afterFrame(this.lastWorkMs, realDt);
  }
}
