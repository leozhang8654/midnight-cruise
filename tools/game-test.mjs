// Unit tests for the game simulation (no browser).   node tools/game-test.mjs
// Determinism, crash, home / start / restart, rewind (state and reverse playback), sideswipe and busted,
// brake, the nitro and its charge, police stars, the grappler, helicopter fire, steering curves, the rolling roadblock,
// the weaving cruiser, pause, free mode, audio-thread parity.
import { Timeline } from '../js/timeline.js';
import { Synth } from '../js/audio/synth.js';
import { GAME, IGNITION } from '../js/cue.js';
import { NV, VF, policeClose, P_HOOK, HOOK_Z, T_CAR, T_VAN, T_TAXI, T_BLOCK, T_WEAVE, COMMIT, STEADY, CAR_HL, H_TWIN, H_WALK, I_OFF, NASTY, HALF_W, CAR_HW, jink, freshGame, stepGame, laneV, laneRate, gameBase, baseAt, heliStrikes, revs, sway, reactAt, tapeWait } from '../js/game.js';
import { threatGrid, wayThrough } from '../js/foresight.js';
import { over, lvMult, gameMult, startDist, blinkAt, moveAt } from '../js/game.js';
import { play } from './bot.mjs';
import { overlaps } from './pickup-overlap.mjs';
import { NC, CF } from '../js/game.js';
const ok = (n, c, i = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${i ? '  — ' + i : ''}`); if (!c) process.exitCode = 1; };
const C = 1.9;   // cruise start of the test timelines (start 1.0, skip 1.5, 0.4 s fast-forward)
const fresh = (seed = 7, extra = {}) => { const tl = new Timeline(); tl.add('start', 1, { seed, ...extra }); tl.add('skip', 1.5); return tl; };
const sig = (st) => JSON.stringify([st.pos.toFixed(6), st.vel.toFixed(6), st.x.toFixed(6), st.over, st.run, st.tapes, st.g.gd.toFixed(6), Math.round(st.g.score), st.g.cells, st.g.combo, st.g.heat.toFixed(4), st.g.nstock, st.g.polZ.toFixed(4), [...st.g.veh].map((v) => +v.toFixed(4))]);
const kinds = (tl, a, b) => tl.gameEvents(a, b).map((e) => e.k + (e.by ? ':' + e.by : ''));

// ── determinism ──
{
  const r = play(4242, 110, { nitro: true });
  const a = new Timeline(); a.load(r.ev); const b = new Timeline(); b.load(r.ev);
  b.stateAt(60); b.stateAt(12); b.stateAt(41.37); b.stateAt(5);
  const T = C + 109;
  ok('deterministic regardless of seek order', sig(a.stateAt(T)) === sig(b.stateAt(T)), `score ${Math.round(a.stateAt(T).g.score)}, ${r.ev.length} events`);
  ok('late-arriving event re-simulates to the same result', (() => { const c = new Timeline(); const evs = r.ev.slice(); const li = evs.findIndex((e) => e.type === 'lane' && e.t > 20); const late = evs.splice(li, 1)[0]; c.load(evs); c.stateAt(late.t + 0.4); c.add(late.type, late.t, late); return sig(c.stateAt(T)) === sig(a.stateAt(T)); })());
  ok('peek(T) equals the state a fresh timeline computes for T, and leaves the live simulation alone', (() => { const before = sig(a.stateAt(T)); const p = a.peek(C + 63.21); const f = new Timeline(); f.load(r.ev); return sig(p) === sig(f.stateAt(C + 63.21)) && sig(a.stateAt(T)) === before; })());
  const s = new Synth(); for (const e of r.ev) s.event(e);
  const L = new Float32Array(128), R = new Float32Array(128);
  for (let f = 0; f < Math.round(30 * 48000 / 128); f++) s.process(L, R, 128);
  const Ta = s.offset + s.frame / 48000;
  ok('audio-thread timeline matches the picture timeline', sig(s.tl.stateAt(Ta)) === sig(a.stateAt(Ta)), `at ${Ta.toFixed(2)} s`);
}

// ── the opening of a run, the brake, a crash ──
let crashT;
{
  const tl = fresh();
  const a = tl.stateAt(C + 0.8), b = tl.stateAt(C + 4.5);
  ok('a run opens with the police on the bumper, then the car launches', policeClose(a.g) && a.g.polZ > -8 && a.vel < 25 && !policeClose(b.g) && b.g.polZ < -15 && b.vel > GAME.gears[0] - 2 && b.g.star === 1, `0.8 s: ${a.vel.toFixed(0)} u/s, police ${(-a.g.polZ).toFixed(1)} behind · 4.5 s: ${b.vel.toFixed(0)} u/s, police ${(-b.g.polZ).toFixed(1)} behind`);
  // there is no brake: the old brake event is ignored, and the car just keeps gaining speed
  { const t0 = fresh(), t1 = fresh(); t1.add('brk', C + 4.6, { on: true });
    const a0 = t0.stateAt(C + 6), a1 = t1.stateAt(C + 6);
    ok('there is no brake: the car drives flat out whatever is pressed', Math.abs(a0.vel - a1.vel) < 1e-9 && a1.vel > GAME.gears[0] && a1.thr > 0.99, `${a1.vel.toFixed(1)} u/s either way`); }
  const st = tl.stateAt(C + 16);
  crashT = st.overT;
  const evs = tl.gameEvents(0, C + 30), hit1 = evs.find((e) => e.k === 'stumble'), end = evs.find((e) => e.k === 'over'), mid = tl.stateAt(hit1.t + 0.3);
  ok('driving straight on: the first vehicle costs a life (ploughed through, slowed, police on the tail)', hit1.by === 'crash' && evs.some((e) => e.k === 'wreck' && e.t === hit1.t) && mid.over === 0 && mid.g.lives === 1 && policeClose(mid.g) && mid.vel < GAME.gears[0] * 0.9, `at ${(hit1.t - C).toFixed(2)} s, ${mid.vel.toFixed(0)} u/s just after`);
  ok('… and the next hit ends the run', st.over !== 0 && end.t > hit1.t + GAME.stumbleGrace && Math.abs(st.vel) < 0.5, `${(end.t - hit1.t).toFixed(2)} s later (${st.over === 1 ? 'wrecked' : 'busted'})`);
  ok('no attack starts in the two and a half seconds after a hit', !evs.some((e) => (e.k === 'ramwarn' || e.k === 'lock' || e.k === 'ictell') && e.t >= hit1.t && e.t < hit1.t + GAME.hitRest - 0.01));
  tl.add('lane', crashT + 0.3, { dir: 1 });
  ok('inputs are ignored while the run is over', tl.stateAt(crashT + 0.6).lane === 0);
  // home → start → a new run
  tl.add('home', crashT + 1.5);
  ok('HOME: back to the home screen, no game running', tl.phaseAt(crashT + 2).phase === 'home' && tl.stateAt(crashT + 2).over === 0 && tl.stateAt(crashT + 4).vel < 7);
  // every start opens with the intro: the tape rewinds (0.6 s), then the ignition plays; SKIP cuts it short
  tl.add('start', crashT + 5);
  ok('START from home: the tape rewinds and the intro plays again', tl.phaseAt(crashT + 5.3).phase === 'rewind' && tl.phaseAt(crashT + 6).phase === 'ign' && tl.stateAt(crashT + 6).run === 1);
  tl.add('skip', crashT + 7);
  const p1 = tl.phaseAt(crashT + 7.2).phase, s2 = tl.stateAt(crashT + 7 + 0.4 + 3);
  ok('SKIP during it: 0.4 s fast-forward, then run 2', p1 === 'ff' && tl.phaseAt(crashT + 7.5).phase === 'cruise' && s2.run === 2 && s2.over === 0 && s2.g.gd > 20 && s2.g.lives === 2 && s2.tapes === GAME.tapesStart, `run ${s2.run}, distance ${s2.g.gd.toFixed(0)}`);
  tl.add('restart', crashT + 11);
  const s3 = tl.stateAt(crashT + 11 + 0.4 + 1);
  ok('RESTART (from the pause menu) opens with the intro as well', tl.phaseAt(crashT + 11.2).phase === 'rewind' && tl.phaseAt(crashT + 12).phase === 'ign' && s3.run === 2);
  tl.add('skip', crashT + 12.5);
  const s3b = tl.stateAt(crashT + 12.5 + 0.4 + 1);
  ok('… and SKIP takes it into run 3', s3b.run === 3 && s3b.g.gd < 60 && s3b.g.gd > 5 && s3b.over === 0);
  tl.add('home', crashT + 15); tl.add('start', crashT + 17);
  ok(`left alone, the intro runs its full ${IGNITION} s and then the run starts`, tl.phaseAt(crashT + 17.3).phase === 'rewind' && tl.phaseAt(crashT + 23).phase === 'ign' && tl.phaseAt(crashT + 17.6 + IGNITION - 0.1).phase === 'ign' && tl.stateAt(crashT + 17.6 + IGNITION + 2).run === 4);
  { const t9 = fresh(); t9.stateAt(C + 12); const oT = t9.stateAt(C + 40).overT; t9.add('home', oT + 1); t9.add('start', oT + 3); t9.add('skip', oT + 3.2);
    ok('SKIP pressed while the tape is still rewinding takes effect as the intro begins', t9.phaseAt(oT + 3.7).phase === 'ff' && t9.phaseAt(oT + 4.1).phase === 'cruise' && t9.stateAt(oT + 5).run === 2); }
}

// ── rewind: a tape restores the game and the road from about three seconds before the crash ──
{
  const tl = fresh();
  let st = tl.stateAt(C + 40); const overT = st.overT;
  const gdCrash = st.g.gd;
  const b3 = tl.stateAt(overT - 3), before = { gd: b3.g.gd, score: b3.g.score, pos: b3.pos };
  tl.add('revive', overT + 1.0);
  st = tl.stateAt(overT + 1.0 + GAME.reviveHold / 2);
  ok('rewind: game on hold, tape spent, rewinding from the crash to a checkpoint ≥ 3 s earlier', st.over === 0 && st.tapes === GAME.tapesStart - 1 && st.rev === 1 && st.rwA === overT && st.rwB <= overT - 3 && st.rwB > overT - 4.1, `rewinds ${(st.rwA - st.rwB).toFixed(2)} s`);
  const gds = [0, 0.25, 0.5, 0.75, 1].map((k) => tl.peek(st.rwA + (st.rwB - st.rwA) * k));
  ok('rewind: the past plays backwards (car and traffic retrace their path)', gds.every((p, i) => i === 0 || (p.g.gd < gds[i - 1].g.gd && p.pos < gds[i - 1].pos)) && Math.abs(gds[4].g.gd - st.g.gd) < 1e-6 && !gds[1].over, gds.map((p) => p.g.gd.toFixed(0)).join(' → '));
  st = tl.stateAt(overT + 1.0 + GAME.reviveHold + 0.3);
  ok('rewind: resumes about 3 s before the crash, invulnerable, road position restored', st.over === 0 && st.g.gd < gdCrash - 100 && Math.abs(st.g.gd - before.gd) < 90 && Math.abs(st.pos - before.pos) < 90 && st.g.inv > st.g.gt && st.vel > 40, `distance ${st.g.gd.toFixed(0)} (3 s before: ${before.gd.toFixed(0)}, crash: ${gdCrash.toFixed(0)}), ${st.vel.toFixed(0)} u/s`);
  ok('rewind: the score is the one from the restore point', Math.abs(st.g.score - before.score) < 700);
  // one spare tape: a second crash can only be rewound with a tape found on the road in between
  { let n = 1, t = overT + 4, last = null;
    for (let i = 0; i < 4000 && n < 12; i++, t += 0.25) { const q = tl.stateAt(t); if (q.over) { last = q.overT; if (!q.tapes) break; tl.add('revive', q.overT + 1.0); n++; t = q.overT + 3; } }
    tl.add('revive', last + 1.0);
    const end = tl.stateAt(last + 2.5), found = tl.gameEvents(0, last + 2.5).filter((e) => e.k === 'tape').length;
    ok('one tape to start with: a rewind for it and one for every tape found on the road, the next is refused', end.over !== 0 && end.tapes === 0 && end.rev === n && n === GAME.tapesStart + found, `${n} rewinds, ${found} tapes found, ${end.tapes} left, over ${end.over}`); }
}

// ── sideswipe, the tail-close window, busted ──
{
  const r = play(99, 50);
  const tl = new Timeline(); tl.load(r.ev);
  let hit = null;
  for (let T = C + 8; T < C + 48 && !hit; T += 0.02) {
    const st = tl.stateAt(T), g = st.g;
    if (st.xv * st.xv > 0.01) continue;
    for (let i = 0; i < NV; i++) { const o = i * VF; if (g.veh[o] !== 3) continue; const dz = g.veh[o + 2] - g.gd, dl = Math.round(g.veh[o + 1]) - st.lane; if (Math.abs(dz) < 3 && Math.abs(dl) === 1) hit = { T, dir: dl, lane: st.lane }; }
  }
  const base = r.ev.filter((e) => e.t < hit.T);
  const t2 = new Timeline(); t2.load(base); t2.add('lane', hit.T, { dir: hit.dir });
  const st = t2.stateAt(hit.T + 0.8), ev = kinds(t2, hit.T, hit.T + 0.8);
  ok('sideswipe: bounces back to the lane we came from', ev.includes('swipe') && !st.over && st.lane === hit.lane && Math.abs(st.x - hit.lane * 5) < 0.8, `events ${ev.join(',')}`);
  ok('sideswipe = a life lost: half a star of heat, combo reset, police on the tail', ev.includes('stumble:swipe') && st.g.lives === 1 && st.g.heat >= t2.stateAt(hit.T - 0.01).g.heat + GAME.heatSwipe - 0.05 && st.g.star === Math.floor(st.g.heat + 1e-9) && st.g.combo <= 3 && policeClose(st.g) && st.g.polZ > -9, `police ${(-st.g.polZ).toFixed(1)} behind`);
  // the police stay there for good … until a nitro burst shakes them off and gives the life back
  const t5 = new Timeline(); t5.load(base); t5.add('lane', hit.T, { dir: hit.dir });
  const hold = t5.stateAt(hit.T + 1.0); t5._st.g.nstock = 1;      // hand it a nitro charge (edit the live state)
  ok('the police stay on the tail', hold.g.lives === 1 && policeClose(hold.g) && (() => { for (let T = hit.T + 1; T < hit.T + 14; T += 0.5) { const s = t2.stateAt(T); if (s.over) return true; if (!policeClose(s.g)) return false; } return true; })());
  t5.add('turbo', hit.T + 1.05);
  const freed = t5.stateAt(hit.T + 3.2), fev = kinds(t5, hit.T + 1, hit.T + 3.2);
  ok('a nitro burst shakes them off and gives the life back', fev.includes('shake') && freed.g.lives === 2 && (freed.over !== 0 || !policeClose(freed.g)), `events ${fev.filter((k) => k !== 'cell').join(',')}`);
  ok('… and counts as the first of three towards clearing the heat', t5.gameEvents(hit.T + 1, hit.T + 3.2).some((e) => e.k === 'nuse' && e.n === 1) && (freed.over !== 0 || freed.g.nUse === 1));
  // the third nitro burst cools the heat by two stars, and the road count for the next star starts from there
  { const g = freshGame(5); g.genU = 1e12; const out = [], step = (n, nitro) => { for (let i = 0; i < n; i++) stepGame(g, { dt: 1 / 240, x: 0, lane: 0, vel: 90, brk: 0, nitro }, out); };
    g.gd = GAME.starAt[4] + 10; step(240, 0); const s0 = g.star; step(240, 1); step(240, 0); step(240, 1); step(240, 0); const s2 = g.star; step(240, 1); step(240, 0); const s3 = g.star, d0 = g.gd;
    const back = () => { while (g.star < 4 && g.gd < d0 + 1e5) step(24, 0); return g.gd - d0; };
    const ks = out.map((e) => e.k).filter((k) => k === 'nuse' || k === 'clear').join(',');
    ok('three nitro bursts cool the heat: five stars stay through two bursts, the third takes two of them', s0 === 5 && s2 === 5 && s3 === 5 - GAME.clearDrop && ks === 'nuse,nuse,clear', `${s0} → ${s2} → ${s3} (${ks})`);
    const d2 = back(), want = GAME.starAt[3] - GAME.starAt[2] - 90;
    ok('after that the next star comes back with the road, as it did the first time', Math.abs(d2 - want) < 120, `four stars again ${d2.toFixed(0)} units later (${want} expected)`); }
  // higher up the nitro stays plentiful, but not every burst gives the lost life back, and the bursts stop cooling the heat
  { const { healEvery, healLeft, nitroNeed } = await import('../js/game.js');
    const run = (lv0) => { const g = freshGame(5, 0, Math.min(lv0, GAME.lvCap)); g.genU = 1e12; g.lvB = lv0; g.lvT = 0; g.lvR = 0; const out = [],      // (the level held at lv0)
      step = (n, nitro = 0) => { for (let i = 0; i < n; i++) stepGame(g, { dt: 1 / 240, x: 0, lane: 0, vel: 90, brk: 0, nitro }, out); }; step(240); return { g, out, step, burst: () => { const n = out.length; step(240, 1); step(240, 0); return out.slice(n).map((e) => e.k).filter((k) => ['shake', 'noheal', 'nuse', 'clear'].includes(k)).join(','); } }; };
    const [L2, L3] = GAME.healLv;
    ok('a nitro charge never takes more than nitroLvMax times the cells of the first', nitroNeed(40) === GAME.nitroCells * GAME.nitroLvMax && nitroNeed(40) <= nitroNeed(0) * 2 && nitroNeed(2) > nitroNeed(0), `${nitroNeed(0)} cells at level 0, ${nitroNeed(40)} at level 40`);
    ok('how often a burst gives the life back: every time low down, every second, then every third higher up', healEvery(0) === 1 && healEvery(L2 - 0.01) === 1 && healEvery(L2) === 2 && healEvery(L3 - 0.01) === 2 && healEvery(L3) === 3);
    ok('… and it does not stop there: one burst more for every healMore levels past the list', healEvery(L3 + GAME.healMore - 0.01) === 3 && healEvery(L3 + GAME.healMore) === 4 && healEvery(L3 + 5 * GAME.healMore) === 8);
    const lo = run(0); lo.g.lives = 1; const a1 = lo.burst(); lo.g.lives = 1; const a2 = lo.burst();
    ok('low down every burst gives the life back', a1.startsWith('shake') && a2.startsWith('shake') && lo.g.lives === 2, `${a1} · ${a2}`);
    const hi = run(L2); const r0 = healLeft(hi.g); hi.g.lives = 1; const b1 = hi.burst(), l1 = hi.g.lives, w1 = healLeft(hi.g); hi.g.lives = 1; const b2 = hi.burst(), l2 = hi.g.lives, w2 = healLeft(hi.g); const b3 = hi.burst(), l3 = hi.g.lives, w3 = healLeft(hi.g);
    ok(`from level ${L2}: the first burst of a run gives the life back, the next one does not, the one after does`, r0 === 0 && b1 === 'shake' && l1 === 2 && w1 === 1 && b2 === 'noheal' && l2 === 1 && w2 === 0 && b3 === 'shake' && l3 === 2 && w3 === 1, `${b1} · ${b2} · ${b3}`);
    const full = run(L2); full.burst(); full.burst(); const wf = healLeft(full.g); full.g.lives = 1; const b4 = full.burst();
    ok('bursts fired with no life lost count too: the next one that is needed gives it back', wf === 0 && b4 === 'shake' && full.g.lives === 2);
    const top = run(L3); top.g.lives = 1; const c1 = top.burst(); top.g.lives = 1; const c2 = top.burst(), c3 = top.burst(), c4 = top.burst();
    ok(`from level ${L3} it is every third burst`, c1 === 'shake' && c2 === 'noheal' && c3 === 'noheal' && c4 === 'shake' && top.out.filter((e) => e.k === 'shake').length === 2, `${c1} · ${c2} · ${c3} · ${c4}`);
    // on the last life with no charge in hand, a driver whose supply is eased needs far fewer cells for the next charge
    { const { needOf } = await import('../js/game.js');
      const need = (ezS, lives, stock = 0) => { const r = run(0); r.g.ezS = ezS; r.g.lives = lives; r.g.nstock = stock; return needOf(r.g); }, n0 = nitroNeed(0, 1), h0 = nitroNeed(0, 0.5);
      ok('on the last life with no nitro, an eased driver needs only a share of the cells', Math.abs(need(1, 1) - n0 * GAME.nitroRescue) < 1e-9 && need(1, 1) < n0 / 2, `${need(1, 1)} cells against ${n0}`);
      ok('at half the easing, half of that cut', Math.abs(need(0.5, 1) - h0 * (1 - (1 - GAME.nitroRescue) / 2)) < 1e-9, `${need(0.5, 1)} against ${h0}`);
      ok('never without the easing, with both lives, with a charge in hand, or with the supply made scarce', need(0, 1) === nitroNeed(0, 0) && need(1, 2) === n0 && need(1, 1, 1) === n0 && need(-1, 1) === nitroNeed(0, -1), `${need(0, 1)} ${need(1, 2)} ${need(1, 1, 1)} ${need(-1, 1)}`); }
    const cool = run(GAME.coolLv); cool.g.gd = GAME.starAt[4] + 10; cool.step(240); const s0 = cool.g.star; const k = [cool.burst(), cool.burst(), cool.burst(), cool.burst()].join(',');
    ok(`from level ${GAME.coolLv} the bursts no longer cool the heat`, s0 === 5 && cool.g.star === 5 && !k.includes('nuse') && !k.includes('clear'), `${s0}★ → ${cool.g.star}★ after four bursts`); }
  // the threat level: one more every lvEvery seconds, never down; from starFloorLv it keeps the stars from falling to one
  { const g = freshGame(5); g.genU = 1e12; const out = [], step = (n, nitro = 0) => { for (let i = 0; i < n; i++) stepGame(g, { dt: 1 / 240, x: 0, lane: 0, vel: 90, brk: 0, nitro }, out); };
    step(Math.round(240 * (GAME.lvEvery * GAME.starFloorLv[1] + 1)));
    const lv = out.filter((e) => e.k === 'level').map((e) => e.n);
    ok('the threat level rises by one every lvEvery seconds', lv.join() === Array.from({ length: GAME.starFloorLv[1] }, (_, i) => i + 1).join() && g.lvN === GAME.starFloorLv[1], `levels ${lv.join(' ')} in ${g.gt.toFixed(0)} s`);
    g.heat = 1; g.wd0 = g.gd; step(24);
    ok('… and from level ' + GAME.starFloorLv[1] + ' the wanted level never drops below two stars', g.star === 2, `${g.star}★ straight after the heat is wiped`); }
  // the starting level (settings): a run can start part-way up; it climbs from there, and the first run's level carries through restarts until changed
  { const g = freshGame(5, 0, 9); g.genU = 1e12; const out = []; for (let i = 0; i < 240 * 21; i++) stepGame(g, { dt: 1 / 240, x: 0, lane: 0, vel: 90, brk: 0, nitro: 0 }, out);
    const lv = out.filter((e) => e.k === 'level').map((e) => e.n);
    ok('a run set to start at level 9 is at level 9 straight away (no level-up alarm), three stars at least, and level 10 twenty seconds on', lv.join() === '10' && g.lvN === 10 && g.star >= 3, `levels ${lv.join(' ')}, ${g.star}★`); }
  { const tl = fresh(7, { lv: 6 }); const a = tl.stateAt(C + 1).g.lvN; tl.add('diff', C + 5, { lv: 2 }); const b = tl.stateAt(C + 6).g.lvN;
    tl.add('pause', C + 7, { on: true }); tl.add('restart', C + 7.5); tl.add('skip', C + 8.3); const T2 = C + 7.5 + 0.6 + 2; const c = tl.stateAt(T2).g.lvN, r = tl.stateAt(T2).run;
    ok('the starting level comes with the start; a change during a run waits for the next one', a === 6 && b === 6 && c === 2 && r === 2, `run 1 at ${a}, still ${b} after the change, run ${r} at ${c}`); }
  { const r0 = play(4242, 200, {}), lvAt = (r) => r.tl.gameEvents(0, 1e9).find((e) => e.k === 'level' && e.n === 8);
    const at8 = r0.tl.stateAt(lvAt(r0).t), tl = fresh(7, { lv: 8 }), s1 = tl.stateAt(C + 0.05), s4 = tl.stateAt(C + 5), gears = tl.gameEvents(0, C + 5).filter((e) => e.k === 'gear').length;
    const base8 = gameBase(at8.g), base1 = gameBase(s1.g);
    ok('a run that starts at level 8 has the speed and gear a level-0 run has when it reaches level 8, and is up to that speed within 5 s', Math.abs(base1 / base8 - 1) < 0.04 && s1.g.gear === at8.g.gear && gears === 0 && s4.vel > 0.95 * gameBase(s4.g),
      `road speed ${(base1 * GAME.mph).toFixed(0)} MPH (a level-0 run at level 8: ${(base8 * GAME.mph).toFixed(0)}), gear ${s1.g.gear + 1}, ${(s4.vel * GAME.mph).toFixed(0)} MPH after 5 s`); }
  { const r0 = play(4242, 60, {}), t1 = new Timeline(); t1.load(r0.ev.map((e) => (e.type === 'start' ? { ...e, lv: 0 } : e)));
    ok('starting at level 0 is the game as it was', sig(r0.tl.stateAt(C + 60)) === sig(t1.stateAt(C + 60))); }
  // a second stumble while the police are on the tail → busted
  const t3 = new Timeline(); t3.load(base);
  t3.stateAt(hit.T - 0.004); t3._st.g.lives = 1;                  // one life is already gone (edit the live state)
  t3.add('lane', hit.T, { dir: hit.dir });
  const b = t3.stateAt(hit.T + 0.8), bev = kinds(t3, hit.T, hit.T + 0.8);
  ok('a hit with one life left = busted', b.over === 2 && bev.includes('bust:swipe'), `events ${bev.join(',')}`);
}

// ── stars, the grappler, helicopter fire ──
{
  const r = play(31337, 200);
  const tl = new Timeline(); tl.load(r.ev);
  const ev = tl.gameEvents(0, C + 200);
  const star = (n) => ev.find((e) => e.k === 'star' && e.n === n), at = (e) => tl.stateAt(e.t + 0.01).g.gd;
  const s2 = star(2), s3 = star(3), s4 = star(4), s5 = star(5);
  ok('stars rise with distance: one more at each of starAt', [s2, s3, s4, s5].every((e, i) => e && Math.abs(at(e) - GAME.starAt[i + 1]) < 5), [s2, s3, s4, s5].map((e, i) => `${i + 2}★ at ${e ? at(e).toFixed(0) : '–'}`).join(', '));
  const firstRam = ev.find((e) => e.k === 'ramwarn'), firstLock = ev.find((e) => e.k === 'lock'), firstBlock = (() => { for (let T = s2.t; T < C + 200; T += 0.25) { const g = tl.stateAt(T).g; for (let i = 0; i < NV; i++) if (g.veh[i * VF] === 5) return T; } return null; })();
  ok('2 stars: roadblocks and grappler runs; 3 stars: searchlight locks', firstRam && firstRam.t > s2.t && firstBlock !== null && firstLock && firstLock.t > s3.t && !ev.some((e) => e.k === 'lock' && e.t < s3.t), `first roadblock ${(firstBlock - C).toFixed(0)} s, first grappler run ${(firstRam.t - C).toFixed(0)} s, first lock ${(firstLock.t - C).toFixed(0)} s`);
  ok('a bot that reads the warnings is never hit', r.stats.stumbles === 0 && !r.stats.over, `${ev.filter((e) => e.k === 'ram').length} grappler runs, ${ev.filter((e) => e.k === 'strike').length} strikes`);
  // ignore the warning: the net takes the rear wheel → stumble, slowed for a second while the cruiser hangs on, then it lets go
  // (take a run where staying in lane does not also mean driving into traffic)
  let t2, ramW, ram1 = null;
  for (const w of ev.filter((e) => e.k === 'ramwarn')) {
    t2 = new Timeline(); t2.load(r.ev.filter((e) => e.t < w.t)); ramW = t2.stateAt(w.t + 0.01).g.polW;      // the length of this warning
    const k = kinds(t2, w.t, w.t + ramW + 0.45 + GAME.ramSlow + 1.3);
    if (!k.includes('crash') && !k.includes('wreck') && !k.includes('over') && !k.includes('stumble:heli') && !k.includes('stumble:slam')) { ram1 = w; break; }
  }
  const hitT = ram1.t + ramW + 0.45, v0 = t2.stateAt(ram1.t).vel, st = t2.stateAt(hitT + 0.3), e2 = kinds(t2, ram1.t, hitT + 0.3);
  const hk = t2.stateAt(ram1.t + ramW + 0.5).g, rel = t2.stateAt(ram1.t + ramW + 0.45 + GAME.ramSlow + 1.2).g;
  ok('ignoring the grappler warning: hooked = a stumble, slowed', e2.includes('ram') && e2.includes('stumble:hook') && policeClose(st.g) && st.vel < v0 * 0.93 && !st.over, `${v0.toFixed(0)} → ${st.vel.toFixed(0)} u/s, events ${e2.filter((k) => k !== 'cell').join(',')}`);
  ok('hooked: the cruiser hangs on our rear wheel, then lets go and drops back', hk.polM === P_HOOK && Math.abs(hk.polZ + HOOK_Z) < 0.4 && rel.polM !== P_HOOK && rel.polZ < -HOOK_Z - 1, `polZ ${hk.polZ.toFixed(2)} while hooked, ${rel.polZ.toFixed(1)} after`);
  // ignore a searchlight lock: fired on → stumble (take a lock where staying in lane does not also mean hitting traffic)
  let e3 = [], lock = null;
  let lockEnd = 0;
  for (const l of ev.filter((e) => e.k === 'lock' && e.pat === 0)) {
    const t3 = new Timeline(); t3.load(r.ev.filter((e) => e.t < l.t));
    lockEnd = t3.stateAt(l.t + 0.01).g.drW + GAME.drStrike + 0.1;
    e3 = kinds(t3, l.t, l.t + lockEnd);
    if (!e3.includes('crash') && !e3.includes('wreck') && !e3.includes('stumble:swipe') && !e3.includes('stumble:hook') && !e3.includes('stumble:slam')) { lock = l; break; }
  }
  const sT = lock.t + lockEnd;
  ok('ignoring the searchlight lock: fired on = a stumble', e3.includes('strike') && e3.includes('stumble:heli'), e3.filter((k) => k !== 'cell').join(','));
  ok('the bust rule applies to police hits too', (() => { const t4 = new Timeline(); t4.load(r.ev.filter((e) => e.t < lock.t)); t4.stateAt(lock.t + 0.2); t4._st.g.lives = 1; return t4.stateAt(sT).over === 2; })());
}

// ── five stars: the interceptor, twin searchlights, the walking barrage, the cruiser that cuts us off, merging traffic; planning ──
{
  const r = play(1000, 300), tl = new Timeline(); tl.load(r.ev);
  const ev = tl.gameEvents(0, C + 300), of = (k, f = () => true) => ev.filter((e) => e.k === k && f(e)), s4 = ev.find((e) => e.k === 'star' && e.n === 4), s5 = ev.find((e) => e.k === 'star' && e.n === 5);
  const ic = of('icwarn'), tell = of('ictell'), slam = of('slam'), twin = of('lock', (e) => e.pat === H_TWIN), walk = of('lock', (e) => e.pat === H_WALK), mir = of('mirror');
  ok('4 stars: the interceptor comes up the shoulder, and signals before it swerves', ic.length >= 3 && ic[0].t >= s4.t && tell.length >= 1 && slam.length === tell.length && tell.every((e, i) => slam[i].t - e.t > GAME.react[1] + GAME.warn - 0.01 && slam[i].lane === e.lane), `${ic.length} visits, ${slam.length} swerves, the first ${(slam[0].t - tell[0].t).toFixed(2)} s after its signal`);
  ok('… on the shoulder it is beside the lanes, not in one', ic.every((e) => { const g = tl.stateAt(e.t + 1.0).g; return g.icM !== I_OFF && Math.abs(Math.abs(g.icX) - GAME.icShoulder) < 1e-6 && Math.sign(g.icX) === e.side; }));
  ok('4 stars: twin searchlights; 5 stars: the walking barrage', twin.length >= 1 && twin[0].t >= s4.t && walk.length >= 1 && walk[0].t >= s5.t && twin.every((e) => Math.abs(e.b - e.lane) === 1), `${twin.length} twin, ${walk.length} barrages`);
  { const w = walk[0], g = tl.stateAt(w.t + 0.01).g, S = heliStrikes(g.drPat, g.drLane, g.drB, g.drW), k = of('strike', (e) => e.t > w.t && e.t < w.t + S[2][2] + 0.05);
    ok('the barrage walks across all three lanes, one at a time, with a gap between', S.length === 3 && S.map((q) => q[0]).sort().join() === '-1,0,1' && Math.abs(S[1][1] - S[0][2] - GAME.walkGap) < 1e-9 && k.length === 3 && k.map((e) => e.lane).join() === S.map((q) => q[0]).join(), `lanes ${S.map((q) => q[0]).join(' → ')}, ${(S[1][1] - S[0][1]).toFixed(2)} s apart`); }
  ok('a cruiser ahead waits to see our lane, then cuts across into it', mir.length >= 2 && mir.every((e) => { const a = tl.stateAt(e.t - 0.01), g = tl.stateAt(e.t + 0.01).g; let hit = false; for (let i = 0; i < NV; i++) { const o = i * VF; if (g.veh[o] === T_BLOCK && g.veh[o + 6] === e.lane && g.veh[o + 7] > 0) hit = true; } return hit && e.lane === a.lane && e.lane !== 0; }), `${mir.length} times`);
  let merges = 0; { const seen = new Set(); for (let T = C + 20; T < C + 300; T += 0.25) { const g = tl.stateAt(T).g; for (let i = 0; i < NV; i++) { const o = i * VF; if ((g.veh[o] === T_CAR || g.veh[o] === T_VAN) && g.veh[o + 6] !== 0 && g.veh[o + 7] > 0 && !seen.has(g.veh[o + 8])) { seen.add(g.veh[o + 8]); merges++; } } } }
  ok('ordinary traffic changes lane too: cars and vans signal and merge into the middle', merges >= 3, `${merges} in five minutes`);
  // the traffic turns on us: vehicles beside our lane cut into it (or into the lane we were about to take), marked as they do
  { const cut = of('cutin'), drift = of('drift'), mine = cut.filter((e) => tl.stateAt(e.t - 0.01).lane === e.lane).length;
    const marked = cut.every((e) => { const g = tl.stateAt(e.t + 0.01).g; for (let i = 0; i < NV; i++) { const o = i * VF; if (g.veh[o] && (g.veh[o + 5] & NASTY) && g.veh[o + 6] !== 0 && g.veh[o + 7] > 0) return true; } return false; });
    ok('vehicles cut in on us on purpose: into our own lane most of the time, else into the lane we need next', cut.length >= 15 && mine >= cut.length * 0.6 && marked, `${cut.length} cut-ins in five minutes, ${mine} into the lane we were in; ${drift.length} other lane changes around us`);
    const lead = (e) => { const st = tl.stateAt(e.t + 0.01), g = st.g; for (let i = 0; i < NV; i++) { const o = i * VF; if (g.veh[o] && (g.veh[o + 5] & NASTY) && g.veh[o + 7] > 0 && g.gt - g.veh[o + 7] < 0.05) return (g.veh[o + 2] - g.gd - g.veh[o + 4] - CAR_HL) / Math.max(1, st.vel - g.veh[o + 3]); } return NaN; };
    const early = cut.filter((e) => e.t < C + 90).map(lead).filter((x) => x === x), late = cut.filter((e) => e.t > C + 200).map(lead).filter((x) => x === x), avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
    ok('… and later in a run they leave it later: less time between the signal and the moment we reach them', early.length >= 2 && late.length >= 4 && avg(late) < avg(early) - 0.3, `${avg(early).toFixed(2)} s in the first 90 s, ${avg(late).toFixed(2)} s after 200 s`); }
  ok('the reaction time a driver is allowed falls with every level, to a floor', reactAt(0) === GAME.react[0] && reactAt(5) < reactAt(0) - 0.15 && reactAt(GAME.lvCap) === GAME.react[1] && GAME.react[1] <= 0.3 && reactAt(30) < reactAt(GAME.lvCap) && reactAt(1000) < reactAt(100) && reactAt(1e9) > GAME.react[3] && GAME.react[3] + GAME.warn > GAME.fairSwitch + 0.1, `${reactAt(0).toFixed(2)} s at level 0, ${reactAt(5).toFixed(2)} at 5, ${reactAt(GAME.lvCap).toFixed(2)} at ${GAME.lvCap}, ${reactAt(40).toFixed(2)} at 40, never under ${GAME.react[3]}`);
  // nothing stops at a top level: past lvCap the game goes on getting harder, the road faster and the score quicker
  { const L = GAME.lvCap, C = GAME.creep, dTop = GAME.gearAt[5] + C[0] * C[1], vTop = GAME.gears[5] + C[1];
    let rising = true; for (let lv = L; lv < 400; lv++) if (!(over(lv + 1) > over(lv))) rising = false;
    ok('past the designed climb every level is harder than the one before, without end, and never reaches the limit', over(L) === 0 && over(L - 5) === 0 && rising && over(1e9) < 1 && Math.abs(over(L + GAME.lvOver) - 0.5) < 1e-9, `${over(L + 10).toFixed(2)} of the way at level ${L + 10}, ${over(60).toFixed(2)} at 60, ${over(200).toFixed(2)} at 200`);
    ok('… lane changes get more sudden too, and still take time', blinkAt(60) < blinkAt(L) && moveAt(60) < moveAt(L) && blinkAt(1e9) > 0.05 && moveAt(1e9) > 0.3);
    const held = (lv) => { const g = freshGame(5, 0, L); g.lvB = lv; g.lvT = 0; g.lvR = 0; return g; };
    const gapAt = (lv) => { const g = held(lv); for (let i = 0; i < 400; i++) stepGame(g, { dt: 1 / 240, x: 0, lane: 0, vel: gameBase(g), brk: 0, nitro: 0 }, []); return g.genU / g.genI; };      // (the road laid out so far, over its rows)
    const g20 = gapAt(L), g40 = gapAt(L + 20), g200 = gapAt(200);
    ok('… the rows of traffic go on closing up', g40 < g20 * 0.95 && g200 < g40 && g200 > g20 * (1 - GAME.dens[2]) * 0.97, `${g20.toFixed(1)} units a row at level ${L}, ${g40.toFixed(1)} at ${L + 20}, ${g200.toFixed(1)} at 200`);
    ok('the road speed has no top: past 550 MPH it goes on rising, steadily', Math.abs(baseAt(dTop) - vTop) < 1e-9 && Math.abs(baseAt(dTop + 1) - baseAt(dTop - 1)) < 0.01 && baseAt(dTop + 50000) > vTop + 25 && baseAt(dTop + 500000) > baseAt(dTop + 400000) + 20 && baseAt(1e9) > 5000,
      `${Math.round(vTop * GAME.mph)} MPH at ${Math.round(dTop / 1000)} km, ${Math.round(baseAt(dTop + 50000) * GAME.mph)} MPH 50 km on, ${Math.round(baseAt(dTop + 500000) * GAME.mph)} MPH 500 km on`);
    { let d = dTop, v0 = baseAt(d); for (let i = 0; i < 20 * 600; i++) d += baseAt(d) * 0.05; ok('… by the same amount every second (creep[2])', Math.abs((baseAt(d) - v0) / 600 - C[2]) < 0.002, `${((baseAt(d) - v0) / 600).toFixed(3)} u/s² over ten minutes`); }
    const a = held(0), b = held(10), c = held(40), fr = freshGame(5, 1, 0);
    ok('the higher the level, the faster the score: lvBonus more for every level, with no top', lvMult(a) === 1 && Math.abs(lvMult(b) - (1 + 10 * GAME.lvBonus)) < 1e-9 && Math.abs(lvMult(c) - (1 + 40 * GAME.lvBonus)) < 1e-9 && lvMult(held(400)) > lvMult(held(399)) && gameMult(c) === lvMult(c) && lvMult(fr) === 1, `×${lvMult(b)} at level 10, ×${lvMult(c)} at 40`);
    const pts = (lv) => { const g = held(lv); g.genU = 1e12; for (let i = 0; i < 240; i++) stepGame(g, { dt: 1 / 240, x: 0, lane: 0, vel: 100, brk: 0, nitro: 0 }, []); return g.score; };
    const p20 = pts(L), p40 = pts(L + 20);      // (both with the four stars their level brings)
    ok('… so the same second of driving is worth that much more', Math.abs(p40 / p20 - lvMult(held(L + 20)) / lvMult(held(L))) < 0.02, `${p20.toFixed(0)} points at level ${L}, ${p40.toFixed(0)} at level ${L + 20}`);
    ok('a run can be started past lvCap (by the tools), at the road speed of lvCap', freshGame(5, 0, 60).lv0 === 60 && startDist(60) === startDist(L));
    let clean = 0; for (const seed of [1000, 8919]) { const r = play(seed, 120, { lv: 150 }); if (!r.stats.over && !r.stats.stumbles) clean++; }
    ok('… and far past it the road is still always passable: the bot drives two minutes at level 150 untouched', clean === 2, `${clean} of 2 runs clean`);
  }
  // every attack is planned: at the moment it is committed a driver still has a way through, with time to see it
  const atk = ev.filter((e) => e.k === 'ramwarn' || e.k === 'lock' || e.k === 'ictell' || e.k === 'cutin');
  const bad = atk.filter((e) => { const st = tl.stateAt(e.t + 0.004), react = reactAt(st.g.gt / GAME.lvEvery); return !wayThrough(threatGrid(st.g, st.vel, { horizon: GAME.fairAhead }), st.lane, react - 0.02, GAME.fairSwitch); });
  ok('every attack leaves a way through that a driver has time to see and take', atk.length > 30 && bad.length === 0, `${atk.length} attacks checked${bad.length ? ', none left at ' + bad.slice(0, 4).map((e) => e.k + '@' + (e.t - C).toFixed(1)).join(' ') : ''}`);
  const w0 = tl.stateAt(of('ramwarn')[0].t + 0.01).g.polW, w1 = tl.stateAt(of('ramwarn').pop().t + 0.01).g.polW;
  ok('warnings get shorter as the threat level rises', w0 > w1 + 0.15 && w1 >= GAME.react[1] + GAME.warn - 1e-9, `${w0.toFixed(2)} s at first, ${w1.toFixed(2)} s after five minutes`);
  ok('pincers: at five stars two units may attack together', of('pincer').length >= 1 && of('pincer').every((e) => e.t >= s5.t), `${of('pincer').length} times`);
  ok('the bot comes through five minutes of it untouched', r.stats.stumbles === 0 && !r.stats.over, `${atk.length} attacks, ${of('dodge').length} dodged`);
  // a hit calls the others off: a lock or a warning still running when we are hit by something else is dropped
  { const g2 = freshGame(5); g2.genU = 1e12; g2.gd = GAME.starAt[4] + 10; const o2 = [], one = () => stepGame(g2, { dt: 1 / 240, x: 0, lane: 0, vel: 100, brk: 0, nitro: 0 }, o2);
    let n = 0; while (!o2.some((e) => e.k === 'lock') && n++ < 240 * 60) one();
    g2.lives = 2; g2.over = 0; g2.stG = 0; g2.inv = 0; g2.polM = 0; g2.ramNext = g2.gt + 9; o2.length = 0;     // (whatever the idle car took while it waited for the lock is undone)
    g2.veh.set([T_CAR, 0, g2.gd + 22, g2.vt, 2.4, 512, 0, 0, 999], 0);      // a car in our lane, reached while the lock is still a warning
    for (let i = 0; i < 300 && !g2.over; i++) one();
    const ks = o2.map((e) => e.k + (e.by ? ':' + e.by : ''));
    ok('a hit calls the other units off: a lock still running is dropped, so one mistake is one life', g2.star >= 3 && ks.includes('stumble:crash') && ks.includes('calloff') && g2.drT < 0 && g2.lives === 1 && !g2.over && !ks.includes('stumble:heli'), ks.filter((k) => !/^(cell|pass|level|star|dodge|go)/.test(k)).slice(-5).join(',')); }
  // ignore an interceptor's signal: it swerves into us
  let hitBy = null;
  for (const e of tell) { const t2 = new Timeline(); t2.load(r.ev.filter((q) => q.t < e.t)); const k = kinds(t2, e.t, e.t + 2.2); if (k.includes('stumble:slam') || k.includes('bust:slam')) { hitBy = k; break; } }
  ok('ignoring the interceptor: slammed = a stumble', !!hitBy, hitBy ? hitBy.filter((k) => k !== 'cell' && k !== 'pass').join(',') : 'never hit');
  // the car accelerates all the way: the road speed rises through the gears without a step, and the revs fall back at each change
  const steps = []; for (let d = 0; d < 9000; d += 10) steps.push(baseAt(d + 10) - baseAt(d));
  const g1 = { gear: 1 }, g2 = { gear: 2 };
  ok('the road speed rises steadily through the gears; the revs climb and fall back at each change', Math.max(...steps) < 0.25 && Math.min(...steps) > 0 && revs(g1, GAME.gears[2] - 0.01) > 0.99 && revs(g2, GAME.gears[2]) < 0.01, `at most ${Math.max(...steps).toFixed(2)} u/s per 10 units`);
}

// ── nitro: charged by the energy cells ──
{
  const tl = fresh(); tl.add('lane', C + 5, { dir: 1 });
  tl.add('turbo', C + 5.5);
  ok('nitro is refused with no charge in stock', tl.turboAt(C + 6) === null && tl.turboReady(C + 6) === 0 && tl.stateAt(C + 6).g.nstock === 0);
  const r = play(11, 300, { nitro: true });
  const t2 = new Timeline(); t2.load(r.ev);
  const ev = t2.gameEvents(0, C + 300), items = ev.filter((e) => e.k === 'charge'), ns = t2.nitros(C + 300);
  ok('the energy charges the nitro, and each charge can be fired', items.length >= 2 && ns.length >= 1 && ns.length <= items.length && r.g.charges === items.length, `${items.length} charges, ${ns.length} fired, ${r.g.nstock} in stock, ${r.g.smash} smashed`);
  {
    // a run that keeps its charges: a charge takes nitroCells cells at level 0 (the first one less: a run starts part charged), a tenth
    // more with every level; three are kept, and after that the cells charge nothing
    const q = play(11, 420, {}), qe = q.tl.gameEvents(0, C + 420), ch = qe.filter((e) => e.k === 'charge'), cellsBy = (t) => qe.filter((e) => e.k === 'cell' && e.t <= t + 1e-9).length;
    const need = ch.map((e, i) => cellsBy(e.t) - (i ? cellsBy(ch[i - 1].t) : 0)), lvMid = ch.map((e, i) => ((i ? ch[i - 1].t : C) + e.t - 2 * C) / 2 / GAME.lvEvery);
    const want = ch.map((e, i) => GAME.nitroCells * Math.min(GAME.nitroLvMax, 1 + GAME.nitroLv * lvMid[i]) * (i ? 1 : 1 - GAME.nitroStart));
    ok('a charge takes nitroCells cells (the first one less: a run starts part charged), more with every level; three are kept', ch.length === GAME.nitroMax && need.every((n, i) => Math.abs(n - want[i]) <= Math.max(4, want[i] * 0.08)) && need[2] > need[1] && q.g.nstock === GAME.nitroMax && q.g.nch === 0 && q.g.cells > cellsBy(ch[2].t) + 20,
      `cells per charge ${need.join(', ')} (expected about ${want.map((w) => w.toFixed(0)).join(', ')}), at ${ch.map((e) => Math.round(e.t - C) + ' s').join(', ')}; ${q.g.cells} cells in all, stock ${q.g.nstock}`);
    ok('no nitro canisters lie on the road any more', !('itm' in q.g) && !qe.some((e) => e.k === 'item'));
    // while a burst burns, cells are counted but charge nothing
    const b0 = ns[0], g0 = t2.stateAt(b0.p + 0.02).g, g1 = t2.stateAt(b0.I + 3.9).g;
    ok('while a burst burns the cells still count but charge nothing', g1.cells >= g0.cells && Math.abs(g1.nch - g0.nch) < 1e-9 && g1.nstock === g0.nstock, `${g1.cells - g0.cells} cells taken in the burst, charge ${g0.nch.toFixed(2)} → ${g1.nch.toFixed(2)}`);
  }
  const n0 = ns[0], st = t2.stateAt(n0.I + 1.0), basev = t2.stateAt(n0.p - 0.1).vel;
  ok('nitro impact lands on the half-beat grid, 0.2–0.45 s after the press', n0.I - n0.p >= 0.2 - 1e-9 && n0.I - n0.p <= 0.45 + 1e-9 && Math.abs(((n0.I - C) / 0.25) - Math.round((n0.I - C) / 0.25)) < 1e-6, `wind-up ${(n0.I - n0.p).toFixed(3)} s`);
  ok('nitro boosts the speed to about 1.85× the cruising speed', st.vel > gameBase(st.g) * 1.65 && st.vel < gameBase(st.g) * 2.0, `${basev.toFixed(0)} → ${st.vel.toFixed(0)} u/s (cruising speed ${gameBase(st.g).toFixed(0)} by then)`);
  // stock: up to three, used one at a time
  const t3 = fresh(); t3.add('lane', C + 5, { dir: 1 }); t3.stateAt(C + 6); t3._st.g.nstock = 2;
  t3.add('turbo', C + 6.1); t3.add('turbo', C + 6.4);
  const a = t3.stateAt(C + 7);
  ok('one charge per burst, bursts cannot overlap', a.g.nstock === 1 && t3.nitros(C + 7).length === 1);
  ok('nitro smashes vehicles and raises the stars', r.g.smash > 0 || ns.length === 0, `${r.g.smash} smashed, max ${r.g.starMax}★`);
}

// ── gears, score, tapes ──
{
  const r = play(5, 120);
  ok('gears engage with distance', r.g.gear >= 3 && r.st.vel > GAME.gears[r.g.gear] - 1, `gear ${r.g.gear + 1} at ${Math.round(r.g.gd)} units, ${r.st.vel.toFixed(0)} u/s`);
  ok('score, cells and overtakes accumulate', r.g.score > 10000 && r.g.cells > 50 && r.g.passed > 40, `score ${Math.round(r.g.score)}, cells ${r.g.cells}, passed ${r.g.passed}`);
  {
    const got = r.tl.gameEvents(0, 1e9).filter((e) => e.k === 'tape').length;
    ok('a run starts with one spare tape', GAME.tapesStart === 1 && fresh().stateAt(C + 2).tapes === 1 && r.st.tapes === Math.min(GAME.tapesMax, 1 + got), `${r.st.tapes} tapes after ${got} found`);
  }
  {
    // … and the next run starts with one again, whatever was spent or found
    const tl = fresh(), oT = tl.stateAt(C + 40).overT; tl.add('revive', oT + 1);
    const spent = tl.stateAt(oT + 3).tapes; let o2 = null; for (let T = oT + 3; T < oT + 60 && !o2; T += 0.25) { const st = tl.stateAt(T); if (st.over) o2 = st.overT; }
    tl.add('home', o2 + 1); tl.add('start', o2 + 2.5); tl.add('skip', o2 + 3.3);
    const st = tl.stateAt(o2 + 5);
    ok('a rewind spends one; the next run has one again', spent === 0 && st.run === 2 && st.tapes === 1 && st.g.tpGot === 0 && tl.phaseAt(o2 + 5).phase === 'cruise', `${spent} left after the rewind, ${st.tapes} at the start of run ${st.run}`);
  }
}

// ── spare tapes on the road ──
{
  // a driver that goes for them: the first after tapeFirst s, the next tapeGap s after it is taken, none while the rack is full
  const r = play(11, 230, { tapes: 1 }), ev = r.tl.gameEvents(0, 1e9), gt = (t) => t - C;
  const outs = ev.filter((e) => e.k === 'tapeout'), gots = ev.filter((e) => e.k === 'tape');
  ok('the first spare tape comes over the horizon tapeFirst seconds into the run', outs.length > 0 && gt(outs[0].t) >= GAME.tapeFirst - 0.01 && gt(outs[0].t) < GAME.tapeFirst + 6, outs.length ? `${gt(outs[0].t).toFixed(1)} s` : 'none');
  ok('driving through it adds it to the rack', gots.length >= 2 && gots[0].n === 2 && gots[1].n === 3 && r.tl.stateAt(gots[0].t + 0.1).tapes === 2, gots.map((e) => `${gt(e.t).toFixed(1)} s → ${e.n}`).join(', '));
  const next = gots.length ? outs.find((e) => e.t > gots[0].t) : null;
  ok('the next one waits tapeGap seconds after the first is taken', !!next && next.t - gots[0].t >= GAME.tapeGap - 0.01 && next.t - gots[0].t < GAME.tapeGap + 8, next ? `${(next.t - gots[0].t).toFixed(1)} s later` : 'none');
  ok('the rack holds tapesMax: once it is full no more are put out', r.st.tapes === GAME.tapesMax && gots.length === GAME.tapesMax - GAME.tapesStart && !outs.some((e) => e.t > gots[gots.length - 1].t) && r.g.tpOn === 0, `${r.st.tapes} tapes, ${outs.length} put out, ${gots.length} taken in ${gt(r.T ?? C + 230).toFixed(0)} s`);
  ok('each one is rarer than the last, up to tapeGapMax', tapeWait(1) === GAME.tapeGap && Math.abs(tapeWait(2) - GAME.tapeGap * GAME.tapeGrow) < 1e-9 && tapeWait(3) > tapeWait(2) && tapeWait(40) === GAME.tapeGapMax, [1, 2, 3, 4, 5, 6].map((n) => tapeWait(n).toFixed(0)).join(' · ') + ' s');
  // it never sits under a vehicle (like the cells, it slides to a clear lane or fades), and it is taken only by driving through it
  { const tl = new Timeline(); tl.load(r.ev); let under = 0, seen = 0, far = 0;
    for (let T = C + 28; T < C + 140; T += 1 / 30) { const st = tl.stateAt(T), g = st.g; if (g.tpOn !== 1) continue; seen++;
      for (let i = 0; i < NV; i++) { const o = i * VF, ty = g.veh[o]; if (ty && Math.abs(g.veh[o + 2] - g.tpZ) < 2.2 && Math.abs(g.veh[o + 1] - g.tpX) * 5 < HALF_W[ty] + 0.5) under++; } }
    for (const e of gots) { const a = tl.stateAt(e.t - 1 / 60); if (Math.abs(a.x - a.g.tpX * 5) > 2.1 || Math.abs(a.g.tpZ - a.g.gd) > 5) far++; }
    ok('a tape on the road never sits under a vehicle, and is taken only by driving through it', seen > 60 && under === 0 && far === 0, `${seen} frames with a tape on the road, ${under} under a vehicle`); }
  // a tape driven past comes round again; the wait for the next one only grows when one is taken
  { const p = play(11, 80), e2 = p.tl.gameEvents(0, 1e9), o2 = e2.filter((e) => e.k === 'tapeout'), g2 = e2.filter((e) => e.k === 'tape');
    const missed = o2.filter((o, i) => o2[i + 1] && !g2.some((g) => g.t > o.t && g.t < o2[i + 1].t));
    ok('a tape driven past comes round again tapeMiss seconds later', missed.length > 0 && missed.every((o) => { const nx = o2[o2.indexOf(o) + 1].t - o.t; return nx > GAME.tapeMiss && nx < GAME.tapeMiss + 12; }), `${o2.length} put out, ${g2.length} taken by a driver who does not go for them`); }
  // a tape taken in the seconds a rewind undoes stays taken: it is not on the road a second time
  // (the driver takes its first tape; a second later a car is put in its way on its last life, and the crash is rewound)
  { const tp = gots[0], tl = new Timeline(); tl.load(r.ev.filter((e) => e.t <= tp.t + 1));
    tl.stateAt(tp.t + 1.2);
    { const st = tl._st, g = st.g, o = (NV - 1) * VF; g.lives = 1; g.inv = 0; g.stG = 0;
      g.veh.fill(0, o, o + VF); g.veh[o] = T_CAR; g.veh[o + 1] = st.lane; g.veh[o + 2] = g.gd + 3; g.veh[o + 3] = g.vt; g.veh[o + 4] = 2.4; g.veh[o + 5] = (st.lane + 1) << 9; g.veh[o + 8] = g.nid++; }
    let st = tl.stateAt(tp.t + 2.2); const overT = st.overT, over = st.over, had = st.tapes;
    tl.add('revive', overT + 1);
    const a = tl.stateAt(overT + 1 + GAME.reviveHold + 0.2), again = (() => { tl.stateAt(overT + 12); return tl.gameEvents(overT + 1, overT + 12).filter((e) => e.k === 'tape' || e.k === 'tapeout').length; })();
    ok('a tape taken in the seconds a rewind undoes stays taken (the rack keeps it, the road does not offer it twice)', over && overT - tp.t < 2.5 && a.g.gt < tp.t - C && had === 2 && a.tapes === 1 && a.g.tpGot === 1 && a.g.tpOn === 0 && again === 0 && a.g.tpAt - (tp.t - C) > GAME.tapeGap - 0.5,
      `crash ${(overT - tp.t).toFixed(2)} s after the tape; ${had} → ${a.tapes} in the rack, next one due ${(a.g.tpAt - a.g.gt).toFixed(0)} s on`); }
  // free cruise has none
  { const g = freshGame(3, 1), out = []; for (let i = 0; i < 240 * 50; i++) stepGame(g, { dt: 1 / 240, x: 0, lane: 0, vel: 60, nitro: false, tapes: 0 }, out); ok('free cruise: no spare tapes', !out.some((e) => e.k === 'tape' || e.k === 'tapeout') && g.tpOn === 0); }
}

// ── pickups never sit under a vehicle: they slide to a clear lane (or the cells in the way fade out where they are) ──
{
  let hits = 0, frames = 0, slid = 0;
  for (const seed of [5, 1000, 8919, 72271]) {
    const r = play(seed, 150, { nitro: seed === 5, seek: seed === 5 });
    for (let T = C + 0.1; T < C + 150; T += 1 / 30) {
      const st = r.tl.stateAt(T); if (st.over) break;
      const h = overlaps(st.g); hits += h.length; frames++;
      for (let i = 0; i < NC; i++) if (st.g.cel[i * CF] && st.g.cel[i * CF + 5] !== Math.round(st.g.cel[i * CF + 1]) ) slid++;
    }
  }
  ok('pickups never overlap a vehicle (they move out of the way)', hits === 0 && slid > 0, `${hits} overlaps in ${frames} frames · ${slid} frames with a line of cells sliding across`);
}

// ── free mode (?free=1): no traffic, no police attacks, never over, a nitro charge every 7 s ──
{
  const tl = fresh(7, { free: 1 });
  const st = tl.stateAt(C + 60);
  ok('free mode: no traffic and no game over', st.over === 0 && [...st.g.veh].every((v, i) => i % VF !== 0 || v === 0) && st.g.gd > 2500 && !kinds(tl, 0, C + 60).some((k) => k === 'ramwarn' || k === 'lock'));
  tl.add('turbo', C + 61);
  ok('free mode: nitro available, refilled 7 s after use', tl.turboAt(C + 61.5) !== null && tl.turboReady(C + 63) === 0 && tl.turboReady(C + 61 + 7.3) === 1);
}

// ── traffic that drives: steering curves, the rolling roadblock, the weaving cruiser ──
{
  const r = play(31337, 200), tl = new Timeline(); tl.load(r.ev);
  const H = 0.02;
  const record = (tl, log = new Map()) => {              // every vehicle's track, sampled 50 times a second
  for (let T = C + 4; T < C + 200; T += H) {
    const st = tl.stateAt(T), g = st.g, lr = laneRate(g, st.vel); if (st.over) break;
    for (let i = 0; i < NV; i++) { const o = i * VF; if (!g.veh[o]) continue; const id = g.veh[o + 8]; if (!log.has(id)) log.set(id, []); log.get(id).push({ T, gt: g.gt, id, type: g.veh[o], lane: g.veh[o + 1], home: ((g.veh[o + 5] >> 9) & 3) - 1, dz: g.veh[o + 2] - g.gd, vt: g.vt, lr, base: gameBase(g), v: g.veh[o + 3], hl: g.veh[o + 4], fl: g.veh[o + 5], a: g.veh[o + 6], b: g.veh[o + 7], bl: g.veh[o + 9], mt: g.veh[o + 10], lv: g.gt / GAME.lvEvery }); }
  }
  return [...log.values()]; };
  const tracks = record(tl), of = (type) => tracks.filter((t) => t[0].type === type && t[0].dz > 200 && t[t.length - 1].dz < 0);
  const cars = tracks.filter((t) => t[0].type < T_TAXI && t.length > 50);
  const ahead = cars.flatMap((t) => t.filter((q) => q.dz > 0)), mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const byLane = [-1, 0, 1].map((l) => mean(ahead.filter((q) => q.a === 0 && q.home === l).map((q) => q.v - q.vt)));
  ok('traffic keeps pace with the road: 46 % of our cruising speed, each vehicle within 2.5 of its lane\'s speed',
    cars.length > 100 && ahead.every((q) => Math.abs(q.v - q.vt - laneV(q.lane) * q.lr) < 2.5 && Math.abs(q.vt - GAME.trafficK * q.base) < GAME.trafficK * 13),   // it eases up to each new gear: never more than one gear step (12 u/s) behind
    `${cars.length} vehicles tracked, ${Math.min(...ahead.map((q) => q.v)).toFixed(1)} … ${Math.max(...ahead.map((q) => q.v)).toFixed(1)} u/s over the run`);
  ok('each lane has its own speed: the left lane overtakes the middle, the middle overtakes the right', Math.abs(byLane[0] - GAME.laneDv) < 0.3 && Math.abs(byLane[1]) < 0.3 && Math.abs(byLane[2] + GAME.laneDv) < 0.3, `left ${byLane[0].toFixed(2)}, middle ${byLane[1].toFixed(2)}, right ${byLane[2].toFixed(2)} u/s against the middle lane`);
  // … and still every row is lined up when we reach it: two vehicles spawned as one row pass us within a car's length of each other
  const lineUp = (cars) => {
    const rowsOf = new Map(); for (const t of cars) { const k = t[0].T.toFixed(2); if (!rowsOf.has(k)) rowsOf.set(k, []); rowsOf.get(k).push(t); }
    // (two that were spawned together, in different lanes)
    const pairs = [...rowsOf.values()].filter((r) => r.length === 2 && r[0][0].home !== r[1][0].home && r.every((t) => t[0].dz > 200 && t[t.length - 1].dz < 0 && t[0].type < 3) && r[1].some((x) => x.T === r[0].find((y) => y.dz < 0).T));
    const gaps = pairs.map(([a, b]) => { const q = a.find((x) => x.dz < 0), w = b.find((x) => x.T === q.T); return Math.abs(q.dz - w.dz); });
    return { n: pairs.length, gap: Math.max(...gaps), min: Math.min(...gaps), early: mean(pairs.map(([a, b]) => Math.abs(a[0].dz - b[0].dz))) };
  };
  // (measured on a run in which nobody changes lane: a vehicle that does takes up its new lane's speed, and leaves its row)
  const live = { flow: GAME.flow, cut: GAME.cut }; Object.assign(GAME, { flow: [1e9, 1e9, 0], cut: [1e9, 1e9, 0] });
  const rs = play(31337, 200), ts = new Timeline(); ts.load(rs.ev);
  const lu = lineUp(record(ts).filter((t) => t[0].type < T_TAXI && t.length > 50));
  const span = 2 * GAME.stagger[1] + 2 * GAME.breathe + 0.5, least = 2 * GAME.stagger[0] - 2 * GAME.breathe - 2;
  ok('rows of mixed lanes close up as we reach them, but nobody drives abreast: the two are staggered by 2 to 16.5 units', lu.n >= 8 && lu.gap < span && lu.min > least && lu.early > 8, `${lu.n} two-vehicle rows: ${lu.early.toFixed(0)} apart on average when they appear, ${lu.min.toFixed(1)} to ${lu.gap.toFixed(1)} as we pass`);
  // … whatever our speed on the way in: a run with nitro bursts
  const rn = play(2024, 150, { nitro: true, seek: true }), tn = new Timeline(); tn.load(rn.ev);
  const ln = lineUp(record(tn).filter((t) => t[0].type < T_TAXI && t.length > 20));
  ok('the same holds when we arrive early in a nitro burst', ln.n >= 4 && ln.gap < span + 2.5, `${ln.n} rows, ${ln.gap.toFixed(1)} apart at most`);
  Object.assign(GAME, live);
  // a taxi steers across: a sine ramp, so it leaves and arrives with no sideways speed, and it is across before we get there
  // (the wander across the lane is taken out: what is left is the lane change itself)
  const steerOf = (t) => t.map((q) => ({ ...q, x: q.lane - sway(q.type, q.id, q.gt, q.lv) }));
  const movers = (type) => of(type).map(steerOf).map((t) => { const m = t.filter((q, i) => i > 0 && Math.abs(q.x - t[i - 1].x) > 1e-7), sp = m.map((q) => Math.abs(q.x - t[t.indexOf(q) - 1].x) / H); return { t, m, sp, mt: m.length ? m[0].mt : 0, end: m[m.length - 1], hit: t.find((q) => q.dz < q.hl + CAR_HL) }; }).filter((x) => x.m.length && x.hit);
  const taxis = movers(T_TAXI), others = [...movers(T_CAR), ...movers(T_VAN)];
  // (each sample against the move it belongs to: a vehicle may change lane more than once, each time as quick as the level then makes it)
  const smooth = (x) => x.sp[0] < 0.2 && x.sp[x.sp.length - 1] < 0.2 && x.m.every((q, i) => x.sp[i] < 2 / q.mt * 1.08) && Math.max(...x.sp) > 2 / Math.max(...x.m.map((q) => q.mt)) * 0.88;
  ok('a taxi steers across its lane: no sideways speed at either end, never faster than 2 lanes ÷ the move, across at least 0.25 s before we arrive',
    taxis.length >= 3 && taxis.every((x) => smooth(x) && x.hit.T - x.end.T > 0.25),
    `${taxis.length} taxis; fastest ${Math.max(...taxis.map((x) => Math.max(...x.sp))).toFixed(2)} lanes/s; in lane ${Math.min(...taxis.map((x) => x.hit.T - x.end.T)).toFixed(2)} s or more before we reach it`);
  ok('the traffic is alive: cars and vans change lane all the time, steered the same way, and are across before we arrive',
    others.length >= 30 && others.every((x) => smooth(x) && x.hit.T - x.end.T > 0.2), `${others.length} lane changes by cars and vans in 200 s; in lane ${Math.min(...others.map((x) => x.hit.T - x.end.T)).toFixed(2)} s or more before we reach them`);
  { const first = others.filter((x) => x.m[0].lv < 2), late = others.filter((x) => x.m[0].lv > 7), avg = (a, f) => a.reduce((s, x) => s + f(x), 0) / a.length;
    ok('lane changes get more sudden as the level rises: a shorter signal, a quicker move', first.length > 0 && late.length > 3 && avg(late, (x) => x.m[0].bl) < avg(first, (x) => x.m[0].bl) - 0.1 && avg(late, (x) => x.mt) < avg(first, (x) => x.mt) - 0.06, `signal ${avg(first, (x) => x.m[0].bl).toFixed(2)} → ${avg(late, (x) => x.m[0].bl).toFixed(2)} s, move ${avg(first, (x) => x.mt).toFixed(2)} → ${avg(late, (x) => x.mt).toFixed(2)} s`); }
  { const base = (lv) => { let m = 0; for (let t = 0; t < 30; t += 0.05) m = Math.max(m, Math.abs(sway(T_CAR, 7, t, lv) - jink(7, t))); return m * 5; };
    ok('everyone wanders across their lane, further as the level rises', base(0) > 0.15 && base(10) > base(0) * 2.5 && base(30) <= GAME.sway[2] * 5 + 1e-9, `${base(0).toFixed(2)} units at level 0, ${base(10).toFixed(2)} at level 10, ${base(30).toFixed(2)} at most`);
    // … and now and then one swerves hard and straight back: more of them later, never far enough to touch a car in the next lane
    const share = (t0) => { let on = 0, n = 0, m = 0; for (let id = 1; id < 300; id++) for (let t = t0; t < t0 + 20; t += 0.02) { const j = Math.abs(jink(id, t)); if (j > 0.05) on++; n++; m = Math.max(m, Math.abs(sway(T_CAR, id, t, t / GAME.lvEvery))); } return [on / n, m * 5]; };
    const [s0] = share(5), [s1, m1] = share(300), J = GAME.jink;
    ok('random swerves: a few at first, many more later, and never within reach of the next lane', s0 > 0.002 && s1 > s0 * 4 && m1 <= (GAME.sway[2] + J.amp[2]) * 5 + 1e-9 && m1 + HALF_W[T_VAN] + CAR_HW < 5 - 0.6, `${(100 * s0).toFixed(1)} % of the time at the start, ${(100 * s1).toFixed(1)} % after five minutes; at most ${m1.toFixed(2)} units off the lane centre`); }
  // a rolling roadblock: cruisers that drive with the traffic and brake as we come up
  const blocks = of(T_BLOCK), ev = tl.gameEvents(0, C + 200);
  const braking = blocks.filter((t) => !t.some((q) => q.fl & STEADY)), steady = blocks.filter((t) => t[0].fl & STEADY && t[0].a === 0);
  ok('a rolling roadblock drives with the traffic and brakes as we come up to it',
    braking.length >= 4 && braking.every((t) => t.filter((q) => q.dz > 150).every((q) => Math.abs(q.v - q.vt - laneV(q.lane) * q.lr) < 1) && Math.abs(Math.min(...t.filter((q) => q.dz > 0).map((q) => q.v - q.vt - laneV(q.lane) * q.lr)) + GAME.blockSlow) < 0.3) && ev.some((e) => e.k === 'block'),
    `${braking.length} cruisers, each down to ${GAME.blockSlow} u/s under its lane's speed`);
  ok('… unless one of its cruisers is crossing over: that pair holds its speed', steady.every((t) => t.filter((q) => q.dz > 0).every((q) => Math.abs(q.v - q.vt - laneV(q.lane) * q.lr) < 1)), `${steady.length} such cruisers`);
  // a weaving cruiser: swings between two lanes, then takes one in good time and stays in it
  const weavers = of(T_WEAVE).map((t) => { const i = t.findIndex((q) => q.fl & COMMIT), hit = t.find((q) => q.dz < q.hl + CAR_HL); const pre = t.slice(0, i), post = t.filter((q) => q.T > t[i].T + 0.7 && q.dz > -5); return { pre, post, lead: hit.T - t[i].T, range: Math.max(...pre.map((q) => Math.abs(q.lane))) - Math.min(...pre.map((q) => Math.abs(q.lane))), jump: Math.max(...t.map((q, k) => (k ? Math.abs(q.lane - t[k - 1].lane) : 0))) }; });
  ok('a weaving cruiser swings across two lanes, then takes one at least a second before we reach it and stays there',
    weavers.length >= 3 && ev.some((e) => e.k === 'weave') && weavers.every((x) => x.range > 0.95 && x.lead > 1.0 && x.jump < 0.08 && x.post.length > 5 && x.post.every((q) => Math.abs(q.lane - Math.round(q.lane)) < 0.04 && Math.round(q.lane) === Math.round(x.post[0].lane))),
    `${weavers.length} cruisers; lane taken ${Math.min(...weavers.map((x) => x.lead)).toFixed(2)} s or more ahead`);
  ok('the bot gets past all of it without a touch', r.stats.stumbles === 0 && !r.stats.over);
  // the warning is timed for full speed: a taxi signals no nearer when we come up slowed (after a hit) than flat out
  const sigGap = (vel) => {
    const g = freshGame(5); g.genU = 1e12; g.veh.set([T_TAXI, 0, 120, g.vt, 2.4, 512, 1, 0, 1], 0);   // close enough to be reached in first gear either way
    for (let i = 0, out = []; i < 240 * 120; i++) { stepGame(g, { dt: 1 / 240, x: -5, lane: -1, vel, nitro: 0 }, out); if (g.veh[7] > 0) return g.veh[2] - g.gd; }
    return -1;
  };
  const gapA = sigGap(GAME.gears[0]), gapB = sigGap(GAME.gears[0] * GAME.ramSlowMul);
  ok('being slowed on the way in does not shorten a taxi\'s warning: it signals no nearer', gapB > 0 && gapB > gapA - 1 && gapB < gapA + 6, `signals ${gapA.toFixed(0)} units out at full speed, ${gapB.toFixed(0)} when slowed`);
}

