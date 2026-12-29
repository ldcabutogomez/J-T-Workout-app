import { useMemo } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { ProfileSchedule, UserProfile, WorkoutSession } from '../types';
import { fromDateKey, mondayOf, weekAgenda, type AgendaItem, type AgendaStatus, type DateKey } from '../engine/schedule';
import { weeklyCompletion } from '../engine/recap';
import './recap.css';

const statusLabels: Record<AgendaStatus, string> = {
  completed: 'Done', partial: 'Partial', skipped: 'Skipped', missed: 'Missed', today: 'Planned', upcoming: 'Planned',
};

function shortDate(date: DateKey) {
  return fromDateKey(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function WeeklyRing({ slots, summary }: { slots: AgendaItem[]; summary: string }) {
  const { regular, regularDone, rollovers, rolloversDone } = weeklyCompletion(slots);
  const done = regularDone + rolloversDone;
  const angle = 360 / slots.length;
  const gap = slots.length === 1 ? 0 : Math.min(14, angle * .25);
  const label = `${done} of ${slots.length} workouts complete. ${regularDone} of ${regular} regular`
    + (rollovers ? `, ${rolloversDone} of ${rollovers} rollover` : '');
  return (
    <div className="week-completion">
      <div className="week-ring" role="img" aria-label={label}>
        <svg viewBox="0 0 100 100" aria-hidden>
          {slots.map((item, index) => (
            <circle key={item.key} cx="50" cy="50" r="44" fill="none" pathLength="360"
              stroke={item.rollover ? 'var(--color-gold)' : 'var(--color-accent)'}
              strokeOpacity={item.status === 'completed' ? 1 : .25} strokeWidth="8"
              strokeLinecap={gap < 14 ? 'butt' : 'round'}
              strokeDasharray={`${angle - gap} 360`} transform={`rotate(${index * angle + gap / 2 - 90} 50 50)`} />
          ))}
        </svg>
        <span aria-hidden><b>{done}/{slots.length}</b> done</span>
      </div>
      <div className="week-tally">
        <strong>{regular} regular{rollovers > 0 && <span> + {rollovers} rollover{rollovers === 1 ? '' : 's'}</span>}</strong>
        <small>{summary}</small>
      </div>
    </div>
  );
}

/** One button opens the training calendar. Keep every slot visible on doubled-up days. */
export function WeekStrip({ schedule, profile, history, today, onOpen }: { schedule: ProfileSchedule; profile?: UserProfile; history: WorkoutSession[]; today: DateKey; onOpen: () => void }) {
  const days = useMemo(() => weekAgenda(schedule, history, mondayOf(today), today, profile), [schedule, history, today, profile]);
  const slots = days.flatMap(day => day.items);
  const summary = Object.entries(statusLabels).filter(([status]) => status !== 'today').flatMap(([status, label]) => {
    const total = slots.filter(item => item.status === status || (status === 'upcoming' && item.status === 'today')).length;
    return total ? [total + ' ' + label.toLowerCase()] : [];
  });
  return (
    <section className="card today-week">
      <div className="today-split">
        <div className="today-week-title">
          <h2>This week</h2>
          <small>{shortDate(days[0].date)} – {shortDate(days[6].date)}</small>
        </div>
        <button type="button" onClick={onOpen} aria-label="This week's schedule. Open the calendar." aria-describedby="today-schedule-summary">
          Calendar <ArrowUpRight />
        </button>
      </div>
      {slots.length > 0 && <WeeklyRing slots={slots} summary={summary.join(' · ')} />}
      <div className="today-dates" id="today-schedule-summary">
        {days.map(day => (
          <span key={day.date} className="today-date" aria-current={day.isToday ? 'date' : undefined}>
            <span>{day.weekday}</span>
            <strong>{day.dayOfMonth}</strong>
            {day.items.length === 0 && <span className="today-date-entry">–<span>Open</span></span>}
            {day.items.map(item => (
              <span key={item.key} className="today-date-entry" data-status={item.status}>
                {item.rollover ? <span aria-label="Rollover">Extra</span> : 'D' + item.day}
                <span>{statusLabels[item.status]}</span>
              </span>
            ))}
          </span>
        ))}
      </div>
      {!slots.length && <small>No program workouts this week.</small>}
    </section>
  );
}
