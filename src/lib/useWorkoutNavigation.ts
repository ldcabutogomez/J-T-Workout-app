import { pairedWith } from '../engine/supersets';
import { useEffect, useRef, useState } from 'react';
import type { WorkoutSession } from '../types';
import { workoutFlow } from '../engine/workoutFlow';

type Selection = { slotId?: string; review?: string };
type Jump = { manual: boolean; review?: string; restore?: boolean };

function currentTarget(review?: string) {
  const log = document.querySelector('.session-log');
  return review
    ? Array.from(log?.querySelectorAll<HTMLElement>('[data-date]') ?? []).find(el => el.dataset.date === review)
    : log?.querySelector<HTMLElement>('[data-current="true"], .workout-finished');
}

/** Use the visible viewport. The dock changes height in landscape and the keyboard can shrink it further. */
function reveal(target: HTMLElement, focus: boolean, instant: boolean) {
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  const dock = document.querySelector('.coast-dock')?.getBoundingClientRect().top ?? innerHeight;
  const lower = Math.min(top + (viewport?.height ?? innerHeight), dock) - 16;
  const header = document.querySelector('.coast-top')?.getBoundingClientRect().bottom ?? 0;
  const stats = document.querySelector<HTMLElement>('.session-stats');
  const sticky = stats && getComputedStyle(stats).position === 'sticky' ? stats.offsetHeight + 4 : 0;
  const upper = Math.max(top, header + sticky) + 8;
  if (upper >= lower) return;
  const rect = target.getBoundingClientRect();
  let start = rect.top, end = rect.bottom;
  if (end - start > lower - upper) {
    // Prefer the entry row and Log set together. With a keyboard, protect the edited input.
    const action = target.querySelector('[data-log-set]')?.getBoundingClientRect();
    const input = target.querySelector('.set-inputs input[type="number"]')?.getBoundingClientRect();
    const active = target.contains(document.activeElement) && document.activeElement?.matches('input, select')
      ? document.activeElement.getBoundingClientRect() : undefined;
    if (action && input) {
      start = input.top;
      end = action.bottom;
      if (end - start > lower - upper) {
        start = (active ?? action).top;
        end = (active ?? action).bottom;
      }
    } else end = start;
  }
  const offset = focus ? Math.min(start - upper, end - lower) : (start + end - upper - lower) / 2;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({ top: Math.max(0, window.scrollY + offset), behavior: instant || reduced ? 'instant' : 'smooth' });
}

