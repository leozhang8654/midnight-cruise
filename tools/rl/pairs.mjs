// Two controllers on the same roads, road by road: how much better is the first, and how sure is that?
//   node tools/rl/pairs.mjs DIR_A/sweep-runs.json:0.5 DIR_B/sweep-runs.json:1
// Each side is a file that train.mjs --sweep wrote and the margin to take from it (":rules" = the rule-based controller's
// runs in that file). For every kind of driver and overall it prints both marks and the mean difference with its standard
// error: the same road and driver on both sides, so the luck the two share cancels out. A difference under about twice
// its standard error may be luck.
import { readFileSync } from 'node:fs';

const side = (arg) => {
  const i = arg.lastIndexOf(':'), c = arg.slice(i + 1) === 'rules' ? -1 : +arg.slice(i + 1);
  const rows = JSON.parse(readFileSync(arg.slice(0, i), 'utf8')).filter((r) => r.c === c);
  if (i < 0 || !rows.length) throw new Error(`no runs at ${arg} (FILE:MARGIN or FILE:rules)`);
  return new Map(rows.map((r) => [`${r.k}|${r.seed}`, r]));
};
const [A, B] = process.argv.slice(2, 4).map(side);
const keys = [...A.keys()].filter((k) => B.has(k));
if (!keys.length) throw new Error('the two sides share no road');
const stat = (ks) => {
  const d = ks.map((k) => A.get(k).m - B.get(k).m), n = d.length, m = d.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, n - 1)), mean = (M) => ks.reduce((a, k) => a + M.get(k).m, 0) / n;
  return { n, a: mean(A), b: mean(B), alive: [A, B].map((M) => ks.reduce((a, k) => a + M.get(k).a, 0) / n), d: m, se: sd / Math.sqrt(n) };
};
const line = (name, s) => console.log(`${name.padEnd(10)} ${s.a.toFixed(1).padStart(6)} ${s.b.toFixed(1).padStart(6)}   ${((s.d >= 0 ? '+' : '') + s.d.toFixed(1)).padStart(6)} ± ${s.se.toFixed(1)}   alive ${s.alive[0].toFixed(2)} / ${s.alive[1].toFixed(2)}   (${s.n} roads)`);
console.log(`${''.padEnd(10)} ${'first'.padStart(6)} ${'second'.padStart(6)}   first − second ± standard error`);
const ORDER = ['novice', 'average', 'skilled', 'expert', 'daredevil', 'planner'], at = (k) => (ORDER.indexOf(k) + 1 || 99);
for (const k of [...new Set(keys.map((x) => x.split('|')[0]))].sort((x, y) => at(x) - at(y))) line(k, stat(keys.filter((x) => x.startsWith(`${k}|`))));
line('all', stat(keys));
