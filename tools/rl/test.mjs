// Checks on the training ground:  node tools/rl/test.mjs
//   1. the practice run (run.mjs) drives exactly like the bench's driver (tools/sim/drivers.mjs) with the same controller
//   2. a copy of a run, given the same moves, ends exactly like the run it was copied from
//   3. the controller in the game (js/dda-rl.js) and the trainer agree on which choice is best
//   4. a network that never beats the rules by the margin asked steers exactly as the rules (js/dda.js) would
//   5. the rails hold whatever the network wants: one that always asks for the fastest pace and no easing still waits after
//      a hit, takes the easing away slowly, raises the pace a step at a time and keeps under the fastest climb of the design
//   6. the road speed goes with the level: the pace the level is given, the speed is given too (a hold where the level comes
//      down), and it runs ahead of the level only on a clean streak with a life to spare
//   7. each way the road speed can be set (speedPace: ahead of the level on a clean streak, as the game is played; with the
//      level and no more; left to the distance driven) does what it says, in the game and on the training ground alike
import { Run } from './run.mjs';
import { MLP, rng32 } from './nn.mjs';
import { drive } from '../sim/drivers.mjs';
import { DdaRl, best, values, ceilAt, RL, NQ, OFF, HEADS, split, join, features, fresh, moved, speedFor, speedPace, hitAge } from '../../js/dda-rl.js';
import { SkillObserver } from '../../js/skill.js';
import { keepLv, keepMix, keepStart } from '../../js/dda-rl.js';
import { inputsOf } from '../../js/telemetry.js';
import { replay } from '../replay.mjs';
let bad = 0; const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) bad++; };
// the start of the next run, from what a run showed of the driver
{ const sn = (rating, confidence = 1) => ({ rating, confidence }), K = RL.KEEP;
  ok(keepLv(sn(90), 200) === K.max && keepLv(sn(40), 200) === 0 && Math.abs(keepLv(sn(K.from + 10), 200) - 10 * K.per) < 1e-9, 'a good run speaks for a high start, a weak one for none');
  ok(keepLv(sn(90), K.secs - 1) === null && keepLv(sn(90, K.conf - 0.1), 200) === null && keepLv(sn(null), 200) === null && keepLv(null, 200) === null, 'a short run, or a rating not yet sure, says nothing');
  ok(keepMix(null, 8) === 8 && keepMix(2, 8) === 5 && keepMix(6, null) === 6 && keepMix(null, null) === null, 'each run moves what is remembered half of the way');
  ok(keepStart(null) === RL.START && keepStart(0) === RL.START && keepStart(7.4) === 7 && keepStart(K.max) === K.max, 'the next run starts there, at RL.START at least'); }
