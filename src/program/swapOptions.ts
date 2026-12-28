import type { ExerciseSlotPrescription, LoadBasis, ProgramSetPrescription, SlotStatus, SwappedFrom, SwapReview, TierType } from '../types';
import { slug } from '../lib/slug';
import { canonicalExtraId } from './extraCatalog';
import { EXERCISE_MUSCLES } from '../engine/muscles';
import { EXERCISE_CATALOG, type ExerciseCatalogEntry, type ExerciseStimulus } from './exerciseCatalog';

/**
 * Standard swaps come from explicit catalog metadata: the stimulus, loading class and supported rep range must agree. Curated
 * pair rules below only add notes or refine a match; they cannot make a different-stimulus exercise compatible.
 */

export type SwapGroup = 'push' | 'lower' | 'pull' | 'shoulder' | 'arms' | 'core' | 'main';

/** Direct and conditional matches use catalog rules. A different movement requires explicit opt-in. */
export type SwapFit = 'direct' | 'conditional' | 'different';

export const SWAP_GROUP_LABELS: Record<SwapGroup, string> = {
  push: 'Chest / push',
  lower: 'Lower body',
  pull: 'Back / pull',
  shoulder: 'Shoulders',
  arms: 'Arms',
  core: 'Core',
  main: 'Main lift',
};

/** Backward-compatible export for callers that only need exercise identity. */
export const EXERCISES = EXERCISE_CATALOG;

export interface SwapRule {
  /** Program exercise id (normalized: "flye" is "fly"). */
  original: string;
  replacement: string;
  fit: SwapFit;
  /** What changes versus the program exercise. */
  note?: string;
  /**
   * The rep range this exercise is programmed for. A slot whose rep target sits outside it is rescaled into it
   * (the picker says so): a T3 uses the range as is; a T2 may run up to 4 reps lower, never below 5, so it stays as
   * hard as a main-lift set. Sets stay as programmed (1 target set plus 3 MRS sets).
   */
  reps?: { min: number; max: number };
  /**
   * Rescales the day's sets and reps to a different kind of lift, so the work stays comparable to the program lift
   * (a heavy low-rep deadlift scheme is the wrong stimulus for a hip thrust). It replaces the `reps` compatibility
   * check, and the picker shows it, so reps never change silently.
   */
  scheme?: VolumeScheme;
  /** Not offered on 1RM test weeks: a max is not tested on this exercise. */
  noTest?: boolean;
}

/** Heavier lifts run low reps; hinge and glute work runs higher reps and more sets for similar total work. */
export interface VolumeScheme {
  repScale: number;
  minReps: number;
  maxReps: number;
  /** Multiplies the back-off set count. */
  setScale: number;
  minBackoffs: number;
  /** Shown in the picker, e.g. "Rescaled to about 8-12 reps and more sets". */
  summary: string;
}

const D = 'direct' as const;
const C = 'conditional' as const;
const X = 'different' as const;

