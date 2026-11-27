/* 自检：在 Node 里跑真物理 + 真规则（不需要浏览器，不需要装任何东西）
 *   node tests/run.js
 * 退出码：全部通过 = 0，有失败 = 1 */
'use strict';

const path = require('path');
const core = path.join(__dirname, '..', 'js', 'core');
const Physics = require(path.join(core, 'physics.js'));
const Data = require(path.join(core, 'fruits.js'));
const EngineMod = require(path.join(core, 'engine.js'));

const FR = Data.FRUITS;
const DT = 1 / 60;
const W = 420, H = 700, WALL = 10;
const FLOOR = H - WALL;

let pass = 0, fail = 0;
const failures = [];

function group(name) { console.log('\n[' + name + ']'); }
function ok(cond, msg, detail) {
  if (cond) { pass++; console.log('  ✓ ' + msg + (detail !== undefined ? '  -- ' + detail : '')); }
  else { fail++; console.log('  ✗ ' + msg + (detail !== undefined ? '  -- ' + detail : '')); failures.push(msg); }
}
function between(v, lo, hi) { return v >= lo && v <= hi; }
function fmt(v, n) { return (typeof v === 'number' ? v : JSON.stringify(v)).toFixed(n === undefined ? 2 : n); }

/* 两只水果所有子圆对里的最大穿透量（>0 表示穿进去了） */
function maxPenetration(a, b) {
  let worst = -Infinity;
  for (let i = 0; i < a.n; i++) {
    for (let j = 0; j < b.n; j++) {
      const dx = a.wx[i] - b.wx[j], dy = a.wy[i] - b.wy[j];
      worst = Math.max(worst, a.ws[i] + b.ws[j] - Math.sqrt(dx * dx + dy * dy));
    }
  }
  return worst;
}

/* 一只水果最深的穿墙量（>0 表示穿出去了） */
function wallPenetration(b) {
  let worst = -Infinity;
  for (let i = 0; i < b.n; i++) {
    worst = Math.max(worst, WALL - (b.wx[i] - b.ws[i]));
    worst = Math.max(worst, (b.wx[i] + b.ws[i]) - (W - WALL));
    worst = Math.max(worst, (b.wy[i] + b.ws[i]) - FLOOR);
    worst = Math.max(worst, WALL - (b.wy[i] - b.ws[i]));
  }
  return worst;
}

function sane(b) {
  return [b.x, b.y, b.vx, b.vy, b.angle, b.va].every(Number.isFinite);
}

/* 解析回弹/质量/支撑测试使用明确的单圆夹具，避免人物轮廓的旋转分走平动能量。
   后面的真实角色混合堆叠、逐级合成和整局回放仍全部使用 FR。 */
function roundShape(r, fill) {
  const k = fill || 1, edge = r * k;
  return { r: r, circles: [[0, 0, k]], bound: k, area: k * k,
    left: edge, right: edge, top: edge, bottom: edge, width: edge * 2, height: edge * 2 };
}
const ROUND = FR.map((f, i) => roundShape(f.r, i === 2 ? 0.94 : 0.97));

/* ======================= 物理 ======================= */
group('1 物理引擎');

(function () {
  const w = new Physics.World();
  const kiwi = w.add(W / 2, 100, 4, ROUND[4]);
  let apex = 0, bounced = false, lowestVy = 0;
  for (let f = 0; f < 240; f++) {
    w.step(DT);
    lowestVy = Math.min(lowestVy, kiwi.vy);
    if (!bounced && kiwi.vy < -40) bounced = true;
    if (bounced) apex = Math.max(apex, FLOOR - kiwi.ws[0] - kiwi.y);
  }
  const dropH = FLOOR - ROUND[4].bottom - 100;
  const ratio = apex / dropH;
  ok(bounced, '落地会弹起来', '撞地速度 ' + fmt(lowestVy, 0) + ' px/s');
  ok(between(ratio, 0.10, 0.22), '回弹高度 ≈ e² × 落高（e=0.42 → 约 0.18）', '落高 ' + fmt(dropH, 0) + 'px，回弹 ' + fmt(apex, 0) + 'px，比值 ' + fmt(ratio, 3));
  ok(kiwi.sleeping, '最后停住并睡着', '静止 ' + fmt(kiwi.still, 2) + 's');
  ok(Math.abs(kiwi.vy) < 0.01 && Math.abs(kiwi.vx) < 0.01, '静止时速度为零（不抖）');
})();

