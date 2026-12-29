import type { CloudConfig } from './cloud';

/** Per-phone notification choices. Device-local on purpose: a subscription belongs to one phone, not to a profile. */
export interface PushPrefs {
  /** Your partner finished a workout. */
  partner: boolean;
  plans: boolean;
  /** Your partner hit a PR or unlocked a badge. */
  shoutouts: boolean;
  taunts: boolean;
  /** A reminder at your chosen time on training days. */
  reminder: boolean;
  /** Evening warning when the weekly goal is slipping. */
  streak: boolean;
  /** A warm nudge after a couple of days off. */
  nudge: boolean;
}

export interface PushSettings {
  enabled: boolean;
  reminderTime: string;
  prefs: PushPrefs;
}

export const DEFAULT_PUSH_SETTINGS: PushSettings = {
  enabled: false,
  reminderTime: '17:30',
  prefs: { partner: true, plans: true, shoutouts: true, taunts: true, reminder: true, streak: true, nudge: true },
};

const SETTINGS_KEY = 'jnt2_push_settings';

export function loadPushSettings(): PushSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<PushSettings> | null;
    if (!raw) return DEFAULT_PUSH_SETTINGS;
    return {
      enabled: raw.enabled === true,
      reminderTime: typeof raw.reminderTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.reminderTime) ? raw.reminderTime : DEFAULT_PUSH_SETTINGS.reminderTime,
      prefs: { ...DEFAULT_PUSH_SETTINGS.prefs, plans: raw.prefs?.partner !== false, ...(raw.prefs ?? {}) },
    };
  } catch {
    return DEFAULT_PUSH_SETTINGS;
  }
}

export function savePushSettingsLocal(settings: PushSettings): void {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* the server copy is what counts */ }
}

export const readVapidKey = (): string | null => {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  return env?.VITE_VAPID_PUBLIC_KEY || null;
};

export type PushSupport = 'ready' | 'needs-install' | 'unsupported' | 'denied';

/** Whether this phone can receive push right now, and if not, why. iPhone only allows it from the Home Screen. */
export function pushSupport(): PushSupport {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'unsupported';
  if (!('serviceWorker' in navigator) || !('Notification' in window)) {
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
    return ios && !standalone ? 'needs-install' : 'unsupported';
  }
  if (!('PushManager' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return 'ready';
}

export function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

interface PushResult {
  ok: boolean;
  status?: string;
  registered?: boolean;
  refreshKeys?: boolean;
  prefs?: PushPrefs;
  reminderTime?: string;
  trainDays?: number[];
  tz?: string;
}
export async function callPush(config: CloudConfig, body: unknown, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<PushResult> {
  const response = await fetchImpl(`${config.url}/functions/v1/push-api`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: config.anonKey,
      ...(config.anonKey.startsWith('eyJ') ? { Authorization: `Bearer ${config.anonKey}` } : {}),
    },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    keepalive: true,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    if (response.status === 404) throw new Error('The push functions are not deployed yet. Follow supabase/PUSH_SETUP.md.');
    if (detail.includes('pairing full')) throw new Error('That pairing already has two phones with notifications.');
    throw new Error(`Notifications failed (${response.status}).`);
  }
  const result = await response.json().catch(() => null);
  if (result?.ok !== true) throw new Error('The notification service did not confirm the request.');
  return result;
}

export interface PushContext {
  current?: () => boolean;
  signal?: AbortSignal;
  config: CloudConfig;
  code: string;
  deviceId: string;
  /** Weekday offsets from Monday (0-6) of the lifter's training days. */
  trainDays: number[];
}

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

// Both categories use the same browser subscription. Never unsubscribe it when
// turning one category off. Only a tap is allowed to prompt for permission.
export async function phoneSubscription(mode: 'check' | 'repair' | 'enable'): Promise<PushSubscription | null> {
  const key = readVapidKey();
  if (!key) throw new Error('Push is not configured in this build.');
  if (mode === 'enable' && Notification.permission === 'default') await Notification.requestPermission();
  if (Notification.permission !== 'granted') {
    if (mode === 'check') return null;
    throw new Error('Allow notifications for J&T in your phone settings.');
  }
  let timeout: number | undefined;
  try {
    const manager = await Promise.race([
      navigator.serviceWorker.ready.then(r => r.pushManager),
      new Promise<never>((_, reject) => {
        timeout = window.setTimeout(() => reject(new Error('Open J&T online to finish setting up notifications.')), 10_000);
      }),
    ]);
    const subscription = await manager.getSubscription();
    if (subscription || mode === 'check') return subscription;
    return await manager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) as BufferSource });
  } finally { window.clearTimeout(timeout); }
}

