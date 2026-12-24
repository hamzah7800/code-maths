import { rect as R, circle as C, ellipse as E, path as P, stroke as S, line as L, poly as G, text as T, g as wrap, WHITE, CREAM, INK } from './helpers.mjs';

const gem = (x, y, s, c, light) => [
  G(`${x},${y - s} ${x + s * 0.82},${y - s * 0.15} ${x + s * 0.5},${y + s} ${x - s * 0.5},${y + s} ${x - s * 0.82},${y - s * 0.15}`, c),
  G(`${x},${y - s} ${x + s * 0.82},${y - s * 0.15} ${x + s * 0.2},${y - s * 0.15}`, light, 'opacity=".7"'),
  G(`${x - s * 0.82},${y - s * 0.15} ${x - s * 0.2},${y - s * 0.15} ${x},${y - s}`, '#ffffff', 'opacity=".3"'),
  S(`M${x - s * 0.82} ${y - s * 0.15} H${x + s * 0.82} M${x} ${y - s} V${y + s}`, '#ffffff', 4, 'opacity=".3"')
].join('');

export const puzzleGlyphs = {
  'gem-swap': (p) => {
    const cols = [
      ['#22d3ee', '#a5f3fc'], ['#f472b6', '#fbcfe8'], ['#fbbf24', '#fef3c7'],
      ['#a3e635', '#ecfccb'], ['#a78bfa', '#ddd6fe'], ['#fb7185', '#fecdd3'],
      ['#60a5fa', '#bfdbfe'], ['#2dd4bf', '#99f6e4'], ['#f97316', '#fed7aa']
    ];
    const cells = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const [fill, light] = cols[r * 3 + c];
      cells.push(gem(156 + c * 100, 156 + r * 100, 37, fill, light));
    }
    return [
      R(96, 96, 320, 320, 38, '#0b1030', 'stroke="#ffffff" stroke-opacity=".2" stroke-width="8"'),
      ...cells,
      C(256, 256, 76, 'none', 'stroke="#ffffff" stroke-opacity=".55" stroke-width="7"'),
      C(112, 110, 7, '#fde047'), C(402, 402, 8, '#fde047'), C(410, 110, 5, '#fde047')
    ].join('');
  },

  minesweeper: (p) => [
    R(98, 98, 316, 316, 40, '#334155', 'stroke="#ffffff" stroke-opacity=".24" stroke-width="8"'),
    R(120, 120, 272, 272, 26, '#475569'),
    L(256, 120, 256, 392, '#334155', 8), L(120, 256, 392, 256, '#334155', 8),
    C(248, 280, 76, '#0f172a'),
    C(226, 256, 22, '#475569', 'opacity=".7"'),
    S('M248 204 V356 M172 280 H324 M194 226 L302 334 M302 226 L194 334', '#0f172a', 18),
    G('168,201 194,226 172,233 153,214', '#0f172a'),
    C(248, 280, 22, '#f8fafc', 'opacity=".1"'),
    S('M332 152 V236', '#f8fafc', 8),
    P('M332 152 L386 172 L332 194 Z', '#ef4444'),
    C(140, 148, 8, '#fde047')
  ].join(''),

  'memory-match': (p) => {
    const star = (cx, cy, s, fill) => {
      const pts = [];
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? s * 0.45 : s;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        pts.push(`${(cx + Math.cos(a) * r).toFixed(1)},${(cy + Math.sin(a) * r).toFixed(1)}`);
      }
      return G(pts.join(' '), fill);
    };
    return [
      wrap('rotate(-12 210 272)', [
        R(122, 156, 176, 232, 26, '#f8fafc'),
        R(138, 172, 144, 200, 18, '#e0f2fe'),
        star(210, 272, 58, '#2563eb'),
        C(210, 272, 16, '#93c5fd')
      ].join('')),
      wrap('rotate(10 318 256)', [
        R(230, 140, 176, 232, 26, '#f8fafc'),
        R(246, 156, 144, 200, 18, '#dbeafe'),
        star(318, 256, 58, '#2563eb'),
        C(318, 256, 16, '#93c5fd')
      ].join('')),
      P('M256 106 L264 126 L286 128 L270 142 L274 164 L256 152 L238 164 L242 142 L226 128 L248 126 Z', '#fde047'),
      C(118, 172, 8, '#fde047'), C(408, 352, 9, '#fde047'), C(126, 386, 6, '#fde047')
    ].join('');
  },

  'slide-puzzle': () => {
    const nums = [
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 0]
    ];
    const tiles = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const x = 112 + c * 98, y = 112 + r * 98;
      if (nums[r][c] === 0) {
        tiles.push(R(x, y, 90, 90, 18, 'none', 'stroke="#ffffff" stroke-opacity=".3" stroke-width="6" stroke-dasharray="12 12"'));
      } else {
        tiles.push(R(x, y, 90, 90, 18, '#e0f2fe'));
        tiles.push(R(x + 8, y + 8, 74, 22, 11, '#ffffff', 'opacity=".6"'));
        tiles.push(T(x + 45, y + 64, String(nums[r][c]), 46, '#1e3a8a'));
      }
    }
    return [
      R(94, 94, 324, 324, 40, '#0b1030', 'stroke="#ffffff" stroke-opacity=".2" stroke-width="8"'),
      ...tiles,
      S('M360 176 L386 176 M378 164 L392 176 L378 188', '#5eead4', 9),
      S('M386 326 L360 326 M368 314 L354 326 L368 338', '#5eead4', 9)
    ].join('');
  },

  'sudoku-mini': (p) => {
    const nums = [
      [5, 3, 4],
      [6, 7, 2],
      [1, 9, 8]
    ];
    const cells = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const x = 104 + c * 102, y = 104 + r * 102;
      const hot = r === 1 && c === 1;
      cells.push(R(x, y, 98, 98, 16, hot ? '#fbbf24' : '#e2e8f0'));
      cells.push(T(x + 49, y + 68, String(nums[r][c]), 54, hot ? '#422006' : '#1e293b'));
    }
    return [
      R(92, 92, 328, 328, 36, '#101a44', 'stroke="#ffffff" stroke-opacity=".22" stroke-width="8"'),
      ...cells,
      R(104, 104, 300, 300, 16, 'none', 'stroke="#3b82f6" stroke-width="6" opacity=".55"'),
      C(122, 130, 7, '#5eead4'), C(392, 392, 7, '#5eead4')
    ].join('');
  },

  hangman: (p) => [
    R(82, 82, 348, 348, 36, '#08251f', 'stroke="#ffffff" stroke-opacity=".18" stroke-width="8"'),
    L(152, 372, 152, 116, '#e2e8f0', 18), L(152, 116, 316, 116, '#e2e8f0', 18),
    L(152, 166, 214, 116, '#e2e8f0', 12),
    S('M316 116 V180', '#fbbf24', 10), C(316, 222, 40, 'none', 'stroke="#f8fafc" stroke-width="12"'),
    S('M316 262 V330', '#f8fafc', 12), S('M316 280 L272 312 M316 280 L360 312', '#f8fafc', 12),
    S('M316 330 L280 376 M316 330 L352 376', '#f8fafc', 12),
    L(104, 394, 152, 394, '#94a3b8', 10), L(172, 394, 220, 394, '#94a3b8', 10), L(240, 394, 288, 394, '#94a3b8', 10),
    T(128, 386, 'A', 34, '#5eead4'), T(256, 386, 'E', 34, '#5eead4'),
    C(116, 128, 7, '#5eead4'), C(386, 148, 6, '#5eead4'), C(382, 350, 8, '#fde047')
  ].join(''),

  'tic-tac-toe': (p) => [
    R(92, 92, 328, 328, 36, '#0f1c3d', 'stroke="#ffffff" stroke-opacity=".2" stroke-width="8"'),
    L(201, 112, 201, 400, '#e0f2fe', 12), L(311, 112, 311, 400, '#e0f2fe', 12),
    L(112, 201, 400, 201, '#e0f2fe', 12), L(112, 311, 400, 311, '#e0f2fe', 12),
    S('M130 130 L182 182 M182 130 L130 182', '#22d3ee', 18),
    S('M330 130 L382 182 M382 130 L330 182', '#22d3ee', 18),
    C(256, 256, 30, 'none', 'stroke="#fbbf24" stroke-width="18"'),
    S('M130 330 L182 382 M182 330 L130 382', '#22d3ee', 18),
    C(356, 356, 30, 'none', 'stroke="#fbbf24" stroke-width="18"'),
    C(144, 390, 6, '#fde047'), C(390, 118, 6, '#fde047')
  ].join(''),

  'connect-four': (p) => {
    const cols = ['#ef4444', '#fbbf24', '#ef4444', '#fbbf24'];
    const rows = [
      ['#ef4444', null, '#fbbf24', null],
      [null, '#fbbf24', '#ef4444', null],
      ['#ef4444', '#ef4444', '#fbbf24', '#fbbf24'],
      ['#fbbf24', '#ef4444', '#ef4444', '#fbbf24']
    ];
    const holes = [];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
      const x = 177 + c * 53, y = 196 + r * 52;
      const fill = rows[r][c];
      holes.push(C(x, y, 22, fill || '#0b1733'));
      if (fill) holes.push(C(x - 6, y - 7, 7, '#ffffff', 'opacity=".35"'));
    }
    return [
      R(104, 128, 304, 268, 30, '#1d4ed8', 'stroke="#93c5fd" stroke-width="8"'),
      R(104, 128, 304, 44, 22, '#2563eb'),
      ...holes,
      C(283, 86, 24, '#ef4444'), C(277, 79, 7, '#ffffff', 'opacity=".35"'),
      S('M283 116 V162', '#f8fbff', 8, 'stroke-dasharray="8 10" opacity=".6"'),
      C(126, 420, 8, '#fde047'), C(394, 420, 7, '#fde047')
    ].join('');
  },

  'simon-says': (p) => {
    const quad = (d, fill) => P(d, fill);
    return [
      R(84, 84, 344, 344, 52, '#101a3a', 'stroke="#ffffff" stroke-opacity=".25" stroke-width="10"'),
      quad('M108 108 H240 V240 H108 Z', '#22c55e'),
      quad('M272 108 H404 V240 H272 Z', '#ef4444'),
      quad('M108 272 H240 V404 H108 Z', '#3b82f6'),
      quad('M272 272 H404 V404 H272 Z', '#facc15'),
      R(138, 128, 72, 18, 9, '#ffffff', 'opacity=".3"'),
      C(378, 138, 12, '#fecaca', 'opacity=".7"'),
      C(256, 256, 54, '#0b1220', 'stroke="#ffffff" stroke-opacity=".45" stroke-width="8"'),
      C(256, 256, 22, '#5eead4'),
      S('M404 156 Q452 200 438 260', '#5eead4', 10, 'stroke-dasharray="6 16" opacity=".75"'),
      S('M404 188 Q432 220 424 260', '#5eead4', 8, 'stroke-dasharray="6 16" opacity=".5"')
    ].join('');
  },

  'reflex-rush': (p) => [
    C(256, 256, 172, 'none', 'stroke="#fb7185" stroke-opacity=".35" stroke-width="12"'),
    C(256, 256, 138, 'none', 'stroke="#fbbf24" stroke-opacity=".45" stroke-width="8"'),
    C(256, 256, 102, '#2a1040', 'stroke="#ffffff" stroke-opacity=".22" stroke-width="8"'),
    P('M292 78 L158 276 H238 L202 438 L360 220 H274 Z', '#fde047'),
    P('M286 110 L184 260 H248 L222 372 L330 232 H264 Z', '#fef9c3', 'opacity=".72"'),
    C(368, 190, 11, '#fb7185'), C(132, 362, 8, '#5eead4'), C(392, 372, 7, '#fb7185'),
    S('M392 150 Q430 256 392 340', '#fb7185', 9, 'opacity=".6"'),
    S('M120 164 Q84 256 120 340', '#5eead4', 8, 'opacity=".45"')
  ].join(''),

  'hoop-shot': (p) => [
    R(352, 104, 66, 136, 16, '#f8fafc'),
    R(370, 130, 36, 34, 8, 'none', 'stroke="#ef4444" stroke-width="8"'),
    R(250, 236, 142, 16, 8, '#f97316'),
    S('M262 250 L282 334 H360 L378 250 M282 274 H358 M288 304 H350 M298 334 L334 250 M340 334 L302 250', '#e2e8f0', 5),
    C(196, 342, 64, '#f97316'),
    C(176, 322, 20, '#fdba74', 'opacity=".55"'),
    S('M196 278 Q228 342 196 406 M132 342 H260 M150 294 Q196 342 150 390 M242 294 Q196 342 242 390', '#7c2d12', 7),
    S('M330 232 Q340 300 260 350', '#fde68a', 8, 'stroke-dasharray="4 18" opacity=".8"'),
    C(112, 154, 8, '#fde047'), C(164, 112, 6, '#fde047')
  ].join(''),

  'penalty-kick': (p) => [
    R(128, 120, 16, 232, 8, '#f8fafc'), R(368, 120, 16, 232, 8, '#f8fafc'), R(128, 120, 256, 16, 8, '#f8fafc'),
    ...Array.from({ length: 4 }, (_, i) => L(144 + i * 60, 136, 104 + i * 84, 352, '#ffffff', 4, 'opacity=".35"')),
    ...Array.from({ length: 4 }, (_, i) => L(368 - i * 60, 136, 408 - i * 84, 352, '#ffffff', 4, 'opacity=".35"')),
    L(144, 200, 368, 200, '#ffffff', 4, 'opacity=".3"'), L(132, 272, 380, 272, '#ffffff', 4, 'opacity=".3"'),
    C(256, 344, 72, '#f8fafc'),
    P('M256 300 L278 316 L270 342 H242 L234 316 Z', '#0f172a'),
    P('M212 328 L230 340 L222 362 L202 344 Z', '#0f172a'), P('M300 328 L282 340 L290 362 L310 344 Z', '#0f172a'),
    P('M244 388 L256 370 L268 388 L260 412 H252 Z', '#0f172a'),
    S('M356 386 Q398 362 402 318', '#fde68a', 9, 'stroke-dasharray="4 18"'),
    C(110, 396, 8, '#fde047')
  ].join(''),

  'air-hockey': (p) => [
    R(88, 116, 336, 284, 40, '#0b4a6e', 'stroke="#e0f2fe" stroke-width="9"'),
    L(256, 126, 256, 390, '#e0f2fe', 6, 'opacity=".5"'),
    C(256, 258, 58, 'none', 'stroke="#e0f2fe" stroke-width="6" opacity=".45"'),
    C(180, 222, 50, '#ef4444', 'stroke="#fecaca" stroke-width="8"'),
    C(180, 222, 22, '#b91c1c'), R(166, 208, 28, 28, 8, '#fecaca', 'opacity=".4"'),
    C(348, 332, 46, '#38bdf8', 'stroke="#bae6fd" stroke-width="8"'),
    C(348, 332, 20, '#0369a1'),
    C(284, 286, 22, '#0f172a', 'stroke="#94a3b8" stroke-width="6"'),
    S('M154 288 L258 300', '#fbbf24', 9, 'stroke-dasharray="6 16" opacity=".7"'),
    C(118, 146, 7, '#fde047'), C(392, 146, 7, '#fde047')
  ].join(''),

  'mini-golf': (p) => [
    E(286, 368, 166, 76, '#15803d'),
    E(286, 360, 148, 62, '#22c55e'),
    E(302, 350, 46, 20, '#052e16'),
    L(302, 350, 302, 142, '#f8fafc', 11),
    P('M306 148 L412 172 L306 206 Z', '#ef4444'),
    C(304, 142, 12, '#fde047'),
    C(186, 306, 38, '#f8fafc'),
    C(176, 294, 14, '#e2e8f0'), C(198, 314, 8, '#cbd5e1'), C(200, 290, 6, '#cbd5e1'),
    S('M142 264 Q188 246 236 270', '#fde68a', 8, 'stroke-dasharray="4 16" opacity=".8"'),
    C(118, 168, 8, '#fde047'), C(396, 128, 8, '#fde047'), C(418, 390, 6, '#5eead4')
  ].join(''),

  'tower-guard': (p) => [
    R(168, 150, 40, 40, 6, '#cbd5e1'), R(212, 150, 40, 40, 6, '#cbd5e1'), R(256, 150, 40, 40, 6, '#cbd5e1'), R(300, 150, 40, 40, 6, '#cbd5e1'),
    R(180, 184, 148, 220, 12, '#cbd5e1'),
    R(180, 184, 148, 20, 0, '#94a3b8'),
    ...Array.from({ length: 4 }, (_, i) => L(180, 250 + i * 42, 328, 250 + i * 42, '#94a3b8', 4, 'opacity=".55"')),
    L(228, 204, 228, 404, '#94a3b8', 4, 'opacity=".45"'), L(280, 204, 280, 404, '#94a3b8', 4, 'opacity=".45"'),
    P('M226 404 V336 Q254 296 282 336 V404 Z', '#334155'),
    R(244, 212, 20, 36, 8, '#334155'),
    P('M310 294 H418 Q406 384 364 412 Q322 384 310 294 Z', '#2563eb', 'stroke="#bfdbfe" stroke-width="8"'),
    P('M364 306 L374 334 L402 336 L380 354 L386 382 L364 366 L342 382 L348 354 L326 336 L354 334 Z', '#fde047'),
    S('M122 208 L168 252', '#fbbf24', 8), P('M108 196 L160 252 L142 258 Z', '#fb923c'),
    C(392, 126, 8, '#fde047'), C(118, 120, 6, '#fde047')
  ].join(''),

  'lights-out': (p) => {
    const lit = [[0, 0], [1, 1], [2, 0], [0, 2]];
    const cells = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const x = 106 + c * 104, y = 106 + r * 104;
      const on = lit.some(([lr, lc]) => lr === r && lc === c);
      if (on) {
        cells.push(C(x + 46, y + 46, 62, '#fde047', 'opacity=".18"'));
        cells.push(R(x, y, 92, 92, 22, '#fde047'));
        cells.push(R(x + 10, y + 10, 72, 30, 15, '#fef9c3', 'opacity=".75"'));
      } else {
        cells.push(R(x, y, 92, 92, 22, '#1e293b', 'stroke="#475569" stroke-width="6"'));
        cells.push(C(x + 46, y + 46, 12, '#334155'));
      }
    }
    return [
      R(84, 84, 344, 344, 44, '#070b1a', 'stroke="#ffffff" stroke-opacity=".16" stroke-width="8"'),
      ...cells,
      P('M402 104 L410 124 L430 132 L410 140 L402 160 L394 140 L374 132 L394 124 Z', '#fef08a'),
      C(122, 398, 6, '#fde047')
    ].join('');
  },

  'tron-duel': (p) => [
    R(76, 76, 360, 360, 40, '#050a17', 'stroke="#ffffff" stroke-opacity=".14" stroke-width="6"'),
    ...Array.from({ length: 5 }, (_, i) => L(102 + i * 78, 90, 102 + i * 78, 422, '#38bdf8', 2, 'opacity=".12"')),
    ...Array.from({ length: 5 }, (_, i) => L(90, 102 + i * 78, 422, 102 + i * 78, '#38bdf8', 2, 'opacity=".12"')),
    S('M112 152 H236 V274 H352', '#22d3ee', 36, 'opacity=".22"'),
    S('M112 152 H236 V274 H352', '#67e8f9', 14),
    S('M408 152 H326 V340 H214', '#f472b6', 36, 'opacity=".22"'),
    S('M408 152 H326 V340 H214', '#fb7185', 14),
    R(332, 258, 44, 44, 10, '#0b1220', 'stroke="#f472b6" stroke-width="8"'), C(354, 280, 10, '#fb7185'),
    R(142, 130, 44, 44, 10, '#0b1220', 'stroke="#22d3ee" stroke-width="8"'), C(164, 152, 10, '#67e8f9'),
    R(104, 344, 44, 44, 10, '#f472b6', 'opacity=".35"'), R(376, 120, 36, 36, 9, '#22d3ee', 'opacity=".35"')
  ].join(''),

  battleship: (p) => [
    R(76, 76, 360, 360, 40, '#071a2e', 'stroke="#ffffff" stroke-opacity=".16" stroke-width="6"'),
    ...Array.from({ length: 4 }, (_, i) => L(100 + i * 84, 90, 100 + i * 84, 422, '#38bdf8', 2, 'opacity=".15"')),
    ...Array.from({ length: 4 }, (_, i) => L(90, 108 + i * 84, 422, 108 + i * 84, '#38bdf8', 2, 'opacity=".15"')),
    C(356, 152, 58, 'none', 'stroke="#5eead4" stroke-width="6" opacity=".7"'),
    C(356, 152, 30, 'none', 'stroke="#5eead4" stroke-width="5" opacity=".55"'),
    L(356, 152, 398, 112, '#5eead4', 8, 'opacity=".8"'), C(356, 152, 6, '#f8fafc'),
    P('M86 322 L426 322 L378 374 H140 Z', '#cbd5e1'),
    P('M86 322 L140 374 H128 L92 338 Z', '#94a3b8'),
    R(190, 286, 156, 36, 8, '#e2e8f0'),
    R(228, 240, 70, 48, 10, '#e2e8f0'),
    L(258, 240, 258, 202, '#94a3b8', 8), L(258, 210, 280, 202, '#ef4444', 6),
    L(200, 304, 144, 288, '#94a3b8', 12), L(206, 318, 146, 322, '#94a3b8', 12),
    L(340, 304, 392, 288, '#94a3b8', 12), L(334, 318, 394, 322, '#94a3b8', 12),
    S('M104 396 Q136 384 168 396 T232 396 T296 396 T360 396 T424 396', '#38bdf8', 7, 'opacity=".6"'),
    C(146, 212, 22, 'none', 'stroke="#fb7185" stroke-width="6"'), L(132, 198, 160, 226, '#fb7185', 5), L(160, 198, 132, 226, '#fb7185', 5)
  ].join(''),

  'math-blitz': (p) => [
    R(94, 94, 324, 324, 42, '#0b1233', 'stroke="#ffffff" stroke-opacity=".2" stroke-width="8"'),
    S('M162 166 H218 M190 138 V194', '#22d3ee', 20),
    S('M292 150 H352', '#fbbf24', 20),
    S('M304 262 L360 340 M360 262 L304 340', '#fb7185', 22),
    L(146, 302, 214, 302, '#4ade80', 20), C(164, 270, 10, '#4ade80'), C(194, 336, 10, '#4ade80'),
    P('M384 104 L336 198 H366 L352 268 L412 170 H378 Z', '#fde047'),
    C(122, 130, 7, '#fde047'), C(392, 388, 8, '#fde047')
  ].join(''),

  'word-scramble': (p) => {
    const letters = [['W', -9, 170, 236, '#22d3ee'], ['O', 7, 336, 190, '#fbbf24'], ['R', -5, 230, 352, '#fb7185'], ['D', 10, 394, 338, '#a3e635']];
    return [
      S('M108 112 Q256 72 404 136', '#93c5fd', 10, 'stroke-dasharray="4 22" opacity=".55"'),
      ...letters.map(([ch, rot, x, y, c]) => wrap(`rotate(${rot} ${x} ${y})`, [
        R(x - 58, y - 64, 116, 128, 24, '#f8fafc'),
        R(x - 46, y - 54, 92, 28, 14, '#ffffff'),
        R(x - 58, y + 34, 116, 30, 12, c, 'opacity=".55"'),
        T(x, y + 24, ch, 76, '#0f172a')
      ].join(''))),
      P('M118 392 L140 420 L160 392 L140 400 Z', '#5eead4'),
      S('M232 438 H382 M364 420 L386 438 L364 456', '#93c5fd', 10, 'opacity=".7"')
    ].join('');
  },

  'falling-sand': (p) => {
    const dots = [];
    const cols = ['#fbbf24', '#fb923c', '#f472b6', '#22d3ee', '#a3e635', '#f8fafc'];
    const pile = [[160, 394], [194, 382], [228, 374], [262, 370], [296, 376], [330, 386], [362, 396], [178, 408], [214, 400], [250, 392], [286, 398], [322, 408], [346, 408], [196, 368], [236, 360], [276, 358]];
    pile.forEach(([x, y], i) => dots.push(C(x, y, 17, cols[i % cols.length])));
    [[256, 320], [244, 286], [270, 252], [250, 218], [264, 184], [252, 150], [268, 118]].forEach(([x, y], i) => dots.push(C(x, y, 10, cols[(i + 1) % cols.length])));
    return [
      R(150, 86, 212, 28, 14, '#94a3b8'),
      P('M196 114 H316 L286 198 H336 V334 L312 414 H200 L176 334 V198 H226 Z', '#e0f2fe', 'opacity=".13"'),
      S('M196 114 H316 L286 198 H336 V334 L312 414 H200 L176 334 V198 H226 Z', '#bae6fd', 8, 'opacity=".6"'),
      ...dots,
      C(140, 172, 8, '#fde047'), C(388, 224, 9, '#5eead4'), C(130, 322, 6, '#f472b6'), C(386, 356, 7, '#fbbf24')
    ].join('');
  },

  'bubble-wrap': (p) => {
    const cells = [];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
      const x = 148 + c * 72, y = 148 + r * 72;
      if (r === 0 && c === 3) {
        cells.push(C(x, y, 32, 'none', 'stroke="#f8fafc" stroke-width="6" opacity=".45" stroke-dasharray="8 8"'));
        cells.push(S(`M${x - 18} ${y - 18} L${x - 30} ${y - 30} M${x + 18} ${y - 18} L${x + 30} ${y - 30} M${x - 18} ${y + 18} L${x - 30} ${y + 30} M${x + 18} ${y + 18} L${x + 30} ${y + 30}`, '#fde047', 8));
        cells.push(C(x, y, 12, '#fde047'));
      } else {
        cells.push(C(x, y, 33, '#7dd3fc', 'opacity=".72"'));
        cells.push(C(x, y, 27, 'none', 'stroke="#ffffff" stroke-width="5" opacity=".5"'));
        cells.push(C(x - 10, y - 11, 9, '#ffffff', 'opacity=".85"'));
        cells.push(S(`M${x - 18} ${y + 16} Q${x} ${y + 28} ${x + 18} ${y + 16}`, '#ffffff', 4, 'opacity=".35"'));
      }
    }
    return [
      R(84, 84, 344, 344, 44, '#12324f', 'stroke="#ffffff" stroke-opacity=".2" stroke-width="8"'),
      ...cells,
      C(112, 112, 7, '#fde047')
    ].join('');
  }
};
