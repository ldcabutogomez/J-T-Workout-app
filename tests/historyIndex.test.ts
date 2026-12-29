import assert from 'node:assert/strict';
import test from 'node:test';
import { computeHighlights, deriveHighlights } from '../src/engine/achievements';
import { workoutActivity } from '../src/engine/activity';
import { snapshotFromHistory, snapshotWithLive } from '../src/engine/leaderboard';
import { countsTowardStats, sessionCredit } from '../src/engine/sessionValidity';
import { createWorkoutSession } from '../src/engine/sessionEngine';
import { getDayPrescription } from '../src/program/prescriptions';
import type { WorkoutSession } from '../src/types';
import { completeSession, profile } from './helpers';

function check(rows: WorkoutSession[]) {
  const expected = new Map(rows.filter(countsTowardStats).map((row) => [row.sessionId, computeHighlights(row, rows)]));
  assert.deepEqual(deriveHighlights(rows), expected);
}

test('indexed records match single-workout comparisons across all 48 days, mixed units, edits and deletions', () => {
  const rows: WorkoutSession[] = [];
  for (const unit of ['lb', 'kg'] as const) {
    const p = profile({ unit, equipmentIncrement: unit === 'lb' ? 5 : 2.5 });
    for (let i = 0; i < 48; i++) {
      const row = completeSession(p, 1 + Math.floor(i / 4), 1 + i % 4, 1000 + rows.length * 100);
      row.sessionId = unit + i;
      rows.unshift(row);
    }
    check(rows);
  }
  const first = rows.at(-1)!;
  for (const set of first.exercises[0].sets) set.load = 400.125;
  rows[5].isDemo = true;
  rows[7].isSkipped = true;
  Object.assign(rows[10], { status: 'partial', isPartial: true });
  rows[14].profileId = 'another';
  check(rows);
  rows.pop();
  check(rows);
});

test('ties keep the first previous load and highest best, isolating notation and owner', () => {
  const rows = [50, 90, 140, 110, 130, 80].map((load, i) => {
    const row = completeSession(profile(), 1, 1, i === 5 ? 300 : i ? 200 : 100);
    row.sessionId = String(i);
    row.exercises = [{ ...row.exercises[0], exerciseId: 'hip-thrust', loadNotation: i === 2 ? 'machine_stack' : 'barbell_total' }];
    for (const set of row.exercises[0].sets) set.load = load;
    if (i === 4) row.profileId = 'partner';
    return row;
  });
  check(rows);
  const latest = rows.at(-1)!;
  for (const set of latest.exercises[0].sets) set.load = 120;
  check(rows);
  const result = deriveHighlights(rows).get('5')!.results[0];
  assert.equal(result.previousSessionLoad, 90);
  assert.equal(result.allTimeBestLoad, 110);
});

test('activity recap counts extras and uses the logged span without changing weekly credit', () => {
  const row = completeSession();
  delete row.timer;
  row.completedTime = row.startTime + 48 * 3600000;
  const extra = structuredClone(row.exercises[0]);
  extra.isExtra = true;
  extra.exerciseId = 'hip-thrust';
  extra.sets = extra.sets.slice(0, 3);
  extra.sets[2].timestamp = row.startTime + 31 * 60_000;
  row.exercises.push(extra);
  const posted = workoutActivity(row, [])!.summary;
  assert.equal(posted.sets, computeHighlights(row, []).setsCompleted);
  assert.equal(posted.minutes, 31);
  assert.equal(sessionCredit(row), 1);
});

test('a lightweight refresh matches a full snapshot without carrying a previous draft or another profile', () => {
  const now = Date.parse('2026-12-28T17:00:00Z');
  const p = profile({ shareLive: true });
  const history = [completeSession(p, 1, 1, now - 86400000)];
  const activeSession = createWorkoutSession(p, getDayPrescription(1, 2, p), now);
  const live = { activeSession, joinedAt: now, handoff: { peerJoinedAt: now, sequence: 1 } };
  const base = snapshotFromHistory(p, history, now, 'one', live);
  const before = structuredClone(base);
  activeSession.exercises[0].sets[0].completed = true;
  const refresh = snapshotWithLive(base, p, now + 500, live);
  assert.deepEqual(refresh, snapshotFromHistory(p, history, now + 500, 'one', live));
  assert.deepEqual(base, before);
  assert.equal(refresh.progress?.done, 1);
  const ended = snapshotWithLive(refresh, p, now + 900, {});
  assert.equal(ended.progress, undefined);
  assert.equal(ended.workout, undefined);
  const hidden = { ...p, shareLive: false };
  assert.deepEqual(snapshotWithLive(refresh, hidden, now, live), snapshotFromHistory(hidden, history, now, 'one', live));
  assert.throws(() => snapshotWithLive(refresh, { ...p, id: 'another' }, now, live));
});
