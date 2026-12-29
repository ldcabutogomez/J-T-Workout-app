import { useEffect, useMemo, useRef, useState } from 'react';
import { ImagePlus, LockKeyhole, RefreshCw, Trash2 } from 'lucide-react';
import { normalizeWeight } from '../engine/jnt2Engine';
import type { PartnerSnapshot } from '../engine/leaderboard';
import { completedSetCount, validCompleted } from '../engine/sessionValidity';
import type { UserProfile, WorkoutSession } from '../types';
import { recapFor, recapTitle, stillPaired, timelinePhoto, timelineRequest, type Recap, type TimelineItem } from '../sync/timeline';
import './partner-timeline.css';

interface Props {
  profile: UserProfile;
  history: WorkoutSession[];
  code: string;
  partner: PartnerSnapshot;
}

const shortDate = (at: string | number) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

function RecapPreview({ recap, unit }: { recap: Recap; unit: UserProfile['unit'] }) {
  return <div className="timeline-recap">
    <strong>{recap.title}</strong>
    <small>{shortDate(recap.performedAt)}</small>
    <div>
      <span>{recap.sets} {recap.sets === 1 ? 'set' : 'sets'}</span>
      <span>{Math.round(normalizeWeight(recap.volumeLb, 'lb', unit)).toLocaleString()} {unit}</span>
      <span>{recap.minutes} min</span>
      <span>{recap.prs} {recap.prs === 1 ? 'PR' : 'PRs'}</span>
    </div>
  </div>;
}

