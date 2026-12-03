// Entrée du joueur : fusionne clavier, manette (Gamepad API) et commandes tactiles, puis
// convertit le joystick (repère écran) en direction monde via la caméra.
// Port de scripts/ui/player_input.gd + table des commandes de settings.gd (_setup_input_map).
//
// Clavier : codes PHYSIQUES (KeyboardEvent.code), donc ZQSD sur AZERTY = WASD sur QWERTY.
// « Just pressed » : les appuis sont mémorisés entre deux ticks logiques et consommés par
// next() (un tick = une commande), comme Input.is_action_just_pressed dans _physics_process.
// Échap / Start -> événement 'pause' ; F3 -> bascule Settings.showHitboxes + 'debug_hitbox'.
import { Emitter } from '../core/events.js';
import { FighterCmd } from '../logic/fighter.js';
import { Settings } from '../app/settings.js';

/** Actions à front montant transmises au combattant. */
export const ACTIONS = Object.freeze(['punch', 'kick', 'grab', 'dodge', 'jump', 'power', 'ultimate']);

/** Clavier : action -> codes physiques (settings.gd). */
export const KEYS = Object.freeze({
  move_left: ['KeyA', 'ArrowLeft'], move_right: ['KeyD', 'ArrowRight'],
  move_up: ['KeyW', 'ArrowUp'], move_down: ['KeyS', 'ArrowDown'],
  punch: ['KeyJ'], kick: ['KeyK'], grab: ['KeyL'], block: ['KeyI', 'ShiftLeft', 'ShiftRight'],
  dodge: ['KeyU'], jump: ['Space'], power: ['KeyO'], ultimate: ['KeyP'],
  pause: ['Escape'], debug_hitbox: ['F3'],
});

/**
 * Manette (disposition « standard » de la Gamepad API) : action -> boutons.
 * Godot : X poing, Y pied, B prise, RB garde, LB esquive, A saut, Start pause, croix.
 */
export const PAD_BUTTONS = Object.freeze({
  punch: [2], kick: [3], grab: [1], block: [5], dodge: [4], jump: [0], pause: [9],
  move_up: [12], move_down: [13], move_left: [14], move_right: [15],
});
/** Gâchettes : RT (7) -> mystique, LT (6) -> transfo/ultime (axes de Godot). */
const PAD_TRIGGERS = Object.freeze({ power: 7, ultimate: 6 });

/** Zone morte des actions (InputMap.add_action(action, 0.25)). */
const DEADZONE = 0.25;

const IS_ACTION = new Set(ACTIONS);
const CODE_TO_ACTION = new Map();
for (const [action, codes] of Object.entries(KEYS)) for (const c of codes) CODE_TO_ACTION.set(c, action);

/** Cibles de saisie où le clavier ne doit pas être intercepté. */
function isTextField(t) {
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
}

export class PlayerInput {
  /**
   * @param {{camera?: object, touch?: import('./touch.js').TouchControls, target?: EventTarget}} [opts]
   */
  constructor(opts = {}) {
    /** FightCamera (screenRight/screenForward) ; sans caméra, pas de déplacement (comme Godot). */
    this.camera = opts.camera ?? null;
    /** @type {import('./touch.js').TouchControls|null} */
    this.touch = opts.touch ?? null;
    /** Désactivé : les touches ne sont plus interceptées (menus). */
    this.enabled = true;
    /** 'pause', 'debug_hitbox' */
    this.events = new Emitter();

    this._cmd = new FighterCmd();
    /** actions tenues au clavier */
    this._keyHeld = Object.create(null);
    /** appuis (fronts montants) en attente du prochain tick */
    this._pending = new Set();
    /** état précédent des boutons de manette, par manette */
    this._padPrev = [];
    this._padHeld = Object.create(null);
    this._padAxes = { x: 0, y: 0 };
    this._right = undefined;
    this._fwd = undefined;

    this._target = opts.target ?? (typeof window !== 'undefined' ? window : null);
    this._onKeyDown = (e) => this._keyDown(e);
    this._onKeyUp = (e) => this._keyUp(e);
    this._onBlur = () => this.reset();
    if (this._target) {
      this._target.addEventListener('keydown', this._onKeyDown);
      this._target.addEventListener('keyup', this._onKeyUp);
      this._target.addEventListener('blur', this._onBlur);
    }
  }

  // -------------------------------------------------------------- clavier
  _keyDown(e) {
    const action = CODE_TO_ACTION.get(e.code);
    if (!action || isTextField(e.target)) return;
    if (action === 'pause') {
      if (!e.repeat) this.events.emit('pause');
      return;
    }
    if (action === 'debug_hitbox') {
      if (!e.repeat) {
        Settings.showHitboxes = !Settings.showHitboxes;
        this.events.emit('debug_hitbox', Settings.showHitboxes);
      }
      e.preventDefault();
      return;
    }
    if (!this.enabled) return;
    // évite le défilement de la page (Espace, flèches) et l'activation des boutons
    e.preventDefault();
    if (!e.repeat && !this._keyHeld[action] && IS_ACTION.has(action)) this._pending.add(action);
    this._keyHeld[action] = true;
  }

  _keyUp(e) {
    const action = CODE_TO_ACTION.get(e.code);
    if (action) this._keyHeld[action] = false;
  }

