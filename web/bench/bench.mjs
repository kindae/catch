// Banc d'essai automatique : joue 60 s tout seul (pilote clavier qui se déplace dans le ring)
// et mesure la durée d'image, les à-coups, le temps de chaque sous-système, et sépare le
// calcul du jeu (JavaScript) du dessin (soumission WebGL + attente GPU/écran).
//
// Exemples :
//   node bench/bench.mjs --dist dist --label actuel
//   node bench/bench.mjs --dist ../../catch-baseline/web/dist --label depart --viewport 1920x1080 --dpr 2
//   node bench/bench.mjs --dist dist --mobile --viewport 390x844 --dpr 3
//   node bench/bench.mjs --dist dist --hz 144          (écran simulé à 144 Hz)
//   node bench/bench.mjs --dist dist --gpusync         (mode diagnostic : gl.finish après le rendu)
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { startServer } from './server.mjs';
import { frameSummary, subsystemSummary, splitCost, cadenceRegularity } from './stats.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const o = { dist: 'dist', label: 'run', duration: 60, warmup: 4, viewport: '1280x720', dpr: 1, mobile: false,
    hz: 0, quality: null, gpusync: false, alloc: false, ai: 2, seed: 2430, out: null, extra: '' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--dist') o.dist = next();
    else if (a === '--label') o.label = next();
    else if (a === '--duration') o.duration = Number(next());
    else if (a === '--warmup') o.warmup = Number(next());
    else if (a === '--viewport') o.viewport = next();
    else if (a === '--dpr') o.dpr = Number(next());
    else if (a === '--mobile') o.mobile = true;
    else if (a === '--hz') o.hz = Number(next());
    else if (a === '--quality') o.quality = Number(next());
    else if (a === '--gpusync') o.gpusync = true;
    else if (a === '--alloc') o.alloc = true;
    else if (a === '--ai') o.ai = Number(next());
    else if (a === '--seed') o.seed = Number(next());
    else if (a === '--out') o.out = next();
    else if (a === '--extra') o.extra = next();
  }
  return o;
}

// Remplace requestAnimationFrame pour simuler un écran à `hz` (Chromium headless est à 60 Hz).
const RAF_SHIM = (hz) => `(() => {
  const P = 1000 / ${hz};
  const t0 = performance.now();
  let queue = [];
  let scheduled = false;
  function flush() {
    scheduled = false;
    const now = performance.now();
    const vs = t0 + Math.floor((now - t0) / P) * P;
    const q = queue; queue = [];
    for (const cb of q) { try { cb(vs); } catch (e) { setTimeout(() => { throw e; }); } }
  }
  window.requestAnimationFrame = (cb) => {
    queue.push(cb);
    if (!scheduled) {
      scheduled = true;
      const now = performance.now();
      const next = t0 + (Math.floor((now - t0) / P) + 1) * P;
      setTimeout(flush, Math.max(0, next - now));
    }
    return queue.length;
  };
  window.cancelAnimationFrame = () => {};
  window.__simulatedHz = ${hz};
})();`;

// Observe les tâches longues (> 50 ms) du fil principal.
const LONGTASK = `(() => {
  window.__longTasks = [];
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__longTasks.push(e.duration); })
      .observe({ type: 'longtask', buffered: true });
  } catch (e) {}
})();`;

