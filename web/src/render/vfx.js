// Effets visuels avec réserve d'objets (object pooling) : étincelles d'impact, poussière,
// ondes de choc (anneaux), explosions d'énergie (sphères) et lumière d'impact.
// Port de scripts/visual/vfx.gd. Aucun objet n'est créé pendant le combat.
//
// Contient aussi un petit système de particules CPU, équivalent de CPUParticles3D de Godot
// (mêmes paramètres : amount, lifetime, explosiveness, direction/spread/flatness, vitesse,
// gravité, amortissement, échelle + courbe, rampe de couleurs, émission ponctuelle ou en
// boîte) : chaque lot (ParticleBatch) dessine toutes ses particules en UN appel instancié.
import {
  Group, Mesh, InstancedBufferGeometry, InstancedBufferAttribute, BufferAttribute,
  PlaneGeometry, SphereGeometry, PointLight, Matrix4, Vector3, DynamicDrawUsage,
} from 'three';
import { Profiler } from '../perf/profiler.js';
import { Rng } from '../core/rng.js';
import { profileFor } from './quality.js';
import { softDot, spark as sparkTexture } from './fx-textures.js';
import { createParticleMaterial } from './shaders/particles.js';
import { createFxMaterial, FxMode } from './shaders/fx-add.js';
import { srgbColor, toGodotPlaneUv } from './shaders/common.js';

const DEG = Math.PI / 180;
/** Tirages des particules : déterministes (captures d'écran reproductibles). */
const rng = new Rng(2432);

const FREE = 0;
const PENDING = 1;
const ALIVE = 2;

/** Lit une couleur [r,g,b(,a)] ou {r,g,b} sans allouer. */
const cr = (c) => (Array.isArray(c) ? c[0] : c.r);
const cg = (c) => (Array.isArray(c) ? c[1] : c.g);
const cb = (c) => (Array.isArray(c) ? c[2] : c.b);

/**
 * Émetteur de particules (équivalent CPUParticles3D, local_coords = false : les particules
 * vivent dans le repère du monde). Les valeurs par défaut sont celles de Godot.
 */
export class ParticleEmitter {
  /**
   * @param {object} cfg
   * @param {number} cfg.amount
   * @param {number} [cfg.lifetime]
   * @param {boolean} [cfg.oneShot]
   * @param {number} [cfg.explosiveness]
   * @param {number[]} [cfg.direction]
   * @param {number} [cfg.spread] degrés
   * @param {number} [cfg.flatness]
   * @param {number} [cfg.velMin] @param {number} [cfg.velMax]
   * @param {number[]} [cfg.gravity]
   * @param {number} [cfg.dampMin] @param {number} [cfg.dampMax]
   * @param {number} [cfg.scaleMin] @param {number} [cfg.scaleMax]
   * @param {(t:number)=>number} [cfg.scaleCurve] facteur d'échelle selon l'âge (0..1)
   * @param {number[]} [cfg.quad] taille du quad [l, h] (m)
   * @param {number[]} [cfg.boxExtents] émission en boîte (demi-tailles), sinon ponctuelle
   * @param {number[]} [cfg.color] couleur brute [r,g,b,a] multipliée à la rampe
   * @param {number[][]} [cfg.ramp] rampe de couleurs brute à 2 points [[r,g,b,a],[r,g,b,a]]
   */
  constructor(cfg) {
    this.amount = Math.max(1, cfg.amount | 0);
    this.lifetime = cfg.lifetime ?? 1.0;
    this.oneShot = !!cfg.oneShot;
    this.explosiveness = cfg.explosiveness ?? 0.0;
    this.direction = new Vector3().fromArray(cfg.direction || [1, 0, 0]);
    this.spread = cfg.spread ?? 45.0;
    this.flatness = cfg.flatness ?? 0.0;
    this.velMin = cfg.velMin ?? 0.0;
    this.velMax = cfg.velMax ?? 0.0;
    this.gravity = new Vector3().fromArray(cfg.gravity || [0, -9.8, 0]);
    this.dampMin = cfg.dampMin ?? 0.0;
    this.dampMax = cfg.dampMax ?? 0.0;
    this.scaleMin = cfg.scaleMin ?? 1.0;
    this.scaleMax = cfg.scaleMax ?? 1.0;
    this.scaleCurve = cfg.scaleCurve || null;
    this.quad = cfg.quad || [1, 1];
    this.boxExtents = cfg.boxExtents ? new Vector3().fromArray(cfg.boxExtents) : null;
    this.color = (cfg.color || [1, 1, 1, 1]).slice();
    if (this.color.length < 4) this.color.push(1);
    this.ramp = cfg.ramp ? [cfg.ramp[0].slice(), cfg.ramp[1].slice()] : null;
    /** Transformation d'émission (repère monde : position, rotation, échelle). */
    this.matrix = new Matrix4();
    this.emitting = false;
    const n = this.amount;
    this._pos = new Float32Array(n * 3);
    this._vel = new Float32Array(n * 3);
    this._age = new Float32Array(n);
    this._damp = new Float32Array(n);
    this._srand = new Float32Array(n);
    this._state = new Uint8Array(n);
    this._acc = 0;
    this._cursor = 0;
  }

