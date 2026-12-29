import { CompletionReceipt, type Receipt } from './CompletionReceipt';
import { useEffect, useRef, useState } from 'react';
import type { EncouragementTone, SessionResult, WeightUnit } from '../types';
import { countResults, summaryHeadline, type BadgeDefinition, type StreakInfo, type WorkoutHighlights } from '../engine/achievements';
import { feedback, type FeedbackKind } from '../lib/feedback';
import type { Celebration } from '../lib/rewards';
import { useDialog } from '../lib/useDialog';
import { ArrowUp, Check, Dumbbell, Star, TrendingUp, Trophy } from 'lucide-react';
import { BadgeIcon } from './BadgeIcon';
import { StreakLabel } from './StreakLabel';
import { Confetti } from './Confetti';
import { ProgressRing } from './ProgressRing';
import { fmtCount } from '../engine/sessionValidity';
import type { LevelInfo } from '../engine/xp';
import type { RecapProgression } from '../engine/recap';
import './recap.css';
import { clampWrap, WRAP_MAX, workoutActivity } from '../engine/activity';

type ActivityPost = NonNullable<ReturnType<typeof workoutActivity>>;

export interface WorkoutSummaryData {
  receipt: Receipt;
  /** Set when signed in to Activity: the post this workout would make, with its auto-written wrap-up. */
  post?: ActivityPost;
  title: string;
  message: string;
  highlights: WorkoutHighlights;
  progression?: RecapProgression;
  streak: StreakInfo;
  newBadges: BadgeDefinition[];
  unit: WeightUnit;
  tone: EncouragementTone;
  celebrate: boolean;
  /** The single major feedback sequence for this completion. */
  celebration: Celebration;
  nextTitle?: string;
  /** XP earned by this workout, and the level reached afterwards (levelUp is set when it just rose). */
  xpGained?: number;
  level?: LevelInfo;
  levelUp?: boolean;
  /** Perks that unlocked at the new level, for example "Bishop flair". */
  perksUnlocked?: string[];
  /** Set for a partial workout: how it counts, since it is not celebrated like a finished one. */
  partialNote?: string;
}

const CELEBRATION_FEEDBACK: Record<Celebration, FeedbackKind | null> = {
  cycle: 'finish',
  pr: 'pr',
  weekly_goal: 'badge',
  badge: 'badge',
  level: 'badge',
  finish: 'finish',
  none: null,
};

function useCountUp(target: number, durationMs = 900): number {
  const [value, setValue] = useState(0);
  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || target <= 0) {
      setValue(target);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      setValue(Math.round(target * (1 - Math.pow(1 - t, 3))));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, durationMs]);
  return value;
}

