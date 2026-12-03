// Arène 1 : ring populaire de Kinshasa, de nuit. Port de scripts/arena/kinshasa_ring.gd
// (+ arena_base.gd) : ring aux couleurs du drapeau, tablier en wax, barrières publicitaires,
// tribunes en gradins, foule instanciée, immeubles, palmiers, guirlandes, portique de projecteurs.
// Éclairage : 1 directionnelle (ombres selon profil) + spot + contre-jour selon profile.lights.
// Les décors lointains utilisent des matériaux non éclairés (« éclairage précalculé »
// intégré à la couleur) pour limiter le coût GPU. Le décor statique est fusionné par
// matériau (quelques appels de dessin au lieu de plusieurs centaines), comme
// MeshFactory.merge_children dans Godot ; les textes (Label3D) partagent un atlas unique.
import {
  Group, Mesh, InstancedMesh, BoxGeometry, CylinderGeometry, PlaneGeometry, SphereGeometry,
  BufferGeometry, Float32BufferAttribute, MeshStandardMaterial, MeshBasicMaterial,
  Matrix4, Euler, Quaternion, Vector3, DirectionalLight, SpotLight, AmbientLight, FogExp2,
  CanvasTexture, DataTexture, RepeatWrapping, SRGBColorSpace, RGBAFormat, LinearFilter,
  LinearMipmapLinearFilter, FrontSide,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Rng } from '../core/rng.js';
import { profileFor, Quality } from './quality.js';
import { srgbColor, rawColor, toGodotPlaneUv, toGodotBoxUv, toGodotCylinderUv } from './shaders/common.js';
import { createRingMaterial } from './shaders/ring-mat.js';
import { createClothMaterial } from './shaders/cloth.js';
import { createCrowdMaterial } from './shaders/crowd.js';
import { createFxMaterial, FxMode } from './shaders/fx-add.js';
import { createSkyMaterial } from './shaders/sky.js';

const RING = 3.8;
const FLAG_BLUE = [0.0, 0.5, 0.95];
const FLAG_RED = [0.82, 0.06, 0.09];
const FLAG_YELLOW = [0.97, 0.84, 0.1];
const WHITE = [1, 1, 1];
const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const UP = new Vector3(0, 1, 0);

/** Police par défaut de Godot 4 (Open Sans SemiBold), avec replis système. */
const LABEL_FONT = '"Open Sans", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
/** Label3D.pixel_size de arena_base.gd : 1 pixel de police = 6 mm. */
const LABEL_PIXEL = 0.006;
const LABEL_OUTLINE = 14;

/**
 * Réglages d'environnement de l'arène (WorldEnvironment de kinshasa_ring.gd), lus par le
 * rendu (renderer.js) : exposition et mappage tonal, halo lumineux, étalonnage.
 */
export const KINSHASA_ENV = Object.freeze({
  exposure: 1.05,
  white: 6.0,
  brightness: 1.0,
  contrast: 1.1,
  saturation: 1.18,
  glow: Object.freeze({ intensity: 0.55, strength: 0.9, bloom: 0.02, hdrThreshold: 1.1 }),
  clearColor: Object.freeze([0.03, 0.03, 0.06]),
});

// objets temporaires (construction uniquement)
const _m = new Matrix4();
const _q = new Quaternion();
const _e = new Euler();
const _s = new Vector3(1, 1, 1);
const _v = new Vector3();

/** Place une géométrie : rotation en degrés (ordre d'Euler YXZ, comme Godot) puis position. */
function place(geo, pos, rotDeg) {
  if (rotDeg) _q.setFromEuler(_e.set(rotDeg[0] * DEG, rotDeg[1] * DEG, rotDeg[2] * DEG, 'YXZ'));
  else _q.identity();
  _m.compose(pos, _q, _s);
  return geo.applyMatrix4(_m);
}

/** Direction d'éclairage d'une lumière Godot (elle éclaire le long de son -Z local). */
function godotLightDir(rxDeg, ryDeg) {
  return new Vector3(0, 0, -1).applyEuler(new Euler(rxDeg * DEG, ryDeg * DEG, 0, 'YXZ'));
}

