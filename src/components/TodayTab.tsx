import { createPortal } from 'react-dom';
import './workout-controls.css';
import { TapButton } from './TapButton';
import type { DashboardCard } from '../lib/personalization';
import { CornerCard } from './Corner';
import { SupersetPicker } from './SupersetPicker';
import { AccessoryButtons, AccessorySheet } from './AccessorySheet';
import type { AccessoryChange, LowerId } from '../program/lowerAccessories';
import { prescriptionSummary } from '../program/prescriptionSummary';
import { isLowerAccessory } from '../program/extraCatalog';
import { noteAtRisk, pendingNoteKey, pendingNoteText, stageNote } from '../lib/pendingNotes';
import { lastExtraSet } from '../engine/sessionEngine';
import { dayLabel, groupOfDay } from '../engine/schedule';
import { historyKey } from '../engine/extras';
import { AddExerciseSheet } from './AddExerciseSheet';
import { programExercises, requiredExercises } from '../engine/extras';
import type { SaveEquipment } from './EquipmentSettings';
import { ExerciseHistory, HistoryTrigger } from './ExerciseHistory';
import { exerciseSetup, lastSetWeight, stepWeight, type GymProfile } from '../engine/equipment';
import type { Movement } from '../engine/movementHistory';
import { PlateCalculatorModal } from './PlateCalculatorModal';
import { setInputProblem } from '../lib/setInput';
import React, { useEffect, useState } from 'react';
import type { LoggedExercise, LoggedSet, RunSession, SourceReference, UserProfile, WorkoutSession } from '../types';
import { getDayPrescription } from '../engine/jnt2Engine';
import { missingTrainingMaxes } from '../engine/sessionEngine';
import { Maximize, Minimize, AlertTriangle, ArrowDown, ArrowUp, ArrowUpRight, CalendarPlus, Clock3, Dumbbell, Check, ChevronDown, Footprints, GripVertical, HelpCircle, List, Minus, Pause, Play, Plus, RotateCcw } from 'lucide-react';
import { priorContext } from '../engine/encouragement';
import { useDialog } from '../lib/useDialog';
import { warmupSets } from '../engine/warmup';
import type { StreakInfo } from '../engine/achievements';
import { getWorkoutSwapOptions } from '../program/prescriptions';
import { SWAP_GROUP_LABELS, type SwappableSlot } from '../program/swapOptions';
import { NOTATION_LABEL, isSetupSpecific, loadNotationFor } from '../program/loadNotation';
import { lastLoggedFor } from '../engine/suggestions';
import type { LoadNotation, SwapReview } from '../types';
import { ProgressRing } from './ProgressRing';
import { StreakLabel } from './StreakLabel';
import { fmtCount } from '../engine/sessionValidity';
import { Avatar } from './Avatar';
import { BATTERY_FLAIR } from '../lib/perks';
import { CoachCard } from './CoachCard';
import { fromDateKey, type NextWorkout } from '../engine/schedule';
import type { CoachMessage } from '../engine/coach';
import { SessionOutlook, RunningCard } from './TodayDashboard';
import '../today.css';
import '../focus.css';
import '../equipment.css';
import { FocusPreview } from './FocusPreview';
import { WorkoutEstimate } from './WorkoutEstimate';
import { ExerciseNavigator } from './ExerciseNavigator';
import { repeatValues } from '../engine/workoutFlow';
import { useWorkoutNavigation } from '../lib/useWorkoutNavigation';
import { usePendingInput } from '../lib/usePendingInput';
import { pendingDecisionKey, pendingSetKey } from '../lib/pendingSetEdits';
import { computeTotalVolume } from '../engine/achievements';
import { liveMusclesForWorkout } from '../engine/muscles';
import { AnatomyMap } from './AnatomyMap';
import { formatWorkoutElapsed, workoutElapsedMs } from '../lib/workoutTimer';
import { useDragMove } from '../lib/useDragMove';
import { ExerciseHowTo } from './ExerciseHowTo';

interface TodayTabProps {
  onSaveEquipment: SaveEquipment;
  onPair: (slot: string, partner?: string) => void;
  /** Exercises the lifter adds to the workout themselves. */
  extras?: {
    onCustomize: (change: AccessoryChange) => Promise<void>;
    onAdd: (name: string) => Promise<boolean>;
    onAddSet: (slotId: string) => void;
    onRemoveSet: (slotId: string, setId: string) => void;
    onRemove: (slotId: string) => void;
  };
  /** Opens the new-cycle flow; offered once the 12 weeks are done. */
  onStartNewCycle?: () => void;
  profile: UserProfile | null;
  activeSession: WorkoutSession | null;
  onStartWorkout: () => void;
  saving: boolean;
  onViewChange: (view: 'full' | 'focus') => void;
  controlTarget: HTMLDivElement | null;
  restMountRef: React.Ref<HTMLDivElement>;
  onRestSlotChange?: (slotId?: string) => void;
  onLogSet: (slotId: string, setId: string, reps: number, load: number, rir: number, amrapDeclined?: boolean) => Promise<boolean>;
  onUndoSet: (slotId: string, setId: string) => Promise<boolean>;
  onBackoffDecision: (slotId: string, load: number) => void;
  onCompleteWorkout: () => void;
  onDiscardActiveWorkout: () => void;
  onPause: (slotId?: string) => void;
  onReorderExercise: (slotId: string, targetSlotId: string) => void;
  onSkipSession: () => void;
  onSwapExercise: (slotId: string, originalExerciseId: string, alternativeId: string) => void;
  onToggleWarmup: (slotId: string, stepId: string) => void;
  /** Save the lifter's note for one exercise, or for the whole workout. */
  onSaveNotes: () => void;
  onSetVariationTm?: (slotId: string, exerciseId: string, block: 1 | 2, value: number | null) => void;
  onClearLoads?: (slotId: string) => Promise<boolean>;
  coach?: CoachMessage | null;
  onDismissCoach?: (id: string) => void;
  /** The workout to do next, from the calendar. Falls back to the saved program position. */
  next?: NextWorkout | null;
  /** Unfinished workouts whose day has passed. */
  missed?: number;
  onMoveNext?: () => void;
  weekStrip?: React.ReactNode;
  streak?: StreakInfo;
  /** Set when last week's goal was missed: The Battery debuff, with the time it ends. */
  battery?: { until: number; missedCount: number } | null;
  history: WorkoutSession[];
  runs: RunSession[];
  onLogRun: () => void;
  onOpenProgram?: () => void;
  onOpenProgress?: () => void;
}

function formatSources(refs: SourceReference[]): string {
  return refs.map((ref) => `${ref.sheet}!${ref.ranges.join(',')}`).join(' · ');
}

