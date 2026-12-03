// Pose du corps skinné (modèle GLB libre de droits, CC0) en mode HYBRIDE
// (port de la partie animation de scripts/visual/skinned_body.gd) :
//  • clips d'animation réels de la bibliothèque (garde, marche, direct, crochet,
//    réactions, chute K.O., saut, sort, danse) recalés sur la frame data du coup ;
//  • pour tout le reste (coups de pied, prises, transformation, tombé…), les poses
//    procédurales d'AnimLib sont RETRANSFÉRÉES sur le squelette du modèle.
// Les deux sources sont fondues entre elles (slerp par os) pour éviter les sauts.
// Le temps des clips est toujours imposé par la logique (aucune lecture libre).
//
// Aucune allocation par image : tous les quaternions / vecteurs de travail sont créés
// à la construction.
import * as THREE from 'three';
import { JOINTS, KEY_INDEX } from '../anim-lib.js';
import { boneName } from './kit.js';

const BLEND_TIME = 0.1;
const DEG = Math.PI / 180;

/**
 * Animation logique -> clip du modèle (noms glTF d'origine : Godot retirait « _Loop »).
 *  mode 'attack'   : recalé sur startup / active / recovery (contact détecté automatiquement)
 *  mode 'fit'      : étiré sur la durée de l'animation logique
 *  mode 'loop'     : joué en boucle à vitesse réelle (speed < 0 = à l'envers)
 *  mode 'hold'     : joué une fois puis figé sur la dernière image
 *  mode 'hold_end' : figé sur la dernière image (garde)
 *  upper           : clip utilisé pour le haut du corps (garde conservée en marchant)
 */
export const CLIPS = {
  idle: { clip: 'Punch_Enter', mode: 'hold_end' },
  walk_f: { clip: 'Walk_Loop', mode: 'loop', speed: 1.15, upper: 'Punch_Enter' },
  walk_b: { clip: 'Walk_Loop', mode: 'loop', speed: -0.95, upper: 'Punch_Enter' },
  jab: { clip: 'Punch_Jab', mode: 'attack' },
  cross: { clip: 'Punch_Cross', mode: 'attack' },
  hit_high: { clip: 'Hit_Head', mode: 'fit', frames: 22 },
  hit_high2: { clip: 'Hit_Head', mode: 'fit', frames: 22 },
  hit_mid: { clip: 'Hit_Chest', mode: 'fit', frames: 24 },
  ko_fall: { clip: 'Death01', mode: 'hold', speed: 1.2 },
  jump: { clip: 'Jump_Start', mode: 'fit', frames: 40, from: 0.25 },
  land: { clip: 'Jump_Land', mode: 'fit', frames: 8, to: 0.45 },
  cast_push: { clip: 'Spell_Simple_Shoot', mode: 'attack' },
  intro_dance: { clip: 'Dance_Loop', mode: 'loop', speed: 1.0 },
};
const WALK_CLIP = 'Walk_Loop';

/** Articulation procédurale -> os du modèle (squelette Rigify « DEF- »). */
export const RETARGET = {
  pelvis: 'DEF-hips', spine: 'DEF-spine.001', chest: 'DEF-spine.003',
  neck: 'DEF-neck', head: 'DEF-head',
  sh_l: 'DEF-upper_arm.L', el_l: 'DEF-forearm.L', hd_l: 'DEF-hand.L',
  sh_r: 'DEF-upper_arm.R', el_r: 'DEF-forearm.R', hd_r: 'DEF-hand.R',
  hip_l: 'DEF-thigh.L', kn_l: 'DEF-shin.L', ft_l: 'DEF-foot.L',
  hip_r: 'DEF-thigh.R', kn_r: 'DEF-shin.R', ft_r: 'DEF-foot.R',
};

/** Os considérés comme « haut du corps » (masque pour la marche en garde). */
const UPPER_PREFIX = ['DEF-spine.002', 'DEF-spine.003', 'DEF-neck', 'DEF-head', 'DEF-shoulder', 'DEF-upper_arm',
  'DEF-forearm', 'DEF-hand', 'DEF-f_', 'DEF-thumb'].map(boneName);

/** Parent de chaque articulation dans notre rig procédural (-1 = racine). */
const JOINT_PARENT = JOINTS.map((j) => ({
  pelvis: '', spine: 'pelvis', chest: 'spine', neck: 'chest', head: 'neck',
  sh_l: 'chest', el_l: 'sh_l', hd_l: 'el_l', sh_r: 'chest', el_r: 'sh_r', hd_r: 'el_r',
  hip_l: 'pelvis', kn_l: 'hip_l', ft_l: 'kn_l', hip_r: 'pelvis', kn_r: 'hip_r', ft_r: 'kn_r',
}[j])).map((p) => (p ? JOINTS.indexOf(p) : -1));

const fposmod = (x, y) => { const v = x % y; return v < 0 ? v + y : v; };
const lerp = (a, b, t) => a + (b - a) * t;

