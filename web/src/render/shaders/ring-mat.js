// Tapis du ring : couleurs du drapeau (bleu ciel, diagonale rouge bordée de jaune, étoile),
// bordure blanche et usure. Port de shaders/ring_mat.gdshader.
// Matériau standard (éclairage, ombres, brouillard) dont seul l'albédo est remplacé.
// Les UV suivent la convention Godot (voir toGodotPlaneUv).
import { MeshStandardMaterial } from 'three';
import { patchMaterial, srgbColor } from './common.js';

const PARS = /* glsl */`
uniform vec3 ringBlue;
uniform vec3 ringRed;
uniform vec3 ringYellow;
uniform float ringWear;

// étoile à 5 branches (distance signée)
float sdStar5(vec2 p, float r, float rf) {
  const vec2 k1 = vec2(0.809016994375, -0.587785252292);
  const vec2 k2 = vec2(-0.809016994375, -0.587785252292);
  p.x = abs(p.x);
  p -= 2.0 * max(dot(k1, p), 0.0) * k1;
  p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x);
  p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}

vec3 ringAlbedo(vec2 uv) {
  vec3 col = ringBlue;
  float d = (uv.x - (1.0 - uv.y));
  col = mix(col, ringYellow, step(abs(d), 0.11));
  col = mix(col, ringRed, step(abs(d), 0.075));
  vec2 sp = (uv - vec2(0.2, 0.2)) * vec2(1.0, -1.0);
  col = mix(col, ringYellow, 1.0 - smoothstep(0.0, 0.004, sdStar5(sp, 0.09, 0.45)));
  // bordure
  float edge = min(min(uv.x, uv.y), min(1.0 - uv.x, 1.0 - uv.y));
  col = mix(col, vec3(0.95), step(edge, 0.012));
  // usure et traces sur la toile
  float n = fract(sin(dot(floor(uv * 180.0), vec2(12.9898, 78.233))) * 43758.5453);
  float center = 1.0 - smoothstep(0.0, 0.5, length(uv - 0.5));
  col *= 1.0 - ringWear * (n * 0.25 + center * 0.25);
  return col;
}
`;

/**
 * @param {{blue?:number[], red?:number[], yellow?:number[], wear?:number}} [opts] couleurs Godot (sRGB)
 */
export function createRingMaterial(opts = {}) {
  const m = new MeshStandardMaterial({ roughness: 0.85, metalness: 0.0 });
  m.name = 'ring_mat';
  return patchMaterial(m, 'catch243.ring_mat', {
    useUv: true,
    uniforms: {
      ringBlue: { value: srgbColor(opts.blue || [0.0, 0.42, 0.85]) },
      ringRed: { value: srgbColor(opts.red || [0.78, 0.05, 0.08]) },
      ringYellow: { value: srgbColor(opts.yellow || [0.97, 0.82, 0.1]) },
      ringWear: { value: opts.wear ?? 0.25 },
    },
    fragmentPars: PARS,
    diffuse: 'diffuseColor.rgb = ringAlbedo(vUv);',
  });
}
