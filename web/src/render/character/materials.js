// Matériaux des combattants : MeshStandardMaterial + onBeforeCompile pour garder le
// skinning, les ombres et l'éclairage de Three.js tout en reproduisant les shaders Godot :
//  - corps : shaders/skin_body.gdshader (costume par régions, peintures, glow, flash) ;
//  - tissu : shaders/cloth.gdshader (wax procédural, pour l'épaulière) ;
//  - liseré (« rim ») de Godot (RIM / RIM_TINT), ajouté par lumière directe.
// Une seule fonction onBeforeCompile par type de matériau : tous les combattants
// partagent donc le même programme GPU (seules les valeurs des uniformes diffèrent).
import * as THREE from 'three';

/**
 * Couleur Godot (composantes sRGB 0..1, tableau [r,g,b] ou objet {r,g,b}) -> THREE.Color
 * dans l'espace de travail linéaire (équivalent de l'indication `source_color`).
 */
export function srgb(c, out = new THREE.Color()) {
  if (c == null) return out.setRGB(0, 0, 0);
  if (c.isColor) return out.copy(c);
  if (Array.isArray(c)) return out.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
  return out.setRGB(c.r, c.g, c.b, THREE.SRGBColorSpace);
}

/**
 * Couleur Godot gardée telle quelle (composantes sRGB, SANS conversion) : pour les
 * shaders qui font leurs calculs de couleur en sRGB, comme le rendu Godot
 * « Compatibility » (SHADER_IS_SRGB) qui a produit les captures de référence ; l'albédo
 * et l'émission sont convertis en linéaire à la fin (voir CB_SRGB_TO_LINEAR).
 */
export function raw(c, out = new THREE.Color()) {
  if (c == null) return out.setRGB(0, 0, 0);
  if (Array.isArray(c)) return out.setRGB(c[0], c[1], c[2]);
  return out.setRGB(c.r, c.g, c.b);
}

/** Conversion sRGB -> linéaire de Godot (valable aussi au-delà de 1). */
export const CB_SRGB_TO_LINEAR = /* glsl */`
vec3 cbSrgbToLinear( vec3 c ) {
	return mix( pow( max( c + vec3( 0.055 ), 0.0 ) * ( 1.0 / 1.055 ), vec3( 2.4 ) ), c * ( 1.0 / 12.92 ), vec3( lessThan( c, vec3( 0.04045 ) ) ) );
}
`;

// --------------------------------------------------------------------------- liseré
// Port du terme RIM de Godot (scene_forward_lights_inc.glsl) :
//   rim_light = pow(max(1e-4, 1 - NdotV), max(0, (1 - roughness) * 16))
//   diffuse  += rim_light * rim * mix(1, albedo, rim_tint) * couleur_lumière
// puis multiplié par l'albédo (× (1 - métal)). Godot n'atténue pas le liseré des lumières
// directionnelles et l'atténue pour les lumières ponctuelles / projecteurs.
const RIM_PARS = /* glsl */`
uniform float cbRim;
uniform float cbRimTint;
`;
const RIM_CHUNK = /* glsl */`
{
	float cbNdotV = max( dot( normal, geometryViewDir ), 1e-4 );
	float cbRimL = pow( max( 1e-4, 1.0 - cbNdotV ), max( 0.0, ( 1.0 - roughnessFactor ) * 16.0 ) );
	vec3 cbLights = vec3( 0.0 );
	#if NUM_DIR_LIGHTS > 0
		for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) cbLights += directionalLights[ i ].color;
	#endif
	#if NUM_POINT_LIGHTS > 0
		IncidentLight cbPl;
		for ( int i = 0; i < NUM_POINT_LIGHTS; i ++ ) {
			getPointLightInfo( pointLights[ i ], geometryPosition, cbPl );
			cbLights += cbPl.color;
		}
	#endif
	#if NUM_SPOT_LIGHTS > 0
		IncidentLight cbSl;
		for ( int i = 0; i < NUM_SPOT_LIGHTS; i ++ ) {
			getSpotLightInfo( spotLights[ i ], geometryPosition, cbSl );
			cbLights += cbSl.color;
		}
	#endif
	reflectedLight.directDiffuse += cbRimL * cbRim * mix( vec3( 1.0 ), diffuseColor.rgb, cbRimTint ) * cbLights * material.diffuseContribution;
}
`;

