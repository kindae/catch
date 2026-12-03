// Tests unitaires de la logique de combat (node:test, sans Three.js ni DOM).
// Lancer : node --test tests/unit/
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { baseMoves, colorDarkened, colorLightened, MoveData } from '../../src/data/moves.js';
import { Roster } from '../../src/data/roster.js';
import { GRAB_SEQS, grabOffsetAt } from '../../src/data/grabs.js';
import { ARENAS } from '../../src/data/arenas.js';
import { Fighter, FighterCmd, S, ULT_MOVE } from '../../src/logic/fighter.js';
import { Match, Phase } from '../../src/logic/match.js';
import { FighterAI } from '../../src/logic/ai.js';
import { Rng } from '../../src/core/rng.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const assertNear = (a, b, eps = 1e-6, msg = '') => assert.ok(near(a, b, eps), `${msg} attendu ${b}, obtenu ${a}`);

/**
 * Match piloté à la main : les deux combattants sont « humains » et reçoivent les commandes
 * de `cmds`. Les actions pressées sont effacées après chaque tick (appui unique).
 */
function manualMatch({ p1 = 'mokonzi', p2 = 'nkosi', training = false, headless = true } = {}) {
  const cmds = [new FighterCmd(), new FighterCmd()];
  const m = new Match({
    p1: Roster.byId(p1), p2: Roster.byId(p2), training, headless, inputProvider: (i) => cmds[i],
  });
  const events = [];
  for (const name of ['announce', 'subtitle', 'side_msg', 'combo', 'sfx', 'spark', 'camera', 'phase', 'finished',
    'projectile_spawn', 'projectile_end', 'fighter_event']) {
    m.events.on(name, (data) => events.push({ name, data }));
  }
  let guard = 0;
  while (m.phase !== Phase.FIGHT && guard++ < 1000) {
    if (!headless) m.requestSkip();
    m.step();
  }
  const step = (n = 1) => {
    for (let i = 0; i < n; i++) {
      m.step();
      cmds[0].pressed.clear();
      cmds[1].pressed.clear();
    }
  };
  return { m, cmds, step, events, a: m.fighters[0], b: m.fighters[1] };
}

/** Place les deux combattants face à face à `dist` mètres sur l'axe X. */
function placeFacing(a, b, dist) {
  a.position.set(-dist / 2, 0, 0);
  b.position.set(dist / 2, 0, 0);
  a.faceNow();
  b.faceNow();
}

/** Avance jusqu'à ce que `cond` soit vrai (au plus `max` ticks) ; renvoie le nombre de ticks. */
function stepUntil(ctx, cond, max = 600) {
  for (let i = 1; i <= max; i++) {
    ctx.step();
    if (cond()) return i;
  }
  throw new Error('condition jamais atteinte');
}

