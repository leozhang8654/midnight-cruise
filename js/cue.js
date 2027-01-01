// ─────────────────────────────────────────────────────────────────────────────
// MIDNIGHT CRUISE — 1986 · THE CUE SHEET
// One file, read by picture (main thread), sound (AudioWorklet) and the offline
// renderer (Node). Every timecode and every note lives here.
// ─────────────────────────────────────────────────────────────────────────────

export const SR = 48000;
export const BPM = 120;
export const BEAT = 60 / BPM;            // 0.5 s
export const BAR = BEAT * 4;             // 2.0 s
export const TICK = BEAT / 8;            // 32nd note = 0.0625 s = 3000 samples
export const TPB = 32;                   // ticks per bar
export const IGNITION = 26.0;            // exact length of the authored opening: thirteen bars
export const SKIP_FF = 0.4;              // fast-forward transition after SKIP INTRO
export const REWIND = 0.6;               // rewind transition before a replayed ignition
export const SEED = 1986;

// The opening is a short film: the PHANTOM is run down the beltway by the police. Six shots, cut on the bar lines
// (seconds from START DRIVE). Picture and sound both read these.
export const CINE = { road: 0, track: 4, air: 8, bumper: 12, front: 16, title: 20 };
// the moments inside the shots that picture and sound share
export const CINE_AT = { hero: 2.25, cop1: 3.2, cop2: 3.5, wipe: 5.7, lock: 10.1, swerve: [12.75, 14.25, 15.25], flare: 19.5 };
// Opening timecodes (seconds from START DRIVE).
export const IGN = {
  vhsNoise: [0.0, 0.62],
  osdPlay: [0.0, 1.75],
  step15: [0.0, 0.5],          // tape hesitation: picture steps at 15 fps
  crtHold: [0.0, 0.5],
  crtExpand: [0.5, 1.0],
  breath: [19.5, 20.0],
  slam: 20.0,                  // the cut to the title shot, on the downbeat
  glide: 1.9,                  // … and the title takes this long to come in from the distance
  hitStop: [20.0, 20.0],       // (no hit-stop: the title glides in)
  glint: [21.5, 22.2],
  neonWrite: [21.375, 22.25],
  neonFlicker: [22.25, 22.625],
  aux: [22.7, 23.7],
  controls: [24.0, 24.8],
  hold: [24.8, 26.0],
};
// What is heard under the music in each shot: the engine (level, revs 0..1), the sirens (level, wail rate) and the helicopter.
export function cineMix(it) {
  const C = CINE, A = CINE_AT, bell = (t, w) => Math.exp(-((it - t) / w) * ((it - t) / w));
  if (it < C.track) return { eng: 0, rev: 0, siren: 0.05 * bell(A.cop1 + 0.15, 0.45) + 0.012 * Math.min(1, Math.max(0, (it - 2.6) / 0.6)), rate: 3.1, heli: 0 };
  if (it < C.air) { const u = (it - C.track) / 4; return { eng: 1, rev: 0.35 + 0.5 * ((u * 2) % 1), siren: 0.012, rate: 0.62, heli: 0 }; }
  if (it < C.bumper) return { eng: 0.3, rev: 0.6, siren: 0.007, rate: 0.62, heli: 1 };
  if (it < C.front) { const u = (it - C.bumper) / 4; return { eng: 1.25, rev: 0.55 + 0.4 * ((u * 2.67) % 1), siren: 0.03, rate: 3.1, heli: 0.25 }; }
  if (it < C.title) return { eng: 0.7, rev: 0.8, siren: 0.02, rate: 3.1, heli: 0.7 + 0.5 * Math.min(1, Math.max(0, (it - 19) / 1)) };
  const k = Math.min(1, Math.max(0, (it - C.title) / 4.5));
  return { eng: 0.9 - 0.45 * k, rev: 0.7 * (1 - k), siren: 0.02 + 0.014 * k, rate: 3.1, heli: 0.6 * (1 - Math.min(1, (it - C.title) / 3)) };
}