function injectRim(shader) {
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\n' + RIM_PARS)
    .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + RIM_CHUNK);
}

function replaceOrWarn(src, a, b) {
  if (!src.includes(a)) console.warn(`Shader : motif introuvable « ${a.slice(0, 40)} »`);
  return src.replace(a, b);
}

/** Matériau standard avec liseré (équivalent de _std() de fighter_rig.gd). */
function patchRim(shader) {
  Object.assign(shader.uniforms, this.userData.cbUniforms);
  injectRim(shader);
}

/**
 * Matériau standard Godot (StandardMaterial3D) avec liseré optionnel.
 * @param {{color:number[], roughness?:number, metalness?:number, rim?:number, rimTint?:number}} o
 */
export function createStdMaterial(o) {
  const m = new THREE.MeshStandardMaterial({
    color: srgb(o.color),
    roughness: o.roughness ?? 1.0,
    metalness: o.metalness ?? 0.0,
  });
  if (o.rim) {
    m.userData.cbUniforms = { cbRim: { value: o.rim }, cbRimTint: { value: o.rimTint ?? 0.5 } };
    m.onBeforeCompile = patchRim;
    m.customProgramCacheKey = () => 'catch243-rim';
  }
  return m;
}

// --------------------------------------------------------------------------- corps
const BODY_VERTEX_PARS = /* glsl */`
attribute float aRegion;
attribute vec2 aRest;
varying float vRegion;
varying vec2 vRest;
`;

// Les couleurs sont en sRGB : tous les calculs du shader Godot se font dans cet espace.
const BODY_FRAGMENT_PARS = /* glsl */`
uniform vec3 cbSkin;
uniform vec3 cbPaint;
uniform int cbPaintPattern;
uniform vec3 cbTrunksA;
uniform vec3 cbTrunksB;
uniform int cbTrunksPattern;
uniform vec3 cbBoots;
uniform vec3 cbAccent;
uniform vec3 cbMaskA;
uniform vec3 cbMaskB;
uniform float cbFlash;
uniform vec3 cbGlowColor;
uniform float cbGlow;
varying float vRegion;
varying vec2 vRest;
${CB_SRGB_TO_LINEAR}
// motifs wax (identiques à skin_body.gdshader)
vec3 cbWax( vec2 p, vec3 a, vec3 b, int pat ) {
	vec2 c = fract( p ) - 0.5;
	if ( pat == 0 ) {
		float r = length( c );
		return mix( a, b, step( 0.5, fract( r * 6.0 ) ) * step( r, 0.42 ) );
	} else if ( pat == 1 ) {
		return mix( a, b, step( 0.5, fract( ( abs( c.x ) + abs( c.y ) ) * 4.0 ) ) );
	}
	float z = abs( fract( p.x ) - 0.5 );
	return mix( a, vec3( 0.05 ), step( abs( fract( p.y + z ) - 0.5 ), 0.12 ) );
}

float cbPaintMask( vec2 r ) {
	float ax = abs( r.x );
	if ( cbPaintPattern == 1 ) {
		// deux fines bandes de kaolin sur le haut des bras + points sur la poitrine
		float b1 = 1.0 - smoothstep( 0.004, 0.008, abs( ax - 0.33 ) );
		float b2 = 1.0 - smoothstep( 0.004, 0.008, abs( ax - 0.36 ) );
		float arm = max( b1, b2 ) * step( 1.3, r.y );
		vec2 d = vec2( fract( r.x * 22.0 ) - 0.5, ( r.y - 1.36 ) * 22.0 );
		float dots = ( 1.0 - smoothstep( 0.12, 0.2, length( d ) ) ) * step( ax, 0.12 ) * step( 0.0, 0.5 );
		return max( arm, dots );
	} else if ( cbPaintPattern == 2 ) {
		// éclair en zigzag le long des bras
		float z = abs( fract( ax * 12.0 ) - 0.5 ) * 0.05;
		return step( 0.24, ax ) * step( ax, 0.6 ) * ( 1.0 - smoothstep( 0.004, 0.009, abs( r.y - 1.44 - z + 0.012 ) ) );
	}
	return 0.0;
}
`;

