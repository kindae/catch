// Logique d'un combattant : machine à états à 60 ticks/s, frame data,
// ressources (vie, endurance, énergie mystique), transformation.
// Port 1:1 de scripts/combat/fighter.gd et scripts/combat/fighter_cmd.gd.
// Aucun code de rendu ici : la vue lit anim / animFrame / animMarks / animFrozen.
//
// Repère : Y vers le haut, un combattant regarde -Z dans son repère local ;
// l'orientation est un seul angle rotY (radians).
import { Vec3, clamp, angleDifference, DEG } from '../core/vec3.js';
import { Emitter } from '../core/events.js';
import { MoveData, PowerKind } from '../data/moves.js';
import { GRAB_SEQS, grabOffsetAt } from '../data/grabs.js';

/** Longueur dans le plan XZ (Math.hypot alloue à chaque appel dans V8 : évité dans les boucles chaudes). */
const flatLen = (x, z) => Math.sqrt(x * x + z * z);

/** États (entiers 0..22, même ordre que l'énumération S de Godot). */
export const S = Object.freeze({
  INTRO: 0, IDLE: 1, WALK: 2, JUMP: 3, ATTACK: 4, BLOCK: 5, BLOCKSTUN: 6, HITSTUN: 7, STAGGER: 8,
  RECOVER: 9, KNOCKDOWN: 10, GETUP: 11, DODGE: 12, GRAB_TRY: 13, GRAB_ATK: 14, GRABBED: 15, CAST: 16,
  TRANSFORM: 17, PIN_ATK: 18, PINNED: 19, KO: 20, VICTORY: 21, DEFEAT: 22,
});
/** Nom de chaque état (index -> nom), pour les rapports. */
export const STATE_NAMES = Object.freeze(Object.keys(S));

export const GRAVITY = 24.0;
export const DT = 1.0 / 60.0;
export const BUFFER = 8;
export const PARRY_WINDOW = 6;
export const WALK_ACCEL = 16.0;
export const WALK_DECEL = 22.0;

/** Charge de l'ultime (coup partagé par tous les combattants transformés). */
export const ULT_MOVE = new MoveData({
  id: 'ult_rush', displayName: 'Charge ultime', anim: 'ult_rush',
  startup: 16, active: 18, recovery: 40, damage: 6.0, hitStun: 30, blockStun: 22, push: 0.6,
  hitboxOffset: new Vec3(0, 1.3, -0.75), hitboxRadius: 0.42, lunge: 3.6, hitstop: 10, shake: 0.5,
  staminaCost: 0.0,
});

/** Tables d'appartenance par état (évite les tableaux temporaires à chaque test). */
function stateSet(...states) {
  const t = new Uint8Array(23);
  for (const s of states) t[s] = 1;
  return t;
}
const INVULNERABLE = stateSet(S.GETUP, S.TRANSFORM, S.INTRO, S.VICTORY, S.DEFEAT, S.GRAB_ATK, S.GRABBED,
  S.PIN_ATK, S.PINNED, S.KO);
const NEUTRAL = stateSet(S.IDLE, S.WALK, S.BLOCK);
const NO_ENERGY_REGEN = stateSet(S.INTRO, S.VICTORY, S.DEFEAT, S.KO);

// Données d'événements constantes (aucune allocation à l'émission).
const NO_INFO = Object.freeze({});
const LAND_SOFT = Object.freeze({ soft: true });
const LAND_HARD = Object.freeze({ soft: false });
const DENIED = Object.freeze({
  ultimate: Object.freeze({ what: 'ultimate' }),
  power: Object.freeze({ what: 'power' }),
  dodge: Object.freeze({ what: 'dodge' }),
});
const FLASH_FULL = Object.freeze({ amount: 1.0 });
const KD_DEFAULT_LAUNCH = Object.freeze(new Vec3(0, 3.0, 2.0));

/** Commande d'un combattant pour une frame logique (joueur, IA ou réseau). */
export class FighterCmd {
  constructor() {
    /** Direction de déplacement dans le monde (plan XZ, longueur <= 1). */
    this.dir = new Vec3();
    this.block = false;
    /** Actions pressées ce tick : punch, kick, grab, dodge, jump, power, ultimate. */
    this.pressed = new Set();
  }
  press(a) { this.pressed.add(a); }
  clear() {
    this.dir.set(0, 0, 0);
    this.block = false;
    // Set.clear() réalloue une table interne même vide : on ne l'appelle que si nécessaire
    if (this.pressed.size > 0) this.pressed.clear();
  }
}

