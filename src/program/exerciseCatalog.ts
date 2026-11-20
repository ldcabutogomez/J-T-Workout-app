/** The training action that must stay the same when one exercise replaces another. */
export type ExerciseStimulus =
  | 'squat' | 'unilateral_knee' | 'deadlift' | 'hip_hinge' | 'hip_extension'
  | 'knee_flexion' | 'knee_extension' | 'hip_abduction' | 'hip_adduction' | 'calf_raise'
  | 'horizontal_press' | 'vertical_press' | 'chest_fly' | 'pullover'
  | 'horizontal_pull' | 'vertical_pull' | 'lateral_delt' | 'rear_delt' | 'shrug'
  | 'elbow_flexion' | 'elbow_extension' | 'core' | 'carry' | 'sled';

export type ExerciseLoadingClass = 'compound' | 'isolation' | 'conditioning';

export interface ExerciseCatalogEntry {
  name: string;
  stimulus: ExerciseStimulus;
  loading: ExerciseLoadingClass;
  reps: { min: number; max: number };
  bodyweight?: boolean;
  /** May replace a percentage-based main lift or T2a lift, using a separate variation training max. */
  mainLift?: boolean;
  /** Safe to perform as the slot's explicit 1RM test. */
  testEligible?: boolean;
}

const catalog: Record<string, ExerciseCatalogEntry> = {};
type EntryOptions = Pick<ExerciseCatalogEntry, 'stimulus' | 'loading' | 'reps' | 'mainLift' | 'testEligible'>;
const define = (items: Record<string, string>, options: EntryOptions, bodyweight: string[] = []) => {
  for (const [id, name] of Object.entries(items)) catalog[id] = { name, ...options, ...(bodyweight.includes(id) ? { bodyweight: true } : {}) };
};
const reps = (min: number, max: number) => ({ min, max });

define({
  'back-squat': 'Back Squat', 'pause-squat': 'Pause Squat', 'belted-squat': 'Belted Squat',
  'safety-bar-squat': 'Safety Bar Squat', 'box-squat': 'Box Squat', 'front-squat': 'Front Squat',
  'zercher-squat': 'Zercher Squat',
}, { stimulus: 'squat', loading: 'compound', reps: reps(1, 15), mainLift: true, testEligible: true });
define({ 'goblet-squat': 'Goblet Squat', 'hack-squat': 'Hack Squat', 'leg-press': 'Leg Press' },
  { stimulus: 'squat', loading: 'compound', reps: reps(6, 20) });
define({
  'single-leg-press': 'Single Leg Press', 'back-step-lunge': 'Back Step Lunge', 'walking-lunge': 'Walking Lunge',
  'bulgarian-split-squat': 'Bulgarian Split Squat', 'step-ups': 'Step-Ups',
}, { stimulus: 'unilateral_knee', loading: 'compound', reps: reps(6, 20) });

define({
  deadlift: 'Deadlift', '1-deficit-deadlift': '1" Deficit Deadlift', '2-deficit-deadlift': '2" Deficit Deadlift',
  'sumo-deadlift': 'Sumo Deadlift', 'trap-bar-deadlift': 'Trap Bar Deadlift', 'rack-pull': 'Rack Pull',
}, { stimulus: 'deadlift', loading: 'compound', reps: reps(1, 10), mainLift: true, testEligible: true });
define({ 'romanian-deadlift': 'Romanian Deadlift', 'stiff-leg-deadlift': 'Stiff Leg Deadlift', 'back-extension': 'Back Extension' },
  { stimulus: 'hip_hinge', loading: 'compound', reps: reps(5, 15) });
define({ 'hip-thrust': 'Hip Thrust' }, { stimulus: 'hip_extension', loading: 'compound', reps: reps(6, 20) });
define({ 'glute-kickback': 'Glute Kickback' }, { stimulus: 'hip_extension', loading: 'isolation', reps: reps(10, 25) });
define({ 'leg-curl': 'Leg Curl', 'seated-leg-curl': 'Seated Leg Curl', 'lying-leg-curl': 'Lying Leg Curl' },
  { stimulus: 'knee_flexion', loading: 'isolation', reps: reps(8, 25) });
define({ 'nordic-curl': 'Nordic Curl' }, { stimulus: 'knee_flexion', loading: 'isolation', reps: reps(5, 15) }, ['nordic-curl']);
define({ 'leg-extension': 'Leg Extension', 'single-leg-extension': 'Single-Leg Extension' },
  { stimulus: 'knee_extension', loading: 'isolation', reps: reps(8, 25) });
define({ 'reverse-nordic': 'Reverse Nordic' }, { stimulus: 'knee_extension', loading: 'isolation', reps: reps(6, 20) }, ['reverse-nordic']);
define({ 'hip-abduction': 'Hip Abduction' }, { stimulus: 'hip_abduction', loading: 'isolation', reps: reps(10, 30) });
define({ 'hip-adduction': 'Hip Adduction' }, { stimulus: 'hip_adduction', loading: 'isolation', reps: reps(10, 30) });
define({ 'standing-calf-raise': 'Standing Calf Raise', 'seated-calf-raise': 'Seated Calf Raise' },
  { stimulus: 'calf_raise', loading: 'isolation', reps: reps(8, 25) });

