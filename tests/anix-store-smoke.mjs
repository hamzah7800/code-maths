import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createFakeIndexedDB, createFakeLocalStorage } from './fake-indexeddb.mjs';

// Offline tests for the Anix IndexedDB store, preferences, lists, progress,
// history, legacy v1 migration, rollback and backup import/export.
const storeSource = readFileSync(new URL('../games/anix/anix-store.js', import.meta.url), 'utf8');

function loadStore(indexedDB, localStorage) {
  const windowObj = { indexedDB, localStorage };
  const context = vm.createContext({ window: windowObj, indexedDB, localStorage, console, URL, setTimeout, clearTimeout });
  vm.runInContext(storeSource, context, { filename: 'anix-store.js' });
  return windowObj.AnixStore;
}

const idb = createFakeIndexedDB();
const ls = createFakeLocalStorage();
let S = loadStore(idb, ls);

// ----- open + defaults -----
await S.open();
assert.equal(S.DB_NAME, 'anix.v2.db');
assert.equal(S.DB_VERSION, 2);
assert.deepEqual(Array.from(S.STORES).sort(), ['favourites', 'history', 'meta', 'progress', 'ratings', 'watchlist']);
let all = await S.loadAll();
assert.equal(all.prefs.preferredProvider, 'cinesrc');
assert.equal(all.prefs.seek, 10);
assert.equal(all.prefs.color, '#e50914');
assert.equal(all.prefs.autoFallback, true);
assert.equal(all.prefs.quality, '1080');
assert.equal(all.prefs.lastserver, '');
assert.equal(all.watchlist.length, 0);
assert.equal(all.favourites.length, 0);
assert.equal(all.progress.length, 0);
assert.equal(all.history.length, 0);
assert.equal(all.ratings.length, 0);
assert.equal(all.searchHistory.length, 0);
assert.equal(all.migration, null);

// ----- preferences -----
let prefs = await S.setPrefs({ seek: 25, lastserver: 'srv-9', febbox: 'feb-token', preferredProvider: 'vidsrc-ir', autoFallback: false, quality: '720', unknownKey: 'ignored' });
assert.equal(prefs.seek, 25);
assert.equal(prefs.lastserver, 'srv-9');
assert.equal(prefs.febbox, 'feb-token');
assert.equal(prefs.preferredProvider, 'vidsrc-ir');
assert.equal(prefs.autoFallback, false);
assert.equal(prefs.quality, '720');
assert.equal(Object.prototype.hasOwnProperty.call(prefs, 'unknownKey'), false, 'unknown preference keys are ignored');
prefs = await S.getPrefs();
assert.equal(prefs.seek, 25);
assert.equal(prefs.color, '#e50914', 'defaults stay for untouched keys');

// Persistence across a fresh store instance (simulated reload).
await S.close();
S = loadStore(idb, ls);
prefs = await S.getPrefs();
assert.equal(prefs.lastserver, 'srv-9');
assert.equal(prefs.preferredProvider, 'vidsrc-ir');

// ----- watchlist + favourites -----
const movie = { mediaType: 'movie', tmdbId: 603, title: 'The Matrix', poster: 'p.jpg', backdrop: 'b.jpg', overview: 'Neo', year: '1999', rating: 8.2 };
let toggled = await S.toggleList('watchlist', movie);
assert.equal(toggled.added, true);
assert.equal(toggled.key, 'movie:603');
assert.equal(await S.isInList('watchlist', 'movie:603'), true);
assert.equal(await S.isInList('favourites', 'movie:603'), false);
toggled = await S.toggleList('watchlist', movie);
assert.equal(toggled.added, false);
assert.equal(await S.isInList('watchlist', 'movie:603'), false);

