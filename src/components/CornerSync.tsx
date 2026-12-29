import { SettingsSection } from './SettingsSections';
import { useEffect, useState, useRef } from 'react';
import type { WorkoutSession, RunSession, UserProfile } from '../types';
import { dbService } from '../storage/db';
import {
  connection,
  CornerError,
  DeviceView,
  ownerFor,
  pair,
  parseInvite,
  selectHistory,
  transfer,
} from '../lib/cornerDirect';

type View = { profile: string; device?: DeviceView; message: string; busy?: boolean };

function describe(error: unknown) {
  if (error instanceof CornerError) {
    if (error.status === 401) return 'Connection expired or revoked. Get a new pairing code in Corner.';
    if (error.status === 403) return 'Check the app address and the clock on this phone.';
    if (error.status === 409) return 'Check the selected lifter. Corner is already bound to a profile.';
  }
  return 'Could not reach Corner. Check Tailscale, the host and local network permission.';
}

// Mount in the app, not just Settings. Workout, run, import and edit commits refresh these arrays.
export function useCorner(profile: UserProfile | null, history: WorkoutSession[], runs: RunSession[], ready: boolean) {
  const id = profile?.id;
  const [view, set] = useState<View>();
  const [trigger, retry] = useState(0);
  const requested = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!id || !ready) return;
    let alive = true,
      running = false,
      again = false,
      force = requested.current === id,
      failures = 0,
      timer: number | undefined;
    function publish(message: string, device?: DeviceView, busy = false) {
      if (alive) set({ profile: id!, message, device, busy });
    }
    async function sync() {
      if (!alive || !id || document.hidden) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      clearTimeout(timer);
      let device: Awaited<ReturnType<typeof connection>>;
      try {
        const owner = await ownerFor(id);
        device = await connection(owner);
        if (!device) {
          publish('');
          return;
        }
        if (device.revoked) {
          publish('Revoked in Corner. Get a new pairing code.', device);
          return;
        }
        if (device.paused) {
          publish('Paused on this phone.', device);
          return;
        }
        if (!navigator.onLine) throw Error('offline');
        publish('Checking saved workouts…', device, true);
        const [saved, logged] = await Promise.all([
          dbService.getSessionHistory(id, false),
          dbService.getRunHistory(id),
        ]);
        if (!alive) return;
        const data = await selectHistory(id, saved, logged);
        const result = await transfer(
          device,
          data,
          () => alive,
          (n) => publish(n + ' left to sync', device, true),
          force,
        );
        if (force && id === requested.current) requested.current = undefined;
        force = false;
        if (!alive) return;
        device = await connection(owner);
        failures = 0;
        if (!device || device.paused) {
          publish(device ? 'Paused on this phone.' : '', device);
          return;
        }
        publish(
          (result.failed
            ? result.failed + ' need attention. Check workout dates or edits.'
            : result.confirmed
              ? 'Synced · ' + result.count + ' workouts and runs'
              : 'No changes since last confirmation') +
            (result.pending ? ' · Review overlaps in Corner.' : '') +
            (result.older ? ' · Corner kept newer edits.' : ''),
          device,
        );
      } catch (error) {
        if (!alive) return;
        if (!device) {
          publish('Device storage unavailable. Reopen the app to retry.');
          return;
        }
        if (error instanceof CornerError && error.status === 401) {
          const key = device.id;
          await connection(device.owner, (d) => (d?.id === key ? { ...d, revoked: true } : d)).catch(() => {});
          publish(describe(error), { ...device, revoked: true });
        } else {
          publish('Sync pending · ' + describe(error) + ' Will retry automatically.', device);
          timer = window.setTimeout(sync, Math.min(300000, 15000 * 2 ** failures++));
        }
      } finally {
        running = false;
        if (alive && again) {
          again = false;
          void sync();
        }
      }
    }
    void sync();
    window.addEventListener('online', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      alive = false;
      clearTimeout(timer);
      window.removeEventListener('online', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [id, history, runs, ready, trigger]);
  return profile && view && view.profile === id ? (
    <CornerPanel
      key={id}
      profile={profile}
      view={view}
      refresh={(force = false) => {
        requested.current = force ? id : undefined;
        retry((n) => n + 1);
      }}
    />
  ) : null;
}

