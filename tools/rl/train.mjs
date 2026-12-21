// Trains the learned difficulty controller (js/dda-rl.js) against simulated drivers. The idea is AlphaZero's, cut to fit:
// look ahead in the simulator, then teach the network what the look-ahead found, and go round again with the better network.
//
//   · Practice runs: a random driver (run.mjs randomStyle) on a random road, the current network at the knobs (with a random
//     move now and then, to see other situations).
//   · Look-ahead: at some of the decisions the run is copied once for each of the nine choices. Every copy takes its choice,
//     then follows the network for DEPTH decisions more, and what is still to come after that is the network's own estimate.
//     All the copies meet the same road and the same driver, so the nine results differ by the choice and little else.
//   · Learning: the network is fitted to those results: how good the situation is (the average of the nine) and how much better
//     or worse each choice is than that average. In the game only the second part is used: take the best choice.
//
//   node tools/rl/train.mjs --minutes 180                 train for three hours on all cores (writes tools/rl/out/)
//   node tools/rl/train.mjs --minutes 180 --resume        carry on from tools/rl/out/ckpt.json
//   options: --workers W --depth D --search P (share of decisions looked ahead at) --eps E --eval-every MIN --seed S --out DIR
//   node tools/rl/export.mjs                              tools/rl/out/best.json → js/dda-policy.js
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { writeFileSync, readFileSync, mkdirSync, existsSync, appendFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MLP, Adam, rng32 } from './nn.mjs';
import { RL } from '../../js/dda-rl.js';

export const SIZES = [RL.N_OBS, 32, 32, 10];       // outputs: nine choices (better or worse than average) + how good the situation is
export const V_SCALE = 10;                         // (the situation's worth is learned in tens)
const here = dirname(fileURLToPath(import.meta.url));
// the exam during training: named drivers on roads kept for it (neither the training roads nor the bench's)
const EVAL_STYLES = ['novice', 'average', 'skilled', 'expert', 'daredevil', 'planner'], EVAL_SEEDS = [500009, 500029, 500041, 500057, 500069, 500083];

