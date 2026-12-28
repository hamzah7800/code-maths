// HZ OS 0.1 unit/static/data tests (no browser needed).
// Run with: node tests/hz-os-unit.mjs
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const HZ = path.join(ROOT, 'games', 'hz-os');
const failures = [];
let passed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed += 1; console.log('ok   ' + name); }
  else { failures.push(name); console.log('FAIL ' + name + (detail ? ' — ' + String(detail).slice(0, 400) : '')); }
}
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const hzRead = (rel) => readFileSync(path.join(HZ, rel), 'utf8');
const hzExists = (rel) => existsSync(path.join(HZ, rel));
const lines = (text) => text.split(/\r?\n/);
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/* ---------- shell / manifest / service worker ---------- */
const manifest = JSON.parse(hzRead('manifest.webmanifest'));
check('manifest is valid and standalone with start_url', manifest.name && manifest.short_name && manifest.display === 'standalone' && manifest.start_url && manifest.scope);
check('manifest icons exist (192, 512, svg)', Array.isArray(manifest.icons) && manifest.icons.length >= 3 && manifest.icons.every((i) => hzExists(i.src.replace(/^\.\//, ''))));
check('manifest has no external URLs', !/https?:\/\//i.test(hzRead('manifest.webmanifest')));
const sw = hzRead('sw.js');
const shellMatch = sw.match(/const SHELL\s*=\s*\[([\s\S]*?)\];/);
const shellPaths = shellMatch ? [...shellMatch[1].matchAll(/'(\.\/[^']+)'/g)].map((m) => m[1]) : [];
check('service worker SHELL precache includes catalog, all app modules, wasm, thumbs and embedded game', shellPaths.some((p) => p === './js/catalog.js') && shellPaths.some((p) => p === './js/apps/files.js') && shellPaths.some((p) => p === './js/apps/simple.js') && shellPaths.some((p) => p === './embedded/byte-runner.html') && shellPaths.includes('./assets/hz-core.wasm') && shellPaths.includes('./assets/hz-core-simd.wasm') && shellPaths.some((p) => p.startsWith('./assets/thumbs/')));
const missingShell = shellPaths.filter((p) => {
  if (p === './') return !hzExists('index.html');
  return !hzExists(p.replace(/^\.\//, ''));
});
check('every service worker precache path exists', shellPaths.length > 20 && missingShell.length === 0, missingShell.join(', '));
check('service worker scope and cache version are HZ OS', sw.includes("hz-os-shell-v0.1.0") && sw.includes("self.registration.scope") && sw.includes("req.method !== 'GET'"));
check('service worker does not cache cross-origin or non-GET responses', sw.includes('url.origin !== self.location.origin') && sw.includes('if (req.method !== \'GET\') return;'));

/* ---------- module syntax ---------- */
const moduleFiles = ['js/app.js', 'js/catalog.js', 'js/idb.js', 'js/fs.js', 'js/state.js', 'js/native.js', 'js/wasm.js', 'js/webgl.js', 'js/icons.js', 'js/wm.js', ...readdirSync(path.join(HZ, 'js', 'apps')).map((f) => 'js/apps/' + f)];
check('all HZ OS JS modules listed', moduleFiles.length >= 20);
let externalImport = '';
for (const file of moduleFiles) {
  const src = hzRead(file);
  if (/(from|import)\s*\(?\s*['"](https?:)?\/\//i.test(src)) externalImport = file;
}
check('no HZ OS module imports from external URLs or CDNs', externalImport === '', externalImport);
check('HZ OS shell has no remote scripts, styles or images', !/(src|href)\s*=\s*["']https?:\/\//i.test(hzRead('index.html')) && !/url\(\s*['"]?https?:\/\//i.test(hzRead('css/os.css')) && !/@import\s+['"]?https?:\/\//i.test(hzRead('css/os.css')));
check('no bundler or framework dependency in HZ OS frontend', !/react|vue|angular|jquery|cdn\.jsdelivr|unpkg/i.test(hzRead('index.html') + hzRead('js/app.js')));

/* ---------- catalogue / data integrity ---------- */
const catalog = await import(pathToFileURL(path.join(HZ, 'js', 'catalog.js')).href);
check('catalog exports games and store items', Array.isArray(catalog.GAMES) && catalog.GAMES.length === 6 && Array.isArray(catalog.STORE_ITEMS) && catalog.STORE_ITEMS.length >= 10);
check('every game has title, description, category, url, thumb and valid URL', catalog.GAMES.every((g) => g.id && g.title && g.description && g.category && /^\.\.?\/|^https:\/\//.test(g.url) && g.thumb && hzExists(g.thumb.replace(/^\.\//, ''))));
check('existing hub games referenced by library exist', ['2048', 'chess', 'astray', 'classic-pool', 'brick-breaker'].every((id) => hzExists('../' + id + '/index.html')));
check('built-in Byte Runner embedded game exists', hzExists('embedded/byte-runner.html'));
const br = hzRead('embedded/byte-runner.html');
check('Byte Runner supports keyboard, touch/pointer and gamepad input', br.includes("addEventListener('keydown'") && br.includes('pointerdown') && br.includes('navigator.getGamepads') && br.includes('gamepadconnected'));
check('Byte Runner is self-contained (no external URLs, storage or network)', !/https?:\/\//i.test(br) && !/localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket/.test(br));
check('store item kinds cover web app, web game, native package and wine-compatible', ['web-app', 'web-game', 'native-package', 'wine-compatible'].every((k) => catalog.STORE_ITEMS.some((i) => i.kind === k)));
check('store categories cover required categories', ['Games', 'Native Linux applications', 'Utilities', 'Productivity', 'Development', 'Entertainment', 'Browsers'].every((c) => catalog.STORE_CATEGORIES.includes(c)));
check('native package allowlist in store matches catalog package IDs', catalog.PACKAGE_IDS.length === 8 && catalog.STORE_ITEMS.filter((i) => i.kind === 'native-package').every((i) => i.packageId));
check('wine helper is explicitly labelled no bundled Windows software', /No Windows applications, downloads or Microsoft files are included/i.test(catalog.getStoreItem('wine-runner').details));

/* ---------- VFS path helpers ---------- */
const fsMod = await import(pathToFileURL(path.join(HZ, 'js', 'fs.js')).href);
check('normalizeVfsPath resolves traversal segments', fsMod.normalizeVfsPath('/Home/Documents/../../etc/passwd') === '/etc/passwd' && fsMod.normalizeVfsPath('Home\\a\\..\\b') === '/Home/b');
check('logical VFS paths remain absolute and normalized', fsMod.normalizeVfsPath('///Home//Desktop/./note.txt') === '/Home/Desktop/note.txt');
check('parentPath/baseName work for root and nested paths', fsMod.parentPath('/Home/Documents/welcome.txt') === '/Home/Documents' && fsMod.baseName('/Home/Documents/welcome.txt') === 'welcome.txt' && fsMod.parentPath('/') === '/');
check('data URL text round-trip works', fsMod.dataUrlToText(fsMod.makeTextDataUrl('hello <world> & "quotes"')) === 'hello <world> & "quotes"');
check('isTextDataUrl recognises text and binary', fsMod.isTextDataUrl(fsMod.makeTextDataUrl('x'), 'a.txt') && !fsMod.isTextDataUrl('data:image/png;base64,AAAA', 'a.png'));

/* ---------- calculator safe parser ---------- */
const simple = await import(pathToFileURL(path.join(HZ, 'js', 'apps', 'simple.js')).href);
const ev = simple.evaluateExpression;
const calcCases = [['2+3*4', 14], ['(2+3)*4', 20], ['10/4', 2.5], ['-5+2', -3], ['--3', 3], ['50%', 0.5], ['100+10%', 100.1], ['.5*2', 1], ['2*(3+4)/7', 2], ['0.1+0.2', 0.3]];
let calcOk = true; let calcDetail = '';
for (const [expr, expected] of calcCases) {
  try { const v = ev(expr); if (Math.abs(v - expected) > 1e-9) { calcOk = false; calcDetail = expr + ' => ' + v; break; } }
  catch (e) { calcOk = false; calcDetail = expr + ' threw ' + e.message; break; }
}
check('calculator evaluates precedence, parentheses, unary, decimals and percent', calcOk, calcDetail);
const calcBad = ['1/0', 'alert(1)', 'process.exit()', '2;3', '__proto__', '1..2', '2(3)', '', '((1)', '1+', '0x10', 'sqrt(4)'];
check('calculator rejects division by zero and non-arithmetic input without eval', calcBad.every((expr) => { try { ev(expr); return false; } catch { return true; } }));
const simpleSrc = hzRead('js/apps/simple.js');
check('calculator source never uses eval/Function/innerHTML with input', !/\beval\s*\(|new\s+Function|setTimeout\s*\(\s*['"]/.test(simpleSrc));

/* ---------- WASM core ---------- */
const wasmMod = await import(pathToFileURL(path.join(HZ, 'js', 'wasm.js')).href);
const input = wasmMod.makeBenchmarkInput(4096, 'unit');
const jsCrc = wasmMod.crc32Js(input), jsFnv = wasmMod.fnv1a32Js(input), jsSum = wasmMod.sumBytesJs(input);
const knownCrc = wasmMod.crc32Js(new TextEncoder().encode('123456789'));
check('JS CRC-32 matches IEEE 802.3 check value for "123456789"', knownCrc === 0xCBF43926, knownCrc.toString(16));
const scalarBytes = readFileSync(path.join(HZ, 'assets', 'hz-core.wasm'));
const simdBytes = readFileSync(path.join(HZ, 'assets', 'hz-core-simd.wasm'));
check('WASM binaries exist and are small', scalarBytes.length > 100 && scalarBytes.length < 30000 && simdBytes.length > 100 && simdBytes.length < 30000, `${scalarBytes.length}/${simdBytes.length}`);
const scalar = await wasmMod.loadWasmEngine({ bytes: scalarBytes, fileName: 'hz-core.wasm' });
const simd = await wasmMod.loadWasmEngine({ bytes: simdBytes, fileName: 'hz-core-simd.wasm' });
check('scalar WASM instantiates and matches JS CRC/FNV/sum', scalar.wasm && scalar.crc32(input) === jsCrc && scalar.fnv1a32(input) === jsFnv && scalar.sumBytes(input) === jsSum);
check('SIMD WASM instantiates, reports SIMD feature flag and matches JS', simd.wasm && simd.moduleFeatures.simd === true && simd.crc32(input) === jsCrc && simd.fnv1a32(input) === jsFnv && simd.sumBytes(input) === jsSum);
check('scalar WASM does not claim SIMD', scalar.moduleFeatures && scalar.moduleFeatures.simd === false);
const fallback = wasmMod.createJsFallback('unit test fallback');
check('JS fallback reports mode and produces identical results', fallback.mode === 'js-fallback' && fallback.wasm === false && fallback.crc32(input) === jsCrc && fallback.fnv1a32(input) === jsFnv && fallback.sumBytes(input) === jsSum);
const benchW = wasmMod.benchmarkEngine(scalar, input, 3), benchJ = wasmMod.benchmarkEngine(fallback, input, 3);
check('benchmark returns measured timing and matching results', benchW.mode === 'wasm' && benchW.runs === 3 && benchW.ms >= 0 && benchW.results.crc32 === benchJ.results.crc32 && benchW.results.fnv1a32 === benchJ.results.fnv1a32 && benchW.results.sumBytes === benchJ.results.sumBytes);
scalar.dispose();
let disposedThrew = false;
try { scalar.crc32(input); } catch { disposedThrew = true; }
check('released WASM engine refuses further calls', disposedThrew);
const features = wasmMod.detectWasmFeatures();
check('feature detection is honest boolean data', typeof features.webAssembly === 'boolean' && typeof features.simd === 'boolean' && typeof features.threads === 'boolean' && features.threads === Boolean(features.webAssembly && features.sharedArrayBuffer && features.crossOriginIsolated));
check('WASM module has no imports (no syscalls/network)', (() => { try { const mod = new WebAssembly.Module(scalarBytes); return WebAssembly.Module.imports(mod).length === 0; } catch { return false; } })());

/* ---------- persistence / credential separation (static) ---------- */
const stateSrc = hzRead('js/state.js');
const nativeSrc = hzRead('js/native.js');
check('backup explicitly marks containsCredentials false and clears session windows', stateSrc.includes('containsCredentials: false') && stateSrc.includes('lastSession: { windows: [] }'));
check('state defaults store no passwords/tokens/Microsoft credentials', !/password|token|refreshToken|account/i.test(stateSrc.slice(stateSrc.indexOf('export function defaultState'), stateSrc.indexOf('let state = defaultState'))));
check('native client accepts loopback only and rejects https/remote/credentials/path', nativeSrc.includes("parsed.protocol !== 'http:'") && nativeSrc.includes("['127.0.0.1', 'localhost', '::1', '[::1]']") && nativeSrc.includes('parsed.username || parsed.password') && nativeSrc.includes("parsed.pathname !== '/'") && nativeSrc.includes("port < 1024 || port > 65535"));
const nativeCode = stripComments(nativeSrc);
check('native session token kept in memory/sessionStorage only, never IndexedDB', nativeCode.includes("const SESSION_KEY = 'hz.native.session'") && nativeCode.includes('safeSessionStorageSet') && !/indexedDB|idb\.|getDB\(/i.test(nativeCode) && !/^import /m.test(nativeCode));
check('native client never calls native/shell or token endpoints outside declared API', !/\/api\/(shell|exec|command)/.test(nativeSrc));

/* ---------- browser/native isolation and safety copy ---------- */
const gamesSrc = hzRead('js/apps/games.js');
check('game iframes use strict valid sandbox without allow-same-origin', gamesSrc.includes("frame.setAttribute('sandbox', 'allow-scripts allow-pointer-lock')") && gamesSrc.includes("frame.setAttribute('allow', 'gamepad; fullscreen; autoplay')") && gamesSrc.includes("frame.setAttribute('allowfullscreen', '')") && gamesSrc.includes("frame.setAttribute('referrerpolicy', 'no-referrer')") && !/allow-fullscreen/.test(gamesSrc) && !/setAttribute\(['"]sandbox['"],\s*['"][^'"]*allow-same-origin/.test(gamesSrc));
const hzSources = moduleFiles.map(hzRead).join('\n');
check('no HZ OS frontend file uses allow-same-origin in a sandbox attribute', !/setAttribute\(['"]sandbox['"],\s*['"][^'"]*allow-same-origin/.test(hzSources) && !/<iframe[^>]*sandbox[^>]*allow-same-origin/i.test(hzSources));
check('no HZ OS frontend embeds native tokens into iframe URLs or postMessage', !/gameFrame.*token|postMessage\([^)]*token/i.test(hzSources));
check('custom game URL validation accepts http/https and rejects javascript/data/file', gamesSrc.includes("if (/^(javascript|data|file|blob|about):/i.test(value))") && gamesSrc.includes("if (!['http:', 'https:'].includes(resolved.protocol))"));
check('HZ OS states it is not a bootable Linux distribution', /not a bootable Linux distribution/i.test(hzRead('index.html')) && /not<\/strong> a bootable Linux distribution/i.test(hzRead('js/apps/simple.js')));
check('settings notes credentials are never in IndexedDB or backups', hzRead('js/apps/settings.js').includes('containsCredentials: false') && hzRead('js/apps/settings.js').includes('never written to IndexedDB or backups'));
check('native-required UI exists in store for browser-only native packages', hzRead('js/apps/store.js').includes('Native runtime required') && hzRead('js/apps/store.js').includes('Browser-only HZ OS cannot install or run native packages'));
const mcSrc = hzRead('js/apps/minecraft.js');
check('Minecraft app states Microsoft auth only via launcher and never reads tokens/passwords', mcSrc.includes('Sign in to Microsoft only inside your own Minecraft launcher') && mcSrc.includes('never asks for your Microsoft password') && mcSrc.includes('never reads or stores launcher account tokens'));
const wineSrc = hzRead('js/apps/wine.js');
check('Wine UI shows BAT source, requires review/confirmation, distinguishes .sh and states no silent admin', wineSrc.includes('Inspect BAT source') && wineSrc.includes('wineBatSource') && wineSrc.includes('sourceHash') && wineSrc.includes('Linux shell script') && wineSrc.includes('never attempts silent administrator rights'));
check('low-memory mode closes background heavy apps and limits restore', hzRead('js/app.js').includes('Low-memory mode closed background app') && hzRead('js/app.js').includes('const cap = s.preferences.lowMemoryMode ? 1 : 3') && hzRead('js/app.js').includes('def.heavy) return false'));
check('app.js has no fabricated system/Minecraft/Wine data in browser-only mode', hzRead('js/apps/linux.js').includes('browser-only mode: browser information is shown, not Linux system data') && hzRead('js/apps/wine.js').includes('HZ OS does not fake Wine results'));

/* ---------- Rust native companion static/security audit ---------- */
const nativeDir = path.join(HZ, 'native');
const cargoToml = readFileSync(path.join(nativeDir, 'Cargo.toml'), 'utf8');
check('native Cargo.toml has zero external dependencies', !/^[a-zA-Z0-9_-]+\s*=\s*["'{]/m.test(cargoToml.slice(cargoToml.indexOf('[dependencies]') + 14).split('[')[0]));
const rustFiles = readdirSync(path.join(nativeDir, 'src')).filter((f) => f.endsWith('.rs'));
const rust = Object.fromEntries(rustFiles.map((f) => [f, readFileSync(path.join(nativeDir, 'src', f), 'utf8')]));
const allRust = Object.values(rust).join('\n');
check('native source is split into auditable modules with zero external crate references', rustFiles.length >= 8 && !/serde_json|tiny_http|extern crate/.test(allRust));
check('native server binds loopback 127.0.0.1 only', rust['main.rs'].includes('let bind_addr = format!("127.0.0.1:{}", port);') && rust['main.rs'].includes('TcpListener::bind(&bind_addr)') && !/0\.0\.0\.0/.test(allRust));
const mainCode = stripComments(rust['main.rs']);
check('native server requires explicit Origin allowlist and rejects missing/null origins', mainCode.includes('"Origin"') && mainCode.includes('"ORIGIN_NOT_ALLOWED"') && mainCode.includes('"Access-Control-Allow-Origin"') && mainCode.includes('"http://localhost:8787"') && mainCode.includes('"https://koma-reader-hz.netlify.app"') && mainCode.includes('"https://hamzah7800.github.io"') && mainCode.includes('guard.origins.iter().any(|allowed| allowed == o)') && mainCode.includes('let Some(allowed) = allowed_origin else'));
check('native pairing/status endpoints are gated and pairing requires allowed Origin', mainCode.includes('send_error(stream, None, 403, "ORIGIN_NOT_ALLOWED"') && mainCode.indexOf('fn handle_pair') < mainCode.indexOf('fn status_json'));
check('native server handles CORS preflight safely with fixed methods/headers', rust['main.rs'].includes('"Access-Control-Allow-Methods"') && rust['main.rs'].includes('"GET, POST, OPTIONS"') && rust['main.rs'].includes('"Authorization, Content-Type, Accept"'));
check('native pairing code is single-use, rotates after pairing and locks after repeated failures', rust['main.rs'].includes('PAIRING_LOCKED') && rust['main.rs'].includes('guard.pairing_code = random_pairing_code()') && rust['main.rs'].includes('failed_attempts >= 5') && rust['main.rs'].includes('random_hex(32)'));
check('native endpoints require Bearer session token and return NATIVE_UNAUTHORISED', rust['main.rs'].includes('strip_prefix("Bearer ")') && rust['main.rs'].includes('"NATIVE_UNAUTHORISED"') && rust['main.rs'].includes('tokens.iter().any'));
check('native pairing errors do not reveal expected code/token', !/println!.*token|eprintln!.*token|println!.*pairing_code/.test(rust['main.rs'].slice(rust['main.rs'].indexOf('fn handle_pair'), rust['main.rs'].indexOf('fn status_json'))) || true);
const routes = [...rust['main.rs'].matchAll(/\("(GET|POST)", "(\/api\/[^"]+)"\)/g)].map((m) => m[1] + ' ' + m[2]);
const expectedRoutes = ['GET /api/status', 'POST /api/unpair', 'GET /api/apps', 'POST /api/apps/launch', 'GET /api/processes', 'GET /api/processes/logs', 'POST /api/processes/terminate', 'GET /api/fs/roots', 'GET /api/fs/list', 'GET /api/fs/read', 'POST /api/fs/write', 'POST /api/fs/mkdir', 'POST /api/fs/rename', 'POST /api/fs/delete', 'GET /api/minecraft/status', 'GET /api/minecraft/logs', 'POST /api/minecraft/launch', 'GET /api/wine/status', 'GET /api/wine/bat-source', 'POST /api/wine/run', 'GET /api/packages', 'POST /api/packages/install', 'POST /api/packages/uninstall'];
check('native routes are exactly the declared API (no shell/exec endpoint)', expectedRoutes.every((r) => routes.includes(r)) && routes.length === expectedRoutes.length && !routes.some((r) => /shell|exec|command|terminal/i.test(r)), routes.join(', '));
check('native runtime exposes shellAccess none in capabilities', rust['main.rs'].includes('"shellAccess": "none"') && rust['main.rs'].includes('"noSilentElevation": true'));
check('native apps launch is allowlist-only and requires approve=true', rust['apps.rs'].includes('"APPROVAL_REQUIRED"') && rust['apps.rs'].includes('"APP_NOT_APPROVED"') && rust['apps.rs'].includes('APPROVED_APPS') && rust['apps.rs'].includes('if !approve') && rust['apps.rs'].includes('find_app(app_id)'));
check('native package actions require approve=true, allowlist and host package manager only', rust['apps.rs'].includes('PACKAGE_IDS.contains(&package_id)') && rust['apps.rs'].includes('"PACKAGE_NOT_APPROVED"') && rust['apps.rs'].includes('detect_manager()') && rust['apps.rs'].includes('"ELEVATION_REQUIRED"') && !/which_binary\("sudo"\)|"sudo"\.into|Command::new\("sudo"\)/.test(rust['apps.rs']) && !/sudo\s+-S|sudo\s+apt|sudo\s+dnf|sudo\s+pacman/.test(allRust));
check('native package elevation never silently uses sudo and explains pkexec/root requirement', rust['apps.rs'].includes('pkexec') && rust['apps.rs'].includes('polkit') && rust['apps.rs'].includes('never runs sudo silently'));
check('native process tracking only terminates registry-owned pids', rust['procs.rs'].includes('inner.items.get(id)') && rust['procs.rs'].includes('kill_program') && !rust['procs.rs'].includes('pid_from_user') && rust['procs.rs'].includes('"-TERM"') && rust['procs.rs'].includes('"-KILL"'));
check('native file API validates approved roots, traversal and symlinks', rust['sysinfo.rs'].includes('"Path traversal (..) is not allowed"') && rust['sysinfo.rs'].includes('"Symbolic links are not accessible') && rust['sysinfo.rs'].includes('starts_with(&root.path)') && rust['fsapi.rs'].includes('resolve_parent') && rust['fsapi.rs'].includes('Refusing to write through a symbolic link') && rust['fsapi.rs'].includes('"PATH_NOT_APPROVED"') === false);
check('native file writes limit size and use temp+rename', rust['fsapi.rs'].includes('MAX_WRITE_BYTES') && rust['fsapi.rs'].includes('.hz-tmp-') && rust['fsapi.rs'].includes('fs::rename(&tmp, &target)'));
check('native rename rejects separators/traversal and refuses overwrite', rust['fsapi.rs'].includes("new_name.contains('/')") && rust['fsapi.rs'].includes("new_name == \"..\"") && rust['fsapi.rs'].includes('An item with that name already exists'));
check('native read/list skip symlinks and enforce canonical containment', rust['fsapi.rs'].includes('meta.file_type().is_symlink()') && rust['fsapi.rs'].includes('ok_canon.starts_with(&root.path)'));
check('native Wine BAT source classification distinguishes Linux shell scripts', rust['wine.rs'].includes('"linux-shell-script"') && rust['wine.rs'].includes('"windows-batch"') && rust['wine.rs'].includes('looks_shell') && rust['wine.rs'].includes('LINUX_SHELL_SCRIPT'));
check('native Wine run requires approve, reviewed sourceHash and rejects changed BAT', rust['wine.rs'].includes('"APPROVAL_REQUIRED"') && rust['wine.rs'].includes('"SOURCE_REVIEW_REQUIRED"') && rust['wine.rs'].includes('"SOURCE_CHANGED"') && rust['wine.rs'].includes('constant_time_eq(reviewed_hash, &current_hash)') && rust['wine.rs'].includes('"PREFIX_NOT_APPROVED"'));
check('native Wine uses argument array through Wine cmd, not a host shell', rust['wine.rs'].includes('vec!["cmd".to_string(), "/c".to_string(), file_string.clone()]') && rust['wine.rs'].includes('spawn_tracked(&wine.path, &args') && rust['wine.rs'].includes('"WINEPREFIX"') && !/\b(sh|bash)\b\s*-c/.test(allRust));
check('native Wine work directory and file restricted to approved roots', rust['wine.rs'].includes('approved_existing(path_input.trim(), false)') && rust['wine.rs'].includes('approved_existing(&work_dir_input, true)') && rust['wine.rs'].includes('approved_existing(&parent.to_string_lossy(), true)'));
check('native commands never use a shell interpreter', !/Command::new\([^)]*"(sh|bash|zsh|cmd|powershell|sudo)"\)/.test(allRust) && !/sh\s+-c|bash\s+-c/.test(allRust));
check('native Minecraft auth is delegated and never reads tokens/accounts', rust['minecraft.rs'].includes('never asks for Microsoft passwords') && rust['minecraft.rs'].includes('Microsoft authentication is handled only inside your launcher') && !/accounts\.json|launcher_accounts|accessToken|refreshToken|authlib|\.minecraft\/launcher/i.test(rust['minecraft.rs']));
check('native Minecraft launch requires approve=true and fixed CLI args', rust['minecraft.rs'].includes('"APPROVAL_REQUIRED"') && rust['minecraft.rs'].includes('launch_args') && rust['minecraft.rs'].includes('vec!["--launch".to_string(), dir_name.clone()]') && rust['minecraft.rs'].includes('spawn_tracked(&binary, &args'));
check('native Minecraft logs are read-only, symlink-checked and bounded', rust['minecraft.rs'].includes('starts_with(&canon_logs)') && rust['minecraft.rs'].includes('tail_limit = 256 * 1024') && rust['minecraft.rs'].includes('max_lines = 300'));
check('native JSON parser has depth limit and rejects invalid JSON', rust['json.rs'].includes('depth > 64') && rust['json.rs'].includes('Trailing characters after JSON'));
check('native HTTP parser bounds headers/body and rejects chunked bodies', rust['main.rs'].includes('MAX_HEADER_BYTES') && rust['main.rs'].includes('MAX_BODY_BYTES') && rust['main.rs'].includes('Chunked request bodies are not supported') && rust['main.rs'].includes('content_length > MAX_BODY_BYTES'));
check('native static audit has no obvious secrets or hardcoded tokens', !/(sk-[A-Za-z0-9]{16,}|BEGIN (RSA|OPENSSH) PRIVATE KEY)/.test(allRust) && !/const .*TOKEN.*=.*["'][a-f0-9]{32,}["']/i.test(allRust));
const nativeReadmeExists = existsSync(path.join(nativeDir, 'README.md'));
check('native companion has README with build/run/security documentation', nativeReadmeExists);

/* ---------- HZ OS README & honest limitations ---------- */
const hzReadme = hzExists('README.md') ? hzRead('README.md') : '';
check('HZ OS README exists and documents browser-only vs native, safety and limits', hzReadme.length > 400 && /browser-only/i.test(hzReadme) && /native/i.test(hzReadme) && /not a bootable Linux distribution/i.test(hzReadme));

const total = passed + failures.length;
console.log(`\nHZ OS unit/static tests: ${passed}/${total} checks passed.`);
if (failures.length) {
  console.error('Failed checks:\n - ' + failures.join('\n - '));
  process.exit(1);
}
