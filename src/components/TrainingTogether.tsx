import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, CalendarCheck, CalendarDays, CalendarPlus, ChevronRight, Copy, Heart, Link2, RefreshCw, Target, X } from 'lucide-react';
import { proposeTime, type MeetingState, type PartnerPlan } from '../engine/partnerPlan';
import { addDays, todayKey } from '../engine/schedule';
import { useDialog } from '../lib/useDialog';
import type { PairingUi } from './TogetherTab';

type Props = {
  name: string;
  pairing: PairingUi;
  plan?: PartnerPlan;
  remotePlan?: PartnerPlan;
  delivery?: string;
  meeting: MeetingState;
  feedback: string;
  save: (next: PartnerPlan, message: string) => boolean;
  onSync?: () => Promise<void>;
  day?: string;
  open: (day?: string) => void;
  close: () => void;
};

const formatTime = (time: number) => new Date(time).toLocaleString(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

function meetingText(state: MeetingState, name: string) {
  const { kind, mine, other } = state;
  switch (kind) {
    case 'canceled': return ['Meetup canceled', formatTime(state.at), 'Propose a workout'];
    case 'confirmed': return ['Meeting together', formatTime(mine), 'Manage workout'];
    case 'incoming': return [name + ' invited you', formatTime(other), 'Respond to invitation'];
    case 'offered': return ['You proposed', formatTime(mine), 'Manage proposal'];
    case 'alternatives': return ['Two times proposed', name + ' · ' + formatTime(other), 'Compare times'];
    case 'declinedByMe': return ['You declined', formatTime(other), 'Suggest another time'];
    case 'declinedByPartner': return [name + ' declined', formatTime(mine), 'Suggest another time'];
    default: return ['', 'Pick a time, send a cheer or set a goal.', 'Propose a workout'];
  }
}

function Countdown({ at }: { at: number }) {
  const [now, update] = useState(Date.now);
  useEffect(() => {
    const tick = () => update(Date.now());
    const timer = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);
  const seconds = Math.max(0, Math.ceil((at - now) / 1000));
  const days = Math.floor(seconds / 86400);
  const clock = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60]
    .map(v => String(v).padStart(2, '0')).join(':');
  return <span role="timer" className="meeting-countdown">
    {seconds ? `Starts in ${days ? days + 'd ' : ''}${clock}` : 'Starting now'}
  </span>;
}

export function TrainingTogether(props: Props) {
  const { meeting, name, pairing, feedback, day, open } = props;
  const [label, time, action] = meetingText(meeting, name);
  const Icon = meeting.kind === 'confirmed' ? CalendarCheck : CalendarPlus;
  return <>
    <div className="card together-invite">
      <h2>
        <button type="button" onClick={() => open()} aria-haspopup="dialog" aria-expanded={day !== undefined}>
          <span className="invite-icon"><Icon aria-hidden size={23} /></span>
          <span className="invite-copy">
            <strong>Training together</strong>
            {meeting.kind === 'confirmed' && <Countdown at={meeting.mine} />}
            <span>{label && <b>{label} · </b>}{time}</span>
          </span>
          <span className="invite-cta">{action}<ChevronRight aria-hidden size={18} /></span>
        </button>
      </h2>
      {props.delivery && <p role="status">{props.delivery}</p>}
      {feedback && day === undefined && <p role="status">{feedback}</p>}
      {pairing.code && pairing.status.state === 'error' && <p className="text-warn">Sync interrupted. Changes saved here will retry.</p>}
    </div>
    {day !== undefined && <PlanSheet {...props} />}
  </>;
}

function defaultTime(day?: string) {
  const date = day || todayKey();
  const evening = date + 'T18:00';
  if (new Date(evening).getTime() > Date.now()) return evening;
  if (!day) return addDays(date, 1) + 'T18:00';
  const next = new Date(Math.ceil((Date.now() + 60000) / 1800000) * 1800000);
  return todayKey(next.getTime()) === date ? date + 'T' + next.toTimeString().slice(0, 5) : '';
}

function PlanSheet({ name, pairing, plan, remotePlan, delivery, meeting, day, save, close, feedback, onSync }: Props) {
  const dialog = useDialog({ onClose: close });
  const { kind, mine, other } = meeting;
  const [title, time] = meetingText(meeting, name);
  const [view, setView] = useState<'main' | 'time' | 'cheer' | 'cancel'>(day ? 'time' : 'main');
  const [at, setAt] = useState(() => {
    const initial = defaultTime(day);
    if (day || ![mine, other].includes(new Date(initial).getTime())) return initial;
    const tomorrow = addDays(todayKey(), 1);
    return ['07:00', '12:00', '18:00'].map(hour => tomorrow + 'T' + hour)
      .find(value => ![mine, other].includes(new Date(value).getTime())) ?? initial;
  });
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [copyText, setCopyText] = useState('');
  const linked = !!pairing.code;
  const responding = kind === 'incoming' || kind === 'alternatives';
  const offering = view === 'time' || (view === 'main' && (kind === 'idle' || kind === 'canceled' || kind === 'declinedByPartner' || kind === 'declinedByMe'));
  const advance = (page: typeof view) => {
    setNotice('');
    setCopyText('');
    setView(page);
    dialog.current?.focus({ preventScroll: true });
    dialog.current?.scrollTo(0, 0);
  };
  const jump = (id: string) => {
    close();
    requestAnimationFrame(() => {
      const target = document.getElementById(id);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'center' });
    });
  };
  const commit = (next: PartnerPlan, text: string) => {
    setNotice('');
    if (save(next, text)) close();
  };
  const propose = (stamp: number) => {
    if (stamp <= Date.now()) return setNotice('Choose a future time.');
    if (stamp === mine) return setNotice('That’s your current time. Pick another one.');
    commit(proposeTime(plan, remotePlan, stamp, Date.now()), stamp === other ? 'Accepted on this phone.' : 'Proposal saved on this phone.');
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice('Copied. Paste it into a message to your partner.');
    } catch {
      setCopyText(text);
      setNotice('Select and copy the message below.');
    }
  };
  const alternative = mine || other;
  const caption = view === 'cheer' ? 'Send a cheer' : view === 'cancel' ? 'Cancel workout together?'
    : view === 'time' ? (alternative ? 'Suggest another time' : 'Propose a workout') : 'Training together';
  const today = todayKey();
  const tomorrow = addDays(today, 1);
  return createPortal(
    <div className="plan-backdrop" onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="plan-sheet" ref={dialog} role="dialog" aria-modal="true" aria-label={caption} tabIndex={-1}>
        <header>
          {view !== 'main' && <button type="button" aria-label="Back to training options" onClick={() => advance('main')}><ArrowLeft size={20} /></button>}
          <h2>{caption}</h2>
          <button type="button" aria-label="Close training options" onClick={close}><X size={21} /></button>
        </header>
        {view === 'cancel' && kind === 'confirmed' ? <>
          <p>Cancel {time} for both of you? Your individual workouts stay on your calendars.</p>
          <button type="button" className="btn-danger" onClick={() => commit({ encouragement: plan?.encouragement, proposalId: plan?.proposalId, canceledAt: mine }, 'Meetup canceled on this phone.')}>Cancel meetup</button>
          <button type="button" className="btn-secondary" onClick={() => advance('main')}>Keep workout</button>
        </> : <>
          {view !== 'cheer' && title && <div className="plan-summary">
            <strong>{title}</strong>
            <span>{time}</span>
            {kind === 'alternatives' && <span>You · {formatTime(mine)}</span>}
            {kind === 'offered' && <small>Waiting for {name === 'Partner' ? 'your partner' : name} to respond.</small>}
          </div>}
          {linked && !plan && <div className="plan-consent">
            <p>To coordinate in J&amp;T, share your proposed time or reply, latest cheer, goal, and this month’s and last month’s training dates and totals with your paired phone.</p>
            <button type="button" className="btn-secondary w-full" onClick={() => {
              setNotice('');
              if (save({}, 'Sharing enabled on this phone.')) setCopyText('');
            }}>Share plans and recaps</button>
          </div>}
          {view === 'main' && !offering && <>
            {responding && plan && <button type="button" className="btn-primary" onClick={() => propose(other)}>Accept time</button>}
            <button type="button" className="btn-secondary" onClick={() => advance('time')}>
              {kind === 'offered' ? 'Change my proposal' : 'Suggest another time'}
            </button>
            {plan && responding && <button type="button" className="plan-link" onClick={() =>
              commit({ encouragement: plan.encouragement, proposalId: remotePlan?.proposalId, declinedAt: other }, 'Invitation declined on this phone.')}>
              {kind === 'alternatives' ? 'Decline both times' : 'Decline invitation'}
            </button>}
            {plan && kind === 'confirmed' && <button type="button" className="plan-link" onClick={() => advance('cancel')}>Cancel meetup</button>}
            {plan && kind === 'offered' && <button type="button" className="plan-link" onClick={() =>
              commit({ encouragement: plan.encouragement }, 'Proposal withdrawn on this phone.')}>Withdraw proposal</button>}
          </>}
          {offering && <form onSubmit={event => {
            event.preventDefault();
            const stamp = new Date(at).getTime();
            if (!Number.isFinite(stamp) || stamp <= Date.now() || todayKey(stamp) + 'T' + new Date(stamp).toTimeString().slice(0, 5) !== at)
              return setNotice('Choose a valid future time.');
            if (plan) propose(stamp);
            else void copy('Want to train together on ' + formatTime(stamp) + ' (' + Intl.DateTimeFormat().resolvedOptions().timeZone + ')?');
          }}>
            <label>Workout time<input className="field" type="datetime-local" required value={at}
              onChange={e => { setAt(e.target.value); setNotice(''); setCopyText(''); }} /></label>
            <div className="plan-chips">
              {[[today, '18:00', 'Today 6 PM'], [tomorrow, '07:00', 'Tomorrow 7 AM'], [tomorrow, '18:00', 'Tomorrow 6 PM']].map(([date, hour, label]) => {
                const value = date + 'T' + hour;
                return new Date(value).getTime() > Date.now() && <button type="button" key={value} aria-pressed={value === at}
                  onClick={() => { setAt(value); setNotice(''); setCopyText(''); }}>{label}</button>;
              })}
            </div>
            <p>Times are local. {kind === 'confirmed' ? 'A new proposal replaces your agreement.' : 'Your individual programs stay unchanged.'}</p>
            <button type="submit" className="btn-primary" disabled={!at || (!!plan && new Date(at).getTime() === mine)}>
              {plan ? <CalendarPlus aria-hidden size={18} /> : <Copy aria-hidden size={18} />}
              {!plan ? 'Copy invitation' : mine === new Date(at).getTime() ? 'Current time' : other === new Date(at).getTime() ? 'Accept time' : alternative ? 'Propose new time' : 'Propose a workout'}
            </button>
            {plan && kind === 'declinedByMe' && <button type="button" className="plan-link"
              onClick={() => propose(other)}>Accept original time</button>}
          </form>}
          {view === 'cheer' && <form onSubmit={event => {
            event.preventDefault();
            if (!plan) void copy(message.trim());
            else commit({ ...plan, encouragement: { text: message.trim(), at: Date.now() } }, 'Cheer saved on this phone.');
          }}>
            <label>Personal cheer<input type="text" className="field" maxLength={80} required value={message}
              placeholder="You’ve got this!" onChange={event => { setMessage(event.target.value); setNotice(''); setCopyText(''); }} /></label>
            <div className="plan-chips">
              {['Strong work', 'Proud of you', 'Let’s lift'].map(text => <button type="button" key={text}
                onClick={() => { setMessage((text + (name === 'Partner' ? '' : ', ' + name) + '!').slice(0, 80)); setNotice(''); setCopyText(''); }}>{text}</button>)}
            </div>
            <button type="submit" className="btn-primary" disabled={!message.trim() || /[<>]/.test(message)}>{plan ? 'Share cheer' : 'Copy cheer'}</button>
            {plan?.encouragement && <div className="plan-summary"><span>Your latest cheer · {plan.encouragement.text}</span>
              <button type="button" className="plan-link" onClick={() => commit({ ...plan, encouragement: undefined }, 'Cheer removed on this phone.')}>Remove cheer</button></div>}
          </form>}
          {notice && <p role="status">{notice}</p>}
          {copyText && <textarea aria-label="Message to copy" className="field" readOnly onFocus={event => event.target.select()} value={copyText} />}
          {view === 'main' && <div className="plan-actions">
            <button type="button" onClick={() => advance('cheer')}><Heart aria-hidden />Send a cheer<ChevronRight aria-hidden /></button>
            <button type="button" onClick={() => jump('partner-week')}><CalendarDays aria-hidden />Compare calendars<ChevronRight aria-hidden /></button>
            <button type="button" onClick={() => jump('partner-goal')}><Target aria-hidden />Set a monthly goal<ChevronRight aria-hidden /></button>
            {!linked && pairing.configured && <button type="button" onClick={() => jump('partner-link')}><Link2 aria-hidden />Link phones<ChevronRight aria-hidden /></button>}
          </div>}
        </>}
        {feedback && <p role="status">{feedback}</p>}
        {linked && <div className="plan-sync">
          <p>{pairing.status.state === 'error' ? 'Sync interrupted. Saved changes will retry.' : delivery || 'Your partner sees changes after sync.'}</p>
          <button type="button" className="plan-link" disabled={!onSync || pairing.status.state === 'syncing'} onClick={() => void onSync?.()}>
            <RefreshCw size={15} aria-hidden />{pairing.status.state === 'syncing' ? 'Syncing' : 'Sync now'}
          </button>
        </div>}
      </div>
    </div>, document.body);
}
