// Boucle principale — VERSION DE DÉPART, fidèle à Godot :
//  - logique à pas fixe 60 Hz (physics_ticks_per_second = 60) avec accumulateur ;
//    au plus 4 pas par image (max_physics_steps_per_frame = 4), le retard au-delà est oublié ;
//  - le ralenti (Engine.time_scale -> match.timeScale) s'applique au temps logique et au
//    temps « de jeu » des vues (process delta de Godot), pas à la caméra ;
//  - rendu à chaque requestAnimationFrame, avec interpolation (alpha = fraction du pas en cours,
//    get_physics_interpolation_fraction de Godot) ;
//  - limite FIXE d'images par seconde (Engine.max_fps = 60, 30 en mode économie).
//
// Le module ne connaît ni Three.js ni le jeu : main.js branche ses rappels.
import { Profiler } from '../perf/profiler.js';

/** Durée d'un pas logique (s). */
export const STEP = 1 / 60;
/** Nombre maximal de pas logiques par image (max_physics_steps_per_frame). */
export const MAX_STEPS = 4;
/** Tolérance (ms) sur l'horodatage de requestAnimationFrame pour la limite d'images. */
const CAP_SLACK_MS = 1.5;

export class GameLoop {
  /**
   * @param {object} hooks
   * @param {() => void} hooks.tick un pas logique (1/60 s) ; chronométré dans « logic »
   * @param {(dt:number, realDt:number, alpha:number) => void} hooks.frame une image :
   *   dt = temps de jeu (ralenti appliqué, 0 en pause), realDt = temps réel, alpha = interpolation
   * @param {() => number} [hooks.timeScale] facteur de ralenti courant (1 par défaut)
   * @param {() => boolean} [hooks.ticking] faux = pas de logique (menus, pause)
   */
  constructor(hooks) {
    this.hooks = hooks;
    /** Limite d'images par seconde (0 = aucune). */
    this.maxFps = 60;
    /** Pause du jeu (get_tree().paused) : plus de logique ni de temps de jeu, le rendu continue. */
    this.paused = false;
    /** Images présentées et pas logiques exécutés depuis le démarrage (tests, banc). */
    this.frames = 0;
    this.ticks = 0;
    this._acc = 0;
    this._last = -1;
    this._next = 0;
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

  /** Oublie le temps logique en retard (nouveau combat, retour de pause). */
  resetAccumulator() {
    this._acc = 0;
  }

  _frame(now) {
    if (!this._running) return;
    this._raf = requestAnimationFrame(this._onFrame);
    // limite fixe (Engine.max_fps) : on saute les rafraîchissements trop rapprochés
    if (this.maxFps > 0) {
      const interval = 1000 / this.maxFps;
      if (this._last >= 0 && now + CAP_SLACK_MS < this._next) return;
      this._next = (this._last >= 0 ? this._next : now) + interval;
      // très en retard (onglet en arrière-plan, gros à-coup) : on repart de maintenant
      if (this._next < now - interval) this._next = now + interval;
    }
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
    Profiler.frameEnd(performance.now());
  }
}
