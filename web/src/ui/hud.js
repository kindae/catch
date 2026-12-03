// HUD : barres de vie (avec traînée de dégâts), endurance, énergie mystique segmentée,
// chrono, manches, compteur de combo, annonces, messages latéraux, données d'entraînement,
// bouton pause et compteur FPS. Port de scripts/ui/hud.gd + shaders/hud_bars.gdshader.
//
// Rendu en DOM : les éléments sont créés une fois, placés à chaque redimensionnement, et
// update() ne touche que ce qui change (transform: scaleX des jauges, textes modifiés).
//
// Coordonnées « virtuelles » : comme Godot (stretch canvas_items + expand, base 1280 x 720),
// toute l'interface est dessinée dans un repère virtuel puis mise à l'échelle (UiLayer).
// En portrait, la base devient 720 x 1280 (Godot verrouille le paysage ; le web ne peut pas).
import { Settings, QUALITY_NAMES } from '../app/settings.js';
import { Profiler } from '../perf/profiler.js';

// ------------------------------------------------------------------ repère virtuel
/**
 * Échelle et taille virtuelle pour une fenêtre CSS w x h.
 * Paysage : base 1280 x 720 ; portrait : base 720 x 1280 ; l'autre dimension s'étend.
 */
export function uiMetrics(w, h) {
  const portrait = h > w;
  const bw = portrait ? 720 : 1280;
  const bh = portrait ? 1280 : 720;
  const s = Math.max(1e-3, Math.min(w / bw, h / bh));
  return { s, vw: w / s, vh: h / s, portrait };
}

/**
 * Calque d'interface à l'échelle : un <div> de taille virtuelle (vw x vh) agrandi par
 * transform: scale(s). Les enfants se placent en pixels virtuels, comme dans Godot.
 */
export class UiLayer {
  /**
   * @param {HTMLElement} root conteneur plein écran
   * @param {string} [className]
   */
  constructor(root, className = '') {
    this.root = root;
    this.el = document.createElement('div');
    this.el.className = `c243-layer ${className}`.trim();
    root.appendChild(this.el);
    this.s = 1; this.vw = 1280; this.vh = 720; this.portrait = false;
    /** @type {((layer: UiLayer) => void)|null} */
    this.onResize = null;
    this._onWinResize = () => this.resize();
    window.addEventListener('resize', this._onWinResize);
    this.resize();
  }

  resize() {
    const w = this.root.clientWidth || window.innerWidth;
    const h = this.root.clientHeight || window.innerHeight;
    const m = uiMetrics(w, h);
    this.s = m.s; this.vw = m.vw; this.vh = m.vh; this.portrait = m.portrait;
    const st = this.el.style;
    st.width = `${m.vw}px`;
    st.height = `${m.vh}px`;
    st.transform = `scale(${m.s})`;
    this.el.classList.toggle('portrait', m.portrait);
    if (this.onResize) this.onResize(this);
  }

  /** Coordonnées virtuelles d'un point client (événements de pointeur). */
  toVirtual(clientX, clientY, out) {
    const r = this.root.getBoundingClientRect();
    out.x = (clientX - r.left) / this.s;
    out.y = (clientY - r.top) / this.s;
    return out;
  }

  dispose() {
    window.removeEventListener('resize', this._onWinResize);
    this.el.remove();
  }
}

// ------------------------------------------------------------------ couleurs (hud.gd)
const C_HP = [0.98, 0.82, 0.15];
const C_HP_LOW = [0.95, 0.2, 0.15];
const C_GHOST = [0.85, 0.1, 0.1];
const C_STAM = [0.3, 0.9, 0.45];
const C_STAM_OUT = [0.6, 0.6, 0.6];
const C_EN = [0.7, 0.35, 1.0];
const C_WON = [1, 0.85, 0.2];
const C_NOT_WON = [0.15, 0.15, 0.2];

