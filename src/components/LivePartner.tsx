import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftRight, Radio } from 'lucide-react';
import { equipmentTurn, freshProgress, liveProgress } from '../engine/livePartner';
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

export function useRotation(session: WorkoutSession | null, enabled: boolean) {
  const raw = useSyncExternalStore(subscribe, read);
  const scope = enabled && session && !session.isEditingCompleted && !session.isDemo && session.status === 'active'
    ? JSON.stringify([session.profileId, session.sessionId, session.startTime]) : null;
  let joinedAt: number | undefined;
  try {
    const saved = JSON.parse(raw ?? 'null');
    if (scope && saved?.scope === scope && Number.isSafeInteger(saved.at)) joinedAt = saved.at;
  } catch { /* A malformed entry cannot opt in. */ }
  function toggle() {
    if (!scope) return false;
    try {
      const next = joinedAt ? null : JSON.stringify({ scope, at: Date.now() });
      if (next) localStorage.setItem(key, next);
      else localStorage.removeItem(key);
      window.dispatchEvent(new Event(key));
      return read() === next;
    } catch { return false; }
  }
  return { joinedAt, toggle };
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
  const mine = liveProgress(session, session.profileId, Date.now(), undefined, rotation.joinedAt);
  const other = freshProgress(partner?.progress, now);
  if (!mine || (!partner && !rotation.joinedAt)) return null;
  const name = partner?.name ?? 'Partner';
  const turn = equipmentTurn(mine, other, deviceId, partner?.deviceId ?? '');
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
    <button type="button" className="btn-secondary" aria-label={rotation.joinedAt ? 'Leave Train Together' : 'Join Train Together'}
      onClick={() => setError(!rotation.toggle())}>{rotation.joinedAt ? 'Leave' : 'Join'}</button>
  </div>;
}
