/* Anix on-device storage (IndexedDB).
 *
 * Stores: meta, watchlist, favourites, progress, history, ratings.
 * - All user data stays in this browser.
 * - Database version 2 adds the ratings store and upgrades version 1 in place
 *   without touching existing watchlist, favourites, progress or history rows.
 * - Preferences include the CineSrc lastserver, autoplay, volume, quality,
 *   preferred provider and other player settings.
 * - Search history lives in the meta store (bounded, newest first).
 * - Legacy Anix v1 localStorage data is migrated safely:
 *     * legacy keys are never deleted during migration,
 *     * a full backup (raw legacy values + a snapshot of v2 stores) is saved
 *       before any write,
 *     * rollback removes only records created by the migration and restores
 *       the snapshot and the original legacy values.
 */
(function (global) {
  'use strict';

  var DB_NAME = 'anix.v2.db';
  var DB_VERSION = 2;
  var STORES = ['meta', 'watchlist', 'favourites', 'progress', 'history', 'ratings'];
  var USER_STORES = ['watchlist', 'favourites', 'progress', 'history', 'ratings'];
  var MAX_PROGRESS = 80;
  var MAX_HISTORY = 80;
  var MAX_SEARCH_HISTORY = 10;
  var RATING_MIN = 1;
  var RATING_MAX = 10;

  var LEGACY_KEYS = {
    favourites: 'anix.v1.favourites',
    progress: 'anix.v1.progress',
    history: 'anix.v1.history',
    driveLibrary: 'anix.v1.driveLibrary',
    driveClientId: 'anix.v1.driveClientId',
    driveSource: 'anix.v1.driveSource',
    driveWasConnected: 'anix.v1.driveWasConnected'
  };

  var DEFAULT_PREFS = {
    preferredProvider: 'cinesrc',
    autoFallback: true,
    autoplay: true,
    muted: false,
    volume: 0.8,
    playbackRate: 1,
    seek: 10,
    color: '#e50914',
    controls: true,
    back: 'close',
    autonext: true,
    autoskip: false,
    prioritize: false,
    continueprompt: true,
    quality: '1080',
    febbox: '',
    lastserver: '',
    subtitles: false
  };

  var db = null;
  var openPromise = null;

  function safeStorage() {
    try { return global.localStorage || null; } catch (e) { return null; }
  }

  function open() {
    if (db) return Promise.resolve(db);
    if (openPromise) return openPromise;
    openPromise = new Promise(function (resolve, reject) {
      var idb = global.indexedDB;
      if (!idb || typeof idb.open !== 'function') {
        openPromise = null;
        reject(new Error('IndexedDB is not available in this browser.'));
        return;
      }
      var request;
      try { request = idb.open(DB_NAME, DB_VERSION); }
      catch (e) { openPromise = null; reject(e); return; }
      request.onupgradeneeded = function () {
        var database = request.result;
        STORES.forEach(function (name) {
          if (!database.objectStoreNames.contains(name)) {
            database.createObjectStore(name, { keyPath: 'key' });
          }
        });
      };
      request.onsuccess = function () {
        db = request.result;
        try {
          db.onversionchange = function () {
            try { db.close(); } catch (e) {}
            db = null;
            openPromise = null;
          };
        } catch (e) {}
        resolve(db);
      };
      request.onerror = function () {
        openPromise = null;
        reject(request.error || new Error('Could not open local storage.'));
      };
      request.onblocked = function () {
        openPromise = null;
        reject(new Error('Local storage upgrade is blocked by another tab.'));
      };
    });
    return openPromise;
  }

  function close() {
    if (db) { try { db.close(); } catch (e) {} }
    db = null;
    openPromise = null;
    return Promise.resolve();
  }

  function readOp(name, fn) {
    return open().then(function (database) {
      return new Promise(function (resolve, reject) {
        var tx;
        try { tx = database.transaction(name, 'readonly'); }
        catch (e) { reject(e); return; }
        var result;
        tx.oncomplete = function () { resolve(result); };
        tx.onerror = function () { reject(tx.error || new Error('Storage read failed.')); };
        tx.onabort = function () { reject(tx.error || new Error('Storage read was aborted.')); };
        try {
          var request = fn(tx.objectStore(name));
          if (request) request.onsuccess = function () { result = request.result; };
        } catch (e) {
          try { tx.abort(); } catch (e2) {}
          reject(e);
        }
      });
    });
  }

  function writeOp(name, fn) {
    return open().then(function (database) {
      return new Promise(function (resolve, reject) {
        var tx;
        try { tx = database.transaction(name, 'readwrite'); }
        catch (e) { reject(e); return; }
        var result;
        tx.oncomplete = function () { resolve(result); };
        tx.onerror = function () { reject(tx.error || new Error('Storage write failed.')); };
        tx.onabort = function () { reject(tx.error || new Error('Storage write was aborted.')); };
        try {
          var request = fn(tx.objectStore(name));
          if (request) request.onsuccess = function () { result = request.result; };
        } catch (e) {
          try { tx.abort(); } catch (e2) {}
          reject(e);
        }
      });
    });
  }

  function getAll(name) {
    return readOp(name, function (store) { return store.getAll(); }).then(function (rows) {
      return Array.isArray(rows) ? rows : [];
    });
  }

  function getOne(name, key) {
    return readOp(name, function (store) { return store.get(key); }).then(function (row) { return row == null ? null : row; });
  }

  function putOne(name, value) {
    return writeOp(name, function (store) { return store.put(value); }).then(function () { return value; });
  }

  function deleteOne(name, key) {
    return writeOp(name, function (store) { return store.delete(key); }).then(function () { return true; });
  }

  function clearStore(name) {
    return writeOp(name, function (store) { return store.clear(); }).then(function () { return true; });
  }

  /* ---------------- meta + preferences ---------------- */

  function getMeta(key) {
    return getOne('meta', key).then(function (row) { return row ? row.value : undefined; });
  }

  function setMeta(key, value) {
    return putOne('meta', { key: key, value: value }).then(function () { return value; });
  }

  function getPrefs() {
    return getMeta('prefs').then(function (saved) {
      var out = {};
      Object.keys(DEFAULT_PREFS).forEach(function (key) { out[key] = DEFAULT_PREFS[key]; });
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        Object.keys(saved).forEach(function (key) {
          if (Object.prototype.hasOwnProperty.call(DEFAULT_PREFS, key) && saved[key] !== undefined) out[key] = saved[key];
        });
      }
      return out;
    });
  }

  function setPrefs(patch) {
    return getPrefs().then(function (current) {
      var next = {};
      Object.keys(current).forEach(function (key) { next[key] = current[key]; });
      if (patch && typeof patch === 'object') {
        Object.keys(patch).forEach(function (key) {
          if (Object.prototype.hasOwnProperty.call(DEFAULT_PREFS, key) && patch[key] !== undefined) next[key] = patch[key];
        });
      }
      return setMeta('prefs', next).then(function () { return next; });
    });
  }

  /* ---------------- list helpers ---------------- */

  function itemKey(item) {
    if (!item) return '';
    if (item.legacy && item.legacyKey) return 'legacy:' + String(item.legacyKey);
    if (item.key) return String(item.key);
    if (item.mediaType && item.tmdbId != null) return item.mediaType + ':' + item.tmdbId;
    return '';
  }

  function normalizeMediaType(value, fallback) {
    return value === 'tv' || value === 'movie' ? value : (fallback || 'movie');
  }

  function normalizeListRecord(item, extra) {
    var key = itemKey(item);
    if (!key) throw new Error('A title key is required.');
    var out = {
      key: key,
      mediaType: normalizeMediaType(item.mediaType, 'movie'),
      tmdbId: item.tmdbId != null && Number.isFinite(Number(item.tmdbId)) ? Number(item.tmdbId) : null,
      title: String(item.title || 'Untitled'),
      poster: String(item.poster || ''),
      backdrop: String(item.backdrop || ''),
      overview: String(item.overview || ''),
      year: String(item.year || ''),
      rating: Number(item.rating) || 0,
      addedAt: Number(item.addedAt) || Date.now()
    };
    if (item.legacy) {
      out.legacy = true;
      out.legacyKey = String(item.legacyKey || key.replace(/^legacy:/, ''));
    }
    if (extra) {
      Object.keys(extra).forEach(function (k) { if (extra[k] !== undefined) out[k] = extra[k]; });
    }
    return out;
  }

  function listName(name) {
    if (name !== 'watchlist' && name !== 'favourites') throw new Error('Unknown list.');
    return name;
  }

  function listItems(name) {
    return getAll(listName(name)).then(function (rows) {
      return rows.filter(function (row) { return row && typeof row === 'object' && row.key; })
        .sort(function (a, b) { return (b.addedAt || 0) - (a.addedAt || 0); });
    });
  }

  function isInList(name, key) {
    return getOne(listName(name), key).then(function (row) { return Boolean(row); });
  }

  function toggleList(name, item) {
    if (name !== 'watchlist' && name !== 'favourites') return Promise.reject(new Error('Unknown list.'));
    var storeName = name;
    var key = itemKey(item);
    if (!key) return Promise.reject(new Error('This title cannot be saved.'));
    return getOne(storeName, key).then(function (existing) {
      if (existing) {
        return deleteOne(storeName, key).then(function () { return { added: false, key: key }; });
      }
      return putOne(storeName, normalizeListRecord(item)).then(function () { return { added: true, key: key }; });
    });
  }

  function removeFromList(name, key) {
    if (name !== 'watchlist' && name !== 'favourites') return Promise.reject(new Error('Unknown list.'));
    return deleteOne(name, key).then(function () { return { removed: true, key: key }; });
  }

  /* ---------------- progress (Continue Watching) ---------------- */

  function progressKey(entry) {
    if (!entry) return '';
    if (entry.key) return String(entry.key);
    if (entry.mediaType === 'tv') return 'tv:' + entry.tmdbId + ':s' + entry.season + ':e' + entry.episode;
    if (entry.legacy && entry.legacyKey) return 'legacy:' + entry.legacyKey;
    return 'movie:' + entry.tmdbId;
  }

  function isFinished(currentTime, duration, flag) {
    if (flag) return true;
    if (!duration || duration <= 0) return false;
    return currentTime >= duration - 5 && currentTime / duration >= 0.9;
  }

  function normalizeProgress(entry, existing) {
    var key = progressKey(entry);
    if (!key) throw new Error('Progress key is required.');
    var base = existing || {};
    var currentTime = Number(entry.currentTime != null ? entry.currentTime : entry.position);
    if (!Number.isFinite(currentTime) || currentTime < 0) currentTime = 0;
    var duration = Number(entry.duration != null ? entry.duration : base.duration);
    if (!Number.isFinite(duration) || duration < 0) duration = 0;
    var completed = isFinished(currentTime, duration, Boolean(entry.completed || entry.ended));
    var pick = function (name, fallback) {
      return entry[name] != null && entry[name] !== '' ? entry[name] : (base[name] != null ? base[name] : fallback);
    };
    var out = {
      key: key,
      mediaType: normalizeMediaType(entry.mediaType != null ? entry.mediaType : base.mediaType, 'movie'),
      tmdbId: entry.tmdbId != null ? Number(entry.tmdbId) : (base.tmdbId != null ? Number(base.tmdbId) : null),
      season: entry.season != null ? Number(entry.season) : (base.season != null ? Number(base.season) : null),
      episode: entry.episode != null ? Number(entry.episode) : (base.episode != null ? Number(base.episode) : null),
      title: String(pick('title', 'Untitled')),
      poster: String(pick('poster', '')),
      backdrop: String(pick('backdrop', '')),
      year: String(pick('year', '')),
      episodeTitle: String(pick('episodeTitle', '')),
      currentTime: Math.round(currentTime * 100) / 100,
      duration: Math.round(duration * 100) / 100,
      completed: completed,
      updatedAt: Number(entry.updatedAt) || Date.now()
    };
    if (entry.legacy || base.legacy) {
      out.legacy = true;
      out.legacyKey = String(entry.legacyKey || base.legacyKey || key.replace(/^legacy:/, ''));
    }
    return out;
  }

  function pruneProgress() {
    return getAll('progress').then(function (rows) {
      if (rows.length <= MAX_PROGRESS) return;
      rows.sort(function (a, b) {
        if (Boolean(a.completed) !== Boolean(b.completed)) return a.completed ? -1 : 1;
        return (a.updatedAt || 0) - (b.updatedAt || 0);
      });
      var extra = rows.slice(0, rows.length - MAX_PROGRESS);
      return extra.reduce(function (chain, row) {
        return chain.then(function () { return deleteOne('progress', row.key); });
      }, Promise.resolve());
    });
  }

  function saveProgress(entry) {
    if (!entry) return Promise.resolve(null);
    var key = progressKey(entry);
    if (!key) return Promise.resolve(null);
    return getOne('progress', key).then(function (existing) {
      var rawTime = Number(entry.currentTime != null ? entry.currentTime : entry.position);
      var rawDuration = Number(entry.duration != null ? entry.duration : (existing && existing.duration));
      var finishedFlag = Boolean(entry.completed || entry.ended);
      // Avoid creating noise records for a play that has not really started.
      if (!existing && !finishedFlag && !(rawTime >= 2)) return null;
      // If a position is saved without a duration, keep the previous duration.
      var merged = Object.assign({}, entry);
      if (!merged.duration && existing && existing.duration) merged.duration = existing.duration;
      if (!Number.isFinite(rawDuration) || rawDuration <= 0) delete merged.duration;
      var record = normalizeProgress(merged, existing);
      return putOne('progress', record).then(function () {
        return pruneProgress().then(function () { return record; });
      });
    });
  }

  function getProgress(key) {
    return getOne('progress', key);
  }

  function continueWatching() {
    return getAll('progress').then(function (rows) {
      return rows.filter(function (row) {
        if (row.completed) return false;
        var time = Number(row.currentTime) || 0;
        var duration = Number(row.duration) || 0;
        if (time <= 5) return false;
        if (duration > 0 && time >= duration - 10) return false;
        return true;
      }).sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    });
  }

  function removeProgress(key) {
    return deleteOne('progress', key).then(function () { return true; });
  }

  /* ---------------- history ---------------- */

  function normalizeHistoryRecord(entry, existing) {
    var key = itemKey(entry);
    if (!key) throw new Error('History key is required.');
    var base = existing || {};
    var pick = function (name, fallback) {
      return entry[name] != null && entry[name] !== '' ? entry[name] : (base[name] != null ? base[name] : fallback);
    };
    var out = {
      key: key,
      mediaType: normalizeMediaType(entry.mediaType != null ? entry.mediaType : base.mediaType, 'movie'),
      tmdbId: entry.tmdbId != null ? Number(entry.tmdbId) : (base.tmdbId != null ? Number(base.tmdbId) : null),
      title: String(pick('title', 'Untitled')),
      poster: String(pick('poster', '')),
      backdrop: String(pick('backdrop', '')),
      year: String(pick('year', '')),
      rating: Number(pick('rating', 0)) || 0,
      subtitle: String(pick('subtitle', '')),
      watchedAt: Number(entry.watchedAt) || Date.now()
    };
    var episode = entry.episode != null ? entry.episode : base.episode;
    if (episode && typeof episode === 'object') {
      out.episode = {
        season: Number(episode.season) || 0,
        episode: Number(episode.episode) || 0,
        name: String(episode.name || '')
      };
    }
    if (entry.legacy || base.legacy) {
      out.legacy = true;
      out.legacyKey = String(entry.legacyKey || base.legacyKey || key.replace(/^legacy:/, ''));
    }
    return out;
  }

  function pruneHistory() {
    return getAll('history').then(function (rows) {
      if (rows.length <= MAX_HISTORY) return;
      rows.sort(function (a, b) { return (a.watchedAt || 0) - (b.watchedAt || 0); });
      var extra = rows.slice(0, rows.length - MAX_HISTORY);
      return extra.reduce(function (chain, row) {
        return chain.then(function () { return deleteOne('history', row.key); });
      }, Promise.resolve());
    });
  }

  function addHistory(entry) {
    if (!entry) return Promise.resolve(null);
    var key = itemKey(entry);
    if (!key) return Promise.resolve(null);
    return getOne('history', key).then(function (existing) {
      var record = normalizeHistoryRecord(entry, existing);
      return putOne('history', record).then(function () {
        return pruneHistory().then(function () { return record; });
      });
    });
  }

  function historyItems() {
    return getAll('history').then(function (rows) {
      return rows.filter(function (row) { return row && typeof row === 'object' && row.key; })
        .sort(function (a, b) { return (b.watchedAt || 0) - (a.watchedAt || 0); });
    });
  }

  /* ---------------- personal ratings (1-10) ---------------- */

  function normalizeRatingScore(value) {
    var num = Number(value);
    if (!Number.isFinite(num)) return 0;
    num = Math.round(num);
    return num >= RATING_MIN && num <= RATING_MAX ? num : 0;
  }

  function buildRatingRecord(item, score) {
    var key = itemKey(item);
    if (!key) throw new Error('A title key is required.');
    if (item.legacy || String(key).indexOf('legacy:') === 0) throw new Error('Legacy items cannot be rated.');
    var value = normalizeRatingScore(score);
    if (!value) throw new Error('Rating must be a whole number from 1 to 10.');
    return {
      key: key,
      mediaType: normalizeMediaType(item.mediaType, 'movie'),
      tmdbId: item.tmdbId != null && Number.isFinite(Number(item.tmdbId)) ? Number(item.tmdbId) : null,
      title: String(item.title || 'Untitled'),
      poster: String(item.poster || ''),
      backdrop: String(item.backdrop || ''),
      year: String(item.year || ''),
      score: value,
      ratedAt: Date.now()
    };
  }

  function setRating(item, score) {
    var record;
    try { record = buildRatingRecord(item || {}, score); }
    catch (error) { return Promise.reject(error); }
    return putOne('ratings', record).then(function () { return record; });
  }

  function getRating(key) {
    if (!key) return Promise.resolve(null);
    return getOne('ratings', String(key)).then(function (row) {
      if (!row || typeof row !== 'object') return null;
      var score = normalizeRatingScore(row.score);
      if (!score) return null;
      return Object.assign({}, row, { score: score });
    });
  }

  function removeRating(key) {
    if (!key) return Promise.resolve({ removed: false, key: '' });
    return deleteOne('ratings', String(key)).then(function () { return { removed: true, key: String(key) }; });
  }

  function ratingsItems() {
    return getAll('ratings').then(function (rows) {
      return rows.filter(function (row) {
        return row && typeof row === 'object' && row.key && normalizeRatingScore(row.score) > 0;
      }).map(function (row) {
        return Object.assign({}, row, { score: normalizeRatingScore(row.score), ratedAt: Number(row.ratedAt) || 0 });
      }).sort(function (a, b) { return (b.ratedAt || 0) - (a.ratedAt || 0); });
    });
  }

  /* ---------------- search history ---------------- */

  function normalizeSearchQuery(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, 100);
  }

  function searchHistory() {
    return getMeta('searchHistory').then(function (saved) {
      if (!Array.isArray(saved)) return [];
      var seen = new Set();
      var out = [];
      saved.forEach(function (entry) {
        var query = normalizeSearchQuery(entry);
        if (!query) return;
        var lower = query.toLowerCase();
        if (seen.has(lower)) return;
        seen.add(lower);
        out.push(query);
      });
      return out.slice(0, MAX_SEARCH_HISTORY);
    });
  }

  function addSearchHistory(query) {
    var clean = normalizeSearchQuery(query);
    if (!clean) return searchHistory();
    return searchHistory().then(function (list) {
      var lower = clean.toLowerCase();
      var next = [clean].concat(list.filter(function (entry) { return entry.toLowerCase() !== lower; })).slice(0, MAX_SEARCH_HISTORY);
      return setMeta('searchHistory', next).then(function () { return next; });
    });
  }

  function clearSearchHistory() {
    return setMeta('searchHistory', []).then(function () { return []; });
  }

  function removeHistory(key) {
    return deleteOne('history', key).then(function () { return true; });
  }

  function clearHistory() {
    return clearStore('history');
  }

  /* ---------------- legacy migration + rollback ---------------- */

  function parseLegacyValue(raw) {
    if (raw == null) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  function readLegacyRaw() {
    var storage = safeStorage();
    var raw = {};
    if (!storage) return raw;
    Object.keys(LEGACY_KEYS).forEach(function (name) {
      try {
        var value = storage.getItem(LEGACY_KEYS[name]);
        if (value != null) raw[name] = value;
      } catch (e) {}
    });
    return raw;
  }

  function convertLegacyFavourites(raw, migrationId) {
    var list = parseLegacyValue(raw.favourites);
    if (!Array.isArray(list)) return [];
    var out = [];
    list.forEach(function (entry) {
      if (!entry || typeof entry !== 'object') return;
      var legacyKey = String(entry.key || '');
      if (!legacyKey) return;
      var item = entry.item && typeof entry.item === 'object' ? entry.item : entry;
      var kind = String(entry.kind || item.kind || '');
      var mediaType = kind === 'tv' || kind === 'show' ? 'tv' : 'movie';
      var title = String(item.title || item.name || legacyKey);
      out.push({
        key: 'legacy:' + legacyKey,
        legacy: true,
        legacyKey: legacyKey,
        legacyKind: kind || 'film',
        mediaType: mediaType,
        tmdbId: null,
        title: title,
        poster: String(item.thumb || item.poster || item.image || ''),
        backdrop: String(item.backdrop || ''),
        overview: String(item.desc || item.summary || item.overview || ''),
        year: String(item.year || ''),
        rating: Number(item.rating) || 0,
        addedAt: Number(entry.addedAt) || Date.now(),
        migrationId: migrationId
      });
    });
    return out;
  }

  function convertLegacyHistory(raw, migrationId) {
    var list = parseLegacyValue(raw.history);
    if (!Array.isArray(list)) return [];
    var out = [];
    list.forEach(function (entry) {
      if (!entry || typeof entry !== 'object') return;
      var legacyKey = String(entry.key || '');
      if (!legacyKey) return;
      var kind = String(entry.kind || 'film');
      var mediaType = kind === 'show' || kind === 'tv' ? 'tv' : 'movie';
      out.push({
        key: 'legacy:' + legacyKey,
        legacy: true,
        legacyKey: legacyKey,
        legacyKind: kind,
        mediaType: mediaType,
        tmdbId: null,
        title: String(entry.title || legacyKey),
        poster: String(entry.image || entry.poster || ''),
        backdrop: '',
        year: '',
        rating: 0,
        subtitle: String(entry.sub || ''),
        watchedAt: Number(entry.viewedAt) || Date.now(),
        migrationId: migrationId
      });
    });
    return out;
  }

  function convertLegacyProgress(raw, migrationId) {
    var source = parseLegacyValue(raw.progress);
    if (!source || typeof source !== 'object' || Array.isArray(source)) return [];
    var out = [];
    Object.keys(source).forEach(function (mapKey) {
      var entry = source[mapKey];
      if (!entry || typeof entry !== 'object') return;
      var legacyKey = String(entry.key || mapKey);
      var film = entry.film && typeof entry.film === 'object' ? entry.film : {};
      var file = entry.file && typeof entry.file === 'object' ? entry.file : {};
      var position = Number(entry.position) || 0;
      var duration = Number(entry.duration) || 0;
      out.push({
        key: 'legacy:' + legacyKey,
        legacy: true,
        legacyKey: legacyKey,
        legacyKind: 'film',
        mediaType: 'movie',
        tmdbId: null,
        title: String(film.title || legacyKey),
        poster: String(film.thumb || ''),
        backdrop: '',
        year: String(film.year || ''),
        episodeTitle: String(file.name || ''),
        currentTime: position,
        duration: duration,
        completed: Boolean(entry.completed),
        updatedAt: Number(entry.updatedAt) || Date.now(),
        migrationId: migrationId
      });
    });
    return out;
  }

  function snapshotUserStores() {
    return Promise.all(USER_STORES.map(function (name) {
      return getAll(name);
    })).then(function (rows) {
      var snapshot = {};
      USER_STORES.forEach(function (name, index) { snapshot[name] = rows[index]; });
      return snapshot;
    });
  }

  function putMany(name, rows) {
    return rows.reduce(function (chain, row) {
      return chain.then(function () { return putOne(name, row); });
    }, Promise.resolve());
  }

  function migrateLegacy() {
    return getMeta('legacyMigration').then(function (existing) {
      if (existing && existing.status === 'done') return Object.assign({}, existing, { alreadyMigrated: true });
      var raw = readLegacyRaw();
      var hasLegacyKeys = Object.keys(raw).length > 0;
      var migrationId = 'mig-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      var watchlist = convertLegacyFavourites(raw, migrationId);
      var history = convertLegacyHistory(raw, migrationId);
      var progress = convertLegacyProgress(raw, migrationId);
      var total = watchlist.length + history.length + progress.length;
      if (!hasLegacyKeys || total === 0) {
        var noneStatus = {
          status: 'none',
          checkedAt: Date.now(),
          counts: { watchlist: 0, favourites: 0, progress: 0, history: 0 }
        };
        return setMeta('legacyMigration', noneStatus).then(function () { return noneStatus; });
      }
      return snapshotUserStores().then(function (snapshot) {
        var backup = {
          migrationId: migrationId,
          createdAt: Date.now(),
          raw: raw,
          snapshot: snapshot
        };
        return setMeta('legacyMigrationBackup', backup).then(function () {
          return putMany('watchlist', watchlist)
            .then(function () { return putMany('history', history); })
            .then(function () { return putMany('progress', progress); });
        }).then(function () {
          var status = {
            status: 'done',
            migrationId: migrationId,
            migratedAt: Date.now(),
            counts: {
              watchlist: watchlist.length,
              favourites: 0,
              progress: progress.length,
              history: history.length
            },
            legacyKeys: Object.keys(raw),
            note: 'Legacy Anix v1 data was copied into the new store. Original localStorage keys were left untouched.'
          };
          return setMeta('legacyMigration', status).then(function () { return status; });
        });
      });
    });
  }

  function rollbackLegacyMigration() {
    return getMeta('legacyMigration').then(function (status) {
      if (!status || status.status !== 'done' || !status.migrationId) {
        return { ok: false, error: 'There is no completed legacy migration to roll back.' };
      }
      return getMeta('legacyMigrationBackup').then(function (backup) {
        if (!backup || backup.migrationId !== status.migrationId) {
          return { ok: false, error: 'The migration backup is missing. Nothing was changed.' };
        }
        var names = USER_STORES;
        return names.reduce(function (chain, name) {
          return chain.then(function () {
            return getAll(name).then(function (rows) {
              var migrated = rows.filter(function (row) { return row && row.migrationId === status.migrationId; });
              return migrated.reduce(function (delChain, row) {
                return delChain.then(function () { return deleteOne(name, row.key); });
              }, Promise.resolve()).then(function () {
                // Restore the snapshot for this store when the backup has one.
                // Older backups without a ratings snapshot must not erase ratings.
                if (backup.snapshot && Array.isArray(backup.snapshot[name])) return putMany(name, backup.snapshot[name]);
                return null;
              });
            });
          });
        }, Promise.resolve()).then(function () {
          // Restore the original legacy values. Original keys are never deleted.
          var storage = safeStorage();
          if (storage && backup.raw && typeof backup.raw === 'object') {
            Object.keys(backup.raw).forEach(function (name) {
              if (!Object.prototype.hasOwnProperty.call(LEGACY_KEYS, name)) return;
              try { storage.setItem(LEGACY_KEYS[name], backup.raw[name]); } catch (e) {}
            });
          }
          var rolledBack = Object.assign({}, status, { status: 'rolled-back', rolledBackAt: Date.now() });
          return setMeta('legacyMigration', rolledBack).then(function () {
            return { ok: true, status: rolledBack };
          });
        });
      });
    });
  }

  function migrationStatus() {
    return getMeta('legacyMigration');
  }

  /* ---------------- backup / restore ---------------- */

  function exportBackup() {
    return Promise.all([
      getPrefs(),
      listItems('watchlist'),
      listItems('favourites'),
      getAll('progress'),
      historyItems(),
      migrationStatus(),
      ratingsItems(),
      searchHistory()
    ]).then(function (rows) {
      return {
        app: 'anix',
        version: 2,
        exportedAt: new Date().toISOString(),
        prefs: rows[0],
        watchlist: rows[1],
        favourites: rows[2],
        progress: rows[3],
        history: rows[4],
        legacyMigration: rows[5] || null,
        ratings: rows[6],
        searchHistory: rows[7]
      };
    });
  }

  function importBackup(data) {
    if (!data || typeof data !== 'object' || data.app !== 'anix' || data.version !== 2) {
      return Promise.reject(new Error('This is not an Anix v2 backup file.'));
    }
    var rows = function (name) {
      return Array.isArray(data[name]) ? data[name].filter(function (row) { return row && typeof row === 'object' && row.key; }) : [];
    };
    var prefs = data.prefs && typeof data.prefs === 'object' && !Array.isArray(data.prefs) ? data.prefs : {};
    var hasRatings = Array.isArray(data.ratings);
    var ratingRows = hasRatings
      ? rows('ratings').filter(function (row) { return normalizeRatingScore(row.score) > 0 && String(row.key).indexOf('legacy:') !== 0; })
        .map(function (row) { return Object.assign({}, row, { score: normalizeRatingScore(row.score) }); })
      : [];
    return setPrefs(prefs).then(function () {
      var plan = [
        ['watchlist', rows('watchlist')],
        ['favourites', rows('favourites')],
        ['progress', rows('progress')],
        ['history', rows('history')]
      ];
      // Older backups have no ratings field. Keep existing personal ratings
      // instead of erasing them when such a backup is imported.
      if (hasRatings) plan.push(['ratings', ratingRows]);
      return plan.reduce(function (chain, pair) {
        return chain.then(function () {
          return clearStore(pair[0]).then(function () { return putMany(pair[0], pair[1]); });
        });
      }, Promise.resolve());
    }).then(function () {
      if (!Array.isArray(data.searchHistory)) return null;
      var historyRows = data.searchHistory.map(normalizeSearchQuery).filter(Boolean);
      return setMeta('searchHistory', historyRows).catch(function () { return null; });
    }).then(function () {
      return {
        ok: true,
        counts: {
          watchlist: rows('watchlist').length,
          favourites: rows('favourites').length,
          progress: rows('progress').length,
          history: rows('history').length,
          ratings: hasRatings ? ratingRows.length : 0,
          ratingsPreserved: !hasRatings
        }
      };
    });
  }

  function loadAll() {
    return Promise.all([
      getPrefs(),
      listItems('watchlist'),
      listItems('favourites'),
      getAll('progress'),
      historyItems(),
      migrationStatus(),
      ratingsItems(),
      searchHistory()
    ]).then(function (rows) {
      return {
        prefs: rows[0],
        watchlist: rows[1],
        favourites: rows[2],
        progress: rows[3],
        history: rows[4],
        migration: rows[5] || null,
        ratings: rows[6],
        searchHistory: rows[7]
      };
    });
  }

  global.AnixStore = {
    DB_NAME: DB_NAME,
    DB_VERSION: DB_VERSION,
    STORES: STORES.slice(),
    LEGACY_KEYS: Object.assign({}, LEGACY_KEYS),
    DEFAULT_PREFS: Object.assign({}, DEFAULT_PREFS),
    MAX_PROGRESS: MAX_PROGRESS,
    MAX_HISTORY: MAX_HISTORY,
    MAX_SEARCH_HISTORY: MAX_SEARCH_HISTORY,
    RATING_MIN: RATING_MIN,
    RATING_MAX: RATING_MAX,
    open: open,
    close: close,
    getMeta: getMeta,
    setMeta: setMeta,
    getPrefs: getPrefs,
    setPrefs: setPrefs,
    itemKey: itemKey,
    listItems: listItems,
    isInList: isInList,
    toggleList: toggleList,
    removeFromList: removeFromList,
    progressKey: progressKey,
    saveProgress: saveProgress,
    getProgress: getProgress,
    continueWatching: continueWatching,
    removeProgress: removeProgress,
    getAllProgress: function () { return getAll('progress'); },
    addHistory: addHistory,
    historyItems: historyItems,
    removeHistory: removeHistory,
    clearHistory: clearHistory,
    setRating: setRating,
    getRating: getRating,
    removeRating: removeRating,
    ratingsItems: ratingsItems,
    searchHistory: searchHistory,
    addSearchHistory: addSearchHistory,
    clearSearchHistory: clearSearchHistory,
    migrateLegacy: migrateLegacy,
    rollbackLegacyMigration: rollbackLegacyMigration,
    migrationStatus: migrationStatus,
    exportBackup: exportBackup,
    importBackup: importBackup,
    loadAll: loadAll
  };
})(typeof window !== 'undefined' ? window : globalThis);
