import test from 'node:test';
import assert from 'node:assert/strict';
import { dayChoices, dailyHabits, dayMetrics, priorityPlan, pinChoice, taskReason, tasksForPlanDay } from '../life/day-plan.js';

const day = '2026-12-15';
const task = (id, date = day, time = null) => ({ id, title: id, date, time, done: false });
const habit = (id, extra = {}) => ({ id, name: id, startDay: day, days: [0,1,2,3,4,5,6], ...extra });
const done = new Map();
const completed = new Set();
const tasks = [task('later'), task('timed', day, '15:00'), task('overdue', '2026-12-13'), task('extra')];
const plan = priorityPlan(day, null, tasks, completed);
const routine = habit('stretch', { steps: [{ id: 's', text: 'Stretch' }], timeOfDay: 'afternoon' });
const context = { day, minute: 14 * 60 + 35, tasks, plan, completed, done, habits: [routine], active: null, template: { id: 'p', name: 'Pull' } };

test('a week preview projects repeating work without changing its stored due date', () => {
    const item = { ...task('Call', '2026-12-14'), repeat: { unit: 'day', every: 2, anchor: '2026-12-14' } };
    assert.deepEqual(tasksForPlanDay([item], day, day, []), []);
    assert.deepEqual(tasksForPlanDay([item], '2026-12-16', day, []), [{ ...item, date: '2026-12-16' }]);
    assert.deepEqual(tasksForPlanDay([item], '2026-12-17', day, []), []);
    assert.equal(item.date, '2026-12-14');
});

test('daily slots use due date, then time, and preserve completed and rolled priorities', () => {
    assert.deepEqual(plan.taskIds, ['overdue', 'timed', 'extra']);
    const finished = new Set(['overdue']);
    const after = priorityPlan(day, plan, [tasks[0], tasks[1], task('overdue', '2026-12-20'), tasks[3]], finished);
    assert.deepEqual(after.taskIds, plan.taskIds);
    assert.equal(dayMetrics(after, finished, [], done, null)[0].done, 1);
});

test('a new local day starts with a new selection and pin', () => {
    const pinned = pinChoice(plan, { kind: 'task', id: 'later' }, 'extra');
    assert.deepEqual(pinned.taskIds, ['overdue', 'timed', 'later']);
    assert.equal(priorityPlan('2026-12-16', pinned, [], completed).pin, null);
    assert.deepEqual(priorityPlan('2026-12-16', pinned, [], completed).taskIds, []);
});

test('a pin wins over an active session, which wins over a due task', () => {
    const active = { id: 'w', name: 'Upper' };
    assert.equal(dayChoices({ ...context, active }).next.kind, 'active');
    assert.equal(dayChoices({ ...context, active, plan: { ...plan, pin: { kind: 'habit', id: 'stretch' } } }).next.id, 'stretch');
    assert.equal(dayChoices({ ...context, active, plan: { ...plan, pin: { kind: 'task', id: 'deleted' } } }).next.id, 'w');
    assert.equal(dayChoices(context).next.id, 'timed');
    assert.match(dayChoices(context).next.reason, /25 min/);
});

test('the time window has an inclusive boundary and the current routine precedes all-day priorities', () => {
    assert.equal(dayChoices({ ...context, minute: 14 * 60 }).next.id, 'timed');
    assert.equal(dayChoices({ ...context, minute: 14 * 60 - 1 }).next.id, 'stretch');
    assert.equal(dayChoices({ ...context, minute: 8 * 60 }).next.id, 'overdue');
    assert.equal(taskReason(tasks[1], day, 900), 'Due now');
});

test('an eligible template is optional and an unplanned day has no synthetic action', () => {
    const empty = { ...context, habits: [], tasks: [], plan: priorityPlan(day, null, [], completed) };
    assert.equal(dayChoices(empty).next.kind, 'workout');
    assert.equal(dayChoices({ ...empty, template: null }).next, null);
    const optional = { ...context.template, inWeeklyPlan: false };
    assert.equal(dayChoices({ ...empty, template: optional }).next.reason, 'Your saved workout');
});

test('weekly targets leave fulfilled habits out unless actually ticked today', () => {
    const weekly = habit('walk', { startDay: '2026-12-01', weeklyTarget: 1 });
    const logs = new Map([['walk', new Set(['2026-12-14'])]]);
    assert.deepEqual(dailyHabits([weekly], logs, day), []);
    logs.get('walk').add(day);
    const due = dailyHabits([weekly], logs, day);
    const metrics = dayMetrics(plan, completed, due, logs, { sessions: 2, target: 3 });
    assert.deepEqual(metrics.map(m => [m.done,m.total]), [[0,3],[1,1],[2,3]]);
});

test('an occupied priority list changes only through an explicit replacement', () => {
    const choice = { kind: 'task', id: 'later' };
    assert.deepEqual(pinChoice(plan, choice), plan);
    const updated = pinChoice(plan, choice, 'timed');
    assert.deepEqual(updated.taskIds, ['overdue','later','extra']);
    assert.equal(dayChoices({ ...context, plan: updated }).next.id, 'later');
});
