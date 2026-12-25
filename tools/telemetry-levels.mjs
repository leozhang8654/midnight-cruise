// How often do real players get hit, level by level? From the collected run statistics (server/ · GET /v1/export).
//   node tools/telemetry-levels.mjs runs.ndjson [--since 2026-12-23]
// The simulated drivers the difficulty controller is trained on get hit only a little more often on a hard level than on
// an easy one (a middling one, held at a level with no easing: 0.8 hits a minute at levels 0–4, 1.1 at levels 10–18), while
// one kind of driver differs from another twenty-five times over. If real players are like that, the level is a weak
// lever; if their hits rise steeply with the level, the simulated drivers are wrong and want fitting to these numbers.
// A run that climbs overstates what the level alone does (its first seconds are free of traffic, its later minutes carry
// more police), so what real runs show is to be set beside simulated runs summed the same way: the last line printed
// gives those, for the fixed climb from level 0. This prints what the runs say:
//   · hits a minute of play in each band of levels, all runs together (better players reach the high bands, so this alone
//     says little about what the level does)
//   · the same within players: for everyone with enough play both low and high, their own hits a minute high against low
//   · the same within runs: the first part of a run against its later part, for runs that climbed
// Only totals are printed: no player or run is named. Stands alone (nothing imported), so it runs from any folder.
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2), file = args.find((a) => !a.startsWith('--')), opt = (k, d) => { const i = args.indexOf(`--${k}`); return i < 0 ? d : args[i + 1]; };
if (!file) { console.error('usage: node tools/telemetry-levels.mjs runs.ndjson [--since YYYY-MM-DD] [--min-minutes 3]'); process.exit(1); }
const SINCE = opt('since', null), MIN = +opt('min-minutes', 3), BANDS = [[0, 3], [3, 7], [7, 12], [12, 17], [17, Infinity]], LOW = 5, HIGH = 10;
const bandOf = (lv) => BANDS.findIndex(([a, b]) => lv >= a && lv < b), name = ([a, b]) => (b === Infinity ? `${a}+` : `${a}–${b}`);
const all = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
const day = (r) => String(r.day ?? r.started_at ?? r.received_at ?? '').slice(0, 10);          // (the export gives each run its day)
const runs = all.filter((r) => !SINCE || !day(r) || day(r) >= SINCE);

// one run → for each second of play the level then, and the level at each hit (null: a summary without hit times or a timeline)
function trace(r) {
  const S = r.stats, hits = S && S.hit_t, dur = r.duration_s;
  if (!Array.isArray(hits) || !(dur > 20)) return null;
  const tl = [[0, r.start_lv || 0], ...(Array.isArray(r.timeline) ? r.timeline.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])).map((p) => [p[0], p[1]]) : [])];
  if (tl.length < 2 && !Number.isFinite(r.end_lv)) return null;
  if (tl[tl.length - 1][0] < dur) tl.push([dur, Number.isFinite(r.end_lv) ? r.end_lv : tl[tl.length - 1][1]]);
  const lvAt = (t) => { let i = 1; while (i < tl.length - 1 && tl[i][0] < t) i++; const [t0, a] = tl[i - 1], [t1, b] = tl[i]; return t1 > t0 ? a + (b - a) * Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : b; };
  // (the easing, where the run has it: a level that is eased is not the level it says)
  const knobs = Array.isArray(S.knobs) ? S.knobs : [], easeAt = (t) => { let e = 0; for (const k of knobs) { if (k[0] > t) break; e = k.length >= 7 ? (k[3] + k[4] + k[5]) / 3 : k[2] || 0; } return e; };
  const secs = []; for (let t = 0.5; t < dur; t += 1) secs.push([lvAt(t), easeAt(t)]);
  return { secs, hits: hits.filter((t) => t >= 0 && t <= dur).map((t) => [lvAt(t), easeAt(t), t]), dur };
}
const who = (r) => (r.tester ? 'testers' : 'public');
const ctl = (r) => { const v = r.dda_ver ?? 0; return v === 0 ? 'fixed climb' : v === 1 ? 'rules' : 'learned'; };
const rate = (h, m) => (m >= 0.5 ? (h / m).toFixed(2) : '—'), pad = (s, n) => String(s).padStart(n);

console.log(`${runs.length} runs${SINCE ? ` since ${SINCE}` : ''} (${all.length} in the file) · ${new Set(runs.map((r) => r.pid)).size} players · ${runs.filter((r) => r.tester).length} tester runs`);
const T = runs.map((r) => ({ r, t: trace(r) })).filter((x) => x.t);
console.log(`${T.length} runs carry hit times and levels · ${(T.reduce((s, x) => s + x.t.dur, 0) / 60).toFixed(0)} minutes of play · ${T.reduce((s, x) => s + x.t.hits.length, 0)} hits`);
for (const c of ['fixed climb', 'rules', 'learned']) { const a = T.filter((x) => ctl(x.r) === c); if (a.length) console.log(`  ${c.padEnd(12)} ${pad(a.length, 5)} runs · ${pad(new Set(a.map((x) => x.r.pid)).size, 4)} players · ${pad((a.reduce((s, x) => s + x.t.dur, 0) / 60).toFixed(0), 5)} min`); }