// ── pause: the game clock stops (VCR pause), the car halts, inputs are ignored; resume carries on ──
{
  const tl = fresh(); tl.add('pause', C + 4, { on: true });
  const a = tl.stateAt(C + 5), gt1 = a.g.gt, gd1 = a.g.gd;
  tl.add('lane', C + 6, { dir: 1 }); tl.add('turbo', C + 6.5);
  const b = tl.stateAt(C + 10);
  ok('pause: game clock and traffic stop, the car halts, inputs are ignored', b.paused === 1 && b.g.gt === gt1 && Math.abs(b.g.gd - gd1) < 1e-9 && Math.abs(b.vel) < 0.5 && b.lane === 0 && !b.over, `game time ${b.g.gt.toFixed(2)} s after 6 s paused`);
  tl.add('pause', C + 11, { on: false });
  const t0 = fresh().stateAt(C + 40).overT - C;                   // the same hands-off run without a pause
  const c = tl.stateAt(C + 11 + t0 + 3);
  // (pulling away again changes the speed the car meets the traffic at, and the traffic reacts to that, so the two runs need not end at the same moment)
  const d = tl.stateAt(C + 11.6);
  ok('resume: the run continues from where it stopped', d.paused === 0 && !d.over && d.g.gt > gt1 && d.g.gt < gt1 + 0.7 && d.g.gd > gd1 && c.paused === 0 && c.over !== 0 && Math.abs(c.overT - (C + 11) - (t0 - 4)) < 4, `the run ends ${(c.overT - C - 11).toFixed(2)} s after resuming (4.0 s were driven before the pause, ${t0.toFixed(2)} s without one)`);
}

