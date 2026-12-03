// Formes procédurales des accessoires (port de scripts/visual/mesh_factory.gd) :
// surfaces de révolution à section elliptique (ellipsoïdes, calottes) et tores.
// Les géométries sont mises en cache et partagées entre combattants (jamais libérées
// par une vue : elles appartiennent au cache du module).
//
// Godot considère les faces avant dans le sens HORAIRE, Three.js dans le sens
// ANTI-HORAIRE : l'ordre des indices est donc inversé par rapport au script d'origine.
import * as THREE from 'three';

const cache = new Map();

/**
 * Surface de révolution. profile : tableau de [y, rx, rz] ; u = angle, v = position
 * le long du profil (mêmes UV que Godot), normales lissées.
 * @param {string} key clé de cache
 * @param {number[][]} profile
 * @param {number} [segments]
 * @param {number} [zShift]
 */
export function lathe(key, profile, segments = 14, zShift = 0) {
  const hit = cache.get(key);
  if (hit) return hit;
  const rings = profile.length;
  const y0 = profile[0][0];
  const y1 = profile[rings - 1][0];
  const span = Math.abs(y1 - y0);
  const pos = new Float32Array(rings * (segments + 1) * 3);
  const uv = new Float32Array(rings * (segments + 1) * 2);
  let p = 0;
  let q = 0;
  for (let r = 0; r < rings; r++) {
    const [py, rx, rz] = profile[r];
    for (let s = 0; s <= segments; s++) {
      const a = (Math.PI * 2 * s) / segments;
      pos[p++] = Math.cos(a) * rx;
      pos[p++] = py;
      pos[p++] = Math.sin(a) * rz + zShift * rz;
      uv[q++] = s / segments;
      uv[q++] = Math.abs(py - y0) / Math.max(span, 0.001);
    }
  }
  const idx = [];
  for (let r = 0; r < rings - 1; r++) {
    for (let s = 0; s < segments; s++) {
      const i0 = r * (segments + 1) + s;
      const i1 = i0 + 1;
      const i2 = i0 + segments + 1;
      const i3 = i2 + 1;
      // ordre inversé par rapport à Godot (faces avant anti-horaires en Three.js)
      if (y1 < y0) idx.push(i0, i1, i2, i1, i3, i2);
      else idx.push(i0, i2, i1, i1, i2, i3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  cache.set(key, g);
  return g;
}

/** Ellipsoïde (rx, ry, rz). */
export function ellipsoid(rx, ry, rz, segments = 14, rings = 10) {
  const key = `ell_${rx.toFixed(3)}_${ry.toFixed(3)}_${rz.toFixed(3)}_${segments}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const prof = [];
  for (let i = 0; i <= rings; i++) {
    const a = (Math.PI * i) / rings;
    prof.push([Math.cos(a) * ry, Math.sin(a) * rx + 0.0005, Math.sin(a) * rz + 0.0005]);
  }
  return lathe(key, prof, segments);
}

/** Calotte (haut d'ellipsoïde) : cheveux, masques. `cut` = cosinus de l'angle de coupe. */
export function dome(rx, ry, rz, cut, segments = 16) {
  const key = `dome_${rx.toFixed(3)}_${ry.toFixed(3)}_${rz.toFixed(3)}_${cut.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const prof = [];
  const rings = 8;
  const aMax = Math.acos(Math.min(Math.max(cut, -1), 1));
  for (let i = 0; i <= rings; i++) {
    const a = (aMax * i) / rings;
    prof.push([Math.cos(a) * ry, Math.sin(a) * rx + 0.0005, Math.sin(a) * rz + 0.0005]);
  }
  prof.reverse();
  return lathe(key, prof, segments);
}

/** Tore horizontal (plan XZ) de rayon r, épaisseur thick, étiré par sx / sz. */
export function torus(r, thick, sx = 1, sz = 1) {
  const key = `torus_${r.toFixed(3)}_${thick.toFixed(3)}_${sx.toFixed(2)}_${sz.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const seg = 20;
  const sides = 6;
  const n = (seg + 1) * (sides + 1);
  const pos = new Float32Array(n * 3);
  const nor = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  let k = 0;
  for (let i = 0; i <= seg; i++) {
    const a = (Math.PI * 2 * i) / seg;
    for (let j = 0; j <= sides; j++) {
      const b = (Math.PI * 2 * j) / sides;
      const cx = Math.cos(a) * sx * r;
      const cz = Math.sin(a) * sz * r;
      const nx = Math.cos(a) * Math.cos(b);
      const ny = Math.sin(b);
      const nz = Math.sin(a) * Math.cos(b);
      nor[k * 3] = nx; nor[k * 3 + 1] = ny; nor[k * 3 + 2] = nz;
      pos[k * 3] = cx + nx * thick; pos[k * 3 + 1] = ny * thick; pos[k * 3 + 2] = cz + nz * thick;
      uv[k * 2] = i / seg; uv[k * 2 + 1] = j / sides;
      k++;
    }
  }
  const idx = [];
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < sides; j++) {
      const i0 = i * (sides + 1) + j;
      const i1 = i0 + 1;
      const i2 = i0 + sides + 1;
      const i3 = i2 + 1;
      idx.push(i0, i1, i2, i1, i3, i2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  cache.set(key, g);
  return g;
}
