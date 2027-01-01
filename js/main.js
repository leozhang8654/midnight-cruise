// MIDNIGHT CRUISE — 1986 · boot, master clock, render loop, inspection API.
import * as THREE from '../vendor/three.module.min.js';
import { SEED } from './cue.js';
import { easeIs } from './game.js';
import { Timeline, CANONICAL } from './timeline.js';
import { World } from './world.js';
import { Title } from './title.js';
import { Post } from './post.js';
import { frameState, FRAME } from './director.js';
import { UI } from './ui.js';
import { AudioEngine } from './audio/engine.js';
import { SkillObserver } from './skill.js';
import { Monitor } from './monitor.js';
import { Dda, DDA } from './dda.js';
import { DdaRl, RL, keepLv, keepMix, keepStart } from './dda-rl.js';
import { POLICY } from './dda-policy.js';
import { Telemetry } from './telemetry.js';

const Q = new URLSearchParams(location.search);
// framing tuning hook: ?frame.vWide=58&frame.carKWide=6 … overrides FRAME (js/director.js)
for (const [k, v] of Q) if (k.startsWith('frame.') && k.slice(6) in FRAME && isFinite(+v)) FRAME[k.slice(6)] = +v;
const reducedMQ = matchMedia('(prefers-reduced-motion: reduce)');
const app = { reduced: Q.get('reduced') === '1' || (Q.get('reduced') !== '0' && reducedMQ.matches) };
reducedMQ.addEventListener?.('change', (e) => { if (!Q.has('reduced')) app.reduced = e.matches; });

const canvas = document.getElementById('gl');
const fixedW = +Q.get('w') || 0, fixedH = +Q.get('h') || 0;
if (fixedW && fixedH) { Object.assign(canvas.style, { width: fixedW + 'px', height: fixedH + 'px' }); document.documentElement.style.cssText += `;width:${fixedW}px;height:${fixedH}px`; }

const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: Q.has('capture') });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.autoClear = false;

const fontsReady = Promise.race([
  Promise.all(['600 64px "Chakra Petch"', '700 16px "Chakra Petch"', '400 20px "VT323"'].map((f) => document.fonts.load(f))),
  new Promise((r) => setTimeout(r, 1500)),
]);
await fontsReady;

// Phones and tablets get the lite render path and lower quality tiers; ?lite=0/1 overrides. An iPad with a trackpad
// reports a fine pointer and a Mac user agent, so it is caught by its touch points (Macs report none).
const mobile = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 600
  || /Android|iPhone|iPad|iPod|Mobile/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const lite = Q.has('lite') ? Q.get('lite') !== '0' : mobile;
const tl = new Timeline();
const world = new World(SEED, { lite });
const title = new Title();
const post = new Post(renderer, { lite });
const audio = new AudioEngine();
audio.prepare();

// ── master clock ──────────────────────────────────────────────────────────
const t0 = performance.now();
let drift = 0, frozen = Q.has('t'), frozenT = +Q.get('t') || 0;
const perfScene = (p = performance.now()) => (p - t0) / 1000 + drift;
const now = () => (frozen ? frozenT : perfScene());
let lastHeard = null, syncP = null, goodRate = 0;
function syncClock(p) {
  const heard = audio.heardSceneTime(p);
  if (heard === null || frozen || audio.status !== 'running') { lastHeard = null; goodRate = 0; return; }
  // follow the audio clock only while it advances at a believable real-time rate
  if (lastHeard !== null && p - syncP > 5) {
    const rate = (heard - lastHeard) / ((p - syncP) / 1000);
    goodRate = rate > 0.95 && rate < 1.05 ? Math.min(goodRate + 1, 30) : 0;
  }
  lastHeard = heard; syncP = p;
  if (goodRate < 10) return;
  // Slew (never jump) the picture clock towards the audio clock; ignore implausible readings.
  const err = heard - perfScene(p);
  if (Math.abs(err) < 0.2) drift += Math.max(-0.001, Math.min(0.001, err * 0.05));
}

