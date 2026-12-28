import { useEffect, useRef, useState } from 'react';
import { FileCheck2, RefreshCw, ShieldCheck } from 'lucide-react';
import { dbService } from '../storage/db';
import type { useAppUpdate } from '../lib/appUpdate';
import type { SyncStatus } from './TogetherTab';
import {
  checkBackup, checkOffline, installedBuild, lastVerifiedBackup, recordVerification, storageUsage,
  type BackupCheck, type OfflineState,
} from '../lib/systemStatus';

const OFFLINE: Record<OfflineState, string> = {
  checking: 'Checking…',
  ready: 'All app files cached',
  incomplete: 'Missing cached files',
  different: 'Another build cached',
  unavailable: 'No active offline copy',
  unknown: 'Could not verify',
};

const dateTime = (at: number) => new Date(at).toLocaleString(undefined, {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});

interface StatusProps {
  update: ReturnType<typeof useAppUpdate>;
  activeWorkout: boolean;
  persisted: boolean | null;
  backupAt: number | null;
  syncStatus: SyncStatus;
  paired: boolean;
  configured: boolean;
  saving: boolean;
  failed: boolean;
  pending: boolean;
}

function StatusRow({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3 py-2.5 text-xs">
      <dt className="text-muted">{label}</dt>
      <dd className={`break-words text-right font-semibold ${warn ? 'text-warn' : 'text-ink'}`}>{value}</dd>
    </div>
  );
}

function syncLabel({ paired, configured, syncStatus }: StatusProps) {
  if (!configured) return 'Not configured';
  if (!paired) return 'Not paired';
  if (syncStatus.state === 'syncing') return 'Syncing…';
  const last = syncStatus.lastPullAt ? dateTime(syncStatus.lastPullAt) : null;
  if (syncStatus.state === 'error') return last ? 'Failed · Last sync ' + last : 'Sync failed';
  return last ? 'Synced · ' + last : 'Awaiting sync';
}

function BackupVerification({ backupAt, saving }: Pick<StatusProps, 'backupAt' | 'saving'>) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [verifiedAt, setVerifiedAt] = useState(() => lastVerifiedBackup());
  const [result, setResult] = useState<BackupCheck>();

  async function verify(file: File) {
    setBusy(true);
    setResult(undefined);
    try {
      const checked = await checkBackup(await file.text(), () => dbService.exportBackup());
      setResult(checked);
      const verified = recordVerification(checked);
      if (verified) setVerifiedAt(verified);
    } catch {
      setResult({ kind: 'error', message: 'Could not read that file. Try another copy.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <dl className="divide-y divide-line">
        <StatusRow label="Last export" value={backupAt ? dateTime(backupAt) : 'None recorded'} />
        <StatusRow label="Last verified backup" value={verifiedAt ? dateTime(verifiedAt) : 'None verified'} />
      </dl>
      <p className="text-xs text-muted">An export starts a download or share. Select the saved file to compare it with this device’s committed records. Nothing is imported.</p>
      <button type="button" disabled={busy || saving} onClick={() => fileInput.current?.click()} className="btn-secondary w-full">
        <FileCheck2 size={16} aria-hidden />{busy ? 'Verifying…' : 'Verify backup file'}
      </button>
      <input type="file" hidden ref={fileInput} aria-label="Backup file to verify" onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file && !busy) void verify(file);
      }} />
      {result && <p role="status" className={`rounded-xl bg-sunk p-3 text-xs ${result.kind === 'match' ? 'text-ok' : 'text-warn'}`}>
        {result.kind === 'error' ? result.message : <>
          <strong className="block">{result.kind === 'match' ? 'Verified against the current records.' : 'Valid file. Its records differ from this device.'}</strong>
          {result.profiles} profiles · {result.workouts} workouts · {result.drafts} drafts · {result.runs} runs
        </>}
      </p>}
    </>
  );
}