const CURATED_RULES: SwapRule[] = [
  // Tier 1. A swapped main lift keeps that day's sets, reps and percentages; its loads never come from the program lift's TM.
  { original: 'back-squat', replacement: 'pause-squat', fit: D },
  { original: 'back-squat', replacement: 'belted-squat', fit: C, note: 'Belt-supported squat: a different load than the back squat.' },
  { original: 'back-squat', replacement: 'safety-bar-squat', fit: C, note: 'A different bar position changes how heavy it feels.' },
  { original: 'back-squat', replacement: 'box-squat', fit: C, note: 'The box changes depth and the stretch at the bottom.' },
  { original: 'back-squat', replacement: 'front-squat', fit: C, note: 'A more upright squat limited by the upper back, so loads run lower.' },
  { original: 'bench-press', replacement: 'pause-bench-press', fit: D },
  { original: 'bench-press', replacement: 'spoto-press', fit: D },
  { original: 'bench-press', replacement: 'sling-shot-bench', fit: C, note: 'The sling assists the press, so loads run higher.' },
  { original: 'bench-press', replacement: 'db-bench-press', fit: C, noTest: true, note: 'Dumbbells: enter the weight of one dumbbell. Loads run lower than the barbell and need their own training max.' },
  { original: 'bench-press', replacement: 'floor-press', fit: C, note: 'Shorter range of motion than the bench press.' },
  { original: 'front-squat', replacement: 'zercher-squat', fit: C, note: 'Loaded in the elbows, so it limits at a different point.' },
  { original: 'front-squat', replacement: 'safety-bar-squat', fit: C, note: 'A different bar position changes how heavy it feels.' },
  { original: 'deadlift', replacement: 'sumo-deadlift', fit: D },
  { original: 'deadlift', replacement: 'trap-bar-deadlift', fit: C, note: 'A different handle position changes how heavy it feels.' },
  { original: 'deadlift', replacement: 'rack-pull', fit: C, note: 'Starts above the floor, so loads run higher.' },
  { original: 'deadlift', replacement: 'romanian-deadlift', fit: C, note: 'A hinge with no floor pull. Reps and sets are rescaled to keep the work comparable.',
    scheme: { repScale: 1.5, minReps: 6, maxReps: 10, setScale: 1, minBackoffs: 3, summary: 'Rescaled to about 6-10 reps per set at a lighter relative load' } },
  { original: 'deadlift', replacement: 'hip-thrust', fit: C, note: 'Glute-focused hip extension. Reps and sets are rescaled to keep the work comparable.',
    scheme: { repScale: 2, minReps: 8, maxReps: 12, setScale: 1.25, minBackoffs: 3, summary: 'Rescaled to about 8-12 reps and more sets at a lighter relative load' } },
  { original: 'military-press', replacement: 'seated-military-press', fit: D },
  { original: 'military-press', replacement: 'push-press', fit: C, note: 'Leg drive assists the press.' },
  { original: 'sling-shot-bench', replacement: 'bench-press', fit: C, note: 'No sling assistance, so loads run lower.' },
  { original: 'sling-shot-bench', replacement: 'pause-bench-press', fit: C, note: 'No sling assistance, so loads run lower.' },
  { original: 'sling-shot-bench', replacement: 'floor-press', fit: C, note: 'No sling assistance and a shorter range.' },

  // Chest / push.
  { original: 'pec-fly', replacement: 'cable-fly', fit: D, reps: { min: 10, max: 20 } },
  { original: 'pec-fly', replacement: 'db-fly', fit: D, reps: { min: 10, max: 20 } },
  { original: 'pec-fly', replacement: 'machine-pec-deck', fit: D, reps: { min: 10, max: 20 } },
  { original: 'pec-fly', replacement: 'incline-db-fly', fit: D, reps: { min: 10, max: 20 } },
  { original: 'pec-fly', replacement: 'low-to-high-cable-fly', fit: D, reps: { min: 10, max: 20 } },
  { original: 'pec-fly', replacement: 'high-to-low-cable-fly', fit: D, reps: { min: 10, max: 20 } },
  { original: 'pec-fly', replacement: 'db-pullover', fit: X, reps: { min: 10, max: 15 }, note: 'Works the chest and lats through a different path. It is not a fly.' },
  { original: 'incline-bench', replacement: 'incline-db-press', fit: D },
  { original: 'incline-bench', replacement: 'cable-chest-press', fit: C, reps: { min: 8, max: 20 }, note: 'Cable resistance and stability differ from the barbell.' },
  { original: 'incline-bench', replacement: 'db-bench-press', fit: C, note: 'Flat instead of incline, so the emphasis moves.' },
  { original: 'incline-bench', replacement: 'dips', fit: C, note: 'Bodyweight and a different angle.' },
  { original: 'incline-bench', replacement: 'push-ups', fit: C, note: 'Bodyweight and a different angle.' },
  { original: 'incline-bench', replacement: 'db-pullover', fit: X, reps: { min: 10, max: 15 }, note: 'Not a press.' },
  { original: 'db-bench-press', replacement: 'incline-db-press', fit: D },
  { original: 'db-bench-press', replacement: 'cable-chest-press', fit: C, reps: { min: 8, max: 20 }, note: 'Cable resistance and stability differ from dumbbells.' },
  { original: 'db-bench-press', replacement: 'dips', fit: C, note: 'Bodyweight and a different angle.' },
  { original: 'db-bench-press', replacement: 'push-ups', fit: C, note: 'Bodyweight and a different angle.' },

  // Shoulders.
  { original: 'machine-lateral-raise', replacement: 'cable-lateral-raise', fit: D, reps: { min: 10, max: 25 } },
  { original: 'machine-lateral-raise', replacement: 'upright-row', fit: C, reps: { min: 10, max: 20 }, note: 'Side delts and upper traps. Keep it only if it feels comfortable on the shoulders.' },
  { original: 'rear-delt-fly', replacement: 'bent-over-rear-delt-fly', fit: D, reps: { min: 10, max: 25 } },
  { original: 'rear-delt-fly', replacement: 'reverse-pec-deck', fit: D, reps: { min: 10, max: 25 } },
  { original: 'rear-delt-fly', replacement: 'cable-rear-delt-fly', fit: D, reps: { min: 10, max: 25 } },
  { original: 'rear-delt-fly', replacement: 'chest-supported-db-rear-delt-fly', fit: D, reps: { min: 10, max: 25 } },
  { original: 'rear-delt-fly', replacement: 'face-pull', fit: C, reps: { min: 12, max: 25 }, note: 'More upper back than rear delt, and the cable feels different.' },

  // Lower body. Curls and extensions use the manual path for a change of stimulus.
  { original: 'single-leg-press', replacement: 'bulgarian-split-squat', fit: D },
  { original: 'single-leg-press', replacement: 'walking-lunge', fit: D },
  { original: 'single-leg-press', replacement: 'step-ups', fit: C, note: 'Lighter, balance-limited loading.' },
  { original: 'single-leg-press', replacement: 'goblet-squat', fit: C, note: 'Two legs, and limited by what you can hold.' },
  { original: 'single-leg-press', replacement: 'hip-thrust', fit: X, reps: { min: 8, max: 15 }, note: 'A hip extension, not a knee-dominant press.' },
  { original: 'single-leg-press', replacement: 'romanian-deadlift', fit: X, reps: { min: 6, max: 12 }, note: 'A hinge, not a press.' },
  { original: 'single-leg-press', replacement: 'glute-kickback', fit: X, reps: { min: 12, max: 20 }, note: 'Isolates hip extension.' },
  { original: 'single-leg-press', replacement: 'hip-abduction', fit: X, reps: { min: 12, max: 25 }, note: 'Trains the hip abductors.' },
  { original: 'back-step-lunge', replacement: 'walking-lunge', fit: D },
  { original: 'back-step-lunge', replacement: 'bulgarian-split-squat', fit: D },
  { original: 'back-step-lunge', replacement: 'step-ups', fit: C, note: 'Lighter, balance-limited loading.' },
  { original: 'back-step-lunge', replacement: 'goblet-squat', fit: C, note: 'Two legs, and limited by what you can hold.' },
  { original: 'back-step-lunge', replacement: 'hip-thrust', fit: X, reps: { min: 8, max: 15 }, note: 'A hip extension, not a lunge.' },
  { original: 'back-step-lunge', replacement: 'romanian-deadlift', fit: X, reps: { min: 6, max: 12 }, note: 'A hinge, not a lunge.' },
  { original: 'back-step-lunge', replacement: 'glute-kickback', fit: X, reps: { min: 12, max: 20 }, note: 'Isolates hip extension.' },
  { original: 'back-step-lunge', replacement: 'hip-abduction', fit: X, reps: { min: 12, max: 25 }, note: 'Trains the hip abductors.' },
  { original: 'stiff-leg-deadlift', replacement: 'romanian-deadlift', fit: D },
  { original: 'stiff-leg-deadlift', replacement: 'hip-thrust', fit: C, note: 'Glutes without the hamstring stretch under load.' },
  { original: 'stiff-leg-deadlift', replacement: 'glute-kickback', fit: X, reps: { min: 12, max: 20 }, note: 'Isolates hip extension.' },
  { original: 'leg-curl', replacement: 'hip-thrust', fit: X, reps: { min: 8, max: 15 }, note: 'A hip extension. It does not train the knee-flexing hamstring work of a curl.' },
  { original: 'leg-curl', replacement: 'romanian-deadlift', fit: X, reps: { min: 6, max: 12 }, note: 'A hinge, not a knee flexion.' },
  { original: 'leg-extension', replacement: 'hip-thrust', fit: X, reps: { min: 8, max: 15 }, note: 'A hip extension. It does not train the quads.' },
  { original: 'leg-extension', replacement: 'romanian-deadlift', fit: X, reps: { min: 6, max: 12 }, note: 'A hinge, not a knee extension.' },

  // Back / pull.
  ...['chest-supported-row', 'v-grip-cable-row', 'wide-grip-cable-row'].flatMap((original): SwapRule[] => [
    { original, replacement: 'one-arm-db-row', fit: D },
    { original, replacement: 'inverted-row', fit: C, note: 'Bodyweight, with the load set by body angle.' },
    { original, replacement: 'pull-ups', fit: X, reps: { min: 5, max: 12 }, note: 'A vertical pull, not a row.' },
  ]),
  ...['v-grip-lat-pull-down', 'lat-pull-down', 'wide-grip-lat-pull-down'].flatMap((original): SwapRule[] => [
    { original, replacement: 'pull-ups', fit: C, note: 'Bodyweight: enter 0, or the added weight.' },
    { original, replacement: 'one-arm-db-row', fit: X, reps: { min: 8, max: 15 }, note: 'A row, not a vertical pull.' },
    { original, replacement: 'inverted-row', fit: X, reps: { min: 8, max: 20 }, note: 'A row, not a vertical pull.' },
  ]),
];