export class Fighter {
  /**
   * @param {import('../data/fighters.js').FighterData} data
   * @param {number} index 0 = joueur 1, 1 = joueur 2
   */
  constructor(data, index) {
    this.data = data;
    this.index = index;
    /** @type {Fighter|null} */
    this.opponent = null;
    /** Arbitre (Match) : résolution des contacts, effets globaux. */
    this.arbiter = null;

    this.position = new Vec3();
    this.rotY = 0;

    this.hp = data.maxHp;
    this.stamina = data.maxStamina;
    this.energy = 0.0;
    this.state = S.IDLE;
    this.sframe = 0;
    /** @type {MoveData|null} */
    this.move = null;
    this.moveConnected = false;
    this.evadeNotified = false;
    this.vel = new Vec3();
    this.transformed = false;
    this.transformLeft = 0;
    this.powerCd = 0;
    this.invuln = 0;
    this.counterReady = 0;
    this.blockPressTick = -999;
    this.tickCount = 0;
    this.comboTaken = 0;
    this.juggle = 0;
    this.exhausted = false;
    this.staminaDelay = 0;
    this.dodgeDir = new Vec3();
    this.dodgeAlt = 1.0;
    /** Séquence de prise en cours (objet de GRAB_SEQS) ou null. */
    this.grabSeq = null;
    this.grabKind = '';
    /** @type {Fighter|null} */
    this.partner = null;
    this.kdPhase = 0;
    this.stunLen = 0;
    this.pushVec = new Vec3();
    this.pushFrames = 0;
    this.mash = 0;
    this.infiniteEnergy = false;
    this.lastDamage = 0.0;
    this.walkVel = new Vec3();

    // --- État exposé au rendu
    this.anim = 'idle';
    this.animFrame = 0.0;
    /** [fin du startup, fin de la phase active, fin] ou null (= Vector3i.ZERO de Godot). */
    this.animMarks = null;
    this.animFrozen = false;

    /** Événements : 'whoosh','land'{soft},'dodge','denied'{what},'guard_break','transform_start',
     * 'transform_burst','transform_end','cast_start','ult_rush','flash'{amount},'teleport'.
     * Chaque événement est aussi émis sur le canal 'event' (kind, info), comme le signal Godot. */
    this.events = new Emitter();

    this.cmd = new FighterCmd();
    /** Tampon d'entrées : action -> frames restantes. */
    this._buf = new Map();
    this._prevBlock = false;

    // Vecteurs de travail (aucune allocation pendant les ticks)
    this._tF = new Vec3();
    this._tR = new Vec3();
    this._tV = new Vec3();
    this._hurt = [[new Vec3(), new Vec3(), 0], [new Vec3(), new Vec3(), 0]];
    this._hurtOne = [this._hurt[0]];
    this._hurtTwo = [this._hurt[0], this._hurt[1]];
    // Rappels liés une fois pour toutes (pas de fermeture créée à chaque tick)
    this._bufferPress = (a) => { this._buf.set(a, BUFFER); };
    this._decayBuf = (v, a) => {
      if (v - 1 <= 0) this._buf.delete(a);
      else this._buf.set(a, v - 1);
    };
  }

  /** Charge de l'ultime (équivalent de Fighter.ult_move()). */
  static ultMove() { return ULT_MOVE; }

  // ================================================================ utilitaires
  /** Direction avant (plan XZ). */
  fwd(out = new Vec3()) { return out.set(-Math.sin(this.rotY), 0, -Math.cos(this.rotY)); }

  /** Direction droite (plan XZ). */
  right(out = new Vec3()) { return out.set(Math.cos(this.rotY), 0, -Math.sin(this.rotY)); }

  /** Distance au sol (plan XZ) jusqu'à un autre objet ayant une position. */
  flatDist(o) { return flatLen(o.position.x - this.position.x, o.position.z - this.position.z); }

  dmgMult() { return this.data.powerMult * (this.transformed ? this.data.transformDamageMult : 1.0); }

  speedMult() { return (this.transformed ? this.data.transformSpeedMult : 1.0) * (this.exhausted ? 0.75 : 1.0); }

  hpRatio() { return this.hp / this.data.maxHp; }

