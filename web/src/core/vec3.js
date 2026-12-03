// Vecteur 3D minimal pour la logique de combat (aucune dépendance à Three.js :
// la logique doit tourner aussi dans Node pour les tests).
// Les méthodes « en place » (add, sub, scale…) modifient l'objet et le renvoient,
// pour éviter de créer des objets dans les boucles chaudes.
export class Vec3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  clone() { return new Vec3(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  addScaled(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
  scale(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
  length() { return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z); }
  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  distanceTo(v) { const dx = this.x - v.x, dy = this.y - v.y, dz = this.z - v.z; return Math.sqrt(dx * dx + dy * dy + dz * dz); }
  normalize() { const l = this.length(); if (l > 1e-9) { this.x /= l; this.y /= l; this.z /= l; } return this; }
  /** Déplace vers `t` d'au plus `delta` (équivalent de move_toward de Godot). */
  moveToward(t, delta) {
    const dx = t.x - this.x, dy = t.y - this.y, dz = t.z - this.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);   // Math.hypot alloue dans V8
    if (d <= delta || d < 1e-9) return this.copy(t);
    const k = delta / d;
    this.x += dx * k; this.y += dy * k; this.z += dz * k;
    return this;
  }
  equals(v) { return this.x === v.x && this.y === v.y && this.z === v.z; }
}

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const moveToward = (a, b, d) => (Math.abs(b - a) <= d ? b : a + Math.sign(b - a) * d);
/** Différence d'angle signée la plus courte (équivalent angle_difference de Godot). */
export function angleDifference(from, to) {
  const d = (to - from) % (Math.PI * 2);
  return ((2 * d) % (Math.PI * 2)) - d;
}
export const DEG = Math.PI / 180;