/** Rotation du modèle : il regarde +Z, nos combattants regardent -Z. */
const MODEL_ROT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const INV_MODEL_ROT = MODEL_ROT.clone().invert();

export class SkinnedPose {
  /**
   * @param {import('./kit.js').CharacterKit} kit
   * @param {THREE.Bone[]} bones os du modèle cloné (même ordre que kit)
   * @param {{height:number, walkSpeed:number}} data
   */
  constructor(kit, bones, data) {
    this.kit = kit;
    this.bones = bones;
    const n = kit.boneCount;
    /** Cadence de marche adaptée à la vitesse du combattant (pas de glissement des pieds). */
    this.walkCadence = data.walkSpeed / 2.2;
    this._isUpper = new Uint8Array(n);
    for (let i = 0; i < n; i++) this._isUpper[i] = UPPER_PREFIX.some((p) => kit.boneNames[i].startsWith(p)) ? 1 : 0;
    const mk = () => Array.from({ length: n }, () => new THREE.Quaternion());
    this._cur = kit.restQuat.map((q) => q.clone());
    this._snap = kit.restQuat.map((q) => q.clone());
    this._target = mk();
    this._g = mk();
    this._curHips = new THREE.Vector3();
    this._snapHips = new THREE.Vector3();
    this._targetHips = new THREE.Vector3();
    this._blend = 1;
    this._curAnim = '';
    this._ours = JOINTS.map(() => new THREE.Quaternion());
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    // décalage du bassin : repère du rig -> repère local de l'os parent (l'os « root » est couché)
    const hp = kit.parent[kit.hips];
    this._hipsParentInv = hp >= 0 ? kit.restGlobalQuat[hp].clone().invert() : new THREE.Quaternion();
    this._bindRetarget(data);
  }

  // ---------------------------------------------------------------- correspondance des poses
  /** Pose T commune : nos bras en croix (épaules ±90° en Z), tout le reste au repos. */
  _bindRetarget(data) {
    const kit = this.kit;
    const tpose = new Float64Array(KEY_INDEX.ft_r * 3 + 3);
    tpose[KEY_INDEX.sh_l * 3 + 2] = -90;
    tpose[KEY_INDEX.sh_r * 3 + 2] = 90;
    this._ourGlobals(tpose);
    /** articulation -> index d'os (-1 si absent) */
    this._jointBone = new Int16Array(JOINTS.length).fill(-1);
    /** index d'os -> articulation (-1 si l'os n'est pas piloté) */
    this._boneJoint = new Int16Array(kit.boneCount).fill(-1);
    this._offset = JOINTS.map(() => new THREE.Quaternion());
    JOINTS.forEach((j, ji) => {
      const bi = kit.bone(RETARGET[j]);
      if (bi < 0) return;
      this._jointBone[ji] = bi;
      this._boneJoint[bi] = ji;
      // rotation du squelette exprimée dans l'espace de notre rig (modèle tourné de 180°)
      const boneQ = MODEL_ROT.clone().multiply(kit.restGlobalQuat[bi]);
      this._offset[ji].copy(this._ours[ji]).invert().multiply(boneQ);
    });
    // rig procédural : bassin à 1.0 × taille
    this._hipScale = kit.restOrigin(kit.hips).y / Math.max(0.01, 1.0 * data.height);
  }

  /** Rotations globales de nos articulations pour une pose dense (degrés, YXZ). */
  _ourGlobals(pose) {
    for (let ji = 0; ji < JOINTS.length; ji++) {
      const b = (ji + 1) * 3; // +1 : la clé 'pos' occupe l'index 0
      this._euler.set(pose[b] * DEG, pose[b + 1] * DEG, pose[b + 2] * DEG, 'YXZ');
      const q = this._ours[ji].setFromEuler(this._euler);
      const p = JOINT_PARENT[ji];
      if (p >= 0) q.premultiply(this._ours[p]);
    }
  }

  // ---------------------------------------------------------------- mise à jour
  /**
   * @param {string} anim animation logique
   * @param {number} frame frame logique (fractionnaire)
   * @param {number[]|null} marks [startup, active, fin] du coup
   * @param {Float64Array} pose pose procédurale échantillonnée (AnimLib.sample)
   * @param {number} dt secondes écoulées depuis la dernière image
   * @param {number} nowMs horloge (ms) pour le léger souffle en garde
   */
  update(anim, frame, marks, pose, dt, nowMs) {
    const kit = this.kit;
    const n = kit.boneCount;
    if (anim !== this._curAnim) {
      this._curAnim = anim;
      for (let i = 0; i < n; i++) this._snap[i].copy(this._cur[i]);
      this._snapHips.copy(this._curHips);
      this._blend = 0;
    }
    const info = CLIPS[anim];
    const sampler = info ? kit.sampler(info.clip) : null;
    if (sampler) {
      this._clipPose(info, sampler, frame, marks, nowMs);
    } else {
      this._retargetPose(pose);
      const p = KEY_INDEX.pos * 3;
      // décalage du bassin : espace rig -> espace squelette (modèle tourné de 180°)
      // -> repère local de l'os parent (l'os « root » du modèle est couché)
      this._targetHips.set(-pose[p], pose[p + 1], -pose[p + 2])
        .multiplyScalar(this._hipScale).applyQuaternion(this._hipsParentInv);
    }
    this._blend = Math.min(1, this._blend + dt / BLEND_TIME);
    const b = this._blend;
    const w = b * b * (3 - 2 * b);
    const bones = this.bones;
    for (let i = 0; i < n; i++) {
      const q = this._cur[i];
      if (w < 1) q.copy(this._snap[i]).slerp(this._target[i], w);
      else q.copy(this._target[i]);
      bones[i].quaternion.copy(q);
    }
    if (w < 1) this._curHips.copy(this._snapHips).lerp(this._targetHips, w);
    else this._curHips.copy(this._targetHips);
    bones[kit.hips].position.copy(kit.restPos[kit.hips]).add(this._curHips);
  }