export function TodayTab({
  onSaveEquipment,
  onPair,
  extras,
  onStartNewCycle,
  profile,
  activeSession,
  onStartWorkout,
  saving, onViewChange, controlTarget, restMountRef, onRestSlotChange,
  onLogSet,
  onUndoSet,
  onBackoffDecision,
  onCompleteWorkout,
  onDiscardActiveWorkout,
  onPause,
  onReorderExercise,
  onSkipSession,
  onSwapExercise,
  onSetVariationTm,
  onClearLoads,
  onToggleWarmup,
  onSaveNotes,
  coach,
  onDismissCoach,
  next,
  missed = 0,
  onMoveNext,
  weekStrip,
  streak,
  battery,
  history,
  runs,
  onLogRun,
  onOpenProgram,
  onOpenProgress,
}: TodayTabProps) {
  const [showHelp, setShowHelp] = useState(false);
  const [historyTarget, setHistoryTarget] = useState<Movement>();
  const [plateTarget, setPlateTarget] = useState<{
    targetWeight: number; barbellWeight: number; barName?: string; previousWeight?: number; gym?: GymProfile;
  }>();
  const [customizing, setCustomizing] = useState<LowerId | 'all' | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [reopened, setReopened] = useState<Record<string, boolean>>({});
  const [loadResets, setLoadResets] = useState<Record<string, number>>({});
  const clearLoads = async (slotId: string) => {
    if (!await onClearLoads?.(slotId)) return false;
    // Also clear edits that exist only in the inputs, even when the saved load was already blank.
    setLoadResets(values => ({ ...values, [slotId]: (values[slotId] ?? 0) + 1 }));
    return true;
  };
  // The load currently typed into each T1 exercise's first (RM) set, so the warm-up ramp follows it.
  const [topDraft, setTopDraft] = useState<Record<string, number | ''>>({});
  const { drag: exerciseDrag, bind: bindExerciseDrag } = useDragMove({
    canDrop: (key, target) => key !== target && Boolean(activeSession?.exercises.some((exercise) => exercise.slotId === target)),
    onDrop: onReorderExercise,
  });
  const focus = profile?.workoutView === 'focus' && !activeSession?.isEditingCompleted;
  const navigation = useWorkoutNavigation(activeSession, focus, !!profile?.autoAdvanceFull);
  const activeSlotId = navigation.flow?.current?.exercise.slotId;
  useEffect(() => { onRestSlotChange?.(activeSlotId); }, [onRestSlotChange, activeSlotId]);
  if (!profile) return <div className="p-6 text-center text-muted">Loading local profiles…</div>;

  const sheet = historyTarget && <ExerciseHistory movement={historyTarget} history={history} profile={profile}
    activeSession={activeSession} onSave={onSaveEquipment} onClose={() => setHistoryTarget(undefined)} />;
  const current = activeSession ?? next;
  const lower = current && groupOfDay(current.day) === 'legs' && !activeSession?.isEditingCompleted && activeSession?.workoutKind !== 'custom';
  const programmed = lower && (activeSession ? programExercises(activeSession) : getDayPrescription(current.week, current.day, profile).exercises);
  const editor = lower && programmed && customizing && extras && (
    <AccessorySheet key={profile.id} profile={profile} active={activeSession} week={current.week} day={current.day as 1 | 3}
      programmed={programmed} initialExercise={customizing === 'all' ? undefined : customizing}
      history={history} onChange={extras.onCustomize} onClose={() => setCustomizing(null)} />
  );
  const customize = lower && programmed && extras && (
    <AccessoryButtons profile={profile} active={activeSession} day={current.day as 1 | 3}
      programmed={programmed} onOpen={setCustomizing} />
  );

  if (!activeSession) {
    const slot = next ?? { week: profile.currentWeek, day: profile.currentDay, date: '', reason: 'upcoming' as const };
    const prescription = getDayPrescription(slot.week, slot.day, profile);
    const missing = missingTrainingMaxes(prescription, profile);
    const done = !next && Boolean(profile.cycleCompleted);
    const whenText = !slot.date ? '' : slot.reason === 'today' ? 'Today' : slot.reason === 'missed' ? `Missed · was ${fromDateKey(slot.date).toLocaleDateString(undefined, { weekday: 'long' })}` : fromDateKey(slot.date).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    const primary = prescription.exercises[0];
    const title = slot.rollover ? 'Rollover · ' + primary.exerciseName : primary.swappedFrom ? `Day ${slot.day} — ${primary.exerciseName}` : prescription.title;
    const cards: Record<DashboardCard, React.ReactNode> = {
      week: weekStrip,
      outlook: (
        <SessionOutlook rollover={slot.rollover} profile={profile} prescription={prescription} onOpenProgram={onOpenProgram} />
      ),
      plan: (
        <section className="card today-plan">
          <div className="today-split">
            <h2>{done ? 'Next cycle' : 'Next scheduled session'}</h2>
            {!done && onMoveNext && <button type="button" title="Move this workout" aria-label="Move this workout" onClick={onMoveNext}><CalendarPlus /> Move</button>}
          </div>
          {done ? (
            <>
              <p>Cycle complete. All 12 weeks are done. Nothing restarts on its own.</p>
              {onStartNewCycle && <button type="button" onClick={onStartNewCycle} className="btn-primary">Start the next cycle</button>}
            </>
          ) : (
            <>
              <div className="today-next">
                <span className="today-plan-icon"><Dumbbell size={24} aria-hidden /></span>
                <div className="min-w-0">
                  <strong>{title}</strong>
                  <div className="today-when">
                    {whenText && <span className={slot.reason === 'missed' ? 'text-bad' : ''}><Clock3 size={14} aria-hidden /> {whenText}</span>}
                    {missed > 0 && <span className="text-bad">{missed} missed workout{missed === 1 ? '' : 's'}</span>}
                  </div>
                </div>
              </div>
              {missing.length > 0 && (
                <div role="alert" className="p-3 rounded-xl border border-bad/40 bg-bad/10 text-sm text-bad">
                  <strong className="block">Personal setup required</strong>
                  <span className="text-xs">Enter {missing.join(', ')} on the Program tab. Workbook example weights are never used as profile data.</span>
                </div>
              )}
              <div className="today-plan-actions">
                <TapButton disabled={missing.length > 0} onClick={() => onStartWorkout()} className="btn-primary"><Play size={16} aria-hidden /> Start workout</TapButton>
                <button type="button" onClick={() => onSkipSession()} className="btn-secondary">Skip</button>
              </div>
              {customize}
            </>
          )}
        </section>
      ),
      goal: (
        <section className="card today-goal">
          <div className="today-split">
            <h2>Weekly goal</h2>
            {onOpenProgress && <button type="button" onClick={onOpenProgress}>History <ArrowUpRight /></button>}
          </div>
          {streak && <WeekCard profile={profile} streak={streak} battery={battery ?? null} />}
          {coach && onDismissCoach && <CoachCard message={coach} onDismiss={onDismissCoach} />}
        </section>
      ),
      runs: (
        <RunningCard runs={runs} onLogRun={onLogRun} />
      ),
      prescription: (
        <section id="workbook-prescription" className="card today-prescription" tabIndex={-1}>
          <div className="today-split">
            <h2>Workbook prescription</h2>
            <button type="button" onClick={() => setShowHelp(true)} aria-label="Set notation help"><HelpCircle />Notation</button>
          </div>
          <div className="today-rows">
            {prescription.exercises.map((slot) => (
              <article key={slot.slotId} className={`today-work border rounded-xl p-4 ${slot.ambiguity ? 'border-accent/40' : 'border-line'}`}>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-black px-2 py-0.5 rounded bg-sunk text-accent-ink">{slot.tier}</span>
                    <strong className="text-sm text-ink">
                      <HistoryTrigger movement={{ ...slot, loadNotation: loadNotationFor(slot.exerciseId, slot.exerciseName) }} onOpen={setHistoryTarget} />
                    </strong>
                    {slot.status !== 'work' && <span className="text-xs uppercase text-muted">{slot.status}</span>}
                  </div>
                  <ExerciseSwap
                    slot={slot}
                    week={slot.week}
                    day={slot.day}
                    settings={profile}
                    history={history}
                    onSetVariationTm={onSetVariationTm}
                    siblings={prescription.exercises.filter((other) => other.slotId !== slot.slotId && (other.status === 'work' || other.status === 'test'))}
                    onSwap={onSwapExercise}
                  />
                  {prescriptionSummary(slot, profile).map(line => <p key={line} className="text-xs text-muted mt-1">{line}</p>)}
                  {slot.ambiguity && <p className="text-xs text-accent-ink mt-2"><AlertTriangle className="inline w-3.5 h-3.5 mr-1" />{slot.ambiguity}</p>}
                </div>
                <SourceDetails refs={slot.sourceRefs} />
              </article>
            ))}
          </div>
        </section>
      ),
    };
    const order: DashboardCard[] = profile.dashboardOrder ?? ['outlook', 'plan', 'week', 'goal', 'runs', 'prescription'];
    return (
      <div className="today-dashboard" data-arranged={!!profile.dashboardOrder}>
        {sheet}
        {editor}
        <div className="today-intro">
          <h1 className="coast-title">
            {done ? 'Cycle complete.' : groupOfDay(slot.day) === 'legs' ? 'Lower body.' : 'Upper body.'}{' '}
            <span className="text-accent-ink">{done ? 'All 12 weeks.' : primary.exerciseName}</span>
          </h1>
          <p className="coast-subtitle">{done ? 'Your finished cycle stays in history.' : `Week ${slot.week} of 12 · ${slot.rollover ? 'Rollover' : dayLabel(slot) + ' of 4'}`}</p>
        </div>

        {order.map(id => <React.Fragment key={id}>
          {cards[id]}
          {id === 'goal' && <CornerCard rollover={slot.rollover} profile={profile} history={history} week={slot.week} day={slot.day} />}
        </React.Fragment>)}
        {showHelp && <HelpModal onClose={() => setShowHelp(false)} />}
      </div>
    );
  }

  const programCount = requiredExercises(activeSession).length;
  const { current: step, following, requiredDone, waiting, canDefer } = navigation.flow!;
  const nextWaiting = activeSession.exercises.find(item => item.slotId === waiting[0]);
  const busyControl = canDefer && (
    <button type="button" className="set-shortcut" disabled={saving || navigation.advancing}
      onClick={navigation.defer} title="Come back to this exercise after the others">Machine busy</button>
  );
  const currentSetId = step?.set.setId;
  const review = focus && navigation.review && activeSession.exercises.find(item => item.slotId === navigation.review && item.sets.every(set => set.completed));
  const last = focus && activeSession.exercises.flatMap(exercise => exercise.sets
    .filter(set => set.completed && set.timestamp != null).map(set => ({ exercise, set })))
    .reverse().sort((a, b) => b.set.timestamp! - a.set.timestamp!)[0];
  const undo = (exercise: LoggedExercise, set: LoggedSet) =>
    navigation.afterCommit(exercise.slotId, set.setId, () => onUndoSet(exercise.slotId, set.setId), false);

  return (
    <div className="session-view" data-focus={focus}>
      {focus && <span className="sr-only" role="status">{review ? 'Reviewing ' + review.exerciseName : step
        ? step.exercise.exerciseName + (step.decision ? ' · Choose back-off load' : ' · Set ' + (step.exercise.sets.indexOf(step.set) + 1))
        : 'All sets logged'}</span>}
      {navigation.open && <ExerciseNavigator session={activeSession} waiting={waiting} currentSlotId={step?.exercise.slotId}
        busy={saving} onClose={navigation.close} onReorder={onReorderExercise}
        onSelect={slotId => {
          setReopened(items => ({ ...items, [slotId]: true }));
          navigation.select(slotId);
        }} />}
      {sheet}
      {editor}
      {!focus && <div className="session-intro">
        <h1 className="coast-title">{activeSession.workoutKind === 'custom' ? (activeSession.customName ?? 'Custom workout') : <>Week {activeSession.week} <span className="text-accent-ink">· {dayLabel(activeSession)}</span></>}</h1>
        <div className="coast-subtitle">
          <span>{activeSession.isEditingCompleted ? 'Editing completed history' : 'Workout in progress'}</span>
          {step && <button type="button" className="session-jump" onClick={() => navigation.select(step.exercise.slotId)}>Go to set <ArrowDown size={15} aria-hidden /></button>}
        </div>
      </div>}
      <aside className="session-monitor" aria-label="Workout overview">
        <SessionProgress controlTarget={controlTarget} restMountRef={restMountRef} session={activeSession} profile={profile} history={history} onPause={() => onPause(step?.exercise.slotId)}
          focus={focus} saving={saving} onNavigate={navigation.show} onViewChange={view => { navigation.resume(); onViewChange(view); }} />
        {!focus && <div className="card session-controls">
          <div className="flex gap-2">
            <button type="button" onClick={onLogRun} className="btn-secondary flex-1"><Footprints size={17} aria-hidden /> Log a run</button>
            <button type="button" onClick={() => setShowHelp(true)} className="btn-secondary flex-1" aria-label="Set notation help"><HelpCircle size={17} aria-hidden /> Set guide</button>
          </div>
          {customize}
          <p className="mt-3 text-xs text-muted">Sets save automatically with this workout’s prescription and equipment settings.</p>
        </div>}
      </aside>
      <div className="session-log">
      {focus && review && <button className="btn-secondary" onClick={navigation.resume}>{step ? 'Return to current set' : 'Return to summary'}</button>}
      {focus && !review && !step && <section className="card workout-finished" tabIndex={-1}>
        <Check size={32} aria-hidden className="text-ok" />
        <h1>All sets logged</h1>
        <p>Review your sets or finish to save the workout to history.</p>
        <TapButton className="btn-primary w-full" onClick={onCompleteWorkout} disabled={saving}>Finish workout</TapButton>
      </section>}
      {focus && !review && requiredDone && step && <div className="card focus-optional">
        <span>Program complete · Optional sets left</span>
        <TapButton onClick={onCompleteWorkout} disabled={saving}>Finish workout</TapButton>
      </div>}
      {activeSession.exercises.map((exercise, exerciseIndex) => {
        const inputKey = `${activeSession.sessionId}:${exercise.slotId}:${exercise.exerciseId}:${exercise.loadNotation}`;
        const accessory = isLowerAccessory(exercise.exerciseId);
        const prior = exercise.isExtra && accessory && exercise.loadNotation
          ? lastExtraSet(history.filter(s => s.profileId === activeSession.profileId), exercise.exerciseId, activeSession.settingsSnapshot.unit, exercise.loadNotation) : null;
        const isActive = exercise.slotId === step?.exercise.slotId;
        if (focus && (review ? exercise !== review : !isActive)) return null;
        const focused = focus && !review;
        const custom = activeSession.workoutKind === 'custom';
        // An added exercise stays open so another set can always be added.
        const finished = !exercise.isExtra && exercise.sets.length > 0 && exercise.sets.every((set) => set.completed);
        if (!focus && finished && !reopened[exercise.slotId]) {
          return (
            <section key={exercise.slotId} data-date={exercise.slotId} {...bindExerciseDrag(exercise.slotId)} className="bg-surface border border-ok/40 rounded-2xl animate-pop">
              <button onClick={() => setReopened((value) => ({ ...value, [exercise.slotId]: true }))} aria-expanded={false} className="w-full min-h-12 px-4 flex items-center justify-between gap-3 text-left">
                <span className="flex items-center gap-2 min-w-0 text-sm">
                  <Check className="w-4 h-4 text-ok shrink-0" />
                  <strong className="truncate text-ink">{exercise.tier} · {exercise.exerciseName}</strong>
                  <span className="text-xs text-muted shrink-0">{exercise.sets.length}/{exercise.sets.length} sets</span>
                </span>
                <ChevronDown className="w-4 h-4 text-muted shrink-0" />
              </button>
            </section>
          );
        }
        const { unit, barbellWeight, equipmentIncrement } = activeSession.settingsSnapshot;
        const { gym, selected, bar, machine } = exerciseSetup(profile.equipment, exercise, unit);
        const canUseBar = selected.notation === 'barbell_total';
        const increment = selected.notation === 'per_dumbbell' ? gym?.dumbbellStep ?? equipmentIncrement : equipmentIncrement;
        const barWeight = canUseBar ? bar?.weight ?? barbellWeight : barbellWeight;
        const title = <HistoryTrigger movement={exercise} onOpen={setHistoryTarget} />;
        const pairing = <SupersetPicker session={activeSession} exercise={exercise} onPair={onPair} busy={saving} />;
        const swap = !exercise.isExtra && <ExerciseSwap
          slot={exercise}
          week={activeSession.week}
          day={activeSession.day}
          settings={activeSession.settingsSnapshot}
          history={history}
          onSetVariationTm={onSetVariationTm}
          onClearLoads={onClearLoads && clearLoads}
          siblings={activeSession.exercises.filter((other) => other.slotId !== exercise.slotId && (other.status === 'work' || other.status === 'test'))}
          locked={activeSession.isEditingCompleted || exercise.sets.some((set) => set.completed)}
          lockedReason={activeSession.isEditingCompleted ? 'Swaps are disabled while editing history.' : 'Completed sets stay attached to this exercise, so it cannot be replaced now. Undo them to swap it.'}
          onSwap={onSwapExercise}
        />;
        const setup = accessory && <p className="mt-2 text-sm text-ink-2">
            <strong>{NOTATION_LABEL[exercise.loadNotation ?? 'unspecified']}</strong>
            {exercise.exerciseId === 'bulgarian-split-squat' && ' · Reps per leg. Log both legs once.'}
            {isSetupSpecific(exercise.loadNotation) && ' · Match the previous machine setup.'}
            {prior && <span className="block">Last set · {prior.load} {activeSession.settingsSnapshot.unit} × {prior.reps}</span>}
          </p>;
        const note = <NoteField key={pendingNoteKey(activeSession, exercise)} session={activeSession} exercise={exercise} onSave={onSaveNotes} />;
        return (
        <section key={inputKey} tabIndex={-1} data-date={exercise.slotId} {...(focus ? {} : bindExerciseDrag(exercise.slotId))} style={{ transform: exerciseDrag?.key === exercise.slotId ? `translate(${exerciseDrag.dx}px, ${exerciseDrag.dy}px)` : undefined, zIndex: exerciseDrag?.key === exercise.slotId ? 45 : undefined, pointerEvents: exerciseDrag?.key === exercise.slotId ? 'none' : undefined } as React.CSSProperties} className={`exercise-card ${isActive ? 'exercise-card-active' : ''} ${exercise.manualLoadDecisionPending ? 'exercise-card-alert' : ''} ${exerciseDrag?.overDate === exercise.slotId ? 'ring-2 ring-accent' : ''}`}>
          {focused && step ? (
            <div className="focus-head">
              <div className="min-w-0">
                <p className="eyebrow">{custom ? 'Custom' : exercise.isExtra ? 'Optional' : exercise.tier} · Exercise {exerciseIndex + 1} of {activeSession.exercises.length}</p>
                <h1 aria-label={exercise.exerciseName}>{title}</h1>
              </div>
            </div>
          ) : <div className="exercise-head">
            <div className="mb-1 flex items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wider text-muted">{activeSession.workoutKind === 'custom' ? `Exercise ${exerciseIndex + 1} of ${programCount}` : exercise.isExtra ? 'Added by you' : `Exercise ${programExercises(activeSession).indexOf(exercise) + 1} of ${programCount}`}</p>
              <div className="flex items-center gap-1">
                <GripVertical className="h-4 w-4 text-muted" aria-label="Hold and drag to reorder" />
                <button type="button" disabled={exerciseIndex === 0} onClick={() => onReorderExercise(exercise.slotId, activeSession.exercises[exerciseIndex - 1].slotId)} className="flex h-9 w-9 items-center justify-center rounded-lg bg-paper disabled:opacity-30" aria-label={`Move ${exercise.exerciseName} up`}><ArrowUp className="h-4 w-4" /></button>
                <button type="button" disabled={exerciseIndex === activeSession.exercises.length - 1} onClick={() => onReorderExercise(activeSession.exercises[exerciseIndex + 1].slotId, exercise.slotId)} className="flex h-9 w-9 items-center justify-center rounded-lg bg-paper disabled:opacity-30" aria-label={`Move ${exercise.exerciseName} down`}><ArrowDown className="h-4 w-4" /></button>
              </div>
            </div>
            {finished && !focus && <button onClick={() => setReopened((value) => ({ ...value, [exercise.slotId]: false }))} className="mb-2 min-h-11 px-3 rounded-xl bg-sunk text-xs font-bold text-ink-2">Hide completed exercise</button>}
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-black px-2 py-0.5 rounded bg-sunk text-accent-ink">{activeSession.workoutKind === 'custom' ? 'Custom' : exercise.isExtra ? 'Extra' : exercise.tier}</span>
              <h2 className="font-black text-ink" aria-label={exercise.exerciseName}>{title}</h2>
              {exercise.status !== 'work' && <span className="text-xs uppercase text-muted">{exercise.status}</span>}
            </div>
            {swap}
            {pairing}
            {exercise.isExtra && setup}
            {exercise.notes && <p className="text-xs text-muted mt-1">{exercise.notes}</p>}
          </div>}
          {!focused && <ExerciseHowTo exerciseId={exercise.exerciseId} exerciseName={exercise.exerciseName} />}
          {focused && setup}
          {isActive && nextWaiting && <div className="waiting-exercises">
            <span role="status">{waiting.length} waiting · We’ll come back automatically</span>
            {navigation.waitingAtRisk && <span role="alert" className="text-bad">The waiting list may reset on reload.</span>}
            <button type="button" disabled={saving} onClick={() => navigation.select(nextWaiting.slotId)}>
              Return to {nextWaiting.exerciseName}
            </button>
          </div>}
          {(selected.setup || selected.note || machine || (canUseBar && bar)) && (
            <button type="button" className="saved-setup" onClick={() => setHistoryTarget(exercise)}>
              <strong>{gym?.name ?? 'My setup'}{machine && ' · ' + machine.name}{canUseBar && bar && ' · ' + bar.name + ' ' + bar.weight + ' ' + unit}</strong>
              {(selected.setup || selected.note) && <span>{selected.setup || selected.note}</span>}
            </button>
          )}

          {exercise.manualLoadDecisionPending && exercise.achievedRMReps != null && (
            <div tabIndex={-1} data-current={isActive && step?.decision}>
              {isActive && step?.decision && busyControl}
              <BackoffDecision session={activeSession} saving={saving} pendingKey={pendingDecisionKey(activeSession, exercise)} unit={activeSession.settingsSnapshot.unit} increment={activeSession.settingsSnapshot.equipmentIncrement} warning={exercise.rmMismatchWarning} onSave={(load) => onBackoffDecision(exercise.slotId, load)} />
            </div>
          )}

          {exercise.tier === 'T1' && exercise.sets.length > 0 && exercise.sets[0].type !== 'straight' && !activeSession.isEditingCompleted && (
            <WarmupList compact={focused}
              exercise={exercise}
              draftLoad={topDraft[inputKey]}
              barbell={barWeight}
              increment={activeSession.settingsSnapshot.equipmentIncrement}
              onToggle={(stepId) => onToggleWarmup(exercise.slotId, stepId)}
            />
          )}

          {exercise.sets.length === 0 ? (
            <div className="rounded-2xl bg-paper/60 border border-line p-3 text-xs text-muted">No logged sets for this {exercise.status} slot.</div>
          ) : exercise.sets.map((set, index) => {
            if (focused && (step?.decision || step?.set !== set)) return null;
            const editKey = pendingSetKey(activeSession, exercise, set);
            return <SetRow
              key={JSON.stringify([set.setId, editKey, loadResets[exercise.slotId]])}
              exerciseName={exercise.exerciseName} pendingKey={editKey} session={activeSession} focus={focused} saving={saving}
              blockRepeat={focused && navigation.advancing}
              repeat={activeSession.isEditingCompleted ? undefined : repeatValues(exercise, index)}
              busyControl={isActive && step?.set === set && !step.decision && busyControl}
              setCount={exercise.sets.length}
              extra={exercise.isExtra === true}
              onRemove={exercise.isExtra && extras && !set.completed && exercise.sets.length > 1 ? () => extras.onRemoveSet(exercise.slotId, set.setId) : undefined}
              large={profile.largeGymMode === true}
              onPlates={canUseBar ? targetWeight => setPlateTarget({
                targetWeight, gym, barbellWeight: barWeight, barName: bar?.name, previousWeight: lastSetWeight(exercise, unit),
              }) : undefined}
              set={set}
              setNumber={index + 1}
              unit={set.unit}
              increment={increment} weights={machine?.weights}
              onLoadChange={index === 0 && exercise.tier === 'T1' ? (value) => setTopDraft((drafts) => (drafts[inputKey] === value ? drafts : { ...drafts, [inputKey]: value })) : undefined}
              isCurrent={isActive && !step?.decision && set.setId === currentSetId}
              context={set.completed || (set.type !== 'rm_target' && set.type !== 'test') ? undefined : contextLine(historyKey(exercise), set.prescribedReps, history, set.unit, activeSession.sessionId)}
              disabled={Boolean(exercise.manualLoadDecisionPending && set.type === 'backoff')}
              onLog={(reps, load, rir, declined) => navigation.afterCommit(exercise.slotId, set.setId,
                () => onLogSet(exercise.slotId, set.setId, reps, load, rir, declined), true)}
              onUndo={() => undo(exercise, set)}
            />;
          })}
          {focused && !step?.decision && <FocusPreview step={following} session={activeSession} />}
          {focused ? <details className="focus-tools">
            <summary>Exercise tools &amp; notes</summary>
            {swap}
            {pairing}
            {exercise.notes && <p className="text-xs text-muted">{exercise.notes}</p>}
            <ExerciseHowTo exerciseId={exercise.exerciseId} exerciseName={exercise.exerciseName} />
            {note}
            {customize}
          </details> : note}
          {exercise.isExtra && extras && (
            <div className="flex gap-2">
              <button type="button" onClick={() => extras.onAddSet(exercise.slotId)} className="btn-secondary flex-1">Add set</button>
              {!exercise.sets.some((set) => set.completed) && <button type="button" onClick={() => extras.onRemove(exercise.slotId)} className="btn-danger" aria-label={`Remove ${exercise.exerciseName}`}>Remove</button>}
            </div>
          )}
          {!focused && !exercise.isExtra && <SourceDetails refs={exercise.sourceRefs} />}
        </section>
        );
      })}

      {focus ? <div className="focus-actions">
        {last && !review && <button type="button" disabled={saving} onClick={() => undo(last.exercise, last.set)}
          title={last.exercise.exerciseName}><RotateCcw size={15} aria-hidden />Undo last set</button>}
        {extras && <button type="button" onClick={() => setAddOpen(true)}><Plus size={15} aria-hidden />Add exercise</button>}
        {step && !requiredDone && <TapButton disabled={saving} onClick={onCompleteWorkout}>Finish</TapButton>}
      </div> : <>
      {extras && (
        <button type="button" onClick={() => setAddOpen(true)} className="btn-secondary w-full">Add exercise</button>
      )}

      <section className="card p-4"><NoteField key={pendingNoteKey(activeSession)} session={activeSession} onSave={onSaveNotes} /></section>

      <section className="grid grid-cols-3 gap-2">
        <button onClick={onDiscardActiveWorkout} className="min-h-12 bg-surface border border-line rounded-2xl text-xs font-bold text-bad">Discard draft</button>
        <button onClick={() => setShowHelp(true)} className="min-h-12 bg-surface border border-line rounded-2xl text-xs font-bold">Notation</button>
        <TapButton onClick={onCompleteWorkout} className="btn-primary px-1">{activeSession.isEditingCompleted ? 'Save edits' : 'Finish'}</TapButton>
      </section>
      </>}
      </div>
      {showHelp && <HelpModal onClose={() => setShowHelp(false)} />}
      {addOpen && extras && <AddExerciseSheet history={history} existingIds={activeSession.exercises.flatMap(item => [item.exerciseId, item.exerciseName])} onAdd={extras.onAdd} onClose={() => setAddOpen(false)} />}
      {plateTarget && <PlateCalculatorModal {...plateTarget} onClose={() => setPlateTarget(undefined)} unit={activeSession.settingsSnapshot.unit} />}
    </div>
  );
}

