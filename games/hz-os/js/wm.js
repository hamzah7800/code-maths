/* HZ OS 0.1 window manager: movable/resizable windows, minimize/maximize/restore, snapping,
 * taskbar entries, focus/z-order and saved geometry. */
import { getIcon } from './icons.js';

let nextId = 1;

export class WindowManager {
  constructor(options) {
    this.layer = options.layer;
    this.desktop = options.desktop;
    this.taskbarApps = options.taskbarApps;
    this.snapPreview = options.snapPreview;
    this.getApp = options.getApp;
    this.renderApp = options.renderApp;
    this.onChange = options.onChange || (() => {});
    this.onGeometryChange = options.onGeometryChange || (() => {});
    this.onWindowContextMenu = options.onWindowContextMenu || null;
    this.onClose = options.onClose || (() => {});
    this.windows = new Map();
    this.z = 10;
    this.activeId = null;
  }

  workArea() {
    return { w: Math.max(300, this.desktop.clientWidth), h: Math.max(220, this.desktop.clientHeight) };
  }

  list() { return [...this.windows.values()]; }
  get(id) { return this.windows.get(id) || null; }
  getActive() { return this.activeId ? this.get(this.activeId) : null; }
  findByApp(appId) { return this.list().find((w) => w.appId === appId) || null; }

  async open(appId, params = {}, geometry = null) {
    const app = this.getApp(appId);
    if (!app) return null;
    if (app.singleInstance !== false) {
      const existing = this.findByApp(appId);
      if (existing) {
        if (existing.minimized) this.toggleMinimize(existing, false);
        this.focus(existing);
        this.onChange();
        return existing;
      }
    }
    const area = this.workArea();
    const minW = app.minSize ? app.minSize[0] : 340;
    const minH = app.minSize ? app.minSize[1] : 230;
    const defaultW = Math.min(area.w - 24, Math.max(minW, app.size ? app.size[0] : 860));
    const defaultH = Math.min(area.h - 24, Math.max(minH, app.size ? app.size[1] : 560));
    const offset = (this.windows.size % 6) * 24;
    let rect = {
      x: Math.max(8, Math.min(area.w - defaultW - 8, Math.round((area.w - defaultW) / 2) + offset - 60)),
      y: Math.max(8, Math.min(area.h - defaultH - 8, Math.round((area.h - defaultH) / 2) + offset - 40)),
      w: defaultW, h: defaultH
    };
    if (geometry && Number.isFinite(geometry.w) && Number.isFinite(geometry.h)) {
      rect.w = Math.max(minW, Math.min(area.w - 8, geometry.w));
      rect.h = Math.max(minH, Math.min(area.h - 8, geometry.h));
      if (Number.isFinite(geometry.x) && Number.isFinite(geometry.y)) {
        rect.x = Math.max(0, Math.min(area.w - 120, geometry.x));
        rect.y = Math.max(0, Math.min(area.h - 80, geometry.y));
      }
    }
    const id = 'win-' + (nextId++);
    const el = document.createElement('div');
    el.className = 'hz-window';
    el.dataset.windowId = id;
    el.dataset.appId = appId;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', app.name);
    el.tabIndex = -1;
    el.innerHTML =
      '<div class="hz-window-titlebar" data-drag-handle>' +
        '<div class="hz-window-title">' + getIcon(app.icon || 'file', '', 15) + '<span class="title-text"></span></div>' +
        '<div class="hz-window-controls">' +
          '<button class="win-btn" type="button" data-win-action="minimize" title="Minimize" aria-label="Minimize">&#8211;</button>' +
          '<button class="win-btn" type="button" data-win-action="maximize" title="Maximize / restore" aria-label="Maximize or restore">&#9633;</button>' +
          '<button class="win-btn" type="button" data-win-action="close" title="Close" aria-label="Close">&#10005;</button>' +
        '</div>' +
      '</div>' +
      '<div class="hz-window-content"><div class="empty" style="height:100%;display:grid;place-items:center">Opening ' + escapeHtml(app.name) + '…</div></div>' +
      ['n','s','e','w','ne','nw','se','sw'].map((dir) => '<div class="hz-resize-handle" data-dir="' + dir + '"></div>').join('');
    el.querySelector('.title-text').textContent = app.name;
    this.layer.appendChild(el);
    const win = {
      id, appId, title: app.name, el, contentEl: el.querySelector('.hz-window-content'), rect,
      restoreRect: null, minimized: false, maximized: false, snapped: null, cleanup: null, params,
      app, closed: false
    };
    this.windows.set(id, win);
    this.applyRect(win, rect);
    this.bindWindow(win);
    this.focus(win);
    this.renderTaskbar();
    this.onChange();
    try {
      const cleanup = await this.renderApp(win, win.contentEl);
      if (typeof cleanup === 'function') win.cleanup = cleanup;
      else if (cleanup && typeof cleanup.cleanup === 'function') win.cleanup = cleanup.cleanup;
    } catch (error) {
      if (!win.closed) {
        win.contentEl.innerHTML = '<div class="app-body"><div class="err-banner">This app failed to open: ' + escapeHtml(error && error.message ? error.message : String(error)) + '</div></div>';
      }
    }
    return win;
  }

