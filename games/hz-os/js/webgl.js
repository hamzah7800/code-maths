/* HZ OS 0.1 WebGL diagnostics and interactive 3D demo (WebGL 2 with WebGL 1 fallback).
 * Uses the real browser GPU where available; reports software rendering honestly; does not
 * assume a dedicated GPU and never spoofs driver strings. */
function round(n, digits = 2) { const p = 10 ** digits; return Math.round(n * p) / p; }

export function classifyRenderer(vendor, renderer) {
  const text = (String(vendor || '') + ' ' + String(renderer || '')).toLowerCase();
  if (!text.trim()) return { acceleration: 'unknown', reason: 'Renderer information is masked or unavailable' };
  if (/swiftshader|llvmpipe|softpipe|software rasterizer|software renderer|basic render driver|mesa offscreen|swangle/.test(text)) {
    return { acceleration: 'software', reason: 'Renderer string indicates software rasterization' };
  }
  if (/nvidia|geforce|quadro|amd|radeon|intel|iris|uhd|hd graphics|apple|mali|adreno|powervr|videocore|arc\b|gpu/.test(text)) {
    return { acceleration: 'hardware', reason: 'Renderer string indicates a hardware GPU; browser may still use software' };
  }
  return { acceleration: 'unknown', reason: 'Renderer string did not match a known hardware or software identifier' };
}

function probeContext(contextName) {
  const label = contextName === 'webgl2' ? 'WebGL 2' : 'WebGL 1';
  const report = { label, context: contextName, state: 'not tested', available: false, reason: '', vendor: '', renderer: '', acceleration: 'unknown', accelerationReason: '', version: '', glsl: '', maxTextureSize: 0 };
  try {
    if (typeof document === 'undefined') { report.state = 'unavailable'; report.reason = 'No document available'; return report; }
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 64;
    canvas.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;pointer-events:none';
    document.body.appendChild(canvas);
    const gl = canvas.getContext(contextName, { alpha: false, antialias: false, powerPreference: 'high-performance' });
    if (!gl) { report.state = 'blocked by browser'; report.reason = label + ' context creation returned null'; canvas.remove(); return report; }
    report.available = true; report.state = 'available';
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      report.vendor = String((dbg && gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) || gl.getParameter(gl.VENDOR) || '');
      report.renderer = String((dbg && gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
    } catch {}
    report.version = String(gl.getParameter(gl.VERSION) || '');
    report.glsl = String(gl.getParameter(gl.SHADING_LANGUAGE_VERSION) || '');
    report.maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE) || 0);
    const cls = classifyRenderer(report.vendor, report.renderer);
    report.acceleration = cls.acceleration; report.accelerationReason = cls.reason;
    try { const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext(); } catch {}
    canvas.remove();
  } catch (error) {
    report.state = 'failed'; report.reason = error && error.message ? error.message : String(error);
  }
  return report;
}

export function runGraphicsDiagnostics() {
  const webgl1 = probeContext('webgl');
  const webgl2 = probeContext('webgl2');
  return {
    checkedAt: new Date().toISOString(),
    tested: true,
    canvas2d: (() => {
      try {
        const c = document.createElement('canvas'); c.width = 16; c.height = 16;
        const ctx = c.getContext('2d');
        if (!ctx) return { state: 'blocked by browser', reason: '2D context returned null' };
        ctx.fillStyle = '#2f7cff'; ctx.fillRect(0, 0, 16, 16);
        const p = ctx.getImageData(4, 4, 1, 1).data;
        const ok = p[0] === 0x2f && p[1] === 0x7c && p[2] === 0xff;
        return { state: ok ? 'available' : 'failed', reason: ok ? '' : 'Pixel readback mismatch' };
      } catch (error) { return { state: 'failed', reason: String(error && error.message || error) }; }
    })(),
    webgl1, webgl2,
    summary: {
      acceleration: webgl2.acceleration !== 'unknown' ? webgl2.acceleration : webgl1.acceleration,
      webgl1: webgl1.state,
      webgl2: webgl2.state
    },
    notes: [
      'WebGL uses the real browser/GPU context where available; SwiftShader or llvmpipe are reported as software rendering.',
      'Animation frame FPS is measured over real rendered frames; it is not a benchmark of all games.',
      'Some managed devices disable WebGL or force software rendering.'
    ]
  };
}