const to255 = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255);
/** Couleur [r,g,b] (0..1) -> chaîne CSS. */
export function cssColor(c, a = 1) {
  return a >= 1 ? `rgb(${to255(c[0])},${to255(c[1])},${to255(c[2])})`
    : `rgba(${to255(c[0])},${to255(c[1])},${to255(c[2])},${a})`;
}
// Chaînes CSS des couleurs CONSTANTES, calculées une fois (CORRECTION n°6 : le HUD
// reconstruisait ~8 chaînes « rgb(…) » par image, mesuré au profileur de tas).
const _cssCache = new WeakMap();
const _cssLightCache = new WeakMap();
/** cssColor mis en cache (le tableau ne doit pas changer de contenu). */
function cssConst(c) {
  let s = _cssCache.get(c);
  if (s === undefined) { s = cssColor(c); _cssCache.set(c, s); }
  return s;
}
/** cssColor(lightened(c, 0.3)) mis en cache. */
function cssLight(c) {
  let s = _cssLightCache.get(c);
  if (s === undefined) { s = cssColor(lightened(c, 0.3)); _cssLightCache.set(c, s); }
  return s;
}
/** Color.lightened de Godot. */
export function lightened(c, k) {
  return [c[0] + (1 - c[0]) * k, c[1] + (1 - c[1]) * k, c[2] + (1 - c[2]) * k];
}
function mixColor(a, b, t, out) {
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
  return out;
}

function div(cls, parent) {
  const d = document.createElement('div');
  if (cls) d.className = cls;
  if (parent) parent.appendChild(d);
  return d;
}

// ------------------------------------------------------------------ jauge
/** Jauge (équivalent d'une entrée du shader hud_bars) : fond, traînée, valeur, segments. */
class Bar {
  constructor(parent, rtl, segments = 0) {
    this.el = div('hud-bar', parent);
    this.ghost = div('hud-bar-ghost', this.el);
    this.fill = div('hud-bar-fill', this.el);
    if (segments > 0) {
      const seg = div('hud-bar-seg', this.el);
      seg.style.backgroundSize = `${100 / segments}% 100%`;
    }
    div('hud-bar-shine', this.el);
    const origin = rtl ? 'right' : 'left';
    this.ghost.style.transformOrigin = origin;
    this.fill.style.transformOrigin = origin;
    this._v = -1; this._g = -1; this._col = ''; this._gcol = '';
  }

  place(x, y, w, h) {
    const s = this.el.style;
    s.left = `${x}px`; s.top = `${y}px`; s.width = `${w}px`; s.height = `${h}px`;
  }

  set(v, g, col, gcol) {
    v = Math.max(0, Math.min(1, v));
    g = Math.max(0, Math.min(1, g));
    // arrondi au 1/1000 : évite des écritures de style inutiles
    v = Math.round(v * 1000) / 1000;
    g = Math.round(g * 1000) / 1000;
    if (v !== this._v) { this._v = v; this.fill.style.transform = `scaleX(${v})`; }
    if (g !== this._g) { this._g = g; this.ghost.style.transform = `scaleX(${g})`; }
    if (col !== this._col) { this._col = col; this.fill.style.background = col; }
    if (gcol !== this._gcol) { this._gcol = gcol; this.ghost.style.background = gcol; }
  }
}

/** Texte positionné (Label recyclé de hud.gd). */
class Txt {
  constructor(parent, cls, size) {
    this.el = div(`hud-txt ${cls || ''}`.trim(), parent);
    this.el.style.fontSize = `${size}px`;
    this.size = size;
    this._t = null; this._c = ''; this._vis = true; this._a = -1;
  }

  /**
   * Place le texte comme _text() de hud.gd : `p` est le point d'ancrage, le haut du
   * label est à p.y - size * 1.08. Avec `right`, x est le bord droit du texte.
   */
  place(x, y, right = false) {
    const s = this.el.style;
    s.top = `${y - this.size * 1.08}px`;
    if (right) { s.left = ''; s.right = `${x}px`; } else { s.right = ''; s.left = `${x}px`; }
  }

  text(t) { if (t !== this._t) { this._t = t; this.el.textContent = t; } }
  color(c) { if (c !== this._c) { this._c = c; this.el.style.color = c; } }
  alpha(a) {
    a = Math.round(a * 100) / 100;
    if (a !== this._a) { this._a = a; this.el.style.opacity = String(a); }
  }
  visible(v) { if (v !== this._vis) { this._vis = v; this.el.style.display = v ? '' : 'none'; } }
}