function formatDuration(ms: number): string {
  if (ms <= 0) return '—';
  const totalMinutes = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

const num = (value: number) => Number(value.toFixed(2));

function quietSummary(results: SessionResult[]): string {
  const benchmarks = results.filter((r) => r.kind === 'benchmark').length;
  const matched = results.length - benchmarks;
  const parts: string[] = [];
  if (benchmarks) parts.push(`${benchmarks} benchmark${benchmarks === 1 ? '' : 's'} saved`);
  if (matched) parts.push(`${matched} matched your best`);
  return parts.join(' · ');
}

function resultCard(result: SessionResult) {
  const isPr = result.kind === 'all_time_pr';
  const delta = isPr ? result.deltaVsBest : result.deltaVsPrevious;
  const basis = isPr ? 'vs best' : 'vs last time';
  return (
    <div key={`${result.exerciseId}-${result.reps}`} className={`flex items-center justify-between rounded-2xl border p-3 ${isPr ? 'border-gold/60 bg-gold/10' : 'border-ok/30 bg-ok/10'}`}>
      <div>
        <strong className="block text-sm text-ink">{result.exerciseName}</strong>
        <span className="text-xs text-ink-2">{result.reps} reps @ {num(result.load)} {result.unit}</span>
      </div>
      <span className={`text-right text-xs font-black ${isPr ? 'text-gold-ink' : 'text-ok'}`}>
        <span className="inline-flex items-center justify-end gap-1">
          {isPr ? <Star className="h-4 w-4" aria-hidden /> : <ArrowUp className="h-4 w-4" aria-hidden />}
          {isPr ? 'PR' : 'Improved'}
        </span>
        {delta !== null && delta > 0 && <span className="block font-mono font-bold">+{num(delta)} {result.unit} {basis}</span>}
      </span>
    </div>
  );
}

export function WorkoutSummary({ data, onDone }: { data: WorkoutSummaryData; onDone: (post?: ActivityPost) => boolean }) {
  const { highlights, streak, newBadges, unit, tone, celebrate, celebration } = data;
  const [share, setShare] = useState(false);
  const [failed, setFailed] = useState(false);
  const [wrap, setWrap] = useState(data.post?.summary.wrap ?? '');
  const finish = () => {
    if (!data.post || !share) return onDone();
    const text = clampWrap(wrap);
    setFailed(!onDone({ ...data.post, summary: { ...data.post.summary, wrap: text || undefined } }));
  };
  const dialogRef = useDialog({ onClose: () => onDone() });
  const volume = useCountUp(highlights.totalVolume);
  const sets = useCountUp(highlights.setsCompleted, 600);
  // Partial workouts still count toward PRs and volume, so their results are shown (just not celebrated).
  const results = highlights.results;
  const improvements = results.filter((r) => r.kind === 'all_time_pr' || r.kind === 'previous_improvement');
  const quiet = results.filter((r) => r.kind === 'matched_best' || r.kind === 'benchmark');
  const records = countResults(results, 'all_time_pr');
  const hasAllTimePr = records > 0;
  const headline = summaryHeadline(results, celebrate);
  const remaining = fmtCount(Math.max(0, streak.weeklyGoal - streak.weeklyCount));
  const bigMoment = hasAllTimePr || celebration === 'cycle';

  // One feedback sequence per completion; the ref also blocks re-render and StrictMode replays.
  const played = useRef(false);
  useEffect(() => {
    if (played.current) return;
    played.current = true;
    const kind = CELEBRATION_FEEDBACK[celebration];
    if (kind) feedback(kind);
  }, [celebration]);

  const confettiCount = tone === 'off' || !celebrate ? 0 : bigMoment ? (tone === 'minimal' ? 40 : 90) : tone === 'minimal' ? 0 : 24;
  const HeaderIcon = !celebrate ? Check : hasAllTimePr ? Trophy : improvements.length ? TrendingUp : Dumbbell;

  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-50 overflow-y-auto bg-paper animate-fade-in" role="dialog" aria-modal="true" aria-label="Workout summary">
      {confettiCount > 0 && <Confetti count={confettiCount} />}
      <div className="mx-auto flex min-h-full w-full max-w-xl flex-col gap-4 p-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(2rem+env(safe-area-inset-bottom))]">
        <header className="workout-recap animate-slide-up">
          <div className="recap-heading">
            <span className="recap-emblem" data-record={hasAllTimePr} aria-hidden><HeaderIcon /></span>
            <div>
              <p>{data.title}</p>
              <h1>{headline}</h1>
            </div>
          </div>
          <div className="recap-volume">
            <div>
              <p>Total volume</p>
              <strong>{volume.toLocaleString()} <span>{unit}</span></strong>
            </div>
            {data.progression && <VolumeChart volumes={data.progression.volumes} unit={unit} />}
          </div>
          {data.progression
            ? <VolumeDelta progression={data.progression} unit={unit} />
            : <p className="recap-comparison">{data.partialNote
              ? 'Volume from logged sets only.'
              : 'Compare volume next time you complete this exercise lineup.'}</p>}
          <dl className="recap-metrics">
            <div><dt>PRs</dt><dd className={hasAllTimePr ? 'text-gold-ink' : ''}>{records}</dd></div>
            <div><dt>Sets</dt><dd>{sets}</dd></div>
            <div><dt>Active time</dt><dd>{formatDuration(highlights.durationMs)}</dd></div>
          </dl>
          {data.partialNote && <p className="recap-note">{data.partialNote}</p>}
          {data.message && tone !== 'off' && !data.partialNote && <p className="recap-note">{data.message}</p>}
        </header>

        <CompletionReceipt receipt={data.receipt} shareOnDone={share} />

        {highlights.accessories && (
          <section className="card p-4 space-y-2">
            <h2 className="text-sm font-black">Optional accessories</h2>
            {highlights.accessories.map((item) => (
              <div key={item.exerciseId}>
                <strong className="text-sm">{item.label}</strong>
                <p className="font-mono text-xs text-ink-2">{item.sets.join(' · ')}</p>
              </div>
            ))}
            <p className="text-xs text-muted">Volume counts each entered load × reps once. Optional sets do not change workout credit.</p>
          </section>
        )}

        {improvements.length > 0 && (
          <section className="animate-slide-up space-y-2" style={{ animationDelay: '0.2s' }}>
            <h2 className="px-1 text-xs font-bold uppercase tracking-wider text-gold-ink">{hasAllTimePr ? 'Personal records' : 'Progress'}</h2>
            {improvements.map(resultCard)}
          </section>
        )}

        {quiet.length > 0 && (
          <section className="animate-slide-up px-1" style={{ animationDelay: '0.25s' }}>
            <details>
              <summary className="min-h-9 cursor-pointer text-xs text-muted">
                <span className="font-bold text-ink-2">{quietSummary(quiet)}</span>
              </summary>
              <div className="space-y-1 pb-1">
                {quiet.map((r) => (
                  <p key={`${r.exerciseId}-${r.reps}`} className="text-xs text-muted">
                    {r.kind === 'benchmark' ? 'Benchmark' : 'Matched best'} · {r.exerciseName} {r.reps} reps @ {num(r.load)} {r.unit}
                  </p>
                ))}
              </div>
            </details>
          </section>
        )}

        <section className="animate-slide-up flex items-center gap-4 rounded-3xl border border-line bg-surface p-4" style={{ animationDelay: '0.3s' }}>
          <ProgressRing value={streak.weeklyCount} max={streak.weeklyGoal} size={84}>
            <span className="font-mono text-base font-black text-ink">{fmtCount(streak.weeklyCount)}/{streak.weeklyGoal}</span>
          </ProgressRing>
          <div>
            <p className="text-sm font-black text-ink">{streak.goalMet ? 'Weekly goal hit!' : 'This week'}</p>
            <p className="mt-0.5 text-xs text-muted">
              {streak.goalMet
                ? 'You showed up all week. Enjoy the recovery.'
                : `${remaining} more session${remaining === '1' ? '' : 's'} to reach your goal`}
            </p>
            {streak.streakWeeks > 0 && <p className="mt-1 text-xs"><StreakLabel weeks={streak.streakWeeks} /></p>}
          </div>
        </section>

        {newBadges.length > 0 && (
          <section className="animate-slide-up space-y-2" style={{ animationDelay: '0.4s' }}>
            <h2 className="px-1 text-xs font-bold uppercase tracking-wider text-ok">Badge{newBadges.length > 1 ? 's' : ''} unlocked</h2>
            {newBadges.map((badge) => (
              <div key={badge.id} className="flex items-center gap-3 rounded-2xl border border-ok/40 bg-ok/10 p-3">
                <BadgeIcon name={badge.icon} earned size="lg" />
                <div>
                  <strong className="block text-sm text-ink">{badge.name}</strong>
                  <span className="text-xs text-ink-2">{badge.description}</span>
                </div>
              </div>
            ))}
          </section>
        )}

        {data.level && (
          <section className="animate-slide-up rounded-3xl border border-line bg-surface p-4" style={{ animationDelay: '0.35s' }}>
            <div className="flex items-baseline justify-between">
              <p className="text-sm font-black text-ink">{data.levelUp ? `Level up! Level ${data.level.level}` : `Level ${data.level.level}`} · {data.level.title}</p>
              {data.xpGained ? <span className="font-mono text-xs font-bold text-ok">+{data.xpGained} XP</span> : null}
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-sunk" role="progressbar" aria-valuemin={0} aria-valuemax={data.level.span} aria-valuenow={data.level.into} aria-label="XP to next level">
              <div className="h-full rounded-full bg-accent transition-all duration-700" style={{ width: `${data.level.pct}%` }} />
            </div>
            <p className="mt-1 text-xs text-muted">{data.level.into} / {data.level.span} XP to level {data.level.level + 1}</p>
            {data.perksUnlocked && data.perksUnlocked.length > 0 && <p className="mt-2 text-xs font-bold text-ok">Unlocked: {data.perksUnlocked.join(', ')}</p>}
          </section>
        )}

        {data.nextTitle && <p className="text-center text-xs text-muted">Up next: <span className="text-ink-2">{data.nextTitle}</span></p>}

        {data.post && (
          <section className="card p-4 mb-3 text-left">
            <label className="flex items-center gap-2 text-sm font-black text-ink">
              <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
              Post to Activity
            </label>
            {share && (
              <label className="block mt-2 text-xs text-muted">
                Wrap-up (edit if you like)
                <textarea value={wrap} maxLength={WRAP_MAX} rows={3} onChange={(e) => setWrap(e.target.value)} className="field mt-1 min-h-16 py-2 text-ink" />
              </label>
            )}
          </section>
        )}
        {failed && share && <p className="text-sm text-bad" role="alert">Workout saved. Could not queue the post. Check your account and device storage, or uncheck sharing to finish privately.</p>}
        <button onClick={finish} className="mt-auto min-h-14 w-full rounded-2xl bg-accent font-black uppercase tracking-wider text-on-accent transition active:scale-[0.98]">Done</button>
      </div>
    </div>
  );
}

function VolumeDelta({ progression, unit }: { progression: RecapProgression; unit: WeightUnit }) {
  const { volumes, previousAt } = progression;
  const delta = volumes[volumes.length - 1] - volumes[volumes.length - 2];
  const date = new Date(previousAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  return (
    <p className="recap-comparison">
      <strong>{delta ? `${delta > 0 ? '+' : ''}${delta.toLocaleString()} ${unit}` : 'Same volume'}</strong>
      {' vs. the same exercises on '}<time dateTime={new Date(previousAt).toISOString()}>{date}</time>
    </p>
  );
}

function VolumeChart({ volumes, unit }: { volumes: number[]; unit: WeightUnit }) {
  const max = Math.max(1, ...volumes);
  const label = `Last ${volumes.length} matching workouts, oldest to newest. Volume in ${unit}: ${volumes.join(', ')}`;
  return (
    <div className="recap-chart" role="img" aria-label={label}>
      {volumes.map((value, index) => (
        <span key={index} style={{ height: `${value / max * 100}%` }} />
      ))}
    </div>
  );
}
