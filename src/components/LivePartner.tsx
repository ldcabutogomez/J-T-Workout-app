import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftRight, Radio } from 'lucide-react';
import { equipmentTurn, freshProgress, liveProgress, sharedSequence, type Handoff, type LiveProgress } from '../engine/livePartner';
import type { PartnerSnapshot } from '../engine/leaderboard';
import type { WorkoutSession } from '../types';
import './livePartner.css';

const key = 'jnt2_train_together';
function subscribe(refresh: () => void) {
  window.addEventListener('storage', refresh);
  window.addEventListener(key, refresh);
  return () => { window.removeEventListener('storage', refresh); window.removeEventListener(key, refresh); };
}
function read() {
  try { return localStorage.getItem(key); } catch { return null; }
}

type Step = { done: number; sequence: number; undoUntil?: number };
type Rotation = { scope: string; at: number; peer: number; steps: Step[] };

function scopeFor(session: WorkoutSession | null) {
  return session && !session.isEditingCompleted && !session.isDemo && session.status === 'active'
    ? JSON.stringify([session.profileId, session.sessionId, session.startTime]) : null;
}

function readRotation(scope: string | null, raw: string | null): Rotation | undefined {
  try {
    const saved = JSON.parse(raw ?? 'null');
    if (!scope || saved?.scope !== scope || !Number.isSafeInteger(saved.at) || saved.at <= 0) return;
    return { scope, at: saved.at, peer: saved.peer ?? 0, steps: Array.isArray(saved.steps) ? saved.steps : [] };
  } catch { return; }
}
function writeRotation(previous: string | null, value: Rotation | null) {
  try {
    if (read() !== previous) return false;
    const next = value ? JSON.stringify(value) : null;
    if (previous === next) return true;
    if (next) localStorage.setItem(key, next);
    else localStorage.removeItem(key);
    window.dispatchEvent(new Event(key));
    return read() === next;
  } catch { return false; }
}

function rotationState(saved: Rotation, session: WorkoutSession, peer?: LiveProgress['rotation']) {
  const done = session.exercises.reduce((n, e) => n + e.sets.filter(s => s.completed).length, 0);
  const peerJoinedAt = peer?.joinedAt ?? saved.peer;
  // Each join starts with a baseline. Keep earlier steps locally so undoing
  // a set can also restore the previous handoff without sharing the set log.
  const steps = saved.peer === peerJoinedAt ? saved.steps.filter(step => step.done <= done) : [];
  if (!saved.peer && peer && saved.steps.length && !steps.length) {
    steps.push({ sequence: 0, done: Math.min(done, saved.steps.at(-1)!.done) });
  }
  const last = steps.at(-1);
  const next = Math.max(last?.sequence ?? 0, sharedSequence(peer, saved.at)) + 1;
  if (!last || last.done < done) steps.push({ done, sequence: last ? next : 0 });
  const step = steps.at(-1)!;
  const handoff: Handoff = { peerJoinedAt, sequence: step.sequence };
  return { handoff, next, step, saved: { ...saved, peer: peerJoinedAt, steps } };
}

// Only the committed draft loaded at publish time may persist a set handoff.
// Rendering another tab's older draft must never rewind the shared sequence.
export function committedRotation(session: WorkoutSession | null, peer?: LiveProgress['rotation']) {
  const raw = read();
  const saved = readRotation(scopeFor(session), raw);
  if (!session || !saved) return;
  const state = rotationState(saved, session, peer);
  if (writeRotation(raw, state.saved)) return { joinedAt: saved.at, handoff: state.handoff };
}

export function useRotation(session: WorkoutSession | null, enabled: boolean, partner?: PartnerSnapshot) {
  const raw = useSyncExternalStore(subscribe, read);
  const scope = enabled ? scopeFor(session) : null;
  const saved = readRotation(scope, raw);
  const peer = freshProgress(partner?.progress, Date.now())?.rotation;
  const state = saved && session ? rotationState(saved, session, peer) : undefined;
  function toggle() {
    if (!scope || !session) return false;
    return writeRotation(raw, saved ? null :
      rotationState({ scope, at: Date.now(), peer: 0, steps: [] }, session, peer).saved);
  }
  function pass(undo: boolean) {
    if (!state || !peer?.handoff || !saved || read() !== raw) return false;
    const steps = [...state.saved.steps];
    if (undo) {
      if ((state.step.undoUntil ?? 0) <= Date.now() || sharedSequence(peer, saved.at) >= state.step.sequence) return false;
      steps.pop();
    } else {
      steps.push({ done: state.step.done, sequence: state.next, undoUntil: Date.now() + 10_000 });
    }
    return writeRotation(raw, { ...state.saved, steps });
  }
  return { joinedAt: saved?.at, toggle, pass, handoff: state?.handoff, undoUntil: state?.step.undoUntil };
}

