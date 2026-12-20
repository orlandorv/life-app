import { database } from './db.js';
import { icon } from '../../life/icons.js';
import { state, loadWorkouts, findExercise } from './store.js';
import { $, el, clear, openModal, closeModal, confirmSheet, toast } from '../../life/dom.js';
import { formatWeight, formatDuration, getUnit, toDisplay, fromDisplay } from './units.js';
import { openPicker } from './picker.js';
import { computeRecords } from './records.js';
import { renderVolume } from './volume.js';
import { renderCheckin } from './checkin.js';
import { planFromWorkout } from './plan-from-workout.js';
import { openTemplateForm } from './templates.js';

let onChanged = null;

function workoutVolume(workout) {
    return workout.entries.reduce(
        (sum, entry) => sum + entry.sets.reduce((v, set) => v + set.weightKg * set.reps, 0),
        0,
    );
}

function workoutSetCount(workout) {
    return workout.entries.reduce((sum, entry) => sum + entry.sets.length, 0);
}

function dayLabel(dateStr) {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    if (dateStr === today) return 'Today';
    if (dateStr === yesterday) return 'Yesterday';
    return new Date(`${dateStr}T00:00`).toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
    });
}

function renderSummary(container) {
    const weekAgo = Date.now() - 7 * 86400000;
    const thisWeek = state.workouts.filter((w) => new Date(w.startedAt).getTime() >= weekAgo).length;
    const totalVolume = state.workouts.reduce((sum, w) => sum + workoutVolume(w), 0);

    const tile = (value, label) =>
        el('div', { class: 'summary-tile' }, [
            el('div', { class: 'summary-value', text: value }),
            el('div', { class: 'summary-label', text: label }),
        ]);

    container.append(
        el('div', { class: 'summary-row' }, [
            tile(String(state.workouts.length), 'Workouts'),
            tile(String(thisWeek), 'This week'),
            tile(formatWeight(totalVolume), 'Total volume'),
        ]),
    );
}

