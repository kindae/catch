// Ciel de nuit en dégradé. Port du ProceduralSkyMaterial de Godot 4 tel que configuré
// dans kinshasa_ring.gd (pas de soleil) : dégradé horizon -> zénith (sky_curve 0,15) et
// sol -> nadir (ground_curve 0,02), puis éventuel voile de brouillard (fog_sky_affect).
// Dessiné sur une grande sphère vue de l'intérieur, APRÈS les objets opaques
// (renderOrder 1, test de profondeur) : seuls les pixels réellement visibles sont calculés.
import { ShaderMaterial, BackSide } from 'three';
import { srgbColor } from './common.js';

const VERT = /* glsl */`
varying vec3 vDir;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vDir = wp.xyz - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FRAG = /* glsl */`
#define PI 3.14159265359
uniform vec3 skyTop;
uniform vec3 skyHorizon;
uniform vec3 groundBottom;
uniform vec3 groundHorizon;
uniform float skyCurve;
uniform float groundCurve;
uniform vec3 fogCol;
uniform float fogSkyAffect;
varying vec3 vDir;
void main() {
  vec3 eyedir = normalize(vDir);
  float vAngle = acos(clamp(eyedir.y, -1.0, 1.0));
  float c = 1.0 - vAngle / (PI * 0.5);
  vec3 sky = mix(skyHorizon, skyTop, clamp(1.0 - pow(1.0 - c, 1.0 / skyCurve), 0.0, 1.0));
  c = (vAngle - PI * 0.5) / (PI * 0.5);
  vec3 ground = mix(groundHorizon, groundBottom, clamp(1.0 - pow(1.0 - c, 1.0 / groundCurve), 0.0, 1.0));
  vec3 col = mix(ground, sky, step(0.0, eyedir.y));
  col = mix(col, fogCol, fogSkyAffect);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * @param {{top:number[], horizon:number[], groundBottom:number[], groundHorizon:number[],
 *          skyCurve?:number, groundCurve?:number, fogColor?:number[]|null, fogSkyAffect?:number}} o
 *   couleurs Godot (sRGB)
 */
export function createSkyMaterial(o) {
  return new ShaderMaterial({
    name: 'procedural_sky',
    uniforms: {
      skyTop: { value: srgbColor(o.top) },
      skyHorizon: { value: srgbColor(o.horizon) },
      groundBottom: { value: srgbColor(o.groundBottom) },
      groundHorizon: { value: srgbColor(o.groundHorizon) },
      skyCurve: { value: o.skyCurve ?? 0.15 },
      groundCurve: { value: o.groundCurve ?? 0.02 },
      fogCol: { value: srgbColor(o.fogColor || [0, 0, 0]) },
      fogSkyAffect: { value: o.fogColor ? (o.fogSkyAffect ?? 0.3) : 0.0 },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: BackSide,
    depthWrite: false,
    fog: false,
  });
}