const tv = { mediaType: 'tv', tmdbId: 1399, title: 'Game of Thrones', year: '2011', addedAt: 100 };
const older = { mediaType: 'movie', tmdbId: 10, title: 'Older', addedAt: 50 };
await S.toggleList('watchlist', tv);
await S.toggleList('watchlist', older);
let watch = await S.listItems('watchlist');
assert.deepEqual(watch.map((item) => item.key), ['tv:1399', 'movie:10'], 'newest addedAt first');
assert.equal(watch[0].title, 'Game of Thrones');
await S.toggleList('favourites', movie);
assert.equal((await S.listItems('favourites')).length, 1);
assert.equal((await S.listItems('watchlist')).length, 2, 'favourites and watchlist are separate stores');
await S.removeFromList('watchlist', 'movie:10');
assert.deepEqual((await S.listItems('watchlist')).map((item) => item.key), ['tv:1399']);
await assert.rejects(() => S.toggleList('bogus', movie), /Unknown list/);
await assert.rejects(() => S.toggleList('watchlist', {}), /cannot be saved/);

// ----- personal ratings (1-10) -----
await assert.rejects(() => S.setRating(movie, 0), /whole number from 1 to 10/);
await assert.rejects(() => S.setRating(movie, 11), /whole number from 1 to 10/);
await assert.rejects(() => S.setRating(movie, 'abc'), /whole number from 1 to 10/);
await assert.rejects(() => S.setRating({ legacy: true, legacyKey: 'film:x', key: 'legacy:film:x', title: 'Old' }, 8), /Legacy items cannot be rated/);
let rating = await S.setRating(movie, 8);
assert.equal(rating.key, 'movie:603');
assert.equal(rating.score, 8);
assert.equal(rating.title, 'The Matrix');
assert.equal((await S.getRating('movie:603')).score, 8);
await S.setRating(movie, 9);
assert.equal((await S.getRating('movie:603')).score, 9, 'rating can be changed');
assert.equal((await S.ratingsItems()).length, 1, 'changing a rating does not create duplicates');
await S.setRating(tv, 10);
let ratings = await S.ratingsItems();
assert.equal(ratings.length, 2);
assert.equal(ratings.find((row) => row.key === 'tv:1399').score, 10);
await S.close();
S = loadStore(idb, ls);
assert.equal((await S.getRating('movie:603')).score, 9, 'ratings survive a reload');
await S.removeRating('movie:603');
assert.equal(await S.getRating('movie:603'), null);
ratings = await S.ratingsItems();
assert.equal(ratings.length, 1);
assert.equal(ratings[0].key, 'tv:1399');
await S.removeRating('tv:1399');
assert.equal((await S.ratingsItems()).length, 0);

// ----- search history -----
let searchHistory = await S.addSearchHistory('  The   Matrix ');
assert.deepEqual(Array.from(searchHistory), ['The Matrix']);
searchHistory = await S.addSearchHistory('Dune');
assert.deepEqual(Array.from(searchHistory), ['Dune', 'The Matrix']);
searchHistory = await S.addSearchHistory('the matrix');
assert.deepEqual(Array.from(searchHistory), ['the matrix', 'Dune'], 'search history is deduped case-insensitively');
for (let i = 0; i < 15; i++) await S.addSearchHistory('query ' + i);
searchHistory = await S.searchHistory();
assert.equal(searchHistory.length, S.MAX_SEARCH_HISTORY);
assert.equal(searchHistory[0], 'query 14');
await S.clearSearchHistory();
assert.deepEqual(Array.from(await S.searchHistory()), []);

// ----- progress + Continue Watching -----
let p = await S.saveProgress({ mediaType: 'movie', tmdbId: 603, title: 'The Matrix', poster: 'p.jpg', currentTime: 150, duration: 6000 });
assert.equal(p.key, 'movie:603');
assert.equal(p.currentTime, 150);
assert.equal(p.completed, false);
assert.equal((await S.getProgress('movie:603')).duration, 6000);

