// Tissu imprimé type wax (motifs originaux procéduraux). Port de shaders/cloth.gdshader.
// Matériau standard (éclairage, ombres, skinning conservés) dont l'albédo est remplacé
// par le motif ; `flash` ajoute une émission blanche (flash d'impact).
// Utilisé par le tablier du ring et par les costumes des combattants.
import { MeshStandardMaterial } from 'three';
import { patchMaterial, srgbColor } from './common.js';

const PARS = /* glsl */`
uniform vec3 clothA;
uniform vec3 clothB;
uniform vec3 clothC;
uniform int clothPattern;
uniform float clothScale;
uniform float clothFlash;

vec3 clothAlbedo(vec2 uv) {
  vec2 p = uv * vec2(clothScale * 2.0, clothScale);
  vec2 c = fract(p) - 0.5;
  vec3 col = clothA;
  if (clothPattern == 0) {
    // « yeux » concentriques
    float r = length(c);
    float ring = step(0.5, fract(r * 6.0));
    col = mix(clothA, clothB, ring * step(r, 0.42));
    col = mix(col, clothC, step(r, 0.08));
  } else if (clothPattern == 1) {
    // losanges
    float d = abs(c.x) + abs(c.y);
    col = mix(clothA, clothB, step(0.5, fract(d * 4.0)));
  } else if (clothPattern == 2) {
    // zigzag doré
    float z = abs(fract(p.x) - 0.5);
    col = mix(clothA, clothC, step(abs(fract(p.y + z) - 0.5), 0.12));
  }
  return col;
}
`;

/**
 * @param {{colA?:number[], colB?:number[], colC?:number[], pattern?:number, scale?:number,
 *          shine?:number, flash?:number}} [opts] couleurs Godot (sRGB, [r,g,b])
 * @returns {MeshStandardMaterial} uniformes modifiables dans material.userData.uniforms
 *   (clothA, clothB, clothC, clothPattern, clothScale, clothFlash)
 */
export function createClothMaterial(opts = {}) {
  const shine = opts.shine ?? 0.25;
  const m = new MeshStandardMaterial({ roughness: 1.0 - shine, metalness: 0.0 });
  m.name = 'cloth';
  return patchMaterial(m, 'catch243.cloth', {
    useUv: true,
    uniforms: {
      clothA: { value: srgbColor(opts.colA || [0.8, 0.07, 0.09]) },
      clothB: { value: srgbColor(opts.colB || [0.97, 0.84, 0.1]) },
      clothC: { value: srgbColor(opts.colC || [0.05, 0.05, 0.08]) },
      clothPattern: { value: opts.pattern ?? 0 },
      clothScale: { value: opts.scale ?? 6.0 },
      clothFlash: { value: opts.flash ?? 0.0 },
    },
    fragmentPars: PARS,
    diffuse: 'diffuseColor.rgb = clothAlbedo(vUv);',
    emissive: 'totalEmissiveRadiance += vec3(clothFlash) * 0.8;',
  });
}
