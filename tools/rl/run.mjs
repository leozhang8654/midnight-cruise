// One practice run for the learner, that can be stopped at every decision and copied: a simulated driver on a seeded road
// (the same driver, line for line, as tools/sim/drivers.mjs drive(): tools/rl/test.mjs checks the two stay alike), the learned
// controller's knobs (the pace, with which the road speed goes, and the four parts of the easing), and a score for every decision. What "doing well" means is all in REWARD below.
//
//   const run = new Run({ seed, style, lv, first });
//   let d = run.toDecision();            // → { x (what the network sees), r (the score of the step before), done }
//   const copy = run.fork();             // an independent copy: try a move on it, see what comes of it
//   run.act(k); d = run.toDecision();    // k: where the knobs should head (see best() in js/dda-rl.js)
import { Timeline } from '../../js/timeline.js';
import { GAME, TURBO } from '../../js/cue.js';
import { FS_STEP } from '../../js/foresight.js';
import { lvOf, easeIs } from '../../js/game.js';
import { SkillObserver } from '../../js/skill.js';
import { RL, features, stepTo, capK, rails, hitAge, split, fresh, moved, ceilAt, speedPace } from '../../js/dda-rl.js';
import { Dda } from '../../js/dda.js';
import { plan } from '../bot.mjs';
import { SKILL } from '../human.mjs';
import { STYLES, C0 } from '../sim/drivers.mjs';

// The score, per decision (every 5 s). A step is worth 1 at most, so a run's score out of the most it could be reads as
// "the share of the time the game was just right":
//   zone   the hits of late, as hits a minute (each hit fading over TAU s). Inside ZONE is "just right": 1. Over it the score
//          falls, to 0 at twice the top of the zone (too hard; never under 0, so that driving on is always worth more than
//          the run ending). Under it (too easy) the score is how near the game is to the hardest it can be for this
//          driver: the level as a share of GAME.lvCap (where the game stops getting harder), times the share of the easing
//          taken off (its four parts count alike), and a tenth (SCARCE) is kept for the supply made scarce. A driver nothing
//          can touch at the top level, on an uneased road, with the spare tapes made rare scores 1: there is nothing left to do.
//   over   a crash that costs a rewind tape; END when the run ends for good (and nothing more is scored after it)
//   flip   a knob turned back within FLIP_T s of being turned the other way; move: any turn of a knob (a small cost: stay steady).
//          The four parts of the easing count as one knob here.
//   open   in the first OPEN s of a run the level is held against the fastest climb the controller's rails allow from where the
//          run started (RL.CEIL in js/dda-rl.js), not against the game's hardest: no controller may be further up yet, so a
//          run is not "too easy" for that. A slower climb than the rails allow still is. (VER 4 had no such opening:
//          topOf() without a time gives its mark, and a Run adds both up, R4 beside the scores it hands out.)
const KEPT = 12;
export const REWARD = { VER: 5, TAU: 60, ZONE: [0.5, 1.2], OVER: 3, END: 10, FLIP: 0.5, FLIP_T: 30, MOVE: 0.02, GAMMA: 0.98, SCARCE: 0.1, OPEN: 60 };
// h: hits a minute of late · top: 0 … 1, how near the game is to its hardest
export const zone = (h, top = 0) => { const [a, b] = REWARD.ZONE; return h < a ? top + (1 - top) * h / a : h <= b ? 1 : Math.max(0, 1 - (h - b) / b); };
// ez: the four parts of the easing (see, room, police, supply)
export const topOf = (g, ez, t = Infinity) => Math.min(1, lvOf(g) / (t < REWARD.OPEN ? Math.max(1, Math.min(GAME.lvCap, ceilAt(t, g.lv0 || 0))) : GAME.lvCap)) * (1 - (ez[0] + ez[1] + ez[2] + Math.max(0, ez[3])) / 4) * (1 - REWARD.SCARCE * (1 - Math.max(0, -ez[3])));

