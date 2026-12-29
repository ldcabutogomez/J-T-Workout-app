import { SettingsSection } from './SettingsSections';
import { useEffect, useRef, useState } from 'react';
import { Watch } from 'lucide-react';
import type { UserProfile, WorkoutSession } from '../types';
import { cornerLifts, readCorner, type CornerSummary } from '../engine/corner';
import { todayKey, fromDateKey } from '../engine/schedule';
import { historicalSetPace } from '../engine/workoutEstimate';
import { createWorkoutSession, missingTrainingMaxes } from '../engine/sessionEngine';
import { getDayPrescription } from '../engine/jnt2Engine';
import { exportTextFile } from '../lib/exportFile';
import '../corner.css';

// A one-time preview scoped to the current lifter and tab. No permission,
// source JSON or health metrics enter browser storage, backups or sync.
const summaries = new Map<string, CornerSummary>();
export function clearCorner() { summaries.clear(); }
const date = (day: string) => fromDateKey(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const limit = 32 * 1024 * 1024;
type Props = { profile: UserProfile; history: WorkoutSession[] };

export function CornerSettings({ profile, history }: Props) {
  const [consent, setConsent] = useState(false);
  const [summary, setSummary] = useState(() => summaries.get(profile.id));
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  useEffect(() => () => { sequence.current++; }, []);

  async function read(source?: File) {
    if (!consent || busy) return;
    const request = ++sequence.current;
    setStatus('');
    setBusy(true);
    try {
      let blob: Blob;
      if (source) blob = source;
      else {
        // Only the optional same-origin Corner client can read its authenticated export.
        if (!location.pathname.startsWith('/jt/')) return;
        const response = await fetch('/api/export/json', {
          method: 'GET', cache: 'no-store', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok || Number(response.headers.get('content-length')) > limit) throw new Error();
        blob = await response.blob();
      }
      if (blob.size > limit) throw new RangeError();
      const next = readCorner(JSON.parse(await blob.text()));
      if (request !== sequence.current) return;
      summaries.set(profile.id, next);
      setSummary(next);
      setStatus('Ready on Today for ' + profile.name + '.');
      setConsent(false);
    } catch (error) {
      if (request !== sequence.current) return;
      setStatus(error instanceof RangeError ? 'Choose an export under 32 MB.' :
        source ? 'Could not read this file. Choose a Corner JSON export with recent records.' :
        'Corner unavailable. Sign in to the private dashboard or choose an export.');
    } finally {
      if (request === sequence.current) setBusy(false);
    }
  }

  async function exportLifts() {
    const data = cornerLifts(profile, history);
    if (!data.sessions.length) return setStatus('No completed lifting sets to export.');
    try {
      const outcome = await exportTextFile('corner-lifts-' + todayKey() + '.json', JSON.stringify(data));
      if (outcome !== 'cancelled') setStatus('Corner file prepared for ' + data.sessions.length + ' workouts.');
    } catch { setStatus('Could not export these lifts. Try again.'); }
  }

  return <SettingsSection id="garmin" title="Garmin via Corner" className="corner-settings">
    <p>From Corner settings, download the JSON export. Choose it here to show sleep, heart rate, HRV, mileage, workload and plans for {profile.name}.</p>
    <p>Only the summary stays in this tab until reload, profile switch or removal. Nothing is uploaded or shared with a partner. Your program stays unchanged.</p>
    {summary && <div className="flex flex-wrap items-center justify-between">
      <strong>{summary.demo && 'Demo · '}Through {date(summary.day)}</strong>
      <button type="button" className="btn-secondary" onClick={() => {
        sequence.current++; summaries.delete(profile.id); setSummary(undefined); setConsent(false); setStatus('Summary removed.'); setBusy(false);
      }}>Remove summary</button>
    </div>}
    <label className="flex gap-3 items-center min-h-12">
      <input className="h-5 w-5 shrink-0" type="checkbox" disabled={busy} checked={consent} onChange={e => setConsent(e.target.checked)} />
      Allow one read for {profile.name}
    </label>
    <input type="file" hidden ref={file} aria-label="Corner summary file" onChange={e => {
      const selected = e.target.files?.[0]; e.target.value = ''; if (selected) void read(selected);
    }} />
    <button type="button" className="btn-secondary w-full" disabled={!consent || busy} onClick={() => file.current?.click()}>Choose Corner file</button>
    {location.pathname.startsWith('/jt/') && <button type="button" className="btn-secondary w-full" disabled={!consent || busy} onClick={() => void read()}>Read from private Corner</button>}
    <p role="status">{busy ? 'Reading summary…' : status}</p>
    <details>
      <summary>Use your lifts in Corner</summary>
      <p>For the older Corner importer, save a separate file with {profile.name}’s logged sets, exercise names and workout times. This file cannot restore J&amp;T. Open it manually in Corner.</p>
      <button type="button" className="btn-secondary w-full mt-3" onClick={exportLifts}>Save lifting file for Corner</button>
    </details>
  </SettingsSection>;
}

export function CornerCard({ profile, history, week, day, rollover }: Props & { week: number; day: number; rollover?: boolean }) {
  const summary = summaries.get(profile.id);
  if (!summary) return null;
  const { hrv, resting, sleep, miles, workload, plans } = summary;
  const high = Math.max(1, ...hrv.map(r => r.value));
  const prescription = getDayPrescription(week, day, profile);
  let duration: number | null = null;
  if (!profile.cycleCompleted && !missingTrainingMaxes(prescription, profile).length) {
    const draft = createWorkoutSession(profile, prescription);
    const pace = historicalSetPace(draft, history);
    if (pace) duration = Math.round(pace * draft.exercises.reduce((n, ex) => n + ex.sets.length, 0) / 60000);
  }
  const minutes = sleep ? Math.round(sleep.value * 60) : 0;
  return <section className="card today-corner" aria-label="Garmin summary">
    <div className="today-split"><h2><Watch size={19} aria-hidden /> Garmin</h2>
      <small>{summary.demo && 'Demo · '}7 days ending {date(summary.day)}</small></div>
    {summary.day !== todayKey() && <p className="text-xs text-muted">Snapshot from {summary.day}. Refresh in Settings for current data.</p>}
    <dl>
      <div><dt>Sleep</dt><dd>{sleep ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm' : '—'}</dd>
        <small>{sleep && date(sleep.day)}{sleep?.score != null && ' · ' + sleep.score + '/100'}</small></div>
      <div><dt>Resting HR</dt><dd>{resting ? resting.value + ' bpm' : '—'}</dd><small>{resting && date(resting.day)}</small></div>
      <div><dt>Nightly HRV</dt><dd>{hrv.length ? hrv.at(-1)!.value + ' ms' : '—'}</dd>
        <div className="hrv-spark">{hrv.map(r => <span key={r.day} title={date(r.day) + ' · ' + r.value + ' ms'} style={{ height: (100 * r.value / high) + '%' }} />)}</div>
      </div>
      <div><dt>Running</dt><dd>{miles == null ? '—' : miles.toFixed(1) + ' mi'}</dd><small>7 days</small></div>
      <div><dt>Garmin load</dt><dd>{workload == null ? '—' : Math.round(workload)}</dd><small>{summary.rated} of {summary.activities} activities</small></div>
    </dl>
    {hrv.length > 0 && <p className="text-xs text-muted">HRV through {date(hrv.at(-1)!.day)} · {hrv.map(r => r.value).join(' → ')} ms</p>}
    <div className="corner-plans">
      {!profile.cycleCompleted && <p>J&amp;T · Week {week}, {rollover ? 'Rollover' : 'Day ' + day}<strong>{duration ? '~' + duration + ' min' : 'Learning your pace'}</strong></p>}
      {plans.map((plan, i) => <p key={i}>{date(plan.day)} · {plan.time} · {plan.sport}<strong>{Math.round(plan.minutes)} min</strong></p>)}
    </div>
  </section>;
}
