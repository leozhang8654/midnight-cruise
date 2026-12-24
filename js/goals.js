// Goals and personal records. One goal is up at a time, from a fixed ladder: a run that reaches it ticks it off, and the next run
// gets the next one. The records are the best single-run numbers of this browser. Both only read a run's statistics (`ui.g.stats`
// in js/director.js): nothing here changes the game or the score.
import { GAME } from './cue.js';

const mmss = (s) => { const t = Math.floor(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const num = (n) => Math.round(n).toLocaleString('en-US');
// what a run has of each thing a goal can ask for
export const VALUE = {
  passed: (S) => S.passed, cells: (S) => S.cells, near: (S) => S.near, bursts: (S) => S.bursts, chain: (S) => S.chain, time: (S) => S.time,
  dodges: (S) => S.dodges, mph: (S) => Math.round(S.vmax * GAME.mph), score: (S, score) => score, takedown: (S) => S.takedown, star: (S) => S.star,
};
// the ladder: [what is counted, how much of it, what the goal is called]. Every goal is for a single run.
export const GOALS = [
  ['passed', 30, 'PASS 30 VEHICLES'],
  ['cells', 40, 'COLLECT 40 ENERGY'],
  ['near', 3, 'MAKE 3 CLOSE CALLS'],
  ['bursts', 1, 'FIRE THE NITRO'],
  ['chain', 3, 'SMASH 3 IN ONE CHAIN'],
  ['time', 120, 'SURVIVE 2:00'],
  ['dodges', 5, 'DODGE 5 POLICE ATTACKS'],
  ['mph', 400, 'REACH 400 MPH'],
  ['score', 30000, 'SCORE 30,000'],
  ['takedown', 1, 'WRECK A POLICE CAR'],
  ['chain', 5, 'SMASH 5 IN ONE CHAIN'],
  ['time', 240, 'SURVIVE 4:00'],
  ['near', 15, 'MAKE 15 CLOSE CALLS'],
  ['dodges', 15, 'DODGE 15 POLICE ATTACKS'],
  ['star', 5, 'REACH FIVE STARS'],
  ['score', 80000, 'SCORE 80,000'],
  ['chain', 8, 'SMASH 8 IN ONE CHAIN'],
  ['takedown', 5, 'WRECK 5 POLICE CARS'],
  ['time', 420, 'SURVIVE 7:00'],
  ['score', 150000, 'SCORE 150,000'],
].map(([k, n, text]) => ({ k, n, text }));

// how far a run is towards a goal: { v, n, done, text } with the progress written the way the goal counts ("1:12 / 2:00", "7 / 15")
export function progress(goal, S, score) {
  const v = Math.max(0, VALUE[goal.k](S, score) || 0), done = v >= goal.n, w = goal.k === 'time' ? mmss : num;
  return { v, n: goal.n, done, text: `${w(Math.min(v, goal.n))} / ${w(goal.n)}` };
}

// the records: the best single-run numbers, each with how it is written on the results screen
export const RECORDS = [
  ['mph', (S) => Math.round(S.vmax * GAME.mph), (v) => String(v)],
  ['time', (S) => Math.floor(S.time), mmss],
  ['chain', (S) => S.chain, (v) => '×' + v],
  ['takedown', (S) => S.takedown, (v) => String(v)],
  ['bursts', (S) => S.bursts, (v) => String(v)],
].map(([k, of, show]) => ({ k, of, show }));
// Set a run against the records: returns { k: { best, isNew } } for the results screen (`best` is the record before this run, 0 when
// there was none; a first run sets the records without being called new) and brings `rec` up to date. True when anything changed.
export function setRecords(rec, S) {
  const out = {}; let changed = false;
  for (const R of RECORDS) {
    const v = R.of(S) || 0, best = +rec[R.k] || 0;
    out[R.k] = { best, isNew: best > 0 && v > best, show: R.show };
    if (v > best) { rec[R.k] = v; changed = true; }
  }
  return { out, changed };
}

// what this browser remembers: how many goals are ticked off, and the records
const K = { goal: 'mc86.goal', rec: 'mc86.rec' };
export function load() {
  let n = 0, rec = {};
  try { n = Math.max(0, Math.min(GOALS.length, +localStorage.getItem(K.goal) | 0)); } catch (_) { /* nothing stored: they last for this visit */ }
  try { const r = JSON.parse(localStorage.getItem(K.rec) || '{}'); if (r && typeof r === 'object') for (const R of RECORDS) if (r[R.k] > 0) rec[R.k] = +r[R.k]; } catch (_) { /* not stored */ }
  return { n, rec };
}
export function saveGoal(n) { try { localStorage.setItem(K.goal, String(n)); } catch (_) { /* not stored */ } }
export function saveRecords(rec) { try { localStorage.setItem(K.rec, JSON.stringify(rec)); } catch (_) { /* not stored */ } }
