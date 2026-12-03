// IA de combat. Port de scripts/ai/fighter_ai.gd.
// Produit des FighterCmd comme un joueur (mêmes règles, aucune triche sur la frame data).
// Perception retardée selon la difficulté (temps de réaction), gestion de la distance,
// défense, esquive, combos, prises, punitions, énergie.
// Les tirages aléatoires passent par un Rng (graine paramétrable) : combats reproductibles.
import { Vec3 } from '../core/vec3.js';
import { Rng } from '../core/rng.js';
import { FighterCmd, S, ULT_MOVE } from './fighter.js';

/** Longueur dans le plan XZ (Math.hypot alloue à chaque appel dans V8 : évité dans les boucles chaudes). */
const flatLen = (x, z) => Math.sqrt(x * x + z * z);

export const Level = Object.freeze({ EASY: 0, NORMAL: 1, HARD: 2, MASTER: 3 });
export const LEVEL_NAMES = Object.freeze(['Facile', 'Normal', 'Difficile', 'Maître']);

export const PROFILES = Object.freeze([
  { react: 26, block: 0.18, dodge: 0.08, aggr: 0.35, combo: 0.25, punish: 0.1,
    grab: 0.12, tech: 0.05, power: 0.25, mash: 0.08, think: 18, parry: 0.0 },
  { react: 16, block: 0.42, dodge: 0.25, aggr: 0.55, combo: 0.55, punish: 0.4,
    grab: 0.3, tech: 0.22, power: 0.5, mash: 0.18, think: 12, parry: 0.05 },
  { react: 10, block: 0.65, dodge: 0.45, aggr: 0.68, combo: 0.8, punish: 0.7,
    grab: 0.5, tech: 0.45, power: 0.7, mash: 0.3, think: 8, parry: 0.15 },
  { react: 6, block: 0.82, dodge: 0.65, aggr: 0.78, combo: 0.95, punish: 0.92,
    grab: 0.65, tech: 0.7, power: 0.85, mash: 0.45, think: 5, parry: 0.3 },
]);

/** Instantané observable de l'adversaire (ce que verrait un joueur). */
class Snapshot {
  constructor() {
    this.state = S.IDLE;
    this.startup = false;
    this.recovery = false;
    this.attacking = false;
    this.casting = false;
    this.grab = false;
    this.blocking = false;
    this.lying = false;
    this.ult = false;
    this.dist = 0;
    this.hp = 1;
    this.air = false;
  }
}

export class FighterAI {
  /**
   * @param {import('./fighter.js').Fighter} fighter
   * @param {number} level 0 Facile, 1 Normal, 2 Difficile, 3 Maître
   * @param {Rng} [rng] générateur (graine aléatoire par défaut, comme randomize() de Godot)
   */
  constructor(fighter, level, rng) {
    this.me = fighter;
    this.level = Math.min(Math.max(level | 0, 0), 3);
    this.p = PROFILES[this.level];
    this.enabled = true;
    /** Mode mannequin (entraînement) : 0 = IA, 1 = immobile, 2 = garde, 3 = esquive */
    this.dummyMode = 0;
    this.rng = rng ?? new Rng((Math.random() * 4294967296) >>> 0);

    // Historique des instantanés (tampon circulaire : retard de perception de `react` ticks)
    this._histCap = this.p.react + 1;
    this._hist = [];
    for (let i = 0; i < this._histCap; i++) this._hist.push(new Snapshot());
    this._histWrite = 0;
    this._histCount = 0;

    this._think = 0;
    this._intent = 'approach';
    this._strafe = 1.0;
    this._holdBlock = 0;
    this._cmd = new FighterCmd();
    this._pendingChain = '';
    this._fwd = new Vec3();
    this._side = new Vec3();
  }

  /** Enregistre l'instantané courant et renvoie le plus ancien (ce que l'IA « voit »). */
  _observe() {
    const me = this.me;
    const o = me.opponent;
    const s = this._hist[this._histWrite];
    s.state = o.state;
    s.startup = o.inStartup();
    s.recovery = o.inRecovery();
    s.attacking = o.state === S.ATTACK || o.state === S.CAST || o.state === S.GRAB_TRY;
    s.casting = o.state === S.CAST;
    s.grab = o.state === S.GRAB_TRY;
    s.blocking = o.state === S.BLOCK;
    s.lying = o.canBePinned();
    s.ult = o.state === S.ATTACK && o.move === ULT_MOVE;
    s.dist = me.flatDist(o);
    s.hp = o.hpRatio();
    s.air = o.position.y > 0.1;
    this._histWrite = (this._histWrite + 1) % this._histCap;
    if (this._histCount < this._histCap) this._histCount += 1;
    return this._oldest();
  }

