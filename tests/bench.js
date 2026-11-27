/* 压测：复刻版每帧 update 的耗时（纯逻辑，不含渲染）
 *   node tests/bench.js
 * 输出两组数：
 *   整局     —— 随机瞄准一直投到判负，统计每帧物理 + 规则的耗时
 *   静置空转 —— 棋盘上的水果全部睡着之后，每帧还要花多少 */
'use strict';

const path = require('path');
const EngineMod = require(path.join(__dirname, '..', 'js', 'core', 'engine.js'));

const FIXED = 1 / 60;
const GAMES = Number(process.argv[2]) || 5;

function ms(t0) { return Number(process.hrtime.bigint() - t0) / 1e6; }
function stat(a) {
  const s = a.slice().sort((p, q) => p - q);
  return { avg: a.reduce((p, q) => p + q, 0) / a.length, p99: s[Math.floor(s.length * 0.99)], worst: s[s.length - 1] };
}
const f = (v, n) => v.toFixed(n === undefined ? 2 : n);

/* ---------- 整局 ---------- */
const perGame = [];
const all = [];
for (let g = 0; g < GAMES; g++) {
  const e = new EngineMod.Engine();
  const st = e.state;
  let seed = 1000 + g * 7919, frames = 0, peak = 0;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const times = [];
  while (!st.over && frames < 60 * 300) {
    if (e.canDrop()) { e.setAim(40 + rnd() * 340); e.drop(); }
    const t0 = process.hrtime.bigint();
    e.update(FIXED);
    const m = ms(t0);
    if (frames > 120) times.push(m);          // 前 2 秒是 JIT 预热，不计
    e.drainEvents();
    peak = Math.max(peak, e.world.bodies.length);
    frames++;
  }
  const s = stat(times);
  perGame.push(s);
  for (const m of times) all.push(m);
  console.log('  第 ' + (g + 1) + ' 局：' + (frames / 60).toFixed(0) + 's，' + st.drops + ' 次投放，峰值 ' + peak + ' 只，得分 ' + st.score +
    ' | 平均 ' + f(s.avg) + ' / p99 ' + f(s.p99) + ' / 最差 ' + f(s.worst) + ' ms');
}
const S = stat(all);
console.log('整局合计 ' + GAMES + ' 局 ' + all.length + ' 帧：平均 ' + f(S.avg) + ' ms，p99 ' + f(S.p99) + ' ms，最差 ' + f(S.worst) +
  ' ms（占 60fps 预算 16.67ms 的 ' + f(S.avg / 16.67 * 100, 1) + '%）');

/* ---------- 静置空转 ---------- */
const e = new EngineMod.Engine();
let seed = 4242;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
let done = 0;
while (done < 60 && !e.state.over) {
  if (e.canDrop()) { e.setAim(40 + rnd() * 340); if (e.drop()) done++; }
  e.update(FIXED); e.drainEvents();
}
for (let i = 0; i < 60 * 6; i++) { e.update(FIXED); e.drainEvents(); }
const bs = e.world.bodies;
const asleep = bs.filter((b) => b.sleeping).length;
const idle = [];
for (let i = 0; i < 60 * 10; i++) {
  const t0 = process.hrtime.bigint();
  e.update(FIXED);
  idle.push(ms(t0));
  e.drainEvents();
}
const I = stat(idle);
console.log('静置空转（场上 ' + bs.length + ' 只，睡着 ' + asleep + ' 只）' + idle.length + ' 帧：平均 ' + f(I.avg, 4) + ' ms，最差 ' + f(I.worst, 3) + ' ms');
if (asleep !== bs.length) console.log('  注意：还有 ' + (bs.length - asleep) + ' 只没睡着，这个数字偏大');