  setPosition(x, y, z) {
    this.matrix.makeTranslation(x, y, z);
    return this;
  }

  /** Relance l'émetteur (tue ses particules) ; en mode « one shot », émet toute la salve. */
  restart() {
    const n = this.amount;
    this._state.fill(FREE);
    this._acc = 0;
    if (this.oneShot) {
      const spreadT = this.lifetime * (1.0 - this.explosiveness);
      for (let i = 0; i < n; i++) {
        this._state[i] = PENDING;
        this._age[i] = -(i / n) * spreadT;
      }
    }
    this.emitting = true;
  }

  /** Coupe tout immédiatement (fin de manche). */
  kill() {
    this._state.fill(FREE);
    this.emitting = false;
    this._acc = 0;
  }

  /** Port du calcul de direction de CPUParticles3D (spread / flatness en 3D). */
  _spawn(i) {
    const e = this.matrix.elements;
    // position d'émission (point ou boîte) dans le repère de l'émetteur
    let lx = 0;
    let ly = 0;
    let lz = 0;
    if (this.boxExtents) {
      lx = (rng.next() * 2 - 1) * this.boxExtents.x;
      ly = (rng.next() * 2 - 1) * this.boxExtents.y;
      lz = (rng.next() * 2 - 1) * this.boxExtents.z;
    }
    const i3 = i * 3;
    this._pos[i3] = e[0] * lx + e[4] * ly + e[8] * lz + e[12];
    this._pos[i3 + 1] = e[1] * lx + e[5] * ly + e[9] * lz + e[13];
    this._pos[i3 + 2] = e[2] * lx + e[6] * ly + e[10] * lz + e[14];
    // direction dispersée
    const a1 = ((rng.next() * 2 - 1) * this.spread) * DEG;
    const a2 = ((rng.next() * 2 - 1) * (1 - this.flatness) * this.spread) * DEG;
    const xzx = Math.sin(a1);
    const xzz = Math.cos(a1);
    const yzy = Math.sin(a2);
    let yzz = Math.cos(a2);
    yzz = yzz / Math.max(0.0001, Math.sqrt(Math.abs(yzz)));   // meilleure répartition (Godot)
    const sx = xzx * yzz;
    const sy = yzy;
    const sz = xzz * yzz;
    let dx = this.direction.x;
    let dy = this.direction.y;
    let dz = this.direction.z;
    const dl = Math.hypot(dx, dy, dz);
    if (dl > 0) { dx /= dl; dy /= dl; dz /= dl; } else { dx = 0; dy = 0; dz = 1; }
    // binormale = Y x direction (Z si direction parallèle à Y), normale = binormale x direction
    let bx = dz;
    let by = 0;
    let bz = -dx;
    if (bx * bx + bz * bz < 1e-8) { bx = 0; by = 0; bz = 1; }
    const bl = Math.hypot(bx, by, bz);
    bx /= bl; by /= bl; bz /= bl;
    const nx = by * dz - bz * dy;
    const ny = bz * dx - bx * dz;
    const nz = bx * dy - by * dx;
    const speed = this.velMin + (this.velMax - this.velMin) * rng.next();
    const vx = (bx * sx + nx * sy + dx * sz) * speed;
    const vy = (by * sx + ny * sy + dy * sz) * speed;
    const vz = (bz * sx + nz * sy + dz * sz) * speed;
    // vitesse exprimée dans le repère de l'émetteur (rotation et échelle comprises)
    this._vel[i3] = e[0] * vx + e[4] * vy + e[8] * vz;
    this._vel[i3 + 1] = e[1] * vx + e[5] * vy + e[9] * vz;
    this._vel[i3 + 2] = e[2] * vx + e[6] * vy + e[10] * vz;
    this._damp[i] = this.dampMin + (this.dampMax - this.dampMin) * rng.next();
    this._srand[i] = rng.next();
    this._state[i] = ALIVE;
    this._age[i] = 0;
  }

