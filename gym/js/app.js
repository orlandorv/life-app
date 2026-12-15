import { database } from './db.js';
import { state, bootstrap, loadExercises, loadTemplates, loadWorkouts, loadCheckins, loadProgressLedger, loadGoals } from './store.js';
import { getUnit, setUnit } from './units.js';
import { $$ } from '../../life/dom.js';
import { initLibrary, renderLibrary, releaseMediaUrls } from './library.js';
import { initTemplates, renderTemplates } from './templates.js';
import { initPicker } from './picker.js';
import { initTimer } from './timer.js';
import { initSfx } from './sfx.js';
import { initWorkout, render as renderWorkout, startWorkout, resumeActive, saveRestDeadline } from './workout.js';
import { renderRecords } from './records.js';
import { initHistory, renderHistory } from './history.js';
import { initCheckin } from './checkin.js';
import { initSettings } from './settings.js';
import { initRewards, renderRewards } from './rewards.js';

// Keep inactive charts and the exercise catalogue off the first-render path.
const drawnTabs = new Set();
function prepareTab(tab) {
    if (drawnTabs.has(tab)) return;
    const pages = { today: () => { renderWorkout(); renderTemplates(); }, library: renderLibrary,
        history: renderHistory, prs: renderRecords, rewards: renderRewards };
    pages[tab]();
    drawnTabs.add(tab);
}

export function enterGym() {
    prepareTab(document.querySelector('#gym-section .nav-btn.active')?.dataset.tab || 'today');
}

function switchTab(tab) {
    prepareTab(tab);
    $$('#gym-section .tab-content').forEach((section) => section.classList.toggle('active', section.id === `${tab}-tab`));
    $$('#gym-section .nav-btn').forEach((button) => {
        button.classList.toggle('active', button.dataset.tab === tab);
        button.setAttribute('aria-pressed', String(button.dataset.tab === tab));
    });
    window.scrollTo(0, 0);
}

function initChrome() {
    $$('#gym-section .nav-btn').forEach((button) => {
        button.addEventListener('click', () => switchTab(button.dataset.tab));
    });

    // Gym-only: modals close generically (see life/life.js), but the library's
    // object URLs are Gym's to release once a sheet has finished closing.
    $$('.modal').forEach((modal) => {
        modal.addEventListener('transitionend', () => {
            if (!modal.classList.contains('active')) releaseMediaUrls();
        });
    });
}

/** Every weight-displaying view, refreshed after a unit toggle or a backup import. */
function renderAll() {
    renderLibrary();
    renderTemplates();
    renderWorkout();
    renderHistory();
    renderRecords();
    renderRewards();
}

/**
 * Re-reads everything from storage and redraws — for when data changed behind
 * Gym's back (a Life backup was imported), the same steps as Gym's own import.
 */
export async function reloadGym() {
    setUnit(await database.getSetting('unit', getUnit()));
    await Promise.all([loadExercises(), loadTemplates(), loadWorkouts(), loadCheckins(), loadProgressLedger(), loadGoals()]);
    await resumeActive();
    renderAll();
}

/**
 * Starts a saved plan from a link (Today's "Start Push Day"), then shows the
 * workout. A plan that has since been deleted just opens the Workout tab
 * rather than starting an empty session; a workout already in progress is
 * left alone (startWorkout says so) and shown.
 */
export async function startPlan(templateId) {
    if (state.templates.some((template) => template.id === templateId)) await startWorkout(templateId);
    switchTab('today');
}

/** Boots the Gym section once; Life keeps it mounted and only hides/shows it. */
export async function bootGym() {
    await bootstrap();

    initChrome();
    initLibrary();
    initPicker();
    initTimer(saveRestDeadline);
    initSfx();
    initRewards();
    initWorkout({
        onWorkoutFinished: () => {
            renderHistory();
            renderRecords();
            renderRewards();
        },
    });
    initTemplates({
        onStart: (templateId) => startWorkout(templateId),
        onTemplatesChanged: () => {
            renderWorkout();
            renderHistory(); // weekly volume targets are derived from templates
        },
    });
    initHistory({ onHistoryChanged: renderRecords });
    initCheckin({ onCheckinChanged: renderHistory });
    initSettings({ onDataChanged: renderAll, onUnitChanged: renderAll });

    await resumeActive();
}
