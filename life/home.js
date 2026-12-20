import { $, el, openModal, closeModal, onModalClosed, toast } from './dom.js';
import { icon } from './icons.js';
import { openTaskModal } from '../tasks/tasks.js';
import { openHabitModal } from '../habits/habits.js';
import { lifeDb } from './db.js';
import { localDayId, addDays, dayLabel } from './dates.js';
import { dailyHabits, dayChoices, dayMetrics, tasksForPlanDay, pinChoice, priorityPlan } from './day-plan.js';
import { weeklyLogReminder } from '../body/stats.js';
import { state as tasks, loadTasks, completeTask, setDone as setTaskDone } from '../tasks/store.js';
import { state as habits, loadHabits, loadLogs, loadTicks, doneDays, setDone as setHabitDone } from '../habits/store.js';
import { isRoutine } from '../habits/routine.js';
import { openRoutine } from '../habits/routine-sheet.js';
import { currentWorkout } from '../gym/js/workout.js';
import { state as gym } from '../gym/js/store.js';
import { nextPlan } from '../gym/js/next-plan.js';
import { weekIdOf, targetForWeek } from '../gym/js/progress.js';
import { sound } from './sound.js';
import { renderProgress } from './progress-page.js';

export const PAGES = { today: 'Today', plan: 'Plan', progress: 'Progress', library: 'Library' };
const library = [
    ['Planning', [['tasks', 'Tasks', 'calendar'], ['habits', 'Habits', 'habits'], ['inbox', 'Inbox', 'inbox'], ['journal', 'Journal', 'journal']]],
    ['Training & health', [['gym', 'Gym', 'gym'], ['nutrition', 'Nutrition', 'nutrition'], ['body', 'Body', 'body']]],
    ['Collections', [['videos', 'Watch & Read', 'book'], ['wishlist', 'Wishlist', 'wishlist']]],
];

const btn = (label, fn, cls = 'dash-text') => el('button', { class: cls, type: 'button', text: label, onclick: fn });
const link = (label, href, cls) => el('a', { class: cls, href, text: label });
const heading = text => el('h2', { class: 'dash-subhead', text });
const same = (a, b) => a && b && a.id === b.id && a.kind === b.kind;
const workoutRoute = c => c?.kind === 'workout' ? '#/gym/workout:' + c.id : c ? '#/gym/workout' : '#/gym/quick';
const workoutLabel = c => c ? (c.kind === 'active' ? 'Resume ' : 'Start ') + c.title : 'Start workout';
let page = null;
let period = 'Today';
let generation = 0;
let ctx;
let undo;
let saving = false;
let gymReady;
let weekReady;
let lastMinute;

