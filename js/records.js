// Personal records: the best single-run numbers of this browser, shown under the run's numbers on the results screen. They only read
// a run's statistics (`ui.g.stats` in js/director.js): nothing here changes the game or the score.
import { GAME } from './cue.js';

const mmss = (s) => { const t = Math.floor(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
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

// what this browser remembers
const KEY = 'mc86.rec';
export function load() {
  const rec = {};
  try { const r = JSON.parse(localStorage.getItem(KEY) || '{}'); if (r && typeof r === 'object') for (const R of RECORDS) if (r[R.k] > 0) rec[R.k] = +r[R.k]; } catch (_) { /* not stored: they last for this visit */ }
  return rec;
}
export function saveRecords(rec) { try { localStorage.setItem(KEY, JSON.stringify(rec)); } catch (_) { /* not stored */ } }
