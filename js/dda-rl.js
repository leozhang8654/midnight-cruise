// ─────────────────────────────────────────────────────────────────────────────
// Dynamic difficulty, learned: the same two knobs as js/dda.js (the pace of the level, the easing of the road), but what to
// do with them comes from a small neural network trained by reinforcement learning against simulated drivers (tools/rl/).
//
// Every DECIDE s of game time it reads the skill observer and the game, and moves each knob one step up, one step down, or
// leaves it: nine choices, and the network says how well it expects each to turn out (the best one is taken). The network is
// a couple of thousand numbers (js/dda-policy.js); it does not learn while the game is played, so one version behaves the
// same for everyone. Like js/dda.js it only shapes what is still to come, through the 'pace' and 'ease'
// timeline events, and it leaves the first QUIET s of a run alone.
// The same class runs in the browser (js/main.js, with ?dda=2), in the test bench (tools/sim/algos.mjs: 'rl') and in training.
// ─────────────────────────────────────────────────────────────────────────────
import { PACE_MAX, lvOf } from './game.js';

export const RL = { VER: 2, DECIDE: 5, QUIET: 15, QUIET_FIRST: 30, RATE_STEP: 0.5, EASE_STEP: 0.25, FADE: 40, MIN_CONF: 0.3, N_OBS: 19 };
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const pct = (v, d = 0.5) => (v === null || v === undefined ? d : v / 100);

// what the network sees: all of it already known to the game (the observer's estimate, the recent hits, where the run and the knobs stand)
export function features(s, g, t, rate, ease) {
  const ages = s.hitAges, p = s.parts || {};
  let trouble = 0, recent = 0, last = 120;
  for (const a of ages) { trouble += Math.exp(-a / RL.FADE); if (a < 30) recent++; if (a < last) last = a; }
  return [
    pct(s.rating), s.rating !== null && s.confidence >= RL.MIN_CONF ? 1 : 0, s.confidence,
    pct(p.hazard), pct(p.planning), pct(p.reaction), pct(p.stability), pct(p.nitro),
    s.pressure / 100, Math.min(1.5, trouble / 3), last / 120, Math.min(1, recent / 3),
    Math.min(1.6, lvOf(g) / 25), g.lives < 2 ? 1 : 0, Math.min(1, t / 600),
    rate / PACE_MAX, ease,
    s.avoidRate === null || s.avoidRate === undefined ? 0.8 : s.avoidRate, s.reactMs === null || s.reactMs === undefined ? 0.4 : Math.min(1.5, s.reactMs / 1000),
  ];
}

// the network: layers of { n (inputs), m (outputs), w (m × n, row by row), b (m) }, tanh between them → nine numbers, one for
// each choice: choice k moves the pace by (floor(k / 3) - 1) steps and the ease by (k % 3 - 1) steps (4 = leave both)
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
export const best = (q) => { let k = 4; for (let i = 0; i < 9; i++) if (q[i] > q[k]) k = i; return k; };      // (a tie stays put)

export class DdaRl {
  // observer: the SkillObserver watching the same timeline · policy: the trained network · firstRun: this player has never finished a run
  constructor(observer, policy, { firstRun = false } = {}) { this.ob = observer; this.policy = policy; this.newRun(firstRun); }
  newRun(firstRun = false) { this.first = firstRun; this.rate = 1; this.ease = 0; this.sent = 0; this.next = 0; this.log = []; }
  // t: seconds of game time into the run · g: the game state now → what to set now: { rate?, ease? }, or null for no change
  decide(t, g) {
    // (a rewind takes the game's pace and ease back with everything else: if they are not what we last set, set them again)
    if (t >= this.next - RL.DECIDE + 0.5 && ((g.lvR ?? 1) !== this.rate || (g.ez || 0) !== this.ease) && this.sent) return { rate: this.rate, ease: this.ease };
    if (t < this.next) return null;
    this.next = t + RL.DECIDE;
    if (t < (this.first ? RL.QUIET_FIRST : RL.QUIET)) return null;
    const s = this.ob.snapshot(), x = features(s, g, t, this.rate, this.ease), k = best(values(this.policy, x));
    const rate = clamp(this.rate + (Math.floor(k / 3) - 1) * RL.RATE_STEP, 0, PACE_MAX), ease = clamp(this.ease + (k % 3 - 1) * RL.EASE_STEP, 0, 1), out = {};
    if (rate !== this.rate) { this._log(t, 'pace', this.rate, rate, s); this.rate = rate; out.rate = rate; }
    if (ease !== this.ease) { this._log(t, 'ease', this.ease, ease, s); this.ease = ease; out.ease = ease; }
    if (out.rate !== undefined || out.ease !== undefined) { this.sent = 1; return out; }
    return null;
  }
  // [seconds into the run, what, from, to, why, the level then]: the same rows as js/dda.js keeps
  _log(t, what, from, to, s) { this.log.push([Math.round(t), what, from, to, 'rl', s.lv]); if (this.log.length > 200) this.log.shift(); }
}