const net = new MLP([RL.N_OBS, 32, 32, NQ], rng32(5), 3), P = { ...net.toJSON(6), prior: 0.6 }, same = (a, b) => ['final', 'hits', 'lvEnd', 'score', 'rewinds', 'firstOver'].every((k) => a[k] === b[k]);
// (the last two are drivers that change on the way: one who tires, one who hands the wheel over after a minute)
for (const [drv, seed] of [['novice', 1000], ['fumbler', 8919], ['learner', 16838], ['touch', 24757], ['expert', 1000], [{ learn: ['expert', 'novice', 40], nitro: 'balanced' }, 5417], [{ swap: ['expert', 'novice', 60], nitro: 'balanced' }, 31001]]) {
  const style = typeof drv === 'string' ? drv : drv.learn ? 'tiring' : 'swapped';
  const ob = new SkillObserver(), rl = new DdaRl(ob, P);
  const a = drive(seed, 150, drv, { algo: { create: () => ({ every: 1, sample: (tl, T) => ob.sample(tl, T), decide: (o) => rl.decide(o.g.gt, o.g) }) } });
  const run = new Run({ seed, style: drv }); let copy = null, moves = [], agree = true;
  for (;;) { const d = run.toDecision(150); if (d.done || d.cut) break; const k = best(values(P, d.x), P.prior, run.lastC); agree &&= k === best(Array.from(net.forward(d.x)), P.prior, run.lastC); if (run.t > 60 && !copy) copy = run.fork(); if (copy) moves.push(k); run.act(k); }
  const b = run.result();
  ok(same(a, b) && rl.log.length === b.moves, `${style} ${seed}: practice run = bench driver (ends ${b.final ?? 'alive'}, ${b.hits} hits, level ${b.lvEnd}, ${b.moves} knob moves)`);
  ok(agree, `${style} ${seed}: game and trainer pick the same choices`);
  if (copy) { for (const k of moves) { copy.act(k); const d = copy.toDecision(150); if (d.done || d.cut) break; } ok(same(copy.result(), b), `${style} ${seed}: a copy replays to the same end`); }
}
for (const [style, seed] of [['novice', 1000], ['expert', 1000], ['daredevil', 8919]]) {
  const ob = new SkillObserver(), F = { ...P, prior: 1e9 }, rl = new DdaRl(ob, F);
  const a = drive(seed, 200, style, { algo: { create: () => ({ every: 1, sample: (tl, T) => ob.sample(tl, T), decide: (o) => rl.decide(o.g.gt, o.g) }) } });
  const run = new Run({ seed, style }); let follows = true;
  for (;;) { const d = run.toDecision(200); if (d.done || d.cut) break; const k = best(values(F, d.x), F.prior, run.lastC); run.act(k); follows &&= k === 0 && run.rate === run.rules.rate && run.ez.every((v) => v === run.rules.ease); }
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
  // (mode 1: the speed with the level and no more; mode 2, which is how the controller is made when it is not told: as the game is played)
  for (const mode of [1, 2]) for (const [style, seed] of [['novice', 1000], ['average', 8919], ['touch', 24757], ['expert', 1000]]) {
    const ob = new SkillObserver(), rl = mode === 2 ? new DdaRl(ob, PUSHY) : new DdaRl(ob, PUSHY, { speed: mode }), lv = [], L = RL.LEAD; let together = true, sets = 0, fair = rl.spMode === mode, ahead = 0, back = 0;
    const a = drive(seed, 300, style, { algo: { create: () => ({ every: 1, sample: (tl, T) => ob.sample(tl, T), decide: (o) => {
      together &&= (o.g.spR ?? 1) === speedFor(o.g.lvR ?? 1); const at0 = rl.spAt, r = rl.decide(o.g.gt, o.g); if (r && r.speed !== undefined) sets++;
      together &&= rl.sp === speedFor(rl.rate) && (!r || r.speed === undefined || r.speed === speedFor(rl.rate));
      // (at each decision: ahead of the level's pace only from `after` s without a hit, with a life to spare and the level on its way up;
      // behind it only in the seconds after a hit, and only to give back what the streaks had added)
      if (rl.spAt !== at0) { const age = hitAge(ob.snapshot()); if (rl.ex > 0) ahead++; if (rl.ex < 0) back++;
        fair &&= Math.abs(rl.sp - (speedFor(rl.rate) + rl.ex)) < 1e-9 && rl.ex <= L.max && rl.ex >= -L.back && rl.lead >= 0 && (rl.ex <= 0 || (Math.min(age, o.g.gt) >= L.after && o.g.lives >= 2 && rl.rate > 0)) && (rl.ex >= 0 || age < RL.CALM); }
      lv.push([o.g.gt, o.lv, rl.rate, o.t]); return r; } }) } });
    if (mode === 1) ok(together && fair && sets > 0 && !ahead && !back, `${style} ${seed}, speed with the level: the road speed is given the level's pace, every time (${sets} times)`);
    else ok(fair && sets > 0 && ahead > 0, `${style} ${seed}: the road speed runs ahead of the level only on a clean streak with a life to spare (ahead at ${ahead} decisions, giving back at ${back}, ${sets} speed settings)`);
    const sinceHit = (t) => Math.min(...a.hitT.filter((h) => h < t - 1).map((h) => t - h), Infinity), E = rl.log.filter((r) => r[1] !== 'pace'), P = rl.log.filter((r) => r[1] === 'pace'), up = P.filter((r) => r[3] > r[2]), off = E.filter((r) => r[3] < r[2]);
    // (the log keeps whole seconds, the bench's hit times are a touch later than the game's: a second of slack each way)
    // (… and the log keeps game time, which a rewind takes back, while the bench's hit times run on: each row is looked up on the bench's clock)
    const at = (gt) => { let b = gt; for (const q of lv) if (Math.round(q[0]) === gt) b = q[3]; return b; };
    const calm = [...up, ...off].every((r) => sinceHit(at(r[0])) >= RL.CALM - 2), steps = up.every((r) => r[3] - r[2] <= RL.RATE_STEP + 1e-9);
    const slow = off.every((r) => E.every((q) => q[0] >= r[0] || r[0] - q[0] >= RL.EASE_WAIT - 1)), stay = up.every((r) => P.filter((q) => q[3] < q[2] && q[0] <= r[0]).every((q) => r[0] - q[0] >= RL.UP_WAIT - 1));
    // (over the fastest climb the pace is the usual one at most: half a level of slack for the 5 s between decisions)
    const over = Math.max(0, ...lv.filter(([, , r]) => r > 1).map(([t, l]) => l - ceilAt(t)));
    ok(calm && steps && slow && stay && over < 0.5, `${style} ${seed}${mode === 1 ? ', speed with the level' : ''}: a network that only pushes is kept on the rails (${up.length} pace rises, ${off.length} steps of easing taken away, ${a.hits} hits; faster than usual at most ${over.toFixed(2)} of a level over the fastest climb)${calm ? '' : ' HARDER AFTER A HIT'}${steps ? '' : ' PACE JUMP'}${slow ? '' : ' EASING YANKED'}${stay ? '' : ' SEE-SAW'}`);
  }
}
{
  // the road speed: hurried with the level, held where the level is held or brought down, never brought down itself
  ok(speedFor(2.5) === 2.5 && speedFor(1) === 1 && speedFor(0.5) === 0.5 && speedFor(0) === 0 && speedFor(-3) === 0 && speedFor(99) === RL.SPEED[1] && RL.SPEED[0] === 0, 'the road speed is hurried with the level and held where the level is held or brought down: it is never taken away');
  // a network that brings the level down as fast as it can: the speed is held, and what the game is told is what the controller keeps
  const b = new Array(NQ).fill(0), w = new Array(RL.N_OBS * NQ).fill(0); b[1 + RL.PACE.indexOf(-3)] = 9;
  const DOWN = { prior: 0, layers: [{ n: RL.N_OBS, m: NQ, w, b }] }, ob = new SkillObserver(), rl = new DdaRl(ob, DOWN); let low = Infinity, sp = null, fell = 0;
  const a = drive(1000, 120, 'average', { algo: { create: () => ({ every: 1, sample: (tl, T) => ob.sample(tl, T), decide: (o) => { const r = rl.decide(o.g.gt, o.g); if (rl.rate < 0) { fell++; sp = rl.sp; low = Math.min(low, o.g.spR ?? 1); } return r; } }) } });
  ok(fell > 10 && sp === 0 && low === 0 && a.lvEnd < 1, `a level brought down leaves the car the speed it has (level ${a.lvEnd} at the end, the speed held)`);
}
{
  // the road speed in each of the ways it can be set (speedPace: mode 2 is the game as played, the page's ?speed=0 and ?speed=1 the other two)
  const g3 = { lives: 3 }, g1 = { lives: 1 }, L = RL.LEAD, near = (a, b) => Math.abs(a - b) < 1e-9;
  ok(speedPace(0, 2.5, 7, 1, 99, 99, g3).join() === '1,0,0' && speedPace(1, 2.5, 7, 1, 99, 99, g3).join() === '2.5,0,0' && speedPace(1, -3, 7, 1, 99, 99, g3).join() === '0,0,0', 'left to the distance driven the speed keeps its usual pace; with the level it has the level\'s, and no lead either way');
  // a clean streak from the start of a run, a hit at 100 s, clean again: [t, the speed's pace, the lead, the raise]
  let lead = 0, ex = 0, sp; const seen = [];
  for (let t = 10; t <= 160; t += 5) { [sp, lead, ex] = speedPace(2, 1, lead, ex, t < 100 ? Infinity : t - 100, t, g3); seen.push([t, sp, lead, ex]); }
  const at = (t) => seen.find((r) => r[0] === t), full = L.after + 5 * (L.max / L.step - 1);
  ok(at(L.after - 5)[1] === 1 && at(L.after)[1] === 1 + L.step && at(full)[1] === 1 + L.max && at(95)[1] === 1 + L.max && at(95)[2] > 0, `on a clean streak the speed runs ahead of the level: nothing for ${L.after} s, then a step at a time up to +${L.max} (${at(100)[2] / 20} levels' worth ahead after 100 s)`);
  ok(at(100)[3] === -L.back && at(100)[1] === 1 - L.back && at(110)[3] === -L.back && at(115)[3] === 0 && at(115)[1] === 1 && at(120)[3] === L.step && near(at(100)[2] - at(115)[2], 15 * L.back), 'a hit ends the streak, and for the seconds after it the speed gives some of the lead back; then the next streak begins');
  ok(near(speedPace(2, 1, 4, 0, 3, 50, g3)[2], -0.8) && speedPace(2, 1, 0, -0.8, 8, 55, g3).join() === '1,0,0' && speedPace(2, 1, 0, 0, 3, 50, g3).join() === '1,0,0', 'no more is given back than the streaks had added: without a lead a hit takes no speed away');
  ok(speedPace(2, 1, 0, 0, Infinity, 100, g1).join() === '1,0,0' && speedPace(2, 0, 0, 0, Infinity, 100, g3).join() === '0,0,0' && speedPace(2, -3, 0, 0, Infinity, 100, g3).join() === '0,0,0', 'no running ahead on the last life, nor while the level is held or coming down');
  ok(speedPace(2, 3, 0, 1.5, Infinity, 100, g3).join() === `${RL.SPEED[1]},7.5,${RL.SPEED[1] - 3}`, 'the fastest pace there is cuts the raise short, and the lead counts what was in fact added');
  // whatever comes (hits at any time, the level's pace anywhere, the last life): the lead is never under nothing
  const rnd = rng32(77); let low = 0, age = Infinity, ld = 0, e = 0, tot = 0;
  for (let t = 10; t < 20000; t += 5) { if (rnd() < 0.08) age = 0; else age += 5; tot += e * 5; const r = speedPace(2, [-3, 0, 0.5, 1, 2, 4][Math.floor(rnd() * 6)], ld, e, age, t, rnd() < 0.2 ? g1 : g3); ld = r[1]; e = r[2]; low = Math.min(low, tot, ld); }
  ok(low > -1e-6 && tot > 0, 'through 4,000 decisions of hits and paces at random the speed never gives back more than the streaks added');
}
// … and in the game and on the training ground: the same run either way, with the speed set as the way says
{ const ob = new SkillObserver();
  ok(new DdaRl(ob, P).spMode === 2 && new Run({ seed: 1, style: 'expert' }).spMode === 2 && new DdaRl(ob, P, { speed: 1 }).spMode === 1 && new Run({ seed: 1, style: 'expert', speed: 0 }).spMode === 0, 'not told otherwise, the controller and the practice run set the speed as the game is played: ahead of the level on a clean streak'); }
