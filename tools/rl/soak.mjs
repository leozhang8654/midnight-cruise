// Fairness soak with the learned controller at the knobs. (tools/bot.mjs soaks the plain game, or one whose events were made
// beforehand; here js/dda-rl.js decides as it does in the game, the level, the easing and the road speed, while the same
// look-ahead bot drives.) The bot fires the nitro whenever it is charged, which is what takes a long run furthest: with the
// speed running ahead of the level on clean streaks the car passes 1,900 MPH in twenty minutes.
//   node tools/rl/soak.mjs                                # 12 roads of 20 minutes, as the game is played
//   node tools/rl/soak.mjs --speed 1 --secs 300 --n 60    # the speed with the level and no more: 60 roads of 5 minutes
//   --speed 0|1|2  how the road speed is set (speedPace in js/dda-rl.js) · --ctl 0  no controller, the plain game
//   --lv  the level a run starts at (1, as RL.START) · --nitro 0  the nitro is never fired · --from  the first road
//   (road k has the seed 7000 + 7919 k) · --json  one line for each run and nothing else
// It prints each hit (what hit the car, at what road speed and level, how long after a nitro burst was fired) and how much
// faster than the road speed the car still is at the moment a burst's protection ends, by road speed: a burst has to be over
// by then, at any speed (GAME.nitroShed).
// The bot's forecast is more cautious than the game's collisions, so now and then it is hit where a way through was there:
// about once in ten hours of driving when this was written, with the speed ahead of the level and with the speed kept to the
// level alike. What to look for is a way of setting the knobs that is hit more often than the others.
import { plan } from '../bot.mjs';
import { Timeline } from '../../js/timeline.js';
import { TURBO, GAME } from '../../js/cue.js';
import { FS_STEP } from '../../js/foresight.js';
import { gameBase, lvOf, easeIs } from '../../js/game.js';
import { DdaRl, speedFor } from '../../js/dda-rl.js';
import { POLICY } from '../../js/dda-policy.js';
import { SkillObserver } from '../../js/skill.js';

