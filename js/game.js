// ─────────────────────────────────────────────────────────────────────────────
// The game simulation: highway traffic, pickups, collisions, score, and the police.
// Pure and deterministic: stepGame(g, input, out) advances the state object `g` by one fixed step.
// No DOM, no three.js — it runs on the main thread, in the AudioWorklet and in Node (tools/bot.mjs).
// Coordinates: z runs along the road, the player's car is at z = g.gd; x = lane × ROAD.lane.
// ─────────────────────────────────────────────────────────────────────────────
import { GAME, ROAD } from './cue.js';
import { FS_STEP, threatGrid, markCells, copyGrid, widen, wayThrough, searcher } from './foresight.js';

export const NV = 64, VF = 11;     // vehicle pool: [type, lane, z, v, halfLen, flags, a, b, id, signal time, move time]
export const NC = 40, CF = 10;     // cell lines:   [count, x (lanes), z0, spacing, takenMask, lane it is going to, sideways speed, cells fading out since, which, where]
export const PICK_FADE = 0.3;       // a pickup with no lane left to go to fades out over this long (the cells of a line that are in the way)
// T_BLOCK: a cruiser of a rolling roadblock · T_WEAVE: a cruiser weaving between the middle lane and one side
export const T_CAR = 1, T_VAN = 2, T_TRUCK = 3, T_TAXI = 4, T_BLOCK = 5, T_WEAVE = 6;
export const HALF_L = [0, 2.4, 2.75, 6.2, 2.4, 2.4, 2.4];
export const HALF_W = [0, 1.05, 1.15, 1.4, 1.05, 1.05, 1.05];
export const CAR_HL = 2.2, CAR_HW = 0.95;
export const POL_HL = 2.4, POL_HW = 1.05;                  // the pursuit car
// pursuit car modes: on the tail, lining up with the grappler out, lunging, dropping back, hooked onto our rear wheel
export const P_TAIL = 0, P_WARN = 1, P_CHARGE = 2, P_BACK = 3, P_HOOK = 4;
// the interceptor: away, coming up beside us, riding level, slamming across, holding the lane it took, dropping back
export const I_OFF = 0, I_COME = 1, I_PACE = 2, I_TELL = 3, I_SLAM = 4, I_HOLD = 5, I_LEAVE = 6, I_FLUNG = 7;   // … thrown off the road by a nitro burst
export const H_LANE = 0, H_TWIN = 1, H_WALK = 2;           // the helicopter's attacks
// the grappler (a net on a fork ahead of the cruiser's bumper) reaches our rear wheel at this distance, within this offset
export const HOOK_Z = POL_HL + CAR_HL + 1.25, HOOK_W = 1.7;
const LAT = 1, LON = 2, THREAT = 4, NEAR = 8, PASSED = 16, WARNED = 32;
export const COMMIT = 64, SIDE = 128;      // a weaving cruiser has picked its lane (SIDE: the side lane, else the middle)
const ANN = 256; export const STEADY = 2048, MIRROR = 4096, NASTY = 8192;   // … NASTY: this lane change is aimed at us            // the cruiser of a rolling roadblock that announces it · a roadblock that does not brake (one of its cruisers is crossing over)
// A vehicle that will steer across one lane as we close in (a taxi; a car or van merging; a cruiser): a = which way,
// b = when it began to signal (0: not yet; negative: when it finished), and the lane it starts from is kept in its flags.
export const fromLane = (fl) => ((fl >> 9) & 3) - 1;
const crosses = (veh, o) => veh[o] !== T_TRUCK && veh[o] !== T_WEAVE && veh[o + 6] !== 0;
// the lanes it takes up between now and the end of its move, or null
export const crossing = (veh, o) => (crosses(veh, o) ? [fromLane(veh[o + 5]), fromLane(veh[o + 5]) + veh[o + 6]] : null);
// A lane change the way a car steers it: m = 0..1 through the move → 0..1 across the lane, with no sideways speed or
// acceleration at either end (a sine ramp). sCurveD is its slope, sCurveA its curvature.
const TAU = Math.PI * 2;
export const sCurve = (m) => (m <= 0 ? 0 : m >= 1 ? 1 : m - Math.sin(TAU * m) / TAU);
export const sCurveD = (m) => (m <= 0 || m >= 1 ? 0 : 1 - Math.cos(TAU * m));
export const sCurveA = (m) => (m <= 0 || m >= 1 ? 0 : TAU * Math.sin(TAU * m));
// The weaving cruiser, t seconds into its cycle: 0 = in the middle lane, 1 = in the side lane. k: 0 position, 1 speed (per s), 2 acceleration.
export function weave(t, k = 0) {
  const D = GAME.weaveHold, M = GAME.weaveMove, P = 2 * (D + M); let u = t % P; if (u < 0) u += P;
  let m, s = 1;
  if (u < D) return 0; else if (u < D + M) m = (u - D) / M; else if (u < 2 * D + M) return k ? 0 : 1; else { m = (u - 2 * D - M) / M; s = -1; }
  return k === 0 ? (s > 0 ? sCurve(m) : 1 - sCurve(m)) : k === 1 ? s * sCurveD(m) / M : s * sCurveA(m) / (M * M);
}
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
// The threat level, and what follows from it: [value at level 0, the limit, change per level] → the value at level lv
// (past GAME.lvCap a value with a fourth number goes on from its limit towards that number, ever closer: see `over`)
const ramp = (r, lv, up) => (up ? Math.min(r[1], r[0] + r[2] * lv) : Math.max(r[1], r[0] - r[2] * lv)) + (r.length > 3 ? (r[3] - r[1]) * over(lv) : 0);
// How far the game has gone past the climb as first designed: 0 up to GAME.lvCap, then x / (x + lvOver) for x levels past it. It
// rises with every level and never reaches 1: there is no level at which the game stops getting harder.
export const over = (lv) => { const x = lv - GAME.lvCap; return x > 0 ? x / (x + GAME.lvOver) : 0; };
// A run can start part-way up (the starting level in the settings). By default the level climbs one every lvEvery seconds; a
// difficulty algorithm can change how fast it climbs from now on with a 'pace' event (see setPace): lvB is the level banked when the
// pace last changed (at game time lvT), lvR the pace since (1 = the usual climb, 0 = hold, under 0 the level comes back down, to 0
// at the lowest: for a driver it has run away from). Left alone it only climbs.
export const lvOf = (g) => (g.lvR === undefined ? (g.lv0 || 0) + g.gt / GAME.lvEvery : Math.max(0, g.lvB + (g.gt - g.lvT) * g.lvR / GAME.lvEvery));
export const PACE_MAX = 4, PACE_MIN = -4;
// (From the first pace event on the traffic's wander keeps an honest clock, swOn: see sway.)
export function setPace(g, rate) { const lv = lvOf(g); g.lvB = lv; g.lvT = g.gt; g.lvR = Math.max(PACE_MIN, Math.min(PACE_MAX, +rate || 0)); if (!g.swOn) { g.swOn = 1; g.swL = Math.min(lv, GAME.lvCap); } }
// Ease: a second thing a difficulty algorithm can set, for a driver the road is too much for at any level (an 'ease' event; see
// setEase). It comes in four parts, each 0 … 1, set all together (one number) or each on its own ([see, room, police, supply]):
//   see     (ezT) more time to see things coming, and longer warnings
//   room    (ezG) more room between rows of traffic, fewer cut-ins
//   police  (ezP) longer pauses between attacks and after a hit, more road before each wanted star
//   supply  (ezS) a nitro charge from fewer cells (far fewer on the last life with no charge in hand: GAME.nitroRescue), and
//           the next spare tape sooner. This one also goes the other way, down to
//           −1, for a driver nothing can touch: the next spare tape comes later (the nitro is left alone: it is the fun of the game)
// g.ez is the easing of the road as one number (the mean of the first three). At 0 (the default) the game is exactly as it was.
export const EASE = { react: 0.3, gap: 0.4, cad: 1.0, cut: 2.0, rest: 1.5, star: 1.5, nitro: 0.4, tape: 1.0 };
export const easeOf = (g) => g.ez || 0;
export function setEase(g, e) {
  const c = (v, lo = 0) => Math.max(lo, Math.min(1, +v || 0));
  if (Array.isArray(e)) { g.ezT = c(e[0]); g.ezG = c(e[1]); g.ezP = c(e[2]); g.ezS = c(e[3], -1); g.ez = (g.ezT + g.ezG + g.ezP) / 3; } else g.ez = g.ezT = g.ezG = g.ezP = g.ezS = c(e);
}
// is the game eased as e says (one number, or the four parts)?
export const easeIs = (g, e) => (Array.isArray(e) ? (g.ezT || 0) === e[0] && (g.ezG || 0) === e[1] && (g.ezP || 0) === e[2] && (g.ezS || 0) === e[3] : (g.ezT || 0) === e && (g.ezG || 0) === e && (g.ezP || 0) === e && (g.ezS || 0) === e);
export const reactAt = (lv) => ramp(GAME.react, lv);                                   // the time a driver is given to see something coming
export const blinkAt = (lv) => ramp(GAME.sigBlink, lv), moveAt = (lv) => ramp(GAME.sigMove, lv);   // a lane change: signalled for, steered in
export const taxiAtFor = (lv) => blinkAt(lv) + moveAt(lv) + 0.5;                        // a planned lane change starts this long before we arrive
// Every car, van and taxi wanders across its lane, more as the level rises (lanes; k = 1: its rate of change per second).
// x: the game's swX. The wander's phase is its rate × the game time, and the rate grows with the level: while the level
// climbs at its usual pace that is all there is to it (x = 0, as the game has always been). Once a difficulty algorithm sets
// the pace, a level moving fast, late in a run, would spin the phase forward or back much faster than the forecast
// (js/foresight.js) reckons with; swX takes that out (stepGame keeps it), so the wander then turns at its rate for the level
// and nothing else, whichever way and however fast the level moves.
export function sway(type, id, gt, lv, k = 0, lv0 = 0, x = 0) {
  if (type > T_TAXI) return 0;
  const tr = type === T_TRUCK ? 0.33 : 1, A = Math.min(GAME.sway[2], GAME.sway[0] + GAME.sway[1] * lv) * tr, w0 = 1.1 + 0.17 * (id % 5), w = w0 * (1 + GAME.swayRate * Math.min(lv, GAME.lvCap)), p = w * gt + w0 * x + id * 1.7;
  return A * (k ? w * Math.cos(p) : Math.sin(p)) + jink(id, gt, k, lv0) * tr;
}
// … and now and then a sudden swerve, decided per vehicle and per window of time (so it is the same however the timeline is stepped)
const h01 = (a, b) => { let t = Math.imul(a ^ 0x9E3779B9, 0x85EBCA6B) ^ Math.imul(b + 0x632BE5AB, 0xC2B2AE35); t ^= t >>> 15; t = Math.imul(t, 0x2C1B3C6D); t ^= t >>> 12; return (t >>> 0) / 4294967296; };
export function jink(id, gt, k = 0, lv0 = 0) {
  const J = GAME.jink, off = (id % 13) * 0.37, n = Math.floor((gt + off) / J.win); if (n < 2) return 0;
  const lw = Math.min(GAME.lvCap, lv0 + (n * J.win - off) / GAME.lvEvery);                     // the level when this window began
  if (h01(id, n) >= Math.min(J.p[2], J.p[0] + J.p[1] * lw)) return 0;
  const D = Math.max(J.dur[1], J.dur[0] - J.dur[2] * lw), u0 = h01(id + 7919, n) * (J.win - D), m = (gt + off - n * J.win - u0) / D;
  if (m <= 0 || m >= 1) return 0;
  const A = Math.min(J.amp[2], J.amp[0] + J.amp[1] * lw) * (h01(id + 104729, n) < 0.5 ? -1 : 1), sn = Math.sin(Math.PI * m);
  return k ? A * Math.PI * Math.sin(2 * Math.PI * m) / D : A * sn * sn;                    // a smooth bump: out and straight back
}