function useClock() {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 3000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

export function LivePartner({ partner }: { partner: PartnerSnapshot }) {
  const now = useClock();
  const progress = freshProgress(partner.progress, now);
  if (!progress) return null;
  return <section className="card live-partner" aria-label="Partner workout">
    <div><h2>{partner.name}</h2><strong><Radio size={16} />{progress.paused ? 'Paused' : 'Live'}</strong></div>
    <div><b>{progress.exercise}</b><span>{progress.exerciseDone} / {progress.exerciseTotal} sets</span></div>
    <progress aria-label="Workout progress" value={progress.done} max={progress.total || 1} />
    <small>{progress.done} of {progress.total} total sets · Updated {Math.max(0, Math.floor((now - progress.updatedAt) / 1000))}s ago</small>
    {progress.rotation && <small>Train Together is on. Manage turns in your active workout.</small>}
  </section>;
}

export function TrainTogether({ controls, session, deviceId, partner, rotation, interrupted }: {
  controls: HTMLDivElement | null; session: WorkoutSession; deviceId: string; partner?: PartnerSnapshot;
  rotation: ReturnType<typeof useRotation>; interrupted: boolean;
}) {
  const now = useClock();
  const [error, setError] = useState(false);
  const mine = liveProgress(session, session.profileId, Date.now(), undefined, rotation.joinedAt, rotation.handoff);
  const other = freshProgress(partner?.progress, now);
  if (!mine || (!partner && !rotation.joinedAt)) return null;
  const name = partner?.name ?? 'Partner';
  const turn = equipmentTurn(mine, other, deviceId, partner?.deviceId ?? '');
  const undo = turn === 'partner' && (rotation.undoUntil ?? 0) > Date.now() &&
    sharedSequence(other?.rotation, rotation.joinedAt) < (rotation.handoff?.sequence ?? 0);
  const pass = turn === 'you' && other && other.done < other.total;
  const label = interrupted ? 'Sync interrupted' : turn === 'waiting' ? 'Waiting for ' + name :
    turn === 'paused' ? 'Rotation paused' : turn === 'finished' ? 'Sets complete' :
    turn === 'you' ? 'Your turn' : name + '’s turn';
  const help = interrupted ? 'Keep logging on this phone.' : turn === 'waiting'
    ? 'Turn this on in both active workouts.' : other ? name + ' · ' + other.exercise + ' · ' + other.exerciseDone + '/' + other.exerciseTotal : '';
  return <div className="card train-together" data-turn={rotation.joinedAt && !interrupted ? turn : undefined}>
    {controls && rotation.joinedAt && createPortal(
      <span className="rotation-cue" aria-hidden data-mine={!interrupted && turn === 'you'}>{label}</span>, controls
    )}
    <ArrowLeftRight size={18} aria-hidden />
    <div role="status">
      <b>{rotation.joinedAt ? label : 'Train Together'}</b>
      <small>{error ? 'Could not save. Check phone storage.' : rotation.joinedAt ? help :
        other?.rotation ? name + ' is ready to alternate sets.' : 'Alternate sets on shared equipment.'}</small>
    </div>
    {!interrupted && other?.rotation?.handoff && (undo || pass) &&
      <button type="button" className="btn-secondary" onClick={() => setError(!rotation.pass(undo))}>
        {undo ? 'Undo pass' : 'Pass turn'}
      </button>}
    <button type="button" className="btn-secondary" aria-label={rotation.joinedAt ? 'Leave Train Together' : 'Join Train Together'}
      onClick={() => setError(!rotation.toggle())}>{rotation.joinedAt ? 'Leave' : 'Join'}</button>
  </div>;
}