define({
  'bench-press': 'Bench Press', 'pause-bench-press': 'Pause Bench Press', 'spoto-press': 'Spoto Press',
  'sling-shot-bench': 'Sling Shot Bench', 'floor-press': 'Floor Press', 'close-grip-bench': 'Close Grip Bench',
  'legs-up-bench': 'Legs Up Bench', 'incline-bench': 'Incline Bench',
}, { stimulus: 'horizontal_press', loading: 'compound', reps: reps(1, 15), mainLift: true, testEligible: true });
define({ 'db-bench-press': 'DB Bench Press' },
  { stimulus: 'horizontal_press', loading: 'compound', reps: reps(5, 20), mainLift: true, testEligible: false });
define({
  'incline-db-press': 'Incline DB Press', 'cable-chest-press': 'Cable Chest Press', dips: 'Dips', 'push-ups': 'Push-Ups',
}, { stimulus: 'horizontal_press', loading: 'compound', reps: reps(5, 20) }, ['dips', 'push-ups']);
define({
  'pec-flye': 'Pec Flye', 'chest-fly': 'Chest Fly', 'cable-fly': 'Cable Fly', 'db-fly': 'DB Fly',
  'machine-pec-deck': 'Machine Pec Deck', 'incline-db-fly': 'Incline DB Fly',
  'low-to-high-cable-fly': 'Low-to-High Cable Fly', 'high-to-low-cable-fly': 'High-to-Low Cable Fly',
}, { stimulus: 'chest_fly', loading: 'isolation', reps: reps(8, 25) });
define({ 'db-pullover': 'DB Pullover' }, { stimulus: 'pullover', loading: 'compound', reps: reps(8, 20) });

define({
  'military-press': 'Military Press', 'seated-military-press': 'Seated Military Press', 'push-press': 'Push Press',
}, { stimulus: 'vertical_press', loading: 'compound', reps: reps(1, 15), mainLift: true, testEligible: true });
define({ 'db-shoulder-press': 'DB Shoulder Press' },
  { stimulus: 'vertical_press', loading: 'compound', reps: reps(5, 20) });
define({ 'machine-lateral-raise': 'Machine Lateral Raise', 'cable-lateral-raise': 'Cable Lateral Raise', 'lateral-raise': 'Lateral Raise', 'upright-row': 'Upright Row' },
  { stimulus: 'lateral_delt', loading: 'isolation', reps: reps(10, 25) });
define({
  'rear-delt-fly': 'Rear Delt Fly', 'rear-delt-flye': 'Rear Delt Flye', 'bent-over-rear-delt-fly': 'Bent-Over Rear Delt Fly',
  'cable-rear-delt-fly': 'Cable Rear Delt Fly', 'chest-supported-db-rear-delt-fly': 'Chest-Supported DB Rear Delt Fly',
  'reverse-pec-deck': 'Reverse Pec Deck', 'face-pull': 'Face Pull',
}, { stimulus: 'rear_delt', loading: 'isolation', reps: reps(10, 25) });

define({
  'chest-supported-row': 'Chest Supported Row', 'v-grip-cable-row': 'V Grip Cable Row',
  'wide-grip-cable-row': 'Wide Grip Cable Row', 'seated-cable-row': 'Seated Cable Row',
  'one-arm-db-row': 'One-Arm DB Row', 'inverted-row': 'Inverted Row',
}, { stimulus: 'horizontal_pull', loading: 'compound', reps: reps(5, 20) }, ['inverted-row']);
define({
  'v-grip-lat-pull-down': 'V Grip Lat Pull Down', 'lat-pull-down': 'Lat Pull Down',
  'wide-grip-lat-pull-down': 'Wide Grip Lat Pull Down', 'lat-pulldown': 'Lat Pulldown', 'pull-ups': 'Pull-Ups',
}, { stimulus: 'vertical_pull', loading: 'compound', reps: reps(5, 20) }, ['pull-ups']);
define({ shrugs: 'Shrugs' }, { stimulus: 'shrug', loading: 'isolation', reps: reps(8, 25) });

define({
  'biceps-curl': 'Biceps Curl', 'ez-bar-curl': 'EZ Bar Curl', 'preacher-curl': 'Preacher Curl',
  'db-hammer-curl': 'DB Hammer Curl', 'hammer-curl': 'Hammer Curl',
}, { stimulus: 'elbow_flexion', loading: 'isolation', reps: reps(8, 25) });
define({
  'cable-oh-tricep-ext': 'Cable OH Tricep Ext', 'cable-tricep-push-down': 'Cable Tricep Push Down',
  'triceps-pushdown': 'Triceps Pushdown', 'overhead-triceps-extension': 'Overhead Triceps Extension',
  'skull-crushers': 'Skull Crushers',
}, { stimulus: 'elbow_extension', loading: 'isolation', reps: reps(8, 25) });

define({ 'cable-crunch': 'Cable Crunch', 'hanging-leg-raise': 'Hanging Leg Raise', 'ab-wheel': 'Ab Wheel' },
  { stimulus: 'core', loading: 'isolation', reps: reps(6, 25) });
define({ 'farmer-carry': 'Farmer Carry' }, { stimulus: 'carry', loading: 'conditioning', reps: reps(1, 20) });
define({ 'sled-push': 'Sled Push' }, { stimulus: 'sled', loading: 'conditioning', reps: reps(1, 20) });

export const EXERCISE_CATALOG: Readonly<Record<string, ExerciseCatalogEntry>> = catalog;
