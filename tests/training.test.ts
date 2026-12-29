import assert from 'node:assert/strict';
import test from 'node:test';
import { accessoryIdeas, cleanTraining, possiblePlateau, strengthBlocks, trainingHistory, weeklyMuscles } from '../src/engine/training';
import { cleanPartnerPlan, proposeTime, meetingState, parseSharedPlan, partnerMilestones, sharedPlan } from '../src/engine/partnerPlan';
import { snapshotFromHistory, parseSnapshot } from '../src/engine/leaderboard';
import { clearPairing, pushSnapshot, readPartnerPlan, savePairing, saveSyncProfile, storePartnerPlan } from '../src/sync/cloud';
import { pullMembers, upsertMember } from '../src/sync/community';
import { normalizeWeight } from '../src/engine/jnt2Engine';
import { completeSession, profile } from './helpers';

const owner = profile({ training: { accessoryIdeas: true, monthlyGoal: 4 } });
const day = (n: number) => new Date(2026, 0, n, 12).getTime();
const now = day(23);
const base = completeSession(owner, 1, 1, day(1));
function row(n: number, load = 100, reps = 8) {
  const workout = structuredClone(base);
  workout.sessionId = 'row-' + n;
  workout.completedTime = workout.updatedTime = day(n);
  workout.startTime = day(n) - 60000;
  workout.note = 'never sent';
  const exercise = workout.exercises[0];
  exercise.exerciseId = 'hip-thrust';
  exercise.exerciseName = 'Hip Thrust';
  exercise.tier = 'T3d';
  exercise.loadNotation = 'barbell_total';
  exercise.sets = [{ ...exercise.sets[0], load, actualReps: reps, prescribedReps: 8, rir: 2 }];
  workout.exercises = [exercise];
  return workout;
}

test('workout insights exclude drafts, demos, future, duplicate and foreign sessions', () => {
  const first = row(1);
  const rows = [first, first, { ...row(2), profileId: 'other' }, { ...row(3), isDemo: true },
    { ...row(4), status: 'active' as const }, { ...row(5), isSkipped: true }, row(24)];
  assert.deepEqual(trainingHistory(rows, owner.id, now), [first]);
  assert.deepEqual(cleanTraining({ ...owner.training, share: true, partner: 'hidden' }), owner.training);
  assert.equal(cleanTraining({ accessoryIdeas: 'true', monthlyGoal: 31 }), undefined);
});

test('plateaus need four distinct dates over two weeks and a flat band, not a decline or one week', () => {
  const points = [1, 7, 14, 21].map(n => ({ at: day(n), value: 100 }));
  assert.equal(possiblePlateau(points), true);
  assert.equal(possiblePlateau(points.map(point => ({ ...point, at: day(1) }))), false);
  assert.equal(possiblePlateau(points.slice(1)), false);
  for (const value of [95, 104]) assert.equal(possiblePlateau([...points.slice(0, 3), { at: day(21), value }]), false);
  assert.equal(possiblePlateau(points.map((point, index) => ({ ...point, at: day(index + 1) }))), false);
});

test('six-week strength blocks separate cycles, normalize load and keep different equipment and custom sessions out', () => {
  const kg = row(1, 45, 1);
  kg.exercises[0].sets[0].unit = 'kg';
  const cable = row(12, 230, 1);
  cable.exercises[0].loadNotation = 'machine_stack';
  const rows = [kg, { ...row(10, 120, 1), week: 7 }, { ...row(11, 130, 1), cycleId: 'c2' }, cable,
    { ...row(13, 260, 1), workoutKind: 'custom' as const }];
  const summary = strengthBlocks(rows, 'hip-thrust:barbell_total', 'lb');
  assert.deepEqual(summary.map(item => [item.cycle, item.block, item.best]), [
    [2, 1, 130], [1, 2, 120], [1, 1, Math.round(normalizeWeight(45, 'kg', 'lb') * 10) / 10],
  ]);
  assert.equal(strengthBlocks(rows, 'hip-thrust:machine_stack', 'lb')[0].best, 230);
});

