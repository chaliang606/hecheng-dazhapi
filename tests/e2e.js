/* 浏览器端到端验证：用 CDP 驱动无头 Edge / Chrome，打开真实的 index.html 跑一遍
 *   node tests/e2e.js                      平时用这个
 *   KEEP_SHOTS=1 node tests/e2e.js         顺便把截图留在系统临时目录里（路径会打印出来）
 *
 * 做的事：加载页面 → 收集 JS 错误 → 桌面 / 手机 / 窄屏 / 横屏 / 平板 / 大屏六种视口 →
 *         真实鼠标和触摸事件 → 自动打完一整局 → 复活 / 放弃 / 重开 / 排行榜弹窗 →
 *         暂停 / 后台恢复 / 弹窗焦点 / 多指取消 / 存储失败 → 布局溢出检查 → 帧耗时统计
 * 需要 Node 22+（自带 WebSocket 和 fetch）。找不到浏览器就跳过：退出码 0，但会明说「跳过」。 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (typeof WebSocket === 'undefined') {
  console.log('跳过：tests/e2e.js 需要 Node 22 或更高版本（当前 ' + process.version + '）');
  process.exit(0);
}

/* 找一个本机的 Chromium 系浏览器；也可以用环境变量 BROWSER_EXE 直接指定 */
const CANDIDATES = [
  process.env.BROWSER_EXE,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'
].filter(Boolean);
const BROWSER = CANDIDATES.find(function (p) { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
if (!BROWSER) {
  console.log('跳过：没找到 Edge / Chrome。设置环境变量 BROWSER_EXE 指向浏览器可执行文件再跑。');
  process.exit(0);
}

const GAME = 'file:///' + encodeURI(path.resolve(__dirname, '..', 'index.html').replace(/\\/g, '/'));
const KEEP_SHOTS = !!process.env.KEEP_SHOTS;
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'suika-e2e-'));   // 截图放系统临时目录，跑完默认删掉

let pass = 0, fail = 0;
const failures = [];
function ok(cond, msg, detail) {
  if (cond) { pass++; console.log('  ✓ ' + msg + (detail !== undefined ? '  -- ' + detail : '')); }
  else { fail++; console.log('  ✗ ' + msg + (detail !== undefined ? '  -- ' + detail : '')); failures.push(msg); }
}
function group(name) { console.log('\n[' + name + ']'); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 极简 CDP 客户端 ---------- */
class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (!p) return;
        if (msg.error) p.rej(new Error(msg.method + ' ' + JSON.stringify(msg.error))); else p.res(msg.result);
      } else {
        for (const l of this.listeners.slice()) l(msg);
      }
    };
  }
  send(method, params) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  on(fn) { this.listeners.push(fn); }
  once(method) {
    return new Promise((res) => {
      const l = (msg) => { if (msg.method === method) { this.listeners.splice(this.listeners.indexOf(l), 1); res(msg.params); } };
      this.listeners.push(l);
    });
  }
  async evaluate(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('页面内异常: ' + ((d.exception && d.exception.description) || d.text) + ' @' + d.lineNumber);
    }
    return r.result.value;
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64'));
  }
}

async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-cdp-'));
  const browser = spawn(BROWSER, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const port = await new Promise((res, rej) => {
    let buf = '';
    const timer = setTimeout(() => rej(new Error('浏览器没在 20 秒内给出调试端口')), 20000);
    browser.stderr.on('data', (d) => {
      buf += d.toString();
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buf);
      if (m) { clearTimeout(timer); res(Number(m[1])); }
    });
  });
  return { browser, port, profile };
}