app.tl = tl; app.audio = audio; app.now = now;
app.addEvent = (type, data = {}) => {
  const t = Math.max(now(), tl.frontier() - 1e-6);
  const ev = tl.add(type, t, data);
  audio.send(ev);
  return ev;
};
// the level a run starts at: the one chosen in the settings; with the learned difficulty and none chosen, part-way up
// (RL.START, or higher for a driver the runs before showed to be good: ddaKeep), except on a player's very first run
const startLv = () => (app.startLv | 0) || (ddaKind === '2' && !ddaFirst ? keepStart(ddaKeep) : 0);
app.start = () => {
  const ph = tl.phaseAt(now());
  // from the home screen: a new run. The intro played when the game was opened; from then on the tape only winds on (a skip sent
  // with the start, as if SKIP INTRO had been pressed at once)
  if (ph.phase === 'home') { if (ph.ht > 0.45) { if (ddaKind === '2') app.addEvent('diff', { lv: startLv() }); app.addEvent('start'); app.addEvent('skip'); } return; }
  if (ph.phase !== 'idle') return;
  // each visit gets its own traffic (the seed travels with the start event, so replays stay exact); ?seed= pins it,
  // ?free=1 is the plain cruise with no traffic
  const seed = Q.has('seed') ? +Q.get('seed') | 0 : (Math.random() * 0x7fffffff) | 0;
  app.addEvent('start', { seed, free: Q.get('free') === '1' ? 1 : 0, lv: startLv() });
  audio.start(perfScene, () => tl.serialize());
};

if (Q.get('script') === 'canonical') tl.load(CANONICAL);
else if (Q.get('events')) { try { tl.load(JSON.parse(Q.get('events'))); } catch (e) { console.warn(e); } }

const ui = new UI(app);
// the skill observer watches every run (it only reads the timeline); ?ai=1 or the ` key shows what it thinks
const skill = new SkillObserver(), monitor = new Monitor(skill, { open: Q.get('ai') === '1' });
let skillErr = false;
// dynamic difficulty: the learned controller (js/dda-rl.js) is on unless the address says otherwise: ?dda=0 is the fixed
// climb, ?dda=1 the rule-based controller (js/dda.js), ?dda=2 the learned one. Either controller reads the observer and sets
// the pace of the level and the easing of the road through timeline events, like any input. On by default on GitHub Pages
// and itch.io alike; not on by itself in a free cruise (nothing to adjust).
const ddaKind = !Q.has('capture') && !Q.has('events') && !Q.get('script') ? Q.get('dda') ?? (Q.get('free') === '1' ? null : '2') : null;
// (how the learned controller sets the road speed: with the level, and ahead of it on a clean streak, as the game is played.
// The ways it was set before can still be had, to compare by feel: ?speed=1 the speed goes with the level and no more,
// ?speed=0 it only follows the distance driven. See speedPace in js/dda-rl.js.)
const spMode = Q.has('speed') && /^[012]$/.test(Q.get('speed')) ? +Q.get('speed') : 2;
const dda = ddaKind === '1' ? new Dda(skill) : ddaKind === '2' ? new DdaRl(skill, POLICY, { speed: spMode }) : null, ddaVer = ddaKind === '2' ? RL.VER : DDA.VER;
if (dda) dda.kind = ddaKind;
monitor.dda = dda;
let ddaRun = null, ddaFirst = false, ddaKeep = null, ddaKeep0 = null, ddaSentLv = -1;
try { ddaFirst = !localStorage.getItem('mc-dda-played'); } catch (_) { /* no storage: treat every run as a later one */ }
// what the runs before showed of this driver, as the level the next run should start near (kept in this browser only; never sent)
try { const v = parseFloat(localStorage.getItem('mc-dda-start')); if (Number.isFinite(v)) ddaKeep = Math.max(0, Math.min(RL.KEEP.max, v)); } catch (_) { /* no storage: every run starts at RL.START */ }
function ddaStep() {
  if (skill.run !== ddaRun) {                 // a new run
    ddaRun = skill.run; dda.newRun(ddaFirst); ddaKeep0 = ddaKeep;
    if (ddaRun && ddaFirst) {
      ddaFirst = false; try { localStorage.setItem('mc-dda-played', '1'); } catch (_) { /* ignore */ }
      if (ddaKind === '2') app.addEvent('diff', { lv: startLv() });       // (the runs after the very first start part-way up, also one restarted from the pause menu)
    }
  }
  const g = skill.lastG;
  if (ddaKind === '2' && ddaRun && g) {
    // what this run shows of the driver moves what is remembered half of the way (from where it stood when the run began)
    const k = keepMix(ddaKeep0, keepLv(skill.snapshot(), g.gt));
    if (k !== ddaKeep && k !== null) { ddaKeep = k; try { localStorage.setItem('mc-dda-start', String(k)); } catch (_) { /* ignore */ } }
    // … and once the run is over, the next one (a retry too) is told where to start
    if (g.over && !ddaFirst && startLv() !== ddaSentLv) { ddaSentLv = startLv(); app.addEvent('diff', { lv: ddaSentLv }); }
  }
  if (!ddaRun || !g || g.over) return;
  const r = dda.decide(g.gt, g);
  if (!r) return;
  if (r.rate !== undefined && r.rate !== (g.lvR ?? 1)) app.addEvent('pace', { rate: r.rate });
  if (r.ease !== undefined && !easeIs(g, r.ease)) app.addEvent('ease', { e: r.ease });
  if (r.speed !== undefined && r.speed !== (g.spR ?? 1)) app.addEvent('speed', { rate: r.speed });
}
// (should the observer or the controller ever stop with an error, nobody is left to take a hurried pace back or to stop a level
// that is being brought down: back to the usual pace, or a hold.
// The easing stays as it is, it only makes things kinder; but a supply made scarce goes back to the usual.)
function ddaSafe() {
  try {
    const g = skill.lastG, r = g?.lvR ?? 1;
    if (dda && (r > 1 || r < 0)) app.addEvent('pace', { rate: r > 1 ? 1 : 0 });
    const sp = g?.spR ?? 1;
    if (dda && (sp > 1 || sp < 0)) app.addEvent('speed', { rate: sp > 1 ? 1 : 0 });       // (… and the same for the pace of the road speed)
    if (dda && g && g.ezS < 0) app.addEvent('ease', { e: [g.ezT || 0, g.ezG || 0, g.ezP || 0, 0] });
  } catch (_) { /* nothing more to do */ }
}
// run statistics for tuning the difficulty (js/telemetry.js): read-only, and switched off in tools / captures
const telemetry = Q.has('capture') || Q.has('events') || Q.get('script') ? null : new Telemetry(app, { mobile, Q });
if (telemetry) telemetry.mount();
let telErr = false;
for (const t of ['pointerdown', 'keydown', 'touchend']) addEventListener(t, () => audio.resume(), { capture: true, passive: true });