type SwapSlot = SwappableSlot & { swapReview?: SwapReview; loadNotation?: LoadNotation };

function ExerciseSwap({ slot, week, day, settings, history, siblings = [], locked = false, lockedReason, onSwap, onSetVariationTm, onClearLoads }: {
  slot: SwapSlot;
  week: number;
  day: number;
  settings: Pick<UserProfile, 'unit' | 'variationTrainingMaxes'>;
  history: WorkoutSession[];
  /** The final exercises in the day's other slots, so a swap that would repeat one is shown as unavailable. */
  siblings?: SwappableSlot[];
  locked?: boolean;
  lockedReason?: string;
  onSwap: (slotId: string, originalExerciseId: string, alternativeId: string) => void;
  onSetVariationTm?: (slotId: string, exerciseId: string, block: 1 | 2, value: number | null) => void;
  onClearLoads?: (slotId: string) => Promise<boolean>;
}) {
  const options = getWorkoutSwapOptions(week, day, slot, siblings);
  const selected = options?.alternatives.find(item => item.id === options.selectedId);
  const manual = selected?.fit === 'different';
  const review = slot.swapReview;
  const notation = slot.loadNotation ?? loadNotationFor(slot.exerciseId, slot.exerciseName);
  const last = lastLoggedFor(slot.exerciseId, history, isLowerAccessory(slot.exerciseId) ? notation : undefined);
  const variation = !manual && slot.swappedFrom && (slot.loadBasis?.kind === 'training_max' || slot.tier === 'T1');
  const block = week <= 6 ? 1 : 2;
  const variationMax = settings.variationTrainingMaxes?.[`${slot.exerciseId}:${block}`];
  if (!options && !review) return null;
  const reasonOf = (item: { disabledReason?: string; fit: string }) => (item.disabledReason ? 'unavailable' : '');
  return (
    <div className="mt-2">
      {review && (
        <div role="alert" className="mb-2 rounded-xl border border-bad/50 bg-bad/10 p-2 text-xs text-ink">
          <strong>Replacement needs review.</strong> Your saved replacement, {review.storedName}, does not apply here: {review.detail} Today shows the program exercise, {slot.exerciseName}. Pick another replacement below, or keep it.
        </div>
      )}
      {options && (
        <label className="flex items-center gap-2 text-xs uppercase font-bold tracking-wider text-muted">
          <span className="shrink-0">Swap · {SWAP_GROUP_LABELS[options.group]}</span>
          <select
            aria-label={`Swap ${options.original.exerciseName}`}
            value={options.selectedId}
            disabled={locked}
            onChange={(event) => {
              const id = event.target.value;
              const choice = options.alternatives.find(item => item.id === id);
              onSwap(slot.slotId, options.original.exerciseId, choice?.fit === 'different' ? `lower:${id}` : id);
            }}
            className="min-w-0 flex-1 min-h-9 bg-paper disabled:opacity-50 border border-line rounded-xl px-2 text-xs normal-case font-bold text-accent-ink"
          >
            <option value="" disabled={Boolean(options.originalDisabledReason)} title={options.originalDisabledReason}>Program: {options.original.exerciseName}</option>
            {(['direct', 'conditional', 'different'] as const).map((fit) => {
              const items = options.alternatives.filter((item) => item.fit === fit);
              if (items.length === 0) return null;
              const label = fit === 'direct' ? 'Same job' : fit === 'conditional' ? 'Changes the emphasis' : 'Different movement · choose your load';
              return (
                <optgroup key={fit} label={label}>
                  {items.map((item) => {
                    const why = reasonOf(item);
                    const detail = why || (item.fit === 'different' ? item.schemeSummary : item.schemeSummary && 'adjusted reps');
                    return <option key={item.id} value={item.id} disabled={Boolean(item.disabledReason)} title={item.disabledReason ?? item.schemeSummary}>
                      {item.name}{item.id === 'romanian-deadlift' && ' (RDL)'}{detail && ` · ${detail}`}
                    </option>;
                  })}
                </optgroup>
              );
            })}
          </select>
        </label>
      )}
      {options?.originalDisabledReason && <p className="mt-1 text-xs text-muted">{options.original.exerciseName} · {options.originalDisabledReason}</p>}
      {locked && lockedReason && <p className="mt-1 text-xs text-muted">{lockedReason}</p>}
      {options && options.alternatives.some((item) => item.disabledReason) && (
        <ul className="mt-1 space-y-0.5 text-xs text-muted">
          {options.alternatives.filter((item) => item.disabledReason).map((item) => <li key={item.id}>{item.name}: {item.disabledReason}</li>)}
        </ul>
      )}
      {!manual && selected?.schemeSummary && <p className="mt-1 text-xs text-muted">{selected.schemeSummary}.</p>}
      {selected?.note && <p className="mt-1 text-xs text-muted">{selected.note}</p>}
      {slot.swappedFrom && !locked && <p className="mt-1 text-xs text-muted">Swapped from {slot.swappedFrom.exerciseName}. Remembered for this slot while it is the same program exercise. {manual ? 'This replaces the required work, including any max test. Choose your own load.' : <>Suggestions use only {slot.exerciseName}’s own history{variation && ' or training max'}.</>}</p>}
      {variation && onSetVariationTm && (
        <label className="mt-2 flex items-center gap-2 text-xs font-bold text-ink">
          <span>{slot.exerciseName} training max ({settings.unit}, block {block})</span>
          <input
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            disabled={locked}
            defaultValue={variationMax ?? ''}
            key={`${slot.exerciseId}:${block}:${variationMax ?? ''}`}
            onBlur={(event) => {
              const input = event.currentTarget;
              const value = input.value === '' && !input.validity.badInput ? null : input.valueAsNumber;
              // Keep the saved max visible until the profile and workout commit together.
              input.value = variationMax?.toString() ?? '';
              if (value !== (variationMax ?? null)) onSetVariationTm(slot.slotId, slot.exerciseId, block, value);
            }}
            placeholder={slot.loadBasis?.kind === 'training_max' ? 'Required for loads' : 'Optional'}
            aria-label={`${slot.exerciseName} training max`}
            className="min-w-0 flex-1 min-h-9 rounded-xl border border-line bg-paper px-2 text-xs"
          />
        </label>
      )}
      <p className="mt-1 text-xs text-muted">Load: {NOTATION_LABEL[notation]}.{isSetupSpecific(notation) ? ' History applies to the same machine or setup.' : ''}</p>
      {last && (
        <p className="mt-1 text-xs text-muted">
          Last logged {slot.exerciseName}: {Number(last.load.toFixed(2))} {last.unit} × {last.reps} ({NOTATION_LABEL[last.notation]}). A suggested load is an estimate from that set, not measured ability.
        </p>
      )}
      {onClearLoads && isSetupSpecific(notation) && !locked && (
        <button type="button" onClick={() => onClearLoads(slot.slotId)} className="mt-1 min-h-9 rounded-xl bg-sunk px-3 text-xs font-bold text-ink-2">Different machine? Start blank</button>
      )}
    </div>
  );
}

