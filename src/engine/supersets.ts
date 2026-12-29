import type { LoggedExercise, LoggedSet, WorkoutSession } from '../types';

export function validSupersets(pairs: unknown, next: unknown, exercises: LoggedExercise[]): boolean {
  if (pairs === undefined) return next === undefined;
  if (!Array.isArray(pairs) || pairs.length > exercises.length / 2) return false;
  const available = new Set(exercises.filter(ex => ex.sets.length).map(ex => ex.slotId));
  const used = new Set<string>();
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 2) return false;
    for (const id of pair) {
      if (typeof id !== 'string' || !available.has(id) || used.has(id)) return false;
      used.add(id);
    }
  }
  return next === undefined || (typeof next === 'string' && used.has(next));
}

export function pairedWith(session: WorkoutSession, slotId: string) {
  return session.supersets?.find(pair => pair.includes(slotId))?.find(id => id !== slotId);
}

/** Pairing changes routing only. Prescribed work, exercise order and progress stay intact. */
export function pairExercises(session: WorkoutSession, slotId: string, partner?: string, now = Date.now()): WorkoutSession {
  if (session.status !== 'active' || session.isEditingCompleted) throw new Error('Choose an active workout to pair exercises.');
  const pairs = (session.supersets ?? []).filter(pair => !pair.includes(slotId));
  if (partner) pairs.push([slotId, partner]);
  if (!validSupersets(pairs, undefined, session.exercises)) throw new Error('Choose two different exercises that are free to pair.');
  const next = { ...session, updatedTime: now };
  const prior = pairedWith(session, slotId);
  // Unpairing ends the current round, even if the same exercises are paired again later.
  if (prior && prior !== partner) {
    next.exercises = session.exercises.map(ex => ex.slotId !== slotId && ex.slotId !== prior ? ex : {
      ...ex, sets: ex.sets.map(set => {
        if (!set.restPartnerSlotId) return set;
        const { restPartnerSlotId: _old, ...logged } = set;
        return logged;
      }),
    });
  }
  if (pairs.length) next.supersets = pairs;
  else delete next.supersets;
  if (next.supersetNext && !pairs.some(pair => pair.includes(next.supersetNext!))) delete next.supersetNext;
  return next;
}

export function removePair(session: WorkoutSession, slotId: string, now: number) {
  return pairedWith(session, slotId) ? pairExercises(session, slotId, undefined, now) : session;
}

export function partnerStep(session: WorkoutSession, exercise: LoggedExercise, set: LoggedSet) {
  if (session.isEditingCompleted || exercise.manualLoadDecisionPending) return;
  if (set.customMode === 'drop' && exercise.sets.some(s => s !== set && !s.completed && s.dropGroupId === set.dropGroupId)) return;
  const id = pairedWith(session, exercise.slotId);
  const partner = session.exercises.find(item => item.slotId === id);
  const row = partner?.sets.find(s => !s.completed);
  if (partner && row) return { exercise: partner, set: row, decision: !!partner.manualLoadDecisionPending && row.type === 'backoff' };
}

/** Called on the newly logged copy, before it enters the save queue. */
export function rotatePair(session: WorkoutSession, exercise: LoggedExercise, set: LoggedSet) {
  if (!session.supersets?.length || session.isEditingCompleted) return;
  const partner = partnerStep(session, exercise, set);
  if (partner) session.supersetNext = partner.exercise.slotId;
  else if (pairedWith(session, exercise.slotId) && exercise.sets.some(s => !s.completed)) session.supersetNext = exercise.slotId;
  else delete session.supersetNext;
}
