/*
 * Web Proxy 13.5 graphics diagnostics module.
 *
 * WebGL is a browser graphics API, not a network transport. This module probes the real
 * browser/GPU capabilities available to this page: Canvas 2D, WebGL 1, WebGL 2, shader
 * compilation, texture upload/readback, rendering timing and context loss/restoration.
 * Every status comes from an actual attempt. It never spoofs renderer strings or reports
 * hardware acceleration as available when the renderer string says software rendering.
 */
export const GPU_DIAGNOSTICS_VERSION = '1.0.0';

function round(n) { return Math.round(n * 100) / 100; }
function now() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }

function classifyRenderer(vendor, renderer) {
  const text = (String(vendor || '') + ' ' + String(renderer || '')).toLowerCase();
  if (!text.trim()) return { acceleration: 'unknown', reason: 'Renderer information is masked or unavailable' };
  if (/swiftshader|llvmpipe|softpipe|software rasterizer|software renderer|basic render driver|microsoft basic|mesa offscreen|swangle/.test(text)) {
    return { acceleration: 'software', reason: 'Renderer string indicates software rasterization' };
  }
  if (/nvidia|geforce|quadro|amd|radeon|intel|iris|uhd|hd graphics|apple|mali|adreno|powervr|videocore|arc\b|gpu/.test(text)) {
    return { acceleration: 'hardware', reason: 'Renderer string indicates a hardware GPU; browser may still choose software depending on policy' };
  }
  return { acceleration: 'unknown', reason: 'Renderer string did not match a known hardware or software identifier' };
}

function probeCanvas2d() {
  try {
    if (typeof document === 'undefined') return { available: false, state: 'unavailable', reason: 'No document in this environment' };
    const canvas = document.createElement('canvas');
    canvas.width = 48;
    canvas.height = 48;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { available: false, state: 'blocked by browser', reason: '2D canvas context returned null' };
    ctx.fillStyle = '#1d6cff';
    ctx.fillRect(0, 0, 48, 48);
    const pixel = ctx.getImageData(12, 12, 1, 1).data;
    const ok = pixel[0] === 0x1d && pixel[1] === 0x6c && pixel[2] === 0xff && pixel[3] === 255;
    return { available: ok, state: ok ? 'available' : 'failed', reason: ok ? '' : 'Canvas 2D pixel readback did not match the drawn colour' };
  } catch (error) {
    return { available: false, state: 'blocked by browser', reason: error && error.message ? error.message : String(error) };
  }
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return { ok: false, error: 'createShader returned null' };
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  const ok = Boolean(gl.getShaderParameter(shader, gl.COMPILE_STATUS));
  const log = ok ? '' : String(gl.getShaderInfoLog(shader) || 'shader compilation failed').slice(0, 300);
  return { ok, shader, log };
}

