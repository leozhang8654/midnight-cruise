// Can the skill observer (js/skill.js) tell drivers apart? Drives the simulated drivers of tools/human.mjs on the same seeds,
// watches each run with a SkillObserver and prints what it concluded, at a few times and at the end.
//   node tools/skill-test.mjs [seeds=24] [secs=300] [skills=novice,average,skilled,expert] [lv=0] [--log]
// The observer only reads, so the runs themselves are exactly the ones tools/human.mjs reports.
// (24 seeds: the skilled and the expert driver are a point or two apart, and on six seeds the medians can come out either way round)
import { drive, SKILL } from './human.mjs';
import { SkillObserver } from '../js/skill.js';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--')), showLog = process.argv.includes('--log');
const [n = '24', secs = '300', skills = 'novice,average,skilled,expert', lv = '0'] = args;
const AT = [30, 60, 120, 180, 300, 600].filter((t) => t <= +secs);
const med = (a) => { const s = a.filter((v) => v !== null && v !== undefined).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
const f = (v, w = 4) => String(v ?? '—').padStart(w);
console.log(`${n} seeds · ${secs} s cap · start LV ${lv} · medians over seeds (rating at each time, then the parts at the end)`);
console.log(`${'driver'.padEnd(8)} ${AT.map((t) => f(t + 's', 5)).join(' ')} │ conf  react plan  stab  hazd  nitr  learn │ reactMs avoid │ LV→sug  pace`);
const all = {};
for (const name of skills.split(',')) {
  const rows = [];
  for (let k = 0; k < +n; k++) {
    const ob = new SkillObserver(), C = 1.9, marks = {};
    const r = drive(1000 + k * 7919, +secs, SKILL[name], { lv: +lv, observe: (tl, T) => { ob.sample(tl, T); const t = T - C; for (const a of AT) if (marks[a] === undefined && t >= a - 0.06) marks[a] = ob.snapshot().rating; } });
    const s = ob.snapshot();
    rows.push({ marks, s, r });
    if (showLog && k === 0) { console.log(`  ── ${name} seed ${1000}: log`); for (const l of ob.log) console.log(`     ${f(l.t, 6)}  ${l.msg}`); }
  }
  const P = (k) => med(rows.map((x) => x.s.parts[k]));
  const last = rows.map((x) => x.s);
  all[name] = med(last.map((s) => s.rating));
  console.log(`${name.padEnd(8)} ${AT.map((t) => f(med(rows.map((x) => x.marks[t])), 5)).join(' ')} │ ${f(med(last.map((s) => s.confidence)))}  ${f(P('reaction'))} ${f(P('planning'))}  ${f(P('stability'))}  ${f(P('hazard'))}  ${f(P('nitro'))}  ${f(P('learning'))}  │ ${f(med(last.map((s) => s.reactMs)), 6)}  ${f(med(last.map((s) => s.avoidRate)), 5)} │ ${f(med(last.map((s) => s.lv)), 2)}→${f(med(last.map((s) => s.suggestLv)), 2)}  ${f(med(last.map((s) => s.pace)))}`);
}
const order = Object.values(all);
console.log(order.every((v, i) => i === 0 || (v !== null && order[i - 1] !== null && v >= order[i - 1])) ? 'ratings rise with skill: yes' : 'ratings rise with skill: NO');