export function initHome(waitForGym, waitForWeek) {
    gymReady = waitForGym;
    weekReady = waitForWeek;
    for (const id of ['task-modal', 'habit-modal']) {
        onModalClosed(id, () => {
            if (page === 'today' || page === 'plan') showPage(page);
        });
    }
    $('#library-content').append(...library.map(([group, sections]) => el('section', {}, [
        heading(group), el('div', { class: 'dash-list' }, sections.map(([id, name, glyph]) =>
            el('a', { class: 'dash-row', href: '#/' + id }, [icon(glyph), el('strong', { text: name }), icon('chevron', { size: 17 })]))),
    ])));
    const refresh = () => {
        if (page && !document.hidden && !document.querySelector('.modal.active') && !saving) showPage(page);
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('life-restored', () => { if (page) showPage(page); });
    setInterval(() => {
        const minute = Math.floor(Date.now() / 60000);
        if ((page === 'today' || page === 'plan') && minute !== lastMinute) refresh();
    }, 5000);
}

async function loadDay(now) {
    const day = localDayId(now);
    await Promise.all([gymReady(), lifeDb.init()]);
    const [logs] = await Promise.all([lifeDb.byIndex('taskLogs', 'day', day), loadTasks(now), loadHabits(), loadLogs(), loadTicks()]);
    const completed = new Set(logs.map(l => l.taskId));
    const plan = await lifeDb.updateDayPlan(day, old => priorityPlan(day, old, tasks.tasks, completed));
    const weekId = weekIdOf(now);
    const week = { weekId, target: targetForWeek(weekId),
        sessions: gym.workouts.filter(w => weekIdOf(new Date(w.startedAt)) === weekId).length };
    const trained = gym.workouts.some(w => localDayId(new Date(w.startedAt)) === day);
    const template = !trained && !(week?.target && week.sessions >= week.target) ? nextPlan(gym.templates, gym.workouts, day)?.template : null;
    const due = dailyHabits(habits.habits, habits.done, day);
    const choices = dayChoices({ day, minute: now.getHours() * 60 + now.getMinutes(), tasks: tasks.tasks, habits: due,
        done: habits.done, plan, completed, active: currentWorkout(), template });
    return { day, plan, completed, due, week, ...choices, metrics: dayMetrics(plan, completed, due, habits.done, week) };
}

export async function showPage(id, action = null) {
    const token = ++generation;
    page = id;
    Object.keys(PAGES).forEach(key => { $('#dash-' + key).hidden = id !== key; });
    if (!id || id === 'library') return;
    if (id === 'plan' && action === 'tomorrow') period = 'Tomorrow';
    const slot = $(id === 'today' ? '#life-today' : '#' + id + '-content');
    slot.setAttribute('aria-busy', 'true');
    let loadingNotice = null;
    const loadingTimer = setTimeout(() => {
        if (token !== generation) return;
        loadingNotice = el('p', { class: 'section-load-status', role: 'status', text: 'Loading…' });
        slot.before(loadingNotice);
    }, 200);
    const focus = document.activeElement;
    const focusKey = slot.contains(focus) ? focus.dataset.focus : null;
    const now = new Date();
    lastMinute = Math.floor(now.getTime() / 60000);
    try {
        if (id === 'progress') {
            await Promise.all([weekReady(), lifeDb.init()]);
            await renderProgress(() => token === generation);
        } else {
            const day = await loadDay(now);
            if (token !== generation) return;
            ctx = day;
            if (undo?.day !== day.day) undo = null;
            $('#life-date').textContent = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
            if (id === 'today') {
                paintToday();
                if (weeklyLogReminder([], now).due) {
                    const weekend = now.getDay() === 0 ? [addDays(ctx.day, -1), ctx.day] : [ctx.day];
                    const entries = await Promise.all(weekend.map(day => lifeDb.get('bodyEntries', day)));
                    if (token !== generation) return;
                    const reminder = weeklyLogReminder(entries.filter(Boolean), now);
                    if (reminder.due) slot.append(link('Weekly check-in · Log ' + reminder.missing.join(' and '), '#/body', 'dash-text'));
                }
            }
            else paintPlan();
            if (focusKey && !focus.isConnected) {
                const target = Array.from(slot.querySelectorAll('[data-focus]')).find(n => n.dataset.focus === focusKey);
                (target || slot.querySelector('.dash-primary, button, a'))?.focus({ preventScroll: true });
            }
        }
    } catch (error) {
        console.error(error);
        if (token === generation) {
            if (id === 'progress') $('#life-achievements').hidden = true;
            slot.replaceChildren(el('p', { role: 'alert', text: 'Couldn’t load this view. Please try again.' }), btn('Try again', () => showPage(id), 'btn btn-outline'));
        }
    } finally {
        clearTimeout(loadingTimer);
        loadingNotice?.remove();
        if (id === 'progress' && token === generation && slot.querySelector('.dash-history')) $('#life-achievements').hidden = false;
        if (token === generation) slot.removeAttribute('aria-busy');
    }
}

function detail(title, children) {
    $('#day-detail-title').textContent = title;
    $('#day-detail-body').replaceChildren(...children);
    if (!$('#day-detail-modal').classList.contains('active')) openModal('day-detail-modal');
}

function metricDetail(metric) {
    const names = metric.key === 'priorities' ? ctx.plan.taskIds.map(id => [tasks.tasks.find(t => t.id === id)?.title || 'Completed task', ctx.completed.has(id)])
        : metric.key === 'habits' ? ctx.due.map(h => [h.name, doneDays(h.id).has(ctx.day)])
        : gym.workouts.filter(w => localDayId(new Date(w.startedAt)) >= ctx.week?.weekId && localDayId(new Date(w.startedAt)) <= ctx.day).map(w => [w.name, true]);
    detail(metric.label, [
        el('p', { class: 'hint', text: metric.key === 'workouts' ? `${metric.done} sessions this week · Target ${metric.total}` : `${metric.done} of ${metric.total} complete today` }),
        ...names.map(([name, done]) => el('div', { class: 'dash-row' }, [icon(done ? 'check' : 'circle'), name])),
        metric.key === 'priorities' ? btn('Change priority', () => pickPriority()) : link('Open ' + (metric.key === 'habits' ? 'Habits' : 'Gym'), metric.key === 'habits' ? '#/habits' : '#/gym', 'dash-text'),
    ]);
}

async function write(work) {
    if (saving) return;
    saving = true;
    try { await work(); }
    catch (error) { console.error(error); toast('Couldn’t save that. Try again.', { type: 'error' }); }
    finally {
        try { if (page) await showPage(page); }
        finally { saving = false; }
    }
}

function rememberSuggestion(c, day) {
    lifeDb.updateDayPlan(day, saved => {
        const plan = saved ?? { day, taskIds: [], pin: null };
        return { ...plan, used: [...new Set([...(plan.used ?? []), c.title])] };
    }).catch(error => console.warn('Could not record suggestion feedback', error));
}

function act(c, suggested = false) {
    if (ctx.day !== localDayId()) { showPage(page); return; }
    if (c.kind === 'active' || c.kind === 'workout') {
        if (suggested) rememberSuggestion(c, ctx.day);
        location.hash = workoutRoute(c);
        return;
    }
    if (c.kind === 'habit' && isRoutine(c.record)) {
        if (suggested) rememberSuggestion(c, ctx.day);
        openRoutine(c.record, ctx.day, { onChange: () => showPage(page) }); return;
    }
    const day = ctx.day;
    return write(async () => {
        if (c.kind === 'task') {
            const result = await completeTask(c.record, day);
            undo = c.record.repeat ? null : { day, title: c.title, run: () => setTaskDone(result, false) };
        } else {
            await setHabitDone(c.id, day, true);
            undo = { day, title: c.title, run: () => setHabitDone(c.id, day, false) };
        }
        if (suggested) rememberSuggestion(c, day);
        sound.tick(true);
        const completion = undo;
        toast(c.title + ' completed', {
            type: 'success',
            action: completion ? { label: 'Undo', run: () => {
                if (undo !== completion || completion.day !== localDayId()) return;
                write(async () => { await completion.run(); undo = null; toast('Completion undone'); });
            } } : null,
        });
    });
}

function undoRow() {
    if (!undo) return null;
    return el('div', { class: 'dash-undo' }, [icon('check', { size: 16 }), el('span', { text: undo.title + ' completed' }),
        btn('Undo', () => write(async () => { await undo.run(); undo = null; toast('Completion undone'); }))]);
}

function savePin(choice, replaceId) {
    if (ctx.day !== localDayId()) { closeModal('day-detail-modal'); showPage(page); return; }
    return write(async () => {
        await lifeDb.updateDayPlan(ctx.day, old => {
            const plan = priorityPlan(ctx.day, old, tasks.tasks, ctx.completed);
            return choice ? pinChoice(plan, choice, replaceId) : { ...plan, pin: null };
        });
        closeModal('day-detail-modal');
        toast(choice ? 'Priority pinned' : 'Automatic suggestion restored');
    });
}

function choose(c) {
    if (c.kind === 'task' && !ctx.plan.taskIds.includes(c.id) && ctx.plan.taskIds.length === 3) {
        pickPriority(c);
    } else savePin(c);
}

function pickPriority(selected = null) {
    const needsReplacement = selected?.kind === 'task' && !ctx.plan.taskIds.includes(selected.id) && ctx.plan.taskIds.length === 3;
    const current = ctx.plan.taskIds.map(id => {
        const title = tasks.tasks.find(t => t.id === id)?.title || 'Completed task';
        const status = ctx.completed.has(id) ? 'Completed' : 'Open';
        if (needsReplacement) return btn('Replace ' + title, () => savePin(selected, id), 'dash-row');
        return el('div', { class: 'dash-row' }, [icon(ctx.completed.has(id) ? 'check' : 'circle'), el('span', {}, [
            el('strong', { text: title }), el('small', { text: status }),
        ])]);
    });
    detail('Change priority', [
        el('h3', { text: needsReplacement ? 'Replace a priority with ' + selected.title : 'Your priorities today' }),
        ...(current.length ? current : [el('p', { class: 'hint', text: 'No priorities selected yet.' })]),
        el('h3', { text: 'Choose what’s next' }),
        ...ctx.choices.map(c => btn(c.title, () => choose(c), 'dash-row')),
        ...(ctx.plan.pin ? [btn('Use automatic suggestion', () => savePin(null))] : []),
        link('Add a task', '#/tasks/add', 'dash-text'),
    ]);
}

function actionLabel(c) {
    if (c.kind === 'task') return 'Mark done';
    if (c.kind === 'habit') return isRoutine(c.record) ? 'Open checklist' : 'Mark done';
    return workoutLabel(c);
}

function openChoice(c) {
    if (c.kind === 'task') {
        const task = tasks.tasks.find(t => t.id === c.id);
        if (task) openTaskModal(task);
    } else if (isRoutine(c.record)) {
        openRoutine(c.record, ctx.day, { onChange: () => showPage(page) });
    } else openHabitModal(c.record);
}

function choiceRow(c, { complete = true, pin = false } = {}) {
    const body = btn('', () => openChoice(c), 'dash-row dash-item-body');
    body.dataset.focus = 'open-' + c.kind + c.id;
    body.setAttribute('aria-label', 'Open ' + c.title);
    body.append(el('span', {}, [
        el('strong', { text: c.title }), el('small', { text: c.reason }),
    ]), icon('chevron', { size: 16 }));
    const controls = [body];
    if (complete && !c.done && !(c.kind === 'habit' && isRoutine(c.record))) {
        const tick = btn('', () => act(c), 'dash-tick');
        tick.setAttribute('aria-label', 'Mark ' + c.title + ' done');
        tick.dataset.focus = c.kind + c.id;
        tick.append(icon('circle', { size: 24 }));
        controls.unshift(tick);
    } else controls.unshift(el('span', { class: 'dash-item-icon', 'aria-hidden': 'true' }, [icon(c.done ? 'check' : c.kind === 'habit' ? 'habits' : 'calendar')]));
    if (pin && !c.done) {
        const button = btn(same(ctx.plan.pin, c) ? 'Pinned' : 'Pin', () => choose(c));
        button.dataset.focus = 'pin-' + c.id;
        button.setAttribute('aria-label', 'Pin ' + c.title);
        controls.push(button);
    }
    return el('div', { class: 'dash-item' }, controls);
}

function paintToday() {
    const { metrics, next, choices } = ctx;
    const finished = metrics.some(m => m.key !== 'workouts' && m.done > 0) || gym.workouts.some(w => localDayId(new Date(w.startedAt)) === ctx.day);
    const remaining = choices.filter(c => !same(c, next) && (c.kind === 'habit' || (c.kind === 'task' && c.record.date === ctx.day)));
    const dayComplete = !next && finished && !remaining.length;
    let title = 'Plan your day';
    let reason = 'Choose a task to focus on today.';
    let primary = link('Add your first priority', '#/tasks/add', 'dash-primary');
    if (next) {
        title = next.title;
        reason = next.reason;
        primary = btn(actionLabel(next), () => act(next, true), 'dash-primary');
    } else if (remaining.length) {
        title = remaining[0].title;
        reason = remaining[0].reason + ' · Later today';
        primary = link('View today’s plan', '#/plan', 'dash-primary');
    } else if (dayComplete) {
        title = 'Day complete';
        reason = metrics[0].done + ' priorities · ' + metrics[1].done + ' habits complete';
        primary = link('Plan tomorrow', '#/plan/tomorrow', 'dash-primary');
    }
    primary.dataset.focus = 'primary';
    primary.append(icon('chevron', { size: 18 }));
    const hero = el('section', { class: 'dash-hero' }, [
        el('div', { class: 'dash-kicker' }, [icon(next?.kind === 'active' ? 'gym' : 'target', { size: 16 }), 'Up next']),
        el('h2', { text: title }), el('p', { text: reason }),
        el('div', { class: 'dash-hero-actions' }, [primary, choices.length ? btn('Change priority', () => pickPriority(), 'dash-change') : null]),
    ]);
    const strips = metrics.map(m => el('button', { class: 'dash-metric', type: 'button', onclick: () => metricDetail(m), dataset: { focus: m.key },
        'aria-label': `${m.label}: ${m.done} of ${m.total}, ${m.key === 'workouts' ? 'this week' : 'today'}. View details` }, [
        el('span', { class: 'dash-metric-label', text: m.label }), el('span', { class: 'dash-number' }, [String(m.done), el('small', { text: '/' + m.total })]),
        el('span', { class: 'dash-timeframe', text: m.key === 'workouts' ? 'This week' : 'Today' }),
        el('span', { class: 'dash-meter' }, [el('i', { style: `width:${m.total ? Math.min(100, m.done / m.total * 100) : 0}%` })]),
    ]));
    const shortcuts = [['nutrition', 'Log food', '#/nutrition/log'], ['habits', 'Habits', '#/habits'], ['journal', 'Journal', '#/journal/today']];
    const overdue = tasks.tasks.filter(t => !t.done && t.date < ctx.day).length;
    const slot = $('#life-today');
    slot.replaceChildren(...[
        el('div', { class: 'dash-metrics' }, strips), hero, undoRow(),
        remaining.length ? el('section', {}, [heading('Still to do'), el('div', { class: 'dash-list' }, remaining.slice(0, 3).map(c => choiceRow(c))), remaining.length > 3 ? link('View full plan', '#/plan', 'dash-text') : null]) : null,
        heading('Quick actions'), el('div', { class: 'dash-shortcuts' }, shortcuts.map(([glyph, label, href]) =>
            el('a', { href }, [icon(glyph), el('strong', { text: label })]))),
        overdue ? link(`Review overdue (${overdue})`, '#/tasks', 'dash-text') : null,
    ].filter(Boolean));
}

function paintPlan() {
    const periods = ['Today', 'Tomorrow'];
    const controls = el('div', { class: 'segmented dash-period', 'aria-label': 'Plan period', role: 'group' }, periods.map(name => {
        const b = btn(name, () => { period = name; paintPlan(); $('.dash-period .active').focus(); }, period === name ? 'active' : '');
        b.dataset.focus = 'period-' + name;
        b.setAttribute('aria-pressed', String(name === period)); return b;
    }));
    const day = period === 'Tomorrow' ? addDays(ctx.day, 1) : ctx.day;
    const today = day === ctx.day;
    const rows = tasksForPlanDay(tasks.tasks, day, ctx.day, ctx.plan.taskIds).map(t => {
        const done = (today && ctx.completed.has(t.id)) || t.done;
        const reason = t.date < ctx.day ? 'Due ' + dayLabel(t.date, ctx.day) : t.time || 'All day';
        return { kind: 'task', id: t.id, title: t.title, record: t, reason, done };
    });
    const groups = [
        ['Overdue priorities', rows.filter(c => !c.done && c.record.date < day)],
        ['All day', rows.filter(c => !c.done && c.record.date === day && !c.record.time)],
        ['Schedule', rows.filter(c => !c.done && c.record.date === day && c.record.time)],
        ['Completed', rows.filter(c => c.done)],
    ];
    const [year, month, date] = day.split('-').map(Number);
    const label = new Date(year, month - 1, date).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    const sections = groups.filter(([, items]) => items.length).map(([name, items]) =>
        el('section', {}, [heading(name), el('div', { class: 'dash-list' },
            items.map(c => choiceRow(c, { complete: today, pin: today })))])
    );
    $('#plan-content').replaceChildren(controls,
        el('h2', { class: 'dash-plan-date', text: label }),
        el('div', { class: 'dash-plan-actions' }, [
            link('Add task', '#/tasks/add:' + day, 'btn btn-primary'),
            link('All tasks', '#/tasks', 'dash-text'),
        ]),
        ...[undoRow(), ...sections].filter(Boolean),
        ...(rows.length ? [] : [el('p', { class: 'hint', text: 'No tasks scheduled. Add one to plan this day.' })]),
    );
}
