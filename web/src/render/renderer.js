// Rendu global : création du WebGLRenderer, rendu « à la Godot » (mappage tonal ACES de
// Godot 4 + étalonnage contraste/saturation, brouillard exponentiel), ombres selon le profil
// et post-traitement (halo lumineux / bloom) pour les profils qui ont `glow`.
//
// Chaîne quand le halo est actif (comme Godot : halo ajouté en HDR AVANT le mappage tonal) :
//   RenderPass (HDR, demi-flottants, MSAA du profil) -> UnrealBloomPass -> OutputPass
// L'OutputPass applique CustomToneMapping (ACES Godot + étalonnage) une seule fois par pixel.
// Sans halo, chaque matériau applique lui-même le mappage tonal en dessinant à l'écran.
//
// Résolution fidèle à Godot : pixelRatio = devicePixelRatio x profile.scale
// (scaling_3d_scale ; l'interface DOM reste à la résolution native).
import {
  WebGLRenderer, SRGBColorSpace, CustomToneMapping, PCFShadowMap, WebGLRenderTarget,
  HalfFloatType, Vector2,
} from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Profiler } from '../perf/profiler.js';
import { profileFor } from './quality.js';
import { KINSHASA_ENV } from './arena-kinshasa.js';
import { installGodotLook } from './shaders/tonemap.js';
import { shaderTime, srgbColor } from './shaders/common.js';

const deviceRatio = () => (typeof window !== 'undefined' && window.devicePixelRatio) || 1;

/**
 * Réglages du halo (Environment.glow_* de Godot) traduits pour UnrealBloomPass :
 * seuil HDR 1,1 (seuls l'émissif et les effets additifs brillent), force ~ glow_intensity.
 */
function bloomParams(env) {
  const g = env.glow;
  return { strength: g.intensity, radius: 0.45, threshold: g.hdrThreshold };
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {number|object} profile niveau (0..3) ou profil de quality.js
 * @param {{env?: object, updateStyle?: boolean, width?: number, height?: number}} [opts]
 *   env : réglages d'environnement (KINSHASA_ENV par défaut) ;
 *   updateStyle : laisser Three.js fixer la taille CSS du canevas (vrai par défaut)
 */
export function createRenderer(canvas, profile, opts = {}) {
  const env = opts.env || KINSHASA_ENV;
  installGodotLook(env);
  let prof = profileFor(profile);
  const renderer = new WebGLRenderer({
    canvas,
    // avec le post-traitement, l'anticrénelage se fait dans la cible de rendu (MSAA du profil)
    antialias: !prof.glow && prof.msaa > 0,
    alpha: false,
    stencil: false,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = CustomToneMapping;
  renderer.toneMappingExposure = env.exposure;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.enabled = prof.shadows;
  renderer.setClearColor(srgbColor(env.clearColor), 1);

  const updateStyle = opts.updateStyle !== false;
  let width = opts.width || canvas.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 960);
  let height = opts.height || canvas.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 540);
  let pixelRatio = deviceRatio() * prof.scale;
  let composer = null;
  let renderPass = null;
  let bloomPass = null;
  const startT = performance.now();

  function buildComposer() {
    const rt = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: prof.msaa });
    composer = new EffectComposer(renderer, rt);
    renderPass = new RenderPass(null, null);
    const b = bloomParams(env);
    bloomPass = new UnrealBloomPass(new Vector2(1, 1), b.strength, b.radius, b.threshold);
    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(new OutputPass());
  }

  function disposeComposer() {
    if (!composer) return;
    for (const p of composer.passes) if (p.dispose) p.dispose();
    composer.dispose();
    composer = null;
    renderPass = null;
    bloomPass = null;
  }

  // Redimensionner le canevas vide son tampon : si cela arrive APRÈS le rendu d'une image
  // (résolution adaptative, rotation…), le navigateur affiche du noir. Les changements de
  // taille sont donc mémorisés et appliqués juste avant le rendu suivant.
  let sizeDirty = false;
  function requestSize() { sizeDirty = true; }

  function applySize() {
    sizeDirty = false;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, updateStyle);
    if (composer) {
      composer.setPixelRatio(pixelRatio);
      composer.setSize(width, height);
    }
  }

  if (prof.glow) buildComposer();
  applySize();

  const api = {
    renderer,
    get composer() { return composer; },
    get profile() { return prof; },
    get pixelRatio() { return pixelRatio; },
    get width() { return width; },
    get height() { return height; },

    /** Dessine la scène (chronométré dans le sous-système « render »). */
    render(scene, camera) {
      const t0 = Profiler.t();
      // TIME de Godot : secondes depuis le démarrage, boucle à 3600 s
      shaderTime.value = ((performance.now() - startT) / 1000) % 3600;
      if (sizeDirty) applySize();
      if (composer) {
        renderPass.scene = scene;
        renderPass.camera = camera;
        composer.render();
      } else {
        renderer.render(scene, camera);
      }
      Profiler.add('render', t0);
    },

    /**
     * Compile à l'avance les shaders de `scene` pour la cible réellement utilisée : avec le
     * halo, la scène est dessinée dans la texture HDR du compositeur (variante de shader sans
     * mappage tonal) ; compiler pour l'écran produirait une autre variante, inutile.
     */
    compile(scene, camera) {
      if (sizeDirty) applySize();
      const prev = renderer.getRenderTarget();
      if (composer) renderer.setRenderTarget(composer.readBuffer);
      try {
        renderer.compile(scene, camera);
      } finally {
        renderer.setRenderTarget(prev);
      }
    },

    /** Taille CSS de la zone de rendu (pixels CSS). */
    resize(w, h) {
      width = Math.max(1, w | 0);
      height = Math.max(1, h | 0);
      requestSize();
    },

    /** Échelle de résolution 3D (Settings.set_render_scale) : pixelRatio = dpr x échelle. */
    setScale(s) {
      pixelRatio = deviceRatio() * s;
      requestSize();
    },

    /** Densité de rendu imposée directement (budget de pixels, qualité automatique). */
    setPixelRatio(r) {
      pixelRatio = r;
      requestSize();
    },

    /**
     * Change de profil : ombres, halo et résolution. L'anticrénelage du canevas ne peut pas
     * changer après création (il n'est utilisé que sans halo et avec MSAA, aucun profil actuel).
     */
    setProfile(p) {
      const next = profileFor(p);
      const glowChanged = next.glow !== prof.glow || next.msaa !== prof.msaa;
      prof = next;
      renderer.shadowMap.enabled = prof.shadows;
      if (glowChanged) {
        disposeComposer();
        if (prof.glow) buildComposer();
      }
      pixelRatio = deviceRatio() * prof.scale;
      requestSize();
    },

    dispose() {
      disposeComposer();
      renderer.dispose();
    },
  };
  return api;
}
