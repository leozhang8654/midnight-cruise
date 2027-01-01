// ─────────────────────────────────────────────────────────────────────────────
// Dynamic difficulty, learned: the knobs of js/dda.js (the pace of the level, the easing of the road), but what to do with
// them comes from a small neural network trained by reinforcement learning against simulated drivers (tools/rl/). It has the
// easing in its four parts, each a knob of its own (see EASE in js/game.js): time to see things coming, room in the traffic,
// the police, and the supply (nitro and spare tapes: this one can also be made scarcer, for a driver nothing can touch).
//
// Every DECIDE s of game time it reads the skill observer and the game, and the network says where each knob should be
// heading: where the rules would have it, or one of the settings of its own (RL.PACE, RL.EASE, RL.SUP; how well it expects
// each to turn out; the best for each knob is taken). A knob heading for a harder setting of the network's moves one step at
// a time, so the game never lurches. A pace under 0 brings the level back down (to 0 at the lowest). The network is a few
// thousand numbers (js/dda-policy.js); it does not learn while the game is played, so one version behaves the same for
// everyone. Like js/dda.js it only shapes what is still to come, through the 'pace' and 'ease' timeline events, and it
// leaves the first QUIET s of a run alone.
// It starts from the rule-based controller (js/dda.js), which runs alongside without touching the game. For each knob the
// network's first choice is "as the rules would set it"; the others are settings of its own. A setting of its own has to be
// expected to turn out better than the rules' by a margin (policy.prior) before it is taken, so where the network has found
// nothing better the game is steered exactly as the rules would steer it. (The same margin then holds a knob to the choice
// it is on: it does not go back and forth over a small difference.)
// Whatever the network chooses, the rails (rails() below) keep the game from getting harder in a way that would feel unfair.
// The road speed goes with the level (speedFor() below): the pace the level is given, the car's speed is given too, through
// the 'speed' timeline event. A driver hurried up the levels gains speed as fast as the levels come, so the car is doing about
// the speed the plain game has at that level, instead of a speed that only follows the distance driven; where the level is
// held, or brought back down, the speed holds. And on a clean streak the speed runs ahead of the level (RL.LEAD, speedPace()
// below): the cleaner the driving, the faster the car. A hit ends the streak, and the speed gives some of that lead back, never
// more than the streaks had added: beyond that nothing is taken away, the car does not slow down under a driver.
// (The two ways the speed was set before can still be had, the page's ?speed=1 and ?speed=0: see speedPace() below.)
// The same class runs in the browser (js/main.js, with ?dda=2), in the test bench (tools/sim/algos.mjs: 'rl') and in training.
// ─────────────────────────────────────────────────────────────────────────────
import { GAME } from './cue.js';
import { PACE_MAX, SPEED_MAX, lvOf, easeIs, healLeft } from './game.js';
import { Dda } from './dda.js';

