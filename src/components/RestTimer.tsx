import { TapButton } from './TapButton';
import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Timer, X } from 'lucide-react';
import { MAX_REST, MIN_REST, defaultRestSeconds, validRestSeconds } from '../engine/smartRest';
import { pairedWith } from '../engine/supersets';
import type { UserProfile, WorkoutSession } from '../types';
import { feedback } from '../lib/feedback';
import { useDialog } from '../lib/useDialog';

export interface RestRequest {
  id: number;
  /** Zero ends an automatic rest without signaling that its countdown finished. */
  seconds: number;
}

interface Preferences {
  profile: UserProfile;
  session: WorkoutSession;
  slotId?: string;
  saving: boolean;
  onSave: (exerciseId: string, seconds?: number) => Promise<boolean>;
}

interface RestTimerProps {
  preferences?: Preferences;
  remainingRef?: React.Ref<() => number>;
  /** Undefined while running. A paused workout may have zero rest remaining. */
  frozenMs?: number;
  focusTarget?: HTMLDivElement | null;
  /** Bump `id` to start a rest countdown without opening the panel (auto-start after a set). */
  restRequest?: RestRequest | null;
  /** Completed-set count; any change (a set logged or undone) acknowledges a finished rest. */
  setsLogged?: number;
  defaultT1Sec?: number;
  defaultT2Sec?: number;
  defaultT3Sec?: number;
  /** Whose timer this is. Each profile keeps its own, so two people sharing a phone never see each other's countdown. */
  profileId?: string;
}

