// Rendu d'un combattant (port de scripts/visual/fighter_rig.gd + skinned_body.gd).
// Ne contient AUCUNE logique de combat : la vue lit l'état exposé par le combattant
// (anim, animFrame, animMarks, animFrozen, transformed, position, rotY) et l'affiche.
//
// Le corps est le mannequin CC0 (chargé une fois par assets.js, cloné ici avec
// SkeletonUtils.clone) ; voir character/skinned-body.js pour l'animation hybride
// (clips réels + poses procédurales retransférées) et character/materials.js pour le
// costume peint par shader.
//
// `fighterOrActor` peut être un Fighter logique (interpolé entre deux ticks via onTick()
// + alpha) ou un simple acteur de menu {position, rotY, anim, animFrame, animMarks,
// animFrozen, transformed} affiché tel quel.
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { get as getAnim, sample, POSE_SIZE, KEY_INDEX } from './anim-lib.js';
import { getKit } from './character/kit.js';
import { SkinnedPose } from './character/skinned-body.js';
import { createBodyMaterial, createStdMaterial, createClothMaterial, srgb, raw } from './character/materials.js';
import { createAuraMaterial, createBlobShadow, AuraParticles, shaderTime } from './character/effects.js';
import { ellipsoid, dome, torus } from './character/shapes.js';
import { angleDifference, moveToward } from '../core/vec3.js';
import { Profiler } from '../perf/profiler.js';
import { profileFor } from './quality.js';

/** Fondu du squelette procédural (source de la position du bassin). */
const BLEND_TIME = 0.09;
/** Articulation -> os du modèle pour jointWorld(). */
const JOINT_BONES = { chest: 'DEF-spine.003', hd_r: 'DEF-hand.R', hd_l: 'DEF-hand.L', head: 'DEF-head', pelvis: 'DEF-hips' };
const POS = KEY_INDEX.pos * 3;
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_FWD = new THREE.Vector3(0, 0, -1);

/** Frame de l'animation recalée sur la frame data réelle du coup (marks). */
function mappedFrame(am, sm, frame) {
  if (!am || !sm || (!sm[0] && !sm[1] && !sm[2])) return frame;
  if (frame <= sm[0]) return (frame / Math.max(1, sm[0])) * am[0];
  if (frame <= sm[1]) return am[0] + ((frame - sm[0]) / Math.max(1, sm[1] - sm[0])) * (am[1] - am[0]);
  return am[1] + ((frame - sm[1]) / Math.max(1, sm[2] - sm[1])) * (am[2] - am[1]);
}

