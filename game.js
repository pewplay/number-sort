/* Number Sort — PewPlay original. Sliding tiles, boards 3x3..13x13,
   constructive solver for hints/robot, patterns per home row.
   HUD: mode top-left, Home/Moves big top-centre, red fullscreen
   top-right (also in menu), cream/teal tile-workshop look. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var MODES = {
    gentle:   { label: 'Gentle',   hints: Infinity, peek: true,  ghost: true,  mult: 1 },
    classic:  { label: 'Classic',  hints: 10,       peek: true,  ghost: false, mult: 1 },
    marathon: { label: 'Marathon', hints: 3,        peek: false, ghost: false, mult: 1.5 }
  };
  var ROW_HUES = [6, 32, 48, 130, 174, 205, 238, 268, 300, 330, 16, 96, 196];
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem('number-sort:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('number-sort:' + k, JSON.stringify(v)); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem('number-sort:' + k); } catch (e) {} }
  };
  var mode = store.get('mode', 'classic'); if (!MODES[mode]) mode = 'classic';
  var size = store.get('size', 4); if (!(size >= 3 && size <= 13)) size = 4;
  var unlocked = !!store.get('unlocked', false);
  var muted = !!store.get('muted', false);
  if (size > 8 && !unlocked) size = 8;

  var n = size, board = [], moves = 0, hintsLeft = Infinity, assisted = false;
  var playing = false, paused = false, finished = false, robotTimer = null;
  var elapsed = 0, startedAt = 0, timerOn = false, tickTimer = null;
  var undoStack = [], solutionCache = null, tileEls = {}, peekOn = false;
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- audio (code only) ---------- */
  var AC = null;
  function beep(freq, dur, type, vol, delay) {
    if (muted) return;
    try {
      AC = AC || new (window.AudioContext || window.webkitAudioContext)();
      if (AC.state === 'suspended') AC.resume();
      var t = AC.currentTime + (delay || 0);
      var o = AC.createOscillator(), g = AC.createGain();
      o.type = type || 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(vol || 0.08, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(AC.destination); o.start(t); o.stop(t + dur + 0.02);
    } catch (e) {}
  }
  function sndSlide(home) { beep(320 + home * 4, 0.07, 'triangle', 0.05); }
  function sndBad() { beep(150, 0.12, 'square', 0.04); }
  function sndWin() { [523, 659, 784, 1047].forEach(function (f, i) { beep(f, 0.22, 'triangle', 0.09, i * 0.11); }); }

  /* ---------- board logic ---------- */
  function solvedBoard(nn) { var b = []; for (var i = 1; i < nn * nn; i++) b.push(i); b.push(0); return b; }
  function isSolved(b) { for (var i = 0; i < b.length - 1; i++) if (b[i] !== i + 1) return false; return b[b.length - 1] === 0; }
  function homeCount(b) { var c = 0; for (var i = 0; i < b.length - 1; i++) if (b[i] === i + 1) c++; return c; }
  function mulberry(seed) { return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; var t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function scramble(nn, rng) {
    var b = solvedBoard(nn), blank = nn * nn - 1, prev = -1;
    var steps = nn * nn * 10;
    for (var s = 0; s < steps; s++) {
      var opts = neighbours(blank, nn).filter(function (p) { return p !== prev; });
      var p = opts[Math.floor(rng() * opts.length)];
      b[blank] = b[p]; b[p] = 0; prev = blank; blank = p;
    }
    if (isSolved(b) || homeCount(b) > (nn * nn - 1) * 0.45) return scramble(nn, rng);
    return b;
  }
  function neighbours(p, nn) {
    var r = Math.floor(p / nn), c = p % nn, out = [];
    if (r > 0) out.push(p - nn);
    if (r < nn - 1) out.push(p + nn);
    if (c > 0) out.push(p - 1);
    if (c < nn - 1) out.push(p + 1);
    return out;
  }

  /* ---------- constructive solver ----------
     Places tiles row by row (last two of a row as a pair, then the last
     two rows column by column, final 2x3 by BFS). Each placement is an
     A* over (tile positions..., blank) with frozen cells blocked; other
     tiles are indistinguishable, so every abstract move is a real slide.
     Returns tile positions to slide, in order. */
  function astar(nn, frozen, tiles, goals) {
    var k = goals.length;
    function h(s) { var d = 0; for (var i = 0; i < k; i++) d += Math.abs(Math.floor(s[i] / nn) - Math.floor(goals[i] / nn)) + Math.abs(s[i] % nn - goals[i] % nn); return d; }
    function key(s) { var x = 0; for (var i = 0; i < s.length; i++) x = x * 169 + s[i]; return x; }
    if (h(tiles) === 0) return [];
    var heap = [[h(tiles), 0, tiles]], came = new Map(), gScore = new Map();
    came.set(key(tiles), null); gScore.set(key(tiles), 0);
    function push(item) { heap.push(item); var i = heap.length - 1; while (i > 0) { var par = (i - 1) >> 1; if (heap[par][0] <= heap[i][0]) break; var t = heap[par]; heap[par] = heap[i]; heap[i] = t; i = par; } }
    function pop() { var top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; var i = 0; for (;;) { var l = 2 * i + 1, r = l + 1, m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; var t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m; } } return top; }
    while (heap.length) {
      var cur = pop(), gc = cur[1], s = cur[2];
      if (gc !== gScore.get(key(s))) continue;
      if (h(s) === 0) {
        var movesOut = [], node = s;
        while (came.get(key(node))) { var rec = came.get(key(node)); movesOut.push(rec[1]); node = rec[0]; }
        return movesOut.reverse();
      }
      var blank = s[s.length - 1], nbs = neighbours(blank, nn);
      for (var j = 0; j < nbs.length; j++) {
        var nb = nbs[j]; if (frozen[nb]) continue;
        var ns = s.slice();
        for (var i = 0; i < k; i++) if (ns[i] === nb) ns[i] = blank;
        ns[ns.length - 1] = nb;
        var ng = gc + 1, nk = key(ns);
        if (ng < (gScore.has(nk) ? gScore.get(nk) : Infinity)) {
          gScore.set(nk, ng); came.set(nk, [s, nb]); push([ng + h(ns), ng, ns]);
        }
      }
    }
    return null;
  }
  function solveBoard(start, nn) {
    var b = start.slice(), out = [], frozen = new Array(nn * nn).fill(false);
    function apply(tilePos) {
      var blank = b.indexOf(0);
      b[blank] = b[tilePos]; b[tilePos] = 0; out.push(tilePos);
    }
    function place(values, goals) {
      var tiles = values.map(function (v) { return b.indexOf(v); });
      tiles.push(b.indexOf(0));
      var ms = astar(nn, frozen, tiles, goals);
      if (!ms) return false;
      ms.forEach(apply);
      goals.forEach(function (g) { frozen[g] = true; });
      return true;
    }
    var r, c;
    for (r = 0; r < nn - 2; r++) {
      for (c = 0; c < nn - 2; c++) if (!place([r * nn + c + 1], [r * nn + c])) return null;
      if (!place([r * nn + nn - 1, r * nn + nn], [r * nn + nn - 2, r * nn + nn - 1])) return null;
    }
    for (c = 0; c < nn - 3; c++) {
      if (!place([(nn - 2) * nn + c + 1, (nn - 1) * nn + c + 1], [(nn - 2) * nn + c, (nn - 1) * nn + c])) return null;
    }
    // final 2x3 block, full BFS
    var cells = [];
    for (c = nn - 3; c < nn; c++) cells.push((nn - 2) * nn + c);
    for (c = nn - 3; c < nn; c++) cells.push((nn - 1) * nn + c);
    var startKey = cells.map(function (i) { return b[i]; }).join(',');
    var goalVals = [];
    for (c = nn - 3; c < nn; c++) goalVals.push((nn - 2) * nn + c + 1);
    for (c = nn - 3; c < nn - 1; c++) goalVals.push((nn - 1) * nn + c + 1);
    goalVals.push(0);
    var goalKey = goalVals.join(',');
    var idx = {}; cells.forEach(function (cell, i) { idx[cell] = i; });
    var queue = [cells.map(function (i) { return b[i]; })], seen = new Map();
    seen.set(startKey, null);
    while (queue.length) {
      var s = queue.shift(), sk = s.join(',');
      if (sk === goalKey) break;
      var blankCell = cells[s.indexOf(0)];
      neighbours(blankCell, nn).forEach(function (nb) {
        if (!(nb in idx)) return;
        var ns = s.slice(), i = s.indexOf(0), j = idx[nb];
        ns[i] = ns[j]; ns[j] = 0;
        var nk = ns.join(',');
        if (!seen.has(nk)) { seen.set(nk, [sk, nb]); queue.push(ns); }
      });
    }
    if (!seen.has(goalKey)) return null;
    var tail = [], nodeKey = goalKey;
    while (seen.get(nodeKey)) { var rec = seen.get(nodeKey); tail.push(rec[1]); nodeKey = rec[0]; }
    tail.reverse().forEach(apply);
    return isSolved(b) ? out : null;
  }

  /* ---------- rendering ---------- */
  var boardEl = $('board');
  function tileColor(v) {
    var row = Math.floor((v - 1) / n);
    return 'hsl(' + ROW_HUES[row % ROW_HUES.length] + ' 72% 52%)';
  }
  function buildBoard() {
    boardEl.innerHTML = ''; tileEls = {};
    boardEl.style.setProperty('--n', n);
    var cell = 100 / n;
    for (var i = 0; i < n * n; i++) {
      var d = document.createElement('div');
      d.className = 'cell';
      d.style.width = cell + '%'; d.style.height = cell + '%';
      d.style.left = (i % n) * cell + '%'; d.style.top = Math.floor(i / n) * cell + '%';
      d.textContent = (MODES[mode].ghost || peekOn) && i < n * n - 1 ? String(i + 1) : '';
      boardEl.appendChild(d);
    }
    for (var v = 1; v < n * n; v++) {
      var t = document.createElement('button');
      t.type = 'button';
      t.className = 'tile p' + (Math.floor((v - 1) / n) % 6);
      t.style.width = 'calc(' + cell + '% - 4px)';
      t.style.height = 'calc(' + cell + '% - 4px)';
      t.style.backgroundColor = tileColor(v);
      t.innerHTML = '<span>' + v + '</span><span class="tick" aria-hidden="true">✓</span>';
      t.dataset.value = v;
      (function (val) { t.addEventListener('click', function () { onTileTap(val); }); })(v);
      tileEls[v] = t;
      boardEl.appendChild(t);
    }
    render();
  }
  function render() {
    var cell = 100 / n;
    for (var i = 0; i < board.length; i++) {
      var v = board[i]; if (!v) continue;
      var el = tileEls[v]; if (!el) continue;
      el.style.transform = 'translate(calc(' + (i % n) * 100 + '% + 2px), calc(' + Math.floor(i / n) * 100 + '% + 2px))';
      el.classList.toggle('home', v === i + 1);
      el.setAttribute('aria-label', 'Tile ' + v + (v === i + 1 ? ', home' : ''));
    }
    var home = homeCount(board), pct = Math.round(home / (n * n - 1) * 100);
    $('hud-mode-name').textContent = MODES[mode].label + ' · ' + n + '×' + n;
    $('stat-moves').textContent = moves;
    $('stat-home').textContent = pct + '%';
    $('stat-hints').textContent = hintsLeft === Infinity ? '∞' : hintsLeft;
    $('btn-undo').disabled = !undoStack.length || !!robotTimer;
    $('btn-hint').disabled = hintsLeft <= 0 || !!robotTimer || finished;
    $('btn-robot').textContent = robotTimer ? '■ Stop robot' : 'Robot';
    $('btn-peek').disabled = !MODES[mode].peek;
  }
  function fmtTime(sec) {
    sec = Math.floor(sec);
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  function log(msg) { $('log').textContent = msg; }
  var bannerTimer = null;
  function banner(msg) {
    var b = $('banner'); b.textContent = msg; b.classList.remove('hidden');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () { b.classList.add('hidden'); }, 1600);
  }

  /* ---------- timer ---------- */
  function nowSec() { return elapsed + (timerOn && !paused ? (Date.now() - startedAt) / 1000 : 0); }
  function startTimer() {
    if (timerOn) return;
    timerOn = true; startedAt = Date.now();
    tickTimer = setInterval(function () { $('stat-time').textContent = '◷ ' + fmtTime(nowSec()); }, 250);
  }
  function freezeTimer() { elapsed = nowSec(); timerOn = false; clearInterval(tickTimer); $('stat-time').textContent = '◷ ' + fmtTime(elapsed); }

  /* ---------- moves ---------- */
  function saveGame() {
    if (!playing || finished) return;
    store.set('save', { n: n, mode: mode, board: board, moves: moves, elapsed: Math.round(nowSec()), hintsLeft: hintsLeft === Infinity ? -1 : hintsLeft, assisted: assisted });
    refreshContinue();
  }
  function doSlide(tilePos, opts) {
    opts = opts || {};
    var blank = board.indexOf(0);
    if (Math.abs(Math.floor(tilePos / n) - Math.floor(blank / n)) + Math.abs(tilePos % n - blank % n) !== 1) return false;
    var v = board[tilePos];
    board[blank] = v; board[tilePos] = 0;
    if (!opts.undoing) moves++;
    solutionCache = null;
    render();
    if (!opts.silent) sndSlide(Math.round(homeCount(board) / (n * n - 1) * 100));
    return true;
  }
  function afterMove() {
    render(); saveGame();
    if (isSolved(board)) onSolved();
  }
  function onTileTap(v) {
    if (!playing || paused || finished || robotTimer) return;
    var pos = board.indexOf(v), blank = board.indexOf(0);
    var pr = Math.floor(pos / n), pc = pos % n, br = Math.floor(blank / n), bc = blank % n;
    if (pr !== br && pc !== bc) { sndBad(); log('Tile ' + v + ' is not in the gap\u2019s row or column.'); return; }
    startTimer();
    var seg = [];
    if (pr === br) {
      var step = pc < bc ? 1 : -1;
      for (var c = bc - step; ; c -= step) { seg.push(board[pr * n + c]); if (c === pc) break; }
    } else {
      var step2 = pr < br ? 1 : -1;
      for (var r = br - step2; ; r -= step2) { seg.push(board[r * n + pc]); if (r === pr) break; }
    }
    seg.forEach(function (val) { doSlide(board.indexOf(val)); });
    undoStack.push(seg);
    log('Slid ' + seg.join(', ') + '. ' + homeCount(board) + ' of ' + (n * n - 1) + ' home.');
    afterMove();
  }
  function slideDir(dr, dc) {
    // slide the tile at blank+(dr,dc) into the gap (it moves -dr,-dc)
    if (!playing || paused || finished || robotTimer) return;
    var blank = board.indexOf(0), r = Math.floor(blank / n) + dr, c = blank % n + dc;
    if (r < 0 || r >= n || c < 0 || c >= n) { sndBad(); return; }
    startTimer();
    var v = board[r * n + c];
    doSlide(r * n + c);
    undoStack.push([v]);
    log('Slid ' + v + '. ' + homeCount(board) + ' of ' + (n * n - 1) + ' home.');
    afterMove();
  }
  function undo() {
    if (!playing || paused || finished || robotTimer || !undoStack.length) return;
    var seg = undoStack.pop();
    seg.slice().reverse().forEach(function (v) { doSlide(board.indexOf(v), { undoing: true }); });
    moves = Math.max(0, moves - seg.length);
    log('Undid ' + seg.join(', ') + '.');
    afterMove();
  }
  function getSolution() {
    if (!solutionCache) solutionCache = solveBoard(board, n);
    return solutionCache;
  }
  function hint() {
    if (!playing || paused || finished || robotTimer || hintsLeft <= 0) return;
    var sol = getSolution();
    if (!sol || !sol.length) { log('Already sorted!'); return; }
    if (hintsLeft !== Infinity) hintsLeft--;
    assisted = true;
    startTimer();
    var pos = sol[0], v = board[pos];
    var el = tileEls[v];
    if (el && !reduced) { el.classList.add('hintflash'); setTimeout(function () { el.classList.remove('hintflash'); }, 450); }
    doSlide(pos);
    undoStack.push([v]);
    log('Hint: slid ' + v + ' (' + sol.length + ' solver moves from here). Board is assisted.');
    afterMove();
  }
  function robot() {
    if (robotTimer) { stopRobot(); log('Robot stopped.'); render(); return; }
    if (!playing || paused || finished) return;
    var sol = getSolution();
    if (!sol || !sol.length) { log('Already sorted!'); return; }
    assisted = true;
    startTimer();
    log('Robot solving in ' + sol.length + ' moves…');
    var i = 0, perTick = Math.max(1, Math.ceil(sol.length / 240));
    robotTimer = setInterval(function () {
      for (var k = 0; k < perTick && i < sol.length; k++, i++) {
        doSlide(sol[i], { silent: k > 0 });
        solutionCache = sol.slice(i + 1);
      }
      render();
      if (i >= sol.length) { stopRobot(); afterMove(); }
    }, reduced ? 30 : 70);
    render();
  }
  function stopRobot() { if (robotTimer) { clearInterval(robotTimer); robotTimer = null; } }

  /* ---------- game flow ---------- */
  function bestKey() { return 'best:' + mode + ':' + n; }
  function startGame(nn, md, saved) {
    stopRobot();
    n = nn; mode = md; size = nn;
    store.set('mode', mode); store.set('size', size);
    if (saved) {
      board = saved.board.slice(); moves = saved.moves; elapsed = saved.elapsed || 0;
      hintsLeft = saved.hintsLeft < 0 ? Infinity : saved.hintsLeft;
      assisted = !!saved.assisted;
    } else {
      board = scramble(n, Math.random);
      moves = 0; elapsed = 0;
      hintsLeft = MODES[mode].hints;
      assisted = false;
    }
    undoStack = []; solutionCache = null; peekOn = false;
    playing = true; paused = false; finished = false; timerOn = false;
    $('start').classList.add('hidden');
    $('overlay').classList.add('hidden');
    $('btn-pause').classList.remove('hidden');
    $('play').classList.remove('hidden');
    $('stat-time').textContent = '◷ ' + fmtTime(elapsed);
    buildBoard();
    log(n + '×' + n + ' ' + MODES[mode].label + ': slide the tiles into order, gap last.' + (assisted ? ' (assisted)' : ''));
    saveGame();
  }
  function onSolved() {
    finished = true; freezeTimer(); stopRobot();
    store.del('save'); refreshContinue();
    sndWin();
    var secs = Math.round(elapsed);
    var points = Math.round((n * n * 100 + Math.max(0, 600 - secs) + Math.max(0, 300 - moves)) * MODES[mode].mult);
    var best = store.get(bestKey(), null), newBest = false, justUnlocked = false;
    if (!assisted && (!best || secs < best.time || (secs === best.time && moves < best.moves))) {
      best = { time: secs, moves: moves }; store.set(bestKey(), best); newBest = true;
    }
    if (!assisted && n >= 8 && !unlocked) { unlocked = true; store.set('unlocked', true); justUnlocked = true; }
    banner('Sorted! 🎉');
    showPanel({
      eyebrow: n + '×' + n + ' · ' + MODES[mode].label + (assisted ? ' · assisted' : ''),
      name: assisted ? 'Sorted with help' : 'Perfectly sorted!',
      text: (justUnlocked ? 'You solved 8×8 yourself — boards 9×9 to 13×13 are now unlocked! ' : '') +
        (assisted ? 'Hints or the robot helped, so this one does not set a best time or unlock boards.' :
          newBest ? 'New best time for this board!' : 'Clean solve, no help used.'),
      stats: [['Time', fmtTime(secs)], ['Moves', moves], ['Points', points],
              ['Best (' + MODES[mode].label + ' ' + n + '×' + n + ')', best ? fmtTime(best.time) + ' · ' + best.moves + ' moves' : '—']],
      main: 'Sort again'
    });
    buildSizes(); refreshRecord();
  }
  function showPanel(o) {
    $('ov-title').textContent = o.eyebrow;
    $('ov-name').textContent = o.name;
    $('ov-text').textContent = o.text;
    $('ov-main').textContent = o.main;
    $('ov-stats').innerHTML = o.stats.map(function (s) { return '<dt>' + s[0] + '</dt><dd>' + s[1] + '</dd>'; }).join('');
    $('overlay').classList.remove('hidden');
    $('ov-main').focus();
  }
  function pauseGame() {
    if (!playing || finished || paused) return;
    paused = true; freezeTimer(); stopRobot(); render();
    showPanel({
      eyebrow: n + '×' + n + ' · ' + MODES[mode].label, name: 'Paused',
      text: 'The clock is stopped. ' + homeCount(board) + ' of ' + (n * n - 1) + ' tiles are home.',
      stats: [['Time', fmtTime(elapsed)], ['Moves', moves], ['Home', Math.round(homeCount(board) / (n * n - 1) * 100) + '%']],
      main: 'Keep sorting'
    });
  }
  function resumeGame() {
    $('overlay').classList.add('hidden');
    if (paused) { paused = false; if (moves > 0) startTimer(); }
  }
  function toStart() {
    stopRobot(); freezeTimer();
    playing = false; paused = false;
    saveGameResume();
    $('overlay').classList.add('hidden');
    $('play').classList.add('hidden');
    $('btn-pause').classList.add('hidden');
    $('start').classList.remove('hidden');
    buildSizes(); refreshRecord(); refreshContinue();
  }
  function saveGameResume() {
    if (!finished && board.length) {
      store.set('save', { n: n, mode: mode, board: board, moves: moves, elapsed: Math.round(nowSec()), hintsLeft: hintsLeft === Infinity ? -1 : hintsLeft, assisted: assisted });
    }
  }

  /* ---------- start screen ---------- */
  function buildSizes() {
    var wrap = $('sizes'); wrap.innerHTML = '';
    for (var s = 3; s <= 13; s++) {
      (function (ss) {
        var b = document.createElement('button');
        b.type = 'button';
        var locked = ss > 8 && !unlocked;
        b.textContent = ss + '×' + ss + (locked ? ' 🔒' : '');
        b.disabled = locked;
        b.setAttribute('aria-pressed', ss === size ? 'true' : 'false');
        b.setAttribute('aria-label', ss + ' by ' + ss + ' board' + (locked ? ', locked: solve 8 by 8 yourself to unlock' : ''));
        b.addEventListener('click', function () { size = ss; store.set('size', size); buildSizes(); refreshRecord(); });
        wrap.appendChild(b);
      })(s);
    }
    document.querySelectorAll('[data-mode]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.mode === mode ? 'true' : 'false');
    });
  }
  function refreshRecord() {
    var best = store.get('best:' + mode + ':' + size, null);
    $('record').textContent = (best
      ? 'Best ' + MODES[mode].label + ' ' + size + '×' + size + ': ' + fmtTime(best.time) + ' in ' + best.moves + ' moves. '
      : 'No clean ' + MODES[mode].label + ' ' + size + '×' + size + ' solve yet. ') +
      (unlocked ? 'Boards up to 13×13 unlocked.' : 'Solve 8×8 yourself to unlock 9×9–13×13.');
  }
  function refreshContinue() {
    var sv = store.get('save', null), btn = $('btn-continue');
    if (sv && sv.board && !isSolved(sv.board)) {
      btn.classList.remove('hidden');
      btn.textContent = 'Continue ' + sv.n + '×' + sv.n + ' ' + MODES[sv.mode].label + ' · ' + sv.moves + ' moves';
    } else btn.classList.add('hidden');
  }

  /* ---------- wiring ---------- */
  document.querySelectorAll('[data-mode]').forEach(function (b) {
    b.addEventListener('click', function () { mode = b.dataset.mode; store.set('mode', mode); buildSizes(); refreshRecord(); });
  });
  $('btn-play').addEventListener('click', function () { startGame(size, mode); });
  $('btn-continue').addEventListener('click', function () {
    var sv = store.get('save', null);
    if (sv) startGame(sv.n, sv.mode, sv);
  });
  $('btn-pause').addEventListener('click', pauseGame);
  $('btn-undo').addEventListener('click', undo);
  $('btn-hint').addEventListener('click', hint);
  $('btn-robot').addEventListener('click', robot);
  $('btn-new').addEventListener('click', function () { if (playing && !robotTimer) startGame(n, mode); });
  $('btn-peek').addEventListener('click', function () {
    if (!MODES[mode].peek) return;
    peekOn = !peekOn;
    buildBoard();
    log(peekOn ? 'Peek: faint numbers show where each tile belongs.' : 'Peek off.');
  });
  function setSound() {
    $('btn-sound').setAttribute('aria-pressed', muted ? 'false' : 'true');
    $('btn-sound').setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
    $('btn-sound').querySelector('.wave').style.opacity = muted ? '0.25' : '1';
  }
  $('btn-sound').addEventListener('click', function () { muted = !muted; store.set('muted', muted); setSound(); if (!muted) sndSlide(50); });
  $('ov-main').addEventListener('click', function () {
    if (paused) resumeGame();
    else startGame(n, mode);
  });
  $('ov-menu').addEventListener('click', toStart);

  var touchStart = null;
  boardEl.addEventListener('pointerdown', function (e) { touchStart = { x: e.clientX, y: e.clientY }; });
  boardEl.addEventListener('pointerup', function (e) {
    if (!touchStart) return;
    var dx = e.clientX - touchStart.x, dy = e.clientY - touchStart.y;
    touchStart = null;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 28) return; // tap handled by tile click
    // swipe direction = direction tiles slide; tile comes from opposite side of gap
    if (Math.abs(dx) > Math.abs(dy)) slideDir(0, dx > 0 ? -1 : 1);
    else slideDir(dy > 0 ? -1 : 1, 0);
  });

  document.addEventListener('keydown', function (e) {
    var k = e.key;
    if (k === 'Escape' && fsElement()) return; // Esc esce dal fullscreen, niente pausa
    if (k === 'Escape' || k === 'p' || k === 'P') {
      if (playing && !finished) { paused ? resumeGame() : pauseGame(); e.preventDefault(); }
      return;
    }
    if (k === 'm' || k === 'M') { muted = !muted; store.set('muted', muted); setSound(); return; }
    if (!playing || paused || finished) return;
    var dirs = { ArrowLeft: [0, 1], a: [0, 1], A: [0, 1], ArrowRight: [0, -1], d: [0, -1], D: [0, -1],
                 ArrowUp: [1, 0], w: [1, 0], W: [1, 0], ArrowDown: [-1, 0], s: [-1, 0], S: [-1, 0] };
    if (dirs[k]) { slideDir(dirs[k][0], dirs[k][1]); e.preventDefault(); }
    else if (k === 'u' || k === 'U') undo();
    else if (k === 'h' || k === 'H') hint();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && playing && !finished && !paused) pauseGame();
  });

  // ── fullscreen: pulsante rosso dentro il gioco, anche in menu ──
  // Safari iPhone non ha il fullscreen degli elementi: pulsante nascosto.
  // Se la richiesta viene rifiutata (iframe senza allowfullscreen) si nasconde.
  var btnFs = $('btn-fullscreen');
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function () {
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });

  buildSizes(); refreshRecord(); refreshContinue(); setSound();

  /* hooks for screenshots/tests */
  window.NumberSort = {
    arrange: function (kind) {
      var conf = { gentle: [5, 'gentle', 11], classic: [6, 'classic', 7], marathon: [8, 'marathon', 23] }[kind || 'classic'];
      startGame(conf[0], conf[1]);
      board = scramble(n, mulberry(conf[2]));
      moves = 42; elapsed = 95; undoStack = []; solutionCache = null;
      $('stat-time').textContent = '◷ ' + fmtTime(elapsed);
      buildBoard(); render();
      log(homeCount(board) + ' of ' + (n * n - 1) + ' tiles home. Patterns match home rows.');
      return board.slice();
    },
    start: startGame,
    state: function () {
      return { n: n, mode: mode, board: board.slice(), moves: moves, hintsLeft: hintsLeft, assisted: assisted,
               playing: playing, paused: paused, finished: finished, home: homeCount(board), unlocked: unlocked };
    },
    setBoard: function (b, nn, md) {
      startGame(nn || n, md || mode);
      board = b.slice(); moves = 0; elapsed = 0; assisted = false;
      hintsLeft = MODES[mode].hints; undoStack = []; solutionCache = null;
      buildBoard(); render();
    },
    solveMoves: function () { var s = getSolution(); return s ? s.length : -1; },
    solveBoard: solveBoard,
    tap: onTileTap,
    hint: hint,
    robot: robot,
    undo: undo
  };
})();
