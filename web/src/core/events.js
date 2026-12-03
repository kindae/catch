// Émetteur d'évènements minimal (logique -> présentation).
export class Emitter {
  constructor() { this._h = new Map(); }
  on(name, fn) {
    if (!this._h.has(name)) this._h.set(name, []);
    this._h.get(name).push(fn);
    return () => this.off(name, fn);
  }
  off(name, fn) {
    const l = this._h.get(name);
    if (l) { const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); }
  }
  emit(name, a, b, c) {
    const l = this._h.get(name);
    if (l) for (let i = 0; i < l.length; i++) l[i](a, b, c);
  }
}