(function () {
  const w = new Physics.World();
  const coconut = w.add(W / 2, FLOOR - ROUND[8].bottom, 8, ROUND[8]);
  for (let f = 0; f < 90; f++) w.step(DT);
  ok(coconut.sleeping, '大圆刚体先静置到睡着');
  const y0 = coconut.y;
  const orange = w.add(W / 2 + 6, 150, 2, ROUND[2]);
  let bounced = false, impact = 0, woke = false, rebound = 0;
  for (let f = 0; f < 120; f++) {
    w.step(DT);
    if (orange.vy < -60) bounced = true;
    if (!bounced) impact = Math.max(impact, orange.vy);     // 接触前的下落速度（向下为正）
    else rebound = Math.max(rebound, -orange.vy);           // 接触后的反弹速度
    if (!coconut.sleeping) woke = true;
  }
  const ratio = rebound / impact;
  const offset = Math.hypot(coconut.x - W / 2, coconut.y - y0);
  ok(woke, '小圆砸上去会把睡着的大圆叫醒');
  ok(bounced, '小圆(r=31) 砸到大圆(r=93) 会弹起', '小圆反弹速度 ' + fmt(rebound, 0) + ' px/s');
  ok(between(ratio, 0.22, 0.5), '球与球的回弹 ≈ e × 撞击速度（e=0.36）', '撞速 ' + fmt(impact, 0) + '，回弹 ' + fmt(rebound, 0) + '，比值 ' + fmt(ratio, 3));
  ok(offset < 12 && sane(coconut),
    '轻的小圆砸不动重的大圆（偏离中心 6px 砸下去，大圆只被推开一点）', '最终偏移 ' + fmt(offset) + 'px');
})();

(function () {
  const w = new Physics.World();
  w.add(110, FLOOR - FR[8].r * 0.97, 8, FR[8]);          // 椰子
  w.add(270, FLOOR - FR[7].r, 7, FR[7]);                 // 菠萝
  w.add(190, FLOOR - 190, 5, FR[5]);                     // 番茄
  w.add(330, FLOOR - 150, 4, FR[4]);
  w.add(70, FLOOR - 220, 3, FR[3]);
  w.add(150, 260, 6, FR[6]);                             // 桃子，从上面掉下来
  w.add(250, 120, 5, FR[5]);
  w.add(360, 60, 2, FR[2]);
  w.add(40, 200, 1, FR[1]);
  w.add(210, 40, 0, FR[0]);
  let worstWall = -Infinity, worstPair = -Infinity, allSane = true;
  for (let f = 0; f < 60 * 12; f++) {
    w.step(DT);
    if (f % 30 === 0) {
      for (const b of w.bodies) {
        if (!sane(b)) allSane = false;
        worstWall = Math.max(worstWall, wallPenetration(b));
      }
      for (let i = 0; i < w.bodies.length; i++)
        for (let j = i + 1; j < w.bodies.length; j++)
          worstPair = Math.max(worstPair, maxPenetration(w.bodies[i], w.bodies[j]));
    }
  }
  ok(allSane, '10 只混大小水果堆 12 秒：没有 NaN');
  ok(w.bodies.length === 10, '数量没变（没有被挤丢）', w.bodies.length + ' 只');
  ok(worstWall < 0.5, '没有穿墙 / 穿地', '最大 ' + fmt(worstWall) + 'px');
  ok(worstPair < 1.5, '水果之间没有明显穿透', '最大 ' + fmt(worstPair) + 'px');
  const moving = w.bodies.filter((b) => !b.sleeping).length;
  ok(moving === 0, '12 秒后全部睡着（不再空转烧电）', moving + ' 只还醒着');
  const drift = w.bodies.filter((b) => b.vx * b.vx + b.vy * b.vy > 0.01).length;
  ok(drift === 0, '静止的堆零漂移');
})();

(function () {
  const w = new Physics.World();
  const grape = w.add(W / 2, FLOOR - FR[0].bottom, 0, FR[0]);
  const melon = w.add(W / 2, 200, 10, FR[10]);
  let worstWall = -Infinity;
  for (let f = 0; f < 300; f++) {
    w.step(DT);
    if (f % 20 === 0) worstWall = Math.max(worstWall, wallPenetration(grape));
  }
  const massRatio = Math.round((FR[10].area * FR[10].r * FR[10].r) / (FR[0].area * FR[0].r * FR[0].r));
  ok(worstWall < 1.5, FR[10].name + '(r=124) 压在' + FR[0].name + '(r=17) 上，小角色没被压进地里', '质量比约 ' + massRatio + ':1，最大穿地 ' + fmt(worstWall) + 'px');
  ok(sane(grape) && sane(melon), '极端质量比下没有数值爆炸');
})();

