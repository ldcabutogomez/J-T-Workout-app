import { useMemo, useState } from 'react';
import { EXERCISE_MUSCLES, MUSCLE_GROUPS, MUSCLE_LABELS, type MuscleGroup } from '../engine/muscles';
import { historyKey, historyLabel } from '../engine/extras';
import type { WorkoutSession } from '../types';

// Adapted from Corner's interactive strength view. The split regions match J&T's existing exercise catalog.
// Each path describes half the figure about x=0. The other half is mirrored.
// The silhouette supplies the joints, with separate interactive muscle regions.
const body =
  'M0 5 Q15 4 16 17 L15 30 L12 40 9 43 10 50 24 56 Q39 58 43 66 L47 82 51 95 54 113 Q60 122 62 138 L66 155 73 168 71 180 64 178 58 167 57 160 53 149 45 132 42 118 35 100 32 89 28 107 24 127 29 144 34 163 35 180 31 204 26 223 26 237 Q32 252 27 277 L23 303 24 311 29 321 27 325 11 325 10 318 13 303 10 274 8 248 10 233 7 216 4 190 2 169 0 166Z';
const head = 'M0 7 Q13 7 14 17 L13 31 8 40 2 43 0 43 Z';
const forearm = 'M45 115 L52 113 Q59 121 61 137 L64 154 58 156 48 136Z';
const front: Partial<Record<MuscleGroup, string[]>> = {
  side_delts: ['M27 57 Q41 58 43 68 L45 81 40 79 37 68Z'],
  front_delts: ['M26 58 L36 69 38 78 34 77 32 68Z'],
  chest: ['M2 62 L24 60 32 73 31 81 Q25 90 9 88 L2 84Z'],
  biceps: ['M35 80 L45 84 Q51 91 52 110 L47 113 40 105 35 93Z'],
  forearms: [forearm],
  abs: [
    'M2 89 L12 91 13 101 2 100Z',
    'M2 103 L13 104 13 114 2 114Z',
    'M2 117 L13 117 12 127 2 129Z',
    'M2 132 L12 130 11 142 2 153Z',
  ],
  obliques: [
    'M16 92 L30 86 25 110 23 127 14 138Z',
    'M14 142 L22 132 26 145 15 152Z',
  ],
  hip_abductors: ['M25 128 L30 145 25 145 24 138Z'],
  hip_adductors: ['M4 161 L15 155 11 172 6 189Z'],
  quads: [
    'M18 153 L26 147 Q35 169 32 190 L26 209 23 197 25 177Z',
    'M15 163 L18 158 Q25 175 21 196 L17 211 12 184Z',
    'M10 187 L15 211 20 221 Q10 221 9 205Z',
  ],
  calves: ['M21 239 L25 242 27 256 23 279 20 298 19 277Z'],
};
const back: Partial<Record<MuscleGroup, string[]>> = {
  traps: ['M2 46 L10 51 25 59 14 70 3 90Z'],
  upper_back: [
    'M17 70 L27 61 31 74 28 85 11 85Z',
  ],
  rear_delts: ['M30 58 Q41 59 44 70 L45 80 34 76Z'],
  triceps: ['M35 78 L45 83 51 99 51 109 46 113 40 100Z'],
  forearms: [forearm],
  lats: ['M10 88 L31 84 26 106 19 119 5 100Z'],
  spinal_erectors: ['M3 97 L14 114 19 132 12 132 2 143Z'],
  obliques: ['M19 120 L25 108 23 123 27 137 21 133Z'],
  glutes: ['M2 147 L13 136 Q30 134 31 159 Q28 173 14 170 L2 165Z'],
  hamstrings: [
    'M7 171 L17 174 16 196 12 217Z',
    'M20 174 L32 168 32 187 25 217 18 204Z',
  ],
  calves: [
    'M14 237 Q5 251 13 276 L17 278 18 252Z',
    'M22 237 Q31 250 25 271 L21 275 20 252Z',
  ],
};
type Role = 'primary' | 'assisting';

function setCounts(sessions: WorkoutSession[]) {
  const totals = Object.fromEntries(MUSCLE_GROUPS.map(group => [group, {
    primary: 0, assisting: 0,
  }])) as Record<MuscleGroup, Record<Role, number>>;
  const byExercise = new Map<string, { name: string; count: number; primary: MuscleGroup[]; assisting: MuscleGroup[] }>();
  let total = 0;
  let unmapped = 0;
  for (const session of sessions) for (const exercise of session.exercises) {
    const sets = exercise.sets.filter(set => set.completed).length;
    if (!sets) continue;
    total += sets;
    const id = exercise.exerciseId.replace(/^custom-/, '');
    const mapping = EXERCISE_MUSCLES[id];
    if (!mapping) { unmapped += sets; continue; }
    for (const group of mapping.primary) totals[group].primary += sets;
    for (const group of mapping.secondary) totals[group].assisting += sets;
    const key = historyKey(exercise);
    const row = byExercise.get(key);
    if (row) row.count += sets;
    else byExercise.set(key, { name: historyLabel(exercise), count: sets, primary: mapping.primary, assisting: mapping.secondary });
  }
  return { totals, total, unmapped, byExercise };
}

