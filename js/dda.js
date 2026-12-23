// ─────────────────────────────────────────────────────────────────────────────
// Dynamic difficulty: the game follows the driver (DDA roadmap, stage four).
//
// It decides from what the skill observer (js/skill.js) sees, and steers the game through two timeline events only:
//   'pace' { rate }: the threat level climbs at rate × the usual one-every-20-seconds from then on (0 holds it; these rules never bring it down)
//   'ease' { e }:    0 … 1, how much the road is eased (more time to react, longer warnings, more room between rows, longer
//                    pauses between attacks, more road before each wanted star: EASE in js/game.js)
// Both only shape what is still to come, so everything the game guarantees stays as it is: warnings already given keep their
// length, no attack is made that leaves no way through, a rewind restores both with the rest of the game.
//
// Why two: slowing the level alone does not keep a beginner alive (the test bench showed it: their hits come from traffic and
// from the wanted stars, which follow the road driven, not the level). The pace is for the good driver, who should get to
// the hard part sooner; the ease is for the one who is struggling at any level.
//
// The rules, every DECIDE s of game time:
//   · the first QUIET s of a run it leaves the game alone (QUIET_FIRST on a player's very first run: the observer has nothing
//     to go on yet, and the data collection reads the rating at 30 s untouched)
//   · trouble = the hits of the last two minutes, each fading with a time constant of FADE s (a fresh hit counts 1)
//   · pace: the pace for the rating (slower than today for a beginner, faster for an expert), halved while the trouble is deep
//   · ease: from the rating (none from EASE_AT up, full at EASE_FULL and under) plus trouble
//   · both move in steps of STEP and only when the wish has moved a whole step, so the game does not see-saw; easing off the
//     pressure is immediate, putting it back on waits (UP_WAIT s for the pace, a step every EASE_WAIT s for the ease)
// The same class runs in the browser (js/main.js, with ?dda=1) and in the test bench (tools/sim/algos.mjs: 'dda').
// ─────────────────────────────────────────────────────────────────────────────
import { GAME } from './cue.js';
import { PACE_MAX } from './game.js';
import { paceFor } from './skill.js';

export const DDA = { VER: 1, DECIDE: 5, QUIET: 15, QUIET_FIRST: 30, FADE: 40, STEP: 0.25, HYST: 0.22, UP_WAIT: 15, BRAKE_ON: 1.3, BRAKE_OFF: 0.5, EASE_WAIT: 20, EASE_AT: 55, EASE_FULL: 30, MIN_CONF: 0.3 };
const BASE = 60 / GAME.lvEvery;          // levels a minute at pace 1
const step = (v) => Math.round(v / DDA.STEP) * DDA.STEP;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class Dda {
  // observer: the SkillObserver watching the same timeline · firstRun: this player has never finished a run before
  constructor(observer, { firstRun = false } = {}) { this.ob = observer; this.newRun(firstRun); }
  // a new run begins (a new run plays at the usual pace, uneased, until we say otherwise)
  newRun(firstRun = false) { this.first = firstRun; this.rate = 1; this.ease = 0; this.brake = 0; this.sent = 0; this.next = 0; this.paceAt = -1e9; this.easeAt = -1e9; this.log = []; }
  // t: seconds of game time into the run · g: the game state now, if at hand → what to set now: { rate?, ease? }, or null for no change
  decide(t, g = null) {
    // (a rewind takes the game's pace and ease back three seconds with everything else: if they are not what we last set, set them again)
    if (g && t >= this.next - DDA.DECIDE + 0.5 && ((g.lvR ?? 1) !== this.rate || (g.ez || 0) !== this.ease) && this.sent) return { rate: this.rate, ease: this.ease };
    if (t < this.next) return null;
    this.next = t + DDA.DECIDE;
    if (t < (this.first ? DDA.QUIET_FIRST : DDA.QUIET)) return null;
    const s = this.ob.snapshot(), sure = s.rating !== null && s.confidence >= DDA.MIN_CONF;
    const trouble = s.hitAges.reduce((a, age) => a + Math.exp(-age / DDA.FADE), 0);
    const out = {};
    // the pace
    // (in real trouble, two fresh hits or so, the climb is braked to half; the brake comes off once the trouble has mostly faded)
    this.brake = trouble >= DDA.BRAKE_ON ? 1 : trouble < DDA.BRAKE_OFF ? 0 : this.brake;
    const wish = clamp((sure ? paceFor(s.rating) / BASE : 1) * (this.brake ? 0.5 : 1), 0, PACE_MAX);
    let want = Math.abs(wish - this.rate) < DDA.HYST ? this.rate : step(wish);           // (a wish must move well clear of where we are)
    if (want > this.rate && t - this.paceAt < DDA.UP_WAIT) want = this.rate;            // (back up only after a while)
    if (want !== this.rate) { this._log(t, 'pace', this.rate, want, this.brake ? 'hits' : sure ? 'rating' : 'unsure', s); this.rate = want; this.paceAt = t; out.rate = want; }
    // the ease
    const ew = clamp((sure ? clamp((DDA.EASE_AT - s.rating) / (DDA.EASE_AT - DDA.EASE_FULL), 0, 1) : 0) + clamp(0.5 * trouble - 0.25, 0, 1), 0, 1);
    let e = Math.abs(ew - this.ease) < DDA.HYST ? this.ease : step(ew);
    if (e < this.ease) e = t - this.easeAt < DDA.EASE_WAIT ? this.ease : this.ease - DDA.STEP;      // (taken away a step at a time)
    if (e !== this.ease) { this._log(t, 'ease', this.ease, e, trouble >= 0.5 ? 'hits' : 'rating', s); this.ease = e; this.easeAt = t; out.ease = e; }
    if (out.rate !== undefined || out.ease !== undefined) { this.sent = 1; return out; }
    return null;
  }
  // [seconds into the run, what, from, to, why, the level then]: what the data collection keeps as dda_log
  _log(t, what, from, to, why, s) { this.log.push([Math.round(t), what, from, to, why, s.lv]); if (this.log.length > 200) this.log.shift(); }
}