// A cursor is local to this tab and session,
// independent of set completion and of each lifter's saved exercise order.
export function useWorkoutNavigation(session: WorkoutSession | null, focus: boolean, autoAdvance: boolean) {
  const cursorKey = 'jnt2_cursor:' + JSON.stringify([session?.profileId, session?.sessionId, session?.startTime, !!session?.isEditingCompleted]);
  function readCursor(): Selection {
    if (session) {
      if (session.timer?.pausedSlotId) return { slotId: session.timer.pausedSlotId };
      try { return { slotId: sessionStorage.getItem(cursorKey) ?? undefined }; } catch { /* memory only */ }
    }
    return {};
  }
  // Only one draft per lifter. Scope the waiting list to that exact session
  // so deferring never affects the next workout or the saved exercise order.
  const waitingKey = 'jnt2_busy:' + session?.profileId;
  function readDeferred(): string[] {
    if (!session || session.isEditingCompleted) return [];
    try {
      const saved = JSON.parse(localStorage.getItem(waitingKey) ?? 'null');
      if (saved?.scope === cursorKey && Array.isArray(saved.slots)) {
        return saved.slots.filter((id: unknown) => typeof id === 'string');
      }
    } catch { /* A bad or inaccessible queue cannot block the workout. */ }
    return [];
  }
  const [deferred, setDeferred] = useState<string[]>(readDeferred);
  const [waitingAtRisk, setWaitingAtRisk] = useState(false);
  const [scope, setScope] = useState(cursorKey);
  const [selection, setSelection] = useState<Selection>(readCursor);
  const [open, setOpen] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  // Two taps in the same place must not log the newly revealed set.
  useEffect(() => {
    if (!advancing) return;
    const timeout = window.setTimeout(() => setAdvancing(false), 350);
    return () => window.clearTimeout(timeout);
  }, [advancing]);
  const [jump, setJump] = useState<Jump | undefined>(() =>
    selection.slotId && !focus ? { manual: false, restore: true } : undefined);
  const intent = useRef(0);
  const committing = useRef(new Set<string>());
  // Keep the customization sheet mounted when it starts a workout, but
  // never carry a selection or a queued jump into another draft.
  if (scope !== cursorKey) {
    setScope(cursorKey);
    const stored = readCursor();
    setSelection(stored);
    setDeferred(readDeferred());
    setJump(stored.slotId && !focus ? { manual: false, restore: true } : undefined);
    setOpen(false);
  }
  const flow = session && workoutFlow(session, selection.slotId, deferred);
  const currentSlot = flow?.current?.exercise.slotId;
  const waiting = flow?.waiting ?? [];
  // Reaching a waiting exercise (automatically or by jumping) releases it.
  // Prune finished, removed and invalid slots before saving the queue.
  const waitingJSON = JSON.stringify(waiting);
  useEffect(() => {
    if (!deferred.length) return;
    if (JSON.stringify(deferred) !== waitingJSON) setDeferred(waiting);
    // A queued pair can return on its second member. Keep that exact slot
    // selected when removing both members from the queue.
    if (currentSlot && deferred.includes(currentSlot)) {
      setSelection(previous => ({ ...previous, slotId: currentSlot }));
    }
    try {
      if (waiting.length) localStorage.setItem(waitingKey, JSON.stringify({ scope: cursorKey, slots: waiting }));
      else localStorage.removeItem(waitingKey);
      setWaitingAtRisk(false);
    } catch { setWaitingAtRisk(true); }
  }, [cursorKey, waitingKey, currentSlot, waitingJSON, deferred]);
  const active = !!session;
  const previousView = useRef(focus);
  const paused = session?.timer?.runningSince === null;
  const previousPause = useRef(paused);
  useEffect(() => {
    if (previousPause.current && !paused && session && !session.isEditingCompleted) {
      setSelection({ slotId: currentSlot });
      setJump({ manual: true });
    }
    previousPause.current = paused;
  }, [paused, session, currentSlot]);
  useEffect(() => {
    if (previousView.current !== focus && session) setJump({ manual: true });
    previousView.current = focus;
  }, [focus, session]);

  useEffect(() => {
    if (!active) return;
    try {
      if (currentSlot) sessionStorage.setItem(cursorKey, currentSlot);
      else sessionStorage.removeItem(cursorKey);
    } catch { /* Navigation also works without browser storage. */ }
  }, [cursorKey, currentSlot, active]);

  useEffect(() => {
    if (!jump || open) return;
    const frame = requestAnimationFrame(() => {
      const target = currentTarget(jump.review);
      if (target) {
        // Restoring a cursor should neither open the keyboard nor steal input focus.
        if (jump.manual && !target.contains(document.activeElement)) target.focus({ preventScroll: true });
        reveal(target, focus, !!jump.restore);
      }
      setJump(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [jump, open, focus]);

  useEffect(() => {
    if (!active || paused || open) return;
    let frame = 0;
    let previousWidth = window.innerWidth;
    const resize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const target = currentTarget(selection.review);
        const rotated = previousWidth !== window.innerWidth;
        previousWidth = window.innerWidth;
        if (!target || document.querySelector('[role="dialog"]')) return;
        // Mobile browser bars also resize the viewport when scrolling. Leave
        // a lifter reviewing a different exercise or taking notes in place.
        if (!rotated && !target.contains(document.activeElement)) {
          const rect = target.getBoundingClientRect();
          if (rect.bottom <= 0 || rect.top >= innerHeight) return;
        }
        if (document.activeElement?.matches('textarea,input,select') && !target.contains(document.activeElement)) return;
        reveal(target, focus, true);
      });
    };
    window.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('resize', resize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('resize', resize);
    };
  }, [active, paused, open, selection.review, focus]);

  function select(slotId: string) {
    intent.current++;
    setOpen(false);
    const exercise = session?.exercises.find(item => item.slotId === slotId);
    if (!exercise?.sets.length) return;
    if (exercise.sets.every(set => set.completed)) {
      setSelection({ slotId: currentSlot, review: slotId });
      setJump({ manual: true, review: slotId });
    } else {
      setSelection({ slotId });
      setJump({ manual: true });
    }
  }

  function defer() {
    if (!flow?.canDefer || !currentSlot || paused || committing.current.size) return;
    intent.current++;
    setDeferred([...waiting, currentSlot]);
    setSelection({});
    setJump({ manual: true });
  }

  async function afterCommit(slotId: string, setId: string, operation: () => Promise<boolean>, advance: boolean) {
    const key = JSON.stringify([slotId, setId]);
    if (committing.current.has(key)) return;
    committing.current.add(key);
    const request = ++intent.current;
    const keyboard = !!document.activeElement?.matches('.log-set button:focus-visible');
    try {
      if (!await operation() || request !== intent.current) return;
    } finally {
      committing.current.delete(key);
    }
    setSelection(advance && session && pairedWith(session, slotId) ? {} : { slotId });
    if (advance && focus) setAdvancing(true);
    if (advance && (focus || autoAdvance || keyboard) && !session?.isEditingCompleted) setJump({ manual: keyboard });
  }

  return {
    flow, open, advancing, select, defer, waitingAtRisk, afterCommit, review: selection.review,
    show: () => { intent.current++; setJump(undefined); setOpen(true); },
    close: () => setOpen(false),
    resume: () => setSelection({ slotId: currentSlot }),
  };
}