  _oldest() {
    return this._hist[(this._histWrite - this._histCount + this._histCap) % this._histCap];
  }

  /**
   * Commande de ce tick. L'objet renvoyé est réutilisé d'un tick à l'autre.
   * @param {import('./projectile.js').Projectile[]} projectiles
   */
  nextCmd(projectiles) {
    const cmd = this._cmd;
    const me = this.me;
    const p = this.p;
    const rng = this.rng;
    cmd.clear();
    if (!this.enabled || me.opponent === null) return cmd;
    const seen = this._observe();
    if (this.dummyMode !== 0) return this._dummy(seen);
    switch (me.state) {
      case S.GRABBED:
        if (me.sframe <= 10 && me.sframe === Math.trunc(p.react * 0.5) && rng.next() < p.tech) cmd.press('grab');
        return cmd;
      case S.PINNED:
        if (rng.next() < p.mash) cmd.press('punch');
        return cmd;
      case S.KNOCKDOWN:
        if (rng.next() < 0.05) cmd.press('punch');
        return cmd;
      case S.ATTACK:
        this._continueCombo();
        return cmd;
    }
    if (!me.isNeutral() && me.state !== S.JUMP) return cmd;
    const d = seen.dist;
    const toOpp = me.fwd(this._fwd);
    const side = me.right(this._side);
    // --- défense : projectiles
    for (let i = 0; i < projectiles.length; i++) {
      const proj = projectiles[i];
      if (proj.ownerF !== me && proj.alive) {
        const dd = flatLen(proj.pos.x - me.position.x, proj.pos.z - me.position.z);
        if (dd < 3.2 && rng.next() < p.dodge * 0.25) {
          cmd.dir.copy(side).scale(this._strafe);
          cmd.press('dodge');
          return cmd;
        }
        if (dd < 2.2 && rng.next() < p.block * 0.3) {
          cmd.block = true;
          return cmd;
        }
      }
    }
    // --- défense : attaques vues (avec retard de réaction)
    if (seen.ult && d < 4.5 && rng.next() < p.dodge) {
      cmd.dir.copy(side).scale(this._strafe);
      cmd.press('dodge');
      return cmd;
    }
    if (seen.attacking && seen.startup && d < 2.2 && !seen.grab) {
      if (this._holdBlock > 0 || rng.next() < p.block * 0.35) {
        this._holdBlock = 14;
      } else if (rng.next() < p.dodge * 0.08) {
        cmd.dir.copy(side).scale(this._strafe);
        cmd.press('dodge');
        return cmd;
      }
    }
    if (this._holdBlock > 0) {
      this._holdBlock -= 1;
      cmd.block = true;
      if (rng.next() < p.parry * 0.1) cmd.block = false;
      return cmd;
    }
    // --- punition : adversaire en récupération proche
    if (seen.recovery && d < 1.6 && rng.next() < p.punish * 0.4) {
      this._attack(d, true);
      return cmd;
    }
    // --- adversaire au sol : tombé
    if (seen.lying && d < 1.9 && seen.hp < 0.4 && rng.next() < 0.3) {
      cmd.press('grab');
      return cmd;
    }
    // --- énergie
    if (me.energy >= 100.0 && !me.transformed && d > 1.6 && rng.next() < p.power * 0.08) {
      cmd.press('ultimate');
      return cmd;
    }
    if (me.transformed && d < 3.6 && d > 1.0 && rng.next() < p.power * 0.04) {
      cmd.press('ultimate');
      return cmd;
    }
    const pw = me.data.power;
    if (pw && me.energy >= pw.energyCost && me.powerCd === 0 && d > 1.9 && rng.next() < p.power * 0.06) {
      cmd.press('power');
      return cmd;
    }
    // --- décision périodique
    this._think -= 1;
    if (this._think <= 0) {
      this._think = p.think + rng.int(0, p.think);
      this._decide(d);
    }
    switch (this._intent) {
      case 'approach':
        cmd.dir.copy(toOpp);
        if (d < 1.25) this._intent = 'attack';
        break;
      case 'retreat':
        cmd.dir.copy(toOpp).scale(-1);
        break;
      case 'circle': {
        const k = d > 1.6 ? 0.4 : -0.2;
        cmd.dir.copy(side).scale(this._strafe).addScaled(toOpp, k);
        break;
      }
      case 'wait':
        if (d > 1.9) cmd.dir.copy(toOpp).scale(0.6);
        break;
      case 'attack':
        if (d < 1.35) {
          this._attack(d, false);
          this._intent = 'wait';
        } else {
          cmd.dir.copy(toOpp);
        }
        break;
      case 'jump_in':
        if (d < 3.2 && d > 1.6) {
          cmd.dir.copy(toOpp);
          cmd.press('jump');
          this._intent = 'air';
        } else {
          cmd.dir.copy(toOpp);
        }
        break;
      // 'air' : rien (on attend l'atterrissage)
    }
    if (me.state === S.JUMP && me.sframe > 10 && d < 1.6) cmd.press(rng.next() < 0.6 ? 'kick' : 'punch');
    return cmd;
  }

