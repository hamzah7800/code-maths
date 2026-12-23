'use strict';
/* ==========================================================================
   Anix — authorised Google Drive video library
   Official APIs only: Google Identity Services (OAuth token client, read-only
   Drive scope) and Google Drive API v3. No client secret, no proxy, no bypass.
   Shared drives use supportsAllDrives + includeItemsFromAllDrives.
   ========================================================================== */

const DRIVE_VIDEO_EXT = /\.(mp4|m4v|webm|mov|mkv|avi|ogv|ogg|3gp|ts|m2ts)$/i;
const DRIVE_SUB_EXT = /\.(vtt|srt)$/i;
const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_MAX_FILES = 1500;
const DRIVE_MAX_FOLDERS = 1500;
let gisLoadPromise = null;
let driveUiWired = false;

function driveClientId() {
  return String(state.drive.clientId || GOOGLE_DRIVE_CLIENT_ID || '').trim();
}

function loadGoogleIdentity() {
  if (window.google?.accounts?.oauth2) return Promise.resolve(window.google.accounts.oauth2);
  if (gisLoadPromise) return gisLoadPromise;
  gisLoadPromise = new Promise((resolve, reject) => {
    const done = () => {
      if (window.google?.accounts?.oauth2) resolve(window.google.accounts.oauth2);
      else reject(new Error('Google Identity Services loaded without the OAuth2 client.'));
    };
    const fail = () => {
      gisLoadPromise = null;
      reject(new Error('Google Identity Services could not be loaded. Check your connection or content blocker.'));
    };
    const existing = document.querySelector('script[data-google-identity]');
    if (existing) {
      existing.addEventListener('load', done, { once: true });
      existing.addEventListener('error', fail, { once: true });
      if (window.google?.accounts?.oauth2) done();
      return;
    }
    const script = document.createElement('script');
    script.src = GOOGLE_IDENTITY_SRC;
    script.async = true;
    script.defer = true;
    script.dataset.googleIdentity = '1';
    script.addEventListener('load', done, { once: true });
    script.addEventListener('error', fail, { once: true });
    document.head.appendChild(script);
  });
  return gisLoadPromise;
}

function clearDriveAuth(reason = '') {
  const d = state.drive;
  d.token = '';
  d.expiresAt = 0;
  d.connected = false;
  d.connecting = false;
  d.drives = [];
  d.folders = [];
  d.silentTried = true;
  if (reason) d.error = reason;
  state.health.drive = false;
  try { localStorage.removeItem(STORAGE.driveWasConnected); } catch {}
  if (typeof renderDrive === 'function') renderDrive();
  if (typeof renderProviders === 'function') renderProviders();
}

async function driveConnect({ silent = false } = {}) {
  const d = state.drive;
  if (d.connecting) return;
  const clientId = driveClientId();
  if (!clientId) {
    d.error = 'Add a Google OAuth Web Client ID first. It is public and safe to keep in this browser. Never add a client secret.';
    renderDrive();
    return;
  }
  d.connecting = true;
  d.error = '';
  d.note = silent ? 'Checking your saved Google Drive connection…' : 'Waiting for Google sign-in…';
  renderDrive();
  try {
    const oauth2 = await loadGoogleIdentity();
    const token = await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => { if (settled) return; settled = true; fn(value); };
      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: DRIVE_SCOPE,
        callback: (resp) => {
          if (resp?.error) { finish(reject, new Error(resp.error_description || resp.error)); return; }
          if (!resp?.access_token) { finish(reject, new Error('Google did not return an access token.')); return; }
          finish(resolve, resp);
        },
        error_callback: (err) => {
          finish(reject, new Error(err?.message || err?.type || 'Google sign-in was closed or blocked.'));
        }
      });
      try {
        client.requestAccessToken({ prompt: silent ? '' : 'consent' });
      } catch (error) {
        finish(reject, error);
      }
    });
    d.token = token.access_token;
    d.expiresAt = Date.now() + (Number(token.expires_in) || 3600) * 1000;
    d.connected = true;
    d.connecting = false;
    d.error = '';
    d.note = 'Connected with read-only access. Choose a shared drive or folder, then import videos.';
    state.health.drive = true;
    try { localStorage.setItem(STORAGE.driveWasConnected, '1'); } catch {}
    await refreshDriveSources();
  } catch (error) {
    d.connecting = false;
    d.connected = false;
    const msg = String(error?.message || error || 'Google Drive connection failed.');
    d.error = /popup|closed|blocked|cancel/i.test(msg)
      ? 'Google sign-in was closed or blocked. Allow pop-ups for this site and try again.'
      : msg;
    state.health.drive = false;
  }
  renderDrive();
  renderProviders();
}