export class FighterView {
  /**
   * @param {object} fighterOrActor Fighter logique ou acteur de menu
   * @param {object} data FighterData
   * @param {number} costumeIndex tenue
   * @param {{mannequin: {scene: THREE.Object3D, animations: THREE.AnimationClip[]}}} assets résultat de loadAssets()
   * @param {{particles?: number, auraShell?: boolean}|number} [quality] profil graphique (render/quality.js)
   */
  constructor(fighterOrActor, data, costumeIndex, assets, quality) {
    Profiler.count('spawn');
    this.fighter = fighterOrActor;
    this.data = data;
    // profil graphique : objet de render/quality.js (ou numéro de niveau)
    this.quality = typeof quality === 'number' ? profileFor(quality) : (quality ?? {});
    this.costume = typeof data.costume === 'function' ? data.costume(costumeIndex)
      : (data.costumes?.[Math.min(Math.max(costumeIndex | 0, 0), (data.costumes?.length ?? 1) - 1)] ?? {});
    // un Fighter logique avance par ticks : on interpole ; un acteur de menu est lu tel quel
    this._interp = typeof fighterOrActor.tick === 'function';

    const kit = getKit(assets.mannequin ?? assets);
    this.kit = kit;
    this.object3d = new THREE.Group();
    this.object3d.name = `combattant_${data.id ?? ''}`;
    /** Partie qui suit la position / l'orientation du combattant. */
    this.body = new THREE.Group();
    this.object3d.add(this.body);

    // ---- modèle skinné
    this.model = cloneSkinned(kit.scene);
    // le modèle regarde +Z, nos combattants regardent -Z
    this.model.rotation.y = Math.PI;
    const bw = Math.sqrt(data.bulk ?? 1);
    this.model.scale.set(bw, data.height ?? 1, bw);
    this.body.add(this.model);
    /** @type {THREE.SkinnedMesh[]} */
    this.meshes = [];
    this.model.traverse((o) => { if (o.isSkinnedMesh) this.meshes.push(o); });
    // un seul squelette pour toutes les surfaces (comme le Skeleton3D de Godot)
    this.skeleton = this.meshes[0].skeleton;
    for (let s = 1; s < this.meshes.length; s++) {
      const old = this.meshes[s].skeleton;
      this.meshes[s].bind(this.skeleton, this.meshes[s].bindMatrix);
      if (old !== this.skeleton) old.dispose();
    }
    this.bones = this.skeleton.bones;
    this.pose = new SkinnedPose(kit, this.bones, data);

    // ---- matériaux et apparence
    this._materials = [];
    this.bodyMaterial = this._keep(createBodyMaterial(data, this.costume));
    const geoms = kit.bodyGeometries(!!data.mask);
    this.meshes.forEach((m, s) => {
      m.geometry = geoms[s];
      m.material = this.bodyMaterial;
      m.castShadow = true;
      m.receiveShadow = true;
      // la pose change du tout au tout (allongé, soulevé…) : pas d'élimination hors champ
      m.frustumCulled = false;
    });
    this._auraColor = raw(data.auraColor ?? [1, 0.6, 0.1]);
    this.auraMaterial = this._keep(createAuraMaterial(this._auraColor));
    // coque d'aura : mêmes sommets skinnés dessinés une 2e fois (next_pass de Godot)
    this._auraMeshes = this.meshes.map((m) => {
      const a = new THREE.SkinnedMesh(m.geometry, this.auraMaterial);
      a.name = 'coque_aura';
      a.position.copy(m.position);
      a.quaternion.copy(m.quaternion);
      a.scale.copy(m.scale);
      a.bind(this.skeleton, m.bindMatrix);
      a.castShadow = false;
      a.frustumCulled = false;
      a.visible = false;
      m.parent.add(a);
      return a;
    });
    this._buildAttachments();

    // ---- effets : ombre de contact, particules d'aura
    this._blob = createBlobShadow();
    this._blob.position.y = 0.012;
    this.body.add(this._blob);
    this._particles = new AuraParticles(Math.trunc(36 * (this.quality.particles ?? 1)), data.auraColor ?? [1, 0.6, 0.1]);
    this.object3d.add(this._particles.object3d);

    // ---- état
    this._pose = new Float64Array(POSE_SIZE);
    this._curAnim = '';
    this._blend = 1;
    this._pelvisBase = new THREE.Vector3(0, 1.0 * (data.height ?? 1), 0);
    this._pelvis = this._pelvisBase.clone();
    this._snapPos = new THREE.Vector3();
    this._flash = 0;
    this._auraLevel = 0;
    this._eye = [0, 0, 0]; // émission des yeux (composantes sRGB, comme Godot)
    this._v = new THREE.Vector3();
    // interpolation entre deux ticks logiques (60 Hz) : fluide en ralenti et à >60 i/s
    this._prev = { x: 0, y: 0, z: 0, r: 0 };
    this._cur = { x: 0, y: 0, z: 0, r: 0 };
    this._px = 0; this._py = 0; this._pz = 0; this._rot = 0;
    this.snap();
    this.update(0, 0);
  }

  _keep(m) { this._materials.push(m); return m; }