function workoutCard(workout) {
    const time = new Date(workout.startedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const duration = workout.finishedAt
        ? formatDuration(new Date(workout.finishedAt) - new Date(workout.startedAt))
        : '—';

    return el('button', { class: 'card', type: 'button', dataset: { id: workout.id } }, [
        el('div', { class: 'card-title', text: workout.name }),
        el('div', {
            class: 'card-meta',
            text: `${time} · ${duration} · ${workoutSetCount(workout)} sets · ${formatWeight(workoutVolume(workout))}`,
        }),
        el('div', {
            class: 'card-preview',
            text: workout.entries.map((entry) => entry.exerciseName).join(' • '),
        }),
    ]);
}

export function renderHistory() {
    const body = clear($('#history-body'));

    renderSummary(body);
    // Shown even with nothing logged — an empty week against real targets is
    // itself the useful reading.
    renderVolume(body);
    renderCheckin(body);

    if (!state.workouts.length) {
        body.append(
            el('div', { class: 'empty-state' }, [
                el('p', { text: 'No workouts finished yet.' }),
                el('p', { class: 'hint', text: 'Finish a session from Today and it shows up here.' }),
            ]),
        );
        return;
    }

    let currentDay = null;
    let dayStack = null;

    state.workouts.forEach((workout) => {
        if (workout.date !== currentDay) {
            currentDay = workout.date;
            body.append(el('div', { class: 'history-group-label', text: dayLabel(currentDay) }));
            dayStack = el('div', { class: 'stack' });
            body.append(dayStack);
        }
        dayStack.append(workoutCard(workout));
    });
}

function openDetail(workoutId) {
    const workout = state.workouts.find((w) => w.id === workoutId);
    if (!workout) return;

    $('#workout-detail-title').textContent = workout.name;
    const body = clear($('#workout-detail-body'));

    const when = new Date(workout.startedAt).toLocaleDateString(undefined, {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
    });
    body.append(el('p', { class: 'hint', text: when }));

    workout.entries.forEach((entry) => {
        const block = el('div', { class: 'history-exercise' }, [
            el('div', { class: 'history-exercise-name' }, [
                entry.muscleGroup ? el('span', { class: 'muscle-dot', dataset: { muscle: entry.muscleGroup } }) : null,
                entry.exerciseName,
            ]),
        ]);

        if (entry.sets.length) {
            block.append(
                el(
                    'div',
                    { class: 'history-sets' },
                    entry.sets.map((set) => el('span', { class: 'history-set', text: `${formatWeight(set.weightKg)} × ${set.reps}` })),
                ),
            );
        }

        if (entry.note?.trim()) {
            block.append(el('div', { class: 'note-banner-text' }, [icon('pin', { size: 14, className: 'note-banner-pin' }), entry.note.trim()]));
        }

        body.append(block);
    });

    const actions = clear($('#workout-detail-actions'));
    // A workout you liked, kept as a plan to repeat. Not offered when there's
    // nothing in it to make one from (a note-only session).
    const plan = planFromWorkout(workout, (exerciseId) => Boolean(findExercise(exerciseId)));
    if (plan) {
        actions.append(
            el('button', {
                class: 'btn btn-outline btn-block',
                type: 'button',
                text: 'Save as a plan',
                onclick: () => {
                    closeModal('workout-detail-modal');
                    openTemplateForm(null, plan);
                },
            }),
        );
    }
    actions.append(el('button', {
        class: 'btn btn-outline btn-block', type: 'button', text: 'Edit workout',
        onclick: () => editWorkout(workout),
    }));
    actions.append(
        el('button', {
            class: 'btn btn-danger btn-block',
            type: 'button',
            text: 'Delete Workout',
            onclick: () => deleteWorkout(workout),
        }),
    );

    openModal('workout-detail-modal');
}

function editWorkout(workout) {
    const draft = structuredClone(workout);
    const body = $('#workout-detail-body');
    const actions = clear($('#workout-detail-actions'));
    const unit = getUnit();
    $('#workout-detail-title').textContent = 'Edit workout';

    const name = el('input', { class: 'form-input', value: draft.name, required: true, 'aria-label': 'Workout name' });
    const start = el('input', { class: 'form-input', type: 'datetime-local', required: true, 'aria-label': 'Start time' });
    const end = el('input', { class: 'form-input', type: 'datetime-local', 'aria-label': 'Finish time' });
    const localTime = iso => {
        if (!iso) return '';
        const value = new Date(iso);
        if (!Number.isFinite(value.getTime())) return '';
        return new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    };
    start.value = localTime(draft.startedAt);
    end.value = localTime(draft.finishedAt);
    const entries = el('div', { class: 'stack' });
    const field = (label, input) => el('label', { class: 'history-edit-field' }, [el('span', { text: label }), input]);

    function paintEntries() {
        clear(entries);
        draft.entries.forEach((entry, index) => {
            const sets = el('div', { class: 'stack' });
            const drawSets = () => {
                clear(sets);
                entry.sets.forEach((set, setIndex) => {
                    const weight = el('input', { class: 'form-input', type: 'number', min: 0, step: 'any', value: toDisplay(set.weightKg ?? 0, unit), 'aria-label': `Set ${setIndex + 1} weight in ${unit}` });
                    const reps = el('input', { class: 'form-input', type: 'number', min: 1, max: 999, step: 1, value: set.reps ?? 1, 'aria-label': `Set ${setIndex + 1} reps` });
                    const rir = el('input', { class: 'form-input', type: 'number', min: 0, max: 10, step: 1, value: set.rir ?? 0, 'aria-label': `Set ${setIndex + 1} reps in reserve` });
                    weight.addEventListener('change', () => { set.weightKg = fromDisplay(Number(weight.value), unit); });
                    reps.addEventListener('change', () => { set.reps = Number(reps.value); });
                    rir.addEventListener('change', () => { set.rir = Number(rir.value); });
                    sets.append(el('div', { class: 'history-edit-set' }, [
                        field(`Set ${setIndex + 1} · ${unit}`, weight), field('Reps', reps), field('RIR', rir),
                        el('button', { class: 'btn btn-outline', type: 'button', text: 'Remove', 'aria-label': `Remove set ${setIndex + 1} from ${entry.exerciseName}`, onclick: () => { entry.sets.splice(setIndex, 1); drawSets(); } }),
                    ]));
                });
            };
            drawSets();
            const note = el('textarea', { class: 'form-input', rows: 2, value: entry.note ?? '', 'aria-label': entry.exerciseName + ' note' });
            note.addEventListener('input', () => { entry.note = note.value; });
            entries.append(el('section', { class: 'history-edit-exercise' }, [
                el('h3', { text: entry.exerciseName }), sets,
                el('button', { class: 'btn btn-outline', type: 'button', text: 'Add set', onclick: () => {
                    entry.sets.push({ weightKg: 0, reps: 1, rir: 0, done: true });
                    drawSets();
                } }),
                field('Note', note),
                el('button', { class: 'link-btn', type: 'button', text: 'Remove exercise', onclick: () => { draft.entries.splice(index, 1); paintEntries(); } }),
            ]));
        });
    }
    paintEntries();
    clear(body).append(field('Workout name', name), field('Started', start), field('Finished', end), entries,
        el('button', { class: 'btn btn-outline', type: 'button', text: 'Add exercise', onclick: () => openPicker({
            title: 'Add exercise to workout',
            onSelect: id => {
                const exercise = findExercise(id);
                if (!exercise) return;
                draft.entries.push({ exerciseId: id, exerciseName: exercise.name, muscleGroup: exercise.muscleGroup, sets: [{ weightKg: 0, reps: 1, rir: 0, done: true }] });
                paintEntries();
                return true;
            },
        }) }));
    actions.append(
        el('button', { class: 'btn btn-outline', type: 'button', text: 'Cancel', onclick: () => openDetail(workout.id) }),
        el('button', { class: 'btn btn-primary', type: 'button', text: 'Save changes', onclick: async event => {
            const save = event.currentTarget;
            if (!name.value.trim() || !start.value || !start.checkValidity() || (end.value && (!end.checkValidity() || new Date(end.value) < new Date(start.value)))) {
                toast('Check the workout name and times'); return;
            }
            const inputs = [...body.querySelectorAll('input[type=number]')];
            if (inputs.some(input => !input.value || !input.checkValidity())) { toast('Check the set values'); return; }
            save.disabled = true;
            try {
                draft.name = name.value.trim();
                if (start.value !== localTime(workout.startedAt)) draft.startedAt = new Date(start.value).toISOString();
                if (end.value !== localTime(workout.finishedAt)) draft.finishedAt = end.value ? new Date(end.value).toISOString() : null;
                draft.date = start.value.slice(0, 10);
                await database.saveWorkout(draft);
                await loadWorkouts();
                renderHistory();
                onChanged?.();
                toast('Workout updated');
                openDetail(workout.id);
            } catch (error) {
                console.error(error);
                toast('Couldn’t save the workout', { type: 'error' });
            } finally { save.disabled = false; }
        } }),
    );
}

async function deleteWorkout(workout) {
    // Only warn about losing a record if this workout is actually the
    // current holder for one of its exercises — otherwise the warning is
    // just false alarm on every delete.
    const records = computeRecords();
    const affectsRecord = workout.entries.some((entry) => records.get(entry.exerciseId)?.workoutId === workout.id);

    const message = affectsRecord
        ? `Delete “${workout.name}” from ${dayLabel(workout.date)}? This also removes a personal record set here.`
        : `Delete “${workout.name}” from ${dayLabel(workout.date)}?`;

    const ok = await confirmSheet({
        title: 'Delete workout',
        message,
        confirmLabel: 'Delete',
        danger: true,
    });
    if (!ok) return;

    await database.deleteWorkout(workout.id);
    await loadWorkouts();
    closeModal('workout-detail-modal');
    renderHistory();
    onChanged?.();
    toast('Workout deleted');
}

export function initHistory({ onHistoryChanged } = {}) {
    onChanged = onHistoryChanged;
    $('#history-body').addEventListener('click', (event) => {
        const card = event.target.closest('.card[data-id]');
        if (card) openDetail(card.dataset.id);
    });
}
