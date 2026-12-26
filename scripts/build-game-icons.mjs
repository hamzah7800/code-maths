// Builds the 512x512 SVG icon for every catalogue entry.
// Run with: node scripts/build-game-icons.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { coreGlyphs } from './icons/glyphs-core.mjs';
import { arcadeGlyphs } from './icons/glyphs-arcade.mjs';
import { puzzleGlyphs } from './icons/glyphs-puzzle.mjs';
import { externalGlyphs } from './icons/glyphs-external.mjs';
import { githubGlyphs } from './icons/glyphs-github.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const catalogue = JSON.parse(readFileSync(path.join(ROOT, 'games/catalogue.json'), 'utf8'));

export const PALETTES = {
  Action: ['#2a0a14', '#7f1228', '#ff8a4c'],
  Adventure: ['#10163f', '#33267d', '#ffd166'],
  Arcade: ['#062033', '#0c4a6e', '#5eead4'],
  Casual: ['#241035', '#6d245f', '#f9a8d4'],
  Multiplayer: ['#160d38', '#431a86', '#f472b6'],
  Platformer: ['#08261f', '#0e5c46', '#a3e635'],
  Puzzle: ['#0e1736', '#243684', '#93c5fd'],
  Racing: ['#2a1405', '#7c3508', '#fbbf24'],
  Reading: ['#071a2b', '#0e4a66', '#5eead4'],
  Simulation: ['#0b2318', '#1c6237', '#bef264'],
  Social: ['#111827', '#334155', '#f472b6'],
  Sports: ['#05231a', '#0b5d3b', '#facc15'],
  Strategy: ['#1a190a', '#554711', '#fde68a'],
  Streaming: ['#190b2e', '#59196a', '#fb7185']
};

// Per-entry overrides: [start, end, accent]. Dim entries are unavailable externals.
const OVERRIDES = {
  koma: ['#071a2b', '#0d4057', '#5eead4'],
  anix: ['#1b0a2d', '#5e165f', '#fb7185'],
  pacman: ['#08122c', '#111c4d', '#facc15'],
  whackmole: ['#241035', '#6d245f', '#f9a8d4'],
  'shadow-dash': ['#0d1026', '#3a1030', '#fb7185'],
  'pulse-arena': ['#080d24', '#1e1148', '#22d3ee'],
  'gem-swap': ['#171036', '#4c1d95', '#5eead4'],
  'hangman': ['#08231d', '#14532d', '#fde68a'],
  'connect-four': ['#0a1733', '#1d4ed8', '#facc15'],
  'lights-out': ['#0a0f24', '#1e293b', '#fde047'],
  'tron-duel': ['#050916', '#0f172a', '#22d3ee'],
  battleship: ['#061626', '#0b3a5c', '#fbbf24'],
  'falling-sand': ['#12102b', '#3b1d5e', '#fbbf24'],
  'street-fighter': ['#28090d', '#8a1420', '#fde047'],
  tiktok: ['#0b1020', '#17172b', '#fb7185'],
  'void': ['#16181d', '#2b2f38', '#94a3b8'],
  'subway-surfers': ['#0c2138', '#0b4f6c', '#fb923c'],
  'temple-run-2': ['#0e2a1b', '#2d5a2b', '#fbbf24'],
  'retro-bowl': ['#2a1306', '#7c3a0c', '#fde68a'],
  'geometry-dash-web': ['#0a1f33', '#155e75', '#a3e635'],
  'drive-mad': ['#26100a', '#7c2d12', '#fbbf24'],
  'moto-x3m': ['#1a1206', '#713f12', '#f97316'],
  'stickman-hook': ['#081a33', '#1e3a8a', '#fde047'],
  'snow-rider-3d': ['#0a2036', '#1e5a8a', '#e0f2fe'],
  slope: ['#041b18', '#064e3b', '#22d3ee'],
  'drift-hunters': ['#20120a', '#7c2d12', '#fb923c'],
  'crossy-road-web': ['#16181d', '#2b2f38', '#94a3b8'],
  'basketball-stars': ['#2a0f05', '#9a3412', '#fb923c'],
  '1v1-lol': ['#16181d', '#2b2f38', '#94a3b8'],
  'bloxd-io': ['#0a1f2e', '#115e59', '#bef264'],
  polytrack: ['#0f1026', '#3b1d8f', '#5eead4'],
  'happy-wheels': ['#261307', '#7c3f0c', '#fbbf24'],
  'papas-freezeria': ['#2a1030', '#7a2860', '#fbcfe8'],
  'hole-io': ['#0a1226', '#1e3a8a', '#f472b6'],
  'friday-night-funkin': ['#190b2e', '#6b1d8f', '#fb7185'],
  'rooftop-snipers': ['#1a0d1f', '#6b1d3a', '#fbbf24'],
  'penalty-shooters-2': ['#05231a', '#0f5a3a', '#93c5fd'],
  'tiny-fishing': ['#082036', '#0e5a7a', '#fb923c']
};

function buildSvg(entry, body, palette) {
  const [c0, c1, accent] = palette;
  const label = `${entry.name} icon`.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="${label}">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c0}"/><stop offset="1" stop-color="${c1}"/></linearGradient>
<radialGradient id="hl" cx="0.2" cy="0.12" r="0.95"><stop offset="0" stop-color="${accent}" stop-opacity="0.42"/><stop offset="0.6" stop-color="${accent}" stop-opacity="0"/></radialGradient>
<linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.28"/></linearGradient>
</defs>
<rect width="512" height="512" rx="112" fill="url(#bg)"/>
<rect width="512" height="512" rx="112" fill="url(#hl)"/>
<rect width="512" height="512" rx="112" fill="url(#shade)"/>
<rect x="12" y="12" width="488" height="488" rx="100" fill="none" stroke="#ffffff" stroke-opacity="0.16" stroke-width="6"/>
${body.trim()}
</svg>
`;
}

const GLYPHS = { ...coreGlyphs, ...arcadeGlyphs, ...puzzleGlyphs, ...externalGlyphs, ...githubGlyphs };

const missing = [];
let written = 0;
for (const entry of catalogue.entries) {
  const glyph = GLYPHS[entry.id];
  if (!glyph) { missing.push(entry.id); continue; }
  const palette = OVERRIDES[entry.id] || PALETTES[entry.category] || PALETTES.Arcade;
  const body = typeof glyph === 'function' ? glyph(palette) : glyph;
  mkdirSync(path.dirname(path.join(ROOT, entry.thumbnail)), { recursive: true });
  writeFileSync(path.join(ROOT, entry.thumbnail), buildSvg(entry, body, palette), 'utf8');
  written++;
}

const extra = Object.keys(GLYPHS).filter((id) => !catalogue.entries.some((e) => e.id === id));
console.log(`Wrote ${written} icons from ${catalogue.entries.length} catalogue entries.`);
if (missing.length) { console.error('Missing glyphs: ' + missing.join(', ')); process.exitCode = 1; }
if (extra.length) console.warn('Unused glyphs: ' + extra.join(', '));