async function driveFetch(path, { query = {}, timeout = 25000, text = false } = {}) {
  const d = state.drive;
  if (!d.token || Date.now() >= d.expiresAt - 30000) {
    clearDriveAuth('Google Drive authorisation expired. Connect again.');
    throw Object.assign(new Error('Google Drive authorisation expired. Connect again.'), { needsAuth: true });
  }
  const url = new URL(DRIVE_API + path);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${d.token}`, Accept: text ? '*/*' : 'application/json' },
      signal: ctrl.signal
    });
    if (res.status === 401) {
      clearDriveAuth('Google Drive authorisation expired. Connect again.');
      throw Object.assign(new Error('Google Drive authorisation expired. Connect again.'), { needsAuth: true, status: 401 });
    }
    if (!res.ok) {
      let message = 'Google Drive responded with HTTP ' + res.status + '.';
      try {
        const payload = await res.json();
        if (payload?.error?.message) message = 'Google Drive: ' + payload.error.message;
      } catch {}
      if (res.status === 403) message += ' The file may not be shared with this account, or the owner may restrict downloads.';
      if (res.status === 404) message = 'The file or folder was not found, or this Google account cannot access it.';
      throw Object.assign(new Error(message), { status: res.status });
    }
    return text ? res.text() : res.json();
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('Google Drive took too long to respond. Check your connection and try again.');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function driveCorporaParams() {
  const d = state.drive;
  const params = { supportsAllDrives: 'true' };
  if (d.driveId) {
    params.corpora = 'drive';
    params.driveId = d.driveId;
    params.includeItemsFromAllDrives = 'true';
  } else {
    params.corpora = 'user';
  }
  return params;
}

async function driveListAll(path, query, maxPages = 10) {
  const files = [];
  let pageToken = '';
  let truncated = false;
  for (let page = 0; page < maxPages; page++) {
    const data = await driveFetch(path, {
      query: { ...query, pageSize: query.pageSize || 100, ...(pageToken ? { pageToken } : {}) }
    });
    if (Array.isArray(data?.files)) files.push(...data.files);
    pageToken = data?.nextPageToken || '';
    if (!pageToken) return { files, truncated };
  }
  truncated = Boolean(pageToken);
  return { files, truncated };
}

function drivePersistSource() {
  const d = state.drive;
  try {
    saveJSON(STORAGE.driveSource, {
      driveId: d.driveId,
      driveName: d.driveName,
      chain: d.chain
    });
  } catch {}
}

async function refreshDriveSources() {
  const d = state.drive;
  if (!d.connected) return;
  const drivesData = await driveFetch('/drives', { query: { pageSize: 50, fields: 'drives(id,name)' } });
  d.drives = Array.isArray(drivesData?.drives) ? drivesData.drives.filter(x => x?.id) : [];
  if (d.driveId && !d.drives.some(x => x.id === d.driveId)) {
    // Keep a previously used shared drive only if Google still lists it.
    d.driveId = '';
    d.driveName = 'My Drive';
    d.chain = [{ id: '', name: 'My Drive' }];
  }
  const active = d.drives.find(x => x.id === d.driveId);
  d.driveName = active ? active.name : 'My Drive';
  if (!Array.isArray(d.chain) || !d.chain.length) d.chain = [{ id: '', name: d.driveName }];
  d.chain[0] = { id: '', name: d.driveName };
  await loadDriveFolders();
  drivePersistSource();
}

async function loadDriveFolders() {
  const d = state.drive;
  if (!d.connected) { d.folders = []; return; }
  d.foldersLoading = true;
  const parentId = d.chain[d.chain.length - 1]?.id || '';
  const q = `mimeType = '${DRIVE_FOLDER_MIME}' and trashed = false` + (parentId ? ` and '${parentId}' in parents` : '');
  try {
    const data = await driveListAll('/files', {
      q,
      fields: 'nextPageToken,files(id,name,parents)',
      ...driveCorporaParams()
    }, 2);
    d.folders = data.files.filter(f => f?.id).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  } catch (error) {
    d.folders = [];
    if (!error?.needsAuth) d.error = error?.message || 'Could not list folders in this Google Drive location.';
  } finally {
    d.foldersLoading = false;
  }
}

async function selectDriveSource(driveId) {
  const d = state.drive;
  d.driveId = String(driveId || '');
  const found = d.drives.find(x => x.id === d.driveId);
  d.driveName = found ? found.name : 'My Drive';
  d.chain = [{ id: '', name: d.driveName }];
  d.error = '';
  await loadDriveFolders();
  drivePersistSource();
  renderDrive();
}

async function openDriveFolder(folderId) {
  const d = state.drive;
  if (!folderId) return;
  const folder = d.folders.find(f => f.id === folderId);
  if (!folder) return;
  d.chain = [...d.chain, { id: folder.id, name: folder.name || 'Folder' }];
  d.error = '';
  await loadDriveFolders();
  renderDrive();
}

async function driveGoUp() {
  const d = state.drive;
  if (d.chain.length <= 1) return;
  d.chain = d.chain.slice(0, -1);
  d.error = '';
  await loadDriveFolders();
  renderDrive();
}

function parseDriveFolderId(raw) {
  const value = String(raw || '').trim();
  let match = value.match(/\/folders\/([A-Za-z0-9_-]{10,})/);
  if (match) return match[1];
  match = value.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (match) return match[1];
  if (/^[A-Za-z0-9_-]{10,}$/.test(value)) return value;
  return '';
}

async function driveOpenDirect() {
  const d = state.drive;
  const id = parseDriveFolderId($('driveDirectInput')?.value || '');
  if (!id) { d.error = 'Paste a full Google Drive folder or shared drive link, or a valid ID.'; renderDrive(); return; }
  if (!d.connected) { d.error = 'Connect Google Drive before opening a link.'; renderDrive(); return; }
  d.error = ''; d.note = 'Checking access to that Google Drive folder…'; renderDrive();
  try {
    let item = null;
    try {
      item = await driveFetch('/files/' + encodeURIComponent(id), {
        query: { fields: 'id,name,mimeType,driveId', supportsAllDrives: 'true' }
      });
    } catch (error) {
      if (error?.needsAuth) throw error;
    }
    if (item && item.mimeType === DRIVE_FOLDER_MIME) {
      d.driveId = String(item.driveId || '');
      const found = d.drives.find(x => x.id === d.driveId);
      d.driveName = found ? found.name : (d.driveId ? 'Shared drive' : 'My Drive');
      d.chain = [{ id: '', name: d.driveName }];
      if (!item.driveId || d.chain[0].name !== item.name) {
        if (item.driveId) d.chain.push({ id: item.id, name: item.name });
        else d.chain = [{ id: '', name: 'My Drive' }, { id: item.id, name: item.name }];
      }
      d.note = `Opened folder “${item.name}”. Choose Import videos to list playable files.`;
      await loadDriveFolders();
      drivePersistSource();
      renderDrive();
      return;
    }
    // A shared drive root link can also be identified by its shared drive ID.
    const shared = await driveFetch('/drives/' + encodeURIComponent(id), { query: { fields: 'id,name' } });
    if (shared?.id) {
      if (!d.drives.some(x => x.id === shared.id)) d.drives.push({ id: shared.id, name: shared.name || 'Shared drive' });
      d.driveId = shared.id;
      d.driveName = shared.name || 'Shared drive';
      d.chain = [{ id: '', name: d.driveName }];
      d.note = `Opened shared drive “${d.driveName}”. Choose Import videos to list playable files.`;
      await loadDriveFolders();
      drivePersistSource();
      renderDrive();
      return;
    }
    d.error = item ? 'That link points to a file, not a folder. Use Import to list videos in the current folder.' : 'That folder or shared drive is not accessible to this Google account.';
  } catch (error) {
    if (!error?.needsAuth) d.error = error?.message || 'Could not open that Google Drive link.';
  }
  renderDrive();
}

function driveIsVideo(file) {
  if (!file || !file.id) return false;
  if (/^video\//i.test(String(file.mimeType || ''))) return true;
  return DRIVE_VIDEO_EXT.test(String(file.name || ''));
}

function driveIsSubtitle(file) {
  return Boolean(file && file.id && DRIVE_SUB_EXT.test(String(file.name || '')));
}

function drivePathForFolder(folderId, folderMap) {
  const names = [];
  const seen = new Set();
  let current = String(folderId || '');
  while (current && folderMap.has(current) && !seen.has(current)) {
    seen.add(current);
    const folder = folderMap.get(current);
    names.unshift(folder.name || 'Folder');
    current = folder.parents?.[0] || '';
  }
  return names.join('/');
}

function driveBuildModelFromFiles(files) {
  const cleanTitle = raw => String(raw || '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[._]+/g, ' ')
    .replace(/[\[\(][^\]\)]*[\]\)]/g, ' ')
    .replace(/\b(2160p|1080p|720p|480p|4k|uhd|web[ ._-]?dl|webrip|bluray|brrip|hdtv|dvdrip|x264|x265|h ?264|hevc|aac|ac3|dts|10bit|hdr)\b.*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const parseEpisode = file => {
    const base = String(file.name || '').replace(/\.[a-z0-9]{2,5}$/i, '');
    const parts = String(file.folderPath || '').split('/').filter(Boolean);
    const parentName = parts[parts.length - 1] || '';
    const parentParent = parts[parts.length - 2] || '';
    let season = 1;
    let episode = null;
    let seriesRaw = '';
    let episodeRaw = '';
    let m = base.match(/(?:^|[\s._-])S(\d{1,2})[\s._-]*E(\d{1,3})(?=$|[\s._-])/i);
    if (m) { season = Number(m[1]); episode = Number(m[2]); seriesRaw = base.slice(0, m.index); episodeRaw = base.slice(m.index + m[0].length); }
    if (episode === null) {
      m = base.match(/(?:^|[\s._-])(\d{1,2})x(\d{1,3})(?=$|[\s._-])/i);
      if (m) { season = Number(m[1]); episode = Number(m[2]); seriesRaw = base.slice(0, m.index); episodeRaw = base.slice(m.index + m[0].length); }
    }
    if (episode === null) {
      m = base.match(/(?:^|[\s._-])Season[\s._-]*(\d{1,2})[\s._-]*(?:Episode|Ep)[\s._-]*(\d{1,3})(?=$|[\s._-])/i);
      if (m) { season = Number(m[1]); episode = Number(m[2]); seriesRaw = base.slice(0, m.index); episodeRaw = base.slice(m.index + m[0].length); }
    }
    if (episode === null) {
      m = base.match(/(?:^|[\s._-])(?:Episode|Ep)[\s._-]*(\d{1,3})(?=$|[\s._-])/i);
      if (m) { episode = Number(m[1]); episodeRaw = base.slice(m.index + m[0].length); }
    }
    if (episode === null) return null;
    const seasonFolder = /^season[\s._-]*\d+$/i.test(parentName) || /^s\d{1,2}$/i.test(parentName);
    let seriesName = cleanTitle(seriesRaw);
    if (seasonFolder && cleanTitle(parentParent)) {
      // A "Show Name/Season 1/S01E02.mkv" (or mismatched release name) layout is clearer from the folder.
      seriesName = cleanTitle(parentParent);
    } else if (!seriesName || /^(season|episode|ep|s\d+|video)$/i.test(seriesName)) {
      seriesName = cleanTitle(parentName.replace(/season[\s._-]*\d+/i, '')) || cleanTitle(parentParent) || 'Untitled series';
    }
    const episodeTitle = cleanTitle(episodeRaw) || ('Episode ' + episode);
    return { series: seriesName, season, episode, episodeTitle };
  };
  const makeFilm = (file, parsed) => {
    const baseTitle = cleanTitle(file.name) || 'Video';
    const title = parsed
      ? `${parsed.series} · S${String(parsed.season).padStart(2, '0')}E${String(parsed.episode).padStart(2, '0')}`
      : baseTitle;
    const durationLabel = file.videoDurationMs ? fmtTime(Number(file.videoDurationMs) / 1000) : '';
    return {
      id: 'drive:' + file.id,
      source: 'drive',
      driveFileId: file.id,
      title,
      altTitle: baseTitle,
      desc: parsed ? parsed.episodeTitle : ('Google Drive video from ' + (file.folderPath || 'your authorised library')),
      creator: file.folderPath || 'Google Drive',
      year: file.modifiedTime ? String(file.modifiedTime).slice(0, 4) : '',
      subjects: [parsed ? 'TV series' : 'Movie', file.mimeType || 'video'].filter(Boolean),
      downloads: 0,
      licence: '',
      runtime: durationLabel,
      thumb: file.thumbnailLink || '',
      archiveUrl: file.webViewLink || `https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`,
      driveFile: file
    };
  };
  const movies = [];
  const seriesMap = new Map();
  for (const file of Array.isArray(files) ? files : []) {
    if (!driveIsVideo(file)) continue;
    const parsed = parseEpisode(file);
    const film = makeFilm(file, parsed);
    if (!parsed) { movies.push(film); continue; }
    const key = parsed.series.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() || 'untitled';
    let series = seriesMap.get(key);
    if (!series) {
      series = { key, title: parsed.series, thumb: film.thumb, year: film.year, seasons: new Map(), episodeCount: 0 };
      seriesMap.set(key, series);
    }
    if (!series.thumb && film.thumb) series.thumb = film.thumb;
    if (!series.year && film.year) series.year = film.year;
    if (!series.seasons.has(parsed.season)) series.seasons.set(parsed.season, []);
    series.seasons.get(parsed.season).push({ ...film, season: parsed.season, episode: parsed.episode, episodeTitle: parsed.episodeTitle });
    series.episodeCount += 1;
  }
  const series = [...seriesMap.values()].map(s => {
    const seasons = [...s.seasons.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([season, episodes]) => ({ season, episodes: episodes.sort((a, b) => a.episode - b.episode) }));
    return { ...s, seasons, seasonCount: seasons.length };
  }).sort((a, b) => a.title.localeCompare(b.title));
  movies.sort((a, b) => String(b.driveFile?.modifiedTime || '').localeCompare(String(a.driveFile?.modifiedTime || '')) || a.title.localeCompare(b.title));
  return { movies, series };
}

function rebuildDriveModel() {
  const model = driveBuildModelFromFiles(state.drive.library.files);
  state.drive.movies = model.movies;
  state.drive.series = model.series;
  const countEl = $('navDriveCount');
  if (countEl) {
    const n = model.movies.length + model.series.length;
    countEl.textContent = String(n);
    countEl.dataset.zero = n ? 'false' : 'true';
  }
}

function allDriveFilms() {
  const episodes = state.drive.series.flatMap(s => s.seasons.flatMap(sea => sea.episodes));
  return [...state.drive.movies, ...episodes];
}

function findDriveFilmById(id) {
  return allDriveFilms().find(f => f.id === id) || null;
}

function findDriveSeriesByKey(key) {
  return state.drive.series.find(s => s.key === key) || null;
}

function driveFileForPlayer(film) {
  const file = film?.driveFile || {};
  return {
    name: file.name || ((film?.title || 'video') + '.mp4'),
    format: file.mimeType || '',
    size: Number(file.size) || 0,
    length: Number(file.videoDurationMs) ? Number(file.videoDurationMs) / 1000 : 0,
    driveFileId: file.id || film?.driveFileId || '',
    source: 'drive',
    subtitles: Array.isArray(file.subtitles) ? file.subtitles : []
  };
}

function driveStreamUrl(fileId) {
  const token = state.drive.token || '';
  return `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true&access_token=${encodeURIComponent(token)}`;
}

async function importDriveVideos() {
  const d = state.drive;
  if (!d.connected) { d.error = 'Connect Google Drive first.'; renderDrive(); return; }
  if (d.importing) return;
  d.importing = true;
  d.error = '';
  d.note = '';
  d.progress = 'Reading folder list from Google Drive…';
  renderDrive();
  try {
    const baseParams = driveCorporaParams();
    const folderQuery = `mimeType = '${DRIVE_FOLDER_MIME}' and trashed = false`;
    const folderData = await driveListAll('/files', {
      q: folderQuery,
      fields: 'nextPageToken,files(id,name,parents)',
      ...baseParams
    }, 5);
    const folderMap = new Map();
    for (const folder of folderData.files) if (folder?.id) folderMap.set(folder.id, folder);
    const targetFolderId = d.chain.length > 1 ? d.chain[d.chain.length - 1].id : '';
    const targetSet = new Set();
    if (targetFolderId) {
      targetSet.add(targetFolderId);
      if (d.recursive) {
        for (const [id, folder] of folderMap) {
          let current = folder.parents?.[0] || '';
          const seen = new Set();
          while (current && !seen.has(current)) {
            seen.add(current);
            if (current === targetFolderId) { targetSet.add(id); break; }
            current = folderMap.get(current)?.parents?.[0] || '';
          }
        }
      }
    }
    const inTarget = file => {
      if (!targetFolderId) return d.recursive || true;
      const parent = file.parents?.[0] || '';
      return d.recursive ? targetSet.has(parent) : parent === targetFolderId;
    };
    const targetParentClause = targetFolderId && !d.recursive ? ` and '${targetFolderId}' in parents` : '';
    d.progress = 'Listing video files from Google Drive…';
    renderDrive();
    const videoQuery = `trashed = false and (` +
      `mimeType contains 'video/' or name contains '.mp4' or name contains '.m4v' or name contains '.webm' or ` +
      `name contains '.mov' or name contains '.mkv' or name contains '.avi' or name contains '.ogv')` + targetParentClause;
    const videoData = await driveListAll('/files', {
      q: videoQuery,
      fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,thumbnailLink,parents,webViewLink,driveId,videoMediaMetadata)',
      ...baseParams
    }, Math.ceil(DRIVE_MAX_FILES / 100));
    const videos = videoData.files.filter(driveIsVideo).filter(inTarget).slice(0, DRIVE_MAX_FILES);

    d.progress = 'Checking available subtitles…';
    renderDrive();
    let subtitleFiles = [];
    try {
      const subQuery = `trashed = false and (name contains '.vtt' or name contains '.srt')` + targetParentClause;
      const subData = await driveListAll('/files', {
        q: subQuery,
        fields: 'nextPageToken,files(id,name,mimeType,parents)',
        ...baseParams
      }, 3);
      subtitleFiles = subData.files.filter(driveIsSubtitle).filter(inTarget);
    } catch (error) {
      if (error?.needsAuth) throw error;
    }
    const subtitleMap = new Map();
    for (const sub of subtitleFiles) {
      const base = String(sub.name || '').replace(/\.[a-z0-9]{2,5}$/i, '').toLowerCase();
      const parent = sub.parents?.[0] || '';
      const key = parent + '|' + base;
      if (!subtitleMap.has(key)) subtitleMap.set(key, []);
      subtitleMap.get(key).push({ id: sub.id, name: sub.name, mimeType: sub.mimeType || '' });
    }
    const parentOf = file => file.parents?.[0] || targetFolderId || '';
    const mapped = videos.map(file => {
      const parentId = parentOf(file);
      const base = String(file.name || '').replace(/\.[a-z0-9]{2,5}$/i, '').toLowerCase();
      return {
        id: file.id,
        name: file.name || 'Video',
        mimeType: file.mimeType || '',
        size: Number(file.size) || 0,
        modifiedTime: file.modifiedTime || '',
        thumbnailLink: file.thumbnailLink || '',
        webViewLink: file.webViewLink || `https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`,
        driveId: file.driveId || d.driveId || '',
        parentId,
        folderPath: drivePathForFolder(parentId, folderMap),
        videoDurationMs: Number(file.videoMediaMetadata?.durationMillis) || 0,
        subtitles: subtitleMap.get(parentId + '|' + base) || []
      };
    });
    if (!mapped.length) {
      d.note = 'No accessible video files were found in this Google Drive location. Check that the folder contains video files and that your account can read them.';
      d.progress = '';
      return;
    }
    d.library = {
      files: mapped,
      updatedAt: Date.now(),
      sourceName: d.chain.map(x => x.name).join(' / ')
    };
    try {
      if (!saveJSON(STORAGE.driveLibrary, d.library)) {
        d.note = 'Videos are loaded for this session, but this browser could not save the library locally (storage is full).';
      }
    } catch {}
    rebuildDriveModel();
    drivePersistSource();
    const parts = [];
    if (d.movies.length) parts.push(d.movies.length + (d.movies.length === 1 ? ' movie' : ' movies'));
    if (d.series.length) parts.push(d.series.length + (d.series.length === 1 ? ' series' : ' series'));
    d.note = `Imported ${mapped.length} video${mapped.length === 1 ? '' : 's'} (${parts.join(', ')}).`;
    if (videoData.truncated) d.note += ` Listing stopped at the first ${DRIVE_MAX_FILES} videos; choose a smaller folder for the rest.`;
    if (subtitleFiles.length) d.note += ` Found ${subtitleFiles.length} subtitle file${subtitleFiles.length === 1 ? '' : 's'}.`;
    d.loaded = true;
  } catch (error) {
    if (!error?.needsAuth) d.error = error?.message || 'Google Drive import failed.';
  } finally {
    d.importing = false;
    d.progress = '';
    renderDrive();
  }
}

function driveMovieCardHTML(film) {
  return filmCardHTML(film);
}

function driveSeriesCardHTML(series) {
  const fallback = svgThumb(series.title, 'tv');
  return `<button type="button" class="card" data-drive-series-id="${esc(series.key)}" aria-label="Open series ${esc(series.title)}">
    <span class="card-art">
      <img src="${esc(series.thumb || fallback)}" data-fallback="${esc(fallback)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">
      <span class="card-badge drive">SERIES</span>
      ${series.year ? `<span class="card-year">${esc(series.year)}</span>` : ''}
      <span class="card-play" aria-hidden="true">▶</span>
    </span>
    <span class="card-body"><span class="card-title">${esc(series.title)}</span><span class="card-sub">${series.seasonCount} season${series.seasonCount === 1 ? '' : 's'} · ${series.episodeCount} episode${series.episodeCount === 1 ? '' : 's'}</span></span>
  </button>`;
}

function driveMatchesQuery(item, query) {
  const tokens = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack = [item.title, item.altTitle, item.creator, item.desc, item.driveFile?.folderPath, item.key]
    .filter(Boolean).join(' ').toLowerCase();
  return tokens.every(token => haystack.includes(token));
}

function renderDriveLibrary() {
  const d = state.drive;
  const grid = $('driveGrid');
  const stateEl = $('driveState');
  if (!grid || !stateEl) return;
  const movies = d.movies.filter(f => driveMatchesQuery(f, d.query));
  const series = d.series.filter(s => driveMatchesQuery(s, d.query));
  const total = d.movies.length + d.series.length;
  const summary = $('driveSummary');
  if (summary) {
    if (!d.library.files.length) summary.textContent = 'No Google Drive videos imported yet.';
    else summary.textContent = `${d.movies.length} movie${d.movies.length === 1 ? '' : 's'} · ${d.series.length} series · ${d.library.files.length} video file${d.library.files.length === 1 ? '' : 's'}${d.library.sourceName ? ' · from ' + d.library.sourceName : ''}${d.library.updatedAt ? ' · updated ' + timeAgo(d.library.updatedAt) : ''}`;
  }
  if (!d.library.files.length) {
    grid.innerHTML = '';
    grid.classList.add('hidden');
    stateBox(stateEl, {
      html: d.connected
        ? '<strong>Your Drive library is empty</strong><span>Choose a shared drive or folder above and press <strong>Import videos</strong>. Only files your Google account can already read are listed.</span>'
        : (d.error ? `<strong>Google Drive is not connected</strong><span>${esc(d.error)}</span>` : '<strong>Connect Google Drive to begin</strong><span>Add your public OAuth Client ID, connect with read-only access, then choose a shared folder or shared drive. Imported videos stay on this device until you refresh them.</span>')
    });
    return;
  }
  if (!movies.length && !series.length) {
    grid.innerHTML = '';
    grid.classList.add('hidden');
    stateBox(stateEl, { html: `<strong>No Drive titles match “${esc(d.query)}”</strong><span>Try a shorter title, episode name or folder name.</span>` });
    return;
  }
  stateBox(stateEl, {});
  grid.classList.remove('hidden');
  grid.innerHTML = [...movies.map(driveMovieCardHTML), ...series.map(driveSeriesCardHTML)].join('');
}

function driveStatusInfo() {
  const d = state.drive;
  if (d.connecting) return { cls: 'dot warn', text: 'Waiting for Google sign-in…' };
  if (d.connected) {
    const until = d.expiresAt ? new Date(d.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    return { cls: 'dot', text: 'Connected with read-only access' + (until ? ` · access valid until ${until}` : '') };
  }
  if (!driveClientId()) return { cls: 'dot warn', text: 'Google Drive is not configured. Add your public OAuth Client ID below.' };
  if (d.error) return { cls: 'dot bad', text: d.error };
  return { cls: 'dot warn', text: 'Ready to connect. Press Connect Google Drive.' };
}

function renderDrive() {
  const d = state.drive;
  const statusEl = $('driveStatusText');
  const dotEl = $('driveDot');
  if (!statusEl || !dotEl) return;
  const info = driveStatusInfo();
  dotEl.className = info.cls;
  statusEl.textContent = info.text;
  const input = $('driveClientIdInput');
  if (input && document.activeElement !== input) input.value = d.clientId || '';
  const connectBtn = $('driveConnectBtn');
  if (connectBtn) {
    connectBtn.hidden = d.connected;
    connectBtn.disabled = d.connecting || d.importing;
    connectBtn.textContent = d.connecting ? 'Connecting…' : 'Connect Google Drive';
  }
  const disconnectBtn = $('driveDisconnectBtn');
  if (disconnectBtn) disconnectBtn.classList.toggle('hidden', !d.connected);
  const sharedSelect = $('driveSharedSelect');
  if (sharedSelect) {
    const options = ['<option value="">My Drive</option>', ...d.drives.map(x => `<option value="${esc(x.id)}">${esc(x.name || 'Shared drive')}</option>`)];
    sharedSelect.innerHTML = options.join('');
    sharedSelect.value = d.driveId || '';
    sharedSelect.disabled = !d.connected || d.importing;
  }
  const folderSelect = $('driveFolderSelect');
  if (folderSelect) {
    const options = [`<option value="">Entire ${esc(d.driveName || 'drive')} (all accessible videos)</option>`,
      ...d.folders.map(f => `<option value="${esc(f.id)}">${esc(f.name || 'Folder')}</option>`)];
    folderSelect.innerHTML = options.join('');
    folderSelect.disabled = !d.connected || d.importing;
  }
  const breadcrumb = $('driveBreadcrumb');
  if (breadcrumb) {
    const chain = Array.isArray(d.chain) && d.chain.length ? d.chain : [{ id: '', name: 'My Drive' }];
    breadcrumb.innerHTML = '<span>Source:</span> ' + chain.map((part, index) =>
      index === chain.length - 1
        ? `<strong>${esc(part.name || 'Drive')}</strong>`
        : `<button type="button" data-drive-chain-index="${index}">${esc(part.name || 'Drive')}</button>`
    ).join(' <span aria-hidden="true">/</span> ');
  }
  const op = $('driveOperationStatus');
  if (op) {
    const text = d.progress || d.error || d.note || 'Connect with Google to list your shared drives and folders. Only files your Google account can read are shown. Owner download restrictions and expired access are respected; if a file cannot stream directly, use the official Google Drive preview or open it in Drive.';
    op.textContent = text;
    op.style.color = d.error ? 'var(--bad)' : d.progress ? 'var(--warn)' : 'var(--dim)';
  }
  const importBtn = $('driveImportBtn');
  if (importBtn) {
    importBtn.disabled = !d.connected || d.importing;
    importBtn.textContent = d.importing ? 'Importing…' : '⤓ Import videos';
  }
  const refreshBtn = $('driveRefreshBtn');
  if (refreshBtn) refreshBtn.disabled = d.importing;
  const search = $('driveSearchInput');
  if (search && document.activeElement !== search) search.value = d.query || '';
  renderDriveLibrary();
}

function openDriveSeries(key) {
  const series = findDriveSeriesByKey(key);
  if (!series) return;
  state.detail = { kind: 'driveSeries', series, key: 'series:drive:' + series.key, token: Symbol('series') };
  openDetailOverlay('Drive series');
  renderDriveSeriesDetail();
  recordHistory({
    key: 'series:drive:' + series.key, kind: 'film', refId: 'drive-series:' + series.key,
    title: series.title, year: series.year || '', image: series.thumb || '',
    sub: 'Google Drive series · ' + series.episodeCount + ' episodes'
  });
}

function renderDriveSeriesDetail() {
  const d = state.detail;
  if (!d || d.kind !== 'driveSeries') return;
  const series = findDriveSeriesByKey(d.series.key) || d.series;
  const key = 'series:drive:' + series.key;
  const on = isFav(key);
  const fallback = svgThumb(series.title, 'tv');
  const seasonsHTML = series.seasons.map(season => `
    <div class="season-block">
      <div class="season-head"><span>Season ${season.season}</span><span class="muted">${season.episodes.length} episode${season.episodes.length === 1 ? '' : 's'}</span></div>
      ${season.episodes.map(ep => `<div class="episode-row">
        <span class="ep-num">S${String(ep.season).padStart(2, '0')}E${String(ep.episode).padStart(2, '0')}</span>
        <span class="ep-name" title="${esc(ep.episodeTitle)}">${esc(ep.episodeTitle)}</span>
        <span class="ep-meta">${ep.runtime ? esc(ep.runtime) + ' · ' : ''}${ep.driveFile?.size ? esc(fmtSize(ep.driveFile.size)) : ''}</span>
        <button class="btn btn-primary tiny" type="button" data-drive-play-episode="${esc(ep.id)}">▶ Play</button>
      </div>`).join('')}
    </div>`).join('');
  $('detailBody').innerHTML = `
    <div class="detail-hero">
      <div class="detail-poster"><img src="${esc(series.thumb || fallback)}" data-fallback="${esc(fallback)}" alt="" referrerpolicy="no-referrer"></div>
      <div class="detail-main">
        <h2>${esc(series.title)}</h2>
        <div class="detail-meta">
          <span class="pill good">Plays here · Google Drive</span>
          <span class="pill">${series.seasonCount} season${series.seasonCount === 1 ? '' : 's'}</span>
          <span class="pill">${series.episodeCount} episode${series.episodeCount === 1 ? '' : 's'}</span>
          ${series.year ? `<span class="pill">${esc(series.year)}</span>` : ''}
        </div>
        <p class="detail-desc">Series grouped automatically from your imported Google Drive filenames and folders (S01E02, 1x02, Season/Episode or Ep patterns). Episode files stream with your read-only Google authorisation; nothing is uploaded or shared.</p>
        <div class="detail-actions" style="margin-top:16px">
          <button class="btn" type="button" data-fav-toggle="${esc(key)}" data-on="★ In watchlist" data-off="＋ Add to watchlist" aria-pressed="${on}">${on ? '★ In watchlist' : '＋ Add to watchlist'}</button>
          <button class="btn btn-primary" type="button" data-drive-play-episode="${esc(series.seasons[0]?.episodes[0]?.id || '')}">▶ Play first episode</button>
        </div>
      </div>
    </div>
    <div class="detail-section">
      <h3>Seasons &amp; episodes</h3>
      ${seasonsHTML || '<div class="notice info"><div>No episode files were grouped for this series.</div></div>'}
    </div>
    <div class="detail-section">
      <h3>Permissions &amp; playback</h3>
      <p class="muted">Anix uses the official Google Drive API with read-only access and only lists files your Google account can already open. It respects sharing permissions and owner download restrictions. If direct HTML5 playback is not permitted or the codec is unsupported, use the official Google Drive preview or open the file in Drive.</p>
    </div>`;
  syncFavButtons();
}

function playDriveFilmById(filmId) {
  const film = findDriveFilmById(filmId);
  if (!film) { toast('That Drive video is not in the imported library. Import or refresh it first.'); return; }
  openPlayer({ film, file: driveFileForPlayer(film), files: null, startAt: null });
}

function renderDriveFilmDetail(film) {
  const fallback = svgThumb(film.title, 'film');
  const key = 'film:' + film.id;
  const on = isFav(key);
  const file = film.driveFile || {};
  const pills = [];
  if (film.year) pills.push(`<span class="pill">${esc(film.year)}</span>`);
  if (film.runtime) pills.push(`<span class="pill">${esc(film.runtime)}</span>`);
  if (file.size) pills.push(`<span class="pill">${esc(fmtSize(file.size))}</span>`);
  if (file.modifiedTime) pills.push(`<span class="pill">Modified ${esc(String(file.modifiedTime).slice(0, 10))}</span>`);
  pills.push('<span class="pill good">Plays here · Google Drive</span>');
  const subtitles = Array.isArray(file.subtitles) ? file.subtitles : [];
  $('detailBody').innerHTML = `
    <div class="detail-hero">
      <div class="detail-poster"><img src="${esc(film.thumb || fallback)}" data-fallback="${esc(fallback)}" alt="" referrerpolicy="no-referrer"></div>
      <div class="detail-main">
        <h2>${esc(film.title)}</h2>
        <div class="detail-meta">${pills.join('')}</div>
        <p class="detail-desc">${esc(film.altTitle || film.title)}${file.folderPath ? ' · Folder: ' + esc(file.folderPath) : ''}. ${subtitles.length ? subtitles.length + ' subtitle file' + (subtitles.length === 1 ? '' : 's') + ' found beside this video.' : 'No matching .vtt or .srt subtitle file was found in the same folder.'}</p>
        <div class="detail-actions" style="margin-top:16px">
          <button class="btn btn-primary" type="button" id="driveWatchBtn">▶ Watch now</button>
          <button class="btn" type="button" data-fav-toggle="${esc(key)}" data-on="★ In watchlist" data-off="＋ Add to watchlist" aria-pressed="${on}">${on ? '★ In watchlist' : '＋ Add to watchlist'}</button>
          <a class="btn btn-ghost" href="${esc(film.archiveUrl)}" target="_blank" rel="noopener">Open in Google Drive ↗</a>
        </div>
      </div>
    </div>
    <div class="detail-section">
      <h3>File details</h3>
      <div class="files-box">
        <div class="muted">File: ${esc(file.name || film.title)} · ${esc(file.mimeType || 'video')} ${file.size ? '· ' + esc(fmtSize(file.size)) : ''}</div>
        ${subtitles.length ? '<div class="muted" style="margin-top:6px">Subtitles: ' + subtitles.map(s => esc(s.name)).join(', ') + '</div>' : ''}
      </div>
    </div>
    <div class="detail-section">
      <h3>Permissions &amp; playback</h3>
      <p class="muted">This file streams directly from Google Drive using your read-only authorisation. Anix does not proxy, copy, bypass or share the file. If direct playback fails (owner download restrictions, expired access or an unsupported codec), use the official Google Drive preview or open the file in Drive.</p>
    </div>`;
  const btn = $('driveWatchBtn');
  if (btn) btn.addEventListener('click', () => { closeDetails(); openPlayer({ film, file: driveFileForPlayer(film), files: null, startAt: null }); });
  syncFavButtons();
}

async function driveAttachSubtitles(player, video) {
  if (!player || !Array.isArray(player.file?.subtitles) || !player.file.subtitles.length) return;
  player.trackUrls = [];
  for (let index = 0; index < player.file.subtitles.length; index++) {
    const sub = player.file.subtitles[index];
    if (!sub?.id) continue;
    try {
      let text = await driveFetch('/files/' + encodeURIComponent(sub.id), { query: { alt: 'media', supportsAllDrives: 'true' }, text: true, timeout: 30000 });
      if (!state.player || state.player.token !== player.token) return;
      if (/\.srt$/i.test(sub.name || '')) {
        text = 'WEBVTT\n\n' + String(text).replace(/\r/g, '').replace(/^\d+\s*$/gm, '').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
      } else if (!/^WEBVTT/i.test(text)) {
        text = 'WEBVTT\n\n' + text;
      }
      const blob = new Blob([text], { type: 'text/vtt' });
      const url = URL.createObjectURL(blob);
      player.trackUrls.push(url);
      const track = document.createElement('track');
      track.kind = 'subtitles';
      const base = String(sub.name || '').replace(/\.[a-z0-9]{2,5}$/i, '');
      const langMatch = base.match(/[._-]([a-z]{2,3})$/i);
      track.label = langMatch ? langMatch[1].toUpperCase() : (index === 0 ? 'Subtitles' : 'Subtitles ' + (index + 1));
      track.srclang = langMatch ? langMatch[1].toLowerCase() : 'en';
      track.src = url;
      if (index === 0) track.default = true;
      video.appendChild(track);
    } catch (error) {
      if (error?.needsAuth) return;
    }
  }
}

function driveShowPreview() {
  const p = state.player;
  if (!p) return;
  const fileId = p.file?.driveFileId || p.film?.driveFileId || String(p.film?.id || '').replace(/^drive:/, '');
  if (!fileId) { toast('No Drive file is selected.'); return; }
  const layer = $('drivePreviewLayer');
  const mount = $('drivePreviewMount');
  if (!layer || !mount) return;
  mount.innerHTML = '';
  const frame = document.createElement('iframe');
  frame.className = 'drive-preview-iframe';
  frame.title = 'Google Drive preview';
  frame.allow = 'autoplay; fullscreen; encrypted-media';
  frame.setAttribute('allowfullscreen', '');
  frame.referrerPolicy = 'no-referrer';
  frame.src = 'https://drive.google.com/file/d/' + encodeURIComponent(fileId) + '/preview';
  mount.appendChild(frame);
  layer.classList.remove('hidden');
  try { $('playerVideo').pause(); } catch {}
  const note = $('drivePreviewNote');
  if (note) note.textContent = 'Using Google Drive’s official preview player. Direct HTML5 playback failed or you chose this fallback. Your browser must be signed in to a Google account that can access this file.';
}

function driveHidePreview() {
  const layer = $('drivePreviewLayer');
  const mount = $('drivePreviewMount');
  if (mount) mount.innerHTML = '';
  if (layer) layer.classList.add('hidden');
}

function driveSetClientIdFromInput() {
  const input = $('driveClientIdInput');
  const value = String(input?.value || '').trim();
  if (value && !/\.apps\.googleusercontent\.com$/i.test(value)) {
    state.drive.error = 'That does not look like a Google OAuth Web Client ID. It usually ends with .apps.googleusercontent.com.';
    renderDrive();
    return;
  }
  state.drive.clientId = value;
  state.drive.error = '';
  state.drive.note = value ? 'Client ID saved in this browser. Press Connect Google Drive to sign in.' : 'Client ID cleared.';
  try { saveJSON(STORAGE.driveClientId, value); } catch {}
  renderDrive();
}

function driveInit() {
  if (!driveUiWired) {
    driveUiWired = true;
    $('driveSaveClientId')?.addEventListener('click', driveSetClientIdFromInput);
    $('driveConnectBtn')?.addEventListener('click', () => driveConnect({ silent: false }));
    $('driveDisconnectBtn')?.addEventListener('click', () => {
      try { if (window.google?.accounts?.oauth2?.revoke) window.google.accounts.oauth2.revoke(state.drive.token || '', () => {}); } catch {}
      clearDriveAuth('');
      state.drive.note = 'Disconnected. Imported library metadata stays on this device; playback needs a new connection.';
      renderDrive();
      renderProviders();
    });
    $('driveSharedSelect')?.addEventListener('change', event => selectDriveSource(event.target.value));
    $('driveOpenFolderBtn')?.addEventListener('click', () => openDriveFolder($('driveFolderSelect')?.value || ''));
    $('driveUpBtn')?.addEventListener('click', driveGoUp);
    $('driveImportBtn')?.addEventListener('click', importDriveVideos);
    $('driveDirectInput')?.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); driveOpenDirect(); } });
    $('driveRefreshBtn')?.addEventListener('click', async () => {
      if (!state.drive.connected) { renderDrive(); return; }
      state.drive.note = 'Refreshing shared drives and folders…';
      renderDrive();
      try { await refreshDriveSources(); state.drive.note = 'Drive folders refreshed.'; } catch (error) { if (!error?.needsAuth) state.drive.error = error?.message || 'Refresh failed.'; }
      renderDrive();
      renderProviders();
    });
    $('driveRecursive')?.addEventListener('change', event => { state.drive.recursive = Boolean(event.target.checked); });
    $('driveSearchInput')?.addEventListener('input', event => { state.drive.query = event.target.value; renderDriveLibrary(); });
    $('driveBreadcrumb')?.addEventListener('click', async event => {
      const btn = event.target instanceof Element ? event.target.closest('[data-drive-chain-index]') : null;
      if (!btn) return;
      const index = Number(btn.dataset.driveChainIndex);
      if (!Number.isInteger(index) || index < 0 || index >= state.drive.chain.length - 1) return;
      state.drive.chain = state.drive.chain.slice(0, index + 1);
      await loadDriveFolders();
      drivePersistSource();
      renderDrive();
    });
    document.addEventListener('click', event => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const seriesCard = target.closest('[data-drive-series-id]');
      if (seriesCard) { openDriveSeries(seriesCard.dataset.driveSeriesId); return; }
      const episodeBtn = target.closest('[data-drive-play-episode]');
      if (episodeBtn) { playDriveFilmById(episodeBtn.dataset.drivePlayEpisode); return; }
    });
    $('playerPreviewBtn')?.addEventListener('click', driveShowPreview);
    $('playerErrorPreviewBtn')?.addEventListener('click', driveShowPreview);
    $('drivePreviewClose')?.addEventListener('click', driveHidePreview);
  }
  if ($('driveRecursive')) $('driveRecursive').checked = state.drive.recursive !== false;
  const rec = $('driveRecursive');
  if (rec) state.drive.recursive = Boolean(rec.checked);
  if ($('driveSharedSelect') && state.drive.drives.length === 0) {
    // Initial paint uses My Drive until the user connects.
  }
  renderDrive();
  if (state.drive.clientId && !state.drive.connected && !state.drive.connecting && !state.drive.silentTried) {
    state.drive.silentTried = true;
    let wasConnected = false;
    try { wasConnected = localStorage.getItem(STORAGE.driveWasConnected) === '1'; } catch {}
    if (wasConnected) driveConnect({ silent: true });
  }
}

window.addEventListener('beforeunload', () => {
  try { if (state.drive.token) localStorage.removeItem(STORAGE.driveLibrary + '.token'); } catch {}
});

window.driveInit = driveInit;
window.renderDrive = renderDrive;
window.rebuildDriveModel = rebuildDriveModel;
window.driveSetClientIdFromInput = driveSetClientIdFromInput;
window.driveConnect = driveConnect;
window.driveListAll = driveListAll;
window.driveFetch = driveFetch;
window.driveBuildModelFromFiles = driveBuildModelFromFiles;
window.parseDriveEpisodeForTest = (file) => {
  const model = driveBuildModelFromFiles([{ id: 'test', name: file.name, mimeType: 'video/mp4', folderPath: file.folderPath || '' }]);
  return { movies: model.movies.length, series: model.series.map(s => ({ title: s.title, seasons: s.seasons.map(x => ({ season: x.season, episodes: x.episodes.map(e => e.episode) })) })) };
};
window.driveAttachSubtitles = driveAttachSubtitles;
window.driveShowPreview = driveShowPreview;
window.driveHidePreview = driveHidePreview;
window.driveIsVideo = driveIsVideo;
