// Générateur pseudo-aléatoire déterministe (mulberry32) : tests reproductibles.
export class Rng {
  constructor(seed = 243) { this.s = seed >>> 0; }
  seed(v) { this.s = v >>> 0; }
  next() {
    this.s = (this.s + 0x6d2b79f5) >>> 0;   // état borné à 32 bits
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a, b) { return a + (b - a) * this.next(); }
  int(a, b) { return a + Math.floor(this.next() * (b - a + 1)); }
}