// Nitro (the TURBO button): a short wind-up to the next half-beat, a sustained boost, then recovery.
// `cooldown` is the full length of one burst; a new one needs a full charge (see GAME).
export const TURBO = { minAntic: 0.2, grid: BEAT / 2, sustain: 4.0, recover: 1.6, cooldown: 6.2 };
export const ENV_XFADE = 1.6;
// Automatic environment change while cruising: whichever comes first (scene seconds / road units).
export const AUTO_ENV = { time: 40, dist: 5200 };
// ── The game: a police chase down the highway into the city (all values in road units and seconds) ──
// Same-direction traffic shares ONE speed, so formations never close up and a row that was passable when it was
// generated stays passable. The car always drives flat out: there is no brake.
export const GAME = {
  mph: 2.4,                                      // speedometer: road units per second → MPH
  // Traffic keeps pace with the road: it drives at trafficK of your cruising speed (64 MPH in gear 1, 124 in gear 6), and
  // each lane has its own speed — the left lane laneDv faster than the middle, the right lane laneDv slower — so cars
  // overtake each other all the time. A vehicle starts behind or ahead of its row by what its lane will gain or lose, and the
  // lanes' speed difference follows how fast you are closing, so every row is lined up when you reach it — on the brake,
  // at cruising speed or in a nitro burst alike.
  trafficK: 0.46, laneDv: 3, trafficEase: 2,
  breathe: 1.5,                                  // … give or take: each car, van and truck eases this far ahead of and behind its place, in its own time
  gears: [58, 67, 77, 88, 100, 112],             // the speed at which each gear engages: the car accelerates steadily from one to the next
  gearAt: [0, 600, 1500, 2800, 4400, 6400],    // run distance at which each gear engages
  creep: [300, 117, 0.15],                       // in top gear it keeps gaining: +1 u/s per 300 units up to +117 (550 MPH), and from there on, without end, +0.15 u/s every second (7 MPH a level)
  accel: 34, launch: 80, brake: 64, nitroAccel: 170,   // the car has weight: it gains at most `accel` u/s² (more off the line, far more in a nitro burst) and, when a hit slows it, sheds at most `brake` u/s²
  nitroShed: 400,                                // … and what a nitro burst added is shed at most this fast as the burst dies away (u/s²; more in proportion past 550 MPH: js/timeline.js)
  coast: 0.55,                                   // off the throttle (paused, or pulling away after a rewind) the car is at 55 % of its speed
  // nitro: charged by the energy cells you pick up. nitroCells of them fill one charge (more as the threat level rises, see nitroLv); up
  // to nitroMax charges are kept; a run starts with nitroStart of a charge; it does not charge while a burst is burning. One burst is
  // ×2 speed for 5.6 s and smashes traffic. (nitroFree: free cruise has no cells, a charge comes back after this many seconds)
  // nitroRescue: a driver the road is being eased for (the supply part of the easing, see js/game.js) who is on the last life with
  // no charge to shake the pursuit car off needs only this share of the cells for the next charge (at the full easing; in
  // between at less of it; never without it).
  nitroBoost: 1.0,  nitroTail: 0.55, nitroGrace: 1.0, nitroMax: 3, nitroCells: 50, nitroStart: 0.3, nitroFree: 7, nitroRescue: 0.1,
  aheadT: 6.6, fairAhead: 6.8,                   // traffic is laid out 6.6 s of closing ahead (at least `ahead`); the police and the traffic plan on all of it
  ahead: 340, firstRow: 175, despawn: 30,        // spawn distance ahead of the car, first row of a run (reached about 6 s in), cull distance behind
  rowGap: [1.1, 0.85],                            // seconds between rows at the closing speed (first gear → top gear). A little more room than before: the traffic now moves about in it
  dens: [0.015, 0.2, 0.15],                           // … and the rows close up as the threat level rises: −1.5 % per level, at most −20 % (0.68 s in top gear:
                                                  //   the closest rows have ever been and stayed passable; −30 % lost a run in 120). Past lvCap: up to dens[2] closer again (see lvOver)
  nearT: 0.32, draftT: 0.9,                      // close-call and slipstream windows, in seconds of closing time
  taxiAt: 1.8,                                   // the longest a planned lane change starts ahead of you (level 0; see sigBlink, sigMove): in place 0.5 s ahead of you
  introT: 2.8, introHold: 1.1, introClose: 1.7, introV: 16,   // every run opens with the police on your bumper, then you floor it
  swipeInv: 0.5, swipeKick: 9, reviveInv: 2.0,
  // police. Stars: 1 = a pursuit car behind you (always), 2 = roadblocks and the grappler, 3 = the helicopter's searchlight and fire.
  // You have two lives. Any hit (driving into a vehicle, a sideswipe, the grappler, the helicopter) takes one: the pursuit car
  // closes in and stays on your tail until you fire a nitro canister, which shakes it off and gives the life back. A hit while
  // it is on your tail ends the run. hitInv: seconds nothing can touch you after ploughing through a vehicle on the first life.
  // (ram… = the grappler run: warning, lunge speed, drop-back speed, how long a hook slows us; dr… = the helicopter lock and strike)
  // Wanted level. Stars come slowly: two after star2At of road, three after star3At, counted from the last time the heat was
  // cleared; a hit adds half a star (so does ramming a cruiser in a nitro burst). The third nitro burst clears the heat: back to
  // one star, and the road count starts again. Heat from hits cools by a star every heatDecay s once heatHold s pass quietly.
  // Five stars now: 1 = the pursuit car · 2 = roadblocks, weaving cruisers, the grappler · 3 = the helicopter · 4 = an interceptor on
  // your flank, cruisers that cut you off, twin searchlights · 5 = all of it, two attacks at a time, the walking barrage.
  // starAt: road since the heat was last cleared at which each star arrives. The third nitro burst clears clearDrop stars.
  starAt: [0, 1000, 2400, 4400, 7000], nitroClear: 3, clearDrop: 2,
  // The threat level rises by one every lvEvery seconds of a run and never comes down. With it: the stars have a floor (from level
  // starFloorLv[1] never fewer than two, then three, then four); the police attack sooner (intervals ÷ (1 + cadence × level), level counted
  // up to lvCap); a driver is given less time to see anything coming (react: seconds at level 0, the least it ever gets, lost per level);
  // more of the traffic comes in pairs and convoys; a nitro charge takes a few more cells (× (1 + nitroLv × level), at most × nitroLvMax)
  // Nothing stops at a top level. lvCap is where the climb as first designed ends (and the highest level a run can be started at):
  // by then every number below has reached its "limit". Past it the game goes on getting harder with every level, for as long as the
  // run lasts: what can grow without end does (the police's cadence, the helicopter's attacks, the bursts a lost life takes, the road
  // speed, the score), and what has a floor a driver could not get under (the time to see something coming, the room between rows,
  // how sudden a lane change is) goes on from its limit towards the fourth number of its list (the room: dens[2]), ever closer and
  // never there: by x / (x + lvOver) of the way, x levels past lvCap (see `over` in js/game.js).
  lvEvery: 20, lvCap: 20, lvOver: 12, starFloorLv: [0, 4, 8, 14], cadence: 0.1, react: [0.72, 0.28, 0.034, 0.1], nitroLv: 0.1, nitroLvMax: 1.5,
  // … and the higher the level, the faster the score: everything a multiplier applies to counts lvBonus more for every level
  lvBonus: 0.05,
  // The nitro stays plentiful all the way up (a charge never takes more than nitroLvMax times the cells of the first one). What
  // gets scarce instead is what it used to bring with it: from level healLv[0] a burst gives the lost life back only when one
  // other burst has been fired since the last time it did (every second burst), from healLv[1] two others (every third); and
  // from level coolLv the bursts no longer cool the heat. (Past the list it goes on: one burst more for every healMore levels.)
  healLv: [15, 30], healMore: 20, coolLv: 15,
  // The traffic is alive, and more so with every level.
  // sway: every car, van and taxi wanders across its lane: [lanes at level 0, more per level, at most] (a truck a third of that)
  // sigBlink, sigMove: a lane change is signalled, then steered: [seconds at level 0, the least, lost per level] — so they get more sudden
  // flow: seconds between lane changes somewhere in the traffic ahead (drift): [at level 0, the least, lost per level]
  // cut: seconds between lane changes aimed at us: a vehicle beside our lane cuts into it, or into the lane we need next. It picks its
  //   moment: no sooner than it has to (cutLead s more than a driver needs: [at level 0, the least, lost per level], so it gets more
  //   sudden) and never so late that it is not across cutLate s before we arrive
  // flowFar: only vehicles we reach within this many seconds drift (and only ones far enough off to be straight again before their chance to cut in)
  // flowClear: none changes lane within this many seconds (of our arrival) of a cruiser that has not picked its lane yet
  // jink: now and then a car, van or taxi swerves hard towards a lane line and straight back, more of them as the level rises. Each one
  //   has, every jinkWin s, a jinkP chance ([at level 0, more per level, at most]) of a swerve of jinkAmp lanes ([…]) lasting jinkDur s ([…, the
  //   least, less per level]). With the wander it never comes within reach of a car in the next lane (0.2 + 0.24 lanes at most)
  jink: { win: 2.0, p: [0.04, 0.03, 0.55], amp: [0.12, 0.012, 0.24], dur: [0.8, 0.45, 0.025] },
  sway: [0.04, 0.011, 0.2], swayRate: 0.03, sigBlink: [0.45, 0.12, 0.022, 0.09], sigMove: [0.85, 0.5, 0.023, 0.42],
  flow: [2.6, 0.45, 0.16, 0.3], cut: [11, 0.3, 1.1, 0.2], flowFar: 5.6, cutLead: [1.6, 0.8, 0.07, 0.65], cutLate: 0.7, flowClear: 0.8,
  // set pieces: for an interceptor's swerve, twin searchlights or a barrage the police have the traffic held back: gapFor[interceptor, twin, barrage]
  // seconds of empty road, asked for gapLead seconds before the unit is due; if no opening has come gapWait seconds after that, the helicopter settles for one lane
  gapFor: [1.7, 1.5, 3.1], gapLead: 3.4, gapWait: 5,
  rest: [1.8, 0.35, 0.11, 0.2], fairSwitch: 0.4, fairPause: 0.2, fairSlack: 2, weaveFree: 2.0, blockRoom: 0.15,   // fairSlack: … and with everything on the road lasting this many twentieths of a second longer, before and after
  // every warning lasts the reaction time plus `warn` (so warnings shorten as the level rises: 1.17 s at level 0, 0.73 s from level 13 to lvCap,
  // 0.64 s at level 32 and on towards 0.55 s, which is still longer than a lane change takes: fairSwitch);
  // the helicopter may hold its fire up to drLate longer, to strike at the moment that leaves the fewest ways out
  warn: 0.45, drLate: [0, 0.25, 0.5, 0.75],
  heatSwipe: 0.5, heatSmash: 0, heatCruiser: 0.5, heatHold: 10, heatDecay: 12,
  stumbleGrace: 1.2, hitInv: 1.0, hitRest: 2.5, polClose: 6.5, polFar: 19, chaseZ: 8.5, chaseX: 2.4, chaseRam: 0.6,   // chaseZ, chaseX: where it sits for the long chase: behind and half a lane to the side, so it does not hide your car;   // chaseRam: grappler runs come this much sooner while it is on your tail
  ramFirst: 4, ramEvery: [5.5, 8.5], ramV: 26, ramBack: 34, ramSlow: 1.0, ramSlowMul: 0.7,   // an attack only starts when a lane beside you stays clear while it lasts (ramClear, drClear) and, for clearAfter s more, that lane or your own is open again
  blockP: [0, 0, 0.18, 0.23, 0.27, 0.31], blockLv: 0.006,   // share of rows that are police units ahead of you, by star; more per threat level
  // a rolling roadblock (two cruisers abreast) brakes when you are blockAt s away; the other kind is one cruiser weaving
  // across two lanes: it holds each lane for weaveHold s and steers across in weaveMove s, and weaveLock s before you
  // reach it, it commits to the lane it is heading for and stays there. At three stars a second cruiser may hold the third lane.
  // stagger: nobody drives exactly abreast: vehicles of one row sit this far ahead of or behind the row's line (police: echelon).
  // shiftP: share of rolling roadblocks (of those with a cruiser in the middle lane), by star, in which that cruiser steers across into
  // the open side lane as you close in, timed like a taxi: the middle lane becomes the way through
  stagger: [3.5, 6.5], echelon: [3, 5], shiftP: [0, 0, 0.5, 0.6, 0.6, 0.6],
  // mirrorP: share of single-cruiser rows, by star, whose cruiser waits in the middle lane and cuts across into YOUR lane as you close in
  mirrorP: [0, 0, 0, 0, 0.55, 0.75], mergeP: [0.04, 0.012, 0.15],   // mergeP: share of rows that are a car merging from a side lane into the middle: at level 0, more per level, at most
  blockAt: 1.3, blockSlow: 9, blockDecel: 14, weaveP: [0, 0, 0.45, 0.4, 0.35, 0.3], weaveHold: 0.45, weaveMove: 1.4, weaveLock: 1.25, weaveSnap: 8, weaveWarn: 3,
  // the helicopter comes and goes: it flies in, settles for heliSettle s, makes heliPasses attacks drEvery s apart, flies off,
  // and is back heliAway s later
  heliPasses: 3, heliSettle: 2.5, heliAway: [10, 16],
  drEvery: 3.5, drStrike: 0.45,
  // its attacks: one lane (from three stars); two lanes at once, the one you are in and the one it expects you to dodge to (from four);
  // the walking barrage, one lane after another across the road, each lit only as its turn comes: you dodge back into its wake (five).
  // heliPat: by star, the shares of [twin, barrage] (the rest are single lanes)
  // (the barrage: walkStrike s on a lane, walkGap s before the next)
  walkStrike: 0.35, walkGap: 0.7, heliPat: [[0, 0], [0, 0], [0, 0], [0, 0], [0.45, 0], [0.35, 0.35]],
  // the interceptor (from four stars): a second, faster cruiser that comes up the hard shoulder, where there is never traffic (icV: closing speed),
  // on the side we are on, and draws level with us. When it sees its moment it signals for the length of a warning and swerves into our lane:
  // from the shoulder into the lane beside it, or, if we are in the middle, straight across that lane (when the traffic leaves a gap) and into us.
  // icPace: the least time it rides level first · icWait: how long it waits on the shoulder for its moment before it drops back ·
  // icMove, icHold: the swerve (one lane; two take 1.7 times as long) and how long it stays · icOut: seconds out of action after we ram it in a nitro burst
  icEvery: [7, 11], icV: 30, icZ0: -46, icZp: -0.4, icShoulder: 1.82, icPace: 0.5, icWait: 6.5, icMove: 0.4, icHold: 0.45, icBack: 34, icOut: 14,
  ptsDist: 1, ptsNear: 150, ptsPass: 25, ptsCell: 10, ptsSmash: 200, ptsDraft: 80, ptsDodge: 300,
  comboNear: 3, comboCap: 40, comboStep: 0.1, starBonus: 0.25,
  // Smash chain: every vehicle rammed in a nitro burst is a link. A link made within chainWin s of the last one is worth chainStep more
  // of the base (ptsSmash) than the one before, up to link chainCap; then the chain is banked. What it was counts too (smashMul by
  // vehicle type: car, van, truck, taxi, cruisers) and so does a police unit knocked off us (takedownMul: the pursuit car, the interceptor).
  // chainTier: the links at which the chain is called out, louder each time.
  chainWin: 2.2, chainCap: 10, chainStep: 0.5, smashMul: [0, 1, 1, 1.5, 1.25, 2, 2], takedownMul: 2.5, chainTier: [3, 5, 8, 12, 16, 20],
  // A nitro burst breaks the police off. The pursuit car cannot follow: a grappler run is called off and it falls polDrop further back
  // while the burst lasts. An interceptor riding level is left behind (it drops away icOutrun times as fast as usual); one that swerves
  // into us, or that we steer into, is thrown off the road (flingV lanes/s sideways, spinning) and is out of action for icOut seconds.
  polDrop: 16, icOutrun: 2.6, flingV: 6.5, flingReach: 0.45,
  // Spare tapes (a tape rewinds the crash): a run starts with tapesStart of them and at most tapesMax are carried. More are found on
  // the road, one at a time: the first after tapeFirst seconds of driving, the next tapeGap seconds after that one is taken, and each
  // one after that takes tapeGrow times as long as the one before (at most tapeGapMax). The wait does not run while the rack is full.
  // A tape driven past comes round again after tapeMiss seconds; one the traffic leaves no room for, after tapeRetry.
  tapesStart: 1, tapesMax: 3, tapeFirst: 30, tapeGap: 60, tapeGrow: 1.6, tapeGapMax: 480, tapeMiss: 20, tapeRetry: 4,
  overLock: 0.7, rewindSec: 3, reviveHold: 1.3, reviveLives: 1,     // a rewind puts you back as you were three seconds before the end, lives included (at least this many)
};
// Road layout (world units, x across): a three-lane highway. Lanes are `lane` wide (a car is ~2 wide, a truck ~2.8),
// centred on −lane, 0, +lane. The grid cell equals the lane width, so grid lines fall on the lane edges and on the
// cyan rails (±1.5·lane). `traffic`: the ambient tail lights of the intro sit in the outer lanes.
export const ROAD = { lane: 5.0, rail: 7.5, traffic: 5.0, trail: 10.9 };   // trail: the roadside light trails, beyond the strip outside the rail that the interceptor uses
// Lane change feel (sim, 240 Hz): the lateral move is a critically damped spring on a lightly smoothed target
// (≈ 0.21 s to 90 %), so a second press mid-move retargets with the velocity it already has. The drift is
// visual only: body yaw follows the lateral speed (capped at yawMax, so a two-lane dash stays slight) through an
// under-damped spring (lag, then a small counter-steer), the tail swings out around a pivot near the front axle,
// and the body rolls with the lateral speed.
export const LANE_FEEL = { w: 20, tauIn: 0.02, yawK: 0.0046, yawMax: 0.16, yawW: 19, yawZ: 0.36, pivot: 1.25, camK: 0.6, camW: 10 };
// Title exit once cruising starts (cruise time, s): the neon flickers out, the 1986 plate wipes shut,
// the chrome word pulls toward the camera and then recedes to the horizon. After that the road stays clear.
export const TITLE_EXIT = { neon: [0.5, 0.98], plate: [0.25, 0.7], chrome: [0.3, 1.35] };   // (the neon stays lit for the first half second of the run, then goes with the chrome)
export const THROTTLE = { rise: 0.32, fall: 0.2 };   // drive amount: back to full speed after a pause or a rewind / easing off

