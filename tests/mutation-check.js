/* 变异验证：确认自检「真的会咬人」。
 *   把几处关键逻辑逐个改坏（在临时副本里改，不碰源码），每一次自检都必须变红。
 *   哪一次改坏了测试还是绿的，说明那条测试是摆设。
 *
 *   node tests/mutation-check.js
 * 退出码：每个变异都被测试抓到 = 0，有漏网的 = 1 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const src = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'suika-mut-'));

/* [说明, 文件, 原文, 改成, 变红的那条测试里应该包含的字] */
const MUTATIONS = [
  ['撞墙弹性归零', 'physics.js', 'wallRestitution: 0.42,', 'wallRestitution: 0,', '回弹高度'],
  ['球与球弹性归零', 'physics.js', 'restitution: 0.36,', 'restitution: 0,', '球与球的回弹'],
  ['永不休眠', 'physics.js', 'sleepTime: 0.6,', 'sleepTime: 1e9,', '全部睡着'],
  ['睡着后叫不醒', 'physics.js', 'if (best > c.wakeDepth || approach > c.wakeSpeed)', 'if (false)', '叫醒'],
  ['叫醒阈值低于死结的残留穿透（一睡就被挤醒）', 'physics.js', 'wakeDepth: 2, wakeSpeed: 60,', 'wakeDepth: 0.35, wakeSpeed: 60,', '死循环'],
  ['在动的也算静止（会把滚动中的水果冻住）', 'physics.js', 'if (d < c.sleepTravel) {', 'if (true) {', '不会被冻在半路'],
  ['合成后不叫醒邻居', 'engine.js', "    if (merged) {\n      w.wakeAll();", '    if (merged) {\n      // w.wakeAll();', '悬空睡着的角色'],
  ['新水果不摆进棋盘（会被地面弹射）', 'physics.js', '    this.placeInside(b);\n    if (this._stepping)', '    if (this._stepping)', '弹射'],
  ['判负时间改成 3 秒', 'engine.js', 'overLimit: 1.5,', 'overLimit: 3,', '用时约 1.5 秒'],
  ['复活币不发', 'engine.js', 'while (st.score >= (st.reviveGiven + 1) * step) {', 'while (false) {', '发一枚复活币'],
  ['投放松开冷却', 'engine.js', 'return !st.over && st.ready && st.freeze <= 0;', 'return !st.over && st.freeze <= 0;', '冷却期内不能再投'],
  ['回到线下方不倒扣计时', 'engine.js', "b.overTime = Math.max(0, b.overTime - dt * 2);           // 回到线下 → 倒扣", '// 回到线下不倒扣', '倒扣过的不会白攒'],
  ['判负不看速度（飞过也算）', 'engine.js', 'if (b.vx * b.vx + b.vy * b.vy < r2) {', 'if (true) {', '高速飞过'],
  ['没落地也算判负', 'engine.js', '        else continue;', '', '还没落地的水果不参与判负']
];

let missed = 0;
try {
  for (const [name, file, from, to, expectWord] of MUTATIONS) {
    fs.rmSync(path.join(tmp, 'js'), { recursive: true, force: true });
    fs.mkdirSync(path.join(tmp, 'js', 'core'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'tests'), { recursive: true });
    for (const f of fs.readdirSync(path.join(src, 'js', 'core'))) {
      fs.copyFileSync(path.join(src, 'js', 'core', f), path.join(tmp, 'js', 'core', f));
    }
    fs.copyFileSync(path.join(__dirname, 'run.js'), path.join(tmp, 'tests', 'run.js'));

    const target = path.join(tmp, 'js', 'core', file);
    const text = fs.readFileSync(target, 'utf8');
    if (text.split(from).length !== 2) {
      console.error('✗ 变异「' + name + '」的锚点没找到或出现多次：' + from);
      missed++;
      continue;
    }
    fs.writeFileSync(target, text.replace(from, to));

    const r = spawnSync(process.execPath, [path.join(tmp, 'tests', 'run.js')], { encoding: 'utf8' });
    const out = (r.stdout || '') + (r.stderr || '');
    const failed = r.status === 1;
    const rightTest = out.split('\n').some((l) => l.indexOf('✗') >= 0 && l.indexOf(expectWord) >= 0);
    if (failed && rightTest) console.log('  ✓ ' + name + ' → 测试变红（' + expectWord + '）');
    else {
      missed++;
      console.log('  ✗ ' + name + ' → ' + (failed ? '有测试失败，但不是预期的那条' : '测试全绿，没人发现'));
      if (!failed) console.log(out.split('\n').filter((l) => l.indexOf('✗') >= 0).join('\n'));
    }
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('\n' + (MUTATIONS.length - missed) + ' / ' + MUTATIONS.length + ' 个变异被抓住');
process.exit(missed ? 1 : 0);
