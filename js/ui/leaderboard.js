/* ============================================================
 *  排行榜（只存本机，localStorage）
 *
 *  原版用的是第三方免费 KV 服务 + 客户端直连，凭据写在页面里等于公开，
 *  分数谁都能伪造。复刻版不接任何线上服务：默认只记在本机浏览器里。
 *
 *  保存失败时仍可在当前页面记分，同时把保存结果交给界面提示。
 * ============================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;

  const KEY = 'suika.clone.board.v1';
  const NAME_KEY = 'suika.clone.name';
  const MAX = 50;                     // 最多留 50 条
  const DEFAULT_NAME = '默认用户';
  let saved = true, nameSaved = true;

  /* ---- 存储层 ---- */
  const store = {
    load: function () {
      try {
        const v = JSON.parse(localStorage.getItem(KEY) || '[]');
        if (Array.isArray(v)) return v;
      } catch (e) { /* 禁用存储或损坏的数据，都不妨碍继续玩 */ }
      saved = false;
      return [];
    },
    save: function (list) {
      try { localStorage.setItem(KEY, JSON.stringify(list)); return true; } catch (e) { return false; }
    }
  };

  /* ---- 数据清洗：localStorage 里的东西也可能是手改过的 ---- */
  function scoreValue(raw) {
    if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 1 && n <= Number.MAX_SAFE_INTEGER ? Math.floor(n) : null;
  }
  function sanitize(e) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
    const score = scoreValue(e.score);
    if (score === null) return null;
    const time = typeof e.t === 'number' ? e.t : Number(e.t);
    return {
      name: cleanName(e && e.name) || DEFAULT_NAME,
      score: score,
      t: Number.isFinite(time) && time >= 0 && time <= Number.MAX_SAFE_INTEGER ? Math.floor(time) : 0
    };
  }
  function byScore(a, b) { return b.score - a.score || a.t - b.t; }
  function cleanName(raw) {
    if (typeof raw !== 'string' && typeof raw !== 'number') return '';
    return Array.from(String(raw).replace(/[\u0000-\u001f\u007f]/g, '').trim()).slice(0, 12).join('');
  }
  function getName() {
    try { return cleanName(localStorage.getItem(NAME_KEY) || ''); }
    catch (e) { nameSaved = false; return ''; }
  }
  function copy(e) { return { name: e.name, score: e.score, t: e.t }; }

  let entries = store.load().map(sanitize).filter(function (e) { return e !== null; }).sort(byScore).slice(0, MAX);
  let currentName = getName();

  window.GameBoard = {
    DEFAULT_NAME: DEFAULT_NAME,
    MAX: MAX,

    get name() { return currentName || DEFAULT_NAME; },
    get saved() { return saved; },
    get nameSaved() { return nameSaved; },

    setName: function (raw) {
      const n = cleanName(raw);
      currentName = n;
      try { localStorage.setItem(NAME_KEY, n); nameSaved = true; } catch (e) { nameSaved = false; }
      return n || DEFAULT_NAME;
    },

    /* 原始列表的拷贝（按分数从高到低） */
    entries: function () { return entries.map(copy); },

    top: function (n) { return entries.slice(0, n || 20).map(copy); },

    /* rank 从 1 开始，未保留时为 0。saved=false 时成绩仅留在本页面内存中。 */
    submit: function (score) {
      const value = scoreValue(score);
      if (value === null) return { rank: 0, total: entries.length, kept: false, accepted: false, saved: saved, record: null };
      const rec = { name: currentName || DEFAULT_NAME, score: value, t: Date.now() };
      entries.push(rec);
      entries.sort(byScore);
      const kept = entries.indexOf(rec) < MAX;
      entries = entries.slice(0, MAX);
      if (kept) saved = store.save(entries);
      return { rank: entries.indexOf(rec) + 1, total: entries.length, kept: kept, accepted: true, saved: saved, record: copy(rec) };
    },

    clear: function () {
      entries = [];
      saved = store.save(entries);
      return saved;
    }
  };
})();
