import { bootGym, enterGym, reloadGym, startPlan } from '../gym/js/app.js';
import { $, closeModal, closeAllModals, toast } from './dom.js';
import { isStorageError, mayWarnAboutSave, SAVE_FAILED } from './storage-errors.js';
import { registerServiceWorker } from './updates.js';
import { hydrateIcons } from './icons.js';
import { initHome, showPage, PAGES } from './home.js';
import { currentWorkout, startWorkout } from '../gym/js/workout.js';
import { syncProgressLedger } from '../gym/js/progress.js';
import { initQuickAdd } from './quick-add.js';
import { enterNutrition } from '../nutrition/nutrition.js';
import { enterHabits } from '../habits/habits.js';
import { enterBody } from '../body/body.js';
import { enterVideos } from '../videos/videos.js';
import { enterTasks } from '../tasks/tasks.js';
import { enterJournal } from '../journal/journal.js';
import { enterInbox } from '../inbox/inbox.js';
import { enterWishlist } from '../wishlist/wishlist.js';
import { initBackup } from './backup.js';
import { initGame } from './game.js';
import { initSound } from './sound.js';

/**
 * Life: the shell that hosts every section. It owns routing (a hash, so a
 * reload or the iOS back gesture lands where you were), the Today home screen
 * (life/home.js), and the service worker. Each section is a self-contained app
 * inside its own `#<id>-section` container.
 *
 * A route is `#/<section>` or `#/<section>/<action>`: the action lets Today
 * open a section straight into what you tapped (`#/nutrition/log` opens the
 * food sheet). Each section's `enter(action)` handles its own actions.
 */

const SECTIONS = [
    // Gym is booted once up front, so entering it only needs to pick a tab.
    // `workout` opens the Workout tab; `workout:<plan id>` starts that plan.
    {
        id: 'gym',
        enter: async (action) => {
            await prepareTrainingWeek();
            if (document.body.dataset.section !== 'gym') return;
            enterGym();
            if (action === 'quick') return currentWorkout() ? document.querySelector('#gym-section [data-tab="today"]').click() : startWorkout();
            if (action === 'records') document.querySelector('#gym-section [data-tab="prs"]').click();
            else if (action === 'workout') document.querySelector('#gym-section [data-tab="today"]').click();
            else if (action?.startsWith('workout:')) return gymBoot.then(() => startPlan(action.slice('workout:'.length)));
        },
    },
    { id: 'nutrition', enter: enterNutrition },
    { id: 'habits', enter: enterHabits },
    // Weight follows Gym's kg/lb setting, which Gym loads while booting.
    { id: 'body', enter: (action) => gymBoot.then(() => enterBody(action)) },
    { id: 'videos', enter: enterVideos },
    { id: 'tasks', enter: enterTasks },
    // Reads finished workouts for its patterns, which Gym loads while booting.
    { id: 'journal', enter: action => gymBoot.then(() => enterJournal(action)) },
    { id: 'inbox', enter: enterInbox },
    { id: 'wishlist', enter: enterWishlist },
];

let gymBoot = null;
let trainingWeek = null;
function prepareTrainingWeek() {
    trainingWeek ??= gymBoot.then(syncProgressLedger).catch(error => { trainingWeek = null; throw error; });
    return trainingWeek;
}

// Each destination remembers its own scroll position. Section back links return to
// the destination that opened them, including a direct capture from another section.
const scrollPositions = new Map();
let activeId = null;
let routeVersion = 0;
let pageTransition = null;

const hrefFor = id => id === 'today' ? '#/' : '#/' + id;

async function loadSection(section, action, version) {
    const container = $('#' + section.id + '-section');
    const main = container.querySelector('main');
    main?.querySelectorAll('.section-load-error, .section-load-status').forEach(node => node.remove());
    const current = () => version === routeVersion;
    let notice = null;
    const loading = setTimeout(() => {
        if (!current() || !main) return;
        notice = document.createElement('p');
        notice.className = 'section-load-status';
        notice.setAttribute('role', 'status');
        notice.textContent = 'Loading…';
        main.prepend(notice);
    }, 200);
    if (main) {
        main.dataset.loadVersion = String(version);
        main.setAttribute('aria-busy', 'true');
    }
    try {
        await section.enter?.(action);
        if (current()) notice?.remove();
        return true;
    } catch (error) {
        console.error(error);
        if (!current() || !main) return false;
        notice?.remove();
        notice = document.createElement('div');
        notice.className = 'section-load-error';
        notice.setAttribute('role', 'alert');
        const message = document.createElement('p');
        message.textContent = 'Couldn’t load this section. Please try again.';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn btn-outline btn-small';
        retry.textContent = section.id === 'gym' ? 'Reload app' : 'Try again';
        retry.addEventListener('click', () => {
            notice.remove();
            if (section.id === 'gym') window.location.reload();
            else loadSection(section, action, version);
        });
        notice.append(message, retry);
        main.prepend(notice);
        return false;
    } finally {
        clearTimeout(loading);
        if (main?.dataset.loadVersion === String(version)) {
            main.removeAttribute('aria-busy');
            delete main.dataset.loadVersion;
        }
        if (!current()) notice?.remove();
    }
}

function updateWorkoutAccessory() {
    const workout = currentWorkout();
    const link = $('#workout-accessory');
    link.hidden = !workout || activeId === 'gym';
    document.body.classList.toggle('has-workout-accessory', !link.hidden);
    if (link.hidden) return;
    const entry = workout.entries.find(e => e.sets.some(s => !s.done));
    const next = entry ? entry.exerciseName + ' · Set ' + (entry.sets.findIndex(s => !s.done) + 1) : '';
    const rest = $('#rest-bar').hidden ? '' : $('#rest-label').textContent + ' ' + $('#rest-countdown').textContent;
    const label = ['Resume ' + workout.name, rest || next].filter(Boolean).join(' · ');
    if (link.textContent !== label) link.textContent = label;
}

