// Banc visuel de l'arène : arène de Kinshasa, deux mannequins simples (capsules), effets
// déclenchés en boucle (étincelle, poussière, anneau, sphère d'énergie, orbe, onde de choc)
// et caméra de combat. Sert à valider le portage du rendu (arène, éclairage, effets, caméra).
//
// Paramètres d'URL :
//   q=0..3          profil graphique (faible, moyen, élevé, ultra) — 2 par défaut
//   view=fight      caméra de combat (défaut) | focus (plan cinématique) | overview (vue d'ensemble)
//   shot            mode capture : simulation à pas fixe jusqu'à t, UNE image, puis
//                   window.__shotReady = true (pour shot-arena.mjs)
//   t=2.6           instant simulé en mode capture (s)
import { Scene, Mesh, Group, CapsuleGeometry, SphereGeometry, CylinderGeometry, PlaneGeometry,
  MeshStandardMaterial, PerspectiveCamera, Vector3 } from 'three';
import { createRenderer } from '../src/render/renderer.js';
import { KinshasaArena } from '../src/render/arena-kinshasa.js';
import { Vfx } from '../src/render/vfx.js';
import { ProjectileView } from '../src/render/projectile-view.js';
import { FightCamera, CamMode } from '../src/render/camera.js';
import { profileFor, QUALITY_NAMES } from '../src/render/quality.js';
import { createBlobShadowMaterial } from '../src/render/shaders/blob-shadow.js';
import { createClothMaterial } from '../src/render/shaders/cloth.js';
import { srgbColor } from '../src/render/shaders/common.js';

const params = new URLSearchParams(location.search);
const tier = Math.max(0, Math.min(3, Number(params.get('q') ?? 2)));
const view = params.get('view') || 'fight';
const shot = params.has('shot');
const SHOT_T = Number(params.get('t') ?? 2.6);
const PERIOD = 3.2;      // boucle d'effets en mode interactif
const DT = 1 / 60;

if (shot) document.body.classList.add('shot');
const profile = profileFor(tier);
const canvas = document.getElementById('c');
const info = document.getElementById('info');
const R = createRenderer(canvas, profile, { updateStyle: false, width: innerWidth, height: innerHeight });
// statistiques cumulées sur toutes les passes de l'image (post-traitement compris)
R.renderer.info.autoReset = false;
function renderFrame() {
  R.renderer.info.reset();
  R.render(scene, activeCamera());
}
const scene = new Scene();
const arena = new KinshasaArena(profile);
scene.add(arena.object3d);
arena.setExcitement(0.7);
const vfx = new Vfx(profile);
scene.add(vfx.object3d);
const projView = new ProjectileView(profile);
scene.add(projView.object3d);

// ------------------------------------------------------------------ mannequins
function makeDummy(bodyColor, trunks) {
  const g = new Group();
  const body = new Mesh(new CapsuleGeometry(0.27, 1.05, 6, 14), new MeshStandardMaterial({
    color: srgbColor(bodyColor), roughness: 0.55 }));
  body.position.y = 0.8;
  const head = new Mesh(new SphereGeometry(0.15, 16, 12), new MeshStandardMaterial({
    color: srgbColor([0.36, 0.22, 0.14]), roughness: 0.6 }));
  head.position.y = 1.62;
  // short en wax pour valider le shader de tissu sur un personnage
  const short = new Mesh(new CylinderGeometry(0.3, 0.3, 0.3, 20, 1, true), createClothMaterial({
    colA: trunks[0], colB: trunks[1], colC: [0.06, 0.05, 0.08], pattern: trunks[2], scale: 3.0 }));
  short.position.y = 0.72;
  for (const m of [body, head, short]) { m.castShadow = true; m.receiveShadow = true; g.add(m); }
  const blobGeo = new PlaneGeometry(1.1, 1.1);
  blobGeo.rotateX(-Math.PI / 2);
  const blob = new Mesh(blobGeo, createBlobShadowMaterial());
  blob.position.y = 0.012;
  g.add(blob);
  scene.add(g);
  return g;
}
const dummies = [
  makeDummy([0.55, 0.33, 0.2], [[0.0, 0.5, 0.95], [0.97, 0.84, 0.1], 0]),
  makeDummy([0.32, 0.19, 0.12], [[0.82, 0.06, 0.09], [0.97, 0.84, 0.1], 1]),
];
const pos = [new Vector3(), new Vector3()];

function placeDummies(t) {
  pos[0].set(-1.25 + 0.35 * Math.sin(t * 0.9), 0, 0.55 * Math.sin(t * 0.5));
  pos[1].set(1.2 + 0.3 * Math.cos(t * 0.7), Math.max(0, Math.sin(t * 2.2)) * 0.25, -0.45 * Math.sin(t * 0.4));
  for (let i = 0; i < 2; i++) {
    const o = pos[1 - i];
    const d = new Vector3(o.x - pos[i].x, 0, o.z - pos[i].z);
    dummies[i].position.copy(pos[i]);
    dummies[i].rotation.y = Math.atan2(-d.x, -d.z);
  }
}

const cam = new FightCamera((i) => pos[i], innerWidth / innerHeight);
placeDummies(0);
cam.setup(0, 1);

