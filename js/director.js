// The director: turns (scene time T, event timeline, viewport) into a complete frame
// description. Pure function — no wall clock, no hidden state.
import { IGN, IGNITION, CINE, BAR, TURBO, PRESETS, TITLE_EXIT, ROAD, LANE_FEEL, GAME, neonPower, drumPulse } from './cue.js';
import { DT } from './timeline.js';
import { NV, VF, NC, CF, PICK_FADE, T_TRUCK, T_TAXI, T_BLOCK, T_WEAVE, COMMIT, SIDE, NASTY, P_WARN, P_CHARGE, P_BACK, P_HOOK, I_OFF, I_TELL, I_SLAM, I_LEAVE, I_FLUNG, H_TWIN, H_WALK, heliStrikes, icMoveT, sCurve, gameMult, policeClose, sCurveD, sCurveA, weave, laneV, laneRate, aheadFor, sway, lvOf, nitroNeed } from './game.js';
import { clamp, lerp, lin, smooth, smoother, easeOutCubic, easeInOutCubic, easeOutExpo, easeInCubic, spring, ring, hash1, vnoise, sat } from './util.js';
import { blendPalette } from './palette.js';
import { cinemaShot, cinemaTail, cinemaUI } from './cinema.js';
import { setRoad, bendAt, roadX, roadY, roadDX, roadDY, roadK } from './road.js';

// Catmull-Rom through keys [[t, v], ...] (clamped ends) — C1 camera paths.
function cr(keys, t) {
  if (t <= keys[0][0]) return keys[0][1];
  const n = keys.length;
  if (t >= keys[n - 1][0]) return keys[n - 1][1];
  let i = 0; while (keys[i + 1][0] < t) i++;
  const k0 = keys[Math.max(0, i - 1)], k1 = keys[i], k2 = keys[i + 1], k3 = keys[Math.min(n - 1, i + 2)];
  const u = (t - k1[0]) / (k2[0] - k1[0]);
  const m1 = (k2[1] - k0[1]) / (k2[0] - k0[0]) * (k2[0] - k1[0]);
  const m2 = (k3[1] - k1[1]) / (k3[0] - k1[0]) * (k2[0] - k1[0]);
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * k1[1] + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * k2[1] + (u3 - u2) * m2;
}

export const CHASE_Y = 2.65;
export const SUN_EL = 0.068, SUN_R = 0.183;

// Framing is anchored to the frame HEIGHT: sizes are fractions of the height, so a wider screen
// shows more road, palms and mountains at the sides instead of a stretched, bigger scene.
//  · field of view — narrow/tall: hfov 76° (vfov up to 78°) · wide: vfov held at 62° (16:9 → hfov 94°)
//    · ultrawide: hfov capped at 104° so the edges don't stretch (21:9 → vfov 57°)
//  · widescreen composition: horizon at mid-frame, sun ≈ 30 % of the height, car ≈ 15 % tall in the lower half
//  · tall windows / phones: horizon ≈ 60 % down and a smaller, more distant car
// The car's distance is carK / tan(vfov/2), so its size and height on screen hold across fields of view;
// carK and the lens shift blend from the tall values to the wide values with the aspect (k).
// URL tuning hook: ?frame.carKWide=5&frame.shiftWide=0.05 … (see js/main.js).
export const FRAME = { hNarrow: 76, vMax: 78, vWide: 62, hMax: 104, sunFrac: 0.3, carKNarrow: 8.96, carKWide: 5.2, shiftNarrow: 0.2, shiftWide: 0 };
export function layoutFor(w, h) {
  const a = w / h, k = smooth((a - 0.55) / (1.5 - 0.55));
  const D = Math.PI / 180, vFromH = (hd) => 2 * Math.atan(Math.tan((hd / 2) * D) / a) / D;
  let vfov = Math.min(FRAME.vMax, Math.max(FRAME.vWide, vFromH(FRAME.hNarrow)));
  vfov = Math.min(vfov, vFromH(FRAME.hMax));
  const tv = Math.tan((vfov / 2) * D);
  return {
    k, aspect: a, vfov,
    shift: lerp(FRAME.shiftNarrow, FRAME.shiftWide, k),
    sunR: Math.atan(FRAME.sunFrac * tv),
    carZ: -lerp(FRAME.carKNarrow, FRAME.carKWide, k) / tv,
    titleW: lerp(0.92, 0.58, k), titleCap: lerp(0.06, 0.13, k), titleY: lerp(0.46, 0.45, k), titleX: 0,
    neonX: lerp(-250, -6, k), neonY: lerp(-6, -12, k), neonRot: lerp(0.08, 0.1, k), neonS: lerp(1.0, 0.95, k),
    plateX: lerp(0, -255, k), plateY: lerp(-300, -84, k),
  };
}

// Visual time warp: tape hesitation / hit-stop, local to the picture.
// Hit-stop while driving: the picture holds on the moment of a hit for a few frames, then catches up. [freeze, catch-up] in s.
const HITSTOP = { smash: [0.055, 0.08], shove: [0.055, 0.08], big: [0.095, 0.12], wreck: [0.14, 0.18], stumble: [0.14, 0.18], crash: [0.24, 0.3], bust: [0.18, 0.24] };   // (in every mode, reduced motion included)
export function visualTime(T, ph, tb, reduced, tl) {
  if (ph.phase === 'cruise' && tl) {
    let lag = 0;
    for (const e of tl.gameEvents(T - 0.36, T)) {
      let h = HITSTOP[e.k]; if (!h || e.t < ph.seg.C) continue;
      if ((e.k === 'smash' || e.k === 'shove') && (e.ic || GAME.chainTier.includes(e.n))) h = HITSTOP.big;      // a chain milestone, a cruiser thrown off: the frame holds a little longer
      const u = T - e.t, l = u < h[0] ? u - 0.004 : u < h[0] + h[1] ? (h[0] - 0.004) * (1 - (u - h[0]) / h[1]) : 0;   // held, then winding back to zero
      if (l > lag) lag = l;
    }
    if (lag > 0) return T - lag;
  }
  if (reduced) return T;
  if (T < 0.3) return Math.floor(T * 15) / 15;
  if (ph.phase === 'ign') {
    const it = ph.it, s = ph.seg.s;
    if (it >= IGN.step15[0] && it < IGN.step15[1]) return s + Math.floor(it * 15) / 15;
    if (it >= IGN.hitStop[0] && it < IGN.hitStop[1]) return s + IGN.hitStop[0];
    if (it >= IGN.hitStop[1] && it < IGN.slam + 0.2) return s + IGN.slam + (it - IGN.hitStop[1]) * (0.2 / (IGN.slam + 0.2 - IGN.hitStop[1]));
  }
  return T;   // while driving the picture tracks the simulation exactly: no tape hesitation on nitro
}

