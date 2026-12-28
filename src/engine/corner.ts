import { addDays, isDateKey } from './schedule';
import type { UserProfile, WorkoutSession } from '../types';

interface Reading { day: string; value: number }
export interface CornerSummary {
  day: string;
  demo: boolean;
  sleep?: Reading & { score?: number };
  resting?: Reading;
  hrv: Reading[];
  miles?: number;
  workload?: number;
  activities: number;
  rated: number;
  plans: { day: string; sport: string; time: string; minutes: number }[];
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const range = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const run = /^(?:(?:trail|treadmill|indoor|track|ultra|street|virtual|road)_)?(?:run|running)$/i;

/** Read Corner's JSON export. Project only visible measurements and generic activity labels.
 * Never retain the export, account information, source identifiers, locations or notes. */
export function readCorner(data: unknown): CornerSummary {
  if (!record(data) || !record(data.units) || !record(data.weekly) || !isDateKey(data.weekly.day)
    || !['Private', 'SYNTHETIC DEMO'].includes(String(data.environment))
    || data.units.sleep !== 'h' || data.units.distance !== 'mi' || data.units.hrv !== 'ms' || data.units.rhr !== 'bpm'
    || !Array.isArray(data.records) || data.records.length > 200000) throw new Error('Choose the JSON export from Corner settings.');
  const day = data.weekly.day;
  const first = addDays(day, -6);
  const last = addDays(day, 6);
  const seen = new Set<string>();
  const nights = new Map<string, number>();
  const summary: CornerSummary = { day, demo: data.environment === 'SYNTHETIC DEMO', hrv: [], activities: 0, rated: 0, plans: [] };
  for (const row of data.records) {
    if (!record(row) || !isDateKey(row.day) || row.day < first || row.day > last || typeof row.id !== 'string' || seen.has(row.id)) continue;
    seen.add(row.id);
    if (row.kind === 'plan' && row.day >= day && !row.skipped && !row.completed && range(row.minutes, 1, 1440)
      && typeof row.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(row.time)) {
      const sport = typeof row.sport === 'string' && ['BJJ', 'Muay Thai', 'Strength', 'Conditioning'].includes(row.sport) ? row.sport : 'Other';
      summary.plans.push({ day: row.day, time: row.time, sport, minutes: row.minutes });
    }
    if (row.day > day || row.source !== 'garmin') continue;
    if (row.kind === 'sleep' && range(row.sleep, .01, 24) && (!summary.sleep || row.day > summary.sleep.day
      || (row.day === summary.sleep.day && row.sleep > summary.sleep.value))) {
      summary.sleep = { day: row.day, value: row.sleep, score: range(row.score, 0, 100) ? row.score : undefined };
    }
    if (row.kind === 'daily' && range(row.rhr, 1, 260) && (!summary.resting || row.day > summary.resting.day)) {
      summary.resting = { day: row.day, value: row.rhr };
    }
    if (row.kind === 'hrv' && row.hrv_status !== 'INVALID' && range(row.hrv, 1, 1000)) nights.set(row.day, row.hrv);
    if (row.kind !== 'session') continue;
    summary.activities++;
    if (range(row.load, 0, 10000)) {
      summary.rated++;
      summary.workload = (summary.workload ?? 0) + row.load;
    }
    if (typeof row.subtype === 'string' && run.test(row.subtype) && range(row.distance, 0, 10000)) {
      summary.miles = (summary.miles ?? 0) + row.distance;
    }
  }
  summary.hrv = Array.from(nights, ([day, value]) => ({ day, value })).sort((a, b) => a.day.localeCompare(b.day));
  summary.plans.sort((a, b) => (a.day + a.time).localeCompare(b.day + b.time));
  if (!summary.sleep && !summary.resting && !summary.hrv.length && !summary.activities && !summary.plans.length)
    throw new Error('No recent Garmin measurements, activities or upcoming plans in this file.');
  return summary;
}

// The original private Corner importer recognizes the v7 envelope. Supply its
// minimum supported fields for one lifter only, separate from restorable backups.
export function cornerLifts(profile: UserProfile, history: WorkoutSession[]) {
  const sessions = history.filter(row => row.profileId === profile.id && !row.isDemo && !row.isEditingCompleted
    && !row.isSkipped && !!row.completedTime && (row.status === 'completed' || row.status === 'partial'))
    .map(({ sessionId, profileId, startTime, completedTime, updatedTime, status, workoutKind, week, day, timer, exercises }) => ({
      sessionId, profileId, startTime, completedTime, updatedTime, status, workoutKind, week, day,
      timer: timer && { runningSince: timer.runningSince, accumulatedMs: timer.accumulatedMs },
      exercises: exercises.map(({ exerciseName, loadNotation, sets }) => ({
        exerciseName, loadNotation,
        sets: sets.filter(set => set.completed).map(({ completed, actualReps, load, unit, rir, timestamp, type }) =>
          ({ completed, actualReps, load, unit, rir, timestamp, type })),
      })).filter(ex => ex.sets.length),
    })).filter(row => row.exercises.length);
  return { app: 'GZCL_Jacked_And_Tan_2_Partner_Engine', version: 7, profiles: [{ id: profile.id }], sessions };
}
