// Commandes tactiles multi-touch : joystick flottant + 8 boutons.
// Port de scripts/ui/touch_controls.gd + shaders/touch_pad.gdshader.
//
// Rendu : un seul <canvas> 2D plein écran (équivalent du ColorRect + shader : un « draw call »),
// redessiné à chaque update(). Entrées : Pointer Events (un pointerId = un doigt), écoutés en
// phase de capture sur le conteneur ; seuls les appuis sur un bouton ou dans la zone du
// joystick sont consommés, le reste (bouton pause du HUD…) passe à travers.
// Les positions sont en pixels virtuels (voir UiLayer dans hud.js).
import { Settings } from '../app/settings.js';
import { Profiler } from '../perf/profiler.js';
import { uiMetrics } from './hud.js';

/** id, libellé, position relative au coin bas-droit, rayon, couleur (touch_controls.gd). */
export const BUTTONS = Object.freeze([
  { id: 'punch', label: 'POING', x: -245, y: -105, r: 56, color: [0.95, 0.3, 0.2] },
  { id: 'kick', label: 'PIED', x: -112, y: -175, r: 56, color: [0.98, 0.75, 0.15] },
  { id: 'grab', label: 'PRISE', x: -262, y: -245, r: 50, color: [0.3, 0.8, 0.4] },
  { id: 'jump', label: 'SAUT', x: -118, y: -315, r: 44, color: [0.55, 0.6, 0.7] },
  { id: 'block', label: 'GARDE', x: -382, y: -110, r: 48, color: [0.25, 0.55, 0.95] },
  { id: 'dodge', label: 'ESQUIVE', x: -395, y: -240, r: 44, color: [0.6, 0.45, 0.9] },
  { id: 'power', label: 'MYSTIQUE', x: -258, y: -385, r: 46, color: [0.75, 0.35, 1.0] },
  { id: 'ultimate', label: 'TRANSFO', x: -108, y: -455, r: 52, color: [1.0, 0.55, 0.1] },
]);

const JOY_RADIUS = 95.0;
const TAU = Math.PI * 2;

const c255 = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255);
function rgba(c, a) {
  return `rgba(${c255(c[0])},${c255(c[1])},${c255(c[2])},${Math.max(0, Math.min(1, a))})`;
}

export class TouchControls {
  /**
   * @param {HTMLElement} root conteneur plein écran (reçoit les événements de pointeur)
   * @param {{fighter?: import('../logic/fighter.js').Fighter}} [opts]
   */
  constructor(root, opts = {}) {
    this.root = root;
    /** Combattant du joueur (états des boutons : indisponible, recharge, ULTIME). */
    this.fighter = opts.fighter ?? null;
    /** Vecteur du joystick dans le repère écran (x droite, y bas), longueur <= 1. */
    this.joyVector = { x: 0, y: 0 };
    this._joyTouch = -1;
    this._joyCenter = { x: 0, y: 0 };
    this._joyKnob = { x: 0, y: 0 };
    /** pointerId -> id du bouton tenu */
    this._touches = new Map();
    /** id -> tenu */
    this._held = Object.create(null);
    // deux tableaux alternés : consumePresses() ne crée aucun objet
    this._presses = [];
    this._spare = [];
    this._visible = true;
    this._p = { x: 0, y: 0 };
    this._m = uiMetrics(1280, 720);

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'c243-touch';
    root.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this._dpr = 1;

    this._onDown = (e) => this._pointerDown(e);
    this._onMove = (e) => this._pointerMove(e);
    this._onUp = (e) => this._pointerUp(e);
    this._onResize = () => this._resize();
    root.addEventListener('pointerdown', this._onDown, true);
    root.addEventListener('pointermove', this._onMove, true);
    root.addEventListener('pointerup', this._onUp, true);
    root.addEventListener('pointercancel', this._onUp, true);
    window.addEventListener('resize', this._onResize);
    this._resize();
    const c = this._defaultJoyCenter();
    this._joyCenter.x = this._joyKnob.x = c.x;
    this._joyCenter.y = this._joyKnob.y = c.y;
  }

  // -------------------------------------------------------------- API
  get visible() { return this._visible; }
  set visible(v) {
    this._visible = v;
    this.canvas.style.display = v ? '' : 'none';
    if (!v) this.reset();
  }

  isHeld(id) {
    return this._held[id] === true;
  }

  /**
   * Actions pressées depuis le dernier appel. Le tableau renvoyé est réutilisé :
   * à parcourir immédiatement, sans le conserver.
   */
  consumePresses() {
    const out = this._presses;
    this._presses = this._spare;
    this._presses.length = 0;
    this._spare = out;
    return out;
  }

  /** Relâche tout (pause, perte de focus). */
  reset() {
    this._touches.clear();
    for (const k in this._held) this._held[k] = false;
    this._presses.length = 0;
    this._joyTouch = -1;
    this.joyVector.x = 0; this.joyVector.y = 0;
  }