test('weekly muscle sets weight primary and secondary work, include real partial work and ignore zero reps', () => {
  const rows = [row(12), row(18), { ...row(19), status: 'partial' as const, isPartial: true }, row(20, 20, 0), row(21), row(22), row(24)];
  assert.deepEqual(weeklyMuscles(rows, now), [
    { name: 'Glutes', current: 3, previous: 2 }, { name: 'Hamstrings', current: 1.5, previous: 1 },
  ]);
});

test('optional accessories require a consistent target, spare reps and notation without changing a workout', () => {
  const rows = [row(1), row(8)];
  const before = structuredClone(rows);
  assert.deepEqual(accessoryIdeas(rows, profile()), []);
  assert.equal(accessoryIdeas(rows, owner)[0].increase, true);
  assert.deepEqual(rows, before);
  rows[1].exercises[0].sets[0].rir = 0;
  assert.equal(accessoryIdeas(rows, owner)[0].increase, false);
  rows[1].exercises[0].loadNotation = 'machine_stack';
  assert.deepEqual(accessoryIdeas(rows, owner), []);
});

test('calendar rollover, distinct monthly training days, matched goals, and joint achievements', () => {
  const history = [row(-1), row(1), { ...row(1), sessionId: 'double' }, row(7), row(14), row(21),
    { ...row(22), isPartial: true, status: 'partial' as const }];
  const mine = sharedPlan(owner, history, now, { proposedAt: day(24) });
  assert.equal(mine.previous.month, '2025-12-01');
  assert.equal(mine.previous.workouts, 1);
  assert.equal(mine.current.workouts, 5);
  assert.deepEqual(mine.current.days, [1, 7, 14, 21]);
  assert.equal(mine.current.volumeLb, 4000);
  const other = sharedPlan(owner, history, now, { proposedAt: day(20) });
  assert.equal(other.proposedAt, undefined);
  assert.deepEqual(partnerMilestones(mine, other).map(item => item.earned), [true, true, true]);
  assert.equal(partnerMilestones(mine, { ...other, goal: 5 })[2].earned, false);
  assert.deepEqual(partnerMilestones(mine), []);
  assert.equal(JSON.stringify(mine).includes('never sent'), false);
});

test('workout proposals allow alternatives and only matching future choices confirm a meetup', () => {
  const offered = { proposedAt: day(24) };
  const alternate = { proposedAt: day(25) };
  assert.deepEqual(meetingState(undefined, undefined, now), { kind: 'idle' });
  assert.deepEqual(meetingState({}, {}, now), { kind: 'idle' });
  assert.deepEqual(meetingState(offered, undefined, now), { kind: 'offered', mine: day(24) });
  assert.deepEqual(meetingState(undefined, offered, now), { kind: 'incoming', other: day(24) });
  assert.deepEqual(meetingState(offered, alternate, now), { kind: 'alternatives', mine: day(24), other: day(25) });
  assert.deepEqual(meetingState(alternate, alternate, now), { kind: 'confirmed', mine: day(25), other: day(25) });
  assert.deepEqual(meetingState(offered, alternate, day(24)), { kind: 'incoming', other: day(25) });
  assert.deepEqual(meetingState(alternate, alternate, day(25)), { kind: 'idle' });
});

test('declines and cancellations apply to the exact proposed time and expire with it', () => {
  const offered = { proposedAt: day(24) };
  const declined = { declinedAt: day(24) };
  const alternate = { proposedAt: day(25) };
  assert.deepEqual(meetingState(offered, declined, now), { kind: 'declinedByPartner', mine: day(24) });
  assert.deepEqual(meetingState(declined, offered, now), { kind: 'declinedByMe', other: day(24) });
  assert.deepEqual(meetingState(alternate, declined, now), { kind: 'offered', mine: day(25) });
  assert.deepEqual(meetingState(declined, alternate, now), { kind: 'incoming', other: day(25) });
  assert.deepEqual(meetingState(declined, {}, now), { kind: 'idle' });
  assert.deepEqual(meetingState(declined, offered, day(24)), { kind: 'idle' });
  assert.equal(sharedPlan(owner, [], day(24), declined).declinedAt, undefined);
  assert.equal(sharedPlan(owner, [], day(24), offered).proposedAt, undefined);
  assert.deepEqual(declined, { declinedAt: day(24) });
});

