import { useEffect, useMemo, useState } from 'react';
import { Award, CalendarPlus, Heart } from 'lucide-react';
import type { UserProfile, WorkoutSession } from '../types';
import type { PartnerSnapshot } from '../engine/leaderboard';
import { rollMissed } from '../engine/rollover';
import { addDays, defaultSchedule, fromDateKey, mondayOf, monthStartOf, todayKey, sharedWeek, WEEKDAY_LABELS } from '../engine/schedule';
import { historyForCycle, profileCycleId } from '../engine/cycles';
import { normalizeWeight } from '../engine/jnt2Engine';
import { PartnerTimeline } from './PartnerTimeline';
import { LivePartner } from './LivePartner';
import { TrainingTogether } from './TrainingTogether';
import type { PairingUi } from './TogetherTab';
import { meetingState, partnerMilestones, sharedPlan, type MonthRecap, type PartnerPlan, type SharedPlan } from '../engine/partnerPlan';
import { PLAN_CHANGED, planDelivery, readPartnerPlan, storePartnerPlan } from '../sync/cloud';

interface CalendarProps {
  profile: UserProfile;
  history: WorkoutSession[];
  partner?: PartnerSnapshot;
  pairing: PairingUi;
  onSync?: () => Promise<void>;
  onUpdateProfile?: (next: UserProfile) => Promise<boolean>;
}

const shortDate = (time: number) => new Date(time).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const labels: Record<string, string> = { c: 'Done', p: 'Partial', s: 'Skipped', t: 'Today', m: 'Missed', u: 'Planned' };