async function route() {
    const version = ++routeVersion;
    pageTransition?.cancel();
    pageTransition = null;
    let [id = '', action = null] = location.hash.replace(/^#\/?/, '').split('/');
    if (id === 'wardrobe') {
        id = 'library';
        action = null;
        history.replaceState(null, '', '#/library');
    }
    const section = SECTIONS.find(candidate => candidate.id === id);
    if (!section && !Object.hasOwn(PAGES, id)) id = 'today';
    const previous = activeId;
    const fromCapture = Boolean(previous && (id !== previous) && action === 'new' && id === 'inbox');
    if (previous) scrollPositions.set(previous, window.scrollY);
    const savedScroll = action ? 0 : scrollPositions.get(id) || 0;
    activeId = id;
    closeAllModals();
    const origin = history.state?.lifeOrigin || (previous !== id ? previous : null) || 'today';
    if (section || action) history.replaceState({ lifeOrigin: origin, fromCapture }, '', hrefFor(id));
    $('#life-home').hidden = Boolean(section);
    SECTIONS.forEach(({ id: sectionId }) => {
        $('#' + sectionId + '-section').hidden = sectionId !== id;
    });
    if (section) document.body.dataset.section = id;
    else delete document.body.dataset.section;
    for (const a of document.querySelectorAll('.dash-nav a')) {
        if (a.dataset.page === (section ? 'library' : id)) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
    }
    if (section) {
        const back = $('#' + id + '-section .life-back');
        back.href = hrefFor(origin);
        back.lastChild.textContent = PAGES[origin] || 'Back';
    }
    updateWorkoutAccessory();
    const homeReady = showPage(section ? null : id, action);
    try {
        if (section) {
            if (!await loadSection(section, action, version)) return;
        } else await homeReady;
    } catch (error) {
        if (version === routeVersion) showFatal(error);
        return;
    }
    if (version !== routeVersion) return;
    updateWorkoutAccessory();
    window.scrollTo(0, savedScroll);
    if (previous && previous !== id && !document.querySelector('.modal.active')
        && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const content = section ? $('#' + id + '-section main') : $('#dash-' + id);
        if (content?.animate) {
            pageTransition = content.animate([{ opacity: 0.86 }, { opacity: 1 }], {
                duration: 180,
                easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
            });
        }
    }
    if (previous && previous !== id && !document.querySelector('.modal.active') && !document.activeElement?.matches('textarea,input')) {
        const title = section ? [...document.querySelectorAll('#' + id + '-section h1')].find(node => node.getClientRects().length) : $('#dash-' + id + ' h1');
        if (title) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
    }
}

/**
 * Modal chrome shared by every section: the close/cancel buttons, a tap on
 * the backdrop, and Escape. Delegated from the document, so a section's
 * static modal markup is covered without it wiring anything itself.
 * Close buttons resolve their own modal, so nested sheets close one layer at
 * a time instead of collapsing the whole stack.
 */
function initModalChrome() {
    document.addEventListener('click', (event) => {
        const targetLink = event.target.closest('.modal a[href^="#/"]');
        if (targetLink && history.state?.lifeSheet && !event.defaultPrevented) {
            event.preventDefault();
            closeAllModals();
            location.replace(targetLink.getAttribute('href'));
            return;
        }
        const button = event.target.closest('.modal-close, .modal-cancel');
        if (button) {
            closeModal(button.closest('.modal').id);
            return;
        }
        if (event.target.classList?.contains('modal')) closeModal(event.target.id);
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeModal();
    });
}

function showFatal(error) {
    console.error(error);
    const banner = document.createElement('div');
    banner.className = 'fatal-error';
    banner.textContent = `Could not start: ${error.message}`;
    document.body.prepend(banner);
}

/**
 * Failed writes that nothing caught. Only storage-looking errors get a toast,
 * at most one per half minute: a generic "something went wrong" on every
 * stray error would be noise, and the app can't promise the data is safe.
 */
function warnAboutFailedSaves() {
    const warn = (reason) => {
        if (isStorageError(reason) && mayWarnAboutSave()) toast(SAVE_FAILED, { type: 'error' });
    };
    window.addEventListener('unhandledrejection', (event) => warn(event.reason));
    window.addEventListener('error', (event) => warn(event.error));
}

async function start() {
    registerServiceWorker();
    initModalChrome();
    warnAboutFailedSaves();
    // Ask the browser to keep this app's data when the phone is short of space.
    // Best effort: iOS may decline, and nothing depends on the answer.
    navigator.storage?.persist?.().catch(() => {});

    // Started before the first route so a section that needs Gym's data (Body
    // reads its weight unit) can wait on it, even on a direct load of its URL.
    hydrateIcons();
    gymBoot = bootGym().then(initGame);
    initBackup({ gymReady: () => gymBoot, reloadGym });
    initQuickAdd();
    initHome(() => gymBoot, prepareTrainingWeek);
    new ResizeObserver(([entry]) => {
        document.documentElement.style.setProperty('--dock-space', entry.target.offsetHeight + 'px');
    }).observe($('.dash-dock'));
    history.scrollRestoration = 'manual';
    document.addEventListener('life-note-captured', () => {
        if (activeId === 'inbox' && history.state?.fromCapture) history.back();
    });
    setInterval(() => { if (!document.hidden) updateWorkoutAccessory(); }, 1000);
    initSound();
    window.addEventListener('hashchange', route);
    await route();
    await prepareTrainingWeek();
}

start().catch(showFatal);