export const PRESETS = ['SUNSET', 'BLUE HOUR', 'AFTERGLOW', 'LAGOON'];

// Neon ignition flicker: authored on/off pattern, shared by the picture and the buzz SFX.
// Returns 0..1 power for the tube relative to the ignition clock.
const FLICK = [ // [time after the write-on, level] steps
  [0.000, 0.0], [0.035, 1.0], [0.07, 0.15], [0.11, 0.9], [0.135, 0.0], [0.19, 1.0],
  [0.215, 0.35], [0.25, 1.0], [0.29, 0.6], [0.315, 1.0],
];
export function neonPower(it) {
  const [a, b] = IGN.neonWrite;
  if (it < a) return 0;
  if (it < b) return 0.55;                       // being written: partially energised
  if (it >= IGN.neonFlicker[1]) return 1;
  let v = 0.55;
  for (const [t, l] of FLICK) if (it >= IGN.neonFlicker[0] + t) v = l;
  return v;
}

// ── Harmony ────────────────────────────────────────────────────────────────
// Key: A minor. Bass roots in octave 1, pads mid register with smooth voice leading.
export const CHORDS = {
  Am: { root: 33, pad: [60, 64, 67, 71], arp: [69, 72, 76, 79] },
  F: { root: 29, pad: [57, 60, 64, 67], arp: [65, 69, 72, 76] },
  C: { root: 36, pad: [55, 59, 64, 67], arp: [67, 72, 76, 79] },
  G: { root: 31, pad: [55, 59, 62, 64], arp: [67, 71, 74, 79] },
  Gs: { root: 31, pad: [55, 60, 62, 67], arp: [67, 72, 74, 79] },
  Em: { root: 28, pad: [59, 62, 64, 67], arp: [64, 67, 71, 74] },
};
export const SLAM_CHORD = [41, 53, 57, 60, 64, 67, 72];   // Fmaj9, spread