  // -------------------------------------------------------------- géométrie
  _resize() {
    const w = this.root.clientWidth || window.innerWidth;
    const h = this.root.clientHeight || window.innerHeight;
    this._m = uiMetrics(w, h);
    this._dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(w * this._dpr);
    this.canvas.height = Math.round(h * this._dpr);
  }

  /**
   * Échelle des commandes. Godot : touch_scale x clamp(hauteur / 720, 0.75, 1.6).
   * On prend le plus petit côté virtuel, identique en paysage, et qui garde les boutons
   * dans l'écran en portrait (où la hauteur virtuelle dépasse largement 720).
   */
  _scale() {
    const m = this._m;
    return Settings.touchScale * Math.min(Math.max(Math.min(m.vw, m.vh) / 720.0, 0.75), 1.6);
  }

  _defaultJoyCenter() {
    return { x: 190, y: this._m.vh - 175 };
  }

  _btnX(b) { return this._m.vw + b.x * this._scale(); }
  _btnY(b) { return this._m.vh + b.y * this._scale(); }

  _buttonAt(px, py) {
    let best = '';
    let bestD = 1e9;
    const sc = this._scale();
    for (const b of BUTTONS) {
      const dx = px - this._btnX(b), dy = py - this._btnY(b);
      const d = Math.sqrt(dx * dx + dy * dy);
      const r = b.r * sc * 1.25;
      if (d < r && d < bestD) { best = b.id; bestD = d; }
    }
    return best;
  }

  _toVirtual(e) {
    const r = this.root.getBoundingClientRect();
    this._p.x = (e.clientX - r.left) / this._m.s;
    this._p.y = (e.clientY - r.top) / this._m.s;
    return this._p;
  }

  _press(id) {
    this._held[id] = true;
    if (id !== 'block') this._presses.push(id);
  }

  // -------------------------------------------------------------- événements
  _pointerDown(e) {
    if (!this._visible) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const p = this._toVirtual(e);
    const id = this._buttonAt(p.x, p.y);
    if (id !== '') {
      this._touches.set(e.pointerId, id);
      this._press(id);
      Settings.vibrate(12);
      this._claim(e);
    } else if (this._joyTouch < 0 && p.x < this._m.vw * 0.45 && p.y > this._m.vh * 0.25) {
      this._joyTouch = e.pointerId;
      this._joyCenter.x = this._joyKnob.x = p.x;
      this._joyCenter.y = this._joyKnob.y = p.y;
      this.joyVector.x = 0; this.joyVector.y = 0;
      this._claim(e);
    }
  }

  _pointerMove(e) {
    if (!this._visible) return;
    if (e.pointerId === this._joyTouch) {
      const p = this._toVirtual(e);
      const r = JOY_RADIUS * this._scale();
      let ox = p.x - this._joyCenter.x, oy = p.y - this._joyCenter.y;
      const l = Math.sqrt(ox * ox + oy * oy);
      if (l > r) {
        // le joystick suit le doigt (confort sur petits écrans)
        const k = (l - r) / l;
        this._joyCenter.x += ox * k;
        this._joyCenter.y += oy * k;
        ox *= r / l; oy *= r / l;
      }
      this._joyKnob.x = this._joyCenter.x + ox;
      this._joyKnob.y = this._joyCenter.y + oy;
      const vx = ox / r, vy = oy / r;
      if (Math.sqrt(vx * vx + vy * vy) > 0.18) { this.joyVector.x = vx; this.joyVector.y = vy; } else { this.joyVector.x = 0; this.joyVector.y = 0; }
      e.preventDefault();
    } else if (this._touches.has(e.pointerId)) {
      // glisser d'un bouton à l'autre (enchaînements rapides)
      const p = this._toVirtual(e);
      const id = this._buttonAt(p.x, p.y);
      const cur = this._touches.get(e.pointerId);
      if (id !== '' && id !== cur) {
        this._held[cur] = false;
        this._touches.set(e.pointerId, id);
        this._press(id);
      }
      e.preventDefault();
    }
  }

  _pointerUp(e) {
    if (e.pointerId === this._joyTouch) {
      this._joyTouch = -1;
      this.joyVector.x = 0; this.joyVector.y = 0;
      const c = this._defaultJoyCenter();
      this._joyCenter.x = this._joyKnob.x = c.x;
      this._joyCenter.y = this._joyKnob.y = c.y;
    } else if (this._touches.has(e.pointerId)) {
      this._held[this._touches.get(e.pointerId)] = false;
      this._touches.delete(e.pointerId);
    }
  }

