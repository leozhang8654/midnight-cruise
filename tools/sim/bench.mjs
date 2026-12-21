// The test bench: many simulated players × difficulty algorithms × the same roads, in parallel.
//   node tools/sim/bench.mjs                      quick: 10 seeds, 3-minute runs (a few minutes)
//   node tools/sim/bench.mjs --full               full: 100 seeds, 5-minute runs (about half an hour on four cores)
//   options: --seeds N --secs S --styles a,b --algos a,b --lv L --workers W --out FILE (also writes FILE.md and FILE.runs.json)
// Every algorithm drives the same seeds, so each comparison is paired: same road, same player, only the algorithm differs.
// The styles are in drivers.mjs, the algorithms in algos.mjs.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// ── the report ──
// Targets from the design (levels a player of each kind should have reached by then): only a starting point, to be tuned.
export const TARGET = { novice: { 30: 0, 60: 1, 120: 2, 180: 3, 300: 5 }, average: { 30: 1, 60: 3, 120: 6, 180: 9, 300: 15 }, expert: { 30: 3, 60: 7, 120: 13, 180: 18, 300: 20 } };
const med = (a) => { const s = a.filter((x) => x !== null && Number.isFinite(x)).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const rank = (a) => { const o = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), r = new Array(a.length); o.forEach(([, i], k) => (r[i] = k)); return r; };
const spearman = (a, b) => { const ra = rank(a), rb = rank(b), n = a.length, ma = mean(ra), mb = mean(rb); let s = 0, x = 0, y = 0; for (let i = 0; i < n; i++) { s += (ra[i] - ma) * (rb[i] - mb); x += (ra[i] - ma) ** 2; y += (rb[i] - mb) ** 2; } return s / Math.sqrt(x * y); };
// how often the algorithm changed its mind: the pace went up after going down, or down after going up (by 0.25 or more)
const reversals = (paces) => { let n = 0, dir = 0, prev = 1; for (const [, r] of paces) { const d = r - prev; if (Math.abs(d) >= 0.25) { const s = Math.sign(d); if (dir && s !== dir) n++; dir = s; prev = r; } } return n; };