// ── sizing & adaptive quality ─────────────────────────────────────────────
// Tier 0 renders a full Retina laptop screen natively (3456×2234 ≈ 7.7 MP); slower frames step down a tier.
const TIERS = [
  { budget: 7.8e6, msaa: 4, dpr: 2 },
  { budget: 4.6e6, msaa: 4, dpr: 2 },
  { budget: 2.6e6, msaa: 2, dpr: 1.5 },
  { budget: 1.3e6, msaa: 2, dpr: 1.25 },
  { budget: 0.75e6, msaa: 0, dpr: 1 },
  // lite only (phones / tablets): below one pixel per CSS pixel
  { budget: 0.5e6, msaa: 0, dpr: 1 },
  { budget: 0.34e6, msaa: 0, dpr: 0.75 },
];
const lowest = lite ? TIERS.length - 1 : 4;
let tier = Q.has('tier') ? +Q.get('tier') : mobile ? 3 : 0;
let cssW = 0, cssH = 0, outW = 0, outH = 0;
function resize() {
  cssW = fixedW || innerWidth; cssH = fixedH || innerHeight;
  const T = TIERS[tier];
  const dpr = Q.has('capture') ? 1 : Math.min(devicePixelRatio || 1, T.dpr);
  renderer.setPixelRatio(dpr);
  renderer.setSize(cssW, cssH, false);
  outW = Math.round(cssW * dpr); outH = Math.round(cssH * dpr);
  const scale = Math.min(1, Math.sqrt(T.budget / (outW * outH)));
  post.setSize(outW, outH, scale, T.msaa);
}
addEventListener('resize', resize);
resize();

let ema = 16.7, lastP = 0, calm = 0, hot = 0, frames = 0, tooHot = -1;
function adapt(dt) {
  if (Q.has('capture') || Q.has('tier')) return;
  ema += (dt - ema) * 0.05;
  if (ema > 21) { hot += dt; calm = 0; } else if (ema < 12.5) { calm += dt; hot = 0; } else { hot = Math.max(0, hot - dt); calm = 0; }
  if (hot > (lite ? 800 : 1200) && tier < lowest) { tooHot = Math.max(tooHot, tier); tier++; hot = 0; ema = 16; resize(); }
  // lite never climbs back into a tier that already ran too hot (no see-sawing, and each resize is a hitch on a phone)
  if (calm > 6000 && tier > (mobile ? 2 : 0) && !(lite && tier - 1 <= tooHot)) { tier--; calm = 0; resize(); }
}

