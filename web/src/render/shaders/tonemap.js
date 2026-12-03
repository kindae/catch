// Rendu « à la Godot » : mappage tonal ACES de Godot 4 (avec point blanc) suivi de
// l'étalonnage luminosité/contraste/saturation (Environment.adjustment_*), et brouillard
// exponentiel de Godot. Installés une fois dans les morceaux de shaders de Three.js :
//  - CustomToneMapping : appelé par TOUS les matériaux quand on dessine directement à
//    l'écran, ou une seule fois par pixel par l'OutputPass quand le post-traitement est actif.
//    L'étalonnage est donc appliqué à tous les profils, comme dans Godot, sans passe en plus.
//  - FogExp2 : Godot calcule 1 - exp(-distance x densité) (et non le carré de Three.js).
import { ShaderChunk } from 'three';

const STUB = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
const ORIGINAL_TONEMAP = ShaderChunk.tonemapping_pars_fragment;
let installedKey = '';

const f = (v) => {
  const s = String(+v);
  return s.includes('.') || s.includes('e') ? s : `${s}.0`;
};

/**
 * @param {{white:number, brightness:number, contrast:number, saturation:number}} env
 */
function godotToneMapGlsl(env) {
  return /* glsl */`
// Godot 4 tonemap_aces (BakingLab, MJP) : biais d'exposition 1,8 et normalisation par le blanc.
vec3 g243Aces(vec3 color, float white) {
  const float exposureBias = 1.8;
  const float A = 0.0245786;
  const float B = 0.000090537;
  const float C = 0.983729;
  const float D = 0.432951;
  const float E = 0.238081;
  const mat3 rgbToRrt = mat3(
    vec3(0.59719 * exposureBias, 0.35458 * exposureBias, 0.04823 * exposureBias),
    vec3(0.07600 * exposureBias, 0.90834 * exposureBias, 0.01566 * exposureBias),
    vec3(0.02840 * exposureBias, 0.13383 * exposureBias, 0.83777 * exposureBias));
  const mat3 odtToRgb = mat3(
    vec3(1.60475, -0.53108, -0.07367),
    vec3(-0.10208, 1.10813, -0.00605),
    vec3(-0.00327, -0.07276, 1.07602));
  color *= rgbToRrt;
  vec3 tonemapped = (color * (color + A) - B) / (color * (C * color + D) + E);
  tonemapped *= odtToRgb;
  white *= exposureBias;
  float whiteTonemapped = (white * (white + A) - B) / (white * (C * white + D) + E);
  return tonemapped / whiteTonemapped;
}

vec3 CustomToneMapping( vec3 color ) {
  color = g243Aces(max(color * toneMappingExposure, vec3(0.0)), ${f(env.white)});
  // Godot applique l'étalonnage APRÈS la conversion sRGB : on y passe, on étalonne,
  // puis on revient en linéaire car Three.js convertit ensuite vers l'écran.
  color = clamp(color, 0.0, 1.0);
  vec3 s = mix(1.055 * pow(color, vec3(1.0 / 2.4)) - 0.055, 12.92 * color, vec3(lessThan(color, vec3(0.0031308))));
  s = s * ${f(env.brightness)};
  s = mix(vec3(0.5), s, ${f(env.contrast)});
  s = mix(vec3(dot(vec3(1.0), s) * 0.33333), s, ${f(env.saturation)});
  s = clamp(s, 0.0, 1.0);
  return mix(pow((s + 0.055) / 1.055, vec3(2.4)), s / 12.92, vec3(lessThan(s, vec3(0.04045))));
}
`;
}

/**
 * Installe le mappage tonal et le brouillard de Godot (idempotent). À appeler avant la
 * première compilation de matériau. Changer `env` plus tard impose de recompiler les
 * matériaux (material.needsUpdate) : il n'y a qu'une arène, ce n'est pas le cas en jeu.
 */
export function installGodotLook(env) {
  const key = `${env.white}|${env.brightness}|${env.contrast}|${env.saturation}`;
  if (key === installedKey) return;
  if (!ORIGINAL_TONEMAP.includes(STUB)) throw new Error('tonemapping_pars_fragment inattendu (version de three ?)');
  ShaderChunk.tonemapping_pars_fragment = ORIGINAL_TONEMAP.replace(STUB, godotToneMapGlsl(env));
  // brouillard de Godot : distance (et non profondeur) et exponentielle simple
  ShaderChunk.fog_vertex = ShaderChunk.fog_vertex.replace('vFogDepth = - mvPosition.z;', 'vFogDepth = length( mvPosition.xyz );');
  ShaderChunk.fog_fragment = ShaderChunk.fog_fragment.replace(
    'float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );',
    'float fogFactor = 1.0 - exp( - fogDensity * vFogDepth );');
  installedKey = key;
}
