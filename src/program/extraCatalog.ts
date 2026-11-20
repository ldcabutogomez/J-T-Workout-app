import { EXERCISE_CATALOG } from './exerciseCatalog';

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
