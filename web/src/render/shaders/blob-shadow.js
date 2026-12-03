// Ombre de contact peu coûteuse sous les combattants. Port de shaders/blob_shadow.gdshader
// (unshaded, depth_draw_never, cull_disabled) : disque noir au bord adouci.
import { ShaderMaterial, DoubleSide } from 'three';

const VERT = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAG = /* glsl */`
uniform float strength;
varying vec2 vUv;
void main() {
  float d = length(vUv - 0.5) * 2.0;
  gl_FragColor = vec4(0.0, 0.0, 0.0, (1.0 - smoothstep(0.2, 1.0, d)) * strength);
}
`;

/** À poser sur un plan horizontal (QuadMesh 1,1 x 1,1 à y = 0,012 dans fighter_rig.gd). */
export function createBlobShadowMaterial(strength = 0.6) {
  return new ShaderMaterial({
    name: 'blob_shadow',
    uniforms: { strength: { value: strength } },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    fog: false,
  });
}
