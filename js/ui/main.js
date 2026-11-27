/* ============================================================
 *  界面层：把引擎发生的事画出来、响出来、接到输入上
 *
 *  - 固定步长主循环：累加器 + 每帧最多补 5 步（切后台回来不会瞬移，也不会死亡螺旋）
 *  - 背景只在尺寸变化时画一次（离屏缓存），循环里不建渐变
 *  - 所有文本都走 textContent，不拼 HTML
 * ============================================================ */
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const W = 420, H = 700, WALL = 10;
  const $ = function (id) { return document.getElementById(id); };

  /* ---------------------------------------------------------
   *  引擎
   * ------------------------------------------------------- */
  const engine = new FruitEngine.Engine();
  const st = engine.state;
  const FR = engine.fruits;
  const world = engine.world;
  const cfg = engine.cfg;
  const DROP_Y = cfg.dropY;
  const FIXED = 1 / 60;

  const BEST_KEY = 'suika.clone.best';
  try {
    const best = Number(localStorage.getItem(BEST_KEY));
    st.best = Number.isSafeInteger(best) && best >= 0 ? best : 0;
  } catch (e) { st.best = 0; }

  /* ---------------------------------------------------------
   *  画布
   * ------------------------------------------------------- */
  const canvas = $('game'), ctx = canvas.getContext('2d');
  const stage = $('stage');
  const nextCv = $('next'), chainCv = $('chain');
  let scale = 1, dpr = 1, bg = null;

  /* 把一块 canvas 的像素尺寸对齐到它的 CSS 尺寸 × dpr */
  function fit(cv) {
    const rect = cv.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    cv.width = Math.max(1, Math.round(rect.width * dpr));
    cv.height = Math.max(1, Math.round(rect.height * dpr));
    return true;
  }

  /* 窄屏：面板在上、棋盘在下。棋盘宽度 = 扣掉信息条之后剩余的高度 × 420/700，
     这样任何机型整页都不会出滚动条。CSS 里算不准信息条的高度（会换行），所以用 JS 量 */
  const appEl = document.querySelector('.app'), panelEl = document.querySelector('.panel');
  /* 这个条件和 style.css 里「竖屏窄窗口」那条媒体查询必须一致 */
  const narrowMQ = window.matchMedia('(max-width: 880px) and (orientation: portrait)');

  function fitStage() {
    if (!narrowMQ.matches) { stage.style.width = ''; return; }
    const cs = getComputedStyle(appEl);
    const inner = appEl.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const used = 16 + 10 + panelEl.offsetHeight + 2;      // 页面上下留白 + 间距 + 信息条 + 余量
    const availH = Math.max(220, window.innerHeight - used);
    stage.style.width = Math.floor(Math.min(inner, availH * W / H)) + 'px';
  }

  function resize() {
    fitStage();
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    scale = canvas.width / W;
    FruitSprites.ensure(scale, dpr);
    bg = null;
    if (fit(nextCv)) drawNext();
    if (fit(chainCv)) drawChain();
  }

  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  /* 棋盘底（外框 + 游戏区）：只在尺寸变化时重画 */
  function buildBg() {
    const c = document.createElement('canvas');
    c.width = canvas.width;
    c.height = canvas.height;
    const g = c.getContext('2d');
    g.scale(scale, scale);

    roundRect(g, 0.5, 0.5, W - 1, H - 1, 18);
    g.fillStyle = '#f3d5aa'; g.fill();
    g.lineWidth = 1; g.strokeStyle = 'rgba(150,100,50,.4)'; g.stroke();

    roundRect(g, 3, 3, W - 6, H - 6, 16);
    g.lineWidth = 2; g.strokeStyle = 'rgba(255,255,255,.6)'; g.stroke();

    roundRect(g, WALL, WALL, W - WALL * 2, H - WALL * 2, 7);
    const grad = g.createLinearGradient(0, WALL, 0, H - WALL);
    grad.addColorStop(0, '#fffaf1');
    grad.addColorStop(0.6, '#fff3df');
    grad.addColorStop(1, '#ffe9ca');
    g.fillStyle = grad; g.fill();
    g.lineWidth = 1.5; g.strokeStyle = 'rgba(150,100,50,.3)'; g.stroke();

    bg = c;
  }

  function drawNext() {
    const g = nextCv.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, nextCv.width, nextCv.height);
    const s = Math.min(nextCv.width, nextCv.height);
    FruitSprites.draw(g, st.next, nextCv.width / 2, nextCv.height / 2, s * 0.29);
  }

  function drawChain() {
    const g = chainCv.getContext('2d');
    const w = chainCv.width, h = chainCv.height, n = FR.length, slot = w / n;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    const r = Math.min(slot * 0.39, h * 0.36);
    for (let i = 0; i < n; i++) {
      FruitSprites.draw(g, i, slot * (i + 0.5), h * 0.5, r);
      if (i < n - 1) {
        g.fillStyle = 'rgba(130,105,79,.6)';
        g.beginPath();
        g.moveTo(slot * (i + 1) - r * 0.22, h * 0.5 - r * 0.3);
        g.lineTo(slot * (i + 1) + r * 0.3, h * 0.5);
        g.lineTo(slot * (i + 1) - r * 0.22, h * 0.5 + r * 0.3);
        g.closePath(); g.fill();
      }
    }
  }

  /* 警戒线：平时是缓缓流动的橙色虚线；有东西压在线上方时变红闪烁 */
  let clock = 0;
  function drawDanger() {
    const y = cfg.dangerY, on = st.danger && !st.over;
    ctx.save();
    ctx.setLineDash([7, 7]);
    ctx.lineDashOffset = -((clock * 22) % 14);
    ctx.lineWidth = on ? 3 : 2;
    ctx.strokeStyle = on
      ? 'rgba(226,52,44,' + (0.6 + 0.4 * Math.abs(Math.sin(clock * 9))).toFixed(3) + ')'
      : 'rgba(236,150,80,.72)';
    ctx.beginPath();
    ctx.moveTo(WALL + 12, y);
    ctx.lineTo(W - WALL - 12, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = on ? '#e2342c' : 'rgba(236,150,80,.9)';
    for (let s = 0; s < 2; s++) {
      const x = s ? W - WALL - 3 : WALL + 3, d = s ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(x, y - 6); ctx.lineTo(x, y + 6); ctx.lineTo(x + d * 9, y);
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }

  function drawBalls() {
    const bs = world.bodies;
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (b.dead) continue;
      /* 刚合成出来的：从 55% 弹到 100% */
      const k = b.pop > 0 ? 1 - 0.45 * b.pop * b.pop : 1;
      FruitSprites.draw(ctx, b.tier, b.x, b.y, b.r, { angle: b.angle, sq: b.sq, sqA: b.sqA, scale: k });
    }
  }

  /* 准星上的当前水果 + 落点虚线。冷却期间水果变淡（还不能投） */
  function drawAim() {
    if (st.over) return;
    const f = FR[st.current], x = st.aimX;
    ctx.save();
    ctx.setLineDash([5, 9]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(120,80,40,.32)';
    ctx.beginPath();
    ctx.moveTo(x, DROP_Y + f.bottom + 6);
    ctx.lineTo(x, H - WALL - 3);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(120,80,40,.2)';
    ctx.beginPath();
    ctx.ellipse(x, H - WALL - 3, Math.max(8, f.width * 0.38), 4, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
    FruitSprites.draw(ctx, st.current, x, DROP_Y, f.r, { alpha: st.ready ? 1 : 0.4 });
  }

  /* ---------------------------------------------------------
   *  粒子与飘字（只在事件发生时分配，平时不产生垃圾）
   * ------------------------------------------------------- */
  const parts = [], floats = [];

  function burst(x, y, tier, n, speed) {
    const cols = FR[tier].burst;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, v = speed * (0.3 + Math.random() * 0.7);
      parts.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 70, life: 0, max: 0.45 + Math.random() * 0.35, r: 2 + Math.random() * 3.5, color: cols[i % cols.length] });
    }
  }

  function floatText(x, y, text, size, color) {
    floats.push({ x: x, y: y, vy: -78, life: 0, max: 0.95, text: text, size: size, color: color });
  }

  function drawEffects(dt) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life += dt;
      if (p.life >= p.max) { parts.splice(i, 1); continue; }
      p.vy += 950 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const k = 1 - p.life / p.max;
      ctx.globalAlpha = k;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * (0.5 + 0.5 * k), 0, TAU);
      ctx.fill();
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (let i = floats.length - 1; i >= 0; i--) {
      const f = floats[i];
      f.life += dt;
      if (f.life >= f.max) { floats.splice(i, 1); continue; }
      f.y += f.vy * dt;
      f.vy *= Math.max(0, 1 - 2.4 * dt);
      const k = 1 - f.life / f.max;
      ctx.globalAlpha = Math.min(1, k * 1.6);
      ctx.font = '800 ' + f.size + 'px "PingFang SC","Microsoft YaHei",system-ui,sans-serif';
      ctx.lineWidth = Math.max(3, f.size * 0.2);
      ctx.strokeStyle = 'rgba(255,255,255,.92)';
      ctx.strokeText(f.text, f.x, f.y);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
    }
    ctx.globalAlpha = 1;
  }

  function render(dt) {
    if (!bg) buildBg();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(bg, 0, 0);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    drawDanger();
    drawBalls();
    drawAim();
    drawEffects(dt);                           /* 定格时特效也变慢，跟世界一起停住 */
    if (st.flash > 0) {
      ctx.fillStyle = 'rgba(255,255,255,' + (st.flash * 0.7).toFixed(3) + ')';
      ctx.fillRect(0, 0, W, H);
    }
  }

  /* ---------------------------------------------------------
   *  界面元素
   * ------------------------------------------------------- */
  const scoreEl = $('score'), bestEl = $('best');
  const coinChip = $('coinChip'), coinCount = $('coinCount');
  const overlay = $('overlay'), revivePrompt = $('revivePrompt'), overPanel = $('overPanel');
  const pausePanel = $('pausePanel'), pauseBtn = $('pauseBtn');
  const resultLine = $('resultLine');
  const soundBtn = $('soundBtn');

  let shownScore = -1, shownBest = -1, shownCoins = -1, shownNext = -1;

  function syncHud() {
    if (st.score > st.best) {
      st.best = st.score;
    }
    if (st.score !== shownScore) { shownScore = st.score; scoreEl.textContent = st.score; }
    if (st.best !== shownBest) {
      shownBest = st.best;
      bestEl.textContent = st.best;
      try { localStorage.setItem(BEST_KEY, String(st.best)); } catch (e) { /* 本局仍可游玩 */ }
    }
    if (st.next !== shownNext) { shownNext = st.next; drawNext(); }
    if (st.revives !== shownCoins) {
      shownCoins = st.revives;
      coinChip.hidden = st.revives <= 0;
      coinCount.textContent = '×' + st.revives;
    }
  }

  function bump(el, cls) {
    el.classList.remove(cls);
    void el.offsetWidth;                        // 强制重排，让动画能重新触发
    el.classList.add(cls);
  }

  function paintSound() {
    soundBtn.querySelector('.ico').textContent = GameAudio.muted ? '🔇' : '🔊';
    soundBtn.querySelector('.lbl').textContent = GameAudio.muted ? '音效关' : '音效开';
    soundBtn.setAttribute('aria-pressed', String(!GameAudio.muted));
  }

  /* ---------------------------------------------------------
   *  引擎事件 → 画面 / 声音
   * ------------------------------------------------------- */
  function showAsk() {
    clearAim();
    pausePanel.hidden = true;
    pauseBtn.disabled = true;
    $('reviveScore').textContent = st.score;
    $('reviveLeft').textContent = '还剩 ' + st.revives + ' 枚';
    overPanel.hidden = true;
    revivePrompt.hidden = false;
    overlay.classList.add('show');
    overlay.querySelector('.dialog').focus({ preventScroll: true });
  }

  function showOver(score) {
    clearAim();
    pausePanel.hidden = true;
    pauseBtn.disabled = true;
    $('finalScore').textContent = score;
    $('finalBest').textContent = st.best;
    if (score <= 0) {
      resultLine.textContent = '0 分不记录';
    } else {
      const r = GameBoard.submit(score);
      resultLine.textContent = r.kept ? ('本机第 ' + r.rank + ' 名' + (r.rank === 1 ? ' · 新纪录！' : '')) : ('没进本机前 ' + GameBoard.MAX + ' 名');
      if (r.saved === false) resultLine.textContent += ' · 仅本次页面有效，未能保存';
    }
    revivePrompt.hidden = true;
    overPanel.hidden = false;
    overlay.classList.add('show');
    overlay.querySelector('.dialog').focus({ preventScroll: true });
  }

  function handleEvents() {
    const evs = engine.drainEvents();
    for (let i = 0; i < evs.length; i++) {
      const e = evs[i];
      switch (e.type) {
        case 'drop':
          GameAudio.drop();
          break;
        case 'hit':
          if (e.speed > 520) burst(e.x, e.y, e.tier, 3, 90);
          GameAudio.hit(e.speed, e.tier);
          break;
        case 'merge':
          burst(e.x, e.y, e.tier, 10 + e.tier * 2, 150 + e.tier * 12);
          floatText(e.x, e.y - 14, '+' + e.points, 17 + Math.min(13, e.tier * 1.5), '#e8722a');
          bump(scoreEl, 'bump');
          GameAudio.merge(e.tier);
          break;
        case 'blast':
          burst(e.x, e.y, 10, 46, 430);
          burst(e.x, e.y, 9, 22, 260);
          floatText(e.x, e.y - 26, '+' + e.points, 40, '#d71920');
          floatText(e.x, e.y + 26, '清场！', 22, '#1f6b2c');
          bump(scoreEl, 'bump');
          GameAudio.blast();
          break;
        case 'coin':
          bump(coinChip, 'pop');
          floatText(52, 66, '+1 复活币', 17, '#9a6a00');
          GameAudio.coin();
          break;
        case 'ask':
          showAsk();
          GameAudio.over();
          break;
        case 'over':
          showOver(e.score);
          GameAudio.over();
          break;
        case 'revive':
          burst(e.x, e.y, 9, 30, 320);
          GameAudio.revive();
          overlay.classList.remove('show');
          pauseBtn.disabled = false;
          canvas.focus({ preventScroll: true });
          break;
      }
    }
  }

  /* ---------------------------------------------------------
   *  开局 / 重开
   * ------------------------------------------------------- */
  function restart() {
    clearAim();
    manualPause = false;
    engine.reset();
    parts.length = 0;
    floats.length = 0;
    overlay.classList.remove('show');
    pausePanel.hidden = true;
    pauseBtn.disabled = false;
    paintPause();
    resetFrameTime();
    shownScore = shownNext = shownCoins = -1;
    handleEvents();
    syncHud();
  }

  /* ---------------------------------------------------------
   *  输入
   * ------------------------------------------------------- */
  /* 触屏：拖动瞄准、松手才投放（手指不挡落点）；鼠标：移动瞄准、按下即投 */
  let aimPointer = null;
  let manualPause = false, boardOpen = false;

  function paused() { return manualPause || boardOpen || document.hidden; }

  function clearAim() {
    const id = aimPointer;
    aimPointer = null;
    if (id !== null && stage.hasPointerCapture && stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
  }

  function resetFrameTime() { last = performance.now(); acc = 0; }

  function paintPause() {
    pauseBtn.setAttribute('aria-pressed', String(manualPause));
    pauseBtn.querySelector('.ico').textContent = manualPause ? '▶' : '⏸';
    pauseBtn.querySelector('.lbl').textContent = manualPause ? '继续' : '暂停';
  }

  function setPause(on) {
    if (st.over) return;
    manualPause = on;
    clearAim();
    resetFrameTime();
    paintPause();
    pausePanel.hidden = !on;
    revivePrompt.hidden = overPanel.hidden = true;
    overlay.classList.toggle('show', on);
    (on ? overlay.querySelector('.dialog') : canvas).focus({ preventScroll: true });
  }

  function toX(clientX) {
    const rect = canvas.getBoundingClientRect();
    return (clientX - rect.left) * (W / rect.width);
  }

  stage.addEventListener('pointermove', function (e) {
    if (st.over || paused()) return;
    if (e.pointerType !== 'mouse' && e.pointerId !== aimPointer) return;
    if (e.pointerType === 'mouse' && e.target !== canvas) return;
    engine.setAim(toX(e.clientX));
  });

  stage.addEventListener('pointerdown', function (e) {
    if (e.target !== canvas || !e.isPrimary || e.button !== 0 || st.over || paused()) return;
    e.preventDefault();
    canvas.focus({ preventScroll: true });
    GameAudio.ensure();                         // 浏览器只认「用户手势里创建的」音频上下文
    engine.setAim(toX(e.clientX));
    if (e.pointerType !== 'mouse') {
      aimPointer = e.pointerId;
      if (stage.setPointerCapture) {
        try { stage.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      }
    } else {
      engine.drop();
    }
  });

  stage.addEventListener('pointerup', function (e) {
    if (e.pointerId !== aimPointer) return;
    clearAim();
    if (st.over || paused()) return;
    engine.setAim(toX(e.clientX));
    engine.drop();
  });

  stage.addEventListener('pointercancel', function (e) { if (e.pointerId === aimPointer) clearAim(); });
  stage.addEventListener('lostpointercapture', function (e) { if (e.pointerId === aimPointer) aimPointer = null; });
  stage.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  function isTyping(e) {
    const t = e.target;
    if (!t) return false;
    const tag = (t.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || t.isContentEditable === true;
  }

  window.addEventListener('keydown', function (e) {
    const dialog = boardOpen ? boardModal : overlay.classList.contains('show') ? overlay.querySelector('.dialog') : null;
    if (dialog && e.key === 'Tab') {
      const controls = Array.from(dialog.querySelectorAll('button:not(:disabled), input, [tabindex="0"]')).filter(function (el) { return el.getClientRects().length > 0; });
      const first = controls[0], end = controls[controls.length - 1];
      if (first && (!dialog.contains(document.activeElement) || document.activeElement === dialog || (e.shiftKey ? document.activeElement === first : document.activeElement === end))) {
        e.preventDefault();
        (e.shiftKey ? end : first).focus();
      }
      return;
    }
    if (boardOpen) {
      if (e.key === 'Escape') { e.preventDefault(); closeBoard(); }
      return;
    }
    if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'KeyP') {
      if (!e.repeat) setPause(!manualPause);
      e.preventDefault();
      return;
    }
    if ((e.target.tagName || '').toLowerCase() === 'button' && (e.code === 'Space' || e.code === 'Enter')) return;
    if (paused()) return;
    GameAudio.ensure();

    if (e.code === 'ArrowLeft' || e.code === 'KeyA') {
      engine.setAim(st.aimX - 12);
      e.preventDefault();
    } else if (e.code === 'ArrowRight' || e.code === 'KeyD') {
      engine.setAim(st.aimX + 12);
      e.preventDefault();
    } else if (e.code === 'Space' || e.code === 'Enter' || e.code === 'ArrowDown') {
      /* 结束后不再用空格/回车重开：免得投放的手快，一下连开新局 */
      if (!st.over) { engine.drop(); e.preventDefault(); }
    } else if (e.code === 'KeyR') {
      restart();
      e.preventDefault();
    }
  });

  /* ---------------------------------------------------------
   *  按钮
   * ------------------------------------------------------- */
  $('resetBtn').addEventListener('click', function () { GameAudio.ensure(); restart(); });
  $('restartBtn').addEventListener('click', function () { GameAudio.ensure(); restart(); });
  $('reviveBtn').addEventListener('click', function () { engine.revive(); });
  $('giveUpBtn').addEventListener('click', function () { engine.giveUp(); });
  pauseBtn.addEventListener('click', function () { setPause(!manualPause); });
  $('resumeBtn').addEventListener('click', function () { setPause(false); });

  document.addEventListener('visibilitychange', function () {
    clearAim();
    resetFrameTime();
    if (document.hidden && !st.over) {
      /* 回到页面后由玩家明确继续，避免还没看清棋盘就开始计时 */
      manualPause = true;
      paintPause();
      pausePanel.hidden = false;
      revivePrompt.hidden = overPanel.hidden = true;
      overlay.classList.add('show');
    }
  });

  soundBtn.addEventListener('click', function () {
    GameAudio.ensure();
    GameAudio.toggle();
    paintSound();
  });

  /* ---------------------------------------------------------
   *  排行榜弹窗
   * ------------------------------------------------------- */
  const boardModal = $('boardModal'), boardList = $('boardList'), nickInput = $('nickInput');
  const storageStatus = $('storageStatus');
  let boardReturnFocus = null, clearFailed = false;

  function renderBoard() {
    const list = GameBoard.top(20), myName = GameBoard.name;
    if (GameBoard.saved) clearFailed = false;
    storageStatus.hidden = GameBoard.saved !== false && GameBoard.nameSaved !== false;
    storageStatus.textContent = clearFailed ? '本次页面已清空，但浏览器未能保存，刷新后旧记录可能恢复。' : '浏览器未能保存数据，成绩或昵称仅在本次页面中有效。';
    boardList.textContent = '';
    if (!list.length) {
      const p = document.createElement('p');
      p.className = 'board-empty';
      p.textContent = '还没有记录，打完一局自动上榜';
      boardList.appendChild(p);
      return;
    }
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      const line = document.createElement('div');
      line.className = 'board-row ' + (i === 0 ? 'r1' : i === 1 ? 'r2' : i === 2 ? 'r3' : '') + (e.name === myName ? ' is-mine' : '');

      const rank = document.createElement('span');
      rank.className = 'board-rank';
      rank.textContent = i < 3 ? ['🥇', '🥈', '🥉'][i] : String(i + 1);

      const name = document.createElement('span');
      name.className = 'board-name';
      name.textContent = e.name;

      const score = document.createElement('span');
      score.className = 'board-score';
      score.textContent = e.score;

      line.appendChild(rank);
      line.appendChild(name);
      line.appendChild(score);
      boardList.appendChild(line);
    }
  }

  function openBoard() {
    if (boardOpen) return;
    boardReturnFocus = document.activeElement;
    clearAim();
    boardOpen = true;
    resetFrameTime();
    renderBoard();
    nickInput.value = GameBoard.name === GameBoard.DEFAULT_NAME ? '' : GameBoard.name;
    boardModal.classList.add('show');
    boardModal.setAttribute('aria-hidden', 'false');
    boardModal.inert = false;
    appEl.inert = true;
    nickInput.focus({ preventScroll: true });
  }

  function closeBoard() {
    if (!boardOpen) return;
    commitName();
    boardOpen = false;
    appEl.inert = false;
    if (boardReturnFocus && boardReturnFocus.isConnected) boardReturnFocus.focus({ preventScroll: true });
    else $('boardBtn').focus({ preventScroll: true });
    boardModal.inert = true;
    boardModal.classList.remove('show');
    boardModal.setAttribute('aria-hidden', 'true');
    resetFrameTime();
  }

  $('boardBtn').addEventListener('click', openBoard);
  $('boardBtn2').addEventListener('click', openBoard);
  $('boardClose').addEventListener('click', closeBoard);
  $('boardRefresh').addEventListener('click', renderBoard);
  boardModal.addEventListener('click', function (e) { if (e.target === boardModal) closeBoard(); });

  function commitName() {
    GameBoard.setName(nickInput.value);
    renderBoard();
  }
  nickInput.addEventListener('change', commitName);
  nickInput.addEventListener('blur', commitName);
  nickInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); commitName(); nickInput.blur(); }
  });

  $('boardClear').addEventListener('click', function () {
    if (window.confirm('清空这台设备上的全部榜单记录？此操作不能撤销。')) {
      clearFailed = !GameBoard.clear();
      renderBoard();
    }
  });

  /* ---------------------------------------------------------
   *  主循环
   * ------------------------------------------------------- */
  const stats = { frames: 0, worstMs: 0, worstBalls: 0, totalMs: 0 };

  /* 推进一帧：物理 + 规则 + 事件。真实循环和测试用的 step() 走的是同一个函数 */
  function tick(dt) {
    if (paused()) return;
    const t0 = performance.now();
    engine.update(dt);
    const ms = performance.now() - t0;
    stats.frames++;
    stats.totalMs += ms;
    if (ms > stats.worstMs) { stats.worstMs = ms; stats.worstBalls = world.bodies.length; }

    for (let i = 0; i < world.bodies.length; i++) {
      const b = world.bodies[i];
      if (b.pop > 0) b.pop = Math.max(0, b.pop - dt / 0.22);
    }
    handleEvents();
    syncHud();
  }

  let last = performance.now(), acc = 0;

  function frame(now) {
    let dt = (now - last) / 1000;
    last = now;
    if (dt > 0.25) dt = 0.25;                   // 切后台回来不要瞬移
    if (paused()) dt = 0;
    clock += dt;
    acc += dt;

    let guard = 0;
    while (acc >= FIXED && guard < 5) {
      tick(FIXED);
      acc -= FIXED;
      guard++;
    }
    if (guard >= 5) acc = 0;                    // 跟不上就丢时间，不要越积越多

    render(st.freeze > 0 ? dt * 0.15 : dt);
    requestAnimationFrame(frame);
  }

  /* ---------------------------------------------------------
   *  启动
   * ------------------------------------------------------- */
  function boot() {
    paintSound();
    syncHud();
    resize();
    render(0);

    /* 图片异步解码后，静态预览也要刷新；不必等到下次投放或窗口变化。 */
    FruitSprites.ready.then(function () {
      drawNext();
      drawChain();
      render(0);
    });

    if (window.ResizeObserver) {
      const ro = new ResizeObserver(resize);   // 棋盘和信息条的尺寸变了都重新量一遍
      ro.observe(stage);
      ro.observe(panelEl);
    }
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', function () { setTimeout(resize, 120); });

    requestAnimationFrame(function (t) { last = t; frame(t); });
  }

  /* 调试 / 自检入口：控制台或自动化测试用它直接驱动同一份游戏逻辑 */
  window.__GAME__ = {
    get paused() { return paused(); },
    engine: engine,
    reset: restart,
    setAim: function (x) { return engine.setAim(x); },
    drop: function () { return engine.drop(); },
    /* 同步推进一帧（1/60 秒），不重画：整局回放 / 压测用，和真实循环走的是同一个 tick */
    tick: function () { tick(FIXED); clock += FIXED; },
    /* 重画一帧 */
    draw: function () { render(FIXED); },
    resize: resize,
    stats: function () {
      return {
        frames: stats.frames,
        avgMs: stats.frames ? stats.totalMs / stats.frames : 0,
        worstMs: stats.worstMs,
        worstBalls: stats.worstBalls,
        balls: world.bodies.length,
        sleeping: world.bodies.filter(function (b) { return b.sleeping; }).length
      };
    },
    resetStats: function () { stats.frames = 0; stats.worstMs = 0; stats.worstBalls = 0; stats.totalMs = 0; }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
