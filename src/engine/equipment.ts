import type { LoadNotation, LoggedExercise, WeightUnit } from '../types';
import { NOTATION_LABEL } from '../program/loadNotation';

export type PlateStock = { plate: number; pairs: number };
export type GymProfile = {
  id: string;
  name: string;
  unit: WeightUnit;
  plates: PlateStock[];
  bars: { name: string; weight: number }[];
  dumbbellStep: number;
  machines: { name: string; weights: number[] }[];
};

export interface ExerciseSetup {
  exerciseId: string;
  notation: LoadNotation;
  unit: WeightUnit;
  gymId?: string;
  bar?: string;
  machine?: string;
  setup: string;
  note: string;
}

export type EquipmentPreferences = {
  active: Partial<Record<WeightUnit, string>>;
  gyms: GymProfile[];
  notes: ExerciseSetup[];
};

export function standardPlates(unit: WeightUnit): PlateStock[] {
  return (unit === 'lb' ? [45, 35, 25, 10, 5, 2.5] : [25, 20, 15, 10, 5, 2.5, 1.25])
    .map(plate => ({ plate, pairs: 16 }));
}

export const emptyEquipment = (): EquipmentPreferences => ({ active: {}, gyms: [], notes: [] });
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const label = (s: unknown, max = 50): s is string => typeof s === 'string' && s.trim().length > 0 && s.length <= max;
const unit = (s: unknown): s is WeightUnit => s === 'lb' || s === 'kg';
const validWeight = (x: unknown, max = 5000): x is number =>
  typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= max && Number.isInteger(x * 20);
const unique = (values: unknown[]) => new Set(values).size === values.length;

export function validGym(value: unknown): value is GymProfile {
  if (!object(value) || !unit(value.unit) || !label(value.id, 100) || !label(value.name)
    || !validWeight(value.dumbbellStep, 500)) return false;
  const { plates, bars, machines } = value;
  return Array.isArray(plates) && plates.length <= 16
    && plates.every(p => object(p) && validWeight(p.plate, 500) && typeof p.pairs === 'number'
      && Number.isInteger(p.pairs) && p.pairs > 0 && p.pairs <= 30)
    && unique(plates.map(p => p.plate))
    && Array.isArray(bars) && bars.length >= 1 && bars.length <= 12
    && bars.every(b => object(b) && label(b.name) && validWeight(b.weight, 500))
    && unique(bars.map(b => b.name.toLowerCase()))
    && Array.isArray(machines) && machines.length <= 40
    && machines.every(m => object(m) && label(m.name) && Array.isArray(m.weights)
      && m.weights.length > 0 && m.weights.length <= 100
      && m.weights.every(x => x === 0 || validWeight(x)) && unique(m.weights))
    && unique(machines.map(m => m.name.toLowerCase()));
}

function validSetup(value: unknown): value is ExerciseSetup {
  return object(value) && label(value.exerciseId, 240) && unit(value.unit)
    && typeof value.notation === 'string' && Object.hasOwn(NOTATION_LABEL, value.notation)
    && typeof value.setup === 'string' && value.setup.length <= 400
    && typeof value.note === 'string' && value.note.length <= 600
    && (value.gymId === undefined || label(value.gymId, 100))
    && (value.bar === undefined || label(value.bar))
    && (value.machine === undefined || label(value.machine));
}

function setupKey(setup: ExerciseSetup) {
  return JSON.stringify([setup.exerciseId, setup.notation, setup.gymId, setup.unit]);
}

/** Whitelist nested fields. A missing or malformed inventory never supplies a plate recommendation. */
export function cleanEquipment(value: unknown): EquipmentPreferences | undefined {
  if (!object(value) || !object(value.active) || !Array.isArray(value.gyms) || value.gyms.length > 12
    || !Array.isArray(value.notes) || value.notes.length > 1000 || !value.gyms.every(validGym)
    || !unique(value.gyms.map(g => g.id)) || !value.notes.every(validSetup) || !unique(value.notes.map(setupKey))) return;
  const gyms: GymProfile[] = value.gyms.map(({ id, name, unit, dumbbellStep, plates, bars, machines }) => ({
    id, name, unit, dumbbellStep,
    plates: plates.map(({ plate, pairs }) => ({ plate, pairs })),
    bars: bars.map(({ name, weight }) => ({ name, weight })),
    machines: machines.map(({ name, weights }) => ({ name, weights: [...weights].sort((a, b) => a - b) })),
  }));
  const active: EquipmentPreferences['active'] = {};
  for (const u of ['lb', 'kg'] as const) {
    const id = value.active[u];
    if (typeof id === 'string' && gyms.some(gym => gym.id === id && gym.unit === u)) active[u] = id;
  }
  const notes: ExerciseSetup[] = [];
  for (const { exerciseId, notation, unit, gymId, setup, note, bar, machine } of value.notes) {
    const gym = gyms.find(g => g.id === gymId && g.unit === unit);
    if (gymId && !gym) continue;
    const item: ExerciseSetup = { exerciseId, notation, unit, setup, note };
    if (gymId) item.gymId = gymId;
    if (bar && gym?.bars.some(b => b.name === bar)) item.bar = bar;
    if (machine && gym?.machines.some(m => m.name === machine)) item.machine = machine;
    if (item.setup || item.note || item.bar || item.machine) notes.push(item);
  }
  return { active, gyms, notes };
}

export function gymFor(preferences: EquipmentPreferences | undefined, unit: WeightUnit) {
  return preferences?.gyms.find(g => g.id === preferences.active[unit] && g.unit === unit);
}

export function exerciseSetup(preferences: EquipmentPreferences | undefined,
  movement: Pick<LoggedExercise, 'exerciseId' | 'loadNotation'>, unit: WeightUnit) {
  const gym = gymFor(preferences, unit);
  const initial: ExerciseSetup = {
    exerciseId: movement.exerciseId, notation: movement.loadNotation ?? 'unspecified', unit,
    ...(gym && { gymId: gym.id }), setup: '', note: '',
  };
  const selected = preferences?.notes.find(item => setupKey(item) === setupKey(initial)) ?? initial;
  const bar = gym?.bars.find(b => b.name === selected.bar) ?? gym?.bars[0];
  const machine = gym?.machines.find(m => m.name === selected.machine);
  return { gym, selected, bar, machine };
}

export function updateSetup(preferences: EquipmentPreferences | undefined, item: ExerciseSetup) {
  const current = preferences ?? emptyEquipment();
  const notes = current.notes.filter(row => setupKey(row) !== setupKey(item));
  if (item.setup || item.note || item.machine || item.bar) notes.push(item);
  return cleanEquipment({ ...current, notes });
}

/** Steppers only. A new gym never recalculates a saved load or a workbook suggestion. */
export function stepWeight(value: number | '', direction: 1 | -1, step: number, weights?: number[]) {
  if (!weights?.length) return Math.max(0, Number(((value || 0) + direction * step).toFixed(6)));
  if (value === '') return weights[0];
  return direction === 1
    ? weights.find(weight => weight > value) ?? value
    : [...weights].reverse().find(weight => weight < value) ?? value;
}

export function lastSetWeight(exercise: LoggedExercise, unit: WeightUnit) {
  let latest: { load: number; at: number } | undefined;
  for (const set of exercise.sets) {
    if (set.completed && set.load !== null && set.unit === unit && (!latest || (set.timestamp ?? 0) >= latest.at)) {
      latest = { load: set.load, at: set.timestamp ?? 0 };
    }
  }
  return latest?.load;
}