  _clipTime(info, frame, marks, length) {
    const t0 = (info.from ?? 0) * length;
    const t1 = (info.to ?? 1) * length;
    switch (info.mode) {
      case 'attack': {
        const contact = this.kit.contactTime(info.clip);
        if (!marks || (!marks[0] && !marks[1] && !marks[2])) return Math.min(Math.max(frame / 60, 0), length);
        if (frame <= marks[0]) return (frame / Math.max(1, marks[0])) * contact;
        const after = contact + 0.06;
        if (frame <= marks[1]) return lerp(contact, after, (frame - marks[0]) / Math.max(1, marks[1] - marks[0]));
        return lerp(after, length, (frame - marks[1]) / Math.max(1, marks[2] - marks[1]));
      }
      case 'fit':
        return lerp(t0, t1, Math.min(Math.max(frame / (info.frames ?? 20), 0), 1));
      case 'loop': {
        const sp = (info.speed ?? 1) * (info.clip === WALK_CLIP ? this.walkCadence : 1);
        return fposmod((frame / 60) * sp, length);
      }
      case 'hold':
        return Math.min((frame / 60) * (info.speed ?? 1), length);
      case 'hold_end':
        return length;
    }
    return 0;
  }

  /**
   * Pose d'un clip. Reproduit la séquence Godot : le squelette part de la pose de
   * l'image précédente, le clip du haut du corps (s'il y en a un) puis le clip
   * principal y écrivent leurs pistes ; un os sans piste garde donc sa valeur.
   */
  _clipPose(info, sampler, frame, marks, nowMs) {
    const n = this.kit.boneCount;
    const target = this._target;
    const upper = info.upper ? this.kit.sampler(info.upper) : null;
    const t = this._clipTime(info, frame, marks, sampler.duration);
    for (let i = 0; i < n; i++) {
      const q = target[i].copy(this._cur[i]);
      if (upper) {
        upper.rotation(i, upper.duration, q);
        if (this._isUpper[i]) continue;
      }
      sampler.rotation(i, t, q);
    }
    sampler.hips(t, this._targetHips).sub(this.kit.restPos[this.kit.hips]);
    // léger souffle en garde (dans le repère local du parent du bassin, comme Godot)
    if (info.mode === 'hold_end') this._targetHips.y += Math.sin(nowMs * 0.004) * 0.012;
  }

  _retargetPose(pose) {
    const kit = this.kit;
    this._ourGlobals(pose);
    const g = this._g;
    const out = this._target;
    const order = kit.order;
    for (let k = 0; k < order.length; k++) {
      const i = order[k];
      const p = kit.parent[i];
      const j = this._boneJoint[i];
      if (j >= 0) {
        // rotation globale voulue (espace squelette)
        g[i].copy(INV_MODEL_ROT).multiply(this._ours[j]).multiply(this._offset[j]);
        if (p < 0) out[i].copy(g[i]);
        else out[i].copy(g[p]).invert().multiply(g[i]).normalize();
      } else {
        out[i].copy(kit.restQuat[i]);
        if (p < 0) g[i].copy(out[i]);
        else g[i].copy(g[p]).multiply(out[i]);
      }
    }
  }
}

/**
 * Prépare au chargement tout ce que les combattants calculaient à la première utilisation
 * (CORRECTION n°3) : échantillonneurs de tous les clips, instant d'impact des frappes et
 * géométries du corps. La version de départ le faisait en plein combat (jusqu'à 5 créations
 * dans la même image au premier coup de poing).
 * @param {import('./kit.js').CharacterKit} kit
 */
export function prewarmKit(kit) {
  for (const id in CLIPS) {
    const info = CLIPS[id];
    if (!kit.sampler(info.clip)) continue;
    if (info.upper) kit.sampler(info.upper);
    if (info.mode === 'attack') kit.contactTime(info.clip);
  }
  kit.bodyGeometries(false);
  kit.bodyGeometries(true);
}
