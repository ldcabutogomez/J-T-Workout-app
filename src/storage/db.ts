import { privateEntries, importWarning } from './privateInputs';
import { sameStoredValue } from './sameStoredValue';
import { hasImportCopy, withBackupStore, type BackupRows } from './backupStore';
import { RECOVERY_STORE, commitRecovery, discardPreview, hasUndo, stageRecovery, type RecoveryPreview } from './realignment';
import { validAccessoryPlans } from '../program/lowerAccessories';
import type { BackupExportData, CustomWorkoutTemplate, LoggedExercise, LoggedSet, RunSession, UserProfile, WorkoutSession } from '../types';
import { isValidAvatar } from '../lib/avatar';
import { isColorTheme } from '../lib/theme';
import { isValidSchedule } from '../engine/schedule';
import { cycleOf, profileCycleId } from '../engine/cycles';
import { allRequiredSetsLogged, nextProgramPosition } from '../engine/sessionEngine';
import { validSupersets } from '../engine/supersets';
import { BACKUP_APP, SCHEMA_VERSION, migrateBackup, sanitizeProfile } from './schema';

const DEFAULT_DB_NAME = 'JackedAndTan2_LocalDB';
const DB_VERSION = 5;
const STORES = ['profiles', 'sessions', 'activeSessions', 'demoSessions', 'runs'] as const;

type ImportStrategy = 'reject-duplicates' | 'replace-all';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function oneOf(value: unknown, allowed: string[]): boolean {
  return typeof value === 'string' && allowed.includes(value);
}

const TM_KEYS = new Set(['squat', 'bench', 'deadlift', 'ohp', 'front_squat']);

function validateTmRecord(candidate: unknown): boolean {
  return isObject(candidate) && Object.entries(candidate).every(([key, value]) =>
    TM_KEYS.has(key) && finiteNonNegative(value),
  );
}

function validateVariationMaxes(value: unknown): boolean {
  return value === undefined || (isObject(value) && Object.values(value).every(tm => finiteNonNegative(tm) && Number(tm) > 0));
}

function validateSourceRefs(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every((item) =>
    isObject(item)
    && (item.sheet === 'J&T2.0' || item.sheet === 'J&T2.0 KGS')
    && Array.isArray(item.ranges)
    && item.ranges.length > 0
    && item.ranges.every((range) => typeof range === 'string' && /^[A-Z]+\d+(?::[A-Z]+\d+)?$/.test(range)),
  );
}

function validateSet(value: unknown): value is LoggedSet {
  if (!isObject(value)) return false;
  const completedValues = value.completed ? value.actualReps !== null && value.load !== null : value.actualReps === null;
  return typeof value.setId === 'string' && value.setId.length > 0
    && oneOf(value.type, ['rm_target', 'backoff', 'straight', 'mrs', 'test'])
    && Number.isInteger(value.prescribedReps) && Number(value.prescribedReps) >= 0
    && (value.actualReps === null || (Number.isInteger(value.actualReps) && Number(value.actualReps) >= 0))
    && (value.load === null || finiteNonNegative(value.load))
    && (value.unit === 'lb' || value.unit === 'kg')
    && typeof value.completed === 'boolean'
    && completedValues
    && (value.timestamp === undefined || finiteNonNegative(value.timestamp))
    && (value.activeElapsedMs === undefined || finiteNonNegative(value.activeElapsedMs))
    && (value.restPartnerSlotId === undefined || (typeof value.restPartnerSlotId === 'string' && value.restPartnerSlotId.length > 0))
    && (value.rir === undefined || finiteNonNegative(value.rir))
    && (value.isAmrap === undefined || typeof value.isAmrap === 'boolean')
    && (value.userLoadOverride === undefined || typeof value.userLoadOverride === 'boolean')
    && (value.customMode === undefined || oneOf(value.customMode, ['standard', 'failure', 'drop']))
    && (value.dropGroupId === undefined || (typeof value.dropGroupId === 'string' && value.dropGroupId.length <= 100))
    && (value.dropStage === undefined || (Number.isInteger(value.dropStage) && Number(value.dropStage) >= 0 && Number(value.dropStage) <= 10));
}

function validateExercise(value: unknown): value is LoggedExercise {
  if (!isObject(value)) return false;
  return typeof value.slotId === 'string' && value.slotId.length > 0
    && typeof value.exerciseId === 'string' && value.exerciseId.length > 0
    && oneOf(value.tier, ['T1', 'T2a', 'T2b', 'T2c', 'T3a', 'T3b', 'T3c', 'T3d'])
    && (value.loadNotation === undefined || (typeof value.loadNotation === 'string'
      && ['barbell_total', 'per_dumbbell', 'machine_stack', 'cable_stack', 'added_bodyweight', 'unspecified'].includes(value.loadNotation)))
    && typeof value.exerciseName === 'string' && value.exerciseName.trim().length > 0
    && oneOf(value.status, ['work', 'rest', 'test', 'omitted'])
    && (value.userNote === undefined || (typeof value.userNote === 'string' && value.userNote.length <= 500))
    && (value.manualLoadDecisionPending === undefined || typeof value.manualLoadDecisionPending === 'boolean')
    && (value.manualBackoffLoad === undefined || finiteNonNegative(value.manualBackoffLoad))
    && (value.achievedRMWeight === undefined || finiteNonNegative(value.achievedRMWeight))
    && (value.achievedRMReps === undefined || (Number.isInteger(value.achievedRMReps) && Number(value.achievedRMReps) >= 0))
    && (value.warmupsDone === undefined || (Array.isArray(value.warmupsDone) && value.warmupsDone.every(id => typeof id === 'string')))
    && Array.isArray(value.sets)
    && value.sets.every(validateSet)
    && uniqueIds(value.sets as LoggedSet[], (item) => item.setId)
    && validateExtraShape(value)
    // An exercise the lifter added has no workbook cell to point at; program exercises always do.
    && (value.isExtra === true ? Array.isArray(value.sourceRefs) && value.sourceRefs.length === 0 : validateSourceRefs(value.sourceRefs));
}

/** `isExtra` is only ever `true`. An extra uses the `extra-` slot id (so it can't collide with a program slot) and straight sets only. */
function validateExtraShape(value: Record<string, unknown>): boolean {
  if (typeof value.slotId !== 'string') return false;
  if (value.isExtra === undefined) return !value.slotId.startsWith('extra-');
  return value.isExtra === true
    && value.slotId.startsWith('extra-')
    && value.status === 'work'
    && (value.sets as Array<{ type?: unknown }>).every((set) => set.type === 'straight');
}

function validateSettingsSnapshot(value: unknown): boolean {
  if (!isObject(value)) return false;
  return (value.unit === 'lb' || value.unit === 'kg')
    && finiteNonNegative(value.equipmentIncrement) && Number(value.equipmentIncrement) > 0
    && finiteNonNegative(value.barbellWeight)
    && validateTmRecord(value.trainingMaxes)
    && validateVariationMaxes(value.variationTrainingMaxes)
    && (value.block2ConfirmedTMs === undefined || validateTmRecord(value.block2ConfirmedTMs))
    && (value.exerciseSwaps === undefined || validateStringRecord(value.exerciseSwaps));
}

function validateLoadBasis(value: unknown): boolean {
  if (!isObject(value) || typeof value.kind !== 'string') return false;
  if (value.kind === 'user_selected') return true;
  if (value.kind === 'achieved_rm') return typeof value.slotId === 'string' && value.slotId.length > 0;
  return value.kind === 'training_max'
    && typeof value.key === 'string' && TM_KEYS.has(value.key)
    && (value.block === 1 || value.block === 2);
}

function validateProgramSet(value: unknown): boolean {
  if (!isObject(value)) return false;
  return Number.isInteger(value.setNumber) && Number(value.setNumber) > 0
    && oneOf(value.type, ['rm_target', 'backoff', 'straight', 'mrs', 'test'])
    && Number.isInteger(value.prescribedReps) && Number(value.prescribedReps) >= 0
    && validateLoadBasis(value.loadBasis)
    && (value.percentage === undefined || (typeof value.percentage === 'number' && value.percentage > 0 && value.percentage <= 1))
    && validateSourceRefs(value.sourceRefs);
}