for (const group of ['public', 'testers']) {
  const G = T.filter((x) => who(x.r) === group); if (!G.length) continue;
  console.log(`\n${group.toUpperCase()} · ${G.length} runs · ${new Set(G.map((x) => x.r.pid)).size} players`);
  // 1. all runs together, by band of levels (and apart: the play with no easing on)
  for (const [tag, keep] of [['all play', () => true], ['play with no easing on', (e) => e === 0]]) {
    const min = BANDS.map(() => 0), hit = BANDS.map(() => 0), ppl = BANDS.map(() => new Set());
    for (const { r, t } of G) { for (const [lv, e] of t.secs) if (keep(e)) { const b = bandOf(lv); min[b] += 1 / 60; ppl[b].add(r.pid); } for (const [lv, e] of t.hits) if (keep(e)) hit[bandOf(lv)]++; }
    console.log(`  ${tag}: hits a minute by level`);
    console.log('    levels      ' + BANDS.map((b) => pad(name(b), 9)).join(''));
    console.log('    hits/min    ' + BANDS.map((_, i) => pad(rate(hit[i], min[i]), 9)).join(''));
    console.log('    minutes     ' + BANDS.map((_, i) => pad(min[i].toFixed(0), 9)).join(''));
    console.log('    players     ' + BANDS.map((_, i) => pad(ppl[i].size, 9)).join(''));
  }
  // 2. within players: their own play under level LOW against their own play from level HIGH on
  const P = new Map();
  for (const { r, t } of G) { const p = P.get(r.pid) || { lo: [0, 0], hi: [0, 0] }; P.set(r.pid, p); for (const [lv] of t.secs) { if (lv < LOW) p.lo[1] += 1 / 60; else if (lv >= HIGH) p.hi[1] += 1 / 60; } for (const [lv] of t.hits) { if (lv < LOW) p.lo[0]++; else if (lv >= HIGH) p.hi[0]++; } }
  const both = [...P.values()].filter((p) => p.lo[1] >= MIN && p.hi[1] >= MIN);
  if (both.length) {
    const lo = both.reduce((s, p) => s + p.lo[0], 0) / both.reduce((s, p) => s + p.lo[1], 0), hi = both.reduce((s, p) => s + p.hi[0], 0) / both.reduce((s, p) => s + p.hi[1], 0);
    const up = both.filter((p) => p.hi[0] / p.hi[1] > p.lo[0] / p.lo[1]).length;
    console.log(`  within players (${both.length} with ${MIN}+ min both under level ${LOW} and from level ${HIGH} on): ${lo.toFixed(2)} hits a minute low, ${hi.toFixed(2)} high${lo > 0 ? ` (×${(hi / lo).toFixed(2)})` : ''} · hit more often high than low: ${up} of ${both.length}`);
  } else console.log(`  within players: nobody has ${MIN}+ min both under level ${LOW} and from level ${HIGH} on`);
  // 3. within runs: a run that climbed at least 6 levels, its first third against its last third
  const C = G.filter(({ t }) => t.dur >= 90 && t.secs[t.secs.length - 1][0] - t.secs[0][0] >= 6);
  if (C.length) {
    let a = [0, 0, 0], b = [0, 0, 0];
    for (const { t } of C) { const n = t.secs.length, k = Math.floor(n / 3); a[1] += k / 60; b[1] += k / 60; a[2] += t.secs.slice(0, k).reduce((s, x) => s + x[0], 0); b[2] += t.secs.slice(n - k).reduce((s, x) => s + x[0], 0); for (const h of t.hits) { if (h[2] < k) a[0]++; else if (h[2] >= n - k) b[0]++; } }
    console.log(`  within runs (${C.length} runs that climbed 6+ levels): first third ${rate(a[0], a[1])} hits a minute at level ${(a[2] / (a[1] * 60)).toFixed(1)} on average, last third ${rate(b[0], b[1])} at level ${(b[2] / (b[1] * 60)).toFixed(1)}`);
  } else console.log('  within runs: no run climbed 6+ levels');
}
// (measured 2026-12-25 at game revision 53: 20 roads a kind on the fixed climb, 30 runs a side at held levels 0, 2, 4 against 10, 14, 18)
console.log(`\nFor comparison, simulated drivers on the fixed climb from level 0, summed the same way: hits a minute under level ${LOW} → from level ${HIGH} on: novice 1.6 → 3.2 · average 0.7 → 1.1 · skilled 0.2 → 0.4 · expert 0.0 → 0.2 · daredevil 1.3 → 2.1 · planner 0.5 → 1.0.`);
console.log('(Held at one level with no easing the same drivers go 2.0 → 2.5 · 0.8 → 1.1 · 0.3 → 0.4 · 0.1 → 0.2 · 0.9 → 1.4 · 0.9 → 1.1: a run that climbs overstates what the level alone does.)');