(function () {
  const w = new Physics.World();
  const big = w.add(150, FLOOR - ROUND[7].bottom, 7, ROUND[7]);
  const small = w.add(150, big.y - ROUND[7].top - ROUND[2].bottom - 0.5, 2, ROUND[2]);
  for (let f = 0; f < 240; f++) w.step(DT);
  ok(big.sleeping && small.sleeping, '小圆架在大圆上，两只都睡着');
  const y0 = small.y;
  w.remove(big);
  w.wakeAll();
  let fell = false;
  for (let f = 0; f < 180; f++) { w.step(DT); if (small.y > y0 + 40) fell = true; }
  ok(fell, '抽走支撑并叫醒后，小圆会掉下来（不会悬空）', '下落 ' + fmt(small.y - y0, 0) + 'px');
  ok(small.sleeping, '落地后重新睡着');
})();

(function () {
  const w = new Physics.World();
  let pairs = [];
  const a = w.add(200, 400, 3, FR[3]);
  const b = w.add(200 + touchDistance(FR[3]) - 0.4, 400, 3, FR[3]);
  w.add(60, 650, 9, FR[9]);
  w.step(DT, function (p, n) { for (let i = 0; i < n; i += 2) pairs.push([p[i], p[i + 1]]); });
  ok(pairs.length > 0 && pairs.every((p) => p[0] === a && p[1] === b), '同级贴身会被报告给合成回调', pairs.length + ' 次子步报告，均为同一对');
})();