function OpenTimeline({ profile, history, code, partner }: Props) {
  const pair = { code, profileId: profile.id };
  const [items, setItems] = useState<TimelineItem[]>();
  const [older, setOlder] = useState(false);
  const [workoutId, setWorkoutId] = useState('');
  const [caption, setCaption] = useState('');
  const [photo, setPhoto] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const postingId = useRef('');
  const controller = useRef<AbortController | null>(null);
  const workouts = useMemo(() => history.filter(row => row.profileId === profile.id && validCompleted(row) && completedSetCount(row))
    .sort((a, b) => b.completedTime! - a.completedTime!), [profile.id, history]);
  const recap = useMemo(() => {
    const selected = workouts.find(row => row.sessionId === workoutId);
    return selected ? recapFor(selected, history) : undefined;
  }, [workouts, workoutId, history]);

  async function request(kind: 'refresh' | 'older' | 'share' | 'delete', id?: string) {
    if (controller.current || !stillPaired(pair)) return;
    const pending = new AbortController();
    controller.current = pending;
    const timer = window.setTimeout(() => pending.abort(), 25_000);
    let confirmation = '';
    setMessage('');
    setBusy(kind === 'share' ? 'Sharing…' : kind === 'delete' ? 'Removing…' : 'Loading…');
    try {
      if (kind === 'share') {
        if (!photo && !recap) return;
        // Reuse the ID after a lost response so a retry cannot publish twice.
        postingId.current ||= crypto.randomUUID();
        await timelineRequest(pair, {
          action: 'share', id: postingId.current, caption: caption.trim() || undefined, photo: photo || undefined, recap,
        }, pending.signal);
        confirmation = 'Shared with ' + partner.name + '.';
        postingId.current = '';
        setWorkoutId('');
        setCaption('');
        setPhoto('');
      } else if (kind === 'delete' && id) {
        await timelineRequest(pair, { action: 'delete', id }, pending.signal);
        setItems(rows => rows?.filter(row => row.id !== id));
        confirmation = 'Removed from the timeline.';
      }
      const before = kind === 'older' ? items?.at(-1)?.createdAt : undefined;
      const page = await timelineRequest(pair, { action: 'list', before }, pending.signal);
      if (!page || pending.signal.aborted) return;
      setItems(rows => before && rows ? [...rows, ...page.items.filter(entry => !rows.some(row => row.id === entry.id))] : page.items);
      setOlder(page.more);
      setMessage(confirmation);
    } catch {
      setMessage(confirmation ? confirmation + ' Refresh to see the latest posts.'
        : 'Could not ' + (kind === 'share' ? 'confirm sharing' : kind === 'delete' ? 'confirm removal' : 'load the timeline')
          + '. Check your connection and partner link, then try again.');
    } finally {
      window.clearTimeout(timer);
      if (controller.current === pending) {
        controller.current = null;
        setBusy('');
      }
    }
  }

  useEffect(() => {
    void request('refresh');
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, []);

  async function choosePhoto(file: File) {
    setBusy('Preparing photo…');
    setMessage('');
    try {
      setPhoto(await timelinePhoto(file));
      postingId.current = '';
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Choose another photo.');
    } finally { setBusy(''); }
  }

  return <>
    <fieldset disabled={!!busy}>
      <legend>Share with {partner.name}</legend>
      <label>
        Workout recap
        <select value={workoutId} onChange={event => { postingId.current = ''; setWorkoutId(event.target.value); }}>
          <option value="">{workouts.length ? 'Choose a completed workout' : 'No completed workouts yet'}</option>
          {workouts.map(row => <option key={row.sessionId} value={row.sessionId}>
            {recapTitle(row)} · {shortDate(row.completedTime!)}
          </option>)}
        </select>
      </label>
      {recap && <RecapPreview recap={recap} unit={profile.unit} />}
      <input type="file" hidden ref={picker} accept="image/*" aria-label="Timeline photo" onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void choosePhoto(file);
      }} />
      {photo && <img src={photo} alt="Private photo preview" />}
      <button type="button" className="btn-secondary" onClick={() => {
        if (!photo) return picker.current?.click();
        postingId.current = '';
        setPhoto('');
      }}>{photo ? <><Trash2 size={16} aria-hidden />Remove photo</> : <><ImagePlus size={17} aria-hidden />Add a photo</>}</button>
      {(photo || recap) && <>
        <label>Caption (optional)
          <textarea rows={2} maxLength={240} value={caption} onChange={event => { postingId.current = ''; setCaption(event.target.value); }} />
        </label>
        <button type="button" className="btn-primary" onClick={() => void request('share')}>Share privately</button>
      </>}
    </fieldset>
    <div className="timeline-line">
      <h3>Latest posts</h3>
      <button type="button" disabled={!!busy} className="btn-secondary" onClick={() => void request('refresh')}>
        <RefreshCw size={15} aria-hidden />Refresh
      </button>
    </div>
    <p role="status">{busy || message}</p>
    {items?.length === 0 && <p>Share your first photo or recap here.</p>}
    {items?.map(item => <article key={item.id}>
      <div className="timeline-line">
        <div>
          <strong>{item.mine ? 'You' : item.device === partner.deviceId ? partner.name : 'Paired phone'}</strong>
          <small>{shortDate(item.createdAt)}</small>
        </div>
        {item.mine && <button type="button" className="btn-secondary" disabled={!!busy} onClick={() => {
          if (window.confirm('Remove this post from both phones’ timeline?')) void request('delete', item.id);
        }}><Trash2 size={15} aria-hidden />Remove</button>}
      </div>
      {item.photo && <img loading="lazy" src={item.photo} alt="Shared training photo" />}
      {item.recap && <RecapPreview recap={item.recap} unit={profile.unit} />}
      {item.caption && <p className="text-sm whitespace-pre-wrap">{item.caption}</p>}
    </article>)}
    {older && <button className="btn-secondary" type="button" disabled={!!busy} onClick={() => void request('older')}>Older posts</button>}
  </>;
}

function TimelineCard(props: Props) {
  const [open, setOpen] = useState(false);
  const pair = { code: props.code, profileId: props.profile.id };
  useEffect(() => {
    function check() { if (!stillPaired(pair)) setOpen(false); }
    window.addEventListener('storage', check);
    return () => window.removeEventListener('storage', check);
  }, [props.code, props.profile.id]);
  if (!stillPaired(pair)) return null;
  return <section className="card partner-timeline" aria-label="Private timeline">
    <h2><LockKeyhole size={17} aria-hidden />Private timeline</h2>
    <p>Share photos and recaps with {props.partner.name}, separate from Activity and backups. Anyone with your secret pairing code can view them.</p>
    <p>Only this phone can remove your posts. Delete them before unlinking or clearing app data. Unlinking leaves posts on the server.</p>
    <button className="btn-secondary" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? 'Close timeline' : 'Open timeline'}
    </button>
    {open && <OpenTimeline {...props} />}
  </section>;
}

export function PartnerTimeline(props: Props) {
  const { profile, partner, code } = props;
  return <TimelineCard key={JSON.stringify([profile.id, code, partner.profileId, partner.deviceId])} {...props} />;
}
