import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import handler, {
  __setTransportForTests,
  __setDnsLookupForTests,
  __resetProxyInternalState
} from '../netlify/functions/web.mjs';

// Web Proxy 12.0 JavaScript rewrite regression tests.
// Every transformed module is parsed with Node's real parser (node --check) as well as asserted
// for the exact expression structure, so a browser SyntaxError like the Archive.org regression
// cannot pass silently.
const BASE = 'https://koma-reader-hz.netlify.app/api/web';
const enc = (u) => encodeURIComponent(u);
const px = (u) => `${BASE}?url=${enc(u)}`;
const sources = new Map();

__setDnsLookupForTests(async (host) => {
  if (host === 'example.com' || host === 'archive.org' || host === 'cdn.example') return [{ address: '93.184.216.34', family: 4 }];
  const error = new Error('ENOTFOUND ' + host);
  error.code = 'ENOTFOUND';
  throw error;
});

__setTransportForTests(async (spec) => {
  const url = new URL(spec.url);
  const key = url.origin + url.pathname;
  const source = sources.get(key);
  if (source == null) return new Response('not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  return new Response(source, {
    status: 200,
    headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' }
  });
});

function assertParses(code, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-proxy-js-'));
  const file = path.join(dir, 'fixture.mjs');
  fs.writeFileSync(file, code, 'utf8');
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    const detail = String((error && error.stderr) || (error && error.message) || error).slice(0, 1200);
    throw new Error(label + ' transformed JavaScript does not parse:\n' + detail);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

let caseSeq = 0;
async function transform(origin, pathName, source) {
  caseSeq += 1;
  const target = origin + pathName;
  sources.set(origin + pathName, source);
  __resetProxyInternalState();
  const res = await handler(new Request(BASE + '?url=' + encodeURIComponent(target)), { ip: '127.0.0.' + (80 + (caseSeq % 100)) });
  assert.equal(res.status, 200, 'proxy status for ' + target);
  const code = await res.text();
  return { code, res };
}

function helperFrom(code) {
  const match = /var __cmProxyResolveDynamicImport_12_0=([\s\S]*?);\n/.exec(code);
  assert.ok(match, 'dynamic helper is present');
  return new Function('return ' + match[1])();
}

async function main() {
  // ---------- Archive.org bundle structure (exact minified pattern) ----------
  {
    const source = `const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["offshoot_assets/staff-only-notice-C-wlnRyt.js","offshoot_assets/vendor-lit--ql4vofZ.js"])))=>i.map(i=>d[i]);
import{_ as e,b as t}from"./build-app-config-BSxnZYOp.js";
import"./vendor-topnav-LYoqFpYo.js";
const a=()=>i(()=>import(\`./staff-only-notice-C-wlnRyt.js\`),__vite__mapDeps([0,1]));
const b=()=>i(()=>import(\`./login-page-B4Pdawj7.js\`).then(e=>e.t),__vite__mapDeps([1]));
export{a,b};`;
    const { code } = await transform('https://archive.org', '/offshoot_assets/main-CPatrlv9.js', source);
    assertParses(code, 'Archive.org bundle');
    assert.ok(code.includes(`from"${px('https://archive.org/offshoot_assets/build-app-config-BSxnZYOp.js')}"`), 'static import is proxied');
    assert.ok(code.includes(`import"${px('https://archive.org/offshoot_assets/vendor-topnav-LYoqFpYo.js')}"`), 'side-effect import is proxied');
    assert.ok(code.includes(`import("${px('https://archive.org/offshoot_assets/staff-only-notice-C-wlnRyt.js')}")`), 'backtick lazy import is proxied');
    assert.ok(code.includes(`import("${px('https://archive.org/offshoot_assets/login-page-B4Pdawj7.js')}").then(e=>e.t)`), 'chained .then stays after the proxied import');
    assert.ok(!code.includes(`import(${px('https://archive.org/offshoot_assets/staff-only-notice-C-wlnRyt.js')}))`), 'no extra closing parenthesis is added');
    assert.ok(code.includes('"offshoot_assets/staff-only-notice-C-wlnRyt.js"'), 'Vite dependency map strings remain intact for the preload helper');
    assert.ok(!code.includes('__cmProxyResolveDynamicImport_12_0'), 'plain backtick imports do not need the runtime helper');
  }

  // ---------- Computed dynamic imports: parens, nesting, chaining, optional chaining ----------
  {
    const source = `const lazy = import('./lazy-' + name + '.js').then(m => m.default).catch(() => null);
const tpl = import(\`./tpl-\${id}.js\`, { with: { type: 'javascript' } });
const cond = import(flag ? import('./a.js') : import('./b.js'));
const nested = import(import(prefix + './inner.js'));
const grouped = import((('./grouped.js')));
const optional = obj?.loader?.(import('./optional.js'));
const notImport = obj?.import('./property.js');
export { lazy, tpl, cond, nested, grouped, optional, notImport };`;
    const { code } = await transform('https://example.com', '/nested.js', source);
    assertParses(code, 'nested/computed dynamic imports');
    assert.ok(code.includes("import(__cmProxyResolveDynamicImport_12_0(('./lazy-' + name + '.js'), \"https://example.com/nested.js\"))"), 'computed import keeps its expression and closing parenthesis');
    assert.ok(code.includes(`).then(m => m.default).catch(() => null)`), 'chained .then().catch() stays attached');
    assert.ok(code.includes(`import(__cmProxyResolveDynamicImport_12_0((\`./tpl-\${id}.js\`), "https://example.com/nested.js"), { with: { type: 'javascript' } })`), 'interpolated template import keeps options');
    assert.ok(code.includes(`import('${px('https://example.com/a.js')}')`) && code.includes(`import('${px('https://example.com/b.js')}')`), 'nested dynamic imports are proxied');
    assert.ok(code.includes(`const optional = obj?.loader?.(import('${px('https://example.com/optional.js')}'))`), 'optional chaining/callback structure is preserved');
    assert.ok(code.includes(`obj?.import('./property.js')`), 'a property named import is not rewritten');
    const helper = helperFrom(code);
    assert.equal(helper('./rel.js', 'https://example.com/dir/main.js'), px('https://example.com/dir/rel.js'), 'helper resolves relative specifiers');
    assert.equal(helper('https://cdn.example/x.js', 'https://example.com/main.js'), px('https://cdn.example/x.js'), 'helper preserves absolute URLs');
    assert.equal(helper(BASE + '?url=' + enc('https://example.com/already.js'), 'https://example.com/main.js'), BASE + '?url=' + enc('https://example.com/already.js'), 'helper never double-proxies an already-proxied URL');
    assert.equal(helper('react', 'https://example.com/main.js'), 'react', 'helper leaves bare specifiers for import maps');
    assert.equal(helper('data:text/javascript,1', 'https://example.com/main.js'), 'data:text/javascript,1', 'helper leaves data URLs alone');
  }

  // ---------- Template-literal imports ----------
  {
    const source = `const plain = import(\`./plain.js\`);
const plainWithOptions = import(\`./plain-options.js\`, { with: { type: 'javascript' } });
const dynamic = import(\`./lazy-\${id}.js\`);
const text = \`import('./not-js.js') \${import('./inside.js')}\`;
export { plain, plainWithOptions, dynamic, text };`;
    const { code } = await transform('https://example.com', '/templates.js', source);
    assertParses(code, 'template imports');
    assert.ok(code.includes(`import("${px('https://example.com/plain.js')}")`), 'plain template import becomes a proxied string');
    assert.ok(code.includes(`import("${px('https://example.com/plain-options.js')}", { with: { type: 'javascript' } })`), 'plain template import preserves options');
    assert.ok(code.includes(`import(__cmProxyResolveDynamicImport_12_0((\`./lazy-\${id}.js\`), "https://example.com/templates.js"))`), 'interpolated template import resolves at runtime');
    assert.ok(code.includes("import('./not-js.js')"), 'plain template text is not rewritten');
    assert.ok(code.includes(`import('${px('https://example.com/inside.js')}')`), 'dynamic import inside a template expression is rewritten');
  }

  // ---------- Static imports, exports, import attributes, import.meta.url, cross-origin ----------
  {
    const source = `import a from './a.js';
import b from "/root.js";
import c from "https://cdn.example/lib.js";
import d from "//cdn.example/proto.js";
import './side.js';
import data from './data.json' with { type: 'json' };
import already from '${BASE}?url=${enc('https://example.com/already.js')}';
export * from './reexport.js';
export { x } from './named.js';
export const meta = import.meta.url;
export const fromTemplate = \`\${import.meta.url}/asset.js\`;
export { a, b, c, d, data, already };`;
    const { code } = await transform('https://example.com', '/statics.js', source);
    assertParses(code, 'static imports');
    for (const [spec, resolved] of [
      ['./a.js', 'https://example.com/a.js'],
      ['/root.js', 'https://example.com/root.js'],
      ['https://cdn.example/lib.js', 'https://cdn.example/lib.js'],
      ['//cdn.example/proto.js', 'https://cdn.example/proto.js'],
      ['./side.js', 'https://example.com/side.js'],
      ['./data.json', 'https://example.com/data.json'],
      ['./reexport.js', 'https://example.com/reexport.js'],
      ['./named.js', 'https://example.com/named.js']
    ]) {
      assert.ok(code.includes(`'${px(resolved)}'`) || code.includes(`"${px(resolved)}"`), 'specifier ' + spec + ' is proxied');
    }
    assert.ok(code.includes(`with { type: 'json' }`), 'import attribute syntax is preserved');
    assert.equal(code.split(px('https://example.com/already.js')).length - 1, 1, 'already-proxied URL is not proxied again');
    assert.ok(code.includes('"https://example.com/statics.js"'), 'import.meta.url becomes the upstream module URL');
    assert.ok(code.includes('`${"https://example.com/statics.js"}/asset.js`'), 'import.meta.url inside a template expression is replaced');
  }

  // ---------- Vite preload helper shapes ----------
  {
    const source = `const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/chunk-a.js","assets/style-a.css"])))=>i.map(i=>d[i]);
var scriptRel="modulepreload";
const assetsURL=function(dep){return "/"+dep};
function __vitePreload(baseModule,deps,importerUrl){
  const seen={};
  const links=deps.map(function(dep){
    const url=assetsURL(dep,importerUrl);
    if(url in seen) return;
    seen[url]=true;
    const link=document.createElement('link');
    link.rel=url.endsWith('.css')?'stylesheet':'modulepreload';
    link.href=url;
    document.head.appendChild(link);
  });
  return Promise.all(links).then(function(){return baseModule()});
}
const page=()=>__vitePreload(()=>import(\`./chunk-a.js\`),__vite__mapDeps([0,1]),import.meta.url);
export{page};`;
    const { code } = await transform('https://archive.org', '/offshoot_assets/loader.js', source);
    assertParses(code, 'Vite preload helper');
    assert.ok(code.includes(`import("${px('https://archive.org/offshoot_assets/chunk-a.js')}")`), 'Vite lazy chunk import is proxied');
    assert.ok(code.includes('"https://archive.org/offshoot_assets/loader.js"'), 'importer URL argument uses the upstream module URL');
    assert.ok(code.includes('"assets/chunk-a.js"') && code.includes('"assets/style-a.css"'), 'dependency map stays relative for the browser preload helper');
  }

  // ---------- Workers and importScripts ----------
  {
    const source = `importScripts('./w1.js', "/w2.js", 'https://cdn.example/w3.js', \`./w4.js\`, '${BASE}?url=${enc('https://example.com/w5.js')}');
const fake = "importScripts('./fake.js')";
self.addEventListener('install', () => importScripts('./after-listeners.js'));
export { fake };`;
    const { code } = await transform('https://example.com', '/worker.js', source);
    assertParses(code, 'worker importScripts');
    for (const target of ['https://example.com/w1.js', 'https://example.com/w2.js', 'https://cdn.example/w3.js', 'https://example.com/w4.js', 'https://example.com/after-listeners.js']) {
      assert.ok(code.includes(px(target)), 'importScripts argument ' + target + ' is proxied');
    }
    assert.equal(code.split(px('https://example.com/w5.js')).length - 1, 1, 'already-proxied importScripts argument is not wrapped twice');
    assert.ok(code.includes(`"importScripts('./fake.js')"`), 'importScripts inside a string is untouched');
  }

  // ---------- Fake imports in comments, strings and regex literals ----------
  {
    const source = `// import './comment.js'
/* import("./block-comment.js") */
const s = "import('./string.js')";
const t = 'from "./not-a-module.js"';
const re = /import\\('\\.\\/regex\\.js'\\)/g;
const tpl = \`text import('./template-text.js')\`;
import('./real.js');
export { s, t, re, tpl };`;
    const { code } = await transform('https://example.com', '/fakes.js', source);
    assertParses(code, 'fake imports');
    assert.ok(code.includes(`import('./real.js')`) === false && code.includes(px('https://example.com/real.js')), 'real import is proxied');
    assert.ok(code.includes("// import './comment.js'"), 'line comment untouched');
    assert.ok(code.includes(`/* import("./block-comment.js") */`), 'block comment untouched');
    assert.ok(code.includes(`"import('./string.js')"`), 'string untouched');
    assert.ok(code.includes(`'from "./not-a-module.js"'`), 'string with from untouched');
    assert.ok(code.includes("/import\\('\\.\\/regex\\.js'\\)/g"), 'regex untouched');
    assert.ok(code.includes("text import('./template-text.js')"), 'template text untouched');
  }

  // ---------- Minified side-effect imports and standalone "import" strings ----------
  {
    const source = `const actions=['import','export'];import"./side-effect.js";import/*c*/'./commented.js';export{actions};`;
    const { code } = await transform('https://example.com', '/minified-side-effect.js', source);
    assertParses(code, 'minified side effect import');
    assert.ok(code.includes(px('https://example.com/side-effect.js')), 'unspaced side-effect import is proxied');
    assert.ok(code.includes(px('https://example.com/commented.js')), 'side-effect import with comment is proxied');
    assert.ok(code.includes("const actions=['import','export'];"), 'standalone import string array is preserved');
  }

  // ---------- Malformed JavaScript never crashes the rewriter ----------
  {
    const { code, res } = await transform('https://example.com', '/malformed.js', "const broken = import('./x.js'\nconst unterminated = 'abc");
    assert.equal(res.status, 200);
    assert.ok(code.includes(px('https://example.com/x.js')), 'the valid literal in malformed input is still rewritten safely');
    assert.match(res.headers.get('x-proxy-rewrite') || '', /^js;rewrites=/);
  }

  console.log('Web Proxy 12.0 JavaScript rewrite tests passed: Archive.org bundle, nested/computed dynamic imports, .then/.catch chaining, optional chaining, template literals, static imports/exports with attributes, cross-origin and protocol-relative URLs, import.meta.url, Vite preload helpers, workers/importScripts, comments/strings/regex, already-proxied URLs and malformed input; every transformed fixture parsed with node --check.');
}

main().catch((error) => {
  console.error('Web Proxy JavaScript rewrite tests failed:', (error && error.stack) || error);
  process.exitCode = 1;
});
