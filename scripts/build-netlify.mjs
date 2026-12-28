import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');
const excluded = new Set([
  '.git', '.github', '.netlify', '.vercel', '.vscode', '.toolchain', 'node_modules', 'dist', 'netlify', 'api', 'tests', 'scripts',
  '.env', '.env.example', '.env.local', '.gitignore', 'netlify.toml', 'NETLIFY-SETUP.txt',
  'package.json', 'package-lock.json', 'package.json.example',
  'server.mjs', 'proxy-server.mjs', 'README.md', 'knowledge.md', 'start-koma.bat', 'test-koma.bat'
]);

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const entry of await readdir(root, { withFileTypes: true })) {
  if (excluded.has(entry.name) || entry.name.startsWith('.env')) continue;
  await cp(path.join(root, entry.name), path.join(out, entry.name), { recursive: true });
}
console.log('Netlify site built in ./dist. Server code, tests, and environment files were excluded.');
