import { HistoryTrigger, ExerciseHistory } from './ExerciseHistory';
import type { SaveEquipment } from './EquipmentSettings';
import type { Movement } from '../engine/movementHistory';
import { isLowerAccessory } from '../program/extraCatalog';
import { findTopSet, historyKey, historyLabel } from '../engine/extras';
import { useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { RunSession, SessionHighlights, UserProfile, WorkoutSession } from '../types';
import { normalizeWeight } from '../engine/jnt2Engine';
import { BADGES, computeStreak, countResults, deriveHighlights, loggedDurationMs, volumeInUnit } from '../engine/achievements';
import { validCompleted } from '../engine/encouragement';
import { ProgressRing } from './ProgressRing';
import { BadgeIcon } from './BadgeIcon';
import { StreakLabel } from './StreakLabel';
import { countsTowardStats, fmtCount } from '../engine/sessionValidity';
import { AnalyticsDashboard } from './AnalyticsDashboard';
import { RepLoadChart, type RepLoadPoint } from './charts/Charts';
import { levelFor } from '../engine/xp';
import { cycleNumber, cycleOf } from '../engine/cycles';
import { ChevronDown, ChevronUp, Trash2, Trophy } from 'lucide-react';
import { RunProgress } from './RunProgress';

export interface HistoryView {
  owner: string;
  cycle: string;
  filter: string;
  search: string;
  limit: number;
  expanded: string | null;
  scrollY: number;
}

interface ProgressTabProps {
  view?: MutableRefObject<HistoryView | null>;
  derived?: Map<string, SessionHighlights>;
  profile: UserProfile | null;
  history: WorkoutSession[];
  runs: RunSession[];
  onSaveEquipment?: SaveEquipment;
  onUpdateProfile?: (next: UserProfile) => Promise<boolean>;
  onEditSession: (session: WorkoutSession) => void;
  onDeleteSession: (sessionId: string, isDemo?: boolean) => void;
  onDeleteRun: (runId: string) => void;
}

export function ProgressTab({ profile, history, view: pageView, derived: shared, runs, onSaveEquipment, onUpdateProfile, onEditSession, onDeleteSession, onDeleteRun }: ProgressTabProps) {
  const localView = useRef<HistoryView | null>(null);
  const view = pageView ?? localView;
  const derived = useMemo(() => shared ?? deriveHighlights(history), [shared, history]);
  const [historyTarget, setHistoryTarget] = useState<Movement>();
  const [selectedExercise, setSelectedExercise] = useState<string>('');
  const [selectedBadgeId, setSelectedBadgeId] = useState<string | null>(null);
  if (!profile) return null;

  const counted = history.filter(countsTowardStats);
  // A partial workout still records any completed optional sets. Keep the existing completed-only
  // rule for programmed lifts. Each equipment convention gets a separate series.
  const recorded = counted.flatMap((session) => session.exercises
    .filter((exercise) => validCompleted(session) || (exercise.isExtra && isLowerAccessory(exercise.exerciseId)))
    .map((exercise) => ({ session, exercise, id: historyKey(exercise) })));
  const options = new Map(recorded.map(({ id, exercise }) => [id, exercise]));
  const exerciseOptions = [...options].map(([id, exercise]) => ({ id, name: historyLabel(exercise, true) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const activeExercise = options.has(selectedExercise) ? selectedExercise : exerciseOptions[0]?.id ?? '';
  const selected = options.get(activeExercise);
  const lower = selected && isLowerAccessory(selected.exerciseId);

  const records = (() => {
    const result = new Map<number, { load: number; week: number; date: number }>();
    recorded.filter((item) => item.id === activeExercise).forEach(({ session, exercise }) => {
      const set = findTopSet(exercise, (item) => item.completed && item.actualReps !== null && item.load !== null);
      if (!set || set.actualReps === null || set.load === null) return;
      const load = normalizeWeight(set.load, set.unit, profile.unit);
      const prior = result.get(set.actualReps);
      if (!prior || load > prior.load) result.set(set.actualReps, { load, week: session.week, date: session.completedTime ?? session.startTime });
    });
    return result;
  })();

  const streak = computeStreak(history, profile.weeklyGoalSessions ?? 4);
  const unlocked = new Map((profile.unlockedBadges ?? []).map((badge) => [badge.id, badge.unlockedAt]));
  const sessionVolumes = new Map(counted.map(session => [session.sessionId, volumeInUnit(session, profile.unit)]));
  const lifetimeVolume = Math.round(counted.filter(validCompleted).reduce((sum, session) => sum + (sessionVolumes.get(session.sessionId) ?? 0), 0));
  const maxSessionVolume = Math.max(1, ...sessionVolumes.values());
  const level = levelFor(history, profile, derived);
  const earnedCount = BADGES.filter((badge) => unlocked.has(badge.id)).length;
  const selectedBadge = BADGES.find((badge) => badge.id === selectedBadgeId) ?? null;

  return (
    <div className="progress-page">
      {historyTarget && onSaveEquipment && <ExerciseHistory movement={historyTarget} profile={profile} history={history}
        activeSession={null} onSave={onSaveEquipment} onClose={() => setHistoryTarget(undefined)} />}
      <AnalyticsDashboard highlights={derived} onUpdateProfile={onUpdateProfile} profile={profile} history={history} />
      <RunProgress runs={runs} onDelete={onDeleteRun} />

      <section className="progress-goal flex items-center gap-4 card p-5">
        <ProgressRing value={streak.weeklyCount} max={streak.weeklyGoal} size={84}>
          <span className="font-mono text-base font-black text-ink">{fmtCount(streak.weeklyCount)}/{streak.weeklyGoal}</span>
        </ProgressRing>
        <div>
          <p className="font-black text-ink">{streak.goalMet ? 'Weekly goal hit!' : 'This week'}</p>
          <p className="text-xs text-muted mt-0.5">{streak.streakWeeks > 0 ? <StreakLabel weeks={streak.streakWeeks} /> : 'Hit your weekly goal to start a streak'}</p>
          {lifetimeVolume > 0 && <p className="text-xs text-muted mt-1 font-mono">{lifetimeVolume.toLocaleString()} {profile.unit} lifted since tracking began</p>}
        </div>
      </section>

      <section className="card progress-level p-5">
        <div className="flex items-baseline justify-between">
          <h2 className="font-black">Level {level.level} · {level.title}</h2>
          <span className="font-mono text-xs text-muted">{level.xp.toLocaleString()} XP</span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-sunk" role="progressbar" aria-valuemin={0} aria-valuemax={level.span} aria-valuenow={level.into} aria-label="XP to next level">
          <div className="h-full rounded-full bg-accent transition-all duration-700" style={{ width: `${level.pct}%` }} />
        </div>
        <p className="mt-1 text-xs text-muted">{level.into} / {level.span} XP to level {level.level + 1}. Earn XP from sets, finished workouts, PRs, goal weeks and badges.</p>
      </section>

      <section id="progress-badges" tabIndex={-1} className="card progress-badges p-5 space-y-3">
        <div className="flex items-baseline justify-between"><h2 className="text-xl font-black">Badges</h2><span className="chip">{earnedCount}/{BADGES.length} earned</span></div>
        <div className="badge-grid">
          {BADGES.map((badge) => {
            const earned = unlocked.has(badge.id);
            const selected = badge.id === selectedBadgeId;
            return <button type="button" key={badge.id} title={badge.description} aria-pressed={selected} onClick={() => setSelectedBadgeId(selected ? null : badge.id)} className={`min-h-20 rounded-2xl border p-2 text-center transition ${earned ? 'border-accent/40 bg-accent/10' : 'border-line bg-paper opacity-55'} ${selected ? 'ring-2 ring-accent-ink ring-offset-1 ring-offset-surface' : ''}`}><span className="flex justify-center"><BadgeIcon name={badge.icon} earned={earned} /></span><strong className="mt-1 block text-[11px] leading-tight text-ink">{badge.name}</strong></button>;
          })}
        </div>
        {selectedBadge ? <div className="rounded-xl border border-line bg-sunk p-3"><div className="flex items-center justify-between gap-2"><strong className="text-sm">{selectedBadge.name}</strong><span className={`text-xs font-bold ${unlocked.has(selectedBadge.id) ? 'text-ok' : 'text-muted'}`}>{unlocked.has(selectedBadge.id) ? `Earned ${new Date(unlocked.get(selectedBadge.id) ?? 0).toLocaleDateString()}` : 'Locked'}</span></div><p className="mt-1 text-xs text-muted">{selectedBadge.description}</p></div> : <p className="text-center text-xs text-muted">Tap a badge to see how it is earned.</p>}
      </section>

      <section className="card p-5 space-y-3">
        <div className="flex gap-2 items-center"><Trophy className="w-5 h-5 text-gold-ink" /><div><p className="eyebrow">Rep strength</p><h2 className="text-xl font-black">Strength profile</h2></div></div>
        {exerciseOptions.length ? <select aria-label="Strength profile exercise" value={activeExercise} onChange={(event) => setSelectedExercise(event.target.value)} className="w-full min-h-11 bg-paper border border-line rounded-xl px-3 text-sm font-bold">{exerciseOptions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select> : <p className="text-xs text-muted">No comparable top sets recorded yet.</p>}
        {lower && <p className="text-xs text-muted">{historyLabel(selected)}. Includes optional top sets from partial workouts.</p>}
        <RepLoadChart
          key={activeExercise}
          fitReps={lower}
          title={`${exerciseOptions.find((item) => item.id === activeExercise)?.name ?? 'Exercise'} rep-strength profile`}
          unit={profile.unit}
          points={[...records.entries()].map(([reps, record]) => ({ reps, load: Number(record.load.toFixed(2)), at: record.date, week: record.week } satisfies RepLoadPoint))}
        />
      </section>

      <SessionHistory key={profile.id} owner={profile.id} view={view} history={history} derived={derived}
        sessionVolumes={sessionVolumes} maxSessionVolume={maxSessionVolume} onSaveEquipment={onSaveEquipment}
        setHistoryTarget={setHistoryTarget} onEditSession={onEditSession} onDeleteSession={onDeleteSession} />
    </div>
  );
}

const PAGE_SIZE = 20;

function SessionHistory({ owner, view, history, derived, sessionVolumes, maxSessionVolume, onSaveEquipment, setHistoryTarget, onEditSession, onDeleteSession }:
  Required<Pick<ProgressTabProps, 'view' | 'derived'>> & Pick<ProgressTabProps, 'history' | 'onSaveEquipment' | 'onEditSession' | 'onDeleteSession'> & {
    owner: string; sessionVolumes: Map<string, number>; maxSessionVolume: number; setHistoryTarget: (target: Movement) => void;
  }) {
  const saved = view.current?.owner === owner ? view.current : null;
  const [expanded, setExpanded] = useState(saved?.expanded ?? null);
  const [cycle, setCycle] = useState(saved?.cycle ?? 'all');
  const [filter, setFilter] = useState(saved?.filter ?? 'all');
  const [search, setSearch] = useState(saved?.search ?? '');
  const [limit, setLimit] = useState(saved?.limit ?? PAGE_SIZE);
  const cycles = useMemo(() => [...new Set(history.map(cycleOf))].sort((a, b) => cycleNumber(a) - cycleNumber(b)), [history]);
  const cycleFilter = cycles.includes(cycle) ? cycle : 'all';
  // Keep private search text only in memory. Capture the offset before unmounting the tall list.
  useLayoutEffect(() => () => {
    view.current = { owner, cycle: cycleFilter, filter, search, limit, expanded, scrollY: window.scrollY };
  }, [view, owner, cycleFilter, filter, search, limit, expanded]);

  const names = useMemo(() => history.map((session) => [
    session.customName, session.note, ...session.exercises.flatMap((exercise) =>
      [historyLabel(exercise), exercise.swappedFrom?.exerciseName, exercise.userNote]),
  ].join(' ').toLowerCase()), [history]);
  const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const filteredHistory = history.filter((session, index) =>
    (cycleFilter === 'all' || cycleOf(session) === cycleFilter)
    && (filter !== 'pr' || derived.get(session.sessionId)?.results.some((result) => result.kind === 'all_time_pr'))
    && (filter !== 'partial' || session.isPartial || session.status === 'partial')
    && (filter !== 'rollover' || session.rollover)
    && terms.every((term) => names[index].includes(term)));
  const visibleHistory = filteredHistory.slice(0, limit);
  const remaining = filteredHistory.length - visibleHistory.length;
  const resetPage = () => { setExpanded(null); setLimit(PAGE_SIZE); };
  const field = 'w-full min-w-0 min-h-11 bg-paper border border-line rounded-xl px-3 text-base text-ink';
  return (
      <section id="progress-history" tabIndex={-1} className="card p-4 sm:p-5 space-y-3">
        <h2 className="text-lg font-black">Session history</h2>
        {history.length > 0 && <>
          <input className={field} type="search" aria-label="Search exercises and notes" placeholder="Search exercises and notes"
            autoComplete="off" value={search} onChange={(event) => { setSearch(event.target.value); resetPage(); }} />
          <div className="flex gap-2">
            {cycles.length > 1 && <select value={cycleFilter} onChange={(event) => { setCycle(event.target.value); resetPage(); }} aria-label="Show cycle" className={field}>
              <option value="all">All cycles</option>
              {cycles.map((id) => <option key={id} value={id}>Cycle {cycleNumber(id)}</option>)}
            </select>}
            <select className={field} value={filter} aria-label="Filter sessions" onChange={(event) => { setFilter(event.target.value); resetPage(); }}>
              <option value="all">All sessions</option>
              <option value="pr">PRs</option>
              <option value="partial">Partial</option>
              <option value="rollover">Rollover</option>
            </select>
          </div>
          <div className="flex items-center justify-between gap-2 text-xs text-muted">
            <span role="status">{filteredHistory.length ? `Showing ${visibleHistory.length} of ${filteredHistory.length}${filteredHistory.length === 1 ? ' session' : ' sessions'}` : 'No matching sessions.'}</span>
            {(search || cycleFilter !== 'all' || filter !== 'all') && <button type="button" className="min-h-11 px-2 font-bold text-accent-ink"
              onClick={() => { setSearch(''); setFilter('all'); setCycle('all'); resetPage(); }}>Clear filters</button>}
          </div>
        </>}
        {history.length === 0 && <div className="p-5 text-center text-xs text-muted bg-paper rounded-2xl">No session records yet.</div>}
        <div className="space-y-2">
        {visibleHistory.map((session, index) => {
          const open = expanded === session.sessionId;
          const prCount = countResults(derived.get(session.sessionId)?.results ?? [], 'all_time_pr');
          const setCount = session.exercises.reduce((sum, exercise) => sum + exercise.sets.filter((set) => set.completed).length, 0);
          const volume = derived.get(session.sessionId)?.totalVolume ?? 0;
          const normalizedVolume = sessionVolumes.get(session.sessionId) ?? 0;
          return <div key={session.sessionId} className="relative pl-6">
            <span aria-hidden className={`absolute left-0 top-5 h-3.5 w-3.5 rounded-full border-2 border-surface ${prCount > 0 ? 'bg-gold ring-2 ring-gold/25' : session.status === 'completed' ? 'bg-ok' : session.status === 'partial' ? 'bg-accent' : 'bg-muted'}`} />
            {index < visibleHistory.length - 1 && <span aria-hidden className="absolute bottom-[-0.75rem] left-[6px] top-8 w-px bg-line" />}
          <article className="bg-paper/70 border border-line rounded-2xl p-3">
            <button aria-expanded={open} onClick={() => setExpanded(open ? null : session.sessionId)} className="w-full flex justify-between items-center gap-3 text-left min-h-11"><div className="min-w-0 flex-1"><strong className="text-sm">{session.workoutKind === 'custom' ? (session.customName ?? 'Custom workout') : <>{cycles.length > 1 ? `Cycle ${cycleNumber(cycleOf(session))} · ` : ''}Week {session.week} · {session.rollover ? 'Rollover' : 'Day ' + session.day}</>}</strong><div className="flex flex-wrap gap-x-2 gap-y-0.5 mt-1 text-xs uppercase"><span className={session.status === 'completed' ? 'text-ok' : session.status === 'partial' ? 'text-accent-ink' : 'text-muted'}>{session.status}</span>{session.workoutKind === 'custom' && <span className="text-muted">custom</span>}{session.isDemo && <span className="text-muted">demo</span>}<span className="text-muted">{setCount} sets</span>{prCount > 0 && <span className="font-bold text-gold-ink">{prCount} PR{prCount > 1 ? 's' : ''}</span>}{session.note && <span className="text-muted">note</span>}</div><p className="mt-1 text-xs text-muted">{new Date(session.completedTime ?? session.startTime).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}{volume > 0 ? ` · ${volume.toLocaleString()} ${session.settingsSnapshot.unit}` : ''}{loggedDurationMs(session) > 0 ? ` · ${Math.max(1, Math.round(loggedDurationMs(session) / 60_000))} min` : ''}</p>{volume > 0 && <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-sunk" aria-label={`${volume.toLocaleString()} ${session.settingsSnapshot.unit} volume`}><span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(4, (normalizedVolume / maxSessionVolume) * 100)}%` }} /></span>}</div>{open ? <ChevronUp className="w-4 h-4 shrink-0" /> : <ChevronDown className="w-4 h-4 shrink-0" />}</button>
            {open && <div className="border-t border-line mt-2 pt-3 space-y-2">
              {session.note && <p className="whitespace-pre-wrap rounded-xl bg-sunk p-2 text-xs text-ink-2"><strong>Workout note:</strong> {session.note}</p>}
              {session.encouragementMessage && <p className="text-xs text-accent-ink bg-accent/10 rounded-xl p-2">{session.encouragementMessage}</p>}
              {session.exercises.filter((exercise) => exercise.sets.some((set) => set.completed)).map((exercise) => <div key={exercise.slotId} className="bg-surface rounded-xl p-2"><strong className="text-xs">{exercise.isExtra ? 'Extra' : exercise.tier} · {onSaveEquipment && !session.isDemo
                ? <HistoryTrigger label={historyLabel(exercise)} movement={{ ...exercise, unit: session.settingsSnapshot.unit }} onOpen={setHistoryTarget} />
                : historyLabel(exercise)}</strong>{exercise.userNote && <p className="mt-1 whitespace-pre-wrap text-xs italic text-ink-2">{exercise.userNote}</p>}{exercise.swappedFrom && <span className="ml-1 text-xs text-muted">(swapped from {exercise.swappedFrom.exerciseName})</span>}<div className="flex flex-wrap gap-1 mt-1">{exercise.sets.filter((set) => set.completed).map((set) => <span key={set.setId} className="text-xs font-mono bg-paper border border-line rounded px-1.5 py-0.5">{set.actualReps}r @ {set.load}{set.unit}</span>)}</div></div>)}
              <div className="flex justify-end gap-2 pt-2">{!session.isDemo && <button onClick={() => onEditSession(session)} className="px-3 py-2 rounded-xl bg-sunk text-xs font-bold">Edit without advancing</button>}<button onClick={() => onDeleteSession(session.sessionId, session.isDemo)} className="px-3 py-2 rounded-xl text-bad text-xs font-bold"><Trash2 className="inline w-3 h-3 mr-1" />Delete</button></div>
            </div>}
          </article></div>;
        })}
        </div>
        {remaining > 0 && <button type="button" onClick={() => setLimit(limit + PAGE_SIZE)} className="btn-secondary w-full">
          Show {Math.min(PAGE_SIZE, remaining)} older {remaining === 1 ? 'session' : 'sessions'}
        </button>}
      </section>
  );
}
