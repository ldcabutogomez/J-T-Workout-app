import { useId, useMemo } from 'react';
import { ArrowDown, ArrowUpRight, Dumbbell, Footprints, Layers, ListChecks, Plus } from 'lucide-react';
import type { DayPrescription, RunSession, UserProfile } from '../types';
import { currentWeekRunSummary, formatRunDistance } from '../engine/runs';
import { getDayPrescription } from '../program/prescriptions';

// Corner's compact gradient chart. Each point is a program week, never a prediction
// of what the lifter will actually log. Mark the selected week rather than the end.
function PlanSpark({ values, week }: { values: number[]; week: number }) {
  const id = useId();
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const x = (i: number) => 5 + (i * 190) / (values.length - 1);
  const y = (v: number) => 42 - (hi === lo ? 18 : ((v - lo) * 35) / (hi - lo));
  const line = values.map((v, i) => (i ? 'L' : 'M') + x(i) + ' ' + y(v)).join(' ');
  return (
    <svg viewBox="0 0 200 50" preserveAspectRatio="none" className="today-spark" aria-hidden="true">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".19" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={line + ' V50 H5 Z'} fill={'url(#' + id + ')'} />
      <path d={line} stroke="currentColor" fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      <path d={'M' + x(week - 1) + ' 0V50'} stroke="currentColor" opacity=".65" strokeDasharray="2 3" />
      <circle cx={x(week - 1)} cy={y(values[week - 1])} r="4.5" fill="currentColor" />
    </svg>
  );
}

function planTotals(day: DayPrescription) {
  const slots = day.exercises.filter(slot => slot.prescribedSets.length);
  return {
    primaryReps: slots[0].prescribedSets[0].prescribedReps,
    exercises: slots.length,
    sets: slots.reduce((sum, slot) => sum + slot.prescribedSets.length, 0),
  };
}

export function SessionOutlook({ prescription, profile, rollover, onOpenProgram }: {
  rollover?: boolean;
  prescription: DayPrescription;
  profile: UserProfile;
  onOpenProgram?: () => void;
}) {
  const { dayNumber, week } = prescription;
  const weeks = useMemo(() => Array.from({ length: 12 }, (_, i) =>
    planTotals(getDayPrescription(i + 1, dayNumber, profile))), [dayNumber, profile]);
  const top = prescription.exercises[0].prescribedSets[0];
  const metrics = [
    { id: 'primaryReps', icon: Dumbbell, name: 'First set', unit: top.type === 'straight' ? 'reps' : 'RM',
      detail: top.type === 'test' ? 'Max test' : top.type === 'straight' ? 'Straight sets' : 'Rep max' },
    { id: 'exercises', icon: Layers, name: 'Exercises', detail: 'Programmed' },
    { id: 'sets', icon: ListChecks, name: 'Work sets', detail: 'Excl. warm-ups' },
  ] as const;
  return (
    <section className="card today-outlook">
      <div className="today-split">
        <h2>Session overview</h2>
        {onOpenProgram && <button type="button" onClick={onOpenProgram}>Full plan <ArrowUpRight /></button>}
      </div>
      <div className="today-metrics">
        {metrics.map(({ id, icon: Icon, name, detail, ...metric }) => (
          <div key={id} className="today-metric">
            <span><Icon size={16} aria-hidden />{name}</span>
            <strong>{weeks[week - 1][id]}{'unit' in metric && <small>{metric.unit}</small>}</strong>
            <small>{detail}</small>
            <PlanSpark values={weeks.map(item => item[id])} week={week} />
          </div>
        ))}
      </div>
      <div className="today-split today-key">
        <small>{rollover ? 'This lift' : 'Day ' + dayNumber} over 12 weeks · dot marks week {week}</small>
        <a href="#workbook-prescription">View sets <ArrowDown /></a>
      </div>
    </section>
  );
}

export function RunningCard({ runs, onLogRun }: { runs: RunSession[]; onLogRun: () => void }) {
  const summary = currentWeekRunSummary(runs);
  return (
    <section className="card today-runs">
      <div className="today-split">
        <h2>Running</h2>
        <Footprints size={20} aria-hidden />
      </div>
      <div className="today-run-stats">
        <span><strong>{summary.count}</strong>This week</span>
        <span><strong>{summary.count ? formatRunDistance(summary.distanceMeters, summary.unit).split(' ')[0] : '—'}</strong>{summary.unit}</span>
        <span><strong>{summary.count ? summary.averagePace.split(' ')[0] : '—'}</strong>Pace /{summary.unit}</span>
      </div>
      <p>Runs are separate from your lifting goal.</p>
      <button type="button" onClick={onLogRun} className="btn-secondary"><Plus size={17} aria-hidden /> Log a run</button>
    </section>
  );
}
