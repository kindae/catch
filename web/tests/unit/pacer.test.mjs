// Tests unitaires de la cadence d'images (FramePacer) avec un écran simulé.
// Modèle : l'écran se rafraîchit toutes les 1000/hz ms ; le navigateur appelle rAF à chaque
// rafraîchissement si la page n'est pas occupée ; une image rendue occupe la page `cost` ms.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FramePacer, snapRefreshHz, divisorForCap } from '../../src/app/pacer.js';

function simulate({ hz, seconds, cost, pacer, costFn, jsMs }) {
  const v = 1000 / hz;
  const shown = [];
  const starts = [];
  shown.starts = starts;
  let busyUntil = 0;
  let lastShown = -1;
  const n = Math.round((seconds * 1000) / v);
  for (let k = 0; k < n; k++) {
    const t = k * v;
    if (t < busyUntil - 1e-9) continue;          // page occupée : pas de rAF à ce rafraîchissement
    if (!pacer.shouldRender(t)) continue;
    starts.push(t);
    const c = costFn ? costFn(t) : cost;
    busyUntil = t + c;
    const presentAt = Math.ceil((t + c) / v - 1e-9) * v; // affichée au rafraîchissement suivant la fin
    if (lastShown >= 0) shown.push({ t: presentAt, dt: presentAt - lastShown });
    lastShown = presentAt;
    pacer.reportFrame(jsMs ?? c, (shown.length ? shown[shown.length - 1].dt : v) / 1000);
  }
  return shown;
}

const fps = (frames, fromMs) => {
  const f = frames.filter((x) => x.t >= fromMs);
  const span = f[f.length - 1].t - f[0].t;
  return ((f.length - 1) * 1000) / span;
};
const intervalsIn = (frames, fromMs, v) => new Set(frames.filter((x) => x.t >= fromMs).map((x) => Math.round(x.dt / v)));

/** Ancienne boucle (version de départ) : limite fixe à 60 i/s sur l'horloge. */
function legacyCap60(hz, seconds) {
  const v = 1000 / hz;
  let last = -1e9;
  const shown = [];
  let prev = -1;
  for (let k = 0; k < (seconds * 1000) / v; k++) {
    const t = k * v;
    if (t - last < 1000 / 60 - 0.5) continue;
    last = t;
    if (prev >= 0) shown.push({ t, dt: t - prev });
    prev = t;
  }
  return shown;
}

test('fréquences d\'écran reconnues', () => {
  assert.equal(snapRefreshHz(59.94), 60);
  assert.equal(snapRefreshHz(143.2), 144);
  assert.equal(snapRefreshHz(74.6), 75);
  assert.equal(snapRefreshHz(89.5), 90);
  assert.equal(divisorForCap(144, 60), 3);
  assert.equal(divisorForCap(120, 60), 2);
  assert.equal(divisorForCap(90, 60), 2);
  assert.equal(divisorForCap(60, 0), 1);
});

test('ancienne limite fixe à 60 : 48 i/s à 144 Hz et 37,5 i/s à 75 Hz (images perdues)', () => {
  const s144 = legacyCap60(144, 5);
  assert.ok(Math.abs(fps(s144, 0) - 48) < 1.5, `144 Hz -> ${fps(s144, 0)}`);
  const s75 = legacyCap60(75, 5);
  assert.ok(Math.abs(fps(s75, 0) - 37.5) < 1.5, `75 Hz -> ${fps(s75, 0)}`);
});

for (const hz of [60, 75, 90, 120, 144, 165]) {
  test(`ordinateur : toute la fréquence de l'écran à ${hz} Hz, régulière`, () => {
    const p = new FramePacer({ mode: 'auto', mobile: false });
    const s = simulate({ hz, seconds: 6, cost: 2, pacer: p });
    assert.equal(p.refreshHz, hz);
    assert.ok(Math.abs(fps(s, 2000) - hz) < hz * 0.02, `${fps(s, 2000)} i/s`);
    assert.deepEqual([...intervalsIn(s, 2000, 1000 / hz)], [1]);
  });
}