function NoteField({ session, exercise, onSave }: {
  session: WorkoutSession; exercise?: LoggedExercise; onSave: () => void;
}) {
  const label = exercise ? 'Exercise note' : 'Workout note';
  const value = (exercise ? exercise.userNote : session.note) ?? '';
  const key = pendingNoteKey(session, exercise);
  const [text, setText] = useState(() => pendingNoteText(session, exercise) ?? value);
  const [failed, setFailed] = useState(() => noteAtRisk(key));
  const atRisk = failed && text !== value;
  const pending = pendingNoteText(session, exercise) !== undefined;
  useEffect(() => {
    if (!pending && !atRisk) setText(value);
  }, [value, pending, atRisk]);
  return (
    <details open={!!value || pending || atRisk} className="group">
      <summary className="flex min-h-9 cursor-pointer items-center text-xs font-bold uppercase tracking-wider text-muted">{pending || atRisk ? `${label} (unsaved)` : value ? `${label} (saved)` : `Add ${label.toLowerCase()}`}</summary>
      <textarea
        aria-label={label}
        value={text}
        maxLength={500}
        rows={2}
        onChange={event => {
          setText(event.target.value);
          setFailed(!stageNote(session, exercise, event.target.value));
        }}
        onBlur={onSave}
        placeholder="Technique, pain, equipment, how it felt…"
        className="field mt-1 min-h-16 py-2 text-sm"
      />
      {atRisk && <p role="alert" className="text-xs text-bad">{pending
        ? 'Note recovery is unavailable. Keep this open until the workout saves.'
        : 'This note changed in another tab. Copy your text before reloading.'}</p>}
    </details>
  );
}

