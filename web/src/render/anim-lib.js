// Bibliothèque d'animations procédurales par poses clés (port de scripts/visual/anim_lib.gd).
// Module PUR (aucune dépendance à Three.js ni au DOM) : la logique l'utilise aussi
// (Fighter teste l'existence d'une animation) et il tourne dans Node pour les tests.
//
// Chaque animation : { keys: [[frame, pose], ...], loop, marks, length }.
// Une pose = objet articulation -> [x, y, z] (degrés, ordre d'Euler 'YXZ' comme Godot)
// + 'pos' (décalage du bassin). « marks » = [fin du startup, fin de la phase active, fin]
// (ou null) permet de recaler l'animation sur la frame data réelle du coup : rendu et
// hitbox restent synchrones.
//
// Conventions (combattant tourné vers -Z) :
//  X+ : bras/jambes vers l'avant, buste/tête vers l'arrière ; genou X- = flexion
//  Z  : abduction (droite +Z, gauche -Z) ; Y+ : rotation vers la gauche.
//
// Échantillonnage : sample() écrit la pose dans un tableau dense Float64Array de
// POSE_SIZE valeurs (POSE_KEYS.length × 3), sans allocation si on lui fournit `out`.
// Une articulation absente de la pose vaut (0, 0, 0), exactement comme
// `pose.get(j, Vector3.ZERO)` côté Godot.

/** Articulations du squelette procédural (même ordre que Godot). */
export const JOINTS = ['pelvis', 'spine', 'chest', 'neck', 'head',
  'sh_l', 'el_l', 'hd_l', 'sh_r', 'el_r', 'hd_r',
  'hip_l', 'kn_l', 'ft_l', 'hip_r', 'kn_r', 'ft_r'];

/** Clés d'une pose échantillonnée : 'pos' (bassin, index 0) puis les articulations. */
export const POSE_KEYS = ['pos', ...JOINTS];
/** Index de chaque clé dans une pose dense (valeurs à KEY_INDEX[k] * 3 .. + 2). */
export const KEY_INDEX = Object.freeze(Object.fromEntries(POSE_KEYS.map((k, i) => [k, i])));
const NK = POSE_KEYS.length;
/** Taille d'une pose dense (nombre de flottants). */
export const POSE_SIZE = NK * 3;

/** Tension de la spline cardinale (vitesse continue d'une clé à l'autre). */
export const TENSION = 0.4;

const lib = new Map();

function V(x, y = 0, z = 0) { return [x, y, z]; }

/** Copie d'une pose avec surcharges (équivalent de P() côté Godot). */
function P(base, o) { return { ...base, ...o }; }

/** Compile une pose objet en valeurs denses + masque de présence. */
function compilePose(pose) {
  const vals = new Float64Array(POSE_SIZE);
  const mask = new Uint8Array(NK);
  for (const k in pose) {
    const i = KEY_INDEX[k];
    if (i === undefined) throw new Error(`AnimLib : articulation inconnue « ${k} »`);
    const v = pose[k];
    vals[i * 3] = v[0]; vals[i * 3 + 1] = v[1]; vals[i * 3 + 2] = v[2];
    mask[i] = 1;
  }
  return { vals, mask };
}

function add(id, keys, loop = false, marks = null) {
  const n = keys.length;
  const frames = new Float64Array(n);
  const vals = new Array(n);
  const masks = new Array(n);
  for (let i = 0; i < n; i++) {
    frames[i] = keys[i][0];
    const c = compilePose(keys[i][1]);
    vals[i] = c.vals;
    masks[i] = c.mask;
  }
  lib.set(id, {
    id, keys, loop,
    marks: marks && (marks[0] || marks[1] || marks[2]) ? marks : null,
    length: Math.trunc(keys[n - 1][0]),
    // données compilées pour l'échantillonnage rapide
    frames, vals, masks,
  });
}

function ensure() { if (lib.size === 0) build(); }

/** Animation `id` (repli sur 'idle' si elle n'existe pas, comme Godot). */
export function get(id) {
  ensure();
  return lib.get(id) ?? lib.get('idle');
}

/** Vrai si l'animation existe. */
export function hasAnim(id) {
  ensure();
  return lib.has(id);
}

/** Identifiants de toutes les animations. */
export function ids() {
  ensure();
  return [...lib.keys()];
}

