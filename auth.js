
// auth.js — Cloudflare Worker authentication client

export const AUTH_WORKER_URL = 'https://oo.hzeb7800pass.workers.dev';

const TOKEN_STORAGE_KEY = 'ugHub_cf_token_v1';

const listeners = new Set();

let currentUser = null;
let initPromise = null;

function getBaseUrl() {
  return AUTH_WORKER_URL.trim().replace(/\/+$/, '');
}

// Compatibility with existing website login scripts.
// Preserve the real game-player function if the website defines one.
export function closeGamePlayer() {
  const existing = globalThis.closeGamePlayer;

  if (typeof existing === 'function' && existing !== closeGamePlayer) {
    try {
      return existing.call(globalThis);
    } catch (error) {
      console.error('Could not close game player:', error);
    }
  }

  // No game player exists on this page. Safely do nothing.
}

// Make the function available to older scripts using:
// closeGamePlayer() or window.closeGamePlayer()
if (
  typeof globalThis !== 'undefined' &&
  typeof globalThis.closeGamePlayer !== 'function'
) {
  globalThis.closeGamePlayer = closeGamePlayer;
}

function notify(user) {
  currentUser = user || null;

  for (const callback of listeners) {
    try {
      callback(currentUser);
    } catch (error) {
      console.error('Auth state callback error:', error);
    }
  }
}

function readToken() {
  try {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (token) return token;
  } catch {
    // Try session storage instead.
  }

  try {
    return sessionStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function writeToken(token) {
  if (token) {
    try {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
      try {
        sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      } catch {}
      return;
    } catch {
      // Fall back to session storage.
    }

    try {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    } catch {
      console.error('Could not save authentication token.');
    }

    return;
  }

  try {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {}

  try {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {}
}

export function isWorkerConfigured() {
  const base = getBaseUrl();

  if (!base.startsWith('https://')) return false;

  try {
    const parsed = new URL(base);

    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.endsWith('.workers.dev')
    );
  } catch {
    return false;
  }
}

export function getCurrentUser() {
  return currentUser;
}

export function onAuthStateChange(callback) {
  if (typeof callback !== 'function') {
    return () => {};
  }

  listeners.add(callback);

  try {
    callback(currentUser);
  } catch (error) {
    console.error('Auth state callback error:', error);
  }

  return () => listeners.delete(callback);
}

export async function initAuth() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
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
      const timeoutId = setTimeout(
        () => controller.abort(),
        8000
      );

      try {
        const response = await fetch(`${getBaseUrl()}/verify`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`
          },
          signal: controller.signal
        });

        if (!response.ok) {
          writeToken('');
          notify(null);
          return null;
        }

        const data = await response.json().catch(() => null);

        if (
          data?.authenticated === true &&
          typeof data.user === 'string' &&
          data.user.trim()
        ) {
          const user = data.user.trim();
          notify(user);
          return user;
        }

        writeToken('');
        notify(null);
        return null;
      } catch (error) {
        // Keep the token during temporary network failures.
        notify(null);
        return null;
      } finally {
        clearTimeout(timeoutId);
      }
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

export async function loginWithWorker(username, password) {
  if (!isWorkerConfigured()) {
    throw new Error('Cloudflare authentication worker is not configured.');
  }

  const cleanUser =
    typeof username === 'string' ? username.trim() : '';

  const rawPass =
    typeof password === 'string' ? password : '';

  if (!cleanUser || !rawPass) {
    throw new Error('Username and password are required.');
  }

  const controller = new AbortController();

  const timeoutId = setTimeout(
    () => controller.abort(),
    10000
  );

  try {
    const response = await fetch(`${getBaseUrl()}/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        username: cleanUser,
        password: rawPass
      }),
      signal: controller.signal
    });

    const data = await response.json().catch(() => ({}));

    if (
      !response.ok ||
      !data.ok ||
      typeof data.token !== 'string' ||
      !data.token
    ) {
      throw new Error(data.error || 'Authentication failed.');
    }

    const signedInUser =
      typeof data.user === 'string' && data.user.trim()
        ? data.user.trim()
        : cleanUser.toLowerCase();

    writeToken(data.token);
    notify(signedInUser);

    return signedInUser;
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error('Authentication request timed out. Try again.');
    }

    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export function logoutWorker() {
  writeToken('');
  notify(null);
}
