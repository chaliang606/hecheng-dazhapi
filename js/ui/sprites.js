/* 角色贴图：先解码本地 WebP，再按画布分辨率缓存；棋盘、预览和合成表共用。
 * 图片主体长边为画布的 92%，与 fruits.js 的碰撞形状使用同一套坐标。
 * 单张缺失时显示对应轮廓的角色占位，不影响其他贴图和游戏运行。 */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;

  const FR = window.FruitData.FRUITS;
  const FILL = window.FruitData.ASSET_FILL || 0.92;
  const cache = new Array(FR.length);
  const images = new Array(FR.length);
  const states = FR.map(function (f, tier) {
    return { tier: tier, name: f.name, src: f.sprite, loaded: false, failed: false };
  });
  let cacheScale = 0;

  function placeholder(ctx, f, r) {
    ctx.beginPath();
    for (let i = 0; i < f.circles.length; i++) {
      const c = f.circles[i];
      ctx.moveTo((c[0] + c[2]) * r, c[1] * r);
      ctx.arc(c[0] * r, c[1] * r, c[2] * r, 0, Math.PI * 2);
    }
    ctx.fillStyle = f.art.bottom || '#c79749';
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = '#fff8e8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 ' + Math.max(9, r * 0.5) + 'px "Microsoft YaHei", sans-serif';
    ctx.fillText(f.name, 0, 0, r * 1.5);
    ctx.restore();
  }

  function build(tier, scale) {
    const f = FR[tier], r = f.r;
    const pad = Math.ceil(r / FILL + 2);
    const px = Math.max(8, Math.ceil(pad * 2 * scale));
    const c = document.createElement('canvas');
    c.width = c.height = px;
    const ctx = c.getContext('2d');
    ctx.setTransform(px / (pad * 2), 0, 0, px / (pad * 2), px / 2, px / 2);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (images[tier]) {
      const box = r * 2 / FILL;
      ctx.drawImage(images[tier], -box / 2, -box / 2, box, box);
    } else {
      placeholder(ctx, f, r);
    }
    return { canvas: c, pad: pad };
  }

  function ensure(scale, dpr) {
    const want = Math.max(scale, (dpr || 1) * 1.25);
    if (cache[0] && Math.abs(want - cacheScale) < 0.08) return;
    cacheScale = want;
    for (let i = 0; i < cache.length; i++) cache[i] = build(i, want);
  }

  function status() {
    return states.map(function (s) {
      return { tier: s.tier, name: s.name, src: s.src, loaded: s.loaded, failed: s.failed };
    });
  }

  function load(tier) {
    return new Promise(function (resolve) {
      const img = new Image();
      function finish(ok) {
        states[tier].loaded = ok;
        states[tier].failed = !ok;
        if (ok) images[tier] = img;
        if (cacheScale) cache[tier] = build(tier, cacheScale);
        resolve();
      }
      img.onload = function () {
        if (typeof img.decode === 'function') {
          img.decode().then(function () { finish(true); }, function () { finish(false); });
        } else finish(true);
      };
      img.onerror = function () { finish(false); };
      img.src = FR[tier].sprite;
    });
  }

  /* angle 为滚动旋转，sq / sqA 为碰撞挤压，预览与实际角色使用相同绘制路径。 */
  function draw(ctx, tier, x, y, r, opt) {
    const s = cache[tier];
    if (!s) return;
    const o = opt || {};
    const k = (r / FR[tier].r) * (o.scale === undefined ? 1 : o.scale);
    ctx.save();
    if (o.alpha !== undefined) ctx.globalAlpha = o.alpha;
    ctx.translate(x, y);
    if (o.sq > 0.004) {
      ctx.rotate(o.sqA || 0);
      ctx.scale(1 - o.sq, 1 + o.sq * 0.85);
      ctx.rotate(-(o.sqA || 0));
    }
    if (o.angle) ctx.rotate(o.angle);
    if (k !== 1) ctx.scale(k, k);
    ctx.drawImage(s.canvas, -s.pad, -s.pad, s.pad * 2, s.pad * 2);
    ctx.restore();
  }

  window.FruitSprites = {
    ensure: ensure,
    draw: draw,
    status: status,
    ready: Promise.all(FR.map(function (_, tier) { return load(tier); })).then(status)
  };
})();
