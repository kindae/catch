// Projectile mystique (logique). Port de scripts/combat/projectile.gd.
// Le visuel est géré à part (ProjectileView) via les événements projectile_spawn / projectile_end
// de Match ; `visual` reste à la disposition de la vue pour y accrocher son objet.
import { Vec3 } from '../core/vec3.js';
import { PowerKind } from '../data/moves.js';

export class Projectile {
  constructor() {
    /** @type {import('./fighter.js').Fighter|null} */
    this.ownerF = null;
    /** @type {import('../data/moves.js').PowerData|null} */
    this.power = null;
    this.pos = new Vec3();
    this.dir = new Vec3(0, 0, -1);
    this.traveled = 0.0;
    this.alive = true;
    this.damage = 10.0;
    this.width = 0.5;
    this.speed = 9.0;
    /** Objet visuel attaché par la vue (jamais lu par la logique). */
    this.visual = null;
  }

  setup(o, p) {
    this.ownerF = o;
    this.power = p;
    o.fwd(this.dir);
    this.speed = p.speed * (o.transformed ? 1.2 : 1.0);
    this.width = p.width * (o.transformed ? 1.6 : 1.0);
    this.damage = p.damage * o.dmgMult();
    if (p.kind === PowerKind.SHOCKWAVE) {
      this.pos.copy(o.position).addScaled(this.dir, 0.8);
      this.pos.y = 0.05;
    } else {
      this.pos.copy(o.position).addScaled(this.dir, 0.75);
      this.pos.y += 1.25 * o.data.height;
    }
    return this;
  }

  isGround() { return this.power.kind === PowerKind.SHOCKWAVE; }

  /** Teste le contact avec un combattant. Renvoie true en cas de contact. */
  touches(f) {
    const rx = f.position.x - this.pos.x;
    const rz = f.position.z - this.pos.z;
    const along = rx * this.dir.x + rz * this.dir.z;
    const lx = rx - this.dir.x * along;
    const lz = rz - this.dir.z * along;
    const lateral = Math.sqrt(lx * lx + lz * lz);
    if (Math.abs(along) > 0.35 + this.speed / 60.0) return false;
    if (lateral > this.width + 0.27 * f.data.bulk) return false;
    if (this.isGround()) return f.position.y < 0.35;
    const fy = f.position.y;
    return this.pos.y > fy + 0.2 && this.pos.y < fy + 1.75 * f.data.height;
  }
}
