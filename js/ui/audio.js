/* ============================================================
 *  音效：WebAudio 振荡器实时合成，没有音频文件
 *  浏览器要求用户先有交互才允许出声，所以第一次 pointerdown / keydown 时调 ensure()
 * ============================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;

  const KEY = 'suika.clone.mute';
  let ac = null, master = null;
  let muted = false;
  try { muted = localStorage.getItem(KEY) === '1'; } catch (e) { /* 隐私模式下读写会抛，忽略 */ }

  function ensure() {
    if (ac) { if (ac.state === 'suspended') ac.resume(); return ac; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ac = new AC();
      master = ac.createGain();
      master.gain.value = 0.5;
      master.connect(ac.destination);
    } catch (e) { ac = null; }
    return ac;
  }

  function ready() { return !muted && ensure(); }

  /* 一个音符：振荡器 + 快起慢落 */
  function tone(freq, delay, dur, type, vol, slideTo) {
    const t = ac.currentTime + delay;
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + dur + 0.03);
  }

  /* 一阵噪声：清场用的「砰」 */
  function noise(delay, dur, vol, freq) {
    const t = ac.currentTime + delay;
    const len = Math.max(1, Math.floor(ac.sampleRate * dur));
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) * (1 - i / len);
    const src = ac.createBufferSource(); src.buffer = buf;
    const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 0.6;
    const g = ac.createGain(); g.gain.value = vol;
    src.connect(f); f.connect(g); g.connect(master);
    src.start(t);
  }

  window.GameAudio = {
    get muted() { return muted; },
    toggle: function () {
      muted = !muted;
      try { localStorage.setItem(KEY, muted ? '1' : '0'); } catch (e) { /* 忽略 */ }
      return muted;
    },
    ensure: ensure,

    drop: function () { if (!ready()) return; tone(320, 0, 0.07, 'triangle', 0.16, 190); },

    hit: function (speed, tier) {
      if (!ready()) return;
      tone(120 + tier * 16, 0, 0.07, 'triangle', Math.min(0.2, speed / 7000), 70);
    },

    /* 合成：音高随等级升高，越合越大越亮 */
    merge: function (tier) {
      if (!ready()) return;
      const base = 294 * Math.pow(2, tier / 12);
      tone(base, 0, 0.13, 'sine', 0.26);
      tone(base * 1.5, 0.055, 0.17, 'sine', 0.2);
      tone(base * 2, 0.11, 0.2, 'triangle', 0.1);
    },

    blast: function () {
      if (!ready()) return;
      noise(0, 0.35, 0.5, 700);
      tone(160, 0, 0.4, 'sawtooth', 0.16, 50);
      tone(523, 0.05, 0.3, 'sine', 0.22);
      tone(784, 0.13, 0.32, 'sine', 0.2);
      tone(1046, 0.21, 0.45, 'sine', 0.2);
    },

    coin: function () {
      if (!ready()) return;
      tone(1046, 0, 0.09, 'square', 0.08);
      tone(1568, 0.08, 0.2, 'square', 0.08);
    },

    revive: function () {
      if (!ready()) return;
      const notes = [392, 523, 659, 784, 1046];
      for (let i = 0; i < notes.length; i++) tone(notes[i], i * 0.07, 0.22, 'triangle', 0.18);
    },

    over: function () {
      if (!ready()) return;
      tone(392, 0, 0.22, 'triangle', 0.2);
      tone(330, 0.16, 0.22, 'triangle', 0.2);
      tone(262, 0.32, 0.42, 'triangle', 0.2);
    }
  };
})();