// ── Patterns (16 steps per bar; '.' rest) ──────────────────────────────────
const P = (s) => [...s].map((c) => c !== '.');
const KICK_A = P('x.......x.......');
const KICK_B = P('x.......x.x.....');
const SNARE = P('....x.......x...');
const HAT8 = P('x.x.x.x.x.x.x.x.');
const BASS1 = [0, 0, 12, 0, 0, 12, 0, 0, 0, 0, 12, 0, 0, 12, 0, 12];
const BASS2 = [0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 7, 12];
const ARP_ORDER = [0, 1, 2, 3, 2, 1, 2, 3, 0, 1, 2, 3, 3, 2, 1, 2];

// Lead hook over Am F C G (8 bars, steps of 16ths): [step, midi, lenSteps]
const HOOK = [
  [0, 76, 6], [6, 74, 2], [8, 72, 4], [12, 71, 4],
  [16, 69, 10], [26, 67, 2], [28, 69, 4],
  [32, 72, 6], [38, 74, 2], [40, 76, 4], [44, 72, 4],
  [48, 69, 12], [60, 72, 4],
  [64, 71, 6], [70, 72, 2], [72, 74, 4], [76, 76, 4],
  [80, 79, 8], [88, 76, 4], [92, 74, 4],
  [96, 74, 6], [102, 72, 2], [104, 71, 8],
  [112, 74, 4], [116, 71, 4], [120, 67, 8],
];
const HOOK_B = [ // answer phrase for odd cycles over the lift
  [0, 81, 4], [4, 79, 4], [8, 76, 8], [16, 74, 4], [20, 76, 4], [24, 72, 8],
  [32, 77, 4], [36, 76, 4], [40, 72, 8], [48, 74, 16],
];

