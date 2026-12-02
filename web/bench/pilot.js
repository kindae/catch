// Pilote automatique injecté dans la page par le banc d'essai (Playwright addInitScript).
// Il joue comme un humain AU CLAVIER : il envoie de vrais événements keydown/keyup (codes
// physiques), donc il passe par le même chemin d'entrée que le joueur. Il se déplace
// réellement dans le ring : approche, recul, contournement (pas de côté en profondeur),
// sauts, coups, enchaînements, prises, esquives, garde, pouvoir, transformation.
// Déterministe : graine fixe.
(() => {
  const params = new URLSearchParams(location.search);
  if (!params.has('pilot')) return;
  let seed = Number(params.get('pilotSeed') || 2430) >>> 0;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const held = new Set();
  const key = (code, down) => {
    if (down === held.has(code)) return;
    if (down) held.add(code); else held.delete(code);
    window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, key: code, bubbles: true }));
  };
  const tap = (code, ms = 70) => { key(code, true); setTimeout(() => key(code, false), ms); };
  const DIRS = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
  const stats = { moves: 0, attacks: 0, jumps: 0, grabs: 0, dodges: 0, powers: 0, ults: 0, blocks: 0, distance: 0 };
  window.__pilotStats = stats;

  let intent = 'approach';
  let intentUntil = 0;
  let circleSign = 1;
  let lastPos = null;

  // Direction monde -> touches, à travers la caméra (le joystick est relatif à l'écran).
  function steer(dx, dz, cam) {
    let rx = 1, rz = 0, fx = 0, fz = -1;
    if (cam && cam.screenRight) {
      const r = cam.screenRight();
      const f = cam.screenForward();
      rx = r.x; rz = r.z; fx = f.x; fz = f.z;
    }
    const sx = dx * rx + dz * rz;      // + = droite de l'écran
    const sy = dx * fx + dz * fz;      // + = vers le fond de l'écran
    key('KeyD', sx > 0.3);
    key('KeyA', sx < -0.3);
    key('KeyW', sy > 0.3);
    key('KeyS', sy < -0.3);
  }

  function chooseIntent(now, d) {
    const r = rnd();
    if (d > 2.4) intent = r < 0.55 ? 'approach' : r < 0.75 ? 'circle' : r < 0.9 ? 'jump_in' : 'power';
    else intent = r < 0.35 ? 'attack' : r < 0.5 ? 'circle' : r < 0.62 ? 'retreat' : r < 0.72 ? 'grab'
      : r < 0.8 ? 'dodge' : r < 0.88 ? 'block' : r < 0.94 ? 'heavy' : 'ultimate';
    if (rnd() < 0.3) circleSign = -circleSign;
    intentUntil = now + 350 + rnd() * 900;
  }

  function step() {
    const g = window.__catch243;
    const m = g && g.match;
    if (!m || !m.fighters || document.hidden) { for (const c of [...held]) key(c, false); return; }
    const me = m.fighters[0];
    const op = m.fighters[1];
    const now = performance.now();
    const dx = op.position.x - me.position.x;
    const dz = op.position.z - me.position.z;
    const d = Math.hypot(dx, dz) || 1;
    if (lastPos) stats.distance += Math.hypot(me.position.x - lastPos.x, me.position.z - lastPos.z);
    lastPos = { x: me.position.x, z: me.position.z };
    if (now > intentUntil) chooseIntent(now, d);
    const cam = g.camera;
    const ux = dx / d, uz = dz / d;
    key('KeyI', intent === 'block');
    switch (intent) {
      case 'approach': steer(ux, uz, cam); stats.moves++; if (d < 1.3) intentUntil = 0; break;
      case 'retreat': steer(-ux, -uz, cam); stats.moves++; break;
      case 'circle': steer(-uz * circleSign + ux * 0.35, ux * circleSign + uz * 0.35, cam); stats.moves++; break;
      case 'jump_in':
        steer(ux, uz, cam); stats.moves++;
        if (d < 3.0) { tap('Space'); stats.jumps++; setTimeout(() => tap(rnd() < 0.5 ? 'KeyK' : 'KeyJ'), 260); intentUntil = now + 700; intent = 'approach'; }
        break;
      case 'attack':
        if (d > 1.4) { steer(ux, uz, cam); stats.moves++; break; }
        for (const c of DIRS) key(c, false);
        tap(rnd() < 0.6 ? 'KeyJ' : 'KeyK'); stats.attacks++;
        intentUntil = now + 120 + rnd() * 120;
        if (rnd() < 0.3) intent = 'circle';
        break;
      case 'heavy':
        steer(ux, uz, cam); tap(rnd() < 0.5 ? 'KeyJ' : 'KeyK'); stats.attacks++; intent = 'retreat'; intentUntil = now + 400; break;
      case 'grab':
        if (d > 1.1) { steer(ux, uz, cam); stats.moves++; break; }
        for (const c of DIRS) key(c, false);
        tap('KeyL'); stats.grabs++; intent = 'circle'; intentUntil = now + 500; break;
      case 'dodge':
        steer(-uz * circleSign, ux * circleSign, cam); tap('KeyU'); stats.dodges++; intent = 'attack'; intentUntil = now + 300; break;
      case 'block':
        for (const c of DIRS) key(c, false); stats.blocks++; break;
      case 'power':
        for (const c of DIRS) key(c, false); tap('KeyO'); stats.powers++; intent = 'circle'; intentUntil = now + 500; break;
      case 'ultimate':
        tap('KeyP'); stats.ults++; intent = 'approach'; intentUntil = now + 300; break;
    }
  }
  setInterval(step, 50);
})();