export const RL = {
  VER: 7, DECIDE: 5, QUIET: 10, QUIET_FIRST: 30, PACE: [-3, 0, 1, 2, 4], EASE: [0, 0.5, 1], SUP: [-1, 0, 1], RATE_STEP: 0.5, EASE_STEP: 0.25, SUP_STEP: 0.5, FADE: 40, MIN_CONF: 0.3, N_OBS: 33, FRESH: 30,
  // a run starts a little way up (unless the player chose a starting level, or has never finished a run): from there the
  // level is hurried up for the good driver and brought back down for the one it is too much for. (Level 1: with the
  // simulated players a weak driver's run is then over within the first minute about as often as in the plain game, one
  // run in eight to ten, though the first knock-out comes sooner: within 45 s in 27% of runs against 19%. From level 2 one
  // run in five is over within the minute. A good driver is on the fastest climb within seconds either way.)
  START: 1,
  // … and higher for a driver the runs before showed to be good (keepLv below; the browser remembers, js/main.js): a level
  // for every 1 / per points of the observer's rating over `from`, up to `max`. Only a run of `secs` s and a rating the
  // observer is sure of (`conf`) count, and each run moves what is remembered half of the way.
  KEEP: { from: 55, per: 0.3, max: 10, conf: 0.9, secs: 45 },
  // the rails (see rails() below): seconds without a hit before anything is made harder, seconds between two steps of taking the
  // easing away, seconds a pace that came down stays down, and the fastest climb allowed: [seconds into the run, level] (the
  // design's levels for an expert), looked CEIL_AHEAD s ahead
  CALM: 15, EASE_WAIT: 15, UP_WAIT: 15, CEIL: [[0, 0], [60, 7], [120, 13], [180, 18], [300, 20]], CEIL_AHEAD: 15,
  // the road speed goes with the level (speedFor() below): the slowest and the fastest pace it is given. The slowest is a
  // hold: while the level is held or brought down the car keeps the speed it has. (The game can bring a speed down too, a
  // pace under 0, and with the simulated players that was tried: a weak driver's car then stays near 200 MPH for the whole
  // run, where it used to reach 550, with half the score, and the training mark gains nothing by it.)
  SPEED: [0, SPEED_MAX],
  // … and on a clean streak it runs ahead of the level (speedPace() below, mode 2: the game as it is played). From `after` s
  // without a hit the speed's pace is raised a `step` at every decision, by `max` at the most; a hit ends that, and for the
  // CALM s after it the speed gives back at the pace `back` what the streaks have put it ahead by (and no more than that).
  // (As set, the lead grows for a driver who is hit less than about 1.5 times a minute and shrinks for one who is hit more:
  // by 4 levels' worth a minute at 0.5 hits a minute, 1 at 1.2, nothing at 1.5, and 2 a minute are given back at 2.2. So
  // the speed runs ahead for as long as the hits stay about where the training's measure has them "just right", 0.5 to 1.2
  // a minute, and comes back when it is the speed that is too much.)
  LEAD: { after: 20, step: 0.5, max: 2, back: 3 },
};
const pct = (v, d = 0.5) => (v === null || v === undefined ? d : v / 100);
// The pace of the road speed for a pace of the level: the same, but never under RL.SPEED[0]. (The level moves at `rate` levels
// every GAME.lvEvery s, the car moves up its speed curve `rate` times as fast as it drives, and the curve is the road a plain
// run covers level by level: so on the way up the two stay together. The speed never jumps: it is its pace that is set, and
// the rails below hold for it as they do for the level.)
export const speedFor = (rate) => Math.max(RL.SPEED[0], Math.min(RL.SPEED[1], rate));
// The pace of the road speed, in each of the ways it can be had. The game is played in mode 2. (Which of the three it should
// be is a matter of feel, not of the training mark: the simulated drivers cannot say how a speed feels, they plan in seconds,
// and with them the mark is the same in all three. The other two stay to compare it with: the page's ?speed=0 and ?speed=1.)
//   0  the speed only follows the distance driven, as it did before the controller had a say in it
//   1  the speed goes with the level (speedFor)
//   2  as 1, and on a clean streak the speed runs ahead of the level (RL.LEAD): the cleaner the driving, the faster the car.
//      A hit ends the streak and takes back some of what the streaks had added, never more than they added: the speed is
//      never under what mode 1 would have left it at. Not on the last life, and not while the level is held or coming down.
// rate: the level's pace as it is set now · lead: what the streaks have put the speed ahead by so far, in seconds of the usual
// pace (20 of them are a level's worth) · ex: the raise as it was set last · age: seconds since the last hit · t: game time ·
// g: the game · dt: seconds since the last decision → [the speed's pace, lead, ex]
export function speedPace(mode, rate, lead, ex, age, t, g, dt = RL.DECIDE) {
  if (!mode) return [1, 0, 0];
  if (mode !== 2) return [speedFor(rate), 0, 0];
  const L = RL.LEAD;
  lead = Math.max(0, lead + ex * dt);                             // (what the last raise, or the giving back, has come to since)
  const base = speedFor(rate), want = Math.min(age, t) >= L.after && g.lives >= 2 && rate > 0 ? Math.min(L.max, Math.max(0, ex) + L.step) : age < RL.CALM && lead > 0 ? -Math.min(L.back, lead / dt) : 0;
  const sp = Math.max(-SPEED_MAX, Math.min(RL.SPEED[1], base + want));
  return [sp, lead, sp - base];                                   // (the raise as it is in fact: the fastest pace there is cuts it short)
}
// the knobs' names, in the order they are kept everywhere: the pace, then the four parts of the easing
export const KNOBS = ['pace', 'see', 'room', 'police', 'supply'];

