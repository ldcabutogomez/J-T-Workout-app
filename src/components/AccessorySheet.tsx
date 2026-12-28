import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Plus, X } from 'lucide-react';
import { useDialog } from '../lib/useDialog';
import { EXERCISE_MUSCLES, MUSCLE_LABELS } from '../engine/muscles';
import { lastExtraSet } from '../engine/sessionEngine';
import { normalizeWeight } from '../engine/jnt2Engine';
import { EXERCISE_CATALOG } from '../program/exerciseCatalog';
import { canonicalExtraId } from '../program/extraCatalog';
import { NOTATION_LABEL } from '../program/loadNotation';
import { EQUIPMENT, LOWER_IDS, type AccessoryChange, type AccessoryEquipment, type AccessoryPlan, type LowerDay, type LowerId } from '../program/lowerAccessories';
import type { LoggedExercise, UserProfile, WorkoutSession } from '../types';

interface Props {
  profile: UserProfile;
  day: LowerDay;
  week: number;
  active: WorkoutSession | null;
  programmed: Pick<LoggedExercise, 'exerciseId' | 'exerciseName'>[];
  history: WorkoutSession[];
  onChange: (change: AccessoryChange) => Promise<void>;
  onClose: () => void;
  initialExercise?: LowerId;
  showStartSlot?: boolean;
}

const labels: Record<AccessoryEquipment, string> = {
  per_dumbbell: 'Dumbbells · per hand',
  barbell_total: 'Barbell · total weight',
  added_bodyweight: 'Bodyweight · added load only',
  machine_stack: 'Machine · resistance',
};

function matchesId(id: LowerId, exercise: Props['programmed'][number]) {
  return canonicalExtraId(exercise.exerciseId) === id || canonicalExtraId(exercise.exerciseName) === id;
}

const shortcuts = [
  { id: 'hip-thrust', label: 'Hip Thrust', detail: 'Glutes' },
  { id: 'romanian-deadlift', label: 'RDL', detail: 'Romanian Deadlift' },
] as const;

type Selection = 'all' | LowerId;
type Controls = Pick<Props, 'active' | 'programmed' | 'profile' | 'day'> & { blockedReason?: string };

/** Optional exercises are available independently of the day's programmed swap groups. */
export function AccessoryButtons({ active, programmed, profile, day, onOpen, blockedReason }: Controls & {
  onOpen: (selection: Selection) => void;
}) {
  return (
    <div role="group" aria-label="Optional lower-body exercises" className="mt-3 border-t border-line pt-1">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <span className="eyebrow">Optional work</span>
        <button type="button" disabled={!!blockedReason} onClick={() => onOpen('all')}
          className="min-h-11 text-sm font-bold text-accent-ink underline underline-offset-2 disabled:opacity-60">Customize Workout</button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {shortcuts.map(({ id, label, detail }) => {
          const selected = (active?.exercises ?? programmed).some(exercise => matchesId(id, exercise));
          const planned = !active && profile.lowerAccessories?.some(plan => plan.exerciseId === id && plan.day === day);
          const status = selected ? 'In workout' : planned ? 'Planned' : '';
          const Icon = status ? Check : Plus;
          return (
            <button key={id} type="button" disabled={!!blockedReason} onClick={() => onOpen(id)}
              className="min-h-14 rounded-xl border border-accent/40 bg-sunk px-1 py-2 text-accent-ink disabled:opacity-60">
              <span className="flex items-center justify-center gap-1 text-sm font-bold">
                <Icon aria-hidden size={15} className="shrink-0" />{status ? label : 'Add ' + label}
              </span>
              <span className="block text-xs text-ink-2">{status || detail}</span>
            </button>
          );
        })}
      </div>
      {blockedReason && <p className="mt-2 text-sm text-muted">{blockedReason}</p>}
    </div>
  );
}

/** The workbook browser can start the displayed day even if it is not today's next slot. */
export function AccessoryLauncher({ blockedReason, ...props }: Omit<Props, 'onClose'> & { blockedReason?: string }) {
  const [selection, setSelection] = useState<Selection | null>(null);
  return <>
    <AccessoryButtons {...props} blockedReason={blockedReason} onOpen={setSelection} />
    {selection && !blockedReason && <AccessorySheet {...props} showStartSlot
      initialExercise={selection === 'all' ? undefined : selection} onClose={() => setSelection(null)} />}
  </>;
}

