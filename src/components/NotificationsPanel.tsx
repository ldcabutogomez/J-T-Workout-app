import { SettingsSection } from './SettingsSections';
import { Bell } from 'lucide-react';
import type { PushPrefs } from '../sync/push';
import type { usePartnerPush } from '../sync/usePartnerPush';

const PREF_LABELS: { key: keyof PushPrefs; label: string; hint: string }[] = [
  { key: 'partner', label: 'Partner trained', hint: 'Every completed workout, even when your partner keeps it off Activity.' },
  { key: 'plans', label: 'Training invitations and updates', hint: 'When your partner invites you, accepts, suggests another time or cancels.' },
  { key: 'shoutouts', label: 'PRs and badges', hint: 'When your partner hits a PR or unlocks a badge.' },
  { key: 'taunts', label: 'Taunts', hint: 'When your partner sends you one.' },
  { key: 'reminder', label: 'Workout reminder', hint: 'At your chosen time on training days, if you have not trained yet.' },
  { key: 'streak', label: 'Goal at risk', hint: 'An evening heads-up when your weekly goal is slipping.' },
  { key: 'nudge', label: 'Friendly nudge', hint: 'A warm note after a couple of days off.' },
];

/** The Notifications section of Settings. Hidden entirely unless sync and the push key are configured. */
export function NotificationsPanel({ push }: { push: ReturnType<typeof usePartnerPush> }) {
  const { support, linked, settings, connected, busy, update, test, message } = push;
  if (!push.configured) return null;
  return (
    <SettingsSection id="notifications" title="Notifications" icon={<Bell size={19} aria-hidden />}>
      {!linked ? (
        <p className="text-xs text-muted">Link with your partner on the Together tab first. Notifications go between your two phones.</p>
      ) : support === 'needs-install' ? (
        <p className="text-xs text-muted">On iPhone, add this app to your Home Screen first (Share, then Add to Home Screen), then open it from there to turn notifications on. Needs iOS 16.4 or later.</p>
      ) : support === 'unsupported' ? (
        <p className="text-xs text-muted">This browser can't receive notifications.</p>
      ) : support === 'denied' ? (
        <p className="text-xs text-muted">Notifications are blocked for this app. Allow them in your phone's settings, then come back.</p>
      ) : (
        <>
          <p className="text-sm font-bold" role="status">
            {busy ? 'Checking this phone…' : connected ? 'This phone is registered' : settings.enabled ? 'Reconnect this phone' : 'Partner notifications are off'}
          </p>
          <p className="text-xs text-muted">Workout alerts go directly between paired phones. Manage likes and comments in Activity.</p>
          {!connected && <button type="button" disabled={busy} onClick={() => update({ ...settings, enabled: true })} className="btn-primary w-full">
            {settings.enabled ? 'Reconnect notifications' : 'Turn on notifications'}
          </button>}
          {settings.enabled && (
            <>
              {connected && <button type="button" disabled={busy} onClick={test} className="btn-secondary w-full">Test notification on this phone</button>}
              <button type="button" disabled={busy} onClick={() => update({ ...settings, enabled: false })} className="btn-secondary w-full">Turn off partner notifications</button>
            </>
          )}
          {message && <p role="status" className={`text-xs ${message.error ? 'text-bad' : 'text-ok'}`}>{message.text}</p>}
          {connected && (
            <fieldset disabled={busy} className="space-y-3 min-w-0">
              <label className="block text-xs uppercase font-bold text-muted">
                Reminder time
                <input type="time" value={settings.reminderTime} onChange={(event) => event.target.value && update({ ...settings, reminderTime: event.target.value })} className="block w-full mt-1 min-h-11 bg-paper border border-line rounded-xl px-3 text-sm normal-case text-ink" />
              </label>
              <div className="space-y-2">
                {PREF_LABELS.map((item) => (
                  <label key={item.key} className="flex min-h-11 items-center justify-between gap-3">
                    <span><strong className="block text-sm text-ink">{item.label}</strong><span className="block text-xs text-muted">{item.hint}</span></span>
                    <input type="checkbox" checked={settings.prefs[item.key]} onChange={(event) => update({ ...settings, prefs: { ...settings.prefs, [item.key]: event.target.checked } })} className="h-5 w-5 shrink-0 accent-[var(--color-accent)]" />
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted">Reminders use your training days and this phone's time zone, and never arrive before 7 am or after 10 pm. At most one scheduled notification a day.</p>
            </fieldset>
          )}
        </>
      )}
    </SettingsSection>
  );
}