export async function saveSubscription(ctx: PushContext, settings: PushSettings, subscription: PushSubscription, fetchImpl: typeof fetch = fetch) {
  if (ctx.current && !ctx.current()) throw new Error('Partner link changed.');
  await callPush(ctx.config, {
    action: 'save', code: ctx.code, device: ctx.deviceId, subscription: subscription.toJSON(),
    settings: { tz: timeZone(), reminderTime: settings.reminderTime, trainDays: ctx.trainDays, prefs: settings.prefs },
  }, fetchImpl, ctx.signal);
}

export async function checkPartnerRegistration(ctx: PushContext, local: PushSettings) {
  if (pushSupport() !== 'ready' || Notification.permission !== 'granted') return { settings: local, connected: false };
  const subscription = await phoneSubscription(local.enabled ? 'repair' : 'check');
  if (!subscription || (ctx.current && !ctx.current())) return { settings: local, connected: false };
  const result = await callPush(ctx.config, {
    action: 'status', code: ctx.code, device: ctx.deviceId, endpoint: subscription.endpoint, keys: subscription.toJSON().keys,
  }, fetch, ctx.signal);
  if (!result.registered && !local.enabled) return { settings: local, connected: false };
  // An existing, verified endpoint can also restore choices if local preferences were lost.
  const settings = local.enabled ? local : {
    enabled: true, reminderTime: result.reminderTime ?? local.reminderTime,
    prefs: { ...local.prefs, ...result.prefs },
  };
  if (!result.registered || result.refreshKeys || result.tz !== timeZone() || result.trainDays?.join() !== ctx.trainDays.join() ||
      result.reminderTime !== settings.reminderTime ||
      Object.entries(settings.prefs).some(([k, v]) => result.prefs?.[k as keyof PushPrefs] !== v)) {
    await saveSubscription(ctx, settings, subscription);
  }
  return { settings, connected: true };
}

export async function disablePush(ctx: Pick<PushContext, 'config' | 'code' | 'deviceId'>, fetchImpl: typeof fetch = fetch): Promise<void> {
  await callPush(ctx.config, { action: 'delete', code: ctx.code, device: ctx.deviceId }, fetchImpl);
}

export async function testPartnerPush(ctx: PushContext) {
  const subscription = await phoneSubscription('check');
  if (!subscription || (ctx.current && !ctx.current())) return 'missing';
  const result = await callPush(ctx.config, { action: 'test', code: ctx.code, device: ctx.deviceId, endpoint: subscription.endpoint }, fetch, ctx.signal);
  return result.status;
}

export type PartnerEvent = 'trained' | 'pr' | 'badge' | 'taunt';

/** Tells your partner's phone something happened. Fire and forget: it must never get in the way of the workout. */
export function notifyPartner(
  config: CloudConfig | null,
  code: string | null,
  deviceId: string,
  kind: PartnerEvent,
  detail?: string,
  fetchImpl: typeof fetch = fetch,
): void {
  if (!config || !code) return;
  void callPush(config, { action: 'notify', code, device: deviceId, kind, detail: detail?.slice(0, 40) }, fetchImpl).catch(() => undefined);
}
