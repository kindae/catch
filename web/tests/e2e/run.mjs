// Test de bout en bout du jeu complet (build de production + Playwright/Chromium).
//  1. `vite build` puis `vite preview --port 4174 --strictPort`
//  2. accueil -> sélection -> adversaire -> combat rapide : images et logique qui avancent 10 s,
//     pause (logique figée), retour au menu
//  3. scènes ciblées par paramètres d'URL : transformation, K.O., commandes tactiles
//  4. aucune erreur de console tolérée
// Captures : tests/e2e/out/*.png. Code de sortie 1 en cas d'échec.
// Chromium rend WebGL2 en logiciel (SwiftShader) : petite résolution et délais généreux.
import { createRequire } from 'module';
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '..', '..');
const OUT = path.join(HERE, 'out');
const PORT = 4174;
const BASE = `http://localhost:${PORT}`;
const VITE = path.join(WEB, 'node_modules', 'vite', 'bin', 'vite.js');
const VIEW = { width: 960, height: 540 };
const FIGHT = 2;          // Phase.FIGHT
const ROUND_END = 3;      // Phase.ROUND_END

const failures = [];
const consoleErrors = [];
const shots = [];
const log = (...a) => console.log('[e2e]', ...a);

function check(cond, msg) {
  if (cond) log(`OK   ${msg}`);
  else { log(`ÉCHEC ${msg}`); failures.push(msg); }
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

/** Messages de la console à ignorer (avertissements du rendu logiciel, pas des erreurs du jeu). */
const IGNORED = [/GPU stall due to ReadPixels/i, /Automatic fallback to software WebGL/i];

async function newPage(context, label) {
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (IGNORED.some((r) => r.test(t))) return;
    consoleErrors.push(`[${label}] ${t}`);
  });
  page.on('pageerror', (e) => consoleErrors.push(`[${label}] ${e && e.stack ? e.stack : e}`));
  return page;
}

async function shot(page, name) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
  log(`capture ${path.relative(WEB, file)}`);
}

const g = (page, fn, arg) => page.evaluate(fn, arg);
const state = (page) => g(page, () => {
  const c = window.__catch243;
  const m = c && c.match;
  return {
    screen: c ? c.screen : null,
    frames: c && c.loop ? c.loop.frames : 0,
    ticks: m ? m.tick : 0,
    phase: m ? m.phase : -1,
  };
});

async function waitFor(page, fn, arg, timeout = 120000) {
  await page.waitForFunction(fn, arg, { timeout, polling: 200 });
}

/** Attend la phase de combat en passant la présentation (touche POING, comme Godot). */
async function reachFight(page) {
  await waitFor(page, () => window.__catch243 && window.__catch243.match && window.__catch243.match.tick > 25);
  for (let i = 0; i < 3; i++) {
    const s = await state(page);
    if (s.phase !== 0) break;
    await page.keyboard.press('KeyJ');
    await page.waitForTimeout(400);
  }
  await waitFor(page, (p) => window.__catch243.match && window.__catch243.match.phase === p, FIGHT, 180000);
}

