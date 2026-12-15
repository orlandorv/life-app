import { isDue } from '../habits/streaks.js';
import { isRoutine } from '../habits/routine.js';
import { timeOf } from '../habits/times.js';
import { addDays } from './dates.js';
import { nextOccurrence } from '../tasks/recurrence.js';

export function tasksForPlanDay(tasks, day, today, priorities) {
    const previous = addDays(day, -1);
    return orderTasks(tasks.filter(task => {
        if (task.date === day || (day === today && priorities.includes(task.id))) return true;
        return day > today && !task.done && task.repeat && task.date < day && nextOccurrence(task, previous) === day;
    }).map(task => task.date < day && day > today ? { ...task, date: day } : task));
}

export function orderTasks(tasks) {
    return [...tasks].sort((a, b) => a.date.localeCompare(b.date)
        || (a.time || '24:00').localeCompare(b.time || '24:00')
        || a.id.localeCompare(b.id));
}

/** Keep finished priority slots until midnight. Only fill vacancies with eligible work. */
export function priorityPlan(day, saved, tasks, completed) {
    const eligible = orderTasks(tasks.filter(task => !task.done && task.date <= day));
    const current = saved?.day === day ? saved : null;
    const ids = (current?.taskIds ?? []).filter(id => completed.has(id) || tasks.some(t => t.id === id && !t.done && t.date <= day));
    for (const task of eligible) {
        if (ids.length >= 3) break;
        if (!ids.includes(task.id)) ids.push(task.id);
    }
    return { ...current, day, taskIds: ids, pin: current?.pin ?? null };
}

export function pinChoice(plan, choice, replaceId) {
    const taskIds = [...plan.taskIds];
    if (choice.kind === 'task' && !taskIds.includes(choice.id)) {
        if (taskIds.length < 3) taskIds.push(choice.id);
        else {
            const slot = taskIds.indexOf(replaceId);
            if (slot < 0) return plan;
            taskIds[slot] = choice.id;
        }
    }
    return { ...plan, taskIds, pin: { kind: choice.kind, id: choice.id } };
}

export function dailyHabits(habits, done, day) {
    return habits.filter(habit => isDue(habit, done.get(habit.id) ?? new Set(), day));
}

export function dayMetrics(plan, completed, habits, done, week) {
    return [
        { key: 'priorities', label: 'Priorities', done: plan.taskIds.filter(id => completed.has(id)).length, total: plan.taskIds.length },
        { key: 'habits', label: 'Habits', done: habits.filter(h => done.get(h.id)?.has(plan.day)).length, total: habits.length },
        { key: 'workouts', label: 'Workouts', done: week?.sessions ?? 0, total: week?.target ?? 0 },
    ];
}

export function taskReason(task, day, minute) {
    if (task.date < day) return 'Overdue · ' + task.date;
    if (!task.time) return 'Due today';
    const [h, m] = task.time.split(':').map(Number);
    const left = h * 60 + m - minute;
    if (left === 0) return 'Due now';
    if (left > 0 && left <= 60) return `Due in ${left} min · ${task.time}`;
    return 'Due today at ' + task.time;
}

/** Each suggestion points at its owning section's existing record. */
export function dayChoices({ day, minute, tasks, habits, done, plan, completed, active, template }) {
    const open = orderTasks(tasks.filter(t => !t.done && t.date <= day && !completed.has(t.id)));
    const taskChoices = open.map(t => ({ kind: 'task', id: t.id, title: t.title, reason: taskReason(t, day, minute), record: t }));
    const habitChoices = habits.filter(h => !done.get(h.id)?.has(day)).map(h => {
        const routine = isRoutine(h);
        const part = timeOf(h);
        const time = part === 'night' ? 'evening' : part;
        return { kind: 'habit', id: h.id, title: h.name, record: h,
            reason: part === 'anytime' ? (routine ? 'Today’s routine' : 'Today’s habit') : `Your ${time} ${routine ? 'routine' : 'habit'}` };
    });
    const workout = active ? { kind: 'active', id: active.id, title: active.name, reason: 'Workout in progress' }
        : template ? { kind: 'workout', id: template.id, title: template.name, reason: template.inWeeklyPlan === false ? 'Your saved workout' : 'Next in your weekly plan' } : null;
    const choices = [...taskChoices, ...habitChoices, ...(workout ? [workout] : [])];
    const pinned = choices.find(c => c.kind === plan.pin?.kind && c.id === plan.pin.id);
    const soon = taskChoices.find(({ record }) => {
        if (!record.time) return false;
        const [h, m] = record.time.split(':').map(Number);
        return record.date < day || h * 60 + m <= minute + 60;
    });
    const part = minute < 300 || minute >= 1020 ? 'night' : minute < 720 ? 'morning' : 'afternoon';
    const routine = habitChoices.find(c => isRoutine(c.record) && timeOf(c.record) === part);
    const priority = plan.taskIds.map(id => taskChoices.find(c => c.id === id)).find(Boolean);
    const availableHabit = habitChoices.find(c => ['anytime', part].includes(timeOf(c.record)));
    const next = pinned ?? (active ? workout : null) ?? soon ?? routine ?? priority ?? workout ?? availableHabit;
    return { choices, next: pinned ? { ...pinned, reason: 'Pinned by you · ' + pinned.reason } : next || null };
}
