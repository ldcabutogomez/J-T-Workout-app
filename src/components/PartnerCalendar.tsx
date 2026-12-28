import { useMemo, useState } from 'react';
import { Award, CalendarDays, Heart } from 'lucide-react';
import type { UserProfile, WorkoutSession } from '../types';
import type { PartnerSnapshot } from '../engine/leaderboard';
import { addDays, defaultSchedule, fromDateKey, mondayOf, monthStartOf, todayKey, weekCodes, WEEKDAY_LABELS } from '../engine/schedule';
import { historyForCycle, profileCycleId } from '../engine/cycles';
import { normalizeWeight } from '../engine/jnt2Engine';
import { partnerMilestones, sharedPlan, type MonthRecap, type PartnerPlan, type SharedPlan } from '../engine/partnerPlan';
import { readPartnerPlan, storePartnerPlan } from '../sync/cloud';

interface CalendarProps {
  profile: UserProfile;
  history: WorkoutSession[];
  partner?: PartnerSnapshot;
  code: string | null;
  onSync?: () => Promise<void>;
  onUpdateProfile?: (next: UserProfile) => Promise<boolean>;
}

const shortDate = (time: number) => new Date(time).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const labels: Record<string, string> = { c: 'Done', p: 'Partial', s: 'Skipped', t: 'Today', m: 'Missed', u: 'Planned' };

function calendarDay(date: string, codes?: string, shared?: SharedPlan) {
  const month = [shared?.current, shared?.previous].find(item => item?.month === monthStartOf(date));
  const trained = month?.days.includes(Number(date.slice(-2)));
  const slot = shared?.proposedAt && todayKey(shared.proposedAt) === date ? shared.proposedAt : undefined;
  const parts = (codes?.match(/[1-4][cpsmtu]/g) ?? []).map(part => 'D' + part[0] + ' · ' + labels[part[1]]);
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

export function PartnerCalendar({ profile, history, partner, code, onUpdateProfile, onSync }: CalendarProps) {
  const [plan, setPlan] = useState(() => code ? readPartnerPlan(code, profile.id) : undefined);
  const [feedback, setFeedback] = useState('');
  const [saving, setSaving] = useState(false);
  const [at, setAt] = useState('');
  const [message, setMessage] = useState('');
  const [previous, setPrevious] = useState(false);
  const now = Date.now();
  const today = todayKey(now);
  const monday = mondayOf(today);
  const mine = useMemo(() => sharedPlan(profile, history, Date.now(), plan ?? {}), [profile, history, today, plan]);
  const cycle = historyForCycle(history.filter(row => row.profileId === profile.id && !row.isDemo), profileCycleId(profile));
  const codes = weekCodes(profile.schedule ?? defaultSchedule(profile, now, cycle), cycle, today);
  const other = code ? partner?.pair : undefined;
  const otherCodes = partner && mondayOf(todayKey(partner.updatedAt)) === monday ? partner.weekCodes : undefined;
  const otherName = partner?.name || 'Partner';
  const sameMonth = other?.current.month === mine.current.month;
  const goalMatched = plan && sameMonth && other?.goal === mine.goal;
  const milestones = partnerMilestones(mine, plan ? other : undefined);
  const recap = previous ? mine.previous : mine.current;
  const theirs = [other?.current, other?.previous].find(entry => entry?.month === recap.month);
  const proposal = other?.proposedAt && other.proposedAt > now ? other.proposedAt : undefined;
  const scheduled = proposal && mine.proposedAt === proposal;
  function savePlan(next?: PartnerPlan) {
    if (!code || !storePartnerPlan(code, profile.id, next)) {
      setFeedback('Could not save the sharing choice on this phone. Check storage and pairing.');
      return;
    }
    setPlan(next);
    setFeedback(next ? 'Saved on this phone. Your partner sees the change after sync.' : 'Sharing off. The next sync replaces the previously shared recap.');
    void onSync?.();
  }
  async function saveGoal(monthlyGoal: number) {
    if (!onUpdateProfile || saving) return;
    setSaving(true);
    try {
      const ok = await onUpdateProfile({ ...profile, training: { ...profile.training, monthlyGoal } });
      setFeedback(ok ? 'Monthly goal saved on this phone.' : 'Could not save the goal. Try again.');
    } finally { setSaving(false); }
  }

  return <section className="card training-review partner-calendar">
    <div className="flex items-center justify-between gap-3">
      <div><p className="eyebrow">Partner calendar</p><h2>Training together</h2></div>
      <CalendarDays aria-hidden className="text-accent-ink" />
    </div>
    <table aria-label="Weekly training calendars">
      <thead><tr><th>Day</th><th>You</th><th>{otherName}</th></tr></thead>
      <tbody>{WEEKDAY_LABELS.map((name, index) => {
        const date = addDays(monday, index);
        return <tr key={date} data-today={date === today}>
          <th scope="row">{name} {Number(date.slice(-2))}</th>
          {calendarDay(date, codes[index], mine)}
          {calendarDay(date, otherCodes?.[index], other)}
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
      <h3>{goalMatched ? 'Shared monthly goal' : 'Monthly consistency'}</h3>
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

    {code && plan && <details className="partner-section">
      <summary>Plan a workout &amp; cheer {otherName}</summary>
      <div className="plan-inputs">
        <p>Times use your local clock. Matching proposals confirm a meetup and leave both programs in place.</p>
        {mine.proposedAt && <div>
          <strong>{scheduled ? 'Meeting together' : 'Your proposal'} · {shortDate(mine.proposedAt)}</strong>
          <button type="button" className="block" onClick={() => savePlan({ ...plan, proposedAt: undefined })}>Withdraw my time</button>
        </div>}
        {proposal && !scheduled && <button type="button" className="btn-primary" onClick={() => savePlan({ ...plan, proposedAt: proposal })}>
          Accept {otherName}’s time · {shortDate(proposal)}
        </button>}
        <form onSubmit={event => {
          event.preventDefault();
          const time = new Date(at).getTime();
          if (!Number.isFinite(time) || time <= Date.now()) { setFeedback('Choose a future time.'); return; }
          savePlan({ ...plan, proposedAt: time });
        }}>
          <label>Workout time<input className="field" type="datetime-local" required value={at} onChange={event => setAt(event.target.value)} /></label>
          <button type="submit" className="btn-secondary w-full">Propose time</button>
        </form>
        <form onSubmit={event => {
          event.preventDefault();
          savePlan({ ...plan, encouragement: { text: message.trim(), at: Date.now() } });
        }}>
          <label>Personal cheer<input type="text" className="field" maxLength={80} required value={message}
            placeholder={'Strong work, ' + otherName + '!'} onChange={event => setMessage(event.target.value)} /></label>
          <div className="cheer-choices">
            {['Strong work', 'Proud of you', 'Let’s lift'].map(text => <button type="button" key={text}
              onClick={() => setMessage((text + ', ' + otherName + '!').slice(0, 80))}>{text}</button>)}
          </div>
          <button type="submit" className="btn-secondary w-full" disabled={!message.trim() || /[<>]/.test(message)}>Share cheer</button>
        </form>
        {plan.encouragement && <p>Your latest cheer · {plan.encouragement.text}
          <button type="button" className="block" onClick={() => savePlan({ ...plan, encouragement: undefined })}>Remove cheer</button>
        </p>}
      </div>
    </details>}
    {feedback && <p role="status">{feedback}</p>}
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
  </section>;
}
