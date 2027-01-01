// Run statistics for tuning the difficulty (DDA roadmap, stage five). One summary per run, sent to the collector in server/.
// Shared by default; the player can switch it off in the settings (DATA), which also forgets this browser's id, and can ask for
// everything sent from this browser to be deleted. Nothing here touches the game: it only reads the timeline.
//
// What a run summary holds: counts, a few rates, and when in the run the hits and the difficulty changes came (see record()).
// No raw input (but for a tester's own runs, below), no clock time, no device fingerprint:
// the collector stamps the day itself, and keeps no IP address.
//
//   ENDPOINT    the collector's address. Empty = off: no request, no id, nothing stored, nothing on screen.
//               Also off on localhost and for a file opened from disk.
//   ?tester=1   marks this browser as a tester's (the developer's own runs): every run asks the difficulty question, and the data is
//               tagged so it is looked at apart from the public's. ?tester=0 clears it.
//               A tester's runs also carry what was pressed and when (stats.inputs: lane changes, nitro, pause, rewind,
//               and what the difficulty controller set), exactly enough to play the run again in the simulator
//               (tools/replay.mjs). Nobody else's runs do.
//   ?collect=   a local collector for testing (localhost / 127.0.0.1 only).
import { GAME } from './cue.js';
import { DT } from './timeline.js';

export const ENDPOINT = 'https://mc-stats.midnight-cruise-1986.workers.dev';
export const SCHEMA = 1;
export const GAME_REV = 56;        // the game's revision (bump with each gameplay revision)
export const DDA_VER = 0;          // 0 = the fixed climb (one level every 20 s: ?dda=0). With dynamic difficulty on, the run reports MC.dda.ver instead:
                                   // 1 = the rule-based controller (js/dda.js), 2 and up = the learned one (js/dda-rl.js), which also names its
                                   // network in MC.dda.policy

const MAX_QUEUE = 20, MAX_BYTES = 8000, MAX_MARKS = 150, MAX_KNOBS = 240;
const ASK_EVERY = 5, ASK_PER_DAY = 2, ASK_MIN_S = 10;

// ── a tester's inputs ───────────────────────────────────────────────────────────────────────────────────────
// The game is its event log played through a fixed-step simulation (js/timeline.js), so a run is told exactly by: its seed
// and starting level, when in the session it began (t0, at the simulation's step n0: the steps' times are one running sum,
// and the game compares against them), the car as it stood then, and each input with the step it took effect at (steps
// counted from the run's first). tools/replay.mjs plays such a record again.
//   l   the lane changes, two base-36 digits each: (steps since the one before) × 2 + (1 = to the right); 'zz' = 647 steps
//       with nothing in them
//   e   everything else, as [step, what, …]: 't' nitro (and when it was pressed: the burst is timed to the music from the
//       press itself), 'p' pause (1 on, 0 off), 'r' rewind, 'pace' / 'ease' / 'speed' what the difficulty controller set
//   n   the steps the run was watched for (the summary's score, level and counts are the game's after exactly that many) · cut: the step the list was cut short at (a run too long to send whole)
const GAP = 647, B36 = (v) => (v < 36 ? '0' : '') + v.toString(36);
export function inputsOf(tl, R, endT, upTo = Infinity) {
  const s = R.s0;
  if (!s || !Number.isFinite(R.runT)) return null;
  let T = R.runT, k = 0, kl = 0, l = '';
  const e = [], at = (t) => { while (T < t) { T += DT; k++; } return k; };      // (the simulation's own sum, so the same steps)
  for (const ev of tl.events) {
    if (ev.t < R.runT) continue;
    if (ev.t > endT) break;
    const ty = ev.type;
    if (ty !== 'lane' && ty !== 'turbo' && ty !== 'pause' && ty !== 'revive' && ty !== 'pace' && ty !== 'ease' && ty !== 'speed') continue;
    if (at(ev.t) > upTo) break;
    if (ty === 'lane') { let d = k - kl; kl = k; while (d >= GAP) { l += 'zz'; d -= GAP; } l += B36(d * 2 + (ev.dir > 0 ? 1 : 0)); }
    else if (ty === 'turbo') e.push([k, 't', ev.t]);
    else if (ty === 'pause') e.push([k, 'p', ev.on ? 1 : 0]);
    else if (ty === 'revive') e.push([k, 'r']);
    else if (ty === 'pace') e.push([k, 'pace', ev.rate]);
    else if (ty === 'speed') e.push([k, 'speed', ev.rate]);
    else e.push([k, 'ease', ev.e]);
  }
  const out = { v: 1, seed: R.g.seed, lv0: R.g.lv0, n0: Math.round(R.runT / DT), t0: R.runT, s: [R.C, ...s], l, e, n: Math.min(at(endT), upTo) };
  if (upTo < Infinity) out.cut = upTo;
  return out;
}
const K = { pid: 'mc86.pid', pkey: 'mc86.pkey', share: 'mc86.share', noticed: 'mc86.noticed', tester: 'mc86.tester', runs: 'mc86.runs', queue: 'mc86.queue', ask: 'mc86.ask' };
const get = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
const put = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) { /* storage unavailable */ } };
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = (crypto.getRandomValues(new Uint8Array(1))[0] & 15); return (c === 'x' ? r : (r & 3) | 8).toString(16); }));
const r1 = (x) => Math.round(x * 10) / 10, r2 = (x) => Math.round(x * 100) / 100;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };   // (local, never sent: only for "twice a day")

