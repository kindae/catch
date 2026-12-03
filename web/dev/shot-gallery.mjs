// Captures de la galerie des poses (validation visuelle du rendu des personnages).
// Lance Vite (port 5181) puis Chromium (Playwright) et enregistre les images dans
// web/dev/out/. Usage : node dev/shot-gallery.mjs [--only nom1,nom2] [--list]
//                                                  [--w 1600] [--h 700]
// Chromium rend WebGL en logiciel (SwiftShader) : comptez quelques secondes par image.
import { spawn } from 'child_process';
import { createRequire } from 'module';
import { mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..');
const OUT = join(HERE, 'out');
const PORT = 5181;

const A = 'idle:0,walk_f:10,jab:7,cross:9,kick_mid:11,kick_high:14,slam_atk:26';
const B = 'lying:0,getup:14,pin_atk:20,transform:50,hit_high:6,ko_fall:30,uppercut:12';
const C = 'heavy:16,spin_kick:15,cast_ground:16,grab_try:8,dodge:8,block:0,victory_arms:60';

/** Préréglages : nom -> paramètres d'URL de gallery.html. */
const PRESETS = {
  nkosi_a: { fighter: 'nkosi', anims: A },
  nkosi_b: { fighter: 'nkosi', anims: B },
  mokonzi_a: { fighter: 'mokonzi', anims: A },
  mokonzi_b: { fighter: 'mokonzi', anims: B },
  mokonzi_c: { fighter: 'mokonzi', anims: C },
  // demande d'origine : une seule rangée de 11 poses
  nkosi_rangee: { fighter: 'nkosi', anims: 'idle:0,walk_f:10,jab:7,cross:9,kick_mid:11,kick_high:14,slam_atk:26,lying:0,getup:14,pin_atk:20,transform:50' },
  costumes: { fighter: 'mokonzi,mokonzi,mokonzi,nkosi,nkosi,nkosi', costume: '0,1,2,0,1,2', anims: 'idle:0,idle:0,idle:0,idle:0,idle:0,idle:0' },
  eclairage: { fighter: 'mokonzi,nkosi', anims: 'jab:7,kick_high:14,lying:0,transform:50:t', lights: 'full', post: '1' },
  aura: { fighter: 'mokonzi,nkosi,mokonzi,nkosi', anims: 'idle:0:t,idle:0:t,transform:50:t,ult_rush:30:t', post: '1' },
};

function args() {
  const a = process.argv.slice(2);
  const get = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d; };
  return { only: get('--only', null)?.split(','), list: a.includes('--list'), w: Number(get('--w', 1600)), h: Number(get('--h', 700)) };
}

async function waitHttp(url, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* pas encore prêt */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Serveur injoignable : ${url}`);
}

async function main() {
  const opt = args();
  if (opt.list) { console.log(Object.keys(PRESETS).join('\n')); return; }
  mkdirSync(OUT, { recursive: true });
  const names = opt.only ?? Object.keys(PRESETS);
  const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { cwd: WEB, stdio: 'ignore', detached: true });
  let browser;
  try {
    await waitHttp(`http://localhost:${PORT}/dev/gallery.html`, 30000);
    browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--use-angle=swiftshader'] });
    const page = await browser.newPage({ viewport: { width: opt.w, height: opt.h } });
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`  [navigateur] ${m.text()}`); });
    page.on('pageerror', (e) => console.log(`  [erreur page] ${e.message}`));
    for (const name of names) {
      const p = PRESETS[name];
      if (!p) { console.log(`Préréglage inconnu : ${name}`); continue; }
      const url = `http://localhost:${PORT}/dev/gallery.html?${new URLSearchParams(p)}`;
      const t0 = Date.now();
      await page.goto(url);
      await page.waitForFunction(() => window.__galleryReady || window.__galleryError, null, { timeout: 120000 });
      const err = await page.evaluate(() => window.__galleryError);
      if (err) throw new Error(`${name} : ${err}`);
      const file = join(OUT, `${name}.png`);
      await page.screenshot({ path: file });
      console.log(`${name} -> ${file} (${Date.now() - t0} ms)`);
    }
  } finally {
    if (browser) await browser.close();
    try { process.kill(-vite.pid, 'SIGTERM'); } catch { vite.kill('SIGTERM'); }
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
