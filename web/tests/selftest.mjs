// Port de « --selftest » (scripts/main.gd) : simule des combats IA contre IA sans rendu,
// vérifie les règles (positions, vie, blocages), le mode entraînement, et la cohérence
// des données. Affiche le même rapport JSON que Godot ; code de sortie 1 si anomalie.
//
// Usage : node tests/selftest.mjs [--seed N]
//   Par défaut, graine fixe (rapport reproductible) ; --seed random pour une graine au hasard.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Roster } from '../src/data/roster.js';
import { GRAB_SEQS } from '../src/data/grabs.js';
import { Match, Phase } from '../src/logic/match.js';
import { STATE_NAMES } from '../src/logic/fighter.js';
import { LEVEL_NAMES } from '../src/logic/ai.js';

const SYSTEM_ANIMS = ['ult_rush', 'cast_push', 'cast_ground', 'transform', 'pin_atk', 'pinned', 'getup', 'lying',
  'knock_fly', 'ko_fall', 'dodge', 'dodge_back', 'defeat'];

function parseSeed() {
  const i = process.argv.indexOf('--seed');
  if (i < 0) return 243;
  const v = process.argv[i + 1];
  if (v === 'random') return (Math.random() * 4294967296) >>> 0;
  return Number(v) >>> 0;
}

/** Charge AnimLib (rendu) s'il existe, pour valider les animations référencées. */
async function loadHasAnim() {
  const url = new URL('../src/render/anim-lib.js', import.meta.url);
  if (!existsSync(fileURLToPath(url))) {
    console.warn('AVERTISSEMENT : src/render/anim-lib.js absent, validation des animations sautée');
    return null;
  }
  try {
    const mod = await import(url.href);
    const lib = mod.AnimLib ?? mod.default ?? mod;
    const has = lib.hasAnim ?? mod.hasAnim;
    if (typeof has !== 'function') {
      console.warn('AVERTISSEMENT : anim-lib.js n\'exporte pas hasAnim, validation des animations sautée');
      return null;
    }
    return (id) => has.call(lib, id);
  } catch (e) {
    console.warn(`AVERTISSEMENT : anim-lib.js n'a pas pu être chargé (${e.message}), validation des animations sautée`);
    return null;
  }
}

/**
 * Cohérence des données : chaque coup référence une animation existante,
 * chaque enchaînement un coup existant, chaque prise ses deux animations.
 */
function validateData(hasAnim) {
  const out = [];
  for (const d of Roster.all()) {
    for (const id in d.moves) {
      const m = d.moves[id];
      if (hasAnim && !hasAnim(m.anim)) out.push(`${d.id}/${id} : animation ${m.anim} absente`);
      else if (m.totalFrames() <= 0) out.push(`${d.id}/${id} : frame data invalide`);
      for (const a in m.chain) {
        if (!(m.chain[a] in d.moves)) out.push(`${d.id}/${id} : enchaînement vers ${m.chain[a]} inexistant`);
      }
    }
    if (d.playable) {
      if (hasAnim) {
        for (const a of [d.introAnim, d.victoryAnim]) {
          if (!hasAnim(a)) out.push(`${d.id} : animation ${a} absente`);
        }
      }
      if (d.power == null || !d.power.implemented) out.push(`${d.id} : pouvoir non implémenté`);
    }
  }
  if (hasAnim) {
    for (const k in GRAB_SEQS) {
      const sq = GRAB_SEQS[k];
      for (const a of [sq.atkAnim, sq.defAnim]) {
        if (!hasAnim(a)) out.push(`prise ${k} : animation ${a} absente`);
      }
    }
    for (const a of SYSTEM_ANIMS) {
      if (!hasAnim(a)) out.push(`animation système ${a} absente`);
    }
  }
  return out;
}

/** JSON à clés triées et indenté (comme JSON.stringify(x, "  ") de Godot). */
function sortedJson(v) {
  const sort = (x) => {
    if (Array.isArray(x)) return x.map(sort);
    if (x && typeof x === 'object') {
      const o = {};
      for (const k of Object.keys(x).sort()) o[k] = sort(x[k]);
      return o;
    }
    return x;
  };
  return JSON.stringify(sort(v), null, '  ');
}

const fmtPos = (p) => `(${p.x.toFixed(3)}, ${p.y.toFixed(3)}, ${p.z.toFixed(3)})`;

