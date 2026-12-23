// ─────────────────────────────────────────────────────────────────────────────
// Skill observer: watches a run and estimates how good the driver is, without touching the game.
//
// Stage one of dynamic difficulty: it only observes. It reads what the timeline already records (the driver's lane presses
// and nitro, the events the simulation derives, the state at the time it is asked) and the same forecast of the road the
// police plan with (js/foresight.js). It never writes to the timeline or to the game state, so the game plays exactly as
// before whether it runs or not. It is deterministic and runs the same in the browser and in Node:
//
//   const ob = new SkillObserver();
//   ob.sample(tl, T);          // every frame in the browser, every FS_STEP in a simulation; T must not go backwards
//   ob.snapshot();             // the estimate now (see snapshot() for the fields)
//
// Two numbers are kept apart: the driver's ability (rating, built up over the whole session) and the pressure they are
// under right now (pressure, from the last few seconds). The suggested level (suggestLv) is what the level would be if
// it climbed at a pace matched to the rating; it is advice only and nothing reads it back into the game.
// ─────────────────────────────────────────────────────────────────────────────
import { GAME } from './cue.js';
import { FS_STEP, threatGrid, wayThrough } from './foresight.js';
import { lvOf, reactAt, H_LANE, H_TWIN, H_WALK } from './game.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lin = (v, a, b) => clamp((v - a) / (b - a), 0, 1);           // 0 at a, 1 at b
const sig = (x) => 1 / (1 + Math.exp(-x));
const quant = (a, q) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const median = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const tail = (a, n) => (a.length > n ? a.slice(a.length - n) : a);

// The first version of the weights (to be calibrated against real players). A part with too little data yet is left out
// and the others are scaled up to fill its share.
export const WEIGHTS = { hazard: 0.30, planning: 0.25, reaction: 0.15, stability: 0.10, nitro: 0.10, learning: 0.10 };

// How hard each kind of hazard is, on the same scale as the driver's hazard ability (theta). Each threat level adds LV_D.
// A pass of ordinary traffic counts for little (W_PASS); a police attack for one; the bigger attacks for more.
const D_ATTACK = { ram: 0.0, heli: 0.3, twin: 0.8, walk: 1.2, slam: 0.7, cutin: 0.2 };
const THETA0 = 2, LV_D = 0.05, EZ_D = 0.8,        // (EZ_D: how much easier everything is on a fully eased road, js/dda.js)
      W_PASS = 0.04, D_PASS = -2.2;

// The pace the level would climb at (levels a minute) for a rating: the game today climbs 3 a minute for everyone.
const PACE = [[0, 0.5], [35, 1], [50, 2], [65, 3], [80, 5], [90, 6.5], [100, 7]];
export const paceFor = (r) => { for (let i = 1; i < PACE.length; i++) if (r <= PACE[i][0]) { const [a, pa] = PACE[i - 1], [b, pb] = PACE[i]; return pa + (pb - pa) * (r - a) / (b - a); } return PACE[PACE.length - 1][1]; };

export const DECIDE_EVERY = 5;      // seconds of game time between difficulty suggestions
const PRESS_HOLD = 70;              // pressure at which the suggestion stops climbing (a breather)
const MIN_CONF = 0.3;               // below this confidence the suggestion keeps the game's own pace

export class SkillObserver {
  constructor() {
    this.lastT = -Infinity; this.ei = 0;
    // ability, kept across runs in a session: the hazard model and the per-part sample lists
    this.theta = THETA0; this.thetaN = 0;
    this.react = [];            // reaction times to attacks that needed a move (s)
    this.lead = [];             // how far ahead the lane we left was going to be blocked, when we left it (s)
    this.risky = 0; this.moves = 0;
    this.revs = 0; this.selfHits = 0; this.drive = 0;  // reversals, hits from steering into something, minutes driven
    this.nitro = { held: 0, wasted: 0, cellsAfter: 0, recov: [], outrun: 0, fired: 0 };
    // what the driver goes after on purpose: energy cells taken, close calls, vehicles and cruisers smashed in a nitro burst
    this.style = { cells: 0, nears: 0, smashes: 0 };
    this.outs = [];             // every hazard outcome: [seconds driven in total, 1 got through / 0 hit, difficulty, weight], for the learning trend
    this.log = [];
    this.run = null;
  }