for (const [mode, style, seed] of [[0, 'expert', 1000], [1, 'novice', 1000], [1, 'touch', 24757], [2, 'expert', 1000], [2, 'novice', 1000], [2, 'touch', 24757]]) {
  const ob = new SkillObserver(), rl = new DdaRl(ob, P, { speed: mode }); let sets = 0, ahead = 0, back = 0, under = false, last = null, told = true, level = true;
  const a = drive(seed, 150, style, { algo: { create: () => ({ every: 1, sample: (tl, T) => ob.sample(tl, T), decide: (o) => { const r = rl.decide(o.g.gt, o.g); if (r && r.speed !== undefined) { sets++; told &&= r.speed === rl.sp; } if (rl.ex > 0) ahead++; if (rl.ex < 0) back++; under ||= rl.lead < 0; level &&= rl.sp === speedFor(rl.rate); last = o.g; return r; } }) } });
  const run = new Run({ seed, style, speed: mode });
  for (;;) { const d = run.toDecision(150); if (d.done || d.cut) break; run.act(best(values(P, d.x), P.prior, run.lastC)); }
  const b = run.result(), g = run.st.g;
  if (mode === 0) ok(same(a, b) && sets === 0 && last.spR === 1 && last.so === 0 && g.spR === 1 && g.so === 0, `${style} ${seed}, speed left to the distance driven: the controller never touches it (practice run = bench driver)`);
  else if (mode === 1) ok(same(a, b) && told && level && sets > 0 && !ahead && !back && rl.lead === 0 && run.lead === 0, `${style} ${seed}, speed with the level and no more: practice run = bench driver (${sets} speed settings, ${b.hits} hits, never ahead of the level)`);
  else ok(same(a, b) && told && !under && sets > 0 && (style !== 'expert' || ahead > 0) && Math.abs(run.lead - rl.lead) < 1e-9, `${style} ${seed}, speed ahead on a clean streak: practice run = bench driver (${sets} speed settings, ${b.hits} hits, lead ${(rl.lead / 20).toFixed(1)} levels' worth at the end${back ? ', some given back' : ''})`);
}
{
  // the margin holds a knob to the choice it is on, whichever that is (and to the rules' at the start of a run)
  const q = new Array(NQ).fill(0); q[OFF[0] + 1] = 0.4;
  const on1 = split(0); on1[0] = 1; q[OFF[0]] = 0.3;
  ok(best(q, 0.5) === 0 && best(q, 0) === join(on1) && split(best(q, 0.5, on1))[0] === 1 && (q[OFF[0]] = 1, split(best(q, 0.5, on1))[0] === 0), 'the margin holds a knob to its choice: not taken up for less, not gone back from for less');
  // what the network sees of the knobs' last moves: which way, fading to nothing over RL.FRESH s
  const ob = new SkillObserver(), g = { gt: 100, lives: 2, nstock: 0, nHl: 8 }, mv = fresh(); moved(mv, 1, [0, 0, 0, 0], 0, [0.5, 0, 0, 1], 90);
  const x = features(ob.snapshot(), g, 100, 0, [0.5, 0, 0, 1], 1, 0, mv), tail = x.slice(-5), near = (a, b) => Math.abs(a - b) < 1e-9, f = 1 - 10 / RL.FRESH;
  ok(x.length === RL.N_OBS && near(tail[0], -f) && near(tail[1], f) && tail[2] === 0 && tail[3] === 0 && near(tail[4], f) && features(ob.snapshot(), g, 100 + RL.FRESH, 0, [0.5, 0, 0, 1], 1, 0, mv).slice(-5).every((v) => v === 0), `the network sees the last moves of the knobs (${tail.map((v) => +v.toFixed(2)).join(' ')})`);
}
// a tester's inputs (js/telemetry.js) and back (tools/replay.mjs): a run played again from them alone is the same run, to the last digit
{ let same = true, kinds = new Set();
  for (const [style, seed] of [['novice', 31], ['skilled', 32], ['daredevil', 33]]) {
    const run = new Run({ seed, style, lv: seed % 3 }), rnd = rng32(seed);
    for (;;) { const d = run.toDecision(120); if (d.done || d.cut) break; run.act(join(HEADS.map((h) => Math.floor(rnd() * h)))); }
    const tl = run.tl, ev = tl._gev.find((e) => e.k === 'run'), end = tl._T, g = tl.stateAt(end).g;
    const inp = JSON.parse(JSON.stringify(inputsOf(tl, { runT: ev.t, C: ev.C, s0: ev.s, g }, end))), again = replay(inp), g2 = again.tl.stateAt(again.end).g;
    for (const e of inp.e) kinds.add(e[1]);
    same &&= ['score', 'gd', 'gt', 'lives', 'cells', 'passed', 'near', 'bursts', 'lvN', 'rs', 'so', 'spR', 'gear'].every((k) => g[k] === g2[k]) && inp.l.length > 20;
  }
  ok(same && kinds.has('t') && kinds.has('pace') && kinds.has('ease') && kinds.has('speed'), 'a run played again from its recorded inputs alone (lane changes, nitro, the knobs, the speed) is the same run'); }
console.log(bad ? `${bad} FAILED` : 'all ok'); process.exit(bad ? 1 : 0);
