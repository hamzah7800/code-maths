/* Anix metadata client (TMDB through the server-side /api/anix function).
 *
 * - No API key or secret is present in this file. The browser only calls the
 *   fixed Anix metadata endpoint.
 * - Movie and TV metadata is kept separate from playback sources. Nothing in
 *   this module builds embed URLs or knows about providers.
 * - Requests are deduplicated while in flight and kept in a bounded in-memory
 *   cache (MAX_CACHE_ENTRIES) to keep low-powered devices fast.
 */
(function (global) {
  'use strict';

  var DEFAULT_IMAGE_BASE = 'https://image.tmdb.org/t/p';
  var CACHE_MAX_ENTRIES = 80;
  var DEFAULT_TTL_MS = 5 * 60 * 1000;
  var GENRES_TTL_MS = 6 * 60 * 60 * 1000;
  var DETAILS_TTL_MS = 10 * 60 * 1000;
  var REQUEST_TIMEOUT_MS = 15000;
  var POSTER_SIZES = { small: 'w185', card: 'w342', large: 'w500', original: 'original' };
  var BACKDROP_SIZES = { card: 'w780', hero: 'w1280', large: 'w1280' };
  var STILL_SIZES = { card: 'w300' };
  var IMAGE_PATH_RE = /^\/(?!.*\.\.)[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$/i;
  var YT_KEY_RE = /^[A-Za-z0-9_-]{6,20}$/;

  var cache = new Map();
  var inflight = new Map();
  var apiBaseOverride = '';
  var stats = { hits: 0, misses: 0, deduped: 0 };

  function appConfig() {
    return global.ANIX_APP_CONFIG || {};
  }

  function resolveApiBase() {
    if (apiBaseOverride) return apiBaseOverride.replace(/\/+$/, '');
    if (global.AnixBackend && typeof global.AnixBackend.resolveApiBase === 'function') {
      return global.AnixBackend.resolveApiBase();
    }
    var cfg = appConfig();
    if (cfg.apiBase) return String(cfg.apiBase).replace(/\/+$/, '');
    var loc = global.location || {};
    var host = String(loc.hostname || '').toLowerCase();
    var port = String(loc.port || '');
    if (host === 'localhost' || host === '127.0.0.1') {
      // `npm run dev` serves /api/anix on port 8787. Other local ports (Live Server) call it too.
      return port === '8787' ? '/api/anix' : 'http://localhost:8787/api/anix';
    }
    if (host === 'netlify.app' || host.slice(-11) === '.netlify.app') return '/api/anix';
    return String(cfg.remoteApiBase || 'https://koma-reader-hz.netlify.app/api/anix').replace(/\/+$/, '');
  }

  function configure(options) {
    if (options && options.apiBase !== undefined) apiBaseOverride = String(options.apiBase || '');
  }

  function imageBase() {
    return String(appConfig().imageBase || DEFAULT_IMAGE_BASE).replace(/\/+$/, '');
  }

  function safeImagePath(path) {
    var value = typeof path === 'string' ? path.trim() : '';
    return value && IMAGE_PATH_RE.test(value) ? value : '';
  }

  function imageUrl(path, size) {
    var safe = safeImagePath(path);
    if (!safe) return '';
    return imageBase() + '/' + (size || 'w500') + safe;
  }

  function posterUrl(path, size) { return imageUrl(path, POSTER_SIZES[size] || size || 'w342'); }
  function backdropUrl(path, size) { return imageUrl(path, BACKDROP_SIZES[size] || size || 'w780'); }
  function stillUrl(path) { return imageUrl(path, STILL_SIZES.card); }
  function profileUrl(path) { return imageUrl(path, 'w185'); }

  function round1(value) {
    var num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return Math.round(num * 10) / 10;
  }

  function normalizeMediaType(value) {
    return value === 'movie' || value === 'tv' ? value : '';
  }

  function normalizeGenres(list) {
    return (Array.isArray(list) ? list : []).map(function (entry) {
      if (!entry || typeof entry !== 'object') return null;
      var id = Number(entry.id);
      if (!Number.isInteger(id) || !entry.name) return null;
      return { id: id, name: String(entry.name) };
    }).filter(Boolean);
  }

  function normalizeResult(raw, fallbackMedia) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.adult === true) return null;
    if (raw.media_type === 'person') return null;
    var mediaType = normalizeMediaType(raw.media_type) || normalizeMediaType(fallbackMedia);
    if (!mediaType) return null;
    var id = Number(raw.id);
    if (!Number.isInteger(id) || id <= 0) return null;
    var title = mediaType === 'tv' ? (raw.name || raw.original_name) : (raw.title || raw.original_title);
    var date = mediaType === 'tv' ? (raw.first_air_date || '') : (raw.release_date || '');
    return {
      key: mediaType + ':' + id,
      mediaType: mediaType,
      tmdbId: id,
      title: String(title || 'Untitled'),
      poster: posterUrl(raw.poster_path, 'card'),
      backdrop: backdropUrl(raw.backdrop_path, 'card'),
      overview: String(raw.overview || ''),
      date: String(date || ''),
      year: date ? String(date).slice(0, 4) : '',
      rating: round1(raw.vote_average),
      voteCount: Number(raw.vote_count) || 0,
      popularity: Number(raw.popularity) || 0,
      genreIds: Array.isArray(raw.genre_ids) ? raw.genre_ids.map(Number).filter(Number.isInteger) : []
    };
  }

  function normalizeResults(list, fallbackMedia) {
    var seen = new Set();
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      var item = normalizeResult(raw, fallbackMedia);
      if (!item || seen.has(item.key)) return;
      seen.add(item.key);
      out.push(item);
    });
    return out;
  }

  function normalizePage(payload, media) {
    var data = payload && typeof payload === 'object' ? payload : {};
    return {
      page: Number(data.page) || 1,
      totalPages: Math.min(Number(data.total_pages) || 0, 500),
      totalResults: Number(data.total_results) || 0,
      items: normalizeResults(data.results, media || null)
    };
  }

  function normalizeCast(list, limit) {
    var max = limit || 15;
    return (Array.isArray(list) ? list : []).slice(0, max).map(function (person) {
      if (!person || typeof person !== 'object') return null;
      var role = person.character || (Array.isArray(person.roles) && person.roles[0] && person.roles[0].character) || '';
      return {
        id: Number(person.id) || null,
        name: String(person.name || ''),
        character: String(role),
        profile: profileUrl(person.profile_path),
        order: Number(person.order) || 0
      };
    }).filter(function (person) { return person && person.name; });
  }

  function normalizeCrew(list, limit) {
    var jobs = ['Director', 'Screenplay', 'Writer', 'Producer', 'Executive Producer', 'Director of Photography', 'Original Music Composer', 'Editor'];
    var max = limit || 12;
    var seen = new Set();
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (person) {
      if (!person || typeof person !== 'object') return;
      var job = String(person.job || '');
      if (jobs.indexOf(job) === -1) return;
      var id = person.id != null ? String(person.id) : person.name;
      var dedupeKey = id + '|' + job;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      out.push({
        id: Number(person.id) || null,
        name: String(person.name || ''),
        job: job,
        department: String(person.department || ''),
        profile: profileUrl(person.profile_path)
      });
    });
    return out.slice(0, max);
  }

  function normalizeVideos(raw) {
    var results = raw && Array.isArray(raw.results) ? raw.results : [];
    var out = [];
    results.forEach(function (video) {
      if (!video || typeof video !== 'object') return;
      if (video.site !== 'YouTube' || !YT_KEY_RE.test(String(video.key || ''))) return;
      var type = String(video.type || '');
      if (type !== 'Trailer' && type !== 'Teaser') return;
      out.push({
        key: String(video.key),
        name: String(video.name || 'Trailer'),
        type: type,
        official: Boolean(video.official)
      });
    });
    return out;
  }

  function sameMediaRecommendations(rawList, mediaType, excludeKey) {
    return normalizeResults(rawList, mediaType).filter(function (item) { return item.key !== excludeKey; });
  }

  function normalizeMovie(raw) {
    var base = normalizeResult(raw, 'movie');
    if (!base) throw new Error('Invalid movie metadata.');
    var credits = raw.credits && typeof raw.credits === 'object' ? raw.credits : {};
    var crew = normalizeCrew(credits.crew);
    var directors = [];
    (Array.isArray(credits.crew) ? credits.crew : []).forEach(function (person) {
      if (person && person.job === 'Director' && person.name && directors.indexOf(String(person.name)) === -1) directors.push(String(person.name));
    });
    return Object.assign({}, base, {
      releaseDate: String(raw.release_date || ''),
      runtime: Number(raw.runtime) || 0,
      status: String(raw.status || ''),
      tagline: String(raw.tagline || ''),
      voteCount: Number(raw.vote_count) || 0,
      genres: normalizeGenres(raw.genres),
      cast: normalizeCast(credits.cast),
      crew: crew,
      directors: directors,
      videos: normalizeVideos(raw.videos),
      recommendations: sameMediaRecommendations(raw.recommendations && raw.recommendations.results, 'movie', base.key),
      similar: sameMediaRecommendations(raw.similar && raw.similar.results, 'movie', base.key)
    });
  }

  function normalizeTv(raw) {
    var base = normalizeResult(raw, 'tv');
    if (!base) throw new Error('Invalid TV metadata.');
    var credits = raw.credits && typeof raw.credits === 'object' ? raw.credits : {};
    var aggregate = raw.aggregate_credits && typeof raw.aggregate_credits === 'object' ? raw.aggregate_credits : {};
    var castSource = Array.isArray(aggregate.cast) && aggregate.cast.length ? aggregate.cast : credits.cast;
    var createdBy = (Array.isArray(raw.created_by) ? raw.created_by : []).map(function (p) { return String(p && p.name || ''); }).filter(Boolean);
    var crew = normalizeCrew(credits.crew);
    createdBy.forEach(function (name, index) {
      var exists = crew.some(function (member) { return member.name === name && member.job === 'Creator'; });
      if (!exists) crew.unshift({ id: null, name: name, job: 'Creator', department: 'Creator', profile: '', order: index });
    });
    var seasons = (Array.isArray(raw.seasons) ? raw.seasons : []).map(function (season) {
      if (!season || typeof season !== 'object') return null;
      var number = Number(season.season_number);
      if (!Number.isInteger(number) || number < 0) return null;
      var airDate = String(season.air_date || '');
      return {
        seasonNumber: number,
        name: String(season.name || (number === 0 ? 'Specials' : 'Season ' + number)),
        overview: String(season.overview || ''),
        episodeCount: Number(season.episode_count) || 0,
        poster: posterUrl(season.poster_path, 'card'),
        airDate: airDate,
        year: airDate ? airDate.slice(0, 4) : ''
      };
    }).filter(Boolean).sort(function (a, b) { return a.seasonNumber - b.seasonNumber; });
    var runtimes = Array.isArray(raw.episode_run_time) ? raw.episode_run_time.map(Number).filter(function (n) { return n > 0; }) : [];
    var lastAir = raw.last_episode_to_air && typeof raw.last_episode_to_air === 'object' ? raw.last_episode_to_air : {};
    return Object.assign({}, base, {
      firstAirDate: String(raw.first_air_date || ''),
      lastAirDate: String(raw.last_air_date || ''),
      status: String(raw.status || ''),
      tagline: String(raw.tagline || ''),
      voteCount: Number(raw.vote_count) || 0,
      numberOfSeasons: Number(raw.number_of_seasons) || seasons.length,
      numberOfEpisodes: Number(raw.number_of_episodes) || 0,
      episodeRunTime: runtimes[0] || Number(lastAir.runtime) || 0,
      genres: normalizeGenres(raw.genres),
      networks: (Array.isArray(raw.networks) ? raw.networks : []).map(function (n) { return String(n && n.name || ''); }).filter(Boolean),
      createdBy: createdBy,
      seasons: seasons,
      cast: normalizeCast(castSource, 15),
      crew: crew.slice(0, 14),
      videos: normalizeVideos(raw.videos),
      recommendations: sameMediaRecommendations(raw.recommendations && raw.recommendations.results, 'tv', base.key),
      similar: sameMediaRecommendations(raw.similar && raw.similar.results, 'tv', base.key)
    });
  }

  function normalizeSeason(raw, tvId) {
    var data = raw && typeof raw === 'object' ? raw : {};
    var seasonNumber = Number(data.season_number);
    if (!Number.isInteger(seasonNumber)) seasonNumber = 1;
    var showId = Number(tvId) || 0;
    var episodes = (Array.isArray(data.episodes) ? data.episodes : []).map(function (ep) {
      if (!ep || typeof ep !== 'object') return null;
      var number = Number(ep.episode_number);
      if (!Number.isInteger(number) || number < 1) return null;
      var season = Number.isInteger(Number(ep.season_number)) ? Number(ep.season_number) : seasonNumber;
      return {
        key: 'tv:' + showId + ':s' + season + ':e' + number,
        season: season,
        episode: number,
        name: String(ep.name || ('Episode ' + number)),
        overview: String(ep.overview || ''),
        still: stillUrl(ep.still_path),
        airDate: String(ep.air_date || ''),
        runtime: Number(ep.runtime) || 0,
        rating: round1(ep.vote_average),
        voteCount: Number(ep.vote_count) || 0
      };
    }).filter(Boolean).sort(function (a, b) { return a.episode - b.episode; });
    return {
      seasonNumber: seasonNumber,
      name: String(data.name || ('Season ' + seasonNumber)),
      overview: String(data.overview || ''),
      airDate: String(data.air_date || ''),
      poster: posterUrl(data.poster_path, 'card'),
      episodes: episodes
    };
  }

  /* ---------------- network layer ---------------- */

  function cacheGet(key) {
    var hit = cache.get(key);
    if (!hit) return undefined;
    if (hit.expires <= Date.now()) { cache.delete(key); return undefined; }
    // Refresh insertion order for simple LRU behaviour.
    cache.delete(key);
    cache.set(key, hit);
    return hit.value;
  }

  function cacheSet(key, value, ttl) {
    cache.set(key, { expires: Date.now() + (ttl || DEFAULT_TTL_MS), value: value });
    while (cache.size > CACHE_MAX_ENTRIES) {
      var oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
  }

  function buildQuery(params) {
    var qs = new URLSearchParams();
    Object.keys(params || {}).forEach(function (key) {
      var value = params[key];
      if (value === undefined || value === null || value === '') return;
      qs.set(key, String(value));
    });
    return qs.toString();
  }

  function request(params, options) {
    var opts = options || {};
    var qs = buildQuery(params);
    var base = resolveApiBase();
    var url = base + '?' + qs;
    var cacheKey = base + '?' + qs;
    var ttl = opts.ttl || DEFAULT_TTL_MS;
    if (opts.cache !== false) {
      var cached = cacheGet(cacheKey);
      if (cached !== undefined) { stats.hits++; return Promise.resolve(cached); }
      if (inflight.has(cacheKey)) { stats.deduped++; return inflight.get(cacheKey); }
    }
    stats.misses++;
    var backend = global.AnixBackend;
    var task;
    if (backend && typeof backend.fetchJson === 'function') {
      // AnixBackend adds timeouts, bounded retries and real status errors without
      // ever switching to a different host when the proxy API fails.
      task = backend.fetchJson(url, {
        timeoutMs: opts.timeout || REQUEST_TIMEOUT_MS,
        retries: opts.retries != null ? opts.retries : (opts.noRetry ? 0 : 1)
      }).then(function (result) {
        var data = result.data;
        if (!data || typeof data !== 'object') {
          var invalid = new Error('The metadata service returned an invalid response.');
          invalid.code = 'INVALID_RESPONSE';
          throw invalid;
        }
        if (opts.cache !== false) cacheSet(cacheKey, data, ttl);
        return data;
      }).catch(function (error) {
        if (error && error.code) throw error;
        var networkError = new Error('Could not reach the metadata service. Check your connection and try again.');
        networkError.code = 'NETWORK_ERROR';
        throw networkError;
      }).finally(function () {
        inflight.delete(cacheKey);
      });
    } else {
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = controller ? setTimeout(function () { controller.abort(); }, opts.timeout || REQUEST_TIMEOUT_MS) : 0;
      task = fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller ? controller.signal : undefined
      }).then(function (response) {
        return response.text().then(function (text) {
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
          if (!response.ok) {
            var error = new Error((data && data.error) || ('Metadata request failed (HTTP ' + response.status + ').'));
            error.code = (data && data.code) || (response.status === 503 ? 'TMDB_NOT_CONFIGURED' : 'REQUEST_FAILED');
            error.status = response.status;
            throw error;
          }
          if (!data || typeof data !== 'object') {
            var invalid = new Error('The metadata service returned an invalid response.');
            invalid.code = 'INVALID_RESPONSE';
            throw invalid;
          }
          if (opts.cache !== false) cacheSet(cacheKey, data, ttl);
          return data;
        });
      }).catch(function (error) {
        if (error && error.name === 'AbortError') {
          var timeoutError = new Error('The metadata service took too long to respond.');
          timeoutError.code = 'TIMEOUT';
          throw timeoutError;
        }
        if (error && error.code) throw error;
        var networkError = new Error('Could not reach the metadata service. Check your connection and try again.');
        networkError.code = 'NETWORK_ERROR';
        throw networkError;
      }).finally(function () {
        if (timer) clearTimeout(timer);
        inflight.delete(cacheKey);
      });
    }
    if (opts.cache !== false) inflight.set(cacheKey, task);
    return task;
  }

  /* ---------------- public API ---------------- */

  function health() {
    return request({ type: 'health' }, { cache: false, noRetry: true, timeout: 8000 });
  }

  function diagnostics() {
    return request({ type: 'diagnostics' }, { cache: false, noRetry: true, timeout: 30000 });
  }

  function getGenres() {
    return request({ type: 'genres' }, { ttl: GENRES_TTL_MS }).then(function (data) {
      return {
        movie: normalizeGenres(data.movie),
        tv: normalizeGenres(data.tv)
      };
    });
  }

  function getLists() {
    return request({ type: 'lists' }, { ttl: DEFAULT_TTL_MS }).then(function (data) {
      return {
        trending: normalizePage(data.trending, null).items,
        popularMovies: normalizePage(data.popularMovies, 'movie').items,
        popularTv: normalizePage(data.popularTv, 'tv').items,
        recentMovies: normalizePage(data.recentMovies, 'movie').items,
        recentTv: normalizePage(data.recentTv, 'tv').items
      };
    });
  }

  function getList(media, category, page) {
    return request({ type: 'list', media: media, category: category, page: page || 1 }).then(function (data) {
      return normalizePage(data, media === 'all' ? null : media);
    });
  }

  function search(query, page, media) {
    return request({ type: 'search', q: query, page: page || 1, media: media || '' }).then(function (data) {
      return normalizePage(data, media === 'movie' || media === 'tv' ? media : null);
    });
  }

  function discover(options) {
    var opts = options || {};
    return request({
      type: 'discover',
      media: opts.media,
      genre: opts.genre || '',
      sort: opts.sort || 'popular',
      page: opts.page || 1
    }).then(function (data) {
      return normalizePage(data, opts.media);
    });
  }

  function getDetails(media, id) {
    return request({ type: 'details', media: media, id: id }, { ttl: DETAILS_TTL_MS }).then(function (data) {
      return media === 'tv' ? normalizeTv(data) : normalizeMovie(data);
    });
  }

  function getSeason(tvId, seasonNumber) {
    return request({ type: 'season', id: tvId, season: seasonNumber }, { ttl: DETAILS_TTL_MS }).then(function (data) {
      return normalizeSeason(data, tvId);
    });
  }

  function getRecommendations(media, id, page) {
    return request({ type: 'recommendations', media: media, id: id, page: page || 1 }, { ttl: DETAILS_TTL_MS }).then(function (data) {
      return normalizePage(data, media).items;
    });
  }

  function clearCache() {
    cache.clear();
    inflight.clear();
    stats.hits = 0;
    stats.misses = 0;
    stats.deduped = 0;
  }

  function cacheInfo() {
    return { size: cache.size, max: CACHE_MAX_ENTRIES, hits: stats.hits, misses: stats.misses, deduped: stats.deduped, inflight: inflight.size };
  }

  global.AnixMetadata = {
    resolveApiBase: resolveApiBase,
    configure: configure,
    health: health,
    diagnostics: diagnostics,
    getGenres: getGenres,
    getLists: getLists,
    getList: getList,
    search: search,
    discover: discover,
    getDetails: getDetails,
    getSeason: getSeason,
    getRecommendations: getRecommendations,
    clearCache: clearCache,
    cacheInfo: cacheInfo,
    image: { posterUrl: posterUrl, backdropUrl: backdropUrl, stillUrl: stillUrl, profileUrl: profileUrl },
    normalize: {
      result: normalizeResult,
      results: normalizeResults,
      page: normalizePage,
      movie: normalizeMovie,
      tv: normalizeTv,
      season: normalizeSeason,
      genres: normalizeGenres
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
