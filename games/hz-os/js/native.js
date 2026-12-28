/* HZ OS 0.1 native companion client.
 *
 * Only a loopback URL is accepted (http://127.0.0.1:<port> or http://localhost:<port>).
 * Pairing exchanges a short pairing code for a random session token. The session token is
 * kept in memory and sessionStorage only (never IndexedDB, never in backups, never exposed to
 * game iframes). Requests require the token and the runtime validates Origin on its side. */

export const DEFAULT_NATIVE_BASE = 'http://127.0.0.1:47800';
const SESSION_KEY = 'hz.native.session';

let sessionToken = null;
let nativeBase = DEFAULT_NATIVE_BASE;
let connected = false;
let lastError = '';
let lastStatus = null;

export class NativeError extends Error {
  constructor(message, code = 'NATIVE_ERROR', status = 0) {
    super(message || 'Native runtime error');
    this.name = 'NativeError';
    this.code = code;
    this.status = status;
  }
}

export function normalizeNativeBase(input) {
  const raw = String(input == null ? '' : input).trim() || DEFAULT_NATIVE_BASE;
  let parsed;
  try { parsed = new URL(raw); } catch { throw new NativeError('Native URL must be a loopback http://127.0.0.1:<port> or http://localhost:<port> address.', 'BAD_NATIVE_URL'); }
  if (parsed.protocol !== 'http:') throw new NativeError('Native runtime URL must use http:// on loopback only.', 'BAD_NATIVE_URL');
  const host = parsed.hostname.toLowerCase();
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) throw new NativeError('Native runtime must run on loopback (127.0.0.1 or localhost). Remote hosts are rejected.', 'BAD_NATIVE_URL');
  if (parsed.username || parsed.password) throw new NativeError('Credentials in the native URL are not allowed.', 'BAD_NATIVE_URL');
  if (parsed.pathname !== '/' && parsed.pathname !== '') throw new NativeError('Native runtime URL must not contain a path.', 'BAD_NATIVE_URL');
  const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new NativeError('Native runtime port must be between 1024 and 65535.', 'BAD_NATIVE_URL');
  return 'http://' + (host === 'localhost' ? 'localhost' : host === '[::1]' ? '[::1]' : '127.0.0.1') + ':' + port;
}

function safeSessionStorageGet() {
  try { return sessionStorage.getItem(SESSION_KEY); } catch { return null; }
}
function safeSessionStorageSet(value) {
  try { if (value) sessionStorage.setItem(SESSION_KEY, value); else sessionStorage.removeItem(SESSION_KEY); } catch {}
}
function safeSessionStorageRemove() { try { sessionStorage.removeItem(SESSION_KEY); } catch {} }

export function getNativeBase() { return nativeBase; }
export function isNativeConnected() { return connected; }
export function getNativeError() { return lastError; }
export function getNativeStatus() { return lastStatus ? { ...lastStatus } : null; }
export function hasNativeSessionInMemory() { return Boolean(sessionToken); }

export function getNativeState() {
  return {
    connected,
    baseUrl: nativeBase,
    paired: Boolean(sessionToken),
    lastError,
    status: lastStatus ? { ...lastStatus } : null
  };
}

export function disconnectLocal(reason = 'Disconnected from native runtime') {
  sessionToken = null;
  connected = false;
  lastStatus = null;
  lastError = reason;
  safeSessionStorageRemove();
  return getNativeState();
}

async function timedFetch(url, options, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(url, { ...options, signal: controller.signal, cache: 'no-store', credentials: 'omit', mode: 'cors' }); }
  finally { clearTimeout(timer); }
}

async function readJsonResponse(res) {
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const code = data && data.code ? String(data.code) : 'HTTP_' + res.status;
    const message = data && data.error ? String(data.error) : ('Native runtime returned HTTP ' + res.status);
    throw new NativeError(message, code, res.status);
  }
  return data;
}

export async function pairNative(baseInput, code) {
  const base = normalizeNativeBase(baseInput);
  const pairingCode = String(code == null ? '' : code).trim();
  if (pairingCode.length < 8) throw new NativeError('Enter the pairing code printed by the native companion (at least 8 characters).', 'BAD_PAIRING_CODE');
  let res;
  try {
    res = await timedFetch(base + '/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ code: pairingCode })
    });
  } catch (error) {
    connected = false;
    lastError = error && error.name === 'AbortError' ? 'Native runtime did not answer in time.' : 'Could not reach the native runtime on loopback. Start games/hz-os/native and try again.';
    throw new NativeError(lastError, 'NATIVE_UNREACHABLE', 0);
  }
  const data = await readJsonResponse(res);
  if (!data || typeof data.sessionToken !== 'string' || data.sessionToken.length < 16) throw new NativeError('Native runtime returned an invalid pairing response.', 'BAD_PAIR');
  sessionToken = data.sessionToken;
  nativeBase = base;
  connected = true;
  lastError = '';
  safeSessionStorageSet(JSON.stringify({ base, token: sessionToken }));
  await refreshNativeStatus();
  return getNativeState();
}

export async function restoreNativeSession() {
  let saved = null;
  try { saved = JSON.parse(safeSessionStorageGet() || 'null'); } catch { saved = null; }
  if (!saved || typeof saved.token !== 'string' || typeof saved.base !== 'string') return getNativeState();
  try {
    nativeBase = normalizeNativeBase(saved.base);
  } catch { safeSessionStorageRemove(); return getNativeState(); }
  sessionToken = saved.token;
  try {
    await refreshNativeStatus();
    connected = true;
    lastError = '';
  } catch {
    sessionToken = null;
    connected = false;
    lastStatus = null;
    lastError = 'Saved native session is no longer valid. Pair again.';
    safeSessionStorageRemove();
  }
  return getNativeState();
}

