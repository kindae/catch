// Worker de génération de la musique (équivalent du WorkerThreadPool de Godot) :
// la boucle rumba/seben est synthétisée hors du fil principal puis transférée
// sans copie (Transferable) au module Sfx.
import { generateMusic } from './synth.js';

self.onmessage = (e) => {
  const seed = e.data && typeof e.data.seed === 'number' ? e.data.seed : 1960;
  const t0 = performance.now();
  const data = generateMusic(seed);
  self.postMessage({ data, ms: performance.now() - t0 }, [data.buffer]);
};
