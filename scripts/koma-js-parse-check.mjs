import { readFileSync } from 'fs';
const src = readFileSync('games/koma/index.html', 'utf8');
const jsBlock = src.match(/<script[^>]*>([\s\S]*?)<\/script>/i);
if (!jsBlock) { console.log('NO INLINE SCRIPT'); process.exit(1); }
const js = jsBlock[1];
try { new Function(js); console.log('INLINE JS OK'); }
catch (e) {
  const msg = String(e.message);
  console.log('INLINE JS PARSE ERROR', msg);
  const m = msg.match(/:(\d+)/);
  const off = (m ? Number(m[1]) : 1);
  const lines = js.split(/\r?\n/);
  const idx = Math.max(0, off - 1);
  console.log('LINE', idx + 1, ':', JSON.stringify(lines[idx] || ''));
  if (idx > 0) console.log('PREV', JSON.stringify(lines[idx - 1] || ''));
  if (idx + 1 < lines.length) console.log('NEXT', JSON.stringify(lines[idx + 1] || ''));
  console.log('END');
}