function fposmod(x, y) {
  const v = x % y;
  return v < 0 ? v + y : v;
}

/**
 * Échantillonne une pose. Interpolation par spline cardinale (vitesse continue d'une
 * clé à l'autre : mouvement fluide, sans arrêt « robotique » sur chaque clé), avec
 * départ et arrivée amortis sur la première et la dernière clé.
 * @param {string} id
 * @param {number} frame frame (peut être fractionnaire)
 * @param {Float64Array} [out] pose dense réutilisée (POSE_SIZE valeurs)
 * @returns {Float64Array} out
 */
export function sample(id, frame, out = new Float64Array(POSE_SIZE)) {
  const a = get(id);
  const frames = a.frames;
  const n = frames.length;
  const length = Math.max(1, a.length);
  const loop = a.loop;
  const f = loop ? fposmod(frame, length) : Math.min(Math.max(frame, 0), length);
  let i = 0;
  while (i < n - 1 && frames[i + 1] <= f) i++;
  out.fill(0);
  if (i >= n - 1) {
    const last = a.vals[n - 1];
    const m = a.masks[n - 1];
    for (let k = 0; k < NK; k++) {
      if (!m[k]) continue;
      out[k * 3] = last[k * 3]; out[k * 3 + 1] = last[k * 3 + 1]; out[k * 3 + 2] = last[k * 3 + 2];
    }
    return out;
  }
  const f0 = frames[i];
  const f1 = frames[i + 1];
  let t = f1 <= f0 ? 0 : (f - f0) / (f1 - f0);
  const i0 = i > 0 ? i - 1 : (loop && n > 2 ? n - 2 : i);
  const i3 = i + 2 < n ? i + 2 : (loop && n > 2 ? 1 : i + 1);
  const p0 = a.vals[i0], m0 = a.masks[i0];
  const p1 = a.vals[i], m1 = a.masks[i];
  const p2 = a.vals[i + 1], m2 = a.masks[i + 1];
  const p3 = a.vals[i3], m3 = a.masks[i3];
  // amorti en début / fin d'animation non bouclée
  if (!loop && (i === 0 || i === n - 2)) t = t * t * (3 - 2 * t) * 0.5 + t * 0.5;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  const kk = 1 - TENSION;
  for (let k = 0; k < NK; k++) {
    const b = k * 3;
    if (m1[k]) {
      for (let c = 0; c < 3; c++) {
        // valeurs absentes : on reprend la voisine (comme pose.get(key, défaut) côté Godot)
        const v1 = p1[b + c];
        const v2 = m2[k] ? p2[b + c] : v1;
        const v0 = m0[k] ? p0[b + c] : v1;
        const v3 = m3[k] ? p3[b + c] : v2;
        const tan1 = (v2 - v0) * 0.5 * kk;
        const tan2 = (v3 - v1) * 0.5 * kk;
        out[b + c] = v1 * h00 + tan1 * h10 + v2 * h01 + tan2 * h11;
      }
    } else if (m2[k]) {
      out[b] = p2[b] * t; out[b + 1] = p2[b + 1] * t; out[b + 2] = p2[b + 2] * t;
    }
  }
  return out;
}

/** Lit la valeur d'une clé dans une pose dense (pour les tests et le débogage). */
export function poseValue(pose, key) {
  const i = KEY_INDEX[key] * 3;
  return [pose[i], pose[i + 1], pose[i + 2]];
}

/** Interface regroupée (même nommage que le reste du portage). */
export const AnimLib = { get, hasAnim, has: hasAnim, sample, ids, poseValue, JOINTS, POSE_KEYS, KEY_INDEX, POSE_SIZE };

