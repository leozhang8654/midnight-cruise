// Midnight Cruise · run statistics collector (Cloudflare Worker + D1). See README.md in this folder.
//
//   POST /v1/run      one run summary (JSON sent as text/plain, so the browser makes no CORS preflight)
//   POST /v1/delete   { pid, pkey }: delete everything from that browser
//   GET  /v1/export   ?since=YYYY-MM-DD, with  Authorization: Bearer <EXPORT_TOKEN>  → JSON lines, one run each
//   cron              deletes runs older than KEEP_DAYS
//
// Nothing about the request itself is stored: no IP address, no user agent, no time finer than the day.

const MAX_BYTES = 8192;
const MAX_RUNS_PER_DAY = 300;      // per browser id: far more than anyone plays, low enough to stop a flood
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COLS = ['schema_ver', 'game_rev', 'build', 'dda_ver', 'tester', 'site', 'device', 'input', 'fps_avg', 'fps_p5', 'render_tier',
  'run_index', 'gap_s', 'start_lv', 'end_lv', 'duration_s', 'score', 'end_cause', 'rewinds', 'overs', 'lives_left',
  'survey_shown', 'difficulty', 'next_pref'];
// what each column may hold: [type, min, max] for numbers, a list for words; anything else is stored as null
const RULE = {
  schema_ver: ['int', 1, 99], game_rev: ['int', 0, 9999], build: /^[0-9a-f]{6,16}$/, dda_ver: ['int', 0, 999], tester: ['int', 0, 1],
  site: ['pages', 'itch', 'file', 'other'], device: ['desktop', 'phone', 'tablet'], input: ['kbd', 'touch', 'mouse'],
  fps_avg: ['num', 0, 1000], fps_p5: ['int', 0, 1000], render_tier: ['int', 0, 20],
  run_index: ['int', 1, 1e6], gap_s: ['num', 0, 1e7], start_lv: ['int', 0, 20], end_lv: ['int', 0, 20], duration_s: ['num', 0, 86400],
  score: ['int', 0, 1e10], end_cause: ['crash', 'bust', 'quit'], rewinds: ['int', 0, 99], overs: ['int', 0, 99], lives_left: ['int', 0, 9],
  survey_shown: ['int', 0, 1], difficulty: ['int', 1, 5], next_pref: ['easier', 'same', 'harder'],
};
const clean = (k, v) => {
  const r = RULE[k];
  if (v === null || v === undefined) return null;
  if (r instanceof RegExp) return typeof v === 'string' && r.test(v) ? v : null;
  if (typeof r[0] === 'string' && (r[0] === 'int' || r[0] === 'num')) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < r[1] || v > r[2]) return null;
    return r[0] === 'int' ? Math.round(v) : Math.round(v * 10) / 10;
  }
  return r.includes(v) ? v : null;
};

const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const dayUTC = (d = new Date()) => d.toISOString().slice(0, 10);

function allowed(origin, env) {
  if (!origin) return false;
  for (const o of (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)) if (origin === o) return true;
  return /^https:\/\/[a-z0-9-]+\.itch\.zone$/.test(origin);           // itch.io serves the game from its own subdomains
}
const cors = (origin) => ({ 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, GET', 'access-control-allow-headers': 'content-type', 'vary': 'origin' });
const json = (body, status, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

async function readBody(req) {
  const text = await req.text();
  if (text.length > MAX_BYTES) return null;
  try { const o = JSON.parse(text); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch (_) { return null; }
}

async function putRun(r, env) {
  if (!UUID.test(r.run_id || '') || !UUID.test(r.pid || '') || !UUID.test(r.pkey || '')) return 400;
  const day = dayUTC();
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM runs WHERE pid = ? AND day = ?').bind(r.pid, day).first('n');
  if (n >= MAX_RUNS_PER_DAY) return 429;
  // the first run from a browser registers it; its delete key must match from then on
  const h = await sha256(r.pkey);
  const p = await env.DB.prepare('SELECT pkey_hash FROM players WHERE pid = ?').bind(r.pid).first();
  if (p && p.pkey_hash !== h) return 403;
  const body = {};
  for (const k of ['stats', 'metrics', 'timeline', 'dda_log']) if (r[k] !== undefined && r[k] !== null) body[k] = r[k];
  const vals = COLS.map((k) => clean(k, r[k]));
  const stmts = [];
  if (!p) stmts.push(env.DB.prepare('INSERT OR IGNORE INTO players (pid, pkey_hash, first_day) VALUES (?, ?, ?)').bind(r.pid, h, day));
  stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO runs (run_id, pid, day, ${COLS.join(', ')}, body) VALUES (?, ?, ?, ${COLS.map(() => '?').join(', ')}, ?)`)
    .bind(r.run_id, r.pid, day, ...vals, JSON.stringify(body)));
  await env.DB.batch(stmts);
  return 200;
}

async function forget(r, env) {
  if (!UUID.test(r.pid || '') || !UUID.test(r.pkey || '')) return 400;
  const p = await env.DB.prepare('SELECT pkey_hash FROM players WHERE pid = ?').bind(r.pid).first();
  if (!p) return 200;                                        // nothing stored: nothing to delete
  if (p.pkey_hash !== await sha256(r.pkey)) return 403;
  await env.DB.batch([env.DB.prepare('DELETE FROM runs WHERE pid = ?').bind(r.pid), env.DB.prepare('DELETE FROM players WHERE pid = ?').bind(r.pid)]);
  return 200;
}

async function exportRuns(url, env) {
  const since = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('since') || '') ? url.searchParams.get('since') : '0000-00-00';
  const { results } = await env.DB.prepare(`SELECT run_id, pid, day, ${COLS.join(', ')}, body FROM runs WHERE day >= ? ORDER BY day, run_id`).bind(since).all();
  const lines = results.map((row) => { const { body, ...rest } = row; return JSON.stringify({ ...rest, ...JSON.parse(body || '{}') }); });
  return new Response(lines.join('\n') + (lines.length ? '\n' : ''), { headers: { 'content-type': 'application/x-ndjson' } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), origin = req.headers.get('origin');
    if (url.pathname === '/v1/export' && req.method === 'GET') {
      const tok = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
      if (!env.EXPORT_TOKEN || tok !== env.EXPORT_TOKEN) return json({ error: 'unauthorized' }, 401);
      return exportRuns(url, env);
    }
    if (!allowed(origin, env)) return json({ error: 'origin' }, 403);
    const h = cors(origin);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    if (req.method !== 'POST') return json({ error: 'method' }, 405, h);
    const r = await readBody(req);
    if (!r) return json({ error: 'bad body' }, 400, h);
    let status = 404;
    if (url.pathname === '/v1/run') status = await putRun(r, env);
    else if (url.pathname === '/v1/delete') status = await forget(r, env);
    return json({ ok: status === 200 }, status, h);
  },
  async scheduled(_ev, env) {
    const keep = Math.max(30, +env.KEEP_DAYS || 365);
    const cut = dayUTC(new Date(Date.now() - keep * 86400e3));
    await env.DB.prepare('DELETE FROM runs WHERE day < ?').bind(cut).run();
    await env.DB.prepare('DELETE FROM players WHERE pid NOT IN (SELECT DISTINCT pid FROM runs)').run();
  },
};