  _newRun(g) {
    this.run = {
      lane: 0, gtMax: 0, replayTo: -1, lives: g.lives, passed: g.passed, cells: g.cells, nstock: g.nstock,
      probes: [], attacks: [], last: null, hitGt: -1e9, hitTimes: [], hitPol: [], ease: 1, decideAt: DECIDE_EVERY, lv0: g.lv0 || 0, sug: g.lv0 || 0,
      hold: 0, pressure: 0, dens: 0, densAt: -1, onLastLifeAt: -1, drive0: this.drive, startGt: g.gt,
      atks: 0, avoided: 0, gainGt: -1e9,
      // for summary(): this run only
      rx: [], kinds: {}, hits: {}, moves: 0, series: [], seriesAt: 0, nGot: g.charges, nFired: 0, nWasted: 0,
    };
    this._note(0, `新的一局，起始 LV ${g.lv0 || 0}`);
  }

  _note(gt, msg) { this.log.push({ t: +gt.toFixed(1), msg }); if (this.log.length > 40) this.log.shift(); }

  // the hazard model: P(the driver gets through) = sigmoid(theta − difficulty), nudged after each outcome
  _outcome(ok, diff, w = 1) {
    const p = sig(this.theta - diff), k = w * Math.max(0.06, 0.6 / (1 + this.thetaN / 8));
    this.outs.push([this.drive * 60, ok ? 1 : 0, diff, w]); if (this.outs.length > 3000) this.outs.splice(0, 1000);
    this.theta = clamp(this.theta + k * ((ok ? 1 : 0) - p), -4, 8); this.thetaN += w;
  }