// Cruise form: 32-bar cycle (64 s).
const CRUISE_CHORDS = [
  'Am', 'Am', 'F', 'F', 'C', 'C', 'G', 'G',
  'Am', 'Am', 'F', 'F', 'C', 'C', 'G', 'G',
  'F', 'F', 'G', 'G', 'Em', 'Em', 'Am', 'Am',
  'Am', 'Am', 'F', 'F', 'C', 'C', 'G', 'G',
];
export function cruiseSection(bar) {
  const b = ((bar % 32) + 32) % 32;
  return b < 8 ? 'A' : b < 16 ? 'A2' : b < 24 ? 'B' : 'L';
}
export function cruiseChord(bar) { return CRUISE_CHORDS[((bar % 32) + 32) % 32]; }
const IGN_CHORDS = ['Am', 'Am', 'Am', 'Am', 'Am', 'Am', 'Am', 'Am', 'Am', 'Am', 'F', 'G', 'Em'];

// ── Note generation ───────────────────────────────────────────────────────
// emit(t, note): t = tick offset inside the bar (0..31, may be fractional);
// ctx = { thr, w:[4 preset weights] } — only used for interactive layers.

function drumsBar(emit, kick, snare, hat, opts = {}) {
  const v = opts.v ?? 1;
  for (let s = 0; s < 16; s++) {
    const tk = s * 2;
    if (kick && kick[s]) emit(tk, { i: 'kick', v: (s === 0 ? 1 : 0.88) * v });
    if (snare && snare[s]) emit(tk, { i: 'snare', v: 0.95 * v });
    if (hat && hat[s]) emit(tk, { i: 'hat', v: (s % 4 === 2 ? 0.75 : 0.5) * v * (opts.hv ?? 1) });
  }
}
function bassBar(emit, chord, pat, v = 1, from = 0, to = 16, vel = null) {
  const r = CHORDS[chord].root;
  for (let s = from; s < to; s++) {
    const acc = s % 4 === 0 ? 1 : 0.8;
    emit(s * 2, { i: 'bass', n: r + pat[s], v: v * acc * (vel ? vel(s) : 1), d: 0.1 });
  }
}
function padChord(emit, chord, dur, v = 0.8) { emit(0, { i: 'pad', notes: CHORDS[chord].pad, d: dur, v }); }
function arpBar(emit, chord, v, oct = 0) {
  const a = CHORDS[chord].arp;
  for (let s = 0; s < 16; s++) emit(s * 2, { i: 'arp', n: a[ARP_ORDER[s]] + oct, v: v * (s % 4 === 0 ? 1 : 0.75), d: 0.09 });
}
function phrase(emit, notes, bar, barsLong, oct = 0, v = 0.8) {
  const lo = bar * 16, hi = lo + 16;
  for (const [st, n, len] of notes) if (st >= lo && st < hi) emit((st - lo) * 2, { i: 'lead', n: n + oct, d: len * TICK * 2 * 0.92, v });
}

