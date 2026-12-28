import type { LoadNotation, WeightUnit } from '../types';

export const LOWER_IDS = ['bulgarian-split-squat', 'hip-thrust', 'romanian-deadlift'] as const;
export type LowerId = typeof LOWER_IDS[number];
export type LowerDay = 1 | 3;
export type AccessoryEquipment = Extract<LoadNotation, 'per_dumbbell' | 'barbell_total' | 'machine_stack' | 'added_bodyweight'>;

export const EQUIPMENT: Record<LowerId, AccessoryEquipment[]> = {
  'bulgarian-split-squat': ['per_dumbbell', 'added_bodyweight', 'barbell_total'],
  'hip-thrust': ['barbell_total', 'machine_stack', 'added_bodyweight', 'per_dumbbell'],
  'romanian-deadlift': ['barbell_total', 'per_dumbbell'],
};

export interface AccessoryPlan {
  exerciseId: LowerId;
  day: LowerDay;
  notation: AccessoryEquipment;
  sets: number;
  reps: number;
  /** A fixed target in the entered unit. Null follows comparable history. */
  load: number | null;
  unit: WeightUnit;
}

export function validAccessoryPlans(value: unknown): value is AccessoryPlan[] {
  if (!Array.isArray(value) || value.length > 6) return false;
  const keys = new Set<string>();
  for (const plan of value) {
    if (!plan || !LOWER_IDS.includes(plan.exerciseId) || ![1, 3].includes(plan.day)
      || !EQUIPMENT[plan.exerciseId as LowerId].includes(plan.notation)
      || !Number.isInteger(plan.sets) || plan.sets < 1 || plan.sets > 30
      || !Number.isInteger(plan.reps) || plan.reps < 1 || plan.reps > 200
      || !['lb', 'kg'].includes(plan.unit)
      || (plan.load !== null && (!Number.isFinite(plan.load) || plan.load < 0))) return false;
    const key = plan.day + ':' + plan.exerciseId;
    if (keys.has(key)) return false;
    keys.add(key);
  }
  return true;
}

export type AccessoryChange =
  | { action: 'save'; plan: AccessoryPlan; scope: 'once' | 'day' | 'both' }
  | { action: 'stop'; exerciseId: LowerId; day: LowerDay }
  | { action: 'remove'; exerciseId: LowerId };

export function updatePlans(plans: AccessoryPlan[], change: AccessoryChange): AccessoryPlan[] {
  if (change.action === 'stop') return plans.filter(p => p.exerciseId !== change.exerciseId || p.day !== change.day);
  if (change.action === 'remove' || change.scope === 'once') return plans;
  const days: LowerDay[] = change.scope === 'both' ? [1, 3] : [change.plan.day];
  return [
    ...plans.filter(p => p.exerciseId !== change.plan.exerciseId || !days.includes(p.day)),
    ...days.map(day => ({ ...change.plan, day })),
  ];
}