export async function runBench(opts) {
  const [w, h] = opts.viewport.split('x').map(Number);
  const server = await startServer(path.resolve(opts.dist));
  const browser = await chromium.launch({
    args: ['--enable-precise-memory-info', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  });
  try {
    const context = await browser.newContext({
      viewport: { width: w, height: h }, deviceScaleFactor: opts.dpr, isMobile: opts.mobile, hasTouch: opts.mobile,
    });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('pageerror', (e) => consoleErrors.push(String(e)));
    if (opts.hz) await page.addInitScript(RAF_SHIM(opts.hz));
    await page.addInitScript(LONGTASK);
    await page.addInitScript({ path: path.join(HERE, 'pilot.js') });
    const q = new URLSearchParams({ autostart: 'quick', p1: 'mokonzi', p2: 'nkosi', ai2: String(opts.ai), pilot: '1',
      pilotSeed: String(opts.seed), bench: '1', rounds: '99' });
    if (opts.quality !== null) q.set('quality', String(opts.quality));
    if (opts.gpusync) q.set('gpusync', '1');
    if (opts.extra) for (const kv of opts.extra.split('&')) { const [k, v] = kv.split('='); if (k) q.set(k, v ?? '1'); }
    const t0 = Date.now();
    await page.goto(`${server.url}/index.html?${q}`, { waitUntil: 'load', timeout: 120000 });
    // attendre le début du combat (phase FIGHT = 2)
    await page.waitForFunction(() => window.__catch243 && window.__catch243.match && window.__catch243.match.phase === 2,
      null, { timeout: 180000, polling: 250 });
    const loadMs = Date.now() - t0;
    await page.waitForTimeout(opts.warmup * 1000);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const m0 = await cdp.send('Performance.getMetrics');
    // programmes de shaders déjà compilés au début de la mesure (ceux compilés ensuite = à-coups)
    const progCount = () => page.evaluate(() => {
      const a = window.__catch243.app;
      return a && a.R && a.R.renderer.info.programs ? a.R.renderer.info.programs.length : -1;
    });
    const programs0 = await progCount();
    await page.evaluate(() => { window.__catch243.profiler.reset(); window.__longTasks = []; });
    // échantillonnage des allocations (V8) : octets alloués pendant la mesure, par fonction,
    // y compris les objets déjà ramassés par le ramasse-miettes
    if (opts.alloc) {
      await cdp.send('HeapProfiler.enable');
      await cdp.send('HeapProfiler.startSampling', { samplingInterval: 1024,
        includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    }
    const heap = [];
    const pacerTrace = [];
    const tEnd = Date.now() + opts.duration * 1000;
    while (Date.now() < tEnd) {
      await page.waitForTimeout(1000);
      heap.push(await page.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize / 1048576 : 0)));
      // état du régulateur de cadence (absent dans la version de départ)
      pacerTrace.push(await page.evaluate(() => {
        const l = window.__catch243.loop;
        const p = l && l.pacer;
        return p ? { hz: p.refreshHz, div: p.divisor, load: p.loadDivisor, miss: Math.round(p._missRate * 100) / 100,
          work: Math.round((l.lastWorkMs || 0) * 100) / 100, scale: window.__catch243.app.autoQuality ? window.__catch243.app.autoQuality.scale : null } : null;
      }));
    }
    const snap = await page.evaluate(() => window.__catch243.profiler.snapshot());
    const programs1 = await progCount();
    let alloc = null;
    if (opts.alloc) {
      const { profile } = await cdp.send('HeapProfiler.stopSampling');
      const byFn = new Map();
      let total = 0;
      const walk = (n, stack) => {
        const cf = n.callFrame;
        const name = `${cf.functionName || '(anonyme)'} ${cf.url.split('/').pop()}:${cf.lineNumber + 1}`;
        if (n.selfSize) {
          total += n.selfSize;
          byFn.set(name, (byFn.get(name) || 0) + n.selfSize);
        }
        for (const c of n.children) walk(c, stack);
      };
      walk(profile.head, []);
      alloc = { totalKb: total / 1024, kbPerSecond: total / 1024 / opts.duration,
        top: [...byFn.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([f, b]) => ({ fn: f, kb: Math.round(b / 102.4) / 10 })) };
    }
    const m1 = await cdp.send('Performance.getMetrics');
    const extra = await page.evaluate(() => ({
      longTasks: window.__longTasks.slice(),
      pilot: window.__pilotStats || null,
      matchStats: window.__catch243.match ? window.__catch243.match.stats : null,
      round: window.__catch243.match ? window.__catch243.match.roundNum : 0,
      quality: window.__catch243.settings ? window.__catch243.settings.quality : null,
      pixelRatio: window.__catch243.renderInfo ? window.__catch243.renderInfo() : null,
      canvas: (() => { const c = document.querySelector('canvas'); return c ? [c.width, c.height] : null; })(),
    }));
    const metric = (ms, n) => (ms.metrics.find((x) => x.name === n) || { value: 0 }).value;
    const delta = (n) => metric(m1, n) - metric(m0, n);
    const frames = snap.frames || 1;
    const vsyncMs = 1000 / (opts.hz || 60);
    const result = {
      label: opts.label,
      date: new Date().toISOString(),
      config: { ...opts },
      loadMs,
      frame: frameSummary(snap.frameMs, vsyncMs),
      cadence: cadenceRegularity(snap.frameMs, vsyncMs),
      subsystems: subsystemSummary(snap.subsystems),
      split: splitCost(snap),
      browser: {
        // Coût navigateur par image (CDP) : script, mise en page, recalcul des styles
        scriptMsPerFrame: (delta('ScriptDuration') * 1000) / frames,
        layoutMsPerFrame: (delta('LayoutDuration') * 1000) / frames,
        styleMsPerFrame: (delta('RecalcStyleDuration') * 1000) / frames,
        layoutsPerFrame: delta('LayoutCount') / frames,
        styleRecalcsPerFrame: delta('RecalcStyleCount') / frames,
      },
      heapMb: { start: heap[0] || 0, end: heap[heap.length - 1] || 0, max: Math.max(0, ...heap),
        // nombre de chutes du tas > 1 Mo = passages du ramasse-miettes (proxy des allocations)
        gcDrops: heap.reduce((n, v, i) => n + (i > 0 && heap[i - 1] - v > 1 ? 1 : 0), 0) },
      alloc,
      pacerTrace,
      shaderPrograms: { atStart: programs0, atEnd: programs1, compiledDuringRun: programs1 - programs0 },
      longTasks: { count: extra.longTasks.length, worst: Math.max(0, ...extra.longTasks) },
      pilot: extra.pilot,
      match: { round: extra.round, stats: extra.matchStats },
      render: { canvas: extra.canvas, info: extra.pixelRatio, quality: extra.quality },
      consoleErrors: consoleErrors.slice(0, 20),
      raw: { frameMs: snap.frameMs.map((v) => Math.round(v * 100) / 100) },
    };
    return result;
  } finally {
    await browser.close();
    await server.close();
  }
}

export function formatResult(r) {
  const f = r.frame;
  const lines = [];
  lines.push(`== ${r.label}  (${r.config.viewport} dpr ${r.config.dpr}${r.config.mobile ? ' mobile' : ''}${r.config.hz ? ` ${r.config.hz} Hz simulé` : ''})`);
  lines.push(`images ${f.frames}  ${f.fps.toFixed(1)} i/s  médiane ${f.median.toFixed(2)} ms  p95 ${f.p95.toFixed(2)}  p99 ${f.p99.toFixed(2)}  pire ${f.worst.toFixed(1)}  écart-type ${f.stddev.toFixed(2)}`);
  lines.push(`à-coups ${f.hitches} (> ${f.hitchLimit.toFixed(1)} ms)  gros à-coups ${f.bigHitches} (> 50 ms)  tâches longues ${r.longTasks.count}`);
  if (r.alloc) {
    lines.push(`allocations JS : ${r.alloc.kbPerSecond.toFixed(1)} Ko/s (${r.alloc.totalKb.toFixed(0)} Ko en ${r.config.duration} s) ; principales :`);
    for (const a of r.alloc.top.slice(0, 8)) lines.push(`  ${String(a.kb).padStart(8)} Ko  ${a.fn}`);
  }
  if (r.shaderPrograms) lines.push(`shaders : ${r.shaderPrograms.atStart} compilés avant la mesure, ${r.shaderPrograms.compiledDuringRun} compilés PENDANT le combat mesuré`);
  const s = r.split;
  lines.push(`calcul du jeu ${s.game.mean.toFixed(2)} ms (p95 ${s.game.p95.toFixed(2)})  soumission rendu ${s.renderSubmit.mean.toFixed(2)} ms (p95 ${s.renderSubmit.p95.toFixed(2)})  attente hors JS ${s.waitOutsideJs.mean.toFixed(2)} ms${s.gpuSync ? `  GPU (synchro) ${s.gpuSync.mean.toFixed(2)} ms` : ''}`);
  lines.push('sous-systèmes (ms/image, moyenne / p95 / pire) :');
  for (const [k, v] of Object.entries(r.subsystems)) lines.push(`  ${k.padEnd(18)} ${v.mean.toFixed(3)} / ${v.p95.toFixed(3)} / ${v.worst.toFixed(2)}`);
  const b = r.browser;
  lines.push(`navigateur : script ${b.scriptMsPerFrame.toFixed(2)} ms/i, layout ${b.layoutMsPerFrame.toFixed(3)} ms/i (${b.layoutsPerFrame.toFixed(2)}/i), styles ${b.styleMsPerFrame.toFixed(3)} ms/i (${b.styleRecalcsPerFrame.toFixed(2)}/i)`);
  lines.push(`tas JS ${r.heapMb.start.toFixed(1)} -> ${r.heapMb.end.toFixed(1)} Mo (max ${r.heapMb.max.toFixed(1)}), chutes GC ${r.heapMb.gcDrops}  canvas ${r.render.canvas}`);
  if (r.pilot) lines.push(`pilote : déplacements ${r.pilot.moves}, distance ${r.pilot.distance.toFixed(1)} m, coups ${r.pilot.attacks}, sauts ${r.pilot.jumps}, prises ${r.pilot.grabs}, esquives ${r.pilot.dodges}, pouvoirs ${r.pilot.powers}`);
  if (r.consoleErrors.length) lines.push(`ERREURS console : ${r.consoleErrors.length} — ${r.consoleErrors[0]}`);
  return lines.join('\n');
}

if (process.argv[1] && process.argv[1].endsWith('bench.mjs')) {
  const opts = parseArgs(process.argv);
  const r = await runBench(opts);
  const out = opts.out || path.join(HERE, 'results', `${opts.label}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(r, null, 1));
  console.log(formatResult(r));
  console.log(`-> ${out}`);
}