// The opening's score, thirteen bars in A minor: a pedal bass, a ticking hat, and a four-note figure that climbs a semitone at
// a time and falls back (E F F♯ F over the A), the way a spy picture does it. Each cut lands on a bar line with a hit; the last
// bar of the head-on shot winds up into the title's slam, and the two bars after it hand over to the drive.
const SPY = [64, 65, 66, 65];
function spyBar(emit, v, oct = 0, eighths = false) {
  for (let h = 0; h < 4; h++) {
    const n = SPY[h] + oct;
    emit(h * 8, { i: 'pluck', n, v }); emit(h * 8, { i: 'pluck', n: n + 12, v: v * 0.6 });
    emit(h * 8 + 6, { i: 'pluck', n, v: v * 0.7 });
    if (eighths) { emit(h * 8 + 3, { i: 'pluck', n: n + 12, v: v * 0.5 }); emit(h * 8 + 4, { i: 'pluck', n, v: v * 0.6 }); }
  }
}
const cutHit = (emit, v = 1) => { emit(0, { i: 'sub', v }); emit(0, { i: 'impact', v: 0.8 * v }); emit(0, { i: 'kick', v: 1.05 }); };
export function ignitionBar(bar, emit) {
  const ch = IGN_CHORDS[bar];
  const tick16 = (v0, v1, from = 0) => { for (let s = from; s < 16; s++) emit(s * 2, { i: 'hat', v: (v0 + (v1 - v0) * s / 15) * (s % 4 === 0 ? 1 : 0.7) }); };
  switch (bar) {
    case 0:   // the empty road: tape, one low hit, a clock starts
      emit(0, { i: 'tape' }); emit(0, { i: 'vhs', d: 0.62 });
      emit(8, { i: 'kick', v: 1.05 }); emit(8, { i: 'sub', v: 0.85 }); emit(8, { i: 'pad', notes: CHORDS.Am.pad, d: 3.4, v: 0.6, slow: 1 });
      tick16(0.1, 0.24, 8);
      bassBar(emit, 'Am', BASS1, 0.55, 8, 16, (s) => 0.4 + (s - 8) * 0.04);
      emit(27, { i: 'flyby', v: 1.0, pan: 0.5 });                       // the PHANTOM: it passes 0.55 s later, at 2.25 s
      break;
    case 1:   // the PHANTOM goes by, then the police
      tick16(0.24, 0.34);
      bassBar(emit, ch, BASS1, 0.62, 0, 16, (s) => 0.7 + s * 0.02);
      emit(10, { i: 'flyby', v: 0.8, pan: -0.6, f: 0.9 }); emit(15, { i: 'flyby', v: 0.8, pan: 0.4, f: 0.95 });   // the two cruisers: they pass 0.55 s later, at 3.2 s and 3.5 s
      emit(24, { i: 'tom', n: 52, v: 0.7 }); emit(26, { i: 'tom', n: 47, v: 0.8 }); emit(28, { i: 'tom', n: 43, v: 0.9 }); emit(30, { i: 'tom', n: 38, v: 1.0 });
      break;
    case 2: case 3:   // alongside at speed
      if (bar === 2) { cutHit(emit); emit(0, { i: 'crash', v: 0.7 }); emit(0, { i: 'stab', notes: [45, 52, 57, 60, 64], d: 0.9, v: 0.7 }); }
      drumsBar(emit, P('x...x...x...x...'), SNARE, null, { v: 0.95 }); tick16(0.36, 0.4);
      bassBar(emit, ch, BASS2, 0.95);
      spyBar(emit, 0.5);
      if (bar === 3) { emit(22, { i: 'gear' }); for (let s = 12; s < 16; s++) emit(s * 2, { i: 'snare', v: 0.4 + (s - 12) * 0.12, fill: 1 }); }
      break;
    case 4: case 5:   // from the air: half time, the rotor over it
      if (bar === 4) { cutHit(emit, 0.9); emit(0, { i: 'pad', notes: [57, 60, 64, 69], d: 4.0, v: 0.7 }); }
      drumsBar(emit, P('x.........x.....'), P('........x.......'), null, { v: 0.9 }); tick16(0.22, 0.26);
      bassBar(emit, ch, BASS1, 0.85);
      spyBar(emit, 0.42, 12);
      if (bar === 5) { emit(2, { i: 'bell', n: 88, v: 0.5 }); emit(24, { i: 'tom', n: 47, v: 0.8 }); emit(27, { i: 'tom', n: 43, v: 0.9 }); emit(30, { i: 'tom', n: 38, v: 1.0 }); }   // the light finds him (10.1 s)
      break;
    case 6: case 7:   // on his bumper, through the traffic
      if (bar === 6) { cutHit(emit); emit(0, { i: 'crash', v: 0.8 }); }
      drumsBar(emit, P('x...x...x...x.x.'), SNARE, null, { v: 1 }); tick16(0.4, 0.44);
      bassBar(emit, ch, BASS2, 1.0);
      spyBar(emit, 0.55, 0, true);
      if (bar === 6) { emit(12, { i: 'stab', notes: [45, 57, 60, 64], d: 0.35, v: 0.75 }); emit(12, { i: 'skid' }); }       // the swerves: 12.75, 14.25, 15.25
      else { emit(4, { i: 'stab', notes: [45, 57, 61, 65], d: 0.35, v: 0.8 }); emit(4, { i: 'horn' }); emit(20, { i: 'stab', notes: [45, 57, 62, 66], d: 0.35, v: 0.85 }); emit(20, { i: 'skid' }); }
      break;
    case 8:   // head on: everything behind him
      cutHit(emit); emit(0, { i: 'stab', notes: [33, 45, 52, 57, 60, 64], d: 1.6, v: 0.85 });
      drumsBar(emit, P('x...x...x...x...'), null, null, { v: 0.95 }); tick16(0.3, 0.36);
      bassBar(emit, ch, BASS1, 0.95);
      spyBar(emit, 0.5, 12);
      break;
    case 9:   // … and it winds up
      emit(0, { i: 'riser', d: 2.0, v: 0.8 }); emit(0, { i: 'revcrash', d: 2.0 });
      drumsBar(emit, P('x...x...x...x...'), null, null, { v: 0.95 });
      bassBar(emit, ch, BASS2, 0.95, 0, 12, (s) => 1 - s * 0.03);
      spyBar(emit, 0.55, 12, true);
      for (let s = 0; s < 12; s++) emit(s * 2, { i: 'snare', v: 0.25 + s * 0.045, fill: 1 });
      for (let s = 8; s < 12; s++) emit(s * 2 + 1, { i: 'snare', v: 0.4 + (s - 8) * 0.08, fill: 1 });
      // the breath (19.5–20.0): only a Simmons tom fill remains
      emit(24, { i: 'tom', n: 52, v: 0.8 }); emit(26, { i: 'tom', n: 47, v: 0.85 });
      emit(28, { i: 'tom', n: 43, v: 0.9 }); emit(30, { i: 'tom', n: 38, v: 1.0 });
      break;
    case 10: // 20.000 s: the cut to the wide shot, the title gliding in
      emit(0, { i: 'crash', v: 1.0 }); emit(0, { i: 'sub', v: 1.0 }); emit(0, { i: 'stab', notes: SLAM_CHORD, d: 1.7, v: 1.0 });
      emit(0, { i: 'impact', v: 1.0 });
      drumsBar(emit, KICK_A, SNARE, HAT8, { v: 1 });
      emit(0, { i: 'snare', v: 0.9 });
      bassBar(emit, ch, BASS1, 1.0);
      emit(0, { i: 'pad', notes: CHORDS.F.pad, d: 2.0, v: 0.75 });
      emit(22, { i: 'buzz', d: 1.3 });              // neon write-on hum at 21.375, once the title has settled
      break;
    case 11:
      drumsBar(emit, KICK_B, SNARE, HAT8, { v: 1 });
      bassBar(emit, ch, BASS1, 1.0);
      emit(0, { i: 'pad', notes: CHORDS.G.pad, d: 2.0, v: 0.75 });
      break;
    case 12: // he lifts off; the cruiser closes; the drive is next
      drumsBar(emit, P('x.......x.......'), null, HAT8, { v: 0.9 });
      bassBar(emit, ch, BASS1, 0.95);
      emit(0, { i: 'pad', notes: CHORDS.Em.pad, d: 2.0, v: 0.75 });
      for (let s = 12; s < 16; s++) emit(s * 2, { i: 'snare', v: 0.45 + (s - 12) * 0.12, fill: 1 });
      emit(28, { i: 'hat', open: 1, v: 0.6 });
      break;
  }
}

