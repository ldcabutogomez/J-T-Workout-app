import assert from 'node:assert/strict';
import test from 'node:test';
import { completeSession, profile } from './helpers';
import { addExtraExercise, createWorkoutSession, logSet, removeExtraExercise, undoSet } from '../src/engine/sessionEngine';
import { workoutFlow } from '../src/engine/workoutFlow';
import { pairExercises, validSupersets } from '../src/engine/supersets';
import { getDayPrescription } from '../src/program/prescriptions';
import { cleanWallpaper, cleanDashboardOrder, DEFAULT_CARDS, moveCard } from '../src/lib/personalization';
import { cornerLifts, readCorner } from '../src/engine/corner';
import { sanitizeProfile } from '../src/storage/schema';
import { createCustomWorkoutSession } from '../src/engine/customWorkouts';

const lifter = profile();
const fresh = () => createWorkoutSession(lifter, getDayPrescription(1, 1, lifter), 5000);
test('pair rotation changes neither prescriptions nor order and falls back after unequal lengths', () => {
  const session = fresh();
  const [a, b] = session.exercises;
  const paired = pairExercises(session, a.slotId, b.slotId);
  assert.deepEqual(paired.exercises, session.exercises);
  assert.throws(() => pairExercises(paired, session.exercises[2].slotId, a.slotId));
  assert.throws(() => pairExercises(paired, a.slotId, a.slotId));
  let current = paired;
  const visits: string[] = [];
  for (let i = 0; i < a.sets.length + b.sets.length; i++) {
    const { current: step, following } = workoutFlow(current);
    assert.ok(step);
    visits.push(step.exercise.slotId);
    current = logSet(current, step.exercise.slotId, step.set.setId, step.set.prescribedReps, step.set.load ?? 50, 1, 6000 + i);
    assert.equal(workoutFlow(current).current?.set.setId, following?.set.setId);
  }
  assert.deepEqual(visits.slice(0, 4), [a.slotId, b.slotId, a.slotId, b.slotId]);
  assert.deepEqual(current.prescriptionSnapshot, session.prescriptionSnapshot);
  assert.deepEqual(current.exercises.map(e => e.slotId), session.exercises.map(e => e.slotId));
  assert.equal(pairExercises(current, a.slotId).supersets, undefined);
  const undone = undoSet(current, b.slotId, b.sets[0].setId);
  assert.equal(workoutFlow(undone).current?.set.setId, b.sets[0].setId);
});

test('pair removal clears cursor, cross-slot references and malformed backups are rejected', () => {
  const draft = addExtraExercise(fresh(), 'Hip Thrust', [], 5100);
  const [a, b] = draft.exercises;
  const extra = draft.exercises.at(-1)!;
  const pair = pairExercises(draft, a.slotId, extra.slotId);
  const rotated = logSet(pair, a.slotId, a.sets[0].setId, 10, 100, 1);
  assert.equal(rotated.supersetNext, extra.slotId);
  const removed = removeExtraExercise(rotated, extra.slotId);
  assert.equal(removed.supersets, undefined);
  assert.equal(removed.supersetNext, undefined);
  assert.equal(validSupersets([[a.slotId, b.slotId]], extra.slotId, pair.exercises), false);
  assert.equal(validSupersets([[a.slotId, 'missing']], undefined, pair.exercises), false);
  assert.equal(validSupersets([[a.slotId, b.slotId], [a.slotId, extra.slotId]], undefined, pair.exercises), false);
});