const a = process.argv.slice(2), val = (n, d) => { const i = a.indexOf('--' + n); return i >= 0 ? a[i + 1] : d; };
const ctl = val('ctl', '1') === '1', mode = +val('speed', 2), n = +val('n', 12), from = +val('from', 0), secs = +val('secs', 1200), lv = +val('lv', 1), nitro = val('nitro', '1') === '1', json = a.includes('--json');
const C = 1.9, OUT = TURBO.sustain + TURBO.recover * GAME.nitroTail, runs = [];       // (OUT: seconds into a burst at which the smashing ends; the protection lasts GAME.nitroGrace s more)
for (let k = from; k < from + n; k++) {
  const seed = 7000 + k * 7919, tl = new Timeline(), end = C + secs, ob = new SkillObserver(), rl = new DdaRl(ob, POLICY, { speed: mode });
  tl.add('start', 1, { seed, ...(lv ? { lv } : {}) }); tl.add('skip', 1.5);
  let last = 0, nextNitro = 0, nextAlgo = C + 1, overT = 0, ahead = 0, burst = 0; const exits = [];
  for (let T = C + 0.05; T < end; T += FS_STEP) {
    const st = tl.stateAt(T), g = st.g; ob.sample(tl, T);
    if (st.over) { overT = T - C; break; }
    if (ctl && T >= nextAlgo) {                                       // the controller, asked once a second as the game asks it
      nextAlgo = T + 1; const r = rl.decide(g.gt, g);
      if (r && Number.isFinite(r.rate) && r.rate !== g.lvR) tl.add('pace', T, { rate: r.rate });
      if (r && Number.isFinite(r.speed) && r.speed !== g.spR) tl.add('speed', T, { rate: r.speed });
      if (r && r.ease !== undefined && !easeIs(g, r.ease)) tl.add('ease', T, { e: r.ease });
      if (rl.sp > speedFor(rl.rate)) ahead++;
    }
    if (nitro && g.nstock > 0 && T > nextNitro) { tl.add('turbo', T); nextNitro = T + 6; }
    const tb = tl.turboAt(T);
    // what is left of a burst when the car can be hit again: its speed against the road speed at that moment
    if (tb && tb.u > 0 && tb.u < TURBO.sustain) burst = 1;
    if (burst === 1 && (!tb || tb.u >= OUT)) burst = 2;
    if (burst === 2 && g.inv <= g.gt) { burst = 0; exits.push([gameBase(g) * GAME.mph, st.vel / gameBase(g)]); }
    // the bot, as tools/bot.mjs drives: it smashes through during the strong part of a burst and plans for where the burst ends
    if ((tb && tb.u < TURBO.sustain - 0.3) || T - last < 0.28) continue;
    const safe = tb ? Math.max(0, OUT + GAME.nitroGrace - tb.u - 0.15) : 0, r = plan(st, safe ? { nitro, seek: nitro, safe } : { nitro, seek: nitro }, undefined);
    if (r.moves.length && r.moves[0].k === 0) { tl.add('lane', T, { dir: r.moves[0].d }); last = T; }
  }
  const g = tl.stateAt(Math.min(end, C + (overT || secs))).g, fired = tl.events.filter((e) => e.type === 'turbo').map((e) => e.t), hits = [];
  for (const e of tl.gameEvents(0, end)) if (e.k === 'stumble' || e.k === 'crash' || e.k === 'bust') { const g0 = tl.stateAt(e.t - 0.02).g, since = e.t - Math.max(-1e9, ...fired.filter((t) => t <= e.t));      // (a hit that costs a life, or the run)
    hits.push({ t: +(e.t - C).toFixed(1), by: e.by || e.k, mph: Math.round(gameBase(g0) * GAME.mph), lv: +lvOf(g0).toFixed(1), pace: g0.lvR, speed: g0.spR, burst: since < 1e8 ? +since.toFixed(1) : null }); }
  const row = { seed, road: k, over: overT ? +overT.toFixed(1) : 0, hits, mph: Math.round(gameBase(g) * GAME.mph), top: Math.round(g.vmax * GAME.mph), lv: +lvOf(g).toFixed(1), lead: +(rl.lead / GAME.lvEvery).toFixed(1), ahead: +(ahead / Math.max(1, overT || secs)).toFixed(2), exits: exits.map(([m, x]) => [Math.round(m), +x.toFixed(3)]) };
  runs.push(row); if (json) console.log(JSON.stringify(row));
}
if (!json) {
  const mid = (v) => v.slice().sort((x, y) => x - y)[v.length >> 1], mins = runs.reduce((s, r) => s + (r.over || secs), 0) / 60, hits = runs.flatMap((r) => r.hits.map((h) => ({ ...h, road: r.road }))), ex = runs.flatMap((r) => r.exits);
  console.log(`${ctl ? ['speed by the distance driven', 'speed with the level', 'speed ahead of the level on a clean streak'][mode] : 'no controller (the plain game)'} · start level ${lv} · nitro ${nitro ? 'whenever it is charged' : 'never'} · ${n} roads of ${secs} s (from road ${from})`);
  console.log(`  ${hits.length} hit${hits.length === 1 ? '' : 's'} in ${mins.toFixed(0)} min of driving (${runs.filter((r) => r.hits.length).length} of ${n} runs; ${runs.filter((r) => r.over).length} ended early)`);
  console.log(`  at the end (median): ${mid(runs.map((r) => r.mph))} MPH on the road, level ${mid(runs.map((r) => r.lv))}; fastest in a burst ${Math.max(...runs.map((r) => r.top))} MPH${ctl && mode === 2 ? `; the clean streaks put the speed ${mid(runs.map((r) => r.lead))} levels' worth ahead, raised ${(100 * runs.reduce((s, r) => s + r.ahead, 0) / n).toFixed(0)} % of the time` : ''}`);
  if (ex.length) console.log('  speed against the road speed when a burst\'s protection ends, by road speed: ' + [[0, 600], [600, 900], [900, 1200], [1200, 1500], [1500, 2000], [2000, 1e9]].map(([lo, hi]) => { const v = ex.filter((e) => e[0] >= lo && e[0] < hi).map((e) => e[1]); return v.length ? `${hi > 1e8 ? `${lo}+` : `${lo}–${hi}`} MPH ×${Math.max(...v).toFixed(3)} at most (${v.length})` : null; }).filter(Boolean).join(' · '));
  for (const h of hits) console.log(`  road ${h.road}: ${h.by} at ${h.t} s · ${h.mph} MPH, level ${h.lv} · pace of the level ${h.pace}, of the speed ${h.speed}${h.burst === null ? '' : ` · ${h.burst} s after a burst was fired`}`);
}