const normalizeId = (exerciseId: string) => exerciseId.replace(/flye/g, 'fly');

function groupFor(stimulus: ExerciseStimulus | undefined): SwapGroup {
  if (!stimulus) return 'lower';
  if (['horizontal_press', 'chest_fly', 'pullover'].includes(stimulus)) return 'push';
  if (['horizontal_pull', 'vertical_pull', 'shrug'].includes(stimulus)) return 'pull';
  if (['vertical_press', 'lateral_delt', 'rear_delt'].includes(stimulus)) return 'shoulder';
  if (['elbow_flexion', 'elbow_extension'].includes(stimulus)) return 'arms';
  if (stimulus === 'core' || stimulus === 'carry') return 'core';
  return 'lower';
}

const samePrimaryMuscles = (a: string, b: string): boolean => {
  const left = EXERCISE_MUSCLES[a]?.primary ?? [];
  const right = EXERCISE_MUSCLES[b]?.primary ?? [];
  return left.length === right.length && left.every((muscle) => right.includes(muscle));
};

const compatiblePair = (original: ExerciseCatalogEntry, replacement: ExerciseCatalogEntry): boolean =>
  original.stimulus === replacement.stimulus && original.loading === replacement.loading;

const curatedFor = (original: string, replacement: string): SwapRule | undefined => CURATED_RULES.find((rule) =>
  normalizeId(rule.original) === normalizeId(original) && rule.replacement === replacement);