test('supersets keep uninterrupted drop stages and stop on a back-off decision', () => {
  const custom = createCustomWorkoutSession(lifter, {
    id: 'arms', createdAt: 1000, updatedAt: 1000, name: 'Arms',
    exercises: [
      { id: 'a', exerciseId: 'curl', name: 'Curl', sets: [{ id: 'd', mode: 'drop', reps: 8, stages: 2 }] },
      { id: 'b', exerciseId: 'dip', name: 'Dip', sets: [{ id: 't', mode: 'failure', reps: 0 }] },
    ],
  }, 5000);
  const [a, b] = custom.exercises;
  const pair = pairExercises(custom, a.slotId, b.slotId);
  assert.equal(workoutFlow(pair).following?.exercise.slotId, a.slotId);
  const once = logSet(pair, a.slotId, a.sets[0].setId, 8, 25, 1);
  assert.equal(once.supersetNext, a.slotId);
  assert.equal(logSet(once, a.slotId, a.sets[1].setId, 8, 20, 1).supersetNext, b.slotId);
  const seven = createWorkoutSession(lifter, getDayPrescription(7, 1, lifter), 5000);
  const [rm, partner] = seven.exercises;
  const missed = logSet(pairExercises(seven, rm.slotId, partner.slotId), rm.slotId, rm.sets[0].setId, 1, 100, 1);
  assert.ok(workoutFlow(missed).current?.decision);
});

test('personalization keeps all dashboard cards and accepts only packaged wallpapers', () => {
  const moved = moveCard(DEFAULT_CARDS, 0, 1);
  assert.equal(moved[0], 'outlook');
  assert.equal(cleanDashboardOrder(moved)?.[1], 'plan');
  assert.equal(cleanDashboardOrder([...moved.slice(1), moved[1]]), undefined);
  assert.equal(cleanWallpaper('https://external.invalid/'), undefined);
  assert.equal(cleanWallpaper('constructor'), undefined);
  assert.equal(sanitizeProfile({ ...lifter, wallpaper: 'pacific', dashboardOrder: moved }).wallpaper, 'pacific');
  assert.equal(lifter.wallpaper, undefined);
});

const source = {
  environment: 'SYNTHETIC DEMO', weekly: { day: '2026-12-28' }, units: { sleep: 'h', hrv: 'ms', rhr: 'bpm', distance: 'mi' },
  records: [
    { kind: 'daily', rhr: 44, notes: 'excluded' }, { kind: 'sleep', sleep: 7.5, score: 86 },
    { kind: 'hrv', hrv: 55 }, { kind: 'hrv', hrv: 43, day: '2026-12-25' },
    { kind: 'hrv', hrv: 56, day: '2026-12-24', hrv_status: 'INVALID' },
    { kind: 'session', subtype: 'trail_running', distance: 4.5, load: 90 },
    { kind: 'session', subtype: 'cycling', distance: 20, load: 38 },
    { kind: 'session', subtype: 'running', distance: 23, day: '2026-12-21' },
    { kind: 'session', subtype: 'running', distance: 5, source: 'manual' },
    { kind: 'plan', sport: 'Strength', minutes: 60, time: '19:00', source: 'manual', notes: 'excluded' },
    { kind: 'plan', sport: 'Other', minutes: 40, time: '12:00', skipped: true },
  ].map((row, i) => ({ day: '2026-12-28', id: String(i), source: 'garmin', ...row })),
};
test('Corner summary preserves Garmin observations, filtering cadence, duplicates, old rows, units and private notes', () => {
  const summary = readCorner({ ...source, records: [...source.records, source.records[5]] });
  assert.equal(summary.miles, 4.5);
  assert.equal(summary.workload, 128);
  assert.equal(summary.resting?.value, 44);
  assert.equal(summary.sleep?.score, 86);
  assert.deepEqual(summary.hrv.map(row => row.value), [43, 55]);
  assert.equal(summary.plans.length, 1);
  assert.ok(!JSON.stringify(summary).includes('excluded'));
  assert.throws(() => readCorner({ ...source, units: { ...source.units, distance: 'km' } }));
  assert.throws(() => readCorner({ ...source, records: [] }));
  assert.throws(() => readCorner({ ...source, weekly: { day: 'not-a-date' } }));
});
test('Corner-compatible manual export excludes other owners, notes, drafts and unlogged work', () => {
  const session = { ...completeSession(), note: 'private' };
  session.exercises[0].userNote = 'private';
  const out = cornerLifts(lifter, [session, { ...session, profileId: 'other' }, fresh(), { ...session, isDemo: true }]);
  assert.equal(out.sessions.length, 1);
  assert.ok(!JSON.stringify(out).includes('private'));
  assert.deepEqual(out.profiles, [{ id: lifter.id }]);
  assert.ok(out.sessions[0].exercises[0].sets.length > 0);
});