function validatePrescriptionExercise(value: unknown, week: number, day: number): boolean {
  if (!isObject(value)) return false;
  return typeof value.slotId === 'string' && value.slotId.length > 0
    && typeof value.exerciseId === 'string' && value.exerciseId.length > 0
    && value.week === week && value.day === day
    && oneOf(value.tier, ['T1', 'T2a', 'T2b', 'T2c', 'T3a', 'T3b', 'T3c', 'T3d'])
    && typeof value.exerciseName === 'string' && value.exerciseName.trim().length > 0
    && oneOf(value.status, ['work', 'rest', 'test', 'omitted'])
    && oneOf(value.setType, ['rm_backoff', 'straight', 'mrs', 'test', 'rest', 'omitted'])
    && Number.isInteger(value.setCount) && Number(value.setCount) >= 0
    && (value.repTarget === null || (Number.isInteger(value.repTarget) && Number(value.repTarget) >= 0))
    && Array.isArray(value.prescribedSets)
    && value.prescribedSets.length === value.setCount
    && value.prescribedSets.every(validateProgramSet)
    && validateSourceRefs(value.sourceRefs);
}

function validatePrescriptionSnapshot(value: unknown, week: number, day: number): boolean {
  if (!isObject(value)) return false;
  return value.week === week
    && value.dayNumber === day
    && typeof value.title === 'string'
    && Array.isArray(value.exercises)
    && value.exercises.every((item) => validatePrescriptionExercise(item, week, day))
    && uniqueIds(value.exercises as Array<{ slotId: string }>, (item) => item.slotId)
    && validateSourceRefs(value.sourceRefs);
}

function validateSession(value: unknown, profileIds: Set<string>): value is WorkoutSession {
  if (!isObject(value)) return false;
  return typeof value.sessionId === 'string' && value.sessionId.trim().length > 0
    && (value.rollover === undefined || (typeof value.rollover === 'boolean' && value.workoutKind !== 'custom'))
    && (value.workoutKind === undefined || value.workoutKind === 'program' || value.workoutKind === 'custom')
    && (value.customName === undefined || (typeof value.customName === 'string' && value.customName.trim().length > 0 && value.customName.length <= 60))
    && (value.customTemplateId === undefined || (typeof value.customTemplateId === 'string' && value.customTemplateId.length <= 100))
    && typeof value.profileId === 'string'
    && (value.note === undefined || (typeof value.note === 'string' && value.note.length <= 500))
    && (value.cycleId === undefined || (typeof value.cycleId === 'string' && /^c[1-9][0-9]{0,2}$/.test(value.cycleId)))
    && profileIds.has(value.profileId)
    && Number.isInteger(value.week) && Number(value.week) >= 1 && Number(value.week) <= 12
    && Number.isInteger(value.day) && Number(value.day) >= 1 && Number(value.day) <= 4
    && finiteNonNegative(value.startTime)
    && finiteNonNegative(value.updatedTime)
    && (value.completedTime === undefined || finiteNonNegative(value.completedTime))
    && (value.advancedAt === undefined || finiteNonNegative(value.advancedAt))
    && (value.isEditingCompleted === undefined || typeof value.isEditingCompleted === 'boolean')
    && (value.isDemo === undefined || typeof value.isDemo === 'boolean')
    && (value.timer === undefined || (isObject(value.timer)
      && finiteNonNegative(value.timer.accumulatedMs)
      && (value.timer.pausedRestMs === undefined || (value.timer.runningSince === null && finiteNonNegative(value.timer.pausedRestMs)))
      && (value.timer.pausedSlotId === undefined || (value.timer.runningSince === null && typeof value.timer.pausedSlotId === 'string'))
      && (value.timer.runningSince === null || finiteNonNegative(value.timer.runningSince))))
    && oneOf(value.status, ['active', 'partial', 'completed', 'skipped'])
    && typeof value.isPartial === 'boolean'
    && typeof value.isSkipped === 'boolean'
    && validatePrescriptionSnapshot(value.prescriptionSnapshot, Number(value.week), Number(value.day))
    && validateSettingsSnapshot(value.settingsSnapshot)
    && Array.isArray(value.exercises)
    && value.exercises.every(validateExercise)
    && uniqueIds(value.exercises as LoggedExercise[], (item) => item.slotId)
    && validSupersets(value.supersets, value.supersetNext, value.exercises as LoggedExercise[])
    && extrasStayOutOfTheSnapshot(value);
}

/** An added exercise lives only in the logged exercises; a slot id that is also in the prescription would be a program slot. */
function extrasStayOutOfTheSnapshot(value: Record<string, unknown>): boolean {
  const snapshotSlots = new Set(((value.prescriptionSnapshot as { exercises?: Array<{ slotId: string }> }).exercises ?? []).map((item) => item.slotId));
  return (value.exercises as LoggedExercise[]).every((exercise) => !exercise.isExtra || !snapshotSlots.has(exercise.slotId));
}

function validateStringRecord(value: unknown): boolean {
  return isObject(value) && Object.values(value).every((item) => typeof item === 'string' && item.length > 0);
}

function validateExerciseOrder(value: unknown): boolean {
  return isObject(value) && Object.entries(value).every(([key, order]) => /^W(?:[1-9]|1[0-2])D[1-4]$/.test(key)
    && Array.isArray(order) && order.length <= 40 && order.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 100)
    && new Set(order).size === order.length);
}

function validateCustomTemplates(value: unknown): value is CustomWorkoutTemplate[] {
  if (!Array.isArray(value) || value.length > 50) return false;
  const ids = new Set<string>();
  return value.every((template) => {
    if (!isObject(template) || typeof template.id !== 'string' || ids.has(template.id) || typeof template.name !== 'string'
      || template.name.trim().length < 1 || template.name.length > 60 || !finiteNonNegative(template.createdAt)
      || !finiteNonNegative(template.updatedAt) || !Array.isArray(template.exercises) || template.exercises.length > 40) return false;
    ids.add(template.id);
    const exerciseIds = new Set<string>();
    return template.exercises.every((exercise) => {
      if (!isObject(exercise) || typeof exercise.id !== 'string' || exerciseIds.has(exercise.id)
        || typeof exercise.exerciseId !== 'string' || typeof exercise.name !== 'string' || !exercise.name.trim()
        || !Array.isArray(exercise.sets) || exercise.sets.length < 1 || exercise.sets.length > 30) return false;
      exerciseIds.add(exercise.id);
      return exercise.sets.every((set) => isObject(set) && typeof set.id === 'string'
        && oneOf(set.mode, ['standard', 'failure', 'drop'])
        && Number.isInteger(set.reps) && Number(set.reps) >= 0 && Number(set.reps) <= 200
        && (set.stages === undefined || (Number.isInteger(set.stages) && Number(set.stages) >= 2 && Number(set.stages) <= 5)));
    });
  });
}

