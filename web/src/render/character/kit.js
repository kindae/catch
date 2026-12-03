// Données partagées d'un modèle skinné, calculées UNE fois par modèle chargé (et non
// par combattant) : squelette au repos, échantillonneurs de clips, instants d'impact
// des frappes, géométries enrichies des régions du costume.
// Port des parties « statiques » de scripts/visual/skinned_body.gd.
import * as THREE from 'three';
import { Profiler } from '../../perf/profiler.js';

/** Nom d'os Godot ('DEF-spine.001') -> nom assaini par GLTFLoader ('DEF-spine001'). */
export const boneName = (n) => THREE.PropertyBinding.sanitizeNodeName(n);

const kits = new WeakMap();

/**
 * Vrai si toutes les clés d'une piste de rotation valent `rest` composante par
 * composante (à 1e-5 près, comme Quaternion.is_equal_approx de Godot). Le signe compte :
 * Godot compare au quaternion de repos recalculé depuis la matrice (voir restCanon).
 */
function isImmutable(values, rest) {
  for (let k = 0; k < values.length; k += 4) {
    if (Math.abs(values[k] - rest.x) > 1e-5 || Math.abs(values[k + 1] - rest.y) > 1e-5
      || Math.abs(values[k + 2] - rest.z) > 1e-5 || Math.abs(values[k + 3] - rest.w) > 1e-5) return false;
  }
  return true;
}

/**
 * Kit du modèle (mis en cache sur la scène glTF source).
 * @param {{scene: THREE.Object3D, animations: THREE.AnimationClip[]}} gltf
 * @returns {CharacterKit}
 */
export function getKit(gltf) {
  let k = kits.get(gltf.scene);
  if (!k) {
    k = new CharacterKit(gltf);
    kits.set(gltf.scene, k);
  }
  return k;
}

/**
 * Échantillonnage d'un clip à un instant imposé (équivalent de AnimationPlayer.seek()
 * de Godot) : on lit les pistes directement, sans AnimationMixer ni lecture libre.
 * Les interpolateurs sont partagés : chaque valeur est copiée aussitôt évaluée.
 */
class ClipSampler {
  constructor(clip, kit) {
    this.name = clip.name;
    this.duration = clip.duration;
    /** @type {(THREE.Interpolant|null)[]} rotation locale de chaque os */
    this.rot = new Array(kit.boneCount).fill(null);
    /** @type {THREE.Interpolant|null} position locale du bassin */
    this.hipsPos = null;
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf('.');
      const i = kit.boneIndex.get(track.name.slice(0, dot));
      if (i === undefined) continue;
      const prop = track.name.slice(dot + 1);
      if (prop === 'quaternion') {
        // Comme l'import Godot (animation/remove_immutable_tracks=true) : une piste dont
        // toutes les clés valent la pose de repos est ignorée ; l'os garde alors la
        // valeur qu'il avait (voir SkinnedPose._clipPose).
        if (!isImmutable(track.values, kit.restCanon[i])) this.rot[i] = track.createInterpolant();
      } else if (prop === 'position' && i === kit.hips) this.hipsPos = track.createInterpolant();
    }
    this._kit = kit;
  }

  /**
   * Écrit dans `out` la rotation locale de l'os i à l'instant t.
   * @returns {boolean} faux si le clip n'anime pas cet os (out inchangé)
   */
  rotation(i, t, out) {
    const it = this.rot[i];
    if (!it) return false;
    const r = it.evaluate(t);
    out.set(r[0], r[1], r[2], r[3]);
    return true;
  }

  /** Position locale du bassin à l'instant t. */
  hips(t, out) {
    if (!this.hipsPos) return out.copy(this._kit.restPos[this._kit.hips]);
    const r = this.hipsPos.evaluate(t);
    return out.set(r[0], r[1], r[2]);
  }
}