export class KinshasaArena {
  /** @param {number|object} quality niveau (0..3) ou profil de quality.js */
  constructor(quality) {
    this.profile = profileFor(quality);
    /** Demi-largeur de la zone de combat (m). */
    this.halfExtent = 3.45;
    this.env = KINSHASA_ENV;
    this.object3d = new Group();
    this.object3d.name = 'KinshasaArena';
    /** Brouillard (scene.fog) — posé automatiquement quand l'arène est ajoutée à une scène. */
    this.fog = null;
    this.crowdMaterial = null;
    this.lights = { ambient: null, key: null, spot: null, rim: null };
    this._rng = new Rng(243);
    this._mats = new Map();
    this._pieces = [];      // { geo, mat, cast } : décor statique à fusionner
    this._labels = [];      // textes 3D (atlas unique)
    this._fogScene = null;

    this._buildEnvironment();
    this._buildLights();
    this._buildGround();
    this._buildRing();
    this._buildSurroundings();
    this._buildCrowd(this.profile.crowd);
    this._buildTruss();
    // décor statique fusionné par matériau : quelques appels de dessin au lieu de plusieurs centaines
    this._mergeStatic();
    this._buildLabels();

    this.object3d.addEventListener('added', () => {
      const p = this.object3d.parent;
      if (p && p.isScene) this.applyTo(p);
    });
    this.object3d.addEventListener('removed', () => {
      if (this._fogScene && this._fogScene.fog === this.fog) this._fogScene.fog = null;
      this._fogScene = null;
    });
  }

  // ------------------------------------------------------------------ interface
  /** Pose le brouillard de l'arène sur la scène (fait automatiquement à l'ajout). */
  applyTo(scene) {
    scene.fog = this.fog;
    this._fogScene = scene;
  }

  clampPosition(p) {
    p.x = Math.max(-this.halfExtent, Math.min(this.halfExtent, p.x));
    p.z = Math.max(-this.halfExtent, Math.min(this.halfExtent, p.z));
    return p;
  }

  /** Excitation de la foule (0..1) : amplitude des sauts et bras levés. */
  setExcitement(v) {
    if (this.crowdMaterial) this.crowdMaterial.userData.uniforms.excitement.value = Math.max(0, Math.min(1, v));
  }

  /** Rien à animer côté CPU : la foule est animée dans son shader (temps global partagé). */
  update(_dt) {}