  applyRect(win, rect) {
    win.rect = { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h) };
    win.el.style.left = win.rect.x + 'px';
    win.el.style.top = win.rect.y + 'px';
    win.el.style.width = win.rect.w + 'px';
    win.el.style.height = win.rect.h + 'px';
  }

  bindWindow(win) {
    const titlebar = win.el.querySelector('.hz-window-titlebar');
    titlebar.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-win-action]');
      if (!btn) return;
      const action = btn.dataset.winAction;
      if (action === 'minimize') this.toggleMinimize(win, true);
      else if (action === 'maximize') this.toggleMaximize(win);
      else if (action === 'close') this.close(win);
    });
    titlebar.addEventListener('dblclick', (event) => {
      if (event.target.closest('[data-win-action]')) return;
      this.toggleMaximize(win);
    });
    titlebar.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (this.onWindowContextMenu) this.onWindowContextMenu(win, event.clientX, event.clientY);
    });
    titlebar.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('[data-win-action]')) return;
      this.focus(win);
      this.startDrag(win, event);
    });
    win.el.addEventListener('pointerdown', () => this.focus(win), true);
    win.el.querySelectorAll('.hz-resize-handle').forEach((handle) => {
      handle.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault(); event.stopPropagation();
        this.focus(win);
        this.startResize(win, event, handle.dataset.dir);
      });
    });
    win.el.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && win.snapped) { event.stopPropagation(); this.unsnap(win); }
    });
  }

  startDrag(win, event) {
    if (win.maximized) {
      const area = this.workArea();
      const restoreW = Math.min(win.restoreRect ? win.restoreRect.w : 800, area.w - 20);
      const restoreH = Math.min(win.restoreRect ? win.restoreRect.h : 540, area.h - 20);
      this.toggleMaximize(win);
      const nx = Math.max(0, Math.min(area.w - restoreW, event.clientX - win.el.getBoundingClientRect().left * 0 + this.layer.getBoundingClientRect().left + 0 - restoreW / 2));
      const rect = this.layer.getBoundingClientRect();
      const left = Math.max(0, Math.min(area.w - restoreW, event.clientX - rect.left - restoreW / 2));
      const top = Math.max(0, event.clientY - rect.top - 20);
      this.applyRect(win, { x: left, y: top, w: restoreW, h: restoreH });
    }
    const layerRect = this.layer.getBoundingClientRect();
    const startX = event.clientX, startY = event.clientY;
    const start = { ...win.rect };
    const area = this.workArea();
    let dropDir = null;
    const handle = win.el.querySelector('[data-drag-handle]');
    try { handle.setPointerCapture(event.pointerId); } catch {}
    const move = (ev) => {
      const dx = ev.clientX - startX, dy = ev.clientY - startY;
      const x = Math.max(-start.w + 80, Math.min(area.w - 80, start.x + dx));
      const y = Math.max(0, Math.min(area.h - 36, start.y + dy));
      this.applyRect(win, { x, y, w: start.w, h: start.h });
      const lx = ev.clientX - layerRect.left, ly = ev.clientY - layerRect.top;
      dropDir = null;
      if (ly <= 20) dropDir = 'top';
      else if (lx <= 20) dropDir = ly < area.h * 0.3 ? 'topleft' : (ly > area.h * 0.7 ? 'bottomleft' : 'left');
      else if (lx >= area.w - 20) dropDir = ly < area.h * 0.3 ? 'topright' : (ly > area.h * 0.7 ? 'bottomright' : 'right');
      else if (ly >= area.h - 8) dropDir = 'bottom';
      this.showSnapPreview(dropDir, area);
    };
    const up = (ev) => {
      try { handle.releasePointerCapture(event.pointerId); } catch {}
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      this.showSnapPreview(null, area);
      if (dropDir) this.snap(win, dropDir);
      else this.persistGeometry(win);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  startResize(win, event, dir) {
    const startX = event.clientX, startY = event.clientY;
    const start = { ...win.rect };
    const area = this.workArea();
    const minW = win.app.minSize ? win.app.minSize[0] : 340;
    const minH = win.app.minSize ? win.app.minSize[1] : 230;
    const handle = event.currentTarget;
    try { handle.setPointerCapture(event.pointerId); } catch {}
    const move = (ev) => {
      const dx = ev.clientX - startX, dy = ev.clientY - startY;
      let { x, y, w, h } = start;
      if (dir.includes('e')) w = Math.max(minW, Math.min(area.w - x, start.w + dx));
      if (dir.includes('s')) h = Math.max(minH, Math.min(area.h - y, start.h + dy));
      if (dir.includes('w')) { const nw = Math.max(minW, start.w - dx); x = Math.max(0, start.x + (start.w - nw)); w = start.w + (start.x - x); }
      if (dir.includes('n')) { const nh = Math.max(minH, start.h - dy); y = Math.max(0, start.y + (start.h - nh)); h = start.h + (start.y - y); }
      this.applyRect(win, { x, y, w, h });
    };
    const up = () => {
      try { handle.releasePointerCapture(event.pointerId); } catch {}
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      this.persistGeometry(win);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  showSnapPreview(dir, area) {
    const preview = this.snapPreview;
    if (!preview) return;
    if (!dir) { preview.classList.add('hidden'); return; }
    const r = this.snapRect(dir, area);
    preview.style.left = r.x + 'px'; preview.style.top = r.y + 'px';
    preview.style.width = r.w + 'px'; preview.style.height = r.h + 'px';
    preview.classList.remove('hidden');
  }

  snapRect(dir, area) {
    const hw = Math.round(area.w / 2), hh = Math.round(area.h / 2);
    switch (dir) {
      case 'left': return { x: 0, y: 0, w: hw, h: area.h };
      case 'right': return { x: area.w - hw, y: 0, w: hw, h: area.h };
      case 'top': return { x: 0, y: 0, w: area.w, h: area.h };
      case 'bottom': return { x: 0, y: hh, w: area.w, h: area.h - hh };
      case 'topleft': return { x: 0, y: 0, w: hw, h: hh };
      case 'topright': return { x: area.w - hw, y: 0, w: hw, h: hh };
      case 'bottomleft': return { x: 0, y: hh, w: hw, h: area.h - hh };
      case 'bottomright': return { x: area.w - hw, y: hh, w: hw, h: area.h - hh };
      default: return null;
    }
  }

  snap(win, dir) {
    const area = this.workArea();
    const rect = this.snapRect(dir, area);
    if (!rect) return;
    if (!win.maximized && !win.snapped) win.restoreRect = { ...win.rect };
    if (dir === 'top') {
      win.maximized = true; win.snapped = null;
      win.el.classList.add('maximized'); win.el.classList.remove('snapped');
      win.el.style.left = '0px'; win.el.style.top = '0px'; win.el.style.width = '100%'; win.el.style.height = '100%';
      win.rect = { x: 0, y: 0, w: area.w, h: area.h };
    } else {
      win.maximized = false; win.snapped = dir;
      win.el.classList.remove('maximized'); win.el.classList.add('snapped');
      this.applyRect(win, rect);
    }
    win.el.dataset.snapped = dir;
    this.focus(win);
    this.persistGeometry(win);
    this.onChange();
  }

  unsnap(win) {
    const prev = win.restoreRect || { x: 60, y: 40, w: Math.min(860, this.workArea().w - 40), h: Math.min(560, this.workArea().h - 40) };
    win.maximized = false; win.snapped = null;
    win.el.classList.remove('maximized', 'snapped');
    delete win.el.dataset.snapped;
    this.applyRect(win, prev);
    win.restoreRect = null;
    this.persistGeometry(win);
  }

  toggleMaximize(win) {
    const area = this.workArea();
    if (win.maximized) {
      const prev = win.restoreRect || { x: 60, y: 40, w: Math.min(860, area.w - 40), h: Math.min(560, area.h - 40) };
      win.maximized = false; win.snapped = null;
      win.el.classList.remove('maximized', 'snapped'); delete win.el.dataset.snapped;
      this.applyRect(win, prev);
      win.restoreRect = null;
    } else {
      if (!win.snapped) win.restoreRect = { ...win.rect };
      win.maximized = true; win.snapped = null;
      win.el.classList.add('maximized'); win.el.classList.remove('snapped'); delete win.el.dataset.snapped;
      win.el.style.left = '0px'; win.el.style.top = '0px'; win.el.style.width = '100%'; win.el.style.height = '100%';
      win.rect = { x: 0, y: 0, w: area.w, h: area.h };
    }
    this.focus(win);
    this.persistGeometry(win);
    this.onChange();
  }

  toggleMinimize(win, force) {
    const next = typeof force === 'boolean' ? force : !win.minimized;
    if (next && win.maximized) {
      win.minimized = true; win.el.classList.add('minimized');
    } else if (next) {
      win.minimized = true; win.el.classList.add('minimized');
    } else {
      win.minimized = false; win.el.classList.remove('minimized');
      this.focus(win);
    }
    this.renderTaskbar();
    this.onChange();
  }

  focus(win) {
    if (!win || win.closed) return;
    if (win.minimized) { win.minimized = false; win.el.classList.remove('minimized'); }
    this.z += 1;
    win.el.style.zIndex = String(this.z);
    for (const w of this.windows.values()) w.el.classList.toggle('active', w.id === win.id);
    this.activeId = win.id;
    this.renderTaskbar();
    if (this.onChange) this.onChange();
  }

  cycle() {
    const visible = this.list().filter((w) => !w.closed);
    if (!visible.length) return;
    const sorted = visible.sort((a, b) => Number(a.el.style.zIndex || 0) - Number(b.el.style.zIndex || 0));
    const currentIndex = sorted.findIndex((w) => w.id === this.activeId);
    const next = sorted[(currentIndex + 1) % sorted.length];
    this.focus(next);
  }

  close(win) {
    if (!win || win.closed) return;
    win.closed = true;
    try { if (typeof win.cleanup === 'function') win.cleanup(); } catch {}
    try {
      win.el.querySelectorAll('iframe').forEach((frame) => { try { frame.src = 'about:blank'; } catch {} });
      win.el.classList.add('closing');
      const node = win.el;
      setTimeout(() => { try { node.remove(); } catch {} }, 120);
    } catch {}
    this.windows.delete(win.id);
    if (this.activeId === win.id) {
      const remaining = this.list().filter((w) => !w.minimized);
      const top = remaining.sort((a, b) => Number(b.el.style.zIndex || 0) - Number(a.el.style.zIndex || 0))[0];
      this.activeId = null;
      if (top) this.focus(top);
    }
    this.onClose(win);
    this.renderTaskbar();
    this.onChange();
  }

  closeActive() { const active = this.getActive(); if (active) this.close(active); }

  persistGeometry(win) {
    const area = this.workArea();
    this.onGeometryChange(win.appId, {
      x: win.rect.x, y: win.rect.y,
      w: Math.min(win.maximized ? (win.restoreRect ? win.restoreRect.w : win.rect.w) : win.rect.w, area.w),
      h: Math.min(win.maximized ? (win.restoreRect ? win.restoreRect.h : win.rect.h) : win.rect.h, area.h)
    });
  }

  renderTaskbar() {
    if (!this.taskbarApps) return;
    const frag = document.createDocumentFragment();
    for (const win of this.windows.values()) {
      if (win.closed) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'taskbar-app' + (win.id === this.activeId && !win.minimized ? ' active' : '') + (win.minimized ? ' minimized' : '');
      btn.dataset.windowId = win.id;
      btn.title = win.title;
      btn.setAttribute('aria-label', win.title);
      btn.innerHTML = getIcon(win.app.icon || 'file', '', 16) + '<span class="tb-label"></span>';
      btn.querySelector('.tb-label').textContent = win.title;
      btn.addEventListener('click', () => {
        if (win.minimized) { win.minimized = false; win.el.classList.remove('minimized'); this.focus(win); }
        else if (win.id === this.activeId) this.toggleMinimize(win, true);
        else this.focus(win);
      });
      btn.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        if (this.onWindowContextMenu) this.onWindowContextMenu(win, event.clientX, event.clientY);
      });
      frag.appendChild(btn);
    }
    this.taskbarApps.replaceChildren(frag);
  }

  closeAll() { for (const win of this.list()) this.close(win); }
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