// =================================================================== données
describe('données', () => {
  test('frame data du jeu de coups commun', () => {
    const m = baseMoves();
    assert.equal(m.jab.startup, 6);
    assert.equal(m.jab.active, 2);
    assert.equal(m.jab.recovery, 11);
    assert.equal(m.jab.totalFrames(), 19);
    assert.equal(m.jab.isActive(6), false);
    assert.equal(m.jab.isActive(7), true);
    assert.equal(m.jab.isActive(8), true);
    assert.equal(m.jab.isActive(9), false);
    assert.deepEqual(m.jab.chain, { punch: 'cross', kick: 'kick_mid' });
    assert.equal(m.air_kick.aerial, true);
    assert.equal(m.heavy.launches, true);
    assert.equal(m.kick_high.launchVelocity.z, 3.6);
    assert.equal(Object.keys(m).length, 9);
  });

  test('personnalisation par combattant sans partage de données', () => {
    const mk = Roster.byId('mokonzi');
    const nk = Roster.byId('nkosi');
    assert.equal(mk.move('jab').startup, 7);
    assert.equal(mk.move('heavy').damage, 17);
    assert.equal(mk.move('heavy').displayName, 'Marteau de Kin');
    assert.equal(mk.move('uppercut').damage, 12);
    assert.equal(nk.move('jab').startup, 5);
    assert.equal(nk.move('jab').recovery, 9);
    assert.equal(nk.move('cross').startup, 7);
    assert.equal(nk.move('kick_mid').recovery, 14);
    assert.equal(nk.move('spin_kick').startup, 12);
    assert.equal(nk.move('spin_kick').displayName, 'Tornade de Matonge');
    assert.equal(nk.move('heavy').damage, 15);
    assert.notEqual(mk.move('jab').hitboxOffset, nk.move('jab').hitboxOffset);
    assert.equal(mk.power.displayName, 'Onde de choc');
    assert.equal(nk.power.displayName, 'Éclair mystique');
  });

  test('registre, arènes, tenues', () => {
    assert.equal(Roster.all().length, 8);
    assert.deepEqual(Roster.playable().map((f) => f.id), ['mokonzi', 'nkosi']);
    assert.equal(Roster.byId('inconnu').id, 'mokonzi');
    assert.equal(Roster.byId('mamba').playable, false);
    assert.equal(Roster.byId('mamba').power.implemented, false);
    assert.equal(ARENAS.filter((a) => a.available).length, 1);
    const mk = Roster.byId('mokonzi');
    // 3 tenues d'origine (Godot) + 3 tenues de boutique ajoutées après
    assert.equal(mk.costumes.length, 6);
    assert.equal(mk.costume(2).unlock, 'tournament_win');
    assert.equal(mk.costume(9).unlock, 'shop');
    assert.deepEqual(Roster.byId('mamba').costume(0), {});
    assert.deepEqual(colorDarkened([1, 0.5, 0], 0.2), [0.8, 0.4, 0]);
    assert.deepEqual(colorLightened([0, 0.5, 1], 0.5), [0.5, 0.75, 1]);
  });

  test('copie profonde d\'un coup', () => {
    const a = new MoveData({ id: 'x', chain: { punch: 'y' } });
    const b = a.duplicateWith({ damage: 99 });
    b.hitboxOffset.x = 5;
    b.chain.kick = 'z';
    assert.equal(a.hitboxOffset.x, 0);
    assert.deepEqual(a.chain, { punch: 'y' });
    assert.equal(b.damage, 99);
  });

  test('trajectoire des prises (interpolation lissée)', () => {
    const slam = GRAB_SEQS.slam;
    assert.equal(grabOffsetAt(slam, 0), 0.62);
    assert.equal(grabOffsetAt(slam, -3), 0.62);
    assertNear(grabOffsetAt(slam, 5), 0.585);
    assert.equal(grabOffsetAt(slam, 72), 1.15);
    assert.equal(grabOffsetAt(slam, 500), 1.15);
    assert.equal(GRAB_SEQS.ultimate.hits.length, 6);
  });
});

// =================================================================== repères et zones de frappe
describe('hitbox / hurtbox', () => {
  test('repère : avant, droite et hitbox dans le monde', () => {
    const f = new Fighter(Roster.byId('mokonzi'), 0);
    f.position.set(1, 0, 2);
    f.rotY = 0;
    const fw = f.fwd();
    assertNear(fw.x, 0); assertNear(fw.z, -1);
    const r = f.right();
    assertNear(r.x, 1); assertNear(r.z, 0);
    f.move = f.data.move('jab');
    let hb = f.hitboxWorld();
    assertNear(hb.x, 1 - 0.08); assertNear(hb.y, 1.5); assertNear(hb.z, 2 - 0.78);
    // tourné vers +X (rotY = -90°) : la hitbox passe devant, en +X
    f.rotY = -Math.PI / 2;
    hb = f.hitboxWorld();
    assertNear(hb.x, 1 + 0.78); assertNear(hb.z, 2 - 0.08);
  });

  test('capsules vulnérables debout, en esquive et au sol', () => {
    const f = new Fighter(Roster.byId('nkosi'), 1);
    f.position.set(0, 0, 0);
    let h = f.hurtboxes();
    assert.equal(h.length, 2);
    assertNear(h[0][1].y, 1.42 * 0.98);
    assertNear(h[0][2], 0.27 * 0.9);
    assertNear(h[1][2], 0.14);
    f.state = S.DODGE;
    h = f.hurtboxes();
    assertNear(h[0][1].y, 1.15 * 0.98);
    f.state = S.KNOCKDOWN;
    h = f.hurtboxes();
    assert.equal(h.length, 1);
    assertNear(h[0][2], 0.36);
  });

  test('le direct touche à portée, à la bonne frame, avec les bons dégâts', () => {
    const ctx = manualMatch();
    const { a, b, cmds, m } = ctx;
    placeFacing(a, b, 1.0);
    cmds[0].press('punch');
    const hp0 = b.hp;
    const n = stepUntil(ctx, () => b.hp < hp0, 30);
    // direct de Mokonzi : startup 7 -> première frame active = 8 ; le tick de l'appui est la frame 0
    assert.equal(n, 9);
    assertNear(hp0 - b.hp, 6 * 1.12 / 1.05, 1e-9, 'dégâts');
    assert.equal(b.state, S.HITSTUN);
    assert.equal(m.hitstop, 4);
    assert.equal(m.stats.hits[0], 1);
    assert.equal(a.moveConnected, true);
  });

  test('le direct manque hors de portée', () => {
    const ctx = manualMatch();
    const { a, b, cmds } = ctx;
    placeFacing(a, b, 2.2);
    cmds[0].press('punch');
    const hp0 = b.hp;
    ctx.step(25);
    assert.equal(b.hp, hp0);
    assert.equal(a.state, S.IDLE);
  });

  test('coup lancé : projection au sol puis relevé', () => {
    const ctx = manualMatch();
    const { a, b, cmds } = ctx;
    placeFacing(a, b, 1.1);
    cmds[0].dir.set(1, 0, 0); // avant tenu + poing = Marteau (projette)
    cmds[0].press('punch');
    stepUntil(ctx, () => b.state === S.KNOCKDOWN, 40);
    cmds[0].dir.set(0, 0, 0);
    assert.equal(b.anim, 'knock_fly');
    stepUntil(ctx, () => b.kdPhase === 1, 120);
    stepUntil(ctx, () => b.state === S.GETUP, 120);
    stepUntil(ctx, () => b.state === S.IDLE, 60);
  });
});

