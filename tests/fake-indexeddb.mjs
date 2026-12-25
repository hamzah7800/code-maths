// Minimal in-memory IndexedDB fake for the Anix store smoke test.
// Supports open/upgrade, object stores with keyPath, get/getAll/put/delete/clear,
// readwrite transaction snapshots, abort and oncomplete ordering.
function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

class FakeRequest {
  constructor() {
    this.onsuccess = null;
    this.onerror = null;
    this.result = undefined;
    this.error = null;
  }
}

class FakeObjectStore {
  constructor(tx, storeName) {
    this.tx = tx;
    this.storeName = storeName;
  }
  get(key) { return this.tx.enqueue(this.storeName, (data) => clone(data.get(key))); }
  getAll() { return this.tx.enqueue(this.storeName, (data) => Array.from(data.values()).map(clone)); }
  put(value) {
    return this.tx.enqueue(this.storeName, (data) => {
      const keyPath = this.tx.db._stores.get(this.storeName).keyPath;
      const key = value && value[keyPath];
      if (key === undefined) throw new Error('DataError: keyPath value is missing');
      data.set(key, clone(value));
      return key;
    });
  }
  delete(key) { return this.tx.enqueue(this.storeName, (data) => { data.delete(key); return undefined; }); }
  clear() { return this.tx.enqueue(this.storeName, (data) => { data.clear(); return undefined; }); }
}

class FakeTransaction {
  constructor(db, names, mode) {
    this.db = db;
    this.names = names;
    this.mode = mode;
    this.error = null;
    this.aborted = false;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
    this._pending = 0;
    this._working = new Map();
    for (const name of names) {
      const store = db._stores.get(name);
      if (!store) throw new Error('NotFoundError: object store ' + name);
      this._working.set(name, new Map(store.data));
    }
  }
  objectStore(name) {
    if (!this.names.includes(name)) throw new Error('NotFoundError: object store ' + name);
    return new FakeObjectStore(this, name);
  }
  enqueue(storeName, fn) {
    const request = new FakeRequest();
    this._pending++;
    queueMicrotask(() => {
      if (this.aborted) return;
      try {
        request.result = fn(this._working.get(storeName));
        if (typeof request.onsuccess === 'function') request.onsuccess({ target: request });
      } catch (error) {
        request.error = error;
        if (typeof request.onerror === 'function') request.onerror({ target: request });
      }
      this._pending--;
      this._maybeComplete();
    });
    return request;
  }
  _maybeComplete() {
    if (this.aborted || this._pending !== 0) return;
    if (this.mode === 'readwrite') {
      for (const [name, data] of this._working) this.db._stores.get(name).data = data;
    }
    queueMicrotask(() => { if (typeof this.oncomplete === 'function') this.oncomplete({ target: this }); });
  }
  abort() {
    if (this.aborted) return;
    this.aborted = true;
    queueMicrotask(() => { if (typeof this.onabort === 'function') this.onabort({ target: this }); });
  }
}

class FakeDatabase {
  constructor(name, version) {
    this.name = name;
    this.version = version;
    this._stores = new Map();
    this.onversionchange = null;
    this.closed = false;
    this.objectStoreNames = { contains: (name) => this._stores.has(name) };
  }
  createObjectStore(name, options = {}) {
    if (this._stores.has(name)) throw new Error('ConstraintError: store exists');
    this._stores.set(name, { keyPath: options.keyPath, data: new Map() });
    return {};
  }
  transaction(names, mode = 'readonly') {
    const list = Array.isArray(names) ? names : [names];
    return new FakeTransaction(this, list, mode);
  }
  close() { this.closed = true; }
}

export function createFakeIndexedDB() {
  const databases = new Map();
  return {
    databases,
    open(name, version = 1) {
      const request = new FakeRequest();
      request.onupgradeneeded = null;
      request.onblocked = null;
      queueMicrotask(() => {
        let entry = databases.get(name);
        if (!entry) { entry = { version: 0, db: null }; databases.set(name, entry); }
        const needsUpgrade = !entry.db || entry.version < version;
        if (needsUpgrade) {
          const next = new FakeDatabase(name, version);
          if (entry.db) {
            for (const [storeName, store] of entry.db._stores) {
              next._stores.set(storeName, { keyPath: store.keyPath, data: new Map(store.data) });
            }
          }
          entry.db = next;
          entry.version = version;
          request.result = next;
          try {
            if (typeof request.onupgradeneeded === 'function') request.onupgradeneeded({ target: request, oldVersion: 0, newVersion: version });
          } catch (error) {
            request.error = error;
            if (typeof request.onerror === 'function') request.onerror({ target: request });
            return;
          }
        }
        request.result = entry.db;
        if (typeof request.onsuccess === 'function') request.onsuccess({ target: request });
      });
      return request;
    }
  };
}

export function createFakeLocalStorage(initial = {}) {
  const map = new Map(Object.entries(initial).map(([key, value]) => [key, String(value)]));
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
    dump() { return Object.fromEntries(map); }
  };
}