async function probeContext(contextName, options = {}) {
  const label = contextName === 'webgl2' ? 'WebGL 2' : 'WebGL 1';
  const report = {
    context: contextName,
    label,
    available: false,
    state: 'not tested',
    reason: '',
    vendor: '',
    renderer: '',
    unmaskedVendor: '',
    unmaskedRenderer: '',
    acceleration: 'unknown',
    accelerationReason: '',
    version: '',
    shadingLanguageVersion: '',
    maxTextureSize: 0,
    maxViewport: null,
    maxRenderbufferSize: 0,
    contextAttributes: null,
    shaderCompile: { tested: false, state: 'not tested', reason: '' },
    texture: { tested: false, state: 'not tested', reason: '' },
    rendering: { tested: false, state: 'not tested', frames: 0, averageFrameMs: null, estimatedFps: null, reason: '' },
    contextLoss: { tested: false, state: 'not tested', lostEvent: false, restoredEvent: false, reason: '' }
  };
  let gl = null;
  try {
    if (typeof document === 'undefined') { report.state = 'unavailable'; report.reason = 'No document in this environment'; return report; }
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 90;
    canvas.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:160px;height:90px;opacity:0;pointer-events:none';
    (document.body || document.documentElement).appendChild(canvas);
    const attrs = contextName === 'webgl2'
      ? { alpha: false, antialias: false, depth: true, stencil: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' }
      : { alpha: false, antialias: false, depth: true, stencil: false, preserveDrawingBuffer: true };
    gl = canvas.getContext(contextName, attrs) || (options.tryExperimental ? canvas.getContext('experimental-webgl', attrs) : null);
    if (!gl) {
      report.state = 'blocked by browser';
      report.reason = label + ' context creation returned null (disabled by browser, policy, or hardware)';
      canvas.remove();
      return report;
    }
    report.available = true;
    report.state = 'available';
    try {
      report.contextAttributes = gl.getContextAttributes ? gl.getContextAttributes() : null;
    } catch {}
    report.vendor = String(gl.getParameter(gl.VENDOR) || '');
    report.renderer = String(gl.getParameter(gl.RENDERER) || '');
    report.version = String(gl.getParameter(gl.VERSION) || '');
    report.shadingLanguageVersion = String(gl.getParameter(gl.SHADING_LANGUAGE_VERSION) || '');
    report.maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE) || 0);
    const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    report.maxViewport = viewport ? [Number(viewport[0]), Number(viewport[1])] : null;
    report.maxRenderbufferSize = Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 0);
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        report.unmaskedVendor = String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || '');
        report.unmaskedRenderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
      }
    } catch {}
    const rendererInfo = classifyRenderer(report.unmaskedVendor || report.vendor, report.unmaskedRenderer || report.renderer);
    report.acceleration = rendererInfo.acceleration;
    report.accelerationReason = rendererInfo.reason;
    if (!report.unmaskedRenderer) report.accelerationReason += '; unmasked renderer unavailable (browser privacy settings)';

    // Shader compile + link.
    const isWebGL2 = contextName === 'webgl2';
    const vertexSource = isWebGL2
      ? '#version 300 es\nin vec2 aPos;\nout vec2 vUv;\nvoid main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }'
      : 'attribute vec2 aPos;\nvarying vec2 vUv;\nvoid main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }';
    const fragmentSource = isWebGL2
      ? '#version 300 es\nprecision mediump float;\nin vec2 vUv;\nout vec4 outColor;\nvoid main(){ outColor = vec4(vUv.x, vUv.y, 0.6, 1.0); }'
      : 'precision mediump float;\nvarying vec2 vUv;\nvoid main(){ gl_FragColor = vec4(vUv.x, vUv.y, 0.6, 1.0); }';
    const vs = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
    let program = null;
    if (!vs.ok || !fs.ok) {
      report.shaderCompile = { tested: true, state: 'failed', reason: vs.ok ? fs.log : vs.log };
    } else {
      program = gl.createProgram();
      gl.attachShader(program, vs.shader);
      gl.attachShader(program, fs.shader);
      gl.bindAttribLocation(program, 0, 'aPos');
      gl.linkProgram(program);
      const linked = Boolean(gl.getProgramParameter(program, gl.LINK_STATUS));
      report.shaderCompile = linked
        ? { tested: true, state: 'available', reason: '' }
        : { tested: true, state: 'failed', reason: String(gl.getProgramInfoLog(program) || 'program link failed').slice(0, 300) };
    }
    gl.deleteShader(vs.shader);
    gl.deleteShader(fs.shader);

    // Texture upload + readback through a framebuffer.
    const texReport = { tested: true, state: 'failed', reason: '', width: 2, height: 2 };
    try {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const pixels = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        texReport.reason = 'Framebuffer incomplete (0x' + Number(status).toString(16) + ')';
      } else {
        const readback = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, readback);
        const err = gl.getError();
        if (err === gl.NO_ERROR && readback[0] === 255 && readback[1] === 0 && readback[2] === 0 && readback[3] === 255) {
          texReport.state = 'available';
        } else {
          texReport.reason = err !== gl.NO_ERROR ? 'WebGL error 0x' + Number(err).toString(16) : 'Texture readback mismatch: ' + Array.from(readback).join(',');
        }
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
    } catch (error) {
      texReport.reason = error && error.message ? error.message : String(error);
    }
    report.texture = texReport;

    // Rendering timing with a real draw call per frame.
    if (report.shaderCompile.state === 'available' && program) {
      const renderReport = { tested: true, state: 'failed', frames: 0, averageFrameMs: null, estimatedFps: null, reason: '', note: 'Short GL draw timing probe; fps is an estimate from this tiny draw, not a game benchmark and may exceed the display refresh rate.' };
      try {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.useProgram(program);
        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        for (let w = 0; w < 2; w += 1) { gl.clearColor(0.05, 0.1, 0.25, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.finish(); }
        // Fast GPUs/timers can finish 30 tiny draws in 0 ms; repeat small batches until the
        // timer reports measurable elapsed time, with a hard cap so a broken timer cannot hang.
        const minFrames = 30;
        const maxFrames = 6000;
        let frames = 0;
        let elapsed = 0;
        while (frames < minFrames || (elapsed < 1 && frames < maxFrames)) {
          const batchStart = now();
          const batchFrames = 10;
          for (let f = 0; f < batchFrames; f += 1) {
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            gl.finish();
          }
          elapsed += now() - batchStart;
          frames += batchFrames;
        }
        renderReport.frames = frames;
        const err = gl.getError();
        gl.deleteBuffer(buffer);
        if (err !== gl.NO_ERROR) {
          renderReport.reason = 'WebGL error during draw 0x' + Number(err).toString(16);
        } else if (!(elapsed > 0)) {
          renderReport.reason = 'Rendering timer returned no measurable duration after ' + frames + ' short draw probes';
        } else {
          renderReport.averageFrameMs = round((elapsed / frames) * 1000) / 1000;
          renderReport.estimatedFps = Math.round((frames * 1000 / elapsed) * 10) / 10;
          renderReport.state = 'available';
        }
      } catch (error) {
        renderReport.reason = error && error.message ? error.message : String(error);
      }
      report.rendering = renderReport;
    } else {
      report.rendering = { tested: false, state: 'not tested', frames: 0, averageFrameMs: null, estimatedFps: null, reason: 'Skipped because shader compilation/linking did not pass' };
    }

    // Context loss + restoration on this isolated test canvas.
    const loseExt = gl.getExtension('WEBGL_lose_context');
    if (!loseExt) {
      report.contextLoss = { tested: true, state: 'unavailable', lostEvent: false, restoredEvent: false, reason: 'WEBGL_lose_context extension is unavailable' };
    } else if (typeof gl.isContextLost === 'function' && gl.isContextLost()) {
      report.contextLoss = { tested: true, state: 'failed', lostEvent: false, restoredEvent: false, reason: 'Context was already lost before the test' };
    } else {
      const loss = await new Promise((resolve) => {
        let lostEvent = false;
        let restoredEvent = false;
        let done = false;
        const finish = (state, reason) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          canvas.removeEventListener('webglcontextlost', onLost);
          canvas.removeEventListener('webglcontextrestored', onRestored);
          resolve({ tested: true, state, lostEvent, restoredEvent, reason });
        };
        const onLost = (event) => {
          event.preventDefault();
          lostEvent = true;
        };
        const onRestored = () => {
          restoredEvent = true;
          let usable = false;
          try {
            usable = !gl.isContextLost() && gl.getParameter(gl.VERSION) !== null;
            if (usable) {
              const check = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
              usable = check.ok;
              if (check.shader) gl.deleteShader(check.shader);
            }
          } catch {}
          finish(usable ? 'available' : 'failed', usable ? '' : 'Context restored but the GL context was not usable');
        };
        const timer = setTimeout(() => finish('failed', 'Timed out waiting for WebGL context restoration'), 2000);
        canvas.addEventListener('webglcontextlost', onLost, false);
        canvas.addEventListener('webglcontextrestored', onRestored, false);
        try {
          loseExt.loseContext();
          setTimeout(() => {
            if (done) return;
            if (!lostEvent) { finish('failed', 'webglcontextlost event did not fire'); return; }
            try { loseExt.restoreContext(); } catch (error) { finish('failed', error && error.message ? error.message : String(error)); }
          }, 60);
        } catch (error) {
          finish('failed', error && error.message ? error.message : String(error));
        }
      });
      report.contextLoss = loss;
    }
    canvas.remove();
  } catch (error) {
    report.state = 'failed';
    report.reason = error && error.message ? error.message : String(error);
  } finally {
    // Release the probe context where the implementation supports losing it.
    try {
      if (gl) {
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      }
    } catch {}
  }
  return report;
}

