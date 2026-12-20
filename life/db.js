/**
 * LifeDB — storage for every Life section except Gym, which keeps its own
 * GymTrackerDB untouched (its data and backups predate Life). One database
 * with a store per concern; a new section adds its stores by bumping
 * DB_VERSION and creating them in `onupgradeneeded`.
 *
 * Same shape as gym/js/db.js: a singleton with thin promise wrappers over
 * IndexedDB. Sections keep their own record shapes and helpers on top of the
 * generic get/getAll/put/delete/byIndex here.
 */

import { LIFE_STORES, DEVICE_SETTINGS } from './backup-format.js';
import { standAsideForUpgrade } from './storage-errors.js';

const DB_NAME = 'LifeDB';
const DB_VERSION = 15;


/** Fired on `window` after a write to something the game scores (never from an import, so a restore can't celebrate). */
export const DATA_CHANGED_EVENT = 'life-data-changed';
const GAME_STORES = new Set(['habits', 'habitLogs', 'nutritionEntries', 'journalEntries', 'bodyEntries', 'taskLogs']);

function announce(storeNames) {
    if (storeNames.some((name) => GAME_STORES.has(name))) globalThis.dispatchEvent?.(new Event(DATA_CHANGED_EVENT));
}

export function uid() {
    return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

class LifeDatabase {
    constructor() {
        this.db = null;
        this.opening = null;
    }

    /** Idempotent: every caller can `await lifeDb.init()` and share one open. */
    init() {
        if (this.opening) return this.opening;

        this.opening = new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);

            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error('Database upgrade blocked — close other tabs running this app.'));
            request.onsuccess = () => {
                this.db = request.result;
                standAsideForUpgrade(this.db, () => {
                    this.db = null;
                    this.opening = null;
                });
                resolve(this.db);
            };

            request.onupgradeneeded = (event) => {
                const db = event.target.result;

                // v1 — Nutrition
                if (!db.objectStoreNames.contains('foods')) {
                    const store = db.createObjectStore('foods', { keyPath: 'id' });
                    store.createIndex('name', 'name', { unique: false });
                }

                // `day` is the local `YYYY-MM-DD` the entry belongs to, so a
                // day's log is one index lookup.
                if (!db.objectStoreNames.contains('nutritionEntries')) {
                    const store = db.createObjectStore('nutritionEntries', { keyPath: 'id' });
                    store.createIndex('day', 'day', { unique: false });
                }

                if (!db.objectStoreNames.contains('settings')) {
                    db.createObjectStore('settings', { keyPath: 'key' });
                }

                // v2 — Habits. `days` is the weekdays a habit is due (Monday=0
                // … Sunday=6); a log's presence means "done that day", so a
                // toggle is put/delete and can never double-count.
                if (!db.objectStoreNames.contains('habits')) {
                    db.createObjectStore('habits', { keyPath: 'id' });
                }

                if (!db.objectStoreNames.contains('habitLogs')) {
                    const store = db.createObjectStore('habitLogs', { keyPath: 'id' });
                    store.createIndex('day', 'day', { unique: false });
                    store.createIndex('habitId', 'habitId', { unique: false });
                }

                // v3 — Body. One record per local day, keyed by the day itself,
                // so logging a day twice replaces it. Any of the numbers may be
                // null: "not recorded" is different from zero.
                if (!db.objectStoreNames.contains('bodyEntries')) {
                    db.createObjectStore('bodyEntries', { keyPath: 'day' });
                }

                // v4 — routine steps ticked on a day: one record per routine
                // per day (`habitId|day`), holding the ids of the steps done.
                if (!db.objectStoreNames.contains('routineTicks')) {
                    const store = db.createObjectStore('routineTicks', { keyPath: 'id' });
                    store.createIndex('habitId', 'habitId', { unique: false });
                }

                // v5 — Recommended Videos. `topic` is free text rather than a
                // fixed list, grouped for display in videos/organize.js.
                if (!db.objectStoreNames.contains('videos')) {
                    db.createObjectStore('videos', { keyPath: 'id' });
                }

                // v6 — Tasks. `date` is required; `time` is a local `HH:MM` or
                // null for an all-day task. `calendarSequence` tracks the ICS
                // export version, so re-exporting after an edit updates the
                // same calendar entry instead of duplicating it.
                if (!db.objectStoreNames.contains('tasks')) {
                    const store = db.createObjectStore('tasks', { keyPath: 'id' });
                    store.createIndex('date', 'date', { unique: false });
                }

                // v7 — Journal. One check-in per local day, keyed by it like
                // Body's entries: `mood`/`energy` 1–5 or null, optional `note`.
                if (!db.objectStoreNames.contains('journalEntries')) {
                    db.createObjectStore('journalEntries', { keyPath: 'day' });
                }

                // v8 — Inbox. Quick notes; tags are #words in the text, not a field.
                if (!db.objectStoreNames.contains('notes')) {
                    db.createObjectStore('notes', { keyPath: 'id' });
                }

                // v9 — Nutrition's saved meals: a name and a list of food snapshots.
                if (!db.objectStoreNames.contains('savedMeals')) {
                    db.createObjectStore('savedMeals', { keyPath: 'id' });
                }

                // v10 — Wishlist: things to buy. `price`, `link`, `note`, `starred` optional;
                // `boughtAt` is what makes an item bought.
                if (!db.objectStoreNames.contains('wishlist')) {
                    db.createObjectStore('wishlist', { keyPath: 'id' });
                }

                // v11 — Books to read (a tab of the Videos section): `title`, `addedAt`,
                // optional `author`/`topic`/`note`/`link`; `readAt` is what makes one read.
                if (!db.objectStoreNames.contains('books')) {
                    db.createObjectStore('books', { keyPath: 'id' });
                }

                // v12 — Movies & TV (a tab of the Watch & Read section): `title`, `kind`
                // ('movie' | 'series'), `addedAt`, optional `genre`/`where`/`progress`/`note`/
                // `link`; `watchedAt` is what makes one watched.
                if (!db.objectStoreNames.contains('screens')) {
                    db.createObjectStore('screens', { keyPath: 'id' });
                }

                // v13 — a record of tasks finished (`taskId|day`), because ticked tasks are
                // deleted after 24 hours and repeating ones keep no history. See
                // tasks/completions.js; the game's Tasks bonus reads it.
                if (!db.objectStoreNames.contains('taskLogs')) {
                    const store = db.createObjectStore('taskLogs', { keyPath: 'id' });
                    store.createIndex('day', 'day', { unique: false });
                }

                if (!db.objectStoreNames.contains('dailyPlans')) {
                    db.createObjectStore('dailyPlans', { keyPath: 'day' });
                }

                // v14 — Wardrobe: the items, one small photo each (`{ id: itemId, data }`, a
                // data URL kept apart so listing items never carries photos) and outfits
                // (a name and a list of item ids).
                for (const name of ['wardrobe', 'wardrobePhotos', 'outfits']) {
                    if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
                }
            };
        }).catch((error) => {
            this.opening = null;
            throw error;
        });

        return this.opening;
    }

    _run(storeName, mode, work) {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(storeName, mode);
            let result;
            tx.oncomplete = () => resolve(result);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
            result = work(tx);
        });
    }

    _request(request) {
        return new Promise((resolve, reject) => {
            request.onerror = () => reject(request.error);
            request.onsuccess = () => resolve(request.result);
        });
    }

    get(storeName, key) {
        return this._request(this.db.transaction(storeName, 'readonly').objectStore(storeName).get(key));
    }

    getAll(storeName) {
        return this._request(this.db.transaction(storeName, 'readonly').objectStore(storeName).getAll());
    }

    byIndex(storeName, indexName, value) {
        return this._request(
            this.db.transaction(storeName, 'readonly').objectStore(storeName).index(indexName).getAll(value),
        );
    }

    put(storeName, value) {
        return this._run(storeName, 'readwrite', (tx) => {
            tx.objectStore(storeName).put(value);
            return value;
        }).then((result) => {
            announce([storeName]);
            return result;
        });
    }

    /** Several writes, possibly across stores, in one transaction: all of them or none. */
    putAll(writes) {
        const names = [...new Set(writes.map(([name]) => name))];
        return this._run(names, 'readwrite', (tx) => {
            for (const [name, row] of writes) tx.objectStore(name).put(row);
        }).then((result) => {
            announce(names);
            return result;
        });
    }

    /**
     * Puts (`[store, row]`) and deletes (`[store, key]`), possibly across stores, in one
     * transaction: all of them or none. For changes that must not be left half done, such
     * as deleting a wardrobe item together with its photo and its place in every outfit.
     */
    changeAll(puts, deletes = []) {
        const names = [...new Set([...puts, ...deletes].map(([name]) => name))];
        if (!names.length) return Promise.resolve();
        return this._run(names, 'readwrite', (tx) => {
            for (const [name, row] of puts) tx.objectStore(name).put(row);
            for (const [name, key] of deletes) tx.objectStore(name).delete(key);
        }).then((result) => {
            announce(names);
            return result;
        });
    }

    delete(storeName, key) {
        return this._run(storeName, 'readwrite', (tx) => {
            tx.objectStore(storeName).delete(key);
        }).then((result) => {
            announce([storeName]);
            return result;
        });
    }

    /** Remove a logged batch only if every row is unchanged. */
    removeUnchanged(storeName, rows) {
        let removed = false;
        return this._run(storeName, 'readwrite', tx => {
            const store = tx.objectStore(storeName);
            let pending = rows.length;
            let matches = true;
            if (!pending) return;
            for (const row of rows) {
                const request = store.get(row.id);
                request.onsuccess = () => {
                    if (JSON.stringify(request.result) !== JSON.stringify(row)) matches = false;
                    pending--;
                    if (pending === 0 && matches) {
                        for (const item of rows) store.delete(item.id);
                        removed = true;
                    }
                };
            }
        }).then(() => {
            if (removed) announce([storeName]);
            return removed;
        });
    }

    count(storeName) {
        return this._request(this.db.transaction(storeName, 'readonly').objectStore(storeName).count());
    }

    /** Is there anything here worth backing up? Settings alone don't count. */
    async hasAnyData() {
        // Every store but settings (device preferences, not your data), taken from
        // LIFE_STORES so a new section can't be forgotten here — Journal and Inbox
        // were, and a user with only those was never told to back up.
        const names = Object.keys(LIFE_STORES).filter((name) => name !== 'settings');
        const counts = await Promise.all(names.map((name) => this.count(name)));
        return counts.some((n) => n > 0);
    }

    /** Every Life store, minus settings that belong to this device (see DEVICE_SETTINGS). */
    async exportAll() {
        const names = Object.keys(LIFE_STORES);
        const rows = await Promise.all(names.map((name) => this.getAll(name)));
        const life = Object.fromEntries(names.map((name, i) => [name, rows[i]]));
        life.settings = life.settings.filter((row) => !DEVICE_SETTINGS.includes(row.key));
        return life;
    }

    /**
     * Writes rows by key in one transaction — same as re-saving them, so a row
     * sharing a key with existing data replaces it and nothing else is touched.
     * All-or-nothing: any bad row aborts the whole transaction.
     */
    async importAll(life) {
        const names = Object.keys(LIFE_STORES).filter((name) => Array.isArray(life[name]));
        if (!names.length) return;

        await this._run(names, 'readwrite', (tx) => {
            try {
                names.forEach((name) => {
                    const store = tx.objectStore(name);
                    life[name].forEach((row) => store.put(row));
                });
            } catch (error) {
                // A thrown error alone would still commit the rows put before
                // it; aborting is what makes this genuinely all-or-nothing.
                tx.abort();
                throw error;
            }
        });
    }

    /** A completion changes the task and its dated log as one operation. Read the
     * current version under the write lock so an old tab cannot roll a series twice. */
    updateTaskCompletion(id, change) {
        let result;
        return this._run(['tasks', 'taskLogs'], 'readwrite', tx => {
            const tasks = tx.objectStore('tasks');
            const logs = tx.objectStore('taskLogs');
            const read = tasks.get(id);
            read.onsuccess = () => {
                result = read.result;
                if (!result) return;
                const update = change(result);
                if (!update) return;
                result = update.task;
                tasks.put(result);
                if (update.log) logs.put(update.log);
                if (update.removeLog) logs.delete(update.removeLog);
            };
        }).then(() => {
            announce(['taskLogs']);
            return result;
        });
    }

    /** Read and reconcile the daily selection in one transaction across tabs. */
    updateDayPlan(day, reconcile) {
        let result;
        return this._run('dailyPlans', 'readwrite', tx => {
            const store = tx.objectStore('dailyPlans');
            const request = store.get(day);
            request.onsuccess = () => {
                result = reconcile(request.result);
                if (JSON.stringify(result) !== JSON.stringify(request.result) && (result.taskIds.length || result.pin || result.used?.length || result.feedback || request.result)) store.put(result);
            };
        }).then(() => result);
    }

    async getSetting(key, fallback = null) {
        const record = await this.get('settings', key);
        return record ? record.value : fallback;
    }

    saveSetting(key, value) {
        return this.put('settings', { key, value });
    }
}

export const lifeDb = new LifeDatabase();