const BODY_COLOR = /* glsl */`
	vec3 cbCol = cbSkin;
	float cbRough = 0.5;
	float cbSpec = 0.42;
	float cbPm = 0.0;
	if ( vRegion < 0.12 ) {
		cbPm = cbPaintMask( vRest );
		cbCol = mix( cbCol, cbPaint, cbPm * 0.9 );
		cbCol += sin( vRest.x * 90.0 ) * sin( vRest.y * 70.0 ) * 0.012;
	} else if ( vRegion < 0.37 ) {
		cbCol = cbWax( vRest * vec2( 14.0, 14.0 ), cbTrunksA, cbTrunksB, cbTrunksPattern );
		cbRough = 0.75; cbSpec = 0.3;
	} else if ( vRegion < 0.62 ) {
		cbCol = cbBoots;
		cbRough = 0.35; cbSpec = 0.6;
	} else if ( vRegion < 0.87 ) {
		cbCol = cbAccent;
		cbRough = 0.6;
	} else {
		cbCol = cbWax( vRest * vec2( 30.0, 30.0 ), cbMaskA, cbMaskB, 2 );
		cbRough = 0.45;
	}
	diffuseColor.rgb = cbSrgbToLinear( cbCol );
`;

function patchBody(shader) {
  Object.assign(shader.uniforms, this.userData.cbUniforms);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\n' + BODY_VERTEX_PARS)
    .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvRegion = aRegion;\n\tvRest = aRest;');
  let f = shader.fragmentShader
    .replace('#include <common>', '#include <common>\n' + BODY_FRAGMENT_PARS)
    .replace('#include <color_fragment>', '#include <color_fragment>\n' + BODY_COLOR)
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\troughnessFactor = cbRough;')
    .replace('#include <emissivemap_fragment>',
      // émission en linéaire (rendu Godot « Mobile ») : glow_color est une source_color
      // (convertie), le flash une valeur brute ; en sRGB, les rayures (× 2,5) brûlaient
      '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += vec3( cbFlash ) * 0.9 + cbSrgbToLinear( cbGlowColor ) * cbGlow * ( cbPm * 2.5 + 0.08 );');
  // SPECULAR de Godot : F0 = 0.16 × specular² (au lieu du 0.04 fixe de Three.js)
  f = f.replace('#include <lights_physical_fragment>', replaceOrWarn(THREE.ShaderChunk.lights_physical_fragment,
    'material.specularColor = vec3( 0.04 );', 'material.specularColor = vec3( 0.16 * cbSpec * cbSpec );'));
  shader.fragmentShader = f;
  injectRim(shader);
}

/**
 * Matériau du corps skinné (port de skin_body.gdshader). Régions du costume lues dans
 * l'attribut aRegion, motifs calculés sur aRest (position au repos).
 * @param {object} data FighterData
 * @param {object} costume tenue ({trunks, trunks2, boots, accent, pattern})
 */