  dispose() {
    this.object3d.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (m.map) m.map.dispose();
          m.dispose();
        }
      }
    });
    if (this.object3d.parent) this.object3d.parent.remove(this.object3d);
  }

  // ------------------------------------------------------------------ matériaux (cache)
  /** Matériau éclairé (StandardMaterial3D de _std). Couleur Godot sRGB. */
  _std(c, rough = 0.8, metal = 0.0) {
    const key = `std:${c.join(',')}:${rough}:${metal}`;
    let m = this._mats.get(key);
    if (!m) {
      m = new MeshStandardMaterial({ color: srgbColor(c), roughness: rough, metalness: metal });
      this._mats.set(key, m);
    }
    return m;
  }

  /** Matériau non éclairé (_unshaded) : couleur x énergie, puis conversion sRGB comme Godot. */
  _unshaded(c, energy = 1.0) {
    const key = `unshaded:${c.join(',')}:${energy}`;
    let m = this._mats.get(key);
    if (!m) {
      m = new MeshBasicMaterial({ color: srgbColor(c, energy) });
      this._mats.set(key, m);
    }
    return m;
  }

  // ------------------------------------------------------------------ primitives
  _box(size, pos, mat, shadows = true, rotDeg = null) {
    const geo = place(new BoxGeometry(size[0], size[1], size[2]), pos, rotDeg);
    this._pieces.push({ geo, mat, cast: shadows });
  }

  _cyl(rTop, rBot, h, pos, mat, rotDeg = null, seg = 12) {
    const geo = place(new CylinderGeometry(rTop, rBot, h, seg, 1), pos, rotDeg);
    this._pieces.push({ geo, mat, cast: true });
  }

  _label(text, pos, rotY, size = 96, color = WHITE, outline = [0, 0, 0, 1], maxWidth = Infinity) {
    this._labels.push({ text, pos: pos.clone(), rotY, size, color, outline, maxWidth });
  }

  // ------------------------------------------------------------------ environnement
  _buildEnvironment() {
    const prof = this.profile;
    const fogColor = [0.2, 0.14, 0.2];
    if (prof.fog) {
      // densité 0,012 : formule exponentielle de Godot installée par renderer.js (tonemap.js)
      this.fog = new FogExp2(0x000000, 0.012);
      this.fog.color.copy(srgbColor(fogColor));
    }
    const sky = new Mesh(new SphereGeometry(100, 32, 16), createSkyMaterial({
      top: [0.02, 0.03, 0.09],
      horizon: [0.32, 0.16, 0.12],
      groundBottom: [0.02, 0.02, 0.03],
      groundHorizon: [0.2, 0.1, 0.08],
      fogColor: prof.fog ? fogColor : null,
      fogSkyAffect: 0.3,
    }));
    sky.name = 'Sky';
    sky.renderOrder = 1;          // après les opaques : seuls les pixels de ciel visibles sont calculés
    sky.frustumCulled = false;
    this.object3d.add(sky);
    // lumière ambiante « couleur » de Godot : albédo x couleur x énergie (Three.js divise par π)
    const amb = new AmbientLight(srgbColor([0.36, 0.3, 0.38]), 0.55 * Math.PI);
    this.object3d.add(amb);
    this.lights.ambient = amb;
  }

  _buildLights() {
    const prof = this.profile;
    const maxLights = prof.lights;
    // énergie Godot -> intensité Three.js : Godot multiplie l'énergie par π, Three.js divise
    // la réflexion diffuse par π ; l'intensité Three.js vaut donc énergie x π.
    const key = new DirectionalLight(srgbColor([1.0, 0.92, 0.8]), 1.25 * Math.PI);
    key.name = 'KeyLight';
    key.position.copy(godotLightDir(-62, 25)).multiplyScalar(-20);
    key.target.position.set(0, 0, 0);
    if (prof.shadows) {
      key.castShadow = true;
      const sh = key.shadow;
      sh.mapSize.set(prof.shadowSize, prof.shadowSize);
      sh.intensity = 0.55;          // shadow_opacity
      sh.radius = 2;                // shadow_blur
      sh.bias = -0.0004;
      sh.normalBias = 0.02;
      // Godot : ombre orthogonale jusqu'à 16 m de la caméra ; ici une boîte fixe englobant
      // le ring, le tablier et les combattants (densité de texels comparable).
      const c = sh.camera;
      c.left = -8.5; c.right = 8.5; c.top = 8.5; c.bottom = -8.5;
      c.near = 1; c.far = 45;
      c.updateProjectionMatrix();
    }
    this.object3d.add(key, key.target);
    this.lights.key = key;
    if (maxLights >= 2) {
      // spot_range 12, spot_angle 42° (demi-angle), spot_attenuation 0,6 (exposant de distance)
      const spot = new SpotLight(srgbColor([1.0, 0.85, 0.65]), 4.0 * Math.PI, 12.0, 42 * DEG, 1.0, 0.6);
      spot.name = 'TopSpot';
      spot.position.set(0, 7.5, 0);
      spot.target.position.set(0, 0, 0);
      this.object3d.add(spot, spot.target);
      this.lights.spot = spot;
    }
    if (maxLights >= 3) {
      const rim = new DirectionalLight(srgbColor([0.45, 0.55, 1.0]), 0.55 * Math.PI);
      rim.name = 'RimLight';
      rim.position.copy(godotLightDir(-20, 200)).multiplyScalar(-20);
      rim.target.position.set(0, 0, 0);
      this.object3d.add(rim, rim.target);
      this.lights.rim = rim;
    }
  }

  _buildGround() {
    const geo = new PlaneGeometry(70, 70);
    geo.rotateX(-Math.PI / 2);
    const tex = makeGroundTexture([0.16, 0.11, 0.08], [0.33, 0.24, 0.17]);
    tex.repeat.set(14, 14);
    const mesh = new Mesh(geo, new MeshStandardMaterial({ map: tex, roughness: 0.95 }));
    mesh.name = 'Ground';
    mesh.position.y = -1.1;
    mesh.receiveShadow = true;
    this.object3d.add(mesh);
  }

  _buildRing() {
    // tapis (UV à la Godot pour placer diagonale et étoile comme dans le jeu d'origine)
    const topGeo = toGodotPlaneUv(new PlaneGeometry(RING * 2 + 0.4, RING * 2 + 0.4));
    topGeo.rotateX(-Math.PI / 2);
    const top = new Mesh(topGeo, createRingMaterial());
    top.name = 'RingMat';
    top.receiveShadow = true;
    // le tapis ne projette pas d'ombre : le tablier juste dessous projette la même
    this.object3d.add(top);
    // tablier en wax
    const apronGeo = toGodotBoxUv(new BoxGeometry(RING * 2 + 0.45, 1.08, RING * 2 + 0.45));
    const apron = new Mesh(apronGeo, createClothMaterial({
      colA: FLAG_RED, colB: FLAG_YELLOW, colC: FLAG_BLUE, pattern: 0, scale: 10.0,
    }));
    apron.name = 'Apron';
    apron.position.set(0, -0.56, 0);
    apron.castShadow = true;
    apron.receiveShadow = true;
    this.object3d.add(apron);
    const dark = [0.05, 0.05, 0.1, 1];
    this._label('CATCH 243', new Vector3(0, -0.5, RING + 0.24), 0, 120, FLAG_YELLOW, dark);
    this._label('KIN LA BELLE', new Vector3(0, -0.5, -RING - 0.24), 180, 110, WHITE, [...FLAG_RED, 1]);
    this._label('CATCH 243', new Vector3(RING + 0.24, -0.5, 0), 90, 120, FLAG_YELLOW, dark);
    this._label('CATCH 243', new Vector3(-RING - 0.24, -0.5, 0), -90, 120, FLAG_YELLOW, dark);
    // poteaux, protections et cordes
    const metal = this._std([0.75, 0.75, 0.8], 0.35, 0.8);
    const ropeCols = [FLAG_RED, FLAG_YELLOW, FLAG_BLUE];
    const padMats = ropeCols.map((c) => this._std(c, 0.6));
    const ropeMats = ropeCols.map((c) => this._std(c, 0.45));
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const p = new Vector3(sx * RING, 0, sz * RING);
        this._cyl(0.07, 0.08, 1.7, _v.copy(p).add(new Vector3(0, 0.75, 0)), metal);
        for (let i = 0; i < 3; i++) {
          this._box([0.2, 0.18, 0.2], _v.copy(p).add(new Vector3(0, 0.45 + i * 0.4, 0)), padMats[i]);
        }
      }
    }
    for (let i = 0; i < 3; i++) {
      const y = 0.45 + i * 0.4;
      for (let side = 0; side < 4; side++) {
        let pos, rot;
        switch (side) {
          case 0: pos = new Vector3(0, y, RING); rot = [0, 0, 90]; break;
          case 1: pos = new Vector3(0, y, -RING); rot = [0, 0, 90]; break;
          case 2: pos = new Vector3(RING, y, 0); rot = [90, 0, 0]; break;
          default: pos = new Vector3(-RING, y, 0); rot = [90, 0, 0]; break;
        }
        this._cyl(0.024, 0.024, RING * 2, pos, ropeMats[i], rot, 6);
      }
    }
    // marches
    const stepMat = this._std([0.2, 0.2, 0.22], 0.7, 0.4);
    for (let i = 0; i < 3; i++) {
      this._box([1.2, 0.33, 0.4], new Vector3(RING - 0.8, -0.95 + i * 0.33, RING + 0.45 + (2 - i) * 0.4), stepMat);
    }
  }

  _buildSurroundings() {
    const rng = this._rng;
    // barrières publicitaires (marques fictives)
    const ads = ['RADIO KIN 243', 'BOISSON MOKILI', 'SAPE & STYLE', 'MATONGE FM', 'PHARMACIE DU FLEUVE',
      'LIKEMBE STUDIO', 'BOULANGERIE NGOMBE', 'TAXI KIN EXPRESS'];
    const cols = [FLAG_BLUE, FLAG_RED, [0.1, 0.55, 0.25], [0.95, 0.5, 0.1]];
    const d = 6.6;
    let idx = 0;
    for (let side = 0; side < 4; side++) {
      for (let k = 0; k < 2; k++) {
        const off = -2.4 + k * 4.8;
        let pos, ry;
        switch (side) {
          case 0: pos = new Vector3(off, -0.55, d); ry = 180; break;
          case 1: pos = new Vector3(-off, -0.55, -d); ry = 0; break;
          case 2: pos = new Vector3(d, -0.55, -off); ry = -90; break;
          default: pos = new Vector3(-d, -0.55, off); ry = 90; break;
        }
        this._box([4.6, 1.1, 0.12], pos, this._unshaded(cols[idx % cols.length], 0.8), false, [0, ry, 0]);
        // Écart volontaire avec Godot : le texte y était tourné de ry + 180°, donc vu de dos
        // depuis le ring et masqué (Label3D non double face) ; ici il fait face au ring,
        // réduit si besoin pour tenir dans la largeur du panneau (4,6 m, marge comprise).
        const lp = pos.clone().add(new Vector3(-pos.x, 0, -pos.z).normalize().multiplyScalar(0.08));
        this._label(ads[idx % ads.length], lp, ry, 90, WHITE, [0, 0, 0, 0.8], 4.3);
        idx++;
      }
    }
    // tribunes en gradins
    const tierMat = this._std([0.22, 0.2, 0.2], 0.9);
    for (let side = 0; side < 4; side++) {
      for (let t = 0; t < 4; t++) {
        const dist = 8.0 + t * 1.1;
        const h = -0.9 + t * 0.55;
        const a = side * 90;
        const pos = new Vector3(0, h, dist).applyAxisAngle(UP, a * DEG);
        this._box([18.0 + t * 2.2, 0.5, 1.1], pos, tierMat, false, [0, a, 0]);
      }
    }
    // murs en tôle, bâtiments et fenêtres éclairées (non éclairés = coût minimal)
    const wall = this._unshaded([0.16, 0.13, 0.12]);
    const win = this._unshaded([1.0, 0.7, 0.32], 0.95);
    const win2 = this._unshaded([0.55, 0.75, 1.0], 0.8);
    const facade = this._unshaded([0.16, 0.13, 0.17]);
    const facade2 = this._unshaded([0.2, 0.15, 0.12]);
    const roofMat = this._unshaded([0.1, 0.08, 0.09]);
    for (let side = 0; side < 4; side++) {
      const aDeg = side * 90;
      const a = aDeg * DEG;
      this._box([28, 3.0, 0.3], new Vector3(0, 0.6, 13.6).applyAxisAngle(UP, a), wall, false, [0, aDeg, 0]);
      for (let bi = 0; bi < 5; bi++) {
        const bh = rng.range(5.0, 11.0);
        const bx = -12.0 + bi * 6.0 + rng.range(-1, 1);
        const bpos = new Vector3(bx, bh * 0.5 - 1.0, 17.0 + rng.range(0, 3)).applyAxisAngle(UP, a);
        this._box([4.5, bh, 3.5], bpos, bi % 2 === 0 ? facade : facade2, false, [0, aDeg, 0]);
        // toit-terrasse et fenêtres en grille (immeubles de Kinshasa la nuit)
        this._box([4.7, 0.25, 3.7], bpos.clone().addScaledVector(UP, bh * 0.5), roofMat, false, [0, aDeg, 0]);
        const rows = Math.trunc(bh / 1.4);
        for (let wy = 0; wy < rows; wy++) {
          for (let wx = 0; wx < 3; wx++) {
            if (rng.next() < 0.4) {
              const wp = new Vector3(-1.4 + wx * 1.4, -bh * 0.5 + 1.0 + wy * 1.4, -1.76).applyAxisAngle(UP, a).add(bpos);
              this._box([0.55, 0.6, 0.05], wp, rng.next() < 0.7 ? win : win2, false, [0, aDeg, 0]);
            }
          }
        }
      }
    }
    // palmiers (silhouettes)
    const trunk = this._unshaded([0.12, 0.09, 0.07]);
    const leaf = this._unshaded([0.04, 0.09, 0.05]);
    for (let i = 0; i < 6; i++) {
      const ang = TAU * i / 6.0 + 0.4;
      const p = new Vector3(Math.sin(ang), 0, Math.cos(ang)).multiplyScalar(15.5);
      const rx = rng.range(-6, 6);
      const rz = rng.range(-6, 6);
      this._cyl(0.12, 0.2, 7.0, p.clone().add(new Vector3(0, 2.5, 0)), trunk, [rx, 0, rz], 6);
      for (let k = 0; k < 6; k++) {
        const rot = [25, k * 60.0, 0];
        // translate_object_local(0, 0, 1,1) : avance de 1,1 m le long du +Z local de la palme
        const local = new Vector3(0, 0, 1.1).applyEuler(new Euler(rot[0] * DEG, rot[1] * DEG, 0, 'YXZ'));
        this._box([0.5, 0.05, 2.6], p.clone().add(new Vector3(0, 6.0, 0)).add(local), leaf, false, rot);
      }
    }
    // guirlandes lumineuses (instanciées)
    const count = 160;
    const bulbMat = new MeshBasicMaterial({ color: 0xffffff });
    bulbMat.name = 'bulbs';
    const bulbs = new InstancedMesh(new SphereGeometry(0.07, 6, 4), bulbMat, count);
    bulbs.name = 'Garlands';
    const bulbCols = [FLAG_YELLOW, FLAG_RED, FLAG_BLUE, [0.3, 1.0, 0.4], [1, 0.6, 0.2]];
    const m = new Matrix4();
    const p0 = new Vector3();
    const p1 = new Vector3();
    for (let i = 0; i < count; i++) {
      const s = Math.trunc(i / 40);
      const t = (i % 40) / 39.0;
      const a0 = (s * 90.0 + 45.0) * DEG;
      const a1 = (s * 90.0 + 135.0) * DEG;
      p0.set(Math.sin(a0), 0, Math.cos(a0)).multiplyScalar(10.5);
      p1.set(Math.sin(a1), 0, Math.cos(a1)).multiplyScalar(10.5);
      const p = p0.lerp(p1, t);
      p.y = 4.2 - Math.sin(t * Math.PI) * 0.9;
      bulbs.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z));
      // couleur d'instance brute x 2,5 : valeurs > 1, elles « brillent » avec le halo
      bulbs.setColorAt(i, rawColor(bulbCols[i % bulbCols.length], 2.5));
    }
    bulbs.instanceMatrix.needsUpdate = true;
    bulbs.instanceColor.needsUpdate = true;
    bulbs.computeBoundingSphere();
    this.object3d.add(bulbs);
  }

  /** Foule : un seul maillage instancié, un seul appel de dessin, animation dans le shader. */
  _buildCrowd(count) {
    const rng = this._rng;
    const geo = buildSpectatorGeometry();
    this.crowdMaterial = createCrowdMaterial(0.3);
    const mesh = new InstancedMesh(geo, this.crowdMaterial, count);
    mesh.name = 'Crowd';
    const shirtCols = [FLAG_BLUE, FLAG_RED, FLAG_YELLOW, [0.95, 0.95, 0.95], [0.1, 0.6, 0.3],
      [0.9, 0.4, 0.1], [0.5, 0.2, 0.6], [0.15, 0.15, 0.2]];
    const perSide = Math.max(1, Math.trunc(count / 4));
    const slots = Math.max(1, Math.trunc(perSide / 4));
    const m = new Matrix4();
    const pos = new Vector3();
    const scl = new Vector3();
    const q = new Quaternion();
    for (let i = 0; i < count; i++) {
      const side = i % 4;
      const k = Math.trunc(i / 4);
      const tier = k % 4;
      const slot = Math.trunc(k / 4);
      const width = 16.0 + tier * 2.2;
      const x = -width * 0.5 + (slot + 0.5) / slots * width + rng.range(-0.15, 0.15);
      pos.set(x, -0.65 + tier * 0.55, 8.0 + tier * 1.1 + rng.range(-0.1, 0.1));
      const a = side * 90.0 * DEG;
      pos.applyAxisAngle(UP, a);
      q.setFromAxisAngle(UP, a + Math.PI + rng.range(-0.3, 0.3));
      const sc = rng.range(0.9, 1.1);
      scl.set(sc, sc, sc);
      mesh.setMatrixAt(i, m.compose(pos, q, scl));
      // donnée d'instance brute (INSTANCE_CUSTOM de Godot, non convertie)
      mesh.setColorAt(i, rawColor(shirtCols[rng.int(0, shirtCols.length - 1)]));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    this.object3d.add(mesh);
  }

  _buildTruss() {
    const metal = this._std([0.3, 0.3, 0.33], 0.5, 0.7);
    const y = 6.2;
    const s = 4.2;
    for (let i = 0; i < 4; i++) {
      const aDeg = i * 90.0;
      this._box([s * 2, 0.18, 0.18], new Vector3(0, y, s).applyAxisAngle(UP, aDeg * DEG), metal, false, [0, aDeg, 0]);
    }
    const housing = this._std([0.08, 0.08, 0.09], 0.5, 0.6);
    const tier = this.profile.tier ?? Quality.MEDIUM;
    const coneMat = tier >= Quality.MEDIUM ? createFxMaterial(FxMode.CONE, [1.0, 0.85, 0.6], 0.25) : null;
    for (let i = 0; i < 4; i++) {
      const a = (i * 90.0 + 45.0) * DEG;
      const p = new Vector3(Math.sin(a), 0, Math.cos(a)).multiplyScalar(s * 1.35).addScaledVector(UP, y - 0.15);
      this._box([0.3, 0.3, 0.3], p.clone().addScaledVector(UP, 0.2), housing, false);
      if (coneMat) {
        // cône de lumière : sommet (rayon 0,15) au projecteur, base (rayon 1,6) vers le ring
        const geo = toGodotCylinderUv(new CylinderGeometry(0.15, 1.6, 6.0, 12, 1, true));
        const dir = new Vector3().sub(p).normalize();
        const up = dir.clone().negate();
        let side = up.clone().cross(new Vector3(0, 0, -1)).normalize();
        if (side.length() < 0.1) side = new Vector3(1, 0, 0);
        const zAxis = side.clone().cross(up).normalize();
        const basis = new Matrix4().makeBasis(side, up, zAxis);
        basis.setPosition(p.clone().addScaledVector(dir, 3.0));
        geo.applyMatrix4(basis);
        this._pieces.push({ geo, mat: coneMat, cast: false });
      }
    }
  }

  // ------------------------------------------------------------------ fusion du décor
  _mergeStatic() {
    const groups = new Map();
    for (const piece of this._pieces) {
      const k = `${piece.mat.uuid}:${piece.cast}`;
      let g = groups.get(k);
      if (!g) { g = { mat: piece.mat, cast: piece.cast, geos: [] }; groups.set(k, g); }
      g.geos.push(piece.geo);
    }
    for (const g of groups.values()) {
      const geo = g.geos.length === 1 ? g.geos[0] : mergeGeometries(g.geos, false);
      if (g.geos.length > 1) for (const src of g.geos) src.dispose();
      const mesh = new Mesh(geo, g.mat);
      mesh.name = `Merged_${g.mat.name || g.mat.type}`;
      mesh.castShadow = g.cast;
      mesh.receiveShadow = !g.mat.isMeshBasicMaterial && !g.mat.isShaderMaterial;
      this.object3d.add(mesh);
    }
    this._pieces.length = 0;
  }

  /** Textes 3D (Label3D) : un atlas de texte partagé et un seul maillage. */
  _buildLabels() {
    if (!this._labels.length || typeof document === 'undefined') return;
    const ATLAS_W = 2048;
    const PAD = 4;
    const measure = document.createElement('canvas').getContext('2d');
    // un emplacement par texte distinct
    const regions = new Map();
    let x = 0;
    let y = 0;
    let rowH = 0;
    for (const l of this._labels) {
      const key = `${l.text}|${l.size}|${l.color}|${l.outline}`;
      if (regions.has(key)) continue;
      measure.font = `600 ${l.size}px ${LABEL_FONT}`;
      const w = Math.ceil(measure.measureText(l.text).width + LABEL_OUTLINE * 2 + PAD * 2);
      const h = Math.ceil(l.size * 1.3 + LABEL_OUTLINE * 2 + PAD * 2);
      if (x + w > ATLAS_W) { x = 0; y += rowH; rowH = 0; }
      regions.set(key, { x, y, w, h, l });
      x += w;
      rowH = Math.max(rowH, h);
    }
    const atlasH = Math.ceil((y + rowH) / 4) * 4;
    const canvas = document.createElement('canvas');
    canvas.width = ATLAS_W;
    canvas.height = atlasH;
    const ctx = canvas.getContext('2d');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const css = (c, a = 1) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;
    for (const r of regions.values()) {
      const { l } = r;
      ctx.font = `600 ${l.size}px ${LABEL_FONT}`;
      const cx = r.x + r.w / 2;
      const cy = r.y + r.h / 2;
      ctx.lineWidth = LABEL_OUTLINE * 2;     // le contour déborde de 14 px autour du glyphe
      ctx.strokeStyle = css(l.outline, l.outline[3] ?? 1);
      ctx.strokeText(l.text, cx, cy);
      ctx.fillStyle = css(l.color);
      ctx.fillText(l.text, cx, cy);
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = 4;
    const geos = [];
    for (const l of this._labels) {
      const r = regions.get(`${l.text}|${l.size}|${l.color}|${l.outline}`);
      // largeur du texte seul (sans marge ni contour) bornée par maxWidth : réduction uniforme
      const textW = (r.w - LABEL_OUTLINE * 2 - 8) * LABEL_PIXEL;
      const k = Math.min(1, l.maxWidth / textW);
      const geo = new PlaneGeometry(r.w * LABEL_PIXEL * k, r.h * LABEL_PIXEL * k);
      const uv = geo.attributes.uv;
      const u0 = r.x / ATLAS_W;
      const u1 = (r.x + r.w) / ATLAS_W;
      const vTop = 1 - r.y / atlasH;
      const vBot = 1 - (r.y + r.h) / atlasH;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), vBot + uv.getY(i) * (vTop - vBot));
      }
      // le texte fait face à +Z local (comme un Label3D), tourné de rotY autour de Y
      geos.push(place(geo, l.pos, [0, l.rotY, 0]));
    }
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    const mat = new MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: FrontSide });
    mat.name = 'labels';
    const mesh = new Mesh(merged, mat);
    mesh.name = 'Labels';
    this.object3d.add(mesh);
    this._labels.length = 0;
  }
}

