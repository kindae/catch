// Caméra dynamique de combat 3D : suit les deux combattants, adapte la distance, reste du
// même côté de l'axe (pas de saut brutal), se recentre pendant les prises et propose des
// plans cinématiques (transformation, ultime). Port de scripts/camera/fight_camera.gd.
//
// Elle lit les positions INTERPOLÉES des combattants via getPos(i) -> {x,y,z} (fournie par
// l'application à partir des vues), pour rester fluide quelle que soit la cadence d'affichage.
import { PerspectiveCamera, Vector3 } from 'three';
import { Profiler } from '../perf/profiler.js';

export const CamMode = Object.freeze({ FIGHT: 0, FOCUS: 1, INTRO: 2, GRAB: 3 });

const DEG = Math.PI / 180;
/** Champ vertical de Godot (Camera3D.fov, conservé en hauteur). */
const FOV_GODOT = 50.0;
/** Format de référence du jeu Godot (paysage uniquement : orientation sensor_landscape). */
const REF_ASPECT = 16 / 9;
/** Champ vertical maximal en portrait (au-delà, la déformation des bords devient gênante). */
const FOV_PORTRAIT_MAX = 70.0;
/** Recul maximal de la caméra en portrait (combiné au champ élargi). */
const DIST_PORTRAIT_MAX = 1.2;
const UP = new Vector3(0, 1, 0);
const AXIS_X = new Vector3(1, 0, 0);
const AXIS_Y = new Vector3(0, 1, 0);
const AXIS_FWD = new Vector3(0, 0, -1);

// objets temporaires (aucune allocation par image)
const _a = new Vector3();
const _b = new Vector3();
const _c = new Vector3();
const _mid = new Vector3();
const _axis = new Vector3();
const _perp = new Vector3();
const _desired = new Vector3();
const _look = new Vector3();
const _tmp = new Vector3();

/** Vector3.slerp de Godot (interpolation sphérique, longueurs interpolées). */
function slerpGodot(from, to, w, out) {
  const sl = from.lengthSq();
  const el = to.lengthSq();
  if (sl === 0 || el === 0) return out.copy(from).lerp(to, w);
  _tmp.crossVectors(from, to);
  const al = _tmp.lengthSq();
  if (al === 0) return out.copy(from).lerp(to, w);
  _tmp.divideScalar(Math.sqrt(al));
  const startLen = Math.sqrt(sl);
  const resultLen = startLen + (Math.sqrt(el) - startLen) * w;
  const angle = from.angleTo(to);
  return out.copy(from).applyAxisAngle(_tmp, angle * w).multiplyScalar(resultLen / startLen);
}

export class FightCamera extends PerspectiveCamera {
  /**
   * @param {(i:number) => {x:number,y:number,z:number}} getPos position interpolée du combattant i
   * @param {number} [aspect]
   */
  constructor(getPos, aspect = 16 / 9) {
    super(50, aspect, 0.1, 120.0);
    // PerspectiveCamera pose une propriété d'instance `focus` (distance de mise au point
    // stéréo, inutilisée ici) qui masquerait la méthode focus() de la classe : on la retire.
    delete this.focus;
    this.name = 'FightCamera';
    this.getPos = getPos;
    this.mode = CamMode.FIGHT;
    this.focusTarget = 0;
    this.focusTime = 0.0;
    this.focusDur = 1.0;
    this.focusDist = 2.6;
    this.focusHeight = 1.2;
    this.focusOrbit = 50.0;
    this.focusStartAngle = 0.0;
    this._f1 = 0;
    this._f2 = 1;
    this._ready = false;
    this._look = new Vector3(0, 1, 0);
    this._trauma = 0.0;
    this._noiseT = 0.0;
    this._sideDir = new Vector3(0, 0, 1);
    this._fovBase = FOV_GODOT;
    /** Recul de la caméra de combat (1 en paysage). */
    this._distScale = 1.0;
    this._fitAspect(aspect);
    this.fov = this._fovBase;
    this.updateProjectionMatrix();
  }

