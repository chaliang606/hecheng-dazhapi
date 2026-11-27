/* 本机榜单回归测试：node tests/leaderboard.test.js（无需浏览器或第三方依赖） */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const KEY = 'suika.clone.board.v1';
const NAME_KEY = 'suika.clone.name';
const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'ui', 'leaderboard.js'), 'utf8');

function boot(initial, mode) {
  const data = Object.assign({}, initial);
  const state = { readFails: false, writeFails: false, writes: 0 };
  Object.assign(state, mode);
  const storage = {
    getItem(key) { if (state.readFails) throw new Error('Storage blocked'); return data[key] || null; },
    setItem(key, value) { state.writes++; if (state.writeFails) throw new Error('Quota exceeded'); data[key] = String(value); }
  };
  const sandbox = { window: {}, localStorage: storage };
  vm.runInNewContext(source, sandbox, { filename: 'leaderboard.js' });
  return { board: sandbox.window.GameBoard, data, state };
}

// VM 创建的对象原型不同；以 JSON 拷贝只用于比较公开数据。
function plain(value) { return JSON.parse(JSON.stringify(value)); }

test('正常记分按高分排序，同分保留较早记录，重新载入仍在', () => {
  const { board, data } = boot({ [KEY]: JSON.stringify([
    { name: '先到', score: 100, t: 1 }, { name: '高分', score: 200, t: 2 }
  ]) });
  board.setName('后来');
  const result = board.submit(100);
  assert.equal(result.rank, 3);
  assert.equal(result.accepted, true);
  assert.equal(result.saved, true);
  assert.deepEqual(plain(board.top()).map((e) => e.name), ['高分', '先到', '后来']);
  assert.deepEqual(plain(boot(data).board.entries()), plain(board.entries()));
});

test('无效、非有限、负数及超出安全范围的成绩不能污染排行榜', () => {
  const { board, state } = boot();
  for (const score of [NaN, Infinity, -Infinity, 'Infinity', 'abc', '', ' ', null, undefined, true, {}, [], Symbol('score'), 0, -4, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    const result = board.submit(score);
    assert.equal(result.accepted, false, String(score));
    assert.equal(result.kept, false);
    assert.equal(result.rank, 0);
    assert.equal(result.record, null);
  }
  assert.equal(board.entries().length, 0);
  assert.equal(state.writes, 0);
  assert.equal(board.submit(' 12.9 ').record.score, 12);
});

test('损坏的 JSON 和非数组存档不会阻止新成绩保存', () => {
  for (const stored of ['{broken', '{}', 'null', '123']) {
    const { board, data } = boot({ [KEY]: stored });
    assert.equal(board.entries().length, 0);
    assert.equal(board.saved, false);
    assert.equal(board.submit(42).saved, true);
    assert.equal(JSON.parse(data[KEY])[0].score, 42);
  }
});

test('损坏记录被剔除，合法旧记录被清洗，非法时间不破坏排名', () => {
  const stored = [null, [], false, 'text', {}, { score: -1 }, { score: 'Infinity' }, { score: 1e30 },
    { name: ' 旧\u0000名 ', score: '19.7', t: 'bad' },
    { name: '', score: 9, t: -1 }, { name: '正常', score: 100, t: 8 }];
  const { board } = boot({ [KEY]: JSON.stringify(stored) });
  assert.deepEqual(plain(board.entries()), [
    { name: '正常', score: 100, t: 8 },
    { name: '旧名', score: 19, t: 0 },
    { name: board.DEFAULT_NAME, score: 9, t: 0 }
  ]);
});

test('榜单仅保留前 50 条，未入榜的提交不会反复写盘', () => {
  const records = Array.from({ length: 70 }, (_, i) => ({ name: String(i), score: 1000 - i, t: i }));
  const { board, state } = boot({ [KEY]: JSON.stringify(records) });
  assert.equal(board.entries().length, 50);
  const dropped = board.submit(1);
  assert.equal(dropped.accepted, true);
  assert.equal(dropped.kept, false);
  assert.equal(dropped.rank, 0);
  assert.equal(state.writes, 0);
  const added = board.submit(2000);
  assert.equal(added.rank, 1);
  assert.equal(added.total, 50);
  assert.equal(state.writes, 1);
});

test('entries、top 和 submit 返回的记录不能篡改内部榜单', () => {
  const { board } = boot();
  board.setName('本人');
  const submitted = board.submit(50);
  submitted.record.score = Infinity;
  submitted.record.name = '篡改';
  const entries = board.entries();
  entries[0].score = -10;
  entries.push({ score: 100000 });
  const top = board.top();
  top[0].name = '改名';
  assert.equal(board.entries().length, 1);
  assert.equal(board.entries()[0].score, 50);
  assert.equal(board.entries()[0].name, '本人');
});

test('存储被禁用时，昵称和成绩仍在当前页面有效并报告未保存', () => {
  const { board } = boot({}, { readFails: true, writeFails: true });
  assert.equal(board.saved, false);
  assert.equal(board.nameSaved, false);
  assert.equal(board.setName('临时玩家'), '临时玩家');
  assert.equal(board.name, '临时玩家');
  const result = board.submit(321);
  assert.equal(result.kept, true);
  assert.equal(result.saved, false);
  assert.equal(board.top()[0].name, '临时玩家');
  assert.equal(board.top()[0].score, 321);
});

test('已有昵称在写盘失败后仍可在内存改名，恢复写盘后正常持久化', () => {
  const { board, state, data } = boot({ [NAME_KEY]: '旧昵称' }, { writeFails: true });
  board.setName('新昵称');
  assert.equal(board.name, '新昵称');
  assert.equal(board.nameSaved, false);
  assert.equal(data[NAME_KEY], '旧昵称');
  assert.equal(board.submit(77).saved, false);
  state.writeFails = false;
  board.setName('新昵称');
  assert.equal(board.nameSaved, true);
  assert.equal(board.submit(88).saved, true);
  assert.equal(board.saved, true);
  const reloaded = boot(data).board;
  assert.equal(reloaded.name, '新昵称');
  assert.deepEqual(plain(reloaded.top()).map((e) => e.score), [88, 77]);
});

test('清空返回实际保存结果，写入失败仍清除本页面榜单', () => {
  const { board, state, data } = boot();
  board.submit(99);
  state.writeFails = true;
  assert.equal(board.clear(), false);
  assert.equal(board.saved, false);
  assert.equal(board.entries().length, 0);
  assert.equal(boot(data).board.entries().length, 1);
  state.writeFails = false;
  assert.equal(board.clear(), true);
  assert.equal(board.saved, true);
  assert.deepEqual(JSON.parse(data[KEY]), []);
});

test('昵称剔除控制字符、限制 12 个字符，截断时不拆开表情', () => {
  const { board } = boot();
  assert.equal(board.setName('  玩\n家\u007f  '), '玩家');
  assert.equal(board.setName('🍉'.repeat(13)), '🍉'.repeat(12));
  assert.equal(board.name, '🍉'.repeat(12));
  assert.equal(board.setName(' \t '), board.DEFAULT_NAME);
  assert.equal(board.submit(1).record.name, board.DEFAULT_NAME);
});