export async function nativeRequest(path, options = {}) {
  if (!sessionToken) throw new NativeError('Native runtime is not paired. Open Linux Native and pair first.', 'NOT_PAIRED', 0);
  const method = String(options.method || 'GET').toUpperCase();
  const headers = { 'Accept': 'application/json', 'Authorization': 'Bearer ' + sessionToken };
  let body;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  let res;
  try {
    res = await timedFetch(nativeBase + path, { method, headers, body }, options.timeoutMs || 15000);
  } catch (error) {
    if (error && error.name === 'AbortError') throw new NativeError('Native runtime request timed out.', 'NATIVE_TIMEOUT', 0);
    connected = false;
    lastError = 'Native runtime disconnected.';
    throw new NativeError('Could not reach the native runtime. It may have stopped or been disconnected.', 'NATIVE_UNREACHABLE', 0);
  }
  if (res.status === 401 || res.status === 403) {
    let data = null;
    try { data = await res.clone().json(); } catch {}
    if (res.status === 401) {
      disconnectLocal('Native session expired. Pair again.');
      throw new NativeError('Native session expired. Pair again.', 'NATIVE_UNAUTHORISED', 401);
    }
    throw new NativeError((data && data.error) || 'Native runtime rejected the request (origin or permission check).', (data && data.code) || 'NATIVE_FORBIDDEN', res.status);
  }
  return readJsonResponse(res);
}

export async function refreshNativeStatus() {
  if (!sessionToken) { connected = false; return getNativeState(); }
  try {
    const data = await nativeRequest('/api/status');
    lastStatus = data || null;
    connected = true;
    lastError = '';
    return getNativeState();
  } catch (error) {
    if (error.code === 'NATIVE_UNAUTHORISED' || error.code === 'NATIVE_UNREACHABLE') {
      connected = false;
      lastError = error.message;
    }
    throw error;
  }
}

export async function unpairNative() {
  try { if (sessionToken) await nativeRequest('/api/unpair', { method: 'POST', body: {} }); } catch {}
  return disconnectLocal('Paired native runtime disconnected.');
}

export const nativeApi = {
  status: () => nativeRequest('/api/status'),
  apps: () => nativeRequest('/api/apps'),
  launchApp: (appId, approve = false) => nativeRequest('/api/apps/launch', { method: 'POST', body: { appId: String(appId), approve: approve === true } }),
  processes: () => nativeRequest('/api/processes'),
  processLogs: (id) => nativeRequest('/api/processes/logs?id=' + encodeURIComponent(String(id))),
  terminateProcess: (id) => nativeRequest('/api/processes/terminate', { method: 'POST', body: { id: String(id) } }),
  fsRoots: () => nativeRequest('/api/fs/roots'),
  fsList: (rootId, path) => nativeRequest('/api/fs/list?root=' + encodeURIComponent(String(rootId)) + '&path=' + encodeURIComponent(String(path || '/'))),
  fsRead: (rootId, path, encoding = 'utf8') => nativeRequest('/api/fs/read?root=' + encodeURIComponent(String(rootId)) + '&path=' + encodeURIComponent(String(path || '/')) + '&encoding=' + encodeURIComponent(encoding), { timeoutMs: 25000 }),
  fsWrite: (rootId, path, content, encoding = 'utf8') => nativeRequest('/api/fs/write', { method: 'POST', body: { root: String(rootId), path: String(path), content: String(content), encoding } }),
  fsMkdir: (rootId, path) => nativeRequest('/api/fs/mkdir', { method: 'POST', body: { root: String(rootId), path: String(path) } }),
  fsRename: (rootId, path, newName) => nativeRequest('/api/fs/rename', { method: 'POST', body: { root: String(rootId), path: String(path), newName: String(newName) } }),
  fsDelete: (rootId, path) => nativeRequest('/api/fs/delete', { method: 'POST', body: { root: String(rootId), path: String(path) } }),
  minecraftStatus: () => nativeRequest('/api/minecraft/status', { timeoutMs: 25000 }),
  minecraftLogs: (instanceId) => nativeRequest('/api/minecraft/logs?id=' + encodeURIComponent(String(instanceId))),
  minecraftLaunch: (instanceId, approve = false) => nativeRequest('/api/minecraft/launch', { method: 'POST', body: { instanceId: String(instanceId), approve: approve === true } }),
  wineStatus: () => nativeRequest('/api/wine/status', { timeoutMs: 25000 }),
  wineBatSource: (path) => nativeRequest('/api/wine/bat-source?path=' + encodeURIComponent(String(path))),
  wineRun: (payload) => nativeRequest('/api/wine/run', { method: 'POST', body: payload, timeoutMs: 25000 }),
  packages: () => nativeRequest('/api/packages'),
  packageInstall: (packageId, approve = false) => nativeRequest('/api/packages/install', { method: 'POST', body: { packageId: String(packageId), approve: approve === true }, timeoutMs: 120000 }),
  packageUninstall: (packageId, approve = false) => nativeRequest('/api/packages/uninstall', { method: 'POST', body: { packageId: String(packageId), approve: approve === true }, timeoutMs: 120000 })
};