// ------------------------------------------------------------------ HUD
export class Hud {
  /**
   * @param {HTMLElement} root conteneur plein écran (au-dessus du canvas 3D)
   * @param {import('../logic/match.js').Match|null} match
   */
  constructor(root, match) {
    this.match = match;
    /** Appelé par le bouton pause (signal pause_requested). */
    this.onPause = null;
    /** Texte du panneau d'entraînement (rempli automatiquement si match.training). */
    this.infoText = '';
    /** Fournisseur facultatif d'images/s (sinon mesurées par update). */
    this.fpsProvider = null;

    this._ghost = [1.0, 1.0];
    this._annT = 0.0;
    this._subT = 0.0;
    this._combo = [0, 0];
    this._comboT = [0.0, 0.0];
    this._sideText = ['', ''];
    this._sideT = [0.0, 0.0];
    this._fpsAcc = 0; this._fpsFrames = 0; this._fps = 0;
    this._col = [0, 0, 0];
    this._shownInfo = null;
    this._infoLines = 0;

    this.layer = new UiLayer(root, 'c243-hud');
    const el = this.layer.el;

    // jauges et textes de chaque côté
    this._side = [];
    for (let i = 0; i < 2; i++) {
      const rtl = i === 1;
      const side = {
        hp: new Bar(el, rtl),
        stam: new Bar(el, rtl),
        en: new Bar(el, rtl, 4),
        name: new Txt(el, 'hud-name', 22),
        enTxt: new Txt(el, 'hud-en', 14),
        combo: new Txt(el, 'hud-combo', 38),
        msg: new Txt(el, 'hud-side', 28),
        pips: [],
        _pipState: [],
      };
      side.combo.visible(false);
      side.msg.visible(false);
      this._side.push(side);
    }
    // chrono
    this._timerBox = div('hud-timer-box', el);
    this._timer = new Txt(el, 'hud-timer', 44);
    // panneau d'entraînement
    this._infoBox = div('hud-info', el);
    this._infoBox.style.display = 'none';
    // annonces (plein écran, centrées)
    this._announce = div('hud-announce', el);
    this._announce.style.opacity = '0';
    this._sub = div('hud-subtitle', el);
    this._sub.style.opacity = '0';
    // bouton pause
    this._pauseBtn = document.createElement('button');
    this._pauseBtn.className = 'hud-pause';
    this._pauseBtn.textContent = 'II';
    this._pauseBtn.tabIndex = -1;    // focus_mode = FOCUS_NONE
    this._pauseBtn.addEventListener('click', () => { if (this.onPause) this.onPause(); });
    el.appendChild(this._pauseBtn);
    // FPS
    this._fpsLabel = new Txt(el, 'hud-fps', 16);
    this._fpsLabel.visible(false);

    this._buildPips();
    this.layer.onResize = () => this._layout();
    this._layout();
  }

  /** (Re)crée les pastilles de manches selon match.roundsToWin. */
  _buildPips() {
    const n = this.match ? this.match.roundsToWin : 0;
    for (const side of this._side) {
      for (const p of side.pips) p.remove();
      side.pips = [];
      side._pipState = [];
      for (let w = 0; w < n; w++) {
        side.pips.push(div('hud-pip', this.layer.el));
        side._pipState.push(null);
      }
    }
    this._pipCount = n;
  }

  /** Associe un autre combat (recommencer, combat suivant). */
  setMatch(match) {
    this.match = match;
    this._ghost[0] = 1; this._ghost[1] = 1;
    this._annT = 0; this._subT = 0;
    this._comboT[0] = this._comboT[1] = 0;
    this._sideT[0] = this._sideT[1] = 0;
    this._buildPips();
    this._layout();
  }

  /**
   * Abonne le HUD aux événements d'interface du combat (announce, subtitle, side_msg,
   * combo). Facultatif : le présentateur peut aussi appeler les méthodes directement.
   * @returns {() => void} désabonnement
   */
  listen(match = this.match) {
    const ev = match.events;
    const offs = [
      ev.on('announce', (e) => this.announce(e.text, e.duration, e.color)),
      ev.on('subtitle', (e) => this.subtitle(e.text, e.duration)),
      ev.on('side_msg', (e) => this.sideMsg(e.index, e.text)),
      ev.on('combo', (e) => this.combo(e.index, e.hits)),
    ];
    return () => { for (const off of offs) off(); };
  }

  // -------------------------------------------------------------- API (hud.gd)
  announce(text, duration = 1.2, color = [1, 0.9, 0.3]) {
    this._announce.textContent = text;
    this._announce.style.color = cssColor(color);
    this._announce.style.opacity = '1';
    this._announce.style.display = '';
    this._annT = duration;
  }

  subtitle(text, duration = 1.5) {
    this._sub.textContent = text;
    this._sub.style.opacity = '1';
    this._sub.style.display = '';
    this._subT = duration;
  }

  sideMsg(idx, text) {
    this._sideText[idx] = text;
    this._sideT[idx] = 1.1;
  }

  combo(attackerIdx, hits) {
    if (hits >= 2) {
      this._combo[attackerIdx] = hits;
      this._comboT[attackerIdx] = 1.4;
    }
  }

