// Optional mobile regression walkthrough. Point LIFE_PLAYWRIGHT_PATH at an
// external Playwright installation. The app itself has no package dependencies.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.LIFE_PLAYWRIGHT_PATH || 'playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const mime = { js: 'application/javascript', css: 'text/css', html: 'text/html', png: 'image/png', webmanifest: 'application/manifest+json' };
let newWorker = false;
// Isolated loopback origin and Pages-style subpath. Serve a second worker in
// memory to exercise an update without editing the checkout or its real cache.
const server = createServer(async (req, res) => {
    try {
        const pathname = new URL(req.url, 'http://localhost').pathname;
        const file = resolve(root, '.' + pathname.slice('/life'.length), pathname.endsWith('/') ? 'index.html' : '');
        if (!pathname.startsWith('/life/') || !file.startsWith(resolve(root) + sep)) throw new Error('Unknown file');
        let body = await readFile(file);
        if (newWorker && pathname === '/life/sw.js') body = body.toString().replace(/const CACHE_VERSION = 'v\d+'/,"const CACHE_VERSION = 'v999999'");
        res.writeHead(200, { 'Content-Type': mime[file.split('.').at(-1)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(body);
    } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port + '/life/';
let browser;
try {
    browser = await chromium.launch({ channel: process.env.LIFE_BROWSER_CHANNEL || undefined });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Europe/London', reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    const accessibilityIssues = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', msg => { if (msg.type() === 'error' && !msg.text().includes('Failed to load resource') && !msg.text().includes('TEST_SECTION_FAILURE')) errors.push(msg.text()); });
    page.setDefaultTimeout(6500);
    await page.clock.setFixedTime(new Date('2026-12-15T14:35:00Z'));
    const nav = async id => {
        await page.locator('.dash-nav [data-page="' + id + '"]').click();
        await page.locator('#dash-' + id).waitFor({state:'visible'});
        if (id !== 'library') await page.waitForFunction(() => !document.querySelector('#life-home > section:not([hidden]) [aria-busy="true"]'));
    };
    const button = name => page.getByRole('button', { name, exact: true });
    const visible = locator => locator.waitFor({ state: 'visible' });
    const hero = text => visible(page.locator('.dash-hero h2').getByText(text, { exact: true }));
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const titleHasNoOutline = async () => {
        const title = page.locator('h1:focus');
        await visible(title);
        assert.equal(await title.evaluate(node => getComputedStyle(node).outlineStyle), 'none');
    };
    const preview = async name => {
        const directory = process.env.LIFE_PREVIEW_DIR;
        if (!directory) return;
        await mkdir(directory, { recursive: true });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: resolve(directory, name + '.png'), animations: 'disabled' });
    };
    const audit = async () => {
        if (!process.env.LIFE_AXE_PATH) return;
        await page.addScriptTag({ path: process.env.LIFE_AXE_PATH });
        const failures = await page.evaluate(async () => {
            const result = await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] });
            return result.violations.map(v => [v.id, v.nodes.map(n => n.target)]);
        });
        if (failures.length) accessibilityIssues.push({ route: new URL(page.url()).hash, failures });
    };

    await page.goto(url);
    const first = page.getByRole('link', { name: 'Add your first priority' });
    await visible(first);
    const box = await first.boundingBox();
    assert.ok(box.y + box.height < 760);
    assert.ok(await noOverflow());
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.evaluate(async () => {
        const { openModal, closeModal } = await import('./life/dom.js');
        openModal('quick-add-modal');
        openModal('confirm-modal');
        closeModal('confirm-modal');
        openModal('confirm-modal');
    });
    await visible(page.locator('#confirm-modal.active'));
    assert.equal(await page.locator('#confirm-modal').evaluate(node => node.inert), false);
    await page.keyboard.press('Tab');
    assert.ok(await page.locator('#confirm-modal').evaluate(node => node.contains(document.activeElement)), 'keyboard stays in the top sheet');
    await page.evaluate(async () => {
        const { closeModal } = await import('./life/dom.js');
        closeModal('confirm-modal');
    });
    await visible(page.locator('#quick-add-modal.active'));
    await page.locator('#quick-add-modal .modal-close').click();
    await page.locator('#quick-add-modal').waitFor({state: 'hidden'});
    await audit();
    await preview('fresh-install');
    await page.evaluate(() => {
        window.lifeTransitionCount = 0;
        const original = Element.prototype.animate;
        Element.prototype.animate = function (...args) {
            if (this.id === 'dash-plan') window.lifeTransitionCount++;
            return original.apply(this, args);
        };
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await nav('plan');
    await page.waitForFunction(() => window.lifeTransitionCount === 1);
    await nav('today');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await nav('plan');
    assert.equal(await page.evaluate(() => window.lifeTransitionCount), 1, 'reduced motion skips page fades');
    await nav('today');
    await page.evaluate(async () => {
        const { lifeDb } = await import('./life/db.js');
        const original = lifeDb.getAll.bind(lifeDb);
        let fail = true;
        lifeDb.getAll = async name => {
            if (name === 'tasks' && fail) {
                fail = false;
                await new Promise(resolve => setTimeout(resolve, 350));
                throw new Error('TEST_SECTION_FAILURE');
            }
            return original(name);
        };
    });
    await nav('library');
    await page.locator('#library-content a[href="#/tasks"]').click();
    await visible(page.locator('#tasks-section .section-load-status'));
    await visible(page.getByText('Couldn’t load this section. Please try again.', { exact: true }));
    await page.locator('#tasks-section').getByRole('button', { name: 'Try again' }).click();
    await page.locator('#tasks-section .section-load-error').waitFor({ state: 'hidden' });
    await visible(page.locator('#tasks-body'));
    await nav('today');
    // Real input through the fresh-install action.
    await first.click();
    await page.getByPlaceholder('What needs doing').fill('Submit assignment');
    await page.locator('#task-modal button[type=submit]').click();
    await visible(page.getByRole('heading', { name: 'Edit task' }));
    await page.goBack();
    await page.locator('#task-modal').waitFor({ state: 'hidden' });
    await nav('today');
    await hero('Submit assignment');
    await button('Mark done').focus();
    await page.keyboard.press('Enter');
    await visible(page.getByRole('link', { name: 'Plan tomorrow' }));
    assert.equal(await page.locator('#toast').getAttribute('data-tone'), 'success');
    await preview('completed-day');
    assert.ok(await page.getByRole('link', { name: 'Plan tomorrow' }).evaluate(n => n === document.activeElement));
    await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
    await hero('Submit assignment');
    console.log('Passed fresh install, completion, keyboard focus and Undo');

    await page.evaluate(async () => {
        const { lifeDb } = await import('./life/db.js');
        await lifeDb.put('habits', { id: 'water', name: 'Drink water', startDay: '2026-12-15', days: [1] });
        await lifeDb.put('habits', { id: 'reset', name: 'Afternoon reset', startDay: '2026-12-15', days: [1],
            timeOfDay: 'afternoon', steps: [{id: 'stand', text: 'Stand up'}] });
    });
    await page.reload();
    await hero('Afternoon reset');
    await button('Open checklist').click();
    assert.doesNotMatch(await page.locator('#routine-body').innerText(), /\bnull\b/);
    await page.locator('#routine-body button').click();
    await page.locator('#routine-modal').waitFor({state: 'hidden'});
    await button('Mark Drink water done').click();
    await visible(page.getByRole('button', { name: 'Habits: 2 of 2, today. View details' }));
    await page.locator('.dash-undo').getByRole('button', { name: 'Undo' }).click();
    await visible(page.getByRole('button', { name: 'Habits: 1 of 2, today. View details' }));
    await nav('plan');
    await visible(page.locator('#plan-content').getByText('Submit assignment', { exact: true }));
    await button('Open Submit assignment').click();
    await visible(page.getByRole('heading', { name: 'Edit task' }));
    await page.goBack();
    await page.locator('#task-modal').waitFor({ state: 'hidden' });
    await visible(button('Mark Submit assignment done'));
    assert.equal(await page.locator('#plan-content').getByText('Drink water', { exact: true }).count(), 0);
    await button('Tomorrow').click();
    assert.equal(await page.locator('#plan-content a', { hasText: 'Add task' }).getAttribute('href'), '#/tasks/add:2026-12-16');
    await button('Today').click();
    await nav('today');

    // Disposable fixture via the production adapters. All later writes take
    // place through the UI, including repeat completion and meal snapshots.
    await page.evaluate(async () => {
        const { lifeDb } = await import('./life/db.js');
        const { database } = await import('./gym/js/db.js');
        const { addTask } = await import('./tasks/store.js');
        await addTask({ title: 'Call office', date: '2026-12-15', time: '15:00', repeat: { unit: 'day', every: 1 } });
        await lifeDb.put('savedMeals', { id: 'breakfast', name: 'Usual oats', items: [{ name: 'Oats', kcal: 150, proteinG: 5, carbsG: 27, fatG: 3 }], createdAt: new Date().toISOString() });
        await database.saveTemplate({ id: 'pull', name: 'Pull Day', exercises: [{ exerciseId: 'barbell-bench-press', sets: 2, reps: 6, rir: 2, restSeconds: 120 }] });
    });
    await page.reload();
    await hero('Call office');
    assert.equal(await page.locator('#life-today .dash-list').getByText('Pull Day', { exact: true }).count(), 0);
    await preview('busy-afternoon');
    await button('Change priority').click();
    await button('Submit assignment').click();
    await hero('Submit assignment');
    await button('Mark done').click();
    await hero('Call office');
    await button('Mark done').dblclick();
    await hero('Pull Day');
    const rolled = await page.evaluate(async () => {
        const { lifeDb } = await import('./life/db.js');
        return (await lifeDb.getAll('tasks')).find(t => t.title === 'Call office').date;
    });
    assert.equal(rolled, '2026-12-16');

    await page.getByRole('link', { name: 'Log food' }).click();
    await button('Breakfast').click();
    await visible(page.getByText('My meals · Add to Breakfast', { exact: true }));
    await context.setOffline(true);
    await page.getByRole('searchbox', { name: 'Search foods' }).fill('apple');
    await visible(page.getByText('You’re offline. Your saved foods still work.', { exact: true }));
    await page.locator('.food-retry').click();
    await visible(page.getByText('Searching…', { exact: true }));
    await visible(page.getByText('You’re offline. Your saved foods still work.', { exact: true }));
    await page.getByRole('searchbox', { name: 'Search foods' }).fill('');
    await context.setOffline(false);
    await page.getByRole('button', { name: /Usual oats.*150/ }).click();
    await page.locator('#food-modal').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(async () => (await (await import('./life/db.js')).lifeDb.getAll('nutritionEntries'))[0].meal), 'breakfast');
    await visible(page.getByText('Usual oats added to Breakfast', { exact: true }));
    await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
    await visible(page.getByText('Usual oats removed from Breakfast', { exact: true }));
    assert.equal(await page.evaluate(async () => (await (await import('./life/db.js')).lifeDb.getAll('nutritionEntries')).length), 0);
    await nav('today');
    await page.getByRole('link', { name: 'Log food' }).click();
    await button('Breakfast').click();
    await page.getByRole('button', { name: /Usual oats.*150/ }).click();
    await page.locator('#food-modal').waitFor({ state: 'hidden' });
    await page.evaluate(async () => {
        const { lifeDb } = await import('./life/db.js');
        const [entry] = await lifeDb.getAll('nutritionEntries');
        await lifeDb.put('nutritionEntries', { ...entry, name: 'Edited oats' });
    });
    await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
    await visible(page.getByText('Couldn’t undo because the food was changed or removed.', { exact: true }));
    assert.equal(await page.evaluate(async () => (await (await import('./life/db.js')).lifeDb.getAll('nutritionEntries'))[0].name), 'Edited oats');

    await nav('today');
    await page.getByRole('link', { name: 'Habits', exact: true }).click();
    await visible(page.locator('#habits-section'));
    await titleHasNoOutline();
    await nav('today');
    await titleHasNoOutline();
    await page.getByRole('link', { name: 'Journal', exact: true }).click();
    await visible(page.locator('#journal-section'));
    await nav('today');
    await button('Quick add').click();
    await page.getByRole('button', { name: /Note Capture a thought/ }).click();
    await page.getByRole('textbox', { name: 'New note' }).fill('Remember the tickets');
    await button('Save').click();
    await hero('Pull Day');
    console.log('Passed pin, recurring task, saved breakfast and note return');

    await button('Start Pull Day').click();
    const holdResult = await page.evaluate(async () => {
        const { bindHold } = await import('./life/dom.js');
        const testButton = document.createElement('button');
        document.body.append(testButton);
        let count = 0;
        bindHold(testButton, () => count++);
        testButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 23, isPrimary: true, button: 0 }));
        await new Promise(resolve => setTimeout(resolve, 600));
        document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 23, isPrimary: true, button: 0 }));
        const released = count;
        await new Promise(resolve => setTimeout(resolve, 300));
        testButton.click();
        const afterKeyboard = count;
        await new Promise(resolve => setTimeout(resolve, 650));
        testButton.click();
        const afterAccessibleClick = count;
        testButton.remove();
        return { released, afterKeyboard, afterAccessibleClick };
    });
    assert.ok(holdResult.released >= 2, 'holding repeats');
    assert.equal(holdResult.afterKeyboard, holdResult.released, 'pointer click is not counted twice');
    assert.equal(holdResult.afterAccessibleClick, holdResult.released + 1, 'keyboard click still works');
    await page.locator('.set-check').first().click();
    await visible(page.locator('#rest-bar'));
    assert.match(await page.locator('#rest-status').innerText(), /Rest started/);
    assert.match(await page.locator('.set-check').first().getAttribute('aria-label'), /not done/);
    await page.locator('#rest-plus').click();
    assert.match(await page.locator('#rest-status').innerText(), /Rest adjusted/);
    await page.evaluate(async () => (await import('./life/dom.js')).toast('Couldn’t save that', { type: 'error' }));
    const toastBox = await page.locator('#toast').boundingBox();
    const restBox = await page.locator('#rest-bar').boundingBox();
    assert.ok(toastBox.y + toastBox.height <= restBox.y, 'error message stays above the rest timer');
    assert.equal(await page.locator('#toast').getAttribute('data-tone'), 'error');
    await nav('today');
    await button('Resume Pull Day').waitFor();
    await visible(page.locator('#workout-accessory'));
    assert.match(await page.locator('#workout-accessory').innerText(), /Rest/);
    await preview('active-workout');
    await nav('progress');
    await visible(page.getByRole('heading', { name: 'Milestones' }));
    await audit();
    await page.getByText('Dashboard feedback', { exact: true }).click();
    await page.getByLabel('What was hard to find today?').fill('Breakfast was easy to log');
    await button('Save note').click();
    await visible(page.getByText('Feedback saved', { exact: true }));
    await visible(page.locator('.dash-feedback p').filter({ hasText: 'Call office' }));
    await nav('plan');
    await audit();
    await nav('library');
    await audit();
    assert.equal(await page.locator('#library-content a').count(), 9);
    for (const id of ['tasks','habits','inbox','journal','gym','nutrition','body','videos','wishlist']) {
        await page.locator('#library-content a[href="#/'+id+'"]').click();
        await visible(page.locator('#'+id+'-section'));
        await audit();
        await page.locator('#'+id+'-section .life-back').click();
        await visible(page.locator('#library-content'));
    }
    await page.evaluate(async () => {
        const { database } = await import('./gym/js/db.js');
        const { loadWorkouts } = await import('./gym/js/store.js');
        await database.saveWorkout({ id: 'history-edit-fixture', name: 'Old workout', status: 'completed',
            date: '2026-12-14', startedAt: '2026-12-14T12:00:00Z', finishedAt: '2026-12-14T13:00:00Z',
            entries: [{ exerciseId: 'barbell-bench-press', exerciseName: 'Bench press', sets: [{ weightKg: 50, reps: 5, rir: 2, done: true }] }] });
        await loadWorkouts();
    });
    await page.goto(url + '#/gym');
    await page.locator('#gym-section [data-tab="history"]').click();
    await page.getByRole('button', { name: /Old workout/ }).click();
    await button('Edit workout').click();
    await page.locator('#workout-detail-modal').getByLabel('Workout name', { exact: true }).fill('Updated workout');
    await page.getByLabel(/Set 1 weight in/).fill('60');
    await button('Save changes').click();
    await visible(page.getByRole('heading', { name: 'Updated workout' }));
    const historyEdit = await page.evaluate(async () => (await (await import('./gym/js/db.js')).database.getWorkoutById('history-edit-fixture')));
    assert.equal(historyEdit.name, 'Updated workout');
    assert.equal(historyEdit.entries[0].sets[0].weightKg, 60);
    await page.goBack();
    await page.goto(url + '#/wardrobe/outfits');
    await page.waitForURL('**/#/library');
    await page.locator('#workout-accessory').click();
    await visible(page.locator('.set-check.done'));
    console.log('Passed nine section routes, legacy bookmark and active workout return');

    newWorker = true;
    await page.evaluate(async () => { const registration = await navigator.serviceWorker.ready; await registration.update(); });
    await visible(page.getByText('A new version is ready.', { exact: true }));
    await button('Later').click();
    assert.equal(await page.locator('.set-check.done').count(), 1);
    await context.setOffline(true);
    await page.reload();
    await visible(page.locator('.set-check.done'));
    await visible(page.locator('#rest-bar'));
    await nav('today');
    await visible(button('Resume Pull Day'));
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 320, height: 700 });
    await page.addStyleTag({content:'html { font-size: 200% !important; }'});
    await page.locator('#life-today:not([aria-busy])').waitFor();
    assert.ok(await noOverflow(), 'Today must reflow at large text / narrow width');
    await audit();
    await nav('library');
    assert.ok(await noOverflow(), 'Library must reflow at large text / narrow width');
    for (const destination of ['plan', 'progress']) {
        await nav(destination);
        assert.ok(await noOverflow(), destination + ' must reflow at large text / narrow width');
    }
    await page.locator('#workout-accessory').click();
    await visible(page.locator('.set-check.done'));
    if (!await noOverflow()) {
        const overflowing = await page.locator('#gym-section *').evaluateAll(nodes => nodes
            .filter(node => node.getBoundingClientRect().right > innerWidth + 1)
            .map(node => node.className?.baseVal ?? node.className).slice(0, 25));
        assert.fail('Active workout overflows at large text: ' + overflowing.join(', '));
    }
    await page.clock.setFixedTime(new Date('2026-12-16T08:00:00Z'));
    await nav('today');
    await visible(page.getByRole('button', { name: 'Priorities: 0 of 1, today. View details' }));
    await visible(page.getByRole('button', { name: 'Habits: 0 of 0, today. View details' }));
    assert.deepEqual(accessibilityIssues, []);
    assert.deepEqual(errors, []);
    console.log('Passed worker update during workout, offline reload, dark mode and narrow reflow');
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}
