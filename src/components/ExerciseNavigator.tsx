import { useEffect, useRef, useState } from 'react';
import { dayLabel } from '../engine/schedule';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, Check, CornerDownLeft, X } from 'lucide-react';
import { useDialog } from '../lib/useDialog';
import type { WorkoutSession } from '../types';
import '../navigator.css';

interface NavigatorProps {
  session: WorkoutSession;
  currentSlotId?: string;
  waiting?: string[];
  onSelect: (slotId: string) => void;
  onClose: () => void;
  onReorder: (slotId: string, targetSlotId: string) => void;
  busy: boolean;
}

export function ExerciseNavigator({ session, currentSlotId, waiting = [], onSelect, onClose, onReorder, busy }: NavigatorProps) {
  const dialog = useDialog({ onClose });
  const list = useRef<HTMLOListElement>(null);
  const move = useRef<{ slotId: string; from: number; direction: number } | null>(null);
  const [message, setMessage] = useState('');
  const { exercises } = session;
  const custom = session.workoutKind === 'custom';
  const current = exercises.find(item => item.slotId === currentSlotId && item.sets.some(set => !set.completed));

  useEffect(() => {
    list.current?.querySelector('[aria-current="step"]')?.scrollIntoView({ block: 'nearest' });
  }, []);

  // Follow the moved row only when its new position arrives from committed storage.
  useEffect(() => {
    const moved = move.current;
    if (!moved || busy) return;
    move.current = null;
    const index = exercises.findIndex(item => item.slotId === moved.slotId);
    if (index < 0 || index === moved.from) return;
    const row = list.current?.children[index];
    const arrow = row?.querySelector<HTMLButtonElement>(`[data-direction="${moved.direction}"]:enabled`);
    (arrow ?? row?.querySelector<HTMLButtonElement>('button:enabled'))?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
    setMessage(`${exercises[index].exerciseName} moved to position ${index + 1} of ${exercises.length}.`);
  }, [busy, exercises]);

  return createPortal(
    <div className="exercise-nav-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog} className="exercise-nav" role="dialog" aria-modal="true" aria-label="Exercise navigator" tabIndex={-1}>
        <header>
          <div className="min-w-0">
            <p className="eyebrow truncate">{custom ? session.customName || 'Custom workout' : `Week ${session.week} · ${dayLabel(session)}`}</p>
            <h2 className="text-2xl">Exercises</h2>
          </div>
          <button type="button" className="exercise-nav-icon" aria-label="Close exercise navigator" onClick={onClose}><X size={19} /></button>
        </header>
        <ol ref={list} aria-label="Workout order" aria-busy={busy}>
          {exercises.map((exercise, index) => {
            const { slotId, exerciseName, sets } = exercise;
            const done = sets.filter(set => set.completed).length;
            const complete = sets.length > 0 && done === sets.length;
            const active = slotId === current?.slotId;
            const kind = custom ? 'Custom' : exercise.isExtra ? 'Optional' : exercise.tier;
            const count = sets.length ? `${done} of ${sets.length} ${sets.length === 1 ? 'set' : 'sets'}` : exercise.status === 'rest' ? 'Rest' : 'No sets';
            const queued = waiting.includes(slotId);
            const status = queued ? 'Machine busy' : exercise.manualLoadDecisionPending ? 'Choose back-off load' : active ? 'Current' : complete ? 'Complete' : '';
            return (
              <li key={slotId} data-active={active}>
                <button type="button" className="exercise-nav-jump" aria-current={active ? 'step' : undefined}
                  aria-label={[`Go to ${exerciseName}`, kind, count, status].filter(Boolean).join(', ')}
                  disabled={busy || !sets.length} onClick={() => onSelect(slotId)}>
                  <span className="exercise-nav-index" aria-hidden="true">
                    {complete ? <Check size={17} className="text-ok" /> : index + 1}
                  </span>
                  <span className="min-w-0">
                    <strong className="block">{exerciseName}</strong>
                    <span className="block text-xs text-muted">{kind} · {count}
                      {status && <span className={queued || exercise.manualLoadDecisionPending ? 'text-warn' : active ? 'text-accent-ink' : 'text-ok'}> · {status}</span>}
                    </span>
                  </span>
                </button>
                {[-1, 1].map(direction => {
                  const target = exercises[index + direction];
                  return (
                    <button type="button" key={direction} data-direction={direction} className="exercise-nav-icon"
                      disabled={busy || !target} aria-label={`Move ${exerciseName} ${direction < 0 ? 'up' : 'down'}`}
                      onClick={() => {
                        move.current = { slotId, from: index, direction };
                        onReorder(slotId, target.slotId);
                      }}>
                      {direction < 0 ? <ArrowUp size={17} /> : <ArrowDown size={17} />}
                    </button>
                  );
                })}
              </li>
            );
          })}
        </ol>
        <span className="sr-only" role="status">{message}</span>
        {current && <footer>
          <button type="button" className="btn-primary w-full" disabled={busy} onClick={() => onSelect(current.slotId)}>
            <CornerDownLeft size={17} aria-hidden /> Return to current set
          </button>
        </footer>}
      </div>
    </div>, document.body,
  );
}