  get visible() { return this.layer.el.style.display !== 'none'; }
  set visible(v) { this.layer.el.style.display = v ? '' : 'none'; }

  // -------------------------------------------------------------- placement
  /** Positions dépendant uniquement de la taille de l'écran (hud.gd : _layout). */
  _layout() {
    const vw = this.layer.vw, vh = this.layer.vh;
    // panneau d'entraînement : (16, 130) dans Godot ; en portrait, sous le bouton pause
    this._infoTop = this.layer.portrait ? 142 : 130;
    this._infoBox.style.top = `${this._infoTop}px`;
    this._infoBottom = this._infoLines > 0 ? this._infoTop + 24 * this._infoLines + 6 : 0;
    const margin = 22.0;
    const barW = vw * 0.5 - 80.0 - margin;
    this._barW = barW;
    for (let i = 0; i < 2; i++) {
      const left = i === 0;
      const s = this._side[i];
      const x0 = left ? margin : vw * 0.5 + 80.0;
      const y0 = 40.0;
      s.hp.place(x0, y0, barW, 24);
      s.stam.place(x0 + (left ? 0 : barW * 0.45), y0 + 28, barW * 0.55, 7);
      const ew = barW * 0.62;
      const ex = left ? x0 : x0 + barW - ew;
      const ey = y0 + 42;
      s.en.place(ex, ey, ew, 12);
      // textes : à droite, ancrés sur le bord droit (largeur mesurée dans Godot)
      if (left) {
        s.name.place(x0, y0 - 8);
        s.enTxt.place(ex, ey + 28);
        // sous le panneau d'entraînement quand il est affiché (Godot les superposait)
        const cy = Math.max(vh * 0.32, this._infoBottom + 46);
        s.combo.place(40, cy);
        s.msg.place(40, cy + 40);
      } else {
        s.name.place(vw - (x0 + barW), y0 - 8, true);
        s.enTxt.place(vw - (ex + ew), ey + 28, true);
        s.combo.place(40, vh * 0.32, true);
        s.msg.place(40, vh * 0.32 + 40, true);
      }
      for (let w = 0; w < s.pips.length; w++) {
        const cx = left ? (x0 + barW - 14 - w * 22) : (x0 + 14 + w * 22);
        const ps = s.pips[w].style;
        ps.left = `${cx - 6}px`; ps.top = `${y0 - 21}px`;
      }
    }
    const tb = this._timerBox.style;
    tb.left = `${vw / 2 - 50}px`; tb.top = '14px';
    this._timer.el.style.left = `${vw / 2 - 50}px`;
    this._timer.el.style.width = '100px';
    this._timer.place(vw / 2 - 50, 60);
    this._pauseBtn.style.left = `${vw / 2 - 32}px`;
    this._pauseBtn.style.top = '86px';
    this._sub.style.top = `${vh * 0.14}px`;
    this._fpsLabel.place(12, vh - 28 + 16 * 1.08);
  }

  // -------------------------------------------------------------- mise à jour
  /** @param {number} dt temps RÉEL écoulé (s), indépendant du ralenti (rdt de hud.gd). */
  update(dt) {
    const t0 = Profiler.t();
    const m = this.match;
    if (m && m.roundsToWin !== this._pipCount) { this._buildPips(); this._layout(); }
    for (let i = 0; i < 2; i++) {
      const ft = m ? m.fighters[i] : null;
      if (ft) {
        const r = ft.hpRatio();
        if (this._ghost[i] > r) this._ghost[i] = Math.max(r, this._ghost[i] - dt * 0.35);
        else this._ghost[i] = r;
      }
      this._comboT[i] = Math.max(0.0, this._comboT[i] - dt);
      this._sideT[i] = Math.max(0.0, this._sideT[i] - dt);
    }
    // annonces : fondu sur les 0,3 dernières secondes
    if (this._annT > 0.0) {
      this._annT -= dt;
      if (this._annT <= 0.0) this._announce.style.display = 'none';
      else if (this._annT < 0.3) this._announce.style.opacity = String(Math.max(0, this._annT / 0.3));
    }
    if (this._subT > 0.0) {
      this._subT -= dt;
      if (this._subT <= 0.0) this._sub.style.display = 'none';
      else if (this._subT < 0.3) this._sub.style.opacity = String(Math.max(0, this._subT / 0.3));
    }
    this._updateFps(dt);
    if (m) this._updateFighters(m);
    Profiler.add('ui', t0);
  }

