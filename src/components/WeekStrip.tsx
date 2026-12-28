import { useMemo } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { ProfileSchedule, UserProfile, WorkoutSession } from '../types';
import { fromDateKey, mondayOf, weekAgenda, type AgendaStatus, type DateKey } from '../engine/schedule';

const statusLabels: Record<AgendaStatus, string> = {
  completed: 'Done', partial: 'Partial', skipped: 'Skipped', missed: 'Missed', today: 'Planned', upcoming: 'Planned',
};

function shortDate(date: DateKey) {
  return fromDateKey(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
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
      <small>{summary.length ? summary.join(' · ') : 'No program workouts this week.'}</small>
    </section>
  );
}