for (const [hz, expected] of [[60, 60], [90, 45], [120, 60], [144, 48], [75, 37.5]]) {
  test(`téléphone : cadence régulière <= 60 à ${hz} Hz -> ${expected} i/s`, () => {
    const p = new FramePacer({ mode: 'auto', mobile: true });
    const s = simulate({ hz, seconds: 6, cost: 2, pacer: p });
    assert.ok(Math.abs(fps(s, 2000) - expected) < 1, `${fps(s, 2000)} i/s`);
    assert.equal(intervalsIn(s, 2000, 1000 / hz).size, 1, 'un seul intervalle = cadence régulière');
  });
}

test('mode économie : <= 30 i/s réguliers (144 Hz -> 28,8 ; 60 Hz -> 30)', () => {
  for (const [hz, expected] of [[144, 28.8], [60, 30], [90, 30], [120, 30]]) {
    const p = new FramePacer({ mode: 'eco', mobile: false });
    const s = simulate({ hz, seconds: 6, cost: 2, pacer: p });
    assert.ok(Math.abs(fps(s, 2000) - expected) < 0.6, `${hz} Hz -> ${fps(s, 2000)}`);
    assert.equal(intervalsIn(s, 2000, 1000 / hz).size, 1);
  }
});

test('appareil qui ne suit pas à 144 Hz : descend à 72 i/s RÉGULIERS', () => {
  const p = new FramePacer({ mode: 'max' });
  // 1 s de menu (léger) puis combat à 9 ms par image (> 6,94 ms d'un rafraîchissement)
  const s = simulate({ hz: 144, seconds: 8, pacer: p, costFn: (t) => (t < 1000 ? 0.5 : 9) });
  assert.equal(p.divisor, 2);
  assert.ok(Math.abs(fps(s, 5000) - 72) < 1.5, `${fps(s, 5000)} i/s`);
  assert.deepEqual([...intervalsIn(s, 5000, 1000 / 144)], [2]);
});

test('téléphone 60 Hz surchargé : 30 i/s réguliers plutôt que 40 hachés', () => {
  const p = new FramePacer({ mode: 'auto', mobile: true });
  const s = simulate({ hz: 60, seconds: 8, pacer: p, costFn: (t) => (t < 1000 ? 0.5 : 22) });   // 22 ms > 16,7 ms
  assert.equal(p.divisor, 2);
  assert.deepEqual([...intervalsIn(s, 5000, 1000 / 60)], [2]);
});

test('remonte quand la charge baisse', () => {
  const p = new FramePacer({ mode: 'max' });
  const s = simulate({ hz: 144, seconds: 14, pacer: p, costFn: (t) => (t < 1000 ? 0.5 : t < 5000 ? 9 : 2) });
  assert.equal(p.divisor, 1);
  assert.ok(Math.abs(fps(s, 11000) - 144) < 3, `${fps(s, 11000)} i/s`);
});

test('coût variable (5 / 9 ms à 144 Hz) : départs d\'image réguliers à 72 i/s', () => {
  // Sans régulation, une image sur deux tient dans 6,94 ms et l'autre non : départs hachés 1/2.
  // Le régulateur passe à un départ tous les 2 rafraîchissements. NB : l'instant d'AFFICHAGE
  // dépend encore de la fin de chaque image (le navigateur ne laisse pas la page le fixer) ;
  // la qualité automatique réduit le coût pour qu'il tienne dans le budget.
  let i = 0;
  const p = new FramePacer({ mode: 'max' });
  const s = simulate({ hz: 144, seconds: 8, pacer: p, costFn: (t) => (t < 1000 ? 0.5 : (i++ % 2 ? 9 : 5)) });
  assert.equal(p.divisor, 2);
  const v = 1000 / 144;
  const st = s.starts.filter((t) => t > 5000);
  const gaps = new Set(st.slice(1).map((t, k) => Math.round((t - st[k]) / v)));
  assert.deepEqual([...gaps], [2]);
});

test('la fréquence apprise reste juste malgré la surcharge', () => {
  const p = new FramePacer({ mode: 'max' });
  simulate({ hz: 120, seconds: 6, pacer: p, costFn: (t) => (t < 1000 ? 0.5 : 12) });
  assert.equal(p.refreshHz, 120);
});

test('jeu lourd dès la première image : la fréquence est quand même apprise', () => {
  const p = new FramePacer({ mode: 'max' });
  const s = simulate({ hz: 144, seconds: 8, pacer: p, cost: 9 });
  assert.equal(p.refreshHz, 144);
  assert.equal(p.divisor, 2);
  assert.deepEqual([...intervalsIn(s, 5000, 1000 / 144)], [2]);
});

