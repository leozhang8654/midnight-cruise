// End-to-end interaction test (GPU headless Chrome): input → timeline → picture/sound state.
// Runs in free mode (?free=1: no traffic), so the controls can be exercised without a crash ending the run.
// The game itself is covered by tools/game-test.mjs (simulation) and tools/game-ui.mjs (browser).
import { chromium } from 'playwright-core';
// Usage: node tools/interact.mjs [width] [height] [--real-audio]
// By default Chrome renders audio into a fake output stream (--disable-audio-output) that is pulled at real-time
// rate, so the worklet-signal and clock checks give a real result even when this machine's audio device is missing,
// asleep or stalled. --real-audio sends the sound to the machine's output device instead (the old behaviour).
const argv = process.argv.slice(2), realAudio = argv.includes('--real-audio'), [aw, ah] = argv.filter((a) => !a.startsWith('--'));
const W = +(aw || 1920), H = +(ah || 1080);
const mac = process.platform === 'darwin';
const gpu = mac ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const exe = process.env.CHROME_PATH; // optional: a specific Chrome/Chromium binary
const b = await chromium.launch({ ...(exe ? { executablePath: exe } : mac ? { channel: 'chrome' } : {}), headless: true, args: [...gpu, '--autoplay-policy=no-user-gesture-required', ...(realAudio ? [] : ['--disable-audio-output'])] });
console.log(`audio output: ${realAudio ? "this machine's device" : 'fake real-time stream (--disable-audio-output)'}`);
const p = await b.newPage({ viewport: { width: W, height: H } });
const errors = [];
p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.type() + ': ' + m.text().slice(0, 200)); });
const ok = (name, cond, info = '') => console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`);
const st = () => p.evaluate(() => { const T = MC.tl.frontier(); const s = MC.state(); return { T: s.T, phase: s.phase, it: s.it, ct: s.ct, thr: s.thr, vel: s.road.vel, steer: s.steer, preset: s.ui.preset, music: s.ui.music, audio: window.__audio?.state }; });
await p.goto('http://localhost:8086/?free=1');
await p.waitForFunction(() => window.__ready === true);
const ff = await p.evaluate(() => window.__firstFrameMs);
ok('first WebGL frame', ff < 1500, `${ff.toFixed(0)} ms after module start`);
await p.waitForTimeout(600);
let s = await st(); ok('idle before start', s.phase === 'idle');
await p.click('#start');
const tS = await p.evaluate(() => MC.tl.serialize().find((e) => e.type === 'start').t);
let mono = true, prevT = 0; for (let i = 0; i < 12; i++) { const T = await p.evaluate(() => MC.state().T); if (T < prevT) mono = false; prevT = T; await p.waitForTimeout(30); }
ok('scene clock monotonic through audio start', mono && prevT > tS, `start@${tS.toFixed(3)} now ${prevT.toFixed(3)}`);
const a = await p.evaluate(() => ({ state: MC._audio?.state, sr: MC._audio?.ctx?.sampleRate }));
s = await st(); ok('START → ignition', s.phase === 'ign', `it=${s.it?.toFixed(2)}`);
ok('audio running at 48 kHz after gesture', a.state === 'running' && a.sr === 48000, JSON.stringify(a));
await p.waitForTimeout(1500);
const lv = await p.evaluate(() => ({ level: MC._audio.level, renderT: MC._audio.renderT, T: MC.state().T }));
const clk = await p.evaluate(async () => { const c = MC._audio.ctx, t0 = c.currentTime; await new Promise((r) => setTimeout(r, 500)); return c.currentTime - t0; });
const deviceOk = clk > 0.3;
if (!deviceOk) console.log(`SKIP  worklet signal checks — the audio output is not running (context clock advanced ${clk.toFixed(3)} s in 0.5 s); the stall is reported on the deck LCD`);
const ns = await p.evaluate(() => MC._audio.samples);
ok('CC0 samples loaded into the worklet', ns === 9, `${ns}/9`);
if (deviceOk) ok('worklet producing signal', lv.level > 0.001, `rms=${lv.level?.toFixed(4)} audioT=${lv.renderT?.toFixed(3)} picT=${lv.T.toFixed(3)}`);
await p.keyboard.press('Space'); // Space during the ignition changes nothing
await p.waitForTimeout(25000);
s = await st(); ok('opening → cruise at 26 s', s.phase === 'cruise', `ct=${s.ct?.toFixed(2)}`);
const sync = await p.evaluate(() => { const a = MC._audio; const h = a.heardSceneTime(performance.now()); return { err: h === null ? null : h - MC.state().T, lat: a.lat }; });
if (deviceOk) ok('picture/audio clock agreement', sync.err === null || Math.abs(sync.err) < 0.02, `${sync.err === null ? 'no output timestamp in this browser' : (sync.err * 1000).toFixed(1) + ' ms'}; output latency ${(sync.lat * 1000).toFixed(1)} ms`);
// the car drives flat out by itself, and there is no brake: Space and ↓ do nothing while driving
s = await st(); const v0 = s.vel; ok('cruising flat out without any input', s.thr > 0.95 && v0 > 45, `drive=${s.thr.toFixed(2)} v=${v0.toFixed(0)} u/s`);
await p.keyboard.down('Space'); await p.keyboard.down('ArrowDown'); await p.waitForTimeout(1200);
s = await st(); ok('there is no brake: holding Space or ↓ does not slow the car', s.thr > 0.95 && s.vel >= v0 - 0.5 && !(await p.$('#brake')), `drive=${s.thr.toFixed(2)} v=${s.vel.toFixed(0)} u/s`);
await p.keyboard.up('Space'); await p.keyboard.up('ArrowDown');
ok('… and no brake event is recorded', (await p.evaluate(() => MC.events().filter((e) => e.type === 'brk').length)) === 0);
// three lanes (s.steer = lateral position in lanes: −1, 0, +1)
const lane = () => p.evaluate(() => MC.tl.stateAt(MC.tl.frontier()).lane);
await p.mouse.move(W * 0.95, H * 0.4); await p.waitForTimeout(500);
await p.mouse.move(W * 0.05, H * 0.4); await p.waitForTimeout(600);
s = await st(); ok('moving the mouse does not change lane', Math.abs(s.steer) < 0.02, `x=${s.steer.toFixed(2)} lanes`);
await p.keyboard.press('ArrowLeft'); await p.waitForTimeout(450);
s = await st(); ok('← moves one lane left, settled within 0.45 s', Math.abs(s.steer + 1) < 0.05, `x=${s.steer.toFixed(2)} lanes`);
await p.keyboard.press('ArrowLeft'); await p.waitForTimeout(300);
ok('stops at the left edge', (await lane()) === -1);
await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(550);
s = await st(); ok('two quick → presses cross two lanes', Math.abs(s.steer - 1) < 0.05, `x=${s.steer.toFixed(2)} lanes`);
await p.keyboard.down('ArrowLeft'); await p.waitForTimeout(700); await p.keyboard.up('ArrowLeft');
ok('holding ← moves only one lane (no key repeat)', (await lane()) === 0);
await p.mouse.click(W * 0.2, H * 0.45); await p.waitForTimeout(100);
ok('click on the left half of the scene → left lane', (await lane()) === -1);
await p.mouse.click(W * 0.8, H * 0.45); await p.waitForTimeout(450);
s = await st(); ok('click on the right half → back to the centre lane', (await lane()) === 0 && Math.abs(s.steer) < 0.05, `x=${s.steer.toFixed(2)} lanes`);
// turbo (the speed before the press is the baseline: on a slow renderer the boost is already under way a few round trips later)
const vPre = (await st()).vel;
await p.click('#turbo');
await p.waitForTimeout(100);
let tb = await p.evaluate(() => { const T = MC.state().T; const t = MC.tl.turboAt(T); return t && { antic: t.antic, onGrid: (() => { const k = (t.I - MC.tl.phaseAt(T).seg.C) / 0.25; return Math.abs(k - Math.round(k)) < 1e-6; })() }; });
ok('NITRO fires, impact quantised to the half-beat', tb && tb.onGrid && tb.antic >= 0.2 - 1e-9 && tb.antic <= 0.45 + 1e-9, JSON.stringify(tb));
await p.click('#turbo', { force: true }); await p.keyboard.press('KeyT'); await p.keyboard.press('ArrowUp'); await p.waitForTimeout(50);
const nT = await p.evaluate(() => MC.tl.nitros(MC.state().T).length);
ok('no overlapping nitro', nT === 1, `bursts=${nT}`);
const rdy = await p.evaluate(() => document.getElementById('turbo').dataset.ready);
ok('nitro shows it is not ready once the charge is spent', rdy === 'false' && (await p.getAttribute('#turbo', 'data-n')) === '0');
const boost = await p.evaluate(async (v0) => { await new Promise((r) => setTimeout(r, 900)); return { v0, v1: MC.state().road.vel }; }, vPre);
ok('nitro boosts the speed', boost.v1 > boost.v0 * 1.5, `${boost.v0.toFixed(0)} → ${boost.v1.toFixed(0)} u/s`);
ok('free mode hides the game HUD and never ends the run', await p.evaluate(() => getComputedStyle(document.getElementById('ghud')).visibility === 'hidden' && !MC.state().ui.g.over));
// the deck is the settings panel behind the gear key: closed until asked for, and opening it pauses the run
ok('the settings panel is closed, and takes no room on screen', await p.evaluate(() => document.getElementById('deck').hidden && document.getElementById('deck').getBoundingClientRect().width === 0));
await p.click('#settings'); await p.waitForTimeout(400);
ok('the gear key opens the settings panel and pauses the run', (await p.locator('.preset[data-p="1"]').isVisible()) && await p.evaluate(() => !!MC.state().ui.g.paused));
// presets
await p.click('.preset[data-p="1"]'); await p.waitForTimeout(300);
s = await st(); ok('preset B selected', s.preset === 1);
// music pause
await p.click('#play'); await p.waitForTimeout(800);
s = await st(); ok('music pause', s.music === false);
await p.click('#play'); await p.waitForTimeout(200);
s = await st(); ok('music resume', s.music === true);
// mute & volume
await p.click('#mute'); const mu = await p.evaluate(() => MC._audio.muted); ok('mute', mu === true); await p.click('#mute');
await p.locator('#vol').fill('40'); const vol = await p.evaluate(() => MC._audio.volume); ok('volume slider', Math.abs(vol - 0.4) < 0.01, `vol=${vol}`);
// difficulty: the starting level, remembered in this browser, recorded for the next run (this run keeps its own)
{ const lv0 = await p.evaluate(() => MC.tl.stateAt(MC.state().T).g.lvN);
  await p.locator('#diff').fill('9'); await p.waitForTimeout(400);
  const d = await p.evaluate(() => ({ read: document.getElementById('diff-lv').textContent, name: document.getElementById('diff-name').textContent, stored: localStorage.getItem('mc86.lv'), ev: MC.events().filter((e) => e.type === 'diff').map((e) => e.lv), lv: MC.tl.stateAt(MC.state().T).g.lvN }));
  ok('the DIFFICULTY slider sets the level the next run starts at: LV 9 · WANTED, kept in this browser, this run unchanged', d.read === 'LV 9' && d.name === 'WANTED' && d.stored === '9' && d.ev.join() === '9' && d.lv === lv0, JSON.stringify(d));
  await p.locator('#diff').fill('0'); await p.waitForTimeout(400); }
// closing the panel leaves the run paused; P resumes it
await p.click('#deck-close'); await p.waitForTimeout(300);
ok('closing the settings panel leaves the run paused, with the pause menu', await p.evaluate(() => document.getElementById('deck').hidden && MC.state().ui.g.paused && !document.getElementById('paused').hidden));
await p.keyboard.press('o'); await p.waitForTimeout(200); await p.keyboard.press('Escape'); await p.waitForTimeout(200);
ok('O opens the settings panel, Esc closes it', await p.evaluate(() => document.getElementById('deck').hidden && MC.state().ui.g.paused));
await p.keyboard.press('p'); await p.waitForTimeout(900);
ok('P resumes the run', await p.evaluate(() => !MC.state().ui.g.paused && MC.state().thr > 0.8));
await p.screenshot({ path: 'renders/test_cruise.png' });
// Shift fires the nitro too (in free mode the charge is back seven seconds after it was used)
await p.waitForFunction(() => MC.tl.turboReady(MC.state().T) >= 1, null, { timeout: 15000 });
await p.keyboard.press('ShiftLeft'); await p.waitForTimeout(80);
ok('Shift fires the nitro', (await p.evaluate(() => MC.tl.nitros(MC.state().T).length)) === 2);
// pause menu → home screen → START winds the tape on and drives (the intro only opens the first start of a visit)
await p.waitForTimeout(6000);
await p.keyboard.press('KeyP'); await p.waitForTimeout(300);
ok('P pauses and opens the menu (RESUME, RESTART, HOME)', await p.evaluate(() => !document.getElementById('paused').hidden && document.activeElement.id === 'resume' && !!document.getElementById('restart').offsetParent && !!document.getElementById('home2').offsetParent));
await p.click('#home2'); await p.waitForTimeout(1200);
s = await st(); ok('HOME → home screen with START, and no separate replay-intro button', s.phase === 'home' && await p.evaluate(() => getComputedStyle(document.getElementById('start-wrap')).visibility === 'visible' && !document.getElementById('replay') && document.getElementById('paused').hidden && getComputedStyle(document.getElementById('drivebar')).visibility === 'hidden'));
await p.click('#start'); await p.waitForTimeout(300);
s = await st(); ok('START on the home screen → the tape rewinds', s.phase === 'rewind');
await p.waitForTimeout(1500);
s = await st(); ok('… and the run starts without the intro', s.phase === 'cruise' && s.ct < 1.6, `${s.phase} ct=${s.ct?.toFixed(2)}`);
// home again: Enter starts, and S pressed during the rewind skips the intro as it begins
await p.keyboard.press('Escape'); await p.waitForTimeout(200); await p.keyboard.press('KeyH'); await p.waitForTimeout(1300);
s = await st(); ok('Esc pauses, H goes home', s.phase === 'home');
await p.keyboard.press('Enter'); await p.waitForTimeout(250); await p.keyboard.press('KeyS'); await p.waitForTimeout(1300);
s = await st(); ok('Enter on the home screen (S during the rewind changes nothing): the run starts', s.phase === 'cruise' && s.ct < 1.6, `ct=${s.ct?.toFixed(2)}`);
const ign = await p.evaluate(() => { const sg = MC.tl._derive().segs[0]; return sg.end - sg.s; });
ok('opening length 26.000 s', Math.abs(ign - 26) < 1e-9, ign.toFixed(6));
// frame timing (headless GPU)
const perf = await p.evaluate(async () => { const d = []; let l = performance.now(); await new Promise((r) => { let n = 0; const f = (t) => { d.push(t - l); l = t; if (++n < 240) requestAnimationFrame(f); else r(); }; requestAnimationFrame(f); }); d.sort((a, b) => a - b); return { median: d[120], p95: d[228], tier: MC.tier }; });
console.log('frame ms (headless, rAF cadence):', JSON.stringify(perf));
console.log('console errors/warnings:', errors.length ? '\n  ' + errors.join('\n  ') : 'none');
await b.close();