export function freshGame(seed = 1986, free = 0, lv0 = 0) {
  lv0 = free ? 0 : Math.max(0, lv0 | 0);                       // (the settings offer up to GAME.lvCap; the tools may start a run higher, at the road speed of lvCap: startDist)
  const d0 = startDist(lv0);
  return {
    seed, free: free ? 1 : 0, lv0, d0, rs: seed | 0, gt: 0, gd: 0, lvB: lv0, lvT: 0, lvR: 1, swOn: 0, swL: 0, swX: 0, spR: 1, so: 0,
    veh: new Float64Array(NV * VF), cel: new Float64Array(NC * CF), nid: 1,
    genU: GAME.firstRow, genI: 0, path: 0, lastPat: 0, mid: 0,
    vt: GAME.trafficK * baseAt(d0), tr: 0,                                         // the traffic's speed now, and how far it has carried the rows
    score: 0, cells: 0, combo: 0, best: 0, near: 0, smash: 0, passed: 0, vmax: 0, starMax: 1, gear: gearAtDist(d0),
    nstock: free ? 1 : 0, nfree: 0, nch: free ? 0 : GAME.nitroStart,                 // nitro charges in stock, and how far the next one is charged (0..1)
    // the smash chain (links so far, when the last one was made, what it has paid), the best one, police units knocked off, nitro
    // charges earned, nitro bursts fired, when the pursuit car was last shoved; and where the points came from: distance, passes, close calls,
    // smashes, dodges, pickups, slipstream (they add up to the score)
    chain: 0, chainT: -1e9, chainPts: 0, chainBest: 0, takedown: 0, charges: 0, bursts: 0, shT: -1e9,
    pD: 0, pP: 0, pN: 0, pS: 0, pG: 0, pC: 0, pF: 0,
    lvN: lv0, aiNext: 0, atkGap: 0, bias: 0, dodges: 0, gapWant: 0, flowNext: 6, cutNext: 12, flowN: 0, cuts: 0,   // … the traffic's next lane change, how many so far, how many aimed at us                                 // threat level reached · the police's next decision, earliest next attack · which way this driver dodges (−1 left … +1 right)
    heat: 1, heatGt: -1e9, star: 1, nUse: 0, nHl: 8, wd0: 0,                                // nitro bursts since the heat was last cleared, and the road position where it was
    lives: 2, nz: 0,                                                                 // lives left (1 = the pursuit car is on our tail until nitro shakes it off); nitro was on last step
    pcl: 0, stG: 0, slow: 0,                                                         // tail-close until, stumble grace until, slowed until
    polM: P_TAIL, polT: 0, polLane: 0, polZ: -GAME.polClose, polX: 0, polF: 0, ramNext: GAME.ramFirst,
    drT: -1, drLane: 0, drHit: 0, drS: 0, drAcc: 0, drNext: 0, drPat: 0, drB: 0, drWant: -1, drW: 1.2, polW: 1.2,   // … its attack (pattern, second lane or direction), the length of its warning; of the pursuit car's
    // the interceptor: mode, since when, its side, where it is (z ahead of us, x in lanes), the move it is making (from, to, its warning, 1 = into our lane)
    icM: I_OFF, icT: 0, icA: 1, icZ: -60, icX: 0, icFrom: 0, icTo: 0, icW: 1, icNext: 0, icAsk: 0, icF: 0, icVx: 0,                      // helicopter: lock time (−1 = searching), locked lane, …
    hOn: 0, hNext: 0, hLeft: 0, hSide: 1,                                            // helicopter visits: on station, when it is next due, attacks left this visit, which side it flies in from
    hx: 0, sx: 0, sk: 0, ha: 0, hb: 0,                                               // helicopter x, searchlight spot x, how locked the light is (0..1), how far it has arrived (0..1), its bank
    inv: 0, draft: 0, draftEv: -1e9, goEv: 0, blkEv: -1e9, over: 0,
    // the spare tape on the road: on it (1; 2 = fading out, no lane left for it), its x (lanes), the lane it is going to, its sideways speed,
    // its z, since when it fades · how many have been put out and taken, and the game time at which the next one is due
    tpOn: 0, tpX: 0, tpTo: 0, tpV: 0, tpZ: 0, tpF: 0, tpN: 0, tpGot: 0, tpAt: free ? Infinity : GAME.tapeFirst,
  };
}
export function copyGame(g) { const c = { ...g }; c.veh = g.veh.slice(); c.cel = g.cel.slice(); return c; }
// how long the road keeps the next spare tape back once n of them have been taken (n ≥ 1)
export const tapeWait = (n) => Math.min(GAME.tapeGapMax, GAME.tapeGap * Math.pow(GAME.tapeGrow, Math.max(0, n - 1)));
// a nitro burst gives the lost life back when this many bursts have been fired since the last one that did (1 = every burst)
export const healEvery = (lv) => { const H = GAME.healLv, top = H[H.length - 1]; let n = 1; for (const l of H) if (lv >= l) n++; return lv > top ? n + Math.floor((lv - top) / GAME.healMore) : n; };
// … so: will the next burst give a life back (if one is lost)? · healLeft: how many bursts have to be fired first
export const healLeft = (g) => Math.max(0, healEvery(lvOf(g)) - 1 - g.nHl), healReady = (g) => healLeft(g) === 0;
// how many energy cells fill one nitro charge at threat level lv
export const nitroNeed = (lv, ez = 0) => GAME.nitroCells * Math.min(GAME.nitroLvMax, 1 + GAME.nitroLv * Math.max(0, lv)) * (1 - EASE.nitro * Math.max(0, ez));   // (ez: the supply part of the easing: a charge comes sooner)
// … and for this driver now: on the last life with no charge in hand, a driver whose supply is being eased needs far fewer
// (GAME.nitroRescue of them at the full easing), so the charge that shakes the pursuit car off is soon picked up
export const needOf = (g) => nitroNeed(lvOf(g), g.ezS || 0) * ((g.ezS || 0) > 0 && g.lives < 2 && g.nstock < 1 ? 1 - (1 - GAME.nitroRescue) * g.ezS : 1);
// the level's share of it: the higher the level, the faster the score (whole levels, so it steps up with the level's alarm)
export const lvMult = (g) => (g.free ? 1 : 1 + GAME.lvBonus * Math.max(0, Math.floor(lvOf(g))));
export const gameMult = (g) => (1 + Math.min(g.combo, GAME.comboCap) * GAME.comboStep) * (1 + GAME.starBonus * (g.star - 1)) * lvMult(g);
// The road speed at run distance d. The car accelerates all the way: through the gears (GAME.gears[i] is the speed at which
// gear i engages, at GAME.gearAt[i]) and, in top gear, on towards its top speed.
export const baseAt = (d) => {
  const A = GAME.gearAt, V = GAME.gears;
  if (d >= A[5]) {                                          // top gear: +1 u/s per creep[0] of road up to +creep[1], then creep[2] u/s every second, for good
    const C = GAME.creep, dx = d - A[5] - C[0] * C[1], vT = V[5] + C[1];
    return dx <= 0 ? V[5] + (d - A[5]) / C[0] : Math.sqrt(vT * vT + 2 * C[2] * dx);
  }
  let i = 0; while (d >= A[i + 1]) i++;
  return V[i] + (V[i + 1] - V[i]) * Math.max(0, d - A[i]) / (A[i + 1] - A[i]);
};
// how far up its rev range the engine is (0 = just after a gear change, 1 = about to change up; over 1 in a nitro burst)
export const revs = (g, vel) => { const i = g.gear, V = GAME.gears, lo = i ? V[i] : V[0] * 0.55, hi = i < 5 ? V[i + 1] : V[5] + GAME.creep[1]; return (vel - lo) / (hi - lo); };
// The road speed has a pace of its own as well: left alone the car is as far up its speed curve as it has driven (pace 1, the
// game as it has always been). A difficulty algorithm can change that from now on with a 'speed' event (see setSpeed): at
// pace spR the car moves up the curve spR times as fast as it drives (2: it gains speed twice as fast, 0: the speed holds,
// under 0: it comes back down, through the gears too, to the speed a run sets off at at the lowest). g.so is what that has
// put the car ahead of (or behind) the distance it has driven; roadAt is where on the curve it is. The speed itself never
// jumps: only how fast it changes does.
export const SPEED_MAX = 4, SPEED_MIN = -4;
export function setSpeed(g, rate) { rate = +rate; g.spR = Number.isFinite(rate) ? Math.max(SPEED_MIN, Math.min(SPEED_MAX, rate)) : 1; }
export const roadAt = (g) => g.d0 + g.gd + g.so;
export const gameBase = (g) => baseAt(roadAt(g));
// … so, for everything that is timed ahead: the fastest the road gets within the next d of driving (a hurried pace gets there
// sooner), and the slowest (it only gets slower where the speed is being brought down)
export const fastAt = (g, d) => baseAt(roadAt(g) + (g.spR > 1 ? g.spR : 1) * d);
export const slowAt = (g, d) => (g.spR < 0 ? baseAt(roadAt(g) + g.spR * d) : gameBase(g));
// (fastAt for something that is met after only dn of those d: it sees that much less of a hurried pace)
export const fastIn = (g, d, dn) => (g.spR > 1 ? baseAt(roadAt(g) + d + (g.spR - 1) * dn) : fastAt(g, d));
// … and the speed traffic is laid out for: the cruising speed now and, where the speed is being hurried, what the hurry adds
// by the time the row is reached (so rows are as many seconds apart when met as they are meant to be)
const layBase = (g) => (g.spR > 1 ? baseAt(roadAt(g) + (g.spR - 1) * gameBase(g) * GAME.aheadT) : gameBase(g));
// A run that starts part-way up the threat level (settings) starts at the speed a run from level 0 has by then: as if it had
// already driven the road a level-0 run covers in lv × lvEvery seconds. That distance (`d0`) only sets the gear and the road speed;
// the traffic, the stars and the run's own distance still count from its start.
const D0 = [0];
export function startDist(lv) {
  lv = Math.max(0, Math.min(GAME.lvCap, lv | 0));
  for (let k = D0.length; k <= lv; k++) { let d = D0[k - 1]; for (let i = 0, n = GAME.lvEvery * 20; i < n; i++) d += baseAt(d) * 0.05; D0[k] = d; }
  return D0[lv];
}
export const gearAtDist = (d) => { let i = 0; while (i < 5 && d >= GAME.gearAt[i + 1]) i++; return i; };
// how far ahead of the car the traffic is laid out: at least GAME.ahead, and as far as the car will close in GAME.aheadT seconds
// (the police plan their longer attacks on what can be seen, so it has to be seen early enough)
export const aheadFor = (g) => Math.max(GAME.ahead, (layBase(g) - g.vt) * GAME.aheadT);
// The helicopter's strikes for an attack: [lane, from, to] in seconds after the lock. W: the length of the warning; b: the second lane (twin)
// or the direction (barrage).
export function heliStrikes(pat, l, b, W) {
  const G = GAME, S = G.drStrike, Q = G.walkStrike, P = Q + G.walkGap;
  if (pat === H_TWIN) return [[l, W, W + S], [b, W, W + S]];
  if (pat === H_WALK) return [[-b, W, W + Q], [0, W + P, W + P + Q], [b, W + 2 * P, W + 2 * P + Q]];
  return [[l, W, W + S]];
}
const REACH_P = POL_HL + CAR_HL + 0.8;
export const ramLen = (W) => W + (GAME.polClose + 3.5) / GAME.ramV + (1.5 + REACH_P) / GAME.ramBack + 0.2;     // a grappler run, from the warning to the cruiser dropping clear
// The interceptor's lanes and times, [lane, from, to] from now. It swerves from the shoulder (x = ±icShoulder lanes: not a lane) into the lane
// beside it, or straight across that lane into the middle one. The lane it goes to is taken from the end of its warning (`left` seconds off)
// until it has dropped back; a lane it crosses on the way, while it is crossing.
const isLane = (x) => Math.abs(x) < 1.2;
export const icMoveT = (from, to) => GAME.icMove * (Math.abs(to - from) > 1.2 ? 1.7 : 1);
export function icMoveCells(from, to, left) {
  const G = GAME, T = icMoveT(from, to), out = [[to, left + 0.05, left + T + G.icHold + (REACH_P + G.icZp) / G.icBack + 0.15]];
  if (Math.abs(to - from) > 1.2) out.push([Math.sign(from), left + T * 0.12, left + T * 0.85]);
  return out;
}
export function icCells(g) {
  const G = GAME, u = g.gt - g.icT, tOut = (REACH_P + g.icZ) / G.icBack + 0.15;
  if (g.icM === I_TELL) return icMoveCells(g.icFrom, g.icTo, g.icW - u);
  if (g.icM === I_SLAM) return icMoveCells(g.icFrom, g.icTo, -u);
  if (g.icM === I_HOLD) return [[Math.round(g.icX), 0, G.icHold - u + tOut]];
  if (g.icM === I_LEAVE && isLane(g.icX) && g.icZ > -REACH_P) return [[Math.round(g.icX), 0, tOut]];
  return [];
}
// The police's committed attacks, as lanes and times: mark(lane, from, to) in seconds from now. Used by foresight (js/foresight.js).
export function policeCells(g, mark) {
  const G = GAME;
  // a lunging pursuit car takes its lane from the end of the warning until it has dropped back
  const tBack = (1.5 + REACH_P) / G.ramBack + 0.2;   // time the pursuit car needs to drop clear
  if (g.polM === P_WARN) { const left = g.polW - (g.gt - g.polT); mark(g.polLane, left + 0.05, left + (G.polClose + 3.5) / G.ramV + tBack); }
  else if (g.polM === P_CHARGE) mark(g.polLane, 0, (1.5 - g.polZ) / G.ramV + tBack);
  else if (g.polM !== P_TAIL && g.polZ > -REACH_P) mark(g.polLane, 0, (g.polZ + REACH_P) / G.ramBack + 0.15);
  // the helicopter's strikes take their lanes while they last
  if (g.drT >= 0) { const u = g.gt - g.drT; for (const [l, t0, t1] of heliStrikes(g.drPat, g.drLane, g.drB, g.drW)) if (t1 + 0.05 > u) mark(l, t0 - u - 0.1, t1 - u + 0.05); }
  // the interceptor: the lane it is in, the lane it is moving into
  if (g.icM !== I_OFF) for (const [l, t0, t1] of icCells(g)) mark(l, t0, t1);
}
// seconds until every attack now under way is over (0: none)
export function busyFor(g) {
  let t = 0;
  if (g.polM === P_WARN) t = ramLen(g.polW) - (g.gt - g.polT); else if (g.polM !== P_TAIL) t = 1;
  if (g.drT >= 0) { const S = heliStrikes(g.drPat, g.drLane, g.drB, g.drW); t = Math.max(t, S[S.length - 1][2] - (g.gt - g.drT)); }
  for (const c of icCells(g)) t = Math.max(t, c[2]);
  return t;
}
// is the pursuit car on the tail right now (opening of a run, or after a stumble)?
export const policeClose = (g) => g.gt < GAME.introClose || g.gt < g.pcl || g.lives < 2;