function WeekCard({ profile, streak, battery }: { profile: UserProfile; streak: StreakInfo; battery: { until: number; missedCount: number } | null }) {
  const name = profile.name;
  const remaining = fmtCount(Math.max(0, streak.weeklyGoal - streak.weeklyCount));
  const headline = streak.goalMet
    ? 'Weekly goal crushed!'
    : streak.weeklyCount === 0
      ? `Ready when you are, ${name}`
      : `${remaining} more to hit your weekly goal`;
  return (
    <div className="today-goal-row">
      <ProgressRing value={streak.weeklyCount} max={streak.weeklyGoal}>
        <span className="today-ring-count">{fmtCount(streak.weeklyCount)}/{streak.weeklyGoal}</span>
      </ProgressRing>
      <div className="min-w-0 flex-1">
        <p className="text-ink font-semibold text-sm">{headline}</p>
        {battery && <p className="text-xs font-bold text-bad mt-0.5">The Battery until Monday. Last week: {fmtCount(battery.missedCount)} of {streak.weeklyGoal} sessions.</p>}
        <p className="text-xs text-muted mt-0.5">
          {streak.streakWeeks > 0
            ? <StreakLabel weeks={streak.streakWeeks} />
            : 'Hit your weekly goal to start a streak'}
        </p>
      </div>
      <Avatar profile={battery ? { ...profile, flair: BATTERY_FLAIR } : profile} size={44} />
    </div>
  );
}

