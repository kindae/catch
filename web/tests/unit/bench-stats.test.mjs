// Tests des statistiques du banc d'essai.
import test from 'node:test';
import assert from 'node:assert/strict';
import { quantile, frameSummary, cadenceRegularity } from '../../bench/stats.mjs';

test('quantiles', () => {
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(quantile([10], 0.99), 10);
});

test('détection des à-coups', () => {
  const f = new Array(100).fill(16.67);
  f[10] = 40; f[50] = 70;
  const s = frameSummary(f);
  assert.equal(s.hitches, 2);
  assert.equal(s.bigHitches, 1);
  assert.ok(Math.abs(s.median - 16.67) < 0.01);
});

test('régularité : 48 i/s irréguliers sur écran 144 Hz', () => {
  // limite fixe à 60 sur 144 Hz : alternance 2 et 3 vsync (13,9 / 20,8 ms)
  const v = 1000 / 144;
  const f = [];
  for (let i = 0; i < 90; i++) f.push(i % 2 ? 2 * v : 3 * v);
  const r = cadenceRegularity(f, v);
  assert.equal(r.onMultiple, 1);
  assert.ok(r.multiples[2] > 0 && r.multiples[3] > 0);
  assert.ok(frameSummary(f, v).stddev > 3);
});
