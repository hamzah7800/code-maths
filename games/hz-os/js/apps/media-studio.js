export async function render(container, ctx) {
  const { escapeHtml, getIcon } = ctx;
  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<input type="color" id="paintColor" value="#2f7cff" title="Color">' +
        '<input type="range" id="paintSize" min="1" max="40" value="6" title="Brush size">' +
        '<button class="btn small" type="button" id="paintClearBtn">Clear</button>' +
        '<button class="btn small primary" type="button" id="paintSaveBtn">Save PNG to VFS</button>' +
        '<input type="file" id="paintOpenInput" accept="image/*" class="hidden">' +
        '<button class="btn small" type="button" id="paintOpenBtn">Open image</button>' +
        '<span class="grow"></span>' +
        '<span class="note" id="paintStatus" style="margin:0">Paint Studio</span>' +
      '</div>' +
      '<div class="app-main" style="padding:8px"><canvas id="paintCanvas" width="640" height="360" style="width:100%;height:100%;background:#fff;border-radius:8px;touch-action:none"></canvas></div>' +
    '</div>';
  const canvas = container.querySelector('#paintCanvas');
  const c = canvas.getContext('2d');
  const status = container.querySelector('#paintStatus');
  let drawing = false;
  function pos(e) { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * (canvas.width / r.width), y: (e.clientY - r.top) * (canvas.height / r.height) }; }
  function start(e) { drawing = true; const p = pos(e); c.beginPath(); c.moveTo(p.x, p.y); }
  function move(e) { if (!drawing) return; const p = pos(e); c.lineWidth = Number(container.querySelector('#paintSize').value); c.lineCap = 'round'; c.strokeStyle = container.querySelector('#paintColor').value; c.lineTo(p.x, p.y); c.stroke(); }
  function end() { drawing = false; }
  canvas.addEventListener('pointerdown', start);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointerleave', end);
  container.querySelector('#paintClearBtn').addEventListener('click', () => { c.clearRect(0, 0, canvas.width, canvas.height); status.textContent = 'Cleared'; });
  container.querySelector('#paintOpenBtn').addEventListener('click', () => container.querySelector('#paintOpenInput').click());
  container.querySelector('#paintOpenInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const img = new Image();
    img.onload = () => { c.clearRect(0, 0, canvas.width, canvas.height); c.drawImage(img, 0, 0, canvas.width, canvas.height); status.textContent = 'Opened ' + file.name; };
    img.src = URL.createObjectURL(file);
  });
  container.querySelector('#paintSaveBtn').addEventListener('click', async () => {
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const { writeFile, normalizeVfsPath } = await import('../fs.js');
      const path = normalizeVfsPath('/Home/Paint-' + Date.now() + '.png');
      await writeFile(path, dataUrl, 'image/png');
      status.textContent = 'Saved ' + path;
      if (typeof ctx.toast === 'function') ctx.toast('Paint Studio', 'Saved ' + path);
    } catch (error) {
      status.textContent = 'Save failed';
    }
  });
  return { cleanup() {} };
}
