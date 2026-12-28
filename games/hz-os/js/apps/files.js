/* HZ OS 0.1 Files: browser IndexedDB virtual filesystem + native approved roots via runtime. */
import {
  VFS_ROOTS, listDir, mkdir, writeFile, renamePath, removePath, dataUrlToText, dataUrlToBlobUrl,
  makeTextDataUrl, exportVfs, importVfs, isTextDataUrl, normalizeVfsPath, parentPath, baseName, formatBytes
} from '../fs.js';

export async function render(container, ctx) {
  const { native, escapeHtml, getIcon } = ctx;
  const state = {
    mode: (ctx.params && ctx.params.mode === 'native' && native.getState().connected) ? 'native' : 'browser',
    vfsPath: '/Home',
    selection: null,
    items: [],
    nativeConnected: Boolean(native.getState().connected),
    roots: [],
    nativeRoot: null,
    nativePath: '/',
    preferredRootId: (ctx.params && ctx.params.rootId) || null
  };
  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar files-toolbar">' +
        '<button class="btn small" type="button" data-files="up" title="Up one folder">' + getIcon('back', '', 14) + ' Up</button>' +
        '<button class="btn small" type="button" data-files="refresh" title="Refresh">' + getIcon('refresh', '', 14) + '</button>' +
        '<span class="crumb" id="filesCrumb">/Home</span>' +
        '<span class="grow"></span>' +
        '<button class="btn small" type="button" data-files="new-folder">' + getIcon('plus', '', 14) + ' New folder</button>' +
        '<button class="btn small" type="button" data-files="upload">' + getIcon('upload', '', 14) + ' Upload</button>' +
        '<button class="btn small" type="button" data-files="download" disabled>' + getIcon('download', '', 14) + ' Download</button>' +
        '<button class="btn small" type="button" data-files="rename" disabled>' + getIcon('edit', '', 14) + ' Rename</button>' +
        '<button class="btn small danger" type="button" data-files="delete" disabled>' + getIcon('trash', '', 14) + ' Delete</button>' +
        '<button class="btn small" type="button" data-files="export">Export VFS</button>' +
        '<button class="btn small" type="button" data-files="import">Import VFS</button>' +
        '<button class="btn small" type="button" data-files="mode">' + (state.nativeConnected ? 'Switch to Native' : 'Native mode') + '</button>' +
      '</div>' +
      '<div class="app-split">' +
        '<aside class="app-side" id="filesSide"></aside>' +
        '<main class="app-main" id="filesMain"></main>' +
      '</div>' +
      '<input type="file" id="filesUploadInput" multiple class="hidden">' +
      '<input type="file" id="filesImportInput" accept="application/json,.json" class="hidden">' +
    '</div>';

  const side = container.querySelector('#filesSide');
  const main = container.querySelector('#filesMain');
  const crumb = container.querySelector('#filesCrumb');
  const uploadInput = container.querySelector('#filesUploadInput');
  const importInput = container.querySelector('#filesImportInput');
  const modeBtn = container.querySelector('[data-files="mode"]');

  function selectedItem() {
    return state.items.find((item) => item.path === state.selection) || null;
  }
  function updateButtons() {
    const sel = selectedItem();
    container.querySelectorAll('[data-files="download"], [data-files="rename"], [data-files="delete"]').forEach((btn) => {
      btn.disabled = !sel; // the native runtime still refuses deleting the approved root itself
    });
  }
  function renderSide() {
    side.innerHTML = '';
    if (state.mode === 'browser') {
      const title = document.createElement('div'); title.className = 'start-section-title'; title.textContent = 'Virtual files';
      side.appendChild(title);
      const list = document.createElement('div'); list.className = 'list';
      VFS_ROOTS.forEach((root) => {
        const label = root === '/Home' ? 'Home' : root.split('/').pop();
        const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'list-item' + (state.vfsPath === root ? ' active' : '');
        btn.dataset.vfsRoot = root;
        btn.innerHTML = getIcon('folder', '', 16) + '<span class="li-title"></span>';
        btn.querySelector('.li-title').textContent = label;
        btn.addEventListener('click', () => { state.vfsPath = root; state.selection = null; refresh(); });
        list.appendChild(btn);
      });
      side.appendChild(list);
      const note = document.createElement('p'); note.className = 'note'; note.style.marginTop = '12px';
      note.textContent = 'Stored in IndexedDB in this browser profile. Backup with Export VFS. No credentials are stored here.';
      side.appendChild(note);
    } else {
      const title = document.createElement('div'); title.className = 'start-section-title'; title.textContent = 'Approved native roots';
      side.appendChild(title);
      if (!state.nativeConnected) {
        const note = document.createElement('div'); note.className = 'warn-banner'; note.textContent = 'Native runtime is not paired. Pair in Linux Native to access approved directories.';
        side.appendChild(note);
        return;
      }
      const list = document.createElement('div'); list.className = 'list';
      state.roots.forEach((root) => {
        const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'list-item' + (state.nativeRoot && state.nativeRoot.id === root.id ? ' active' : '');
        btn.innerHTML = getIcon('folder', '', 16) + '<span class="grow"><span class="li-title"></span><span class="li-sub"></span></span>';
        btn.querySelector('.li-title').textContent = root.label || root.id;
        btn.querySelector('.li-sub').textContent = root.path || '';
        btn.addEventListener('click', () => { state.nativeRoot = root; state.nativePath = '/'; state.selection = null; refresh(); });
        list.appendChild(btn);
      });
      side.appendChild(list);
      if (state.roots.length) {
        const note = document.createElement('p'); note.className = 'note'; note.style.marginTop = '12px';
        note.textContent = 'All operations are validated inside the selected approved root by the native runtime.';
        side.appendChild(note);
      }
    }
  }
  function renderItems() {
    main.innerHTML = '';
    if (!state.items.length) {
      const empty = document.createElement('div'); empty.className = 'empty';
      empty.textContent = state.mode === 'browser' ? 'This folder is empty. Use Upload or New folder.' : 'This folder is empty or the native runtime returned no entries.';
      main.appendChild(empty);
      updateButtons();
      return;
    }
    const list = document.createElement('div'); list.className = 'list';
    state.items.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'file-row' + (state.selection === item.path ? ' selected' : '');
      row.dataset.path = item.path; row.tabIndex = 0; row.setAttribute('role', 'button');
      const icon = item.type === 'dir' ? 'folder' : 'file';
      row.innerHTML = '<span class="fi-icon ' + (item.type === 'dir' ? 'dir' : '') + '">' + getIcon(icon, '', 17) + '</span>' +
        '<span class="fi-name"></span>' +
        '<span class="fi-meta">' + (item.type === 'dir' ? 'Folder' : formatBytes(item.size || 0)) + '</span>';
      row.querySelector('.fi-name').textContent = item.name;
      row.addEventListener('click', () => {
        state.selection = item.path;
        main.querySelectorAll('.file-row').forEach((node) => node.classList.toggle('selected', node.dataset.path === item.path));
        updateButtons();
      });
      row.addEventListener('dblclick', () => openItem(item));
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault(); event.stopPropagation();
        state.selection = item.path; renderItems();
        ctx.showContextMenu(event.clientX, event.clientY, [
          { label: item.type === 'dir' ? 'Open folder' : (isBrowserText(item) ? 'Open / edit' : 'Preview'), icon: item.type === 'dir' ? 'folder' : 'file', action: () => openItem(item) },
          { label: 'Download', icon: 'download', action: () => downloadItem(item) },
          { separator: true },
          { label: 'Rename', icon: 'edit', action: () => renameItem(item) },
          { label: 'Delete', icon: 'trash', danger: true, action: () => deleteItem(item) }
        ]);
      });
      row.addEventListener('keydown', (event) => { if (event.key === 'Enter') openItem(item); });
      list.appendChild(row);
    });
    main.appendChild(list);
    updateButtons();
  }
  function isBrowserText(item) { return state.mode === 'browser' && item.type === 'file' && isTextDataUrl(item.dataUrl, item.name); }
  function setCrumb() {
    if (state.mode === 'browser') crumb.textContent = state.vfsPath;
    else if (state.nativeRoot) crumb.textContent = (state.nativeRoot.label || state.nativeRoot.id) + ' ' + state.nativePath;
    else crumb.textContent = 'Native runtime';
  }
  async function refresh() {
    setCrumb();
    modeBtn.textContent = state.mode === 'native' ? 'Switch to Browser VFS' : (state.nativeConnected ? 'Switch to Native' : 'Native mode');
    renderSide();
    try {
      if (state.mode === 'browser') {
        state.items = await listDir(state.vfsPath);
      } else if (!state.nativeConnected) {
        state.items = [];
        main.innerHTML = '<div class="warn-banner">Native runtime is not connected. Browser VFS mode still works. <button class="btn small" type="button" data-files-open-native>Open Linux Native</button></div>';
        main.querySelector('[data-files-open-native]').addEventListener('click', () => ctx.openApp('linux'));
        updateButtons();
        return;
      } else {
        if (!state.roots.length) {
          const res = await native.api.fsRoots();
          state.roots = Array.isArray(res.roots) ? res.roots : [];
          if (!state.nativeRoot && state.roots.length) state.nativeRoot = state.roots.find((r) => r.id === state.preferredRootId) || state.roots[0];
          renderSide();
        }
        if (!state.nativeRoot) { state.items = []; setCrumb(); main.innerHTML = '<div class="empty">No approved native directories were found. The runtime exposes existing standard user directories (Desktop, Documents, Downloads, Pictures).</div>'; updateButtons(); return; }
        setCrumb();
        const res = await native.api.fsList(state.nativeRoot.id, state.nativePath);
        state.nativePath = res.path || state.nativePath;
        setCrumb();
        state.items = (Array.isArray(res.entries) ? res.entries : []).map((entry) => ({ ...entry, path: entry.path || (state.nativePath === '/' ? '/' + entry.name : state.nativePath + '/' + entry.name) }));
      }
      renderItems();
    } catch (error) {
      main.innerHTML = '<div class="err-banner">' + escapeHtml(error && error.message ? error.message : String(error)) + '</div>';
      updateButtons();
    }
  }
  async function openItem(item) {
    if (item.type === 'dir') {
      if (state.mode === 'browser') { state.vfsPath = normalizeVfsPath(item.path); state.selection = null; refresh(); }
      else { state.nativePath = normalizeVfsPath(item.path); state.selection = null; refresh(); }
      return;
    }
    if (state.mode === 'browser') {
      if (!isTextDataUrl(item.dataUrl, item.name)) {
        const dialog = ctx.showDialog({ title: item.name, body: '<p class="note">Binary or non-text file (' + formatBytes(item.size || 0) + '). Use Download to save it.</p>', actions: [{ label: 'Download', className: 'primary', close: false, onClick: () => downloadItem(item) }, { label: 'Close' }] });
        return;
      }
      const text = dataUrlToText(item.dataUrl);
      const box = document.createElement('div'); box.className = 'stack';
      const label = document.createElement('div'); label.className = 'note'; label.textContent = item.path;
      const area = document.createElement('textarea'); area.className = 'field'; area.id = 'filesEditor'; area.style.minHeight = '280px'; area.value = text; area.spellcheck = false;
      box.append(label, area);
      ctx.showDialog({
        title: 'Edit ' + item.name, wide: true, body: box,
        actions: [
          { label: 'Download', icon: 'download', close: false, onClick: () => downloadItem(item) },
          { label: 'Close' },
          { label: 'Save', className: 'primary', onClick: async (close) => {
            try {
              const mime = item.mime || 'text/plain';
              await writeFile(item.path, makeTextDataUrl(area.value, mime), mime);
              toastSaved('Saved ' + item.name);
              close(); refresh();
            } catch (error) { ctx.toast('Save failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
          } }
        ]
      });
    } else {
      try {
        if (!ctx.native.isConnected()) throw new Error('Native runtime is not paired.');
        const res = await native.api.fsRead(state.nativeRoot.id, item.path, 'utf8');
        const content = String(res.content == null ? '' : res.content);
        const box = document.createElement('div'); box.className = 'stack';
        const label = document.createElement('div'); label.className = 'note'; label.textContent = (res.rootPath || state.nativeRoot.path || '') + item.path;
        const area = document.createElement('textarea'); area.className = 'field'; area.id = 'filesNativeEditor'; area.style.minHeight = '260px'; area.value = content;
        box.append(label, area);
        ctx.showDialog({
          title: 'Edit native file ' + item.name, wide: true, body: box,
          actions: [
            { label: 'Download', icon: 'download', close: false, onClick: async () => {
              try {
                const read = await native.api.fsRead(state.nativeRoot.id, item.path, 'base64');
                const url = 'data:' + (read.mime || 'application/octet-stream') + ';base64,' + String(read.content || '');
                ctx.downloadDataUrl(item.name, url);
              } catch (error) { ctx.toast('Download failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
            } },
            { label: 'Close' },
            { label: 'Save', className: 'primary', onClick: async (close) => {
              try { await native.api.fsWrite(state.nativeRoot.id, item.path, area.value, 'utf8'); ctx.toast('Saved native file', 'ok'); close(); refresh(); }
              catch (error) { ctx.toast('Save failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
            } }
          ]
        });
      } catch (error) {
        ctx.showDialog({ title: item.name, body: '<div class="err-banner">' + escapeHtml(error && error.message ? error.message : String(error)) + '</div><p class="note">Only UTF-8 text files can be previewed here. Use Download for binary files.</p>', actions: [{ label: 'Download binary', className: 'primary', close: false, onClick: async () => {
          try { const read = await native.api.fsRead(state.nativeRoot.id, item.path, 'base64'); ctx.downloadDataUrl(item.name, 'data:' + (read.mime || 'application/octet-stream') + ';base64,' + String(read.content || '')); } catch (e) { ctx.toast('Download failed: ' + (e && e.message ? e.message : String(e)), 'err'); }
        } }, { label: 'Close' }] });
      }
    }
  }
  function toastSaved(msg) { ctx.toast(msg, 'ok'); }
  async function downloadItem(item) {
    if (!item) return;
    try {
      if (state.mode === 'browser') {
        if (item.type === 'dir') { ctx.toast('Select a file to download', 'warn'); return; }
        ctx.downloadDataUrl(item.name, item.dataUrl || makeTextDataUrl(''));
      } else {
        if (item.type === 'dir') { ctx.toast('Select a file to download', 'warn'); return; }
        const read = await native.api.fsRead(state.nativeRoot.id, item.path, 'base64');
        ctx.downloadDataUrl(item.name, 'data:' + (read.mime || 'application/octet-stream') + ';base64,' + String(read.content || ''));
        ctx.toast('Downloaded ' + item.name, 'ok');
      }
    } catch (error) { ctx.toast('Download failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
  }
  async function newFolder() {
    const name = await ctx.promptDialog('New folder', 'Folder name', '', { inputId: 'filesFolderName' });
    if (!name) return;
    try {
      if (state.mode === 'browser') {
        if (/[\\/]/.test(name)) throw new Error('Folder name cannot contain slashes');
        await mkdir(normalizeVfsPath(state.vfsPath + '/' + name));
      } else {
        if (!ctx.native.isConnected()) throw new Error('Native runtime is not paired');
        await native.api.fsMkdir(state.nativeRoot.id, normalizeVfsPath(state.nativePath + '/' + name));
      }
      ctx.toast('Folder created', 'ok'); refresh();
    } catch (error) { ctx.toast('New folder failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
  }
  async function renameItem(item) {
    if (!item) return;
    const name = await ctx.promptDialog('Rename', 'New name', item.name, { inputId: 'filesRenameName' });
    if (!name || name === item.name) return;
    try {
      if (state.mode === 'browser') await renamePath(item.path, name);
      else {
        if (!ctx.native.isConnected()) throw new Error('Native runtime is not paired');
        await native.api.fsRename(state.nativeRoot.id, item.path, name);
      }
      state.selection = null; ctx.toast('Renamed', 'ok'); refresh();
    } catch (error) { ctx.toast('Rename failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
  }
  async function deleteItem(item) {
    if (!item) return;
    const ok = await ctx.confirmDialog('Delete ' + item.name + '?', item.type === 'dir' ? 'This deletes the folder and everything inside it. This cannot be undone.' : 'This deletes the file. This cannot be undone.', { danger: true, confirmLabel: 'Delete' });
    if (!ok) return;
    try {
      if (state.mode === 'browser') await removePath(item.path);
      else {
        if (!ctx.native.isConnected()) throw new Error('Native runtime is not paired');
        await native.api.fsDelete(state.nativeRoot.id, item.path);
      }
      state.selection = null; ctx.toast('Deleted', 'ok'); refresh();
    } catch (error) { ctx.toast('Delete failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
  }
  async function uploadFiles(fileList) {
    const files = [...(fileList || [])];
    if (!files.length) return;
    let saved = 0;
    for (const file of files) {
      const safe = String(file.name || 'upload.bin').replace(/[\\/]/g, '_');
      try {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(reader.error || new Error('Read failed'));
          reader.readAsDataURL(file);
        });
        if (dataUrl.length > 6 * 1024 * 1024) throw new Error('File is too large for the virtual filesystem (max about 4.5 MB)');
        if (state.mode === 'browser') await writeFile(normalizeVfsPath(state.vfsPath + '/' + safe), dataUrl, file.type || 'application/octet-stream');
        else {
          if (!ctx.native.isConnected()) throw new Error('Native runtime is not paired');
          await native.api.fsWrite(state.nativeRoot.id, normalizeVfsPath(state.nativePath + '/' + safe), dataUrl, 'dataurl');
        }
        saved += 1;
      } catch (error) { ctx.toast('Upload failed for ' + safe + ': ' + (error && error.message ? error.message : String(error)), 'err'); }
    }
    if (saved) { ctx.toast('Uploaded ' + saved + ' file' + (saved === 1 ? '' : 's'), 'ok'); refresh(); }
  }
  async function exportCurrentVfs() {
    try {
      const payload = await exportVfs();
      ctx.downloadText('hz-os-vfs-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(payload, null, 2), 'application/json');
      ctx.toast('Virtual filesystem exported', 'ok');
    } catch (error) { ctx.toast('Export failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
  }
  async function importFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      const ok = await ctx.confirmDialog('Import virtual filesystem?', 'This replaces the virtual files in this browser profile. Export a backup first if you want to keep the current files.', { confirmLabel: 'Import' });
      if (!ok) return;
      await importVfs(payload);
      ctx.toast('Virtual filesystem imported', 'ok');
      state.vfsPath = '/Home'; state.selection = null; refresh();
    } catch (error) { ctx.toast('Import failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
  }
  async function switchMode() {
    if (state.mode === 'browser') {
      if (!native.getState().connected) {
        state.mode = 'native'; state.nativeConnected = false; refresh(); return;
      }
      state.mode = 'native'; state.roots = []; state.nativeRoot = null; state.nativePath = '/'; state.selection = null; refresh();
    } else { state.mode = 'browser'; state.selection = null; refresh(); }
  }

  container.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-files]');
    if (!btn) return;
    const action = btn.dataset.files;
    if (action === 'up') {
      if (state.mode === 'browser') {
        const up = parentPath(state.vfsPath);
        if (up && up !== state.vfsPath) { state.vfsPath = VFS_ROOTS.includes(up) || up === '/Home' ? up : (up.length < 5 ? '/Home' : up); }
        if (!state.vfsPath.startsWith('/Home')) state.vfsPath = '/Home';
      } else if (state.nativeRoot) { state.nativePath = parentPath(state.nativePath); }
      state.selection = null; refresh();
    } else if (action === 'refresh') refresh();
    else if (action === 'new-folder') newFolder();
    else if (action === 'upload') { uploadInput.value = ''; uploadInput.click(); }
    else if (action === 'download') downloadItem(selectedItem());
    else if (action === 'rename') renameItem(selectedItem());
    else if (action === 'delete') deleteItem(selectedItem());
    else if (action === 'export') exportCurrentVfs();
    else if (action === 'import') { importInput.value = ''; importInput.click(); }
    else if (action === 'mode') switchMode();
  });
  uploadInput.addEventListener('change', () => uploadFiles(uploadInput.files));
  importInput.addEventListener('change', () => { const f = importInput.files && importInput.files[0]; if (f) importFile(f); });
  const onNative = () => { const was = state.nativeConnected; state.nativeConnected = Boolean(native.getState().connected); if (state.mode === 'native' && was !== state.nativeConnected) { state.roots = []; state.nativeRoot = null; } refresh(); };
  window.addEventListener('hz-native-change', onNative);
  await refresh();
  return () => { window.removeEventListener('hz-native-change', onNative); };
}