assert.equal(await S.saveProgress({ mediaType: "movie", tmdbId: 604, currentTime: 1, duration: 6000 }), null, 'tiny progress is ignored for new records');
await S.saveProgress({ mediaType: 'movie', tmdbId: 605, title: 'Finished', currentTime: 0, duration: 100, ended: true, completed: true });
let cont = await S.continueWatching();
assert.deepEqual(cont.map((item) => item.key), ['movie:603'], 'completed titles are excluded from Continue Watching');

await S.saveProgress({ mediaType: 'movie', tmdbId: 603, title: 'The Matrix', currentTime: 5995, duration: 6000 });
p = await S.getProgress('movie:603');
assert.equal(p.completed, true, 'near-end progress is marked complete');
assert.equal((await S.continueWatching()).some((item) => item.key === 'movie:603'), false);

await S.saveProgress({ mediaType: 'movie', tmdbId: 603, title: 'The Matrix', currentTime: 60, duration: 6000 });
p = await S.getProgress('movie:603');
assert.equal(p.completed, false, 'rewatching clears the completed flag');
assert.equal(p.title, 'The Matrix');

await S.saveProgress({ mediaType: 'tv', tmdbId: 1399, season: 1, episode: 2, title: 'Game of Thrones', episodeTitle: 'The Kingsroad', currentTime: 1200, duration: 3300, updatedAt: 1000 });
await S.saveProgress({ mediaType: 'tv', tmdbId: 1399, season: 1, episode: 1, title: 'Game of Thrones', episodeTitle: 'Winter Is Coming', currentTime: 900, duration: 3600, updatedAt: 2000 });
cont = await S.continueWatching();
assert.equal(cont[0].key, 'movie:603', 'most recently saved record first');
assert.equal(cont[1].key, 'tv:1399:s1:e1', 'episodes sorted by updatedAt desc');
assert.equal(cont[1].episodeTitle, 'Winter Is Coming');
assert.equal(cont[2].key, 'tv:1399:s1:e2');
const savedEpisode = await S.getProgress('tv:1399:s1:e2');
assert.equal(savedEpisode.season, 1);
assert.equal(savedEpisode.episode, 2);
assert.equal(savedEpisode.duration, 3300);

await S.saveProgress({ key: 'tv:1399:s1:e1', currentTime: 1300, completed: true, ended: true });
assert.equal((await S.continueWatching()).some((item) => item.key === 'tv:1399:s1:e1'), false);
await S.removeProgress('movie:603');
assert.equal(await S.getProgress('movie:603'), null);

// Bounded progress store (MAX_PROGRESS entries).
for (let i = 0; i < 95; i++) {
  await S.saveProgress({ key: 'movie:' + (5000 + i), mediaType: 'movie', tmdbId: 5000 + i, title: 'Movie ' + i, currentTime: 30, duration: 1000, updatedAt: 1000 + i });
}
const allProgress = await S.getAllProgress();
assert.equal(allProgress.length, S.MAX_PROGRESS, 'progress store is bounded');
assert.equal(allProgress.some((item) => item.key === 'movie:5000'), false, 'oldest progress entry is pruned');
assert.equal(allProgress.some((item) => item.key === 'movie:5094'), true, 'newest progress entry is kept');

// ----- history -----
await S.addHistory({ key: 'movie:603', mediaType: 'movie', tmdbId: 603, title: 'The Matrix', poster: 'p.jpg', year: '1999', subtitle: '1999 · Movie', watchedAt: 100 });
let hist = await S.historyItems();
assert.equal(hist.length, 1);
await S.addHistory({ key: 'tv:1399', mediaType: 'tv', tmdbId: 1399, title: 'Game of Thrones', episode: { season: 1, episode: 2, name: 'The Kingsroad' }, subtitle: 'S1 E2 · The Kingsroad', watchedAt: 200 });
await S.addHistory({ key: 'movie:603', mediaType: 'movie', tmdbId: 603, title: 'The Matrix', subtitle: '1999 · Movie', watchedAt: 300 });
hist = await S.historyItems();
assert.deepEqual(hist.map((item) => item.key), ['movie:603', 'tv:1399'], 'history is newest first and keys are unique');
assert.equal(hist[1].episode.season, 1);
assert.equal(hist[1].episode.episode, 2);
for (let i = 0; i < 90; i++) {
  await S.addHistory({ key: 'movie:' + (7000 + i), mediaType: 'movie', tmdbId: 7000 + i, title: 'History ' + i, watchedAt: 1000 + i });
}
const allHistory = await S.historyItems();
assert.equal(allHistory.length, S.MAX_HISTORY, 'history is bounded');
assert.equal(allHistory.some((item) => item.key === 'movie:7000'), false, 'oldest history entry is pruned');
await S.removeHistory('tv:1399');
assert.equal((await S.historyItems()).some((item) => item.key === 'tv:1399'), false);
await S.clearHistory();
assert.equal((await S.historyItems()).length, 0);