// =================================================================== garde et contre
describe('garde / contre', () => {
  test('garde tenue : aucun dégât, étourdissement de garde, endurance consommée', () => {
    const ctx = manualMatch();
    const { a, b, cmds } = ctx;
    placeFacing(a, b, 1.0);
    cmds[1].block = true;
    ctx.step(12); // garde levée depuis longtemps : pas de parade
    assert.equal(b.state, S.BLOCK);
    const hp0 = b.hp;
    const st0 = b.stamina;
    cmds[0].press('punch');
    stepUntil(ctx, () => b.state === S.BLOCKSTUN, 20);
    assert.equal(b.hp, hp0);
    assert.ok(b.stamina < st0 - 5, 'endurance consommée');
    assert.equal(ctx.m.stats.parries[1], 0);
    assert.equal(ctx.m.hitstop, 3);
  });

  test('parade : garde levée dans les 6 frames avant l\'impact', () => {
    const ctx = manualMatch({ headless: false });
    const { a, b, cmds, m, events } = ctx;
    placeFacing(a, b, 1.0);
    cmds[0].press('punch');
    ctx.step(5); // l'impact aura lieu au tick 8
    cmds[1].block = true;
    stepUntil(ctx, () => a.state === S.STAGGER, 10);
    assert.equal(m.stats.parries[1], 1);
    assert.equal(b.counterReady > 0, true);
    assert.equal(m.hitstop, 10);
    assert.ok(events.some((e) => e.name === 'announce' && e.data.text === 'CONTRE !'));
    const spark = events.find((e) => e.name === 'spark');
    assert.deepEqual(spark.data.color, [0.6, 0.9, 1.0]);
    assert.equal(spark.data.big, true);
  });

  test('de dos, la garde ne protège pas', () => {
    const ctx = manualMatch();
    const { a, b, cmds } = ctx;
    placeFacing(a, b, 1.0);
    cmds[1].block = true;
    ctx.step(12);
    b.rotY += Math.PI; // tourne le dos
    b._track = () => {}; // empêche le recadrage automatique pendant le test
    const hp0 = b.hp;
    cmds[0].press('punch');
    stepUntil(ctx, () => b.hp < hp0, 20);
    assert.equal(b.state, S.HITSTUN);
  });

  test('contre-attaque après une esquive réussie (+35 %)', () => {
    const ctx = manualMatch({ headless: false });
    const { a, b, events } = ctx;
    placeFacing(a, b, 1.0);
    b.counterReady = 40;
    const hp0 = a.hp;
    ctx.cmds[1].press('punch');
    stepUntil(ctx, () => a.hp < hp0, 20);
    assertNear(hp0 - a.hp, 6 * 0.95 / 0.92 * 1.35, 1e-9);
    assert.ok(events.some((e) => e.name === 'side_msg' && e.data.text === 'CONTRE-ATTAQUE !'));
  });
});

