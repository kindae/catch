// Effets visuels d'un combattant (port de shaders/aura.gdshader, shaders/blob_shadow.gdshader
// et des particules d'aura CPUParticles3D de scripts/visual/fighter_rig.gd).
import * as THREE from 'three';
import { CB_SRGB_TO_LINEAR } from './materials.js';

/** Temps partagé des shaders d'aura (équivalent de TIME de Godot), en secondes. */
export const shaderTime = { value: 0 };

// --------------------------------------------------------------------------- coque d'aura
// Coque additive dessinée PAR-DESSUS le corps (next_pass de Godot) : mêmes sommets
// skinnés, gonflés le long de la normale, transparence en fonction de l'angle de vue.
const AURA_VERTEX = /* glsl */`
#include <common>
#include <skinning_pars_vertex>
uniform float uTime;
uniform float uGrow;
uniform float uSpeed;
varying vec3 vNormalV;
varying vec3 vViewV;
varying vec2 vUvA;
void main() {
	vUvA = uv;
	#include <beginnormal_vertex>
	#include <skinbase_vertex>
	#include <skinnormal_vertex>
	#include <begin_vertex>
	#include <skinning_vertex>
	float n = sin( transformed.y * 18.0 + uTime * uSpeed * 2.0 ) * 0.5 + 0.5;
	transformed += objectNormal * uGrow * ( 0.6 + 0.6 * n );
	vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );
	vViewV = -mvPosition.xyz;
	vNormalV = normalMatrix * objectNormal;
	gl_Position = projectionMatrix * mvPosition;
}
`;
const AURA_FRAGMENT = /* glsl */`
uniform vec3 uColor;
uniform float uIntensity;
uniform float uTime;
uniform float uSpeed;
varying vec3 vNormalV;
varying vec3 vViewV;
varying vec2 vUvA;
void main() {
	float f = pow( 1.0 - clamp( dot( normalize( vNormalV ), normalize( vViewV ) ), 0.0, 1.0 ), 2.2 );
	float flick = 0.75 + 0.25 * sin( uTime * uSpeed * 7.0 + vUvA.y * 20.0 );
	// couleur LINÉAIRE × 2,2 comme le rendu Godot « Mobile » (Vulkan, celui du jeu) où
	// source_color convertit d'abord aura_color en linéaire. Calculer en sRGB puis convertir
	// (rendu « Compatibility ») donnait ~2,5 x plus de rouge : silhouette orange uniforme.
	gl_FragColor = vec4( uColor * 2.2, clamp( f * uIntensity * flick, 0.0, 1.0 ) );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

/**
 * Matériau de la coque d'aura (un par combattant : couleur et intensité propres).
 * @param {THREE.Color} color couleur d'aura en composantes sRGB brutes (voir raw())
 */
export function createAuraMaterial(color) {
  return new THREE.ShaderMaterial({
    name: 'aura',
    uniforms: {
      uColor: { value: color.clone().convertSRGBToLinear() },
      uIntensity: { value: 0 },
      uGrow: { value: 0.025 },
      uSpeed: { value: 3.0 },
      uTime: shaderTime,
    },
    vertexShader: AURA_VERTEX,
    fragmentShader: AURA_FRAGMENT,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });
}

// --------------------------------------------------------------------------- ombre de contact
let blobGeom = null;
let blobMat = null;

/** Ombre de contact peu coûteuse (quad 1,1 × 1,1 m au sol), partagée par tous. */
export function createBlobShadow() {
  if (!blobGeom) {
    blobGeom = new THREE.PlaneGeometry(1.1, 1.1).rotateX(-Math.PI / 2);
    blobMat = new THREE.ShaderMaterial({
      name: 'ombre_contact',
      uniforms: { strength: { value: 0.6 } },
      vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`,
      fragmentShader: /* glsl */`
        uniform float strength;
        varying vec2 vUv;
        void main() {
          float d = length( vUv - 0.5 ) * 2.0;
          gl_FragColor = vec4( 0.0, 0.0, 0.0, ( 1.0 - smoothstep( 0.2, 1.0, d ) ) * strength );
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }
  const m = new THREE.Mesh(blobGeom, blobMat);
  m.name = 'ombre_contact';
  m.castShadow = false;
  m.receiveShadow = false;
  return m;
}

// --------------------------------------------------------------------------- particules d'aura
// Équivalent de CPUParticles3D (coordonnées monde, émission continue en boîte,
// gravité vers le haut, taille selon une courbe, rampe de couleur additive).
// Toutes les particules sont dessinées en UN appel (géométrie instanciée).
const PARTICLE_VERTEX = /* glsl */`
attribute vec3 iPos;
attribute float iSize;
attribute vec4 iColor;
varying vec2 vUvP;
varying vec4 vColor;
void main() {
	vUvP = uv;
	vColor = iColor;
	vec4 mv = viewMatrix * vec4( iPos, 1.0 );
	// billboard face caméra : quad de 0,12 × 0,2 m mis à l'échelle
	mv.xy += position.xy * vec2( 0.12, 0.2 ) * iSize;
	gl_Position = projectionMatrix * mv;
}
`;
const PARTICLE_FRAGMENT = /* glsl */`
varying vec2 vUvP;
varying vec4 vColor;
${CB_SRGB_TO_LINEAR}
void main() {
	// point doux (FxTextures.soft_dot) : alpha = (1 - d)²
	float d = length( vUvP - 0.5 ) * 2.0;
	float a = clamp( 1.0 - d, 0.0, 1.0 );
	a *= a;
	gl_FragColor = vec4( cbSrgbToLinear( vColor.rgb ), a * vColor.a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

const LIFETIME = 0.7;
const BOX = [0.28, 0.75, 0.2];
const SPREAD = (15 * Math.PI) / 180;
const GRAVITY_Y = 2.5;

/** Courbe d'échelle (0 → 0,2 ; 0,3 → 1 ; 1 → 0), linéaire par morceaux. */
function scaleCurve(t) {
  if (t < 0.3) return 0.2 + (t / 0.3) * 0.8;
  return 1 - (t - 0.3) / 0.7;
}

export class AuraParticles {
  /**
   * @param {number} amount nombre de particules (36 × qualité.particles)
   * @param {number[]} auraColor couleur d'aura Godot [r,g,b]
   */
  constructor(amount, auraColor) {
    this.amount = Math.max(0, amount | 0);
    this.emitting = false;
    const n = Math.max(1, this.amount);
    const g = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    g.index = quad.index;
    g.setAttribute('position', quad.attributes.position);
    g.setAttribute('uv', quad.attributes.uv);
    this._pos = new Float32Array(n * 3);
    this._size = new Float32Array(n);
    this._col = new Float32Array(n * 4);
    this._aPos = new THREE.InstancedBufferAttribute(this._pos, 3).setUsage(THREE.DynamicDrawUsage);
    this._aSize = new THREE.InstancedBufferAttribute(this._size, 1).setUsage(THREE.DynamicDrawUsage);
    this._aCol = new THREE.InstancedBufferAttribute(this._col, 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iPos', this._aPos);
    g.setAttribute('iSize', this._aSize);
    g.setAttribute('iColor', this._aCol);
    g.instanceCount = 0;
    this.geometry = g;
    this.material = new THREE.ShaderMaterial({
      name: 'particules_aura',
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    });
    this.object3d = new THREE.Mesh(g, this.material);
    this.object3d.name = 'particules_aura';
    this.object3d.frustumCulled = false;
    this.object3d.visible = false;
    // état de chaque particule (couleurs en sRGB, converties dans le shader comme
    // l'albédo du rendu Godot « Compatibility »)
    this._p = new Float32Array(n * 3);
    this._v = new Float32Array(n * 3);
    this._age = new Float32Array(n).fill(LIFETIME);
    this._scale = new Float32Array(n);
    this._alive = new Uint8Array(n);
    this._c0 = auraColor.map((c) => c + (1 - c) * 0.5); // lightened(0.5)
    this._c1 = auraColor.slice(0, 3);
    this._cycle = 0;
    this._aliveCount = 0;
  }

  /**
   * @param {number} dt secondes
   * @param {THREE.Vector3} center centre d'émission (monde)
   * @param {number} rotY orientation du combattant (la boîte d'émission tourne avec lui)
   */
  update(dt, center, rotY) {
    const n = this.amount;
    if (n === 0 || (!this.emitting && this._aliveCount === 0)) {
      this.object3d.visible = false;
      return;
    }
    const prev = this._cycle;
    this._cycle = (this._cycle + dt) % LIFETIME;
    const wrapped = this._cycle < prev;
    const cs = Math.cos(rotY);
    const sn = Math.sin(rotY);
    let alive = 0;
    let k = 0;
    for (let i = 0; i < n; i++) {
      // chaque particule renaît à sa phase propre dans le cycle (émission régulière)
      const phase = (i / n) * LIFETIME;
      const crossed = wrapped ? (phase > prev || phase <= this._cycle) : (phase > prev && phase <= this._cycle);
      if (crossed && this.emitting) this._spawn(i, center, cs, sn);
      if (this._alive[i]) {
        const a = (this._age[i] += dt);
        if (a >= LIFETIME) { this._alive[i] = 0; continue; }
        const b = i * 3;
        this._v[b + 1] += GRAVITY_Y * dt;
        this._p[b] += this._v[b] * dt;
        this._p[b + 1] += this._v[b + 1] * dt;
        this._p[b + 2] += this._v[b + 2] * dt;
        const t = a / LIFETIME;
        this._pos[k * 3] = this._p[b];
        this._pos[k * 3 + 1] = this._p[b + 1];
        this._pos[k * 3 + 2] = this._p[b + 2];
        this._size[k] = this._scale[i] * scaleCurve(t);
        this._col[k * 4] = this._c0[0] + (this._c1[0] - this._c0[0]) * t;
        this._col[k * 4 + 1] = this._c0[1] + (this._c1[1] - this._c0[1]) * t;
        this._col[k * 4 + 2] = this._c0[2] + (this._c1[2] - this._c0[2]) * t;
        this._col[k * 4 + 3] = 1 - t;
        k++;
        alive++;
      }
    }
    this._aliveCount = alive;
    this.geometry.instanceCount = k;
    this.object3d.visible = k > 0;
    if (k > 0) {
      this._aPos.needsUpdate = true;
      this._aSize.needsUpdate = true;
      this._aCol.needsUpdate = true;
    }
  }

  _spawn(i, c, cs, sn) {
    const b = i * 3;
    // point aléatoire dans la boîte, orientée comme le combattant
    const lx = (Math.random() * 2 - 1) * BOX[0];
    const ly = (Math.random() * 2 - 1) * BOX[1];
    const lz = (Math.random() * 2 - 1) * BOX[2];
    this._p[b] = c.x + lx * cs + lz * sn;
    this._p[b + 1] = c.y + ly;
    this._p[b + 2] = c.z - lx * sn + lz * cs;
    // direction (0,1,0) dans un cône de 15°
    const ax = (Math.random() * 2 - 1) * SPREAD;
    const az = (Math.random() * 2 - 1) * SPREAD;
    const speed = 0.6 + Math.random() * 1.0;
    this._v[b] = Math.sin(az) * speed;
    this._v[b + 1] = Math.cos(ax) * Math.cos(az) * speed;
    this._v[b + 2] = Math.sin(ax) * speed;
    this._scale[i] = 0.5 + Math.random() * 0.7;
    this._age[i] = 0;
    this._alive[i] = 1;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
