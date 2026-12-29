import { createPortal } from 'react-dom';
import { Pause, Play } from 'lucide-react';
import { workoutFlow } from '../engine/workoutFlow';
import { requiredExercises } from '../engine/extras';
import { formatWorkoutElapsed, workoutElapsedMs } from '../lib/workoutTimer';
import { useDialog } from '../lib/useDialog';
import type { WorkoutSession } from '../types';
import { TapButton } from './TapButton';
import './pause.css';

export function PausedWorkout({ session, onResume, busy }: {
  session: WorkoutSession; onResume: () => void; busy: boolean;
}) {
  // Only an explicit resume can restart a workout. Keep the logger mounted
  // behind the inert backdrop, including any unlogged inputs.
  const dialog = useDialog({ onClose: () => {} });
  const { current } = workoutFlow(session, session.timer?.pausedSlotId);
  const sets = requiredExercises(session).flatMap(row => row.sets);
  const completed = sets.filter(set => set.completed).length;
  const rest = session.timer?.pausedRestMs ?? 0;
  return createPortal(
    <div className="pause-curtain">
      <section role="dialog" aria-modal="true" aria-labelledby="pause-title" className="card pause-panel"
        ref={dialog} tabIndex={-1}>
        <div className="pause-symbol"><Pause size={24} aria-hidden fill="currentColor" /></div>
        <h1 id="pause-title">Workout paused</h1>
        <div className="pause-time" aria-label="Active time">{formatWorkoutElapsed(workoutElapsedMs(session))}</div>
        <div className="pause-next">
          <p className="eyebrow">{current ? current.decision ? 'Choose back-off load'
            : 'Set ' + (current.exercise.sets.indexOf(current.set) + 1) + ' of ' + current.exercise.sets.length
            : 'Ready to finish'}</p>
          <h2>{current?.exercise.exerciseName ?? 'All sets logged'}</h2>
        </div>
        <dl>
          <div><dt>Sets logged</dt><dd>{completed} / {sets.length}</dd></div>
          <div><dt>Rest left</dt><dd>{rest ? formatWorkoutElapsed(Math.ceil(rest / 1000) * 1000) : '—'}</dd></div>
        </dl>
        <TapButton className="btn-primary w-full" disabled={busy} onClick={onResume}>
          <Play aria-hidden size={18} fill="currentColor" />{busy ? 'Resuming…' : 'Resume workout'}
        </TapButton>
      </section>
    </div>, document.body,
  );
}