export function AccessorySheet(props: Props) {
  const { profile, day, week, active, programmed, onClose } = props;
  const [open, setOpen] = useState<LowerId | null>(props.initialExercise ?? null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; error?: boolean }>();
  const ref = useDialog({ onClose: () => { if (!busy) onClose(); } });
  useEffect(() => {
    if (!open) return;
    const trigger = ref.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
    trigger?.focus({ preventScroll: true });
    trigger?.scrollIntoView({ block: 'start' });
  }, [open, ref]);
  async function save(change: AccessoryChange) {
    if (busy) return;
    setBusy(true);
    try {
      await props.onChange(change);
      setResult({ text: change.action === 'stop'
        ? 'Removed from future Day ' + change.day + ' workouts. Existing sets are unchanged.'
        : change.action === 'remove' ? 'Removed from this workout only.'
        : change.scope === 'once' ? 'Saved for this workout only.' : 'Workout and repeat settings saved.' });
      setOpen(null);
    } catch (error) { setResult({ text: (error as Error).message, error: true }); }
    finally { setBusy(false); }
  }
  return createPortal(
    <div className="fixed inset-0 z-[110] flex items-end justify-center bg-ink/60 sm:items-center">
      <div ref={ref} role="dialog" aria-label="Customize Workout" aria-modal="true" tabIndex={-1}
        className="flex max-h-[94dvh] w-full max-w-lg flex-col rounded-t-3xl border border-line bg-paper text-ink shadow-lg sm:rounded-3xl">
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0"><p className="eyebrow truncate">{profile.name} · Week {week} · Day {day}</p>
            <h2 className="text-2xl font-black">Customize Workout</h2></div>
          <button disabled={busy} onClick={onClose} aria-label="Close customization" className="btn-secondary min-h-11 min-w-11"><X size={18} /></button>
        </div>
        <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-3">
          <p className="px-1 text-sm text-ink-2">Optional work. Skip any of these without losing credit. Use the arrows in your workout to reorder.</p>
          {LOWER_IDS.map(id => {
            const name = EXERCISE_CATALOG[id].name;
            const matches = (e: Props['programmed'][number]) => matchesId(id, e);
            const existing = active?.exercises.find(matches);
            const plans = profile.lowerAccessories?.filter(plan => plan.exerciseId === id) ?? [];
            const plan = plans.find(p => p.day === day);
            const blocked = programmed.some(matches) || (existing && (existing.exerciseId !== id || existing.slotId !== 'extra-' + id));
            const locked = existing?.sets.some(set => set.completed);
            const expanded = open === id;
            const status = blocked ? 'Already programmed or selected' : locked ? 'Logged · equipment locked' : existing ? 'In this workout' : plan ? 'Planned' : '';
            return (
              <section key={id} className="rounded-2xl border border-line bg-surface px-3 pb-3">
                <button type="button" className="flex min-h-14 w-full items-center justify-between gap-2 pt-2 text-left" disabled={busy}
                  aria-expanded={expanded} aria-label={name} onClick={() => { setOpen(expanded ? null : id); setResult(undefined); }}>
                  <span><strong className="block text-base">{name}</strong>
                    <span className="block text-xs text-muted">{EXERCISE_MUSCLES[id].primary.map(m => MUSCLE_LABELS[m]).join(' · ')}</span>
                  </span>
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-sunk text-accent-ink">
                    {expanded ? <ChevronDown size={20} /> : status ? <Check size={20} /> : <Plus size={20} />}
                  </span>
                </button>
                {status && <p className="mt-1 text-sm font-bold text-ok">{status}</p>}
                {id === 'bulgarian-split-squat' && <p className="mt-1 text-xs text-ink-2">Reps per leg. Log both legs as one set.</p>}
                <AccessoryFields {...props} id={id} existing={existing} plan={plan} expanded={expanded}
                  locked={Boolean(locked || blocked)} busy={busy} save={save}
                  key={[id, existing?.loadNotation, plan?.notation, existing?.sets.length, plan?.reps, plan?.load, expanded].join(':')} />
                {plans.length > 0 && <div className="mt-2 space-y-1 border-t border-line pt-2 text-xs">
                  {plans.map(p => <div key={p.day} className="flex items-center justify-between gap-2">
                    <span><strong>Every Day {p.day}</strong> · {p.sets} × {p.reps} · {p.load === null ? 'last load' : p.load + ' ' + p.unit} · {NOTATION_LABEL[p.notation]}</span>
                    {expanded && <button disabled={busy} className="min-h-11 shrink-0 rounded-lg px-2 font-bold text-bad underline" aria-label={'Remove ' + name + ' from future Day ' + p.day}
                      onClick={() => void save({ action: 'stop', exerciseId: id, day: p.day })}>Stop Day {p.day}</button>}
                  </div>)}
                </div>}
              </section>
            );
          })}
        </div>
        <div className="border-t border-line p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          {result && <p role={result.error ? 'alert' : 'status'} className={'mb-2 text-sm font-bold ' + (result.error ? 'text-bad' : 'text-ok')}>{result.text}</p>}
          <button className="btn-primary min-h-12 w-full" disabled={busy} onClick={onClose}>{busy ? 'Saving…' : open ? 'Close without changes' : 'Done'}</button>
        </div>
      </div>
    </div>, document.body,
  );
}

