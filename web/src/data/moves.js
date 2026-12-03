// Données des coups (frame data) et des pouvoirs mystiques.
// Port de scripts/data/move_data.gd, scripts/data/power_data.gd et
// scripts/fighters/base_moves.gd. Purement logique : aucune référence au rendu.
// Les durées sont exprimées en frames logiques (60 par seconde).
// Les couleurs sont des tableaux [r, g, b] dans 0..1.
import { Vec3 } from '../core/vec3.js';

// ------------------------------------------------------------------ couleurs
/** Équivalent de Color.lightened() de Godot (nouveau tableau). */
export function colorLightened(c, amount) {
  return [c[0] + (1 - c[0]) * amount, c[1] + (1 - c[1]) * amount, c[2] + (1 - c[2]) * amount];
}
/** Équivalent de Color.darkened() de Godot (nouveau tableau). */
export function colorDarkened(c, amount) {
  return [c[0] * (1 - amount), c[1] * (1 - amount), c[2] * (1 - amount)];
}

// ------------------------------------------------------------------ coups
export class MoveData {
  /** @param {Partial<MoveData>} [o] valeurs à surcharger */
  constructor(o = {}) {
    this.id = '';
    this.displayName = '';
    /** Identifiant d'animation dans AnimLib (le rendu lit cet identifiant). */
    this.anim = 'jab';
    this.startup = 6;
    this.active = 3;
    this.recovery = 12;
    this.damage = 8.0;
    this.staminaCost = 4.0;
    this.hitStun = 16;
    this.blockStun = 10;
    /** Recul infligé à la cible (mètres). */
    this.push = 0.25;
    /** Centre de la hitbox dans le repère local de l'attaquant (-Z = vers l'avant). */
    this.hitboxOffset = new Vec3(0, 1.45, -0.75);
    this.hitboxRadius = 0.22;
    /** Distance parcourue vers l'avant pendant startup + active. */
    this.lunge = 0.0;
    /** Projette la cible au sol (knockdown). */
    this.launches = false;
    this.launchVelocity = new Vec3(0, 4.5, 3.0);
    /** Coup aérien (exécuté pendant un saut, actif jusqu'à l'atterrissage). */
    this.aerial = false;
    /** Enchaînements : action -> id du coup suivant (ordre d'insertion conservé). */
    this.chain = {};
    /** Fenêtre d'annulation supplémentaire après la phase active. */
    this.cancelLate = 8;
    this.hitstop = 5;
    this.unblockable = false;
    this.shake = 0.15;
    Object.assign(this, o);
  }

  totalFrames() { return this.startup + this.active + this.recovery; }

  isActive(f) { return f > this.startup && f <= this.startup + this.active; }

  /** Vrai si le coup a au moins un enchaînement. */
  hasChain() {
    for (const _ in this.chain) return true;
    return false;
  }

  /** Copie profonde avec surcharges (équivalent de duplicate_with). */
  duplicateWith(overrides = {}) {
    const m = new MoveData(this);
    m.hitboxOffset = this.hitboxOffset.clone();
    m.launchVelocity = this.launchVelocity.clone();
    m.chain = { ...this.chain };
    return Object.assign(m, overrides);
  }
}

// ------------------------------------------------------------------ pouvoirs
export const PowerKind = Object.freeze({
  SHOCKWAVE: 0, ORB: 1, TELEPORT: 2, SHIELD: 3, FIRE_AURA: 4, POWER_UP: 5, ILLUSION: 6, SPIRIT: 7, BEAM: 8,
});

/** Pouvoir mystique : coût, temps de recharge et moyens de défense. */
export class PowerData {
  constructor(o = {}) {
    this.id = '';
    this.displayName = '';
    this.kind = PowerKind.SHOCKWAVE;
    this.energyCost = 25.0;
    /** Temps de recharge en frames. */
    this.cooldown = 240;
    this.startup = 14;
    this.recovery = 22;
    this.damage = 12.0;
    this.speed = 9.0;
    this.rangeM = 7.0;
    this.width = 0.55;
    this.color = [1.0, 0.55, 0.1];
    /** Texte affiché dans le guide : comment se défendre. */
    this.counterHint = '';
    /** Implémenté dans le prototype ? */
    this.implemented = true;
    Object.assign(this, o);
  }
}

// ------------------------------------------------------------------ jeu de coups commun
const V = (x, y, z) => new Vec3(x, y, z);

/**
 * Jeu de coups commun. Chaque combattant part de cette base et la personnalise
 * (dégâts, vitesse, noms) dans sa propre fiche. Renvoie de nouvelles instances.
 * @returns {Record<string, MoveData>}
 */