export class CharacterKit {
  constructor(gltf) {
    this.scene = gltf.scene;
    /** @type {THREE.SkinnedMesh[]} surfaces skinnées du modèle source (ordre du fichier) */
    this.meshes = [];
    this.scene.traverse((o) => { if (o.isSkinnedMesh) this.meshes.push(o); });
    if (this.meshes.length === 0) throw new Error('Modèle sans maillage skinné');
    const bones = this.meshes[0].skeleton.bones;
    this.boneCount = bones.length;
    this.boneNames = bones.map((b) => b.name);
    /** @type {Map<string, number>} */
    this.boneIndex = new Map(this.boneNames.map((n, i) => [n, i]));
    this.parent = new Int16Array(this.boneCount);
    for (let i = 0; i < this.boneCount; i++) this.parent[i] = bones.indexOf(bones[i].parent);
    // ordre de parcours : parents avant enfants
    this.order = [];
    const seen = new Uint8Array(this.boneCount);
    const visit = (i) => {
      if (seen[i]) return;
      if (this.parent[i] >= 0) visit(this.parent[i]);
      seen[i] = 1;
      this.order.push(i);
    };
    for (let i = 0; i < this.boneCount; i++) visit(i);
    this.restQuat = bones.map((b) => b.quaternion.clone());
    this.restPos = bones.map((b) => b.position.clone());
    this.restScale = bones.map((b) => b.scale.clone());
    // quaternion de repos « canonique » (recalculé depuis la matrice de rotation, comme
    // Basis.get_rotation_quaternion() de Godot) : sert à reconnaître les pistes immuables
    const m = new THREE.Matrix4();
    this.restCanon = this.restQuat.map((q) => new THREE.Quaternion().setFromRotationMatrix(m.makeRotationFromQuaternion(q)));
    // rotations globales au repos (rotations seules, comme _rest_globals de Godot)
    this.restGlobalQuat = new Array(this.boneCount);
    // transformations globales au repos dans l'espace du modèle (= squelette)
    this.restGlobalMatrix = new Array(this.boneCount);
    const local = new THREE.Matrix4();
    for (const i of this.order) {
      const p = this.parent[i];
      this.restGlobalQuat[i] = p < 0 ? this.restQuat[i].clone() : this.restGlobalQuat[p].clone().multiply(this.restQuat[i]);
      local.compose(this.restPos[i], this.restQuat[i], this.restScale[i]);
      this.restGlobalMatrix[i] = p < 0 ? local.clone() : this.restGlobalMatrix[p].clone().multiply(local);
    }
    this.hips = this.bone('DEF-hips');
    /** @type {Map<string, THREE.AnimationClip>} */
    this.clips = new Map(gltf.animations.map((c) => [c.name, c]));
    this._samplers = new Map();
    this._contact = new Map();
    this._geoms = new Map();
    this._rest = null;
  }

  /** Index d'un os à partir de son nom Godot ou assaini (-1 si absent). */
  bone(name) {
    return this.boneIndex.get(boneName(name)) ?? -1;
  }

  /** Position au repos d'un os dans l'espace du modèle. */
  restOrigin(i, out = new THREE.Vector3()) {
    return out.setFromMatrixPosition(this.restGlobalMatrix[i]);
  }

  /** Échantillonneur d'un clip (null si le modèle n'a pas ce clip). */
  sampler(name) {
    let s = this._samplers.get(name);
    if (s === undefined) {
      const clip = this.clips.get(name);
      s = clip ? new ClipSampler(clip, this) : null;
      Profiler.count('spawn'); // préparé à la première utilisation (comme Godot)
      this._samplers.set(name, s);
    }
    return s;
  }

  /**
   * Instant d'impact d'un clip de frappe : moment où une main est le plus en avant
   * (+Z dans l'espace du modèle). Calculé une fois sur 31 instants, comme Godot.
   */
  contactTime(name) {
    let c = this._contact.get(name);
    if (c !== undefined) return c;
    Profiler.count('spawn'); // calculé à la première frappe (cache statique côté Godot)
    const s = this.sampler(name);
    const hands = [this.bone('DEF-hand.L'), this.bone('DEF-hand.R')];
    let best = s.duration * 0.4;
    let bestZ = -1e9;
    const steps = 30;
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const local = new THREE.Matrix4();
    const glob = new Array(this.boneCount);
    for (let k = 0; k <= steps; k++) {
      const t = (s.duration * k) / steps;
      for (const i of this.order) {
        // os non animé par le clip : pose de repos (calcul déterministe)
        if (!s.rotation(i, t, q)) q.copy(this.restQuat[i]);
        if (i === this.hips) s.hips(t, pos);
        else pos.copy(this.restPos[i]);
        local.compose(pos, q, this.restScale[i]);
        const p = this.parent[i];
        glob[i] = p < 0 ? local.clone() : glob[p].clone().multiply(local);
      }
      for (const h of hands) {
        const z = glob[h].elements[14];
        if (z > bestZ) { bestZ = z; best = t; }
      }
    }
    this._contact.set(name, best);
    return best;
  }