/** Every compatible catalog pair. Curated entries refine these rules but can never override stimulus compatibility. */
export const SWAP_RULES: SwapRule[] = Object.entries(EXERCISE_CATALOG).flatMap(([originalId, original]) =>
  Object.entries(EXERCISE_CATALOG).flatMap(([replacementId, replacement]): SwapRule[] => {
    if (originalId === replacementId || !compatiblePair(original, replacement)) return [];
    const curated = curatedFor(originalId, replacementId);
    return [{
      original: originalId,
      replacement: replacementId,
      fit: curated?.fit === 'direct' || samePrimaryMuscles(originalId, replacementId) ? D : C,
      reps: replacement.reps,
      ...(curated?.note ? { note: curated.note } : {}),
      ...(curated?.scheme ? { scheme: curated.scheme } : {}),
      ...(!replacement.testEligible ? { noTest: true } : {}),
    }];
  }));

/** A replacement as the picker shows it. `disabledReason` is set when it cannot be applied to this slot today. */
export interface SwapAlternative {
  id: string;
  name: string;
  bodyweight?: boolean;
  fit: SwapFit;
  note?: string;
  reps?: { min: number; max: number };
  /** Set when choosing this rescales the day's sets and reps. */
  schemeSummary?: string;
  disabledReason?: string;
}

/** The minimal slot shape shared by prescriptions and logged exercises. */
export interface SwappableSlot {
  isExtra?: true;
  slotId: string;
  tier: TierType;
  status: SlotStatus;
  loadBasis?: LoadBasis;
  exerciseId: string;
  exerciseName: string;
  swappedFrom?: SwappedFrom;
  /** The initial target-RM of the slot (a prescription calls it repTarget, a logged exercise targetRM). */
  repTarget?: number | null;
  targetRM?: number;
}