const S = SKILL, clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mix = (a, b, k) => ({ lag: a.lag + (b.lag - a.lag) * k, lapse: a.lapse + (b.lapse - a.lapse) * k, late: [a.late[0] + (b.late[0] - a.late[0]) * k, a.late[1] + (b.late[1] - a.late[1]) * k], horizon: a.horizon + (b.horizon - a.horizon) * k });
const ATTACK = new Set(['dodge', 'stumble', 'crash', 'bust']);
export const rng32 = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// A driver drawn at random between (and a little beyond) the four of tools/human.mjs, so the learner meets a crowd and not
// eleven faces. No fumbles and no missed swipes: those two styles are kept out of training, to test on drivers it never met.
export function randomStyle(rnd, lean = {}) {         // (lean: the share of weak drivers and of daredevils, where the training wants more of them)
  // (a third of the drivers are drawn from the weak end: a beginner who is driven off the road is the worst the game can do)
  const c = (v) => clamp(v, 0, 1), u = rnd() < (lean.weak ?? 0.33) ? rnd() * 0.4 - 0.1 : rnd() * 1.2 - 0.1, v = c(u + (rnd() - 0.5) * 0.5), w = c(u + (rnd() - 0.5) * 0.5), m = (k, a, b) => a + (b - a) * k;   // u: overall · v, w: reflexes and foresight, each a little apart
  const N = S.novice, X = S.expert, n = rnd(), nitro = n < 0.6 ? 'balanced' : n < 0.8 ? 'hoard' : 'eager';
  // (a driver is not always the same from start to end: some get better as they go, some tire, and now and then the wheel
  // changes hands. The last two are what a controller that only ever met steady drivers handles worst.)
  const kind = rnd(), pick = (a) => a[Math.floor(rnd() * a.length)];
  if (kind < 0.12) return { learn: ['novice', rnd() < 0.5 ? 'expert' : 'skilled', 20 + Math.floor(rnd() * 40)], nitro };
  if (kind < 0.20) return { learn: [pick(['expert', 'skilled']), pick(['novice', 'average']), 40 + Math.floor(rnd() * 60)], nitro };
  if (kind < 0.26) return { swap: [pick(['expert', 'skilled', 'average']), pick(['novice', 'average']), 60 + Math.floor(rnd() * 140)], nitro };
  return { lag: m(v, N.lag + 0.06, X.lag), lapse: Math.max(0.004, m(c(u), 0.14, X.lapse)), late: [m(v, N.late[0], X.late[0]), m(v, N.late[1], X.late[1])], horizon: m(w, 1.3, 4.2), nitro, ...(rnd() < (lean.dare ?? 0.15) ? { dare: true } : {}) };
}

// a copy of anything made of plain data (objects keep their class, shared parts stay shared)
function copy(v, seen) {
  if (v === null || typeof v !== 'object') return v;
  const had = seen.get(v); if (had) return had;
  let o;
  if (ArrayBuffer.isView(v)) { o = v.slice(); seen.set(v, o); return o; }
  if (Array.isArray(v)) { o = new Array(v.length); seen.set(v, o); for (let i = 0; i < v.length; i++) o[i] = copy(v[i], seen); return o; }
  if (v instanceof Map) { o = new Map(); seen.set(v, o); for (const [k, x] of v) o.set(copy(k, seen), copy(x, seen)); return o; }
  if (v instanceof Set) { o = new Set(); seen.set(v, o); for (const x of v) o.add(copy(x, seen)); return o; }
  o = Object.create(Object.getPrototypeOf(v)); seen.set(v, o);
  for (const k of Object.keys(v)) o[k] = copy(v[k], seen);
  return o;
}