async function main() {
  const baseSeed = parseSeed();
  const hasAnim = await loadHasAnim();
  const problems = validateData(hasAnim);
  for (const pb of problems) console.log('DONNÉES: ' + pb);

  const results = {};
  const t0 = performance.now();
  let totalTicks = 0;
  let errors = 0;
  let maxUs = 0;
  let sumUs = 0;
  let n = 0;
  for (const lv of [[0, 3], [1, 1], [3, 0], [2, 2]]) {
    for (const pair of [['mokonzi', 'nkosi'], ['nkosi', 'mokonzi']]) {
      for (let rep = 0; rep < 3; rep++) {
        const m = new Match({
          p1: Roster.byId(pair[0]), p2: Roster.byId(pair[1]), ai1Level: lv[0], ai2Level: lv[1],
          headless: true, seed: (baseSeed + 1000 * n++) >>> 0,
        });
        let done = false;
        let res = null;
        m.events.on('finished', (r) => { done = true; res = r; });
        let guard = 0;
        while (!done && guard < 60 * 60 * 8) {
          m.step();
          guard += 1;
          for (const ft of m.fighters) {
            const p = ft.position;
            if (Number.isNaN(p.x) || Math.abs(p.x) > 3.5 || Math.abs(p.z) > 3.5 || ft.hp < 0.0
              || ft.hp > ft.data.maxHp + 0.01) {
              errors += 1;
              console.log(`ANOMALIE tick=${guard} f=${ft.index} state=${STATE_NAMES[ft.state]} pos=${fmtPos(p)} hp=${ft.hp.toFixed(1)}`);
            }
          }
        }
        if (!done) {
          const [a, b] = m.fighters;
          console.log(`BLOCAGE phase=${m.phase} t=${m.phaseT} states=${STATE_NAMES[a.state]}/${STATE_NAMES[b.state]} `
            + `hp=${a.hp.toFixed(1)}/${b.hp.toFixed(1)} wins=[${m.wins}] timer=${m.timerFrames}`);
        }
        totalTicks += guard;
        sumUs += m.logicUsecTotal;
        maxUs = Math.max(maxUs, m.logicUsecMax);
        const key = `IA${lv[0]} vs IA${lv[1]}`;
        if (!(key in results)) results[key] = { p1_wins: 0, p2_wins: 0, timeouts: 0, reasons: {} };
        const r = results[key];
        if (res === null) {
          r.timeouts += 1;
        } else {
          r[res.p1Won ? 'p1_wins' : 'p2_wins'] += 1;
          r.reasons[res.reason] = (r.reasons[res.reason] ?? 0) + 1;
          for (const k of ['hits', 'grabs', 'powers', 'parries', 'transforms', 'ults']) {
            r[k] = (r[k] ?? 0) + res.stats[k][0] + res.stats[k][1];
          }
        }
      }
    }
  }

  // mode entraînement : ne doit jamais se terminer, la vie se régénère
  const tm = new Match({
    p1: Roster.byId('mokonzi'), p2: Roster.byId('nkosi'), ai1Level: 3, ai2Level: 3,
    training: true, headless: true, seed: (baseSeed + 99991) >>> 0,
  });
  let trainingOk = true;
  tm.events.on('finished', () => { trainingOk = false; });
  for (let i = 0; i < 60 * 60 * 3; i++) {
    tm.step();
    if (tm.phase !== Phase.FIGHT && i > 200) trainingOk = false;
  }
  if (!trainingOk) {
    errors += 1;
    console.log(`ANOMALIE entraînement : le match s'est terminé (phase ${tm.phase})`);
  }

  errors += problems.length;
  const report = {
    training_ok: trainingOk, results, errors, data_problems: problems.length, ticks: totalTicks,
    avg_logic_us_per_tick: sumUs / Math.max(1, totalTicks), max_logic_us: maxUs,
    wall_ms: Math.round(performance.now() - t0),
  };
  console.log('SELFTEST ' + sortedJson(report));

  // Résumé lisible (écart de niveau des IA)
  const line = (key, a, b) => {
    const r = results[key];
    console.log(`  ${LEVEL_NAMES[a]} (J1) contre ${LEVEL_NAMES[b]} (J2) : ${r.p1_wins} - ${r.p2_wins}`
      + (r.timeouts ? ` (${r.timeouts} sans fin)` : ''));
  };
  console.log(`Graine ${baseSeed}, animations ${hasAnim ? 'vérifiées' : 'non vérifiées'}`);
  line('IA3 vs IA0', 3, 0);
  line('IA0 vs IA3', 0, 3);
  line('IA2 vs IA2', 2, 2);
  line('IA1 vs IA1', 1, 1);
  console.log(errors === 0 ? 'SELFTEST OK : 0 anomalie' : `SELFTEST ÉCHEC : ${errors} anomalie(s)`);
  process.exitCode = errors === 0 ? 0 : 1;
}

main();
