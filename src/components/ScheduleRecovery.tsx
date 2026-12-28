import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarCheck, Undo2 } from 'lucide-react';
import { cycleNumber, historyForCycle, profileCycleId } from '../engine/cycles';
import { positionLabel, dayLabel, markRollover, ALL_SLOTS, doneSlots, fromDateKey, liftOf, mondayOf, slotDate, slotKey, todayKey, WEEKDAY_LABELS } from '../engine/schedule';
import { useDialog } from '../lib/useDialog';
import { dbService } from '../storage/db';
import type { RecoveryPreview } from '../storage/realignment';
import type { UserProfile, WorkoutSession } from '../types';

interface Props {
  profile: UserProfile;
  history: WorkoutSession[];
  active: boolean;
  onSaved: (profile: UserProfile) => void;
}

export function ScheduleRecovery({ profile, history, active, onSaved }: Props) {
  const [mode, setMode] = useState<'resume' | 'undo' | null>(null);
  const [saved, setSaved] = useState('');
  const [canUndo, setCanUndo] = useState(false);
  useEffect(() => {
    let mounted = true;
    void dbService.hasScheduleUndo(profile).then(available => {
      if (mounted) setCanUndo(available);
    }).catch(() => { if (mounted) setCanUndo(false); });
    return () => { mounted = false; };
  }, [profile]);

  return (
    <div className="space-y-2 rounded-2xl border border-line bg-paper p-3">
      <button disabled={active} type="button" className="btn-secondary min-h-12 w-full text-sm disabled:opacity-60"
        onClick={() => { setMode('resume'); setSaved(''); }}>
        <CalendarCheck className="h-4 w-4 shrink-0" aria-hidden />Realign Training Schedule
      </button>
      <p className="text-xs text-muted">{active ? 'Finish the active workout or history edit first. Your draft stays saved.'
        : 'Restore your regular training days and preview any extra rollover sessions.'}</p>
      {saved && <p className="text-sm font-bold text-ok" role="status">{saved}</p>}
      {canUndo && <button type="button" disabled={active} className="btn-secondary min-h-11 w-full text-sm"
        onClick={() => { setMode('undo'); setSaved(''); }}><Undo2 className="h-4 w-4" aria-hidden />Undo realignment</button>}
      {mode && createPortal(
        <RecoveryDialog profile={profile} history={history} active={active} undo={mode === 'undo'} onClose={() => setMode(null)}
          onSaved={updated => {
            onSaved(updated);
            setSaved(mode === 'undo' ? 'Previous schedule restored.' : 'Schedule saved and verified. Check Today after reopening.');
            setCanUndo(mode !== 'undo');
            setMode(null);
          }} />, document.body)}
    </div>
  );
}