// =================================================================== prises synchronisées
describe('prises synchronisées', () => {
  test('body slam : défenseur calé sur l\'attaquant à chaque frame, dégâts à la frame 53', () => {
    const ctx = manualMatch();
    const { a, b, cmds, m } = ctx;
    placeFacing(a, b, 0.9);
    cmds[0].press('grab');
    stepUntil(ctx, () => a.state === S.GRAB_ATK, 12);
    assert.equal(b.state, S.GRABBED);
    assert.equal(a.partner, b);
    assert.equal(b.partner, a);
    assert.equal(m.stats.grabs[0], 1);
    const seq = GRAB_SEQS.slam;
    const hp0 = b.hp;
    let hitAt = -1;
    while (a.state === S.GRAB_ATK) {
      ctx.step();
      if (a.state !== S.GRAB_ATK) break;
      const off = grabOffsetAt(seq, a.sframe);
      const f = a.fwd();
      assertNear(b.position.x, a.position.x + f.x * off, 1e-9, 'x calé');
      assertNear(b.position.z, a.position.z + f.z * off, 1e-9, 'z calé');
      assert.equal(b.position.y, 0);
      assert.equal(b.animFrame, a.animFrame, 'animations synchronisées');
      assert.equal(b.anim, 'slam_def');
      if (hitAt < 0 && b.hp < hp0) hitAt = a.sframe;
    }
    assert.equal(hitAt, seq.hitFrame);
    assertNear(hp0 - b.hp, 16 * 1.12 / 1.05, 1e-9, 'dégâts du slam');
    assert.equal(a.state, S.IDLE);
    assert.equal(b.state, S.KNOCKDOWN);
    assert.equal(b.anim, 'lying');
    assert.equal(a.partner, null);
    assert.equal(b.partner, null);
  });

  test('projection (direction tenue) et dégagement dans la fenêtre de 12 frames', () => {
    const ctx = manualMatch({ headless: false });
    const { a, b, cmds, events } = ctx;
    placeFacing(a, b, 0.9);
    cmds[0].dir.set(1, 0, 0);
    cmds[0].press('grab');
    stepUntil(ctx, () => a.state === S.GRAB_ATK, 12);
    cmds[0].dir.set(0, 0, 0);
    assert.equal(a.grabKind, 'throw');
    assert.ok(events.some((e) => e.name === 'subtitle' && e.data.text === 'Projection du Fleuve'));
    assert.ok(events.some((e) => e.name === 'camera' && e.data.mode === 'grab'));
    cmds[1].press('grab');
    ctx.step();
    assert.equal(a.state, S.RECOVER);
    assert.equal(b.state, S.RECOVER);
    assert.ok(events.some((e) => e.name === 'side_msg' && e.data.text === 'DÉGAGEMENT !'));
  });

  test('prise impossible de dos ou trop loin', () => {
    const ctx = manualMatch();
    const { a, b, cmds } = ctx;
    placeFacing(a, b, 1.5);
    cmds[0].press('grab');
    ctx.step(31);
    assert.equal(a.state, S.IDLE);
    assert.equal(b.state, S.IDLE);
  });
});