function rnd(g) {
  let t = (g.rs = (g.rs + 0x6D2B79F5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
// Nobody holds a speed exactly: a car, van or truck drifts up to GAME.breathe ahead of and behind its place in the row,
// each in its own time (a period of 6 to 10 s). k = 0: that offset, k = 1: its rate of change.
export function breathe(id, gt, k = 0) { const w = 0.6 + 0.07 * (id % 7), p = w * gt + id * 2.4; return GAME.breathe * (k ? w * Math.cos(p) : Math.sin(p)); }
// how much faster than the middle lane a vehicle in `lane` drives while we cruise (lanes: −1 left, 0, +1 right) …
export const laneV = (lane) => -lane * GAME.laneDv;
// … and by how much that is scaled at the speed we are doing: in step with how fast we close on the traffic (1 at cruising speed)
export const laneRate = (g, vel) => clamp((vel - g.vt) / Math.max(1, gameBase(g) - g.vt), 0, 3);
// u: a row's position in the traffic frame, which moves at the middle lane's speed: z = u + g.tr. A vehicle in a faster or
// slower lane (mean lane `lm`) starts behind or ahead of its row by what it will gain or lose before we get there.
function spawn(g, type, lane, u, a = 0, b = 0, lm = lane) {
  const veh = g.veh, eta = Math.max(0, (u + g.tr - g.gd) / Math.max(1, gameBase(g) - g.vt));
  for (let i = 0; i < NV; i++) {
    const o = i * VF; if (veh[o]) continue;
    veh[o] = type; veh[o + 1] = lane; veh[o + 2] = u + g.tr - laneV(lm) * eta; veh[o + 3] = g.vt + laneV(lane); veh[o + 4] = HALF_L[type];
    veh[o + 5] = (Math.round(lane) + 1) << 9; veh[o + 6] = a; veh[o + 7] = b; veh[o + 8] = g.nid++; veh[o + 9] = 0; veh[o + 10] = 0;
    if (type < T_TAXI) veh[o + 2] += breathe(veh[o + 8], g.gt);
    return i;
  }
  return -1;
}
function cellLine(g, lane, u0, n, sp) {
  const cel = g.cel;
  for (let i = 0; i < NC; i++) {
    const o = i * CF; if (cel[o]) continue;
    cel[o] = n; cel[o + 1] = lane; cel[o + 2] = u0 + g.tr; cel[o + 3] = sp; cel[o + 4] = 0; cel[o + 5] = lane; cel[o + 6] = 0; cel[o + 7] = 0; cel[o + 8] = 0; cel[o + 9] = 0;
    return;
  }
}
// Energy cells never sit under a vehicle. They ride with the traffic, but the cars in each lane go at their own speed, wander and change
// lanes, so each pickup watches the next PICK_H seconds of the traffic around it: if a vehicle is coming over it, it slides across to a
// lane that stays clear (one next to it, or the far one if the middle is clear too), and if there is none it fades out.
const PICK_H = 0.9, PICK_DT = 0.1, PICK_GAP = 0.6, PICK_SIDE = 0.25, PICK_W = 16;
const CELL_R = 0.45;
export const TAPE_R = 0.6;
// Does any vehicle come within reach of [zA, zB] in lane `lane` over the next PICK_H seconds? (z as the pickups see it: they move at g.vt)
function laneTaken(g, lane, zA, zB, r, lv, H = PICK_H) {
  const veh = g.veh, L = ROAD.lane, gt = g.gt;
  for (let i = 0; i < NV; i++) {
    const o = i * VF, type = veh[o]; if (!type) continue;
    const z = veh[o + 2], rel = veh[o + 3] - g.vt, reach = HALF_L[type] + r + PICK_GAP;
    if (Math.max(z, z + rel * H) < zA - reach || Math.min(z, z + rel * H) > zB + reach) continue;
    const w = (HALF_W[type] + r + PICK_SIDE + (type >= T_BLOCK ? 0.75 : 0)) / L;     // (a cruiser snakes across its lane)
    const a = veh[o + 6], b = veh[o + 7], id = veh[o + 8], fl = veh[o + 5];
    for (let t = 0; t <= H + 1e-9; t += PICK_DT) {
      const zt = z + rel * t; if (zt < zA - reach || zt > zB + reach) continue;
      let lo, hi;
      if (type === T_WEAVE) { const tgt = fl & COMMIT ? (fl & SIDE ? a : 0) : null; lo = tgt === null ? Math.min(0, a) : Math.min(veh[o + 1], tgt); hi = tgt === null ? Math.max(0, a) : Math.max(veh[o + 1], tgt); }
      else {
        let x = type === T_BLOCK && !a ? veh[o + 1] : fromLane(fl);
        if (a !== 0 && type !== T_TRUCK) x += b > 0 ? a * sCurve((gt + t - b - veh[o + 9]) / veh[o + 10]) : 0;
        x += sway(type, id, gt + t, lv, 0, g.lv0, g.swX); lo = hi = x;
      }
      if (lane > hi + w || lane < lo - w) continue;
      return true;
    }
  }
  return false;
}
// Where a pickup in lane `lane` should be: that lane if it stays clear, else the nearest clear lane (nearest our car first), else NaN.
function pickLane(g, lane, zA, zB, r, lv, me) {
  if (!laneTaken(g, lane, zA, zB, r, lv)) return lane;
  const c = [-1, 0, 1].filter((l) => l !== lane).sort((p, q) => Math.abs(p - lane) - Math.abs(q - lane) || Math.abs(p - me) - Math.abs(q - me) || p - q);
  for (const l of c) if (!laneTaken(g, l, zA, zB, r, lv) && (Math.abs(l - lane) < 2 || !laneTaken(g, 0, zA, zB, r, lv))) return l;
  return NaN;
}
// Keep one pickup clear of the traffic (its x in lanes at a[ix], the lane it is going to at a[it], its sideways speed at a[iv]); true = it has to go
function keepClear(g, a, ix, it, iv, zA, zB, r, lv, me, far, DT) {
  const to = pickLane(g, a[it], zA, zB, r, lv, me);
  if (to !== to) return true;
  a[it] = to;
  if (far) { a[ix] = to; a[iv] = 0; return false; }              // out at the horizon it just takes its place
  a[iv] += (PICK_W * PICK_W * (to - a[ix]) - 2 * PICK_W * a[iv]) * DT; a[ix] += a[iv] * DT;
  return false;
}

// One row of traffic at u = g.genU. `g.path` is a lane the previous row left open; every row leaves a lane
// open within one lane of it, so a route through always exists at the gear's cruising speed.
function genRow(g) {
  const G = GAME, gear = g.gear, p = g.path, i = g.genI++; let u = g.genU;
  const w = layBase(g) * (1 - G.trafficK), room = 2 * G.stagger[1];   // closing speed at cruise (when the row is met); room for the stagger of this row and the next
  const kf = clamp((gameBase(g) - G.gears[0]) / (G.gears[5] - G.gears[0]), 0, 1);   // how far through the gears we are, 0..1
  const tg = (G.rowGap[0] + (G.rowGap[1] - G.rowGap[0]) * kf) * (1 - Math.min(G.dens[1], G.dens[0] * lvOf(g))) * (1 - G.dens[2] * over(lvOf(g))) * (1 + EASE.gap * (g.ezG || 0));   // (closer as the level rises; further apart for a driver being eased)
  const side = () => (rnd(g) < 0.5 ? -1 : 1);
  if (g.gapWant > 0 && i >= 3) {         // the police have asked for room: the traffic is held back for a set piece. Cells are strung across the gap.
    const D = g.gapWant, n = Math.max(2, Math.round(D * w / 34)); g.gapWant = 0;
    for (let k = 0, l = p; k < n; k++) { cellLine(g, l, u + 12 + k * 34, 4, 6); l = l === 0 ? side() : 0; }
    g.path = 0; g.mid = 1; g.lastPat = 0; g.genU = u + w * D;
    return;
  }
  const adj = (l) => (l === 0 ? side() : 0);                 // a lane next to l
  const third = (a, b) => -(a + b);                           // the lane that is neither a nor b (lanes sum to 0)
  const lv = Math.min(14, lvOf(g)) + 8 * over(lvOf(g));   // the threat level: with it more police ahead, more pairs and convoys, more lane-changers (the mix as first designed is complete at level 14; past lvCap it goes on shifting)
  const block = i >= 3 && rnd(g) < Math.min(0.42, G.blockP[g.star] + (g.star >= 2 ? G.blockLv * lv : 0));   // police ahead instead of traffic
  // (a cruiser whose lane is not settled until we are close is not sent into an attack that will still be going on when we reach it)
  const eta = (u + g.tr - g.gd) / Math.max(1, gameBase(g) - g.vt + G.blockSlow), calm = eta > busyFor(g) + G.weaveFree + 0.3;
  const weaver = block && rnd(g) < G.weaveP[g.star] && calm;
  const mirror = block && !weaver && rnd(g) < G.mirrorP[g.star] && calm;
  if (block) u += w * G.blockRoom;                            // (police ahead brake as we come up: they are met sooner than traffic, so they are set a little further on)
  let len = 5, first = 1, sgn = side();
  // nobody drives exactly abreast: each vehicle of a row sits a little ahead of or behind the row's line, alternately
  const off = (range) => { sgn = -sgn; return sgn * (range[0] + rnd(g) * (range[1] - range[0])); };
  const put = (lane, cross = 0) => {
    if (block) { const k = spawn(g, T_BLOCK, lane, u + off(G.echelon), cross, 0); if (k >= 0) g.veh[k * VF + 5] |= (first ? ANN : 0) | (crossRow ? STEADY : 0); first = 0; return; }
    const r = rnd(g), type = r < 0.46 ? T_CAR : r < 0.72 ? T_VAN : T_TRUCK;
    if (type === T_TRUCK) len = 16.2;
    spawn(g, type, lane, u + off(G.stagger) + (type === T_TRUCK ? 3.8 : 0));     // (a truck sits further on, so its tail is where a car's would be)
  };
  let f = p, pat;

  const r = rnd(g);
  const wConvoy = 0.10 + 0.25 * kf + 0.012 * lv, wGate = 0.08 + 0.10 * kf + 0.008 * lv, wTaxi = gear >= 1 && !block ? 0.14 : 0, wRest = 0.06;
  const wMerge = gear >= 2 && !block ? Math.min(G.mergeP[2], G.mergeP[0] + G.mergeP[1] * lv) : 0;
  const wSingle = Math.max(0.22, 0.40 - 0.018 * lv), wDecoy = 0.20;
  let x = r * (wSingle + wConvoy + wDecoy + wGate + wTaxi + wMerge + wRest);
  if (weaver) pat = 6;
  else if (mirror) pat = 8;
  else if (block) pat = r < 0.6 ? 2 : 4;
  else if (i < 3) pat = i === 0 ? 1 : (r < 0.7 ? 1 : 3);
  else if ((x -= wSingle) < 0) pat = 1;
  else if ((x -= wConvoy) < 0) pat = 2;
  else if ((x -= wDecoy) < 0) pat = 3;
  else if ((x -= wGate) < 0) pat = 4;
  else if ((x -= wTaxi) < 0) pat = 5;
  else if ((x -= wMerge) < 0) pat = 7;
  else pat = 0;
  let crossRow = 0;
  const mid = g.mid, shift = block && !mid && rnd(g) < G.shiftP[g.star];   // a rolling roadblock in which one cruiser crosses into the open lane
  if (g.mid) { g.mid = 0; pat = block || r < 0.5 ? 4 : 3; }   // after a weaving cruiser we may be in any lane: this row leaves the middle open
  if ((pat === 3 || pat === 4 || pat === 0) && (g.lastPat === 3 || g.lastPat === 4 || g.lastPat === 0)) pat = block ? 2 : 1;   // never two rows in a row that need no move
  g.lastPat = pat;

  if (pat === 1) {                       // the open lane is blocked: move one lane over
    f = adj(p); put(p);
  } else if (pat === 2) {                // two side by side, one lane left
    f = adj(p);
    if (shift && p === 0) { crossRow = 1; put(p, f - p); put(third(p, f)); f = p; }   // … until the middle cruiser crosses into it and leaves the middle lane free (one move from anywhere)
    else { put(p); put(third(p, f)); }
  } else if (pat === 3) {                // a vehicle in another lane
    put(p === 0 ? side() : (rnd(g) < 0.5 ? 0 : -p));
  } else if (pat === 4) {                // both other lanes blocked
    const a = p === 0 ? -1 : 0, b = p === 0 ? 1 : -p;
    if (shift && p !== 0) { crossRow = 1; put(0, p); put(-p); f = 0; }   // the middle cruiser crosses into the open side lane: the middle is the way through
    else { put(a); put(b); }
  } else if (pat === 5) {                // a taxi in the middle lane that cuts to one side as you close in
    const d = side();
    spawn(g, T_TAXI, 0, u + off(G.stagger) * 0.5, d, 0);
    cellLine(g, p === 0 ? -d : p, u - 26, 4, 6);
    g.path = 0; g.genU = u + 5 + room + w * tg * 1.25;
    return;
  } else if (pat === 6) {                // a cruiser weaving across the middle lane and one side, then taking one of the two
    const d = p !== 0 ? p : side();      // (the side we are on: whichever lane it takes, the free one is at most one lane away)
    spawn(g, T_WEAVE, 0, u, d, rnd(g) * 2 * (G.weaveHold + G.weaveMove), d * 0.5);
    if (g.star >= 3 && rnd(g) < 0.5) spawn(g, T_BLOCK, -d, u + off(G.echelon));       // … and a second one may hold the third lane
    g.path = 0; g.mid = 1; g.genU = u + 5 + room + w * tg * 1.25;
    return;
  } else if (pat === 7) {                // a car or van in a side lane that signals and merges into the middle as you close in
    const d = side();
    spawn(g, rnd(g) < 0.6 ? T_CAR : T_VAN, d, u + off(G.stagger) * 0.5, -d, 0);
    cellLine(g, -d, u - 26, 4, 6);
    g.path = 0; g.mid = 1; g.genU = u + 5 + room + w * tg * 1.25;       // (afterwards we may be on either side: the next row leaves the middle open)
    return;
  } else if (pat === 8) {                // a cruiser in the middle lane that waits to see which lane you are in, then cuts across into it
    const k = spawn(g, T_BLOCK, 0, u, 0, 0); if (k >= 0) g.veh[k * VF + 5] |= ANN | MIRROR;
    g.path = 0; g.mid = 1; g.genU = u + 5 + room + w * tg * 1.25;
    return;
  } else {                               // breather: a zig-zag of cells
    const l2 = adj(p);
    cellLine(g, p, u - 14, 4, 6); cellLine(g, l2, u + 14, 4, 6);
    g.path = p; g.genU = u + 36 + w * tg * 0.6;
    return;
  }
  cellLine(g, f, u - 12, 5, 6);            // cells mark the open lane
  const next = u + len + room + w * tg * (0.9 + 0.3 * rnd(g));
  g.path = f;
  g.genU = next;
}

function addHeat(g, n) { g.heat = Math.min(5.999, g.heat + n); g.heatGt = g.gt; }
// the smash chain is over (it ran out of time, or a hit broke it): what it came to is called out
function endChain(g, out) { if (g.chain) { out.push({ k: 'chainend', n: g.chain, pts: Math.round(g.chainPts) }); g.chain = 0; g.chainPts = 0; } }
// A hit takes a life: the pursuit car closes in and stays there. A hit while it is on the tail ends the run.
function stumble(g, out, by) {
  const gt = g.gt;
  if (gt < g.stG) return false;                              // still reeling from the last one
  g.combo = 0; endChain(g, out);
  if (g.lives < 2) { g.over = by === 'crash' ? 1 : 2; out.push({ k: by === 'crash' ? 'crash' : 'bust', by }); return true; }
  g.lives = 1; g.stG = gt + GAME.stumbleGrace;
  // a moment to recover before the next attack — and the others break off: a warning or a lock still running is called off
  // (a lunge or a swerve already under way cannot be; the grace after a hit covers those)
  const hitRest = GAME.hitRest + EASE.rest * (g.ezP || 0);
  g.ramNext = Math.max(g.ramNext, gt + hitRest); g.drNext = Math.max(g.drNext, gt + hitRest); g.atkGap = Math.max(g.atkGap, gt + hitRest);
  if (g.drT >= 0 && by !== 'heli') { g.drT = -1; out.push({ k: 'calloff' }); }
  if (g.polM === P_WARN) g.polM = P_TAIL;
  if (g.icM === I_TELL) { g.icM = I_LEAVE; g.icT = gt; }
  out.push({ k: 'stumble', by });
  return true;
}
// Two things ahead cannot be planned round, because which lane they take is not settled yet: a cruiser still weaving, and a cruiser
// waiting to cut us off. An attack that lasts `dur` seconds must be over well before we reach one (weaveFree s before a weaver,
// and before the other makes up its mind), so a driver is never caught out of position by something he could not have known.
// toMid: the attack drives us into the middle lane, from where either can still be dealt with: then it need only be over shortly before.
function hazardPending(g, vel, dur, toMid) {
  const veh = g.veh, G = GAME;
  for (let i = 0; i < NV; i++) {
    const o = i * VF, dz = veh[o + 2] - g.gd; if (!veh[o] || dz <= -6) continue;
    const eta = (dz - veh[o + 4] - CAR_HL) / Math.max(1, Math.max(vel, gameBase(g)) - veh[o + 3] + (veh[o] === T_BLOCK ? G.blockSlow : 0));
    if (veh[o] === T_WEAVE && !(veh[o + 5] & COMMIT) && eta < dur + (toMid ? 0.8 : G.weaveFree)) return true;
    if ((veh[o + 5] & MIRROR) && eta < dur + (toMid ? 1.3 : G.taxiAt + 0.4)) return true;
  }
  return false;
}
// is something whose lane is not settled yet (see hazardPending) reached within `clear` seconds of the moment `eta` seconds off?
// (a vehicle does not change lane just ahead of or behind one of those: the two could not be read together)
function nearUndecided(g, vel, eta, clear) {
  const veh = g.veh, G = GAME;
  for (let i = 0; i < NV; i++) {
    const o = i * VF; if (!veh[o] || !((veh[o] === T_WEAVE && !(veh[o + 5] & COMMIT)) || (veh[o + 5] & MIRROR))) continue;
    const e = (veh[o + 2] - g.gd - veh[o + 4] - CAR_HL) / Math.max(1, Math.max(vel, gameBase(g)) - veh[o + 3] + (veh[o] === T_BLOCK ? G.blockSlow : 0));
    if (e > -0.5 && Math.abs(e - eta) < clear) return true;
  }
  return false;
}
// will lane l be clear of traffic beside the car from t0 to t1 seconds from now? (room for a unit to cut across it)
function laneWin(g, l, vel, t0, t1) {
  const veh = g.veh, L = ROAD.lane, vF = Math.max(vel, fastAt(g, vel * t1)) * 1.02, vS = Math.max(1, Math.min(vel, slowAt(g, vel * t1)));
  for (let i = 0; i < NV; i++) {
    const o = i * VF, type = veh[o]; if (!type) continue;
    const cr = crossing(veh, o);
    if (Math.abs(veh[o + 1] - l) * L > HALF_W[type] + POL_HW + 0.5 && !(type === T_WEAVE && (l === 0 || l === veh[o + 6])) && !(cr && (l === cr[0] || l === cr[1])) && !((veh[o + 5] & MIRROR) && l !== 0)) continue;
    const dz = veh[o + 2] - g.gd, reach = veh[o + 4] + POL_HL + 2.5 + (type < T_TAXI ? GAME.breathe : 0), v = veh[o + 3] - (type === T_BLOCK ? GAME.blockSlow : 0);
    if (dz - Math.max(1, vS - veh[o + 3]) * t0 < -reach || dz - Math.max(1, vF - v) * t1 > reach) continue;     // gone by before it starts, or not here until it is over
    return false;
  }
  return true;
}

// inp: { dt, x (car lateral position), lane (target lane), vel, nitro (smashing through) }
// out: receives events { k, … }: gear, near, smash, wreck, swipe{back,dir}, crash, bust, stumble{by}, shake, star, block, weave, ramwarn, ram,
//      lock, strike, tail, draft, cell, charge{n,l}, full, smash{n,pts,dir}, shove{ic,n,pts,dir}, chainend{n,pts}, outrun{who}
export function stepGame(g, inp, out) {
  const DT = inp.dt, G = GAME, L = ROAD.lane;
  g.gt += DT; g.gd += inp.vel * DT;
  if (g.spR !== 1) { g.so += inp.vel * DT * (g.spR - 1); if (g.so < -(g.d0 + g.gd)) g.so = -(g.d0 + g.gd); }      // (the speed at its own pace: see setSpeed)
  const gt = g.gt, gd = g.gd, px = inp.x, sd = roadAt(g);
  if (g.swOn) { const lc = Math.min(lvOf(g), G.lvCap); g.swX -= G.swayRate * gt * (lc - g.swL); g.swL = lc; }      // (the wander's honest clock: see sway)
  let gear = g.gear; while (gear < 5 && sd >= G.gearAt[gear + 1]) gear++;
  while (gear > 0 && sd < G.gearAt[gear]) gear--;                                    // (a speed that is brought down comes down through the gears)
  if (gear !== g.gear) { out.push(gear > g.gear ? { k: 'gear', n: gear + 1 } : { k: 'gear', n: gear + 1, down: 1 }); g.gear = gear; }
  if (gt > G.introT && inp.vel > g.vmax) g.vmax = inp.vel;
  if (g.free) {                                              // free cruise: no traffic, no police, a nitro charge every few seconds
    if (g.nstock < 1) { g.nfree += DT; if (g.nfree >= G.nitroFree) { g.nstock = 1; g.nfree = 0; out.push({ k: 'full' }); } }
    g.score += inp.vel * DT * G.ptsDist;
    return;
  }
  if (!g.goEv && gt >= G.introHold) { g.goEv = 1; out.push({ k: 'go' }); }
  // a nitro burst shakes the pursuit car off and gives the lost life back; the third one clears the heat (low down: see healLv, coolLv)
  if (g.chain && gt - g.chainT > G.chainWin) endChain(g, out);
  if (inp.nitro && !g.nz) {
    g.bursts++;
    // … and it cannot follow: a grappler run it was lining up, or had begun, is off
    if (g.polM === P_WARN) { g.polM = P_TAIL; g.ramNext = Math.max(g.ramNext, gt + 2); out.push({ k: 'outrun', who: 'pol' }); }
    else if (g.polM === P_CHARGE && g.polZ < -(POL_HL + CAR_HL)) { g.polM = P_BACK; g.polT = gt; out.push({ k: 'outrun', who: 'pol' }); }
    // (higher up only every second or third burst gives the life back: nHl counts the bursts since the last one that did)
    if (healReady(g)) out.push({ k: 'plus' });                                // this burst is one that gives a life back (said with full lives too: the car shows green plus signs)
    if (g.lives < 2 && healReady(g)) { g.lives = 2; g.pcl = 0; g.nHl = 0; out.push({ k: 'shake' }); }
    else { if (g.lives < 2) out.push({ k: 'noheal', left: healLeft(g) - 1 }); if (g.nHl < 8) g.nHl++; }
    if (lvOf(g) >= G.coolLv) { /* up here the bursts no longer cool the heat */ }
    else if (++g.nUse >= G.nitroClear) { g.nUse = 0; const to = Math.max(1, g.star - G.clearDrop); g.heat = to; g.heatGt = gt; g.wd0 = gd - G.starAt[to - 1]; out.push({ k: 'clear', n: to }); }
    else out.push({ k: 'nuse', n: g.nUse });
  }
  g.nz = inp.nitro ? 1 : 0;
  g.vt += (G.trafficK * gameBase(g) - g.vt) * (1 - Math.exp(-DT / G.trafficEase)); g.tr += g.vt * DT;   // the traffic picks up speed with the road
  const up = gd - g.tr;
  for (let n = 0; g.genU < up + aheadFor(g) && n < 6; n++) genRow(g);
  let mult = gameMult(g);

  // ── the police think. The threat level sets how hard: how soon they attack again, and how little time they leave a driver ──
  const ezT = g.ezT || 0, ezG = g.ezG || 0, ezP = g.ezP || 0, ezS = g.ezS || 0, lv = lvOf(g), react = reactAt(lv) + EASE.react * ezT, warn = react + G.warn, cad = (1 + EASE.cad * ezP) / (1 + G.cadence * lv);
  const endLane = g.mid ? null : g.path;        // where a driver must be once past everything now on the road: the lane the next row will count on
  // Their picture of the road for the next seconds (js/foresight.js). An attack is laid over it as [lane, from, to] cells, and it only goes
  // ahead if a driver in our lane, given `react` seconds to see it, still has a way through: fair(cells) → 0 if not, else 1 + the lane changes needed.
  let grid0 = null;
  // (the picture is the forecast with everything on it lasting a little longer at either end, so a way through is one with room to spare;
  //  the attack itself is laid on it as it is: its own timing is exact)
  const fair = (cells) => { const c = copyGrid(grid0 || (grid0 = widen(threatGrid(g, inp.vel, { horizon: G.fairAhead }), G.fairSlack))); for (const [l, t0, t1] of cells) markCells(c, l, t0, t1); return wayThrough(c, inp.lane, react, G.fairSwitch, G.fairPause, endLane); };

  // ── vehicles ──
  // Warnings are timed for the speed we would be doing flat out, so being slowed by a hit never shortens one.
  // (… and for the speed we will be doing two seconds on, so the car's own acceleration does not shorten one either)
  const veh = g.veh, vFull = Math.max(inp.vel, fastAt(g, 2 * inp.vel)), lr = laneRate(g, inp.vel), tAt = taxiAtFor(lv); let draft = 0;
  // one more link in the smash chain, worth `m` times the base: → the points it pays
  const link = (m) => {
    g.chain++; g.chainT = gt; if (g.chain > g.chainBest) g.chainBest = g.chain;
    const p = G.ptsSmash * m * (1 + G.chainStep * (Math.min(g.chain, G.chainCap) - 1)) * mult;
    g.score += p; g.pS += p; g.chainPts += p;
    return Math.round(p);
  };
  for (let i = 0; i < NV; i++) {
    const o = i * VF, type = veh[o]; if (!type) continue;
    if (type === T_BLOCK && (veh[o + 5] & MIRROR) && veh[o + 2] - gd - (veh[o + 4] + CAR_HL) < (vFull - g.vt) * tAt) {
      // the cruiser that cuts us off: now it looks which lane we are in, and goes for it — if that leaves us a way round
      veh[o + 5] &= ~MIRROR;
      const q = inp.lane;
      if (q !== 0) {
        veh[o + 6] = q; veh[o + 7] = gt; veh[o + 9] = blinkAt(lv); veh[o + 10] = moveAt(lv); veh[o + 5] |= STEADY;
        if (wayThrough(widen(threatGrid(g, inp.vel, { horizon: G.fairAhead }), G.fairSlack), q, react, G.fairSwitch, G.fairPause, endLane)) { grid0 = null; g.blkEv = gt; out.push({ k: 'mirror', lane: q }); }
        else { veh[o + 6] = 0; veh[o + 7] = 0; veh[o + 5] &= ~STEADY; }
      }
    }
    if (crosses(veh, o)) {                            // a taxi, a car or van, or a cruiser, steering across one lane
      const from = fromLane(veh[o + 5]);
      if (veh[o + 7] === 0) {                         // (a planned one: it starts as we close in, later and quicker as the level rises)
        const gap0 = veh[o + 2] - gd - (veh[o + 4] + CAR_HL);
        if (gap0 < (vFull - g.vt) * tAt) { veh[o + 7] = gt; veh[o + 9] = blinkAt(lv); veh[o + 10] = moveAt(lv); }
        veh[o + 1] = from + sway(type, veh[o + 8], gt, lv, 0, g.lv0, g.swX);
      } else {
        const m = (gt - veh[o + 7] - veh[o + 9]) / veh[o + 10];
        if (m >= 1) { veh[o + 1] = from + veh[o + 6] + sway(type, veh[o + 8], gt, lv, 0, g.lv0, g.swX); veh[o + 5] = (veh[o + 5] & ~((3 << 9) | NASTY)) | ((from + veh[o + 6] + 1) << 9); veh[o + 6] = 0; veh[o + 7] = -gt; }     // b < 0: when it finished (the picture lets it settle); it lives in its new lane now
        else veh[o + 1] = from + (m > 0 ? veh[o + 6] * sCurve(m) : 0) + sway(type, veh[o + 8], gt, lv, 0, g.lv0, g.swX);
      }
    } else if (type <= T_TAXI) veh[o + 1] = fromLane(veh[o + 5]) + sway(type, veh[o + 8], gt, lv, 0, g.lv0, g.swX);      // nobody holds a lane dead straight
    let fl = veh[o + 5];
    if (type !== T_BLOCK) veh[o + 3] = g.vt + laneV(veh[o + 1]) * lr + (type < T_TAXI ? breathe(veh[o + 8], gt, 1) : 0);   // each lane has its speed; a taxi or a weaving cruiser picks it up as it crosses
    if (type === T_WEAVE) {              // a: the side it weaves to · b: where in its cycle it started; once it has picked a lane, its sideways speed
      if (fl & COMMIT) {
        const W = G.weaveSnap, tgt = fl & SIDE ? veh[o + 6] : 0;
        veh[o + 7] += (W * W * (tgt - veh[o + 1]) - 2 * W * veh[o + 7]) * DT; veh[o + 1] += veh[o + 7] * DT;
      } else {
        const ph = gt + veh[o + 7]; veh[o + 1] = veh[o + 6] * weave(ph);
        if (veh[o + 2] - gd - (veh[o + 4] + CAR_HL) < (vFull - g.vt) * G.weaveLock) {   // we are close: it takes the lane it is heading for
          const v = weave(ph, 1);
          fl |= COMMIT | ((v !== 0 ? v > 0 : weave(ph) > 0.5) ? SIDE : 0); veh[o + 7] = veh[o + 6] * v;
        }
      }
    }
    if (type === T_BLOCK || type === T_WEAVE) {
      const gap0 = veh[o + 2] - gd - (veh[o + 4] + CAR_HL), rel0 = vFull - g.vt;
      if (type === T_BLOCK) {                          // a rolling roadblock brakes as we come up to it
        const tv = g.vt + laneV(veh[o + 1]) * lr - (!(fl & STEADY) && gap0 > 0 && gap0 < rel0 * G.blockAt ? G.blockSlow : 0);
        veh[o + 3] += clamp(tv - veh[o + 3], -G.blockDecel * DT, G.blockDecel * DT);
      }
      if (!(fl & WARNED) && gap0 < rel0 * G.weaveWarn && (type === T_WEAVE || (fl & ANN))) {
        fl |= WARNED; if (gt - g.blkEv > 2.5) { g.blkEv = gt; out.push({ k: type === T_WEAVE ? 'weave' : 'block', lane: veh[o + 1] }); }   // one call-out at a time
      }
    }
    veh[o + 2] += ((fl & PASSED) && veh[o + 3] > inp.vel ? inp.vel : veh[o + 3]) * DT;    // traffic we have passed does not run into our tail when we slow
    const dz = veh[o + 2] - gd, reach = veh[o + 4] + CAR_HL;
    if (dz < -G.despawn) { veh[o] = 0; continue; }
    const vx = veh[o + 1] * L, dx = Math.abs(px - vx);
    const lat = dx < HALF_W[type] + CAR_HW - 0.12, lon = Math.abs(dz) < reach - 0.2;
    const rel = inp.vel - veh[o + 3], gap = dz - reach;
    if (lat && lon) {
      if (inp.nitro) {
        veh[o] = 0; g.smash++; g.combo++; if (type >= T_BLOCK) g.takedown++;
        const pts = link(G.smashMul[type]);
        addHeat(g, type >= T_BLOCK ? G.heatCruiser : G.heatSmash);
        // (dir: the side it is thrown to, away from us · v: its speed, so the picture can carry it on)
        out.push({ k: 'smash', lane: veh[o + 1], dz, type, n: g.chain, pts, dir: px < vx - 0.05 ? 1 : px > vx + 0.05 ? -1 : (veh[o + 8] & 1 ? 1 : -1), id: veh[o + 8] });
        continue;
      }
      if (gt >= g.inv) {
        if (!(fl & LAT)) {
          // sideswipe: we moved into a vehicle that was already alongside (or cut its corner): bounce back
          const dir = px < vx ? -1 : 1;
          g.inv = gt + G.swipeInv; addHeat(g, G.heatSwipe);
          stumble(g, out, 'swipe');
          out.push({ k: 'swipe', back: clamp(Math.round(veh[o + 1]) + dir, -1, 1), dir, lane: veh[o + 1] });
        } else if (g.lives > 1) {
          // first life: we plough through it, lose speed, and the police are on us
          veh[o] = 0; g.inv = gt + G.hitInv; g.slow = gt + G.ramSlow; addHeat(g, G.heatSwipe);
          out.push({ k: 'wreck', lane: veh[o + 1], dz, type, dir: px < vx - 0.05 ? 1 : px > vx + 0.05 ? -1 : (veh[o + 8] & 1 ? 1 : -1), id: veh[o + 8] }); stumble(g, out, 'crash');
          continue;
        } else {
          g.over = 1; out.push({ k: 'crash', type, lane: veh[o + 1] });
        }
      }
    } else {
      const nearD = clamp(rel * G.nearT, 4, 30);
      if (lat && gap > 0 && gap < nearD) fl |= THREAT;
      if ((fl & THREAT) && !(fl & NEAR) && !lat && gap < nearD && dz > -reach) {
        fl |= NEAR; g.near++; g.combo += G.comboNear; g.score += G.ptsNear * mult; g.pN += G.ptsNear * mult;
        out.push({ k: 'near', lane: veh[o + 1], pts: Math.round(G.ptsNear * mult) });
      }
      if (!(fl & PASSED) && dz < -reach) {
        fl |= PASSED; g.passed++; g.combo++; g.score += G.ptsPass * mult; g.pP += G.ptsPass * mult;
        if (dx < L * 1.5) out.push({ k: 'pass', side: Math.sign(vx - px), big: type === T_TRUCK ? 1 : 0 });   // it goes by in the next lane: you hear it
      }
      if (lat && type < T_BLOCK && gap > 0 && gap < clamp(rel * G.draftT, 12, 60)) draft = 1;
    }
    veh[o + 5] = (fl & ~(LAT | LON)) | (lat ? LAT : 0) | (lon ? LON : 0);
  }
  if (g.combo > g.best) g.best = g.combo;
  mult = gameMult(g);

  // ── slipstream: points for tucking in behind a vehicle ──
  g.draft += (draft - g.draft) * (1 - Math.exp(-DT / 0.15));
  if (draft) {
    g.score += G.ptsDraft * mult * DT; g.pF += G.ptsDraft * mult * DT;
    if (gt - g.draftEv > 2.5) { g.draftEv = gt; out.push({ k: 'draft' }); }
  }

  // ── energy cells: points, and the charge of the nitro ──
  const cel = g.cel, me = px / L, hz = gd + aheadFor(g) - 40;
  for (let i = 0; i < NC; i++) {
    const o = i * CF, n = cel[o]; if (!n) continue;
    cel[o + 2] += g.vt * DT;
    const z0 = cel[o + 2], sp = cel[o + 3];
    if (z0 + (n - 1) * sp < gd - 6) { cel[o] = 0; continue; }
    if (cel[o + 8] && gt - cel[o + 7] > PICK_FADE) cel[o + 8] = 0;            // (those cells have faded out)
    let k0 = n, k1 = -1; for (let k = 0; k < n; k++) if (!(cel[o + 4] & (1 << k))) { if (k < k0) k0 = k; k1 = k; }
    if (k1 < 0) { if (!cel[o + 8]) cel[o] = 0; continue; }
    if (keepClear(g, cel, o + 1, o + 5, o + 6, z0 + k0 * sp, z0 + k1 * sp, CELL_R, lv, me, z0 > hz, DT)) {
      // no lane for the whole line: the cells that are in the way fade out (they cannot be taken), the rest stay where they are
      // (one that a vehicle has just appeared on, out at the horizon, goes at once)
      let bits = 0, now = 0;
      for (let k = k0; k <= k1; k++) { const zk = z0 + k * sp; if (!(cel[o + 4] & (1 << k)) && laneTaken(g, cel[o + 5], zk, zk, CELL_R, lv)) { bits |= 1 << k; if (zk > hz || laneTaken(g, cel[o + 5], zk, zk, CELL_R, lv, 0)) now |= 1 << k; } }
      if (!bits) bits = now = (1 << k0);
      cel[o + 4] |= bits; bits &= ~now;
      if (bits) { cel[o + 8] = bits; cel[o + 7] = gt; cel[o + 9] = cel[o + 1]; }   // they fade where they are (a cell fading out already is let go: it was nearly gone)
      continue;
    }
    if (Math.abs(px - cel[o + 1] * L) > 1.9) continue;
    const k = Math.round((gd - z0) / sp);
    if (k < 0 || k >= n || Math.abs(z0 + k * sp - gd) > 2.2) continue;
    const bit = 1 << k;
    if (cel[o + 4] & bit) continue;
    cel[o + 4] |= bit; g.cells++; g.score += G.ptsCell * mult; g.pC += G.ptsCell * mult;
    out.push({ k: 'cell' });
    // every cell charges the nitro a little (not while a burst is burning, and not once the stock is full)
    if (!inp.nitro && g.nstock < G.nitroMax) {
      g.nch += 1 / needOf(g);
      if (g.nch >= 1 - 1e-9) { g.nstock++; g.charges++; g.nch = g.nstock < G.nitroMax ? Math.max(0, g.nch - 1) : 0; out.push({ k: 'charge', n: g.nstock, l: g.lives, h: healLeft(g) }); }
    }
  }

  // ── the spare tape: one on the road at a time, rarer each time one is taken ──
  const held = inp.tapes ?? G.tapesMax;                  // (a caller that keeps no tapes sees none on the road)
  if (!g.tpOn) {
    if (held >= G.tapesMax) g.tpAt += DT;                 // the rack is full: the wait for the next one stands still
    else if (ezS && gt < g.tpAt) g.tpAt -= DT * ((ezS > 0 ? 1 + EASE.tape * ezS : 1 / (1 - EASE.tape * ezS)) - 1);   // (the supply part of the easing: the wait runs up to twice as fast, or half as fast)
    else if (gt >= g.tpAt) {
      // it comes over the horizon in a lane the traffic leaves clear and, if there is one, a lane with no energy cells at that spot
      const z = gd + aheadFor(g) - 4, pref = ((Math.imul(g.seed ^ 0x51ed27, 2654435761) >>> 0) + g.tpN * 7) % 3 - 1;
      const busy = (l) => { for (let i = 0; i < NC; i++) { const o = i * CF, n = cel[o]; if (n && Math.abs(cel[o + 5] - l) < 0.5 && cel[o + 2] - 14 < z && cel[o + 2] + (n - 1) * cel[o + 3] + 14 > z) return true; } return false; };
      let to = NaN;
      for (let pass = 0; pass < 2 && to !== to; pass++) for (let k = 0; k < 3; k++) { const l = (pref + 1 + k) % 3 - 1; if ((pass || !busy(l)) && !laneTaken(g, l, z, z, TAPE_R, lv)) { to = l; break; } }
      if (to === to) { g.tpOn = 1; g.tpX = g.tpTo = to; g.tpV = 0; g.tpZ = z; g.tpF = 0; g.tpN++; out.push({ k: 'tapeout', lane: to }); }
    }
  } else {
    g.tpZ += g.vt * DT;
    if (g.tpZ < gd - 6) { g.tpOn = 0; g.tpAt = gt + G.tapeMiss; }                                             // driven past: it comes round again
    else if (g.tpOn === 2) { if (gt - g.tpF > PICK_FADE) { g.tpOn = 0; g.tpAt = gt + G.tapeRetry; } }           // faded out: another try soon
    else if (keepClear(g, g, 'tpX', 'tpTo', 'tpV', g.tpZ, g.tpZ, TAPE_R, lv, me, g.tpZ > hz, DT)) { g.tpOn = 2; g.tpF = gt; }
    else if (held < G.tapesMax && Math.abs(px - g.tpX * L) < 1.9 && Math.abs(g.tpZ - gd) < 2.4) {
      g.tpOn = 0; g.tpGot++; g.tpAt = gt + tapeWait(g.tpGot);
      out.push({ k: 'tape', n: held + 1 });
    }
  }

  // ── police: threat level and stars ──
  const lvN = Math.floor(lv);
  if (lvN !== g.lvN) { out.push({ k: 'level', n: lvN, up: lvN > g.lvN ? 1 : 0 }); g.lvN = lvN; }      // (up: 0 when a difficulty algorithm has brought it back down)
  const wd = (gd - g.wd0) / (1 + EASE.star * ezP); let floor = 1; while (floor < 5 && wd >= G.starAt[floor]) floor++;
  floor = Math.max(floor, lv >= G.starFloorLv[3] ? 4 : lv >= G.starFloorLv[2] ? 3 : lv >= G.starFloorLv[1] ? 2 : 1);
  if (g.heat < floor) g.heat = floor;
  else if (g.heat > floor && gt - g.heatGt > G.heatHold) g.heat = Math.max(floor, g.heat - DT / G.heatDecay);
  const star = Math.min(5, Math.floor(g.heat + 1e-9));
  if (star !== g.star) { out.push({ k: 'star', n: star, up: star > g.star ? 1 : 0 }); g.star = star; if (star > g.starMax) g.starMax = star; }

  // ── police: who may attack now. They decide twenty times a second; never while we are between lanes; one attack at a time until
  //    five stars, then two (each one checked against the other: together they must still leave a way through) ──
  const think = gt >= g.aiNext; if (think) g.aiNext = gt + 0.05;
  let act = (g.polM !== P_TAIL ? 1 : 0) + (g.drT >= 0 ? 1 : 0) + (g.icM === I_TELL || g.icM === I_SLAM || g.icM === I_HOLD ? 1 : 0);
  const settled = Math.abs(px - inp.lane * L) < 1.0, maxAtk = star >= 5 ? (lv >= G.starFloorLv[3] ? 3 : 2) : 1;
  const may = (dur, toMid) => think && settled && act < maxAtk && gt >= g.atkGap && !inp.nitro && gt > G.introT + 4 && !hazardPending(g, inp.vel, dur, toMid);
  const go = (k, e) => { if (act) out.push({ k: 'pincer' }); act++; g.atkGap = gt + 0.9; grid0 = null; out.push({ k, ...e }); };
  const rest = () => { g.atkGap = Math.max(g.atkGap, gt + ramp(G.rest, lv)); };      // an attack is over: a breath before the next
  // whose turn: the unit that has been ready longest. One that has waited two seconds without finding its moment lets the next one try as well.
  const due = [];
  if (star >= 2 && g.polM === P_TAIL) due.push(g.ramNext);
  if (star >= 3 && g.hOn && g.drT < 0) due.push(g.drNext);
  if (star >= 4 && g.icM === I_OFF) due.push(g.icNext); else if (g.icM === I_PACE || g.icM === I_COME) due.push(g.icT);     // (an interceptor on its way, or riding level, goes before the others)
  const turn = (t) => { if (gt < t) return false; for (const d of due) if (d < t - 1e-9 && gt - d < 2) return false; return true; };
  const learn = (from) => { const d = Math.sign(inp.lane - from); if (d) { g.bias += (d - g.bias) * 0.35; g.dodges++; g.score += G.ptsDodge * mult; g.pG += G.ptsDodge * mult; out.push({ k: 'dodge', pts: Math.round(G.ptsDodge * mult) }); } };   // which way this driver dodges

  // ── the traffic is alive. Two things go on in it all the time, both more often as the level rises:
  //    · drift: somewhere ahead a car, van or taxi signals and changes lane, for no reason but its own;
  //    · cut-ins: a vehicle beside our lane cuts into it, or into the lane we are about to need — on purpose, and as late as the
  //      reaction time allows, so the higher the level the more sudden it is.
  //    Like every attack, a lane change is only made if the forecast still leaves a way through. ──
  if (think && gt > G.introT + 2 && (gt >= g.flowNext || gt >= g.cutNext)) {
    const p = inp.lane, bl = blinkAt(lv), mv = moveAt(lv), rel = Math.max(1, Math.max(inp.vel, gameBase(g)) - g.vt), cutFar = bl + mv + react + ramp(G.cutLead, lv);
    for (const nasty of [1, 0]) {
      if (gt < (nasty ? g.cutNext : g.flowNext) || (nasty && !settled)) continue;
      if (nasty) g.cutNext = gt + 0.1; else g.flowNext = gt + 0.15;
      let need = p;                                  // the lane we will want next, if we have to move soon
      if (nasty) { const r = searcher(grid0 || (grid0 = widen(threatGrid(g, inp.vel, { horizon: G.fairAhead }), G.fairSlack)), Math.round(G.fairSwitch / FS_STEP)).go(0, p); if (r.moves.length && r.moves[0].k * FS_STEP < 2) need = p + r.moves[0].d; }
      const cand = []; let n = 0;                    // [key, vehicle, lane it would go to]: the best few are tried
      for (let i = 0; i < NV; i++) {
        const o = i * VF, type = veh[o]; if (type !== T_CAR && type !== T_VAN && type !== T_TAXI) continue;
        if (veh[o + 6] !== 0 || (veh[o + 7] < 0 && gt + veh[o + 7] < 0.6)) continue;        // already on the move, or only just arrived
        const from = fromLane(veh[o + 5]), eta = (veh[o + 2] - gd - veh[o + 4] - CAR_HL) / rel;
        let t, k;
        if (nasty) {
          if (eta < bl + 0.6 * mv + G.cutLate || eta > cutFar) continue;   // its moment: late, but not too late for us to get out of the way
          if (Math.abs(from - p) === 1) t = p; else if (need !== p && from !== need && Math.abs(from - need) === 1) t = need; else continue;
          k = eta;                                                                          // the nearest one does it
        } else {
          if (eta < cutFar + bl + mv + 0.8 || eta > G.flowFar) continue;                    // (far enough off to be done, and straight again, before its own chance to cut in comes)
          t = from === 0 ? ((veh[o + 8] + g.flowN) % 2 ? 1 : -1) : 0; k = (veh[o + 8] * 7 + g.flowN * 3) % 11 + n++ * 0.01;
        }
        // room in the lane it is going to: nobody there alongside it
        let room = true;
        for (let j = 0; j < NV && room; j++) { const q = j * VF; if (j !== i && veh[q] && Math.abs(veh[q + 2] - veh[o + 2]) < veh[q + 4] + veh[o + 4] + 7) { const cr = crossing(veh, q); if (Math.abs(veh[q + 1] - t) < 0.75 || (cr && cr[1] === t) || veh[q] === T_WEAVE) room = false; } }
        if (room) cand.push([k, o, t]);
      }
      cand.sort((a, b) => a[0] - b[0]);
      for (let c = 0; c < Math.min(3, cand.length); c++) {
        const pick = cand[c][1], to = cand[c][2];
        if (nearUndecided(g, inp.vel, (veh[pick + 2] - gd) / rel, G.flowClear)) continue;
        const from = fromLane(veh[pick + 5]);
        veh[pick + 6] = to - from; veh[pick + 7] = gt; veh[pick + 9] = bl; veh[pick + 10] = mv;    // try it …
        if (wayThrough(widen(threatGrid(g, inp.vel, { horizon: G.fairAhead }), G.fairSlack), p, react, G.fairSwitch, G.fairPause, endLane)) {
          grid0 = null; g.flowN++;
          if (nasty) { g.cuts++; veh[pick + 5] |= NASTY; g.cutNext = gt + ramp(G.cut, lv) * (1 + EASE.cut * ezG) * (0.6 + 0.8 * rnd(g)); } else g.flowNext = gt + ramp(G.flow, lv) * (0.6 + 0.8 * rnd(g));
          out.push({ k: nasty ? 'cutin' : 'drift', lane: to, from });
          break;
        } else { veh[pick + 6] = 0; veh[pick + 7] = 0; }                                           // … unless it would leave no way through
      }
    }
  }

  // ── police: the pursuit car (always there; from two stars it comes up with the grappler) ──
  const eK = (tau) => 1 - Math.exp(-DT / tau);
  if (g.polM === P_TAIL) {
    const close = policeClose(g);
    const near = gt < G.introClose || gt < g.pcl || gt < g.stG + 1.5;                // right on the bumper: the opening, just after a hit
    // (in a nitro burst it is left standing: it falls well back, and makes the distance up again afterwards)
    g.polZ += ((inp.nitro ? -(G.polFar + G.polDrop) : close ? (near ? -G.polClose : -G.chaseZ) : -G.polFar) - g.polZ) * eK(inp.nitro ? 0.35 : close ? (near ? 0.3 : 0.9) : 1.1);
    g.polX += (px + (close && !near ? (px > 0.5 ? -G.chaseX : G.chaseX) : 0) - g.polX) * eK(close && !near ? 0.5 : 0.3);   // on a long chase it sits off our rear quarter, on the side with more road
    const tRam = ramLen(warn);
    if (star >= 2 && turn(g.ramNext) && may(tRam, inp.lane !== 0)) {
      const l = inp.lane;
      if (fair([[l, warn + 0.05, tRam]])) {
        g.polM = P_WARN; g.polT = gt; g.polLane = l; g.polF = 0; g.polW = warn;
        go('ramwarn', { lane: l, w: warn });
      }
    }
  } else {
    const u = gt - g.polT;
    g.polX += ((g.polM === P_HOOK ? px : g.polLane * L) - g.polX) * eK(g.polM === P_HOOK ? 0.07 : 0.1);
    if (g.polM === P_HOOK) {                               // the net has our wheel: it hangs on and brakes, then the strap lets go
      g.polZ += (-HOOK_Z - g.polZ) * eK(0.05);
      if (u >= G.ramSlow) { g.polM = P_BACK; g.polT = gt; }
    } else if (g.polM === P_WARN) {
      g.polZ += (-(G.polClose + 2) - g.polZ) * eK(0.25);
      if (u >= g.polW) { g.polM = P_CHARGE; g.polT = gt; learn(g.polLane); out.push({ k: 'ram', lane: g.polLane }); }
    } else if (g.polM === P_CHARGE) {
      g.polZ += G.ramV * DT;
      if (g.polZ >= -HOOK_Z && g.polZ < -(POL_HL + CAR_HL) && Math.abs(px - g.polX) < HOOK_W && !inp.nitro && gt >= g.inv) {
        g.inv = gt + G.swipeInv; g.slow = gt + G.ramSlow; g.polM = P_HOOK; g.polT = gt;      // still in its lane: hooked
        stumble(g, out, 'hook'); rest();
      } else if (g.polZ >= 1.5) { g.polM = P_BACK; g.polT = gt; rest(); }
    } else {
      g.polZ -= G.ramBack * DT * Math.min(1, u / 0.25);
      if (g.polZ <= -G.polFar) { g.polM = P_TAIL; g.ramNext = gt + (G.ramEvery[0] + rnd(g) * (G.ramEvery[1] - G.ramEvery[0])) * (g.lives < 2 ? G.chaseRam : 1) * cad; }
    }
    // contact with the pursuit car
    const lat = Math.abs(px - g.polX) < POL_HW + CAR_HW - 0.12, lon = Math.abs(g.polZ) < POL_HL + CAR_HL - 0.2;
    if (lat && lon && g.polM !== P_WARN && g.polM !== P_HOOK) {
      if (inp.nitro) {                                       // knocked back off our tail: once (it is clear of us in a moment)
        if (gt - g.shT > 0.6) { g.shT = gt; g.polM = P_BACK; g.polT = gt - 0.25; g.takedown++; const pts = link(G.takedownMul); addHeat(g, 0.5); out.push({ k: 'shove', n: g.chain, pts, dir: px < g.polX ? 1 : -1 }); }
      } else if (gt >= g.inv) {
        g.inv = gt + G.swipeInv;
        if (g.polF & LAT) {                                  // it came up behind us in our lane
          g.slow = gt + G.ramSlow; stumble(g, out, 'ram');
          g.polM = P_BACK; g.polT = gt;
        } else {                                             // we steered into it
          const dir = px < g.polX ? -1 : 1;
          addHeat(g, G.heatSwipe); stumble(g, out, 'swipe');
          out.push({ k: 'swipe', back: clamp(g.polLane + dir, -1, 1), dir, lane: g.polLane });
        }
      }
    }
    g.polF = lat ? LAT : 0;
  }

  // ── police: the interceptor, from four stars. It comes up the hard shoulder on the side we are on (from the middle lane: on the side this
  //    driver usually dodges to, so the usual way out is the one it takes away), draws level, and works its way across towards us a lane at
  //    a time. Each move is signalled for the length of a warning and only made if it leaves us a way through. ──
  if (g.icM === I_OFF) {
    if (star >= 4 && gt >= g.icNext && !g.icAsk) { g.icAsk = 1; g.gapWant = Math.max(g.gapWant, G.gapFor[0]); g.icNext = gt + G.gapLead; }   // it has the traffic held back, and sets off so as to be level when the gap comes
    else if (star >= 4 && turn(g.icNext) && think && gt > G.introT + 4 && !inp.nitro) {
      g.icA = inp.lane !== 0 ? inp.lane : g.bias > 0.15 ? 1 : g.bias < -0.15 ? -1 : g.hSide;
      g.icM = I_COME; g.icT = gt; g.icZ = G.icZ0; g.icX = g.icA * G.icShoulder; g.icF = 0; g.icAsk = 0;
      out.push({ k: 'icwarn', side: g.icA });
    }
  } else {
    // a nitro burst leaves it standing: on its way up, or riding level, it cannot keep pace and falls away behind
    if (inp.nitro && (g.icM === I_COME || g.icM === I_PACE)) { g.icM = I_LEAVE; g.icT = gt; g.icNext = Math.max(g.icNext, gt + G.icEvery[0] * cad); out.push({ k: 'outrun', who: 'ic', side: g.icA }); }
    const u = gt - g.icT, m0 = g.icM, a = g.icA;
    if (g.icM === I_FLUNG) {
      // thrown off the road: it slews away sideways, hangs level for a moment, then it is gone behind us
      g.icX += g.icVx * DT; g.icVx *= Math.exp(-DT / 0.35); g.icZ += (6 - 40 * u * u) * DT;
      if (g.icZ <= G.icZ0 - 2) { g.icM = I_OFF; g.icZ = -60; g.icVx = 0; }
    } else if (g.icM === I_COME) {
      g.icZ = Math.min(G.icZp, g.icZ + G.icV * DT);
      if (g.icZ >= G.icZp) { g.icM = I_PACE; g.icT = gt; }
    } else if (g.icM === I_PACE) {
      const p = inp.lane;
      if (u > G.icWait || star < 4) { g.icM = I_LEAVE; g.icT = gt; }                 // no opening, or called off: it drops back
      else if (u >= G.icPace && think && p !== -a) {                                   // our lane is the one beside it, or the middle one: it can reach us
        const cells = icMoveCells(g.icX, p, warn), T = icMoveT(g.icX, p);
        if (may(cells[0][2], p === a) && (p === a || laneWin(g, a, inp.vel, warn + T * 0.12 - 0.1, warn + T * 0.85 + 0.1)) && fair(cells)) {
          g.icM = I_TELL; g.icT = gt; g.icFrom = g.icX; g.icTo = p; g.icW = warn;
          go('ictell', { lane: p, side: a, w: warn });
        }
      }
    } else if (g.icM === I_TELL) {
      if (u >= g.icW) { g.icM = I_SLAM; g.icT = gt; learn(g.icTo); out.push({ k: 'slam', lane: g.icTo, side: a }); }
    } else if (g.icM === I_SLAM) {
      const m = u / icMoveT(g.icFrom, g.icTo); g.icX = g.icFrom + (g.icTo - g.icFrom) * sCurve(m);
      if (m >= 1) { g.icX = g.icTo; g.icT = gt; g.icM = I_HOLD; }
    } else if (g.icM === I_HOLD) {
      if (u >= G.icHold) { g.icM = I_LEAVE; g.icT = gt; rest(); }
    } else {
      g.icZ -= G.icBack * DT * Math.min(1, u / 0.25) * (inp.nitro ? G.icOutrun : 1);
      if (g.icZ <= G.icZ0 - 2) { g.icM = I_OFF; g.icZ = -60; g.icNext = Math.max(g.icNext, gt + (G.icEvery[0] + rnd(g) * (G.icEvery[1] - G.icEvery[0])) * cad); }
    }
    // contact with the interceptor
    // (in a nitro burst the car throws it off before it is properly alongside: its reach is a little wider)
    const ix = g.icX * L, lat = Math.abs(px - ix) < POL_HW + CAR_HW - 0.12 + (inp.nitro ? G.flingReach : 0), lon = Math.abs(g.icZ) < POL_HL + CAR_HL - 0.2;
    if (lat && lon && g.icM !== I_FLUNG) {
      if (inp.nitro) {
        if (g.icM !== I_LEAVE) rest();
        const dir = px < ix - 0.05 ? 1 : px > ix + 0.05 ? -1 : g.icA;                 // away from us
        g.icM = I_FLUNG; g.icT = gt; g.icVx = dir * G.flingV; g.icNext = gt + G.icOut; g.smash++; g.takedown++;
        const pts = link(G.takedownMul); addHeat(g, G.heatCruiser);
        out.push({ k: 'shove', ic: 1, n: g.chain, pts, dir });
      } else if (gt >= g.inv) {
        g.inv = gt + G.swipeInv; addHeat(g, G.heatSwipe);
        const dir = px < ix ? -1 : 1, back = clamp(Math.round(g.icX) + dir, -1, 1);
        if (m0 === I_SLAM || (g.icF & LAT)) { g.slow = gt + G.ramSlow; stumble(g, out, 'slam'); }      // it drove into us
        else stumble(g, out, 'swipe');                                                                    // we steered into it
        out.push({ k: 'swipe', back, dir, lane: Math.round(g.icX) });
        if (g.icM !== I_LEAVE) { g.icM = I_LEAVE; g.icT = gt; g.icX = Math.round(g.icX); rest(); }
      }
    }
    g.icF = lat ? LAT : 0;
  }

  // ── police: the helicopter, from three stars. It comes and goes: flies in, settles, attacks a few times, flies off, and is back a while
  //    later. Its searchlight locks a lane, then it fires down the beam. From four stars it may light two lanes at once: ours and the one
  //    beside it that leaves us the harder way out (and, between equals, the side we usually dodge to). At five it may walk a barrage
  //    across all three lanes, one after the other: the way out is back into its wake. ──
  if (star >= 3) {
    if (!g.hOn && g.drT < 0 && gt >= g.hNext) { g.hOn = 1; g.hLeft = G.heliPasses + Math.min(3, Math.floor(lv / 5)) + Math.max(0, Math.floor((lv - G.lvCap) / 10)); g.hSide = -g.hSide; g.drNext = gt + G.heliSettle; g.drWant = -1; }
  } else if (g.hOn) { g.hOn = 0; g.hNext = gt + 4; }
  if (star >= 3 && (g.hOn || g.drT >= 0)) {
    if (g.drT < 0) {
      if (g.drWant < 0) {                                  // what it means to do next. For the bigger attacks it has the traffic held back: they come when the gap does
        const r = rnd(g), P = G.heliPat[star]; g.drWant = r < P[0] ? H_TWIN : r < P[0] + P[1] ? H_WALK : H_LANE;
        if (g.drWant !== H_LANE) { g.gapWant = Math.max(g.gapWant, G.gapFor[g.drWant]); g.drNext = Math.max(g.drNext, gt + G.gapLead); }
      }
      if (turn(g.drNext) && think) {
        const l = inp.lane, want = gt > g.drNext + (g.drWant === H_LANE ? 0 : G.gapWait) ? H_LANE : g.drWant, side = g.bias > 0.15 ? 1 : g.bias < -0.15 ? -1 : g.hSide;
        let pick = null, hard = 0;
        // it tries each way of doing it, firing on time or a little late, and takes the one that leaves a way through but the hardest one
        const tryIt = (pat, ln, b) => { for (const late of (pat ? G.drLate : [0])) { const S = heliStrikes(pat, ln, b, warn + 0.15 + late); if (!may(S[S.length - 1][2], pat === H_LANE && ln !== 0)) return; const n = fair(S.map(([x, t0, t1]) => [x, t0 - 0.1, t1 + 0.05])); if (n > hard) { hard = n; pick = [pat, ln, b, warn + 0.15 + late]; } } };
        if (want === H_TWIN) { for (const b of (l === 0 ? [side, -side] : [0])) tryIt(H_TWIN, l, b); }
        else if (want === H_WALK) { for (const b of [side, -side]) tryIt(H_WALK, -b, b); }
        else tryIt(H_LANE, l, 0);
        if (pick) {
          g.drT = gt; g.drPat = pick[0]; g.drLane = pick[1]; g.drB = pick[2]; g.drW = pick[3]; g.drAcc = 0; g.drHit = 0; g.drS = 0; g.drWant = -1;
          go('lock', { lane: pick[1], pat: pick[0], b: pick[2], w: pick[3] });
        }
      }
    } else {
      const u = gt - g.drT, S = heliStrikes(g.drPat, g.drLane, g.drB, g.drW), end = S[S.length - 1][2];
      let n = 0, on = 0;
      for (const [ln, t0, t1] of S) { if (u >= t0) n++; if (u >= t0 && u < t1 && Math.abs(px - ln * L) < 2.0) on = 1; }
      if (n > g.drS) { if (!g.drS) learn(g.drLane); g.drS = n; g.drAcc = 0; out.push({ k: 'strike', lane: S[n - 1][0], d: S[n - 1][2] - S[n - 1][1] }); }
      if (on && !inp.nitro && gt >= g.inv) {
        g.drAcc += DT;
        if (g.drAcc >= 0.1 && !g.drHit) { g.drHit = 1; g.slow = gt + G.ramSlow; g.inv = gt + G.swipeInv; stumble(g, out, 'heli'); }
      }
      if (u >= end) {
        g.drT = -1; g.drNext = gt + G.drEvery * cad; rest();
        if (--g.hLeft <= 0) { g.hOn = 0; g.hNext = gt + (G.heliAway[0] + rnd(g) * (G.heliAway[1] - G.heliAway[0])) * cad; }   // done for now: it flies off
      }
    }
  } else { g.drT = -1; g.drNext = gt + 3; }
  // where the helicopter hangs and where its searchlight falls: wandering while it searches, on the lane once locked
  // (what it aims at: the lane it is firing on or will fire on next; with two lanes lit at once, the one we are in)
  let aim = g.drLane;
  if (g.drT >= 0 && g.drPat === H_WALK) { const u = gt - g.drT; for (const [ln, , t1] of heliStrikes(g.drPat, g.drLane, g.drB, g.drW)) { aim = ln; if (u < t1) break; } }
  const lk = g.drT >= 0, hT = lk ? aim * L : Math.sin(gt * 0.37) * 6;
  g.hb += (clamp((hT - g.hx) * 0.045, -0.3, 0.3) - g.hb) * eK(0.2);          // it banks into its sideways moves
  g.hx += (hT - g.hx) * eK(lk ? 0.3 : 0.9);
  g.ha += (g.hOn - g.ha) * eK(g.hOn ? 0.8 : 1.0);                            // flying in, or flying off
  g.sx += ((lk ? aim * L : px + Math.sin(gt * 0.9) * L * 1.1) - g.sx) * eK(lk ? 0.09 : 0.45);
  g.sk += ((lk ? 1 : 0) - g.sk) * eK(lk ? 0.1 : 0.25);

  g.score += inp.vel * DT * G.ptsDist * mult; g.pD += inp.vel * DT * G.ptsDist * mult;
  if (g.over) endChain(g, out);
}
