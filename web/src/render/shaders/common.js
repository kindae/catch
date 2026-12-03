// Outils partagés par les shaders du rendu : temps global, conversions de couleurs,
// et greffe de code GLSL dans les matériaux standards de Three.js (onBeforeCompile),
// pour garder éclairage, ombres, brouillard et skinning tout en remplaçant l'albédo.
import { Color, SRGBColorSpace } from 'three';

/**
 * Équivalent de TIME dans les shaders Godot : secondes depuis le démarrage, boucle à 3600 s.
 * Un seul objet uniforme partagé par tous les matériaux qui l'utilisent (foule, effets).
 * Avancé par le rendu (renderer.js) à chaque image.
 */
export const shaderTime = { value: 0 };

/**
 * Couleur Godot (valeurs sRGB, comme un albedo_color ou un uniforme `source_color`)
 * convertie dans l'espace linéaire de travail de Three.js.
 * Accepte [r,g,b], {r,g,b} ou une THREE.Color (déjà linéaire : copiée telle quelle).
 * @param {number[]|{r:number,g:number,b:number}|Color} c
 * @param {number} [energy] multiplicateur appliqué AVANT conversion (comme _unshaded de Godot)
 * @param {Color} [out]
 */
export function srgbColor(c, energy = 1, out = new Color()) {
  if (c && c.isColor) return out.copy(c).multiplyScalar(energy);
  const r = Array.isArray(c) ? c[0] : c.r;
  const g = Array.isArray(c) ? c[1] : c.g;
  const b = Array.isArray(c) ? c[2] : c.b;
  return out.setRGB(r * energy, g * energy, b * energy, SRGBColorSpace);
}

/**
 * Couleur « brute » : valeurs utilisées telles quelles (couleurs de sommets, données
 * d'instance, couleurs de particules dans Godot ne sont pas converties).
 */
export function rawColor(c, scale = 1, out = new Color()) {
  if (c && c.isColor) return out.copy(c).multiplyScalar(scale);
  const r = Array.isArray(c) ? c[0] : c.r;
  const g = Array.isArray(c) ? c[1] : c.g;
  const b = Array.isArray(c) ? c[2] : c.b;
  return out.setRGB(r * scale, g * scale, b * scale);
}

/**
 * Greffe du GLSL dans un matériau Three.js standard (Standard, Lambert, Basic…).
 * @param {import('three').Material} material
 * @param {string} key clé de cache du programme (UNIQUE par variante de code !)
 * @param {{uniforms?:object, vertexPars?:string, vertexBegin?:string,
 *          fragmentPars?:string, diffuse?:string, emissive?:string, useUv?:boolean}} patch
 *   - diffuse : code exécuté après <map_fragment> (modifier diffuseColor)
 *   - emissive : code exécuté après <emissivemap_fragment> (modifier totalEmissiveRadiance)
 *   - vertexBegin : code exécuté après <begin_vertex> (modifier `transformed`, repère local)
 */
export function patchMaterial(material, key, patch) {
  const uniforms = patch.uniforms || {};
  material.userData.uniforms = uniforms;
  if (patch.useUv) material.defines = { ...(material.defines || {}), USE_UV: '' };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    let vs = shader.vertexShader;
    let fs = shader.fragmentShader;
    if (patch.vertexPars) vs = vs.replace('#include <common>', `#include <common>\n${patch.vertexPars}`);
    if (patch.vertexBegin) vs = vs.replace('#include <begin_vertex>', `#include <begin_vertex>\n${patch.vertexBegin}`);
    if (patch.fragmentPars) fs = fs.replace('#include <common>', `#include <common>\n${patch.fragmentPars}`);
    if (patch.diffuse) fs = fs.replace('#include <map_fragment>', `#include <map_fragment>\n${patch.diffuse}`);
    if (patch.emissive) fs = fs.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${patch.emissive}`);
    shader.vertexShader = vs;
    shader.fragmentShader = fs;
  };
  // Sans clé explicite, Three.js utilise le texte de onBeforeCompile (identique pour toutes
  // les greffes faites ici) et réutiliserait le mauvais programme.
  material.customProgramCacheKey = () => key;
  return material;
}

/**
 * Remplace les UV d'un plan horizontal Three.js (PlaneGeometry tourné de -90° autour de X)
 * par la convention du PlaneMesh/QuadMesh « FACE_Y » de Godot : u croît avec +X, v avec +Z.
 */
export function toGodotPlaneUv(geometry) {
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
  uv.needsUpdate = true;
  return geometry;
}

/**
 * Remplace les UV d'une BoxGeometry (1 segment par face) par la disposition 3 x 2 de la
 * BoxMesh de Godot : face avant / droite / arrière en haut, gauche / dessus / dessous en bas.
 * Les motifs procéduraux (tissu wax du tablier) ont ainsi les mêmes proportions que dans Godot.
 */
export function toGodotBoxUv(geometry) {
  // ordre des faces de BoxGeometry : +x, -x, +y, -y, +z, -z (4 sommets chacune)
  const cells = [
    [1 / 3, 0],    // +x : droite
    [0, 0.5],      // -x : gauche
    [1 / 3, 0.5],  // +y : dessus
    [2 / 3, 0.5],  // -y : dessous
    [0, 0],        // +z : avant
    [2 / 3, 0],    // -z : arrière
  ];
  const uv = geometry.attributes.uv;
  const perFace = uv.count / 6;
  for (let f = 0; f < 6; f++) {
    const [cu, cv] = cells[f];
    for (let k = 0; k < perFace; k++) {
      const i = f * perFace + k;
      uv.setXY(i, cu + uv.getX(i) / 3, cv + (1 - uv.getY(i)) * 0.5);
    }
  }
  uv.needsUpdate = true;
  return geometry;
}

/**
 * Remplace les UV d'une CylinderGeometry (1 segment en hauteur) par ceux de la CylinderMesh
 * de Godot 4 : u autour de l'axe, v de 0 (haut) à 0,5 (bas) sur le flanc.
 */
export function toGodotCylinderUv(geometry) {
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, (1 - uv.getY(i)) * 0.5);
  uv.needsUpdate = true;
  return geometry;
}
