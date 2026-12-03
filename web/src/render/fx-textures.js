// Petites textures d'effets générées au démarrage (aucun fichier externe).
// Port de scripts/visual/fx_textures.gd : point doux et étincelle en croix, 32 x 32,
// blanches avec un canal alpha. Créées une seule fois et partagées.
import { DataTexture, RGBAFormat, LinearFilter, UnsignedByteType } from 'three';

const SIZE = 32;
let _dot = null;
let _spark = null;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function makeTexture(alphaAt) {
  const s = SIZE;
  const data = new Uint8Array(s * s * 4);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const i = (y * s + x) * 4;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = Math.round(clamp01(alphaAt(x, y, s)) * 255);
    }
  }
  const t = new DataTexture(data, s, s, RGBAFormat, UnsignedByteType);
  t.magFilter = LinearFilter;
  t.minFilter = LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** Point doux (alpha = (1 - d)²). */
export function softDot() {
  if (!_dot) {
    _dot = makeTexture((x, y, s) => {
      const h = s / 2;
      const d = Math.hypot(x - h + 0.5, y - h + 0.5) / h;
      const a = clamp01(1 - d);
      return a * a;
    });
  }
  return _dot;
}

/** Étincelle en croix (deux barres fines croisées). */
export function spark() {
  if (!_spark) {
    _spark = makeTexture((x, y, s) => {
      const h = s / 2;
      const px = (x - h + 0.5) / h;
      const py = (y - h + 0.5) / h;
      let a = clamp01(1 - Math.abs(px) * 4) * clamp01(1 - Math.abs(py));
      a = Math.max(a, clamp01(1 - Math.abs(py) * 4) * clamp01(1 - Math.abs(px)));
      return a;
    });
  }
  return _spark;
}

export const FxTextures = { softDot, spark };