function validateProfile(value: unknown): value is UserProfile {
  if (!isObject(value)) return false;
  return typeof value.id === 'string' && value.id.length > 0
    && typeof value.name === 'string' && value.name.trim().length > 0
    && (value.gender === undefined || value.gender === 'male' || value.gender === 'female')
    && (value.unit === 'lb' || value.unit === 'kg')
    && finiteNonNegative(value.equipmentIncrement) && Number(value.equipmentIncrement) > 0
    && finiteNonNegative(value.barbellWeight)
    && oneOf(value.tone, ['minimal', 'warm', 'playful', 'off'])
    && Number.isInteger(value.currentWeek) && Number(value.currentWeek) >= 1 && Number(value.currentWeek) <= 12
    && Number.isInteger(value.currentDay) && Number(value.currentDay) >= 1 && Number(value.currentDay) <= 4
    && validateTmRecord(value.trainingMaxes)
    && validateVariationMaxes(value.variationTrainingMaxes)
    && (value.block2ConfirmedTMs === undefined || validateTmRecord(value.block2ConfirmedTMs))
    && (value.exerciseSwaps === undefined || validateStringRecord(value.exerciseSwaps))
    && (value.exerciseOrder === undefined || validateExerciseOrder(value.exerciseOrder))
    && (value.customWorkoutTemplates === undefined || validateCustomTemplates(value.customWorkoutTemplates))
    && (value.avatar === undefined || isValidAvatar(value.avatar))
    && (value.colorTheme === undefined || isColorTheme(value.colorTheme))
    && (value.appearanceMode === undefined || oneOf(value.appearanceMode, ['system', 'light', 'dark']))
    && (value.seasonalTheme === undefined || oneOf(value.seasonalTheme, ['none', 'halloween', 'winter', 'valentine']))
    && (value.birthdayMonth === undefined || (Number.isInteger(value.birthdayMonth) && Number(value.birthdayMonth) >= 1 && Number(value.birthdayMonth) <= 12))
    && (value.birthdayDay === undefined || (Number.isInteger(value.birthdayDay) && Number(value.birthdayDay) >= 1 && Number(value.birthdayDay) <= 31))
    && (value.lastBirthdayCelebrationYear === undefined || (Number.isInteger(value.lastBirthdayCelebrationYear) && Number(value.lastBirthdayCelebrationYear) >= 2000 && Number(value.lastBirthdayCelebrationYear) <= 3000))
    && (value.schedule === undefined || isValidSchedule(value.schedule));
}

function validateRun(value: unknown, profileIds: Set<string>): value is RunSession {
  if (!isObject(value)) return false;
  return typeof value.runId === 'string' && value.runId.length > 0
    && typeof value.profileId === 'string' && profileIds.has(value.profileId)
    && finiteNonNegative(value.startTime)
    && typeof value.durationSeconds === 'number' && Number.isFinite(value.durationSeconds) && value.durationSeconds > 0
    && typeof value.distanceMeters === 'number' && Number.isFinite(value.distanceMeters) && value.distanceMeters > 0
    && (value.distanceUnit === 'mi' || value.distanceUnit === 'km')
    && oneOf(value.runType, ['easy', 'tempo', 'intervals', 'long', 'other'])
    && (value.effort === undefined || (Number.isInteger(value.effort) && Number(value.effort) >= 1 && Number(value.effort) <= 10))
    && (value.notes === undefined || (typeof value.notes === 'string' && value.notes.length <= 500))
    && (value.source === 'manual' || value.source === 'strava')
    && (value.externalId === undefined || (typeof value.externalId === 'string' && value.externalId.length > 0 && value.externalId.length <= 200))
    && (value.source !== 'strava' || typeof value.externalId === 'string')
    && finiteNonNegative(value.createdTime)
    && finiteNonNegative(value.updatedTime)
    && Number(value.updatedTime) >= Number(value.createdTime);
}

function uniqueIds<T>(items: T[], getId: (item: T) => string): boolean {
  const ids = items.map(getId);
  return new Set(ids).size === ids.length;
}

/** Compare work to the saved prescription, independent of today's program, order and profile settings. */
function hasPrescribedWork(session: WorkoutSession): boolean {
  const { exercises, settingsSnapshot, prescriptionSnapshot } = session;
  if (!exercises.length || exercises.some(row => row.sets.some(set => set.unit !== settingsSnapshot.unit))) return false;
  if (session.workoutKind === 'custom') {
    // Custom sessions carry a placeholder day. Their template rows are the actual required work.
    return exercises.every(row => row.isExtra && row.status === 'work' && row.sets.length > 0);
  }
  const slots = new Map(prescriptionSnapshot.exercises.map(slot => [slot.slotId, slot]));
  if (!prescriptionSnapshot.exercises.some(slot => slot.setCount > 0)) return false;
  for (const row of exercises) {
    if (row.isExtra) {
      // Draft extras can have blanks. Finalizing a program workout keeps only logged extras.
      if (session.status !== 'active' && (!row.sets.length || row.sets.some(set => !set.completed))) return false;
      continue;
    }
    const slot = slots.get(row.slotId);
    if (!slot || slot.exerciseId !== row.exerciseId || slot.tier !== row.tier || slot.status !== row.status
      || slot.setCount !== row.sets.length || (slot.status === 'work' || slot.status === 'test') !== (slot.setCount > 0)) return false;
    if (!slot.prescribedSets.every((target, index) => {
      const set = row.sets[index];
      return target.setNumber === index + 1 && set.setId === `${slot.slotId}-s${target.setNumber}`
        && set.type === target.type && set.prescribedReps === target.prescribedReps;
    })) return false;
    slots.delete(row.slotId);
  }
  return slots.size === 0;
}

function consistentHistory(session: WorkoutSession): boolean {
  if (session.isDemo || session.isEditingCompleted || !session.completedTime || !hasPrescribedWork(session)) return false;
  if (session.isSkipped !== (session.status === 'skipped') || session.isPartial !== (session.status === 'partial')) return false;
  if (session.isSkipped) {
    return session.workoutKind !== 'custom' && session.exercises.every(row => row.sets.every(set => !set.completed));
  }
  if (session.status !== 'completed' && session.status !== 'partial') return false;
  return (session.status === 'completed') === allRequiredSetsLogged(session);
}

/** An editor shares an ID with exactly one saved original. Reps, loads, notes, extras and order can change. */
function matchesOriginal(draft: WorkoutSession, original: WorkoutSession): boolean {
  return sameWorkout(draft, original)
    && (draft.workoutKind ?? 'program') === (original.workoutKind ?? 'program')
    && draft.rollover === original.rollover
    && draft.customTemplateId === original.customTemplateId
    && draft.customName === original.customName
    && draft.completedTime === original.completedTime && draft.advancedAt === original.advancedAt
    && draft.isPartial === original.isPartial && draft.isSkipped === original.isSkipped
    && sameStoredValue(draft.prescriptionSnapshot, original.prescriptionSnapshot)
    && sameStoredValue(draft.settingsSnapshot, original.settingsSnapshot);
}

export function validateBackup(raw: unknown): { ok: true; data: BackupExportData } | { ok: false; message: string } {
  const migrated = migrateBackup(raw);
  if (!migrated.ok) return { ok: false, message: migrated.message };
  const value = migrated.value;
  if (value.raw || !finiteNonNegative(value.timestamp) || !Array.isArray(value.profiles) || !value.profiles.length
    || !Array.isArray(value.sessions) || !Array.isArray(value.activeSessions) || !Array.isArray(value.runs)) {
    return { ok: false, message: 'Backup collections are missing or malformed.' };
  }
  if (!value.profiles.every(validateProfile)) {
    return { ok: false, message: 'At least one profile is malformed.' };
  }
  const profiles = value.profiles as UserProfile[];
  if (!uniqueIds(profiles, (item) => item.id)) {
    return { ok: false, message: 'The backup contains duplicate profile IDs.' };
  }
  const profileIds = new Set(profiles.map((item) => item.id));
  if (!value.runs.every((item) => validateRun(item, profileIds))) {
    return { ok: false, message: 'At least one run record is malformed.' };
  }
  if (!value.sessions.every((item) => validateSession(item, profileIds) && consistentHistory(item))) {
    return { ok: false, message: 'At least one completed session, exercise, or set is malformed.' };
  }
  if (!value.activeSessions.every((item) => validateSession(item, profileIds) && item.status === 'active'
    && !item.isDemo && hasPrescribedWork(item))) {
    return { ok: false, message: 'At least one active session is malformed.' };
  }
  const sessions = value.sessions as WorkoutSession[];
  const activeSessions = value.activeSessions as WorkoutSession[];
  const runs = value.runs as RunSession[];
  if (!uniqueIds(sessions, (item) => item.sessionId) || !uniqueIds(activeSessions, (item) => item.sessionId)) {
    return { ok: false, message: 'The backup contains duplicate session IDs.' };
  }
  if (!uniqueIds(activeSessions, (item) => item.profileId)) {
    return { ok: false, message: 'The backup contains more than one active session for a profile.' };
  }
  const originals = new Map(sessions.map(item => [item.sessionId, item]));
  const cycles = new Map(profiles.map(item => [item.id, profileCycleId(item)]));
  for (const draft of activeSessions) {
    const original = originals.get(draft.sessionId);
    if (draft.isEditingCompleted) {
      if (!original || !matchesOriginal(draft, original)) {
        return { ok: false, message: 'A history edit is missing its matching original workout.' };
      }
    } else if (original || draft.isSkipped || draft.isPartial || draft.completedTime !== undefined
      || draft.advancedAt !== undefined || cycleOf(draft) !== cycles.get(draft.profileId)) {
      return { ok: false, message: 'An active workout conflicts with saved history or its profile.' };
    }
  }
  if (!uniqueIds(runs, (item) => item.runId)) {
    return { ok: false, message: 'The backup contains duplicate run IDs.' };
  }
  const providerIds = runs.filter((item) => item.externalId).map((item) => `${item.source}:${item.externalId}`);
  if (new Set(providerIds).size !== providerIds.length) {
    return { ok: false, message: 'The backup contains duplicate provider activity IDs.' };
  }
  return { ok: true, data: value as unknown as BackupExportData };
}

