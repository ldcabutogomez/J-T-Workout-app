import assert from 'node:assert/strict';
import test from 'node:test';
import { deliver, validEvent, type Alert } from '../supabase/functions/push-api/delivery';
import { clearPairing, savePairing, storePartnerPlan, readPartnerPlan, sendPlanNotice, planDelivery } from '../src/sync/cloud';
import { queueWorkoutAlert, flushWorkoutAlerts } from '../src/sync/workoutAlerts';
import { communityEndpoint, pairedAvatar, pullMembers, upsertMember } from '../src/sync/community';
import { disablePush } from '../src/sync/push';
import { snapshotFromHistory } from '../src/engine/leaderboard';
import { completeSession, profile } from './helpers';

const now = Date.parse('2026-12-28T14:00Z');
const config = { url: 'https://fake.invalid', anonKey: 'synthetic' };
const owner = { config, code: 'ABCDE23456', deviceId: 'local-device', profileId: 'p1' };
const signedIn = { userId: 'first', accessToken: 'synthetic', refreshToken: 'fake', expiresAt: now + 600_000 };
const rows = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (k: string) => rows.get(k) ?? null,
  setItem: (k: string, v: string) => rows.set(k, v),
  removeItem: (k: string) => rows.delete(k),
} });
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const event: Alert = { kind: 'pr', name: 'Taylor', detail: 'Squat', eventId: 'workout-123456' };

function fixture(prefs: Record<string, boolean> = {}) {
  type Last = Record<string, unknown>;
  let state: Last = { day: '2026-12-28', 'workout-expired': now - 3_600_001 };
  const messages: { title: string; body: string; tag: string; url: string }[] = [];
  let removed = false;
  const send = (alert: Alert, time = now, result = 'ok') => deliver({ prefs, last_sent: structuredClone(state) }, alert, time, {
    replace: async (before, after) => {
      if (JSON.stringify(before) !== JSON.stringify(state)) return false;
      state = after;
      return true;
    },
    send: async payload => {
      messages.push(payload);
      if (result === 'network') throw new Error('offline');
      return { ok: result === 'ok', gone: result === 'gone' };
    },
    remove: async () => { removed = true; },
  });
  return { send, messages, state: () => state, removed: () => removed };
}

test('one notification for a completed workout with a PR even with concurrent retries', async () => {
  const f = fixture();
  assert.deepEqual(await Promise.all([f.send(event), f.send(event)]), ['accepted', 'retry']);
  assert.equal(await f.send(event, now + 1000), 'duplicate');
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0].title, /Taylor finished a workout/);
  assert.match(f.messages[0].body, /Squat/);
  assert.equal(f.messages[0].url, './?open=together');
  assert.equal(f.state().day, '2026-12-28');
  assert.equal(f.state()['workout-expired'], undefined);
  assert.equal(await f.send({ ...event, kind: 'badge', eventId: 'workout-123457' }, now + 2000), 'accepted');
  assert.notEqual(f.messages[0].tag, f.messages[1].tag);
});

test('completion and shout-out choices, taunt mute, older clients and self-test cooldown', async () => {
  const f = fixture({ shoutouts: false, taunts: false });
  assert.equal(await f.send(event), 'accepted');
  assert.doesNotMatch(f.messages[0].body, /Squat/);
  assert.equal(await f.send({ ...event, kind: 'taunt', eventId: undefined }), 'disabled');
  assert.equal(await f.send({ ...event, kind: 'trained', eventId: undefined }), 'limited');
  assert.equal(await f.send({ kind: 'test' }), 'accepted');
  assert.equal(await f.send({ kind: 'test' }, now + 29999), 'limited');
  assert.equal(await f.send({ kind: 'test' }, now + 30000), 'accepted');
  assert.equal(await fixture({ partner: false }).send({ ...event, kind: 'trained' }), 'disabled');
  assert.equal(await fixture({ partner: false, shoutouts: false }).send(event), 'disabled');
});

test('a provider error releases the claim for retry, a gone endpoint is removed', async () => {
  const f = fixture();
  assert.equal(await f.send(event, now, 'network'), 'retry');
  assert.equal(await f.send(event, now + 3000, 'busy'), 'retry');
  assert.equal(f.removed(), false);
  assert.equal(await f.send(event, now + 4000), 'accepted');
  assert.equal(await f.send({ kind: 'test' }, now + 5000, 'gone'), 'expired');
  assert.equal(f.removed(), true);
});