export interface SwapOptions {
  group: SwapGroup;
  original: SwappedFrom;
  originalDisabledReason?: string;
  /** Alternative id currently applied, or '' for the program default. */
  selectedId: string;
  alternatives: SwapAlternative[];
}

export function swapKey(slotId: string, originalExerciseId: string): string {
  return `${slotId}::${originalExerciseId}`;
}

export const exerciseInfo = (exerciseId: string): ExerciseCatalogEntry | undefined => EXERCISES[exerciseId];

/** A readable name for an exercise id, for lists that only have the id. */
export function exerciseNameFor(exerciseId: string): string {
  return EXERCISES[exerciseId]?.name
    ?? exerciseId.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

const rulesFor = (originalId: string): SwapRule[] => SWAP_RULES.filter((rule) => rule.original === originalId);

// Only the tagged values express a deliberate change of training stimulus. A bare legacy
// replacement that used to fail compatibility checks must keep its review warning.
const LOWER_SWAPS = ['hip-thrust', 'romanian-deadlift'] as const;

export function lowerSwapId(value: string) {
  return LOWER_SWAPS.find(id => value === `lower:${id}`);
}

function lowerRule(slot: ExerciseSlotPrescription, original: SwappedFrom, id: typeof LOWER_SWAPS[number]): SwapRule | undefined {
  if ((slot.day !== 1 && slot.day !== 3) || !isEligibleSlot(slot) || !slot.setCount) return undefined;
  if (canonicalExtraId(original.exerciseId) === id || canonicalExtraId(original.exerciseName) === id) return undefined;
  return { original: original.exerciseId, replacement: id, fit: 'different', reps: EXERCISES[id].reps };
}

function lowerReps(slot: ExerciseSlotPrescription, rule: SwapRule): number {
  const { min, max } = EXERCISES[rule.replacement].reps;
  return Math.min(max, Math.max(min, slot.repTarget ?? min));
}

/** Whether a stored swap is still a supported, automatically applicable pairing. */
export const isSwapSupported = (originalId: string, replacementId: string): boolean =>
  rulesFor(originalId).some((rule) => rule.replacement === replacementId);

const isEligibleSlot = (slot: SwappableSlot): boolean => {
  return !slot.isExtra && (slot.status === 'work' || slot.status === 'test');
};

const repTargetOf = (slot: SwappableSlot): number | null => slot.swappedFrom?.repTarget ?? slot.repTarget ?? slot.targetRM ?? null;

/** The rep target a non-T1 slot gets under a rule, or null when its own target already fits. */
function rescaledTarget(tier: TierType, target: number | null, rule: SwapRule): number | null {
  if (tier === 'T1' || !rule.reps || target === null) return null;
  const next = Math.min(rule.reps.max, Math.max(rule.reps.min, target));
  return next === target ? null : next;
}

const needsMainLift = (slot: SwappableSlot): boolean => slot.tier === 'T1'
  || (slot.tier === 'T2a' && slot.loadBasis?.kind === 'training_max');

/** Similar intensity allows at most a four-rep move to the replacement's supported range. */
function incompatibility(slot: SwappableSlot, rule: SwapRule): Pick<SwapReview, 'reason' | 'detail'> | undefined {
  const replacement = EXERCISE_CATALOG[rule.replacement];
  if (!replacement) return { reason: 'ineligible', detail: 'This exercise is not in the app catalog.' };
  if (needsMainLift(slot) && !replacement.mainLift) return { reason: 'ineligible', detail: 'This slot requires a main-lift variation.' };
  if (slot.status === 'test' && !replacement.testEligible) return { reason: 'ineligible', detail: 'This exercise is not used for a 1RM test.' };
  const target = repTargetOf(slot);
  const next = rescaledTarget(slot.tier, target, rule);
  if (target !== null && next !== null && Math.abs(next - target) > 4) {
    return { reason: 'reps', detail: `${exerciseNameFor(rule.replacement)} uses ${rule.reps?.min}-${rule.reps?.max} reps, too far from this ${target}-rep slot.` };
  }
  return undefined;
}

type Sibling = SwappableSlot | string;

function occupies(other: Sibling, id: string): boolean {
  if (typeof other === 'string') return canonicalExtraId(other) === id;
  return (other.status === 'work' || other.status === 'test')
    && (canonicalExtraId(other.exerciseId) === id || canonicalExtraId(other.exerciseName) === id);
}

/** Only two original program slots may repeat a movement, such as the two Day 3 squats. */
export function swapConflict(target: string | Pick<SwappedFrom, 'exerciseId' | 'exerciseName'>, siblings: Sibling[], reverting = false): string | undefined {
  const id = typeof target === 'string' ? target
    : target.exerciseId.startsWith('custom-') ? canonicalExtraId(target.exerciseName) : target.exerciseId;
  const clash = siblings.some(other => {
    if (reverting && typeof other !== 'string' && !other.isExtra && !other.swappedFrom && other.exerciseId === id) return false;
    return occupies(other, id);
  });
  return clash ? `${exerciseNameFor(id)} is already in this workout.` : undefined;
}

function schemeSummaryFor(slot: SwappableSlot, rule: SwapRule): string | undefined {
  if (rule.scheme) return rule.scheme.summary;
  const target = repTargetOf(slot);
  const next = rescaledTarget(slot.tier, target, rule);
  return next === null ? undefined : `Reps rescaled from ${target} to ${next} for ${exerciseNameFor(rule.replacement)}, set count unchanged`;
}

/**
 * `siblings` are the exercises the day's other slots end up with after every stored swap is applied, so the
 * picker and the prescription engine agree on what counts as a repeat. The selected alternative always stays.
 */
export function getSwapOptions(
  slot: SwappableSlot,
  siblings: Sibling[] = [],
  // The workout picker also offers intentional changes of movement on lower days.
  program?: ExerciseSlotPrescription,
): SwapOptions | null {
  if (!isEligibleSlot(slot)) return null;
  const original = slot.swappedFrom ?? { exerciseId: slot.exerciseId, exerciseName: slot.exerciseName };
  // After a manual replacement, evaluate other options against the original exercise,
  // including its test eligibility and load basis, never against the custom straight sets.
  const source = program ?? slot;
  const rules = rulesFor(original.exerciseId).filter(rule => !incompatibility(source, rule));
  if (program) {
    for (const id of LOWER_SWAPS) {
      if (rules.some(rule => rule.replacement === id)) continue;
      const manual = lowerRule(program, original, id);
      if (manual) rules.push(manual);
    }
  }
  if (rules.length === 0) return null;
  const group: SwapGroup = needsMainLift(source) ? 'main' : groupFor(EXERCISE_CATALOG[original.exerciseId]?.stimulus);
  return {
    group,
    original,
    originalDisabledReason: slot.swappedFrom ? swapConflict(original, siblings, true) : undefined,
    selectedId: slot.swappedFrom ? slot.exerciseId : '',
    alternatives: rules.map((rule): SwapAlternative => {
      const blocked = rule.replacement === slot.exerciseId ? undefined : swapConflict(rule.replacement, siblings);
      const schemeSummary = rule.fit === 'different' && program
        ? `${program.setCount} × ${lowerReps(program, rule)} straight sets`
        : schemeSummaryFor(source, rule);
      return {
        id: rule.replacement,
        name: exerciseNameFor(rule.replacement),
        ...(EXERCISES[rule.replacement]?.bodyweight ? { bodyweight: true } : {}),
        fit: rule.fit,
        ...(rule.note ? { note: rule.note } : {}),
        ...(rule.reps ? { reps: rule.reps } : {}),
        ...(schemeSummary ? { schemeSummary } : {}),
        ...(blocked ? { disabledReason: blocked } : {}),
      };
    }),
  };
}

/**
 * Applies a rule to a program slot. Reps and sets are only touched by a rule with an explicit `scheme`, or when a non-T1 slot's rep target falls outside the rule's `reps` range (then reps move into it). A main lift keeps that day's structure, but its
 * loads cannot come from the program lift's training max: Block 1 back-offs use the variation's own TM (unset until
 * the lifter enters it) and Block 2 back-offs follow the target-RM set actually logged.
 */
/** Rep-max style intensity: how heavy a set of n reps is relative to a 1RM. */
const intensity = (reps: number) => 1 / (1 + reps / 30);

/**
 * Rebuilds a slot's sets under a rule's scheme. The top set keeps its type; back-offs get scaled reps and count, and
 * their percentage is lowered so the relative effort of each set matches the program's. Loads still come only from the
 * replacement's own training max or the logged top set, never the program lift's.
 */
function rescaleSets(sets: ProgramSetPrescription[], scheme: VolumeScheme): ProgramSetPrescription[] {
  const clamp = (reps: number) => Math.min(scheme.maxReps, Math.max(scheme.minReps, Math.round(reps * scheme.repScale)));
  const top = sets.find((set) => set.type === 'rm_target');
  const backoffs = sets.filter((set) => set.type === 'backoff');
  const newTop = top ? clamp(top.prescribedReps) : null;
  const count = backoffs.length === 0 ? 0 : Math.max(scheme.minBackoffs, Math.round(backoffs.length * scheme.setScale));
  const out: ProgramSetPrescription[] = [];
  if (top && newTop !== null) out.push({ ...top, setNumber: 1, prescribedReps: newTop });
  const template = backoffs[0];
  if (template) {
    const reps = clamp(template.prescribedReps);
    const relative = template.loadBasis.kind === 'achieved_rm' && top && newTop !== null
      ? (intensity(reps) / intensity(newTop)) / (intensity(template.prescribedReps) / intensity(top.prescribedReps))
      : intensity(reps) / intensity(template.prescribedReps);
    const percentage = template.percentage === undefined ? undefined : Math.round(template.percentage * relative * 1000) / 1000;
    for (let i = 0; i < count; i += 1) {
      const last = i === count - 1;
      const { isAmrap: _a, amrapOptional: _o, ...rest } = template;
      out.push({ ...rest, setNumber: out.length + 1, prescribedReps: reps, ...(percentage === undefined ? {} : { percentage }),
        ...(template.isAmrap || template.amrapOptional ? { isAmrap: last, amrapOptional: last } : {}) });
    }
  }
  return out;
}

function applyRule(slot: ExerciseSlotPrescription, rule: SwapRule, original: SwappedFrom): ExerciseSlotPrescription {
  const info = EXERCISES[rule.replacement];
  const name = exerciseNameFor(rule.replacement);
  if (rule.fit === 'different') {
    // Retain the required slot and set count. A changed movement never inherits a test,
    // percentage, RM suggestion, rep-out or back-off from the original exercise.
    const reps = lowerReps(slot, rule);
    const loadBasis: LoadBasis = { kind: 'user_selected' };
    return {
      slotId: slot.slotId, tier: slot.tier, week: slot.week, day: slot.day,
      exerciseId: rule.replacement, exerciseName: name, swappedFrom: original,
      status: 'work', setType: 'straight', setCount: slot.setCount, repTarget: reps, loadBasis,
      sourceRefs: slot.sourceRefs,
      prescribedSets: slot.prescribedSets.map(({ setNumber, sourceRefs }) => ({
        setNumber, sourceRefs, type: 'straight', prescribedReps: reps, loadBasis,
      })),
      notes: `Custom replacement for ${original.exerciseName}. Complete ${slot.setCount} × ${reps} straight sets and choose your own load.`,
    };
  }
  const t1 = slot.tier === 'T1';
  const trainingMaxSlot = slot.loadBasis?.kind === 'training_max' || slot.prescribedSets.some((set) => set.loadBasis.kind === 'training_max');
  const variate = (basis: LoadBasis): LoadBasis => (basis.kind === 'training_max' ? { ...basis, variationId: rule.replacement } : basis);
  const hint = trainingMaxSlot
    ? ` Set your own training max for ${name} to get loads; the ${original.exerciseName} training max is not used.`
    : info?.bodyweight ? ' Bodyweight: enter 0, or the added weight.' : '';
  const note = rule.note && rule.fit !== 'direct' ? ` ${rule.note}` : '';
  const swapped = slot.prescribedSets.map((set) => {
    const { suggestFrom, ...rest } = set;
    return {
      ...rest,
      loadBasis: variate(set.loadBasis),
      ...(t1 && suggestFrom ? { suggestFrom: { ...suggestFrom, variationId: rule.replacement } } : {}),
    };
  });
  const nextTarget = rescaledTarget(slot.tier, slot.repTarget, rule);
  const prescribedSets = rule.scheme
    ? rescaleSets(swapped, rule.scheme)
    : nextTarget === null ? swapped : swapped.map((set) => ({ ...set, prescribedReps: nextTarget }));
  const firstTop = prescribedSets.find((set) => set.type === 'rm_target');
  const firstBackoff = prescribedSets.find((set) => set.type === 'backoff');
  return {
    ...slot,
    ...(nextTarget !== null ? { repTarget: nextTarget } : {}),
    ...(rule.scheme ? {
      setCount: prescribedSets.length,
      repTarget: firstTop?.prescribedReps ?? slot.repTarget,
      ...(firstBackoff?.percentage !== undefined ? { percentage: firstBackoff.percentage } : {}),
    } : {}),
    exerciseId: rule.replacement,
    exerciseName: name,
    swappedFrom: nextTarget !== null && slot.repTarget !== null ? { ...original, repTarget: slot.repTarget } : original,
    ...(slot.loadBasis ? { loadBasis: variate(slot.loadBasis) } : {}),
    prescribedSets,
    notes: `${nextTarget === null ? slot.notes ?? '' : (slot.notes ?? '').replace(/Initial \d+RM/, `Initial ${nextTarget}RM`)}${hint}${note}${nextTarget === null ? '' : ` Reps rescaled from ${slot.repTarget} to ${nextTarget} to fit ${name}.`}`.trim() || undefined,
  };
}

/**
 * Applies the profile's remembered swaps to a day. Every slot's final exercise is settled together so two stored swaps
 * cannot accidentally land on the same exercise: the later slot keeps the program exercise and is flagged for review.
 * Program-intended repeats are never touched. A stored swap that no longer applies is flagged, never silently replaced.
 */
export function resolveDaySwaps(
  slots: ExerciseSlotPrescription[],
  swaps: Record<string, string> | undefined,
  skip: (slot: ExerciseSlotPrescription) => boolean = () => false,
): ExerciseSlotPrescription[] {
  if (!swaps || Object.keys(swaps).length === 0) return slots;
  const final: Sibling[] = [...slots];
  const chosen: Array<{ rule: SwapRule; original: SwappedFrom } | { review: SwapReview } | null> = slots.map(() => null);

  slots.forEach((slot, index) => {
    const stored = swaps[swapKey(slot.slotId, slot.exerciseId)];
    if (!stored || !isEligibleSlot(slot)) return;
    const manual = lowerSwapId(stored);
    if (!manual && skip(slot)) return;
    const original = { exerciseId: slot.exerciseId, exerciseName: slot.exerciseName };
    const rule = manual ? lowerRule(slot, original, manual) : rulesFor(slot.exerciseId).find(item => item.replacement === stored);
    const storedName = exerciseNameFor(manual ?? stored);
    const flag = (reason: SwapReview['reason'], detail: string) => { chosen[index] = { review: { storedId: stored, storedName, reason, detail } }; };
    if (!rule) { flag('ineligible', `${storedName} is no longer offered as a replacement for ${slot.exerciseName}.`); return; }
    const blocked = manual ? undefined : incompatibility(slot, rule);
    if (blocked) { flag(blocked.reason, blocked.detail); return; }
    chosen[index] = { rule, original };
    final[index] = rule.replacement;
  });

  // A fallback can occupy a movement an earlier swap relied on being free. Each
  // change permanently withdraws one choice, so even long chains terminate.
  let changed: boolean;
  do {
    changed = false;
    slots.forEach((slot, index) => {
      const pick = chosen[index];
      if (!pick || !('rule' in pick)) return;
      // Program slots take precedence. Between swaps, the earlier slot wins.
      const others = final.filter((other, j) => j !== index && (typeof other !== 'string' || j < index));
      const storedId = pick.rule.replacement;
      const detail = swapConflict(storedId, others);
      if (!detail) return;
      final[index] = slot;
      chosen[index] = { review: { storedId, storedName: exerciseNameFor(storedId), reason: 'duplicate', detail } };
      changed = true;
    });
  } while (changed);

  return slots.map((slot, index) => {
    const pick = chosen[index];
    if (!pick) return slot;
    if ('review' in pick) return { ...slot, swapReview: pick.review };
    return applyRule(slot, pick.rule, pick.original);
  });
}

export { slug };