// ── the smash chain, police thrown off in a nitro burst, and where the points came from ──
{
  const { scenarios } = await import('./juice.mjs');
  const { gameMult, I_FLUNG, I_LEAVE, P_WARN, P_CHARGE } = await import('../js/game.js');
  const S = scenarios(['chain', 'fling', 'outrun', 'results']);
  const load = (ev) => { const tl = new Timeline(); tl.load(ev); return tl; };
  // the chain
  {
    const sc = S.chain, tl = load(sc.ev), ev = tl.gameEvents(sc.at[0] - 0.01, sc.end + 0.01), links = ev.filter((e) => e.k === 'smash' || e.k === 'shove'), end = ev.find((e) => e.k === 'chainend');
    ok('a smash chain: every vehicle rammed in a nitro burst is a link, numbered in order', links.length >= 3 && links.every((e, i) => e.n === i + 1), `${links.length} links: ${links.map((e) => e.n).join(' ')}`);
    const want = links.map((e) => { const m = gameMult(tl.stateAt(e.t - 0.004).g); return GAME.ptsSmash * (e.k === 'shove' ? GAME.takedownMul : GAME.smashMul[e.type]) * (1 + GAME.chainStep * (Math.min(e.n, GAME.chainCap) - 1)) * m; });
    ok('each link pays more than the last: the base × what it was × (1 + ½ per link), with the multiplier', links.every((e, i) => Math.abs(e.pts - want[i]) <= Math.max(2, want[i] * 0.02)), links.map((e, i) => `${e.pts}/${Math.round(want[i])}`).join(' '));
    ok('the chain is banked chainWin s after its last link, for the sum of its links', end && end.n === links.length && Math.abs(end.pts - links.reduce((a, e) => a + e.pts, 0)) <= links.length && Math.abs(end.t - links[links.length - 1].t - GAME.chainWin) < 0.02, end ? `×${end.n}, ${end.pts} pts, ${(end.t - links[links.length - 1].t).toFixed(2)} s after the last link` : 'no chainend');
    const a = tl.stateAt(links[links.length - 1].t + 0.5).g, b = tl.stateAt(end.t + 0.5).g;
    ok('while it runs the state carries it; afterwards it is cleared and the best chain is kept', a.chain === links.length && a.chainPts > 0 && b.chain === 0 && b.chainPts === 0 && b.chainBest >= links.length, `chain ${a.chain} → ${b.chain}, best ${b.chainBest}`);
    const gaps = links.slice(1).map((e, i) => e.t - links[i].t);
    ok('(every link came within the window of the one before)', gaps.every((d) => d <= GAME.chainWin + 1e-6), gaps.map((d) => d.toFixed(2)).join(' '));
  }
  // the interceptor
  {
    const sc = S.fling, tl = load(sc.ev), t = sc.at[0], ev = tl.gameEvents(sc.tell, t + 4);
    const sh = ev.filter((e) => e.k === 'shove'), b = tl.stateAt(t - 0.01).g, a = tl.stateAt(t + 0.3).g, late = tl.stateAt(t + 3).g;
    ok('an interceptor that swerves into us in a nitro burst is thrown off the road: once, away from us, out of action for icOut s',
      sh.length === 1 && sh[0].ic === 1 && a.icM === I_FLUNG && Math.sign(a.icX - b.icX) === sh[0].dir && Math.abs(a.icX - b.icX) > 0.8 && late.icM === I_OFF && late.icNext >= b.gt + GAME.icOut - 0.1 && !tl.stateAt(t + 3).over && a.lives === 2,
      `${sh.length} shove, x ${b.icX.toFixed(2)} → ${a.icX.toFixed(2)} lanes in 0.3 s (dir ${sh[0] && sh[0].dir}), next no sooner than ${(late.icNext - b.gt).toFixed(1)} s on`);
    ok('… it is a link in the chain, pays the takedown rate and counts as a police unit wrecked', sh[0].n >= 1 && sh[0].pts > 0 && a.takedown === b.takedown + 1 && a.smash === b.smash + 1 && a.score - b.score >= sh[0].pts, `link ${sh[0].n}, ${sh[0].pts} pts`);
    ok('… and no stumble, swipe or second shove follows from it', !ev.some((e) => e.k === 'stumble' || e.k === 'swipe') && tl.gameEvents(t + 0.001, t + 3).every((e) => e.k !== 'shove'));
  }
  {
    const sc = S.outrun, tl = load(sc.ev), t = sc.at[0], a = tl.stateAt(t + 0.02).g, z0 = a.icZ, b = tl.stateAt(t + 0.6).g;
    ok('an interceptor riding level is left behind when the nitro fires: it drops away fast and attacks nothing', a.icM === I_LEAVE && b.icZ < z0 - 20 && !tl.gameEvents(t, t + 5).some((e) => e.k === 'ictell' || e.k === 'slam'), `z ${z0.toFixed(1)} → ${b.icZ.toFixed(1)} in 0.6 s`);
  }
  // the pursuit car cannot follow a nitro burst
  {
    let found = null;
    for (const seed of [5, 9, 21, 33, 47, 58]) {
      const r = play(seed, 80, { seek: true, lv: 5 }), w = r.tl.gameEvents(0, 1e9).find((e) => e.k === 'ramwarn' && r.tl.stateAt(e.t).g.nstock > 0);
      if (w) { found = { ev: [...r.ev.filter((e) => e.t <= w.t + 0.3), { type: 'turbo', t: +(w.t + 0.3).toFixed(3) }], t: w.t }; break; }
    }
    const tl = load(found.ev), ev = tl.gameEvents(found.t, found.t + 6), g1 = tl.stateAt(found.t + 0.4).g, g2 = tl.stateAt(found.t + 2.5).g;
    ok('a grappler run is called off when the nitro fires, and the pursuit car falls far behind for the burst', ev.some((e) => e.k === 'outrun' && e.who === 'pol') && !ev.some((e) => e.k === 'ram' || (e.k === 'stumble' && e.by === 'hook')) && g1.polM !== P_WARN && g1.polM !== P_CHARGE && g2.polZ < -(GAME.polFar + GAME.polDrop * 0.7),
      `${ev.filter((e) => e.k === 'outrun').length} outrun, pursuit car at ${g2.polZ.toFixed(1)} two seconds into the burst (usually ${-GAME.polFar})`);
    ok('no burst of repeated shoves or heat from one contact', ev.filter((e) => e.k === 'shove').length <= 1);
  }
  // where the points came from
  {
    const sc = S.results, tl = load(sc.ev), g = tl.stateAt(sc.at[0] + 0.5).g, sum = g.pD + g.pP + g.pN + g.pS + g.pG + g.pC + g.pF;
    const all = tl.gameEvents(0, sc.at[0] + 0.5), n = (k) => all.filter((e) => e.k === k).length;
    ok('the score is the sum of its parts: distance, passes, close calls, smashes, dodges, pickups, slipstream', Math.abs(sum - g.score) < 1e-6 * Math.max(1, g.score) && g.pD > 0 && g.pS > 0, `${Math.round(g.score)} = ${[g.pD, g.pP, g.pN, g.pS, g.pG, g.pC, g.pF].map(Math.round).join(' + ')}`);
    ok('the counts on the results screen match what happened', g.cells === n('cell') && g.charges === n('charge') && g.bursts === n('nitro') && g.smash === n('smash') + all.filter((e) => e.k === 'shove' && e.ic).length && g.chainBest === Math.max(0, ...all.filter((e) => e.k === 'chainend').map((e) => e.n)),
      `${g.cells} cells, ${g.charges} charges, ${g.bursts} bursts, ${g.smash} smashed, best chain ×${g.chainBest}, ${g.takedown} police`);
    ok('the run ends with its chain closed', g.chain === 0 && tl.stateAt(sc.at[0] + 0.5).over !== 0);
  }
}

