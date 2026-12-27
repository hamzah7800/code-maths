// Real benchmark for the Web Proxy 13.1 request/rendering pipeline.
//
// What is measured:
//  - Browser navigations through Chromium for direct upstream, proxy with rewriting and proxy
//    cache enabled, and proxy with rewriting and proxy cache disabled.
//  - Cold (proxy/server cache reset + fresh browser context) and warm (same browser context,
//    no reset) samples separately.
//  - Desktop condition and throttled mobile condition (Slow 4G + 4x CPU slowdown).
//  - A separate HTTP-level comparison of proxy rewritten vs proxy raw/no-rewrite where safely
//    possible. Raw HTML is not a valid rendered navigation (relative URLs would resolve against
//    the proxy origin), so it is measured as a document fetch only.
//
// Browser HTTP cache is disabled with CDP for every navigation sample so proxy/server cache
// effects are isolated from the browser's own cache.
//
// Run: node scripts/benchmark-proxy.mjs [--json] [--samples=5] [--mobile-samples=3]
//      [--devices=desktop,mobile] [--modes=direct,proxy-cache-on,proxy-cache-off]
//      [--sites=example,wikipedia,...] [--timeout=30000] [--skip-http] [--quiet]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Map();
for (const arg of process.argv.slice(2)) {
  if (!arg.startsWith('--')) continue;
  const eq = arg.indexOf('=');
  if (eq === -1) args.set(arg.slice(2), '1');
  else args.set(arg.slice(2, eq), arg.slice(eq + 1));
}
const jsonMode = args.has('json');
const quiet = args.has('quiet');
const timeout = Number(args.get('timeout')) || 30000;
const desktopSamples = Math.max(1, Number(args.get('samples')) || 5);
const mobileSamples = Math.max(1, Number(args.get('mobile-samples')) || 3);
const portNormal = Number(process.env.BENCHMARK_PORT) || 8794;
const portNoCache = portNormal + 1;
const BASE_NORMAL = `http://127.0.0.1:${portNormal}`;
const BASE_NOCACHE = `http://127.0.0.1:${portNoCache}`;

const ALL_SITES = [
  { id: 'example', label: 'Example.com', url: 'https://example.com/' },
  { id: 'wikipedia', label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Web_browser' },
  { id: 'archive', label: 'Archive.org', url: 'https://archive.org/' },
  { id: 'js-heavy', label: 'JS-heavy (Vue docs)', url: 'https://vuejs.org/guide/introduction.html' },
  { id: 'css-heavy', label: 'CSS-heavy (Bootstrap album)', url: 'https://getbootstrap.com/docs/5.3/examples/album/' },
  { id: 'image-heavy', label: 'Image-heavy (Wikimedia Commons)', url: 'https://commons.wikimedia.org/wiki/Main_Page' },
  { id: 'many-resources', label: 'Many resources (Wikipedia portal)', url: 'https://www.wikipedia.org/' }
];
const siteFilter = args.get('sites') ? new Set(args.get('sites').split(',').map((s) => s.trim()).filter(Boolean)) : null;
const sites = siteFilter ? ALL_SITES.filter((s) => siteFilter.has(s.id)) : ALL_SITES;
if (!sites.length) throw new Error('No benchmark sites matched --sites');
const modeFilter = args.get('modes') ? new Set(args.get('modes').split(',').map((s) => s.trim()).filter(Boolean)) : null;
const modes = (modeFilter ? ['direct', 'proxy-cache-on', 'proxy-cache-off'].filter((m) => modeFilter.has(m)) : ['direct', 'proxy-cache-on', 'proxy-cache-off']);
const deviceFilter = args.get('devices') ? new Set(args.get('devices').split(',').map((s) => s.trim()).filter(Boolean)) : null;
const deviceIds = (deviceFilter ? ['desktop', 'mobile'].filter((d) => deviceFilter.has(d)) : ['desktop', 'mobile']);

const MOBILE_THROTTLE = {
  latencyMs: 150,
  downloadKbps: 1600,
  uploadKbps: 750,
  cpuSlowdown: 4
};

const round = (n) => Math.round(n * 10) / 10;
const log = (...parts) => { if (!quiet) console.error(...parts); };

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  const value = sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo);
  return round(value);
}