  /**
   * Avance les particules et écrit les vivantes dans le lot à partir de l'index `n`.
   * @returns {number} nouvel index de fin
   */
  update(dt, batch, n) {
    const count = this.amount;
    const state = this._state;
    // émission continue (amount particules par durée de vie)
    if (this.emitting && !this.oneShot) {
      this._acc += dt * count / this.lifetime;
      while (this._acc >= 1) {
        let found = -1;
        for (let k = 0; k < count; k++) {
          const i = (this._cursor + k) % count;
          if (state[i] === FREE) { found = i; break; }
        }
        if (found < 0) { this._acc = 0; break; }
        this._spawn(found);
        this._cursor = (found + 1) % count;
        this._acc -= 1;
      }
    }
    let anyLeft = false;
    const life = this.lifetime;
    const g = this.gravity;
    const C = batch.center.array;
    const K = batch.color.array;
    const Z = batch.size.array;
    const col = this.color;
    const ramp = this.ramp;
    for (let i = 0; i < count; i++) {
      let st = state[i];
      if (st === FREE) continue;
      let step = dt;
      if (st === PENDING) {
        this._age[i] += dt;
        if (this._age[i] < 0) { anyLeft = true; continue; }
        step = this._age[i];
        this._spawn(i);
        st = ALIVE;
      }
      const age = this._age[i] + step;
      if (age >= life) { state[i] = FREE; continue; }
      anyLeft = true;
      this._age[i] = age;
      const i3 = i * 3;
      let vx = this._vel[i3] + g.x * step;
      let vy = this._vel[i3 + 1] + g.y * step;
      let vz = this._vel[i3 + 2] + g.z * step;
      const damp = this._damp[i];
      if (damp > 0) {
        const v = Math.hypot(vx, vy, vz);
        if (v > 0) {
          const nv = v - damp * step;
          const k = nv <= 0 ? 0 : nv / v;
          vx *= k; vy *= k; vz *= k;
        }
      }
      this._vel[i3] = vx;
      this._vel[i3 + 1] = vy;
      this._vel[i3 + 2] = vz;
      const px = (this._pos[i3] += vx * step);
      const py = (this._pos[i3 + 1] += vy * step);
      const pz = (this._pos[i3 + 2] += vz * step);
      if (n >= batch.capacity) continue;
      const t = age / life;
      let r = col[0];
      let gg = col[1];
      let b = col[2];
      let a = col[3];
      if (ramp) {
        const c0 = ramp[0];
        const c1 = ramp[1];
        r *= c0[0] + (c1[0] - c0[0]) * t;
        gg *= c0[1] + (c1[1] - c0[1]) * t;
        b *= c0[2] + (c1[2] - c0[2]) * t;
        a *= c0[3] + (c1[3] - c0[3]) * t;
      }
      let s = this.scaleMin + (this.scaleMax - this.scaleMin) * this._srand[i];
      if (this.scaleCurve) s *= this.scaleCurve(t);
      const n3 = n * 3;
      const n4 = n * 4;
      C[n3] = px; C[n3 + 1] = py; C[n3 + 2] = pz;
      K[n4] = r; K[n4 + 1] = gg; K[n4 + 2] = b; K[n4 + 3] = a;
      Z[n * 2] = this.quad[0] * s;
      Z[n * 2 + 1] = this.quad[1] * s;
      n++;
    }
    if (this.oneShot && !anyLeft) this.emitting = false;
    return n;
  }
}

