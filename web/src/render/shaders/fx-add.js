// Effets énergétiques additifs (ondes de choc, orbes, flashs, cônes de projecteurs).
// Port de shaders/fx_add.gdshader : blend_add, unshaded, depth_draw_never, cull_disabled.
// Le mode (0 = anneau, 1 = sphère fresnel, 2 = cône lumineux) est une constante de
// compilation : un programme par mode, aucun branchement à l'exécution.
import { ShaderMaterial, AdditiveBlending, DoubleSide } from 'three';
import { shaderTime, srgbColor } from './common.js';

export const FxMode = Object.freeze({ RING: 0, SPHERE: 1, CONE: 2 });

const VERT = /* glsl */`
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewV;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormalV = normalize(normalMatrix * normal);
  vViewV = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG = /* glsl */`
uniform vec3 color;
uniform float alpha;
uniform float uTime;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewV;
void main() {
  float a = 1.0;
#if FX_MODE == 0
  float r = length(vUv - 0.5) * 2.0;
  a = smoothstep(0.55, 0.85, r) * (1.0 - smoothstep(0.85, 1.0, r));
  a *= 0.7 + 0.3 * sin(atan(vUv.y - 0.5, vUv.x - 0.5) * 12.0 + uTime * 20.0);
#elif FX_MODE == 1
  // comme Godot : la normale est retournée pour les faces arrière
  vec3 n = normalize(vNormalV) * (gl_FrontFacing ? 1.0 : -1.0);
  a = 0.08 + pow(1.0 - clamp(dot(n, normalize(vViewV)), 0.0, 1.0), 2.0) * 0.9;
#else
  a = (1.0 - vUv.y) * 0.35 * (1.0 - abs(vUv.x - 0.5) * 1.6);
#endif
  gl_FragColor = vec4(color * 1.8, clamp(a * alpha, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * @param {number} mode FxMode
 * @param {number[]} [color] couleur Godot (sRGB)
 * @param {number} [alpha]
 */
export function createFxMaterial(mode, color = [1.0, 0.6, 0.1], alpha = 1.0) {
  const m = new ShaderMaterial({
    name: `fx_add_${mode}`,
    defines: { FX_MODE: mode },
    uniforms: {
      color: { value: srgbColor(color) },
      alpha: { value: alpha },
      uTime: shaderTime,
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    blending: AdditiveBlending,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    fog: false,
  });
  return m;
}
