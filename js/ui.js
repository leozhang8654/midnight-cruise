// DOM layer: accessible controls, input → timeline events, and per-frame UI state.
// All UI motion (pop-in, drag, settle) is evaluated from the timeline, not CSS transitions.
import { PRESETS, IGN, GAME, drumPulse } from './cue.js';
import { clamp, lerp, smooth, spring, ring, sat, easeOutCubic } from './util.js';
import { CHAIN_NAME } from './director.js';
import { startDist, baseAt, gearAtDist } from './game.js';
import { GOALS, progress, setRecords, load as loadGoals, saveGoal, saveRecords } from './goals.js';

const $ = (id) => document.getElementById(id);
const CIRC = 282.74;
const fmt = (n) => Math.round(n).toLocaleString('en-US');
// The results screen. Grades by score, and what each is called; the score lines in the order they are counted; when each part
// of the screen arrives (seconds after the panel opens).
export const GRADES = [['D', 0, 'SUNDAY DRIVER'], ['C', 15000, 'STREET RACER'], ['B', 50000, 'OUTLAW'], ['A', 120000, 'ROAD PHANTOM'], ['S', 250000, 'MIDNIGHT LEGEND']];
export const gradeOf = (score) => { let k = 0; for (let i = 0; i < GRADES.length; i++) if (score >= GRADES[i][1]) k = i; return k; };
const RS_ROWS = ['dist', 'pass', 'near', 'smash', 'dodge', 'cells', 'draft'];
export const RS = { row0: 0.3, rowGap: 0.13, rowDur: 0.32, total: 1.5, grade: 1.85, best: 2.25, done: 2.7 };

export class UI {
  constructor(app) {
    this.app = app;
    this.el = {
      osd: $('osd'), osdText: $('osd-text'), osdClock: $('osd-clock'), startWrap: $('start-wrap'), start: $('start'),
      skip: $('skip'), drivebar: $('drivebar'), turbo: $('turbo'), turboRing: $('turbo-ring'), turboState: $('turbo-state'),
      gain: $('gain'), buff: $('buff'), buffBar: $('buff-bar'), buffX: $('buff-x'), speedo: $('speedo'), cine: $('cine'), cineCap: $('cine-cap'), deck: $('deck'), deckShade: $('deck-shade'), deckClose: $('deck-close'), settings: $('settings'), play: $('play'), mute: $('mute'), vol: $('vol'), diff: $('diff'), diffLv: $('diff-lv'), diffName: $('diff-name'), diffStars: $('diff-stars'), diffNote: $('diff-note'), auto: $('auto'), autoFill: $('auto-fill'),
      lcdName: $('lcd-name'), lcdLed: $('lcd-led'), lcdMeter: $('lcd-meter'), lcdCount: $('lcd-count'), reelL: $('reel-l'), reelR: $('reel-r'),
      presets: [...document.querySelectorAll('.preset')], canvas: $('gl'), spd: $('spd'), spdBar: $('spd-bar'), hints: $('hints'),
      ghud: $('ghud'), gScore: $('g-score'), gMult: $('g-mult'), gCells: $('g-cells'), gStars: $('g-stars'), gTail: $('g-tail'), gTailBar: $('g-tail-bar'), gTailText: $('g-tail-text'), gLives: $('g-lives'), gTapes: $('g-tapes'), gear: $('gear'),
      homeScore: $('home-score'), hsLast: $('hs-last'), hsBest: $('hs-best'), home: $('home'), home2: $('home2'), restart: $('restart'), ovRk: document.querySelector('.ov-rk'), ovStar: $('ov-star'), gLv: $('g-lv'),
      gpops: $('gpops'), pops: [...$('gpops').children], police: $('police'), pause: $('pause'), paused: $('paused'), resume: $('resume'), over: $('over'), overTitle: $('over-title'), revive: $('revive'), live: $('g-live'),
      ovScore: $('ov-score'), ovBest: $('ov-best'), ovBestL: $('ov-best-l'), ovSpeed: $('ov-speed'), ovCombo: $('ov-combo'), ovTapes: $('ov-tapes'),
      energy: $('energy'), cellBar: $('g-cellbar'), cellNext: $('g-cellnext'), cellPlus: $('g-cellplus'),
      chain: $('chain'), chN: $('ch-n'), chCap: $('ch-cap'), chPts: $('ch-pts'), chBar: $('ch-bar'), chHit: $('ch-hit'), chX: document.querySelector('.ch-x'),
      rsCard: $('rs-card'), rsRun: $('rs-run'), rsSub: $('rs-sub'), rsGrade: $('rs-grade'), rsLetter: $('rs-letter'), rsRank: $('rs-rank'), rsBest: $('rs-best'), rsNext: $('rs-next'),
      rsRows: [...$('rs-rows').children], rsStats: $('rs-stats'), rsTime: $('rs-time'), rsTake: $('rs-take'), rsNitro: $('rs-nitro'), ovBtns: document.querySelector('#over .ov-btns'),
      retry: $('retry'), recs: [...document.querySelectorAll('#rs-stats em[data-rec]')],
      homeGoal: $('home-goal'), hgCap: $('hg-cap'), hgText: $('hg-text'), goal: $('goal'), goalCap: $('goal-cap'), goalText: $('goal-text'),
      rsGoal: $('rs-goal'), rgCap: $('rg-cap'), rgText: $('rg-text'), rgState: $('rg-state'), rgNext: $('rg-next'), pzGoal: $('pz-goal'), pgCap: $('pg-cap'), pgText: $('pg-text'), pgState: $('pg-state'),
    };
    this.best = 0; this.last = -1;      // best score (kept in this browser) and the last run's score, for the home screen
    try { this.best = +localStorage.getItem('mc86.best') || 0; } catch (_) { /* storage unavailable: best score lasts for this visit */ }
    // goals and records (js/goals.js): how many goals are ticked off, the best single-run numbers, and the goal of the run being driven
    { const g = loadGoals(); this.goalN = g.n; this.rec = g.rec; this.gr = null; this.noGoals = new URLSearchParams(location.search).get('free') === '1'; }
    // the level a run starts at (settings · DIFFICULTY), remembered in this browser; the start event carries it
    let lv0 = 0; try { lv0 = +localStorage.getItem('mc86.lv') || 0; } catch (_) { /* not stored */ }
    app.startLv = Math.max(0, Math.min(GAME.lvCap, lv0 | 0));
    // the sound of an energy cell being picked up: 'c' (felt), chosen by the player from five designs (a … e, see js/audio/synth.js);
    // ?cell=b tries another, ?cell=off none
    { const q = new URLSearchParams(location.search).get('cell'); app.cellSound = q === 'off' ? '' : q && 'abcde'.includes(q[0]) ? q[0] : 'c'; }
    this.el.diff.max = String(GAME.lvCap); this.el.diff.value = String(app.startLv); this.diffRead(app.startLv);
    this.el.lcdMeter.innerHTML = '<i></i>'.repeat(8);
    this.meterBars = [...this.el.lcdMeter.children];
    this.el.spdBar.innerHTML = '<i></i>'.repeat(14);
    this.spdSegs = [...this.el.spdBar.children];
    this.cache = {};
    this.bind();
  }

  ev(type, data = {}) { return this.app.addEvent(type, data); }
  sfx(name, p) { this.ev('sfx', p ? { name, p } : { name }); }

  phase() { return this.app.tl.phaseAt(this.app.now()).phase; }