function CornerPanel({
  profile,
  view,
  refresh,
}: {
  profile: UserProfile;
  view: View;
  refresh: (force?: boolean) => void;
}) {
  const [open, show] = useState(false),
    [value, input] = useState(''),
    [error, fail] = useState(''),
    [busy, set] = useState(false);
  const invite = parseInvite(value);
  const device = view.device;
  async function act(fn: () => Promise<void>) {
    if (busy) return;
    set(true);
    fail('');
    try {
      await fn();
      refresh();
    } catch (e) {
      fail(describe(e));
    } finally {
      set(false);
    }
  }
  return (
    <SettingsSection id="corner" title="Corner">
      <p className="text-sm text-ink-2">
        Automatically send {profile.name}’s past and future lifts, completed sets in partial workouts and runs to your
        private dashboard. Notes, drafts and other lifters stay here.
      </p>
      {view.message && (
        <p role="status" className="text-sm font-semibold">
          {view.message}
        </p>
      )}
      {device?.at && <p className="text-xs text-muted">Last confirmed {new Date(device.at).toLocaleString()}</p>}
      {device && !device.revoked ? (
        <div className="space-y-2">
          <p className="text-xs break-all">{device.origin}</p>
          <button
            type="button"
            className="btn-secondary w-full"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const owner = await ownerFor(profile.id);
                await connection(owner, (current) => (current ? { ...current, paused: !device.paused } : current));
              })
            }
          >
            {device.paused ? 'Resume sync' : 'Pause sync'}
          </button>
          {!device.paused && (
            <button
              type="button"
              className="btn-secondary w-full"
              disabled={busy || view.busy}
              onClick={() => refresh(true)}
            >
              Sync now
            </button>
          )}
          <button
            type="button"
            className="btn-secondary w-full"
            disabled={busy}
            onClick={() => {
              if (
                confirm(
                  'Forget the connection on this device? Revoke the pairing in Corner too. Your saved workouts stay in both apps.',
                )
              )
                void act(async () => {
                  await connection(await ownerFor(profile.id), () => undefined);
                });
            }}
          >
            Forget this connection
          </button>
        </div>
      ) : open ? (
        <div className="space-y-3">
          <p className="text-sm">
            With Tailscale on, open Corner → Training → J&amp;T 2.0. Copy a fresh pairing code. Only use a code from
            your own dashboard.
          </p>
          <label className="block text-sm font-semibold">
            Corner pairing code
            <input
              className="mt-1 w-full rounded-xl bg-sunk px-3 py-3 text-base text-ink"
              aria-label="Corner pairing code"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={value}
              maxLength={600}
              onChange={(e) => {
                input(e.target.value);
                fail('');
              }}
            />
          </label>
          {invite ? (
            <p className="text-sm break-all">
              Check your private address before pairing {profile.name} with <strong>{invite.origin}</strong>
            </p>
          ) : value ? (
            <p role="alert">Copy the full code from Corner.</p>
          ) : null}
          <button
            type="button"
            className="btn-primary w-full"
            disabled={!invite || busy}
            onClick={() =>
              invite &&
              void act(async () => {
                await pair(profile.id, invite);
                input('');
                show(false);
              })
            }
          >
            {busy ? 'Pairing…' : 'Pair and sync'}
          </button>
          <button
            type="button"
            className="btn-secondary w-full"
            disabled={busy}
            onClick={() => {
              show(false);
              input('');
              fail('');
            }}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" className="btn-secondary w-full" onClick={() => show(true)}>
          Connect to Corner
        </button>
      )}
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
    </SettingsSection>
  );
}
