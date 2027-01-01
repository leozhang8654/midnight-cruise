// Browser test of the run statistics (js/telemetry.js) against a stand-in collector on localhost:8099:
// the one-time notice, the difficulty question (keys and clicks), the summary that is sent, sharing off, delete.
// Needs the dev server:  python3 tools/serve.py   then   node tools/telemetry-test.mjs
// MC_URL=http://localhost:8086/docs/index.html tests the built page.
// The car is left to drive straight on (?seed=7) until the traffic or the police end the run.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
let pw; try { pw = await import('playwright-core'); } catch (_) { pw = createRequire(import.meta.url)('playwright'); }   // (Leo's Mac: playwright-core in tools/; elsewhere a global playwright)
const { chromium } = pw;

const got = { runs: [], deletes: [] };
const srv = createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; });
  req.on('end', () => {
    res.setHeader('access-control-allow-origin', '*');
    if (req.method === 'POST' && req.url === '/v1/run') got.runs.push(JSON.parse(body));
    else if (req.method === 'POST' && req.url === '/v1/delete') got.deletes.push(JSON.parse(body));
    res.end('{"ok":true}');
  });
}).listen(8099);

const b = await chromium.launch(process.env.MC_CHROME ? { channel: 'chrome', args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] } : { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
let fails = 0;
const ok = (n, c, i = '') => { if (!c) fails++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${i ? '  — ' + i : ''}`); };
const logs = [];
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
const p = await ctx.newPage();
p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(m.type() + ': ' + m.text().slice(0, 240)); });
p.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
const open = async (q) => { await p.goto((process.env.MC_URL || 'http://localhost:8086/') + '?seed=7&tier=4&dda=0&collect=http://localhost:8099' + q); await p.waitForFunction(() => window.__ready === true, null, { timeout: 90000 }); };
const st = () => p.evaluate(() => { const t = MC.tl, s = t.stateAt(t.frontier()), a = document.getElementById('rs-ask'), v = (sel) => { const e = a.querySelector(sel); return !!e && !e.hidden && !a.hidden; };
  return { over: s.over, gt: s.g.gt, panel: !document.getElementById('over').hidden, ask: !a.hidden, q1: v('[data-q="1"]'), q2: v('[data-q="2"]'), thanks: v('.ask-thanks'), note: v('.ask-note'), queue: MC.telemetry.queue().length, pid: localStorage.getItem('mc86.pid') }; });
// play one run: start, skip the intro, wait for the results screen
async function run(minGt = 0) {
  await p.keyboard.press('Space'); await p.waitForTimeout(400); await p.keyboard.press('s');
  const t0 = Date.now();
  for (;;) { const s = await st(); if (s.panel) return s; if (Date.now() - t0 > 240000) return s; await p.waitForTimeout(250); }
}

// 1 · a first run as a tester: the question every run (from the first), the notice is not needed then
await open('&tester=1');
let s = await st();
ok('sharing is on by default and this browser got an anonymous id', !!s.pid && /^[0-9a-f-]{36}$/.test(s.pid), s.pid);
s = await run();
ok('the results screen came up', s.panel, JSON.stringify(s));
ok('a tester is asked the difficulty question on a run of 10 s or more', s.gt < 10 ? !s.ask : s.q1 && !s.q2, `gt ${s.gt.toFixed(1)}`);
if (s.q1) {
  await p.keyboard.press('3'); await p.waitForTimeout(150); s = await st();
  ok('key 3 answers JUST RIGHT and brings the optional second question', !s.q1 && s.q2);
  await p.click('#rs-ask [data-n="harder"]'); await p.waitForTimeout(150); s = await st();
  ok('a click answers the second question; thanks', !s.q2 && s.thanks);
  const preset = await p.evaluate(() => MC.tl.envTarget(MC.tl.frontier()));
  ok('the digit did not change the colour preset', preset === 0, String(preset));
}
await p.keyboard.press('h'); await p.waitForTimeout(1500);
let r = got.runs.at(-1);
ok('the run summary was sent when the run ended', !!r, `${got.runs.length} sent`);
if (r) {
  ok('summary fields', r.schema_ver === 1 && r.tester === 1 && r.run_index === 1 && r.start_lv === 0 && r.end_cause !== 'quit' && r.duration_s > 0 && r.score >= 0 && r.dda_ver === 0 && r.site === 'other' && r.device === 'desktop', JSON.stringify({ ...r, stats: undefined, metrics: !!r.metrics, timeline: !!r.timeline }));
  ok('the answers travel with the run', s.gt < 10 || (r.survey_shown === 1 && r.difficulty === 3 && r.next_pref === 'harder'), `${r.difficulty} ${r.next_pref}`);
  ok('the skill observer\'s summary of the same run rides along', !!r.metrics && Array.isArray(r.timeline) && Math.abs(r.metrics.secs - r.duration_s) < 2, JSON.stringify(r.metrics).slice(0, 160));
  ok('spare tapes are counted', r.stats && Number.isInteger(r.stats.tapes_out) && Number.isInteger(r.stats.tapes_got) && Number.isInteger(r.stats.tapes_left), JSON.stringify(r.stats));
  ok('the fixed climb: no way of setting the road speed is named', r.stats && r.stats.speed_mode === null && r.stats.speed_lead === null, r.stats ? `${r.stats.speed_mode} ${r.stats.speed_lead}` : '');
  ok('hits are timed; no difficulty controller: no knob changes, no network named', Array.isArray(r.stats.hit_t) && r.stats.hit_t.length >= 1 && r.stats.hit_t.every((t) => t >= 0 && t <= r.duration_s + 0.2) && Array.isArray(r.stats.rewind_t) && r.stats.rewind_t.length === r.rewinds && r.stats.knobs === null && r.stats.policy === null && r.dda_log === null, JSON.stringify([r.stats.hit_t, r.stats.rewind_t, r.stats.knobs, r.stats.policy]));
  ok('frame rate recorded', r.fps_avg > 0 && r.fps_p5 > 0, `${r.fps_avg} / ${r.fps_p5}`);
  ok('nothing outside the game: no clock time, no user agent, no screen size', !('t' in r) && !JSON.stringify(r).includes(navigator.userAgent ?? 'Mozilla') && !('screen' in r));
  ok('size under 8 KB', JSON.stringify(r).length < 8000, JSON.stringify(r).length + ' B');
}
ok('the local queue is empty once sent', (await st()).queue === 0);

// 2 · not a tester: run 1 shows the one-time notice instead of a question
await p.evaluate(() => { localStorage.clear(); });
await open('&tester=0');
s = await run();
ok('first run of a new player: the notice, no question', s.ask && s.note && !s.q1, JSON.stringify(s));
await p.keyboard.press('h'); await p.waitForTimeout(1500);
r = got.runs.at(-1);
ok('a public player\'s run is sent untagged and not surveyed', r && r.tester === 0 && r.survey_shown === 0 && r.run_index === 1);
ok('… and without what was pressed: that is for a tester\'s own runs only', r && r.stats && !('inputs' in r.stats));

// 3 · settings · DATA: switching it off forgets the id; delete asks the collector
await p.keyboard.press('o'); await p.waitForTimeout(300);
const pid = (await st()).pid;
await p.click('#forget'); await p.waitForTimeout(500);
ok('DELETE MY DATA sends this browser\'s id and key', got.deletes.length === 1 && got.deletes[0].pid === pid && !!got.deletes[0].pkey);
ok('… and the browser gets a new id', (await st()).pid && (await st()).pid !== pid);
await p.click('#share'); await p.waitForTimeout(200);
s = await st();
ok('SHARE RUN STATS off: the id is gone', !s.pid && (await p.getAttribute('#share', 'aria-pressed')) === 'false');
await p.keyboard.press('Escape');
const n0 = got.runs.length;
s = await run();
ok('sharing off: no question, no notice', !s.ask);
await p.keyboard.press('h'); await p.waitForTimeout(1500);
ok('sharing off: nothing sent', got.runs.length === n0, `${got.runs.length - n0} sent`);

// 4 · a difficulty controller at work (stood in for here: the learned one, js/dda-rl.js, reports itself the same way)
await p.evaluate(() => { localStorage.clear(); });
await open('&tester=1');
await p.evaluate(() => { MC.dda = { ver: 2, policy: 'test-01', speed: 2, log: () => [[2, 'ease', 0, 0.25, 'rl', 0]], state: () => ({ rate: 1.5, ease: 0.25, lead: 50 }) }; });
await p.keyboard.press('Space'); await p.waitForTimeout(400); await p.keyboard.press('s');
for (let i = 0; i < 80 && (await st()).gt < 2; i++) await p.waitForTimeout(250);
await p.evaluate(() => { const t = MC.tl, T = t.frontier() + 0.02; t.add('pace', T, { rate: 1.5 }); t.add('ease', T, { e: 0.25 }); t.add('speed', T, { rate: 1.5 }); });
await p.waitForTimeout(1200);
await p.evaluate(() => { const t = MC.tl; t.add('ease', t.frontier() + 0.02, { e: 0.5 }); });
// (this run is steered, badly: lane changes, a nitro when there is one, and one rewind, to have all of it played again below)
for (let i = 0, rw = 0; i < 960; i++) { const q = await st(); if (q.panel && rw) break; if (q.panel) { await p.waitForTimeout(600); await p.keyboard.press('r'); rw = 1; await p.waitForTimeout(900); continue; } await p.keyboard.press(i % 7 === 6 ? 't' : i % 3 ? 'ArrowLeft' : 'ArrowRight'); await p.waitForTimeout(250); }
await p.keyboard.press('h'); await p.waitForTimeout(1500);
r = got.runs.at(-1);
{
  const k = r && r.stats && r.stats.knobs;
  ok('the run names the controller and its network', r && r.dda_ver === 2 && r.stats.policy === 'test-01' && Array.isArray(r.dda_log), r ? `${r.dda_ver} ${r.stats.policy}` : 'nothing sent');
  // (how the road speed was being set, and how far ahead of the level the clean streaks had put it: 50 s of the usual pace are 2.5 levels' worth)
  ok('… and how the road speed was set, with the lead the clean streaks gave it', r && r.stats.speed_mode === 2 && r.stats.speed_lead === 2.5, r ? `${r.stats.speed_mode} ${r.stats.speed_lead}` : '');
  ok('each change of the two knobs is kept as [seconds, pace, ease]; two at once make one row', Array.isArray(k) && k.length === 2 && k[0][1] === 1.5 && k[0][2] === 0.25 && k[1][1] === 1.5 && k[1][2] === 0.5 && k[0][0] >= 2 && k[1][0] > k[0][0], JSON.stringify(k));
  ok('still under 8 KB', r && JSON.stringify(r).length < 8000, r ? JSON.stringify(r).length + ' B' : '');
  // a tester's run carries what was pressed, and the simulator plays the same run again from it (tools/replay.mjs)
  const inp = r && r.stats && r.stats.inputs;
  ok('a tester\'s run carries its inputs', !!inp && inp.v === 1 && typeof inp.l === 'string' && inp.l.length >= 4 && Array.isArray(inp.e) && inp.e.some((e) => e[1] === 'pace') && inp.e.some((e) => e[1] === 'speed' && e[2] === 1.5) && inp.e.some((e) => e[1] === 'r'), inp ? `${inp.l.length / 2} lane changes, ${inp.e.length} others` : 'none');
  if (inp) { const { check } = await import('./replay.mjs'); let c; try { c = check(r); } catch (e) { c = { ok: false, diff: [e.message] }; } ok('played again from its inputs, the run comes out the same', c.ok, c.diff.join(', ')); }
}

ok('no page errors', !logs.some((l) => l.startsWith('pageerror') || /telemetry/.test(l)), logs.filter((l) => /pageerror|telemetry/.test(l)).join(' | '));
await b.close(); srv.close();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
