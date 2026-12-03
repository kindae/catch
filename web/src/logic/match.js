// Gestionnaire de combat (« arbitre ») : distribue les commandes, résout les contacts
// hitbox/hurtbox, gère manches, chrono, cinématiques (transformation, ultime, finition),
// ralentis et effets. Port de scripts/combat/match.gd.
//
// Toute la logique tourne dans step() à 60 Hz fixes, indépendante du rendu.
// Match n'appelle JAMAIS le rendu, le son ni l'interface : il émet des événements sur
// `match.events` (voir docs/PORT_SPEC.md). En mode headless, seuls 'phase' et 'finished'
// sont émis (comme Godot, qui n'a ni HUD, ni caméra, ni effets sans rendu).
//
// Événements émis (données entre accolades = un objet) :
//   spark {x,y,z,color,big}        dust {x,z,big}            ring {x,z,color,radius,duration}
//   burst {x,y,z,color,radius,duration}                      shake amount
//   camera {mode:'grab'|'release'|'focus', target, duration, dist, height, orbit}
//   announce {text,duration,color}  subtitle {text,duration}  side_msg {index,text}
//   combo {index,hits}              sfx {name,pitchVar,volDb} excitement 0..1 (chaque tick)
//   projectile_spawn projectile     projectile_end projectile phase phase   finished result
//   fighter_event {index,kind,info} : relais brut de chaque événement Fighter (dont 'flash'
//                                     à chaque coup reçu et 'teleport' au replacement).
//   vibrate ms                      : vibration du téléphone (Settings.vibrate de Godot).
// Les événements Fighter (whoosh, land, denied…) sont DÉJÀ traduits ici en sons, effets et
// messages, exactement comme _on_fighter_event de match.gd : le présentateur n'a pas à le refaire.
import { Vec3, clamp, moveToward } from '../core/vec3.js';
import { Emitter } from '../core/events.js';
import { Rng } from '../core/rng.js';
import { Profiler } from '../perf/profiler.js';
import { MoveData, PowerKind, colorLightened } from '../data/moves.js';
import { GRAB_SEQS } from '../data/grabs.js';
import { Fighter, FighterCmd, S, ULT_MOVE, PARRY_WINDOW, DT } from './fighter.js';
import { FighterAI } from './ai.js';
import { Projectile } from './projectile.js';

export const Phase = Object.freeze({ INTRO: 0, ROUND_START: 1, FIGHT: 2, ROUND_END: 3, MATCH_END: 4 });
export const ROUND_FRAMES = 99 * 60;
/** Demi-largeur de la zone de combat (ArenaBase.half_extent). */
export const HALF_EXTENT = 3.45;

// Couleurs utilisées par l'arbitre ([r,g,b] 0..1)
const WHITE = [1, 1, 1];
const GOLD = [1, 0.85, 0.2];
const C_FIGHT = [1, 0.4, 0.2];
const C_PARRY_SPARK = [0.6, 0.9, 1.0];
const C_PARRY_TEXT = [0.5, 0.85, 1.0];
const C_BLOCK_SPARK = [0.7, 0.85, 1.0];
const C_HIT_SPARK = [1, 0.75, 0.35];
const C_FINISH = [1, 0.3, 0.2];
const C_KO = [1, 0.25, 0.2];
const C_SLAM_RING = [1, 0.9, 0.7];
const C_SEQ_SPARK = [1, 0.8, 0.4];

// États pendant lesquels les combattants ne sont pas séparés
const NO_SEPARATE = new Uint8Array(23);
for (const s of [S.GRAB_ATK, S.GRABBED, S.PIN_ATK, S.PINNED]) NO_SEPARATE[s] = 1;

const DENIED_MSG = { ultimate: 'ÉNERGIE INSUFFISANTE', power: 'POUVOIR INDISPONIBLE', dodge: 'ÉPUISÉ' };

const upper = (s) => s.toUpperCase();

/** Longueur dans le plan XZ (Math.hypot alloue à chaque appel dans V8 : évité dans les boucles chaudes). */
const flatLen = (x, z) => Math.sqrt(x * x + z * z);

