import { $, el, toast } from './dom.js';
import { lifeDb } from './db.js';
import { icon } from './icons.js';
import { weekStartId, addDays, localDayId } from './dates.js';
import { buildWeeklyReview, reviewRows } from './review.js';
import { gameCard, loadGame, currentGame, openGameSheet } from './game.js';
import { renderAchievements } from './milestones.js';
import { state as gymState } from '../gym/js/store.js';
import { getUnit } from '../gym/js/units.js';
import { computeProgress } from '../gym/js/progress.js';
import { evaluateBadges } from '../gym/js/badges.js';
import { state as food, loadDays, loadTargets } from '../nutrition/store.js';
import { state as bodyState, loadEntries } from '../body/store.js';
import { state as habitsState, loadHabits, loadLogs } from '../habits/store.js';
import { state as journalState, loadEntries as loadJournal } from '../journal/store.js';
const dayDate = (dayId) => {
    const [year, month, day] = dayId.split('-').map(Number);
    return new Date(year, month - 1, day);
};

/** Week to date: how the week went, one row per section, each opening its section. */
function reviewCard(today, weekFood, progress) {
    const review = buildWeeklyReview({
        today,
        gymWeek: progress.currentWeek,
        workouts: gymState.workouts,
        bodyEntries: bodyState.entries,
        nutritionDays: weekFood,
        targets: food.targets,
        habits: habitsState.habits,
        done: habitsState.done,
        journalEntries: journalState.entries,
        game: currentGame(),
    });
    if (!review) return el('section', { class: 'life-review life-surface' }, [
        el('h2', { class: 'life-review-title', text: 'Your week' }),
        el('p', { class: 'hint', text: 'Your workouts, habit check-offs and daily logs will appear here.' }),
    ]);

    const short = (dayId) => dayDate(dayId).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

    return el('section', { class: 'life-review life-surface', 'aria-label': 'Your week' }, [
        el('div', { class: 'life-review-head' }, [
            el('h2', { class: 'life-review-title', text: 'Your week' }),
            el('span', { class: 'life-review-range', text: `${short(review.weekStart)} – ${short(review.weekEnd)}` }),
        ]),
        ...reviewRows(review, { unit: getUnit() }).map((row) =>
            // The Life row has no section of its own: it opens the game's sheet.
            el('a', { class: 'life-review-row', href: row.tone === 'life' ? '#/' : `#/${row.tone}`, dataset: { tone: row.tone }, onclick: row.tone === 'life' ? (event) => { event.preventDefault(); openGameSheet(); } : undefined }, [
                el('span', { class: 'life-chip' }, [icon(row.icon, { size: 19 })]),
                el('span', { class: 'life-review-text' }, [
                    el('span', { class: 'life-review-label', text: row.label }),
                    el('span', { class: 'life-review-main', text: row.text }),
                    row.detail ? el('span', { class: 'life-review-detail', text: row.detail }) : null,
                ]),
                icon('chevron', { size: 16 }),
            ]),
        ),
    ]);
}

function paintAchievements(progress) {
    try {
        const game = currentGame();
        const workouts = gymState.workouts.length;
        const all = workouts ? evaluateBadges(progress) : [];
        renderAchievements({
            stats: { goodDays: game?.goodDays ?? 0, bestStreak: game?.best ?? 0, level: game?.level?.level ?? 1, workouts },
            badges: all.filter((badge) => badge.earnedAt),
            badgesTotal: all.length,
        });
    } catch (error) {
        console.error(error);
    }
}