test('pair snapshots preserve a reply or an older proposal and ignore malformed or conflicting replies', () => {
  const declined = { declinedAt: day(24), encouragement: { text: 'Next time!', at: now } };
  const offered = { proposedAt: day(25) };
  for (const pair of [declined, offered]) {
    const snap = snapshotFromHistory(owner, [], now, 'phone', { pair });
    assert.deepEqual(cleanPartnerPlan(parseSnapshot(JSON.parse(JSON.stringify(snap)))?.pair), pair);
  }
  assert.deepEqual(cleanPartnerPlan({ ...offered, declinedAt: day(24) }), offered);
  for (const value of [null, 'tomorrow', -1, Infinity, NaN, day(24) + .5, 8.64e15]) {
    assert.deepEqual(cleanPartnerPlan({ declinedAt: value }), {});
  }
});

test('partner data requires opt-in, drops unsafe fields, and never exposes sets to the partner or plans to the community', async () => {
  const history = [row(1)];
  const optIn = { encouragement: { text: 'Great work!', at: now }, proposedAt: day(24) };
  const silent = profile({ ...owner, shareLive: false });
  const noPlan = snapshotFromHistory(silent, history, now, 'phone', {});
  assert.equal(noPlan.pair, undefined);
  const snap = snapshotFromHistory(silent, history, now, 'phone', { pair: optIn });
  const wire = parseSnapshot(JSON.parse(JSON.stringify(snap)));
  assert.deepEqual(wire?.pair?.encouragement, optIn.encouragement);
  assert.equal(wire?.weekCodes, undefined);
  assert.equal(wire?.pair?.goal, 4);
  assert.doesNotMatch(JSON.stringify(snap), /never sent|actualReps|Hip Thrust|setId/);
  assert.equal(parseSnapshot({ ...snap, pair: { ...wire?.pair, goal: 90 } })?.pair, undefined);
  assert.equal(parseSharedPlan({ ...wire?.pair, previous: { ...wire?.pair?.previous, days: [1, 1] } }), undefined);
  assert.deepEqual(cleanPartnerPlan({ encouragement: { text: '<bad>', at: now }, proposedAt: -1 }), {});
  const config = { url: 'https://example.invalid', anonKey: 'synthetic' };
  const session = { accessToken: 'test', refreshToken: 'test', expiresAt: now, userId: 'local' };
  let body = '';
  const fake: typeof fetch = async (_url, options) => {
    body = String(options?.body ?? '');
    return new Response(JSON.stringify([{ user_id: 'someone', display_name: 'A', snapshot: snap }]));
  };
  await upsertMember(config, session, 'A', undefined, snap, fake);
  assert.doesNotMatch(body, /Great work|proposedAt|pair/);
  await upsertMember(config, session, 'A', undefined, snapshotFromHistory(silent, history, now, 'phone', {
    pair: { declinedAt: day(24) },
  }), fake);
  assert.doesNotMatch(body, /declinedAt|pair/);
  const members = await pullMembers(config, session, fake);
  assert.equal(members.length, 1);
  assert.equal(members[0].pair, undefined);
});