export async function runGpuDiagnostics(options = {}) {
  const started = now();
  const canvas2d = probeCanvas2d();
  const webgl1 = await probeContext('webgl', { tryExperimental: true });
  const webgl2 = await probeContext('webgl2');
  const states = [canvas2d.state, webgl1.state, webgl2.state, webgl1.contextLoss.state, webgl2.contextLoss.state];
  const unavailable = states.filter((s) => s !== 'available').length;
  return {
    version: GPU_DIAGNOSTICS_VERSION,
    checkedAt: new Date().toISOString(),
    durationMs: round(now() - started),
    tested: true,
    ok: canvas2d.available && webgl1.available && webgl1.contextLoss.state === 'available',
    summary: {
      canvas2d: canvas2d.state,
      webgl1: webgl1.state,
      webgl2: webgl2.state,
      hardwareAcceleration: webgl2.acceleration !== 'unknown' ? webgl2.acceleration : webgl1.acceleration,
      contextLossRecovery: webgl2.contextLoss.state === 'available' || webgl1.contextLoss.state === 'available' ? 'available' : (webgl1.contextLoss.state === 'unavailable' && webgl2.contextLoss.state === 'unavailable' ? 'unavailable' : 'failed'),
      unavailableProbes: unavailable
    },
    canvas2d,
    webgl1,
    webgl2,
    notes: [
      'All values come from real WebGL/Canvas probes on this page; no driver strings are spoofed.',
      'Hardware acceleration is inferred from the renderer string and may be masked by browser privacy settings.',
      'WebGL is a graphics API, not a network transport: this does not speed up HTTP.',
      'Some managed devices or browser policies disable WebGL/WebGL 2 or force software rendering.'
    ]
  };
}

