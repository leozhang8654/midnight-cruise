// Simulated players with different styles, for the test bench (tools/sim/bench.mjs). They build on the human-limited driver
// in tools/human.mjs: the same planner (tools/bot.mjs, which reads the road the way the police do), seen through a driver's
// limits. A style is a set of knobs:
//   lag      seconds from deciding to the lane change (plus a little jitter)
//   lapse    chance that a move comes late by late[0]…late[1] seconds more
//   horizon  seconds of road ahead the driver reads (how far ahead they plan)
//   dare     moves at the last safe moment instead of as early as it is safe (close calls, chains)
//   nitro    'balanced' (to get a life back, or when the stock is full) · 'hoard' (only on the last life, and even then it waits a few seconds) ·
//            'eager' (as soon as there is a charge)
//   slip     chance per move of a fumble: the wrong way, a double tap, or a twitch back at once (each corrected after `lag`)
//   miss     chance a swipe does not register (a touch screen); the driver notices after `lag` and swipes again
//   learn    [from, to, n]: the driver starts as style `from` and becomes `to` over n attacks met (dodged or not)
//   swap     [from, to, s]: style `from` drives the first s seconds, then style `to` takes the wheel
// Everything random comes from the run's seed, so a run replays exactly.
import { Timeline } from '../../js/timeline.js';
import { GAME, TURBO } from '../../js/cue.js';
import { FS_STEP, threatGrid, searcher } from '../../js/foresight.js';
import { lvOf, easeIs } from '../../js/game.js';
import { plan } from '../bot.mjs';
import { SKILL } from '../human.mjs';

const S = SKILL;
export const STYLES = {
  // the four from tools/human.mjs, unchanged
  novice: { ...S.novice, nitro: 'balanced', note: '新手' },
  average: { ...S.average, nitro: 'balanced', note: '普通' },
  skilled: { ...S.skilled, nitro: 'balanced', note: '熟练' },
  expert: { ...S.expert, nitro: 'balanced', note: '专家' },
  // new styles
  quick: { lag: 0.21, lapse: 0.02, late: [0.2, 0.6], horizon: 1.5, nitro: 'balanced', note: '反应快但预判差' },
  planner: { lag: 0.40, lapse: 0.04, late: [0.3, 0.8], horizon: 4.0, nitro: 'balanced', note: '反应慢但规划好' },
  daredevil: { ...S.skilled, dare: true, nitro: 'eager', note: '爱擦车（最后一刻才躲）' },
  hoarder: { ...S.average, nitro: 'hoard', note: '囤氮气' },
  fumbler: { ...S.average, slip: 0.08, note: '常误操作' },
  learner: { learn: ['novice', 'expert', 30], nitro: 'balanced', note: '学得快（从新手学到专家）' },
  touch: { ...S.average, lag: S.average.lag + 0.06, miss: 0.06, nitro: 'balanced', note: '触屏' },
};
// how good each style is meant to be, for checking that an algorithm (or the skill observer) ranks them sensibly:
// 0 novice … 3 expert (the learner moves from 0 to 3)
export const TRUE_SKILL = { novice: 0, average: 1, skilled: 2, expert: 3, quick: 1.3, planner: 1.5, daredevil: 1.8, hoarder: 1, fumbler: 0.6, learner: 1.5, touch: 0.8 };

const rng32 = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const mix = (a, b, k) => ({ lag: a.lag + (b.lag - a.lag) * k, lapse: a.lapse + (b.lapse - a.lapse) * k, late: [a.late[0] + (b.late[0] - a.late[0]) * k, a.late[1] + (b.late[1] - a.late[1]) * k], horizon: a.horizon + (b.horizon - a.horizon) * k });
const ATTACK = new Set(['dodge', 'stumble', 'crash', 'bust']);
export const C0 = 1.9;      // where the run's cruise starts on the timeline (start 1.0, skip 1.5, 0.4 s fast-forward)