// ------------------------------------------------------------------ maillages générés

/**
 * Spectateur en 5 boîtes (t-shirt, jambes, tête, bras) avec couleurs de sommets :
 * port de _build_crowd/_add_box. Les normales sont lissées entre sommets de même position,
 * comme SurfaceTool.generate_normals de Godot (groupe de lissage par défaut).
 */
function buildSpectatorGeometry() {
  const pos = [];
  const col = [];
  const skin = [0.3, 0.18, 0.11];
  const shirt = [1, 1, 1];
  const addBox = (c, s, color) => {
    const h = [s[0] * 0.5, s[1] * 0.5, s[2] * 0.5];
    const faces = [
      [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
      [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
      [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
      [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
      [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
      [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    ];
    for (const [n, u, v] of faces) {
      const pt = (su, sv) => [0, 1, 2].map((k) => c[k] + n[k] * h[k] + su * u[k] * h[k] + sv * v[k] * h[k]);
      const p0 = pt(-1, -1);
      const p1 = pt(1, -1);
      const p2 = pt(1, 1);
      const p3 = pt(-1, 1);
      // Godot : faces avant dans le sens horaire ; Three.js : sens trigonométrique
      for (const p of [p0, p1, p2, p0, p2, p3]) {
        pos.push(p[0], p[1], p[2]);
        col.push(color[0], color[1], color[2]);
      }
    }
  };
  addBox([0, 0.75, 0], [0.42, 0.62, 0.24], shirt);
  addBox([0, 0.25, 0], [0.36, 0.5, 0.22], [0.12, 0.12, 0.16]);
  addBox([0, 1.2, 0], [0.22, 0.25, 0.22], skin);
  addBox([-0.27, 1.25, 0], [0.1, 0.5, 0.1], skin);
  addBox([0.27, 1.25, 0], [0.1, 0.5, 0.1], skin);
  // normales lissées par position (somme des normales de faces des triangles adjacents)
  const acc = new Map();
  const nrm = new Float32Array(pos.length);
  const key = (i) => `${pos[i].toFixed(5)},${pos[i + 1].toFixed(5)},${pos[i + 2].toFixed(5)}`;
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  for (let t = 0; t < pos.length; t += 9) {
    a.fromArray(pos, t);
    b.fromArray(pos, t + 3);
    c.fromArray(pos, t + 6);
    const n = c.sub(b).cross(a.sub(b)).normalize();   // (c - b) x (a - b) : normale sortante
    for (let k = 0; k < 3; k++) {
      const kk = key(t + k * 3);
      const s = acc.get(kk);
      if (s) s.add(n); else acc.set(kk, n.clone());
    }
  }
  for (let i = 0; i < pos.length; i += 3) {
    const s = acc.get(key(i)).clone().normalize();
    nrm[i] = s.x; nrm[i + 1] = s.y; nrm[i + 2] = s.z;
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new Float32BufferAttribute(nrm, 3));
  geo.setAttribute('color', new Float32BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Texture de sol bruitée et raccordable (NoiseTexture2D 256 x 256, fréquence 0,04,
 * fractale à 5 octaves, rampe de couleurs), en sRGB comme une albedo_texture.
 */
function makeGroundTexture(c0, c1) {
  const S = 256;
  const rng = new Rng(2431);
  const field = new Float32Array(S * S);
  const octaves = 5;
  // bruit de gradient périodique : période de base 10 cellules (0,04 x 256 ≈ 10)
  const grads = [];
  for (let o = 0; o < octaves; o++) {
    const P = 10 << o;
    const g = new Float32Array(P * P * 2);
    for (let i = 0; i < P * P; i++) {
      const ang = rng.next() * TAU;
      g[i * 2] = Math.cos(ang);
      g[i * 2 + 1] = Math.sin(ang);
    }
    grads.push({ P, g });
  }
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const noise = ({ P, g }, x, y) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const dot = (ix, iy, dx, dy) => {
      const k = (((iy % P) + P) % P * P + (((ix % P) + P) % P)) * 2;
      return g[k] * dx + g[k + 1] * dy;
    };
    const u = fade(xf);
    const v = fade(yf);
    const n00 = dot(xi, yi, xf, yf);
    const n10 = dot(xi + 1, yi, xf - 1, yf);
    const n01 = dot(xi, yi + 1, xf, yf - 1);
    const n11 = dot(xi + 1, yi + 1, xf - 1, yf - 1);
    return (n00 + (n10 - n00) * u) + ((n01 + (n11 - n01) * u) - (n00 + (n10 - n00) * u)) * v;
  };
  let lo = Infinity;
  let hi = -Infinity;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      let v = 0;
      let amp = 1;
      for (let o = 0; o < octaves; o++) {
        const gr = grads[o];
        v += amp * noise(gr, (x / S) * gr.P, (y / S) * gr.P);
        amp *= 0.5;
      }
      field[y * S + x] = v;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  const data = new Uint8Array(S * S * 4);
  const span = Math.max(1e-6, hi - lo);
  for (let i = 0; i < S * S; i++) {
    const t = (field[i] - lo) / span;   // normalisé dans 0..1 comme NoiseTexture2D
    data[i * 4] = Math.round((c0[0] + (c1[0] - c0[0]) * t) * 255);
    data[i * 4 + 1] = Math.round((c0[1] + (c1[1] - c0[1]) * t) * 255);
    data[i * 4 + 2] = Math.round((c0[2] + (c1[2] - c0[2]) * t) * 255);
    data[i * 4 + 3] = 255;
  }
  const tex = new DataTexture(data, S, S, RGBAFormat);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}
