// ─────────────────────────────────────────────────────────────────────────────
// Dynamic difficulty, learned: the same two knobs as js/dda.js (the pace of the level, the easing of the road), but what to
// do with them comes from a small neural network trained by reinforcement learning against simulated drivers (tools/rl/).
//
// Every DECIDE s of game time it reads the skill observer and the game, and the network says where each knob should be
// heading: where the rules would have it, or one of the paces in RL.PACE, one of the easings in RL.EASE (how well it expects
// each to turn out; the best of each is taken). A knob heading for a setting of the network's moves one step at a time, so the
// game never lurches. The network is a couple of
// thousand numbers (js/dda-policy.js); it does not learn while the game is played, so one version behaves the same for everyone. Like js/dda.js it only shapes what is still to come, through the 'pace' and 'ease'
// timeline events, and it leaves the first QUIET s of a run alone.
// It starts from the rule-based controller (js/dda.js), which runs alongside without touching the game. For each knob the
// network's first choice is "as the rules would set it"; the others are settings of its own. A setting of its own has to be
// expected to turn out better than the rules' by a margin (policy.prior) before it is taken, so where the network has found
// nothing better the game is steered exactly as the rules would steer it.
// The same class runs in the browser (js/main.js, with ?dda=2), in the test bench (tools/sim/algos.mjs: 'rl') and in training.
// ─────────────────────────────────────────────────────────────────────────────
import { GAME } from './cue.js';
import { PACE_MAX, lvOf } from './game.js';
import { Dda } from './dda.js';

export const RL = { VER: 3, DECIDE: 5, QUIET: 15, QUIET_FIRST: 30, PACE: [0.25, 1, 2, 4], EASE: [0, 0.5, 1], RATE_STEP: 0.5, EASE_STEP: 0.25, FADE: 40, MIN_CONF: 0.3, N_OBS: 22 };
const pct = (v, d = 0.5) => (v === null || v === undefined ? d : v / 100);

// what the network sees: all of it already known to the game (the observer's estimate, the recent hits, where the run and the knobs
// stand, what the rules would set)
export function features(s, g, t, rate, ease, rRate = 1, rEase = 0) {
  const ages = s.hitAges, p = s.parts || {};
  let trouble = 0, recent = 0, last = 120;
  for (const a of ages) { trouble += Math.exp(-a / RL.FADE); if (a < 30) recent++; if (a < last) last = a; }
  return [
    pct(s.rating), s.rating !== null && s.confidence >= RL.MIN_CONF ? 1 : 0, s.confidence,
    pct(p.hazard), pct(p.planning), pct(p.reaction), pct(p.stability), pct(p.nitro),
    s.pressure / 100, Math.min(1.5, trouble / 3), last / 120, Math.min(1, recent / 3),
    Math.min(1.6, lvOf(g) / 25), g.lives < 2 ? 1 : 0, g.nstock / GAME.nitroMax, Math.min(1, t / 600),
    rate / PACE_MAX, ease, rRate / PACE_MAX, rEase,
    s.avoidRate === null || s.avoidRate === undefined ? 0.8 : s.avoidRate, s.reactMs === null || s.reactMs === undefined ? 0.4 : Math.min(1.5, s.reactMs / 1000),
  ];
}