export class Run {
  // paired: the driver's luck (a late move, a jitter) is tied to the moment and not to how many moves came before, so copies of
  // a run that go different ways still meet the same lapses at the same times. Training uses it: two choices then differ by
  // the choice and less by luck. (Off, the driver is drivers.mjs' to the last digit.)
  // speed: how the road speed is set, as the learned controller has it (speedPace in js/dda-rl.js): 1 (or true) it goes with
  // the level, as the game is played · 0 (or false) it only follows the distance driven, as it did before (and as it still
  // does under the rules of js/dda.js on their own) · 2 it also runs ahead of the level on a clean streak (a try-out)
  constructor({ seed, style, lv = 0, first = false, paired = false, speed = 1 }) {
    const sk0 = typeof style === 'string' ? STYLES[style] : style;
    this.tl = new Timeline(); this.ob = new SkillObserver(); this.rules = new Dda(this.ob, { firstRun: first });      // (the rules run alongside, as in js/dda-rl.js)
    this.rs = seed * 2654435761 + 17; this.paired = paired; this.i = 0; this.rk = 0; this.rs0 = (seed * 2654435761 + 17) | 0;
    this.tl.add('start', 1, { seed, ...(lv ? { lv } : {}) }); this.tl.add('skip', 1.5);
    Object.assign(this, { sk0, sk: sk0.learn ? { ...S[sk0.learn[0]], ...sk0 } : sk0.swap ? { ...S[sk0.swap[0]], ...sk0 } : sk0, pend: [], last: 0, fireAt: 0, firstOver: null, final: null, rewinds: 0, reviveAt: 0, met: 0, gevAt: 0, nextAlgo: C0 + 1, hitT: [], T: C0 + 0.05, st: null, mid: false,
      first, rate: 1, sp: 1, spMode: +speed, lead: 0, ex: 0, spAt: 0, ez: [0, 0, 0, 0], easeAt: -1e9, downAt: -1e9, sent: 0, next: 0, moves: 0, r0: 1, e0: 0, hitAge: Infinity,     // the controller (as DdaRl in js/dda-rl.js)
      acc: 0, R4: 0, open: false, pTapes: 0, lastMove: [0, 1, 2, 3, 4].map(() => [0, -1e9]), lastC: split(0), mv: fresh() }); // the score of the step in progress
  }
  fork() { return copy(this, new Map()); }
  rnd() {
    if (this.paired) { let t = (this.rs0 ^ Math.imul(this.i + 1, 0x9e3779b1) ^ Math.imul(++this.rk, 0x85ebca6b)) | 0; t = Math.imul(t ^ (t >>> 16), 0x21f0aaad); t = Math.imul(t ^ (t >>> 15), 0x735a2d97); return ((t ^ (t >>> 15)) >>> 0) / 4294967296; }
    let a = this.rs; a |= 0; a = (a + 0x6d2b79f5) | 0; this.rs = a; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  get t() { return this.T - C0; }
  get ease() { return +((this.ez[0] + this.ez[1] + this.ez[2]) / 3).toFixed(3); }      // (the easing of the road as one number)
  // the hits of late, as hits a minute
  heat() { let h = 0; const t = this.t; for (const x of this.hitT) h += Math.exp(-(t - x) / REWARD.TAU); return h * 60 / REWARD.TAU; }
  _settle(dead) {
    if (!this.open) return 0;
    const h = this.heat(), g = this.st.g, rest = this.acc - REWARD.OVER * Math.max(0, this.pTapes - this.st.tapes);
    const r = rest + (dead ? -REWARD.END : zone(h, topOf(g, this.ez, this.t)));
    this.R4 += rest + (dead ? -REWARD.END : zone(h, topOf(g, this.ez)));
    this.open = false; this.acc = 0; return r;
  }
  // drive on to the next decision (or to the end of the run, or to `until` seconds into it)
  toDecision(until = Infinity) {
    const tl = this.tl;
    for (;;) {
      if (this.mid) throw new Error('act() first');
      if (this.t >= until) return { x: null, r: 0, done: false, cut: true };
      const T = this.T, st = (this.st = tl.stateAt(T)), sk0 = this.sk0;
      // (the simulation's once-a-second keepsakes: only the last few are ever gone back to, by a rewind; the rest would be
      // copied with every fork of the run)
      if (tl._ck.length > KEPT + 8) tl._ck.splice(1, tl._ck.length - 1 - KEPT);
      this.ob.sample(tl, T);
      for (const e of tl.gameEvents(this.gevAt, T)) { if (ATTACK.has(e.k)) this.met++; if (e.k === 'stumble' || e.k === 'crash' || e.k === 'bust') this.hitT.push(e.t - C0); }
      this.gevAt = T;
      if (sk0.learn) { const [a, b, n] = sk0.learn; this.sk = { ...sk0, ...mix(S[a], S[b], Math.min(1, this.met / n)) }; }
      if (sk0.swap) this.sk = { ...sk0, ...S[T - C0 < sk0.swap[2] ? sk0.swap[0] : sk0.swap[1]] };      // (someone else takes the wheel at that second)
      if (st.over) {
        if (this.firstOver === null) this.firstOver = st.overT - C0;
        if (st.tapes > 0) { if (!this.reviveAt) this.reviveAt = st.overT + 1.2; if (T >= this.reviveAt) { tl.add('revive', T); this.rewinds++; this.reviveAt = 0; this.pend = []; } this.T += FS_STEP; this.i++; this.rk = 0; continue; }
        this.final = st.overT - C0;
        return { x: null, r: this._settle(true), done: true };
      }
      if (T >= this.nextAlgo) {
        this.nextAlgo = T + 1;
        const g = st.g, t = g.gt;
        if (t >= this.next - RL.DECIDE + 0.5 && ((g.lvR ?? 1) !== this.rate || (g.spR ?? 1) !== this.sp || !easeIs(g, this.ez)) && this.sent) this._set(this.rate, this.ez);
        else if (t >= this.next) {
          this.r0 = this.rules.rate; this.e0 = this.rules.ease;
          this.next = t + RL.DECIDE; this.rules.decide(t);
          if (t >= (this.first ? RL.QUIET_FIRST : RL.QUIET)) { const s = this.ob.snapshot(); this.hitAge = hitAge(s); this.mid = true; return { x: features(s, g, t, this.rate, this.ez, this.rules.rate, this.rules.ease, this.mv), r: this._settle(false), done: false }; }
        }
      }
      this._drive();
    }
  }
  _set(rate, ez) { const g = this.st.g; if (Number.isFinite(rate) && rate !== g.lvR) this.tl.add('pace', this.T, { rate }); if (ez && !easeIs(g, ez)) this.tl.add('ease', this.T, { e: ez.slice() }); if (this.sp !== (g.spR ?? 1)) this.tl.add('speed', this.T, { rate: this.sp }); }
  // at the decision toDecision() stopped at: move each knob a step towards choice k
  // (within the rails of js/dda-rl.js, as in the game)
  act(k) { const g = this.st.g; this.lastC = split(k); k = capK(k, g); const [rate, ez] = rails(this, stepTo(this.rate, this.ez, k, this.rules.rate, this.rules.ease), { t: g.gt, g, k, hitAge: this.hitAge, r0: this.r0, e0: this.e0 }); this.set(rate, ez); }
  // … or set the knobs outright (for scoring another controller, js/dda.js say, by the same measure) · ease: the four parts,
  // or one number for all of them
  set(rate, ease) {
    if (!this.mid) throw new Error('not at a decision');
    const ez = Array.isArray(ease) ? ease : [ease, ease, ease, ease], d = [Math.sign(rate - this.rate), ...ez.map((v, i) => Math.sign(v - this.ez[i]))];       // (a knob already at its stop does not move)
    this.acc = 0;
    // (the cost of a move and of a turn back: once for the pace, once for the easing however many of its parts moved)
    let flip = 0;
    d.forEach((m, i) => { if (!m) return; this.moves++; const [was, at] = this.lastMove[i]; if (was && was !== m && this.t - at < REWARD.FLIP_T) flip |= i ? 2 : 1; this.lastMove[i] = [m, this.t]; });
    this.acc -= REWARD.MOVE * ((d[0] ? 1 : 0) + (d.slice(1).some((m) => m) ? 1 : 0)) + REWARD.FLIP * ((flip & 1) + (flip >> 1));
    if (rate < this.rate) this.downAt = this.st.g.gt;
    moved(this.mv, this.rate, this.ez, rate, ez, this.st.g.gt);
    const eased = d.slice(1).some((m) => m);
    if (eased) this.easeAt = this.st.g.gt;
    const g = this.st.g, [sp, lead, ex] = speedPace(this.spMode, rate, this.lead, this.ex, this.hitAge, g.gt, g, this.spAt ? g.gt - this.spAt : RL.DECIDE);
    this.lead = lead; this.ex = ex; this.spAt = g.gt;
    if (d[0] || eased || sp !== this.sp) { const r = d[0] ? rate : NaN; this.rate = rate; this.sp = sp; this.ez = ez.slice(); this.sent = 1; this._set(r, eased ? this.ez : null); }
    this.open = true; this.pTapes = this.st.tapes;
    this.mid = false; this._drive();
  }
  // the rest of one step of the driver (tools/sim/drivers.mjs, from the nitro on)
  _drive() {
    const tl = this.tl, T = this.T, st = this.st, sk = this.sk; this.T += FS_STEP; this.i++; this.rk = 0;
    if (T < st.hold) return;
    const g = st.g, tb = tl.turboAt(T);
    const want = sk.nitro === 'eager' ? g.nstock > 0 : sk.nitro === 'hoard' ? g.nstock > 0 && g.lives < 2 && (g.nstock >= GAME.nitroMax || this.rnd() < 0.02) : g.nstock > 0 && (g.lives < 2 || g.nstock >= GAME.nitroMax);
    if (!tb && want) { if (!this.fireAt) this.fireAt = T + sk.lag + 0.15; if (T >= this.fireAt) { tl.add('turbo', T); this.fireAt = 0; } } else this.fireAt = 0;
    const pend = this.pend, queue = (t, d, fix = 0) => { pend.push({ t, d, fix }); pend.sort((a, b) => a.t - b.t); };
    if (pend.length) {
      if (T >= pend[0].t) {
        const p = pend.shift();
        if (sk.miss && !p.fix && this.rnd() < sk.miss) queue(T + sk.lag, p.d, 1);
        else { tl.add('lane', T, { dir: p.d }); this.last = T; }
      }
      return;
    }
    if ((tb && tb.u < TURBO.sustain - 0.3) || T - this.last < 0.28) return;
    const safe = tb ? Math.max(0, TURBO.sustain + TURBO.recover * GAME.nitroTail + GAME.nitroGrace - tb.u - 0.15) : 0;
    const r = plan(st, { horizon: sk.horizon, tSwitch: 0.34, late: !!sk.dare, ...(safe ? { safe } : {}) });
    if (r.moves.length && r.moves[0].k === 0) {
      const t = T + sk.lag + (this.rnd() - 0.5) * 0.06 + (this.rnd() < sk.lapse ? sk.late[0] + this.rnd() * (sk.late[1] - sk.late[0]) : 0), d = r.moves[0].d;
      if (sk.slip && this.rnd() < sk.slip) {
        const f = this.rnd(), back = t + sk.lag * 0.8;
        if (f < 0.4) { queue(t, -d); queue(back, d); queue(back + 0.12, d); }
        else if (f < 0.7) { queue(t, d); queue(t + 0.1, d); queue(back + 0.1, -d); }
        else { queue(t, d); queue(t + 0.15, -d); queue(back + 0.15, d); }
      } else queue(t, d);
    }
  }
  // the measures of the run so far (as drive() reports them)
  result() { const stop = C0 + (this.final ?? this.t), g = this.tl.stateAt(Math.max(stop, C0 + 0.05)).g; return { firstOver: this.firstOver, final: this.final, rewinds: this.rewinds, hits: this.hitT.length, lvEnd: +lvOf(g).toFixed(2), score: Math.round(g.score), moves: this.moves, rating: this.ob.snapshot().rating }; }
}