  // ------------------------------------------------------------------ accessoires
  /** Attache un maillage à un os ; `xf` est exprimée sur le modèle au repos (face +Z). */
  _attach(bone, geometry, material, xf) {
    const bi = this.kit.bone(bone);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const local = this.kit.restGlobalMatrix[bi].clone().invert().multiply(xf);
    local.decompose(mesh.position, mesh.quaternion, mesh.scale);
    this.bones[bi].add(mesh);
    return mesh;
  }

  _buildAttachments() {
    const d = this.data;
    const c = this.costume;
    const kit = this.kit;
    this.eyesMaterial = this._keep(new THREE.MeshStandardMaterial({ color: srgb([0.95, 0.93, 0.9]), roughness: 1, metalness: 0 }));
    this.eyesMaterial.emissive.setRGB(0, 0, 0);
    // _std(c, rough, metal) de Godot : roughness = 1 - rough, liseré 0.2
    const dark = this._keep(createStdMaterial({ color: [0.05, 0.04, 0.04], roughness: 0.3, metalness: 0, rim: 0.2 }));
    const gold = this._keep(createStdMaterial({ color: [0.95, 0.72, 0.2], roughness: 0.7, metalness: 0.85, rim: 0.2 }));
    const m4 = (x, y, z, axis = null, angle = 0) => {
      const m = new THREE.Matrix4();
      if (axis) m.makeRotationAxis(axis, angle);
      return m.setPosition(x, y, z);
    };
    const head = kit.restOrigin(kit.bone('DEF-head'));
    const cx = head.x;
    const cy = head.y + 0.1;
    const cz = head.z;
    // yeux (s'illuminent pendant la transformation) et sourcils
    for (const s of [-1, 1]) {
      this._attach('DEF-head', ellipsoid(0.017, 0.011, 0.008), this.eyesMaterial, m4(cx + s * 0.037, cy + 0.012, cz + 0.098));
      this._attach('DEF-head', ellipsoid(0.026, 0.006, 0.01), dark, m4(cx + s * 0.038, cy + 0.034, cz + 0.1, AXIS_FWD, s * 0.14));
    }
    // nez : même matériau que le corps. Le maillage n'a pas de couleur de sommet : Godot
    // (Vulkan) lit alors une couleur blanche, soit la région « masque » (1.0) au point de
    // repos (0, 0) -> teinte sombre. On reproduit ce rendu.
    // CORRECTION n°6 : le nez (maillage NON skinné) avait le même matériau que le corps
    // (skinné). Three.js changeait alors de variante de shader à chaque dessin et recalculait
    // toute la configuration du programme : ~750 Ko alloués par seconde (mesuré au profileur
    // de tas). Le nez a sa propre instance, qui PARTAGE les uniformes du corps (mêmes
    // objets) : couleurs, éclat et transformation restent synchronisés.
    const noseMat = this._keep(createBodyMaterial(d, c));
    noseMat.userData.cbUniforms = this.bodyMaterial.userData.cbUniforms;
    this._attach('DEF-head', this._noseGeometry(), noseMat, m4(cx, cy - 0.012, cz + 0.108));
    if (d.hairStyle === 1) this._attach('DEF-head', dome(0.1, 0.12, 0.112, 0.15), dark, m4(cx, cy + 0.012, cz - 0.01));
    if (d.beard) this._attach('DEF-head', ellipsoid(0.06, 0.04, 0.05), dark, m4(cx, cy - 0.075, cz + 0.06));
    if (d.headband) {
      const band = this._keep(new THREE.MeshStandardMaterial({ color: srgb(c.trunks2 ?? [1, 1, 0]), roughness: 1, metalness: 0 }));
      this._attach('DEF-head', torus(0.1, 0.013, 1.0, 1.1), band, m4(cx, cy + 0.045, cz - 0.005, AXIS_X, 0.12));
    }
    if (d.necklace) {
      const n = kit.restOrigin(kit.bone('DEF-neck'));
      this._attach('DEF-spine.003', torus(0.095, 0.012, 1.0, 0.85), gold, m4(n.x, n.y - 0.04, n.z + 0.03, AXIS_X, 0.45));
      this._attach('DEF-spine.003', ellipsoid(0.022, 0.03, 0.01), gold, m4(n.x, n.y - 0.1, n.z + 0.11));
    }
    this._cloth = null;
    if (d.shoulderPads) {
      // épaulière en tissu wax (mat_trunks de Godot)
      this._cloth = this._keep(createClothMaterial({
        colA: c.trunks ?? [1, 0, 0], colB: c.trunks2 ?? [1, 1, 0], colC: [0.06, 0.05, 0.08], pattern: c.pattern ?? 0,
      }));
      const sh = kit.restOrigin(kit.bone('DEF-upper_arm.R'));
      this._attach('DEF-upper_arm.R', ellipsoid(0.085, 0.07, 0.09), this._cloth, m4(sh.x - 0.04, sh.y + 0.03, sh.z));
    }
  }