function summarize(samples) {
  const ok = samples.filter((s) => s.ok).map((s) => s.ms).sort((a, b) => a - b);
  const failed = samples.filter((s) => !s.ok);
  return {
    n: samples.length,
    ok: ok.length,
    failures: failed.length,
    failureMessages: [...new Set(failed.map((s) => s.error).filter(Boolean))].slice(0, 3),
    medianMs: percentile(ok, 0.5),
    p95Ms: percentile(ok, 0.95),
    minMs: ok.length ? round(ok[0]) : null,
    maxMs: ok.length ? round(ok[ok.length - 1]) : null,
    samples
  };
}

function proxyUrl(base, target, raw = false) {
  return `${base}/api/web?url=${encodeURIComponent(target)}`;
}

async function waitForServer(base) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/web?health=1`);
      if (res.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`Proxy benchmark server ${base} did not start`);
}

function startServer(port, extraEnv) {
  const child = spawn(process.execPath, ['proxy-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += String(chunk); });
  child.stderr.on('data', (chunk) => { output += String(chunk); });
  return { child, getOutput: () => output };
}

async function stopServer(server) {
  if (!server || !server.child || server.child.killed) return;
  try { server.child.kill(); } catch {}
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 1500);
    server.child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

async function resetProxyCache(base) {
  const res = await fetch(`${base}/api/web?__benchmark_reset=1`, { method: 'POST' });
  if (!res.ok) throw new Error(`benchmark reset failed: HTTP ${res.status}`);
}

function chromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || undefined;
}

function contextOptions(deviceId) {
  if (deviceId === 'mobile') {
    const device = devices['Pixel 7'] || devices['Moto G4'];
    const opts = { ...device };
    delete opts.defaultBrowserType;
    return opts;
  }
  return { viewport: { width: 1365, height: 768 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false };
}

async function preparePage(context, deviceId) {
  const page = await context.newPage();
  page.on('dialog', (dialog) => { dialog.dismiss().catch(() => {}); });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  // Isolate proxy/server cache from the browser's own HTTP cache for all samples.
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (deviceId === 'mobile') {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: MOBILE_THROTTLE.latencyMs,
      downloadThroughput: Math.round(MOBILE_THROTTLE.downloadKbps * 1024 / 8),
      uploadThroughput: Math.round(MOBILE_THROTTLE.uploadKbps * 1024 / 8),
      connectionType: 'cellular4g'
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: MOBILE_THROTTLE.cpuSlowdown });
  }
  return { page, cdp };
}

async function navigate(page, url) {
  const started = performance.now();
  let status = null;
  let error = null;
  try {
    const response = await page.goto(url, { waitUntil: 'load', timeout });
    status = response ? response.status() : null;
    if (status != null && status >= 400) error = `HTTP ${status}`;
  } catch (err) {
    error = String(err && err.message ? err.message : err).split('\n')[0].slice(0, 200);
  }
  return { ms: round(performance.now() - started), ok: !error, status, error };
}

async function runBrowserMode(browser, deviceId, mode, site, sampleCount) {
  const cold = [];
  const warm = [];
  const base = mode === 'proxy-cache-off' ? BASE_NOCACHE : BASE_NORMAL;
  const url = mode === 'direct' ? site.url : proxyUrl(base, site.url);
  for (let i = 0; i < sampleCount; i += 1) {
    const context = await browser.newContext(contextOptions(deviceId));
    let page;
    try {
      const prepared = await preparePage(context, deviceId);
      page = prepared.page;
      if (mode === 'proxy-cache-on' || mode === 'proxy-cache-off') {
        await resetProxyCache(base);
      }
      cold.push(await navigate(page, url));
      warm.push(await navigate(page, url));
    } catch (err) {
      const message = String(err && err.message ? err.message : err).split('\n')[0].slice(0, 200);
      cold.push({ ms: 0, ok: false, status: null, error: message });
      warm.push({ ms: 0, ok: false, status: null, error: message });
    } finally {
      try { await page?.close(); } catch {}
      try { await context.close(); } catch {}
    }
    log(`  ${deviceId}/${mode}/${site.id} sample ${i + 1}/${sampleCount}: cold=${cold[cold.length - 1].ms}ms${cold[cold.length - 1].ok ? '' : ' (failed)'} warm=${warm[warm.length - 1].ms}ms${warm[warm.length - 1].ok ? '' : ' (failed)'}`);
  }
  return { cold: summarize(cold), warm: summarize(warm) };
}

async function httpDocumentFetch(base, site, raw) {
  const started = performance.now();
  let status = null;
  try {
    const headers = { 'accept-encoding': 'identity' };
    if (raw) headers['x-cm-proxy-benchmark-mode'] = 'raw';
    const res = await fetch(proxyUrl(base, site.url), { headers, signal: AbortSignal.timeout(timeout) });
    status = res.status;
    const body = await res.arrayBuffer();
    return { ms: round(performance.now() - started), ok: res.ok && status < 400, status, bytes: body.byteLength, error: res.ok ? null : `HTTP ${status}`, proxyMs: Number(res.headers.get('x-proxy-time-ms') || 0) };
  } catch (err) {
    return { ms: round(performance.now() - started), ok: false, status, bytes: 0, error: String(err && err.message ? err.message : err).slice(0, 200) };
  }
}

async function runHttpCompare(site, sampleCount) {
  const rawSamples = [];
  const rewrittenSamples = [];
  for (let i = 0; i < sampleCount; i += 1) {
    await resetProxyCache(BASE_NORMAL);
    const raw = await httpDocumentFetch(BASE_NORMAL, site, true);
    rawSamples.push(raw);
    await resetProxyCache(BASE_NORMAL);
    const rewritten = await httpDocumentFetch(BASE_NORMAL, site, false);
    rewrittenSamples.push(rewritten);
  }
  return {
    rawNoRewrite: summarize(rawSamples),
    rewritten: summarize(rewrittenSamples)
  };
}

function printTable(report) {
  console.log(`Web Proxy benchmark at ${report.measuredAt}`);
  console.log(`Chrome: ${report.chrome}; samples: desktop=${report.samples.desktop}, mobile=${report.samples.mobile}`);
  console.log('Browser HTTP cache disabled for every navigation sample; mobile uses Slow 4G + 4x CPU slowdown.');
  console.log('');
  const header = ['Site', 'Device', 'Mode', 'Cold ok/n median/p95 ms', 'Warm ok/n median/p95 ms'];
  const rows = [header];
  for (const deviceId of deviceIds) {
    for (const site of sites) {
      for (const mode of modes) {
        const entry = report.browser[deviceId]?.[mode]?.[site.id];
        if (!entry) continue;
        rows.push([
          site.id, deviceId, mode,
          `${entry.cold.ok}/${entry.cold.n} ${entry.cold.medianMs ?? '—'}/${entry.cold.p95Ms ?? '—'}`,
          `${entry.warm.ok}/${entry.warm.n} ${entry.warm.medianMs ?? '—'}/${entry.warm.p95Ms ?? '—'}`
        ]);
      }
    }
  }
  const widths = header.map((_, idx) => Math.max(...rows.map((row) => String(row[idx]).length)));
  for (const row of rows) {
    console.log(row.map((cell, idx) => String(cell).padEnd(widths[idx])).join('  '));
  }
  if (report.http) {
    console.log('');
    console.log('HTTP document fetch comparison (no browser, browser cache not involved; raw = no rewriting, fetch only):');
    const httpRows = [['Site', 'Raw ok/n median/p95 ms', 'Rewritten ok/n median/p95 ms', 'Raw bytes', 'Rewritten bytes']];
    for (const site of sites) {
      const entry = report.http[site.id];
      if (!entry) continue;
      const rawBytes = entry.rawNoRewrite.samples.find((s) => s.ok)?.bytes ?? '—';
      const rewrittenBytes = entry.rewritten.samples.find((s) => s.ok)?.bytes ?? '—';
      httpRows.push([
        site.id,
        `${entry.rawNoRewrite.ok}/${entry.rawNoRewrite.n} ${entry.rawNoRewrite.medianMs ?? '—'}/${entry.rawNoRewrite.p95Ms ?? '—'}`,
        `${entry.rewritten.ok}/${entry.rewritten.n} ${entry.rewritten.medianMs ?? '—'}/${entry.rewritten.p95Ms ?? '—'}`,
        rawBytes, rewrittenBytes
      ]);
    }
    const hw = httpRows[0].map((_, idx) => Math.max(...httpRows.map((row) => String(row[idx]).length)));
    for (const row of httpRows) console.log(row.map((cell, idx) => String(cell).padEnd(hw[idx])).join('  '));
  }
  const allFailures = [];
  for (const deviceId of deviceIds) {
    for (const mode of modes) {
      for (const site of sites) {
        const entry = report.browser[deviceId]?.[mode]?.[site.id];
        if (!entry) continue;
        for (const [phase, summary] of [['cold', entry.cold], ['warm', entry.warm]]) {
          if (summary.failures) allFailures.push(`${deviceId}/${mode}/${site.id}/${phase}: ${summary.failureMessages.join('; ') || 'failed'}`);
        }
      }
    }
  }
  if (allFailures.length) {
    console.log('');
    console.log('Failed samples (excluded from median/p95, not counted as successful loads):');
    for (const line of allFailures) console.log('  ' + line);
  }
}

async function main() {
  const normalServer = startServer(portNormal, { WEB_PROXY_BENCHMARK: '1' });
  const noCacheServer = startServer(portNoCache, { WEB_PROXY_BENCHMARK: '1', WEB_PROXY_BENCHMARK_DISABLE_CACHE: '1' });
  let browser = null;
  try {
    await Promise.all([waitForServer(BASE_NORMAL), waitForServer(BASE_NOCACHE)]);
    const executablePath = chromeExecutable();
    browser = await chromium.launch({ headless: true, executablePath, args: ['--no-first-run', '--no-default-browser-check'] });
    const report = {
      measuredAt: new Date().toISOString(),
      mode: 'normal proxy-server.mjs (local loopback)',
      chrome: browser.version(),
      methodology: {
        browserHttpCache: 'disabled via CDP Network.setCacheDisabled for every sample',
        cold: 'fresh browser context + proxy cache reset (POST __benchmark_reset) before navigation',
        warm: 'second navigation in the same browser context without reset',
        direct: 'browser navigates straight to the upstream URL',
        'proxy-cache-on': 'browser navigates to /api/web?url=... with rewriting and in-memory proxy cache enabled',
        'proxy-cache-off': 'same proxy with WEB_PROXY_BENCHMARK_DISABLE_CACHE=1',
        rawNoRewrite: 'HTTP document fetch with X-CM-Proxy-Benchmark-Mode: raw on the local benchmark server (WEB_PROXY_BENCHMARK=1); raw HTML is not a valid rendered navigation',
        note: 'Times are real local loopback measurements including upstream network time. No WARP measurements are included.'
      },
      samples: { desktop: desktopSamples, mobile: mobileSamples },
      throttle: { mobile: MOBILE_THROTTLE },
      sites: sites.map(({ id, label, url }) => ({ id, label, url })),
      browser: {},
      http: {}
    };
    const httpSamples = Math.min(desktopSamples, 5);

    for (const deviceId of deviceIds) {
      const sampleCount = deviceId === 'mobile' ? mobileSamples : desktopSamples;
      report.browser[deviceId] = {};
      for (const mode of modes) {
        report.browser[deviceId][mode] = {};
        for (const site of sites) {
          report.browser[deviceId][mode][site.id] = await runBrowserMode(browser, deviceId, mode, site, sampleCount);
        }
      }
    }
    if (!args.has('skip-http')) {
      for (const site of sites) {
        report.http[site.id] = await runHttpCompare(site, httpSamples);
      }
    }
    if (jsonMode) console.log(JSON.stringify(report, null, 2));
    else printTable(report);
  } finally {
    try { await browser?.close(); } catch {}
    await stopServer(normalServer);
    await stopServer(noCacheServer);
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