// =================================================================== transformation et ultime
describe('transformation', () => {
  test('énergie pleine : cinématique de 80 frames, adversaire figé, chrono arrêté', () => {
    const ctx = manualMatch({ headless: false });
    const { a, b, cmds, m, events } = ctx;
    a.energy = 100;
    cmds[0].press('ultimate');
    ctx.step();
    assert.equal(a.state, S.TRANSFORM);
    assert.equal(a.energy, 0);
    assert.equal(m.cineOwner, a);
    assert.equal(m.stats.transforms[0], 1);
    assert.ok(events.some((e) => e.name === 'announce' && e.data.text === 'COURONNE DE FEU'));
    const timer = m.timerFrames;
    ctx.step(2);
    assert.equal(b.animFrozen, true);
    assert.equal(m.timerFrames, timer);
    stepUntil(ctx, () => a.transformed, 60);
    assert.equal(a.sframe, 40);
    assert.equal(a.transformLeft, 720);
    assertNear(a.dmgMult(), 1.12 * 1.25);
    stepUntil(ctx, () => a.state === S.IDLE, 60);
    assert.equal(m.cineOwner, null);
    assert.equal(b.animFrozen, false);
    // la transformation s'épuise au bout de transformFrames
    const n = stepUntil(ctx, () => !a.transformed, 800);
    assert.ok(n >= 700 && n <= 720, `durée ${n}`);
    assert.ok(events.some((e) => e.name === 'fighter_event' && e.data.kind === 'transform_end'));
  });

  test('énergie insuffisante : refus signalé au joueur humain', () => {
    const ctx = manualMatch({ headless: false });
    const { a, cmds, events } = ctx;
    a.energy = 50;
    cmds[0].press('ultimate');
    ctx.step();
    assert.equal(a.state, S.IDLE);
    assert.ok(events.some((e) => e.name === 'side_msg' && e.data.text === 'ÉNERGIE INSUFFISANTE'));
  });

  test('charge ultime transformée : séquence de 150 frames, finition si la vie est basse', () => {
    const ctx = manualMatch({ headless: false });
    const { a, b, cmds, m, events } = ctx;
    placeFacing(a, b, 1.6);
    a.transformed = true;
    a.transformLeft = 600;
    b.hp = 10;
    cmds[0].press('ultimate');
    ctx.step();
    assert.equal(a.move, ULT_MOVE);
    stepUntil(ctx, () => a.state === S.GRAB_ATK, 40);
    assert.equal(a.grabKind, 'ultimate');
    assert.equal(m.finisherPending, true);
    assert.ok(events.some((e) => e.name === 'announce' && e.data.text === 'TECHNIQUE DE FINITION'));
    assert.equal(m.cineOwner, a);
    stepUntil(ctx, () => m.phase === Phase.ROUND_END, 400);
    assert.equal(m.endReason, 'ko');
    assert.equal(m.wins[0], 1);
    assert.equal(a.transformed, false);
  });
});

// =================================================================== tombé
describe('tombé', () => {
  test('adversaire à terre et affaibli : compte de 3 et manche gagnée', () => {
    const ctx = manualMatch({ headless: false });
    const { a, b, cmds, m, events } = ctx;
    placeFacing(a, b, 1.2);
    b.hp = 10;
    b.setLying(10);
    cmds[0].press('grab');
    ctx.step();
    assert.equal(a.state, S.PIN_ATK);
    assert.equal(b.state, S.PINNED);
    assert.equal(b.pinThreshold(), 3 + Math.trunc(12 * (1 - 10 / 92)));
    stepUntil(ctx, () => m.phase === Phase.ROUND_END, 200);
    assert.equal(m.endReason, 'pin');
    assert.equal(m.wins[0], 1);
    assert.equal(b.hp, 0);
    const counts = events.filter((e) => e.name === 'announce').map((e) => e.data.text);
    for (const t of ['TOMBÉ !', '1', '2', '3', '1, 2, 3 — TOMBÉ !']) assert.ok(counts.includes(t), t);
    assert.equal(m.timeScale, 0.35);
  });

  test('vie suffisante : dégagement automatique à 70 frames', () => {
    const ctx = manualMatch();
    const { a, b, cmds } = ctx;
    placeFacing(a, b, 1.2);
    b.setLying(10);
    cmds[0].press('grab');
    ctx.step();
    assert.equal(b.state, S.PINNED);
    stepUntil(ctx, () => b.state === S.GETUP, 80);
    assert.equal(b.sframe, 0);
    assert.equal(b.invuln, 20);
    assert.equal(a.state, S.RECOVER);
  });

  test('marteler les boutons libère du tombé', () => {
    const ctx = manualMatch();
    const { a, b, cmds } = ctx;
    placeFacing(a, b, 1.2);
    b.hp = 20;
    b.setLying(10);
    cmds[0].press('grab');
    ctx.step();
    const need = b.pinThreshold();
    let n = 0;
    while (b.state === S.PINNED && n < 60) {
      cmds[1].press('punch');
      ctx.step();
      n++;
    }
    assert.equal(b.state, S.GETUP);
    assert.equal(n, need);
  });
});

