// Spectateurs instanciés : animation partagée calculée dans le vertex shader
// (sautillements, bras levés, balancement) — aucun squelette, coût GPU minime.
// Port de shaders/crowd.gdshader (diffuse_lambert, specular_disabled -> MeshLambertMaterial).
// Couleur = couleur de sommet (corps) x couleur d'instance (t-shirt), comme COLOR.rgb * v_col.
import { MeshLambertMaterial } from 'three';
import { patchMaterial, shaderTime } from './common.js';

const VERTEX_PARS = /* glsl */`
uniform float uTime;
uniform float excitement;
`;

// `transformed` est la position dans le repère du maillage, AVANT la transformation
// d'instance : même repère que VERTEX dans le vertex() de Godot.
const VERTEX_BEGIN = /* glsl */`
{
  float id = float(gl_InstanceID);
  float phase = fract(sin(id * 12.9898) * 43758.5453) * 6.2831;
  float speed = 4.0 + fract(id * 0.37) * 4.0;
  float hop = max(0.0, sin(uTime * speed + phase)) * (0.03 + excitement * 0.12);
  // les sommets hauts (bras, y > 1.25) se lèvent quand la foule s'excite
  float arm = smoothstep(1.2, 1.6, transformed.y) * excitement;
  transformed.y += hop + arm * 0.25 * (0.5 + 0.5 * sin(uTime * speed * 1.3 + phase));
  transformed.x += sin(uTime * 2.0 + phase) * 0.02 * transformed.y;
}
`;

/** @returns {MeshLambertMaterial} userData.uniforms.excitement.value dans 0..1 */
export function createCrowdMaterial(excitement = 0.3) {
  const m = new MeshLambertMaterial({ vertexColors: true });
  m.name = 'crowd';
  return patchMaterial(m, 'catch243.crowd', {
    uniforms: { uTime: shaderTime, excitement: { value: excitement } },
    vertexPars: VERTEX_PARS,
    vertexBegin: VERTEX_BEGIN,
  });
}
