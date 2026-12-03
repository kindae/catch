// Chargement unique des ressources 3D des personnages : le mannequin CC0
// (Universal Animation Library, Quaternius) avec ses clips d'animation.
// Les combattants le clonent ensuite (FighterView, SkeletonUtils.clone).
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/** Chemin du mannequin, relatif à la racine publique du site. */
export const MANNEQUIN_FILE = 'assets/ual_mannequin.glb';

let pending = null;

/** URL du mannequin : racine Vite ('/' en développement, './' dans l'APK / le site). */
function defaultUrl() {
  const base = (import.meta.env && import.meta.env.BASE_URL) || './';
  return base + MANNEQUIN_FILE;
}

/**
 * Charge (une seule fois) les ressources des personnages.
 * Les appels suivants renvoient la même promesse.
 * @param {{url?: string, onProgress?: (fraction: number) => void}} [opts]
 * @returns {Promise<{mannequin: {scene: import('three').Object3D, animations: import('three').AnimationClip[]}}>}
 */
export function loadAssets(opts = {}) {
  if (!pending) {
    pending = new GLTFLoader()
      .loadAsync(opts.url ?? defaultUrl(), (e) => {
        if (opts.onProgress && e.total) opts.onProgress(e.loaded / e.total);
      })
      .then((gltf) => ({ mannequin: gltf }))
      .catch((err) => {
        pending = null; // nouvel essai possible
        throw err;
      });
  }
  return pending;
}
