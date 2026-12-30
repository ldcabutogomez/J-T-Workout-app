import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNextCycleProfile, summarizeCycle } from '../src/engine/cycles';
import { isVerifiedCycleComplete } from '../src/engine/encouragement';
import { fromDateKey, markRollover, positionAfter, slotDate } from '../src/engine/schedule';
import { createWorkoutSession, finalizeSession, logSet } from '../src/engine/sessionEngine';
import { stopWorkoutTimer } from '../src/lib/workoutTimer';
import { getDayPrescription } from '../src/program/prescriptions';
import { DraftConflictError, StorageService } from '../src/storage/db';
import type { ProfileSchedule, WorkoutSession } from '../src/types';
import { profile } from './helpers';
import { expectedDay, expectedDayRange } from './workbookExpectations';

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}
Object.defineProperty(globalThis, 'localStorage', { value: new MemoryStorage(), configurable: true });

const open = (name: string) => new StorageService(name, name);
const schedule: ProfileSchedule = {
  anchor: '2026-10-05', days: [0, 1, 3, 4],
  moves: { W6D4: '2026-11-18' }, rollovers: ['W6D4'], autoRollover: true,
};

// Exercise real draft persistence and atomic advancement through an out-of-order
// block transition. The browser journey covers IndexedDB. This covers the fallback.
for (const unit of ['lb', 'kg'] as const) {
  test(unit + ' persists 48 workbook days across a W6 rollover, restores the cycle and starts W1D1 again', async () => {
    const id = 'cycle-' + unit;
    const initial = profile({ id, unit, equipmentIncrement: unit === 'kg' ? 2.5 : 5, barbellWeight: unit === 'kg' ? 20 : 45, schedule });
    await open(id).saveProfile(initial, null);
    const days = Array.from({ length: 48 }, (_, i) => i);
    // Monday squat and Tuesday bench come before Wednesday's missed press.
    days.splice(23, 3, 24, 25, 23);
    const remaining = new Set(Array.from({ length: 48 }, (_, i) => i));
    for (const index of days) {
      const db = open(id);
      const p = await db.getProfile(id);
      assert.ok(p);
      const week = 1 + Math.floor(index / 4);
      const day = 1 + index % 4;
      const label = unit + ' W' + week + 'D' + day;
      const at = fromDateKey(slotDate(schedule, week, day)).getTime();
      const draft = markRollover(p.schedule, createWorkoutSession(p, getDayPrescription(week, day, p), at));
      await db.saveActiveSession(draft, null, p);
      let logged = draft;
      for (const [i, exercise] of draft.exercises.entries()) {
        for (const [j, set] of exercise.sets.entries()) {
          const load = logged.exercises[i].sets[j].load ?? (unit === 'kg' ? 52.5 : 115);
          logged = logSet(logged, exercise.slotId, set.setId, set.prescribedReps, load, 2, logged.updatedTime + 60_000);
        }
      }
      await db.saveActiveSession(logged, draft);
      const reopened = open(id);
      const saved = await reopened.getActiveSession(id);
      assert.ok(saved);
      const finish = saved.updatedTime + 30_000;
      const completed = finalizeSession(stopWorkoutTimer(saved, finish), finish);
      assert.equal(completed.status, 'completed', label);
      const history = await reopened.getSessionHistory(id);
      assert.equal(isVerifiedCycleComplete(completed, history), index === 47, label);
      const result = await reopened.completeAndAdvance(completed, p, positionAfter(history, completed), saved);
      assert.equal(result.advanced, true, label);
      assert.equal(await reopened.getActiveSession(id), null, label);
      remaining.delete(index);
      const next = remaining.size ? Math.min(...remaining) : 47;
      assert.deepEqual([result.profile.currentWeek, result.profile.currentDay, result.profile.cycleCompleted],
        [1 + Math.floor(next / 4), 1 + next % 4, !remaining.size], label);
    }

    const backup = await open(id).exportBackup(false);
    const restored = open('restored-' + id);
    const imported = await restored.importBackup(backup);
    assert.equal(imported.success, true, imported.message);
    const rows = await restored.getSessionHistory(id);
    assert.deepEqual(rows, await open(id).getSessionHistory(id));
    assert.deepEqual(summarizeCycle(rows, 'c1'), { finished: 48, skipped: 0, partial: 0 });
    assert.deepEqual(rows.filter(row => row.rollover).map(row => [row.week, row.day]), [[6, 4]]);
    for (const { week, day, exercises, prescriptionSnapshot } of rows) {
      const ref = prescriptionSnapshot.sourceRefs.find(source => source.sheet === (unit === 'kg' ? 'J&T2.0 KGS' : 'J&T2.0'));
      assert.deepEqual(ref?.ranges, [expectedDayRange(week, day)]);
      assert.deepEqual(exercises.map(ex => [ex.slotId, ex.sets.length]), expectedDay(week, day).map(ex => [ex.slotId, ex.setCount]));
      assert.ok(exercises.every(ex => ex.sets.every(set => set.completed && set.unit === unit)));
    }

    const finished = await restored.getProfile(id);
    assert.ok(finished?.cycleCompleted);
    const next = buildNextCycleProfile(finished, rows, {
      trainingMaxes: finished.trainingMaxes, trainingDays: schedule.days, keepSwaps: true,
      startDate: '2026-12-28', now: Date.parse('2026-12-28T13:00Z'),
    });
    await restored.startNewCycle(next, 'c1', finished);
    const restarted = open('restored-' + id);
    await assert.rejects(restarted.startNewCycle(next, 'c1', finished), DraftConflictError);
    const current = await restarted.getProfile(id);
    assert.ok(current);
    assert.equal(current.block2ConfirmedTMs, undefined);
    const first: WorkoutSession = createWorkoutSession(current, getDayPrescription(1, 1, current), Date.parse('2026-12-28T14:00Z'));
    await restarted.saveActiveSession(first, null, current);
    assert.equal((await restarted.getActiveSession(id))?.cycleId, 'c2');
    assert.deepEqual(await restarted.getSessionHistory(id), rows);
  });
}
