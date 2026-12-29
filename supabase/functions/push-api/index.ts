// Client-facing push API: save/delete this device's subscription, and tell the partner's device something happened.
// Deployed with --no-verify-jwt: the secret pairing code is the credential, exactly like the sync functions.
import { CODE_PATTERN, cleanText, corsHeaders, db, hashCode, isPushEndpoint, json, sendRaw, type SubscriptionRow } from '../_shared/push.ts';

import { deliver, validEvent, type Alert, type Kind } from './delivery.ts';

const KINDS: Kind[] = ['trained', 'pr', 'badge', 'taunt', 'invite', 'counter', 'accept', 'cancel', 'decline'];
const PREF_KEYS = ['partner', 'plans', 'shoutouts', 'taunts', 'reminder', 'streak', 'nudge'];

const isTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
function isTimeZone(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: v }); return true; } catch { return false; }
}

function cleanPrefs(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  for (const key of PREF_KEYS) out[key] = source[key] !== false;
  if (source.plans === undefined) out.plans = out.partner;
  return out;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400); }

  if (!body || typeof body !== 'object') return json({ error: 'bad body' }, 400);
  const code = body.code;
  const device = body.device;
  if (typeof code !== 'string' || !CODE_PATTERN.test(code)) return json({ error: 'bad code' }, 400);
  if (typeof device !== 'string' || device.length < 8 || device.length > 64) return json({ error: 'bad device' }, 400);
  const codeHash = await hashCode(code);
  const client = db();

  if (body.action === 'delete') {
    const { error } = await client.from('push_subscriptions').delete().eq('code_hash', codeHash).eq('device_id', device);
    if (error) return json({ error: 'delete failed' }, 503);
    return json({ ok: true });
  }

  if (body.action === 'save') {
    const sub = body.subscription as Record<string, unknown> | undefined;
    const keys = (sub?.keys ?? {}) as Record<string, unknown>;
    if (!sub || !isPushEndpoint(sub.endpoint) || typeof keys.p256dh !== 'string' || !keys.p256dh || typeof keys.auth !== 'string' || !keys.auth) return json({ error: 'bad subscription' }, 400);
    const settings = (body.settings ?? {}) as Record<string, unknown>;
    // A pairing has two phones, so it never has more than two subscriptions.
    const { data: existing, error: readError } = await client.from('push_subscriptions').select('device_id').eq('code_hash', codeHash);
    if (readError) return json({ error: 'lookup failed' }, 503);
    if (!(existing ?? []).some((row) => row.device_id === device) && (existing ?? []).length >= 2) return json({ error: 'pairing full' }, 409);
    const days = Array.isArray(settings.trainDays) ? settings.trainDays.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6) : [0, 1, 3, 4];
    const { error } = await client.from('push_subscriptions').upsert({
      code_hash: codeHash,
      device_id: device,
      endpoint: sub.endpoint,
      p256dh: keys.p256dh.slice(0, 200),
      auth: keys.auth.slice(0, 100),
      tz: isTimeZone(settings.tz) ? settings.tz : 'UTC',
      reminder_time: isTime(settings.reminderTime) ? settings.reminderTime : '17:30',
      train_days: [...new Set(days)],
      prefs: cleanPrefs(settings.prefs),
      updated_at: new Date().toISOString(),
    }, { onConflict: 'code_hash,device_id' });
    if (error) { console.error(error); return json({ error: 'save failed' }, 500); }
    return json({ ok: true });
  }

  if (body.action === 'status' || body.action === 'test') {
    const { data, error } = await client.from('push_subscriptions').select('*')
      .eq('code_hash', codeHash).eq('device_id', device).maybeSingle();
    if (error) return json({ error: 'lookup failed' }, 503);
    const sub = data as SubscriptionRow | null;
    // Never return endpoints or keys. A self-test must prove possession of the current endpoint.
    if (!sub || !body.endpoint || sub.endpoint !== body.endpoint) {
      return json({ ok: true, registered: false, status: 'missing' });
    }
    if (body.action === 'status') {
      const keys = body.keys as Record<string, unknown> | undefined;
      return json({
        ok: true, registered: true, refreshKeys: keys?.p256dh !== sub.p256dh || keys?.auth !== sub.auth,
        prefs: cleanPrefs(sub.prefs), reminderTime: sub.reminder_time.slice(0, 5), trainDays: sub.train_days, tz: sub.tz,
      });
    }
    return dispatch(sub, { kind: 'test' });
  }

  if (body.action === 'notify') {
    const kind = body.kind as Kind;
    if (!KINDS.includes(kind)) return json({ error: 'bad kind' }, 400);
    const eventId = body.eventId;
    if (!validEvent(kind, eventId)) {
      return json({ error: 'bad event' }, 400);
    }
    const { data: rows, error } = await client.from('partner_snapshots').select('device_id,snapshot').eq('code_hash', codeHash);
    if (error) return json({ error: 'lookup failed' }, 503);
    const mine = rows?.find(row => row.device_id === device);
    const partner = rows?.find(row => row.device_id !== device);
    if (!mine || !partner || rows?.length !== 2) return json({ ok: true, sent: 0, status: 'unpaired' });
    const { data: sub, error: subError } = await client.from('push_subscriptions').select('*')
      .eq('code_hash', codeHash).eq('device_id', partner.device_id).maybeSingle();
    if (subError) return json({ error: 'lookup failed' }, 503);
    if (!sub) return json({ ok: true, sent: 0, status: 'missing' });
    return dispatch(sub as SubscriptionRow, {
      kind, name: cleanText(mine.snapshot?.name) || 'Your partner', detail: cleanText(body.detail),
      eventId: typeof eventId === 'string' ? eventId : undefined,
    });
  }

  return json({ error: 'bad action' }, 400);

  async function dispatch(sub: SubscriptionRow, alert: Alert) {
    // Compare and set on this endpoint so simultaneous retries cannot both send.
    const status = await deliver(sub, alert, Date.now(), {
      replace: async (before, after) => {
        const { data, error } = await client.from('push_subscriptions').update({ last_sent: after })
          .eq('code_hash', codeHash).eq('device_id', sub.device_id).eq('endpoint', sub.endpoint)
          .eq('last_sent', JSON.stringify(before)).select('device_id');
        return !error && data?.length === 1;
      },
      send: payload => sendRaw(sub, payload),
      remove: async () => {
        await client.from('push_subscriptions').delete().eq('code_hash', codeHash)
          .eq('device_id', sub.device_id).eq('endpoint', sub.endpoint);
      },
    });
    return json({ ok: true, sent: status === 'accepted' ? 1 : 0, status });
  }
});