// =====================================================================================
// Données : poses clés (valeurs identiques à anim_lib.gd)
// =====================================================================================
function build() {
  // ---------------------------------------------------------- garde
  const G = {
    pos: V(0, -0.06, 0), pelvis: V(0, -22), spine: V(-6, -5), chest: V(-4, -6),
    neck: V(0, 10), head: V(6, 20),
    sh_l: V(58, -12, -12), el_l: V(100), hd_l: V(0),
    sh_r: V(42, 18, 18), el_r: V(128), hd_r: V(0),
    hip_l: V(22, 0, -5), kn_l: V(-26), ft_l: V(6),
    hip_r: V(-16, 0, 8), kn_r: V(-22), ft_r: V(14),
  };
  const G2 = P(G, {pos: V(0, -0.08, 0), chest: V(-2, -6), sh_l: V(60, -12, -14), sh_r: V(44, 18, 20)});
  add('idle', [[0, G], [30, G2], [60, G]], true);
  const STAND = {pos: V(0, 0, 0), pelvis: V(0), spine: V(0), chest: V(2), head: V(0),
    sh_l: V(4, 0, -8), el_l: V(12), sh_r: V(4, 0, 8), el_r: V(12),
    hip_l: V(0, 0, -3), kn_l: V(-3), ft_l: V(0), hip_r: V(0, 0, 3), kn_r: V(-3), ft_r: V(0)};
  add('stand', [[0, STAND], [60, P(STAND, {chest: V(4)})], [120, STAND]], true);

  // ---------------------------------------------------------- déplacements
  const WA = P(G, {hip_l: V(34, 0, -5), kn_l: V(-12), hip_r: V(-24, 0, 8), kn_r: V(-30), pos: V(0, -0.07, 0)});
  const WB = P(G, {hip_l: V(8, 0, -5), kn_l: V(-40), hip_r: V(18, 0, 8), kn_r: V(-48), pos: V(0, -0.04, 0)});
  const WC = P(G, {hip_l: V(-14, 0, -5), kn_l: V(-30), hip_r: V(30, 0, 8), kn_r: V(-14), pos: V(0, -0.07, 0)});
  const WD = P(G, {hip_l: V(18, 0, -5), kn_l: V(-50), hip_r: V(6, 0, 8), kn_r: V(-36), pos: V(0, -0.04, 0)});
  add('walk_f', [[0, WA], [8, WB], [16, WC], [24, WD], [32, WA]], true);
  add('walk_b', [[0, WC], [9, WB], [18, WA], [27, WD], [36, WC]], true);
  const SA = P(G, {hip_l: V(20, 0, -18), hip_r: V(-14, 0, 4), kn_l: V(-20), pos: V(0, -0.07, 0)});
  const SB = P(G, {hip_l: V(20, 0, -2), hip_r: V(-14, 0, 18), kn_r: V(-36), pos: V(0, -0.04, 0)});
  add('side', [[0, SA], [14, SB], [28, SA]], true);

  // ---------------------------------------------------------- saut
  const CROUCH = P(G, {pos: V(0, -0.22, 0), hip_l: V(55, 0, -6), kn_l: V(-80), hip_r: V(35, 0, 8), kn_r: V(-75), spine: V(-15, -5), ft_l: V(-10), ft_r: V(-5)});
  const TUCK = P(G, {pos: V(0, 0.1, 0), hip_l: V(75, 0, -8), kn_l: V(-110), hip_r: V(60, 0, 8), kn_r: V(-115), spine: V(-10, -5), sh_l: V(30, 0, -40), sh_r: V(30, 0, 40)});
  const EXT = P(G, {pos: V(0, 0.05, 0), hip_l: V(10, 0, -5), kn_l: V(-10), hip_r: V(-5, 0, 6), kn_r: V(-15), ft_l: V(-30), ft_r: V(-30)});
  add('jump', [[0, CROUCH], [5, EXT], [14, TUCK], [30, TUCK], [40, EXT]]);
  add('land', [[0, CROUCH], [8, G]]);

  // ---------------------------------------------------------- défense / réactions
  const BLOCK = P(G, {spine: V(-12, -10), head: V(-8, 25), sh_l: V(82, -20, -6), el_l: V(138), sh_r: V(80, 25, 8), el_r: V(140), pos: V(0, -0.1, 0)});
  add('block', [[0, BLOCK], [40, P(BLOCK, {pos: V(0, -0.11, 0)})], [80, BLOCK]], true);
  add('blockstun', [[0, BLOCK], [3, P(BLOCK, {spine: V(4, -10), pos: V(0, -0.14, 0)})], [12, BLOCK]]);
  const HIT_HI = P(G, {spine: V(14, 6), chest: V(10, 10), head: V(28, -20, 10), sh_l: V(30, 0, -45), el_l: V(40), sh_r: V(25, 0, 50), el_r: V(50)});
  const HIT_HI2 = P(HIT_HI, {head: V(24, 30, -12), spine: V(12, -16)});
  const HIT_MID = P(G, {spine: V(-28, 0), chest: V(-12), head: V(-10), sh_l: V(40, 0, -20), el_l: V(70), sh_r: V(40, 0, 20), el_r: V(70), pos: V(0, -0.14, 0)});
  add('hit_high', [[0, G], [3, HIT_HI], [12, HIT_HI], [22, G]]);
  add('hit_high2', [[0, G], [3, HIT_HI2], [12, HIT_HI2], [22, G]]);
  add('hit_mid', [[0, G], [3, HIT_MID], [14, HIT_MID], [24, G]]);
  const STAG = P(G, {spine: V(8, 10, 8), head: V(15, 0, 12), sh_l: V(10, 0, -25), el_l: V(30), sh_r: V(15, 0, 30), el_r: V(25), pos: V(0, -0.1, 0)});
  add('stagger', [[0, STAG], [20, P(STAG, {spine: V(8, -10, -8), head: V(15, 0, -12)})], [40, STAG]], true);

  const FLY = P(G, {pelvis: V(55), spine: V(15), head: V(25), pos: V(0, 0, 0), sh_l: V(60, 0, -80), el_l: V(20), sh_r: V(70, 0, 80), el_r: V(30), hip_l: V(50, 0, -10), kn_l: V(-40), hip_r: V(30, 0, 10), kn_r: V(-60)});
  add('knock_fly', [[0, HIT_HI], [8, FLY], [30, P(FLY, {pelvis: V(80)})]]);
  const LYING = {pos: V(0, -0.86, 0), pelvis: V(90), spine: V(0), chest: V(0), neck: V(0), head: V(-12),
    sh_l: V(10, 0, -70), el_l: V(30), sh_r: V(20, 0, 75), el_r: V(20),
    hip_l: V(5, 0, -10), kn_l: V(-10), ft_l: V(20), hip_r: V(15, 0, 8), kn_r: V(-30), ft_r: V(20)};
  const LYING2 = P(LYING, {head: V(-20, 15), sh_r: V(30, 0, 60), kn_r: V(-40)});
  add('lying', [[0, LYING], [50, LYING2], [100, LYING]], true);
  add('knock_land', [[0, P(LYING, {pos: V(0, -0.7, 0), pelvis: V(80)})], [6, LYING], [14, LYING2]]);
  const SIT = {pos: V(0, -0.72, 0), pelvis: V(35), spine: V(-35), chest: V(-10), head: V(-5),
    sh_l: V(-30, 0, -20), el_l: V(10), sh_r: V(-30, 0, 20), el_r: V(10),
    hip_l: V(50, 0, -10), kn_l: V(-60), hip_r: V(80, 0, 10), kn_r: V(-120)};
  const KNEEL = P(G, {pos: V(0, -0.4, 0), pelvis: V(0), spine: V(-20), hip_l: V(85, 0, -8), kn_l: V(-90), hip_r: V(-5, 0, 8), kn_r: V(-110), ft_r: V(-40)});
  add('getup', [[0, LYING], [8, SIT], [16, KNEEL], [26, G]]);
  add('ko_fall', [[0, HIT_HI], [12, P(HIT_HI, {pos: V(0, -0.3, 0), kn_l: V(-70), kn_r: V(-70), hip_l: V(40), hip_r: V(40), pelvis: V(20)})], [26, P(SIT, {pelvis: V(60)})], [40, LYING]]);
  const DEFEAT = P(KNEEL, {spine: V(-35), head: V(-35), sh_l: V(10, 0, -10), el_l: V(20), sh_r: V(30, 0, 10), el_r: V(60)});
  add('defeat', [[0, LYING], [10, SIT], [24, DEFEAT], [120, P(DEFEAT, {head: V(-25)})], [240, DEFEAT]], false);

  // ---------------------------------------------------------- esquives
  const DODGE = P(G, {pos: V(0, -0.2, 0), spine: V(-18, -5, 18), head: V(0, 20, -10), hip_l: V(40, 0, -20), kn_l: V(-60), hip_r: V(20, 0, 15), kn_r: V(-60)});
  add('dodge', [[0, G], [4, DODGE], [14, DODGE], [22, G]], false, [4, 14, 22]);
  const DODGE_B = P(G, {pos: V(0, -0.12, 0), spine: V(18, -5), head: V(15, 20), hip_l: V(5, 0, -5), kn_l: V(-30), hip_r: V(-30, 0, 8), kn_r: V(-40)});
  add('dodge_back', [[0, G], [4, DODGE_B], [14, DODGE_B], [22, G]], false, [4, 14, 22]);

  // ---------------------------------------------------------- frappes
  const JAB = P(G, {pelvis: V(0, -32), spine: V(-6, -8), sh_l: V(88, -6, -4), el_l: V(4), head: V(4, 34)});
  add('jab', [[0, G], [4, P(G, {sh_l: V(70, -10, -8), el_l: V(60)})], [6, JAB], [8, JAB], [19, G]], false, [6, 8, 19]);
  const CROSS = P(G, {pelvis: V(0, 12), spine: V(-10, 10), chest: V(-4, 6), head: V(4, -12), sh_r: V(90, 10, 2), el_r: V(4), sh_l: V(70, -20, -10), el_l: V(130), hip_r: V(-24, 0, 8), ft_r: V(30)});
  add('cross', [[0, G], [5, P(G, {pelvis: V(0, -30), sh_r: V(50, 15, 25), el_r: V(110)})], [8, CROSS], [11, CROSS], [25, G]], false, [8, 11, 25]);
  const UPC_DIP = P(G, {pos: V(0, -0.18, 0), spine: V(-18, -15), sh_r: V(15, 10, 20), el_r: V(115), kn_l: V(-50), kn_r: V(-45)});
  const UPC = P(G, {pos: V(0, 0.0, 0), pelvis: V(0, 15), spine: V(8, 12), chest: V(6, 6), head: V(14, -10), sh_r: V(128, 20, 8), el_r: V(75), kn_l: V(-8), kn_r: V(-10), ft_r: V(-20)});
  add('uppercut', [[0, G], [8, UPC_DIP], [11, UPC], [14, UPC], [36, G]], false, [11, 14, 36]);
  const KM_CH = P(G, {hip_r: V(85, 0, 12), kn_r: V(-105), spine: V(6, -10), pos: V(0, -0.02, 0), kn_l: V(-14)});
  const KM = P(G, {hip_r: V(88, 10, 14), kn_r: V(-6), ft_r: V(-35), spine: V(18, -12), pelvis: V(0, -5), kn_l: V(-10), pos: V(0, -0.02, 0)});
  add('kick_mid', [[0, G], [6, KM_CH], [10, KM], [13, KM], [29, G]], false, [10, 13, 29]);
  const KH_CH = P(G, {pelvis: V(0, -45), hip_l: V(100, 0, -25), kn_l: V(-115), spine: V(10, -10, 8), kn_r: V(-12), hip_r: V(-5, 0, 8)});
  const KH = P(G, {pelvis: V(0, -60), hip_l: V(125, -10, -40), kn_l: V(-6), ft_l: V(-30), spine: V(28, -12, 18), head: V(-10, 40), kn_r: V(-8), hip_r: V(-5, 0, 10), sh_l: V(40, 0, -50), el_l: V(60)});
  add('kick_high', [[0, G], [8, KH_CH], [13, KH], [16, KH], [36, G]], false, [13, 16, 36]);
  const HAM_UP = P(G, {pos: V(0, 0.02, 0), spine: V(16, 0), chest: V(8), pelvis: V(0), head: V(12, 0), sh_l: V(172, 0, -6), el_l: V(35), sh_r: V(172, 0, 6), el_r: V(35)});
  const HAM = P(G, {pos: V(0, -0.2, 0), pelvis: V(0), spine: V(-34, 0), chest: V(-10), head: V(-5, 0), sh_l: V(78, 8, -2), el_l: V(12), sh_r: V(78, -8, 2), el_r: V(12), hip_l: V(45, 0, -8), kn_l: V(-65), hip_r: V(-10, 0, 8), kn_r: V(-40)});
  add('heavy', [[0, G], [10, HAM_UP], [16, HAM], [20, HAM], [42, G]], false, [16, 20, 42]);
  const SPIN1 = P(G, {pelvis: V(0, -150), spine: V(0, -20), head: V(0, 60), hip_r: V(30, 0, 30), kn_r: V(-90)});
  const SPIN2 = P(G, {pelvis: V(0, -320), spine: V(15, -15, 15), hip_r: V(95, 0, 45), kn_r: V(-4), ft_r: V(-30), sh_l: V(20, 0, -60), sh_r: V(20, 0, 70), el_r: V(30), kn_l: V(-10)});
  add('spin_kick', [[0, G], [8, SPIN1], [14, SPIN2], [18, SPIN2], [38, P(G, {pelvis: V(0, -382)})]], false, [14, 18, 38]);
  const AK = P(G, {pelvis: V(-35), spine: V(10), head: V(-15), hip_l: V(70, 0, -8), kn_l: V(-10), hip_r: V(75, 0, 8), kn_r: V(-5), ft_l: V(-40), ft_r: V(-40), sh_l: V(-30, 0, -50), sh_r: V(-30, 0, 50)});
  add('air_kick', [[0, TUCK], [5, AK], [45, AK], [55, CROUCH]], false, [5, 45, 55]);
  const AE = P(TUCK, {spine: V(-25, 20), sh_r: V(100, 20, 55), el_r: V(150), head: V(-10, -10)});
  add('air_elbow', [[0, TUCK], [6, AE], [46, AE], [56, CROUCH]], false, [6, 46, 56]);

  // ---------------------------------------------------------- prises
  const REACH = P(G, {pelvis: V(0, 0), spine: V(-18, 0), head: V(0, 0), sh_l: V(85, 10, -16), el_l: V(25), sh_r: V(85, -10, 16), el_r: V(25), pos: V(0, -0.08, 0)});
  add('grab_try', [[0, G], [7, REACH], [10, REACH], [30, G]], false, [7, 10, 30]);
  const CLINCH = P(REACH, {spine: V(-28, 0), sh_l: V(72, 20, -28), el_l: V(70), sh_r: V(72, -20, 28), el_r: V(70), pos: V(0, -0.16, 0), hip_l: V(40, 0, -10), kn_l: V(-55), hip_r: V(5, 0, 10), kn_r: V(-40)});
  const LIFT = P(STAND, {spine: V(12, 0), chest: V(6), head: V(15), sh_l: V(175, 0, -22), el_l: V(28), sh_r: V(175, 0, 22), el_r: V(28), hip_l: V(10, 0, -12), hip_r: V(-5, 0, 12), pos: V(0, 0.02, 0)});
  const SLAM = P(G, {pelvis: V(0), spine: V(-45, 0), chest: V(-10), head: V(-15), sh_l: V(60, 0, -15), el_l: V(20), sh_r: V(60, 0, 15), el_r: V(20), pos: V(0, -0.34, 0), hip_l: V(60, 0, -12), kn_l: V(-85), hip_r: V(20, 0, 12), kn_r: V(-90)});
  add('slam_atk', [[0, CLINCH], [10, CLINCH], [26, LIFT], [44, LIFT], [53, SLAM], [62, SLAM], [72, G]]);
  const DEF_BENT = P(HIT_MID, {pos: V(0, -0.1, 0), sh_l: V(70, 0, -40), sh_r: V(70, 0, 40)});
  const LIFTED = P(LYING, {pos: V(0, 1.25, 0), pelvis: V(90, 0, 90), sh_l: V(40, 0, -60), sh_r: V(40, 0, 60), kn_l: V(-20), kn_r: V(-35)});
  add('slam_def', [[0, DEF_BENT], [10, DEF_BENT], [26, LIFTED], [44, P(LIFTED, {pos: V(0, 1.3, 0)})], [53, LYING], [72, LYING2]]);
  const TOSS1 = P(CLINCH, {pelvis: V(0, 30), spine: V(-20, 20), sh_r: V(110, -30, 30), el_r: V(60)});
  const TOSS2 = P(G, {pelvis: V(0, 70), spine: V(-35, 30), head: V(-10, -30), sh_l: V(70, 0, -30), el_l: V(30), sh_r: V(50, -20, 40), el_r: V(20), pos: V(0, -0.2, 0), hip_l: V(45, 0, -15), kn_l: V(-60), hip_r: V(10, 0, 15), kn_r: V(-50)});
  add('throw_atk', [[0, CLINCH], [10, CLINCH], [22, TOSS1], [34, TOSS2], [46, TOSS2], [58, G]]);
  const AIR1 = P(FLY, {pelvis: V(200), pos: V(0, 1.2, 0)});
  add('throw_def', [[0, DEF_BENT], [10, DEF_BENT], [22, P(DEF_BENT, {pos: V(0, 0.35, 0), pelvis: V(40)})], [33, AIR1], [44, P(LYING, {pelvis: V(450)})], [58, LYING2]]);
  add('grabbed', [[0, DEF_BENT], [20, DEF_BENT]], true);

  // ---------------------------------------------------------- immobilisation
  const PIN = {pos: V(0, -0.62, 0), pelvis: V(-10), spine: V(-55), chest: V(-10), head: V(10), neck: V(0),
    sh_l: V(70, 0, -20), el_l: V(20), sh_r: V(70, 0, 20), el_r: V(20),
    hip_l: V(95, 0, -15), kn_l: V(-120), ft_l: V(-30), hip_r: V(60, 0, 20), kn_r: V(-110), ft_r: V(-40)};
  add('pin_atk', [[0, G], [10, PIN], [40, P(PIN, {spine: V(-58)})], [70, PIN]], true);
  add('pinned', [[0, LYING], [8, P(LYING, {sh_l: V(10, 0, -40), kn_l: V(-40)})], [16, LYING]], true);

  // ---------------------------------------------------------- mystique
  const CHARGE = P(G, {pos: V(0, -0.16, 0), pelvis: V(0, -10), spine: V(-12, -10), sh_l: V(-35, 0, -22), el_l: V(95), sh_r: V(-35, 0, 22), el_r: V(95), head: V(0, 10)});
  const PUSH = P(G, {pos: V(0, -0.12, 0), pelvis: V(0, 0), spine: V(-8, 0), head: V(0, 0), sh_l: V(86, 8, -8), el_l: V(5), sh_r: V(86, -8, 8), el_r: V(5), hd_l: V(70), hd_r: V(70)});
  add('cast_push', [[0, G], [9, CHARGE], [14, PUSH], [24, PUSH], [36, G]], false, [14, 24, 36]);
  const GROUND = P(SLAM, {sh_l: V(35, 0, -10), el_l: V(0), sh_r: V(35, 0, 10), el_r: V(0), spine: V(-55, 0), pos: V(0, -0.4, 0)});
  const RAISE = P(HAM_UP, {pos: V(0, 0.04, 0)});
  add('cast_ground', [[0, G], [10, RAISE], [16, GROUND], [26, GROUND], [40, G]], false, [16, 26, 40]);
  const GATHER = P(G, {pos: V(0, -0.28, 0), pelvis: V(0), spine: V(-30, 0), head: V(-30, 0), sh_l: V(75, -35, -10), el_l: V(120), sh_r: V(75, 35, 10), el_r: V(120), hip_l: V(50, 0, -15), kn_l: V(-80), hip_r: V(50, 0, 15), kn_r: V(-80)});
  const BURST = P(STAND, {pos: V(0, 0.02, 0), spine: V(18), chest: V(10), head: V(25), sh_l: V(30, 0, -130), el_l: V(10), sh_r: V(30, 0, 130), el_r: V(10), hip_l: V(0, 0, -14), hip_r: V(0, 0, 14)});
  add('transform', [[0, G], [16, GATHER], [36, GATHER], [42, BURST], [70, BURST], [80, G]]);
  const RUSH = P(G, {pos: V(0, -0.15, 0), pelvis: V(0, 0), spine: V(-35, 0), head: V(25, 0), sh_l: V(-45, 0, -25), el_l: V(40), sh_r: V(-45, 0, 25), el_r: V(40), hip_l: V(60, 0, -5), kn_l: V(-70), hip_r: V(-30, 0, 5), kn_r: V(-50)});
  const RUSH_HIT = P(RUSH, {sh_r: V(90, 0, 5), el_r: V(0), spine: V(-20, 15)});
  add('ult_rush', [[0, G], [16, RUSH], [30, RUSH_HIT], [40, RUSH_HIT], [74, G]], false, [16, 34, 74]);
  const JAB2 = P(JAB, {spine: V(-12, -8)});
  const LEAP = P(TUCK, {pos: V(0, 1.3, 0), sh_l: V(150, 0, -30), sh_r: V(150, 0, 30)});
  const OVER = P(HAM_UP, {pos: V(0, 1.75, 0), hip_l: V(70, 0, -8), kn_l: V(-100), hip_r: V(60, 0, 8), kn_r: V(-100)});
  const SMASH = P(GROUND, {pos: V(0, -0.36, 0)});
  add('ult_atk', [[0, RUSH_HIT], [8, JAB2], [14, CROSS], [22, P(JAB, {pelvis: V(0, -45)})], [30, CROSS], [40, UPC], [50, CROUCH], [60, LEAP], [80, OVER], [95, SMASH], [118, SMASH], [134, BURST], [150, BURST]]);
  const HANG = P(FLY, {pelvis: V(85), pos: V(0, 1.7, 0)});
  add('ult_def', [[0, HIT_HI], [8, HIT_HI2], [14, HIT_HI], [22, HIT_MID], [30, HIT_HI2], [40, P(FLY, {pos: V(0, 0.6, 0)})], [60, P(HANG, {pos: V(0, 1.6, 0)})], [80, HANG], [95, LYING], [150, LYING2]]);

  // ---------------------------------------------------------- entrées / victoires
  const FLEX = P(STAND, {chest: V(10), head: V(10), sh_l: V(0, 0, -92), el_l: V(0, 0, -95), sh_r: V(0, 0, 92), el_r: V(0, 0, 95), hip_l: V(0, 0, -10), hip_r: V(0, 0, 10)});
  const ROAR = P(FLEX, {head: V(30), chest: V(16)});
  const MUSC = P(STAND, {pos: V(0, -0.08, 0), spine: V(-15), chest: V(-8), head: V(-5), sh_l: V(30, 0, -40), el_l: V(105), sh_r: V(30, 0, 40), el_r: V(105), hip_l: V(0, 0, -14), hip_r: V(0, 0, 14), kn_l: V(-20), kn_r: V(-20)});
  add('intro_flex', [[0, STAND], [20, FLEX], [55, FLEX], [70, ROAR], [95, ROAR], [110, MUSC], [150, MUSC], [170, G]]);
  const D1 = P(STAND, {pelvis: V(0, 0, 10), spine: V(0, 0, -12), sh_l: V(40, 0, -110), el_l: V(40), sh_r: V(20, 0, 60), el_r: V(80), kn_l: V(-20)});
  const D2 = P(STAND, {pelvis: V(0, 0, -10), spine: V(0, 0, 12), sh_l: V(20, 0, -60), el_l: V(80), sh_r: V(40, 0, 110), el_r: V(40), kn_r: V(-20)});
  const POINT = P(STAND, {sh_r: V(95, 0, 6), el_r: V(0), head: V(0, 0), sh_l: V(0, 0, -35), el_l: V(0, 0, -100)});
  add('intro_dance', [[0, STAND], [15, D1], [30, D2], [45, D1], [60, D2], [75, D1], [100, POINT], [150, POINT], [170, G]]);
  const CROSSED = P(STAND, {head: V(12), chest: V(8), sh_l: V(70, -45, -10), el_l: V(110), sh_r: V(70, 45, 10), el_r: V(115)});
  const FIST_UP = P(STAND, {sh_r: V(178, 0, 12), el_r: V(12), head: V(20), chest: V(8)});
  add('victory_chief', [[0, G], [25, FIST_UP], [80, FIST_UP], [105, CROSSED], [240, P(CROSSED, {head: V(16)})]]);
  const SKY = P(STAND, {sh_r: V(170, 0, 20), el_r: V(0), head: V(28), sh_l: V(0, 0, -35), el_l: V(0, 0, -100), pelvis: V(0, 0, -5)});
  add('victory_sky', [[0, G], [12, CROUCH], [22, P(SKY, {pos: V(0, 0.15, 0)})], [32, SKY], [80, SKY], [100, D1], [120, D2], [140, D1], [160, SKY], [240, SKY]]);
  add('victory_arms', [[0, G], [25, P(STAND, {sh_l: V(170, 0, -25), sh_r: V(170, 0, 25), head: V(20)})], [240, P(STAND, {sh_l: V(165, 0, -30), sh_r: V(165, 0, 30), head: V(20)})]]);
}
