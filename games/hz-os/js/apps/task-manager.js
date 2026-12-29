export async function render(container, ctx) {
  const { escapeHtml, getIcon } = ctx;
  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<button class="btn small primary" type="button" id="taskRefreshBtn">' + getIcon('refresh', '', 14) + ' Refresh</button>' +
        '<button class="btn small danger" type="button" id="taskResetWorkersBtn">' + getIcon('trash', '', 14) + ' Reset workers</button>' +
        '<span class="grow"></span>' +
        '<span class="note" id="taskStatus" style="margin:0">Task Manager</span>' +
      '</div>' +
      '<div class="app-main"><div class="panel"><div class="kv" id="taskKv"></div></div></div>' +
    '</div>';
  const kv = container.querySelector('#taskKv');
  const status = container.querySelector('#taskStatus');
  function refresh() {
    const memory = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) + ' MB used / ' + Math.round(performance.memory.jsHeapSizeLimit / 1048576) + ' MB limit' : 'not available';
    const rows = [
      ['crossOriginIsolated', String(typeof crossOriginIsolated === 'boolean' ? crossOriginIsolated : 'unknown')],
      ['SharedArrayBuffer', typeof SharedArrayBuffer === 'function' ? 'available' : 'unavailable'],
      ['Web Workers', typeof Worker === 'function' ? 'available' : 'unavailable'],
      ['JS heap', memory],
      ['Hardware concurrency', String(navigator.hardwareConcurrency || 'unknown')],
      ['Rust WASM pool', 'lazy (see WASM Lab)'],
      ['Pyodide worker', 'lazy (see Python app)']
    ];
    kv.replaceChildren();
    for (const [k, v] of rows) {
      const r = document.createElement('div'); r.className = 'kv-row';
      const kk = document.createElement('span'); kk.className = 'kv-k'; kk.textContent = k;
      const vv = document.createElement('span'); vv.className = 'kv-v'; vv.textContent = v;
      r.append(kk, vv); kv.appendChild(r);
    }
    status.textContent = 'Refreshed';
  }
  container.querySelector('#taskRefreshBtn').addEventListener('click', refresh);
  container.querySelector('#taskResetWorkersBtn').addEventListener('click', () => { status.textContent = 'Workers are created on demand; close apps to release them.'; });
  refresh();
  return { cleanup() {} };
}
