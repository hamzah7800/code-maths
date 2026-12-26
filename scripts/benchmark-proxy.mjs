// Live benchmark for the existing web proxy. This script starts a private local proxy server on
// a test port, measures DNS resolution, TCP/TLS connection setup and proxy requests for HTML,
// CSS, JS, images, fonts, JSON, redirects, binary downloads and range requests. It never fakes
// WARP: the WARP gateway is measured separately when a real WARP host is available.
// Run: node scripts/benchmark-proxy.mjs [--json]
import { spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.BENCHMARK_PORT) || 8796;
const BASE = `http://127.0.0.1:${PORT}`;
const jsonMode = process.argv.includes('--json');

const targets = [
  { id: 'html', label: 'Wikipedia HTML', url: 'https://en.wikipedia.org/wiki/Web_browser' },
  { id: 'css', label: 'CSS', url: 'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css' },
  { id: 'js', label: 'JavaScript', url: 'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js' },
  { id: 'image', label: 'Image', url: 'https://en.wikipedia.org/static/images/icons/wikipedia.png' },
  { id: 'font', label: 'Font', url: 'https://fonts.gstatic.com/s/roboto/v30/KFOmCnqEu92Fr1Mu4mxK.woff2' },
  { id: 'json', label: 'JSON', url: 'https://httpbin.org/json' },
  { id: 'binary', label: 'Binary PDF', url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf' },
  { id: 'range', label: 'Range request', url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf', headers: { Range: 'bytes=0-99' } },
  { id: 'redirect', label: 'Redirect', url: 'https://httpbin.org/redirect/2' }
];

function time(fn) {
  const started = performance.now();
  return Promise.resolve().then(fn).then((value) => ({ ms: Math.round((performance.now() - started) * 10) / 10, value }));
}

async function connectTiming(hostname, port = 443) {
  const dns = await time(() => lookup(hostname, { all: true }));
  const address = dns.value[0] && dns.value[0].address;
  if (!address) return { dnsMs: dns.ms, connectMs: null };
  const tcp = await time(() => new Promise((resolve, reject) => {
    const socket = net.connect({ host: address, port });
    socket.setTimeout(8000);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('TCP timeout')); });
    socket.once('error', reject);
  })).catch(() => ({ ms: null }));
  const tls = await time(() => new Promise((resolve, reject) => {
    const req = https.request({ host: hostname, port, path: '/', method: 'HEAD', timeout: 12000 }, (res) => { res.resume(); resolve(res.statusCode || 0); });
    req.on('timeout', () => req.destroy(new Error('TLS timeout')));
    req.on('error', reject);
    req.end();
  })).catch(() => ({ ms: null }));
  return { dnsMs: dns.ms, connectMs: tcp.ms, httpsRequestMs: tls.ms };
}

async function proxyProbe(target, headers) {
  const started = performance.now();
  const res = await fetch(`${BASE}/api/web?url=${encodeURIComponent(target.url)}`, {
    headers: Object.assign({ 'accept-encoding': 'gzip, deflate, br' }, headers || {})
  });
  const buf = await res.arrayBuffer();
  return {
    clientMs: Math.round((performance.now() - started) * 10) / 10,
    status: res.status,
    proxyMs: Number(res.headers.get('x-proxy-time-ms') || 0),
    bytes: buf.byteLength,
    encoding: res.headers.get('content-encoding') || 'identity',
    type: (res.headers.get('content-type') || '').split(';')[0],
    cache: res.headers.get('x-proxy-cache') || '',
    redirects: res.headers.get('x-proxy-redirects') || '0',
    upstream: res.headers.get('x-upstream-status') || ''
  };
}

async function waitForServer() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/web?health=1`);
      if (res.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('Benchmark proxy server did not start');
}

async function main() {
  const server = spawn(process.execPath, ['proxy-server.mjs'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1' }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  server.stdout.on('data', (chunk) => { log += String(chunk); });
  server.stderr.on('data', (chunk) => { log += String(chunk); });
  try {
    await waitForServer();
    const network = {
      wikipedia: await connectTiming('en.wikipedia.org'),
      jsdelivr: await connectTiming('cdn.jsdelivr.net'),
      cloudflare: await connectTiming('www.cloudflare.com')
    };
    const results = [];
    for (const target of targets) {
      const cold = await proxyProbe(target, target.headers);
      const warm = await proxyProbe(target, target.headers);
      results.push({ id: target.id, label: target.label, url: target.url, cold, warm });
    }
    const output = {
      measuredAt: new Date().toISOString(),
      mode: 'normal proxy-server.mjs',
      note: 'Client times are local loopback measurements. proxyMs is the backend upstream request time. No WARP measurements are included.',
      network,
      results
    };
    if (jsonMode) {
      console.log(JSON.stringify(output, null, 2));
    } else {
      console.log('Normal proxy benchmark at ' + output.measuredAt);
      console.log('DNS/TCP/HTTPS network checks (direct):');
      for (const [name, value] of Object.entries(network)) {
        console.log(`  ${name}: dns ${value.dnsMs} ms, tcp ${value.connectMs ?? 'n/a'} ms, https HEAD ${value.httpsRequestMs ?? 'n/a'} ms`);
      }
      console.log('Proxy requests (cold / warm):');
      for (const row of results) {
        const c = row.cold;
        const w = row.warm;
        console.log(`  ${row.label}: cold ${c.clientMs} ms (proxy ${c.proxyMs} ms, HTTP ${c.status}, ${c.encoding}, ${c.bytes} B, cache ${c.cache}, redirects ${c.redirects}) | warm ${w.clientMs} ms (proxy ${w.proxyMs} ms, cache ${w.cache})`);
      }
    }
  } catch (error) {
    console.error('Benchmark failed:', error && error.stack ? error.stack : error);
    if (log) console.error(log.slice(-1500));
    process.exitCode = 1;
  } finally {
    try { server.kill(); } catch {}
  }
}

main();