  _updateFps(dt) {
    const show = Settings.showFps;
    this._fpsLabel.visible(show);
    if (!show) return;
    // comme Engine.get_frames_per_second : moyenne rafraîchie chaque seconde
    this._fpsAcc += dt;
    this._fpsFrames += 1;
    if (this._fpsAcc >= 1.0) {
      this._fps = Math.round(this._fpsFrames / this._fpsAcc);
      this._fpsAcc = 0; this._fpsFrames = 0;
    }
    const fps = this.fpsProvider ? this.fpsProvider() : this._fps;
    this._fpsLabel.text(`${Math.round(fps)} FPS  | 3D x${Settings.currentScale.toFixed(2)} | ${QUALITY_NAMES[Settings.quality]}`);
  }

  _updateFighters(m) {
    const nowMs = performance.now();
    for (let i = 0; i < 2; i++) {
      const ft = m.fighters[i];
      const s = this._side[i];
      const hpR = ft.hpRatio();
      s.hp.set(hpR, this._ghost[i], cssConst(hpR < 0.25 ? C_HP_LOW : C_HP), cssConst(C_GHOST));
      const st = ft.stamina / ft.data.maxStamina;
      const sc = cssConst(ft.exhausted ? C_STAM_OUT : C_STAM);
      s.stam.set(st, st, sc, cssConst(C_STAM));
      if (s._nameSrc !== ft.data) { s._nameSrc = ft.data; s.name.text(ft.data.displayName.toUpperCase()); }
      // énergie mystique (ou durée de transformation restante)
      let ratio, ecol, etxt;
      if (ft.transformed) {
        ratio = ft.transformRatio();
        ecol = ft.data.auraColor;
        etxt = ft.data._transformNameUp || (ft.data._transformNameUp = ft.data.transformName.toUpperCase());
      } else {
        ratio = ft.energy / 100.0;
        if (ft.energy < 100.0) {
          ecol = C_EN;
          etxt = 'MYSTIQUE';
        } else {
          ecol = mixColor(C_EN, [1, 1, 1], 0.5 + 0.5 * Math.sin(nowMs * 0.01), this._col);
          etxt = 'TRANSFORMATION PRÊTE';
        }
      }
      // couleur constante (repos, transformation) : chaîne en cache ; pulsation : recalculée
      const pulsing = ecol === this._col;
      const ec = pulsing ? cssColor(ecol) : cssConst(ecol);
      s.en.set(ratio, ratio, ec, ec);
      s.enTxt.text(etxt);
      s.enTxt.color(pulsing ? cssColor(lightened(ecol, 0.3)) : cssLight(ecol));
      // manches gagnées
      for (let w = 0; w < s.pips.length; w++) {
        const won = m.wins[i] > w;
        if (s._pipState[w] !== won) {
          s._pipState[w] = won;
          s.pips[w].style.background = cssColor(won ? C_WON : C_NOT_WON);
        }
      }
      // combo
      const showCombo = this._comboT[i] > 0.0;
      s.combo.visible(showCombo);
      if (showCombo) s.combo.text(`${this._combo[i]} COUPS`);
      const showMsg = this._sideT[i] > 0.0;
      s.msg.visible(showMsg);
      if (showMsg) {
        s.msg.text(this._sideText[i]);
        s.msg.alpha(Math.min(1.0, this._sideT[i] * 3.0));
      }
    }
    this._timer.text(m.timerText());
    // panneau d'entraînement (match.gd : _update_training_info à chaque tick)
    if (m.training && typeof m.trainingInfoText === 'function') this.infoText = m.trainingInfoText();
    this._updateInfo();
  }

  _updateInfo() {
    const txt = this.infoText;
    if (txt === this._shownInfo) return;
    this._shownInfo = txt;
    const lines = txt ? txt.split('\n') : [];
    if (lines.length !== this._infoLines) { this._infoLines = lines.length; this._layout(); }
    if (!txt) { this._infoBox.style.display = 'none'; return; }
    const box = this._infoBox;
    box.style.display = '';
    // hud.gd : cadre (16, y-20, 326, 24 n + 6), lignes de 24 px à partir de y = 150
    box.style.height = `${24 * lines.length + 6}px`;
    while (box.childElementCount < lines.length) div('hud-info-line', box);
    for (let k = 0; k < box.childElementCount; k++) {
      const c = box.children[k];
      if (k < lines.length) { c.textContent = lines[k]; c.style.display = ''; } else c.style.display = 'none';
    }
  }

  dispose() {
    this.layer.dispose();
  }
}
