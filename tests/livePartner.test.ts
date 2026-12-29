import test from 'node:test';
import assert from 'node:assert/strict';
import { pairedDevice, readEntry } from '../supabase/functions/partner-timeline/entry';
import { snapshotFromHistory, parseSnapshot, statsFromSnapshot } from '../src/engine/leaderboard';
import { equipmentTurn, freshProgress, liveProgress, parseProgress } from '../src/engine/livePartner';
import { createWorkoutSession, logSet } from '../src/engine/sessionEngine';
import { getDayPrescription } from '../src/program/prescriptions';
import { toggleWorkoutTimer } from '../src/lib/workoutTimer';
import { EQUIPMENT, type LowerId } from '../src/program/lowerAccessories';
import { computeHighlights } from '../src/engine/achievements';
import { recapFor } from '../src/sync/timeline';
import { completeSession, profile } from './helpers';

const now = Date.parse('2026-12-28T14:00Z');
const lifter = profile({ id: 'sender' });
const draft = createWorkoutSession(lifter, getDayPrescription(1, 1, lifter), now - 9999, false);
const first = draft.exercises[0];
const logged = logSet(draft, first.slotId, first.sets[0].setId, 5, 115, 1, now);
const joinedAt = now - 3000;
const snapshot = snapshotFromHistory(lifter, [], now, 'device-one', { activeSession: logged, joinedAt });

test('only paired, active and owned drafts expose aggregate exercise progress, including pause', () => {
  assert.equal(snapshot.progress?.done, 1);
  assert.equal(snapshot.progress?.exerciseDone, 1);
  assert.equal(snapshot.progress?.exercise, first.exerciseName);
  assert.equal(snapshot.progress?.paused, false);
  assert.deepEqual(parseSnapshot(JSON.parse(JSON.stringify(snapshot)))?.progress, snapshot.progress);
  assert.doesNotMatch(JSON.stringify(snapshot.progress), /load|reps|setId|notes|sessionId|slotId|RIR/i);
  const paused = toggleWorkoutTimer(logged, now + 1, { restMs: 12500, slotId: logged.exercises[1].slotId });
  const other = snapshotFromHistory(lifter, [], now + 2, 'device-one', { activeSession: paused, joinedAt });
  assert.equal(other.progress?.exercise, logged.exercises[1].exerciseName);
  assert.equal(other.progress?.paused, true);
  assert.equal(other.workout, undefined);
  assert.equal(snapshotFromHistory({ ...lifter, shareLive: false }, [], now, 'device-one', { activeSession: draft, joinedAt }).progress, undefined);
  for (const change of [{ isDemo: true }, { isEditingCompleted: true }, { profileId: 'someone-else' }]) {
    const hidden = snapshotFromHistory(lifter, [], now, 'device-one', { activeSession: { ...draft, ...change }, joinedAt });
    assert.equal(hidden.progress, undefined);
    assert.equal(hidden.workout, undefined);
  }
  assert.equal(freshProgress(snapshot.progress, now + 90001), undefined);
  assert.equal(statsFromSnapshot(snapshot, now + 90001).workout, undefined);
  assert.equal(parseProgress({ ...snapshot.progress, exerciseDone: 9999 }), undefined);
  assert.equal(parseProgress({ ...snapshot.progress, rotation: { joinedAt: now, lastSetAt: now + 1 } })?.rotation, undefined);
});

test('both phones agree on mid-workout rotation, successful handoffs, undo, pause, rejoin and leaving', () => {
  const a = liveProgress(draft, 'sender', now, undefined, joinedAt)!;
  const b = liveProgress(draft, 'sender', now, undefined, joinedAt + 500)!;
  assert.equal(equipmentTurn(a, b, 'a', 'b'), 'you');
  assert.equal(equipmentTurn(b, a, 'b', 'a'), 'partner');
  const after = snapshot.progress!;
  assert.equal(equipmentTurn(after, b, 'a', 'b'), 'partner');
  assert.equal(equipmentTurn(b, after, 'b', 'a'), 'you');
  const reply = { ...b, rotation: { joinedAt: joinedAt + 500, lastSetAt: now + 1000 } };
  assert.equal(equipmentTurn(after, reply, 'a', 'b'), 'you');
  assert.equal(equipmentTurn(after, b, 'a', 'b'), 'partner');
  assert.equal(equipmentTurn(after, { ...b, paused: true }, 'a', 'b'), 'paused');
  assert.equal(equipmentTurn(after, { ...b, rotation: undefined }, 'a', 'b'), 'waiting');
  assert.equal(equipmentTurn(after, { ...b, rotation: { joinedAt: now + 5000, lastSetAt: 0 } }, 'a', 'b'), 'you');
  assert.equal(equipmentTurn(a, a, 'b', 'a'), 'partner');
});