(function () {
  /* 回归 1：堆底的刚体被很多接触挤着，位置在亚像素级来回抖。旧的休眠判据看瞬时速度，这些刚体永远睡不着。
     回归 2：几个刚体挤成死结时位置一动不动，穿透却一直有零点几像素。旧的叫醒阈值（0.35px）比它还小，
            刚体一睡就被旁边的挤醒（实测 40 局里 18 局有刚体睡不着）。 */
  let balls = 0, awake = 0, trialsWithAwake = 0, worstPen = -Infinity, movedAfterSleep = false;
  const random = Math.random;
  try { for (let t = 0; t < 12; t++) {
    let spawnSeed = 5129 + t * 13;
    Math.random = () => (spawnSeed = (spawnSeed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const e = newEngine();
    let seed = 4242 + t * 13, done = 0;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    while (done < 60 && !e.state.over) {
      if (e.canDrop()) { e.setAim(40 + rnd() * 340); if (e.drop()) done++; }
      e.update(DT); e.drainEvents();
    }
    run(e, 8);
    const bs = e.world.bodies;
    const n = bs.filter((b) => !b.sleeping).length;
    balls += bs.length; awake += n; if (n) trialsWithAwake++;
    for (let i = 0; i < bs.length; i++)
      for (let j = i + 1; j < bs.length; j++) worstPen = Math.max(worstPen, maxPenetration(bs[i], bs[j]));
    const before = bs.map((b) => b.x + ',' + b.y + ',' + b.angle).join(';');
    run(e, 1);
    if (before !== bs.map((b) => b.x + ',' + b.y + ',' + b.angle).join(';')) movedAfterSleep = true;
  } } finally { Math.random = random; }
  ok(balls >= 120 && awake === 0, '12 局各投 60 次、静置 8 秒后全部睡着（含堆底被挤着的）', balls + ' 只里还醒着 ' + awake + ' 只');
  ok(trialsWithAwake === 0, '没有哪一局出现「睡着 → 被挤醒 → 再睡」的死循环', trialsWithAwake + '/12 局有醒着的');
  ok(worstPen < 2, '静置后残留穿透很小（亚像素级，看不见）', '最大 ' + fmt(worstPen) + 'px');
  ok(!movedAfterSleep, '睡着之后位置一动不动');
})();

(function () {
  /* 该睡的睡，不该冻的不能冻：一直在慢慢挪动（12px/s）的橘子不能中途睡着，停下后才睡 */
  const w = new Physics.World();
  const o = w.add(W / 2, FLOOR - ROUND[2].bottom, 2, ROUND[2]);
  let sleptWhileMoving = false;
  for (let f = 0; f < 180; f++) {
    w.step(DT);
    o.x += 0.2;                                 // 每帧往右挪 0.2px，相当于 12px/s 的匀速滑动
    if (o.sleeping) sleptWhileMoving = true;
  }
  ok(!sleptWhileMoving, '一直在慢慢滑动的小圆不会被冻在半路', '3 秒里挪了 36px');
  let framesToSleep = -1;
  for (let f = 0; f < 180; f++) { w.step(DT); if (o.sleeping) { framesToSleep = f; break; } }
  ok(framesToSleep >= 0, '停下之后自己就睡着了', framesToSleep < 0 ? '3 秒内没睡' : '停后第 ' + framesToSleep + ' 帧睡着');
})();

(function () {
  let bad = 0, total = 0;
  for (const f of FR) {
    for (const c of f.circles) {
      total++;
      // 贴图主体归一化到长边 2r；所有子圆都应处于同一主体方框内。
      if (!c.every(Number.isFinite) || Math.abs(c[0]) + c[2] > 1.01 || Math.abs(c[1]) + c[2] > 1.01) bad++;
      if (c[2] <= 0 || c[2] > 1) bad++;
    }
  }
  ok(bad === 0 && total >= 20, '11 级角色的碰撞形状数据合法', total + ' 个小圆');
  ok(Data.MERGE_SCORE.join() === '0,1,3,6,10,15,21,28,36,45,55', '合成得分是三角数');
})();

(function () {
  const w = new Physics.World({ gravity: 0, airSpin: 1 });
  const b = w.add(W / 2, 300, 2, ROUND[2]);
  b.va = 12 / b.r;
  let sleptWhileTurning = false;
  for (let f = 0; f < 180; f++) { w.step(DT); if (b.sleeping) sleptWhileTurning = true; }
  ok(!sleptWhileTurning && b.angle > 1, '持续原地旋转不会被当成静止');
  b.va = 0;
  for (let f = 0; f < 120; f++) w.step(DT);
  ok(b.sleeping, '旋转停止后可正常休眠');
})();

(function () {
  const w = new Physics.World({ gravity: 0 });
  const b = w.add(W / 2, 300, 2, ROUND[2]);
  for (let f = 0; f < 60 && !b.sleeping; f++) {
    b.x = W / 2 + (f % 2 ? 0.3 : -0.3);
    b.angle = f % 2 ? 0.004 : -0.004;
    w._sync(b);
    w.step(DT);
  }
  ok(b.sleeping, '亚像素的平移与角度往复抖动会收敛到休眠');
})();

(function () {
  const w = new Physics.World();
  const b = w.add(W / 2, 300, 0, FR[0]); // 蚁人是细长身体，横躺后的顶沿应明显降低。
  const upright = b.top;
  b.angle = Math.PI / 2;
  w._sync(b);
  const actual = Math.max.apply(null, Array.from(b.wy, (y, i) => b.y - y + b.ws[i]));
  ok(Math.abs(b.top - actual) < 1e-9 && Math.abs(b.top - upright) > 5,
    '细长角色旋转后，警戒线使用真实子圆最高点，而不是直立时的高度', '直立 ' + fmt(upright) + 'px，横躺 ' + fmt(b.top) + 'px');
})();

/* ======================= 规则 ======================= */
group('2 游戏规则');

function newEngine() {
  const e = new EngineMod.Engine();
  e.state.best = 0;
  return e;
}
function run(e, seconds, each) {
  const n = Math.round(seconds / DT);
  for (let f = 0; f < n; f++) {
    if (each) each(f);
    e.update(DT);
    e.drainEvents();
  }
}
/* 在 (x,y) 放两只同级的、贴在一起的的水果 */
function touchDistance(f) {
  let distance = 0;
  for (const a of f.circles) for (const b of f.circles) {
    const sum = (a[2] + b[2]) * f.r, dy = (a[1] - b[1]) * f.r;
    if (Math.abs(dy) <= sum) distance = Math.max(distance, (a[0] - b[0]) * f.r + Math.sqrt(sum * sum - dy * dy));
  }
  return distance;
}
function pair(e, tier, x, y) {
  const f = FR[tier];
  const gap = touchDistance(f) - 0.4;
  const a = e.world.add(x - gap / 2, y, tier, f);
  const b = e.world.add(x + gap / 2, y, tier, f);
  return [a, b];
}
function types(e) { return e.world.bodies.map((b) => b.tier).sort((p, q) => p - q).join(','); }

(function () {
  const e = newEngine();
  pair(e, 0, 200, 400);
  e.update(DT);
  const ev = e.drainEvents();
  ok(types(e) === '1' && e.state.score === 1, '两只' + FR[0].name + ' → 一只' + FR[1].name + '，+1 分', '场上 ' + types(e) + '，分数 ' + e.state.score);
  ok(ev.some((x) => x.type === 'merge' && x.tier === 1 && x.points === 1), '发出 merge 事件（带新等级和得分）');

  for (let tier = 1; tier < 10; tier++) {
    const g = newEngine();
    pair(g, tier, 210, 420);
    g.update(DT); g.drainEvents();
    ok(types(g) === String(tier + 1) && g.state.score === Data.MERGE_SCORE[tier + 1],
      '两只 ' + FR[tier].name + ' → 一只 ' + FR[tier + 1].name + '，+' + Data.MERGE_SCORE[tier + 1] + ' 分');
  }
})();

(function () {
  const e = newEngine();
  e.state.score = 1999; e.state.reviveGiven = 0;
  pair(e, 9, 210, 420);                 // +55 → 2054，跨过 2000
  e.update(DT); e.drainEvents();
  ok(e.state.revives === 1 && e.state.reviveGiven === 1, '分数跨过 2000 发一枚复活币', '分数 ' + e.state.score + '，复活币 ' + e.state.revives);

  const g = newEngine();
  g.state.score = 3990; g.state.reviveGiven = 0;      // 一口气从 2000 以下跳到 4000 以上
  pair(g, 9, 210, 420);                                // +55 → 4045，跨过 2000 和 4000 两条线
  g.update(DT); const ev = g.drainEvents();
  ok(g.state.revives === 2 && g.state.reviveGiven === 2, '一次跨过两个 2000，补发两枚', '复活币 ' + g.state.revives);
  ok(ev.filter((x) => x.type === 'coin').length === 2, '每一枚各发一次 coin 事件');

  const h = newEngine();
  h.state.score = 3990; h.state.reviveGiven = 1;      // 真实局面：已经领过 2000 那枚
  pair(h, 10, 130, 420);                               // 满级对撞：+500 → 4490，只跨过 4000
  h.update(DT); h.drainEvents();
  ok(h.state.revives === 2 && h.state.reviveGiven === 2, '清场送的 1 枚 + 跨过 4000 的 1 枚 = 2 枚', '复活币 ' + h.state.revives);
})();

(function () {
  const e = newEngine();
  e.state.revives = 0;
  pair(e, 10, 130, 420);
  e.update(DT); const ev = e.drainEvents();
  const blast = ev.find((x) => x.type === 'blast');
  ok(e.world.bodies.length === 0, '两只' + FR[10].name + '相撞后一起消失');
  ok(e.state.score === 500 && e.state.revives === 1, '清场 +500 分并送一枚复活币', '分数 ' + e.state.score + '，复活币 ' + e.state.revives);
  ok(ev.filter((x) => x.type === 'coin').length === 0, '500 分没跨过 2000，不会多给');
  ok(blast && blast.points === 500, '发出 blast 事件');
  ok(e.state.freeze > 0, '清场后世界定格一下', '定格 ' + fmt(e.state.freeze) + 's');
  const t0 = e.world.time;
  run(e, 0.06);
  ok(e.world.time === t0, '定格期间物理不走');
  run(e, 0.2);
  ok(e.world.time > t0 && e.state.freeze === 0, '定格结束后恢复');
})();

(function () {
  const e = newEngine();
  const t = e.world.add(W / 2, 150, 5, FR[5]);          // 番茄顶沿 150-53 = 97 < 142，卡在线上方
  t.landed = true;
  let overAt = -1;
  for (let f = 0; f < 150; f++) {
    e.update(DT); e.drainEvents();
    // 把它按在原地，模拟「卡住」
    t.x = W / 2; t.y = 150; t.vx = 0; t.vy = 0; t.sleeping = true;
    if (overAt < 0 && e.state.over) overAt = (f + 1) * DT;
  }
  ok(e.state.over && e.state.phase === 'done', '卡在线上方会判负');
  ok(between(overAt, 1.4, 1.7), '用时约 1.5 秒', fmt(overAt) + 's');
})();

(function () {
  const e = newEngine();
  const t = e.world.add(W / 2, 150, 5, FR[5]);
  t.landed = true;
  run(e, 4, function () { t.x = W / 2; t.y = 150; t.vx = 600; t.vy = 0; t.sleeping = false; t.still = 0; });
  ok(!e.state.over && t.overTime === 0, '在线上方高速飞过（≥140px/s）不计时', 'overTime=' + fmt(t.overTime));
})();

(function () {
  const e = newEngine();
  const a = e.world.add(150, 150, 5, FR[5]);
  const b = e.world.add(280, 150, 5, FR[5]);
  a.landed = b.landed = true;
  /* 每 0.6 秒换一只静止：两只轮流停在线上方，合计 4.8 秒 */
  run(e, 4.8, function (f) {
    const aStill = (f % 72) < 36;
    a.x = 150; b.x = 280; a.y = b.y = 150;
    a.vx = aStill ? 0 : 600; b.vx = aStill ? 600 : 0; a.vy = b.vy = 0;
    a.sleeping = b.sleeping = false; a.still = b.still = 0;
  });
  ok(!e.state.over, '两只轮流停在线上方，时间不会加在一起（每只各自计时）', 'a=' + fmt(a.overTime) + 's b=' + fmt(b.overTime) + 's');
})();

(function () {
  /* 线上方停 1.0s（没到 1.5s）→ 回到线下方 0.4s（按 2 倍速倒扣 0.8s）→ 再回到线上方：
     如果没有倒扣，第二次上去 0.5s 就会判负；有倒扣的话要再停满约 1.3s 才判负 */
  const e = newEngine();
  const t = e.world.add(W / 2, 150, 5, FR[5]);
  t.landed = true;
  const hold = (y) => function () { t.x = W / 2; t.y = y; t.vx = t.vy = 0; t.sleeping = true; };
  run(e, 1.0, hold(150));
  ok(!e.state.over && between(t.overTime, 0.95, 1.05), '线上方停了 1.0 秒还没判负', '计时 ' + fmt(t.overTime) + 's');
  run(e, 0.4, hold(400));
  ok(between(t.overTime, 0.1, 0.3), '回到线下方，计时按 2 倍速倒扣', '计时 ' + fmt(t.overTime) + 's');
  run(e, 0.6, hold(150));
  ok(!e.state.over, '再回到线上方 0.6 秒还不判负（倒扣过的不会白攒）', '计时 ' + fmt(t.overTime) + 's');
  run(e, 1.0, hold(150));
  ok(e.state.over, '继续停住，累计超过 1.5 秒才判负', '计时 ' + fmt(t.overTime) + 's');
})();

(function () {
  const e = newEngine();
  const t = e.world.add(W / 2, 150, 5, FR[5]);          // 刚投放、还没落地
  t.vx = 0; t.vy = 0; t.contacts = 0;
  e.update(DT); e.drainEvents();
  ok(t.overTime === 0, '还没落地的水果不参与判负');
})();

(function () {
  const e = newEngine();
  e.state.score = 2500; e.state.revives = 1;
  const low = e.world.add(120, FLOOR - FR[8].r, 8, FR[8]);    // 椰子，在线下方
  const mid = e.world.add(300, 330, 7, FR[7]);                // 菠萝，顶沿 330-80=250 > 142，在线下方
  const high = e.world.add(200, 170, 6, FR[6]);               // 桃子，顶沿 170-75=95 < 142，在线上方
  high.landed = true;
  run(e, 1.6, function () { high.x = 200; high.y = 170; high.vx = high.vy = 0; high.sleeping = true; });
  ok(e.state.over && e.state.phase === 'ask', '有复活币时先问一句（phase=ask）');
  ok(e.world.bodies.length === 3, '等待选择期间棋盘保持不动');

  ok(e.revive() === true, '选择复活');
  ok(e.world.bodies.length === 2 && !e.state.over && e.state.phase === 'play', '线以上的清掉，接着玩', '剩 ' + e.world.bodies.length + ' 只');
  ok(e.state.revives === 0 && e.state.flash > 0, '用掉一枚复活币并闪一下白');
  ok(Math.max(low.overTime, mid.overTime) === 0, '越线计时清零');
  ok(e.revive() === false, '没有复活币时 revive() 返回 false');

  const g = newEngine();
  g.state.revives = 1;
  const h = g.world.add(200, 170, 6, FR[6]);
  h.landed = true;
  run(g, 1.6, function () { h.x = 200; h.y = 170; h.vx = h.vy = 0; h.sleeping = true; });
  ok(g.state.phase === 'ask', '另一局：同样先问');
  let over = null;
  ok(g.giveUp() === true && g.state.phase === 'done', '放弃复活 → 直接结算');
  over = g.drainEvents().find((x) => x.type === 'over');
  ok(over && over.score === 0, '发出 over 事件');
})();

(function () {
  /* 明确构造合成后支撑变矮的夹具；图片轮廓不同，不保证每一对相邻等级都变矮。 */
  const e = newEngine();
  const base = roundShape(17), cap = roundShape(38);
  e.fruits = FR.slice();
  e.fruits[1] = roundShape(10);
  const gy = FLOOR - base.bottom;
  const a = e.world.add(W / 2 - 16.5, gy, 0, base);
  const b = e.world.add(W / 2 + 16.5, gy, 0, base);
  const lemon = e.world.add(W / 2, gy - base.top - cap.bottom, 3, cap);
  lemon.sleeping = true;
  a.landed = b.landed = lemon.landed = true;
  const y0 = lemon.y;
  run(e, 1.0);
  ok(lemon.y > y0 + 0.5, '合成后支撑变矮，睡着的上层刚体会醒来落下', '下落 ' + fmt(lemon.y - y0) + 'px');
  ok(lemon.sleeping, '落下之后重新睡着');
  ok(e.world.bodies.length === 2 && types(e) === '1,3', '场上剩合成后的角色与上层刚体', types(e));
})();

(function () {
  /* 直接验证「一有合成就叫醒全部」：一只悬在半空、谁也不碰的番茄（睡着），远处两只葡萄合成。
     如果合成后不叫醒它，它就会永远悬空。 */
  const e = newEngine();
  pair(e, 0, 120, FLOOR - FR[0].bottom);
  const float = e.world.add(320, 300, 5, FR[5]);
  float.sleeping = true; float.landed = true;
  run(e, 0.05);
  ok(e.state.score === 1, '两只' + FR[0].name + '已合成', '分数 ' + e.state.score);
  ok(!float.sleeping, '别处发生合成时，悬空睡着的角色被叫醒');
  run(e, 0.6);
  ok(float.y > 360, '被叫醒后往下掉（不会悬空）', 'y: 300 → ' + fmt(float.y, 0));
})();

(function () {
  /* 地面上合成：新水果比两只旧的都大，不能被地面弹射出去 */
  const e = newEngine();
  const y = FLOOR - FR[9].bottom;
  pair(e, 9, W / 2, y);
  let top = -Infinity, fastest = 0, saw = false;
  run(e, 1.5, function () {
    for (const b of e.world.bodies) {
      saw = true;
      const bottom = Math.max.apply(null, Array.from(b.wy, (y, i) => y + b.ws[i]));
      top = Math.max(top, FLOOR - bottom);
      fastest = Math.max(fastest, Math.hypot(b.vx, b.vy));
    }
  });
  ok(saw, '新水果在场上');
  const melon = e.world.bodies[0];
  ok(e.world.bodies.length === 1 && melon.tier === 10, '两只' + FR[9].name + '在地上合成' + FR[10].name, types(e));
  ok(top < 12, '新水果稳稳落地，不会蹦起来', '离地最高 ' + fmt(top) + 'px');
  ok(fastest < 700, '没有被地面「弹射」（速度峰值 ' + fmt(fastest, 0) + ' px/s）');
  ok(melon.sleeping, '最后睡着');
})();

(function () {
  const e = newEngine();
  e.setAim(5000);
  ok(e.state.aimX <= W - WALL - FR[e.state.current].right, '瞄准位置不会超出右墙');
  const first = e.drop();
  ok(first === true && e.world.bodies.length === 1, '投放成功');
  ok(e.drop() === false, '冷却期内不能再投');
  run(e, 0.3);
  ok(e.drop() === false, '0.3 秒时还在冷却（最小间隔 0.36 秒）');
  run(e, 0.1);
  ok(e.drop() === true, '过了冷却可以再投');

  const g = newEngine();
  let same = 0;
  for (let i = 0; i < 300; i++) {
    if (g.state.current === g.state.next) same++;
    g.drop(); run(g, 0.37);
  }
  ok(same === 0, '300 次投放里「下一个」从不等于当前', '相同 ' + same + ' 次');
})();

(function () {
  const e = newEngine();
  let frames = 0, worst = 0, peak = 0, nan = false;
  let seed = 20261126;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const phases = [];
  while (!e.state.over && frames < 60 * 240) {
    if (e.canDrop()) {
      e.setAim(WALL + 30 + rnd() * (W - 2 * WALL - 60));
      e.drop();
    }
    if (e.state.phase === 'ask') phases.push('ask');
    const t0 = process.hrtime.bigint();
    e.update(DT);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (frames > 60) { worst = Math.max(worst, ms); }
    e.drainEvents();
    for (const b of e.world.bodies) if (!sane(b)) nan = true;
    peak = Math.max(peak, e.world.bodies.length);
    frames++;
  }
  const secs = frames / 60;
  console.log('     整局：' + frames + ' 帧（' + fmt(secs, 1) + 's），峰值 ' + peak + ' 只，' + e.state.drops + ' 次投放，得分 ' + e.state.score +
    '，结束 ' + e.world.bodies.length + ' 只，最差单帧 ' + fmt(worst) + 'ms');
  ok(!nan, '整局没有 NaN');
  ok(e.state.over, '随机乱投最后一定会输（不会永远输不了）', '用时 ' + fmt(secs, 1) + 's');
  ok(e.state.score > 0, '整局有得分', e.state.score + ' 分');
  ok(e.state.best === e.state.score, '最高分被记录');

  const n0 = e.world.bodies.length;
  run(e, 1);
  ok(e.world.bodies.length === n0, '结束后棋盘冻结');
})();

/* ======================= API 边界 ======================= */
group('3 公开接口的数值边界');

(function () {
  // 不经过界面初始化，也应独立记录最高分，并在重开后保留。
  const e = new EngineMod.Engine();
  ok(e.state.best === 0, '独立引擎的最高分初始化为 0');
  e.state.score = 123;
  e._gameOver();
  ok(e.state.best === 123, '独立引擎在结算时记录最高分');
  e.reset();
  ok(e.state.best === 123, '重新开始会保留已获得的最高分');

  const aim = e.setAim(160);
  const invalid = [NaN, Infinity, -Infinity, undefined, null, '200'];
  invalid.forEach((x) => e.setAim(x));
  ok(e.state.aimX === aim, '无效瞄准值不会污染当前瞄准位置');
  e.drop();
  const b = e.world.bodies[0];
  const before = [b.x, b.y, e.world.time, e.state.cooldown];
  invalid.concat([0, -DT]).forEach((dt) => e.update(dt));
  ok(before.every((v, i) => v === [b.x, b.y, e.world.time, e.state.cooldown][i]), '无效时间步不会推进物理或冷却');
  e.update(DT);
  ok(sane(b) && b.y > before[1] && e.state.cooldown < before[3], '忽略无效输入后，正常投放和物理仍能继续');

  const w = new Physics.World();
  const ball = w.add(200, 200, 0, FR[0]);
  invalid.concat([0, -DT]).forEach((dt) => w.step(dt));
  ok(sane(ball) && ball.y === 200 && w.time === 0, '独立 World 也会忽略零、负数和非有限时间步');
  w.step(DT);
  ok(sane(ball) && ball.y > 200, 'World 在拒绝无效时间步后可继续正常计算');

  let rejected = 0;
  const invalidSteps = [0, -1, NaN, Infinity, Number.MIN_VALUE, 0.5, Number.MAX_SAFE_INTEGER + 1];
  invalidSteps.forEach((step) => {
    try { new EngineMod.Engine({ reviveStep: step }); }
    catch (err) { if (err instanceof RangeError) rejected++; }
  });
  ok(rejected === invalidSteps.length, '复活币步长必须为正安全整数，避免发币循环卡死');

  rejected = 0;
  [{ substeps: 0 }, { substeps: Infinity }, { substeps: 1.5 }, { iterations: -1 }, { iterations: Infinity }].forEach((cfg) => {
    try { new Physics.World(cfg); }
    catch (err) { if (err instanceof RangeError) rejected++; }
  });
  ok(rejected === 5, '物理子步和迭代次数必须为正整数，避免无穷循环或除零');
})();

(function () {
  const random = Math.random;
  try {
    Math.random = function () { return 0; };
    const e = new EngineMod.Engine();
    let repeats = e.state.current === e.state.next;
    for (const avoid of Data.SPAWN_TIERS) {
      repeats = repeats || e._pick(avoid) === avoid;
    }
    Math.random = function () { return 1 - Number.EPSILON; };
    for (const avoid of Data.SPAWN_TIERS) {
      repeats = repeats || e._pick(avoid) === avoid;
    }
    ok(!repeats, '随机值固定在两端时，排除重复仍严格生效');

    Math.random = function () { return 0.5; };
    const weighted = e._pick(0) === 2; // 排除葡萄：0.5 × 0.72 落在橘子的权重区间。
    Math.random = function () { return 0; };
    const unrestricted = new EngineMod.Engine({ avoidRepeat: false });
    ok(weighted && unrestricted.state.current === 0 && unrestricted.state.next === 0,
      '排除后按剩余权重抽样，关闭避重时仍允许按原权重重复');
  } finally {
    Math.random = random;
  }
})();

/* ======================= 汇总 ======================= */
console.log('\n' + '='.repeat(44));
console.log(pass + ' 通过 / ' + fail + ' 失败');
if (fail) { console.log('失败项：\n  - ' + failures.join('\n  - ')); process.exit(1); }
