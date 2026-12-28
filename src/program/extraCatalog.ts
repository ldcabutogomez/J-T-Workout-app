import { slug } from '../lib/slug';
import { LOWER_IDS, type LowerId } from './lowerAccessories';
import { EXERCISE_CATALOG } from './exerciseCatalog';

// Only whole movement names are aliases. A named variation such as Single Leg RDL keeps its own history.
const lowerAliases = new Map<string, LowerId>([
  ['rdl', 'romanian-deadlift'],
  ['romaniandeadlift', 'romanian-deadlift'],
  ['bulgariansplitsquat', 'bulgarian-split-squat'],
  ['bulgariansquat', 'bulgarian-split-squat'],
  ['hipthrust', 'hip-thrust'],
]);

export function canonicalExtraId(nameOrId: string): string {
  const id = slug(nameOrId);
  const compact = id.replace(/-/g, '').replace(/s$/, '');
  return lowerAliases.get(compact) ?? id;
}

export function isLowerAccessory(id: string): id is LowerId {
  return LOWER_IDS.some((movement) => movement === id);
}

export interface KnownExercise {
  id: string;
  name: string;
}

/** Every exercise the app can suggest for an added exercise: its own catalog plus the common accessories, A to Z, no repeats. */
export function knownExercises(): KnownExercise[] {
  return Object.entries(EXERCISE_CATALOG)
    .map(([id, { name }]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