  /**
   * Écart voulu avec Godot (jeu uniquement en paysage) : en portrait (aspect < 1), le champ
   * vertical de 50° laisserait un champ horizontal trop étroit et couperait les combattants.
   * On élargit le champ vertical pour retrouver le champ horizontal 16:9 (plafonné à 70°),
   * puis on recule la caméra de combat pour combler une partie du reste (plafonné à x1,2 :
   * au-delà, les combattants deviennent minuscules sur un téléphone).
   * En paysage, rien ne change : 50° vertical comme Godot.
   */
  _fitAspect(aspect) {
    if (aspect >= 1.0) {
      this._fovBase = FOV_GODOT;
      this._distScale = 1.0;
      return;
    }
    const tRef = Math.tan(FOV_GODOT * 0.5 * DEG) * REF_ASPECT / aspect;
    const fov = Math.min(FOV_PORTRAIT_MAX, 2 * Math.atan(tRef) / DEG);
    // fondu entre aspect 1 et 0,75 : pas de saut au passage paysage/portrait
    const k = Math.min(1, (1 - aspect) / (1 - 0.75));
    this._fovBase = FOV_GODOT + (fov - FOV_GODOT) * k;
    const have = Math.tan(this._fovBase * 0.5 * DEG);
    this._distScale = Math.min(DIST_PORTRAIT_MAX, Math.max(1, (tRef / have) * k + (1 - k)));
  }

  /** Position d'une cible : index de combattant, vecteur, ou objet avec `position`. */
  _posOf(t, out) {
    if (typeof t === 'number') {
      const p = this.getPos(t);
      return out.set(p.x, p.y, p.z);
    }
    const p = t && t.position ? t.position : t;
    return out.set(p.x, p.y, p.z);
  }

  /** Place la caméra sur le côté des deux combattants (index 0 et 1 par défaut). */
  setup(a = 0, b = 1) {
    this._f1 = a;
    this._f2 = b;
    this._posOf(a, _a);
    this._posOf(b, _b);
    _mid.addVectors(_a, _b).multiplyScalar(0.5);
    _axis.subVectors(_b, _a);
    _axis.y = 0;
    this._sideDir.copy(_axis).normalize().cross(UP);
    this.position.copy(_mid).addScaledVector(this._sideDir, 6.0).addScaledVector(UP, 2.4);
    this._look.copy(_mid).add(UP);
    this.lookAt(this._look);
    this.updateMatrixWorld();
    this._ready = true;
  }

  /** Tremblement (trauma cumulé, borné à 1). */
  shake(amount) {
    this._trauma = Math.max(0, Math.min(1, this._trauma + amount));
  }

  /** Plan cinématique en orbite autour de `target` (index de combattant). */
  focus(target, duration, dist = 2.6, height = 1.2, orbit = 50.0) {
    this.mode = CamMode.FOCUS;
    this.focusTarget = target;
    this.focusTime = 0.0;
    this.focusDur = duration;
    this.focusDist = dist;
    this.focusHeight = height;
    this.focusOrbit = orbit;
    this._posOf(target, _c);
    const tx = this.position.x - _c.x;
    const tz = this.position.z - _c.z;
    this.focusStartAngle = Math.atan2(tx, tz);
  }

  /** Cadrage serré pendant les prises. */
  grab() {
    this.mode = CamMode.GRAB;
  }

  release() {
    this.mode = CamMode.FIGHT;
  }

  /** Direction « droite de l'écran » projetée au sol (conversion du joystick). */
  screenRight(out = new Vector3()) {
    out.setFromMatrixColumn(this.matrixWorld, 0);
    out.y = 0;
    return out.normalize();
  }

  /** Direction « vers le fond de l'écran » projetée au sol. */
  screenForward(out = new Vector3()) {
    out.setFromMatrixColumn(this.matrixWorld, 2).negate();
    out.y = 0;
    return out.normalize();
  }