// the network: layers of { n (inputs), m (outputs), w (m × n, row by row), b (m) }, tanh between them → nine numbers: one for
// the rules' pace and one for each pace of RL.PACE, then one for the rules' easing and one for each easing of RL.EASE
// (higher = expected to turn out better)
export function values(policy, x) {
  let a = x;
  const L = policy.layers;
  for (let l = 0; l < L.length; l++) {
    const { n, m, w, b } = L[l], o = new Array(m);
    for (let i = 0; i < m; i++) { let v = b[i]; for (let j = 0, k = i * n; j < n; j++) v += w[k + j] * a[j]; o[i] = l < L.length - 1 ? Math.tanh(v) : v; }
    a = o;
  }
  return a;
}
export const NP = 1 + RL.PACE.length, NE = 1 + RL.EASE.length;
// → the choice to take, as one number: (the pace: 0 = as the rules, i = RL.PACE[i − 1]) × NE + (the easing: 0 = as the rules,
// i = RL.EASE[i − 1]) · c: the margin by which a setting of the network's own has to beat the rules'
export const best = (q, c = 0) => {
  let a = 0, b = 0, va = q[0] + c, vb = q[NP] + c;
  for (let i = 1; i < NP; i++) if (q[i] > va) { va = q[i]; a = i; }
  for (let i = 1; i < NE; i++) if (q[NP + i] > vb) { vb = q[NP + i]; b = i; }
  return a * NE + b;
};
// one step from where a knob is towards where it should be
const toward = (v, to, step) => (to > v ? Math.min(to, v + step) : Math.max(to, v - step));
// where choice k puts the knobs now · rRate, rEase: what the rules would set. (As the rules: the pace at once, the easing at
// once when it is more and a step at a time when it is less, which is how the rules themselves move.)
export const stepTo = (rate, ease, k, rRate, rEase) => {
  const a = Math.floor(k / NE), b = k % NE;
  return [a ? toward(rate, RL.PACE[a - 1], RL.RATE_STEP) : rRate, b ? toward(ease, RL.EASE[b - 1], RL.EASE_STEP) : rEase > ease ? rEase : toward(ease, rEase, RL.EASE_STEP)];
};
// (once the level is where the game stops getting harder, GAME.lvCap, there is nothing to hurry for: a pace of the network's
// own is the usual one at most)
const P1 = 1 + RL.PACE.indexOf(1);
export const capK = (k, g) => (lvOf(g) >= GAME.lvCap && k >= NE && RL.PACE[Math.floor(k / NE) - 1] > 1 ? P1 * NE + k % NE : k);

export class DdaRl {
  // observer: the SkillObserver watching the same timeline · policy: the trained network · firstRun: this player has never finished a run
  constructor(observer, policy, { firstRun = false } = {}) { this.ob = observer; this.policy = policy; this.rules = new Dda(observer); this.newRun(firstRun); }
  newRun(firstRun = false) { this.rules.newRun(firstRun); this.first = firstRun; this.rate = 1; this.ease = 0; this.sent = 0; this.next = 0; this.log = []; }
  // t: seconds of game time into the run · g: the game state now → what to set now: { rate?, ease? }, or null for no change
  decide(t, g) {
    // (a rewind takes the game's pace and ease back with everything else: if they are not what we last set, set them again)
    if (t >= this.next - RL.DECIDE + 0.5 && ((g.lvR ?? 1) !== this.rate || (g.ez || 0) !== this.ease) && this.sent) return { rate: this.rate, ease: this.ease };
    if (t < this.next) return null;
    this.next = t + RL.DECIDE; this.rules.decide(t);          // (the rules keep their own count; what they would set is this.rules.rate and .ease)
    if (t < (this.first ? RL.QUIET_FIRST : RL.QUIET)) return null;
    const s = this.ob.snapshot(), R = this.rules, x = features(s, g, t, this.rate, this.ease, R.rate, R.ease);
    const [rate, ease] = stepTo(this.rate, this.ease, capK(best(values(this.policy, x), this.policy.prior || 0), g), R.rate, R.ease), out = {};
    if (rate !== this.rate) { this._log(t, 'pace', this.rate, rate, s); this.rate = rate; out.rate = rate; }
    if (ease !== this.ease) { this._log(t, 'ease', this.ease, ease, s); this.ease = ease; out.ease = ease; }
    if (out.rate !== undefined || out.ease !== undefined) { this.sent = 1; return out; }
    return null;
  }
  // [seconds into the run, what, from, to, why, the level then]: the same rows as js/dda.js keeps
  _log(t, what, from, to, s) { this.log.push([Math.round(t), what, from, to, 'rl', s.lv]); if (this.log.length > 200) this.log.shift(); }
}
