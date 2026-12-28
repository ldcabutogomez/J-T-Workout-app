import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkoutEstimate } from '../src/components/WorkoutEstimate';
import { estimateWorkout, historicalSetPace } from '../src/engine/workoutEstimate';
import { createWorkoutSession, logSet, undoSet } from '../src/engine/sessionEngine';
import { toggleWorkoutTimer } from '../src/lib/workoutTimer';
import { getDayPrescription } from '../src/program/prescriptions';
import type { WorkoutSession } from '../src/types';
import { completeSession, profile } from './helpers';

const minute = 60_000;
const start = Date.UTC(2026, 11, 28, 13);
const lifter = profile();
const session = createWorkoutSession(lifter, getDayPrescription(4, 1, lifter), start);
const count = (s: WorkoutSession) => s.exercises.flatMap(row => row.sets).length;

function prior(weeksAgo: number, minutesPerSet: number, overrides: Partial<WorkoutSession> = {}): WorkoutSession {
  const time = start - weeksAgo * 7 * 24 * 60 * minute;
  const workout = completeSession(lifter, 1, 1, time);
  const active = minutesPerSet * minute * count(workout);
  return {
    ...workout, completedTime: time + active + 5 * minute,
    timer: { accumulatedMs: active, runningSince: null },
    ...overrides,
  };
}

const render = (s: WorkoutSession, history: WorkoutSession[], now = start) =>
  renderToStaticMarkup(createElement(WorkoutEstimate, { session: s, history, now }));

test('pace uses only recent, unique, finished workouts on this program day for the current lifter', () => {
  const one = prior(1, 1);
  const ignored = [
    prior(2, 2, { profileId: 'partner' }), prior(3, 2, { isDemo: true }),
    prior(4, 2, { isPartial: true }), prior(5, 2, { status: 'active' }),
    prior(6, 2, { day: 3 }), prior(7, 2, { workoutKind: 'custom' }),
    prior(8, 2, { isSkipped: true }), prior(9, 2, { sessionId: session.sessionId }),
    prior(-1, 2), prior(10, 0), prior(11, 20), one, one,
  ];
  assert.equal(historicalSetPace(session, ignored), null);
  assert.match(render(session, ignored), /Learning your pace/);
  assert.doesNotMatch(render(session, ignored), /<time/);
  assert.equal(historicalSetPace(session, [...ignored, prior(12, 2)]), 1.5 * minute);
  const recent = [prior(9, 1), prior(7, 1), prior(6, 1), prior(4, 2), prior(3, 8), one, prior(5, 3), prior(2, 3)];
  assert.equal(historicalSetPace(session, recent), 3 * minute);
  assert.equal(recent[0].sessionId, prior(9, 1).sessionId);
});

test('legacy records rely on set timestamps, not elapsed calendar time', () => {
  const legacy = prior(1, 4, { timer: undefined });
  const sets = legacy.exercises.flatMap(row => row.sets);
  sets[sets.length - 1].timestamp = sets[0].timestamp! + minute * count(legacy);
  assert.equal(historicalSetPace(session, [legacy, prior(2, 1)]), minute);
});

test('custom workouts match by template only, including their user-added sets', () => {
  const custom = { workoutKind: 'custom' as const, customTemplateId: 'arms' };
  const current = { ...session, ...custom, exercises: session.exercises.map(row => ({ ...row, isExtra: true as const })) };
  const records = [prior(1, 2), prior(2, 1, custom), prior(3, 2, { ...custom, customTemplateId: 'legs' })];
  assert.equal(historicalSetPace(current, records), null);
  assert.equal(historicalSetPace(current, [...records, prior(4, 1, custom)]), minute);
  assert.equal(historicalSetPace({ ...current, customTemplateId: undefined }, records), null);
  assert.equal(estimateWorkout(current, minute, start)?.state, 'timed');
});

test('logging, undoing, rest, pause and resume affect only the active forecast', () => {
  const total = count(session) * minute;
  const running = (remainingMs: number, finishAt: number | null) => ({ state: 'timed', remainingMs, finishAt });
  assert.deepEqual(estimateWorkout(session, minute, start), running(total, start + total));
  const first = session.exercises[0];
  const set = first.sets[0];
  const at = start + minute;
  const logged = logSet(session, first.slotId, set.setId, set.prescribedReps, 100, 2, at);
  assert.deepEqual(estimateWorkout(logged, minute, at + 15_000), running(total - minute - 15_000, start + total));
  const paused = toggleWorkoutTimer(logged, at + 15_000);
  assert.deepEqual(estimateWorkout(paused, minute, at + 5 * minute), running(total - minute - 15_000, null));
  const history = [prior(1, 1), prior(2, 1)];
  const pausedText = render(paused, history, at + 5 * minute);
  assert.match(pausedText, /Paused/);
  assert.doesNotMatch(pausedText, /<time/);
  const resumed = toggleWorkoutTimer(paused, at + 5 * minute);
  assert.equal(estimateWorkout(resumed, minute, at + 5 * minute)?.state, 'timed');
  assert.match(render(resumed, history, at + 5 * minute), /min left.*Finish around.*<time/);
  const undo = undoSet(logged, first.slotId, set.setId, at);
  const newForecast = estimateWorkout(undo, minute, at);
  assert.ok(newForecast?.state === 'timed' && newForecast.remainingMs > total - minute);
});

test('elapsed pace adjusts after three sets, no ETA is shown on a completed log, edit, or demo', () => {
  const current = structuredClone(session);
  const sets = current.exercises.flatMap(row => row.sets);
  for (const [i, set] of sets.slice(0, 3).entries()) {
    set.completed = true;
    set.timestamp = start + (i + 1) * 2 * minute;
  }
  const forecast = estimateWorkout(current, minute, start + 6 * minute);
  assert.ok(forecast?.state === 'timed' && forecast.remainingMs > (sets.length - 3) * minute);
  assert.equal(render({ ...session, isEditingCompleted: true }, []), '');
  assert.equal(render({ ...session, isDemo: true }, []), '');
  assert.equal(render(prior(1, 1), []), '');
  for (const set of sets) set.completed = true;
  assert.equal(render(current, []), '');
});