/* ---------- legacy v1 migration + rollback ---------- */
await S.close();
const legacyFavourites = [
  { key: 'film:night', kind: 'film', item: { id: 'night', title: 'Night of the Living Dead', year: '1968', desc: 'Classic horror', thumb: 'https://archive.org/night.jpg' }, addedAt: 111 },
  { key: 'tv:lost', kind: 'tv', item: { name: 'Lost Guide', summary: 'Island show' }, addedAt: 222 }
];
const legacyHistory = [
  { key: 'film:night', kind: 'film', title: 'Night of the Living Dead', image: 'https://archive.org/night.jpg', sub: '1968', viewedAt: 333 }
];
const legacyProgress = {
  'night::night.mp4': {
    key: 'night::night.mp4',
    film: { id: 'night', title: 'Night of the Living Dead', thumb: 'thumb.jpg', year: '1968' },
    file: { name: 'night.mp4' },
    position: 120,
    duration: 3600,
    completed: false,
    updatedAt: 444
  }
};
const legacyLS = createFakeLocalStorage({
  'anix.v1.favourites': JSON.stringify(legacyFavourites),
  'anix.v1.history': JSON.stringify(legacyHistory),
  'anix.v1.progress': JSON.stringify(legacyProgress),
  'anix.v1.driveClientId': 'client-id-123',
  'anix.v1.driveLibrary': '{"files":[{"id":"abc","name":"home.mp4"}]}'
});
const legacyIdb = createFakeIndexedDB();
let L = loadStore(legacyIdb, legacyLS);
await L.open();
// Pre-existing v2 data must survive migration and rollback.
await L.toggleList('watchlist', { mediaType: 'movie', tmdbId: 999, title: 'Already Saved', addedAt: 1 });
const migration = await L.migrateLegacy();
assert.equal(migration.status, 'done');
assert.equal(migration.counts.watchlist, 2);
assert.equal(migration.counts.progress, 1);
assert.equal(migration.counts.history, 1);
assert.deepEqual(Array.from(migration.legacyKeys).sort(), ['driveClientId', 'driveLibrary', 'favourites', 'history', 'progress']);

// Legacy localStorage keys are untouched.
assert.equal(legacyLS.getItem('anix.v1.favourites'), JSON.stringify(legacyFavourites));
assert.equal(legacyLS.getItem('anix.v1.history'), JSON.stringify(legacyHistory));
assert.equal(legacyLS.getItem('anix.v1.progress'), JSON.stringify(legacyProgress));
assert.equal(legacyLS.getItem('anix.v1.driveClientId'), 'client-id-123');
assert.equal(legacyLS.getItem('anix.v1.driveLibrary'), '{"files":[{"id":"abc","name":"home.mp4"}]}');

