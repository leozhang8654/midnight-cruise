// Browser test of the game flow (GPU headless Chrome): HUD and controls, the police at the start of a run,
// crash → EJECT panel → rewind → home screen → new run, the pause menu (resume / restart / home), nitro stock,
// a sideswipe and being busted, and the phone layout.   node tools/game-ui.mjs
// The traffic seed is pinned (?seed=7). Where the test needs to stay alive it drives with the planner from tools/bot.mjs.
import { chromium } from 'playwright-core';
import { plan } from './bot.mjs';
import { Timeline, CANONICAL } from '../js/timeline.js';
import { scenarios } from './juice.mjs';
import { GAME } from '../js/cue.js';
// (CHROME_PATH: a specific Chrome / Chromium binary, as in tools/interact.mjs; elsewhere than on a Mac it renders in software)
const exe = process.env.CHROME_PATH, mac = process.platform === 'darwin';
const b = await chromium.launch({ ...(exe ? { executablePath: exe } : { channel: 'chrome' }), headless: true, args: [...(mac ? ['--use-angle=metal', '--enable-gpu'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-audio-output']), '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const ok = (n, c, i = '') => console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${i ? '  — ' + i : ''}`);
const logs = [];
// (MC_TIER: the quality tier the live pages run at, 0 by default; a software renderer needs 6 to keep its frame rate)
const TIER = process.env.MC_TIER || '0';
const open = async (ctxOpt, query = 'seed=7&tier=' + TIER) => {
  const ctx = await b.newContext(ctxOpt); const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(m.type() + ': ' + m.text().slice(0, 240)); });
  p.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
  await p.goto('http://localhost:8086/?' + query);
  await p.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  return p;
};
const gs = (p) => p.evaluate(() => {
  const s = MC.state(), g = s.ui.g || {}, el = (id) => document.getElementById(id), vis = (id) => getComputedStyle(el(id)).visibility;
  return { phase: s.phase, ct: s.ct, on: g.on, over: g.over, score: g.score, gear: g.gear, tapes: g.tapes, run: g.run, star: g.star, close: g.close, pol: g.pol, rew: g.rew, nstock: g.nstock, cellsN: g.cells, level: g.level, vel: s.road.vel,
    veh: s.game.veh ? s.game.veh.length : 0, cells: s.game.cells ? s.game.cells.length : 0, polDz: s.game.pol ? s.game.pol.dz : null,
    hud: vis('ghud'), hudScore: el('g-score').textContent, gearTxt: el('gear').textContent, nitro: el('turbo').dataset.ready, nitroN: el('turbo').dataset.n, nitroTxt: el('turbo-state').textContent, stars: el('g-stars').dataset.n, tail: vis('g-tail'), lives: el('g-lives').dataset.n, tailTxt: el('g-tail-text').textContent,
    panel: !el('over').hidden, title: el('over-title').textContent, ovScore: el('ov-score').dataset.v || el('ov-score').textContent, reviveOff: el('revive').disabled, focus: document.activeElement && document.activeElement.id,
    police: vis('police'), paused: !el('paused').hidden, pauseBtn: el('pause').classList.contains('on'), start: vis('start-wrap'), replay: !!el('replay'), homeScore: el('home-score').hidden ? null : el('hs-last').textContent, osd: el('osd-text').textContent };
});
// the simulation state, as plain data for the planner
const sim = (p) => p.evaluate(() => { const st = MC.tl.stateAt(MC.tl.frontier()), g = st.g; return { ...st, g: { ...g, veh: Array.from(g.veh), cel: Array.from(g.cel) } }; });
const steer = (p, d, touch) => (touch ? p.evaluate((d) => MC.tl.add('lane', MC.tl.frontier(), { dir: d }), d) : p.keyboard.press(d > 0 ? 'ArrowRight' : 'ArrowLeft'));
// drive cleanly for `ms` (or until `until(st)` says stop); returns the last state
async function drive(p, ms, { until, touch } = {}) {
  const t0 = Date.now(); let last = 0, st;
  while (Date.now() - t0 < ms) {
    st = await sim(p);
    if (st.over || (until && until(st))) break;
    if (Date.now() - last > 280 && st.run && !st.paused) { const r = plan(st, {}); if (r.moves.length && r.moves[0].k === 0) { await steer(p, r.moves[0].d, touch); last = Date.now(); } }
    await p.waitForTimeout(30);
  }
  return st;
}
// steer into the back of the nearest vehicle ahead until the run ends
// steers into the nearest vehicle ahead until the run is over — or, with `once`, until the first life is gone
async function wreck(p, touch, once) {
  for (let i = 0; i < 400; i++) {
    const st = await sim(p); if (st.over) break; if (once && st.g.lives < 2) return true;
    let best = null, bd = 1e9;
    for (let k = 0; k < st.g.veh.length / 9; k++) { const o = k * 9; if (!st.g.veh[o]) continue; const dz = st.g.veh[o + 2] - st.g.gd; if (dz > 22 && dz < bd) { bd = dz; best = Math.round(st.g.veh[o + 1]); } }
    // (steer for it only when nothing is alongside in the lane between: the point is to drive into its back, not to sideswipe something on the way)
    const to = best === null ? 0 : st.lane + (best > st.lane ? 1 : -1);
    let beside = false; for (let k = 0; k < st.g.veh.length / 9; k++) { const o = k * 9; if (st.g.veh[o] && Math.abs(st.g.veh[o + 1] - to) < 0.6 && Math.abs(st.g.veh[o + 2] - st.g.gd) < 16) beside = true; }
    if (best !== null && best !== st.lane && bd < 140 && !beside) await steer(p, best > st.lane ? 1 : -1, touch);
    await p.waitForTimeout(120);
  }
  await p.waitForTimeout(1000);   // the panel appears 0.7 s after the crash
}

// ── desktop ──
{
  const p = await open({ viewport: { width: 1600, height: 900 } });
  let s = await gs(p); ok('no game HUD before the drive starts', s.hud === 'hidden' && !s.panel && s.start === 'visible' && s.homeScore === null);
  await p.click('#start'); await p.waitForTimeout(500); await p.click('#skip'); await p.waitForTimeout(1100);
  s = await gs(p); ok('a run opens with the police on the bumper: lights on, one star, pursuit car close', s.on === 1 && s.hud === 'visible' && s.stars === '1' && s.pol === 1 && s.police === 'visible' && s.polDz > -8 && s.polDz < -5, JSON.stringify({ star: s.stars, pol: s.pol, dz: s.polDz, ct: s.ct }));
  ok('a run starts with no nitro in stock and the next charge 30 % full', s.nitro === 'false' && s.nitroN === '0' && s.nitroTxt === '30%', s.nitroTxt);
  let st = await drive(p, 3200);
  s = await gs(p); ok('flooring it: the pursuit car drops back but keeps following', !s.over && s.pol === 0 && s.polDz < -15 && s.police === 'visible' && s.vel > 50, JSON.stringify({ dz: s.polDz, v: Math.round(s.vel) }));
  ok('traffic and cells on the road, gear shown, pause key shown', s.veh > 0 && s.cells > 0 && s.gearTxt === 'G1' && s.pauseBtn, JSON.stringify({ veh: s.veh, cells: s.cells, gear: s.gearTxt }));
  // no brake: Space does nothing while driving, and there is no BRAKE key
  const v1 = (await gs(p)).vel; await p.keyboard.down('Space'); st = await drive(p, 900); s = await gs(p); await p.keyboard.up('Space');
  ok('there is no brake: holding Space does not slow the car, no BRAKE key on screen', s.vel >= v1 - 0.5 && !s.over && !(await p.$('#brake')), `v=${Math.round(v1)} → ${Math.round(s.vel)}`);
  // every cell plays the soft pickup sound (one per cell, the chosen design); traffic going by plays nothing
  const sfx = async (re) => p.evaluate((src) => MC.events().filter((e) => e.type === 'sfx' && new RegExp(src).test(e.name)).length, re);
  let cells = (await gs(p)).cellsN; for (let i = 0; i < 8 && cells < 6; i++) { await drive(p, 1000); cells = (await gs(p)).cellsN; }
  { const n = await sfx('^cell$'), kinds = await p.evaluate(() => [...new Set(MC.events().filter((e) => e.type === 'sfx' && e.name === 'cell').map((e) => e.p && e.p.k))].join(''));
    ok('taking a cell plays the soft pickup sound: once per cell, in the chosen design', cells >= 6 && n >= cells - 1 && n <= cells + 3 && kinds === 'c', `${cells} cells taken, ${n} sounds, design ${kinds}`); }
  ok('traffic going by makes no pass-by sound', (await sfx('^pass')) === 0);
  // crash → EJECT panel → rewind
  await wreck(p);
  s = await gs(p); ok('driving into traffic until the run ends: the panel (WRECKED by a vehicle, BUSTED if the police got there first) with the score, REWIND focused', (s.over === 1 || s.over === 2) && s.panel && s.title === (s.over === 1 ? 'WRECKED' : 'BUSTED') && s.ovScore === s.hudScore && s.ovScore !== '0' && s.focus === 'revive' && !s.pauseBtn, `score ${s.ovScore} (HUD ${s.hudScore}), over ${s.over}, panel ${s.panel}, title ${s.title}, focus ${s.focus}`);
  const laneBefore = await p.evaluate(() => MC.tl.stateAt(MC.tl.frontier()).lane);
  await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowLeft'); await p.waitForTimeout(150);
  ok('lane keys do nothing while the run is over', await p.evaluate((l) => MC.tl.stateAt(MC.tl.frontier()).lane === l, laneBefore));
  const posCrash = await p.evaluate(() => MC.state().road.pos);
  const tapes0 = s.tapes;
  await p.keyboard.press('KeyR'); await p.waitForTimeout(450);
  s = await gs(p); const mid = await p.evaluate(() => ({ pos: MC.state().road.pos, vel: MC.state().road.vel }));
  ok('R rewinds with a spare tape: panel hides, one tape spent, REW on screen', s.over === 0 && !s.panel && tapes0 >= 1 && s.tapes === tapes0 - 1 && s.rew === 1 && s.osd === 'REW', `${tapes0} → ${s.tapes} tapes`);
  ok('the picture runs backwards during the rewind', mid.vel < -20 && mid.pos < posCrash, `road ${posCrash.toFixed(0)} → ${mid.pos.toFixed(0)}, v=${mid.vel.toFixed(0)}`);
  await p.waitForTimeout(1000);
  st = await drive(p, 3000);
  s = await gs(p); ok('after the rewind the run carries on', s.over === 0 && s.phase === 'cruise' && s.rew === 0, `score ${s.score}`);
  await p.evaluate(() => { const tl = MC.tl; for (const st of [tl._st, tl._prev, ...tl._ck.map((c) => c.st)]) { st.tapes = 0; st.g.tpOn = 0; st.g.tpAt = 1e9; } });      // (any tape left is taken away and no more are put out, to reach the end of them)
  await wreck(p);
  s = await gs(p); ok('second crash: no tape left, REWIND disabled, NEW RUN focused', s.over >= 1 && s.panel && s.reviveOff && s.focus === 'retry', JSON.stringify({ over: s.over, tapes: s.tapes, focus: s.focus }));
  await p.keyboard.press('KeyR'); await p.waitForTimeout(300);
  ok('R does nothing without a tape', (await gs(p)).over >= 1);
  const lastScore = (await gs(p)).ovScore;
  await p.keyboard.press('KeyH'); await p.waitForTimeout(1300);
  s = await gs(p); ok('H → home screen: START, last and best score, no replay-intro button; no HUD', s.phase === 'home' && s.start === 'visible' && s.homeScore === lastScore && !s.replay && s.hud === 'hidden' && !s.panel && s.police === 'hidden' && s.focus === 'start', JSON.stringify({ phase: s.phase, last: s.homeScore, focus: s.focus }));
  await p.keyboard.press('Enter'); await p.waitForTimeout(1500);
  s = await gs(p); ok('START from home → no intro again: the tape winds on → run 2, score reset, police on the bumper again', s.phase === 'cruise' && s.over === 0 && s.run === 2 && s.score < 300 && s.pol === 1 && s.tapes === GAME.tapesStart, `run ${s.run}, score ${s.score}, ${s.tapes} tapes, ct ${s.ct.toFixed(2)}`);
  st = await drive(p, 3500);
  // pause menu
  await p.keyboard.press('KeyP'); await p.waitForTimeout(300);
  const pz = () => p.evaluate(() => ({ paused: MC.tl.stateAt(MC.tl.frontier()).paused, panel: !document.getElementById('paused').hidden, osd: document.getElementById('osd-text').textContent, vel: MC.state().road.vel, focus: document.activeElement && document.activeElement.id }));
  let z = await pz(); ok('P pauses: PAUSED menu, VCR PAUSE on screen, RESUME focused', z.paused === 1 && z.panel && z.osd === 'PAUSE' && z.focus === 'resume', JSON.stringify(z));
  await p.waitForTimeout(1500);
  z = await pz(); ok('paused: the car has stopped and the run is still alive', Math.abs(z.vel) < 1 && !(await gs(p)).over);
  await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  z = await pz(); ok('Enter resumes', z.paused === 0 && !z.panel);
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await p.waitForTimeout(200);
  z = await pz(); ok('hiding the tab pauses the run', z.paused === 1);
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { value: false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await p.waitForTimeout(200);
  ok('coming back leaves it paused until you resume', (await pz()).paused === 1);
  await p.click('#resume'); await p.waitForTimeout(300);
  ok('the RESUME button resumes', (await pz()).paused === 0);
  st = await drive(p, 1200);
  await p.click('#pause'); await p.waitForTimeout(300); await p.click('#restart'); await p.waitForTimeout(1500);
  s = await gs(p); ok('pause key, then RESTART → run 3 from the top, without the intro', s.phase === 'cruise' && s.run === 3 && s.score < 300 && !s.paused && (await pz()).paused === 0, `run ${s.run}, score ${s.score}`);
  // a hit takes a life and puts the police on the tail for good → a second hit ends the run
  st = await drive(p, 3200);
  let hit = await wreck(p, false, true);
  s = await gs(p); ok('a hit: one heart left, the NITRO SHAKES THEM OFF hint, pursuit car on the tail, run continues', hit === true && s.lives === '1' && s.tail === 'visible' && /NITRO SHAKES THEM OFF/.test(s.tailTxt) && s.pol === 1 && s.over === 0, JSON.stringify({ hit, lives: s.lives, stars: s.stars, tail: s.tail, txt: s.tailTxt, close: s.close, over: s.over }));
  await p.waitForTimeout(1500);
  s = await gs(p); ok('… and the police stay there', s.over !== 0 || (s.lives === '1' && s.pol === 1));
  if (!s.over) { for (let i = 0; i < 16 && !s.over && s.tail !== 'hidden'; i++) { await drive(p, 500); s = await gs(p); }     // the hint lasts four seconds of game time
    ok('the hint is gone a few seconds later; the hearts still show one life', s.over !== 0 || (s.tail === 'hidden' && s.lives === '1' && s.pol === 1), JSON.stringify({ tail: s.tail, txt: s.tailTxt, close: s.close, lives: s.lives, over: s.over })); }
  else ok('the hint is gone a few seconds later; the hearts still show one life', true, 'skipped: the run ended first');
  await wreck(p);
  s = await gs(p); ok('a second hit ends the run: WRECKED or BUSTED, no hearts left', s.over !== 0 && s.panel && (s.title === 'BUSTED' || s.title === 'WRECKED') && s.lives === '0', JSON.stringify({ over: s.over, title: s.title, lives: s.lives }));
  await p.screenshot({ path: 'renders/test_busted.png' });
  await p.click('#home'); await p.waitForTimeout(1200);
  s = await gs(p); ok('the HOME button → home screen', s.phase === 'home' && s.start === 'visible');
  await p.click('#start'); await p.waitForTimeout(400);
  s = await gs(p); ok('START from the home screen rewinds the tape and winds it on', (s.phase === 'rewind' || s.phase === 'ff') && s.hud === 'hidden' && !s.panel, s.phase);
  await p.context().close();
}
// ── a new run from the results screen; the goal of the run and the records (js/goals.js) ──
{
  const p = await open({ viewport: { width: 1280, height: 720 } });
  await p.evaluate(() => { localStorage.setItem('mc86.goal', '0'); localStorage.setItem('mc86.rec', JSON.stringify({ mph: 100, time: 600 })); });
  await p.reload(); await p.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  const gl = () => p.evaluate(() => { const el = (id) => document.getElementById(id), vis = (id) => getComputedStyle(el(id)).visibility === 'visible';
    return { home: el('home-goal').hidden ? null : el('hg-cap').textContent + '|' + el('hg-text').textContent, chip: vis('goal') ? el('goal-cap').textContent + '|' + el('goal-text').textContent : null, done: el('goal').dataset.done,
      rs: el('rs-goal').hidden ? null : [el('rg-cap').textContent, el('rg-text').textContent, el('rg-state').textContent, el('rg-next').textContent].join('|'), recs: [...document.querySelectorAll('#rs-stats em[data-rec]')].map((e) => e.textContent),
      retry: !!el('retry').offsetParent, stored: localStorage.getItem('mc86.goal'), rec: JSON.parse(localStorage.getItem('mc86.rec') || '{}') }; });
  let g = await gl(); ok('the home screen names the goal that is up', g.home === 'GOAL 1/20|PASS 30 VEHICLES', g.home);
  await p.click('#start'); await p.waitForTimeout(500); await p.click('#skip');
  await p.waitForFunction(() => MC.state().phase === 'cruise' && MC.state().ct > 4.6, null, { timeout: 30000 });
  g = await gl(); ok('… and so does the run as it opens', g.chip === 'GOAL 1/20|PASS 30 VEHICLES' && g.done === '0', g.chip);
  await wreck(p); await p.waitForTimeout(2600);
  g = await gl(); let s = await gs(p);
  ok('results: the goal and how far the run got; NEW RUN is offered', s.panel && g.retry && /^GOAL 1\/20\|PASS 30 VEHICLES\|\d+ \/ 30\|$/.test(g.rs || ''), g.rs);
  ok('results: a record beaten is called a new best, the others show the record', g.recs[0] === '★ NEW BEST' && g.recs[1] === 'BEST 10:00' && g.recs[2] === '' && g.rec.mph > 100 && g.rec.time === 600, JSON.stringify([g.recs, g.rec]));
  await p.keyboard.press('KeyN'); await p.waitForTimeout(1600);
  s = await gs(p); ok('N on the results → a new run at once, without the home screen or the intro', s.phase === 'cruise' && s.run === 2 && s.over === 0 && s.score < 300 && !s.panel && s.tapes === GAME.tapesStart, `${s.phase}, run ${s.run}, ct ${s.ct?.toFixed(2)}`);
  const end = await drive(p, 150000, { until: (st) => st.g.passed >= 30 }); await p.waitForTimeout(500);
  g = await gl(); ok('passing the 30th vehicle ticks the goal off there and then, for good', end.g.passed >= 30 && g.chip === '✓ GOAL COMPLETE|PASS 30 VEHICLES' && g.done === '1' && g.stored === '1', JSON.stringify({ passed: end.g.passed, chip: g.chip, stored: g.stored }));
  await wreck(p); await p.waitForTimeout(2600);
  g = await gl(); ok('results: the goal is complete, and the next one is named', g.rs === 'GOAL 1/20|PASS 30 VEHICLES|✓ COMPLETE|NEXT · COLLECT 40 ENERGY', g.rs);
  await p.click('#retry'); await p.waitForTimeout(1600);
  s = await gs(p); ok('the NEW RUN button → run 3', s.phase === 'cruise' && s.run === 3 && s.over === 0, `run ${s.run}`);
  await p.waitForFunction(() => MC.state().ct > 4.6, null, { timeout: 30000 });
  g = await gl(); ok('… which gets the next goal', g.chip === 'GOAL 2/20|COLLECT 40 ENERGY', g.chip);
  await p.context().close();
}
// ── nitro stock (deterministic: in the canonical script the energy fills two charges and both are fired) ──
{
  const tl = new Timeline(); tl.load(CANONICAL);
  const gev = tl.gameEvents(0, 96), item = gev.find((e) => e.k === 'charge'), fire = gev.find((e) => e.k === 'nitro' && e.t > item.t);
  const p = await open({ viewport: { width: 1280, height: 720 } }, `script=canonical&capture=1&w=1280&h=720&t=${(item.t + 0.6).toFixed(2)}&tier=0`);
  let s = await gs(p); ok('a charge filled by the energy is stored: NITRO shows one pip and READY', fire.t - item.t > 1 && s.nstock === 1 && s.nitroN === '1' && s.nitro === 'true' && s.nitroTxt === 'READY · ↑', JSON.stringify({ n: s.nitroN, txt: s.nitroTxt, picked: +item.t.toFixed(2), fired: +fire.t.toFixed(2) }));
  await p.evaluate((T) => MC.seek(T), fire.t + 1.1); await p.waitForTimeout(100);
  s = await gs(p); ok('firing it spends the charge: BOOST, stock back to 0, speed up', s.nstock === 0 && s.nitroN === '0' && s.nitroTxt === 'BOOST' && s.vel > 80, JSON.stringify({ n: s.nitroN, txt: s.nitroTxt, v: Math.round(s.vel) }));
  await p.evaluate(() => MC.seek(97.5)); await p.waitForTimeout(100);
  s = await gs(p); ok('canonical script ends on the home screen', s.phase === 'home' && s.start === 'visible');
  await p.context().close();
}
// ── phone (touch) ──
{
  const p = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  await p.tap('#start'); await p.waitForTimeout(300);
  await p.evaluate(() => MC.tl.add('skip', MC.tl.frontier())); await p.waitForTimeout(900);
  await drive(p, 3000, { touch: true });
  let s = await gs(p); ok('phone: the drive bar holds the speedometer and NITRO only', !(await p.$('#brake')) && (await p.locator('#drivebar button').count()) === 1 && s.vel > 50, `v=${Math.round(s.vel)}`);
  await wreck(p, true);
  s = await gs(p); ok('phone: crash → panel fits the screen, buttons are touch-sized', s.over && s.panel && await p.evaluate(() => { const r = document.getElementById('rs-card').getBoundingClientRect(), a = document.getElementById('home').getBoundingClientRect(), c = document.getElementById('revive').getBoundingClientRect(), o = document.getElementById('over'); return r.left >= 0 && r.right <= 390 && r.top >= 0 && r.bottom <= 844 && o.scrollHeight <= o.clientHeight + 1 && a.height >= 44 && c.height >= 44 && a.bottom <= r.bottom && c.right <= r.right; }), `over ${s.over}, panel ${s.panel}, ` + await p.evaluate(() => { const r = document.getElementById('over').getBoundingClientRect(), a = document.getElementById('home').getBoundingClientRect(), c = document.getElementById('revive').getBoundingClientRect(); return `panel ${Math.round(r.left)}…${Math.round(r.right)} × ${Math.round(r.top)}…${Math.round(r.bottom)}, buttons ${Math.round(a.height)} and ${Math.round(c.height)} high`; }));
  const hud = await p.evaluate(() => { const h = document.getElementById('ghud').getBoundingClientRect(), d = document.getElementById('deck').getBoundingClientRect(), c = document.getElementById('corner').getBoundingClientRect(); return { top: h.top, left: h.left, right: h.right, deckBottom: d.bottom, cornerBottom: c.bottom }; });
  ok('phone: HUD sits right below the corner keys (no deck in the way), inside the screen', hud.top >= hud.cornerBottom - 1 && hud.top < 90 && hud.left >= 0 && hud.right <= 390, JSON.stringify(hud));
  await p.tap('#revive'); await p.waitForTimeout(500);
  s = await gs(p); ok('phone: tapping REWIND revives', s.over === 0 && !s.panel);
  await p.waitForTimeout(1100);
  const l0 = await p.evaluate(() => MC.tl.stateAt(MC.tl.frontier()).lane);
  await p.touchscreen.tap(l0 < 1 ? 320 : 60, 520); await p.waitForTimeout(400);
  ok('phone: a tap on the left / right half changes lane', await p.evaluate((l0) => MC.tl.stateAt(MC.tl.frontier()).lane === (l0 < 1 ? l0 + 1 : l0 - 1), l0));
  await p.tap('#pause'); await p.waitForTimeout(300);
  ok('phone: the pause menu fits and its buttons are touch-sized', await p.evaluate(() => { const r = document.getElementById('paused').getBoundingClientRect(); return !document.getElementById('paused').hidden && r.left >= 0 && r.right <= 390 && ['resume', 'restart', 'home2'].every((id) => document.getElementById(id).getBoundingClientRect().height >= 44); }));
  await p.tap('#home2'); await p.waitForTimeout(1200);
  s = await gs(p); ok('phone: HOME → home screen', s.phase === 'home' && s.start === 'visible');
  await p.tap('#start'); await p.waitForTimeout(1800);
  s = await gs(p); ok('phone: START → a new run, without the intro', s.phase === 'cruise' && s.run === 2);
  await p.context().close();
}
// ── the title's neon, the energy counter, the smash chain and the results screen (staged moments, seeked to) ──
{
  const S = scenarios(['chain', 'fling', 'results']);
  const dom = (p) => p.evaluate(() => {
    const el = (id) => document.getElementById(id), vis = (id) => getComputedStyle(el(id)).visibility === 'visible', num = (t) => +t.replace(/[^0-9]/g, ''), g = MC.state().ui.g || {};
    const box = (id) => { const r = el(id).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
    return { neon: MC.state().neon.pow, energy: vis('energy'), cells: el('g-cells').textContent, simCells: g.cells, next: el('g-cellnext').textContent,
      chain: vis('chain'), chN: el('ch-n').textContent, chCap: el('ch-cap').textContent, chPts: num(el('ch-pts').textContent), chBar: el('ch-bar').style.transform, simChain: g.chain, bank: el('chain').dataset.bank,
      panel: !el('over').hidden, total: num(el('ov-score').textContent), final: num(el('ov-score').dataset.v || '0'), score: g.score, rows: [...el('rs-rows').children].map((li) => num(li.children[2].textContent)),
      grade: el('rs-letter').textContent, gradeOn: +el('rs-grade').style.opacity, rank: el('rs-rank').textContent, best: el('rs-best').textContent, take: el('rs-take').textContent, chainBest: el('ov-combo').textContent, stats: g.stats,
      hud: vis('ghud'), card: box('rs-card'), eBox: box('energy'), cBox: box('chain'), hBox: box('ghud'), kBox: box('corner'), W: innerWidth, H: innerHeight, scroll: el('over').scrollHeight - el('over').clientHeight };
  });
  const at = async (p, ev, T) => { await p.evaluate(([ev, T]) => { MC.load(ev); MC.seek(T); }, [ev, T]); await p.waitForTimeout(80); return dom(p); };
  const clear = (a, b) => a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t;
  for (const [name, vp] of [['desktop', { width: 1280, height: 720 }], ['phone', { width: 390, height: 664, deviceScaleFactor: 2, hasTouch: true, isMobile: true }], ['phone on its side', { width: 750, height: 340, deviceScaleFactor: 2, hasTouch: true, isMobile: true }]]) {
    const p = await open({ viewport: vp }, 'capture=1&t=3&tier=1');
    let d = await dom(p);
    if (name === 'desktop') ok('the title screen: the neon CRUISE is lit', d.neon > 0.8, `power ${d.neon.toFixed(2)}`);
    const sc = S.chain, last = sc.at[sc.at.length - 1];
    d = await at(p, sc.ev, last + 0.3);
    ok(`${name}: the energy counter is on screen and shows the cells picked up, with the nitro's charge under it`, d.energy && +d.cells === d.simCells && d.simCells > 0 && /TO NITRO|NITRO (FULL|BURNING|CHARGED)/.test(d.next) && d.eBox.l >= 0 && d.eBox.r <= d.W && clear(d.eBox, d.hBox) && clear(d.eBox, d.kBox), `${d.cells} (${d.next})`);
    ok(`${name}: the smash chain shows its links, its points and the time left; clear of the score, the keys and the energy counter`, d.chain && +d.chN === sc.n && d.simChain.n === sc.n && d.chPts === d.simChain.pts && /scaleX\(0\.[0-9]+\)/.test(d.chBar) && d.cBox.r <= d.W + 1 && clear(d.cBox, d.hBox) && clear(d.cBox, d.kBox) && clear(d.cBox, d.eBox), `×${d.chN} ${d.chCap} +${d.chPts}`);
    d = await at(p, sc.ev, sc.end + 0.4);
    ok(`${name}: when the chain ends it is banked, then goes`, d.chain && d.bank === '1' && d.chCap === 'CHAIN BANKED' && +d.chN === sc.n && !(await at(p, sc.ev, sc.end + 2.2)).chain);
    const rs = S.results, T0 = rs.at[0] + GAME.overLock;
    d = await at(p, rs.ev, T0 + 0.6);
    ok(`${name}: the results screen counts up: part of the way through, some lines are in and the total is short of the score`, d.panel && !d.hud && d.total > 0 && d.total < d.final && d.gradeOn === 0, `${d.total} of ${d.final}`);
    d = await at(p, rs.ev, T0 + 4);
    ok(`${name}: … and ends on the score, its lines adding up to it exactly, with the grade and the rank`, d.total === d.final && d.final === d.score && d.rows.reduce((a, v) => a + v, 0) === d.final && /^[SABCD]$/.test(d.grade) && d.gradeOn === 1 && d.rank.length > 3 && d.take === String(d.stats.takedown) && d.chainBest === '×' + d.stats.chain,
      `${d.final} = ${d.rows.join(' + ')} · grade ${d.grade} ${d.rank} · ${d.best.trim()}`);
    ok(`${name}: the results fit the screen without scrolling`, d.card.l >= 0 && d.card.r <= d.W && d.card.t >= 0 && d.card.b <= d.H && d.scroll <= 1, JSON.stringify(d.card));
    await p.context().close();
  }
}
console.log('console errors/warnings:', logs.length ? '\n  ' + logs.join('\n  ') : 'none');
await b.close();
