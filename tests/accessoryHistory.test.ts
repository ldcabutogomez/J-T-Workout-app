import assert from 'node:assert/strict';
import test from 'node:test';
import { computeHighlights, computeTotalVolume, deriveHighlights } from '../src/engine/achievements';
import { findAllComparableResults, priorContext } from '../src/engine/encouragement';
import { historyKey, historyLabel } from '../src/engine/extras';
import { snapshotFromHistory } from '../src/engine/leaderboard';
import { liveMusclesForWorkout, musclesForWorkout } from '../src/engine/muscles';
import { configureAccessory, createWorkoutSession, finalizeSession, logSet, undoSet } from '../src/engine/sessionEngine';
import { sessionCredit } from '../src/engine/sessionValidity';
import { analyticsSummary, e1rmSeries, trendableExercises } from '../src/engine/trends';
import { getDayPrescription } from '../src/program/prescriptions';
import { EQUIPMENT, LOWER_IDS, type AccessoryEquipment, type LowerId } from '../src/program/lowerAccessories';
import type { WorkoutSession } from '../src/types';
import { profile } from './helpers';

const person = profile();
const now = new Date(2026, 8, 10, 12).getTime();
const testDay = getDayPrescription(12, 1, person);

function workout(exerciseId: LowerId, notation: AccessoryEquipment, at: number, load: number, complete = true) {
  let session = createWorkoutSession(person, testDay, at);
  session = configureAccessory(session, { exerciseId, notation, reps: 8, sets: 2, day: 1, load, unit: 'lb' }, [], at);
  const [main, extra] = [session.exercises[0], session.exercises.at(-1)!];
  if (complete) session = logSet(session, main.slotId, main.sets[0].setId, 1, 100, 2, at + 1);
  session = logSet(session, extra.slotId, extra.sets[0].setId, 8, load, 2, at + 2);
  // Leaving an optional set empty does not block completion.
  return finalizeSession(session, at + 3);
}

for (const id of LOWER_IDS) {
  test(`${id} keeps records, estimates, volume and partner results separate by loading convention`, () => {
    const [first, second] = EQUIPMENT[id];
    const old = workout(id, first, now - 400, 20);
    const different = workout(id, second, now - 300, 100);
    const legacy = workout(id, first, now - 200, 150);
    delete legacy.exercises.at(-1)!.loadNotation;
    const current = workout(id, first, now - 100, 25);
    const history = [legacy, different, old];
    const extra = (s: WorkoutSession) => s.exercises.at(-1)!;
    const key = historyKey(extra(current));
    const result = (s: WorkoutSession, past: WorkoutSession[]) =>
      findAllComparableResults(s, past).find((r) => r.exerciseId === id)!;

    assert.equal(result(different, [old]).kind, 'benchmark');
    assert.equal(result(legacy, [old]).kind, 'benchmark');
    assert.match(historyLabel(extra(legacy)), /notation not recorded/);
    assert.equal(result(current, history).kind, 'all_time_pr');
    assert.equal(result(current, history).deltaVsBest, 5);
    assert.equal(result(current, [{ ...old, profileId: 'another' }]).kind, 'benchmark');
    assert.deepEqual(priorContext(key, 8, history, 'lb'), { last: 20, best: 20 });
    assert.equal(sessionCredit(current), 1);
    assert.equal(computeTotalVolume(current), 100 + 8 * 25);
    const all = [current, ...history];
    const options = trendableExercises(all, 'lb').filter((o) => o.id.startsWith(id + ':'));
    assert.equal(options.length, 3);
    assert.equal(options.find((o) => o.id === key)?.points, 2);
    assert.deepEqual(e1rmSeries(all, key, 'lb').map((point) => point.value), [25.3, 31.7]);
    const stats = analyticsSummary(all, 'lb', 'all', now).current;
    assert.equal(stats.workouts, 4);
    assert.equal(stats.volume, 4 * 100 + 8 * (20 + 100 + 150 + 25));
    assert.equal(stats.prs, 1);
    const partner = snapshotFromHistory(person, all, now);
    assert.equal(partner.volumeLb, stats.volume);
    assert.equal(partner.prCount, 1);
    assert.equal(partner.sessionsCompleted, 4);
    assert.ok(!JSON.stringify(partner).includes(key));
    const summary = computeHighlights(current, history);
    assert.deepEqual(summary.accessories, [{ exerciseId: id, label: historyLabel(extra(current)), sets: ['8 × 25 lb'] }]);
    assert.equal(summary.setsCompleted, 2);
    assert.ok(!('accessories' in partner));
    assert.ok(musclesForWorkout(current)?.glutes);
  });
}

test('optional work alone records volume, equipment and muscle activity but no required-set credit', () => {
  const saved = workout('bulgarian-split-squat', 'per_dumbbell', now - 100, 25, false);
  const extra = saved.exercises.at(-1)!;
  assert.match(historyLabel(extra), /per dumbbell.*per leg/);
  assert.equal(saved.status, 'partial');
  assert.equal(sessionCredit(saved), 0);
  assert.equal(deriveHighlights([saved]).get(saved.sessionId)?.totalVolume, 200);
  const snapshot = snapshotFromHistory(person, [saved], now);
  assert.deepEqual(snapshot.weekly, {});
  assert.equal(snapshot.sessionsCompleted, 0);
  assert.equal(snapshot.volumeLb, 200);
  assert.equal(musclesForWorkout(saved)?.quads, 100);
  assert.equal(musclesForWorkout(saved)?.hip_abductors, 50);
  const undone = finalizeSession(undoSet(saved, extra.slotId, extra.sets[0].setId, now), now);
  assert.equal(computeTotalVolume(undone), 0);
  assert.equal(deriveHighlights([undone]).size, 0);
  assert.deepEqual(liveMusclesForWorkout(undone), {});
});

test('bodyweight work counts once without inventing external resistance', () => {
  const saved = workout('hip-thrust', 'added_bodyweight', now - 100, 0, false);
  const summary = computeHighlights(saved, []);
  assert.equal(summary.totalVolume, 0);
  assert.equal(summary.setsCompleted, 1);
  assert.ok(summary.accessories?.[0].label.includes('bodyweight'));
  assert.equal(sessionCredit(saved), 0);
  assert.equal(musclesForWorkout(saved)?.glutes, 100);
});

test('converted accessory records retain original units and require a successful rep', () => {
  const previous = workout('romanian-deadlift', 'barbell_total', now - 300, 40, false);
  previous.settingsSnapshot.unit = 'kg';
  for (const exercise of previous.exercises) for (const set of exercise.sets) set.unit = 'kg';
  const original = structuredClone(previous);
  const lower = workout('romanian-deadlift', 'barbell_total', now - 200, 80, false);
  const higher = workout('romanian-deadlift', 'barbell_total', now - 100, 90, false);
  assert.equal(findAllComparableResults(lower, [previous]).length, 0);
  const result = findAllComparableResults(higher, [previous])[0];
  assert.equal(result.kind, 'all_time_pr');
  assert.ok(Math.abs(result.deltaVsBest! - (90 - 40 / 0.45359237)) < 0.001);
  assert.deepEqual(previous, original);
  const miss = structuredClone(higher);
  miss.exercises.at(-1)!.sets[0].actualReps = 0;
  assert.deepEqual(findAllComparableResults(miss, []), []);
});
