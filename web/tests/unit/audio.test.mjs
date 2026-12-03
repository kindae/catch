// Tests de l'audio : synthèse pure (Node) et comportement de Sfx (no-op sans WebAudio,
// pool de 10 voix et bus avec un AudioContext simulé).
import test from 'node:test';
import assert from 'node:assert/strict';
import { RATE, BPM, POOL_SIZE, SFX_NAMES, buildSfx, generateMusic, musicLength } from '../../src/audio/synth.js';
import { Sfx } from '../../src/audio/sfx.js';
import { Rng } from '../../src/core/rng.js';

function check(name, b) {
  assert.ok(b instanceof Float32Array, `${name} : Float32Array`);
  assert.ok(b.length > 0, `${name} : non vide`);
  let peak = 0;
  let sq = 0;
  for (let i = 0; i < b.length; i++) {
    const v = b[i];
    assert.ok(Number.isFinite(v), `${name} : échantillon ${i} non fini (${v})`);
    peak = Math.max(peak, Math.abs(v));
    sq += v * v;
  }
  assert.ok(peak <= 1, `${name} : crête ${peak} > 1`);
  assert.ok(Math.sqrt(sq / b.length) > 1e-3, `${name} : silencieux`);
}

// durées de sfx.gd (_buf(sec))
const DURATIONS = { hit_light: 0.14, hit_heavy: 0.32, block: 0.1, whoosh: 0.2, slam: 0.6, power: 0.7,
  zap: 0.5, transform: 1.4, bell: 1.2, ko: 1.0, ui: 0.05, crowd_loop: 4.0, cheer: 1.8 };

test('chaque effet est fini, non vide, sans NaN, crête <= 1, durée de Godot', () => {
  const sfx = buildSfx(new Rng(243));
  assert.deepEqual(Object.keys(sfx), SFX_NAMES);
  for (const name of SFX_NAMES) {
    check(name, sfx[name]);
    assert.equal(sfx[name].length, Math.trunc(DURATIONS[name] * RATE), `${name} : durée`);
  }
});

test('la génération des effets est déterministe', () => {
  const a = buildSfx(new Rng(243));
  const b = buildSfx(new Rng(243));
  for (const name of SFX_NAMES) assert.deepEqual(a[name], b[name]);
});

test('boucle musicale : 4 mesures à 132 BPM, normalisée', () => {
  const m = generateMusic(1960);
  const expected = Math.trunc(4 * 4 * (60 / BPM) * RATE);
  assert.equal(expected, 160363);
  assert.equal(m.length, expected);
  assert.equal(musicLength(), expected);
  assert.ok(Math.abs(m.length / RATE - 16 * 60 / BPM) < 1 / RATE);
  check('musique', m);
  // normalisation douce : crête = tanh(0,8) * 32000/32768
  let peak = 0;
  for (const v of m) peak = Math.max(peak, Math.abs(v));
  assert.ok(Math.abs(peak - Math.tanh(0.8) * 32000 / 32768) < 1e-4, `crête ${peak}`);
  assert.deepEqual(generateMusic(1960), m);
});

test('Sfx sans AudioContext : toutes les méthodes sont des no-op', () => {
  assert.equal(Sfx.available(), false);
  const s = new Sfx();
  s.init();
  s.play('hit_light');
  s.play('inconnu', 0.1, -3);
  s.playMusic(true);
  s.playCrowd(true);
  s.crowdIntensity(0.5);
  s.setVolumes({ master: 0.5, music: 0, sfx: 1 });
  s.suspend();
  s.resume();
  s.playMusic(false);
  s.playCrowd(false);
  assert.equal(s.ctx, null);
});

// --- AudioContext simulé (juste ce que Sfx utilise) ---
class FakeParam { constructor(v) { this.value = v; } }
class FakeNode {
  constructor(ctx) { this.ctx = ctx; this.out = []; }
  connect(n) { this.out.push(n); return n; }
  disconnect() { this.out = []; }
}
class FakeGain extends FakeNode { constructor(c) { super(c); this.gain = new FakeParam(1); } }
class FakeSource extends FakeNode {
  constructor(c) { super(c); this.playbackRate = new FakeParam(1); this.loop = false; this.started = false; this.stopped = false; }
  start() { this.started = true; this.ctx.playing.add(this); }
  stop() { this.stopped = true; this.ctx.playing.delete(this); }
}
class FakeAudioContext {
  constructor() { this.state = 'suspended'; this.destination = new FakeNode(this); this.playing = new Set(); }
  createGain() { return new FakeGain(this); }
  createBufferSource() { return new FakeSource(this); }
  createBuffer(ch, len, rate) {
    return { numberOfChannels: ch, length: len, sampleRate: rate, data: null, copyToChannel(d) { this.data = d; } };
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  suspend() { this.state = 'suspended'; return Promise.resolve(); }
}

test('Sfx avec AudioContext : pool de 10 voix, bus, foule, musique', async () => {
  globalThis.AudioContext = FakeAudioContext;
  try {
    const s = new Sfx();
    s.init();
    assert.ok(s.ctx);
    assert.equal(s.ctx.state, 'running');
    assert.equal(s._pool.length, POOL_SIZE);
    // volumes par défaut de Settings
    assert.equal(s.master.gain.value, 0.85);
    assert.equal(s.musicBus.gain.value, 0.55);
    assert.equal(s.sfxBus.gain.value, 0.9);
    s.setVolumes({ music: 0 });
    assert.equal(s.musicBus.gain.value, 0, 'muet sous 0,001');

    // 12 lectures : le pool de 10 coupe les deux plus anciennes
    for (let i = 0; i < 12; i++) s.play('hit_light', 0.06, -6);
    const voices = [...s.ctx.playing];
    assert.equal(voices.length, POOL_SIZE);
    for (const v of voices) {
      assert.equal(v.buffer.sampleRate, RATE);
      assert.ok(Math.abs(v.playbackRate.value - 1) <= 0.06);
    }
    assert.ok(Math.abs(s._pool[0].gain.gain.value - Math.pow(10, -6 / 20)) < 1e-9);
    s.play('inconnu');
    assert.equal(s.ctx.playing.size, POOL_SIZE);

    // foule
    s.playCrowd(true);
    s.playCrowd(true);
    assert.equal(s.ctx.playing.size, POOL_SIZE + 1);
    assert.equal(s._crowdSrc.loop, true);
    s.crowdIntensity(1);
    assert.ok(Math.abs(s.crowdGain.gain.value - Math.pow(10, -5 / 20)) < 1e-9);
    s.crowdIntensity(-3);
    assert.ok(Math.abs(s.crowdGain.gain.value - Math.pow(10, -16 / 20)) < 1e-9);
    s.playCrowd(false);
    assert.equal(s.ctx.playing.size, POOL_SIZE);

    // musique : pas de Worker dans Node -> génération différée sur le fil principal
    s.playMusic(true);
    await new Promise((r) => setTimeout(r, 50));
    for (let i = 0; i < 100 && !s._musicSrc; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(s._musicSrc, 'la musique démarre une fois générée');
    assert.equal(s._musicSrc.loop, true);
    assert.equal(s._musicSrc.buffer.length, musicLength());
    s.playMusic(false);
    assert.equal(s._musicSrc, null);

    s.suspend();
    assert.equal(s.ctx.state, 'suspended');
    s.resume();
    assert.equal(s.ctx.state, 'running');
  } finally {
    delete globalThis.AudioContext;
  }
});