  /** Consomme l'événement (set_input_as_handled) et garde le suivi du doigt. */
  _claim(e) {
    e.preventDefault();
    e.stopPropagation();
    // les pointermove continuent d'arriver même si le doigt sort du conteneur
    try { this.root.setPointerCapture(e.pointerId); } catch { /* pointeur déjà relâché */ }
  }

  // -------------------------------------------------------------- rendu
  /** Redessine les commandes (à appeler à chaque image). */
  update() {
    if (!this._visible) return;
    const t0 = Profiler.t();
    this._draw();
    Profiler.add('ui', t0);
  }

  _draw() {
    const ctx = this.ctx;
    const k = this._m.s * this._dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const a = Settings.touchOpacity;
    const sc = this._scale();
    if (this._joyTouch < 0) {
      const c = this._defaultJoyCenter();
      this._joyCenter.x = this._joyKnob.x = c.x;
      this._joyCenter.y = this._joyKnob.y = c.y;
    }
    const r = JOY_RADIUS * sc;
    ctx.globalAlpha = a;
    // joystick : socle puis manette
    this._disc(this._joyCenter.x, this._joyCenter.y, r, 0, [0.1, 0.1, 0.12], 0.8, 3, 0, 0);
    this._disc(this._joyKnob.x, this._joyKnob.y, r * 0.42, 1, [1, 1, 1], 0.8, 2.5, 0, 0);
    const ft = this.fighter;
    const now = performance.now();
    for (const b of BUTTONS) {
      const id = b.id;
      const px = this._btnX(b), py = this._btnY(b);
      const rr = b.r * sc;
      let label = b.label;
      let avail = true;
      let cd = 0.0;
      let pulse = 0.0;
      if (ft) {
        if (id === 'power') {
          const pw = ft.data.power;
          avail = pw != null && ft.energy >= pw.energyCost && ft.powerCd === 0;
          cd = pw ? ft.powerCd / Math.max(1, pw.cooldown) : 0;
        } else if (id === 'ultimate') {
          label = ft.transformed ? 'ULTIME' : 'TRANSFO';
          avail = ft.transformed || ft.energy >= 100.0;
          if (avail) pulse = 0.5 + 0.5 * Math.sin(now * 0.008);
        } else if (id === 'dodge') {
          avail = !ft.exhausted;
        }
      }
      const state = this.isHeld(id) ? 1 : (avail ? 0 : 2);
      this._disc(px, py, rr, state, b.color, 1, state === 1 ? 5 : 3, cd, pulse);
      // libellé
      // portrait (absent de Godot) : la place manque pour agrandir les boutons, mais les
      // libellés de 15-18 px virtuels y tomberaient à ~8 px réels : on les grossit un peu
      const base = this._m.portrait ? (label.length > 5 ? 19 : 22) : (label.length > 5 ? 15 : 18);
      const fs = Math.trunc(base * sc);
      ctx.globalAlpha = a * (avail ? 1.0 : 0.5);
      ctx.font = `600 ${fs}px "Open Sans", "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.strokeText(label, px, py);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, px, py);
      ctx.globalAlpha = a;
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Un disque du shader touch_pad : remplissage, anneau blanc, secteur de recharge,
   * halo pulsant. state : 0 normal, 1 appuyé, 2 indisponible.
   */
  _disc(x, y, r, state, col, colA, th, cd, pulse) {
    const ctx = this.ctx;
    const fillA = (state === 1 ? 0.8 : 0.5) * (state === 2 ? 0.45 : 1.0) * colA;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fillStyle = rgba(col, fillA);
    ctx.fill();
    // recharge : secteur sombre depuis le haut, sens horaire
    if (cd > 0.0) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, y, Math.max(0, r - 2), -Math.PI / 2, -Math.PI / 2 + TAU * Math.min(1, cd));
      ctx.closePath();
      ctx.fillStyle = 'rgba(0,0,0,0.7)';   // mix(c, noir, 0.7) du shader
      ctx.fill();
    }
    // anneau blanc intérieur (épaisseur th)
    const ringA = state === 2 ? 0.25 : 0.8;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0, r - th * 0.5), 0, TAU);
    ctx.lineWidth = th;
    ctx.strokeStyle = `rgba(255,255,255,${ringA})`;
    ctx.stroke();
    // halo pulsant (ultime disponible)
    if (pulse > 0.0) {
      ctx.beginPath();
      ctx.arc(x, y, r + 6, 0, TAU);
      ctx.lineWidth = 4;
      ctx.strokeStyle = rgba(col, pulse);
      ctx.stroke();
    }
  }

  dispose() {
    const root = this.root;
    root.removeEventListener('pointerdown', this._onDown, true);
    root.removeEventListener('pointermove', this._onMove, true);
    root.removeEventListener('pointerup', this._onUp, true);
    root.removeEventListener('pointercancel', this._onUp, true);
    window.removeEventListener('resize', this._onResize);
    this.canvas.remove();
  }
}