export function baseMoves() {
  const moves = {};
  const add = (o) => { moves[o.id] = new MoveData(o); };
  add({ id: 'jab', displayName: 'Direct', anim: 'jab',
    startup: 6, active: 2, recovery: 11, damage: 6.0, staminaCost: 3.0,
    hitStun: 16, blockStun: 9, push: 0.18, hitboxOffset: V(-0.08, 1.5, -0.78),
    hitboxRadius: 0.2, lunge: 0.12, hitstop: 4, shake: 0.08,
    chain: { punch: 'cross', kick: 'kick_mid' } });
  add({ id: 'cross', displayName: 'Crochet', anim: 'cross',
    startup: 8, active: 3, recovery: 14, damage: 8.0, staminaCost: 4.0,
    hitStun: 18, blockStun: 10, push: 0.22, hitboxOffset: V(0.06, 1.48, -0.8),
    hitboxRadius: 0.22, lunge: 0.15, hitstop: 5, shake: 0.1,
    chain: { punch: 'uppercut', kick: 'kick_high' } });
  add({ id: 'uppercut', displayName: 'Uppercut', anim: 'uppercut',
    startup: 11, active: 3, recovery: 22, damage: 11.0, staminaCost: 6.0,
    hitStun: 24, blockStun: 12, push: 0.4, hitboxOffset: V(0.05, 1.45, -0.7),
    hitboxRadius: 0.25, lunge: 0.2, launches: true, launchVelocity: V(0, 6.0, 2.2),
    hitstop: 8, shake: 0.3 });
  add({ id: 'kick_mid', displayName: 'Coup de pied', anim: 'kick_mid',
    startup: 10, active: 3, recovery: 16, damage: 10.0, staminaCost: 5.0,
    hitStun: 20, blockStun: 12, push: 0.35, hitboxOffset: V(0.08, 1.05, -0.9),
    hitboxRadius: 0.25, lunge: 0.1, hitstop: 6, shake: 0.15,
    chain: { kick: 'kick_high' } });
  add({ id: 'kick_high', displayName: 'Pied retourné', anim: 'kick_high',
    startup: 13, active: 3, recovery: 20, damage: 13.0, staminaCost: 7.0,
    hitStun: 24, blockStun: 14, push: 0.5, hitboxOffset: V(0.1, 1.55, -0.88),
    hitboxRadius: 0.27, lunge: 0.15, launches: true, launchVelocity: V(0, 4.5, 3.6),
    hitstop: 8, shake: 0.3 });
  add({ id: 'heavy', displayName: 'Marteau', anim: 'heavy',
    startup: 16, active: 4, recovery: 22, damage: 15.0, staminaCost: 9.0,
    hitStun: 26, blockStun: 16, push: 0.5, hitboxOffset: V(0, 1.35, -0.85),
    hitboxRadius: 0.3, lunge: 0.55, launches: true, launchVelocity: V(0, 3.5, 3.0),
    hitstop: 9, shake: 0.4 });
  add({ id: 'spin_kick', displayName: 'Pied tournoyant', anim: 'spin_kick',
    startup: 14, active: 4, recovery: 20, damage: 14.0, staminaCost: 9.0,
    hitStun: 24, blockStun: 14, push: 0.6, hitboxOffset: V(0, 1.25, -0.92),
    hitboxRadius: 0.3, lunge: 0.35, launches: true, launchVelocity: V(0, 4.0, 4.2),
    hitstop: 8, shake: 0.35 });
  add({ id: 'air_kick', displayName: 'Coup de pied sauté', anim: 'air_kick',
    startup: 5, active: 40, recovery: 10, damage: 11.0, staminaCost: 6.0,
    hitStun: 22, blockStun: 12, push: 0.5, hitboxOffset: V(0, 0.75, -0.7),
    hitboxRadius: 0.3, aerial: true, launches: true, launchVelocity: V(0, 3.0, 3.5),
    hitstop: 7, shake: 0.3 });
  add({ id: 'air_elbow', displayName: 'Coude plongeant', anim: 'air_elbow',
    startup: 6, active: 40, recovery: 10, damage: 9.0, staminaCost: 5.0,
    hitStun: 22, blockStun: 12, push: 0.3, hitboxOffset: V(0, 1.05, -0.55),
    hitboxRadius: 0.3, aerial: true, hitstop: 6, shake: 0.2 });
  return moves;
}

/**
 * Trois tenues par défaut : officielle, de quartier, de champion (à débloquer).
 * @returns {Array<{name:string, trunks:number[], trunks2:number[], boots:number[], accent:number[], pattern:number, unlock:string}>}
 */
export function defaultCostumes(main, second, boots, accent) {
  return [
    { name: 'Tenue officielle', trunks: main, trunks2: second, boots, accent, pattern: 0, unlock: '' },
    { name: 'Tenue de quartier', trunks: colorDarkened(second, 0.15), trunks2: colorLightened(main, 0.1),
      boots: [0.12, 0.12, 0.14], accent: main, pattern: 1, unlock: '' },
    { name: 'Tenue de champion', trunks: [0.95, 0.78, 0.2], trunks2: [0.1, 0.1, 0.12],
      boots: [0.95, 0.78, 0.2], accent: [1, 1, 1], pattern: 2, unlock: 'tournament_win' },
    // Tenues de la boutique (version HTML5) : achetées avec les pièces gagnées en combat.
    // Ajoutées APRÈS les tenues d'origine pour garder leurs numéros (sauvegardes, Godot).
    { name: 'Tenue Zaïre 74', trunks: [0.08, 0.55, 0.25], trunks2: [0.97, 0.84, 0.1],
      boots: [0.08, 0.4, 0.2], accent: [0.9, 0.15, 0.1], pattern: 1, unlock: 'shop', price: 300 },
    { name: 'Tenue Sapeur', trunks: [0.93, 0.42, 0.62], trunks2: [0.97, 0.97, 0.99],
      boots: [0.95, 0.95, 0.98], accent: [0.08, 0.08, 0.1], pattern: 0, unlock: 'shop', price: 500 },
    { name: 'Tenue Nuit de Kin', trunks: [0.06, 0.06, 0.09], trunks2: [0.1, 0.85, 0.95],
      boots: [0.1, 0.1, 0.14], accent: [1.0, 0.2, 0.6], pattern: 2, unlock: 'shop', price: 800 },
  ];
}