function RecoveryDialog({ profile, history, active, undo, onSaved, onClose }: Props & { undo: boolean; onClose: () => void }) {
  const [start, setStart] = useState<'weekdays' | 'today' | 'date'>('weekdays');
  const weekdays = [...(profile.schedule?.days ?? [])].sort((a, b) => a - b).map(day => WEEKDAY_LABELS[day]).join(' · ');
  const [rollover, setRollover] = useState(profile.schedule?.autoRollover ?? true);
  const [date, setDate] = useState(() => todayKey());
  const [owner, setOwner] = useState(false);
  const [preview, setPreview] = useState<RecoveryPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cancel = () => {
    if (busy) return;
    if (preview) void dbService.cancelRealignment(preview).catch(() => {});
    onClose();
  };
  const dialog = useDialog({ onClose: cancel });
  const title = undo ? 'Undo realignment' : 'Realign Training Schedule';
  const run = async () => {
    if (!owner || active || busy) return;
    setBusy(true);
    setError('');
    try {
      if (preview) {
        const updated = await dbService.confirmRealignment(preview);
        onSaved(updated);
      } else {
        const requested = start === 'date' ? date : start === 'today' ? todayKey() : null;
        setPreview(await dbService.previewRealignment(profile, history, requested, undo, rollover));
        dialog.current?.scrollTo(0, 0);
        dialog.current?.focus();
      }
    } catch (reason) {
      setError((reason as Error).message || 'Could not verify local storage. Reopen the app and check your plan.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-ink/60 sm:items-center">
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="realign-title" tabIndex={-1}
        className="max-h-[92dvh] w-full max-w-md space-y-4 overflow-y-auto overscroll-contain rounded-t-3xl bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] text-sm text-ink sm:rounded-3xl">
        <header>
          <p className="eyebrow break-words">{profile.name} · Cycle {cycleNumber(profileCycleId(profile))}</p>
          <h2 className="text-xl font-black" id="realign-title">{title}</h2>
          <p className="mt-1 text-xs text-muted">Saved position · {positionLabel(profile)}</p>
        </header>
        {preview ? <Preview profile={profile} history={history} preview={preview} /> : <>
          <p>{undo ? 'Restore the schedule and program position from before your last realignment.'
            : 'Completed, partial and skipped workouts stay in place. Each lift keeps its own program progression.'}</p>
          {!undo && (
            <fieldset className="space-y-1" disabled={busy}>
              <legend className="font-bold">How to resume</legend>
              <label className="flex min-h-12 items-center gap-3">
                <input className="h-5 w-5" type="radio" name="resume" checked={start === 'weekdays'} onChange={() => setStart('weekdays')} />
                <span><strong className="block">Use my four training days</strong>{weekdays}</span>
              </label>
              {start === 'weekdays' && <div className="rounded-xl bg-paper px-3 py-2">
                <label className="flex min-h-11 items-center gap-3 font-bold">
                  <input type="checkbox" className="h-5 w-5 shrink-0" checked={rollover} onChange={e => setRollover(e.target.checked)} />
                  Roll over missed workouts
                </label>
                <p className="text-xs text-muted">{rollover
                  ? 'Reserve your four weekdays for Days 1–4. Add one missed session on a free day. This also turns on automatic rollover for future weeks.'
                  : 'Fill up to four training days in program order. This turns off automatic rollover.'}</p>
                <p className="mt-1 text-xs text-muted">Replaces one-time moves. Partial weeks and the end of a cycle may have fewer workouts.</p>
              </div>}
              <label className="flex min-h-12 items-center gap-3">
                <input className="h-5 w-5" type="radio" name="resume" checked={start === 'today'} onChange={() => setStart('today')} />
                Start today · {todayKey()}
              </label>
              <label className="flex min-h-12 items-center gap-3">
                <input className="h-5 w-5" type="radio" name="resume" checked={start === 'date'} onChange={() => setStart('date')} />
                On a selected date
              </label>
              {start === 'date' && <input className="field max-w-full" type="date" aria-label="Resume date" min={todayKey()} value={date}
                onChange={event => setDate(event.target.value)} />}
            </fieldset>
          )}
          <label className="flex min-h-12 items-center gap-3 rounded-xl border border-line bg-paper p-3">
            <input type="checkbox" className="h-5 w-5 shrink-0" disabled={busy} checked={owner} onChange={event => setOwner(event.target.checked)} />
            <span className="min-w-0 break-words">I verified that this device has {profile.name}’s latest workout history.</span>
          </label>
          <p className="text-xs text-muted">Preview creates a verified backup on this device. No dates change until you confirm.</p>
        </>}
        {error && <p role="alert" className="alert-warn break-words">{error}</p>}
        <div className="space-y-2">
          <button type="button" disabled={!owner || busy || active || (start === 'date' && !date)} onClick={() => void run()}
            className="btn-primary w-full disabled:opacity-50">
            {busy ? 'Verifying…' : preview ? (undo ? 'Confirm undo' : 'Confirm realignment') : 'Preview changes'}
          </button>
          <button type="button" disabled={busy} className="btn-secondary w-full" onClick={cancel}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function Preview({ profile, history, preview }: { profile: UserProfile; history: WorkoutSession[]; preview: RecoveryPreview }) {
  const { position, next, recorded, remaining, changes } = preview.plan;
  const current = profile.schedule!;
  const last = changes.at(-1);
  const done = doneSlots(historyForCycle(history.filter(row => row.profileId === profile.id), profileCycleId(profile)));
  const ordered = ALL_SLOTS.filter(slot => !done.has(slotKey(slot.week, slot.day)))
    .map(slot => ({ ...slot, date: slotDate(position.schedule, slot.week, slot.day),
      rollover: position.schedule.rollovers?.includes(slotKey(slot.week, slot.day)) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const first = preview.undo ? next : ordered[0];
  const before = slotDate(current, first.week, first.day);
  const after = slotDate(position.schedule, first.week, first.day);
  const thisWeek = ordered.filter(slot => mondayOf(slot.date) === mondayOf(after));
  const extras = thisWeek.filter(slot => slot.rollover).length;
  const legs = thisWeek.filter(s => s.day === 1 || s.day === 3).length;
  const upcoming = ordered.slice(0, Math.max(4, thisWeek.length));
  return (
    <div className="space-y-3" aria-live="polite">
      <div className="space-y-1 rounded-2xl bg-paper p-3">
        <p className="text-xs font-bold text-muted">Next scheduled workout</p>
        <p className="text-lg font-black">Week {first.week} · {dayLabel(markRollover(position.schedule, first))}</p>
        <p>Scheduled for {before}</p>
        <p className="font-bold text-accent-ink">Proposed date · {after}</p>
        <p className="text-xs text-muted">{preview.zone} · {preview.today}</p>
      </div>
      {!preview.undo && position.schedule.autoRollover && <p className="text-sm font-bold">
        {thisWeek.length - extras} regular{extras > 0 && ' + ' + extras + ' rollover'} · {legs} leg {legs === 1 ? 'day' : 'days'}
        <span className="block text-xs font-normal text-muted">Remaining for the week of {mondayOf(after)} · Automatic rollover on</span>
      </p>}
      {!preview.undo && <ol aria-label="Upcoming workouts" className="divide-y divide-line">
        {upcoming.map(({ week, day, date, rollover }) => {
          return <li key={slotKey(week, day)} className="flex flex-wrap items-center justify-between gap-1 py-2 text-xs">
            <strong>{fromDateKey(date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</strong>
            <span>{rollover ? <b className="text-accent-ink">Rollover · W{week}</b> : 'W' + week + ' D' + day} · {liftOf(week, day, profile)}</span>
          </li>;
        })}
      </ol>}
      <p>{recorded.completed} completed · {recorded.partial} partial · {recorded.skipped} skipped · {remaining} unfinished</p>
      {(profile.currentWeek !== position.currentWeek || profile.currentDay !== position.currentDay || profile.cycleCompleted !== position.cycleCompleted)
        && <p className="alert-warn">The saved position will change to Week {position.currentWeek}, {dayLabel(markRollover(position.schedule, { week: position.currentWeek, day: position.currentDay }))}. {position.currentWeek !== first.week || position.currentDay !== first.day
          ? 'This tracks the earliest unfinished workout. Follow the dates above for your next session.' : 'Check your history before confirming.'}</p>}
      <p className="text-xs text-muted">Current anchor · {current.anchor}<br />Training days · {current.days.map(day => WEEKDAY_LABELS[day]).join(', ')}</p>
      {last ? (
        <details className="rounded-xl border border-line bg-paper px-3">
          <summary className="cursor-pointer py-3 font-bold">Review {changes.length} changed {changes.length === 1 ? 'date' : 'dates'}</summary>
          <ul className="space-y-2 pb-3 text-xs tabular-nums">
            {changes.map(({ slot, from, to }) => (
              <li key={slot.week + '-' + slot.day} className="flex flex-wrap justify-between gap-1">
                <strong>W{slot.week} {markRollover(position.schedule, slot).rollover ? '· Rollover' : 'D' + slot.day}</strong><span>{from} → {to}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : <p>No workout dates change. Automatic rollover will be {position.schedule.autoRollover ? 'on' : 'off'}.</p>}
      <p className="font-bold text-ok">Local backup verified. Saved weights and completed workouts will stay unchanged.</p>
      {!preview.undo && <p className="text-xs text-muted">Undo is available here until your plan or lifting history changes. Export a separate backup for safekeeping.</p>}
    </div>
  );
}
