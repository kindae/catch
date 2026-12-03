// Visuels des projectiles mystiques : orbes (sphère fresnel + traînée) et ondes de choc au
// sol (anneau elliptique + flammes). Port de la partie visuelle de scripts/combat/match.gd
// (_build_pools, spawn_power, _update_projectiles) : réserves fixes de 4 orbes et 3 ondes,
// rien n'est créé pendant le combat. Piloté par les événements de Match :
// projectile_spawn -> spawn(pr), projectile_end -> end(pr), et update(dt) à chaque image.
import { Group, Mesh, SphereGeometry, PlaneGeometry } from 'three';
import { Profiler } from '../perf/profiler.js';
import { profileFor } from './quality.js';
import { softDot } from './fx-textures.js';
import { ParticleBatch } from './vfx.js';
import { createFxMaterial, FxMode } from './shaders/fx-add.js';
import { srgbColor, toGodotPlaneUv } from './shaders/common.js';

export class ProjectileView {
  /** @param {number|object} quality niveau (0..3) ou profil */
  constructor(quality) {
    const prof = profileFor(quality);
    const q = prof.particles;
    this.object3d = new Group();
    this.object3d.name = 'Projectiles';
    const trailAmount = Math.max(1, Math.trunc(24 * q));
    const flameAmount = Math.max(1, Math.trunc(30 * q));
    // traînées et flammes partagent le même matériau additif dans Godot : un seul lot
    this._batch = new ParticleBatch({
      map: softDot(), additive: true, capacity: 4 * trailAmount + 3 * flameAmount, name: 'ProjectileTrails',
    });
    this.object3d.add(this._batch.mesh);
    const orbGeo = new SphereGeometry(0.28, 16, 9);
    const waveGeo = toGodotPlaneUv(new PlaneGeometry(1.4, 0.9));
    waveGeo.rotateX(-Math.PI / 2);
    this._orbs = [];
    this._waves = [];
    for (let i = 0; i < 4; i++) {
      this._orbs.push(this._makeItem(orbGeo, FxMode.SPHERE, {
        amount: trailAmount, lifetime: 0.35, gravity: [0, 0, 0], velMin: 0.2, velMax: 0.8,
        spread: 180, quad: [0.18, 0.18],
      }));
    }
    for (let i = 0; i < 3; i++) {
      this._waves.push(this._makeItem(waveGeo, FxMode.RING, {
        amount: flameAmount, lifetime: 0.5, boxExtents: [0.6, 0.05, 0.2], direction: [0, 1, 0],
        spread: 20, gravity: [0, 3, 0], velMin: 1.0, velMax: 2.5, quad: [0.25, 0.35],
      }));
    }
  }

  _makeItem(geo, mode, trailCfg) {
    const mesh = new Mesh(geo, createFxMaterial(mode));
    mesh.castShadow = false;
    mesh.visible = false;
    this.object3d.add(mesh);
    return { mesh, trail: this._batch.createEmitter(trailCfg), pr: null };
  }

  /** Événement projectile_spawn : attache un visuel libre de la réserve au projectile. */
  spawn(pr) {
    const pool = pr.isGround() ? this._waves : this._orbs;
    let it = null;
    for (let i = 0; i < pool.length; i++) {
      if (!pool[i].mesh.visible) { it = pool[i]; break; }
    }
    if (!it) return;       // réserve épuisée : comme dans Godot, le projectile n'a pas de visuel
    pr.visual = it;
    it.pr = pr;
    const mesh = it.mesh;
    const p = pr.power;
    mesh.visible = true;
    mesh.position.set(pr.pos.x, pr.pos.y, pr.pos.z);
    const u = mesh.material.uniforms;
    srgbColor(p.color, 1, u.color.value);
    u.alpha.value = 1.0;
    mesh.scale.setScalar(pr.ownerF && pr.ownerF.transformed ? 1.6 : 1.0);
    // onde au sol : look_at(position + dir) -> -Z local orienté selon la direction
    if (pr.isGround()) mesh.rotation.set(0, Math.atan2(-pr.dir.x, -pr.dir.z), 0);
    else mesh.rotation.set(0, 0, 0);
    const c = it.trail.color;
    c[0] = Array.isArray(p.color) ? p.color[0] : p.color.r;
    c[1] = Array.isArray(p.color) ? p.color[1] : p.color.g;
    c[2] = Array.isArray(p.color) ? p.color[2] : p.color.b;
    c[3] = 1;
    this._syncEmitter(it);
    it.trail.emitting = true;
  }

  /** Événement projectile_end : cache le visuel ; la traînée finit de s'éteindre. */
  end(pr) {
    const it = pr.visual;
    if (it && it.pr === pr) {
      it.mesh.visible = false;
      it.trail.emitting = false;
      it.pr = null;
    }
    pr.visual = null;
  }

  _syncEmitter(it) {
    it.mesh.updateWorldMatrix(true, false);
    it.trail.matrix.copy(it.mesh.matrixWorld);
  }

  _follow(list) {
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      const pr = it.pr;
      if (!pr) continue;
      it.mesh.position.set(pr.pos.x, pr.pos.y, pr.pos.z);
      this._syncEmitter(it);
    }
  }

  update(dt) {
    const t0 = Profiler.t();
    this._follow(this._orbs);
    this._follow(this._waves);
    this._batch.update(dt);
    Profiler.add('vfx', t0);
  }

  /** Cache tout (fin de manche, retour au menu). */
  reset() {
    for (const list of [this._orbs, this._waves]) {
      for (const it of list) {
        if (it.pr) it.pr.visual = null;
        it.pr = null;
        it.mesh.visible = false;
      }
    }
    this._batch.killAll();
  }

  dispose() {
    this._batch.dispose();
    const geos = new Set();
    for (const it of this._orbs.concat(this._waves)) {
      geos.add(it.mesh.geometry);
      it.mesh.material.dispose();
    }
    for (const g of geos) g.dispose();
    if (this.object3d.parent) this.object3d.parent.remove(this.object3d);
  }
}