  _decide(d) {
    const p = this.p;
    const rng = this.rng;
    const r = rng.next();
    if (this.me.exhausted) {
      this._intent = 'retreat';
      return;
    }
    if (d > 2.2) {
      if (r < p.aggr) {
        this._intent = 'approach';
      } else if (r < p.aggr + 0.1) {
        this._intent = 'jump_in';
      } else {
        this._intent = 'circle';
        this._strafe = rng.next() < 0.4 ? -this._strafe : this._strafe;
      }
    } else if (r < p.aggr) {
      this._intent = 'attack';
    } else if (r < p.aggr + 0.15) {
      this._intent = 'circle';
    } else if (r < p.aggr + 0.25) {
      this._intent = 'retreat';
    } else {
      this._intent = 'wait';
    }
  }

  _attack(d, punish) {
    const p = this.p;
    const rng = this.rng;
    const cmd = this._cmd;
    const me = this.me;
    let r = rng.next();
    const oppBlocking = this._oldest().blocking;
    if ((oppBlocking && r < p.grab) || (!oppBlocking && r < p.grab * 0.25)) {
      if (d < 1.1) {
        if (rng.next() < 0.5) me.fwd(cmd.dir);
        cmd.press('grab');
        return;
      }
    }
    r = rng.next();
    if (punish && r < 0.5) {
      cmd.press('punch');
      this._pendingChain = 'punch';
      return;
    }
    if (r < 0.4) {
      cmd.press('punch');
      this._pendingChain = rng.next() < 0.6 ? 'punch' : 'kick';
    } else if (r < 0.7) {
      cmd.press('kick');
      this._pendingChain = 'kick';
    } else if (r < 0.85) {
      me.fwd(cmd.dir);
      cmd.press('punch');
      this._pendingChain = '';
    } else {
      me.fwd(cmd.dir);
      cmd.press('kick');
      this._pendingChain = '';
    }
  }

  _continueCombo() {
    const me = this.me;
    const m = me.move;
    const rng = this.rng;
    if (m === null || !m.hasChain() || this._pendingChain === '') return;
    if (me.sframe === m.startup + m.active - 1) {
      if ((me.moveConnected || rng.next() < 0.4) && rng.next() < this.p.combo) {
        if (this._pendingChain in m.chain) {
          this._cmd.press(this._pendingChain);
          const keys = Object.keys(m.chain);
          this._pendingChain = keys[rng.int(0, keys.length - 1)];
        }
      } else {
        this._pendingChain = '';
      }
    }
  }

  _dummy(seen) {
    const cmd = this._cmd;
    const me = this.me;
    switch (this.dummyMode) {
      case 2:
        cmd.block = true;
        break;
      case 3:
        if (seen.attacking && seen.startup && seen.dist < 2.0 && me.isNeutral()) {
          me.right(cmd.dir);
          cmd.press('dodge');
        }
        break;
    }
    return cmd;
  }
}
