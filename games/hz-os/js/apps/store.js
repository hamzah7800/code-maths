/* HZ OS 0.1 App Store: web apps, web games, native Linux packages and Wine-compatible entries.
 * Native package installation requires the paired native runtime, explicit approval and the host
 * package manager. HZ OS never collects administrator passwords and never installs silently. */
import { STORE_ITEMS, STORE_CATEGORIES, getStoreItem } from '../catalog.js';
import { nativeApi } from '../native.js';

const KIND_LABELS = {
  'web-app': 'Web app', 'web-game': 'Web game', 'native-package': 'Native Linux package', 'wine-compatible': 'Wine-compatible application'
};
const KIND_BADGES = { 'web-app': 'web', 'web-game': 'web-game', 'native-package': 'native', 'wine-compatible': 'wine' };

export async function render(container, ctx) {
  const { getState, mutate, escapeHtml, getIcon } = ctx;
  const ui = {
    tab: 'browse', category: 'All', query: '', selectedId: null,
    nativeConnected: Boolean(ctx.native.getState().connected), packages: null, packagesError: '', loadingPackages: false, packageManager: null
  };
  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<div class="seg" role="tablist" aria-label="Store sections">' +
          '<button type="button" class="seg-btn active" data-store-tab="browse" role="tab">Browse</button>' +
          '<button type="button" class="seg-btn" data-store-tab="installed" role="tab">Installed</button>' +
          '<button type="button" class="seg-btn" data-store-tab="updates" role="tab">Updates <span class="badge hidden" id="storeUpdateCount">0</span></button>' +
          '<button type="button" class="seg-btn" data-store-tab="favourites" role="tab">Favourites</button>' +
        '</div>' +
        '<span class="grow"></span>' +
        '<input class="field store-search" id="storeSearch" type="search" placeholder="Search apps, games, packages…" aria-label="Search App Store">' +
        '<button class="btn small" type="button" data-store-action="refresh">' + getIcon('refresh', '', 14) + ' Refresh</button>' +
      '</div>' +
      '<div class="store-cats" id="storeCats"></div>' +
      '<div class="store-status" id="storeStatus"></div>' +
      '<div class="app-main store-main" id="storeMain"></div>' +
    '</div>';
  const main = container.querySelector('#storeMain');
  const cats = container.querySelector('#storeCats');
  const statusEl = container.querySelector('#storeStatus');
  const search = container.querySelector('#storeSearch');

  function favs() { return getState().favourites.apps || []; }
  function isFav(id) { return favs().includes(id); }
  function rec(item) { return (getState().installedStore || {})[item.id] || null; }
  function isInstalled(item) {
    const s = getState();
    if (item.kind === 'web-app') return (s.installedApps || []).includes(item.appId);
    if (item.kind === 'web-game') return (s.installedGames || []).includes(item.gameId);
    if (item.kind === 'wine-compatible') return true;
    if (item.kind === 'native-package') {
      const r = rec(item);
      const pkg = ui.packages && ui.packages.find((p) => p.id === item.packageId);
      return Boolean((r && r.installed) || (pkg && pkg.installed));
    }
    return false;
  }
  function updateAvailable(item) {
    const r = rec(item);
    if (!r) return false;
    if (item.kind === 'wine-compatible') return false;
    return Boolean(r.version && r.version !== item.version);
  }
  function updatableItems() { return STORE_ITEMS.filter((item) => isInstalled(item) && updateAvailable(item)); }
  function refreshUpdateBadge() {
    const count = updatableItems().length;
    const badge = container.querySelector('#storeUpdateCount');
    if (badge) { badge.textContent = String(count); badge.classList.toggle('hidden', count === 0); }
  }
  function setStatus(text, kind = '') {
    statusEl.className = 'store-status' + (kind ? ' ' + kind : '');
    statusEl.innerHTML = '';
    statusEl.textContent = text;
  }
  function renderCats() {
    cats.innerHTML = '';
    STORE_CATEGORIES.forEach((cat) => {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'chip' + (ui.category === cat ? ' active' : ''); btn.textContent = cat;
      btn.dataset.storeCategory = cat;
      btn.addEventListener('click', () => { ui.category = cat; ui.tab = 'browse'; syncTabs(); renderCats(); renderList(); });
      cats.appendChild(btn);
    });
    cats.classList.toggle('hidden', ui.tab !== 'browse');
  }
  function syncTabs() {
    container.querySelectorAll('[data-store-tab]').forEach((btn) => {
      const active = btn.dataset.storeTab === ui.tab;
      btn.classList.toggle('active', active); btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }
  function visibleItems() {
    let list = [...STORE_ITEMS];
    if (ui.tab === 'installed') list = list.filter(isInstalled);
    else if (ui.tab === 'updates') list = list.filter((item) => isInstalled(item) && updateAvailable(item));
    else if (ui.tab === 'favourites') list = list.filter((item) => isFav(item.id));
    else if (ui.category !== 'All') list = list.filter((item) => item.category === ui.category);
    const q = ui.query.trim().toLowerCase();
    if (q) list = list.filter((item) => [item.name, item.description, item.details, item.category, item.kind, KIND_LABELS[item.kind] || '', item.packageId || ''].join(' ').toLowerCase().includes(q));
    return list;
  }
  function buttonFor(item, context = 'card') {
    const installed = isInstalled(item);
    const actions = document.createElement('div'); actions.className = 'card-actions';
    const make = (label, cls, handler, opts = {}) => {
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn small ' + (cls || ''); btn.innerHTML = (opts.icon ? getIcon(opts.icon, '', 13) : '') + '<span>' + escapeHtml(label) + '</span>';
      btn.addEventListener('click', (event) => { event.stopPropagation(); handler(); });
      return btn;
    };
    if (item.kind === 'native-package' && !installed) {
      if (!ui.nativeConnected) actions.appendChild(make('Native required', 'native-required', () => explainNativeRequired(item)));
      else actions.appendChild(make('Install…', 'primary', () => installItem(item)));
    } else if (installed) {
      actions.appendChild(make(item.kind === 'wine-compatible' ? 'Open' : 'Launch', 'primary', () => launchItem(item), { icon: 'play' }));
      if (item.kind !== 'wine-compatible') actions.appendChild(make('Uninstall', 'danger', () => uninstallItem(item), { icon: 'trash' }));
      if (updateAvailable(item)) actions.prepend(make('Update', '', () => installItem(item, true), { icon: 'download' }));
    } else {
      actions.appendChild(make(item.kind === 'web-game' ? 'Install game' : 'Install', 'primary', () => installItem(item), { icon: 'download' }));
    }
    if (context === 'card') actions.appendChild(make('Details', '', () => openDetails(item)));
    return actions;
  }
  function renderList() {
    refreshUpdateBadge();
    const items = visibleItems();
    main.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div'); empty.className = 'empty';
      empty.textContent = ui.tab === 'installed' ? 'Nothing installed yet. Install a web app, game or native package from Browse.'
        : ui.tab === 'updates' ? 'No updates are available for installed items.'
        : ui.tab === 'favourites' ? 'No favourites yet. Use the star on any store entry.'
        : ui.query ? 'No store entries matched your search.' : 'No entries in this category.';
      main.appendChild(empty); return;
    }
    const grid = document.createElement('div'); grid.className = 'store-grid';
    items.forEach((item) => {
      const card = document.createElement('article'); card.className = 'store-card' + (ui.selectedId === item.id ? ' selected' : ''); card.dataset.storeItem = item.id;
      const head = document.createElement('div'); head.className = 'store-card-head';
      const icon = document.createElement('span'); icon.className = 'icon-tile'; icon.innerHTML = getIcon(item.icon || 'store', '', 20);
      const titles = document.createElement('div'); titles.className = 'grow';
      const title = document.createElement('div'); title.className = 'store-card-title'; title.textContent = item.name;
      const meta = document.createElement('div'); meta.className = 'store-card-meta'; meta.textContent = (KIND_LABELS[item.kind] || item.kind) + ' · ' + item.category;
      titles.append(title, meta);
      const star = document.createElement('button'); star.type = 'button'; star.className = 'icon-btn star' + (isFav(item.id) ? ' active' : ''); star.title = isFav(item.id) ? 'Remove from favourites' : 'Add to favourites'; star.setAttribute('aria-label', star.title); star.setAttribute('aria-pressed', isFav(item.id) ? 'true' : 'false'); star.innerHTML = getIcon('star', '', 16);
      star.addEventListener('click', (event) => {
        event.stopPropagation();
        const added = ctx.toggleFavourite('apps', item.id);
        ctx.toast((added ? 'Added ' : 'Removed ') + item.name + (added ? ' to' : ' from') + ' favourites', 'ok');
        renderList();
      });
      head.append(icon, titles, star);
      const kind = document.createElement('span'); kind.className = 'pill store-kind ' + KIND_BADGES[item.kind]; kind.textContent = KIND_LABELS[item.kind] || item.kind;
      const desc = document.createElement('p'); desc.className = 'store-desc'; desc.textContent = item.description;
      const tags = document.createElement('div'); tags.className = 'store-tags';
      if (isInstalled(item)) { const b = document.createElement('span'); b.className = 'pill ok'; b.textContent = 'Installed'; tags.appendChild(b); }
      if (updateAvailable(item)) { const b = document.createElement('span'); b.className = 'pill warn'; b.textContent = 'Update available'; tags.appendChild(b); }
      if (item.kind === 'native-package' && !ui.nativeConnected) { const b = document.createElement('span'); b.className = 'pill warn'; b.textContent = 'Native runtime required'; tags.appendChild(b); }
      card.append(head, kind, desc, tags, buttonFor(item, 'card'));
      card.addEventListener('click', (event) => { if (event.target.closest('button')) return; ui.selectedId = item.id; openDetails(item); });
      grid.appendChild(card);
    });
    main.appendChild(grid);
  }
  function openDetails(item) {
    ui.selectedId = item.id;
    const installed = isInstalled(item);
    const box = document.createElement('div'); box.className = 'stack';
    const kind = document.createElement('div'); kind.className = 'pill store-kind ' + KIND_BADGES[item.kind]; kind.textContent = KIND_LABELS[item.kind] || item.kind;
    const desc = document.createElement('p'); desc.style.margin = '0'; desc.textContent = item.description;
    const details = document.createElement('p'); details.className = 'note'; details.style.margin = '0'; details.textContent = item.details;
    const facts = document.createElement('div'); facts.className = 'kv';
    const addFact = (k, v) => { const row = document.createElement('div'); row.className = 'kv-row'; const kk = document.createElement('span'); kk.className = 'kv-k'; kk.textContent = k; const vv = document.createElement('span'); vv.className = 'kv-v'; vv.textContent = v; row.append(kk, vv); facts.appendChild(row); };
    addFact('Category', item.category); addFact('Version', item.version); addFact('Kind', KIND_LABELS[item.kind] || item.kind);
    if (item.packageId) addFact('Package id', item.packageId);
    if (installed) addFact('Status', 'Installed in HZ OS'); else addFact('Status', 'Not installed');
    if (item.kind === 'native-package') addFact('Runtime', ui.nativeConnected ? 'Native runtime connected' : 'Native runtime not paired (browser-only mode)');
    box.append(kind, desc, details, facts);
    if (item.kind === 'native-package') {
      const warn = document.createElement('div'); warn.className = 'warn-banner';
      warn.textContent = 'Native package. Installation uses the host package manager only after your explicit approval and may show the host administrator authorization prompt. HZ OS never installs silently and never asks for your password.';
      box.appendChild(warn);
    }
    if (item.kind === 'wine-compatible') {
      const warn = document.createElement('div'); warn.className = 'warn-banner';
      warn.textContent = 'Wine-compatible helper. No Windows software is bundled. .bat files must show source and be approved before running; Linux shell scripts are distinguished and never treated as BAT.';
      box.appendChild(warn);
    }
    const actions = [{ label: 'Close' }];
    if (item.kind === 'native-package' && !installed && !ui.nativeConnected) {
      actions.push({ label: 'Open Linux Native', onClick: () => ctx.openApp('linux') });
    } else if (installed) {
      if (updateAvailable(item)) actions.push({ label: 'Update', onClick: () => { setTimeout(() => installItem(item, true), 40); } });
      if (item.kind !== 'wine-compatible') actions.push({ label: 'Uninstall', className: 'danger', onClick: () => { setTimeout(() => uninstallItem(item), 40); } });
      actions.push({ label: item.kind === 'wine-compatible' ? 'Open' : 'Launch', className: 'primary', onClick: () => { setTimeout(() => launchItem(item), 40); } });
    } else {
      actions.push({ label: item.kind === 'web-game' ? 'Install game' : 'Install', className: 'primary', onClick: () => { setTimeout(() => installItem(item), 40); } });
    }
    ctx.showDialog({ title: item.name, wide: true, body: box, actions });
  }
  function explainNativeRequired(item) {
    ctx.showDialog({
      title: 'Native runtime required',
      body: '<p style="margin:0 0 8px">' + escapeHtml(item.name) + ' is a native Linux package. Browser-only HZ OS cannot install or run native packages.</p>' +
        '<p class="note" style="margin:0">Start and pair the optional Rust native companion under games/hz-os/native on a Linux host (or Crostini/WSL2 where supported), then approve the package installation explicitly.</p>',
      actions: [{ label: 'Close' }, { label: 'Open Linux Native', className: 'primary', onClick: () => ctx.openApp('linux') }]
    });
  }
  async function refreshNativePackages(showToast = false) {
    if (!ui.nativeConnected) { ui.packages = null; ui.packagesError = ''; ui.packageManager = null; renderStatus(); renderList(); return; }
    ui.loadingPackages = true; ui.packagesError = ''; renderStatus();
    try {
      const res = await nativeApi.packages();
      ui.packageManager = res.manager || 'none';
      ui.packages = Array.isArray(res.packages) ? res.packages : [];
      if (showToast) ctx.toast('Package status refreshed', 'ok');
    } catch (error) {
      ui.packages = null; ui.packagesError = error && error.message ? error.message : String(error);
    } finally { ui.loadingPackages = false; renderStatus(); renderList(); }
  }
  function renderStatus() {
    if (!ui.nativeConnected) {
      setStatus('Browser-only mode: web apps and games can be installed locally. Native Linux packages need the optional paired native runtime.', 'warn');
      return;
    }
    if (ui.loadingPackages) { setStatus('Checking native package manager…', ''); return; }
    if (ui.packagesError) { setStatus('Native package check failed: ' + ui.packagesError, 'err'); return; }
    if (ui.packageManager) setStatus('Native runtime connected. Detected package manager: ' + ui.packageManager + '. Native installs require explicit approval.', ui.packageManager === 'none' ? 'warn' : 'ok');
    else setStatus('Native runtime connected. Refresh to inspect the host package manager.', '');
  }
  async function installItem(item, isUpdate = false) {
    if (item.kind === 'web-app') {
      mutate((s) => {
        if (!s.installedApps.includes(item.appId)) s.installedApps.push(item.appId);
        s.installedStore = { ...(s.installedStore || {}), [item.id]: { kind: item.kind, version: item.version, installedAt: Date.now(), installed: true } };
      }, { reason: 'store-install', immediate: true });
      ctx.toast(item.name + ' installed as a web app', 'ok'); ctx.refreshDesktop(); renderList(); return;
    }
    if (item.kind === 'web-game') {
      mutate((s) => {
        if (!s.installedGames.includes(item.gameId)) s.installedGames.push(item.gameId);
        s.installedStore = { ...(s.installedStore || {}), [item.id]: { kind: item.kind, version: item.version, installedAt: Date.now(), installed: true } };
      }, { reason: 'store-install', immediate: true });
      ctx.toast(item.name + ' installed. A desktop shortcut was added.', 'ok'); ctx.refreshDesktop(); renderList(); return;
    }
    if (item.kind === 'wine-compatible') { ctx.openApp('wine'); return; }
    if (item.kind === 'native-package') {
      if (!ctx.native.isConnected()) { explainNativeRequired(item); return; }
      const ok = await ctx.confirmDialog(
        (isUpdate ? 'Update ' : 'Install ') + item.name + ' (native Linux package)?',
        'The native runtime will invoke the detected host package manager for package “' + (item.packageId || item.id) + '”.\n\nThis needs your explicit approval. The host may show its own administrator authorization dialog (for example polkit/pkexec). HZ OS does not collect passwords, does not install silently and does not bypass system permissions.',
        { confirmLabel: isUpdate ? 'Approve update' : 'Approve install', confirmId: 'storeNativeConfirm' }
      );
      if (!ok) { ctx.toast('Native install cancelled', ''); return; }
      setStatus('Installing ' + item.name + ' through the host package manager…', '');
      try {
        const res = await nativeApi.packageInstall(item.packageId, true);
        mutate((s) => {
          s.installedStore = { ...(s.installedStore || {}), [item.id]: { kind: item.kind, version: item.version, hostVersion: res && res.version ? res.version : null, installedAt: Date.now(), installed: true } };
        }, { reason: 'native-install', immediate: true });
        ctx.toast((res && res.message) ? res.message : (item.name + ' installed'), 'ok');
        await refreshNativePackages(false); ctx.refreshDesktop(); renderList();
      } catch (error) {
        ctx.toast('Native install failed: ' + (error && error.message ? error.message : String(error)), 'err');
        setStatus('Native install failed: ' + (error && error.message ? error.message : String(error)), 'err');
      }
      return;
    }
  }
  async function uninstallItem(item) {
    if (item.kind === 'wine-compatible') return;
    if (item.kind === 'native-package') {
      if (!ctx.native.isConnected()) { explainNativeRequired(item); return; }
      const ok = await ctx.confirmDialog('Uninstall ' + item.name + ' (native Linux package)?', 'The native runtime will ask the host package manager to remove package “' + (item.packageId || item.id) + '”. Administrator authorization may be requested by the host. HZ OS will not silently elevate rights.', { danger: true, confirmLabel: 'Approve uninstall', confirmId: 'storeNativeConfirm' });
      if (!ok) return;
      try {
        const res = await nativeApi.packageUninstall(item.packageId, true);
        mutate((s) => { if (s.installedStore) delete s.installedStore[item.id]; }, { reason: 'native-uninstall', immediate: true });
        ctx.toast((res && res.message) ? res.message : (item.name + ' uninstalled'), 'ok');
        await refreshNativePackages(false); ctx.refreshDesktop(); renderList();
      } catch (error) { ctx.toast('Native uninstall failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
      return;
    }
    const ok = await ctx.confirmDialog('Uninstall ' + item.name + '?', item.kind === 'web-game' ? 'This removes the game shortcut and installed record from HZ OS. The game remains available to install again.' : 'This removes the web app and its desktop shortcut from HZ OS. Local app data stays in this browser profile until you reset HZ OS.', { danger: true, confirmLabel: 'Uninstall' });
    if (!ok) return;
    mutate((s) => {
      if (item.kind === 'web-app') s.installedApps = (s.installedApps || []).filter((id) => id !== item.appId);
      if (item.kind === 'web-game') s.installedGames = (s.installedGames || []).filter((id) => id !== item.gameId);
      if (s.installedStore) delete s.installedStore[item.id];
    }, { reason: 'store-uninstall', immediate: true });
    ctx.toast(item.name + ' uninstalled', 'ok'); ctx.refreshDesktop(); renderList();
  }
  async function launchItem(item) {
    if (!isInstalled(item)) { ctx.toast(item.name + ' is not installed', 'warn'); return; }
    if (item.kind === 'web-app') { ctx.openApp(item.appId); return; }
    if (item.kind === 'web-game') { ctx.openApp('games', { play: item.gameId }); return; }
    if (item.kind === 'wine-compatible') { ctx.openApp('wine'); return; }
    if (item.kind === 'native-package') {
      if (!ctx.native.isConnected()) { explainNativeRequired(item); return; }
      const ok = await ctx.confirmDialog('Launch ' + item.name + ' natively?', 'The native runtime will start the installed Linux application “' + (item.packageId || item.id) + '” on the host. Only approved applications can be launched.', { confirmLabel: 'Approve launch', confirmId: 'storeLaunchConfirm' });
      if (!ok) return;
      try {
        const res = await nativeApi.launchApp(item.packageId, true);
        ctx.toast((res && res.message) ? res.message : ('Started ' + item.name), 'ok');
      } catch (error) { ctx.toast('Native launch failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
    }
  }

  container.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-store-tab]');
    if (tab) { ui.tab = tab.dataset.storeTab; syncTabs(); renderCats(); renderList(); return; }
    const cat = event.target.closest('[data-store-category]');
    if (cat) { ui.category = cat.dataset.storeCategory; renderCats(); renderList(); return; }
    const action = event.target.closest('[data-store-action]');
    if (action && action.dataset.storeAction === 'refresh') {
      refreshNativePackages(true).catch(() => {});
      if (!ui.nativeConnected) ctx.toast('Browser-only mode: no native packages to refresh.', 'warn');
      ctx.refreshDesktop(); renderList();
    }
  });
  search.addEventListener('input', () => { ui.query = search.value; renderList(); });
  const onNative = () => { ui.nativeConnected = ctx.native.isConnected(); renderStatus(); refreshNativePackages(false).catch(() => {}); renderList(); };
  window.addEventListener('hz-native-change', onNative);
  syncTabs(); renderCats(); renderStatus(); renderList();
  refreshNativePackages(false).catch(() => {});
  return () => { window.removeEventListener('hz-native-change', onNative); };
}
