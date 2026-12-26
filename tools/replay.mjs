// Play a tester's recorded run again from its inputs (stats.inputs of a run summary: see js/telemetry.js), in the same
// fixed-step simulation the game runs on, and tell whether it came out as it did in the browser.
//
//   node tools/replay.mjs runs.ndjson            one line per run that carries inputs: the same again, or where it differs
//
// As a module: replay(inputs) → { tl, T0, timeOf(k), end } with the timeline ready to be stepped (tl.stateAt(timeOf(k)),
// only ever forwards), for whoever wants to look at what the driver saw when each key was pressed.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Timeline, DT } from '../js/timeline.js';
import { SKIP_FF } from '../js/cue.js';

// the seed to start a session with so that its first run gets the seed `rs` (js/timeline.js: runSeed, undone)
const inv32 = (a) => { let x = a; for (let i = 0; i < 5; i++) x = Math.imul(x, 2 - Math.imul(a, x)); return x | 0; };
export const seedFor = (rs) => (Math.imul((rs - (0xC2B2AE35 | 0)) | 0, inv32(0x85EBCA6B | 0)) ^ 0x9E3779B9) | 0;

const GAP = 647;
// (the one run of the session played here begins at the same moment as it did, to the last digit)
class Again extends Timeline { _derive() { const d = super._derive(); if (d.segs[0] && this.C0 !== undefined) d.segs[0].C = this.C0; return d; } }
export function replay(inp) {
  if (!inp || inp.v !== 1) throw new Error('not a run with inputs (stats.inputs, v 1)');
  const tl = new Again();
  const [C, vel, thr, thrA, x, xv, laneS] = inp.s, n0 = inp.n0;
  // the simulation's own step times (a running sum, as it keeps it): the run begins with step n0, at t0
  const times = [0];
  const tAt = (n) => { while (times.length <= n) times.push(times[times.length - 1] + DT); return times[n]; };
  const T0 = tAt(n0), timeOf = (k) => tAt(n0 + k);
  if (T0 !== inp.t0 || !(C <= T0 && C > T0 - DT - 1e-9 && C >= 1)) throw new Error('the run does not begin where it says');
  tl.C0 = C;
  tl.add('start', C - SKIP_FF - 0.5, { seed: seedFor(inp.seed), ...(inp.lv0 ? { lv: inp.lv0 } : {}) });
  tl.add('skip', C - SKIP_FF);
  for (let T = 600; T < T0; T += 600) tl.stateAt(T);
  tl.stateAt(T0);                                    // … up to the step the run begins with, then the car as it stood
  if (tl._T !== T0) throw new Error('the run does not begin where it should');
  Object.assign(tl._st, { vel, thr, thrA, x, xv, laneS });
  const evs = [];
  let k = 0;
  for (let i = 0; i + 1 < inp.l.length; i += 2) {
    const v = parseInt(inp.l.slice(i, i + 2), 36);
    if (v === 1295) { k += GAP; continue; }
    k += v >> 1; evs.push([k, 0, 'lane', { dir: v & 1 ? 1 : -1 }]);
  }
  for (const [ke, ty, a] of inp.e) {
    if (ty === 't') evs.push([ke, 1, 'turbo', {}, a]);
    else if (ty === 'p') evs.push([ke, 1, 'pause', { on: !!a }]);
    else if (ty === 'r') evs.push([ke, 1, 'revive', {}]);
    else if (ty === 'pace') evs.push([ke, 1, 'pace', { rate: a }]);
    else if (ty === 'speed') evs.push([ke, 1, 'speed', { rate: a }]);
    else if (ty === 'ease') evs.push([ke, 1, 'ease', { e: a }]);
  }
  evs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [ke, , ty, data, at] of evs) tl.add(ty, at !== undefined && at <= timeOf(ke) && at > timeOf(ke - 1) ? at : timeOf(ke), data);
  return { tl, T0, timeOf, end: timeOf(inp.n) };
}

// Is the run played again the run that was sent? (the summary's numbers are the game's after exactly inputs.n steps)
const r1 = (v) => Math.round(v * 10) / 10;
export function check(rec) {
  const inp = rec.stats && rec.stats.inputs;
  const { tl, T0, end } = replay(inp);
  const st = tl.stateAt(end), g = st.g, s = rec.stats, diff = [];
  const same = (name, a, b) => { if (a !== b) diff.push(`${name} ${b} (was ${a})`); };
  same('score', rec.score, Math.floor(g.score)); same('seconds', rec.duration_s, r1(g.gt)); same('level', rec.end_lv, g.lvN | 0); same('lives', rec.lives_left, g.lives);
  same('passed', s.passed, g.passed); same('near', s.near, g.near); same('cells', s.cells, g.cells); same('bursts', s.bursts, g.bursts); same('dodges', s.dodges, g.dodges);
  const hits = tl.gameEvents(T0, end).filter((e) => e.k === 'stumble' || e.k === 'crash' || e.k === 'bust').length;
  if (s.hit_t && s.hit_t.length < 150) same('hits', s.hit_t.length, hits);
  return { ok: !diff.length, diff, g, cut: inp.cut ?? null, hits };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const file = process.argv[2];
  if (!file) { console.log('usage: node tools/replay.mjs runs.ndjson'); process.exit(1); }
  let n = 0, good = 0;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let rec; try { rec = JSON.parse(line); } catch (_) { continue; }
    for (const k of ['stats']) if (typeof rec[k] === 'string') { try { rec[k] = JSON.parse(rec[k]); } catch (_) { /* as it is */ } }
    if (!rec.stats || !rec.stats.inputs) continue;
    n++;
    let r; try { r = check(rec); } catch (e) { r = { ok: false, diff: [String(e.message)] }; }
    if (r.ok) good++;
    console.log(`run ${rec.run_index ?? n} · rev ${rec.game_rev} · ${rec.duration_s} s · score ${rec.score} · ${r.cut ? 'cut short · ' : ''}${r.ok ? 'the same again' : 'differs: ' + r.diff.join(', ')}`);
  }
  console.log(`${good} of ${n} runs with inputs came out the same`);
}