/** Distance d'un point au segment [a, b]. */
function segDist(p, a, b) {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  let t = 0.0;
  const l2 = abx * abx + aby * aby + abz * abz;
  if (l2 > 0.0) t = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / l2, 0.0, 1.0);
  const dx = p.x - (a.x + abx * t), dy = p.y - (a.y + aby * t), dz = p.z - (a.z + abz * t);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export class Match {
  /**
   * @param {object} o
   * @param {import('../data/fighters.js').FighterData} o.p1
   * @param {import('../data/fighters.js').FighterData} o.p2
   * @param {number|null} [o.ai1Level] niveau d'IA du joueur 1 (null = humain)
   * @param {number|null} [o.ai2Level] niveau d'IA du joueur 2 (null = humain)
   * @param {boolean} [o.training]
   * @param {number} [o.roundsToWin]
   * @param {boolean} [o.headless] sans présentation (intro et transitions sautées, aucun effet)
   * @param {number} [o.carryHpRatio] vie reportée du joueur 1 (survie, 1re manche)
   * @param {boolean} [o.survival]
   * @param {(index:number) => FighterCmd|null} [o.inputProvider] commande du joueur humain
   * @param {() => boolean} [o.skipProvider] « passer la présentation » demandé pendant ce tick
   *   (POING au clavier/manette ou n'importe quel bouton tactile, comme match.gd)
   * @param {number} [o.seed] graine des IA (aléatoire si absente)
   */
  constructor({ p1, p2, ai1Level = null, ai2Level = null, training = false, roundsToWin = 2,
    headless = false, carryHpRatio = 1, survival = false, inputProvider = null, skipProvider = null, seed } = {}) {
    this.headless = headless;
    this.training = training;
    this.roundsToWin = roundsToWin;
    this.carryHpRatio = carryHpRatio;
    this.survival = survival;
    this.inputProvider = inputProvider;
    this.skipProvider = skipProvider;
    this.aiVsAi = ai1Level != null && ai2Level != null;
    this.halfExtent = HALF_EXTENT;
    this.seed = seed ?? ((Math.random() * 4294967296) >>> 0);

    this.events = new Emitter();
    /** @type {Fighter[]} */
    this.fighters = [];
    /** @type {(FighterAI|null)[]} */
    this.ais = [null, null];
    /** @type {Projectile[]} */
    this.projectiles = [];

    this.phase = Phase.INTRO;
    this.phaseT = 0;
    this.roundNum = 1;
    this.wins = [0, 0];
    this.timerFrames = ROUND_FRAMES;
    this.hitstop = 0;
    /** @type {Fighter|null} */
    this.cineOwner = null;
    this.slowmoFrames = 0;
    /** 1 normalement, < 1 pendant les ralentis (Engine.time_scale de Godot) : la boucle l'applique. */
    this.timeScale = 1.0;
    this.excitement = 0.3;
    this.finisherPending = false;
    this.lastHitTick = [0, 0];
    this.tick = 0;
    this.roundWinner = -1;
    this.endReason = '';
    this.stats = { hits: [0, 0], damage: [0, 0], maxCombo: [0, 0], parries: [0, 0], grabs: [0, 0],
      powers: [0, 0], transforms: [0, 0], ults: [0, 0], ticks: 0 };
    this.logicUsecTotal = 0;
    this.logicUsecMax = 0;
    /** Mode de caméra tel que l'arbitre l'a demandé ('fight' | 'focus' | 'grab'). */
    this.cameraMode = 'fight';
    /**
     * Position d'une articulation d'un combattant (fournie par le rendu, facultative) :
     * (index, nom 'chest'|'hd_r', out: Vec3) => boolean. Sans elle, position approchée.
     */
    this.jointProvider = null;

    this._fx = !headless;
    this._skip = false;
    this._powerMoves = new Map();
    this._emptyCmd = new FighterCmd();
    this._hb = [new Vec3(), new Vec3()];
    this._hitters = [0, 0];
    this._tmp = new Vec3();
    this._tmp2 = new Vec3();
    // Les événements émis pendant la construction (personne n'écoute encore) sont mis
    // en attente et diffusés au début du premier step().
    this._bootQueue = [];

    const datas = [p1, p2];
    for (let i = 0; i < 2; i++) {
      const ft = new Fighter(datas[i], i);
      ft.arbiter = this;
      ft.events.on('event', (kind, info) => this._onFighterEvent(ft, kind, info));
      this.fighters.push(ft);
    }
    this.fighters[0].opponent = this.fighters[1];
    this.fighters[1].opponent = this.fighters[0];
    const levels = [ai1Level, ai2Level];
    for (let i = 0; i < 2; i++) {
      if (levels[i] != null) {
        this.ais[i] = new FighterAI(this.fighters[i], levels[i], new Rng((this.seed + (i + 1) * 0x9e3779b9) >>> 0));
      }
    }
    if (training) this.fighters[0].infiniteEnergy = false;
    this._resetPositions();
    this._startPhase(training ? Phase.ROUND_START : Phase.INTRO);
  }

  // =============================================================== émission
  _emit(name, payload) {
    if (this._bootQueue !== null) this._bootQueue.push(name, payload);
    else this.events.emit(name, payload);
  }

  _announce(text, duration, color) { if (this._fx) this._emit('announce', { text, duration, color }); }
  _subtitle(text, duration) { if (this._fx) this._emit('subtitle', { text, duration }); }
  _sideMsg(index, text) { if (this._fx) this._emit('side_msg', { index, text }); }
  _combo(index, hits) { if (this._fx) this._emit('combo', { index, hits }); }
  _shake(amount) { if (this._fx) this._emit('shake', amount); }
  _vibrate(ms) { if (this._fx) this._emit('vibrate', ms); }
  _sfx(name, pitchVar = 0.06, volDb = 0.0) { if (this._fx) this._emit('sfx', { name, pitchVar, volDb }); }
  _spark(p, color, big) { if (this._fx) this._emit('spark', { x: p.x, y: p.y, z: p.z, color, big }); }
  _dust(p, big) { if (this._fx) this._emit('dust', { x: p.x, z: p.z, big }); }
  _ring(x, z, color, radius, duration) { if (this._fx) this._emit('ring', { x, z, color, radius, duration }); }
  _burst(p, color, radius, duration) {
    if (this._fx) this._emit('burst', { x: p.x, y: p.y, z: p.z, color, radius, duration });
  }

  _camFocus(target, duration, dist, height, orbit) {
    if (!this._fx) return;
    this.cameraMode = 'focus';
    this._emit('camera', { mode: 'focus', target: target.index, duration, dist, height, orbit });
  }
  _camGrab() {
    if (!this._fx) return;
    this.cameraMode = 'grab';
    this._emit('camera', { mode: 'grab' });
  }
  _camRelease() {
    if (!this._fx) return;
    this.cameraMode = 'fight';
    this._emit('camera', { mode: 'release' });
  }

  /** Position monde d'une articulation (rendu si disponible, sinon approximation). */
  _joint(ft, name, out) {
    if (this.jointProvider !== null && this.jointProvider(ft.index, name, out)) return out;
    const p = ft.position;
    const h = ft.data.height;
    if (name === 'hd_r') {
      const f = ft.fwd(this._tmp2);
      return out.set(p.x + f.x * 0.45, p.y + 1.3 * h, p.z + f.z * 0.45);
    }
    return out.set(p.x, p.y + 1.25 * h, p.z);
  }

  // =============================================================== placement
  clampPosition(p) {
    p.x = clamp(p.x, -this.halfExtent, this.halfExtent);
    p.z = clamp(p.z, -this.halfExtent, this.halfExtent);
    return p;
  }

  _resetPositions() {
    this.fighters[0].position.set(-1.5, 0, 0);
    this.fighters[1].position.set(1.5, 0, 0);
    for (const ft of this.fighters) {
      ft.vel.set(0, 0, 0);
      ft.faceNow();
      // équivalent de reset_physics_interpolation : la vue ne doit pas interpoler ce saut
      ft._emit('teleport');
    }
  }

  // =============================================================== boucle
  /** UN tick logique (1/60 s). */
  step() {
    if (this._bootQueue !== null) {
      const q = this._bootQueue;
      this._bootQueue = null;
      for (let i = 0; i < q.length; i += 2) this.events.emit(q[i], q[i + 1]);
    }
    this.tick += 1;
    this.phaseT += 1;
    const t0 = performance.now();
    const f = this.fighters;
    switch (this.phase) {
      case Phase.INTRO: {
        this._tickPresentation();
        if (this.phaseT === 1 && this._fx) this._introCard(f[0], 60);
        if (this.phaseT === 150 && this._fx) this._introCard(f[1], -60);
        const skip = this._skipRequested();
        if (this.phaseT >= 300 || (skip && this.phaseT > 20) || this.headless) this._startPhase(Phase.ROUND_START);
        break;
      }
      case Phase.ROUND_START:
        this._tickPresentation();
        if (this.phaseT === 70 && this._fx) {
          this._announce('COMBATTEZ !', 1.0, C_FIGHT);
          this._sfx('bell', 0.0);
        }
        if (this.phaseT >= 95 || this.headless) this._startPhase(Phase.FIGHT);
        break;
      case Phase.FIGHT:
        this._fightTick();
        break;
      case Phase.ROUND_END:
        this._tickPresentation();
        this._timedProjectiles();
        if (this.phaseT === 100) this._victoryPose();
        if (this.phaseT >= 280 || (this.headless && this.phaseT >= 2)) {
          if (this.wins[0] >= this.roundsToWin || this.wins[1] >= this.roundsToWin) {
            this._startPhase(Phase.MATCH_END);
          } else {
            this.roundNum += 1;
            this._startPhase(Phase.ROUND_START);
          }
        }
        break;
      case Phase.MATCH_END:
        this._tickPresentation();
        if (this.phaseT === 60 || (this.headless && this.phaseT === 1)) this._emit('finished', this._result());
        break;
    }
    if (this.slowmoFrames > 0) {
      this.slowmoFrames -= 1;
      if (this.slowmoFrames === 0) this.timeScale = 1.0;
    }
    if (this._fx) {
      this.excitement = moveToward(this.excitement, 0.25, DT * 0.15);
      this._emit('excitement', clamp(this.excitement, 0.0, 1.0));
    }
    const us = (performance.now() - t0) * 1000;
    this.logicUsecTotal += us;
    if (us > this.logicUsecMax) this.logicUsecMax = us;
    this.stats.ticks += 1;
  }

  /** Demande de passer la présentation (clic, toucher…) ; prise en compte au tick suivant. */
  requestSkip() { this._skip = true; }

  _skipRequested() {
    let skip = this._skip;
    this._skip = false;
    // match.gd : Input.is_action_just_pressed(&"punch") ou un appui tactile quelconque.
    // On n'appelle PAS inputProvider ici : Godot ne lit pas next_cmd() pendant l'intro.
    if (this.skipProvider !== null && this.skipProvider()) skip = true;
    return skip;
  }

  _introCard(ft, orbit) {
    this._camFocus(ft, 2.4, 2.8, 1.4, orbit);
    this._announce(upper(ft.data.displayName), 2.2, WHITE);
    this._subtitle(`« ${ft.data.epithet} »  —  ${ft.data.introLine}`, 2.2);
  }

  _tickPresentation() {
    for (const ft of this.fighters) {
      ft.tick(this._emptyCmd);
      this.clampPosition(ft.position);
    }
  }

  _startPhase(p) {
    this.phase = p;
    this.phaseT = 0;
    switch (p) {
      case Phase.INTRO:
        for (const ft of this.fighters) ft.playPresentation(S.INTRO, ft.data.introAnim);
        break;
      case Phase.ROUND_START:
        this._resetRound();
        this._announce(this.training ? 'ENTRAÎNEMENT' : `ROUND ${this.roundNum}`, 1.1, GOLD);
        this._camRelease();
        break;
      case Phase.MATCH_END: {
        const w = this.wins[0] > this.wins[1] ? 0 : 1;
        this._announce(`${upper(this.fighters[w].data.displayName)} GAGNE !`, 3.0, GOLD);
        break;
      }
    }
    this._emit('phase', p);
  }

  _resetRound() {
    this.timerFrames = ROUND_FRAMES;
    for (const pr of this.projectiles) {
      pr.alive = false;
      if (this._fx) this._emit('projectile_end', pr);
    }
    this.projectiles.length = 0;
    for (let i = 0; i < 2; i++) {
      const ft = this.fighters[i];
      const carry = (i === 0 && this.survival && this.roundNum === 1) ? this.carryHpRatio : 1.0;
      ft.hp = ft.data.maxHp * carry;
      ft.stamina = ft.data.maxStamina;
      ft.energy = this.roundNum > 1 ? ft.energy * 0.5 : 0.0;
      if (this.training) ft.energy = i === 0 ? 100.0 : 30.0;
      ft.transformed = false;
      ft.transformLeft = 0;
      ft.powerCd = 0;
      ft.partner = null;
      ft.invuln = 0;
      ft._enter(S.IDLE, 'idle');
    }
    this._resetPositions();
    this.cineOwner = null;
    this.hitstop = 0;
    this.timeScale = 1.0;
    this.slowmoFrames = 0;
  }

  /** Texte du chrono ('∞' en entraînement). */
  timerText() {
    if (this.training) return '∞';
    return String(Math.ceil(this.timerFrames / 60));
  }

  // =============================================================== combat
  _getCmd(i) {
    const ai = this.ais[i];
    if (ai !== null) {
      const t0 = Profiler.t();
      const c = ai.nextCmd(this.projectiles);
      Profiler.add('ai', t0);
      return c;
    }
    const c = this.inputProvider !== null ? this.inputProvider(i) : null;
    return c ?? this._emptyCmd;
  }

  _fightTick() {
    const f = this.fighters;
    const c0 = this._getCmd(0);
    const c1 = this._getCmd(1);
    if (this.hitstop > 0) {
      this.hitstop -= 1;
      for (const ft of f) ft.animFrozen = true;
      return;
    }
    let t0 = Profiler.t();
    for (let i = 0; i < 2; i++) {
      const ft = f[i];
      if (this.cineOwner !== null && ft !== this.cineOwner && ft.partner !== this.cineOwner) {
        ft.animFrozen = true;
        continue;
      }
      ft.animFrozen = false;
      ft.tick(i === 0 ? c0 : c1);
    }
    Profiler.add('logic.fighters', t0);
    t0 = Profiler.t();
    this._separate();
    for (const ft of f) this.clampPosition(ft.position);
    this._resolveStrikes();
    Profiler.add('logic.collide', t0);
    this._timedProjectiles();
    if (this._fx && this.cameraMode === 'grab') {
      if (f[0].state !== S.GRAB_ATK && f[1].state !== S.GRAB_ATK && f[0].state !== S.PIN_ATK && f[1].state !== S.PIN_ATK) {
        this._camRelease();
      }
    }
    if (this._fx && this.cameraMode === 'focus' && this.cineOwner === null) {
      if (f[0].state !== S.GRAB_ATK && f[1].state !== S.GRAB_ATK) this._camRelease();
    }
    if (this.training) {
      for (let i = 0; i < 2; i++) {
        const ft = f[i];
        if (this.tick - this.lastHitTick[i] > 120 && ft.isNeutral()) {
          ft.hp = moveToward(ft.hp, ft.data.maxHp, ft.data.maxHp * DT);
        }
      }
      // les informations d'entraînement sont calculées à la demande : trainingInfoText()
    } else if (this.cineOwner === null) {
      this.timerFrames -= 1;
      if (this.timerFrames <= 0) {
        this._timeOver();
        return;
      }
    }
    for (let i = 0; i < 2; i++) {
      const ft = f[i];
      const down = ft.hp <= 0.0 && (ft.state === S.KO || ft.state === S.KNOCKDOWN);
      if (this.training && down) {
        // entraînement : pas de fin de manche, le combattant se relève avec sa vie
        ft.hp = ft.data.maxHp;
        const air = ft.position.y > 0.01;
        ft._enter(S.KNOCKDOWN, air ? 'knock_fly' : 'lying');
        ft.kdPhase = air ? 0 : 1;
        this._sideMsg(1 - i, 'K.O. (entraînement)');
        continue;
      }
      if (down) {
        if (ft.state !== S.KO) ft._enter(S.KO, 'lying');
        this._roundOver(1 - i, 'ko');
        return;
      }
    }
  }

  _separate() {
    const a = this.fighters[0];
    const b = this.fighters[1];
    for (const ft of this.fighters) {
      if (NO_SEPARATE[ft.state] === 1 || ft.isLying()) return;
    }
    if (Math.abs(a.position.y - b.position.y) > 1.2) return;
    const dx = b.position.x - a.position.x;
    const dz = b.position.z - a.position.z;
    const minD = 0.58 * (a.data.bulk + b.data.bulk) * 0.5 + 0.08;
    const l = flatLen(dx, dz);
    if (l < minD) {
      let nx, nz;
      if (l > 0.001) {
        nx = dx / l;
        nz = dz / l;
      } else {
        const r = a.right(this._tmp);
        nx = r.x;
        nz = r.z;
      }
      const push = (minD - l) * 0.5;
      a.position.x -= nx * push;
      a.position.z -= nz * push;
      b.position.x += nx * push;
      b.position.z += nz * push;
    }
  }

  _resolveStrikes() {
    const f = this.fighters;
    let n = 0;
    for (let i = 0; i < 2; i++) {
      const a = f[i];
      const d = f[1 - i];
      if (!a.isHitActive()) continue;
      const hb = a.hitboxWorld(this._hb[i]);
      if (d.state === S.DODGE && !a.evadeNotified && a.flatDist(d) < 2.3) {
        a.evadeNotified = true;
        d.counterReady = 40;
        this._sideMsg(d.index, 'ESQUIVE !');
      }
      if (!d.canBeStruck()) continue;
      const hurts = d.hurtboxes();
      for (let k = 0; k < hurts.length; k++) {
        const hurt = hurts[k];
        if (segDist(hb, hurt[0], hurt[1]) <= hurt[2] + a.move.hitboxRadius) {
          this._hitters[n++] = i;
          break;
        }
      }
    }
    // les échanges simultanés sont résolus ensemble (« trade »)
    for (let k = 0; k < n; k++) {
      const i = this._hitters[k];
      this._onStrike(f[i], f[1 - i], this._hb[i]);
    }
  }

  /** Vrai si `d` fait face à `a` (cône de garde). */
  static _facing(d, a) {
    const tx = a.position.x - d.position.x;
    const tz = a.position.z - d.position.z;
    const l = flatLen(tx, tz);
    if (l === 0) return false; // vecteur nul normalisé = nul (Godot) : produit scalaire 0
    const fx = -Math.sin(d.rotY);
    const fz = -Math.cos(d.rotY);
    return (fx * tx + fz * tz) / l > 0.2;
  }

  _onStrike(a, d, hb) {
    const m = a.move;
    a.onMoveConnected();
    const blocking = (d.state === S.BLOCK || d.state === S.BLOCKSTUN) && Match._facing(d, a) && !m.unblockable;
    const isUlt = m === ULT_MOVE;
    if (blocking) {
      if (d.state === S.BLOCK && d.tickCount - d.blockPressTick <= PARRY_WINDOW && !isUlt) {
        a.stagger(34);
        d.gainEnergy(12.0);
        d.counterReady = 40;
        this.stats.parries[d.index] += 1;
        this.hitstop = 10;
        this._spark(hb, C_PARRY_SPARK, true);
        this._sfx('block', 0.02);
        this._announce('CONTRE !', 0.8, C_PARRY_TEXT);
        this.excitement += 0.15;
        return;
      }
      d.receiveBlock(a, m, m.damage * (isUlt ? 0.15 : 0.0));
      a.gainEnergy(1.0);
      this.hitstop = 3;
      this._spark(hb, C_BLOCK_SPARK, false);
      this._sfx('block');
      return;
    }
    let dmg = m.damage * a.dmgMult() / d.data.defenseMult;
    const counter = d.inStartup();
    if (counter) {
      dmg *= 1.25;
      this._sideMsg(a.index, 'COUP DE CONTRE');
    }
    if (a.counterReady > 0) {
      dmg *= 1.35;
      a.counterReady = 0;
      this._sideMsg(a.index, 'CONTRE-ATTAQUE !');
    }
    dmg *= Math.max(0.45, Math.pow(0.88, d.comboTaken));
    if (isUlt) {
      this._startUltimate(a, d);
      return;
    }
    d.receiveHit(a, m, dmg, hb.y - d.position.y);
    a.gainEnergy(dmg * 0.6);
    this.lastHitTick[d.index] = this.tick;
    this.stats.hits[a.index] += 1;
    this.stats.damage[a.index] += dmg;
    this.stats.maxCombo[a.index] = Math.max(this.stats.maxCombo[a.index], d.comboTaken);
    this.hitstop = m.hitstop + (counter ? 2 : 0);
    const heavy = m.damage >= 11.0;
    this._spark(hb, a.transformed ? a.data.auraColor : C_HIT_SPARK, heavy);
    this._shake(m.shake);
    this._sfx(heavy ? 'hit_heavy' : 'hit_light');
    this._combo(a.index, d.comboTaken);
    this.excitement += 0.04 + (heavy ? 0.08 : 0.0);
    if (heavy) this._vibrate(30);
    if (d.hp <= 0.0) this._onKoHit(a, d);
  }

  _onKoHit(a, d) {
    this.timeScale = 0.3;
    this.slowmoFrames = 40;
    this._shake(0.6);
    this._sfx('ko');
  }

  _startUltimate(a, d) {
    const predicted = a.data.ultimateDamage * a.dmgMult();
    this.finisherPending = d.hp <= predicted;
    this.stats.ults[a.index] += 1;
    a.beginGrabSequence(d, 'ultimate');
    this.cineOwner = a;
    this.hitstop = 6;
    this._camFocus(a, 2.5, 3.4, 1.5, 120);
    if (this.finisherPending) {
      this._announce('TECHNIQUE DE FINITION', 2.0, C_FINISH);
      this._subtitle(a.data.finisherName, 2.4);
    } else {
      this._announce(upper(a.data.ultimateName), 1.6, colorLightened(a.data.auraColor, 0.3));
    }
    this._sfx('power');
    this.excitement = 1.0;
  }

  /** Tentative de prise (appelée par le combattant pendant sa fenêtre de saisie). */
  tryGrab(a, kind) {
    const d = a.opponent;
    if (!d.canBeGrabbed()) return false;
    if (a.flatDist(d) > 1.2) return false;
    if (!Match._facingDir(a, d, 0.5)) return false;
    if (d.state === S.GRAB_TRY && d.sframe >= 8 && d.sframe <= 10) {
      // deux prises simultanées : dégagement mutuel
      this.grabTech(a, d);
      return true;
    }
    a.beginGrabSequence(d, kind);
    this.stats.grabs[a.index] += 1;
    this._camGrab();
    this._subtitle(GRAB_SEQS[kind].name, 1.4);
    this._sfx('whoosh');
    return true;
  }

  /** Vrai si l'avant de `a` pointe vers `d` avec un cosinus >= seuil. */
  static _facingDir(a, d, threshold) {
    const tx = d.position.x - a.position.x;
    const tz = d.position.z - a.position.z;
    const l = flatLen(tx, tz);
    const dot = l === 0 ? 0 : (-Math.sin(a.rotY) * tx - Math.cos(a.rotY) * tz) / l;
    return dot >= threshold;
  }

  grabTech(a, d) {
    a.partner = null;
    d.partner = null;
    a._recover(18, 'hit_high');
    d._recover(18, 'hit_high2');
    a.position.addScaled(a.fwd(this._tmp), -0.45);
    d.position.addScaled(d.fwd(this._tmp), -0.45);
    this._sideMsg(d.index, 'DÉGAGEMENT !');
    this._camRelease();
    this._sfx('block');
  }

  applySequenceHit(a, d, dmg, final) {
    dmg /= d.data.defenseMult;
    d.hp = Math.max(0.0, d.hp - dmg);
    d.lastDamage = dmg;
    a.gainEnergy(dmg * 0.4);
    d.gainEnergy(dmg * 0.3);
    this.stats.hits[a.index] += 1;
    this.stats.damage[a.index] += dmg;
    this.lastHitTick[d.index] = this.tick;
    d.flash();
    const isUlt = a.grabKind === 'ultimate';
    if (final) {
      this.hitstop = 8;
      if (this._fx) {
        const p = this._joint(d, 'chest', this._tmp);
        this._dust(d.position, true);
        this._ring(d.position.x, d.position.z, isUlt ? a.data.auraColor : C_SLAM_RING, isUlt ? 3.5 : 2.2, 0.5);
        if (isUlt) this._burst(p, a.data.auraColor, 2.0, 0.5);
      }
      this._shake(isUlt ? 0.7 : 0.5);
      this._sfx('slam');
      this.excitement = 1.0;
      this._vibrate(60);
      if (isUlt) {
        this.timeScale = 0.3;
        this.slowmoFrames = 30;
        this.cineOwner = null;
        if (d.hp <= 0.0) this._announce('FINITION !', 1.6, C_FINISH);
      }
    } else {
      this.hitstop = 3;
      if (this._fx) this._spark(this._joint(d, 'chest', this._tmp), isUlt ? a.data.auraColor : C_SEQ_SPARK, false);
      this._sfx(isUlt ? 'zap' : 'hit_light');
    }
  }

  // =============================================================== tombé
  startPin(a, d) {
    a.startPin(d);
    this._camGrab();
    this._announce('TOMBÉ !', 0.8, WHITE);
  }

  pinCount(a, n) {
    this._announce(String(n), 0.6, GOLD);
    this._sfx('hit_heavy', 0.0);
    this.excitement += 0.2;
  }

  pinWin(a, d) {
    if (this.training) {
      this._announce('3 ! (entraînement)', 1.0, WHITE);
      this.pinEscape(a, d);
      return;
    }
    d.hp = 0.0;
    d._enter(S.KO, 'lying');
    a._enter(S.RECOVER, 'getup');
    a.stunLen = 26;
    this._roundOver(a.index, 'pin');
  }

  pinEscape(a, d) {
    d.escapePin();
    a._recover(24, 'getup');
    a.partner = null;
    this._sideMsg(d.index, 'DÉGAGÉ !');
    this._camRelease();
  }

  // =============================================================== mystique
  spawnPower(o, p) {
    const pr = new Projectile().setup(o, p);
    this.stats.powers[o.index] += 1;
    this.projectiles.push(pr);
    if (this._fx) {
      this._emit('projectile_spawn', pr);
      this._burst(pr.pos, p.color, 0.8, 0.25);
      if (pr.isGround()) this._dust(pr.pos, true);
    }
    this._shake(0.2);
    this._sfx(p.kind === PowerKind.ORB ? 'zap' : 'power');
  }

  /** Coup équivalent d'un pouvoir (pour la réception : étourdissement, recul, projection). */
  _powerMove(p) {
    let m = this._powerMoves.get(p.id);
    if (m === undefined) {
      m = new MoveData({
        id: p.id, displayName: p.displayName, damage: p.damage, hitStun: 24, blockStun: 16, push: 0.6,
        hitstop: 6, launches: p.kind === PowerKind.SHOCKWAVE, launchVelocity: new Vec3(0, 4.5, 2.0),
      });
      this._powerMoves.set(p.id, m);
    }
    return m;
  }

  _timedProjectiles() {
    const t0 = Profiler.t();
    this._updateProjectiles();
    Profiler.add('logic.projectiles', t0);
  }

  _updateProjectiles() {
    const list = this.projectiles;
    const tmp = this._tmp;
    for (let i = 0; i < list.length; i++) {
      const pr = list[i];
      if (!pr.alive) continue;
      const stepLen = pr.speed * DT;
      pr.pos.addScaled(pr.dir, stepLen);
      pr.traveled += stepLen;
      // collision entre projectiles : annulation mutuelle
      for (let j = 0; j < list.length; j++) {
        const other = list[j];
        if (other !== pr && other.alive && other.ownerF !== pr.ownerF && other.pos.distanceTo(pr.pos) < 0.7) {
          pr.alive = false;
          other.alive = false;
          if (this._fx) {
            tmp.copy(pr.pos).add(other.pos).scale(0.5);
            this._burst(tmp, WHITE, 1.4, 0.3);
          }
          this._sfx('zap');
        }
      }
      if (!pr.alive) continue;
      const owner = pr.ownerF;
      const t = owner.opponent;
      const color = pr.power.color;
      if (!t.isInvulnerable() && !t.isLying() && pr.touches(t)) {
        pr.alive = false;
        const m = this._powerMove(pr.power);
        const blocking = (t.state === S.BLOCK || t.state === S.BLOCKSTUN) && Match._facing(t, owner);
        if (blocking) {
          t.receiveBlock(owner, m, pr.damage * 0.25);
          this._spark(pr.pos, color, false);
          this._sfx('block');
        } else {
          const dmg = pr.damage / t.data.defenseMult * Math.max(0.45, Math.pow(0.88, t.comboTaken));
          t.receiveHit(owner, m, dmg, 1.3);
          owner.gainEnergy(dmg * 0.3);
          this.lastHitTick[t.index] = this.tick;
          this.stats.hits[owner.index] += 1;
          this.stats.damage[owner.index] += dmg;
          this.hitstop = 6;
          if (this._fx) {
            tmp.copy(pr.pos);
            if (pr.isGround()) tmp.y += 0.8;
            this._spark(tmp, color, true);
            tmp.copy(t.position);
            tmp.y += 1.0;
            this._burst(tmp, color, 1.2, 0.3);
          }
          this._shake(0.35);
          this._sfx('hit_heavy');
          if (t.hp <= 0.0) this._onKoHit(owner, t);
        }
      } else if (pr.traveled > pr.power.rangeM || Math.abs(pr.pos.x) > 4.5 || Math.abs(pr.pos.z) > 4.5) {
        pr.alive = false;
        this._burst(pr.pos, color, 0.6, 0.2);
      }
    }
    for (let i = list.length - 1; i >= 0; i--) {
      if (!list[i].alive) {
        if (this._fx) this._emit('projectile_end', list[i]);
        list.splice(i, 1);
      }
    }
  }

  // =============================================================== cinématiques
  beginCinematic(owner, kind, frames) {
    this.cineOwner = owner;
    this.stats.transforms[owner.index] += 1;
    this._camFocus(owner, frames / 60.0, 2.7, 1.3, 75);
    this._announce(upper(owner.data.transformName), 1.4, colorLightened(owner.data.auraColor, 0.3));
    this._sfx('transform', 0.0);
    this.excitement = 1.0;
    this._ring(owner.position.x, owner.position.z, owner.data.auraColor, 2.4, 1.2);
  }

  endCinematic(owner) {
    if (this.cineOwner === owner) this.cineOwner = null;
    this._camRelease();
  }

  // =============================================================== manches
  _timeOver() {
    const r0 = this.fighters[0].hpRatio();
    const r1 = this.fighters[1].hpRatio();
    this._announce('TEMPS ÉCOULÉ', 1.5, WHITE);
    if (Math.abs(r0 - r1) < 0.001) {
      this.wins[0] += 1;
      this.wins[1] += 1;
      this._roundOver(-1, 'draw');
    } else {
      this._roundOver(r0 > r1 ? 0 : 1, 'time');
    }
  }

  _roundOver(winner, reason) {
    if (this.phase !== Phase.FIGHT) return;
    this.roundWinner = winner;
    this.endReason = reason;
    if (winner >= 0) this.wins[winner] += 1;
    this._startPhase(Phase.ROUND_END);
    this.cineOwner = null;
    if (reason === 'ko' || reason === 'pin') {
      this.timeScale = 0.35;
      this.slowmoFrames = 45;
      this._sfx('ko');
      this._sfx('cheer');
      this._announce(reason === 'ko' ? 'K.O. !' : '1, 2, 3 — TOMBÉ !', 2.0, C_KO);
    }
    this.excitement = 1.0;
    if (this.training) this.roundNum += 1;
  }

  _victoryPose() {
    if (this.roundWinner < 0) return;
    const w = this.fighters[this.roundWinner];
    const l = w.opponent;
    w.playPresentation(S.VICTORY, w.data.victoryAnim);
    w.faceNow();
    if (l.state !== S.KO) l.playPresentation(S.DEFEAT, 'defeat');
    this._camFocus(w, 3.0, 3.0, 1.45, 50);
    this._subtitle(`${w.data.displayName} remporte la manche`, 2.0);
  }

  _result() {
    const w = this.wins[0] > this.wins[1] ? 0 : 1;
    const s = this.stats;
    return {
      winner: w,
      p1Won: w === 0,
      wins: this.wins.slice(),
      stats: {
        hits: s.hits.slice(), damage: s.damage.slice(), maxCombo: s.maxCombo.slice(), parries: s.parries.slice(),
        grabs: s.grabs.slice(), powers: s.powers.slice(), transforms: s.transforms.slice(), ults: s.ults.slice(),
        ticks: s.ticks,
      },
      p1: this.fighters[0].data.id,
      p2: this.fighters[1].data.id,
      reason: this.endReason,
      ticks: this.tick,
    };
  }

  // =============================================================== événements des combattants
  _onFighterEvent(ft, kind, info) {
    if (this.headless) return;
    const p = ft.position;
    switch (kind) {
      case 'whoosh':
        this._sfx('whoosh', 0.15, -6.0);
        break;
      case 'dodge':
        this._sfx('whoosh', 0.1, -3.0);
        break;
      case 'land':
        this._dust(p, !info.soft);
        if (!info.soft) {
          this._sfx('slam', 0.1, -3.0);
          this._shake(0.25);
        }
        break;
      case 'denied':
        if (this.ais[ft.index] === null) this._sideMsg(ft.index, DENIED_MSG[info.what] ?? '');
        break;
      case 'guard_break':
        this._sideMsg(ft.opponent.index, 'GARDE BRISÉE !');
        this._sfx('hit_heavy');
        break;
      case 'transform_burst': {
        const c = ft.data.auraColor;
        const chest = this._tmp.copy(p);
        chest.y += 1.0;
        this._burst(chest, c, 2.4, 0.6);
        this._ring(p.x, p.z, c, 4.0, 0.7);
        this._dust(p, true);
        this._shake(0.45);
        this._sfx('power', 0.0);
        this._vibrate(80);
        break;
      }
      case 'transform_end': {
        const chest = this._tmp.copy(p);
        chest.y += 1.0;
        this._burst(chest, ft.data.auraColor, 1.0, 0.3);
        break;
      }
      case 'cast_start':
        this._burst(this._joint(ft, 'hd_r', this._tmp), ft.data.power.color, 0.5, 0.3);
        break;
      case 'ult_rush':
        this._sideMsg(ft.index, upper(ft.data.ultimateName));
        this._sfx('power', 0.05);
        this._ring(p.x, p.z, ft.data.auraColor, 2.0, 0.4);
        break;
    }
    this._emit('fighter_event', { index: ft.index, kind, info });
  }

  // =============================================================== entraînement
  /** Mode mannequin de l'adversaire (0 = IA, 1 = immobile, 2 = garde, 3 = esquive). */
  setDummyMode(m) {
    if (this.ais[1]) this.ais[1].dummyMode = m;
  }

  /** Panneau d'information de l'entraînement (calculé à la demande par le HUD). */
  trainingInfoText() {
    const p = this.fighters[0];
    const m = p.move;
    let txt = 'ENTRAÎNEMENT\n';
    if (m) {
      const adv = m.blockStun - (m.active - 1 + m.recovery);
      txt += `${m.displayName} : ${m.startup}/${m.active}/${m.recovery} frames\n`;
      txt += `Dégâts ${(m.damage * p.dmgMult()).toFixed(0)}  |  Avantage garde ${adv >= 0 ? '+' : ''}${adv}\n`;
    }
    txt += `Dernier coup subi : ${this.fighters[1].lastDamage.toFixed(1)}\n`;
    txt += `Combo max : ${this.stats.maxCombo[0]}`;
    return txt;
  }
}
