// Captures du banc visuel de l'interface (dev/ui.html) avec Playwright.
// Lance Vite sur le port 5183, capture chaque écran en paysage 1280 x 720 et en portrait
// 390 x 844 dans dev/out/ui-<écran>-<paysage|portrait>.png, puis affiche les erreurs de la
// console et les problèmes de mise en page relevés par window.__uiCheck().
//   node dev/shot-ui.mjs                      tous les écrans
//   node dev/shot-ui.mjs --only main,select   écrans choisis (noms de la liste SHOTS)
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
const PORT = 5183;

/** nom -> paramètres de dev/ui.html */
const SHOTS = {
  main: 'screen=main',
  select: 'screen=select',
  'select-adv': 'screen=select&side=1&fighter=1',
  'select-tournoi': 'screen=select&mode=tournament',
  options: 'screen=options',
  pause: 'screen=pause',
  'pause-entrainement': 'screen=pause&training=1',
  results: 'screen=results',
  'results-survie': 'screen=results&won=0&mode=survival',
  'results-tournoi': 'screen=results&mode=tournament',
  hud: 'screen=hud',
  'hud-entrainement': 'screen=hud&training=1',
  touch: 'screen=touch',
};
const SIZES = [
  { tag: 'paysage', width: 1280, height: 720 },
  { tag: 'portrait', width: 390, height: 844 },
];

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
  const onlyIdx = process.argv.indexOf('--only');
  const names = onlyIdx > 0 ? process.argv[onlyIdx + 1].split(',') : Object.keys(SHOTS);
  fs.mkdirSync(OUT, { recursive: true });
  // vite lancé directement (sans npx, qui laisserait un processus petit-enfant orphelin) ;
  // --bypass-lock : d'autres serveurs Vite du projet peuvent tourner en parallèle (autres bancs)
  const viteBin = path.join(WEB, 'node_modules', 'vite', 'bin', 'vite.js');
  const vite = spawn(process.execPath, [viteBin, '--port', String(PORT), '--strictPort', '--bypass-lock'],
    { cwd: WEB, stdio: ['ignore', 'ignore', 'pipe'] });
  vite.stderr.on('data', (d) => process.stderr.write(`[vite] ${d}`));
  let browser = null;
  let problems = 0;
  try {
    await waitForServer(`http://localhost:${PORT}/dev/ui.html`, 30000);
    browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
    for (const size of SIZES) {
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: 1,
        hasTouch: size.tag === 'portrait',
      });
      for (const name of names) {
        const page = await context.newPage();
        const errors = [];
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('pageerror', (e) => errors.push(String(e)));
        await page.goto(`http://localhost:${PORT}/dev/ui.html?${SHOTS[name]}`);
        await page.waitForFunction(() => window.__uiReady === true, null, { timeout: 30000 });
        await page.waitForTimeout(300);
        const file = path.join(OUT, `ui-${name}-${size.tag}.png`);
        await page.screenshot({ path: file });
        const issues = await page.evaluate(() => window.__uiCheck());
        const bad = errors.length + issues.length;
        problems += bad;
        console.log(`${bad ? '✗' : '✓'} ${path.relative(WEB, file)}`);
        for (const e of errors) console.log(`    console : ${e}`);
        for (const i of issues) console.log(`    ${i}`);
        await page.close();
      }
      await context.close();
    }
  } finally {
    if (browser) await browser.close();
    vite.kill('SIGTERM');
  }
  console.log(problems ? `${problems} problème(s) relevé(s)` : 'aucun problème relevé');
  process.exitCode = problems ? 1 : 0;
}

// sortie explicite : aucun descripteur du serveur ne doit garder le processus en vie
main().catch((e) => { console.error(e); process.exitCode = 2; }).finally(() => process.exit());