export function summarize(runs, { styles, algos, secs, seeds, lv, STYLES, TRUE_SKILL, ALGOS }) {
  const marks = [30, 60, 120, 180, 300].filter((m) => m <= secs), data = { secs, seeds: seeds.length, lv, cells: {} };
  const by = (s, a) => runs.filter((r) => r.style === s && r.algo === a).sort((x, y) => x.seed - y.seed);
  const L = [];
  L.push(`# 模拟玩家测试结果`, '', `${styles.length} 种玩家 × ${algos.length} 种难度算法 × ${seeds.length} 条相同的随机道路，每局最多 ${secs / 60} 分钟，起始等级 ${lv}。共 ${runs.length} 局。`, '');
  L.push('难度算法：', ...algos.map((a) => `- **${a}**：${ALGOS[a].note}`), '');
  for (const s of styles) for (const a of algos) {
    const R = by(s, a), mins = R.reduce((x, r) => x + (r.final ?? secs), 0) / 60;
    data.cells[`${s}/${a}`] = {
      firstOver: med(R.map((r) => r.firstOver ?? secs)), final: med(R.map((r) => r.final ?? secs)), survived: R.filter((r) => r.final === null).length / R.length,
      lvAt: Object.fromEntries(marks.map((m) => [m, med(R.map((r) => r.lvAt[m]))])), reached: Object.fromEntries(marks.map((m) => [m, R.filter((r) => r.lvAt[m] !== null).length / R.length])),
      hitsPerMin: R.reduce((x, r) => x + r.hits, 0) / mins, trappedPerMin: R.reduce((x, r) => x + r.trapped, 0) / mins,
      reversals: mean(R.map((r) => reversals(r.paces))), paceChanges: mean(R.map((r) => r.paces.length)), score: med(R.map((r) => r.score)),
      rating60: mean(R.map((r) => r.algoOut?.rating60).filter((x) => x !== null && x !== undefined)), rating: mean(R.map((r) => r.algoOut?.rating).filter((x) => x !== null && x !== undefined)),
    };
  }
  const C = (s, a) => data.cells[`${s}/${a}`], f1 = (x) => (x === null ? '—' : x.toFixed(1)), pct = (x) => `${Math.round(x * 100)}%`;
  // 1. how long they last
  L.push('## 1. 能坚持多久', '', '“第一次翻车”是第一次被撞到游戏结束（还没用倒带）；“最终结束”是三盘倒带用完。数字是中位数，括号里是坚持满全程的比例。', '');
  L.push(`| 玩家 | ${algos.map((a) => `${a} 第一次翻车 | ${a} 最终结束`).join(' | ')} |`, `|---|${algos.map(() => '---:|---:').join('|')}|`);
  for (const s of styles) L.push(`| ${STYLES[s].note} | ${algos.map((a) => `${mmss(C(s, a).firstOver)} | ${mmss(C(s, a).final)} (${pct(C(s, a).survived)})`).join(' | ')} |`);
  // 2. levels against the targets
  L.push('', '## 2. 各时间点的等级', '', '中位数（只算那时还在玩的局）。新手、普通、专家三行下面的“目标”来自设计表，只是起点。', '');
  L.push(`| 玩家 | 算法 | ${marks.map((m) => `${m < 60 ? m + ' 秒' : m / 60 + ' 分'}`).join(' | ')} |`, `|---|---|${marks.map(() => '---:').join('|')}|`);
  for (const s of styles) {
    for (const a of algos) L.push(`| ${STYLES[s].note} | ${a} | ${marks.map((m) => { const c = C(s, a); return c.lvAt[m] === null ? '—' : `${f1(c.lvAt[m])}${c.reached[m] < 0.995 ? ` (${pct(c.reached[m])})` : ''}`; }).join(' | ')} |`);
    if (TARGET[s]) L.push(`| | **目标** | ${marks.map((m) => TARGET[s][m]).join(' | ')} |`);
  }
  // 3. hits, unfair moments, how steady the algorithm is
  L.push('', '## 3. 受击、躲不开的局面、难度是否忽高忽低', '', '“躲不开”：反应再快的完美司机从当时的位置也躲不过（每分钟次数，越少越好，主要来自玩家自己开进了死角）。“反复”：难度先升后降或先降后升的次数（每局平均）。', '');
  L.push(`| 玩家 | ${algos.map((a) => `${a} 受击/分 | ${a} 躲不开/分 | ${a} 反复`).join(' | ')} |`, `|---|${algos.map(() => '---:|---:|---:').join('|')}|`);
  for (const s of styles) L.push(`| ${STYLES[s].note} | ${algos.map((a) => { const c = C(s, a); return `${c.hitsPerMin.toFixed(2)} | ${c.trappedPerMin.toFixed(2)} | ${c.reversals.toFixed(1)}`; }).join(' | ')} |`);
  // 4. paired comparison against the first algorithm
  const base = algos[0];
  if (algos.length > 1) {
    L.push('', `## 4. 同一条路配对比较（对比 ${base}）`, '', `同一个玩家、同一条路，只换算法。“多坚持”是最终结束时间的平均差；“更久的局”是坚持得比 ${base} 久的局所占比例（打平不算）。`, '');
    L.push(`| 玩家 | ${algos.slice(1).map((a) => `${a} 多坚持 | ${a} 更久的局 | ${a} 结束时等级差`).join(' | ')} |`, `|---|${algos.slice(1).map(() => '---:|---:|---:').join('|')}|`);
    for (const s of styles) {
      const B = by(s, base);
      L.push(`| ${STYLES[s].note} | ${algos.slice(1).map((a) => {
        const A = by(s, a), d = A.map((r, i) => (r.final ?? secs) - (B[i].final ?? secs)), dl = A.map((r, i) => r.lvEnd - B[i].lvEnd);
        const w = d.filter((x) => x > 0.5).length, l = d.filter((x) => x < -0.5).length;
        data.cells[`${s}/${a}`].vsBase = { dFinal: mean(d), wins: w, losses: l, dLv: mean(dl) };
        return `${mean(d) >= 0 ? '+' : ''}${mean(d).toFixed(0)} 秒 | ${pct(w / d.length)}（更短 ${pct(l / d.length)}） | ${mean(dl) >= 0 ? '+' : ''}${mean(dl).toFixed(1)}`;
      }).join(' | ')} |`);
    }
  }
  // 5. does the skill observer tell the players apart?
  if (algos.includes('observer')) {
    const ok = styles.filter((s) => C(s, 'observer').rating60 !== null);
    L.push('', '## 5. 玩家评估系统能否认出不同玩家', '', '在 observer 算法的局里，评估系统给每类玩家的平均评分（0–100）。“设定水平”是这类模拟玩家本来应有的水平（0 新手 … 3 专家）。', '');
    L.push('| 玩家 | 设定水平 | 1 分钟时评分 | 结束时评分 |', '|---|---:|---:|---:|');
    for (const s of [...ok].sort((x, y) => TRUE_SKILL[x] - TRUE_SKILL[y])) L.push(`| ${STYLES[s].note} | ${TRUE_SKILL[s]} | ${f1(C(s, 'observer').rating60)} | ${f1(C(s, 'observer').rating)} |`);
    if (ok.length >= 3) {
      const r60 = spearman(ok.map((s) => TRUE_SKILL[s]), ok.map((s) => C(s, 'observer').rating60)), rEnd = spearman(ok.map((s) => TRUE_SKILL[s]), ok.map((s) => C(s, 'observer').rating ?? 0));
      data.recognition = { spearman60: r60, spearmanEnd: rEnd };
      L.push('', `排序一致程度（Spearman，1 = 排得和设定完全一样，0 = 毫无关系）：1 分钟时 ${r60.toFixed(2)}，结束时 ${rEnd.toFixed(2)}。`);
    }
  }
  L.push('');
  return { md: L.join('\n'), data };
}