function SessionProgress({ session, profile, history, onPause, focus, saving, onNavigate, onViewChange, controlTarget, restMountRef }: Pick<TodayTabProps, 'controlTarget' | 'restMountRef'> & {
  session: WorkoutSession;
  profile: UserProfile;
  history: WorkoutSession[];
  onPause: (slotId?: string) => void;
  focus: boolean;
  saving: boolean;
  onNavigate: () => void;
  onViewChange: TodayTabProps['onViewChange'];
}) {
  // The bar is about the program's own sets; extras the lifter adds don't move it.
  const sets = requiredExercises(session).flatMap((exercise) => exercise.sets);
  const done = sets.filter((set) => set.completed).length;
  const pct = sets.length ? Math.round((done / sets.length) * 100) : 0;
  const volume = React.useMemo(() => computeTotalVolume(session), [session]);
  const muscles = React.useMemo(() => focus ? null : liveMusclesForWorkout(session), [session, focus]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (session.timer?.runningSince === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [session.timer?.runningSince]);
  const running = session.timer?.runningSince !== null;
  const elapsed = formatWorkoutElapsed(workoutElapsedMs(session, now));
  const allDone = sets.length > 0 && done === sets.length;
  const navigator = (
    <div className="workout-exercises">
      <button type="button" aria-label="Open exercise navigator" aria-haspopup="dialog" onClick={onNavigate}>
        <ProgressRing value={done} max={sets.length} size={22} stroke={3} label={done + ' logged sets'}>
          {allDone ? <Check aria-hidden /> : <List aria-hidden />}
        </ProgressRing>
        <span>Exercises<strong>{done}/{sets.length} sets</strong></span>
      </button>
      <div role="progressbar" aria-label="Sets completed" aria-valuemin={0} aria-valuemax={sets.length}
        aria-valuenow={done} aria-valuetext={done + ' of ' + sets.length + ' sets · ' + pct + '%'}>
        <div style={{ width: pct + '%' }} />
      </div>
    </div>
  );
  return (
    <>
    <div className="card session-stats workout-overview" role="group" aria-label="Live workout statistics">
      <div>
        <div className="workout-volume">Volume <strong>{volume.toLocaleString()}</strong> {session.settingsSnapshot.unit}</div>
        {allDone ? <span className="text-ok">All sets done — nice work!</span> : <WorkoutEstimate session={session} history={history} now={now} />}
      </div>
      {session.isEditingCompleted
        ? <><span>Elapsed {elapsed}</span>{navigator}</>
        : controlTarget && createPortal(
          <div className="workout-controls" role="group" aria-label="Workout controls">
            {navigator}
            <button type="button" onClick={() => onPause()} disabled={saving || !running} aria-label="Pause workout" aria-describedby="workout-elapsed">
              <Pause aria-hidden /><span>Pause<strong id="workout-elapsed"><span className="sr-only">Elapsed </span>{elapsed}</strong></span>
            </button>
            <div ref={restMountRef} />
            <button type="button" className="workout-view" disabled={saving} onClick={() => onViewChange(focus ? 'full' : 'focus')}>
              {focus ? <><Maximize aria-hidden />Full view</> : <><Minimize aria-hidden />Focus mode</>}
            </button>
          </div>, controlTarget
        )}
    </div>
    {muscles && <AnatomyMap gender={profile.gender ?? 'male'} muscles={muscles} compact />}
    </>
  );
}

function SetRow({ exerciseName, set, session, pendingKey, focus, saving, blockRepeat, repeat, busyControl, setCount, setNumber, unit, increment, weights, disabled, isCurrent, context, large = false, onPlates, onRemove, extra = false, onLoadChange, onLog, onUndo }: {
  exerciseName: string;
  set: LoggedSet;
  session: WorkoutSession;
  pendingKey: string;
  focus: boolean;
  saving: boolean;
  blockRepeat: boolean;
  repeat?: ReturnType<typeof repeatValues>;
  busyControl?: React.ReactNode;
  setCount: number;
  setNumber: number;
  unit: 'lb' | 'kg';
  increment: number;
  weights?: number[];
  disabled: boolean;
  isCurrent: boolean;
  context?: string;
  /** Large gym mode: bigger numbers and tap targets. */
  large?: boolean;
  /** Opens the plate calculator for the typed load. */
  onPlates?: (weight: number) => void;
  /** Set only for an added exercise's unlogged set: takes that set out again. */
  onRemove?: () => void;
  /** An added exercise's set: no prescribed target to show. */
  extra?: boolean;
  onLoadChange?: (value: number | '') => void;
  onLog: (reps: number, load: number, rir: number, declined?: boolean) => void;
  onUndo: () => void;
}) {
  // Undefined follows automatic suggestions. Both zero and an explicitly cleared input are edits.
  const { edit, atRisk, update } = usePendingInput(pendingKey, session);
  const manualLoad = edit.load;
  const load = manualLoad ?? set.load ?? '';
  const reps = edit.reps ?? set.actualReps ?? (set.type === 'mrs' || set.customMode === 'failure' ? '' : set.prescribedReps);
  const rir = edit.rir ?? set.rir ?? 2;
  const setLoad = (value?: number | '') => update({ ...edit, load: value });
  const setReps = (value: number | '') => update({ ...edit, reps: value });
  const setRir = (value: number) => update({ ...edit, rir: value });
  useEffect(() => { onLoadChange?.(load); }, [load]);

  if (set.completed) {
    return (
      <div className="animate-pop bg-ok/10 border border-ok/40 rounded-2xl p-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs"><Check className="w-4 h-4 text-ok" /><strong>Set {setNumber}</strong><span className="font-mono text-ink-2">{set.actualReps} reps @ {set.load} {set.unit}</span>{set.amrapDeclined && <span className="text-muted">AMRAP declined</span>}</div>
        <button disabled={saving} onClick={onUndo} className="min-h-11 min-w-11 flex items-center justify-center rounded-xl text-muted" aria-label={`Undo set ${setNumber}`}><RotateCcw className="w-4 h-4" /></button>
      </div>
    );
  }

  function quickRepeat() {
    if (!repeat || saving || disabled || blockRepeat) return;
    const conflict = (edit.load !== undefined && edit.load !== repeat.load) ||
      (edit.reps !== undefined && edit.reps !== repeat.reps);
    if (conflict && !window.confirm(`Replace the weight and reps you entered with ${repeat.load} ${unit} × ${repeat.reps}?`)) return;
    update({ ...edit, ...repeat });
  }

  const problem = setInputProblem(load, reps);
  const canLog = !disabled && load !== '' && reps !== '' && problem === null;
  return (
    <fieldset disabled={saving} tabIndex={-1} data-current={isCurrent} data-large={large} className={`log-set rounded-2xl p-3 border ${isCurrent ? 'bg-paper border-accent/70 ring-1 ring-accent/30' : 'bg-paper/40 border-line/70'} ${disabled ? 'opacity-50' : ''}`}>
      <legend className="sr-only">{exerciseName} · Set {setNumber} of {setCount}</legend>
      {isCurrent && !focus && <p className="mb-1 text-xs font-black uppercase tracking-wider text-accent-ink">Up next</p>}
      {context && <p className="mb-2 text-xs text-muted">{context}</p>}
      <div className="flex justify-between gap-2 items-center mb-2">
        <div className="text-xs"><strong>Set {setNumber}{focus && ` of ${setCount} ·`}</strong> <span className="text-muted">{set.customMode === 'failure' ? 'to failure' : set.customMode === 'drop' ? `drop stage ${(set.dropStage ?? 0) + 1} · target ${set.prescribedReps}` : extra ? 'your set' : set.type === 'mrs' ? 'MRS · reps may decline' : `target ${set.prescribedReps}${set.isAmrap ? '+' : ''}`}</span></div>
        {onRemove && <button type="button" onClick={onRemove} className="min-h-9 rounded-lg px-2 text-xs font-bold text-muted underline underline-offset-2" aria-label={`Remove set ${setNumber}`}>Remove set</button>}
        {set.isAmrap && <span className="text-xs px-2 py-0.5 rounded bg-bad/10 text-bad">optional rep-out</span>}
      </div>
      <div className="set-inputs">
        <Stepper large={large} label={`Load (${unit})`} value={load} step={increment} weights={weights} onChange={setLoad} />
        <Stepper large={large} label="Achieved reps" value={reps} step={1} onChange={setReps} />
        <label className="text-xs uppercase font-bold text-muted">RIR<select disabled={set.customMode === 'failure'} value={set.customMode === 'failure' ? 0 : rir} onChange={(event) => setRir(Number(event.target.value))} className="block mt-1 min-h-10 bg-surface border border-line rounded-xl px-2 text-xs text-accent-ink disabled:opacity-60"><option value={0}>0</option><option value={1}>1</option><option value={2}>2</option><option value={3}>3+</option></select></label>
      </div>
      <div className="set-shortcuts">
        {repeat && !disabled && (
          <button type="button" disabled={blockRepeat} onClick={quickRepeat} className="set-shortcut">
            Quick repeat · {repeat.load} {unit} × {repeat.reps}
          </button>
        )}
        {busyControl}
        {onPlates && load !== '' && Number(load) > 0 && (
          <button type="button" onClick={() => onPlates(Number(load))} className="set-shortcut">Plates for {Number(load)} {unit}</button>
        )}
      </div>
      {problem && <p role="alert" className="mt-2 text-xs font-bold text-bad">{problem}</p>}
      {atRisk && <p className="mt-2 text-xs text-bad" role="alert">This edit could not be stored on this device. Log it before leaving.</p>}
      {Object.values(edit).some(value => value !== undefined) && (
        <div className="pending-set-edit">
          <span>Log the set to save your edit.</span>
          <button type="button" onClick={() => update({})}>Reset edit</button>
          {manualLoad !== undefined && manualLoad !== set.load && set.load !== null && <button type="button" onClick={() => setLoad(undefined)} className="min-h-9 font-bold text-accent-ink">Use {set.load} {unit} instead</button>}
        </div>
      )}
      {set.suggested && load !== '' && Number(load) === set.load && (
        <p className="mt-2 text-xs font-semibold text-accent-ink">{set.suggested === 'tm' ? 'Suggested from your training max. Adjust to what you can do today.' : 'Suggested from last time. Adjust to what you can do today.'}</p>
      )}
      <div className="flex gap-2 mt-3">
        <TapButton data-log-set grow disabled={!canLog || saving || blockRepeat} onClick={() => onLog(Number(reps), Number(load), set.customMode === 'failure' ? 0 : rir)} className={`flex-1 bg-accent disabled:bg-sunk disabled:text-muted text-on-accent rounded-xl font-black uppercase active:scale-[0.98] transition ${large ? 'min-h-16 text-lg' : isCurrent ? 'min-h-12 text-sm' : 'min-h-11 text-xs'}`}>Log set</TapButton>
        {set.isAmrap && <TapButton disabled={saving || blockRepeat || disabled || load === '' || (problem !== null && Number(load) < 0)} onClick={() => onLog(set.prescribedReps, Number(load), rir, true)} className="px-3 min-h-11 bg-sunk rounded-xl text-xs font-bold">Log prescribed reps, no AMRAP</TapButton>}
      </div>
    </fieldset>
  );
}

function Stepper({ label, value, step, weights, onChange, large = false }: { label: string; weights?: number[]; value: number | ''; step: number; onChange: (value: number | '') => void; large?: boolean }) {
  const inputId = React.useId();
  return (
    <label htmlFor={inputId} className="text-xs uppercase font-bold text-muted min-w-0">{label}
 <div className={`flex mt-1 ${large ? 'min-h-16' : 'min-h-11'} bg-surface border border-line rounded-xl overflow-hidden focus-within:ring-2 focus-within:ring-accent`}>
        <TapButton data-haptic="step" onClick={() => onChange(stepWeight(value, -1, step, weights))} className={`${large ? 'px-4 min-w-14' : 'px-3 min-w-9'} bg-sunk`} aria-label={`Decrease ${label}`}><Minus className={large ? 'w-5 h-5' : 'w-3 h-3'} /></TapButton>
        <input id={inputId} type="number" inputMode={label === 'Achieved reps' ? 'numeric' : 'decimal'} step={weights?.length ? "any" : step} value={value} onChange={(event) => onChange(event.target.value === '' ? '' : Number(event.target.value))} className={`w-full min-w-0 bg-transparent text-center font-mono text-ink outline-none ${large ? 'text-2xl font-black' : 'text-sm'}`} />
        <TapButton data-haptic="step" onClick={() => onChange(stepWeight(value, 1, step, weights))} className={`${large ? 'px-4 min-w-14' : 'px-3 min-w-9'} bg-sunk`} aria-label={`Increase ${label}`}><Plus className={large ? 'w-5 h-5' : 'w-3 h-3'} /></TapButton>
      </div>
    </label>
  );
}

function BackoffDecision({ unit, increment, warning, onSave, session, saving, pendingKey }: {
  unit: string;
  increment: number;
  warning?: string;
  onSave: (load: number) => void;
  session: WorkoutSession;
  saving: boolean;
  pendingKey: string;
}) {
  const { edit, atRisk, update } = usePendingInput(pendingKey, session);
  const load = edit.load ?? '';
  return (
    <fieldset disabled={saving} className="bg-bad/10 border border-bad/40 rounded-2xl p-3">
      <p role="alert" className="text-xs text-bad"><AlertTriangle className="inline w-4 h-4 mr-1" />{warning}</p>
      <div className="flex gap-2 mt-2">
        <input type="number" step={increment} value={load} onChange={event => update({ load: event.target.value === '' ? '' : Number(event.target.value) })}
          placeholder={`Back-off load (${unit})`} aria-label={`Back-off load (${unit})`} className="flex-1 min-w-0 bg-paper border border-bad/40 rounded-xl px-3 py-2 text-sm" />
        <button disabled={load === '' || load <= 0} onClick={() => onSave(Number(load))} className="px-3 bg-bad disabled:opacity-40 text-on-accent rounded-xl text-xs font-bold">Use load</button>
      </div>
      {atRisk && <p role="alert" className="text-xs text-bad">This load could not be stored. Confirm it before leaving.</p>}
    </fieldset>
  );
}

function WarmupList({ exercise, draftLoad, barbell, increment, onToggle, compact }: {
  compact?: boolean;
  exercise: LoggedExercise;
  draftLoad: number | '' | undefined;
  barbell: number;
  increment: number;
  onToggle: (stepId: string) => void;
}) {
  const top = exercise.sets[0];
  const topLoad = draftLoad === undefined ? top.load : draftLoad === '' ? null : draftLoad;
  const steps = warmupSets({ topLoad, topReps: top.prescribedReps, barbell, increment });
  if (!steps.length) return null;
  const done = exercise.warmupsDone ?? [];
  const doneCount = steps.filter((step) => done.includes(step.id)).length;
  const allDone = doneCount === steps.length;
  return (
    <details open={!compact && !allDone && !top.completed} className="rounded-xl border border-line bg-sunk/50 px-3">
      <summary className="flex min-h-11 cursor-pointer items-center justify-between text-sm font-bold text-ink-2">
        <span>Warm-up</span>
        <span className="text-xs font-semibold text-muted">{doneCount} of {steps.length} done</span>
      </summary>
      <ul className="pb-2">
        {steps.map((step) => {
          const checked = done.includes(step.id);
          return (
            <li key={step.id}>
              <button type="button" role="checkbox" aria-checked={checked} onClick={() => onToggle(step.id)} className="flex min-h-11 w-full items-center gap-3 text-left">
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${checked ? 'border-ok bg-ok text-on-accent' : 'border-line bg-surface'}`}>{checked && <Check className="h-4 w-4" />}</span>
                <span className={`text-sm font-bold ${checked ? 'text-muted line-through' : 'text-ink'}`}>{step.label}</span>
                <span className="ml-auto font-mono text-sm text-ink-2">{step.reps} × {step.load} {top.unit}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function SourceDetails({ refs }: { refs: SourceReference[] }) {
  return (
    <details className="text-xs">
      <summary className="min-h-9 flex items-center cursor-pointer text-muted">Prescription details</summary>
      <p className="text-xs text-muted font-mono break-all pb-1">{formatSources(refs)}</p>
    </details>
  );
}

function contextLine(exerciseId: string, reps: number, history: WorkoutSession[], unit: 'lb' | 'kg', sessionId: string): string {
  const { last, best } = priorContext(exerciseId, reps, history, unit, sessionId);
  if (last === null || best === null) return `First time at ${reps} reps. This set becomes your benchmark.`;
  const n = (value: number) => Number(value.toFixed(2));
  return `At ${reps} reps · Last time ${n(last)} ${unit} · Best ${n(best)} ${unit}`;
}

function HelpModal({ onClose }: { onClose: () => void }) {
  const dialogRef = useDialog({ onClose });
  return <div className="fixed inset-0 z-50 bg-paper/85 p-4 flex items-center justify-center"><div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Set notation" className="w-full max-w-sm max-h-[85vh] overflow-y-auto card p-5 space-y-3"><h2 className="text-xl font-black text-accent-ink">Set notation</h2><p className="text-xs text-ink-2"><strong>3+</strong> is three total work sets; the last set may be extended as an optional AMRAP.</p><p className="text-xs text-ink-2"><strong>3MRS</strong> is one target-RM set followed by three additional max-rep sets: four logged sets total. MRS reps may decline.</p><p className="text-xs text-ink-2">Prescribed reps and achieved reps are stored separately. Block 2 main-lift back-offs use the achieved target-RM load only when the intended rep target is hit; otherwise you must choose a load.</p><button onClick={onClose} className="w-full min-h-11 rounded-xl bg-sunk font-bold text-sm">Close</button></div></div>;
}