// =================================================================== mystique
describe('pouvoirs', () => {
  test('éclair de Nkosi : projectile à la frame 13, touche à distance', () => {
    const ctx = manualMatch({ p1: 'nkosi', p2: 'mokonzi' });
    const { a, b, cmds, m } = ctx;
    placeFacing(a, b, 3.0);
    a.energy = 30;
    cmds[0].press('power');
    ctx.step();
    assert.equal(a.state, S.CAST);
    assertNear(a.energy, 10, 0.05, 'énergie après le coût (20)');
    stepUntil(ctx, () => m.projectiles.length === 1, 20);
    assert.equal(a.sframe, 13);
    const hp0 = b.hp;
    stepUntil(ctx, () => b.hp < hp0, 30);
    assertNear(hp0 - b.hp, 10 * 0.95 / 0.92, 1e-9);
    assert.equal(m.projectiles.length, 0);
    assert.equal(a.powerCd > 0, true);
  });
});

// =================================================================== manches et entraînement
describe('manches', () => {
  test('temps écoulé : victoire au pourcentage de vie', () => {
    const ctx = manualMatch();
    const { a, m } = ctx;
    a.hp = 50;
    m.timerFrames = 1;
    ctx.step();
    assert.equal(m.phase, Phase.ROUND_END);
    assert.equal(m.endReason, 'time');
    assert.equal(m.wins[1], 1);
    assert.equal(m.timerText(), '0');
  });

  test('K.O. : fin de manche immédiate avec ralenti (0,35 pendant 45 frames)', () => {
    const ctx = manualMatch();
    const { a, b, cmds, m } = ctx;
    placeFacing(a, b, 1.0);
    b.hp = 1;
    cmds[0].press('punch');
    stepUntil(ctx, () => b.hp === 0, 20);
    // le ralenti du coup fatal (0,3) est aussitôt remplacé par celui de la fin de manche
    assert.equal(m.phase, Phase.ROUND_END);
    assert.equal(m.endReason, 'ko');
    assert.equal(m.timeScale, 0.35);
    assert.equal(m.slowmoFrames, 44);
    ctx.step(44);
    assert.equal(m.timeScale, 1);
  });

  test('ralenti du projectile fatal (0,3 pendant 40 frames)', () => {
    const ctx = manualMatch();
    const { m, b } = ctx;
    b.hp = 0.5;
    m._onKoHit(m.fighters[0], b);
    assert.equal(m.timeScale, 0.3);
    assert.equal(m.slowmoFrames, 40);
  });

  test('l\'entraînement ne finit jamais (3 min IA Maître contre IA Maître)', () => {
    const m = new Match({
      p1: Roster.byId('mokonzi'), p2: Roster.byId('nkosi'), ai1Level: 3, ai2Level: 3,
      training: true, headless: true, seed: 7,
    });
    let finished = false;
    m.events.on('finished', () => { finished = true; });
    for (let i = 0; i < 60 * 60 * 3; i++) {
      m.step();
      if (i > 200) assert.equal(m.phase, Phase.FIGHT);
      for (const f of m.fighters) assert.ok(f.hp >= 0 && f.hp <= f.data.maxHp + 1e-9);
    }
    assert.equal(finished, false);
    assert.equal(m.timerText(), '∞');
    assert.ok(m.stats.hits[0] + m.stats.hits[1] > 0);
    assert.ok(m.trainingInfoText().startsWith('ENTRAÎNEMENT'));
  });

  test('entraînement : un K.O. relève le combattant avec toute sa vie', () => {
    const ctx = manualMatch({ training: true });
    const { a, b, cmds, m } = ctx;
    placeFacing(a, b, 1.0);
    b.hp = 1;
    cmds[0].press('punch');
    stepUntil(ctx, () => b.state === S.KNOCKDOWN && b.hp === b.data.maxHp, 30);
    assert.equal(m.phase, Phase.FIGHT);
  });

  test('mannequin d\'entraînement en garde', () => {
    const m = new Match({
      p1: Roster.byId('mokonzi'), p2: Roster.byId('nkosi'), ai1Level: null, ai2Level: 2,
      training: true, headless: true, seed: 3,
    });
    m.setDummyMode(2);
    for (let i = 0; i < 10; i++) m.step();
    assert.equal(m.fighters[1].state, S.BLOCK);
  });
});

