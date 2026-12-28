import { validateBackup } from '../storage/db';
import { sameStoredValue } from '../storage/sameStoredValue';
import type { BackupExportData } from '../types';

const SEEN_BUILD = 'jnt2_seen_build';
const VERIFIED_BACKUP = 'jnt2_verified_backup';
export const installedBuild = typeof __APP_BUILD__ === 'undefined' ? 'dev' : __APP_BUILD__;

const validBuild = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value);

function validTime(value: unknown, now: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= now;
}

/** The first observation is an installation baseline. Only a new running
 * build confirms a change. Checking or downloading one never advances this. */
export function observeBuild(build: string, now = Date.now()): number | null {
  if (build === 'dev' || !validBuild(build)) return null;
  try {
    let previous;
    try { previous = JSON.parse(localStorage.getItem(SEEN_BUILD) ?? 'null'); } catch { /* missing baseline */ }
    const changedAt = previous?.build === build
      ? validTime(previous.changedAt, now) ? previous.changedAt : null
      : validBuild(previous?.build) ? now : null;
    if (previous?.build !== build) localStorage.setItem(SEEN_BUILD, JSON.stringify({ build, changedAt }));
    return changedAt;
  } catch { return null; }
}

/** An absent, malformed or unreachable manifest can never establish that a
 * running build is current. Do not follow redirects to another host. */
export async function serverBuild(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetchImpl('./version.json?t=' + Date.now(), {
      cache: 'no-store', credentials: 'omit', mode: 'same-origin', redirect: 'error', signal: controller.signal,
    });
    if (!response.ok) return null;
    const manifest: unknown = await response.json();
    if (manifest && typeof manifest === 'object' && 'build' in manifest && validBuild(manifest.build)) return manifest.build;
    return null;
  } catch { return null; }
  finally { clearTimeout(timeout); }
}

export type OfflineState = 'checking' | 'ready' | 'incomplete' | 'different' | 'unavailable' | 'unknown';

export function offlineState(reply: unknown, build: string): OfflineState {
  if (!reply || typeof reply !== 'object' || !('build' in reply) || !validBuild(reply.build)
    || !('total' in reply) || typeof reply.total !== 'number' || !Number.isSafeInteger(reply.total) || reply.total <= 0
    || !('missing' in reply) || typeof reply.missing !== 'number' || !Number.isSafeInteger(reply.missing)
    || reply.missing < 0 || reply.missing > reply.total) return 'unknown';
  if (reply.build !== build) return 'different';
  return reply.missing ? 'incomplete' : 'ready';
}

export async function checkOffline(): Promise<OfflineState> {
  try {
    const worker = navigator.serviceWorker?.controller;
    if (!worker) return 'unavailable';
    const channel = new MessageChannel();
    return await new Promise<OfflineState>(resolve => {
      const finish = (result: OfflineState) => {
        clearTimeout(timeout);
        channel.port1.close();
        resolve(result);
      };
      const timeout = setTimeout(() => finish('unknown'), 4_000);
      channel.port1.onmessage = event => finish(offlineState(event.data, installedBuild));
      try { worker.postMessage({ type: 'CHECK_OFFLINE' }, [channel.port2]); }
      catch { finish('unknown'); }
    });
  } catch { return 'unknown'; }
}

export function storageUsage(estimate?: StorageEstimate): number | null {
  const { usage, quota } = estimate ?? {};
  if (usage == null || !Number.isFinite(usage) || usage < 0 || quota == null || !Number.isFinite(quota) || quota <= 0) return null;
  return Math.min(100, Math.ceil(100 * usage / quota));
}

export type BackupCheck =
  | { kind: 'error'; message: string }
  | { kind: 'different' | 'match'; fileTime: number; profiles: number; workouts: number; drafts: number; runs: number };

/** The export routine takes a read-only, validated snapshot of all committed
 * collections. No verifier is permitted to call the import or undo paths. */
export async function checkBackup(text: string, readSnapshot: () => Promise<string>): Promise<BackupCheck> {
  let file: BackupExportData;
  try {
    const validated = validateBackup(JSON.parse(text));
    if (!validated.ok) return { kind: 'error', message: validated.message };
    file = validated.data;
  } catch { return { kind: 'error', message: 'Choose a complete J&T backup file.' }; }
  try {
    const local = JSON.parse(await readSnapshot()) as BackupExportData;
    const same = (['profiles', 'sessions', 'activeSessions', 'runs'] as const)
      .every(key => sameStoredValue(file[key], local[key]));
    return {
      kind: same ? 'match' : 'different',
      fileTime: file.timestamp,
      profiles: file.profiles.length, workouts: file.sessions.length, drafts: file.activeSessions.length, runs: file.runs.length,
    };
  } catch {
    return { kind: 'error', message: 'File validation passed. Current records could not be read for comparison.' };
  }
}

export function lastVerifiedBackup(now = Date.now()): number | null {
  try {
    const value = Number(localStorage.getItem(VERIFIED_BACKUP));
    return validTime(value, now) ? value : null;
  } catch { return null; }
}

export function recordVerification(result: BackupCheck, now = Date.now()): number | null {
  if (result.kind !== 'match') return null;
  try { localStorage.setItem(VERIFIED_BACKUP, String(now)); } catch { /* show this check in memory */ }
  return now;
}
