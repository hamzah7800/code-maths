/* HZ OS 0.1 Web Games: sandboxed browser game library + separate native Linux games section.
 * Game iframes run with sandbox="allow-scripts allow-pointer-lock" (no
 * allow-same-origin) so they cannot read HZ OS state, native tokens or parent DOM. */
import { GAMES, GAME_CATEGORIES, getGame } from '../catalog.js';
import { nativeApi } from '../native.js';

const CUSTOM_ID_PREFIX = 'custom:';
const FILTERS = ['All', 'Favourites', 'Recent', ...GAME_CATEGORIES.filter((c) => c !== 'All'), 'Custom'];

export async function render(container, ctx) {
  const { getState, mutate, escapeHtml, getIcon } = ctx;
  const ui = {
    query: '', filter: 'All', activeGame: null, customGames: [],
    nativeConnected: Boolean(ctx.native.getState().connected), nativeApps: null, nativeError: '', nativeLoading: false
  };
  container.innerHTML =
    '<div class="app-view">' +
      '<div class="app-toolbar">' +
        '<input class="field games-search" id="gamesSearch" type="search" placeholder="Search games…" aria-label="Search games">' +
        '<button class="btn small" type="button" data-games-action="add-custom">' + getIcon('plus', '', 14) + ' Add custom URL</button>' +
        '<span class="grow"></span>' +
        '<span class="pill" title="Gamepad API support for sandboxed games">' + getIcon('play', '', 12) + ' <span id="gamesGamepadLabel">Gamepads: checking…</span></span>' +
      '</div>' +
      '<div class="games-cats" id="gamesCats"></div>' +
      '<div class="games-body" id="gamesBody"></div>' +
    '</div>';
  const body = container.querySelector('#gamesBody');
  const cats = container.querySelector('#gamesCats');
  const search = container.querySelector('#gamesSearch');
  const gamepadLabel = container.querySelector('#gamesGamepadLabel');

  function allGames() {
    const state = getState();
    const custom = Array.isArray(state.customGames) ? state.customGames : [];
    ui.customGames = custom.filter((g) => g && g.id && g.url);
    return [...GAMES, ...ui.customGames];
  }
  function findGame(id) { return allGames().find((game) => game.id === id) || null; }
  function isFav(id) { return (getState().favourites.games || []).includes(id); }
  function gameCategories() { return FILTERS; }
  function renderCats() {
    cats.innerHTML = '';
    gameCategories().forEach((cat) => {
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'chip' + (ui.filter === cat ? ' active' : '');
      btn.dataset.gamesFilter = cat; btn.textContent = cat;
      btn.addEventListener('click', () => { ui.filter = cat; renderCats(); renderBody(); });
      cats.appendChild(btn);
    });
  }
  function filteredGames() {
    let list = allGames();
    const state = getState();
    if (ui.filter === 'Favourites') list = list.filter((g) => isFav(g.id));
    else if (ui.filter === 'Recent') {
      const order = state.recents.games || [];
      list = order.map((id) => list.find((g) => g.id === id)).filter(Boolean);
    } else if (ui.filter === 'Custom') list = list.filter((g) => g.custom);
    else if (ui.filter !== 'All') list = list.filter((g) => g.category === ui.filter);
    const q = ui.query.trim().toLowerCase();
    if (q) list = list.filter((g) => [g.title, g.description, g.category, ...(g.tags || [])].join(' ').toLowerCase().includes(q));
    return list;
  }
  function thumbHtml(game) {
    if (game.thumb) return '<img class="game-thumb" src="' + escapeHtml(game.thumb) + '" alt="" loading="lazy">';
    const label = (game.title || '?').slice(0, 1).toUpperCase();
    return '<div class="game-thumb fallback-thumb"><span>' + escapeHtml(label) + '</span></div>';
  }
  function renderBody() {
    if (ui.activeGame) { renderPlayer(); return; }
    body.innerHTML = '';
    const games = filteredGames();
    const wrap = document.createElement('div'); wrap.className = 'games-sections';
    const lib = document.createElement('section');
    const head = document.createElement('div'); head.className = 'section-head';
    const h2 = document.createElement('h2'); h2.textContent = ui.filter === 'All' ? 'Browser game library' : ui.filter;
    const count = document.createElement('span'); count.className = 'pill'; count.textContent = games.length + ' game' + (games.length === 1 ? '' : 's');
    head.append(h2, count); lib.appendChild(head);
    const note = document.createElement('p'); note.className = 'note'; note.style.margin = '0 0 10px';
    note.textContent = 'Browser games run in a strict sandboxed iframe. They cannot access native files, HZ OS settings or native session tokens.';
    lib.appendChild(note);
    if (!games.length) {
      const empty = document.createElement('div'); empty.className = 'empty';
      empty.textContent = ui.query ? 'No games matched your search.' : ui.filter === 'Favourites' ? 'No favourite games yet. Use the star on a game card.' : ui.filter === 'Recent' ? 'No recent games yet.' : ui.filter === 'Custom' ? 'No custom URLs yet. Use Add custom URL.' : 'No games in this category.';
      lib.appendChild(empty);
    } else {
      const grid = document.createElement('div'); grid.className = 'games-grid';
      games.forEach((game) => {
        const card = document.createElement('article'); card.className = 'game-card'; card.dataset.gameId = game.id;
        const thumbWrap = document.createElement('div'); thumbWrap.className = 'game-thumb-wrap'; thumbWrap.innerHTML = thumbHtml(game);
        if (game.thumb) { const img = thumbWrap.querySelector('img'); img.addEventListener('error', () => { thumbWrap.innerHTML = '<div class="game-thumb fallback-thumb"><span>' + escapeHtml((game.title || '?').slice(0, 1).toUpperCase()) + '</span></div>'; }); }
        const info = document.createElement('div'); info.className = 'game-info';
        const titleRow = document.createElement('div'); titleRow.className = 'game-title-row';
        const title = document.createElement('h3'); title.textContent = game.title;
        const star = document.createElement('button'); star.type = 'button'; star.className = 'icon-btn star' + (isFav(game.id) ? ' active' : ''); star.title = isFav(game.id) ? 'Remove from favourites' : 'Add to favourites'; star.setAttribute('aria-label', star.title); star.innerHTML = getIcon('star', '', 15);
        star.addEventListener('click', () => {
          const added = ctx.toggleFavourite('games', game.id);
          ctx.toast((added ? 'Added ' : 'Removed ') + game.title + (added ? ' to' : ' from') + ' favourites', 'ok');
          renderBody();
        });
        titleRow.append(title, star);
        const meta = document.createElement('div'); meta.className = 'game-meta';
        meta.innerHTML = '<span class="pill">' + escapeHtml(game.category || 'Arcade') + '</span>' + (game.custom ? '<span class="pill warn">Custom URL</span>' : '');
        const desc = document.createElement('p'); desc.className = 'game-desc'; desc.textContent = game.description || 'Custom web game URL.';
        const controls = document.createElement('div'); controls.className = 'game-controls-note'; controls.textContent = game.controls ? 'Controls: ' + game.controls : 'External custom URL in sandboxed frame';
        const actions = document.createElement('div'); actions.className = 'card-actions';
        const play = document.createElement('button'); play.type = 'button'; play.className = 'btn small primary'; play.dataset.playGame = game.id; play.innerHTML = getIcon('play', '', 13) + '<span>Play</span>';
        play.addEventListener('click', () => playGame(game, { auto: false }));
        actions.appendChild(play);
        if (game.custom) {
          const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn small danger'; remove.textContent = 'Remove URL'; remove.addEventListener('click', () => removeCustom(game)); actions.appendChild(remove);
        }
        info.append(titleRow, meta, desc, controls, actions);
        card.append(thumbWrap, info);
        card.addEventListener('dblclick', (event) => { if (!event.target.closest('button')) playGame(game, { auto: false }); });
        grid.appendChild(card);
      });
      lib.appendChild(grid);
    }
    wrap.appendChild(lib);
    wrap.appendChild(nativeGamesSection());
    body.appendChild(wrap);
  }
  function nativeGamesSection() {
    const sec = document.createElement('section'); sec.className = 'native-games-section';
    const head = document.createElement('div'); head.className = 'section-head';
    const h2 = document.createElement('h2'); h2.textContent = 'Native Linux games';
    const badge = document.createElement('span'); badge.className = 'pill native-game'; badge.textContent = 'Native · separate from browser games';
    head.append(h2, badge); sec.appendChild(head);
    const note = document.createElement('p'); note.className = 'note'; note.style.margin = '0 0 10px';
    note.textContent = 'Native games run on the host through the optional paired native runtime. They are not browser iframes and require explicit approval before launch.';
    sec.appendChild(note);
    if (!ui.nativeConnected) {
      const warn = document.createElement('div'); warn.className = 'warn-banner';
      warn.textContent = 'Native runtime is not paired. Browser games remain fully playable in sandboxed iframes.';
      const open = document.createElement('button'); open.type = 'button'; open.className = 'btn small'; open.textContent = 'Open Linux Native'; open.style.marginLeft = '8px';
      open.addEventListener('click', () => ctx.openApp('linux'));
      warn.appendChild(open); sec.appendChild(warn); return sec;
    }
    if (ui.nativeLoading) { const l = document.createElement('div'); l.className = 'empty'; l.textContent = 'Checking native apps…'; sec.appendChild(l); return sec; }
    if (ui.nativeError) { const e = document.createElement('div'); e.className = 'err-banner'; e.textContent = 'Could not list native apps: ' + ui.nativeError; sec.appendChild(e); return sec; }
    const apps = (ui.nativeApps || []).filter((a) => a && (a.category === 'Games' || a.kind === 'game' || a.isGame === true));
    if (!apps.length) { const e = document.createElement('div'); e.className = 'empty'; e.textContent = 'No approved native Linux games were detected on the host. Native games are listed separately from browser games and never mixed into the browser library.'; sec.appendChild(e); return sec; }
    const list = document.createElement('div'); list.className = 'native-games-list';
    apps.forEach((app) => {
      const row = document.createElement('div'); row.className = 'list-item static';
      row.innerHTML = '<span class="icon-tile">' + getIcon('games', '', 17) + '</span><span class="grow"><span class="li-title"></span><span class="li-sub"></span></span>';
      row.querySelector('.li-title').textContent = app.name || app.id;
      row.querySelector('.li-sub').textContent = (app.description || 'Native Linux game') + (app.installed === false ? ' · not installed' : '');
      const launch = document.createElement('button'); launch.type = 'button'; launch.className = 'btn small primary'; launch.textContent = 'Launch natively…';
      launch.disabled = app.installed === false;
      launch.addEventListener('click', async () => {
        const ok = await ctx.confirmDialog('Launch ' + (app.name || app.id) + ' natively?', 'The native runtime will start this approved Linux game on the host. No browser sandbox is used for native applications. Native game approval is explicit each time.', { confirmLabel: 'Approve launch', confirmId: 'gamesNativeLaunchConfirm' });
        if (!ok) return;
        try { const res = await nativeApi.launchApp(app.id, true); ctx.toast((res && res.message) ? res.message : ('Started ' + (app.name || app.id)), 'ok'); }
        catch (error) { ctx.toast('Native launch failed: ' + (error && error.message ? error.message : String(error)), 'err'); }
      });
      row.appendChild(launch); list.appendChild(row);
    });
    sec.appendChild(list); return sec;
  }
  async function refreshNativeGames(showError = false) {
    ui.nativeConnected = ctx.native.isConnected();
    if (!ui.nativeConnected) { ui.nativeApps = null; ui.nativeError = ''; ui.nativeLoading = false; renderBody(); return; }
    ui.nativeLoading = true; if (showError) ui.nativeError = '';
    try { const res = await nativeApi.apps(); ui.nativeApps = Array.isArray(res.apps) ? res.apps : []; ui.nativeError = ''; }
    catch (error) { ui.nativeError = error && error.message ? error.message : String(error); }
    finally { ui.nativeLoading = false; renderBody(); }
  }
  function stopPlayer() {
    const frame = body.querySelector('iframe.game-frame');
    if (frame) { try { frame.src = 'about:blank'; } catch {} frame.remove(); }
    stopGamepadEvents();
    ui.activeGame = null;
  }
  function cleanupAll() {
    window.removeEventListener('hz-native-change', onNative);
    document.removeEventListener('fullscreenchange', syncFsLabel);
    stopPlayer();
  }
  function playGame(game, options = {}) {
    if (!game) return;
    closeGamepadWatch();
    ui.activeGame = game;
    if (!options.auto) ctx.recordRecent('games', game.id);
    renderCats();
    renderBody();
    if (options.auto) {
      // record recent for auto-play as well (games opened from shortcut/desktop/store)
      ctx.recordRecent('games', game.id);
    }
  }
  function backToLibrary() {
    stopPlayer();
    ui.activeGame = null;
    renderBody();
  }
  function renderPlayer() {
    const game = ui.activeGame;
    body.innerHTML = '';
    const stage = document.createElement('div'); stage.className = 'game-stage'; stage.id = 'gameStage';
    const bar = document.createElement('div'); bar.className = 'game-stage-bar';
    const back = document.createElement('button'); back.type = 'button'; back.className = 'btn small'; back.id = 'gameBackBtn'; back.innerHTML = getIcon('back', '', 13) + '<span>Library</span>';
    back.addEventListener('click', backToLibrary);
    const title = document.createElement('div'); title.className = 'game-stage-title'; title.textContent = game.title;
    const badge = document.createElement('span'); badge.className = 'pill'; badge.textContent = (game.category || 'Game') + (game.custom ? ' · Custom URL' : ' · Sandboxed iframe');
    const spacer = document.createElement('span'); spacer.className = 'grow';
    const fav = document.createElement('button'); fav.type = 'button'; fav.className = 'btn small'; fav.id = 'gameFavBtn'; fav.innerHTML = getIcon('star', '', 13) + '<span>' + (isFav(game.id) ? 'Favourite ✓' : 'Favourite') + '</span>';
    fav.addEventListener('click', () => { const added = ctx.toggleFavourite('games', game.id); fav.innerHTML = getIcon('star', '', 13) + '<span>' + (added ? 'Favourite ✓' : 'Favourite') + '</span>'; ctx.toast((added ? 'Added ' : 'Removed ') + game.title + (added ? ' to' : ' from') + ' favourites', 'ok'); });
    const fs = document.createElement('button'); fs.type = 'button'; fs.className = 'btn small'; fs.id = 'gameFullscreenBtn'; fs.innerHTML = getIcon('fullscreen', '', 13) + '<span>Fullscreen</span>';
    fs.addEventListener('click', async () => { await ctx.toggleFullscreen(stage); syncFsLabel(); });
    const originalHref = game.originalUrl || game.url;
    const original = document.createElement('a'); original.className = 'btn small'; original.id = 'gameOriginalFallback'; original.href = originalHref; original.target = '_blank'; original.rel = 'noopener noreferrer'; original.innerHTML = getIcon('external', '', 13) + '<span>Open original tab</span>';
    const gamepadInfo = document.createElement('span'); gamepadInfo.className = 'pill'; gamepadInfo.id = 'gamepadStageInfo'; gamepadInfo.textContent = 'Gamepad: checking…';
    bar.append(back, title, badge, spacer, gamepadInfo, fav, fs, original);
    const desc = document.createElement('div'); desc.className = 'game-stage-desc';
    desc.textContent = (game.description || 'Custom web game URL.') + (game.controls ? ' Controls: ' + game.controls : '');
    const frameWrap = document.createElement('div'); frameWrap.className = 'game-frame-wrap';
    const loading = document.createElement('div'); loading.className = 'game-loading'; loading.id = 'gameLoading'; loading.textContent = 'Loading ' + game.title + ' in a sandboxed frame…';
    const frame = document.createElement('iframe');
    frame.className = 'game-frame'; frame.id = 'gameFrame'; frame.title = game.title + ' game (sandboxed)';
    frame.setAttribute('sandbox', 'allow-scripts allow-pointer-lock');
    frame.setAttribute('allow', 'gamepad; fullscreen; autoplay');
    frame.setAttribute('allowfullscreen', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.src = game.url;
    frame.addEventListener('load', () => { loading.classList.add('hidden'); startGamepadWatch(gamepadInfo); });
    const fallback = document.createElement('div'); fallback.className = 'game-fallback';
    fallback.innerHTML = '<span>Frame blocked or game not working? </span>';
    const fallbackLink = document.createElement('a'); fallbackLink.href = originalHref; fallbackLink.target = '_blank'; fallbackLink.rel = 'noopener noreferrer'; fallbackLink.textContent = 'Open the original game in a new tab (fallback, unsandboxed)';
    fallback.appendChild(fallbackLink);
    frameWrap.append(loading, frame, fallback);
    const safety = document.createElement('div'); safety.className = 'note game-safety-note';
    safety.textContent = 'Isolation: this game iframe runs with sandbox="allow-scripts allow-pointer-lock" and no allow-same-origin (fullscreen uses the separate allowfullscreen attribute). It cannot read HZ OS DOM, IndexedDB, native session tokens or native file APIs. No credentials are sent to games.';
    stage.append(bar, desc, frameWrap, safety);
    body.appendChild(stage);
  }
  function syncFsLabel() {
    const btn = body.querySelector('#gameFullscreenBtn');
    const stage = body.querySelector('#gameStage');
    if (!btn || !stage) return;
    const on = document.fullscreenElement === stage;
    btn.innerHTML = getIcon('fullscreen', '', 13) + '<span>' + (on ? 'Exit fullscreen' : 'Fullscreen') + '</span>';
  }
  document.addEventListener('fullscreenchange', syncFsLabel);

  /* ---------- gamepad status (display + events; actual input is read by the game) ---------- */
  let gamepadTimer = null;
  let gamepadEventsBound = false;
  function padLabelFor(target) {
    if (!target) return;
    try {
      const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()).filter(Boolean) : [];
      if (pads.length) {
        target.textContent = 'Gamepad: ' + pads.map((p) => p.id || 'connected').join(', ');
        target.title = 'Gamepad API available. The sandboxed game reads gamepad axes and buttons through allow="gamepad".';
      } else {
        target.textContent = 'Gamepad: none detected';
        target.title = 'Connect a gamepad and press a button; the Gamepad API is exposed to the sandboxed game via allow="gamepad".';
      }
    } catch { target.textContent = 'Gamepad: unavailable'; }
    if (gamepadLabel) gamepadLabel.textContent = target ? target.textContent.replace(/^Gamepad: /, 'Gamepads: ') : 'Gamepads: unavailable';
  }
  function updateGamepads() { const el = body.querySelector('#gamepadStageInfo'); padLabelFor(el || null); }
  function startGamepadWatch(target) {
    stopGamepadEvents();
    padLabelFor(target);
    if (typeof window === 'undefined' || !navigator.getGamepads) return;
    gamepadEventsBound = true;
    window.addEventListener('gamepadconnected', updateGamepads);
    window.addEventListener('gamepaddisconnected', updateGamepads);
    gamepadTimer = setInterval(updateGamepads, 1500);
  }
  function stopGamepadEvents() {
    if (gamepadTimer) { clearInterval(gamepadTimer); gamepadTimer = null; }
    if (gamepadEventsBound) {
      window.removeEventListener('gamepadconnected', updateGamepads);
      window.removeEventListener('gamepaddisconnected', updateGamepads);
      gamepadEventsBound = false;
    }
  }
  function closeGamepadWatch() { stopGamepadEvents(); }

  /* ---------- custom URLs ---------- */
  function validateCustomUrl(raw) {
    const value = String(raw || '').trim();
    if (!value) throw new Error('Enter a URL');
    if (/^(javascript|data|file|blob|about):/i.test(value)) throw new Error('Only http:// or https:// URLs (or hub-relative ./ ../ game paths) are allowed');
    let resolved;
    if (/^https?:\/\//i.test(value)) resolved = new URL(value);
    else if (/^\.{1,2}\//.test(value)) resolved = new URL(value, location.href);
    else throw new Error('URL must start with http:// or https:// (or ./ ../ for hub games)');
    if (!['http:', 'https:'].includes(resolved.protocol)) throw new Error('Only http:// and https:// custom URLs are allowed');
    return resolved.href;
  }
  function addCustomDialog() {
    const box = document.createElement('div'); box.className = 'stack';
    box.innerHTML =
      '<label class="note" for="customGameTitle">Title (optional)</label>' +
      '<input class="field" id="customGameTitle" type="text" placeholder="My web game" autocomplete="off">' +
      '<label class="note" for="customGameUrl">URL (http:// or https://; runs in a sandboxed iframe)</label>' +
      '<input class="field" id="customGameUrl" type="url" placeholder="https://example.com/game" autocomplete="off">' +
      '<p class="note" style="margin:0">Custom URLs run in the same strict sandbox as built-in browser games. They cannot access native files, HZ OS settings or session tokens. Only add games you trust.</p>' +
      '<div id="customGameError" class="err-banner hidden"></div>';
    ctx.showDialog({
      title: 'Add custom game URL', body: box,
      actions: [
        { label: 'Cancel' },
        { label: 'Add game', className: 'primary', id: 'customGameAddBtn', close: false, onClick: (close, dialog) => {
          try {
            const url = validateCustomUrl(box.querySelector('#customGameUrl').value);
            let title = box.querySelector('#customGameTitle').value.trim();
            if (!title) { try { title = new URL(url).hostname; } catch { title = 'Custom game'; } }
            if (title.length > 80) title = title.slice(0, 80);
            const id = CUSTOM_ID_PREFIX + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
            const game = { id, title, url, category: 'Custom', description: 'Custom web game URL added by you. Runs in a strict sandboxed iframe.', controls: 'Depends on the game', custom: true, thumb: null };
            mutate((s) => { s.customGames = [...(Array.isArray(s.customGames) ? s.customGames : []), game]; }, { reason: 'custom-game', immediate: true });
            ctx.toast('Custom game added: ' + title, 'ok');
            close(); ui.filter = 'Custom'; renderCats(); renderBody();
          } catch (error) {
            const err = box.querySelector('#customGameError'); err.textContent = error && error.message ? error.message : String(error); err.classList.remove('hidden');
          }
        } }
      ]
    });
  }
  async function removeCustom(game) {
    if (!game || !game.custom) return;
    const ok = await ctx.confirmDialog('Remove custom URL?', '“' + game.title + '” will be removed from your library. No external site data is touched.', { danger: true, confirmLabel: 'Remove' });
    if (!ok) return;
    mutate((s) => {
      s.customGames = (Array.isArray(s.customGames) ? s.customGames : []).filter((g) => g.id !== game.id);
      if (s.favourites && Array.isArray(s.favourites.games)) s.favourites.games = s.favourites.games.filter((id) => id !== game.id);
      if (s.recents && Array.isArray(s.recents.games)) s.recents.games = s.recents.games.filter((id) => id !== game.id);
    }, { reason: 'custom-game-remove', immediate: true });
    ctx.toast('Custom URL removed', 'ok');
    if (ui.activeGame && ui.activeGame.id === game.id) stopPlayer();
    if (ui.filter === 'Custom' || ui.filter === 'Favourites' || ui.filter === 'Recent') renderBody(); else renderBody();
  }

  container.addEventListener('click', (event) => {
    const action = event.target.closest('[data-games-action]');
    if (action && action.dataset.gamesAction === 'add-custom') addCustomDialog();
  });
  search.addEventListener('input', () => { ui.query = search.value; if (!ui.activeGame) renderBody(); });
  const onNative = () => { ui.nativeConnected = ctx.native.isConnected(); refreshNativeGames(false).catch(() => {}); };
  window.addEventListener('hz-native-change', onNative);
  renderCats();
  const playParam = ctx.params && ctx.params.play;
  if (playParam) {
    const game = findGame(playParam);
    if (game) playGame(game, { auto: true });
    else { renderBody(); ctx.toast('Game not found: ' + playParam, 'warn'); }
  } else renderBody();
  refreshNativeGames(false).catch(() => {});
  padLabelFor(null);

  return cleanupAll;
}
