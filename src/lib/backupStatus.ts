import type { RunSession, WorkoutSession } from '../types';
import { countsTowardStats } from '../engine/sessionValidity';

const KEY = 'jnt2_last_backup_at';
const REVISION = 'jnt2_last_backup_revision';
const SNOOZE_KEY = 'jnt2_backup_nudge_until';

export const BACKUP_AFTER_DAYS = 14;
export const BACKUP_AFTER_SESSIONS = 8;
/** A person who has never exported is asked once they have a little history worth protecting. */
export const FIRST_BACKUP_AFTER_SESSIONS = 4;

export function lastBackupAt(): number | null {
  try { const value = Number(localStorage.getItem(KEY)); return value > 0 ? value : null; } catch { return null; }
}
export function recordBackup(at = Date.now(), revision = ''): void {
  try {
    localStorage.setItem(KEY, String(at));
    localStorage.setItem(REVISION, revision);
    localStorage.removeItem(SNOOZE_KEY);
  } catch { /* the reminder just repeats */ }
}
export function snoozeBackupNudge(days = 3, now = Date.now()): void {
  try { localStorage.setItem(SNOOZE_KEY, String(now + days * 86_400_000)); } catch { /* ignore */ }
}
const snoozedUntil = (): number => { try { return Number(localStorage.getItem(SNOOZE_KEY)) || 0; } catch { return 0; } };

/** Whether to nudge: enough new work since the last backup, or a long time with something new to protect. */
export function backupDue(history: WorkoutSession[], last: number | null, now = Date.now(), snoozed = snoozedUntil(),
  runs: RunSession[] = [], revision?: string): boolean {
  if (snoozed > now) return false;
  const threshold = last === null ? FIRST_BACKUP_AFTER_SESSIONS : BACKUP_AFTER_SESSIONS;
  let since = 0;
  for (const session of history) {
    if (last !== null && Math.max(session.completedTime ?? 0, session.updatedTime ?? 0) <= last) continue;
    if (countsTowardStats(session) && ++since >= threshold) return true;
  }
  for (const run of runs) {
    if (last !== null && Math.max(run.updatedTime, run.createdTime, run.startTime) <= last) continue;
    if (++since >= threshold) return true;
  }
  if (last === null || now - last <= BACKUP_AFTER_DAYS * 86_400_000) return false;
  if (since > 0) return true;
  if (revision) {
    try {
      const exported = localStorage.getItem(REVISION);
      return exported === null ? Number(revision.split(':')[0]) > last : exported !== revision;
    } catch { /* reminders are optional */ }
  }
  return false;
}