test('cadence retenue tant que la qualité automatique peut réduire la résolution', () => {
  const p = new FramePacer({ mode: 'max' });
  p.holdLoadIncrease = true;
  simulate({ hz: 144, seconds: 6, pacer: p, costFn: (t) => (t < 1000 ? 0.5 : 9) });
  assert.equal(p.divisor, 1);
  p.holdLoadIncrease = false;       // résolution au minimum : la cadence peut maintenant baisser
  simulate({ hz: 144, seconds: 3, pacer: p, costFn: () => 9 });
  assert.equal(p.divisor, 2);
});

test('rafale passagère d\'images manquées : la pleine cadence revient en quelques secondes', () => {
  const p = new FramePacer({ mode: 'max' });
  // 60 Hz, images légères sauf 0,5 s de surcharge à t = 3 s ; une image ratée isolée toutes les 2 s
  const s = simulate({ hz: 60, seconds: 14, pacer: p,
    costFn: (t) => ((t > 3000 && t < 3500) ? 25 : (Math.floor(t) % 2000 < 17 ? 20 : 1)) });
  assert.equal(p.divisor, 1);
  assert.ok(fps(s, 8000) > 57, `${fps(s, 8000)} i/s`);
});

test('surcharge durable : les nouveaux essais s\'espacent (pas d\'oscillation)', () => {
  const p = new FramePacer({ mode: 'max' });
  // le calcul JS semble léger (1 ms) mais l'image rate toujours à pleine cadence (GPU) :
  // simulé par un coût réel de 20 ms à 60 Hz
  const s = simulate({ hz: 60, seconds: 60, pacer: p, cost: 20, jsMs: 1 });
  p._retryDelay >= 8 || assert.fail(`délai ${p._retryDelay}`);
  const v = 1000 / 60;
  const tail = s.filter((x) => x.t > 30000);
  const regular = tail.filter((x) => Math.round(x.dt / v) === 2).length / tail.length;
  assert.ok(regular > 0.85, `part d'images régulières ${regular}`);
});

test('hoquets brefs du navigateur (≈ 250 ms toutes les 3 s) : pas de chute à 30 i/s', () => {
  const p = new FramePacer({ mode: 'max' });
  // 60 Hz, images légères ; toutes les 3 s, 250 ms où chaque image rate (navigateur occupé)
  let drops = 0;
  let prev = 1;
  const s = simulate({ hz: 60, seconds: 30, pacer: p, jsMs: 0.5,
    costFn: (t) => {
      if (p.divisor > prev) drops++;
      prev = p.divisor;
      return (t > 2000 && t % 3000 < 250) ? 20 : 0.5;
    } });
  assert.equal(drops, 0, `${drops} chute(s) de cadence`);
  const v = 1000 / 60;
  const tail = s.filter((x) => x.t > 2000);
  const full = tail.filter((x) => Math.round(x.dt / v) === 1).length / tail.length;
  assert.ok(full > 0.9, `part d'images à pleine cadence ${full}`);
});

test('ratés fréquents mais jamais en rafale (1 image sur 5) : 30 i/s réguliers', () => {
  const p = new FramePacer({ mode: 'max' });
  // 60 Hz : une image sur cinq déborde (GPU juste à la limite) -> 20 % d'images doublées
  let i = 0;
  const s = simulate({ hz: 60, seconds: 20, pacer: p, jsMs: 0.5,
    costFn: (t) => (t < 1000 ? 0.5 : (i++ % 5 === 4 ? 20 : 0.5)) });
  assert.equal(p.divisor, 2);
  // départs d'image (voir le test 5 / 9 ms) : un tous les 2 rafraîchissements après le 3e essai
  const v = 1000 / 60;
  const st = s.starts.filter((t) => t > 12500);
  const gaps = st.slice(1).map((t, k) => Math.round((t - st[k]) / v));
  const regular = gaps.filter((g) => g === 2).length / gaps.length;
  assert.ok(regular > 0.95, `part de départs réguliers ${regular}`);
  assert.ok(p._retryDelay >= 8, `délai ${p._retryDelay}`);
});