if (!isMainThread) {
  const { drive } = await import('./drivers.mjs');
  const { ALGOS } = await import('./algos.mjs');
  parentPort.on('message', (j) => {
    if (j === null) return process.exit(0);
    const r = drive(j.seed, j.secs, j.style, { algo: ALGOS[j.algo], lv: j.lv });
    parentPort.postMessage({ ...j, ...r });
  });
} else {
  const { STYLES, TRUE_SKILL } = await import('./drivers.mjs');
  const { ALGOS } = await import('./algos.mjs');
  const args = process.argv.slice(2), has = (n) => args.includes('--' + n), val = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };
  const full = has('full'), nSeeds = +val('seeds', full ? 100 : 10), secs = +val('secs', full ? 300 : 180), lv = +val('lv', 0);
  const styles = val('styles', Object.keys(STYLES).join(',')).split(','), algos = val('algos', Object.keys(ALGOS).join(',')).split(',');
  const nW = +val('workers', Math.max(1, availableParallelism())), here = dirname(fileURLToPath(import.meta.url));
  const out = val('out', `${here}/results/${full ? 'full' : 'quick'}`);
  const seeds = Array.from({ length: nSeeds }, (_, k) => 1000 + k * 7919);         // (the same seeds as tools/bot.mjs and tools/human.mjs)
  const jobs = []; for (const seed of seeds) for (const style of styles) for (const algo of algos) jobs.push({ seed, style, algo, secs, lv });
  console.log(`${jobs.length} runs: ${styles.length} styles × ${algos.length} algorithms × ${nSeeds} seeds, ${secs} s each, ${nW} workers`);
  const t0 = Date.now(), runs = [];
  await new Promise((done) => {
    let next = 0, live = 0;
    for (let w = 0; w < Math.min(nW, jobs.length); w++) {
      const wk = new Worker(fileURLToPath(import.meta.url)); live++;
      const feed = () => wk.postMessage(next < jobs.length ? jobs[next++] : null);
      wk.on('message', (r) => { runs.push(r); if (runs.length % 50 === 0 || runs.length === jobs.length) process.stdout.write(`\r${runs.length}/${jobs.length}  ${((Date.now() - t0) / 1000).toFixed(0)} s`); feed(); });
      wk.on('exit', () => { if (--live === 0) done(); });
      wk.on('error', (e) => { console.error(e); process.exit(1); });
      feed();
    }
  });
  console.log();
  const S = summarize(runs, { styles, algos, secs, seeds, lv, STYLES, TRUE_SKILL, ALGOS });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out + '.json', JSON.stringify(S.data, null, 1));
  writeFileSync(out + '.runs.json', JSON.stringify(runs));
  writeFileSync(out + '.md', S.md);
  console.log(S.md);
  console.log(`(${((Date.now() - t0) / 60000).toFixed(1)} min · ${out}.md, .json, .runs.json)`);
}