/** Checks local reads and the controlling worker without writing any training data. */
export function UpdateCard(props: StatusProps) {
  const { update, activeWorkout, persisted, backupAt, paired, syncStatus, saving, failed, pending } = props;
  const [offline, setOffline] = useState<OfflineState>('checking');
  const [readable, setReadable] = useState<boolean | null>(null);
  const [usage, setUsage] = useState<number | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    setOffline('checking');
    void checkOffline().then(result => { if (live) setOffline(result); });
    // The validated export reads one consistent snapshot without quarantining
    // rows, marking a backup as complete or writing an undo copy.
    void dbService.exportBackup().then(
      () => { if (live) setReadable(true); },
      () => { if (live) setReadable(false); },
    );
    void (async () => {
      let estimate;
      try { estimate = await navigator.storage?.estimate?.(); } catch { /* optional quota API */ }
      if (live) setUsage(storageUsage(estimate));
    })();
    const retry = () => setRefresh(n => n + 1);
    navigator.serviceWorker?.addEventListener('controllerchange', retry);
    return () => {
      live = false;
      navigator.serviceWorker?.removeEventListener('controllerchange', retry);
    };
  }, [refresh, failed, backupAt]);

  const lastCheck = update.checkedAt ? 'Checked ' + dateTime(update.checkedAt) : 'No successful check';
  const versionStatus = update.result === 'failed' ? 'Check failed. ' + lastCheck
    : update.result === 'unavailable' ? 'Updates unavailable for this build.'
    : update.updateReady ? 'An update is available. ' + lastCheck
    : update.result === 'current' ? 'Up to date · ' + lastCheck : 'Awaiting a version check';
  const usageText = usage == null ? '' : ' · ' + usage + '% used';
  const storage = readable === null ? 'Checking…' : !readable ? 'Read or validation failed'
    : failed ? 'Save interrupted' : 'Validated' + usageText;
  const changes = failed ? 'Save interrupted' : saving ? 'Saving…' : pending ? 'Unlogged set input' : 'None';
  return (
    <section className="card space-y-3" aria-label="System status">
      <h2 className="flex items-center gap-2"><ShieldCheck size={19} aria-hidden className="text-accent-ink" />System status</h2>
      <dl className="divide-y divide-line">
        <StatusRow label="Installed build" value={installedBuild} />
        <StatusRow label={update.result === 'failed' && update.latest ? 'Last seen online' : 'Latest available'} value={update.latest ?? 'Unknown'} />
        <StatusRow label="Last successful update" value={update.lastUpdate ? dateTime(update.lastUpdate) : 'No change recorded'} />
      </dl>
      <p className="text-xs text-muted" role="status">{update.checking ? 'Checking for updates…' : versionStatus}</p>
      {update.updateReady ? (
        <button type="button" disabled={activeWorkout} onClick={update.apply} className="btn-primary w-full">
          {activeWorkout ? 'Finish your workout to update' : 'Update now'}
        </button>
      ) : (
        <button type="button" disabled={update.checking} onClick={() => {
          setRefresh(n => n + 1);
          void update.check();
        }} className="btn-secondary w-full">
          <RefreshCw size={16} aria-hidden />{update.checking ? 'Checking…' : 'Check for updates'}
        </button>
      )}
      <dl className="divide-y divide-line">
        <StatusRow label="Local storage" value={storage} warn={failed || readable === false || (usage ?? 0) >= 90} />
        <StatusRow label="Storage protection" value={persisted === null ? 'Unknown' : persisted ? 'Persistent' : 'Best effort'} />
        <StatusRow label="Offline readiness" value={OFFLINE[offline]} warn={offline !== 'checking' && offline !== 'ready'} />
        <StatusRow label="Partner sync" value={syncLabel(props)} warn={paired && syncStatus.state === 'error'} />
        <StatusRow label="Pending workout changes" value={changes} warn={failed || pending} />
      </dl>
      {offline !== 'checking' && offline !== 'ready' && (
        <p className="text-xs text-warn">Stay online until the app files are cached. Finish any active workout before reopening or updating.</p>
      )}
      <BackupVerification key={backupAt} backupAt={backupAt} saving={saving} />
    </section>
  );
}