  /**
   * Géométries du corps enrichies de deux attributs par sommet :
   *  - aRegion : région du costume d'après l'os dominant (0 peau, 0.25 short,
   *    0.5 bottes, 0.75 accessoires/protège-poignets, 1 masque) ;
   *  - aRest   : position (x, y) du sommet au repos (UV2 du Godot), pour les motifs.
   * Les autres attributs (positions, normales, os…) sont PARTAGÉS avec le modèle
   * source : envoyés une seule fois à la carte graphique. Une variante par valeur de
   * `mask`, partagée entre combattants.
   * @param {boolean} mask le combattant porte un masque
   * @returns {THREE.BufferGeometry[]} une géométrie par surface du modèle
   */
  bodyGeometries(mask) {
    const key = mask ? 'masque' : 'visage';
    let list = this._geoms.get(key);
    if (list) return list;
    Profiler.count('spawn');
    const headY = this.restOrigin(this.bone('DEF-head')).y;
    const rests = this._restAttributes();
    list = this.meshes.map((m, s) => {
      const src = m.geometry;
      const g = new THREE.BufferGeometry();
      for (const name in src.attributes) g.setAttribute(name, src.attributes[name]);
      g.setIndex(src.index);
      for (const gr of src.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
      g.boundingBox = src.boundingBox;
      g.boundingSphere = src.boundingSphere;
      g.setAttribute('aRest', rests[s]);
      g.setAttribute('aRegion', new THREE.BufferAttribute(this._regions(src, mask, headY), 1));
      return g;
    });
    this._geoms.set(key, list);
    return list;
  }

  _restAttributes() {
    if (this._rest) return this._rest;
    this._rest = this.meshes.map((m) => {
      const p = m.geometry.attributes.position;
      const a = new Float32Array(p.count * 2);
      for (let v = 0; v < p.count; v++) { a[v * 2] = p.getX(v); a[v * 2 + 1] = p.getY(v); }
      return new THREE.BufferAttribute(a, 2);
    });
    return this._rest;
  }

  _regions(geom, mask, headY) {
    const pos = geom.attributes.position;
    const si = geom.attributes.skinIndex;
    const sw = geom.attributes.skinWeight;
    const out = new Float32Array(pos.count);
    const names = this.boneNames;
    const spine1 = boneName('DEF-spine.001');
    for (let v = 0; v < pos.count; v++) {
      // os dominant (premier poids maximal, comme Godot)
      let best = 0;
      let bw = -1;
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(v, k);
        if (w > bw) { bw = w; best = si.getComponent(v, k); }
      }
      const bn = names[best];
      const x = pos.getX(v);
      const y = pos.getY(v);
      let region = 0;
      if (bn.startsWith('DEF-hips') || (bn === spine1 && y < 1.0)) region = 0.25;
      else if (bn.startsWith('DEF-thigh')) region = y > 0.76 ? 0.25 : 0;
      else if (bn.startsWith('DEF-shin')) region = y < 0.34 ? 0.5 : (y > 0.49 && y < 0.56 ? 0.75 : 0);
      else if (bn.startsWith('DEF-foot') || bn.startsWith('DEF-toe')) region = 0.5;
      else if (bn.startsWith('DEF-forearm') && Math.abs(x) > 0.58) region = 0.75;
      else if (bn.startsWith('DEF-head') && mask && y > headY + 0.07) region = 1.0;
      out[v] = region;
    }
    return out;
  }
}