let migratedWatch = await L.listItems('watchlist');
assert.equal(migratedWatch.length, 3, 'existing v2 item plus migrated legacy favourites');
const legacyNight = migratedWatch.find((item) => item.key === 'legacy:film:night');
assert.ok(legacyNight, 'legacy film favourite is migrated with a legacy-prefixed key');
assert.equal(legacyNight.legacy, true);
assert.equal(legacyNight.legacyKey, 'film:night');
assert.equal(legacyNight.mediaType, 'movie');
assert.equal(legacyNight.title, 'Night of the Living Dead');
assert.equal(legacyNight.poster, 'https://archive.org/night.jpg');
const legacyLost = migratedWatch.find((item) => item.key === 'legacy:tv:lost');
assert.equal(legacyLost.mediaType, 'tv');
assert.equal(legacyLost.title, 'Lost Guide');
assert.equal(migratedWatch.some((item) => item.key === 'movie:999'), true, 'existing v2 watchlist item is kept');

const migratedHistory = await L.historyItems();
assert.equal(migratedHistory.length, 1);
assert.equal(migratedHistory[0].key, 'legacy:film:night');
assert.equal(migratedHistory[0].legacy, true);
assert.equal(migratedHistory[0].subtitle, '1968');

const migratedProgress = await L.continueWatching();
assert.equal(migratedProgress.length, 1);
assert.equal(migratedProgress[0].key, 'legacy:night::night.mp4');
assert.equal(migratedProgress[0].currentTime, 120);
assert.equal(migratedProgress[0].duration, 3600);
assert.equal(migratedProgress[0].episodeTitle, 'night.mp4');
assert.equal(migratedProgress[0].legacy, true);

const backupMeta = await L.getMeta('legacyMigrationBackup');
assert.ok(backupMeta && backupMeta.raw && backupMeta.snapshot, 'backup is stored before migration writes');

// Idempotent: a second call returns the same status and adds no duplicates.
const again = await L.migrateLegacy();
assert.equal(again.migrationId, migration.migrationId);
assert.equal(again.alreadyMigrated, true, 'repeat calls report alreadyMigrated');
assert.equal((await L.listItems('watchlist')).length, 3);
assert.equal((await L.historyItems()).length, 1);

// Rollback must not be possible with no completed migration (fresh store).
const freshLS = createFakeLocalStorage();
const freshIdb = createFakeIndexedDB();
const F = loadStore(freshIdb, freshLS);
await F.open();
const noMigration = await F.rollbackLegacyMigration();
assert.equal(noMigration.ok, false);

// Rollback removes only migrated copies, restores the snapshot and restores legacy keys.
legacyLS.setItem('anix.v1.driveClientId', 'changed-after-migration');
const rolled = await L.rollbackLegacyMigration();
assert.equal(rolled.ok, true);
assert.equal(rolled.status.status, 'rolled-back');
assert.equal(legacyLS.getItem('anix.v1.driveClientId'), 'client-id-123', 'rollback restores the original legacy value');
assert.equal(legacyLS.getItem('anix.v1.favourites'), JSON.stringify(legacyFavourites), 'legacy keys remain present after rollback');
const afterRollbackWatch = await L.listItems('watchlist');
assert.deepEqual(afterRollbackWatch.map((item) => item.key), ['movie:999'], 'migrated copies removed, pre-existing v2 item restored');
assert.equal((await L.historyItems()).length, 0);
assert.equal((await L.continueWatching()).length, 0);
assert.equal((await L.getAllProgress()).length, 0);

// Migration can run again after rollback.
const reMigrated = await L.migrateLegacy();
assert.equal(reMigrated.status, 'done');
assert.notEqual(reMigrated.migrationId, migration.migrationId);
assert.equal((await L.listItems('watchlist')).length, 3);

// Malformed legacy JSON does not crash and does not create a migration.
const badLS = createFakeLocalStorage({ 'anix.v1.favourites': 'not json', 'anix.v1.progress': '{broken' });
const badIdb = createFakeIndexedDB();
const B = loadStore(badIdb, badLS);
await B.open();
const badMigration = await B.migrateLegacy();
assert.equal(badMigration.status, 'none');
assert.equal(badLS.getItem('anix.v1.favourites'), 'not json', 'malformed legacy data is preserved');

