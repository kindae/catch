// Présentateur : relie un combat (logic/match.js) à sa mise en scène — vues des combattants,
// effets (Vfx), projectiles, caméra, HUD, sons, foule — et dessine les hitboxes de débogage.
// Port de la partie « rendu » de scripts/combat/match.gd : setup (vues, caméra, réserves),
// _build_pools, _draw_debug, et des appels vfx / camera / hud / Sfx faits dans la logique.
//
// Match émet déjà les effets traduits (spark, dust, ring, burst, shake, camera, announce,
// subtitle, side_msg, combo, sfx, excitement, projectile_*, vibrate) — y compris ceux de
// _on_fighter_event (whoosh, land, denied, guard_break…). Ici on ne fait que les appliquer :
// les événements bruts des combattants (fighter_event) ne servent qu'au flash et à la
// téléportation des vues, pour ne pas jouer deux fois sons et effets.
//
// Les événements sont émis pendant match.step() : leur traitement (« present ») est donc
// compris dans le temps « logic » mesuré par la boucle.
import * as THREE from 'three';
import { Profiler } from '../perf/profiler.js';
import { FighterView } from '../render/fighter-view.js';
import { Vfx } from '../render/vfx.js';
import { ProjectileView } from '../render/projectile-view.js';
import { FightCamera } from '../render/camera.js';
import { S } from '../logic/fighter.js';
import { Settings } from './settings.js';

// ------------------------------------------------------------------ hitboxes (_draw_debug)
const CAPSULE_SEG = 16;
/** Segments par capsule : 2 centres x 16 x 3 axes + 4 génératrices. */
const LINES_PER_CAPSULE = 2 * CAPSULE_SEG * 3 + 4;
const MAX_CAPSULES = 48;
const COS = new Float32Array(CAPSULE_SEG + 1);
const SIN = new Float32Array(CAPSULE_SEG + 1);
for (let i = 0; i <= CAPSULE_SEG; i++) {
  COS[i] = Math.cos((Math.PI * 2 * i) / CAPSULE_SEG);
  SIN[i] = Math.sin((Math.PI * 2 * i) / CAPSULE_SEG);
}
/** Couleurs de match.gd (sRGB -> linéaire pour Three.js). */
const linear = (r, g, b) => { const c = new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace); return [c.r, c.g, c.b]; };
const C_HURT = linear(0.2, 1, 0.3);
const C_HIT_ACTIVE = linear(1, 0.15, 0.1);
const C_HIT_IDLE = linear(1, 0.8, 0.2);
const C_PROJ = linear(0.6, 0.4, 1);