  sample(tl, T) {
    if (!(T > this.lastT)) return;
    const T0 = this.lastT; this.lastT = T;
    const ph = tl.phaseAt(T), st = tl.stateAt(T), evs = tl.gameEvents(T0, T);
    // inputs since the last sample (the event log only grows at its end while a run is played)
    const inputs = [];
    while (this.ei < tl.events.length && tl.events[this.ei].t <= T) { const e = tl.events[this.ei++]; if (e.type === 'lane' || e.type === 'turbo') inputs.push(e); }
    for (const e of evs) if (e.k === 'run' && this.run) { this.lastSummary = this.summary(); this.run = null; }   // (the run before: kept for whoever wants it)
    if (ph.phase !== 'cruise' || !st.run) return;
    const g = st.g;
    if (!this.run) this._newRun(g);
    this.lastG = g;
    const R = this.run, gt = g.gt, gtAt = (t) => gt - (T - t);
    for (const e of evs) if (e.k === 'revive') {
      // a rewind: the last seconds are played again. What was scored in them stays scored once; nothing in the replayed
      // stretch counts a second time.
      R.replayTo = R.gtMax; R.probes.length = 0; R.attacks.length = 0; R.lane = st.lane;
      this._note(gt, `倒带到 ${gt.toFixed(1)} s，到 ${R.replayTo.toFixed(1)} s 之前不重复计分`);
    }
    // (paused, crashed or rewinding: no driving to watch, but the hit that ended the run still has to be counted)
    const idle = st.paused || st.over || T < st.hold;
    const replay = gt <= R.replayTo, dt = Math.max(0, gt - R.gtMax);
    R.gtMax = Math.max(R.gtMax, gt);
    if (!replay) this.drive += dt / 60;
    const lv = lvOf(g), warn = reactAt(lv) + GAME.warn;
    R.lvNow = lv; R.dOff = LV_D * lv - EZ_D * (g.ez || 0);     // what the level and the easing add to every difficulty now                               // (the game's own level: it may climb at other paces than one per lvEvery)

    // ── the driver's moves, in order with the swipes that throw the car back a lane ──
    const seq = inputs.map((e) => ({ t: e.t, input: e })).concat(evs.filter((e) => e.k === 'swipe').map((e) => ({ t: e.t, swipe: e }))).sort((a, b) => a.t - b.t);
    if (!idle) for (const s of seq) {
      if (s.swipe) { R.lane = s.swipe.back; continue; }
      if (s.input.type === 'turbo') continue;
      const from = R.lane, to = clamp(from + (s.input.dir > 0 ? 1 : -1), -1, 1);
      if (to === from) continue;
      R.lane = to;
      if (!replay) this._move(g, st, from, to, gtAt(s.t));
    }
    R.lane = st.lane;

    // ── what the game did ──
    for (const e of evs) {
      const et = gtAt(e.t);
      switch (e.k) {
        case 'ramwarn': this._attack(R, 'ram', [e.lane], et, e.w, st.lane); break;
        case 'ictell': this._attack(R, 'slam', [e.lane], et, e.w, st.lane); break;
        case 'cutin': this._attack(R, 'cutin', [e.lane], et, warn, st.lane); break;
        case 'lock': {
          const kind = e.pat === H_TWIN ? 'twin' : e.pat === H_WALK ? 'walk' : 'heli';
          const lanes = e.pat === H_TWIN ? [e.lane, e.lane + e.b] : [e.lane];
          this._attack(R, kind, lanes, et, e.w, st.lane);
          break;
        }
        case 'pincer': if (R.attacks.length) R.attacks[R.attacks.length - 1].diff += 0.5; break;
        case 'stumble': case 'crash': case 'bust': {
          const by = e.by ?? 'crash';             // (a crash on the last life carries no cause: it was a vehicle)
          R.hits[by] = (R.hits[by] || 0) + 1;      // (every hit is listed, the replayed ones too; the rating counts each place once)
          R.hitGt = et;
          if (!replay) { R.hitTimes.push(et); R.hitPol.push(by === 'crash' || by === 'swipe' ? 0 : 1); }     // (dealt by the police, or met in the traffic)
          if (replay) break;
          if (by === 'swipe') this.selfHits++;
          const kind = by === 'hook' ? 'ram' : by === 'heli' ? null : by === 'slam' ? 'slam' : null;
          // the attack it belongs to fails; a hit by traffic is a failed pass
          let a = null;
          for (let i = R.attacks.length - 1; i >= 0; i--) { const x = R.attacks[i]; if (!x.done && (kind ? x.kind === kind : by === 'heli' ? ['heli', 'twin', 'walk'].includes(x.kind) : x.kind === 'cutin')) { a = x; break; } }
          if (a) this._resolve(R, a, false, et, `${a.kind} 失败`);
          else this._outcome(false, D_PASS + R.dOff, 1);
          for (const p of R.probes) if (!p.done) { p.done = 1; this.react.push(p.w + 0.3); R.rx.push(p.w + 0.3); }
          this._note(et, `被击中 (${by})，LV ${Math.floor(lv)}`);
          break;
        }
        case 'outrun': this.nitro.outrun++; break;
        // (things the driver steers for on purpose: a move that earns one of these was not a slip)
        case 'cell': R.gainGt = et; if (!replay) this.style.cells++; break;
        case 'near': R.gainGt = et; if (!replay) this.style.nears++; break;
        case 'smash': case 'shove': R.gainGt = et; if (!replay) this.style.smashes++; break;
      }
    }

    if (idle) return;

    // ── open attacks that have run their course without a hit are got through ──
    for (const a of R.attacks) if (!a.done && gt > a.t + a.w + 1.6) this._resolve(R, a, true, gt);
    R.attacks = R.attacks.filter((a) => !a.done || gt - a.t < 5);
    for (const p of R.probes) if (!p.done && gt > p.t + p.w + 1.0) { p.done = 1; this.react.push(p.w + 0.3); R.rx.push(p.w + 0.3); }   // never moved: counts as very late
    R.probes = R.probes.filter((p) => !p.done);

    // ── traffic got past (counted lightly; a hit by traffic was counted above) ──
    if (!replay && g.passed > R.passed) for (let k = g.passed - R.passed; k > 0; k--) this._outcome(true, D_PASS + R.dOff, W_PASS);
    R.passed = Math.max(R.passed, g.passed);

    // ── nitro ──
    if (!replay) this._nitro(R, g, st, inputs, gt, dt);
    R.cells = g.cells; R.nstock = g.nstock; R.lives = g.lives;

    // ── pressure (the moment) and the suggestion (every DECIDE_EVERY s) ──
    if (gt - R.densAt >= 1) { R.densAt = gt; R.dens = density(g, st.vel); }
    const sinceHit = gt - R.hitGt, active = R.attacks.some((a) => !a.done) ? 1 : 0;
    R.pressure = clamp(35 * (g.lives < 2 ? 1 : 0) + 25 * Math.exp(-Math.max(0, sinceHit) / 8) + 15 * (g.star - 1) / 4 + 15 * active + 25 * R.dens, 0, 100);
    if (gt - R.seriesAt >= 10) { R.seriesAt = gt; const s = this.snapshot(); R.series.push([Math.round(gt), s.lv, s.rating, s.confidence, s.pressure]); }
    if (gt >= R.decideAt) { R.decideAt = gt + DECIDE_EVERY; this._decide(R, g, gt, lv); }
  }

