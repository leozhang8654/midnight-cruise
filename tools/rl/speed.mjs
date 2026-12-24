// How many practice runs at once does this machine drive fastest? Each worker thread drives the same runs (a look-ahead copy
// every few decisions, as in training); printed: decisions simulated a second for each number of workers.
//   node tools/rl/speed.mjs [workers=8,12,16,20,24] [runs a worker=3]
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
if (!isMainThread) {
  const { Run } = await import('./run.mjs'); let steps = 0;
  for (let k = 0; k < workerData.runs; k++) {
    const run = new Run({ seed: 4000 + workerData.w * 31 + k, style: ['novice', 'average', 'skilled', 'expert'][(workerData.w + k) % 4], lv: 1, paired: true });
    for (;;) { const d = run.toDecision(300); if (d.done || d.cut) break; steps++; if (steps % 6 === 0) { const f = run.fork(); for (let h = 0; h < 10; h++) { f.act(0); steps++; if (f.toDecision().done) break; } } run.act(0); }
  }
  parentPort.postMessage(steps);
} else {
  const ns = (process.argv[2] || '8,12,16,20,24').split(',').map(Number), runs = +(process.argv[3] || 3);
  for (const n of ns) {
    const t0 = Date.now(); let steps = 0;
    await Promise.all(Array.from({ length: n }, (_, w) => new Promise((done, fail) => { const wk = new Worker(fileURLToPath(import.meta.url), { workerData: { w, runs } }); wk.on('message', (s) => { steps += s; }); wk.on('exit', done); wk.on('error', fail); })));
    const s = (Date.now() - t0) / 1000; console.log(`${String(n).padStart(2)} workers: ${(steps / s).toFixed(0)} decisions a second (${steps} in ${s.toFixed(1)} s)`);
  }
}