// What the game layer draws and what the HUD shows.
// sim: the simulation state at T · sv: the state being shown (the same, except while a rewind replays the past).
// the smash chain's call-outs, by milestone (GAME.chainTier)
export const CHAIN_NAME = ['TRIPLE SMASH', 'RAMPAGE', 'WRECKING BALL', 'UNSTOPPABLE', 'JUGGERNAUT', 'MIDNIGHT LEGEND'];
export const chainTier = (n) => { let k = -1; for (let i = 0; i < GAME.chainTier.length; i++) if (n >= GAME.chainTier[i]) k = i; return k; };
const STAR_NEW = { 2: 'ROADBLOCKS', 3: 'HELICOPTER', 4: 'INTERCEPTOR', 5: 'ALL UNITS' };
const POP = {
  run: () => ['POLICE! PULL OVER', 'bad'], go: () => ['FLOOR IT', 'good'],
  near: (e) => [`CLOSE CALL +${e.pts}`, 'good'], gear: (e) => [`GEAR ${e.n}`, 'info'],
  star: (e) => (e.up ? [`WANTED ${'★'.repeat(e.n)}${STAR_NEW[e.n] ? ' · ' + STAR_NEW[e.n] : ''}`, 'bad'] : [`HEAT DOWN ${'★'.repeat(e.n)}`, 'good']),
  level: (e) => (e.n ? [`THREAT LEVEL ${e.n}`, 'bad'] : null),
  stumble: (e) => [(e.by === 'hook' ? 'HOOKED' : e.by === 'ram' ? 'RAMMED' : e.by === 'heli' ? 'HIT FROM THE AIR' : e.by === 'slam' ? 'SLAMMED' : e.by === 'crash' ? 'CRASH' : 'SIDESWIPE') + ' · ONE LIFE LEFT', 'bad'],
  shake: () => ['SHOOK THEM OFF · TWO LIVES', 'good'],
  nuse: (e) => [`NITRO ${e.n}/${GAME.nitroClear} TO COOL THE HEAT`, 'info'], clear: () => ['HEAT COOLED', 'good'],
  ramwarn: () => ['GRAPPLER BEHIND · CHANGE LANE', 'bad'],
  lock: (e) => [e.pat === H_WALK ? (e.b > 0 ? 'BARRAGE LEFT → RIGHT · SLIP IN BEHIND IT' : 'BARRAGE RIGHT → LEFT · SLIP IN BEHIND IT') : e.pat === H_TWIN ? 'TWIN SEARCHLIGHTS · TAKE THE DARK LANE' : 'SEARCHLIGHT LOCK · CHANGE LANE', 'bad'],
  icwarn: (e) => [`INTERCEPTOR COMING UP ON YOUR ${e.side < 0 ? 'LEFT' : 'RIGHT'}`, 'bad'], ictell: (e) => [`INTERCEPTOR CUTTING IN · GO ${e.side < 0 ? 'RIGHT' : 'LEFT'}`, 'bad'],
  mirror: () => ['CRUISER CUTTING YOU OFF', 'bad'], pincer: () => ['PINCER', 'bad'], dodge: (e) => [`DODGED +${e.pts}`, 'good'],
  charge: (e) => [e.l < 2 ? 'NITRO CHARGED · FIRE IT TO SHAKE THEM OFF' : `NITRO CHARGED ×${e.n}`, 'good'], nitro: () => ['NITRO BOOST', 'hot'],
  tapeout: () => ['SPARE TAPE AHEAD', 'info'], tape: (e) => [`SPARE TAPE · ${e.n} OF ${GAME.tapesMax}`, 'good'],
  draft: () => ['SLIPSTREAM', 'info'], revive: (e) => [e.l < 2 ? 'REWOUND · ONE LIFE LEFT' : 'REWOUND', 'info'], shove: (e) => [e.ic ? 'INTERCEPTOR SMASHED OFF THE ROAD' : 'POLICE KNOCKED BACK', 'hot'],
  outrun: (e) => [e.who === 'ic' ? 'INTERCEPTOR LEFT BEHIND' : 'GRAPPLER OUTRUN', 'good'],
};
function gameFrame(tl, T, sim, sv, rew, car, post, ui, reduced) {
  const g = sv.g, G = GAME, L = ROAD.lane;
  const stepping = !sim.over && T >= sim.hold && !sim.paused;
  const back = stepping ? (1 - sim.gf) * DT : 0;          // the state is from the step after T: step positions back
  const ahead = aheadFor(g), far = (dz) => smooth(lin(dz, ahead - 2, ahead - 70));
  const out = { on: 1, veh: [], cells: [], tape: null, bursts: [], pol: null, ram: null, grap: null, heli: null, ic: null };
  if (g.free) { ui.g = { on: 1, free: 1, run: sim.run, gear: g.gear + 1, nstock: sim.g.nstock, tapes: 0, over: 0, overU: 0, paused: sim.paused, rew: 0, pops: [], star: 0, lives: 2, close: 0, hint: 0, pol: 0 }; return out; }
  const veh = g.veh;
  for (let i = 0; i < NV; i++) {
    const o = i * VF, type = veh[o]; if (!type) continue;
    const v = veh[o + 3], lane = veh[o + 1], dz = veh[o + 2] - g.gd - back * (v - sv.vel);
    const a = veh[o + 6], b = veh[o + 7], fl = veh[o + 5], id = veh[o + 8], gt = g.gt;
    // A car is steered, not slid: its heading follows its path (sideways speed over road speed), the body leans away from
    // the turn and dips under braking. vx, ax: sideways speed and acceleration, in road units.
    let vx = 0, ax = 0, wag = 0, wander = 1, sweep = 0, took = 0;
    const police = type === T_BLOCK || type === T_WEAVE;
    const mover = type !== T_TRUCK && type !== T_WEAVE;          // a taxi, a car or van, a cruiser: it may steer across a lane
    if (mover && a !== 0) {     // it will steer across a lane, or is doing so
      wander = 0;
      if (b > 0) { const mt = veh[o + 10], m = (gt - b - veh[o + 9]) / mt; vx = a * L * sCurveD(m) / mt; ax = a * L * sCurveA(m) / (mt * mt); }
    } else if (mover && b < 0) {             // it has just arrived in its new lane: a wag of the tail as it straightens up
      const u = gt + b; wag = Math.sign(lane) * 0.06 * Math.exp(-u * 4.5) * Math.sin(u * 13); wander = smooth(u / 2.5);
    } else if (type === T_WEAVE) {
      wander = 0;
      if (fl & COMMIT) { const W = G.weaveSnap; vx = b * L; ax = L * (W * W * ((fl & SIDE ? a : 0) - lane) - 2 * W * b); took = (fl & SIDE ? a : 0) * L + 100; }   // took: the x of the lane it picked (+100, so 0 means none)
      else { const ph = gt + b; vx = a * L * weave(ph, 1); ax = a * L * weave(ph, 2); sweep = a; }
    }
    let x = lane * L - back * vx;
    if (!police) vx += L * sway(type, id, gt, lvOf(g), 1, g.lv0);       // nobody holds a lane dead straight: the wander is in the simulation (`lane` has it); here, the heading that goes with it
    if (wander > 0) {
      if (police) { const p3 = gt * 2.3 + id * 1.9; x += wander * 0.75 * Math.sin(p3); vx += wander * 0.75 * 2.3 * Math.cos(p3); }   // a cruiser holding a lane snakes across it to cover it
    }
    const slow = type === T_BLOCK ? sat((g.vt + laneV(lane) * laneRate(g, sv.vel) - v) / G.blockSlow) : 0;      // a rolling roadblock on the brakes
    out.veh.push({
      type, x, dz, fade: far(dz), id, sig: mover && a !== 0 && b !== 0 ? a : 0, nasty: fl & NASTY ? 1 : 0, sweep, took, vx, v,
      yaw: type === T_TRUCK ? 0 : -Math.atan2(vx, v) * 1.2 + wag, roll: clamp(ax * 0.004, -0.12, 0.12),
      pitch: -0.045 * Math.sin(Math.PI * Math.min(slow, 0.999)) - 0.012 * slow, brake: slow > 0.01 && dz > -6 ? 1 : 0,
    });
  }
  const cel = g.cel, rel = back * (g.vt - sv.vel);
  if (g.tpOn) {                                           // the spare tape on the road (fading out if the traffic has left it no lane)
    const dz = g.tpZ - g.gd - rel;
    if (dz > -8 && dz < ahead) out.tape = { x: g.tpX * L, dz, fade: far(dz) * (g.tpOn === 2 ? 1 - sat((g.gt - g.tpF) / PICK_FADE) : 1) };
  }
  for (let i = 0; i < NC; i++) {
    const o = i * CF, n = cel[o]; if (!n) continue;
    const z0 = cel[o + 2] - g.gd - rel, x = cel[o + 1] * L, gone = 1 - sat((g.gt - cel[o + 7]) / PICK_FADE), fading = cel[o + 8];     // (cells in the way with no lane left to go to fade out)
    for (let k = 0; k < n; k++) {
      const fo = fading & (1 << k);
      if ((cel[o + 4] & (1 << k)) && !fo) continue;
      const dz = z0 + k * cel[o + 3];
      if (dz > -8 && dz < ahead) out.cells.push({ x: fo ? cel[o + 9] * L : x, dz, fade: far(dz) * (fo ? gone : 1) });
    }
  }
  // the police: pursuit car (dz < 0 = behind us) and its grappler, the lane warning, the helicopter at three stars
  const close = policeClose(g);
  out.pol = { x: g.polX, dz: g.polZ, mode: g.polM, close: close ? 1 : 0, star: g.star };
  if (g.polM === P_WARN) out.ram = { lane: g.polLane, k: sat((g.gt - g.polT) / g.polW) };
  { const u = g.gt - g.polT, m = g.polM;                 // the fork folds out during the warning and back in as the cruiser drops away
    const k = m === P_WARN ? smooth(u / 0.4) : m === P_CHARGE || m === P_HOOK ? 1 : m === P_BACK ? 1 - smooth(u / 0.35) : 0;
    if (k > 0) out.grap = { k, hook: m === P_HOOK ? 1 : 0 }; }
  if (g.ha > 0.01) {
    // the helicopter: the lanes it has lit (each with how far its warning has run, and how far through its strike it is: −1 not yet, 2 done)
    const u = g.drT >= 0 ? g.gt - g.drT : -1, S = u < 0 ? [] : heliStrikes(g.drPat, g.drLane, g.drB, g.drW);
    // (the barrage lights one lane at a time: the next lane's target comes on as the one before it is fired on)
    const walk = g.drPat === H_WALK, lanes = S.map(([lane, t0, t1], i) => { const on = walk && i ? S[i - 1][1] : 0; return { lane, show: u >= on ? 1 : 0, warn: sat((u - on) / (t0 - on)), strike: u < t0 ? -1 : u < t1 ? (u - t0) / (t1 - t0) : 2 }; });
    const now = (g.drPat === H_TWIN ? lanes[0] : null) || lanes.find((q) => q.strike >= 0 && q.strike < 2) || lanes.find((q) => q.strike < 0 && q.show) || lanes.find((q) => q.strike < 0) || lanes[lanes.length - 1];   // the one the main beam is on: being fired at, else the next
    out.heli = { x: g.hx, sx: g.sx, sk: g.sk, a: g.ha, on: g.hOn, side: g.hOn ? g.hSide : -g.hSide, bank: g.hb, gt: g.gt, lanes, sweep: walk && u >= 0 ? g.drB : 0, lane: now ? now.lane : g.drLane, warn: now ? now.warn : 0, strike: now && now.strike >= 0 && now.strike < 2 ? now.strike : -1 };
  }
  // the interceptor: where it is, which way it is about to swerve (tell: 0..1 through its warning) and how far through the swerve it is
  if (g.icM !== I_OFF) {
    const u = g.gt - g.icT, T = icMoveT(g.icFrom, g.icTo), m = g.icM === I_SLAM ? u / T : 0, dx = (g.icTo - g.icFrom) * L;
    const vx = g.icM === I_SLAM ? dx * sCurveD(m) / T : 0, ax = g.icM === I_SLAM ? dx * sCurveA(m) / (T * T) : 0;
    const dz = g.icZ, fade = smooth((dz - G.icZ0) / 8);
    out.ic = { x: g.icX * L - back * vx, dz, side: g.icA, mode: g.icM, fade, vx, ax, tell: g.icM === I_TELL ? sat(u / g.icW) : -1, to: g.icM === I_TELL || g.icM === I_SLAM ? g.icTo : null, leaving: g.icM === I_LEAVE ? 1 : 0,
      flung: g.icM === I_FLUNG ? u : -1, fdir: Math.sign(g.icVx) || 1 };
  }
  // ── how each event hits: debris and sparks in the world; a kick of the camera towards where it happened, a punch of the lens, a
  //    flash tinted by what it was (white-hot for a crash, amber for a smash, red for the police). out.fx collects the lens and
  //    camera moves for frameState.
  // Every hit also adds `trauma` (0..1): frameState turns it into a shake of the whole camera — the lens, its place and its roll — that
  // goes with the square of the trauma, so a scrape rattles and a crash throws the picture about.
  const pops = [], fx = out.fx = { fov: 0, kx: 0, ky: 0, tr: 0, roll: 0 }, tint = post.tint; let bump = 0, gain = null;   // bump: the score jumps when points come in a lump
  let hit = null, bank = null, cellAge = 9, tapeAge = 9;                // the smash chain's last link and its banking; the last cell picked up
  const trauma = (amt, age, tau) => { fx.tr += amt * Math.exp(-age / tau); };
  const kick = (dir, amt, age, f = 38) => { const r = Math.exp(-age / 0.1); fx.kx += dir * amt * r * Math.cos(age * f); fx.ky += amt * 0.7 * r * Math.sin(age * f * 1.3); };
  const glow = (c, k) => { tint[0] += c[0] * k; tint[1] += c[1] * k; tint[2] += c[2] * k; };
  const side = (lane) => Math.sign(lane * L - sim.x) || 0;
  for (const e of tl.gameEvents(T - 1.9, T)) {
    const age = T - e.t;
    if ((e.k === 'smash' || e.k === 'wreck') && age < 1.8) out.bursts.push({ x: e.lane * L, dz: e.dz - age * (sv.vel - g.vt), dz0: e.dz, age, type: e.type, seed: e.t * 91.7, kind: e.k, n: e.n || 0, dir: e.dir || 0, id: e.id || 0 });
    else if (e.k === 'shove' && age < 0.7) out.bursts.push({ x: e.ic ? sim.x + e.dir * 1.6 : sim.x, dz: e.ic ? 0 : -3, age, seed: e.t * 61.3, kind: 'slam', dir: e.dir || 0 });
    else if (e.k === 'crash' && age < 1.2) out.bursts.push({ car: 1, x: sim.x, dz: 0, age, seed: e.t * 53.3 });
    else if (e.k === 'swipe' && age < 0.6) out.bursts.push({ x: sim.x - e.dir * 1.0, dz: 0, age, seed: e.t * 37.1, kind: 'scrape', dir: -e.dir });
    else if (e.k === 'stumble' && (e.by === 'hook' || e.by === 'heli' || e.by === 'slam' || e.by === 'ram') && age < 0.7) out.bursts.push({ x: sim.x, dz: e.by === 'heli' ? -1 : 1.5, age, seed: e.t * 29.3, kind: 'sparks' });
    if (e.k === 'smash' && age < 0.5) {                           // rammed in a nitro burst: a punch, harder with every link of the chain
      const c = Math.min(1, ((e.n || 1) - 1) / 9), tier = G.chainTier.includes(e.n) ? 1 : 0, big = e.type === T_TRUCK || e.type >= T_BLOCK ? 1 : 0;
      kick(e.dir || side(e.lane), 0.03 + 0.016 * c + 0.012 * big, age, 46); trauma(0.42 + 0.2 * c + 0.12 * big + 0.15 * tier, age, 0.13 + 0.05 * tier);
      fx.fov += (0.09 + 0.05 * c + 0.06 * tier) * Math.exp(-age / 0.08); fx.roll += (e.dir || 0) * -0.012 * (1 + c) * Math.exp(-age / 0.12);
      glow(e.type >= T_BLOCK ? [1, 0.3, 0.3] : [0.2, 0.75, 1.0], (0.22 + 0.14 * c + 0.2 * tier) * Math.exp(-age / 0.08));
      post.flash = Math.max(post.flash, (0.05 + 0.03 * c + 0.12 * tier) * Math.exp(-age / 0.045)); post.rgb = Math.max(post.rgb, 1 + (3 + 3 * c + 3 * tier) * Math.exp(-age / 0.13));
      if (tier) post.bloom += 0.5 * Math.exp(-age / 0.2);
    }
    if (e.k === 'shove' && age < 0.6) {                           // a police car knocked off us: sideways for the interceptor, back for the pursuit car
      kick(e.ic ? e.dir : 0, e.ic ? 0.05 : 0.03, age, 44); trauma(e.ic ? 0.75 : 0.55, age, 0.2); fx.fov += (e.ic ? 0.13 : 0.09) * Math.exp(-age / 0.09); fx.roll += (e.ic ? e.dir : 0) * -0.03 * Math.exp(-age / 0.15);
      glow([1, 0.2, 0.28], 0.3 * Math.exp(-age / 0.09)); post.flash = Math.max(post.flash, 0.16 * Math.exp(-age / 0.05)); post.rgb = Math.max(post.rgb, 1 + 6 * Math.exp(-age / 0.15));
    }
    if ((e.k === 'smash' || e.k === 'shove') && e.n && (!hit || age < hit.age)) hit = { age, n: e.n, pts: e.pts, pol: e.k === 'shove' || e.type >= T_BLOCK ? 1 : 0 };
    if (e.k === 'chainend' && e.n >= 2 && age < 1.7) bank = { age, n: e.n, pts: e.pts };
    if (e.k === 'chainend' && e.n >= 2 && age < 0.4) glow([1, 0.8, 0.3], 0.08 * Math.exp(-age / 0.1));
    if (e.k === 'outrun' && age < 0.4) glow([0.2, 0.9, 1], 0.07 * Math.exp(-age / 0.1));
    if (e.k === 'cell' && age < cellAge) cellAge = age;
    if (e.k === 'tape') { if (age < tapeAge) tapeAge = age; if (age < 0.5) { glow([0.15, 0.85, 1], 0.16 * Math.exp(-age / 0.12)); fx.fov += 0.03 * Math.exp(-age / 0.1); } if (age < 0.9) out.bursts.push({ x: sim.x, dz: 0.5, age, seed: e.t * 17.9, kind: 'tape' }); }
    if ((e.k === 'stumble' || e.k === 'bust') && age < 0.6) {    // a hit that costs a life: the biggest jolt short of a crash
      kick(e.by === 'swipe' ? 0 : 1, e.by === 'crash' ? 0.06 : 0.045, age, 44);
      trauma(e.k === 'bust' ? 0.7 : e.by === 'crash' ? 0.95 : e.by === 'swipe' ? 0.6 : 0.85, age, e.by === 'crash' ? 0.34 : e.by === 'swipe' ? 0.22 : 0.3);
      fx.fov -= (e.by === 'crash' ? 0.16 : 0.11) * Math.exp(-age / 0.14);
      post.speed = Math.max(post.speed, (e.by === 'swipe' ? 0.3 : 0.6) * Math.exp(-age / 0.12));       // the picture smears for a moment
      post.rgb = Math.max(post.rgb, 1 + 5 * Math.exp(-age / 0.2));
      post.flash = Math.max(post.flash, (e.by === 'crash' ? 0.2 : 0.13) * Math.exp(-age / 0.06));
      glow(e.by === 'crash' ? [1, 0.7, 0.4] : [1, 0.05, 0.12], 0.34 * Math.exp(-age / 0.14));
      post.tracking = Math.max(post.tracking, 0.4 * Math.exp(-age / 0.14)); post.trackY = 0.35 + 0.3 * hash1(e.t * 7);
    }
    if (e.k === 'swipe' && age < 0.45) { kick(-e.dir, 0.05, age, 50); fx.roll += e.dir * 0.035 * Math.exp(-age / 0.14) * Math.cos(age * 30); }   // thrown back across the lane: the horizon tips
    if (e.k === 'near' && age < 0.35) { fx.fov += 0.025 * Math.exp(-age / 0.1); post.rgb = Math.max(post.rgb, 1 + 1.4 * Math.exp(-age / 0.12)); car.streak += 6 * Math.exp(-age / 0.15); }
    if (e.k === 'dodge' && age < 0.3) glow([0.2, 0.9, 1], 0.05 * Math.exp(-age / 0.08));
    if (e.k === 'strike' && age < (e.d || 0.45) && Math.abs(e.lane * L - sim.x) < L * 1.6) kick(side(e.lane), 0.0035 * (1 - age / (e.d || 0.45)), age % 0.09, 70);   // gunfire nearby rattles the camera
    if (e.k === 'level' && e.n && age < 0.5) { { post.tracking = Math.max(post.tracking, 0.45 * Math.exp(-age / 0.14)); post.trackY = 0.5 + 0.4 * Math.sin(e.n); } post.rgb = Math.max(post.rgb, 1 + 3 * Math.exp(-age / 0.2)); glow([0.9, 0.1, 0.8], 0.09 * Math.exp(-age / 0.15)); }
    if (e.k === 'star' && e.up && age < 0.9) { const bl = Math.floor(age * 10) % 2; glow(bl ? [0.05, 0.15, 1] : [1, 0.04, 0.1], 0.07 * (1 - age / 0.9)); }
    if (e.k === 'charge' && age < 0.4) glow([1, 0.72, 0.2], 0.14 * Math.exp(-age / 0.1));
    if (e.k === 'charge' && age < 1.6) gain = { age, n: e.n };               // the energy has filled a nitro charge: +1 NITRO rises from the button
    if ((e.k === 'smash' || e.k === 'near' || e.k === 'dodge' || e.k === 'shove' || e.k === 'chainend') && age < 0.4) bump = Math.max(bump, Math.exp(-age / 0.1));
    const p = POP[e.k] && POP[e.k](e);
    if (p && age < 1.6) pops.push({ id: e.k + e.t.toFixed(3), text: p[0], tone: p[1], age });
  }
  // the last life: the edges of the picture pulse red with the heartbeat (the music's beat), and the car smokes
  if (stepping && sim.g.lives < 2 && !sim.over) { const c0 = tl.phaseAt(T).seg?.C ?? 0, u = (((T - c0) % 0.5) + 0.5) % 0.5; post.danger = (0.35 + 0.45 * Math.exp(-u / 0.09) + (u > 0.17 ? 0.3 * Math.exp(-(u - 0.17) / 0.08) : 0)) * 0.6; out.smoke = 1; }
  // invulnerable (after a stumble, a nitro burst or a rewind): the car blinks
  if (stepping && g.inv > g.gt && !sim.nOn) { if (reduced) car.glow *= 0.5; else car.visible = Math.floor(T * 14) % 3 !== 0; }
  car.streak += g.draft * 3; car.glow += g.draft * 0.6;      // slipstream
  if (sim.over) {
    const u = T - sim.overT;
    if (sim.over === 1) {                                     // crashed: the car shatters, the tape glitches
      car.visible = false;
      post.flash = Math.max(post.flash, 0.4 * Math.exp(-u / 0.07));
      if (u < 0.9) { fx.kx += ring(u, 44, 0.24) * 0.07; fx.ky += ring(u, 37, 0.26) * 0.09; }
      fx.tr += 1.1 * Math.exp(-u / 0.42); fx.roll += ring(u, 26, 0.3) * 0.06; post.speed = Math.max(post.speed, 0.9 * Math.exp(-u / 0.18));
      for (let k = 0; k < 3; k++) post.tint[k] += [1, 0.75, 0.5][k] * 0.3 * Math.exp(-u / 0.12);
      post.vignette += 0.25 * Math.exp(-u / 0.3);
      out.fx.fov -= 0.16 * Math.exp(-u / 0.2); out.fx.kx += ring(u, 30, 0.3) * 0.01;   // the lens slams back
      post.tracking = Math.max(post.tracking, 0.8 * Math.exp(-u / 0.4)); post.trackY = 0.3 + u * 0.4;
      post.rgb = Math.max(post.rgb, 1 + 5 * Math.exp(-u / 0.3)); post.noise = Math.max(post.noise, 0.3 * Math.exp(-u / 0.5));
    } else {                                                  // busted: boxed in, the car's lights die
      const k = smooth(u / 1.4), fl = hash1(Math.floor(T * 24)) > 0.4 ? 1 : 0.2;
      car.lights = 1 - k; car.glow = (1 - k) * fl; car.tail = 0.85 * (1 - k) * fl; car.exhaust = 0; car.flame = 0;
      post.tracking = Math.max(post.tracking, 0.25 * k); post.noise = Math.max(post.noise, 0.12 * k);
      out.pol.busted = smooth(u / 0.8);
      fx.tr += 0.5 * Math.exp(-u / 0.3);
    }
    post.vignette += 0.22 * smooth(u / 1.0);
  }
  if (rew) {                                                  // rewinding: the last seconds run backwards behind tape noise
    ui.osd = 'REW';
    post.tracking = Math.max(post.tracking, reduced ? 0.1 : 0.4); post.trackY = (T * 1.7) % 1;
    post.rgb = Math.max(post.rgb, 2.4); post.noise = Math.max(post.noise, 0.1);
  }
  if (sim.paused) {                                           // VCR pause: a noise bar creeps up the frozen picture
    ui.osd = 'PAUSE';
    if (!reduced) { post.tracking = Math.max(post.tracking, 0.3); post.trackY = (T * 0.07) % 1; }
    post.noise = Math.max(post.noise, 0.08);
  }
  const lg = sim.g;                                           // HUD numbers come from the live state
  ui.g = {
    on: 1, free: 0, run: sim.run, score: Math.floor(lg.score), mult: gameMult(lg), combo: lg.combo, cells: lg.cells, gear: lg.gear + 1,
    star: lg.star, level: lg.lvN, ic: stepping && lg.icM !== I_OFF && lg.icM !== I_LEAVE && lg.icM !== I_FLUNG ? lg.icA : 0, lives: lg.lives, close: stepping && lg.gt < lg.pcl ? sat((lg.pcl - lg.gt) / 1.6) : 0,
    hint: stepping && lg.lives < 2 ? 1 - smooth((lg.gt - (lg.stG - G.stumbleGrace) - 4) / 0.8) : 0,     // "nitro shakes them off": for four seconds after the hit, then it goes
 pol: stepping && policeClose(lg) ? 1 : 0, nstock: lg.nstock, tapes: sim.tapes, tapeAge,
    over: sim.over, overU: sim.over ? T - sim.overT : 0, paused: sim.paused, rew, draft: lg.draft, pops, bump, gain,
    // the smash chain: links so far, what it has paid, how much of its window is left, its milestone (−1: none yet); `hit`: the last link
    // (for the punch of the number), `bank`: the chain just ended. Shown from the first smash.
    chain: lg.chain && !sim.over ? { n: lg.chain, pts: Math.round(lg.chainPts), left: sat(1 - (lg.gt - lg.chainT) / G.chainWin), tier: chainTier(lg.chain) } : null, hit, bank,
    // the nitro's charge: how far the next one is (0..1), how many cells that still takes, whether the stock is full or a burst is burning
    cellAge, charge: lg.nstock >= G.nitroMax ? 1 : lg.nch, toGo: Math.max(1, Math.ceil((1 - lg.nch) * nitroNeed(lvOf(lg)) - 1e-6)), full: lg.nstock >= G.nitroMax ? 1 : 0, burning: sim.nOn ? 1 : 0,
    stats: { dist: lg.gd, time: lg.gt, vmax: lg.vmax, best: lg.best, near: lg.near, smash: lg.smash, star: lg.starMax, level: lg.lvN, lv0: lg.lv0, dodges: lg.dodges, passed: lg.passed,
      cells: lg.cells, charges: lg.charges, bursts: lg.bursts, chain: lg.chainBest, takedown: lg.takedown,
      pts: { dist: lg.pD, pass: lg.pP, near: lg.pN, smash: lg.pS, dodge: lg.pG, cells: lg.pC, draft: lg.pF } },
  };
  return out;
}

