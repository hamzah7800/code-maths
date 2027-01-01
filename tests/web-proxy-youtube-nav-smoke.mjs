import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = fs.readFileSync(path.join(__dirname, '..', 'proxy', 'app.js'), 'utf8');

function assert(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); process.exitCode = 1; }
}

// YouTube is now loaded through the proxy like any other site, so the browser
// address bar stays on the Code Maths proxy instead of escaping to youtube.com.
assert((app.match(/openProxiedTab\([^)]*\)/g) || []).length <= 1, 'YouTube no longer calls openProxiedTab to open a separate top-level tab');
assert(!/isYouTubeUrl\(target\)[\s\S]{0,80}openProxiedTab/.test(app), 'loadTarget does not special-case YouTube into a new tab');
assert(!/isYouTubeUrl\(newUrl\)/.test(app), 'cm-proxy-url handler treats YouTube like any other site');

const min = fs.readFileSync(path.join(__dirname, '..', 'proxy', 'app.min.js'), 'utf8');
assert(min === app, 'app.min.js is kept in sync with app.js');

if (process.exitCode) {
  console.error('YouTube navigation smoke tests failed.');
} else {
  console.log('YouTube navigation smoke tests passed.');
}
