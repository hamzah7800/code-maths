/* HZ OS 0.1 persisted state, themes, backup and reset. Sensitive credentials (native session
 * tokens, passwords) are never written to IndexedDB or backups. */
import { idb } from './idb.js';

export const HZ_VERSION = '0.1.0';
export const STATE_KEY = 'desktop-state';

export const BUILTIN_APPS = ['files', 'store', 'games', 'wasm', 'webgl', 'linux', 'minecraft', 'wine', 'settings', 'about'];
export const STORE_APP_IDS = ['calculator', 'notes'];

export function defaultState() {
  return {
    version: 2,
    wallpaper: 'aurora',
    theme: 'navy',
    accent: 'blue',
    iconPositions: {},
    installedApps: [],
    installedGames: ['byte-runner'],
    installedStore: {},
    favourites: { apps: [], games: [] },
    recents: { apps: [], games: [] },
    preferences: { lowMemoryMode: false, reduceMotion: false, restoreSession: true, showSeconds: false },
    windowSettings: {},
    lastSession: { windows: [] },
    updatedAt: Date.now()
  };
}

let state = defaultState();
let saveTimer = null;
let ready = false;
const listeners = new Set();

export function getState() { return state; }
export function isStateReady() { return ready; }
export function onStateChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(reason) { for (const fn of listeners) { try { fn(state, reason); } catch {} } }

function mergeLoaded(loaded) {
  const base = defaultState();
  if (!loaded || typeof loaded !== 'object') return base;
  const out = { ...base, ...loaded };
  out.preferences = { ...base.preferences, ...(loaded.preferences || {}) };
  out.favourites = { ...base.favourites, ...(loaded.favourites || {}) };
  out.recents = { apps: [], games: [], ...(loaded.recents || {}) };
  const migrated = loaded.version === base.version;
  out.iconPositions = migrated && loaded.iconPositions && typeof loaded.iconPositions === 'object' ? loaded.iconPositions : {};
  out.windowSettings = migrated && loaded.windowSettings && typeof loaded.windowSettings === 'object' ? loaded.windowSettings : {};
  out.installedApps = Array.isArray(loaded.installedApps) ? loaded.installedApps.filter((id) => STORE_APP_IDS.includes(id)) : [];
  out.installedGames = Array.isArray(loaded.installedGames) ? loaded.installedGames.filter((id) => typeof id === 'string') : base.installedGames;
  out.installedStore = loaded.installedStore && typeof loaded.installedStore === 'object' ? loaded.installedStore : {};
  out.lastSession = loaded.lastSession && Array.isArray(loaded.lastSession.windows)
    ? { windows: loaded.lastSession.windows.filter((w) => w && typeof w.appId === 'string').slice(0, 12) }
    : { windows: [] };
  out.favourites.apps = Array.isArray(out.favourites.apps) ? out.favourites.apps : [];
  out.favourites.games = Array.isArray(out.favourites.games) ? out.favourites.games : [];
  out.recents.apps = Array.isArray(out.recents.apps) ? out.recents.apps.slice(0, 8) : [];
  out.recents.games = Array.isArray(out.recents.games) ? out.recents.games.slice(0, 12) : [];
  return out;
}

export async function loadState() {
  let loaded = null;
  try { loaded = await idb.get('kv', STATE_KEY); } catch { loaded = null; }
  state = mergeLoaded(loaded);
  ready = true;
  applyAppearance();
  emit('load');
  return state;
}

export function mutate(fn, options = {}) {
  fn(state);
  state.updatedAt = Date.now();
  applyAppearance();
  emit(options.reason || 'mutate');
  if (options.immediate) return saveStateNow();
  return saveStateSoon();
}

export function saveStateSoon() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; saveStateNow().catch(() => {}); }, 180);
  return Promise.resolve();
}

export async function saveStateNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  try { await idb.set('kv', STATE_KEY, state); return true; }
  catch { return false; }
}

export function applyAppearance() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = state.theme || 'navy';
  root.dataset.accent = state.accent || 'blue';
  root.dataset.wallpaper = state.wallpaper || 'aurora';
  root.dataset.reduceMotion = state.preferences && state.preferences.reduceMotion ? 'true' : 'false';
  root.dataset.lowMemory = state.preferences && state.preferences.lowMemoryMode ? 'true' : 'false';
}

export function recordRecent(kind, id) {
  if (!['apps', 'games'].includes(kind) || !id) return;
  mutate((s) => {
    const list = s.recents[kind].filter((item) => item !== id);
    list.unshift(id);
    s.recents[kind] = list.slice(0, kind === 'apps' ? 8 : 12);
  }, { reason: 'recents' });
}

export function toggleFavourite(kind, id) {
  let added = false;
  mutate((s) => {
    if (!['apps', 'games'].includes(kind)) return;
    const list = s.favourites[kind] || [];
    if (list.includes(id)) s.favourites[kind] = list.filter((item) => item !== id);
    else { s.favourites[kind] = [...list, id]; added = true; }
  }, { reason: 'favourites', immediate: true });
  return added;
}

export function exportBackup(vfsPayload) {
  return {
    app: 'hz-os',
    version: HZ_VERSION,
    exportedAt: new Date().toISOString(),
    containsCredentials: false,
    state: { ...state, lastSession: { windows: [] } },
    vfs: vfsPayload || null
  };
}

export function validateBackup(payload) {
  if (!payload || payload.app !== 'hz-os' || !payload.state || typeof payload.state !== 'object') throw new Error('Not a valid HZ OS backup');
  if (payload.version && !/^0\.1\./.test(String(payload.version))) throw new Error('Unsupported backup version ' + payload.version);
  return true;
}

export function applyBackupState(payload) {
  validateBackup(payload);
  state = mergeLoaded(payload.state);
  applyAppearance();
  emit('import');
  return state;
}

export async function resetState() {
  state = defaultState();
  await idb.clear('kv').catch(() => {});
  await saveStateNow();
  applyAppearance();
  emit('reset');
  return state;
}

export async function clearRecents() {
  mutate((s) => { s.recents = { apps: [], games: [] }; }, { reason: 'recents', immediate: true });
}