  isLying() {
    return (this.state === S.KNOCKDOWN && this.kdPhase >= 1) || this.state === S.PINNED
      || (this.state === S.KO && this.position.y <= 0.01);
  }

  isInvulnerable() {
    if (this.invuln > 0) return true;
    if (this.state === S.DODGE && this.sframe >= 2 && this.sframe <= 13) return true;
    return INVULNERABLE[this.state] === 1;
  }

  canBeStruck() {
    if (this.isInvulnerable() || this.isLying()) return false;
    if (this.state === S.KNOCKDOWN && this.juggle >= 2) return false;
    return true;
  }

  canBeGrabbed() {
    return !this.isInvulnerable() && !this.isLying() && this.position.y < 0.05
      && this.state !== S.KNOCKDOWN && this.state !== S.JUMP;
  }

  canBePinned() { return this.state === S.KNOCKDOWN && this.kdPhase >= 1 && this.sframe > 6; }

  isHitActive() {
    if (this.state !== S.ATTACK || this.move === null || this.moveConnected) return false;
    return this.move.isActive(this.sframe);
  }

  inStartup() {
    return (this.state === S.ATTACK && this.move !== null && this.sframe <= this.move.startup)
      || (this.state === S.CAST && this.sframe < this.data.power.startup)
      || (this.state === S.GRAB_TRY && this.sframe < 8);
  }

  inRecovery() {
    if (this.state === S.ATTACK && this.move !== null) return this.sframe > this.move.startup + this.move.active;
    if (this.state === S.CAST) return this.sframe > this.data.power.startup;
    if (this.state === S.GRAB_TRY) return this.sframe > 10;
    if (this.state === S.DODGE) return this.sframe > 13;
    return this.state === S.RECOVER || this.state === S.STAGGER;
  }

  isNeutral() { return NEUTRAL[this.state] === 1; }

  /**
   * Zones vulnérables : capsules [a: Vec3, b: Vec3, rayon] (comme Godot).
   * Le tableau et ses vecteurs sont réutilisés d'un appel à l'autre : ne pas les conserver.
   */
  hurtboxes() {
    const h = this.data.height;
    const p = this.position;
    if (this.state === S.KNOCKDOWN || (this.state === S.KO && p.y > 0.01)) {
      const b = this._hurt[0];
      b[0].set(p.x, p.y + 0.55, p.z);
      b[1].set(p.x, p.y + 1.25, p.z);
      b[2] = 0.36;
      return this._hurtOne;
    }
    let top = 1.42 * h;
    if (this.state === S.DODGE) top = 1.15 * h;
    const body = this._hurt[0];
    body[0].set(p.x, p.y + 0.22, p.z);
    body[1].set(p.x, p.y + top, p.z);
    body[2] = 0.27 * this.data.bulk;
    const head = this._hurt[1];
    head[0].set(p.x, p.y + top + 0.18 * h, p.z);
    head[1].set(p.x, p.y + top + 0.2 * h, p.z);
    head[2] = 0.14;
    return this._hurtTwo;
  }

  /** Centre de la hitbox du coup en cours, dans le monde. */
  hitboxWorld(out = new Vec3()) {
    const o = this.move.hitboxOffset;
    const c = Math.cos(this.rotY);
    const s = Math.sin(this.rotY);
    const p = this.position;
    return out.set(p.x + o.x * c + o.z * s, p.y + o.y, p.z - o.x * s + o.z * c);
  }

  _consume(a) {
    if (this._buf.has(a)) {
      this._buf.delete(a);
      return true;
    }
    return false;
  }

  _enter(s, animId) {
    if (s !== S.IDLE && s !== S.WALK) this.walkVel.set(0, 0, 0);
    this.state = s;
    this.sframe = 0;
    this.anim = animId;
    this.animFrame = 0.0;
    this.animMarks = null;
    if (s === S.IDLE || s === S.WALK) {
      this.comboTaken = 0;
      this.juggle = 0;
    }
  }

  _setLoopAnim(animId) {
    if (this.anim !== animId) {
      this.anim = animId;
      this.animFrame = 0.0;
      this.animMarks = null;
    } else {
      this.animFrame += 1.0;
    }
  }

  /** Tourne vers l'adversaire d'au plus 14° × rate par tick. */
  _track(rate = 1.0) {
    const o = this.opponent;
    if (o === null) return;
    const dx = o.position.x - this.position.x;
    const dz = o.position.z - this.position.z;
    if (flatLen(dx, dz) < 0.05) return;
    const target = Math.atan2(-dx, -dz);
    const diff = angleDifference(this.rotY, target);
    const mx = 14.0 * DEG * rate;
    this.rotY += clamp(diff, -mx, mx);
  }