test('private timeline requires exactly two devices and accepts only a recap or bounded JPEG, never raw history', () => {
  for (const ids of [[], ['a'], ['a', 'a'], ['b', 'c'], ['a', 'b', 'c']]) assert.equal(pairedDevice(ids, 'a'), undefined);
  assert.equal(pairedDevice(['a', 'b'], 'a'), 'b');
  const session = completeSession(lifter, 1, 1, now);
  const recap = recapFor(session, [session])!;
  assert.ok(recap.sets > 0 && recap.volumeLb > 0);
  assert.equal(recapFor({ ...session, isDemo: true }, []), undefined);
  const entry = readEntry({ caption: '  Morning  ', recap: { ...recap, notes: 'secret' }, raw: session });
  assert.deepEqual(entry, { caption: 'Morning', recap, photo: null });
  const photo = 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, ...Array(200).fill(0), 255, 217]).toString('base64');
  assert.equal(readEntry({ photo })?.photo, photo);
  for (const input of [{}, { caption: 'Hi' }, { photo: 'https://fake.invalid' }, { photo: photo.slice(0, -4) },
    { photo: photo + 'A'.repeat(220000) }, { recap: session }, { recap, caption: 'X'.repeat(241) },
    { recap: { ...recap, prs: -1 } }, { recap: { ...recap, title: 'A'.repeat(73) } }]) assert.equal(readEntry(input), null);
});

test('a private recap includes both lower accessories and ignores legacy draft age', () => {
  const ids: LowerId[] = ['hip-thrust', 'romanian-deadlift'];
  const p = profile({ lowerAccessories: ids.map(exerciseId => ({
    exerciseId, day: 1, sets: 3, reps: 9, unit: 'lb', notation: EQUIPMENT[exerciseId][0], load: 100,
  })) });
  const session = completeSession(p, 1, 1, now - 48 * 3600000);
  delete session.timer;
  session.completedTime = now;
  const sets = session.exercises.flatMap(e => e.sets);
  sets.forEach((s, i) => { s.timestamp = now - (sets.length - i) * 60000; });
  const highlights = computeHighlights(session, []);
  const recap = recapFor(session, [session])!;
  assert.equal(recap.sets, 38);
  assert.equal(recap.sets, highlights.setsCompleted);
  assert.equal(recap.minutes, 37);
  assert.equal(recap.minutes, highlights.durationMs / 60000);
  assert.equal(recap.volumeLb, highlights.totalVolume);
});

test('turns use shared sequence with clock drift, discard unrelated sessions, and sanitize handoffs', () => {
  const first = snapshot.progress!;
  const ahead = now + 12000;
  const a = liveProgress(logged, 'sender', now, undefined, joinedAt, { peerJoinedAt: ahead, sequence: 1 })!;
  const b = liveProgress(draft, 'sender', ahead, undefined, ahead, { peerJoinedAt: joinedAt, sequence: 0 })!;
  assert.equal(freshProgress(b, now), b);
  assert.equal(freshProgress(b, now - 90000), undefined);
  assert.equal(equipmentTurn(a, b, 'a', 'b'), 'partner');
  assert.equal(equipmentTurn(b, a, 'b', 'a'), 'you');
  assert.equal(equipmentTurn(first, b, 'a', 'b'), 'you');
  const later = { ...b, rotation: { ...b.rotation!, joinedAt: ahead + 1 } };
  assert.equal(equipmentTurn(a, later, 'a', 'b'), 'you');
  const malformed = { ...a.rotation, handoff: { sequence: -2, peerJoinedAt: ahead } };
  assert.equal(parseProgress({ ...a, rotation: malformed })?.rotation?.handoff, undefined);
  assert.deepEqual(parseProgress(a), a);
});