// ── the pace of the threat level (a difficulty algorithm's 'pace' event) ──
{
  const { lvOf } = await import('../js/game.js');
  const base = play(4242, 80, { nitro: true }), at = (ev, T) => { const t = new Timeline(); t.load(ev); return t.stateAt(T); };
  const T1 = C + 30, T2 = C + 70, b1 = at(base.ev, T2);
  ok('with no pace event the level climbs one every lvEvery seconds, as before', Math.abs(lvOf(b1.g) - b1.g.gt / GAME.lvEvery) < 1e-9, `level ${lvOf(b1.g).toFixed(2)} at ${b1.g.gt.toFixed(1)} s`);
  const hold = at([...base.ev, { type: 'pace', t: T1, rate: 0 }], T2), g0 = at(base.ev, T1).g;
  ok('pace 0 holds the level where it was', Math.abs(lvOf(hold.g) - lvOf(g0)) < 0.01 && hold.g.lvN === Math.floor(lvOf(g0)), `${lvOf(g0).toFixed(2)} → ${lvOf(hold.g).toFixed(2)}`);
  const fast = at([...base.ev, { type: 'pace', t: T1, rate: 2 }], T1 + 20), gf = fast.g;
  ok('pace 2 climbs twice as fast from that moment, with no jump', Math.abs(lvOf(gf) - (lvOf(g0) + 2 * (gf.gt - g0.gt) / GAME.lvEvery)) < 0.02, `${lvOf(g0).toFixed(2)} → ${lvOf(gf).toFixed(2)} in ${(gf.gt - g0.gt).toFixed(1)} s`);
  const down = at([...base.ev, { type: 'pace', t: T1, rate: -1 }], T1 + 20), gd = down.g;
  ok('a negative pace brings the level back down, with no jump', Math.abs(lvOf(gd) - (lvOf(g0) - (gd.gt - g0.gt) / GAME.lvEvery)) < 0.02 && gd.lvN === Math.floor(lvOf(gd)), `${lvOf(g0).toFixed(2)} → ${lvOf(gd).toFixed(2)} in ${(gd.gt - g0.gt).toFixed(1)} s`);
  const floor = at([...base.ev, { type: 'pace', t: T1, rate: -9 }], T2), up = at([...base.ev, { type: 'pace', t: T1, rate: -9 }, { type: 'pace', t: T2, rate: 1 }], T2 + 20);
  ok('… at four levels in twenty seconds at the fastest, and never under 0; from there it climbs again', floor.g.lvR === -4 && lvOf(floor.g) === 0 && floor.g.lvN === 0 && Math.abs(lvOf(up.g) - (up.g.gt - floor.g.gt) / GAME.lvEvery) < 0.02, `${lvOf(floor.g)} → ${lvOf(up.g).toFixed(2)}`);
  { const t = new Timeline(); t.load([...base.ev, { type: 'pace', t: T1, rate: -4 }]); t.stateAt(T2); const lv = t.gameEvents(T1, T2).filter((e) => e.k === 'level');
    ok('a level on the way down is told apart from a level reached (no alarm for it)', lv.length >= 1 && lv.every((e) => e.up === 0) && t.gameEvents(0, T1).filter((e) => e.k === 'level').every((e) => e.up === 1), `${lv.length} down`); }
  { // the level thrown up and down late in a run: the traffic's wander must keep turning at its rate for the level (what the forecast reckons with)
    const { sway, jink } = await import('../js/game.js'), long = play(4242, 200, { nitro: true }), flips = []; for (let t = 150, k = 0; t < 195; t += 5, k++) flips.push({ type: 'pace', t: C + t, rate: k % 2 ? -4 : 4 });
    const t = new Timeline(); t.load([...long.ev, ...flips]); let worst = 0, naive = 0, prev = null;
    for (let T = C + 150; T < C + 195; T += 1 / 60) { const g = t.stateAt(T).g, lv = lvOf(g), cur = [g.gt, sway(1, 3, g.gt, lv, 0, g.lv0, g.swX) - jink(3, g.gt, 0, g.lv0), sway(1, 3, g.gt, lv, 0, g.lv0, 0) - jink(3, g.gt, 0, g.lv0), lv];
      if (prev && cur[0] > prev[0]) { const dt = cur[0] - prev[0], top = Math.min(GAME.sway[2], GAME.sway[0] + GAME.sway[1] * Math.max(lv, prev[3])) * (1.1 + 0.17 * 3) * (1 + GAME.swayRate * Math.min(GAME.lvCap, Math.max(lv, prev[3]))) + GAME.sway[1] * 0.2; worst = Math.max(worst, Math.abs(cur[1] - prev[1]) / dt / top); naive = Math.max(naive, Math.abs(cur[2] - prev[2]) / dt / top); }
      prev = cur; }
    ok('with the level thrown up and down late in a run the wander still turns at its rate for the level', worst <= 1.02 && naive > 1.3, `fastest ${worst.toFixed(2)} × its rate (${naive.toFixed(2)} × without the correction)`);
    const plain = new Timeline(); plain.load(long.ev); const gp = plain.stateAt(C + 190).g;
    ok('… and with no pace event there is no correction at all (the game as it was)', gp.swX === 0 && gp.swOn === 0);
  }
  const ev = [...base.ev, { type: 'pace', t: T1, rate: 1.5 }], a = new Timeline(), b = new Timeline(); a.load(ev); b.load(ev); b.stateAt(C + 50); b.stateAt(C + 10);
  ok('a pace event replays deterministically', sig(a.stateAt(T2)) === sig(b.stateAt(T2)));
}
// ── a nitro burst at any road speed: it dies away in the same time, so the car is back at its road speed when it can be hit again ──
{
  // (a free cruise with the road speed hurried four times over: 360 MPH after half a minute, past 2,000 MPH after twenty.
  // What a burst adds grows with the road speed, and it has to be shed as fast in proportion: it used to be shed at a fixed
  // rate, which was enough up to the 550 MPH the game once stopped at; at 1,800 MPH the car was still a fifth too fast when
  // the second in which nothing can touch it was over.)
  const { TURBO } = await import('../js/cue.js'), tl = fresh(7, { free: 1 }), rows = []; tl.add('speed', C + 0.2, { rate: 4 });
  for (const t of [30, 100, 400, 900, 1200]) {
    tl.add('turbo', C + t); const tb = tl.turboAt(C + t + 1);
    const hit = tl.stateAt(tb.I + TURBO.sustain + TURBO.recover * GAME.nitroTail + GAME.nitroGrace), end = tl.stateAt(tb.p + TURBO.cooldown + 0.05);
    rows.push([gameBase(hit.g) * GAME.mph, hit.vel / gameBase(hit.g), end.vel / gameBase(end.g)]);
  }
  ok('at any road speed a nitro burst is over when the car can be hit again: within 1 % of its road speed, at 360 MPH and at 2,200 alike', rows[0][0] < 400 && rows.at(-1)[0] > 2000 && rows.every((r) => r[1] > 1 && r[1] < 1.012 && r[2] < 1.008) && Math.abs(rows.at(-1)[1] - rows[1][1]) < 0.002,
    rows.map((r) => `${r[0].toFixed(0)} MPH: ×${r[1].toFixed(4)}`).join(' · '));
}

