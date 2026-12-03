// Captures des écrans de menu (avant / après) en paysage et en portrait.
//   node dev/shot-menus.mjs <dossier dist> <dossier de sortie> [--avant]
// --avant : version de départ (pas d'écran de profil ni de boutique).
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const { startServer } = await import(path.join(HERE, '..', 'bench', 'server.mjs'));

const [dist, out] = process.argv.slice(2);
const avant = process.argv.includes('--avant');
fs.mkdirSync(out, { recursive: true });
const server = await startServer(path.resolve(dist));
const browser = await chromium.launch();
const VIEWS = { paysage: { width: 1280, height: 720, dpr: 1 }, portrait: { width: 390, height: 844, dpr: 2, mobile: true } };
// profil déjà créé (accueil, boutique) : écrit dans localStorage avant le chargement
const PROFILE = `localStorage.setItem('catch243.profile', JSON.stringify({ name: 'Lion de Matonge', avatar: 2, guest: false, coins: 650, owned: { __welcome: true }, created: true }));`;

async function page(view, { profile = true, holdModel = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: view.dpr,
    isMobile: !!view.mobile, hasTouch: !!view.mobile });
  if (profile) await ctx.addInitScript(PROFILE);
  const p = await ctx.newPage();
  if (holdModel) await p.route('**/*.glb', () => {});        // le modèle n'arrive jamais : écran de chargement figé
  return { ctx, p };
}
const settle = (p, screen) => p.waitForFunction((s) => window.__catch243 && window.__catch243.screen === s && window.__catch243.loop.frames > 30, screen, { timeout: 120000 });

for (const [vn, view] of Object.entries(VIEWS)) {
  // chargement
  {
    const { ctx, p } = await page(view, { holdModel: true });
    await p.goto(`${server.url}/index.html`, { waitUntil: 'load' });
    await p.waitForTimeout(1500);
    await p.screenshot({ path: path.join(out, `chargement-${vn}.png`) });
    await ctx.close();
  }
  if (!avant) {
    const { ctx, p } = await page(view, { profile: false });
    await p.goto(`${server.url}/index.html`, { waitUntil: 'load' });
    await settle(p, 'login');
    await p.waitForTimeout(1200);
    await p.screenshot({ path: path.join(out, `connexion-${vn}.png`) });
    await ctx.close();
  }
  {
    const { ctx, p } = await page(view);
    await p.goto(`${server.url}/index.html`, { waitUntil: 'load' });
    await settle(p, 'main');
    await p.waitForTimeout(2000);
    await p.screenshot({ path: path.join(out, `accueil-${vn}.png`) });
    if (!avant) {
      await p.evaluate(() => window.__catch243.app.showShop());
      await p.waitForTimeout(400);
      await p.locator('.b-item', { hasText: 'Tenue Zaïre 74' }).click();
      await p.waitForTimeout(1800);
      await p.screenshot({ path: path.join(out, `boutique-${vn}.png`) });
      await p.evaluate(() => window.__catch243.app.showMainMenu());
    }
    await p.evaluate(() => window.__catch243.app.goSelect(0));
    await p.waitForTimeout(1800);
    await p.screenshot({ path: path.join(out, `selection-${vn}.png`) });
    await ctx.close();
  }
}
await browser.close();
await server.close();
console.log('captures ->', out);