class HitboxDebug {
  constructor() {
    const n = MAX_CAPSULES * LINES_PER_CAPSULE * 2;
    this.pos = new Float32Array(n * 3);
    this.col = new Float32Array(n * 3);
    const g = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.posAttr);
    g.setAttribute('color', this.colAttr);
    g.setDrawRange(0, 0);
    // non éclairé, couleurs de sommets, sans test de profondeur (comme le matériau de Godot)
    const m = new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false });
    this.object3d = new THREE.LineSegments(g, m);
    this.object3d.name = 'HitboxDebug';
    this.object3d.frustumCulled = false;
    this.object3d.renderOrder = 1000;
    this.object3d.visible = false;
    this._n = 0;
  }

  _v(x, y, z, c) {
    const i = this._n * 3;
    this.pos[i] = x; this.pos[i + 1] = y; this.pos[i + 2] = z;
    this.col[i] = c[0]; this.col[i + 1] = c[1]; this.col[i + 2] = c[2];
    this._n++;
  }

  _capsule(a, b, r, c) {
    if (this._n + LINES_PER_CAPSULE * 2 > this.pos.length / 3) return;
    for (let k = 0; k < 2; k++) {
      const o = k === 0 ? a : b;
      for (let i = 0; i < CAPSULE_SEG; i++) {
        const c0 = COS[i] * r, s0 = SIN[i] * r, c1 = COS[i + 1] * r, s1 = SIN[i + 1] * r;
        this._v(o.x + c0, o.y, o.z + s0, c); this._v(o.x + c1, o.y, o.z + s1, c);
        this._v(o.x + c0, o.y + s0, o.z, c); this._v(o.x + c1, o.y + s1, o.z, c);
        this._v(o.x, o.y + c0, o.z + s0, c); this._v(o.x, o.y + c1, o.z + s1, c);
      }
    }
    this._v(a.x + r, a.y, a.z, c); this._v(b.x + r, b.y, b.z, c);
    this._v(a.x - r, a.y, a.z, c); this._v(b.x - r, b.y, b.z, c);
    this._v(a.x, a.y, a.z + r, c); this._v(b.x, b.y, b.z + r, c);
    this._v(a.x, a.y, a.z - r, c); this._v(b.x, b.y, b.z - r, c);
  }

  /** Redessine les capsules (appelé à chaque tick logique, comme _draw_debug). */
  draw(match, tmp) {
    const show = Settings.showHitboxes;
    this.object3d.visible = show;
    if (!show) return;
    this._n = 0;
    for (const ft of match.fighters) {
      const hb = ft.hurtboxes();
      for (let i = 0; i < hb.length; i++) this._capsule(hb[i][0], hb[i][1], hb[i][2], C_HURT);
      if (ft.state === S.ATTACK && ft.move) {
        const p = ft.hitboxWorld(tmp);
        this._capsule(p, p, ft.move.hitboxRadius, ft.isHitActive() ? C_HIT_ACTIVE : C_HIT_IDLE);
      }
    }
    for (const pr of match.projectiles) this._capsule(pr.pos, pr.pos, pr.width, C_PROJ);
    this.object3d.geometry.setDrawRange(0, this._n);
    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
  }

  dispose() {
    this.object3d.removeFromParent();
    this.object3d.geometry.dispose();
    this.object3d.material.dispose();
  }
}

// ------------------------------------------------------------------ présentateur
export class Presenter {
  /**
   * @param {object} o
   * @param {import('../logic/match.js').Match} o.match
   * @param {THREE.Scene} o.scene scène (l'arène y est déjà)
   * @param {object} o.assets résultat de loadAssets()
   * @param {object} o.profile profil graphique (render/quality.js)
   * @param {number[]} o.costumes tenues [p1, p2]
   * @param {import('../render/arena-kinshasa.js').KinshasaArena} o.arena
   * @param {import('../ui/hud.js').Hud|null} [o.hud]
   * @param {import('../audio/sfx.js').Sfx|null} [o.sfx]
   * @param {number} [o.aspect] rapport largeur / hauteur initial
   */
  constructor({ match, scene, assets, profile, costumes, arena, hud = null, sfx = null, aspect = 16 / 9 }) {
    const t0 = Profiler.t();
    this.match = match;
    this.scene = scene;
    this.arena = arena;
    this.hud = hud;
    this.sfx = sfx;
    this.root = new THREE.Group();
    this.root.name = 'Match';
    scene.add(this.root);

    // vues des combattants (FighterRig de match.gd)
    this.views = match.fighters.map((ft, i) => new FighterView(ft, ft.data, costumes[i] ?? 0, assets, profile));
    for (const v of this.views) this.root.add(v.object3d);
    // positions exactes des articulations pour les effets (poitrine, main)
    match.jointProvider = (index, name, out) => {
      this.views[index].jointWorld(name, out);
      return true;
    };
    this.vfx = new Vfx(profile);
    this.root.add(this.vfx.object3d);
    this.projectiles = new ProjectileView(profile);
    this.root.add(this.projectiles.object3d);
    this.debug = new HitboxDebug();
    this.root.add(this.debug.object3d);
    // caméra : lit les positions INTERPOLÉES des vues
    this.camera = new FightCamera((i) => this.views[i].position, aspect);
    this.camera.setup(0, 1);
    this._tmp = new THREE.Vector3();
    this._offs = [];
    this._listen();
    Profiler.add('present', t0);
  }

