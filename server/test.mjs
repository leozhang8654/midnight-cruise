// Tests the collector (worker.js) in Node against an in-memory SQLite standing in for D1.   node server/test.mjs
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from './worker.js';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
// the part of the D1 API the worker uses
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  first: async (col) => { const r = db.prepare(sql).get(...args); return col ? r?.[col] : r ?? null; },
  all: async () => ({ results: db.prepare(sql).all(...args) }),
  run: async () => db.prepare(sql).run(...args),
});
const env = { DB: { prepare: (sql) => stmt(sql), batch: async (list) => { for (const s of list) await s.run(); } }, ALLOWED_ORIGINS: 'https://leozhang8654.github.io', EXPORT_TOKEN: 'tok', KEEP_DAYS: '365' };

let fails = 0;
const ok = (n, c, i = '') => { if (!c) fails++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${i ? '  — ' + i : ''}`); };
const call = (path, { method = 'POST', body, origin = 'https://leozhang8654.github.io', auth } = {}) =>
  worker.fetch(new Request('https://mc-stats.example.workers.dev' + path, { method, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    headers: { ...(origin ? { origin } : {}), 'content-type': 'text/plain', ...(auth ? { authorization: 'Bearer ' + auth } : {}) } }), env);
const id = () => crypto.randomUUID();
const pid = id(), pkey = id();
const run = (o = {}) => ({ schema_ver: 1, run_id: id(), pid, pkey, game_rev: 50, dda_ver: 0, tester: 0, site: 'pages', device: 'desktop', input: 'kbd', fps_avg: 59.8, fps_p5: 52,
  run_index: 1, start_lv: 0, end_lv: 4, duration_s: 96.4, score: 12000, end_cause: 'crash', rewinds: 1, overs: 2, lives_left: 0, survey_shown: 1, difficulty: 3, next_pref: 'same',
  stats: { lanes: 40 }, metrics: { rating: 61 }, timeline: [[10, 0, null, 0.1, 20]], ...o });

let r = await call('/v1/run', { body: run() });
ok('a run from the game page is stored', r.status === 200 && r.headers.get('access-control-allow-origin') === 'https://leozhang8654.github.io');
const r1 = run(); await call('/v1/run', { body: r1 }); await call('/v1/run', { body: r1 });
ok('the same run sent twice is stored once', db.prepare('SELECT COUNT(*) n FROM runs WHERE run_id = ?').get(r1.run_id).n === 1);
r = await call('/v1/run', { body: run(), origin: 'https://html-classic.itch.zone' });
ok('itch.io\'s game frame is let in', r.status === 200);
r = await call('/v1/run', { body: run(), origin: 'https://evil.example' });
ok('another site is refused', r.status === 403);
r = await call('/v1/run', { body: run({ pkey: id() }) });
ok('a different delete key for a known id is refused', r.status === 403);
r = await call('/v1/run', { body: 'x'.repeat(9000) });
ok('an oversized body is refused', r.status === 400);
r = await call('/v1/run', { body: run({ run_id: 'nope' }) });
ok('a malformed id is refused', r.status === 400);
await call('/v1/run', { body: run({ difficulty: 9, end_cause: 'drop table', score: -5, device: 'toaster', fps_avg: 'fast' }) });
const bad = db.prepare('SELECT difficulty, end_cause, score, device, fps_avg FROM runs ORDER BY rowid DESC LIMIT 1').get();
ok('out-of-range values are stored as null', bad.difficulty === null && bad.end_cause === null && bad.score === null && bad.device === null && bad.fps_avg === null, JSON.stringify(bad));
const row = db.prepare('SELECT * FROM runs LIMIT 1').get();
ok('the day is stamped by the server; nothing about the request is kept', /^\d{4}-\d{2}-\d{2}$/.test(row.day) && !Object.keys(row).some((k) => /ip|agent|time/.test(k)), Object.keys(row).join(','));
ok('the delete key itself is not stored', !JSON.stringify(db.prepare('SELECT * FROM players').all()).includes(pkey) && !JSON.stringify(db.prepare('SELECT body FROM runs').all()).includes(pkey));

r = await call('/v1/export?since=2000-01-01', { method: 'GET', origin: null });
ok('export needs the token', r.status === 401);
r = await call('/v1/export?since=2000-01-01', { method: 'GET', origin: null, auth: 'tok' });
const lines = (await r.text()).trim().split('\n').map((l) => JSON.parse(l));
ok('export gives one JSON line per run, with the details unpacked', r.status === 200 && lines.length === 4 && lines[0].metrics?.rating === 61 && lines[0].stats?.lanes === 40, `${lines.length} lines`);

r = await call('/v1/delete', { body: { pid, pkey: id() } });
ok('delete with the wrong key is refused', r.status === 403);
r = await call('/v1/delete', { body: { pid, pkey } });
ok('delete with the right key removes everything from that browser', r.status === 200 && db.prepare('SELECT COUNT(*) n FROM runs WHERE pid = ?').get(pid).n === 0 && !db.prepare('SELECT 1 FROM players WHERE pid = ?').get(pid));

db.prepare("INSERT INTO runs (run_id, pid, day) VALUES (?, ?, '2020-01-01')").run(id(), id());
await worker.scheduled({}, env);
ok('the daily clean-up drops runs older than a year', db.prepare("SELECT COUNT(*) n FROM runs WHERE day = '2020-01-01'").get().n === 0);

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