// what the network sees: all of it already known to the game (the observer's estimate, the recent hits and what dealt them,
// where the run and the knobs stand, what the rules would set, which way each knob last moved and how lately) · ez: the four
// parts of the easing as they are set · mv: for each knob [which way it last moved (−1, 0, 1), game time] (see moved())
export function features(s, g, t, rate, ez, rRate = 1, rEase = 0, mv = null) {
  const ages = s.hitAges, pol = s.hitPolice || [], p = s.parts || {};
  let trouble = 0, byPol = 0, recent = 0, last = 120;
  for (let i = 0; i < ages.length; i++) { const a = ages[i], w = Math.exp(-a / RL.FADE); trouble += w; if (pol[i]) byPol += w; if (a < 30) recent++; if (a < last) last = a; }
  return [
    pct(s.rating), s.rating !== null && s.confidence >= RL.MIN_CONF ? 1 : 0, s.confidence,
    pct(p.hazard), pct(p.planning), pct(p.reaction), pct(p.stability), pct(p.nitro),
    s.pressure / 100, Math.min(1.5, trouble / 3), last / 120, Math.min(1, recent / 3), trouble > 0 ? byPol / trouble : 0.5,
    Math.min(1, lvOf(g) / 25), g.lives < 2 ? 1 : 0, g.nstock / GAME.nitroMax, Math.min(1, healLeft(g) / 2), Math.min(1, t / 600), (g.lv0 || 0) / GAME.lvCap,
    rate / PACE_MAX, ez[0], ez[1], ez[2], ez[3], rRate / PACE_MAX, rEase,
    s.avoidRate === null || s.avoidRate === undefined ? 0.8 : s.avoidRate, s.reactMs === null || s.reactMs === undefined ? 0.4 : Math.min(1.5, s.reactMs / 1000),
    ...KNOBS.map((_, h) => (mv ? mv[h][0] * Math.max(0, 1 - (t - mv[h][1]) / RL.FRESH) : 0)),
  ];
}

// the network: layers of { n (inputs), m (outputs), w (m × n, row by row), b (m) }, tanh between them → NQ numbers: for each
// knob in turn, one for the rules' setting and one for each setting of the network's own (higher = expected to turn out better)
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
// the choices there are for each knob (0 = as the rules, i = the i-th setting of its own), where each knob's numbers start
// in the network's answer, how many numbers that is, and how many choices there are in all
const OWN = [RL.PACE, RL.EASE, RL.EASE, RL.EASE, RL.SUP];
export const HEADS = OWN.map((a) => 1 + a.length), OFF = HEADS.map((_, h) => HEADS.slice(0, h).reduce((a, b) => a + b, 0)), NQ = HEADS.reduce((a, b) => a + b, 0), NK = HEADS.reduce((a, b) => a * b, 1);
// a choice for every knob, as one number (0 = everything as the rules) ⇄ as a list, a knob each
export const split = (k) => { const c = new Array(HEADS.length); for (let h = HEADS.length - 1; h >= 0; h--) { c[h] = k % HEADS[h]; k = Math.floor(k / HEADS[h]); } return c; };
export const join = (c) => c.reduce((k, v, h) => k * HEADS[h] + v, 0);
// → the choice to take · c: the margin by which another choice has to beat the one a knob is on before it is taken · last: the
// choice each knob is on (as split() gives it; at the start of a run, and where it is left out, the rules': so a setting of
// the network's own has to beat the rules' by c to be taken up, and the rules' has to beat it by c to be gone back to. With
// the margin always on the rules' side, as it was, a knob at a setting of its own went back and forth wherever the two were
// about c apart.)
export const best = (q, c = 0, last = null) => join(HEADS.map((n, h) => { const on = last ? last[h] : 0; let b = on, v = q[OFF[h] + on] + c; for (let i = 0; i < n; i++) if (i !== on && q[OFF[h] + i] > v) { v = q[OFF[h] + i]; b = i; } return b; }));
// keep mv (see features()) up to date: the knobs went from [rate0, ez0] to [rate1, ez1] at game time t
export const fresh = () => KNOBS.map(() => [0, -1e9]);
export const moved = (mv, rate0, ez0, rate1, ez1, t) => { const m = Math.sign(rate1 - rate0); if (m) mv[0] = [m, t]; for (let i = 0; i < 4; i++) { const e = Math.sign(ez1[i] - ez0[i]); if (e) mv[i + 1] = [e, t]; } };
// one step from where a knob is towards where it should be
const toward = (v, to, step) => (to > v ? Math.min(to, v + step) : Math.max(to, v - step));
// where choice k puts the knobs now: [pace, [see, room, police, supply]] · rRate, rEase: what the rules would set. (As the
// rules: the pace at once, the easing at once when it is more and a step at a time when it is less, which is how the rules
// themselves move.) A pace of the network's own: down at once (and a level that is falling may stop falling at once), up a
// step at a time.
const paceTo = (rate, to) => (to <= rate ? to : Math.min(to, Math.max(rate, 0) + RL.RATE_STEP));
export const stepTo = (rate, ez, k, rRate, rEase) => {
  const c = split(k);
  return [c[0] ? paceTo(rate, RL.PACE[c[0] - 1]) : rRate, ez.map((v, i) => (c[i + 1] ? toward(v, OWN[i + 1][c[i + 1] - 1], i < 3 ? RL.EASE_STEP : RL.SUP_STEP) : rEase > v ? rEase : toward(v, rEase, RL.EASE_STEP)))];
};
// (past GAME.lvCap, the top of the climb the network was trained on, the level goes on rising and the game on getting harder, but
// a pace of the network's own is the usual one at most; and what it is shown of the level and of the bursts a lost life takes
// stops where its training did: features())
// The start of the next run, from what this one showed (s: the observer's snapshot, secs: how long the run has lasted):
// keepLv → the level this run speaks for (null: it says nothing yet) · keepMix → what is remembered after it ·
// keepStart → the level the next run starts at
export const keepLv = (s, secs) => (!s || s.rating === null || s.rating === undefined || s.confidence < RL.KEEP.conf || secs < RL.KEEP.secs ? null : Math.max(0, Math.min(RL.KEEP.max, (s.rating - RL.KEEP.from) * RL.KEEP.per)));
export const keepMix = (prev, lv) => (lv === null ? prev : prev === null || prev === undefined ? +lv.toFixed(2) : +((prev + lv) / 2).toFixed(2));
export const keepStart = (keep) => Math.max(RL.START, Math.round(keep ?? 0));
const P1 = 1 + RL.PACE.indexOf(1);
export const capK = (k, g) => { if (lvOf(g) < GAME.lvCap) return k; const c = split(k); if (!c[0] || RL.PACE[c[0] - 1] <= 1) return k; c[0] = P1; return join(c); };