if (!isMainThread) {
  const { Run, REWARD, randomStyle } = await import('./run.mjs');
  const net = new MLP(SIZES);
  const q = (x) => net.forward(x), top = (o) => { let k = 4; for (let i = 0; i < 9; i++) if (o[i] > o[k]) k = i; return k; };
  const worth = (o) => o[9] * V_SCALE + o[top(o)];
  // the nine choices tried out from the decision `run` stands at → what each came to
  const lookAhead = (run, depth) => {
    const out = new Array(9), seen = new Map();
    for (let k = 0; k < 9; k++) {
      const key = run.after(k); if (seen.has(key)) { out[k] = out[seen.get(key)]; continue; } seen.set(key, k);
      const f = run.fork(); let G = 0, disc = 1; f.act(k);
      for (let h = 0; h < depth; h++) {
        const d = f.toDecision(); G += disc * d.r; disc *= REWARD.GAMMA;
        if (d.done) break;
        const o = q(d.x);
        if (h === depth - 1) G += disc * worth(o); else f.act(top(o));
      }
      out[k] = G;
    }
    return out;
  };
  parentPort.on('message', (j) => {
    if (j === null) return process.exit(0);
    net.p.set(j.params);
    const t0 = Date.now(), rnd = rng32(j.seed ^ 0x5bd1e995), style = j.style ?? randomStyle(rnd);
    const run = new Run({ seed: j.seed, style, lv: j.lv, first: j.first }), samples = [];
    let R = 0, n = 0, heat = 0;
    for (;;) {
      const d = run.toDecision(j.secs); R += d.r;
      if (d.done || d.cut) break;
      n++; heat += run.heat();
      const o = q(d.x);
      if (rnd() < j.search) samples.push({ x: d.x, g: lookAhead(run, j.depth) });
      run.act(rnd() < j.eps ? Math.floor(rnd() * 9) : top(o));
    }
    const r = run.result();
    parentPort.postMessage({ id: j.id, kind: j.kind, name: typeof j.style === 'string' ? j.style : null, samples, R, n, heat: n ? heat / n : 0, ms: Date.now() - t0, secs: j.secs, ...r, rate: run.rate, ease: run.ease });
  });
} else {
  const args = process.argv.slice(2), has = (n) => args.includes('--' + n), val = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };
  const minutes = +val('minutes', 10), nW = +val('workers', Math.max(1, availableParallelism())), depth = +val('depth', 6), search = +val('search', 0.3), eps = +val('eps', 0.2);
  const evalEvery = +val('eval-every', 15), out = val('out', `${here}/out`), seed0 = +val('seed', 20261221), BATCH = 128, BUF = 60000, LR = +val('lr', 1e-3);
  mkdirSync(out, { recursive: true });
  const rnd = rng32(seed0 + Date.now() % 1e6), net = new MLP(SIZES, rng32(seed0), 0.1), opt = new Adam(net.p.length, LR);
  let buf = [], episodes = 0, labelled = 0, updates = 0, best = -Infinity, spent = 0, bufAt = 0;
  if (has('resume') && existsSync(`${out}/ckpt.json`)) { const c = JSON.parse(readFileSync(`${out}/ckpt.json`, 'utf8')); net.p.set(c.params); ({ episodes, labelled, updates, best, spent } = c); if (existsSync(`${out}/buffer.json`)) buf = JSON.parse(readFileSync(`${out}/buffer.json`, 'utf8')); console.log(`resumed: ${episodes} runs, ${labelled} look-aheads, ${Math.round(spent / 60)} min so far, ${buf.length} kept`); }
  const log = (o) => appendFileSync(`${out}/log.jsonl`, JSON.stringify(o) + '\n');
  const huber = (e) => (e > 1 ? 1 : e < -1 ? -1 : e);
  // fit the network to the look-ahead results: a few handfuls drawn from everything kept
  const learn = (steps) => {
    if (buf.length < 400) return null;
    const grad = new Float64Array(net.p.length), d = new Float64Array(10); let loss = 0;
    for (let s = 0; s < steps; s++) {
      grad.fill(0);
      for (let b = 0; b < BATCH; b++) {
        const { x, g } = buf[Math.floor(rnd() * buf.length)], acts = [], o = net.forward(x, acts); let m = 0; for (let k = 0; k < 9; k++) m += g[k] / 9;
        for (let k = 0; k < 9; k++) { const e = o[k] - (g[k] - m); d[k] = huber(e) / BATCH; loss += Math.min(0.5 * e * e, Math.abs(e) - 0.5) / BATCH; }
        const ev = o[9] - m / V_SCALE; d[9] = huber(ev) / BATCH;
        net.backward(acts, d, grad);
      }
      opt.step(net.p, grad, 5); updates++;
    }
    return loss / steps;
  };
  const save = () => { writeFileSync(`${out}/ckpt.json`, JSON.stringify({ params: Array.from(net.p), episodes, labelled, updates, best, spent: spent + (Date.now() - t0) / 1000 })); };
  const policyOf = () => { const j = net.toJSON(4), L = j.layers[j.layers.length - 1]; L.w = L.w.slice(0, 9 * L.n); L.b = L.b.slice(0, 9); L.m = 9; return j; };
  const t0 = Date.now(), endAt = t0 + minutes * 60000;
  let nextEval = t0 + Math.min(evalEvery, minutes / 2) * 60000, evalLeft = [], evalGot = [], recent = [], lastLoss = null, id = 0, stopping = false, live = 0, lastLine = t0;
  const trainJob = () => { const big = rnd() < 0.25; return { kind: 'train', seed: 2000000 + Math.floor(rnd() * 2e9), lv: rnd() < 0.2 ? 3 + Math.floor(rnd() * 12) : 0, first: rnd() < 0.25, secs: big ? 600 : 300, depth, search: big ? search / 2 : search, eps }; };
  const startEval = () => { evalGot = []; evalLeft = []; for (const style of EVAL_STYLES) for (const seed of EVAL_SEEDS) evalLeft.push({ kind: 'eval', seed, style, lv: 0, first: false, secs: 300, depth, search: 0, eps: 0 }); evalLeft.n = evalLeft.length; evalLeft.params = Float64Array.from(net.p); evalLeft.policy = policyOf(); };
  const endEval = () => {
    const by = {}; for (const r of evalGot) (by[r.name] ||= []).push(r);
    const mean = (a, f) => a.reduce((s, r) => s + f(r), 0) / a.length, score = mean(evalGot, (r) => r.R / Math.max(1, r.secs / 300));
    const row = { t: Math.round((spent + (Date.now() - t0) / 1000) / 60), episodes, labelled, updates, loss: lastLoss, score: +score.toFixed(2), styles: Object.fromEntries(Object.entries(by).map(([k, a]) => [k, { R: +mean(a, (r) => r.R).toFixed(1), alive: +mean(a, (r) => (r.final === null ? 1 : 0)).toFixed(2), lv: +mean(a, (r) => r.lvEnd).toFixed(1), hits: +mean(a, (r) => r.hits).toFixed(1), moves: +mean(a, (r) => r.moves).toFixed(1), rate: +mean(a, (r) => r.rate).toFixed(2), ease: +mean(a, (r) => r.ease).toFixed(2) }])) };
    log(row); writeFileSync(`${out}/policy-latest.json`, JSON.stringify(evalLeft.policy));
    if (score > best) { best = score; writeFileSync(`${out}/best.json`, JSON.stringify({ ...evalLeft.policy, score: row.score, minutes: row.t })); }
    console.log(`\n[${row.t} min] exam ${row.score} (best ${best.toFixed(2)}) · ` + Object.entries(row.styles).map(([k, s]) => `${k}: R ${s.R} alive ${s.alive} lv ${s.lv} hits ${s.hits} moves ${s.moves}`).join(' · '));
    evalLeft = []; evalGot = []; save(); writeFileSync(`${out}/buffer.json`, JSON.stringify(buf));
  };
  console.log(`training for ${minutes} min on ${nW} workers · depth ${depth}, look-ahead at ${search * 100}% of decisions, ${eps * 100}% random moves → ${out}`);
  await new Promise((done) => {
    for (let w = 0; w < nW; w++) {
      const wk = new Worker(fileURLToPath(import.meta.url)); live++;
      const feed = () => {
        if (!stopping && !evalLeft.n && Date.now() >= nextEval) { nextEval = Date.now() + evalEvery * 60000; startEval(); }
        if (evalLeft.length) { const j = evalLeft.pop(); return wk.postMessage({ ...j, id: id++, params: evalLeft.params }); }
        if (stopping || Date.now() >= endAt) { if (!stopping) { stopping = true; if (!evalLeft.n) { startEval(); const j = evalLeft.pop(); return wk.postMessage({ ...j, id: id++, params: evalLeft.params }); } } return wk.postMessage(null); }
        wk.postMessage({ ...trainJob(), id: id++, params: net.p });
      };
      wk.on('message', (r) => {
        if (r.kind === 'eval') { evalGot.push(r); if (evalGot.length === evalLeft.n) endEval(); return feed(); }
        episodes++; labelled += r.samples.length;
        for (const s of r.samples) { if (buf.length < BUF) buf.push(s); else { buf[bufAt] = s; bufAt = (bufAt + 1) % BUF; } }
        const l = learn(Math.max(4, Math.round(r.samples.length * 1.5))); if (l !== null) lastLoss = +l.toFixed(4);
        recent.push(r.R / Math.max(1, r.secs / 300)); if (recent.length > 100) recent.shift();
        if (Date.now() - lastLine > 60000) { lastLine = Date.now(); console.log(`${Math.round((Date.now() - t0) / 60000)} min · ${episodes} runs · ${labelled} look-aheads · loss ${lastLoss} · recent score ${(recent.reduce((a, b) => a + b, 0) / recent.length).toFixed(1)}`); save(); }
        feed();
      });
      wk.on('exit', () => { if (--live === 0) done(); });
      wk.on('error', (e) => { console.error(e); process.exit(1); });
      feed();
    }
  });
  save(); writeFileSync(`${out}/buffer.json`, JSON.stringify(buf));
  console.log(`done: ${episodes} runs, ${labelled} look-aheads, ${updates} learning steps. Best exam score ${best.toFixed(2)} → ${out}/best.json`);
}