  // an attack was announced: if it is aimed at the lane we are in, time how long the driver takes to get out
  _attack(R, kind, lanes, t, w, lane) {
    if (t <= R.replayTo) return;
    const a = { kind, lanes, t, w, diff: D_ATTACK[kind] + (R.dOff ?? LV_D * R.lv0), done: 0 };
    R.attacks.push(a);
    if (lanes.includes(lane)) R.probes.push({ t, w, lanes, done: 0 });
  }
  _resolve(R, a, ok, t, why) {
    a.done = 1; R.atks++; if (ok) R.avoided++;
    const c = R.kinds[a.kind] || (R.kinds[a.kind] = { met: 0, ok: 0 }); c.met++; if (ok) c.ok++;
    this._outcome(ok, a.diff, 1);
    if (why) this._note(t, why);
  }

  _move(g, st, from, to, t) {
    const R = this.run;
    this.moves++;
    // reaction: the first move out of a lane under attack
    R.moves++;
    for (const p of R.probes) if (!p.done && p.lanes.includes(from) && !p.lanes.includes(to)) { p.done = 1; const rt = Math.max(0.05, t - p.t); this.react.push(rt); R.rx.push(rt); }
    // in a nitro burst the car smashes through whatever it meets: steering there is hunting for vehicles to hit, so a lane with
    // something in it is the lane to take. It says nothing about planning or steadiness.
    if (st.nOn) { R.last = { from, to, t, needed: true }; return; }
    // planning: how early we left the lane we left, and whether the lane we took still had a way through
    const grid = threatGrid(g, st.vel, { horizon: 4 }), b = grid.blocked[from + 1];
    let k = 0; while (k <= grid.K && !b[k]) k++;
    const lead = k <= grid.K ? k * FS_STEP : null;
    if (lead !== null) this.lead.push(lead);
    // reversals: a move nothing called for (the lane we left was clear as far as the forecast reaches, 4 s), then straight back,
    // and nothing gained by it: weaving to sweep up energy cells or to shave past traffic for a close call is a skill, not a slip.
    // (Nor does fidgeting while the police still hold us at the roadside count.)
    if (R.last && R.last.to === from && R.last.from === to && t - R.last.t < 0.7 && !R.last.needed && R.gainGt < R.last.t && t > GAME.introT + 2) { this.revs++; this._note(t, '来回换道'); }
    R.last = { from, to, t, needed: lead !== null };
    // (risky: staying put was fine, needing no move at all, and the lane taken leaves no way through)
    if (wayThrough(grid, from, 0, 0.34) === 1 && !wayThrough(grid, to, 0, 0.34)) { this.risky++; this._note(t, '换进了没有出路的车道'); }
    if (this.lead.length > 200) this.lead.shift();
    if (this.react.length > 200) this.react.shift();
  }

  _nitro(R, g, st, inputs, gt, dt) {
    const N = this.nitro, max = GAME.nitroMax;
    if (g.cells > R.cells && g.charges > 0) { N.cellsAfter += g.cells - R.cells; if (R.nstock >= max) N.wasted += g.cells - R.cells; }
    if (g.nstock > 0) N.held += dt;
    // on the last life with a charge in stock: how long until it is fired to get the life back
    if (g.lives < 2 && g.nstock > 0) { if (R.onLastLifeAt < 0) R.onLastLifeAt = gt; }
    else if (R.onLastLifeAt >= 0) { if (g.lives >= 2) N.recov.push(gt - R.onLastLifeAt); R.onLastLifeAt = -1; }
    if (g.cells > R.cells && R.nstock >= max && g.charges > 0) R.nWasted += g.cells - R.cells;
    if (g.nstock < R.nstock) { N.fired++; R.nFired++; }
  }