// ── the pace of the road speed (a difficulty algorithm's 'speed' event) ──
{
  const { lvOf, roadAt, fastAt, slowAt, SPEED_MIN } = await import('../js/game.js');
  // (the bot drives each of these roads itself: a speed that is set differently is a different road)
  const T1 = C + 30, T2 = C + 70, drive = (extra, secs = 70) => play(4242, secs, { nitro: true, seek: true, extra }), gearsOf = (p, a, b) => p.tl.gameEvents(a, b).filter((e) => e.k === 'gear');
  const base = drive([]), b1 = base.tl.stateAt(T1), b2 = base.tl.stateAt(T2), dist = (p) => p.tl.stateAt(T2).g.gd - p.tl.stateAt(T1).g.gd;
  ok('with no speed event the car is as far up its speed curve as it has driven, as before', b2.g.spR === 1 && b2.g.so === 0 && roadAt(b2.g) === b2.g.d0 + b2.g.gd && gameBase(b2.g) === baseAt(b2.g.d0 + b2.g.gd) && fastAt(b2.g, 100) === baseAt(b2.g.d0 + b2.g.gd + 100) && slowAt(b2.g, 100) === gameBase(b2.g));
  ok('a speed pace of 1 changes nothing', sig(drive([{ type: 'speed', t: T1, rate: 1 }]).tl.stateAt(T2)) === sig(b2));
  const hold = drive([{ type: 'speed', t: T1, rate: 0 }]), h1 = hold.tl.stateAt(T1), h2 = hold.tl.stateAt(T2);
  ok('speed pace 0 holds the road speed where it was (and the gear with it)', Math.abs(gameBase(h2.g) - gameBase(h1.g)) < 1e-6 && h2.g.gear === h1.g.gear && gearsOf(hold, T1, T2).length === 0 && gameBase(b2.g) > gameBase(h2.g) + 10 && h2.g.gd > h1.g.gd + 1000,
    `${(gameBase(h1.g) * GAME.mph).toFixed(0)} MPH → ${(gameBase(h2.g) * GAME.mph).toFixed(0)} MPH (left alone: ${(gameBase(b2.g) * GAME.mph).toFixed(0)})`);
  const fast = drive([{ type: 'speed', t: T1, rate: 2 }]), f1 = fast.tl.stateAt(T1), f2 = fast.tl.stateAt(T2), fNext = fast.tl.stateAt(T1 + 0.05);
  ok('speed pace 2: the car goes up its speed curve twice as fast as it drives, with no jump in speed', Math.abs((roadAt(f2.g) - roadAt(f1.g)) - 2 * dist(fast)) < 1e-6 * dist(fast) && Math.abs(fNext.vel - f1.vel) < 0.5 && gameBase(f2.g) > gameBase(b2.g) + 5,
    `${(gameBase(f1.g) * GAME.mph).toFixed(0)} MPH → ${(gameBase(f2.g) * GAME.mph).toFixed(0)} MPH in 40 s (left alone: ${(gameBase(b2.g) * GAME.mph).toFixed(0)})`);
  const down = drive([{ type: 'speed', t: T1, rate: -0.5 }]), d1 = down.tl.stateAt(T1), d2 = down.tl.stateAt(T2), dNext = down.tl.stateAt(T1 + 0.05), dg = gearsOf(down, T1, T2);
  ok('a negative speed pace brings the speed back down, with no jump, down through the gears', Math.abs((roadAt(d2.g) - roadAt(d1.g)) + 0.5 * dist(down)) < 1e-6 * dist(down) && Math.abs(dNext.vel - d1.vel) < 0.5 && gameBase(d2.g) < gameBase(d1.g) - 5 && dg.length >= 1 && dg.every((e) => e.down === 1) && d2.g.gear < d1.g.gear && gearsOf(down, 0, T1).every((e) => !e.down),
    `${(gameBase(d1.g) * GAME.mph).toFixed(0)} MPH → ${(gameBase(d2.g) * GAME.mph).toFixed(0)} MPH, gear ${d1.g.gear + 1} → ${d2.g.gear + 1}`);
  const floor = drive([{ type: 'speed', t: T1, rate: -9 }, { type: 'speed', t: T2, rate: 1 }], 90), fl = floor.tl.stateAt(T2), up = floor.tl.stateAt(C + 90);
  ok('… at four times the usual pace at the fastest, and never under the speed a run sets off at; from there it climbs again', fl.g.spR === SPEED_MIN && roadAt(fl.g) === 0 && gameBase(fl.g) === GAME.gears[0] && fl.g.gear === 0 && Math.abs(roadAt(up.g) - (up.g.gd - fl.g.gd)) < 1e-6 * up.g.gd && gameBase(up.g) > GAME.gears[0] + 5,
    `${(gameBase(fl.g) * GAME.mph).toFixed(0)} MPH at the lowest → ${(gameBase(up.g) * GAME.mph).toFixed(0)} MPH 20 s later`);
  // the level and the speed given the same pace stay together: at level n the car does what the plain game does at level n
  { const r = 2, p = play(4242, 95, { extra: [{ type: 'pace', t: C + 0.2, rate: r }, { type: 'speed', t: C + 0.2, rate: r }] }), rows = [];
    let off = 0; for (const n of [3, 5, 7, 9]) { const g = p.tl.stateAt(C + 0.2 + (n - 0.01) * GAME.lvEvery / r).g, v = gameBase(g), want = baseAt(startDist(n)); off = Math.max(off, Math.abs(v - want) / want); rows.push(`level ${lvOf(g).toFixed(1)}: ${(v * GAME.mph).toFixed(0)} MPH (plain game ${(want * GAME.mph).toFixed(0)})`); }
    ok('the level and the speed set to the same pace keep step: at each level the car does the speed the plain game has there', off < 0.02, rows.join(' · ')); }
  // what is timed ahead reckons with the pace: the fastest and the slowest the road gets within a stretch of driving
  { const g = { ...f2.g }, d = 500; g.spR = 3; const hi = fastAt(g, d) === baseAt(roadAt(g) + 3 * d) && slowAt(g, d) === gameBase(g); g.spR = -2; const lo = fastAt(g, d) === baseAt(roadAt(g) + d) && slowAt(g, d) === baseAt(roadAt(g) - 2 * d) && slowAt(g, d) < gameBase(g); g.spR = 0.5;
    ok('the forecast reckons with a hurried speed (sooner) and with one coming down (later)', hi && lo && fastAt(g, d) === baseAt(roadAt(g) + d) && slowAt(g, d) === gameBase(g)); }
  // a rewind restores the speed's pace, and where the car is on its speed curve, with the rest of the game
  { const tl = fresh(); let st = tl.stateAt(C + 40); tl.add('speed', st.overT - 6, { rate: 0.5 }); st = tl.stateAt(C + 60); tl.add('speed', st.overT - 1, { rate: 3 }); st = tl.stateAt(C + 60);
    const overT = st.overT; tl.add('revive', overT + 1.0); const mid = tl.stateAt(overT + 1.0 + GAME.reviveHold / 2), was = tl.peek(mid.rwB), back = tl.stateAt(overT + 1.0 + GAME.reviveHold + 0.3);
    ok('a rewind takes the speed\'s pace back with the rest of the game', st.g.spR === 3 && mid.rwB < overT - 1 && was.g.spR === 0.5 && back.g.spR === 0.5 && back.over === 0 && Math.abs(back.g.so - was.g.so) < 60 && back.g.so < 0, `pace ${st.g.spR} at the crash → ${back.g.spR} after the rewind`); }
  { const ev = [...base.ev, { type: 'speed', t: T1, rate: 1.5 }], a = new Timeline(), b = new Timeline(); a.load(ev); b.load(ev); b.stateAt(C + 50); b.stateAt(C + 10);
    ok('a speed event replays deterministically', sig(a.stateAt(T2)) === sig(b.stateAt(T2)) && a.stateAt(T2).g.so === b.stateAt(T2).g.so); }
  // hurried, held or brought down, the road still always leaves a way through: the look-ahead bot is never hit, with the speed thrown
  // about under it (on its own, and together with the level and the easing)
  let clean = 0, top = 0; const N = 6;
  for (let k = 0; k < N; k++) {
    const extra = []; for (let t = 5, i = 0; t < 175; t += 5, i++) { const r = [4, -4, 2, 0, 4, -1, 3, 0.5][(i + k) % 8]; extra.push({ type: 'speed', t: C + t, rate: r }); if (k % 2) extra.push({ type: 'pace', t: C + t, rate: r }); if (k % 3 === 2 && i % 4 === 0) extra.push({ type: 'ease', t: C + t, e: (i % 3) / 2 }); }
    const r = play(1000 + k * 7919, 180, { extra, nitro: k < 3, seek: k < 3, lv: k === 5 ? 10 : 0 }); if (!r.stats.over && !r.stats.stumbles) clean++; top = Math.max(top, r.g.vmax);
  }
  ok('with the speed thrown up and down during a run the bot is still never hit', clean === N, `${clean}/${N} runs clean, up to ${(top * GAME.mph).toFixed(0)} MPH`);
}
// ── the easing of the road (a difficulty algorithm's 'ease' event) and the controller that sets it (js/dda.js) ──
{
  const { lvOf, EASE, nitroNeed, setEase } = await import('../js/game.js');
  const { Dda, DDA } = await import('../js/dda.js');
  const base = play(4242, 80, { nitro: true }), at = (ev, T) => { const t = new Timeline(); t.load(ev); return t.stateAt(T); };
  const T1 = C + 20, T2 = C + 70;
  ok('an ease of 0 changes nothing', sig(at([...base.ev, { type: 'ease', t: T1, e: 0 }], T2)) === sig(at(base.ev, T2)));
  const e1 = at([...base.ev, { type: 'ease', t: T1, e: 5 }], T2);
  ok('an ease is kept within 0 … 1 and leaves the level alone', e1.g.ez === 1 && Math.abs(lvOf(e1.g) - e1.g.gt / GAME.lvEvery) < 1e-9);
  ok('eased, a nitro charge takes fewer cells', nitroNeed(5, 1) < nitroNeed(5, 0) && nitroNeed(5, 0) === nitroNeed(5));
  // the four parts of the easing, each set on its own
  { const { easeIs } = await import('../js/game.js');
    const p = at([...base.ev, { type: 'ease', t: T1, e: [1, 0.5, 0, -1] }], T2).g, all = at([...base.ev, { type: 'ease', t: T1, e: 0.5 }], T2).g, lim = at([...base.ev, { type: 'ease', t: T1, e: [3, -2, 0.25, -7] }], T2).g;
    ok('the easing can be set part by part (see, room, police, supply); as one number it sets them all', p.ezT === 1 && p.ezG === 0.5 && p.ezP === 0 && p.ezS === -1 && Math.abs(p.ez - 0.5) < 1e-12 && easeIs(p, [1, 0.5, 0, -1]) && !easeIs(p, 0.5) && all.ez === 0.5 && easeIs(all, 0.5) && easeIs(all, [0.5, 0.5, 0.5, 0.5]));
    ok('… each part kept within its range (the supply alone goes under 0)', lim.ezT === 1 && lim.ezG === 0 && lim.ezP === 0.25 && lim.ezS === -1);
    ok('all four parts at 0 change nothing', sig(at([...base.ev, { type: 'ease', t: T1, e: [0, 0, 0, 0] }], T2)) === sig(at(base.ev, T2)));
    // the supply: the wait for the next spare tape runs faster or slower (the first one is due tapeFirst s into a run)
    const due = (e) => { const g = freshGame(5); g.genU = 1e12; if (e !== null) setEase(g, e); const out = []; for (let i = 0; i < 240 * 90 && !out.some((x) => x.k === 'tapeout'); i++) stepGame(g, { dt: 1 / 240, x: 0, lane: 0, vel: 90, brk: 0, nitro: 0, tapes: 1 }, out); return g.gt; };
    const d0 = due(null), dUp = due([0, 0, 0, 1]), dDn = due([0, 0, 0, -1]), dRoad = due([1, 1, 1, 0]);
    ok('a generous supply brings the next spare tape sooner, a scarce one later; the other parts leave it alone', Math.abs(dUp - d0 / (1 + EASE.tape)) < 0.6 && Math.abs(dDn - d0 * (1 + EASE.tape)) < 0.6 && dRoad === d0, `first tape after ${d0.toFixed(1)} s · generous ${dUp.toFixed(1)} s · scarce ${dDn.toFixed(1)} s`);
    ok('a scarce supply leaves the nitro alone', nitroNeed(5, -1) === nitroNeed(5, 0)); }
  const ev = [...base.ev, { type: 'ease', t: T1, e: 0.5 }], a = new Timeline(), b = new Timeline(); a.load(ev); b.load(ev); b.stateAt(C + 50); b.stateAt(C + 10);
  ok('an ease event replays deterministically', sig(a.stateAt(T2)) === sig(b.stateAt(T2)));
  // eased or hurried, the road still always leaves a way through: the look-ahead bot is never hit, with both changing under it
  let clean = 0; const N = 4;
  for (let k = 0; k < N; k++) {
    const extra = [{ type: 'ease', t: 20, e: 1 }, { type: 'pace', t: 20, rate: 3 }, { type: 'ease', t: 80, e: 0.25 }, { type: 'pace', t: 100, rate: 0.5 }, { type: 'ease', t: 130, e: 0.75 }];
    const r = play(1000 + k * 7919, 180, { extra, tSwitch: 0.34 }); if (!r.stats.over && !r.stats.stumbles) clean++;
  }
  ok('with the pace and the ease changing during a run the bot is still never hit', clean === N, `${clean}/${N} runs clean`);
  // the controller, fed a made-up observer
  const snap = { rating: 85, confidence: 1, hitAges: [], lv: 3 }, d = new Dda({ snapshot: () => snap });
  ok('the controller leaves the first seconds of a run alone', d.decide(5) === null && d.decide(DDA.QUIET - 1) === null);
  const up = d.decide(DDA.QUIET + 5);
  ok('a strong driver gets a faster climb and no easing', up && up.rate > 1 && up.ease === undefined, JSON.stringify(up));
  snap.hitAges = [1, 3, 6]; const hurt = d.decide(DDA.QUIET + 10);
  ok('after a string of hits the climb is braked and the road eased, at once', hurt && hurt.rate < up.rate && hurt.ease > 0, JSON.stringify(hurt));
  snap.hitAges = []; const soon = d.decide(DDA.QUIET + 15);
  ok('the pressure does not come straight back when the hits stop', soon === null || (soon.rate === undefined && (soon.ease === undefined || soon.ease >= hurt.ease - DDA.STEP)), JSON.stringify(soon));
  const first = new Dda({ snapshot: () => snap }, { firstRun: true });
  ok("a player's very first run is left alone for its first 30 s", first.decide(DDA.QUIET + 5) === null && first.decide(DDA.QUIET_FIRST - 1) === null);
}