  /** Fait face à l'adversaire immédiatement. */
  faceNow() {
    const dx = this.opponent.position.x - this.position.x;
    const dz = this.opponent.position.z - this.position.z;
    if (flatLen(dx, dz) > 0.01) this.rotY = Math.atan2(-dx, -dz);
  }

  /** Intègre la chute ; renvoie true à l'atterrissage. */
  _air(gravityScale = 1.0) {
    this.vel.y -= GRAVITY * gravityScale * DT;
    this.position.addScaled(this.vel, DT);
    if (this.position.y <= 0.0 && this.vel.y <= 0.0) {
      this.position.y = 0.0;
      this.vel.set(0, 0, 0);
      return true;
    }
    return false;
  }

  _emit(kind, info = NO_INFO) {
    this.events.emit(kind, info);
    this.events.emit('event', kind, info);
  }

  /** Éclair blanc sur le corps (appelé à chaque coup reçu, équivalent de rig.flash). */
  flash() { this._emit('flash', FLASH_FULL); }

  // ================================================================ tick
  /** @param {FighterCmd} c */
  tick(c) {
    this.cmd = c;
    this.tickCount += 1;
    this.sframe += 1;
    c.pressed.forEach(this._bufferPress);
    if (c.block && !this._prevBlock) this.blockPressTick = this.tickCount;
    this._prevBlock = c.block;
    if (this.invuln > 0) this.invuln -= 1;
    if (this.powerCd > 0) this.powerCd -= 1;
    if (this.counterReady > 0) this.counterReady -= 1;
    this._resources();
    switch (this.state) {
      case S.IDLE:
      case S.WALK:
        this._neutral();
        break;
      case S.JUMP:
        this._stJump();
        break;
      case S.ATTACK:
        this._stAttack();
        break;
      case S.BLOCK:
        this._stBlock();
        break;
      case S.BLOCKSTUN:
      case S.HITSTUN:
      case S.STAGGER:
      case S.RECOVER:
        this._stStun();
        break;
      case S.KNOCKDOWN:
        this._stKnockdown();
        break;
      case S.GETUP:
        this.animFrame = this.sframe;
        if (this.sframe >= 26) this._enter(S.IDLE, 'idle');
        break;
      case S.DODGE:
        this._stDodge();
        break;
      case S.GRAB_TRY:
        this._stGrabTry();
        break;
      case S.GRAB_ATK:
        this._stGrabAtk();
        break;
      case S.GRABBED:
        this._stGrabbed();
        break;
      case S.CAST:
        this._stCast();
        break;
      case S.TRANSFORM:
        this._stTransform();
        break;
      case S.PIN_ATK:
        this._stPinAtk();
        break;
      case S.PINNED:
        this._stPinned();
        break;
      case S.KO:
        if (this.position.y > 0.0 || this.vel.y > 0.0) this._air();
        this.animFrame = this.sframe;
        break;
      default:
        this.animFrame = this.sframe;
    }
    this._buf.forEach(this._decayBuf);
    if (this.pushFrames > 0) {
      this.pushFrames -= 1;
      this.position.add(this.pushVec);
    }
  }

  _resources() {
    if (this.staminaDelay > 0) this.staminaDelay -= 1;
    const regen = (this.staminaDelay > 0 || this.state === S.BLOCK) ? 5.0 : 22.0;
    this.stamina = Math.min(this.data.maxStamina, this.stamina + regen * DT);
    if (this.stamina <= 0.5) this.exhausted = true;
    else if (this.stamina > 35.0) this.exhausted = false;
    if (this.infiniteEnergy && !this.transformed) this.energy = 100.0;
    if (this.transformed) {
      if (this.state !== S.GRAB_ATK && this.state !== S.TRANSFORM) {
        this.transformLeft -= 1;
        if (this.transformLeft <= 0 && !(this.state === S.ATTACK && this.move === ULT_MOVE)) this._endTransform();
      }
    } else if (NO_ENERGY_REGEN[this.state] === 0) {
      this.energy = Math.min(100.0, this.energy + 1.25 * DT);
    }
  }

  gainEnergy(v) {
    if (!this.transformed) this.energy = clamp(this.energy + v, 0.0, 100.0);
  }

