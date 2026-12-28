import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronRight, ChevronUp, Dumbbell, Footprints } from 'lucide-react';
import type { ProfileSchedule, RunSession, UserProfile, WorkoutSession } from '../types';
import {
  dayLabel,
  addDays,
  addMonths,
  fromDateKey,
  isDateKey,
  mondayOf,
  monthStartOf,
  rangeAgenda,
  weeksBehind,
  type AgendaItem,
  type DateKey,
  type Slot,
} from '../engine/schedule';
import { MonthCalendar } from './MonthCalendar';
import { STATUS_TEXT, WeekCalendar } from './WeekCalendar';
import { formatRunDistance, formatRunDuration, formatRunPace, RUN_TYPE_LABELS, runDateKey } from '../engine/runs';

interface TrainingCalendarProps {
  schedule: ProfileSchedule;
  profile?: UserProfile;
  history: WorkoutSession[];
  runs: RunSession[];
  today: DateKey;
  onMove: (slot: Slot, date: DateKey) => void;
  onOpenMove: (slot: Slot) => void;
  onCatchUp: () => void;
}

const statusClass = (item: AgendaItem) =>
  item.status === 'completed' ? 'text-ok'
    : item.status === 'partial' || item.status === 'today' ? 'text-accent-ink'
      : item.status === 'missed' ? 'text-bad'
        : 'text-muted';

const finished = (item: AgendaItem) => item.status === 'completed' || item.status === 'partial' || item.status === 'skipped';