function calendarDay(date: string, codes?: string, shared?: SharedPlan, rollover = false) {
  const month = [shared?.current, shared?.previous].find(item => item?.month === monthStartOf(date));
  const trained = month?.days.includes(Number(date.slice(-2)));
  const slot = shared?.proposedAt && todayKey(shared.proposedAt) === date ? shared.proposedAt : undefined;
  const parts = (codes?.match(/[1-4][cpsmtu]/g) ?? []).map(part => (rollover ? 'Rollover' : 'D' + part[0]) + ' · ' + labels[part[1]]);
  if (trained && !codes?.includes('c')) parts.push('Trained');
  if (slot) parts.push(new Date(slot).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
  return <td className={trained || codes?.includes('c') ? 'text-ok' : 'text-ink-2'}>
    {parts.length ? parts.map((label, index) => <span key={index} className="block">{label}</span>) : codes === '' ? 'Rest' : '—'}
  </td>;
}

function Recap({ entry, name, unit }: { entry?: MonthRecap; name: string; unit: UserProfile['unit'] }) {
  return (
    <article className="month-stat">
      <h3>{name}</h3>
      {entry ? <>
        <b>{entry.workouts}</b> {entry.workouts === 1 ? 'workout' : 'workouts'}
        <p>{entry.days.length} training days · {entry.records} PRs</p>
        <p>{Math.round(normalizeWeight(entry.volumeLb, 'lb', unit)).toLocaleString()} {unit} lifted</p>
      </> : <p>Awaiting a shared recap.</p>}
    </article>
  );
}

export function PartnerCalendar({ profile, history, partner, pairing, onUpdateProfile, onSync }: CalendarProps) {
  const { code } = pairing;
  const [plan, setPlan] = useState(() => code ? readPartnerPlan(code, profile.id) : undefined);
  const [feedback, setFeedback] = useState('');
  const [calendarFeedback, setCalendarFeedback] = useState('');
  const [saving, setSaving] = useState(false);
  // An empty string opens the main menu. A calendar day opens its time picker.
  const [day, setDay] = useState<string>();
  const [, refreshTime] = useState(0);
  useEffect(() => {
    const refresh = () => refreshTime(n => n + 1);
    const timer = window.setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, []);
  useEffect(() => {
    if (!code) return;
    const reload = () => setPlan(readPartnerPlan(code, profile.id));
    const refresh = () => refreshTime(n => n + 1);
    window.addEventListener('storage', reload);
    window.addEventListener(PLAN_CHANGED, refresh);
    return () => {
      window.removeEventListener('storage', reload);
      window.removeEventListener(PLAN_CHANGED, refresh);
    };
  }, [code, profile.id]);
  const [previous, setPrevious] = useState(false);
  const now = Date.now();
  const today = todayKey(now);
  const monday = mondayOf(today);
  const mine = useMemo(() => sharedPlan(profile, history, Date.now(), plan ?? {}), [profile, history, today, plan]);
  const cycle = historyForCycle(history.filter(row => row.profileId === profile.id && !row.isDemo), profileCycleId(profile));
  const schedule = rollMissed(profile.schedule ?? defaultSchedule(profile, now, cycle), cycle, today, history.filter(s => s.profileId === profile.id));
  const { weekCodes: codes, rolloverIndex } = sharedWeek(schedule, cycle, today);
  const other = code ? partner?.pair : undefined;
  const otherCodes = partner && mondayOf(todayKey(partner.updatedAt)) === monday ? partner.weekCodes : undefined;
  const otherName = partner?.name || 'Partner';
  const sameMonth = other?.current.month === mine.current.month;
  const goalMatched = plan && sameMonth && other?.goal === mine.goal;
  const milestones = partnerMilestones(mine, plan ? other : undefined);
  const recap = previous ? mine.previous : mine.current;
  const theirs = [other?.current, other?.previous].find(entry => entry?.month === recap.month);
  const meeting = meetingState(plan, other, now);
  // A closed proposal must disappear from both columns, even before the
  // partner has synced a replacement.
  const mineOnCalendar = meeting.mine ? mine : { ...mine, proposedAt: undefined };
  const otherOnCalendar = !other || meeting.other ? other : { ...other, proposedAt: undefined };
  function openOptions(date = '') {
    setFeedback('');
    setCalendarFeedback('');
    setDay(date);
    if (code) void onSync?.();
  }
  function savePlan(next?: PartnerPlan, message?: string) {
    const report = day === undefined ? setCalendarFeedback : setFeedback;
    if (day === undefined) setFeedback('');
    const stored = code ? readPartnerPlan(code, profile.id) : undefined;
    if (JSON.stringify(stored) !== JSON.stringify(plan)) {
      setPlan(stored);
      report('Plans changed in another tab. Review them and try again.');
      return false;
    }
    if (!code || !storePartnerPlan(code, profile.id, next, other)) {
      report('Could not save on this phone. Check storage and pairing, then try again.');
      return false;
    }
    setPlan(readPartnerPlan(code, profile.id));
    report(message ?? (next ? 'Sharing enabled.' : 'Sharing off.'));
    void onSync?.();
    return true;
  }
  async function saveGoal(monthlyGoal: number) {
    if (!onUpdateProfile || saving) return;
    setSaving(true);
    try {
      const ok = await onUpdateProfile({ ...profile, training: { ...profile.training, monthlyGoal } });
      setCalendarFeedback(ok ? 'Monthly goal saved on this phone.' : 'Could not save the goal. Try again.');
    } finally { setSaving(false); }
  }

  return <>
    <TrainingTogether name={otherName} plan={plan} meeting={meeting} remotePlan={other} delivery={code ? planDelivery(code, profile.id) : undefined} pairing={pairing} feedback={feedback}
      save={savePlan} onSync={onSync} day={day} open={openOptions} close={() => setDay(undefined)} />
    {code && partner && <LivePartner partner={partner} />}
    {code && partner && <PartnerTimeline key={partner.deviceId} profile={profile} history={history} partner={partner} code={code} />}
    <section className="card training-review partner-calendar">
      <div>
        <h2 id="partner-week" tabIndex={-1}>Weekly calendars</h2>
        <p>Tap a day to propose a workout.</p>
      </div>
      <table aria-label="Weekly training calendars">
        <thead><tr><th>Day</th><th>You</th><th>{otherName}</th></tr></thead>
        <tbody>{WEEKDAY_LABELS.map((name, index) => {
          const date = addDays(monday, index);
          return <tr key={date} data-today={date === today} onClick={date < today ? undefined : () => openOptions(date)}>
            <th scope="row">{date < today ? name + ' ' + Number(date.slice(-2)) :
              <button type="button" className="partner-day" aria-haspopup="dialog"
                aria-label={'Plan workout on ' + fromDateKey(date).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}>
                {name} {Number(date.slice(-2))}<CalendarPlus aria-hidden size={14} />
              </button>}
            </th>
            {calendarDay(date, codes[index], mineOnCalendar, index === rolloverIndex)}
            {calendarDay(date, otherCodes?.[index], otherOnCalendar, index === partner?.rolloverIndex)}
          </tr>;
        })}</tbody>
      </table>
      <p>Monday–Sunday · D marks a program day. A dash means no shared schedule. {partner && <>Last sync from {otherName} · {shortDate(partner.updatedAt)}</>}</p>
      {code ? <>
        <button type="button" className="btn-secondary w-full" role="switch" aria-checked={!!plan}
          onClick={() => savePlan(plan ? undefined : {})}>{plan ? 'Stop sharing plans and recaps' : 'Share plans and recaps'}</button>
        <p>With sharing on, your paired phone receives your goal, completed training dates and totals for this month and last, one proposed time and your latest cheer. Weekly schedule sharing follows the live status setting.</p>
      </> : <p>Link a partner to coordinate workouts, compare goals and earn badges together.</p>}

      <div className="partner-section">
        <h3 id="partner-goal" tabIndex={-1}>{goalMatched ? 'Shared monthly goal' : 'Monthly consistency'}</h3>
        <label className="flex flex-wrap items-center justify-between gap-2 text-sm">
          Monthly training days
          <select className="field" aria-label="Monthly training days" disabled={saving || !onUpdateProfile} value={mine.goal}
            onChange={event => void saveGoal(Number(event.target.value))}>
            {Array.from({ length: 28 }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
          </select>
        </label>
        {[{ name: 'You', stats: mine }, ...(sameMonth && other ? [{ name: otherName, stats: other }] : [])].map(({ name, stats }, index) => (
          <div className="partner-target" key={index}>
            <span>{name}</span>
            <progress aria-label={name + ' monthly training goal'} value={Math.min(stats.goal, stats.current.days.length)} max={stats.goal} />
            <strong>{stats.current.days.length} / {stats.goal}</strong>
          </div>
        ))}
        <p>Each date with a completed workout counts once. Choose the same target to set a shared goal.</p>
        {plan && other && sameMonth && !goalMatched && <button type="button" className="btn-secondary" disabled={saving}
          onClick={() => void saveGoal(other.goal)}>Match {otherName} · {other.goal} days</button>}
        {milestones.length > 0 && <ul className="partner-badges" aria-label="Joint badges for this month">{milestones.map(badge =>
          <li key={badge.label} data-earned={badge.earned}>
            <Award aria-hidden size={21} />
            <strong>{badge.label}</strong>
            <span>{badge.earned ? 'Earned' : badge.description}</span>
          </li>)}</ul>}
      </div>

      {calendarFeedback && <p role="status">{calendarFeedback}</p>}
      {other?.encouragement && <div className="partner-cheer">
        <Heart aria-hidden size={18} />
        <span><strong>{otherName}</strong> · {shortDate(other.encouragement.at)}<br />{other.encouragement.text}</span>
      </div>}
      <div className="partner-section">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3>{fromDateKey(recap.month).toLocaleDateString(undefined, { month: 'long' })} recap</h3>
          <button type="button" onClick={() => setPrevious(!previous)}>{previous ? 'This month' : 'Last month'}</button>
        </div>
        <div className="month-recap">
          <Recap entry={recap} name={profile.name} unit={profile.unit} />
          <Recap entry={theirs} name={otherName} unit={profile.unit} />
        </div>
        <p>Totals include completed workouts. Matching dates include solo sessions on the same day.</p>
      </div>
    </section>
  </>;
}
