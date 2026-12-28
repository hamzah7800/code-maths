/* HZ OS 0.1 browser virtual filesystem (IndexedDB-backed). All file content is stored as a
 * data URL string so backup/import is plain JSON and works for text and binary files. */
import { idb } from './idb.js';

const ROOTS = ['/Home', '/Home/Desktop', '/Home/Documents', '/Home/Pictures', '/Home/Downloads'];

export function normalizeVfsPath(input) {
  let value = String(input == null ? '' : input).trim().replace(/\\/g, '/');
  if (!value.startsWith('/')) value = '/' + value;
  const parts = [];
  for (const part of value.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { parts.pop(); continue; }
    parts.push(part);
  }
  return '/' + parts.join('/');
}

export function parentPath(path) {
  const norm = normalizeVfsPath(path);
  if (norm === '/') return '/';
  const index = norm.lastIndexOf('/');
  return index <= 0 ? '/' : norm.slice(0, index);
}

export function baseName(path) {
  const norm = normalizeVfsPath(path);
  if (norm === '/') return '/';
  return norm.slice(norm.lastIndexOf('/') + 1);
}

export function makeTextDataUrl(text, mime = 'text/plain') {
  return 'data:' + mime + ';charset=utf-8,' + encodeURIComponent(String(text == null ? '' : text));
}

export function dataUrlToText(dataUrl) {
  const raw = String(dataUrl || '');
  if (!raw.startsWith('data:')) return raw;
  const comma = raw.indexOf(',');
  if (comma < 0) return '';
  const meta = raw.slice(5, comma);
  const payload = raw.slice(comma + 1);
  if (/;base64/i.test(meta)) {
    try {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    } catch { return ''; }
  }
  try { return decodeURIComponent(payload); } catch { return payload; }
}

export function dataUrlToBlobUrl(dataUrl) {
  const raw = String(dataUrl || '');
  if (!raw.startsWith('data:')) return URL.createObjectURL(new Blob([raw], { type: 'text/plain' }));
  const comma = raw.indexOf(',');
  const meta = raw.slice(5, comma);
  const payload = raw.slice(comma + 1);
  const mime = meta.split(';')[0] || 'application/octet-stream';
  if (/;base64/i.test(meta)) {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  }
  return URL.createObjectURL(new Blob([decodeURIComponent(payload)], { type: mime }));
}

