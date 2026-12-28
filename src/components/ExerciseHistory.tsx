import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChartNoAxesCombined, NotebookPen, X } from 'lucide-react';
import { exerciseSetup, updateSetup } from '../engine/equipment';
import { movementHistory, type Movement, type MovementDay } from '../engine/movementHistory';
import { useDialog } from '../lib/useDialog';
import { isSetupSpecific, NOTATION_LABEL } from '../program/loadNotation';
import type { UserProfile, WeightUnit, WorkoutSession } from '../types';
import type { SaveEquipment } from './EquipmentSettings';

export function HistoryTrigger({ movement, onOpen, label }: { movement: Movement; label?: string; onOpen: (movement: Movement) => void }) {
  return (
    <button type="button" className="history-trigger" aria-haspopup="dialog"
      aria-label={'History and setup for ' + movement.exerciseName} onClick={() => onOpen(movement)}>
      {label ?? movement.exerciseName}<ChartNoAxesCombined size={17} aria-hidden />
    </button>
  );
}

function formatDate(stamp: number, year = false) {
  return new Date(stamp).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', ...(year && { year: 'numeric' }),
  });
}

function relativeDate(stamp: number) {
  const date = new Date(stamp);
  const localDay = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = Math.round((localDay(new Date()) - localDay(date)) / 86400000);
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : days + ' days ago';
}

function HistoryPlot({ days, unit }: { days: MovementDay[]; unit: WeightUnit }) {
  const samples = days.filter(d => d.top).slice(0, 24).reverse();
  if (samples.length < 2) return null;
  const reps = samples.every(day => day.top!.load === 0);
  const values = samples.map(day => reps ? day.top!.actualReps : day.top!.load);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const points = values.map((value, i) => ({
    x: 10 + i * 300 / (samples.length - 1),
    y: hi === lo ? 43 : 72 - 58 * (value - lo) / (hi - lo),
  }));
  const title = reps ? 'Best reps' : 'Heaviest set · ' + unit;
  return (
    <figure className="history-plot">
      <figcaption><strong>{title}</strong><span>{lo === hi ? lo : lo + ' – ' + hi}</span></figcaption>
      <svg role="img" viewBox="0 0 320 86" aria-label={title + ' over ' + samples.length + ' sessions'}>
        <path d="M10 14H310 M10 43H310 M10 72H310" stroke="var(--color-line)" strokeDasharray="3 4" />
        <polyline points={points.map(p => p.x + ',' + p.y).join(' ')} stroke="currentColor" strokeWidth="2.5" fill="none" />
        {points.map(({ x, y }, i) => (
          <circle key={i} cx={x} cy={y} r={i === points.length - 1 ? 4.75 : 3} fill="currentColor">
            <title>{formatDate(samples[i].date, true)} · {values[i]} {reps ? 'reps' : unit}</title>
          </circle>
        ))}
      </svg>
      <div><span>{formatDate(samples[0].date)}</span><span>{samples.length} sessions</span><span>{formatDate(samples.at(-1)!.date)}</span></div>
    </figure>
  );
}