// which trained network drives the learned controller: a short word (letters, digits, . _ -), or nothing
const policyId = (dda) => { const p = dda && dda.policy; return (typeof p === 'string' || typeof p === 'number') && /^[\w.-]{1,24}$/.test(String(p)) ? String(p) : null; };
// how far the clean streaks have put the road speed ahead of the level by now (MC.dda.state().lead, in seconds of the usual
// pace), in levels' worth; null where the speed is not set that way
const leadOf = (dda) => { try { const s = dda && dda.speed === 2 && dda.state ? dda.state() : null; return s && Number.isFinite(s.lead) ? Math.round(Math.max(0, s.lead) / GAME.lvEvery * 10) / 10 : null; } catch (_) { return null; } };

export const DIFFICULTY = ['TOO EASY', 'EASY', 'JUST RIGHT', 'HARD', 'TOO HARD'];
export const NEXT = [['easier', 'EASIER'], ['same', 'SAME'], ['harder', 'HARDER']];

export class Telemetry {
  // app: the game (tl, now); opts: { mobile, lite, Q (URLSearchParams), endpoint }
  constructor(app, { mobile = false, Q = new URLSearchParams(location.search), endpoint = ENDPOINT } = {}) {
    this.app = app; this.mobile = mobile;
    const c = Q.get('collect');
    // on a developer's machine (localhost, a file opened from disk) nothing is collected unless ?collect= names a local collector
    const local = location.protocol === 'file:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    this.endpoint = c && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(c) ? c : local ? '' : endpoint;
    if (Q.get('tester') === '1') put(K.tester, '1'); else if (Q.get('tester') === '0') put(K.tester, null);
    this.tester = get(K.tester) === '1';
    // shared unless switched off; a browser that asks not to be tracked starts switched off
    if (get(K.share) === null) put(K.share, navigator.globalPrivacyControl || navigator.doNotTrack === '1' ? '0' : '1');
    if (this.endpoint && this.sharing && !get(K.pid)) this._newId();      // (no collector: no id is made, nothing is kept)
    this.lastT = -Infinity; this.ei = 0; this.cur = null; this.lastEnd = null;
    this.input = { kbd: 0, touch: 0, mouse: 0 };
    for (const t of ['keydown', 'pointerdown']) addEventListener(t, (e) => {
      if (!this.cur) return;
      const k = e.type === 'keydown' ? 'kbd' : e.pointerType === 'touch' || e.pointerType === 'pen' ? 'touch' : 'mouse';
      this.cur.input[k]++;
    }, { capture: true, passive: true });
    addEventListener('pagehide', () => { if (this.cur) this._finish('quit'); this.flush(true); });
    this.el = null;
    setTimeout(() => this.flush(), 4000);      // anything left from an earlier visit
  }

  get sharing() { return get(K.share) === '1'; }
  get pid() { return get(K.pid); }
  _newId() { put(K.pid, uuid()); put(K.pkey, uuid()); }

