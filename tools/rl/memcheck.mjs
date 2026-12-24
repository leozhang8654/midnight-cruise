// Where does the memory go when simulated runs are copied? Prints the process's memory as one run is driven and forked,
// in this thread and then in a worker thread, with and without tidying up after each lot of forks.
//   node tools/rl/memcheck.mjs
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import v8 from 'node:v8';
import vm from 'node:vm';
import { Run } from './run.mjs';
import { HEADS, join } from '../../js/dda-rl.js';

const mb = (v) => Math.round(v / 1048576);
const line = (tag) => { const m = process.memoryUsage(); return `${tag}: rss ${mb(m.rss)} MB · heap ${mb(m.heapUsed)} of ${mb(m.heapTotal)} · external ${mb(m.external)} · buffers ${mb(m.arrayBuffers)}`; };
function work(tidy, say) {
  let gc = null; if (tidy) { gc = globalThis.gc || null; if (!gc) { try { v8.setFlagsFromString('--expose-gc'); gc = vm.runInNewContext('gc'); } catch (_) { gc = null; } } }
  say(line(`start (tidy ${tidy ? (gc ? 'on' : 'asked for, not to be had') : 'off'})`));
  let forks = 0;
  for (let r = 0; r < 2; r++) {
    const run = new Run({ seed: 50 + r, style: 'skilled', lv: 1, paired: true });
    for (let n = 0; ; n++) {
      const d = run.toDecision(300); if (d.done || d.cut) break;
      if (n % 3 === 0) { for (let c = 0; c < 40; c++) { const f = run.fork(); forks++; for (let h = 0; h < 3; h++) { f.act(c % 7 ? 0 : join(HEADS.map((x) => c % x))); if (f.toDecision().done) break; } } if (gc) gc(); }
      run.act(0);
      if (n % 16 === 0) say(line(`  run ${r} decision ${n} (${forks} forks)`));
      if (r === 1 && n === 30) { const held = []; const a = process.memoryUsage(); for (let c = 0; c < 50; c++) held.push(run.fork()); const b = process.memoryUsage(); say(`  one copy of a run: ${((b.heapUsed - a.heapUsed + b.arrayBuffers - a.arrayBuffers) / 50 / 1048576).toFixed(2)} MB (heap ${((b.heapUsed - a.heapUsed) / 50 / 1048576).toFixed(2)}, buffers ${((b.arrayBuffers - a.arrayBuffers) / 50 / 1048576).toFixed(2)}), rss +${mb(b.rss - a.rss)} MB for fifty`); }
    }
  }
  say(line('end'));
}
if (!isMainThread) { work(workerData.tidy, (s) => parentPort.postMessage(s)); parentPort.postMessage(null); }
else {
  const h = v8.getHeapStatistics();
  console.log(`node ${process.version} · ${os.platform()} ${os.arch()} · ${Math.round(os.totalmem() / 2 ** 30)} GB · heap limit ${mb(h.heap_size_limit)} MB`);
  console.log('— this thread —'); work(false, console.log);
  for (const tidy of [false, true]) {
    console.log(`— a worker thread, tidy ${tidy ? 'on' : 'off'} —`);
    await new Promise((done) => { const wk = new Worker(fileURLToPath(import.meta.url), { workerData: { tidy } }); wk.on('message', (s) => { if (s === null) { wk.terminate(); done(); } else console.log(s); }); });
    console.log(line('  (after the worker is gone)'));
  }
}
