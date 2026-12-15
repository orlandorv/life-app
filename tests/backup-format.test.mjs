import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    LIFE_FORMAT,
    LIFE_VERSION,
    GYM_FORMAT,
    LIFE_STORES,
    DEVICE_SETTINGS,
    NUDGE_AFTER_DAYS,
    buildBackup,
    inspectBackup,
    summarize,
    needsNudge,
} from '../life/backup-format.js';

// One valid row per store, shaped like what each section's own add/save writes.
const SAMPLE = {
    dailyPlans: { day: '2026-11-01', taskIds: ['t1'], pin: { kind: 'task', id: 't1' } },
    foods: { id: 'f1', name: 'Oats' },
    nutritionEntries: { id: 'n1', day: '2026-11-01', name: 'Oats' },
    habits: { id: 'h1', name: 'Stretch', days: [0, 2, 4], startDay: '2026-10-01', timeOfDay: 'night' },
    habitLogs: { id: 'h1|2026-11-01', habitId: 'h1', day: '2026-11-01' },
    bodyEntries: { day: '2026-11-01', weightKg: 82, sleepHours: null, steps: 9000 },
    routineTicks: { id: 'h1|2026-11-01', habitId: 'h1', day: '2026-11-01', steps: ['s1'] },
    videos: { id: 'v1', title: 'Form check', url: 'https://example.com/v', watched: false, addedAt: '2026-10-01T10:00:00.000Z' },
    tasks: { id: 't1', title: 'Renew passport', date: '2026-11-10', time: null, done: false, createdAt: '2026-10-01T10:00:00.000Z', calendarSequence: 0 },
    journalEntries: { day: '2026-11-01', mood: 4, energy: null, note: 'Good session', dreams: 'Flying', morning: 'Slow start', afternoon: 'Gym', night: 'Early bed' },
    notes: { id: 'i1', text: 'Try a deload #gym', createdAt: '2026-10-01T10:00:00.000Z', pinned: true },
    books: { id: 'b1', title: 'Atomic Habits', author: 'James Clear', topic: 'Self-improvement', note: 'From Sam', link: 'https://shop.example/b', addedAt: '2026-10-01T10:00:00.000Z', readAt: '2026-10-20T10:00:00.000Z' },
    wardrobe: { id: 'c1', name: 'Linen shirt', category: 'Tops', colour: 'Navy', brand: 'Uniqlo', size: 'M', price: 35, note: 'Summer', createdAt: '2026-10-01T10:00:00.000Z' },
    wardrobePhotos: { id: 'c1', data: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' },
    outfits: { id: 'o1', name: 'Dinner', itemIds: ['c1'], note: 'Smart', createdAt: '2026-10-02T10:00:00.000Z' },
    taskLogs: { id: 't1|2026-10-20', taskId: 't1', day: '2026-10-20' },
    screens: { id: 's1', title: 'Severance', kind: 'series', genre: 'Thriller', where: 'Apple TV', progress: 'S2 E4', note: 'From Sam', link: 'https://shop.example/s', addedAt: '2026-10-01T10:00:00.000Z', watchedAt: '2026-10-20T10:00:00.000Z' },
    wishlist: { id: 'w1', name: 'Headphones', price: 129.99, category: 'Tech', link: 'https://shop.example/h', note: 'Black', starred: true, boughtAt: '2026-10-20T10:00:00.000Z', createdAt: '2026-10-01T10:00:00.000Z', wardrobeId: 'c1' },
    savedMeals: { id: 'm1', name: 'Usual breakfast', items: [{ name: 'Oats', kcal: 150, proteinG: 5, carbsG: 27, fatG: 3 }], createdAt: '2026-10-01T10:00:00.000Z' },
    settings: { key: 'someSetting', value: 1 },
};

const life = (overrides = {}) => ({ ...Object.fromEntries(Object.entries(SAMPLE).map(([k, v]) => [k, [v]])), ...overrides });
const file = (lifeData = life()) => JSON.parse(JSON.stringify(buildBackup({ gym: null, life: lifeData })));

test('the game ledger is portable but the sound preference stays on the phone', () => {
    assert.ok(DEVICE_SETTINGS.includes('lifeGameDevice'));
    assert.ok(!DEVICE_SETTINGS.includes('lifeGame'));
});

test('every store has a sample row here — add one when a store is added', () => {
    assert.deepEqual(Object.keys(SAMPLE).sort(), Object.keys(LIFE_STORES).sort());
});

test('a full backup survives JSON and is accepted, with every row kept', () => {
    const info = inspectBackup(file());
    assert.equal(info.kind, 'life');
    for (const store of Object.keys(LIFE_STORES)) assert.equal(info.life[store].length, 1, `${store} lost rows`);
});

test('every store rejects a damaged row (so no store is left unchecked)', () => {
    for (const store of Object.keys(LIFE_STORES)) {
        assert.throws(() => inspectBackup(file(life({ [store]: [{}] }))), /damaged/, `${store} accepted an empty row`);
    }
});

test('a store that is not an array is rejected', () => {
    assert.throws(() => inspectBackup(file(life({ habits: 'nope' }))), /damaged/);
});

test('optional fields: absent or valid is fine, an invalid value is not', () => {
    const habit = SAMPLE.habits;
    const { timeOfDay, ...plain } = habit;
    assert.doesNotThrow(() => inspectBackup(file(life({ habits: [plain] }))));
    assert.doesNotThrow(() => inspectBackup(file(life({ habits: [{ ...habit, timeOfDay: 'morning' }] }))));
    assert.throws(() => inspectBackup(file(life({ habits: [{ ...habit, timeOfDay: 'dawn' }] }))), /damaged/);
    // a weekly target is a whole number of times, 1 to 6
    for (const ok of [1, 3, 6]) assert.doesNotThrow(() => inspectBackup(file(life({ habits: [{ ...habit, days: [0, 1, 2, 3, 4, 5, 6], weeklyTarget: ok }] }))), String(ok));
    for (const bad of [0, 7, 2.5, '3', null]) assert.throws(() => inspectBackup(file(life({ habits: [{ ...habit, weeklyTarget: bad }] }))), /damaged/, String(bad));
    // a task's repeat is a known unit, 1 to 99 of them, and an anchor day
    const task = SAMPLE.tasks;
    assert.doesNotThrow(() => inspectBackup(file(life({ tasks: [{ ...task, repeat: { unit: 'week', every: 2, anchor: '2026-11-10' } }] }))));
    for (const bad of [{ unit: 'fortnight', every: 1, anchor: '2026-11-10' }, { unit: 'week', every: 0, anchor: '2026-11-10' }, { unit: 'week', every: 1 }, { unit: 'week', every: 1, anchor: 'tomorrow' }, 'weekly', null]) {
        assert.throws(() => inspectBackup(file(life({ tasks: [{ ...task, repeat: bad }] }))), /damaged/, JSON.stringify(bad));
    }
    assert.throws(() => inspectBackup(file(life({ journalEntries: [{ ...SAMPLE.journalEntries, mood: 9 }] }))), /damaged/);
    assert.throws(() => inspectBackup(file(life({ journalEntries: [{ ...SAMPLE.journalEntries, dreams: 5 }] }))), /damaged/);
    assert.throws(() => inspectBackup(file(life({ notes: [{ ...SAMPLE.notes, text: '' }] }))), /damaged/);
});

test('device-only settings never travel on import', () => {
    const rows = [{ key: DEVICE_SETTINGS[0], value: '2020-01-01' }, SAMPLE.settings];
    const info = inspectBackup(file(life({ settings: rows })));
    assert.deepEqual(info.life.settings.map((r) => r.key), [SAMPLE.settings.key]);
});

test('files that are not backups, or are from a newer version, are refused', () => {
    assert.throws(() => inspectBackup(null), /isn’t a Life/);
    assert.throws(() => inspectBackup({ format: 'something-else' }), /isn’t a Life/);
    assert.throws(() => inspectBackup({ ...file(), version: LIFE_VERSION + 1 }), /newer version/);
});

test('a bare Gym backup (from before Life existed) is still accepted', () => {
    const gym = { format: GYM_FORMAT, version: 3, exercises: [{ id: 'x' }], templates: [], workouts: [], settings: [] };
    const info = inspectBackup(gym);
    assert.equal(info.kind, 'gym');
    assert.equal(info.life, null);
});

test('summarize counts what the import preview shows', () => {
    const counts = summarize(inspectBackup(file()));
    assert.equal(counts.habits, 1);
    assert.equal(counts.journalDays, 1);
    assert.equal(counts.notes, 1);
    assert.equal(counts.tasks, 1);
    assert.equal(counts.dailyPlans, 1);
    assert.equal(counts.savedMeals, 1);
    assert.equal(counts.wishlist, 1);
    assert.equal(counts.books, 1);
    assert.equal(counts.screens, 1);
    assert.equal(counts.wardrobe, 1);
    assert.equal(counts.outfits, 1);
});

test('the backup reminder: needs data, then waits NUDGE_AFTER_DAYS from the last backup', () => {
    const now = new Date('2026-11-20T12:00:00Z');
    const daysAgo = (n) => new Date(now.getTime() - n * 86400000).toISOString();
    assert.equal(needsNudge({ lastBackupAt: null, hasData: false, now }), false, 'nothing to lose, nothing to say');
    assert.equal(needsNudge({ lastBackupAt: null, hasData: true, now }), true, 'data and never backed up');
    assert.equal(needsNudge({ lastBackupAt: daysAgo(NUDGE_AFTER_DAYS - 1), hasData: true, now }), false);
    assert.equal(needsNudge({ lastBackupAt: daysAgo(NUDGE_AFTER_DAYS), hasData: true, now }), true);
});

test('format constants are the strings the files on disk already use', () => {
    assert.equal(LIFE_FORMAT, 'life-backup');
    assert.equal(GYM_FORMAT, 'gym-tracker-backup');
});

test('wardrobe rows: photos must be image data of a sensible size, prices positive, outfits lists of ids', () => {
    const bad = (store, row) => assert.throws(() => inspectBackup(file(life({ [store]: [row] }))), /damaged/, `${store} ${JSON.stringify(row).slice(0, 60)}`);
    const { price, note, ...plainItem } = SAMPLE.wardrobe;
    assert.doesNotThrow(() => inspectBackup(file(life({ wardrobe: [plainItem] }))), 'an item with only its required fields');
    for (const p of [0, -5, NaN, '35']) bad('wardrobe', { ...SAMPLE.wardrobe, price: p });
    bad('wardrobe', { ...SAMPLE.wardrobe, colour: 5 });
    bad('wardrobe', { ...SAMPLE.wardrobe, name: '' });
    for (const data of ['', 'https://example.com/a.jpg', 'data:text/html;base64,PGh0bWw+', 5, `data:image/jpeg;base64,${'A'.repeat(600_000)}`]) bad('wardrobePhotos', { id: 'c1', data });
    bad('wardrobePhotos', { data: SAMPLE.wardrobePhotos.data });
    bad('outfits', { ...SAMPLE.outfits, itemIds: 'c1' });
    bad('outfits', { ...SAMPLE.outfits, itemIds: ['c1', 7] });
    bad('outfits', { ...SAMPLE.outfits, note: 3 });
    assert.doesNotThrow(() => inspectBackup(file(life({ outfits: [{ ...SAMPLE.outfits, itemIds: ['gone'] }] }))), 'a missing item is dropped on read, not refused');
    bad('wishlist', { ...SAMPLE.wishlist, wardrobeId: 4 });
    const { wardrobeId, ...before } = SAMPLE.wishlist;
    assert.doesNotThrow(() => inspectBackup(file(life({ wishlist: [before] }))), 'a wishlist item from before the link existed');
});

test('a pre-dashboard backup retains Wardrobe items, photos, outfits and Wishlist references', () => {
    const old = life();
    delete old.dailyPlans;
    const restored = inspectBackup(file(old)).life;
    for (const store of ['wardrobe', 'wardrobePhotos', 'outfits', 'wishlist']) {
        assert.deepEqual(restored[store], old[store]);
    }
    assert.deepEqual(inspectBackup(file(restored)).life, restored);
});

test('daily priority references and legacy photos reject damaged input', () => {
    for (const patch of [{ taskIds: ['t','t'] }, { taskIds: ['a','b','c','d'] }, { pin: { kind: 'unknown', id: 'x' } }, { used: [null] }, { feedback: {} }]) {
        assert.throws(() => inspectBackup(file(life({ dailyPlans: [{ ...SAMPLE.dailyPlans, ...patch }] }))), /damaged/);
    }
    for (const data of ['data:text/html;base64,abc', 'data:image/jpeg;base64,' + 'A'.repeat(600000)]) {
        assert.throws(() => inspectBackup(file(life({ wardrobePhotos: [{ id: 'c1', data }] }))), /damaged/);
    }
});