  _decide(R, g, gt, lv) {
    const s = this.snapshot(), pace = s.confidence < MIN_CONF || s.rating === null ? 60 / GAME.lvEvery : paceFor(s.rating);
    const before = R.sug;
    if (R.pressure >= PRESS_HOLD) { R.hold++; if (R.hold === 1) this._note(gt, `压力 ${Math.round(R.pressure)}，建议暂停升级，给一点喘息`); }
    else {
      if (R.hold) this._note(gt, '压力回落，恢复升级');
      // however good the driver is on the whole, how they are doing at this level right now counts: one hit in the last minute
      // halves the pace, two or more stop the climb (the level itself never comes down, and has no ceiling here: the game's
      // own level runs on past lvCap)
      const recent = R.hitTimes.filter((t) => gt - t < 60).length, ease = recent >= 2 ? 0 : recent === 1 ? 0.5 : 1;
      if (ease !== R.ease) this._note(gt, ease === 0 ? `最近一分钟被击中 ${recent} 次，建议先不升级` : ease < 1 ? '最近一分钟被击中 1 次，建议升级放慢一半' : '一分钟没被击中，恢复正常升级');
      R.ease = ease; R.hold = 0; R.sug += ease * pace * DECIDE_EVERY / 60;
    }
    const d = R.sug - lv;
    if (Math.floor(before) !== Math.floor(R.sug) && Math.abs(d) >= 2) this._note(gt, d > 0 ? `表现超出当前难度，建议 LV ${Math.floor(R.sug)}（现在 ${Math.floor(lv)}）` : `建议放慢到 LV ${Math.floor(R.sug)}（现在 ${Math.floor(lv)}）`);
  }

  // What this run was, for keeping (stage five, data collection): counts and distributions, no raw input.
  //   metrics: reaction-time histogram (50 ms buckets, the last one is 1 s and over), lane changes, encounters and the ones got
  //   through by kind of attack, hits by cause, nitro charges got / fired / cells wasted at a full stock, the parts and the rating
  //   at the end · timeline: every 10 s of the run, [t, lv, rating, confidence, pressure]
  summary() {
    const R = this.run, s = this.snapshot();
    if (!R) return null;
    const hist = new Array(21).fill(0); for (const v of R.rx) hist[Math.min(20, Math.floor(v / 0.05))]++;
    return {
      metrics: {
        reactHist50ms: hist, laneChanges: R.moves, attacks: R.kinds, hits: R.hits,
        nitro: { got: this.lastG ? this.lastG.charges - R.nGot : 0, fired: R.nFired, wastedCells: R.nWasted },
        parts: s.parts, rating: s.rating, confidence: s.confidence, secs: Math.round(R.gtMax),
      },
      timeline: R.series.slice(),
    };
  }