  spendStamina(v) {
    this.stamina = Math.max(0.0, this.stamina - v);
    this.staminaDelay = 40;
  }

  // ================================================================ neutre
  _neutral() {
    this._track(1.0);
    if (this._tryActions()) return;
    const cmd = this.cmd;
    if (cmd.block) {
      this._enter(S.BLOCK, 'block');
      return;
    }
    const d = cmd.dir;
    const moving = d.lengthSq() > 0.2 * 0.2; // |d| > 0.2
    const target = this._tV.set(0, 0, 0);
    if (moving) {
      const f = this.fwd(this._tF);
      const r = this.right(this._tR);
      const along = d.dot(f);
      const side = d.dot(r);
      const fa = along * (along > 0.0 ? this.data.walkSpeed : this.data.backSpeed);
      const sa = side * this.data.sideSpeed;
      const k = this.speedMult();
      target.set((f.x * fa + r.x * sa) * k, 0, (f.z * fa + r.z * sa) * k);
    }
    // accélération / décélération : départs et arrêts moins secs
    const stopping = target.x === 0 && target.y === 0 && target.z === 0;
    this.walkVel.moveToward(target, (stopping ? WALK_DECEL : WALK_ACCEL) * DT);
    this.position.addScaled(this.walkVel, DT);
    if (moving) {
      const along = d.dot(this.fwd(this._tF));
      this.state = S.WALK;
      this._setLoopAnim(along > 0.35 ? 'walk_f' : (along < -0.35 ? 'walk_b' : 'side'));
    } else {
      if (this.state !== S.IDLE) this.state = S.IDLE;
      this._setLoopAnim('idle');
    }
  }

  _tryActions() {
    if (this._consume('ultimate')) {
      if (this.transformed) {
        this._startMove(ULT_MOVE);
        return true;
      } else if (this.energy >= 100.0) {
        this._startTransform();
        return true;
      }
      this._emit('denied', DENIED.ultimate);
    }
    if (this._consume('power')) {
      if (this.data.power && this.energy >= this.data.power.energyCost && this.powerCd === 0) {
        this._startCast();
        return true;
      }
      this._emit('denied', DENIED.power);
    }
    if (this._consume('jump')) {
      this._startJump();
      return true;
    }
    if (this._consume('dodge')) {
      if (this.stamina >= 12.0 && !this.exhausted) {
        this._startDodge();
        return true;
      }
      this._emit('denied', DENIED.dodge);
    }
    if (this._consume('grab')) {
      if (this.opponent.canBePinned() && this.flatDist(this.opponent) < 2.0) {
        this.arbiter.startPin(this, this.opponent);
        return true;
      }
      this._startGrab();
      return true;
    }
    const fwdHeld = this.cmd.dir.dot(this.fwd(this._tF)) > 0.6;
    if (this._consume('punch')) {
      this._startMove(this.data.move(fwdHeld ? 'heavy' : 'jab'));
      return true;
    }
    if (this._consume('kick')) {
      this._startMove(this.data.move(fwdHeld ? 'spin_kick' : 'kick_mid'));
      return true;
    }
    return false;
  }

  // ================================================================ attaques
  _startMove(m) {
    this.move = m;
    this.moveConnected = false;
    this.evadeNotified = false;
    this.spendStamina(m.staminaCost);
    this._enter(S.ATTACK, m.anim);
    this.animMarks = [m.startup, m.startup + m.active, m.totalFrames()];
    if (m === ULT_MOVE) this._emit('ult_rush');
    else this._emit('whoosh');
  }

  _stAttack() {
    const m = this.move;
    if (m.aerial) {
      // Remarque (fidèle à Godot) : après l'atterrissage, _air() renvoie vrai à chaque tick
      // de la récupération, donc l'événement 'land' (doux) est répété jusqu'à la fin du coup.
      if (this._air()) {
        if (this.sframe <= m.startup + m.active) {
          this.sframe = m.startup + m.active;
          this.animMarks = [m.startup, this.sframe, this.sframe + m.recovery];
        }
        this._emit('land', LAND_SOFT);
      }
    } else {
      if (this.sframe <= Math.max(2, Math.floor(m.startup / 2))) this._track(0.7);
      if (m.lunge > 0.0 && this.sframe <= m.startup + m.active) {
        const k = (m.lunge / (m.startup + m.active)) * (m === ULT_MOVE ? this.speedMult() : 1.0);
        this.position.addScaled(this.fwd(this._tF), k);
      }
    }
    this.animFrame = this.sframe;
    // enchaînements (strings)
    if (this.sframe > m.startup && m.hasChain()) {
      const openFrom = this.moveConnected ? m.startup + 1 : m.startup + m.active;
      if (this.sframe >= openFrom && this.sframe <= m.startup + m.active + m.cancelLate) {
        for (const a in m.chain) {
          if (this._buf.has(a)) {
            this._buf.delete(a);
            this._startMove(this.data.move(m.chain[a]));
            return;
          }
        }
      }
    }
    if (m.aerial && this.sframe > m.startup + m.active && this.position.y > 0.0) return;
    if (this.sframe >= this.animMarks[2]) {
      if (m === ULT_MOVE) this._endTransform();
      this._enter(S.IDLE, 'idle');
    }
  }