function AccessoryFields({ id, existing, plan, profile, day, week, showStartSlot, active, history, busy, locked, expanded, save }: Props & {
  id: LowerId; existing?: LoggedExercise; plan?: AccessoryPlan; busy: boolean; locked: boolean; expanded: boolean;
  save: (change: AccessoryChange) => Promise<void>;
}) {
  const options = EQUIPMENT[id];
  const initial = options.find(n => n === existing?.loadNotation) ?? plan?.notation ?? options[0];
  const [notation, setNotation] = useState(initial);
  const unit = active?.settingsSnapshot.unit ?? profile.unit;
  const ownHistory = history.filter(s => s.profileId === profile.id);
  const unmeasured = existing && !options.some(n => n === existing.loadNotation);
  const previous = (n: AccessoryEquipment) => lastExtraSet(ownHistory, id, unit, n);
  const last = previous(notation);
  const first = existing?.sets[0];
  const [sets, setSets] = useState(String(existing?.sets.length ?? plan?.sets ?? 3));
  const [reps, setReps] = useState(String(first?.prescribedReps ?? plan?.reps ?? last?.reps ?? 10));
  const [load, setLoad] = useState(() => {
    if (unmeasured) return '';
    if (first && !first.suggested) return String(first.load ?? '');
    if (!plan || plan.load === null || plan.notation !== initial) return '';
    return String(plan.unit === unit ? plan.load : Number(normalizeWeight(plan.load, plan.unit, unit).toFixed(2)));
  });
  const [scope, setScope] = useState<'once' | 'day' | 'both'>('once');
  const target: AccessoryPlan = { exerciseId: id, day, sets: Number(sets), reps: Number(reps), notation, unit, load: load === '' ? null : Number(load) };
  return <>
    {unmeasured && <p className="mt-1 text-sm font-bold text-ink-2">Original load format unknown. {locked ? 'Recorded sets will stay unchanged.' : 'Choose equipment before updating. The old load will not carry over.'}</p>}
    {!(unmeasured && locked) && <p className="mt-1 text-xs text-ink-2">{labels[notation]} · {last ? 'Last ' + last.load + ' ' + unit + ' × ' + last.reps : 'No matching history'}</p>}
    {expanded && !locked && <form className="mt-3 space-y-3" onSubmit={event => { event.preventDefault(); void save({ action: 'save', plan: target, scope }); }}>
      <label className="block text-sm font-bold">Equipment
        <select className="field mt-1 min-h-11" value={notation} onChange={event => {
          const next = event.target.value as AccessoryEquipment;
          setNotation(next);
          setLoad(next === 'added_bodyweight' && !previous(next) ? '0' : '');
          setReps(String(previous(next)?.reps ?? 10));
        }}>{options.map(n => <option key={n} value={n}>{labels[n]}</option>)}</select>
      </label>
      <div className="grid grid-cols-[1fr_1.2fr_1.4fr] gap-2 text-xs font-bold">
        <label>Sets<input className="field mt-1 min-h-11" required type="number" min="1" max="30" inputMode="numeric" value={sets} onChange={e => setSets(e.target.value)} /></label>
        <label>{id === 'bulgarian-split-squat' ? 'Reps / leg' : 'Reps'}<input className="field mt-1 min-h-11" required type="number" min="1" max="200" inputMode="numeric" value={reps} onChange={e => setReps(e.target.value)} /></label>
        <label>Load ({unit})<input className="field mt-1 min-h-11" type="number" min="0" step="any" inputMode="decimal" placeholder={last ? String(last.load) : '—'} value={load} onChange={e => setLoad(e.target.value)} /></label>
      </div>
      <p className="text-xs text-ink-2">{notation === 'added_bodyweight' ? 'Enter 0 for bodyweight alone. ' : notation === 'machine_stack' ? 'Check the machine setup before reusing a load. ' : ''}Leave load empty to use your last set on this equipment, if available. Volume counts the entered load × reps once.</p>
      <label className="block text-sm font-bold">Apply to
        <select className="field mt-1 min-h-11" value={scope} onChange={e => setScope(e.target.value as typeof scope)}>
          <option value="once">This workout only</option><option value="day">Every Day {day}</option><option value="both">All lower days (1 and 3)</option>
        </select>
      </label>
      <button disabled={busy} className="btn-primary min-h-12 w-full">
        {active ? (existing ? 'Update accessory' : 'Add to workout') : showStartSlot ? `Add & start Week ${week} · Day ${day}` : 'Add & start workout'}
      </button>
      {existing && <button disabled={busy} className="btn-secondary min-h-11 w-full text-bad" type="button" onClick={() => void save({ action: 'remove', exerciseId: id })}>Remove from this workout</button>}
    </form>}
  </>;
}
