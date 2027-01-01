import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = fs.readFileSync(path.join(__dirname, '..', 'proxy', 'app.js'), 'utf8');

function assert(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); process.exitCode = 1; }
}

assert(/function isYouTubeUrl/.test(app), 'isYouTubeUrl helper exists');
assert(/function openProxiedTab/.test(app), 'openProxiedTab helper exists');
assert(/function buildProxyUrl/.test(app), 'buildProxyUrl helper exists');

const cmBlock = app.match(/if \(isYouTubeUrl\(newUrl\)\) \{[\s\S]*?return;\s*\n\s*\}/);
assert(cmBlock, 'cm-proxy-url YouTube branch exists');
assert(!/state\.current = \{ url: newUrl/.test(cmBlock[0]), 'cm-proxy-url YouTube branch does not adopt the real URL');
assert(/openProxiedTab\(newUrl\)/.test(cmBlock[0]), 'cm-proxy-url YouTube branch opens a proxied tab');

assert((app.match(/openProxiedTab/g) || []).length >= 3, 'openProxiedTab is used in all YouTube entry points');

const min = fs.readFileSync(path.join(__dirname, '..', 'proxy', 'app.min.js'), 'utf8');
assert(min === app, 'app.min.js is kept in sync with app.js');

if (process.exitCode) {
  console.error('YouTube navigation smoke tests failed.');
} else {
  console.log('YouTube navigation smoke tests passed.');
}
