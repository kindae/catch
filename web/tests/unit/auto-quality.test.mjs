// Tests du budget de pixels et de la qualité automatique.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pixelRatioFor, renderedPixels, AutoQuality, PIXEL_BUDGET } from '../../src/app/auto-quality.js';

const mp = (w, h, dpr, tier) => renderedPixels(w, h, pixelRatioFor(w, h, dpr, tier)) / 1e6;

test('un grand écran ne calcule pas plus que le budget du niveau', () => {
  for (let tier = 0; tier < 4; tier++) {
    for (const [w, h, dpr] of [[3840, 2160, 1], [2560, 1440, 2], [1920, 1080, 2], [390, 844, 3], [1366, 768, 1]]) {
      assert.ok(mp(w, h, dpr, tier) <= PIXEL_BUDGET[tier].mp * 1.01 + 0.01, `${w}x${h}@${dpr} niveau ${tier} : ${mp(w, h, dpr, tier)} Mpx`);
    }
  }
});

test('écart ordinateur 4K / téléphone limité (au lieu de x6)', () => {
  const phone = mp(390, 844, 3, 1);
  const desk = mp(2560, 1440, 1.5, 1);
  assert.ok(desk / phone < 1.2, `${desk} / ${phone}`);
  // ancienne règle : dpr x échelle
  const old = (w, h, dpr, s) => w * h * (dpr * s) ** 2 / 1e6;
  assert.ok(old(2560, 1440, 1.5, 0.8) / old(390, 844, 3, 0.8) > 1.4);
  assert.ok(old(3840, 2160, 2, 0.92) / old(390, 844, 3, 0.8) > 6);
});

test('image nette quand le budget le permet : densité native conservée', () => {
  assert.equal(pixelRatioFor(1280, 720, 1, 1), 1);            // 0,92 Mpx < 0,95
  assert.equal(pixelRatioFor(800, 450, 2, 3), 2);             // petit écran haute densité
  assert.ok(pixelRatioFor(390, 844, 3, 0) >= 1.2);   // téléphone : toujours plus net que 1 px CSS
});

test('qualité auto : baisse la résolution si le DESSIN est trop lent', () => {
  const q = new AutoQuality();
  let changed = false;
  for (let i = 0; i < 60; i++) changed = q.report(25, 5, 16.67) || changed;   // JS 5 ms, image 25 ms
  assert.ok(changed);
  assert.ok(q.scale < 1);
});

test('qualité auto : ne dégrade PAS l\'image si le goulot est le calcul JavaScript', () => {
  const q = new AutoQuality();
  for (let i = 0; i < 300; i++) q.report(25, 15, 16.67);   // JS 15 ms sur 16,7 : CPU
  assert.equal(q.scale, 1);
});

test('qualité auto : ne dégrade pas une image qui tient sa cadence', () => {
  const q = new AutoQuality();
  for (let i = 0; i < 600; i++) q.report(16.67, 8, 16.67);
  assert.equal(q.scale, 1);
  assert.equal(q.changes, 0);
});

test('qualité auto : remonte quand la marge revient', () => {
  const q = new AutoQuality();
  for (let i = 0; i < 240; i++) q.report(25, 5, 16.67);
  const low = q.scale;
  for (let i = 0; i < 60 * 60; i++) q.report(16.67, 3, 16.67);
  assert.ok(q.scale > low);
  assert.equal(q.scale, 1);
});