/** Garmin-style month overview with one selected-day summary and an optional full scheduling editor. */
export function TrainingCalendar({ schedule, profile, history, runs, today, onMove, onOpenMove, onCatchUp }: TrainingCalendarProps) {
  const [month, setMonth] = useState<DateKey>(() => monthStartOf(today));
  const [selectedDate, setSelectedDate] = useState<DateKey>(today);
  const [editorOpen, setEditorOpen] = useState(false);
  const editor = useRef<HTMLDivElement>(null);
  const agenda = useRef<HTMLElement>(null);
  useEffect(() => {
    if (editorOpen) editor.current?.scrollIntoView({ block: 'start' });
  }, [editorOpen]);
  const selectedDay = useMemo(() => rangeAgenda(schedule, history, selectedDate, 1, today, profile)[0], [schedule, history, selectedDate, today, profile]);
  const selectedRuns = useMemo(() => runs.filter((run) => runDateKey(run) === selectedDate), [runs, selectedDate]);
  const behind = weeksBehind(schedule, history, today);
  const selected = fromDateKey(selectedDate);
  const selectedLabel = selected.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

  const monthItems = useMemo(() => {
    const last = fromDateKey(addDays(addMonths(month, 1), -1)).getDate();
    return rangeAgenda(schedule, history, month, last, today, profile).flatMap(day => day.items);
  }, [schedule, history, month, today, profile]);
  const completed = monthItems.filter(item => item.status === 'completed').length;
  const partial = monthItems.filter(item => item.status === 'partial').length;
  const pending = monthItems.filter(item => !finished(item)).length;
  const upcoming = useMemo(() => rangeAgenda(schedule, history, today, 28, today, profile)
    .flatMap(day => day.items).filter(item => item.date !== selectedDate && !finished(item)).slice(0, 3),
    [schedule, history, today, profile, selectedDate]);

  const selectDate = (date: DateKey) => {
    setSelectedDate(date);
    setMonth(monthStartOf(date));
  };

  return (
    <div className="training-calendar">
      {behind > 0 && (
        <div className="alert-warn text-sm">
          <p><strong>You're {behind === 1 ? 'a week' : `${behind} weeks`} behind.</strong> Resume on your next available training day. This replaces one-time moves for unfinished workouts.
            {schedule.autoRollover === undefined && ' This also turns on weekly rollover for missed workouts.'}</p>
          <button type="button" onClick={() => { onCatchUp(); setMonth(monthStartOf(today)); setSelectedDate(today); }} className="mt-2 min-h-11 rounded-xl bg-accent px-3 text-xs font-black text-on-accent">Move plan to this week</button>
        </div>
      )}

      <div className="calendar-view">
        <MonthCalendar
          schedule={schedule}
          profile={profile}
          history={history}
          runs={runs}
          today={today}
          month={month}
          selectedDate={selectedDate}
          onMonthChange={setMonth}
          onSelectDate={setSelectedDate}
        />

        <div className="agenda-column">
          <section ref={agenda} className="card agenda" aria-labelledby="selected-day-heading">
            <h2 id="selected-day-heading">{selectedLabel}</h2>
            <div>
              {selectedDay.items.length === 0 && selectedRuns.length === 0 ? (
                <div className="agenda-row">
                  <span className="agenda-icon"><CalendarDays size={19} aria-hidden /></span>
                  <div><strong>Recovery day</strong><p>No workout is scheduled or recorded on this date.</p></div>
                </div>
              ) : <>
              {selectedDay.items.map((item) => (
                <article key={item.key} className="agenda-row">
                  <span className="agenda-icon"><Dumbbell size={19} aria-hidden /></span>
                  <div className="min-w-0 flex-1">
                    <h3>{dayLabel(item)} · {item.lift}</h3>
                    <p>Program week {item.week} · <span className={statusClass(item)}>{STATUS_TEXT[item.status]}</span></p>
                  </div>
                  {!finished(item) && <button type="button" onClick={() => onOpenMove({ week: item.week, day: item.day })} className="agenda-action">Manage<ChevronRight size={16} aria-hidden /></button>}
                </article>
              ))}
              {selectedRuns.map((run) => (
                <article key={run.runId} className="agenda-row">
                  <span className="agenda-icon text-gold-ink"><Footprints size={19} aria-hidden /></span>
                  <div className="min-w-0 flex-1">
                    <h3>{RUN_TYPE_LABELS[run.runType]} run</h3>
                    <p>{formatRunDistance(run.distanceMeters, run.distanceUnit)} · {formatRunDuration(run.durationSeconds)} · {formatRunPace(run.durationSeconds, run.distanceMeters, run.distanceUnit)}</p>
                    {run.effort && <p>Effort {run.effort}/10</p>}
                    {run.notes && <p className="line-clamp-2">{run.notes}</p>}
                  </div>
                </article>
              ))}
              </>}
            </div>
            <div className="agenda-actions">
              <button type="button" aria-expanded={editorOpen} onClick={() => setEditorOpen(open => !open)} className="agenda-action">
                {editorOpen ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
                {editorOpen ? 'Hide week schedule' : 'Edit week schedule'}
              </button>
              <details>
                <summary className="agenda-action"><CalendarDays size={15} aria-hidden />Jump to date</summary>
                <input type="date" className="field" aria-label="Jump to date" value={selectedDate} onChange={event => {
                  const date = event.target.value;
                  if (isDateKey(date)) selectDate(date);
                }} />
              </details>
            </div>
          </section>
          <section className="card plan-count">
            <h2>{selected.toLocaleDateString(undefined, { month: 'long' })} lifting plan</h2>
            <p><b>{completed}</b> of {monthItems.length} completed</p>
            <small>{pending} unfinished · {partial} partial · {monthItems.length - completed - partial - pending} skipped</small>
          </section>
          {upcoming.length > 0 && <section className="card">
            <h2>Other upcoming sessions</h2>
            {upcoming.map(item => (
              <button type="button" key={item.key} className="agenda-row" onClick={() => {
                  selectDate(item.date);
                  agenda.current?.scrollIntoView({ block: 'nearest' });
                }}>
                <span className="agenda-icon"><Dumbbell size={18} aria-hidden /></span>
                <span className="min-w-0 flex-1">
                  <strong>{item.lift}</strong>
                  <span className="block">{fromDateKey(item.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} · W{item.week} {item.rollover ? '· Rollover' : 'D' + item.day}</span>
                </span>
                <ChevronRight size={16} aria-hidden />
              </button>
            ))}
          </section>}
        </div>
      </div>

      {editorOpen && (
        <div className="calendar-editor" ref={editor}>
          <WeekCalendar
            schedule={schedule}
            profile={profile}
            history={history}
            today={today}
            monday={mondayOf(selectedDate)}
            onMondayChange={selectDate}
            onMove={onMove}
            onOpenMove={onOpenMove}
            onCatchUp={onCatchUp}
            showCatchUpAlert={false}
          />
        </div>
      )}
    </div>
  );
}
