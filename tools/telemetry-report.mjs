// Before / after report from the collected run statistics (server/ · GET /v1/export).
//   node tools/telemetry-report.mjs runs.ndjson            (public players; testers apart at the end)
// "Before" and "after" are what set the difficulty in a run: dda_ver 0 = the fixed climb, 1 = the rule-based controller
// (js/dda.js), 2 and up = the learned one (js/dda-rl.js), each of its trained networks (stats.policy) in a column of its own.
// (Runs in which the road speed was set another way than the game was played with at that version, the page's ?speed=, are
// kept apart too: stats.speed_mode, from dda_ver 6.)
// Only runs started at LV 0 count.
// The lower rows judge real runs the way training judges simulated ones (tools/rl/run.mjs: REWARD), from the hit times and knob
// changes in each summary (builds from 2026-12-21 on).
import { readFileSync } from 'node:fs';
import { GAME } from '../js/cue.js';

// the training's own measures when they are in this checkout (tools/rl/), or a copy of them as of 2026-12-22 (REWARD.VER 3)
let REWARD = { VER: 3, TAU: 60, ZONE: [0.5, 1.2], OVER: 3, END: 10, FLIP: 0.5, FLIP_T: 30, MOVE: 0.02 }, QUIET = 15, DECIDE = 5;
// what one decision point is worth: h = the hits of late as hits a minute; inside the zone 1; too hard falls to 0; too easy falls
// to `top`, which is how near the game already is to its hardest (0 … 1: the level against the cap, less the easing), so a
// driver nobody can trouble any further is not marked down for it
let ceilAt = () => GAME.lvCap;
let zone = (h, top = 0) => { const [a, b] = REWARD.ZONE; return h < a ? top + (1 - top) * h / a : h <= b ? 1 : Math.max(0, 1 - (h - b) / b); };
try {
  const m = await import('./rl/run.mjs'), { RL, ceilAt: c } = await import('../js/dda-rl.js'); if (c) ceilAt = c;
  if (m.REWARD) REWARD = m.REWARD; if (m.zone) zone = m.zone; QUIET = RL.QUIET ?? QUIET; DECIDE = RL.DECIDE ?? DECIDE;
} catch (_) { /* not merged yet: the copy above */ }
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
// One run, scored as a training run would be: at every decision point (each DECIDE s after the first QUIET s) the hits of late as
// hits a minute, in the "just right" zone or not; less the tapes used, the run's end and restless knobs.
// (Close to training's sum, not equal: the level comes from the 10 s timeline, a quit is not an ending, and a first run is
// judged from QUIET s like any other.) null: an older summary, without hit times.
function judge(r) {
  const S = r.stats, hits = S && S.hit_t;
  if (!Array.isArray(hits) || !(r.duration_s > QUIET)) return null;
  // the level and the easing at t seconds into the run
  const tl = [[0, r.start_lv || 0], ...(Array.isArray(r.timeline) ? r.timeline.filter((p) => Number.isFinite(p[1])) : [])];
  if (tl[tl.length - 1][0] < r.duration_s) tl.push([r.duration_s, Math.max(tl[tl.length - 1][1], r.end_lv || 0)]);
  const lvAt = (t) => { let i = 1; while (i < tl.length - 1 && tl[i][0] < t) i++; const [t0, a] = tl[i - 1], [t1, b] = tl[i]; return t1 > t0 ? a + (b - a) * Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : b; };
  const knobs = Array.isArray(S.knobs) ? S.knobs : [];
  // (the four parts of the easing where a run has them, else the one number for all of them; the supply made scarce counts as in training)
  const easeAt = (t) => { let e = [0, 0, 0, 0]; for (const k of knobs) { if (k[0] > t) break; e = k.length >= 7 ? k.slice(3, 7) : [k[2], k[2], k[2], k[2]]; } return 1 - (1 - (e[0] + e[1] + e[2] + Math.max(0, e[3])) / 4) * (1 - num(REWARD.SCARCE) * (1 - Math.max(0, -e[3]))); };
  let steps = 0, inZone = 0, easy = 0, hard = 0, score = 0;
  for (let t = QUIET; t <= r.duration_s; t += DECIDE) {
    let h = 0; for (const x of hits) if (x <= t) h += Math.exp(-(t - x) / REWARD.TAU);
    h *= 60 / REWARD.TAU; steps++;
    score += zone(h, Math.min(1, lvAt(t) / (t < num(REWARD.OPEN) ? Math.max(1, Math.min(GAME.lvCap, ceilAt(t, r.start_lv || 0))) : GAME.lvCap)) * (1 - easeAt(t)));   // (the opening is held against the fastest climb allowed: REWARD.OPEN in tools/rl/run.mjs)
    if (h < REWARD.ZONE[0]) easy++; else if (h > REWARD.ZONE[1]) hard++; else inZone++;
  }
  score -= num(REWARD.OVER) * (r.rewinds || 0) + (r.end_cause === 'quit' ? 0 : num(REWARD.END));
  let moves = 0, flips = 0; const last = [[0, -1e9], [0, -1e9]]; let was = [1, 0];
  for (const k of knobs) {
    [k[1] - was[0], k[2] - was[1]].forEach((d, i) => { if (!d) return; const m = Math.sign(d); moves++; if (last[i][0] && last[i][0] !== m && k[0] - last[i][1] < num(REWARD.FLIP_T, 30)) flips++; last[i] = [m, k[0]]; });
    was = [k[1], k[2]];
  }
  score -= num(REWARD.MOVE) * moves + num(REWARD.FLIP) * flips;
  return { steps, inZone, easy, hard, score, moves, flips, min: r.duration_s / 60, hits: hits.length };
}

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
  // a column for each thing that set the difficulty: the fixed climb, the rules, each trained network
  // (the road speed: with the level at dda_ver 6, and ahead of it on a clean streak from 7; a run that had it another way is not that game)
  const SPEED = ['speed by distance', 'speed with the level', 'speed ahead on a clean streak'];
  const keyOf = (r) => { const v = r.dda_ver ?? 0, p = r.stats && r.stats.policy, m = r.stats && r.stats.speed_mode, odd = v >= 6 && (m === 0 || m === 1 || m === 2) && m !== (v >= 7 ? 2 : 1); return v >= 2 ? `${v}|${p || '?'}${odd ? `|${m}` : ''}` : String(v); };
  const name = (k) => { const [v, p, m] = k.split('|'); return v === '0' ? 'fixed climb' : v === '1' ? 'rules v1' : `learned v${v} · ${p}${m === undefined ? '' : ` · ${SPEED[m]}`}`; };
  const vers = [...new Set(list.map(keyOf))].sort((a, b) => parseInt(a) - parseInt(b) || (a < b ? -1 : 1));
  console.log(`\n${title}`);
  const rows = [['', ...vers.map(name)]];
  const by = (f) => vers.map((v) => f(list.filter((r) => keyOf(r) === v)));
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
  // (where the speed runs ahead of the level on a clean streak: how far ahead it was when the run ended, in levels' worth)
  rows.push(['speed ahead at the end (levels), median', ...by((L) => { const d = L.map((r) => r.stats && r.stats.speed_lead).filter((v) => Number.isFinite(v)).sort((a, b) => a - b); return d.length ? `${d[d.length >> 1].toFixed(1)} of ${d.length}` : '—'; })]);
  rows.push(['players by level r/g/s', ...by((L) => { const P = [...new Set(L.map((r) => r.pid))].map(tierOf); return ['rookie', 'regular', 'skilled'].map((t) => P.filter((x) => x === t).length).join(' / '); })]);
  // as training sees it
  const J = (L) => L.map(judge).filter(Boolean), sum = (A, f) => A.reduce((n, x) => n + f(x), 0);
  rows.push(['— judged as in training —', ...vers.map(() => '')]);
  rows.push(['runs that can be judged', ...by((L) => String(J(L).length))]);
  rows.push(['hits a minute', ...by((L) => { const A = J(L), m = sum(A, (x) => x.min); return m ? (sum(A, (x) => x.hits) / m).toFixed(2) : '—'; })]);
  rows.push([`time "just right" (${REWARD.ZONE.join('–')} hits/min)  ◆`, ...by((L) => { const A = J(L); return pct(sum(A, (x) => x.inZone), sum(A, (x) => x.steps)); })]);
  rows.push(['time too easy / too hard', ...by((L) => { const A = J(L), n = sum(A, (x) => x.steps); return `${pct(sum(A, (x) => x.easy), n)} / ${pct(sum(A, (x) => x.hard), n)}`; })]);
  rows.push([`training score a minute (scoring v${REWARD.VER ?? 1})`, ...by((L) => { const A = J(L), m = sum(A, (x) => x.min); return m ? (sum(A, (x) => x.score) / m).toFixed(2) : '—'; })]);
  rows.push(['knob changes / turn-backs a run', ...by((L) => { const A = J(L); return A.length ? `${(sum(A, (x) => x.moves) / A.length).toFixed(1)} / ${(sum(A, (x) => x.flips) / A.length).toFixed(1)}` : '—'; })]);
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  for (const r of rows) console.log(r.map((c, i) => String(c).padEnd(w[i] + 2)).join(''));
}
const lv0 = runs.filter((r) => r.start_lv === 0);
report(lv0.filter((r) => !r.tester), 'PUBLIC PLAYERS (runs from LV 0)');
if (lv0.some((r) => r.tester)) report(lv0.filter((r) => r.tester), 'TESTERS (runs from LV 0)');
console.log('\n◆ what the learned controller is trained for, measured on real runs: the share of play time with the hits of late inside the zone.');
console.log('★ main number: share of players whose first answer was JUST RIGHT (95 % interval). Under ~100 answers a side, only big changes mean anything.');
