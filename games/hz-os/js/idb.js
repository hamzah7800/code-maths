/* HZ OS 0.1 IndexedDB helper. Stores desktop state (kv) and the virtual filesystem (vfs). */
const DB_NAME = 'hz-os-db';
const DB_VERSION = 1;
let dbPromise = null;
let memoryMode = false;
const memory = { kv: new Map(), vfs: new Map() };

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      memoryMode = true;
      resolve(null);
      return;
    }
    let request;
    try { request = indexedDB.open(DB_NAME, DB_VERSION); } catch (error) { memoryMode = true; resolve(null); return; }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('vfs')) db.createObjectStore('vfs');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { memoryMode = true; resolve(null); };
    request.onblocked = () => { memoryMode = true; resolve(null); };
  });
  return dbPromise;
}

export function isMemoryMode() { return memoryMode; }

async function dbGet(store, key) {
  const db = await openDb();
  if (!db) return memory[store].has(key) ? structuredCloneSafe(memory[store].get(key)) : undefined;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
  });
}

async function dbSet(store, key, value) {
  const db = await openDb();
  if (!db) { memory[store].set(key, structuredCloneSafe(value)); return; }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
  });
}

async function dbDelete(store, key) {
  const db = await openDb();
  if (!db) { memory[store].delete(key); return; }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB delete failed'));
  });
}

async function dbGetAll(store) {
  const db = await openDb();
  if (!db) return [...memory[store].entries()].map(([key, value]) => ({ key, value: structuredCloneSafe(value) }));
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const objectStore = tx.objectStore(store);
    const out = [];
    const req = objectStore.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(out); return; }
      out.push({ key: cursor.key, value: cursor.value });
      cursor.continue();
    };
    req.onerror = () => reject(req.error || new Error('IndexedDB cursor failed'));
  });
}

async function dbClear(store) {
  const db = await openDb();
  if (!db) { memory[store].clear(); return; }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB clear failed'));
  });
}

function structuredCloneSafe(value) {
  try { return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value)); }
  catch { return value; }
}

export const idb = { get: dbGet, set: dbSet, delete: dbDelete, getAll: dbGetAll, clear: dbClear, isMemoryMode };
