import { useMemo, useState } from 'react';
import type { UserProfile, WorkoutSession } from '../types';
import type { TrendPoint } from '../engine/trends';
import { accessoryIdeas, possiblePlateau, strengthBlocks, weeklyMuscles } from '../engine/training';

type Props = {
  profile: UserProfile;
  history: WorkoutSession[];
};

export function StrengthComparison({ profile, history, movement, points }: Props & { movement: string; points: TrendPoint[] }) {
  const blocks = useMemo(() => strengthBlocks(history, movement, profile.unit), [history, movement, profile.unit]);
  const [latest, previous] = blocks;
  const change = previous && Math.round((latest.best / previous.best - 1) * 1000) / 10;
  return (
    <div className="strength-comparison text-xs text-ink-2">
      {possiblePlateau(points) && <p className="rounded-xl bg-sunk p-3"><strong>Possible plateau.</strong> Your best estimates on the last four training dates stayed within 2% over at least two weeks. Check whether the rep targets and setup were similar.</p>}
      <details>
        <summary>Compare training blocks {previous && <strong>{change > 0 ? '+' : ''}{change}%</strong>}</summary>
        <p>Best estimated max from 1–12 reps in each six-week block across all cycles. Only blocks with this movement are listed.</p>
        {!previous && <p className="mt-2">Log this movement in two blocks to compare.</p>}
        {blocks.map(({ cycle, block, best, sessions }) => (
          <div className="flex flex-wrap justify-between gap-x-2 mt-2" key={cycle + '-' + block}>
            <span>Cycle {cycle} · Block {block} · {sessions} {sessions === 1 ? 'workout' : 'workouts'}</span>
            <strong>{best} {profile.unit}</strong>
          </div>
        ))}
      </details>
    </div>
  );
}

export function TrainingInsights({ profile, history, now, onUpdateProfile }: Props & {
  now: number;
  onUpdateProfile?: (next: UserProfile) => Promise<boolean>;
}) {
  const groups = useMemo(() => weeklyMuscles(history, now), [history, now]);
  const ideas = useMemo(() => accessoryIdeas(history, profile), [history, profile]);
  const max = Math.max(1, ...groups.flatMap(item => [item.current, item.previous]));
  const [expanded, setExpanded] = useState(false);
  const [more, setMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const enabled = !!profile.training?.accessoryIdeas;
  return (
    <div className="progress-panels">
      <section className="card training-review">
        <p className="eyebrow">Muscle volume</p>
        <h2>Weekly work sets</h2>
        <p>Week to date from Monday and the full week before. Primary muscles count once per set, secondary muscles count half.</p>
        {!groups.length ? <p>Log working sets for a mapped exercise to see your weekly breakdown.</p> : <>
          <div className="work-comparison text-xs text-muted"><span>Muscle</span><span>Current</span><span>Prior</span></div>
          {groups.slice(0, expanded ? groups.length : 5).map(({ name, current, previous }) => (
            <div className="work-comparison" key={name}>
              <div>{name}
                <span className="work-bars" aria-hidden>
                  <span style={{ width: current * 100 / max + '%' }} />
                  <span style={{ width: previous * 100 / max + '%' }} />
                </span>
              </div>
              <strong className="text-accent-ink">{current}</strong><span>{previous}</span>
            </div>
          ))}
          {groups.length > 5 && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Show fewer muscles' : 'Show all ' + groups.length + ' muscles'}</button>}
        </>}
      </section>
      <section className="card training-review">
        <p className="eyebrow">Optional coaching</p>
        <h2>Accessory progression</h2>
        <p>Compare your last two first sets for each T3 or added movement. Workbook targets stay unchanged.</p>
        {onUpdateProfile && <button className="btn-secondary w-full" role="switch" aria-checked={enabled} disabled={saving} type="button"
          onClick={async () => {
            setSaving(true);
            try { await onUpdateProfile({ ...profile, training: { ...profile.training, accessoryIdeas: !enabled } }); }
            finally { setSaving(false); }
          }}>{enabled ? 'Hide' : 'Show'} accessory suggestions</button>}
        {enabled && !ideas.length && <p>Finish this accessory on two separate dates using the same weight unit to see an idea.</p>}
        {ideas.slice(0, more ? ideas.length : 3).map(idea => <div key={idea.movement} className="accessory-idea">
          <strong>{idea.label}</strong>
          <p>{idea.load} {profile.unit} × {idea.reps} · {idea.increase
            ? 'You met the first-set target twice at this load with 2+ reps left. Consider the smallest available increase for a similar target.'
            : 'Try to match the target with consistent form before increasing load.'}</p>
        </div>)}
        {ideas.length > 3 && <button type="button" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Show fewer ideas' : 'Show all ' + ideas.length + ' ideas'}</button>}
      </section>
    </div>
  );
}