export function frameState(tl, T, w, h, opt = {}) {
  const reduced = !!opt.reduced;
  const L = layoutFor(w, h);
  const ph0 = tl.phaseAt(T);
  const tb = ph0.phase === 'cruise' ? tl.turboAt(T) : null;
  const tv = visualTime(T, ph0, tb, reduced, tl);
  const ph = tl.phaseAt(tv);
  const sim = tl.stateAt(tv);
  // while a tape rewind is in progress the picture replays the last seconds backwards: `sv` is the state shown
  let sv = sim, rew = 0;
  if (ph.phase === 'cruise' && T < sim.hold && sim.rwA > sim.rwB) {
    sv = tl.peek(lerp(sim.rwA, sim.rwB, smooth(1 - (sim.hold - T) / GAME.reviveHold))); rew = 1;
  }
  const tbV = rew ? sv.tb : tb;
  const envW = tl.envWeights(T);
  const pal = blendPalette(envW);
  const mus = tl.musicAt(T);
  const s = {
    t: tv, T, phase: ph.phase, it: ph.it ?? null, ct: ph.ct ?? null, reduced, pal, layout: L,
    steer: sv.steer, thr: sv.thr,
  };

  // ── baseline: hero composition ──
  let camX = 0, camY = CHASE_Y, fovK = 1, yaw = 0, roll = 0, pitch = 0;
  const carZ0 = L.carZ, zs = -carZ0 / 8.6;   // zs: distance-relative scale for fore/aft car moves
  const car = { visible: true, x: 0, z: carZ0, yaw: 0, roll: 0, pitch: 0, bob: 0, tail: 0.85, glow: 1, exhaust: 0.1, flame: 0, flameHot: 0, streak: 0, lights: 1, wheel: 0 };
  let sunEl = SUN_EL, sunPow = 1, flare = 0, stars = 1, band = tv * 0.055;
  const title = { blur: 0, visible: true, y: 0, z: 0, sx: 1, sy: 1, rx: 0, rotY: 0, shift: 0, road: 0, sweep: -999, sweepI: 0, gather: 0, dim: 1, flash: 0, letters: null };
  const neon = { prog: 1, pow: 1, surge: 0, glass: 0 };
  const aux = { a: 1, wipe: 1 };
  const post = {
    crt: 0, fgA: 1, tracking: 0, trackY: 0.5, noise: 0.045, rgb: 1, flash: 0, shake: [0, 0], vignette: 0.42, bloom: 1, scan: 1,
    glint: { tx: 0, ty: 0, i: 0, size: 1 }, flare: { tx: 0, ty: 0, i: 0 }, speed: 0, ffwd: 0, rewind: 0, warp: 0, tint: [0, 0, 0], danger: 0,
  };
  const ui = { hint: 0, autoOn: tl.autoOn(T), autoP: 0, osd: null, bars: 0, cap: '', controls: 1, start: 0, skip: 0, replay: 0, ready: 1, thr: ph.phase === 'cruise' && sim.run && !sim.over && !sim.paused ? 1 - sv.thr : 0, home: 0, preset: tl.envTarget(T), music: mus.on };
  let gridBright = 1, mountBright = 1, trailI = 1, pulse = 0, game = null, trafficI = 1;
  let cine = null, fovAbs = null, shiftK = 1, roadOv = null;       // the opening's shots: what is in them, their lens, their road
  let scenery = ph.phase === 'ign' || ph.phase === 'ff' ? 1 : ph.phase === 'rewind' ? 0.5 : ph.phase === 'home' ? 1 : 0;

  // idle micro-motion (also underlies cruise)
  camX += Math.sin(tv * 0.13) * 0.18; yaw += Math.sin(tv * 0.09 + 1) * 0.004;
  title.shift = Math.sin(tv * 0.35) * 0.012;

  // ── load hook (page open) ──
  if (T < 1.9) {
    post.tracking = Math.max(post.tracking, (1 - smooth(T / 0.45)) * 1.0);
    post.trackY = 0.15 + T * 1.6;
    post.noise = Math.max(post.noise, 0.4 * (1 - smooth(T / 0.5)));
    if (T > 0.04 && T < 1.8) ui.osd = 'PLAY';
  }

  if (ph.phase === 'idle' || ph.phase === 'home') {
    ui.start = 1; ui.controls = 0; ui.replay = 0; ui.skip = 0; ui.ready = 0;
    if (ph.phase === 'home') {            // back from a run: the tape stops, static, then the title screen
      const u = ph.ht;
      ui.home = 1; ui.start = smooth(lin(u, 0.35, 0.7));
      post.tracking = Math.max(post.tracking, 1 - smooth(u / 0.5)); post.trackY = 0.2 + u * 1.4;
      post.noise = Math.max(post.noise, 0.45 * (1 - smooth(u / 0.6))); post.fgA = smooth(lin(u, 0.15, 0.6));
      if (u < 1.4) ui.osd = 'STOP';
    }
    // the neon sign is on: it stutters alight as the tape starts (and again when the home screen comes back), then burns steadily,
    // wavering a little, with a short flicker now and then
    { const u = ph.phase === 'home' ? ph.ht - 0.35 : T - 0.25, wv = Math.floor(tv / 7.3), fu = tv - wv * 7.3 - 2 - hash1(wv * 19 + 5) * 4;
      let pw = 0.95 + 0.04 * Math.sin(tv * 1.7) + 0.025 * vnoise(tv * 9, 41);
      if (reduced) pw = 0.95 * smooth(u / 0.6);
      else {
        if (u < 1.1) pw *= u <= 0 ? 0 : hash1(Math.floor(u * 26) * 13 + 7) < 0.25 + 0.75 * (u / 1.1) ** 2 ? 1 : 0.1;
        else if (fu > 0 && fu < 0.16 && hash1(Math.floor(fu * 40) + wv * 3) < 0.5) pw *= 0.35;
        if (u > 0 && u < 1.6) neon.surge = 0.5 * Math.exp(-Math.max(0, u - 1.1) / 0.2) * (u < 1.1 ? u / 1.1 : 1);
      }
      neon.glass = 1; neon.pow = pw; neon.prog = 1; }
    car.visible = false;
    // periodic idle glint every 6 s
    const k = (tv % 6) / 6;
    if (k < 0.12) { title.sweep = lerp(-150, 1000, k / 0.12); title.sweepI = 0.8 * Math.sin(Math.PI * k / 0.12); }
    aux.a = 0.75;
  }

  if (ph.phase === 'ign' || ph.phase === 'ff') {
    // ── the opening (js/cinema.js): five shots, then the title lands and the lens becomes the game's ──
    const ff = ph.phase === 'ff';
    const it = ff ? IGNITION - 0.001 : ph.it, SL = IGN.slam;       // (SKIP INTRO goes straight to its last frame)
    ui.start = 0; ui.replay = 0; ui.skip = ff ? 0 : 1; ui.ready = 0;
    trafficI = 0; neon.glass = 0;
    // CRT aperture + tape noise as the tape starts
    post.crt = it < IGN.crtExpand[0] ? 1 : 1 - easeInOutCubic(lin(it, IGN.crtExpand[0], IGN.crtExpand[1]));
    if (reduced) post.crt *= 0.6;
    post.tracking = Math.max(post.tracking, it < IGN.vhsNoise[1] ? 1 - smooth(lin(it, 0.25, IGN.vhsNoise[1])) : 0);
    post.trackY = 0.85 - it * 1.3;
    post.noise = Math.max(post.noise, 0.5 * (1 - smooth(lin(it, 0.1, 0.7))));
    if (it < IGN.osdPlay[1]) ui.osd = 'PLAY';
    const cu = cinemaUI(it); ui.bars = cu.bars; ui.cap = cu.cap;
    ui.controls = smooth(lin(it, IGN.controls[0], IGN.controls[1]));
    if (it < CINE.title) {
      const sh = cinemaShot(it, T, L.aspect, reduced);
      cine = sh; camX = sh.cam.x; camY = sh.cam.y; pitch = sh.cam.pitch; yaw = sh.cam.yaw; roll = sh.cam.roll; fovAbs = sh.cam.fov; shiftK = 0; roadOv = sh.road;
      Object.assign(car, sh.car);
      if (sh.sunEl !== null) sunEl = sh.sunEl;
      sunPow = sh.sunPow; stars = sh.stars;
      title.visible = false; neon.pow = 0; neon.prog = 0; aux.a = 0;
      const f = sh.fx;
      post.flash = f.flash; post.shake = f.shake; post.rgb = f.rgb; post.speed = f.speed; post.vignette = f.vignette; post.bloom = f.bloom;
      for (let k = 0; k < 3; k++) post.tint[k] += f.tint[k];
    } else {
      // The title glides in: the white of the searchlight dissolves into the wide shot, and the title comes out of the distance
      // on one long ease, tilting upright and brightening as it settles, with no jolt. The lens eases out and cranes up to the
      // game's own position while it does. The car lifts off and the cruiser closes on its bumper.
      const u = it - SL, G = IGN.glide, e = 1 - (1 - sat(u / G)) ** 4, eS = smoother(sat(u / (G + 0.6)));
      const tilt = reduced ? 0 : 1 - smoother(sat(u / 1.5));          // the lens comes down from the light in the sky (the last shot ended looking up into the searchlight) to the road
      camX = 0.1 * Math.sin(u * 0.9) * Math.exp(-u / 3); camY = CHASE_Y - 0.55 * (1 - eS); roll = 0; yaw = -camX * 0.02; pitch = 0.03 * (1 - eS) + 0.2 * tilt;
      fovK = lerp(0.9, 1.0, eS);
      post.fgA = smooth(u / 0.55);
      if (reduced) { title.sweep = lerp(-160, 1040, easeInOutCubic(lin(u, 0.2, 1.2))); title.sweepI = 0.6 * Math.sin(Math.PI * lin(u, 0.2, 1.2)); }
      else {
        title.z = -5200 * (1 - e); title.rx = 0.34 * (1 - e); title.y = -34 * (1 - e);
        title.dim = lerp(0.55, 1, smooth(u / (G * 0.7)));
        title.blur = u < G ? 1 : 0;
        const gk = lin(it, IGN.glint[0], IGN.glint[1]), gOn = it >= IGN.glint[0] && it < IGN.glint[1];
        title.sweep = lerp(-160, 1040, easeInOutCubic(gk)); title.sweepI = gOn ? 1.4 * Math.sin(Math.PI * gk) : 0;
        post.glint = { tx: lerp(40, 820, easeInOutCubic(gk)), ty: 102, i: gOn ? Math.sin(Math.PI * gk) ** 0.7 : 0, size: 1.2 };
        post.flare = { tx: 430, ty: 60, i: gOn ? 0.5 * Math.sin(Math.PI * gk) : 0 };
        post.flash = 0.85 * Math.exp(-u / 0.42);                      // out of the white
        post.rgb = 1 + 1.6 * Math.exp(-u / 0.45);
        flare = 0.45 * Math.exp(-u / 0.6);
        sunPow *= 1 + 0.25 * Math.exp(-u / 0.5);
        post.bloom = 1 + 0.6 * Math.exp(-u / 0.45);
        pulse = Math.exp(-u / 0.25);
      }
      const lift = Math.exp(-u / 1.2);                             // the car comes off the throttle
      car.z = carZ0; car.x = 0; car.yaw = 0;
      car.flame = 0.9 * lift; car.flameHot = 0.5 * lift; car.exhaust = 0.3 + 0.7 * lift; car.tail = 0.85 + 0.9 * (1 - lift) * (1 - smooth(lin(it, 24.5, 26))); car.streak = 3.5 * lift; car.glow = 1 + 0.8 * Math.exp(-u / 0.6);
      post.speed = 0.14 * lift;
      cine = cinemaTail(it, T, car.z);
      // neon write-on, then the plate
      neon.prog = it < IGN.neonWrite[0] ? 0 : sat(lin(it, IGN.neonWrite[0], IGN.neonWrite[1]));
      neon.prog = neon.prog - Math.sin(neon.prog * Math.PI * 2) * 0.03;
      neon.pow = reduced ? smooth(lin(it, SL + 0.2, SL + 1.4)) : neonPower(it);
      aux.a = smooth(lin(it, IGN.aux[0], IGN.aux[1]));
      aux.wipe = easeOutCubic(lin(it, IGN.aux[0], IGN.aux[1] - 0.2));
    }
    if (ff) {
      const u = ph.u;
      post.ffwd = 1 - smooth(lin(u, 0.25, 0.4));
      post.crt = 0; post.tracking = Math.max(post.tracking, 0.5 * (1 - u / 0.4)); post.flash = 0; post.shake = [0, 0];
      car.flame = 0.6; car.streak = 2.5; ui.bars = 0; ui.cap = '';
      ui.osd = 'FF';
    }
  }

  if (ph.phase === 'rewind') {
    const u = ph.u, k = u / 0.6;
    post.rewind = 1 - smooth(lin(u, 0.45, 0.6));
    // the title already left when cruising started, so the rewind runs on an empty sky
    title.visible = false; neon.pow = 0; aux.a = 0;
    ui.osd = 'REW'; ui.replay = 0; ui.controls = 1 - smooth(k * 2); ui.skip = 1;
    car.z = lerp(carZ0, 9, easeInCubic(k)); car.tail = 0.5; car.flame = 0;
    sunEl = lerp(SUN_EL, -0.13, easeInCubic(k));
    post.tracking = 0.6; post.trackY = 1 - k * 2;
  }

  if (ph.phase === 'cruise') {
    const ct = ph.ct;
    ui.skip = 0; ui.replay = 0; ui.start = 0;
    ui.ready = tl.turboReady(T);
    ui.hint = sim.over ? 0 : smooth(lin(ct, 1.5, 2.0)) * (1 - smooth(lin(ct, 7.0, 7.6)));   // every run: the controls come up as soon as the title has gone (it is off the screen 1.35 s in) and stay five seconds
    if (ph.seg.skip !== null && ct < 0.8) ui.osd = 'FF';
    // lanes: the car tracks the lane spring; the drift is body yaw around a pivot near the front axle (the tail
    // swings out, then a small counter-steer), plus roll with the lateral speed. The camera follows on its own spring.
    const gv = sv.g, brk = 1 - sv.thr, spd = sat((Math.abs(sv.vel) - 45) / 70);
    car.yaw = sv.yaw * (reduced ? 0.4 : 1);
    car.x = sv.x + LANE_FEEL.pivot * Math.sin(car.yaw);
    car.roll = reduced ? 0 : (sv.xv / ROAD.lane) * 0.03;
    const camF = lerp(1.4, 1.0, L.k);   // narrow screens follow the car more closely so the outer lanes stay in frame
    camX += sv.camX * camF;
    yaw += -(sv.camX / ROAD.lane) * 0.025;
    roll += reduced ? 0 : (sv.camX / ROAD.lane) * 0.018 + (sv.xv / ROAD.lane) * 0.003;
    // the police on our tail (the opening of a run, after a stumble, while they line up to ram): the camera lifts and
    // drops back, so the pursuit car is in the picture between us and the lens. It follows the pursuit car's distance.
    const polK = gv.free ? 0 : smooth(lin(-gv.polZ, GAME.polFar - 3, GAME.polClose + 2.5)) * smooth(lin(gv.gt, 0, 0.45));
    const launch = gv.free || gv.gt >= GAME.introT ? 0 : smooth(lin(gv.gt, GAME.introHold, GAME.introHold + 0.2)) * (1 - smooth(lin(gv.gt, 1.7, GAME.introT)));
    car.z = carZ0 * (1 + 0.5 * polK) + brk * 0.9 * zs;
    camY += 1.1 * polK; pitch -= 0.07 * polK; fovK *= 1 + 0.03 * polK;
    car.pitch = brk * 0.03 - 0.035 * launch;                 // the nose dips on the brake, the tail squats at the launch
    car.flame = 0.3 * (1 - brk) + 1.3 * launch; car.flameHot = 0.6 * launch; car.exhaust = 0.3 + 0.45 * (1 - brk) + 0.3 * launch; car.tail = 0.85 + 1.3 * brk;
    if (gv.polM === P_HOOK && !reduced) { const u = gv.gt - gv.polT; car.yaw += 0.1 * Math.sin(u * 15) * Math.exp(-u * 1.6); }   // hooked by the rear wheel: the tail snakes
    car.streak = Math.max(0, Math.abs(sv.vel) - 60) * 0.05;
    if (!reduced) car.bob = vnoise(tv * 13, 9) * 0.006 * (1 + spd);
    title.rotY = -sv.steer * 0.12;
    title.shift += sv.steer * 0.02;
    // title exit: neon flickers out, plate wipes shut, chrome pulls in, then recedes to the horizon
    const X = TITLE_EXIT;
    const nk = lin(ct, X.neon[0], X.neon[1]);
    if (reduced) neon.pow = 1 - smooth(nk);
    else {
      neon.pow = 1 - smooth(lin(nk, 0.55, 1));
      if (nk > 0 && nk < 0.55 && hash1(Math.floor(ct * 30) * 17 + 3) < 0.35) neon.pow *= 0.4;
      if (nk > 0 && nk < 0.2) neon.surge = 0.6 * Math.sin(Math.PI * nk / 0.2);
    }
    const pk = lin(ct, X.plate[0], X.plate[1]);
    aux.wipe = 1 - easeInCubic(pk); aux.a = 1 - smooth(lin(pk, 0.5, 1));
    const ck = lin(ct, X.chrome[0], X.chrome[1]);
    if (ck >= 1) { title.visible = false; neon.pow = 0; aux.a = 0; }
    else if (ck > 0) {
      if (reduced) post.fgA = 1 - smooth(ck);
      else {
        const pull = ck < 0.2 ? Math.sin(Math.PI * ck / 0.2) : 0;   // anticipation toward the camera
        const e = easeInCubic(lin(ck, 0.12, 1));
        title.z = 110 * pull - 9800 * e;
        title.rx = -0.3 * e; title.y = 26 * e;
        title.dim = 1 - 0.45 * e; title.blur = e > 0 ? 1 : 0;
        post.fgA = 1 - smooth(lin(ck, 0.62, 1));
      }
    }
    const titleGone = ck >= 1;
    // speed feel: a touch of colour split and radial blur as the speed climbs; the brake pulls the view in
    fovK *= 1 - 0.045 * brk;
    trailI = 1 + 0.3 * spd;
    post.rgb = 1 + 0.3 * spd;
    post.speed = 0.14 * spd;
    if (!reduced) post.shake = [vnoise(tv * 9, 3) * 0.001 * spd, vnoise(tv * 11, 5) * 0.0013 * spd];
    // music-locked micro-motion: glint on the crash at bars 0/8/16 of the form
    const bar = Math.floor(ct / BAR), bt = ct - bar * BAR, b32 = ((bar % 32) + 32) % 32;
    if (!titleGone && (b32 === 0 || b32 === 8 || b32 === 16) && bt < 0.7) {
      const p = bt / 0.7;
      title.sweep = lerp(-160, 1040, easeInOutCubic(p)); title.sweepI = 1.1 * Math.sin(Math.PI * p);
      post.glint = { tx: lerp(40, 820, easeInOutCubic(p)), ty: 102, i: 0.75 * Math.sin(Math.PI * p), size: 0.85 };
    }
    // rare tracking glitch (seeded schedule)
    const win = Math.floor(ct / 23), gs = win * 23 + 6 + hash1(win * 7 + 1) * 12, gu = ct - gs;
    if (!reduced && gu > 0 && gu < 0.32 && ct > 2) {
      post.tracking = Math.max(post.tracking, 0.32 * Math.sin(Math.PI * gu / 0.32)); post.trackY = 0.2 + hash1(win * 13) * 0.6;
    }
    // neon micro flicker
    const nf = Math.floor(ct / 1.7);
    if (!reduced && hash1(nf * 31 + 4) < 0.07 && (ct % 1.7) < 0.09) neon.pow *= 0.45;
    // turbo
    if (tbV) {
      const tb = tbV;   // (the burst being shown: a past one while a rewind replays it)
      if (tb.a < tb.antic) {
        const k = smooth(tb.a / tb.antic);
        camY += 0.16 * k; fovK *= 1 - 0.09 * k; sunPow *= 1 - 0.28 * k; title.dim *= 1 - 0.3 * k;
        neon.pow *= 1 - 0.4 * k + 0.25 * k * Math.sin(tb.a * 60);
        post.vignette += 0.25 * k; post.warp = k;
        gridBright *= 1 - 0.25 * k;
        title.gather = k * 0.6;
        car.z += 0.4 * k * zs; car.flame = 0.15 * (Math.sin(tb.a * 47) > 0 ? 1 : 0); car.glow = 1 + 0.6 * k;
      } else {
        const u = tb.u;
        const e = u < TURBO.sustain ? easeOutExpo(u / 0.22) : 1 - easeInOutCubic((u - TURBO.sustain) / TURBO.recover);
        const ee = clamp(e, 0, 1);
        fovK *= 1 + (reduced ? 0.05 : 0.3) * ee;
        sunPow *= 1 + 1.1 * ee; flare = Math.max(flare, ee * 0.8 * Math.exp(-u / 1.5));
        neon.surge = 1.3 * Math.exp(-u / 0.55);
        if (!titleGone) {
          title.sweep = lerp(-160, 1040, easeInOutCubic(lin(u, 0, 0.6))); title.sweepI = u < 0.6 ? 1.8 * Math.sin(Math.PI * u / 0.6) : 0;
          title.flash = reduced ? 0 : 0.3 * Math.exp(-u / 0.05);
        }
        post.flash = (reduced ? 0.04 : 0.14) * Math.exp(-u / 0.06);
        post.rgb = Math.max(post.rgb, 1 + 3.2 * Math.exp(-u / 0.25));
        post.speed = Math.max(post.speed, ee);
        post.bloom = 1 + 0.6 * ee;
        if (!titleGone) {
          post.glint = u < 0.6 ? { tx: lerp(40, 820, easeInOutCubic(u / 0.6)), ty: 102, i: Math.sin(Math.PI * u / 0.6), size: 1.1 } : post.glint;
          post.flare = { tx: 430, ty: 60, i: Math.exp(-u / 0.3) * 0.9 };
        }
        if (!reduced && u < 0.5) post.shake = [ring(u, 50, 0.2) * 0.007, ring(u, 41, 0.22) * 0.009];
        pulse = Math.max(pulse, Math.exp(-u / 0.25));
        gridBright *= 1 + 0.4 * ee;
        trailI *= 1 + 0.8 * ee;
        band = tv * 0.055 + 0.4 * Math.min(u, TURBO.sustain);
        car.z -= 1.9 * ee * zs; car.flame = Math.max(car.flame, 1.7 * ee); car.flameHot = ee; car.exhaust = 1;
        car.glow = 1 + 1.2 * ee; car.tail = 1.3; car.streak = Math.max(car.streak, 9 * ee);
        car.pitch -= 0.02 * ee * Math.exp(-u / 0.4);
      }
    }
    game = gameFrame(tl, T, sim, sv, rew, car, post, ui, reduced);
    // a nitro burst under way: how much of it is left (1 → 0), for the boost display
    { const len = TURBO.sustain + TURBO.recover; ui.g.boost = tbV && tbV.a >= tbV.antic && tbV.u < len && !sim.over ? 1 - tbV.u / len : 0; }
    if (game.fx) {
      const f = game.fx, m = reduced ? 0.3 : 1;                     // (reduced motion: a third of the shake; the flash and the hold stay)
      fovK *= 1 + f.fov; post.shake = [post.shake[0] + f.kx * m, post.shake[1] + f.ky * m];
      // trauma → shake: three bands of noise on the lens shift, the camera's place and its roll, with the square of the trauma
      const tr = Math.min(1, f.tr), q = tr * tr * m;
      if (q > 0.0004) {
        const nx = vnoise(T * 33, 71) * 0.7 + vnoise(T * 61, 72) * 0.3, ny = vnoise(T * 37, 73) * 0.7 + vnoise(T * 67, 74) * 0.3, nr = vnoise(T * 27, 75);
        post.shake[0] += nx * 0.2 * q; post.shake[1] += ny * 0.22 * q;
        camX += vnoise(T * 29, 76) * 0.8 * q; camY += vnoise(T * 31, 77) * 0.45 * q; roll += nr * 0.1 * q;
      }
      roll += f.roll * m;
      ui.jolt = [post.shake[0], post.shake[1]];                     // the HUD takes the knock too
      if (reduced) post.flash = Math.min(post.flash, 0.08);          // (reduced motion: no bright flashes either)
    }
    game.speedK = sat((Math.abs(sv.vel) - 120) / 110);              // (for the speed streaks)
    if (tbV && tbV.a >= tbV.antic) game.shock = tbV.u;                           // a nitro burst: the shockwave
    scenery = 1; trafficI = 0;
  }

  // drum-locked pulse (grid brightness) while music plays
  if (mus.on && (ph.phase === 'cruise' || ph.phase === 'ign')) {
    const dp = ph.phase === 'ign' ? drumPulse('ign', ph.it) : drumPulse('cruise', ph.ct);
    pulse = Math.max(pulse, Math.exp(-dp.kick / 0.11) * 0.5, Math.exp(-dp.snare / 0.16) * 0.3);
  }
  if (!mus.on && ph.phase === 'cruise') ui.osd = mus.since < 2.5 ? 'MUSIC OFF' : ui.osd;
  // environment change OSD
  const last = tl.lastEnvChange(T);
  if (last && T - last.t < 2.2) ui.osd = `${last.auto ? 'AUTO ' : ''}CH ${last.preset + 1}  ${PRESETS[last.preset]}`;
  if (ph.phase === 'cruise') ui.autoP = tl.autoProgress(T);
  if (reduced && ph.phase !== 'cruise') { post.tracking *= 0.2; post.flash *= 0.2; post.noise = Math.min(post.noise, 0.06); }   // (calmer intro; the hits in a run keep their full force)

  // ── the road's shape: the camera rides it and looks along the road ahead; the car sits on it and leans in the bends ──
  let roadS = 0, roadOn = 0, latG = 0;
  if (ph.phase === 'cruise' && sim.run > 0 && !reduced) {
    const stepping = !rew && !sim.over && T >= sim.hold && !sim.paused;
    roadOn = 1; roadS = sv.g.gd - (stepping ? (1 - sim.gf) * DT * sv.vel : 0) + car.z;
  }
  setRoad(roadS, roadOn);
  if (roadOn) {
    const sc = roadS - car.z, look = 30;
    yaw -= Math.atan((roadX(roadS + look) - roadX(roadS)) / look); pitch += Math.atan((roadY(roadS + look) - roadY(roadS)) / look);
    latG = roadK(sc) * sv.vel * sv.vel;                              // the sideways load in the bend (units/s²; + = the road turns right)
    roll -= clamp(latG * 0.0009, -0.03, 0.03);                       // the camera leans into it a little
    const [bx, by] = bendAt(-car.z);
    car.bx = bx; car.by = by; car.yaw -= Math.atan(roadDX(sc)); car.slope = Math.atan(roadDY(sc));
    car.roll += clamp(latG * 0.0022, -0.05, 0.05);                   // the body leans out of it
  }
  const vfov = fovAbs ?? L.vfov * fovK;
  s.cam = { x: camX, y: camY, pitch, yaw, roll, fov: clamp(vfov, 8, 100), shift: L.shift * shiftK + post.shake[1], shiftX: post.shake[0] };
  s.cine = cine;
  s.sun = { el: sunEl, r: L.sunR, pow: sunPow, band, flare, squash: 0 };
  s.trafficI = trafficI; s.game = game || { on: 0 }; s.envW = envW; s.scenery = scenery; s.stars = stars; s.gridBright = gridBright; s.mountBright = mountBright; s.trailI = trailI; s.pulse = pulse;
  const vel = roadOv ? roadOv.vel : sv.vel * (rew ? -2.4 : 1) * (reduced ? 0.6 : 1);
  const pos = roadOv ? roadOv.pos : sv.pos * (reduced ? 0.6 : 1);
  s.road = {
    vel, pos, gridPhase: ((pos % ROAD.lane) + ROAD.lane) % ROAD.lane, palmPhase: ((pos % 6720) + 6720) % 6720, trailPhase: ((pos % 896) + 896) % 896,
    trailLen: 0.25 + Math.abs(vel) * 0.05,
  };
  title.road = (pos / 26) % 1;
  car.wheel = pos / 0.34;
  s.car = car;
  s.title = title; s.neon = neon; s.aux = aux; s.post = post; s.ui = ui;
  return s;
}