/** Count sets by role using the exact completed-workout range used by the volume chart. */
export function TrainingMuscleMap({ sessions }: { sessions: WorkoutSession[] }) {
  const [role, setRole] = useState<Role>('primary');
  const [selected, select] = useState<MuscleGroup>();
  const { totals, total, unmapped, byExercise } = useMemo(() => setCounts(sessions), [sessions]);
  const highest = MUSCLE_GROUPS.reduce((best, group) => totals[group][role] > totals[best][role] ? group : best);
  const max = totals[highest][role];
  const active = selected ?? highest;
  const direct = [...byExercise].filter(([, row]) => row[role].includes(active));
  return (
    <section id="progress-muscles" tabIndex={-1} className="card lifting-map" aria-labelledby="muscle-map-title">
      <div className="map-head">
        <div>
          <h2 id="muscle-map-title">Muscle map · Lifting only</h2>
          <p className="text-sm text-muted">{total.toLocaleString()} working sets · Completed workouts</p>
        </div>
        <div className="trend-periods">
          {(['primary', 'assisting'] as const).map(key => (
            <button type="button" key={key} aria-pressed={key === role} onClick={() => { setRole(key); select(undefined); }}>
              {key === 'primary' ? 'Primary' : 'Assisting'}
            </button>
          ))}
        </div>
      </div>
      <div className="lifting-figures">
        {(['Front', 'Back'] as const).map(side => (
          <figure key={side}>
            <svg viewBox="-77 0 154 330" aria-label={side + ' lifting muscle map'} role="group">
              {[25, 75, 125, 175, 225, 275, 325].map(y => (
                <path key={y} d={'M-74 ' + y + 'h148'} stroke="var(--color-line)" strokeDasharray="2 4" />
              ))}
              {[1, -1].map(dir => (
                <g key={dir} transform={`scale(${dir} 1)`}>
                  <path d={body} fill="var(--color-sunk)" stroke="var(--color-muted)" strokeWidth=".8" />
                  <path d={head} fill="var(--color-line)" />
                </g>
              ))}
              {MUSCLE_GROUPS.map(key => {
                const paths = (side === 'Front' ? front : back)[key];
                if (!paths) return null;
                const count = totals[key][role];
                return (
                  <g key={key} role="button" tabIndex={0} aria-pressed={key === active}
                    aria-label={`${side} ${MUSCLE_LABELS[key]}, ${count} ${role} sets`}
                    onClick={() => select(key)}
                    onKeyDown={event => {
                      if (event.key === ' ' || event.key === 'Enter') {
                        event.preventDefault();
                        select(key);
                      }
                    }}>
                    <title>{MUSCLE_LABELS[key]} · {totals[key].primary} primary, {totals[key].assisting} assisting</title>
                    {[1, -1].map(dir => (
                      <g key={dir} transform={`scale(${dir} 1)`}>
                        {paths.map(path => <path key={path} d={path} fill={count ? 'var(--color-accent)' : 'var(--color-line)'}
                          fillOpacity={count ? .38 + .62 * count / max : 1}
                          stroke={key === active ? 'var(--color-ink)' : count ? 'var(--color-accent)' : 'var(--color-muted)'}
                          strokeWidth={key === active ? 1.5 : .65} strokeLinejoin="round" />)}
                      </g>
                    ))}
                  </g>
                );
              })}
            </svg>
            <figcaption>{side}</figcaption>
          </figure>
        ))}
      </div>
      <p className="map-legend">{max ? <>No sets <span /> {max} {role} {max === 1 ? 'set' : 'sets'}</> : <>No assigned {role} sets</>}</p>
      <div className="map-breakdown">
        <label>Inspect muscle
          <select className="field mt-1" value={active} onChange={event => select(event.target.value as MuscleGroup)}>
            {MUSCLE_GROUPS.map(key => <option key={key} value={key}>{MUSCLE_LABELS[key]} · {totals[key][role]}</option>)}
          </select>
        </label>
        <div className="map-counts" aria-live="polite">
          <span><b>{totals[active].primary}</b> Primary</span>
          <span><b>{totals[active].assisting}</b> Assisting</span>
        </div>
        {direct.length > 0
          ? <ul>{direct.map(([id, row]) => <li key={id}><span>{row.name}</span><strong>{row.count} {row.count === 1 ? 'set' : 'sets'}</strong></li>)}</ul>
          : <p>No {role} sets for {MUSCLE_LABELS[active]} in this range.</p>}
        <p>A set may train multiple muscles.{unmapped > 0 && ` No muscle mapping for ${unmapped} of these sets.`}</p>
      </div>
    </section>
  );
}
