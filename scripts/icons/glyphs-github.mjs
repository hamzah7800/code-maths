// Glyphs for the locally hosted GitHub games added in the 8.0 overhaul.
const rect = (x, y, w, h, fill, rx = 0, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" ${extra}/>`;
const circle = (cx, cy, r, fill, extra = '') => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" ${extra}/>`;

export const githubGlyphs = {
  'star-battle': ([, , a]) => `
    <polygon points="256,92 298,190 404,200 324,270 348,372 256,318 164,372 188,270 108,200 214,190" fill="${a}"/>
    <polygon points="256,188 286,272 256,258 226,272" fill="#08122c"/>
    ${circle(256, 300, 10, '#ffffff')}
    ${circle(120, 360, 6, a, 'opacity="0.7"')}
    ${circle(400, 330, 8, a, 'opacity="0.55"')}`,
  'classic-pool': ([, , a]) => `
    ${circle(252, 232, 110, '#111827', 'stroke="#f8fafc" stroke-width="8"')}
    ${circle(252, 232, 46, '#f8fafc')}
    <text x="252" y="250" text-anchor="middle" font-family="Georgia,serif" font-size="62" font-weight="700" fill="#111827">8</text>
    <line x1="356" y1="348" x2="458" y2="432" stroke="${a}" stroke-width="16" stroke-linecap="round"/>
    <line x1="394" y1="396" x2="432" y2="428" stroke="#f8fafc" stroke-width="16" stroke-linecap="round"/>
    ${circle(116, 390, 18, a)}`,
  'chrome-dino': ([, , a]) => `
    ${rect(150, 130, 190, 100, '#e5e7eb', 8)}
    ${rect(340, 150, 70, 52, '#e5e7eb', 6)}
    ${rect(372, 160, 11, 11, '#111827', 2)}
    ${rect(190, 230, 110, 120, '#e5e7eb', 8)}
    ${rect(190, 350, 44, 86, '#e5e7eb', 6)}
    ${rect(286, 350, 44, 86, '#e5e7eb', 6)}
    ${rect(140, 226, 60, 24, '#e5e7eb', 8)}
    ${rect(150, 110, 26, 34, '#e5e7eb', 4)}
    ${rect(420, 350, 16, 86, a, 3)}
    ${rect(400, 382, 22, 14, a, 3)}
    ${rect(434, 398, 22, 14, a, 3)}
    ${rect(80, 434, 352, 8, a, 4, 'opacity="0.6"')}`,
  wordpluck: ([, , a]) => `
    ${circle(170, 160, 62, a)}
    <text x="170" y="186" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="78" font-weight="700" fill="#241035">A</text>
    ${circle(300, 250, 56, '#f9a8d4')}
    <text x="300" y="274" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="70" font-weight="700" fill="#241035">B</text>
    ${circle(390, 130, 48, '#fde68a')}
    <text x="390" y="150" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="60" font-weight="700" fill="#241035">C</text>
    ${rect(140, 330, 280, 18, '#ffffff', 9, 'opacity="0.75"')}
    ${rect(180, 384, 240, 14, '#ffffff', 7, 'opacity="0.4"')}`,
  'anti-pacman': ([, , a]) => `
    <path d="M256 128 A124 124 0 1 0 380 256 L256 256 Z" fill="#facc15"/>
    ${circle(256, 214, 16, '#08122c')}
    <path d="M150 430 H210 V360 H262 V418 H330 V350 H374" fill="none" stroke="${a}" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>
    ${circle(396, 128, 28, '#ef4444')}
    ${circle(396, 128, 11, '#111827')}`,
  'bullet-hell': ([, , a]) => `
    <polygon points="256,104 300,250 256,226 212,250" fill="${a}"/>
    ${circle(256, 280, 12, '#ffffff')}
    ${circle(130, 150, 12, '#f472b6')}${circle(100, 240, 9, '#f472b6')}${circle(160, 330, 10, '#f472b6')}
    ${circle(382, 140, 10, '#60a5fa')}${circle(410, 240, 14, '#60a5fa')}${circle(360, 340, 9, '#60a5fa')}
    ${circle(256, 390, 10, a)}${circle(200, 420, 8, a)}${circle(312, 420, 8, a)}
    ${circle(256, 280, 40, 'none', 'stroke="' + a + '" stroke-width="7" opacity="0.5"')}`,
  factorish: ([, , a]) => `
    ${rect(96, 130, 120, 120, a, 16)}
    ${rect(128, 162, 56, 56, '#1a190a', 10)}
    ${rect(180, 300, 70, 70, '#fde68a', 10)}
    ${rect(258, 300, 70, 70, '#d9a441', 10)}
    ${rect(336, 300, 70, 70, a, 10)}
    ${rect(70, 390, 372, 20, '#111827', 10)}
    ${rect(290, 150, 70, 70, '#fde68a', 10)}
    ${rect(366, 150, 46, 46, '#f59e0b', 10, 'transform="rotate(18 389 173)"')}
    ${rect(110, 376, 14, 26, '#111827')}${rect(180, 376, 14, 26, '#111827')}${rect(300, 376, 14, 26, '#111827')}${rect(388, 376, 14, 26, '#111827')}`,
  strider: ([, , a]) => `
    ${rect(74, 400, 364, 26, a, 6)}
    ${rect(120, 306, 140, 24, '#a3e635', 6)}
    ${rect(314, 228, 124, 24, '#a3e635', 6)}
    ${circle(246, 176, 30, '#fde68a')}
    ${rect(224, 206, 44, 72, '#fde68a', 12)}
    ${rect(210, 274, 24, 60, '#fde68a', 8, 'transform="rotate(24 222 274)"')}
    ${rect(262, 274, 24, 60, '#fde68a', 8, 'transform="rotate(-26 274 274)"')}
    ${rect(268, 214, 62, 16, '#f8fafc', 8, 'transform="rotate(-14 268 214)"')}
    ${rect(360, 360, 40, 40, '#fb7185', 6)}`,
  gomoku: ([, , a]) => `
    ${rect(76, 76, 360, 360, '#f3c46b', 24, 'stroke="#7c4a12" stroke-width="6"')}
    <g stroke="#7c4a12" stroke-width="4" opacity="0.8">
      ${[0, 1, 2, 3, 4].map(i => `<line x1="${120 + i * 68}" y1="112" x2="${120 + i * 68}" y2="400"/><line x1="112" y1="${120 + i * 68}" x2="400" y2="${120 + i * 68}"/>`).join('')}
    </g>
    ${circle(188, 188, 25, '#111827', 'stroke="#000" stroke-width="3"')}
    ${circle(256, 256, 25, '#f8fafc', 'stroke="#cbd5e1" stroke-width="3"')}
    ${circle(324, 324, 25, '#111827', 'stroke="#000" stroke-width="3"')}
    ${circle(256, 188, 25, '#f8fafc', 'stroke="#cbd5e1" stroke-width="3"')}
    ${circle(324, 188, 6, a)}`,
  xonix: ([, , a]) => `
    ${rect(74, 104, 364, 300, '#0f172a', 18, 'stroke="' + a + '" stroke-width="10"')}
    <path d="M120 140 H200 V210 H290 V160 H380 V270 H310 V350 H180 V290 H120 Z" fill="${a}" opacity="0.3"/>
    <path d="M74 280 H180 M180 280 V390" stroke="#5eead4" stroke-width="8" fill="none"/>
    ${circle(150, 190, 12, '#fb7185')}${circle(340, 310, 12, '#fb7185')}${circle(276, 160, 10, '#fb7185')}
    ${rect(64, 266, 20, 28, '#fde047', 4)}`,
  jezzball: ([, , a]) => `
    ${rect(70, 110, 372, 300, '#f8fafc', 16)}
    <g stroke="#111827" stroke-width="5" opacity="0.75">
      <line x1="170" y1="110" x2="170" y2="240"/><line x1="300" y1="110" x2="300" y2="240"/>
      <line x1="300" y1="240" x2="442" y2="240"/><line x1="70" y1="240" x2="170" y2="240"/>
      <line x1="300" y1="310" x2="442" y2="310"/>
    </g>
    ${circle(130, 170, 22, '#7c3aed')}${circle(360, 160, 22, '#2563eb')}${circle(220, 340, 22, '#db2777')}
    ${rect(154, 100, 12, 140, a, 4)}${rect(294, 234, 12, 76, a, 4)}
    ${rect(70, 430, 372, 20, '#be185d', 10)}`,
  'pixel-leap': ([, , a]) => `
    ${rect(74, 390, 150, 28, '#a3e635', 8)}
    ${rect(258, 322, 150, 28, '#5eead4', 8)}
    ${rect(140, 248, 150, 28, '#f472b6', 8)}
    ${rect(300, 176, 140, 28, '#fbbf24', 8)}
    ${rect(198, 196, 60, 52, a, 8)}
    ${rect(214, 208, 10, 10, '#111827', 2)}${rect(232, 208, 10, 10, '#111827', 2)}
    ${rect(212, 236, 32, 8, '#111827', 2)}
    ${circle(390, 120, 14, '#fde047')}${circle(420, 88, 8, '#fde047')}
    ${rect(190, 270, 24, 16, '#ffffff', 4, 'opacity="0.5"')}`,
  'factors-game': ([, , a]) => `
    ${rect(80, 286, 104, 104, '#0f766e', 16)}
    <text x="132" y="356" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="58" font-weight="700" fill="#ecfeff">12</text>
    ${rect(204, 286, 104, 104, '#0d9488', 16)}
    <text x="256" y="354" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="62" font-weight="700" fill="#ecfeff">÷</text>
    ${rect(328, 286, 104, 104, '#14b8a6', 16)}
    <text x="380" y="356" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="58" font-weight="700" fill="#ecfeff">4</text>
    ${rect(320, 132, 120, 104, '#fb7185', 16)}
    <text x="380" y="204" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="66" font-weight="700" fill="#1f2937">3</text>
    ${circle(150, 170, 46, a, 'opacity="0.8"')}
    <text x="150" y="188" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="54" font-weight="700" fill="#1a190a">1</text>`,
  'javascript-racer': ([, , a]) => `
    <polygon points="212,110 300,110 448,420 64,420" fill="#334155"/>
    <polygon points="206,170 306,170 400,420 112,420" fill="#475569"/>
    <line x1="256" y1="190" x2="256" y2="236" stroke="${a}" stroke-width="10" stroke-dasharray="22 16"/>
    <line x1="256" y1="270" x2="256" y2="330" stroke="${a}" stroke-width="12" stroke-dasharray="26 22"/>
    <polygon points="82,88 150,88 124,110 56,110" fill="#22c55e"/>
    <polygon points="362,88 430,88 456,110 388,110" fill="#16a34a"/>
    ${rect(198, 338, 116, 50, '#ef4444', 12)}
    ${rect(214, 312, 84, 34, '#fca5a5', 12)}
    ${circle(224, 394, 17, '#111827')}${circle(288, 394, 17, '#111827')}
    ${rect(214, 358, 24, 10, '#fde68a', 3)}${rect(274, 358, 24, 10, '#fde68a', 3)}`,
  astray: ([, , a]) => `
    <polygon points="74,104 438,104 438,420 74,420" fill="#111827" stroke="#475569" stroke-width="8"/>
    <polygon points="126,156 256,156 256,368 126,368" fill="#7f1d1d"/>
    <polygon points="256,196 386,196 386,368 256,368" fill="#991b1b"/>
    <polygon points="256,104 386,160 256,196" fill="#1e293b" opacity="0.7"/>
    <g stroke="#450a0a" stroke-width="5" opacity="0.7">
      <line x1="126" y1="210" x2="256" y2="210"/><line x1="126" y1="264" x2="256" y2="264"/><line x1="126" y1="318" x2="256" y2="318"/>
      <line x1="256" y1="250" x2="386" y2="250"/><line x1="256" y1="304" x2="386" y2="304"/>
    </g>
    ${circle(256, 240, 32, a, 'stroke="#fef08a" stroke-width="6"')}
    ${circle(256, 240, 11, '#1a190a')}
    ${circle(438, 104, 11, '#fde047')}${circle(74, 420, 8, '#fde047')}`
};