export function cruiseBar(bar, cycle, emit, ctx) {
  const b = ((bar % 32) + 32) % 32;
  const sec = cruiseSection(b);
  const ch = CRUISE_CHORDS[b];
  const w = ctx.w, thr = ctx.thr;
  const calm = w[1], dark = w[2], lagoon = w[3];
  const dv = 1 - 0.35 * calm;                     // BLUE HOUR plays the kit softer
  const hv = (1 - 0.75 * calm) * (1 + 0.15 * lagoon);
  // Drums
  if (b === 0 || b === 8 || b === 16) emit(0, { i: 'crash', v: b === 0 ? 0.9 : 0.7 });
  if (sec === 'L' && b < 28) {
    drumsBar(emit, P('x.........x.....'), P('........x.......'), HAT8, { v: 0.9 * dv, hv });
  } else {
    drumsBar(emit, b % 2 ? KICK_B : KICK_A, SNARE, HAT8, { v: dv * (1 + 0.12 * dark), hv });
    if (b % 2 === 1) emit(28, { i: 'hat', open: 1, v: 0.5 * hv });
  }
  if (b === 23) { emit(24, { i: 'tom', n: 50, v: 0.8 }); emit(26, { i: 'tom', n: 45, v: 0.85 }); emit(28, { i: 'tom', n: 41, v: 0.9 }); emit(30, { i: 'tom', n: 36, v: 1 }); }
  if (b === 31) {
    for (let s = 8; s < 16; s++) emit(s * 2, { i: 'snare', v: 0.35 + (s - 8) * 0.08, fill: 1 });
    emit(29, { i: 'snare', v: 0.8, fill: 1 }); emit(31, { i: 'snare', v: 0.95, fill: 1 });
  }
  // Interactive acceleration layers (velocity follows the throttle)
  if (thr > 0.04) {
    emit(8, { i: 'kick', v: 0.8 * thr * dv }); emit(24, { i: 'kick', v: 0.8 * thr * dv });
    for (let s = 1; s < 16; s += 2) emit(s * 2, { i: 'hat', v: 0.32 * thr * hv });
    emit(8, { i: 'clap', v: 0.55 * thr }); emit(24, { i: 'clap', v: 0.55 * thr });
  }
  // Bass
  const bpat = (sec === 'B' || (sec === 'A2' && cycle % 2 === 1)) ? BASS2 : BASS1;
  bassBar(emit, ch, bpat, 1.0);
  // Pads every chord change
  if (b % 2 === 0) padChord(emit, ch, 4.0, 0.72);
  // Arp: section B always, everywhere with the throttle, LAGOON adds a softer pluck
  const arpV = Math.max(sec === 'B' ? 0.55 : sec === 'L' && b < 28 ? 0.42 : 0.26, 0.6 * thr);
  if (arpV > 0.03) arpBar(emit, ch, arpV, thr > 0.6 ? 12 : 0);
  if (lagoon > 0.05) for (let s = 0; s < 16; s += 2) emit(s * 2 + 1, { i: 'pluck', n: CHORDS[ch].arp[(s / 2) % 4] - 12, v: 0.5 * lagoon, d: 0.2 });
  if (calm > 0.05) for (let s = 0; s < 16; s += 3) emit(s * 2, { i: 'bell', n: CHORDS[ch].arp[(s / 3) % 4] + 12, v: 0.45 * calm, d: 0.9 });
  // The chase: layers that follow the wanted level (heat = stars, 0 off a run) and the last life (edge)
  const heat = ctx.heat || 0, edge = ctx.edge || 0, r = CHORDS[ch].root;
  if (heat >= 3) for (let s = 0; s < 16; s++) emit(s * 2, { i: 'pluck', n: r + 24 + (s % 4 === 3 ? 12 : 0), v: (s % 4 === 0 ? 0.34 : 0.22) * (edge ? 0.7 : 1), d: 0.07 });   // a low pulse in 16ths
  if (heat >= 4 && b % 4 === 3 && b !== 23 && b !== 31) { emit(24, { i: 'tom', n: 48, v: 0.6 }); emit(27, { i: 'tom', n: 45, v: 0.65 }); emit(30, { i: 'tom', n: 41, v: 0.7 }); }   // toms into every fourth bar
  if (heat >= 5) {
    if (b % 2 === 0) emit(0, { i: 'stab', notes: CHORDS[ch].pad.map((n) => n - 12), d: 0.35, v: 0.42 });                           // a brass hit on every other downbeat
    if (sec !== 'A2') for (let q = 0; q < 4; q++) emit(q * 8, { i: 'lead', n: r + 36 + (q % 2 ? 7 : 0), d: 0.22, v: 0.2 });           // and an alarm: root and fifth, high, on the beat
  }
  // Lead
  if (sec === 'A2') phrase(emit, HOOK, b - 8, 8, cycle % 2 ? 12 : 0, 0.75);
  if (sec === 'L' && b >= 28 && cycle % 2 === 1) phrase(emit, HOOK_B, b - 28, 4, 0, 0.7);
}