/* ---------- 主流程 ---------- */
(async () => {
  const { browser, port, profile } = await launch();
  const errors = [];          // 页面里的未捕获异常
  const consoleErrors = [];   // console.error
  let cdp;

  try {
    const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    const target = list.find((t) => t.type === 'page');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    cdp = new CDP(ws);
    cdp.on((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        errors.push(((d.exception && d.exception.description) || d.text) + ' @' + d.lineNumber);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map((a) => a.value !== undefined ? a.value : a.description).join(' '));
      }
    });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    /* 跟踪真实图片经过缓存画布后的绘制目的地，验证静态预览也随异步解码刷新。 */
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(function(){
      window.__skinImageDraws={};
      var original=CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage=function(source){
        var src=source instanceof HTMLImageElement ? source.currentSrc : source && source.__characterSrc;
        if(src && src.indexOf('/assets/characters/')>=0){
          this.canvas.__characterSrc=src;
          var id=this.canvas.id;
          if(id){var list=window.__skinImageDraws[id]||(window.__skinImageDraws[id]=[]);if(list.indexOf(src)<0)list.push(src);}
        }
        return original.apply(this,arguments);
      };
    })()` });

    const navigate = async () => {
      const loaded = cdp.once('Page.loadEventFired');
      await cdp.send('Page.navigate', { url: GAME });
      await loaded;
      await cdp.evaluate('window.FruitSprites.ready');
    };
    const viewport = (w, h, dpr, mobile) =>
      cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: !!mobile });
    const canvasPoint = async (fx, fy) => {
      const r = await cdp.evaluate('(function(){var r=document.getElementById("game").getBoundingClientRect();return {l:r.left,t:r.top,w:r.width,h:r.height}})()');
      return { x: Math.round(r.l + r.w * fx), y: Math.round(r.t + r.h * fy) };
    };
    const mouseClick = async (fx) => {
      const p = await canvasPoint(fx, 0.5);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      return p;
    };
    const key = (code, k) => cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', code, key: k, windowsVirtualKeyCode: k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0 });
    const keyUp = (code, k) => cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: k });

    /* 布局检查：横向溢出 + 关键元素是否在视口内 */
    const layout = () => cdp.evaluate(`(function(){
      var vw = window.innerWidth, vh = window.innerHeight;
      var app = document.querySelector('.app'), stage = document.querySelector('.stage'), panel = document.querySelector('.panel');
      var r = function(el){ var b = el.getBoundingClientRect(); return {l:Math.round(b.left), t:Math.round(b.top), r:Math.round(b.right), b:Math.round(b.bottom), w:Math.round(b.width), h:Math.round(b.height)}; };
      return { vw: vw, vh: vh, docSW: document.documentElement.scrollWidth, docSH: document.documentElement.scrollHeight,
               appOverX: app.scrollWidth - app.clientWidth, panelOverY: panel.scrollHeight - panel.clientHeight, stage: r(stage), panel: r(panel), next: r(document.getElementById('next')) };
    })()`);

    const state = () => cdp.evaluate('(function(){var s=window.__GAME__.engine.state;return {phase:s.phase,over:s.over,score:s.score,best:s.best,revives:s.revives,balls:window.__GAME__.engine.world.bodies.length,drops:s.drops,aimX:Math.round(s.aimX),ready:s.ready,cur:s.current,next:s.next}})()');

    /* 同步推进 seconds 秒（走和真实循环一样的 tick），最后画一帧 */
    const advance = (seconds) => cdp.evaluate('(function(){var G=window.__GAME__,n=Math.round(' + seconds + ' * 60);for(var i=0;i<n;i++)G.tick();G.draw();return G.engine.world.bodies.length})()');
    const motion = () => cdp.evaluate('(function(){var G=window.__GAME__,e=G.engine,s=e.state;return {paused:G.paused,time:e.world.time,cooldown:s.cooldown,ready:s.ready,drops:s.drops,aimX:s.aimX,score:s.score,positions:e.world.bodies.map(function(b){return [b.x,b.y]})}})()');
    const escape = async () => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    };

    /* 自动打一局：随机瞄准 + 投放，直到结束或超时 */
    async function autoPlay(maxSeconds) {
      return cdp.evaluate(`(function(){
        var G = window.__GAME__, e = G.engine, st = e.state;
        var seed = 987654321;
        var rnd = function(){ seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
        var frames = 0, nan = false;
        while (!st.over && frames < ${maxSeconds} * 60) {
          if (e.canDrop()) { e.setAim(40 + rnd() * 340); e.drop(); }
          G.tick();
          frames++;
        }
        G.draw();
        var bs = e.world.bodies;
        for (var i = 0; i < bs.length; i++) if (!isFinite(bs[i].x) || !isFinite(bs[i].y)) nan = true;
        return { frames: frames, seconds: Math.round(frames / 60), phase: st.phase, score: st.score, revives: st.revives, drops: st.drops,
                 balls: bs.length, nan: nan, stats: G.stats(), sleeping: bs.filter(function(b){return b.sleeping}).length };
      })()`);
    }

    /* ======================= 桌面 ======================= */
    group('桌面 1280×800');
    await viewport(1280, 800, 1, false);
    await navigate();
    await sleep(250);

    const boot = await cdp.evaluate('(function(){var c=document.getElementById("game");return {hasGame:!!window.__GAME__, cw:c.width, ch:c.height, tiers:window.FruitData.FRUITS.length, spritesOk: !!window.FruitSprites}})()');
    ok(boot.hasGame && boot.tiers === 11, '页面加载完成，引擎就绪', JSON.stringify(boot));
    const skin = await cdp.evaluate(`(function(){return {
      title:document.title,heading:document.querySelector('h1').textContent,
      images:FruitSprites.status(),names:FruitData.FRUITS.map(function(f){return f.name})
    }})()`);
    ok(skin.title === '合成大扎啤' && skin.heading === '合成大扎啤', '浏览器标题和页面名称统一为合成大扎啤');
    ok(skin.images.length === 11 && skin.images.every((s) => s.loaded && !s.failed && /assets\/characters\/.+\.webp$/.test(s.src)), '11 张本地角色贴图全部解码成功', skin.names.join(' → '));
    const visualTargets = await cdp.evaluate('window.__skinImageDraws');
    ok(visualTargets.game && visualTargets.game.length > 0 && visualTargets.next && visualTargets.next.length > 0 && visualTargets.chain && visualTargets.chain.length === 11,
      '图片解码后，棋盘、下一个预览和11级合成表都自动画出真实角色贴图');
    const s0 = await state();
    ok(s0.balls === 0 && s0.phase === 'play' && s0.score === 0, '开局是空的');

    let L = await layout();
    ok(L.appOverX <= 0 && L.docSW <= L.vw, '没有横向溢出', 'app 溢出 ' + L.appOverX + 'px，文档宽 ' + L.docSW + ' / 视口 ' + L.vw);
    ok(L.stage.l >= 0 && L.stage.r <= L.vw && L.stage.t >= 0 && L.stage.b <= L.vh && L.panel.r <= L.vw && L.panel.b <= L.vh, '棋盘和面板都在视口内', '棋盘 ' + JSON.stringify(L.stage) + ' 面板 ' + JSON.stringify(L.panel));
    ok(L.panelOverY <= 1, '桌面面板内容没有向下溢出', L.panelOverY + 'px');
    ok(Math.abs(L.stage.w / L.stage.h - 0.6) < 0.01, '棋盘保持 420:700 比例（不拉伸）', L.stage.w + '×' + L.stage.h);
    await cdp.shot('desktop-idle');

    // 右键不能当作投放；正常投放后在同一任务中暂停，避免采样间的真实帧干扰。
    const rp = await canvasPoint(0.4, 0.5);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rp.x, y: rp.y, button: 'right', buttons: 2, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rp.x, y: rp.y, button: 'right', buttons: 0, clickCount: 1 });
    ok((await state()).drops === 0, '鼠标右键不会投放');

    group('暂停与后台恢复');
    await cdp.evaluate('window.__GAME__.drop();document.getElementById("pauseBtn").click()');
    const frozen = await motion();
    await sleep(120);
    await advance(0.5);
    const still = await motion();
    ok(frozen.paused && frozen.drops === 1 && frozen.cooldown > 0 && !frozen.ready, '暂停按钮进入暂停，落下的水果仍在冷却');
    ok(JSON.stringify(still) === JSON.stringify(frozen), '暂停时真实时间与测试推进均不改变物理位置、计时和投放冷却');
    await cdp.shot('desktop-paused');
    await key('KeyP', 'p');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyP', key: 'p', windowsVirtualKeyCode: 80, autoRepeat: true });
    await keyUp('KeyP', 'p');
    ok(!(await motion()).paused, 'P 恢复游戏，长按重复事件不会再次暂停');
    await advance(0.4);
    const resumed = await motion();
    ok(resumed.time > frozen.time && resumed.ready, '恢复后物理继续推进，冷却正常结束');
    await key('KeyP', 'p');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyP', key: 'p', windowsVirtualKeyCode: 80, autoRepeat: true });
    await keyUp('KeyP', 'p');
    ok((await motion()).paused, 'P 暂停后，重复事件不会意外恢复');
    await cdp.evaluate('document.getElementById("resumeBtn").click()');

    await cdp.evaluate('window.__originalHidden=Object.getOwnPropertyDescriptor(document,"hidden");Object.defineProperty(document,"hidden",{configurable:true,value:true});document.dispatchEvent(new Event("visibilitychange"))');
    const hidden = await motion();
    await sleep(100);
    await advance(0.4);
    ok(hidden.paused && JSON.stringify(await motion()) === JSON.stringify(hidden), '进入后台立即暂停，物理和冷却均冻结');
    await cdp.evaluate('Object.defineProperty(document,"hidden",{configurable:true,value:false});document.dispatchEvent(new Event("visibilitychange"))');
    await advance(0.2);
    ok(JSON.stringify(await motion()) === JSON.stringify(hidden), '返回前台仍保持暂停，等待玩家明确继续');
    await cdp.evaluate('document.getElementById("resumeBtn").click();if(window.__originalHidden)Object.defineProperty(document,"hidden",window.__originalHidden);else delete document.hidden;delete window.__originalHidden');
    await advance(0.1);
    ok(!(await motion()).paused && (await motion()).time > hidden.time, '点击继续后恢复物理推进');
    await cdp.evaluate('window.__GAME__.reset()');
    await cdp.evaluate(`new Promise(function(resolve,reject){
      var start=performance.now();
      function check(){
        var overlay=document.getElementById('overlay');
        if(getComputedStyle(overlay).visibility==='hidden'){resolve(true);return;}
        if(performance.now()-start>3000){reject(new Error('暂停遮罩没有正常退场'));return;}
        requestAnimationFrame(check);
      }check();
    })`);

    // 真实鼠标：按下即投
    await mouseClick(0.3);
    let s1 = await state();
    ok(s1.balls === 1, '鼠标按下 → 立即投放一只', JSON.stringify(s1));
    const x1 = await cdp.evaluate('window.__GAME__.engine.world.bodies[0].x');
    ok(Math.abs(x1 - 0.3 * 420) < 30, '水果落在鼠标指向的列', 'x=' + x1.toFixed(0) + '，期望约 ' + (0.3 * 420).toFixed(0));
    await mouseClick(0.7);
    s1 = await state();
    ok(s1.balls === 1, '冷却期内再点不投');
    await advance(0.4);
    await mouseClick(0.7);
    s1 = await state();
    ok(s1.balls === 2, '过了冷却可以再投');

    // 键盘
    const aimBefore = (await state()).aimX;
    await key('ArrowLeft', 'ArrowLeft'); await keyUp('ArrowLeft', 'ArrowLeft');
    await advance(0.4);
    const aimAfter = (await state()).aimX;
    ok(aimAfter < aimBefore, '← 键向左微调', aimBefore + ' → ' + aimAfter);
    await key('Space', ' '); await keyUp('Space', ' ');
    s1 = await state();
    ok(s1.balls === 3, '空格投放');

    // 自动打 12 秒，截图看画面
    await autoPlay(12);
    await advance(0.9);                         // 让刚才的粒子 / 飘字飘完，截图才干净
    await cdp.shot('desktop-play');
    const mid = await state();
    ok(mid.balls >= 8 && !mid.over, '打了 12 秒后棋盘上有水果', JSON.stringify(mid));

    // 一直打到结束（先塞两枚复活币，好把「复活」那条路也走到）
    await cdp.evaluate('window.__GAME__.engine.state.revives = 2');
    const res = await autoPlay(300);
    console.log('     整局：' + res.seconds + 's，' + res.drops + ' 次投放，得分 ' + res.score + '，结束 ' + res.balls + ' 只（睡着 ' + res.sleeping + '），update 平均 ' + res.stats.avgMs.toFixed(2) + 'ms，最差 ' + res.stats.worstMs.toFixed(2) + 'ms（当时 ' + res.stats.worstBalls + ' 只）');
    ok(!res.nan, '整局没有 NaN');
    ok(res.phase === 'ask' || res.phase === 'done', '一局能正常结束', res.phase);

    if (res.phase === 'ask') {
      await cdp.shot('desktop-ask');
      const askShown = await cdp.evaluate('(function(){var p=document.getElementById("revivePrompt"),o=document.getElementById("overlay");return {prompt:!p.hidden, overHidden:document.getElementById("overPanel").hidden, shown:o.classList.contains("show"), left:document.getElementById("reviveLeft").textContent}})()');
      ok(askShown.prompt && askShown.overHidden && askShown.shown, '有复活币 → 弹出「还能再救一下」', askShown.left);
      const coinsBefore = res.revives;
      await cdp.evaluate('document.getElementById("reviveBtn").click()');
      await sleep(50);
      const afterRevive = await state();
      const overlayHidden = await cdp.evaluate('!document.getElementById("overlay").classList.contains("show")');
      ok(afterRevive.phase === 'play' && !afterRevive.over && afterRevive.revives === coinsBefore - 1 && overlayHidden, '点「复活」→ 用掉一枚，接着玩', JSON.stringify(afterRevive));
      // 一直用到没币，再遇到 ask 就放弃
      for (let i = 0; i < 6; i++) {
        const r2 = await autoPlay(300);
        if (r2.phase === 'done') break;
        await cdp.evaluate('document.getElementById("giveUpBtn").click()');
        await sleep(50);
        break;
      }
    }
    await sleep(300);
    const over = await cdp.evaluate('(function(){return {phase:window.__GAME__.engine.state.phase, shown:document.getElementById("overlay").classList.contains("show"), overShown:!document.getElementById("overPanel").hidden, result:document.getElementById("resultLine").textContent, final:document.getElementById("finalScore").textContent, best:document.getElementById("finalBest").textContent, entries:window.GameBoard.entries().length}})()');
    ok(over.phase === 'done' && over.shown && over.overShown, '结算面板出现', JSON.stringify(over));
    ok(over.entries === 1 && /第|没进/.test(over.result), '成绩自动记进本机榜单', over.result);
    ok(Number(over.final) === (await state()).score && Number(over.final) >= res.score, '结算分数 = 本局分数', over.final + '（第一次越线时 ' + res.score + '）');
    await cdp.shot('desktop-over');

    // 结束后空格不该重开
    await key('Space', ' '); await keyUp('Space', ' ');
    await sleep(50);
    ok((await state()).over === true, '结束后按空格不会误开新局');

    // 重开
    await cdp.evaluate('document.getElementById("restartBtn").click()');
    await sleep(300);
    const re = await state();
    ok(re.balls === 0 && re.phase === 'play' && re.score === 0 && re.best === Number(over.final), '「再来一局」→ 清空棋盘，最高分保留', JSON.stringify(re));
    ok(await cdp.evaluate('!document.getElementById("overlay").classList.contains("show")'), '遮罩收起');

    // 排行榜弹窗
    await cdp.evaluate('window.__GAME__.drop();document.getElementById("boardBtn").focus();document.getElementById("boardBtn").click()');
    await sleep(300);
    const board = await cdp.evaluate('(function(){return {shown:document.getElementById("boardModal").classList.contains("show"), rows:document.querySelectorAll("#boardList .board-row").length, mine:document.querySelectorAll("#boardList .is-mine").length, text:document.getElementById("boardList").textContent}})()');
    ok(board.shown && board.rows === 1 && /默认用户/.test(board.text), '排行榜弹窗打开并列出成绩', JSON.stringify(board));
    const boardFrozen = await motion();
    await sleep(100);
    await advance(0.5);
    ok(boardFrozen.paused && JSON.stringify(await motion()) === JSON.stringify(boardFrozen), '打开排行榜时暂停真实物理和投放冷却');
    await cdp.evaluate('document.getElementById("boardRefresh").focus()');
    for (const [code, k] of [['ArrowLeft', 'ArrowLeft'], ['Space', ' '], ['KeyR', 'r']]) {
      await key(code, k); await keyUp(code, k);
    }
    ok(JSON.stringify(await motion()) === JSON.stringify(boardFrozen), '焦点在弹窗按钮时，方向键、空格和 R 不操作棋盘');
    await cdp.evaluate('document.getElementById("boardRefresh").focus()');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Tab', key: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Tab', key: 'Tab', windowsVirtualKeyCode: 9 });
    ok(await cdp.evaluate('document.activeElement.id === "boardClose"'), 'Tab 从弹窗最后一个按钮回到第一个按钮');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Tab', key: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Tab', key: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    ok(await cdp.evaluate('document.activeElement.id === "boardRefresh"'), 'Shift+Tab 从弹窗第一个按钮回到最后一个按钮');
    await cdp.shot('desktop-board');
    // 改昵称（故意塞 HTML）→ 再记一条 → 看渲染
    const nn = await cdp.evaluate(['(function(){window.GameBoard.setName("<img src=x onerror=alert(1)>阿光");document.getElementById("nickInput").value=window.GameBoard.name;window.GameBoard.submit(99);document.getElementById("boardRefresh").click();return window.GameBoard.name})()'].join(''));
    ok(nn.length === 12, '昵称限长 12 字', nn);
    const inj = await cdp.evaluate('(function(){return {imgs:document.querySelectorAll("#boardList img").length, txt:document.getElementById("boardList").textContent.indexOf("<img")>=0, rows:document.querySelectorAll("#boardList .board-row").length, mine:document.querySelectorAll("#boardList .is-mine").length}})()');
    ok(inj.imgs === 0 && inj.txt && inj.rows === 2 && inj.mine === 1, '昵称当纯文本显示，不会变成 HTML', JSON.stringify(inj));
    await escape();
    await sleep(300);
    ok(await cdp.evaluate('!document.getElementById("boardModal").classList.contains("show")'), 'Esc 关闭排行榜');
    ok(await cdp.evaluate('!window.__GAME__.paused && document.activeElement.id === "boardBtn" && !document.querySelector(".app").inert && document.getElementById("boardModal").inert'), '关闭排行榜恢复游戏，焦点回到打开按钮');

    await cdp.evaluate('document.getElementById("pauseBtn").click();document.getElementById("boardBtn").focus();document.getElementById("boardBtn").click()');
    await escape();
    ok(await cdp.evaluate('window.__GAME__.paused && !document.getElementById("pausePanel").hidden && document.getElementById("pauseBtn").getAttribute("aria-pressed")==="true" && document.activeElement.id==="boardBtn"'), '手动暂停后查看排行榜，关闭仍保留原暂停状态和焦点');
    await cdp.evaluate('document.getElementById("resumeBtn").click()');

    group('存储写入失败');
    const temporary = await cdp.evaluate(`(function(){
      var original = Storage.prototype.setItem;
      try {
        Storage.prototype.setItem=function(){throw new DOMException('Storage disabled','QuotaExceededError')};
        document.getElementById('boardBtn').click();
        var input=document.getElementById('nickInput');input.value='临时玩家';input.dispatchEvent(new Event('change',{bubbles:true}));
        var nameOk=GameBoard.name==='临时玩家' && GameBoard.nameSaved===false;
        document.getElementById('boardClose').click();
        var G=window.__GAME__;G.engine.state.score=12345;G.engine.state.revives=0;G.engine._gameOver();G.tick();
        var result=document.getElementById('resultLine').textContent;
        document.getElementById('boardBtn2').click();
        return {nameOk:nameOk,saved:GameBoard.saved,statusShown:!document.getElementById('storageStatus').hidden,
          result:result,record:GameBoard.top(1)[0],input:document.getElementById('nickInput').value};
      } finally {Storage.prototype.setItem=original;}
    })()`);
    ok(temporary.nameOk && temporary.input === '临时玩家' && temporary.record.name === '临时玩家', '昵称写盘失败后仍在本页面有效，并用于结算记录');
    ok(temporary.saved === false && temporary.statusShown && /未能保存/.test(temporary.result), '成绩写盘失败时，结算与排行榜均显示临时保存提示', temporary.result);
    await escape();

    /* ======================= 手机 ======================= */
    group('手机 390×844（dpr 3，触摸）');
    await viewport(390, 844, 3, true);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await navigate();
    await sleep(300);

    L = await layout();
    ok(L.appOverX <= 0 && L.docSW <= L.vw, '没有横向溢出', 'app 溢出 ' + L.appOverX + 'px，文档宽 ' + L.docSW + ' / 视口 ' + L.vw);
    ok(L.docSH <= L.vh + 1, '整页不出滚动条', '文档高 ' + L.docSH + ' / 视口 ' + L.vh);
    ok(L.panel.b <= L.stage.t && L.stage.r <= L.vw && L.stage.b <= L.vh, '信息条在上、棋盘在下，都在视口内', '面板底 ' + L.panel.b + '，棋盘 ' + JSON.stringify(L.stage));
    ok(L.panel.h <= 112 && L.panel.t < L.panel.b && L.panel.b <= L.stage.t, '信息条只有两行（≤112px）', L.panel.h + 'px');
    ok(L.stage.w >= 330, '棋盘够宽（小屏别缩成一条）', L.stage.w + 'px');
    const cv = await cdp.evaluate('(function(){var c=document.getElementById("game");return {w:c.width,h:c.height,dpr:window.devicePixelRatio}})()');
    ok(Math.abs(cv.w / L.stage.w - 2) < 0.05, '画布按 2× 渲染（dpr 封顶 2）', 'dpr=' + cv.dpr + '，画布 ' + cv.w + 'px / 棋盘 ' + L.stage.w + 'px');
    await cdp.shot('mobile-idle');

    // 触摸：按下不投，松手才投
    const tp = await canvasPoint(0.62, 0.5);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tp.x, y: tp.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: tp.x - 40, y: tp.y }] });
    await sleep(40);
    const during = await state();
    const rectL = await cdp.evaluate('(function(){var r=document.getElementById("game").getBoundingClientRect();return {l:r.left,w:r.width}})()');
    const expectX = (tp.x - 40 - rectL.l) * (420 / rectL.w);
    ok(during.balls === 0 && Math.abs(during.aimX - expectX) < 4, '按住拖动：只瞄准不投放，准星跟着手指走', 'aimX=' + during.aimX + '，期望 ' + expectX.toFixed(0));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(60);
    const after = await state();
    ok(after.balls === 1, '松手 → 投放');

    // PointerEvent 明确标记主触点；第二指释放与系统取消均不得投放。
    const multitouch = await cdp.evaluate(`(function(){
      var G=window.__GAME__;G.reset();
      var cv=document.getElementById('game'),r=cv.getBoundingClientRect();
      window.__touchTest=function(type,id,primary,fraction){cv.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:id,pointerType:'touch',isPrimary:primary,
        button:0,buttons:type==='pointerdown'?1:0,clientX:r.left+r.width*fraction,clientY:r.top+r.height*.5}));};
      __touchTest('pointerdown',101,true,.3);
      var aim=G.engine.state.aimX;
      __touchTest('pointerdown',202,false,.8);__touchTest('pointermove',202,false,.9);__touchTest('pointerup',202,false,.9);
      return {drops:G.engine.state.drops,aim:G.engine.state.aimX,originalAim:aim};
    })()`);
    ok(multitouch.drops === 0 && multitouch.aim === multitouch.originalAim, '第二指移动和松开不抢主指瞄准，也不提前投放');
    await cdp.evaluate('__touchTest("pointerup",101,true,.3)');
    ok((await state()).drops === 1, '多指操作后，仅主指松开投放一次');
    await advance(0.4);
    await cdp.evaluate('__touchTest("pointerdown",303,true,.5);__touchTest("pointercancel",303,true,.5);__touchTest("pointerup",303,true,.5);delete window.__touchTest');
    ok((await state()).drops === 1, 'pointercancel 取消瞄准，随后松手不会投放');

    await autoPlay(20);
    await advance(0.9);
    await cdp.shot('mobile-play');
    const mp = await state();
    ok(mp.balls >= 8 && !mp.over, '手机视口下游戏正常进行', JSON.stringify(mp));
    await cdp.evaluate('document.getElementById("boardBtn").focus();document.getElementById("boardBtn").click()');
    await sleep(200);
    await cdp.shot('mobile-board');
    await escape();

    // 320 宽的窄屏
    await viewport(320, 568, 2, true);
    await sleep(300);
    L = await layout();
    ok(L.appOverX <= 0 && L.docSW <= L.vw && L.docSH <= L.vh + 1, '320×568 也不溢出、不出滚动条', '文档 ' + L.docSW + '×' + L.docSH + '，棋盘 ' + L.stage.w + '×' + L.stage.h);
    ok(L.stage.w >= 230, '窄屏下棋盘仍可玩', L.stage.w + 'px');
    await cdp.shot('mobile-320');

    // 横屏手机
    await viewport(844, 390, 3, true);
    await sleep(300);
    L = await layout();
    ok(L.appOverX <= 0 && L.docSW <= L.vw && L.docSH <= L.vh + 1, '横屏 844×390 不出滚动条', '文档 ' + L.docSW + '×' + L.docSH + '，棋盘 ' + L.stage.w + '×' + L.stage.h);
    ok(L.stage.w >= 200 && L.stage.h >= 330 && L.panel.l >= L.stage.r && L.panel.t >= 0 && L.panel.b <= L.vh, '横屏：自动切回左右布局，面板在棋盘右侧', '面板 ' + JSON.stringify(L.panel));
    ok(Math.abs(L.stage.w / L.stage.h - 0.6) < 0.01, '横屏下棋盘比例不变', L.stage.w + '×' + L.stage.h);
    await cdp.shot('mobile-landscape');

    // 平板竖屏 768×1024
    await viewport(768, 1024, 2, true);
    await sleep(300);
    L = await layout();
    ok(L.appOverX <= 0 && L.docSW <= L.vw && L.docSH <= L.vh + 1 && L.stage.w <= 520 && L.stage.b <= L.vh, '平板竖屏 768×1024：居中、不出滚动条', '棋盘 ' + L.stage.w + '×' + L.stage.h);
    await cdp.shot('tablet-portrait');

    // 大桌面 1920×1080
    await viewport(1920, 1080, 1, false);
    await sleep(300);
    L = await layout();
    ok(L.appOverX <= 0 && L.docSW <= L.vw && L.docSH <= L.vh + 1 && L.stage.h <= 781, '大桌面 1920×1080：居中、不出滚动条、棋盘不过大', '棋盘 ' + L.stage.w + '×' + L.stage.h);
    ok(L.panelOverY <= 1, '大桌面面板内容没有向下溢出', L.panelOverY + 'px');
    await cdp.shot('desktop-1080');

    group('贴图容错');
    const spriteSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'ui', 'sprites.js'), 'utf8');
    const fallback = await cdp.evaluate(`(async function(){
      var frame=document.createElement('iframe');frame.hidden=true;document.body.appendChild(frame);
      try {
        var win=frame.contentWindow;
        win.FruitData={FRUITS:FruitData.FRUITS.map(function(f,i){return Object.assign({},f,{sprite:i===0?'assets/characters/__missing_test__.webp':f.sprite})})};
        win.eval(${JSON.stringify(spriteSource)});
        var states=await win.FruitSprites.ready;
        win.FruitSprites.ensure(1,1);
        var c=win.document.createElement('canvas');c.width=c.height=80;
        var ctx=c.getContext('2d');win.FruitSprites.draw(ctx,0,40,40,25);
        var pixels=ctx.getImageData(0,0,80,80).data,visible=false;
        for(var i=3;i<pixels.length;i+=4)if(pixels[i]>0){visible=true;break;}
        return {failed:states[0].failed,loaded:states[0].loaded,others:states.slice(1).every(function(s){return s.loaded&&!s.failed}),visible:visible};
      } finally {frame.remove();}
    })()`);
    ok(fallback.failed && !fallback.loaded && fallback.others && fallback.visible, '单张图片缺失会显示可见占位，其余10张仍正常加载且 ready 正常完成');

    /* ======================= 错误汇总 ======================= */
    group('运行时错误');
    ok(errors.length === 0, '全程没有未捕获的 JS 异常', errors.join(' | ').slice(0, 600));
    ok(consoleErrors.length === 0, '全程没有 console.error', consoleErrors.join(' | ').slice(0, 600));

  } catch (err) {
    fail++;
    failures.push('脚本中断：' + err.message);
    console.error('\n脚本中断：', err.stack || err);
  } finally {
    try { cdp && cdp.send('Browser.close'); } catch (e) { /* 忽略 */ }
    try { browser.kill(); } catch (e) { /* 忽略 */ }
    await sleep(400);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { console.error('清理 profile 失败：', e.message); }
    if (KEEP_SHOTS) console.log('截图留在：' + OUT);
    else { try { fs.rmSync(OUT, { recursive: true, force: true }); } catch (e) { console.error('清理截图目录失败：', e.message); } }
  }

  console.log('\n' + '='.repeat(44));
  console.log(pass + ' 通过 / ' + fail + ' 失败');
  if (failures.length) console.log('失败项：\n  - ' + failures.join('\n  - '));
  process.exit(fail ? 1 : 0);
})();
