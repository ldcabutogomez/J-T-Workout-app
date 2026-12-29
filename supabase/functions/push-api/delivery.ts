export type Kind = 'trained' | 'pr' | 'badge' | 'taunt';
export type Alert = { kind: 'test' } | { kind: Kind; name: string; detail: string; eventId?: string };
type Sent = Record<string, unknown>;
type Delivery = {
  replace: (before: Sent, after: Sent) => Promise<boolean>;
  send: (payload: { title: string; body: string; tag: string; url: string }) => Promise<{ ok: boolean; gone: boolean }>;
  remove: () => Promise<void>;
};

function message(alert: Alert, prefs: Record<string, boolean>) {
  if (alert.kind === 'test') {
    return { key: 'test', title: 'J&T test notification', body: 'This phone can receive notifications.' };
  }
  const { name, detail, kind } = alert;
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
  const recent = Object.entries(before).filter(([k, v]) => k.startsWith('workout-') && Number(v) > now - 3_600_000);
  if (eventId && recent.some(([k]) => k === eventId)) return 'duplicate';
  if (Number(before.sending) > now - 60_000) return 'retry';
  if (eventId) {
    if (recent.length >= 12) return 'limited';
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
  const next: Sent = Object.fromEntries(Object.entries(before).filter(([k]) => k !== 'sending' && !k.startsWith('workout-')));
  for (const [k, v] of recent) next[k] = v;
  if (eventId) next[eventId] = now;
  next[key] = now;
  // A provider acceptance is final even if a concurrent settings update changed the row.
  await io.replace(claim, next);
  return 'accepted';
}
