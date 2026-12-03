// Audio du jeu (port de scripts/autoload/sfx.gd) : sons synthétisés une seule fois,
// pool de 10 voix, boucle de foule, musique rumba/seben générée dans un Worker.
// Graphe WebAudio équivalent aux bus de Godot :
//   voix (x10) + foule -> bus Effets ─┐
//   musique            -> bus Musique ├-> Master -> sortie
// Sans AudioContext (Node, navigateur sans audio) toutes les méthodes sont des no-op.
import { Rng } from '../core/rng.js';
import { Profiler } from '../perf/profiler.js';
import { RATE, POOL_SIZE, buildSfx, generateMusic } from './synth.js';

/** Décibels -> gain linéaire. */
function dbToLin(db) {
  return Math.pow(10, db / 20);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** Gain d'un bus à partir d'un volume linéaire 0..1 (comme Settings._apply_audio : muet sous 0,001). */
function busGain(v) {
  return v <= 0.001 ? 0 : Math.max(v, 0.0001);
}

export class Sfx {
  constructor() {
    /** Même graine que Godot ; ce flux sert à la génération puis à la variation de hauteur. */
    this.rng = new Rng(243);
    this.ctx = null;
    this.musicWanted = false;
    this.crowdWanted = false;
    this.volumes = { master: 0.85, music: 0.55, sfx: 0.9 };

    this._pcm = null;          // Float32Array des effets (générés une fois)
    this._buffers = new Map(); // nom -> AudioBuffer
    this._pool = [];           // { gain: GainNode, src: AudioBufferSourceNode|null }
    this._next = 0;
    this._musicPcm = null;     // boucle reçue du Worker, en attente d'AudioContext
    this._musicBuffer = null;
    this._musicSrc = null;
    this._crowdSrc = null;
    this._crowdDb = -12.0;
    this._musicRequested = false;
  }

  /** Vrai si l'environnement fournit WebAudio. */
  static available() {
    return typeof globalThis.AudioContext === 'function' || typeof globalThis.webkitAudioContext === 'function';
  }

  /**
   * À appeler sur un geste utilisateur : crée l'AudioContext (ou le reprend s'il est suspendu),
   * génère les sons et lance la génération de la musique.
   */
  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    if (!Sfx.available()) return;
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    try {
      this.ctx = new AC({ latencyHint: 'interactive' });
    } catch {
      this.ctx = null;
      return;
    }
    const ctx = this.ctx;
    // bus
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    this.musicBus = ctx.createGain();
    this.musicBus.connect(this.master);
    this.sfxBus = ctx.createGain();
    this.sfxBus.connect(this.master);
    this._applyVolumes();
    // voix du pool
    for (let i = 0; i < POOL_SIZE; i++) {
      const gain = ctx.createGain();
      gain.connect(this.sfxBus);
      this._pool.push({ gain, src: null });
    }
    // lecteur de musique (-4 dB) et de foule (-12 dB, bus Effets)
    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = dbToLin(-4.0);
    this.musicGain.connect(this.musicBus);
    this.crowdGain = ctx.createGain();
    this.crowdGain.gain.value = dbToLin(this._crowdDb);
    this.crowdGain.connect(this.sfxBus);

    // effets sonores : générés une fois
    if (!this._pcm) this._pcm = buildSfx(this.rng);
    for (const name in this._pcm) this._buffers.set(name, this._toBuffer(this._pcm[name]));

    this._requestMusic();
    if (this._musicPcm) this._onMusic(this._musicPcm);
    if (this.crowdWanted) this.playCrowd(true);
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  /**
   * Joue un effet sur la voix suivante du pool (la voix précédente sur ce slot est coupée,
   * comme AudioStreamPlayer.play()).
   * @param {string} name
   * @param {number} pitchVar variation aléatoire de hauteur (±)
   * @param {number} volDb volume en dB
   */
  play(name, pitchVar = 0.06, volDb = 0) {
    if (!this.ctx) return;
    const buffer = this._buffers.get(name);
    if (!buffer) return;
    const voice = this._pool[this._next];
    this._next = (this._next + 1) % this._pool.length;
    if (voice.src) {
      try { voice.src.stop(); } catch { /* déjà terminé */ }
      voice.src.disconnect();
    }
    const src = this.ctx.createBufferSource();
    Profiler.count('spawn');
    src.buffer = buffer;
    src.playbackRate.value = 1.0 + this.rng.range(-pitchVar, pitchVar);
    voice.gain.gain.value = dbToLin(volDb);
    src.connect(voice.gain);
    src.onended = () => {
      if (voice.src === src) voice.src = null;
      src.disconnect();
    };
    voice.src = src;
    src.start();
  }

  /** Musique d'ambiance en boucle (démarre dès que le Worker l'a livrée). */
  playMusic(on) {
    this.musicWanted = on;
    if (!this.ctx) return;
    if (on) {
      if (this._musicBuffer && !this._musicSrc) this._startMusic();
    } else if (this._musicSrc) {
      try { this._musicSrc.stop(); } catch { /* déjà arrêtée */ }
      this._musicSrc.disconnect();
      this._musicSrc = null;
    }
  }

  /** Rumeur de foule en boucle. */
  playCrowd(on) {
    this.crowdWanted = on;
    if (!this.ctx) return;
    if (on && !this._crowdSrc) {
      const src = this.ctx.createBufferSource();
      src.buffer = this._buffers.get('crowd_loop');
      src.loop = true;
      src.connect(this.crowdGain);
      src.start();
      this._crowdSrc = src;
    } else if (!on && this._crowdSrc) {
      try { this._crowdSrc.stop(); } catch { /* déjà arrêtée */ }
      this._crowdSrc.disconnect();
      this._crowdSrc = null;
    }
  }

  /** Volume de la foule selon l'excitation du match (0..1) : -16 dB à -5 dB. */
  crowdIntensity(v) {
    this._crowdDb = lerp(-16.0, -5.0, Math.min(Math.max(v, 0), 1));
    if (this.crowdGain) this.crowdGain.gain.value = dbToLin(this._crowdDb);
  }

  /** Volumes linéaires 0..1 des bus (clés absentes = inchangées). */
  setVolumes({ master, music, sfx } = {}) {
    if (typeof master === 'number') this.volumes.master = master;
    if (typeof music === 'number') this.volumes.music = music;
    if (typeof sfx === 'number') this.volumes.sfx = sfx;
    this._applyVolumes();
  }

  /** Met le contexte audio en pause (onglet caché…). */
  suspend() {
    if (this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {});
  }

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  // ------------------------------------------------------------ interne

  _applyVolumes() {
    if (!this.master) return;
    this.master.gain.value = busGain(this.volumes.master);
    this.musicBus.gain.value = busGain(this.volumes.music);
    this.sfxBus.gain.value = busGain(this.volumes.sfx);
  }

  _toBuffer(pcm) {
    const b = this.ctx.createBuffer(1, pcm.length, RATE);
    b.copyToChannel(pcm, 0);
    return b;
  }

  /** Lance une seule fois la génération de la musique, dans un Worker si possible. */
  _requestMusic() {
    if (this._musicRequested) return;
    this._musicRequested = true;
    const fallback = () => {
      // pas de Worker : génération différée sur le fil principal
      setTimeout(() => this._onMusic(generateMusic(1960)), 0);
    };
    if (typeof Worker !== 'function') {
      fallback();
      return;
    }
    let worker;
    try {
      worker = new Worker(new URL('./music-worker.js', import.meta.url), { type: 'module' });
    } catch {
      fallback();
      return;
    }
    worker.onmessage = (e) => {
      worker.terminate();
      this._onMusic(e.data.data);
    };
    worker.onerror = (e) => {
      e.preventDefault?.();
      worker.terminate();
      fallback();
    };
    worker.postMessage({ seed: 1960 });
  }

  _onMusic(pcm) {
    if (!this.ctx) {
      this._musicPcm = pcm;
      return;
    }
    this._musicPcm = null;
    this._musicBuffer = this._toBuffer(pcm);
    if (this.musicWanted && !this._musicSrc) this._startMusic();
  }

  _startMusic() {
    const src = this.ctx.createBufferSource();
    src.buffer = this._musicBuffer;
    src.loop = true;
    src.connect(this.musicGain);
    src.start();
    this._musicSrc = src;
  }
}