// The rails. Whatever the network chooses, the game is not made harder in a way a driver would feel as unfair:
//   · nothing gets harder within CALM s of a hit, nor on the last life (a level that is falling may stop falling: no more)
//   · the easing is taken away a step every EASE_WAIT s at the fastest (it also holds back the wanted stars, so taking it away
//     in one go brings them all at once), and a pace that came down stays down for UP_WAIT s (no see-saw)
//   · the pace goes up a step at a time, also on the way back to the rules' pace
//   · a pace of the network's own does not take the level past the fastest climb of the design (RL.CEIL; a run that starts
//     part-way up joins that climb where its level lies on it)
// Easing off, slowing down and bringing the level down are never held back. Where the game is simply following the rules
// (js/dda.js) nothing is changed: the rules have their own waits. c: the controller (.rate, .ez where the knobs are, .easeAt,
// .downAt: game time the easing last moved and the pace last came down) · to: [rate, ez] where choice k
// would put the knobs (stepTo) · t: game time · g: the game · hitAge: seconds since the last hit · r0, e0: the rules' pace
// and easing before this decision → [rate, ez] to set
const curve = (t) => { const C = RL.CEIL; let i = 1; while (i < C.length - 1 && t > C[i][0]) i++; const [t0, l0] = C[i - 1], [t1, l1] = C[i]; return t >= t1 ? l1 : l0 + (l1 - l0) * (t - t0) / (t1 - t0); };
const curveT = (lv) => { const C = RL.CEIL; let i = 1; while (i < C.length - 1 && lv > C[i][1]) i++; const [t0, l0] = C[i - 1], [t1, l1] = C[i]; return lv >= l1 ? t1 : t0 + (t1 - t0) * (lv - l0) / (l1 - l0); };
// the level of the fastest climb t seconds into a run that started at level lv0
export const ceilAt = (t, lv0 = 0) => curve(t + curveT(lv0));
export function rails(c, to, { t, g, k, hitAge, r0, e0 }) {
  let [rate, ez] = to;
  const ch = split(k), a = ch[0], calm = hitAge >= RL.CALM && g.lives >= 2;
  if (a && rate > 1) {                                           // the fastest climb: the pace that reaches the design's level CEIL_AHEAD s on, the usual pace at least
    const room = Math.floor((ceilAt(t + RL.CEIL_AHEAD, g.lv0 || 0) - lvOf(g)) / RL.CEIL_AHEAD * GAME.lvEvery * 4) / 4;
    rate = Math.min(rate, Math.max(1, room));
  }
  if (rate > c.rate && !(a === 0 && c.rate === r0)) rate = calm && t - c.downAt >= RL.UP_WAIT ? Math.min(rate, Math.max(c.rate, 0) + RL.RATE_STEP) : Math.max(c.rate, Math.min(rate, 0));
  const may = calm && t - c.easeAt >= RL.EASE_WAIT;
  ez = ez.map((v, i) => (v < c.ez[i] && !(ch[i + 1] === 0 && c.ez[i] === e0) && !may ? c.ez[i] : v));
  return [rate, ez];
}
// seconds since the last hit the observer knows of (it keeps two minutes of them)
export const hitAge = (s) => { let m = Infinity; for (const a of s.hitAges) if (a < m) m = a; return m; };

