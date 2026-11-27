/* ============================================================
 *  游戏规则（纯逻辑，不依赖 DOM）
 *
 *  负责：投放、合成计分、复活币、判负线、定格、结算。
 *  不负责：怎么画、怎么响、键盘鼠标。所以它能在 Node 里被整局跑完并断言。
 *
 *  对外只暴露 Engine：UI 层每帧调 update(1/60)，然后 drainEvents() 取走本帧发生的事。
 * ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./physics.js'), require('./fruits.js'));
  else root.FruitEngine = factory(root.FruitPhysics, root.FruitData);
})(typeof window !== 'undefined' ? window : null, function (Physics, Data) {
  'use strict';

  const DEFAULTS = {
    dropMs: 360,                 // 两次投放的最小间隔
    dropY: 74,                   // 投放高度
    dangerY: 142,                // 警戒线
    overLimit: 1.5,              // 同一只水果卡在线上方累计多少秒判负
    restSpeed: 140,              // 低于这个速度才算「卡住」，被弹飞路过的不算
    blastBonus: 500,             // 两只最大水果相撞的奖励分
    reviveStep: 2000,            // 每累计多少分发一枚复活币
    freeze: 0.13,                // 清场时的定格秒数
    blastGivesCoin: true,        // 清场是否额外送一枚复活币
    avoidRepeat: true,           // 「下一个」不会等于当前
    physics: {}                  // 透传给 World
  };

  function Engine(opts) {
    this.cfg = Object.assign({}, DEFAULTS, opts || {});
    const c = this.cfg;
    if (!Number.isSafeInteger(c.reviveStep) || c.reviveStep <= 0) {
      throw new RangeError('reviveStep must be a positive safe integer');
    }
    this.world = new Physics.World(c.physics);
    this.fruits = Data.FRUITS;
    this.mergeScore = Data.MERGE_SCORE;
    this.maxTier = Data.MAX_TIER;
    this._events = [];
    this._spare = [];
    this._blastPending = false;
    this._onMerge = this._handleMerges.bind(this);
    this.state = { best: 0 };
    this.reset();
  }

  /* ---------------------------------------------------------
   *  事件
   * ------------------------------------------------------- */
  Engine.prototype._emit = function (type, extra) {
    const e = extra || {};
    e.type = type;
    this._events.push(e);
  };

  /* 取走上一帧以来积累的事件（数组会被引擎回收复用，别存引用） */
  Engine.prototype.drainEvents = function () {
    const out = this._events;
    this._events = this._spare;
    this._events.length = 0;
    this._spare = out;
    return out;
  };

  /* ---------------------------------------------------------
   *  掉落等级
   * ------------------------------------------------------- */
  Engine.prototype._pick = function (avoid) {
    const ws = Data.SPAWN_WEIGHTS, ts = Data.SPAWN_TIERS;
    const skip = this.cfg.avoidRepeat ? avoid : -1;
    let total = 0, tier = ts[0];
    for (let i = 0; i < ts.length; i++) {
      if (ts[i] !== skip) { total += ws[i]; tier = ts[i]; }
    }
    // 直接在剩余权重中抽样，保证排除当前等级，不依赖有限次数的重试。
    let x = Math.random() * total;
    for (let i = 0; i < ts.length; i++) {
      if (ts[i] === skip) continue;
      x -= ws[i];
      if (x < 0) return ts[i];
    }
    return tier;
  };

  /* ---------------------------------------------------------
   *  开局 / 投放
   * ------------------------------------------------------- */
  Engine.prototype.reset = function () {
    const st = this.state, w = this.world;
    w.clear();
    st.score = 0;
    st.phase = 'play';           // play 局中 | ask 越线待复活 | done 已结算
    st.over = false;
    st.ready = true;
    st.cooldown = 0;
    st.aimX = w.cfg.width / 2;
    st.current = this._pick(-1);
    st.next = this._pick(st.current);
    st.revives = 0;
    st.reviveGiven = 0;
    st.danger = false;
    st.flash = 0;
    st.freeze = 0;
    st.drops = 0;
    this._events.length = 0;
    this._blastPending = false;
    this._emit('reset', {});
  };

  Engine.prototype._aimRange = function (tier) {
    const w = this.world.cfg, f = this.fruits[tier];
    return [w.wall + f.left, w.width - w.wall - f.right];
  };

  Engine.prototype.setAim = function (x) {
    if (!Number.isFinite(x)) return this.state.aimX;
    const r = this._aimRange(this.state.current);
    this.state.aimX = Math.min(r[1], Math.max(r[0], x));
    return this.state.aimX;
  };

  Engine.prototype.canDrop = function () {
    const st = this.state;
    return !st.over && st.ready && st.freeze <= 0;
  };

  /* 在当前瞄准位置投放。成功返回 true */
  Engine.prototype.drop = function () {
    if (!this.canDrop()) return false;
    const st = this.state, c = this.cfg, w = this.world;
    const tier = st.current, f = this.fruits[tier];
    const range = this._aimRange(tier);
    const x = Math.min(range[1], Math.max(range[0], st.aimX));
    w.add(x, c.dropY, tier, f);
    st.ready = false;
    st.cooldown = c.dropMs / 1000;
    st.drops++;
    st.current = st.next;
    st.next = this._pick(st.current);
    this.setAim(st.aimX);                         // 新水果可能更大，重新夹一次
    this._emit('drop', { tier: tier, x: x });
    return true;
  };

  /* ---------------------------------------------------------
   *  每帧
   * ------------------------------------------------------- */
  Engine.prototype.update = function (dt) {
    // 零步长会让 PBD 反推速度时除以零；非法时间也不能推进冷却和判负计时。
    if (!Number.isFinite(dt) || dt <= 0) return;
    const st = this.state;
    if (st.freeze > 0) { st.freeze = Math.max(0, st.freeze - dt); return; }    // 定格：世界停住
    if (st.over) return;                                                          // 结束后冻结棋盘

    if (!st.ready) {
      st.cooldown -= dt;
      if (st.cooldown <= 0) st.ready = true;
    }

    this.world.step(dt, this._onMerge);

    if (this._blastPending) { st.freeze = this.cfg.freeze; this._blastPending = false; }

    this._checkDanger(dt);

    if (st.flash > 0) st.flash = Math.max(0, st.flash - dt * 2.2);

    /* 把强撞击转给 UI（音效 / 粒子） */
    const hits = this.world.hits;
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      this._emit('hit', { x: h.x, y: h.y, speed: h.speed, tier: h.b ? Math.min(h.a.tier, h.b.tier) : h.a.tier });
    }
  };

  /* World 在每个子步结束时回调：pairs = [a, b, a, b, ...]，每对都是同级且贴身 */
  Engine.prototype._handleMerges = function (pairs, count) {
    const w = this.world, st = this.state, FR = this.fruits, bonus = this.cfg.blastBonus;
    let merged = false;

    for (let i = 0; i < count; i += 2) {
      const a = pairs[i], b = pairs[i + 1];
      if (a.dead || b.dead) continue;
      const tier = a.tier;
      const mx = (a.x + b.x) * 0.5, my = (a.y + b.y) * 0.5;
      w.remove(a);
      w.remove(b);

      if (tier < this.maxTier) {
        const nt = tier + 1;
        const nb = w.add(mx, my, nt, FR[nt], (a.vx + b.vx) * 0.5, (a.vy + b.vy) * 0.5);
        nb.pop = 1;
        st.score += this.mergeScore[nt];
        this._emit('merge', { tier: nt, x: mx, y: my, points: this.mergeScore[nt], id: nb.id });
      } else {
        st.score += bonus;
        if (this.cfg.blastGivesCoin) st.revives++;
        this._blastPending = true;
        this._emit('blast', { x: mx, y: my, points: bonus, coins: st.revives });
      }
      merged = true;
    }

    if (merged) {
      w.wakeAll();                 // 支撑没了，睡着的也得醒过来重新落位
      this._grantRevives();
    }
  };

  /* 每跨过一个 reviveStep 发一枚复活币 */
  Engine.prototype._grantRevives = function () {
    const st = this.state, step = this.cfg.reviveStep;
    while (st.score >= (st.reviveGiven + 1) * step) {
      st.reviveGiven++;
      st.revives++;
      this._emit('coin', { coins: st.revives });
    }
  };

  /* ---------------------------------------------------------
   *  判负
   * ------------------------------------------------------- */
  Engine.prototype._checkDanger = function (dt) {
    const st = this.state, c = this.cfg, bs = this.world.bodies, now = this.world.time;
    const r2 = c.restSpeed * c.restSpeed;
    let danger = false;

    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (b.dead) continue;

      /* 还没落地的（刚投放、还在空中）不参与判负 */
      if (!b.landed) {
        if (b.contacts > 0 || now - b.bornAt > 0.9) b.landed = true;
        else continue;
      }

      if (b.y - b.top < c.dangerY) {
        danger = true;
        if (b.vx * b.vx + b.vy * b.vy < r2) {
          b.overTime += dt;                                      // 卡住了才计时
          if (b.overTime > c.overLimit) { this._gameOver(); return; }
        } else {
          b.overTime = Math.max(0, b.overTime - dt * 2);         // 正在飞 → 倒扣
        }
      } else {
        b.overTime = Math.max(0, b.overTime - dt * 2);           // 回到线下 → 倒扣
        if (b.overTime > 0) danger = true;
      }
    }

    if (danger !== st.danger) {
      st.danger = danger;
      this._emit('danger', { on: danger });
    }
  };

  Engine.prototype._gameOver = function () {
    const st = this.state;
    st.over = true;
    if (st.score > st.best) st.best = st.score;
    if (st.revives > 0) {
      st.phase = 'ask';
      this._emit('ask', { score: st.score, coins: st.revives });
    } else {
      st.phase = 'done';
      this._emit('over', { score: st.score });
    }
  };

  /* ---------------------------------------------------------
   *  复活 / 结算
   * ------------------------------------------------------- */
  /* 越线后用一枚复活币：清掉最顶上那只，再把还压在线上方的一起清掉 */
  Engine.prototype.revive = function () {
    const st = this.state, w = this.world, bs = w.bodies, c = this.cfg;
    if (st.phase !== 'ask') return false;

    let top = -1, topEdge = Infinity;
    for (let i = 0; i < bs.length; i++) {
      if (bs[i].dead) continue;
      const e = bs[i].y - bs[i].top;
      if (e < topEdge) { topEdge = e; top = i; }
    }
    let cx = w.cfg.width / 2, cy = c.dangerY;
    const kill = [];
    if (top >= 0) { cx = bs[top].x; cy = bs[top].y; kill.push(bs[top]); }
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (!b.dead && b.y - b.top < c.dangerY + 6) kill.push(b);
    }
    for (let i = 0; i < kill.length; i++) w.remove(kill[i]);

    w.wakeAll();
    const rest = w.bodies;
    for (let i = 0; i < rest.length; i++) rest[i].overTime = 0;

    st.revives--;
    st.over = false;
    st.phase = 'play';
    st.danger = false;
    st.ready = true;
    st.cooldown = 0;
    st.flash = 0.6;
    st.freeze = 0;
    this._emit('revive', { x: cx, y: cy, coins: st.revives });
    return true;
  };

  /* 越线后放弃复活，直接结算 */
  Engine.prototype.giveUp = function () {
    const st = this.state;
    if (st.phase !== 'ask') return false;
    st.phase = 'done';
    this._emit('over', { score: st.score });
    return true;
  };

  return { Engine: Engine, DEFAULTS: DEFAULTS };
});