function feedbackPanel(today, plans) {
    const field = el('textarea', { class: 'form-input', rows: 2, maxlength: 280, id: 'dashboard-feedback', value: plans.at(-1)?.feedback || '' });
    const save = el('button', { type: 'button', class: 'btn btn-outline', text: 'Save note', onclick: async () => {
        save.disabled = true;
        try {
            await lifeDb.updateDayPlan(today, saved => ({ ...(saved ?? { day: today, taskIds: [], pin: null }), feedback: field.value.trim() }));
            toast('Feedback saved');
        } catch (error) { console.error(error); toast('Couldn’t save feedback', { type: 'error' }); }
        finally { save.disabled = false; }
    } });
    const entries = plans.filter(p => p?.used?.length || (p?.feedback && p.day !== today));
    return el('details', { class: 'dash-feedback' }, [
        el('summary', { text: 'Dashboard feedback' }),
        el('h3', { text: 'Suggestions used this week' }),
        ...entries.map(p => el('p', {}, [el('strong', { text: p.day }), ' · ' + (p.used || []).join(', '), p.day !== today && p.feedback ? el('small', { text: p.feedback }) : null])),
        entries.length ? null : el('p', { class: 'hint', text: 'Actions you take from Up next appear here.' }),
        el('label', { for: field.id, text: 'What was hard to find today?' }), field, save,
    ]);
}

export async function renderProgress(isCurrent) {
    const today = localDayId();
    const days = Array.from({ length: 7 }, (_, i) => addDays(weekStartId(today), i));
    const lastSeven = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
    const weekToDate = days.filter(day => day <= today);
    const [weekFood, plans, weekPlans, taskLogs] = await Promise.all([loadDays(days), Promise.all(lastSeven.map(day => lifeDb.get('dailyPlans', day))), Promise.all(weekToDate.map(day => lifeDb.get('dailyPlans', day))), Promise.all(weekToDate.map(day => lifeDb.byIndex('taskLogs', 'day', day))), loadTargets(), loadEntries(), loadHabits(), loadLogs(), loadJournal(), loadGame(today)]);
    if (!isCurrent()) return;
    const rows = currentGame().rows ?? [];
    const history = lastSeven.map(day => {
        const score = rows.find(row => row.day === day)?.xp;
        const value = score == null ? '—' : String(score);
        return el('li', { 'aria-label': day + (score == null ? ', no data' : ', ' + value + ' XP'), class: day === today ? 'current' : '' }, [
            el('span', { text: dayDate(day).toLocaleDateString(undefined, { weekday: 'narrow' }) }),
            el('strong', { text: value }),
        ]);
    });
    const progress = computeProgress();
    const weekly = reviewCard(today, weekFood, progress);
    const workouts = progress.currentWeek?.sessions ?? 0;
    const habitCount = [...habitsState.done.values()].reduce((count, logged) =>
        count + weekToDate.filter(day => logged.has(day)).length, 0);
    const priorityCount = weekPlans.reduce((count, plan, index) => {
        if (!plan) return count;
        const completed = new Set(taskLogs[index].map(log => log.taskId));
        return count + plan.taskIds.filter(id => completed.has(id)).length;
    }, 0);
    const totals = [
        ['Workouts', workouts, '#/gym'],
        ['Habits completed', habitCount, '#/habits'],
        ['Priorities completed', priorityCount, '#/plan'],
    ];
    $('#progress-content').replaceChildren(
        el('h2', { class: 'dash-subhead', text: 'This week' }),
        el('div', { class: 'progress-totals' }, totals.map(([label, value, href]) =>
            el('a', { href }, [el('strong', { text: String(value) }), el('span', { text: label })]))),
        el('p', { class: 'hint', text: 'Monday to today · Priorities count saved daily selections.' }),
        weekly,
        el('h2', { class: 'dash-subhead', text: 'Last seven days' }),
        el('p', { class: 'hint', text: 'Daily XP' }),
        el('ol', { class: 'dash-history' }, history),
        el('a', { class: 'dash-row', href: '#/gym/records' }, [icon('trophy'), 'Training records', icon('chevron')]),
        ...[gameCard()].filter(Boolean),
        feedbackPanel(today, plans),
        el('h2', { class: 'dash-subhead', text: 'Milestones' }),
    );
    paintAchievements(progress);
}