export function formatGpuDiagnostics(report) {
  if (!report) return 'No graphics diagnostics result.';
  const lines = [];
  lines.push('Graphics diagnostics ' + (report.version || '') + ' — ' + (report.checkedAt || ''));
  lines.push('Summary: Canvas 2D ' + report.summary.canvas2d + ' · WebGL 1 ' + report.summary.webgl1 + ' · WebGL 2 ' + report.summary.webgl2 + ' · hardware acceleration ' + report.summary.hardwareAcceleration + ' · context loss recovery ' + report.summary.contextLossRecovery);
  for (const ctx of [report.webgl1, report.webgl2]) {
    lines.push('');
    lines.push('[' + ctx.label + '] ' + ctx.state + (ctx.reason ? ' — ' + ctx.reason : ''));
    if (ctx.available) {
      lines.push('  vendor: ' + (ctx.unmaskedVendor || ctx.vendor || 'unknown') + ' / renderer: ' + (ctx.unmaskedRenderer || ctx.renderer || 'unknown'));
      lines.push('  acceleration (inferred): ' + ctx.acceleration + ' — ' + ctx.accelerationReason);
      lines.push('  version: ' + ctx.version + ' · GLSL: ' + ctx.shadingLanguageVersion);
      lines.push('  max texture: ' + ctx.maxTextureSize + ' · max viewport: ' + (ctx.maxViewport ? ctx.maxViewport.join('x') : 'unknown') + ' · max renderbuffer: ' + ctx.maxRenderbufferSize);
      lines.push('  shader compile/link: ' + ctx.shaderCompile.state + (ctx.shaderCompile.reason ? ' — ' + ctx.shaderCompile.reason : ''));
      lines.push('  texture upload/readback: ' + ctx.texture.state + (ctx.texture.reason ? ' — ' + ctx.texture.reason : ''));
      lines.push('  rendering: ' + ctx.rendering.state + (ctx.rendering.frames ? ' — ' + ctx.rendering.averageFrameMs + ' ms/frame, estimate ~' + ctx.rendering.estimatedFps + ' fps over ' + ctx.rendering.frames + ' short draw probes' : '') + (ctx.rendering.reason ? ' — ' + ctx.rendering.reason : '') + (ctx.rendering.note ? ' (' + ctx.rendering.note + ')' : ''));
      lines.push('  context loss/recovery: ' + ctx.contextLoss.state + (ctx.contextLoss.reason ? ' — ' + ctx.contextLoss.reason : ''));
    }
  }
  lines.push('');
  lines.push('[Canvas 2D] ' + report.canvas2d.state + (report.canvas2d.reason ? ' — ' + report.canvas2d.reason : ''));
  lines.push('');
  lines.push('Notes:');
  for (const note of report.notes) lines.push('  - ' + note);
  return lines.join('\n');
}

if (typeof window !== 'undefined') {
  window.HZProxyGpuDiagnostics = { GPU_DIAGNOSTICS_VERSION, runGpuDiagnostics, formatGpuDiagnostics };
}