  onMoveConnected() { this.moveConnected = true; }

  // ================================================================ saut
  _startJump() {
    this._enter(S.JUMP, 'jump');
    const d = this.cmd.dir;
    const k = 2.4 * this.speedMult();
    this.vel.set(d.x * k, 0, d.z * k);
    this.spendStamina(4.0);
  }

  _stJump() {
    this.animFrame = this.sframe;
    if (this.sframe < 4) return;
    if (this.sframe === 4) {
      this.vel.y = this.data.jumpVelocity;
      this.position.y = 0.01;
      return;
    }
    if (this._consume('kick')) {
      this._startMove(this.data.move('air_kick'));
      return;
    }
    if (this._consume('punch')) {
      this._startMove(this.data.move('air_elbow'));
      return;
    }
    if (this._air()) {
      this._emit('land', LAND_SOFT);
      this._recover(7, 'land');
    }
  }

  _recover(frames, animId) {
    this._enter(S.RECOVER, animId);
    this.stunLen = frames;
  }

  // ================================================================ défense
  _stBlock() {
    this._track(1.0);
    this._setLoopAnim('block');
    if (this._consume('dodge') && this.stamina >= 12.0 && !this.exhausted) {
      this._startDodge();
      return;
    }
    if (!this.cmd.block) this._enter(S.IDLE, 'idle');
  }

  _stStun() {
    this.animFrame = this.sframe;
    if (this.sframe >= this.stunLen) {
      if (this.state === S.BLOCKSTUN && this.cmd.block) this._enter(S.BLOCK, 'block');
      else this._enter(S.IDLE, 'idle');
    }
  }

  _startDodge() {
    this.spendStamina(12.0);
    const f = this.fwd(this._tF);
    const r = this.right(this._tR);
    const along = this.cmd.dir.dot(f);
    const side = this.cmd.dir.dot(r);
    if (along < -0.5 && Math.abs(side) < 0.5) {
      this.dodgeDir.copy(f).scale(-1);
      this._enter(S.DODGE, 'dodge_back');
    } else {
      const sgn = Math.abs(side) > 0.2 ? Math.sign(side) : this.dodgeAlt;
      this.dodgeAlt = -this.dodgeAlt;
      this.dodgeDir.copy(r).scale(sgn);
      this._enter(S.DODGE, 'dodge');
    }
    this.animMarks = [4, 14, 22];
    this._emit('dodge');
  }

  _stDodge() {
    this.animFrame = this.sframe;
    if (this.sframe <= 14) {
      this.position.addScaled(this.dodgeDir, (1.2 / 14.0) * this.speedMult());
      if (this.dodgeDir.dot(this.fwd(this._tF)) > -0.5) this._track(0.6);
    }
    if (this.sframe >= 22) this._enter(S.IDLE, 'idle');
  }

