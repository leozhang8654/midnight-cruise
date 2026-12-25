// Trains the learned difficulty controller (js/dda-rl.js) against simulated drivers. The idea is AlphaZero's, cut to fit:
// look ahead in the simulator, then teach the network what the look-ahead found, and go round again with the better network.
//
//   · Practice runs: a random driver (run.mjs randomStyle) on a random road, the current network at the knobs (now and then it
//     heads for a setting picked at random for a while, to see other situations).
//   · Start: the rule-based controller (js/dda.js) runs alongside, and "as the rules would set it" is the first choice for each
//     knob. A setting of the network's own is taken only where the network expects it to beat the rules' by a margin (--prior),
//     so an untrained network steers exactly as the rules do, and training can only move away from them where it pays.
//   · Look-ahead: at some of the decisions the run is copied eighteen times: once as the network would set the knobs, and
//     once for every other setting of each knob in turn (the rules', or one of the network's own), the other knobs as the
//     network would set them. Every copy heads for its setting and stays with it for DEPTH decisions (40 s), then
//     lets the network drive the knobs for TAIL decisions more (what a pace costs a weak driver shows minutes later); what is still to come after that is the network's own estimate. All the copies meet the same road,
//     the same driver and the same lapses of the driver at the same moments, so the results differ by the setting and as little
//     as can be by luck.
//   · Learning: the network is fitted to those results: how good the situation is (their average), and how much better or
//     worse each setting of each knob is than that average. In the game only the second part is used.
//   · Exam: every few minutes, 120 runs kept apart (6 kinds of driver × 20 roads). The first exam is also sat by the game as it
//     is and by the rule-based controller (js/dda.js): the marks to beat. Marks are out of 100 (see REWARD in run.mjs).
//
//   node tools/rl/train.mjs --minutes 180                 train for three hours on all cores (writes tools/rl/out/)
//   node tools/rl/train.mjs --minutes 180 --resume        carry on from tools/rl/out/ckpt.json
//   node tools/rl/train.mjs --minutes 180 --init FILE     a new training that starts from the network in FILE (a ckpt.json, or
//                                                         a policy as exported) and not from nothing: after a change of rules
//   options: --workers W --depth D --search P (share of decisions looked ahead at) --eps E --prior C --eval-every MIN --seed S --out DIR --ratio R (learning steps for each lesson: 1) --lr L (step size: 5e-4) --ema E (share of each step taken by the slow network: 0.005)
//   node tools/rl/train.mjs --sweep                       (also run at the end of a training) how far to trust the network over the rules
//   node tools/rl/train.mjs --starts 0,2,3,4,5            the best network from each of these starting levels: where should a run start?
//   node tools/rl/export.mjs                              tools/rl/out/best.json → js/dda-policy.js
import { Worker, isMainThread, parentPort, threadId } from 'node:worker_threads';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { availableParallelism } from 'node:os';
import { writeFileSync, readFileSync, mkdirSync, existsSync, appendFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import { MLP, Adam, rng32 } from './nn.mjs';
import { RL, HEADS, OFF, NQ, NK, best, split, join, keepLv, keepMix, keepStart } from '../../js/dda-rl.js';

// (--hidden 128,128,128: the widths of the layers in between. The worker threads are handed the same command line.)
const ARGV = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 ? process.argv[i + 1] : d; };
export const SIZES = [RL.N_OBS, ...String(ARGV('hidden', '48,48')).split(',').map(Number), NQ + 1];       // outputs: each setting of each knob (better or worse than average) + how good the situation is
// (each worker tidies up before it holds this much: twenty of them left to themselves took 90 GB between them)
const WORKER = { argv: process.argv.slice(2), resourceLimits: { maxOldGenerationSizeMb: 3072, maxYoungGenerationSizeMb: 64 } };
export const V_SCALE = 10;                         // (the situation's worth is learned in tens)
const here = dirname(fileURLToPath(import.meta.url));
// the exam during training: named drivers on roads kept for it (neither the training roads nor the bench's)
// Its mark is the score as a share of the most a run could score (a step is worth 1 at most): 100 = just right all the time.
const EVAL_STYLES = ['novice', 'average', 'skilled', 'expert', 'daredevil', 'planner'], EVAL_SEEDS = Array.from({ length: 20 }, (_, k) => 500009 + k * 104729), EVAL_SECS = 300;
// (an exam run starts at the level the game would remember for its driver: see `keep` in the worker below)
// Decisions in a run of that length: what a mark is out of. Counted on runs that nothing ends, not worked out as
// (secs − QUIET) / DECIDE + 1: the controller is asked once a second and its decisions come 5.2 to 6 s apart, so a run of
// 300 s has 51 of them and not 59. (Until 2026-12-24 the marks were out of the 59: no run could get past 86. OLD_FULL is
// that count, kept to give the old mark beside the new one.)
const OLD_FULL = (secs) => Math.floor((secs - RL.QUIET) / RL.DECIDE) + 1;
let RefRun = null; const fullMemo = new Map();
const FULL = (secs) => {
  if (!fullMemo.has(secs)) { let n = 0; for (const seed of [11, 12, 13]) { const run = new RefRun({ seed, style: 'expert' }); let k = 0; for (;;) { const d = run.toDecision(secs); if (d.done || d.cut) break; k++; run.set(1, 0); } n = Math.max(n, k); } fullMemo.set(secs, n); }
  return fullMemo.get(secs);
};
// the numbers of a network from any of the files this tool writes: a list of them, a ckpt.json, or a policy (whose last layer
// has no "how good is the situation" row: that one starts at nothing)
const flatOf = (c) => (Array.isArray(c) ? c : c.slow ?? c.params ?? c.layers.flatMap((L, l) => { const n = SIZES[l], m = SIZES[l + 1]; if (c.layers.length !== SIZES.length - 1 || L.n !== n) throw new Error(`a network of other widths than --hidden ${SIZES.slice(1, -1)}`); const w = new Array(n * m).fill(0), b = new Array(m).fill(0); L.w.forEach((v, i) => { w[i] = v; }); L.b.forEach((v, i) => { b[i] = v; }); return [...w, ...b]; }));
const OLD_K = () => FULL(EVAL_SECS) / OLD_FULL(EVAL_SECS);          // new count / old count: a mark × this = the mark on the old count

