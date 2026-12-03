// Génère l'icône et les écrans de démarrage Android (projet Capacitor) à partir de icon.svg.
// Usage : node dev/android-icons.mjs   (depuis web/, Playwright requis)
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const RES = path.resolve('android/app/src/main/res');
const svg = fs.readFileSync(path.resolve('../icon.svg'), 'utf8');
// variante sans coins arrondis : le masque du lanceur Android découpe lui-même la forme
const square = svg.replace(/ rx="\d+"/, '');
const BG = '#0b1430';        // fond de l'écran de chargement du jeu (#boot)
const BLUE = '#0a7fe0';      // fond de l'icône

const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function shoot(file, w, h, html) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<html><body style="margin:0;width:${w}px;height:${h}px;overflow:hidden">${html}</body></html>`);
  await page.screenshot({ path: file, omitBackground: true });
}
const img = (s, size) => `<img src="data:image/svg+xml;base64,${Buffer.from(s).toString('base64')}" style="width:${size}px;height:${size}px;display:block">`;

for (const [d, k] of Object.entries(dens)) {
  const dir = path.join(RES, `mipmap-${d}`);
  const n = Math.round(48 * k);
  await shoot(path.join(dir, 'ic_launcher.png'), n, n, img(svg, n));
  await shoot(path.join(dir, 'ic_launcher_round.png'), n, n,
    `<div style="width:${n}px;height:${n}px;border-radius:50%;overflow:hidden">${img(square, n)}</div>`);
  // icône adaptative : 108 dp, illustration réduite à 86 dp (zone visible des masques)
  const f = Math.round(108 * k);
  const inner = Math.round(86 * k);
  await shoot(path.join(dir, 'ic_launcher_foreground.png'), f, f,
    `<div style="width:${f}px;height:${f}px;display:flex;align-items:center;justify-content:center">${img(square, inner)}</div>`);
}

// écrans de démarrage : fond sombre du jeu + icône au centre
for (const dir of fs.readdirSync(RES).filter((x) => x.startsWith('drawable'))) {
  const file = path.join(RES, dir, 'splash.png');
  if (!fs.existsSync(file)) continue;
  const b = fs.readFileSync(file);
  const w = b.readUInt32BE(16);
  const h = b.readUInt32BE(20);
  const s = Math.round(Math.min(w, h) * 0.3);
  await shoot(file, w, h, `<div style="width:${w}px;height:${h}px;background:${BG};display:flex;align-items:center;justify-content:center">${img(svg, s)}</div>`);
}
fs.writeFileSync(path.join(RES, 'values/ic_launcher_background.xml'),
  `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${BLUE}</color>\n</resources>\n`);
await browser.close();
console.log('icônes et écrans de démarrage générés');