// A later valid scan still migrates.
badLS.setItem('anix.v1.favourites', JSON.stringify([{ key: 'film:x', kind: 'film', item: { title: 'X' }, addedAt: 1 }]));
const recovered = await B.migrateLegacy();
assert.equal(recovered.status, 'done');
assert.equal(recovered.counts.watchlist, 1);

/* ---------- backup export / import ---------- */
await L.setPrefs({ seek: 33, lastserver: 'srv-export' });
await L.setRating({ mediaType: 'movie', tmdbId: 603, title: 'The Matrix', year: '1999' }, 8);
await L.addSearchHistory('backup query');
const backup = await L.exportBackup();
assert.equal(backup.app, 'anix');
assert.equal(backup.version, 2);
assert.equal(backup.prefs.seek, 33);
assert.ok(backup.watchlist.length >= 3);
assert.equal(backup.ratings.length, 1);
assert.equal(backup.ratings[0].key, 'movie:603');
assert.equal(backup.ratings[0].score, 8);
assert.deepEqual(Array.from(backup.searchHistory), ['backup query']);
await assert.rejects(() => L.importBackup({ app: 'other', version: 2 }), /not an Anix v2 backup/);
await assert.rejects(() => L.importBackup(null), /not an Anix v2 backup/);
const imported = await L.importBackup(backup);
assert.equal(imported.ok, true);
assert.equal(imported.counts.ratings, 1);
assert.equal((await L.listItems('watchlist')).length, backup.watchlist.length);
assert.equal((await L.getPrefs()).seek, 33);
assert.equal((await L.getRating('movie:603')).score, 8, 'ratings are restored from backup');
assert.deepEqual(Array.from(await L.searchHistory()), ['backup query']);
const cleared = await L.importBackup({ app: 'anix', version: 2, prefs: { seek: 12 }, watchlist: [], favourites: [], progress: [], history: [] });
assert.equal(cleared.ok, true);
assert.equal(cleared.counts.ratingsPreserved, true, 'older backups without ratings report that ratings were kept');
assert.equal((await L.listItems('watchlist')).length, 0);
assert.equal((await L.getPrefs()).seek, 12);
assert.equal((await L.getPrefs()).quality, '1080', 'import merges preferences over defaults');
assert.equal((await L.getRating('movie:603')).score, 8, 'importing an older backup does not erase personal ratings');

/* ---------- version 1 -> version 2 upgrade keeps existing data ---------- */
const upgradeIdb = createFakeIndexedDB();
await new Promise((resolve, reject) => {
  const request = upgradeIdb.open('anix.v2.db', 1);
  request.onupgradeneeded = () => {
    ['meta', 'watchlist', 'favourites', 'progress', 'history'].forEach((name) => request.result.createObjectStore(name, { keyPath: 'key' }));
  };
  request.onsuccess = () => {
    const tx = request.result.transaction('watchlist', 'readwrite');
    tx.objectStore('watchlist').put({ key: 'movie:1', mediaType: 'movie', tmdbId: 1, title: 'Old Save', addedAt: 1 });
    tx.objectStore('watchlist').put({ key: 'movie:2', mediaType: 'movie', tmdbId: 2, title: 'Old Save 2', addedAt: 2 });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  };
  request.onerror = () => reject(request.error);
});
const U = loadStore(upgradeIdb, createFakeLocalStorage({}));
await U.open();
assert.equal(U.DB_VERSION, 2);
assert.equal((await U.listItems('watchlist')).length, 2, 'version 1 rows survive the version 2 store upgrade');
await U.setRating({ mediaType: 'movie', tmdbId: 2, title: 'Old Save 2' }, 7);
assert.equal((await U.getRating('movie:2')).score, 7, 'new ratings store works after the upgrade');
assert.equal((await U.exportBackup()).version, 2);

console.log('Anix store smoke tests passed: IndexedDB stores, v1-v2 upgrade, preferences, watchlist/favourites, personal ratings, search history, Continue Watching, history, legacy migration, rollback and backup import/export.');
