import type { WorkoutSession } from '../types';
import { callPush } from './push';
import { loadPairing, type CloudConfig } from './cloud';

const KEY = 'jnt2_workout_alerts';
type Recipient = { config: CloudConfig; code: string; deviceId: string; profileId: string };
type Event = { eventId: string; kind: 'trained' | 'pr' | 'badge'; detail?: string; at: number };
type Queue = { code: string; deviceId: string; profileId: string; events: Event[] };

// Only the most recent completion has a visible receipt. The queue, not
// this view, owns retries across reloads.
type AlertStatus = 'pending' | 'accepted' | 'disabled' | 'limited' | 'failed';
let latest: { id: string; status: AlertStatus } | undefined;
const listeners = new Set<() => void>();
export function watchAlert(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function alertStatus(id: string) {
  return latest?.id === id ? latest.status : undefined;
}
function update(event: Event, status: AlertStatus) {
  if (latest?.id !== event.eventId) return;
  latest.status = status;
  listeners.forEach(listener => listener());
}

function pending(owner: Recipient): Event[] {
  try {
    const q: Queue = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (q?.code === owner.code && q.deviceId === owner.deviceId && q.profileId === owner.profileId) {
      const now = Date.now();
      return q.events.filter(e => e.at <= now && now - e.at < 3_600_000);
    }
  } catch { /* Invalid local queue. */ }
  return [];
}

function store({ code, deviceId, profileId }: Recipient, events: Event[]) {
  try {
    if (!events.length) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify({ code, deviceId, profileId, events: events.slice(-12) }));
    return true;
  } catch { return false; }
}

function current(owner: Recipient) {
  const pairing = loadPairing();
  return owner.code === pairing.code && (!pairing.profileId || owner.profileId === pairing.profileId);
}

async function attempt(owner: Recipient, event: Event, fetchImpl: typeof fetch) {
  try {
    const result = await callPush(owner.config, {
      action: 'notify', code: owner.code, device: owner.deviceId, eventId: event.eventId,
      kind: event.kind, detail: event.detail,
    }, fetchImpl);
    if (result.status === 'accepted' || result.status === 'duplicate') update(event, 'accepted');
    else if (result.status === 'disabled' || result.status === 'limited') update(event, result.status);
    else return false;
    return true;
  } catch { return false; }
}

const inFlight = new Set<string>();
export async function flushWorkoutAlerts(owner: Recipient, fetchImpl: typeof fetch = fetch) {
  if (!current(owner)) return;
  const events = pending(owner);
  store(owner, events);
  for (const event of events) {
    if (!current(owner) || navigator.onLine === false || inFlight.has(event.eventId)) continue;
    inFlight.add(event.eventId);
    try {
      if (await attempt(owner, event, fetchImpl) && current(owner)) {
        store(owner, pending(owner).filter(e => e.eventId !== event.eventId));
      }
    } finally { inFlight.delete(event.eventId); }
  }
}

/** Called only after the local completion transaction succeeds. No feed or account dependency. */
export function queueWorkoutAlert(owner: Recipient, session: WorkoutSession, wasEditing: boolean,
  pr?: string, badge?: string, fetchImpl: typeof fetch = fetch) {
  if (session.status !== 'completed' || wasEditing || session.isEditingCompleted || session.isDemo ||
      session.isSkipped || session.isPartial || session.profileId !== owner.profileId || !current(owner)) return;
  const eventId = 'workout-' + session.startTime.toString(36);
  const event: Event = { eventId, at: Date.now(), kind: pr ? 'pr' : badge ? 'badge' : 'trained', detail: (pr || badge)?.slice(0, 40) };
  const previous = pending(owner).filter(item => item.eventId !== eventId);
  latest = { id: eventId, status: 'pending' };
  if (store(owner, [...previous, event])) void flushWorkoutAlerts(owner, fetchImpl);
  else void attempt(owner, event, fetchImpl).then(sent => { if (!sent) update(event, 'failed'); });
  return { id: eventId, expires: event.at + 3_600_000 };
}
