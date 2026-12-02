// Compare deux résultats du banc d'essai (départ vs actuel) et affiche un tableau.
// Usage : node bench/compare.mjs results/depart.json results/actuel.json
import fs from 'fs';

const [a, b] = process.argv.slice(2).map((p) => JSON.parse(fs.readFileSync(p, 'utf8')));
const pct = (x, y) => (x === 0 ? '' : `${y < x ? '' : '+'}${(((y - x) / x) * 100).toFixed(0)} %`);
const row = (name, x, y, unit = 'ms', d = 2) => `| ${name} | ${x.toFixed(d)} ${unit} | ${y.toFixed(d)} ${unit} | ${pct(x, y)} |`;
const out = [];
out.push(`| Mesure | ${a.label} | ${b.label} | Écart |`, '|---|---|---|---|');
out.push(row('Images/s', a.frame.fps, b.frame.fps, 'i/s', 1));
out.push(row('Durée d\'image médiane', a.frame.median, b.frame.median));
out.push(row('p95', a.frame.p95, b.frame.p95));
out.push(row('p99', a.frame.p99, b.frame.p99));
out.push(row('Pire image', a.frame.worst, b.frame.worst, 'ms', 1));
out.push(row('Écart-type (régularité)', a.frame.stddev, b.frame.stddev));
out.push(`| À-coups | ${a.frame.hitches} | ${b.frame.hitches} | |`);
out.push(`| Gros à-coups (> 50 ms) | ${a.frame.bigHitches} | ${b.frame.bigHitches} | |`);
out.push(row('Calcul du jeu (moy.)', a.split.game.mean, b.split.game.mean, 'ms', 3));
out.push(row('Soumission du rendu (moy.)', a.split.renderSubmit.mean, b.split.renderSubmit.mean, 'ms', 3));
out.push(row('Attente hors JS (moy.)', a.split.waitOutsideJs.mean, b.split.waitOutsideJs.mean, 'ms', 2));
if (a.split.gpuSync && b.split.gpuSync) out.push(row('GPU synchronisé (moy.)', a.split.gpuSync.mean, b.split.gpuSync.mean));
const keys = new Set([...Object.keys(a.subsystems), ...Object.keys(b.subsystems)]);
for (const k of keys) {
  const x = a.subsystems[k] ? a.subsystems[k].mean : 0;
  const y = b.subsystems[k] ? b.subsystems[k].mean : 0;
  out.push(row(`  ${k}`, x, y, 'ms', 3));
}
out.push(row('Tas JS max', a.heapMb.max, b.heapMb.max, 'Mo', 1));
out.push(`| Passages GC (chutes du tas) | ${a.heapMb.gcDrops} | ${b.heapMb.gcDrops} | |`);
out.push(`| Canvas (pixels calculés) | ${a.render.canvas} | ${b.render.canvas} | |`);
console.log(out.join('\n'));
