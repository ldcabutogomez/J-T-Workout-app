const planMessages = {
  invite: 'invited you to train',
  accept: 'accepted your workout invitation',
  counter: 'suggested another training time',
  cancel: 'canceled a training plan',
  decline: 'declined your workout invitation',
};
export type Kind = keyof typeof planMessages | 'trained' | 'pr' | 'badge' | 'taunt';
export type Alert = { kind: 'test' } | { kind: Kind; name: string; detail: string; eventId?: string };
type Sent = Record<string, unknown>;
type Delivery = {
  replace: (before: Sent, after: Sent) => Promise<boolean>;
  send: (payload: { title: string; body: string; tag: string; url: string }) => Promise<{ ok: boolean; gone: boolean }>;
  remove: () => Promise<void>;
};

export const isPlan = (kind: Kind): kind is keyof typeof planMessages => Object.hasOwn(planMessages, kind);

export function validEvent(kind: Kind, id: unknown) {
  if (isPlan(kind)) return typeof id === 'string' && /^plan-[a-f0-9]{24}$/.test(id);
  return id === undefined || (kind !== 'taunt' && typeof id === 'string' && /^workout-[a-z0-9]{6,24}$/.test(id));
}

function message(alert: Alert, prefs: Record<string, boolean>) {
  if (alert.kind === 'test') {
    return { key: 'test', title: 'J&T test notification', body: 'This phone can receive notifications.' };
  }
  const { name, detail, kind } = alert;
  if (isPlan(kind)) return (prefs.plans ?? prefs.partner) === false ? null :
    { key: kind, title: `${name} ${planMessages[kind]}`, body: 'Open Together for the latest plan.' };
  if (kind === 'taunt') return prefs.taunts === false ? null :
    { key: kind, title: `${name} sent you a taunt 😏`, body: 'Open Together to read it.' };
  const extra = prefs.shoutouts !== false && (kind === 'pr' || kind === 'badge');
  if (prefs.partner === false && !extra) return null;
  const title = prefs.partner !== false ? `${name} finished a workout 💪`
    : kind === 'pr' ? `${name} hit a PR 🔥` : `${name} unlocked a badge 🏅`;
  const body = !extra ? 'See your progress together.'
    : kind === 'pr' ? (detail ? `New personal best on ${detail}.` : 'New personal best!')
    : detail ? `Badge earned · ${detail}` : 'New badge earned!';
  return { key: extra ? kind : 'trained', title, body };
}

/** Hold a short claim before contacting Web Push. Only accepted events go into the recent history.
 * Clients retain the same ID on retries. Older clients still get the original per-kind limit. */
export async function deliver(sub: { prefs: Record<string, boolean>; last_sent: Sent }, alert: Alert, now: number, io: Delivery) {
  const msg = message(alert, sub.prefs ?? {});
  if (!msg) return 'disabled';
  const { key, title, body } = msg;
  const eventId = alert.kind === 'test' ? undefined : alert.eventId;
  const before = sub.last_sent ?? {};
  const isEvent = (k: string) => k.startsWith('workout-') || k.startsWith('plan-');
  const recent = Object.entries(before).filter(([k, v]) => isEvent(k) && Number(v) > now - 3_600_000);
  if (eventId && recent.some(([k]) => k === eventId)) return 'duplicate';
  if (Number(before.sending) > now - 60_000) return 'retry';
  if (eventId) {
    const prefix = eventId.startsWith('plan-') ? 'plan-' : 'workout-';
    if (recent.filter(([key]) => key.startsWith(prefix)).length >= 12) return 'limited';
  } else {
    const wait = key === 'test' ? 30_000 : key === 'taunt' ? 600_000 : 300_000;
    if (Number(before[key]) > now - wait) return 'limited';
  }

  const claim = { ...before, sending: now };
  if (!await io.replace(before, claim)) return 'retry';
  const result = await io.send({ title, body, tag: eventId ?? `partner-${key}`,
    url: key === 'test' ? './' : './?open=together' }).catch(() => ({ ok: false, gone: false }));
  if (result.gone) {
    await io.remove();
    return 'expired';
  }
  if (!result.ok) {
    await io.replace(claim, before);
    return 'retry';
  }
  const next: Sent = Object.fromEntries(Object.entries(before).filter(([k]) => k !== 'sending' && !isEvent(k)));
  for (const [k, v] of recent) next[k] = v;
  if (eventId) next[eventId] = now;
  next[key] = now;
  // A provider acceptance is final even if a concurrent settings update changed the row.
  await io.replace(claim, next);
  return 'accepted';
}