  /** Réception d'un coup (appelée par l'arbitre après résolution). */
  receiveHit(attacker, m, dmg, hitHeight) {
    this.lastDamage = dmg;
    this.hp = Math.max(0.0, this.hp - dmg);
    this.gainEnergy(dmg * 0.45);
    this.comboTaken += 1;
    this.flash();
    const away = attacker.fwd(this._tF);
    if (this.state === S.KNOCKDOWN) this.juggle += 1;
    if (this.hp <= 0.0) {
      this._enter(S.KO, 'ko_fall');
      this.vel.set(away.x * 3.0, 4.0, away.z * 3.0);
      this.position.y = Math.max(this.position.y, 0.02);
      return;
    }
    if (m.launches || this.state === S.KNOCKDOWN || this.position.y > 0.05) {
      this._enter(S.KNOCKDOWN, 'knock_fly');
      this.kdPhase = 0;
      const lv = m.launches ? m.launchVelocity : KD_DEFAULT_LAUNCH;
      const up = lv.y * (this.juggle > 0 ? 0.7 : 1.0);
      this.vel.set(away.x * lv.z, up, away.z * lv.z);
      this.position.y = Math.max(this.position.y, 0.02);
      return;
    }
    const anim = hitHeight < 1.2 ? 'hit_mid' : (this.comboTaken % 2 === 1 ? 'hit_high' : 'hit_high2');
    this._enter(S.HITSTUN, anim);
    this.stunLen = m.hitStun;
    this.pushVec.copy(away).scale(m.push / 6.0);
    this.pushFrames = 6;
  }

  receiveBlock(attacker, m, chip) {
    this.hp = Math.max(1.0, this.hp - chip);
    this.spendStamina(m.damage * 0.9);
    this.gainEnergy(2.0);
    if (this.stamina <= 0.0) {
      this._enter(S.STAGGER, 'stagger');
      this.stunLen = 40;
      this._emit('guard_break');
      return;
    }
    this._enter(S.BLOCKSTUN, 'blockstun');
    this.stunLen = m.blockStun;
    this.pushVec.copy(attacker.fwd(this._tF)).scale(m.push * 1.2 / 6.0);
    this.pushFrames = 6;
  }

  stagger(frames) {
    this._enter(S.STAGGER, 'stagger');
    this.stunLen = frames;
  }

  _stKnockdown() {
    if (this.kdPhase === 0) {
      this.anim = 'knock_fly';
      this.animFrame = this.sframe;
      if (this._air()) {
        this.kdPhase = 1;
        this.sframe = 0;
        this.anim = 'knock_land';
        this.animFrame = 0;
        this._emit('land', LAND_HARD);
      }
      return;
    }
    this.animFrame = this.sframe;
    if (this.sframe > 14 && this.anim === 'knock_land') {
      this.anim = 'lying';
      this.animFrame = 0;
    }
    const pressedAny = this.cmd.pressed.size > 0;
    if (this.sframe >= 55 || (this.sframe > 24 && pressedAny)) this._enter(S.GETUP, 'getup');
  }

  setLying(framesIn = 0) {
    this._enter(S.KNOCKDOWN, 'lying');
    this.kdPhase = 1;
    this.sframe = framesIn;
    this.position.y = 0.0;
    this.vel.set(0, 0, 0);
  }

  // ================================================================ prises
  _startGrab() {
    this.grabKind = this.cmd.dir.lengthSq() > 0.5 * 0.5 ? 'throw' : 'slam'; // |dir| > 0.5
    this.spendStamina(10.0);
    this._enter(S.GRAB_TRY, 'grab_try');
    this.animMarks = [7, 10, 30];
  }

  _stGrabTry() {
    this.animFrame = this.sframe;
    if (this.sframe <= 4) this._track(0.6);
    if (this.sframe >= 8 && this.sframe <= 10) {
      if (this.arbiter.tryGrab(this, this.grabKind)) return;
    }
    if (this.sframe >= 30) this._enter(S.IDLE, 'idle');
  }

  beginGrabSequence(victim, kind) {
    this.grabKind = kind;
    this.grabSeq = GRAB_SEQS[kind];
    this.partner = victim;
    this._enter(S.GRAB_ATK, this.grabSeq.atkAnim);
    victim.partner = this;
    victim.grabSeq = this.grabSeq;
    victim._enter(S.GRABBED, this.grabSeq.defAnim);
    victim.animFrozen = false;
    victim.faceNow();
    this.faceNow();
  }

  _stGrabAtk() {
    const seq = this.grabSeq;
    const partner = this.partner;
    this.animFrame = this.sframe;
    const off = grabOffsetAt(seq, this.sframe);
    const f = this.fwd(this._tF);
    partner.position.set(this.position.x + f.x * off, 0.0, this.position.z + f.z * off);
    partner.faceNow();
    partner.sframe = this.sframe;
    partner.animFrame = this.sframe;
    if (seq.hits) {
      const hits = seq.hits;
      for (let i = 0; i < hits.length; i++) {
        if (this.sframe === hits[i][0]) {
          this.arbiter.applySequenceHit(this, partner, this.data.ultimateDamage * hits[i][1] * this.dmgMult(),
            i === hits.length - 1);
        }
      }
    } else if (this.sframe === seq.hitFrame) {
      this.arbiter.applySequenceHit(this, partner, seq.damage * this.dmgMult(), true);
    }
    if (this.sframe >= seq.length) {
      const victim = partner;
      if (this.grabKind === 'ultimate') this._endTransform();
      this._enter(S.IDLE, 'idle');
      this.partner = null;
      if (victim.hp <= 0.0) victim._enter(S.KO, 'lying');
      else victim.setLying(10);
      victim.partner = null;
    }
  }

