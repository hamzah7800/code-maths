// auth.js — Zero-redirect Cloudflare Worker authentication client
export const AUTH_WORKER_URL = 'https://oo.hzeb7800pass.workers.dev';

const TOKEN_STORAGE_KEY = 'ugHub_cf_token_v1';
const listeners = new Set();
let currentUser = null;
let initPromise = null;

function getBaseUrl() {
  return typeof AUTH_WORKER_URL === 'string' ? AUTH_WORKER_URL.trim().replace(/\/+$/, '') : '';
}

function notify(user) {
  currentUser = user || null;
  listeners.forEach((cb) => {
    try {
      cb(currentUser);
    } catch (err) {
      console.error('Auth state callback error:', err);
    }
  });
}

function readToken() {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || sessionStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function writeToken(token) {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function isWorkerConfigured() {
  const base = getBaseUrl();
  if (!base.startsWith('https://')) return false;
  if (base.includes('YOUR-WORKER-NAME') || base.includes('<your-subdomain>')) return false;
  try {
    const parsed = new URL(base);
    return parsed.protocol === 'https:' && parsed.hostname.endsWith('.workers.dev');
  } catch {
    return false;
  }
}

export function getCurrentUser() {
  return currentUser;
}

export function onAuthStateChange(callback) {
  if (typeof callback !== 'function') return () => {};
  listeners.add(callback);
  callback(currentUser);
  return () => listeners.delete(callback);
}

export async function initAuth() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (!isWorkerConfigured()) {
      notify(null);
      return null;
    }

    const token = readToken();
    if (!token) {
      notify(null);
      return null;
    }

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 8000);

    try {
      const res = await fetch(`${getBaseUrl()}/verify`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal
      });

      if (!res.ok) {
        writeToken('');
        notify(null);
        return null;
      }

      const data = await res.json().catch(() => null);
      if (data && data.authenticated && typeof data.user === 'string' && data.user.trim()) {
        const user = data.user.trim();
        notify(user);
        return user;
      }

      writeToken('');
      notify(null);
      return null;
    } catch {
      notify(null);
      return null;
    } finally {
      window.clearTimeout(timeoutId);
      initPromise = null;
    }
  })();

  return initPromise;
}

export async function loginWithWorker(username, password) {
  if (!isWorkerConfigured()) {
    throw new Error('Set AUTH_WORKER_URL in auth.js to your exact oo.<subdomain>.workers.dev URL.');
  }

  const cleanUser = typeof username === 'string' ? username.trim() : '';
  const rawPass = typeof password === 'string' ? password : '';
  if (!cleanUser || !rawPass) {
    throw new Error('Username and password are required.');
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(`${getBaseUrl()}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: cleanUser, password: rawPass }),
      signal: controller.signal
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || typeof data.token !== 'string' || !data.token) {
      throw new Error(data.error || 'Authentication failed.');
    }

    const signedInUser = typeof data.user === 'string' && data.user.trim() ? data.user.trim() : cleanUser.toLowerCase();
    writeToken(data.token);
    notify(signedInUser);
    return signedInUser;
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Authentication request timed out. Try again.');
    }
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export function logoutWorker() {
  writeToken('');
  notify(null);
}