  /** Relâche tout et oublie les appuis en attente (perte de focus, reprise après pause). */
  reset() {
    for (const k in this._keyHeld) this._keyHeld[k] = false;
    for (const k in this._padHeld) this._padHeld[k] = false;
    this._pending.clear();
    if (this.touch) {
      const p = this.touch.consumePresses();
      p.length = 0;
    }
  }

  // -------------------------------------------------------------- manette
  /**
   * Lit les manettes et enregistre les fronts montants. Appelé par next() ; la boucle
   * peut aussi l'appeler à chaque image hors combat (Start pour reprendre la pause).
   */
  pollGamepad() {
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    if (!nav || !nav.getGamepads) return;
    const pads = nav.getGamepads();
    const held = this._padHeld;
    for (const k in held) held[k] = false;
    this._padAxes.x = 0; this._padAxes.y = 0;
    for (let pi = 0; pi < pads.length; pi++) {
      const gp = pads[pi];
      if (!gp || !gp.connected) continue;
      let prev = this._padPrev[pi];
      if (!prev) prev = this._padPrev[pi] = Object.create(null);
      for (const action in PAD_BUTTONS) {
        let on = false;
        for (const bi of PAD_BUTTONS[action]) {
          const b = gp.buttons[bi];
          if (b && (b.pressed || b.value > DEADZONE)) on = true;
        }
        this._padEdge(action, on, prev);
      }
      for (const action in PAD_TRIGGERS) {
        const b = gp.buttons[PAD_TRIGGERS[action]];
        this._padEdge(action, !!b && b.value > DEADZONE, prev);
      }
      // stick gauche : on garde la manette la plus inclinée
      const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
      if (ax * ax + ay * ay > this._padAxes.x * this._padAxes.x + this._padAxes.y * this._padAxes.y) {
        this._padAxes.x = ax; this._padAxes.y = ay;
      }
    }
  }

  _padEdge(action, on, prev) {
    if (on) this._padHeld[action] = true;
    if (on && !prev[action]) {
      if (action === 'pause') this.events.emit('pause');
      else if (this.enabled && IS_ACTION.has(action)) this._pending.add(action);
    }
    prev[action] = on;
  }

  // -------------------------------------------------------------- commande
  /** Force brute d'une action de déplacement (get_action_raw_strength : max des sources). */
  _strength(action) {
    let s = (this._keyHeld[action] || this._padHeld[action]) ? 1 : 0;
    const a = this._padAxes;
    let ax = 0;
    switch (action) {
      case 'move_left': ax = -a.x; break;
      case 'move_right': ax = a.x; break;
      case 'move_up': ax = -a.y; break;
      case 'move_down': ax = a.y; break;
    }
    return ax > s ? ax : s;
  }

  /** Commande du prochain tick logique (FighterCmd réutilisée). */
  next() {
    this.pollGamepad();
    const cmd = this._cmd;
    cmd.clear();
    // Input.get_vector(left, right, up, down, 0.25) : zone morte circulaire puis remise à l'échelle
    let vx = this._strength('move_right') - this._strength('move_left');
    let vy = this._strength('move_down') - this._strength('move_up');
    let len = Math.sqrt(vx * vx + vy * vy);
    if (len <= DEADZONE) { vx = 0; vy = 0; len = 0; } else if (len > 1.0) { vx /= len; vy /= len; len = 1; } else {
      const k = ((len - DEADZONE) / (1.0 - DEADZONE)) / len;
      vx *= k; vy *= k; len *= k;
    }
    const t = this.touch;
    if (t && t.visible) {
      const j = t.joyVector;
      if (Math.sqrt(j.x * j.x + j.y * j.y) > len) { vx = j.x; vy = j.y; }
    }
    if (this.camera) {
      // repère écran -> monde : droite de l'écran et « vers le fond » projetés au sol
      this._right = this.camera.screenRight(this._right);
      this._fwd = this.camera.screenForward(this._fwd);
      let dx = this._right.x * vx - this._fwd.x * vy;
      let dz = this._right.z * vx - this._fwd.z * vy;
      const l = Math.sqrt(dx * dx + dz * dz);
      if (l > 1.0) { dx /= l; dz /= l; }
      cmd.dir.set(dx, 0, dz);
    }
    cmd.block = !!(this._keyHeld.block || this._padHeld.block || (t && t.visible && t.isHeld('block')));
    if (this.enabled) for (const a of this._pending) cmd.press(a);
    this._pending.clear();
    if (t) {
      const presses = t.consumePresses();
      for (let i = 0; i < presses.length; i++) cmd.press(presses[i]);
    }
    return cmd;
  }

  /**
   * « Passer la présentation » (match.gd, phase INTRO) : POING au clavier ou à la manette,
   * ou n'importe quel bouton tactile. Comme les fronts « just pressed » de Godot qui ne
   * valent que pour leur image, les appuis en attente sont oubliés : ils ne doivent pas
   * se déclencher au début du combat.
   */
  consumeSkip() {
    this.pollGamepad();
    let skip = this.enabled && this._pending.has('punch');
    this._pending.clear();
    if (this.touch) {
      const presses = this.touch.consumePresses();
      if (presses.length > 0) skip = true;
    }
    return skip;
  }

  dispose() {
    if (this._target) {
      this._target.removeEventListener('keydown', this._onKeyDown);
      this._target.removeEventListener('keyup', this._onKeyUp);
      this._target.removeEventListener('blur', this._onBlur);
    }
  }
}