  _stGrabbed() {
    const seq = this.grabSeq;
    if (seq && seq.techWindow > 0 && this.sframe <= seq.techWindow && this._consume('grab')) {
      this.arbiter.grabTech(this.partner, this);
    }
  }

  // ================================================================ immobilisation (tombé)
  startPin(victim) {
    this.partner = victim;
    this._enter(S.PIN_ATK, 'pin_atk');
    const side = victim.right(this._tR);
    this.position.set(victim.position.x + side.x * 0.55, 0.0, victim.position.z + side.z * 0.55);
    victim.partner = this;
    victim._enter(S.PINNED, 'pinned');
    victim.mash = 0;
    const dx = victim.position.x - this.position.x;
    const dz = victim.position.z - this.position.z;
    this.rotY = Math.atan2(-dx, -dz);
  }

  _stPinAtk() {
    this._setLoopAnim('pin_atk');
    if (this.sframe % 50 === 0 && this.sframe > 0) this.arbiter.pinCount(this, Math.floor(this.sframe / 50));
    if (this.sframe >= 150) this.arbiter.pinWin(this, this.partner);
  }

  pinThreshold() { return 3 + Math.trunc(12.0 * (1.0 - this.hpRatio())); }

  _stPinned() {
    this._setLoopAnim('pinned');
    this.mash += this.cmd.pressed.size;
    const autoEscape = this.hpRatio() > 0.35 && this.sframe >= 70;
    if (this.mash >= this.pinThreshold() || autoEscape) this.arbiter.pinEscape(this.partner, this);
  }

  escapePin() {
    this.partner = null;
    this._enter(S.GETUP, 'getup');
    this.invuln = 20;
  }

  // ================================================================ mystique
  _startCast() {
    const p = this.data.power;
    this.energy -= p.energyCost;
    this.powerCd = p.cooldown;
    this._enter(S.CAST, p.kind === PowerKind.SHOCKWAVE ? 'cast_ground' : 'cast_push');
    this.animMarks = [p.startup, p.startup + 10, p.startup + p.recovery];
    this._emit('cast_start');
  }

  _stCast() {
    const p = this.data.power;
    this.animFrame = this.sframe;
    if (this.sframe < p.startup - 4) this._track(1.0);
    if (this.sframe === p.startup) this.arbiter.spawnPower(this, p);
    if (this.sframe >= p.startup + p.recovery) this._enter(S.IDLE, 'idle');
  }

  _startTransform() {
    this.energy = 0.0;
    this._enter(S.TRANSFORM, 'transform');
    this.arbiter.beginCinematic(this, 'transform', 80);
    this._emit('transform_start');
  }

  _stTransform() {
    this.animFrame = this.sframe;
    if (this.sframe === 40) {
      this.transformed = true;
      this.transformLeft = this.data.transformFrames;
      this._emit('transform_burst');
    }
    if (this.sframe >= 80) {
      this._enter(S.IDLE, 'idle');
      this.arbiter.endCinematic(this);
    }
  }

  _endTransform() {
    if (this.transformed) {
      this.transformed = false;
      this.transformLeft = 0;
      this._emit('transform_end');
    }
  }

  transformRatio() { return this.transformLeft / Math.max(1, this.data.transformFrames); }

  // ================================================================ présentation
  /** Pose de présentation (intro, victoire, défaite) ; 'stand' si l'animation n'existe pas. */
  playPresentation(s, animId) {
    this._enter(s, Fighter.hasAnim(animId) ? animId : 'stand');
  }
}

/**
 * Test d'existence d'une animation (AnimLib.has_anim de Godot). La logique ne dépend pas du
 * rendu : l'application peut brancher ici AnimLib.hasAnim ; par défaut toutes existent.
 * @type {(id: string) => boolean}
 */
Fighter.hasAnim = () => true;