// ── frame ─────────────────────────────────────────────────────────────────
const poster = document.getElementById('poster');
const hud = document.getElementById('hud');
if (Q.has('hud')) hud.hidden = false;
let firstFrame = true;
const stats = { frames: 0, dts: [], work: [] };
const syncPx = new Uint8Array(4);

function render(T) {
  const s = frameState(tl, T, outW, outH, { reduced: app.reduced });
  world.update(s, outW, outH, post.W, post.H);
  title.update(s, outW, outH);
  title.scene.updateMatrixWorld(true);
  const W2 = title.width / 2;
  const g = title.project(s.post.glint.tx - W2, s.post.glint.ty - 50);
  const f = title.project(s.post.flare.tx - W2, s.post.flare.ty - 50);
  // 180° shutter: while the title is flying, average 8 sub-frames across half a frame
  let subs = null;
  if (s.title.blur && !app.reduced) { const N = lite ? 4 : post.W * post.H > 4e6 ? 5 : 8, SH = 1 / 120; subs = []; for (let k = 0; k < N; k++) subs.push(frameState(tl, T - (k * SH) / (N - 1), outW, outH, { reduced: false })); }
  post.render(world, title, s, g, f, subs);
  ui.update(s, T, cssW, cssH);
  return s;
}

function frame(p) {
  const dt = lastP ? p - lastP : 16.7; lastP = p;
  syncClock(p);
  if (!frozen) ui.pump();
  const T = now();
  if (!frozen) { ui.announce(T); ui.tally(T); }
  if (!frozen && telemetry && !telErr) { try { telemetry.sample(tl, T, dt); } catch (e) { telErr = true; console.warn('telemetry stopped', e); } }   // (before the skill observer, so a run that just ended is summarised whole)
  if (!frozen && !skillErr) { try { skill.sample(tl, T); if (dda) ddaStep(); monitor.update(p); } catch (e) { skillErr = true; console.warn('skill observer stopped', e); ddaSafe(); } }   // (it must never take the game down)
  let s;
  if (Q.has('perf')) {
    const a = performance.now(); s = render(T);
    const gl = renderer.getContext(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, syncPx);
    stats.work.push(performance.now() - a);
  } else s = render(T);
  if (firstFrame) { firstFrame = false; poster.remove(); window.__firstFrameMs = performance.now() - t0; }
  adapt(dt);
  if (Q.has('perf')) { stats.frames++; stats.dts.push(dt); }
  if (!hud.hidden && (frames++ % 6 === 0)) hud.textContent = `T ${T.toFixed(3)}  ${s.phase}${s.it !== null ? ' it ' + s.it.toFixed(3) : ''}${s.ct !== null ? ' ct ' + s.ct.toFixed(2) : ''}\nfps ${(1000 / ema).toFixed(0)}  tier ${tier}  ${outW}x${outH} → ${post.W}x${post.H}\nthr ${s.thr.toFixed(2)} steer ${s.steer.toFixed(2)} v ${s.road.vel.toFixed(1)}  audio ${audio.state}  ev ${tl.events.length}`;
  window.__ready = true;
  if (!Q.has('capture')) requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ── inspection API (deterministic seek / replay / capture) ────────────────
window.MC = {
  tl, CANONICAL,
  seek(T) { frozen = true; frozenT = T; render(T); return T; },
  play() { frozen = false; drift = frozenT - (performance.now() - t0) / 1000; if (Q.has('capture')) requestAnimationFrame(frame); },
  events: () => tl.serialize(),
  load(list) { tl.events.length = 0; tl._invalidate(-Infinity); tl.load(list); },
  _r: renderer, _post: post, _world: world, _title: title, _audio: audio,
  lite, stats, state: (T) => frameState(tl, T ?? now(), outW, outH, { reduced: app.reduced }),
  get tier() { return tier; },
  dda: dda ? { ver: ddaVer, policy: ddaKind === '2' ? POLICY.id : null, log: () => dda.log.slice(), state: () => ({ rate: dda.rate, ease: dda.ease, parts: dda.ez ? dda.ez.slice() : null, speed: dda.sp ?? null, lead: dda.lead ?? null }), speed: ddaKind === '2' ? spMode : null } : null,
  skill: () => skill.snapshot(), skillSummary: () => skill.summary() ?? skill.lastSummary ?? null,
  telemetry,
};
