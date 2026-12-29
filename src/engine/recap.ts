import type { WorkoutSession } from '../types';
import { computeTotalVolume, volumeInUnit } from './achievements';
import type { AgendaItem } from './schedule';
import { validCompleted } from './sessionValidity';

/** One item per program slot in weekAgenda, including same-day doubles. Weekly goal credit is separate. */
export function weeklyCompletion(slots: AgendaItem[]) {
  const regular = slots.filter(item => !item.rollover);
  const rollovers = slots.filter(item => item.rollover);
  const finished = (items: AgendaItem[]) => items.filter(item => item.status === 'completed').length;
  return {
    regular: regular.length, regularDone: finished(regular),
    rollovers: rollovers.length, rolloversDone: finished(rollovers),
  };
}

export interface RecapProgression {
  previousAt: number;
  /** Rounded total volumes in the current session's unit, oldest first and including this session. */
  volumes: number[];
}

// Different rep schemes change training volume by design. The comparison measures workload.
// Include logged extras and equipment conventions, so a swap or per-hand load can't distort the comparison.
function movements(session: WorkoutSession) {
  return session.exercises
    .filter(ex => ex.sets.some(set => set.completed))
    .map(ex => JSON.stringify([ex.exerciseId, ex.loadNotation ?? 'unspecified']))
    .sort();
}

export function recapProgression(current: WorkoutSession, history: WorkoutSession[]): RecapProgression | undefined {
  if (!validCompleted(current) || current.isEditingCompleted) return;
  const custom = current.workoutKind === 'custom';
  if (custom && !current.customTemplateId) return;
  const pattern = movements(current);
  if (!pattern.length) return;
  const prior = history.filter(row =>
    row.profileId === current.profileId && row.sessionId !== current.sessionId &&
    validCompleted(row) && !row.isEditingCompleted && row.completedTime! > 0 && row.completedTime! < current.completedTime! &&
    (custom
      ? row.workoutKind === 'custom' && row.customTemplateId === current.customTemplateId
      : row.workoutKind !== 'custom' && row.day === current.day)
  ).sort((a, b) => b.completedTime! - a.completedTime!);
  const matches = new Map<string, WorkoutSession>();
  for (const row of prior) {
    if (matches.has(row.sessionId)) continue;
    const other = movements(row);
    if (other.length !== pattern.length || other.some((id, i) => id !== pattern[i])) continue;
    matches.set(row.sessionId, row);
    if (matches.size === 5) break;
  }
  if (!matches.size) return;
  const sessions = [...matches.values()];
  const volumes = sessions.map(row => Math.round(volumeInUnit(row, current.settingsSnapshot.unit))).reverse();
  return { previousAt: sessions[0].completedTime!, volumes: [...volumes, computeTotalVolume(current)] };
}