// =================================================================== déterminisme
describe('déterminisme', () => {
  function playFull(seed) {
    const m = new Match({
      p1: Roster.byId('mokonzi'), p2: Roster.byId('nkosi'), ai1Level: 2, ai2Level: 2, headless: true, seed,
    });
    let res = null;
    m.events.on('finished', (r) => { res = r; });
    let n = 0;
    while (res === null && n++ < 60 * 60 * 8) m.step();
    return { res, hp: m.fighters.map((f) => f.hp), pos: m.fighters.map((f) => [f.position.x, f.position.z]) };
  }

  test('même graine : combat identique', () => {
    const x = playFull(1234);
    const y = playFull(1234);
    assert.ok(x.res !== null);
    assert.deepEqual(x, y);
  });

  test('graines différentes : combats différents', () => {
    const runs = [11, 22, 33].map((s) => playFull(s).res.ticks);
    assert.ok(new Set(runs).size > 1, `durées ${runs}`);
  });

  test('IA : même graine, mêmes commandes', () => {
    const mk = () => {
      const a = new Fighter(Roster.byId('mokonzi'), 0);
      const b = new Fighter(Roster.byId('nkosi'), 1);
      a.opponent = b; b.opponent = a;
      a.position.set(-1, 0, 0); b.position.set(1, 0, 0);
      a.faceNow(); b.faceNow();
      return new FighterAI(a, 3, new Rng(42));
    };
    const ai1 = mk();
    const ai2 = mk();
    for (let i = 0; i < 300; i++) {
      const c1 = ai1.nextCmd([]);
      const c2 = ai2.nextCmd([]);
      assert.deepEqual([...c1.pressed], [...c2.pressed]);
      assert.equal(c1.block, c2.block);
      assert.equal(c1.dir.x, c2.dir.x);
    }
  });
});

// =================================================================== événements de présentation
describe('événements', () => {
  test('présentation : intro, ROUND 1, COMBATTEZ ! (événements différés au premier tick)', () => {
    const m = new Match({ p1: Roster.byId('mokonzi'), p2: Roster.byId('nkosi'), ai1Level: 1, ai2Level: 1, seed: 5 });
    const seen = [];
    m.events.on('announce', (e) => seen.push(e.text));
    m.events.on('subtitle', (e) => seen.push(e.text));
    const phases = [];
    m.events.on('phase', (p) => phases.push(p));
    for (let i = 0; i < 300 + 95 + 2; i++) m.step();
    assert.deepEqual(phases, [Phase.INTRO, Phase.ROUND_START, Phase.FIGHT]);
    assert.ok(seen.includes('MOKONZI'));
    assert.ok(seen.includes("« Le Chef du Ring »  —  Ici, c'est mon quartier !"));
    assert.ok(seen.includes('NKOSI'));
    assert.ok(seen.includes('ROUND 1'));
    assert.ok(seen.includes('COMBATTEZ !'));
  });

  test('headless : aucun effet émis, seulement phase et finished', () => {
    const m = new Match({ p1: Roster.byId('mokonzi'), p2: Roster.byId('nkosi'), ai1Level: 3, ai2Level: 0, headless: true, seed: 9 });
    const names = new Set();
    const orig = m.events.emit.bind(m.events);
    m.events.emit = (n, ...r) => { names.add(n); orig(n, ...r); };
    let done = false;
    m.events.on('finished', () => { done = true; });
    for (let i = 0; i < 60 * 60 * 8 && !done; i++) m.step();
    assert.equal(done, true);
    assert.deepEqual([...names].sort(), ['finished', 'phase']);
  });
});

describe('présentation (intro)', () => {
  const introMatch = (skipProvider) => {
    let calls = 0;
    const cmd = new FighterCmd();
    cmd.press('kick');
    const m = new Match({
      p1: Roster.byId('mokonzi'), p2: Roster.byId('nkosi'),
      inputProvider: () => { calls++; return cmd; }, skipProvider,
    });
    return { m, calls: () => calls };
  };

  test("l'intro ne lit pas la commande du joueur et n'est pas passée par une autre action", () => {
    const { m, calls } = introMatch(null);
    for (let i = 0; i < 100; i++) m.step();
    assert.equal(m.phase, Phase.INTRO, 'un appui « pied » ne passe pas l\'intro');
    assert.equal(calls(), 0, 'next_cmd() n\'est pas appelé pendant INTRO (match.gd)');
  });

  test('POING (skipProvider) passe l\'intro après 20 ticks, pas avant', () => {
    let want = false;
    const { m } = introMatch(() => want);
    want = true;
    for (let i = 0; i < 20; i++) m.step();
    assert.equal(m.phase, Phase.INTRO, 'phase_t > 20 requis');
    m.step();
    assert.equal(m.phase, Phase.ROUND_START);
  });
});