export function ExerciseHistory({ movement, profile, history, activeSession, onSave, onClose }: {
  movement: Movement;
  profile: UserProfile;
  history: WorkoutSession[];
  activeSession: WorkoutSession | null;
  onSave: SaveEquipment;
  onClose: () => void;
}) {
  const unit = movement.unit ?? activeSession?.settingsSnapshot.unit ?? profile.unit;
  const { gym, selected } = exerciseSetup(profile.equipment, movement, unit);
  const [draft, setDraft] = useState(selected);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const changed = draft.setup !== selected.setup || draft.note !== selected.note
    || draft.bar !== selected.bar || draft.machine !== selected.machine;
  const close = () => {
    if (!saving && (!changed || window.confirm('Close without saving changes to your exercise notes?'))) onClose();
  };
  const ref = useDialog({ onClose: close });
  const { days, best, trend } = useMemo(() => movementHistory(history, profile.id, movement, unit, activeSession?.sessionId),
    [history, profile.id, movement, unit, activeSession?.sessionId]);
  const latest = days[0];
  const last = latest?.top ?? latest?.sets[0];
  function describe(set: NonNullable<typeof last>) {
    return set.load + ' ' + unit + ' × ' + set.actualReps;
  }
  function edit(next: typeof draft) {
    setDraft(next);
    setStatus('');
  }
  async function save() {
    const next = { ...draft, setup: draft.setup.trim(), note: draft.note.trim() };
    const prefs = updateSetup(profile.equipment, next);
    if (!prefs || saving) return setStatus('Check the note and gym settings.');
    setSaving(true);
    try {
      if (await onSave(prefs)) {
        setDraft(next);
        setStatus('Notes saved for this setup.');
      } else setStatus('Changes could not be saved. Try again.');
    } catch { setStatus('Changes could not be saved. Try again.'); }
    finally { setSaving(false); }
  }

  return createPortal(
    <div className="history-backdrop" onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="exercise-history" ref={ref} role="dialog" aria-label="Exercise history" aria-modal="true" tabIndex={-1}>
        <header>
          <div><p className="eyebrow">Exercise history</p><h2>{movement.exerciseName}</h2></div>
          <button type="button" disabled={saving} onClick={close} aria-label="Close exercise history"><X size={19} /></button>
        </header>
        <div className="history-body">
          <p className="history-context">{NOTATION_LABEL[selected.notation]} · {unit}
            {isSetupSpecific(selected.notation) && ' · Compare only matching machines.'}</p>
          {latest ? <>
            <dl className="history-stats">
              <div><dt>Last session</dt><dd>{describe(last)}</dd><small>{relativeDate(latest.date)} · RIR {last.rir ?? '—'}</small></div>
              <div><dt>Personal best</dt><dd>{best ? describe(best) : '—'}</dd><small>Heaviest successful set</small></div>
              <div><dt>Four-week change</dt><dd>{trend ? (trend.value > 0 ? '+' : '') + Number(trend.value.toFixed(1)) + (trend.measure === 'load' ? '%' : ' reps') : '—'}</dd>
                <small>{!trend ? 'Needs comparable sets' : trend.measure === 'load' ? 'Load at ' + trend.at + ' reps' : 'Bodyweight only'}</small></div>
            </dl>
            <HistoryPlot days={days} unit={unit} />
          </> : <p>Log this movement and finish a workout to see past sets in this unit and setup.</p>}
          <fieldset disabled={saving} className="history-form">
            <legend><NotebookPen size={16} aria-hidden /> {gym?.name ?? 'Standard equipment'}</legend>
            {gym && selected.notation === 'barbell_total' && (
              <label>Bar for this exercise
                <select value={draft.bar ?? ''} onChange={e => edit({ ...draft, bar: e.target.value || undefined })}>
                  <option value="">Default · {gym.bars[0].name} ({gym.bars[0].weight} {unit})</option>
                  {gym.bars.map(bar => <option key={bar.name} value={bar.name}>{bar.name} · {bar.weight} {unit}</option>)}
                </select>
              </label>
            )}
            {gym && gym.machines.length > 0 && (isSetupSpecific(selected.notation) || selected.notation === 'unspecified') && (
              <label>Machine for weight buttons
                <select value={draft.machine ?? ''} onChange={e => edit({ ...draft, machine: e.target.value || undefined })}>
                  <option value="">Use regular increments</option>
                  {gym.machines.map(machine => <option key={machine.name} value={machine.name}>{machine.name}</option>)}
                </select>
              </label>
            )}
            <label>Equipment setup
              <textarea aria-label="Equipment setup" rows={2} maxLength={400} value={draft.setup} placeholder="Seat, cable height, grip or rack pins"
                onChange={e => edit({ ...draft, setup: e.target.value })} />
            </label>
            <label>Personal notes
              <textarea aria-label="Personal notes" rows={2} maxLength={600} value={draft.note} placeholder="A cue to remember next time"
                onChange={e => edit({ ...draft, note: e.target.value })} />
            </label>
            <p>Private to this lifter and gym. Included in your backup.</p>
            <button className="btn-primary" type="button" disabled={!changed || saving} onClick={() => void save()}>
              {saving ? 'Saving notes…' : 'Save notes'}
            </button>
            {status && <p role="status">{status}</p>}
          </fieldset>
          {days.length > 0 && <section className="history-sets">
            <h3>Previous sets</h3>
            {days.map((day, i) => (
              <details key={day.id} open={i === 0}>
                <summary>{formatDate(day.date, true)} · {day.sets.length} {day.sets.length === 1 ? 'set' : 'sets'}</summary>
                {day.sets.map((set, j) => (
                  <div key={j}><span>Set {j + 1}</span><strong>{describe(set)}</strong><span>RIR {set.rir ?? '—'}</span></div>
                ))}
                {day.notes.map((note, j) => <p key={j}>{note}</p>)}
              </details>
            ))}
          </section>}
        </div>
      </div>
    </div>, document.body,
  );
}
