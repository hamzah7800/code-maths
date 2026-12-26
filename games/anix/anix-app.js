'use strict';
/* Anix application — TMDB metadata UI, playback orchestration and user storage.
 * Metadata (AnixMetadata) is separate from playback providers (AnixProviders).
 * Player protocol/fallback logic lives in anix-player.js.
 */
(function () {
  var P = window.AnixProviders;
  var Store = window.AnixStore;
  var Meta = window.AnixMetadata;
  var PlayerLib = window.AnixPlayer;
  var Backend = window.AnixBackend;

  var MOVIE_SORTS = [
    { value: 'popular', label: 'Popular' },
    { value: 'top_rated', label: 'Top rated' },
    { value: 'recent', label: 'Recently added' },
    { value: 'trending', label: 'Trending' },
    { value: 'upcoming', label: 'Upcoming' }
  ];
  var TV_SORTS = [
    { value: 'popular', label: 'Popular' },
    { value: 'top_rated', label: 'Top rated' },
    { value: 'recent', label: 'Recently added' },
    { value: 'on_the_air', label: 'On the air' },
    { value: 'airing_today', label: 'Airing today' },
    { value: 'trending', label: 'Trending' }
  ];
  var QUALITY_OPTIONS = ['auto', '1080', '720', '480'];
  var RATE_OPTIONS = ['0.5', '0.75', '1', '1.25', '1.5', '2'];
  var PROVIDER_HEALTH_TTL_MS = 10 * 60 * 1000;
  var EPISODE_PAGE_SIZE = 40;
  var RATING_SCORES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  var state = {
    booted: false,
    route: { name: 'home', params: {} },
    routeKey: '',
    lastScrollKey: '',
    viewToken: 0,
    prefs: null,
    watchlist: [],
    favourites: [],
    progress: [],
    history: [],
    ratings: [],
    searchHistory: [],
    ratingsFilter: 'all',
    migration: null,
    health: { configured: null, checked: false, error: '' },
    genres: { movie: null, tv: null },
    home: { data: null, heroSlides: [], heroIndex: 0, heroTimer: 0, recommendationSource: null },
    catalog: {
      movie: { genre: '', sort: 'popular', page: 0, totalPages: 0, items: [], loading: false, error: '', token: 0 },
      tv: { genre: '', sort: 'popular', page: 0, totalPages: 0, items: [], loading: false, error: '', token: 0 }
    },
    search: { query: '', loaded: false, items: [], total: 0, totalPages: 0, page: 1, loadingMore: false, error: null, token: 0, timer: 0 },
    detail: { key: '', media: '', id: 0, data: null, seasonNumber: null, seasonData: null, seasonError: '', firstEpisode: 1 },
    providerHealth: {},
    diagnostics: { running: false, results: null, checkedAt: 0 },
    episodes: {
      open: false, tvId: 0, showTitle: '', seasons: [], seasonsLoading: false, seasonNumber: null, seasonData: null,
      seasonLoading: false, seasonError: '', query: '', filter: 'all', limit: EPISODE_PAGE_SIZE, seasonToken: 0, lastPlayingKey: ''
    },
    cardIndex: new Map(),
    activePlayer: null,
    pendingSaves: []
  };
  var player = null;

  function $(id) { return document.getElementById(id); }
  function appConfig() { return window.ANIX_APP_CONFIG || {}; }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function truncate(text, max) {
    var value = String(text || '');
    return value.length > max ? value.slice(0, max - 1).trim() + '…' : value;
  }
  function fmtTime(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return h ? h + ':' + String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0') : m + ':' + String(r).padStart(2, '0');
  }
  function fmtRuntime(minutes) {
    var m = Math.max(0, Math.round(Number(minutes) || 0));
    if (!m) return '';
    return m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60 ? (m % 60) + 'm' : '').trim() : m + 'm';
  }
  function fmtRating(rating) {
    var n = Number(rating);
    if (!Number.isFinite(n) || n <= 0) return '';
    return n.toFixed(1).replace(/\.0$/, '');
  }
  function fmtDate(value) {
    var text = String(value || '');
    if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return text || '—';
    var date = new Date(text.slice(0, 10) + 'T00:00:00');
    if (isNaN(date.getTime())) return text;
    try { return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch (e) { return text; }
  }
  function fmtDateTime(ts) {
    var date = new Date(Number(ts) || 0);
    if (isNaN(date.getTime())) return '—';
    try { return date.toLocaleString(); } catch (e) { return date.toISOString(); }
  }
  function timeAgo(ts) {
    var diff = Date.now() - (Number(ts) || 0);
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    if (diff < 7 * 86400000) return Math.floor(diff / 86400000) + 'd ago';
    return fmtDate(new Date(Number(ts) || 0).toISOString().slice(0, 10));
  }
  function progressPct(current, duration) {
    var c = Number(current) || 0, d = Number(duration) || 0;
    if (d <= 0) return 0;
    return Math.max(2, Math.min(100, Math.round((c / d) * 100)));
  }
  function initialsOf(title) {
    var words = String(title || '?').replace(/[^A-Za-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    return (words[0][0] + (words[1] ? words[1][0] : '')).toUpperCase();
  }
  function artFallback(title, kind) {
    var label = initialsOf(title);
    var bg = kind === 'tv' ? '#341417' : '#2a1215';
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 450"><rect width="300" height="450" fill="' + bg + '"/><text x="150" y="248" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-weight="800" font-size="110" fill="rgba(255,255,255,.82)">' + label + '</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  function legacyHref(item) {
    var key = item.legacyKey || String(item.key || '').replace(/^legacy:/, '');
    return '#/legacy?key=' + encodeURIComponent(key);
  }
  function detailHref(item) {
    if (!item) return '#/home';
    if (item.legacy) return legacyHref(item);
    return '#/title/' + item.mediaType + '/' + item.tmdbId;
  }

  document.addEventListener('error', function (event) {
    var img = event.target;
    if (img && img.tagName === 'IMG' && img.dataset && img.dataset.fallback) {
      img.src = img.dataset.fallback;
      img.removeAttribute('data-fallback');
    }
  }, true);

  var toastTimer = 0;
  function toast(message, ms) {
    var el = $('toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, ms || 2800);
  }

  /* ---------------- user data + health ---------------- */

  function continueEntries() {
    return state.progress.filter(function (p) {
      if (!p || p.completed) return false;
      var time = Number(p.currentTime) || 0, duration = Number(p.duration) || 0;
      if (time <= 5) return false;
      if (duration > 0 && time >= duration - 10) return false;
      return true;
    }).sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
  }

  function latestShowProgress(tmdbId) {
    var id = Number(tmdbId);
    var rows = state.progress.filter(function (p) {
      return p && p.mediaType === 'tv' && Number(p.tmdbId) === id && !p.completed && p.season != null && p.episode != null;
    }).sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    return rows[0] || null;
  }

  // Last watched episode of a show, including completed episodes, so reopening
  // the show restores the episode the viewer reached last.
  function lastWatchedEpisodeProgress(tmdbId) {
    var id = Number(tmdbId);
    var rows = state.progress.filter(function (p) {
      return p && p.mediaType === 'tv' && Number(p.tmdbId) === id && p.season != null && p.episode != null;
    }).sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    return rows[0] || null;
  }

  function ratingForKey(key) {
    return (state.ratings || []).find(function (row) { return row && row.key === key; }) || null;
  }

  function providerHealthState(providerId) {
    var health = state.providerHealth[providerId];
    if (!health) return { status: 'unknown' };
    if (health.status === 'reachable' && health.checkedAt && Date.now() - health.checkedAt > PROVIDER_HEALTH_TTL_MS) {
      return { status: 'unknown', stale: true, checkedAt: health.checkedAt, httpStatus: health.httpStatus, message: 'Last check expired.' };
    }
    return health;
  }

  function blockedProviderIds() {
    return P.embedProviders().filter(function (provider) {
      return providerHealthState(provider.id).status === 'unreachable';
    }).map(function (provider) { return provider.id; });
  }
  function unfinishedMovieProgress(tmdbId) {
    var key = 'movie:' + Number(tmdbId);
    var row = state.progress.find(function (p) { return p && p.key === key && !p.completed && Number(p.currentTime) > 5; });
    return row || null;
  }

  function updateNavCounts() {
    var map = {
      navWatchlistCount: state.watchlist.length,
      navFavouritesCount: state.favourites.length,
      navContinueCount: continueEntries().length,
      navRatingsCount: state.ratings.length
    };
    Object.keys(map).forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.textContent = String(map[id]);
      el.dataset.zero = map[id] ? 'false' : 'true';
    });
  }

  function refreshUserData() {
    return Store.loadAll().then(function (data) {
      state.prefs = data.prefs;
      state.watchlist = data.watchlist || [];
      state.favourites = data.favourites || [];
      state.progress = data.progress || [];
      state.history = data.history || [];
      state.ratings = data.ratings || [];
      state.searchHistory = data.searchHistory || [];
      state.migration = data.migration || null;
      updateNavCounts();
      return data;
    });
  }

  function updateHealthUi() {
    var dot = $('sideDot'), text = $('sideStatusText');
    if (dot) dot.className = 'dot ' + (state.health.configured === true ? '' : state.health.configured === false ? 'warn' : state.health.error ? 'bad' : 'warn');
    if (text) {
      text.textContent = state.health.configured === true ? 'TMDB connected' : state.health.configured === false ? 'TMDB not configured' : state.health.error ? 'Metadata offline' : 'Checking metadata…';
    }
    renderConfigBanner();
  }

  function renderConfigBanner() {
    var box = $('configBanner');
    if (!box) return;
    if (state.health.configured === false) {
      box.innerHTML = '<div class="notice config-banner"><strong>TMDB metadata is not configured.</strong> Add <code>TMDB_API_KEY</code> or <code>TMDB_ACCESS_TOKEN</code> to the server environment (Netlify environment variables, or your local environment for <code>npm run dev</code>), then reload. <a class="btn btn-ghost btn-sm" href="#/providers">Settings</a></div>';
    } else if (state.health.error) {
      box.innerHTML = '<div class="notice config-banner"><strong>Metadata service unavailable.</strong> ' + esc(state.health.error) + ' <button class="btn btn-ghost btn-sm" type="button" data-action="retry-health">Check again</button></div>';
    } else {
      box.innerHTML = '';
    }
  }

  function checkHealth() {
    return Meta.health().then(function (data) {
      state.health = { configured: Boolean(data && data.configured), checked: true, error: '' };
      updateHealthUi();
      return state.health;
    }).catch(function (error) {
      state.health = { configured: null, checked: true, error: (error && error.message) || 'Could not reach /api/anix.' };
      updateHealthUi();
      return state.health;
    });
  }

  /* ---------------- routing ---------------- */

  function parseRoute() {
    var raw = String(window.location.hash || '').replace(/^#\/?/, '');
    var split = raw.split('?');
    var path = split[0] || '';
    var q = new URLSearchParams(split[1] || '');
    var segments = path.split('/').filter(Boolean).map(function (part) {
      try { return decodeURIComponent(part); } catch (e) { return part; }
    });
    var first = segments[0] || 'home';
    if (first === 'movies' || first === 'tv') {
      var sort = q.get('sort') || 'popular';
      var allowed = (first === 'movies' ? MOVIE_SORTS : TV_SORTS).map(function (s) { return s.value; });
      return { name: first, params: { genre: q.get('genre') || '', sort: allowed.indexOf(sort) !== -1 ? sort : 'popular' } };
    }
    if (first === 'search') {
      var media = q.get('media') || 'all';
      return { name: 'search', params: { q: q.get('q') || '', media: media === 'movie' || media === 'tv' ? media : 'all' } };
    }
    if (first === 'title' && segments.length >= 3) {
      var mediaType = segments[1] === 'tv' ? 'tv' : segments[1] === 'movie' ? 'movie' : '';
      var id = /^\d{1,10}$/.test(segments[2] || '') ? Number(segments[2]) : 0;
      var seasonRaw = q.get('season');
      var season = seasonRaw != null && /^\d{1,3}$/.test(seasonRaw) ? Number(seasonRaw) : null;
      if (mediaType && id) return { name: 'detail', params: { media: mediaType, id: id, season: season } };
    }
    if (first === 'legacy') {
      return { name: 'legacy', params: { key: q.get('key') || '' } };
    }
    if (['watchlist', 'favourites', 'continue', 'history', 'providers', 'ratings', 'diagnostics'].indexOf(first) !== -1) {
      return { name: first, params: {} };
    }
    return { name: 'home', params: {} };
  }

  function updateActiveNav(name) {
    var navName = name === 'detail' || name === 'legacy' ? '' : name;
    Array.prototype.forEach.call(document.querySelectorAll('.nav-item[data-nav]'), function (link) {
      link.classList.toggle('active', link.dataset.nav === navName);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.mobile-nav a[data-mobile-nav]'), function (link) {
      link.classList.toggle('active', link.dataset.mobileNav === navName);
    });
  }

  function scrollKeyFor(route) {
    var p = route.params || {};
    if (route.name === 'detail') return 'detail:' + p.media + ':' + p.id;
    if (route.name === 'search') return 'search';
    if (route.name === 'movies' || route.name === 'tv') return route.name + ':' + (p.genre || '') + ':' + (p.sort || '');
    if (route.name === 'providers') return 'providers';
    if (route.name === 'ratings') return 'ratings';
    if (route.name === 'diagnostics') return 'diagnostics';
    if (route.name === 'legacy') return 'legacy:' + (p.key || '');
    return route.name;
  }

  function stopHeroRotation() {
    if (state.home.heroTimer) { clearInterval(state.home.heroTimer); state.home.heroTimer = 0; }
  }

  function renderRoute() {
    var route = parseRoute();
    state.route = route;
    var routeKey = JSON.stringify(route);
    state.routeKey = routeKey;
    if (state.search.timer) { clearTimeout(state.search.timer); state.search.timer = 0; }
    closeSidebar();
    stopHeroRotation();
    updateActiveNav(route.name);
    var token = ++state.viewToken;
    var root = $('viewRoot');
    if (!root) return Promise.resolve();
    var scrollKey = scrollKeyFor(route);
    var shouldScroll = scrollKey !== state.lastScrollKey;
    state.lastScrollKey = scrollKey;
    if (route.name !== 'search') setSearchLoading(false);
    var promise;
    if (route.name === 'home') promise = renderHome(root, token);
    else if (route.name === 'movies' || route.name === 'tv') promise = renderCatalogue(root, route, token);
    else if (route.name === 'search') promise = renderSearch(root, route, token);
    else if (route.name === 'detail') promise = renderDetail(root, route, token);
    else if (route.name === 'watchlist' || route.name === 'favourites') { paintSavedView(root, route.name); promise = Promise.resolve(); }
    else if (route.name === 'continue') { paintContinueView(root); promise = Promise.resolve(); }
    else if (route.name === 'history') { paintHistoryView(root); promise = Promise.resolve(); }
    else if (route.name === 'providers') { paintProvidersView(root); promise = Promise.resolve(); }
    else if (route.name === 'ratings') { paintRatingsView(root); promise = Promise.resolve(); }
    else if (route.name === 'diagnostics') { paintDiagnosticsView(root); promise = Promise.resolve(); }
    else if (route.name === 'legacy') { paintLegacyView(root, route.params.key); promise = Promise.resolve(); }
    else { window.location.hash = '#/home'; promise = Promise.resolve(); }
    syncSearchUi();
    return Promise.resolve(promise).catch(function (error) {
      if (token !== state.viewToken) return;
      root.innerHTML = errorStateHtml(error);
    }).then(function () {
      if (shouldScroll && token === state.viewToken) {
        try { window.scrollTo({ top: 0, behavior: 'auto' }); } catch (e) { window.scrollTo(0, 0); }
      }
      if (token === state.viewToken && route.name === 'search') syncSearchUi();
    });
  }

  /* ---------------- shared HTML ---------------- */

  function metadataSetupHtml() {
    return '<div class="state-box"><strong>TMDB metadata is not configured</strong>' +
      '<span>Anix gets movie and TV metadata from TMDB through the server function <code>/api/anix</code>. Add <code>TMDB_API_KEY</code> or <code>TMDB_ACCESS_TOKEN</code> to the server environment, then reload.</span>' +
      '<span class="muted">Netlify: Site configuration → Environment variables. Local dev: set the key, then run <code>npm run dev</code>.</span>' +
      '<div class="row"><a class="btn btn-primary btn-sm" href="#/providers">Open providers &amp; settings</a><button class="btn btn-ghost btn-sm" type="button" data-action="retry-health">Check again</button></div></div>';
  }

  function errorStateHtml(error) {
    if (error && error.code === 'TMDB_NOT_CONFIGURED') return metadataSetupHtml();
    var message = (error && error.message) || 'Something went wrong.';
    return '<div class="state-box error"><strong>Metadata could not load</strong><span>' + esc(message) + '</span>' +
      '<div class="row"><button class="btn btn-primary btn-sm" type="button" data-action="retry-route">Try again</button><a class="btn btn-ghost btn-sm" href="#/providers">Providers &amp; settings</a></div></div>';
  }

  function loadingStateHtml(text) {
    return '<div class="state-box"><div class="spinner"></div><span>' + esc(text || 'Loading…') + '</span></div>';
  }

  function registerCards(items) {
    (items || []).forEach(function (item) {
      if (item && item.key) state.cardIndex.set(item.key, item);
    });
  }

  function findItemByKey(key) {
    if (!key) return null;
    if (state.cardIndex.has(key)) return state.cardIndex.get(key);
    var pools = [];
    if (state.home.heroSlides) pools.push(state.home.heroSlides);
    if (state.home.data) {
      if (state.home.data.lists) {
        var l = state.home.data.lists;
        pools.push(l.trending, l.popularMovies, l.popularTv, l.recentMovies, l.recentTv);
      }
      if (state.home.data.recommended) pools.push(state.home.data.recommended.items || []);
    }
    pools.push(state.search.items || [], state.catalog.movie.items || [], state.catalog.tv.items || [], state.watchlist || [], state.favourites || []);
    for (var i = 0; i < pools.length; i++) {
      var pool = pools[i];
      if (!Array.isArray(pool)) continue;
      var found = pool.find(function (entry) { return entry && entry.key === key; });
      if (found) return found;
    }
    if (state.detail.data && state.detail.data.key === key) return state.detail.data;
    return null;
  }

  function cardHtml(item, options) {
    if (!item || !item.key) return '';
    var opts = options || {};
    var href = detailHref(item);
    var fallback = artFallback(item.title, item.mediaType);
    var poster = item.poster || fallback;
    var isTv = item.mediaType === 'tv';
    var sub = item.year ? item.year : (isTv ? 'TV series' : 'Movie');
    if (!item.legacy && item.overview) sub += ' · ' + truncate(item.overview, 46);
    var rating = fmtRating(item.rating);
    return '<article class="card">' +
      '<a class="card-art" href="' + esc(href) + '" aria-label="' + esc(item.title) + '">' +
      '<img src="' + esc(poster) + '" data-fallback="' + esc(fallback) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">' +
      '<span class="card-badge' + (isTv ? ' tv' : '') + '">' + (item.legacy ? 'LEGACY' : isTv ? 'TV' : 'MOVIE') + '</span>' +
      (rating ? '<span class="card-rate">★ ' + esc(rating) + '</span>' : '') +
      (opts.userScore ? '<span class="card-user-rate">You: ' + esc(opts.userScore) + '/10</span>' : '') +
      (item.legacy ? '' : '<span class="card-play" aria-hidden="true">▶</span>') +
      '</a>' +
      '<div class="card-body">' +
      '<a class="card-title" href="' + esc(href) + '">' + esc(item.title) + '</a>' +
      '<span class="card-sub">' + esc(sub) + '</span>' +
      (opts.progress ? '<span class="progress-track"><span class="progress-fill" style="width:' + opts.progress + '%"></span></span>' : '') +
      (opts.removeAction ? '<button class="btn btn-ghost tiny" type="button" data-action="' + esc(opts.removeAction) + '" data-key="' + esc(item.key) + '">Remove</button>' : '') +
      '</div></article>';
  }

  function shelfHtml(title, subtitle, items, options) {
    if (!items || !items.length) return '';
    var opts = options || {};
    registerCards(items);
    return '<section class="shelf"><div class="shelf-head"><div><h2>' + esc(title) + '</h2>' +
      (subtitle ? '<p>' + esc(subtitle) + '</p>' : '') + '</div>' + (opts.link || '') + '</div>' +
      '<div class="shelf-row">' + items.map(function (item) { return cardHtml(item, opts.cardOptions); }).join('') + '</div></section>';
  }

  function continueCardHtml(p) {
    var fallback = artFallback(p.title, p.mediaType);
    var thumb = p.backdrop || p.poster || fallback;
    var pct = progressPct(p.currentTime, p.duration);
    var isTv = p.mediaType === 'tv';
    var episodeLabel = isTv ? 'S' + p.season + ' E' + p.episode + (p.episodeTitle ? ' · ' + p.episodeTitle : '') : (p.year ? p.year + ' · Movie' : 'Movie');
    var timeLabel = p.duration ? fmtTime(p.currentTime) + ' / ' + fmtTime(p.duration) + ' · ' + pct + '% watched' : 'Resume at ' + fmtTime(p.currentTime);
    var href = detailHref(p);
    var actions;
    if (p.legacy) {
      actions = '<a class="btn btn-ghost tiny" href="' + esc(href) + '">Details</a>' +
        '<button class="btn btn-ghost tiny" type="button" data-action="remove-progress" data-key="' + esc(p.key) + '">Remove</button>';
    } else {
      actions = '<button class="btn btn-primary tiny" type="button" data-action="resume-entry" data-key="' + esc(p.key) + '">▶ Resume</button>' +
        '<button class="btn btn-ghost tiny" type="button" data-action="restart-entry" data-key="' + esc(p.key) + '">↺ Start over</button>' +
        '<a class="btn btn-ghost tiny" href="' + esc(href) + '">Details</a>' +
        '<button class="btn btn-ghost tiny" type="button" data-action="remove-progress" data-key="' + esc(p.key) + '">Remove</button>';
    }
    return '<article class="wide-card">' +
      '<a class="wide-thumb" href="' + esc(href) + '"><img src="' + esc(thumb) + '" data-fallback="' + esc(fallback) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></a>' +
      '<div class="wide-info"><a class="wide-title" href="' + esc(href) + '">' + esc(p.title) + '</a>' +
      '<span class="wide-meta">' + esc(episodeLabel) + '</span><span class="wide-meta">' + esc(timeLabel) + '</span>' +
      '<span class="progress-track"><span class="progress-fill" style="width:' + pct + '%"></span></span>' +
      '<div class="wide-actions">' + actions + '</div></div></article>';
  }

  /* ---------------- search input ---------------- */

  function setSearchLoading(loading) {
    var spinner = $('searchSpinner');
    if (spinner) spinner.classList.toggle('hidden', !loading);
    var input = $('searchInput');
    if (input) input.setAttribute('aria-busy', loading ? 'true' : 'false');
  }

  function syncSearchUi() {
    var input = $('searchInput'), clear = $('searchClear');
    if (!input) return;
    if (state.route.name === 'search') {
      var q = state.route.params.q || '';
      if (input.value !== q) input.value = q;
    } else if (input.value) {
      input.value = '';
    }
    if (clear) clear.classList.toggle('hidden', !input.value);
    hideSearchSuggestions();
  }

  function hideSearchSuggestions() {
    var box = $('searchSuggestions');
    if (!box) return;
    box.classList.add('hidden');
    box.innerHTML = '';
  }

  function suggestTitleMatches(query) {
    var needle = String(query || '').trim().toLowerCase();
    if (!needle) return [];
    var out = [];
    var seen = new Set();
    state.cardIndex.forEach(function (item) {
      if (!item || !item.key || item.legacy || !item.tmdbId) return;
      if (String(item.title || '').toLowerCase().indexOf(needle) === -1) return;
      if (seen.has(item.key)) return;
      seen.add(item.key);
      out.push(item);
    });
    return out.slice(0, 5);
  }

  function renderSearchSuggestions() {
    var box = $('searchSuggestions');
    if (!box) return;
    var input = $('searchInput');
    var query = input ? input.value.trim() : '';
    var needle = query.toLowerCase();
    // Suggestions come from local data only (recent searches and titles that are
    // already loaded in this session), so typing never adds extra TMDB requests.
    var history = (state.searchHistory || []).filter(function (entry) {
      return !needle || entry.toLowerCase().indexOf(needle) !== -1;
    }).slice(0, 5);
    var titles = suggestTitleMatches(query);
    var html = '';
    if (history.length) {
      html += '<div class="suggest-label">Recent searches</div>' + history.map(function (entry) {
        return '<button class="suggest-item" type="button" role="option" data-suggestion="history" data-query="' + esc(entry) + '">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1M3.5 4.5v3.8h3.8M12 7.5V12l3 1.8"/></svg>' + esc(entry) + '</button>';
      }).join('');
    }
    if (titles.length) {
      html += '<div class="suggest-label">Titles</div>' + titles.map(function (item) {
        return '<button class="suggest-item" type="button" role="option" data-suggestion="title" data-key="' + esc(item.key) + '" data-href="' + esc(detailHref(item)) + '">' +
          '<img src="' + esc(item.poster || artFallback(item.title, item.mediaType)) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"><span>' + esc(item.title) + '</span>' +
          '<small>' + (item.mediaType === 'tv' ? 'TV' : 'Movie') + (item.year ? ' · ' + esc(item.year) : '') + '</small></button>';
      }).join('');
    }
    if (!html) { hideSearchSuggestions(); return; }
    box.innerHTML = html;
    box.classList.remove('hidden');
  }

  function rememberSearch(query) {
    var q = String(query || '').trim();
    if (!q) return Promise.resolve();
    return Store.addSearchHistory(q).then(function (list) {
      state.searchHistory = list || [];
      return list;
    }).catch(function () { return state.searchHistory; });
  }

  function goSearch(query, media) {
    var q = String(query || '').trim();
    if (!q) return;
    hideSearchSuggestions();
    rememberSearch(q);
    var mediaPart = media && media !== 'all' ? '&media=' + encodeURIComponent(media) : '';
    var hash = '#/search?q=' + encodeURIComponent(q) + mediaPart;
    if (window.location.hash === hash) renderRoute();
    else window.location.hash = hash;
  }

  function onSearchInput() {
    var input = $('searchInput');
    if (!input) return;
    var value = input.value.trim();
    var clear = $('searchClear');
    if (clear) clear.classList.toggle('hidden', !input.value);
    clearTimeout(state.search.timer);
    if (!value) {
      hideSearchSuggestions();
      setSearchLoading(false);
      if (state.route.name === 'search') window.location.hash = '#/home';
      return;
    }
    renderSearchSuggestions();
    var media = state.route.name === 'search' ? state.route.params.media : 'all';
    state.search.timer = setTimeout(function () { goSearch(value, media); }, Number(appConfig().searchDebounceMs) || 280);
  }

  /* ---------------- home ---------------- */

  function heroHtml(slide, index, total) {
    var fallback = artFallback(slide.title, slide.mediaType);
    var image = slide.backdrop || slide.poster || fallback;
    var inWatchlist = state.watchlist.some(function (w) { return w.key === slide.key; });
    var inFav = state.favourites.some(function (f) { return f.key === slide.key; });
    var isTv = slide.mediaType === 'tv';
    var rating = fmtRating(slide.rating);
    var dots = '';
    if (total > 1) {
      dots = '<div class="hero-dots" role="tablist" aria-label="Featured titles">';
      for (var i = 0; i < total; i++) {
        dots += '<button class="hero-dot' + (i === index ? ' active' : '') + '" type="button" role="tab" aria-selected="' + (i === index ? 'true' : 'false') + '" aria-label="Featured title ' + (i + 1) + '" data-action="hero-go" data-index="' + i + '"></button>';
      }
      dots += '</div>';
    }
    return '<section class="hero" aria-label="Featured title">' +
      '<div class="hero-media"><img src="' + esc(image) + '" data-fallback="' + esc(fallback) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></div>' +
      '<div class="hero-content">' +
      '<span class="hero-badge">' + (isTv ? 'Trending TV series' : 'Trending movie') + '</span>' +
      '<h1>' + esc(slide.title) + '</h1>' +
      '<div class="hero-meta">' +
      (rating ? '<span class="pill star">★ ' + esc(rating) + '</span>' : '') +
      (slide.year ? '<span class="pill">' + esc(slide.year) + '</span>' : '') +
      '<span class="pill">' + (isTv ? 'TV Series' : 'Movie') + '</span>' +
      '</div>' +
      '<p class="hero-overview">' + esc(slide.overview || 'No overview is available for this title yet.') + '</p>' +
      '<div class="hero-actions">' +
      '<button class="btn btn-primary" type="button" data-action="play-home" data-key="' + esc(slide.key) + '">▶ Play</button>' +
      '<a class="btn" href="' + esc(detailHref(slide)) + '">More info</a>' +
      '<button class="btn btn-ghost" type="button" data-action="toggle-watchlist" data-key="' + esc(slide.key) + '">' + (inWatchlist ? '✓ In watchlist' : '+ Watchlist') + '</button>' +
      '<button class="btn btn-ghost" type="button" data-action="toggle-favourite" data-key="' + esc(slide.key) + '">' + (inFav ? '♥ Favourite' : '♡ Favourite') + '</button>' +
      '</div></div>' + dots + '</section>';
  }

  function paintHero(index) {
    var slides = state.home.heroSlides || [];
    if (!slides.length) return;
    var i = ((Number(index) || 0) % slides.length + slides.length) % slides.length;
    state.home.heroIndex = i;
    var box = $('heroBox');
    if (!box) return;
    box.innerHTML = heroHtml(slides[i], i, slides.length);
    syncToggleButtons();
    var hero = box.querySelector('.hero');
    if (hero) {
      hero.addEventListener('mouseenter', stopHeroRotation);
      hero.addEventListener('mouseleave', startHeroRotation);
    }
  }

  function startHeroRotation() {
    stopHeroRotation();
    if ((state.home.heroSlides || []).length <= 1) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    state.home.heroTimer = setInterval(function () {
      if (state.route.name !== 'home' || !state.home.heroSlides || !state.home.heroSlides.length) { stopHeroRotation(); return; }
      paintHero((state.home.heroIndex + 1) % state.home.heroSlides.length);
    }, 9000);
  }

  function homeSkeletonHtml() {
    var cards = '';
    for (var i = 0; i < 6; i++) cards += '<div class="skeleton card-skeleton"></div>';
    return '<div class="skeleton hero-skeleton"></div><div class="shelf"><div class="skeleton" style="height:22px;width:190px;margin-bottom:12px"></div><div class="grid">' + cards + '</div></div>';
  }

  function homeRecommendationSource() {
    var pools = [state.history, state.favourites, state.watchlist];
    for (var i = 0; i < pools.length; i++) {
      var found = (pools[i] || []).find(function (entry) { return entry && entry.tmdbId && !entry.legacy; });
      if (found) return found;
    }
    return null;
  }

  function homeOfflineHtml() {
    var html = metadataSetupHtml();
    var cont = continueEntries();
    if (cont.length) {
      html += '<section class="shelf" style="margin-top:22px"><div class="shelf-head"><div><h2>Continue watching</h2><p>Saved on this device.</p></div><a class="link-btn" href="#/continue">View all →</a></div><div class="shelf-row">' + cont.slice(0, 6).map(continueCardHtml).join('') + '</div></section>';
    }
    if (state.watchlist.length || state.favourites.length) {
      html += '<div class="notice info" style="margin-top:16px">Your saved library is still available: <a href="#/watchlist">Watchlist (' + state.watchlist.length + ')</a> · <a href="#/favourites">Favourites (' + state.favourites.length + ')</a></div>';
    }
    return html;
  }

  function renderHome(root, token) {
    root.innerHTML = homeSkeletonHtml();
    if (state.health.configured === false) { root.innerHTML = homeOfflineHtml(); return Promise.resolve(); }
    var source = homeRecommendationSource();
    var recPromise = source
      ? Meta.getRecommendations(source.mediaType, source.tmdbId).then(function (items) { return { source: source, items: items }; }).catch(function () { return { source: null, items: [] }; })
      : Promise.resolve({ source: null, items: [] });
    return Promise.all([Meta.getLists(), recPromise]).then(function (results) {
      if (token !== state.viewToken) return;
      var lists = results[0];
      var rec = results[1];
      var recItems = rec.source ? (rec.items || []).filter(function (item) { return item.key !== rec.source.mediaType + ':' + rec.source.tmdbId; }) : [];
      registerCards([].concat(lists.trending, lists.popularMovies, lists.popularTv, lists.recentMovies, lists.recentTv, recItems));
      state.home.data = { lists: lists, recommended: { source: rec.source, items: recItems } };
      state.home.heroSlides = lists.trending.slice(0, 5);
      state.home.heroIndex = 0;
      var cont = continueEntries();
      var html = '<div id="heroBox"></div>';
      if (!state.home.heroSlides.length) {
        html += '<div class="state-box" style="margin-bottom:28px"><strong>No featured titles right now</strong><span>TMDB returned an empty trending list. Try a catalogue page or reload.</span><div class="row"><a class="btn btn-primary btn-sm" href="#/movies">Browse movies</a><a class="btn btn-ghost btn-sm" href="#/tv">Browse TV</a></div></div>';
      }
      if (cont.length) {
        html += '<section class="shelf"><div class="shelf-head"><div><h2>Continue watching</h2><p>Pick up from your saved position on this device.</p></div><a class="link-btn" href="#/continue">View all →</a></div><div class="shelf-row">' + cont.slice(0, 6).map(continueCardHtml).join('') + '</div></section>';
      }
      if (recItems.length) html += shelfHtml('Recommended for you', rec.source ? 'Because you watched ' + rec.source.title : 'Picked from your library', recItems);
      html += shelfHtml('Trending now', 'Popular movies and series this week.', lists.trending, { link: '<a class="link-btn" href="#/movies?sort=trending">Browse movies →</a>' });
      html += shelfHtml('Popular movies', 'Most watched films on TMDB.', lists.popularMovies, { link: '<a class="link-btn" href="#/movies">View all movies →</a>' });
      html += shelfHtml('Popular TV shows', 'Series people are watching now.', lists.popularTv, { link: '<a class="link-btn" href="#/tv">View all TV →</a>' });
      html += shelfHtml('Recently added movies', 'New and returning films in cinemas.', lists.recentMovies, { link: '<a class="link-btn" href="#/movies?sort=recent">More recent movies →</a>' });
      html += shelfHtml('Recently added TV', 'Series currently on the air.', lists.recentTv, { link: '<a class="link-btn" href="#/tv?sort=recent">More recent TV →</a>' });
      root.innerHTML = html;
      if (state.home.heroSlides.length) { paintHero(0); startHeroRotation(); }
      syncToggleButtons();
    }).catch(function (error) {
      if (token !== state.viewToken) return;
      root.innerHTML = errorStateHtml(error);
    });
  }

  /* ---------------- movie + TV catalogues ---------------- */

  function viewHeadHtml(media) {
    if (media === 'movie') {
      return '<div class="view-head"><div><p class="eyebrow">Movies</p><h1>Movie catalogue</h1><p>Browse films by genre and sort order. Metadata comes from TMDB; playback uses CineSrc with VidSrc mirrors as fallbacks.</p></div></div>';
    }
    return '<div class="view-head"><div><p class="eyebrow">TV shows</p><h1>TV series catalogue</h1><p>Browse series by genre, open a show for seasons and episodes, and continue from the last episode you watched.</p></div></div>';
  }

  function catalogueSkeletonHtml() {
    var cards = '';
    for (var i = 0; i < 12; i++) cards += '<div class="skeleton card-skeleton"></div>';
    return '<div class="skeleton" style="height:34px;width:260px;margin-bottom:18px"></div><div class="skeleton" style="height:64px;margin-bottom:16px"></div><div class="grid">' + cards + '</div>';
  }

  function getGenresSafe() {
    if (state.genres.movie && state.genres.tv) return Promise.resolve(state.genres);
    return Meta.getGenres().then(function (genres) {
      state.genres = genres;
      return state.genres;
    }).catch(function () { return state.genres; });
  }

  function fetchCataloguePage(media, options) {
    var opts = options || {};
    var genre = opts.genre || '';
    var sort = opts.sort || 'popular';
    var page = opts.page || 1;
    if (sort === 'recent') return Meta.discover({ media: media, genre: genre, sort: 'recent', page: page });
    if (genre) return Meta.discover({ media: media, genre: genre, sort: sort === 'top_rated' ? 'top_rated' : 'popular', page: page });
    var category = ['popular', 'top_rated', 'trending', 'upcoming', 'on_the_air', 'airing_today', 'now_playing'].indexOf(sort) !== -1 ? sort : 'popular';
    return Meta.getList(media, category, page);
  }

  function renderCatalogue(root, route, token) {
    var media = route.name === 'movies' ? 'movie' : 'tv';
    var cat = state.catalog[media];
    cat.genre = route.params.genre || '';
    cat.sort = route.params.sort || 'popular';
    root.innerHTML = catalogueSkeletonHtml();
    if (state.health.configured === false) { root.innerHTML = viewHeadHtml(media) + metadataSetupHtml(); return Promise.resolve(); }
    var pageToken = ++cat.token;
    cat.loading = true;
    cat.error = '';
    cat.items = [];
    cat.page = 0;
    cat.totalPages = 0;
    return Promise.all([getGenresSafe(), fetchCataloguePage(media, { genre: cat.genre, sort: cat.sort, page: 1 })]).then(function (results) {
      if (token !== state.viewToken || pageToken !== cat.token) return;
      var data = results[1];
      cat.items = data.items;
      cat.page = data.page;
      cat.totalPages = data.totalPages;
      cat.loading = false;
      registerCards(cat.items);
      paintCatalogue(root, media);
    }).catch(function (error) {
      if (token !== state.viewToken || pageToken !== cat.token) return;
      cat.loading = false;
      cat.error = (error && error.message) || 'Could not load titles.';
      if (error && error.code === 'TMDB_NOT_CONFIGURED') { root.innerHTML = viewHeadHtml(media) + metadataSetupHtml(); return; }
      root.innerHTML = viewHeadHtml(media) + errorStateHtml(error);
    });
  }

  function paintCatalogue(root, media) {
    var cat = state.catalog[media];
    var isMovie = media === 'movie';
    var base = isMovie ? '#/movies' : '#/tv';
    var genres = (state.genres && state.genres[media]) || [];
    var sorts = isMovie ? MOVIE_SORTS : TV_SORTS;
    var genreLinks = '<a class="chip' + (!cat.genre ? ' active' : '') + '" href="' + base + '?sort=' + encodeURIComponent(cat.sort) + '">All genres</a>';
    genres.forEach(function (genre) {
      genreLinks += '<a class="chip' + (cat.genre === String(genre.id) ? ' active' : '') + '" href="' + base + '?genre=' + genre.id + '&sort=' + encodeURIComponent(cat.sort) + '">' + esc(genre.name) + '</a>';
    });
    var sortOptions = sorts.map(function (option) {
      return '<option value="' + esc(option.value) + '"' + (option.value === cat.sort ? ' selected' : '') + '>' + esc(option.label) + '</option>';
    }).join('');
    var toolbar = '<div class="toolbar"><div class="chips" role="group" aria-label="Filter by genre">' + genreLinks + '</div>' +
      '<span class="spacer"></span><label class="field">Sort <select data-catalog-sort="' + media + '" aria-label="Sort titles">' + sortOptions + '</select></label></div>';
    var summary = '<div class="result-summary"><span><strong>' + cat.items.length + '</strong> title' + (cat.items.length === 1 ? '' : 's') + ' loaded' + (cat.totalPages ? ' · page ' + cat.page + ' of ' + Math.min(cat.totalPages, 500) : '') + '</span><span>' + esc(cat.genre ? 'Genre filter on' : 'All genres') + '</span></div>';
    var body;
    if (!cat.items.length) {
      body = '<div class="state-box"><strong>No titles found</strong><span>Try another genre or sort option.</span><div class="row"><a class="btn btn-primary btn-sm" href="' + base + '">Reset filters</a></div></div>';
    } else {
      body = '<div class="grid">' + cat.items.map(function (item) { return cardHtml(item); }).join('') + '</div>';
      if (cat.error) body += '<div class="notice" style="margin-top:14px">' + esc(cat.error) + '</div>';
      if (cat.page < cat.totalPages) {
        body += '<div class="load-more"><button class="btn" type="button" data-action="load-more" data-media="' + media + '"' + (cat.loading ? ' disabled' : '') + '>' + (cat.loading ? 'Loading…' : 'Load more') + '</button></div>';
      }
    }
    root.innerHTML = viewHeadHtml(media) + toolbar + summary + body;
  }

  function loadMoreCatalogue(media) {
    var cat = state.catalog[media];
    if (!cat || cat.loading || cat.page >= cat.totalPages) return Promise.resolve();
    var token = ++cat.token;
    cat.loading = true;
    cat.error = '';
    paintCatalogue($('viewRoot'), media);
    return fetchCataloguePage(media, { genre: cat.genre, sort: cat.sort, page: cat.page + 1 }).then(function (data) {
      if (token !== cat.token) return;
      var seen = new Set(cat.items.map(function (item) { return item.key; }));
      data.items.forEach(function (item) { if (!seen.has(item.key)) { seen.add(item.key); cat.items.push(item); } });
      cat.page = data.page;
      cat.totalPages = data.totalPages;
      cat.loading = false;
      registerCards(data.items);
      if (state.route.name === (media === 'movie' ? 'movies' : 'tv')) paintCatalogue($('viewRoot'), media);
    }).catch(function (error) {
      if (token !== cat.token) return;
      cat.loading = false;
      cat.error = (error && error.message) || 'Could not load more titles.';
      toast(cat.error);
      if (state.route.name === (media === 'movie' ? 'movies' : 'tv')) paintCatalogue($('viewRoot'), media);
    });
  }

  /* ---------------- instant debounced search ---------------- */

  function searchHistoryPanelHtml() {
    if (!state.searchHistory || !state.searchHistory.length) return '';
    return '<div class="settings-panel" style="margin-top:16px"><h2>Recent searches</h2>' +
      '<div class="chips">' + state.searchHistory.map(function (entry) {
        return '<button class="chip" type="button" data-suggestion="history" data-query="' + esc(entry) + '">' + esc(entry) + '</button>';
      }).join('') + '</div>' +
      '<div class="settings-actions"><button class="btn btn-ghost btn-sm" type="button" data-action="clear-search-history">Clear search history</button></div></div>';
  }

  function searchLandingHtml() {
    return '<div class="view-head"><div><p class="eyebrow">Search</p><h1>Find something to watch</h1><p>Type a movie or TV show name in the search box. Results update as you type.</p></div></div>' +
      '<div class="state-box"><strong>Start typing to search</strong><span>Search uses TMDB and covers movies and TV series.</span><div class="row"><a class="btn btn-primary btn-sm" href="#/movies">Browse movies</a><a class="btn btn-ghost btn-sm" href="#/tv">Browse TV shows</a></div></div>' +
      searchHistoryPanelHtml();
  }

  function searchLoadingHtml(query) {
    return '<div class="view-head"><div><p class="eyebrow">Search</p><h1>Searching for “' + esc(query) + '”…</h1></div></div>' + loadingStateHtml('Searching TMDB…');
  }

  function searchTab(label, value, count, active) {
    return '<button class="chip' + (active === value ? ' active' : '') + '" type="button" role="tab" aria-selected="' + (active === value ? 'true' : 'false') + '" data-action="search-media" data-media="' + value + '">' + esc(label) + ' (' + count + ')</button>';
  }

  function paintSearch(root, query, media) {
    var all = state.search.items || [];
    var error = state.search.error;
    var head = '<div class="view-head"><div><p class="eyebrow">Search</p><h1>Results for “' + esc(query) + '”</h1><p>' + all.length + ' title' + (all.length === 1 ? '' : 's') + ' found. Results update as you type.</p></div></div>';
    if (error) {
      if (error.code === 'TMDB_NOT_CONFIGURED') { root.innerHTML = head + metadataSetupHtml(); return; }
      root.innerHTML = head + errorStateHtml(error);
      return;
    }
    var movies = all.filter(function (item) { return item.mediaType === 'movie'; });
    var tv = all.filter(function (item) { return item.mediaType === 'tv'; });
    var shown = media === 'movie' ? movies : media === 'tv' ? tv : all;
    registerCards(shown);
    var tabs = '<div class="toolbar"><div class="chips" role="tablist" aria-label="Filter results">' + searchTab('All', 'all', all.length, media) + searchTab('Movies', 'movie', movies.length, media) + searchTab('TV Shows', 'tv', tv.length, media) + '</div></div>';
    var body = shown.length
      ? '<div class="grid">' + shown.map(function (item) { return cardHtml(item); }).join('') + '</div>'
      : '<div class="state-box"><strong>No ' + (media === 'tv' ? 'TV shows' : media === 'movie' ? 'movies' : 'titles') + ' found</strong><span>Try a different spelling or a shorter search.</span></div>';
    if (state.search.totalPages > state.search.page) {
      body += '<div class="load-more"><button class="btn" type="button" data-action="load-more-search"' + (state.search.loadingMore ? ' disabled' : '') + '>' + (state.search.loadingMore ? 'Loading…' : 'Load more results') + '</button></div>';
    }
    root.innerHTML = head + tabs + body;
  }

  function loadMoreSearch() {
    var search = state.search;
    if (!search || search.loadingMore || !search.totalPages || search.page >= search.totalPages) return Promise.resolve();
    var query = state.route.name === 'search' ? state.route.params.q : search.query;
    var media = state.route.name === 'search' ? state.route.params.media || 'all' : 'all';
    if (!query) return Promise.resolve();
    var token = ++search.token;
    search.loadingMore = true;
    paintSearch($('viewRoot'), query, media);
    return Meta.search(query, search.page + 1, '').then(function (data) {
      if (token !== state.search.token) return;
      var seen = new Set(state.search.items.map(function (item) { return item.key; }));
      (data.items || []).forEach(function (item) {
        if (!seen.has(item.key)) { seen.add(item.key); state.search.items.push(item); }
      });
      state.search.page = data.page || (search.page + 1);
      state.search.totalPages = data.totalPages || 0;
      state.search.total = data.totalResults || state.search.items.length;
      state.search.loadingMore = false;
      registerCards(data.items || []);
      if (state.route.name === 'search') paintSearch($('viewRoot'), state.route.params.q, state.route.params.media || 'all');
    }).catch(function (error) {
      if (token !== state.search.token) return;
      state.search.loadingMore = false;
      toast((error && error.message) || 'Could not load more results.');
      if (state.route.name === 'search') paintSearch($('viewRoot'), state.route.params.q, state.route.params.media || 'all');
    });
  }

  function renderSearch(root, route, token) {
    var query = String(route.params.q || '').trim();
    var media = route.params.media || 'all';
    if (!query) {
      state.search.query = '';
      state.search.loaded = false;
      setSearchLoading(false);
      root.innerHTML = searchLandingHtml();
      return Promise.resolve();
    }
    if (state.health.configured === false) {
      root.innerHTML = '<div class="view-head"><div><p class="eyebrow">Search</p><h1>Search</h1></div></div>' + metadataSetupHtml();
      return Promise.resolve();
    }
    rememberSearch(query);
    if (state.search.query === query && state.search.loaded) {
      setSearchLoading(false);
      paintSearch(root, query, media);
      return Promise.resolve();
    }
    root.innerHTML = searchLoadingHtml(query);
    setSearchLoading(true);
    var searchToken = ++state.search.token;
    return Meta.search(query, 1, '').then(function (data) {
      if (token !== state.viewToken || searchToken !== state.search.token) return;
      state.search = {
        query: query, loaded: true, items: data.items || [], total: data.totalResults || (data.items || []).length,
        totalPages: data.totalPages || 0, page: data.page || 1, loadingMore: false, error: null, token: searchToken, timer: 0
      };
      setSearchLoading(false);
      paintSearch(root, query, media);
    }).catch(function (error) {
      if (token !== state.viewToken || searchToken !== state.search.token) return;
      state.search = {
        query: query, loaded: true, items: [], total: 0, totalPages: 0, page: 1,
        loadingMore: false, error: error, token: searchToken, timer: 0
      };
      setSearchLoading(false);
      paintSearch(root, query, media);
    });
  }

  /* ---------------- detail page ---------------- */

  function detailLoadingHtml() {
    var cards = '';
    for (var i = 0; i < 6; i++) cards += '<div class="skeleton card-skeleton"></div>';
    return '<div class="skeleton" style="height:420px;border-radius:20px;margin-bottom:24px"></div><div class="skeleton" style="height:22px;width:200px;margin-bottom:14px"></div><div class="grid">' + cards + '</div>';
  }

  function episodeCardHtml(ep, data) {
    var progressKey = 'tv:' + data.tmdbId + ':s' + ep.season + ':e' + ep.episode;
    var saved = state.progress.find(function (p) { return p && p.key === progressKey; });
    var resumable = saved && !saved.completed && Number(saved.currentTime) > 5;
    var pct = resumable ? progressPct(saved.currentTime, saved.duration) : 0;
    var fallback = artFallback(ep.name, 'movie');
    var meta = [];
    if (ep.airDate) meta.push(fmtDate(ep.airDate));
    if (ep.runtime) meta.push(fmtRuntime(ep.runtime));
    var rating = fmtRating(ep.rating);
    if (rating) meta.push('★ ' + rating);
    var play = '<button class="btn btn-primary btn-sm" type="button" data-action="play-detail" data-season="' + ep.season + '" data-episode="' + ep.episode + '" data-name="' + esc(ep.name) + '">' + (resumable ? '▶ Resume' : '▶ Play') + '</button>';
    var restart = resumable ? '<button class="btn btn-ghost btn-sm" type="button" data-action="play-detail" data-season="' + ep.season + '" data-episode="' + ep.episode + '" data-name="' + esc(ep.name) + '" data-restart="1">↺ Start over</button>' : '';
    var completed = Boolean(saved && saved.completed);
    var progressLine = resumable
      ? '<div class="episode-meta">Resume at ' + esc(fmtTime(saved.currentTime)) + (saved.duration ? ' of ' + esc(fmtTime(saved.duration)) : '') + ' · ' + pct + '% watched</div>'
      : completed ? '<div class="episode-meta">✓ Watched</div>' : '';
    return '<article class="episode-card" data-episode-key="' + esc(ep.key) + '">' +
      '<button class="episode-thumb" type="button" data-action="play-detail" data-season="' + ep.season + '" data-episode="' + ep.episode + '" data-name="' + esc(ep.name) + '" aria-label="Play episode ' + ep.episode + ': ' + esc(ep.name) + '">' +
      '<img src="' + esc(ep.still || fallback) + '" data-fallback="' + esc(fallback) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">' +
      '<span class="ep-play"><span>▶</span></span></button>' +
      '<div class="episode-main">' +
      '<span class="episode-num">S' + ep.season + ' E' + ep.episode + '</span>' +
      '<h3 class="episode-name">' + esc(ep.name) + '</h3>' +
      (meta.length ? '<div class="episode-meta">' + esc(meta.join(' · ')) + '</div>' : '') +
      (ep.overview ? '<p class="episode-overview">' + esc(ep.overview) + '</p>' : '') +
      progressLine +
      (resumable ? '<span class="progress-track"><span class="progress-fill" style="width:' + pct + '%"></span></span>' : '') +
      (completed ? '<span class="progress-track"><span class="progress-fill" style="width:100%"></span></span>' : '') +
      '<div class="episode-actions">' + play + restart + '</div>' +
      '</div></article>';
  }

  function tmdbStarsHtml(rating) {
    var value = Math.max(0, Math.min(10, Number(rating) || 0));
    var full = Math.round(value / 2);
    var stars = '';
    for (var i = 0; i < 5; i++) stars += '<span class="' + (i < full ? '' : 'off') + '">★</span>';
    return '<div class="star-row" role="img" aria-label="TMDB rating ' + esc(fmtRating(value)) + ' out of 10">' + stars + '</div>';
  }

  function personalStarsHtml(data, myRating) {
    var score = myRating ? Number(myRating.score) : 0;
    var stars = RATING_SCORES.map(function (n) {
      var on = n <= score;
      return '<button type="button" class="star-btn' + (on ? ' on' : '') + '" data-action="set-rating" data-key="' + esc(data.key) + '" data-score="' + n + '" aria-label="Rate ' + n + ' out of 10" aria-pressed="' + (on ? 'true' : 'false') + '" title="' + n + ' / 10">★</button>';
    }).join('');
    return '<div class="star-rate" role="group" aria-label="Your rating from 1 to 10">' + stars + '</div>';
  }

  function ratingSectionHtml(data, myRating) {
    var tmdbRating = Number(data.rating) || 0;
    var votes = Number(data.voteCount) || 0;
    var tmdbBlock;
    if (tmdbRating > 0) {
      tmdbBlock = '<div class="rating-score">' + esc(fmtRating(tmdbRating)) + '<small>/10</small></div>' + tmdbStarsHtml(tmdbRating) +
        '<span class="rating-count">' + (votes > 0 ? votes.toLocaleString() + ' TMDB vote' + (votes === 1 ? '' : 's') : 'No vote count available') + '</span>';
    } else {
      tmdbBlock = '<div class="rating-unavailable">Not rated on TMDB yet. No score or vote count is shown.</div>';
    }
    var personalBlock = personalStarsHtml(data, myRating) +
      '<div class="rating-actions"><span class="rating-value">' + (myRating ? 'Your rating: ' + myRating.score + '/10' : 'Not rated yet') + '</span>' +
      (myRating ? '<button class="btn btn-ghost tiny" type="button" data-action="remove-rating" data-key="' + esc(data.key) + '">Remove rating</button>' : '') + '</div>' +
      '<span class="rating-count">Personal ratings stay in this browser (IndexedDB) and stay separate from TMDB ratings.</span>';
    return '<section class="detail-section" id="ratingsSection"><div class="detail-section-head"><h2>Ratings</h2><span class="muted">TMDB vs your rating</span></div>' +
      '<div class="rating-grid">' +
      '<div class="rating-panel tmdb-rating"><span class="rating-panel-label">TMDB rating</span>' + tmdbBlock + '</div>' +
      '<div class="rating-panel personal"><span class="rating-panel-label">Your rating</span>' + personalBlock + '</div>' +
      '</div></section>';
  }

  function detailHtml(data, seasonNumber, seasonData, seasonError, firstEpisode) {
    var isTv = data.mediaType === 'tv';
    var latest = isTv ? latestShowProgress(data.tmdbId) : unfinishedMovieProgress(data.tmdbId);
    var lastWatched = isTv ? lastWatchedEpisodeProgress(data.tmdbId) : null;
    var myRating = ratingForKey(data.key);
    var inWatchlist = state.watchlist.some(function (w) { return w.key === data.key; });
    var inFav = state.favourites.some(function (f) { return f.key === data.key; });
    var fallback = artFallback(data.title, data.mediaType);
    var backdrop = data.backdrop || data.poster || fallback;
    var poster = data.poster || fallback;
    var rating = fmtRating(data.rating);
    var meta = [];
    if (rating) meta.push('<span class="pill star">★ ' + esc(rating) + '</span>');
    if (myRating) meta.push('<span class="pill user">Your rating: ' + esc(myRating.score) + '/10</span>');
    if (data.year) meta.push('<span class="pill">' + esc(data.year) + '</span>');
    if (isTv) {
      if (data.numberOfSeasons) meta.push('<span class="pill">' + data.numberOfSeasons + ' season' + (data.numberOfSeasons === 1 ? '' : 's') + '</span>');
      if (data.numberOfEpisodes) meta.push('<span class="pill">' + data.numberOfEpisodes + ' episodes</span>');
    } else if (data.runtime) {
      meta.push('<span class="pill">' + esc(fmtRuntime(data.runtime)) + '</span>');
    }
    (data.genres || []).slice(0, 3).forEach(function (genre) { meta.push('<span class="pill">' + esc(genre.name) + '</span>'); });

    var playLabel, playAttrs = ' data-auto="1"';
    if (isTv) {
      var target = latest
        ? { season: latest.season, episode: latest.episode, title: latest.episodeTitle || '', resumable: true }
        : lastWatched
          ? { season: lastWatched.season, episode: lastWatched.episode, title: lastWatched.episodeTitle || '', resumable: false }
          : { season: seasonNumber, episode: firstEpisode, title: '', resumable: false };
      playLabel = (target.resumable ? '▶ Resume S' : '▶ Play S') + target.season + ' E' + target.episode;
      playAttrs += ' data-season="' + target.season + '" data-episode="' + target.episode + '" data-name="' + esc(target.title) + '"';
    } else {
      playLabel = latest ? '▶ Resume from ' + fmtTime(latest.currentTime) : '▶ Play';
    }
    var restartBtn = (latest || lastWatched) ? '<button class="btn" type="button" data-action="play-detail"' + playAttrs + ' data-restart="1">↺ Start over</button>' : '';
    var actions = '<div class="detail-actions">' +
      '<button class="btn btn-primary" type="button" data-action="play-detail"' + playAttrs + '>' + esc(playLabel) + '</button>' +
      restartBtn +
      '<button class="btn' + (inWatchlist ? ' active' : '') + '" type="button" data-action="toggle-watchlist" data-key="' + esc(data.key) + '">' + (inWatchlist ? '✓ In watchlist' : '+ Watchlist') + '</button>' +
      '<button class="btn' + (inFav ? ' active' : '') + '" type="button" data-action="toggle-favourite" data-key="' + esc(data.key) + '">' + (inFav ? '♥ Favourite' : '♡ Favourite') + '</button>' +
      '</div>';

    var facts = [];
    if (isTv) {
      facts.push(['First aired', fmtDate(data.firstAirDate)]);
      facts.push(['Last aired', data.lastAirDate ? fmtDate(data.lastAirDate) : '—']);
      facts.push(['Status', data.status || '—']);
      facts.push(['Episodes', (data.numberOfEpisodes || '—') + (data.seasonCount ? '' : '')]);
      if (data.networks && data.networks.length) facts.push(['Network', data.networks.join(', ')]);
      if (data.createdBy && data.createdBy.length) facts.push(['Created by', data.createdBy.join(', ')]);
    } else {
      facts.push(['Release date', fmtDate(data.releaseDate)]);
      facts.push(['Runtime', fmtRuntime(data.runtime) || '—']);
      facts.push(['Status', data.status || '—']);
      facts.push(['Director', data.directors && data.directors.length ? data.directors.join(', ') : '—']);
      if (data.voteCount) facts.push(['Votes', Number(data.voteCount).toLocaleString()]);
      if (data.genres && data.genres.length) facts.push(['Genres', data.genres.map(function (g) { return g.name; }).join(', ')]);
    }
    var factsHtml = '<div class="facts-grid">' + facts.map(function (fact) {
      return '<div class="fact"><span>' + esc(fact[0]) + '</span><strong>' + esc(fact[1]) + '</strong></div>';
    }).join('') + '</div>';

    var html = '<button class="detail-back" type="button" data-action="back">← Back</button>' +
      '<section class="detail-hero">' +
      '<div class="detail-backdrop"><img src="' + esc(backdrop) + '" data-fallback="' + esc(fallback) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></div>' +
      '<div class="detail-content">' +
      '<div class="detail-poster"><img src="' + esc(poster) + '" data-fallback="' + esc(fallback) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></div>' +
      '<div class="detail-main">' +
      '<p class="eyebrow">' + (isTv ? 'TV series' : 'Movie') + '</p>' +
      '<h1 class="detail-title">' + esc(data.title) + '</h1>' +
      (meta.length ? '<div class="detail-meta">' + meta.join('') + '</div>' : '') +
      '<p class="detail-overview">' + esc(data.overview || 'No overview is available for this title yet.') + '</p>' +
      actions + '</div></div></section>' +
      '<section class="detail-section"><div class="detail-section-head"><h2>Details</h2></div>' + factsHtml + '</section>' +
      ratingSectionHtml(data, myRating);

    if (isTv) {
      var seasons = data.seasons || [];
      var seasonPicker = seasons.length ? '<div class="season-picker" role="tablist" aria-label="Seasons">' + seasons.map(function (season) {
        return '<a class="chip' + (season.seasonNumber === seasonNumber ? ' active' : '') + '" href="#/title/tv/' + data.tmdbId + '?season=' + season.seasonNumber + '">' + esc(season.name) + ' · ' + season.episodeCount + '</a>';
      }).join('') + '</div>' : '<p class="muted">No season information is available for this series.</p>';
      var episodesHtml;
      if (seasonError) {
        episodesHtml = '<div class="state-box error"><strong>Episodes could not load</strong><span>' + esc(seasonError) + '</span><div class="row"><a class="btn btn-primary btn-sm" href="#/title/tv/' + data.tmdbId + '?season=' + seasonNumber + '">Try again</a></div></div>';
      } else if (!seasonData || !seasonData.episodes || !seasonData.episodes.length) {
        episodesHtml = '<div class="state-box"><strong>No episodes listed</strong><span>TMDB has no episodes for this season yet.</span></div>';
      } else {
        episodesHtml = '<div class="episode-list">' + seasonData.episodes.map(function (ep) { return episodeCardHtml(ep, data); }).join('') + '</div>';
      }
      html += '<section class="detail-section" id="seasonsSection"><div class="detail-section-head"><h2>Seasons &amp; episodes</h2><span class="muted">' + esc((seasonData && seasonData.name) || ('Season ' + seasonNumber)) + '</span></div>' + seasonPicker + episodesHtml + '</section>';
    }

    if (data.cast && data.cast.length) {
      html += '<section class="detail-section"><div class="detail-section-head"><h2>Cast</h2></div><div class="cast-row">' + data.cast.map(function (person) {
        var avatar = person.profile ? '<img class="cast-avatar" src="' + esc(person.profile) + '" data-fallback="' + esc(artFallback(person.name, 'movie')) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '<div class="cast-avatar cast-avatar-empty">' + esc(initialsOf(person.name)) + '</div>';
        return '<div class="cast-card">' + avatar + '<div class="cast-name">' + esc(person.name) + '</div><div class="cast-role">' + esc(person.character || '') + '</div></div>';
      }).join('') + '</div></section>';
    }

    if (data.crew && data.crew.length) {
      html += '<section class="detail-section"><div class="detail-section-head"><h2>Crew</h2></div><div class="chips">' + data.crew.slice(0, 12).map(function (person) {
        return '<span class="chip">' + esc(person.name) + (person.job ? ' · ' + esc(person.job) : '') + '</span>';
      }).join('') + '</div></section>';
    }

    var providers = P.providersFor(data.mediaType);
    var sourceRows = providers.map(function (provider) {
      return '<div class="source-row"><div class="s-main"><strong>' + esc(provider.name) + '</strong><small>' + esc(provider.note || '') + '</small></div>' +
        '<span class="badge ' + (provider.id === providers[0].id ? 'good' : 'neutral') + '">' + esc(provider.role || 'Fallback') + '</span>' +
        '<button class="btn btn-ghost btn-sm" type="button" data-action="play-detail" data-auto="1" data-provider="' + esc(provider.id) + '"' + (isTv ? ' data-season="' + seasonNumber + '" data-episode="' + firstEpisode + '"' : '') + '>Play on ' + esc(provider.name) + '</button></div>';
    }).join('');
    html += '<section class="detail-section"><div class="detail-section-head"><h2>Playback sources</h2><span class="muted">TMDB ID ' + esc(data.tmdbId) + (isTv ? ' · S' + seasonNumber + ' E' + firstEpisode : '') + '</span></div>' +
      '<div class="source-list">' + sourceRows + '</div></section>';

    var related = (data.recommendations && data.recommendations.length) ? data.recommendations : (data.similar || []);
    if (related.length) html += shelfHtml('Recommended titles', 'More like ' + data.title, related);
    return html;
  }

  function renderDetail(root, route, token) {
    root.innerHTML = detailLoadingHtml();
    var media = route.params.media;
    var id = route.params.id;
    var key = media + ':' + id;
    var dataPromise;
    if (state.detail.data && state.detail.key === key) {
      dataPromise = Promise.resolve(state.detail.data);
    } else {
      state.detail = { key: key, media: media, id: id, data: null, seasonNumber: null, seasonData: null, seasonError: '', firstEpisode: 1 };
      dataPromise = Meta.getDetails(media, id).then(function (data) {
        if (state.detail.key === key) state.detail.data = data;
        registerCards([data].concat(data.recommendations || [], data.similar || []));
        return data;
      });
    }
    return dataPromise.then(function (data) {
      if (token !== state.viewToken) return;
      state.detail.data = data;
      var seasonNumber = null, seasonData = null, seasonError = '', firstEpisode = 1;
      var seasonPromise;
      if (media === 'tv') {
        var validNumbers = new Set((data.seasons || []).map(function (s) { return s.seasonNumber; }));
        var progress = latestShowProgress(id) || lastWatchedEpisodeProgress(id);
        var requested = route.params.season != null ? Number(route.params.season) : null;
        if (requested != null && validNumbers.has(requested)) seasonNumber = requested;
        else if (progress && validNumbers.has(progress.season)) seasonNumber = progress.season;
        else {
          var firstRegular = (data.seasons || []).find(function (s) { return s.seasonNumber >= 1 && s.episodeCount > 0; });
          seasonNumber = firstRegular ? firstRegular.seasonNumber : (data.seasons && data.seasons[0] ? data.seasons[0].seasonNumber : 1);
        }
        if (state.detail.seasonNumber === seasonNumber && state.detail.seasonData) {
          seasonData = state.detail.seasonData;
          firstEpisode = state.detail.firstEpisode || 1;
          seasonPromise = Promise.resolve(seasonData);
        } else {
          seasonPromise = Meta.getSeason(id, seasonNumber).then(function (result) {
            if (result.episodes && result.episodes.length) firstEpisode = result.episodes[0].episode;
            return result;
          }).catch(function (error) { seasonError = (error && error.message) || 'Could not load episodes.'; return null; });
        }
      } else {
        seasonPromise = Promise.resolve(null);
      }
      return seasonPromise.then(function (result) {
        if (token !== state.viewToken) return;
        if (media === 'tv') {
          seasonData = result || seasonData;
          state.detail.seasonNumber = seasonNumber;
          state.detail.seasonData = seasonData;
          state.detail.seasonError = seasonError;
          state.detail.firstEpisode = firstEpisode;
        }
        root.innerHTML = detailHtml(data, seasonNumber, seasonData, seasonError, firstEpisode);
        document.title = (data.title || 'Title') + ' — Anix';
        syncToggleButtons();
      });
    }).catch(function (error) {
      if (token !== state.viewToken) return;
      root.innerHTML = '<button class="detail-back" type="button" data-action="back">← Back</button>' + errorStateHtml(error);
    });
  }

  /* ---------------- watchlist, favourites, continue, history ---------------- */

  function paintSavedView(root, name) {
    var isWatch = name === 'watchlist';
    var items = isWatch ? state.watchlist : state.favourites;
    registerCards(items);
    var html = '<div class="view-head"><div><p class="eyebrow">Your space</p><h1>' + (isWatch ? 'Watchlist' : 'Favourites') + '</h1><p>' +
      (isWatch ? 'Movies and TV shows you saved to watch later. Stored on this device.' : 'Titles you marked as favourites. Stored on this device.') + '</p></div></div>';
    if (!items.length) {
      html += '<div class="state-box"><strong>' + (isWatch ? 'Your watchlist is empty' : 'No favourites yet') + '</strong><span>Open any movie or TV show and use the ' + (isWatch ? 'Watchlist' : 'Favourite') + ' button to save it here.</span><div class="row"><a class="btn btn-primary btn-sm" href="#/movies">Browse movies</a><a class="btn btn-ghost btn-sm" href="#/tv">Browse TV shows</a></div></div>';
    } else {
      html += '<div class="result-summary"><span><strong>' + items.length + '</strong> saved title' + (items.length === 1 ? '' : 's') + '</span><span>' + (items.some(function (i) { return i.legacy; }) ? 'Legacy items are kept from the previous Anix version.' : '') + '</span></div>';
      html += '<div class="grid">' + items.map(function (item) { return cardHtml(item, { removeAction: isWatch ? 'remove-watchlist' : 'remove-favourite' }); }).join('') + '</div>';
    }
    root.innerHTML = html;
  }

  function paintContinueView(root) {
    var entries = continueEntries();
    var html = '<div class="view-head"><div><p class="eyebrow">Your space</p><h1>Continue watching</h1><p>Movies and episodes you started. Resume returns to your saved position; finished titles drop off automatically.</p></div></div>';
    if (!entries.length) {
      html += '<div class="state-box"><strong>Nothing in progress</strong><span>Start a movie or an episode and it will appear here with a resume point.</span><div class="row"><a class="btn btn-primary btn-sm" href="#/movies">Find a movie</a><a class="btn btn-ghost btn-sm" href="#/tv">Find a TV show</a></div></div>';
    } else {
      html += '<div class="grid wide">' + entries.map(continueCardHtml).join('') + '</div>';
    }
    root.innerHTML = html;
  }

  function paintHistoryView(root) {
    var items = state.history || [];
    var html = '<div class="view-head"><div><p class="eyebrow">Your space</p><h1>Recently watched</h1><p>Movies, episodes and shows you opened, newest first. Stored only on this device.</p></div>' +
      (items.length ? '<button class="btn btn-ghost btn-sm" type="button" data-action="clear-history">Clear history</button>' : '') + '</div>';
    if (!items.length) {
      html += '<div class="state-box"><strong>No history yet</strong><span>Play a movie or open a TV episode and it will show up here.</span></div>';
    } else {
      html += '<div class="history-list">' + items.map(function (entry) {
        var fallback = artFallback(entry.title, entry.mediaType);
        var sub = [entry.subtitle, timeAgo(entry.watchedAt)].filter(Boolean).join(' · ');
        return '<div class="history-row"><a class="h-link" href="' + esc(detailHref(entry)) + '">' +
          '<img src="' + esc(entry.poster || fallback) + '" data-fallback="' + esc(fallback) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">' +
          '<span class="h-main"><strong>' + esc(entry.title) + '</strong><small>' + esc(sub) + '</small></span></a>' +
          '<span class="h-kind">' + (entry.legacy ? 'LEGACY' : entry.mediaType === 'tv' ? 'TV' : 'MOVIE') + '</span>' +
          '<button class="btn btn-ghost tiny" type="button" data-action="remove-history" data-key="' + esc(entry.key) + '">Remove</button></div>';
      }).join('') + '</div>';
    }
    root.innerHTML = html;
  }

  function paintRatingsView(root) {
    var items = state.ratings || [];
    var filter = String(state.ratingsFilter || 'all');
    var shown = filter === 'all' ? items : items.filter(function (row) { return Number(row.score) === Number(filter); });
    registerCards(items);
    var options = '<option value="all"' + (filter === 'all' ? ' selected' : '') + '>All ratings</option>' + RATING_SCORES.slice().reverse().map(function (n) {
      return '<option value="' + n + '"' + (filter === String(n) ? ' selected' : '') + '>' + n + ' / 10</option>';
    }).join('');
    var html = '<div class="view-head"><div><p class="eyebrow">Your space</p><h1>My ratings</h1><p>Personal ratings you saved from 1 to 10. Stored on this device and kept separate from TMDB ratings.</p></div></div>';
    if (!items.length) {
      html += '<div class="state-box"><strong>No personal ratings yet</strong><span>Open any movie or TV show and use the rating stars to score it from 1 to 10.</span><div class="row"><a class="btn btn-primary btn-sm" href="#/movies">Browse movies</a><a class="btn btn-ghost btn-sm" href="#/tv">Browse TV shows</a></div></div>';
    } else {
      html += '<div class="rating-filter"><label class="field">Filter by rating <select id="ratingFilter" aria-label="Filter by personal rating">' + options + '</select></label>' +
        '<span class="muted">' + shown.length + ' of ' + items.length + ' rated title' + (items.length === 1 ? '' : 's') + '</span></div>';
      if (!shown.length) {
        html += '<div class="state-box"><strong>No titles rated ' + esc(filter) + '/10</strong><span>Choose another filter or rate more titles.</span></div>';
      } else {
        html += '<div class="grid">' + shown.map(function (item) { return cardHtml(item, { removeAction: 'remove-rating', userScore: item.score }); }).join('') + '</div>';
      }
    }
    root.innerHTML = html;
  }

  function findLegacyRecord(key) {
    var fullKey = key.indexOf('legacy:') === 0 ? key : 'legacy:' + key;
    var pools = [state.watchlist, state.favourites, state.progress, state.history];
    for (var i = 0; i < pools.length; i++) {
      var found = (pools[i] || []).find(function (entry) { return entry && entry.key === fullKey; });
      if (found) return found;
    }
    return null;
  }

  function paintLegacyView(root, key) {
    var record = findLegacyRecord(key || '');
    var back = '<button class="detail-back" type="button" data-action="back">← Back</button>';
    if (!record) {
      root.innerHTML = back + '<div class="state-box"><strong>Legacy item not found</strong><span>It may have been removed from your library.</span></div>';
      return;
    }
    var isTv = record.mediaType === 'tv';
    var fallback = artFallback(record.title, record.mediaType);
    var actions = '';
    if (state.watchlist.some(function (w) { return w.key === record.key; })) actions += '<button class="btn btn-ghost" type="button" data-action="remove-watchlist" data-key="' + esc(record.key) + '">Remove from watchlist</button>';
    if (state.favourites.some(function (f) { return f.key === record.key; })) actions += '<button class="btn btn-ghost" type="button" data-action="remove-favourite" data-key="' + esc(record.key) + '">Remove from favourites</button>';
    if (state.progress.some(function (p) { return p.key === record.key; })) actions += '<button class="btn btn-ghost" type="button" data-action="remove-progress" data-key="' + esc(record.key) + '">Remove progress</button>';
    if (state.history.some(function (h) { return h.key === record.key; })) actions += '<button class="btn btn-ghost" type="button" data-action="remove-history" data-key="' + esc(record.key) + '">Remove from history</button>';
    root.innerHTML = back +
      '<section class="detail-hero"><div class="detail-backdrop"><img src="' + esc(record.backdrop || record.poster || fallback) + '" data-fallback="' + esc(fallback) + '" alt="" loading="lazy" decoding="async"></div>' +
      '<div class="detail-content"><div class="detail-poster"><img src="' + esc(record.poster || fallback) + '" data-fallback="' + esc(fallback) + '" alt="" loading="lazy" decoding="async"></div>' +
      '<div class="detail-main"><p class="eyebrow">Legacy library item</p><h1 class="detail-title">' + esc(record.title) + '</h1>' +
      '<div class="detail-meta"><span class="pill">' + (isTv ? 'TV' : 'Movie') + '</span>' + (record.year ? '<span class="pill">' + esc(record.year) + '</span>' : '') + (fmtRating(record.rating) ? '<span class="pill star">★ ' + esc(fmtRating(record.rating)) + '</span>' : '') + '</div>' +
      '<p class="detail-overview">' + esc(record.overview || record.episodeTitle || 'Saved from the previous version of Anix.') + '</p>' +
      '<div class="notice info" style="margin-bottom:14px"><strong>Legacy item.</strong> This entry has no TMDB ID, so it cannot be matched to the new CineSrc / VidSrc playback sources. Your original data is intact. You can roll back the migration from <a href="#/providers">Providers &amp; settings</a>.</div>' +
      '<div class="detail-actions">' + actions + '</div></div></div></section>';
  }

  /* ---------------- providers & settings ---------------- */

  function migrationSummaryText() {
    var m = state.migration;
    if (!m) return 'No migration has run yet.';
    if (m.status === 'done') {
      var c = m.counts || {};
      return 'Legacy data migrated on ' + fmtDateTime(m.migratedAt) + ': ' + (c.watchlist || 0) + ' watchlist item(s), ' + (c.progress || 0) + ' progress record(s), ' + (c.history || 0) + ' history item(s). Original localStorage keys are still intact.';
    }
    if (m.status === 'rolled-back') return 'Legacy migration was rolled back on ' + fmtDateTime(m.rolledBackAt) + '. Original data was restored and migrated copies were removed.';
    if (m.status === 'none') return 'No legacy Anix v1 data was found in this browser. Original keys are never removed.';
    return 'Status: ' + esc(m.status || 'unknown') + '.';
  }

  function prefCheck(key, label) {
    var prefs = state.prefs || {};
    return '<label class="pref-check"><input type="checkbox" data-pref="' + esc(key) + '"' + (prefs[key] ? ' checked' : '') + '> ' + esc(label) + '</label>';
  }

  function prefSelect(key, label, options) {
    var current = String((state.prefs || {})[key]);
    return '<label class="pref-field">' + esc(label) + '<select data-pref="' + esc(key) + '">' + options.map(function (option) {
      var value = typeof option === 'string' ? option : option.value;
      var text = typeof option === 'string' ? option : option.label;
      return '<option value="' + esc(value) + '"' + (String(value) === current ? ' selected' : '') + '>' + esc(text) + '</option>';
    }).join('') + '</select></label>';
  }

  /* ---------------- provider availability + diagnostics ---------------- */

  function providerMetaLine(provider) {
    var health = providerHealthState(provider.id);
    var routeInfo = (window.CMRouting && window.CMRouting.providerRoute) ? window.CMRouting.providerRoute('anix', provider.id) : null;
    var probe = providerProbeUrl(provider);
    var fallbackRoute = Backend.buildUrl(Backend.resolveWebProxyBase(), { url: probe, format: 'json' });
    if (!health || !health.checkedAt) {
      return { requestedUrl: probe, route: fallbackRoute, proxyStatus: null, upstreamStatus: null, mime: '', responseTimeMs: null, cache: '', compatibilityLabel: 'Not tested — availability checks use /api/web HEAD; embed playback stays direct.' };
    }
    return {
      requestedUrl: health.requestedUrl || probe,
      route: health.route || fallbackRoute,
      proxyStatus: health.proxyStatus != null ? health.proxyStatus : (health.status === 'checking' ? null : 0),
      upstreamStatus: health.httpStatus || health.upstreamStatus || null,
      mime: health.mime || '',
      responseTimeMs: health.responseTimeMs != null ? health.responseTimeMs : (health.latencyMs != null ? health.latencyMs : null),
      cache: health.cache || '',
      compatibilityLabel: health.compatibilityLabel || (health.status === 'unreachable' && health.message ? health.message : 'Availability check only; playback loads directly in the provider iframe.')
    };
  }

  function describeProviderHealth(provider) {
    var supports = provider.supports || {};
    var supportsAny = supports.movie !== false || supports.tv !== false;
    if (!supportsAny) return { status: 'unsupported', label: 'Unsupported', cls: 'warn', detail: 'This provider supports no media types.' };
    var health = providerHealthState(provider.id);
    if (health.status === 'checking') return { status: 'checking', label: 'Checking…', cls: 'neutral', detail: 'Testing the endpoint via /api/web HEAD.' };
    if (health.status === 'reachable') {
      return { status: 'reachable', label: 'Working', cls: 'good', detail: 'Endpoint reachable' + (health.httpStatus ? ' · HTTP ' + health.httpStatus : '') + (health.latencyMs != null ? ' · ' + health.latencyMs + ' ms' : '') + (health.checkedAt ? ' · ' + timeAgo(health.checkedAt) : '') + ' · embed playback stays direct' };
    }
    if (health.status === 'unreachable') {
      return { status: 'unreachable', label: 'Unavailable', cls: 'bad', detail: (health.httpStatus ? 'HTTP ' + health.httpStatus + ' · ' : '') + (health.message || 'The endpoint failed its last availability check.') };
    }
    return { status: 'unknown', label: 'Not checked', cls: 'neutral', detail: 'Check reachability via /api/web HEAD. Playback stays on the provider embed in its own iframe.' };
  }

  function providerProbeUrl(provider) {
    if (!provider || !provider.embedBase) return '';
    return String(provider.embedBase).replace(/\/+$/, '') + '/movie/603';
  }

  function checkProviderHealth(provider, options) {
    var opts = options || {};
    if (!provider) return Promise.resolve({ status: 'unknown' });
    var existing = providerHealthState(provider.id);
    if (existing.status === 'checking' && !opts.force) return Promise.resolve(existing);
    state.providerHealth[provider.id] = { status: 'checking', httpStatus: null, checkedAt: Date.now(), message: '' };
    if (!opts.silent) {
      if (state.route.name === 'providers') paintProvidersView($('viewRoot'));
      else if (state.route.name === 'diagnostics') paintDiagnosticsView($('viewRoot'));
    }
    var target = providerProbeUrl(provider);
    if (!target) {
      var missing = { status: 'unreachable', httpStatus: null, checkedAt: Date.now(), message: 'Provider has no embed endpoint.' };
      state.providerHealth[provider.id] = missing;
      return Promise.resolve(missing);
    }
    function finish(record) {
      state.providerHealth[provider.id] = record;
      if (!opts.silent) {
        if (state.route.name === 'providers') paintProvidersView($('viewRoot'));
        else if (state.route.name === 'diagnostics') paintDiagnosticsView($('viewRoot'));
      }
      return record;
    }
    return Backend.proxyHead(target, { timeoutMs: 10000 }).then(function (result) {
      var baseRecord = {
        provider: provider.name, providerId: provider.id,
        requestedUrl: result.requestedUrl || target,
        route: result.route || result.requestedRoute || '',
        proxyStatus: result.proxyStatus != null ? result.proxyStatus : (result.status || 0),
        upstreamStatus: result.hasUpstreamStatus ? (Number(result.upstreamStatus) || 0) : null,
        mime: result.mime || '',
        latencyMs: result.latencyMs || 0, responseTimeMs: result.latencyMs || 0,
        cache: result.cache || '',
        playbackMode: 'direct-browser'
      };
      if (result.hasUpstreamStatus) {
        var status = Number(result.upstreamStatus) || 0;
        var reachable = status >= 200 && status < 400;
        var failMessage = reachable ? '' : ((result.data && result.data.error) || result.error || ('The provider endpoint responded with HTTP ' + status + '.'));
        var classification = reachable ? 'Working — availability only' : (status === 403 || status === 451 || status === 401 ? 'Blocked by source' : 'Unavailable upstream');
        return finish(Object.assign(baseRecord, {
          status: reachable ? 'reachable' : 'unreachable',
          httpStatus: status,
          checkedAt: Date.now(),
          message: failMessage,
          failureReason: failMessage,
          classification: classification,
          compatibilityLabel: reachable ? 'Availability check works through /api/web HEAD; actual embed playback loads directly in the provider iframe because cookies, DRM/EME, postMessage origin checks and WebRTC media are not proxied.' : classification + '; actual playback was not tested and is not proxied.'
        }));
      }
      var message = result.error || (result.data && result.data.error) || (result.code ? 'Web proxy error: ' + result.code : 'The web proxy could not reach the provider.');
      var proxyFailure = result.code && !result.hasUpstreamStatus;
      return finish(Object.assign(baseRecord, {
        status: 'unreachable', httpStatus: null, checkedAt: Date.now(), message: message,
        failureReason: message,
        classification: proxyFailure ? 'Proxy failure' : 'Unavailable upstream',
        compatibilityLabel: (proxyFailure ? 'Proxy failure' : 'Unavailable upstream') + '; actual embed playback was not tested.'
      }));
    }).catch(function (error) {
      var message = (error && error.message) || 'Availability check failed.';
      return finish({
        status: 'unreachable', httpStatus: null, checkedAt: Date.now(), message: message,
        provider: provider.name, providerId: provider.id, requestedUrl: target,
        route: Backend.buildUrl(Backend.resolveWebProxyBase(), { url: target, format: 'json' }),
        proxyStatus: 0, upstreamStatus: null, mime: '', latencyMs: 0, responseTimeMs: 0, cache: '',
        failureReason: message, classification: 'Proxy failure', playbackMode: 'direct-browser',
        compatibilityLabel: 'Proxy failure; actual embed playback was not tested.'
      });
    });
  }

  function checkProviderById(providerId) {
    var provider = P.embedProviders().find(function (entry) { return entry.id === providerId; }) || null;
    if (!provider) { toast('Unknown provider.'); return Promise.resolve(null); }
    return checkProviderHealth(provider, {}).then(function (record) {
      var health = providerHealthState(providerId);
      if (record && record.status === 'reachable') toast(provider.name + ' is reachable' + (record.httpStatus ? ' (HTTP ' + record.httpStatus + ')' : '') + '.');
      else toast(provider.name + ' is unavailable: ' + ((health && health.message) || (record && record.httpStatus ? 'HTTP ' + record.httpStatus : 'check failed')));
      return record;
    });
  }

  function checkAllProviders() {
    var providers = P.embedProviders();
    if (!providers.length) return Promise.resolve([]);
    providers.forEach(function (provider) {
      state.providerHealth[provider.id] = { status: 'checking', httpStatus: null, checkedAt: Date.now(), message: '' };
    });
    if (state.route.name === 'providers') paintProvidersView($('viewRoot'));
    else if (state.route.name === 'diagnostics') paintDiagnosticsView($('viewRoot'));
    return Promise.all(providers.map(function (provider) {
      return checkProviderHealth(provider, { silent: true, force: true });
    })).then(function (rows) {
      if (state.route.name === 'providers') paintProvidersView($('viewRoot'));
      else if (state.route.name === 'diagnostics') paintDiagnosticsView($('viewRoot'));
      var working = rows.filter(function (row) { return row && row.status === 'reachable'; }).length;
      toast(working + ' of ' + rows.length + ' provider endpoints reachable.');
      return rows;
    });
  }

  function diagResult(ok, status, message, extra) {
    return Object.assign({ ok: ok, status: status == null ? null : Number(status), message: message || '' }, extra || {});
  }

  function runBackendCheck() {
    var url = Backend.resolveBackendOrigin() + '/api/anix?type=health';
    return Backend.fetchRaw(url, { method: 'HEAD', timeoutMs: 8000, accept: 'application/json' }).then(function (result) {
      if (result.status >= 200 && result.status < 500) {
        return diagResult(true, result.status, 'Backend responded to a HEAD request at ' + url + '.');
      }
      return diagResult(false, result.status || null, result.error || 'The backend is not reachable.');
    });
  }

  function runAnixApiCheck() {
    var url = Backend.resolveApiBase() + '?type=health';
    return Backend.probeJson(url, { timeoutMs: 8000 }).then(function (probe) {
      if (!probe.httpOk) {
        var err = (probe.data && probe.data.error) || probe.error || ('Anix API returned HTTP ' + probe.status + '.');
        return diagResult(false, probe.status || null, err);
      }
      if (!probe.jsonOk || !probe.data) return diagResult(false, probe.status, 'Anix API returned invalid JSON.');
      var data = probe.data;
      var valid = data.ok === true && data.service === 'Anix TMDB API';
      return diagResult(Boolean(valid), probe.status, valid
        ? 'Anix API is online. TMDB configured: ' + (data.configured ? 'yes' : 'no') + '.'
        : 'The Anix API returned an unexpected response.', { configured: Boolean(data.configured) });
    });
  }

  function runProxyCheck() {
    var url = Backend.resolveWebProxyHealthUrl();
    return Backend.probeJson(url, { timeoutMs: 8000 }).then(function (probe) {
      if (!probe.httpOk) {
        var err = (probe.data && probe.data.error) || probe.error || ('Web proxy returned HTTP ' + probe.status + '.');
        return diagResult(false, probe.status || null, err);
      }
      if (!probe.jsonOk || !probe.data) return diagResult(false, probe.status, 'The web proxy returned invalid JSON.');
      var data = probe.data;
      var valid = data.ok === true && data.service === 'Code Maths Web Proxy';
      var hosts = data.allowlist && Array.isArray(data.allowlist.hosts) ? data.allowlist.hosts.length : 0;
      return diagResult(Boolean(valid), probe.status, valid
        ? 'Web proxy is online. ' + (data.enabled === false ? 'Proxy is disabled on this deployment. ' : '') + 'Allowlisted hosts: ' + hosts + '.'
        : 'The web proxy returned an unexpected response.', { allowlistCount: hosts, enabled: data.enabled !== false });
    });
  }

  function runTmdbDiagnostics() {
    return Backend.fetchRaw(Backend.resolveApiBase() + '?type=diagnostics', { timeoutMs: 32000 }).then(function (result) {
      if (!result.ok) {
        var msg = (result.data && result.data.error) || result.error || ('Diagnostics endpoint returned HTTP ' + result.status + '.');
        return { error: diagResult(false, result.status || null, msg) };
      }
      if (!result.jsonOk || !result.data || typeof result.data.checks !== 'object' || !result.data.checks) {
        return { error: diagResult(false, result.status, 'The diagnostics endpoint returned invalid JSON.') };
      }
      var checks = result.data.checks;
      function row(label, entry) {
        var probe = entry && typeof entry === 'object' ? entry : {};
        var tmdbStatus = Number(probe.status) > 0 ? Number(probe.status) : 0;
        if (probe.ok) {
          var extra = '';
          if (label === 'auth') extra = ' · TMDB accepted the server credentials';
          else if (label === 'search') extra = ' · ' + (probe.results != null ? probe.results + ' result' + (probe.results === 1 ? '' : 's') : 'response received');
          else if (label === 'details') extra = ' · ' + (probe.title || ('TMDB id ' + probe.id));
          return diagResult(true, result.status, 'TMDB responded with HTTP ' + (tmdbStatus || result.status) + extra + '.', { tmdbStatus: tmdbStatus });
        }
        return diagResult(false, tmdbStatus > 0 ? result.status : null, (probe.error || 'TMDB check failed.') + (probe.code ? ' (' + probe.code + ')' : ''), { tmdbStatus: tmdbStatus, code: probe.code });
      }
      return {
        tmdbAuth: row('auth', checks.tmdbAuth),
        tmdbSearch: row('search', checks.tmdbSearch),
        tmdbDetails: row('details', checks.tmdbDetails)
      };
    });
  }

  function runProviderConfigCheck() {
    var providers = P.embedProviders();
    var invalid = P.getInvalidConfigs();
    var allowlist = P.getAllowedHosts();
    var allAllowed = providers.every(function (provider) {
      return provider.hosts.every(function (host) { return allowlist.indexOf(host) !== -1; });
    });
    var configured = providers.every(function (provider) { return Boolean(provider.configured); });
    var ok = providers.length > 0 && invalid.length === 0 && allAllowed && configured;
    return diagResult(ok, 200,
      providers.length + ' provider' + (providers.length === 1 ? '' : 's') + ' configured, ' + invalid.length + ' rejected, ' + allowlist.length + ' allowlisted host' + (allowlist.length === 1 ? '' : 's') + '.',
      { providerIds: providers.map(function (provider) { return provider.id; }), invalid: invalid.length });
  }

  function runProviderAvailabilityCheck() {
    var providers = P.embedProviders();
    return Promise.all(providers.map(function (provider) {
      return checkProviderHealth(provider, { silent: true, force: true }).then(function (record) {
        return { id: provider.id, name: provider.name, status: record.status, httpStatus: record.httpStatus || null, message: record.message || '',
          requestedUrl: record.requestedUrl || '', route: record.route || '', proxyStatus: record.proxyStatus != null ? record.proxyStatus : null,
          upstreamStatus: record.upstreamStatus != null ? record.upstreamStatus : null, mime: record.mime || '', responseTimeMs: record.responseTimeMs != null ? record.responseTimeMs : null,
          cache: record.cache || '', failureReason: record.failureReason || '', classification: record.classification || '', compatibilityLabel: record.compatibilityLabel || '' };
      });
    })).then(function (rows) {
      var working = rows.filter(function (row) { return row.status === 'reachable'; }).length;
      return diagResult(working > 0, null, working + ' of ' + rows.length + ' provider endpoint' + (rows.length === 1 ? '' : 's') + ' reachable through the proxy.', { providers: rows });
    });
  }

  function runDiagnostics() {
    if (state.diagnostics.running) return Promise.resolve(state.diagnostics);
    state.diagnostics = { running: true, checkedAt: 0, results: {} };
    var results = {};
    if (state.route.name === 'diagnostics') paintDiagnosticsView($('viewRoot'));
    function update(key, value) {
      results[key] = value;
      state.diagnostics.results = Object.assign({}, results);
      if (state.route.name === 'diagnostics') paintDiagnosticsView($('viewRoot'));
    }
    return runBackendCheck().then(function (r) { update('backend', r); return runAnixApiCheck(); })
      .then(function (r) { update('anixApi', r); return runProxyCheck(); })
      .then(function (r) { update('proxy', r); return runTmdbDiagnostics(); })
      .then(function (tmdb) {
        if (tmdb && tmdb.error) {
          update('tmdbAuth', tmdb.error); update('tmdbSearch', tmdb.error); update('tmdbDetails', tmdb.error);
        } else {
          update('tmdbAuth', tmdb.tmdbAuth); update('tmdbSearch', tmdb.tmdbSearch); update('tmdbDetails', tmdb.tmdbDetails);
        }
        update('providerConfig', runProviderConfigCheck());
        var pendingRows = P.embedProviders().map(function (provider) {
          return { id: provider.id, name: provider.name, status: 'checking', httpStatus: null, message: '' };
        });
        update('providers', diagResult(null, null, 'Checking provider endpoints through the web proxy…', { providers: pendingRows }));
        return runProviderAvailabilityCheck();
      })
      .then(function (providers) { update('providers', providers); })
      .catch(function (error) { update('providers', diagResult(false, null, (error && error.message) || 'Diagnostics failed.')); })
      .then(function () {
        state.diagnostics.running = false;
        state.diagnostics.checkedAt = Date.now();
        state.diagnostics.results = Object.assign({}, results);
        if (state.route.name === 'diagnostics') paintDiagnosticsView($('viewRoot'));
        return state.diagnostics;
      });
  }

  function diagCard(id, label, result) {
    var stateClass = 'pending';
    var badge = '<span class="badge neutral">Not run</span>';
    if (result) {
      if (result.pending) { badge = '<span class="badge neutral">Checking…</span>'; }
      else if (result.ok === true) { stateClass = 'ok'; badge = '<span class="badge good">Working</span>'; }
      else if (result.ok === false) { stateClass = 'fail'; badge = '<span class="badge bad">Failed</span>'; }
      else { badge = '<span class="badge neutral">Info</span>'; }
    }
    var http = '';
    if (result) {
      if (result.status) http = '<span class="diag-http">HTTP ' + esc(result.status) + '</span>';
      if (result.tmdbStatus > 0) http = '<span class="diag-http">' + (result.status ? 'Anix HTTP ' + esc(result.status) + ' · ' : '') + 'TMDB HTTP ' + esc(result.tmdbStatus) + '</span>';
    }
    var message = result ? esc(result.message || '') : 'Run diagnostics to test this check.';
    var sub = '';
    if (result && Array.isArray(result.providers)) {
      sub = '<div class="diag-sub">' + result.providers.map(function (row) {
        var rowCls = row.status === 'reachable' ? 'good' : row.status === 'unreachable' ? 'bad' : 'neutral';
        var rowLabel = row.status === 'reachable' ? 'Working' : row.status === 'checking' ? 'Checking…' : row.status === 'unreachable' ? 'Unavailable' : 'Not checked';
        var detail = (row.httpStatus ? ' HTTP ' + row.httpStatus : '') + (row.status === 'unreachable' && row.message ? ' · ' + row.message : '');
        if (row.status === 'reachable') detail += ' · availability only; playback direct';
        var meta = '';
        if (row.route) meta = '<div class="diag-sub-meta" style="font-size:10.5px;color:#9db2d0;line-height:1.45;margin:2px 0 4px">' +
          'Requested: ' + esc(row.requestedUrl || '') + ' · Route: ' + esc(row.route) +
          ' · Proxy HTTP ' + esc(row.proxyStatus != null ? row.proxyStatus : '—') +
          ' · Upstream ' + esc(row.upstreamStatus != null ? 'HTTP ' + row.upstreamStatus : 'not captured') +
          ' · MIME ' + esc(row.mime || 'not captured') +
          ' · Time ' + esc(row.responseTimeMs != null ? row.responseTimeMs + ' ms' : 'not measured') +
          ' · Cache ' + esc(row.cache || 'not reported') +
          (row.failureReason ? ' · Failure: ' + esc(row.failureReason) : '') +
          ' · Compatibility: ' + esc(row.compatibilityLabel || row.classification || rowLabel) + '</div>';
        return '<div class="diag-sub-row"><span>' + esc(row.name || row.id || 'Provider') + '</span><span><span class="badge ' + rowCls + '">' + rowLabel + '</span>' + esc(detail) + '</span>' + meta + '</div>';
      }).join('') + '</div>';
    }
    return '<article class="diag-card ' + stateClass + '" data-diag="' + esc(id) + '"><div class="diag-head"><strong>' + esc(label) + '</strong>' + badge + '</div>' +
      (http ? '<div>' + http + '</div>' : '') + '<p>' + message + '</p>' + sub + '</article>';
  }

  function paintDiagnosticsView(root) {
    if (!root) return;
    var diag = state.diagnostics;
    var results = diag.results || {};
    var html = '<div class="view-head"><div><p class="eyebrow">System checks</p><h1>Diagnostics</h1><p>Live checks for the backend, Anix API, TMDB credentials, provider configuration, provider endpoints and the web proxy. Every card shows the real HTTP status or error.</p></div></div>' +
      '<div class="diag-actions"><button class="btn btn-primary btn-sm" type="button" data-action="run-diagnostics"' + (diag.running ? ' disabled' : '') + '>' + (diag.running ? 'Running checks…' : 'Run diagnostics') + '</button>' +
      '<span class="muted">' + (diag.checkedAt ? 'Last run ' + esc(timeAgo(diag.checkedAt)) : 'Not run yet') + '</span></div>' +
      '<div class="status-line"><span><strong>Backend</strong> <code>' + esc(Backend.resolveBackendOrigin()) + '</code></span><span><strong>Anix API</strong> <code>' + esc(Backend.resolveApiBase()) + '</code></span><span><strong>Web proxy</strong> <code>' + esc(Backend.resolveWebProxyBase()) + '</code></span></div>' +
      '<div class="diag-grid">' +
      diagCard('backend', 'Backend availability', results.backend) +
      diagCard('anixApi', 'Anix API availability', results.anixApi) +
      diagCard('tmdbAuth', 'TMDB authentication', results.tmdbAuth) +
      diagCard('tmdbSearch', 'TMDB search', results.tmdbSearch) +
      diagCard('tmdbDetails', 'TMDB details', results.tmdbDetails) +
      diagCard('providerConfig', 'Provider configuration', results.providerConfig) +
      diagCard('providers', 'Provider availability', results.providers) +
      diagCard('proxy', 'Proxy connectivity', results.proxy) +
      '</div>';
    root.innerHTML = html;
  }

  function paintProvidersView(root) {
    var prefs = state.prefs || Store.DEFAULT_PREFS;
    var providers = P.embedProviders();
    var invalid = P.getInvalidConfigs();
    var healthBadge = state.health.configured === true
      ? '<span class="badge good">Connected</span>'
      : state.health.configured === false
        ? '<span class="badge warn">Not configured</span>'
        : state.health.error ? '<span class="badge bad">Offline</span>' : '<span class="badge neutral">Checking…</span>';
    var healthText = state.health.configured === false
      ? 'Add TMDB_API_KEY or TMDB_ACCESS_TOKEN to the server environment, then reload.'
      : state.health.error ? esc(state.health.error) : 'Movie and TV metadata is fetched through the server function. The TMDB key never reaches this page.';

    var html = '<div class="view-head"><div><p class="eyebrow">Sources &amp; data</p><h1>Providers &amp; settings</h1><p>Playback sources, player preferences and on-device data controls. Metadata comes from TMDB; playback uses the allowlisted embed providers.</p></div></div>';

    html += '<div class="status-line"><span class="dot ' + (state.health.configured === true ? '' : state.health.error ? 'bad' : 'warn') + '"></span><span><strong>TMDB metadata</strong> ' + healthBadge + '</span><span>' + healthText + '</span><span style="margin-left:auto"><code>' + esc(Meta.resolveApiBase()) + '</code> <button class="btn btn-ghost tiny" type="button" data-action="retry-health">Re-check</button></span></div>';

    html += '<div class="settings-panel"><h2>Playback providers</h2><p>Enabled embed providers are loaded in priority order. The allowlist in <code>providers-config.js</code> is the only set of hosts the player will ever load.</p>';
    if (invalid.length) {
      html += '<div class="notice" style="margin-bottom:12px"><strong>Some provider entries were rejected:</strong> ' + invalid.map(function (entry) { return esc(entry.reason); }).join('; ') + '</div>';
    }
    html += '<div class="providers-grid">' + providers.map(function (provider, index) {
      var allowedHosts = P.getAllowedHosts();
      var allowed = provider.hosts.every(function (host) { return allowedHosts.indexOf(host) !== -1; });
      var supports = provider.supports || {};
      var health = describeProviderHealth(provider);
      var meta = providerMetaLine(provider);
      var checking = health.status === 'checking';
      return '<article class="provider-card" data-provider-card="' + esc(provider.id) + '"><div class="provider-top"><h3>' + esc(provider.name) + '</h3><span class="badge ' + (index === 0 ? 'good' : 'neutral') + '">' + esc(provider.role || (index === 0 ? 'Primary' : 'Fallback')) + '</span></div>' +
        '<p>' + esc(provider.note || 'Embed playback provider.') + '</p>' +
        '<div class="chips"><span class="badge neutral">' + esc(provider.kind) + '</span><span class="badge neutral">' + (provider.protocol === 'cinesrc' ? 'CineSrc postMessage' : 'Manual episode controls') + '</span><span class="badge ' + (allowed ? 'good' : 'bad') + '">' + (allowed ? 'Allowlisted' : 'Not allowlisted') + '</span>' +
        '<span class="badge ' + (provider.configured ? 'good' : 'bad') + '">' + (provider.configured ? 'Configured' : 'Not configured') + '</span></div>' +
        '<div class="provider-health"><span class="badge ' + health.cls + '">' + esc(health.label) + '</span><span class="provider-health-text">' + esc(health.detail) + '</span>' +
        '<button class="btn btn-ghost tiny" type="button" data-action="check-provider" data-provider="' + esc(provider.id) + '"' + (checking ? ' disabled' : '') + '>' + (checking ? 'Checking…' : 'Check') + '</button></div>' +
        '<div class="provider-route-meta" style="margin-top:6px;font-size:10.5px;line-height:1.5;color:#9db2d0;overflow-wrap:anywhere">' +
        'Route: ' + esc(meta.route) + ' · Proxy HTTP ' + esc(meta.proxyStatus != null ? meta.proxyStatus : '—') + ' · Upstream ' + esc(meta.upstreamStatus != null ? 'HTTP ' + meta.upstreamStatus : 'not captured') + ' · MIME ' + esc(meta.mime || 'not captured') + ' · Time ' + esc(meta.responseTimeMs != null ? meta.responseTimeMs + ' ms' : 'not measured') + ' · Cache ' + esc(meta.cache || 'not reported') + '<br><strong>Compatibility:</strong> ' + esc(meta.compatibilityLabel) + '</div>' +
        '<div class="provider-foot">' + esc(provider.hosts.join(', ')) + ' · priority ' + esc(provider.priority) + ' · ' + (supports.movie ? 'movies' : '') + (supports.movie && supports.tv ? ' + ' : '') + (supports.tv ? 'TV' : '') + '</div></article>';
    }).join('') + '</div>';
    html += '<div class="settings-actions"><button class="btn btn-ghost btn-sm" type="button" data-action="check-providers">Check all provider endpoints</button><a class="btn btn-ghost btn-sm" href="#/diagnostics">Open diagnostics</a></div>';
    html += '<p class="muted" style="margin-top:12px">Global allowlist: ' + P.getAllowedHosts().map(function (host) { return '<code>' + esc(host) + '</code>'; }).join(' ') + '. Extra provider hosts must be added to <code>allowedExtraHosts</code> in configuration. TMDB image files load from <code>image.tmdb.org</code>.</p></div>';

    var providerOptions = providers.map(function (provider) { return { value: provider.id, label: provider.name + (provider.role ? ' · ' + provider.role : '') }; });
    if (!providerOptions.length) providerOptions = [{ value: 'cinesrc', label: 'CineSrc' }];
    html += '<div class="settings-panel"><h2>Player preferences</h2><p>Saved on this device. CineSrc receives the supported options as embed URL query parameters on the next play.</p>' +
      '<div class="settings-grid">' +
      prefSelect('preferredProvider', 'Preferred source', providerOptions) +
      '<div class="pref-field">Automatic fallback<label class="pref-check"><input type="checkbox" data-pref="autoFallback"' + (prefs.autoFallback !== false ? ' checked' : '') + '> Switch source on error or timeout</label><small>When CineSrc fails or times out, Anix tries the next VidSrc mirror.</small></div>' +
      prefSelect('quality', 'Preferred quality', QUALITY_OPTIONS) +
      '<label class="pref-field">Seek step (1–99 seconds)<input type="number" min="1" max="99" step="1" data-pref="seek" value="' + esc(prefs.seek) + '"></label>' +
      '<label class="pref-field">Accent colour<input type="color" data-pref="color" value="' + esc(/^#[0-9a-fA-F]{6}$/.test(String(prefs.color)) ? prefs.color : '#e50914') + '"></label>' +
      '<label class="pref-field">Volume (0–1)<input type="number" min="0" max="1" step="0.05" data-pref="volume" value="' + esc(prefs.volume) + '"></label>' +
      prefSelect('playbackRate', 'Playback speed', RATE_OPTIONS.map(function (rate) { return { value: rate, label: rate + '×' }; })) +
      '<label class="pref-field">Back button<small>Use <code>close</code> or an https:// return URL.</small><input type="text" data-pref="back" value="' + esc(prefs.back || 'close') + '" spellcheck="false"></label>' +
      '<label class="pref-field">CineSrc last server<small>Saved automatically from <code>cinesrc:sourceused</code>.</small><input type="text" data-pref="lastserver" value="' + esc(prefs.lastserver || '') + '" spellcheck="false"></label>' +
      '<label class="pref-field">Febbox token (optional)<small>Stored only in this browser and sent only to CineSrc as <code>febbox</code>.</small><input type="password" data-pref="febbox" value="' + esc(prefs.febbox || '') + '" autocomplete="off" spellcheck="false"></label>' +
      prefCheck('autoplay', 'Autoplay') + prefCheck('muted', 'Start muted') + prefCheck('controls', 'Show player controls') +
      prefCheck('autonext', 'Auto-play next episode') + prefCheck('autoskip', 'Auto-skip intro / recap') + prefCheck('prioritize', 'Prioritize last used server') +
      prefCheck('continueprompt', 'Show Continue / Restart prompt when resuming') + prefCheck('subtitles', 'Prefer subtitles when available') +
      '</div></div>';

    var status = state.migration;
    html += '<div class="settings-panel"><h2>Data, migration &amp; rollback</h2><p>' + esc(migrationSummaryText()) + '</p>' +
      '<div class="settings-actions">' +
      (status && status.status === 'done' ? '<button class="btn btn-ghost btn-sm" type="button" data-action="rollback-migration">↶ Roll back legacy migration</button>' : '') +
      '<button class="btn btn-ghost btn-sm" type="button" data-action="migrate-legacy">Scan for legacy data</button>' +
      '<button class="btn btn-ghost btn-sm" type="button" data-action="export-backup">⬇ Export backup</button>' +
      '<button class="btn btn-ghost btn-sm" type="button" data-action="import-backup">⬆ Import backup</button>' +
      '<input type="file" id="importBackupInput" accept="application/json,.json" class="hidden">' +
      '<button class="btn btn-ghost btn-sm" type="button" data-action="clear-history">Clear history</button>' +
      '</div><p class="muted" style="margin-top:12px">Watch history, Continue Watching, watchlist, favourites and player preferences are stored in IndexedDB (<code>' + esc(Store.DB_NAME) + '</code>). Legacy <code>anix.v1.*</code> localStorage keys are never deleted by migration. Rollback removes only migrated copies and restores the original values from the backup.</p></div>';

    root.innerHTML = html;
  }

  /* ---------------- list actions + settings + backups ---------------- */

  function syncToggleButtons() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-action="toggle-watchlist"][data-key]'), function (btn) {
      var inList = state.watchlist.some(function (w) { return w.key === btn.dataset.key; });
      btn.textContent = inList ? '✓ In watchlist' : '+ Watchlist';
      btn.classList.toggle('active', inList);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-action="toggle-favourite"][data-key]'), function (btn) {
      var inList = state.favourites.some(function (f) { return f.key === btn.dataset.key; });
      btn.textContent = inList ? '♥ Favourite' : '♡ Favourite';
      btn.classList.toggle('active', inList);
    });
  }

  function toggleUserList(listName, key) {
    var item = findItemByKey(key);
    if (!item) { toast('Could not find this title.'); return Promise.resolve(); }
    return Store.toggleList(listName, item).then(function (result) {
      return refreshUserData().then(function () {
        var label = listName === 'watchlist' ? 'watchlist' : 'favourites';
        toast(result.added ? 'Added to ' + label : 'Removed from ' + label);
        syncToggleButtons();
        if ((listName === 'watchlist' && state.route.name === 'watchlist') || (listName === 'favourites' && state.route.name === 'favourites')) renderRoute();
      });
    }).catch(function (error) { toast(error.message || 'Could not update your list.'); });
  }

  function removeSaved(listName, key) {
    return Store.removeFromList(listName, key).then(function () {
      return refreshUserData().then(function () {
        toast(listName === 'watchlist' ? 'Removed from watchlist' : 'Removed from favourites');
        syncToggleButtons();
        if ((listName === 'watchlist' && state.route.name === 'watchlist') || (listName === 'favourites' && state.route.name === 'favourites')) renderRoute();
      });
    }).catch(function (error) { toast(error.message || 'Could not remove this item.'); });
  }

  function removeProgressEntry(key) {
    return Store.removeProgress(key).then(function () {
      return refreshUserData().then(function () {
        toast('Removed from Continue Watching');
        if (['continue', 'detail', 'legacy', 'home'].indexOf(state.route.name) !== -1) renderRoute();
      });
    }).catch(function (error) { toast(error.message || 'Could not remove progress.'); });
  }

  function removeHistoryEntry(key) {
    return Store.removeHistory(key).then(function () {
      return refreshUserData().then(function () {
        toast('Removed from history');
        if (state.route.name === 'history' || state.route.name === 'providers') renderRoute();
      });
    }).catch(function (error) { toast(error.message || 'Could not remove history entry.'); });
  }

  function setRatingFor(key, score) {
    var item = findItemByKey(key);
    if (!item) item = (state.ratings || []).find(function (row) { return row && row.key === key; }) || null;
    if (!item) { toast('Could not find this title.'); return Promise.resolve(); }
    if (item.legacy) { toast('Legacy items cannot be rated.'); return Promise.resolve(); }
    return Store.setRating(item, Number(score)).then(function (record) {
      return refreshUserData().then(function () {
        toast('Your rating: ' + record.score + '/10');
        if (state.route.name === 'detail' || state.route.name === 'ratings') renderRoute();
        else syncToggleButtons();
      });
    }).catch(function (error) { toast((error && error.message) || 'Could not save your rating.'); });
  }

  function removeRatingEntry(key) {
    return Store.removeRating(key).then(function () {
      return refreshUserData().then(function () {
        toast('Rating removed');
        if (state.route.name === 'detail' || state.route.name === 'ratings') renderRoute();
      });
    }).catch(function (error) { toast((error && error.message) || 'Could not remove your rating.'); });
  }

  function clearSearchHistoryNow() {
    return Store.clearSearchHistory().then(function () {
      state.searchHistory = [];
      hideSearchSuggestions();
      toast('Search history cleared');
      if (state.route.name === 'search') renderRoute();
    }).catch(function (error) { toast((error && error.message) || 'Could not clear search history.'); });
  }

  function clearHistory() {
    return Store.clearHistory().then(function () {
      return refreshUserData().then(function () {
        toast('History cleared');
        if (state.route.name === 'history' || state.route.name === 'providers') renderRoute();
      });
    }).catch(function (error) { toast(error.message || 'Could not clear history.'); });
  }

  function sanitizePrefValue(key, value) {
    if (key === 'seek') {
      var seek = Math.round(Number(value));
      if (!Number.isFinite(seek)) seek = 10;
      return Math.min(99, Math.max(1, seek));
    }
    if (key === 'volume') {
      var volume = Number(value);
      if (!Number.isFinite(volume)) volume = 0.8;
      return Math.min(1, Math.max(0, Math.round(volume * 100) / 100));
    }
    if (key === 'playbackRate') {
      var rate = Number(value);
      if (!Number.isFinite(rate)) rate = 1;
      return Math.min(2, Math.max(0.25, rate));
    }
    if (key === 'color') {
      var color = String(value || '');
      return /^#[0-9a-fA-F]{6}$/.test(color) ? color.toLowerCase() : '#e50914';
    }
    if (key === 'quality') return QUALITY_OPTIONS.indexOf(String(value)) !== -1 ? String(value) : '1080';
    if (key === 'back') {
      var raw = String(value || 'close').trim();
      if (!raw || raw === 'close') return 'close';
      try {
        var parsed = new URL(raw);
        if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) return parsed.href;
      } catch (e) {}
      return 'close';
    }
    if (key === 'lastserver') return String(value || '').trim().slice(0, 80);
    if (key === 'febbox') return String(value || '').trim().slice(0, 512);
    if (key === 'preferredProvider') {
      var id = String(value || '');
      return P.get(id) ? id : 'cinesrc';
    }
    if (['autoFallback', 'autoplay', 'muted', 'controls', 'autonext', 'autoskip', 'prioritize', 'continueprompt', 'subtitles'].indexOf(key) !== -1) return Boolean(value);
    return value;
  }

  function savePrefFromInput(el) {
    var key = el.dataset.pref;
    if (!key || !Object.prototype.hasOwnProperty.call(Store.DEFAULT_PREFS, key)) return;
    var value;
    if (el.type === 'checkbox') value = el.checked;
    else if (el.type === 'number' || el.type === 'range') value = Number(el.value);
    else value = el.value;
    value = sanitizePrefValue(key, value);
    Store.setPrefs({ [key]: value }).then(function (prefs) {
      state.prefs = prefs;
      if (el.value !== String(value) && el.type !== 'checkbox') el.value = value;
      toast('Player setting saved');
    }).catch(function (error) { toast('Could not save setting: ' + (error.message || error)); });
  }

  function migrateNow() {
    return Store.migrateLegacy().then(function (result) {
      return refreshUserData().then(function () {
        if (result && result.status === 'done' && !result.alreadyMigrated) {
          var c = result.counts || {};
          toast('Legacy data migrated: ' + (c.watchlist || 0) + ' watchlist, ' + (c.progress || 0) + ' progress, ' + (c.history || 0) + ' history', 3600);
        } else if (result && result.status === 'none') {
          toast('No legacy Anix v1 data found.');
        } else if (result && result.alreadyMigrated) {
          toast('Legacy data is already migrated.');
        } else {
          toast('Nothing to migrate.');
        }
        if (state.route.name === 'providers') paintProvidersView($('viewRoot'));
        else if (state.route.name === 'home') renderRoute();
      });
    }).catch(function (error) { toast('Migration failed: ' + (error.message || error)); });
  }

  function rollbackMigration() {
    if (!window.confirm('Roll back the legacy Anix migration? Migrated copies will be removed and your original legacy data restored. New v2 items you added after migrating are kept.')) return Promise.resolve();
    return Store.rollbackLegacyMigration().then(function (result) {
      if (!result.ok) { toast(result.error || 'Rollback failed.'); return; }
      return refreshUserData().then(function () {
        toast('Legacy migration rolled back. Original data restored.');
        if (state.route.name === 'providers') paintProvidersView($('viewRoot')); else renderRoute();
      });
    }).catch(function (error) { toast('Rollback failed: ' + (error.message || error)); });
  }

  function exportBackup() {
    return Store.exportBackup().then(function (data) {
      var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'anix-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      toast('Backup exported');
    }).catch(function (error) { toast('Export failed: ' + (error.message || error)); });
  }

  function handleImportFile(file) {
    if (!file) return Promise.resolve();
    return file.text().then(function (text) {
      var data;
      try { data = JSON.parse(text); } catch (e) { throw new Error('The file is not valid JSON.'); }
      if (!window.confirm('Import this backup? It will replace your watchlist, favourites, progress, history and player preferences in this browser.')) return null;
      return Store.importBackup(data);
    }).then(function (result) {
      if (!result) return;
      return refreshUserData().then(function () {
        var c = result.counts;
        toast('Backup imported: ' + c.watchlist + ' watchlist, ' + c.favourites + ' favourites, ' + c.progress + ' progress, ' + c.history + ' history', 4000);
        if (state.route.name === 'providers') paintProvidersView($('viewRoot')); else renderRoute();
      });
    }).catch(function (error) { toast('Import failed: ' + (error.message || error)); });
  }

  function goBack() {
    if (state.prevHash && window.history.length > 1) window.history.back();
    else window.location.hash = '#/home';
  }

  /* ---------------- episode drawer ---------------- */

  function episodeRowFor(tvId, season, episode) {
    var row = state.progress.find(function (p) {
      return p && p.mediaType === 'tv' && Number(p.tmdbId) === Number(tvId) && Number(p.season) === Number(season) && Number(p.episode) === Number(episode);
    });
    return row || null;
  }

  function drawerListHtml(ap) {
    if (!ap) return '';
    if (state.episodes.seasonLoading || state.episodes.seasonsLoading) {
      return '<div class="drawer-empty"><div class="spinner" style="margin:0 auto 8px"></div>Loading episodes…</div>';
    }
    if (state.episodes.seasonError) {
      return '<div class="drawer-empty">Episodes could not load: ' + esc(state.episodes.seasonError) +
        '<div style="margin-top:8px"><button class="btn btn-ghost btn-sm" type="button" data-action="drawer-retry-season">Try again</button></div></div>';
    }
    var data = state.episodes.seasonData;
    if (!data || !Array.isArray(data.episodes) || !data.episodes.length) {
      return '<div class="drawer-empty">TMDB lists no episodes for this season.</div>';
    }
    var tvId = Number(state.episodes.tvId);
    var query = String(state.episodes.query || '').trim().toLowerCase();
    var filter = String(state.episodes.filter || 'all');
    var filtered = data.episodes.filter(function (ep) {
      if (query && String(ep.name || '').toLowerCase().indexOf(query) === -1 && String(ep.episode) !== query) return false;
      if (filter === 'all') return true;
      var saved = episodeRowFor(tvId, ep.season, ep.episode);
      var completed = Boolean(saved && saved.completed);
      var inProgress = Boolean(saved && !saved.completed && Number(saved.currentTime) > 5);
      if (filter === 'completed') return completed;
      if (filter === 'inprogress') return inProgress;
      if (filter === 'unwatched') return !completed && !inProgress;
      return true;
    });
    if (!filtered.length) return '<div class="drawer-empty">No episodes match this search or filter.</div>';
    var limit = Math.max(EPISODE_PAGE_SIZE, Number(state.episodes.limit) || EPISODE_PAGE_SIZE);
    var shown = filtered.slice(0, limit);
    var html = shown.map(function (ep) {
      var saved = episodeRowFor(tvId, ep.season, ep.episode);
      var completed = Boolean(saved && saved.completed);
      var resumable = Boolean(saved && !saved.completed && Number(saved.currentTime) > 5);
      var pct = completed ? 100 : resumable ? progressPct(saved.currentTime, saved.duration) : 0;
      var isPlaying = Number(ap.media.tmdbId) === tvId && Number(ap.media.season) === Number(ep.season) && Number(ap.media.episode) === Number(ep.episode);
      var fallback = artFallback(ep.name, 'movie');
      var meta = [];
      if (ep.runtime) meta.push(fmtRuntime(ep.runtime));
      if (ep.airDate) meta.push(String(ep.airDate).slice(0, 4));
      var epRating = fmtRating(ep.rating);
      if (epRating) meta.push('★ ' + epRating);
      if (resumable) meta.push(pct + '% watched');
      if (completed) meta.push('Completed');
      var tag = (isPlaying ? '<span class="drawer-tag">Now playing</span>' : '') + (completed ? '<span class="drawer-tag done">Watched</span>' : '');
      return '<button type="button" class="drawer-episode' + (isPlaying ? ' playing' : '') + '" data-action="drawer-play-episode" data-season="' + esc(ep.season) + '" data-episode="' + esc(ep.episode) + '" data-name="' + esc(ep.name) + '" aria-current="' + (isPlaying ? 'true' : 'false') + '" aria-label="' + (isPlaying ? 'Currently playing: ' : 'Play ') + 'S' + esc(ep.season) + ' E' + esc(ep.episode) + ' ' + esc(ep.name) + '">' +
        '<span class="drawer-thumb"><img src="' + esc(ep.still || fallback) + '" data-fallback="' + esc(fallback) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></span>' +
        '<span class="drawer-info"><span class="drawer-ep-num">S' + esc(ep.season) + ' E' + esc(ep.episode) + tag + '</span>' +
        '<span class="drawer-ep-name">' + esc(ep.name) + '</span>' +
        (ep.overview ? '<span class="drawer-ep-desc">' + esc(truncate(ep.overview, 160)) + '</span>' : '') +
        (meta.length ? '<span class="drawer-ep-meta">' + esc(meta.join(' · ')) + '</span>' : '') +
        (pct > 0 ? '<span class="drawer-progress"><span style="width:' + pct + '%"></span></span>' : '') +
        '</span></button>';
    }).join('');
    if (filtered.length > shown.length) {
      html += '<div class="drawer-foot"><button class="btn btn-ghost btn-sm" type="button" data-action="episode-show-more">Show more episodes (' + (filtered.length - shown.length) + ' left)</button></div>';
    }
    return html;
  }

  function renderEpisodeDrawer() {
    var drawer = $('episodeDrawer');
    var btn = $('playerEpisodesBtn');
    if (!drawer) return;
    var ap = state.activePlayer;
    var isTv = Boolean(ap && ap.media.type === 'tv');
    if (btn) {
      btn.classList.toggle('hidden', !isTv);
      btn.setAttribute('aria-pressed', state.episodes.open && isTv ? 'true' : 'false');
    }
    if (!isTv || !state.episodes.open) {
      drawer.classList.add('hidden');
      return;
    }
    drawer.classList.remove('hidden');
    var playingLabel = 'S' + ap.media.season + ' E' + ap.media.episode + (ap.episodeTitle ? ' · ' + ap.episodeTitle : '');
    var seasons = state.episodes.seasons || [];
    var seasonsHtml = seasons.length
      ? seasons.map(function (season) {
        var number = Number(season.seasonNumber);
        var label = (season.name || (number === 0 ? 'Specials' : 'Season ' + number)) + ' · ' + (Number(season.episodeCount) || 0) + ' episode' + ((Number(season.episodeCount) || 0) === 1 ? '' : 's');
        return '<option value="' + esc(number) + '"' + (number === Number(state.episodes.seasonNumber) ? ' selected' : '') + '>' + esc(label) + '</option>';
      }).join('')
      : '<option value="">' + (state.episodes.seasonsLoading ? 'Loading seasons…' : 'No seasons listed') + '</option>';
    var data = state.episodes.seasonData;
    var quickOptions;
    if (data && Array.isArray(data.episodes) && data.episodes.length) {
      quickOptions = data.episodes.map(function (ep) {
        var selected = Number(ap.media.season) === Number(ep.season) && Number(ap.media.episode) === Number(ep.episode);
        return '<option value="' + esc(ep.season + ':' + ep.episode) + '"' + (selected ? ' selected' : '') + '>S' + esc(ep.season) + ' E' + esc(ep.episode) + ' · ' + esc(truncate(ep.name, 30)) + '</option>';
      }).join('');
    } else {
      quickOptions = '<option value="">No episodes loaded</option>';
    }
    var filterOptions = [
      ['all', 'All episodes'], ['unwatched', 'Unwatched'], ['inprogress', 'In progress'], ['completed', 'Completed']
    ].map(function (pair) {
      return '<option value="' + pair[0] + '"' + (String(state.episodes.filter) === pair[0] ? ' selected' : '') + '>' + pair[1] + '</option>';
    }).join('');
    drawer.innerHTML =
      '<div class="drawer-head"><div><strong>Episodes</strong><small>' + esc(ap.media.title || '') + ' · ' + esc(playingLabel) + '</small></div>' +
      '<button class="icon-btn" type="button" id="drawerClose" aria-label="Close episode list" data-action="drawer-close">✕</button></div>' +
      '<div class="drawer-controls">' +
      '<select id="episodeSeasonSelect" aria-label="Select season"' + (seasons.length ? '' : ' disabled') + '>' + seasonsHtml + '</select>' +
      '<select id="episodeQuickSelect" aria-label="Select episode"' + (data && data.episodes && data.episodes.length ? '' : ' disabled') + '>' + quickOptions + '</select>' +
      '<input id="episodeSearch" class="drawer-search" type="search" placeholder="Search episodes…" aria-label="Search episodes" value="' + esc(state.episodes.query || '') + '" autocomplete="off" spellcheck="false">' +
      '<select id="episodeFilter" aria-label="Filter episodes">' + filterOptions + '</select>' +
      '</div>' +
      '<div class="drawer-list" id="episodeDrawerList">' + drawerListHtml(ap) + '</div>';
  }

  function updateDrawerList() {
    var list = $('episodeDrawerList');
    var ap = state.activePlayer;
    if (!list || !ap) return;
    list.innerHTML = drawerListHtml(ap);
  }

  function ensureDrawerSeasons(ap) {
    var tvId = Number(ap.media.tmdbId);
    if (state.episodes.tvId !== tvId) {
      state.episodes.tvId = tvId;
      state.episodes.seasons = (ap.item && Array.isArray(ap.item.seasons) && ap.item.seasons.length) ? ap.item.seasons.slice() : [];
      state.episodes.seasonData = null;
      state.episodes.seasonNumber = null;
      state.episodes.seasonError = '';
      state.episodes.query = '';
      state.episodes.filter = 'all';
      state.episodes.limit = EPISODE_PAGE_SIZE;
    }
    if (state.episodes.seasons.length) return Promise.resolve(state.episodes.seasons);
    if (state.episodes.seasonsLoading) return state.episodes.seasonsLoading;
    state.episodes.seasonsLoading = true;
    renderEpisodeDrawer();
    var detailPromise = (state.detail.data && state.detail.data.mediaType === 'tv' && Number(state.detail.data.tmdbId) === tvId)
      ? Promise.resolve(state.detail.data)
      : Meta.getDetails('tv', tvId);
    state.episodes.seasonsLoading = detailPromise.then(function (data) {
      if (state.episodes.tvId !== tvId) return [];
      var seasons = Array.isArray(data.seasons) ? data.seasons.slice() : [];
      state.episodes.seasons = seasons;
      if (ap.item && typeof ap.item === 'object' && !Array.isArray(ap.item.seasons)) ap.item.seasons = seasons;
      return seasons;
    }).catch(function () {
      if (state.episodes.tvId === tvId) state.episodes.seasons = [];
      return [];
    }).then(function (list) {
      state.episodes.seasonsLoading = false;
      return list;
    });
    return state.episodes.seasonsLoading;
  }

  function loadDrawerSeason(seasonNumber, options) {
    var opts = options || {};
    var ap = state.activePlayer;
    if (!ap || ap.media.type !== 'tv') return Promise.resolve(null);
    var tvId = Number(ap.media.tmdbId);
    var number = Number(seasonNumber);
    if (!Number.isInteger(number) || number < 0) return Promise.resolve(null);
    if (opts.resetLimit !== false) state.episodes.limit = EPISODE_PAGE_SIZE;
    if (state.episodes.seasonData && Number(state.episodes.seasonData.seasonNumber) === number) {
      state.episodes.seasonNumber = number;
      state.episodes.seasonError = '';
      state.episodes.seasonLoading = false;
      renderEpisodeDrawer();
      return Promise.resolve(state.episodes.seasonData);
    }
    var token = ++state.episodes.seasonToken;
    state.episodes.seasonNumber = number;
    state.episodes.seasonLoading = true;
    state.episodes.seasonError = '';
    state.episodes.seasonData = null;
    renderEpisodeDrawer();
    return Meta.getSeason(tvId, number).then(function (data) {
      if (token !== state.episodes.seasonToken || state.episodes.tvId !== tvId) return null;
      state.episodes.seasonLoading = false;
      state.episodes.seasonData = data;
      state.episodes.seasonError = '';
      renderEpisodeDrawer();
      return data;
    }).catch(function (error) {
      if (token !== state.episodes.seasonToken) return null;
      state.episodes.seasonLoading = false;
      state.episodes.seasonData = null;
      state.episodes.seasonError = (error && error.message) || 'Could not load episodes.';
      renderEpisodeDrawer();
      return null;
    });
  }

  function setEpisodeDrawerOpen(open) {
    var ap = state.activePlayer;
    if (!ap || ap.media.type !== 'tv') {
      state.episodes.open = false;
      renderEpisodeDrawer();
      return;
    }
    state.episodes.open = Boolean(open);
    if (!state.episodes.open) {
      renderEpisodeDrawer();
      return;
    }
    var playingSeason = Number(ap.media.season);
    renderEpisodeDrawer();
    ensureDrawerSeasons(ap).then(function (seasons) {
      if (!state.episodes.open) return null;
      var list = seasons || [];
      if (list.length && !list.some(function (season) { return Number(season.seasonNumber) === playingSeason; })) return null;
      return loadDrawerSeason(playingSeason, { resetLimit: true });
    });
  }

  function toggleEpisodeDrawer() {
    setEpisodeDrawerOpen(!state.episodes.open);
  }

  // Keep the drawer button and (when open) the episode highlight in step with
  // the active player: initial play, manual episode switch and CineSrc internal
  // next episode all call this.
  function syncDrawerToPlayingEpisode() {
    var ap = state.activePlayer;
    if (!ap) {
      state.episodes.open = false;
      renderEpisodeDrawer();
      return;
    }
    var isTv = ap.media.type === 'tv';
    if (!isTv) {
      state.episodes.open = false;
      renderEpisodeDrawer();
      return;
    }
    var tvId = Number(ap.media.tmdbId);
    if (state.episodes.tvId !== tvId) {
      state.episodes.tvId = tvId;
      state.episodes.seasons = (ap.item && Array.isArray(ap.item.seasons)) ? ap.item.seasons.slice() : [];
      state.episodes.seasonNumber = null;
      state.episodes.seasonData = null;
      state.episodes.seasonError = '';
      state.episodes.seasonLoading = false;
      state.episodes.seasonsLoading = false;
      state.episodes.query = '';
      state.episodes.filter = 'all';
      state.episodes.limit = EPISODE_PAGE_SIZE;
      state.episodes.seasonToken += 1;
      state.episodes.lastPlayingKey = '';
    }
    var playingKey = tvId + ':s' + ap.media.season + ':e' + ap.media.episode;
    var changed = state.episodes.lastPlayingKey !== playingKey;
    state.episodes.lastPlayingKey = playingKey;
    if (state.episodes.open && (changed || state.episodes.seasonNumber == null)) {
      var playingSeason = Number(ap.media.season);
      ensureDrawerSeasons(ap).then(function (seasons) {
        if (!state.episodes.open) return null;
        var list = seasons || [];
        if (list.length && !list.some(function (season) { return Number(season.seasonNumber) === playingSeason; })) return null;
        return loadDrawerSeason(playingSeason, { resetLimit: changed });
      });
      return;
    }
    renderEpisodeDrawer();
  }

  function playEpisodeFromDrawer(season, episode, name) {
    var ap = state.activePlayer;
    if (!ap || ap.media.type !== 'tv') return Promise.resolve();
    var s = Number(season);
    var e = Number(episode);
    if (!Number.isInteger(s) || !Number.isInteger(e)) return Promise.resolve();
    var closeOnMobile = function () {
      if (window.matchMedia && window.matchMedia('(max-width: 700px)').matches) setEpisodeDrawerOpen(false);
    };
    if (Number(ap.media.season) === s && Number(ap.media.episode) === e) {
      closeOnMobile();
      return Promise.resolve();
    }
    var title = name || '';
    if (state.episodes.seasonData && Number(state.episodes.seasonData.seasonNumber) === s && Array.isArray(state.episodes.seasonData.episodes)) {
      var found = state.episodes.seasonData.episodes.find(function (row) { return Number(row.episode) === e; });
      if (found) title = found.name || title;
    }
    return switchToEpisode({ season: s, episode: e, name: title }).then(closeOnMobile);
  }

  /* ---------------- playback orchestration ---------------- */

  function trackPendingSave(promise) {
    if (!promise || typeof promise.then !== 'function') return;
    state.pendingSaves.push(promise);
    var cleanup = function () {
      var index = state.pendingSaves.indexOf(promise);
      if (index >= 0) state.pendingSaves.splice(index, 1);
    };
    promise.then(cleanup, cleanup);
  }

  function updatePlayerBar() {
    var titleEl = $('playerTitle'), subEl = $('playerSub');
    if (!titleEl || !subEl) return;
    var ap = state.activePlayer;
    if (!ap) {
      titleEl.textContent = 'Now playing';
      subEl.textContent = '';
      return;
    }
    titleEl.textContent = ap.media.title || 'Now playing';
    if (ap.media.type === 'tv') {
      subEl.textContent = 'S' + ap.media.season + ' E' + ap.media.episode + (ap.episodeTitle ? ' · ' + ap.episodeTitle : '');
    } else {
      subEl.textContent = [ap.media.year, 'Movie'].filter(Boolean).join(' · ');
    }
  }

  function recordActiveHistory() {
    var ap = state.activePlayer;
    if (!ap) return;
    var m = ap.media;
    var isTv = m.type === 'tv';
    var episode = isTv ? { season: m.season, episode: m.episode, name: ap.episodeTitle || '' } : undefined;
    var subtitle = isTv ? 'S' + m.season + ' E' + m.episode + (ap.episodeTitle ? ' · ' + ap.episodeTitle : '') : (m.year ? m.year + ' · Movie' : 'Movie');
    var record = {
      key: m.type + ':' + m.tmdbId,
      mediaType: m.type,
      tmdbId: m.tmdbId,
      title: m.title,
      poster: m.poster,
      backdrop: m.backdrop,
      year: m.year,
      rating: Number(ap.item && ap.item.rating) || 0,
      episode: episode,
      subtitle: subtitle,
      watchedAt: Date.now()
    };
    state.history = [Object.assign({}, record), ...state.history.filter(function (h) { return h.key !== record.key; })].slice(0, Store.MAX_HISTORY);
    trackPendingSave(Store.addHistory(record).catch(function () {}));
  }

  function handlePlayerProgress(data) {
    var ap = state.activePlayer;
    if (!ap || !data) return;
    var media = data.media || ap.media;
    var type = media.type || ap.media.type;
    var tmdbId = Number(media.tmdbId != null ? media.tmdbId : ap.media.tmdbId);
    var season = type === 'tv' ? Number(media.season) : null;
    var episode = type === 'tv' ? Number(media.episode) : null;
    if (!Number.isInteger(tmdbId) || tmdbId <= 0) return;
    if (type === 'tv' && (!Number.isInteger(season) || !Number.isInteger(episode))) return;
    var key = type === 'tv' ? 'tv:' + tmdbId + ':s' + season + ':e' + episode : 'movie:' + tmdbId;
    var currentTime = Number(data.currentTime);
    if (!Number.isFinite(currentTime) || currentTime < 0) return;
    var duration = Number(data.duration);
    if (!Number.isFinite(duration) || duration < 0) duration = 0;
    var ended = Boolean(data.ended);
    var sameEpisode = ap.media.type === type && Number(ap.media.tmdbId) === tmdbId && ap.media.season === season && ap.media.episode === episode;
    var episodeTitle = sameEpisode ? (ap.episodeTitle || '') : (media.episodeTitle || '');
    var existingIndex = state.progress.findIndex(function (p) { return p.key === key; });
    var existing = existingIndex >= 0 ? state.progress[existingIndex] : null;
    if (!existing && !ended && currentTime < 2) return;
    var record = {
      key: key,
      mediaType: type,
      tmdbId: tmdbId,
      season: season,
      episode: episode,
      title: media.title || ap.media.title,
      poster: media.poster || ap.media.poster,
      backdrop: media.backdrop || ap.media.backdrop,
      year: media.year || ap.media.year,
      episodeTitle: episodeTitle,
      currentTime: currentTime,
      duration: duration || (existing && existing.duration) || 0,
      completed: ended,
      ended: ended,
      updatedAt: Date.now()
    };
    var local = Object.assign({}, existing || {}, record);
    local.completed = ended || (local.duration > 0 && currentTime >= local.duration - 5 && currentTime / local.duration >= 0.9);
    if (existingIndex >= 0) state.progress[existingIndex] = local; else state.progress.push(local);
    updateNavCounts();
    trackPendingSave(Store.saveProgress(record).catch(function () {}));
  }

  function handleNextEpisode(payload) {
    var ap = state.activePlayer;
    if (!ap || ap.media.type !== 'tv') return;
    // CineSrc already changed episode inside its iframe (internalNavigation).
    // Never remount the iframe here: only update app state, history and labels.
    ap.media.season = Number(payload.season);
    ap.media.episode = Number(payload.episode);
    ap.episodeTitle = '';
    var name = '';
    if (state.detail.data && state.detail.data.mediaType === 'tv' && Number(state.detail.data.tmdbId) === Number(ap.media.tmdbId) && state.detail.seasonData && state.detail.seasonData.seasonNumber === payload.season) {
      var found = (state.detail.seasonData.episodes || []).find(function (ep) { return ep.episode === payload.episode; });
      if (found) name = found.name;
    }
    ap.episodeTitle = name;
    player.setEpisodeInfo({ season: payload.season, episode: payload.episode, name: name });
    updatePlayerBar();
    recordActiveHistory();
    syncDrawerToPlayingEpisode();
    toast('Now playing S' + payload.season + ' E' + payload.episode + (name ? ' · ' + name : ''), 3200);
  }

  function switchToEpisode(ep) {
    var ap = state.activePlayer;
    if (!ap) return Promise.resolve();
    var tmdbId = Number(ap.media.tmdbId);
    var key = 'tv:' + tmdbId + ':s' + ep.season + ':e' + ep.episode;
    // Flush the current episode first, then restore the saved position of the
    // episode being switched to (when it has an unfinished resume point).
    return Store.getProgress(key).catch(function () { return null; }).then(function (saved) {
      if (!state.activePlayer) return;
      var resumeTime = saved && !saved.completed && Number(saved.currentTime) > 5 ? Number(saved.currentTime) : 0;
      var media = {
        type: 'tv', tmdbId: tmdbId, season: ep.season, episode: ep.episode,
        title: ap.media.title, poster: ap.media.poster, backdrop: ap.media.backdrop, year: ap.media.year, episodeTitle: ep.name || ''
      };
      ap.media = media;
      ap.episodeTitle = ep.name || '';
      player.loadMedia(media, { resumeTime: resumeTime });
      player.setEpisodeInfo({ season: ep.season, episode: ep.episode, name: ep.name || '' });
      updatePlayerBar();
      recordActiveHistory();
      syncDrawerToPlayingEpisode();
    });
  }

  function stepEpisode(delta) {
    var ap = state.activePlayer;
    if (!ap || ap.media.type !== 'tv') return Promise.resolve();
    var tvId = ap.media.tmdbId, seasonNumber = ap.media.season, episodeNumber = ap.media.episode;
    return Meta.getSeason(tvId, seasonNumber).then(function (seasonData) {
      var episodes = seasonData.episodes || [];
      var index = episodes.findIndex(function (ep) { return ep.episode === episodeNumber; });
      var target = index >= 0 ? episodes[index + delta] : null;
      if (target) { switchToEpisode(target); return; }
      var seasons = ((ap.item && ap.item.seasons) || (state.detail.data && state.detail.data.seasons) || state.episodes.seasons || []).filter(function (s) { return s.episodeCount > 0; }).slice().sort(function (a, b) { return a.seasonNumber - b.seasonNumber; });
      var sIndex = seasons.findIndex(function (s) { return s.seasonNumber === seasonNumber; });
      if (delta > 0) {
        var nextSeason = seasons[sIndex + 1];
        if (!nextSeason) { toast('No next episode.'); return; }
        return Meta.getSeason(tvId, nextSeason.seasonNumber).then(function (nextData) {
          if (!nextData.episodes || !nextData.episodes.length) { toast('No next episode.'); return; }
          switchToEpisode(nextData.episodes[0]);
        });
      }
      var prevSeason = seasons[sIndex - 1];
      if (!prevSeason) { toast('No previous episode.'); return; }
      return Meta.getSeason(tvId, prevSeason.seasonNumber).then(function (prevData) {
        var list = prevData.episodes || [];
        if (!list.length) { toast('No previous episode.'); return; }
        switchToEpisode(list[list.length - 1]);
      });
    }).catch(function (error) { toast('Could not load episodes: ' + (error.message || error)); });
  }

  function startPlayback(item, options) {
    var opts = options || {};
    if (!item) return Promise.resolve();
    var type = item.mediaType || item.type;
    var tmdbId = Number(item.tmdbId != null ? item.tmdbId : item.id);
    if ((type !== 'movie' && type !== 'tv') || !Number.isInteger(tmdbId) || tmdbId <= 0) {
      toast(item.legacy ? 'Legacy items have no TMDB ID and cannot use the new playback sources.' : 'This title has no TMDB ID.');
      return Promise.resolve();
    }
    var providers = P.providersFor(type);
    if (!providers.length) { toast('No playback providers are enabled.'); return Promise.resolve(); }
    var blocked = blockedProviderIds();
    var healthyProviders = providers.filter(function (provider) { return blocked.indexOf(provider.id) === -1; });
    if (!healthyProviders.length) {
      toast('All playback providers failed their last availability check. Run diagnostics or re-check providers in settings.', 4200);
      return Promise.resolve();
    }
    var loadSaved = Promise.resolve(null);
    var key = '';
    var season = null, episode = null, episodeTitle = opts.episodeTitle || '', resumeTime = 0;
    if (type === 'tv') {
      if (opts.season != null && opts.episode != null) {
        season = Number(opts.season);
        episode = Number(opts.episode);
        key = 'tv:' + tmdbId + ':s' + season + ':e' + episode;
        loadSaved = Store.getProgress(key).catch(function () { return null; });
      }
    } else if (opts.resumeTime == null && !opts.restart) {
      key = 'movie:' + tmdbId;
      loadSaved = Store.getProgress(key).catch(function () { return null; });
    }
    return loadSaved.then(function (saved) {
      if (type === 'tv') {
        var latest = latestShowProgress(tmdbId);
        if (opts.season != null && opts.episode != null) {
          if (opts.restart) resumeTime = 0;
          else if (opts.resumeTime != null) resumeTime = Number(opts.resumeTime) || 0;
          else if (saved && !saved.completed && Number(saved.currentTime) > 5) {
            resumeTime = Number(saved.currentTime) || 0;
            episodeTitle = episodeTitle || saved.episodeTitle || '';
          }
        } else if (latest) {
          season = Number(latest.season);
          episode = Number(latest.episode);
          episodeTitle = episodeTitle || latest.episodeTitle || '';
          resumeTime = opts.restart ? 0 : (opts.resumeTime != null ? (Number(opts.resumeTime) || 0) : (Number(latest.currentTime) || 0));
        } else {
          var lastWatched = lastWatchedEpisodeProgress(tmdbId);
          if (lastWatched) {
            season = Number(lastWatched.season);
            episode = Number(lastWatched.episode);
            episodeTitle = episodeTitle || lastWatched.episodeTitle || '';
            resumeTime = opts.restart || lastWatched.completed ? 0 : (Number(lastWatched.currentTime) || 0);
          } else {
            season = opts.season != null ? Number(opts.season) : 1;
            episode = opts.episode != null ? Number(opts.episode) : 1;
            resumeTime = opts.restart ? 0 : (Number(opts.resumeTime) || 0);
          }
        }
        if (!Number.isInteger(season) || season < 0) season = 1;
        if (!Number.isInteger(episode) || episode < 1) episode = 1;
      } else if (opts.restart) {
        resumeTime = 0;
      } else if (opts.resumeTime != null) {
        resumeTime = Number(opts.resumeTime) || 0;
      } else if (saved && !saved.completed && Number(saved.currentTime) > 5) {
        resumeTime = Number(saved.currentTime) || 0;
      }
      var providerId = opts.providerId || (state.prefs && state.prefs.preferredProvider) || healthyProviders[0].id;
      if (!healthyProviders.some(function (p) { return p.id === providerId; })) providerId = healthyProviders[0].id;
      var media = {
        type: type, tmdbId: tmdbId, title: item.title || 'Untitled', poster: item.poster || '', backdrop: item.backdrop || '', year: item.year || '',
        season: type === 'tv' ? season : null, episode: type === 'tv' ? episode : null, episodeTitle: type === 'tv' ? episodeTitle : ''
      };
      state.activePlayer = { item: item, media: media, episodeTitle: episodeTitle };
      var overlay = $('playerOverlay');
      overlay.classList.add('show');
      document.body.classList.add('modal-open');
      updatePlayerBar();
      try {
        player.open({ media: media, providers: providers, prefs: state.prefs, resumeTime: resumeTime, providerId: providerId, blockedProviders: blocked });
      } catch (error) {
        overlay.classList.remove('show');
        document.body.classList.remove('modal-open');
        state.activePlayer = null;
        updatePlayerBar();
        renderEpisodeDrawer();
        toast((error && error.message) || 'Could not start playback.');
        return;
      }
      recordActiveHistory();
      syncDrawerToPlayingEpisode();
    });
  }

  function onPlayDetailClick(btn) {
    var data = state.detail.data;
    if (!data) return Promise.resolve();
    var providerId = btn.dataset.provider || '';
    var isTv = data.mediaType === 'tv';
    var restart = btn.dataset.restart === '1';
    if (isTv && btn.dataset.episode) {
      var season = Number(btn.dataset.season), episode = Number(btn.dataset.episode);
      return startPlayback(data, { season: season, episode: episode, episodeTitle: btn.dataset.name || '', providerId: providerId, restart: restart });
    }
    if (isTv && btn.dataset.auto === '1') {
      var latest = latestShowProgress(data.tmdbId);
      if (latest) return startPlayback(data, { providerId: providerId, restart: restart });
      var autoSeason = btn.dataset.season != null ? Number(btn.dataset.season) : (state.detail.seasonNumber != null ? state.detail.seasonNumber : 1);
      var autoEpisode = btn.dataset.episode != null ? Number(btn.dataset.episode) : (state.detail.firstEpisode || 1);
      return startPlayback(data, { providerId: providerId, season: autoSeason, episode: autoEpisode, episodeTitle: btn.dataset.name || '', restart: Boolean(restart) });
    }
    return startPlayback(data, { providerId: providerId, restart: restart });
  }

  function resumeFromProgress(key, restart) {
    var entry = state.progress.find(function (p) { return p && p.key === key; });
    if (!entry) { toast('This progress entry no longer exists.'); return Promise.resolve(); }
    if (entry.legacy) { toast('Legacy items cannot use the new playback sources.'); return Promise.resolve(); }
    var item = { mediaType: entry.mediaType, tmdbId: entry.tmdbId, title: entry.title, poster: entry.poster, backdrop: entry.backdrop, year: entry.year };
    if (entry.mediaType === 'tv') {
      return startPlayback(item, { season: entry.season, episode: entry.episode, episodeTitle: entry.episodeTitle || '', resumeTime: restart ? 0 : Number(entry.currentTime) || 0, restart: Boolean(restart) });
    }
    return startPlayback(item, { resumeTime: restart ? 0 : Number(entry.currentTime) || 0, restart: Boolean(restart) });
  }

  function closePlayer() {
    var overlay = $('playerOverlay');
    if (!overlay || !overlay.classList.contains('show')) return Promise.resolve();
    try { player.close(); } catch (e) {}
    state.episodes.open = false;
    try { renderEpisodeDrawer(); } catch (e) {}
    return Promise.allSettled(state.pendingSaves.slice()).then(function () {
      state.pendingSaves.length = 0;
      overlay.classList.remove('show');
      document.body.classList.remove('modal-open');
      state.activePlayer = null;
      updatePlayerBar();
      try { renderEpisodeDrawer(); } catch (e) {}
      try { if (document.fullscreenElement === overlay && document.exitFullscreen) document.exitFullscreen(); } catch (e) {}
      return refreshUserData().catch(function () {});
    }).then(function () {
      if (state.route.name !== 'detail' && state.route.name !== 'legacy') document.title = 'Anix — Film & TV Streamer';
      if (['home', 'continue', 'history', 'watchlist', 'favourites', 'detail', 'legacy'].indexOf(state.route.name) !== -1) return renderRoute();
    });
  }

  function toggleFullscreen() {
    var overlay = $('playerOverlay');
    try {
      if (document.fullscreenElement) {
        if (document.exitFullscreen) document.exitFullscreen();
      } else if (overlay.requestFullscreen) {
        overlay.requestFullscreen({ navigationUI: 'hide' });
      } else {
        toast('Fullscreen is not available in this browser.');
      }
    } catch (e) { toast('Fullscreen is not available in this browser.'); }
  }

  function initPlayer() {
    player = PlayerLib.create({
      mount: $('playerMount'),
      hooks: {
        onProgress: handlePlayerProgress,
        onFallback: function (from, to) { toast(from.name + ' did not load. Trying ' + to.name + '…', 3600); },
        onProviderChange: function () { updatePlayerBar(); },
        onNextEpisode: handleNextEpisode,
        onEpisodeStep: function (delta) { stepEpisode(delta); },
        onSourceUsed: function (payload) {
          Store.setPrefs({ lastserver: payload.sourceId }).then(function (prefs) { state.prefs = prefs; }).catch(function () {});
        },
        onPreferredProvider: function (providerId) {
          Store.setPrefs({ preferredProvider: providerId }).then(function (prefs) {
            state.prefs = prefs;
            var provider = P.get(providerId);
            toast((provider ? provider.name : providerId) + ' set as preferred source');
          }).catch(function () {});
        },
        onSkipIntro: function () { toast('Intro skipped'); },
        onClose: function () { closePlayer(); }
      }
    });
  }

  /* ---------------- shell events + boot ---------------- */

  function openSidebar() {
    var sidebar = $('sidebar'), backdrop = $('sidebarBackdrop'), menuBtn = $('menuBtn');
    if (sidebar) sidebar.classList.add('open');
    if (backdrop) backdrop.classList.add('show');
    if (menuBtn) menuBtn.setAttribute('aria-expanded', 'true');
    document.body.classList.add('modal-open');
  }

  function closeSidebar() {
    var sidebar = $('sidebar'), backdrop = $('sidebarBackdrop'), menuBtn = $('menuBtn');
    var wasOpen = sidebar && sidebar.classList.contains('open');
    if (sidebar) sidebar.classList.remove('open');
    if (backdrop) backdrop.classList.remove('show');
    if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
    var overlay = $('playerOverlay');
    if (wasOpen && !(overlay && overlay.classList.contains('show'))) document.body.classList.remove('modal-open');
  }

  function updateNetworkPill() {
    var el = $('netPill');
    if (!el) return;
    var online = navigator.onLine !== false;
    el.textContent = online ? 'Online' : 'Offline';
    el.classList.toggle('offline', !online);
  }

  function handleClick(event) {
    var navLink = event.target.closest('.sidebar .nav-item, .mobile-nav a, .sidebar .brand, .topbar-brand');
    if (navLink) closeSidebar();
    var suggestion = event.target.closest('[data-suggestion]');
    if (suggestion) {
      if (state.search.timer) { clearTimeout(state.search.timer); state.search.timer = 0; }
      var suggestionType = suggestion.dataset.suggestion;
      if (suggestionType === 'history') {
        var suggestionQuery = suggestion.dataset.query || '';
        var searchInput = $('searchInput');
        if (searchInput) searchInput.value = suggestionQuery;
        goSearch(suggestionQuery, 'all');
      } else if (suggestionType === 'title') {
        hideSearchSuggestions();
        var href = suggestion.dataset.href || '#/home';
        if (window.location.hash === href) renderRoute(); else window.location.hash = href;
      }
      return;
    }
    if (!event.target.closest('.search-box')) hideSearchSuggestions();
    var target = event.target.closest('[data-action]');
    if (!target) return;
    var action = target.dataset.action;
    var key = target.dataset.key || '';
    switch (action) {
      case 'load-more-search': loadMoreSearch(); break;
      case 'set-rating': setRatingFor(key, target.dataset.score); break;
      case 'remove-rating': removeRatingEntry(key); break;
      case 'clear-search-history': clearSearchHistoryNow(); break;
      case 'check-provider': checkProviderById(target.dataset.provider || ''); break;
      case 'check-providers': checkAllProviders(); break;
      case 'run-diagnostics': runDiagnostics(); break;
      case 'toggle-episodes': toggleEpisodeDrawer(); break;
      case 'drawer-close': setEpisodeDrawerOpen(false); break;
      case 'drawer-refresh': if (state.activePlayer) syncDrawerToPlayingEpisode(); break;
      case 'drawer-retry-season':
        if (state.episodes.seasonNumber != null) {
          state.episodes.seasonData = null;
          loadDrawerSeason(state.episodes.seasonNumber, { resetLimit: true });
        }
        break;
      case 'episode-show-more':
        state.episodes.limit = (Number(state.episodes.limit) || EPISODE_PAGE_SIZE) + EPISODE_PAGE_SIZE;
        updateDrawerList();
        break;
      case 'drawer-play-episode':
        playEpisodeFromDrawer(target.dataset.season, target.dataset.episode, target.dataset.name || '');
        break;
      case 'toggle-watchlist':
        event.preventDefault();
        toggleUserList('watchlist', key);
        break;
      case 'toggle-favourite':
        event.preventDefault();
        toggleUserList('favourites', key);
        break;
      case 'remove-watchlist': removeSaved('watchlist', key); break;
      case 'remove-favourite': removeSaved('favourites', key); break;
      case 'play-home': {
        var item = findItemByKey(key);
        if (item) startPlayback(item, {});
        break;
      }
      case 'play-detail': onPlayDetailClick(target); break;
      case 'resume-entry': resumeFromProgress(key, false); break;
      case 'restart-entry': resumeFromProgress(key, true); break;
      case 'remove-progress': removeProgressEntry(key); break;
      case 'remove-history': removeHistoryEntry(key); break;
      case 'clear-history': clearHistory(); break;
      case 'load-more': loadMoreCatalogue(target.dataset.media); break;
      case 'search-media': {
        var query = state.route.name === 'search' ? state.route.params.q : state.search.query;
        if (query) goSearch(query, target.dataset.media || 'all');
        break;
      }
      case 'hero-go':
        paintHero(Number(target.dataset.index) || 0);
        startHeroRotation();
        break;
      case 'back':
        event.preventDefault();
        goBack();
        break;
      case 'retry-route':
        state.search = { query: '', loaded: false, items: [], total: 0, error: null, token: state.search.token + 1, timer: 0 };
        renderRoute();
        break;
      case 'retry-health':
        setSearchLoading(false);
        checkHealth().then(function () { renderRoute(); });
        break;
      case 'migrate-legacy': migrateNow(); break;
      case 'rollback-migration': rollbackMigration(); break;
      case 'export-backup': exportBackup(); break;
      case 'import-backup': {
        var fileInput = $('importBackupInput');
        if (fileInput) fileInput.click();
        break;
      }
      default: break;
    }
  }

  function handleChange(event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var sortSelect = target.closest('[data-catalog-sort]');
    if (sortSelect) {
      var media = sortSelect.dataset.catalogSort === 'tv' ? 'tv' : 'movie';
      var cat = state.catalog[media];
      var base = media === 'movie' ? '#/movies' : '#/tv';
      var hash = base + '?' + (cat.genre ? 'genre=' + encodeURIComponent(cat.genre) + '&' : '') + 'sort=' + encodeURIComponent(sortSelect.value);
      if (window.location.hash === hash) renderRoute(); else window.location.hash = hash;
      return;
    }
    if (target.id === 'ratingFilter') {
      state.ratingsFilter = target.value || 'all';
      if (state.route.name === 'ratings') paintRatingsView($('viewRoot'));
      return;
    }
    if (target.id === 'episodeSeasonSelect') {
      state.episodes.query = '';
      state.episodes.filter = 'all';
      state.episodes.limit = EPISODE_PAGE_SIZE;
      loadDrawerSeason(Number(target.value), { resetLimit: true });
      return;
    }
    if (target.id === 'episodeQuickSelect') {
      var parts = String(target.value || '').split(':');
      if (parts.length === 2) playEpisodeFromDrawer(parts[0], parts[1], '');
      return;
    }
    if (target.id === 'episodeFilter') {
      state.episodes.filter = target.value || 'all';
      state.episodes.limit = EPISODE_PAGE_SIZE;
      updateDrawerList();
      return;
    }
    var prefEl = target.closest('[data-pref]');
    if (prefEl) { savePrefFromInput(prefEl); return; }
    if (target.id === 'importBackupInput') {
      var file = target.files && target.files[0];
      handleImportFile(file).then(function () { target.value = ''; });
    }
  }

  function bindEvents() {
    document.addEventListener('click', handleClick);
    document.addEventListener('change', handleChange);

    var menuBtn = $('menuBtn');
    if (menuBtn) menuBtn.addEventListener('click', function () {
      var sidebar = $('sidebar');
      if (sidebar && sidebar.classList.contains('open')) closeSidebar(); else openSidebar();
    });
    var backdrop = $('sidebarBackdrop');
    if (backdrop) backdrop.addEventListener('click', closeSidebar);

    var searchForm = $('searchForm'), searchInput = $('searchInput'), searchClear = $('searchClear');
    if (searchForm) searchForm.addEventListener('submit', function (event) {
      event.preventDefault();
      clearTimeout(state.search.timer);
      var value = searchInput ? searchInput.value.trim() : '';
      if (!value) return;
      goSearch(value, state.route.name === 'search' ? state.route.params.media : 'all');
    });
    if (searchInput) searchInput.addEventListener('input', onSearchInput);
    if (searchInput) searchInput.addEventListener('focus', renderSearchSuggestions);
    if (searchInput) searchInput.addEventListener('click', renderSearchSuggestions);
    var episodeDrawer = $('episodeDrawer');
    if (episodeDrawer) episodeDrawer.addEventListener('input', function (event) {
      var target = event.target;
      if (target && target.id === 'episodeSearch') {
        state.episodes.query = target.value || '';
        state.episodes.limit = EPISODE_PAGE_SIZE;
        updateDrawerList();
      }
    });
    var episodesBtn = $('playerEpisodesBtn');
    if (episodesBtn) episodesBtn.addEventListener('click', toggleEpisodeDrawer);
    if (searchClear) searchClear.addEventListener('click', function () {
      if (searchInput) { searchInput.value = ''; searchInput.focus(); }
      if (searchClear) searchClear.classList.add('hidden');
      clearTimeout(state.search.timer);
      setSearchLoading(false);
      if (state.route.name === 'search') window.location.hash = '#/home';
    });

    var playerClose = $('playerClose');
    if (playerClose) playerClose.addEventListener('click', function () { closePlayer(); });
    var fullBtn = $('playerFullscreenBtn');
    if (fullBtn) fullBtn.addEventListener('click', toggleFullscreen);
    document.addEventListener('fullscreenchange', function () {
      var overlay = $('playerOverlay');
      if (!overlay || !fullBtn) return;
      var active = document.fullscreenElement === overlay;
      fullBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
      var label = fullBtn.querySelector('span');
      if (label) label.textContent = active ? 'Exit fullscreen' : 'Fullscreen';
    });

    var lastHash = window.location.hash || '#/home';
    state.prevHash = '';
    window.addEventListener('hashchange', function () {
      state.prevHash = lastHash;
      lastHash = window.location.hash || '#/home';
      renderRoute();
    });

    function isCineSrcPlayer() {
      try {
        var playerState = player && player.getState ? player.getState() : null;
        return Boolean(playerState && playerState.active && playerState.protocol === 'cinesrc');
      } catch (e) { return false; }
    }

    document.addEventListener('keydown', function (event) {
      var overlay = $('playerOverlay');
      if (overlay && overlay.classList.contains('show')) {
        if (event.key === 'Escape') {
          if (state.episodes.open) { setEpisodeDrawerOpen(false); return; }
          if (!document.fullscreenElement) closePlayer();
          return;
        }
        var tag = event.target && event.target.tagName ? String(event.target.tagName).toLowerCase() : '';
        if (tag === 'input' || tag === 'select' || tag === 'textarea' || (event.target && event.target.isContentEditable)) return;
        var key = String(event.key || '').toLowerCase();
        if (key === 'f') { event.preventDefault(); toggleFullscreen(); return; }
        if (key === 'e') {
          event.preventDefault();
          if (state.activePlayer && state.activePlayer.media.type === 'tv') toggleEpisodeDrawer();
          return;
        }
        if (key === ' ' || key === 'spacebar') {
          if (!isCineSrcPlayer()) return;
          event.preventDefault();
          player.getPaused().then(function (paused) { return paused ? player.play() : player.pause(); }).catch(function () {});
          return;
        }
        if (key === 'arrowleft' || key === 'arrowright') {
          if (!isCineSrcPlayer()) return;
          event.preventDefault();
          var step = Math.abs(Number((state.prefs && state.prefs.seek) || 10)) * (key === 'arrowleft' ? -1 : 1);
          player.getCurrentTime().then(function (time) {
            var current = Number(time);
            if (!Number.isFinite(current)) current = 0;
            return player.seek(Math.max(0, current + step));
          }).catch(function () {});
          return;
        }
        if (key === 'm') {
          if (!isCineSrcPlayer()) return;
          event.preventDefault();
          player.getMuted().then(function (muted) { return player.setMuted(!muted); }).catch(function () {});
          return;
        }
        return;
      }
      if (event.key === 'Escape') {
        var suggest = $('searchSuggestions');
        if (suggest && !suggest.classList.contains('hidden')) { hideSearchSuggestions(); return; }
        closeSidebar();
      } else if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'k') {
        if (searchInput) { event.preventDefault(); searchInput.focus(); searchInput.select(); }
      }
    });

    window.addEventListener('online', updateNetworkPill);
    window.addEventListener('offline', updateNetworkPill);
  }

  function boot() {
    if (state.booted) return Promise.resolve();
    state.booted = true;
    bindEvents();
    initPlayer();
    updateNetworkPill();
    var migrationResult = null;
    return Store.open().then(function () {
      return Store.migrateLegacy().catch(function () { return null; });
    }).then(function (result) {
      migrationResult = result;
      return refreshUserData();
    }).catch(function (error) {
      toast('Local storage is unavailable: ' + (error.message || error), 5000);
      state.prefs = Object.assign({}, Store.DEFAULT_PREFS);
      state.watchlist = [];
      state.favourites = [];
      state.progress = [];
      state.history = [];
      state.ratings = [];
      state.searchHistory = [];
      updateNavCounts();
    }).then(function () {
      return checkHealth();
    }).then(function () {
      return renderRoute();
    }).then(function () {
      if (migrationResult && migrationResult.status === 'done' && !migrationResult.alreadyMigrated && state.migration && state.migration.status === 'done') {
        var c = state.migration.counts || {};
        var total = (c.watchlist || 0) + (c.progress || 0) + (c.history || 0);
        if (total > 0) toast('Legacy Anix data migrated (' + total + ' item' + (total === 1 ? '' : 's') + '). Roll back in Providers & settings.', 4200);
      }
    });
  }

  window.AnixApp = {
    version: '3.0',
    boot: boot,
    getPlayer: function () { return player; },
    openPlayback: startPlayback,
    closePlayback: closePlayer,
    resumeEntry: resumeFromProgress,
    refreshUserData: refreshUserData,
    state: state
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
