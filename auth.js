
// auth.js — Cloudflare Worker authentication client
// Works with the Games Hub and its existing login module.

export const AUTH_WORKER_URL =
  'https://oo.hzeb7800pass.workers.dev';

const TOKEN_STORAGE_KEY = 'ugHub_cf_token_v1';

const listeners = new Set();

let currentUser = null;
let initPromise = null;

// --------------------------------------------------
// Games Hub compatibility
// --------------------------------------------------

// The current Hub opens games in new tabs, so there
// may be no player modal to close. Older Hub versions
// used playerModal and playerFrame.

export function closeGamePlayer() {
  if (typeof document === 'undefined') return;

  try {
    const modal = document.getElementById('playerModal');
    const frame = document.getElementById('playerFrame');

    if (modal) {
      modal.classList.remove('open');
      modal.hidden = true;
    }

    if (frame) {
      frame.src = 'about:blank';
    }
  } catch (error) {
    console.warn('Could not close game player:', error);
  }
}

// The existing Hub calls closeGamePlayer() directly
// rather than importing it from auth.js.
// Expose it globally so that call works.

if (
  typeof globalThis !== 'undefined' &&
  typeof globalThis.closeGamePlayer !== 'function'
) {
  globalThis.closeGamePlayer = closeGamePlayer;
}

// --------------------------------------------------
// Configuration
// --------------------------------------------------

function getBaseUrl() {
  return AUTH_WORKER_URL.trim().replace(/\/+$/, '');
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

// --------------------------------------------------
// Authentication state
// --------------------------------------------------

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
    console.error('Initial auth callback error:', error);
  }

  return () => listeners.delete(callback);
}

// --------------------------------------------------
// Token storage
// --------------------------------------------------

function readToken() {
  try {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY);

    if (token) return token;
  } catch {
    // Local storage unavailable.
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
    } catch (error) {
      console.error('Could not save authentication token:', error);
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

// --------------------------------------------------
// Verify existing session
// --------------------------------------------------

export async function initAuth() {
  if (initPromise) return initPromise;

  // Defer execution by one microtask so initPromise
  // is assigned before the function starts executing.
  initPromise = Promise.resolve().then(async () => {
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
        const response = await fetch(
          `${getBaseUrl()}/verify`,
          {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json'
            },
            signal: controller.signal
          }
        );

        if (response.status === 401 || response.status === 403) {
          writeToken('');
          notify(null);
          return null;
        }

        if (!response.ok) {
          throw new Error(
            `Session verification failed (${response.status}).`
          );
        }

        const data = await response.json();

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
      } finally {
        clearTimeout(timeoutId);
      }
    } catch (error) {
      // Preserve the saved token during temporary
      // network errors so the user can retry.
      console.error('Auth verification error:', error);

      notify(null);
      return null;
    } finally {
      initPromise = null;
    }
  });

  return initPromise;
}

// --------------------------------------------------
// Cloudflare Worker login
// --------------------------------------------------

export async function loginWithWorker(username, password) {
  if (!isWorkerConfigured()) {
    throw new Error(
      'Cloudflare authentication Worker is not configured.'
    );
  }

  const cleanUser =
    typeof username === 'string'
      ? username.trim()
      : '';

  const rawPass =
    typeof password === 'string'
      ? password
      : '';

  if (!cleanUser || !rawPass) {
    throw new Error(
      'Username and password are required.'
    );
  }

  const controller = new AbortController();

  const timeoutId = setTimeout(
    () => controller.abort(),
    10000
  );

  try {
    const response = await fetch(
      `${getBaseUrl()}/login`,
      {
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
      }
    );

    const data = await response.json().catch(() => ({}));

    if (
      !response.ok ||
      !data.ok ||
      typeof data.token !== 'string' ||
      !data.token
    ) {
      throw new Error(
        data.error || 'Authentication failed.'
      );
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
      throw new Error(
        'Authentication request timed out. Try again.'
      );
    }

    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

// --------------------------------------------------
// Logout
// --------------------------------------------------

export function logoutWorker() {
  writeToken('');
  notify(null);
}

// --------------------------------------------------
// Global compatibility exports
// --------------------------------------------------

if (typeof window !== 'undefined') {
  window.closeGamePlayer =
    window.closeGamePlayer || closeGamePlayer;
}
