// Particules en panneaux face caméra (équivalent de BILLBOARD_PARTICLES de Godot),
// instanciées : un seul appel de dessin pour tout un lot de particules.
// Attributs par instance : iCenter (position monde), iColor (couleur x rampe, alpha),
// iSize (taille du quad x échelle de la particule, en mètres).
// Couleur finale = texture x couleur de particule (vertex_color_use_as_albedo).
import { ShaderMaterial, AdditiveBlending, NormalBlending } from 'three';

const VERT = /* glsl */`
attribute vec3 iCenter;
attribute vec4 iColor;
attribute vec2 iSize;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vUv = uv;
  vColor = iColor;
  vec4 mv = viewMatrix * vec4(iCenter, 1.0);
  mv.xy += position.xy * iSize;
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG = /* glsl */`
uniform sampler2D map;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vec4 t = texture2D(map, vUv);
  gl_FragColor = vec4(vColor.rgb * t.rgb, vColor.a * t.a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * @param {import('three').Texture} map
 * @param {boolean} additive mélange additif (BLEND_MODE_ADD) sinon mélange alpha classique
 */
export function createParticleMaterial(map, additive) {
  return new ShaderMaterial({
    name: additive ? 'particles_add' : 'particles_mix',
    uniforms: { map: { value: map } },
    vertexShader: VERT,
    fragmentShader: FRAG,
    blending: additive ? AdditiveBlending : NormalBlending,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
}