test('queued private completions retry with stable IDs, omit logs, respect pairing boundaries and expire', async () => {
  savePairing(owner.code, owner.profileId);
  const session = completeSession(profile(), 1, 1, now);
  session.note = 'private note';
  const requests: Record<string, string>[] = [];
  let status = 'missing';
  const api: typeof fetch = async (_, init) => {
    requests.push(JSON.parse(String(init?.body)));
    if (status === 'failure') throw new Error('offline');
    return Response.json({ ok: true, status });
  };
  for (const patch of [{ isDemo: true }, { status: 'partial' as const }, { isSkipped: true }, { profileId: 'other' }, { isEditingCompleted: true }]) {
    queueWorkoutAlert(owner, { ...session, ...patch }, false, undefined, undefined, api);
  }
  queueWorkoutAlert(owner, session, true, undefined, undefined, api);
  assert.equal(requests.length, 0);
  queueWorkoutAlert(owner, session, false, 'Squat', 'New badge', api);
  await flush();
  assert.equal(requests.length, 1);
  assert.deepEqual(Object.keys(requests[0]).sort(), ['action', 'code', 'detail', 'device', 'eventId', 'kind']);
  assert.equal(requests[0].detail, 'Squat');
  status = 'failure';
  await flushWorkoutAlerts(owner, api);
  status = 'duplicate';
  await flushWorkoutAlerts(owner, api);
  await flushWorkoutAlerts(owner, api);
  assert.equal(requests.length, 3);
  assert.equal(new Set(requests.map(r => r.eventId)).size, 1);
  status = 'retry';
  queueWorkoutAlert(owner, session, false, undefined, undefined, api);
  await flush();
  const saved = JSON.parse(rows.get('jnt2_workout_alerts')!);
  saved.events[0].at -= 3_600_001;
  rows.set('jnt2_workout_alerts', JSON.stringify(saved));
  await flushWorkoutAlerts(owner, api);
  assert.equal(requests.length, 4);
  queueWorkoutAlert(owner, session, false, undefined, undefined, api);
  await flush();
  clearPairing();
  savePairing('ABCDE23457', owner.profileId);
  await flushWorkoutAlerts(owner, api);
  assert.equal(requests.length, 5);
  assert.equal(rows.has('jnt2_workout_alerts'), false);
});

test('Activity registration is scoped to the signed-in user and device, separate from partner deletion', async () => {
  assert.equal(await communityEndpoint(config, signedIn, owner.deviceId, async (url, init) => {
    assert.match(String(url), /community_push\?user_id=eq.first&device_id=eq.local-device&select=endpoint/);
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer synthetic');
    return Response.json([]);
  }), null);
  await disablePush(owner, async (_, init) => {
    assert.deepEqual(JSON.parse(String(init?.body)), { code: owner.code, action: 'delete', device: owner.deviceId });
    return Response.json({ ok: true });
  });
  await assert.rejects(disablePush(owner, async () => Response.json({ ok: false })), /did not confirm/);
});

test('private thumbnail is joined locally on both profile and device, never name or a public upload', async () => {
  const thumb = 'data:image/jpeg;base64,QUJD';
  const p = profile({ id: 'remote', avatar: { photo: thumb, thumb }, name: 'Taylor' });
  const partner = snapshotFromHistory(p, [], now, 'partner-device', { activeSession: null });
  const community = snapshotFromHistory(p, [], now, 'partner-device');
  const members = await pullMembers(config, signedIn, async () => Response.json([
    { user_id: 'second', snapshot: community }, { user_id: 'third', snapshot: { ...community, deviceId: 'other-device' } },
  ]));
  assert.equal(pairedAvatar(members, [partner], 'first')?.avatar.photo, thumb);
  assert.equal(pairedAvatar(members, [partner], 'first')?.userId, 'second');
  assert.equal(pairedAvatar(members, [partner], 'second'), undefined);
  assert.equal(pairedAvatar(members, [partner]), undefined);
  assert.equal(pairedAvatar(members, [] , 'first'), undefined);
  assert.equal(pairedAvatar(members.slice(1), [partner], 'first'), undefined);
  assert.equal(pairedAvatar([...members, members[0]], [partner], 'first'), undefined);
  await upsertMember(config, signedIn, p.name, undefined, partner, async (_, init) => {
    assert.doesNotMatch(String(init?.body), /avatar|data:image|workout|weekCodes/);
    return new Response(null, { status: 204 });
  });
});