/** A retry must never overwrite a different saved draft, even one with the same millisecond timestamp. */
export class DraftConflictError extends Error {
  constructor(message = 'The profile or workout changed. Reopen the app and check your latest sets.') {
    super(message);
    this.name = 'DraftConflictError';
  }
}

type WorkoutCompletion = { session: WorkoutSession; profile: UserProfile; advanced: boolean };

type WorkoutWrite<T> = {
  result: T;
  profile?: UserProfile;
  history?: WorkoutSession;
  /** Omitted leaves the row intact. Only explicit null deletes the compared draft. */
  draft?: WorkoutSession | null;
};

function sameWorkout(a: WorkoutSession, b: WorkoutSession): boolean {
  return a.profileId === b.profileId && a.sessionId === b.sessionId && cycleOf(a) === cycleOf(b)
    && a.week === b.week && a.day === b.day && a.startTime === b.startTime;
}

function samePosition(a: UserProfile, b: UserProfile): boolean {
  return a.id === b.id && profileCycleId(a) === profileCycleId(b)
    && a.currentWeek === b.currentWeek && a.currentDay === b.currentDay && Boolean(a.cycleCompleted) === Boolean(b.cycleCompleted);
}

function checkStart(next: WorkoutSession, profile?: UserProfile, history?: WorkoutSession) {
  if (!profile) throw new DraftConflictError();
  if (next.isEditingCompleted) {
    // The active editor initially changes only the status, edit flag and edit timestamp.
    if (!history || JSON.stringify({ ...history, status: 'active', isEditingCompleted: true, updatedTime: next.updatedTime })
      !== JSON.stringify(next)) throw new DraftConflictError('This history entry changed. Reopen it to edit the latest version.');
  } else if (history || cycleOf(next) !== profileCycleId(profile)) {
    throw new DraftConflictError();
  }
}

interface ImportResult {
  success: boolean;
  message: string;
  /** Available only for a valid file colliding with the current device's records. */
  replace?: () => Promise<ImportResult>;
}

function collides(before: BackupRows, data: BackupRows): boolean {
  const owners = new Set(before.profiles.map(item => item.id));
  const sessions = new Set([...before.sessions, ...before.activeSessions].map(item => item.sessionId));
  const active = new Set(before.activeSessions.map(item => item.profileId));
  const runs = new Set(before.runs.map(item => item.runId));
  const providers = new Set(before.runs.filter(item => item.externalId).map(item => item.source + ':' + item.externalId));
  return data.profiles.some(item => owners.has(item.id))
    || [...data.sessions, ...data.activeSessions].some(item => sessions.has(item.sessionId))
    || data.activeSessions.some(item => active.has(item.profileId))
    || data.runs.some(item => runs.has(item.runId) || (item.externalId && providers.has(item.source + ':' + item.externalId)));
}

function checkedCopy(rows: BackupRows): BackupExportData {
  const file = {
    app: BACKUP_APP, version: SCHEMA_VERSION, timestamp: Date.now(),
    profiles: rows.profiles, sessions: rows.sessions, activeSessions: rows.activeSessions, runs: rows.runs,
  };
  const checked = validateBackup(JSON.parse(JSON.stringify(file)));
  if (!checked.ok) throw new Error('Could not create a restorable backup. ' + checked.message);
  return checked.data;
}