export function isTextDataUrl(dataUrl, name = '') {
  const mime = String(dataUrl || '').slice(5, String(dataUrl || '').indexOf(';') > 0 ? String(dataUrl || '').indexOf(';') : String(dataUrl || '').indexOf(','));
  if (/^text\//i.test(mime) || /json|javascript|xml|svg/i.test(mime)) return true;
  return /\.(txt|md|json|js|mjs|css|html|htm|csv|svg|log)$/i.test(name);
}

async function seedIfNeeded() {
  const seeded = await idb.get('kv', 'vfsSeeded').catch(() => null);
  if (seeded) return;
  const now = Date.now();
  const dirs = ['/', ...ROOTS, '/Home/Desktop', '/Home/Documents', '/Home/Pictures', '/Home/Downloads'];
  for (const dir of [...new Set(dirs)]) {
    await idb.set('vfs', dir, { type: 'dir', path: dir, updatedAt: now });
  }
  await idb.set('vfs', '/Home/Documents/welcome.txt', {
    type: 'file', path: '/Home/Documents/welcome.txt', name: 'welcome.txt', mime: 'text/plain', size: 0,
    dataUrl: makeTextDataUrl('Welcome to HZ OS 0.1.\n\nThis file lives in your browser IndexedDB virtual filesystem.\nUse Files to create folders, upload, download, rename, delete and export.\nNo sensitive credentials are stored in IndexedDB.'),
    updatedAt: now
  });
  await idb.set('vfs', '/Home/Desktop/readme.txt', {
    type: 'file', path: '/Home/Desktop/readme.txt', name: 'readme.txt', mime: 'text/plain', size: 0,
    dataUrl: makeTextDataUrl('HZ OS 0.1\nBrowser-first desktop. Optional native Linux runtime at games/hz-os/native.\nThis is not a bootable Linux distribution.'),
    updatedAt: now
  });
  await idb.set('kv', 'vfsSeeded', true);
}

let seedPromise = null;
export function ensureSeed() {
  if (!seedPromise) seedPromise = seedIfNeeded().catch(() => {});
  return seedPromise;
}

export async function listDir(path) {
  await ensureSeed();
  const dir = normalizeVfsPath(path);
  const all = await idb.getAll('vfs');
  const record = all.find((entry) => entry.key === dir);
  if (!record && dir !== '/') return [];
  const prefix = dir === '/' ? '/' : dir + '/';
  return all
    .filter((entry) => {
      if (entry.key === dir) return false;
      if (!entry.key.startsWith(prefix)) return false;
      const rest = entry.key.slice(prefix.length);
      return rest.length > 0 && !rest.includes('/');
    })
    .map((entry) => {
      const value = entry.value || {};
      return { ...value, name: value.name || baseName(entry.key) };
    })
    .sort((a, b) => (a.type === b.type ? String(a.name).localeCompare(String(b.name)) : (a.type === 'dir' ? -1 : 1)));
}

export async function stat(path) {
  await ensureSeed();
  const norm = normalizeVfsPath(path);
  const value = await idb.get('vfs', norm);
  return value || null;
}

export async function mkdir(path) {
  await ensureSeed();
  const norm = normalizeVfsPath(path);
  if (norm === '/') return null;
  const parent = parentPath(norm);
  const parentRecord = await idb.get('vfs', parent);
  if (!parentRecord || parentRecord.type !== 'dir') throw new Error('Parent folder does not exist');
  const existing = await idb.get('vfs', norm);
  if (existing && existing.type === 'file') throw new Error('A file with that name already exists');
  if (existing) return existing;
  const record = { type: 'dir', path: norm, name: baseName(norm), updatedAt: Date.now() };
  await idb.set('vfs', norm, record);
  return record;
}

export async function writeFile(path, dataUrl, mime = 'text/plain') {
  await ensureSeed();
  const norm = normalizeVfsPath(path);
  if (norm === '/') throw new Error('Cannot write a file at /');
  const parent = parentPath(norm);
  const parentRecord = await idb.get('vfs', parent);
  if (!parentRecord || parentRecord.type !== 'dir') throw new Error('Parent folder does not exist');
  const existing = await idb.get('vfs', norm);
  if (existing && existing.type === 'dir') throw new Error('A folder with that name already exists');
  const record = {
    type: 'file', path: norm, name: baseName(norm), mime,
    size: Number(String(dataUrl || '').length),
    dataUrl: String(dataUrl || makeTextDataUrl('', mime)),
    updatedAt: Date.now()
  };
  await idb.set('vfs', norm, record);
  return record;
}

export async function renamePath(oldPath, newName) {
  await ensureSeed();
  const from = normalizeVfsPath(oldPath);
  if (from === '/' || ROOTS.includes(from)) throw new Error('This folder cannot be renamed');
  const clean = String(newName || '').trim();
  if (!clean || /[\\/]/.test(clean) || clean === '.' || clean === '..') throw new Error('Invalid name');
  const to = parentPath(from) === '/' ? '/' + clean : parentPath(from) + '/' + clean;
  const record = await idb.get('vfs', from);
  if (!record) throw new Error('Item not found');
  if (from === to) return record;
  if (await idb.get('vfs', to)) throw new Error('An item with that name already exists');
  const all = await idb.getAll('vfs');
  if (record.type === 'dir') {
    const prefix = from + '/';
    const children = all.filter((entry) => entry.key.startsWith(prefix));
    for (const child of children) {
      const nextPath = to + child.key.slice(from.length);
      await idb.set('vfs', nextPath, { ...child.value, path: nextPath, name: baseName(nextPath), updatedAt: Date.now() });
      await idb.delete('vfs', child.key);
    }
  }
  await idb.set('vfs', to, { ...record, path: to, name: baseName(to), updatedAt: Date.now() });
  await idb.delete('vfs', from);
  return { ...record, path: to, name: baseName(to) };
}

export async function removePath(path) {
  await ensureSeed();
  const target = normalizeVfsPath(path);
  if (target === '/' || ROOTS.includes(target)) throw new Error('This folder cannot be deleted');
  const all = await idb.getAll('vfs');
  const prefix = target + '/';
  const keys = all.map((entry) => entry.key).filter((key) => key === target || key.startsWith(prefix));
  for (const key of keys) await idb.delete('vfs', key);
  return keys.length;
}

export async function exportVfs() {
  await ensureSeed();
  const records = (await idb.getAll('vfs')).map((entry) => entry.value);
  return { format: 'hz-os-vfs', version: 1, exportedAt: new Date().toISOString(), files: records };
}

export async function importVfs(payload) {
  if (!payload || payload.format !== 'hz-os-vfs' || !Array.isArray(payload.files)) throw new Error('Invalid virtual filesystem backup');
  if (payload.files.length > 2000) throw new Error('Backup has too many entries');
  const clean = [];
  for (const entry of payload.files) {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid filesystem entry');
    const path = normalizeVfsPath(entry.path);
    if (entry.type !== 'dir' && entry.type !== 'file') throw new Error('Invalid entry type');
    if (path !== '/') {
      if (entry.type === 'file') {
        if (typeof entry.dataUrl !== 'string' || entry.dataUrl.length > 6 * 1024 * 1024) throw new Error('File too large or invalid: ' + path);
      }
      clean.push({
        type: entry.type, path, name: baseName(path), mime: entry.mime || 'text/plain',
        size: Number(entry.size) || 0, dataUrl: entry.type === 'file' ? entry.dataUrl : undefined, updatedAt: Date.now()
      });
    }
  }
  await idb.clear('vfs');
  for (const record of clean) {
    await idb.set('vfs', record.path, record);
  }
  for (const dir of ['/', '/Home', ...ROOTS]) {
    if (!(await idb.get('vfs', dir))) await idb.set('vfs', dir, { type: 'dir', path: dir, name: baseName(dir), updatedAt: Date.now() });
  }
  await idb.set('kv', 'vfsSeeded', true);
}

export async function clearVfs() {
  await idb.clear('vfs');
  await idb.set('kv', 'vfsSeeded', false);
  seedPromise = null;
  await ensureSeed();
}

export const VFS_ROOTS = ROOTS;
export function formatBytes(n) {
  const value = Number(n) || 0;
  if (value < 1024) return Math.round(value) + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  if (value < 1024 * 1024 * 1024) return (value / (1024 * 1024)).toFixed(2) + ' MB';
  if (value < 1024 * 1024 * 1024 * 1024) return (value / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  return (value / (1024 * 1024 * 1024 * 1024)).toFixed(2) + ' TB';
}
