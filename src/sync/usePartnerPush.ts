import { useEffect, useMemo, useRef, useState } from 'react';
import type { UserProfile } from '../types';
import { defaultSchedule } from '../engine/schedule';
import type { CloudConfig } from './cloud';
import { checkPartnerRegistration, disablePush, loadPushSettings, phoneSubscription, pushSupport,
  readVapidKey, savePushSettingsLocal, saveSubscription, testPartnerPush, type PushSettings } from './push';
import { flushWorkoutAlerts } from './workoutAlerts';

type Message = { text: string; error?: boolean };

export function usePartnerPush(config: CloudConfig | null, code: string | null, deviceId: string, profile?: UserProfile | null) {
  const profileId = profile?.id;
  const days = profile ? (profile.schedule ?? defaultSchedule(profile)).days.join(',') : '';
  const ctx = useMemo(() => config && code && profileId
    ? { config, code, profileId, deviceId, trainDays: days.split(',').map(Number) } : null,
    [config, code, deviceId, profileId, days]);
  const [settings, setSettings] = useState(loadPushSettings);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const active = useRef(false);
  const epoch = useRef(0);
  const configured = Boolean(config && readVapidKey());

  const remember = (next: PushSettings, ready: boolean) => {
    setSettings(next);
    setConnected(ready);
    savePushSettingsLocal(next);
  };

  useEffect(() => {
    const id = ++epoch.current;
    active.current = false;
    setBusy(false);
    setSettings(loadPushSettings());
    setConnected(false);
    setMessage(null);
    if (!ctx) return;
    async function refresh() {
      if (!ctx || document.hidden) return;
      void flushWorkoutAlerts(ctx);
      if (!configured || active.current) return;
      active.current = true;
      setBusy(true);
      try {
        const result = await checkPartnerRegistration(ctx, loadPushSettings());
        if (id === epoch.current) {
          remember(result.settings, result.connected);
          setMessage(null);
        }
      } catch {
        if (id === epoch.current) {
          setConnected(false);
          setMessage({ text: 'Could not verify this phone. Check your connection and try again.', error: true });
        }
      } finally {
        if (id === epoch.current) { active.current = false; setBusy(false); }
      }
    }
    void refresh();
    const retry = window.setInterval(() => { if (!document.hidden) void flushWorkoutAlerts(ctx); }, 60_000);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      ++epoch.current;
      window.clearInterval(retry);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [ctx, configured]);

  const run = async (action: 'save' | 'test', next = settings) => {
    if (!ctx || active.current) return;
    const id = epoch.current;
    active.current = true;
    setBusy(true);
    setMessage(null);
    try {
      if (action === 'test') {
        const status = await testPartnerPush(ctx);
        if (id !== epoch.current) return;
        if (status === 'accepted') {
          setMessage({ text: 'Push service accepted the test. Look for a J&T notification on this phone.' });
        } else if (status === 'limited') {
          setMessage({ text: 'Wait 30 seconds between tests.' });
        } else {
          if (status === 'expired' || status === 'missing') setConnected(false);
          setMessage({ text: 'The test did not send. Reconnect notifications or try again.', error: true });
        }
        return;
      }
      if (next.enabled) {
        const subscription = await phoneSubscription(connected ? 'repair' : 'enable');
        if (id !== epoch.current) return;
        if (!subscription) throw new Error('Reconnect notifications on this phone.');
        await saveSubscription(ctx, next, subscription);
      } else {
        await disablePush(ctx);
      }
      if (id === epoch.current) remember(next, next.enabled);
    } catch (e) {
      if (id === epoch.current) setMessage({ text: (e as Error).message, error: true });
    } finally {
      if (id === epoch.current) { active.current = false; setBusy(false); }
    }
  };

  return { configured, linked: Boolean(ctx), support: pushSupport(), busy, settings, connected, message,
    update: (next: PushSettings) => void run('save', next), test: () => void run('test') };
}