// ------------------------------------------------------------------ scénarios
async function scenarioNavigation(browser) {
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
  const page = await newPage(context, 'navigation');
  await page.goto(`${BASE}/index.html`, { waitUntil: 'load', timeout: 120000 });
  // premier lancement : création du profil local (« connexion »)
  await waitFor(page, () => window.__catch243 && window.__catch243.screen === 'login');
  await waitFor(page, () => window.__catch243.loop.frames > 20);
  check(await g(page, () => !document.getElementById('boot')), 'écran de chargement retiré');
  await page.waitForTimeout(1200);
  await shot(page, 'connexion');
  check(await g(page, () => document.querySelector('.l-ok').disabled), 'pseudo vide : bouton désactivé');
  await page.locator('.l-input').fill('Lion de Matonge');
  await page.locator('.l-swatch').nth(2).click();
  await page.getByRole('button', { name: /CRÉER MON PROFIL/ }).click();
  await waitFor(page, () => window.__catch243.screen === 'main');
  check(await g(page, () => window.__catch243.profile.coins === 250 && window.__catch243.profile.name === 'Lion de Matonge'),
    'profil créé : pseudo et 250 pièces de bienvenue');
  await page.waitForTimeout(1500);
  check((await state(page)).screen === 'main', 'accueil affiché');
  await shot(page, 'accueil');

  // boutique : essayer une tenue, impossible de l'acheter sans assez de pièces
  await page.getByRole('button', { name: 'Boutique' }).click();
  await waitFor(page, () => window.__catch243.screen === 'shop');
  await page.waitForTimeout(1200);
  await shot(page, 'boutique');
  await page.locator('.b-item', { hasText: 'Tenue Sapeur' }).click();
  await page.waitForTimeout(1500);
  check(await g(page, () => window.__catch243.app._shopState.costume === 4), 'tenue essayée sur le combattant');
  check(await g(page, () => document.querySelector('.b-item.on .b-buy').disabled), 'achat refusé : pièces insuffisantes');
  await shot(page, 'boutique-essai');
  await g(page, () => window.__catch243.profile.addCoins(600));
  await page.getByRole('button', { name: 'Retour' }).click();
  await page.getByRole('button', { name: 'Boutique' }).click();
  await page.locator('.b-item', { hasText: 'Tenue Sapeur' }).click();
  await page.locator('.b-item.on .b-buy').click();
  check(await g(page, () => window.__catch243.profile.coins === 350 && window.__catch243.profile.owns('costume:mokonzi:4')),
    'tenue achetée : 500 pièces débitées');
  await page.waitForTimeout(600);
  await shot(page, 'boutique-achat');
  await page.getByRole('button', { name: 'Retour' }).click();
  await waitFor(page, () => window.__catch243.screen === 'main');

  await page.getByRole('button', { name: /JOUER/ }).click();
  await waitFor(page, () => window.__catch243.screen === 'select');
  await page.waitForTimeout(1200);
  await shot(page, 'selection');
  await page.getByRole('button', { name: /Choisir l'adversaire/ }).click();
  await page.waitForTimeout(800);
  await shot(page, 'selection-adversaire');
  await page.getByRole('button', { name: /COMBATTRE/ }).click();
  await waitFor(page, () => window.__catch243.screen === 'match');
  check(true, 'combat rapide lancé depuis la sélection');
  await page.waitForTimeout(1500);
  await shot(page, 'presentation');
  await reachFight(page);
  check(true, 'phase de combat atteinte (présentation passée avec POING)');

  // 10 s de jeu : les images et la logique avancent
  const s0 = await state(page);
  const t0 = Date.now();
  // un peu d'action du joueur pendant la mesure
  for (let i = 0; i < 10; i++) {
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(450);
    await page.keyboard.up('KeyD');
    await page.keyboard.press(i % 2 ? 'KeyJ' : 'KeyK');
    await page.waitForTimeout(500);
  }
  const s1 = await state(page);
  const secs = (Date.now() - t0) / 1000;
  const fps = (s1.frames - s0.frames) / secs;
  const tps = (s1.ticks - s0.ticks) / secs;
  log(`10 s de combat : ${(s1.frames - s0.frames)} images (${fps.toFixed(1)} i/s), ${s1.ticks - s0.ticks} ticks (${tps.toFixed(1)} /s)`);
  check(s1.frames - s0.frames > 20, 'les images avancent pendant 10 s');
  check(s1.ticks - s0.ticks > 60, 'la logique tourne pendant 10 s');
  await shot(page, 'combat');
  const prof = await g(page, () => {
    const snap = window.__catch243.profiler.snapshot();
    const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
    const o = {};
    for (const k of ['logic', 'present', 'views', 'vfx', 'camera', 'ui', 'render']) o[k] = avg(snap.subsystems[k]).toFixed(2);
    return o;
  });
  log('profileur (ms moyens par image) :', JSON.stringify(prof));
  check(Number(prof.render) > 0 && Number(prof.views) > 0 && Number(prof.logic) > 0, 'profileur : render, views et logic mesurés');

  // pause : la logique est figée
  await page.keyboard.press('Escape');
  await waitFor(page, () => window.__catch243.screen === 'pause');
  const p0 = await state(page);
  await page.waitForTimeout(1200);
  const p1 = await state(page);
  check(p1.ticks === p0.ticks, 'pause : la logique est figée');
  check(p1.frames > p0.frames, 'pause : le rendu continue');
  await shot(page, 'pause');
  await page.getByRole('button', { name: 'Reprendre' }).click();
  await waitFor(page, () => window.__catch243.screen === 'match');
  const r0 = await state(page);
  await page.waitForTimeout(1000);
  check((await state(page)).ticks > r0.ticks, 'reprise : la logique repart');
  // bouton pause du HUD puis retour au menu
  await page.locator('.hud-pause').click();
  await waitFor(page, () => window.__catch243.screen === 'pause');
  await page.getByRole('button', { name: 'Quitter le combat' }).click();
  await waitFor(page, () => window.__catch243.screen === 'main');
  check((await g(page, () => window.__catch243.match)) === null, 'retour au menu : combat libéré');
  await page.waitForTimeout(1200);
  await shot(page, 'retour-accueil');
  await context.close();
}

async function scenarioTransformation(browser) {
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
  const page = await newPage(context, 'transformation');
  await page.goto(`${BASE}/index.html?autostart=quick&p1=mokonzi&p2=nkosi&ai2=0&seed=7`, { waitUntil: 'load', timeout: 120000 });
  await reachFight(page);
  // énergie pleine puis TRANSFO (touche P), comme --shot=transform de Godot
  await g(page, () => {
    const m = window.__catch243.match;
    m.fighters[0].energy = 100;
    m.setDummyMode(1);      // mannequin immobile : la transformation n'est pas interrompue
  });
  await page.keyboard.press('KeyP');
  await waitFor(page, () => window.__catch243.match.fighters[0].transformed === true || window.__catch243.match.cineOwner !== null, null, 60000);
  check(true, 'transformation déclenchée');
  await waitFor(page, () => window.__catch243.match.fighters[0].transformed === true, null, 60000);
  await page.waitForTimeout(400);
  await shot(page, 'transformation');
  await waitFor(page, () => window.__catch243.match.cineOwner === null, null, 60000);
  await page.waitForTimeout(800);
  await shot(page, 'transforme');
  await context.close();
}

async function scenarioKo(browser) {
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
  const page = await newPage(context, 'ko');
  await page.goto(`${BASE}/index.html?autostart=quick&p1=mokonzi&p2=nkosi&ai1=3&ai2=0&seed=11&rounds=1`, { waitUntil: 'load', timeout: 120000 });
  await waitFor(page, (p) => window.__catch243.match && window.__catch243.match.phase === p, FIGHT, 240000);
  await g(page, () => { window.__catch243.match.fighters[1].hp = 1; });
  await waitFor(page, (p) => window.__catch243.match.phase === p, ROUND_END, 240000);
  check(true, 'K.O. atteint (IA Maître contre adversaire à 1 PV)');
  await page.waitForTimeout(700);
  await shot(page, 'ko');
  // une seule manche : fin du combat puis écran de résultats (1,2 s après « finished »)
  await waitFor(page, () => window.__catch243.screen === 'results', null, 240000);
  check(true, 'écran de résultats affiché');
  await page.waitForTimeout(600);
  check(await g(page, () => !!document.querySelector('.res-coins') && window.__catch243.profile.coins >= 150),
    'pièces gagnées affichées et versées');
  await shot(page, 'resultats');
  await page.getByRole('button', { name: 'Menu principal' }).click();
  await waitFor(page, () => window.__catch243.screen === 'main' && window.__catch243.match === null);
  check(true, 'résultats -> menu principal');
  await context.close();
}

async function scenarioTouch(browser) {
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
  const page = await newPage(context, 'tactile');
  await page.goto(`${BASE}/index.html?autostart=training&p1=nkosi&p2=mokonzi&touch=1`, { waitUntil: 'load', timeout: 120000 });
  await waitFor(page, (p) => window.__catch243.match && window.__catch243.match.phase === p, FIGHT, 180000);
  check(await g(page, () => !!document.querySelector('.c243-touch')), 'commandes tactiles présentes');
  // un appui sur POING via le bouton tactile (bas à droite)
  await page.waitForTimeout(800);
  await shot(page, 'tactile');
  // hitboxes / hurtboxes de débogage (F3)
  await page.keyboard.press('F3');
  await page.waitForTimeout(600);
  check(await g(page, () => window.__catch243.settings.showHitboxes === true), 'F3 : hitboxes affichées');
  await shot(page, 'hitboxes');
  await context.close();
}

// ------------------------------------------------------------------ programme
async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  log('vite build…');
  const b = spawnSync(process.execPath, [VITE, 'build'], { cwd: WEB, stdio: 'inherit' });
  if (b.status !== 0) throw new Error('échec de vite build');
  const server = spawn(process.execPath, [VITE, 'preview', '--port', String(PORT), '--strictPort'],
    { cwd: WEB, stdio: ['ignore', 'ignore', 'pipe'] });
  server.stderr.on('data', (d) => process.stderr.write(`[vite] ${d}`));
  let browser = null;
  try {
    await waitForServer(`${BASE}/index.html`, 30000);
    browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
    const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1].split(',') : null;
    const scenarios = { navigation: scenarioNavigation, transformation: scenarioTransformation, ko: scenarioKo, tactile: scenarioTouch };
    for (const [name, fn] of Object.entries(scenarios)) {
      if (only && !only.includes(name)) continue;
      log(`--- scénario ${name}`);
      try {
        await fn(browser);
      } catch (e) {
        failures.push(`${name} : ${e.message}`);
        log(`ÉCHEC ${name} : ${e.stack || e}`);
      }
    }
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
  }
  check(consoleErrors.length === 0, `aucune erreur de console (${consoleErrors.length})`);
  for (const e of consoleErrors) log(`  console : ${e}`);
  log(`captures : ${shots.length}`);
  for (const s of shots) log(`  ${s}`);
  if (failures.length) {
    log(`${failures.length} échec(s)`);
    process.exit(1);
  }
  log('E2E OK');
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
