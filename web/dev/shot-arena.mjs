// Captures d'écran du banc visuel de l'arène (dev/arena.html) avec Playwright.
// Lance Vite sur le port 5182, ouvre la page en mode capture pour chaque profil et chaque
// vue, enregistre les images dans dev/out/ et affiche les erreurs de la console.
//   node dev/shot-arena.mjs                 profils faible (0) et élevé (2), vues fight/focus/overview
//   node dev/shot-arena.mjs --q 0,1,2,3 --views fight --size 960x540
// Chromium utilise WebGL2 en rendu logiciel (SwiftShader) : c'est lent, on reste en 960 x 540.
import { createRequire } from 'module';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '..');
const OUT = path.join(HERE, 'out');
const PORT = 5182;

function parseArgs(argv) {
  const o = { q: [0, 2], views: ['fight', 'focus', 'overview'], size: '960x540', t: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--q') o.q = argv[++i].split(',').map(Number);
    else if (a === '--views') o.views = argv[++i].split(',');
    else if (a === '--size') o.size = argv[++i];
    else if (a === '--t') o.t = Number(argv[++i]);
  }
  return o;
}

function waitForServer(url, timeoutMs) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      http.get(url, (res) => { res.resume(); resolve(); }).on('error', () => {
        if (Date.now() - t0 > timeoutMs) reject(new Error(`serveur injoignable : ${url}`));
        else setTimeout(tryOnce, 250);
      });
    };
    tryOnce();
  });
}

async function main() {
  const opts = parseArgs(process.argv);
  const [w, h] = opts.size.split('x').map(Number);
  fs.mkdirSync(OUT, { recursive: true });
  // Vite lancé directement par node (et non via npx, dont l'arrêt laissait vivre le serveur
  // et empêchait le script de se terminer)
  const viteBin = path.join(WEB, 'node_modules', 'vite', 'bin', 'vite.js');
  const vite = spawn(process.execPath, [viteBin, '--port', String(PORT), '--strictPort'], { cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'] });
  vite.stderr.on('data', (d) => process.stderr.write(`[vite] ${d}`));
  let browser = null;
  let failures = 0;
  try {
    await waitForServer(`http://localhost:${PORT}/dev/arena.html`, 30000);
    browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
    const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    for (const q of opts.q) {
      for (const view of opts.views) {
        const page = await context.newPage();
        const errors = [];
        page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`); });
        page.on('pageerror', (e) => errors.push(`exception: ${e.message}`));
        const t = opts.t != null ? `&t=${opts.t}` : '';
        const url = `http://localhost:${PORT}/dev/arena.html?shot&q=${q}&view=${view}${t}`;
        const t0 = Date.now();
        await page.goto(url);
        try {
          await page.waitForFunction(() => window.__shotReady === true || !!window.__shotError, null, { timeout: 240000, polling: 500 });
          const err = await page.evaluate(() => window.__shotError || null);
          if (err) throw new Error(err);
        } catch (e) {
          failures++;
          console.log(`ÉCHEC q=${q} view=${view} : ${e.message}`);
          for (const line of errors) console.log(`  ${line}`);
          await page.close();
          continue;
        }
        const file = path.join(OUT, `arena-q${q}-${view}.png`);
        await page.screenshot({ path: file });
        const desc = await page.evaluate(() => window.__arena && window.__arena.describe);
        console.log(`${file}  (${((Date.now() - t0) / 1000).toFixed(1)} s)\n  ${String(desc).replace(/\n/g, '\n  ')}`);
        for (const line of errors) if (!line.includes('GPU stall')) console.log(`  ${line}`);
        await page.close();
      }
    }
  } finally {
    if (browser) await browser.close();
    vite.kill('SIGTERM');
  }
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