  bind() {
    const E = this.el;
    E.start.addEventListener('click', () => this.app.start());
    E.skip.addEventListener('click', () => this.skip());
    E.turbo.addEventListener('pointerdown', (e) => e.preventDefault());   // a pointer press must not leave the focus here (Space would then press the button again)
    E.turbo.addEventListener('click', () => this.turbo());
    E.pause.addEventListener('click', () => this.pause(true));
    E.resume.addEventListener('click', () => this.pause(false));
    E.restart.addEventListener('click', () => this.restart());
    E.home.addEventListener('click', () => this.home());
    E.home2.addEventListener('click', () => this.home());
    E.revive.addEventListener('click', () => this.revive());
    E.retry.addEventListener('click', () => this.retry());
    E.over.addEventListener('pointerdown', (e) => { if (!e.target.closest('button')) this.rsSkip = this.rs; });      // a tap on the results skips the count
    E.play.addEventListener('click', () => { const on = this.app.tl.musicAt(this.app.now()).on; this.ev('music', { on: !on }); this.sfx('clunk'); });
    E.mute.addEventListener('click', () => { const m = !this.app.audio.muted; this.app.audio.setMuted(m); this.ev('mute', { on: m }); this.sfx('click'); E.mute.setAttribute('aria-pressed', String(m)); E.mute.setAttribute('aria-label', m ? 'Unmute' : 'Mute'); });
    E.auto.addEventListener('click', () => { const on = !this.app.tl.autoOn(this.app.now()); this.ev('auto', { on }); this.sfx('click'); });
    E.vol.addEventListener('input', () => { const v = E.vol.value / 100; this.app.audio.setVolume(v); clearTimeout(this._vt); this._vt = setTimeout(() => this.ev('vol', { v }), 120); });
    E.presets.forEach((b) => b.addEventListener('click', () => { const p = +b.dataset.p; if (this.app.tl.envTarget(this.app.now()) !== p) { this.ev('env', { preset: p }); this.sfx('select'); } }));
    E.diff.addEventListener('input', () => {
      const lv = Math.max(0, Math.min(GAME.lvCap, E.diff.value | 0));
      if (lv === this.app.startLv) return;
      this.app.startLv = lv; this.diffRead(lv); this.sfx('tick');
      try { localStorage.setItem('mc86.lv', String(lv)); } catch (_) { /* not stored */ }
      clearTimeout(this._dt); this._dt = setTimeout(() => this.ev('diff', { lv: this.app.startLv }), 150);   // the next run starts there
    });
    // settings: the cassette deck (music, volume, colours) is a panel behind the gear key, so it takes none of the road
    E.settings.addEventListener('click', () => this.settings(E.deck.hidden));
    E.deckClose.addEventListener('click', () => this.settings(false));
    E.deckShade.addEventListener('click', () => this.settings(false));
    // lane change: ← → / A D, or a tap / click on the left or right half of the scene (fires on press, no wait)
    const cv = E.canvas;
    cv.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this.lane(e.clientX < innerWidth / 2 ? -1 : 1);
    });
    // keyboard
    const interactive = (t) => t && t !== document.body && t.matches && t.matches('button, input, a, [tabindex]');
    addEventListener('keydown', (e) => {
      const k = e.key, down = k === 'ArrowDown', space = k === ' ' || e.code === 'Space';
      if (space || down) {                                   // Space starts and resumes (the car has no brake: it drives flat out)
        if (space && interactive(document.activeElement)) return;      // a focused button takes Space itself
        e.preventDefault();
        if (e.repeat) return;
        const ph = this.phase();
        if (ph === 'idle' || ph === 'home') { if (space) this.app.start(); return; }
        if (this.isPaused()) { if (space) this.pause(false); return; }
        return;
      }
      if (e.repeat) return;
      const ph = this.phase();
      if (k === 'ArrowLeft' || k === 'a' || k === 'A') { e.preventDefault(); this.lane(-1); }
      else if (k === 'ArrowRight' || k === 'd' || k === 'D') { e.preventDefault(); this.lane(1); }
      else if (k === 't' || k === 'T' || k === 'ArrowUp' || k === 'w' || k === 'W' || k === 'Shift') { e.preventDefault(); this.turbo(); }
      else if (k === 'o' || k === 'O') this.settings(E.deck.hidden);
      else if (k === 'Escape' && !E.deck.hidden) this.settings(false);
      else if (k === 'p' || k === 'P') { if (!E.deck.hidden) this.settings(false); else this.pause(!this.isPaused()); }
      else if (k === 'Escape') { if (ph === 'ign' || ph === 'rewind') this.skip(); else this.pause(!this.isPaused()); }
      else if (k === 's' || k === 'S') this.skip();
      else if (k === 'r' || k === 'R') { if (this.overState()) this.revive(); else if (this.isPaused()) this.restart(); }
      else if (k === 'n' || k === 'N') this.retry();
      else if (k === 'h' || k === 'H') this.home();
      else if (k === 'm' || k === 'M') E.mute.click();
      else if (k === 'Enter' && !interactive(document.activeElement)) {
        const st = this.overState();
        if (ph === 'idle' || ph === 'home') this.app.start(); else if (this.isPaused()) this.pause(false); else if (st) { if (st.tapes > 0) this.revive(); else this.retry(); }
      }
      else if (/^[1-4]$/.test(k) && ph !== 'idle' && ph !== 'home') E.presets[+k - 1].click();
    });
    const release = () => { this.pause(true, true); };
    addEventListener('blur', release);
    document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
    if (matchMedia('(pointer: coarse)').matches) { $('start-note').textContent = 'Sound on · Tap left / right to change lane · Energy charges the nitro'; document.body.classList.add('touch'); }
  }

  // the difficulty readout: the level, what it is called, and the wanted stars a run at that level never drops below
  diffRead(lv) {
    const E = this.el, F = GAME.starFloorLv;
    const floor = lv >= F[3] ? 4 : lv >= F[2] ? 3 : lv >= F[1] ? 2 : 1;
    E.diffLv.textContent = 'LV ' + lv;
    E.diffName.textContent = ['ROOKIE', 'STREET', 'WANTED', 'MOST WANTED'][floor - 1];
    E.diffStars.textContent = '★'.repeat(floor) + '☆'.repeat(5 - floor);
    // … and the speed it starts at: what a run from level 0 is doing by then
    const d = startDist(lv), mph = Math.round(baseAt(d) * GAME.mph), gear = gearAtDist(d) + 1, t = lv * GAME.lvEvery;
    E.diffNote.textContent = lv ? `Starts at ${mph} MPH in gear ${gear}, the speed of a run ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')} in. The level climbs one every ${GAME.lvEvery} s.`
      : `Starts at ${mph} MPH in first gear. The level climbs one every ${GAME.lvEvery} s.`;
    E.diff.setAttribute('aria-valuetext', `Level ${lv}, ${E.diffName.textContent.toLowerCase()}`);
    E.diff.closest('.diff').dataset.tier = String(floor);
  }

  // open or close the settings panel; opening it during a run pauses the run (it stays paused when the panel closes)
  settings(on) {
    const E = this.el;
    if (E.deck.hidden === !on) return;
    if (on) this.pause(true);
    E.deck.hidden = !on; E.deckShade.hidden = !on; E.settings.setAttribute('aria-expanded', String(!!on));
    this.sfx('tick');
    try { (on ? E.deckClose : E.settings).focus({ preventScroll: true }); } catch (_) { /* focus is a convenience */ }
  }

  // one lane left (−1) or right (+1); only while cruising
  lane(dir) {
    if (this.phase() !== 'cruise' || this.overState()) return;
    this.ev('lane', { dir });
  }
  // the run is over (crashed or busted): returns the simulation state once the panel accepts input
  overState() {
    const tl = this.app.tl, st = tl.stateAt(tl.frontier());
    return st.over && this.app.now() - st.overT >= GAME.overLock ? st : null;
  }
  isPaused() { const tl = this.app.tl; return !!tl.stateAt(tl.frontier()).paused; }
  // Pause or resume the run. auto: the window lost focus or the tab was hidden — only a live run with traffic pauses.
  pause(on, auto = false) {
    if (this.phase() !== 'cruise') return;
    const tl = this.app.tl, st = tl.stateAt(tl.frontier());
    if (!st.run || st.over || this.app.now() < st.hold || !!st.paused === !!on || (auto && st.g.free)) return;
    this.ev('pause', { on: !!on }); this.sfx('clunk');
  }
  // remember the score of the run that is ending (and the best one, in this browser)
  commit(st) {
    if (st.g.free) return;
    this.last = Math.floor(st.g.score);
    if (this.last > this.best) { this.best = this.last; try { localStorage.setItem('mc86.best', String(this.best)); } catch (_) { /* not stored */ } }
  }
  // which menu is open: the pause menu or the EJECT panel (null while driving)
  menu() {
    if (this.phase() !== 'cruise') return null;
    const tl = this.app.tl, st = tl.stateAt(tl.frontier());
    if (!st.run) return null;
    if (st.over) return this.app.now() - st.overT >= GAME.overLock ? st : null;
    return st.paused ? st : null;
  }
  // back to the home screen — from the pause menu, or after a crash (a new run always starts from there)
  home() { const st = this.menu(); if (!st) return; this.commit(st); this.ev('home'); this.sfx('clunk'); }
  // a new run right away, from the pause menu or (retry) from the results screen. The intro has been seen: the tape only winds on
  // (a skip sent with the restart, as if SKIP INTRO had been pressed at once)
  restart() { const st = this.menu(); if (!st || st.over) return; this.commit(st); this.ev('restart'); this.ev('skip'); this.sfx('clunk'); }
  retry() { const st = this.overState(); if (!st) return; this.commit(st); this.ev('restart'); this.ev('skip'); this.sfx('clunk'); }
  skip() { const ph = this.phase(); if (ph === 'ign' || ph === 'rewind') this.ev('skip'); }      // the intro opens every start; this cuts it short
  revive() { const st = this.overState(); if (st && st.tapes > 0) this.ev('revive'); }
  // Sounds for what the simulation just derived (close calls, crashes …). Only the picture's timeline announces:
  // it never runs ahead of the visitor's input, so a sound is never played for something that is then avoided.
  announce(T) {
    if (this.annT === undefined || T < this.annT || T - this.annT > 0.5) { this.annT = T; return; }
    const evs = this.app.tl.gameEvents(this.annT, T); this.annT = T;
    if (!evs.length) return;
    // where it happened, left or right of the car (−1 … +1), so it is heard there
    const cx = this.app.tl.stateAt(T).x, pan = (lane) => Math.max(-1, Math.min(1, (lane * 5 - cx) / 7.5));
    const r2 = (x) => Math.round(x * 100) / 100;
    for (const e of evs) {
      const k = e.k;
      if (k === 'near') this.sfx('near');
      else if (k === 'smash') {              // a link in the smash chain: the crunch, and its note a step higher each time; a milestone gets a chord
        const tier = GAME.chainTier.indexOf(e.n) + 1;
        this.sfx('smash', { pan: r2(pan(e.lane)), v: e.type >= 5 ? 1.05 : e.type === 3 ? 1 : 0.85, n: e.n, ...(e.type === 3 || e.type >= 5 ? { big: 1 } : {}), ...(tier ? { tier } : {}) });
        this.buzz(tier ? [30, 30, 60] : 22);
      }
      else if (k === 'chainend') { if (e.n >= 2) this.sfx('bank', { n: e.n }); }
      else if (k === 'cell') { if (this.app.cellSound) { this.cellFlip = !this.cellFlip; this.sfx('cell', { k: this.app.cellSound, pan: this.cellFlip ? 0.18 : -0.18 }); } }
      else if (k === 'outrun') this.sfx('outrun', { pan: e.who === 'ic' ? r2(e.side * 0.8) : 0 });
      else if (k === 'wreck') { this.sfx('wreck', { pan: r2(pan(e.lane)) }); this.buzz(90); }
      else if (k === 'shake') this.sfx('chime');
      else if (k === 'swipe') { this.sfx('swipe', { pan: r2(Math.max(-1, Math.min(1, -e.dir * 0.8))) }); this.buzz(50); }
      else if (k === 'over') { this.sfx(e.kind === 2 ? 'bust' : 'crashfx'); this.buzz([140, 40, 80]); const sc = Math.floor(this.app.tl.stateAt(T).g.score); this.el.live.textContent = `${e.kind === 2 ? 'Busted.' : 'Crashed.'} Final score ${fmt(sc)}, grade ${GRADES[gradeOf(sc)][0]}. Press R to rewind the tape, N for a new run, or H for the home screen.`; }
      else if (k === 'gear') this.sfx('gear');
      else if (k === 'go') this.sfx('whoosh');
      else if (k === 'star') { if (e.up) this.sfx('siren'); }
      else if (k === 'stumble' || k === 'run') { if (e.by === 'hook') this.sfx('hook'); else if (e.by === 'ram' || e.by === 'slam' || e.by === 'heli') { this.sfx('hit'); this.buzz(70); } this.sfx('siren'); }
      else if (k === 'block' || k === 'weave') this.sfx('siren');
      else if (k === 'icwarn') this.sfx('yelp');
      else if (k === 'cutin') this.sfx('horn');
      else if (k === 'slam' || k === 'mirror') this.sfx('skid');
      else if (k === 'level') { if (e.n && e.up) this.sfx('alert'); }
      else if (k === 'clear') this.sfx('chime');
      else if (k === 'strike') this.sfx('burst', { d: r2(e.d || 0.45), pan: r2(pan(e.lane)) });
      else if (k === 'shove') { this.sfx('fling', { pan: r2((e.ic ? e.dir : 0) * 0.8) }); this.sfx('smash', { pan: r2((e.ic ? e.dir : 0) * 0.6), v: 0.9, n: e.n, big: 1, ...(GAME.chainTier.indexOf(e.n) + 1 ? { tier: GAME.chainTier.indexOf(e.n) + 1 } : {}) }); this.buzz([40, 30, 70]); }
      else if (k === 'charge') this.sfx('pickup');
      else if (k === 'tape') { this.sfx('tapeget'); this.buzz(30); this.el.live.textContent = `Spare tape picked up: ${e.n} of ${GAME.tapesMax}.`; }
      else if (k === 'full') this.sfx('chime');
      else if (k === 'revive') this.sfx('rewindlong');
    }
  }

  // The goal of the run being driven (live only, like announce): each run takes the goal that is up when it starts; the moment the
  // run reaches it, it is ticked off for good and the next run gets the next one.
  goals(T) {
    const tl = this.app.tl, st = tl.stateAt(T);
    if (this.noGoals || tl.phaseAt(T).phase !== 'cruise' || !st.run || !st.g || st.g.free) return;
    if (!this.gr || this.gr.run !== st.run) this.gr = { run: st.run, i: this.goalN < GOALS.length ? this.goalN : -1, done: false, doneT: -1e9, rec: { ...this.rec } };
    const R = this.gr, g = st.g;
    if (R.i < 0 || R.done || T < st.hold) return;
    // (the same numbers the results screen shows: see `stats` in js/director.js)
    const S = { passed: g.passed, cells: g.cells, near: g.near, bursts: g.bursts, chain: g.chainBest, time: g.gt, dodges: g.dodges, vmax: g.vmax, takedown: g.takedown, star: g.starMax };
    if (!progress(GOALS[R.i], S, Math.floor(g.score)).done) return;
    R.done = true; R.doneT = T; this.goalN = R.i + 1; saveGoal(this.goalN);
    if (!st.over) { this.sfx('chime'); this.el.live.textContent = `Goal complete: ${GOALS[R.i].text.toLowerCase()}.`; }
  }

  // a short buzz on phones that have one (Android; iOS has none), for the hits
  buzz(p) { try { if (!this.app.reduced && navigator.vibrate) navigator.vibrate(p); } catch (_) { /* no vibration */ } }
  // The results screen's sounds, as its parts arrive: a tick per line, the total landing, the grade's stamp, a fanfare for a new best.
  // (live only, like announce: called with the picture's clock)
  tally(T) {
    const R = this.rs; if (!R || this.el.over.hidden) { this.rsS = -1; return; }
    const u = this.rsSkip === R ? 99 : T - R.t0, at = [...R.rows.map((r, i) => [RS.row0 + i * RS.rowGap + 0.05, 'tally', { n: i }, r.pts > 0]), [RS.total, 'total', null, 1], [RS.grade, 'stamp', { g: R.g }, 1], [RS.best, 'fanfare', null, R.isNew]];
    if (this.rsK !== R || this.rsS < 0) { this.rsK = R; this.rsS = 0; }
    while (this.rsS < at.length && u >= at[this.rsS][0]) {
      const [t, name, p, on] = at[this.rsS++];
      if (on && (u - t < 0.25 || name === 'stamp' || name === 'fanfare')) this.sfx(name, p || undefined);        // (skipping the count leaves the stamp, and the fanfare)
    }
  }

  // The results screen at u seconds after it opened: the panel comes up, the title slams, the lines count in one after another and the
  // total runs up with them; then the total lands, the grade is stamped on, and the best score answers. All from the clock, no transitions.
  results(u, T, reduced) {
    const E = this.el, R = this.rs, C = this.cache, mv = reduced ? 0 : 1;
    if (this.rsSkip === R) u = 99;
    const key = R.t0.toFixed(3) + (u >= RS.done + 0.6 ? 'end' + (R.isNew ? Math.floor(T * 30) : '') : u.toFixed(3));
    if (C.rsU === key) return; C.rsU = key;
    const inK = smooth(u / 0.22);
    E.over.style.opacity = inK.toFixed(3);
    E.rsCard.style.transform = mv ? `translateY(${((1 - easeOutCubic(u / 0.3)) * 22).toFixed(1)}px)` : '';
    E.overTitle.style.transform = mv ? `scale(${(1 + 0.4 * Math.exp(-u / 0.07)).toFixed(3)})` : '';
    let sum = 0;
    R.rows.forEach((r, i) => {
      const t = RS.row0 + i * RS.rowGap, k = easeOutCubic((u - t) / RS.rowDur), a = sat((u - t) / 0.1), v = Math.round(r.pts * k);
      sum += r.pts * k;
      r.el.style.opacity = a.toFixed(2); r.el.style.transform = mv && k < 1 ? `translateX(${((1 - k) * 20).toFixed(1)}px)` : '';
      if (r.shown !== v) { r.shown = v; r.out.textContent = '+' + fmt(v); }
    });
    // the total: it runs up with the lines, then lands (a punch and a glow)
    const landed = u >= RS.total, tv = landed ? R.score : Math.min(R.score, Math.round(sum));
    if (R.tv !== tv) { R.tv = tv; E.ovScore.textContent = fmt(tv); }
    const lk = landed ? Math.exp(-(u - RS.total) / 0.12) : 0;
    E.ovScore.style.setProperty('--k', lk.toFixed(2)); E.ovScore.style.transform = mv && lk > 0.01 ? `scale(${(1 + 0.22 * lk).toFixed(3)})` : '';
    // the grade is stamped on: it comes down big and tilted, and rings as it lands; its name follows
    const gu = u - RS.grade, gk = gu <= 0 ? 0 : Math.min(1, gu / 0.14);
    E.rsGrade.style.opacity = gu > 0 ? 1 : 0;
    E.rsGrade.style.transform = mv ? `scale(${(gu <= 0 ? 2.4 : 1 + 1.4 * (1 - gk) * (1 - gk) + 0.12 * ring(gu - 0.14, 34, 0.3)).toFixed(3)}) rotate(${(-8 - 14 * (1 - gk)).toFixed(1)}deg)` : 'rotate(-8deg)';
    E.rsRank.style.opacity = sat((gu - 0.12) / 0.2).toFixed(2);
    const bu = u - RS.best, blink = R.isNew && bu > 0 ? (bu < 0.9 ? (Math.floor(bu * 9) % 2 ? 1 : 0.35) : 0.82 + 0.18 * Math.sin(T * 6)) : 1;
    E.rsBest.style.opacity = (sat(bu / 0.2) * blink).toFixed(2);
    E.rsNext.style.opacity = sat((u - RS.best - 0.25) / 0.3).toFixed(2);
    E.rsStats.style.opacity = sat((u - 0.5) / 0.4).toFixed(2);
    E.rsGoal.style.opacity = sat((u - RS.best - 0.1) / 0.3).toFixed(2);
  }

  turbo() {
    const T = this.app.now();
    if (this.app.tl.turboReady(T) >= 1) { this.ev('turbo'); this.fireT = T; }
  }


  pump() {}

  update(s, T, w, h) {
    const E = this.el, U = s.ui, C = this.cache;
    const set = (k, v, fn) => { if (C[k] !== v) { C[k] = v; fn(v); } };
    // OSD
    let icon = '', text = '';
    if (U.osd === 'PLAY') { icon = 'play'; text = 'PLAY'; }
    else if (U.osd === 'PAUSE') { icon = 'pause'; text = 'PAUSE'; }
    else if (U.osd === 'FF') { icon = 'ff'; text = 'FF'; }
    else if (U.osd === 'REW') { icon = 'rew'; text = 'REW'; }
    else if (U.osd) { icon = 'ch'; text = U.osd; }
    set('icon', icon, (v) => { if (v) E.osd.dataset.icon = v; else delete E.osd.dataset.icon; });
    set('osdText', text, (v) => { E.osdText.textContent = v; });
    const mins = Math.floor(T / 60) % 60;
    set('clock', mins, (m) => { E.osdClock.textContent = `AM 12:${String(m).padStart(2, '0')}`; });
    // start (first load and the home screen)
    const st = s.phase === 'ign' ? Math.max(0, 1 - s.it / 0.25) : +U.start;
    set('startA', st.toFixed(3), () => { E.startWrap.style.opacity = st; E.startWrap.style.visibility = st > 0 ? 'visible' : 'hidden'; E.startWrap.style.pointerEvents = st > 0.6 ? 'auto' : 'none'; E.startWrap.style.transform = `translate(-50%, calc(-50% + ${(1 - st) * 14}px)) scale(${1 + (1 - st) * 0.06})`; });
    set('homeS', U.home && this.last >= 0 ? this.last + '|' + this.best : '', (v) => { E.homeScore.hidden = !v; if (v) { E.hsLast.textContent = this.last.toLocaleString('en-US'); E.hsBest.textContent = this.best.toLocaleString('en-US'); } });
    { const n = this.goalN, gl = GOALS[n];
      set('homeG', !this.noGoals && st > 0 ? String(n) : '', (v) => { E.homeGoal.hidden = !v; if (v) { E.hgCap.textContent = gl ? `GOAL ${n + 1}/${GOALS.length}` : 'GOALS'; E.hgText.textContent = gl ? gl.text : `ALL ${GOALS.length} COMPLETE`; } }); }
    set('homeF', U.home && st > 0.9 ? 1 : 0, (v) => { if (v) { try { E.start.focus({ preventScroll: true }); } catch (_) { /* focus is a convenience */ } } });
    set('skip', U.skip, (v) => E.skip.classList.toggle('on', !!v));
    // the opening: letterbox bars slide in and out, lines are typed over the picture
    const bars = U.bars || 0;
    set('bars', bars.toFixed(3), () => { E.cine.style.visibility = bars > 0.004 ? 'visible' : 'hidden'; E.cine.style.setProperty('--k', bars.toFixed(3)); });
    set('cap', U.cap || '', (v) => { E.cineCap.textContent = v; });
    // drive controls: the nitro button's ring fills as the energy charges it; its pips are the charges in stock
    const ca = U.controls;
    set('ctrl', ca.toFixed(3), () => { E.drivebar.style.opacity = ca; E.drivebar.style.visibility = ca > 0.01 ? 'visible' : 'hidden'; E.drivebar.style.transform = `translateY(${(1 - ca) * 28}px)`; E.drivebar.style.pointerEvents = ca > 0.6 ? 'auto' : 'none'; });
    const active = s.phase === 'cruise', Gq = U.g;
    const stock = active && Gq && Gq.on ? Gq.nstock : 0, ready = active && U.ready >= 1;
    const boosting = active && Gq && Gq.on && this.app.tl.turboAt(T) ? 1 : 0;
    const chg = active && Gq && Gq.on ? (Gq.free ? Math.min(1, stock) : Gq.charge ?? 0) : 0, pct = Math.min(99, Math.floor(chg * 100));
    set('trb', stock + '|' + chg.toFixed(3), () => { E.turboRing.style.strokeDashoffset = CIRC * (1 - Math.min(1, chg)); E.turbo.dataset.n = stock; });
    set('trbR', `${ready}|${boosting}|${stock}|${active}|${stock ? '' : pct}`, () => { E.turbo.dataset.ready = String(ready); E.turbo.setAttribute('aria-disabled', ready ? 'false' : 'true'); E.turboState.textContent = boosting ? 'BOOST' : ready ? 'READY · ↑' : stock ? 'WAIT' : active ? (Gq && Gq.on && !Gq.free ? pct + '%' : 'CHARGING') : 'STANDBY'; });
    set('trbF', this.fireT !== undefined && T - this.fireT < 0.18 ? 'true' : 'false', (v) => { E.turbo.dataset.fire = v; });
    // speedometer (MPH from the simulated road speed) and the control hints
    const mph = Math.round(Math.abs(s.road.vel) * GAME.mph);
    set('spd', mph, (v) => { E.spd.textContent = String(Math.min(999, v)).padStart(3, '0'); });
    const segs = Math.round(Math.min(1, Math.abs(s.road.vel) / (GAME.gears[5] + GAME.creep[1])) * 14);   // (full at the top speed; a nitro burst pegs it)
    set('spdSeg', segs, (n) => this.spdSegs.forEach((g, i) => { g.className = i < n ? (i >= 10 ? 'on hot' : 'on') : ''; }));
    const ha = U.hint;
    set('hint', ha.toFixed(2), () => { E.hints.style.visibility = ha > 0.01 ? 'visible' : 'hidden'; E.hints.style.opacity = ha; E.hints.style.transform = `translateX(-50%) translateY(${(1 - ha) * 10}px)`; });
    // settings panel (the cassette deck): its displays are kept up to date while it is open; an audio problem shows on the gear key
    const vis = !E.deck.hidden;
    { const as = this.app.audio.status; set('alert', as === 'failed' || as === 'suspended' || as === 'stalled' ? '1' : '0', (v) => { E.settings.dataset.alert = v; }); }
    if (vis) {
      const as = this.app.audio.status;
      const lcd = as === 'failed' ? 'NO AUDIO' : as === 'suspended' ? 'TAP TO RESUME' : as === 'stalled' ? 'NO AUDIO OUT' : `${String.fromCharCode(65 + U.preset)} · ${PRESETS[U.preset]}`;
      set('lcd', lcd, (v) => { E.lcdName.textContent = v; });
      set('preset', U.preset, (p) => { E.presets.forEach((b, i) => b.setAttribute('aria-checked', String(i === p))); });
      set('auto', U.autoOn, (on) => { E.auto.setAttribute('aria-pressed', String(on)); E.auto.setAttribute('aria-label', on ? 'Automatic colour change: on' : 'Automatic colour change: off'); });
      set('autoP', U.autoP.toFixed(3), (v) => { E.autoFill.style.width = (+v * 100).toFixed(1) + '%'; });
      set('music', U.music, (m) => { E.play.setAttribute('aria-pressed', String(m)); E.play.setAttribute('aria-label', m ? 'Pause music' : 'Play music'); });
      set('led', U.music && as === 'running', (on) => E.lcdLed.classList.toggle('on', on));
      // reels (music-locked) and meter (from the cue sheet)
      const mt = U.music ? T : (C.pausedAt ?? T);
      if (U.music) C.pausedAt = undefined; else if (C.pausedAt === undefined) C.pausedAt = T;
      const ang = (mt * 2.4 + s.road.pos * 0.004) % (Math.PI * 2);
      E.reelL.setAttribute('transform', `translate(98 76) rotate(${(ang * 57.2958).toFixed(1)})`);
      E.reelR.setAttribute('transform', `translate(202 76) rotate(${(ang * 57.2958 * 1.3).toFixed(1)})`);
      let k = 0, sn = 0;
      if (U.music && (s.phase === 'cruise' || s.phase === 'ign')) {
        const dp = s.phase === 'ign' ? drumPulse('ign', s.it) : drumPulse('cruise', s.ct);
        k = Math.exp(-dp.kick / 0.12); sn = Math.exp(-dp.snare / 0.18);
      }
      const sx = (T * 8) % 1;
      this.meterBars.forEach((b, i) => {
        const f = i / 7;
        const v = U.music ? clamp(0.25 + 0.55 * k * (1 - f) + 0.6 * sn * f + 0.15 * Math.sin(T * 9 + i * 1.7) * (0.5 + U.thr) + 0.2 * U.thr, 0.08, 1) : 0.06;
        const hpx = Math.round(2 + v * 14);
        if (b._h !== hpx) { b._h = hpx; b.style.height = hpx + 'px'; }
      });
      const cnt = s.phase === 'cruise' ? Math.floor(s.ct) % 1000 : s.phase === 'ign' ? 0 : 0;
      set('cnt', cnt, (v) => { E.lcdCount.textContent = String(v).padStart(3, '0'); });
    }
    document.body.classList.toggle('steer', s.phase === 'cruise');
    this.updateGame(s, T);
  }

  // game HUD, pop-up callouts, police lights and the run-over panel — all derived from the frame state
  updateGame(s, T) {
    const E = this.el, C = this.cache, Gm = s.ui.g;
    const set = (k, v, fn) => { if (C[k] !== v) { C[k] = v; fn(v); } };
    const on = Gm && Gm.on && !Gm.free ? 1 : 0;
    set('gOn', on && !(Gm.over && Gm.overU >= GAME.overLock) ? 1 : 0, (v) => { E.ghud.style.visibility = v ? 'visible' : 'hidden'; });      // (the results screen has the score from there)
    set('gear', Gm && Gm.on ? Gm.gear : 0, (g) => { E.gear.textContent = g ? 'G' + g : ''; });
    // nitro: "+1 NITRO" rises from the button when the energy has filled a charge, and the button flashes gold; while a burst lasts
    // a gold panel over the controls says what it gives and how much of it is left, and the speedometer turns gold
    const gn = Gm && Gm.on ? Gm.gain : null;
    set('gain', gn ? gn.age.toFixed(2) + '|' + gn.n : '', () => {
      if (!gn) { E.gain.style.visibility = 'hidden'; return; }
      const a = gn.age, pop = 1 + 0.55 * Math.exp(-a / 0.12), y = -(6 + 44 * (1 - Math.exp(-a / 0.45))), op = a < 1.1 ? 1 : Math.max(0, 1 - (a - 1.1) / 0.5);
      E.gain.textContent = `+1 NITRO  ${gn.n}/${GAME.nitroMax}`;
      E.gain.style.visibility = 'visible'; E.gain.style.opacity = op.toFixed(3); E.gain.style.transform = `translateY(${y.toFixed(1)}px) scale(${pop.toFixed(3)})`;
    });
    set('gainF', gn && gn.age < 0.7 ? '1' : '0', (v) => { E.turbo.dataset.gain = v; });
    const bk = Gm && Gm.on ? Gm.boost || 0 : 0;
    set('buff', bk > 0 ? bk.toFixed(3) : '', (v) => {
      E.buff.style.visibility = v ? 'visible' : 'hidden';
      if (v) { E.buffBar.style.transform = `scaleX(${v})`; E.buff.style.opacity = Math.min(1, bk / 0.12).toFixed(3); E.buff.style.transform = `translateY(${((1 - Math.min(1, (1 - bk) / 0.04)) * 10).toFixed(1)}px)`; }
    });
    set('buffX', String(+(1 + GAME.nitroBoost).toFixed(2)), (v) => { E.buffX.textContent = `×${v} SPEED`; });
    set('spdB', bk > 0 ? '1' : '0', (v) => { E.speedo.dataset.boost = v; });
    if (on) {
      set('gScore', Gm.score, (v) => { E.gScore.textContent = v.toLocaleString('en-US'); });
      set('gBump', (Gm.bump || 0).toFixed(2), (v) => { E.gScore.style.transform = +v ? `scale(${(1 + 0.22 * v).toFixed(3)})` : ''; E.gScore.style.color = +v > 0.3 ? '#fff6c8' : ''; });   // points in a lump: the score jumps
      set('gMult', Gm.mult.toFixed(1), (v) => { E.gMult.textContent = '×' + v; });
      set('gStars', Gm.star + (Gm.lives < 2 ? 'h' : ''), () => { E.gStars.dataset.n = Gm.star; E.gStars.dataset.hot = Gm.lives < 2 ? '1' : '0'; });
      set('gLv', Gm.level, (v) => { E.gLv.textContent = 'LV ' + v; E.gLv.dataset.hot = v >= 6 ? '2' : v >= 3 ? '1' : '0'; });
      set('gTapes', Gm.tapes, (v) => { E.gTapes.dataset.n = v; });
      set('tapeK', s.reduced ? '0' : Math.exp(-(Gm.tapeAge ?? 9) / 0.22).toFixed(2), (v) => { E.gTapes.style.transform = +v > 0.01 ? `scale(${(1 + 0.6 * v).toFixed(3)})` : ''; E.gTapes.style.filter = +v > 0.01 ? `drop-shadow(0 0 ${(8 * v).toFixed(1)}px rgba(62, 244, 255, .95))` : ''; });      // a tape picked up: the rack jumps and glows
      set('gLives', Gm.over ? 0 : Gm.lives, (v) => { E.gLives.dataset.n = v; });
    }
    // a hit knocks the whole display: the HUD, the callouts and the drive bar jump with the camera (the `translate` property, so their own transforms stand)
    { const j = on && s.ui.jolt ? s.ui.jolt : null, lim = (v) => Math.max(-16, Math.min(16, Math.round(v * innerHeight * 0.3))), jx = j ? lim(j[0]) : 0, jy = j ? lim(-j[1]) : 0;
      set('jolt', jx + '|' + jy, () => { const v = jx || jy ? `${jx}px ${jy}px` : ''; for (const el of [E.ghud, E.gpops, E.drivebar, E.energy, E.chain, E.goal]) el.style.translate = v; }); }
    // energy: the cells picked up this run. Each one makes the number jump and glow; the bar under it fills towards the next spare tape
    set('enOn', on && !Gm.over ? 1 : 0, (v) => { E.energy.style.visibility = v ? 'visible' : 'hidden'; });
    set('enA', on && s.phase === 'cruise' ? smooth((s.ct - 1.25) / 0.4).toFixed(2) : '1', (v) => { E.energy.style.opacity = v; });      // (it comes in once the title has left that corner)
    if (on) {
      set('gCells', Gm.cells, (v) => { E.gCells.textContent = v; });
      const ca = Gm.cellAge ?? 9, ck = s.reduced ? 0 : Math.exp(-ca / 0.12);
      set('cellK', ck.toFixed(2), (v) => { E.energy.style.setProperty('--k', v); E.gCells.style.transform = +v > 0.01 ? `scale(${(1 + 0.3 * v).toFixed(3)})` : ''; });
      set('cellP', ca < 0.5 ? ca.toFixed(2) : '', (v) => { E.cellPlus.style.opacity = v ? (1 - ca / 0.5).toFixed(2) : 0; if (v) E.cellPlus.style.transform = `translateY(${(-ca * 26).toFixed(1)}px)`; });
      // the bar under it is the nitro's charge: how many more cells fill the next one
      const got = Gm.gain && Gm.gain.age < 1.6;
      set('cellBar', (got ? 1 : Gm.charge).toFixed(3), (v) => { E.cellBar.style.transform = `scaleX(${v})`; });
      set('cellNext', got ? 'got' : Gm.full ? 'full' : Gm.burning ? 'burn' : Gm.toGo, (v) => { E.cellNext.textContent = v === 'got' ? 'NITRO CHARGED' : v === 'full' ? 'NITRO FULL' : v === 'burn' ? 'NITRO BURNING' : `${v} TO NITRO`; E.energy.dataset.full = v === 'got' ? '1' : '0'; });
    }
    // the smash chain: the count slams in with every link, its points run up, the bar under it is the time left to add another. When the
    // chain ends it is banked: the total flashes and goes up into the score.
    {
      const ch = on ? Gm.chain : null, bk = on && !ch && !Gm.over ? Gm.bank : null, hit = on ? Gm.hit : null;
      set('chOn', ch || bk ? 1 : 0, (v) => { E.chain.style.visibility = v ? 'visible' : 'hidden'; });
      if (ch || bk) {
        const n = ch ? ch.n : bk.n, tier = ch ? ch.tier : -1, ha = ch && hit ? hit.age : 9, pk = s.reduced ? 0 : Math.exp(-ha / 0.09);
        set('chN', n, (v) => { E.chN.textContent = v; });
        set('chTier', (bk ? 'b' : '') + tier + (n > 1 ? 'c' : 's'), () => { E.chCap.textContent = bk ? 'CHAIN BANKED' : tier >= 0 ? CHAIN_NAME[tier] : n > 1 ? 'SMASH CHAIN' : 'SMASH'; E.chain.dataset.tier = String(tier + 1); E.chain.dataset.bank = bk ? '1' : '0'; });
        set('chPts', ch ? ch.pts : bk.pts, (v) => { E.chPts.textContent = '+' + fmt(v); });
        set('chBar', ch ? ch.left.toFixed(3) : '0', (v) => { E.chBar.style.transform = `scaleX(${v})`; });
        // the punch: the number jumps (more the longer the chain), tilts, and glows; a banked chain rises towards the score and fades
        const big = Math.min(1, (n - 1) / 9), up = bk ? bk.age : 0, a = bk ? Math.min(1, 1.4 - up / 1.2) * (1 - smooth((up - 1.1) / 0.5)) : 1;
        set('chK', pk.toFixed(2) + '|' + (bk ? up.toFixed(2) : '') + '|' + n, () => {
          E.chain.style.setProperty('--k', (bk ? Math.exp(-up / 0.2) : pk).toFixed(2));
          E.chX.style.transform = `scale(${(1 + (0.45 + 0.35 * big) * pk + (bk ? 0.3 * Math.exp(-up / 0.12) : 0)).toFixed(3)}) rotate(${(-4 * pk).toFixed(2)}deg)`;
          E.chain.style.opacity = a.toFixed(3);
          E.chain.style.transform = `scale(${(0.86 + 0.14 * Math.min(1, n / 3) + 0.1 * big).toFixed(3)}) translateY(${bk ? (-34 * smooth((up - 0.5) / 1.1)).toFixed(1) : 0}px)`;
        });
        // what the last link paid, drifting down from the meter
        const hv = ch && hit && hit.age < 0.7 ? hit : null;
        set('chHit', hv ? hv.age.toFixed(2) + '|' + hv.pts : '', (v) => {
          E.chHit.style.opacity = v ? Math.min(1, 1.5 - hv.age / 0.45).toFixed(2) : 0;
          if (v) { E.chHit.textContent = (hv.pol ? 'TAKEDOWN +' : '+') + fmt(hv.pts); E.chHit.style.transform = `translateY(${(hv.age * 22).toFixed(1)}px) scale(${(1 + 0.4 * Math.exp(-hv.age / 0.08)).toFixed(3)})`; }
        });
      }
    }
    // the run's goal: named as the run opens (once the title has left), and again, ticked, the moment it is reached
    {
      const R = on && !Gm.over && !Gm.rew && !Gm.paused && this.gr && this.gr.run === Gm.run && this.gr.i >= 0 ? this.gr : null, gl = R ? GOALS[R.i] : null;
      const du = R && R.done ? T - R.doneT : -1, hit = du >= 0 && du < 3.4;
      const a = !R || s.phase !== 'cruise' ? 0 : hit ? Math.min(1, du / 0.1) * (1 - smooth((du - 2.8) / 0.6)) : R.done ? 0 : smooth((s.ct - 3.2) / 0.4) * (1 - smooth((s.ct - 8.2) / 0.7));
      // (it sits under the ENERGY panel, clear of the callouts in the middle: placed there when it comes up)
      set('goalOn', a > 0.01 ? 1 : 0, (v) => { if (v) { const r = E.energy.getBoundingClientRect(); E.goal.style.left = Math.round(r.left) + 'px'; E.goal.style.top = Math.round(r.bottom + 8) + 'px'; } });
      set('goalA', a.toFixed(2) + (hit ? 'd' : ''), () => {
        E.goal.style.visibility = a > 0.01 ? 'visible' : 'hidden'; E.goal.style.opacity = a.toFixed(2); E.goal.dataset.done = hit ? '1' : '0';
        if (a > 0.01) { E.goalCap.textContent = hit ? '✓ GOAL COMPLETE' : `GOAL ${R.i + 1}/${GOALS.length}`; E.goalText.textContent = gl.text; }
      });
      set('goalK', hit && !s.reduced ? Math.exp(-du / 0.09).toFixed(2) : '0', (v) => { E.goal.style.transform = +v > 0.01 ? `scale(${(1 + 0.3 * v).toFixed(3)})` : ''; });
      // … and in the pause menu, with how far the run is
      const P = on && Gm.paused && !Gm.over && this.gr && this.gr.run === Gm.run && this.gr.i >= 0 ? this.gr : null, pz = P ? progress(GOALS[P.i], Gm.stats, Gm.score) : null;
      set('pzGoal', pz ? P.i + '|' + (P.done ? 'done' : pz.text) : '', (v) => {
        E.pzGoal.hidden = !v; if (!v) return;
        E.pgCap.textContent = `GOAL ${P.i + 1}/${GOALS.length}`; E.pgText.textContent = GOALS[P.i].text; E.pgState.textContent = P.done ? '✓ COMPLETE' : pz.text; E.pzGoal.dataset.done = P.done ? '1' : '0';
      });
    }
    // callouts: the three most recent, newest on top; they rise and fade with their age
    set('popLow', on && s.phase === 'cruise' && s.ct < GAME.introT ? 1 : 0, (v) => E.gpops.classList.toggle('low', !!v));   // below the title while it leaves
    const pops = on ? Gm.pops.slice(-3).reverse() : [];
    for (let i = 0; i < 3; i++) {
      const el = E.pops[i], p = pops[i], key = 'pop' + i;
      if (!p) { set(key, '', () => { el.style.visibility = 'hidden'; }); continue; }
      const a = Math.min(1, p.age / 0.08) * (1 - smooth((p.age - 1.1) / 0.5));
      const sc = s.reduced ? 1 : 1 + 0.35 * Math.exp(-p.age / 0.07);
      set(key, p.id + '|' + a.toFixed(2) + '|' + i + '|' + sc.toFixed(2), () => {
        if (el.textContent !== p.text) el.textContent = p.text;
        el.dataset.tone = p.tone; el.style.visibility = a > 0.01 ? 'visible' : 'hidden'; el.style.opacity = a * (1 - i * 0.28);
        el.style.transform = `translate(-50%, ${(i * 1.6).toFixed(2)}em) scale(${sc.toFixed(3)})`;   // newest on top, older ones below it
      });
    }
    // the police on the tail: for good once a life is gone (until nitro shakes them off), or for a moment after lingering on the brake
    // … and, for a few seconds after a hit, what to do about it. After that the hearts and the nitro button carry it.
    const hint = on && !Gm.over && Gm.hint > 0.01 ? Gm.hint : 0, tail = hint > 0 ? hint : on && !Gm.over && Gm.close > 0.001 ? Gm.close : 0;
    // (higher up only every second or third burst shakes them off: the hint says how many it takes now)
    const hl = on ? Gm.healLeft | 0 : 0;
    set('tailText', hint > 0 ? 1 + hl : 0, (v) => { E.gTailText.textContent = v ? (v === 1 ? 'NITRO SHAKES THEM OFF' : `${v === 2 ? 'TWO' : 'THREE'} NITROS SHAKE THEM OFF`) : 'POLICE ON YOUR TAIL'; E.gTail.dataset.hint = v ? 1 : 0; });
    set('tailA', (hint > 0 ? hint : 1).toFixed(2), (v) => { E.gTail.style.opacity = v; });
    set('trbS', on && !Gm.over && Gm.lives < 2 && Gm.nstock > 0 && !hl ? '1' : '0', (v) => { E.turbo.dataset.shake = v; });       // a charge in stock on the last life, and it will give the life back: the nitro button wears a pink ring
    // where not every burst gives the life back, the button shows whether the next one will (a green plus, lit or out)
    set('trbH', on && !Gm.over && !Gm.free && Gm.healEvery > 1 ? (hl ? '0' : '1') : '', (v) => { E.turbo.dataset.heal = v; });
    set('tail', tail.toFixed(3), () => { E.gTail.style.visibility = tail > 0 ? 'visible' : 'hidden'; E.gTailBar.style.transform = `scaleX(${(hint > 0 ? 0 : tail).toFixed(3)})`; });
    // police lights at the bottom corners, alternating red and blue: faint while they hang back, strong on the tail
    // (steady when motion is reduced)
    const lvl = !on || Gm.paused || Gm.rew ? 0 : Gm.over === 2 ? 1 : Gm.over ? 0 : Gm.pol ? 0.85 : 0.16 + 0.07 * Gm.star;
    const ph = s.reduced ? 0.5 : (T * (lvl > 0.5 ? 2.6 : 1.3)) % 1;
    let l = s.reduced ? lvl * 0.5 : lvl * (ph < 0.5 ? 1 : 0.12), r = s.reduced ? lvl * 0.5 : lvl * (ph < 0.5 ? 0.12 : 1);
    if (lvl && Gm.ic) { const fl = s.reduced ? 0.7 : (T * 6) % 1 < 0.5 ? 1 : 0.2; if (Gm.ic < 0) l = Math.max(l, fl); else r = Math.max(r, fl); }   // an interceptor on that shoulder: that corner flashes fast
    set('pol', lvl ? l.toFixed(2) + r.toFixed(2) : '', (v) => { E.police.style.visibility = v ? 'visible' : 'hidden'; if (v) { E.police.children[0].style.opacity = l; E.police.children[1].style.opacity = r; } });
    // run over → the results screen. Its content is set once, when it opens; then every part arrives on its cue (see results())
    const show = on && Gm.over && Gm.overU >= GAME.overLock ? Gm.run * 10 + Gm.over : 0;
    set('over', show, (v) => {
      E.over.hidden = !v;
      if (!v) { this.rs = null; return; }
      const S = Gm.stats, P = S.pts, score = Gm.score, prev = this.best, isNew = score > prev && score > 0;
      this.last = score;
      if (isNew) { this.best = score; try { localStorage.setItem('mc86.best', String(this.best)); } catch (_) { /* not stored */ } }
      E.over.dataset.kind = String(Gm.over);
      E.overTitle.textContent = Gm.over === 2 ? 'BUSTED' : 'WRECKED';
      E.rsRun.textContent = 'RUN ' + String(Gm.run).padStart(2, '0');
      const tm = Math.floor(S.time), mmss = `${Math.floor(tm / 60)}:${String(tm % 60).padStart(2, '0')}`;
      E.rsSub.innerHTML = `<b>${'★'.repeat(S.star)}${'☆'.repeat(5 - S.star)}</b> · THREAT LV ${S.level}${S.lv0 ? ` · FROM LV ${S.lv0}` : ''}`;
      // the score, line by line. Each line is rounded; the distance line takes up the difference, so the column adds up to the total exactly
      const rows = RS_ROWS.map((k) => ({ k, pts: Math.round(P[k]) })), rest = rows.slice(1).reduce((a, r) => a + r.pts, 0);
      rows[0].pts = Math.max(0, score - rest);
      const what = { dist: (S.dist / 1000).toFixed(2) + ' KM', pass: '×' + S.passed, near: '×' + S.near, smash: S.smash ? `×${S.smash} · BEST CHAIN ×${S.chain}` : '×0', dodge: '×' + S.dodges, cells: '◆ ' + S.cells, draft: '' };
      rows.forEach((r, i) => { const li = E.rsRows[i]; li.dataset.zero = r.pts > 0 || (r.k === 'cells' && S.cells) ? '0' : '1'; li.children[1].textContent = what[r.k]; r.el = li; r.out = li.children[2]; });
      const g = gradeOf(score), G = GRADES[g], nx = GRADES[g + 1];
      E.rsGrade.dataset.g = G[0]; E.rsLetter.textContent = G[0]; E.rsRank.textContent = G[2];
      E.rsNext.textContent = nx ? `${fmt(nx[1] - score)} TO RANK ${nx[0]}` : 'TOP RANK';
      E.ovBest.textContent = fmt(isNew ? score : prev); E.ovBestL.textContent = isNew ? (prev > 0 ? '★ NEW BEST · WAS ' + fmt(prev) : '★ NEW BEST') : 'BEST'; if (isNew) E.ovBest.textContent = ''; E.rsBest.dataset.new = isNew ? '1' : '0';
      E.ovScore.dataset.v = fmt(score);
      E.ovSpeed.innerHTML = Math.round(S.vmax * GAME.mph) + '<small>MPH</small>'; E.rsTime.textContent = mmss; E.ovCombo.textContent = '×' + S.chain; E.rsTake.textContent = S.takedown; E.rsNitro.textContent = S.bursts;
      E.ovStar.textContent = '★'.repeat(S.star) + '☆'.repeat(5 - S.star);
      // the records: under each number the best it has been in one run, or that this run is the new best (set against the records
      // as they stood when the run started, so a rewound run is not called a record over itself)
      { const R = this.gr && this.gr.run === Gm.run ? this.gr : null, { out, changed } = setRecords(R ? { ...R.rec } : { ...this.rec }, S);
        if (setRecords(this.rec, S).changed || changed) saveRecords(this.rec);
        ['mph', 'time', 'chain', 'takedown', 'bursts'].forEach((k, i) => { const o = out[k], el = E.recs[i]; el.textContent = o.isNew ? '★ NEW BEST' : o.best ? 'BEST ' + o.show(Math.max(o.best, this.rec[k] || 0)) : ''; el.parentNode.dataset.new = o.isNew ? '1' : '0'; });
        // the goal of this run: reached, or how far it got; and what comes next
        const gl = R && R.i >= 0 ? GOALS[R.i] : null, all = !gl && this.goalN >= GOALS.length && !this.noGoals;
        E.rsGoal.hidden = !(gl || all);
        if (gl) {
          const p = progress(gl, S, score), done = R.done || p.done, nx = done ? GOALS[R.i + 1] : null;
          E.rgCap.textContent = `GOAL ${R.i + 1}/${GOALS.length}`; E.rgText.textContent = gl.text; E.rgState.textContent = done ? '✓ COMPLETE' : p.text;
          E.rgNext.textContent = done ? (nx ? 'NEXT · ' + nx.text : `ALL ${GOALS.length} COMPLETE`) : ''; E.rsGoal.dataset.done = done ? '1' : '0';
        } else if (all) { E.rgCap.textContent = 'GOALS'; E.rgText.textContent = `ALL ${GOALS.length} COMPLETE`; E.rgState.textContent = '✓'; E.rgNext.textContent = ''; E.rsGoal.dataset.done = '1'; }
      }
      const can = Gm.tapes > 0;
      E.ovTapes.textContent = Gm.tapes === 1 ? '1 TAPE' : Gm.tapes + ' TAPES'; E.revive.disabled = !can; E.ovRk.hidden = !can;
      this.rs = { key: v, t0: T - Gm.overU + GAME.overLock, rows, score, g, isNew };
      try { (can ? E.revive : E.retry).focus({ preventScroll: true }); } catch (_) { /* focus is a convenience */ }
    });
    if (show && this.rs) this.results(Gm.overU - GAME.overLock, T, s.reduced);
    const pz = Gm && Gm.on && Gm.paused && !Gm.over ? 1 : 0;
    set('paused', pz, (v) => { E.paused.hidden = !v; if (v) { try { E.resume.focus({ preventScroll: true }); } catch (_) { /* focus is a convenience */ } } });
    set('pauseBtn', Gm && Gm.on && !Gm.over && !Gm.paused && !Gm.rew ? 1 : 0, (v) => E.pause.classList.toggle('on', !!v));
  }
}