// Drive one run. opt.algo: a difficulty algorithm (see algos.mjs) · opt.lv: start level · opt.observe(tl, T): an onlooker.
// Returns the measures the bench reports.
export function drive(seed, secs, style, opt = {}) {
  const tl = new Timeline(), end = C0 + secs, rnd = rng32(seed * 2654435761 + 17), sk0 = typeof style === 'string' ? STYLES[style] : style;
  const lv0 = opt.lv || opt.algo?.start || 0;
  tl.add('start', 1, { seed, ...(lv0 ? { lv: lv0 } : {}) }); tl.add('skip', 1.5);
  const algo = opt.algo ? opt.algo.create({ seed, lv0 }) : null;
  let pend = [], last = 0, fireAt = 0, firstOver = null, final = null, rewinds = 0, reviveAt = 0, met = 0, gevAt = 0, nextAlgo = C0 + (algo?.every ?? 5), nextTrap = C0 + 1, trapped = 0, inTrap = false;
  const hitT = [], trapT = [], eases = [], lvAt = {}, marks = [30, 60, 120, 180, 300].filter((m) => m <= secs), paces = [];
  let sk = sk0.learn ? { ...S[sk0.learn[0]], ...sk0 } : sk0.swap ? { ...S[sk0.swap[0]], ...sk0 } : sk0;
  const queue = (t, d, fix = 0) => { pend.push({ t, d, fix }); pend.sort((a, b) => a.t - b.t); };
  for (let T = C0 + 0.05; T < end; T += FS_STEP) {
    const st = tl.stateAt(T);
    opt.observe?.(tl, T); algo?.sample?.(tl, T);
    for (const m of marks) if (lvAt[m] === undefined && T - C0 >= m) lvAt[m] = st.g ? +lvOf(st.g).toFixed(2) : null;
    // what happened since the last step: attacks met (for the learner), hits (for the bench)
    for (const e of tl.gameEvents(gevAt, T)) { if (ATTACK.has(e.k)) met++; if (e.k === 'stumble' || e.k === 'crash' || e.k === 'bust') hitT.push(e.t - C0); }
    gevAt = T;
    if (sk0.learn) { const [a, b, n] = sk0.learn; sk = { ...sk0, ...mix(S[a], S[b], Math.min(1, met / n)) }; }
    if (sk0.swap) sk = { ...sk0, ...S[T - C0 < sk0.swap[2] ? sk0.swap[0] : sk0.swap[1]] };      // (someone else takes the wheel at that second)
    if (st.over) {
      if (firstOver === null) firstOver = st.overT - C0;
      if (st.tapes > 0) { if (!reviveAt) reviveAt = st.overT + 1.2; if (T >= reviveAt) { tl.add('revive', T); rewinds++; reviveAt = 0; pend = []; } continue; }
      final = st.overT - C0; break;
    }
    // the difficulty algorithm decides every `every` seconds
    if (algo && T >= nextAlgo) {
      nextAlgo = T + algo.every;
      const r = algo.decide({ tl, T, t: T - C0, st, g: st.g, lv: lvOf(st.g), hits: hitT });
      if (r && Number.isFinite(r.rate) && r.rate !== st.g.lvR) { tl.add('pace', T, { rate: r.rate }); paces.push([+(T - C0).toFixed(2), r.rate]); }
      if (r && Number.isFinite(r.speed) && r.speed !== st.g.spR) tl.add('speed', T, { rate: r.speed });       // (the pace of the road speed: the learned controller sets it with the level's)
      if (r && r.ease !== undefined && !easeIs(st.g, r.ease)) { tl.add('ease', T, { e: r.ease }); eases.push(Array.isArray(r.ease) ? [+(T - C0).toFixed(2), +((r.ease[0] + r.ease[1] + r.ease[2]) / 3).toFixed(3), r.ease.slice()] : [+(T - C0).toFixed(2), r.ease]); }   // (the easing of the road as one number; its four parts if they were set apart)
    }
    if (T < st.hold) continue;
    const g = st.g, tb = tl.turboAt(T);
    // was there any way out from here, for a driver with perfect reflexes? (a check on the game, not on the driver)
    if (T >= nextTrap) {
      nextTrap = T + 0.25;
      const safe = !!tb || g.inv > g.gt;
      if (!safe) { const grid = threatGrid(g, st.vel, { horizon: 1.5 }), { go } = searcher(grid, Math.round(0.3 / FS_STEP)); const now = go(0, st.lane).reach < grid.K; if (now && !inTrap) { trapped++; trapT.push(+(T - C0).toFixed(2)); } inTrap = now; } else inTrap = false;
    }
    // the nitro
    const want = sk.nitro === 'eager' ? g.nstock > 0 : sk.nitro === 'hoard' ? g.nstock > 0 && g.lives < 2 && (g.nstock >= GAME.nitroMax || rnd() < 0.02) : g.nstock > 0 && (g.lives < 2 || g.nstock >= GAME.nitroMax);
    if (!tb && want) { if (!fireAt) fireAt = T + sk.lag + 0.15; if (T >= fireAt) { tl.add('turbo', T); fireAt = 0; } } else fireAt = 0;
    // moves already decided on
    if (pend.length) {
      if (T >= pend[0].t) {
        const p = pend.shift();
        if (sk.miss && !p.fix && rnd() < sk.miss) queue(T + sk.lag, p.d, 1);   // the swipe did not register: try again
        else { tl.add('lane', T, { dir: p.d }); last = T; }
      }
      continue;
    }
    if ((tb && tb.u < TURBO.sustain - 0.3) || T - last < 0.28) continue;
    const safe = tb ? Math.max(0, TURBO.sustain + TURBO.recover * GAME.nitroTail + GAME.nitroGrace - tb.u - 0.15) : 0;
    const r = plan(st, { horizon: sk.horizon, tSwitch: 0.34, late: !!sk.dare, ...(safe ? { safe } : {}) });
    if (r.moves.length && r.moves[0].k === 0) {
      const t = T + sk.lag + (rnd() - 0.5) * 0.06 + (rnd() < sk.lapse ? sk.late[0] + rnd() * (sk.late[1] - sk.late[0]) : 0), d = r.moves[0].d;
      if (sk.slip && rnd() < sk.slip) {
        const f = rnd(), back = t + sk.lag * 0.8;
        if (f < 0.4) { queue(t, -d); queue(back, d); queue(back + 0.12, d); }     // the wrong way, then twice the right way
        else if (f < 0.7) { queue(t, d); queue(t + 0.1, d); queue(back + 0.1, -d); }   // a double tap, then back one
        else { queue(t, d); queue(t + 0.15, -d); queue(back + 0.15, d); }           // a twitch back at once, then over again
      } else queue(t, d);
    }
  }
  const stop = Math.min(end, C0 + (final ?? secs)), g = tl.stateAt(stop).g, ev = tl.gameEvents(0, stop);
  for (const m of marks) if (lvAt[m] === undefined) lvAt[m] = final === null && m === secs ? +lvOf(g).toFixed(2) : null;      // (null: the run ended before then)
  return {
    firstOver, final, rewinds, hits: hitT.length, hitBy: ev.filter((e) => e.k === 'stumble' || e.k === 'crash' || e.k === 'bust').map((e) => e.by || e.k),
    nitros: ev.filter((e) => e.k === 'nitro').length, score: Math.round(g.score), lvEnd: +lvOf(g).toFixed(2), lvAt, paces, eases, trapped, trapT, hitT: hitT.map((t) => +t.toFixed(2)), stars: ev.filter((e) => e.k === 'star' && e.up).map((e) => [+(e.t - C0).toFixed(2), e.n]), met,
    algoOut: algo?.result?.() ?? null,
  };
}