const formatTime = (secs: number) => `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

function ExerciseRest({ profile, session, slotId, saving, onSave, onStart }: Preferences & { onStart: (seconds: number) => void }) {
  const [selection, setSelection] = useState(slotId);
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState(false);
  const options = session.exercises.filter(ex => ex.sets.length);
  const exercise = options.find(ex => ex.slotId === selection)
    ?? options.find(ex => ex.sets.some(set => !set.completed)) ?? options[0];
  if (!exercise) return null;
  const preference = profile.restSecondsByExercise?.[exercise.exerciseId];
  const saved = validRestSeconds(preference) ? preference : undefined;
  const seconds = saved ?? defaultRestSeconds(exercise.tier);
  const paired = pairedWith(session, exercise.slotId);
  const save = async (seconds?: number) => {
    const success = await onSave(exercise.exerciseId, seconds);
    setError(!success);
    if (success) setDraft(undefined);
  };
  const button = 'min-h-11 rounded-xl px-2 font-bold border border-line bg-sunk disabled:opacity-50';

  return (
    <section className="mt-3 pt-3 border-t border-line text-xs space-y-2" aria-label="Exercise rest">
      <div className="flex justify-between items-center">
        <strong>Exercise rest</strong>
        <span className="text-muted">Auto-start {profile.autoStartRest ? 'on' : 'off'}</span>
      </div>
      <select aria-label="Rest exercise" className="w-full min-h-11 rounded-xl bg-sunk px-2 font-semibold border border-line"
        value={exercise.slotId} disabled={saving || draft !== undefined}
        onChange={event => setSelection(event.currentTarget.value)}>
        {options.map(ex => <option key={ex.slotId} value={ex.slotId}>{ex.exerciseName}</option>)}
      </select>
      {draft === undefined ? (
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className={button + ' text-accent-ink'} onClick={() => onStart(seconds)}>Start {formatTime(seconds)}</button>
          <button type="button" className={button} disabled={saving} onClick={() => setDraft(String(seconds))}>{saved ? 'Edit rest' : 'Set rest'}</button>
        </div>
      ) : (
        <>
          <label className="flex items-center gap-2">
            <span>Seconds ({MIN_REST}–{MAX_REST})</span>
            <input className="w-20 min-h-11 ml-auto rounded-xl bg-sunk text-center text-base border border-line"
              aria-label="Rest seconds" type="number" inputMode="numeric" min={MIN_REST} max={MAX_REST} step={1}
              disabled={saving} value={draft} onChange={event => setDraft(event.currentTarget.value)} />
          </label>
          <div className="flex gap-2">
            <button type="button" className={button + ' flex-1'} disabled={saving}
              onClick={() => { setDraft(undefined); setError(false); }}>Cancel</button>
            <button type="button" className={button + ' flex-1 text-accent-ink'} disabled={saving || !validRestSeconds(Number(draft))}
              onClick={() => void save(Number(draft))}>Save rest</button>
          </div>
          {saved && <button type="button" className={button + ' w-full'} disabled={saving}
            onClick={() => void save()}>Use tier default · {formatTime(defaultRestSeconds(exercise.tier))}</button>}
          {error && <p role="alert" className="text-bad">Rest preference could not be saved.</p>}
        </>
      )}
      {paired && <p className="text-muted">Rest after both moves. The closing move’s saved time takes priority.</p>}
    </section>
  );
}

export const RestTimer: React.FC<RestTimerProps> = ({
  preferences,
  focusTarget,
  remainingRef,
  frozenMs,
  restRequest = null,
  setsLogged = 0,
  defaultT1Sec = defaultRestSeconds('T1'), // 4:00 (T1: 3-5 min)
  defaultT2Sec = defaultRestSeconds('T2a'), // 2:30 (T2: 2-3 min)
  defaultT3Sec = defaultRestSeconds('T3a'),  // 1:30 (T3: 60-90 sec)
  profileId = 'default',
}) => {
  const frozen = frozenMs !== undefined;
  const previousFreeze = useRef(frozenMs);
  const timerKey = `jnt2_active_timer_target:${profileId}`;
  // One-time cleanup of the old shared key, which any profile on this phone could pick up.
  useEffect(() => { try { localStorage.removeItem('jnt2_active_timer_target'); } catch { /* storage unavailable */ } }, []);
  const [targetEndTimestamp, setTargetEndTimestamp] = useState<number | null>(() => {
    if (frozen) return null;
    try {
      const end = Number(localStorage.getItem(timerKey));
      if (Number.isFinite(end) && end > Date.now()) return end;
    } catch { /* The live timer also works without persistent storage. */ }
    return null;
  });

  const [secondsRemaining, setSecondsRemaining] = useState<number>(() => {
    if (targetEndTimestamp) {
      return Math.max(0, Math.round((targetEndTimestamp - Date.now()) / 1000));
    }
    return 0;
  });

  const [isOpen, setIsOpen] = useState(false);
  const [restDone, setRestDone] = useState(false);
  const panelRef = useDialog({ onClose: () => setIsOpen(false), active: isOpen, modal: false });
  const [totalSeconds, setTotalSeconds] = useState<number>(() => Math.max(1, secondsRemaining));

  React.useImperativeHandle(remainingRef, () => () => Math.max(0, (targetEndTimestamp ?? 0) - Date.now()), [targetEndTimestamp]);
  // Apply the rest change only once the matching workout save has committed.
  React.useLayoutEffect(() => {
    const previous = previousFreeze.current;
    previousFreeze.current = frozenMs;
    if (frozenMs !== undefined) {
      setTargetEndTimestamp(null);
      setIsOpen(false);
      setRestDone(false);
    } else if (previous) {
      setTotalSeconds(Math.ceil(previous / 1000));
      setSecondsRemaining(Math.ceil(previous / 1000));
      setTargetEndTimestamp(Date.now() + previous);
    }
  }, [frozenMs]);

  // Sync remaining seconds with timestamp even after app backgrounding
  useEffect(() => {
    if (frozen || !targetEndTimestamp) {
      try { localStorage.removeItem(timerKey); } catch { /* memory only */ }
      setSecondsRemaining(0);
      return;
    }

    try { localStorage.setItem(timerKey, targetEndTimestamp.toString()); } catch { /* memory only */ }

    const updateTimer = () => {
      const rem = Math.max(0, Math.round((targetEndTimestamp - Date.now()) / 1000));
      setSecondsRemaining(rem);

      if (rem <= 0) {
        setTargetEndTimestamp(null);
        feedback('timerEnd');
        setRestDone(true);
      }
    };

    updateTimer();
    const interval = setInterval(updateTimer, 500);
    return () => clearInterval(interval);
  }, [targetEndTimestamp, frozen]);

  const manual = useRef(false);
  const startTimer = (seconds: number, open = true) => {
    manual.current = open;
    const end = Date.now() + seconds * 1000;
    setTargetEndTimestamp(end);
    setSecondsRemaining(seconds);
    setTotalSeconds(seconds);
    setRestDone(false);
    if (open) setIsOpen(true);
  };

  const lastRequestId = useRef(restRequest?.id ?? 0);
  useEffect(() => {
    if (!restRequest || restRequest.id === lastRequestId.current) return;
    lastRequestId.current = restRequest.id;
    if (frozen) return;
    if (restRequest.seconds) startTimer(restRequest.seconds, false);
    else if (!manual.current) cancelTimer();
  }, [restRequest]);

  const adjustTimer = (deltaSec: number) => {
    if (!targetEndTimestamp) {
      startTimer(Math.max(15, deltaSec));
      return;
    }
    const newEnd = targetEndTimestamp + deltaSec * 1000;
    setTargetEndTimestamp(newEnd);
  };

  useEffect(() => { setRestDone(false); }, [setsLogged]);

  const cancelTimer = () => {
    setRestDone(false);
    setTargetEndTimestamp(null);
    setSecondsRemaining(0);
  };

  if (frozen) return null;
  const isRunning = targetEndTimestamp !== null && secondsRemaining > 0;
  const progress = isRunning ? Math.min(1, Math.max(0, secondsRemaining / Math.max(totalSeconds, secondsRemaining))) : 0;

  return (
    <div className="coast-rest" data-open={isOpen} data-running={isRunning || restDone}>
      {focusTarget && createPortal(
        <button type="button" className="focus-rest" data-running={isRunning} onClick={() => setIsOpen(true)} aria-label="Open rest timer">
          <span className="focus-clock" style={{ background: `conic-gradient(var(--color-accent-ink) ${progress * 360}deg, var(--color-line) 0)` }}><Timer aria-hidden size={16} /></span>
          <span>Rest<strong>{isRunning ? formatTime(secondsRemaining) : restDone ? 'Ready' : 'Start'}</strong></span>
        </button>, focusTarget
      )}
      <div role="status" aria-live="polite" className="sr-only">{restDone ? 'Rest complete. Ready for the next set.' : ''}</div>
      {restDone && !isRunning && !isOpen && (
        <div className="rest-complete mb-2 rounded-2xl bg-ok px-3 py-2 text-right text-xs font-black text-on-accent shadow-lg animate-pop">Rest complete · ready for the next set</div>
      )}
      {isOpen ? (
        <div ref={panelRef} tabIndex={-1} role="dialog" aria-label="Rest timer" className="bg-surface border border-line/80 shadow-sm rounded-3xl p-4 w-72 text-ink animate-pop">
          <div className="flex justify-between items-center pb-2 border-b border-line">
            <div className="flex items-center gap-1.5">
              <Timer className="w-4 h-4 text-accent-ink" />
              <span className="text-xs uppercase font-extrabold tracking-wider text-accent-ink">
                Rest Timer
              </span>
            </div>
            <button
              onClick={() => setIsOpen(false)}
              className="min-h-11 min-w-11 flex items-center justify-center text-muted hover:text-ink rounded-lg hover:bg-sunk transition"
              aria-label="Close rest timer dialog"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="text-center my-3">
            <span
              className={`text-5xl font-mono font-black tracking-tight ${
                isRunning ? 'text-accent-ink' : 'text-muted'
              }`}
            >
              {formatTime(secondsRemaining)}
            </span>
            <span className="text-xs block text-muted mt-1">
              {isRunning ? 'Resting between sets' : restDone ? 'Rest complete · ready for the next set' : 'Select target rest'}
            </span>
          </div>

          {/* Quick preset buttons based on GZCL Tier guidelines */}
          <div className="grid grid-cols-3 gap-1.5 mb-3">
            <TapButton
              onClick={() => startTimer(defaultT3Sec)}
              className="bg-sunk hover:bg-line text-ink py-2 rounded-xl text-xs font-bold transition active:scale-95 border border-line"
            >
              <span className="block text-xs text-accent-ink font-mono">T3</span>
              {formatTime(defaultT3Sec)}
            </TapButton>
            <TapButton
              onClick={() => startTimer(defaultT2Sec)}
              className="bg-sunk hover:bg-line text-ink py-2 rounded-xl text-xs font-bold transition active:scale-95 border border-line"
            >
              <span className="block text-xs text-accent-ink font-mono">T2</span>
              {formatTime(defaultT2Sec)}
            </TapButton>
            <TapButton
              onClick={() => startTimer(defaultT1Sec)}
              className="bg-sunk hover:bg-line text-ink py-2 rounded-xl text-xs font-bold transition active:scale-95 border border-line"
            >
              <span className="block text-xs text-accent-ink font-mono">T1</span>
              {formatTime(defaultT1Sec)}
            </TapButton>
          </div>

          {/* Quick steppers */}
          <div className="flex gap-1.5 mb-3">
            <TapButton grow
              onClick={() => adjustTimer(-15)}
              className="flex-1 bg-sunk/80 hover:bg-sunk text-ink-2 py-1.5 rounded-xl text-xs font-mono font-bold transition active:scale-95 border border-line"
            >
              -15s
            </TapButton>
            <TapButton grow
              onClick={() => adjustTimer(15)}
              className="flex-1 bg-sunk/80 hover:bg-sunk text-ink-2 py-1.5 rounded-xl text-xs font-mono font-bold transition active:scale-95 border border-line"
            >
              +15s
            </TapButton>
            <TapButton grow
              onClick={() => adjustTimer(30)}
              className="flex-1 bg-sunk/80 hover:bg-sunk text-ink-2 py-1.5 rounded-xl text-xs font-mono font-bold transition active:scale-95 border border-line"
            >
              +30s
            </TapButton>
          </div>

          {isRunning && (
            <button
              onClick={cancelTimer}
              className="w-full bg-bad/10 hover:bg-bad/10 border border-bad/40 text-bad py-2 rounded-xl text-xs font-bold uppercase tracking-wider transition active:scale-95"
            >
              Skip Rest
            </button>
          )}
          {preferences && <ExerciseRest key={preferences.session.sessionId} {...preferences} onStart={startTimer} />}
        </div>
      ) : !focusTarget && (
        <button
          onClick={() => setIsOpen(true)}
          className={`flex items-center gap-2.5 px-4 py-3 rounded-full font-bold shadow-sm transition-all border active:scale-95 ${
            isRunning
              ? 'bg-accent text-on-accent border-accent shadow-accent/20 animate-pulse-ring'
              : restDone
                ? 'bg-ok text-on-accent border-ok'
                : 'bg-surface text-ink border-line hover:bg-sunk hover:border-line'
          }`}
          aria-label="Open rest timer"
        >
          <span
            className="relative inline-flex h-6 w-6 items-center justify-center rounded-full"
            style={isRunning ? { background: `conic-gradient(var(--color-on-accent) ${progress * 360}deg, color-mix(in srgb, var(--color-on-accent) 30%, transparent) 0)` } : undefined}
          >
            <span className={`inline-flex h-4 w-4 items-center justify-center rounded-full ${isRunning ? 'bg-accent' : ''}`}>
              <Timer className={`w-4 h-4 ${isRunning ? 'text-on-accent' : 'text-accent-ink'}`} />
            </span>
          </span>
          <span className="font-mono text-sm tracking-tight">
            {isRunning ? formatTime(secondsRemaining) : restDone ? 'Ready' : 'Rest'}
          </span>
        </button>
      )}
    </div>
  );
};
