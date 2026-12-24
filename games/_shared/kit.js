/*!
 * GameKit — tiny dependency-free micro-engine shared by the original
 * Code Maths Arcade HTML5 games.
 *
 * MIT License — Copyright (c) 2026 Code Maths Arcade contributors
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED
 * "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.
 *
 * No external assets, no network calls, no dependencies. Built to run on
 * low-end Chromebooks, tablets and phones.
 */
(function (global) {
  'use strict';

  var GK = {};
  var document = global.document;
  if (!document) return;

  // ---------------------------------------------------------------- storage
  var PREFIX = 'cmgames.';
  function readStore(key, fallback) {
    try {
      var raw = global.localStorage.getItem(PREFIX + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  }
  function writeStore(key, value) {
    try { global.localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch (e) {}
  }
  GK.load = readStore;
  GK.save = writeStore;
  GK.best = function (id) { return Number(readStore('best.' + id, 0)) || 0; };
  /**
   * Record a best score. mode 'high' keeps the highest score, 'low' keeps the
   * lowest positive score (golf, reaction time). Returns the stored best.
   */
  GK.recordBest = function (id, score, mode) {
    score = Number(score);
    if (!isFinite(score)) return GK.best(id);
    var current = GK.best(id);
    if (mode === 'low') {
      if (current <= 0 || score < current) { writeStore('best.' + id, score); return score; }
      return current;
    }
    if (mode === 'none') return current;
    if (score > current) { writeStore('best.' + id, score); return score; }
    return current;
  };

  // ---------------------------------------------------------------- helpers
  GK.rand = function (a, b) {
    if (b === undefined) { b = a; a = 0; }
    return a + Math.random() * (b - a);
  };
  GK.randInt = function (a, b) { return Math.floor(GK.rand(a, b + 1)); };
  GK.pick = function (arr) { return arr[Math.floor(Math.random() * arr.length)]; };
  GK.clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  GK.lerp = function (a, b, t) { return a + (b - a) * t; };
  GK.dist = function (ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); };
  GK.hit = function (a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  };
  GK.rr = function (ctx, x, y, w, h, r) {
    r = Math.min(r == null ? 8 : r, Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };
  GK.text = function (ctx, str, x, y, size, color, align, weight, baseline) {
    ctx.font = (weight || 700) + ' ' + size + 'px -apple-system, "Segoe UI", Inter, Roboto, sans-serif';
    ctx.fillStyle = color || '#eaf4ff';
    ctx.textAlign = align || 'left';
    ctx.textBaseline = baseline || 'alphabetic';
    ctx.fillText(String(str), x, y);
  };
  GK.circleHit = function (ax, ay, ar, bx, by, br) {
    return (ax - bx) * (ax - bx) + (ay - by) * (ay - by) <= (ar + br) * (ar + br);
  };

  // ------------------------------------------------------------------ audio
  var audioCtx = null;
  GK.isMuted = function () { return !!readStore('muted', false); };
  GK.setMuted = function (muted) { writeStore('muted', !!muted); };
  GK.sfx = function (freq, dur, type, vol, slideTo) {
    if (GK.isMuted()) return;
    try {
      var AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var t = audioCtx.currentTime;
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      dur = dur || 0.09;
      osc.type = type || 'square';
      osc.frequency.setValueAtTime(freq || 440, t);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
      var v = vol == null ? 0.045 : vol;
      gain.gain.setValueAtTime(v, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    } catch (e) {}
  };

  // -------------------------------------------------------------------- css
  var CSS = [
    'html,body.gk-body{margin:0;height:100%;background:#030817;overflow:hidden;overscroll-behavior:none}',
    'body.gk-body{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","Inter","Segoe UI",Roboto,sans-serif;color:#eaf4ff;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent}',
    '.gk-stage{position:fixed;inset:0;overflow:hidden;background:radial-gradient(ellipse at 50% 0%,#0d2342 0%,#040b18 55%,#02060f 100%);touch-action:none}',
    '.gk-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;outline:none}',
    '.gk-top{position:absolute;left:0;right:0;top:0;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;pointer-events:none;z-index:5}',
    '.gk-title{font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#bfdbfe;background:rgba(8,20,40,.62);border:1px solid rgba(96,165,250,.28);padding:6px 12px;border-radius:999px;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:46vw}',
    '.gk-hud{display:flex;align-items:center;gap:6px}',
    '.gk-score{font-size:13px;font-weight:800;color:#eaf4ff;background:rgba(8,20,40,.62);border:1px solid rgba(96,165,250,.28);padding:6px 12px;border-radius:999px;font-variant-numeric:tabular-nums;white-space:nowrap;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}',
    '.gk-icon{pointer-events:auto;width:36px;height:36px;border-radius:50%;border:1px solid rgba(96,165,250,.32);background:rgba(12,28,54,.72);color:#dbeafe;font-size:14px;line-height:1;display:grid;place-items:center;cursor:pointer;padding:0;touch-action:manipulation;text-decoration:none}',
    '.gk-icon:hover{background:rgba(30,64,115,.85);border-color:rgba(125,211,252,.65)}',
    '.gk-icon:focus-visible,.gk-btn:focus-visible{outline:2px solid #7dd3fc;outline-offset:2px}',
    '.gk-overlay{position:absolute;inset:0;z-index:8;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(2,8,20,.58);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)}',
    '.gk-overlay.hidden{display:none}',
    '.gk-card{width:min(420px,100%);max-height:100%;overflow:auto;text-align:center;padding:26px 24px;border-radius:26px;border:1px solid rgba(96,165,250,.32);background:linear-gradient(150deg,rgba(16,36,68,.96),rgba(6,16,36,.96));box-shadow:0 24px 70px rgba(0,0,0,.55),inset 0 1px 0 rgba(191,219,254,.16)}',
    '.gk-kicker{font-size:10px;font-weight:800;letter-spacing:.18em;text-transform:uppercase;color:#7dd3fc}',
    '.gk-h1{margin:8px 0 8px;font-size:clamp(24px,6vw,34px);line-height:1.08;letter-spacing:-.03em;font-weight:850;color:#f3f9ff}',
    '.gk-p{margin:0 auto 14px;font-size:13px;line-height:1.5;color:#b9cde6;max-width:330px}',
    '.gk-hints{display:grid;gap:5px;margin:0 auto 16px;max-width:320px;text-align:left}',
    '.gk-hint{font-size:11.5px;color:#9fb8d6;background:rgba(8,20,40,.55);border:1px solid rgba(96,165,250,.18);border-radius:10px;padding:7px 10px}',
    '.gk-hint b{color:#dbeafe;font-weight:750}',
    '.gk-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:46px;padding:12px 26px;border-radius:999px;border:1px solid rgba(125,211,252,.6);background:linear-gradient(145deg,#2563eb,#1d4ed8);color:#fff;font-size:15px;font-weight:800;letter-spacing:.01em;cursor:pointer;box-shadow:0 10px 30px rgba(37,99,235,.4);touch-action:manipulation;width:100%;max-width:260px}',
    '.gk-btn:hover{filter:brightness(1.12)}',
    '.gk-btn:active{transform:scale(.97)}',
    '.gk-btn-ghost{background:rgba(255,255,255,.06);border-color:rgba(150,200,255,.3);box-shadow:none;color:#eaf4ff}',
    '.gk-btn-ghost:hover{background:rgba(255,255,255,.13);filter:none}',
    '.gk-card .gk-btn + .gk-btn,.gk-card .gk-btn + a.gk-btn{margin-top:8px}',
    '.gk-result{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:7px 12px;margin:5px auto;max-width:260px;border-radius:10px;background:rgba(8,20,40,.5);border:1px solid rgba(96,165,250,.16);font-size:12px;color:#9fb8d6}',
    '.gk-result strong{color:#f3f9ff;font-size:15px;font-variant-numeric:tabular-nums}',
    '.gk-best{margin-top:12px;font-size:11px;color:#7f9ab8}',
    '.gk-touch{position:absolute;inset:0;z-index:6;pointer-events:none;display:none}',
    '@media (hover:none),(pointer:coarse){.gk-stage[data-touch="dpad"] .gk-touch{display:block}}',
    '.gk-pad{position:absolute;left:14px;bottom:16px;width:150px;height:150px;pointer-events:auto}',
    '.gk-pad button,.gk-act{position:absolute;display:grid;place-items:center;border-radius:16px;border:1px solid rgba(96,165,250,.4);background:rgba(12,28,54,.66);color:#dbeafe;font-size:20px;font-weight:800;line-height:1;touch-action:none;padding:0;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)}',
    '.gk-pad button:active,.gk-act:active{background:rgba(37,99,235,.7)}',
    '.gk-pad [data-key="up"]{left:50px;top:0;width:50px;height:50px}',
    '.gk-pad [data-key="left"]{left:0;top:50px;width:50px;height:50px}',
    '.gk-pad [data-key="right"]{left:100px;top:50px;width:50px;height:50px}',
    '.gk-pad [data-key="down"]{left:50px;top:100px;width:50px;height:50px}',
    '.gk-act{position:absolute;right:20px;bottom:34px;width:74px;height:74px;border-radius:50%;pointer-events:auto;font-size:12px;letter-spacing:.06em}',
    '@media (prefers-reduced-motion:reduce){.gk-overlay{animation:none}}',
    '@media (max-height:520px){.gk-card{padding:16px 18px}.gk-h1{font-size:22px;margin:4px 0}.gk-p{margin-bottom:8px}.gk-hints{display:none}.gk-btn{min-height:40px;padding:8px 20px}}'
  ].join('\n');

  function injectCSS() {
    if (document.getElementById('gk-style')) return;
    var style = document.createElement('style');
    style.id = 'gk-style';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  // ------------------------------------------------------------------- game
  /**
   * Create a game.
   * opts: {
   *   id, title, width, height, hint, hints:[], accent,
   *   touch: 'dpad' | 'drag' | 'tap' | 'none',
   *   scoreMode: 'high' | 'low' | 'none',
   *   scoreLabel: 'Score: ',
   *   reset(game), update(dt, game), draw(ctx, game),
   *   onDown(x,y,game), onMove(x,y,game), onUp(x,y,game), onKey(key,down,game),
   *   onOver(msg, game)
   * }
   */
  GK.game = function (opts) {
    opts = opts || {};
    injectCSS();
    var W = opts.width || 800;
    var H = opts.height || 600;
    var id = opts.id || (location.pathname.split('/').filter(Boolean).filter(function (s) { return s !== 'index.html'; }).pop() || 'game');

    if (!document.body.classList.contains('gk-body')) document.body.classList.add('gk-body');

    var stage = document.createElement('div');
    stage.className = 'gk-stage';
    stage.dataset.touch = opts.touch || 'tap';
    stage.innerHTML =
      '<canvas class="gk-canvas" tabindex="0" aria-label="' + escapeAttr(opts.title || 'Game') + '"></canvas>' +
      '<div class="gk-top">' +
        '<span class="gk-title">' + escapeHtml(opts.title || '') + '</span>' +
        '<div class="gk-hud">' +
          '<span class="gk-score"></span>' +
          '<a class="gk-icon gk-home" href="../../index.html" aria-label="Back to games hub" title="Back to hub"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11 12 4l8 7"/><path d="M6 10v10h12V10"/></svg></a>' +
          '<button type="button" class="gk-icon" data-act="mute" aria-label="Toggle sound">' + (GK.isMuted() ? '🔇' : '🔊') + '</button>' +
          '<button type="button" class="gk-icon" data-act="pause" aria-label="Pause">⏸</button>' +
        '</div>' +
      '</div>' +
      '<div class="gk-overlay" data-screen="ready"><div class="gk-card">' +
        '<div class="gk-kicker">Code Maths Arcade</div>' +
        '<h1 class="gk-h1">' + escapeHtml(opts.title || '') + '</h1>' +
        '<p class="gk-p" data-ready-hint></p>' +
        '<div class="gk-hints" data-ready-hints></div>' +
        '<button type="button" class="gk-btn" data-act="start">▶ Play</button>' +
        '<div class="gk-best" data-ready-best></div>' +
      '</div></div>' +
      '<div class="gk-overlay hidden" data-screen="paused"><div class="gk-card">' +
        '<div class="gk-kicker">Paused</div>' +
        '<h1 class="gk-h1">Take a breath</h1>' +
        '<p class="gk-p">Your game is waiting exactly where you left it.</p>' +
        '<button type="button" class="gk-btn" data-act="resume">▶ Resume</button>' +
        '<button type="button" class="gk-btn gk-btn-ghost" data-act="restart">↻ Restart</button>' +
        '<a class="gk-btn gk-btn-ghost" href="../../index.html">Games hub</a>' +
      '</div></div>' +
      '<div class="gk-overlay hidden" data-screen="end"><div class="gk-card">' +
        '<div class="gk-kicker" data-end-kicker>Game over</div>' +
        '<h1 class="gk-h1" data-end-title>Nice try!</h1>' +
        '<p class="gk-p" data-end-msg></p>' +
        '<div class="gk-result"><span>Score</span><strong data-end-score>0</strong></div>' +
        '<div class="gk-result"><span>Best</span><strong data-end-best>0</strong></div>' +
        '<button type="button" class="gk-btn" data-act="start">↻ Play again</button>' +
        '<a class="gk-btn gk-btn-ghost" href="../../index.html">Games hub</a>' +
      '</div></div>' +
      (opts.touch === 'dpad'
        ? '<div class="gk-touch" aria-hidden="true">' +
            '<div class="gk-pad">' +
              '<button type="button" data-key="up" aria-label="Up">▲</button>' +
              '<button type="button" data-key="left" aria-label="Left">◀</button>' +
              '<button type="button" data-key="right" aria-label="Right">▶</button>' +
              '<button type="button" data-key="down" aria-label="Down">▼</button>' +
            '</div>' +
            '<button type="button" class="gk-act" data-key="action" aria-label="Action">ACTION</button>' +
          '</div>'
        : '');
    document.body.appendChild(stage);

    var canvas = stage.querySelector('.gk-canvas');
    var ctx = canvas.getContext('2d');
    var scoreEl = stage.querySelector('.gk-score');
    var muteBtn = stage.querySelector('[data-act="mute"]');
    var pauseBtn = stage.querySelector('[data-act="pause"]');
    var screens = {
      ready: stage.querySelector('[data-screen="ready"]'),
      paused: stage.querySelector('[data-screen="paused"]'),
      end: stage.querySelector('[data-screen="end"]')
    };

    // Fill overlay copy from options.
    stage.querySelector('[data-ready-hint]').textContent = opts.hint || '';
    var hintsBox = stage.querySelector('[data-ready-hints]');
    (opts.hints || []).forEach(function (h) {
      var div = document.createElement('div');
      div.className = 'gk-hint';
      div.innerHTML = h;
      hintsBox.appendChild(div);
    });
    if (!opts.hint && !(opts.hints || []).length) stage.querySelector('[data-ready-hint]').style.display = 'none';

    var api = {
      id: id,
      state: 'ready',
      score: 0,
      time: 0,
      best: GK.best(id),
      width: W,
      height: H,
      keys: { left: false, right: false, up: false, down: false, action: false },
      pressed: { left: false, right: false, up: false, down: false, action: false },
      pointer: { x: W / 2, y: H / 2, down: false, justDown: false, justUp: false, moved: false },
      accent: opts.accent || '#38bdf8'
    };
    api.sfx = GK.sfx;
    api.load = function (key, fallback) { return readStore(id + '.' + key, fallback); };
    api.save = function (key, value) { writeStore(id + '.' + key, value); };
    api.scoreLabel = opts.scoreLabel || 'Score ';
    if (opts.scoreMode === 'none') api.scoreLabel = opts.scoreLabel || '';

    function refreshScore() {
      scoreEl.textContent = api.scoreLabel + (Math.round(api.score * 100) / 100);
      scoreEl.style.display = (opts.scoreMode === 'none') ? 'none' : '';
    }
    refreshScore();

    function showBest() {
      var bestEl = stage.querySelector('[data-ready-best]');
      if (!bestEl) return;
      var b = GK.best(id);
      if (opts.scoreMode === 'none' || !b) { bestEl.textContent = ''; return; }
      bestEl.textContent = (opts.scoreMode === 'low' ? 'Best: ' : 'Best: ') + b + (opts.bestUnit || '');
    }
    showBest();

    function setScreen(name) {
      Object.keys(screens).forEach(function (key) { screens[key].classList.toggle('hidden', key !== name); });
    }

    // ------------------------------------------------------------ layout
    var scale = 1, offX = 0, offY = 0, dpr = 1, viewW = 1, viewH = 1;
    function resize() {
      var rect = stage.getBoundingClientRect();
      viewW = Math.max(1, rect.width);
      viewH = Math.max(1, rect.height);
      dpr = Math.min(global.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(viewW * dpr));
      canvas.height = Math.max(1, Math.round(viewH * dpr));
      scale = Math.min(viewW / W, viewH / H);
      offX = (viewW - W * scale) / 2;
      offY = (viewH - H * scale) / 2;
    }
    resize();
    global.addEventListener('resize', resize);
    global.addEventListener('orientationchange', resize);

    // ------------------------------------------------------------- input
    var KEYMAP = {
      ArrowLeft: 'left', a: 'left', A: 'left',
      ArrowRight: 'right', d: 'right', D: 'right',
      ArrowUp: 'up', w: 'up', W: 'up',
      ArrowDown: 'down', s: 'down', S: 'down',
      ' ': 'action', Enter: 'action'
    };

    function releaseAllKeys() {
      ['left', 'right', 'up', 'down', 'action'].forEach(function (k) { api.keys[k] = false; });
    }

    function begin() {
      api.score = 0;
      api.time = 0;
      api.state = 'playing';
      releaseAllKeys();
      setScreen(null);
      refreshScore();
      try { if (opts.reset) opts.reset(api); } catch (e) { console.error(e); }
    }

    function finish(message, kicker) {
      if (api.state !== 'playing') return;
      api.state = 'over';
      releaseAllKeys();
      var mode = opts.scoreMode || 'high';
      var best = GK.recordBest(id, api.score, mode);
      api.best = best;
      stage.querySelector('[data-end-kicker]').textContent = kicker || 'Game over';
      stage.querySelector('[data-end-title]').textContent = message || 'Nice run!';
      stage.querySelector('[data-end-msg]').textContent = opts.endHint || '';
      stage.querySelector('[data-end-score]').textContent = Math.round(api.score * 100) / 100 + (opts.scoreUnit || '');
      stage.querySelector('[data-end-best]').textContent = (mode === 'none' ? '—' : best + (opts.scoreUnit || ''));
      setScreen('end');
      try { if (opts.onOver) opts.onOver(message, api); } catch (e) { console.error(e); }
    }

    api.begin = begin;
    api.restart = begin;
    api.over = function (message) { finish(message, opts.endKicker || 'Game over'); };
    api.win = function (message) { finish(message || 'Completed!', 'You win!'); };
    api.pause = function () {
      if (api.state !== 'playing') return;
      api.state = 'paused';
      releaseAllKeys();
      setScreen('paused');
      pauseBtn.textContent = '▶';
      pauseBtn.setAttribute('aria-label', 'Resume');
    };
    api.resume = function () {
      if (api.state !== 'paused') return;
      api.state = 'playing';
      setScreen(null);
      pauseBtn.textContent = '⏸';
      pauseBtn.setAttribute('aria-label', 'Pause');
    };
    api.togglePause = function () {
      if (api.state === 'playing') api.pause();
      else if (api.state === 'paused') api.resume();
    };
    api.setScore = function (n) { api.score = n; refreshScore(); };

    // Stage buttons
    stage.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act]');
      if (!btn) return;
      var act = btn.dataset.act;
      if (act === 'start' || act === 'restart') begin();
      else if (act === 'resume') api.resume();
      else if (act === 'pause') api.togglePause();
      else if (act === 'mute') {
        GK.setMuted(!GK.isMuted());
        muteBtn.textContent = GK.isMuted() ? '🔇' : '🔊';
        if (!GK.isMuted()) GK.sfx(660, 0.07, 'sine', 0.05);
      }
    });

    // Keyboard
    global.addEventListener('keydown', function (e) {
      var key = e.key;
      if (opts.onKey && opts.onKey(key, true, api) === true) { e.preventDefault(); return; }
      var mapped = KEYMAP[key];
      if (mapped) {
        if (api.state === 'playing') {
          e.preventDefault();
          if (!e.repeat) api.pressed[mapped] = true;
          api.keys[mapped] = true;
        } else if (mapped === 'action' && !e.repeat) {
          e.preventDefault();
          if (api.state === 'ready' || api.state === 'over') begin();
          else if (api.state === 'paused') api.resume();
        }
        return;
      }
      if ((key === 'Escape' || key === 'p' || key === 'P') && !e.repeat) {
        if (api.state === 'playing' || api.state === 'paused') { e.preventDefault(); api.togglePause(); }
      } else if ((key === 'm' || key === 'M') && !e.repeat) {
        GK.setMuted(!GK.isMuted());
        muteBtn.textContent = GK.isMuted() ? '🔇' : '🔊';
      }
    });
    global.addEventListener('keyup', function (e) {
      if (opts.onKey) opts.onKey(e.key, false, api);
      var mapped = KEYMAP[e.key];
      if (mapped) api.keys[mapped] = false;
    });
    global.addEventListener('blur', releaseAllKeys);

    // Pointer (mouse / pen / touch on the canvas)
    function mapPointer(e) {
      var rect = canvas.getBoundingClientRect();
      api.pointer.x = (e.clientX - rect.left - offX) / scale;
      api.pointer.y = (e.clientY - rect.top - offY) / scale;
    }
    canvas.addEventListener('pointerdown', function (e) {
      mapPointer(e);
      api.pointer.down = true;
      api.pointer.justDown = true;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      if (opts.onDown) opts.onDown(api.pointer.x, api.pointer.y, api);
      e.preventDefault();
    });
    canvas.addEventListener('pointermove', function (e) {
      mapPointer(e);
      api.pointer.moved = true;
      if (opts.onMove) opts.onMove(api.pointer.x, api.pointer.y, api);
    });
    function pointerUp(e) {
      if (!api.pointer.down) return;
      mapPointer(e);
      api.pointer.down = false;
      api.pointer.justUp = true;
      if (opts.onUp) opts.onUp(api.pointer.x, api.pointer.y, api);
    }
    global.addEventListener('pointerup', pointerUp);
    global.addEventListener('pointercancel', pointerUp);

    // On-screen D-pad for touch devices
    if (opts.touch === 'dpad') {
      stage.querySelectorAll('.gk-touch [data-key]').forEach(function (btn) {
        var k = btn.dataset.key;
        var press = function (e) {
          e.preventDefault();
          if (api.state !== 'playing') return;
          api.keys[k] = true;
          api.pressed[k] = true;
          try { btn.setPointerCapture(e.pointerId); } catch (err) {}
        };
        var release = function () { api.keys[k] = false; };
        btn.addEventListener('pointerdown', press);
        btn.addEventListener('pointerup', release);
        btn.addEventListener('pointercancel', release);
        btn.addEventListener('lostpointercapture', release);
      });
    }

    // Auto-pause when the tab is hidden.
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && api.state === 'playing') api.pause();
    });

    // --------------------------------------------------------------- loop
    var lastTs = 0;
    function draw() {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#02060f';
      ctx.fillRect(0, 0, viewW, viewH);
      ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * offX, dpr * offY);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.clip();
      if (opts.draw) {
        try { opts.draw(ctx, api); } catch (e) { console.error(e); }
      }
      ctx.restore();
    }
    function frame(ts) {
      global.requestAnimationFrame(frame);
      if (!lastTs) lastTs = ts;
      var dt = (ts - lastTs) / 1000;
      lastTs = ts;
      if (dt > 0.05) dt = 0.05;
      if (dt < 0) dt = 0;
      if (api.state === 'playing') {
        api.time += dt;
        if (opts.update) {
          try { opts.update(dt, api); } catch (e) { console.error(e); }
        }
        refreshScore();
      }
      draw();
      api.pressed.left = api.pressed.right = api.pressed.up = api.pressed.down = api.pressed.action = false;
      api.pointer.justDown = false;
      api.pointer.justUp = false;
    }

    try { if (opts.reset) opts.reset(api); } catch (e) { console.error(e); }
    // First draw happens on the next animation frame so game scripts that
    // reference their own `api` binding inside draw() are fully initialised.
    global.requestAnimationFrame(frame);
    return api;
  };

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function escapeAttr(s) { return escapeHtml(s).replace(/`/g, '&#96;'); }

  GK.escapeHtml = escapeHtml;
  global.GameKit = GK;
})(window);
