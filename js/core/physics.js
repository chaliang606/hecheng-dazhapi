/* ============================================================
 *  物理引擎（PBD，纯逻辑，不依赖 DOM）
 *
 *  - 每个刚体 = 一组小圆（复合形状），小圆跟着刚体一起旋转
 *  - 每帧 substeps 个子步，每个子步 iterations 次位置约束迭代
 *  - 速度由「位置差 / dt」反推（Position Based Dynamics 的标准做法），堆叠天然不抖
 *  - 弹性不塞在约束里，而是每个子步末尾单独做一遍冲量：把法向相对速度直接改写成
 *    e × 碰撞前速度。这样回弹量只由 e 决定，不受子步数 / 迭代次数影响
 *  - 静止的刚体会「睡着」：不再积分、对邻居表现为静止物体，被撞够重才醒
 *  - 接触记录 / 配对记录全部复用，稳态下每帧零分配（不给 GC 送人头）
 * ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FruitPhysics = factory();
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const DEFAULTS = {
    width: 420, height: 700, wall: 10,
    gravity: 2600,
    substeps: 3, iterations: 10, // 人物的细长轮廓需要更多约束迭代来消除残余穿透
    restitution: 0.36,          // 球与球
    wallRestitution: 0.42,      // 球与墙 / 地面
    restThreshold: 55,          // 撞速低于它不反弹（保堆叠静止）
    hitSpeed: 130,              // 撞速高于它才算一次「撞击」（音效 / 挤压变形 / 粒子）
    friction: 0.92,             // 接触时切向速度每个子步保留多少
    airSpin: 0.995,             // 空中自转保留多少
    slop: 0.03, percent: 0.8, maxCorrection: 4,
    sleepTime: 0.6, sleepTravel: 0.5,  // 连续 sleepTime 秒的位姿波动半径小于 sleepTravel 像素，就睡着
    /* 睡着的刚体什么时候被叫醒：被以超过 wakeSpeed 的速度撞上，或者被压入超过 wakeDepth。
       wakeDepth 必须明显大于求解器的残留穿透：几个刚体被挤成死结时（谁也退不开），
       位置一动不动，穿透却一直有零点几像素。阈值要是比它还小，就会「睡着 → 被挤醒 → 再睡」
       无限循环（实测 40 局里 18 局有刚体永远睡不着）。 */
    wakeDepth: 2, wakeSpeed: 60,
    mergePad: 0.8,              // 两个子圆的间隙 ≤ 它就算「贴上」
    squashMax: 0.28, squashGain: 1500, squashDecay: 9
  };

  function World(opts) {
    this.cfg = Object.assign({}, DEFAULTS, opts || {});
    const c = this.cfg;
    if (!Number.isInteger(c.substeps) || c.substeps <= 0 ||
        !Number.isInteger(c.iterations) || c.iterations <= 0) {
      throw new RangeError('substeps and iterations must be positive integers');
    }
    this.bodies = [];
    this.time = 0;
    this.hits = [];                 // 本帧的强撞击事件（给音效 / 粒子用）
    this._contacts = [];            // 接触记录池
    this._contactCount = 0;
    this._touch = [];               // 「同级贴上」配对池
    this._touchCount = 0;
    this._spawn = [];
    this._stepping = false;
    this._id = 0;
  }

  /* ---------- 增删刚体 ---------- */

  /* shape = { r, circles }，见 js/core/fruits.js */
  World.prototype.add = function (x, y, tier, shape, vx, vy) {
    const cs = shape.circles, n = cs.length, r = shape.r;
    const b = {
      id: ++this._id,
      x: x, y: y, vx: vx || 0, vy: vy || 0,
      px: x, py: y, pa: 0, pvx: 0, pvy: 0,
      angle: 0, va: 0,
      tier: tier, r: r, circles: cs, n: n,
      wx: new Float64Array(n), wy: new Float64Array(n), ws: new Float64Array(n),
      rb: shape.bound * r,
      top: shape.top || r,           // 最上沿到中心的距离（像素），判负线用
      invMass: 1 / (shape.area * r * r),
      contacts: 0, cnx: 0, cny: 0,
      sleeping: false,
      still: 0,                         // 已经连续多久没离开 ax / ay / aa 这个位置
      ax: x, ay: y, aa: 0,              // 静止观察的起点
      minX: x, maxX: x, minY: y, maxY: y, minAngle: 0, maxAngle: 0,
      dead: false, landed: false,
      bornAt: this.time, overTime: 0,
      sq: 0, sqA: 0,                 // 挤压变形量 / 变形轴角度
      pop: 0                         // 出生弹出动画进度（0 → 1）
    };
    for (let i = 0; i < n; i++) b.ws[i] = cs[i][2] * r;
    this._sync(b);
    this.placeInside(b);
    if (this._stepping) this._spawn.push(b);
    else this.bodies.push(b);
    return b;
  };

  /* 把刚体整体平移到不穿墙的位置。
     只在刚生成时用：合成出来的新水果比两只旧的都大，中心又在两只旧的中点，
     在地面附近合成时会有十几px 埋在地下。如果交给约束迭代去顶，
     这十几px 的位移会被 PBD 反推成速度（十几px × 180 子步/秒 ≈ 3000px/s），
     表现就是新水果被地面「弹射」出去。生成时直接摆好就没有这个问题。 */
  World.prototype.placeInside = function (b) {
    const c = this.cfg, L = c.wall, R = c.width - c.wall, T = c.wall, B = c.height - c.wall;
    let pl = 0, pr = 0, pt = 0, pb = 0;
    for (let k = 0; k < b.n; k++) {
      const x = b.wx[k], y = b.wy[k], rr = b.ws[k];
      const l = L - (x - rr);        if (l > pl) pl = l;
      const r = (x + rr) - R;        if (r > pr) pr = r;
      const t = T - (y - rr);        if (t > pt) pt = t;
      const bo = (y + rr) - B;       if (bo > pb) pb = bo;
    }
    if (pl > 0 || pr > 0 || pt > 0 || pb > 0) {
      b.x += pl - pr;
      b.y += pt - pb;
      b.px = b.x; b.py = b.y;
      this._watch(b);
      this._sync(b);
    }
  };

  World.prototype.remove = function (b) {
    b.dead = true;
    if (!this._stepping) this._compact();
  };

  World.prototype.clear = function () {
    this.bodies.length = 0;
    this._spawn.length = 0;
    this._contactCount = 0;
    this._touchCount = 0;
    this.hits.length = 0;
  };

  /* 重新开始一段静止观察（刚被叫醒的刚体从当前位置量起） */
  World.prototype._watch = function (b) {
    b.still = 0;
    b.ax = b.x; b.ay = b.y; b.aa = b.angle;
    b.minX = b.maxX = b.x;
    b.minY = b.maxY = b.y;
    b.minAngle = b.maxAngle = b.angle;
  };

  /* 睡着的刚体不参与求解。删掉 / 新增刚体之后要叫醒它们，否则会悬空 */
  World.prototype.wakeAll = function () {
    const bs = this.bodies;
    for (let i = 0; i < bs.length; i++) {
      if (bs[i].sleeping) { bs[i].sleeping = false; this._watch(bs[i]); }
    }
  };

  World.prototype.wakeNear = function (x, y, radius) {
    const bs = this.bodies, r2 = radius * radius;
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i], dx = b.x - x, dy = b.y - y;
      if (b.sleeping && dx * dx + dy * dy <= r2) { b.sleeping = false; this._watch(b); }
    }
  };

  World.prototype._compact = function () {
    const bs = this.bodies;
    let w = 0;
    for (let i = 0; i < bs.length; i++) if (!bs[i].dead) bs[w++] = bs[i];
    bs.length = w;
  };

  World.prototype._flush = function () {
    if (!this._spawn.length) return;
    const bs = this.bodies, sp = this._spawn;
    for (let i = 0; i < sp.length; i++) bs.push(sp[i]);
    sp.length = 0;
  };

  /* 把局部小圆换算到世界坐标（跟着刚体一起旋转平移） */
  World.prototype._sync = function (b) {
    const c = Math.cos(b.angle), s = Math.sin(b.angle);
    const cs = b.circles, r = b.r, wx = b.wx, wy = b.wy;
    let top = 0;
    for (let i = 0; i < b.n; i++) {
      const ox = cs[i][0] * r, oy = cs[i][1] * r;
      wx[i] = b.x + ox * c - oy * s;
      wy[i] = b.y + ox * s + oy * c;
      top = Math.max(top, b.y - wy[i] + b.ws[i]);
    }
    b.top = top;                   // 人物转身后按实际最高点判负与复活，不能沿用初始朝向
  };

  /* ---------- 一步 ---------- */

  /* onMerges(pairs, count)：每个子步结束回调一次，pairs 里是 [a, b, a, b, ...] 的同级贴身配对。
     回调里可以 world.remove() / world.add()，删除和新增都会在回调返回后生效。 */
  World.prototype.step = function (dt, onMerges) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const c = this.cfg;
    this._stepping = true;
    this.hits.length = 0;
    const h = dt / c.substeps;

    for (let s = 0; s < c.substeps; s++) {
      this._substep(h);
      if (this._touchCount && onMerges) onMerges(this._touch, this._touchCount);
      this._touchCount = 0;
      this._compact();
      this._flush();
    }
    this._stepping = false;
    this.time += dt;

    /* 休眠判定 + 挤压回弹。记录观察窗口内平移与旋转的范围，
       使用位姿包围盒的半对角线衡量波动半径。以窗口中心为基准，避免起点恰好
       位于振动端点时把微抖算成双倍；持续平移或旋转会扩大范围、重置观察窗口。 */
    const bs = this.bodies, decay = 1 - c.squashDecay * dt;
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (b.sq > 0) { b.sq *= decay; if (b.sq < 0.004) b.sq = 0; }
      if (b.sleeping) continue;

      b.minX = Math.min(b.minX, b.x); b.maxX = Math.max(b.maxX, b.x);
      b.minY = Math.min(b.minY, b.y); b.maxY = Math.max(b.maxY, b.y);
      b.minAngle = Math.min(b.minAngle, b.angle); b.maxAngle = Math.max(b.maxAngle, b.angle);
      const dx = b.maxX - b.minX, dy = b.maxY - b.minY;
      const spin = (b.maxAngle - b.minAngle) * b.r;
      const d = Math.sqrt(dx * dx + dy * dy + spin * spin) * 0.5;
      if (d < c.sleepTravel) {
        b.still += dt;
        if (b.still >= c.sleepTime) { b.sleeping = true; b.vx = 0; b.vy = 0; b.va = 0; }
      } else {
        this._watch(b);                        // 离开起点了，说明确实在动：从当前位置重新观察
      }
    }
  };

  World.prototype._substep = function (h) {
    const c = this.cfg, bs = this.bodies, hInv = 1 / h;

    /* 1. 积分（睡着的不动） */
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      b.px = b.x; b.py = b.y; b.pa = b.angle;
      b.contacts = 0;
      if (b.sleeping) continue;
      b.vy += c.gravity * h;
      b.x += b.vx * h;
      b.y += b.vy * h;
      b.angle += b.va * h;
      b.pvx = b.vx; b.pvy = b.vy;
      this._sync(b);
    }

    /* 2. 迭代求解位置约束。接触只在第 0 次迭代记录一次 */
    this._contactCount = 0;
    for (let it = 0; it < c.iterations; it++) {
      const first = it === 0;
      for (let i = 0; i < bs.length; i++) this._solveWalls(bs[i], first);
      for (let i = 0; i < bs.length; i++) {
        const a = bs[i];
        if (a.dead) continue;
        for (let j = i + 1; j < bs.length; j++) {
          const b = bs[j];
          if (b.dead || (a.sleeping && b.sleeping)) continue;
          this._solvePair(a, b, first);
        }
      }
    }
    /* 球球分离可能把水果顶出墙，最后再夹一次 */
    for (let i = 0; i < bs.length; i++) this._solveWalls(bs[i], false);

    /* 3. 由位置差反推速度 + 摩擦 + 滚动 */
    const fr = c.friction;
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (b.sleeping) continue;
      let vx = (b.x - b.px) * hInv;
      let vy = (b.y - b.py) * hInv;
      if (b.contacts) {
        /* 只磨切向：法向留给上面的位置约束，切向乘一个摩擦系数 */
        const nx = b.cnx, ny = b.cny;
        const vn = vx * nx + vy * ny;
        const tx = vx - vn * nx, ty = vy - vn * ny;
        vx = vn * nx + tx * fr;
        vy = vn * ny + ty * fr;
        /* 接触面上的滚动约束：自转角速度 = 切向速度 / 半径（不打滑） */
        const vt = vx * -ny + vy * nx;
        b.va = -vt / b.r;
      } else {
        b.va *= c.airSpin;
      }
      const sp2 = vx * vx + vy * vy;
      if (sp2 > c.maxSpeed * c.maxSpeed) { const k = c.maxSpeed / Math.sqrt(sp2); vx *= k; vy *= k; }
      b.vx = vx; b.vy = vy;
    }

    /* 4. 弹性冲量（用求解前的速度算，避免被位置约束吃掉） */
    this._bounce();
  };

  World.prototype._solveWalls = function (b, first) {
    if (b.dead || b.sleeping) return;
    const c = this.cfg, L = c.wall, R = c.width - c.wall, T = c.wall, B = c.height - c.wall;
    let pl = 0, pr = 0, pt = 0, pb = 0;
    for (let k = 0; k < b.n; k++) {
      const x = b.wx[k], y = b.wy[k], rr = b.ws[k];
      const l = L - (x - rr);        if (l > pl) pl = l;
      const r = (x + rr) - R;        if (r > pr) pr = r;
      const t = T - (y - rr);        if (t > pt) pt = t;
      const bo = (y + rr) - B;       if (bo > pb) pb = bo;
    }
    if (pl <= 0 && pr <= 0 && pt <= 0 && pb <= 0) return;

    b.x += pl - pr;
    b.y += pt - pb;
    b.contacts++;
    this._sync(b);

    /* 取推得最多的那个方向作为接触法线（摩擦 / 滚动用） */
    let nx = 0, ny = 0;
    if (pb >= pl && pb >= pr && pb >= pt) ny = 1;
    else if (pt >= pl && pt >= pr) ny = -1;
    else if (pl >= pr) nx = -1;
    else nx = 1;
    b.cnx = nx; b.cny = ny;

    if (first) {
      const ct = this._pushContact();
      ct.a = b; ct.b = null; ct.ia = b.invMass; ct.ib = 0;
      ct.nx = nx; ct.ny = ny; ct.cx = b.x + nx * b.r; ct.cy = b.y + ny * b.r;
    }
  };

  World.prototype._solvePair = function (a, b, first) {
    const c = this.cfg;

    /* 包围圆粗筛 */
    let dx = b.x - a.x, dy = b.y - a.y;
    const rs = a.rb + b.rb;
    if (dx * dx + dy * dy >= rs * rs) return;

    /* 子圆两两求交，取穿得最深的那一对 */
    const pad = c.mergePad;
    let best = 0, found = false, nx = 1, ny = 0, cx = 0, cy = 0;
    const awx = a.wx, awy = a.wy, awsv = a.ws, bwx = b.wx, bwy = b.wy, bws = b.ws, brb = b.rb;
    for (let m = 0; m < a.n; m++) {
      const ax = awx[m], ay = awy[m], ar = awsv[m];
      const fx = b.x - ax, fy = b.y - ay, far = brb + ar + pad;
      if (fx * fx + fy * fy >= far * far) continue;       // 这个小圆离对方整组都太远
      for (let k = 0; k < b.n; k++) {
        const ddx = bwx[k] - ax, ddy = bwy[k] - ay;
        const sum = ar + bws[k], lim = sum + pad;
        const d2 = ddx * ddx + ddy * ddy;
        if (d2 >= lim * lim) continue;
        const p = sum - Math.sqrt(d2);                    // >0 穿透，<0 有缝但已在容差内
        if (!found || p > best) {
          found = true; best = p;
          if (d2 > 1e-8) { const d = Math.sqrt(d2); nx = ddx / d; ny = ddy / d; }
          else { nx = 1; ny = 0; }
          cx = ax + nx * ar; cy = ay + ny * ar;
        }
      }
    }
    if (!found) return;

    /* 一边睡着：压得够深或撞得够快才叫醒，否则把它当静止物体（防止整摞被微小抖动连锁吵醒） */
    if (a.sleeping !== b.sleeping) {
      const sleeper = a.sleeping ? a : b, mover = a.sleeping ? b : a;
      const approach = a.sleeping ? -(mover.pvx * nx + mover.pvy * ny) : (mover.pvx * nx + mover.pvy * ny);
      if (best > c.wakeDepth || approach > c.wakeSpeed) { sleeper.sleeping = false; this._watch(sleeper); }
    }
    const ia = a.sleeping ? 0 : a.invMass, ib = b.sleeping ? 0 : b.invMass;

    if (first) {
      if (a.tier === b.tier) this._pushTouch(a, b);
      if (best > 0) {
        const ct = this._pushContact();
        ct.a = a; ct.b = b; ct.ia = ia; ct.ib = ib; ct.nx = nx; ct.ny = ny; ct.cx = cx; ct.cy = cy;
      }
    }
    if (best <= 0) return;                                 // 只是贴着，不用推开

    const invSum = ia + ib;
    if (invSum <= 0) return;
    const corr = Math.min(best - c.slop, c.maxCorrection) * c.percent;
    if (corr <= 0) return;
    const wa = ia / invSum, wb = ib / invSum;
    a.x -= nx * corr * wa; a.y -= ny * corr * wa;
    b.x += nx * corr * wb; b.y += ny * corr * wb;
    if (!a.sleeping) { a.contacts++; a.cnx = nx; a.cny = ny; this._sync(a); }
    if (!b.sleeping) { b.contacts++; b.cnx = -nx; b.cny = -ny; this._sync(b); }
  };

  World.prototype._bounce = function () {
    const c = this.cfg, e = c.restitution, ew = c.wallRestitution, th = c.restThreshold;
    for (let k = 0; k < this._contactCount; k++) {
      const ct = this._contacts[k];
      const a = ct.a;
      if (a.dead) continue;
      const nx = ct.nx, ny = ct.ny;
      if (ct.b === null) {
        /* 撞墙 / 地面：法线指向墙 */
        const vnPre = a.pvx * nx + a.pvy * ny;             // >0 = 还在往墙里钻
        if (vnPre <= th) continue;
        const vnPost = a.vx * nx + a.vy * ny;
        const j = -ew * vnPre - vnPost;
        if (j < 0) { a.vx += j * nx; a.vy += j * ny; }
        this._hit(a, null, vnPre, ct.cx, ct.cy, nx, ny);
      } else {
        const b = ct.b;
        if (b.dead) continue;
        const vnPre = (a.pvx - b.pvx) * nx + (a.pvy - b.pvy) * ny;    // >0 = 相互靠近
        if (vnPre <= th) continue;
        const vnPost = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
        const j = (vnPost + e * vnPre) / (ct.ia + ct.ib);
        if (j > 0) {
          a.vx -= j * ct.ia * nx; a.vy -= j * ct.ia * ny;
          b.vx += j * ct.ib * nx; b.vy += j * ct.ib * ny;
          this._hit(a, b, vnPre, ct.cx, ct.cy, nx, ny);
        }
      }
    }
  };

  World.prototype._hit = function (a, b, speed, x, y, nx, ny) {
    const c = this.cfg;
    if (speed < c.hitSpeed) return;
    const k = Math.min(c.squashMax, speed / c.squashGain);
    this._squash(a, nx, ny, k);
    if (b) this._squash(b, -nx, -ny, k);
    this.hits.push({ x: x, y: y, speed: speed, a: a, b: b });
  };

  World.prototype._squash = function (b, nx, ny, k) {
    if (k <= b.sq) return;
    b.sq = k;
    b.sqA = Math.atan2(ny, nx);
  };

  World.prototype._pushContact = function () {
    const i = this._contactCount++;
    let ct = this._contacts[i];
    if (!ct) ct = this._contacts[i] = { a: null, b: null, ia: 0, ib: 0, nx: 0, ny: 0, cx: 0, cy: 0 };
    return ct;
  };

  World.prototype._pushTouch = function (a, b) {
    const i = this._touchCount;
    this._touch[i] = a; this._touch[i + 1] = b;
    this._touchCount += 2;
  };

  return { World: World, DEFAULTS: DEFAULTS };
});
