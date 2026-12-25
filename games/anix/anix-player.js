/* Anix player wrapper.
 *
 * - Renders one responsive aspect-ratio container and mounts exactly ONE iframe
 *   at a time (only after the user starts playback). Previous iframes, timers
 *   and message listeners are removed on switch/close.
 * - CineSrc (https://cinesrc.st) gets full postMessage integration:
 *     * strict origin validation (event.origin === 'https://cinesrc.st') plus
 *       iframe source check and message structure validation,
 *     * all documented events handled; cinesrc:timeupdate saves playback
 *       position, cinesrc:nextepisode updates episode state WITHOUT replacing
 *       the iframe when internalNavigation is true, cinesrc:sourceused saves
 *       lastserver, cinesrc:error triggers a graceful fallback UI,
 *     * wrapped commands (play, pause, seek, setVolume, setMuted,
 *       setPlaybackRate and getter commands via cinesrc:response) posted with
 *       targetOrigin 'https://cinesrc.st'.
 * - VidSrc mirrors receive NO CineSrc postMessage calls. They get provider
 *   switching, loading/error states and manual episode navigation around the iframe.
 * - Automatic fallback walks the provider priority list when a source fails or
 *   times out (can be disabled with the autoFallback preference).
 */
(function (global) {
  'use strict';

  var SOURCE_ID = 0;

  function appConfig() {
    return global.ANIX_APP_CONFIG || {};
  }

  function makeEl(tag, className, text) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }

  function create(options) {
    var opts = options || {};
    var mount = opts.mount;
    var hooks = opts.hooks || {};
    if (!mount) throw new Error('AnixPlayer requires a mount element.');

    var state = {
      active: false,
      media: null,
      providers: [],
      provider: null,
      prefs: {},
      resumeTime: 0,
      tried: new Set(),
      iframe: null,
      shell: null,
      sourceButtons: null,
      frameWrap: null,
      loadingEl: null,
      loadingText: null,
      errorEl: null,
      noticeEl: null,
      statusEl: null,
      episodeNav: null,
      episodeLabel: null,
      prevBtn: null,
      nextBtn: null,
      footEl: null,
      loadingTimer: 0,
      loading: false,
      ready: false,
      frameLoaded: false,
      error: null,
      latestTime: 0,
      latestDuration: 0,
      lastSaveAt: 0,
      dirty: false,
      ended: false,
      pending: new Map(),
      episodeBounds: null,
      // Provider ids that failed their last explicit availability check.
      // Automatic selection and fallback skip them; manual switching is refused
      // with a notice so broken providers are not retried in a loop.
      blocked: {},
      messageHandler: null
    };

    function P() {
      return global.AnixProviders;
    }

    function callHook(name, arg1, arg2, arg3) {
      var fn = hooks[name];
      if (typeof fn !== 'function') return;
      try { fn(arg1, arg2, arg3); } catch (error) { if (global.console) console.error('Anix player hook error:', error); }
    }

    function providerList(list) {
      var out = [];
      (Array.isArray(list) ? list : []).forEach(function (provider) {
        if (!provider || provider.enabled === false || provider.kind !== 'embed') return;
        out.push(provider);
      });
      out.sort(function (a, b) { return (Number(a.priority) || 100) - (Number(b.priority) || 100); });
      return out;
    }

    function mediaType(media) {
      return media && (media.type || media.mediaType) === 'tv' ? 'tv' : 'movie';
    }

    function supports(provider, type) {
      return !provider.supports || provider.supports[type] !== false;
    }

    function isCineSrc(provider) {
      return Boolean(provider && provider.protocol === 'cinesrc');
    }

    /* ---------------- shell ---------------- */

    function buildShell() {
      mount.innerHTML = '';
      var shell = makeEl('div', 'player-shell');
      var bar = makeEl('div', 'player-source-bar');
      var label = makeEl('span', 'source-label', 'Source');
      var buttons = makeEl('div', 'source-buttons');
      buttons.setAttribute('role', 'tablist');
      buttons.setAttribute('aria-label', 'Playback source');
      var status = makeEl('span', 'player-source-status', '');
      status.setAttribute('role', 'status');
      bar.appendChild(label);
      bar.appendChild(buttons);
      bar.appendChild(status);

      var notice = makeEl('div', 'player-notice hidden');
      notice.setAttribute('role', 'status');

      var frameWrap = makeEl('div', 'player-frame');
      var loading = makeEl('div', 'player-layer player-loading');
      loading.appendChild(makeEl('div', 'spinner'));
      var loadingText = makeEl('span', 'player-loading-text', '');
      loading.appendChild(loadingText);
      var error = makeEl('div', 'player-layer player-error hidden');

      frameWrap.appendChild(loading);
      frameWrap.appendChild(error);

      var nav = makeEl('div', 'player-episode-nav hidden');
      var prev = makeEl('button', 'btn btn-ghost btn-sm', '‹ Previous');
      prev.type = 'button';
      prev.setAttribute('aria-label', 'Previous episode');
      var epLabel = makeEl('span', 'episode-label', '');
      var next = makeEl('button', 'btn btn-ghost btn-sm', 'Next ›');
      next.type = 'button';
      next.setAttribute('aria-label', 'Next episode');
      prev.addEventListener('click', function () {
        if (prev.disabled) return;
        callHook('onEpisodeStep', -1);
      });
      next.addEventListener('click', function () {
        if (next.disabled) return;
        callHook('onEpisodeStep', 1);
      });
      nav.appendChild(prev);
      nav.appendChild(epLabel);
      nav.appendChild(next);

      var foot = makeEl('div', 'player-foot', '');

      shell.appendChild(bar);
      shell.appendChild(notice);
      shell.appendChild(frameWrap);
      shell.appendChild(nav);
      shell.appendChild(foot);
      mount.appendChild(shell);

      state.shell = shell;
      state.sourceButtons = buttons;
      state.statusEl = status;
      state.noticeEl = notice;
      state.frameWrap = frameWrap;
      state.loadingEl = loading;
      state.loadingText = loadingText;
      state.errorEl = error;
      state.episodeNav = nav;
      state.episodeLabel = epLabel;
      state.prevBtn = prev;
      state.nextBtn = next;
      state.footEl = foot;

      renderSourceButtons();
      updateEpisodeNav();
    }

    function renderSourceButtons() {
      if (!state.sourceButtons) return;
      state.sourceButtons.innerHTML = '';
      state.providers.forEach(function (provider) {
        var btn = makeEl('button', 'source-btn');
        btn.type = 'button';
        btn.setAttribute('role', 'tab');
        btn.dataset.provider = provider.id;
        btn.textContent = provider.name + (provider.role ? ' · ' + provider.role : '');
        if (provider.note) btn.title = provider.note;
        btn.addEventListener('click', function () {
          if (!state.provider || state.provider.id !== provider.id) {
            switchProvider(provider.id, { manual: true });
          }
        });
        state.sourceButtons.appendChild(btn);
      });
      updateSourceButtons();
    }

    function updateSourceButtons() {
      if (!state.sourceButtons) return;
      var currentId = state.provider ? state.provider.id : '';
      Array.prototype.forEach.call(state.sourceButtons.querySelectorAll('.source-btn'), function (btn) {
        var active = btn.dataset.provider === currentId;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    }

    function setStatus(text) {
      if (state.statusEl) state.statusEl.textContent = text || '';
    }

    function showNotice(text) {
      if (!state.noticeEl) return;
      if (!text) {
        state.noticeEl.classList.add('hidden');
        state.noticeEl.textContent = '';
        return;
      }
      state.noticeEl.textContent = text;
      state.noticeEl.classList.remove('hidden');
    }

    function episodeLabelText() {
      var media = state.media;
      if (!media || mediaType(media) !== 'tv') return '';
      var text = 'S' + media.season + ' E' + media.episode;
      if (media.episodeTitle) text += ' · ' + media.episodeTitle;
      return text;
    }

    function updateEpisodeNav() {
      if (!state.episodeNav) return;
      var isTv = mediaType(state.media) === 'tv';
      state.episodeNav.classList.toggle('hidden', !isTv);
      if (state.episodeLabel) state.episodeLabel.textContent = episodeLabelText();
      var bounds = state.episodeBounds;
      if (state.prevBtn) state.prevBtn.disabled = Boolean(bounds && bounds.hasPrev === false);
      if (state.nextBtn) state.nextBtn.disabled = Boolean(bounds && bounds.hasNext === false);
      if (state.footEl) {
        var provider = state.provider;
        if (!provider) state.footEl.textContent = '';
        else if (isCineSrc(provider)) state.footEl.textContent = 'CineSrc player · playback position saves automatically for Continue Watching.';
        else state.footEl.textContent = provider.name + ' fallback player · use Previous / Next to change episodes.';
      }
    }

    /* ---------------- lifecycle ---------------- */

    function clearTimers() {
      if (state.loadingTimer) { clearTimeout(state.loadingTimer); state.loadingTimer = 0; }
    }

    function rejectPending(reason) {
      state.pending.forEach(function (queue) {
        queue.forEach(function (pending) {
          clearTimeout(pending.timer);
          pending.reject(new Error(reason || 'Player closed.'));
        });
      });
      state.pending.clear();
    }

    function removeIframe() {
      clearTimers();
      if (state.iframe) {
        try { state.iframe.removeEventListener('load', onFrameLoad); } catch (e) {}
        try { state.iframe.removeEventListener('error', onFrameError); } catch (e) {}
        try { state.iframe.src = 'about:blank'; } catch (e) {}
        if (state.iframe.parentNode) state.iframe.parentNode.removeChild(state.iframe);
      }
      state.iframe = null;
      state.frameLoaded = false;
    }

    function detachMessageListener() {
      if (state.messageHandler) {
        try { global.removeEventListener('message', state.messageHandler); } catch (e) {}
        state.messageHandler = null;
      }
    }

    function teardown() {
      clearTimers();
      rejectPending('Player closed.');
      removeIframe();
      detachMessageListener();
      state.active = false;
      state.provider = null;
      state.error = null;
      state.loading = false;
      state.ready = false;
      state.ended = false;
      state.shell = null;
      state.sourceButtons = null;
      state.statusEl = null;
      state.noticeEl = null;
      state.frameWrap = null;
      state.loadingEl = null;
      state.loadingText = null;
      state.errorEl = null;
      state.episodeNav = null;
      state.episodeLabel = null;
      state.prevBtn = null;
      state.nextBtn = null;
      state.footEl = null;
      try { mount.innerHTML = ''; } catch (e) {}
    }

    function onFrameLoad() {
      if (!state.active || !state.provider) return;
      state.frameLoaded = true;
      if (!isCineSrc(state.provider)) {
        // VidSrc mirrors have no ready handshake. A completed load is the best available signal.
        clearTimers();
        var provider = state.provider;
        state.loadingTimer = setTimeout(function () {
          if (state.active && state.provider === provider && !state.ready && !state.error) markReady(provider);
        }, 250);
      }
    }

    function onFrameError() {
      if (!state.active || !state.provider) return;
      handleProviderFailure(state.provider, state.provider.name + ' could not be loaded.');
    }

    function handleMessage(event) {
      if (!state.active || !state.iframe || !state.provider || !isCineSrc(state.provider)) return;
      var protocol = P().cinesrcProtocol;
      if (event.source !== state.iframe.contentWindow) return;
      var parsed = protocol.parseEvent(event.origin, event.data, {
        expectedOrigin: protocol.EXPECTED_ORIGIN,
        source: event.source,
        expectedSource: state.iframe.contentWindow
      });
      if (!parsed.valid) return;
      var provider = state.provider;
      var type = parsed.type;
      var payload = parsed.payload || {};
      switch (type) {
        case 'cinesrc:ready':
          markReady(provider);
          break;
        case 'cinesrc:play':
          state.ended = false;
          callHook('onPlaybackState', 'play', payload, provider);
          break;
        case 'cinesrc:pause':
          flushProgress(true);
          callHook('onPlaybackState', 'pause', payload, provider);
          break;
        case 'cinesrc:loadedmetadata':
          state.latestDuration = payload.duration;
          callHook('onMetadata', { duration: payload.duration }, provider);
          break;
        case 'cinesrc:timeupdate':
          updateProgress(payload.currentTime, payload.duration, false);
          break;
        case 'cinesrc:seeking':
        case 'cinesrc:seeked':
          if (type === 'cinesrc:seeking') state.ended = false;
          if (Number.isFinite(payload.currentTime)) state.latestTime = payload.currentTime;
          if (Number.isFinite(payload.duration)) state.latestDuration = payload.duration;
          callHook('onPlaybackState', type.replace('cinesrc:', ''), payload, provider);
          break;
        case 'cinesrc:ended':
          // Remember that this playback ended so the close flush does not
          // overwrite the completed flag with a non-ended progress update.
          state.ended = true;
          flushProgress(true, { ended: true });
          callHook('onPlaybackState', 'ended', payload, provider);
          break;
        case 'cinesrc:volumechange':
          callHook('onPlaybackState', 'volumechange', payload, provider);
          break;
        case 'cinesrc:ratechange':
          callHook('onPlaybackState', 'ratechange', payload, provider);
          break;
        case 'cinesrc:nextepisode':
          handleNextEpisode(payload);
          break;
        case 'cinesrc:skipintro':
          callHook('onSkipIntro', payload, provider);
          break;
        case 'cinesrc:sourceused':
          callHook('onSourceUsed', payload, provider);
          break;
        case 'cinesrc:close':
          flushProgress(true);
          if (typeof hooks.onClose === 'function') hooks.onClose();
          else player.close();
          break;
        case 'cinesrc:error':
          handleProviderFailure(provider, payload.error || 'The stream failed to load.');
          break;
        case 'cinesrc:response':
          resolveResponse(payload.command, payload.result);
          break;
        default:
          break;
      }
    }

    function attachMessageListener() {
      detachMessageListener();
      state.messageHandler = handleMessage;
      global.addEventListener('message', state.messageHandler);
    }

    /* ---------------- playback progress ---------------- */

    function emitProgress(extra) {
      var ended = Boolean(extra && extra.ended) || state.ended;
      if (!state.dirty && !ended && !(state.latestTime > 0)) return;
      state.dirty = false;
      state.lastSaveAt = Date.now();
      callHook('onProgress', {
        currentTime: state.latestTime,
        duration: state.latestDuration,
        ended: ended,
        media: Object.assign({}, state.media),
        provider: state.provider ? state.provider.id : ''
      });
    }

    function updateProgress(currentTime, duration, force, extra) {
      if (Number.isFinite(currentTime)) state.latestTime = Math.max(0, currentTime);
      if (Number.isFinite(duration)) state.latestDuration = Math.max(0, duration);
      state.dirty = true;
      var now = Date.now();
      if (force || now - state.lastSaveAt >= 4000) emitProgress(extra);
      else if (extra && extra.ended) emitProgress(extra);
    }

    function flushProgress(force, extra) {
      if (!state.provider || !isCineSrc(state.provider)) return;
      if (force) {
        if (state.dirty || (extra && extra.ended) || state.latestTime > 0) {
          state.dirty = true;
          emitProgress(extra);
        }
      }
    }

    /* ---------------- provider mount / fallback ---------------- */

    function markReady(provider) {
      if (!state.active || state.provider !== provider) return;
      clearTimers();
      state.loading = false;
      state.ready = true;
      state.error = null;
      if (state.loadingEl) state.loadingEl.classList.add('hidden');
      if (state.errorEl) state.errorEl.classList.add('hidden');
      setStatus(provider.name + ' ready');
      showNotice('');
      updateEpisodeNav();
      callHook('onReady', provider, state.media);
      if (isCineSrc(provider)) {
        var prefs = state.prefs || {};
        if (prefs.volume != null && Number.isFinite(Number(prefs.volume))) player.setVolume(Number(prefs.volume)).catch(function () {});
        if (typeof prefs.muted === 'boolean') player.setMuted(prefs.muted).catch(function () {});
        if (prefs.playbackRate != null && Number.isFinite(Number(prefs.playbackRate)) && Number(prefs.playbackRate) !== 1) {
          player.setPlaybackRate(Number(prefs.playbackRate)).catch(function () {});
        }
      }
    }

    function retryCurrent() {
      if (!state.active || !state.provider) return;
      var provider = state.provider;
      state.tried = new Set();
      showNotice('');
      mountProvider(provider, { resumeTime: state.resumeTime });
    }

    function showErrorLayer(reason) {
      if (!state.errorEl) return;
      var provider = state.provider;
      var errorEl = state.errorEl;
      errorEl.innerHTML = '';
      errorEl.appendChild(makeEl('h3', '', 'Playback could not start'));
      errorEl.appendChild(makeEl('p', '', reason || 'The source did not load.'));
      var row = makeEl('div', 'player-layer-actions');
      var retryBtn = makeEl('button', 'btn btn-primary btn-sm', '↻ Try again');
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', retryCurrent);
      row.appendChild(retryBtn);
      state.providers.forEach(function (entry) {
        if (provider && entry.id === provider.id) return;
        var btn = makeEl('button', 'btn btn-ghost btn-sm', 'Use ' + entry.name);
        btn.type = 'button';
        btn.dataset.provider = entry.id;
        btn.addEventListener('click', function () { switchProvider(entry.id, { manual: true }); });
        row.appendChild(btn);
      });
      var closeBtn = makeEl('button', 'btn btn-ghost btn-sm', 'Close');
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', function () {
        if (typeof hooks.onClose === 'function') hooks.onClose();
        else player.close();
      });
      row.appendChild(closeBtn);
      errorEl.appendChild(row);
      errorEl.appendChild(makeEl('p', 'player-error-hint', 'If the embed keeps failing, try another source above or switch off automatic fallback in settings.'));
      errorEl.classList.remove('hidden');
      if (state.loadingEl) state.loadingEl.classList.add('hidden');
    }

    function handleProviderFailure(provider, reason) {
      if (!state.active || !state.provider || state.provider !== provider) return;
      clearTimers();
      flushProgress(true);
      state.loading = false;
      state.ready = false;
      state.error = reason || 'The source failed.';
      removeIframe();
      setStatus(provider.name + ' failed');
      callHook('onError', provider, state.error);
      var next = null;
      if (state.prefs.autoFallback !== false) {
        for (var i = 0; i < state.providers.length; i++) {
          var candidate = state.providers[i];
          if (state.blocked[candidate.id]) continue;
          if (!state.tried.has(candidate.id)) { next = candidate; break; }
        }
      }
      if (next) {
        var notice = provider.name + ' did not load. Switched to ' + next.name + '.';
        showNotice(notice);
        callHook('onFallback', provider, next, state.error);
        mountProvider(next, { resumeTime: state.resumeTime, fallback: true });
        return;
      }
      showErrorLayer(state.error);
      setStatus('All sources failed');
      updateSourceButtons();
    }

    function mountProvider(provider, options) {
      var mountOpts = options || {};
      if (!state.active || !provider) return;
      if (!supports(provider, mediaType(state.media))) {
        handleProviderFailure(provider, provider.name + ' does not support this media type.');
        return;
      }
      clearTimers();
      rejectPending('Source changed.');
      removeIframe();
      state.provider = provider;
      state.tried.add(provider.id);
      state.ready = false;
      state.loading = true;
      state.frameLoaded = false;
      state.error = null;
      state.latestTime = 0;
      state.latestDuration = 0;
      state.lastSaveAt = 0;
      state.dirty = false;
      state.ended = false;
      if (state.errorEl) { state.errorEl.classList.add('hidden'); state.errorEl.innerHTML = ''; }
      if (state.loadingEl) state.loadingEl.classList.remove('hidden');
      if (state.loadingText) state.loadingText.textContent = 'Connecting to ' + provider.name + '…';
      if (!mountOpts.fallback) showNotice('');
      setStatus('Loading ' + provider.name + '…');
      updateSourceButtons();

      var resumeAt = mountOpts.resumeTime != null ? mountOpts.resumeTime : state.resumeTime;
      var url;
      try {
        url = P().buildPlaybackUrl(provider, {
          type: mediaType(state.media),
          tmdbId: state.media.tmdbId,
          season: state.media.season,
          episode: state.media.episode,
          resumeAt: resumeAt
        }, state.prefs || {});
      } catch (error) {
        handleProviderFailure(provider, error.message || 'Could not build the playback URL.');
        return;
      }

      var frame = document.createElement('iframe');
      frame.className = 'player-iframe';
      frame.id = 'anixPlayerFrame';
      frame.title = (state.media.title || 'Video') + ' player';
      frame.setAttribute('width', '100%');
      frame.setAttribute('height', '100%');
      frame.setAttribute('allow', 'autoplay; fullscreen; picture-in-picture');
      frame.setAttribute('allowfullscreen', '');
      frame.setAttribute('frameborder', '0');
      frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      frame.setAttribute('loading', 'lazy');
      frame.dataset.provider = provider.id;
      frame.src = url;
      frame.addEventListener('load', onFrameLoad);
      frame.addEventListener('error', onFrameError);
      state.iframe = frame;
      if (state.frameWrap) state.frameWrap.insertBefore(frame, state.frameWrap.firstChild);

      var timeoutMs = isCineSrc(provider)
        ? (Number(appConfig().readyTimeoutMs) || 15000)
        : (Number(appConfig().fallbackTimeoutMs) || 20000);
      state.loadingTimer = setTimeout(function () {
        if (!state.active || state.provider !== provider || state.ready || state.error) return;
        handleProviderFailure(provider, provider.name + ' did not respond in time.');
      }, timeoutMs);
      updateEpisodeNav();
      callHook('onProviderChange', provider, state.media, { fallback: Boolean(mountOpts.fallback) });
    }

    function chooseProvider(providerId) {
      for (var i = 0; i < state.providers.length; i++) {
        if (state.providers[i].id === providerId) return state.providers[i];
      }
      return null;
    }

    function switchProvider(providerId, switchOpts) {
      var o = switchOpts || {};
      if (!state.active) return false;
      var provider = chooseProvider(providerId);
      if (!provider) return false;
      if (state.provider && state.provider.id === provider.id && !o.force) return false;
      if (state.blocked[provider.id] && !o.force) {
        showNotice(provider.name + ' failed its last availability check. Re-check providers in settings.');
        return false;
      }
      flushProgress(true);
      state.tried = new Set([provider.id]);
      showNotice('');
      if (o.resumeTime != null) state.resumeTime = Number(o.resumeTime) || 0;
      state.latestTime = 0;
      state.latestDuration = 0;
      state.dirty = false;
      state.ended = false;
      state.error = null;
      mountProvider(provider, { resumeTime: state.resumeTime });
      if (o.manual) callHook('onPreferredProvider', provider.id);
      return true;
    }

    function loadMedia(media, loadOpts) {
      var o = loadOpts || {};
      if (!state.active || !media) return;
      flushProgress(true);
      var type = mediaType(media);
      state.media = {
        type: type,
        mediaType: type,
        tmdbId: Number(media.tmdbId),
        title: String(media.title || ''),
        poster: String(media.poster || ''),
        backdrop: String(media.backdrop || ''),
        year: String(media.year || ''),
        season: type === 'tv' ? Number(media.season) : null,
        episode: type === 'tv' ? Number(media.episode) : null,
        episodeTitle: String(media.episodeTitle || '')
      };
      state.resumeTime = Number(o.resumeTime) || 0;
      state.tried = new Set();
      state.latestTime = 0;
      state.latestDuration = 0;
      state.dirty = false;
      state.episodeBounds = null;
      var provider = state.provider && chooseProvider(state.provider.id) ? state.provider : state.providers[0];
      if (!provider) return;
      showNotice('');
      mountProvider(provider, { resumeTime: state.resumeTime });
    }

    function handleNextEpisode(payload) {
      if (!state.media || mediaType(state.media) !== 'tv') return;
      var previous = { season: state.media.season, episode: state.media.episode };
      state.media.season = payload.season;
      state.media.episode = payload.episode;
      state.media.episodeTitle = '';
      state.resumeTime = 0;
      state.latestTime = 0;
      state.latestDuration = 0;
      state.dirty = false;
      state.ended = false;
      state.lastSaveAt = 0;
      // IMPORTANT: never replace or reload the iframe here. CineSrc already
      // navigated internally; replacing the iframe would restart the player.
      updateEpisodeNav();
      callHook('onNextEpisode', {
        season: payload.season,
        episode: payload.episode,
        internalNavigation: payload.internalNavigation,
        source: payload.source,
        previous: previous,
        media: Object.assign({}, state.media)
      }, state.provider);
    }

    /* ---------------- CineSrc commands ---------------- */

    function sendCommand(command, args) {
      if (!state.active || !state.iframe || !state.provider || !isCineSrc(state.provider)) {
        return Promise.reject(new Error('CineSrc is not the active player.'));
      }
      var protocol = P().cinesrcProtocol;
      var message;
      try { message = protocol.buildCommand(command, args); }
      catch (error) { return Promise.reject(error); }
      var targetOrigin = protocol.EXPECTED_ORIGIN;
      var contentWindow = state.iframe.contentWindow;
      if (!contentWindow) return Promise.reject(new Error('Player frame is not ready.'));
      try { contentWindow.postMessage(message, targetOrigin); }
      catch (error) { return Promise.reject(error); }
      if (protocol.GETTERS.indexOf(command) === -1) return Promise.resolve();
      return new Promise(function (resolve, reject) {
        var queue = state.pending.get(command) || [];
        var pending = { resolve: resolve, reject: reject, timer: 0 };
        pending.timer = setTimeout(function () {
          var current = state.pending.get(command) || [];
          var index = current.indexOf(pending);
          if (index >= 0) current.splice(index, 1);
          if (current.length) state.pending.set(command, current); else state.pending.delete(command);
          reject(new Error('CineSrc did not answer ' + command + '.'));
        }, 4000);
        queue.push(pending);
        state.pending.set(command, queue);
      });
    }

    function resolveResponse(command, result) {
      var queue = state.pending.get(command);
      if (queue && queue.length) {
        var pending = queue.shift();
        if (queue.length) state.pending.set(command, queue); else state.pending.delete(command);
        clearTimeout(pending.timer);
        pending.resolve(result);
      }
      callHook('onCommandResponse', { command: command, result: result });
    }

    var player = {
      open: function (openOpts) {
        var o = openOpts || {};
        if (state.active) {
          flushProgress(true);
          teardown();
        }
        var list = providerList(o.providers || (P() ? P().embedProviders() : []));
        if (!list.length) throw new Error('No playback providers are enabled.');
        var media = o.media || {};
        var type = mediaType(media);
        list = list.filter(function (provider) { return supports(provider, type); });
        if (!list.length) throw new Error('No playback provider supports this media type.');
        state.media = {
          type: type,
          mediaType: type,
          tmdbId: Number(media.tmdbId),
          title: String(media.title || ''),
          poster: String(media.poster || ''),
          backdrop: String(media.backdrop || ''),
          year: String(media.year || ''),
          season: type === 'tv' ? Number(media.season) : null,
          episode: type === 'tv' ? Number(media.episode) : null,
          episodeTitle: String(media.episodeTitle || '')
        };
        state.providers = list;
        state.prefs = o.prefs || {};
        state.resumeTime = Number(o.resumeTime) || 0;
        state.tried = new Set();
        state.active = true;
        state.error = null;
        state.loading = false;
        state.ready = false;
        state.latestTime = 0;
        state.latestDuration = 0;
        state.lastSaveAt = 0;
        state.dirty = false;
        state.ended = false;
        state.episodeBounds = o.episodeBounds || null;
        state.pending = new Map();
        state.blocked = {};
        (Array.isArray(o.blockedProviders) ? o.blockedProviders : []).forEach(function (id) {
          if (id) state.blocked[String(id)] = true;
        });
        var wanted = o.providerId || state.prefs.preferredProvider || '';
        var provider = chooseProvider(wanted);
        if (!provider || state.blocked[provider.id]) {
          provider = null;
          for (var i = 0; i < list.length; i++) {
            if (!state.blocked[list[i].id]) { provider = list[i]; break; }
          }
        }
        if (!provider) throw new Error('All playback providers failed their last availability check. Run diagnostics or re-check providers in settings.');
        buildShell();
        attachMessageListener();
        updateEpisodeNav();
        mountProvider(provider, { resumeTime: state.resumeTime });
        return player;
      },
      close: function () {
        if (!state.active) { try { mount.innerHTML = ''; } catch (e) {} return; }
        flushProgress(true);
        teardown();
      },
      destroy: function () {
        if (state.active) player.close();
        else teardown();
      },
      switchProvider: switchProvider,
      loadMedia: loadMedia,
      sendCommand: sendCommand,
      play: function () { return sendCommand('play', []); },
      pause: function () { return sendCommand('pause', []); },
      seek: function (time) { return sendCommand('seek', [time]); },
      setVolume: function (volume) { return sendCommand('setVolume', [volume]); },
      setMuted: function (muted) { return sendCommand('setMuted', [muted]); },
      setPlaybackRate: function (rate) { return sendCommand('setPlaybackRate', [rate]); },
      getCurrentTime: function () { return sendCommand('getCurrentTime', []); },
      getDuration: function () { return sendCommand('getDuration', []); },
      getVolume: function () { return sendCommand('getVolume', []); },
      getMuted: function () { return sendCommand('getMuted', []); },
      getPaused: function () { return sendCommand('getPaused', []); },
      getPlaybackRate: function () { return sendCommand('getPlaybackRate', []); },
      setEpisodeInfo: function (info) {
        if (!state.media || !info) return;
        if (info.season != null) state.media.season = Number(info.season);
        if (info.episode != null) state.media.episode = Number(info.episode);
        if (info.name != null) state.media.episodeTitle = String(info.name);
        updateEpisodeNav();
      },
      setEpisodeBounds: function (bounds) {
        state.episodeBounds = bounds && typeof bounds === 'object' ? bounds : null;
        updateEpisodeNav();
      },
      setResumeTime: function (seconds) {
        var value = Number(seconds);
        if (Number.isFinite(value) && value >= 0) state.resumeTime = value;
      },
      getState: function () {
        return {
          active: state.active,
          providerId: state.provider ? state.provider.id : '',
          protocol: state.provider ? state.provider.protocol : '',
          media: state.media ? Object.assign({}, state.media) : null,
          iframeCount: mount.querySelectorAll('iframe').length,
          iframeSrc: state.iframe ? state.iframe.src : '',
          loading: state.loading,
          ready: state.ready,
          error: state.error,
          tried: Array.from(state.tried),
          blocked: Object.keys(state.blocked)
        };
      },
      getIframe: function () { return state.iframe; },
      isActive: function () { return state.active; }
    };

    return player;
  }

  global.AnixPlayer = {
    create: create,
    sourceId: function () { return ++SOURCE_ID; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