  // The estimate now. Every part is 0–100, or null while there is too little data for it.
  //   rating: the weighted ability · confidence 0–1 · pressure 0–100 (this moment) · parts · reactMs · avoidRate (attacks
  //   got through, this run) · lv (the game's level) · suggestLv / pace (the advice) · trend: 1 up, −1 down, 0 level · log
  snapshot() {
    const R = this.run, parts = {};
    // reaction: a driver does not always move the instant a warning shows (there may be time to spare), so the quick end of their
    // reactions shows what they can do: the fastest third of the last twenty
    const rm = quant(tail(this.react, 20), 0.33);
    parts.reaction = this.react.length >= 3 ? Math.round(100 * lin(rm, 0.8, 0.3)) : null;
    // planning: many moves are made at the last comfortable moment, whoever drives, so it is read from the two ends:
    //   · how often they are out of a lane with more than a second to spare (they saw it coming)
    //   · how tight their latest moves are (the quarter made closest to the obstacle)
    //   · and how rarely they move into a lane with no way through
    const Ld = tail(this.lead, 60), early = Ld.filter((v) => v > 1).length / Math.max(1, Ld.length), tight = quant(Ld, 0.25);
    parts.planning = Ld.length >= 8 ? Math.round(100 * (0.5 * lin(early, 0.05, 0.3) + 0.35 * lin(tight, 0.1, 0.4) + 0.15 * (1 - lin(this.risky / Math.max(1, this.moves), 0, 0.1)))) : null;
    // stability: the share of moves that were slips (a sideswipe counts double). A fast driver makes many moves a minute, so it is
    // the share that tells, not the count.
    parts.stability = this.drive >= 0.5 && this.moves >= 10 ? Math.round(100 * (1 - lin((this.revs + 2 * this.selfHits) / this.moves, 0, 0.12))) : null;
    parts.hazard = this.thetaN >= 4 ? Math.round(100 * lin(this.theta, 1.5, 3.5)) : null;
    const N = this.nitro;
    if (N.cellsAfter >= 60 || N.recov.length) {
      const waste = N.cellsAfter ? N.wasted / N.cellsAfter : 0, rec = N.recov.length ? median(N.recov) : null;
      const care = rec === null ? 1 - lin(waste, 0, 0.5) : 0.5 * (1 - lin(waste, 0, 0.5)) + 0.5 * lin(rec, 8, 1.5);
      const hunt = N.fired ? lin(this.style.smashes / N.fired, 0, 5) : null;        // … and what a burst is made to pay: vehicles smashed per burst
      parts.nitro = Math.min(100, Math.round(100 * (hunt === null ? care : 0.65 * care + 0.35 * hunt) * 0.9 + Math.min(10, N.outrun * 2)));
    } else parts.nitro = null;
    // learning: against the ability fitted to everything so far, does the driver do better in the last minute than in the two
    // before it? (difficulty is allowed for, so a driver who stays as good as they were scores 50)
    const now = this.drive * 60, res = (a, b) => { let r = 0, w = 0, n = 0; for (const [t, ok, d, ww] of this.outs) if (t >= a && t < b) { r += ww * (ok - sig(this.theta - d)); w += ww; if (ww >= 1) n++; } return n >= 8 ? r / w : null; };
    const late = now >= 240 ? res(now - 60, now + 1) : null, before = late !== null ? res(now - 180, now - 60) : null;
    parts.learning = late !== null && before !== null ? Math.round(100 * clamp(0.5 + (late - before) * 3, 0, 1)) : null;
    let sw = 0, sum = 0; for (const k in WEIGHTS) if (parts[k] !== null) { sw += WEIGHTS[k]; sum += WEIGHTS[k] * parts[k]; }
    const obs = this.react.length + this.lead.length / 2 + Math.min(this.thetaN, 60);
    const confidence = +(1 - Math.exp(-obs / 30)).toFixed(2);
    // (while the evidence is thin the rating is pulled towards the middle, so a lucky or unlucky first half-minute does not swing it)
    const rating = sw > 0.3 ? Math.round(50 + (sum / sw - 50) * Math.min(1, confidence / 0.6)) : null;
    const lv = R ? R.lvNow ?? R.lv0 : 0, sug = R ? R.sug : 0;
    return {
      rating, confidence, pressure: R ? Math.round(R.pressure) : 0, parts,
      reactMs: rm === null ? null : Math.round(rm * 1000), avoidRate: R && R.atks ? +(R.avoided / R.atks).toFixed(3) : null,
      lv: Math.floor(lv), suggestLv: Math.floor(sug), pace: +((rating === null || confidence < MIN_CONF ? 60 / GAME.lvEvery : paceFor(rating)) * (R ? R.ease : 1)).toFixed(2),
      trend: sug - lv > 0.5 ? 1 : sug - lv < -0.5 ? -1 : 0, holding: R ? R.hold > 0 : false, nextDecide: R ? Math.max(0, R.decideAt - R.gtMax) : null,
      // the driver's way of playing (a minute, and per burst): not part of the rating, but it explains their moves
      style: { cellsPerMin: this.drive > 0.2 ? Math.round(this.style.cells / this.drive) : null, nearsPerMin: this.drive > 0.2 ? +(this.style.nears / this.drive).toFixed(1) : null, smashesPerBurst: this.nitro.fired ? +(this.style.smashes / this.nitro.fired).toFixed(1) : null },
      hitAges: R ? R.hitTimes.filter((t) => R.gtMax - t < 120).map((t) => +(R.gtMax - t).toFixed(1)) : [],     // seconds since each hit of the last two minutes
      hitPolice: R ? R.hitPol.filter((_, i) => R.gtMax - R.hitTimes[i] < 120) : [],     // … and for each: 1 = dealt by the police, 0 = met in the traffic
      theta: +this.theta.toFixed(2), log: this.log.slice(-8),
    };
  }
}


// how crowded the next two seconds of road are: the share of (lane, time) cells that are blocked, police included
function density(g, vel) {
  const grid = threatGrid(g, vel, { horizon: 2 }); let n = 0, all = 0;
  for (const b of grid.blocked) for (let k = 0; k <= grid.K; k++) { all++; n += b[k]; }
  return all ? clamp((n / all - 0.15) / 0.45, 0, 1) : 0;
}