// ------------------------------------------------------------------ projectiles factices
const projectiles = [];
function launch(owner, color, ground, speed) {
  const from = pos[owner];
  const to = pos[1 - owner];
  const dir = new Vector3(to.x - from.x, 0, to.z - from.z).normalize();
  const pr = {
    pos: new Vector3(from.x, ground ? 0.05 : 1.25, from.z).addScaledVector(dir, ground ? 0.8 : 0.75),
    dir, speed, traveled: 0, alive: true, visual: null,
    power: { color }, ownerF: { transformed: false }, isGround: () => ground,
  };
  projectiles.push(pr);
  projView.spawn(pr);
  vfx.burst(pr.pos, color, 0.8, 0.25);
  if (ground) vfx.dust(pr.pos, true);
  cam.shake(0.2);
}
function stepProjectiles() {
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const pr = projectiles[i];
    pr.pos.addScaledVector(pr.dir, pr.speed * DT);
    pr.traveled += pr.speed * DT;
    if (pr.traveled > 4.0) {
      vfx.burst(pr.pos, pr.power.color, 0.6, 0.2);
      projView.end(pr);
      projectiles.splice(i, 1);
    }
  }
}

// ------------------------------------------------------------------ séquence d'effets
// instants relatifs au moment de la capture (tous visibles en même temps à t = SHOT_T)
const chest = (i, y = 1.3) => new Vector3(pos[i].x, pos[i].y + y, pos[i].z);
const between = () => new Vector3((pos[0].x + pos[1].x) / 2, 1.35, (pos[0].z + pos[1].z) / 2);
const SEQUENCE = [
  { at: -1.6, fn: () => { if (view === 'focus') cam.focus(0, 2.4, 2.8, 1.4, 60); } },
  { at: -0.32, fn: () => vfx.dust(pos[0], true) },
  { at: -0.3, fn: () => vfx.ring(new Vector3(pos[1].x, 0.03, pos[1].z), [1, 0.9, 0.7], 2.2, 0.5) },
  { at: -0.26, fn: () => vfx.burst(chest(0, 1.0), [1.0, 0.75, 0.2], 2.0, 0.6) },
  { at: -0.22, fn: () => launch(1, [1.0, 0.55, 0.1], true, 7.0) },
  { at: -0.16, fn: () => launch(0, [0.3, 0.6, 1.0], false, 9.0) },
  { at: -0.1, fn: () => { vfx.spark(between(), [1, 0.8, 0.4], true); cam.shake(0.3); } },
  { at: -0.05, fn: () => vfx.spark(chest(1, 1.5), [0.6, 0.9, 1.0], false) },
];

let simT = 0;
let cycleStart = 0;
let nextEvent = 0;
function simulate(dt) {
  simT += dt;
  placeDummies(simT);
  const cycleT = shot ? simT - SHOT_T : (simT - cycleStart) - PERIOD;
  while (nextEvent < SEQUENCE.length && cycleT >= SEQUENCE[nextEvent].at) SEQUENCE[nextEvent++].fn();
  if (!shot && simT - cycleStart >= PERIOD + 0.6) {
    cycleStart = simT - 0.6;
    nextEvent = 0;
    if (view === 'focus') cam.release();
  }
  stepProjectiles();
  cam.update(dt);
  vfx.update(dt);
  projView.update(dt);
  arena.update(dt);
}

// caméra fixe de vue d'ensemble (tribunes, foule, guirlandes, portique)
const overview = new PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 120);
overview.position.set(8.2, 6.4, 8.6);
overview.lookAt(0, 0.6, 0);
const activeCamera = () => (view === 'overview' ? overview : cam);

function resize() {
  R.resize(innerWidth, innerHeight);
  cam.resize(innerWidth, innerHeight);
  overview.aspect = innerWidth / innerHeight;
  overview.updateProjectionMatrix();
}
addEventListener('resize', resize);

function describe() {
  const r = R.renderer.info.render;
  return `profil ${tier} (${QUALITY_NAMES[tier]}) — vue ${view}\n`
    + `appels de dessin ${r.calls}, triangles ${r.triangles}\n`
    + `résolution ${Math.round(R.width * R.pixelRatio)} x ${Math.round(R.height * R.pixelRatio)}`
    + ` (ratio ${R.pixelRatio.toFixed(2)})\nmode caméra ${Object.keys(CamMode)[cam.mode]}`;
}

if (shot) {
  try {
    const steps = Math.round(SHOT_T / DT);
    for (let i = 0; i < steps; i++) simulate(DT);
    // première image : compilation des shaders ; seconde : image stable capturée
    renderFrame();
    renderFrame();
    window.__arena = { describe: describe(), calls: R.renderer.info.render.calls };
    requestAnimationFrame(() => { window.__shotReady = true; });
  } catch (e) {
    // échec immédiat signalé au script de capture (au lieu d'attendre le délai maximal)
    window.__shotError = String(e && e.stack || e);
    throw e;
  }
} else {
  let last = performance.now();
  let acc = 0;
  let frames = 0;
  let fpsT = last;
  const loop = (now) => {
    acc += Math.min(0.1, (now - last) / 1000);
    last = now;
    while (acc >= DT) { simulate(DT); acc -= DT; }
    renderFrame();
    frames++;
    if (now - fpsT > 500) {
      info.textContent = `${describe()}\n${Math.round(frames * 1000 / (now - fpsT))} i/s`;
      frames = 0;
      fpsT = now;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
window.__arenaDebug = { R, scene, arena, vfx, projView, cam };