test('consent and plans are scoped to one linked phone and owner. Unlink, quota and re-pairing fail closed', async () => {
  const storage = new Map<string, string>();
  let blocked = false;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem(key: string, value: string) { if (blocked) throw new Error('quota'); storage.set(key, value); },
    removeItem(key: string) { storage.delete(key); },
    getItem(key: string) { return storage.get(key) ?? null; },
  } });
  const code = 'ABCDE23456';
  const optIn = { proposedAt: day(24) };
  assert.equal(storePartnerPlan(code, owner.id, optIn), false);
  savePairing(code, owner.id);
  storage.set('jnt2_partner_plan', JSON.stringify({ code, profileId: owner.id, plan: {} }));
  assert.equal(readPartnerPlan(code, owner.id), undefined);
  blocked = true;
  assert.equal(storePartnerPlan(code, owner.id, optIn), false);
  assert.equal(readPartnerPlan(code, owner.id), undefined);
  blocked = false;
  assert.ok(storePartnerPlan(code, owner.id, optIn));
  assert.deepEqual(readPartnerPlan(code, owner.id), optIn);
  assert.equal(readPartnerPlan(code, 'other'), undefined);
  assert.equal(readPartnerPlan('OTHER12345', owner.id), undefined);
  const snapshot = snapshotFromHistory(owner, [row(1)], now, 'phone', { pair: optIn });
  const push = async (value = snapshot) => {
    let body = '';
    await pushSnapshot({ url: 'https://example.invalid', anonKey: 'test' }, code, value, async (_url, options) => {
      body = String(options?.body ?? '');
      return new Response(null, { status: 204 });
    });
    return JSON.parse(body).p_snapshot;
  };
  assert.equal((await push()).pair.proposedAt, day(24));
  const reply = { declinedAt: day(25) };
  assert.ok(storePartnerPlan(code, owner.id, reply));
  assert.deepEqual(readPartnerPlan(code, owner.id), reply);
  assert.equal(readPartnerPlan(code, 'other'), undefined);
  const replySnapshot = snapshotFromHistory(owner, [row(1)], now, 'phone', { pair: readPartnerPlan(code, owner.id) });
  const sent = await push(replySnapshot);
  assert.equal(sent.pair.declinedAt, day(25));
  assert.equal(sent.pair.proposedAt, undefined);
  saveSyncProfile('other');
  await assert.rejects(push(), /Partner link changed/);
  await assert.rejects(push(replySnapshot), /Partner link changed/);
  savePairing(code, owner.id);
  assert.equal(readPartnerPlan(code, owner.id), undefined);
  assert.ok(storePartnerPlan(code, owner.id, optIn));
  clearPairing();
  assert.equal(readPartnerPlan(code, owner.id), undefined);
  await assert.rejects(push(), /Partner link changed/);
});

test('when a partner recap nears the storage cap, preserve the plan and leave out the thumbnail', () => {
  const lifter = { ...owner, avatar: { thumb: 'data:image/jpeg;base64,' + 'A'.repeat(5400) } };
  const snapshot = snapshotFromHistory(lifter, [row(1)], now, 'phone', { pair: {} });
  assert.equal(snapshot.pair?.current.workouts, 1);
  assert.equal(snapshot.avatar?.thumb, undefined);
});

test('cancellation closes a specific proposal and a same-time invitation needs a fresh acceptance', () => {
  const at = Date.now() + 86400000;
  const now = at - 86400000;
  const offer = proposeTime({}, {}, at, now);
  const accept = proposeTime({}, offer, at, now);
  assert.equal(meetingState(offer, accept, now).kind, 'confirmed');
  assert.equal(accept.proposalId, offer.proposalId);
  for (const [mine, other] of [[offer, accept], [accept, offer]]) {
    const canceled = { canceledAt: at, proposalId: mine.proposalId };
    assert.equal(meetingState(canceled, other, now).kind, 'canceled');
    assert.equal(meetingState(other, canceled, now).kind, 'canceled');
    const alternate = proposeTime(canceled, other, at + 60000, now);
    assert.equal(meetingState(alternate, other, now).kind, 'offered');
    assert.equal(meetingState(other, alternate, now).kind, 'incoming');
    const reoffer = proposeTime(alternate, other, at, now);
    assert.notEqual(reoffer.proposalId, mine.proposalId);
    assert.equal(meetingState(reoffer, other, now).kind, 'offered');
    assert.equal(meetingState(other, reoffer, now).kind, 'incoming');
    const reply = proposeTime(other, reoffer, at, now);
    assert.equal(meetingState(reoffer, reply, now).kind, 'confirmed');
    assert.equal(meetingState(reply, reoffer, now).kind, 'confirmed');
    assert.equal(meetingState(canceled, reoffer, now).kind, 'incoming');
  }
});