  /** Ajuste le rapport largeur/hauteur. */
  resize(w, h) {
    this.aspect = w / Math.max(1, h);
    const before = this._fovBase;
    this._fitAspect(this.aspect);
    this.fov += this._fovBase - before;
    this.updateProjectionMatrix();
  }

  /**
   * @param {number} dt temps RÉEL écoulé (non ralenti) : la caméra reste fluide pendant les
   *   ralentis, comme dt / Engine.time_scale dans Godot.
   */
  update(dt) {
    if (!this._ready) return;
    const t0 = Profiler.t();
    const rdt = Math.min(dt, 0.05);
    this._posOf(this._f1, _a);
    this._posOf(this._f2, _b);
    let smooth = 5.0;
    if (this.mode === CamMode.FOCUS) {
      this.focusTime += rdt;
      const t = Math.max(0, Math.min(1, this.focusTime / this.focusDur));
      const ang = this.focusStartAngle + this.focusOrbit * DEG * (t * t * (3.0 - 2.0 * t));
      this._posOf(this.focusTarget, _c);
      _desired.set(_c.x + Math.sin(ang) * this.focusDist, _c.y + this.focusHeight, _c.z + Math.cos(ang) * this.focusDist);
      _look.set(_c.x, _c.y + this.focusHeight - 0.15, _c.z);
      smooth = 4.0;
    } else {
      _mid.addVectors(_a, _b).multiplyScalar(0.5);
      _axis.subVectors(_b, _a);
      _axis.y = 0;
      const sep = _axis.length();
      if (sep > 0.05) {
        _perp.copy(_axis).normalize().cross(UP);
        if (_perp.dot(this._sideDir) < 0.0) _perp.negate();
        // rotation limitée : évite les mouvements excessifs
        slerpGodot(this._sideDir, _perp, Math.min(1.0, rdt * 2.5), this._sideDir).normalize();
      }
      let dist = Math.max(4.6, Math.min(9.0, sep * 0.95 + 3.4));
      let h = 2.25 + sep * 0.12;
      if (this.mode === CamMode.GRAB) {
        dist = 3.6;
        h = 1.5;
      }
      dist *= this._distScale;
      const hy = Math.max(_a.y, _b.y) * 0.5;
      _desired.copy(_mid).addScaledVector(this._sideDir, dist);
      _desired.y += h + hy;
      _look.copy(_mid);
      _look.y += 0.95 + hy * 0.8;
      // reste dans l'arène (ne traverse pas les tribunes)
      _desired.x = Math.max(-9.0, Math.min(9.0, _desired.x));
      _desired.z = Math.max(-9.0, Math.min(9.0, _desired.z));
    }
    const k = 1.0 - Math.exp(-rdt * smooth);
    this.position.lerp(_desired, k);
    this._look.lerp(_look, 1.0 - Math.exp(-rdt * smooth * 1.6));
    this.lookAt(this._look);
    // tremblement (trauma²)
    this._trauma = Math.max(0.0, this._trauma - rdt * 1.6);
    this._noiseT += rdt * 30.0;
    const s = this._trauma * this._trauma;
    if (s > 0.0) {
      this.rotateOnAxis(AXIS_X, Math.sin(this._noiseT * 1.3) * 0.03 * s);
      this.rotateOnAxis(AXIS_Y, Math.sin(this._noiseT * 1.7 + 2.0) * 0.03 * s);
      this.rotateOnAxis(AXIS_FWD, Math.sin(this._noiseT * 0.9 + 4.0) * 0.04 * s);
    }
    const fovTarget = this._fovBase - (this.mode === CamMode.FOCUS ? 6.0 : 0.0);
    const fov = this.fov + (fovTarget - this.fov) * (1.0 - Math.exp(-rdt * 3.0));
    if (Math.abs(fov - this.fov) > 1e-5) {
      this.fov = fov;
      this.updateProjectionMatrix();
    }
    this.updateMatrixWorld();
    Profiler.add('camera', t0);
  }
}