  /** Géométrie du nez : ellipsoïde + attributs de région (1.0) et de repos (0, 0). */
  _noseGeometry() {
    const base = ellipsoid(0.017, 0.026, 0.022);
    if (!base.userData.nose) {
      const g = new THREE.BufferGeometry();
      for (const k in base.attributes) g.setAttribute(k, base.attributes[k]);
      g.setIndex(base.index);
      const n = base.attributes.position.count;
      g.setAttribute('aRegion', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
      g.setAttribute('aRest', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
      base.userData.nose = g;
    }
    return base.userData.nose;
  }

  // ------------------------------------------------------------------ interface
  /** Position interpolée affichée (lue par la caméra) — ne pas modifier. */
  get position() { return this.body.position; }

  /** Orientation interpolée affichée (radians). */
  get rotY() { return this._rot; }

  flash(amount = 1) {
    this._flash = Math.max(this._flash, amount);
  }

  /** Appelé après chaque tick logique : mémorise les deux dernières transformées. */
  onTick() {
    if (!this._interp) return;
    const p = this._prev;
    const c = this._cur;
    p.x = c.x; p.y = c.y; p.z = c.z; p.r = c.r;
    this._read(c);
    if (Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z) > 1.5) { p.x = c.x; p.y = c.y; p.z = c.z; p.r = c.r; }
  }

  /** Supprime l'interpolation en cours (téléportation, début de manche…). */
  snap() {
    this._read(this._cur);
    Object.assign(this._prev, this._cur);
  }

  _read(o) {
    const f = this.fighter;
    o.x = f.position.x; o.y = f.position.y; o.z = f.position.z; o.r = f.rotY ?? 0;
  }

  /**
   * @param {number} dt secondes écoulées depuis la dernière image
   * @param {number} [alpha] fraction d'interpolation entre les deux derniers ticks
   */
  update(dt, alpha = 1) {
    const t0 = Profiler.t();
    const f = this.fighter;
    if (this._interp) {
      const p = this._prev;
      const c = this._cur;
      this._px = p.x + (c.x - p.x) * alpha;
      this._py = p.y + (c.y - p.y) * alpha;
      this._pz = p.z + (c.z - p.z) * alpha;
      this._rot = p.r + angleDifference(p.r, c.r) * alpha;
    } else {
      this._px = f.position.x; this._py = f.position.y; this._pz = f.position.z; this._rot = f.rotY ?? 0;
    }
    this.body.position.set(this._px, this._py, this._pz);
    this.body.rotation.y = this._rot;
    this._updatePose(dt, alpha);
    this._updateEffects(dt);
    Profiler.add('views', t0);
  }

  _updatePose(dt, alpha) {
    const f = this.fighter;
    const anim = f.anim ?? 'idle';
    if (anim !== this._curAnim) {
      this._curAnim = anim;
      this._snapPos.copy(this._pelvis).sub(this._pelvisBase);
      this._blend = 0;
    }
    const a = getAnim(anim);
    let fr = f.animFrame ?? 0;
    if (!f.animFrozen) fr += alpha;
    const marks = f.animMarks ?? null;
    const pose = sample(anim, mappedFrame(a.marks, marks, fr), this._pose);
    // bassin du squelette procédural (sert à l'ombre et aux particules)
    this._blend = Math.min(1, this._blend + dt / BLEND_TIME);
    const b = this._blend;
    const w = b * b * (3 - 2 * b);
    const v = this._v.set(pose[POS], pose[POS + 1], pose[POS + 2]);
    if (w < 1) v.lerpVectors(this._snapPos, v, w);
    this._pelvis.copy(this._pelvisBase).addScaledVector(v, this.data.height ?? 1);
    this.pose.update(anim, fr, marks, pose, dt, performance.now());
  }

  _updateEffects(dt) {
    const f = this.fighter;
    const now = performance.now();
    shaderTime.value = now / 1000;
    this._flash = Math.max(0, this._flash - dt * 6);
    this._auraLevel = moveToward(this._auraLevel, f.transformed ? 1 : 0, dt * 2);
    const u = this.bodyMaterial.userData.cbUniforms;
    u.cbFlash.value = this._flash;
    u.cbGlow.value = this._auraLevel;
    if (this._cloth) this._cloth.userData.cbUniforms.cbFlash.value = this._flash;
    const shell = this._auraLevel > 0.01 && (this.quality.auraShell ?? true);
    for (const m of this._auraMeshes) m.visible = shell;
    this.auraMaterial.uniforms.uIntensity.value = this._auraLevel * (0.8 + 0.2 * Math.sin(now * 0.02));
    // yeux : émission vers la couleur de transformation × 3 (interpolée en sRGB comme Godot)
    const ec = this.data.transformEyeColor ?? [1, 0.85, 0.2];
    const k = Math.min(1, dt * 6);
    for (let i = 0; i < 3; i++) this._eye[i] += ((f.transformed ? ec[i] * 3 : 0) - this._eye[i]) * k;
    this.eyesMaterial.emissive.setRGB(this._eye[0], this._eye[1], this._eye[2], THREE.SRGBColorSpace);
    // particules d'aura : émises autour du bassin, en coordonnées monde
    const pp = this._pelvis;
    const cs = Math.cos(this._rot);
    const sn = Math.sin(this._rot);
    const center = this._v.set(this._px + pp.x * cs + pp.z * sn, this._py + pp.y, this._pz - pp.x * sn + pp.z * cs);
    this._particles.emitting = !!f.transformed;
    this._particles.update(dt, center, this._rot);
    // ombre de contact : suit le bassin, reste au sol, se rétracte en hauteur
    const gy = this._py;
    this._blob.position.set(pp.x, 0.012 - gy, pp.z);
    const sc = Math.min(Math.max(1 - gy * 0.35, 0.4), 1);
    const lying = pp.y < 0.5;
    this._blob.scale.set(sc * (lying ? 1.3 : 1), 1, sc * (lying ? 1.9 : 1));
  }

  /**
   * Position monde d'une articulation ('chest', 'hd_r', 'hd_l', 'head', 'pelvis').
   * @param {string} name
   * @param {{x:number,y:number,z:number}} [out]
   */
  jointWorld(name, out = new THREE.Vector3()) {
    const bi = this.kit.bone(JOINT_BONES[name] ?? 'DEF-spine.003');
    const bone = this.bones[bi];
    bone.updateWorldMatrix(true, false);
    const e = bone.matrixWorld.elements;
    out.x = e[12]; out.y = e[13]; out.z = e[14];
    return out;
  }

  dispose() {
    this.object3d.removeFromParent();
    for (const m of this._materials) m.dispose();
    this._particles.dispose();
    this.skeleton.dispose();
  }
}
