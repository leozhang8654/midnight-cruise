// Before / after report from the collected run statistics (server/ · GET /v1/export).
//   node tools/telemetry-report.mjs runs.ndjson            (public players; testers apart at the end)
// "Before" and "after" are the dda_ver the runs were played with (0 = the fixed climb). Only runs started at LV 0 count.
import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) { console.error('usage: node tools/telemetry-report.mjs runs.ndjson'); process.exit(1); }
const runs = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const pct = (a, n) => (n ? (100 * a / n).toFixed(0) + '%' : '—');
// 95 % interval of a share (Wilson), in percentage points
const ci = (a, n) => { if (!n) return ''; const z = 1.96, p = a / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d; return ` (${(100 * (c - h)).toFixed(0)}–${(100 * (c + h)).toFixed(0)})`; };
// a player's level: the skill rating 30 s into their first run (no rating by then: rookie)
const firstRun = new Map();
for (const r of runs) if (!firstRun.has(r.pid) || r.run_index < firstRun.get(r.pid).run_index) firstRun.set(r.pid, r);
const tierOf = (pid) => { const t = firstRun.get(pid)?.timeline; const at30 = t && t.find((p) => p[0] >= 30); const v = at30 && at30[2]; return v === null || v === undefined ? 'rookie' : v < 45 ? 'rookie' : v < 65 ? 'regular' : 'skilled'; };

function report(list, title) {
  const vers = [...new Set(list.map((r) => r.dda_ver ?? 0))].sort((a, b) => a - b);
  console.log(`\n${title}`);
  const rows = [['', ...vers.map((v) => (v ? `DDA v${v}` : 'fixed climb'))]];
  const by = (f) => vers.map((v) => f(list.filter((r) => (r.dda_ver ?? 0) === v)));
  rows.push(['players', ...by((L) => String(new Set(L.map((r) => r.pid)).size))]);
  rows.push(['runs', ...by((L) => String(L.length))]);
  // the main number: each player's first answer
  const firstAns = (L) => { const m = new Map(); for (const r of L) if (r.difficulty && (!m.has(r.pid) || r.run_index < m.get(r.pid).run_index)) m.set(r.pid, r); return [...m.values()]; };
  rows.push(['answers (players)', ...by((L) => String(firstAns(L).length))]);
  rows.push(['"just right"  ★', ...by((L) => { const A = firstAns(L), a = A.filter((r) => r.difficulty === 3).length; return pct(a, A.length) + ci(a, A.length); })]);
  rows.push(['too / a bit easy', ...by((L) => { const A = firstAns(L); return pct(A.filter((r) => r.difficulty <= 2).length, A.length); })]);
  rows.push(['too / a bit hard', ...by((L) => { const A = firstAns(L); return pct(A.filter((r) => r.difficulty >= 4).length, A.length); })]);
  rows.push(['skilled: easy', ...by((L) => { const A = firstAns(L).filter((r) => tierOf(r.pid) === 'skilled'); return pct(A.filter((r) => r.difficulty <= 2).length, A.length) + ` of ${A.length}`; })]);
  rows.push(['rookie runs over in 1st min', ...by((L) => { const R = L.filter((r) => tierOf(r.pid) === 'rookie' && r.end_cause !== 'quit'); return pct(R.filter((r) => r.duration_s < 60).length, R.length) + ` of ${R.length}`; })]);
  rows.push(['another run within 60 s', ...by((L) => { const R = L.filter((r) => r.gap_s !== null && r.gap_s !== undefined); return pct(R.filter((r) => r.gap_s <= 60).length, L.length); })]);
  rows.push(['median run (s)', ...by((L) => { const d = L.map((r) => r.duration_s).sort((a, b) => a - b); return d.length ? String(Math.round(d[d.length >> 1])) : '—'; })]);
  rows.push(['players by level r/g/s', ...by((L) => { const P = [...new Set(L.map((r) => r.pid))].map(tierOf); return ['rookie', 'regular', 'skilled'].map((t) => P.filter((x) => x === t).length).join(' / '); })]);
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  for (const r of rows) console.log(r.map((c, i) => String(c).padEnd(w[i] + 2)).join(''));
}
const lv0 = runs.filter((r) => r.start_lv === 0);
report(lv0.filter((r) => !r.tester), 'PUBLIC PLAYERS (runs from LV 0)');
if (lv0.some((r) => r.tester)) report(lv0.filter((r) => r.tester), 'TESTERS (runs from LV 0)');
console.log('\n★ main number: share of players whose first answer was JUST RIGHT (95 % interval). Under ~100 answers a side, only big changes mean anything.');