/** Lot de particules partageant texture et mélange : un seul appel de dessin instancié. */
export class ParticleBatch {
  /**
   * @param {{map: import('three').Texture, additive: boolean, capacity: number, name?: string}} o
   */
  constructor(o) {
    this.capacity = o.capacity;
    const geo = new InstancedBufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array([
      -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
    geo.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.center = new InstancedBufferAttribute(new Float32Array(o.capacity * 3), 3).setUsage(DynamicDrawUsage);
    this.color = new InstancedBufferAttribute(new Float32Array(o.capacity * 4), 4).setUsage(DynamicDrawUsage);
    this.size = new InstancedBufferAttribute(new Float32Array(o.capacity * 2), 2).setUsage(DynamicDrawUsage);
    geo.setAttribute('iCenter', this.center);
    geo.setAttribute('iColor', this.color);
    geo.setAttribute('iSize', this.size);
    geo.instanceCount = 0;
    this.geometry = geo;
    this.mesh = new Mesh(geo, createParticleMaterial(o.map, o.additive));
    this.mesh.name = o.name || 'Particles';
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.emitters = [];
    this.alive = 0;
    this._used = 0;
  }

  /** Crée un émetteur dont les particules sont dessinées par ce lot. */
  createEmitter(cfg) {
    const e = new ParticleEmitter(cfg);
    if (this._used + e.amount > this.capacity) throw new Error('ParticleBatch : capacité dépassée');
    this._used += e.amount;
    this.emitters.push(e);
    return e;
  }

  update(dt) {
    let n = 0;
    for (let i = 0; i < this.emitters.length; i++) n = this.emitters[i].update(dt, this, n);
    this.alive = n;
    this.geometry.instanceCount = n;
    this.mesh.visible = n > 0;
    if (n > 0) {
      // tampons de quelques Ko : envoi complet, plus simple qu'une plage de mise à jour
      this.center.needsUpdate = true;
      this.color.needsUpdate = true;
      this.size.needsUpdate = true;
    }
  }

  killAll() {
    for (const e of this.emitters) e.kill();
    this.alive = 0;
    this.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }

  dispose() {
    this.geometry.dispose();
    this.mesh.material.dispose();
  }
}

/** Courbe Godot à 2 points de tangentes nulles : interpolation d'Hermite (lissée). */
export function hermiteCurve(y0, y1) {
  return (t) => y0 + (y1 - y0) * t * t * (3 - 2 * t);
}

/** Effets d'impact du combat. */
export class Vfx {
  /** @param {number|object} quality niveau (0..3) ou profil */
  constructor(quality) {
    const prof = profileFor(quality);
    this.profile = prof;
    this.object3d = new Group();
    this.object3d.name = 'Vfx';
    const q = prof.particles;
    const sparkAmount = Math.max(4, Math.trunc(16 * q));
    const dustAmount = Math.max(4, Math.trunc(14 * q));
    this._sparkBatch = new ParticleBatch({ map: sparkTexture(), additive: true, capacity: 6 * sparkAmount, name: 'Sparks' });
    this._dustBatch = new ParticleBatch({ map: softDot(), additive: false, capacity: 5 * dustAmount, name: 'Dust' });
    this._sparks = [];
    this._dusts = [];
    for (let i = 0; i < 6; i++) {
      this._sparks.push(this._sparkBatch.createEmitter({
        amount: sparkAmount, lifetime: 0.35, oneShot: true, explosiveness: 1.0,
        direction: [0, 0, 1], spread: 180.0, velMin: 2.5, velMax: 6.5, gravity: [0, -6, 0],
        dampMin: 4.0, dampMax: 8.0, scaleMin: 0.6, scaleMax: 1.4, quad: [0.14, 0.14],
        ramp: [[1, 1, 0.9, 1], [1, 0.5, 0.1, 0]],
      }));
    }
    const dustCurve = hermiteCurve(0.4, 1.0);
    for (let i = 0; i < 5; i++) {
      this._dusts.push(this._dustBatch.createEmitter({
        amount: dustAmount, lifetime: 0.9, oneShot: true, explosiveness: 0.9,
        direction: [0, 0.3, 0], spread: 90.0, flatness: 0.7, velMin: 1.0, velMax: 2.8,
        gravity: [0, 0.4, 0], dampMin: 2.0, dampMax: 3.5, scaleMin: 1.0, scaleMax: 2.2,
        scaleCurve: dustCurve, quad: [0.35, 0.35],
        ramp: [[0.75, 0.68, 0.58, 0.55], [0.6, 0.55, 0.5, 0.0]],
      }));
    }
    this.object3d.add(this._sparkBatch.mesh, this._dustBatch.mesh);
    // anneaux (quad horizontal 2 x 2) et sphères (rayon 1)
    const ringGeo = toGodotPlaneUv(new PlaneGeometry(2, 2));
    ringGeo.rotateX(-Math.PI / 2);
    const sphereGeo = new SphereGeometry(1.0, 16, 9);
    this._rings = [];
    this._bursts = [];
    for (let i = 0; i < 4; i++) this._rings.push(this._makeFxMesh(ringGeo, FxMode.RING));
    for (let i = 0; i < 4; i++) this._bursts.push(this._makeFxMesh(sphereGeo, FxMode.SPHERE));
    this._iSpark = 0;
    this._iDust = 0;
    this._iRing = 0;
    this._iBurst = 0;
    this._light = null;
    /** Diagnostic (banc, off=light) : lumière laissée dans le rendu au repos, comme au départ. */
    this.keepImpactLight = false;
    this._lightT = 0;
    if (prof.lights >= 3) {
      // OmniLight3D : portée 4 m, atténuation 1, éteinte au repos (énergie 0)
      this._light = new PointLight(0xffffff, 0, 4.0, 1.0);
      this._light.name = 'ImpactLight';
      this._light.castShadow = false;
      // CORRECTION n°4 : une lumière d'intensité 0 coûte quand même (chaque pixel éclairé la
      // calcule). Elle est donc RETIRÉE du rendu au repos (visible = false) et allumée le temps
      // de l'éclair. Les deux variantes de shaders (avec / sans) sont compilées au chargement.
      this._light.visible = false;
      this.object3d.add(this._light);
    }
  }

  _makeFxMesh(geo, mode) {
    const mesh = new Mesh(geo, createFxMaterial(mode));
    mesh.castShadow = false;
    mesh.visible = false;
    this.object3d.add(mesh);
    return { mesh, t: 0, dur: 1, s0: 1, s1: 1, active: false };
  }

  /** Mode diagnostic : garder la lumière d'impact dans le rendu même éteinte (version de départ). */
  setKeepImpactLight(on) {
    this.keepImpactLight = !!on;
    if (this._light && this._lightT <= 0) this._light.visible = this.keepImpactLight;
  }

  /** Étincelles d'impact (+ éclair de lumière en profil élevé). */
  spark(pos, color = [1, 0.8, 0.4], big = false) {
    const e = this._sparks[this._iSpark];
    this._iSpark = (this._iSpark + 1) % this._sparks.length;
    e.setPosition(pos.x, pos.y, pos.z);
    e.scaleMax = big ? 2.2 : 1.4;
    e.velMax = big ? 8.0 : 6.0;
    const r = cr(color);
    const g = cg(color);
    const b = cb(color);
    // Color.lightened(0,6) -> Color(color, 0)
    const r0 = e.ramp[0];
    const r1 = e.ramp[1];
    r0[0] = r + (1 - r) * 0.6; r0[1] = g + (1 - g) * 0.6; r0[2] = b + (1 - b) * 0.6; r0[3] = 1;
    r1[0] = r; r1[1] = g; r1[2] = b; r1[3] = 0;
    e.restart();
    if (this._light) {
      this._light.position.set(pos.x, pos.y, pos.z);
      srgbColor(color, 1, this._light.color);
      this._light.intensity = (big ? 3.0 : 1.6) * Math.PI;
      this._light.visible = true;
      this._lightT = 0.12;
    }
  }

  /** Nuage de poussière au sol. */
  dust(pos, big = false) {
    const e = this._dusts[this._iDust];
    this._iDust = (this._iDust + 1) % this._dusts.length;
    e.setPosition(pos.x, 0.05, pos.z);
    e.velMax = big ? 4.0 : 2.5;
    e.restart();
  }

  /** Onde de choc au sol (anneau qui s'étend). y vaut 0,03 s'il n'est pas fourni. */
  ring(pos, color, radius = 2.0, duration = 0.45) {
    const it = this._rings[this._iRing];
    this._iRing = (this._iRing + 1) % this._rings.length;
    this._start(it, pos.x, pos.y ?? 0.03, pos.z, color, 0.15, radius, duration);
  }

  /** Explosion d'énergie (sphère fresnel qui gonfle). */
  burst(pos, color, radius = 1.2, duration = 0.35) {
    const it = this._bursts[this._iBurst];
    this._iBurst = (this._iBurst + 1) % this._bursts.length;
    this._start(it, pos.x, pos.y, pos.z, color, 0.2, radius, duration);
  }

  _start(it, x, y, z, color, s0, s1, dur) {
    const mesh = it.mesh;
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(s0);
    mesh.visible = true;
    const u = mesh.material.uniforms;
    srgbColor(color, 1, u.color.value);
    u.alpha.value = 1.0;
    it.t = 0;
    it.dur = dur;
    it.s0 = s0;
    it.s1 = s1;
    it.active = true;
  }

  _tickFx(list, dt) {
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (!it.active) continue;
      it.t += dt;
      const t = it.t / it.dur;
      if (t >= 1.0) {
        it.active = false;
        it.mesh.visible = false;
        continue;
      }
      const e = 1.0 - Math.pow(1.0 - t, 3.0);
      it.mesh.scale.setScalar(it.s0 + (it.s1 - it.s0) * e);
      it.mesh.material.uniforms.alpha.value = 1.0 - t;
    }
  }

  update(dt) {
    const t0 = Profiler.t();
    this._sparkBatch.update(dt);
    this._dustBatch.update(dt);
    this._tickFx(this._rings, dt);
    this._tickFx(this._bursts, dt);
    if (this._light && this._lightT > 0) {
      this._lightT -= dt;
      if (this._lightT <= 0) { this._light.intensity = 0; this._light.visible = this.keepImpactLight; }
    }
    Profiler.add('vfx', t0);
  }

  /** Efface tous les effets en cours (changement de manche, retour au menu). */
  reset() {
    this._sparkBatch.killAll();
    this._dustBatch.killAll();
    for (const list of [this._rings, this._bursts]) {
      for (const it of list) {
        it.active = false;
        it.mesh.visible = false;
      }
    }
    if (this._light) { this._light.intensity = 0; this._lightT = 0; this._light.visible = this.keepImpactLight; }
  }

  dispose() {
    this._sparkBatch.dispose();
    this._dustBatch.dispose();
    const geos = new Set();
    for (const it of this._rings.concat(this._bursts)) {
      geos.add(it.mesh.geometry);
      it.mesh.material.dispose();
    }
    for (const g of geos) g.dispose();
    if (this.object3d.parent) this.object3d.parent.remove(this.object3d);
  }
}