if (!isMainThread) {
  const { Run, REWARD, randomStyle } = await import('./run.mjs');
  const net = new MLP(SIZES);
  const q = (x) => net.forward(x);
  let prior = 0;                                     // (the margin by which another choice has to beat the one a knob is on: see best() in js/dda-rl.js)
  const top = (o, last) => best(o, prior, last);            // (last: the choice each knob is on: the run's .lastC)
  const worth = (o, last) => { const c = split(top(o, last)); let v = o[NQ] * V_SCALE; for (let h = 0; h < c.length; h++) v += o[OFF[h] + c[h]]; return v; };
  // the settings tried out from the decision `run` stands at → { ks: the settings, g: what each came to }
  const lookAhead = (run, k0, depth, tail) => {
    const c0 = split(k0), ks = [k0], g = [];
    for (let h = 0; h < HEADS.length; h++) for (let c = 0; c < HEADS[h]; c++) if (c !== c0[h]) { const cc = c0.slice(); cc[h] = c; ks.push(join(cc)); }
    for (const k of ks) {
      const f = run.fork(); let G = 0, disc = 1, kk = k;
      for (let h = 0; h < depth + tail; h++) {
        f.act(kk);
        const d = f.toDecision(); G += disc * d.r; disc *= REWARD.GAMMA;
        if (d.done) break;
        const o = q(d.x);
        if (h === depth + tail - 1) G += disc * worth(o, f.lastC); else if (h >= depth - 1) kk = top(o, f.lastC);
      }
      g.push(G);
    }
    return { ks, g };
  };
  // ── the tree search (--teacher tree) ──────────────────────────────────────────────────────────────────────────────────
  // The look-ahead above gives each of the eighteen settings one copy of the run and the same share of the work. This one
  // spends the same work as a search does (after Gumbel AlphaZero's "sequential halving", made for searches that can afford
  // few simulations): every setting worth a look is tried once, the better half again, the best few several times, each time
  // in another "world" (another draw of the driver's lapses: one world is one piece of luck), and always beside the setting
  // the network would pick, in the same world, so that what is compared is the setting and not the luck. For the last few
  // the tree grows a second level: at the decision DEPTH on, other settings are tried there too, and that decision becomes a
  // labelled one of its own. A setting's worth is counted to D2 + T2 decisions past the first step (--tail: 28, as far as
  // the look-ahead above, which for most of a run is to its end); beyond that it is the network's own estimate. That
  // estimate is not to be leaned on: it has only ever seen strong drivers at high levels with little easing and weak ones
  // the other way round, so it rates any state with less easing higher, whoever is driving. Counted to 14 decisions, as at
  // first, the searches' results leaned on it for most of a run, said "take the easing away" and "raise the level", and a
  // network taught by them lost sixteen marks in ten minutes (v9d, v9e).
  const M1 = 11, M2 = 5, M3 = 2, WIDE = 3, D2 = 6, TAU = 0.5, NSTEP = 16; let T2 = 22;      // (T2: --tail less D2, set with each job)
  const gumbel = (rnd) => -Math.log(-Math.log(Math.max(1e-12, rnd())));
  const adv = (o, k) => { const c = split(k); let v = 0; for (let h = 0; h < c.length; h++) v += o[OFF[h] + c[h]]; return v; };
  const around = (k0) => { const c0 = split(k0), ks = []; for (let h = 0; h < HEADS.length; h++) for (let c = 0; c < HEADS[h]; c++) if (c !== c0[h]) { const cc = c0.slice(); cc[h] = c; ks.push(join(cc)); } return ks; };
  // a setting held for n decisions → what it scored, and what the network sees then (null: the run is over)
  const hold = (f, k, n) => { let G = 0, disc = 1, x = null; for (let h = 0; h < n; h++) { f.act(k); const d = f.toDecision(); G += disc * d.r; disc *= REWARD.GAMMA; if (d.done) return { G, disc, x: null }; x = d.x; } return { G, disc, x }; };
  // the network at the knobs for n decisions, then its own estimate of what is still to come
  const drive = (f, x, n) => { let G = 0, disc = 1, o = q(x); for (let h = 0; h < n; h++) { f.act(top(o, f.lastC)); const d = f.toDecision(); G += disc * d.r; disc *= REWARD.GAMMA; if (d.done) return G; o = q(d.x); } return G + disc * worth(o, f.lastC); };
  // setting k in one world: held for `depth`, then what the network picks there for D2, then the network for T2. (wide: two
  // other settings are tried at that second decision as well → one more labelled decision in `out`)
  const probe = (run, k, world, depth, wide, rnd, out) => {
    const f = run.fork(); if (world) f.rs0 = (f.rs0 ^ Math.imul(world, 0x7f4a7c15)) | 0;
    const a = hold(f, k, depth); if (!a.x) return a.G;
    const o1 = q(a.x), b0 = top(o1, f.lastC), second = (b) => { const f2 = wide ? f.fork() : f, s2 = hold(f2, b, D2); return s2.x ? s2.G + s2.disc * drive(f2, s2.x, T2) : s2.G; };
    if (!wide) return a.G + a.disc * second(b0);
    const ks = [b0, ...around(b0).map((b) => [adv(o1, b) + TAU * gumbel(rnd), b]).sort((u, v) => v[0] - u[0]).slice(0, WIDE - 1).map((u) => u[1])], g = ks.map(second);
    out.push({ x: a.x, ks, g, rel: 1 });
    return a.G + a.disc * g[0];
  };
  // → the labelled decisions the search found: the one the run stands at (every setting tried, with how often: w) and those of the second level
  // (how far one world may speak for a setting: SWING marks either way. The fitting holds back an error beyond that anyway,
  // so that one freak result cannot throw the network; but it sees the settings' averages, and a search tries again only
  // what did well: a setting's lucky world was then watered down by its later ones and counted in full, its unlucky world
  // ended the trying and was held back. Every move away from the setting in force came out better than it is, in every
  // direction, and a network taught so turned its knobs half as often again (v9d to v9f). Held back world by world, before
  // the search chooses, luck counts the same both ways.)
  const SWING = 6, held = (v) => (v > SWING ? SWING : v < -SWING ? -SWING : v);
  const treeSearch = (run, x, o, k0, depth, rnd) => {
    const out = [], cand = around(k0).map((k) => ({ k, pri: adv(o, k) - adv(o, k0) + TAU * gumbel(rnd), d: 0, n: 0 })).sort((a, b) => b.pri - a.pri).slice(0, M1);
    let alive = cand, world = 0, q0 = 0;
    const round = (wide) => { const r = probe(run, k0, world, depth, wide, rnd, out); q0 += r; for (const c of alive) { c.d += held(probe(run, c.k, world, depth, wide, rnd, out) - r); c.n++; } world++; };
    // (kept for the next round: the best by what they showed so far, the network's own guess counted as one more showing)
    const keep = (m) => { alive = alive.slice().sort((a, b) => (b.pri + b.d) / (1 + b.n) - (a.pri + a.d) / (1 + a.n)).slice(0, m); };
    round(false); keep(M2); round(false); keep(M3); round(true); round(true); q0 /= world;
    out.push({ x, ks: [k0, ...cand.map((c) => c.k)], g: [q0, ...cand.map((c) => q0 + c.d / c.n)], w: [world, ...cand.map((c) => c.n)], rel: 1 });
    return out;
  };
  const tagOf = (st) => (typeof st === 'string' ? st : st.learn || st.swap ? 'shift' : st.dare ? 'dare' : st.lapse >= 0.1 ? 'weak' : 'steady');
  // A look-ahead leaves copies of the run behind, and on a machine with a lot of memory the engine lets them lie until
  // gigabytes have gathered in every worker (twenty workers: 90 GB). So each worker tidies up after every search itself.
  let tidy = globalThis.gc || null;
  if (!tidy) { try { v8.setFlagsFromString('--expose-gc'); tidy = vm.runInNewContext('gc'); } catch (_) { tidy = null; } }
  const memOf = () => { const m = process.memoryUsage(); return [threadId, m.heapUsed, m.heapTotal, m.arrayBuffers, m.external]; };   // (what this worker itself holds)
  parentPort.on('message', (j) => {
    if (j === null) return process.exit(0);
    net.p.set(j.params); prior = j.prior || 0;
    const t0 = Date.now(), rnd = rng32(j.seed ^ 0x5bd1e995), style = j.style ?? randomStyle(rnd, j.lean), tree = j.teacher === 'tree' && j.kind === 'train', traj = [];
    // (keep: the run starts where the game would start it for this driver: at the level remembered from a run before, driven
    // here by the same controller on another road. The game as it is remembers nothing and starts at 0.)
    let lv0 = j.lv;
    if (j.keep) {
      lv0 = 0;
      if (j.ctl !== 'fixed') {
        const before = new Run({ seed: (j.seed ^ 0x2545f491) >>> 0, style, lv: RL.START, paired: true });
        for (;;) { const d = before.toDecision(j.secs); if (d.done || d.cut) break; if (j.ctl === 'rules') before.act(0); else before.act(top(q(d.x), before.lastC)); }
        lv0 = keepStart(keepMix(null, keepLv(before.ob.snapshot(), before.final ?? before.t)));
      }
    }
    const run = new Run({ seed: j.seed, style, lv: lv0, first: j.first, paired: true }), samples = [];
    let R = 0, n = 0, heat = 0, roam = 0, roamK = 0;
    for (;;) {
      const d = run.toDecision(j.secs); R += d.r;
      if (traj.length && !d.cut) { const p = traj[traj.length - 1]; p.r = d.r; p.end = !!d.done; }
      if (d.done || d.cut) break;
      n++; heat += run.heat();
      // (for comparison, the same exam sat by the game as it is, and by the rule-based controller of js/dda.js)
      if (j.ctl === 'fixed') { run.set(run.rate, run.ez); continue; }
      if (j.ctl === 'rules') { run.act(0); continue; }                    // (choice 0: both knobs as the rules would set them)
      const o = q(d.x);
      if (rnd() < j.search) { if (tree) { T2 = Math.max(1, j.tail - D2); samples.push(...treeSearch(run, d.x, o, top(o, run.lastC), j.depth, rnd)); } else samples.push({ x: d.x, ...lookAhead(run, top(o, run.lastC), j.depth, j.tail) }); if (tidy) tidy(); }
      if (!roam && rnd() < j.eps) { roam = 3 + Math.floor(rnd() * 8); roamK = Math.floor(rnd() * NK); }
      const k = roam ? roamK : top(o, run.lastC); if (roam) roam--;
      if (tree) traj.push({ x: d.x, k, w: worth(o, run.lastC) });
      run.act(k);
    }
    // (self-play's own lesson: every decision of the run, with what the next NSTEP decisions really scored and the network's
    // estimate of the rest. This is what teaches "how good is the situation", on which the search leans.)
    if (tree) for (let t = 0, T = traj.length; t < T; t++) {
      let G = 0, disc = 1, i = t, end = false;
      while (i < T && i < t + NSTEP && traj[i].r !== undefined) { G += disc * traj[i].r; disc *= REWARD.GAMMA; if (traj[i].end) { end = true; break; } i++; }
      if (i === t && !end) continue;
      if (!end) { if (i >= T) continue; G += disc * traj[i].w; }
      samples.push({ x: traj[t].x, ks: [traj[t].k], g: [G], own: 1 });
    }
    const r = run.result();
    if (tidy) tidy();
    parentPort.postMessage({ tidy: !!tidy, mem: memOf(), id: j.id, kind: j.kind, ctl: j.ctl, seed: j.seed, prior, name: typeof j.style === 'string' ? j.style : null, samples, tag: tagOf(style), R, R4: run.R4, n, heat: n ? heat / n : 0, ms: Date.now() - t0, secs: j.secs, lv0: lv0 || 0, ...r, rate: run.rate, ease: run.ease, sup: run.ez[3] });
  });
} else {
  RefRun = (await import('./run.mjs')).Run;
  const args = process.argv.slice(2), has = (n) => args.includes('--' + n), val = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };
  const minutes = +val('minutes', 10), nW = +val('workers', Math.max(1, availableParallelism())), depth = +val('depth', 8), tail = +val('tail', 28), search = +val('search', 0.3), eps = +val('eps', 0.06), prior = +val('prior', 0.5);
  const STEPS_MAX = +val('steps-max', 1e9), MIN_BUF = +val('min-buf', 400);            // (look-aheads kept before the fitting starts)
  const FLOOR = 3, evalEvery = +val('eval-every', 10), out = val('out', `${here}/out`), seed0 = +val('seed', 20261221), BATCH = 256, BUF = 80000, LR = +val('lr', 5e-4), RATIO = +val('ratio', 1), EMA = +val('ema', 0.005), teacher = val('teacher', 'fan'), WD = +val('wd', 0), GATE = +val('gate', 0);
  mkdirSync(out, { recursive: true });
  const rnd = rng32(seed0 + Date.now() % 1e6), net = new MLP(SIZES, rng32(seed0), 0.1), opt = new Adam(net.p.length, LR);
  // (the runs and the exam are driven by a slow-moving average of the network: steadier than the network of the moment)
  const slow = Float64Array.from(net.p);
  let buf = [], episodes = 0, labelled = 0, updates = 0, best = -Infinity, spent = 0, bufAt = 0, base = null, bestP = null;
  if (has('resume') && existsSync(`${out}/ckpt.json`)) { const c = JSON.parse(readFileSync(`${out}/ckpt.json`, 'utf8')); net.p.set(c.params); slow.set(c.slow ?? c.params); ({ episodes, labelled, updates, best, spent } = c); base = c.base ?? null; if (existsSync(`${out}/buffer.json`)) buf = JSON.parse(readFileSync(`${out}/buffer.json`, 'utf8')); console.log(`resumed: ${episodes} runs, ${labelled} look-aheads, ${Math.round(spent / 60)} min so far, ${buf.length} kept`); }
  else if (val('init', '')) { const p = flatOf(JSON.parse(readFileSync(val('init', ''), 'utf8'))); net.p.set(p); slow.set(p); console.log(`starting from the network in ${val('init', '')}`); }
  const log = (o) => appendFileSync(`${out}/log.jsonl`, JSON.stringify(o) + '\n');
  // (the fit is to the AVERAGE of what the look-aheads found, a rare disaster included: a run that ends weighs ten steps and
  // more. Only an error beyond HUB is held back, so that one freak result cannot throw the network. With the hold at 1, as it
  // was up to v4, the fit went to the usual result and the rare disaster was passed over: weak drivers were sped up.)
  const HUB = 6, huber = (e) => (e > HUB ? HUB : e < -HUB ? -HUB : e);
  // fit the network to the look-ahead results: a few handfuls drawn from everything kept
  const learn = (steps) => {
    if (buf.length < MIN_BUF) return null;
    const grad = new Float64Array(net.p.length), d = new Float64Array(NQ + 1); let loss = 0, seenA = 0;
    for (let s = 0; s < steps; s++) {
      grad.fill(0);
      for (let b = 0; b < BATCH; b++) {
        const { x, ks, g, w, rel } = buf[Math.floor(rnd() * buf.length)], acts = [], o = net.forward(x, acts), n = ks.length;
        d.fill(0);
        // (a run's own lesson, one setting and what came of it: that tells what the situation is worth, and nothing about the
        // setting. Fitted into the setting's share as well, as the first v9 did, a run that went badly marked down whatever
        // was set at the time, which was mostly "as the rules have it": the network learned to turn every knob away from that.)
        if (n === 1) {
          const c = split(ks[0]); let e = o[NQ] * V_SCALE - g[0]; for (let h = 0; h < c.length; h++) e += o[OFF[h] + c[h]];
          d[NQ] = huber(e) / BATCH / V_SCALE;
          net.backward(acts, d, grad); continue;
        }
        // (several settings tried at one decision on the same luck: each setting's share is fitted to how it did against the
        // others; one tried in more worlds weighs more)
        let m = 0, sw = 0; for (let i = 0; i < n; i++) { const wi = w ? w[i] : 1; m += wi * g[i]; sw += wi; } m /= sw;
        for (let i = 0; i < n; i++) { const c = split(ks[i]); let e = -(g[i] - m); for (let h = 0; h < c.length; h++) e += o[OFF[h] + c[h]]; const wi = w ? w[i] / 4 : 1, hb = wi * huber(e) / BATCH; for (let h = 0; h < c.length; h++) d[OFF[h] + c[h]] += hb; loss += wi * (Math.abs(e) <= HUB ? 0.5 * e * e : HUB * (Math.abs(e) - HUB / 2)) / n; }
        seenA++;
        if (!rel) d[NQ] = huber(o[NQ] - m / V_SCALE) / BATCH;      // (the fan's look-aheads also say what the situation is worth; the tree's are worth only against each other)
        net.backward(acts, d, grad);
      }
      opt.step(net.p, grad, 5, WD); updates++;
      for (let i = 0; i < slow.length; i++) slow[i] += EMA * (net.p[i] - slow[i]);
    }
    return seenA ? loss / seenA : 0;      // (the settings' fit, per labelled decision)
  };
  // (--learner mlx: the fitting is done by tools/rl/learner_mlx.py on the Mac's GPU, in a process of its own: the same loss
  // and step as learn() above. The runs' lessons are passed to it as they come, and its network comes back after each lot.)
  let py = null, tidyOn = null; const held = new Map();
  // The memory the system counts against the whole trainer, beside what the workers say they hold themselves (their
  // heaps in use and reserved, and their buffers): on some systems the first also counts pages already given back.
  const memLine = () => { const G = (v) => (v / 2 ** 30).toFixed(1), t = [0, 0, 0]; for (const m of held.values()) { t[0] += m[1]; t[1] += m[2]; t[2] += m[3]; }
    return `${G(process.memoryUsage().rss)} GB counted (${held.size} workers hold: heaps ${G(t[0])} of ${G(t[1])} GB, buffers ${G(t[2])} GB)`; };
  if (val('learner', 'js') === 'mlx' && !has('sweep') && !has('starts')) {
    if (teacher !== 'tree') throw new Error('--learner mlx goes with --teacher tree');
    py = spawn(val('python', 'python3'), ['-u', `${here}/learner_mlx.py`, '--sizes', SIZES.join(','), '--heads', HEADS.join(','), '--lr', LR, '--wd', WD, '--batch', BATCH, '--buf', BUF, '--min-buf', MIN_BUF, '--ratio', RATIO, '--steps-max', Math.min(STEPS_MAX, 1e6), '--ema', EMA, '--seed', seed0 % 100000], { stdio: ['pipe', 'pipe', 'inherit'] });
    py.on('exit', (c) => { if (c) { console.error(`the MLX learner stopped (${c})`); process.exit(1); } });
    createInterface({ input: py.stdout }).on('line', (line) => { const m = JSON.parse(line); if (m.ready) return console.log(`learning on MLX (${m.device})`); net.p.set(m.p); slow.set(m.slow); updates = m.steps; lastLoss = m.loss; });
    py.stdin.write(JSON.stringify({ set: Array.from(net.p), only: 1 }) + '\n');
  }
  // (every lesson is also written down, one a line, with the number of the run it came from: tools/rl/fitcheck_mlx.py reads
  // them to see how well a network fitted to some of them does on the rest. --no-lessons: leave that out)
  const r5 = (v) => Math.round(v * 1e5) / 1e5, KEEP_LESSONS = !has('no-lessons');
  const note = (samples) => { if (KEEP_LESSONS && samples.length) appendFileSync(`${out}/lessons.jsonl`, samples.map((q) => JSON.stringify({ r: episodes, x: Array.from(q.x, r5), c: q.ks.map(split), g: q.g.map(r5), w: q.w || null })).join('\n') + '\n'); };
  const teach = (samples) => { note(samples); if (!py) return learn(Math.max(2, Math.min(STEPS_MAX, Math.round(samples.length * RATIO)))); py.stdin.write(JSON.stringify({ s: samples.map((q) => ({ x: Array.from(q.x), c: q.ks.map(split), g: q.g, w: q.w || null })) }) + '\n'); return null; };
  const save = () => { writeFileSync(`${out}/ckpt.json`, JSON.stringify({ params: Array.from(net.p), slow: Array.from(slow), base, episodes, labelled, updates, best, spent: spent + (Date.now() - t0) / 1000 })); };
  const policyOf = () => { const m = new MLP(SIZES); m.p.set(slow); const j = m.toJSON(4), L = j.layers[j.layers.length - 1]; L.w = L.w.slice(0, NQ * L.n); L.b = L.b.slice(0, NQ); L.m = NQ; return { ...j, prior }; };
  let t0 = Date.now(), endAt = t0 + minutes * 60000, lastMsg = t0;
  let nextEval = t0 + (base ? Math.min(evalEvery, minutes / 2) * 60000 : 0), evalLeft = [], evalGot = [], recent = [], lastLoss = null, id = 0, stopping = false, live = 0, lastLine = t0;
  // (two runs in three start part-way up: mostly at the levels a run may be started at to see what the driver can do, some far up)
  const trainJob = () => { const big = rnd() < 0.25, u = rnd(); return { kind: 'train', seed: 2000000 + Math.floor(rnd() * 2e9), lv: u < 0.33 ? 0 : u < 0.85 ? 1 + Math.floor(rnd() * 6) : 7 + Math.floor(rnd() * 8), first: rnd() < 0.25, secs: big ? 600 : 300, depth, tail, search: big ? search / 2 : search, eps, prior, ctl: 'net', teacher, lean: leanNow() }; };
  // (the other side of self-play: who the network practises against. The crowd leans towards the kinds of driver its runs
  // go worst with of late, weak ones and daredevils, inside bounds: never a crowd of one kind.)
  const crowd = { all: null, weak: null, dare: null }, seen = (r) => { if (!r.n) return; const v = 100 * r.R / r.n; for (const k of ['all', r.tag]) if (k in crowd) crowd[k] = crowd[k] === null ? v : crowd[k] + 0.03 * (v - crowd[k]); };
  const leanNow = () => (teacher !== 'tree' || crowd.all === null ? undefined : { weak: Math.max(0.2, Math.min(0.55, 0.33 * Math.exp((crowd.all - (crowd.weak ?? crowd.all)) / 15))), dare: Math.max(0.08, Math.min(0.35, 0.15 * Math.exp((crowd.all - (crowd.dare ?? crowd.all)) / 15))) });
  // (the first exam of a training is sat by the game as it is and by the rule-based controller too: the marks to beat)
  const startEval = () => { evalGot = []; evalLeft = []; for (const ctl of base ? ['net'] : ['net', 'fixed', 'rules']) for (const style of EVAL_STYLES) EVAL_SEEDS.forEach((seed, i) => evalLeft.push({ kind: 'eval', ctl, seed, style, keep: true, first: false, secs: EVAL_SECS, depth, tail, search: 0, eps: 0, prior })); evalLeft.n = evalLeft.length; evalLeft.params = Float64Array.from(slow); evalLeft.policy = policyOf(); };
  const mean = (a, f) => a.reduce((s, r) => s + f(r), 0) / a.length, mark = (a) => +(100 * mean(a, (r) => r.R) / FULL(EVAL_SECS)).toFixed(1), mark4 = (a) => +(100 * mean(a, (r) => r.R4) / FULL(EVAL_SECS)).toFixed(1);
  const table = (got) => { const by = {}; for (const r of got) (by[r.name] ||= []).push(r); return Object.fromEntries(Object.entries(by).map(([k, a]) => [k, { mark: mark(a), alive: +mean(a, (r) => (r.final === null ? 1 : 0)).toFixed(2), early: +mean(a, (r) => (r.firstOver !== null && r.firstOver < 45 ? 1 : 0)).toFixed(2), lv: +mean(a, (r) => r.lvEnd).toFixed(1), hits: +mean(a, (r) => r.hits).toFixed(1), moves: +mean(a, (r) => r.moves).toFixed(1), rate: +mean(a, (r) => r.rate).toFixed(2), ease: +mean(a, (r) => r.ease).toFixed(2), sup: +mean(a, (r) => r.sup).toFixed(2) }])); };
  const endEval = () => {
    const of = (c) => evalGot.filter((r) => r.ctl === c), mine = of('net'), score = mark(mine);
    if (!base) { base = { fixed: mark(of('fixed')), rules: mark(of('rules')), by: Object.fromEntries(Object.entries(table(of('rules'))).map(([k, v]) => [k, v.mark])) }; log({ kind: 'baseline', fixed: { score: base.fixed, styles: table(of('fixed')) }, rules: { score: base.rules, styles: table(of('rules')) } }); console.log(`\nthe marks to beat (out of 100): the game as it is ${base.fixed} · the rule-based controller ${base.rules}`); }
    const row = { t: Math.round((spent + (Date.now() - t0) / 1000) / 60), episodes, labelled, updates, loss: lastLoss, score, v4: mark4(mine), old: +(mark4(mine) * OLD_K()).toFixed(1), fixed: base.fixed, rules: base.rules, styles: table(mine) };
    writeFileSync(`${out}/policy-latest.json`, JSON.stringify(evalLeft.policy));
    // (every network that sat an exam is kept, exam-MINUTE.json: the exam's roads are few and always the same, so the
    // "best" on them is partly the luckiest; any of these can be examined on other roads with --sweep --params FILE)
    writeFileSync(`${out}/exam-${row.t}.json`, JSON.stringify(Array.from(evalLeft.params, (v) => +v.toFixed(6))));
    // (kept as the best: the highest mark, less half of every mark by which a kind of driver falls more than FLOOR short of
    // what the rules give that kind: a network that does well on average by failing the weak is not the best)
    const short = base.by ? EVAL_STYLES.reduce((a, k) => a + Math.max(0, base.by[k] - FLOOR - row.styles[k].mark), 0) : 0, adj = +(score - short / 2).toFixed(1); row.adj = adj;
    if (adj > best) { best = adj; bestP = Float64Array.from(evalLeft.params); writeFileSync(`${out}/best.json`, JSON.stringify({ ...evalLeft.policy, score: row.score, minutes: row.t })); writeFileSync(`${out}/best-params.json`, JSON.stringify(Array.from(evalLeft.params))); }
    // (--gate G: self-play keeps its champion. A network that falls G marks short of the best on the exam's own roads does
    // not go on: the learner is put back to the best one. G is well past what luck does to an exam on the same roads.)
    else if (GATE && bestP && adj < best - GATE) { net.p.set(bestP); slow.set(bestP); row.back = 1; if (py) py.stdin.write(JSON.stringify({ set: Array.from(bestP), only: 1 }) + '\n'); }
    log(row);
    console.log(`\n[${row.t} min] exam ${row.score} (${row.v4} with the opening marked as before, ${row.old} on the old count too)${row.back ? ' (set back to the best network)' : ''}${adj < score ? ` (counted as ${adj}: some drivers worse off than under the rules)` : ''} (best ${best.toFixed(1)}; as it is ${base.fixed}, rules ${base.rules}) · ` + Object.entries(row.styles).map(([k, s]) => `${k}: ${s.mark} alive ${s.alive} lv ${s.lv} hits ${s.hits} moves ${s.moves}`).join(' · '));
    evalLeft = []; evalGot = []; save(); writeFileSync(`${out}/buffer.json`, JSON.stringify(buf));
  };
  // After training: how far should the network be trusted over the rules? The best network sits one more exam, on roads of
  // its own, once for each margin in PRIORS (0 = the network's word alone; the larger, the closer to the rules), and the rules
  // sit it too. Taken: the margin with the best mark among those that leave no kind of driver worse off than under the rules
  // (by more than SLACK marks). It is written into best.json as `prior`.
  // (--params FILE: another network than the best, e.g. ckpt.json, is examined and best.json is left alone · --sweep-seeds N: roads per kind of driver
  // · --sweep-skip K: leave out the first K of those roads, to check a choice made on them on roads it has not seen · --margins a,b: only these
  // · every run's mark is kept in OUT/sweep-runs.json, so that two networks can be compared road by road: tools/rl/pairs.mjs)
  const PRIORS = val('margins', '0,0.5,1,1.5,2,3').split(',').map(Number), SLACK = 1.5, SWEEP_SEEDS = Array.from({ length: +val('sweep-seeds', 40) }, (_, k) => 900001 + (k + +val('sweep-skip', 0)) * 130003);
  const sweep = async () => {
    const src = val('params', `${out}/best-params.json`), own = !has('params');
    if (!existsSync(src)) return;
    const raw = JSON.parse(readFileSync(src, 'utf8')), params = Float64Array.from(flatOf(raw)), jobs = [], got = [];
    for (const c of [-1, ...PRIORS]) for (const style of EVAL_STYLES) SWEEP_SEEDS.forEach((seed, i) => jobs.push({ kind: 'sweep', ctl: c < 0 ? 'rules' : 'net', prior: c, seed, style, keep: true, first: false, secs: EVAL_SECS, depth, tail, search: 0, eps: 0 }));
    const n = jobs.length;
    await new Promise((done) => {
      let left = nW;
      for (let w = 0; w < nW; w++) {
        const wk = new Worker(fileURLToPath(import.meta.url), WORKER), feed = () => wk.postMessage(jobs.length ? { ...jobs.pop(), id: 0, params } : null);
        wk.on('message', (r) => { got.push(r); feed(); }); wk.on('exit', () => { if (--left === 0) done(); }); wk.on('error', (e) => { console.error(e); process.exit(1); });
        feed();
      }
    });
    if (got.length !== n) return;
    writeFileSync(`${out}/sweep-runs.json`, JSON.stringify(got.map((r) => ({ c: r.ctl === 'rules' ? -1 : r.prior, k: r.name, seed: r.seed, m: +(100 * r.R / FULL(EVAL_SECS)).toFixed(2), a: r.final === null ? 1 : 0 }))));
    const of = (c) => got.filter((r) => (c < 0 ? r.ctl === 'rules' : r.ctl === 'net' && r.prior === c)), rules = { score: mark(of(-1)), v4: mark4(of(-1)), styles: table(of(-1)) };
    const rows = PRIORS.map((c) => ({ c, score: mark(of(c)), v4: mark4(of(c)), styles: table(of(c)) })), safe = rows.filter((r) => EVAL_STYLES.every((k) => r.styles[k].mark >= rules.styles[k].mark - SLACK));
    const pick = (safe.length ? safe : rows).reduce((a, b) => (b.score >= a.score ? b : a));      // (a tie goes to the larger margin)
    log({ kind: 'prior', src: own ? 'best' : src, seeds: SWEEP_SEEDS.length, rules, rows, pick: pick.c, safe: safe.map((r) => r.c) });
    console.log(`\ntrusting the network over the rules, on ${n / (PRIORS.length + 1)} roads kept for this (rules: ${rules.score}, ${rules.v4} with the opening marked as before · ` + EVAL_STYLES.map((k) => `${k} ${rules.styles[k].mark} alive ${rules.styles[k].alive}`).join(' · ') + ')');
    for (const r of rows) console.log(`  margin ${r.c}: ${r.score} (${r.v4} with the opening marked as before) · ` + EVAL_STYLES.map((k) => `${k} ${r.styles[k].mark} alive ${r.styles[k].alive}`).join(' · ') + (safe.includes(r) ? '' : '   (worse than the rules for some)'));
    if (!own) return console.log(`  would take: margin ${pick.c} (${pick.score} against the rules' ${rules.score}); ${src} examined, best.json left as it is`);
    const b = JSON.parse(readFileSync(`${out}/best.json`, 'utf8')); b.prior = pick.c; b.sweep = { score: pick.score, rules: rules.score, v4: pick.v4, rules4: rules.v4 }; writeFileSync(`${out}/best.json`, JSON.stringify(b));
    console.log(`  taken: margin ${pick.c} (${pick.score} against the rules' ${rules.score}; with the opening marked as before ${pick.v4} against ${rules.v4}, on the old count too ${(pick.v4 * OLD_K()).toFixed(1)} against ${(rules.v4 * OLD_K()).toFixed(1)}) → ${out}/best.json`);
  };
  // Where should a run start? The same roads and drivers from each of the levels given, with the network at the knobs
  // (--prior: its margin), and the game as it is from level 0 for comparison: the mark, who lasts, and who is wiped out early
  // (all three lives gone within 45 s).   node tools/rl/train.mjs --starts 0,2,3,4,5 [--params FILE] [--prior C] [--sweep-seeds N]
  const starts = async () => {
    const src = val('params', `${out}/best-params.json`), raw = JSON.parse(readFileSync(src, 'utf8')), params = Float64Array.from(Array.isArray(raw) ? raw : raw.slow ?? raw.params), lvs = val('starts', '0,2,3,4,5').split(',').map(Number), jobs = [], got = [];
    for (const style of EVAL_STYLES) for (const seed of SWEEP_SEEDS) { jobs.push({ kind: 'starts', ctl: 'fixed', prior: 0, seed, style, lv: 0, first: false, secs: EVAL_SECS, depth, tail, search: 0, eps: 0 }); for (const lv of lvs) for (const ctl of ['rules', 'net']) jobs.push({ kind: 'starts', ctl, prior, seed, style, lv, first: false, secs: EVAL_SECS, depth, tail, search: 0, eps: 0 }); }
    await new Promise((done) => {
      let left = nW;
      for (let w = 0; w < nW; w++) {
        const wk = new Worker(fileURLToPath(import.meta.url), WORKER), feed = () => wk.postMessage(jobs.length ? { ...jobs.pop(), id: 0, params } : null);
        wk.on('message', (r) => { got.push(r); feed(); }); wk.on('exit', () => { if (--left === 0) done(); }); wk.on('error', (e) => { console.error(e); process.exit(1); });
        feed();
      }
    });
    const line = (name, a) => { const T = table(a); return `  ${name.padEnd(16)} ${String(mark(a)).padStart(5)} · ` + EVAL_STYLES.map((k) => `${k} ${T[k].mark} alive ${T[k].alive} early ${T[k].early} lv ${T[k].lv}`).join(' · '); };
    console.log(`\nwhere to start a run, on ${SWEEP_SEEDS.length} roads for each kind of driver (margin ${prior}; ${src})`);
    console.log(line('as it is, lv 0', got.filter((r) => r.ctl === 'fixed')));
    for (const lv of lvs) for (const ctl of ['rules', 'net']) console.log(line(`${ctl}, start ${lv}`, got.filter((r) => r.ctl === ctl && r.lv0 === lv)));
    log({ kind: 'starts', src, prior, seeds: SWEEP_SEEDS.length, fixed: table(got.filter((r) => r.ctl === 'fixed')), rows: lvs.flatMap((lv) => ['rules', 'net'].map((ctl) => ({ lv, ctl, score: mark(got.filter((r) => r.ctl === ctl && r.lv0 === lv)), styles: table(got.filter((r) => r.ctl === ctl && r.lv0 === lv)) }))) });
  };
  if (has('starts')) { await starts(); process.exit(0); }
  if (has('sweep')) { await sweep(); process.exit(0); }
  console.log(`training for ${minutes} min on ${nW} workers · look-ahead ${depth}+${tail} decisions deep at ${search * 100}% of decisions → ${out}`);
  await new Promise((done) => {
    for (let w = 0; w < nW; w++) {
      const wk = new Worker(fileURLToPath(import.meta.url), WORKER); live++;
      const feed = () => {
        if (!stopping && !evalLeft.n && Date.now() >= nextEval) { nextEval = Date.now() + evalEvery * 60000; startEval(); }
        if (evalLeft.length) { const j = evalLeft.pop(); return wk.postMessage({ ...j, id: id++, params: evalLeft.params }); }
        if (stopping || Date.now() >= endAt) { if (!stopping) { stopping = true; if (!evalLeft.n) { startEval(); const j = evalLeft.pop(); return wk.postMessage({ ...j, id: id++, params: evalLeft.params }); } } return wk.postMessage(null); }
        wk.postMessage({ ...trainJob(), id: id++, params: slow });
      };
      wk.on('message', (r) => {
        // (the training's minutes are minutes at work: if the machine slept or the training was paused, the clock is put back by that much)
        { const now = Date.now(), gap = now - lastMsg; lastMsg = now; if (gap > 120000) { t0 += gap; endAt += gap; nextEval += gap; lastLine += gap; console.log(`(paused for ${Math.round(gap / 60000)} min: not counted)`); } }
        if (r.kind === 'eval') { evalGot.push(r); if (evalGot.length === evalLeft.n) endEval(); return feed(); }
        episodes++; labelled += r.samples.reduce((a, x) => a + (x.own ? 0 : 1), 0); seen(r); tidyOn = r.tidy; if (r.mem) held.set(r.mem[0], r.mem);
        for (const s of r.samples) { if (buf.length < BUF) buf.push(s); else { buf[bufAt] = s; bufAt = (bufAt + 1) % BUF; } }
        const l = teach(r.samples); if (l !== null) lastLoss = +l.toFixed(4);
        recent.push(100 * r.R / (OLD_FULL(r.secs) * OLD_K())); if (recent.length > 200) recent.shift();
        if (Date.now() - lastLine > 60000) { lastLine = Date.now(); console.log(`${Math.round((Date.now() - t0) / 60000)} min · ${episodes} runs · ${labelled} look-aheads · loss ${lastLoss} · recent score ${(recent.reduce((a, b) => a + b, 0) / recent.length).toFixed(1)} · memory ${memLine()}${tidyOn === false ? ' (the workers cannot tidy up)' : ''}`); save(); }
        feed();
      });
      wk.on('exit', () => { if (--live === 0) done(); });
      wk.on('error', (e) => { console.error(e); process.exit(1); });
      feed();
    }
  });
  save(); writeFileSync(`${out}/buffer.json`, JSON.stringify(buf)); if (py) { py.removeAllListeners('exit'); py.stdin.end(); }
  console.log(`done: ${episodes} runs, ${labelled} look-aheads, ${updates} learning steps. Best exam mark ${best.toFixed(1)} of 100 (the game as it is ${base?.fixed}, rules ${base?.rules}) → ${out}/best.json`);
  await sweep();
}
