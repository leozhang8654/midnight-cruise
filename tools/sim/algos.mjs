// Difficulty algorithms for the test bench. An algorithm is { name, note, start? (the level its runs start at), create({ seed, lv0 }) → run } where a run is
//   { every: seconds between decisions, sample?(tl, T) (called every step, to watch), decide(o) → { rate?, ease? } | null, result?() }
// and o = { tl, T, t (seconds into the run), st, g, lv (the level now), hits (times of the hits so far) }.
// It steers the game only through the timeline's 'pace' event: the threat level climbs at rate × the usual pace from then on
// (0 holds it, under 0 brings it back down). A run of the bench calls decide every `every` seconds of scene time.
import { SkillObserver } from '../../js/skill.js';
import { GAME } from '../../js/cue.js';
import { Dda } from '../../js/dda.js';
import { DdaRl, RL } from '../../js/dda-rl.js';
import { POLICY } from '../../js/dda-policy.js';

export const ALGOS = {
  // the game as it is: one level every 20 seconds, whoever drives
  fixed: { note: '现有规则：每 20 秒升一级', create: () => ({ every: 5, decide: () => null }) },

  // a deliberately simple example, to show the bench can tell algorithms apart: slow down after a hit, speed up after a long clean stretch
  survival: {
    note: '简单示例：被撞后放慢，长时间没被撞就加快',
    create: () => ({
      every: 5,
      decide: ({ t, g, hits }) => {
        const lastHit = hits.length ? hits[hits.length - 1] : -1e9;
        if (t - lastHit < 15) return { rate: g.lives < 2 ? 0 : 0.5 };
        if (t > 20 && t - Math.max(lastHit, 0) > 40) return { rate: 1.6 };
        return { rate: 1 };
      },
    }),
  },

  // follows the advice of the skill observer (js/skill.js): its pace for the rating, and a hold while the pressure is high
  observer: {
    note: '跟随玩家评估系统（js/skill.js）的建议',
    create: () => {
      const ob = new SkillObserver(); let r60 = null;
      return {
        every: 5,
        sample: (tl, T) => ob.sample(tl, T),
        decide: ({ t }) => {
          const s = ob.snapshot();
          if (t >= 60 && r60 === null) r60 = s.rating;
          return { rate: s.holding ? 0 : +(s.pace / (60 / GAME.lvEvery)).toFixed(2) };
        },
        result: () => { const s = ob.snapshot(); return { rating60: r60, rating: s.rating, confidence: s.confidence }; },
      };
    },
  },
  // the game's own controller (js/dda.js), exactly as it runs in the browser with ?dda=1
  dda: {
    note: '游戏里的动态难度（js/dda.js，?dda=1）',
    create: () => {
      const ob = new SkillObserver(), dda = new Dda(ob); let r60 = null;
      return {
        every: 1,
        sample: (tl, T) => ob.sample(tl, T),
        decide: ({ t, g }) => { if (t >= 60 && r60 === null) r60 = ob.snapshot().rating; return dda.decide(g.gt); },
        result: () => { const s = ob.snapshot(); return { rating60: r60, rating: s.rating, confidence: s.confidence }; },
      };
    },
  },  // the learned controller (js/dda-rl.js with the network in js/dda-policy.js), exactly as it runs in the browser with ?dda=2
  rl: {
    note: '强化学习的动态难度（js/dda-rl.js，?dda=2）',
    start: RL.START,                 // (its runs start part-way up, unless the bench is told a starting level)
    create: () => {
      const ob = new SkillObserver(), rl = new DdaRl(ob, POLICY); let r60 = null;
      return {
        every: 1,
        sample: (tl, T) => ob.sample(tl, T),
        decide: ({ t, g }) => { if (t >= 60 && r60 === null) r60 = ob.snapshot().rating; return rl.decide(g.gt, g); },
        result: () => { const s = ob.snapshot(); return { rating60: r60, rating: s.rating, confidence: s.confidence }; },
      };
    },
  },
};