test('plan alerts respect opt-out, have their own limits, and deduplicate across workout pushes', async () => {
  const f = fixture({ plans: true, partner: false });
  const kinds = ['invite', 'counter', 'accept', 'cancel', 'decline'] as const;
  const planEvent = (i: number) => ({ ...event, eventId: 'plan-' + i.toString(16).padStart(24, '0'), kind: kinds[i % kinds.length] });
  for (let i = 0; i < 12; i++) {
    const input = planEvent(i);
    assert.equal(validEvent(input.kind, input.eventId), true);
    assert.equal(validEvent(input.kind, event.eventId), false);
    assert.equal(validEvent('trained', input.eventId), false);
    assert.equal(await f.send(input), 'accepted');
    assert.equal(await f.send(input), 'duplicate');
    assert.equal(f.messages[i].url, './?open=together');
    assert.doesNotMatch(JSON.stringify(f.messages[i]), /Squat|code|photo|proposedAt/);
  }
  assert.equal(new Set(f.messages.map(m => m.title)).size, 5);
  assert.equal(await f.send(planEvent(12)), 'limited');
  assert.equal(await f.send(event), 'accepted');
  assert.equal(await f.send(planEvent(1)), 'duplicate');
  assert.equal(await f.send(planEvent(12), now + 3600001), 'accepted');
  assert.equal(await fixture({ partner: true, plans: false }).send(planEvent(1)), 'disabled');
  assert.equal(await fixture({ partner: false }).send(planEvent(1)), 'disabled');
});

test('latest plan retries only after publication, survives cheer edits, and stops on unlink', async () => {
  const { code, profileId, deviceId } = owner;
  savePairing(code, profileId);
  const stamp = Date.now() + 86400000;
  const first = { proposedAt: stamp };
  const second = { proposedAt: stamp + 60000 };
  const calls: { kind: string; eventId: string }[] = [];
  const mock: typeof fetch = async (_, init) => {
    calls.push(JSON.parse(String(init?.body)));
    if (calls.length === 1) throw new Error('offline');
    return Response.json({ ok: true, status: 'accepted' });
  };
  const publish = (value?: typeof first) => sendPlanNotice(config, code, profileId, deviceId, value, mock);
  assert.ok(storePartnerPlan(code, profileId, first));
  await publish();
  assert.equal(calls.length, 0);
  await publish(first);
  assert.equal(calls[0].kind, 'invite');
  assert.ok(storePartnerPlan(code, profileId, { ...first, encouragement: { text: 'Keep going', at: Date.now() } }));
  await Promise.all([publish(first), publish(first)]);
  await publish(first);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].eventId, calls[1].eventId);
  assert.ok(storePartnerPlan(code, profileId, second, first));
  await publish(first);
  assert.equal(calls.length, 2);
  await publish(second);
  assert.equal(calls[2].kind, 'counter');
  assert.ok(storePartnerPlan(code, profileId, first, first));
  assert.deepEqual(readPartnerPlan(code, profileId), first);
  clearPairing();
  await publish(first);
  assert.equal(calls.length, 3);
});

test('edits offline retain invitation until meetup, then report notification availability separately from sync', async ctx => {
  const { code, profileId, deviceId } = owner;
  const at = Date.now();
  let clock = at;
  ctx.mock.method(Date, 'now', () => clock);
  savePairing(code, profileId);
  const first = { proposedAt: at + 86400000 };
  const latest = { proposedAt: at + 90000000 };
  assert.ok(storePartnerPlan(code, profileId, first));
  assert.ok(storePartnerPlan(code, profileId, latest));
  assert.match(planDelivery(code, profileId), /Waiting to sync/);
  clock += 3600001;
  const events: string[] = [];
  const mock: typeof fetch = async (_, init) => {
    events.push(JSON.parse(String(init?.body)).kind);
    assert.match(planDelivery(code, profileId), /Synced · Notification pending/);
    return Response.json({ ok: true, status: 'missing' });
  };
  await sendPlanNotice(config, code, profileId, deviceId, latest, mock);
  assert.deepEqual(events, ['invite']);
  assert.match(planDelivery(code, profileId), /Synced · Notification unavailable/);
  assert.ok(storePartnerPlan(code, profileId, first));
  await sendPlanNotice(config, code, profileId, deviceId, first, mock);
  assert.deepEqual(events, ['invite', 'counter']);
  assert.ok(storePartnerPlan(code, profileId, latest));
  clock = latest.proposedAt;
  await sendPlanNotice(config, code, profileId, deviceId, latest, mock);
  assert.deepEqual(events, ['invite', 'counter']);
});