  _on(name, fn) {
    // chaque traitement est chronométré dans « present »
    const wrapped = (a) => {
      const t0 = Profiler.t();
      fn(a);
      Profiler.add('present', t0);
    };
    this._offs.push(this.match.events.on(name, wrapped));
  }

  _listen() {
    const vfx = this.vfx;
    const cam = this.camera;
    this._on('spark', (e) => vfx.spark(e, e.color, e.big));
    this._on('dust', (e) => vfx.dust(e, e.big));
    this._on('ring', (e) => vfx.ring(e, e.color, e.radius, e.duration));
    this._on('burst', (e) => vfx.burst(e, e.color, e.radius, e.duration));
    this._on('shake', (a) => cam.shake(a));
    this._on('camera', (e) => {
      if (e.mode === 'grab') cam.grab();
      else if (e.mode === 'release') cam.release();
      else if (e.mode === 'focus') cam.focus(e.target, e.duration, e.dist, e.height, e.orbit);
    });
    this._on('projectile_spawn', (pr) => this.projectiles.spawn(pr));
    this._on('projectile_end', (pr) => this.projectiles.end(pr));
    this._on('excitement', (v) => {
      this.arena.setExcitement(v);
      if (this.sfx) this.sfx.crowdIntensity(v);
    });
    this._on('sfx', (e) => { if (this.sfx) this.sfx.play(e.name, e.pitchVar, e.volDb); });
    this._on('vibrate', (ms) => Settings.vibrate(ms));
    this._on('fighter_event', (e) => {
      if (e.kind === 'flash') this.views[e.index].flash(e.info.amount ?? 1);
      else if (e.kind === 'teleport') this.views[e.index].snap();
    });
    const hud = this.hud;
    if (hud) {
      this._on('announce', (e) => hud.announce(e.text, e.duration, e.color));
      this._on('subtitle', (e) => hud.subtitle(e.text, e.duration));
      this._on('side_msg', (e) => hud.sideMsg(e.index, e.text));
      this._on('combo', (e) => hud.combo(e.index, e.hits));
    }
  }

  /** Démarre la musique et la rumeur de la foule (fin de Match.setup). */
  startAudio() {
    if (!this.sfx) return;
    this.sfx.playCrowd(true);
    this.sfx.playMusic(true);
  }

  /** Après chaque tick logique : mémorise les transformées des vues, hitboxes de débogage. */
  afterTick() {
    const t0 = Profiler.t();
    for (const v of this.views) v.onTick();
    this.debug.draw(this.match, this._tmp);
    Profiler.add('present', t0);
  }

  /**
   * Une image.
   * @param {number} dt temps de jeu (ralenti appliqué)
   * @param {number} realDt temps réel (caméra, HUD : rdt de hud.gd)
   * @param {number} alpha interpolation entre deux ticks
   */
  frame(dt, realDt, alpha) {
    for (const v of this.views) v.update(dt, alpha);
    // la caméra suit les positions interpolées : après les vues
    this.camera.update(realDt);
    this.vfx.update(dt);
    this.projectiles.update(dt);
    this.arena.update(dt);
    // hud.gd avance au temps réel (rdt = dt / time_scale) : annonces non étirées par les ralentis
    if (this.hud) this.hud.update(realDt);
  }

  resize(w, h) {
    this.camera.resize(w, h);
  }

  dispose() {
    for (const off of this._offs) off();
    this._offs.length = 0;
    this.match.jointProvider = null;
    for (const v of this.views) v.dispose();
    this.vfx.dispose();
    this.projectiles.dispose();
    this.debug.dispose();
    this.root.removeFromParent();
  }
}