// Turbo stinger, relative to the impact time (seconds): picture reads the same offsets.
export function turboNotes(chordName, emitAt) {
  emitAt(0, { i: 'whoosh', v: 1.0 });
  emitAt(0, { i: 'crash', v: 1.0 });
  emitAt(0, { i: 'sub', v: 1.0 });
  emitAt(0, { i: 'impact', v: 0.9 });
  emitAt(0, { i: 'stab', notes: CHORDS[chordName].pad.map((n) => n - 12).concat([CHORDS[chordName].root + 12]), d: 1.2, v: 0.85 });
  emitAt(0, { i: 'snare', v: 1.0 });
}

// Visual helpers: time since the latest kick / snare hit for a section clock.
export function drumPulse(sec, localTime, cycleBars = 0) {
  // sec: 'ign' | 'cruise'. Returns {kick, snare} seconds since last hit (Infinity if none in 1 bar).
  let kick = Infinity, snare = Infinity;
  if (localTime < 0) return { kick, snare };
  const bar = Math.floor(localTime / BAR);
  const ctx = { thr: 0, w: [1, 0, 0, 0] };
  for (let bb = bar; bb >= Math.max(0, bar - 1); bb--) {
    const t0 = bb * BAR;
    const take = (tk, n) => {
      const t = t0 + tk * TICK;
      if (t > localTime) return;
      const d = localTime - t;
      if (n.i === 'kick' && d < kick) kick = d;
      if (n.i === 'snare' && !n.fill && d < snare) snare = d;
    };
    if (sec === 'ign') { if (bb <= 12) ignitionBar(bb, take); }
    else cruiseBar(bb, Math.floor(bb / 32), take, ctx);
    if (kick < Infinity && snare < Infinity) break;
  }
  return { kick, snare };
}
