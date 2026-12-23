// Checks on the training ground:  node tools/rl/test.mjs
//   1. the practice run (run.mjs) drives exactly like the bench's driver (tools/sim/drivers.mjs) with the same controller
//   2. a copy of a run, given the same moves, ends exactly like the run it was copied from
//   3. the controller in the game (js/dda-rl.js) and the trainer agree on which choice is best
//   4. a network that never beats the rules by the margin asked steers exactly as the rules (js/dda.js) would
//   5. the rails hold whatever the network wants: one that always asks for the fastest pace and no easing still waits after
//      a hit, takes the easing away slowly, raises the pace a step at a time and keeps under the fastest climb of the design
import { Run } from './run.mjs';
import { MLP, rng32 } from './nn.mjs';
import { drive } from '../sim/drivers.mjs';
import { DdaRl, best, values, ceilAt, RL, NQ, OFF, HEADS } from '../../js/dda-rl.js';
import { SkillObserver } from '../../js/skill.js';
let bad = 0; const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) bad++; };
const net = new MLP([RL.N_OBS, 32, 32, NQ], rng32(5), 3), P = { ...net.toJSON(6), prior: 0.6 }, same = (a, b) => ['final', 'hits', 'lvEnd', 'score', 'rewinds', 'firstOver'].every((k) => a[k] === b[k]);
for (const [style, seed] of [['novice', 1000], ['fumbler', 8919], ['learner', 16838], ['touch', 24757], ['expert', 1000]]) {
  const ob = new SkillObserver(), rl = new DdaRl(ob, P);
  const a = drive(seed, 150, style, { algo: { create: () => ({ every: 1, sample: (tl, T) => ob.sample(tl, T), decide: (o) => rl.decide(o.g.gt, o.g) }) } });
  const run = new Run({ seed, style }); let copy = null, moves = [], agree = true;
  for (;;) { const d = run.toDecision(150); if (d.done || d.cut) break; const k = best(values(P, d.x), P.prior); agree &&= k === best(Array.from(net.forward(d.x)), P.prior); if (run.t > 60 && !copy) copy = run.fork(); if (copy) moves.push(k); run.act(k); }
  const b = run.result();
  ok(same(a, b) && rl.log.length === b.moves, `${style} ${seed}: practice run = bench driver (ends ${b.final ?? 'alive'}, ${b.hits} hits, level ${b.lvEnd}, ${b.moves} knob moves)`);
  ok(agree, `${style} ${seed}: game and trainer pick the same choices`);
  if (copy) { for (const k of moves) { copy.act(k); const d = copy.toDecision(150); if (d.done || d.cut) break; } ok(same(copy.result(), b), `${style} ${seed}: a copy replays to the same end`); }
}
for (const [style, seed] of [['novice', 1000], ['expert', 1000], ['daredevil', 8919]]) {
  const ob = new SkillObserver(), F = { ...P, prior: 1e9 }, rl = new DdaRl(ob, F);
  const a = drive(seed, 200, style, { algo: { create: () => ({ every: 1, sample: (tl, T) => ob.sample(tl, T), decide: (o) => rl.decide(o.g.gt, o.g) }) } });
  const run = new Run({ seed, style }); let follows = true;
  for (;;) { const d = run.toDecision(200); if (d.done || d.cut) break; const k = best(values(F, d.x), F.prior); run.act(k); follows &&= k === 0 && run.rate === run.rules.rate && run.ez.every((v) => v === run.rules.ease); }
  const b = run.result();
  const nP = (L) => L.filter((r) => r[1] === 'pace').length;      // (the rules log the easing as one move, the learned controller its four parts)
  ok(follows && same(a, b) && rl.log.length === b.moves && nP(rl.log) === nP(rl.rules.log) && rl.log.length - nP(rl.log) === 4 * (rl.rules.log.length - nP(rl.rules.log)), `${style} ${seed}: held to the rules, it steers as the rules do (${b.moves} knob moves, pace ${run.rate}, easing ${run.ease} at the end)`);
}
{
  // (one layer: the fastest pace, no easing of any kind and the scarcest supply always look best by far …
  // (… and full easing for the first seconds after a hit, none straight after: input 10 is the time since the last hit, over 120 s)
  const b = new Array(NQ).fill(0), w = new Array(RL.N_OBS * NQ).fill(0); b[HEADS[0] - 1] = 9;
  for (let h = 1; h < HEADS.length; h++) { const full = OFF[h] + HEADS[h] - 1; b[OFF[h] + 1] = 9; b[full] = 10; w[full * RL.N_OBS + 10] = -20; }
  const PUSHY = { prior: 0, layers: [{ n: RL.N_OBS, m: NQ, w, b }] };
  for (const [style, seed] of [['novice', 1000], ['average', 8919], ['touch', 24757], ['expert', 1000]]) {
    const ob = new SkillObserver(), rl = new DdaRl(ob, PUSHY), lv = [];
    const a = drive(seed, 300, style, { algo: { create: () => ({ every: 1, sample: (tl, T) => ob.sample(tl, T), decide: (o) => { const r = rl.decide(o.g.gt, o.g); lv.push([o.g.gt, o.lv, rl.rate]); return r; } }) } });
    const sinceHit = (t) => Math.min(...a.hitT.filter((h) => h < t - 1).map((h) => t - h), Infinity), E = rl.log.filter((r) => r[1] !== 'pace'), P = rl.log.filter((r) => r[1] === 'pace'), up = P.filter((r) => r[3] > r[2]), off = E.filter((r) => r[3] < r[2]);
    // (the log keeps whole seconds, the bench's hit times are a touch later than the game's: a second of slack each way)
    const calm = [...up, ...off].every((r) => sinceHit(r[0]) >= RL.CALM - 2), steps = up.every((r) => r[3] - r[2] <= RL.RATE_STEP + 1e-9);
    const slow = off.every((r) => E.every((q) => q[0] >= r[0] || r[0] - q[0] >= RL.EASE_WAIT - 1)), stay = up.every((r) => P.filter((q) => q[3] < q[2] && q[0] <= r[0]).every((q) => r[0] - q[0] >= RL.UP_WAIT - 1));
    // (over the fastest climb the pace is the usual one at most: half a level of slack for the 5 s between decisions)
    const over = Math.max(0, ...lv.filter(([, , r]) => r > 1).map(([t, l]) => l - ceilAt(t)));
    ok(calm && steps && slow && stay && over < 0.5, `${style} ${seed}: a network that only pushes is kept on the rails (${up.length} pace rises, ${off.length} steps of easing taken away, ${a.hits} hits; faster than usual at most ${over.toFixed(2)} of a level over the fastest climb)${calm ? '' : ' HARDER AFTER A HIT'}${steps ? '' : ' PACE JUMP'}${slow ? '' : ' EASING YANKED'}${stay ? '' : ' SEE-SAW'}`);
  }
}
console.log(bad ? `${bad} FAILED` : 'all ok'); process.exit(bad ? 1 : 0);
