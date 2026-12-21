// Checks on the training ground:  node tools/rl/test.mjs
//   1. the practice run (run.mjs) drives exactly like the bench's driver (tools/sim/drivers.mjs) with the same controller
//   2. a copy of a run, given the same moves, ends exactly like the run it was copied from
//   3. the controller in the game (js/dda-rl.js) and the trainer agree on which choice is best
//   4. a network that never beats the rules by the margin asked steers exactly as the rules (js/dda.js) would
import { Run } from './run.mjs';
import { MLP, rng32 } from './nn.mjs';
import { drive } from '../sim/drivers.mjs';
import { DdaRl, best, values, RL, NP, NE } from '../../js/dda-rl.js';
import { SkillObserver } from '../../js/skill.js';
let bad = 0; const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) bad++; };
const net = new MLP([RL.N_OBS, 32, 32, NP + NE], rng32(5), 3), P = { ...net.toJSON(6), prior: 0.6 }, same = (a, b) => ['final', 'hits', 'lvEnd', 'score', 'rewinds', 'firstOver'].every((k) => a[k] === b[k]);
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
  for (;;) { const d = run.toDecision(200); if (d.done || d.cut) break; const k = best(values(F, d.x), F.prior); run.act(k); follows &&= k === 0 && run.rate === run.rules.rate && run.ease === run.rules.ease; }
  const b = run.result();
  ok(follows && same(a, b) && rl.log.length === b.moves && rl.log.length === rl.rules.log.length, `${style} ${seed}: held to the rules, it steers as the rules do (${b.moves} knob moves, pace ${run.rate}, easing ${run.ease} at the end)`);
}
console.log(bad ? `${bad} FAILED` : 'all ok'); process.exit(bad ? 1 : 0);
