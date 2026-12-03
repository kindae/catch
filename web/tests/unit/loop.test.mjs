// Tests de la boucle principale branchée au régulateur de cadence, avec un écran simulé :
// requestAnimationFrame est remplacé par une file appelée à chaque rafraîchissement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GameLoop, STEP } from '../../src/app/loop.js';

/**
 * Fait tourner une GameLoop sur un écran simulé à `hz`.
 * @param {number} cost coût (ms) d'une image rendue (temps JavaScript simulé)
 * @returns {{times:number[], ticks:number, loop:GameLoop}} instants des images rendues
 */
function run({ hz, seconds, mobile = false, eco = false, cost = 1 }) {
  let now = 0;
  let queue = [];
  const g = globalThis;
  const saved = { raf: g.requestAnimationFrame, caf: g.cancelAnimationFrame, perf: g.performance };
  g.requestAnimationFrame = (cb) => { queue.push(cb); return queue.length; };
  g.cancelAnimationFrame = () => {};
  Object.defineProperty(g, 'performance', { value: { now: () => now }, configurable: true, writable: true });
  const times = [];
  let ticks = 0;
  try {
    const loop = new GameLoop({
      tick: () => { ticks++; },
      frame: () => { times.push(now); now += cost; },   // l'image « coûte » cost ms
    }, { mobile, mode: eco ? 'eco' : 'auto' });
    loop.start();
    const v = 1000 / hz;
    const n = Math.round((seconds * 1000) / v);
    for (let k = 1; k <= n; k++) {
      const t = k * v;
      if (now > t) continue;            // encore occupée : rafraîchissement manqué
      now = t;
      const q = queue; queue = [];
      for (const cb of q) cb(t);
    }
    loop.stop();
    return { times, ticks, loop };
  } finally {
    g.requestAnimationFrame = saved.raf;
    g.cancelAnimationFrame = saved.caf;
    Object.defineProperty(g, 'performance', { value: saved.perf, configurable: true, writable: true });
  }
}

const after = (times, ms) => times.filter((t) => t >= ms);
const fpsOf = (ts) => ((ts.length - 1) * 1000) / (ts[ts.length - 1] - ts[0]);
const gaps = (ts, v) => new Set(ts.slice(1).map((t, i) => Math.round((t - ts[i]) / v)));

for (const hz of [60, 75, 144]) {
  test(`boucle : ordinateur ${hz} Hz -> une image à chaque rafraîchissement`, () => {
    const { times } = run({ hz, seconds: 5 });
    const ts = after(times, 2000);
    assert.ok(Math.abs(fpsOf(ts) - hz) < hz * 0.02, `${fpsOf(ts)} i/s`);
    assert.deepEqual([...gaps(ts, 1000 / hz)], [1]);
  });
}

test('boucle : téléphone 120 Hz -> 60 i/s réguliers', () => {
  const { times } = run({ hz: 120, seconds: 5, mobile: true });
  const ts = after(times, 2000);
  assert.ok(Math.abs(fpsOf(ts) - 60) < 1, `${fpsOf(ts)} i/s`);
  assert.deepEqual([...gaps(ts, 1000 / 120)], [2]);
});

test('boucle : mode économie à 144 Hz -> 28,8 i/s réguliers', () => {
  const { times } = run({ hz: 144, seconds: 5, eco: true });
  const ts = after(times, 2000);
  assert.ok(Math.abs(fpsOf(ts) - 28.8) < 0.6, `${fpsOf(ts)} i/s`);
  assert.deepEqual([...gaps(ts, 1000 / 144)], [5]);
});

test('boucle : la logique reste à 60 pas/s quelle que soit la cadence d\'affichage', () => {
  for (const [hz, mobile] of [[144, false], [75, false], [120, true]]) {
    const { ticks } = run({ hz, seconds: 6, mobile });
    // 6 s à 60 pas/s, à un pas près (accumulateur)
    assert.ok(Math.abs(ticks - 6 / STEP) <= 2, `${hz} Hz : ${ticks} pas`);
  }
});

test('boucle : image trop coûteuse à 144 Hz -> descend à 72 i/s réguliers', () => {
  const { times, loop } = run({ hz: 144, seconds: 8, cost: 9 });
  const ts = after(times, 5000);
  assert.equal(loop.pacer.divisor, 2);
  assert.deepEqual([...gaps(ts, 1000 / 144)], [2]);
});