export class DdaRl {
  // observer: the SkillObserver watching the same timeline · policy: the trained network · firstRun: this player has never finished a run
  // speed: how the road speed is set (speedPace() above: 0, 1 or 2; the game is played with 2)
  constructor(observer, policy, { firstRun = false, speed = 2 } = {}) { this.ob = observer; this.policy = policy; this.spMode = speed; this.rules = new Dda(observer); this.newRun(firstRun); }
  newRun(firstRun = false) { this.rules.newRun(firstRun); this.first = firstRun; this.rate = 1; this.sp = 1; this.lead = 0; this.ex = 0; this.spAt = 0; this.ez = [0, 0, 0, 0]; this.easeAt = -1e9; this.downAt = -1e9; this.sent = 0; this.next = 0; this.log = []; this.last = split(0); this.mv = fresh(); }
  // (the easing of the road as one number, as js/dda.js has it: for the displays)
  get ease() { return +((this.ez[0] + this.ez[1] + this.ez[2]) / 3).toFixed(3); }
  // t: seconds of game time into the run · g: the game state now → what to set now: { rate?, ease? (its four parts), speed? (the pace of the road speed) }, or null for no change
  decide(t, g) {
    // (a rewind takes the game's pace and ease back with everything else: if they are not what we last set, set them again)
    if (t >= this.next - RL.DECIDE + 0.5 && ((g.lvR ?? 1) !== this.rate || (g.spR ?? 1) !== this.sp || !easeIs(g, this.ez)) && this.sent) return { rate: this.rate, ease: this.ez.slice(), speed: this.sp };
    if (t < this.next) return null;
    const R = this.rules, r0 = R.rate, e0 = R.ease;
    this.next = t + RL.DECIDE; R.decide(t);                   // (the rules keep their own count; what they would set is this.rules.rate and .ease)
    if (t < (this.first ? RL.QUIET_FIRST : RL.QUIET)) return null;
    const s = this.ob.snapshot(), x = features(s, g, t, this.rate, this.ez, R.rate, R.ease, this.mv), k0 = best(values(this.policy, x), this.policy.prior || 0, this.last), k = capK(k0, g);
    this.last = split(k0);
    const [rate, ez] = rails(this, stepTo(this.rate, this.ez, k, R.rate, R.ease), { t, g, k, hitAge: hitAge(s), r0, e0 }), out = {};
    moved(this.mv, this.rate, this.ez, rate, ez, t);
    if (rate !== this.rate) { this._log(t, 'pace', this.rate, rate, s); if (rate < this.rate) this.downAt = t; this.rate = rate; out.rate = rate; }
    const [sp, lead, ex] = speedPace(this.spMode, this.rate, this.lead, this.ex, hitAge(s), t, g, this.spAt ? t - this.spAt : RL.DECIDE);     // (the road speed goes with the level, and ahead of it on a clean streak; it is not logged apart)
    this.lead = lead; this.ex = ex; this.spAt = t;
    if (sp !== this.sp) { this.sp = sp; out.speed = sp; }
    let eased = false;
    for (let i = 0; i < 4; i++) if (ez[i] !== this.ez[i]) { this._log(t, KNOBS[i + 1], this.ez[i], ez[i], s); this.easeAt = t; eased = true; }
    if (eased) { this.ez = ez; out.ease = ez.slice(); }
    if (out.rate !== undefined || out.speed !== undefined || eased) { this.sent = 1; return out; }
    return null;
  }
  // [seconds into the run, what, from, to, why, the level then]: the same rows as js/dda.js keeps
  _log(t, what, from, to, s) { this.log.push([Math.round(t), what, from, to, 'rl', s.lv]); if (this.log.length > 200) this.log.shift(); }
}
