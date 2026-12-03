// Galerie de validation visuelle des poses (équivalent de --shot=gallery du Godot).
// Paramètres d'URL :
//   fighter=nkosi | mokonzi | mokonzi,nkosi   (alterné d'un acteur à l'autre)
//   costume=0 | 0,1,2                         (alterné de même)
//   anims=idle:0,walk_f:10,jab:7,…            (animation:frame[:t] ; « t » = transformé)
//   lights=full                               (ajoute projecteur + lumière ponctuelle + ombres :
//                                              vérifie les shaders dans la configuration de l'arène)
//   post=1                                    (chaîne du jeu : tampon HDR + lueur + tonemapping
//                                              après mélange, comme le « glow » Godot de l'arène)
// Rendu : même scène que la galerie Godot (fond, ambiance 0,5, soleil -40°/30° énergie
// 1,3, sol 30 × 30 m, caméra 30° de champ). Quand l'image est prête,
// window.__galleryReady passe à true (utilisé par shot-gallery.mjs).
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { loadAssets } from '../src/render/assets.js';
import { FighterView } from '../src/render/fighter-view.js';
import { Roster } from '../src/data/roster.js';

const DEFAULT_ANIMS = 'idle:0,walk_f:10,jab:7,cross:9,kick_mid:11,kick_high:14,hit_high:6,block:0';

function fail(e) {
  document.getElementById('err').textContent = String(e && e.stack ? e.stack : e);
  window.__galleryError = String(e);
  console.error(e);
}
window.addEventListener('error', (e) => fail(e.error ?? e.message));

async function main() {
  const q = new URLSearchParams(location.search);
  const fighters = (q.get('fighter') ?? 'mokonzi').split(',');
  const costumes = (q.get('costume') ?? '0').split(',').map(Number);
  const items = (q.get('anims') ?? DEFAULT_ANIMS).split(',').filter(Boolean);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(1);
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  document.body.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color().setRGB(27 / 255, 31 / 255, 40 / 255, THREE.SRGBColorSpace);
  // Godot : énergie × π pour les lumières ; ambiance non divisée par π
  scene.add(new THREE.AmbientLight(new THREE.Color().setRGB(0.5, 0.5, 0.55, THREE.SRGBColorSpace), Math.PI));
  const sun = new THREE.DirectionalLight(0xffffff, 1.3 * Math.PI);
  // rotation Godot (-40°, 30°, 0) : la lumière vient de (0,383 ; 0,643 ; 0,663)
  sun.position.set(0.383, 0.643, 0.663).multiplyScalar(10);
  scene.add(sun);
  if (q.get('lights') === 'full') {
    renderer.shadowMap.enabled = true;
    sun.castShadow = true;
    sun.shadow.camera.left = -8; sun.shadow.camera.right = 8; sun.shadow.camera.top = 4; sun.shadow.camera.bottom = -1;
    const spot = new THREE.SpotLight(0xffd9a0, 12, 20, 0.5, 0.4);
    spot.position.set(-3, 6, 4);
    spot.castShadow = true;
    scene.add(spot, spot.target);
    const pt = new THREE.PointLight(0x80a0ff, 4, 12);
    pt.position.set(3, 2.5, 2);
    scene.add(pt);
  }
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 30).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }));
  floor.receiveShadow = true;
  if (q.get('lights') === 'full') floor.material.color.setRGB(0.35, 0.35, 0.37, THREE.SRGBColorSpace);
  scene.add(floor);

  const assets = await loadAssets();
  const n = items.length;
  const spacing = 1.25;
  const views = [];
  const labels = document.getElementById('labels');
  items.forEach((item, i) => {
    const [anim, frame, flag] = item.split(':');
    const data = Roster.byId(fighters[i % fighters.length]);
    const actor = {
      position: { x: (i - (n - 1) / 2) * spacing, y: 0, z: 0 },
      rotY: (150 * Math.PI) / 180,
      anim,
      animFrame: Number(frame ?? 0),
      animMarks: null,
      animFrozen: true,
      transformed: flag === 't',
    };
    // frame data réelle du coup qui utilise cette animation (comme la galerie Godot)
    for (const mv of Object.values(data.moves ?? {})) {
      if (mv.anim === anim) actor.animMarks = [mv.startup, mv.startup + mv.active, mv.totalFrames()];
    }
    const view = new FighterView(actor, data, costumes[i % costumes.length], assets, { particles: 1, auraShell: true });
    scene.add(view.object3d);
    views.push(view);
    const el = document.createElement('div');
    el.className = 'lbl';
    el.textContent = item;
    labels.appendChild(el);
    view.label = { el, pos: new THREE.Vector3(actor.position.x, 2.15, 0) };
  });

  const camera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 0.05, 100);
  camera.position.set(0, 1.3, n * spacing * 0.85 + 1.0);
  camera.lookAt(0, 1.0, 0);

  // rendu direct (galerie Godot, sans lueur) ou chaîne HDR du jeu (post=1)
  let draw = () => renderer.render(scene, camera);
  if (q.get('post') === '1') {
    const composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.55, 0.4, 1.1));
    composer.addPass(new OutputPass());
    draw = () => composer.render();
    addEventListener('resize', () => composer.setSize(innerWidth, innerHeight));
  }

  const placeLabels = () => {
    const v = new THREE.Vector3();
    // taille du texte adaptée à l'écart entre deux acteurs à l'écran
    const a = new THREE.Vector3(0, 2.15, 0).project(camera);
    const b = new THREE.Vector3(spacing, 2.15, 0).project(camera);
    const gap = Math.abs(b.x - a.x) * 0.5 * innerWidth;
    const size = Math.max(11, Math.min(28, gap / 6.5));
    for (const view of views) {
      view.label.el.style.fontSize = `${size}px`;
      v.copy(view.label.pos).project(camera);
      view.label.el.style.left = `${((v.x + 1) / 2) * innerWidth}px`;
      view.label.el.style.top = `${((1 - v.y) / 2) * innerHeight}px`;
    }
  };
  addEventListener('resize', () => {
    renderer.setSize(innerWidth, innerHeight);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    placeLabels();
  });

  // 1 s simulée : fondus terminés, aura établie (les frames restent figées)
  for (let k = 0; k < 60; k++) for (const v of views) v.update(1 / 60, 0);
  placeLabels();
  draw();
  let frames = 0;
  const loop = () => {
    for (const v of views) v.update(1 / 60, 0);
    draw();
    if (++frames === 3) window.__galleryReady = true;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  window.__gallery = { views, scene, camera, renderer };
}

main().catch(fail);
