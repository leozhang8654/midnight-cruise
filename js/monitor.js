// ─────────────────────────────────────────────────────────────────────────────
// AI monitor: a developer's window on the skill observer (js/skill.js). Off unless asked for: ?ai=1 opens it, the ` key
// (backquote) toggles it. It only shows what the observer thinks; nothing in it changes the game.
// ─────────────────────────────────────────────────────────────────────────────
const NAMES = { hazard: '危险处理', planning: '路线规划', reaction: '反应能力', stability: '操作稳定', nitro: '氮气策略', learning: '学习能力' };
const tier = (r) => (r === null ? '观察中' : r < 35 ? '新手' : r < 55 ? '普通' : r < 75 ? '熟练' : '高手');
const bar = (v, n = 16) => (v === null ? '·'.repeat(n) : '█'.repeat(Math.round((v / 100) * n)).padEnd(n, '░'));
const pad = (s, n) => { let w = 0; for (const ch of s) w += ch.charCodeAt(0) > 0x2e80 ? 2 : 1; return s + ' '.repeat(Math.max(0, n - w)); };   // (CJK is two columns wide)

export class Monitor {
  constructor(observer, { open = false } = {}) {
    this.ob = observer; this.at = 0;
    const el = (this.el = document.createElement('pre'));
    el.id = 'ai-monitor'; el.setAttribute('aria-hidden', 'true'); el.hidden = !open;
    Object.assign(el.style, {
      position: 'fixed', right: '8px', top: '56px', margin: 0, zIndex: 9, pointerEvents: 'none',
      font: '11px/1.4 ui-monospace, Menlo, Consolas, monospace', color: '#b8ff2e', background: 'rgba(6,2,18,.78)',
      border: '1px solid rgba(184,255,46,.35)', borderRadius: '6px', padding: '8px 10px', whiteSpace: 'pre',
    });
    document.body.appendChild(el);
    addEventListener('keydown', (e) => { if (e.code === 'Backquote' && !e.repeat) { el.hidden = !el.hidden; this.at = 0; } });
  }
  update(now) {
    if (this.el.hidden || now - this.at < 250) return;
    this.at = now;
    const s = this.ob.snapshot(), P = s.parts, L = [];
    const row = (k, v) => L.push(`${pad(k, 12)}${v}`);
    L.push('MIDNIGHT CRUISE  AI MONITOR', this.dda ? '动态难度开启 · 正在调整游戏' : '只观察 · 不改变游戏', '──────────────────────────────');
    row('玩家水平', tier(s.rating));
    row('综合评分', s.rating === null ? '—' : `${s.rating} / 100`);
    row('判断可信度', `${Math.round(s.confidence * 100)}%`);
    row('当前压力', `${s.pressure} / 100`);
    row('反应速度', s.reactMs === null ? '—' : `${s.reactMs} ms`);
    row('攻击躲避率', s.avoidRate === null ? '—' : `${(s.avoidRate * 100).toFixed(1)}%`);
    L.push('──────────────────────────────');
    for (const k of Object.keys(NAMES)) L.push(`${pad(NAMES[k], 9)}${bar(P[k])} ${P[k] === null ? ' —' : String(P[k]).padStart(3)}`);
    L.push('──────────────────────────────');
    row('当前难度', `LV ${s.lv}`);
    row('建议难度', `LV ${s.suggestLv}  (${s.pace}/分钟)`);
    if (this.dda) {
      // dynamic difficulty is on: what it has actually set
      const d = this.dda;
      row('动态难度', d.kind === '2' ? '开启 · 强化学习' : '开启 · 规则 (?dda=1)');
      row('升级速度', `×${d.rate.toFixed(2)}${d.brake ? '  (连续被撞，减半)' : ''}`);
      if (d.sp !== undefined) row('车速增长', (d.sp > 0 ? `×${d.sp.toFixed(2)}` : d.sp < 0 ? `回落 ×${(-d.sp).toFixed(2)}` : '保持不变') + (d.spMode === 0 ? '  (?speed=0：只随路程)' : d.spMode === 1 ? '  (?speed=1：只随等级)' : ''));      // (the learned controller sets the pace of the road speed with the level's)
      // (… and on a clean streak the speed runs ahead of the level: the raise as it is now, and how far ahead the streaks have put the speed so far, in levels' worth)
      if (d.spMode === 2) row('　连续无碰撞加速', `${d.ex > 0 ? `+${d.ex.toFixed(2)}` : d.ex < 0 ? `收回 ${(-d.ex).toFixed(2)}` : '无'} · 领先 ${(d.lead / 20).toFixed(1)} 级`);
      row('道路放松', `${Math.round(d.ease * 100)}%`);
      // (the learned controller sets the four parts of the easing apart; the supply can also be made scarce)
      if (d.ez) { const pc = (v) => `${Math.round(v * 100)}%`; row('　看清时间 / 车距 / 警察', `${pc(d.ez[0])} / ${pc(d.ez[1])} / ${pc(d.ez[2])}`); row('　补给', d.ez[3] < 0 ? `收紧 ${pc(-d.ez[3])}` : d.ez[3] > 0 ? `放宽 ${pc(d.ez[3])}` : '正常'); }
    } else row('动态难度', '关闭 (只观察，?dda=0)');
    row('调整趋势', s.holding ? '‖ 暂停升级' : s.trend > 0 ? '↑ 逐渐提高' : s.trend < 0 ? '↓ 放慢' : '= 维持');
    row('下次评估', s.nextDecide === null ? '—' : `${s.nextDecide.toFixed(1)} s`);
    L.push('──────────────────────────────');
    const Y = s.style, n = (v) => (v === null ? '—' : v);
    L.push(`打法  吃能量 ${n(Y.cellsPerMin)}/分  擦车 ${n(Y.nearsPerMin)}/分`, `      氮气撞车 ${n(Y.smashesPerBurst)} 辆/次`);
    L.push('──────────────────────────────', '最近记录');
    for (const l of s.log.slice(-4)) L.push(` ${String(l.t).padStart(5)}s ${l.msg}`);
    this.el.textContent = L.join('\n');
  }
}