export function createBodyMaterial(data, costume) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0 });
  const u = {
    cbSkin: { value: raw(data.skinColor ?? [0.36, 0.22, 0.14]) },
    cbPaint: { value: raw(data.paintColor ?? [0.95, 0.92, 0.85]) },
    cbPaintPattern: { value: data.paintPattern ?? 0 },
    cbTrunksA: { value: raw(costume.trunks ?? [1, 0, 0]) },
    cbTrunksB: { value: raw(costume.trunks2 ?? [1, 1, 0]) },
    cbTrunksPattern: { value: costume.pattern ?? 0 },
    cbBoots: { value: raw(costume.boots ?? [0.1, 0.1, 0.1]) },
    cbAccent: { value: raw(costume.accent ?? [1, 1, 0]) },
    cbMaskA: { value: raw(costume.trunks ?? [0, 0, 1]) },
    cbMaskB: { value: raw(costume.trunks2 ?? [1, 1, 0]) },
    cbFlash: { value: 0 },
    cbGlowColor: { value: raw(data.auraColor ?? [1, 0.6, 0.1]) },
    cbGlow: { value: 0 },
    cbRim: { value: 0.35 },
    cbRimTint: { value: 0.5 },
  };
  m.userData.cbUniforms = u;
  m.onBeforeCompile = patchBody;
  m.customProgramCacheKey = () => 'catch243-body';
  return m;
}

// --------------------------------------------------------------------------- tissu wax
const CLOTH_VERTEX_PARS = /* glsl */`
varying vec2 vCbUv;
`;
const CLOTH_FRAGMENT_PARS = /* glsl */`
uniform vec3 cbColA;
uniform vec3 cbColB;
uniform vec3 cbColC;
uniform int cbPattern;
uniform float cbScale;
uniform float cbFlash;
varying vec2 vCbUv;
${CB_SRGB_TO_LINEAR}`;
const CLOTH_COLOR = /* glsl */`
	{
		vec2 p = vCbUv * vec2( cbScale * 2.0, cbScale );
		vec2 c = fract( p ) - 0.5;
		vec3 col = cbColA;
		if ( cbPattern == 0 ) {
			// « yeux » concentriques
			float r = length( c );
			float ring = step( 0.5, fract( r * 6.0 ) );
			col = mix( cbColA, cbColB, ring * step( r, 0.42 ) );
			col = mix( col, cbColC, step( r, 0.08 ) );
		} else if ( cbPattern == 1 ) {
			// losanges
			float d = abs( c.x ) + abs( c.y );
			col = mix( cbColA, cbColB, step( 0.5, fract( d * 4.0 ) ) );
		} else if ( cbPattern == 2 ) {
			// zigzag doré
			float z = abs( fract( p.x ) - 0.5 );
			col = mix( cbColA, cbColC, step( abs( fract( p.y + z ) - 0.5 ), 0.12 ) );
		}
		diffuseColor.rgb = cbSrgbToLinear( col );
	}
`;

function patchCloth(shader) {
  Object.assign(shader.uniforms, this.userData.cbUniforms);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\n' + CLOTH_VERTEX_PARS)
    .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvCbUv = uv;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\n' + CLOTH_FRAGMENT_PARS)
    .replace('#include <color_fragment>', '#include <color_fragment>\n' + CLOTH_COLOR)
    .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += cbSrgbToLinear( vec3( cbFlash ) * 0.8 );');
}

/**
 * Tissu imprimé wax (port de cloth.gdshader) : motif sur les UV du maillage.
 * @param {{colA:number[], colB:number[], colC?:number[], pattern?:number, scale?:number, shine?:number}} o
 */
export function createClothMaterial(o) {
  const m = new THREE.MeshStandardMaterial({ roughness: 1 - (o.shine ?? 0.25), metalness: 0 });
  m.userData.cbUniforms = {
    cbColA: { value: raw(o.colA ?? [0.8, 0.07, 0.09]) },
    cbColB: { value: raw(o.colB ?? [0.97, 0.84, 0.1]) },
    cbColC: { value: raw(o.colC ?? [0.05, 0.05, 0.08]) },
    cbPattern: { value: o.pattern ?? 0 },
    cbScale: { value: o.scale ?? 6.0 },
    cbFlash: { value: 0 },
  };
  m.onBeforeCompile = patchCloth;
  m.customProgramCacheKey = () => 'catch243-cloth';
  return m;
}