  // Switch sharing on or off. Off forgets this browser's id and drops what has not been sent yet.
  setSharing(on) {
    put(K.share, on ? '1' : '0');
    if (on) { if (!get(K.pid)) this._newId(); }
    else { put(K.pid, null); put(K.pkey, null); put(K.queue, null); }
    this.renderData();
  }
  // Ask the collector to delete everything sent from this browser; then start over with a new id (if sharing is on).
  async forget() {
    const pid = get(K.pid), pkey = get(K.pkey);
    let ok = true;
    if (pid && this.endpoint) {
      try { const r = await fetch(this.endpoint + '/v1/delete', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ pid, pkey }) }); ok = r.ok; } catch (_) { ok = false; }
    }
    put(K.queue, null); put(K.runs, null); put(K.ask, null);
    if (ok) { put(K.pid, null); put(K.pkey, null); if (this.sharing) this._newId(); }
    return ok;
  }

  // ── watching the runs (every frame, after the simulation; dt = the frame's length in ms) ─────────────────────
  sample(tl, T, dt = 0) {
    if (!(T > this.lastT)) return;
    this.tl = tl;
    const T0 = this.lastT; this.lastT = T;
    const ph = tl.phaseAt(T).phase, st = tl.stateAt(T), evs = tl.gameEvents(T0, T);
    const gtOf = (e) => r1(Math.max(0, st.g.gt - Math.max(0, T - e.t)));      // seconds of game time into the run when e happened
    // where the two difficulty knobs stand now, noted when it is not what was noted last (both turned at once: one row)
    const knob = (at) => {
      // (the easing as one number; where its four parts were set apart, they follow: see, room, police, supply)
      const g = st.g, k = this.cur.knobs, rate = g.lvR ?? 1, ease = r2(g.ez || 0), ez = [g.ezT || 0, g.ezG || 0, g.ezP || 0, g.ezS || 0], row = ez.every((v) => v === ez[0]) ? [rate, ease] : [rate, ease, ...ez], last = k[k.length - 1];
      if (!last ? rate === 1 && ease === 0 && row.length === 2 : last.length === row.length + 1 && row.every((v, i) => last[i + 1] === v)) return;
      if (last && last[0] === at) k[k.length - 1] = [at, ...row]; else if (k.length < MAX_KNOBS) k.push([at, ...row]);
    };
    for (const e of evs) {
      if (e.k === 'run') { if (this.cur) this._finish(this.cur.over ? this.cur.cause : 'quit'); if (!st.g.free) this._start(tl, T, st, e); }
      else if (!this.cur) continue;
      else if (e.k === 'over') { this.cur.over = 1; this.cur.cause = e.kind === 2 ? 'bust' : 'crash'; this.cur.overs++; }
      else if (e.k === 'revive') { this.cur.over = 0; this.cur.rewinds++; if (this.cur.rwT.length < MAX_MARKS) this.cur.rwT.push(r1(st.g.gt)); knob(r1(st.g.gt)); }   // (a rewind takes the knobs back too)
      // what a difficulty controller is judged by (tools/rl/run.mjs: REWARD): when the hits came, and where its two knobs stood
      else if (e.k === 'stumble' || e.k === 'crash' || e.k === 'bust') { if (this.cur.hitT.length < MAX_MARKS) this.cur.hitT.push(gtOf(e)); }
      else if (e.k === 'pace' || e.k === 'ease') knob(gtOf(e));
    }
    const R = this.cur;
    if (!R) return;
    // the run has ended once the home screen is back (a new run ends it above)
    if (ph === 'home' || ph === 'idle') { this._finish(R.over ? R.cause : 'quit'); return; }
    if (st.run !== R.n) return;
    const g = st.g;
    R.g = g; R.tapes = st.tapes; R.endT = T;
    // lane changes asked for, counted from the event log (it only grows at its end while a run is played)
    while (this.ei < tl.events.length && tl.events[this.ei].t <= T) { const e = tl.events[this.ei++]; if (e.type === 'lane' && e.t >= R.T) R.lanes++; }
    // frame rate while driving (a histogram of whole fps, so the 5th percentile costs nothing)
    if (ph === 'cruise' && !st.paused && !st.over && dt > 0 && dt < 250) { R.fps[Math.min(120, Math.round(1000 / dt))]++; R.frames++; R.ms += dt; }
    // the difficulty question, on the results screen
    const panel = st.over && T - st.overT >= GAME.overLock;
    if (panel && R.ask === undefined) R.ask = this._shouldAsk(R);
    this.render(panel ? R : null);
  }

  _start(tl, T, st, e = {}) {
    const n = (+get(K.runs) || 0) + 1; put(K.runs, String(n));
    while (this.ei < tl.events.length && tl.events[this.ei].t < T) this.ei++;
    this.cur = {
      id: uuid(), n: st.run, T, idx: n, lv0: st.g.lv0 | 0, g: st.g, tapes: st.tapes, over: 0, cause: 'quit', overs: 0, rewinds: 0, lanes: 0,
      input: { kbd: 0, touch: 0, mouse: 0 }, fps: new Uint32Array(121), frames: 0, ms: 0,
      gap: this.lastEnd === null ? null : r1((performance.now() - this.lastEnd) / 1000),
      ask: undefined, difficulty: null, next: null,
      hitT: [], rwT: [], knobs: [],
      runT: e.t, C: e.C, s0: e.s,          // (for a tester's inputs)
    };
  }

  _shouldAsk(R) {
    if (!this.endpoint || !this.sharing || R.g.gt < ASK_MIN_S) return false;
    if (this.tester) return true;
    let a; try { a = JSON.parse(get(K.ask) || 'null'); } catch (_) { a = null; }
    a = a || { last: -99, day: '', n: 0 };
    if (R.idx < 2 || R.idx - a.last < ASK_EVERY) return false;
    const d = today();
    if (a.day === d && a.n >= ASK_PER_DAY) return false;
    put(K.ask, JSON.stringify({ last: R.idx, day: d, n: a.day === d ? a.n + 1 : 1 }));
    return true;
  }

  _finish(cause) {
    const R = this.cur; this.cur = null; this.lastEnd = performance.now();
    this.render(null);
    if (!R || R.g.free || !this.sharing || !this.endpoint) return;
    if (R.g.gt < 1 && !R.overs) return;          // started and left at once: nothing to learn from
    R.cause = cause;
    this._queue(this.record(R));
    this.flush();
  }

  // the summary that is sent. Field names as in the stage-five design doc.
  record(R) {
    const g = R.g, fps = R.fps;
    let p5 = 0; { let acc = 0; const cut = R.frames * 0.05; for (let i = 0; i <= 120; i++) { acc += fps[i]; if (acc >= cut && R.frames) { p5 = i; break; } } }
    const inp = R.input, input = inp.touch >= inp.kbd && inp.touch >= inp.mouse && inp.touch ? 'touch' : inp.mouse > inp.kbd ? 'mouse' : 'kbd';
    let skill = null;
    try { skill = window.MC && MC.skillSummary ? MC.skillSummary() : null; } catch (_) { skill = null; }
    const host = location.hostname, dda = (window.MC && MC.dda) || null;
    const rec = {
      schema_ver: SCHEMA, run_id: R.id, pid: get(K.pid), pkey: get(K.pkey), game_rev: GAME_REV, build: window.__BUILD || null, dda_ver: dda ? dda.ver : DDA_VER, tester: this.tester ? 1 : 0,
      site: /itch\.(io|zone)$/.test(host) ? 'itch' : /github\.io$/.test(host) ? 'pages' : location.protocol === 'file:' ? 'file' : 'other',
      device: this.mobile ? (Math.min(screen.width, screen.height) < 600 ? 'phone' : 'tablet') : 'desktop', input,
      fps_avg: R.ms ? r1(R.frames * 1000 / R.ms) : null, fps_p5: R.frames ? p5 : null, render_tier: window.MC ? MC.tier : null,
      run_index: R.idx, gap_s: R.gap, start_lv: R.lv0, end_lv: g.lvN | 0, duration_s: r1(g.gt), score: Math.floor(g.score), end_cause: R.cause,
      rewinds: R.rewinds, overs: R.overs, lives_left: g.lives,
      survey_shown: R.ask ? 1 : 0, difficulty: R.difficulty, next_pref: R.next,
      stats: { lanes: R.lanes, passed: g.passed, near: g.near, smash: g.smash, chain: g.chainBest, takedown: g.takedown, dodges: g.dodges, cells: g.cells, charges: g.charges, bursts: g.bursts, star: g.starMax, vmax: Math.round(g.vmax * GAME.mph),
        tapes_out: g.tpN ?? null, tapes_got: g.tpGot ?? null, tapes_left: R.tapes ?? null,        // spare tapes: put on the road, picked up, unused at the end
        // for judging a difficulty controller on real runs the way training judges it on simulated ones (all in seconds of
        // game time): each hit, each rewind (where the run picked up again), each change of the knobs as [t, pace, ease]
        // (none = the fixed climb throughout), and which trained network was driving them (the learned controller only)
        // (speed_mode: how the learned controller was setting the road speed, MC.dda.speed: 2 with the level and ahead of it
        // on a clean streak, as the game is played; 1 with the level and no more, 0 by the distance driven: the ways it was
        // set before, still to be had with ?speed=; null under the rules or the fixed climb. speed_lead: in mode 2, how far
        // ahead of the level the clean streaks had put the speed when the run ended, in levels' worth)
        hit_t: R.hitT, rewind_t: R.rwT, knobs: R.knobs.length ? R.knobs : null, policy: policyId(dda), speed_mode: dda && (dda.speed === 0 || dda.speed === 1 || dda.speed === 2) ? dda.speed : null, speed_lead: leadOf(dda) },
      metrics: skill ? skill.metrics : null, timeline: skill ? skill.timeline : null, dda_log: dda && dda.log ? dda.log() : null,
    };
    // keep it small. The controller's own log goes first (stats.knobs says the same, shorter), then the timeline.
    const big = () => JSON.stringify(rec).length > MAX_BYTES;
    // a tester's run: what was pressed and when (the run can be played again from it, so the rest goes before it does)
    const ins = (upTo) => { try { return this.tester && this.tl ? inputsOf(this.tl, R, R.endT ?? R.runT, upTo) : null; } catch (_) { return null; } };
    const all = ins();
    if (all) rec.stats.inputs = all;
    if (big()) rec.dda_log = null;
    if (big()) rec.timeline = null;
    if (big()) rec.metrics = null;
    for (let upTo = all ? all.n : 0; all && big() && upTo > 240; ) { upTo = Math.floor(upTo * 0.85); rec.stats.inputs = ins(upTo); }
    return rec;
  }

  // ── sending ───────────────────────────────────────────────────────────────────────────────────────────────
  queue() { try { return JSON.parse(get(K.queue) || '[]'); } catch (_) { return []; } }
  _queue(rec) { const q = this.queue(); q.push(rec); while (q.length > MAX_QUEUE) q.shift(); put(K.queue, JSON.stringify(q)); }
  // Send what is waiting. text/plain keeps it a "simple" request (no CORS preflight). On the way out of the page: a beacon.
  async flush(leaving = false) {
    if (!this.endpoint || !this.sharing || this.sending) return;
    const q = this.queue();
    if (!q.length) return;
    const url = this.endpoint + '/v1/run';
    if (leaving) {
      if (navigator.sendBeacon) { const left = q.filter((r) => !navigator.sendBeacon(url, new Blob([JSON.stringify(r)], { type: 'text/plain' }))); put(K.queue, left.length ? JSON.stringify(left) : null); }
      return;
    }
    this.sending = true;
    try {
      for (const r of q) {
        let ok = false;
        try { const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(r), keepalive: true }); ok = res.ok || (res.status >= 400 && res.status < 500); } catch (_) { ok = false; }   // (4xx: the collector will never take it; drop it)
        if (!ok) break;
        put(K.queue, JSON.stringify(this.queue().filter((x) => x.run_id !== r.run_id)));
      }
    } finally { this.sending = false; }
  }

  // ── on screen: the question on the results screen, the one-time notice, and DATA in the settings ─────────────
  mount() {
    if (!this.endpoint) return;         // no collector yet: nothing on screen (nothing would be sent)
    const card = document.getElementById('rs-card'), btns = card && card.querySelector('.ov-btns');
    if (!card || !btns) return;
    const ask = document.createElement('div');
    ask.className = 'rs-ask'; ask.id = 'rs-ask'; ask.hidden = true;
    ask.innerHTML = `<div class="ask-q" data-q="1"><p class="ask-cap" id="ask-cap1">HOW WAS THE DIFFICULTY?</p><div class="ask-row" role="group" aria-labelledby="ask-cap1">${DIFFICULTY.map((t, i) => `<button type="button" class="ask-b" data-v="${i + 1}"><kbd>${i + 1}</kbd>${t}</button>`).join('')}</div></div>`
      + `<div class="ask-q" data-q="2" hidden><p class="ask-cap" id="ask-cap2">WHAT ABOUT THE NEXT RUN? <small>OPTIONAL</small></p><div class="ask-row" role="group" aria-labelledby="ask-cap2">${NEXT.map(([v, t], i) => `<button type="button" class="ask-b" data-n="${v}"><kbd>${i + 1}</kbd>${t}</button>`).join('')}</div></div>`
      + `<p class="ask-thanks" hidden>THANKS · IT HELPS TUNE THE CHASE</p>`
      + `<p class="ask-note" hidden>Anonymous run stats help tune the difficulty. <a href="https://leozhang8654.github.io/midnight-cruise/privacy.html" target="_blank" rel="noopener">Privacy</a> · turn off in SETTINGS → DATA</p>`;
    card.insertBefore(ask, btns);
    ask.addEventListener('click', (e) => { const b = e.target.closest('.ask-b'); if (b) this._answer(b.dataset.v ? +b.dataset.v : null, b.dataset.n || null); });
    // 1–5 answer the question while it is up (before the colour presets get the digits)
    addEventListener('keydown', (e) => {
      if (ask.hidden || e.repeat || !/^[1-5]$/.test(e.key) || !this.shown) return;
      const R = this.shown, k = +e.key;
      if (R.difficulty === null) this._answer(k, null);
      else if (R.next === null && k <= 3) this._answer(null, NEXT[k - 1][0]);
      else return;
      e.preventDefault(); e.stopImmediatePropagation();
    }, { capture: true });
    // settings · DATA
    const body = document.querySelector('#deck .deck-body');
    if (body) {
      const cap = document.createElement('p'); cap.className = 'deck-cap'; cap.textContent = 'DATA';
      const box = document.createElement('div'); box.className = 'data';
      box.innerHTML = `<div class="data-row"><button id="share" class="key" type="button" aria-pressed="true"><i class="auto-led" aria-hidden="true"></i>SHARE RUN STATS</button><button id="forget" class="key" type="button">DELETE MY DATA</button></div>`
        + `<p class="diff-note" id="data-note"></p>`;
      body.append(cap, box);
      box.querySelector('#share').addEventListener('click', () => this.setSharing(!this.sharing));
      box.querySelector('#forget').addEventListener('click', async () => { const n = document.getElementById('data-note'); n.textContent = 'Deleting…'; const ok = await this.forget(); this._note = ok ? 'Deleted.' : 'Could not reach the server. Try again later.'; this.renderData(); });
    }
    this.el = { ask, q1: ask.children[0], q2: ask.children[1], thanks: ask.children[2], note: ask.children[3], share: document.getElementById('share'), forget: document.getElementById('forget'), dataNote: document.getElementById('data-note') };
    this.render(null, true); this.renderData();
  }

  _answer(v, n) {
    const R = this.shown; if (!R) return;
    if (v && R.difficulty === null) R.difficulty = v;
    if (n && R.difficulty !== null && R.next === null) R.next = n;
    this.render(R, true);
  }

  // R: the run whose results screen is up (null: none). Touches the page only when something changed.
  render(R = this.shown ?? null, force = false) {
    const E = this.el; if (!E) return;
    if (R && !this.sharing) R.ask = false;
    if (R && R.notice === undefined) { R.notice = this.sharing && !R.ask && !get(K.noticed); if (R.notice) put(K.noticed, '1'); }   // once per browser, on a screen without the question
    const key = R ? `${R.id}|${R.ask}|${R.difficulty}|${R.next}` : '';
    if (key === this._key && !force) return;
    this._key = key; this.shown = R;
    E.ask.hidden = !(R && (R.ask || R.notice));
    if (E.ask.hidden) return;
    E.ask.dataset.mode = R.ask && R.next === null ? 'q' : R.ask ? 'done' : 'note';      // (a question that is up is lit: see .rs-ask in the css)
    E.note.hidden = !R.notice;
    E.q1.hidden = !R.ask || R.difficulty !== null;
    E.q2.hidden = !R.ask || R.difficulty === null || R.next !== null;
    E.thanks.hidden = !R.ask || R.next === null;
  }
  // settings · DATA
  renderData() {
    const E = this.el; if (!E || !E.share) return;
    const s = this.sharing;
    E.share.setAttribute('aria-pressed', String(s));
    E.forget.disabled = !get(K.pid) && !this.queue().length;
    E.dataNote.textContent = this._note || (s ? `Anonymous stats of each run (no name, no IP) help tune the difficulty${this.tester ? ' · TESTER' : ''}.` : 'Off: nothing is sent from this browser.');
    this._note = '';
  }
}