const VERTEX_300 = `#version 300 es
in vec3 aPos;
in vec3 aColor;
uniform float uAngle;
out vec3 vColor;
out vec3 vPos;
void main() {
  float c = cos(uAngle), s = sin(uAngle);
  float x = aPos.x * c - aPos.z * s;
  float z = aPos.x * s + aPos.z * c;
  vPos = vec3(x, aPos.y, z);
  gl_Position = vec4(x * 0.75, aPos.y * 0.75, z * 0.75, 1.0);
  vColor = aColor;
}`;
const FRAGMENT_300 = `#version 300 es
precision mediump float;
in vec3 vColor;
in vec3 vPos;
out vec4 outColor;
void main() {
  float depth = clamp(vPos.z * 0.5 + 0.5, 0.0, 1.0);
  outColor = vec4(vColor * (0.55 + 0.45 * depth), 1.0);
}`;
const VERTEX_100 = `attribute vec3 aPos;
attribute vec3 aColor;
uniform float uAngle;
varying vec3 vColor;
varying vec3 vPos;
void main() {
  float c = cos(uAngle), s = sin(uAngle);
  float x = aPos.x * c - aPos.z * s;
  float z = aPos.x * s + aPos.z * c;
  vPos = vec3(x, aPos.y, z);
  gl_Position = vec4(x * 0.75, aPos.y * 0.75, z * 0.75, 1.0);
  vColor = aColor;
}`;
const FRAGMENT_100 = `precision mediump float;
varying vec3 vColor;
varying vec3 vPos;
void main() {
  float depth = clamp(vPos.z * 0.5 + 0.5, 0.0, 1.0);
  gl_FragColor = vec4(vColor * (0.55 + 0.45 * depth), 1.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('createShader failed');
  gl.shaderSource(shader, source); gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = String(gl.getShaderInfoLog(shader) || 'shader compile failed');
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function cubeData() {
  // Each face uses two triangles with distinct colours.
  const faces = [
    { c: [0.18, 0.49, 1.0], v: [[-1,-1,1],[1,-1,1],[1,1,1],[-1,-1,1],[1,1,1],[-1,1,1]] },
    { c: [0.1, 0.35, 0.85], v: [[1,-1,-1],[-1,-1,-1],[-1,1,-1],[1,-1,-1],[-1,1,-1],[1,1,-1]] },
    { c: [0.2, 0.65, 0.95], v: [[-1,1,-1],[-1,1,1],[1,1,1],[-1,1,-1],[1,1,1],[1,1,-1]] },
    { c: [0.08, 0.28, 0.65], v: [[-1,-1,-1],[-1,-1,1],[1,-1,1],[-1,-1,-1],[1,-1,1],[1,-1,-1]] },
    { c: [0.25, 0.55, 1.0], v: [[-1,-1,-1],[-1,1,-1],[-1,1,1],[-1,-1,-1],[-1,1,1],[-1,-1,1]] },
    { c: [0.15, 0.4, 0.9], v: [[1,-1,1],[1,1,1],[1,1,-1],[1,-1,1],[1,1,-1],[1,-1,-1]] }
  ];
  const out = [];
  for (const face of faces) for (const p of face.v) out.push(p[0], p[1], p[2], face.c[0], face.c[1], face.c[2]);
  return new Float32Array(out);
}

export function createWebGLDemo(canvas, callbacks = {}) {
  let gl = null;
  let program = null;
  let buffer = null;
  let vao = null;
  let contextName = '';
  let running = false;
  let disposed = false;
  let raf = 0;
  let angle = 0;
  let lastTime = 0;
  let frames = 0;
  let fps = 0;
  let lastFpsTime = 0;
  let error = '';
  let shaderInfo = 'not compiled';
  let contextLoss = { events: 0, restored: 0, state: 'not tested' };
  let location = -1;
  let loseExt = null;

  function buildProgram() {
    const isWebgl2 = contextName === 'webgl2';
    const vs = compile(gl, gl.VERTEX_SHADER, isWebgl2 ? VERTEX_300 : VERTEX_100);
    const fs = compile(gl, gl.FRAGMENT_SHADER, isWebgl2 ? FRAGMENT_300 : FRAGMENT_100);
    const next = gl.createProgram();
    gl.attachShader(next, vs); gl.attachShader(next, fs);
    gl.bindAttribLocation(next, 0, 'aPos'); gl.bindAttribLocation(next, 1, 'aColor');
    gl.linkProgram(next);
    gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(next, gl.LINK_STATUS)) {
      const log = String(gl.getProgramInfoLog(next) || 'program link failed');
      gl.deleteProgram(next);
      throw new Error(log);
    }
    if (program) gl.deleteProgram(program);
    program = next;
    buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, cubeData(), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    location = gl.getUniformLocation(program, 'uAngle');
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0.02, 0.05, 0.11, 1);
    shaderInfo = 'compiled';
  }

  function drawFrame(time) {
    if (!running || disposed || !gl) return;
    const isLost = typeof gl.isContextLost === 'function' && gl.isContextLost();
    if (!isLost) {
      if (!program) { try { buildProgram(); } catch (e) { error = e && e.message ? e.message : String(e); report(); running = false; return; } }
      const dt = lastTime ? Math.min(80, time - lastTime) : 16;
      lastTime = time;
      angle += dt * 0.0011;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(program);
      gl.uniform1f(location, angle);
      gl.drawArrays(gl.TRIANGLES, 0, 36);
      frames += 1;
    }
    if (!lastFpsTime) lastFpsTime = time;
    if (time - lastFpsTime >= 500) {
      fps = Math.round((frames * 1000 / (time - lastFpsTime)) * 10) / 10;
      frames = 0; lastFpsTime = time;
      report();
    }
    raf = requestAnimationFrame(drawFrame);
  }

  function report() {
    if (typeof callbacks.onStats === 'function') {
      callbacks.onStats({
        running, disposed, contextName, fps, error, shaderInfo,
        contextLost: Boolean(gl && gl.isContextLost && gl.isContextLost()),
        contextLoss: { ...contextLoss },
        renderer: gl ? String(gl.getParameter(gl.RENDERER) || '') : ''
      });
    }
  }

  function onLost(event) {
    event.preventDefault();
    contextLoss.events += 1;
    contextLoss.state = 'lost';
    program = null; buffer = null; vao = null;
    error = 'WebGL context lost. Restoration requested.';
    report();
  }
  function onRestored() {
    contextLoss.restored += 1;
    contextLoss.state = 'restored';
    error = '';
    try {
      // Rebuild all GL resources and verify the context is usable again.
      buildProgram();
      angle = 0;
      if (running && !raf) raf = requestAnimationFrame(drawFrame);
      callbacks.onRecovered && callbacks.onRecovered();
    } catch (e) {
      error = 'Context restored but renderer rebuild failed: ' + (e && e.message ? e.message : String(e));
    }
    report();
  }

  try {
    for (const name of ['webgl2', 'webgl', 'experimental-webgl']) {
      try {
        const ctx = canvas.getContext(name, { alpha: false, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
        if (ctx) { gl = ctx; contextName = name === 'experimental-webgl' ? 'webgl' : name; try { loseExt = gl.getExtension('WEBGL_lose_context'); } catch { loseExt = null; } break; }
      } catch {}
    }
    if (!gl) {
      error = 'WebGL is unavailable in this browser or device. A 2D canvas fallback is used.';
      return create2dFallback(canvas, callbacks);
    }
    canvas.addEventListener('webglcontextlost', onLost, false);
    canvas.addEventListener('webglcontextrestored', onRestored, false);
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) canvas.dataset.renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
    } catch {}
    buildProgram();
  } catch (e) {
    error = e && e.message ? e.message : String(e);
    return create2dFallback(canvas, callbacks);
  }

  function start() {
    if (disposed) return;
    if (!running) { running = true; lastTime = 0; lastFpsTime = 0; report(); raf = requestAnimationFrame(drawFrame); }
  }
  function stop() {
    running = false;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    report();
  }
  function contextLossExt() {
    if (loseExt) return loseExt;
    try { if (gl && !gl.isContextLost()) loseExt = gl.getExtension('WEBGL_lose_context'); } catch {}
    return loseExt;
  }
  function loseContext() {
    const ext = contextLossExt();
    if (!ext) { error = 'WEBGL_lose_context extension is unavailable; cannot force context loss in this browser.'; report(); return false; }
    try { ext.loseContext(); return true; } catch (e) { error = e && e.message ? e.message : String(e); report(); return false; }
  }
  function restoreContext() {
    // getExtension() returns null while the context is lost, so reuse the extension object captured at creation.
    const ext = contextLossExt();
    if (!ext) { error = 'WEBGL_lose_context extension is unavailable.'; report(); return false; }
    try { ext.restoreContext(); return true; } catch (e) { error = e && e.message ? e.message : String(e); report(); return false; }
  }
  function dispose() {
    if (disposed) return;
    disposed = true; running = false;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    canvas.removeEventListener('webglcontextlost', onLost, false);
    canvas.removeEventListener('webglcontextrestored', onRestored, false);
    try {
      if (program && gl) gl.deleteProgram(program);
      if (buffer && gl) gl.deleteBuffer(buffer);
      const ext = loseExt || (gl && gl.getExtension('WEBGL_lose_context'));
      if (ext) ext.loseContext();
    } catch {}
    program = null; buffer = null; gl = null; loseExt = null;
  }
  return { start, stop, loseContext, restoreContext, dispose, get contextName() { return contextName; }, get fps() { return fps; }, get error() { return error; } };
}

function create2dFallback(canvas, callbacks = {}) {
  const ctx = canvas.getContext('2d');
  let running = false, raf = 0, disposed = false, angle = 0, last = 0, frames = 0, fps = 0, lastFps = 0;
  const draw = (t) => {
    if (!running || disposed || !ctx) return;
    const w = canvas.width, h = canvas.height;
    ctx.fillStyle = '#040b18'; ctx.fillRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2, r = Math.min(w, h) * 0.22;
    for (let i = 0; i < 3; i += 1) {
      const a = angle + i * 2.094;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, r * 0.55, 0, Math.PI * 2);
      ctx.fillStyle = ['rgba(47,124,255,.72)', 'rgba(88,160,255,.48)', 'rgba(20,70,170,.7)'][i];
      ctx.fill();
    }
    const dt = last ? Math.min(80, t - last) : 16; last = t; angle += dt * 0.0011;
    frames += 1; if (!lastFps) lastFps = t;
    if (t - lastFps >= 500) { fps = Math.round(frames * 1000 / (t - lastFps) * 10) / 10; frames = 0; lastFps = t; report2d(); }
    raf = requestAnimationFrame(draw);
  };
  function report2d() {
    callbacks.onStats && callbacks.onStats({ running, disposed, contextName: 'canvas2d-fallback', fps, error: 'WebGL is unavailable; showing Canvas 2D fallback demo.', shaderInfo: 'n/a', contextLost: false, contextLoss: { events: 0, restored: 0, state: 'unavailable' }, renderer: 'Canvas 2D fallback' });
  }
  return {
    start() { if (disposed) return; running = true; report2d(); raf = requestAnimationFrame(draw); },
    stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; report2d(); },
    loseContext() { return false; }, restoreContext() { return false; },
    dispose() { disposed = true; running = false; if (raf) cancelAnimationFrame(raf); raf = 0; },
    get contextName() { return 'canvas2d-fallback'; }, get fps() { return fps; }, get error() { return 'WebGL unavailable'; }
  };
}
