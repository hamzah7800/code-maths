(function () {
  'use strict';

  var CFG = window.CM_WEB_PROXY_CONFIG || {};
  var SEARCH = CFG.searchEngines || {
    duckduckgo: { name: 'DuckDuckGo', url: 'https://html.duckduckgo.com/html/?q=' }
  };
  var SETTINGS_KEY = 'cm.proxy.settings.v1';
  var SESSION_KEY = 'cm.proxy.session.v1';
  var WARP_TOKEN_KEY = 'cm.proxy.warp.token.v1';
  var SEARCH_HISTORY_KEY = 'cm.proxy.searchHistory.v1';
  var SEARCH_HISTORY_MAX = 20;
  var BOOKMARKS_KEY = 'cm.proxy.bookmarks.v1';
  var BOOKMARKS_MAX = 40;
  var THEME_KEY = 'cm.proxy.theme.v1';
  var SUGGEST_CACHE_KEY = 'cm.proxy.suggestCache.v1';
  var TABS_KEY = 'cm.proxy.tabs.v1';
  var TABS_MAX = 8;
  var TABS_HISTORY_MAX = 50;
  var CLOSED_TABS_MAX = 3;
  var DIAG_GROUPS = ['application', 'backend', 'proxy', 'browser', 'network', 'compatibility', 'storage', 'warp', 'security'];
  var DIAG_SNAPSHOT_KEY = 'cm.proxy.diagSnapshots.v1';
  var DIAG_SNAPSHOTS_MAX = 5;
  var DIAG_ROWS_MAX = 120;
  var RECENT_KEY = 'cm.proxy.recent.v1';
  var RECENT_MAX = 12;
  var ERROR_MESSAGES = {
    MISSING_URL: 'No address was given to the proxy.',
    INVALID_URL: 'That is not a valid web address.',
    INVALID_HOST: 'That web address is not valid.',
    BAD_SCHEME: 'Only http:// and https:// addresses are allowed.',
    CREDENTIALS_IN_URL: 'Addresses with usernames or passwords are not allowed.',
    BAD_PORT: 'Only standard web ports (80 and 443) are allowed.',
    LOCAL_HOST: 'Local, private-network and cloud-metadata addresses are blocked.',
    PRIVATE_IP: 'Private, loopback, link-local, metadata and reserved network addresses are blocked.',
    HOST_NOT_ALLOWED: 'This deployment uses a restricted allowlist, and this destination is not on it.',
    BLOCKED_HOST: 'This destination is blocked by the proxy blocklist.',
    CONTENT_BLOCKED_ADULT: 'This destination matches the adult-content filter. The filter uses a small list and heuristics and can make mistakes.',
    CONTENT_BLOCKED_MALICIOUS: 'This destination is on the malicious-website blocklist.',
    DANGEROUS_DOWNLOAD: 'Executable and installer downloads are blocked by the proxy content policy.',
    DNS_FAILED: 'That domain could not be resolved.',
    TLS_FAILED: 'The upstream website presented an invalid or untrusted TLS certificate. Certificate checks were not bypassed.',
    ACCESS: 'That website could not be reached.',
    NETWORK: 'The website could not be reached from the proxy.',
    TIMEOUT: 'The website took too long to respond.',
    TOO_LARGE: 'The response is larger than the proxy size limit.',
    TOO_MANY_REDIRECTS: 'The website redirected too many times.',
    BAD_REDIRECT: 'The website returned an invalid redirect.',
    REDIRECT_LOOP: 'The website entered a redirect loop, so the proxy stopped following it.',
    DISABLED: 'The web proxy is disabled on this deployment.',
    CANCELLED: 'The request was cancelled.',
    BAD_ENCODING: 'The website sent a compressed response the proxy could not read.',
    REWRITE_FAILED: 'The proxy could not safely rewrite this file, so it was not served broken.',
    RATE_LIMITED: 'Too many requests from this client. Try again later.',
    REQUEST_TOO_LARGE: 'The request is larger than the proxy limit.',
    WARP_UNAVAILABLE: 'The WARP gateway could not establish a connection through Cloudflare WARP.',
    METHOD_NOT_ALLOWED: 'The proxy does not allow that request method for this endpoint.',
    UPSTREAM_ERROR: 'The upstream website returned an error response.',
    INVALID_JSON: 'The website returned invalid JSON.',
    LOGIN_SESSIONS_DISABLED: 'Login sessions are disabled because WEB_PROXY_SESSION_SECRET is not configured.',
    SITE_TOKEN_INVALID: 'The page site token is missing or does not match this host.',
    SESSION_TOO_LARGE: 'The website cookie jar is too large for the session cookie limit.',
    INVALID_COOKIE: 'The website sent an invalid cookie value.',
    INVALID_COOKIE_SYNC: 'The cookie sync request was invalid.',
    SUGGEST_UNAVAILABLE: 'Search suggestions are temporarily unavailable.',
    WARP_NOT_CONFIGURED: 'Enter a valid WARP gateway URL in Settings, or switch to Normal proxy.',
    WARP_ROUTE_UNAVAILABLE: 'The WARP gateway is connected, but the page route is not ready yet. Check the gateway token or session.'
  };
  var state = {
    backend: '',
    engine: CFG.defaultSearchEngine || 'duckduckgo',
    backendOnline: false,
    health: null,
    remoteBackendUrlActive: false,
    history: [],
    index: -1,
    current: null,
    recentSites: [],
    loading: false,
    loadTimer: 0,
    fallbackTimer: 0,
    embedFallback: '',
    pendingOriginal: '',
    diagRows: [],
    diagDescriptors: {},
    inspectCache: {},
    lastInspect: null,
    compatDismissed: {},
    compatSeq: 0,
    diagnosticsOpen: false,
    diagPrevFrame: false,
    diagRunning: false,
    lastLoadStart: 0,
    loadSeq: 0,
    lastProbe: null,
    activeRoute: '',
    activeProxyBase: '',
    offlineNote: '',
    searchHistory: [],
    bookmarks: [],
    theme: 'dark',
    diagFilter: 'all',
    suggest: { seq: 0, timer: 0, items: [], query: '', loading: false, controller: null, cache: {}, cacheOrder: [] },
    activeTab: 'browse',
    browseMode: 'proxy',
    appFrames: {},
    playerMode: null,
    pageTabs: [],
    activePageTabId: '',
    closedPageTabs: [],
    pageTabSeq: 0,
    diagSnapshots: [],
    compatLabRunning: false,
    compatLabFrame: null,
    lastRenderReport: null,
    lastPerf: null,
    frameErrors: [],
    resizeRaf: 0,
    warp: createWarpState()
  };
  var $ = function (id) { return document.getElementById(id); };

  function createWarpState() {
    return {
      enabled: false,
      mode: 'auto',
      gatewayUrl: '',
      token: '',
      checkSeq: 0,
      gatewayOk: false,
      reachedGateway: false,
      warp: null,
      checking: false,
      checkPromise: null,
      lastChecked: 0,
      lastError: '',
      clientLatencyMs: null,
      testLatencyMs: null,
      proxyBase: '',
      sessionExpiresAt: 0,
      controlling: false,
      controlAction: '',
      controlError: '',
      controlResult: null,
      failedAction: '',
      normalConnectivity: null
    };
  }
  function validWarpMode(mode) {
    return mode === 'warp' || mode === 'auto' || mode === 'normal' ? mode : 'normal';
  }
  function normalizeGatewayUrl(raw) {
    var value = String(raw == null ? '' : raw).trim();
    if (!value) return '';
    try {
      var u = new URL(value, location.href);
      var localHttp = u.protocol === 'http:' && ['localhost', '127.0.0.1', '::1', '[::1]'].indexOf(u.hostname.toLowerCase()) !== -1;
      if (u.protocol !== 'https:' && !localHttp) return '';
      if (u.username || u.password) return '';
      u.hash = '';
      u.search = '';
      return u.href.replace(/\/+$/, '');
    } catch (e) { return ''; }
  }

  function loadSettings() {
    state.backend = CFG.backendUrl || '';
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null'); } catch (e) { saved = null; }
    if (saved) {
      if (typeof saved.backend === 'string') state.backend = saved.backend.trim();
      if (typeof saved.engine === 'string' && SEARCH[saved.engine]) state.engine = saved.engine;
      if (typeof saved.warpEnabled === 'boolean') state.warp.enabled = saved.warpEnabled;
      if (typeof saved.warpMode === 'string') state.warp.mode = validWarpMode(saved.warpMode);
      if (typeof saved.warpGatewayUrl === 'string') state.warp.gatewayUrl = normalizeGatewayUrl(saved.warpGatewayUrl) || saved.warpGatewayUrl.trim();
      if (['auto', 'light', 'dark'].indexOf(saved.theme) !== -1) state.theme = saved.theme;
      if (saved.browseMode === 'native' || saved.browseMode === 'proxy') state.browseMode = saved.browseMode;
    }
    try { state.warp.token = sessionStorage.getItem(WARP_TOKEN_KEY) || ''; } catch (e) {}
    if (!SEARCH[state.engine]) state.engine = Object.keys(SEARCH)[0];
  }
  function applyTheme() {
    var root = document.documentElement;
    if (state.theme === 'light' || state.theme === 'dark') root.setAttribute('data-theme', state.theme);
    else root.removeAttribute('data-theme');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      var dark = state.theme === 'dark' || (state.theme === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
      meta.setAttribute('content', dark ? '#151b23' : '#ffffff');
    }
  }
  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({
        backend: state.backend,
        engine: state.engine,
        theme: state.theme,
        browseMode: state.browseMode,
        warpEnabled: state.warp.enabled,
        warpMode: validWarpMode(state.warp.mode),
        warpGatewayUrl: state.warp.gatewayUrl
      }));
    } catch (e) {}
    try {
      if (state.warp.token) sessionStorage.setItem(WARP_TOKEN_KEY, state.warp.token);
      else sessionStorage.removeItem(WARP_TOKEN_KEY);
    } catch (e) {}
  }
  /* ---------- independent page tabs (bounded state, inactive iframe released) ---------- */
  function makePageTabId() {
    state.pageTabSeq += 1;
    return 'ptab-' + Date.now().toString(36) + '-' + state.pageTabSeq;
  }
  function sanitizeTabHistory(list) {
    if (!Array.isArray(list)) return [];
    var out = [];
    list.forEach(function (item) {
      if (!item || typeof item.url !== 'string' || !isValidHttpUrl(item.url)) return;
      var url = item.url.slice(0, 2048);
      out.push({ url: url, display: typeof item.display === 'string' ? item.display.slice(0, 2048) : url });
    });
    return out.length > TABS_HISTORY_MAX ? out.slice(-TABS_HISTORY_MAX) : out;
  }
  function normalizePageTab(raw, fallbackId) {
    var id = raw && typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 60) : (fallbackId || makePageTabId());
    var history = sanitizeTabHistory(raw && raw.history);
    var index = Math.max(-1, Math.min(Number(raw && raw.index) || -1, history.length - 1));
    if (history.length && index < 0) index = history.length - 1;
    var current = index >= 0 ? { url: history[index].url, display: history[index].display } : null;
    if (current && raw && raw.current && typeof raw.current.title === 'string') current.title = raw.current.title.slice(0, 140);
    return { id: id, history: history, index: index, current: current };
  }
  function blankPageTab(id) {
    return { id: id || makePageTabId(), history: [], index: -1, current: null };
  }
  function activePageTab() {
    for (var i = 0; i < state.pageTabs.length; i++) {
      if (state.pageTabs[i].id === state.activePageTabId) return state.pageTabs[i];
    }
    if (!state.pageTabs.length) {
      var blank = blankPageTab();
      state.pageTabs.push(blank);
      state.activePageTabId = blank.id;
    }
    state.activePageTabId = state.pageTabs[0].id;
    return state.pageTabs[0];
  }
  function syncStateFromActiveTab() {
    var tab = activePageTab();
    state.history = tab.history.slice();
    state.index = tab.index;
    state.current = tab.current ? { url: tab.current.url, display: tab.current.display, title: tab.current.title || '' } : null;
  }
  function syncActiveTabFromState() {
    var tab = activePageTab();
    tab.history = sanitizeTabHistory(state.history);
    tab.index = Math.max(-1, Math.min(Number(state.index) || -1, tab.history.length - 1));
    if (tab.history.length && tab.index < 0) tab.index = tab.history.length - 1;
    tab.current = tab.index >= 0 && tab.history[tab.index] ? { url: tab.history[tab.index].url, display: tab.history[tab.index].display } : null;
    if (tab.current && state.current && state.current.url === tab.current.url && state.current.title) tab.current.title = String(state.current.title).slice(0, 140);
  }
  function persistPageTabs() {
    try {
      sessionStorage.setItem(TABS_KEY, JSON.stringify({
        active: state.activePageTabId,
        tabs: state.pageTabs.slice(0, TABS_MAX).map(function (tab) {
          return { id: tab.id, history: tab.history.slice(-TABS_HISTORY_MAX), index: tab.index, current: tab.current };
        }),
        closed: state.closedPageTabs.slice(0, CLOSED_TABS_MAX)
      }));
    } catch (e) {}
  }
  function tabTitle(tab) {
    if (tab && tab.current && tab.current.url) {
      if (tab.current.title) return String(tab.current.title).slice(0, 48);
      try {
        var u = new URL(tab.current.url);
        var label = u.hostname.replace(/^www\./, '');
        if (u.pathname && u.pathname !== '/') label += u.pathname.slice(0, 24);
        return label.slice(0, 48) || 'Page';
      } catch (e) { return 'Page'; }
    }
    return 'New tab';
  }
  function renderPageTabs() {
    var wrap = $('pageTabs');
    var list = $('pageTabList');
    if (!wrap || !list) return;
    wrap.hidden = false;
    list.innerHTML = '';
    state.pageTabs.forEach(function (tab) {
      var active = tab.id === state.activePageTabId;
      var el = document.createElement('div');
      el.className = 'page-tab';
      el.setAttribute('role', 'tab');
      el.setAttribute('aria-selected', active ? 'true' : 'false');
      el.setAttribute('tabindex', active ? '0' : '-1');
      el.setAttribute('data-page-tab', tab.id);
      el.title = tabTitle(tab) + (tab.current ? ' — ' + tab.current.url : '');
      var title = document.createElement('span');
      title.className = 'page-tab-title';
      title.textContent = tabTitle(tab);
      el.appendChild(title);
      var close = document.createElement('button');
      close.type = 'button';
      close.className = 'page-tab-close';
      close.setAttribute('aria-label', 'Close tab ' + tabTitle(tab));
      close.setAttribute('data-close-tab', tab.id);
      close.title = 'Close tab';
      close.textContent = '×';
      close.addEventListener('click', function (e) { e.stopPropagation(); closePageTab(tab.id); });
      el.appendChild(close);
      if (active) el.setAttribute('aria-current', 'page');
      el.addEventListener('click', function () { switchPageTab(tab.id); });
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchPageTab(tab.id); }
      });
      list.appendChild(el);
    });
    if ($('restorePageTabBtn')) $('restorePageTabBtn').disabled = !state.closedPageTabs.length;
    if ($('duplicatePageTabBtn')) $('duplicatePageTabBtn').disabled = false;
  }
  function clearFrameNavigation() {
    var frame = $('frame');
    if (!frame) return;
    var current = frame.getAttribute('src');
    // An iframe with no src attribute already shows the initial about:blank document. Assigning
    // about:blank again forces an extra navigation, layout and load event during startup.
    if (current && current !== 'about:blank') frame.src = 'about:blank';
  }
  function resetNavigationView() {
    state.loadSeq += 1;
    clearTimeout(state.loadTimer);
    state.loading = false;
    setProgress(false);
    hideError();
    hideSuggestPanel();
    hideCompatBanner();
    state.compatSeq += 1;
    state.lastProbe = null;
    $('loader').classList.add('hidden');
    $('frame').classList.remove('show');
    clearFrameNavigation();
  }
  function activatePageTabView() {
    syncStateFromActiveTab();
    if (state.diagnosticsOpen) {
      state.diagnosticsOpen = false;
      $('diagnosticsPanel').classList.add('hidden');
      $('diagnosticsBtn').classList.remove('active');
    }
    if (state.activeTab !== 'browse') deactivateAppTab();
    resetNavigationView();
    if (state.current && state.current.url) {
      $('addressInput').value = state.current.url;
      setSecurity(state.current.url);
      updateHistoryButtons();
      loadTarget(state.current.url, false);
    } else {
      $('addressInput').value = '';
      setSecurity('');
      updateHistoryButtons();
      showHome();
    }
    syncActiveTabFromState();
    persistPageTabs();
    renderPageTabs();
  }
  function switchPageTab(id) {
    if (!id || id === state.activePageTabId) return;
    var next = null;
    for (var i = 0; i < state.pageTabs.length; i++) if (state.pageTabs[i].id === id) next = state.pageTabs[i];
    if (!next) return;
    syncActiveTabFromState();
    state.activePageTabId = id;
    activatePageTabView();
    saveSession();
  }
  function newPageTab(url) {
    if (state.pageTabs.length >= TABS_MAX) { showToast('Tab limit reached (' + TABS_MAX + '). Close a tab first.'); return false; }
    syncActiveTabFromState();
    var tab = blankPageTab();
    if (url && isValidHttpUrl(url)) {
      tab.history = [{ url: url, display: url }];
      tab.index = 0;
      tab.current = { url: url, display: url };
    }
    state.pageTabs.push(tab);
    state.activePageTabId = tab.id;
    activatePageTabView();
    saveSession();
    return true;
  }
  function duplicatePageTab() {
    if (state.pageTabs.length >= TABS_MAX) { showToast('Tab limit reached (' + TABS_MAX + '). Close a tab first.'); return; }
    syncActiveTabFromState();
    var source = activePageTab();
    var copy = normalizePageTab({ history: source.history.slice(), index: source.index, current: source.current ? { url: source.current.url, display: source.current.display, title: source.current.title || '' } : null });
    state.pageTabs.push(copy);
    state.activePageTabId = copy.id;
    activatePageTabView();
    saveSession();
    showToast('Tab duplicated');
  }
  function closePageTab(id) {
    syncActiveTabFromState();
    var idx = -1;
    for (var i = 0; i < state.pageTabs.length; i++) if (state.pageTabs[i].id === id) idx = i;
    if (idx < 0) return;
    var closing = state.pageTabs[idx];
    if (closing.current || closing.history.length) {
      state.closedPageTabs.unshift({ history: closing.history.slice(), index: closing.index, current: closing.current ? { url: closing.current.url, display: closing.current.display, title: closing.current.title || '' } : null });
      state.closedPageTabs = state.closedPageTabs.slice(0, CLOSED_TABS_MAX);
    }
    if (state.pageTabs.length <= 1) {
      var only = state.pageTabs[0];
      only.history = [];
      only.index = -1;
      only.current = null;
      syncStateFromActiveTab();
      if (state.activeTab !== 'browse') deactivateAppTab();
      resetNavigationView();
      showHome();
      saveSession();
      renderPageTabs();
      showToast('Tab closed');
      return;
    }
    var wasActive = closing.id === state.activePageTabId;
    state.pageTabs.splice(idx, 1);
    if (wasActive) {
      var nextTab = state.pageTabs[Math.min(idx, state.pageTabs.length - 1)];
      state.activePageTabId = nextTab.id;
      activatePageTabView();
      saveSession();
    } else {
      persistPageTabs();
      renderPageTabs();
    }
    showToast('Tab closed');
  }
  function restoreClosedPageTab() {
    if (!state.closedPageTabs.length) { showToast('No closed tab to restore.'); return; }
    if (state.pageTabs.length >= TABS_MAX) { showToast('Tab limit reached (' + TABS_MAX + '). Close a tab first.'); return; }
    syncActiveTabFromState();
    var saved = state.closedPageTabs.shift();
    var tab = normalizePageTab(saved);
    state.pageTabs.push(tab);
    state.activePageTabId = tab.id;
    activatePageTabView();
    saveSession();
    showToast('Tab restored');
  }
  function loadSession() {
    var loadedTabs = [];
    var loadedActive = '';
    var loadedClosed = [];
    try {
      var savedTabs = JSON.parse(sessionStorage.getItem(TABS_KEY) || 'null');
      if (savedTabs && Array.isArray(savedTabs.tabs)) {
        savedTabs.tabs.slice(0, TABS_MAX).forEach(function (raw) {
          var tab = normalizePageTab(raw);
          if (tab) loadedTabs.push(tab);
        });
        loadedActive = typeof savedTabs.active === 'string' ? savedTabs.active : '';
        if (Array.isArray(savedTabs.closed)) {
          savedTabs.closed.slice(0, CLOSED_TABS_MAX).forEach(function (raw) { var c = normalizePageTab(raw); if (c) loadedClosed.push(c); });
        }
      }
    } catch (e) { loadedTabs = []; }
    if (!loadedTabs.length) {
      var legacy = null;
      try { legacy = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { legacy = null; }
      var first = blankPageTab('ptab-default');
      if (legacy && Array.isArray(legacy.history)) {
        var hist = sanitizeTabHistory(legacy.history);
        if (hist.length) {
          first.history = hist;
          first.index = Math.max(0, Math.min(Number(legacy.index) || 0, hist.length - 1));
          first.current = { url: hist[first.index].url, display: hist[first.index].display };
        }
      }
      loadedTabs = [first];
      loadedActive = first.id;
    }
    state.pageTabs = loadedTabs;
    state.closedPageTabs = loadedClosed;
    state.activePageTabId = loadedTabs.some(function (tab) { return tab.id === loadedActive; }) ? loadedActive : loadedTabs[0].id;
    syncStateFromActiveTab();
    renderPageTabs();
  }
  function saveSession() {
    syncActiveTabFromState();
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ history: state.history.slice(-50), index: state.index })); } catch (e) {}
    persistPageTabs();
    try { renderHomeRecent(); } catch (e) {}
  }

  function sameOriginEndpoint() {
    return new URL('/api/web', location.href).href;
  }
  function localFallbackEndpoint() {
    var local = String(CFG.localBackendUrl || '').trim();
    if (!local) return '';
    try {
      var u = new URL(local, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      if (!['localhost', '127.0.0.1'].includes(location.hostname)) return '';
      if (u.origin === location.origin) return '';
      return u.href;
    } catch (e) { return ''; }
  }
  function remoteFallbackEndpoint() {
    var remote = String(CFG.remoteBackendUrl || '').trim();
    if (!remote) return '';
    try {
      var u = new URL(remote, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      if (u.origin === location.origin) return '';
      return u.href;
    } catch (e) { return ''; }
  }
  function prefersRemoteEndpoint() {
    var host = String(location.hostname || '').toLowerCase();
    return host === 'github.io' || /\.github\.io$/.test(host) || /\.githubusercontent\.com$/.test(host);
  }
  function defaultEndpoint() {
    // Use same-origin /api/web first (Netlify, proxy-server on any port, same-origin hosting).
    // Static dev servers fall back to localBackendUrl after a failed health check; GitHub Pages
    // and other static hosts fall back to remoteBackendUrl (deployed Netlify /api/web).
    if (state.localBackendUrlActive) {
      var fallback = localFallbackEndpoint();
      if (fallback) return fallback;
    }
    if (state.remoteBackendUrlActive || prefersRemoteEndpoint()) {
      var remote = remoteFallbackEndpoint();
      if (remote) return remote;
    }
    return sameOriginEndpoint();
  }
  function endpoint() {
    var raw = (state.backend || '').trim();
    if (!raw) return defaultEndpoint();
    try {
      var u = new URL(raw, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return defaultEndpoint();
      return u.href;
    } catch (e) { return defaultEndpoint(); }
  }
  function buildProxyUrl(base, target) {
    return base + (base.includes('?') ? '&' : '?') + 'url=' + encodeURIComponent(target);
  }
  function proxyUrlFor(target) {
    var route = resolvedProxyBase(target);
    return buildProxyUrl(route.base || endpoint(), target);
  }

  function warpConfigured() {
    return Boolean(state.warp.enabled && normalizeGatewayUrl(state.warp.gatewayUrl));
  }
  function warpConfirmed() {
    var warp = state.warp.warp;
    return Boolean(state.warp.gatewayOk && warp && warp.connected === true && warp.confirmed === true);
  }
  function warpRouteUsable() {
    var expiresAt = Number(state.warp.sessionExpiresAt) || 0;
    return Boolean(warpConfigured() && warpConfirmed() && state.warp.proxyBase && (!expiresAt || Date.now() < expiresAt - 15000));
  }
  function gatewayBase() { return normalizeGatewayUrl(state.warp.gatewayUrl); }
  function gatewayUrlFor(path) {
    var base = gatewayBase();
    return base ? base + path : '';
  }
  function gatewayHeaders(extra) {
    var headers = extra || {};
    if (state.warp.token) headers['X-Warp-Gateway-Token'] = state.warp.token;
    return headers;
  }
  function gatewayHostLabel() {
    try { return new URL(gatewayBase()).host; } catch (e) { return gatewayBase() ? 'gateway' : 'not configured'; }
  }
  function siteOriginInfo() {
    var info = state.health && state.health.serviceWorkers && state.health.serviceWorkers.siteOrigins;
    if ((!info || !info.enabled) && state.warp.status && state.warp.status.serviceWorkers) info = state.warp.status.serviceWorkers.siteOrigins;
    if (info && info.enabled && info.domain) return info;
    var cfg = CFG.siteOrigin;
    if (cfg && cfg.domain) return { enabled: true, scheme: cfg.scheme === 'http' ? 'http' : 'https', domain: String(cfg.domain).toLowerCase(), port: cfg.port || '' };
    return null;
  }
  var SITE_BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
  function encodeSiteLabelJs(target) {
    var u;
    try { u = new URL(target); } catch (e) { return ''; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    var host = u.hostname.toLowerCase().replace(/\.$/, '');
    var bytes = [];
    for (var i = 0; i < host.length; i++) { var code = host.charCodeAt(i); if (code > 127) return ''; bytes.push(code); }
    if (!bytes.length || bytes.length > 37) return '';
    var bits = 0, value = 0, out = '';
    for (var j = 0; j < bytes.length; j++) {
      value = (value << 8) | bytes[j];
      bits += 8;
      while (bits >= 5) { out += SITE_BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    }
    if (bits > 0) out += SITE_BASE32[(value << (5 - bits)) & 31];
    var label = (u.protocol === 'https:' ? 's-' : 'h-') + out;
    return label.length <= 63 ? label : '';
  }
  function siteOriginUrlFor(target) {
    var info = siteOriginInfo();
    if (!info) return '';
    var label = encodeSiteLabelJs(target);
    if (!label) return '';
    var u;
    try { u = new URL(target); } catch (e) { return ''; }
    var port = info.port == null ? '' : String(info.port);
    var portPart = '';
    if (port && !(info.scheme === 'https' && port === '443') && !(info.scheme === 'http' && port === '80')) portPart = ':' + port;
    return info.scheme + '://' + label + '.' + String(info.domain).toLowerCase() + portPart + (u.pathname || '/') + u.search + u.hash;
  }
  function updateSiteOriginControls() {
    var info = siteOriginInfo();
    var url = currentUrl() ? siteOriginUrlFor(currentUrl()) : '';
    var btns = [$('siteOriginBtn'), $('siteOriginSettingsBtn')];
    for (var i = 0; i < btns.length; i++) {
      if (!btns[i]) continue;
      btns[i].hidden = !(info && info.enabled && currentUrl());
      btns[i].disabled = !url;
      btns[i].title = url ? ('Open on its isolated site origin: ' + url) : (info ? 'This address cannot use the site-origin gateway.' : 'Configure the isolated site-origin gateway to enable real service workers.');
    }
  }
  function openSiteOriginTab() {
    var target = currentUrl();
    var url = target ? siteOriginUrlFor(target) : '';
    if (!url) {
      showToast(siteOriginInfo() ? 'This address cannot use the isolated site origin.' : 'Service-worker origins are not configured on this backend.');
      return;
    }
    window.open(url, '_blank', 'noopener');
    showToast('Opening isolated site origin: ' + target);
  }
  function formatCheckedTime(ts) {
    if (!ts) return 'Never';
    try { return new Date(ts).toLocaleTimeString(); } catch (e) { return 'Just now'; }
  }

  // One of the six honest WARP states: not-configured, gateway-offline, gateway-online,
  // connected, connection-failed, unsupported. Never reports connected without confirmation.
  function warpIntegrationState() {
    var w = state.warp;
    if (typeof fetch !== 'function' || typeof AbortController !== 'function') {
      return { kind: 'unsupported', label: 'Unsupported environment', tone: 'bad' };
    }
    if (!w.enabled || !gatewayBase()) {
      return { kind: 'not-configured', label: 'Not configured', tone: '' };
    }
    if (w.checking) return { kind: 'checking', label: 'Checking gateway…', tone: 'warn' };
    if (warpRouteUsable()) return { kind: 'connected', label: 'Connected', tone: 'ok' };
    if (w.gatewayOk) return { kind: 'gateway-online', label: 'Gateway online', tone: 'warn' };
    if (w.lastChecked && w.reachedGateway) return { kind: 'connection-failed', label: 'Connection failed', tone: 'bad' };
    if (w.lastChecked) return { kind: 'gateway-offline', label: 'Gateway offline', tone: 'bad' };
    return { kind: 'not-configured', label: 'Not configured — not checked', tone: '' };
  }

  function routingModeLabel() {
    var w = state.warp;
    if (!w.enabled) return 'Normal proxy (WARP disabled)';
    if (w.mode === 'normal') return 'Normal proxy';
    if (!warpConfigured()) return w.mode === 'warp' ? 'WARP gateway (not configured)' : 'Automatic (normal proxy; gateway not configured)';
    if (w.mode === 'warp') return warpRouteUsable() ? 'WARP gateway' : 'WARP gateway (not ready)';
    return warpRouteUsable() ? 'Automatic — using WARP gateway' : 'Automatic — using normal proxy';
  }

  function resolvedProxyBase(target) {
    var normalBase = endpoint();
    var w = state.warp;
    if (isObviouslyPrivate(target)) {
      if (w.enabled && w.mode === 'warp') {
        return { mode: 'warp', base: '', blockedPrivate: true, reason: 'Private, loopback and internal destinations never use the WARP gateway.' };
      }
      return { mode: 'normal', base: normalBase };
    }
    if (!w.enabled || w.mode === 'normal') return { mode: 'normal', base: normalBase };
    if (!warpConfigured()) {
      if (w.mode === 'auto') return { mode: 'normal', base: normalBase, fallbackReason: 'WARP gateway URL is not configured.' };
      return { mode: 'warp', base: '', reason: 'WARP gateway URL is not configured.' };
    }
    if (warpRouteUsable()) return { mode: 'warp', base: w.proxyBase };
    if (w.mode === 'auto') return { mode: 'normal', base: normalBase, fallbackReason: w.lastError || 'WARP gateway is not confirmed.' };
    return { mode: 'warp', base: '', reason: w.checking ? 'The WARP gateway is still being checked.' : (w.lastError || 'WARP gateway is not confirmed as connected.') };
  }

  function ensureNormalBackend() {
    if (state.backendOnline) return Promise.resolve({ mode: 'normal', base: endpoint() });
    return checkBackend(true).then(function (ok) {
      if (ok) return { mode: 'normal', base: endpoint() };
      return {
        mode: 'normal',
        base: '',
        error: {
          title: 'Proxy backend is not reachable',
          message: 'This static site has no server of its own, so it needs a proxy backend to open web pages. Start the local server or deploy the Netlify function, then set the backend URL in Settings.',
          code: endpoint()
        }
      };
    });
  }

  function ensureRouteFor(target) {
    var w = state.warp;
    if (isObviouslyPrivate(target)) {
      if (w.enabled && w.mode === 'warp') {
        return Promise.resolve({
          mode: 'warp',
          base: '',
          error: {
            title: 'Blocked address',
            message: 'Private, loopback, internal and non-standard-port destinations are never routed through the WARP gateway.',
            code: 'PRIVATE_IP'
          }
        });
      }
      return ensureNormalBackend();
    }
    if (!w.enabled || w.mode === 'normal') {
      return ensureNormalBackend().then(function (route) {
        if (route.base) route.mode = 'normal';
        return route;
      });
    }
    if (!warpConfigured()) {
      if (w.mode === 'auto') {
        return ensureNormalBackend().then(function (route) {
          if (route.base) {
            route.mode = 'normal';
            route.fallbackReason = 'Automatic mode: WARP gateway is not configured, so normal proxy is used.';
          }
          return route;
        });
      }
      return Promise.resolve({
        mode: 'warp',
        base: '',
        error: {
          title: 'WARP gateway not configured',
          message: 'Enter a valid HTTPS WARP gateway URL in Settings, or switch to Normal proxy. No page was routed through the normal proxy in WARP-only mode.',
          code: 'WARP_NOT_CONFIGURED'
        }
      });
    }
    var fresh = w.lastChecked && (Date.now() - w.lastChecked) < 30000;
    var ready = (warpRouteUsable() && fresh) ? Promise.resolve(true) : checkWarpConnection(true, true);
    return ready.then(function () {
      if (warpRouteUsable()) return { mode: 'warp', base: w.proxyBase };
      if (w.mode === 'auto') {
        return ensureNormalBackend().then(function (route) {
          if (route.base) {
            route.mode = 'normal';
            route.fallbackReason = w.lastError || 'WARP gateway is unavailable or not confirmed.';
          }
          return route;
        });
      }
      return {
        mode: 'warp',
        base: '',
        error: {
          title: 'WARP gateway unavailable',
          message: (w.lastError || 'The WARP gateway is not confirmed as connected.') + ' No page was loaded through the normal proxy in WARP-only mode. Switch to Normal proxy or Automatic in Settings.',
          code: warpConfirmed() ? 'WARP_ROUTE_UNAVAILABLE' : 'WARP_UNAVAILABLE'
        }
      };
    });
  }

  function updateHomeNote(message) {
    var note = $('homeNote');
    if (!note) return;
    if (message) state.offlineNote = message;
    if (!state.backendOnline) {
      note.textContent = (state.offlineNote || 'Proxy backend is offline.') + (state.warp.enabled && state.warp.mode !== 'normal' ? ' WARP route: ' + routingModeLabel() + '.' : '');
      return;
    }
    var policy = (state.health && state.health.policy) || {};
    var mode = policy.mode || 'general';
    var policyText = mode === 'general'
      ? 'General public websites are allowed.'
      : mode === 'allowlist'
        ? 'Restricted allowlist mode is active.'
        : 'Content filtering is off; network safety blocks remain.';
    var loginOn = Boolean(state.health && state.health.features && state.health.features.loginSessions);
    var relayOn = Boolean(state.health && state.health.features && state.health.features.webSockets);
    var siteOn = Boolean(siteOriginInfo());
    var appWorkersOn = Boolean(window.isSecureContext && 'serviceWorker' in navigator && navigator.serviceWorker);
    note.textContent = 'Route: ' + routingModeLabel() + ' · ' + policyText +
      ' Logins: ' + (loginOn ? 'on' : 'off') + ' · WebSockets: ' + (relayOn ? 'on' : 'off') +
      ' · Service workers: ' + (appWorkersOn ? 'apps on' : 'apps unavailable') + ' / ' + (siteOn ? 'external proxy on' : 'external proxy restricted') + '.';
  }

  function showWarpNotice(kind, text) {
    var notice = $('warpNotice');
    var label = $('warpNoticeText');
    if (!notice || !label) return;
    label.textContent = text || '';
    notice.className = 'warp-notice' + (text ? ' ' + (kind || 'checking') : '');
    if (text) { void notice.offsetWidth; notice.classList.add('show'); }
    else notice.classList.remove('show');
  }

  function renderWarpPill() {
    var pill = $('warpPill');
    var text = $('warpPillText');
    if (!pill || !text) return;
    var w = state.warp;
    var route = 'normal';
    var label = 'WARP: Off';
    if (w.enabled) {
      if (w.mode === 'normal') {
        label = 'WARP: Normal';
      } else if (w.mode === 'auto') {
        route = warpRouteUsable() ? 'auto' : 'normal';
        label = warpRouteUsable() ? 'WARP: Auto → WARP' : 'WARP: Auto → Normal';
      } else if (warpRouteUsable()) {
        route = 'warp';
        label = 'WARP: Connected';
      } else if (w.checking) {
        route = 'warp-wait';
        label = 'WARP: Checking';
      } else if (warpConfirmed()) {
        route = 'warp-error';
        label = 'WARP: Setup needed';
      } else {
        route = 'warp-error';
        label = 'WARP: Unavailable';
      }
    }
    pill.dataset.route = route;
    text.textContent = label;
    pill.title = 'Routing: ' + routingModeLabel() + '. Open WARP settings.';
  }

  function warpControlPhase() {
    var w = state.warp;
    if (w.controlling) return w.controlAction === 'disconnect' ? 'disconnecting' : 'connecting';
    if (w.controlError || w.failedAction) return 'failed';
    if (warpRouteUsable()) return 'connected';
    if (w.enabled && warpConfigured() && w.lastChecked && !w.gatewayOk) return 'failed';
    return 'disconnected';
  }

  function warpStatusLineText(phase) {
    var w = state.warp;
    var warp = w.warp || {};
    if (!w.enabled) return { text: 'WARP is off. Normal HTTP proxy is used.', tone: '' };
    if (!warpConfigured()) return { text: 'Enter a valid HTTPS WARP gateway URL in advanced gateway settings.', tone: 'warn' };
    if (phase === 'connecting') return { text: 'Connecting — running warp-cli connect and verifying Cloudflare trace and routing…', tone: 'warn' };
    if (phase === 'disconnecting') return { text: 'Disconnecting — running warp-cli disconnect and checking normal routing…', tone: 'warn' };
    if (w.checking) return { text: 'Checking the gateway and real WARP state…', tone: 'warn' };
    if (phase === 'connected') {
      var where = [warp.colo ? 'colo ' + warp.colo : '', warp.egressIp ? 'egress ' + warp.egressIp : ''].filter(Boolean).join(', ');
      var routing = w.mode === 'normal' ? ' Normal proxy routing is selected.' : '';
      return { text: 'Connected — WARP confirmed by Cloudflare' + (where ? ' (' + where + ')' : '') + '.' + routing, tone: 'ok' };
    }
    if (phase === 'failed') {
      return { text: 'Failed — ' + (w.controlError || w.lastError || 'the WARP gateway could not be confirmed.'), tone: 'bad' };
    }
    if (w.lastChecked && w.gatewayOk) {
      var why = w.lastError ? ' ' + w.lastError : '';
      return { text: 'Disconnected — using the normal HTTP proxy.' + why, tone: '' };
    }
    return { text: 'Disconnected — click Connect to start WARP.', tone: '' };
  }

  function renderWarpUi() {
    var w = state.warp;
    var configured = warpConfigured();
    var phase = warpControlPhase();

    var control = $('warpModeControl');
    if (control) control.dataset.mode = validWarpMode(w.mode);
    var modeButtons = document.querySelectorAll('#warpModeControl [data-warp-mode]');
    for (var i = 0; i < modeButtons.length; i++) {
      var modeBtn = modeButtons[i];
      var on = modeBtn.getAttribute('data-warp-mode') === validWarpMode(w.mode);
      modeBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      modeBtn.disabled = Boolean(w.checking || w.controlling);
    }
    var dot = $('warpSectionDot');
    if (dot) dot.className = 'warp-dot' + (w.checking ? ' available' : phase === 'connected' ? ' connected' : phase === 'failed' ? ' error' : '');

    var primary = $('warpPrimaryBtn');
    if (primary) {
      var labels = { disconnected: 'Connect', connecting: 'Connecting...', connected: 'Disconnect', disconnecting: 'Disconnecting...', failed: 'Retry' };
      primary.textContent = labels[phase] || 'Connect';
      primary.setAttribute('data-phase', phase);
      primary.disabled = Boolean(!w.enabled || !configured || w.checking || w.controlling);
      primary.title = phase === 'connected'
        ? 'Disconnect the Cloudflare WARP tunnel'
        : phase === 'failed'
          ? 'Retry the failed WARP action'
          : 'Connect the Cloudflare WARP tunnel';
    }

    var line = $('warpStatusLine');
    if (line) {
      var info = warpStatusLineText(phase);
      line.textContent = info.text;
      line.className = 'warp-status-line' + (info.tone ? ' ' + info.tone : '');
    }

    updateSiteOriginControls();
    renderWarpPill();
    updateHomeNote();
  }

  function requestWarpSession() {
    var sessionUrl = gatewayUrlFor('/api/warp/session');
    if (!sessionUrl) return Promise.resolve(false);
    return fetch(sessionUrl, {
      method: 'POST',
      headers: gatewayHeaders({ 'Accept': 'application/json' }),
      cache: 'no-store',
      mode: 'cors',
      credentials: 'omit'
    })
      .then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try { data = JSON.parse(text); } catch (e) {}
          if (!res.ok) {
            var msg = data && data.error ? data.error : ('Gateway session request failed with HTTP ' + res.status + '.');
            var err = new Error(msg);
            err.code = (data && data.code) || 'WARP_SESSION_FAILED';
            throw err;
          }
          if (!data || data.ok !== true) throw new Error('The WARP gateway returned an invalid session response.');
          return data;
        });
      })
      .then(function (data) {
        var path = typeof data.proxyPath === 'string' ? data.proxyPath : '/api/web';
        if (path !== '/api/web' && !/^\/api\/web\/s\/[A-Za-z0-9._-]+$/.test(path)) throw new Error('The WARP gateway returned an invalid proxy path.');
        state.warp.proxyBase = gatewayBase() + path;
        state.warp.sessionExpiresAt = Number(data.expiresAt) || 0;
        return true;
      })
      .catch(function (err) {
        state.warp.proxyBase = '';
        state.warp.sessionExpiresAt = 0;
        state.warp.lastError = err && err.message ? err.message : 'The WARP gateway session could not be created.';
        return false;
      });
  }

  function applyWarpHealthPayload(data) {
    state.warp.reachedGateway = true;
    state.warp.status = data;
    state.warp.gatewayOk = Boolean(data && data.gateway && data.gateway.ok === true);
    state.warp.warp = data && data.warp && typeof data.warp === 'object' ? data.warp : null;
    state.warp.lastChecked = Date.now();
    state.warp.lastError = state.warp.warp && state.warp.warp.error ? String(state.warp.warp.error) : '';
    if (!state.warp.gatewayOk) {
      state.warp.proxyBase = '';
      state.warp.sessionExpiresAt = 0;
      state.warp.failedAction = 'connect';
      state.warp.lastError = state.warp.lastError || 'The WARP gateway health response was invalid.';
      return Promise.resolve(false);
    }
    state.warp.failedAction = '';
    state.warp.controlError = '';
    if (!warpConfirmed()) {
      state.warp.proxyBase = '';
      state.warp.sessionExpiresAt = 0;
      return Promise.resolve(false);
    }
    if (data.auth && data.auth.required && !state.warp.token) {
      state.warp.proxyBase = '';
      state.warp.sessionExpiresAt = 0;
      state.warp.failedAction = 'connect';
      state.warp.lastError = 'This gateway requires an access token. Enter it in advanced gateway settings.';
      return Promise.resolve(false);
    }
    return requestWarpSession();
  }

  function checkWarpConnection(silent, force) {
    if (state.warp.checking) return state.warp.checkPromise || Promise.resolve(warpRouteUsable());
    var base = gatewayBase();
    if (!state.warp.enabled || !base) {
      state.warp.status = null;
      state.warp.gatewayOk = false;
      state.warp.warp = null;
      state.warp.proxyBase = '';
      state.warp.sessionExpiresAt = 0;
      state.warp.clientLatencyMs = null;
      state.warp.lastChecked = Date.now();
      state.warp.lastError = state.warp.enabled && !base ? 'Enter a valid HTTPS WARP gateway URL (HTTP is allowed only for localhost).' : '';
      renderWarpUi();
      if (!silent) showWarpNotice('error', state.warp.lastError || 'Enable WARP gateway integration and enter a gateway URL first.');
      return Promise.resolve(false);
    }
    state.warp.checking = true;
    state.warp.lastError = '';
    var checkSeq = ++state.warp.checkSeq;
    var gotGatewayResponse = false;
    state.warp.reachedGateway = false;
    showWarpNotice('checking', 'Checking the WARP gateway and confirming WARP through Cloudflare…');
    renderWarpUi();
    var started = performance.now();
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 9000);
    var url = base + '/api/warp/status' + (force === false ? '' : '?refresh=1');
    var promise = fetch(url, {
      cache: 'no-store',
      mode: 'cors',
      credentials: 'omit',
      headers: gatewayHeaders({ 'Accept': 'application/json' }),
      signal: controller.signal
    })
      .then(function (res) {
        clearTimeout(timer);
        gotGatewayResponse = true;
        state.warp.reachedGateway = true;
        return res.text().then(function (text) {
          var data = null;
          try { data = JSON.parse(text); } catch (e) {}
          if (!res.ok) {
            var msg = data && data.error ? data.error : ('Gateway health request returned HTTP ' + res.status + '.');
            var err = new Error(msg);
            err.code = (data && data.code) || 'GATEWAY_HTTP_' + res.status;
            throw err;
          }
          if (!data || typeof data !== 'object') throw new Error('The WARP gateway returned an invalid health response.');
          return data;
        });
      })
      .then(function (data) {
        if (checkSeq !== state.warp.checkSeq) return false;
        state.warp.clientLatencyMs = Math.round(performance.now() - started);
        return applyWarpHealthPayload(data);
      })
      .catch(function (err) {
        clearTimeout(timer);
        if (checkSeq !== state.warp.checkSeq) return false;
        state.warp.clientLatencyMs = Math.round(performance.now() - started);
        state.warp.status = null;
        state.warp.controlResult = null;
        state.warp.gatewayOk = false;
        state.warp.reachedGateway = gotGatewayResponse;
        state.warp.warp = null;
        state.warp.proxyBase = '';
        state.warp.sessionExpiresAt = 0;
        state.warp.lastChecked = Date.now();
        state.warp.failedAction = 'connect';
        state.warp.controlError = err && err.name === 'AbortError' ? 'The WARP gateway status check timed out.' : (err && err.message ? err.message : 'The WARP gateway could not be reached.');
        state.warp.lastError = state.warp.controlError;
        return false;
      })
      .then(function () {
        if (checkSeq !== state.warp.checkSeq) return false;
        state.warp.checking = false;
        state.warp.checkPromise = null;
        var usable = warpRouteUsable();
        renderWarpUi();
        if (!silent) {
          if (usable) {
            var extra = state.warp.status && state.warp.status.warp ? [state.warp.warp && state.warp.warp.colo ? 'colo ' + state.warp.warp.colo : '', state.warp.clientLatencyMs != null ? 'health ' + state.warp.clientLatencyMs + ' ms' : ''].filter(Boolean).join(' · ') : '';
            showWarpNotice('success', 'WARP connection confirmed by the gateway' + (extra ? ' (' + extra + ')' : '') + '.');
            showToast('WARP connected');
          } else if (warpConfirmed()) {
            showWarpNotice('error', 'WARP is confirmed, but the page route is not ready: ' + (state.warp.lastError || 'session unavailable') + '.');
            showToast('WARP route not ready');
          } else {
            showWarpNotice('error', 'WARP is not connected: ' + (state.warp.lastError || 'gateway or WARP proxy unavailable') + '.');
            showToast('WARP unavailable');
          }
        } else if (!usable && warpConfigured() && state.warp.mode === 'warp') {
          showWarpNotice('error', 'WARP is not connected: ' + (state.warp.lastError || 'gateway or WARP proxy unavailable') + '.');
        }
        return usable;
      });
    state.warp.checkPromise = promise;
    return promise;
  }

  function changeWarpControl(action) {
    if (state.warp.controlling || state.warp.checking) return;
    if (action !== 'connect' && action !== 'disconnect') return;
    if (!applyWarpInputs()) return;
    if (!state.warp.enabled || !warpConfigured()) {
      state.warp.controlError = 'Enable WARP and enter a valid gateway URL in advanced gateway settings first.';
      state.warp.lastError = state.warp.controlError;
      state.warp.failedAction = 'connect';
      renderWarpUi();
      return;
    }
    state.warp.controlling = true;
    state.warp.controlAction = action;
    state.warp.controlError = '';
    state.warp.lastError = '';
    state.warp.failedAction = '';
    state.warp.controlResult = null;
    state.warp.normalConnectivity = null;
    renderWarpUi();
    var started = performance.now();
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 40000);
    fetch(gatewayUrlFor('/api/warp/' + action), {
      method: 'POST',
      cache: 'no-store',
      mode: 'cors',
      credentials: 'omit',
      headers: gatewayHeaders({ 'Accept': 'application/json', 'Content-Type': 'application/json', 'X-Warp-Control': '1' }),
      body: '{}',
      signal: controller.signal
    })
      .then(function (res) {
        clearTimeout(timer);
        return res.text().then(function (text) {
          var data = null;
          try { data = JSON.parse(text); } catch (e) {}
          if (!res.ok) {
            var err = new Error(data && data.error ? data.error : ('WARP gateway control returned HTTP ' + res.status + '.'));
            err.data = data;
            err.code = (data && data.code) || 'WARP_CONTROL_FAILED';
            throw err;
          }
          if (!data || data.ok !== true) throw new Error('The WARP gateway returned an invalid control response.');
          return data;
        });
      })
      .then(function (data) {
        state.warp.clientLatencyMs = Math.round(performance.now() - started);
        state.warp.controlResult = data.controlResult || null;
        state.warp.normalConnectivity = data.controlResult && data.controlResult.normalConnectivity ? data.controlResult.normalConnectivity : null;
        return applyWarpHealthPayload(data).then(function () {
          if (action === 'connect' && !warpRouteUsable()) {
            state.warp.controlError = state.warp.lastError || 'warp-cli connect ran, but WARP was not confirmed as connected.';
            state.warp.failedAction = 'connect';
          }
          if (action === 'disconnect' && warpConfirmed()) {
            state.warp.controlError = 'warp-cli disconnect ran, but WARP is still reported as connected.';
            state.warp.failedAction = 'disconnect';
          }
          if (action === 'disconnect' && state.warp.normalConnectivity && state.warp.normalConnectivity.ok === false) {
            state.warp.controlError = 'WARP is disconnected, but normal connectivity was not confirmed.';
            state.warp.failedAction = 'disconnect';
          }
          return true;
        });
      })
      .catch(function (err) {
        clearTimeout(timer);
        state.warp.clientLatencyMs = Math.round(performance.now() - started);
        var payload = err && err.data ? err.data : null;
        if (payload && payload.warp && state.warp.status) {
          state.warp.warp = payload.warp;
          state.warp.status.warp = payload.warp;
          if (state.warp.status.control) state.warp.status.control.connected = Boolean(payload.warp.connected);
          state.warp.lastChecked = Date.now();
        }
        state.warp.controlError = err && err.name === 'AbortError' ? 'The WARP control request timed out.' : (err && err.message ? err.message : 'WARP control command failed.');
        state.warp.lastError = state.warp.controlError;
        state.warp.failedAction = action;
        if (action === 'connect') { state.warp.proxyBase = ''; state.warp.sessionExpiresAt = 0; }
        return false;
      })
      .then(function () {
        state.warp.controlling = false;
        var normalOk = !state.warp.normalConnectivity || state.warp.normalConnectivity.ok !== false;
        var ok = action === 'connect' ? warpRouteUsable() : (!warpConfirmed() && !state.warp.controlError && normalOk);
        if (ok) {
          state.warp.controlError = '';
          state.warp.lastError = '';
          state.warp.failedAction = '';
          if (action === 'disconnect') { state.warp.proxyBase = ''; state.warp.sessionExpiresAt = 0; }
          showToast(action === 'connect' ? 'WARP connected' : 'WARP disconnected');
        } else {
          if (!state.warp.controlError) state.warp.controlError = state.warp.lastError || (action === 'connect' ? 'WARP connection was not confirmed.' : 'WARP disconnection was not confirmed.');
          state.warp.lastError = state.warp.controlError;
          state.warp.failedAction = action;
          showToast('WARP ' + action + ' failed');
        }
        renderWarpUi();
      });
  }

  function showToast(message) {
    var el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  function setStatus(mode, text) {
    var pill = $('statusPill');
    pill.classList.remove('online', 'offline');
    if (mode) pill.classList.add(mode);
    $('statusText').textContent = text;
  }

  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]); }); }
  function escAttr(v) { return esc(v).replace(/[\r\n]/g, ''); }

  /* ---------- search history + DuckDuckGo suggestions ---------- */
  function loadSearchHistory() {
    state.searchHistory = [];
    try {
      var saved = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) || '[]');
      if (Array.isArray(saved)) {
        state.searchHistory = saved.filter(function (item) { return typeof item === 'string' && item.trim(); }).map(function (item) { return item.trim().slice(0, 80); }).slice(0, SEARCH_HISTORY_MAX);
      }
    } catch (e) { state.searchHistory = []; }
  }
  function saveSearchHistory() {
    try { localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(state.searchHistory.slice(0, SEARCH_HISTORY_MAX))); } catch (e) {}
  }
  function rememberSearch(query) {
    var q = String(query || '').trim().slice(0, 80);
    if (!q) return;
    state.searchHistory = [q].concat(state.searchHistory.filter(function (item) { return item.toLowerCase() !== q.toLowerCase(); })).slice(0, SEARCH_HISTORY_MAX);
    saveSearchHistory();
    renderHomeHistory();
  }
  function clearSearchHistory() {
    state.searchHistory = [];
    try { localStorage.removeItem(SEARCH_HISTORY_KEY); } catch (e) {}
    hideSuggestPanel();
    renderHomeHistory();
    showToast('Search history cleared');
  }
  function loadRecentSites() {
    try {
      var saved = JSON.parse(sessionStorage.getItem(RECENT_KEY) || '[]');
      state.recentSites = Array.isArray(saved) ? saved.filter(function (u) { return typeof u === 'string' && isValidHttpUrl(u); }).slice(0, RECENT_MAX) : [];
    } catch (e) { state.recentSites = []; }
  }
  function recordRecentSite(url) {
    if (!isValidHttpUrl(url)) return;
    state.recentSites = [url].concat(state.recentSites.filter(function (u) { return u !== url; })).slice(0, RECENT_MAX);
    try { sessionStorage.setItem(RECENT_KEY, JSON.stringify(state.recentSites)); } catch (e) {}
  }
  function renderHomeRecent() {
    var wrap = $('homeRecent');
    var chips = $('homeRecentChips');
    if (!wrap || !chips) return;
    chips.innerHTML = '';
    var items = state.recentSites.slice(0, 8);
    if (!items.length) { wrap.hidden = true; return; }
    items.forEach(function (url) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'home-history-chip';
      var label = url;
      try { var u = new URL(url); label = u.hostname.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname.slice(0, 26)); } catch (e) {}
      b.textContent = label;
      b.title = 'Open recent site: ' + url;
      b.addEventListener('click', function () { loadTarget(url); });
      chips.appendChild(b);
    });
    wrap.hidden = false;
  }
  function renderHomeHistory() {
    var wrap = $('homeHistory');
    var chips = $('homeHistoryChips');
    if (!wrap || !chips) return;
    chips.innerHTML = '';
    if (!state.searchHistory.length) { wrap.hidden = true; return; }
    state.searchHistory.slice(0, 8).forEach(function (q) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'home-history-chip';
      b.textContent = q;
      b.title = 'Search again: ' + q;
      b.addEventListener('click', function () { $('homeInput').value = q; submitRaw(q); });
      chips.appendChild(b);
    });
    wrap.hidden = false;
  }
  /* ---------- bookmarks + recent sites ---------- */
  function loadBookmarks() {
    state.bookmarks = [];
    try {
      var saved = JSON.parse(localStorage.getItem(BOOKMARKS_KEY) || '[]');
      if (Array.isArray(saved)) {
        state.bookmarks = saved.filter(function (item) {
          return item && typeof item.url === 'string' && isValidHttpUrl(item.url);
        }).map(function (item) {
          return { url: item.url.slice(0, 2048), title: String(item.title || item.url).slice(0, 140), added: Number(item.added) || 0 };
        }).slice(0, BOOKMARKS_MAX);
      }
    } catch (e) { state.bookmarks = []; }
  }
  function saveBookmarks() {
    try { localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(state.bookmarks.slice(0, BOOKMARKS_MAX))); } catch (e) {}
  }
  function isBookmarked(url) {
    var key = String(url || '');
    return state.bookmarks.some(function (item) { return item.url === key; });
  }
  function updateBookmarkButton() {
    var btn = $('bookmarkBtn');
    if (!btn) return;
    var active = state.current && isBookmarked(state.current.url);
    btn.classList.toggle('active', Boolean(active));
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.title = active ? 'Remove bookmark' : 'Bookmark this page';
    btn.setAttribute('aria-label', btn.title);
    btn.textContent = active ? 'Remove bookmark' : 'Bookmark';
    btn.disabled = !state.current;
  }
  function renderHomeBookmarks() {
    var wrap = $('homeBookmarks');
    var chips = $('homeBookmarkChips');
    if (!wrap || !chips) return;
    chips.innerHTML = '';
    state.bookmarks.forEach(function (item) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'home-history-chip';
      var label = item.title || item.url;
      b.textContent = label;
      b.title = 'Open bookmark: ' + item.url;
      b.addEventListener('click', function () { $('homeInput').value = item.url; submitRaw(item.url); });
      chips.appendChild(b);
    });
    wrap.hidden = !state.bookmarks.length;
    updateBookmarkButton();
  }
  function clearBookmarks(silent) {
    state.bookmarks = [];
    try { localStorage.removeItem(BOOKMARKS_KEY); } catch (e) {}
    renderHomeBookmarks();
    if (!silent) showToast('Bookmarks cleared');
  }
  function toggleBookmark() {
    var current = currentUrl();
    if (!current || !isValidHttpUrl(current)) { showToast('Open a page before adding a bookmark.'); return; }
    if (isBookmarked(current)) {
      state.bookmarks = state.bookmarks.filter(function (item) { return item.url !== current; });
      saveBookmarks();
      renderHomeBookmarks();
      renderSuggestPanel();
      showToast('Bookmark removed');
      return;
    }
    var title = '';
    try {
      if (state.lastInspect && state.lastInspect.finalUrl === current && state.lastInspect.metadata && state.lastInspect.metadata.title) title = state.lastInspect.metadata.title;
    } catch (e) {}
    if (!title) { try { var u = new URL(current); title = u.hostname.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname); } catch (e) { title = current; } }
    state.bookmarks.unshift({ url: current, title: String(title).slice(0, 140), added: Date.now() });
    state.bookmarks = state.bookmarks.slice(0, BOOKMARKS_MAX);
    saveBookmarks();
    renderHomeBookmarks();
    renderSuggestPanel();
    showToast('Bookmark added');
  }
  function recentSiteMatches(query) {
    var lower = String(query || '').toLowerCase();
    var seen = {};
    var out = [];
    for (var i = state.history.length - 1; i >= 0 && out.length < 4; i--) {
      var item = state.history[i];
      if (!item || !item.url || seen[item.url]) continue;
      if (!lower || item.url.toLowerCase().indexOf(lower) !== -1) {
        seen[item.url] = true;
        out.push(item);
      }
    }
    return out;
  }
  function looksLikeSearchText(raw) {
    var v = String(raw || '').trim();
    if (v.length < 2) return false;
    if (isBlockedScheme(v) || looksLikeUrl(v) || /^https?:\/\//i.test(v)) return false;
    return true;
  }
  function hideSuggestPanel() {
    var panel = $('suggestPanel');
    var input = $('addressInput');
    if (panel) { panel.classList.remove('show'); panel.innerHTML = ''; }
    if (input) input.setAttribute('aria-expanded', 'false');
  }
  function renderSuggestPanel() {
    var panel = $('suggestPanel');
    var input = $('addressInput');
    if (!panel || !input) return;
    var q = input.value.trim();
    if (!q) { hideSuggestPanel(); return; }
    var lower = q.toLowerCase();
    var urlQuery = looksLikeUrl(q) || /^https?:\/\//i.test(q);
    var searchText = looksLikeSearchText(q);
    var bookmarkMatches = state.bookmarks.filter(function (item) {
      return item.url.toLowerCase().indexOf(lower) !== -1 || item.title.toLowerCase().indexOf(lower) !== -1;
    }).slice(0, 4);
    var recentMatches = recentSiteMatches(q);
    var historyMatches = searchText ? state.searchHistory.filter(function (item) { return item.toLowerCase().indexOf(lower) !== -1; }).slice(0, 4) : [];
    var ddgItems = searchText && (state.suggest.query === q) ? state.suggest.items : [];
    if (urlQuery && !bookmarkMatches.length && !recentMatches.length) {
      panel.innerHTML = '<div class="suggest-head">Open address</div><button class="suggest-item" type="button" role="option" data-suggest="' + escAttr(q) + '"><span>Open ' + esc(q) + '</span><small>Proxy</small></button><div class="suggest-foot"><span>URL validation happens when you open it</span></div>';
      panel.classList.add('show');
      input.setAttribute('aria-expanded', 'true');
      return;
    }
    var html = '';
    if (bookmarkMatches.length) {
      html += '<div class="suggest-head">Bookmarks</div>';
      bookmarkMatches.forEach(function (item) {
        html += '<button class="suggest-item" type="button" role="option" data-suggest="' + escAttr(item.url) + '"><span>' + esc(item.title || item.url) + '</span><small>Bookmark</small></button>';
      });
    }
    if (recentMatches.length) {
      html += '<div class="suggest-head">Recent sites</div>';
      recentMatches.forEach(function (item) {
        html += '<button class="suggest-item" type="button" role="option" data-suggest="' + escAttr(item.url) + '"><span>' + esc(item.url) + '</span><small>Recent</small></button>';
      });
    }
    if (historyMatches.length) {
      html += '<div class="suggest-head">Search history</div>';
      historyMatches.forEach(function (item) {
        html += '<button class="suggest-item" type="button" role="option" data-suggest="' + escAttr(item) + '"><span>' + esc(item) + '</span><small>History</small></button>';
      });
    }
    if (ddgItems.length) {
      html += '<div class="suggest-head">DuckDuckGo suggestions</div>';
      ddgItems.forEach(function (item) {
        html += '<button class="suggest-item" type="button" role="option" data-suggest="' + escAttr(item) + '"><span>' + esc(item) + '</span><small>DuckDuckGo</small></button>';
      });
    }
    if (!urlQuery && !historyMatches.length && !bookmarkMatches.length && !ddgItems.length) {
      html += '<div class="suggest-head">' + (searchText ? 'Search' : 'Open') + '</div>';
      html += '<button class="suggest-item" type="button" role="option" data-suggest="' + escAttr(q) + '"><span>' + (searchText ? 'Search DuckDuckGo for “' + esc(q) + '”' : 'Open ' + esc(q)) + '</span><small>' + (searchText ? 'DuckDuckGo' : 'Proxy') + '</small></button>';
    }
    html += '<div class="suggest-foot"><span>' + (state.suggest.loading ? 'Fetching DuckDuckGo suggestions…' : (urlQuery ? 'Bookmarks and recent sites stay in this browser' : 'Suggestions: DuckDuckGo · history stays in this browser')) + '</span>' +
      (state.searchHistory.length && searchText ? '<button class="suggest-clear" id="suggestClearBtn" type="button">Clear history</button>' : '') + '</div>';
    panel.innerHTML = html;
    panel.classList.add('show');
    input.setAttribute('aria-expanded', 'true');
  }
  function rememberSuggestCache(q, items) {
    var key = q.toLowerCase();
    state.suggest.cache[key] = { expires: Date.now() + 5 * 60 * 1000, items: items.slice() };
    state.suggest.cacheOrder = state.suggest.cacheOrder.filter(function (k) { return k !== key; });
    state.suggest.cacheOrder.push(key);
    while (state.suggest.cacheOrder.length > 30) {
      var old = state.suggest.cacheOrder.shift();
      delete state.suggest.cache[old];
    }
    try { sessionStorage.setItem(SUGGEST_CACHE_KEY, JSON.stringify({ entries: state.suggest.cacheOrder.slice(-12).map(function (k) { return [k, state.suggest.cache[k]]; }) })); } catch (e) {}
  }
  function loadSuggestCache() {
    try {
      var saved = JSON.parse(sessionStorage.getItem(SUGGEST_CACHE_KEY) || 'null');
      if (!saved || !Array.isArray(saved.entries)) return;
      saved.entries.forEach(function (pair) {
        var key = String(pair[0] || '');
        var entry = pair[1];
        if (!key || key.length > 80 || !entry || !Array.isArray(entry.items) || Number(entry.expires) <= Date.now()) return;
        state.suggest.cache[key] = { expires: Number(entry.expires), items: entry.items.filter(function (x) { return typeof x === 'string'; }).slice(0, 8) };
        if (state.suggest.cacheOrder.indexOf(key) === -1) state.suggest.cacheOrder.push(key);
      });
    } catch (e) {}
  }
  function requestSearchSuggestions(raw) {
    var q = String(raw || '').trim();
    state.suggest.seq += 1;
    var seq = state.suggest.seq;
    if (state.suggest.timer) clearTimeout(state.suggest.timer);
    if (state.suggest.controller) { try { state.suggest.controller.abort(); } catch (e) {} state.suggest.controller = null; }
    if (!looksLikeSearchText(q)) {
      state.suggest.items = [];
      state.suggest.query = '';
      state.suggest.loading = false;
      renderSuggestPanel();
      return;
    }
    state.suggest.items = [];
    state.suggest.query = q;
    state.suggest.loading = true;
    renderSuggestPanel();
    state.suggest.timer = setTimeout(function () {
      if (seq !== state.suggest.seq) return;
      var cached = state.suggest.cache[q.toLowerCase()];
      if (cached && cached.expires > Date.now()) {
        state.suggest.items = cached.items.slice();
        state.suggest.loading = false;
        if ($('addressInput').value.trim() === q) renderSuggestPanel();
        return;
      }
      var ep = endpoint();
      if (!ep) { state.suggest.loading = false; renderSuggestPanel(); return; }
      var suggestUrl = ep + (ep.indexOf('?') === -1 ? '?' : '&') + 'suggest=1&q=' + encodeURIComponent(q);
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      state.suggest.controller = controller;
      fetch(suggestUrl, { cache: 'no-store', mode: 'cors', credentials: 'omit', signal: controller ? controller.signal : undefined })
        .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
        .then(function (data) {
          if (seq !== state.suggest.seq) return;
          var items = data && Array.isArray(data.suggestions) ? data.suggestions : [];
          var seen = {};
          state.suggest.items = items.filter(function (item) {
            if (typeof item !== 'string') return false;
            var clean = item.trim();
            if (!clean || clean.length > 100 || seen[clean.toLowerCase()]) return false;
            seen[clean.toLowerCase()] = true;
            return true;
          }).slice(0, 8);
          state.suggest.loading = false;
          rememberSuggestCache(q, state.suggest.items);
          if ($('addressInput').value.trim() === q) renderSuggestPanel();
        })
        .catch(function (err) {
          if (err && err.name === 'AbortError') return;
          if (seq !== state.suggest.seq) return;
          state.suggest.loading = false;
          state.suggest.items = [];
          if ($('addressInput').value.trim() === q) renderSuggestPanel();
        });
    }, 180);
  }

  /* ---------- built-in app tabs (lazy iframes) + Xbox panel ---------- */
  var APP_TABS = {
    games: { title: 'Games hub', src: '../index.html?embedded=1' },
    koma: { title: 'Koma — Manga & Book Reader', src: '../games/koma/index.html' },
    anix: { title: 'Anix — Film & TV Streamer', src: '../games/anix/index.html' }
  };
  function syncAppTabs() {
    var buttons = document.querySelectorAll('#appTabs [data-app-tab]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute('aria-selected', buttons[i].getAttribute('data-app-tab') === state.activeTab ? 'true' : 'false');
    }
  }
  function releaseAppFrames(exceptName) {
    // Detached iframes can keep timers and game loops alive. Set them to about:blank and drop
    // references so inactive tabs do not keep using memory on low-end devices.
    Object.keys(state.appFrames).forEach(function (name) {
      if (name === exceptName) return;
      var frame = state.appFrames[name];
      if (frame) { try { frame.src = 'about:blank'; } catch (e) {} }
      delete state.appFrames[name];
    });
  }
  var APP_TAB_TITLES = { games: 'Games hub', koma: 'Koma — Manga & Book Reader', anix: 'Anix — Film & TV Streamer', xbox: 'Xbox Cloud Gaming' };
  function updateAppPanelBar(name) {
    var bar = $('appPanelBar');
    if (!bar) return;
    bar.hidden = !name || name === 'browse';
    if (name && APP_TAB_TITLES[name]) $('appPanelTitle').textContent = APP_TAB_TITLES[name];
  }
  function reloadActiveApp() {
    var name = state.activeTab;
    if (!name || name === 'browse') return;
    if (name === 'xbox') { selectAppTab('xbox'); showToast('Xbox panel refreshed'); return; }
    var frame = state.appFrames[name];
    if (frame) { try { frame.src = 'about:blank'; } catch (e) {} delete state.appFrames[name]; }
    selectAppTab(name);
    showToast('App tab reloaded');
  }
  function duplicateActiveApp() {
    var name = state.activeTab;
    if (!name || name === 'browse') return;
    var url = name === 'xbox' ? 'https://www.xbox.com/play' : (name === 'games' ? '../index.html' : (APP_TABS[name] && APP_TABS[name].src));
    if (!url) return;
    var w = window.open(url, '_blank');
    if (!w) showToast('Your browser blocked the new tab. Allow pop-ups and try again.');
    else { try { w.opener = null; } catch (e) {} showToast('Duplicated in a new tab'); }
  }
  function deactivateAppTab() {
    state.activeTab = 'browse';
    releaseAppFrames('');
    $('appPanel').classList.remove('show');
    updateAppPanelBar('browse');
    if ($('appPanelBody')) $('appPanelBody').replaceChildren();
    syncAppTabs();
  }
  function closeAppPanel() {
    if (state.activeTab === 'browse') return;
    deactivateAppTab();
    if (state.browseMode === 'native') { renderModeUi(); return; }
    if (state.current) {
      if (!state.diagnosticsOpen && !state.loading) { $('stage').classList.add('hidden'); $('frame').classList.add('show'); }
    } else {
      showHome();
    }
  }
  function xboxCapabilityReport() {
    var lines = [];
    function add(label, value) { lines.push((value ? '✓' : '✗') + ' ' + label + ': ' + (value ? 'detected' : 'not detected')); }
    add('WebRTC (RTCPeerConnection)', typeof RTCPeerConnection === 'function');
    add('Gamepad API (navigator.getGamepads)', typeof navigator.getGamepads === 'function');
    add('Fullscreen API', Boolean(document.fullscreenEnabled));
    add('MediaSource Extensions', typeof MediaSource === 'function');
    add('Encrypted Media Extensions (capability only)', typeof navigator.requestMediaKeySystemAccess === 'function');
    var webgl2 = false, webgl = false;
    try { webgl2 = Boolean(document.createElement('canvas').getContext('webgl2')); } catch (e) {}
    try { webgl = Boolean(document.createElement('canvas').getContext('webgl') || document.createElement('canvas').getContext('experimental-webgl')); } catch (e) {}
    add('WebGL 2', webgl2); add('WebGL 1', webgl);
    add('WebGPU (navigator.gpu)', Boolean(navigator.gpu));
    lines.push('');
    lines.push('These are browser capability checks only. They do not prove that Xbox Cloud Gaming or Fortnite streaming works: sign-in, account eligibility, network/firewall rules, latency and real gameplay still depend on the official Xbox site and a supported browser.');
    return lines.join('\n');
  }
  function createXboxNode() {
    var policy = (window.CMRouting && window.CMRouting.providerPolicy) ? window.CMRouting.providerPolicy('xbox') : null;
    var url = (policy && policy.url) || 'https://www.xbox.com/play';
    var reason = (policy && policy.reason) || 'Xbox Cloud Gaming blocks embedding and needs account sign-in plus low-latency WebRTC/UDP media. The HTTP proxy does not tunnel WebRTC/UDP and does not bypass frame, DRM, account or network restrictions.';
    var wrap = document.createElement('div');
    wrap.className = 'xbox-panel';
    var h = document.createElement('h2'); h.textContent = 'Xbox Cloud Gaming'; wrap.appendChild(h);
    var p1 = document.createElement('p'); p1.textContent = 'Official destination: ' + url; wrap.appendChild(p1);
    var facts = document.createElement('div'); facts.className = 'xbox-facts';
    facts.textContent = 'Status: not embedded. ' + reason; wrap.appendChild(facts);
    var actions = document.createElement('div'); actions.className = 'xbox-actions';
    var openLink = document.createElement('a'); openLink.className = 'cm-btn cm-btn-primary'; openLink.href = url; openLink.target = '_blank'; openLink.rel = 'noopener noreferrer'; openLink.textContent = 'Open Xbox Cloud Gaming ↗';
    var tryBtn = document.createElement('button'); tryBtn.type = 'button'; tryBtn.className = 'cm-btn'; tryBtn.id = 'xboxProxyBtn'; tryBtn.textContent = 'Try loading through proxy';
    var capBtn = document.createElement('button'); capBtn.type = 'button'; capBtn.className = 'cm-btn'; capBtn.id = 'xboxCheckBtn'; capBtn.textContent = 'Check browser capabilities';
    actions.appendChild(openLink); actions.appendChild(tryBtn); actions.appendChild(capBtn); wrap.appendChild(actions);
    var p2 = document.createElement('p'); p2.textContent = 'The official site must be used for sign-in and Fortnite gameplay. Loading the Xbox homepage through the proxy, or seeing WebRTC as available, is not proof that streaming or gameplay works. No school firewall, DRM, account restriction or provider security is bypassed.'; wrap.appendChild(p2);
    var out = document.createElement('pre'); out.className = 'xbox-caps'; out.id = 'xboxCapsOut'; out.textContent = 'Capabilities not checked yet. Select “Check browser capabilities” to run local detection.'; wrap.appendChild(out);
    tryBtn.addEventListener('click', function () {
      closeAppPanel();
      loadTarget(url);
      showToast('Trying Xbox in the proxy. Sign-in and gameplay normally need the official top-level site.');
    });
    capBtn.addEventListener('click', function () { out.textContent = xboxCapabilityReport(); });
    return wrap;
  }
  function selectAppTab(name) {
    if (name === 'browse') { closeAppPanel(); return; }
    if (name !== 'xbox' && !APP_TABS[name]) return;
    state.activeTab = name;
    releaseAppFrames(name);
    syncAppTabs();
    updateAppPanelBar(name);
    var body = $('appPanelBody');
    $('appPanel').classList.add('show');
    if (name === 'xbox') {
      body.replaceChildren(createXboxNode());
      return;
    }
    var frame = state.appFrames[name];
    if (!frame) {
      frame = document.createElement('iframe');
      frame.className = 'app-frame';
      frame.title = APP_TABS[name].title;
      frame.src = APP_TABS[name].src;
      frame.setAttribute('allow', 'fullscreen; autoplay; encrypted-media; clipboard-read; clipboard-write');
      frame.setAttribute('allowfullscreen', '');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      state.appFrames[name] = frame;
    }
    body.replaceChildren(frame);
  }

  function isValidHttpUrl(value) {
    try {
      var u = new URL(value);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch (e) { return false; }
  }
  function isBlockedScheme(value) {
    return /^\s*(javascript|data|vbscript|file):/i.test(value);
  }
  function looksLikeUrl(value) {
    var v = String(value || '').trim();
    if (!v || /\s/.test(v)) return false;
    if (/^https?:\/\//i.test(v)) return true;
    if (/^(?:localhost|\[[0-9a-f:]+\]|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:[/?#]|$)/i.test(v)) return true;
    return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:[/?#][^\s]*)?$/i.test(v);
  }
  function resolveInput(raw) {
    var value = String(raw == null ? '' : raw).trim();
    if (!value) return { error: 'Type a search or a web address first.' };
    if (isBlockedScheme(value)) return { error: 'That link type is blocked for safety.' };
    if (looksLikeUrl(value)) {
      var target = /^https?:\/\//i.test(value) ? value : 'https://' + value;
      if (!isValidHttpUrl(target)) return { error: 'That web address is not valid.' };
      return { url: target, display: target };
    }
    var engine = SEARCH[state.engine] || SEARCH.duckduckgo || SEARCH[Object.keys(SEARCH)[0]];
    if (!engine) return { error: 'No search engine is configured.' };
    return { url: engine.url + encodeURIComponent(value), display: value };
  }

  function isYouTubeUrl(url) {
    try {
      var u = new URL(url);
      var host = String(u.hostname || '').toLowerCase().replace(/^www\./, '');
      return host === 'youtube.com' || host === 'youtu.be' || host === 'm.youtube.com' ||
        host === 'youtube-nocookie.com' || host.endsWith('.youtube.com') || host.endsWith('.youtube-nocookie.com');
    } catch (e) { return false; }
  }
  function openYouTubeFallback(target, message) {
    state.loading = false;
    clearTimeout(state.loadTimer);
    state.loadTimer = 0;
    setProgress(false);
    state.embedFallback = target;
    showEmbedFallback(target);
    openDirectTab(target);
    if (message) showToast(message);
  }
  function isObviouslyPrivate(url) {
    try {
      var u = new URL(url);
      var h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.home.arpa')) return true;
      if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return true;
      if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
      if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
      if (u.username || u.password) return true;
      if (u.port && u.port !== '80' && u.port !== '443') return true;
      return false;
    } catch (e) { return true; }
  }

  function setSecurity(url, extra) {
    var pill = $('securePill');
    var icon = $('secureIcon');
    var text = $('secureText');
    pill.classList.remove('secure', 'insecure', 'blocked', 'direct');
    if (state.browseMode === 'native') {
      if (!url) {
        pill.classList.add('direct');
        icon.textContent = '🌐'; text.textContent = 'Direct';
        pill.title = 'Native Browser Mode opens real websites directly in your browser. This is not proxied.';
        return;
      }
      if (!isValidHttpUrl(url) || isObviouslyPrivate(url)) {
        pill.classList.add('blocked');
        icon.textContent = '⛔'; text.textContent = 'Blocked address';
        pill.title = 'Private networks, localhost, metadata addresses and non-standard ports are blocked.';
        return;
      }
      pill.classList.add('direct');
      icon.textContent = '🌐'; text.textContent = 'Direct';
      pill.title = 'Native Browser Mode: this website opens directly in a real browser tab. It is not proxied.';
      return;
    }
    if (!url) {
      icon.textContent = '🔒'; text.textContent = 'Proxy';
      pill.title = 'No website selected. The proxy blocks private networks and dangerous destinations.';
      return;
    }
    if (!isValidHttpUrl(url) || isObviouslyPrivate(url)) {
      pill.classList.add('blocked');
      icon.textContent = '⛔'; text.textContent = 'Blocked address';
      pill.title = 'Private networks, localhost, metadata addresses and non-standard ports are blocked by the proxy.';
      return;
    }
    var u = new URL(url);
    if (u.protocol === 'https:') {
      pill.classList.add('secure');
      icon.textContent = '🔒'; text.textContent = extra || 'HTTPS';
      pill.title = 'The requested website uses HTTPS. The proxy fetches pages on the server and never forwards cookies or logins.';
    } else {
      pill.classList.add('insecure');
      icon.textContent = '⚠'; text.textContent = extra || 'HTTP';
      pill.title = 'The requested website uses unencrypted HTTP. Avoid entering private information.';
    }
  }

  function updateHistoryButtons() {
    $('backBtn').disabled = state.index <= 0;
    $('forwardBtn').disabled = state.index >= state.history.length - 1 || state.index < 0;
    $('reloadBtn').disabled = !state.current;
    $('openOriginalBtn').disabled = !state.current;
    if ($('duplicateBtn')) $('duplicateBtn').disabled = !state.current;
    if ($('newTabBtn')) $('newTabBtn').disabled = !state.current;
    if ($('copyUrlBtn')) $('copyUrlBtn').disabled = !state.current;
    updateBookmarkButton();
  }

  function updateConnectionStatus() {
    if (state.browseMode === 'native') { setStatus('', 'Native browser · not proxied'); return; }
    if (!state.backendOnline) setStatus('offline', 'Backend offline');
    else setStatus('online', 'Proxy online');
  }

  function renderModeUi() {
    var native = state.browseMode === 'native';
    var pb = $('modeProxyBtn'), nb = $('modeNativeBtn'), panel = $('nativePanel');
    if (pb) pb.setAttribute('aria-pressed', native ? 'false' : 'true');
    if (nb) nb.setAttribute('aria-pressed', native ? 'true' : 'false');
    if (panel) panel.classList.toggle('hidden', !native);
    if (native) {
      $('frame').classList.remove('show');
      try { if (($('frame').getAttribute('src') || '') !== 'about:blank') $('frame').src = 'about:blank'; } catch (e) {}
      $('loader').classList.add('hidden');
      hideCompatBanner();
      if (!state.diagnosticsOpen && !$('appPanel').classList.contains('show')) {
        $('stage').classList.add('hidden');
        panel.classList.remove('hidden');
      }
      var cur = currentUrl();
      if ($('nativeTarget')) $('nativeTarget').textContent = cur || '';
      if ($('nativeOpenBtn')) $('nativeOpenBtn').disabled = !(cur && isValidHttpUrl(cur) && !isObviouslyPrivate(cur));
      setSecurity(cur || '');
      updateConnectionStatus();
      return;
    }
    if ($('nativeTarget')) $('nativeTarget').textContent = '';
    updateConnectionStatus();
    if (state.current) setSecurity(state.current.url); else setSecurity('');
  }

  function openDirectTab(url) {
    var opened = null;
    try { opened = window.open(url, '_blank'); } catch (e) { opened = null; }
    if (!opened) { showToast('The browser blocked the new tab. Allow pop-ups for this site and try again.'); return false; }
    try { opened.opener = null; } catch (e) {}
    return true;
  }
  function openProxiedTab(target) {
    var route = resolvedProxyBase(target);
    if (!route.base) {
      showToast(state.warp.enabled && state.warp.mode === 'warp' ? 'WARP gateway is not ready. Open WARP settings.' : 'No proxy route is available.');
      return false;
    }
    var destination = buildProxyUrl(route.base, target);
    var opened = null;
    try { opened = window.open('about:blank', '_blank'); } catch (e) { opened = null; }
    if (!opened) {
      showToast('The browser blocked the new tab. Allow pop-ups for this site and try again.');
      return false;
    }
    try { opened.opener = null; } catch (e) {}
    try {
      opened.location.href = destination;
    } catch (e) {
      try { opened.close(); } catch (err) {}
      showToast('The browser blocked the new tab. Allow pop-ups for this site and try again.');
      return false;
    }
    return true;
  }

  function setBrowseMode(mode) {
    var next = mode === 'native' ? 'native' : 'proxy';
    if (state.browseMode === next) return;
    state.browseMode = next;
    saveSettings();
    state.loadSeq += 1;
    state.loading = false;
    clearTimeout(state.loadTimer);
    setProgress(false);
    $('frame').classList.remove('show');
    $('frame').src = 'about:blank';
    $('loader').classList.add('hidden');
    hideError();
    hideCompatBanner();
    if (next === 'native') {
      if (state.diagnosticsOpen) {
        state.diagnosticsOpen = false;
        $('diagnosticsPanel').classList.add('hidden');
        $('diagnosticsBtn').classList.remove('active');
      }
      if (state.activeTab !== 'browse') deactivateAppTab();
      renderModeUi();
      showToast(state.current && state.current.url ? 'Native Browser Mode — not proxied. Use “Open site in browser tab”.' : 'Native Browser Mode — not proxied. Enter an address to open it in a real browser tab.');
      return;
    }
    renderModeUi();
    if (state.current && state.current.url && !state.diagnosticsOpen) loadTarget(state.current.url, false);
    else if (!state.current && !state.diagnosticsOpen) showHome();
    showToast('Proxy Mode — pages load through Web Proxy.');
  }

  function setProgress(active) {
    $('progressBar').classList.toggle('hidden', !active);
    if ($('stopBtn')) $('stopBtn').hidden = !active;
    if ($('goBtn')) $('goBtn').hidden = Boolean(active);
    if ($('loadSpinner')) $('loadSpinner').hidden = !active;
    if ($('addressInput')) $('addressInput').setAttribute('aria-busy', active ? 'true' : 'false');
  }
  function stopLoading() {
    state.loadSeq += 1;
    clearTimeout(state.loadTimer);
    state.loading = false;
    setProgress(false);
    $('loader').classList.add('hidden');
    $('frame').classList.remove('show');
    $('frame').src = 'about:blank';
    var target = state.current && state.current.url ? state.current.url : '';
    if (target) showFrameError('Loading stopped', 'Navigation stopped before the page finished loading.', 'LOAD_STOPPED', target);
  }

  function showHome() {
    state.current = null;
    deactivateAppTab();
    hideSuggestPanel();
    $('frame').classList.remove('show');
    clearFrameNavigation();
    $('loader').classList.add('hidden');
    $('stage').classList.remove('hidden');
    $('home').style.display = '';
    $('addressInput').value = '';
    setProgress(false);
    setSecurity('');
    hideCompatBanner();
    state.lastProbe = null;
    state.compatSeq += 1;
    hideError();
    updateHistoryButtons();
    renderHomeRecent();
    renderModeUi();
  }

  function showFrameError(title, message, detail, originalUrl) {
    clearTimeout(state.loadTimer);
    state.loading = false;
    hideCompatBanner();
    state.compatSeq += 1;
    setProgress(false);
    $('loader').classList.add('hidden');
    $('frame').classList.remove('show');
    $('stage').classList.remove('hidden');
    var home = $('home');
    home.style.display = 'none';
    var card = document.getElementById('proxyErrorCard');
    if (!card) {
      card = document.createElement('div');
      card.id = 'proxyErrorCard';
      card.className = 'error-card';
      card.setAttribute('role', 'alert');
      $('stage').appendChild(card);
    }
    var backUrl = originalUrl || state.pendingOriginal || '';
    card.innerHTML = '<span class="cm-pill">Proxy message</span><h2>' + esc(title) + '</h2><p>' + esc(message) + '</p>' +
      (detail ? '<code>' + esc(detail) + '</code>' : '') +
      '<div class="error-actions">' +
      (backUrl && /^https?:\/\//i.test(backUrl) ? '<a class="cm-btn cm-btn-primary" href="' + escAttr(backUrl) + '" target="_blank" rel="noopener noreferrer">Open original ↗</a>' : '') +
      '<button class="cm-btn" type="button" id="proxyRetryBtn">Retry</button>' +
      '<button class="cm-btn" type="button" id="proxyHomeBtn">Start page</button>' +
      '<button class="cm-btn" type="button" id="proxyDiagnosticsBtn">Diagnostics</button>' +
      '<button class="cm-btn" type="button" id="proxySettingsBtn">Settings</button></div>';
    var retry = document.getElementById('proxyRetryBtn');
    if (retry) retry.addEventListener('click', function () {
      if (state.index >= 0 && state.history[state.index]) loadTarget(state.history[state.index].url, false);
      else showHome();
    });
    var sBtn = document.getElementById('proxySettingsBtn');
    if (sBtn) sBtn.addEventListener('click', openSettings);
    var dBtn = document.getElementById('proxyDiagnosticsBtn');
    if (dBtn) dBtn.addEventListener('click', function () { openDiagnostics(); });
    var hBtn = document.getElementById('proxyHomeBtn');
    if (hBtn) hBtn.addEventListener('click', function () { state.index = Math.max(-1, state.index); showHome(); });
    state.pendingOriginal = originalUrl || '';
  }
  function hideError() {
    var card = document.getElementById('proxyErrorCard');
    if (card) card.remove();
    $('home').style.display = '';
  }

  function checkBackend(silent, allowFallback) {
    var ep = endpoint();
    var healthUrl = ep + (ep.includes('?') ? '&' : '?') + 'health=1';
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 7000);
    return fetch(healthUrl, { cache: 'no-store', signal: controller.signal, mode: 'cors' })
      .then(function (res) {
        clearTimeout(timer);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data || data.ok !== true) throw new Error('Bad health reply');
        state.backendOnline = true;
        state.health = data;
        state.offlineNote = '';
        updateConnectionStatus();
        updateHomeNote();
        renderWarpUi();
        renderTechStatus();
        if (!silent) showToast('Proxy backend is online');
        return true;
      })
      .catch(function (err) {
        clearTimeout(timer);
        // A static dev server (for example VS Code Live Server) cannot serve /api/web.
        // Fall back once to the local helper on port 8787 if it is configured and different.
        if (allowFallback !== false && !state.backend && !state.localBackendUrlActive && localFallbackEndpoint()) {
          state.localBackendUrlActive = true;
          return checkBackend(silent, false);
        }
        if (allowFallback !== false && !state.backend && !state.remoteBackendUrlActive && remoteFallbackEndpoint()) {
          state.remoteBackendUrlActive = true;
          return checkBackend(silent, false);
        }
        state.backendOnline = false;
        state.health = null;
        updateConnectionStatus();
        renderTechStatus();
        var msg = (err && err.name === 'AbortError') ? 'The proxy backend did not answer in time.' : 'The proxy backend could not be reached.';
        state.offlineNote = msg + ' Deploy this site on Netlify, run "node proxy-server.mjs" locally, or set a backend URL in Settings.';
        updateHomeNote();
        renderWarpUi();
        if (!silent) showToast(msg);
        return false;
      });
  }

  function showLoading(title, hint) {
    $('loaderTitle').textContent = title || 'Loading page…';
    $('loaderHint').textContent = hint || 'Talking to the proxy backend.';
    $('loader').classList.remove('hidden');
  }

  function proxyFailureMeta(code, upstream, status, ok, limitScope) {
    if (code === 'DNS_FAILED') return { category: 'DNS validation', group: 'network', cause: 'The proxy backend could not resolve this hostname. School DNS filtering can block the site itself, but the backend performs its own DNS lookup.', fix: 'Ask the network administrator to allow the site and the backend host. Check the hostname spelling. Do not change DNS settings on a managed iPad.' };
    if (code === 'TLS_FAILED') return { category: 'TLS', group: 'network', cause: 'TLS certificate validation failed for the upstream site. This can be a real certificate problem or a managed-network TLS inspection certificate.', fix: 'Do not disable certificate checks. Ask the administrator to allow the site and check its certificate. Use Open original if the school approves the site.' };
    if (code === 'TIMEOUT') return { category: 'Timeout', group: 'network', cause: 'The upstream site or the proxy backend did not answer before the timeout.', fix: 'Try again. If the school network blocks the backend or destination, ask the administrator to allowlist it. Large media may need Open original.' };
    if (code === 'NETWORK') return { category: 'Upstream connectivity', group: 'network', cause: 'The proxy backend could not reach the upstream site (connection refused, reset or network unreachable).', fix: 'Retry once. Check whether the site is online and allowed by the network administrator. Use Open original for protected sites.' };
    if (code === 'REDIRECT_LOOP' || code === 'BAD_REDIRECT' || code === 'TOO_MANY_REDIRECTS') return { category: 'Redirect validation', group: 'network', cause: 'The website returned a redirect loop, an invalid redirect or too many redirects. The proxy revalidates every redirect hop and stopped following it.', fix: 'Open the original address directly if it is trusted, or report the broken redirect to the website owner. The proxy will not follow unsafe redirects.' };
    if (code === 'TOO_LARGE') {
      if (limitScope === 'platform') return { category: 'Netlify platform limitation', group: 'network', cause: 'The response is larger than the Netlify Functions streamed-response limit (published 20 MB; the proxy caps at 19 MiB). The proxy returned an explicit error instead of a truncated download.', fix: 'Use Open original for very large files or run proxy-server.mjs on a long-lived host for larger downloads. Netlify Functions cannot stream responses above their platform limit.' };
      return { category: 'Response size', group: 'network', cause: 'The response is larger than the proxy size limit for this content type or download.', fix: 'Use Open original for the full file or ask the operator to raise WEB_PROXY_MAX_MEDIA_BYTES / WEB_PROXY_MAX_BINARY_BYTES on a long-lived host.' };
    }
    if (code === 'REWRITE_FAILED' || code === 'BAD_ENCODING' || code === 'INVALID_JSON') return { category: 'Proxy rewriting', group: 'network', cause: 'The upstream content could not be safely decoded or rewritten by the proxy, so it was not served broken.', fix: 'Use Open original for this resource, or retry. Check Diagnostics for the rewrite error header.' };
    if (code === 'HOST_NOT_ALLOWED') return { category: 'Destination policy', group: 'backend', cause: 'This proxy deployment uses a restricted host allowlist and the destination is not on it.', fix: 'The server operator must add the destination to WEB_PROXY_ALLOWED_HOSTS, or switch the deployment to general mode.' };
    if (code === 'PRIVATE_IP' || code === 'LOCAL_HOST' || code === 'BAD_PORT' || code === 'INVALID_HOST' || code === 'INVALID_URL' || code === 'BAD_SCHEME' || code === 'CREDENTIALS_IN_URL') return { category: 'Destination policy', group: 'network', cause: 'The address was rejected by the proxy address policy.', fix: 'Use a normal public http(s) address on port 80 or 443. Local, private, metadata and credential URLs are blocked by design.' };
    if (/BLOCKED|DANGEROUS/.test(code || '')) return { category: 'Content policy', group: 'backend', cause: 'The proxy content policy blocked this destination or download.', fix: 'The server operator controls the content policy. This block is intentional and cannot be bypassed from the browser.' };
    if (/RATE_LIMITED/.test(code || '')) return { category: 'Rate limit', group: 'backend', cause: 'This client sent too many requests in a short period.', fix: 'Wait and retry. Close extra tabs that are loading large pages.' };
    if (/^WARP/.test(code || '')) return { category: 'Optional gateway', group: 'warp', cause: 'The selected WARP gateway route could not be confirmed or reached.', fix: 'Check WARP settings, the gateway health endpoint and the optional access token. Switch to Normal proxy if WARP is not configured.' };
    if (Number(upstream) >= 400) {
      var restricted = [401, 403, 429, 503].indexOf(Number(upstream)) !== -1;
      return { category: restricted ? 'Upstream anti-bot or access restriction' : 'Upstream website response', group: 'network', cause: 'The upstream website responded HTTP ' + upstream + '. This is the website response, not a proxy failure' + (restricted ? '; HTTP 401/403/429/503 often means sign-in, anti-bot, CAPTCHA or rate limiting.' : '.'), fix: 'Retry later, check the address, or use Open original if the site requires sign-in, cookies or anti-bot checks.' };
    }
    if (!ok) return { category: code ? 'Proxy failure' : 'Browser sandbox or network', group: 'network', cause: 'The proxy returned HTTP ' + status + ' without an upstream response.', fix: 'Retry. Run Diagnostics and copy the report if the problem continues.' };
    return { category: '', group: 'network', cause: '', fix: 'No action needed for this check.' };
  }
  function browserReachFailureMeta() {
    return {
      group: 'network',
      cause: 'The browser could not read a response from the proxy backend. Likely causes are: offline, school MDM/Securly/LGfL/filter blocking this site, a TLS inspection certificate, or CORS not enabled on a custom backend.',
      fix: 'Open the School allowlist report and ask the network administrator to permit the site and backend host. Check the backend URL in Settings. This is inferred from the browser error; the backend could not report details.'
    };
  }
  function rowFromHeaders(target, res, ms, extra) {
    var upstream = res.headers.get('x-upstream-status') || '';
    var code = res.headers.get('x-proxy-error-code') || '';
    var limitScope = res.headers.get('x-proxy-limit-scope') || '';
    var finalUrl = res.headers.get('x-proxy-final-url') || target;
    // Resolved IPs and DNS internals stay out of the UI and redacted diagnostics export.
    var resolved = finalUrl;
    try { resolved = new URL(finalUrl).hostname; } catch (e) {}
    var mime = res.headers.get('content-type') || '';
    var size = res.headers.get('x-proxy-response-size') || res.headers.get('content-length') || '';
    var cache = res.headers.get('x-proxy-cache') || (extra && extra.cache) || '';
    var redirects = res.headers.get('x-proxy-redirects');
    var error = '';
    if (code) error = 'Proxy/policy error ' + code + ': ' + (ERROR_MESSAGES[code] || 'blocked or failed in the proxy');
    else if (Number(upstream) >= 400) error = 'Upstream website responded HTTP ' + upstream + ' (not a proxy failure)';
    else if (!res.ok) error = 'Proxy responded HTTP ' + res.status;
    var status = 'proxy ' + res.status + (upstream ? ' · upstream ' + upstream : '') + (limitScope === 'platform' ? ' · platform stream limit' : '');
    var meta = proxyFailureMeta(code, upstream, res.status, res.ok && !code, limitScope);
    var group = (extra && extra.group) || meta.group || 'network';
    var proof = (extra && extra.proof) || 'live';
    var fix = (extra && extra.fix) || meta.fix;
    if (code || Number(upstream) >= 400 || !res.ok) {
      if (meta.cause) error += (error ? ' — ' : '') + 'Category: ' + (meta.category || 'unknown') + '. ' + meta.cause;
    }
    return {
      test: (extra && extra.label) || 'Navigation',
      requested: target,
      resolved: resolved,
      status: status,
      statusCode: res.status,
      upstream: upstream,
      ms: ms,
      mime: mime,
      size: size ? String(size) + ' B' : '',
      cache: cache,
      redirects: redirects == null ? '' : redirects,
      error: error,
      code: code,
      category: meta.category || '',
      limitScope: limitScope,
      ok: res.ok && !code,
      group: group,
      proof: proof,
      fix: fix
    };
  }

  function sanitizePerf(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var num = function (v) { v = Number(v); return Number.isFinite(v) && v >= 0 ? Math.round(v * 10) / 10 : 0; };
    var count = function (v) { v = Number(v); return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0; };
    return {
      dnsMs: num(raw.dnsMs), ttfbMs: num(raw.ttfbMs), downloadMs: num(raw.downloadMs), rewriteMs: num(raw.rewriteMs),
      parseMs: num(raw.parseMs), jsRewriteMs: num(raw.jsRewriteMs), cssRewriteMs: num(raw.cssRewriteMs),
      size: num(raw.size), cache: String(raw.cache || 'BYPASS').slice(0, 16), rewrites: count(raw.rewrites),
      upstreamRequests: count(raw.upstreamRequests), retries: count(raw.retries), failed: count(raw.failed), serverMs: num(raw.serverMs)
    };
  }

  function fmtMs(v) {
    var n = Number(v);
    if (!Number.isFinite(n) || n < 0) return '—';
    return (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10) + ' ms';
  }

  function fmtBytes(v) {
    var n = Number(v);
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n >= 1048576) return (Math.round(n / 104857.6) / 10) + ' MB';
    if (n >= 1024) return (Math.round(n / 102.4) / 10) + ' KB';
    return Math.round(n) + ' B';
  }

  function updatePerfPanel() {
    var p = state.lastPerf;
    var set = function (id, text) { var el = $(id); if (el) el.textContent = text; };
    if (!p) {
      set('perfTotal', '—'); set('perfDns', '—'); set('perfTtfb', '—'); set('perfDownload', '—'); set('perfRewrite', '—');
      set('perfSize', '—'); set('perfRewrites', '—'); set('perfUpstream', '—'); set('perfRetries', '—'); set('perfServer', '—');
      set('perfCache', 'no data');
      return;
    }
    set('perfTotal', p.renderMs > 0 ? fmtMs(p.renderMs) : '—');
    set('perfDns', fmtMs(p.dnsMs));
    set('perfTtfb', fmtMs(p.ttfbMs));
    set('perfDownload', fmtMs(p.downloadMs));
    set('perfRewrite', fmtMs(p.rewriteMs));
    var rewriteEl = $('perfRewrite');
    if (rewriteEl) rewriteEl.title = 'HTML parse ' + fmtMs(p.parseMs) + ' · JS rewrite ' + fmtMs(p.jsRewriteMs) + ' · CSS rewrite ' + fmtMs(p.cssRewriteMs);
    set('perfSize', fmtBytes(p.size));
    var sizeEl = $('perfSize');
    if (sizeEl) sizeEl.title = 'Rewritten HTML body size before compression';
    set('perfRewrites', String(p.rewrites));
    set('perfUpstream', String(p.upstreamRequests));
    set('perfRetries', p.failed + ' / ' + p.retries);
    set('perfServer', fmtMs(p.serverMs));
    set('perfCache', p.cache || '—');
  }

  function recordDiagRow(row) {
    state.diagRows.push(row);
    if (state.diagRows.length > DIAG_ROWS_MAX) state.diagRows = state.diagRows.slice(-DIAG_ROWS_MAX);
    renderDiagnostics();
  }

  function probeNavigation(target) {
    var probeNow = performance.now();
    if (state.lastProbe && state.lastProbe.url === target && probeNow - state.lastProbe.at < 1200) return;
    state.lastProbe = { url: target, at: probeNow };
    var route = resolvedProxyBase(target);
    var base = '';
    if (route.base) base = (state.activeProxyBase && state.activeRoute === route.mode) ? state.activeProxyBase : route.base;
    if (!base) return;
    if (route.mode === 'normal' && !state.backendOnline && !state.activeProxyBase) return;
    var started = performance.now();
    fetch(buildProxyUrl(base, target), { method: 'HEAD', cache: 'no-store', mode: 'cors', credentials: 'omit' })
      .then(function (res) {
        var row = rowFromHeaders(target, res, Math.round(performance.now() - started), { label: 'Navigation', cache: 'BYPASS' });
        recordDiagRow(row);
        var code = res.headers.get('x-proxy-error-code') || '';
        var upstream = Number(res.headers.get('x-upstream-status') || 0);
        var stillCurrent = state.current && state.current.url === target && !state.diagnosticsOpen;
        if (stillCurrent && code) {
          var title = /CONTENT_BLOCKED|DANGEROUS/.test(code) ? 'Blocked by policy' : /PRIVATE|LOCAL|HOST_NOT_ALLOWED|BLOCKED_HOST/.test(code) ? 'Blocked address' : /TIMEOUT/.test(code) ? 'Website timed out' : /^WARP/.test(code) ? 'WARP gateway unavailable' : 'Could not load page';
          showFrameError(title, ERROR_MESSAGES[code] || 'The proxy blocked or could not load this address.', code, target);
        } else if (stillCurrent && res.status >= 400 && !upstream) {
          showFrameError('Proxy error', 'The proxy could not load this page.', 'HTTP ' + res.status, target);
        } else if (stillCurrent && upstream >= 400) {
          setSecurity(target, 'HTTP ' + upstream);
        }
      })
      .catch(function () {});
  }

  function openNativeTarget(target, pushHistory, skipOpen) {
    if (!isValidHttpUrl(target)) { showToast('Blocked: only http:// and https:// links are allowed.'); return; }
    if (isObviouslyPrivate(target)) { showToast('Blocked: private network addresses are not allowed.'); return; }
    if (state.activeTab !== 'browse') deactivateAppTab();
    hideSuggestPanel();
    hideCompatBanner();
    state.compatSeq += 1;
    state.lastProbe = null;
    hideError();
    state.loadSeq += 1;
    state.loading = false;
    clearTimeout(state.loadTimer);
    setProgress(false);
    $('loader').classList.add('hidden');
    $('frame').classList.remove('show');
    $('frame').src = 'about:blank';
    if (state.diagnosticsOpen) {
      state.diagnosticsOpen = false;
      $('diagnosticsPanel').classList.add('hidden');
      $('diagnosticsBtn').classList.remove('active');
    }
    if (pushHistory !== false) {
      state.history = state.history.slice(0, state.index + 1);
      state.history.push({ url: target, display: target });
      if (state.history.length > TABS_HISTORY_MAX) state.history = state.history.slice(-TABS_HISTORY_MAX);
      state.index = state.history.length - 1;
    }
    state.current = { url: target, display: target, title: '' };
    recordRecentSite(target);
    updateHistoryButtons();
    saveSession();
    renderPageTabs();
    $('addressInput').value = target;
    $('homeInput').value = '';
    renderModeUi();
    if (!skipOpen) {
      if (openDirectTab(target)) showToast('Opened in a real browser tab — not proxied.');
    }
  }

  function loadTarget(target, pushHistory) {
    if (!isValidHttpUrl(target)) {
      showToast('Blocked: only http:// and https:// links are allowed.');
      return;
    }
    if (state.browseMode === 'native') { openNativeTarget(target, pushHistory); return; }
    if (state.activeTab !== 'browse') deactivateAppTab();
    hideSuggestPanel();
    hideCompatBanner();
    state.compatSeq += 1;
    state.lastProbe = null;
    hideError();
    clearTimeout(state.fallbackTimer);
    state.fallbackTimer = 0;
    state.embedFallback = '';
    state.lastRenderReport = null;
    if (pushHistory !== false) {
      state.history = state.history.slice(0, state.index + 1);
      state.history.push({ url: target, display: target });
      if (state.history.length > TABS_HISTORY_MAX) state.history = state.history.slice(-TABS_HISTORY_MAX);
      state.index = state.history.length - 1;
    }
    state.current = { url: target, display: target, title: '' };
    recordRecentSite(target);
    updateHistoryButtons();
    saveSession();
    renderPageTabs();
    $('addressInput').value = target;
    $('homeInput').value = '';
    setSecurity(target);
    if (isYouTubeUrl(target)) {
      state.loading = false;
      clearTimeout(state.loadTimer);
      state.loadTimer = 0;
      setProgress(false);
      $('loader').classList.add('hidden');
      $('frame').classList.remove('show');
      clearFrameNavigation();
      var opened = openProxiedTab(target);
      state.embedFallback = '';
      hideCompatBanner();
      if (opened) showToast('Opened YouTube through the proxy in a new browser tab.');
      if (state.diagnosticsOpen) closeDiagnostics();
      return;
    }
    if (state.diagnosticsOpen) closeDiagnostics();
    $('stage').classList.add('hidden');
    $('frame').classList.remove('show');
    $('frame').src = 'about:blank';
    state.loading = true;
    state.lastLoadStart = performance.now();
    setProgress(true);
    var host = 'page';
    try { host = new URL(target).hostname; } catch (e) {}
    showLoading('Loading ' + host + '…', (state.warp.enabled && state.warp.mode !== 'normal') ? 'Checking the selected route and fetching the page.' : (state.backendOnline ? 'Fetching and rewriting the page through the proxy.' : 'Proxy backend is offline. Trying anyway…'));

    clearTimeout(state.loadTimer);
    state.loadTimer = setTimeout(function () {
      if (!state.loading) return;
      state.loading = false;
      showFrameError('Page timed out', 'The proxied page did not finish loading in time.', target, target);
    }, 24000);

    var seq = ++state.loadSeq;
    ensureRouteFor(target).then(function (route) {
      if (seq !== state.loadSeq) return;
      if (route.error) {
        state.loading = false;
        clearTimeout(state.loadTimer);
        setProgress(false);
        $('loader').classList.add('hidden');
        state.activeRoute = '';
        state.activeProxyBase = '';
        showFrameError(route.error.title, route.error.message, route.error.code, target);
        return;
      }
      state.activeRoute = route.mode;
      state.activeProxyBase = route.base;
      if (route.fallbackReason && state.warp.mode === 'auto') showToast('Automatic routing used the normal proxy: WARP route unavailable');
      actuallyLoad(target, route.base);
    }).catch(function (err) {
      if (seq !== state.loadSeq) return;
      state.loading = false;
      clearTimeout(state.loadTimer);
      setProgress(false);
      $('loader').classList.add('hidden');
      showFrameError('Could not choose a route', err && err.message ? err.message : 'Routing failed.', 'ROUTE_ERROR', target);
    });
  }

  function actuallyLoad(target, routeBase) {
    if (isYouTubeUrl(target)) {
      state.loading = false;
      clearTimeout(state.loadTimer);
      state.loadTimer = 0;
      setProgress(false);
      $('loader').classList.add('hidden');
      $('frame').classList.remove('show');
      clearFrameNavigation();
      var openedActually = openProxiedTab(target);
      if (openedActually) showToast('Opened YouTube through the proxy in a new browser tab.');
      return;
    }
    var frame = $('frame');
    var base = routeBase || state.activeProxyBase || activeProxyBaseFor(target) || endpoint();
    frame.src = buildProxyUrl(base, target);
    frame.classList.add('show');
    $('loader').classList.remove('hidden');
  }

  function activeProxyBaseFor(target) {
    var route = resolvedProxyBase(target);
    return route.base || '';
  }

  $('frame').addEventListener('load', function () {
    var src = $('frame').getAttribute('src') || '';
    if (!src || src === 'about:blank') return;
    clearTimeout(state.loadTimer);
    state.loading = false;
    setProgress(false);
    $('loader').classList.add('hidden');
    if (!state.diagnosticsOpen) {
      $('stage').classList.add('hidden');
      $('frame').classList.add('show');
    }
    if (state.current) {
      probeNavigation(state.current.url);
      detectPageCompatibility(state.current.url);
      scheduleEmbedFallbackCheck(state.current.url);
    }
  });

  window.addEventListener('message', function (event) {
    var frame = $('frame');
    var data = event.data;
    // Validate origin, source and message schema. Proxy iframes are sandboxed with an opaque
    // origin ("null" from the parent's point of view); only that opaque origin or our own
    // origin is accepted, and only from the actual page or compatibility-lab frame.
    if (!data || typeof data !== 'object' || data.source !== 'cm-proxy') return;
    if (event.origin !== 'null' && event.origin !== location.origin) return;
    if (typeof data.type !== 'string' || ['cm-proxy-error', 'cm-proxy-rendered', 'cm-proxy-nav-start', 'cm-proxy-url'].indexOf(data.type) === -1) return;
    var fromMainFrame = Boolean(frame && frame.contentWindow && event.source === frame.contentWindow);
    var fromLabFrame = Boolean(state.compatLabFrame && state.compatLabFrame.contentWindow && event.source === state.compatLabFrame.contentWindow);
    if (!fromMainFrame && !fromLabFrame) return;
    if (data.type === 'cm-proxy-error') {
      var eSource = '';
      try { eSource = new URL(String(data.source || '')).pathname; } catch (err) { eSource = String(data.source || ''); }
      state.frameErrors.push({ at: Date.now(), message: String(data.message || 'Script error').slice(0, 300), source: eSource.slice(0, 160), line: Number(data.line) || 0, lab: fromLabFrame });
      if (state.frameErrors.length > 20) state.frameErrors = state.frameErrors.slice(-20);
      return;
    }
    if (data.type === 'cm-proxy-rendered') {
      state.lastRenderReport = {
        at: Date.now(),
        url: typeof data.url === 'string' ? data.url.slice(0, 2048) : '',
        title: typeof data.title === 'string' ? data.title.slice(0, 200) : '',
        readyState: typeof data.readyState === 'string' ? data.readyState : '',
        bodyTextLength: Number(data.bodyTextLength) || 0,
        elementCount: Number(data.elementCount) || 0,
        scripts: Number(data.scripts) || 0,
        images: Number(data.images) || 0,
        lab: fromLabFrame
      };
      if (!fromLabFrame) {
        if (state.fallbackTimer) { clearTimeout(state.fallbackTimer); state.fallbackTimer = 0; }
        if (state.embedFallback) {
          state.embedFallback = '';
          hideCompatBanner();
          if (state.current && state.current.url) detectPageCompatibility(state.current.url);
        }
        var perf = sanitizePerf(data.perf);
        if (perf) {
          var renderMs = Number(data.renderMs);
          perf.renderMs = Number.isFinite(renderMs) && renderMs >= 0 ? Math.round(renderMs) : 0;
          state.lastPerf = perf;
          updatePerfPanel();
        }
      }
      return;
    }
    if (!fromMainFrame) return;
    var newUrl = typeof data.url === 'string' ? data.url : '';
    if (!/^https?:\/\//i.test(newUrl)) return;
    if (data.type === 'cm-proxy-nav-start') {
      setProgress(true);
      return;
    }
    if (data.type !== 'cm-proxy-url') return;
    setProgress(false);
    if (isYouTubeUrl(newUrl)) {
      state.loading = false;
      clearTimeout(state.loadTimer);
      state.loadTimer = 0;
      setProgress(false);
      $('frame').classList.remove('show');
      clearFrameNavigation();
      state.current = { url: newUrl, display: newUrl, title: '' };
      $('addressInput').value = newUrl;
      setSecurity(newUrl);
      updateHistoryButtons();
      saveSession();
      renderPageTabs();
      var openedNav = openProxiedTab(newUrl);
      if (openedNav) showToast('Opened YouTube through the proxy in a new browser tab.');
      return;
    }
    var currentUrl = state.current && state.current.url;
    if (currentUrl === newUrl) { $('addressInput').value = newUrl; setSecurity(newUrl); return; }
    if (data.replace && state.index >= 0 && state.history[state.index]) {
      state.history[state.index] = { url: newUrl, display: newUrl };
      state.current = { url: newUrl, display: newUrl };
      $('addressInput').value = newUrl;
      setSecurity(newUrl);
      updateHistoryButtons();
      saveSession();
      renderPageTabs();
      probeNavigation(newUrl);
      return;
    }
    state.history = state.history.slice(0, state.index + 1);
    state.history.push({ url: newUrl, display: newUrl });
    if (state.history.length > TABS_HISTORY_MAX) state.history = state.history.slice(-TABS_HISTORY_MAX);
    state.index = state.history.length - 1;
    state.current = { url: newUrl, display: newUrl };
    $('addressInput').value = newUrl;
    setSecurity(newUrl);
    updateHistoryButtons();
    saveSession();
    renderPageTabs();
    probeNavigation(newUrl);
  });

  function submitRaw(raw) {
    var value = String(raw == null ? '' : raw).trim();
    var resolved = resolveInput(value);
    if (resolved.error) { showToast(resolved.error); return; }
    if (state.loading && state.current && state.current.url === resolved.url) {
      hideSuggestPanel();
      showToast('That address is already loading.');
      return;
    }
    var isSearch = !/^https?:\/\//i.test(value) && !looksLikeUrl(value);
    if (/^https?:\/\//i.test(value) || looksLikeUrl(value)) {
      $('addressInput').value = resolved.display;
    } else {
      $('addressInput').value = value;
    }
    if (isSearch) rememberSearch(value);
    hideSuggestPanel();
    loadTarget(resolved.url);
  }

  function currentUrl() {
    if (state.current && state.current.url) return state.current.url;
    if (state.index >= 0 && state.history[state.index]) return state.history[state.index].url;
    return state.pendingOriginal || '';
  }

  function openOriginal() {
    var current = currentUrl();
    if (!current || !isValidHttpUrl(current)) { showToast('Nothing to open yet.'); return; }
    if (isObviouslyPrivate(current)) { showToast('Blocked: private network addresses are not allowed.'); return; }
    if (!openDirectTab(current)) return;
    if (state.browseMode === 'native') showToast('Opened directly in a new browser tab — not proxied.');
    else showToast('Opened the original website in a new tab. This new tab is not proxied; sites that need WebRTC, DRM or sign-in can use the real browser there.');
  }

  function copyUrl() {
    var current = currentUrl();
    if (!current) { showToast('Nothing to copy yet.'); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(current).then(function () { showToast('URL copied'); }, fallbackCopy);
    } else fallbackCopy();
    function fallbackCopy() {
      try {
        var ta = document.createElement('textarea');
        ta.value = current; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
        showToast('URL copied');
      } catch (e) { showToast(current); }
    }
  }

  function openNewTab() {
    var current = currentUrl();
    if (!current) { showToast('Nothing to open yet.'); return; }
    var route = resolvedProxyBase(current);
    if (!route.base) {
      showToast(state.warp.enabled && state.warp.mode === 'warp' ? 'WARP gateway is not ready. Open WARP settings.' : 'No proxy route is available.');
      return;
    }
    window.open(buildProxyUrl(route.base, current), '_blank', 'noopener');
  }

  function openCloak() {
    var current = currentUrl();
    if (isYouTubeUrl(current)) {
      var openedCloak = openProxiedTab(current);
      if (openedCloak) showToast('Opened YouTube through the proxy in a new browser tab.');
      return;
    }
    var route = current ? resolvedProxyBase(current) : null;
    if (current && !route.base) {
      showToast(state.warp.enabled && state.warp.mode === 'warp' ? 'WARP gateway is not ready. Open WARP settings.' : 'No proxy route is available.');
      return;
    }
    var src = (current && route.base) ? buildProxyUrl(route.base, current) : 'about:blank';
    var w = window.open('about:blank', '_blank');
    if (!w) { showToast('Your browser blocked the new tab. Allow pop-ups and try again.'); return; }
    try {
      // Build the blank tab with DOM calls. Do not use document.write here.
      var doc = w.document;
      doc.title = 'New Tab';
      var style = doc.createElement('style');
      style.textContent = 'html,body{margin:0;height:100%;overflow:hidden;background:#07090f}iframe{width:100%;height:100%;border:0;background:#fff}';
      (doc.head || doc.documentElement).appendChild(style);
      var frame = doc.createElement('iframe');
      frame.src = src;
      frame.referrerPolicy = 'no-referrer';
      frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-downloads');
      frame.setAttribute('allow', 'fullscreen; autoplay');
      (doc.body || doc.documentElement).appendChild(frame);
      showToast('Opened a tab with an about:blank address.');
    } catch (e) {
      w.location.href = src;
    }
  }

  function clearWebsiteLogins() {
    var tasks = [];
    var normal = endpoint();
    if (normal) {
      var normalUrl = normal + (normal.includes('?') ? '&' : '?') + '__proxy_logout=1';
      tasks.push(fetch(normalUrl, {
        method: 'POST', credentials: 'include', mode: 'cors', cache: 'no-store',
        headers: { 'Accept': 'application/json' }
      }).then(function (res) { return res.ok; }).catch(function () { return false; }));
    }
    if (warpConfigured() && state.warp.gatewayOk) {
      tasks.push(fetch(gatewayUrlFor('/api/warp/logout'), {
        method: 'POST', credentials: 'include', mode: 'cors', cache: 'no-store',
        headers: gatewayHeaders({ 'Accept': 'application/json' })
      }).then(function (res) { return res.ok; }).catch(function () { return false; }));
    }
    if (!tasks.length) { showToast('No proxy backend is configured.'); return; }
    Promise.all(tasks).then(function (results) {
      var cleared = results.filter(Boolean).length;
      if (cleared > 0) showToast('Website login sessions cleared on ' + cleared + ' backend' + (cleared === 1 ? '' : 's') + '.');
      else showToast('Could not clear website logins; the backend may have sessions disabled.');
    });
  }

  function clearSession() {
    state.history = [];
    state.index = -1;
    state.current = null;
    state.pendingOriginal = '';
    state.diagRows = [];
    state.diagDescriptors = {};
    state.diagSnapshots = [];
    state.inspectCache = {};
    state.lastInspect = null;
    state.compatDismissed = {};
    state.pageTabs = [blankPageTab('ptab-default')];
    state.activePageTabId = state.pageTabs[0].id;
    state.closedPageTabs = [];
    state.recentSites = [];
    state.frameErrors = [];
    state.lastRenderReport = null;
    state.compatSeq += 1;
    hideCompatBanner();
    var inspectBoxClear = $('inspectBox');
    if (inspectBoxClear) inspectBoxClear.classList.add('hidden');
    var inspectOutClear = $('inspectOutput');
    if (inspectOutClear) inspectOutClear.textContent = '';
    var allowBoxClear = $('allowlistBox');
    if (allowBoxClear) allowBoxClear.classList.add('hidden');
    var allowOutClear = $('allowlistOutput');
    if (allowOutClear) allowOutClear.textContent = '';
    state.warp.token = '';
    resetWarpRuntime();
    try { sessionStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(TABS_KEY); sessionStorage.removeItem(DIAG_SNAPSHOT_KEY); sessionStorage.removeItem(WARP_TOKEN_KEY); sessionStorage.removeItem(RECENT_KEY); } catch (e) {}
    var compareBoxClear = $('diagCompareBox');
    if (compareBoxClear) compareBoxClear.classList.add('hidden');
    var labBoxClear = $('compatLabBox');
    if (labBoxClear) labBoxClear.classList.add('hidden');
    closeDiagnostics();
    hideError();
    showHome();
    renderDiagnostics();
    renderWarpUi();
    renderPageTabs();
    showToast('Browsing session cleared');
  }

  function toggleFullscreen() {
    var el = $('appShell');
    var active = document.fullscreenElement || document.webkitFullscreenElement;
    if (active) {
      var exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) { try { var ep = exit.call(document); if (ep && ep.catch) ep.catch(function () {}); } catch (e) {} }
      return;
    }
    var request = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!request) { showToast('Fullscreen is not supported here. On iPad, use Safari fullscreen or Add to Home Screen.'); return; }
    try {
      var result = request.call(el);
      if (result && result.catch) result.catch(function () { showToast('Fullscreen was not allowed.'); });
    } catch (e) { showToast('Fullscreen was not allowed.'); }
  }

  function renderQuickLinks() {
    var row = $('quickRow');
    var cards = $('homeCards');
    if (!row || !cards) return;
    row.innerHTML = '';
    cards.innerHTML = '';
    var label = document.createElement('span');
    label.className = 'quick-label';
    label.textContent = 'Quick links';
    row.appendChild(label);
    (CFG.quickLinks || []).forEach(function (link) {
      if (link.internal) {
        if (link.tab) {
          var tabChip = document.createElement('button');
          tabChip.type = 'button';
          tabChip.className = 'quick-chip';
          tabChip.textContent = link.name;
          tabChip.title = 'Open ' + link.name + ' inside the proxy';
          tabChip.addEventListener('click', function () { selectAppTab(link.tab); });
          row.appendChild(tabChip);
          var tabCard = document.createElement('div');
          tabCard.className = 'card-link';
          tabCard.innerHTML = '<strong>' + esc(link.name) + '</strong><span>Open inside this proxy window</span>' +
            '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap"><button class="cm-btn" type="button" style="padding:6px 10px;font-size:11px">Open tab</button>' +
            '<a class="cm-btn" href="' + escAttr(link.url) + '" style="padding:6px 10px;font-size:11px">Open full page</a></div>';
          tabCard.querySelector('button').addEventListener('click', function () { selectAppTab(link.tab); });
          cards.appendChild(tabCard);
          return;
        }
        var internal = document.createElement('a');
        internal.className = 'quick-chip';
        internal.href = link.url;
        internal.textContent = link.name;
        row.appendChild(internal);
        var card = document.createElement('a');
        card.className = 'card-link';
        card.href = link.url;
        card.innerHTML = '<strong>' + esc(link.name) + '</strong><span>Open inside this site</span>';
        cards.appendChild(card);
        return;
      }
      if (!isValidHttpUrl(link.url)) return;
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'quick-chip';
      chip.textContent = link.name;
      chip.title = link.note || ('Open ' + link.name + ' through the proxy');
      chip.addEventListener('click', function () { loadTarget(link.url); });
      row.appendChild(chip);
      var ext = document.createElement('a');
      ext.className = 'quick-ext';
      ext.href = link.url;
      ext.target = '_blank';
      ext.rel = 'noopener noreferrer';
      ext.title = 'Open ' + link.name + ' directly';
      ext.textContent = '↗';
      row.appendChild(ext);

      var c = document.createElement('div');
      c.className = 'card-link';
      c.innerHTML = '<strong>' + esc(link.name) + '</strong><span>' + esc(link.note || 'Open through the proxy') + '</span>' +
        '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap"><button class="cm-btn" type="button" style="padding:6px 10px;font-size:11px">Open in proxy</button>' +
        '<a class="cm-btn" href="' + escAttr(link.url) + '" target="_blank" rel="noopener noreferrer" style="padding:6px 10px;font-size:11px">Original ↗</a></div>';
      c.querySelector('button').addEventListener('click', function () { loadTarget(link.url); });
      cards.appendChild(c);
    });
  }

  function setWarpSectionOpen(open) {
    var sec = $('warpSection');
    var btn = $('warpSectionToggle');
    if (!sec || !btn) return;
    sec.classList.toggle('open', Boolean(open));
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function setWarpDetailsOpen(open) {
    var details = $('warpDetails');
    var btn = $('warpDetailsToggle');
    if (!details || !btn) return;
    details.classList.toggle('open', Boolean(open));
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.textContent = open ? 'Hide connection details' : 'Show connection details';
  }
  function syncWarpInputs() {
    var en = $('warpEnabledInput');
    if (en) en.checked = Boolean(state.warp.enabled);
    var gw = $('warpGatewayInput');
    if (gw) gw.value = state.warp.gatewayUrl || '';
    var tk = $('warpTokenInput');
    if (tk) tk.value = state.warp.token || '';
  }
  function applyWarpInputs() {
    var rawGateway = $('warpGatewayInput') ? $('warpGatewayInput').value.trim() : '';
    var normalized = normalizeGatewayUrl(rawGateway);
    if (rawGateway && !normalized) {
      showToast('Enter a valid HTTPS gateway URL (HTTP is allowed only for localhost).');
      return false;
    }
    var tokenInput = $('warpTokenInput');
    var enabledInput = $('warpEnabledInput');
    state.warp.gatewayUrl = normalized;
    state.warp.token = tokenInput ? tokenInput.value.trim() : '';
    state.warp.enabled = enabledInput ? enabledInput.checked : state.warp.enabled;
    try {
      if (state.warp.token) sessionStorage.setItem(WARP_TOKEN_KEY, state.warp.token);
      else sessionStorage.removeItem(WARP_TOKEN_KEY);
    } catch (e) {}
    saveSettings();
    return true;
  }
  function resetWarpRuntime() {
    state.warp.checkSeq = (state.warp.checkSeq || 0) + 1;
    state.warp.gatewayOk = false;
    state.warp.reachedGateway = false;
    state.warp.warp = null;
    state.warp.status = null;
    state.warp.checking = false;
    state.warp.checkPromise = null;
    state.warp.lastChecked = 0;
    state.warp.lastError = '';
    state.warp.clientLatencyMs = null;
    state.warp.testLatencyMs = null;
    state.warp.proxyBase = '';
    state.warp.sessionExpiresAt = 0;
    state.warp.controlling = false;
    state.warp.controlAction = '';
    state.warp.controlError = '';
    state.warp.controlResult = null;
    state.warp.failedAction = '';
    state.warp.normalConnectivity = null;
    state.activeRoute = '';
    state.activeProxyBase = '';
  }
  var warpCheckTimer = 0;
  function scheduleWarpCheck() {
    clearTimeout(warpCheckTimer);
    warpCheckTimer = setTimeout(function () {
      if (state.warp.enabled && warpConfigured() && !state.warp.controlling) checkWarpConnection(true, true);
    }, 400);
  }
  function applyWarpMode(mode, opts) {
    var next = validWarpMode(mode);
    var changed = state.warp.mode !== next;
    state.warp.mode = next;
    state.warp.testLatencyMs = null;
    saveSettings();
    renderWarpUi();
    if (next === 'normal') showWarpNotice('success', 'Normal proxy routing is active.');
    else if (next === 'warp' && (!state.warp.enabled || !warpConfigured())) {
      showWarpNotice('error', !state.warp.enabled ? 'Enable WARP gateway integration first.' : 'Enter a valid WARP gateway URL first.');
    } else if (next !== 'normal') showWarpNotice('', '');
    if (changed) {
      if (!(opts && opts.quiet)) showToast('Routing mode: ' + routingModeLabel());
      if (next !== 'normal' && state.warp.enabled && warpConfigured()) checkWarpConnection(true, true);
    }
    renderWarpUi();
  }
  function testWarpConnection() {
    if (!applyWarpInputs()) return;
    if (!state.warp.enabled) {
      showWarpNotice('error', 'Enable WARP gateway integration first.');
      renderWarpUi();
      return;
    }
    if (!warpConfigured()) {
      state.warp.lastChecked = Date.now();
      state.warp.lastError = 'Enter a valid HTTPS WARP gateway URL first.';
      showWarpNotice('error', state.warp.lastError);
      renderWarpUi();
      return;
    }
    state.warp.testLatencyMs = null;
    showWarpNotice('checking', 'Testing the WARP gateway and proxy route…');
    renderWarpUi();
    checkWarpConnection(true, true).then(function () {
      if (!warpRouteUsable()) {
        showWarpNotice('error', 'Connection test failed: ' + (state.warp.lastError || 'WARP is not confirmed as connected.'));
        renderWarpUi();
        return;
      }
      var testUrl = 'https://www.cloudflare.com/cdn-cgi/trace';
      var base = state.warp.proxyBase;
      var started = performance.now();
      fetch(buildProxyUrl(base, testUrl), { cache: 'no-store', mode: 'cors', credentials: 'omit' })
        .then(function (res) {
          state.warp.testLatencyMs = Math.round(performance.now() - started);
          var code = res.headers.get('x-proxy-error-code') || '';
          var upstream = res.headers.get('x-upstream-status') || '';
          if (res.ok && !code) {
            showWarpNotice('success', 'Connection test passed in ' + state.warp.testLatencyMs + ' ms through the WARP gateway route' + (upstream ? ' (upstream HTTP ' + upstream + ')' : '') + '.');
            showToast('WARP gateway test passed');
            renderWarpUi();
            return;
          }
          state.warp.lastError = code
            ? ('Gateway proxy error ' + code + ': ' + (ERROR_MESSAGES[code] || 'request failed') + '.')
            : ('Gateway test returned HTTP ' + res.status + (upstream ? ' (upstream ' + upstream + ')' : '') + '.');
          showWarpNotice('error', 'Connection test failed: ' + state.warp.lastError);
          renderWarpUi();
        })
        .catch(function (err) {
          state.warp.testLatencyMs = Math.round(performance.now() - started);
          state.warp.lastError = err && err.message ? err.message : 'Network error during gateway test.';
          showWarpNotice('error', 'Connection test failed: ' + state.warp.lastError);
          renderWarpUi();
        });
    });
  }
  function openWarpSettings() {
    openSettings({ openWarp: true });
    if (state.warp.enabled && warpConfigured() && (!state.warp.lastChecked || (Date.now() - state.warp.lastChecked) > 30000)) {
      checkWarpConnection(true, true);
    }
  }

  function openSettings(options) {
    $('backendInput').value = state.backend;
    var sel = $('engineSelect');
    sel.innerHTML = '';
    Object.keys(SEARCH).forEach(function (key) {
      var opt = document.createElement('option');
      opt.value = key;
      opt.textContent = SEARCH[key].name;
      if (key === state.engine) opt.selected = true;
      sel.appendChild(opt);
    });
    if (state.health && state.health.policy) {
      var p = state.health.policy;
      var extra = document.getElementById('livePolicyNote');
      if (!extra) { extra = document.createElement('div'); extra.id = 'livePolicyNote'; extra.className = 'note'; $('policyNote').appendChild(extra); }
      extra.textContent = 'Server policy: mode=' + p.mode + ', adult filter=' + (p.blockAdult ? 'on' : 'off') + ', malicious filter=' + (p.blockMalicious ? 'on' : 'off') + ', dangerous downloads=' + (p.blockDangerousDownloads ? 'on' : 'off') + '. Filters are heuristic.';
    }
    if ($('themeSelect')) $('themeSelect').value = state.theme;
    refreshStorageNote();
    syncWarpInputs();
    var shouldOpenWarp = Boolean(options && options.openWarp === true) || state.warp.enabled;
    setWarpSectionOpen(shouldOpenWarp);
    setWarpDetailsOpen(false);
    var warpAdv = $('warpAdvanced');
    if (warpAdv && options && options.openWarp === true && !warpConfigured()) warpAdv.open = true;
    renderWarpUi();
    $('settingsBack').classList.add('show');
  }
  function closeSettings() { $('settingsBack').classList.remove('show'); }
  function storageState() {
    var out = { local: false, session: false, indexedDB: false, note: '' };
    try { var k = '__cm_proxy_storage_test__'; localStorage.setItem(k, '1'); out.local = localStorage.getItem(k) === '1'; localStorage.removeItem(k); } catch (e) { out.local = false; }
    try { var s = '__cm_proxy_storage_test__'; sessionStorage.setItem(s, '1'); out.session = sessionStorage.getItem(s) === '1'; sessionStorage.removeItem(s); } catch (e) { out.session = false; }
    try { out.indexedDB = typeof indexedDB !== 'undefined'; } catch (e) { out.indexedDB = false; }
    if (!out.local && !out.session) out.note = 'Browser storage is blocked (private browsing, school policy or storage pressure). Settings and bookmarks may reset when this tab closes.';
    else if (!out.local) out.note = 'localStorage is blocked; settings and bookmarks cannot be saved across visits. Session storage still works.';
    else if (!out.indexedDB) out.note = 'IndexedDB is unavailable. Some embedded apps (Koma and Anix) may not save progress.';
    else out.note = 'Browser storage works. Settings, bookmarks and app data stay on this device.';
    return out;
  }
  function refreshStorageNote() {
    var el = $('storageNote');
    if (!el) return;
    var st = storageState();
    el.textContent = st.note;
    el.classList.toggle('warn', !st.local || !st.session || !st.indexedDB);
  }

  /* ---------- Compatibility detection and public page inspection ---------- */
  function compatibilityLabel(primary) {
    var labels = {
      'standard-html': 'Standard HTML website',
      'javascript-application': 'JavaScript application',
      'api-driven': 'API-driven application',
      'media': 'Media website',
      'html5-game': 'HTML5 game',
      'webgl-game': 'WebGL game',
      'websocket': 'WebSocket application',
      'webrtc': 'WebRTC application',
      'auth-dependent': 'Sign-in dependent website',
      'restricted': 'Restricted website'
    };
    return labels[primary] || primary || 'Website';
  }
  function hideCompatBanner() {
    var banner = $('compatBanner');
    if (!banner) return;
    banner.classList.remove('show', 'limited', 'unsupported');
    banner.setAttribute('aria-hidden', 'true');
    banner.setAttribute('inert', '');
  }
  function showEmbedFallback(target) {
    var banner = $('compatBanner');
    var text = $('compatBannerText');
    if (!banner || !text) return;
    state.embedFallback = target || '';
    text.textContent = 'If this page is blank or shows “refused to connect”, the site may block embedding or use a script navigation the sandbox cannot rewrite. Open the original website in a browser tab. Direct location.href assignments remain a sandbox limitation; Diagnostics reports it.';
    banner.classList.remove('limited', 'unsupported', 'show');
    banner.classList.add('unsupported', 'show');
    banner.setAttribute('aria-hidden', 'false');
    banner.removeAttribute('inert');
    banner.setAttribute('data-compat-primary', 'embed-fallback');
    banner.setAttribute('data-compat-status', 'limited');
  }
  function scheduleEmbedFallbackCheck(target) {
    clearTimeout(state.fallbackTimer);
    state.fallbackTimer = setTimeout(function () {
      state.fallbackTimer = 0;
      if (state.loading || state.diagnosticsOpen) return;
      if (!state.current || state.current.url !== target) return;
      if (state.compatDismissed[target]) return;
      var report = state.lastRenderReport;
      if (report && !report.lab && report.url) {
        var baseTarget = String(target).split('#')[0];
        if (report.url === target || report.url.split('#')[0] === baseTarget) return;
      }
      showEmbedFallback(target);
    }, 3800);
  }
  function setCompatBanner(info, target) {
    var banner = $('compatBanner');
    var text = $('compatBannerText');
    if (!banner || !text) return;
    if (state.embedFallback && state.embedFallback === target && !state.compatDismissed[target]) {
      showEmbedFallback(target);
      return;
    }
    var compat = info && info.compatibility;
    if (!compat || compat.status === 'supported' || state.compatDismissed[target]) {
      hideCompatBanner();
      return;
    }
    var status = compat.status === 'unsupported' ? 'unsupported' : 'limited';
    var line = (status === 'unsupported' ? 'Not fully supported: ' : 'Limited compatibility: ') + compatibilityLabel(compat.primary);
    if (compat.limitations && compat.limitations.length) line += ' — ' + compat.limitations[0];
    text.textContent = line;
    banner.classList.remove('limited', 'unsupported');
    banner.classList.add(status, 'show');
    banner.setAttribute('aria-hidden', 'false');
    banner.removeAttribute('inert');
    banner.setAttribute('data-compat-primary', compat.primary || '');
    banner.setAttribute('data-compat-status', compat.status || '');
  }
  function inspectUrlFor(target) {
    var route = resolvedProxyBase(target);
    if (!route.base) return '';
    var base = (state.activeProxyBase && state.activeRoute === route.mode) ? state.activeProxyBase : route.base;
    return buildProxyUrl(base, target) + '&inspect=1';
  }
  function trimInspectCache() {
    var keys = Object.keys(state.inspectCache);
    while (keys.length >= 20) {
      var oldest = keys.shift();
      delete state.inspectCache[oldest];
    }
  }
  function fetchInspection(target, force) {
    if (!isValidHttpUrl(target) || isObviouslyPrivate(target)) return Promise.reject(new Error('Private or invalid targets cannot be inspected.'));
    var now = Date.now();
    var cached = state.inspectCache[target];
    if (!force && cached) {
      if (cached.promise) return cached.promise;
      if (cached.data && cached.expires > now) return Promise.resolve(cached.data);
    }
    var url = inspectUrlFor(target);
    if (!url) return Promise.reject(new Error('No proxy route is available for inspection.'));
    var started = performance.now();
    var promise = fetch(url, { cache: 'no-store', mode: 'cors', credentials: 'omit', headers: { Accept: 'application/json' } })
      .then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try { data = JSON.parse(text); } catch (e) { data = null; }
          if (!res.ok || !data || data.ok === false) {
            var err = new Error((data && data.error) || ('Inspection failed with HTTP ' + res.status));
            err.code = (data && data.code) || '';
            err.limitScope = (data && data.limitScope) || '';
            throw err;
          }
          data.__clientMs = Math.round(performance.now() - started);
          trimInspectCache();
          state.inspectCache[target] = { expires: Date.now() + 60000, data: data };
          return data;
        });
      })
      .catch(function (err) {
        if (state.inspectCache[target] && state.inspectCache[target].promise === promise) delete state.inspectCache[target];
        throw err;
      });
    trimInspectCache();
    state.inspectCache[target] = { expires: 0, promise: promise };
    return promise;
  }
  function detectPageCompatibility(target) {
    if (!target || !isValidHttpUrl(target) || isObviouslyPrivate(target) || state.diagnosticsOpen) return;
    var seq = ++state.compatSeq;
    fetchInspection(target).then(function (info) {
      if (seq !== state.compatSeq) return;
      if (!state.current || state.current.url !== target) return;
      state.lastInspect = info;
      if (info && info.metadata && info.metadata.title && state.current && state.current.url === target) {
        state.current.title = String(info.metadata.title).slice(0, 140);
        syncActiveTabFromState();
        persistPageTabs();
        renderPageTabs();
      }
      setCompatBanner(info, target);
    }).catch(function () {
      if (seq !== state.compatSeq) return;
      hideCompatBanner();
    });
  }
  function renderInspectBox(data) {
    var box = $('inspectBox');
    var out = $('inspectOutput');
    if (!box || !out) return;
    var lines = [];
    lines.push('Final URL: ' + (data.finalUrl || data.requestedUrl || ''));
    lines.push('Kind: ' + data.kind + ' · HTTP ' + data.status + ' · ' + (data.mime || '') + ' · ' + (data.sizeBytes == null ? '?' : data.sizeBytes) + ' B · ' + (data.timing && data.timing.totalMs != null ? data.timing.totalMs : data.__clientMs || 0) + ' ms' + (data.cached ? ' (cached)' : ''));
    if (data.dns) {
      var addressCount = Array.isArray(data.dns.addresses) ? data.dns.addresses.length : 0;
      lines.push('DNS: ' + (data.dns.host || '') + ' → validated (' + addressCount + ' record' + (addressCount === 1 ? '' : 's') + ')');
    }
    if (data.compatibility) {
      lines.push('Compatibility: ' + data.compatibility.primary + ' · ' + data.compatibility.status);
      if (data.compatibility.categories && data.compatibility.categories.length) lines.push('Categories: ' + data.compatibility.categories.join(', '));
      (data.compatibility.limitations || []).forEach(function (line) { lines.push('Limitation: ' + line); });
    }
    if (data.metadata) {
      if (data.metadata.title) lines.push('Title: ' + data.metadata.title);
      if (data.metadata.description) lines.push('Description: ' + data.metadata.description);
      if (data.metadata.canonical) lines.push('Canonical: ' + data.metadata.canonical);
      if (data.metadata.manifest) lines.push('Manifest: ' + data.metadata.manifest);
    }
    if (data.resources) {
      var r = data.resources;
      lines.push('Resources: ' + (r.links || []).length + ' links, ' + (r.images || []).length + ' images, ' + (r.scripts || []).length + ' scripts, ' + (r.stylesheets || []).length + ' stylesheets, ' + (r.forms || []).length + ' forms, ' + (r.media || []).length + ' media, ' + (r.iframes || []).length + ' iframes, ' + (r.jsonEndpoints || []).length + ' API endpoints');
      (r.links || []).slice(0, 12).forEach(function (l) { lines.push('Link: ' + l.url + (l.text ? ' — ' + l.text : '')); });
      (r.images || []).slice(0, 8).forEach(function (img) { lines.push('Image: ' + img.url + (img.alt ? ' — ' + img.alt : '')); });
      (r.jsonEndpoints || []).slice(0, 8).forEach(function (endpoint) { lines.push('API: ' + endpoint); });
    }
    if (data.pagination) {
      lines.push('Pagination: next=' + (data.pagination.next || 'none') + ' · prev=' + (data.pagination.prev || 'none') + ' · pages=' + ((data.pagination.pages || []).length));
    }
    if (data.analysis) {
      var a = data.analysis;
      lines.push('Analysis: scripts=' + a.scriptCount + ' (modules ' + a.moduleScripts + '), stylesheets=' + a.stylesheetCount + ', images=' + a.imageCount + ', links=' + a.linkCount + ', forms=' + a.formCount + ', WebGL=' + a.hasWebGL + ', WebSocket=' + a.hasWebSocket + ', WebRTC=' + a.hasWebRTC + ', serviceWorker=' + a.hasServiceWorker);
    }
    if (data.json) lines.push('JSON: ' + data.json.type + ' · keys=' + (data.json.keys || []).join(', '));
    out.textContent = redactDiagnosticText(lines.join('\n'));
    box.classList.remove('hidden');
  }
  function inspectCurrentPage() {
    var current = currentUrl();
    if (!current) { showToast('Open a page first.'); return; }
    if (isObviouslyPrivate(current)) { showToast('Private or local targets cannot be inspected.'); return; }
    $('diagStatus').textContent = 'Inspecting ' + current + '…';
    fetchInspection(current, true).then(function (data) {
      state.lastInspect = data;
      renderInspectBox(data);
      $('diagStatus').textContent = 'Inspection complete: ' + (data.compatibility ? data.compatibility.primary + ' (' + data.compatibility.status + ')' : data.kind) + ' · HTTP ' + data.status + ' · ' + ((data.timing && data.timing.totalMs) || data.__clientMs || 0) + ' ms.';
      showToast('Page inspected');
    }).catch(function (err) {
      var box = $('inspectBox');
      var out = $('inspectOutput');
      if (box) box.classList.remove('hidden');
      if (out) out.textContent = redactDiagnosticText('Inspection failed: ' + (err && err.message ? err.message : 'unknown error'));
      $('diagStatus').textContent = 'Inspection failed for ' + current + '.';
      showToast('Inspection failed');
    });
  }

  /* ---------- Diagnostics ---------- */
  function normalizeDiagTargets() {
    var targets = CFG.diagnosticsTargets;
    if (!Array.isArray(targets)) return [];
    return targets.filter(function (t) { return t && typeof t.url === 'string' && /^https?:\/\//i.test(t.url); });
  }

  function fetchDiagnostic(test) {
    var route = resolvedProxyBase(test.url);
    if (!route.base) {
      return Promise.resolve({
        component: 'target:' + test.id,
        retestable: true,
        test: test.label + ' ✗',
        requested: test.url,
        resolved: '',
        status: 'route unavailable',
        ms: 0,
        mime: '',
        size: '',
        cache: '',
        redirects: '',
        error: state.warp.enabled && state.warp.mode === 'warp'
          ? 'WARP gateway unavailable: ' + (state.warp.lastError || 'not confirmed as connected') + '. Normal proxy fallback was not used in WARP-only mode.'
          : 'No proxy route is available for this request.',
        ok: false,
        tone: state.warp.enabled && state.warp.mode === 'warp' ? 'fail' : 'note',
        group: state.warp.enabled && state.warp.mode === 'warp' ? 'warp' : 'network',
        proof: 'inferred',
        fix: state.warp.enabled && state.warp.mode === 'warp' ? 'Check WARP gateway availability in Settings or return to Normal proxy.' : 'No proxy route is available. Check the backend URL in Settings.'
      });
    }
    var started = performance.now();
    var init = { cache: 'no-store', mode: 'cors', credentials: 'omit' };
    if (test.range) init.headers = { Range: test.range };
    return fetch(buildProxyUrl(route.base, test.url), init).then(function (res) {
      var headers = res.headers;
      return res.arrayBuffer().then(function (buf) {
        var row = rowFromHeaders(test.url, res, Math.round(performance.now() - started), { label: test.label, group: 'network', proof: 'live' });
        row.size = buf.byteLength + ' B';
        var ct = (headers.get('content-type') || '').toLowerCase();
        var code = headers.get('x-proxy-error-code') || '';
        var expect = String(test.expect || '').toLowerCase();
        var pass = res.ok && !code;
        if (test.range) pass = pass && res.status === 206;
        if (expect && expect !== '206' && expect !== 'not forwarded' && expect !== 'session jar') pass = pass && ct.indexOf(expect) !== -1;
        row.component = 'target:' + test.id;
        row.retestable = true;
        if (expect === 'session jar') {
          var loginOn = Boolean(state.health && state.health.features && state.health.features.loginSessions);
          row.test = test.label + ' ' + (pass ? '✓' : '✗') + (loginOn ? ' Supported' : ' (Unsupported — login sessions disabled)');
          row.status = 'proxy ' + res.status + (headers.get('x-upstream-status') ? ' · upstream ' + headers.get('x-upstream-status') : '') + ' · ' + (loginOn ? 'Supported — host-isolated encrypted session jar' : 'Unsupported — WEB_PROXY_SESSION_SECRET not configured');
          row.ok = pass && loginOn;
          row.tone = row.ok ? 'ok' : (pass ? 'note' : 'fail');
          row.proof = 'live';
          row.fix = loginOn ? 'Cookie jar is enabled. Set-Cookie is stored per host inside the encrypted session cookie; use Clear website logins to drop it.' : 'Set WEB_PROXY_SESSION_SECRET (16+ characters) on the backend to enable login sessions.';
          if (!pass && !row.error) row.error = 'The cookie session jar probe request failed.';
        } else if (expect === 'not forwarded') {
          row.test = test.label + ' ✓';
          row.ok = pass;
        } else {
          row.test = test.label + (pass ? ' ✓' : ' ✗');
          if (!pass && !row.error) row.error = expect && expect !== '206' ? 'Unexpected content type (expected ' + test.expect + ')' : 'Request failed or returned an unexpected status';
          row.ok = pass;
          if (!pass) row.fix = 'Check the exact error code above. Retry once. If the browser could not reach the backend, use the School allowlist report.';
        }
        return row;
      });
    }).catch(function (err) {
      var meta = browserReachFailureMeta();
      return {
        component: 'target:' + test.id,
        retestable: true,
        test: test.label + ' ✗',
        requested: test.url,
        resolved: '',
        status: 'network error',
        ms: Math.round(performance.now() - started),
        mime: '',
        size: '',
        cache: '',
        redirects: '',
        error: 'Proxy request failed: ' + (err && err.message ? err.message : 'unknown error') + ' — Likely cause: ' + meta.cause,
        ok: false,
        tone: 'fail',
        group: 'network',
        proof: 'inferred',
        fix: meta.fix
      };
    });
  }

  function webglRow() {
    var row = { component: 'component:webgl', retestable: true, test: 'WebGL (browser)', requested: 'local canvas', resolved: 'this browser', status: '', ms: 0, mime: '', size: '', cache: '', redirects: '', error: '', ok: false, group: 'browser', proof: 'capability', fix: 'If WebGL is unavailable, enable hardware acceleration or use a browser/device with WebGL. School policy can disable WebGL.' };
    try {
      var canvas = document.createElement('canvas');
      var gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (gl) {
        var info = gl.getExtension('WEBGL_debug_renderer_info');
        var renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        row.test = 'WebGL (browser) ✓';
        row.resolved = String(renderer || 'WebGL context');
        row.status = 'available';
        row.ok = true;
      } else {
        row.test = 'WebGL (browser) ✗';
        row.status = 'unavailable';
        row.error = 'This browser did not create a WebGL context. Games that need WebGL may not run.';
      }
    } catch (e) {
      row.test = 'WebGL (browser) ✗';
      row.status = 'error';
      row.error = 'WebGL check failed: ' + e.message;
    }
    return row;
  }

  function webrtcRow() {
    var ice = state.health && state.health.ice ? state.health.ice : null;
    var iceText = ice ? ('STUN ' + (ice.stunConfigured ? 'configured' : 'missing') + ' · TURN UDP relay ' + (ice.turnConfigured ? 'supported' : 'unsupported')) : 'ICE config not reported';
    var row = { component: 'component:webrtc', retestable: false, tone: 'note', test: 'WebRTC (browser)', requested: 'local RTCPeerConnection offer', resolved: 'this browser · ' + iceText, status: '', ms: 0, mime: '', size: '', cache: '', redirects: '', error: '', ok: false, group: 'browser', proof: 'capability', fix: 'WebRTC media stays in the browser. Configure WEB_PROXY_STUN_URLS for STUN and WEB_PROXY_TURN_URLS + WEB_PROXY_TURN_SECRET with coturn for UDP relay.' };
    return new Promise(function (resolve) {
      if (typeof RTCPeerConnection === 'undefined') {
        row.test = 'WebRTC (browser) ✗ Unsupported';
        row.status = 'Unsupported — browser has no RTCPeerConnection';
        row.error = 'RTCPeerConnection is not available in this browser.';
        resolve(row);
        return;
      }
      var pc;
      try {
        pc = new RTCPeerConnection({ iceServers: [] });
        pc.createDataChannel('cm-proxy-diag');
        var done = false;
        var finish = function (ok, msg) {
          if (done) return; done = true;
          try { pc.close(); } catch (e) {}
          row.test = 'WebRTC (browser) ' + (ok ? '✓ Supported' : '✗ Failed');
          row.status = ok ? ('Supported — peer connection offer created · ' + iceText) : 'Failed — ' + (msg || 'offer failed');
          row.error = ok ? '' : (msg || 'WebRTC offer failed.');
          row.ok = ok;
          row.tone = ok ? 'ok' : 'fail';
          resolve(row);
        };
        pc.createOffer().then(function () { finish(true); }, function (e) { finish(false, 'Offer failed: ' + e.message); });
        setTimeout(function () { finish(false, 'Offer timed out.'); }, 4000);
      } catch (e) {
        row.test = 'WebRTC (browser) ✗ Failed';
        row.status = 'Failed — ' + e.message;
        row.error = 'WebRTC check failed: ' + e.message;
        row.tone = 'fail';
        resolve(row);
      }
    });
  }

  function webRtcIceDiagRow() {
    var ice = state.health && state.health.ice ? state.health.ice : null;
    var stun = Boolean(ice && ice.stunConfigured);
    var turn = Boolean(ice && ice.turnConfigured && ice.udpRelay);
    var ok = stun;
    var status = !ice ? 'Unsupported — backend did not report ICE configuration'
      : (turn ? 'Supported — STUN + TURN UDP relay configured' : (stun ? 'Supported (STUN only) · TURN UDP relay Unsupported' : 'Unsupported — no STUN/TURN configured'));
    return {
      component: 'component:webrtc-ice', retestable: false, tone: ok ? (turn ? 'ok' : 'note') : 'fail',
      test: 'WebRTC ICE/TURN ' + (turn ? '✓ Supported' : (stun ? '✓ Partial' : '✗ Unsupported')),
      requested: 'GET /api/rtc/ice + backend health', resolved: turn ? 'STUN + TURN UDP relay (coturn)' : (stun ? 'STUN only (UDP relay unsupported)' : 'no ICE servers'),
      status: status, ms: 0, mime: '', size: '', cache: '', redirects: '',
      error: turn ? '' : (ice && ice.error ? ice.error : (stun ? 'TURN is not configured. Direct peer connections can work, but relayed UDP media (symmetric NAT, restrictive networks) is unsupported until coturn and TURN credentials are set.' : 'Set WEB_PROXY_STUN_URLS on the backend.')),
      ok: ok, group: 'browser', proof: 'inferred',
      fix: turn ? 'No action needed for this check.' : 'Run coturn with the REST shared secret, then set WEB_PROXY_TURN_URLS and WEB_PROXY_TURN_SECRET on the backend/gateway.'
    };
  }

  function cookieSessionDiagRow() {
    var login = state.health && state.health.login ? state.health.login : null;
    var on = Boolean(login && login.enabled);
    return {
      component: 'component:login-sessions', retestable: false, tone: on ? 'ok' : 'fail',
      test: 'Login sessions / upstream cookies ' + (on ? '✓ Supported' : '✗ Unsupported'),
      requested: 'encrypted host-isolated session jar', resolved: on ? 'backend ' + (state.health && state.health.service ? state.health.service : 'proxy') : 'this browser',
      status: on ? ('Supported — AES-256-GCM host-isolated jar · cookie ' + (login.cookieName || 'cm_proxy_session') + ' · TTL ' + (login.ttlSeconds || '?') + ' s · jar limit ' + ((login && login.maxCookieBytes) || '?') + ' bytes') : 'Unsupported — ' + ((login && login.reason) || 'login session secret not configured'),
      ms: 0, mime: '', size: '', cache: '', redirects: '',
      error: on ? '' : ((login && login.reason) || 'Set WEB_PROXY_SESSION_SECRET (16+ characters) on the backend to enable secure login sessions.'),
      ok: on, group: 'proxy', proof: 'inferred',
      fix: on ? 'No action needed for this check. Use Clear website logins to drop stored upstream cookies.' : 'Set WEB_PROXY_SESSION_SECRET on the Netlify backend / gateway host and redeploy or restart.'
    };
  }

  function drmEmeDiagRow() {
    var hasApi = Boolean(navigator.requestMediaKeySystemAccess && window.MediaKeys);
    var healthDrm = state.health && state.health.drm ? state.health.drm : null;
    return new Promise(function (resolve) {
      var row = { component: 'component:drm-eme', retestable: false, tone: 'note', test: 'DRM / EME passthrough', requested: 'navigator.requestMediaKeySystemAccess', resolved: 'this browser', status: '', ms: 0, mime: '', size: '', cache: '', redirects: '', error: '', ok: false, group: 'browser', proof: 'capability', fix: 'DRM is never decrypted or bypassed. Protected playback needs a browser/device with a supported CDM and the site licence server; use Open original if the CDM is missing.' };
      if (!hasApi) {
        row.test = 'DRM / EME passthrough ✗ Unsupported';
        row.status = 'Unsupported — Encrypted Media Extensions API is missing in this browser';
        row.error = 'navigator.requestMediaKeySystemAccess is not available.';
        resolve(row); return;
      }
      var keys = [{ id: 'clearkey', label: 'ClearKey', config: [{ initDataTypes: ['keyids', 'webm'], videoCapabilities: [{ contentType: 'video/webm; codecs="vp9"' }] }] }, { id: 'widevine', label: 'Widevine', config: [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }] }, { id: 'playready', label: 'PlayReady', config: [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }] }];
      var results = {};
      Promise.all(keys.map(function (k) {
        return Promise.resolve().then(function () { return navigator.requestMediaKeySystemAccess(k.id, k.config); }).then(function () { results[k.id] = true; }, function () { results[k.id] = false; });
      })).then(function () {
        var any = keys.some(function (k) { return results[k.id]; });
        var detail = keys.map(function (k) { return k.label + ' ' + (results[k.id] ? 'Supported' : 'Unsupported'); }).join(' · ');
        row.test = 'DRM / EME passthrough ' + (any ? '✓ Supported' : '✗ Unsupported');
        row.status = (any ? 'Supported — EME API available (passthrough only) · ' : 'Unsupported — no supported CDM · ') + detail + (healthDrm && healthDrm.emePassthrough ? ' · proxy passthrough enabled' : '');
        row.error = any ? '' : 'No CDM is available in this browser, so protected playback will not work here.';
        row.ok = any;
        row.tone = any ? 'ok' : 'fail';
        resolve(row);
      });
    });
  }

  function warpDiagRow() {
    if (!warpConfigured()) {
      return Promise.resolve({
        component: 'component:warp',
        retestable: false,
        test: 'WARP gateway · Unsupported (not configured)',
        requested: 'WARP integration disabled or gateway URL missing',
        resolved: 'Normal proxy active · integration state: ' + warpIntegrationState().label,
        status: 'Unsupported — WARP gateway not configured; normal proxy is the fallback',
        ms: 0,
        mime: '',
        size: '',
        cache: '',
        redirects: '',
        error: state.warp.enabled ? 'Enter a valid HTTPS WARP gateway URL in Settings.' : 'WARP integration is disabled; normal proxy routing is active. Configure it in Settings → Cloudflare WARP gateway.',
        ok: false,
        tone: 'note',
        group: 'warp',
        proof: 'live',
        fix: 'Optional: configure a separate long-running WARP gateway. Normal proxy routing works without WARP.'
      });
    }
    return checkWarpConnection(true, true).then(function () {
      var w = state.warp;
      var warp = w.warp || {};
      var routingOk = Boolean(warp.checks && warp.checks.routing && warp.checks.routing.ok === true);
      var ok = Boolean(w.gatewayOk && warp.connected === true && warp.confirmed === true && routingOk && warpRouteUsable());
      var verified = [warp.warpState ? 'warp=' + warp.warpState : '', warp.colo ? 'colo ' + warp.colo : '', warp.egressIp ? 'egress ' + warp.egressIp : '', routingOk ? 'external IP routing confirmed' : ''].filter(Boolean).join(' · ');
      var routeNote = w.mode === 'normal' ? 'normal proxy (WARP configured)' : w.mode === 'auto' ? 'automatic route' : 'WARP gateway route';
      var controlNote = w.status && w.status.control ? ('control ' + (w.status.control.supported ? (w.status.control.connected ? 'Connected' : 'Disconnected') : 'Unsupported')) : '';
      return {
        component: 'component:warp',
        retestable: true,
        test: 'WARP gateway · ' + (ok ? 'Connected' : 'Failed'),
        requested: gatewayUrlFor('/api/warp/status'),
        resolved: (ok ? ('WARP Connected' + (verified ? ' · ' + verified : '') + ' · ' + routeNote) : (w.gatewayOk ? (warp.available ? 'WARP proxy reachable, not confirmed' : 'WARP gateway online, WARP unavailable') : 'WARP gateway unreachable')) + ' · integration state: ' + warpIntegrationState().label + (controlNote ? ' · ' + controlNote : ''),
        status: ok ? 'Connected — gateway online · WARP connected (confirmed)' : (w.gatewayOk ? 'Failed — gateway online · WARP not confirmed' : 'Failed — gateway unreachable'),
        ms: w.clientLatencyMs == null ? 0 : w.clientLatencyMs,
        mime: 'application/json',
        size: '',
        cache: 'BYPASS',
        redirects: '',
        error: ok ? '' : (w.lastError || (warp.confirmed ? 'Page route session is not ready.' : 'The gateway did not confirm WARP as connected.')),
        ok: ok,
        tone: ok ? 'ok' : 'fail',
        group: 'warp',
        proof: 'live',
        fix: ok ? 'No action needed for this check.' : 'Check the gateway URL, health endpoint and optional access token. Return to Normal proxy if WARP is not configured.'
      };
    });
  }

  function backendDiagRow() {
    var started = performance.now();
    var ep = endpoint();
    var healthUrl = ep + (ep.includes('?') ? '&' : '?') + 'health=1';
    return fetch(healthUrl, { cache: 'no-store', mode: 'cors' }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = JSON.parse(text); } catch (e) { data = null; }
        var ok = res.ok && data && data.ok === true;
        var ms = Math.round(performance.now() - started);
        return {
          component: 'component:backend',
          retestable: true,
          tone: ok ? 'ok' : 'fail',
          test: 'Backend health ' + (ok ? '✓' : '✗'),
          requested: healthUrl,
          resolved: ok ? ((data.service || 'Proxy backend') + ' v' + (data.version || '?')) : (res.status ? 'HTTP ' + res.status : ''),
          status: 'HTTP ' + res.status,
          ms: ms,
          mime: res.headers.get('content-type') || '',
          size: text.length + ' B',
          cache: 'BYPASS',
          redirects: '',
          error: ok ? '' : ((data && data.error) || 'Backend health endpoint did not return ok:true.'),
          ok: ok,
          group: 'backend',
          proof: 'live',
          fix: ok ? 'No action needed for this check.' : 'Check the backend URL in Settings. On a managed iPad, ask the administrator to allow the backend host. Run the School allowlist report.'
        };
      });
    }).catch(function (err) {
      return {
        component: 'component:backend',
        retestable: true,
        tone: 'fail',
        test: 'Backend health ✗',
        requested: healthUrl,
        resolved: '',
        status: 'network error',
        ms: Math.round(performance.now() - started),
        mime: '',
        size: '',
        cache: '',
        redirects: '',
        error: 'Backend health request failed: ' + (err && err.message ? err.message : 'network error') + ' — Likely cause: ' + browserReachFailureMeta().cause,
        ok: false,
        group: 'backend',
        proof: 'inferred',
        fix: browserReachFailureMeta().fix
      };
    });
  }

  function dnsDiagRow() {
    var target = 'https://example.com/';
    var route = resolvedProxyBase(target);
    var base = '';
    if (route.base) base = (state.activeProxyBase && state.activeRoute === route.mode) ? state.activeProxyBase : route.base;
    if (!base) {
      return Promise.resolve({
        component: 'component:dns', retestable: true, tone: state.warp.enabled && state.warp.mode === 'warp' ? 'fail' : 'note',
        test: 'DNS resolution ✗', requested: target, resolved: '', status: 'route unavailable', ms: 0,
        mime: '', size: '', cache: '', redirects: '',
        error: 'No proxy route is available for the DNS inspection request.', ok: false, group: 'network', proof: 'inferred', fix: 'Check the backend URL or WARP routing mode in Settings.'
      });
    }
    var url = buildProxyUrl(base, target) + '&inspect=1&dnsprobe=' + Date.now();
    var started = performance.now();
    return fetch(url, { cache: 'no-store', mode: 'cors', credentials: 'omit', headers: { Accept: 'application/json' } })
      .then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try { data = JSON.parse(text); } catch (e) { data = null; }
          var addresses = data && data.dns && Array.isArray(data.dns.addresses) ? data.dns.addresses : [];
          var host = data && data.dns && data.dns.host ? data.dns.host : 'example.com';
          var ok = res.ok && data && data.ok !== false && addresses.length > 0;
          var ms = data && data.timing && data.timing.totalMs != null ? data.timing.totalMs : Math.round(performance.now() - started);
          return {
            component: 'component:dns', retestable: true, tone: ok ? 'ok' : 'fail',
            test: 'DNS resolution & validation ' + (ok ? '✓' : '✗'),
            requested: target + ' (inspection)',
            resolved: host + ' → validated (' + addresses.length + ' record' + (addresses.length === 1 ? '' : 's') + ')',
            status: data && data.status ? 'inspected HTTP ' + data.status + ' · every DNS record validated and pinned before connect' : 'HTTP ' + res.status,
            ms: ms, mime: data && data.mime ? data.mime : '', size: data && data.sizeBytes != null ? data.sizeBytes + ' B' : '',
            cache: res.headers.get('x-inspect-cache') || '',
            redirects: data && data.redirects ? String(data.redirects.length) : '',
            error: ok ? '' : ((data && data.error) || 'Inspection returned no resolved addresses.'),
            ok: ok,
            group: 'network',
            proof: 'live',
            fix: ok ? 'No action needed for this check.' : 'Ask the network administrator to allow the destination and backend. Retry with a different public host if needed.'
          };
        });
      })
      .catch(function (err) {
        return {
          component: 'component:dns', retestable: true, tone: 'fail',
          test: 'DNS resolution & validation ✗', requested: target + ' (inspection)', resolved: '', status: 'network error',
          ms: Math.round(performance.now() - started), mime: '', size: '', cache: '', redirects: '',
          error: 'DNS inspection request failed: ' + (err && err.message ? err.message : 'network error') + ' — Likely cause: ' + browserReachFailureMeta().cause, ok: false, tone: 'fail', group: 'network', proof: 'inferred', fix: browserReachFailureMeta().fix
        };
      });
  }

  function cacheDiagRow() {
    var target = 'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css?cm-cache-probe=1';
    var route = resolvedProxyBase(target);
    var base = '';
    if (route.base) base = (state.activeProxyBase && state.activeRoute === route.mode) ? state.activeProxyBase : route.base;
    if (!base) {
      return Promise.resolve({
        component: 'component:cache', retestable: true, tone: state.warp.enabled && state.warp.mode === 'warp' ? 'fail' : 'note',
        test: 'Cache reuse ✗', requested: target, resolved: '', status: 'route unavailable', ms: 0,
        mime: '', size: '', cache: '', redirects: '',
        error: 'No proxy route is available for the cache check.', ok: false, group: 'backend', proof: 'inferred', fix: 'Check the backend URL or WARP routing mode in Settings.'
      });
    }
    var url = buildProxyUrl(base, target);
    var started = performance.now();
    function once() {
      return fetch(url, { cache: 'no-store', mode: 'cors', credentials: 'omit' });
    }
    return once().then(function (res1) {
      return res1.arrayBuffer().then(function () {
        var c1 = res1.headers.get('x-proxy-cache') || 'BYPASS';
        return once().then(function (res2) {
          return res2.arrayBuffer().then(function (buf) {
            var c2 = res2.headers.get('x-proxy-cache') || 'BYPASS';
            var code = res2.headers.get('x-proxy-error-code') || '';
            var ok = res1.ok && res2.ok && !code && c2 === 'HIT';
            var host = 'cdn.jsdelivr.net';
            return {
              component: 'component:cache', retestable: true, tone: ok ? 'ok' : 'fail',
              test: 'Cache reuse ' + (ok ? '✓' : '✗'),
              requested: target,
              resolved: host,
              status: 'first ' + c1 + ' → second ' + c2,
              ms: Math.round(performance.now() - started),
              mime: res2.headers.get('content-type') || '', size: buf.byteLength + ' B',
              cache: c1 + ' → ' + c2, redirects: res2.headers.get('x-proxy-redirects') || '',
              error: ok ? '' : ('The second identical request did not return a cache HIT (got ' + c2 + '). The upstream may forbid caching or this route may not cache responses. First request was ' + c1 + '.'),
              ok: ok,
              group: 'proxy',
              proof: 'live',
              fix: ok ? 'No action needed for this check.' : 'The upstream may forbid caching. On Netlify, cache is per warm function instance; retry on the same instance.'
            };
          });
        });
      });
    }).catch(function (err) {
      return {
        component: 'component:cache', retestable: true, tone: 'fail',
        test: 'Cache reuse ✗', requested: target, resolved: '', status: 'network error',
        ms: Math.round(performance.now() - started), mime: '', size: '', cache: '', redirects: '',
        error: 'Cache check failed: ' + (err && err.message ? err.message : 'network error') + ' — Likely cause: ' + browserReachFailureMeta().cause, ok: false, tone: 'fail', group: 'proxy', proof: 'inferred', fix: browserReachFailureMeta().fix
      };
    });
  }

  function websocketDiagRow() {
    var available = typeof WebSocket === 'function';
    var realtime = state.health && state.health.realtime ? state.health.realtime : null;
    var relay = Boolean(realtime && realtime.gatewayConfigured && realtime.endpoint);
    var ok = available && relay;
    var status;
    if (!available) status = 'Unsupported — browser has no WebSocket API';
    else if (relay) status = 'Supported — WebSocket relay configured (' + realtime.endpoint + ')';
    else status = 'Unsupported — no long-running WebSocket relay is configured';
    return {
      component: 'component:websocket', retestable: false, tone: ok ? 'ok' : 'fail',
      test: 'WebSocket relay ' + (ok ? '✓ Supported' : '✗ Unsupported'),
      requested: 'browser WebSocket API + gateway relay', resolved: relay ? realtime.endpoint : (available ? 'this browser (relay missing)' : 'this browser'),
      status: status,
      ms: 0, mime: '', size: '', cache: '', redirects: '',
      error: ok ? '' : (!available ? 'WebSocket is not available in this browser.' : 'Set WEB_PROXY_WS_GATEWAY_URL to the wss:// relay endpoint, or use proxy-server.mjs / warp-gateway.mjs. Netlify Functions cannot accept WebSocket upgrades.'),
      ok: ok,
      group: 'browser',
      proof: ok ? 'inferred' : 'unsupported',
      fix: ok ? 'No action needed for this check. Real socket traffic is covered by the WebSocket relay automated tests.' : 'Use the local proxy server or deploy warp-gateway.mjs and point WEB_PROXY_WS_GATEWAY_URL at its /api/web/ws endpoint.'
    };
  }

  function appShellDiagRow() {
    var shell = $('appShell'); var address = $('addressInput'); var frame = $('frame');
    var scripts = document.scripts ? document.scripts.length : 0;
    var styles = document.styleSheets ? document.styleSheets.length : 0;
    var ready = document.readyState === 'interactive' || document.readyState === 'complete';
    var ok = Boolean(shell && address && frame && ready && scripts > 0 && styles > 0);
    return {
      component: 'component:app-shell', retestable: true, test: 'Application shell ' + (ok ? '✓' : '✗'),
      requested: location.pathname + location.search, resolved: 'this page',
      status: 'DOM ' + document.readyState + ' · ' + scripts + ' scripts · ' + styles + ' stylesheets',
      ms: 0, mime: 'text/html', size: '', cache: '', redirects: '',
      error: ok ? '' : 'The application shell, controls, stylesheets or scripts did not finish loading.',
      ok: ok, group: 'application', proof: 'live',
      fix: ok ? 'No action needed for this check.' : 'Reload the page. If scripts are blocked by the network or browser policy, ask the administrator to allow this site.'
    };
  }
  function storageDiagRow() {
    var st = storageState();
    var ok = Boolean(st.local && st.session);
    return {
      component: 'component:storage', retestable: true, test: 'Browser storage ' + (ok ? '✓' : '✗'),
      requested: 'localStorage + sessionStorage write/read test', resolved: 'this browser',
      status: 'localStorage ' + (st.local ? 'works' : 'blocked') + ' · sessionStorage ' + (st.session ? 'works' : 'blocked') + ' · IndexedDB ' + (st.indexedDB ? 'present' : 'unavailable'),
      ms: 0, mime: '', size: '', cache: '', redirects: '',
      error: ok ? '' : st.note,
      ok: ok, tone: ok ? 'ok' : 'fail', group: 'storage', proof: 'live',
      fix: ok ? 'No action needed for this check.' : 'Allow site data or leave private browsing. On a managed iPad, ask the administrator to permit browser storage for this site.'
    };
  }
  function navigationDiagRow() {
    var historyOk = false; var storeOk = false;
    try { history.replaceState(history.state, '', location.href); historyOk = true; } catch (e) { historyOk = false; }
    try { var k = '__cm_nav_test__'; sessionStorage.setItem(k, '1'); storeOk = sessionStorage.getItem(k) === '1'; sessionStorage.removeItem(k); } catch (e) { storeOk = false; }
    var ok = historyOk && storeOk;
    return {
      component: 'component:navigation', retestable: true, test: 'Navigation state ' + (ok ? '✓' : '✗'),
      requested: 'history.replaceState + sessionStorage', resolved: 'this browser tab',
      status: 'history ' + (historyOk ? 'works' : 'blocked') + ' · session restore storage ' + (storeOk ? 'works' : 'blocked'),
      ms: 0, mime: '', size: '', cache: '', redirects: '',
      error: ok ? '' : 'Browser history or session storage is restricted, so Back/Forward state or tab restore may not work.',
      ok: ok, tone: ok ? 'ok' : 'fail', group: 'application', proof: 'live',
      fix: ok ? 'No action needed for this check.' : 'Use a normal (non-private) browser tab and allow site storage. Managed iPad policies can restrict history or storage.'
    };
  }
  function navigationCompatDiagRow() {
    var target = currentUrl();
    var report = state.lastRenderReport && !state.lastRenderReport.lab ? state.lastRenderReport : null;
    var errors = state.frameErrors.filter(function (e) { return !e.lab; });
    var matched = Boolean(target && report && report.url && (report.url === target || report.url.split('#')[0] === String(target).split('#')[0]));
    var status = !target ? 'No proxied page open' : matched ? ('Rendered via proxy shim · ' + report.scripts + ' scripts · ' + report.images + ' images · ' + errors.length + ' page errors') : 'No render report yet · embedding or a direct script navigation may be blocked';
    return {
      component: 'component:navigation-compat', retestable: true,
      test: 'Navigation & embed fallback ' + (target ? (matched ? '✓' : '…') : '—'),
      requested: target || 'no page', resolved: matched ? (report.url || '') : 'browser sandbox',
      status: status, ms: 0, mime: '', size: '', cache: '', redirects: '',
      error: target && !matched ? 'No proxy render message was received. The page may still be loading, or the site blocked embedding or navigated directly to its original origin.' : '',
      ok: matched || !target, tone: matched ? (errors.length ? 'warn' : 'ok') : 'note', group: 'browser', proof: 'live',
      fix: matched ? (errors.length ? 'Review page script errors in Diagnostics; many are upstream script or sandbox issues.' : 'No action needed. Direct location.href assignments by site scripts remain a sandbox limitation; use Open original if a link fails.') : 'If the page is blank or refused to connect, click Open original. Confirm the backend is Web Proxy 13.6 and the compatibility shim is reachable.'
    };
  }
  function suggestDiagRow() {
    var ep = endpoint();
    var suggestUrl = ep + (ep.indexOf('?') === -1 ? '?' : '&') + 'suggest=1&q=code%20maths';
    var started = performance.now();
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (controller) controller.abort(); }, 8000);
    return fetch(suggestUrl, { cache: 'no-store', mode: 'cors', credentials: 'omit', signal: controller ? controller.signal : undefined })
      .then(function (res) {
        return res.text().then(function (text) {
          clearTimeout(timer);
          var data = null; try { data = JSON.parse(text); } catch (e) {}
          var ok = res.ok && data && data.ok === true && Array.isArray(data.suggestions);
          var code = data && data.code || (res.ok ? '' : 'HTTP_' + res.status);
          var meta = ok ? null : proxyFailureMeta(code, '', res.status, false);
          return {
            component: 'component:suggest', retestable: true, test: 'Search suggestions ' + (ok ? '✓' : '✗'),
            requested: suggestUrl, resolved: (state.health && state.health.service) || 'proxy backend',
            status: 'HTTP ' + res.status + (data && Array.isArray(data.suggestions) ? ' · ' + data.suggestions.length + ' suggestions' : ''),
            ms: Math.round(performance.now() - started), mime: res.headers.get('content-type') || '', size: text.length + ' B',
            cache: res.headers.get('x-proxy-cache') || '', redirects: '',
            error: ok ? '' : ((data && data.error) || 'Suggestion endpoint failed.') + (meta && meta.cause ? ' — Likely cause: ' + meta.cause : ''),
            ok: ok, tone: ok ? 'ok' : 'fail', group: 'backend', proof: 'live',
            fix: ok ? 'No action needed for this check.' : 'Check the backend health row. DuckDuckGo autocomplete may be blocked or temporarily unavailable; search still works without suggestions.'
          };
        });
      })
      .catch(function (err) {
        clearTimeout(timer);
        var aborted = err && err.name === 'AbortError';
        var meta = aborted ? { cause: 'The suggestion endpoint timed out.', fix: 'Retry or check the backend health row.' } : browserReachFailureMeta();
        return {
          component: 'component:suggest', retestable: true, test: 'Search suggestions ✗',
          requested: suggestUrl, resolved: '', status: aborted ? 'timeout' : 'network error',
          ms: Math.round(performance.now() - started), mime: '', size: '', cache: '', redirects: '',
          error: 'Suggestion request failed: ' + (err && err.message ? err.message : 'unknown error') + ' — Likely cause: ' + meta.cause,
          ok: false, tone: 'fail', group: 'backend', proof: 'inferred', fix: meta.fix
        };
      });
  }
  function indexedDbDiagRow() {
    return new Promise(function (resolve) {
      var base = { component: 'component:indexeddb', retestable: true, test: 'IndexedDB (browser)', requested: 'open/delete test database', resolved: 'this browser', ms: 0, mime: '', size: '', cache: '', redirects: '', error: '', ok: false, group: 'storage', proof: 'live', fix: 'Allow site data, leave private browsing, or use a browser that supports IndexedDB. Some managed iPad policies disable it.' };
      var done = false;
      var finish = function (ok, status, error) {
        if (done) return; done = true; clearTimeout(timer);
        base.test = 'IndexedDB (browser) ' + (ok ? '✓' : '✗'); base.ok = ok; base.status = status; base.error = error || ''; base.tone = ok ? 'ok' : 'fail';
        if (ok) base.fix = 'No action needed for this check.';
        resolve(base);
      };
      var timer = setTimeout(function () { finish(false, 'timed out', 'IndexedDB did not open within 3 seconds.'); }, 3000);
      if (!storageState().indexedDB) { finish(false, 'unavailable', 'IndexedDB is not available in this browser context.'); return; }
      var name = 'cm_proxy_diag_' + Date.now();
      var req;
      try { req = indexedDB.open(name, 1); } catch (e) { finish(false, 'error', 'IndexedDB open failed: ' + e.message); return; }
      req.onupgradeneeded = function () { try { req.result.createObjectStore('probe', { keyPath: 'id' }); } catch (e) {} };
      req.onerror = function () { finish(false, 'open failed', 'IndexedDB open failed: ' + (req.error && req.error.message ? req.error.message : 'unknown error')); };
      req.onblocked = function () { finish(false, 'blocked', 'IndexedDB open was blocked by the browser.'); };
      req.onsuccess = function () {
        var db = req.result;
        try { db.close(); } catch (e) {}
        try { indexedDB.deleteDatabase(name); } catch (e) {}
        finish(true, 'open and delete succeeded', '');
      };
    });
  }
  function fullscreenDiagRow() {
    var available = Boolean(document.documentElement && (document.fullscreenEnabled && document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen));
    return {
      component: 'component:fullscreen', retestable: false, tone: 'note', test: 'Fullscreen capability' + (available ? ' (inferred)' : ' ✗'),
      requested: 'document.fullscreenEnabled + requestFullscreen', resolved: 'this browser',
      status: available ? 'API present — not entered during diagnostics' : 'unavailable', ms: 0, mime: '', size: '', cache: '', redirects: '',
      error: available ? 'Capability detected only: the diagnostics do not enter fullscreen because it requires a user gesture. This row is not counted as a pass.' : 'The Fullscreen API is not available in this browser or embedded context.',
      ok: false, group: 'browser', proof: 'capability', fix: available ? 'Use the Fullscreen button on a page; managed iPad/MDM policies can still block fullscreen.' : 'Use a browser that supports fullscreen, or open the site in a normal top-level tab.'
    };
  }
  function gamepadDiagRow() {
    var api = typeof navigator.getGamepads === 'function';
    var pads = [];
    try { pads = api ? Array.prototype.slice.call(navigator.getGamepads() || []).filter(Boolean) : []; } catch (e) { pads = []; }
    return {
      component: 'component:gamepad', retestable: false, tone: api ? 'note' : 'fail', test: 'Gamepad API' + (api ? ' (inferred)' : ' ✗'),
      requested: 'navigator.getGamepads()', resolved: 'this browser',
      status: api ? ('API present · ' + pads.length + ' controller' + (pads.length === 1 ? '' : 's') + ' detected') : 'unavailable',
      ms: 0, mime: '', size: '', cache: '', redirects: '',
      error: api ? 'Capability detected only: button and gameplay input were not tested. No game or cloud stream is started by diagnostics.' : 'The Gamepad API is not available in this browser.',
      ok: false, group: 'browser', proof: 'capability', fix: api ? 'Connect a controller and test input inside the game or official cloud gaming site.' : 'Use a browser that supports the Gamepad API, or use keyboard/touch controls.'
    };
  }
  function mediaDiagRow() {
    var mp4 = ''; var webm = ''; var hls = ''; var mse = false;
    try {
      var v = document.createElement('video');
      mp4 = v.canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"') || '';
      webm = v.canPlayType('video/webm; codecs="vp9, opus"') || '';
      hls = v.canPlayType('application/vnd.apple.mpegurl') || '';
      mse = typeof MediaSource === 'function';
    } catch (e) {}
    var ok = Boolean(mp4);
    return {
      component: 'component:media', retestable: false, tone: ok ? 'ok' : 'fail', test: 'Media playback support ' + (ok ? '✓' : '✗'),
      requested: 'video.canPlayType + MediaSource', resolved: 'this browser',
      status: 'MP4/H.264 ' + (mp4 || 'no') + ' · WebM/VP9 ' + (webm || 'no') + ' · HLS ' + (hls || 'no') + ' · MSE ' + (mse ? 'yes' : 'no'),
      ms: 0, mime: '', size: '', cache: '', redirects: '',
      error: ok ? '' : 'This browser reports no MP4/H.264 playback support.',
      ok: ok, group: 'browser', proof: 'capability', fix: ok ? 'Actual playback still depends on format, DRM, autoplay permission and network policy. Use Open original for protected video.' : 'Use a browser/device with MP4/H.264 support; protected DRM video needs the official site.'
    };
  }
  function serviceWorkerDiagRow() {
    var api = false; try { api = 'serviceWorker' in navigator && Boolean(navigator.serviceWorker); } catch (e) { api = false; }
    var secure = Boolean(window.isSecureContext);
    var appReady = api && secure;
    var info = siteOriginInfo();
    var siteReady = Boolean(info && info.enabled);
    var status;
    if (!api) status = 'Unavailable — browser has no Service Worker API';
    else if (!secure) status = 'Unavailable — first-party service workers require a secure context';
    else status = 'Supported for first-party apps (Koma Reader and HZ OS). External proxied pages still need isolated site origins.';
    return {
      component: 'component:serviceworker', retestable: false, tone: appReady ? 'ok' : 'note',
      test: 'App Service Workers ' + (appReady ? '✓ Supported' : '✗ Unsupported'),
      requested: 'secure first-party origin + navigator.serviceWorker',
      resolved: appReady ? '/games/koma/ and /games/hz-os/' : 'this browser context',
      status: status,
      ms: 0, mime: '', size: '', cache: '', redirects: '',
      error: appReady ? (siteReady ? '' : 'First-party app workers are available. External proxied websites remain restricted because the sandboxed /api/web iframe has an opaque origin and no wildcard site-origin domain is configured.') : (!api ? 'Service workers are not available in this browser.' : 'Open Code Maths over HTTPS to enable first-party service workers.'),
      ok: appReady, group: 'browser', proof: 'capability',
      fix: appReady ? (siteReady ? 'First-party and isolated site-origin service workers are configured.' : 'Koma Reader and HZ OS use their own first-party service workers. External proxy-page workers require a separate wildcard domain.') : 'Use the HTTPS Code Maths deployment in a browser that supports service workers.'
    };
  }
  function browserCompatDiagRow() {
    var ua = String(navigator.userAgent || '');
    var iPad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && Number(navigator.maxTouchPoints) > 1);
    var iOS = /iPhone|iPad|iPod/i.test(ua) || iPad;
    var safari = /Safari\//i.test(ua) && !/Chrome|Chromium|Edg|OPR|Android/i.test(ua);
    var label = iPad ? 'iPadOS' : (iOS ? 'iOS' : (safari ? 'Safari' : 'Chromium/other'));
    var checks = {
      fetch: typeof fetch === 'function', promise: typeof Promise === 'function', URL: typeof URL === 'function',
      abortController: typeof AbortController === 'function', visualViewport: Boolean(window.visualViewport),
      safeAreaCss: false, flexGap: false, dynamicViewport: false, pointerEvents: typeof window.PointerEvent === 'function',
      touchInput: ('ontouchstart' in window) || Number(navigator.maxTouchPoints) > 0,
      downloadAttribute: 'download' in document.createElement('a'),
      clipboardApi: Boolean(navigator.clipboard && navigator.clipboard.writeText),
      indexedDB: typeof indexedDB !== 'undefined',
      fullscreen: Boolean((document.fullscreenEnabled && document.documentElement.requestFullscreen) || document.documentElement.webkitRequestFullscreen),
      storageEstimate: Boolean(navigator.storage && typeof navigator.storage.estimate === 'function')
    };
    try { checks.safeAreaCss = Boolean(window.CSS && CSS.supports && CSS.supports('padding-top', 'max(0px, env(safe-area-inset-top))')); } catch (e) {}
    try { checks.flexGap = Boolean(window.CSS && CSS.supports && CSS.supports('gap', '1px')); } catch (e) {}
    try { checks.dynamicViewport = Boolean(window.CSS && CSS.supports && CSS.supports('height', '100dvh')); } catch (e) {}
    var critical = ['fetch', 'promise', 'URL', 'abortController'];
    var missing = critical.filter(function (k) { return !checks[k]; });
    var ok = missing.length === 0;
    var supported = Object.keys(checks).filter(function (k) { return checks[k]; });
    return {
      component: 'component:browser-compat', retestable: false, tone: ok ? 'ok' : 'fail', test: 'Safari/iPad compatibility ' + (ok ? '✓' : '✗'),
      requested: 'browser feature detection (capability check)', resolved: label + ' · touch points ' + (Number(navigator.maxTouchPoints) || 0),
      status: supported.length + '/' + Object.keys(checks).length + ' compatibility features detected' + (checks.dynamicViewport ? ' · dvh' : '') + (checks.safeAreaCss ? ' · safe-area' : '') + (checks.downloadAttribute ? ' · downloads' : '') + (iOS ? ' · iOS/iPadOS mode' : ''),
      ms: 0, mime: '', size: '', cache: '', redirects: '',
      error: ok ? '' : 'Missing required browser features: ' + missing.join(', '),
      ok: ok, group: 'browser', proof: 'capability', fix: ok ? 'Touch controls and safe-area layout are enabled. If a school MDM policy restricts Safari, ask the administrator.' : 'Update iPadOS/Safari or use a supported Chromium browser.'
    };
  }

  /* ---------- Web Proxy 13.5 diagnostic groups: proxy, compatibility, storage, security ---------- */
  function routeBaseFor(target) {
    var route = resolvedProxyBase(target);
    var base = '';
    if (route.base) base = (state.activeProxyBase && state.activeRoute === route.mode) ? state.activeProxyBase : route.base;
    return { route: route, base: base };
  }
  function compatibilityTargets() {
    var list = CFG.compatibilityTargets;
    if (!Array.isArray(list)) return [];
    return list.filter(function (t) { return t && typeof t.url === 'string' && /^https?:\/\//i.test(t.url); });
  }
  function classifyCompatibilityResult(info, err) {
    if (err) {
      var code = err.code || '';
      var msg = err.message || '';
      if (err.name === 'AbortError' || code === 'TIMEOUT' || /timed out/i.test(msg)) return { state: 'timed_out', label: 'Timed out', reason: 'Timeout: ' + (msg || 'The request timed out.') };
      if (code === 'REDIRECT_LOOP' || code === 'BAD_REDIRECT' || code === 'TOO_MANY_REDIRECTS') return { state: 'network_failure', label: 'Redirect validation failed', reason: 'Redirect validation: ' + (msg || 'The proxy stopped an unsafe redirect.') };
      if (code === 'TOO_LARGE') return { state: 'blocked_upstream', label: 'Response too large', reason: (err.limitScope === 'platform' ? 'Netlify platform limitation: ' : 'Response size limit: ') + (msg || 'The response exceeds the size limit.') };
      if (code === 'DNS_FAILED') return { state: 'network_failure', label: 'DNS validation failed', reason: 'DNS validation: ' + (msg || 'DNS lookup failed.') };
      if (code === 'TLS_FAILED') return { state: 'network_failure', label: 'TLS failure', reason: 'TLS: ' + (msg || 'Certificate validation failed.') };
      if (code === 'NETWORK') return { state: 'network_failure', label: 'Upstream connectivity failure', reason: 'Upstream connectivity: ' + (msg || 'Network request failed.') };
      if (code === 'CONTENT_BLOCKED_ADULT' || code === 'CONTENT_BLOCKED_MALICIOUS') return { state: 'blocked_upstream', label: 'Blocked upstream', reason: 'Content policy: ' + (msg || 'Blocked by content policy.') };
      if (/PRIVATE_IP|LOCAL_HOST|BAD_PORT|CREDENTIALS|BLOCKED|RATE_LIMITED|HOST_NOT_ALLOWED/.test(code)) return { state: 'blocked_upstream', label: 'Blocked upstream', reason: 'Destination policy: ' + (msg || 'Blocked by proxy policy or address policy.') };
      if (err.name === 'TypeError') return { state: 'network_failure', label: 'Network failure', reason: 'Browser sandbox or network: ' + (msg || 'Network request failed.') };
      return { state: 'network_failure', label: 'Network failure', reason: (code ? 'Proxy failure: ' : 'Network failure: ') + (msg || String(err)) };
    }
    if (!info) return { state: 'not_tested', label: 'Not tested', reason: 'No inspection result.' };
    var compat = info.compatibility || null;
    var status = Number(info.status) || 0;
    if (status === 0) return { state: 'network_failure', label: 'Network failure', reason: 'No upstream status was returned.' };
    if (compat && compat.primary === 'restricted') return { state: 'blocked_upstream', label: 'Blocked upstream', reason: (compat.limitations && compat.limitations[0]) || 'CAPTCHA, anti-bot challenge or access restriction detected.' };
    if ([401, 403, 429, 503].indexOf(status) !== -1) return { state: 'blocked_upstream', label: 'Blocked upstream', reason: 'Upstream anti-bot or access restriction: HTTP ' + status + ' (login, anti-bot, CAPTCHA, rate limit or access restriction).' };
    if (compat && compat.status === 'unsupported') return { state: 'unsupported', label: 'Unsupported', reason: (compat.limitations && compat.limitations[0]) || 'Unsupported feature detected.' };
    if (status >= 400) return { state: 'blocked_upstream', label: 'Blocked upstream', reason: 'Upstream returned HTTP ' + status + '.' };
    if (compat && compat.status === 'limited') return { state: 'partial', label: 'Partially compatible', reason: (compat.limitations && compat.limitations[0]) || 'Limited compatibility.' };
    if (info.kind === 'html') {
      var title = info.metadata && info.metadata.title ? String(info.metadata.title).trim() : '';
      var a = info.analysis || {};
      var hasContent = Boolean(title) || Number(a.linkCount) > 0 || Number(a.imageCount) > 0 || Number(a.scriptCount) > 0 || Number(a.formCount) > 0;
      if (!hasContent) return { state: 'partial', label: 'Partially compatible', reason: 'HTTP 200 received, but the inspected page has no title, links, images, scripts or forms to confirm content.' };
    }
    if (info.kind === 'resource') {
      var mime = String(info.mime || '');
      if (!mime || mime === 'application/octet-stream') return { state: 'partial', label: 'Partially compatible', reason: 'HTTP 200 received with a generic or missing MIME type.' };
    }
    return { state: 'passed', label: 'Passed', reason: '' };
  }
  function compatibilityDiagRow(test) {
    var started = performance.now();
    return fetchInspection(test.url, true).then(function (info) {
      var cls = classifyCompatibilityResult(info, null);
      var ms = info.timing && info.timing.totalMs != null ? info.timing.totalMs : Math.round(performance.now() - started);
      var extent = info.compatibility ? info.compatibility.primary + ' · ' + info.compatibility.status : (info.kind || 'resource');
      var ok = cls.state === 'passed';
      return {
        component: 'compat:' + test.id,
        retestable: cls.state !== 'blocked_upstream' && cls.state !== 'unsupported',
        tone: ok ? 'ok' : (cls.state === 'unsupported' || cls.state === 'blocked_upstream' || cls.state === 'partial' ? 'note' : 'fail'),
        test: 'Compatibility: ' + test.label + ' ' + (cls.state === 'passed' ? '✓' : cls.state === 'partial' ? '◐' : '✗'),
        requested: test.url,
        resolved: info.finalUrl || test.url,
        status: 'compat ' + cls.state + ' (' + cls.label + ')' + (info.status ? ' · upstream HTTP ' + info.status : '') + ' · ' + extent + ' · rendered: not tested (run lab)',
        ms: ms,
        mime: info.mime || '',
        size: info.sizeBytes != null ? info.sizeBytes + ' B' : '',
        cache: info.cached ? 'HIT' : 'MISS',
        redirects: info.redirects ? String(info.redirects.length) : '0',
        error: cls.reason || '',
        ok: ok,
        compatibilityState: cls.state,
        rendered: 'not tested (run compatibility lab)',
        jsErrors: 'not tested (run compatibility lab)',
        group: 'compatibility',
        proof: 'live',
        fix: cls.state === 'passed' ? 'No action needed for this check.' : cls.state === 'unsupported' ? 'Use Open original in a supported browser for unsupported features.' : cls.state === 'partial' ? 'Some features may not work. Read the limitation and use Open original if needed.' : 'Check the failure reason. Upstream blocks, CAPTCHA, sign-in and network blocks cannot be bypassed.'
      };
    }).catch(function (err) {
      var cls = classifyCompatibilityResult(null, err);
      var liveError = Boolean(err && err.code && ['NETWORK', 'DNS_FAILED', 'TIMEOUT'].indexOf(err.code) === -1);
      return {
        component: 'compat:' + test.id, retestable: cls.state !== 'blocked_upstream' && cls.state !== 'unsupported',
        tone: cls.state === 'blocked_upstream' ? 'note' : 'fail',
        test: 'Compatibility: ' + test.label + ' ✗', requested: test.url, resolved: '',
        status: 'compat ' + cls.state + ' (' + cls.label + ')', ms: Math.round(performance.now() - started),
        mime: '', size: '', cache: '', redirects: '', error: cls.reason || '', ok: false,
        compatibilityState: cls.state, rendered: 'not tested', jsErrors: 'not tested',
        group: 'compatibility', proof: liveError ? 'live' : 'inferred',
        fix: cls.state === 'timed_out' ? 'Retry; large or slow pages may time out. Use Open original for protected video.' : cls.state === 'blocked_upstream' ? 'Review the proxy error code; upstream blocks and policy blocks are intentional.' : 'Check the backend route and retry. Run the compatibility lab to separate network failures from page issues.'
      };
    });
  }
  function proxyPolicyDiagRow() {
    var target = 'https://example.com/';
    var route = routeBaseFor(target);
    if (!route.base) return Promise.resolve({ component: 'component:proxy-policy', retestable: true, tone: 'fail', test: 'Proxy policy headers ✗', requested: target, resolved: '', status: 'route unavailable', ms: 0, mime: '', size: '', cache: '', redirects: '', error: 'No proxy route is available for the policy header check.', ok: false, group: 'proxy', proof: 'inferred', fix: 'Check the backend URL or WARP routing mode in Settings.' });
    var started = performance.now();
    return fetch(buildProxyUrl(route.base, target), { method: 'HEAD', cache: 'no-store', mode: 'cors', credentials: 'omit' }).then(function (res) {
      var policy = res.headers.get('x-proxy-policy') || '';
      var code = res.headers.get('x-proxy-error-code') || '';
      var ok = res.ok && !code && Boolean(policy) && res.headers.get('x-code-maths-proxy') === '1';
      return {
        component: 'component:proxy-policy', retestable: true, tone: ok ? 'ok' : 'fail',
        test: 'Proxy policy headers ' + (ok ? '✓' : '✗'), requested: target,
        resolved: res.headers.get('x-proxy-final-url') || target,
        status: 'proxy ' + res.status + (policy ? ' · policy ' + policy.split(';')[0] : ' · missing policy header'),
        ms: Math.round(performance.now() - started), mime: res.headers.get('content-type') || '',
        size: res.headers.get('x-proxy-response-size') || res.headers.get('content-length') || '',
        cache: res.headers.get('x-proxy-cache') || '', redirects: res.headers.get('x-proxy-redirects') || '',
        error: ok ? '' : (code ? 'Proxy error ' + code : 'Missing X-Code-Maths-Proxy or X-Proxy-Policy header; the backend may be outdated or a different service.'),
        ok: ok, group: 'proxy', proof: 'live',
        fix: ok ? 'No action needed for this check.' : 'Check the backend URL in Settings and confirm the deployed backend reports Web Proxy 13.6.'
      };
    }).catch(function (err) {
      return { component: 'component:proxy-policy', retestable: true, tone: 'fail', test: 'Proxy policy headers ✗', requested: target, resolved: '', status: 'network error', ms: Math.round(performance.now() - started), mime: '', size: '', cache: '', redirects: '', error: 'Policy header request failed: ' + (err && err.message ? err.message : 'network error') + ' — Likely cause: ' + browserReachFailureMeta().cause, ok: false, group: 'proxy', proof: 'inferred', fix: browserReachFailureMeta().fix };
    });
  }
  function proxyShimDiagRow() {
    var ep = endpoint();
    var url = ep + (ep.indexOf('?') === -1 ? '?' : '&') + '__proxy_shim=1';
    var started = performance.now();
    return fetch(url, { cache: 'no-store', mode: 'cors', credentials: 'omit' }).then(function (res) {
      return res.text().then(function (text) {
        var hasCore = text.indexOf('__cmProxyShim') !== -1 && text.indexOf('XMLHttpRequest') !== -1;
        var hasV12 = text.indexOf('SharedWorker') !== -1 && text.indexOf('cm-proxy-rendered') !== -1 && text.indexOf('cm-proxy-error') !== -1 && text.indexOf('NativeWebSocket') !== -1 && text.indexOf('NativeRTCPeerConnection') !== -1 && text.indexOf('__proxy_cookie=1') !== -1 && text.indexOf('unwrapCurrentProxyUrl') !== -1 && text.indexOf('rewriteSrcsetValue') !== -1 && text.indexOf('rewriteCssValueText') !== -1;
        var ok = res.ok && hasCore && hasV12;
        return {
          component: 'component:proxy-shim', retestable: true, tone: ok ? 'ok' : 'fail',
          test: 'Compatibility shim ' + (ok ? '✓ Supported' : '✗ Failed'), requested: url, resolved: state.health && state.health.service ? state.health.service : 'proxy backend',
          status: 'HTTP ' + res.status + ' · ' + text.length + ' B · ' + (hasCore ? 'core shim' : 'missing shim') + (hasV12 ? ' · v13.6 hooks Supported' : ' · v13.6 hooks missing'),
          ms: Math.round(performance.now() - started), mime: res.headers.get('content-type') || '', size: text.length + ' B',
          cache: res.headers.get('x-proxy-cache') || '', redirects: '',
          error: ok ? '' : 'The compatibility shim endpoint did not return the expected Web Proxy 13.6 shim.', ok: ok, group: 'proxy', proof: 'live',
          fix: ok ? 'No action needed for this check.' : 'Confirm the backend is Code Maths Web Proxy 13.6 and the shim endpoint is not blocked by the network.'
        };
      });
    }).catch(function (err) {
      return { component: 'component:proxy-shim', retestable: true, tone: 'fail', test: 'Compatibility shim ✗', requested: url, resolved: '', status: 'network error', ms: Math.round(performance.now() - started), mime: '', size: '', cache: '', redirects: '', error: 'Shim request failed: ' + (err && err.message ? err.message : 'network error') + ' — Likely cause: ' + browserReachFailureMeta().cause, ok: false, group: 'proxy', proof: 'inferred', fix: browserReachFailureMeta().fix };
    });
  }
  function proxyRewriteDiagRow() {
    var target = 'https://example.com/';
    var route = routeBaseFor(target);
    if (!route.base) return Promise.resolve({ component: 'component:proxy-rewrite', retestable: true, tone: 'fail', test: 'HTML rewrite header ✗', requested: target, resolved: '', status: 'route unavailable', ms: 0, mime: '', size: '', cache: '', redirects: '', error: 'No proxy route is available for the rewrite check.', ok: false, group: 'proxy', proof: 'inferred', fix: 'Check the backend URL or WARP routing mode in Settings.' });
    var started = performance.now();
    return fetch(buildProxyUrl(route.base, target), { cache: 'no-store', mode: 'cors', credentials: 'omit' }).then(function (res) {
      return res.arrayBuffer().then(function (buf) {
        var rewrite = res.headers.get('x-proxy-rewrite') || '';
        var code = res.headers.get('x-proxy-error-code') || '';
        var ok = res.ok && !code && /^html;rewrites=\d+/.test(rewrite);
        return {
          component: 'component:proxy-rewrite', retestable: true, tone: ok ? 'ok' : 'fail',
          test: 'HTML rewrite header ' + (ok ? '✓' : '✗'), requested: target, resolved: res.headers.get('x-proxy-final-url') || target,
          status: 'proxy ' + res.status + (rewrite ? ' · ' + rewrite : ' · no rewrite header'),
          ms: Math.round(performance.now() - started), mime: res.headers.get('content-type') || '', size: buf.byteLength + ' B',
          cache: res.headers.get('x-proxy-cache') || '', redirects: res.headers.get('x-proxy-redirects') || '',
          error: ok ? '' : 'The backend did not report an HTML rewrite (header: ' + (rewrite || 'none') + ').', ok: ok, group: 'proxy', proof: 'live',
          fix: ok ? 'No action needed for this check.' : 'Confirm the backend is Web Proxy 13.6 and the requested page returns HTML.'
        };
      });
    }).catch(function (err) {
      return { component: 'component:proxy-rewrite', retestable: true, tone: 'fail', test: 'HTML rewrite header ✗', requested: target, resolved: '', status: 'network error', ms: Math.round(performance.now() - started), mime: '', size: '', cache: '', redirects: '', error: 'Rewrite check failed: ' + (err && err.message ? err.message : 'network error') + ' — Likely cause: ' + browserReachFailureMeta().cause, ok: false, group: 'proxy', proof: 'inferred', fix: browserReachFailureMeta().fix };
    });
  }
  function storageQuotaDiagRow() {
    return new Promise(function (resolve) {
      var row = { component: 'component:storage-quota', retestable: true, test: 'Storage quota', requested: 'navigator.storage.estimate()', resolved: 'this browser', status: '', ms: 0, mime: '', size: '', cache: '', redirects: '', error: '', ok: false, group: 'storage', proof: 'capability', fix: '' };
      if (!navigator.storage || typeof navigator.storage.estimate !== 'function') {
        row.status = 'unavailable'; row.tone = 'note'; row.error = 'The Storage Quota API is not available in this browser.';
        row.fix = 'Storage may still work; check the Browser storage row and use a normal tab.';
        resolve(row); return;
      }
      var started = performance.now();
      try {
        navigator.storage.estimate().then(function (est) {
          row.ms = Math.round(performance.now() - started);
          var usage = Number(est && est.usage) || 0;
          var quota = Number(est && est.quota) || 0;
          row.status = 'usage ' + Math.round(usage / 1024) + ' KB of ' + Math.round(quota / 1024) + ' KB quota';
          row.resolved = 'this browser · ' + (quota > 0 ? Math.round(Math.min(1, usage / quota) * 100) + '% used' : 'quota unknown');
          row.ok = quota > 0; row.tone = quota > 0 ? 'ok' : 'note';
          row.error = quota > 0 ? '' : 'The browser did not report a storage quota.';
          row.fix = quota > 0 ? 'No action needed. Clear the browsing session if storage becomes full.' : 'Storage quota is unavailable; save work before closing the tab.';
          resolve(row);
        }, function (err) {
          row.status = 'error'; row.tone = 'note'; row.error = 'Storage quota check failed: ' + (err && err.message ? err.message : 'unknown error');
          row.fix = 'Check browser storage settings.';
          resolve(row);
        });
      } catch (e) {
        row.status = 'error'; row.tone = 'note'; row.error = 'Storage quota check failed: ' + (e && e.message ? e.message : 'unknown error');
        row.fix = 'Check browser storage settings.';
        resolve(row);
      }
    });
  }
  function securityBlockDiagRow(spec) {
    var target = spec.url;
    var route = routeBaseFor(target);
    if (!route.base) return Promise.resolve({ component: spec.component, retestable: true, tone: 'fail', test: spec.label + ' ✗', requested: target, resolved: '', status: 'route unavailable', ms: 0, mime: '', size: '', cache: '', redirects: '', error: 'No proxy route is available for the security check.', ok: false, group: 'security', proof: 'inferred', fix: 'Check the backend URL in Settings.' });
    var started = performance.now();
    return fetch(buildProxyUrl(route.base, target), { method: 'HEAD', cache: 'no-store', mode: 'cors', credentials: 'omit' }).then(function (res) {
      var code = res.headers.get('x-proxy-error-code') || '';
      var ok = res.status >= 400 && code === spec.expect;
      return {
        component: spec.component, retestable: true, tone: ok ? 'ok' : 'fail',
        test: spec.label + (ok ? ' ✓' : ' ✗'), requested: target, resolved: 'blocked before fetch',
        status: 'proxy ' + res.status + ' · ' + (code || 'no error code'),
        ms: Math.round(performance.now() - started), mime: res.headers.get('content-type') || '',
        size: '', cache: '', redirects: '',
        error: ok ? '' : 'Expected X-Proxy-Error-Code ' + spec.expect + ', got ' + (code || 'none') + ' (HTTP ' + res.status + '). The request may not have been blocked by the proxy policy.',
        ok: ok, group: 'security', proof: 'live',
        fix: ok ? 'No action needed. This destination is blocked by design.' : 'Check the backend version and security policy. Do not bypass network or certificate controls.'
      };
    }).catch(function (err) {
      return { component: spec.component, retestable: true, tone: 'fail', test: spec.label + ' ✗', requested: target, resolved: '', status: 'network error', ms: Math.round(performance.now() - started), mime: '', size: '', cache: '', redirects: '', error: 'Security check request failed: ' + (err && err.message ? err.message : 'network error') + ' — Likely cause: ' + browserReachFailureMeta().cause, ok: false, group: 'security', proof: 'inferred', fix: browserReachFailureMeta().fix };
    });
  }
  function securityDiagSpecs() {
    return [
      { component: 'component:security-private', label: 'Destination validation: private address blocked', url: 'http://127.0.0.1/security-probe', expect: 'PRIVATE_IP' },
      { component: 'component:security-metadata', label: 'Destination validation: metadata address blocked', url: 'http://169.254.169.254/latest/meta-data/', expect: 'PRIVATE_IP' },
      { component: 'component:security-port', label: 'Destination validation: non-standard port blocked', url: 'https://example.com:8443/', expect: 'BAD_PORT' },
      { component: 'component:security-credentials', label: 'Destination validation: credentials rejected', url: 'https://user:pass@example.com/', expect: 'CREDENTIALS_IN_URL' }
    ];
  }
  /* ---------- Web Proxy 13.5 technology status, transport/WASM/GPU diagnostics ---------- */
  function transportStateLabel(value) {
    var text = String(value || 'unavailable');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  function setTechStatus(id, text, tone) {
    var el = $(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'tech-value ' + (tone || 'note');
  }
  function renderTechStatus() {
    var health = state.health || null;
    var transports = (health && health.transports) || null;
    var features = (health && health.features) || {};
    var engine = (health && health.rewriteEngine) || null;
    var results = state.techResults || {};
    if (transports) {
      var http = transports.http || {};
      setTechStatus('techHttp', http.operational ? ('Available \u2014 HTTP transport configured' + (state.backendOnline ? ' \u00b7 backend online' : '')) : 'Unavailable \u2014 HTTP transport not reported', http.operational ? 'note' : 'fail');
      var unavailableParts = [];
      ['wisp', 'epoxy', 'libcurl'].forEach(function (key) {
        var item = transports[key];
        if (item && item.operational) unavailableParts.push(key + ' available');
        else if (item) unavailableParts.push(key + ' ' + transportStateLabel(item.state));
      });
      if (unavailableParts.length) setTechStatus('techTransports', unavailableParts.join(' \u00b7 '), 'warn');
      else setTechStatus('techTransports', 'Not tested', 'note');
      if (engine && engine.experimental && !results.wasm) setTechStatus('techWasm', 'Experimental WASM kernel available \u2014 not loaded (not tested)', 'note');
      if (engine && engine.production && engine.production.operational) setTechStatus('techJs', 'Stable production rewriter configured (not live-tested here)', 'note');
      var sw = health.serviceWorkers || {};
      setTechStatus('techSw', sw.siteOrigins && sw.siteOrigins.enabled ? 'Site-origin gateway configured (not live-tested here)' : 'Unsupported in sandboxed iframe \u2014 no site-origin gateway configured', 'warn');
      var streamOk = features.binaryStreaming === true || features.streamingBinary === true;
      setTechStatus('techStreaming', streamOk ? 'Supported \u2014 binary/media streaming configured (not live-tested here)' : (health ? 'Not verified' : 'Not tested'), streamOk ? 'note' : 'warn');
    } else {
      setTechStatus('techHttp', 'Not tested \u2014 backend health unavailable', 'note');
      setTechStatus('techTransports', 'Not tested \u2014 backend health unavailable', 'note');
      if (!results.wasm) setTechStatus('techWasm', 'Not tested', 'note');
      if (!results.wasm) setTechStatus('techJs', 'Not tested \u2014 backend health unavailable', 'note');
      setTechStatus('techSw', 'Not tested \u2014 backend health unavailable', 'note');
      setTechStatus('techStreaming', 'Not tested \u2014 backend health unavailable', 'note');
    }
    if (!results.gpu) setTechStatus('techWebgl', 'Not tested', 'note');
    if (!results.wasm || !results.wasm.worker) setTechStatus('techWorkers', typeof Worker === 'function' ? 'Worker API available \u2014 not tested' : 'Unavailable in this browser', typeof Worker === 'function' ? 'note' : 'warn');
    var r = results.wasm;
    if (r) {
      if (r.wasm && r.ok) {
        setTechStatus('techWasm', 'Available \u2014 ' + (r.module || 'WASM') + (r.moduleFeatures && r.moduleFeatures.simd ? ' \u00b7 SIMD build' : '') + ' \u00b7 fixtures match JS', 'ok');
        setTechStatus('techJs', 'JS fallback tested \u2014 output matches WASM', 'ok');
      } else if (r.ok === true && !r.wasm) {
        setTechStatus('techWasm', 'Unavailable \u2014 ' + (r.reason || 'WebAssembly not available'), 'warn');
        setTechStatus('techJs', 'JS fallback tested \u2014 works (fallback active)', 'note');
      } else {
        setTechStatus('techWasm', 'Failed \u2014 ' + (r.reason || 'self-test did not pass'), 'fail');
        if (r.fixtures) setTechStatus('techJs', 'JS fallback tested \u2014 HTML ' + (r.fixtures.htmlMatch ? 'match' : 'MISMATCH') + ' \u00b7 CSS ' + (r.fixtures.cssMatch ? 'match' : 'MISMATCH'), (r.fixtures.htmlMatch && r.fixtures.cssMatch) ? 'note' : 'fail');
      }
      if (r.worker) setTechStatus('techWorkers', r.worker.available ? 'Available \u2014 WASM worker self-check passed' : ('Blocked or failed \u2014 ' + (r.worker.reason || r.worker.state || 'worker self-check failed')), r.worker.available ? 'ok' : 'warn');
    }
    var g = results.gpu;
    if (g) {
      var w1 = g.webgl1 ? g.webgl1.state : 'not tested';
      var w2 = g.webgl2 ? g.webgl2.state : 'not tested';
      var accel = g.summary ? g.summary.hardwareAcceleration : 'unknown';
      var loss = g.summary ? g.summary.contextLossRecovery : 'not tested';
      var tone = (w1 === 'available' || w2 === 'available') ? (loss === 'available' && accel !== 'software' ? 'ok' : 'warn') : (w1 === 'failed' || w2 === 'failed' ? 'fail' : 'warn');
      setTechStatus('techWebgl', 'WebGL 1 ' + w1 + ' \u00b7 WebGL 2 ' + w2 + ' \u00b7 ' + accel + ' acceleration (inferred) \u00b7 context loss ' + loss, tone);
    }
  }
  function ensureTechBox() {
    var box = $('techDiagBox');
    if (box) box.classList.remove('hidden');
    if (box && box.scrollIntoView) { try { box.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
  }
  function pushTechDiagRow(row) {
    if (!row) return;
    state.diagRows.push(row);
    if (state.diagRows.length > DIAG_ROWS_MAX) state.diagRows = state.diagRows.slice(-DIAG_ROWS_MAX);
    if (typeof renderDiagnostics === 'function') renderDiagnostics();
  }
  function runWasmDiagnostics() {
    if (state.techRunning) return Promise.resolve(null);
    state.techRunning = true;
    var btn = $('wasmDiagBtn');
    if (btn) btn.disabled = true;
    ensureTechBox();
    var out = $('techDiagOutput');
    if (out) out.textContent = 'Loading experimental WASM rewriter module lazily\u2026';
    var started = performance.now();
    var modUrl = new URL('rewriter-engine.js', location.href).href;
    return import(modUrl).then(function (mod) {
      return mod.runSelfTest({ iterations: 150, testWorker: true });
    }).then(function (report) {
      state.techResults = state.techResults || {};
      state.techResults.wasm = report;
      renderTechStatus();
      var lines = [];
      lines.push('WASM rewriter self-test \u2014 ' + report.checkedAt + ' (isolated experimental module; production engine unchanged)');
      lines.push('Engine: ' + report.engine + (report.module ? ' \u00b7 module: ' + report.module + (report.wasmBytes ? ' (' + report.wasmBytes + ' B)' : '') : '') + (report.reason ? ' \u00b7 ' + report.reason : ''));
      lines.push('Feature detection: SIMD ' + (report.features.simd ? 'supported' : 'unsupported') + ' \u00b7 threads ' + (report.features.threads ? 'supported' : 'unsupported') + ' (SharedArrayBuffer=' + Boolean(report.features.sharedArrayBuffer) + ', crossOriginIsolated=' + Boolean(report.features.crossOriginIsolated) + ') \u00b7 Worker API=' + Boolean(report.features.worker));
      lines.push('Module features: ' + (report.moduleFeatures ? ('SIMD ' + (report.moduleFeatures.simd ? 'compiled in' : 'not compiled in') + ' \u00b7 atomics ' + (report.moduleFeatures.atomics ? 'yes' : 'no')) : 'JavaScript fallback (no WASM module)'));
      lines.push('Timing: fetch ' + (report.fetchMs != null ? report.fetchMs + ' ms' : 'n/a') + ' \u00b7 WASM init ' + (report.initMs != null ? report.initMs + ' ms' : 'n/a') + ' \u00b7 self-test total ' + report.loadMs + ' ms');
      lines.push('Fixture agreement: HTML ' + (report.fixtures.htmlMatch ? 'match' : 'MISMATCH') + ' \u00b7 CSS ' + (report.fixtures.cssMatch ? 'match' : 'MISMATCH') + ' (WASM/selected engine output vs JavaScript fallback)');
      lines.push('Measured benchmark (' + report.benchmark.iterations + ' runs, ' + report.benchmark.inputBytes + ' input bytes): ' + report.engine + ' ' + report.benchmark.engineMs + ' ms total / ' + report.benchmark.engineMsPerRun + ' ms/run \u00b7 JS fallback ' + report.benchmark.jsMs + ' ms total / ' + report.benchmark.jsMsPerRun + ' ms/run' + (report.benchmark.measuredSpeedup != null ? ' \u00b7 measured ratio ' + report.benchmark.measuredSpeedup + '\u00d7' : '') + '. ' + report.benchmark.note);
      if (report.worker) lines.push('WASM in Worker: ' + report.worker.state + (report.worker.reason ? ' \u2014 ' + report.worker.reason : '') + (report.worker.output ? ' \u00b7 worker output: ' + report.worker.output : ''));
      lines.push('Component plan: HTML WASM kernel + JS fallback \u00b7 CSS WASM kernel + JS fallback \u00b7 URL root-relative rule \u00b7 JavaScript: ' + report.components.javascript.fallback + ' (Oxc/WASM JS rewriting not adopted) \u00b7 workers: ' + report.components.workers.scope);
      lines.push('Production path: diagnostics-only; proxied responses continue to use the stable server rewriter and validated HTTP transport.');
      if (out) out.textContent = lines.join('\n');
      pushTechDiagRow({
        component: 'component:tech-wasm', retestable: true, tone: report.ok ? (report.wasm ? 'ok' : 'note') : 'fail',
        test: 'WASM rewriter (experimental) ' + (report.wasm ? (report.ok ? '\u2713' : '\u2717') : '\u25d0 JS fallback'),
        requested: 'proxy/rewriter-core(.simd).wasm', resolved: report.module || 'JavaScript fallback',
        status: report.ok ? (report.wasm ? 'Available \u2014 fixtures match; ' + report.benchmark.engineMs + ' ms vs JS ' + report.benchmark.jsMs + ' ms over ' + report.benchmark.iterations + ' runs' : 'WASM unavailable \u2014 JS fallback works') : 'Failed \u2014 ' + (report.reason || 'fixture mismatch'),
        ms: Math.round(performance.now() - started), mime: 'application/wasm', size: report.wasmBytes ? report.wasmBytes + ' B' : '', cache: 'HIT', redirects: '0',
        error: report.ok ? '' : (report.reason || 'WASM/JS fixture mismatch'), ok: Boolean(report.wasm && report.ok), group: 'proxy', proof: 'live',
        fix: report.wasm && report.ok ? 'No action needed for this check.' : 'WASM is optional: the JavaScript fallback and stable production rewriter remain active. Check CSP/static asset serving if WASM is expected.'
      });
      $('diagStatus').textContent = 'WASM rewriter self-test finished: ' + (report.wasm ? (report.ok ? 'WASM available and fixture-equivalent' : 'WASM test failed') : 'JS fallback active (WASM unavailable)') + '.';
      showToast('WASM rewriter test finished');
      state.techRunning = false;
      if (btn) btn.disabled = false;
      return report;
    }).catch(function (err) {
      state.techResults = state.techResults || {};
      state.techResults.wasm = { ok: false, wasm: false, reason: 'WASM module failed to load: ' + (err && err.message ? err.message : String(err)) };
      renderTechStatus();
      if (out) out.textContent = 'WASM rewriter test failed to run: ' + (err && err.message ? err.message : String(err)) + '\nProduction rewriting is unaffected; the stable server rewriter remains active.';
      pushTechDiagRow({ component: 'component:tech-wasm', retestable: true, tone: 'fail', test: 'WASM rewriter (experimental) \u2717', requested: 'proxy/rewriter-core(.simd).wasm', resolved: '', status: 'failed to load', ms: Math.round(performance.now() - started), mime: '', size: '', cache: '', redirects: '', error: err && err.message ? err.message : String(err), ok: false, group: 'proxy', proof: 'live', fix: 'Optional experimental module failed to load; production rewriter unaffected. Check static asset path/CSP.' });
      state.techRunning = false;
      if (btn) btn.disabled = false;
      return null;
    });
  }
  function runGpuDiagnostics() {
    if (state.techRunning) return Promise.resolve(null);
    state.techRunning = true;
    var btn = $('gpuDiagBtn');
    if (btn) btn.disabled = true;
    ensureTechBox();
    var out = $('techDiagOutput');
    if (out) out.textContent = 'Loading graphics diagnostics module lazily\u2026';
    var started = performance.now();
    var modUrl = new URL('gpu-diagnostics.js', location.href).href;
    var gpuMod = null;
    return import(modUrl).then(function (mod) {
      gpuMod = mod;
      return mod.runGpuDiagnostics();
    }).then(function (report) {
      state.techResults = state.techResults || {};
      state.techResults.gpu = report;
      renderTechStatus();
      if (out) out.textContent = gpuMod && gpuMod.formatGpuDiagnostics ? gpuMod.formatGpuDiagnostics(report) : JSON.stringify(report, null, 2);
      var available = (report.webgl1 && report.webgl1.state === 'available') || (report.webgl2 && report.webgl2.state === 'available');
      var lossOk = report.summary && report.summary.contextLossRecovery === 'available';
      pushTechDiagRow({
        component: 'component:tech-gpu', retestable: true,
        tone: !available ? (report.webgl1 && report.webgl1.state === 'blocked by browser' ? 'note' : 'fail') : (lossOk ? 'ok' : 'note'),
        test: 'Graphics diagnostics (WebGL 1/2, shaders, textures, context loss) ' + (available ? (lossOk ? '\u2713' : '\u25d0') : '\u2717'),
        requested: 'local Canvas 2D / WebGL 1 / WebGL 2 probe', resolved: 'this browser',
        status: report.summary ? ('Canvas 2D ' + report.summary.canvas2d + ' \u00b7 WebGL 1 ' + report.summary.webgl1 + ' \u00b7 WebGL 2 ' + report.summary.webgl2 + ' \u00b7 acceleration ' + report.summary.hardwareAcceleration + ' (inferred) \u00b7 context loss ' + report.summary.contextLossRecovery) : 'no summary',
        ms: Math.round(performance.now() - started), mime: '', size: '', cache: '', redirects: '',
        error: available ? (lossOk ? '' : 'WebGL context loss/recovery was not confirmed; see details.') : ((report.webgl1 && report.webgl1.reason) || 'No WebGL context could be created.'),
        ok: Boolean(available && lossOk), group: 'browser', proof: 'live',
        fix: available ? 'No action needed for this check.' : 'Enable hardware acceleration / WebGL in the browser or device. School policy may block WebGL. The proxy cannot spoof WebGL.'
      });
      $('diagStatus').textContent = 'Graphics diagnostics finished: Canvas 2D ' + report.summary.canvas2d + ' \u00b7 WebGL 1 ' + report.summary.webgl1 + ' \u00b7 WebGL 2 ' + report.summary.webgl2 + ' \u00b7 context loss recovery ' + report.summary.contextLossRecovery + '.';
      showToast('Graphics diagnostics finished');
      state.techRunning = false;
      if (btn) btn.disabled = false;
      return report;
    }).catch(function (err) {
      state.techResults = state.techResults || {};
      state.techResults.gpu = { ok: false, summary: { canvas2d: 'failed', webgl1: 'failed', webgl2: 'failed', hardwareAcceleration: 'unknown', contextLossRecovery: 'failed' }, webgl1: { state: 'failed', label: 'WebGL 1', reason: err && err.message ? err.message : String(err) }, webgl2: { state: 'not tested', label: 'WebGL 2', reason: '' } };
      renderTechStatus();
      if (out) out.textContent = 'Graphics diagnostics failed to run: ' + (err && err.message ? err.message : String(err));
      pushTechDiagRow({ component: 'component:tech-gpu', retestable: true, tone: 'fail', test: 'Graphics diagnostics \u2717', requested: 'local Canvas 2D / WebGL probe', resolved: '', status: 'failed to run', ms: Math.round(performance.now() - started), mime: '', size: '', cache: '', redirects: '', error: err && err.message ? err.message : String(err), ok: false, group: 'browser', proof: 'live', fix: 'Could not load or run the graphics diagnostics module; check static assets and browser policy.' });
      state.techRunning = false;
      if (btn) btn.disabled = false;
      return null;
    });
  }
  function runTransportStatus() {
    ensureTechBox();
    var out = $('techDiagOutput');
    function render() {
      var health = state.health;
      var transports = health && health.transports;
      var engine = health && health.rewriteEngine;
      var lines = [];
      lines.push('Transport and engine status \u2014 read from backend health' + (state.backendOnline ? ' (backend online)' : ' (backend offline)') + ' at ' + new Date().toISOString());
      if (!transports) {
        lines.push('Transport status unavailable: backend health did not return transport metadata.');
      } else {
        ['http', 'wisp', 'epoxy', 'libcurl'].forEach(function (key) {
          var t = transports[key];
          if (!t) return;
          lines.push((t.label || key) + ': ' + (t.operational ? 'Available' : transportStateLabel(t.state)));
          if (t.operational) lines.push('  implementation: ' + (t.implementation || '') + ' \u00b7 serverless compatible: ' + Boolean(t.serverlessCompatible));
          else lines.push('  ' + (t.note || 'Not configured.') + (t.requires ? ' (requires ' + t.requires + ')' : ''));
        });
      }
      if (engine) {
        lines.push('');
        lines.push('Production rewriter: ' + (engine.production ? (engine.production.label || engine.production.id) + ' \u2014 operational=' + Boolean(engine.production.operational) : 'unknown'));
        if (engine.experimental) lines.push('Experimental WASM engine: ' + engine.experimental.label + ' \u2014 loadedByDefault=' + Boolean(engine.experimental.loadedByDefault) + ' \u00b7 jsFallback=' + Boolean(engine.experimental.jsFallback));
        if (engine.scramjet) lines.push('Scramjet: adopted=' + Boolean(engine.scramjet.adopted) + ' \u00b7 operational=' + Boolean(engine.scramjet.operational) + ' \u2014 ' + (engine.scramjet.note || ''));
        lines.push('JavaScript rewriting: stable server-side rewriter; Oxc WASM JS rewriting not adopted.');
      }
      if (health && Array.isArray(health.transportResearch)) {
        lines.push('');
        lines.push('Library research decisions:');
        health.transportResearch.forEach(function (r) {
          lines.push('  - ' + r.name + (r.versionEvaluated ? ' ' + r.versionEvaluated : '') + (r.licence ? ' (' + r.licence + ')' : '') + ': ' + r.decision + ' \u2014 ' + r.reason);
        });
      }
      lines.push('');
      lines.push('No fake Wisp endpoint or UDP relay is present. Wisp v2/Epoxy/Libcurl remain unavailable until a real persistent Wisp backend is separately deployed and approved.');
      if (out) out.textContent = lines.join('\n');
      renderTechStatus();
    }
    render();
    if (!state.health) return checkBackend(true).then(function () { render(); return null; });
    return Promise.resolve(null);
  }
  function workerDiagRow() {
    var base = { component: 'component:worker', retestable: true, tone: 'fail', test: 'Dedicated Worker', requested: 'Blob Worker postMessage', resolved: 'this browser', status: '', ms: 0, mime: '', size: '', cache: '', redirects: '', error: '', ok: false, group: 'browser', proof: 'live', fix: 'Worker API is unavailable or blocked by browser policy; proxied pages that need workers may fall back or fail.' };
    if (typeof Worker !== 'function') {
      return Promise.resolve(Object.assign({}, base, { test: 'Dedicated Worker \u2717', status: 'Unavailable', error: 'Worker API is not present in this browser.' }));
    }
    return new Promise(function (resolve) {
      var started = performance.now();
      var settled = false;
      var worker = null;
      var url = '';
      var timer = null;
      function finish(ok, status, error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { if (worker) worker.terminate(); } catch (e) {}
        try { if (url) URL.revokeObjectURL(url); } catch (e) {}
        resolve(Object.assign({}, base, { ok: ok, tone: ok ? 'ok' : 'fail', test: 'Dedicated Worker ' + (ok ? '\u2713' : '\u2717'), ms: Math.round(performance.now() - started), status: status || '', error: error || '', fix: ok ? 'No action needed for this check.' : 'Worker construction or messaging was blocked; check page policy/CSP and browser support.' }));
      }
      try {
        url = URL.createObjectURL(new Blob(['self.onmessage=function(e){self.postMessage("pong:"+e.data);};'], { type: 'text/javascript' }));
        worker = new Worker(url);
        worker.onmessage = function (e) { finish(e.data === 'pong:hz13.6', e.data === 'pong:hz13.6' ? 'Connected \u2014 Blob Worker replied' : 'Failed \u2014 unexpected worker reply', e.data === 'pong:hz13.6' ? '' : 'Unexpected worker reply: ' + e.data); };
        worker.onerror = function (e) { finish(false, 'Blocked by browser', (e && e.message) || 'Worker error'); };
        worker.postMessage('hz13.6');
        timer = setTimeout(function () { finish(false, 'Failed \u2014 timeout', 'Worker did not reply within 1500 ms'); }, 1500);
      } catch (err) {
        finish(false, 'Blocked by browser', err && err.message ? err.message : String(err));
      }
    });
  }
  function auditDiagRow(kind) {
    var health = state.health || null;
    var features = (health && health.features) || {};
    var limits = (health && health.limits) || {};
    var login = (health && health.login) || {};
    var row = {
      component: 'component:audit-' + kind, retestable: false, tone: 'note', test: '',
      requested: 'backend health / browser capability', resolved: 'redacted diagnostics',
      status: 'Not checked — backend health metadata is unavailable.', ms: 0, mime: '', size: '', cache: '', redirects: '',
      error: '', ok: false, group: 'proxy', proof: 'inferred', fix: 'Run health/backend check and retry.'
    };
    function configured(rowObj, ok, label, status, proof, group, fix) {
      // Health-derived checks are reported as configured notes, never as green passes: this
      // diagnostics run did not exercise the feature itself.
      rowObj.ok = false;
      rowObj.tone = 'note';
      rowObj.test = label + (ok ? ' — configured (not live-verified)' : ' — not verified');
      rowObj.status = ok ? ('Inferred from backend health (not live-tested in this run): ' + status) : status;
      rowObj.proof = proof || 'inferred';
      rowObj.group = group || 'proxy';
      rowObj.fix = ok ? 'Configuration is present in backend health. Automated tests cover this behaviour; no live probe was run by this row.' : (fix || 'Check the backend version, health metadata and configuration.');
      return rowObj;
    }
    if (kind === 'redirect') {
      var redirectOk = health && features.redirectValidation === true && features.redirectLoopDetection !== false;
      return Promise.resolve(configured(row, redirectOk, 'Redirect validation',
        'Supported — every redirect hop is revalidated and DNS re-pinned; loops and excess hops are blocked (hop cap ' + (limits.maxRedirects != null ? limits.maxRedirects : 5) + '); sensitive headers are stripped across host changes.',
        'inferred', 'security', 'Confirm the deployed backend is Web Proxy 13.6 and health reports redirectValidation/redirectLoopDetection.'));
    }
    if (kind === 'tls') {
      var tlsOk = health && features.tlsVerification === true;
      return Promise.resolve(configured(row, tlsOk, 'TLS verification',
        'Configured — upstream certificates are verified with SNI and hostname checks; certificate verification is never disabled; TLS failures are classified without bypass.',
        'inferred', 'security', 'Confirm the deployed backend reports tlsVerification and do not disable certificate checks.'));
    }
    if (kind === 'binary-stream') {
      var streamOk = health && (features.binaryStreaming === true || features.streamingBinary === true);
      return Promise.resolve(configured(row, streamOk, 'Binary streaming',
        'Supported — images, fonts, audio, video, PDF, ZIP/CBZ, WASM and large downloads stream through the proxy; 206/Range headers and missing Content-Length binaries are preserved. Streaming is capped by the deployment platform limit.',
        'inferred', 'proxy', 'Confirm the deployed backend reports binaryStreaming/streamingBinary.'));
    }
    if (kind === 'size-limit') {
      var sizeOk = health && (features.responseSizeLimits === true || (Number(limits.maxBinaryBytes) > 0));
      var effectiveBinary = limits.effectiveBinaryLimitBytes || limits.maxBinaryBytes;
      var effectiveMedia = limits.effectiveMediaLimitBytes || limits.maxMediaBytes;
      var platformNote = health && health.deployment && health.deployment.serverless ? ' · Netlify stream cap ' + (health.deployment.streamedResponseLimitBytes || limits.platformStreamLimitBytes || '19000000') + ' B (explicit TOO_LARGE instead of truncation)' : '';
      return Promise.resolve(configured(row, sizeOk, 'Response size limit',
        'Enforced — rewritten HTML/JS/JSON and binary responses have bounded size caps with env overrides; oversized responses fail honestly (HTTP 502 TOO_LARGE). Effective binary cap ' + (effectiveBinary || 'configured') + ' B · media cap ' + (effectiveMedia || 'configured') + ' B' + platformNote + '.',
        'inferred', 'proxy', 'Confirm the deployed backend reports responseSizeLimits and size limits in health.'));
    }
    if (kind === 'session-isolation') {
      var isolationOk = health && (features.sessionIsolation === true || login.isolatedByHost === true);
      return Promise.resolve(configured(row, isolationOk, 'Session isolation',
        'Supported — encrypted authenticated host-isolated cookie jar; per-host signed site tokens; cookies never cross upstream hosts; tampered jars are rejected.',
        'inferred', 'security', 'Configure WEB_PROXY_SESSION_SECRET on the backend to enable isolated login sessions.'));
    }
    if (kind === 'cookie-limits') {
      var cookieLimits = limits.cookieLimits || login.limits || null;
      var cookieOk = health && features.cookieLimits === true && cookieLimits && cookieLimits.maxCookiesPerHost > 0;
      var limitText = cookieLimits ? ('per-host ' + cookieLimits.maxCookiesPerHost + ' · total ' + cookieLimits.maxCookies + ' · value ' + cookieLimits.maxCookieValueChars + ' chars · jar ' + cookieLimits.maxCookieBytes + ' B') : 'not reported';
      return Promise.resolve(configured(row, cookieOk, 'Cookie limits',
        'Enforced — ' + limitText + '; __Secure-/__Host- prefix rules, public-suffix guard, expiry caps and bounded jar eviction are active.',
        'inferred', 'security', 'Confirm the deployed backend reports cookieLimits and limits.cookieLimits.'));
    }
    if (kind === 'webauthn') {
      var webauthnAvailable = false;
      try { webauthnAvailable = Boolean(window.PublicKeyCredential || (navigator.credentials && typeof navigator.credentials.get === 'function')); } catch (e) { webauthnAvailable = false; }
      row.component = 'component:audit-webauthn';
      row.test = 'WebAuthn / Passkeys';
      row.requested = 'window.PublicKeyCredential / navigator.credentials';
      row.resolved = 'sandboxed opaque-origin iframe';
      row.status = 'Unsupported in Proxy Mode — the sandboxed opaque-origin iframe cannot use WebAuthn/Passkeys, Credential Management or origin-bound prompts' + (webauthnAvailable ? ' (browser API exists, but origin rules block it).' : ' (API unavailable).') + ' Native Browser Mode (unproxied) applies.';
      row.ok = false;
      row.tone = 'note';
      row.proof = 'capability';
      row.group = 'browser';
      row.fix = 'Use Native Browser Mode (unproxied, outside the proxy sandbox) for passkeys or credential-management sign-in. The proxy does not fake success.';
      return Promise.resolve(row);
    }
    if (kind === 'native') {
      var nativeOk = health && features.nativeBrowserMode === true;
      row.component = 'component:audit-native';
      return Promise.resolve(configured(row, nativeOk, 'Native Browser Mode',
        nativeOk ? 'Supported — opens the official upstream URL directly in a normal browser tab using its real origin, cookies, sign-in, WebRTC and DRM. Clearly labelled not proxied (outside the proxy sandbox); it does not bypass network filters, MDM or DRM.' : 'Not supported by this backend version — update the backend or open the original site directly.',
        'capability', 'browser', 'Update the backend to Web Proxy 13.6 to enable Native Browser Mode.'));
    }
    if (kind === 'transport-http' || kind === 'transport-wisp' || kind === 'transport-epoxy' || kind === 'transport-libcurl') {
      var transportKey = kind.slice('transport-'.length);
      var transport = health && health.transports ? health.transports[transportKey] : null;
      row.component = 'component:audit-' + kind;
      row.group = 'proxy';
      row.proof = 'inferred';
      row.ok = false;
      row.tone = 'note';
      row.requested = 'Transport: ' + transportKey;
      row.resolved = 'backend transport status';
      if (!transport) {
        row.test = 'Transport: ' + transportKey + ' — not verified';
        row.status = 'Not tested — backend health metadata is unavailable.';
        row.fix = 'Run the backend health check.';
      } else if (transport.operational) {
        row.test = 'Transport: ' + transportKey + ' — configured';
        row.status = 'Configured from backend health (not live-tested in this row): ' + (transport.label || transportKey) + ' — ' + (transport.note || 'operational');
        row.fix = 'Run live proxy checks for that transport; this row is health-derived only.';
      } else {
        row.test = 'Transport: ' + transportKey + ' — ' + (transport.state || 'unavailable');
        row.status = (transportKey === 'wisp' ? 'Unsupported by deployment' : 'Unavailable') + ' — ' + (transport.note || 'not configured');
        row.fix = transportKey === 'wisp'
          ? 'A Wisp v2 backend needs a separately deployed persistent WebSocket server; Netlify Functions cannot host it. No fake endpoint is configured.'
          : 'Requires a configured Wisp v2 backend; the package is not bundled and no fake transport is reported.';
      }
      return Promise.resolve(row);
    }
    if (kind === 'engine-js' || kind === 'engine-wasm') {
      var engine = health && health.rewriteEngine;
      row.group = 'proxy';
      row.proof = 'inferred';
      if (kind === 'engine-js') {
        var prod = engine && engine.production;
        row.component = 'component:audit-engine-js';
        return Promise.resolve(configured(row, Boolean(prod && prod.operational), 'Production rewriter engine',
          'Stable server-side token-aware HTML/CSS/JavaScript/URL rewriter remains the production engine for every proxied response; the experimental WASM kernel is never used for production rewriting.',
          'inferred', 'proxy', 'Confirm backend health reports rewriteEngine.production.operational.'));
      }
      var expEngine = engine && engine.experimental;
      row.component = 'component:audit-engine-wasm';
      return Promise.resolve(configured(row, Boolean(expEngine), 'Experimental WASM rewriter (lazy-loaded)',
        'Rust/WASM URL-absolutization kernel is available in the build for diagnostics only; loaded by request via the WASM rewriter test, not at startup, with an identical JavaScript fallback. Run the WASM rewriter test for measured results.',
        'inferred', 'proxy', 'Confirm static files /proxy/rewriter-core.wasm and /proxy/rewriter-core-simd.wasm are served, then run the WASM rewriter test.'));
    }
    if (kind === 'graphics-webgl') {
      row.component = 'component:audit-graphics-webgl';
      row.test = 'Graphics diagnostics (WebGL 1/2, shader, texture, context loss) — not tested in this row';
      row.requested = 'local WebGL 1 / WebGL 2 probes';
      row.resolved = 'this browser';
      row.status = 'Not tested — press "Graphics diagnostics" in the diagnostics header to measure Canvas 2D, WebGL 1/2, shaders, textures, rendering timing and context-loss recovery.';
      row.ok = false;
      row.tone = 'note';
      row.proof = 'capability';
      row.group = 'browser';
      row.fix = 'Run the Graphics diagnostics button; results are measured on this device. WebGL may be disabled by browser policy or hardware.';
      return Promise.resolve(row);
    }
    return Promise.resolve(row);
  }
  function renderCompatibilityProbe(target, base) {
    return new Promise(function (resolve) {
      if (isYouTubeUrl(target)) { resolve({ attempted: false, loaded: false, report: null, errors: [], reason: 'youtube blocks embedding' }); return; }
      if (!base) { resolve({ attempted: false, loaded: false, report: null, errors: [], reason: 'no route' }); return; }
      state.frameErrors = state.frameErrors.filter(function (e) { return !e.lab; });
      var previousReport = state.lastRenderReport;
      var iframe = document.createElement('iframe');
      iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-downloads');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.tabIndex = -1;
      iframe.style.cssText = 'position:fixed;left:-10000px;top:0;width:900px;height:640px;border:0;opacity:0;pointer-events:none';
      iframe.title = 'Compatibility lab render probe';
      state.compatLabFrame = iframe;
      var done = false;
      var loaded = false;
      var timer = 0;
      function finish(reason) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { iframe.removeEventListener('load', onLoad); } catch (e) {}
        var errors = state.frameErrors.filter(function (e) { return e.lab; });
        var report = state.lastRenderReport && state.lastRenderReport !== previousReport ? state.lastRenderReport : null;
        try { iframe.src = 'about:blank'; } catch (e) {}
        try { iframe.remove(); } catch (e) {}
        if (state.compatLabFrame === iframe) state.compatLabFrame = null;
        resolve({ attempted: true, loaded: loaded, report: report, errors: errors, reason: reason });
      }
      function onLoad() { loaded = true; setTimeout(function () { finish('load'); }, 700); }
      iframe.addEventListener('load', onLoad);
      timer = setTimeout(function () { finish('timeout'); }, 12000);
      document.body.appendChild(iframe);
      iframe.src = buildProxyUrl(base, target);
    });
  }
  function runCompatibilityLab() {
    if (state.compatLabRunning) return;
    if (state.diagRunning) { showToast('Diagnostics are still running. Wait for the current run.'); return; }
    var tests = compatibilityTargets();
    if (!tests.length) { showToast('No compatibility targets are configured.'); return; }
    state.compatLabRunning = true;
    if ($('compatLabBtn')) $('compatLabBtn').disabled = true;
    var box = $('compatLabBox');
    var out = $('compatLabOutput');
    if (box) box.classList.remove('hidden');
    if (out) out.textContent = 'Running compatibility lab for ' + tests.length + ' controlled destinations…\nEach destination is inspected and HTML pages are loaded in an isolated sandboxed frame.';
    $('diagStatus').textContent = 'Running the website compatibility laboratory…';
    if (state.diagnosticsOpen && box && box.scrollIntoView) { try { box.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
    var reports = [];
    var chain = Promise.resolve();
    tests.forEach(function (test) {
      chain = chain.then(function () {
        var route = routeBaseFor(test.url);
        return fetchInspection(test.url, true).then(function (info) {
          return { test: test, info: info, cls: classifyCompatibilityResult(info, null), error: null, route: route };
        }, function (err) {
          return { test: test, info: null, cls: classifyCompatibilityResult(null, err), error: err, route: route };
        }).then(function (item) {
          var kind = item.info ? item.info.kind : 'unknown';
          if (kind === 'html' && item.route.base) {
            return renderCompatibilityProbe(test.url, item.route.base).then(function (render) { item.render = render; return item; });
          }
          item.render = { attempted: false, loaded: false, report: null, errors: [], reason: 'not applicable' };
          return item;
        });
      }).then(function (item) { reports.push(item); });
    });
    chain.then(function () {
      var lines = [];
      var passed = 0, partial = 0, failed = 0;
      reports.forEach(function (item) {
        var info = item.info;
        var cls = item.cls;
        var render = item.render || {};
        var stateName = cls.state;
        var reason = cls.reason || '';
        var rendered = 'not applicable';
        var jsErrors = 'not applicable';
        if (render.attempted) {
          if (render.report) {
            rendered = (render.report.bodyTextLength > 0 || render.report.elementCount > 1) ? ('yes (' + render.report.bodyTextLength + ' text chars, ' + render.report.elementCount + ' elements, title: ' + (render.report.title || 'none') + ')') : 'empty document';
            if (render.report.bodyTextLength <= 0 && render.report.elementCount <= 1) {
              rendered = 'empty document';
            }
          } else if (render.loaded) {
            rendered = 'not confirmed (load event fired, no shim report)';
          } else {
            rendered = 'no (' + (render.reason || 'no load event') + ')';
          }
          jsErrors = render.errors && render.errors.length ? (render.errors.length + ' (first: ' + render.errors[0].message + (render.errors[0].line ? ' line ' + render.errors[0].line : '') + ')') : '0';
          if (stateName === 'passed' && rendered.indexOf('yes (') !== 0) {
            stateName = 'partial';
            reason = 'Inspection passed, but content rendering was not confirmed in the sandbox frame (' + rendered + ').';
            item.cls = { state: stateName, label: 'Partially compatible', reason: reason };
          }
        } else if (render.reason && render.reason !== 'not applicable') {
          rendered = 'no (' + render.reason + ')';
        }
        if (stateName === 'passed') passed += 1;
        else if (stateName === 'partial' || stateName === 'unsupported' || stateName === 'blocked_upstream') partial += 1;
        else failed += 1;
        var actualRoute = info ? (info.finalUrl || item.test.url) : 'not reached';
        var cacheStatus = info ? (info.cached ? 'HIT' : 'MISS') : 'n/a';
        var elapsed = info && info.timing && info.timing.totalMs != null ? info.timing.totalMs : (info && info.__clientMs != null ? info.__clientMs : 0);
        var mime = info ? (info.mime || '') : '';
        var status = info ? ('upstream HTTP ' + info.status) : 'no response';
        lines.push('[' + item.test.label + '] ' + stateName.toUpperCase() + ' (' + (item.cls.label || stateName) + ')');
        lines.push('  Destination: ' + item.test.url);
        lines.push('  Requested route: ' + (item.route.base ? item.route.route.mode + ' proxy ' + item.route.base : 'unavailable'));
        lines.push('  Actual final URL: ' + actualRoute);
        lines.push('  Proxy status: ' + (item.error ? ((item.error.code || 'client error') + (item.error.message ? ' — ' + item.error.message : '')) : 'ok · inspection through proxy'));
        lines.push('  Upstream status: ' + status);
        lines.push('  MIME type: ' + (mime || 'unknown'));
        lines.push('  Response time: ' + elapsed + ' ms');
        lines.push('  Cache status: ' + cacheStatus);
        lines.push('  Rendered: ' + rendered);
        lines.push('  JavaScript errors: ' + jsErrors);
        lines.push('  Failure reason: ' + (reason || 'none'));
        lines.push('  Compatibility: ' + (info && info.compatibility ? info.compatibility.primary + ' / ' + info.compatibility.status : (info ? info.kind : 'unknown')));
        lines.push('');
        var row = {
          component: 'compat-lab:' + item.test.id, retestable: false,
          tone: stateName === 'passed' ? 'ok' : (stateName === 'partial' || stateName === 'unsupported' || stateName === 'blocked_upstream' ? 'note' : 'fail'),
          test: 'Lab: ' + item.test.label + ' ' + (stateName === 'passed' ? '✓' : stateName === 'partial' ? '◐' : '✗'),
          requested: item.test.url, resolved: actualRoute,
          status: 'lab ' + stateName + ' (' + (item.cls.label || stateName) + ') · ' + status + ' · rendered: ' + rendered + ' · JS errors: ' + (render.attempted && render.errors ? render.errors.length : 'n/a'),
          ms: elapsed, mime: mime, size: info && info.sizeBytes != null ? info.sizeBytes + ' B' : '',
          cache: cacheStatus, redirects: info && info.redirects ? String(info.redirects.length) : '0',
          error: (reason || '') + (render.attempted && render.errors && render.errors.length ? (reason ? ' — ' : '') + 'JS errors: ' + render.errors.map(function (e) { return e.message; }).join('; ') : ''),
          ok: stateName === 'passed', compatibilityState: stateName,
          rendered: rendered, jsErrors: render.attempted && render.errors ? render.errors.length : 'not tested',
          group: 'compatibility', proof: 'live',
          fix: stateName === 'passed' ? 'No action needed for this check.' : stateName === 'unsupported' ? 'Use Open original for unsupported features.' : stateName === 'partial' ? 'Read the render result and limitation; use Open original if content is missing.' : 'Check the failure reason and network route. Upstream blocks and CAPTCHA cannot be bypassed.'
        };
        state.diagRows.push(row);
      });
      if (state.diagRows.length > DIAG_ROWS_MAX) state.diagRows = state.diagRows.slice(-DIAG_ROWS_MAX);
      if (out) out.textContent = lines.join('\n') + 'Summary: ' + reports.length + ' destinations — ' + passed + ' passed, ' + partial + ' partial/unsupported/blocked, ' + failed + ' failed. HTTP 200 alone never counts as passed. Render and JS error checks are sandbox-frame measurements.';
      state.compatLabRunning = false;
      if ($('compatLabBtn')) $('compatLabBtn').disabled = false;
      $('diagStatus').textContent = 'Compatibility lab completed: ' + reports.length + ' destinations (' + passed + ' passed, ' + partial + ' partial/unsupported/blocked, ' + failed + ' failed). Rows were added to the Website compatibility group.';
      renderDiagnostics();
      showToast('Compatibility lab finished');
    }).catch(function (err) {
      state.compatLabRunning = false;
      if ($('compatLabBtn')) $('compatLabBtn').disabled = false;
      if (out) out.textContent = 'Compatibility lab failed: ' + (err && err.message ? err.message : 'unknown error');
      $('diagStatus').textContent = 'Compatibility lab failed: ' + (err && err.message ? err.message : 'unknown error');
      showToast('Compatibility lab failed');
    });
  }

  function buildDiagnosticDescriptors() {
    var tests = normalizeDiagTargets();
    var list = [];
    tests.forEach(function (test) {
      list.push({ key: 'target:' + test.id, group: 'network', run: function () {
        return fetchDiagnostic(test).then(function (row) {
          if (!row.component) row.component = 'target:' + test.id;
          if (row.retestable === undefined) row.retestable = true;
          return row;
        });
      } });
    });
    list.push({ key: 'component:app-shell', group: 'application', run: function () { return Promise.resolve(appShellDiagRow()); } });
    list.push({ key: 'component:storage', group: 'storage', run: function () { return Promise.resolve(storageDiagRow()); } });
    list.push({ key: 'component:storage-quota', group: 'storage', run: function () { return storageQuotaDiagRow(); } });
    list.push({ key: 'component:navigation', group: 'application', run: function () { return Promise.resolve(navigationDiagRow()); } });
    list.push({ key: 'component:navigation-compat', group: 'browser', run: function () { return Promise.resolve(navigationCompatDiagRow()); } });
    list.push({ key: 'component:backend', group: 'backend', run: function () { return backendDiagRow(); } });
    list.push({ key: 'component:suggest', group: 'backend', run: function () { return suggestDiagRow(); } });
    list.push({ key: 'component:dns', group: 'network', run: function () { return dnsDiagRow(); } });
    list.push({ key: 'component:cache', group: 'proxy', run: function () { return cacheDiagRow(); } });
    list.push({ key: 'component:proxy-policy', group: 'proxy', run: function () { return proxyPolicyDiagRow(); } });
    list.push({ key: 'component:proxy-shim', group: 'proxy', run: function () { return proxyShimDiagRow(); } });
    list.push({ key: 'component:login-sessions', group: 'proxy', run: function () { return Promise.resolve(cookieSessionDiagRow()); } });
    list.push({ key: 'component:proxy-rewrite', group: 'proxy', run: function () { return proxyRewriteDiagRow(); } });
    list.push({ key: 'component:websocket', group: 'browser', run: function () { return Promise.resolve(websocketDiagRow()); } });
    list.push({ key: 'component:webgl', group: 'browser', run: function () { return Promise.resolve(webglRow()); } });
    list.push({ key: 'component:worker', group: 'browser', run: function () { return workerDiagRow(); } });
    list.push({ key: 'component:webrtc', group: 'browser', run: function () { return webrtcRow(); } });
    list.push({ key: 'component:webrtc-ice', group: 'browser', run: function () { return Promise.resolve(webRtcIceDiagRow()); } });
    list.push({ key: 'component:drm-eme', group: 'browser', run: function () { return drmEmeDiagRow(); } });
    list.push({ key: 'component:indexeddb', group: 'storage', run: function () { return indexedDbDiagRow(); } });
    list.push({ key: 'component:fullscreen', group: 'browser', run: function () { return Promise.resolve(fullscreenDiagRow()); } });
    list.push({ key: 'component:gamepad', group: 'browser', run: function () { return Promise.resolve(gamepadDiagRow()); } });
    list.push({ key: 'component:media', group: 'browser', run: function () { return Promise.resolve(mediaDiagRow()); } });
    list.push({ key: 'component:serviceworker', group: 'browser', run: function () { return Promise.resolve(serviceWorkerDiagRow()); } });
    list.push({ key: 'component:browser-compat', group: 'browser', run: function () { return Promise.resolve(browserCompatDiagRow()); } });
    list.push({ key: 'component:warp', group: 'warp', run: function () { return warpDiagRow(); } });
    compatibilityTargets().forEach(function (test) {
      list.push({ key: 'compat:' + test.id, group: 'compatibility', run: function () { return compatibilityDiagRow(test); } });
    });
    ['redirect', 'tls', 'binary-stream', 'size-limit', 'session-isolation', 'cookie-limits', 'webauthn', 'native', 'transport-http', 'transport-wisp', 'transport-epoxy', 'transport-libcurl', 'engine-js', 'engine-wasm', 'graphics-webgl'].forEach(function (kind) {
      var group = 'security';
      if (kind === 'webauthn' || kind === 'native' || kind === 'graphics-webgl') group = 'browser';
      else if (kind === 'binary-stream' || kind === 'size-limit' || kind.indexOf('transport-') === 0 || kind.indexOf('engine-') === 0) group = 'proxy';
      list.push({ key: 'component:audit-' + kind, group: group, run: function () { return auditDiagRow(kind); } });
    });
    securityDiagSpecs().forEach(function (spec) {
      list.push({ key: spec.component, group: 'security', run: function () { return securityBlockDiagRow(spec); } });
    });
    return list;
  }

  function redactDiagnosticText(value) {
    var text = String(value == null ? '' : value);
    // Credentials in URLs (proxy site tokens, OAuth/session query params) and well-known secrets.
    text = text.replace(/([?&](?:__ps|__ref|token|access_token|refresh_token|id_token|oauth_token|oauth_verifier|auth_token|auth|authorization|key|api_key|api-key|apikey|secret|secret_key|client_secret|password|passwd|sig|signature|session|sessionid|sid|cookie|code|ticket|jwt|assertion|saml|samlresponse|x-amz-security-token|x-amz-signature|x-amz-credential|remember|otp|mfa)=)[^&#\s]*/gi, '$1[redacted]');
    text = text.replace(/(cm_proxy_session=)[^;\s,&]+/gi, '$1[redacted]');
    text = text.replace(/((?:set-)?cookie\s*:\s*)[^\r\n]+/gi, '$1[redacted]');
    text = text.replace(/((?:proxy-)?authorization\s*:\s*)[^\r\n]+/gi, '$1[redacted]');
    text = text.replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]{6,}/g, 'Bearer [redacted]');
    text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g, '[jwt]');
    text = text.replace(/(WEB_PROXY_SESSION_SECRET\s*[=:]\s*)\S+/g, '$1[redacted]');
    text = text.replace(/(\b(?:https?|wss?|turn|turns):\/\/)[^\/\s@]+@/gi, '$1[redacted]@');
    // Redact any remaining long opaque token-like query value under an unknown parameter name.
    text = text.replace(/([?&][A-Za-z0-9_.~-]+=)([A-Za-z0-9._~+/-]{20,})/g, '$1[redacted]');
    // Omit resolved IPv4/IPv6 addresses (private or public) from UI and exports.
    text = text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]');
    text = text.replace(/\[[0-9a-f:]+\]/gi, function (m) { return m.indexOf(':') >= 0 ? '[ipv6]' : m; });
    text = text.replace(/\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{0,4}\b/gi, '[ipv6]');
    return text;
  }
  function redactDiagnosticValue(value, depth) {
    if (depth > 8) return '[omitted]';
    if (typeof value === 'string') return redactDiagnosticText(value);
    if (Array.isArray(value)) return value.map(function (item) { return redactDiagnosticValue(item, depth + 1); });
    if (value && typeof value === 'object') {
      var out = {};
      Object.keys(value).forEach(function (key) {
        if (/^(?:authorization|proxy-authorization|cookie|cookies|set-cookie|x-cm-proxy-site|x-warp-gateway-token|x-api-key|apikey|api_key|token|access_token|refresh_token|id_token|jwt|assertion|secret|sessionSecret|clientSecret|password|credential|credentials|turnCredential|turnUsername)$/i.test(key)) return;
        out[key] = redactDiagnosticValue(value[key], depth + 1);
      });
      return out;
    }
    return value;
  }
  function diagnosticsLogText() {
    var lines = [];
    lines.push('Code Maths Web Proxy diagnostics');
    lines.push('Proxy version: ' + ((state.health && state.health.version) || 'unknown') + ' · groups: ' + DIAG_GROUPS.length);
    lines.push('Proof labels: live = measured request; mocked = deterministic test fixture; inferred = capability/indirect evidence; capability = browser API detection only; unsupported = feature not supported by this proxy.');
    lines.push('Log exported: ' + new Date().toISOString());
    lines.push('Backend: ' + endpoint() + ' · ' + (state.backendOnline ? 'online' : 'offline'));
    if (state.health) lines.push('Backend version: ' + (state.health.version || 'unknown') + ' · policy=' + ((state.health.policy && state.health.policy.mode) || 'unknown') + ' · rateLimit=' + ((state.health.rateLimit && state.health.rateLimit.limitPerMinute) || 'unknown/minute'));
    lines.push('Technology status: ' + [['techHttp', 'HTTP transport'], ['techTransports', 'Wisp/Epoxy/Libcurl'], ['techWasm', 'WASM rewriter'], ['techJs', 'JS fallback/production'], ['techWebgl', 'WebGL/GPU'], ['techWorkers', 'Workers'], ['techSw', 'Service Workers'], ['techStreaming', 'Streaming']].map(function (pair) { var el = $(pair[0]); return pair[1] + ': ' + (el ? el.textContent : 'unknown'); }).join(' | '));
    if (state.techResults && state.techResults.wasm) lines.push('WASM self-test result: ' + JSON.stringify({ engine: state.techResults.wasm.engine, wasm: state.techResults.wasm.wasm, ok: state.techResults.wasm.ok, module: state.techResults.wasm.module, fixtures: state.techResults.wasm.fixtures, benchmark: state.techResults.wasm.benchmark }).slice(0, 1200));
    if (state.techResults && state.techResults.gpu) lines.push('Graphics diagnostics result: ' + JSON.stringify({ summary: state.techResults.gpu.summary, checkedAt: state.techResults.gpu.checkedAt }).slice(0, 600));
    if (state.lastInspect) lines.push('Last inspection: ' + (state.lastInspect.finalUrl || state.lastInspect.requestedUrl) + ' · ' + (state.lastInspect.compatibility ? state.lastInspect.compatibility.primary + ' (' + state.lastInspect.compatibility.status + ')' : state.lastInspect.kind));
    lines.push('Status: ' + $('diagStatus').textContent);
    lines.push('Note: School MDM, Securly, LGfL, DNS filtering and DPI are not bypassed.');
    lines.push('Columns: Test | Requested | Resolved | Status | Time | MIME | Size | Cache | Redirects | Error/likely cause | Proof | Group | Suggested fix');
    lines.push('---');
    state.diagRows.forEach(function (row) {
      lines.push([row.test, row.requested, row.resolved, row.status, row.ms + ' ms', row.mime, row.size, row.cache, row.redirects, row.error || '', row.proof || 'inferred', row.group || 'network', row.fix || ''].join(' | '));
    });
    return redactDiagnosticText(lines.join('\n'));
  }
  function allowlistReportText() {
    var lines = [];
    var backendHost = '';
    try { backendHost = new URL(endpoint()).hostname; } catch (e) {}
    var pageHost = location.hostname || '';
    var seen = {};
    var services = Array.isArray(CFG.allowlistServices) ? CFG.allowlistServices.slice() : [];
    function localHost(host) { return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'; }
    if (backendHost && !localHost(backendHost) && !services.some(function (s) { return (s.hosts || []).indexOf(backendHost) !== -1; })) {
      services.unshift({ service: 'Current proxy backend', hosts: [backendHost], reason: 'Backend endpoint: ' + endpoint(), required: true });
    }
    lines.push('CODE MATHS — WEB PROXY 13.6 SCHOOL / MANAGED-NETWORK ALLOWLIST REPORT');
    lines.push('Generated: ' + new Date().toISOString());
    lines.push('Page: ' + location.origin + location.pathname);
    lines.push('Proxy backend: ' + endpoint() + ' (' + (state.backendOnline ? 'online' : 'offline') + ')');
    lines.push('Backend version: ' + ((state.health && state.health.version) || 'unknown') + ' · routing mode: ' + (state.warp.mode || 'normal'));
    if (pageHost && !localHost(pageHost)) lines.push('Site host on this device: ' + pageHost);
    lines.push('');
    lines.push('PURPOSE');
    lines.push('This report lists legitimate hostnames and services that Code Maths needs when a school or managed-network administrator permits them. It does not bypass Apple MDM, global HTTP proxy, Securly, LGfL, DNS filtering, DPI, TLS inspection, Safari restrictions or any other network control. Do not change DNS, install certificates, remove MDM profiles or disable security software to force it to work.');
    lines.push('');
    lines.push('WHAT TO ALLOW (HTTPS 443 unless stated)');
    services.forEach(function (svc) {
      var hosts = Array.isArray(svc.hosts) ? svc.hosts : [];
      var fresh = hosts.filter(function (h) { return h && !seen[String(h).toLowerCase()]; });
      if (!fresh.length) return;
      fresh.forEach(function (h) { seen[String(h).toLowerCase()] = true; });
      lines.push('[' + (svc.required ? 'REQUIRED' : 'OPTIONAL') + '] ' + svc.service);
      fresh.forEach(function (h) { lines.push('  - ' + h); });
      if (svc.reason) lines.push('  Why: ' + svc.reason);
    });
    lines.push('');
    lines.push('DIAGNOSTIC TARGET HOSTS');
    (normalizeDiagTargets() || []).forEach(function (t) {
      try {
        var h = new URL(t.url).hostname;
        if (!seen[h.toLowerCase()]) { seen[h.toLowerCase()] = true; lines.push('  - ' + h + ' (' + t.label + ')'); }
      } catch (e) {}
    });
    lines.push('');
    lines.push('PAGE TARGETS VISITED THROUGH THE PROXY');
    lines.push('  Any public website the user chooses to open through /api/web must also be permitted by the school filter if it is currently blocked. Check the blocked address shown in the proxy error card.');
    lines.push('');
    lines.push('CURRENT OBSERVED FAILURES');
    var failed = state.diagRows.filter(function (r) { return !r.ok && r.error; }).slice(-12);
    if (!failed.length) lines.push('  None recorded in this tab. Run Diagnostics for fresh results.');
    else failed.forEach(function (r) { lines.push('  - [' + (r.group || 'network') + '] ' + r.test + ' · ' + r.status + ' · ' + String(r.error).slice(0, 320)); });
    lines.push('');
    lines.push('DEVICE / BROWSER NOTES');
    try {
      var st = storageState();
      lines.push('  Storage: localStorage=' + (st.local ? 'works' : 'blocked') + ', sessionStorage=' + (st.session ? 'works' : 'blocked') + ', IndexedDB=' + (st.indexedDB ? 'present' : 'unavailable'));
    } catch (e) {}
    lines.push('  User agent: ' + String(navigator.userAgent || 'unknown'));
    lines.push('  If the site or backend is blocked before this page loads, ask the administrator to allow the hosts above and test again on the managed iPad.');
    lines.push('');
    lines.push('WHAT THIS PROXY CANNOT DO');
    lines.push('  Login sessions require WEB_PROXY_SESSION_SECRET and stay host-isolated in one encrypted browser session cookie. WebSockets need a long-running gateway; WebRTC media uses STUN/TURN directly, with optional coturn UDP relay; DRM/EME is passthrough only and never decrypted or bypassed; service workers need the isolated site-origin gateway. CAPTCHAs, paywalls, MDM controls and provider network blocks are never bypassed.');
    lines.push('');
    lines.push('NEXT STEPS FOR THE ADMINISTRATOR');
    lines.push('  1. Allow the REQUIRED hosts first, then the needed OPTIONAL app hosts.');
    lines.push('  2. Permit WebSockets only if a site needs them. WebSockets require the separately hosted long-running gateway, not Netlify Functions.');
    lines.push('  3. Do not disable certificate checks. If TLS inspection is enabled, allow the Code Maths hosts explicitly.');
    lines.push('  4. If Safari/MDM web-content filtering blocks the site, allow the category or URL in the management console.');
    return redactDiagnosticText(lines.join('\n'));
  }
  function showAllowlistReport() {
    var box = $('allowlistBox');
    var out = $('allowlistOutput');
    if (!box || !out) return;
    out.textContent = allowlistReportText();
    box.classList.remove('hidden');
    if (state.diagnosticsOpen && box.scrollIntoView) { try { box.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
  }
  function copyAllowlistReport() {
    var text = allowlistReportText();
    showAllowlistReport();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { showToast('Allowlist report copied'); }, function () { fallbackCopyText(text, 'Allowlist report copied', 'Clipboard access was blocked'); });
    } else fallbackCopyText(text, 'Allowlist report copied', 'Clipboard access was blocked');
  }
  function downloadAllowlistReport() {
    var text = allowlistReportText();
    showAllowlistReport();
    try {
      var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'code-maths-school-allowlist-' + new Date().toISOString().slice(0, 10) + '.txt';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      showToast('Allowlist report downloaded');
    } catch (e) { showToast('Download was blocked. Use Copy allowlist report.'); }
  }
  function fallbackCopyText(text, okMessage, failMessage) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var copied = document.execCommand('copy');
      ta.remove();
      showToast(copied ? okMessage : failMessage);
    } catch (e) { showToast(failMessage); }
  }
  function copyDiagnosticsLogs() {
    var text = diagnosticsLogText();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { showToast('Diagnostics logs copied'); }, function () { fallbackCopyText(text, 'Diagnostics logs copied', 'Clipboard access was blocked'); });
    } else {
      fallbackCopyText(text, 'Diagnostics logs copied', 'Clipboard access was blocked');
    }
  }
  function clearDiagnosticsLogs() {
    state.diagRows = [];
    state.diagDescriptors = {};
    state.diagSnapshots = [];
    try { sessionStorage.removeItem(DIAG_SNAPSHOT_KEY); } catch (e) {}
    renderDiagnostics();
    var box = $('inspectBox');
    if (box) box.classList.add('hidden');
    var out = $('inspectOutput');
    if (out) out.textContent = '';
    var compareBox = $('diagCompareBox');
    if (compareBox) compareBox.classList.add('hidden');
    var labBox = $('compatLabBox');
    if (labBox) labBox.classList.add('hidden');
    var labOut = $('compatLabOutput');
    if (labOut) labOut.textContent = '';
    $('diagStatus').textContent = 'Diagnostics logs cleared.';
    showToast('Diagnostics logs cleared');
  }
  function exportDiagnostics() {
    var payload = {
      exportedAt: new Date().toISOString(),
      proxyVersion: (state.health && state.health.version) || '',
      endpoint: endpoint(),
      backendOnline: state.backendOnline,
      routing: { warpEnabled: state.warp.enabled, mode: state.warp.mode, activeRoute: state.activeRoute },
      currentUrl: currentUrl(),
      status: $('diagStatus').textContent,
      health: state.health,
      lastInspection: state.lastInspect || null,
      allowlistReport: allowlistReportText(),
      warpIntegration: warpIntegrationState(),
      lastRenderReport: state.lastRenderReport || null,
      frameErrors: state.frameErrors.slice(),
      snapshots: state.diagSnapshots.slice(),
      rows: state.diagRows,
      groups: DIAG_GROUPS.slice()
    };
    var safePayload = redactDiagnosticValue(payload, 0);
    var blob = new Blob([JSON.stringify(safePayload, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'code-maths-proxy-diagnostics-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    showToast('Diagnostics exported');
  }
  function retestFailedComponents() {
    if (state.diagRunning) return;
    var failedKeys = [];
    var seen = {};
    state.diagRows.forEach(function (row) {
      if (row && row.retestable && row.ok === false && row.component && !seen[row.component]) {
        seen[row.component] = true;
        failedKeys.push(row.component);
      }
    });
    if (!failedKeys.length) {
      $('diagStatus').textContent = 'No retestable failed components in the current diagnostics log.';
      showToast('No failed components to retest');
      return;
    }
    var descriptors = buildDiagnosticDescriptors();
    var targets = descriptors.filter(function (d) { return seen[d.key]; });
    if (!targets.length) {
      $('diagStatus').textContent = 'No failed components could be matched to a retest.';
      showToast('No failed components to retest');
      return;
    }
    state.diagRunning = true;
    $('runDiagBtn').disabled = true;
    $('retestFailedBtn').disabled = true;
    $('diagStatus').textContent = 'Retesting ' + targets.length + ' failed component' + (targets.length === 1 ? '' : 's') + '…';
    Promise.all(targets.map(function (d) { return d.run(); })).then(function (rows) {
      var replaced = {};
      rows.forEach(function (row) { if (!row.component) row.component = ''; replaced[row.component] = row; });
      var used = {};
      state.diagRows = state.diagRows.map(function (row) {
        if (row && row.retestable && row.ok === false && replaced[row.component]) {
          used[row.component] = true;
          return replaced[row.component];
        }
        return row;
      });
      rows.forEach(function (row) { if (!used[row.component]) state.diagRows.push(row); });
      if (state.diagRows.length > DIAG_ROWS_MAX) state.diagRows = state.diagRows.slice(-DIAG_ROWS_MAX);
      var passed = rows.filter(function (r) { return r.ok; }).length;
      state.diagRunning = false;
      $('runDiagBtn').disabled = false;
      $('retestFailedBtn').disabled = false;
      renderDiagnostics();
      $('diagStatus').textContent = 'Retested ' + rows.length + ' failed component' + (rows.length === 1 ? '' : 's') + ' (' + passed + ' now passed, ' + (rows.length - passed) + ' still failing).';
    }).catch(function (err) {
      state.diagRunning = false;
      $('runDiagBtn').disabled = false;
      $('retestFailedBtn').disabled = false;
      $('diagStatus').textContent = 'Retest failed: ' + (err && err.message ? err.message : 'unknown error');
    });
  }

  function rowClass(row) {
    // A health-derived (inferred) configuration check is never shown as a green pass.
    if (row.ok && row.proof === 'inferred') return 'note';
    return row.tone === 'ok' ? 'ok' : row.tone === 'fail' ? 'fail' : row.tone === 'note' ? 'note' : (row.ok ? 'ok' : (/design limit|Upstream website|Inferred only:|Capability detected only:|not tested/i.test(row.error || '') ? 'note' : 'fail'));
  }
  function renderDiagSummary() {
    var el = $('diagSummary');
    if (!el) return;
    var counts = { ok: 0, fail: 0, note: 0, live: 0, inferred: 0, mocked: 0, capability: 0, unsupported: 0 };
    state.diagRows.forEach(function (row) {
      var cls = rowClass(row);
      counts[cls] = (counts[cls] || 0) + 1;
      var proof = row.proof || 'inferred';
      counts[proof] = (counts[proof] || 0) + 1;
    });
    var groupLabels = { application: 'Application', backend: 'Backend', proxy: 'Proxy', browser: 'Browser', network: 'Network', compatibility: 'Compatibility', storage: 'Storage', warp: 'WARP', security: 'Security' };
    var groupText = DIAG_GROUPS.map(function (g) {
      var n = state.diagRows.filter(function (row) { return (row.group || 'network') === g; }).length;
      return '<span class="diag-summary-card"><strong>' + n + '</strong>' + (groupLabels[g] || g) + '</span>';
    }).join('');
    el.innerHTML = '<span class="diag-summary-card ok"><strong>' + counts.ok + '</strong>passed</span>' +
      '<span class="diag-summary-card fail"><strong>' + counts.fail + '</strong>failed</span>' +
      '<span class="diag-summary-card note"><strong>' + counts.note + '</strong>notes / limits</span>' +
      '<span class="diag-summary-card"><strong>' + counts.live + '</strong>live</span>' +
      '<span class="diag-summary-card"><strong>' + counts.inferred + '</strong>inferred</span>' +
      '<span class="diag-summary-card"><strong>' + counts.mocked + '</strong>mocked</span>' +
      '<span class="diag-summary-card"><strong>' + counts.capability + '</strong>capability</span>' +
      '<span class="diag-summary-card"><strong>' + counts.unsupported + '</strong>unsupported</span>' + groupText;
    var buttons = document.querySelectorAll('#diagGroups [data-diag-group]');
    for (var i = 0; i < buttons.length; i++) buttons[i].setAttribute('aria-pressed', buttons[i].getAttribute('data-diag-group') === state.diagFilter ? 'true' : 'false');
  }
  function renderDiagnostics() {
    var body = $('diagnosticsBody');
    if (!body) return;
    renderDiagSummary();
    if (!state.diagRows.length) {
      body.innerHTML = '<tr><td colspan="13" class="note">No requests recorded yet. Run all tests or open a website.</td></tr>';
      return;
    }
    var filter = state.diagFilter || 'all';
    var rows = state.diagRows.slice().reverse().filter(function (row) { return filter === 'all' || (row.group || 'network') === filter; });
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="13" class="note">No diagnostics rows in the ' + esc(filter) + ' group yet. Run all tests or select All.</td></tr>';
      return;
    }
    body.innerHTML = rows.map(function (row) {
      var cls = rowClass(row);
      var proof = String(row.proof || 'inferred').toLowerCase();
      var group = String(row.group || 'network').toLowerCase();
      var fix = row.fix || (cls === 'ok' ? 'No action needed for this check.' : 'Review the error details and retry.');
      return '<tr data-group="' + escAttr(group) + '" data-proof="' + escAttr(proof) + '" data-compat-state="' + escAttr(row.compatibilityState || '') + '">' +
        '<td class="' + cls + '">' + esc(row.test) + '</td>' +
        '<td>' + esc(redactDiagnosticText(row.requested)) + '</td>' +
        '<td>' + esc(row.component === 'component:warp' ? String(row.resolved || '') : redactDiagnosticText(row.resolved)) + '</td>' +
        '<td>' + esc(redactDiagnosticText(row.status)) + '</td>' +
        '<td>' + esc(row.ms + ' ms') + '</td>' +
        '<td>' + esc(row.mime) + '</td>' +
        '<td>' + esc(row.size) + '</td>' +
        '<td>' + esc(row.cache) + '</td>' +
        '<td>' + esc(row.redirects) + '</td>' +
        '<td class="' + cls + '">' + esc(redactDiagnosticText(row.error)) + '</td>' +
        '<td><span class="proof-badge" data-proof="' + escAttr(proof) + '">' + esc(proof) + '</span></td>' +
        '<td>' + esc(group) + '</td>' +
        '<td>' + esc(fix) + '</td>' +
      '</tr>';
    }).join('');
  }

  function loadDiagSnapshots() {
    try {
      var saved = JSON.parse(sessionStorage.getItem(DIAG_SNAPSHOT_KEY) || '[]');
      if (Array.isArray(saved)) {
        state.diagSnapshots = saved.filter(function (s) { return s && Array.isArray(s.rows); }).slice(-DIAG_SNAPSHOTS_MAX);
      }
    } catch (e) { state.diagSnapshots = []; }
  }
  function saveDiagSnapshots() {
    try { sessionStorage.setItem(DIAG_SNAPSHOT_KEY, JSON.stringify(state.diagSnapshots.slice(-DIAG_SNAPSHOTS_MAX))); } catch (e) {}
  }
  function snapshotRows(rows, group) {
    var snap = {
      at: Date.now(),
      group: group || 'all',
      rows: rows.map(function (row) {
        return {
          component: row.component || row.test || '',
          test: row.test || '',
          ok: Boolean(row.ok),
          group: row.group || 'network',
          proof: row.proof || 'inferred',
          status: redactDiagnosticText(row.status || '').slice(0, 240),
          error: redactDiagnosticText(String(row.error || '')).slice(0, 240)
        };
      })
    };
    state.diagSnapshots.push(snap);
    if (state.diagSnapshots.length > DIAG_SNAPSHOTS_MAX) state.diagSnapshots = state.diagSnapshots.slice(-DIAG_SNAPSHOTS_MAX);
    saveDiagSnapshots();
  }
  function renderDiagCompare() {
    var box = $('diagCompareBox');
    var out = $('diagCompareOutput');
    if (!box || !out) return;
    box.classList.remove('hidden');
    var snaps = state.diagSnapshots;
    if (snaps.length < 2) {
      out.textContent = 'Need two completed runs to compare. Completed runs stored: ' + snaps.length + ' of ' + DIAG_SNAPSHOTS_MAX + '. Run all tests (or a group) again and select Compare runs.';
      return;
    }
    var prev = snaps[snaps.length - 2];
    var latest = snaps[snaps.length - 1];
    var prevMap = {};
    prev.rows.forEach(function (r) { prevMap[r.component] = r; });
    var latestMap = {};
    latest.rows.forEach(function (r) { latestMap[r.component] = r; });
    var lines = [];
    lines.push('Comparing latest run ' + new Date(latest.at).toLocaleString() + ' (' + latest.group + ', ' + latest.rows.length + ' checks) with previous run ' + new Date(prev.at).toLocaleString() + ' (' + prev.group + ', ' + prev.rows.length + ' checks).');
    var changed = 0, added = 0, removed = 0;
    latest.rows.forEach(function (r) {
      var old = prevMap[r.component];
      if (!old) { added += 1; lines.push('+ NEW     ' + r.test + ' · ' + r.status); return; }
      if (old.ok !== r.ok) {
        changed += 1;
        lines.push((r.ok ? '↑ FIXED   ' : '↓ BROKE   ') + r.test + ' · ' + (old.ok ? 'passed' : 'failed') + ' → ' + (r.ok ? 'passed' : 'failed') + (r.status ? ' · ' + r.status : ''));
      }
    });
    prev.rows.forEach(function (r) {
      if (!latestMap[r.component]) { removed += 1; lines.push('- REMOVED ' + r.test); }
    });
    lines.push('Summary: ' + changed + ' status change' + (changed === 1 ? '' : 's') + ', ' + added + ' new, ' + removed + ' removed. ' + (changed === 0 && added === 0 && removed === 0 ? 'No pass/fail changes between these runs.' : ''));
    if (changed === 0 && added === 0 && removed === 0) lines.push('Identical pass/fail results. Compare status text or error details in the table for slower timing or new error text.');
    out.textContent = lines.join('\n');
  }
  function runDiagnostics(group) {
    if (state.diagRunning) return;
    var tests = normalizeDiagTargets();
    if (!tests.length) { showToast('No diagnostic targets are configured.'); return; }
    var allDescriptors = buildDiagnosticDescriptors();
    var selectedGroup = group && group !== 'all' ? group : '';
    var descriptors = selectedGroup ? allDescriptors.filter(function (d) { return d.group === selectedGroup; }) : allDescriptors;
    if (!descriptors.length) { showToast('No checks are available in the ' + selectedGroup + ' group.'); return; }
    state.diagDescriptors = {};
    allDescriptors.forEach(function (d) { state.diagDescriptors[d.key] = d; });
    state.diagRunning = true;
    $('runDiagBtn').disabled = true;
    $('retestFailedBtn').disabled = true;
    $('runGroupBtn').disabled = true;
    $('diagStatus').textContent = 'Running ' + descriptors.length + ' checks' + (selectedGroup ? ' in the ' + selectedGroup + ' group' : ' in 9 groups: ' + tests.length + ' live proxy targets, application shell, backend health/suggestions, proxy headers/shim/rewrite/cache, DNS/inspection, browser capabilities, website compatibility, storage, security checks and a WARP gateway check') + '…';
    Promise.all(descriptors.map(function (d) { return d.run(); })).then(function (rows) {
      rows.forEach(function (row) {
        if (!row.component) row.component = '';
        state.diagRows.push(row);
      });
      if (state.diagRows.length > DIAG_ROWS_MAX) state.diagRows = state.diagRows.slice(-DIAG_ROWS_MAX);
      snapshotRows(rows, selectedGroup || 'all');
      var passed = rows.filter(function (r) { return r.ok; }).length;
      var browserChecks = rows.filter(function (r) { return r.group === 'browser'; }).length;
      var appChecks = rows.filter(function (r) { return r.group === 'application'; }).length;
      $('diagStatus').textContent = 'Completed ' + rows.length + ' checks' + (selectedGroup ? ' in the ' + selectedGroup + ' group' : '') + ' (' + passed + ' passed). ' + (tests.length + 1) + ' were live HTTP requests through the selected proxy route; the rest were backend, DNS/inspection, cache, ' + browserChecks + ' browser capability checks, ' + appChecks + ' application checks and 1 WARP gateway health check. Proof labels show live, mocked, inferred, capability or unsupported; review each row for proxy errors versus upstream website restrictions.';
      state.diagRunning = false;
      $('runDiagBtn').disabled = false;
      $('retestFailedBtn').disabled = false;
      $('runGroupBtn').disabled = false;
      renderDiagnostics();
    }).catch(function (err) {
      state.diagRunning = false;
      $('runDiagBtn').disabled = false;
      $('retestFailedBtn').disabled = false;
      $('runGroupBtn').disabled = false;
      $('diagStatus').textContent = 'Diagnostics run failed: ' + (err && err.message ? err.message : 'unknown error');
      showToast('Diagnostics run failed');
    });
  }

  function probeCurrentPage() {
    var current = currentUrl();
    if (!current) { showToast('Open a page first.'); return; }
    var route = resolvedProxyBase(current);
    if (!route.base) { showToast('This page has no available proxy route. Check WARP settings.'); return; }
    var base = (state.activeProxyBase && (!state.activeRoute || state.activeRoute === route.mode)) ? state.activeProxyBase : route.base;
    var started = performance.now();
    fetch(buildProxyUrl(base, current), { method: 'HEAD', cache: 'no-store', mode: 'cors', credentials: 'omit' })
      .then(function (res) {
        var row = rowFromHeaders(current, res, Math.round(performance.now() - started), { label: 'Probe current page', cache: 'BYPASS' });
        row.component = 'component:probe';
        row.retestable = false;
        state.diagRows.push(row);
        if (state.diagRows.length > DIAG_ROWS_MAX) state.diagRows = state.diagRows.slice(-DIAG_ROWS_MAX);
        $('diagStatus').textContent = 'Probed ' + current + ' with a HEAD request.';
        renderDiagnostics();
      })
      .catch(function (err) {
        var meta = browserReachFailureMeta();
        state.diagRows.push({ component: 'component:probe', retestable: false, test: 'Probe current page ✗', requested: current, resolved: '', status: 'network error', ms: Math.round(performance.now() - started), mime: '', size: '', cache: '', redirects: '', error: 'Probe failed: ' + (err && err.message ? err.message : 'network error') + ' — Likely cause: ' + meta.cause, ok: false, tone: 'fail', group: 'network', proof: 'inferred', fix: meta.fix });
        renderDiagnostics();
      });
  }

  function openDiagnostics() {
    state.diagnosticsOpen = true;
    if (state.activeTab !== 'browse') deactivateAppTab();
    hideSuggestPanel();
    hideCompatBanner();
    state.diagPrevFrame = $('frame').classList.contains('show');
    state.diagPrevStage = !$('stage').classList.contains('hidden');
    if ($('nativePanel')) $('nativePanel').classList.add('hidden');
    $('frame').classList.remove('show');
    $('stage').classList.add('hidden');
    $('diagnosticsPanel').classList.remove('hidden');
    $('diagnosticsBtn').classList.add('active');
    renderTechStatus();
    renderDiagnostics();
  }
  function closeDiagnostics() {
    if (!state.diagnosticsOpen) return;
    state.diagnosticsOpen = false;
    $('diagnosticsPanel').classList.add('hidden');
    $('diagnosticsBtn').classList.remove('active');
    if (state.browseMode === 'native') {
      $('stage').classList.add('hidden');
      $('frame').classList.remove('show');
      renderModeUi();
      return;
    }
    if (state.diagPrevFrame && state.current) {
      $('frame').classList.add('show');
      $('stage').classList.add('hidden');
    } else if (state.current) {
      $('stage').classList.add('hidden');
      $('frame').classList.add('show');
    } else {
      $('stage').classList.remove('hidden');
    }
    if (state.current) detectPageCompatibility(state.current.url);
  }

  // Wiring
  $('omniboxForm').addEventListener('submit', function (e) { e.preventDefault(); submitRaw($('addressInput').value); });
  $('homeForm').addEventListener('submit', function (e) { e.preventDefault(); submitRaw($('homeInput').value); });
  $('addressInput').addEventListener('input', function () {
    renderSuggestPanel();
    requestSearchSuggestions(this.value);
  });
  $('addressInput').addEventListener('focus', function () { renderSuggestPanel(); });
  $('addressInput').addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { $('addressInput').value = ''; hideSuggestPanel(); }
    else if (e.key === 'ArrowDown') {
      var first = document.querySelector('#suggestPanel .suggest-item');
      if (first) { e.preventDefault(); first.focus(); }
    } else if (e.key === 'ArrowUp') {
      var items = document.querySelectorAll('#suggestPanel .suggest-item');
      if (items.length) { e.preventDefault(); items[items.length - 1].focus(); }
    }
  });
  $('pageTabList').addEventListener('keydown', function (e) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    var tabs = Array.prototype.slice.call(document.querySelectorAll('#pageTabList .page-tab'));
    if (!tabs.length) return;
    var idx = tabs.indexOf(document.activeElement);
    if (idx === -1) return;
    e.preventDefault();
    var next = e.key === 'ArrowRight' ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
    tabs[next].focus();
    switchPageTab(tabs[next].getAttribute('data-page-tab'));
  });
  $('suggestPanel').addEventListener('mousedown', function (e) { e.preventDefault(); });
  $('suggestPanel').addEventListener('click', function (e) {
    if (e.target.closest('#suggestClearBtn')) { clearSearchHistory(); return; }
    var item = e.target.closest('[data-suggest]');
    if (!item) return;
    var value = item.getAttribute('data-suggest') || '';
    $('addressInput').value = value;
    submitRaw(value);
  });
  document.addEventListener('click', function (e) {
    if (!(e.target instanceof Element) || !e.target.closest('.omnibox')) hideSuggestPanel();
  });
  $('clearHomeHistoryBtn').addEventListener('click', clearSearchHistory);
  $('clearHomeBookmarksBtn').addEventListener('click', function () { clearBookmarks(false); });
  if ($('clearSearchHistorySettings')) $('clearSearchHistorySettings').addEventListener('click', clearSearchHistory);
  if ($('clearBookmarksSettings')) $('clearBookmarksSettings').addEventListener('click', function () { clearBookmarks(false); refreshStorageNote(); });
  if ($('homeDiagnosticsBtn')) $('homeDiagnosticsBtn').addEventListener('click', function () { openDiagnostics(); });
  if ($('homeAllowlistBtn')) $('homeAllowlistBtn').addEventListener('click', function () { openDiagnostics(); showAllowlistReport(); });
  var appTabButtons = document.querySelectorAll('#appTabs [data-app-tab]');
  for (var ati = 0; ati < appTabButtons.length; ati++) {
    appTabButtons[ati].addEventListener('click', function () {
      var name = this.getAttribute('data-app-tab');
      if (name === 'browse') { closeAppPanel(); return; }
      if (state.diagnosticsOpen) closeDiagnostics();
      selectAppTab(name);
    });
  }
  $('newBtn').addEventListener('click', function () { newPageTab(''); });
  $('duplicateBtn').addEventListener('click', duplicatePageTab);
  $('restorePageTabBtn').addEventListener('click', restoreClosedPageTab);
  $('appReloadBtn').addEventListener('click', reloadActiveApp);
  $('appDuplicateBtn').addEventListener('click', duplicateActiveApp);
  $('appCloseBtn').addEventListener('click', closeAppPanel);
  $('playerBackBtn').addEventListener('click', function () { window.location.href = '../index.html#gamesSection'; });
  $('playerReloadBtn').addEventListener('click', function () {
    if (state.playerMode && isValidHttpUrl(state.playerMode.target)) loadTarget(state.playerMode.target, false);
  });
  $('playerFullscreenBtn').addEventListener('click', toggleFullscreen);
  $('playerExitBtn').addEventListener('click', function () {
    try { window.close(); } catch (e) {}
    setTimeout(function () { if (!window.closed) window.location.href = '../index.html#gamesSection'; }, 150);
  });
  $('backBtn').addEventListener('click', function () {
    if (state.index <= 0) return;
    state.index--; var item = state.history[state.index]; saveSession(); loadTarget(item.url, false);
  });
  $('forwardBtn').addEventListener('click', function () {
    if (state.index >= state.history.length - 1) return;
    state.index++; var item = state.history[state.index]; saveSession(); loadTarget(item.url, false);
  });
  $('reloadBtn').addEventListener('click', function () {
    if (state.loading && state.current) { showToast('That page is already loading.'); return; }
    if (state.current) loadTarget(state.current.url, false);
    else checkBackend(false);
  });
  $('fullscreenBtn').addEventListener('click', toggleFullscreen);
  $('copyUrlBtn').addEventListener('click', copyUrl);
  $('stopBtn').addEventListener('click', stopLoading);
  $('openOriginalBtn').addEventListener('click', openOriginal);
  $('newTabBtn').addEventListener('click', openNewTab);
  if ($('modeProxyBtn')) $('modeProxyBtn').addEventListener('click', function () { setBrowseMode('proxy'); });
  if ($('modeNativeBtn')) $('modeNativeBtn').addEventListener('click', function () { setBrowseMode('native'); });
  if ($('nativeOpenBtn')) $('nativeOpenBtn').addEventListener('click', function () {
    var target = currentUrl();
    if (!target || !isValidHttpUrl(target) || isObviouslyPrivate(target)) { showToast('Open a public website address first.'); return; }
    if (openDirectTab(target)) showToast('Opened in a real browser tab — not proxied.');
  });
  if ($('nativeSwitchProxyBtn')) $('nativeSwitchProxyBtn').addEventListener('click', function () { setBrowseMode('proxy'); });
  $('bookmarkBtn').addEventListener('click', toggleBookmark);
  $('cloakBtn').addEventListener('click', openCloak);
  $('clearSessionBtn').addEventListener('click', clearSession);
  $('clearLoginsBtn').addEventListener('click', clearWebsiteLogins);
  $('siteOriginBtn').addEventListener('click', function () { setMoreMenu(false); openSiteOriginTab(); });
  $('siteOriginSettingsBtn').addEventListener('click', openSiteOriginTab);
  $('diagnosticsBtn').addEventListener('click', function () { if (state.diagnosticsOpen) closeDiagnostics(); else openDiagnostics(); });
  $('closeDiagBtn').addEventListener('click', closeDiagnostics);
  $('runDiagBtn').addEventListener('click', function () { runDiagnostics('all'); });
  $('runGroupBtn').addEventListener('click', function () {
    if (state.diagFilter === 'all') { runDiagnostics('all'); return; }
    runDiagnostics(state.diagFilter);
  });
  $('compatLabBtn').addEventListener('click', runCompatibilityLab);
  $('compareDiagBtn').addEventListener('click', renderDiagCompare);
  if ($('transportDiagBtn')) $('transportDiagBtn').addEventListener('click', runTransportStatus);
  if ($('wasmDiagBtn')) $('wasmDiagBtn').addEventListener('click', function () { runWasmDiagnostics(); });
  if ($('gpuDiagBtn')) $('gpuDiagBtn').addEventListener('click', function () { runGpuDiagnostics(); });
  $('probePageBtn').addEventListener('click', probeCurrentPage);
  $('inspectPageBtn').addEventListener('click', inspectCurrentPage);
  $('allowlistBtn').addEventListener('click', showAllowlistReport);
  $('copyAllowlistReportBtn').addEventListener('click', copyAllowlistReport);
  $('downloadAllowlistBtn').addEventListener('click', downloadAllowlistReport);
  var diagGroupButtons = document.querySelectorAll('#diagGroups [data-diag-group]');
  for (var dgi = 0; dgi < diagGroupButtons.length; dgi++) {
    diagGroupButtons[dgi].addEventListener('click', function () {
      state.diagFilter = this.getAttribute('data-diag-group') || 'all';
      if ($('runGroupBtn')) $('runGroupBtn').textContent = state.diagFilter === 'all' ? 'Run all tests' : 'Run ' + state.diagFilter + ' group';
      renderDiagnostics();
    });
  }
  $('retestFailedBtn').addEventListener('click', retestFailedComponents);
  $('copyDiagBtn').addEventListener('click', copyDiagnosticsLogs);
  $('clearDiagBtn').addEventListener('click', clearDiagnosticsLogs);
  $('exportDiagBtn').addEventListener('click', exportDiagnostics);
  $('compatOpenBtn').addEventListener('click', openOriginal);
  $('compatDismissBtn').addEventListener('click', function () {
    var current = currentUrl();
    if (current) state.compatDismissed[current] = true;
    hideCompatBanner();
  });
  $('settingsBtn').addEventListener('click', openSettings);
  $('closeSettingsBtn').addEventListener('click', closeSettings);
  $('settingsBack').addEventListener('click', function (e) { if (e.target === $('settingsBack')) closeSettings(); });
  $('testBackendBtn').addEventListener('click', function () {
    var typed = $('backendInput').value.trim();
    if (typed && !isValidHttpUrl(typed)) { showToast('Enter a full http(s) URL or leave the field blank.'); return; }
    state.backend = typed;
    checkBackend(false);
  });
  if ($('warpPill')) $('warpPill').addEventListener('click', openWarpSettings);
  $('warpSectionToggle').addEventListener('click', function () {
    var sec = $('warpSection');
    setWarpSectionOpen(!sec.classList.contains('open'));
  });
  if ($('warpDetailsToggle')) {
    $('warpDetailsToggle').addEventListener('click', function () {
      var details = $('warpDetails');
      setWarpDetailsOpen(!details.classList.contains('open'));
    });
  }
  var warpModeButtons = document.querySelectorAll('#warpModeControl [data-warp-mode]');
  for (var wbi = 0; wbi < warpModeButtons.length; wbi++) {
    warpModeButtons[wbi].addEventListener('click', function () {
      applyWarpMode(this.getAttribute('data-warp-mode'));
    });
  }
  $('warpEnabledInput').addEventListener('change', function () {
    state.warp.enabled = $('warpEnabledInput').checked;
    resetWarpRuntime();
    saveSettings();
    if (state.warp.enabled && !normalizeGatewayUrl($('warpGatewayInput').value)) {
      state.warp.lastError = 'Enter a valid HTTPS WARP gateway URL (HTTP is allowed only for localhost).';
    }
    renderWarpUi();
    if (state.warp.enabled) scheduleWarpCheck();
  });
  $('warpGatewayInput').addEventListener('input', function () {
    var raw = this.value.trim();
    var normalized = normalizeGatewayUrl(raw);
    if (raw && normalized && normalized !== state.warp.gatewayUrl) {
      state.warp.gatewayUrl = normalized;
      resetWarpRuntime();
      saveSettings();
      renderWarpUi();
      scheduleWarpCheck();
    } else if (!normalized && (state.warp.gatewayUrl || this.value !== '')) {
      resetWarpRuntime();
      state.warp.lastError = raw ? 'Enter a valid HTTPS WARP gateway URL (HTTP is allowed only for localhost).' : '';
      if (!raw) state.warp.gatewayUrl = '';
      saveSettings();
      renderWarpUi();
    }
  });
  $('warpTokenInput').addEventListener('input', function () {
    var next = this.value.trim();
    if (next !== state.warp.token) {
      state.warp.token = next;
      resetWarpRuntime();
      try {
        if (next) sessionStorage.setItem(WARP_TOKEN_KEY, next);
        else sessionStorage.removeItem(WARP_TOKEN_KEY);
      } catch (e) {}
      saveSettings();
      renderWarpUi();
      scheduleWarpCheck();
    }
  });
  $('warpPrimaryBtn').addEventListener('click', function () {
    var phase = warpControlPhase();
    if (phase === 'connected') changeWarpControl('disconnect');
    else if (phase === 'failed') changeWarpControl(state.warp.failedAction || 'connect');
    else if (phase === 'disconnected') changeWarpControl('connect');
  });
  $('saveSettingsBtn').addEventListener('click', function () {
    var typed = $('backendInput').value.trim();
    if (typed && !isValidHttpUrl(typed)) { showToast('Enter a full http(s) URL or leave the field blank.'); return; }
    if (!applyWarpInputs()) return;
    state.backend = typed;
    state.engine = $('engineSelect').value;
    state.theme = $('themeSelect') ? $('themeSelect').value : state.theme;
    applyTheme();
    resetWarpRuntime();
    saveSettings();
    closeSettings();
    checkBackend(true).then(function () {
      if (state.warp.enabled && warpConfigured()) return checkWarpConnection(true, true);
      return false;
    }).then(function () { renderWarpUi(); showToast('Settings saved'); });
  });
  var moreMenu = $('moreMenu');
  function setMoreMenu(open, focusFirst) {
    if (!moreMenu || !$('menuBtn')) return;
    moreMenu.hidden = !open;
    $('menuBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && focusFirst) {
      var first = moreMenu.querySelector('.menu-item:not(:disabled)');
      if (first) first.focus();
    }
  }
  $('menuBtn').addEventListener('click', function (e) {
    e.stopPropagation();
    setMoreMenu(Boolean(moreMenu && moreMenu.hidden), true);
  });
  if (moreMenu) {
    moreMenu.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('.menu-item')) setMoreMenu(false, false);
    });
    moreMenu.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      var items = Array.prototype.slice.call(moreMenu.querySelectorAll('.menu-item:not(:disabled)'));
      if (!items.length) return;
      e.preventDefault();
      var idx = items.indexOf(document.activeElement);
      var next = e.key === 'ArrowDown' ? (idx + 1) % items.length : (idx - 1 + items.length) % items.length;
      items[next].focus();
    });
  }
  document.addEventListener('click', function (e) {
    if (!moreMenu || moreMenu.hidden) return;
    if (e.target instanceof Element && (e.target.closest('#moreMenu') || e.target.closest('#menuBtn'))) return;
    setMoreMenu(false, false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (moreMenu && !moreMenu.hidden) { setMoreMenu(false, false); if ($('menuBtn')) $('menuBtn').focus(); }
      else if ($('settingsBack').classList.contains('show')) closeSettings();
      else if (state.diagnosticsOpen) closeDiagnostics();
    }
  });

  function syncViewportHeight() {
    var viewport = window.visualViewport;
    var height = viewport && viewport.height ? viewport.height : window.innerHeight;
    if (!Number.isFinite(height) || height < 200) return;
    document.documentElement.style.setProperty('--cm-app-height', Math.round(height) + 'px');
  }
  function scheduleViewportSync() {
    if (state.resizeRaf) return;
    var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 60); };
    state.resizeRaf = raf(function () { state.resizeRaf = 0; syncViewportHeight(); });
  }
  window.addEventListener('resize', scheduleViewportSync, { passive: true });
  window.addEventListener('orientationchange', function () { setTimeout(syncViewportHeight, 80); }, { passive: true });
  if (window.visualViewport) {
    try {
      window.visualViewport.addEventListener('resize', scheduleViewportSync, { passive: true });
      window.visualViewport.addEventListener('scroll', scheduleViewportSync, { passive: true });
    } catch (e) {}
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) return;
    if (state.suggest.timer) { clearTimeout(state.suggest.timer); state.suggest.timer = 0; }
    if (state.suggest.controller) { try { state.suggest.controller.abort(); } catch (e) {} state.suggest.controller = null; }
    state.suggest.loading = false;
  });
  window.addEventListener('pagehide', function () {
    clearTimeout(state.loadTimer);
    if (state.suggest.timer) { clearTimeout(state.suggest.timer); state.suggest.timer = 0; }
    if (state.suggest.controller) { try { state.suggest.controller.abort(); } catch (e) {} state.suggest.controller = null; }
    releaseAppFrames('');
    if (state.compatLabFrame) { try { state.compatLabFrame.src = 'about:blank'; } catch (e) {} state.compatLabFrame = null; }
  });
  document.addEventListener('focusin', function (e) {
    var el = e.target;
    if (!el || !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || '')) return;
    setTimeout(function () {
      try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (err) {}
      syncViewportHeight();
    }, 180);
  });
  // Modern browsers support 100dvh directly in CSS. Still publish --cm-app-height for clients
  // that read it, but defer the write to the next frame so startup is not blocked by a
  // synchronous style recalculation.
  var supportsDvh = false;
  try { supportsDvh = Boolean(window.CSS && CSS.supports && CSS.supports('height', '100dvh')); } catch (e) {}
  if (!supportsDvh) syncViewportHeight();
  else scheduleViewportSync();

  loadSettings();
  applyTheme();
  loadBookmarks();
  loadSearchHistory();
  loadSuggestCache();
  if (window.matchMedia) {
    try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme); } catch (e) {}
  }
  var initParams = new URLSearchParams(location.search);
  var playerRequested = initParams.get('player') === '1';
  if (playerRequested) {
    document.body.classList.add('player-mode');
    state.playerMode = {
      target: String(initParams.get('url') || ''),
      title: String(initParams.get('title') || 'Game player')
    };
    $('playerTitle').textContent = state.playerMode.title;
    $('playerRoute').textContent = 'Routed through Web Proxy';
    showLoading('Loading game…', 'Opening the external game in the proxy player.');
  } else {
    loadDiagSnapshots();
    loadRecentSites();
    loadSession();
    renderQuickLinks();
    renderDiagnostics();
    renderWarpUi();
    renderHomeHistory();
    renderHomeRecent();
    renderHomeBookmarks();
    if (state.current) {
      updateHistoryButtons();
      $('addressInput').value = state.current.url;
      renderModeUi();
    } else if (state.browseMode === 'native') {
      renderModeUi();
    } else {
      showHome();
    }
  }
  syncAppTabs();
  var warpStart = (state.warp.enabled && warpConfigured()) ? checkWarpConnection(true, true) : Promise.resolve(false);
  Promise.all([checkBackend(true), warpStart]).then(function (results) {
    var ok = results[0];
    if (playerRequested) {
      var ptarget = state.playerMode && state.playerMode.target;
      if (!ptarget || isBlockedScheme(ptarget) || !isValidHttpUrl(ptarget)) {
        state.loading = false;
        setProgress(false);
        $('loader').classList.add('hidden');
        showFrameError('Invalid game address', 'This proxy player link has no valid http(s) destination.', 'PLAYER_INVALID_URL', '');
        return;
      }
      state.browseMode = 'proxy';
      renderModeUi();
      loadTarget(ptarget, false);
      return;
    }
    if (!ok && !warpRouteUsable()) return;
    if (state.current) {
      // Restore the last session page after a reload of the proxy UI. In Native mode
      // keep the panel instead of auto-opening a tab without a user gesture.
      if (state.browseMode !== 'native') loadTarget(state.current.url, false);
      else renderModeUi();
      return;
    }
    var q = initParams.get('q');
    var u = initParams.get('url');
    if (u && !isBlockedScheme(u)) {
      if (state.browseMode === 'native' && isValidHttpUrl(u)) openNativeTarget(u, true, true);
      else submitRaw(u);
    } else if (q) {
      $('addressInput').value = q;
      if (state.browseMode === 'native') {
        var qResolved = resolveInput(q);
        if (!qResolved.error) openNativeTarget(qResolved.url, true, true);
        else showToast(qResolved.error);
      } else submitRaw(q);
    }
  });
})();