export class StorageService {
  private db: IDBDatabase | null = null;
  private fallback = false;
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly dbName = DEFAULT_DB_NAME,
    private readonly fallbackPrefix = 'jnt2',
  ) {}

  private listeners = new Set<() => void>();
  private revision = '';
  private historyRevision = '';
  private localRevisionOnly = false;

  private readRevision(key: string, fallback: string): string {
    if (this.dbName === DEFAULT_DB_NAME && !this.localRevisionOnly) {
      try { return localStorage.getItem(this.key(key)) ?? fallback; } catch { /* unavailable */ }
    }
    return fallback;
  }

  getRevision = () => this.readRevision('records_revision', this.revision);
  getHistoryRevision = () => this.readRevision('history_revision', this.historyRevision);

  subscribeChanges = (listener: () => void) => {
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === this.key('records_revision')) listener();
    };
    this.listeners.add(listener);
    window.addEventListener('storage', onStorage);
    return () => {
      this.listeners.delete(listener);
      window.removeEventListener('storage', onStorage);
    };
  };

  // Notify only after a committed write. Two edits in a millisecond are distinct.
  private changed(history = false) {
    this.revision = Date.now() + ':' + Math.random().toString(36).slice(2);
    if (history) this.historyRevision = this.revision;
    if (this.dbName === DEFAULT_DB_NAME) {
      try {
        if (history) localStorage.setItem(this.key('history_revision'), this.revision);
        localStorage.setItem(this.key('records_revision'), this.revision);
      } catch {
        // Local subscribers still see writes if the revision marker cannot fit.
        this.localRevisionOnly = true;
      }
    }
    for (const listener of this.listeners) {
      try { listener(); } catch { /* A UI listener cannot undo an already committed save. */ }
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = async () => {
      await this.init();
      // localStorage lacks IDB's cross-window transactions. Serialize the entire read/compare/write
      // across tabs, including imports and profile updates that share these keys.
      if (this.fallback && typeof window !== 'undefined') {
        if (!navigator.locks) throw new Error('This browser cannot coordinate safe saves. Export your records and use a browser with IndexedDB or Web Locks.');
        return navigator.locks.request(this.key('writes'), operation);
      }
      return operation();
    };
    const pending = this.writeQueue.then(run, run);
    this.writeQueue = pending.then(() => undefined, () => undefined);
    return pending;
  }

  async init(): Promise<void> {
    if (this.db || this.fallback) return;
    if (typeof indexedDB === 'undefined') {
      if (typeof localStorage === 'undefined') throw new Error('No supported local storage is available.');
      this.fallback = true;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(this.dbName, DB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        // Device-only recovery copies never enter a normal export, partner snapshot or activity.
        if (!database.objectStoreNames.contains(RECOVERY_STORE)) database.createObjectStore(RECOVERY_STORE);
        for (const name of STORES) {
          if (!database.objectStoreNames.contains(name)) {
            database.createObjectStore(name, { keyPath: name === 'profiles' ? 'id' : name === 'activeSessions' ? 'profileId' : name === 'runs' ? 'runId' : 'sessionId' });
          }
          const store = request.transaction!.objectStore(name);
          if ((name === 'sessions' || name === 'demoSessions' || name === 'runs') && !store.indexNames.contains('owner')) {
            store.createIndex('owner', 'profileId');
          }
          if (name === 'sessions' && !store.indexNames.contains('slot')) {
            store.createIndex('slot', ['profileId', 'week', 'day']);
          }
        }
      };
      request.onsuccess = () => {
        this.db = request.result;
        this.db.onversionchange = () => {
          this.db?.close();
          this.db = null;
        };
        resolve();
      };
      request.onerror = () => reject(new Error(`IndexedDB could not open: ${request.error?.message ?? 'unknown error'}`));
      request.onblocked = () => reject(new Error('IndexedDB upgrade is blocked by another open app tab.'));
    });
  }

  private key(name: string): string {
    return `${this.fallbackPrefix}_${name}`;
  }

  private fallbackRead<T>(name: string, defaultValue: T): T {
    const raw = localStorage.getItem(this.key(name));
    if (!raw) return defaultValue;
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new Error(`Stored ${name} data is unreadable. Export or clear browser data before continuing.`);
    }
  }

  private async getAll<T>(storeName: typeof STORES[number]): Promise<T[]> {
    await this.init();
    if (this.fallback) return this.fallbackRead<T[]>(storeName, []);
    return new Promise<T[]>((resolve, reject) => {
      const request = this.db!.transaction(storeName, 'readonly').objectStore(storeName).getAll();
      request.onsuccess = () => resolve(request.result as T[]);
      request.onerror = () => reject(new Error(`Could not read ${storeName}: ${request.error?.message ?? 'unknown error'}`));
    });
  }

  async getProfile(id: string): Promise<UserProfile | null> {
    await this.init();
    const item = this.fallback
      ? this.fallbackRead<UserProfile[]>('profiles', []).find(value => value.id === id)
      : await new Promise<UserProfile | undefined>((resolve, reject) => {
        const request = this.db!.transaction('profiles').objectStore('profiles').get(id);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const profile = sanitizeProfile(item);
    return profile && validateProfile(profile) ? profile : null;
  }

  /** Cheap availability probe. Count rows without cloning the workout history. */
  async hasLocalRecords(): Promise<boolean> {
    await this.init();
    const names = ['profiles', 'sessions', 'activeSessions', 'runs'] as const;
    if (this.fallback) return names.some(name => this.fallbackRead<unknown[]>(name, []).length > 0);
    const tx = this.db!.transaction([...names]);
    const counts = await Promise.all(names.map(name => new Promise<number>((resolve, reject) => {
      const request = tx.objectStore(name).count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    })));
    return counts.some(count => count > 0);
  }

  unreadableProfiles = 0;

  async getProfiles(): Promise<UserProfile[]> {
    // Read through the sanitizer so a bad optional field in stored data can never reach the UI. A profile that is
    // still unusable is set aside (never deleted) so one bad record cannot stop the app from opening.
    const all = (await this.getAll<UserProfile>('profiles')).map((profile) => sanitizeProfile(profile));
    const good = all.filter((profile) => validateProfile(profile));
    this.unreadableProfiles = all.length - good.length;
    if (good.length !== all.length) this.quarantine(all.filter((profile) => !validateProfile(profile)));
    return good;
  }

  private quarantine(records: unknown[]): void {
    try {
      const existing = JSON.parse(localStorage.getItem(this.key('quarantine')) ?? '[]') as unknown[];
      const unique: unknown[] = [];
      for (const row of [...existing, ...records]) {
        if (!unique.some(saved => sameStoredValue(saved, row))) unique.push(row);
      }
      const next = unique.slice(-20);
      if (!sameStoredValue(next, existing)) localStorage.setItem(this.key('quarantine'), JSON.stringify(next));
    } catch { /* setting aside is best effort */ }
  }

  /** How many unreadable profiles have been set aside on this device. */
  quarantinedCount(): number {
    try { return (JSON.parse(localStorage.getItem(this.key('quarantine')) ?? '[]') as unknown[]).length; } catch { return 0; }
  }

  /** Best-effort dump of everything that can still be read, for the recovery screen. Never throws. */
  async exportRaw(): Promise<string> {
    const out: Record<string, unknown> = { app: BACKUP_APP, raw: true, timestamp: Date.now() };
    for (const store of STORES) {
      try { out[store] = await this.getAll<unknown>(store); } catch (error) { out[store] = { unreadable: (error as Error).message }; }
      try { const text = localStorage.getItem(this.key(store)); if (text) out[`localStorage_${store}`] = text; } catch { /* not available */ }
    }
    try { const q = localStorage.getItem(this.key('quarantine')); if (q) out.quarantine = JSON.parse(q); } catch { /* ignore */ }
    return JSON.stringify(out, null, 2);
  }

  /** Deletes every record this app keeps on the device. Only for the "start fresh" recovery choice. */
  async resetAll(): Promise<void> {
    this.db?.close();
    this.db = null;
    this.fallback = false;
    if (typeof indexedDB !== 'undefined') {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(this.dbName);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(new Error(`Could not clear the database: ${request.error?.message ?? 'unknown error'}`));
        request.onblocked = () => reject(new Error('Close any other tab or window of this app, then try again.'));
      });
    }
    try { for (const store of [...STORES, 'quarantine', 'pre_import_snapshot']) localStorage.removeItem(this.key(store)); } catch { /* not available */ }
  }

  /**
   * A single compare-and-write for all transitions of the per-lifter draft. Compare the complete
   * JSON snapshot (also the fallback encoding), since neither session IDs nor timestamps are revisions.
   * Only starts, finishes and coupled preference changes need stores besides activeSessions.
   */
  private writeWorkout<T>(
    id: string,
    expected: WorkoutSession | null,
    read: { profile?: boolean; sessionId?: string; slot?: WorkoutSession },
    prepare: (profile?: UserProfile, history?: WorkoutSession) => WorkoutWrite<T>,
  ): Promise<T> {
    const snapshot = JSON.stringify(expected);
    let changed = false;
    let historyChanged = false;
    const compare = (draft?: WorkoutSession, profile?: UserProfile, history?: WorkoutSession, slots: WorkoutSession[] = []) => {
      const slot = read.slot;
      if (slot && !slot.isEditingCompleted && slot.workoutKind !== 'custom' && slots.some(row =>
        row.profileId === id && row.week === slot.week && row.day === slot.day && cycleOf(row) === cycleOf(slot)
        && row.workoutKind !== 'custom' && !row.isDemo && row.status !== 'active' && row.sessionId !== read.sessionId)) {
        throw new DraftConflictError('That program workout was already finished or skipped. Reopen the app for the current schedule.');
      }
      if (JSON.stringify(draft ?? null) !== snapshot) throw new DraftConflictError();
      const update = prepare(profile, history);
      if (update.draft === null && !draft) throw new DraftConflictError();
      if (update.draft && draft && (!sameWorkout(update.draft, draft)
        || Boolean(update.draft.isEditingCompleted) !== Boolean(draft.isEditingCompleted))) throw new DraftConflictError();
      if (update.draft && !draft) checkStart(update.draft, profile, history);
      historyChanged = Boolean(update.history);
      changed = historyChanged || !!update.profile || update.draft !== undefined;
      return update;
    };
    return this.enqueue(async () => {
      if (this.fallback) {
        const drafts = this.fallbackRead<WorkoutSession[]>('activeSessions', []);
        const profiles = read.profile ? this.fallbackRead<UserProfile[]>('profiles', []) : [];
        const history = read.sessionId !== undefined ? this.fallbackRead<WorkoutSession[]>('sessions', []) : [];
        const update = compare(drafts.find(s => s.profileId === id), profiles.find(p => p.id === id),
          history.find(s => s.sessionId === read.sessionId), history);
        const prior = new Map<string, string | null>();
        const write = (name: string, value: unknown) => {
          const key = this.key(name);
          const old = localStorage.getItem(key);
          localStorage.setItem(key, JSON.stringify(value));
          prior.set(key, old);
        };
        try {
          if (update.history) {
            const index = history.findIndex(s => s.sessionId === update.history!.sessionId);
            if (index < 0) history.push(update.history); else history[index] = update.history;
            write('sessions', history);
          }
          if (update.profile) write('profiles', profiles.map(p => p.id === id ? update.profile : p));
          // Delete a draft last, after all other writes have succeeded.
          if (update.draft !== undefined) {
            const remaining = drafts.filter(s => s.profileId !== id);
            if (update.draft) remaining.push(update.draft);
            write('activeSessions', remaining);
          }
        } catch (error) {
          for (const [key, value] of [...prior].reverse()) {
            if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
          }
          throw error;
        }
        return update.result;
      }

      return new Promise<T>((resolve, reject) => {
        const stores = ['activeSessions'];
        if (read.profile) stores.push('profiles');
        if (read.sessionId !== undefined) stores.push('sessions');
        const tx = this.db!.transaction(stores, 'readwrite');
        const drafts = tx.objectStore('activeSessions');
        let failure: unknown;
        let update: WorkoutWrite<T> | undefined;
        tx.onabort = () => reject(failure ?? tx.error ?? new Error('Workout save was interrupted. No changes were saved.'));
        tx.oncomplete = () => update ? resolve(update.result) : reject(new Error('Workout was not saved.'));
        const profile = read.profile ? tx.objectStore('profiles').get(id) : undefined;
        const history = read.sessionId !== undefined ? tx.objectStore('sessions').get(read.sessionId) : undefined;
        const slots = read.slot ? tx.objectStore('sessions').index('slot').getAll([id, read.slot.week, read.slot.day]) : undefined;
        const draft = drafts.get(id);
        // Requests run in order. Keep the comparison and all writes in this same transaction.
        draft.onsuccess = () => {
          try {
            update = compare(draft.result, profile?.result, history?.result, slots?.result);
            if (update.history) tx.objectStore('sessions').put(update.history);
            if (update.profile) tx.objectStore('profiles').put(update.profile);
            if (update.draft === null) drafts.delete(id);
            else if (update.draft) drafts.put(update.draft);
          } catch (error) {
            failure = error;
            tx.abort();
          }
        };
      });
    }).then(result => {
      if (changed) this.changed(historyChanged);
      return result;
    });
  }

  /** Commit a preference and its draft together. Reject stale editor views, including a second tab. */
  async saveWorkoutUpdate(expected: UserProfile, updated: UserProfile,
    before: WorkoutSession | null, after: WorkoutSession | null): Promise<UserProfile> {
    const profile = sanitizeProfile(updated);
    if (profile.id !== expected.id || !validateProfile(profile)) throw new Error('Cannot update this profile.');
    if ((before && !after) || (after && (after.status !== 'active' || !validateSession(after, new Set([profile.id]))))) {
      throw new Error('Invalid workout draft.');
    }
    return this.writeWorkout(profile.id, before, { profile: true, sessionId: !before ? after?.sessionId : undefined, slot: !before ? after ?? undefined : undefined }, stored => {
      if (!stored || JSON.stringify(sanitizeProfile(stored)) !== JSON.stringify(sanitizeProfile(expected))) {
        throw new DraftConflictError();
      }
      return {
        result: profile,
        profile: updated === expected ? undefined : profile,
        draft: after && after !== before ? after : undefined,
      };
    });
  }

  async saveAccessories(expected: UserProfile, plans: UserProfile['lowerAccessories'],
    before: WorkoutSession | null, after: WorkoutSession | null): Promise<UserProfile> {
    if (plans !== undefined && !validAccessoryPlans(plans)) throw new Error('Check the exercise targets.');
    if (after?.isEditingCompleted) throw new Error('Invalid workout draft.');
    const updated = plans === expected.lowerAccessories ? expected : { ...expected, lowerAccessories: plans };
    return this.saveWorkoutUpdate(expected, updated, before, after);
  }

  private async recoveryDatabase() {
    await this.init();
    if (!this.db) throw new Error('Realignment needs IndexedDB to verify and roll back changes. Your schedule is unchanged.');
    return this.db;
  }

  async hasScheduleUndo(profile: UserProfile) {
    return hasUndo(await this.recoveryDatabase(), profile);
  }

  previewRealignment(profile: UserProfile, history: WorkoutSession[], date: string | null = null, undo = false, rollover?: boolean) {
    return this.enqueue(async () => stageRecovery(await this.recoveryDatabase(), profile, history, date, undo, rollover));
  }

  confirmRealignment(preview: RecoveryPreview) {
    return this.enqueue(async () => commitRecovery(await this.recoveryDatabase(), preview)).then(result => {
      this.changed();
      return result;
    });
  }

  cancelRealignment(preview: RecoveryPreview) {
    return this.enqueue(async () => discardPreview(await this.recoveryDatabase(), preview));
  }

  /** An expected profile is the screen the edit came from. Compare and patch
   * only the changed fields while holding the same lock as workout saves.
   * A null expectation creates a new lifter and refuses duplicate IDs. */
  async saveProfile(input: UserProfile, expected?: UserProfile | null): Promise<UserProfile> {
    const profile = sanitizeProfile(input);
    if (!validateProfile(profile)) throw new Error('Refusing to save a malformed profile.');
    const prepare = (stored?: UserProfile) => {
      if (expected === null && stored) throw new DraftConflictError();
      if (!expected) return profile;
      if (!stored || expected.id !== profile.id || !samePosition(profile, expected)) throw new DraftConflictError();
      const previous = sanitizeProfile(expected);
      const latest = sanitizeProfile(stored);
      if (!validateProfile(latest)) throw new DraftConflictError();
      const keys = new Set([...Object.keys(previous), ...Object.keys(profile)] as (keyof UserProfile)[]);
      for (const key of keys) {
        if (sameStoredValue(previous[key], profile[key])) continue;
        if (key === 'schedule' && !samePosition(previous, latest)) throw new DraftConflictError();
        if (!sameStoredValue(previous[key], latest[key]) && !sameStoredValue(profile[key], latest[key])) {
          throw new DraftConflictError('This setting changed on another screen. Reopen the app and try again.');
        }
        if (Object.hasOwn(profile, key)) Object.assign(latest, { [key]: profile[key] });
        else delete latest[key];
      }
      if (!validateProfile(latest)) throw new DraftConflictError();
      return latest;
    };
    return this.enqueue(async () => {
      if (this.fallback) {
        const profiles = this.fallbackRead<UserProfile[]>('profiles', []);
        const index = profiles.findIndex(item => item.id === profile.id);
        const saved = prepare(profiles[index]);
        if (index >= 0) profiles[index] = saved; else profiles.push(saved);
        localStorage.setItem(this.key('profiles'), JSON.stringify(profiles));
        return saved;
      }
      return new Promise<UserProfile>((resolve, reject) => {
        const transaction = this.db!.transaction('profiles', 'readwrite');
        const store = transaction.objectStore('profiles');
        const request = store.get(profile.id);
        let saved: UserProfile;
        let failure: unknown;
        request.onsuccess = () => {
          try {
            saved = prepare(request.result);
            store.put(saved);
          } catch (error) {
            failure = error;
            transaction.abort();
          }
        };
        transaction.oncomplete = () => resolve(saved);
        transaction.onabort = () => reject(failure ?? new Error('Profile save failed.'));
      });
    }).then(saved => {
      this.changed();
      return saved;
    });
  }

  /**
   * Saves the profile of a lifter who is starting their next cycle. Refuses if the stored cycle is no longer the one
   * the screen was built from (a double tap, or the cycle was already started somewhere else).
   */
  async startNewCycle(next: UserProfile, expectedCycleId: string, expected?: UserProfile): Promise<void> {
    const profile = sanitizeProfile(next);
    if (!validateProfile(profile)) throw new Error('Refusing to save a malformed profile.');
    return this.writeWorkout(next.id, null, { profile: true }, stored => {
      if (!stored) throw new Error('That profile no longer exists.');
      if (expected && !sameStoredValue(sanitizeProfile(expected), sanitizeProfile(stored))) throw new DraftConflictError();
      if (profileCycleId(stored) !== expectedCycleId) throw new Error('This cycle was already started. Reload the app to continue.');
      return { result: undefined, profile };
    });
  }

  async getActiveSession(profileId: string): Promise<WorkoutSession | null> {
    await this.init();
    if (this.fallback) {
      return this.fallbackRead<WorkoutSession[]>('activeSessions', []).find((item) => item.profileId === profileId) ?? null;
    }
    return new Promise((resolve, reject) => {
      const request = this.db!.transaction('activeSessions', 'readonly').objectStore('activeSessions').get(profileId);
      request.onsuccess = () => resolve((request.result as WorkoutSession | undefined) ?? null);
      request.onerror = () => reject(new Error(`Active session read failed: ${request.error?.message ?? 'unknown error'}`));
    });
  }

  async saveActiveSession(session: WorkoutSession, expected: WorkoutSession | null = null, expectedProfile?: UserProfile): Promise<void> {
    if (session.status !== 'active' || !validateSession(session, new Set([session.profileId]))) {
      throw new Error('Refusing to autosave a malformed or non-active session draft.');
    }
    const read = expected ? {} : { profile: true, sessionId: session.sessionId, slot: session };
    return this.writeWorkout(session.profileId, expected, read, stored => {
      if (!expected && expectedProfile && (!stored || !samePosition(stored, expectedProfile)
        || !sameStoredValue(stored.schedule, expectedProfile.schedule))) throw new DraftConflictError();
      return { result: undefined, draft: session };
    });
  }

  async clearActiveSession(profileId: string, expected: WorkoutSession): Promise<void> {
    if (!expected || expected.profileId !== profileId) throw new DraftConflictError();
    return this.writeWorkout(profileId, expected, {}, () => ({ result: undefined, draft: null }));
  }

  /**
   * A finish consumes only its exact saved draft. A skip or direct history insertion expects no
   * draft and never issues a delete. Replaying an insertion must not overwrite later edits.
   */
  async completeAndAdvance(
    inputSession: WorkoutSession,
    rawProfile: UserProfile,
    position?: Pick<UserProfile, 'currentWeek' | 'currentDay' | 'cycleCompleted'>,
    expected: WorkoutSession | null = null,
  ): Promise<WorkoutCompletion> {
    const inputProfile = sanitizeProfile(rawProfile);
    if (!validateProfile(inputProfile)
      || inputSession.status === 'active'
      || !validateSession(inputSession, new Set([inputProfile.id]))) {
      throw new Error('Refusing to complete a malformed profile or session.');
    }
    if (expected && (inputSession.status === 'skipped' || !sameWorkout(expected, inputSession))) {
      throw new DraftConflictError();
    }
    const read = { profile: true, sessionId: inputSession.sessionId, slot: inputSession.status === 'skipped' ? inputSession : undefined };
    return this.writeWorkout<WorkoutCompletion>(inputProfile.id, expected, read, (stored, existing) => {
      if (!stored) throw new Error('The session profile no longer exists.');
      if (existing && !sameWorkout(existing, inputSession)) throw new DraftConflictError();
      // A stale Skip may share the ID of another tab's same-millisecond workout.
      if (existing && (existing.status === 'skipped') !== (inputSession.status === 'skipped') && !expected?.isEditingCompleted) {
        throw new DraftConflictError();
      }
      if (existing && !expected) return { result: { session: existing, profile: stored, advanced: false } };
      if (inputSession.status === 'skipped' && (!samePosition(stored, inputProfile)
        || !sameStoredValue(stored.schedule, inputProfile.schedule))) throw new DraftConflictError();
      if (Boolean(existing) !== Boolean(expected?.isEditingCompleted)) throw new DraftConflictError();
      const advanced = inputSession.workoutKind !== 'custom' && !existing && !inputSession.advancedAt && !inputSession.isEditingCompleted;
      if (advanced && cycleOf(inputSession) !== profileCycleId(stored)) throw new DraftConflictError();
      const session = { ...inputSession, advancedAt: advanced ? (inputSession.completedTime ?? Date.now()) : (existing?.advancedAt ?? inputSession.advancedAt) };
      if (session.isEditingCompleted) session.isEditingCompleted = false;
      const profile = advanced ? { ...stored, ...(position ?? nextProgramPosition(stored)) } : stored;
      return {
        result: { session, profile, advanced },
        history: session,
        profile: advanced ? profile : undefined,
        draft: expected ? null : undefined,
      };
    });
  }

  private async byOwner<T extends WorkoutSession | RunSession>(store: 'sessions' | 'demoSessions' | 'runs', id: string): Promise<T[]> {
    await this.init();
    if (this.fallback) return this.fallbackRead<T[]>(store, []).filter(item => item.profileId === id);
    return new Promise<T[]>((resolve, reject) => {
      const request = this.db!.transaction(store).objectStore(store).index('owner').getAll(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async getSessionHistory(profileId: string, includeDemo = false): Promise<WorkoutSession[]> {
    const sessions = await this.byOwner<WorkoutSession>('sessions', profileId);
    const demo = includeDemo ? await this.byOwner<WorkoutSession>('demoSessions', profileId) : [];
    return [...sessions, ...demo]
      .filter((item) => item.profileId === profileId)
      .sort((a, b) => (b.completedTime ?? b.startTime) - (a.completedTime ?? a.startTime));
  }

  async getRunHistory(profileId: string): Promise<RunSession[]> {
    const runs = await this.byOwner<RunSession>('runs', profileId);
    return runs
      .filter((item) => item.profileId === profileId)
      .sort((a, b) => b.startTime - a.startTime);
  }

  async saveRun(input: RunSession): Promise<void> {
    const profileIds = new Set((await this.getProfiles()).map((item) => item.id));
    const providerMatch = input.externalId
      ? (await this.getAll<RunSession>('runs')).find((item) => item.source === input.source && item.externalId === input.externalId)
      : undefined;
    const run = providerMatch ? { ...input, runId: providerMatch.runId, createdTime: providerMatch.createdTime } : input;
    if (!validateRun(run, profileIds)) throw new Error('Refusing to save a malformed run.');
    return this.enqueue(async () => {
      if (this.fallback) {
        const runs = this.fallbackRead<RunSession[]>('runs', []);
        const providerDuplicate = run.externalId
          ? runs.findIndex((item) => item.source === run.source && item.externalId === run.externalId)
          : -1;
        const index = providerDuplicate >= 0 ? providerDuplicate : runs.findIndex((item) => item.runId === run.runId);
        if (index >= 0) runs[index] = run; else runs.push(run);
        localStorage.setItem(this.key('runs'), JSON.stringify(runs));
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const transaction = this.db!.transaction('runs', 'readwrite');
        transaction.objectStore('runs').put(run);
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(new Error(`Run save failed: ${transaction.error?.message ?? 'unknown error'}`));
      });
    }).then(() => this.changed(true));
  }

  async deleteRun(runId: string): Promise<void> {
    return this.enqueue(async () => {
      if (this.fallback) {
        const runs = this.fallbackRead<RunSession[]>('runs', []).filter((item) => item.runId !== runId);
        localStorage.setItem(this.key('runs'), JSON.stringify(runs));
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const transaction = this.db!.transaction('runs', 'readwrite');
        transaction.objectStore('runs').delete(runId);
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(new Error(`Run delete failed: ${transaction.error?.message ?? 'unknown error'}`));
      });
    }).then(() => this.changed(true));
  }

  async saveDemoSession(session: WorkoutSession): Promise<void> {
    if (!session.isDemo || !validateSession(session, new Set([session.profileId]))) {
      throw new Error('Refusing to save a malformed or unlabelled demo session.');
    }
    return this.enqueue(async () => {
      if (this.fallback) {
        const sessions = this.fallbackRead<WorkoutSession[]>('demoSessions', []);
        const index = sessions.findIndex((item) => item.sessionId === session.sessionId);
        if (index >= 0) sessions[index] = session; else sessions.push(session);
        localStorage.setItem(this.key('demoSessions'), JSON.stringify(sessions));
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const transaction = this.db!.transaction('demoSessions', 'readwrite');
        transaction.objectStore('demoSessions').put(session);
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(new Error(`Demo save failed: ${transaction.error?.message ?? 'unknown error'}`));
      });
    });
  }

  async deleteSession(sessionId: string, isDemo = false): Promise<void> {
    const storeName = isDemo ? 'demoSessions' : 'sessions';
    const checkEditing = (drafts: WorkoutSession[]) => {
      if (!isDemo && drafts.some(s => s.sessionId === sessionId)) {
        throw new DraftConflictError('Save or discard the active history edit before deleting this workout.');
      }
    };
    return this.enqueue(async () => {
      if (this.fallback) {
        checkEditing(this.fallbackRead<WorkoutSession[]>('activeSessions', []));
        const sessions = this.fallbackRead<WorkoutSession[]>(storeName, []).filter((item) => item.sessionId !== sessionId);
        localStorage.setItem(this.key(storeName), JSON.stringify(sessions));
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const transaction = this.db!.transaction([storeName, 'activeSessions'], 'readwrite');
        const drafts = transaction.objectStore('activeSessions').getAll();
        let failure: unknown;
        drafts.onsuccess = () => {
          try {
            checkEditing(drafts.result);
            transaction.objectStore(storeName).delete(sessionId);
          } catch (error) {
            failure = error;
            transaction.abort();
          }
        };
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(failure ?? new Error('Session deletion was interrupted.'));
      });
    }).then(() => this.changed(true));
  }

  async clearDemoSessions(profileId: string): Promise<void> {
    const sessions = (await this.getAll<WorkoutSession>('demoSessions')).filter((item) => item.profileId !== profileId);
    return this.enqueue(async () => {
      if (this.fallback) {
        localStorage.setItem(this.key('demoSessions'), JSON.stringify(sessions));
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const transaction = this.db!.transaction('demoSessions', 'readwrite');
        const store = transaction.objectStore('demoSessions');
        store.clear();
        sessions.forEach((item) => store.put(item));
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(new Error(`Demo clear failed: ${transaction.error?.message ?? 'unknown error'}`));
      });
    });
  }

  /** Export one committed snapshot. Check the serialized form with the same validator used on restore. */
  async exportBackup(formatted = true): Promise<string> {
    return this.withCheckedSnapshot(data => JSON.stringify(data, null, formatted ? 2 : undefined));
  }

  async validateLocal(): Promise<void> {
    return this.withCheckedSnapshot(() => undefined);
  }

  private async withCheckedSnapshot<T>(read: (data: BackupExportData) => T): Promise<T> {
    // A read-only export is still possible in a browser that lacks Web Locks.
    await this.init();
    const capture = () => withBackupStore(this.db, this.fallbackPrefix, 'export', before => {
      const data = checkedCopy(before);
      return { result: read(data) };
    });
    if (this.fallback && typeof window !== 'undefined' && !navigator.locks) {
      await this.writeQueue;
      return capture();
    }
    return this.enqueue(capture);
  }

  /** Repair just the missing owners. Keep every draft, historical record and
   * prior Undo copy. The resulting dataset must itself be fully restorable. */
  async repairProfiles(json: string): Promise<void> {
    let raw: unknown;
    try { raw = JSON.parse(json); } catch { throw new Error('Choose a complete J&T backup file.'); }
    const checked = validateBackup(raw);
    if (!checked.ok) throw new Error(checked.message);
    await this.enqueue(() => withBackupStore(this.db, this.fallbackPrefix, 'repair', before => {
      if (before.profiles.some(row => validateProfile(sanitizeProfile(row)))) {
        throw new Error('A usable profile already exists. Reopen the app to check the records.');
      }
      const ids = new Set([
        ...before.profiles.map(row => row.id),
        ...before.sessions.map(row => row.profileId),
        ...before.activeSessions.map(row => row.profileId),
        ...before.runs.map(row => row.profileId),
      ]);
      const profiles = checked.data.profiles.filter(row => ids.has(row.id));
      if (!ids.size || ids.size !== profiles.length) throw new Error('Choose a backup with all the original profile IDs.');
      const write = { ...before, profiles };
      checkedCopy(write);
      return { result: undefined, write };
    }));
    this.changed();
  }

  async hasImportUndo(): Promise<boolean> {
    await this.init();
    return hasImportCopy(this.db, this.fallbackPrefix);
  }

  async undoImport(): Promise<ImportResult> {
    return this.applyImport('undo');
  }

  async importBackup(jsonString: string, strategy: ImportStrategy = 'reject-duplicates'): Promise<ImportResult> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonString);
    } catch {
      return { success: false, message: 'Backup JSON could not be parsed. Choose a complete J&T backup file.' };
    }
    const validated = validateBackup(parsed);
    if (!validated.ok) return { success: false, message: validated.message };
    return this.applyImport(strategy, validated.data);
  }

  private async applyImport(
    mode: ImportStrategy | 'undo',
    incoming?: BackupExportData,
    confirmedState?: BackupRows,
    confirmedInputs?: ReturnType<typeof privateEntries>,
  ): Promise<ImportResult> {
    return this.enqueue(async () => withBackupStore<ImportResult>(this.db, this.fallbackPrefix, mode, (before, undo) => {
      let data = incoming;
      if (mode === 'undo') {
        if (!undo) return { result: { success: false, message: 'There is no earlier copy to restore.' } };
        const validated = validateBackup(JSON.parse(JSON.stringify(undo)));
        if (!validated.ok) return { result: { success: false, message: validated.message } };
        data = validated.data;
      }
      if (!data) throw new Error('No backup was selected.');
      if (confirmedState && !sameStoredValue(confirmedState, before)) {
        return { result: { success: false, message: 'Local records changed during confirmation. Review the latest data and import again.' } };
      }
      if (mode === 'reject-duplicates' && collides(before, data)) {
        // Never hold an IndexedDB transaction across a user confirmation. Recheck the
        // exact rows in the replacement transaction, including edits from other tabs.
        const inputs = privateEntries();
        const warning = importWarning(inputs);
        return { result: {
          success: false,
          message: ('Import stopped before writing because duplicate IDs exist on this device. ' + warning).trim(),
          replace: () => this.applyImport('replace-all', data, before, inputs),
        } };
      }
      const inputs = mode === 'undo' || mode === 'replace-all' ? privateEntries() : undefined;
      if (confirmedInputs && !sameStoredValue(confirmedInputs, inputs)) {
        return { result: { success: false, message: 'Pending input changed during confirmation. Review it and try again.' } };
      }
      if (inputs && importWarning(inputs) && mode === 'undo') {
        return { result: { success: false, message: 'Finish or discard new unlogged inputs and sync or cancel outgoing Activity posts before Undo.' } };
      }
      // Keep the original structured clones on this device, including optional
      // undefined fields used by schedule Undo's exact history comparison.
      const preserve = mode === 'replace-all' && Object.values(before).some(rows => rows.length)
        ? { ...checkedCopy(before), ...before } : undefined;
      return {
        result: {
          success: true,
          message: mode === 'undo' ? 'Previous local workouts and settings restored.'
            : `Imported ${data.profiles.length} profiles, ${data.sessions.length} historical sessions, ${data.activeSessions.length} active sessions, and ${data.runs.length} runs.`,
        },
        write: data,
        preserve,
        inputs,
      };
    })).then(result => {
      if (result.success) this.changed(true);
      return result;
    });
  }

  async destroyForTests(): Promise<void> {
    this.db?.close();
    this.db = null;
    if (typeof indexedDB !== 'undefined') {
      await new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase(this.dbName);
        request.onsuccess = () => resolve();
        request.onerror = () => resolve();
        request.onblocked = () => resolve();
      });
    }
  }
}

export const dbService = new StorageService();
